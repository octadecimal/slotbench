use std::collections::BTreeMap;

use axum::{
    Extension,
    extract::{Path, Request, State},
    http::HeaderMap,
};
use emotiona_contract::{
    Amount,
    generation::Breakdown,
    independent,
    lines::{EnumerationError, LINES_EVALUATOR_VERSION, enumerate_round_awards},
    maximum_return::{MaximumReturnPolicy, PolicyKind, RoundAward},
    resolution::ResolvedSnapshot,
    round_counter::RoundCounterAnalysis,
    win_rules,
};
use serde::{Deserialize, Serialize};

use super::{
    Error, Result, blocking, body, check_owner, generation, input::digest, json_artifact, slot,
    store, valid_id,
};
use crate::{AppState, auth::CurrentAccount};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BreakdownInput {
    owner: String,
    input_digest: String,
    result_digest: String,
    payout: Option<Amount>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BreakdownReport {
    version: u8,
    input_digest: String,
    result_digest: String,
    payout: Option<Amount>,
    breakdown: Breakdown,
}

pub(super) async fn breakdown(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
    Path(id): Path<String>,
    request: Request,
) -> Result<(HeaderMap, Vec<u8>)> {
    if !valid_id(&id) {
        return Err(Error::Missing);
    }
    let input: BreakdownInput = body(request, 1024).await?;
    check_owner(&input.owner, &account)?;
    let permit = slot(&state)?;
    let bytes = blocking(move || {
        let _permit = permit;
        let confirm = || {
            store::confirm_analysis_artifacts(
                &state.auth,
                &account,
                &id,
                &input.input_digest,
                &input.result_digest,
            )
        };
        confirm()?;
        store::with_replay_lease(&state.auth, &account, &id, |evidence| {
            let verified =
                state
                    .generation_checkpoints
                    .verified(&state.auth, &account, evidence)?;
            let run = verified.frozen_run()?;
            let breakdown = run
                .breakdown(verified.discovery(), input.payout)
                .map_err(|error| match error {
                    emotiona_contract::generation::Error::InvalidRange => Error::Invalid,
                    _ => Error::Corrupt,
                })?;
            let bytes = crate::encode_round(&BreakdownReport {
                version: 1,
                input_digest: input.input_digest.clone(),
                result_digest: input.result_digest.clone(),
                payout: input.payout,
                breakdown,
            })
            .map_err(|error| {
                if error.is_io() {
                    Error::ResponseTooLarge
                } else {
                    Error::Corrupt
                }
            })?;
            confirm()?;
            Ok(bytes)
        })
    })
    .await?;
    json_artifact(&digest(&bytes), bytes)
}

#[derive(Serialize)]
#[serde(
    tag = "method",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
enum Distribution {
    Enumerated {
        combinations: String,
        counts: BTreeMap<RoundAward, u64>,
        uncapped_maximum: Option<RoundAward>,
    },
    Unavailable {
        combinations: String,
        limit: u64,
    },
    RoundCounter(Box<RoundCounterAnalysis>),
    Unsupported {
        evaluator_version: u32,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Report {
    version: u8,
    input_digest: String,
    result_digest: String,
    snapshot_hash: String,
    cap: Amount,
    #[serde(skip_serializing_if = "Option::is_none")]
    maximum_return_policy: Option<MaximumReturnPolicy>,
    distribution: Distribution,
}

pub(super) async fn natural(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
    Path(id): Path<String>,
) -> Result<(HeaderMap, Vec<u8>)> {
    if !valid_id(&id) {
        return Err(Error::Missing);
    }
    let permit = slot(&state)?;
    let bytes = blocking(move || {
        let _permit = permit;
        let evidence = store::evidence(&state.auth, &account, &id)?;
        let (result_digest, _) = store::artifact(&state.auth, &account, &id, "result", false)?;
        let (snapshot, cap, limit) =
            generation::analysis_input(&evidence.input, &evidence.job.snapshot_hash)?;
        let distribution = distribution(&snapshot, cap, limit)?;
        // Account access or run retention may have changed during computation.
        let input_digest = digest(&evidence.input);
        store::confirm_analysis_artifacts(
            &state.auth,
            &account,
            &id,
            &input_digest,
            &result_digest,
        )?;
        Ok(serde_json::to_vec(&Report {
            version: 1,
            input_digest,
            result_digest,
            snapshot_hash: evidence.job.snapshot_hash,
            cap,
            maximum_return_policy: snapshot.maximum_return_policy(),
            distribution,
        })?)
    })
    .await?;
    json_artifact(&digest(&bytes), bytes)
}

fn distribution(snapshot: &ResolvedSnapshot, cap: Amount, limit: u64) -> Result<Distribution> {
    if let Some(composed) = snapshot.composed() {
        match composed.try_round_counter_analysis() {
            Ok(Some(analysis)) => {
                return Ok(Distribution::RoundCounter(Box::new(analysis.clone())));
            }
            Ok(None) => {}
            Err(msg) => return Err(Error::ExportBlocked(msg.to_owned())),
        }
    }
    let evaluator_version = snapshot.snapshot().evaluator_version;
    if snapshot.is_multi_spin()
        || !matches!(
            evaluator_version,
            LINES_EVALUATOR_VERSION
                | independent::EVALUATOR_VERSION
                | win_rules::EVALUATOR_VERSION
                | win_rules::TOPOLOGY_EVALUATOR_VERSION
        )
    {
        return Ok(Distribution::Unsupported { evaluator_version });
    }
    let policy = snapshot.maximum_return_policy();
    let clips = policy.is_none_or(|policy| policy.kind == PolicyKind::CappedContinuation);
    // Use the natural distribution before pool eligibility. For either clipping
    // policy a single-spin grid settles at the lesser of its total and the cap.
    match enumerate_round_awards(snapshot, None, limit) {
        Ok(exact) => {
            let maximum = exact.counts.last_key_value().map(|(payout, _)| *payout);
            let mut counts = BTreeMap::new();
            for (payout, count) in exact.counts {
                let credited = if clips {
                    payout.min(cap.into())
                } else {
                    payout
                };
                *counts.entry(credited).or_default() += count;
            }
            Ok(Distribution::Enumerated {
                combinations: exact.combinations.to_string(),
                counts,
                uncapped_maximum: maximum
                    .filter(|max| policy.is_some() || max.as_amount().is_some()),
            })
        }
        Err(EnumerationError::CombinationLimit {
            combinations,
            limit,
        }) => Ok(Distribution::Unavailable {
            combinations: combinations.to_string(),
            limit,
        }),
        Err(_) => Err(Error::Corrupt),
    }
}
