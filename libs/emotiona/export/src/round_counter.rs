//! Version 10 (`ROUND_COUNTER_ARCHIVE_VERSION`) state-conditioned export packages
//! for games carrying a bounded 0–6 counter across paid rounds.

use std::{
    collections::{BTreeMap, BTreeSet},
    io::{self, BufRead, BufReader, Read},
};

use emotiona_contract::{
    Amount, Share,
    composed::BASE_WAGER,
    resolution::{ResolvedSnapshot, read_canonical_lines},
    round::{Rules, STATEFUL_ROUND_VERSION, play_resolved_round_with_counter},
    round_counter::{enumerate_round_counter, fast_outcome_with_counter},
    stream::Seed,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::{
    EventCapability, Kind, Origin, archive, invalid, listed_entry, require,
    run::capabilities,
    wire::{
        DEFINITION_V8, File, FileEvidence, MAX_RECORD_V8, Record, canonical_json,
        next_record_with_limit, valid_id,
    },
};

/// Version of every state-conditioned round-counter archive.
pub const ROUND_COUNTER_ARCHIVE_VERSION: u32 = 10;
/// Maximum distinct seeds per `(entry, exit, payout)` group allowed during encoding.
pub const MAX_MIN_DISTINCT_SEEDS_PER_GROUP: u32 = 256;
/// Maximum seed search attempts per entry state allowed during encoding.
pub const MAX_SEARCH_PER_STATE: u32 = 1_000_000;
/// Maximum retained pool rounds across all states in one v10 package.
pub const MAX_POOL_ROUNDS: usize = 16_384;

const ROUND_COUNTER_SEED_DOMAIN: &[u8] = b"emotiona-round-counter-seed-v1\0";
const PACKAGE_HASH_DOMAIN: &[u8] = b"emotiona-round-counter-package-v1\0";
/// Search attempts between two checks for cancellation.
const CANCEL_CHECK_ATTEMPTS: u32 = 1_024;

const MANIFEST_FILE: File = File {
    path: "manifest.json",
    limit: 256 * 1024,
};
const STATE_TABLE_FILE: File = File {
    path: "state-table.json",
    limit: 1024 * 1024,
};
const POOL_FILE: File = File {
    path: "pool.ndjson",
    limit: 16 * 1024 * 1024,
};
const EVENTS_FILE: File = File {
    path: "events.ndjson",
    limit: 128 * 1024 * 1024,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RoundCounterPackageSettings {
    pub cap: Amount,
    pub min_distinct_seeds_per_group: u32,
    pub seed_prefix: [u8; 24],
    pub max_search_per_state: u32,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RoundCounterPoolRound {
    pub entry: u32,
    pub exit: u32,
    pub ordinal: u32,
    pub seed: Seed,
    pub payout: Amount,
    #[serde(deserialize_with = "Share::deserialize_archive")]
    pub group_mass: Share,
    #[serde(deserialize_with = "Share::deserialize_archive")]
    pub weight: Share,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RoundCounterGroupSpec {
    pub exit: u32,
    pub payout: Amount,
    pub count: u64,
    #[serde(deserialize_with = "Share::deserialize_archive")]
    pub mass: Share,
    pub retained_seeds: u32,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RoundCounterStateSpec {
    pub entry: u32,
    #[serde(deserialize_with = "Share::deserialize_archive")]
    pub stationary_weight: Share,
    #[serde(deserialize_with = "Share::deserialize_archive")]
    pub mean_return: Share,
    #[serde(deserialize_with = "Share::deserialize_archive")]
    pub hit_rate: Share,
    #[serde(deserialize_with = "deserialize_shares")]
    pub exit_probabilities: Vec<Share>,
    pub groups: Vec<RoundCounterGroupSpec>,
}

fn deserialize_shares<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Vec<Share>, D::Error> {
    #[derive(Deserialize)]
    #[serde(transparent)]
    struct ArchiveShare(#[serde(deserialize_with = "Share::deserialize_archive")] Share);
    Vec::<ArchiveShare>::deserialize(deserializer)
        .map(|items| items.into_iter().map(|s| s.0).collect())
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RoundCounterStateTable {
    pub threshold: u32,
    pub total_combinations: u64,
    pub max_combined_award: Amount,
    pub cap: Amount,
    pub period: u32,
    pub reachable_states: Vec<u32>,
    pub min_distinct_seeds_per_group: u32,
    #[serde(deserialize_with = "Share::deserialize_archive")]
    pub stationary_rtp: Share,
    #[serde(deserialize_with = "Share::deserialize_archive")]
    pub stationary_hit_rate: Share,
    pub states: Vec<RoundCounterStateSpec>,
}

#[derive(Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RoundCounterManifestMeta {
    marker_symbol_id: String,
    wild_symbol_id: String,
    threshold: u32,
    total_combinations: u64,
    max_combined_award: Amount,
    cap: Amount,
    period: u32,
    reachable_states: Vec<u32>,
    min_distinct_seeds_per_group: u32,
}

#[derive(Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Odds {
    #[serde(deserialize_with = "Share::deserialize_archive")]
    total_mass: Share,
    #[serde(deserialize_with = "Share::deserialize_archive")]
    hit_rate: Share,
    #[serde(deserialize_with = "Share::deserialize_archive")]
    rtp: Share,
    round_count: u32,
    event_count: u32,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Manifest {
    version: u32,
    kind: Kind,
    origin: Origin,
    math_hash: String,
    package_hash: String,
    files: Vec<FileEvidence>,
    odds: Odds,
    required_event_capabilities: Vec<EventCapability>,
    wager: Amount,
    round_counter: RoundCounterManifestMeta,
}

impl Record for Manifest {
    fn object_fields(_: &Value) -> bool {
        true
    }
}
impl Record for RoundCounterStateTable {
    fn object_fields(_: &Value) -> bool {
        true
    }
}
impl Record for RoundCounterPoolRound {
    fn object_fields(_: &Value) -> bool {
        true
    }
}

#[derive(Debug)]
pub struct RoundCounterPackage {
    pub version: u32,
    pub kind: Kind,
    pub origin: Origin,
    pub snapshot: ResolvedSnapshot,
    pub math_hash: String,
    pub package_hash: String,
    pub required_event_capabilities: Vec<EventCapability>,
    pub wager: Amount,
    pub event_count: u32,
    pub state_table: RoundCounterStateTable,
    pub pool: Vec<RoundCounterPoolRound>,
    pub round: Option<Value>,
}

fn derive_seed(prefix: [u8; 24], entry: u32, attempt: u32) -> Seed {
    Sha256::new()
        .chain_update(ROUND_COUNTER_SEED_DOMAIN)
        .chain_update(prefix)
        .chain_update(entry.to_be_bytes())
        .chain_update(attempt.to_be_bytes())
        .finalize()
        .into()
}

fn encode_canonical<T: Serialize>(value: &T) -> io::Result<Vec<u8>> {
    let mut json = serde_json::to_value(value).map_err(invalid)?;
    json.sort_all_objects();
    let mut bytes = serde_json::to_vec(&json).map_err(invalid)?;
    bytes.push(b'\n');
    Ok(bytes)
}

fn sha256_hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn valid_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn compute_package_hash(math_hash: &str, state_table_bytes: &[u8], pool_bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(PACKAGE_HASH_DOMAIN);
    hasher.update(math_hash.as_bytes());
    hasher.update(b"\0");
    hasher.update(state_table_bytes);
    hasher.update(b"\0");
    hasher.update(pool_bytes);
    format!("{:x}", hasher.finalize())
}

/// Encode a `v10` state-conditioned round-counter run package, deriving a real cryptographic
/// `origin.result_digest` from the generated `state-table.json`, `pool.ndjson`, and `events.ndjson`
/// evidence bytes instead of reusing `math_hash`, replacing the given one.
/// Fails with [`io::ErrorKind::Interrupted`] once `cancelled` answers true.
pub fn encode_round_counter_run(
    kind: Kind,
    origin: Origin,
    snapshot: &ResolvedSnapshot,
    settings: RoundCounterPackageSettings,
    max_bytes: usize,
    cancelled: &dyn Fn() -> bool,
) -> io::Result<Vec<u8>> {
    encode_round_counter_inner(kind, origin, true, snapshot, settings, max_bytes, cancelled)
}

/// Encode a `v10` state-conditioned round-counter package.
/// Blocks export unless every positive `(entry, exit, payout)` group across all entry states
/// meets `min_distinct_seeds_per_group` with reproducible deterministic seed evidence.
pub fn encode_round_counter_package(
    kind: Kind,
    origin: Origin,
    snapshot: &ResolvedSnapshot,
    settings: RoundCounterPackageSettings,
    max_bytes: usize,
) -> io::Result<Vec<u8>> {
    encode_round_counter_inner(kind, origin, false, snapshot, settings, max_bytes, &|| {
        false
    })
}

fn encode_round_counter_inner(
    kind: Kind,
    mut origin: Origin,
    derive_result_digest: bool,
    snapshot: &ResolvedSnapshot,
    settings: RoundCounterPackageSettings,
    max_bytes: usize,
    cancelled: &dyn Fn() -> bool,
) -> io::Result<Vec<u8>> {
    require(
        valid_id(&origin.run_id)
            && origin.revision_id.as_deref().is_none_or(valid_id)
            && valid_digest(&origin.input_digest)
            && (derive_result_digest || valid_digest(&origin.result_digest)),
        "invalid run provenance",
    )?;
    require(
        (1..=MAX_MIN_DISTINCT_SEEDS_PER_GROUP).contains(&settings.min_distinct_seeds_per_group),
        "minDistinctSeedsPerGroup must be between 1 and 256",
    )?;
    require(
        (1..=MAX_SEARCH_PER_STATE).contains(&settings.max_search_per_state),
        "maxSearchPerState must be between 1 and 1000000",
    )?;
    require(
        snapshot.has_round_counter(),
        "v10 round-counter package requires a roundCounter snapshot",
    )?;
    check_cancelled(cancelled)?;
    let analysis = enumerate_round_counter(snapshot).map_err(invalid)?;
    analysis.validate_cap(Some(settings.cap)).map_err(|_| {
        invalid("cap must be a whole wager multiple covering the largest combined award")
    })?;
    let threshold = analysis.threshold as usize;
    let min_seeds = settings.min_distinct_seeds_per_group as usize;
    let max_search = settings.max_search_per_state as usize;
    let mut total_expected_rows = 0_usize;
    for entry in 0..threshold {
        let group_count = analysis.positive_groups(entry as u32).len();
        let required_for_state = group_count
            .checked_mul(min_seeds)
            .ok_or_else(|| invalid("required round-counter pool size overflow"))?;
        require(
            required_for_state <= max_search,
            "maxSearchPerState is smaller than required distinct seeds across positive groups",
        )?;
        total_expected_rows = total_expected_rows
            .checked_add(required_for_state)
            .ok_or_else(|| invalid("required round-counter pool size overflow"))?;
    }
    require(
        total_expected_rows <= MAX_POOL_ROUNDS,
        "required round-counter pool size exceeds archive row bound",
    )?;
    let event_capabilities = capabilities::required_event_capabilities(snapshot)?;
    let rules = Rules {
        step_limit: snapshot.default_step_limit(),
        cap: Some(settings.cap),
    };

    let mut pool_rows: Vec<RoundCounterPoolRound> = Vec::with_capacity(total_expected_rows);
    let mut states_spec: Vec<RoundCounterStateSpec> = Vec::with_capacity(threshold);
    let mut next_ordinal = 0_u32;

    for entry in 0..threshold {
        let positive = analysis.positive_groups(entry as u32);
        let mut collected: BTreeMap<(u32, Amount), Vec<Seed>> = positive
            .iter()
            .map(|&(exit, payout, _, _)| ((exit, payout), Vec::with_capacity(min_seeds)))
            .collect();
        let mut unsatisfied = collected.len();

        for attempt in 0..settings.max_search_per_state {
            if unsatisfied == 0 {
                break;
            }
            if attempt % CANCEL_CHECK_ATTEMPTS == 0 {
                check_cancelled(cancelled)?;
            }
            let seed = derive_seed(settings.seed_prefix, entry as u32, attempt);
            let (outcome, rc_state, _) =
                fast_outcome_with_counter(snapshot, seed, settings.cap, entry as u32)
                    .map_err(|err| invalid(format!("round evaluation failed: {err:?}")))?;
            let payout = outcome
                .credited_award
                .as_amount()
                .ok_or_else(|| invalid("payout overflow"))?;
            if let Some(bucket) = collected.get_mut(&(rc_state.exit, payout))
                && bucket.len() < min_seeds
                && !bucket.contains(&seed)
            {
                bucket.push(seed);
                if bucket.len() == min_seeds {
                    unsatisfied -= 1;
                }
            }
        }

        if let Some((&(exit, payout), bucket)) = collected
            .iter()
            .find(|(_, bucket)| bucket.len() < min_seeds)
        {
            return Err(invalid(format!(
                "incomplete round-counter coverage for entry state {entry}: after {} attempts, {unsatisfied} positive group(s) below distinct-seed minimum {min_seeds}, first the payout {}\u{d7} with exit state {exit} (found {} of {min_seeds}). Nothing was changed.",
                settings.max_search_per_state,
                wager_multiple(payout),
                bucket.len(),
            )));
        }

        let mut group_specs = Vec::with_capacity(positive.len());
        for (exit, payout, count, mass) in positive {
            let seeds = collected
                .remove(&(exit, payout))
                .expect("positive group collected");
            let retained = seeds.len() as u32;
            let per_seed_weight = mass
                .checked_div(&Share::new(u64::from(retained), 1).expect("positive"))
                .ok_or_else(|| invalid("failed to divide group mass"))?;
            for seed in seeds {
                pool_rows.push(RoundCounterPoolRound {
                    entry: entry as u32,
                    exit,
                    ordinal: next_ordinal,
                    seed,
                    payout,
                    group_mass: mass.clone(),
                    weight: per_seed_weight.clone(),
                });
                next_ordinal += 1;
            }
            group_specs.push(RoundCounterGroupSpec {
                exit,
                payout,
                count,
                mass,
                retained_seeds: retained,
            });
        }

        states_spec.push(RoundCounterStateSpec {
            entry: entry as u32,
            stationary_weight: analysis.stationary_weights[entry].clone(),
            mean_return: analysis.state_mean_returns[entry].clone(),
            hit_rate: analysis.state_hit_rates[entry].clone(),
            exit_probabilities: analysis.transitions[entry].clone(),
            groups: group_specs,
        });
    }

    let state_table = RoundCounterStateTable {
        threshold: analysis.threshold,
        total_combinations: analysis.total_combinations,
        max_combined_award: analysis.max_combined_award,
        cap: settings.cap,
        period: analysis.period,
        reachable_states: analysis.reachable_states.clone(),
        min_distinct_seeds_per_group: settings.min_distinct_seeds_per_group,
        stationary_rtp: analysis.stationary_rtp.clone(),
        stationary_hit_rate: analysis.stationary_hit_rate.clone(),
        states: states_spec,
    };

    let definition_bytes = [snapshot.canonical_math(), b"\n"].concat();
    let state_table_bytes = encode_canonical(&state_table)?;
    check_size(definition_bytes.len(), DEFINITION_V8.limit as usize)?;
    check_size(state_table_bytes.len(), STATE_TABLE_FILE.limit as usize)?;

    let mut pool_bytes = Vec::new();
    let mut events_bytes = Vec::new();
    let mut event_count = 0_u32;
    let fixed = definition_bytes.len() + state_table_bytes.len();

    for row in &pool_rows {
        check_cancelled(cancelled)?;
        let round = play_resolved_round_with_counter(snapshot, row.seed, rules, Some(row.entry))
            .map_err(|err| invalid(format!("deterministic replay failed: {err:?}")))?;
        require(
            round.version() == STATEFUL_ROUND_VERSION,
            "round-counter package requires version 2 stateful rounds",
        )?;
        let rc_state = round
            .round_counter()
            .ok_or_else(|| invalid("missing roundCounter state on replayed round"))?;
        require(
            rc_state.entry == row.entry
                && rc_state.exit == row.exit
                && round.total().as_amount() == Some(row.payout),
            "replayed round disagrees with pool row",
        )?;
        capabilities::check_events(&event_capabilities, round.events())?;
        event_count = event_count
            .checked_add(round.events().len() as u32)
            .ok_or_else(|| invalid("event count overflow"))?;

        let pool_line = encode_canonical(row)?;
        require(
            pool_line.len() <= MAX_RECORD_V8,
            "pool record exceeds limit",
        )?;
        pool_bytes.extend_from_slice(&pool_line);
        check_size(pool_bytes.len(), POOL_FILE.limit as usize)?;

        let event_line = encode_canonical(&round)?;
        require(
            event_line.len() <= MAX_RECORD_V8,
            "event record exceeds limit",
        )?;
        events_bytes.extend_from_slice(&event_line);
        check_size(events_bytes.len(), EVENTS_FILE.limit as usize)?;
        check_size(fixed + pool_bytes.len() + events_bytes.len(), max_bytes)?;
    }

    let package_hash = compute_package_hash(snapshot.math_hash(), &state_table_bytes, &pool_bytes);
    if derive_result_digest {
        let mut res_hasher = Sha256::new();
        res_hasher.update(b"emotiona-round-counter-result-v1\0");
        res_hasher.update(&state_table_bytes);
        res_hasher.update(b"\0");
        res_hasher.update(&pool_bytes);
        res_hasher.update(b"\0");
        res_hasher.update(&events_bytes);
        origin.result_digest = format!("{:x}", res_hasher.finalize());
    }
    let bodies: [(&str, u64, &[u8]); 4] = [
        (DEFINITION_V8.path, DEFINITION_V8.limit, &definition_bytes),
        (
            STATE_TABLE_FILE.path,
            STATE_TABLE_FILE.limit,
            &state_table_bytes,
        ),
        (POOL_FILE.path, POOL_FILE.limit, &pool_bytes),
        (EVENTS_FILE.path, EVENTS_FILE.limit, &events_bytes),
    ];
    let files = bodies
        .iter()
        .map(|(path, _, bytes)| FileEvidence {
            path: (*path).to_owned(),
            bytes: Amount(bytes.len() as u64),
            sha256: sha256_hex(bytes),
        })
        .collect();

    let manifest = Manifest {
        version: ROUND_COUNTER_ARCHIVE_VERSION,
        kind,
        origin,
        math_hash: snapshot.math_hash().to_owned(),
        package_hash,
        files,
        odds: Odds {
            total_mass: Share::new(1, 1).expect("1/1"),
            hit_rate: analysis.stationary_hit_rate.clone(),
            rtp: analysis.stationary_rtp.clone(),
            round_count: pool_rows.len() as u32,
            event_count,
        },
        required_event_capabilities: event_capabilities,
        wager: snapshot.wager(),
        round_counter: RoundCounterManifestMeta {
            marker_symbol_id: analysis.marker_symbol_id.clone(),
            wild_symbol_id: analysis.wild_symbol_id.clone(),
            threshold: analysis.threshold,
            total_combinations: analysis.total_combinations,
            max_combined_award: analysis.max_combined_award,
            cap: settings.cap,
            period: analysis.period,
            reachable_states: analysis.reachable_states.clone(),
            min_distinct_seeds_per_group: settings.min_distinct_seeds_per_group,
        },
    };
    let manifest_bytes = encode_canonical(&manifest)?;
    check_size(manifest_bytes.len(), MANIFEST_FILE.limit as usize)?;

    let entries = [
        (
            MANIFEST_FILE.path,
            MANIFEST_FILE.limit,
            manifest_bytes.as_slice(),
        ),
        bodies[0],
        bodies[1],
        bodies[2],
        bodies[3],
    ];
    let total_size = archive::encoded_size(entries.iter().map(|(_, _, b)| b.len()));
    check_size(total_size, max_bytes)?;
    let mut out = Vec::with_capacity(total_size);
    archive::write(&mut out, &entries)?;
    Ok(out)
}

/// Strictly verify a `v10` round-counter archive: framing, digests, canonical JSON, exact
/// re-enumeration of state transitions and unit row sums, distinct-seed group coverage,
/// stationary weights/RTP, and full deterministic seed-to-event replay for every retained round.
pub fn read_round_counter_package(
    mut archive: impl Read,
    selected: Option<u32>,
) -> io::Result<RoundCounterPackage> {
    let mut entry = archive::entry(&mut archive, MANIFEST_FILE.path, MANIFEST_FILE.limit)?;
    let mut manifest_buf = Vec::new();
    entry.read_to_end(&mut manifest_buf)?;
    entry.finish(None)?;
    let manifest: Manifest = canonical_json(&manifest_buf)?;
    require(
        manifest.version == ROUND_COUNTER_ARCHIVE_VERSION,
        "unsupported round-counter archive version",
    )?;
    require(
        valid_id(&manifest.origin.run_id)
            && manifest.origin.revision_id.as_deref().is_none_or(valid_id)
            && valid_digest(&manifest.origin.input_digest)
            && valid_digest(&manifest.origin.result_digest)
            && valid_digest(&manifest.math_hash)
            && valid_digest(&manifest.package_hash),
        "invalid round-counter provenance or digests",
    )?;
    let expected_paths = [
        DEFINITION_V8.path,
        STATE_TABLE_FILE.path,
        POOL_FILE.path,
        EVENTS_FILE.path,
    ];
    require(
        manifest.files.len() == expected_paths.len()
            && manifest
                .files
                .iter()
                .zip(expected_paths)
                .all(|(f, p)| f.path == p && valid_digest(&f.sha256)),
        "invalid round-counter archive file list",
    )?;

    // 1) Read and verify definition.json
    let mut entry = listed_entry(&mut archive, &DEFINITION_V8, &manifest.files[0])?;
    let mut def_bytes = Vec::new();
    entry.read_to_end(&mut def_bytes)?;
    entry.finish(Some(&manifest.files[0].sha256))?;
    let snapshot = read_canonical_lines(
        def_bytes
            .strip_suffix(b"\n")
            .ok_or_else(|| invalid("missing definition terminator"))?,
    )
    .map_err(invalid)?;
    require(
        snapshot.math_hash() == manifest.math_hash,
        "definition mathHash disagrees with manifest",
    )?;
    require(
        snapshot.has_round_counter(),
        "v10 archive definition does not configure roundCounter",
    )?;
    require(
        manifest.wager == snapshot.wager(),
        "definition and manifest disagree on wager",
    )?;
    let expected_caps = capabilities::required_event_capabilities(&snapshot)?;
    require(
        manifest.required_event_capabilities == expected_caps,
        "required event capabilities disagree with definition",
    )?;

    // Re-enumerate exact transition probabilities and stationary weights directly from definition.json!
    let analysis = enumerate_round_counter(&snapshot).map_err(invalid)?;
    analysis
        .validate_cap(Some(manifest.round_counter.cap))
        .map_err(|_| invalid("manifest cap does not cover largest combined award"))?;
    require(
        manifest.round_counter.marker_symbol_id == analysis.marker_symbol_id
            && manifest.round_counter.wild_symbol_id == analysis.wild_symbol_id
            && manifest.round_counter.threshold == analysis.threshold
            && manifest.round_counter.total_combinations == analysis.total_combinations
            && manifest.round_counter.max_combined_award == analysis.max_combined_award
            && manifest.round_counter.period == analysis.period
            && manifest.round_counter.reachable_states == analysis.reachable_states
            && manifest.round_counter.min_distinct_seeds_per_group >= 1,
        "manifest roundCounter metadata disagrees with exact enumeration",
    )?;

    // 2) Read and verify state-table.json
    let mut entry = listed_entry(&mut archive, &STATE_TABLE_FILE, &manifest.files[1])?;
    let mut state_table_bytes = Vec::new();
    entry.read_to_end(&mut state_table_bytes)?;
    entry.finish(Some(&manifest.files[1].sha256))?;
    let state_table: RoundCounterStateTable = canonical_json(&state_table_bytes)?;
    require(
        state_table.threshold == analysis.threshold
            && state_table.total_combinations == analysis.total_combinations
            && state_table.max_combined_award == analysis.max_combined_award
            && state_table.cap == manifest.round_counter.cap
            && state_table.period == analysis.period
            && state_table.reachable_states == analysis.reachable_states
            && state_table.min_distinct_seeds_per_group
                == manifest.round_counter.min_distinct_seeds_per_group
            && state_table.stationary_rtp == analysis.stationary_rtp
            && state_table.stationary_hit_rate == analysis.stationary_hit_rate
            && state_table.states.len() == analysis.threshold as usize,
        "state-table disagrees with exact enumeration or manifest",
    )?;

    let one = Share::new(1, 1).expect("1/1");
    for (s_idx, state) in state_table.states.iter().enumerate() {
        require(
            state.entry == s_idx as u32
                && state.stationary_weight == analysis.stationary_weights[s_idx]
                && state.mean_return == analysis.state_mean_returns[s_idx]
                && state.hit_rate == analysis.state_hit_rates[s_idx]
                && state.exit_probabilities == analysis.transitions[s_idx],
            "state-table row disagrees with exact enumeration",
        )?;
        let exit_sum = state
            .exit_probabilities
            .iter()
            .fold(Share::zero(), |acc, p| &acc + p);
        require(exit_sum == one, "exit probabilities do not sum to 1/1")?;

        let expected_groups = analysis.positive_groups(s_idx as u32);
        require(
            state.groups.len() == expected_groups.len(),
            "state-table positive group count mismatch",
        )?;
        let mut mass_sum = Share::zero();
        for (delivered, (exp_exit, exp_payout, exp_count, exp_mass)) in
            state.groups.iter().zip(expected_groups)
        {
            require(
                delivered.exit == exp_exit
                    && delivered.payout == exp_payout
                    && delivered.count == exp_count
                    && delivered.mass == exp_mass
                    && delivered.retained_seeds >= state_table.min_distinct_seeds_per_group,
                "state-table group disagrees with enumeration or distinct-seed minimum",
            )?;
            mass_sum = &mass_sum + &delivered.mass;
        }
        require(mass_sum == one, "state group masses do not sum to 1/1")?;
    }

    // 3) Read and verify pool.ndjson
    let mut entry = listed_entry(&mut archive, &POOL_FILE, &manifest.files[2])?;
    let mut pool_bytes = Vec::new();
    entry.read_to_end(&mut pool_bytes)?;
    entry.finish(Some(&manifest.files[2].sha256))?;
    require(
        compute_package_hash(snapshot.math_hash(), &state_table_bytes, &pool_bytes)
            == manifest.package_hash,
        "packageHash disagrees with delivered state table and pool",
    )?;

    let mut pool_reader = BufReader::new(pool_bytes.as_slice());
    let mut line_buf = Vec::new();
    let mut pool_rows: Vec<RoundCounterPoolRound> = Vec::new();
    let mut seen_ordinals: BTreeSet<u32> = BTreeSet::new();
    let mut seeds_by_group: BTreeMap<(u32, u32, Amount), BTreeSet<Seed>> = BTreeMap::new();
    let mut weight_by_group: BTreeMap<(u32, u32, Amount), Share> = BTreeMap::new();

    while let Some(row) = next_record_with_limit::<RoundCounterPoolRound>(
        &mut pool_reader,
        &mut line_buf,
        MAX_RECORD_V8,
    )? {
        require(
            seen_ordinals.insert(row.ordinal),
            "duplicate ordinal in pool.ndjson",
        )?;
        require(
            (row.entry as usize) < state_table.states.len()
                && (row.exit as usize) < state_table.states.len(),
            "pool row counter out of bounds",
        )?;
        let expected_group = state_table.states[row.entry as usize]
            .groups
            .iter()
            .find(|g| g.exit == row.exit && g.payout == row.payout)
            .ok_or_else(|| invalid("pool row references non-existent positive group"))?;
        let expected_weight = expected_group
            .mass
            .checked_div(&Share::new(u64::from(expected_group.retained_seeds), 1).expect("pos"))
            .ok_or_else(|| invalid("invalid group retained count"))?;
        require(
            row.group_mass == expected_group.mass && row.weight == expected_weight,
            "pool row weight or groupMass disagrees with state-table",
        )?;
        require(
            seeds_by_group
                .entry((row.entry, row.exit, row.payout))
                .or_default()
                .insert(row.seed),
            "duplicate seed within round-counter group",
        )?;
        let acc = weight_by_group
            .entry((row.entry, row.exit, row.payout))
            .or_insert_with(Share::zero);
        *acc = &*acc + &row.weight;
        pool_rows.push(row);
    }

    // Verify every positive group has exact retained count >= minimum and exact mass sum!
    for state in &state_table.states {
        for group in &state.groups {
            let key = (state.entry, group.exit, group.payout);
            let actual_seeds = seeds_by_group.get(&key).map_or(0, BTreeSet::len);
            require(
                actual_seeds == group.retained_seeds as usize
                    && actual_seeds >= state_table.min_distinct_seeds_per_group as usize,
                "incomplete distinct-seed coverage for positive round-counter group",
            )?;
            require(
                weight_by_group.get(&key) == Some(&group.mass),
                "group seed weights do not sum to exact group mass",
            )?;
        }
    }

    // 4) Read and deterministically replay EVERY round in events.ndjson!
    let rules = Rules {
        step_limit: snapshot.default_step_limit(),
        cap: Some(state_table.cap),
    };
    let mut entry = listed_entry(&mut archive, &EVENTS_FILE, &manifest.files[3])?;
    let mut reader = BufReader::new(&mut entry);
    let mut record_buf = Vec::new();
    let mut event_count = 0_u32;
    let mut selected_round = None;

    for row in &pool_rows {
        record_buf.clear();
        let read = reader
            .by_ref()
            .take((MAX_RECORD_V8 + 1) as u64)
            .read_until(b'\n', &mut record_buf)?;
        require(read > 0, "missing round record in events.ndjson")?;
        require(
            record_buf.len() <= MAX_RECORD_V8,
            "event record exceeds v8 record bound",
        )?;

        let expected =
            play_resolved_round_with_counter(&snapshot, row.seed, rules, Some(row.entry))
                .map_err(|err| invalid(format!("deterministic replay failed: {err:?}")))?;
        require(
            expected.version() == STATEFUL_ROUND_VERSION,
            "round-counter package requires version 2 stateful rounds",
        )?;
        require(
            expected.snapshot_id() == manifest.math_hash && expected.wager() == manifest.wager,
            "replayed round identity or wager disagrees with manifest",
        )?;
        let expected_rc = expected
            .round_counter()
            .ok_or_else(|| invalid("missing roundCounter state on replayed round"))?;
        require(
            expected_rc.entry == row.entry
                && expected_rc.exit == row.exit
                && expected.total().as_amount() == Some(row.payout),
            "replayed round disagrees with pool row",
        )?;
        capabilities::check_events(&expected_caps, expected.events())?;
        let expected_bytes = encode_canonical(&expected)?;
        require(
            record_buf == expected_bytes,
            "delivered round ledger disagrees with deterministic replay",
        )?;
        event_count = event_count
            .checked_add(expected.events().len() as u32)
            .ok_or_else(|| invalid("event count overflow"))?;
        if selected == Some(row.ordinal) {
            selected_round = Some(canonical_json(&record_buf)?);
        }
    }
    record_buf.clear();
    require(
        reader.take(1).read_until(b'\n', &mut record_buf)? == 0,
        "unexpected trailing records in events.ndjson",
    )?;
    entry.finish(Some(&manifest.files[3].sha256))?;
    archive::finish(archive)?;

    require(
        selected.is_none() || selected_round.is_some(),
        "selected round is absent",
    )?;
    require(
        manifest.odds.total_mass == one
            && manifest.odds.rtp == analysis.stationary_rtp
            && manifest.odds.hit_rate == analysis.stationary_hit_rate
            && manifest.odds.round_count == pool_rows.len() as u32
            && manifest.odds.event_count == event_count,
        "manifest odds disagree with verified state-conditioned pool",
    )?;

    Ok(RoundCounterPackage {
        version: manifest.version,
        kind: manifest.kind,
        origin: manifest.origin,
        snapshot,
        math_hash: manifest.math_hash,
        package_hash: manifest.package_hash,
        required_event_capabilities: manifest.required_event_capabilities,
        wager: manifest.wager,
        event_count,
        state_table,
        pool: pool_rows,
        round: selected_round,
    })
}

fn check_cancelled(cancelled: &dyn Fn() -> bool) -> io::Result<()> {
    if cancelled() {
        return Err(io::Error::new(
            io::ErrorKind::Interrupted,
            "round-counter search cancelled",
        ));
    }
    Ok(())
}

/// A payout as a multiple of the wager, such as `12` or `2.5`.
fn wager_multiple(amount: Amount) -> String {
    let (whole, fraction) = (amount.0 / BASE_WAGER.0, amount.0 % BASE_WAGER.0);
    if fraction == 0 {
        return whole.to_string();
    }
    let digits = format!("{fraction:06}");
    format!("{whole}.{}", digits.trim_end_matches('0'))
}

fn check_size(size: usize, max_bytes: usize) -> io::Result<()> {
    if size > max_bytes {
        return Err(io::Error::new(
            io::ErrorKind::FileTooLarge,
            "archive exceeds storage allowance",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use emotiona_contract::resolution::resolve_lines;
    use serde_json::json;
    use std::cell::Cell;

    fn sample_snapshot() -> ResolvedSnapshot {
        snapshot_with_strips(json!([
            ["M", "B", "B", "B"],
            ["M", "B", "B", "B"],
            ["A", "B"],
            ["B"],
            ["B"]
        ]))
    }

    /// One `M` on each of the first two reels and one `A` on the third, so the 12x
    /// line win needs one exact stop on each of them: 1 of 512 stop combinations.
    fn single_stop_snapshot() -> ResolvedSnapshot {
        let reel = |symbol: &'static str| {
            let mut strip = vec!["B"; 8];
            strip[0] = symbol;
            strip
        };
        snapshot_with_strips(json!([reel("M"), reel("M"), reel("A"), ["B"], ["B"]]))
    }

    fn snapshot_with_strips(strips: Value) -> ResolvedSnapshot {
        let draft = json!({
            "version": 1,
            "evaluatorVersion": 8,
            "streamVersion": 1,
            "id": "rc-export-fixture",
            "modeId": "base",
            "dimensions": { "reels": 5, "rows": 3 },
            "winRules": {
                "between": "sum",
                "stack": "highest",
                "wilds": [{ "symbolId": "W", "excludes": [], "ownPay": true }],
                "multipliers": [],
                "rules": [
                    {
                        "id": "lines",
                        "kind": "line",
                        "direction": "left-to-right",
                        "minimum": 3,
                        "priority": 10,
                        "exclusive": false,
                        "overlap": true,
                        "within": "highest-per-path",
                        "symbols": [],
                        "awards": []
                    },
                    {
                        "id": "crossing-prize",
                        "kind": "scatter",
                        "direction": "left-to-right",
                        "minimum": 1,
                        "priority": 5,
                        "exclusive": false,
                        "overlap": true,
                        "within": "highest",
                        "symbols": ["W"],
                        "awards": [{ "count": 1, "amount": "2000000" }]
                    }
                ]
            },
            "gridEffects": {
                "repeat": "none",
                "limit": 0,
                "actions": [],
                "roundCounter": {
                    "markerSymbolId": "M",
                    "wildSymbolId": "W",
                    "threshold": 7
                }
            },
            "modes": [{
                "id": "base",
                "symbols": ["A", "B", "M", "W"],
                "strips": strips,
                "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
                "awards": [{ "symbolId": "A", "count": 3, "amount": ["10"], "quantize": "exact" }]
            }],
            "features": []
        });
        resolve_lines(&draft.to_string()).expect("valid fixture")
    }

    fn sample_origin() -> Origin {
        Origin {
            run_id: "rc-run-1".into(),
            revision_id: Some("rev-1".into()),
            input_digest: "a".repeat(64),
            result_digest: "b".repeat(64),
        }
    }

    fn unpack_tar(bytes: &[u8]) -> Vec<(String, Vec<u8>)> {
        let mut out = Vec::new();
        let mut offset = 0;
        while offset + 512 <= bytes.len() {
            let header = &bytes[offset..offset + 512];
            if header.iter().all(|&b| b == 0) {
                break;
            }
            let name_end = header[..100].iter().position(|&b| b == 0).unwrap_or(100);
            let name = String::from_utf8(header[..name_end].to_vec()).unwrap();
            let size_end = header[124..136]
                .iter()
                .position(|&b| b == 0 || b == b' ')
                .unwrap_or(12);
            let size_str = std::str::from_utf8(&header[124..124 + size_end]).unwrap();
            let size = usize::from_str_radix(size_str.trim(), 8).unwrap();
            let data_start = offset + 512;
            let data = bytes[data_start..data_start + size].to_vec();
            out.push((name, data));
            let blocks = size.div_ceil(512);
            offset = data_start + blocks * 512;
        }
        out
    }

    fn repack_with_updated_digests(entries: &[(String, Vec<u8>)]) -> Vec<u8> {
        let mut map: BTreeMap<String, Vec<u8>> = entries.iter().cloned().collect();
        let mut manifest: Value = serde_json::from_slice(&map["manifest.json"]).unwrap();
        let math_hash = manifest["mathHash"].as_str().unwrap().to_owned();
        manifest["packageHash"] = Value::String(compute_package_hash(
            &math_hash,
            &map["state-table.json"],
            &map["pool.ndjson"],
        ));
        for f in manifest["files"].as_array_mut().unwrap() {
            let path = f["path"].as_str().unwrap().to_owned();
            let body = &map[&path];
            f["bytes"] = Value::String(body.len().to_string());
            f["sha256"] = Value::String(sha256_hex(body));
        }
        manifest.sort_all_objects();
        let mut m_bytes = serde_json::to_vec(&manifest).unwrap();
        m_bytes.push(b'\n');
        map.insert("manifest.json".into(), m_bytes);

        let order = [
            "manifest.json",
            "definition.json",
            "state-table.json",
            "pool.ndjson",
            "events.ndjson",
        ];
        let tar_entries: Vec<(&str, u64, &[u8])> = order
            .iter()
            .map(|&name| (name, 128 * 1024 * 1024, map[name].as_slice()))
            .collect();
        let mut out = Vec::new();
        archive::write(&mut out, &tar_entries).unwrap();
        out
    }

    fn settings(max_search_per_state: u32) -> RoundCounterPackageSettings {
        RoundCounterPackageSettings {
            cap: Amount(12 * BASE_WAGER.0),
            min_distinct_seeds_per_group: 2,
            seed_prefix: [3_u8; 24],
            max_search_per_state,
        }
    }

    fn encode(snapshot: &ResolvedSnapshot, max_search: u32) -> io::Result<Vec<u8>> {
        encode_round_counter_package(
            Kind::Verified,
            sample_origin(),
            snapshot,
            settings(max_search),
            16 * 1024 * 1024,
        )
    }

    #[test]
    fn covers_a_single_stop_payout_and_stops_early_with_unchanged_bytes() {
        let snapshot = single_stop_snapshot();
        let analysis = enumerate_round_counter(&snapshot).unwrap();
        assert_eq!(analysis.total_combinations, 512);
        assert!((0..7).any(|entry| {
            analysis
                .positive_groups(entry)
                .iter()
                .any(|&(_, _, count, _)| count == 1)
        }));

        let bytes = encode(&snapshot, 1_000_000).expect("the full budget is allowed");
        assert_eq!(bytes, encode(&snapshot, 100_000).unwrap());
        let package = read_round_counter_package(bytes.as_slice(), None).unwrap();
        for state in &package.state_table.states {
            assert!(state.groups.iter().all(|group| group.retained_seeds == 2));
        }
        assert!(encode(&snapshot, 1_000_001).is_err());
    }

    /// Captured from the search as it was before this budget changed.
    #[test]
    fn keeps_the_bytes_of_an_earlier_successful_search() {
        let bytes = encode(&sample_snapshot(), 4_000).unwrap();
        assert_eq!(
            sha256_hex(&bytes),
            "05c3bfc0fde822c995d57c5b34e593c76fe77a7c1b232e1ff5c1a314d554c57a"
        );
    }

    #[test]
    fn an_exhausted_search_names_the_state_and_payout_and_changes_nothing() {
        let error = encode(&single_stop_snapshot(), 100)
            .unwrap_err()
            .to_string();
        assert!(
            error.starts_with("incomplete round-counter coverage for entry state "),
            "{error}"
        );
        assert!(error.contains("after 100 attempts"), "{error}");
        assert!(error.contains("\u{d7} with exit state "), "{error}");
        assert!(error.ends_with("Nothing was changed."), "{error}");
    }

    #[test]
    fn cancelling_at_any_check_stops_the_search_and_the_replay() {
        let snapshot = single_stop_snapshot();
        let run = |cancel_at: u32| {
            let checks = Cell::new(0_u32);
            let result = encode_round_counter_run(
                Kind::Verified,
                sample_origin(),
                &snapshot,
                settings(1_000_000),
                16 * 1024 * 1024,
                &|| {
                    checks.set(checks.get() + 1);
                    checks.get() >= cancel_at
                },
            );
            (result, checks.get())
        };
        let (finished, total) = run(u32::MAX);
        assert!(finished.is_ok());
        for cancel_at in 1..=total {
            let (result, checks) = run(cancel_at);
            assert_eq!(result.unwrap_err().kind(), io::ErrorKind::Interrupted);
            assert_eq!(checks, cancel_at);
        }
    }

    #[test]
    fn writes_payouts_as_wager_multiples() {
        assert_eq!(wager_multiple(Amount(12 * BASE_WAGER.0)), "12");
        assert_eq!(wager_multiple(Amount(BASE_WAGER.0 * 5 / 2)), "2.5");
        assert_eq!(wager_multiple(Amount(0)), "0");
    }

    #[test]
    fn encodes_and_verifies_v10_round_counter_package_and_blocks_incomplete_coverage() {
        let snap = sample_snapshot();
        let settings = RoundCounterPackageSettings {
            cap: Amount(12 * BASE_WAGER.0),
            min_distinct_seeds_per_group: 2,
            seed_prefix: [3_u8; 24],
            max_search_per_state: 4_000,
        };

        // Incomplete coverage (max_search_per_state = 1 cannot satisfy min 2 seeds per positive group) must block export!
        let incomplete = encode_round_counter_package(
            Kind::Verified,
            sample_origin(),
            &snap,
            RoundCounterPackageSettings {
                max_search_per_state: 1,
                ..settings
            },
            16 * 1024 * 1024,
        );
        assert!(incomplete.is_err());

        // Complete package encodes and passes strict read + deterministic replay!
        let bytes = encode_round_counter_package(
            Kind::Verified,
            sample_origin(),
            &snap,
            settings,
            16 * 1024 * 1024,
        )
        .expect("v10 encodes");
        let pkg = read_round_counter_package(bytes.as_slice(), Some(0)).expect("v10 verifies");
        assert_eq!(pkg.version, ROUND_COUNTER_ARCHIVE_VERSION);
        assert_eq!(pkg.math_hash, snap.math_hash());
        assert!(pkg.round.is_some());
        assert_eq!(pkg.state_table.states.len(), 7);
        assert!(
            pkg.required_event_capabilities
                .contains(&EventCapability::RoundCounter)
        );
        for state in &pkg.state_table.states {
            let sum = state
                .exit_probabilities
                .iter()
                .fold(Share::zero(), |acc, p| &acc + p);
            assert_eq!(sum, Share::new(1, 1).unwrap());
            for g in &state.groups {
                assert!(g.retained_seeds >= 2);
            }
        }
    }

    #[test]
    fn v10_reader_rejects_altered_state_weight_award_missing_round_and_duplicate_seed() {
        let snap = sample_snapshot();
        let settings = RoundCounterPackageSettings {
            cap: Amount(12 * BASE_WAGER.0),
            min_distinct_seeds_per_group: 2,
            seed_prefix: [5_u8; 24],
            max_search_per_state: 4_000,
        };
        let valid = encode_round_counter_package(
            Kind::Verified,
            sample_origin(),
            &snap,
            settings,
            16 * 1024 * 1024,
        )
        .expect("valid v10");
        let base_entries = unpack_tar(&valid);

        // 1) Altered exit state in pool.ndjson
        {
            let mut entries = base_entries.clone();
            let pool = &mut entries
                .iter_mut()
                .find(|(n, _)| n == "pool.ndjson")
                .unwrap()
                .1;
            let mut lines: Vec<Value> = pool
                .split(|&b| b == b'\n')
                .filter(|l| !l.is_empty())
                .map(|l| serde_json::from_slice(l).unwrap())
                .collect();
            let cur_exit = lines[0]["exit"].as_u64().unwrap();
            lines[0]["exit"] = json!((cur_exit + 1) % 7);
            let mut rebuilt = Vec::new();
            for mut line in lines {
                line.sort_all_objects();
                rebuilt.extend_from_slice(&serde_json::to_vec(&line).unwrap());
                rebuilt.push(b'\n');
            }
            *pool = rebuilt;
            let tampered = repack_with_updated_digests(&entries);
            assert!(read_round_counter_package(tampered.as_slice(), None).is_err());
        }

        // 2) Altered award in events.ndjson
        {
            let mut entries = base_entries.clone();
            let events = &mut entries
                .iter_mut()
                .find(|(n, _)| n == "events.ndjson")
                .unwrap()
                .1;
            let mut lines: Vec<Value> = events
                .split(|&b| b == b'\n')
                .filter(|l| !l.is_empty())
                .map(|l| serde_json::from_slice(l).unwrap())
                .collect();
            lines[0]["total"] = json!("999000000");
            let mut rebuilt = Vec::new();
            for mut line in lines {
                line.sort_all_objects();
                rebuilt.extend_from_slice(&serde_json::to_vec(&line).unwrap());
                rebuilt.push(b'\n');
            }
            *events = rebuilt;
            let tampered = repack_with_updated_digests(&entries);
            assert!(read_round_counter_package(tampered.as_slice(), None).is_err());
        }

        // 3) Missing round (drop last line of events.ndjson)
        {
            let mut entries = base_entries.clone();
            let events = &mut entries
                .iter_mut()
                .find(|(n, _)| n == "events.ndjson")
                .unwrap()
                .1;
            let mut lines: Vec<&[u8]> = events
                .split(|&b| b == b'\n')
                .filter(|l| !l.is_empty())
                .collect();
            lines.pop();
            let mut rebuilt = Vec::new();
            for line in lines {
                rebuilt.extend_from_slice(line);
                rebuilt.push(b'\n');
            }
            *events = rebuilt;
            let tampered = repack_with_updated_digests(&entries);
            assert!(read_round_counter_package(tampered.as_slice(), None).is_err());
        }

        // 4) Altered weight in pool.ndjson
        {
            let mut entries = base_entries.clone();
            let pool = &mut entries
                .iter_mut()
                .find(|(n, _)| n == "pool.ndjson")
                .unwrap()
                .1;
            let mut lines: Vec<Value> = pool
                .split(|&b| b == b'\n')
                .filter(|l| !l.is_empty())
                .map(|l| serde_json::from_slice(l).unwrap())
                .collect();
            lines[0]["weight"]["numerator"] = json!("999");
            let mut rebuilt = Vec::new();
            for mut line in lines {
                line.sort_all_objects();
                rebuilt.extend_from_slice(&serde_json::to_vec(&line).unwrap());
                rebuilt.push(b'\n');
            }
            *pool = rebuilt;
            let tampered = repack_with_updated_digests(&entries);
            assert!(read_round_counter_package(tampered.as_slice(), None).is_err());
        }

        // 5) Duplicate seed within the same positive group (with valid file digests and packageHash!)
        {
            let mut entries = base_entries.clone();
            let pool = &mut entries
                .iter_mut()
                .find(|(n, _)| n == "pool.ndjson")
                .unwrap()
                .1;
            let mut pool_lines: Vec<Value> = pool
                .split(|&b| b == b'\n')
                .filter(|l| !l.is_empty())
                .map(|l| serde_json::from_slice(l).unwrap())
                .collect();
            // Rows 0 and 1 belong to the same (entry, exit, payout) group (min_distinct_seeds_per_group = 2).
            assert_eq!(pool_lines[0]["entry"], pool_lines[1]["entry"]);
            assert_eq!(pool_lines[0]["exit"], pool_lines[1]["exit"]);
            assert_eq!(pool_lines[0]["payout"], pool_lines[1]["payout"]);
            pool_lines[1]["seed"] = pool_lines[0]["seed"].clone();
            let mut rebuilt_pool = Vec::new();
            for mut line in pool_lines {
                line.sort_all_objects();
                rebuilt_pool.extend_from_slice(&serde_json::to_vec(&line).unwrap());
                rebuilt_pool.push(b'\n');
            }
            *pool = rebuilt_pool;
            let events = &mut entries
                .iter_mut()
                .find(|(n, _)| n == "events.ndjson")
                .unwrap()
                .1;
            let mut event_lines: Vec<Vec<u8>> = events
                .split(|&b| b == b'\n')
                .filter(|l| !l.is_empty())
                .map(<[u8]>::to_vec)
                .collect();
            event_lines[1] = event_lines[0].clone();
            let mut rebuilt_events = Vec::new();
            for line in event_lines {
                rebuilt_events.extend_from_slice(&line);
                rebuilt_events.push(b'\n');
            }
            *events = rebuilt_events;
            let tampered = repack_with_updated_digests(&entries);
            let err = read_round_counter_package(tampered.as_slice(), None)
                .expect_err("duplicate seed must fail");
            assert!(
                err.to_string().contains("duplicate seed"),
                "expected duplicate seed error, got: {err}"
            );
        }

        // 6) Cross-file pool vs. replay mismatch WITH valid digests, valid packageHash, and
        //    authentic deterministic events for the swapped seeds!
        {
            let mut entries = base_entries.clone();
            let mut pool_lines: Vec<Value> = entries
                .iter()
                .find(|(n, _)| n == "pool.ndjson")
                .unwrap()
                .1
                .split(|&b| b == b'\n')
                .filter(|l| !l.is_empty())
                .map(|l| serde_json::from_slice(l).unwrap())
                .collect();
            let mut event_lines: Vec<Vec<u8>> = entries
                .iter()
                .find(|(n, _)| n == "events.ndjson")
                .unwrap()
                .1
                .split(|&b| b == b'\n')
                .filter(|l| !l.is_empty())
                .map(<[u8]>::to_vec)
                .collect();
            // Find two rows with the SAME entry state but DIFFERENT (exit, payout) groups!
            let idx_a = 0_usize;
            let entry_a = pool_lines[idx_a]["entry"].as_u64().unwrap();
            let exit_a = pool_lines[idx_a]["exit"].as_u64().unwrap();
            let payout_a = pool_lines[idx_a]["payout"].as_str().unwrap().to_owned();
            let idx_b = pool_lines
                .iter()
                .position(|row| {
                    row["entry"].as_u64() == Some(entry_a)
                        && (row["exit"].as_u64() != Some(exit_a)
                            || row["payout"].as_str() != Some(payout_a.as_str()))
                })
                .expect("two distinct groups for same entry state");
            // Swap ONLY the seeds in pool.ndjson and swap their authentic events in events.ndjson!
            // Now every integrity digest, packageHash, eventCount, AND deterministic replay of row.seed
            // matches events.ndjson — EXCEPT replayed exit/payout disagrees with row.exit/row.payout!
            let seed_a = pool_lines[idx_a]["seed"].clone();
            let seed_b = pool_lines[idx_b]["seed"].clone();
            pool_lines[idx_a]["seed"] = seed_b;
            pool_lines[idx_b]["seed"] = seed_a;
            event_lines.swap(idx_a, idx_b);

            let mut rebuilt_pool = Vec::new();
            for mut line in pool_lines {
                line.sort_all_objects();
                rebuilt_pool.extend_from_slice(&serde_json::to_vec(&line).unwrap());
                rebuilt_pool.push(b'\n');
            }
            entries
                .iter_mut()
                .find(|(n, _)| n == "pool.ndjson")
                .unwrap()
                .1 = rebuilt_pool;

            let mut rebuilt_events = Vec::new();
            for line in event_lines {
                rebuilt_events.extend_from_slice(&line);
                rebuilt_events.push(b'\n');
            }
            entries
                .iter_mut()
                .find(|(n, _)| n == "events.ndjson")
                .unwrap()
                .1 = rebuilt_events;

            let tampered = repack_with_updated_digests(&entries);
            let err = read_round_counter_package(tampered.as_slice(), None)
                .expect_err("cross-file pool vs replay mismatch must fail");
            assert!(
                err.to_string()
                    .contains("replayed round disagrees with pool row"),
                "expected pool-vs-replay mismatch error, got: {err}"
            );
        }
    }

    #[test]
    fn encoder_rejects_unbounded_or_impossible_search_settings_before_allocating() {
        let snap = sample_snapshot();
        // Huge min_distinct_seeds_per_group must reject immediately without OOM.
        let huge = encode_round_counter_package(
            Kind::Verified,
            sample_origin(),
            &snap,
            RoundCounterPackageSettings {
                cap: Amount(12 * BASE_WAGER.0),
                min_distinct_seeds_per_group: u32::MAX,
                seed_prefix: [9_u8; 24],
                max_search_per_state: 100,
            },
            16 * 1024 * 1024,
        );
        assert!(huge.is_err());

        // Zero or oversized max_search_per_state must reject immediately.
        let zero_search = encode_round_counter_package(
            Kind::Verified,
            sample_origin(),
            &snap,
            RoundCounterPackageSettings {
                cap: Amount(12 * BASE_WAGER.0),
                min_distinct_seeds_per_group: 1,
                seed_prefix: [9_u8; 24],
                max_search_per_state: 0,
            },
            16 * 1024 * 1024,
        );
        assert!(zero_search.is_err());

        let huge_search = encode_round_counter_package(
            Kind::Verified,
            sample_origin(),
            &snap,
            RoundCounterPackageSettings {
                cap: Amount(12 * BASE_WAGER.0),
                min_distinct_seeds_per_group: 1,
                seed_prefix: [9_u8; 24],
                max_search_per_state: MAX_SEARCH_PER_STATE + 1,
            },
            16 * 1024 * 1024,
        );
        assert!(huge_search.is_err());
    }

    #[test]
    fn golden_round_counter_v10_fixture_matches_rust_encoder() {
        let snap = sample_snapshot();
        let bytes = encode_round_counter_package(
            Kind::Verified,
            sample_origin(),
            &snap,
            RoundCounterPackageSettings {
                cap: Amount(12 * BASE_WAGER.0),
                min_distinct_seeds_per_group: 2,
                seed_prefix: [7_u8; 24],
                max_search_per_state: 4_096,
            },
            16 * 1024 * 1024,
        )
        .expect("golden v10 package encodes");
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/round-counter-v10.tar");
        if std::env::var_os("UPDATE_GOLDEN_FIXTURES").is_some() {
            std::fs::write(&path, &bytes).expect("write golden v10 fixture");
        }
        let committed =
            std::fs::read(&path).expect("committed round-counter-v10.tar fixture exists");
        assert_eq!(bytes, committed, "round-counter-v10.tar drift detected");
        let verified = read_round_counter_package(committed.as_slice(), None)
            .expect("golden v10 fixture verifies in Rust");
        assert_eq!(verified.version, ROUND_COUNTER_ARCHIVE_VERSION);
        assert_eq!(verified.state_table.total_combinations, 32);
        assert_eq!(
            verified.state_table.max_combined_award,
            Amount(12 * BASE_WAGER.0)
        );
    }
}
