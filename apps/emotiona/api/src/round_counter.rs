use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex, OnceLock},
};

use axum::{
    Extension, Router,
    body::Body,
    extract::{Request, State},
    http::{
        HeaderValue, StatusCode,
        header::{CACHE_CONTROL, CONTENT_DISPOSITION, CONTENT_TYPE},
    },
    response::{IntoResponse, Response},
    routing::post,
};
use emotiona_contract::{
    Amount, Share,
    composed::BASE_WAGER,
    feasibility::{PlanInput, assess, inspect_support},
    maximum_return::MaximumReturnPolicy,
    resolution::resolve_lines,
    round::{GeneratedRound, RoundError, Rules, play_resolved_round_with_counter_bounded},
    round_counter::{ROUND_COUNTER_THRESHOLD, RoundCounterAnalysis, enumerate_round_counter},
    stream::Seed,
};
use emotiona_export::{
    Kind, Origin, RoundCounterPackageSettings, encode_round_counter_package,
    read_round_counter_package,
};
use rusqlite::{Connection, OptionalExtension as _, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use sha2::{Digest, Sha256};

use crate::{
    ApiError, AppState, AuthError, MAX_RESPONSE_BYTES, MAX_V8_REQUEST_BYTES,
    auth::CurrentAccount,
    encode, encode_round_with_limit,
    playtest::{seed_tag, spin_seed},
    request::json_body,
};

const MAX_PACKAGE_BYTES: usize = 32 * 1024 * 1024;
const DEFAULT_WALLET_BALANCE: i64 = 100_000_000;
const MAX_ANALYSIS_CACHE_ENTRIES: usize = 64;

fn cached_round_counter_analysis(
    snapshot: &emotiona_contract::resolution::ResolvedSnapshot,
) -> Result<Arc<RoundCounterAnalysis>, &'static str> {
    static CACHE: OnceLock<Mutex<BTreeMap<String, Arc<RoundCounterAnalysis>>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(BTreeMap::new()));
    let key = snapshot.math_hash();
    if let Ok(guard) = cache.lock()
        && let Some(hit) = guard.get(key)
    {
        return Ok(Arc::clone(hit));
    }
    let analysis = Arc::new(enumerate_round_counter(snapshot)?);
    if let Ok(mut guard) = cache.lock() {
        if guard.len() >= MAX_ANALYSIS_CACHE_ENTRIES {
            guard.clear();
        }
        guard.insert(key.to_owned(), Arc::clone(&analysis));
    }
    Ok(analysis)
}

fn share_within_ppm(actual: &Share, target: &Share, tolerance_ppm: u32) -> bool {
    let diff = if actual >= target {
        actual - target
    } else {
        target - actual
    };
    let bound = Share::new(u64::from(tolerance_ppm), 1_000_000).expect("nonzero denominator");
    diff <= bound
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS playtest_round_counters (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    revision_key TEXT NOT NULL,
    stake_micros INTEGER NOT NULL CHECK (stake_micros > 0),
    counter INTEGER NOT NULL CHECK (counter >= 0 AND counter <= 6),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, revision_key, stake_micros)
);
CREATE TABLE IF NOT EXISTS playtest_round_counter_wallets (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    revision_key TEXT NOT NULL,
    balance_micros INTEGER NOT NULL,
    debited_rounds INTEGER NOT NULL DEFAULT 0 CHECK (debited_rounds >= 0),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, revision_key)
);
CREATE TABLE IF NOT EXISTS playtest_round_counter_settlements (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    round_id TEXT NOT NULL,
    revision_key TEXT NOT NULL,
    stake_micros INTEGER NOT NULL CHECK (stake_micros > 0),
    request_digest TEXT NOT NULL,
    entry_counter INTEGER NOT NULL CHECK (entry_counter >= 0 AND entry_counter <= 6),
    exit_counter INTEGER NOT NULL CHECK (exit_counter >= 0 AND exit_counter <= 6),
    wager_micros INTEGER NOT NULL CHECK (wager_micros > 0),
    payout_micros INTEGER NOT NULL CHECK (payout_micros >= 0),
    response_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, round_id)
);
CREATE INDEX IF NOT EXISTS playtest_rc_settlements_rev
    ON playtest_round_counter_settlements(account_id, revision_key, stake_micros);
";

pub(crate) fn migrate(connection: &mut Connection) -> Result<(), AuthError> {
    let tx = Transaction::new(connection, TransactionBehavior::Immediate)?;
    tx.execute_batch(SCHEMA)?;
    tx.commit()?;
    Ok(())
}

pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/studio/round-counter/analysis", post(analysis))
        .route("/api/studio/round-counter/package", post(package))
        .route("/api/studio/playtest/counter-state", post(counter_state))
        .route("/api/studio/playtest/counter-spin", post(counter_spin))
}

fn valid_token(id: &str, max_len: usize) -> bool {
    (1..=max_len).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b':'))
}

fn revision_binds_math(revision_key: &str, math_hash: &str) -> bool {
    revision_key == math_hash || revision_key.ends_with(&format!(":{math_hash}"))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AnalysisInput<'a> {
    #[serde(borrow)]
    draft: &'a RawValue,
}

async fn analysis(State(state): State<AppState>, request: Request) -> Result<Response, ApiError> {
    crate::handle_with_limit(
        request,
        Some(state.run_limit),
        state.run_gate,
        MAX_V8_REQUEST_BYTES,
        |body| {
            let input: AnalysisInput<'_> = serde_json::from_str(json_body(body)?.get())
                .map_err(|_| ApiError::invalid_spec("analysis"))?;
            let snapshot =
                resolve_lines(input.draft.get()).map_err(|_| ApiError::invalid_spec("draft"))?;
            let report = cached_round_counter_analysis(&snapshot).map_err(|msg| {
                ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "invalid_round_counter",
                    msg,
                    Some("draft"),
                )
            })?;
            let mut response = encode(report.as_ref())?;
            response
                .headers_mut()
                .insert(CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
            Ok(response)
        },
    )
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PackageInput<'a> {
    #[serde(borrow)]
    draft: &'a RawValue,
    cap: Amount,
    min_distinct_seeds_per_group: u32,
    #[serde(default)]
    seed_prefix: Option<[u8; 24]>,
    #[serde(default)]
    max_search_per_state: Option<u32>,
    #[serde(default)]
    run_id: Option<String>,
    #[serde(default)]
    revision_id: Option<String>,
    plan: PlanInput,
    expected_math_hash: String,
    approved_rtp: Share,
    approved_hit_rate: Share,
    #[serde(default)]
    rtp_tolerance_ppm: Option<u32>,
    #[serde(default)]
    hit_tolerance_ppm: Option<u32>,
}

async fn package(State(state): State<AppState>, request: Request) -> Result<Response, ApiError> {
    crate::handle_with_limit(
        request,
        Some(state.run_limit),
        state.run_gate,
        MAX_V8_REQUEST_BYTES,
        |body| {
            let input: PackageInput<'_> = serde_json::from_str(json_body(body)?.get())
                .map_err(|_| ApiError::invalid_spec("package"))?;
            let snapshot =
                resolve_lines(input.draft.get()).map_err(|_| ApiError::invalid_spec("draft"))?;
            if !snapshot.has_round_counter() {
                return Err(ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "invalid_round_counter",
                    "v10 package requires a paid-round counter game.",
                    Some("draft"),
                ));
            }
            if input.expected_math_hash != snapshot.math_hash() {
                return Err(ApiError::new(
                    StatusCode::CONFLICT,
                    "stale_revision_state",
                    "The approved run mathHash does not match the submitted draft.",
                    Some("expectedMathHash"),
                ));
            }
            let analysis = cached_round_counter_analysis(&snapshot).map_err(|msg| {
                ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "invalid_round_counter",
                    msg,
                    Some("draft"),
                )
            })?;
            if analysis.validate_cap(Some(input.cap)).is_err() {
                return Err(ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "round_counter_export_blocked",
                    format!(
                        "Cap must be a whole wager multiple covering the largest combined award ({}).",
                        analysis.max_combined_award.0
                    ),
                    Some("cap"),
                ));
            }
            // Enforce mandatory Targets feasibility & tolerance checks before serialization.
            if input.plan.cap != input.cap {
                return Err(ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "round_counter_export_blocked",
                    "Targets cap disagrees with requested package cap.",
                    Some("plan"),
                ));
            }
            let evidence = inspect_support(
                &snapshot,
                input.plan.cap,
                emotiona_contract::round_counter::MAX_ROUND_COUNTER_COMBINATIONS,
                &[],
                0,
            )
            .map_err(|err| {
                ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "round_counter_export_blocked",
                    format!("Could not verify Targets evidence: {err:?}"),
                    Some("plan"),
                )
            })?;
            let assessment = assess(&snapshot, &input.plan, &evidence);
            if !assessment.blockers.is_empty() {
                return Err(ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "round_counter_export_blocked",
                    "Targets feasibility check has unresolved blockers; export is blocked.",
                    Some("plan"),
                ));
            }
            let rtp_tol = input.rtp_tolerance_ppm.unwrap_or(0);
            let hit_tol = input.hit_tolerance_ppm.unwrap_or(0);
            if rtp_tol > 50_000 || hit_tol > 50_000 {
                return Err(ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "round_counter_export_blocked",
                    "Approved run tolerance exceeds the 5% (50,000 ppm) ceiling.",
                    Some("rtpTolerancePpm"),
                ));
            }
            if !share_within_ppm(&analysis.stationary_rtp, &input.approved_rtp, rtp_tol) {
                return Err(ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "round_counter_export_blocked",
                    "Stationary RTP is outside the approved run tolerance.",
                    Some("approvedRtp"),
                ));
            }
            if !share_within_ppm(&analysis.stationary_hit_rate, &input.approved_hit_rate, hit_tol) {
                return Err(ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "round_counter_export_blocked",
                    "Stationary hit rate is outside the approved run tolerance.",
                    Some("approvedHitRate"),
                ));
            }
            let max_search = input.max_search_per_state.unwrap_or(50_000);
            let settings = RoundCounterPackageSettings {
                cap: input.cap,
                min_distinct_seeds_per_group: input.min_distinct_seeds_per_group,
                seed_prefix: input.seed_prefix.unwrap_or([0_u8; 24]),
                max_search_per_state: max_search,
            };
            let run_id = input
                .run_id
                .unwrap_or_else(|| "round-counter-export".into());
            let input_digest = format!("{:x}", Sha256::digest(input.draft.get().as_bytes()));
            let origin = Origin {
                run_id,
                revision_id: input.revision_id,
                input_digest: input_digest.clone(),
                result_digest: snapshot.math_hash().to_owned(),
            };
            let bytes = encode_round_counter_package(
                Kind::Verified,
                origin,
                &snapshot,
                settings,
                MAX_PACKAGE_BYTES,
            )
            .map_err(|err| {
                ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "round_counter_export_blocked",
                    err.to_string(),
                    Some("package"),
                )
            })?;
            // Required download check: reopen serialized bytes via consumer reader, replay every
            // retained seed, and compare against the approved analysis/run before release.
            let verified = read_round_counter_package(bytes.as_slice(), None).map_err(|err| {
                ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "round_counter_export_blocked",
                    format!("Package verification failed: {err}"),
                    Some("package"),
                )
            })?;
            if verified.math_hash != snapshot.math_hash()
                || verified.state_table.stationary_rtp != analysis.stationary_rtp
                || verified.state_table.stationary_hit_rate != analysis.stationary_hit_rate
                || verified.state_table.cap != input.cap
                || verified.state_table.min_distinct_seeds_per_group
                    != input.min_distinct_seeds_per_group
            {
                return Err(ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "round_counter_export_blocked",
                    "Reopened package disagrees with the approved run analysis.",
                    Some("package"),
                ));
            }
            let mut response = Response::new(Body::from(bytes));
            response
                .headers_mut()
                .insert(CONTENT_TYPE, HeaderValue::from_static("application/x-tar"));
            response
                .headers_mut()
                .insert(CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
            response.headers_mut().insert(
                CONTENT_DISPOSITION,
                HeaderValue::from_static("attachment; filename=\"emotiona-round-counter-v10.tar\""),
            );
            if let Ok(val) = HeaderValue::from_str(&verified.package_hash) {
                response
                    .headers_mut()
                    .insert("x-emotiona-package-hash", val);
            }
            if let Ok(val) = HeaderValue::from_str(&verified.math_hash) {
                response.headers_mut().insert("x-emotiona-math-hash", val);
            }
            Ok(response)
        },
    )
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CounterStateInput {
    revision_key: String,
    stake_micros: Amount,
    #[serde(default)]
    initial_balance_micros: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CounterStateResponse {
    revision_key: String,
    stake_micros: Amount,
    counter: u32,
    threshold: u32,
    balance_micros: String,
    debited_rounds: u64,
}

async fn counter_state(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
    request: Request,
) -> Result<Response, ApiError> {
    let auth = state.auth.clone();
    let account_id = account.account_id;
    crate::handle_with_limit(request, None, None, 16 * 1024, move |body| {
        let input: CounterStateInput = serde_json::from_str(json_body(body)?.get())
            .map_err(|_| ApiError::invalid_spec("counterState"))?;
        if !valid_token(&input.revision_key, 160)
            || input.stake_micros.0 == 0
            || i64::try_from(input.stake_micros.0).is_err()
        {
            return Err(ApiError::invalid_spec("counterState"));
        }
        let db = auth.db();
        let counter: u32 = db
            .query_row(
                "SELECT counter FROM playtest_round_counters
                 WHERE account_id = ?1 AND revision_key = ?2 AND stake_micros = ?3",
                params![account_id, &input.revision_key, input.stake_micros.0 as i64],
                |row| row.get::<_, u32>(0),
            )
            .optional()
            .map_err(|_| ApiError::internal())?
            .unwrap_or(0);
        let default_balance = input
            .initial_balance_micros
            .unwrap_or(DEFAULT_WALLET_BALANCE);
        let (balance_micros, debited_rounds): (i64, u64) = db
            .query_row(
                "SELECT balance_micros, debited_rounds FROM playtest_round_counter_wallets
                 WHERE account_id = ?1 AND revision_key = ?2",
                params![account_id, &input.revision_key],
                |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)? as u64)),
            )
            .optional()
            .map_err(|_| ApiError::internal())?
            .unwrap_or((default_balance, 0));
        let out = CounterStateResponse {
            revision_key: input.revision_key,
            stake_micros: input.stake_micros,
            counter,
            threshold: ROUND_COUNTER_THRESHOLD,
            balance_micros: balance_micros.to_string(),
            debited_rounds,
        };
        let mut response = encode(&out)?;
        response
            .headers_mut()
            .insert(CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
        Ok(response)
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CounterSpinInput<'a> {
    round_id: String,
    #[serde(borrow)]
    draft: &'a RawValue,
    revision_key: String,
    stake_micros: Amount,
    expected_entry_counter: u32,
    session_seed: Seed,
    spin_index: u32,
    rules: Rules,
    #[serde(default)]
    policy: Option<MaximumReturnPolicy>,
    #[serde(default)]
    initial_balance_micros: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CounterSpinResponse {
    version: u8,
    round_id: String,
    revision_key: String,
    stake_micros: Amount,
    replayed: bool,
    entry_counter: u32,
    visible_markers: u32,
    exit_counter: u32,
    converted: bool,
    wager_micros: Amount,
    payout_micros: Amount,
    balance_micros: String,
    debited_rounds: u64,
    seed_tag: String,
    round: GeneratedRound,
}

async fn counter_spin(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
    request: Request,
) -> Result<Response, ApiError> {
    let auth = state.auth.clone();
    let account_id = account.account_id;
    crate::handle_with_limit(
        request,
        Some(state.run_limit),
        state.run_gate,
        MAX_V8_REQUEST_BYTES,
        move |body| {
            let bytes = execute_counter_spin(&auth, account_id, body)?;
            Ok((
                [
                    (CACHE_CONTROL, "private, no-store"),
                    (CONTENT_TYPE, "application/json"),
                ],
                bytes,
            )
                .into_response())
        },
    )
    .await
}

fn request_digest(
    math_hash: &str,
    input: &CounterSpinInput<'_>,
    policy: Option<MaximumReturnPolicy>,
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"emotiona-playtest-counter-spin-v1\0");
    hasher.update(math_hash.as_bytes());
    hasher.update(b"\0");
    hasher.update(input.revision_key.as_bytes());
    hasher.update(b"\0");
    hasher.update(input.stake_micros.0.to_be_bytes());
    hasher.update(input.expected_entry_counter.to_be_bytes());
    hasher.update(input.session_seed);
    hasher.update(input.spin_index.to_be_bytes());
    hasher.update(input.rules.step_limit.to_be_bytes());
    hasher.update(input.rules.cap.map_or(0_u64, |c| c.0).to_be_bytes());
    if let Some(p) = policy
        && let Ok(encoded) = serde_json::to_vec(&p)
    {
        hasher.update(b"\0");
        hasher.update(encoded);
    }
    format!("{:x}", hasher.finalize())
}

fn scale_payout_for_stake(raw_payout: u128, stake_micros: u64) -> Result<u64, ApiError> {
    let numerator = raw_payout
        .checked_mul(u128::from(stake_micros))
        .ok_or_else(|| ApiError::invalid_spec("stakeMicros"))?;
    let wager = u128::from(BASE_WAGER.0);
    if numerator % wager != 0 {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "non_exact_stake_payout",
            "Scaled payout for the selected stake is not an exact micro-unit amount.",
            Some("stakeMicros"),
        ));
    }
    u64::try_from(numerator / wager).map_err(|_| ApiError::invalid_spec("stakeMicros"))
}

fn execute_counter_spin(
    auth: &crate::Auth,
    account_id: i64,
    body: &[u8],
) -> Result<Vec<u8>, ApiError> {
    let input: CounterSpinInput<'_> = serde_json::from_str(json_body(body)?.get())
        .map_err(|_| ApiError::invalid_spec("counterSpin"))?;
    if !valid_token(&input.round_id, 80)
        || !valid_token(&input.revision_key, 160)
        || input.stake_micros.0 == 0
        || i64::try_from(input.stake_micros.0).is_err()
        || input.expected_entry_counter >= ROUND_COUNTER_THRESHOLD
    {
        return Err(ApiError::invalid_spec("counterSpin"));
    }
    let snapshot = resolve_lines(input.draft.get()).map_err(|_| ApiError::invalid_spec("draft"))?;
    if !snapshot.has_round_counter() {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "invalid_round_counter",
            "Draft does not configure a paid-round counter.",
            Some("draft"),
        ));
    }
    if !revision_binds_math(&input.revision_key, snapshot.math_hash()) {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "stale_revision_state",
            "The revision key does not match the submitted game definition.",
            Some("revisionKey"),
        ));
    }

    if let Some(requested_policy) = &input.policy
        && snapshot.maximum_return_policy() != Some(*requested_policy)
    {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "stale_revision_state",
            "Requested maximumReturnPolicy disagrees with the submitted draft.",
            Some("policy"),
        ));
    }

    // Precompute analysis (cached by math_hash) and evaluate deterministic round BEFORE
    // acquiring the SQLite mutex so zero enumeration or replay runs while holding the DB lock.
    let analysis = cached_round_counter_analysis(&snapshot).map_err(|msg| {
        ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "invalid_round_counter",
            msg,
            Some("draft"),
        )
    })?;
    analysis
        .validate_cap(input.rules.cap)
        .map_err(map_round_error)?;

    let derived = spin_seed(input.session_seed, input.spin_index);
    let round = play_resolved_round_with_counter_bounded(
        &snapshot,
        derived,
        input.rules,
        Some(input.expected_entry_counter),
        Some(MAX_RESPONSE_BYTES),
    )
    .map_err(map_round_error)?;
    let rc_state = round.round_counter().ok_or_else(ApiError::internal)?;
    let payout_micros = scale_payout_for_stake(round.total().0, input.stake_micros.0)?;
    let payout_i64 =
        i64::try_from(payout_micros).map_err(|_| ApiError::invalid_spec("stakeMicros"))?;

    let effective_policy = input.policy.or_else(|| snapshot.maximum_return_policy());
    let digest = request_digest(snapshot.math_hash(), &input, effective_policy);
    let now = auth.now_secs();
    let stake_i64 = input.stake_micros.0 as i64;

    let mut db = auth.db();
    let tx = Transaction::new(&mut db, TransactionBehavior::Immediate)
        .map_err(|_| ApiError::internal())?;

    // 1. Idempotency check under the original round_id.
    let existing: Option<(String, String)> = tx
        .query_row(
            "SELECT request_digest, response_json FROM playtest_round_counter_settlements
             WHERE account_id = ?1 AND round_id = ?2",
            params![account_id, &input.round_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(|_| ApiError::internal())?;
    if let Some((saved_digest, saved_json)) = existing {
        if saved_digest != digest {
            return Err(ApiError::new(
                StatusCode::CONFLICT,
                "round_id_conflict",
                "This roundId was already settled with different parameters.",
                Some("roundId"),
            ));
        }
        let mut parsed: serde_json::Value =
            serde_json::from_str(&saved_json).map_err(|_| ApiError::internal())?;
        parsed["replayed"] = serde_json::Value::Bool(true);
        let bytes = serde_json::to_vec(&parsed).map_err(|_| ApiError::internal())?;
        return Ok(bytes);
    }

    // 2. Read current persisted counter for (account, revision_key, stake_micros).
    let current_counter: u32 = tx
        .query_row(
            "SELECT counter FROM playtest_round_counters
             WHERE account_id = ?1 AND revision_key = ?2 AND stake_micros = ?3",
            params![account_id, &input.revision_key, stake_i64],
            |row| row.get::<_, u32>(0),
        )
        .optional()
        .map_err(|_| ApiError::internal())?
        .unwrap_or(0);
    if current_counter != input.expected_entry_counter {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "stale_counter_state",
            format!(
                "Stale counter state: expected {}, current persisted counter is {}.",
                input.expected_entry_counter, current_counter
            ),
            Some("expectedEntryCounter"),
        ));
    }

    // 3. Read/update wallet balance atomically with counter and settlement (precomputed above).
    let default_balance = input
        .initial_balance_micros
        .unwrap_or(DEFAULT_WALLET_BALANCE);
    let (current_balance, current_debited): (i64, i64) = tx
        .query_row(
            "SELECT balance_micros, debited_rounds FROM playtest_round_counter_wallets
             WHERE account_id = ?1 AND revision_key = ?2",
            params![account_id, &input.revision_key],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
        )
        .optional()
        .map_err(|_| ApiError::internal())?
        .unwrap_or((default_balance, 0));
    let next_balance = current_balance
        .checked_sub(stake_i64)
        .and_then(|v| v.checked_add(payout_i64))
        .ok_or_else(ApiError::internal)?;
    let next_debited = current_debited
        .checked_add(1)
        .ok_or_else(ApiError::internal)?;

    let response_payload = CounterSpinResponse {
        version: 1,
        round_id: input.round_id.clone(),
        revision_key: input.revision_key.clone(),
        stake_micros: input.stake_micros,
        replayed: false,
        entry_counter: rc_state.entry,
        visible_markers: rc_state.visible,
        exit_counter: rc_state.exit,
        converted: rc_state.converted,
        wager_micros: input.stake_micros,
        payout_micros: Amount(payout_micros),
        balance_micros: next_balance.to_string(),
        debited_rounds: next_debited as u64,
        seed_tag: seed_tag(derived),
        round,
    };
    let response_bytes =
        encode_round_with_limit(&response_payload, MAX_RESPONSE_BYTES).map_err(|error| {
            if error.is_io() {
                ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "round_ledger_limit",
                    "The round ledger exceeds the response size limit.",
                    Some("round"),
                )
            } else {
                ApiError::internal()
            }
        })?;
    let response_text =
        String::from_utf8(response_bytes.clone()).map_err(|_| ApiError::internal())?;

    // 5. Commit counter, wallet, and settlement atomically.
    tx.execute(
        "INSERT INTO playtest_round_counters (account_id, revision_key, stake_micros, counter, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (account_id, revision_key, stake_micros) DO UPDATE SET
            counter = excluded.counter,
            updated_at = excluded.updated_at",
        params![account_id, &input.revision_key, stake_i64, rc_state.exit, now],
    )
    .map_err(|_| ApiError::internal())?;
    tx.execute(
        "INSERT INTO playtest_round_counter_wallets (account_id, revision_key, balance_micros, debited_rounds, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (account_id, revision_key) DO UPDATE SET
            balance_micros = excluded.balance_micros,
            debited_rounds = excluded.debited_rounds,
            updated_at = excluded.updated_at",
        params![account_id, &input.revision_key, next_balance, next_debited, now],
    )
    .map_err(|_| ApiError::internal())?;
    tx.execute(
        "INSERT INTO playtest_round_counter_settlements
         (account_id, round_id, revision_key, stake_micros, request_digest, entry_counter, exit_counter, wager_micros, payout_micros, response_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            account_id,
            &input.round_id,
            &input.revision_key,
            stake_i64,
            &digest,
            rc_state.entry,
            rc_state.exit,
            stake_i64,
            payout_i64,
            &response_text,
            now
        ],
    )
    .map_err(|_| ApiError::internal())?;

    tx.commit().map_err(|_| ApiError::internal())?;
    Ok(response_bytes)
}

fn map_round_error(error: RoundError) -> ApiError {
    let (code, message) = match error {
        RoundError::InvalidRules => (
            "invalid_round_rules",
            "Set a cap in whole wager multiples covering the largest combined award.",
        ),
        RoundError::InvalidState => (
            "invalid_round_state",
            "Entry counter state is out of range or missing.",
        ),
        RoundError::LedgerLimit => (
            "round_ledger_limit",
            "The round ledger exceeds the response size limit.",
        ),
        _ => (
            "round_evaluation_failed",
            "The round could not be completed.",
        ),
    };
    ApiError::new(
        StatusCode::UNPROCESSABLE_ENTITY,
        code,
        message,
        Some("round"),
    )
}
