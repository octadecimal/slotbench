//! Deterministic, bounded Lines fitting over an immutable resolved snapshot.
pub mod genetic;
pub mod genome;
mod parameters;
mod variants;

use std::{collections::BTreeSet, num::NonZeroU32};

use serde::{Deserialize, Serialize};

use crate::{
    Amount, Share,
    composed::BASE_WAGER,
    lines::CyclicLines,
    maximum_return::RoundAward,
    resolution::ResolvedSnapshot,
    stream::{DrawStream, Seed},
};

pub use genetic::{
    CHECKPOINT_VERSION, CONFIRM_CHUNK_ROUNDS, ConfirmationStatus, DEFAULT_CONFIRM_ROUNDS,
    DEFAULT_HIT_TOLERANCE_PPM, DEFAULT_RTP_TOLERANCE_PPM, DEFAULT_UNTIL_TARGET_GENERATIONS,
    DEFAULT_UNTIL_TARGET_MAX_SECONDS, DRIVER_V2, DeterministicRng, ExactLoss, GenerationSnapshot,
    GeneticCandidate, GeneticCheckpoint, GeneticConfig, GeneticPreset, GeneticReport,
    GeneticSearch, GeneticSettings, HoldoutConfidence, IndividualOrigin, MAX_CONFIRM_ROUNDS,
    MAX_TOLERANCE_PPM, MAX_UNTIL_TARGET_GENERATIONS, MAX_UNTIL_TARGET_SECONDS, MIN_CONFIRM_ROUNDS,
    MIN_HIT_TOLERANCE_PPM, MIN_RTP_TOLERANCE_PPM, PopulationPoint, PriorityWeights,
    TargetStopConfig, derive_seeds, measure_composed_training_cv,
    measure_composed_training_cv_with_pool, measure_seeds_fast, measure_seeds_fast_with_pool,
    metrics_hit_ppm, metrics_rtp_ppm,
};
pub use genome::{
    AmountBounds, CompactGenome, FreeSpinsRuleBounds, FreeSpinsRuleGenome, GeneSpace, GeneSupport,
    GeneticEdits, GridCoinWeightBounds, GridCoinWeightEdit, GridCollectWeightsSpec,
    HoldSpinRuleBounds, HoldSpinRuleGenome, ModeCompactGenome, ModeGeneSettings, ModeGeneSupport,
    ModeGeneticEdits, ModeInheritanceFlags, RuleAwardBounds, RuleAwardEdit, RuleAwardKey,
    StripArrangementBounds, StripArrangementEdit, SupportBlockReason, U32Bounds, WeightBounds,
    WeightEdit, WeightGeneSpec,
};
pub use parameters::{
    AwardBounds, AwardEdit, AwardKey, CountBounds, CountEdit, CountLock, Edits, StopLock,
};
use parameters::{CyclicMath, Parameters};
pub use variants::{ArrangementLimit, StripPatch, Variants};

const MAX_ITERATIONS: u32 = 128;
const MAX_PARAMETERS: usize = 32;
const MAX_SAMPLES: u32 = 128;
const MAX_PATH_CHECKS: u64 = 16_384;
const MAX_EXACT_STOPS: u64 = 1024;
const PPM: u32 = 1_000_000;

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    pub iterations: u32,
    pub max_seconds: Option<u32>,
    pub samples: u32,
    pub sample_seed: Seed,
    pub cap: Amount,
    pub target_rtp: Option<Amount>,
    pub target_hit_ppm: Option<u32>,
    #[serde(default)]
    pub awards: Vec<AwardBounds>,
    #[serde(default)]
    pub counts: Vec<CountBounds>,
    #[serde(default)]
    pub ties: Vec<Vec<AwardKey>>,
    #[serde(default)]
    pub award_order: Vec<[AwardKey; 2]>,
    #[serde(default)]
    pub stop_locks: Vec<StopLock>,
    #[serde(default)]
    pub count_locks: Vec<CountLock>,
    #[serde(default)]
    pub constraints: Constraints,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variants: Option<Variants>,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Constraints {
    pub min_rtp: Option<Amount>,
    pub max_rtp: Option<Amount>,
    pub min_hit_ppm: Option<u32>,
    pub max_hit_ppm: Option<u32>,
    #[serde(default)]
    pub required_payouts: Vec<Amount>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Rejection {
    AwardOrder,
    ReelCountBounds,
    InvalidSnapshot,
    RtpBounds,
    HitBounds,
    IncompleteNaturalEvidence,
    RequiredPayoutMissing,
    RequiredPayoutUnobserved,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Method {
    Exact,
    Sampled,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum StopReason {
    NoAdjustableParameters,
    SpaceExhausted,
    IterationLimit,
    TimeLimit,
    TargetReached,
    UserStopped,
    SafetyLimit,
}

fn is_zero_u32(value: &u32) -> bool {
    *value == 0
}

fn default_wager() -> Amount {
    BASE_WAGER
}

fn is_base_wager(amount: &Amount) -> bool {
    *amount == BASE_WAGER
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    pub rounds: u32,
    pub hits: u32,
    #[serde(with = "units")]
    pub total_units: u128,
    pub distinct_payouts: usize,
    #[serde(default = "default_wager", skip_serializing_if = "is_base_wager")]
    pub wager: Amount,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub eligible_rounds: Option<u32>,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub clipped: u32,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub over_limit: u32,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub excluded: u32,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub unclassified: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_payout: Option<RoundAward>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exact_rtp: Option<Share>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exact_hit_rate: Option<Share>,
}

impl Metrics {
    pub fn basic(rounds: u32, hits: u32, total_units: u128, distinct_payouts: usize) -> Self {
        Self {
            rounds,
            hits,
            total_units,
            distinct_payouts,
            wager: BASE_WAGER,
            eligible_rounds: None,
            clipped: 0,
            over_limit: 0,
            excluded: 0,
            unclassified: 0,
            max_payout: None,
            exact_rtp: None,
            exact_hit_rate: None,
        }
    }

    pub fn with_wager(mut self, wager: Amount) -> Self {
        self.wager = wager;
        self
    }

    /// Denominator used for RTP, hit-rate, and variance scoring (`eligible_rounds`
    /// under `PoolExclusion` or unclassified accounting; otherwise `rounds`).
    pub fn scored_rounds(&self) -> u32 {
        self.eligible_rounds.unwrap_or(self.rounds)
    }
}

mod units {
    use serde::{Deserialize, Deserializer, Serializer, de::Error as _};

    pub(super) fn serialize<S: Serializer>(units: &u128, out: S) -> Result<S::Ok, S::Error> {
        out.collect_str(units)
    }

    pub(super) fn deserialize<'de, D: Deserializer<'de>>(input: D) -> Result<u128, D::Error> {
        String::deserialize(input)?
            .parse()
            .map_err(D::Error::custom)
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub iteration: u32,
    pub snapshot_hash: String,
    pub edits: Edits,
    pub metrics: Metrics,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "status", rename_all = "kebab-case")]
pub enum Attempt {
    Eligible {
        candidate: Candidate,
    },
    Rejected {
        reason: Rejection,
        metrics: Option<Metrics>,
    },
}

pub struct Search<'a> {
    source: &'a ResolvedSnapshot,
    settings: &'a Settings,
    plan: Plan<'a>,
}

enum Plan<'a> {
    Classic(Box<Classic<'a>>),
    Variants(&'a Variants, Vec<Seed>),
}

struct Classic<'a> {
    canonical: CyclicMath<'a>,
    parameters: Parameters,
    points: Vec<Vec<u64>>,
    stops: Vec<[u32; 5]>,
    exact: bool,
}

impl Settings {
    fn valid(&self) -> bool {
        let c = &self.constraints;
        (1..=MAX_ITERATIONS).contains(&self.iterations)
            && self
                .max_seconds
                .is_none_or(|seconds| (1..=300).contains(&seconds))
            && (1..=MAX_SAMPLES).contains(&self.samples)
            && self.cap.0 > 0
            && (self.target_rtp.is_some() || self.target_hit_ppm.is_some())
            && self.target_hit_ppm.is_none_or(|hit| hit <= PPM)
            && self.awards.len() + self.counts.len() <= MAX_PARAMETERS
            && self.ties.len() <= MAX_PARAMETERS
            && self.ties.iter().map(Vec::len).sum::<usize>() <= MAX_PARAMETERS * 2
            && self.award_order.len() <= MAX_PARAMETERS * 2
            && self.stop_locks.len() <= 5 * 4096
            && self.count_locks.len() <= 5 * 128
            && c.min_rtp.unwrap_or(Amount(0)) <= c.max_rtp.unwrap_or(self.cap)
            && c.max_rtp.is_none_or(|rtp| rtp <= self.cap)
            && c.min_hit_ppm.unwrap_or(0) <= c.max_hit_ppm.unwrap_or(PPM)
            && c.max_hit_ppm.is_none_or(|hit| hit <= PPM)
            && c.required_payouts.len() <= MAX_PARAMETERS
            && c.required_payouts.iter().all(|payout| *payout <= self.cap)
    }
}

impl<'a> Search<'a> {
    pub fn new(source: &'a ResolvedSnapshot, settings: &'a Settings) -> Option<Self> {
        if source.maximum_return_policy().is_some()
            || source.wager_mode().is_some()
            || !settings.valid()
        {
            return None;
        }
        if let Some(variants) = &settings.variants {
            return variants.valid(source, settings).then(|| Self {
                source,
                settings,
                plan: Plan::Variants(variants, variants::seeds(settings)),
            });
        }
        let definition = &source.snapshot().definition;
        let canonical = CyclicMath::read(source)?;
        let parameters = Parameters::new(definition, settings)?;
        let points = parameters.points(settings.iterations + 1);
        let lengths = definition
            .strips
            .each_ref()
            .map(|strip| NonZeroU32::new(strip.len() as u32).expect("validated strip lengths"));
        let combinations = lengths
            .iter()
            .map(|length| u64::from(length.get()))
            .product::<u64>();
        let paths = definition.lines.len().max(1) as u64;
        let exact = combinations <= MAX_EXACT_STOPS.min(MAX_PATH_CHECKS / paths);
        let stops = if exact {
            (0..combinations)
                .map(|mut index| {
                    let mut tuple = [0; 5];
                    for (stop, length) in tuple.iter_mut().zip(lengths).rev() {
                        *stop = (index % u64::from(length.get())) as u32;
                        index /= u64::from(length.get());
                    }
                    tuple
                })
                .collect()
        } else {
            if u64::from(settings.samples) * paths > MAX_PATH_CHECKS {
                return None;
            }
            let mut stream = DrawStream::new(source.stream_version(), settings.sample_seed).ok()?;
            let mut sample = Vec::new();
            for _ in 0..settings.samples {
                let mut tuple = [0; 5];
                for (stop, length) in tuple.iter_mut().zip(lengths) {
                    *stop = stream.draw(length).ok()?.value;
                }
                sample.push(tuple);
            }
            sample
        };
        Some(Self {
            source,
            settings,
            plan: Plan::Classic(Box::new(Classic {
                canonical,
                parameters,
                points,
                stops,
                exact,
            })),
        })
    }

    fn point_count(&self) -> u32 {
        match &self.plan {
            Plan::Classic(classic) => classic.points.len() as u32,
            Plan::Variants(variants, _) => variants.len() as u32 + 1,
        }
    }

    /// Number of trial points in the bounded search, including the baseline.
    pub fn iteration_count(&self) -> u32 {
        self.point_count().min(self.settings.iterations)
    }

    pub fn rounds(&self) -> usize {
        match &self.plan {
            Plan::Classic(classic) => classic.stops.len(),
            Plan::Variants(_, seeds) => seeds.len(),
        }
    }

    pub fn method(&self) -> Method {
        if matches!(&self.plan, Plan::Classic(classic) if classic.exact) {
            Method::Exact
        } else {
            Method::Sampled
        }
    }

    pub fn completed_reason(&self) -> StopReason {
        match self.point_count() {
            1 => StopReason::NoAdjustableParameters,
            n if n <= self.settings.iterations => StopReason::SpaceExhausted,
            _ => StopReason::IterationLimit,
        }
    }

    /// Materialize the delta against the original canonical input, independent
    /// of search order, checkpoints, other candidates or the current draft.
    pub fn snapshot_at(
        &self,
        iteration: u32,
    ) -> Option<Result<(ResolvedSnapshot, Edits), Rejection>> {
        if iteration >= self.iteration_count() {
            return None;
        }
        Some(match &self.plan {
            Plan::Classic(classic) => classic.parameters.materialize(
                self.source,
                &classic.canonical,
                &classic.points[iteration as usize],
            ),
            Plan::Variants(variants, _) => variants
                .materialize(self.source, self.settings, iteration as usize)
                .map(|snapshot| (snapshot, Edits::default())),
        })
    }

    pub fn evaluate(&self, iteration: u32) -> Option<Attempt> {
        let (snapshot, edits) = match self.snapshot_at(iteration)? {
            Ok(value) => value,
            Err(reason) => {
                return Some(Attempt::Rejected {
                    reason,
                    metrics: (iteration == 0)
                        .then(|| self.measure(self.source))
                        .flatten()
                        .map(|(metrics, _)| metrics),
                });
            }
        };
        let Some((metrics, payouts)) = self.measure(&snapshot) else {
            return Some(Attempt::Rejected {
                reason: Rejection::IncompleteNaturalEvidence,
                metrics: None,
            });
        };
        if let Some(reason) = self.check_constraints(&metrics, &payouts) {
            return Some(Attempt::Rejected {
                reason,
                metrics: (iteration == 0).then_some(metrics),
            });
        }
        Some(Attempt::Eligible {
            candidate: Candidate {
                iteration,
                snapshot_hash: snapshot.math_hash().to_owned(),
                edits,
                metrics,
            },
        })
    }

    pub fn rank_key<'b>(&self, candidate: &'b Candidate) -> (u128, u64, &'b str) {
        let rounds = candidate.metrics.rounds;
        let rtp_gap = self.settings.target_rtp.map_or(0, |target| {
            candidate
                .metrics
                .total_units
                .abs_diff(u128::from(target.0) * u128::from(rounds))
        });
        let hit_gap = self.settings.target_hit_ppm.map_or(0, |target| {
            (u64::from(candidate.metrics.hits) * u64::from(PPM))
                .abs_diff(u64::from(rounds) * u64::from(target))
        });
        (rtp_gap, hit_gap, &candidate.snapshot_hash)
    }

    fn measure(&self, snapshot: &ResolvedSnapshot) -> Option<(Metrics, BTreeSet<Amount>)> {
        let classic = match &self.plan {
            Plan::Classic(classic) => classic,
            Plan::Variants(_, seeds) => {
                return variants::measure(snapshot, seeds, self.settings.cap);
            }
        };
        let definition = &snapshot.snapshot().definition;
        let evaluator = CyclicLines::new(definition);
        let (mut total_units, mut hits) = (0, 0);
        let mut payouts = BTreeSet::new();
        for &stops in &classic.stops {
            let payout = evaluator
                .total_at(definition, stops, Some(self.settings.cap))
                .expect("optimization stops and cap are validated");
            total_units += u128::from(payout.0);
            hits += u32::from(payout.0 != 0);
            payouts.insert(payout);
        }
        Some((
            Metrics::basic(classic.stops.len() as u32, hits, total_units, payouts.len())
                .with_wager(snapshot.wager()),
            payouts,
        ))
    }

    fn check_constraints(
        &self,
        metrics: &Metrics,
        payouts: &BTreeSet<Amount>,
    ) -> Option<Rejection> {
        let c = &self.settings.constraints;
        let rounds = u128::from(metrics.rounds);
        let any_bound = c.min_rtp.is_some()
            || c.max_rtp.is_some()
            || c.min_hit_ppm.is_some()
            || c.max_hit_ppm.is_some();
        let exact = matches!(self.method(), Method::Exact);
        if !exact && any_bound {
            return Some(Rejection::IncompleteNaturalEvidence);
        }
        if c.min_rtp
            .is_some_and(|min| metrics.total_units < u128::from(min.0) * rounds)
            || c.max_rtp
                .is_some_and(|max| metrics.total_units > u128::from(max.0) * rounds)
        {
            return Some(Rejection::RtpBounds);
        }
        let hits = u128::from(metrics.hits) * u128::from(PPM);
        if c.min_hit_ppm
            .is_some_and(|min| hits < u128::from(min) * rounds)
            || c.max_hit_ppm
                .is_some_and(|max| hits > u128::from(max) * rounds)
        {
            return Some(Rejection::HitBounds);
        }
        if c.required_payouts
            .iter()
            .any(|payout| !payouts.contains(payout))
        {
            return Some(if exact {
                Rejection::RequiredPayoutMissing
            } else {
                Rejection::RequiredPayoutUnobserved
            });
        }
        None
    }
}
