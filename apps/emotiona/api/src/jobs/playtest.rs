use std::collections::BTreeMap;

use axum::{
    Extension,
    extract::{Path, Request, State},
    http::header::{CACHE_CONTROL, CONTENT_TYPE},
    response::{IntoResponse, Response},
};
use emotiona_contract::{
    Amount,
    feasibility::Share,
    round::{GeneratedRound, RoundError, play_resolved_round_bounded},
    stream::Seed,
};
use serde::{Deserialize, Serialize};

use super::{
    Error, Result, blocking, body, check_owner, generation, input::digest, slot, store, valid_id,
};
use crate::{
    AppState, MAX_RESPONSE_BYTES, RoundFailureDetail,
    auth::CurrentAccount,
    encode_round_with_limit, log_round_failure,
    playtest::{consume_round_budget, count_feature_entries, seed_tag, spin_seed, validate_batch},
    seed_hex,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
enum Source {
    Natural,
    Final,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Input {
    owner: String,
    input_digest: String,
    result_digest: String,
    source: Source,
    session_seed: Seed,
    start_index: u32,
    count: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PoolOutcome {
    ordinal: u32,
    payout: Amount,
    bucket_probability: Share,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JobPlaytestRound {
    index: u32,
    seed_tag: String,
    round: GeneratedRound,
    feature_entries: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pool_outcome: Option<PoolOutcome>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JobPlaytestBatch<'a> {
    version: u8,
    source: Source,
    input_digest: &'a str,
    result_digest: &'a str,
    session_seed: Seed,
    start_index: u32,
    rounds: Vec<JobPlaytestRound>,
}

pub(super) async fn playtest(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
    Path(id): Path<String>,
    request: Request,
) -> Result<Response> {
    if !valid_id(&id) {
        return Err(Error::Missing);
    }
    let input: Input = body(request, 1024).await?;
    check_owner(&input.owner, &account)?;
    if validate_batch(input.start_index, input.count).is_err() {
        return Err(Error::Invalid);
    }
    let permit = slot(&state)?;
    let bytes = blocking(move || {
        let _permit = permit;
        execute_job_playtest(&state, &account, &id, input, MAX_RESPONSE_BYTES)
    })
    .await?;
    Ok((
        [
            (CACHE_CONTROL, "private, no-store"),
            (CONTENT_TYPE, "application/json"),
        ],
        bytes,
    )
        .into_response())
}

fn execute_job_playtest(
    state: &AppState,
    account: &CurrentAccount,
    id: &str,
    input: Input,
    max_response_bytes: usize,
) -> Result<Vec<u8>> {
    let confirm = || {
        store::confirm_analysis_artifacts(
            &state.auth,
            account,
            id,
            &input.input_digest,
            &input.result_digest,
        )
    };
    confirm()?;
    let evidence = store::evidence(&state.auth, account, id)?;
    if digest(&evidence.input) != input.input_digest {
        return Err(Error::Missing);
    }

    let math_hash = evidence.job.snapshot_hash.clone();
    let session_ref = seed_hex(input.session_seed);
    let mut remaining_bytes = max_response_bytes;
    let mut rounds = Vec::with_capacity(input.count as usize);

    match input.source {
        Source::Natural => {
            let (snapshot, cap, _) =
                generation::analysis_input(&evidence.input, &evidence.job.snapshot_hash)?;
            let rules = snapshot.default_rules(Some(cap));
            for offset in 0..input.count {
                let index = input.start_index + offset;
                let derived = spin_seed(input.session_seed, index);
                let round = play_resolved_round_bounded(&snapshot, derived, rules, remaining_bytes)
                    .map_err(|error| {
                        playtest_round_error(error, &math_hash, derived, &session_ref, index)
                    })?;
                if !consume_round_budget(&mut remaining_bytes, &round) {
                    return Err(batch_too_large(&math_hash, derived, &session_ref, index));
                }
                let feature_entries = count_feature_entries(&round);
                rounds.push(JobPlaytestRound {
                    index,
                    seed_tag: seed_tag(derived),
                    round,
                    feature_entries,
                    pool_outcome: None,
                });
            }
        }
        Source::Final => {
            let verified = state
                .generation_checkpoints
                .verified(&state.auth, account, evidence)?;
            let run = verified.frozen_run()?;
            let pool = run
                .build_pool(verified.discovery())
                .map_err(|_| Error::Corrupt)?;
            if !pool.missing_probability().is_zero() {
                return Err(Error::SampleUnavailable(
                    "Final Pool playtest requires a replayable pool with complete probability coverage.",
                ));
            }
            let bucket_probabilities: BTreeMap<Amount, &Share> = pool
                .buckets()
                .iter()
                .map(|bucket| (bucket.payout, &bucket.probability))
                .collect();
            for offset in 0..input.count {
                let index = input.start_index + offset;
                let derived = spin_seed(input.session_seed, index);
                let outcome = run.sample(&pool, derived).map_err(|_| Error::Corrupt)?;
                let bucket_probability = (*bucket_probabilities
                    .get(&outcome.payout)
                    .ok_or(Error::Corrupt)?)
                .clone();
                let round = run
                    .replay_bounded(outcome, remaining_bytes)
                    .map_err(|error| match error {
                        emotiona_contract::generation::Error::Replay(round_error) => {
                            playtest_round_error(
                                round_error,
                                &math_hash,
                                outcome.seed,
                                &session_ref,
                                index,
                            )
                        }
                        _ => Error::Corrupt,
                    })?;
                if !consume_round_budget(&mut remaining_bytes, &round) {
                    return Err(batch_too_large(
                        &math_hash,
                        outcome.seed,
                        &session_ref,
                        index,
                    ));
                }
                let feature_entries = count_feature_entries(&round);
                rounds.push(JobPlaytestRound {
                    index,
                    seed_tag: seed_tag(derived),
                    round,
                    feature_entries,
                    pool_outcome: Some(PoolOutcome {
                        ordinal: outcome.ordinal,
                        payout: outcome.payout,
                        bucket_probability,
                    }),
                });
            }
        }
    }

    let batch = JobPlaytestBatch {
        version: 1,
        source: input.source,
        input_digest: &input.input_digest,
        result_digest: &input.result_digest,
        session_seed: input.session_seed,
        start_index: input.start_index,
        rounds,
    };
    let bytes = encode_round_with_limit(&batch, max_response_bytes).map_err(|error| {
        if error.is_io() {
            Error::ResponseTooLarge
        } else {
            Error::Corrupt
        }
    })?;
    confirm()?;
    Ok(bytes)
}

fn batch_too_large(math_hash: &str, seed: Seed, session_ref: &str, spin_index: u32) -> Error {
    let detail = RoundFailureDetail {
        reason: "round_ledger_limit",
        math_hash: math_hash.to_owned(),
        seed_ref: Some(seed_hex(seed)),
        session_ref: Some(session_ref.to_owned()),
        spin_index: Some(spin_index),
    };
    log_round_failure("jobs_playtest", &detail);
    Error::RoundFailed {
        message: "The playtest batch exceeds the response size limit. Try fewer spins.",
        detail: Box::new(detail),
    }
}

fn playtest_round_error(
    error: RoundError,
    math_hash: &str,
    seed: Seed,
    session_ref: &str,
    spin_index: u32,
) -> Error {
    let (reason, message) = match error {
        RoundError::StepLimit => (
            "round_step_limit",
            "A playtest round did not complete within its step budget.",
        ),
        RoundError::GridRepeatLimit => (
            "grid_repeat_limit",
            "A playtest cascade still has winning cells at its repeat limit.",
        ),
        RoundError::LedgerLimit => {
            return batch_too_large(math_hash, seed, session_ref, spin_index);
        }
        RoundError::Unfinished => (
            "round_unfinished",
            "A playtest round did not complete within its limits.",
        ),
        _ => return Error::Corrupt,
    };
    let detail = RoundFailureDetail {
        reason,
        math_hash: math_hash.to_owned(),
        seed_ref: Some(seed_hex(seed)),
        session_ref: Some(session_ref.to_owned()),
        spin_index: Some(spin_index),
    };
    log_round_failure("jobs_playtest", &detail);
    Error::RoundFailed {
        message,
        detail: Box::new(detail),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_limits_map_to_round_failed_with_identity() {
        let seed = [0x11_u8; 32];
        let session = seed_hex([0x22_u8; 32]);
        for (err, expected_reason) in [
            (RoundError::StepLimit, "round_step_limit"),
            (RoundError::GridRepeatLimit, "grid_repeat_limit"),
            (RoundError::LedgerLimit, "round_ledger_limit"),
            (RoundError::Unfinished, "round_unfinished"),
        ] {
            let mapped = playtest_round_error(err, "abcd", seed, &session, 3);
            match mapped {
                Error::RoundFailed { detail, .. } => {
                    assert_eq!(detail.reason, expected_reason);
                    assert_eq!(detail.math_hash, "abcd");
                    assert_eq!(detail.seed_ref.as_deref(), Some(seed_hex(seed).as_str()));
                    assert_eq!(detail.session_ref.as_deref(), Some(session.as_str()));
                    assert_eq!(detail.spin_index, Some(3));
                }
                other => panic!("expected RoundFailed, got {other:?}"),
            }
        }
    }
}
