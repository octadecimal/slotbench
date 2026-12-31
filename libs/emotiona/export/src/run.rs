use std::{
    borrow::Cow,
    collections::{BTreeMap, BTreeSet},
    io::{self, BufRead, BufReader, Read},
};

use emotiona_contract::{
    Amount,
    compute::ComputePool,
    feasibility::{CoverageScope, FrozenAllocation, Share},
    generation::{
        Discovery, DiversityFits, Generation, Outcome, PatternPins, Pool, RetentionPolicy, Settings,
    },
    maximum_return::{MaximumReturnStats, RoundAward},
    resolution::{ResolvedSnapshot, read_canonical_lines},
    stream::Seed,
};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::{
    archive, invalid, listed_entry, listed_entry_path, require,
    visual_kit::{
        MAX_ASSET_BYTES, MAX_GAME_ASSET_BYTES, MAX_GAME_ASSETS, MAX_VISUAL_KIT_MANIFEST_BYTES,
        VisualKitAssetRef, VisualKitBundle, VisualKitManifest, snapshot_symbol_ids, validate_asset,
    },
    wire::{
        DEFINITION_V8, FILES, File, FileEvidence, MAX_RECORD, MAX_RECORD_V8, Record,
        canonical_json, valid_id,
    },
};

pub use capabilities::{EventCapability, required_event_capabilities};
pub(crate) mod capabilities;

#[cfg(test)]
mod tests;

const CORE_VERSION: u32 = 2;
const SUPPLEMENTED_VERSION: u32 = 3;
const MAXIMUM_RETURN_VERSION: u32 = 4;
const REFINED_VERSION: u32 = 5;
const FITTED_VERSION: u32 = 6;
const FEATURE_VERSION: u32 = 7;
const PER_BUCKET_VERSION: u32 = 8;
/// Version of every archive that carries `visual-kit.json`, whatever its math.
pub const VISUAL_KIT_VERSION: u32 = 9;
/// Event rows verified together. Both limits only bound buffered memory.
const REPLAY_CHUNK_SIZE: usize = 256;
const REPLAY_CHUNK_BYTES: usize = 8 * 1024 * 1024;
const MANIFEST: File = File {
    path: "manifest.json",
    limit: 256 * 1024,
};
const MATH_REPORT: File = File {
    path: "math-report.json",
    limit: 1024 * 1024,
};
const REPLAY_EVIDENCE: File = File {
    path: "replay-evidence.json",
    limit: 1024,
};
const VISUAL_KIT_MANIFEST: File = File {
    path: "visual-kit.json",
    limit: MAX_VISUAL_KIT_MANIFEST_BYTES as u64,
};

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Supplements {
    pub math_report: bool,
    pub replay_evidence: bool,
    #[serde(default)]
    pub visual_kit: bool,
}

/// Visual kit whose manifest and every asset passed archive verification.
pub type VerifiedVisualKit = VisualKitBundle;

impl Supplements {
    fn archive_version(
        self,
        pins: &PatternPins,
        fits: &DiversityFits,
        policy_present: bool,
    ) -> u32 {
        if !fits.is_empty() {
            FITTED_VERSION
        } else if !pins.is_empty() {
            REFINED_VERSION
        } else if policy_present {
            MAXIMUM_RETURN_VERSION
        } else if self.math_report || self.replay_evidence {
            SUPPLEMENTED_VERSION
        } else {
            CORE_VERSION
        }
    }
}

fn archive_version(
    supplements: Supplements,
    pins: &PatternPins,
    fits: &DiversityFits,
    policy_present: bool,
    feature_events: bool,
    retention_policy: RetentionPolicy,
) -> u32 {
    if supplements.visual_kit {
        VISUAL_KIT_VERSION
    } else if retention_policy == RetentionPolicy::PerBucket {
        PER_BUCKET_VERSION
    } else if feature_events {
        FEATURE_VERSION
    } else {
        supplements.archive_version(pins, fits, policy_present)
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Verified,
    Development,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Origin {
    pub run_id: String,
    pub revision_id: Option<String>,
    pub input_digest: String,
    pub result_digest: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SeedShortfall {
    pub scope: CoverageScope,
    pub lower: Amount,
    pub upper: Amount,
    pub required: Amount,
    pub actual: Amount,
}

#[derive(Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RunPoolRound {
    pub ordinal: u32,
    pub seed: Seed,
    pub payout: Amount,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_award: Option<RoundAward>,
    #[serde(deserialize_with = "Share::deserialize_archive")]
    pub weight: Share,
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
    plan_hash: String,
    run_hash: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    distribution_hash: Option<String>,
    files: Vec<FileEvidence>,
    odds: Odds,
    seed_shortfalls: Vec<SeedShortfall>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    maximum_return: Option<MaximumReturnStats>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    required_event_capabilities: Option<Vec<EventCapability>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    wager: Option<Amount>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Targets {
    allocation: FrozenAllocation,
    settings: Settings,
    checkpoint: Value,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pattern_pins: Option<PatternPins>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    diversity_fits: Option<DiversityFits>,
}

fn present<'de, T: Deserialize<'de>, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

impl Record for Manifest {
    fn object_fields(_: &Value) -> bool {
        true
    }
}
impl Record for Targets {
    fn object_fields(_: &Value) -> bool {
        true
    }
}
impl Record for RunPoolRound {
    fn object_fields(_: &Value) -> bool {
        true
    }
}
impl Record for Value {
    fn object_fields(_: &Value) -> bool {
        true
    }
}

#[derive(Debug)]
pub struct RunPackage {
    pub version: u32,
    pub required_event_capabilities: Vec<EventCapability>,
    pub kind: Kind,
    pub origin: Origin,
    pub snapshot: ResolvedSnapshot,
    pub allocation: FrozenAllocation,
    pub settings: Settings,
    pub math_hash: String,
    pub plan_hash: String,
    pub run_hash: String,
    pub distribution_hash: Option<String>,
    pub checkpoint: Vec<u8>,
    pub pattern_pins: PatternPins,
    pub diversity_fits: DiversityFits,
    pub seed_shortfalls: Vec<SeedShortfall>,
    pub supplements: Supplements,
    pub maximum_return: Option<MaximumReturnStats>,
    pub payout_weights: BTreeMap<Amount, Share>,
    pub total_mass: Share,
    pub hit_rate: Share,
    pub rtp: Share,
    pub wager: Amount,
    pub event_count: u32,
    pub pool: Vec<RunPoolRound>,
    /// The selected round's complete serialized event ledger.
    pub round: Option<Value>,
    /// Present exactly when `supplements.visual_kit` is set.
    pub visual_kit: Option<VerifiedVisualKit>,
}

/// Encode a candidate. The release gate must reopen the bytes and compare
/// the returned identities with its independently authorized run.
pub fn encode_run_package(
    kind: Kind,
    origin: Origin,
    run: &Generation<'_>,
    snapshot: &ResolvedSnapshot,
    discovery: &Discovery,
    max_bytes: usize,
) -> io::Result<Vec<u8>> {
    encode_run_package_with_supplements(
        kind,
        origin,
        run,
        snapshot,
        discovery,
        Supplements::default(),
        max_bytes,
    )
}

pub fn encode_run_package_with_supplements(
    kind: Kind,
    origin: Origin,
    run: &Generation<'_>,
    snapshot: &ResolvedSnapshot,
    discovery: &Discovery,
    supplements: Supplements,
    max_bytes: usize,
) -> io::Result<Vec<u8>> {
    encode_run_package_with_visual_kit(
        kind,
        origin,
        run,
        snapshot,
        discovery,
        supplements,
        None,
        max_bytes,
    )
}

/// Encode a candidate that can carry a visual kit. `visual_kit` must be present
/// exactly when `supplements.visual_kit` is set.
#[allow(clippy::too_many_arguments)]
pub fn encode_run_package_with_visual_kit(
    kind: Kind,
    origin: Origin,
    run: &Generation<'_>,
    snapshot: &ResolvedSnapshot,
    discovery: &Discovery,
    supplements: Supplements,
    visual_kit: Option<&VisualKitBundle>,
    max_bytes: usize,
) -> io::Result<Vec<u8>> {
    require(
        supplements.visual_kit == visual_kit.is_some(),
        "visual kit supplement disagrees with the supplied bundle",
    )?;
    require(
        snapshot.math_hash() == run.allocation().identity().math_hash(),
        "definition identity disagrees with the frozen run",
    )?;
    let event_capabilities = required_event_capabilities(snapshot)?;
    let is_v8 = snapshot.composed().is_some();
    let max_record = if is_v8 { MAX_RECORD_V8 } else { MAX_RECORD };
    let definition_file = if is_v8 { &DEFINITION_V8 } else { &FILES[0] };
    let pool = run.build_pool(discovery).map_err(engine)?;
    let seed_shortfalls = verify_minima(kind, snapshot, &pool)?;
    let checkpoint = discovery.checkpoint().map_err(engine)?;
    let targets = Targets {
        allocation: run.allocation().clone(),
        settings: run.settings(),
        checkpoint: serde_json::from_slice(&checkpoint).map_err(invalid)?,
        pattern_pins: (!run.pattern_pins().is_empty()).then(|| run.pattern_pins().clone()),
        diversity_fits: (!run.diversity_fits().is_empty()).then(|| run.diversity_fits().clone()),
    };
    let definition = [snapshot.canonical_math(), b"\n"].concat();
    let targets = encode(&targets)?;
    let definition_limit = if is_v8 {
        DEFINITION_V8.limit as usize
    } else {
        256 * 1024 + 1
    };
    check_size(definition.len(), definition_limit)?;
    check_size(targets.len(), FILES[1].limit as usize)?;
    let fixed = definition.len() + targets.len();
    let mut rows = Vec::new();
    let mut events = Vec::new();
    let mut event_count = 0;
    for (row, outcome) in expected_rows(&pool) {
        let round = run.replay(outcome).map_err(engine)?;
        capabilities::check_events(&event_capabilities, round.events())?;
        event_count += round.events().len() as u32;
        append_record(&mut rows, &row, FILES[2].limit, max_record)?;
        append_record(&mut events, &round, FILES[3].limit, max_record)?;
        check_size(fixed + rows.len() + events.len(), max_bytes)?;
    }
    let odds = Odds {
        total_mass: share(1, 1),
        hit_rate: pool.assigned_hit_rate().clone(),
        rtp: pool.assigned_rtp().clone(),
        round_count: discovery.outcomes().len() as u32,
        event_count,
    };
    let core_files = [definition_file, &FILES[1], &FILES[2], &FILES[3]];
    let mut bodies: Vec<(Cow<'_, str>, u64, Cow<'_, [u8]>)> = core_files
        .into_iter()
        .zip([definition, targets, rows, events])
        .map(|(file, bytes)| (file.path.into(), file.limit, bytes.into()))
        .collect();
    if supplements.math_report {
        let weights = pool
            .buckets()
            .iter()
            .filter(|bucket| !bucket.outcomes.is_empty())
            .map(|bucket| (bucket.payout, bucket.probability.clone()))
            .collect();
        bodies.push((
            MATH_REPORT.path.into(),
            MATH_REPORT.limit,
            math_report(&odds, &weights)?.into(),
        ));
    }
    if supplements.replay_evidence {
        let ledger_hash = sha256(&bodies[3].2);
        bodies.push((
            REPLAY_EVIDENCE.path.into(),
            REPLAY_EVIDENCE.limit,
            replay_evidence(&odds, &checkpoint, &ledger_hash)?.into(),
        ));
    }
    if let Some(kit) = visual_kit {
        kit.validate().map_err(invalid)?;
        check_kit_symbols(&kit.manifest, snapshot)?;
        bodies.push((
            VISUAL_KIT_MANIFEST.path.into(),
            VISUAL_KIT_MANIFEST.limit,
            kit.manifest.to_canonical_json().map_err(invalid)?.into(),
        ));
        // Asset IDs have one length, so map order is also path order.
        bodies.extend(kit.assets.values().map(|asset| {
            (
                asset.archive_path().into(),
                MAX_ASSET_BYTES as u64,
                asset.bytes.as_slice().into(),
            )
        }));
    }
    let maximum_return = pool.maximum_return();
    let manifest = encode(&Manifest {
        version: archive_version(
            supplements,
            run.pattern_pins(),
            run.diversity_fits(),
            maximum_return.is_some(),
            !event_capabilities.is_empty(),
            run.settings().retention_policy,
        ),
        required_event_capabilities: (!event_capabilities.is_empty()).then_some(event_capabilities),
        wager: snapshot.wager_mode().map(|mode| mode.cost()),
        maximum_return,
        kind,
        origin,
        math_hash: run.allocation().identity().math_hash().to_owned(),
        plan_hash: run.plan_hash().to_owned(),
        run_hash: run.run_hash().to_owned(),
        distribution_hash: run.distribution_hash().map_err(engine)?,
        files: bodies
            .iter()
            .map(|(path, _, bytes)| FileEvidence {
                path: path.clone().into_owned(),
                bytes: Amount(bytes.len() as u64),
                sha256: sha256(bytes),
            })
            .collect(),
        odds,
        seed_shortfalls,
    })?;
    check_size(manifest.len(), MANIFEST.limit as usize)?;
    let entries = std::iter::once((MANIFEST.path, MANIFEST.limit, manifest.as_slice()))
        .chain(
            bodies
                .iter()
                .map(|(path, limit, bytes)| (path.as_ref(), *limit, bytes.as_ref())),
        )
        .collect::<Vec<_>>();
    let length = archive::encoded_size(entries.iter().map(|(_, _, bytes)| bytes.len()));
    check_size(length, max_bytes)?;
    let mut output = Vec::with_capacity(length);
    archive::write(&mut output, &entries)?;
    Ok(output)
}

fn math_report(odds: &Odds, weights: &BTreeMap<Amount, Share>) -> io::Result<Vec<u8>> {
    let payout_weights: Vec<_> = weights.iter().collect();
    encode(&serde_json::json!({ "odds": odds, "payoutWeights": payout_weights }))
}

fn replay_evidence(odds: &Odds, checkpoint: &[u8], ledger_hash: &str) -> io::Result<Vec<u8>> {
    encode(&serde_json::json!({
        "roundCount": odds.round_count, "eventCount": odds.event_count,
        "checkpointSha256": sha256(checkpoint), "eventsSha256": ledger_hash,
    }))
}

pub fn check_run_eligibility(
    kind: Kind,
    snapshot: &ResolvedSnapshot,
    pool: &Pool,
) -> io::Result<Vec<SeedShortfall>> {
    required_event_capabilities(snapshot)?;
    verify_minima(kind, snapshot, pool)
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OversizedRound {
    pub ordinal: u32,
    pub payout: Amount,
    pub bytes: usize,
    pub limit: usize,
}

pub fn max_record_bytes(snapshot: &ResolvedSnapshot) -> usize {
    if snapshot.composed().is_some() {
        MAX_RECORD_V8
    } else {
        MAX_RECORD
    }
}

pub fn find_oversized_retained_rounds(
    run: &Generation<'_>,
    snapshot: &ResolvedSnapshot,
    pool: &Pool,
    compute_pool: &ComputePool,
) -> io::Result<Vec<OversizedRound>> {
    let limit = max_record_bytes(snapshot);
    let outcomes: Vec<&Outcome> = pool
        .buckets()
        .iter()
        .flat_map(|bucket| bucket.outcomes.iter())
        .collect();
    let checked =
        compute_pool.par_map_ordered(&outcomes, |outcome| -> io::Result<Option<OversizedRound>> {
            let round = run.replay(outcome).map_err(engine)?;
            let bytes = encode(&round)?.len();
            if bytes > limit {
                Ok(Some(OversizedRound {
                    ordinal: outcome.ordinal,
                    payout: outcome.payout,
                    bytes,
                    limit,
                }))
            } else {
                Ok(None)
            }
        });
    let mut oversized = Vec::new();
    for item in checked {
        if let Some(found) = item? {
            oversized.push(found);
        }
    }
    Ok(oversized)
}

fn check_size(size: usize, max_bytes: usize) -> io::Result<()> {
    if size > max_bytes {
        return Err(io::Error::new(
            io::ErrorKind::FileTooLarge,
            "archive exceeds the storage allowance",
        ));
    }
    Ok(())
}

/// [`read_run_package_with_pool`] on the calling thread.
pub fn read_run_package(archive: impl Read, selected: Option<u32>) -> io::Result<RunPackage> {
    read_run_package_with_pool(archive, selected, &ComputePool::single_threaded())
}

/// Verify the delivered executable definition, exact odds, and every round.
/// The caller may select an ordinal for presentation from the verified ledger.
/// The package, or the first error in archive order, is the same for any
/// thread count.
pub fn read_run_package_with_pool(
    mut archive: impl Read,
    selected: Option<u32>,
    pool: &ComputePool,
) -> io::Result<RunPackage> {
    let mut entry = archive::entry(&mut archive, MANIFEST.path, MANIFEST.limit)?;
    let manifest: Manifest = typed_entry(&mut entry)?;
    entry.finish(None)?;
    require(
        matches!(
            manifest.version,
            CORE_VERSION
                | SUPPLEMENTED_VERSION
                | MAXIMUM_RETURN_VERSION
                | REFINED_VERSION
                | FITTED_VERSION
                | FEATURE_VERSION
                | PER_BUCKET_VERSION
                | VISUAL_KIT_VERSION
        ),
        "unsupported run archive version",
    )?;
    require(
        valid_id(&manifest.origin.run_id)
            && manifest.origin.revision_id.as_deref().is_none_or(valid_id)
            && valid_digest(&manifest.origin.input_digest)
            && valid_digest(&manifest.origin.result_digest),
        "invalid run provenance",
    )?;
    let [_, _, _, _, optional @ ..] = manifest.files.as_slice() else {
        return Err(invalid("missing core file evidence"));
    };
    // Optional files have one fixed order. Anything left over is a visual-kit asset.
    let mut rest = optional;
    let math_report_file = take_listed(&mut rest, &MATH_REPORT);
    let replay_evidence_file = take_listed(&mut rest, &REPLAY_EVIDENCE);
    let visual_kit_file = take_listed(&mut rest, &VISUAL_KIT_MANIFEST);
    let asset_files = rest;
    let supplements = Supplements {
        math_report: math_report_file.is_some(),
        replay_evidence: replay_evidence_file.is_some(),
        visual_kit: visual_kit_file.is_some(),
    };
    require(
        supplements.visual_kit || asset_files.is_empty(),
        "invalid optional file evidence",
    )?;
    require(
        supplements.visual_kit == (manifest.version == VISUAL_KIT_VERSION),
        "archive version disagrees with optional files: a visual kit requires version 9",
    )?;
    require(
        FILES
            .iter()
            .zip(&manifest.files)
            .all(|(file, evidence)| evidence.path == file.path)
            && manifest
                .files
                .iter()
                .all(|evidence| valid_digest(&evidence.sha256)),
        "invalid file evidence",
    )?;
    check_asset_evidence(asset_files)?;

    let mut entry = listed_entry(&mut archive, &DEFINITION_V8, &manifest.files[0])?;
    let mut math = Vec::new();
    entry.read_to_end(&mut math)?;
    entry.finish(Some(&manifest.files[0].sha256))?;
    let snapshot = read_canonical_lines(
        math.strip_suffix(b"\n")
            .ok_or_else(|| invalid("missing definition terminator"))?,
    )
    .map_err(invalid)?;
    let max_record = if snapshot.composed().is_some() {
        MAX_RECORD_V8
    } else {
        MAX_RECORD
    };
    let event_capabilities = required_event_capabilities(&snapshot)?;
    require(
        if event_capabilities.is_empty() {
            manifest.version != FEATURE_VERSION && manifest.required_event_capabilities.is_none()
        } else {
            matches!(
                manifest.version,
                FEATURE_VERSION | PER_BUCKET_VERSION | VISUAL_KIT_VERSION
            ) && manifest.required_event_capabilities.as_deref()
                == Some(event_capabilities.as_slice())
        },
        "archive version or required event capabilities disagree with the definition",
    )?;
    require(
        manifest.wager == snapshot.wager_mode().map(|mode| mode.cost()),
        "definition and manifest disagree on wager",
    )?;
    require(
        snapshot.maximum_return_policy() == manifest.maximum_return.map(|evidence| evidence.policy),
        "definition and manifest disagree on maximum return policy",
    )?;
    require(
        snapshot.math_hash() == manifest.math_hash,
        "definition identity disagrees",
    )?;

    let mut entry = listed_entry(&mut archive, &FILES[1], &manifest.files[1])?;
    let targets: Targets = typed_entry(&mut entry)?;
    entry.finish(Some(&manifest.files[1].sha256))?;
    let pins = match targets.pattern_pins {
        Some(pins) if pins.is_empty() => return Err(invalid("pattern pins must be nonempty")),
        pins => pins.unwrap_or_default(),
    };
    let fits = match targets.diversity_fits {
        Some(fits) if fits.is_empty() => return Err(invalid("diversity fits must be nonempty")),
        fits => fits.unwrap_or_default(),
    };
    require(
        manifest.version
            == archive_version(
                supplements,
                &pins,
                &fits,
                manifest.maximum_return.is_some(),
                !event_capabilities.is_empty(),
                targets.settings.retention_policy,
            ),
        "archive version disagrees with optional files, conditional weights, maximum return policy or retention policy",
    )?;
    require(
        targets.allocation.exacts().len() <= 1024
            && targets
                .allocation
                .exacts()
                .windows(2)
                .all(|keys| keys[0].payout < keys[1].payout)
            && targets.allocation.ranges().len() <= 256
            && targets.allocation.ranges().iter().all(|range| {
                range.target().lower <= range.target().upper
                    && range.allocated_keys().len() <= 1024
                    && range
                        .allocated_keys()
                        .windows(2)
                        .all(|keys| keys[0] < keys[1])
            }),
        "invalid allocation bounds",
    )?;
    let run = Generation::from_allocation(&snapshot, targets.allocation, targets.settings)
        .map_err(engine)?
        .with_pattern_pins(pins)
        .with_diversity_fits(fits);
    require(
        run.plan_hash() == manifest.plan_hash && run.run_hash() == manifest.run_hash,
        "run identity disagrees",
    )?;
    require(
        manifest.distribution_hash == run.distribution_hash().map_err(engine)?,
        "distribution identity disagrees",
    )?;
    let checkpoint = serde_json::to_vec(&targets.checkpoint).map_err(invalid)?;
    let discovery = run.restore_with_pool(&checkpoint, pool).map_err(engine)?;
    let checkpoint = discovery.checkpoint().map_err(engine)?;
    let expected = run.build_pool(&discovery).map_err(engine)?;
    let full_budget = matches!(
        discovery.scanned_ranges(),
        [range] if *range == (0..targets.settings.seed_budget)
    );
    let saturated_prefix = matches!(manifest.version, PER_BUCKET_VERSION | VISUAL_KIT_VERSION)
        && targets.settings.retention_policy == RetentionPolicy::PerBucket
        && matches!(
            discovery.scanned_ranges(),
            [range] if range.start == 0 && range.end > 0 && range.end <= targets.settings.seed_budget
        )
        && expected.is_saturated();
    require(
        (full_budget || saturated_prefix)
            && serde_json::from_slice::<Value>(&checkpoint).map_err(invalid)? == targets.checkpoint,
        "incomplete or noncanonical checkpoint",
    )?;
    require(
        expected.maximum_return() == manifest.maximum_return,
        "maximum return statistics disagree with replayed discovery",
    )?;
    let seed_shortfalls = verify_minima(manifest.kind, &snapshot, &expected)?;
    require(
        seed_shortfalls == manifest.seed_shortfalls,
        "inaccurate seed shortfall disclosure",
    )?;

    let mut entry = listed_entry(&mut archive, &FILES[2], &manifest.files[2])?;
    let mut reader = BufReader::new(&mut entry);
    let mut buffer = Vec::new();
    let expected = expected_rows(&expected);
    let mut rows = Vec::with_capacity(expected.len());
    let mut payout_weights = BTreeMap::<Amount, Share>::new();
    for (row, _) in &expected {
        let delivered: RunPoolRound = required_record(&mut reader, &mut buffer, max_record)?;
        require(
            &delivered == row,
            "pool row differs from frozen allocation and seed",
        )?;
        let mass = payout_weights
            .entry(delivered.payout)
            .or_insert_with(|| share(0, 1));
        *mass = &*mass + &delivered.weight;
        rows.push(delivered);
    }
    end_records(&mut reader)?;
    entry.finish(Some(&manifest.files[2].sha256))?;

    let mut entry = listed_entry(&mut archive, &FILES[3], &manifest.files[3])?;
    let mut reader = BufReader::new(&mut entry);
    let mut round = None;
    let mut event_count = 0;
    let mut remaining = expected.as_slice();
    while !remaining.is_empty() {
        let mut chunk = Vec::new();
        let mut chunk_bytes = 0;
        let mut read_error = None;
        for (_, outcome) in remaining.iter().take(REPLAY_CHUNK_SIZE) {
            if !chunk.is_empty() && chunk_bytes + max_record > REPLAY_CHUNK_BYTES {
                break;
            }
            let mut record = Vec::new();
            if let Err(error) = read_record(&mut reader, &mut record, max_record) {
                read_error = Some(error);
                break;
            }
            chunk_bytes += record.len();
            chunk.push((*outcome, record));
        }
        remaining = &remaining[chunk.len()..];
        let verified = pool.par_map_ordered(&chunk, |(outcome, record)| {
            verify_events(&run, &event_capabilities, outcome, record, selected)
        });
        for result in verified {
            let (events, delivered) = result?;
            event_count += events;
            round = round.or(delivered);
        }
        // The unreadable row follows every row verified above.
        if let Some(error) = read_error {
            return Err(error);
        }
    }
    end_records(&mut reader)?;
    entry.finish(Some(&manifest.files[3].sha256))?;
    require(
        selected.is_none() || round.is_some(),
        "selected round is absent",
    )?;

    let mut odds = Odds {
        total_mass: share(0, 1),
        hit_rate: share(0, 1),
        rtp: share(0, 1),
        round_count: rows.len() as u32,
        event_count,
    };
    let wager = snapshot.wager();
    for (&payout, weight) in &payout_weights {
        odds.total_mass = &odds.total_mass + weight;
        if payout.0 != 0 {
            odds.hit_rate = &odds.hit_rate + weight;
            odds.rtp = &odds.rtp + &(weight * &Share::wager_ratio(payout, wager));
        }
    }
    require(
        odds == manifest.odds
            && odds.total_mass == share(1, 1)
            && &odds.hit_rate == run.allocation().hit_rate()
            && &odds.rtp == run.allocation().rtp(),
        "delivered odds differ from frozen targets or manifest",
    )?;
    if let Some(evidence) = math_report_file {
        check_supplement(
            &mut archive,
            &MATH_REPORT,
            evidence,
            math_report(&odds, &payout_weights)?,
        )?;
    }
    if let Some(evidence) = replay_evidence_file {
        check_supplement(
            &mut archive,
            &REPLAY_EVIDENCE,
            evidence,
            replay_evidence(&odds, &checkpoint, &manifest.files[3].sha256)?,
        )?;
    }
    let visual_kit = visual_kit_file
        .map(|evidence| read_visual_kit(&mut archive, evidence, asset_files, &snapshot))
        .transpose()?;
    archive::finish(archive)?;
    let pattern_pins = run.pattern_pins().clone();
    let diversity_fits = run.diversity_fits().clone();
    let settings = run.settings();
    let allocation = run.into_allocation();
    Ok(RunPackage {
        version: manifest.version,
        required_event_capabilities: event_capabilities,
        kind: manifest.kind,
        origin: manifest.origin,
        snapshot,
        allocation,
        settings,
        math_hash: manifest.math_hash,
        plan_hash: manifest.plan_hash,
        run_hash: manifest.run_hash,
        distribution_hash: manifest.distribution_hash,
        checkpoint,
        pattern_pins,
        diversity_fits,
        seed_shortfalls,
        supplements,
        maximum_return: manifest.maximum_return,
        payout_weights,
        total_mass: odds.total_mass,
        rtp: odds.rtp,
        hit_rate: odds.hit_rate,
        wager,
        event_count,
        pool: rows,
        round,
        visual_kit,
    })
}

/// Consume the next listed file when it is `file`, keeping optional files in order.
fn take_listed<'a>(rest: &mut &'a [FileEvidence], file: &File) -> Option<&'a FileEvidence> {
    let (first, tail) = rest.split_first()?;
    if first.path != file.path {
        return None;
    }
    *rest = tail;
    Some(first)
}

/// Bound the declared assets before reading any of them.
fn check_asset_evidence(assets: &[FileEvidence]) -> io::Result<()> {
    require(
        assets.len() <= MAX_GAME_ASSETS,
        "too many visual-kit assets",
    )?;
    require(
        assets.iter().all(|file| {
            file.path
                .strip_prefix("assets/")
                .and_then(|name| name.split_once('.'))
                .is_some_and(|(hash, extension)| {
                    hash == file.sha256 && matches!(extension, "png" | "webp" | "svg")
                })
        }),
        "visual-kit asset path disagrees with its digest",
    )?;
    require(
        assets.windows(2).all(|pair| pair[0].path < pair[1].path),
        "visual-kit assets must be unique and sorted",
    )?;
    let total = assets
        .iter()
        .try_fold(0_u64, |total, file| total.checked_add(file.bytes.0));
    require(
        total.is_some_and(|total| total <= MAX_GAME_ASSET_BYTES as u64),
        "visual-kit assets exceed their total size limit",
    )
}

fn check_kit_symbols(manifest: &VisualKitManifest, snapshot: &ResolvedSnapshot) -> io::Result<()> {
    let known = snapshot_symbol_ids(snapshot);
    match manifest
        .symbols
        .iter()
        .find(|symbol| !known.contains(&symbol.id))
    {
        Some(symbol) => Err(invalid(format!(
            "visual-kit symbol {} is absent from every mode of the definition",
            symbol.id
        ))),
        None => Ok(()),
    }
}

/// Read `visual-kit.json` and every declared asset. Presentation never enters the
/// math identity, so this checks the kit against itself and the symbol IDs only.
fn read_visual_kit(
    archive: &mut impl Read,
    evidence: &FileEvidence,
    asset_files: &[FileEvidence],
    snapshot: &ResolvedSnapshot,
) -> io::Result<VerifiedVisualKit> {
    let mut entry = listed_entry(archive, &VISUAL_KIT_MANIFEST, evidence)?;
    let mut bytes = Vec::new();
    entry.read_to_end(&mut bytes)?;
    entry.finish(Some(&evidence.sha256))?;
    let manifest = VisualKitManifest::from_canonical_json(&bytes).map_err(invalid)?;
    check_kit_symbols(&manifest, snapshot)?;
    let references: BTreeMap<&str, &VisualKitAssetRef> = manifest
        .asset_refs()
        .map(|asset| (asset.path.as_str(), asset))
        .collect();
    let listed: BTreeSet<&str> = asset_files.iter().map(|file| file.path.as_str()).collect();
    require(
        references.keys().copied().eq(listed),
        "visual-kit manifest and archive list different assets",
    )?;
    let mut assets = BTreeMap::new();
    for (reference, file) in references.values().zip(asset_files) {
        let mut entry = listed_entry_path(archive, &file.path, MAX_ASSET_BYTES as u64, file)?;
        let mut bytes = Vec::new();
        entry.read_to_end(&mut bytes)?;
        entry.finish(Some(&file.sha256))?;
        let asset = validate_asset(reference.mime_type, &bytes).map_err(invalid)?;
        require(
            asset.bytes == bytes,
            format!("{} is not canonical", file.path),
        )?;
        assets.insert(asset.asset_id.clone(), asset);
    }
    // Compares MIME types and dimensions with the manifest, for every reference.
    VisualKitBundle::new(manifest, assets).map_err(invalid)
}

fn check_supplement(
    archive: &mut impl Read,
    file: &File,
    evidence: &FileEvidence,
    expected: Vec<u8>,
) -> io::Result<()> {
    let mut entry = listed_entry(archive, file, evidence)?;
    require(
        entry.size == expected.len() as u64,
        "optional file size disagrees",
    )?;
    let mut bytes = Vec::with_capacity(expected.len());
    entry.read_to_end(&mut bytes)?;
    require(
        bytes == expected,
        "optional file disagrees with verified data",
    )?;
    entry.finish(Some(&evidence.sha256))
}

/// Replay one delivered ledger. Only the selected round keeps its parsed
/// value, so a chunk never holds every expanded ledger at once.
fn verify_events(
    run: &Generation<'_>,
    capabilities: &[EventCapability],
    outcome: &Outcome,
    record: &[u8],
    selected: Option<u32>,
) -> io::Result<(u32, Option<Value>)> {
    let delivered: Value = parse_record(record)?;
    let delivered = (selected == Some(outcome.ordinal)).then_some(delivered);
    let replay = run.replay(outcome).map_err(engine)?;
    capabilities::check_events(capabilities, replay.events())?;
    require(
        encode(&replay)? == record,
        "delivered events differ from deterministic replay",
    )?;
    Ok((replay.events().len() as u32, delivered))
}

fn expected_rows(pool: &Pool) -> Vec<(RunPoolRound, &Outcome)> {
    pool.buckets()
        .iter()
        .flat_map(|bucket| {
            bucket.outcome_weights().map(|(outcome, weight)| {
                (
                    RunPoolRound {
                        ordinal: outcome.ordinal,
                        seed: outcome.seed,
                        payout: outcome.payout,
                        raw_award: outcome.raw_award,
                        weight,
                    },
                    outcome,
                )
            })
        })
        .collect()
}

fn verify_minima(
    kind: Kind,
    snapshot: &ResolvedSnapshot,
    pool: &Pool,
) -> io::Result<Vec<SeedShortfall>> {
    require(
        pool.missing_probability().is_zero(),
        "uncovered positive payout",
    )?;
    if kind == Kind::Verified
        && snapshot.has_until_no_win()
        && (pool.unclassified_attempts() > 0 || pool.unscanned_probe_failures() > 0)
    {
        return Err(invalid(
            "untilNoWin run has unclassified attempts and cannot be exported as Verified",
        ));
    }
    pool.shortfalls()
        .iter()
        .map(|gap| {
            require(
                gap.actual.grids >= gap.required.grids
                    && gap.actual.patterns >= gap.required.patterns
                    && gap.actual.experiences >= gap.required.experiences,
                "mandatory outcome diversity shortfall",
            )?;
            require(
                kind == Kind::Development
                    && gap.actual.distinct_seeds < gap.required.distinct_seeds,
                "mandatory distinct seed shortfall",
            )?;
            Ok(SeedShortfall {
                scope: gap.scope,
                lower: gap.lower,
                upper: gap.upper,
                required: Amount(gap.required.distinct_seeds),
                actual: Amount(gap.actual.distinct_seeds),
            })
        })
        .collect()
}

fn encode(value: &impl Serialize) -> io::Result<Vec<u8>> {
    let mut value = serde_json::to_value(value).map_err(invalid)?;
    value.sort_all_objects();
    let mut bytes = serde_json::to_vec(&value).map_err(invalid)?;
    bytes.push(b'\n');
    Ok(bytes)
}

fn append_record(
    output: &mut Vec<u8>,
    value: &impl Serialize,
    limit: u64,
    max_record: usize,
) -> io::Result<()> {
    let bytes = encode(value)?;
    if bytes.len() > max_record {
        return Err(invalid(format!(
            "round record exceeds the {max_record}-byte archive record limit ({} bytes including newline)",
            bytes.len()
        )));
    }
    check_size(output.len() + bytes.len(), limit as usize)?;
    output.extend(bytes);
    Ok(())
}

fn typed_entry<T: Record + Serialize>(entry: &mut archive::Entry<'_>) -> io::Result<T> {
    let mut bytes = Vec::new();
    entry.read_to_end(&mut bytes)?;
    let value = canonical_json(&bytes)?;
    require(encode(&value)? == bytes, "noncanonical typed record")?;
    Ok(value)
}

fn required_record<T: Record + Serialize>(
    reader: &mut impl BufRead,
    buffer: &mut Vec<u8>,
    max_record: usize,
) -> io::Result<T> {
    read_record(reader, buffer, max_record)?;
    parse_record(buffer)
}

/// Read one bounded line without interpreting it.
fn read_record(
    reader: &mut impl BufRead,
    buffer: &mut Vec<u8>,
    max_record: usize,
) -> io::Result<()> {
    buffer.clear();
    let length = reader
        .take(max_record as u64 + 1)
        .read_until(b'\n', buffer)?;
    require(length != 0, "missing archive record")?;
    require(length <= max_record, "NDJSON record exceeds bounds")
}

fn parse_record<T: Record + Serialize>(bytes: &[u8]) -> io::Result<T> {
    let record = canonical_json(bytes)?;
    require(encode(&record)? == bytes, "noncanonical typed record")?;
    Ok(record)
}

fn end_records(reader: &mut impl BufRead) -> io::Result<()> {
    require(reader.fill_buf()?.is_empty(), "extra archive records")
}

fn share(numerator: u64, denominator: u64) -> Share {
    Share::new(numerator, denominator).expect("nonzero denominator")
}

fn valid_digest(digest: &str) -> bool {
    digest.len() == 64
        && digest
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn engine(error: emotiona_contract::generation::Error) -> io::Error {
    invalid(format!("invalid generation evidence: {error:?}"))
}
