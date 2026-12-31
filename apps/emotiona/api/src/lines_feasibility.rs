use std::collections::BTreeMap;

use axum::{
    extract::{Request, State},
    http::{HeaderValue, StatusCode, header::CACHE_CONTROL},
    response::Response,
};
use emotiona_contract::{
    Amount, Share,
    feasibility::{
        Assessment, ExactPayoutEvidence, NaturalSupport, PlanInput, SnapshotIdentity, SupportError,
        SupportEvidence, assess, inspect_support,
    },
    lines::EnumerationError,
    resolution::{ResolvedSnapshot, resolve_lines},
    round_counter::RoundCounterAnalysis,
};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;

use crate::{
    ApiError, AppState, MAX_V8_REQUEST_BYTES, encode, handle_with_limit, request::json_body,
};

// A Studio check shares the same CPU budget as the other math requests.
const MAX_PREVIEW_COMBINATIONS: u64 = 100_000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Input<'a> {
    #[serde(borrow)]
    draft: &'a RawValue,
    plan: PlanInput,
    #[serde(default)]
    check_exact_payouts: bool,
}

#[derive(Serialize)]
#[serde(
    tag = "method",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
enum Support {
    Enumerated {
        combinations: String,
    },
    RoundCounter {
        combinations: String,
        stationary_shares: BTreeMap<Amount, Share>,
    },
    Bounded {
        combinations: String,
        limit: u64,
    },
    Seeded,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Report<'a> {
    identity: &'a SnapshotIdentity,
    support: Support,
    plan_hash: Option<String>,
    assessment: Assessment,
    #[serde(skip_serializing_if = "Option::is_none")]
    round_counter: Option<&'a RoundCounterAnalysis>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExactPayoutReport {
    exact_payout_evidence: Vec<ExactPayoutEvidence>,
}

pub(super) async fn check(
    State(state): State<AppState>,
    request: Request,
) -> Result<Response, ApiError> {
    handle_with_limit(
        request,
        Some(state.run_limit),
        state.run_gate,
        MAX_V8_REQUEST_BYTES,
        calculate,
    )
    .await
}

fn calculate(bytes: &[u8]) -> Result<Response, ApiError> {
    let input: Input<'_> = serde_json::from_str(json_body(bytes)?.get())
        .map_err(|_| ApiError::invalid_spec("plan"))?;
    let snapshot = resolve_lines(input.draft.get()).map_err(|_| ApiError::invalid_spec("draft"))?;
    // Preview checks natural support only. Generation supplies replayed seeds
    // and its explicit budget directly to the contract when classifying evidence.
    let evidence = inspect_support(&snapshot, input.plan.cap, MAX_PREVIEW_COMBINATIONS, &[], 0)
        .map_err(|error| match error {
            SupportError::Enumeration(EnumerationError::InvalidCap) => ApiError::new(
                StatusCode::BAD_REQUEST,
                "invalid_lines_cap",
                "Set a positive Lines cap in millionths of the wager.",
                Some("plan.cap"),
            ),
            SupportError::Enumeration(EnumerationError::UnsupportedEvaluator) => {
                ApiError::invalid_spec("draft")
            }
            _ => ApiError::internal(),
        })?;
    let mut response = if input.check_exact_payouts {
        encode(&ExactPayoutReport {
            exact_payout_evidence: evidence
                .exact_payouts(&snapshot, &input.plan.exacts)
                .map_err(|_| ApiError::internal())?,
        })?
    } else {
        feasibility_report(&snapshot, &input.plan, &evidence)?
    };
    response
        .headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    Ok(response)
}

fn feasibility_report(
    snapshot: &ResolvedSnapshot,
    plan: &PlanInput,
    evidence: &SupportEvidence,
) -> Result<Response, ApiError> {
    let support = match evidence.natural() {
        NaturalSupport::Enumerated { combinations, .. } => Support::Enumerated {
            combinations: combinations.to_string(),
        },
        NaturalSupport::RoundCounter {
            combinations,
            stationary_shares,
            stop_upper_bounds: _,
        } => Support::RoundCounter {
            combinations: combinations.to_string(),
            stationary_shares: stationary_shares.clone(),
        },
        NaturalSupport::Bounded {
            combinations,
            limit,
            ..
        } => Support::Bounded {
            combinations: combinations.to_string(),
            limit: *limit,
        },
        NaturalSupport::Seeded => Support::Seeded,
    };
    let assessment = assess(snapshot, plan, evidence);
    let plan_hash = assessment
        .allocation
        .as_ref()
        .map(|allocation| allocation.plan_hash());
    let round_counter = match snapshot
        .composed()
        .map(emotiona_contract::composed::Resolved::try_round_counter_analysis)
    {
        Some(Ok(analysis)) => analysis,
        Some(Err(msg)) => {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "invalid_round_counter",
                msg,
                Some("draft"),
            ));
        }
        None => None,
    };
    encode(&Report {
        identity: evidence.identity(),
        support,
        plan_hash,
        assessment,
        round_counter,
    })
}
