use axum::{
    extract::{Request, State},
    http::{
        StatusCode,
        header::{CACHE_CONTROL, CONTENT_TYPE},
    },
    response::{IntoResponse, Response},
};
use emotiona_contract::{
    composed::{
        EVALUATOR_VERSION as COMPOSED_VERSION, ForcedComposedOptions, forced_composed_round,
    },
    free_spins::{EVALUATOR_VERSION as FREE_SPINS_VERSION, test_final_spin_retrigger},
    grid_effects::{EVALUATOR_VERSION as GRID_EFFECTS_VERSION, test_grid_effects},
    maximum_return::RoundMaximumReturn,
    resolution::resolve_lines,
    round::{
        ForcedRound, RoundCounterState, RoundError, Rules, play_resolved_round_bounded,
        play_resolved_round_with_counter_bounded,
    },
    stream::Seed,
};
use serde::Deserialize;
use serde_json::value::RawValue;

use crate::{
    ApiError, AppState, MAX_RESPONSE_BYTES, MAX_V8_REQUEST_BYTES, RoundFailureDetail, encode_round,
    handle_with_limit, log_round_failure, request::json_body, round_response_too_large, seed_hex,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input<'a> {
    #[serde(borrow)]
    draft: &'a RawValue,
    seed: Seed,
    rules: Rules,
    #[serde(default, rename = "includeExecutionEvidence")]
    include_execution_evidence: bool,
    #[serde(rename = "forcedSymbol")]
    forced_symbol: Option<String>,
    #[serde(default, rename = "forceEnterFeatures")]
    force_enter_features: Vec<String>,
    #[serde(default, rename = "forceFinalSpinRetrigger")]
    force_final_spin_retrigger: bool,
    #[serde(default, rename = "forceFinalSpinReset")]
    force_final_spin_reset: bool,
    #[serde(default, rename = "forceHoldSpinFullGrid")]
    force_hold_spin_full_grid: bool,
    #[serde(default, rename = "forceStageCrossing")]
    force_stage_crossing: bool,
    #[serde(default, rename = "entryCounter")]
    entry_counter: Option<u32>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Scenario<'a> {
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    snapshot_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    round_counter: Option<RoundCounterState>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rules: Option<Rules>,
    #[serde(skip_serializing_if = "Option::is_none")]
    maximum_return: Option<RoundMaximumReturn>,
    events: &'a [emotiona_contract::round::Event],
}

pub(super) async fn replay(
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

pub(super) async fn test_feature(
    State(state): State<AppState>,
    request: Request,
) -> Result<Response, ApiError> {
    handle_with_limit(
        request,
        Some(state.run_limit),
        state.run_gate,
        MAX_V8_REQUEST_BYTES,
        |body| calculate_round(body, true),
    )
    .await
}

fn calculate(body: &[u8]) -> Result<Response, ApiError> {
    calculate_round(body, false)
}

fn calculate_round(body: &[u8], forced: bool) -> Result<Response, ApiError> {
    let input: Input<'_> = serde_json::from_str(json_body(body)?.get())
        .map_err(|_| ApiError::invalid_spec("round"))?;
    let has_v8_forced_options = !input.force_enter_features.is_empty()
        || input.force_final_spin_retrigger
        || input.force_final_spin_reset
        || input.force_hold_spin_full_grid
        || input.force_stage_crossing;
    let snapshot = resolve_lines(input.draft.get()).map_err(|_| ApiError::invalid_spec("draft"))?;
    let encode_scenario = |kind, trace: &ForcedRound| {
        let maximum_return = trace.maximum_return();
        let round_counter = trace.round_counter();
        encode_round(&Scenario {
            kind,
            snapshot_id: round_counter.map(|_| trace.snapshot_id()),
            round_counter,
            rules: (input.include_execution_evidence || maximum_return.is_some())
                .then_some(input.rules),
            events: trace.events(),
            maximum_return,
        })
    };
    let is_composed = snapshot.composed().is_some();
    let math_hash = snapshot.math_hash().to_owned();
    let seed_ref = seed_hex(input.seed);
    let fail = |error: RoundError| round_error(error, is_composed, &math_hash, &seed_ref);
    let encoded = match (
        forced,
        snapshot.snapshot().evaluator_version,
        input.forced_symbol,
        has_v8_forced_options,
    ) {
        (true, COMPOSED_VERSION, forced_base_symbol, _) => {
            let options = ForcedComposedOptions {
                forced_base_symbol,
                force_enter_features: input.force_enter_features,
                force_final_spin_retrigger: input.force_final_spin_retrigger,
                force_final_spin_reset: input.force_final_spin_reset,
                force_hold_spin_full_grid: input.force_hold_spin_full_grid,
                force_stage_crossing: input.force_stage_crossing,
                entry_counter: input.entry_counter,
            };
            let trace = forced_composed_round(
                &snapshot,
                input.seed,
                input.rules,
                Some(MAX_RESPONSE_BYTES),
                options,
            )
            .map_err(fail)?;
            encode_scenario("forced-composed", &trace)
        }
        (true, GRID_EFFECTS_VERSION, Some(symbol), false) => {
            let trace = test_grid_effects(
                &snapshot,
                input.seed,
                input.rules,
                MAX_RESPONSE_BYTES,
                &symbol,
            )
            .map_err(fail)?;
            encode_scenario("forced-grid-effects", &trace)
        }
        (true, FREE_SPINS_VERSION, None, false) => {
            let trace =
                test_final_spin_retrigger(&snapshot, input.seed, input.rules, MAX_RESPONSE_BYTES)
                    .map_err(fail)?;
            encode_scenario("forced-final-spin", &trace)
        }
        (false, _, None, false) => {
            let round = if snapshot.has_round_counter() || input.entry_counter.is_some() {
                play_resolved_round_with_counter_bounded(
                    &snapshot,
                    input.seed,
                    input.rules,
                    input.entry_counter,
                    Some(MAX_RESPONSE_BYTES),
                )
                .map_err(fail)?
            } else {
                play_resolved_round_bounded(&snapshot, input.seed, input.rules, MAX_RESPONSE_BYTES)
                    .map_err(fail)?
            };
            encode_round(&round)
        }
        (true, _, _, _) => return Err(ApiError::invalid_spec("draft")),
        (false, _, _, _) => return Err(ApiError::invalid_spec("round")),
    };
    let bytes = encoded.map_err(|error| {
        if error.is_io() {
            round_response_too_large()
        } else {
            ApiError::internal()
        }
    })?;
    Ok((
        [
            (CACHE_CONTROL, "private, no-store"),
            (CONTENT_TYPE, "application/json"),
        ],
        bytes,
    )
        .into_response())
}

fn round_error(error: RoundError, is_composed: bool, math_hash: &str, seed_ref: &str) -> ApiError {
    let (code, message) = match error {
        RoundError::InvalidRules => (
            "invalid_round_rules",
            "Set a positive cap and valid step limit.",
        ),
        RoundError::InvalidState => (
            "invalid_round_state",
            "Provide an explicit entryCounter (0–6) for paid-round counter games, and omit it for stateless games.",
        ),
        RoundError::StepLimit => (
            "round_step_limit",
            "The round did not complete within its step budget.",
        ),
        RoundError::GridRepeatLimit => (
            "grid_repeat_limit",
            "The cascade still has winning cells at its repeat limit.",
        ),
        RoundError::LedgerLimit if !is_composed => return round_response_too_large(),
        RoundError::LedgerLimit => (
            "round_ledger_limit",
            "The round ledger exceeded its byte limit.",
        ),
        _ => (
            "round_evaluation_failed",
            "The round could not be completed.",
        ),
    };
    let detail = RoundFailureDetail {
        reason: code,
        math_hash: math_hash.to_owned(),
        seed_ref: Some(seed_ref.to_owned()),
        session_ref: None,
        spin_index: None,
    };
    log_round_failure("seeded_round", &detail);
    ApiError::new(
        StatusCode::UNPROCESSABLE_ENTITY,
        code,
        message,
        Some("round"),
    )
    .with_round_failure(detail)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;
    use serde_json::Value;

    async fn read_error(api_err: ApiError) -> (StatusCode, Value) {
        let resp = api_err.into_response();
        let status = resp.status();
        let bytes = to_bytes(resp.into_body(), 16 * 1024).await.unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        (status, body)
    }

    #[tokio::test]
    async fn ledger_limit_preserves_legacy_500_and_gives_v8_422_distinct_from_response_overflow() {
        let hash = "a".repeat(64);
        let seed = "b".repeat(64);

        let (legacy_status, legacy_body) =
            read_error(round_error(RoundError::LedgerLimit, false, &hash, &seed)).await;
        assert_eq!(legacy_status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(legacy_body["error"]["code"], "response_too_large");

        let (v8_status, v8_body) =
            read_error(round_error(RoundError::LedgerLimit, true, &hash, &seed)).await;
        assert_eq!(v8_status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(v8_body["error"]["code"], "round_ledger_limit");
        assert_eq!(v8_body["error"]["reason"], "round_ledger_limit");
        assert_eq!(v8_body["error"]["mathHash"], hash);
        assert_eq!(v8_body["error"]["seedRef"], seed);

        let (overflow_status, overflow_body) = read_error(round_response_too_large()).await;
        assert_eq!(overflow_status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(overflow_body["error"]["code"], "response_too_large");
        assert!(overflow_body["error"].get("reason").is_none());
    }
}
