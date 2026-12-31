use std::{collections::BTreeMap, sync::Arc};

use emotiona_contract::{
    Amount,
    compute::ComputePool,
    feasibility::{DiversityMinima, FrozenAllocation, PayoutStatus, PlanInput, Share},
    generation::{
        Comparison, Discovery, DiversityFits, DiversityShortfall, Error as EngineError,
        FitPreferences, Generation, KeptSeed, MAX_LATEST_KEPT, MAX_RETAINED_SEEDS, MAX_SEED_BUDGET,
        Outcome, PatternPins, Pool, RetentionPolicy, SeedDecision, Settings,
    },
    maximum_return::MaximumReturnStats,
    resolution::{ResolvedSnapshot, read_canonical_lines, resolve_lines},
    round::{GeneratedRound, ROUND_VERSION, RoundError},
};

pub(super) fn analysis_input(
    bytes: &[u8],
    snapshot_hash: &str,
) -> Result<(ResolvedSnapshot, Amount, u64)> {
    let (input, snapshot) = Input::reopen(bytes, snapshot_hash)?;
    Ok((
        snapshot,
        input.plan.cap,
        input.initial_settings.enumeration_limit,
    ))
}
use emotiona_export::visual_kit::VisualKitBundle;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json, value::RawValue};

use super::{
    Error, Result,
    input::{BATCH, MAX_INPUT, MAX_SEEDS, Prepared, digest, valid_id},
    store::Evidence,
    worker::Progress,
};

pub(super) const DRIVER: &str = "lines-generation-v1";
pub(super) const GENERATION_BATCH: u32 = 4096;
const RECENT_SEED_LIMIT: usize = 48;
const MAX_ENUMERATION: u64 = 10_000;
const MAX_PROBE: u32 = 64;

fn budget_limits(policy: RetentionPolicy) -> (u32, u32) {
    match policy {
        RetentionPolicy::GlobalLimit => (MAX_SEEDS, MAX_SEEDS),
        RetentionPolicy::PerBucket => (MAX_SEED_BUDGET, MAX_RETAINED_SEEDS),
    }
}

fn incomplete_failure(discovery: &Discovery) -> &'static str {
    if discovery.is_saturated() {
        "retained_outcomes"
    } else {
        "seed_budget"
    }
}

fn batch_size(policy: RetentionPolicy) -> u32 {
    match policy {
        RetentionPolicy::GlobalLimit => BATCH,
        RetentionPolicy::PerBucket => GENERATION_BATCH,
    }
}

fn is_zero(count: &u32) -> bool {
    *count == 0
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Revision {
    pub(super) game_id: String,
    pub(super) revision_id: String,
    pub(super) math_hash: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum SweepParameterKind {
    PaytableAward,
    WinRuleAward,
    CellWeight,
    ReelStopCount,
    FreeSpins,
    HoldSpin,
    GridEffects,
}

fn is_lower_hex_64(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn is_sweep_parameter_key(value: &str) -> bool {
    (1..=128).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b':' | b'/' | b'-'))
}

fn is_sweep_mode_id(value: &str) -> bool {
    (1..=64).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
}

fn is_sweep_label(value: &str, max_chars: usize, max_bytes: usize) -> bool {
    !value.is_empty()
        && value.trim() == value
        && value.len() <= max_bytes
        && value.chars().count() <= max_chars
        && !value.chars().any(char::is_control)
}

/// Descriptive provenance for independently admitted parameter-sweep generation jobs.
/// It does not authorize access to the source draft or any other job.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Sweep {
    study_id: String,
    source_math_hash: String,
    parameter_kind: SweepParameterKind,
    parameter_key: String,
    parameter_label: String,
    mode_id: String,
    point: u8,
    point_count: u8,
    center_point: u8,
    value_label: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    payout_only: bool,
}

impl Sweep {
    fn validate(&self, snapshot: &ResolvedSnapshot) -> Result<()> {
        if !valid_id(&self.study_id)
            || !is_lower_hex_64(&self.source_math_hash)
            || !is_sweep_parameter_key(&self.parameter_key)
            || !is_sweep_label(&self.parameter_label, 160, 512)
            || !is_sweep_mode_id(&self.mode_id)
            || !(2..=10).contains(&self.point_count)
            || self.point >= self.point_count
            || self.center_point >= self.point_count
            || !is_sweep_label(&self.value_label, 64, 192)
            || (self.point == self.center_point && self.source_math_hash != snapshot.math_hash())
        {
            return Err(Error::Invalid);
        }
        Ok(())
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Input {
    driver: String,
    snapshot: Box<RawValue>,
    snapshot_hash: String,
    target_hash: Option<String>,
    revision: Option<Revision>,
    plan: PlanInput,
    plan_hash: String,
    run_hash: String,
    initial_settings: Settings,
    seed_budget: u32,
    max_retained: u32,
    source_job: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    weight_pins: Option<PatternPins>,
    #[serde(default, skip_serializing_if = "DiversityFits::is_empty")]
    diversity_fits: DiversityFits,
}

pub(super) struct PreparedRun {
    pub(super) job: Prepared,
    pub(super) checkpoint: Vec<u8>,
    pub(super) cursor: u32,
    pub(super) execution_key: String,
    pub(super) revision: Option<Revision>,
    pub(super) finished: Option<Progress>,
    pub(super) sweep: Option<Sweep>,
    pub(super) initial_progress: Option<Vec<u8>>,
}

#[derive(Clone)]
pub(super) struct VerifiedProgress {
    input: Arc<Input>,
    snapshot: Arc<ResolvedSnapshot>,
    allocation: FrozenAllocation,
    discovery: Discovery,
    scan_seeds: u32,
    scan_micros: u64,
}

impl VerifiedProgress {
    pub(super) fn restore_with_pool(
        bytes: &[u8],
        snapshot_hash: &str,
        cursor: u32,
        checkpoint: &[u8],
        pool: &ComputePool,
    ) -> Result<Self> {
        let (input, snapshot) = Input::reopen(bytes, snapshot_hash)?;
        let run = input.run(&snapshot)?;
        let discovery = restore(&run, cursor, checkpoint, pool)?;
        let allocation = run.into_allocation();
        Ok(Self {
            input: Arc::new(input),
            snapshot: Arc::new(snapshot),
            allocation,
            discovery,
            scan_seeds: 0,
            scan_micros: 0,
        })
    }

    pub(super) fn rounds_per_second(&self) -> Option<u64> {
        if self.scan_seeds == 0 || self.scan_micros == 0 {
            return None;
        }
        Some(
            u64::try_from((u128::from(self.scan_seeds) * 1_000_000) / u128::from(self.scan_micros))
                .unwrap_or(u64::MAX),
        )
    }

    pub(super) fn progress(&self) -> Result<Vec<u8>> {
        let run = self.frozen_run()?;
        self.input.progress_bytes(&run, &self.discovery)
    }

    pub(super) fn result_report(&self) -> Result<Vec<u8>> {
        let run = self.frozen_run()?;
        Ok(serde_json::to_vec(
            &self.input.report(&run, &self.discovery)?,
        )?)
    }

    pub(super) fn trace(&self, ordinal: u32) -> Result<Vec<u8>> {
        let run = self.frozen_run()?;
        let outcome = self
            .discovery
            .outcomes()
            .find(|outcome| outcome.ordinal == ordinal)
            .ok_or(Error::Missing)?;
        encode_trace(run.replay_bounded(outcome, crate::MAX_RESPONSE_BYTES))
    }

    /// The latest kept seeds of a finished run, beside its result document.
    pub(super) fn kept_seeds(&self, result_digest: &str) -> Result<Vec<u8>> {
        encode_kept_seeds(result_digest, self.discovery.latest_kept())
    }

    pub(super) fn package_readiness(&self, compute_pool: &ComputePool) -> Result<Value> {
        let run = self.frozen_run()?;
        let pool = run
            .build_pool(&self.discovery)
            .map_err(|_| Error::Corrupt)?;
        let evaluator = self.snapshot.snapshot().evaluator_version;
        let check = |kind| emotiona_export::check_run_eligibility(kind, &self.snapshot, &pool);
        let verified = check(emotiona_export::Kind::Verified);
        let development = check(emotiona_export::Kind::Development);
        let oversized = emotiona_export::find_oversized_retained_rounds(
            &run,
            &self.snapshot,
            &pool,
            compute_pool,
        )
        .map_err(|_| Error::Corrupt)?;
        let oversized_block = (!oversized.is_empty()).then(|| {
            let first = &oversized[0];
            format!(
                "Retained round {} exceeds the {}-byte archive record bound ({} bytes including newline).",
                first.ordinal, first.limit, first.bytes
            )
        });
        let message = |result: &std::io::Result<_>| result.as_ref().err().map(ToString::to_string);
        let verified_block = message(&verified).or_else(|| oversized_block.clone());
        let development_block = message(&development).or_else(|| oversized_block.clone());
        let development_gaps = if oversized_block.is_some() {
            None
        } else {
            development.ok()
        };
        let checkpoint = self.discovery.checkpoint().map_err(|_| Error::Corrupt)?;
        let sample_pool: Vec<_> = pool.buckets().iter().flat_map(|bucket| bucket.outcome_weights())
        .take(5).map(|(round, weight)| {
              let mut row = json!({
                  "ordinal": round.ordinal, "seed": round.seed, "payout": round.payout, "weight": weight,
              });
              if let Some(raw) = round.raw_award {
                  row["rawAward"] = json!(raw);
              }
              row
          }).collect();
        let payout_weights: Vec<_> = pool
            .buckets()
            .iter()
            .filter(|bucket| !bucket.outcomes.is_empty())
            .map(|bucket| (bucket.payout, &bucket.probability))
            .collect();
        let mut targets = json!({
            "allocation": run.allocation(), "settings": run.settings(),
            "checkpoint": serde_json::from_slice::<Value>(&checkpoint)?,
        });
        if !run.pattern_pins().is_empty() {
            targets["patternPins"] = json!(run.pattern_pins());
        }
        if !run.diversity_fits().is_empty() {
            targets["diversityFits"] = json!(run.diversity_fits());
        }
        let mut proof = json!({
            "verifiedBlock": verified_block,
            "developmentBlock": development_block,
            "developmentGaps": development_gaps,
            "revision": self.input.revision,
            "mathHash": self.snapshot.math_hash(),
            "planHash": run.plan_hash(),
            "runHash": run.run_hash(),
            "distributionHash": run.distribution_hash().map_err(|_| Error::Corrupt)?,
            "evaluatorVersion": evaluator,
            "requiredEventCapabilities": emotiona_export::required_event_capabilities(&self.snapshot).ok(),
            "streamVersion": self.snapshot.stream_version(),
            "roundCount": self.discovery.outcomes().len(),
            "maximum": self.discovery.outcomes().map(|outcome| outcome.payout).max(),
            "cap": self.input.plan.cap,
            "coverageComplete": pool.missing_probability().is_zero(),
            "missingProbability": pool.missing_probability(),
            "missingPayouts": pool.buckets().iter().filter(|bucket|
                bucket.outcomes.is_empty() && !bucket.probability.is_zero()
            ).map(|bucket| bucket.payout).collect::<Vec<_>>(),
            "assignedRtp": pool.assigned_rtp(),
            "assignedHitRate": pool.assigned_hit_rate(),
            "plannedRtp": run.allocation().rtp(),
            "plannedHitRate": run.allocation().hit_rate(),
            "shortfalls": pool.shortfalls(),
            "definition": self.input.snapshot,
            "targets": targets,
            "samplePool": sample_pool,
            "rounds": self.discovery.outcomes().map(|round| (round.ordinal, round.payout)).collect::<Vec<_>>(),
            "payoutWeights": payout_weights,
            "checkpointSha256": digest(&checkpoint),
        });
        if !oversized.is_empty() {
            proof["oversizedRounds"] = json!(oversized);
        }
        Ok(proof)
    }

    /// Every symbol the frozen math draws, in any mode.
    pub(super) fn symbol_ids(&self) -> std::collections::BTreeSet<String> {
        emotiona_export::visual_kit::snapshot_symbol_ids(&self.snapshot)
    }

    pub(super) fn revision_id(&self) -> Option<&str> {
        self.input
            .revision
            .as_ref()
            .map(|revision| revision.revision_id.as_str())
    }

    pub(super) fn stage_package(
        &self,
        kind: emotiona_export::Kind,
        mut origin: emotiona_export::Origin,
        supplements: emotiona_export::Supplements,
        visual_kit: Option<&VisualKitBundle>,
        max_bytes: usize,
    ) -> Result<(emotiona_export::Origin, Vec<u8>)> {
        origin.revision_id = self.revision_id().map(str::to_owned);
        let run = self.frozen_run()?;
        let bytes = emotiona_export::encode_run_package_with_visual_kit(
            kind,
            origin.clone(),
            &run,
            &self.snapshot,
            &self.discovery,
            supplements,
            visual_kit,
            max_bytes,
        )
        .map_err(|error| {
            if error.kind() == std::io::ErrorKind::FileTooLarge {
                Error::ExportSize
            } else {
                Error::ExportBlocked(error.to_string())
            }
        })?;
        Ok((origin, bytes))
    }

    pub(super) fn check_package(
        &self,
        bytes: &[u8],
        kind: emotiona_export::Kind,
        origin: &emotiona_export::Origin,
        supplements: emotiona_export::Supplements,
        visual_kit: Option<&VisualKitBundle>,
        pool: &ComputePool,
    ) -> Result<()> {
        let package = emotiona_export::read_run_package_with_pool(bytes, None, pool)
            .map_err(|error| Error::ExportBlocked(error.to_string()))?;
        let run = self.frozen_run()?;
        if package.kind != kind
            || package.supplements != supplements
            || package.visual_kit.as_ref() != visual_kit
            || &package.origin != origin
            || package.math_hash != self.snapshot.math_hash()
            || package.wager != self.snapshot.wager()
            || package.plan_hash != run.plan_hash()
            || package.run_hash != run.run_hash()
            || package.distribution_hash != run.distribution_hash().map_err(|_| Error::Corrupt)?
            || &package.pattern_pins != run.pattern_pins()
            || &package.diversity_fits != run.diversity_fits()
            || package.checkpoint != self.discovery.checkpoint().map_err(|_| Error::Corrupt)?
        {
            return Err(Error::ExportBlocked(
                "Package differs from the authorized frozen run.".into(),
            ));
        }
        Ok(())
    }

    pub(super) fn frozen_run(&self) -> Result<Generation<'_>> {
        Generation::from_allocation(
            &self.snapshot,
            self.allocation.clone(),
            self.input.settings(),
        )
        .map(|run| self.input.refinements(run))
        .map_err(|_| Error::Corrupt)
    }

    pub(super) fn discovery(&self) -> &Discovery {
        &self.discovery
    }

    pub(super) fn par_sheet(
        &self,
        run_id: &str,
        input_digest: &str,
        result_digest: &str,
        title: Option<&str>,
        options: emotiona_export::par_sheet::ParSheetOptions,
    ) -> Result<emotiona_export::par_sheet::ParSheet> {
        let run = self.frozen_run()?;
        let provenance = emotiona_export::par_sheet::ParSheetProvenance {
            run_id: Some(run_id.to_owned()),
            revision_id: self.revision_id().map(str::to_owned),
            input_digest: Some(input_digest.to_owned()),
            result_digest: Some(result_digest.to_owned()),
        };
        emotiona_export::par_sheet::ParSheet::from_run(
            &self.snapshot,
            &run,
            &self.discovery,
            title,
            Some(provenance),
            options,
        )
        .map_err(|error| Error::ExportBlocked(error.to_string()))
    }
}

pub(super) enum Action {
    Extend {
        seed_budget: u32,
        max_retained: Option<u32>,
    },
    Retry,
    Reclassify {
        plan: PlanInput,
        math_hash: String,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgressBucket<'a> {
    payout: Amount,
    probability: &'a Share,
    conditional_share: Option<&'a Share>,
    missing_status: Option<PayoutStatus>,
    diversity: DiversityMinima,
    #[serde(skip_serializing_if = "Option::is_none")]
    retention_cap: Option<u32>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    saturated: bool,
    /// At most [`MAX_LATEST_KEPT`] seeds, newest first.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    latest_kept: Vec<KeptSeed>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgressPool<'a> {
    run_hash: &'a str,
    plan_hash: &'a str,
    searched: u32,
    #[serde(skip_serializing_if = "is_zero")]
    unclassified_attempts: u32,
    seed_budget: u32,
    buckets: Vec<ProgressBucket<'a>>,
    missing_probability: &'a Share,
    assigned_hit_rate: &'a Share,
    assigned_rtp: &'a Share,
    shortfalls: &'a [DiversityShortfall],
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    saturated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    maximum_return: Option<MaximumReturnStats>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    recent_seeds: Vec<SeedDecision>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ResultPool {
    #[serde(flatten)]
    pool: Pool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    recent_seeds: Vec<SeedDecision>,
}

impl ResultPool {
    fn is_complete(&self) -> bool {
        self.pool.is_complete()
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgressReport<'a> {
    version: u8,
    driver: &'static str,
    snapshot_hash: &'a str,
    target_hash: Option<&'a str>,
    source_job: Option<&'a str>,
    revision: Option<&'a Revision>,
    settings: Settings,
    allocation: &'a FrozenAllocation,
    pool: ProgressPool<'a>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Report<'a> {
    version: u8,
    driver: &'static str,
    snapshot_hash: &'a str,
    target_hash: Option<&'a str>,
    source_job: Option<&'a str>,
    revision: Option<&'a Revision>,
    settings: Settings,
    allocation: &'a FrozenAllocation,
    pool: ResultPool,
    #[serde(skip_serializing_if = "Option::is_none")]
    weight_pins: Option<&'a PatternPins>,
    #[serde(skip_serializing_if = "DiversityFits::is_empty")]
    diversity_fits: &'a DiversityFits,
}

pub(super) fn prepare(
    draft: Option<&RawValue>,
    revision: Option<(Revision, String, Option<String>)>,
    plan: PlanInput,
    settings: Settings,
    sweep: Option<Sweep>,
) -> Result<PreparedRun> {
    let (snapshot, revision, target_hash) = match (draft, revision) {
        (Some(draft), None) => {
            let snapshot = resolve_lines(draft.get()).map_err(|_| Error::Invalid)?;
            let target_hash = snapshot.target_hash().map(str::to_owned);
            (snapshot, None, target_hash)
        }
        (None, Some((revision, math, target_hash))) => {
            let snapshot = read_canonical_lines(math.as_bytes()).map_err(|_| Error::Corrupt)?;
            if snapshot.math_hash() != revision.math_hash {
                return Err(Error::Conflict);
            }
            (snapshot, Some(revision), target_hash)
        }
        _ => return Err(Error::Invalid),
    };
    if let Some(sweep) = &sweep {
        if revision.is_some() {
            return Err(Error::Invalid);
        }
        sweep.validate(&snapshot)?;
    }
    let run = freeze(&snapshot, &plan, settings)?;
    let discovery = run.start();
    let input = Input {
        driver: DRIVER.into(),
        snapshot: serde_json::from_slice(snapshot.canonical_math())?,
        snapshot_hash: snapshot.math_hash().to_owned(),
        target_hash,
        revision,
        plan,
        plan_hash: run.plan_hash().to_owned(),
        run_hash: run.run_hash().to_owned(),
        initial_settings: settings,
        seed_budget: settings.seed_budget,
        max_retained: settings.max_retained,
        source_job: None,
        weight_pins: None,
        diversity_fits: DiversityFits::new(),
    };
    let mut prepared = input.prepared(&snapshot, &run, &discovery)?;
    prepared.sweep = sweep;
    Ok(prepared)
}

fn freeze<'a>(
    snapshot: &'a ResolvedSnapshot,
    plan: &PlanInput,
    settings: Settings,
) -> Result<Generation<'a>> {
    let (max_seeds, max_retained) = budget_limits(settings.retention_policy);
    if settings.seed_budget > max_seeds
        || settings.evidence_seeds > MAX_PROBE
        || settings.enumeration_limit > MAX_ENUMERATION
        || settings.max_retained == 0
        || settings.max_retained > max_retained
    {
        return Err(Error::Invalid);
    }
    Generation::prepare(snapshot, plan, settings).map_err(|error| match error {
        EngineError::Feasibility(blockers) => Error::Infeasible(blockers),
        _ => Error::Invalid,
    })
}

impl Input {
    fn refinements<'a>(&self, run: Generation<'a>) -> Generation<'a> {
        run.with_pattern_pins(self.weight_pins.clone().unwrap_or_default())
            .with_diversity_fits(self.diversity_fits.clone())
    }

    fn settings(&self) -> Settings {
        Settings {
            seed_budget: self.seed_budget,
            max_retained: self.max_retained,
            ..self.initial_settings
        }
    }

    pub(super) fn reopen(bytes: &[u8], snapshot_hash: &str) -> Result<(Self, ResolvedSnapshot)> {
        if bytes.len() > MAX_INPUT {
            return Err(Error::Corrupt);
        }
        let input: Self = serde_json::from_slice(bytes).map_err(|_| Error::Corrupt)?;
        if input.driver != DRIVER
            || input.snapshot_hash != snapshot_hash
            || serde_json::to_vec(&input)? != bytes
        {
            return Err(Error::Corrupt);
        }
        let snapshot =
            read_canonical_lines(input.snapshot.get().as_bytes()).map_err(|_| Error::Corrupt)?;
        if snapshot.math_hash() != snapshot_hash {
            return Err(Error::Corrupt);
        }
        Ok((input, snapshot))
    }

    fn run<'a>(&self, snapshot: &'a ResolvedSnapshot) -> Result<Generation<'a>> {
        let (max_seeds, max_retained) = budget_limits(self.initial_settings.retention_policy);
        if self.seed_budget > max_seeds || self.max_retained > max_retained {
            return Err(Error::Corrupt);
        }
        let run = freeze(snapshot, &self.plan, self.initial_settings)
            .and_then(|run| {
                run.with_budget(self.seed_budget, self.max_retained)
                    .map_err(|_| Error::Corrupt)
            })
            .map_err(|_| Error::Corrupt)?;
        if run.plan_hash() != self.plan_hash || run.run_hash() != self.run_hash {
            return Err(Error::Corrupt);
        }
        Ok(run)
    }

    fn prepared(
        mut self,
        snapshot: &ResolvedSnapshot,
        run: &Generation<'_>,
        discovery: &Discovery,
    ) -> Result<PreparedRun> {
        let settings = run.settings();
        let bytes = serde_json::to_vec(&self)?;
        if bytes.len() > MAX_INPUT {
            return Err(Error::Limit("input_bytes"));
        }
        // Reserve the frozen input, compact cursor and ordinal checkpoint,
        // pool outcomes and replay fingerprints, and allocation/row overhead.
        // Full ledgers are replayed on demand and do not consume disk.
        let cursor = discovery.searched();
        let checkpoint = discovery.checkpoint().map_err(|_| Error::Corrupt)?;
        let (finished, reservation, initial_progress) =
            if self.weight_pins.is_some() || !self.diversity_fits.is_empty() {
                let report = self.report(run, discovery)?;
                let failure = (!report.pool.is_complete()).then(|| incomplete_failure(discovery));
                let result = serde_json::to_vec(&report)?;
                let reservation = bytes.len() + result.len() + checkpoint.len() + 32 * 1024;
                (
                    Some(Progress {
                        cursor,
                        ids: checkpoint.clone(),
                        result: Some(result),
                        failure,
                    }),
                    reservation,
                    None,
                )
            } else {
                let empty = serde_json::to_vec(&self.report(run, &run.start())?)?;
                let reservation =
                    bytes.len() + empty.len() + settings.max_retained as usize * 640 + 64 * 1024;
                let finished = if cursor == settings.seed_budget || discovery.is_saturated() {
                    Some(self.progress(run, discovery, None)?)
                } else {
                    None
                };
                let initial_progress = Some(self.progress_bytes(run, discovery)?);
                (finished, reservation, initial_progress)
            };
        let execution_key = digest(&serde_json::to_vec(&(
            ROUND_VERSION,
            snapshot.snapshot().evaluator_version,
            snapshot.stream_version(),
            snapshot.math_hash(),
            self.plan.cap,
        ))?);
        Ok(PreparedRun {
            job: Prepared {
                driver: DRIVER,
                snapshot_hash: self.snapshot_hash,
                seed_count: settings.seed_budget,
                bytes,
                reservation,
                ephemeral: false,
            },
            checkpoint,
            cursor,
            execution_key,
            revision: self.revision.take(),
            finished,
            sweep: None,
            initial_progress,
        })
    }

    fn progress_bytes(&self, run: &Generation<'_>, discovery: &Discovery) -> Result<Vec<u8>> {
        if self.initial_settings.retention_policy == RetentionPolicy::PerBucket {
            let pool = run.build_pool(discovery).map_err(weight_error)?;
            let recent_seeds = run
                .recent_seed_decisions(discovery, RECENT_SEED_LIMIT)
                .map_err(|_| Error::Corrupt)?;
            return Ok(serde_json::to_vec(&self.progress_report(
                run,
                discovery,
                &pool,
                recent_seeds,
            ))?);
        }
        Ok(serde_json::to_vec(&self.report(run, discovery)?)?)
    }

    fn report<'a>(&'a self, run: &'a Generation<'_>, discovery: &Discovery) -> Result<Report<'a>> {
        let pool = run.build_pool(discovery).map_err(weight_error)?;
        let recent_seeds = run
            .recent_seed_decisions(discovery, RECENT_SEED_LIMIT)
            .map_err(|_| Error::Corrupt)?;
        Ok(Report {
            version: 1,
            driver: DRIVER,
            snapshot_hash: &self.snapshot_hash,
            target_hash: self.target_hash.as_deref(),
            source_job: self.source_job.as_deref(),
            revision: self.revision.as_ref(),
            settings: run.settings(),
            allocation: run.allocation(),
            pool: ResultPool { pool, recent_seeds },
            weight_pins: self.weight_pins.as_ref(),
            diversity_fits: &self.diversity_fits,
        })
    }

    fn progress_report<'a>(
        &'a self,
        run: &'a Generation<'_>,
        discovery: &Discovery,
        pool: &'a Pool,
        recent_seeds: Vec<SeedDecision>,
    ) -> ProgressReport<'a> {
        let mut latest_kept = discovery.latest_kept();
        let buckets = pool
            .buckets()
            .iter()
            .map(|bucket| ProgressBucket {
                payout: bucket.payout,
                probability: &bucket.probability,
                conditional_share: bucket.conditional_share.as_ref(),
                missing_status: bucket.missing_status,
                diversity: bucket.diversity,
                retention_cap: bucket.retention_cap,
                saturated: bucket.saturated,
                latest_kept: latest_kept.remove(&bucket.payout).unwrap_or_default(),
            })
            .collect();
        ProgressReport {
            version: 1,
            driver: DRIVER,
            snapshot_hash: &self.snapshot_hash,
            target_hash: self.target_hash.as_deref(),
            source_job: self.source_job.as_deref(),
            revision: self.revision.as_ref(),
            settings: run.settings(),
            allocation: run.allocation(),
            pool: ProgressPool {
                run_hash: run.run_hash(),
                plan_hash: run.plan_hash(),
                searched: discovery.searched(),
                unclassified_attempts: pool.unclassified_attempts(),
                seed_budget: run.settings().seed_budget,
                buckets,
                missing_probability: pool.missing_probability(),
                assigned_hit_rate: pool.assigned_hit_rate(),
                assigned_rtp: pool.assigned_rtp(),
                shortfalls: pool.shortfalls(),
                saturated: pool.is_saturated(),
                maximum_return: pool.maximum_return(),
                recent_seeds,
            },
        }
    }

    fn progress(
        &self,
        run: &Generation<'_>,
        discovery: &Discovery,
        mut failure: Option<&'static str>,
    ) -> Result<Progress> {
        let cursor = discovery.searched();
        let done = cursor == self.seed_budget || discovery.is_saturated();
        let result = if failure.is_some() || done {
            let report = self.report(run, discovery)?;
            if failure.is_none() && !report.pool.is_complete() {
                failure = Some(incomplete_failure(discovery));
            }
            Some(serde_json::to_vec(&report)?)
        } else {
            None
        };
        Ok(Progress {
            cursor,
            ids: discovery.checkpoint().map_err(|_| Error::Corrupt)?,
            result,
            failure,
        })
    }
}

fn encode_trace(replayed: std::result::Result<GeneratedRound, EngineError>) -> Result<Vec<u8>> {
    let trace = replayed.map_err(|error| match error {
        EngineError::Replay(RoundError::LedgerLimit) => Error::ResponseTooLarge,
        _ => Error::Corrupt,
    })?;
    crate::encode_round(&trace).map_err(|error| {
        if error.is_io() {
            Error::ResponseTooLarge
        } else {
            Error::Corrupt
        }
    })
}

/// Replay one kept seed from a digest-checked checkpoint. Only that round is
/// played, so the cost does not grow with the seeds already searched.
pub(super) fn trace_checkpoint(evidence: &Evidence, ordinal: u32) -> Result<Vec<u8>> {
    let (input, snapshot) = Input::reopen(&evidence.input, &evidence.job.snapshot_hash)?;
    let replayed = input
        .run(&snapshot)?
        .replay_checkpointed(&evidence.checkpoint, ordinal, crate::MAX_RESPONSE_BYTES)
        .transpose()
        .ok_or(Error::Missing)?;
    encode_trace(replayed)
}

/// Award splits sit beside the result, never inside it: an archive records the
/// digest of the whole result document, and exports require a rebuilt result to
/// match the stored one byte for byte.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct KeptSeeds<'a> {
    version: u8,
    result_digest: &'a str,
    buckets: Vec<KeptBucket>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct KeptBucket {
    payout: Amount,
    latest_kept: Vec<KeptSeed>,
}

fn encode_kept_seeds(
    result_digest: &str,
    latest: BTreeMap<Amount, Vec<KeptSeed>>,
) -> Result<Vec<u8>> {
    let buckets = latest
        .into_iter()
        .map(|(payout, latest_kept)| KeptBucket {
            payout,
            latest_kept,
        })
        .collect();
    Ok(serde_json::to_vec(&KeptSeeds {
        version: 1,
        result_digest,
        buckets,
    })?)
}

/// Build the same list for a run that is no longer warm by replaying only the
/// listed seeds. This also covers results saved before splits existed.
pub(super) fn kept_seeds(
    evidence: &Evidence,
    result_digest: &str,
    result: &[u8],
    pool: &ComputePool,
) -> Result<Vec<u8>> {
    #[derive(Deserialize)]
    struct Saved {
        pool: SavedPool,
    }
    #[derive(Deserialize)]
    struct SavedPool {
        buckets: Vec<SavedBucket>,
    }
    #[derive(Deserialize)]
    struct SavedBucket {
        outcomes: Vec<Outcome>,
    }
    let saved: Saved = serde_json::from_slice(result).map_err(|_| Error::Corrupt)?;
    let (input, snapshot) = Input::reopen(&evidence.input, &evidence.job.snapshot_hash)?;
    let run = input.run(&snapshot)?;
    let listed: Vec<_> = saved
        .pool
        .buckets
        .iter()
        .flat_map(|bucket| bucket.outcomes.iter().rev().take(MAX_LATEST_KEPT))
        .collect();
    let mut latest = BTreeMap::<Amount, Vec<KeptSeed>>::new();
    for kept in pool.par_map_ordered(&listed, |outcome| run.kept_seed(outcome)) {
        let kept = kept.map_err(|_| Error::Corrupt)?;
        latest.entry(kept.payout).or_default().push(kept);
    }
    encode_kept_seeds(result_digest, latest)
}

fn restore(
    run: &Generation<'_>,
    cursor: u32,
    checkpoint: &[u8],
    pool: &ComputePool,
) -> Result<Discovery> {
    let discovery = run
        .restore_with_pool(checkpoint, pool)
        .map_err(|_| Error::Corrupt)?;
    let ranges = discovery.scanned_ranges();
    if discovery.searched() != cursor
        || (cursor > 0 && (ranges.len() != 1 || ranges[0] != (0..cursor)))
        || discovery.checkpoint().map_err(|_| Error::Corrupt)? != checkpoint
    {
        return Err(Error::Corrupt);
    }
    Ok(discovery)
}

pub(super) fn evaluate(
    bytes: &[u8],
    snapshot_hash: &str,
    seed_count: u32,
    cursor: u32,
    checkpoint: &[u8],
    verified: Option<VerifiedProgress>,
    pool: &ComputePool,
) -> Result<(Progress, VerifiedProgress)> {
    let VerifiedProgress {
        input,
        snapshot,
        allocation,
        mut discovery,
        scan_seeds,
        scan_micros,
    } = match verified {
        Some(verified) => verified,
        None => {
            VerifiedProgress::restore_with_pool(bytes, snapshot_hash, cursor, checkpoint, pool)?
        }
    };
    if input.seed_budget != seed_count || cursor >= seed_count || discovery.is_saturated() {
        return Err(Error::Corrupt);
    }
    let run = Generation::from_allocation(&snapshot, allocation, input.settings())
        .map_err(|_| Error::Corrupt)?;
    let batch = batch_size(input.initial_settings.retention_policy);
    let started = std::time::Instant::now();
    let failure = match run.scan_with_pool(
        &mut discovery,
        cursor..(cursor + batch).min(seed_count),
        pool,
    ) {
        Ok(()) => None,
        Err(EngineError::RetentionLimit) => Some("retention_limit"),
        Err(_) => Some("replay_failed"),
    };
    let elapsed_micros = u64::try_from(started.elapsed().as_micros())
        .unwrap_or(u64::MAX)
        .max(1);
    let scanned_now = discovery.searched().saturating_sub(cursor);
    let progress = input.progress(&run, &discovery, failure)?;
    let allocation = run.into_allocation();
    Ok((
        progress,
        VerifiedProgress {
            input,
            snapshot,
            allocation,
            discovery,
            scan_seeds: scan_seeds.saturating_add(scanned_now),
            scan_micros: scan_micros.saturating_add(elapsed_micros),
        },
    ))
}

/// A reclassified run probes only seeds its source searched. An until-no-win
/// run keeps every probe: a seed that never stops winning must stay known
/// after the source saturated or stopped short of it.
fn reclassify_settings(run: &Generation<'_>, snapshot: &ResolvedSnapshot, cursor: u32) -> Settings {
    let mut settings = run.settings();
    if !snapshot.has_until_no_win() {
        settings.evidence_seeds = settings.evidence_seeds.min(cursor);
    }
    settings
}

pub(super) fn follow(
    evidence: &super::store::Evidence,
    action: Action,
    verified: Option<&VerifiedProgress>,
    pool: &ComputePool,
) -> Result<PreparedRun> {
    let source_id = evidence.job.id.clone();
    let bytes = &evidence.input;
    let snapshot_hash = evidence.job.snapshot_hash.as_str();
    let cursor = evidence.job.cursor;
    let checkpoint = &evidence.checkpoint;
    let (mut input, snapshot) = Input::reopen(bytes, snapshot_hash)?;
    let run = input.run(&snapshot)?;
    let per_bucket = input.initial_settings.retention_policy == RetentionPolicy::PerBucket;
    input.source_job = Some(source_id);
    // A new search returns to automatic weights for its new evidence.
    input.weight_pins = None;
    input.diversity_fits.clear();
    // The source revision was checked at submission. The new job depends on
    // the source job's immutable copy, which can outlive that named revision.
    if per_bucket {
        let already_saturated = evidence.job.state == "succeeded"
            || evidence.job.failure.as_deref() == Some("retained_outcomes");
        return match action {
            Action::Retry => {
                if cursor >= input.seed_budget || already_saturated {
                    return Err(Error::Conflict);
                }
                if let Some(verified) = verified {
                    if verified.discovery.is_saturated() {
                        return Err(Error::Conflict);
                    }
                    input.prepared(&snapshot, &run, &verified.discovery)
                } else if cursor <= GENERATION_BATCH {
                    let discovery = restore(&run, cursor, checkpoint, pool)?;
                    if discovery.is_saturated() {
                        return Err(Error::Conflict);
                    }
                    input.prepared(&snapshot, &run, &discovery)
                } else {
                    // Cold checkpoints beyond one batch rescan through the durable
                    // queue rather than replaying >GENERATION_BATCH seeds in-request.
                    let fresh = run.start();
                    input.prepared(&snapshot, &run, &fresh)
                }
            }
            Action::Extend {
                seed_budget,
                max_retained,
            } => {
                let (max_seeds, max_retained_limit) = budget_limits(RetentionPolicy::PerBucket);
                let max_retained = max_retained.unwrap_or(input.max_retained);
                if seed_budget < input.seed_budget
                    || seed_budget > max_seeds
                    || max_retained < input.max_retained
                    || max_retained > max_retained_limit
                    || (seed_budget == input.seed_budget && max_retained == input.max_retained)
                {
                    return Err(Error::Invalid);
                }
                if max_retained != input.max_retained {
                    // Cap changes require rescanning from ordinal 0. Queue the
                    // rescan in GENERATION_BATCH units under per-owner budgets.
                    let extended = run
                        .with_budget(seed_budget, max_retained)
                        .map_err(|_| Error::Invalid)?;
                    input.seed_budget = seed_budget;
                    input.max_retained = max_retained;
                    input.run_hash = extended.run_hash().to_owned();
                    let fresh = extended.start();
                    return input.prepared(&snapshot, &extended, &fresh);
                }
                if let Some(verified) = verified {
                    let (extended, discovery) = run
                        .extend_with_pool(
                            verified.discovery.clone(),
                            seed_budget,
                            max_retained,
                            pool,
                        )
                        .map_err(|_| Error::Invalid)?;
                    input.seed_budget = seed_budget;
                    input.max_retained = max_retained;
                    input.run_hash = extended.run_hash().to_owned();
                    input.prepared(&snapshot, &extended, &discovery)
                } else if cursor <= GENERATION_BATCH {
                    let discovery = restore(&run, cursor, checkpoint, pool)?;
                    let (extended, discovery) = run
                        .extend_with_pool(discovery, seed_budget, max_retained, pool)
                        .map_err(|_| Error::Invalid)?;
                    input.seed_budget = seed_budget;
                    input.max_retained = max_retained;
                    input.run_hash = extended.run_hash().to_owned();
                    input.prepared(&snapshot, &extended, &discovery)
                } else {
                    let extended = run
                        .with_budget(seed_budget, max_retained)
                        .map_err(|_| Error::Invalid)?;
                    input.seed_budget = seed_budget;
                    input.max_retained = max_retained;
                    input.run_hash = extended.run_hash().to_owned();
                    let fresh = extended.start();
                    input.prepared(&snapshot, &extended, &fresh)
                }
            }
            Action::Reclassify { plan, math_hash } => {
                if math_hash != snapshot_hash || plan.cap != input.plan.cap {
                    return Err(Error::Conflict);
                }
                let settings = reclassify_settings(&run, &snapshot, cursor);
                let run = freeze(&snapshot, &plan, settings)?;
                input.plan = plan;
                input.plan_hash = run.plan_hash().to_owned();
                input.run_hash = run.run_hash().to_owned();
                input.initial_settings = settings;
                // Reclassifying a per-bucket run rescans from ordinal 0 through
                // the durable queue so HTTP requests stay bounded to <=1 batch.
                let fresh = run.start();
                input.prepared(&snapshot, &run, &fresh)
            }
        };
    }
    let discovery = restore(&run, cursor, checkpoint, pool)?;
    match action {
        Action::Retry if cursor < input.seed_budget => input.prepared(&snapshot, &run, &discovery),
        Action::Retry => Err(Error::Conflict),
        Action::Extend {
            seed_budget,
            max_retained,
        } => {
            let (max_seeds, max_retained_limit) =
                budget_limits(input.initial_settings.retention_policy);
            let max_retained = max_retained.unwrap_or(input.max_retained);
            if seed_budget < input.seed_budget
                || seed_budget > max_seeds
                || max_retained < input.max_retained
                || max_retained > max_retained_limit
                || (seed_budget == input.seed_budget && max_retained == input.max_retained)
            {
                return Err(Error::Invalid);
            }
            let (run, discovery) = run
                .extend_with_pool(discovery, seed_budget, max_retained, pool)
                .map_err(|_| Error::Invalid)?;
            input.seed_budget = seed_budget;
            input.max_retained = max_retained;
            input.run_hash = run.run_hash().to_owned();
            input.prepared(&snapshot, &run, &discovery)
        }
        Action::Reclassify { plan, math_hash } => {
            if math_hash != snapshot_hash || plan.cap != input.plan.cap {
                return Err(Error::Conflict);
            }
            let settings = reclassify_settings(&run, &snapshot, cursor);
            let run = freeze(&snapshot, &plan, settings)?;
            let mut reclassified = run.start();
            for range in discovery.scanned_ranges() {
                run.scan_with_pool(&mut reclassified, range.clone(), pool)
                    .map_err(|error| match error {
                        EngineError::RetentionLimit => Error::Limit("retained_outcomes"),
                        _ => Error::Corrupt,
                    })?;
            }
            input.plan = plan;
            input.plan_hash = run.plan_hash().to_owned();
            input.run_hash = run.run_hash().to_owned();
            input.initial_settings = settings;
            input.prepared(&snapshot, &run, &reclassified)
        }
    }
}

pub(super) fn refine(
    evidence: &super::store::Evidence,
    source_result: &[u8],
    payout: Amount,
    pins: BTreeMap<String, u16>,
    pool: &ComputePool,
) -> Result<PreparedRun> {
    let job = &evidence.job;
    let (mut input, snapshot) = Input::reopen(&evidence.input, &job.snapshot_hash)?;
    let run = input.run(&snapshot)?;
    let discovery = restore(&run, job.cursor, &evidence.checkpoint, pool)?;
    let mut run = input.refinements(run);
    verify_result(&input, &run, &discovery, source_result)?;
    let mut weights = input.weight_pins.take().unwrap_or_default();
    let previous = weights.remove(&payout).unwrap_or_default();
    if pins == previous {
        return Err(Error::InvalidWeights(
            "Change a pinned share or reset this payout to automatic.",
        ));
    }
    if !pins.is_empty() {
        weights.insert(payout, pins);
    }
    input.source_job = Some(job.id.clone());
    input.weight_pins = Some(weights);
    run = run.with_pattern_pins(input.weight_pins.clone().unwrap_or_default());
    if let Some(previous) = input.diversity_fits.remove(&payout) {
        run = run.with_diversity_fits(input.diversity_fits.clone());
        let (_, fitted) = run
            .compare_diversity(&discovery, payout, Some(&previous.preferences))
            .map_err(weight_error)?;
        input
            .diversity_fits
            .insert(payout, fitted.ok_or(Error::Corrupt)?);
    }
    let run = run.with_diversity_fits(input.diversity_fits.clone());
    input.prepared(&snapshot, &run, &discovery)
}

pub(super) enum FitAction {
    Compare(Option<FitPreferences>),
    Save(FitPreferences),
    Reset,
}

pub(super) enum FitResult {
    Comparison(Comparison),
    Prepared(Box<PreparedRun>),
}

pub(super) fn fit(
    evidence: &super::store::Evidence,
    source_result: &[u8],
    payout: Amount,
    action: FitAction,
    pool: &ComputePool,
) -> Result<FitResult> {
    let job = &evidence.job;
    let (mut input, snapshot) = Input::reopen(&evidence.input, &job.snapshot_hash)?;
    let run = input.refinements(input.run(&snapshot)?);
    let discovery = restore(&run, job.cursor, &evidence.checkpoint, pool)?;
    verify_result(&input, &run, &discovery, source_result)?;
    match action {
        FitAction::Compare(preferences) => {
            let (comparison, _) = run
                .compare_diversity(&discovery, payout, preferences.as_ref())
                .map_err(weight_error)?;
            return Ok(FitResult::Comparison(comparison));
        }
        FitAction::Save(preferences) => {
            let (_, fitted) = run
                .compare_diversity(&discovery, payout, Some(&preferences))
                .map_err(weight_error)?;
            let fitted = fitted.ok_or(Error::Corrupt)?;
            if input.diversity_fits.get(&payout) == Some(&fitted) {
                return Err(Error::InvalidWeights(
                    "Change a priority or mandatory minimum before saving.",
                ));
            }
            input.diversity_fits.insert(payout, fitted);
        }
        FitAction::Reset => {
            if input.diversity_fits.remove(&payout).is_none() {
                return Err(Error::InvalidWeights("This payout has no saved fit."));
            }
        }
    }
    input.source_job = Some(job.id.clone());
    // Mark this result as an immediate refinement even when removing the last fit.
    input.weight_pins.get_or_insert_with(PatternPins::new);
    let run = input.refinements(run);
    Ok(FitResult::Prepared(Box::new(
        input.prepared(&snapshot, &run, &discovery)?,
    )))
}

fn weight_error(error: EngineError) -> Error {
    match error {
        EngineError::InvalidPatternPins(message) | EngineError::InvalidDiversityFit(message) => {
            Error::InvalidWeights(message)
        }
        _ => Error::Corrupt,
    }
}

fn verify_result(
    input: &Input,
    run: &Generation<'_>,
    discovery: &Discovery,
    result: &[u8],
) -> Result<()> {
    if serde_json::to_vec(&input.report(run, discovery)?)? != result {
        return Err(Error::Conflict);
    }
    Ok(())
}
