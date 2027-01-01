mod searches;

use std::{
    collections::{BTreeMap, BTreeSet},
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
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
    feasibility::{DiversityMinima, PlanInput, assess, inspect_support},
    maximum_return::MaximumReturnPolicy,
    resolution::resolve_lines,
    round::{
        GeneratedRound, Payload, RoundError, Rules, play_resolved_round_with_counter,
        play_resolved_round_with_counter_bounded,
    },
    round_counter::{ROUND_COUNTER_THRESHOLD, RoundCounterAnalysis, enumerate_round_counter},
    stream::Seed,
};
use emotiona_export::{
    Kind, MAX_SEARCH_PER_STATE, Origin, RoundCounterPackage, RoundCounterPackageSettings,
    encode_round_counter_run, read_round_counter_package,
};
use rusqlite::{Connection, OptionalExtension as _, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use sha2::{Digest, Sha256};

use crate::{
    ApiError, AppState, AuthError, MAX_REQUEST_BYTES, MAX_RESPONSE_BYTES, MAX_V8_REQUEST_BYTES,
    auth::CurrentAccount,
    encode, encode_round_with_limit,
    playtest::{seed_tag, spin_seed},
    request::json_body,
};

pub(crate) use searches::Searches;

const MAX_PACKAGE_BYTES: usize = 32 * 1024 * 1024;
const DEFAULT_WALLET_BALANCE: i64 = 100_000_000;
const MAX_ANALYSIS_CACHE_ENTRIES: usize = 64;
const MAX_SEARCH_ID: usize = 64;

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
CREATE TABLE IF NOT EXISTS round_counter_runs (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    run_id TEXT NOT NULL,
    math_hash TEXT NOT NULL,
    plan_hash TEXT NOT NULL,
    input_digest TEXT NOT NULL,
    result_digest TEXT NOT NULL,
    package_hash TEXT NOT NULL,
    cap_micros INTEGER NOT NULL CHECK (cap_micros > 0),
    min_distinct_seeds_per_group INTEGER NOT NULL CHECK (min_distinct_seeds_per_group >= 1),
    pool_count INTEGER NOT NULL CHECK (pool_count >= 1),
    package_bytes BLOB NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, run_id)
);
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
        .route("/api/studio/round-counter/runs", post(create_run))
        .route("/api/studio/round-counter/runs/cancel", post(cancel_run))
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

fn plan_digest(plan: &PlanInput) -> Result<String, ApiError> {
    let mut val = serde_json::to_value(plan).map_err(|_| ApiError::internal())?;
    val.sort_all_objects();
    let encoded = serde_json::to_vec(&val).map_err(|_| ApiError::internal())?;
    let mut hasher = Sha256::new();
    hasher.update(b"emotiona-round-counter-plan-v1\0");
    hasher.update(&encoded);
    Ok(format!("{:x}", hasher.finalize()))
}

fn fresh_run_id() -> Result<String, ApiError> {
    let mut raw = [0_u8; 16];
    getrandom::fill(&mut raw).map_err(|_| ApiError::internal())?;
    let mut hex = String::with_capacity(38);
    hex.push_str("rcrun-");
    for byte in raw {
        use std::fmt::Write as _;
        let _ = write!(hex, "{byte:02x}");
    }
    Ok(hex)
}

fn replay_identity_digest<T: Serialize>(domain: &[u8], value: &T) -> Result<String, ApiError> {
    let encoded = serde_json::to_vec(value).map_err(|_| ApiError::internal())?;
    let mut hasher = Sha256::new();
    hasher.update(domain);
    hasher.update(&encoded);
    Ok(format!("{:x}", hasher.finalize()))
}

fn round_diversity_identities(
    round: &GeneratedRound,
) -> Result<(String, String, String), ApiError> {
    type AwardMeta = (
        String,
        Option<String>,
        Option<String>,
        Vec<[usize; 2]>,
        Option<u64>,
        usize,
    );
    let mut grids: Vec<&[Vec<Option<String>>]> = Vec::new();
    let mut transforms = Vec::new();
    let mut state = Vec::new();
    let mut awards: BTreeMap<String, AwardMeta> = BTreeMap::new();
    let mut pattern = Vec::new();

    for event in round.events() {
        match &event.payload {
            Payload::GridRevealed { columns, .. } | Payload::CellsRevealed { columns, .. } => {
                grids.push(columns.as_slice());
                awards.clear();
            }
            Payload::GridTransformed(change) => {
                grids.push(change.after.as_slice());
                transforms.push(&event.payload);
            }
            Payload::WinRulesEvaluated { candidates } => {
                for win in candidates.iter().filter(|win| win.accepted()) {
                    awards.insert(
                        win.id.clone(),
                        (
                            win.rule_id.clone(),
                            win.line_id.clone(),
                            Some(win.symbol_id.clone()),
                            win.positions.clone(),
                            win.ways,
                            grids.len(),
                        ),
                    );
                }
            }
            Payload::VariableSet { .. }
            | Payload::RoundCompleted { .. }
            | Payload::FeatureEntered
            | Payload::FeatureExited => {
                state.push((grids.len(), &event.mode_path, &event.payload));
            }
            Payload::AwardApplied { id, requested } => {
                let Some((rule, line, symbol, cells, ways, grid_idx)) = awards.remove(id) else {
                    return Err(ApiError::new(
                        StatusCode::UNPROCESSABLE_ENTITY,
                        "round_counter_export_blocked",
                        "Replay award identity is missing for diversity verification.",
                        Some("plan"),
                    ));
                };
                pattern.push((
                    grid_idx,
                    rule,
                    line,
                    symbol,
                    cells,
                    ways,
                    *requested,
                    event.delta,
                ));
            }
            _ => {}
        }
    }

    if grids.is_empty() {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "round_counter_export_blocked",
            "Replay produced no visible grid for diversity verification.",
            Some("plan"),
        ));
    }

    let positions: Vec<_> = pattern
        .iter()
        .map(|(grid_idx, rule, line, symbol, cells, ways, _, _)| {
            (grid_idx, rule, line, symbol, cells, ways)
        })
        .collect();
    let grid_hash = replay_identity_digest(b"emotiona-composed-grids-v8\0", &grids)?;
    let pattern_hash = replay_identity_digest(b"emotiona-composed-pattern-v8\0", &positions)?;
    let experience_hash = replay_identity_digest(
        b"emotiona-composed-experience-v8\0",
        &(grids, &pattern, transforms, state),
    )?;
    Ok((grid_hash, pattern_hash, experience_hash))
}

fn check_bucket_diversity(
    verified: &RoundCounterPackage,
    predicate: impl Fn(Amount) -> bool,
    minima: DiversityMinima,
    require_positive: bool,
    scope_label: &str,
) -> Result<(), ApiError> {
    let required_seeds = minima.distinct_seeds.max(u64::from(require_positive));
    let need_replay_identities = minima.grids > 0 || minima.patterns > 0 || minima.experiences > 0;
    if required_seeds == 0 && !need_replay_identities {
        return Ok(());
    }

    // Count diversity ONLY over entry states carrying positive stationary probability.
    let positive_entries: BTreeSet<u32> = verified
        .state_table
        .states
        .iter()
        .filter(|state| !state.stationary_weight.is_zero())
        .map(|state| state.entry)
        .collect();

    let mut distinct_seeds: BTreeSet<Seed> = BTreeSet::new();
    let mut distinct_grids: BTreeSet<String> = BTreeSet::new();
    let mut distinct_patterns: BTreeSet<String> = BTreeSet::new();
    let mut distinct_experiences: BTreeSet<String> = BTreeSet::new();

    let rules = Rules {
        step_limit: verified.snapshot.default_step_limit(),
        cap: Some(verified.state_table.cap),
    };

    for row in &verified.pool {
        if !positive_entries.contains(&row.entry) || !predicate(row.payout) {
            continue;
        }
        distinct_seeds.insert(row.seed);
        if need_replay_identities {
            let round = play_resolved_round_with_counter(
                &verified.snapshot,
                row.seed,
                rules,
                Some(row.entry),
            )
            .map_err(|_| ApiError::internal())?;
            let (grid_hash, pattern_hash, experience_hash) = round_diversity_identities(&round)?;
            distinct_grids.insert(grid_hash);
            distinct_patterns.insert(pattern_hash);
            distinct_experiences.insert(experience_hash);
        }
    }

    if (distinct_seeds.len() as u64) < required_seeds {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "round_counter_export_blocked",
            format!(
                "Targets diversity minimum not met for {scope_label}: retained {} distinct seeds on positive stationary support, required {required_seeds}.",
                distinct_seeds.len()
            ),
            Some("plan"),
        ));
    }
    if minima.grids > 0 && (distinct_grids.len() as u64) < minima.grids {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "round_counter_export_blocked",
            format!(
                "Targets grid diversity minimum not met for {scope_label}: retained {} distinct grids on positive stationary support, required {}.",
                distinct_grids.len(),
                minima.grids
            ),
            Some("plan"),
        ));
    }
    if minima.patterns > 0 && (distinct_patterns.len() as u64) < minima.patterns {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "round_counter_export_blocked",
            format!(
                "Targets pattern diversity minimum not met for {scope_label}: retained {} distinct patterns on positive stationary support, required {}.",
                distinct_patterns.len(),
                minima.patterns
            ),
            Some("plan"),
        ));
    }
    if minima.experiences > 0 && (distinct_experiences.len() as u64) < minima.experiences {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "round_counter_export_blocked",
            format!(
                "Targets experience diversity minimum not met for {scope_label}: retained {} distinct experiences on positive stationary support, required {}.",
                distinct_experiences.len(),
                minima.experiences
            ),
            Some("plan"),
        ));
    }
    Ok(())
}

fn validate_pool_against_plan_minima(
    plan: &PlanInput,
    verified: &RoundCounterPackage,
    check_cancelled: &dyn Fn() -> Result<(), ApiError>,
) -> Result<(), ApiError> {
    let excluded: BTreeSet<Amount> = plan.exacts.iter().map(|e| e.payout).collect();
    for exact in &plan.exacts {
        check_cancelled()?;
        let positive = !exact.probability.is_zero();
        check_bucket_diversity(
            verified,
            |p| p == exact.payout,
            exact.minima,
            positive,
            &format!("exact payout {}", exact.payout.0),
        )?;
    }
    for range in &plan.ranges {
        check_cancelled()?;
        check_bucket_diversity(
            verified,
            |p| !excluded.contains(&p) && p >= range.lower && p <= range.upper,
            range.minima,
            false,
            &format!("range {}..={} remainder", range.lower.0, range.upper.0),
        )?;
        check_bucket_diversity(
            verified,
            |p| p >= range.lower && p <= range.upper,
            range.range_minima,
            false,
            &format!("range {}..={}", range.lower.0, range.upper.0),
        )?;
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CreateRunInput<'a> {
    #[serde(borrow)]
    draft: &'a RawValue,
    cap: Amount,
    min_distinct_seeds_per_group: u32,
    #[serde(default)]
    seed_prefix: Option<[u8; 24]>,
    #[serde(default)]
    max_search_per_state: Option<u32>,
    #[serde(default)]
    revision_id: Option<String>,
    /// Names the search so that `/runs/cancel` can stop it.
    #[serde(default)]
    search_id: Option<String>,
    plan: PlanInput,
    expected_math_hash: String,
    approved_rtp: Share,
    approved_hit_rate: Share,
    #[serde(default)]
    rtp_tolerance_ppm: Option<u32>,
    #[serde(default)]
    hit_tolerance_ppm: Option<u32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CreateRunResponse {
    run_id: String,
    math_hash: String,
    plan_hash: String,
    input_digest: String,
    result_digest: String,
    package_hash: String,
    cap: Amount,
    min_distinct_seeds_per_group: u32,
    pool_count: usize,
    stationary_rtp: Share,
    stationary_hit_rate: Share,
}

/// Raises its flag when dropped. A request future is dropped when its client
/// goes, while the blocking search it started runs on until it sees the flag.
struct CancelOnDrop(Arc<AtomicBool>);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

fn run_cancelled() -> ApiError {
    ApiError::new(
        StatusCode::UNPROCESSABLE_ENTITY,
        "round_counter_export_blocked",
        "Generation was cancelled. Nothing was changed.",
        Some("package"),
    )
}

async fn create_run(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
    request: Request,
) -> Result<Response, ApiError> {
    let auth = state.auth.clone();
    let account_id = account.account_id;
    let cancel = CancelOnDrop(Arc::new(AtomicBool::new(false)));
    let gone = Arc::clone(&cancel.0);
    let searches = Arc::clone(&state.searches);
    let run_gate = state.run_gate;
    crate::handle_with_limit(
        request,
        Some(state.run_limit),
        // Entered below, once the run can be cancelled by name.
        None,
        MAX_V8_REQUEST_BYTES,
        move |body| {
            let input: CreateRunInput<'_> = serde_json::from_str(json_body(body)?.get())
                .map_err(|_| ApiError::invalid_spec("roundCounterRun"))?;
            let search_id = input.search_id.as_deref();
            if search_id.is_some_and(|id| !valid_token(id, MAX_SEARCH_ID)) {
                return Err(ApiError::invalid_spec("searchId"));
            }
            // Held until this blocking task ends, however it ends.
            let running = searches.start(account_id, search_id).ok_or_else(|| {
                ApiError::new(
                    StatusCode::CONFLICT,
                    "duplicate_search",
                    "This search ID was already used. Start a new search.",
                    Some("searchId"),
                )
            })?;
            crate::enter_run(run_gate.as_ref());
            let cancelled = || gone.load(Ordering::Relaxed) || running.search.stopped();
            let check_cancelled = || {
                if cancelled() {
                    Err(run_cancelled())
                } else {
                    Ok(())
                }
            };
            check_cancelled()?;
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
            if input.plan.cap != input.cap {
                return Err(ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "round_counter_export_blocked",
                    "Targets cap disagrees with requested package cap.",
                    Some("plan"),
                ));
            }
            check_cancelled()?;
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

            let run_id = fresh_run_id()?;
            let plan_hash = plan_digest(&input.plan)?;
            let seed_prefix = input.seed_prefix.unwrap_or_else(|| {
                let d = Sha256::digest(run_id.as_bytes());
                let mut prefix = [0_u8; 24];
                prefix.copy_from_slice(&d[..24]);
                prefix
            });
            let max_search = input.max_search_per_state.unwrap_or(MAX_SEARCH_PER_STATE);
            let settings = RoundCounterPackageSettings {
                cap: input.cap,
                min_distinct_seeds_per_group: input.min_distinct_seeds_per_group,
                seed_prefix,
                max_search_per_state: max_search,
            };
            let input_digest = format!("{:x}", Sha256::digest(input.draft.get().as_bytes()));
            check_cancelled()?;
            let bytes = encode_round_counter_run(
                Kind::Verified,
                Origin {
                    run_id: run_id.clone(),
                    revision_id: input.revision_id.clone(),
                    input_digest: input_digest.clone(),
                    result_digest: String::new(),
                },
                &snapshot,
                settings,
                MAX_PACKAGE_BYTES,
                &cancelled,
            )
            .map_err(|err| {
                if err.kind() == std::io::ErrorKind::Interrupted {
                    return run_cancelled();
                }
                ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "round_counter_export_blocked",
                    err.to_string(),
                    Some("package"),
                )
            })?;
            check_cancelled()?;
            let verified = read_round_counter_package(bytes.as_slice(), None).map_err(|err| {
                ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "round_counter_export_blocked",
                    format!("Package verification failed: {err}"),
                    Some("package"),
                )
            })?;
            if verified.math_hash != snapshot.math_hash()
                || verified.origin.run_id != run_id
                || verified.origin.result_digest == verified.math_hash
                || verified.state_table.stationary_rtp != analysis.stationary_rtp
                || verified.state_table.stationary_hit_rate != analysis.stationary_hit_rate
                || verified.state_table.cap != input.cap
                || verified.state_table.min_distinct_seeds_per_group
                    != input.min_distinct_seeds_per_group
            {
                return Err(ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "round_counter_export_blocked",
                    "Verified round-counter pool disagrees with the approved run analysis.",
                    Some("package"),
                ));
            }
            // Enforce ALL mandatory Targets diversity minima against the actual retained pool!
            validate_pool_against_plan_minima(&input.plan, &verified, &check_cancelled)?;

            let now = auth.now_secs();
            let result_digest = verified.origin.result_digest.clone();
            let package_hash = verified.package_hash.clone();
            let pool_count = verified.pool.len();
            // The one write. A search cancelled by now leaves no run behind.
            running.search.commit(run_cancelled, || {
                check_cancelled()?;
                let db = auth.db();
                db.execute(
                    "INSERT INTO round_counter_runs
                     (account_id, run_id, math_hash, plan_hash, input_digest, result_digest, package_hash, cap_micros, min_distinct_seeds_per_group, pool_count, package_bytes, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                    params![
                        account_id,
                        &run_id,
                        snapshot.math_hash(),
                        &plan_hash,
                        &input_digest,
                        &result_digest,
                        &package_hash,
                        input.cap.0 as i64,
                        input.min_distinct_seeds_per_group,
                        pool_count as i64,
                        &bytes,
                        now
                    ],
                )
                .map_err(|_| ApiError::internal())?;
                Ok(())
            })?;
            let out = CreateRunResponse {
                run_id,
                math_hash: snapshot.math_hash().to_owned(),
                plan_hash,
                input_digest,
                result_digest,
                package_hash,
                cap: input.cap,
                min_distinct_seeds_per_group: input.min_distinct_seeds_per_group,
                pool_count,
                stationary_rtp: analysis.stationary_rtp.clone(),
                stationary_hit_rate: analysis.stationary_hit_rate.clone(),
            };
            let mut response = encode(&out)?;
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
struct CancelRunInput {
    search_id: String,
}

#[derive(Serialize)]
struct CancelRunResponse {
    outcome: searches::Outcome,
}

/// Takes no run slot, so it works while every slot is searching.
async fn cancel_run(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
    request: Request,
) -> Result<Response, ApiError> {
    let searches = state.searches;
    crate::handle_with_limit(request, None, None, MAX_REQUEST_BYTES, move |body| {
        let input: CancelRunInput = serde_json::from_str(json_body(body)?.get())
            .map_err(|_| ApiError::invalid_spec("searchId"))?;
        if !valid_token(&input.search_id, MAX_SEARCH_ID) {
            return Err(ApiError::invalid_spec("searchId"));
        }
        let mut response = encode(&CancelRunResponse {
            outcome: searches.cancel(account.account_id, &input.search_id),
        })?;
        response
            .headers_mut()
            .insert(CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
        Ok(response)
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PackageInput {
    run_id: String,
    expected_math_hash: String,
    expected_result_digest: String,
    expected_package_hash: String,
    cap: Amount,
    min_distinct_seeds_per_group: u32,
    plan: PlanInput,
}

async fn package(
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
            let input: PackageInput = serde_json::from_str(json_body(body)?.get())
                .map_err(|_| ApiError::invalid_spec("package"))?;
            if !valid_token(&input.run_id, 80) {
                return Err(ApiError::invalid_spec("runId"));
            }
            let expected_plan_hash = plan_digest(&input.plan)?;
            struct StoredRoundCounterRun {
                math_hash: String,
                plan_hash: String,
                result_digest: String,
                package_hash: String,
                cap_micros: i64,
                min_seeds: u32,
                bytes: Vec<u8>,
            }
            let stored: Option<StoredRoundCounterRun> = {
                let db = auth.db();
                db.query_row(
                    "SELECT math_hash, plan_hash, result_digest, package_hash, cap_micros, min_distinct_seeds_per_group, package_bytes
                     FROM round_counter_runs
                     WHERE account_id = ?1 AND run_id = ?2",
                    params![account_id, &input.run_id],
                    |row| {
                        Ok(StoredRoundCounterRun {
                            math_hash: row.get(0)?,
                            plan_hash: row.get(1)?,
                            result_digest: row.get(2)?,
                            package_hash: row.get(3)?,
                            cap_micros: row.get(4)?,
                            min_seeds: row.get(5)?,
                            bytes: row.get(6)?,
                        })
                    },
                )
                .optional()
                .map_err(|_| ApiError::internal())?
            };
            let Some(StoredRoundCounterRun {
                math_hash: saved_math_hash,
                plan_hash: saved_plan_hash,
                result_digest: saved_result_digest,
                package_hash: saved_package_hash,
                cap_micros: saved_cap,
                min_seeds: saved_min_seeds,
                bytes,
            }) = stored
            else {
                return Err(ApiError::new(
                    StatusCode::NOT_FOUND,
                    "round_counter_run_not_found",
                    "Generate and verify a v10 pool run before downloading.",
                    Some("runId"),
                ));
            };
            if saved_math_hash != input.expected_math_hash
                || saved_plan_hash != expected_plan_hash
                || saved_result_digest != input.expected_result_digest
                || saved_package_hash != input.expected_package_hash
                || saved_cap != input.cap.0 as i64
                || saved_min_seeds != input.min_distinct_seeds_per_group
            {
                return Err(ApiError::new(
                    StatusCode::CONFLICT,
                    "stale_revision_state",
                    "The approved round-counter run disagrees with the current draft, Targets plan, or pool digest.",
                    Some("runId"),
                ));
            }
            // Re-open the exact stored bytes with full deterministic replay before release.
            let verified = read_round_counter_package(bytes.as_slice(), None).map_err(|err| {
                ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "round_counter_export_blocked",
                    format!("Package verification failed: {err}"),
                    Some("package"),
                )
            })?;
            if verified.math_hash != input.expected_math_hash
                || verified.origin.run_id != input.run_id
                || verified.origin.result_digest != input.expected_result_digest
                || verified.origin.result_digest == verified.math_hash
                || verified.package_hash != input.expected_package_hash
                || verified.state_table.cap != input.cap
                || verified.state_table.min_distinct_seeds_per_group
                    != input.min_distinct_seeds_per_group
            {
                return Err(ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "round_counter_export_blocked",
                    "Reopened approved package disagrees with the bound run identity or digests.",
                    Some("package"),
                ));
            }
            validate_pool_against_plan_minima(&input.plan, &verified, &|| Ok(()))?;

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
            if let Ok(val) = HeaderValue::from_str(&verified.origin.run_id) {
                response.headers_mut().insert("x-emotiona-run-id", val);
            }
            if let Ok(val) = HeaderValue::from_str(&verified.origin.result_digest) {
                response
                    .headers_mut()
                    .insert("x-emotiona-result-digest", val);
            }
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
