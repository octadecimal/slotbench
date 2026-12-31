//! Bounded deterministic discovery for resolved Lines games.
pub mod breakdown;
mod discovery;
mod fit;
mod pool;
mod retention;
mod sampling;
mod split;

pub use breakdown::Breakdown;
pub use discovery::{Discovery, Outcome, SeedDecision, SeedDecisionReason, checkpoint_lists};
pub use fit::{
    Comparison, DiversityFit, DiversityFits, FIT_UNITS, Family, FitBlock, FitDiagnostics,
    FitPreferences, FitStop,
};
pub use pool::{Bucket, DiversityShortfall, PatternPins, Pool};
pub use retention::RetentionPolicy;
pub use split::{AwardSplit, KeptSeed, MAX_LATEST_KEPT};

use crate::{
    Amount,
    feasibility::{
        Blocker, FrozenAllocation, MAX_SEARCH_SEEDS, PlanInput, SupportError, assess,
        inspect_support,
    },
    resolution::ResolvedSnapshot,
    round::RoundError,
    stream::Seed,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

pub const GENERATION_VERSION: u32 = 1;
pub const MAX_SEED_BUDGET: u32 = 500_000;
pub const MAX_RETAINED_SEEDS: u32 = 10_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    /// Namespaces the v1 seed order. Each seed appends its big-endian u64 ordinal.
    pub seed_prefix: [u8; 24],
    pub seed_budget: u32,
    /// Inspect this prefix of the search before freezing. Probe positions are
    /// inside the budget and remain available for discovery.
    pub evidence_seeds: u32,
    pub enumeration_limit: u64,
    pub max_retained: u32,
    #[serde(default, skip_serializing_if = "RetentionPolicy::is_global_limit")]
    pub retention_policy: RetentionPolicy,
}

#[derive(Debug)]
pub enum Error {
    SeedLimit,
    InvalidRange,
    OverlappingRange,
    RetentionLimit,
    ArithmeticLimit,
    StaleIdentity,
    InvalidCheckpoint,
    InvalidTrace,
    IncompleteCoverage,
    InvalidPatternPins(&'static str),
    InvalidDiversityFit(&'static str),
    SamplingRejectionLimit,
    Encoding(serde_json::Error),
    Support(SupportError),
    Feasibility(Vec<Blocker>),
    Replay(RoundError),
}

#[derive(Debug)]
pub struct Generation<'a> {
    snapshot: &'a ResolvedSnapshot,
    allocation: FrozenAllocation,
    plan_hash: String,
    run_hash: String,
    settings: Settings,
    weights: sampling::IntegerWeights,
    retention: Option<retention::RetentionPlan>,
    pattern_pins: PatternPins,
    diversity_fits: DiversityFits,
    /// Probed ordinals that could not be classified. Saturation can stop a
    /// scan before it reaches them, and they are still known failures.
    probe_failures: Vec<u32>,
}

impl<'a> Generation<'a> {
    /// Freeze the allocation using natural support and a fixed bounded probe.
    /// A coverage gap does not prevent starting an otherwise feasible run.
    pub fn prepare(
        snapshot: &'a ResolvedSnapshot,
        plan: &PlanInput,
        settings: Settings,
    ) -> Result<Self, Error> {
        settings.validate()?;
        let seeds: Vec<_> = (0..settings.evidence_seeds)
            .map(|index| settings.seed(index))
            .collect();
        let support = inspect_support(
            snapshot,
            plan.cap,
            settings.enumeration_limit,
            &seeds,
            settings.seed_budget as usize,
        )
        .map_err(Error::Support)?;
        let assessment = assess(snapshot, plan, &support);
        let allocation = assessment
            .allocation
            .ok_or(Error::Feasibility(assessment.blockers))?;
        Self::from_allocation(snapshot, allocation, settings)
    }

    /// Use a trusted frozen handoff. Resumes compare the resulting run hash
    /// with their checkpoint. Recreating via prepare requires the original
    /// immutable plan and settings, including the initial probe length.
    pub fn from_allocation(
        snapshot: &'a ResolvedSnapshot,
        allocation: FrozenAllocation,
        settings: Settings,
    ) -> Result<Self, Error> {
        settings.validate()?;
        let cap = allocation
            .identity()
            .rules()
            .cap
            .ok_or(Error::StaleIdentity)?;
        if !allocation.matches(snapshot, cap) {
            return Err(Error::StaleIdentity);
        }
        let plan_hash = allocation.plan_hash();
        let run_hash = digest_hex(
            b"emotiona-lines-generation-v1\0",
            &(GENERATION_VERSION, &plan_hash, settings),
        )?;
        let weights = sampling::IntegerWeights::new(allocation.exacts())?;
        let retention = match settings.retention_policy {
            RetentionPolicy::GlobalLimit => None,
            RetentionPolicy::PerBucket => Some(retention::RetentionPlan::new(
                &allocation,
                settings.max_retained,
            )?),
        };
        let mut run = Self {
            snapshot,
            allocation,
            plan_hash,
            run_hash,
            settings,
            weights,
            retention,
            pattern_pins: PatternPins::new(),
            diversity_fits: DiversityFits::new(),
            probe_failures: Vec::new(),
        };
        // Recomputed from the frozen settings, so restored runs know the same
        // failures as the run that was prepared.
        if snapshot.has_until_no_win() {
            run.probe_failures = run.failed_probes(cap)?;
        }
        Ok(run)
    }

    pub fn allocation(&self) -> &FrozenAllocation {
        &self.allocation
    }

    pub fn into_allocation(self) -> FrozenAllocation {
        self.allocation
    }

    pub fn plan_hash(&self) -> &str {
        &self.plan_hash
    }

    pub fn run_hash(&self) -> &str {
        &self.run_hash
    }

    pub fn settings(&self) -> Settings {
        self.settings
    }

    /// Deterministic per-bucket retention caps for per-bucket runs, or `None`
    /// under the legacy global retention limit.
    pub fn retention_caps(&self) -> Option<BTreeMap<Amount, u32>> {
        self.retention
            .as_ref()
            .map(retention::RetentionPlan::caps_by_payout)
    }

    /// True for a per-bucket run once every positive bucket has reached its
    /// retention cap.
    pub fn is_saturated(&self, discovery: &Discovery) -> Result<bool, Error> {
        self.check_discovery(discovery)?;
        Ok(discovery.is_saturated())
    }

    /// Refinement changes the pool, while the discovery identity remains
    /// valid for restoring and replaying the original checkpoint.
    pub fn with_pattern_pins(mut self, pins: PatternPins) -> Self {
        self.pattern_pins = pins;
        self
    }

    pub fn pattern_pins(&self) -> &PatternPins {
        &self.pattern_pins
    }

    pub fn with_diversity_fits(mut self, fits: DiversityFits) -> Self {
        self.diversity_fits = fits;
        self
    }

    pub fn diversity_fits(&self) -> &DiversityFits {
        &self.diversity_fits
    }

    /// Identify the conditional distribution without changing checkpoint replay identity.
    pub fn distribution_hash(&self) -> Result<Option<String>, Error> {
        if !self.diversity_fits.is_empty() {
            return digest_hex(
                b"emotiona-lines-fitted-distribution-v1\0",
                &(&self.run_hash, &self.pattern_pins, &self.diversity_fits),
            )
            .map(Some);
        }
        if self.pattern_pins.is_empty() {
            return Ok(None);
        }
        digest_hex(
            b"emotiona-lines-refined-distribution-v1\0",
            &(&self.run_hash, &self.pattern_pins),
        )
        .map(Some)
    }

    /// Recompute the run identity for a larger budget without reassessing
    /// support or reallocating payout mass.
    pub fn with_budget(self, seed_budget: u32, max_retained: u32) -> Result<Self, Error> {
        if seed_budget < self.settings.seed_budget || max_retained < self.settings.max_retained {
            return Err(Error::SeedLimit);
        }
        if seed_budget == self.settings.seed_budget && max_retained == self.settings.max_retained {
            return Ok(self);
        }
        let settings = Settings {
            seed_budget,
            max_retained,
            ..self.settings
        };
        Self::from_allocation(self.snapshot, self.allocation, settings)
    }

    fn check_run(&self, hash: &str) -> Result<(), Error> {
        if hash != self.run_hash {
            return Err(Error::StaleIdentity);
        }
        Ok(())
    }
}

impl Settings {
    fn validate(self) -> Result<(), Error> {
        if self.seed_budget == 0
            || self.seed_budget > MAX_SEED_BUDGET
            || self.evidence_seeds > self.seed_budget
            || self.evidence_seeds as usize > MAX_SEARCH_SEEDS
            || self.max_retained > self.seed_budget
            || self.max_retained > MAX_RETAINED_SEEDS
        {
            return Err(Error::SeedLimit);
        }
        Ok(())
    }

    fn seed(self, index: u32) -> Seed {
        let mut seed = [0; 32];
        seed[..24].copy_from_slice(&self.seed_prefix);
        seed[24..].copy_from_slice(&u64::from(index).to_be_bytes());
        seed
    }
}

fn is_zero(count: &u32) -> bool {
    *count == 0
}

fn digest_hex(domain: &[u8], value: &impl Serialize) -> Result<String, Error> {
    let mut digest = Sha256::new().chain_update(domain);
    serde_json::to_writer(&mut digest, value).map_err(Error::Encoding)?;
    Ok(format!("{:x}", digest.finalize()))
}
