use std::io;

use axum::{
    extract::{Request, State},
    http::{
        StatusCode,
        header::{CACHE_CONTROL, CONTENT_TYPE},
    },
    response::{IntoResponse, Response},
};
use emotiona_contract::{
    resolution::resolve_lines,
    round::{GeneratedRound, Payload, RoundError, Rules, play_resolved_round_bounded},
    stream::Seed,
};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use sha2::{Digest, Sha256};

use crate::{
    ApiError, AppState, MAX_RESPONSE_BYTES, MAX_V8_REQUEST_BYTES, RoundFailureDetail,
    encode_round_with_limit, handle_with_limit, log_round_failure, request::json_body, seed_hex,
};

pub(crate) const MAX_PLAYTEST_BATCH: u32 = 25;
const PLAYTEST_SEED_DOMAIN: &[u8] = b"emotiona-playtest-v1\0";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NaturalInput<'a> {
    #[serde(borrow)]
    draft: &'a RawValue,
    session_seed: Seed,
    start_index: u32,
    count: u32,
    rules: Rules,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NaturalRound {
    index: u32,
    seed_tag: String,
    round: GeneratedRound,
    feature_entries: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NaturalBatch {
    version: u8,
    source: &'static str,
    snapshot_id: String,
    session_seed: Seed,
    start_index: u32,
    rounds: Vec<NaturalRound>,
}

/// Derives the deterministic 32-byte per-spin seed for playtest execution:
/// `SHA-256("emotiona-playtest-v1\0" || session_seed[32] || spin_index_be_u32)`.
///
/// Strictly disjoint from generation discovery seeds and `emotiona-analysis-sampling-v1`.
pub(crate) fn spin_seed(session_seed: Seed, spin_index: u32) -> Seed {
    Sha256::new()
        .chain_update(PLAYTEST_SEED_DOMAIN)
        .chain_update(session_seed)
        .chain_update(spin_index.to_be_bytes())
        .finalize()
        .into()
}

pub(crate) fn seed_tag(seed: Seed) -> String {
    format!(
        "{:02x}{:02x}{:02x}{:02x}",
        seed[0], seed[1], seed[2], seed[3]
    )
}

pub(crate) fn count_feature_entries(round: &GeneratedRound) -> usize {
    round
        .events()
        .iter()
        .filter(|event| matches!(event.payload, Payload::FeatureEntered))
        .count()
}

pub(crate) fn validate_batch(start_index: u32, count: u32) -> Result<(), &'static str> {
    if !(1..=MAX_PLAYTEST_BATCH).contains(&count) {
        return Err("count");
    }
    if start_index.checked_add(count - 1).is_none() {
        return Err("startIndex");
    }
    Ok(())
}

/// Deducts the exact serialized JSON byte size of `round` from `remaining`.
/// Returns `false` if serializing `round` would exceed the remaining budget.
pub(crate) fn consume_round_budget(remaining: &mut usize, round: &GeneratedRound) -> bool {
    struct BudgetCounter(usize);

    impl io::Write for BudgetCounter {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.0 = self
                .0
                .checked_sub(bytes.len())
                .ok_or_else(|| io::Error::other("playtest batch exceeds response byte budget"))?;
            Ok(bytes.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    let mut counter = BudgetCounter(*remaining);
    if serde_json::to_writer(&mut counter, round).is_err() {
        return false;
    }
    *remaining = counter.0;
    true
}

pub(super) async fn natural(
    State(state): State<AppState>,
    request: Request,
) -> Result<Response, ApiError> {
    handle_with_limit(
        request,
        Some(state.run_limit),
        state.run_gate,
        MAX_V8_REQUEST_BYTES,
        |body| calculate_natural(body, MAX_RESPONSE_BYTES),
    )
    .await
}

fn calculate_natural(body: &[u8], max_response_bytes: usize) -> Result<Response, ApiError> {
    let input: NaturalInput<'_> = serde_json::from_str(json_body(body)?.get())
        .map_err(|_| ApiError::invalid_spec("playtest"))?;
    if let Err(field) = validate_batch(input.start_index, input.count) {
        return Err(ApiError::invalid_spec(field));
    }
    let snapshot = resolve_lines(input.draft.get()).map_err(|_| ApiError::invalid_spec("draft"))?;

    let math_hash = snapshot.math_hash().to_owned();
    let session_ref = seed_hex(input.session_seed);
    let mut remaining_bytes = max_response_bytes;
    let mut rounds = Vec::with_capacity(input.count as usize);
    for offset in 0..input.count {
        let index = input.start_index + offset;
        let derived = spin_seed(input.session_seed, index);
        // Each spin gets the whole ledger limit, so only its own size can
        // fail it. The batch budget is charged afterwards.
        let round =
            play_resolved_round_bounded(&snapshot, derived, input.rules, max_response_bytes)
                .map_err(|error| round_error(error, &math_hash, derived, &session_ref, index))?;
        if !consume_round_budget(&mut remaining_bytes, &round) {
            return Err(batch_too_large());
        }
        let feature_entries = count_feature_entries(&round);
        rounds.push(NaturalRound {
            index,
            seed_tag: seed_tag(derived),
            round,
            feature_entries,
        });
    }

    let batch = NaturalBatch {
        version: 1,
        source: "natural-draft",
        snapshot_id: math_hash,
        session_seed: input.session_seed,
        start_index: input.start_index,
        rounds,
    };
    let bytes = encode_round_with_limit(&batch, max_response_bytes).map_err(|error| {
        if error.is_io() {
            batch_too_large()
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

/// Every spin in the batch settled, so no round failure is reported.
fn batch_too_large() -> ApiError {
    ApiError::new(
        StatusCode::UNPROCESSABLE_ENTITY,
        "response_too_large",
        "The playtest batch exceeds the response size limit. Try fewer spins.",
        Some("round"),
    )
}

fn round_error(
    error: RoundError,
    math_hash: &str,
    derived: Seed,
    session_ref: &str,
    spin_index: u32,
) -> ApiError {
    let (code, message) = match error {
        RoundError::InvalidRules => (
            "invalid_round_rules",
            "Set a positive cap and valid step limit.",
        ),
        RoundError::InvalidState => (
            "invalid_round_state",
            "Paid-round counter games must use the stateful counter Playtest endpoint.",
        ),
        RoundError::StepLimit => (
            "round_step_limit",
            "The round did not complete within its step budget.",
        ),
        RoundError::GridRepeatLimit => (
            "grid_repeat_limit",
            "The cascade still has winning cells at its repeat limit.",
        ),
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
        seed_ref: Some(seed_hex(derived)),
        session_ref: Some(session_ref.to_owned()),
        spin_index: Some(spin_index),
    };
    log_round_failure("playtest", &detail);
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
    use serde_json::json;

    #[test]
    fn spin_seed_matches_explicit_sha256_domain_separation() {
        let session = [0x5au8; 32];
        let index = 42u32;
        let expected: Seed = Sha256::new()
            .chain_update(b"emotiona-playtest-v1\0")
            .chain_update(session)
            .chain_update(index.to_be_bytes())
            .finalize()
            .into();
        let actual = spin_seed(session, index);
        assert_eq!(actual, expected);
        assert_eq!(
            seed_tag(actual),
            format!(
                "{:02x}{:02x}{:02x}{:02x}",
                expected[0], expected[1], expected[2], expected[3]
            )
        );

        let analysis_sampling: Seed = Sha256::new()
            .chain_update(b"emotiona-analysis-sampling-v1\0")
            .chain_update(session)
            .chain_update(index.to_be_bytes())
            .finalize()
            .into();
        assert_ne!(actual, analysis_sampling);
        assert_ne!(actual, spin_seed(session, index + 1));
    }

    #[test]
    fn validate_batch_enforces_count_and_u32_index_bounds() {
        assert_eq!(validate_batch(0, 0), Err("count"));
        assert_eq!(validate_batch(0, 1), Ok(()));
        assert_eq!(validate_batch(0, 25), Ok(()));
        assert_eq!(validate_batch(0, 26), Err("count"));
        assert_eq!(validate_batch(u32::MAX, 1), Ok(()));
        assert_eq!(validate_batch(u32::MAX, 2), Err("startIndex"));
        assert_eq!(validate_batch(u32::MAX - 24, 25), Ok(()));
        assert_eq!(validate_batch(u32::MAX - 23, 25), Err("startIndex"));
    }

    #[test]
    fn natural_batch_enforces_aggregate_response_byte_budget() {
        let draft: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../libs/emotiona/contract/tests/fixtures/free-spins-v5.json"
        ))
        .unwrap();
        let body = json!({
            "draft": draft,
            "sessionSeed": vec![7u8; 32],
            "startIndex": 0,
            "count": 2,
            "rules": { "stepLimit": 4096, "cap": null }
        })
        .to_string();

        // Not even one round fits, so the round ledger is the limit.
        let err = calculate_natural(body.as_bytes(), 256).unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.body.code, "round_ledger_limit");
    }

    #[tokio::test]
    async fn natural_batch_overflow_of_successful_spins_is_not_a_ledger_failure() {
        let draft: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../libs/emotiona/contract/tests/fixtures/free-spins-v5.json"
        ))
        .unwrap();
        let body = |start: u32, count: u32| {
            json!({
                "draft": draft,
                "sessionSeed": vec![7u8; 32],
                "startIndex": start,
                "count": count,
                "rules": { "stepLimit": 4096, "cap": null }
            })
            .to_string()
        };
        // Room for the largest of the three spins on its own, not for all three.
        let mut budget = 0;
        for index in 0..3 {
            let response =
                calculate_natural(body(index, 1).as_bytes(), MAX_RESPONSE_BYTES).unwrap();
            let bytes = axum::body::to_bytes(response.into_body(), MAX_RESPONSE_BYTES)
                .await
                .unwrap();
            budget = budget.max(bytes.len());
        }

        let err = calculate_natural(body(0, 3).as_bytes(), budget).unwrap_err();
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(err.body.code, "response_too_large");
        assert!(err.body.round_failure.is_none());
    }
}
