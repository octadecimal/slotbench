use std::{
    cmp::Ordering,
    collections::{BTreeMap, BTreeSet},
    num::NonZeroU32,
};

use num_bigint::BigUint;
use num_rational::Ratio;
use num_traits::{ToPrimitive, Zero};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{
    Amount,
    composed::{self, BASE_WAGER, MAX_WAGER_COST},
    compute::ComputePool,
    lines::{self, CyclicLines},
    maximum_return::{FastRoundOutcome, MaximumReturnPolicy, PolicyKind, RoundAward},
    resolution::{ResolvedSnapshot, valid_id},
    round::{RoundError, fast_round_outcome},
    stream::{DrawStream, Seed},
};

use super::{
    AwardBounds, AwardKey, Constraints, CountBounds, CountLock, MAX_EXACT_STOPS, MAX_PATH_CHECKS,
    Method, Metrics, PPM, Rejection, StopLock, StopReason,
    genome::{
        AmountBounds, CompactGenome, FreeSpinsRuleBounds, GeneSpace, GeneSupport, GeneticEdits,
        GridCollectWeightsSpec, MAX_V2_ARRANGEMENTS, MAX_V2_AWARD_ORDER, MAX_V2_AWARDS,
        MAX_V2_COLLECT_ACTIONS, MAX_V2_COUNTS, MAX_V2_RULE_AWARDS, MAX_V2_TIES, MAX_V2_WEIGHTS,
        ModeGeneSettings, ModeInheritanceFlags, RuleAwardBounds, RuleAwardKey,
        StripArrangementBounds, WeightGeneSpec,
    },
};

pub const DRIVER_V2: &str = "lines-optimizer-v2";
pub const CHECKPOINT_VERSION: u8 = 4;
pub const MAX_GENERATIONS: u32 = 64;
pub const MAX_UNTIL_TARGET_GENERATIONS: u32 = 25_000;
pub const DEFAULT_UNTIL_TARGET_GENERATIONS: u32 = 5_000;
pub const DEFAULT_UNTIL_TARGET_MAX_SECONDS: u32 = 900;
pub const MAX_UNTIL_TARGET_SECONDS: u32 = 3_600;
pub const DEFAULT_RTP_TOLERANCE_PPM: u32 = 2_000; // ±0.20pp
pub const DEFAULT_HIT_TOLERANCE_PPM: u32 = 5_000; // ±0.50pp
pub const MIN_RTP_TOLERANCE_PPM: u32 = 100; // ±0.01pp
pub const MIN_HIT_TOLERANCE_PPM: u32 = 500; // ±0.05pp
pub const MAX_TOLERANCE_PPM: u32 = 50_000; // ±5.00pp
pub const DEFAULT_CONFIRM_ROUNDS: u32 = 256_000;
pub const MIN_CONFIRM_ROUNDS: u32 = 32_000;
pub const MAX_CONFIRM_ROUNDS: u32 = 512_000;
pub const CONFIRM_CHUNK_ROUNDS: u32 = 32_000;
pub const MIN_POPULATION: u32 = 4;
pub const MAX_POPULATION: u32 = 64;
pub const MIN_TRAINING_ROUNDS: u32 = 32;
pub const MAX_TRAINING_ROUNDS: u32 = 4_096;
pub const MIN_HOLDOUT_ROUNDS: u32 = 256;
pub const MAX_HOLDOUT_ROUNDS: u32 = 32_768;
pub const MAX_HOLDOUT_TOP_K: u32 = 16;

const ARCHIVE_LIMIT: usize = 128;
const SCREENED_ARCHIVE_LIMIT: usize = 32;
const MAX_STORED_GENERATIONS: usize = 64;
const MAX_EVAL_CACHE_ENTRIES: usize = 2_048;
const MAX_CHECKED_HASHES: usize = 512;
const ANNEAL_CYCLE_GENS: u32 = 24;
const STAGNATION_RESTART_GENS: u32 = 16;
const DIVERSITY_GOAL: usize = 16;
const ODDS_GAP_DENOM: u128 = 50_000; // 5% of 1_000_000 ppm
const Z_95: f64 = 1.959_963_984_540_054;

// Fixed parallel chunk sizes bound in-flight outcomes. They never depend on the thread count, and
// every chunk is committed in input order, so results are byte-identical on any pool.
const SEED_CHUNK_SIZE: usize = 4_096;
const CV_BASE_CHUNK_SIZE: usize = 512;
const CV_FEATURE_CHUNK_SIZE: usize = 512;

/// Counter-based SHA-256 deterministic PRNG whose entire state is `(seed, counter)`.
#[derive(Clone, Debug)]
pub struct DeterministicRng {
    seed: Seed,
    counter: u64,
    cached_block: u64,
    words: [u64; 4],
    has_cache: bool,
}

impl DeterministicRng {
    pub fn new(seed: Seed) -> Self {
        Self::from_counter(seed, 0)
    }

    pub fn from_counter(seed: Seed, counter: u64) -> Self {
        Self {
            seed,
            counter,
            cached_block: 0,
            words: [0; 4],
            has_cache: false,
        }
    }

    pub fn counter(&self) -> u64 {
        self.counter
    }

    pub fn next_u64(&mut self) -> u64 {
        let block = self.counter / 4;
        let lane = (self.counter % 4) as usize;
        if !self.has_cache || self.cached_block != block {
            let digest = Sha256::new()
                .chain_update(b"emotiona-ga-rng-v2")
                .chain_update(self.seed)
                .chain_update(block.to_be_bytes())
                .finalize();
            for i in 0..4 {
                let offset = i * 8;
                self.words[i] = u64::from_be_bytes([
                    digest[offset],
                    digest[offset + 1],
                    digest[offset + 2],
                    digest[offset + 3],
                    digest[offset + 4],
                    digest[offset + 5],
                    digest[offset + 6],
                    digest[offset + 7],
                ]);
            }
            self.cached_block = block;
            self.has_cache = true;
        }
        self.counter += 1;
        self.words[lane]
    }

    /// Unbiased uniform integer in `0..bound`.
    pub fn gen_u64(&mut self, bound: u64) -> u64 {
        if bound <= 1 {
            return 0;
        }
        let threshold = (u64::MAX - bound + 1) % bound;
        loop {
            let value = self.next_u64();
            if value >= threshold {
                return value % bound;
            }
        }
    }

    pub fn gen_u32(&mut self, bound: u32) -> u32 {
        self.gen_u64(u64::from(bound)) as u32
    }

    pub fn gen_usize(&mut self, bound: usize) -> usize {
        self.gen_u64(bound as u64) as usize
    }

    pub fn gen_bool(&mut self, prob_ppm: u32) -> bool {
        if prob_ppm == 0 {
            return false;
        }
        if prob_ppm >= PPM {
            return true;
        }
        self.gen_u32(PPM) < prob_ppm
    }
}

/// Priority weights matching `apps/emotiona/studio/src/studio-preview/fit-ranking.ts`.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PriorityWeights {
    pub rtp: u32,
    pub hit: u32,
    pub edits: u32,
    pub diversity: u32,
}

impl PriorityWeights {
    pub const fn prioritize_rtp() -> Self {
        Self {
            rtp: 85,
            hit: 25,
            edits: 10,
            diversity: 10,
        }
    }

    pub const fn prioritize_edits() -> Self {
        Self {
            rtp: 10,
            hit: 5,
            edits: 90,
            diversity: 5,
        }
    }

    pub const fn prioritize_hit() -> Self {
        Self {
            rtp: 10,
            hit: 90,
            edits: 5,
            diversity: 5,
        }
    }

    pub const fn prioritize_diversity() -> Self {
        Self {
            rtp: 5,
            hit: 10,
            edits: 5,
            diversity: 95,
        }
    }

    pub fn active_total(&self, has_rtp: bool, has_hit: bool) -> u32 {
        (if has_rtp { self.rtp } else { 0 })
            + (if has_hit { self.hit } else { 0 })
            + self.edits
            + self.diversity
    }

    pub fn valid(&self, has_rtp: bool, has_hit: bool) -> bool {
        self.rtp <= 100
            && self.hit <= 100
            && self.edits <= 100
            && self.diversity <= 100
            && self.active_total(has_rtp, has_hit) > 0
    }
}

impl Default for PriorityWeights {
    fn default() -> Self {
        Self::prioritize_rtp()
    }
}

/// Exact reduced rational fitness loss matching `weightedFitLoss` in `fit-ranking.ts`.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ExactLoss {
    pub numerator: u128,
    pub denominator: u128,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ExactLossWire {
    numerator: String,
    denominator: String,
}

impl Serialize for ExactLoss {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        ExactLossWire {
            numerator: self.numerator.to_string(),
            denominator: self.denominator.to_string(),
        }
        .serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for ExactLoss {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let wire = ExactLossWire::deserialize(deserializer)?;
        let numerator: u128 = wire.numerator.parse().map_err(serde::de::Error::custom)?;
        let denominator: u128 = wire.denominator.parse().map_err(serde::de::Error::custom)?;
        if denominator == 0 {
            return Err(serde::de::Error::custom("zero denominator"));
        }
        Ok(Self::new(numerator, denominator))
    }
}

fn gcd_u128(mut a: u128, mut b: u128) -> u128 {
    while b != 0 {
        (a, b) = (b, a % b);
    }
    a
}

impl ExactLoss {
    pub fn new(numerator: u128, denominator: u128) -> Self {
        debug_assert!(denominator > 0);
        let g = gcd_u128(numerator, denominator);
        Self {
            numerator: numerator / g,
            denominator: denominator / g,
        }
    }

    pub fn zero() -> Self {
        Self {
            numerator: 0,
            denominator: 1,
        }
    }

    /// Compute exact rational weighted loss matching `fit-ranking.ts`:
    /// - `rtpLoss = |totalUnits / (rounds * wager) - targetRtp / 1e6| / (5 / 100)`
    /// - `hitLoss = |hits / rounds - targetHitPpm / 1e6| / (5 / 100)`
    /// - `editsLoss = edits / eligibleEdits`
    /// - `diversityLoss = max(0, 16 - distinctPayouts) / 16`
    ///
    /// Uses separate denominators for RTP (`ODDS_GAP_DENOM * rounds * wager`) and hit-rate
    /// (`ODDS_GAP_DENOM * rounds`) so alternate wagers never dilute hit-rate loss.
    pub fn compute(
        metrics: &Metrics,
        edits: usize,
        eligible_edits: usize,
        target_rtp: Option<Amount>,
        target_hit_ppm: Option<u32>,
        weights: PriorityWeights,
    ) -> Self {
        let rounds = u128::from(metrics.scored_rounds().max(1));
        let wager = u128::from(metrics.wager.0.max(1));
        let total_weight =
            u128::from(weights.active_total(target_rtp.is_some(), target_hit_ppm.is_some()));
        if total_weight == 0 {
            return Self::zero();
        }
        let hit_den = BigUint::from(rounds) * BigUint::from(ODDS_GAP_DENOM);
        let rtp_den = &hit_den * BigUint::from(wager);
        let mut acc = Ratio::new(BigUint::zero(), BigUint::from(1_u32));

        if let Some(target) = target_rtp
            && weights.rtp > 0
        {
            let term = if let Some(exact) = &metrics.exact_rtp {
                let actual_scaled = exact.numerator() * BigUint::from(PPM);
                let target_scaled = BigUint::from(target.0) * exact.denominator();
                let gap = if actual_scaled >= target_scaled {
                    actual_scaled - target_scaled
                } else {
                    target_scaled - actual_scaled
                };
                Ratio::new(
                    gap * BigUint::from(weights.rtp),
                    exact.denominator() * BigUint::from(ODDS_GAP_DENOM),
                )
            } else {
                let total_scaled = BigUint::from(metrics.total_units) * BigUint::from(PPM);
                let target_scaled =
                    BigUint::from(target.0) * BigUint::from(rounds) * BigUint::from(wager);
                let gap = if total_scaled >= target_scaled {
                    total_scaled - target_scaled
                } else {
                    target_scaled - total_scaled
                };
                Ratio::new(gap * BigUint::from(weights.rtp), rtp_den)
            };
            acc += term;
        }

        if let Some(target_hit) = target_hit_ppm
            && weights.hit > 0
        {
            let term = if let Some(exact) = &metrics.exact_hit_rate {
                let actual_scaled = exact.numerator() * BigUint::from(PPM);
                let target_scaled = BigUint::from(target_hit) * exact.denominator();
                let gap = if actual_scaled >= target_scaled {
                    actual_scaled - target_scaled
                } else {
                    target_scaled - actual_scaled
                };
                Ratio::new(
                    gap * BigUint::from(weights.hit),
                    exact.denominator() * BigUint::from(ODDS_GAP_DENOM),
                )
            } else {
                let gap = (u128::from(metrics.hits) * u128::from(PPM))
                    .abs_diff(u128::from(target_hit) * rounds);
                Ratio::new(BigUint::from(gap) * BigUint::from(weights.hit), hit_den)
            };
            acc += term;
        }

        if weights.edits > 0 && eligible_edits > 0 {
            let term = Ratio::new(
                BigUint::from(edits as u128 * u128::from(weights.edits)),
                BigUint::from(eligible_edits as u128),
            );
            acc += term;
        }

        if weights.diversity > 0 {
            let deficit = DIVERSITY_GOAL.saturating_sub(metrics.distinct_payouts);
            let term = Ratio::new(
                BigUint::from(deficit as u128 * u128::from(weights.diversity)),
                BigUint::from(DIVERSITY_GOAL as u128),
            );
            acc += term;
        }

        let weighted = acc / Ratio::new(BigUint::from(total_weight), BigUint::from(1_u32));
        let num = weighted.numer().to_u128().unwrap_or(u128::MAX);
        let den = weighted.denom().to_u128().unwrap_or(1).max(1);
        Self::new(num, den)
    }

    /// Loss scaled by 1,000,000 (rounded half-up) for compact UI telemetry charts.
    pub fn to_ppm(self) -> u64 {
        let scaled = Ratio::new(
            BigUint::from(self.numerator) * BigUint::from(PPM),
            BigUint::from(self.denominator),
        );
        let rounded = scaled.round().to_integer();
        rounded.to_u64().unwrap_or(u64::MAX)
    }

    /// True when `next` is a genuine `>= 2%` improvement over `previous`.
    pub fn is_breakthrough(previous: Self, next: Self) -> bool {
        if previous.numerator == 0 || next >= previous {
            return false;
        }
        // next * 100 <= previous * 98  <=>  next.num * prev.den * 100 <= prev.num * next.den * 98
        let lhs = BigUint::from(next.numerator) * BigUint::from(previous.denominator) * 100_u32;
        let rhs = BigUint::from(previous.numerator) * BigUint::from(next.denominator) * 98_u32;
        lhs <= rhs
    }
}

impl Ord for ExactLoss {
    fn cmp(&self, other: &Self) -> Ordering {
        if let (Some(lhs), Some(rhs)) = (
            self.numerator.checked_mul(other.denominator),
            other.numerator.checked_mul(self.denominator),
        ) {
            lhs.cmp(&rhs)
        } else {
            let lhs = BigUint::from(self.numerator) * BigUint::from(other.denominator);
            let rhs = BigUint::from(other.numerator) * BigUint::from(self.denominator);
            lhs.cmp(&rhs)
        }
    }
}

impl PartialOrd for ExactLoss {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum GeneticPreset {
    Quick,
    #[default]
    Standard,
    Deep,
    UntilTarget,
    Custom,
}

/// Optional stopping threshold for `UntilTarget` evolution mode.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TargetStopConfig {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rtp_tolerance_ppm: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hit_tolerance_ppm: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confirm_rounds: Option<u32>,
}

impl TargetStopConfig {
    pub fn confirm_rounds(&self) -> u32 {
        self.confirm_rounds.unwrap_or(DEFAULT_CONFIRM_ROUNDS)
    }

    pub fn valid(&self, has_target_rtp: bool, has_target_hit: bool) -> bool {
        let any_metric = self.rtp_tolerance_ppm.is_some() || self.hit_tolerance_ppm.is_some();
        let rtp_ok = self.rtp_tolerance_ppm.is_none_or(|tol| {
            has_target_rtp && (MIN_RTP_TOLERANCE_PPM..=MAX_TOLERANCE_PPM).contains(&tol)
        });
        let hit_ok = self.hit_tolerance_ppm.is_none_or(|tol| {
            has_target_hit && (MIN_HIT_TOLERANCE_PPM..=MAX_TOLERANCE_PPM).contains(&tol)
        });
        let confirm_ok = self
            .confirm_rounds
            .is_none_or(|rounds| (MIN_CONFIRM_ROUNDS..=MAX_CONFIRM_ROUNDS).contains(&rounds));
        any_metric && rtp_ok && hit_ok && confirm_ok
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GeneticConfig {
    #[serde(default)]
    pub preset: GeneticPreset,
    pub generations: u32,
    pub population_size: u32,
    pub training_rounds: u32,
    pub holdout_rounds: u32,
    pub holdout_top_k: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub elitism_count: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tournament_size: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub crossover_rate_ppm: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mutation_rate_ppm: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_stop: Option<TargetStopConfig>,
}

impl GeneticConfig {
    pub const fn quick() -> Self {
        Self {
            preset: GeneticPreset::Quick,
            generations: 16,
            population_size: 16,
            training_rounds: 256,
            holdout_rounds: 8_192,
            holdout_top_k: 8,
            elitism_count: None,
            tournament_size: None,
            crossover_rate_ppm: None,
            mutation_rate_ppm: None,
            target_stop: None,
        }
    }

    pub const fn standard() -> Self {
        Self {
            preset: GeneticPreset::Standard,
            generations: 24,
            population_size: 24,
            training_rounds: 512,
            holdout_rounds: 16_384,
            holdout_top_k: 8,
            elitism_count: None,
            tournament_size: None,
            crossover_rate_ppm: None,
            mutation_rate_ppm: None,
            target_stop: None,
        }
    }

    pub const fn deep() -> Self {
        Self {
            preset: GeneticPreset::Deep,
            generations: 40,
            population_size: 32,
            training_rounds: 1_024,
            holdout_rounds: 16_384,
            holdout_top_k: 8,
            elitism_count: None,
            tournament_size: None,
            crossover_rate_ppm: None,
            mutation_rate_ppm: None,
            target_stop: None,
        }
    }

    pub const fn until_target() -> Self {
        Self {
            preset: GeneticPreset::UntilTarget,
            generations: DEFAULT_UNTIL_TARGET_GENERATIONS,
            population_size: 24,
            training_rounds: 512,
            holdout_rounds: 16_384,
            holdout_top_k: 8,
            elitism_count: None,
            tournament_size: None,
            crossover_rate_ppm: None,
            mutation_rate_ppm: None,
            target_stop: Some(TargetStopConfig {
                rtp_tolerance_ppm: Some(DEFAULT_RTP_TOLERANCE_PPM),
                hit_tolerance_ppm: Some(DEFAULT_HIT_TOLERANCE_PPM),
                confirm_rounds: Some(DEFAULT_CONFIRM_ROUNDS),
            }),
        }
    }

    pub fn elitism(&self) -> usize {
        self.elitism_count
            .unwrap_or_else(|| (self.population_size / 6).clamp(2, 4)) as usize
    }

    pub fn tournament(&self) -> usize {
        self.tournament_size.unwrap_or(3) as usize
    }

    pub fn crossover_rate_ppm(&self) -> u32 {
        self.crossover_rate_ppm.unwrap_or(750_000)
    }

    pub fn mutation_rate_ppm(&self) -> u32 {
        self.mutation_rate_ppm.unwrap_or(350_000)
    }

    fn valid_with_targets(&self, has_target_rtp: bool, has_target_hit: bool) -> bool {
        let max_gens = if self.target_stop.is_some() {
            MAX_UNTIL_TARGET_GENERATIONS
        } else {
            MAX_GENERATIONS
        };
        (1..=max_gens).contains(&self.generations)
            && (MIN_POPULATION..=MAX_POPULATION).contains(&self.population_size)
            && (MIN_TRAINING_ROUNDS..=MAX_TRAINING_ROUNDS).contains(&self.training_rounds)
            && (MIN_HOLDOUT_ROUNDS..=MAX_HOLDOUT_ROUNDS).contains(&self.holdout_rounds)
            && (1..=MAX_HOLDOUT_TOP_K).contains(&self.holdout_top_k)
            && self
                .elitism_count
                .is_none_or(|e| (1..=(self.population_size / 2).max(1)).contains(&e))
            && self.tournament_size.is_none_or(|t| (2..=6).contains(&t))
            && self.crossover_rate_ppm.is_none_or(|r| r <= PPM)
            && self.mutation_rate_ppm.is_none_or(|r| r <= PPM)
            && self
                .target_stop
                .is_none_or(|ts| ts.valid(has_target_rtp, has_target_hit))
    }
}

impl Default for GeneticConfig {
    fn default() -> Self {
        Self::standard()
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GeneticSettings {
    #[serde(default)]
    pub config: GeneticConfig,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_seconds: Option<u32>,
    pub sample_seed: Seed,
    pub cap: Amount,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_rtp: Option<Amount>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_hit_ppm: Option<u32>,
    #[serde(default)]
    pub priority: PriorityWeights,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_weights: Option<WeightGeneSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feature_weights: Option<WeightGeneSpec>,
    #[serde(default)]
    pub strip_arrangements: Vec<StripArrangementBounds>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rule_awards: Vec<RuleAwardBounds>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rule_award_ties: Vec<Vec<RuleAwardKey>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rule_award_order: Vec<[RuleAwardKey; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grid_refill_weights: Option<WeightGeneSpec>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub grid_collect_weights: Vec<GridCollectWeightsSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub free_spins_rules: Option<FreeSpinsRuleBounds>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mirror_feature_source: Option<bool>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub inherited_from_base: BTreeMap<String, ModeInheritanceFlags>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub mode_genes: BTreeMap<String, ModeGeneSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wager_cost: Option<AmountBounds>,
    #[serde(default)]
    pub constraints: Constraints,
}

impl GeneticSettings {
    pub fn valid(&self) -> bool {
        self.valid_for_policy(None)
    }

    pub fn valid_for_policy(&self, policy: Option<MaximumReturnPolicy>) -> bool {
        self.valid_for_policy_and_wager(policy, BASE_WAGER)
    }

    pub fn valid_for_snapshot(&self, source: &ResolvedSnapshot) -> bool {
        (self.wager_cost.is_none() || source.wager_mode().is_some())
            && self.valid_for_policy_and_wager(source.maximum_return_policy(), source.wager())
    }

    pub fn valid_for_policy_and_wager(
        &self,
        policy: Option<MaximumReturnPolicy>,
        wager: Amount,
    ) -> bool {
        let c = &self.constraints;
        let is_natural_limit = policy.is_some_and(|p| p.kind == PolicyKind::NaturalLimit);
        let max_allowed = if is_natural_limit {
            Amount(u64::MAX)
        } else {
            self.cap
        };
        let wager_u128 = u128::from(wager.0);
        let cap_ppm_u128 = u128::from(self.cap.0) * u128::from(PPM);
        let rtp_within_cap =
            |rtp: Amount| is_natural_limit || u128::from(rtp.0) * wager_u128 <= cap_ppm_u128;
        let max_secs_limit = if self.config.target_stop.is_some() {
            MAX_UNTIL_TARGET_SECONDS
        } else {
            300
        };
        self.config
            .valid_with_targets(self.target_rtp.is_some(), self.target_hit_ppm.is_some())
            && self
                .max_seconds
                .is_none_or(|seconds| (1..=max_secs_limit).contains(&seconds))
            && self.cap.0 > 0
            && wager.0 > 0
            && (self.target_rtp.is_some() || self.target_hit_ppm.is_some())
            && self.target_hit_ppm.is_none_or(|hit| hit <= PPM)
            && self
                .priority
                .valid(self.target_rtp.is_some(), self.target_hit_ppm.is_some())
            && self.awards.len() <= MAX_V2_AWARDS
            && self.counts.len() <= MAX_V2_COUNTS
            && self.ties.len() <= MAX_V2_TIES
            && self.ties.iter().map(Vec::len).sum::<usize>() <= MAX_V2_AWARDS * 2
            && self.award_order.len() <= MAX_V2_AWARD_ORDER
            && self.stop_locks.len() <= composed::MAX_REELS * 4096
            && self.count_locks.len() <= composed::MAX_REELS * 128
            && self.inherited_from_base.len() <= composed::MAX_FEATURES
            && self.inherited_from_base.keys().all(|k| valid_id(k))
            && self.mode_genes.len() <= composed::MAX_FEATURES
            && self
                .mode_genes
                .iter()
                .all(|(k, v)| valid_id(k) && v.valid_limits())
            && self.wager_cost.is_none_or(|b| {
                b.min >= BASE_WAGER
                    && b.max <= MAX_WAGER_COST
                    && b.min <= b.max
                    && b.increment.0 > 0
            })
            && self
                .base_weights
                .as_ref()
                .is_none_or(|w| w.bounds.len() <= MAX_V2_WEIGHTS)
            && self
                .feature_weights
                .as_ref()
                .is_none_or(|w| w.bounds.len() <= MAX_V2_WEIGHTS)
            && self.strip_arrangements.len() <= MAX_V2_ARRANGEMENTS
            && self.rule_awards.len() <= MAX_V2_RULE_AWARDS
            && self.rule_award_ties.len() <= MAX_V2_TIES
            && self.rule_award_ties.iter().map(Vec::len).sum::<usize>() <= MAX_V2_RULE_AWARDS * 2
            && self.rule_award_order.len() <= MAX_V2_AWARD_ORDER
            && self
                .grid_refill_weights
                .as_ref()
                .is_none_or(|w| w.bounds.len() <= MAX_V2_WEIGHTS)
            && self.grid_collect_weights.len() <= MAX_V2_COLLECT_ACTIONS
            && self
                .grid_collect_weights
                .iter()
                .all(|c| c.bounds.len() <= 8 && c.baseline.len() <= 8)
            && c.min_rtp
                .is_none_or(|min| c.max_rtp.is_none_or(|max| min <= max) && rtp_within_cap(min))
            && c.max_rtp.is_none_or(rtp_within_cap)
            && c.min_hit_ppm.unwrap_or(0) <= c.max_hit_ppm.unwrap_or(PPM)
            && c.max_hit_ppm.is_none_or(|hit| hit <= PPM)
            && c.required_payouts.len() <= 32
            && c.required_payouts
                .iter()
                .all(|payout| *payout <= max_allowed)
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum IndividualOrigin {
    Baseline,
    Seeded,
    Elite,
    Crossover,
    Mutation,
    Immigrant,
}

/// Nominal 95% confidence bounds from independent holdout verification (in ppm).
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HoldoutConfidence {
    pub rtp_low_ppm: u64,
    pub rtp_high_ppm: u64,
    pub rtp_se_ppm: u64,
    pub hit_low_ppm: u32,
    pub hit_high_ppm: u32,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PopulationPoint {
    pub snapshot_hash: String,
    pub rtp_ppm: u64,
    pub hit_ppm: u32,
    pub loss_ppm: u64,
    pub edit_count: u32,
    pub distinct_payouts: usize,
    pub origin: IndividualOrigin,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_rtp_ppm: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_hit_ppm: Option<u32>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationSnapshot {
    pub generation: u32,
    pub best_snapshot_hash: String,
    pub best_loss: ExactLoss,
    pub best_loss_ppm: u64,
    pub median_loss_ppm: u64,
    pub p25_loss_ppm: u64,
    pub p75_loss_ppm: u64,
    pub worst_loss_ppm: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub best_metrics: Option<Metrics>,
    pub best_edits: GeneticEdits,
    pub is_breakthrough: bool,
    pub population: Vec<PopulationPoint>,
    pub rejected_count: u32,
    pub rejections: BTreeMap<Rejection, u32>,
    pub unique_evaluated: u32,
    pub total_evaluated: u32,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneticCandidate {
    pub snapshot_hash: String,
    pub genome: CompactGenome,
    pub edits: GeneticEdits,
    pub edit_count: u32,
    pub first_generation: u32,
    pub origin: IndividualOrigin,
    pub training_metrics: Metrics,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub holdout_metrics: Option<Metrics>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub holdout_confidence: Option<HoldoutConfidence>,
    pub training_loss: ExactLoss,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub holdout_loss: Option<ExactLoss>,
}

impl GeneticCandidate {
    pub fn effective_metrics(&self) -> &Metrics {
        self.holdout_metrics
            .as_ref()
            .unwrap_or(&self.training_metrics)
    }

    pub fn effective_loss(&self) -> ExactLoss {
        self.holdout_loss.unwrap_or(self.training_loss)
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct PopulationMember {
    genome: CompactGenome,
    snapshot_hash: String,
    origin: IndividualOrigin,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    parent_rtp_ppm: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    parent_hit_ppm: Option<u32>,
    loss: ExactLoss,
    rtp_ppm: u64,
    hit_ppm: u32,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct CachedEval {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    metrics: Option<Metrics>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rejection: Option<Rejection>,
}

/// Latest confirmation-funnel telemetry for `UntilTarget` runs.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmationStatus {
    pub checks: u32,
    pub generation: u32,
    pub rounds_checked: u32,
    pub rtp_ppm: u64,
    pub hit_ppm: u32,
    pub passed: bool,
    pub training_epoch: u32,
    pub training_rounds: u32,
}

fn is_zero_u32(value: &u32) -> bool {
    *value == 0
}

fn is_false(value: &bool) -> bool {
    !*value
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneticCheckpoint {
    pub version: u8,
    pub completed_steps: u32,
    pub rng_counter: u64,
    current_population: Vec<PopulationMember>,
    archive: BTreeMap<String, GeneticCandidate>,
    eval_cache: BTreeMap<String, CachedEval>,
    pub generations: Vec<GenerationSnapshot>,
    pub baseline_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub baseline_training_metrics: Option<Metrics>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub baseline_holdout_metrics: Option<Metrics>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub baseline_holdout_confidence: Option<HoldoutConfidence>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub holdout_verified: Vec<GeneticCandidate>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    best_loss_so_far: Option<ExactLoss>,
    pub total_rejections: BTreeMap<Rejection, u32>,
    pub total_evaluated: u32,
    pub unique_evaluated: u32,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub generations_completed: u32,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    stagnation_gens: u32,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub training_epoch: u32,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub fine_tune_rounds: u32,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub confirm_checks: u32,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    last_check_gen: u32,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    checked_hashes: Vec<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    screened_archive: BTreeMap<String, GeneticCandidate>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    confirmed_winner: Option<GeneticCandidate>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_confirmation: Option<ConfirmationStatus>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub target_reached: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub holdout_completed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop_reason_override: Option<StopReason>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    training_cv_enabled: Option<bool>,
}

impl GeneticCheckpoint {
    pub fn is_training_cv_enabled(&self) -> bool {
        self.training_cv_enabled == Some(true)
    }

    pub fn is_compatible(&self, cursor: u32, baseline_hash: &str) -> bool {
        self.version == CHECKPOINT_VERSION
            && self.completed_steps == cursor
            && self.baseline_hash == baseline_hash
    }

    pub fn completed_generation_count(&self) -> u32 {
        if self.generations_completed > 0 {
            self.generations_completed
        } else {
            self.generations.len().saturating_sub(1) as u32
        }
    }

    /// Closest holdout-screened `(rtp_ppm, hit_ppm)` discovered so far in `UntilTarget` mode.
    pub fn best_screened_summary(&self) -> Option<(u64, u32)> {
        let best = self.confirmed_winner.as_ref().or_else(|| {
            self.screened_archive.values().min_by(|a, b| {
                a.effective_loss()
                    .cmp(&b.effective_loss())
                    .then_with(|| a.snapshot_hash.cmp(&b.snapshot_hash))
            })
        })?;
        let m = best.effective_metrics();
        Some((metrics_rtp_ppm(m), metrics_hit_ppm(m)))
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneticReport {
    pub version: u8,
    pub driver: String,
    pub snapshot_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_hash: Option<String>,
    pub method: Method,
    pub support: GeneSupport,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub maximum_return_policy: Option<MaximumReturnPolicy>,
    pub training_rounds: usize,
    pub holdout_rounds: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confirm_rounds: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_stop: Option<TargetStopConfig>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confirmation_checks: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub training_epoch: Option<u32>,
    pub total_generations: u32,
    pub generations_completed: u32,
    pub population_size: u32,
    pub eligible_edits: usize,
    pub priority: PriorityWeights,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_seconds: Option<u32>,
    pub total_evaluated: u32,
    pub unique_evaluated: u32,
    pub holdout_verified: bool,
    pub stop_reason: StopReason,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub baseline_metrics: Option<Metrics>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub baseline_training_metrics: Option<Metrics>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub baseline_holdout_metrics: Option<Metrics>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub baseline_holdout_confidence: Option<HoldoutConfidence>,
    pub ranked: Vec<GeneticCandidate>,
    pub rejections: BTreeMap<Rejection, u32>,
    pub generations: Vec<GenerationSnapshot>,
}

enum EvalPlan {
    ExactClassic { stops: Vec<[u32; 5]> },
    ExactRoundCounter,
    SampledClassicFixedStops { stops: Vec<[u32; 5]> },
    SampledSeeds { seeds: Vec<Seed> },
}

pub struct GeneticSearch<'a> {
    source: &'a ResolvedSnapshot,
    settings: &'a GeneticSettings,
    space: GeneSpace<'a>,
    eval_plan: EvalPlan,
    exact: bool,
}

pub fn derive_seeds(domain: &[u8], sample_seed: Seed, count: u32) -> Vec<Seed> {
    (0..count)
        .map(|index| {
            Sha256::new()
                .chain_update(domain)
                .chain_update(sample_seed)
                .chain_update(index.to_be_bytes())
                .finalize()
                .into()
        })
        .collect()
}

impl<'a> GeneticSearch<'a> {
    pub fn new(source: &'a ResolvedSnapshot, settings: &'a GeneticSettings) -> Option<Self> {
        if !settings.valid_for_snapshot(source) {
            return None;
        }
        let space = GeneSpace::new(source, settings)?;
        let definition = &source.snapshot().definition;
        let version = source.snapshot().evaluator_version;
        let is_pure_classic_cyclic = version == lines::LINES_EVALUATOR_VERSION
            && definition.independent_weights.is_none()
            && source.win_rules().is_none()
            && source.free_spins().is_none()
            && source.grid_effects().is_none();

        let (eval_plan, exact) = if source.has_round_counter() {
            let analysis = source
                .composed()?
                .try_round_counter_analysis()
                .ok()
                .flatten()?;
            if analysis.validate_cap(Some(settings.cap)).is_err() {
                return None;
            }
            (EvalPlan::ExactRoundCounter, true)
        } else if is_pure_classic_cyclic && settings.strip_arrangements.is_empty() {
            let lengths = definition
                .strips
                .each_ref()
                .map(|strip| NonZeroU32::new(strip.len() as u32).expect("validated strip lengths"));
            let combinations = lengths.iter().try_fold(1_u64, |acc, length| {
                acc.checked_mul(u64::from(length.get()))
            });
            let paths = definition.lines.len().max(1) as u64;
            let exact_cap = MAX_EXACT_STOPS.min(MAX_PATH_CHECKS / paths);
            if let Some(combinations) = combinations
                && combinations <= exact_cap
            {
                let stops = (0..combinations)
                    .map(|mut index| {
                        let mut tuple = [0; 5];
                        for (stop, length) in tuple.iter_mut().zip(lengths).rev() {
                            *stop = (index % u64::from(length.get())) as u32;
                            index /= u64::from(length.get());
                        }
                        tuple
                    })
                    .collect();
                (EvalPlan::ExactClassic { stops }, true)
            } else {
                let seeds = derive_seeds(
                    b"emotiona-ga-train-v2",
                    settings.sample_seed,
                    settings.config.training_rounds,
                );
                let mut stops = Vec::with_capacity(seeds.len());
                for seed in seeds {
                    let mut stream = DrawStream::new(source.stream_version(), seed).ok()?;
                    let mut tuple = [0; 5];
                    for (stop, length) in tuple.iter_mut().zip(lengths) {
                        *stop = stream.draw(length).ok()?.value;
                    }
                    stops.push(tuple);
                }
                (EvalPlan::SampledClassicFixedStops { stops }, false)
            }
        } else {
            let seeds = derive_seeds(
                b"emotiona-ga-train-v2",
                settings.sample_seed,
                settings.config.training_rounds,
            );
            (EvalPlan::SampledSeeds { seeds }, false)
        };

        Some(Self {
            source,
            settings,
            space,
            eval_plan,
            exact,
        })
    }

    pub fn space(&self) -> &GeneSpace<'a> {
        &self.space
    }

    /// Maximum archive entries retained in checkpoints (128 for normal genomes,
    /// scaled down to at least 32 for very high-dimensional genomes to bound storage).
    pub fn archive_limit(&self) -> usize {
        (8_192 / self.space.eligible_edits().max(1)).clamp(32, ARCHIVE_LIMIT)
    }

    pub fn method(&self) -> Method {
        if self.exact {
            Method::Exact
        } else {
            Method::Sampled
        }
    }

    pub fn training_rounds(&self) -> usize {
        match &self.eval_plan {
            EvalPlan::ExactClassic { stops } | EvalPlan::SampledClassicFixedStops { stops } => {
                stops.len()
            }
            EvalPlan::ExactRoundCounter => self
                .source
                .composed()
                .and_then(|c| c.try_round_counter_analysis().ok().flatten())
                .map_or(0, |a| a.total_combinations as usize),
            EvalPlan::SampledSeeds { seeds } => seeds.len(),
        }
    }

    pub fn is_until_target(&self) -> bool {
        self.settings.config.target_stop.is_some()
    }

    pub fn target_stop(&self) -> Option<TargetStopConfig> {
        self.settings.config.target_stop
    }

    pub fn confirm_rounds(&self) -> usize {
        if self.exact || !self.space.has_adjustable_genes() {
            0
        } else {
            self.settings
                .config
                .target_stop
                .map_or(0, |ts| ts.confirm_rounds() as usize)
        }
    }

    pub fn holdout_rounds(&self) -> usize {
        if self.exact || !self.space.has_adjustable_genes() {
            0
        } else {
            self.settings.config.holdout_rounds as usize
        }
    }

    pub fn total_generations(&self) -> u32 {
        if self.space.has_adjustable_genes() {
            self.settings.config.generations
        } else {
            0
        }
    }

    pub fn holdout_steps(&self) -> u32 {
        u32::from(!self.exact && self.space.has_adjustable_genes())
    }

    /// Total worker steps: Gen 0 + `total_generations` evolved generations + `holdout_steps`.
    pub fn total_steps(&self) -> u32 {
        self.total_generations() + 1 + self.holdout_steps()
    }

    pub fn is_complete(&self, state: &GeneticCheckpoint) -> bool {
        if !self.is_until_target() {
            return state.completed_steps >= self.total_steps();
        }
        if !self.space.has_adjustable_genes() {
            return state.completed_steps >= 1;
        }
        if self.exact {
            state.target_reached
                || state.stop_reason_override.is_some()
                || state.completed_steps >= self.total_steps()
        } else {
            state.holdout_completed || state.completed_steps >= self.total_steps()
        }
    }

    pub fn snapshot_for(
        &self,
        genome: &CompactGenome,
    ) -> Result<(ResolvedSnapshot, GeneticEdits), Rejection> {
        self.space.snapshot_for(genome)
    }

    pub fn initial_checkpoint(&self) -> GeneticCheckpoint {
        GeneticCheckpoint {
            version: CHECKPOINT_VERSION,
            completed_steps: 0,
            rng_counter: 0,
            current_population: Vec::new(),
            archive: BTreeMap::new(),
            eval_cache: BTreeMap::new(),
            generations: Vec::new(),
            baseline_hash: self.source.math_hash().to_owned(),
            baseline_training_metrics: None,
            baseline_holdout_metrics: None,
            baseline_holdout_confidence: None,
            holdout_verified: Vec::new(),
            best_loss_so_far: None,
            total_rejections: BTreeMap::new(),
            total_evaluated: 0,
            unique_evaluated: 0,
            generations_completed: 0,
            stagnation_gens: 0,
            training_epoch: 0,
            fine_tune_rounds: 0,
            confirm_checks: 0,
            last_check_gen: 0,
            checked_hashes: Vec::new(),
            screened_archive: BTreeMap::new(),
            confirmed_winner: None,
            last_confirmation: None,
            target_reached: false,
            holdout_completed: false,
            stop_reason_override: None,
            training_cv_enabled: None,
        }
    }

    /// Advance the deterministic GA by exactly one step (one generation, or the final holdout pass).
    /// Returns `true` if a step was executed, `false` if already complete.
    pub fn step(&self, state: &mut GeneticCheckpoint) -> bool {
        self.step_with_pool(state, &ComputePool::single_threaded())
    }

    /// Same as [`Self::step`], evaluating on `pool` with byte-identical results.
    pub fn step_with_pool(&self, state: &mut GeneticCheckpoint, pool: &ComputePool) -> bool {
        if self.is_complete(state) {
            return false;
        }
        if !self.is_until_target() {
            let gen_steps = self.total_generations() + 1;
            if state.completed_steps < gen_steps {
                let generation = state.completed_steps;
                self.run_generation(state, generation, pool);
            } else {
                self.run_holdout(state, pool);
                state.holdout_completed = true;
            }
            state.completed_steps += 1;
            return true;
        }

        if !self.space.has_adjustable_genes() {
            self.run_generation(state, 0, pool);
            state.completed_steps += 1;
            state.holdout_completed = true;
            return true;
        }

        if state.target_reached {
            self.run_holdout(state, pool);
            state.holdout_completed = true;
            state.stop_reason_override = Some(StopReason::TargetReached);
            state.completed_steps = (state.completed_steps + 1).min(self.total_steps());
            return true;
        }

        let gen_steps = self.total_generations() + 1;
        if state.completed_steps < gen_steps {
            let generation = state.completed_steps;
            self.run_generation(state, generation, pool);
            self.evaluate_target_stop(state, generation, pool);
            compact_checkpoint(state);
            state.completed_steps += 1;
            if self.exact && !state.target_reached && state.completed_steps >= gen_steps {
                state.stop_reason_override = Some(StopReason::SafetyLimit);
                state.holdout_completed = true;
            }
            true
        } else {
            self.run_holdout(state, pool);
            state.holdout_completed = true;
            state.stop_reason_override = Some(StopReason::SafetyLimit);
            state.completed_steps = (state.completed_steps + 1).min(self.total_steps());
            true
        }
    }

    /// Gracefully finalize an `UntilTarget` run early (user `Stop & verify`, heartbeat timeout,
    /// or soft wall-clock safety cap), running final holdout verification on the current archive.
    pub fn finalize_early(&self, state: &mut GeneticCheckpoint, reason: StopReason) -> bool {
        self.finalize_early_with_pool(state, reason, &ComputePool::single_threaded())
    }

    /// Same as [`Self::finalize_early`], evaluating on `pool` with byte-identical results.
    pub fn finalize_early_with_pool(
        &self,
        state: &mut GeneticCheckpoint,
        reason: StopReason,
        pool: &ComputePool,
    ) -> bool {
        if self.is_complete(state) {
            return false;
        }
        if state.completed_steps == 0 {
            self.run_generation(state, 0, pool);
            state.completed_steps += 1;
        }
        if !self.exact && self.space.has_adjustable_genes() && !state.holdout_completed {
            self.run_holdout(state, pool);
            state.completed_steps = (state.completed_steps + 1).min(self.total_steps());
        }
        state.holdout_completed = true;
        state.stop_reason_override = Some(if !self.space.has_adjustable_genes() {
            StopReason::NoAdjustableParameters
        } else if state.target_reached {
            StopReason::TargetReached
        } else {
            reason
        });
        true
    }

    /// Run all steps to completion without intermediate persistence.
    pub fn run_all(&self) -> GeneticCheckpoint {
        self.run_all_with_pool(&ComputePool::single_threaded())
    }

    /// Same as [`Self::run_all`], evaluating on `pool` with byte-identical results.
    pub fn run_all_with_pool(&self, pool: &ComputePool) -> GeneticCheckpoint {
        let mut state = self.initial_checkpoint();
        while self.step_with_pool(&mut state, pool) {}
        state
    }

    pub fn report(
        &self,
        state: &GeneticCheckpoint,
        target_hash: Option<String>,
        timed_out: bool,
    ) -> GeneticReport {
        let holdout_attempted = self.holdout_steps() > 0
            && (state.holdout_completed || state.completed_steps >= self.total_steps());
        let holdout_done = holdout_attempted && !state.holdout_verified.is_empty();
        let ranked = if holdout_attempted {
            state.holdout_verified.clone()
        } else {
            let mut list: Vec<GeneticCandidate> = state.archive.values().cloned().collect();
            list.sort_by(|a, b| {
                a.effective_loss()
                    .cmp(&b.effective_loss())
                    .then_with(|| a.snapshot_hash.cmp(&b.snapshot_hash))
            });
            list
        };
        let baseline_metrics = if holdout_done {
            state
                .baseline_holdout_metrics
                .clone()
                .or_else(|| state.baseline_training_metrics.clone())
        } else {
            state.baseline_training_metrics.clone()
        };
        let baseline_holdout_metrics = if holdout_attempted && !holdout_done {
            state.baseline_holdout_metrics.clone()
        } else {
            None
        };
        let baseline_holdout_confidence = if holdout_done {
            state.baseline_holdout_confidence
        } else {
            None
        };
        let stop_reason = if let Some(override_reason) = state.stop_reason_override {
            override_reason
        } else if timed_out {
            StopReason::TimeLimit
        } else if !self.space.has_adjustable_genes() {
            StopReason::NoAdjustableParameters
        } else if state.target_reached {
            StopReason::TargetReached
        } else {
            StopReason::IterationLimit
        };
        let generations_completed = state.completed_generation_count();
        let is_until = self.is_until_target();
        GeneticReport {
            version: 2,
            driver: DRIVER_V2.to_owned(),
            snapshot_hash: self.source.math_hash().to_owned(),
            target_hash,
            method: self.method(),
            support: self.space.support(),
            maximum_return_policy: self.source.maximum_return_policy(),
            training_rounds: self.training_rounds(),
            holdout_rounds: self.holdout_rounds(),
            confirm_rounds: is_until.then(|| self.confirm_rounds()).filter(|&r| r > 0),
            target_stop: self.settings.config.target_stop,
            confirmation_checks: is_until.then_some(state.confirm_checks),
            training_epoch: (is_until && state.training_epoch > 0).then_some(state.training_epoch),
            total_generations: self.total_generations(),
            generations_completed,
            population_size: self.settings.config.population_size,
            eligible_edits: self.space.eligible_edits(),
            priority: self.settings.priority,
            max_seconds: self.settings.max_seconds,
            total_evaluated: state.total_evaluated,
            unique_evaluated: state.unique_evaluated,
            holdout_verified: holdout_done,
            stop_reason,
            baseline_metrics,
            baseline_training_metrics: state.baseline_training_metrics.clone(),
            baseline_holdout_metrics,
            baseline_holdout_confidence,
            ranked,
            rejections: state.total_rejections.clone(),
            generations: state.generations.clone(),
        }
    }

    fn active_training_plan(&self, state: &GeneticCheckpoint) -> Option<EvalPlan> {
        if self.exact || (state.training_epoch == 0 && state.fine_tune_rounds == 0) {
            return None;
        }
        let count = if state.fine_tune_rounds > 0 {
            state.fine_tune_rounds
        } else {
            self.settings.config.training_rounds
        };
        let mut domain = Vec::with_capacity(32);
        domain.extend_from_slice(b"emotiona-ga-train-v2-ep");
        domain.extend_from_slice(&state.training_epoch.to_be_bytes());
        let seeds = derive_seeds(&domain, self.settings.sample_seed, count);
        match &self.eval_plan {
            EvalPlan::SampledClassicFixedStops { .. } => {
                let definition = &self.source.snapshot().definition;
                let lengths = definition.strips.each_ref().map(|strip| {
                    NonZeroU32::new(strip.len() as u32).expect("validated strip lengths")
                });
                let mut stops = Vec::with_capacity(seeds.len());
                for seed in seeds {
                    let mut stream = DrawStream::new(self.source.stream_version(), seed).ok()?;
                    let mut tuple = [0; 5];
                    for (stop, length) in tuple.iter_mut().zip(lengths) {
                        *stop = stream.draw(length).ok()?.value;
                    }
                    stops.push(tuple);
                }
                Some(EvalPlan::SampledClassicFixedStops { stops })
            }
            EvalPlan::SampledSeeds { .. } => Some(EvalPlan::SampledSeeds { seeds }),
            EvalPlan::ExactClassic { .. } | EvalPlan::ExactRoundCounter => None,
        }
    }

    fn run_generation(&self, state: &mut GeneticCheckpoint, generation: u32, pool: &ComputePool) {
        let mut rng = DeterministicRng::from_counter(self.settings.sample_seed, state.rng_counter);
        let pop_size = if !self.space.has_adjustable_genes() {
            1
        } else {
            self.settings.config.population_size as usize
        };
        let dynamic_plan = self.active_training_plan(state);
        let eval_plan = dynamic_plan.as_ref().unwrap_or(&self.eval_plan);

        // Decide once per search (on Gen 0 baseline) whether conditional-expectation
        // training is active so every candidate in the search is ranked with the same estimator.
        // Reuse the Gen 0 baseline probe result directly in `eval_cache` when enabled.
        let use_cv = match state.training_cv_enabled {
            Some(flag) => flag,
            None => {
                let enable = match eval_plan {
                    EvalPlan::SampledSeeds { seeds }
                        if self.settings.constraints.required_payouts.is_empty()
                            && self
                                .source
                                .composed()
                                .is_some_and(|c| !c.features.is_empty() && !c.is_buy_bonus()) =>
                    {
                        if let Some((metrics, payouts)) = measure_composed_training_cv_with_pool(
                            self.source,
                            seeds,
                            self.settings.cap,
                            pool,
                        ) {
                            let rejection = self.check_constraints(&metrics, &payouts);
                            state.eval_cache.insert(
                                self.source.math_hash().to_owned(),
                                CachedEval {
                                    metrics: Some(metrics),
                                    rejection,
                                },
                            );
                            state.unique_evaluated += 1;
                            true
                        } else {
                            false
                        }
                    }
                    _ => false,
                };
                state.training_cv_enabled = Some(enable);
                enable
            }
        };

        let restarted = self.is_until_target()
            && generation > 0
            && state.stagnation_gens >= STAGNATION_RESTART_GENS;
        let proposals: Vec<(CompactGenome, IndividualOrigin, Option<u64>, Option<u32>)> =
            if generation == 0 {
                self.propose_gen0(pop_size, &mut rng)
            } else {
                self.propose_evolved(state, generation, pop_size, restarted, &mut rng)
            };
        if restarted {
            state.stagnation_gens = 0;
        }

        let mut next_population: Vec<PopulationMember> = Vec::with_capacity(proposals.len());
        let mut pop_points: Vec<PopulationPoint> = Vec::with_capacity(proposals.len());
        let mut gen_rejections: BTreeMap<Rejection, u32> = BTreeMap::new();
        let mut gen_rejected_count = 0_u32;

        // Resolve and evaluate ahead in parallel, then commit strictly in proposal order.
        let resolved =
            pool.par_map_ordered(&proposals, |(genome, ..)| self.space.snapshot_for(genome));
        let mut queued: BTreeSet<&str> = BTreeSet::new();
        let uncached: Vec<&ResolvedSnapshot> = resolved
            .iter()
            .flatten()
            .map(|(snapshot, _)| snapshot)
            .filter(|snapshot| {
                let hash = snapshot.math_hash();
                !state.eval_cache.contains_key(hash) && queued.insert(hash)
            })
            .collect();
        let evaluated = map_candidates(pool, &uncached, |snapshot, seed_pool| {
            self.evaluate_training(snapshot, eval_plan, use_cv, seed_pool)
        });
        let mut fresh: BTreeMap<String, CachedEval> = uncached
            .iter()
            .map(|snapshot| snapshot.math_hash().to_owned())
            .zip(evaluated)
            .collect();

        for ((genome, origin, parent_rtp_ppm, parent_hit_ppm), resolution) in
            proposals.into_iter().zip(resolved)
        {
            state.total_evaluated += 1;
            let (snapshot, edits) = match resolution {
                Ok(val) => val,
                Err(reason) => {
                    *gen_rejections.entry(reason).or_default() += 1;
                    *state.total_rejections.entry(reason).or_default() += 1;
                    gen_rejected_count += 1;
                    if generation == 0
                        && origin == IndividualOrigin::Baseline
                        && state.baseline_training_metrics.is_none()
                    {
                        state.baseline_training_metrics = self
                            .measure_training_natural(self.source, eval_plan, pool)
                            .map(|(metrics, _)| metrics);
                    }
                    continue;
                }
            };

            let hash = snapshot.math_hash().to_owned();
            let cached = if let Some(existing) = state.eval_cache.get(&hash) {
                existing.clone()
            } else {
                state.unique_evaluated += 1;
                let result = fresh
                    .remove(&hash)
                    .expect("every uncached hash is evaluated before commit");
                state.eval_cache.insert(hash.clone(), result.clone());
                result
            };

            if generation == 0 && origin == IndividualOrigin::Baseline {
                // Report pre-holdout baseline strictly from unbiased natural rounds.
                state.baseline_training_metrics = if use_cv {
                    self.measure_training_natural(&snapshot, eval_plan, pool)
                        .map(|(metrics, _)| metrics)
                        .or_else(|| cached.metrics.clone())
                } else {
                    cached.metrics.clone()
                };
            }

            if let Some(reason) = cached.rejection {
                *gen_rejections.entry(reason).or_default() += 1;
                *state.total_rejections.entry(reason).or_default() += 1;
                gen_rejected_count += 1;
                continue;
            }

            let metrics = cached.metrics.expect("eligible cached eval has metrics");
            let edit_count = edits.len();
            let loss = self.loss_for(&metrics, edit_count);
            let rtp_ppm = metrics_rtp_ppm(&metrics);
            let hit_ppm = metrics_hit_ppm(&metrics);

            // Archive deduplication by snapshot_hash: keep lowest edit_count genome
            // (and lexicographically smallest canonical genome on ties).
            let replace_archive = match state.archive.get(&hash) {
                None => true,
                Some(existing) => {
                    (edit_count as u32) < existing.edit_count
                        || ((edit_count as u32) == existing.edit_count && genome < existing.genome)
                }
            };
            if replace_archive {
                let first_gen = state
                    .archive
                    .get(&hash)
                    .map_or(generation, |e| e.first_generation);
                state.archive.insert(
                    hash.clone(),
                    GeneticCandidate {
                        snapshot_hash: hash.clone(),
                        genome: genome.clone(),
                        edits,
                        edit_count: edit_count as u32,
                        first_generation: first_gen,
                        origin,
                        training_metrics: metrics.clone(),
                        holdout_metrics: None,
                        holdout_confidence: None,
                        training_loss: loss,
                        holdout_loss: None,
                    },
                );
            }

            pop_points.push(PopulationPoint {
                snapshot_hash: hash.clone(),
                rtp_ppm,
                hit_ppm,
                loss_ppm: loss.to_ppm(),
                edit_count: edit_count as u32,
                distinct_payouts: metrics.distinct_payouts,
                origin,
                parent_rtp_ppm,
                parent_hit_ppm,
            });
            next_population.push(PopulationMember {
                genome,
                snapshot_hash: hash,
                origin,
                parent_rtp_ppm,
                parent_hit_ppm,
                loss,
                rtp_ppm,
                hit_ppm,
            });
        }

        // Prune archive deterministically while always retaining baseline if present.
        let archive_limit = self.archive_limit();
        if state.archive.len() > archive_limit {
            let mut entries: Vec<(String, ExactLoss)> = state
                .archive
                .iter()
                .map(|(h, c)| (h.clone(), c.training_loss))
                .collect();
            entries.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(&b.0)));
            let mut keep: BTreeSet<String> = entries
                .into_iter()
                .take(archive_limit)
                .map(|(h, _)| h)
                .collect();
            keep.insert(state.baseline_hash.clone());
            state.archive.retain(|h, _| keep.contains(h));
        }

        next_population.sort_by(|a, b| {
            a.loss
                .cmp(&b.loss)
                .then_with(|| a.snapshot_hash.cmp(&b.snapshot_hash))
        });

        let mut sorted_losses: Vec<u64> = pop_points.iter().map(|p| p.loss_ppm).collect();
        sorted_losses.sort_unstable();
        let (median_loss_ppm, p25_loss_ppm, p75_loss_ppm, worst_loss_ppm) =
            if sorted_losses.is_empty() {
                (0, 0, 0, 0)
            } else {
                let n = sorted_losses.len();
                (
                    sorted_losses[n / 2],
                    sorted_losses[n / 4],
                    sorted_losses[(n * 3) / 4],
                    sorted_losses[n - 1],
                )
            };

        let best_entry = state.archive.values().min_by(|a, b| {
            a.training_loss
                .cmp(&b.training_loss)
                .then_with(|| a.snapshot_hash.cmp(&b.snapshot_hash))
        });

        let (best_snapshot_hash, best_loss, best_metrics, best_edits, has_valid_best) =
            if let Some(best) = best_entry {
                (
                    best.snapshot_hash.clone(),
                    best.training_loss,
                    Some(best.training_metrics.clone()),
                    best.edits.clone(),
                    true,
                )
            } else {
                (
                    state.baseline_hash.clone(),
                    ExactLoss::zero(),
                    None,
                    GeneticEdits::default(),
                    false,
                )
            };

        let is_breakthrough = if has_valid_best {
            match state.best_loss_so_far {
                None => false,
                Some(prev) => ExactLoss::is_breakthrough(prev, best_loss),
            }
        } else {
            false
        };
        let improved = has_valid_best && state.best_loss_so_far.is_none_or(|prev| best_loss < prev);
        if improved {
            state.best_loss_so_far = Some(best_loss);
            if self.is_until_target() {
                state.stagnation_gens = 0;
            }
        } else if self.is_until_target() && generation > 0 {
            state.stagnation_gens = state.stagnation_gens.saturating_add(1);
        }

        state.generations.push(GenerationSnapshot {
            generation,
            best_snapshot_hash,
            best_loss,
            best_loss_ppm: best_loss.to_ppm(),
            median_loss_ppm,
            p25_loss_ppm,
            p75_loss_ppm,
            worst_loss_ppm,
            best_metrics,
            best_edits,
            is_breakthrough,
            population: pop_points,
            rejected_count: gen_rejected_count,
            rejections: gen_rejections,
            unique_evaluated: state.unique_evaluated,
            total_evaluated: state.total_evaluated,
        });
        if generation > 0 {
            state.generations_completed = state.generations_completed.max(generation);
        }
        state.current_population = next_population;
        state.rng_counter = rng.counter();
    }

    fn propose_gen0(
        &self,
        pop_size: usize,
        rng: &mut DeterministicRng,
    ) -> Vec<(CompactGenome, IndividualOrigin, Option<u64>, Option<u32>)> {
        let baseline = self.space.baseline_genome();
        let mut proposals = Vec::with_capacity(pop_size);
        proposals.push((baseline.clone(), IndividualOrigin::Baseline, None, None));
        let remaining = pop_size.saturating_sub(1);
        let local_count = (remaining * 3) / 4;
        for i in 0..remaining {
            let genome = if i < local_count {
                // Local perturbations around baseline spanning fine to medium steps.
                let strength = 0.25 + 0.75 * ((i as f64) / (local_count.max(1) as f64));
                self.space.mutate(&baseline, rng, strength, 400_000, true)
            } else {
                // Broad random coverage of gene bounds for global exploration.
                self.space.random_genome(rng)
            };
            proposals.push((genome, IndividualOrigin::Seeded, None, None));
        }
        proposals
    }

    fn propose_evolved(
        &self,
        state: &GeneticCheckpoint,
        generation: u32,
        pop_size: usize,
        stagnation_restart: bool,
        rng: &mut DeterministicRng,
    ) -> Vec<(CompactGenome, IndividualOrigin, Option<u64>, Option<u32>)> {
        let mut proposals = Vec::with_capacity(pop_size);
        let progress = if self.is_until_target() {
            let cycle_pos = generation.saturating_sub(1) % ANNEAL_CYCLE_GENS;
            f64::from(cycle_pos) / f64::from(ANNEAL_CYCLE_GENS)
        } else {
            let total_gens = self.total_generations().max(1);
            f64::from(generation.saturating_sub(1)) / f64::from(total_gens)
        };
        // Annealed strength: 1.0 early -> 0.25 late (or re-heated on restart).
        let strength = if stagnation_restart {
            0.90
        } else {
            (1.0 - 0.75 * progress).clamp(0.25, 1.0)
        };
        let base_mut_ppm = self.settings.config.mutation_rate_ppm();
        let annealed_mut_ppm = if stagnation_restart {
            base_mut_ppm.max(550_000)
        } else {
            ((f64::from(base_mut_ppm) * (1.0 - 0.55 * progress)).round() as u32).max(80_000)
        };
        let crossover_ppm = self.settings.config.crossover_rate_ppm();
        let tournament_k = self.settings.config.tournament();

        // Build parent pool from previous population, falling back to archive or baseline.
        let pool: Vec<PopulationMember> = if !state.current_population.is_empty() {
            state.current_population.clone()
        } else if !state.archive.is_empty() {
            let mut list: Vec<PopulationMember> = state
                .archive
                .values()
                .map(|c| PopulationMember {
                    genome: c.genome.clone(),
                    snapshot_hash: c.snapshot_hash.clone(),
                    origin: c.origin,
                    parent_rtp_ppm: None,
                    parent_hit_ppm: None,
                    loss: c.training_loss,
                    rtp_ppm: metrics_rtp_ppm(&c.training_metrics),
                    hit_ppm: metrics_hit_ppm(&c.training_metrics),
                })
                .collect();
            list.sort_by(|a, b| {
                a.loss
                    .cmp(&b.loss)
                    .then_with(|| a.snapshot_hash.cmp(&b.snapshot_hash))
            });
            list
        } else {
            let baseline = self.space.baseline_genome();
            proposals.push((baseline.clone(), IndividualOrigin::Baseline, None, None));
            while proposals.len() < pop_size {
                proposals.push((
                    self.space.random_genome(rng),
                    IndividualOrigin::Immigrant,
                    None,
                    None,
                ));
            }
            return proposals;
        };

        // 1. Elitism: carry top unique hashes from previous generation (or archive).
        let elite_target = self.settings.config.elitism().min(pop_size);
        let mut seen_elites = BTreeSet::new();
        for member in &pool {
            if proposals.len() >= elite_target {
                break;
            }
            if seen_elites.insert(member.snapshot_hash.clone()) {
                proposals.push((
                    member.genome.clone(),
                    IndividualOrigin::Elite,
                    Some(member.rtp_ppm),
                    Some(member.hit_ppm),
                ));
            }
        }

        // 2. Reserve ~10% immigrant slots for diversity when pop >= 8 (40% on stagnation restart).
        let immigrant_slots = if stagnation_restart && pop_size >= 6 {
            ((pop_size * 2) / 5).min(pop_size.saturating_sub(elite_target))
        } else if pop_size >= 8 {
            (pop_size / 10).max(1)
        } else {
            0
        };
        let bred_target = pop_size.saturating_sub(immigrant_slots);

        while proposals.len() < bred_target {
            let parent_a = tournament_select(&pool, tournament_k, rng);
            if pool.len() >= 2 && rng.gen_bool(crossover_ppm) {
                let mut parent_b = tournament_select(&pool, tournament_k, rng);
                if parent_b.snapshot_hash == parent_a.snapshot_hash {
                    parent_b = &pool[rng.gen_usize(pool.len())];
                }
                let mut child = self
                    .space
                    .crossover(&parent_a.genome, &parent_b.genome, rng);
                let is_clone = child == parent_a.genome || child == parent_b.genome;
                child =
                    self.space
                        .mutate(&child, rng, strength * 0.85, annealed_mut_ppm / 2, is_clone);
                proposals.push((
                    child,
                    IndividualOrigin::Crossover,
                    Some(parent_a.rtp_ppm),
                    Some(parent_a.hit_ppm),
                ));
            } else {
                let child =
                    self.space
                        .mutate(&parent_a.genome, rng, strength, annealed_mut_ppm, true);
                proposals.push((
                    child,
                    IndividualOrigin::Mutation,
                    Some(parent_a.rtp_ppm),
                    Some(parent_a.hit_ppm),
                ));
            }
        }

        while proposals.len() < pop_size {
            // Mix pure random immigrants with strong mutations of the current best.
            let genome = if rng.gen_bool(500_000) {
                self.space.random_genome(rng)
            } else {
                self.space.mutate(&pool[0].genome, rng, 0.75, 500_000, true)
            };
            proposals.push((
                genome,
                IndividualOrigin::Immigrant,
                Some(pool[0].rtp_ppm),
                Some(pool[0].hit_ppm),
            ));
        }

        proposals
    }

    fn within_band(&self, metrics: &Metrics, rtp_tol: Option<u32>, hit_tol: Option<u32>) -> bool {
        let scored = metrics.scored_rounds();
        let wager = u128::from(metrics.wager.0);
        if scored == 0 || wager == 0 {
            return false;
        }
        let rounds = u128::from(scored);
        if let (Some(tol), Some(target)) = (rtp_tol, self.settings.target_rtp) {
            if let Some(exact) = &metrics.exact_rtp {
                let actual_scaled = exact.numerator() * BigUint::from(PPM);
                let target_scaled = BigUint::from(target.0) * exact.denominator();
                let gap = if actual_scaled >= target_scaled {
                    actual_scaled - target_scaled
                } else {
                    target_scaled - actual_scaled
                };
                if gap > BigUint::from(tol) * exact.denominator() {
                    return false;
                }
            } else {
                let total_scaled = BigUint::from(metrics.total_units) * BigUint::from(PPM);
                let rw = BigUint::from(rounds) * BigUint::from(wager);
                let target_scaled = BigUint::from(target.0) * &rw;
                let gap = if total_scaled >= target_scaled {
                    total_scaled - target_scaled
                } else {
                    target_scaled - total_scaled
                };
                if gap > BigUint::from(tol) * rw {
                    return false;
                }
            }
        }
        if let (Some(tol), Some(target_hit)) = (hit_tol, self.settings.target_hit_ppm) {
            if let Some(exact) = &metrics.exact_hit_rate {
                let actual_scaled = exact.numerator() * BigUint::from(PPM);
                let target_scaled = BigUint::from(target_hit) * exact.denominator();
                let gap = if actual_scaled >= target_scaled {
                    actual_scaled - target_scaled
                } else {
                    target_scaled - actual_scaled
                };
                if gap > BigUint::from(tol) * exact.denominator() {
                    return false;
                }
            } else {
                let gap = (u128::from(metrics.hits) * u128::from(PPM))
                    .abs_diff(u128::from(target_hit) * rounds);
                if gap > u128::from(tol) * rounds {
                    return false;
                }
            }
        }
        true
    }

    pub fn within_target(&self, metrics: &Metrics) -> bool {
        let Some(ts) = self.settings.config.target_stop else {
            return false;
        };
        self.within_band(metrics, ts.rtp_tolerance_ppm, ts.hit_tolerance_ppm)
    }

    fn ci_overlaps_target(&self, ts: TargetStopConfig, conf: &HoldoutConfidence) -> bool {
        if let (Some(tol), Some(target)) = (ts.rtp_tolerance_ppm, self.settings.target_rtp) {
            let lo = target.0.saturating_sub(u64::from(tol));
            let hi = target.0.saturating_add(u64::from(tol));
            if conf.rtp_high_ppm < lo || conf.rtp_low_ppm > hi {
                return false;
            }
        }
        if let (Some(tol), Some(target_hit)) = (ts.hit_tolerance_ppm, self.settings.target_hit_ppm)
        {
            let lo = target_hit.saturating_sub(tol);
            let hi = target_hit.saturating_add(tol).min(PPM);
            if conf.hit_high_ppm < lo || conf.hit_low_ppm > hi {
                return false;
            }
        }
        true
    }

    fn evaluate_target_stop(
        &self,
        state: &mut GeneticCheckpoint,
        generation: u32,
        pool: &ComputePool,
    ) {
        let Some(ts) = self.settings.config.target_stop else {
            return;
        };
        if state.target_reached {
            return;
        }
        if self.exact {
            let best_non_baseline = state
                .archive
                .values()
                .filter(|c| c.snapshot_hash != state.baseline_hash)
                .min_by(|a, b| {
                    a.training_loss
                        .cmp(&b.training_loss)
                        .then_with(|| a.snapshot_hash.cmp(&b.snapshot_hash))
                })
                .or_else(|| state.archive.get(&state.baseline_hash));
            if let Some(best) = best_non_baseline
                && self.within_band(
                    &best.training_metrics,
                    ts.rtp_tolerance_ppm,
                    ts.hit_tolerance_ppm,
                )
            {
                state.target_reached = true;
                state.stop_reason_override = Some(StopReason::TargetReached);
                state.holdout_completed = true;
            }
            return;
        }

        // Sampled 3-stage confirmation funnel:
        // Pick the best unscreened candidate in the current archive (preferring non-baseline
        // candidates inside the screening window, ordered by training_loss).
        let screen_rtp_window = ts.rtp_tolerance_ppm.map(|tol| tol.max(25_000));
        let screen_hit_window = ts.hit_tolerance_ppm.map(|tol| tol.max(25_000));
        let best_unscreened = state
            .archive
            .values()
            .filter(|c| {
                c.snapshot_hash != state.baseline_hash
                    && !state.checked_hashes.iter().any(|h| h == &c.snapshot_hash)
            })
            .min_by(|a, b| {
                let a_close =
                    self.within_band(&a.training_metrics, screen_rtp_window, screen_hit_window);
                let b_close =
                    self.within_band(&b.training_metrics, screen_rtp_window, screen_hit_window);
                b_close
                    .cmp(&a_close)
                    .then_with(|| a.training_loss.cmp(&b.training_loss))
                    .then_with(|| a.snapshot_hash.cmp(&b.snapshot_hash))
            })
            .cloned();

        let Some(mut candidate) = best_unscreened else {
            return;
        };

        let is_breakthrough = state.generations.last().is_some_and(|g| g.is_breakthrough);
        let cooldown_ok = generation == 0 || generation >= state.last_check_gen.saturating_add(2);
        let periodic_check = generation >= state.last_check_gen.saturating_add(8);
        let training_close = self.within_band(
            &candidate.training_metrics,
            screen_rtp_window,
            screen_hit_window,
        );

        if !cooldown_ok || !(training_close || is_breakthrough || periodic_check) {
            return;
        }

        let Ok((snapshot, _)) = self.space.snapshot_for(&candidate.genome) else {
            return;
        };
        if snapshot.math_hash() != candidate.snapshot_hash {
            return;
        }

        // Stage 2: Quick Screen on fresh independent holdout seeds salted by check index.
        let check_index = state.confirm_checks;
        state.confirm_checks = state.confirm_checks.saturating_add(1);
        state.last_check_gen = generation;
        if !state
            .checked_hashes
            .iter()
            .any(|h| h == &candidate.snapshot_hash)
        {
            if state.checked_hashes.len() >= MAX_CHECKED_HASHES {
                state.checked_hashes.remove(0);
            }
            state.checked_hashes.push(candidate.snapshot_hash.clone());
        }

        let screen_rounds = self.settings.config.holdout_rounds;
        let mut screen_domain = Vec::with_capacity(32);
        screen_domain.extend_from_slice(b"emotiona-ga-screen-v2");
        screen_domain.extend_from_slice(&check_index.to_be_bytes());
        let screen_seeds = derive_seeds(&screen_domain, self.settings.sample_seed, screen_rounds);

        let mut acc = SeedAccumulator::new(snapshot.wager());
        if !acc.ingest_with_pool(&snapshot, &screen_seeds, self.settings.cap, pool) {
            return;
        }
        let (mut metrics, mut confidence, _) = acc.snapshot(snapshot.maximum_return_policy());
        if metrics.unclassified > 0 || metrics.scored_rounds() == 0 {
            return;
        }

        let mut active_training_rounds = if state.fine_tune_rounds > 0 {
            state.fine_tune_rounds
        } else {
            self.settings.config.training_rounds
        };

        // Adaptive fine-tuning: when quick screen lands within ±1.5pp RTP / ±2.0pp Hit,
        // increase training rounds (up to 4x, capped at MAX_TRAINING_ROUNDS) to cut selection noise.
        let fine_tune_rtp = ts.rtp_tolerance_ppm.map(|tol| tol.max(15_000));
        let fine_tune_hit = ts.hit_tolerance_ppm.map(|tol| tol.max(20_000));
        if state.fine_tune_rounds == 0 && self.within_band(&metrics, fine_tune_rtp, fine_tune_hit) {
            let bumped = self
                .settings
                .config
                .training_rounds
                .saturating_mul(4)
                .min(MAX_TRAINING_ROUNDS);
            if bumped > self.settings.config.training_rounds {
                state.fine_tune_rounds = bumped;
                active_training_rounds = bumped;
                state.eval_cache.clear();
                state.archive.retain(|h, _| h == &state.baseline_hash);
                state.best_loss_so_far = None;
            }
        }

        let screen_viable = confidence.as_ref().map_or_else(
            || self.within_band(&metrics, ts.rtp_tolerance_ppm, ts.hit_tolerance_ppm),
            |conf| self.ci_overlaps_target(ts, conf),
        );

        let mut passed = false;
        if !screen_viable {
            // Training overfit detection: if training looked close (±1.0pp RTP / ±1.5pp Hit)
            // yet quick screen's 95% CI missed target, rotate training seeds to break overfitting.
            let overfit_rtp = ts.rtp_tolerance_ppm.map(|tol| tol.max(10_000));
            let overfit_hit = ts.hit_tolerance_ppm.map(|tol| tol.max(15_000));
            if self.within_band(&candidate.training_metrics, overfit_rtp, overfit_hit) {
                state.training_epoch = state.training_epoch.saturating_add(1);
                state.eval_cache.clear();
                state.archive.retain(|h, _| h == &state.baseline_hash);
                state.best_loss_so_far = None;
            }
        } else {
            // Stage 3: Chunked Deep Confirmation up to confirm_rounds with per-chunk futility pruning.
            let confirm_target = ts.confirm_rounds().max(screen_rounds);
            let mut chunk_idx = 0_u32;
            let mut aborted_futile = false;
            while acc.rounds < confirm_target {
                let remaining = confirm_target - acc.rounds;
                let chunk_len = remaining.min(CONFIRM_CHUNK_ROUNDS);
                let mut chunk_domain = Vec::with_capacity(36);
                chunk_domain.extend_from_slice(b"emotiona-ga-confirm-v2");
                chunk_domain.extend_from_slice(&check_index.to_be_bytes());
                chunk_domain.extend_from_slice(&chunk_idx.to_be_bytes());
                let chunk_seeds = derive_seeds(&chunk_domain, self.settings.sample_seed, chunk_len);
                if !acc.ingest_with_pool(&snapshot, &chunk_seeds, self.settings.cap, pool) {
                    aborted_futile = true;
                    break;
                }
                chunk_idx = chunk_idx.saturating_add(1);
                let (next_m, next_c, _) = acc.snapshot(snapshot.maximum_return_policy());
                if next_m.unclassified > 0 || next_m.scored_rounds() == 0 {
                    aborted_futile = true;
                    break;
                }
                metrics = next_m;
                confidence = next_c;
                // Sequential 95% CI futility check once we have at least 64k rounds.
                if acc.rounds >= 64_000
                    && acc.rounds < confirm_target
                    && confidence
                        .as_ref()
                        .is_some_and(|conf| !self.ci_overlaps_target(ts, conf))
                {
                    aborted_futile = true;
                    break;
                }
            }
            if !aborted_futile
                && acc.rounds >= confirm_target
                && self.within_band(&metrics, ts.rtp_tolerance_ppm, ts.hit_tolerance_ppm)
            {
                passed = true;
            }
        }

        let holdout_loss = self.loss_for(&metrics, candidate.edit_count as usize);
        let rounds_checked = metrics.rounds;
        let rtp_ppm = metrics_rtp_ppm(&metrics);
        let hit_ppm = metrics_hit_ppm(&metrics);
        candidate.holdout_metrics = Some(metrics);
        candidate.holdout_confidence = confidence;
        candidate.holdout_loss = Some(holdout_loss);

        // Preserve screened leaders across training-bank rotations.
        state
            .screened_archive
            .insert(candidate.snapshot_hash.clone(), candidate.clone());
        if state.screened_archive.len() > SCREENED_ARCHIVE_LIMIT {
            let mut entries: Vec<(String, ExactLoss)> = state
                .screened_archive
                .iter()
                .map(|(h, c)| (h.clone(), c.effective_loss()))
                .collect();
            entries.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(&b.0)));
            let keep: BTreeSet<String> = entries
                .into_iter()
                .take(SCREENED_ARCHIVE_LIMIT)
                .map(|(h, _)| h)
                .collect();
            state.screened_archive.retain(|h, _| keep.contains(h));
        }

        state.last_confirmation = Some(ConfirmationStatus {
            checks: state.confirm_checks,
            generation,
            rounds_checked,
            rtp_ppm,
            hit_ppm,
            passed,
            training_epoch: state.training_epoch,
            training_rounds: active_training_rounds,
        });

        if passed {
            state.target_reached = true;
            state.confirmed_winner = Some(candidate);
        }
    }

    fn run_holdout(&self, state: &mut GeneticCheckpoint, pool: &ComputePool) {
        let holdout_count = self.settings.config.holdout_rounds;
        let holdout_seeds = derive_seeds(
            b"emotiona-ga-holdout-v2",
            self.settings.sample_seed,
            holdout_count,
        );

        // 1. Always score Baseline on the independent holdout bank.
        if let Some((metrics, confidence, _)) =
            self.measure_holdout_with_pool(self.source, &holdout_seeds, pool)
        {
            state.baseline_holdout_confidence = confidence;
            state.baseline_holdout_metrics = Some(metrics);
        }

        // 2. Select top K unique finalists from archive (+ screened_archive & confirmed_winner):
        //    take top half strictly by effective loss, then fill remaining slots with diverse leaders.
        let top_k = self.settings.config.holdout_top_k as usize;
        let mut combined: BTreeMap<String, GeneticCandidate> = state.archive.clone();
        for (hash, screened) in &state.screened_archive {
            combined.insert(hash.clone(), screened.clone());
        }
        if let Some(winner) = &state.confirmed_winner {
            combined.insert(winner.snapshot_hash.clone(), winner.clone());
        }

        let mut finalists: Vec<GeneticCandidate> = combined
            .into_values()
            .filter(|c| c.snapshot_hash != state.baseline_hash)
            .collect();
        finalists.sort_by(|a, b| {
            a.effective_loss()
                .cmp(&b.effective_loss())
                .then_with(|| a.snapshot_hash.cmp(&b.snapshot_hash))
        });

        let mut selected: Vec<GeneticCandidate> = Vec::with_capacity(top_k + 1);
        let mut picked_hashes: BTreeSet<String> = BTreeSet::new();
        if let Some(winner) = &state.confirmed_winner
            && winner.snapshot_hash != state.baseline_hash
            && picked_hashes.insert(winner.snapshot_hash.clone())
        {
            selected.push(winner.clone());
        }
        let direct_slots = top_k.div_ceil(2);
        for candidate in &finalists {
            if selected.len() >= direct_slots {
                break;
            }
            if picked_hashes.insert(candidate.snapshot_hash.clone()) {
                selected.push(candidate.clone());
            }
        }
        // Diverse fill: greedily pick candidates whose (edit_count, hit_ppm bucket, rtp_ppm bucket)
        // differs from already-selected finalists, preferring lowest loss.
        let profile = |c: &GeneticCandidate| {
            let m = c.effective_metrics();
            (
                c.edit_count / 3,
                metrics_hit_ppm(m) / 25_000,
                metrics_rtp_ppm(m) / 30_000,
            )
        };
        let mut seen_profiles: BTreeSet<(u32, u32, u64)> = selected.iter().map(profile).collect();
        for candidate in &finalists {
            if selected.len() >= top_k {
                break;
            }
            if picked_hashes.contains(&candidate.snapshot_hash) {
                continue;
            }
            if seen_profiles.insert(profile(candidate)) {
                picked_hashes.insert(candidate.snapshot_hash.clone());
                selected.push(candidate.clone());
            }
        }
        for candidate in &finalists {
            if selected.len() >= top_k {
                break;
            }
            if picked_hashes.insert(candidate.snapshot_hash.clone()) {
                selected.push(candidate.clone());
            }
        }
        if let Some(baseline_candidate) = state.archive.get(&state.baseline_hash) {
            selected.push(baseline_candidate.clone());
        }

        // 3. Drop finalists that no longer resolve to their recorded hash, score the rest on the
        //    holdout bank, and commit in selection order.
        let resolved = pool.par_map_ordered(&selected, |candidate| {
            self.space
                .snapshot_for(&candidate.genome)
                .ok()
                .map(|(snapshot, _)| snapshot)
                .filter(|snapshot| snapshot.math_hash() == candidate.snapshot_hash)
        });
        let verifiable: Vec<(GeneticCandidate, ResolvedSnapshot)> = selected
            .into_iter()
            .zip(resolved)
            .filter_map(|(candidate, snapshot)| Some((candidate, snapshot?)))
            .collect();
        let confirmed_hash = state
            .confirmed_winner
            .as_ref()
            .map(|c| c.snapshot_hash.as_str());
        // The deep-confirmed winner keeps its multi-chunk verification metrics verbatim.
        let is_confirmed = |candidate: &GeneticCandidate| {
            confirmed_hash == Some(candidate.snapshot_hash.as_str())
                && candidate.holdout_metrics.is_some()
                && candidate.holdout_loss.is_some()
        };
        let baseline_evidence = state
            .baseline_holdout_metrics
            .as_ref()
            .map(|metrics| (metrics, state.baseline_holdout_confidence));
        let is_scored_baseline = |candidate: &GeneticCandidate| {
            candidate.snapshot_hash == state.baseline_hash && baseline_evidence.is_some()
        };
        let pending: Vec<&ResolvedSnapshot> = verifiable
            .iter()
            .filter(|(candidate, _)| !is_confirmed(candidate) && !is_scored_baseline(candidate))
            .map(|(_, snapshot)| snapshot)
            .collect();
        let mut scored = map_candidates(pool, &pending, |snapshot, seed_pool| {
            self.measure_holdout_with_pool(snapshot, &holdout_seeds, seed_pool)
        })
        .into_iter();

        let mut rejected = 0_u32;
        let mut verified = Vec::with_capacity(verifiable.len());
        for (mut candidate, _) in verifiable {
            if is_confirmed(&candidate) {
                verified.push(candidate);
                continue;
            }
            let evidence = if is_scored_baseline(&candidate) {
                baseline_evidence.map(|(metrics, confidence)| (metrics.clone(), confidence))
            } else {
                scored
                    .next()
                    .expect("every pending finalist is scored")
                    .map(|(metrics, confidence, _)| (metrics, confidence))
            };
            let Some((metrics, confidence)) =
                evidence.filter(|(m, _)| m.unclassified == 0 && m.scored_rounds() > 0)
            else {
                rejected += 1;
                continue;
            };
            let holdout_loss = self.loss_for(&metrics, candidate.edit_count as usize);
            candidate.holdout_metrics = Some(metrics);
            candidate.holdout_confidence = confidence;
            candidate.holdout_loss = Some(holdout_loss);
            verified.push(candidate);
        }

        verified.sort_by(|a, b| {
            a.effective_loss()
                .cmp(&b.effective_loss())
                .then_with(|| a.snapshot_hash.cmp(&b.snapshot_hash))
        });
        if rejected > 0 {
            *state
                .total_rejections
                .entry(Rejection::IncompleteNaturalEvidence)
                .or_default() += rejected;
        }
        state.holdout_verified = verified;
    }

    fn loss_for(&self, metrics: &Metrics, edits: usize) -> ExactLoss {
        ExactLoss::compute(
            metrics,
            edits,
            self.space.eligible_edits(),
            self.settings.target_rtp,
            self.settings.target_hit_ppm,
            self.settings.priority,
        )
    }

    fn measure_training_natural(
        &self,
        snapshot: &ResolvedSnapshot,
        plan: &EvalPlan,
        pool: &ComputePool,
    ) -> Option<(Metrics, BTreeSet<RoundAward>)> {
        match plan {
            EvalPlan::ExactClassic { stops } | EvalPlan::SampledClassicFixedStops { stops } => {
                measure_classic_stops(snapshot, stops, self.settings.cap)
            }
            EvalPlan::ExactRoundCounter => measure_round_counter(snapshot, self.settings.cap),
            EvalPlan::SampledSeeds { seeds } => {
                measure_seeds_fast_with_pool(snapshot, seeds, self.settings.cap, pool)
                    .map(|(m, _, p)| (m, p))
            }
        }
    }

    fn measure_training_with_plan(
        &self,
        snapshot: &ResolvedSnapshot,
        plan: &EvalPlan,
        use_cv: bool,
        pool: &ComputePool,
    ) -> Option<(Metrics, BTreeSet<RoundAward>)> {
        // Training-only variance-reduced conditional-expectation estimator for
        // v8 composed feature games (never used for holdout, screening, or confirmation).
        if use_cv
            && let EvalPlan::SampledSeeds { seeds } = plan
            && let Some(est) =
                measure_composed_training_cv_inner(snapshot, seeds, self.settings.cap, false, pool)
        {
            return Some(est);
        }
        self.measure_training_natural(snapshot, plan, pool)
    }

    fn evaluate_training(
        &self,
        snapshot: &ResolvedSnapshot,
        plan: &EvalPlan,
        use_cv: bool,
        pool: &ComputePool,
    ) -> CachedEval {
        match self.measure_training_with_plan(snapshot, plan, use_cv, pool) {
            None => CachedEval {
                metrics: None,
                rejection: Some(Rejection::IncompleteNaturalEvidence),
            },
            Some((metrics, payouts)) => {
                let rejection = self.check_constraints(&metrics, &payouts);
                CachedEval {
                    metrics: Some(metrics),
                    rejection,
                }
            }
        }
    }

    fn measure_holdout_with_pool(
        &self,
        snapshot: &ResolvedSnapshot,
        seeds: &[Seed],
        pool: &ComputePool,
    ) -> Option<(Metrics, Option<HoldoutConfidence>, BTreeSet<RoundAward>)> {
        if snapshot.has_round_counter() {
            return measure_round_counter(snapshot, self.settings.cap).map(|(m, p)| (m, None, p));
        }
        measure_seeds_fast_with_pool(snapshot, seeds, self.settings.cap, pool)
    }

    fn check_constraints(
        &self,
        metrics: &Metrics,
        payouts: &BTreeSet<RoundAward>,
    ) -> Option<Rejection> {
        if metrics.unclassified > 0 || metrics.scored_rounds() == 0 {
            return Some(Rejection::IncompleteNaturalEvidence);
        }
        let c = &self.settings.constraints;
        let rounds = u128::from(metrics.scored_rounds());
        let any_bound = c.min_rtp.is_some()
            || c.max_rtp.is_some()
            || c.min_hit_ppm.is_some()
            || c.max_hit_ppm.is_some();
        if !self.exact && any_bound {
            return Some(Rejection::IncompleteNaturalEvidence);
        }
        let wager = u128::from(metrics.wager.0);
        if wager == 0 {
            return Some(Rejection::IncompleteNaturalEvidence);
        }
        if let Some(exact) = &metrics.exact_rtp {
            let actual_scaled = exact.numerator() * BigUint::from(PPM);
            if c.min_rtp
                .is_some_and(|min| actual_scaled < BigUint::from(min.0) * exact.denominator())
                || c.max_rtp
                    .is_some_and(|max| actual_scaled > BigUint::from(max.0) * exact.denominator())
            {
                return Some(Rejection::RtpBounds);
            }
        } else {
            let total_scaled = BigUint::from(metrics.total_units) * BigUint::from(PPM);
            let rw = BigUint::from(rounds) * BigUint::from(wager);
            if c.min_rtp
                .is_some_and(|min| total_scaled < BigUint::from(min.0) * &rw)
                || c.max_rtp
                    .is_some_and(|max| total_scaled > BigUint::from(max.0) * &rw)
            {
                return Some(Rejection::RtpBounds);
            }
        }
        if let Some(exact) = &metrics.exact_hit_rate {
            let actual_scaled = exact.numerator() * BigUint::from(PPM);
            if c.min_hit_ppm
                .is_some_and(|min| actual_scaled < BigUint::from(min) * exact.denominator())
                || c.max_hit_ppm
                    .is_some_and(|max| actual_scaled > BigUint::from(max) * exact.denominator())
            {
                return Some(Rejection::HitBounds);
            }
        } else {
            let hits = u128::from(metrics.hits) * u128::from(PPM);
            if c.min_hit_ppm
                .is_some_and(|min| hits < u128::from(min) * rounds)
                || c.max_hit_ppm
                    .is_some_and(|max| hits > u128::from(max) * rounds)
            {
                return Some(Rejection::HitBounds);
            }
        }
        if c.required_payouts
            .iter()
            .any(|payout| !payouts.contains(&RoundAward::from(*payout)))
        {
            return Some(if self.exact {
                Rejection::RequiredPayoutMissing
            } else {
                Rejection::RequiredPayoutUnobserved
            });
        }
        None
    }
}

/// Measure `candidates` on `pool`, returning results in input order.
///
/// Several candidates run concurrently with sequential seeds, so in-flight outcome buffers stay
/// bounded by the thread count instead of multiplying candidates by seeds. A lone candidate gets
/// the whole pool for its seeds.
fn map_candidates<U: Send>(
    pool: &ComputePool,
    candidates: &[&ResolvedSnapshot],
    measure: impl Fn(&ResolvedSnapshot, &ComputePool) -> U + Sync,
) -> Vec<U> {
    if let [candidate] = candidates {
        return vec![measure(candidate, pool)];
    }
    let sequential = ComputePool::single_threaded();
    pool.par_map_ordered(candidates, |candidate| measure(candidate, &sequential))
}

fn tournament_select<'a>(
    pool: &'a [PopulationMember],
    k: usize,
    rng: &mut DeterministicRng,
) -> &'a PopulationMember {
    let mut best = &pool[rng.gen_usize(pool.len())];
    for _ in 1..k.min(pool.len()) {
        let contender = &pool[rng.gen_usize(pool.len())];
        if contender.loss < best.loss
            || (contender.loss == best.loss && contender.snapshot_hash < best.snapshot_hash)
        {
            best = contender;
        }
    }
    best
}

pub fn metrics_rtp_ppm(metrics: &Metrics) -> u64 {
    if let Some(exact) = &metrics.exact_rtp {
        let num_big = exact.numerator() * BigUint::from(PPM);
        let den_big = exact.denominator();
        let rounded = (&num_big * 2_u32 + den_big) / (den_big * 2_u32);
        return rounded.to_u64().unwrap_or(u64::MAX);
    }
    let scored = metrics.scored_rounds();
    let wager = u128::from(metrics.wager.0);
    if scored == 0 || wager == 0 {
        return 0;
    }
    let rounds = u128::from(scored);
    if let Some(num) = metrics.total_units.checked_mul(u128::from(PPM))
        && let Some(den) = rounds.checked_mul(wager)
        && let Some(two_num) = num.checked_mul(2)
        && let Some(numer) = two_num.checked_add(den)
        && let Some(two_den) = den.checked_mul(2)
    {
        return (numer / two_den).min(u128::from(u64::MAX)) as u64;
    }
    let num_big = BigUint::from(metrics.total_units) * BigUint::from(PPM);
    let den_big = BigUint::from(rounds) * BigUint::from(wager);
    let rounded = (&num_big * 2_u32 + &den_big) / (&den_big * 2_u32);
    rounded.to_u64().unwrap_or(u64::MAX)
}

pub fn metrics_hit_ppm(metrics: &Metrics) -> u32 {
    if let Some(exact) = &metrics.exact_hit_rate {
        let num_big = exact.numerator() * BigUint::from(PPM);
        let den_big = exact.denominator();
        let rounded = (&num_big * 2_u32 + den_big) / (den_big * 2_u32);
        return rounded.to_u32().unwrap_or(PPM).min(PPM);
    }
    let scored = metrics.scored_rounds();
    if scored == 0 {
        return 0;
    }
    let rounds = u64::from(scored);
    let num = u64::from(metrics.hits) * u64::from(PPM);
    ((num * 2 + rounds) / (2 * rounds)).min(u64::from(PPM)) as u32
}

fn measure_round_counter(
    snapshot: &ResolvedSnapshot,
    cap: Amount,
) -> Option<(Metrics, BTreeSet<RoundAward>)> {
    let analysis = snapshot
        .composed()?
        .try_round_counter_analysis()
        .ok()
        .flatten()?;
    if analysis.validate_cap(Some(cap)).is_err() {
        return None;
    }
    let rounds = u32::try_from(analysis.total_combinations).ok()?;
    let rounds_big = BigUint::from(rounds);
    let wager = snapshot.wager();
    let rtp_num = analysis.stationary_rtp.numerator() * &rounds_big * BigUint::from(wager.0);
    let rtp_den = analysis.stationary_rtp.denominator();
    let max_units = u128::from(cap.0).saturating_mul(u128::from(rounds));
    let total_units = ((&rtp_num * 2_u32 + rtp_den) / (rtp_den * 2_u32))
        .to_u128()?
        .min(max_units);
    let hit_num = analysis.stationary_hit_rate.numerator() * &rounds_big;
    let hit_den = analysis.stationary_hit_rate.denominator();
    let hits = ((&hit_num * 2_u32 + hit_den) / (hit_den * 2_u32))
        .to_u32()?
        .min(rounds);
    let payouts: BTreeSet<RoundAward> = analysis
        .stationary_payouts
        .keys()
        .map(|&p| RoundAward::from(p))
        .collect();
    let distinct_payouts = payouts.len();
    let metrics = Metrics {
        rounds,
        eligible_rounds: Some(rounds),
        hits,
        total_units,
        wager,
        distinct_payouts,
        max_payout: Some(RoundAward(u128::from(analysis.max_combined_award.0))),
        clipped: 0,
        over_limit: 0,
        excluded: 0,
        unclassified: 0,
        exact_rtp: Some(analysis.stationary_rtp.clone()),
        exact_hit_rate: Some(analysis.stationary_hit_rate.clone()),
    };
    Some((metrics, payouts))
}

fn measure_classic_stops(
    snapshot: &ResolvedSnapshot,
    stops: &[[u32; 5]],
    cap: Amount,
) -> Option<(Metrics, BTreeSet<RoundAward>)> {
    let definition = &snapshot.snapshot().definition;
    let policy = snapshot.maximum_return_policy();
    let cap_u128 = u128::from(cap.0);
    let evaluator = CyclicLines::new(definition);
    let mut total_units = 0_u128;
    let mut hits = 0_u32;
    let mut eligible_rounds = 0_u32;
    let mut clipped = 0_u32;
    let mut over_limit = 0_u32;
    let mut excluded = 0_u32;
    let mut max_payout: Option<RoundAward> = None;
    let mut payouts = BTreeSet::new();
    for &tuple in stops {
        let raw = evaluator.raw_total_at(definition, tuple);
        let outcome = FastRoundOutcome::from_single_spin(raw, cap, policy);
        if policy.is_some() {
            over_limit += u32::from(outcome.raw_award.0 > cap_u128);
            clipped += u32::from(outcome.raw_award.0 > outcome.credited_award.0);
            excluded += u32::from(!outcome.pool_eligible);
            max_payout = max_payout.max(Some(outcome.raw_award));
        }
        if !outcome.pool_eligible {
            continue;
        }
        eligible_rounds += 1;
        total_units = total_units.checked_add(outcome.credited_award.0)?;
        hits += u32::from(outcome.credited_award.0 != 0);
        payouts.insert(outcome.credited_award);
    }
    let rounds = stops.len() as u32;
    let wager = snapshot.wager();
    let metrics = if policy.is_some() {
        Metrics {
            rounds,
            hits,
            total_units,
            distinct_payouts: payouts.len(),
            wager,
            eligible_rounds: Some(eligible_rounds),
            clipped,
            over_limit,
            excluded,
            unclassified: 0,
            max_payout,
            exact_rtp: None,
            exact_hit_rate: None,
        }
    } else {
        Metrics::basic(rounds, hits, total_units, payouts.len()).with_wager(wager)
    };
    Some((metrics, payouts))
}

/// Deterministically compact checkpoint history and eval cache for long `UntilTarget` runs,
/// preserving Gen 0, recent breakthroughs, and the most recent generation tail.
fn compact_checkpoint(state: &mut GeneticCheckpoint) {
    if state.eval_cache.len() > MAX_EVAL_CACHE_ENTRIES {
        let mut keep: BTreeSet<String> = state
            .current_population
            .iter()
            .map(|m| m.snapshot_hash.clone())
            .collect();
        keep.extend(state.archive.keys().cloned());
        keep.insert(state.baseline_hash.clone());
        state.eval_cache.retain(|h, _| keep.contains(h));
    }
    if state.generations.len() > MAX_STORED_GENERATIONS {
        let len = state.generations.len();
        let tail_keep = 39_usize.min(len.saturating_sub(1));
        let tail_start = len.saturating_sub(tail_keep);
        let mut keep_indices = BTreeSet::new();
        keep_indices.insert(0);
        for idx in tail_start..len {
            keep_indices.insert(idx);
        }
        let middle_budget = MAX_STORED_GENERATIONS.saturating_sub(keep_indices.len());
        let breakthroughs: Vec<usize> = (1..tail_start)
            .filter(|&i| state.generations[i].is_breakthrough)
            .collect();
        let bt_start = breakthroughs.len().saturating_sub(middle_budget);
        for &idx in &breakthroughs[bt_start..] {
            keep_indices.insert(idx);
        }
        let remaining = MAX_STORED_GENERATIONS.saturating_sub(keep_indices.len());
        if remaining > 0 && tail_start > 1 {
            let candidates: Vec<usize> = (1..tail_start)
                .filter(|i| !keep_indices.contains(i))
                .collect();
            if candidates.len() <= remaining {
                keep_indices.extend(candidates);
            } else {
                for slot in 0..remaining {
                    let pick = (slot * candidates.len()) / remaining;
                    keep_indices.insert(candidates[pick]);
                }
            }
        }
        let mut compacted = Vec::with_capacity(keep_indices.len());
        for (idx, snap) in state.generations.drain(..).enumerate() {
            if keep_indices.contains(&idx) {
                compacted.push(snap);
            }
        }
        state.generations = compacted;
    }
}

struct SeedAccumulator {
    wager: Amount,
    payouts: BTreeSet<RoundAward>,
    total_units: u128,
    hits: u32,
    rounds: u32,
    eligible_rounds: u32,
    clipped: u32,
    over_limit: u32,
    excluded: u32,
    unclassified: u32,
    max_payout: Option<RoundAward>,
    mean: f64,
    m2: f64,
    count: u64,
}

impl SeedAccumulator {
    fn new(wager: Amount) -> Self {
        Self {
            wager,
            payouts: BTreeSet::new(),
            total_units: 0,
            hits: 0,
            rounds: 0,
            eligible_rounds: 0,
            clipped: 0,
            over_limit: 0,
            excluded: 0,
            unclassified: 0,
            max_payout: None,
            mean: 0.0,
            m2: 0.0,
            count: 0,
        }
    }

    /// Play `seeds` on `pool` in fixed chunks and fold every chunk in exact seed order, so the
    /// order-sensitive `f64` moments are bit-identical on any thread count.
    fn ingest_with_pool(
        &mut self,
        snapshot: &ResolvedSnapshot,
        seeds: &[Seed],
        cap: Amount,
        pool: &ComputePool,
    ) -> bool {
        debug_assert_eq!(self.wager, snapshot.wager());
        let policy = snapshot.maximum_return_policy();
        let cap_u128 = u128::from(cap.0);
        let wager_f64 = self.wager.0 as f64;
        let classic_eval = (snapshot.snapshot().evaluator_version
            == lines::LINES_EVALUATOR_VERSION)
            .then(|| CyclicLines::new(&snapshot.snapshot().definition));
        let classic_lengths = classic_eval.as_ref().map(|_| {
            snapshot
                .snapshot()
                .definition
                .strips
                .each_ref()
                .map(|strip| NonZeroU32::new(strip.len() as u32).expect("validated strip lengths"))
        });

        let play = |&seed: &Seed| -> Result<FastRoundOutcome, RoundError> {
            let (Some(eval), Some(lengths)) = (&classic_eval, classic_lengths) else {
                return fast_round_outcome(snapshot, seed, cap);
            };
            let mut stream =
                DrawStream::new(snapshot.stream_version(), seed).map_err(RoundError::Stream)?;
            let mut stops = [0_u32; 5];
            for (stop, length) in stops.iter_mut().zip(lengths) {
                *stop = stream.draw(length).map_err(RoundError::Stream)?.value;
            }
            let raw = eval.raw_total_at(&snapshot.snapshot().definition, stops);
            Ok(FastRoundOutcome::from_single_spin(raw, cap, policy))
        };

        for chunk in seeds.chunks(SEED_CHUNK_SIZE) {
            for round_result in pool.par_map_ordered(chunk, play) {
                let outcome = match round_result {
                    Ok(outcome) => outcome,
                    Err(err) if err.is_unclassified_attempt(snapshot) => {
                        self.unclassified += 1;
                        continue;
                    }
                    Err(_) => return false,
                };

                if policy.is_some() {
                    self.over_limit += u32::from(outcome.raw_award.0 > cap_u128);
                    self.clipped += u32::from(outcome.raw_award.0 > outcome.credited_award.0);
                    self.excluded += u32::from(!outcome.pool_eligible);
                    self.max_payout = self.max_payout.max(Some(outcome.raw_award));
                }

                if !outcome.pool_eligible {
                    continue;
                }

                self.eligible_rounds += 1;
                let Some(next_total) = self.total_units.checked_add(outcome.credited_award.0)
                else {
                    return false;
                };
                self.total_units = next_total;
                self.hits += u32::from(outcome.credited_award.0 != 0);
                self.payouts.insert(outcome.credited_award);

                self.count += 1;
                let x = (outcome.credited_award.0 as f64) / wager_f64;
                let delta = x - self.mean;
                self.mean += delta / (self.count as f64);
                let delta2 = x - self.mean;
                self.m2 += delta * delta2;
            }
        }
        self.rounds = self.rounds.saturating_add(seeds.len() as u32);
        true
    }

    fn snapshot(
        &self,
        policy: Option<MaximumReturnPolicy>,
    ) -> (Metrics, Option<HoldoutConfidence>, BTreeSet<RoundAward>) {
        let include_policy_fields = policy.is_some() || self.unclassified > 0;
        let metrics = Metrics {
            rounds: self.rounds,
            hits: self.hits,
            total_units: self.total_units,
            distinct_payouts: self.payouts.len(),
            wager: self.wager,
            eligible_rounds: include_policy_fields.then_some(self.eligible_rounds),
            clipped: self.clipped,
            over_limit: self.over_limit,
            excluded: self.excluded,
            unclassified: self.unclassified,
            max_payout: policy.is_some().then_some(self.max_payout).flatten(),
            exact_rtp: None,
            exact_hit_rate: None,
        };
        let confidence = compute_holdout_confidence(&metrics, self.m2);
        (metrics, confidence, self.payouts.clone())
    }
}

/// Training-only variance-reduced conditional-expectation estimator for `v8` composed games
/// with one or more features.
///
/// Decomposes total round expectation by the Law of Total Expectation:
/// 1. Runs a base-spin micro-batch under the real trigger timing (`initial` / `settled` /
///    `accumulated`) to estimate empirical trigger probabilities `P(combo)` (including
///    simultaneous sibling triggers) and capture real base trigger states (base payout +
///    frozen trigger grids for `carryTriggerHolds`).
/// 2. Runs forced-entry feature micro-batches starting from those captured real base trigger
///    states to estimate `E[round_payout | combo]` and `P(hit | combo)` with far lower variance
///    than raw natural rounds on rare features.
/// 3. Falls back cleanly (`None`) to unbiased natural training whenever `StepLimit` occurs or
///    when base+feature cap coupling applies under `HardStop`, `CappedContinuation`, or
///    `PoolExclusion`.
///
/// **Honesty invariant:** MUST ONLY be used for GA training fitness ranking. All `16k`
/// screening, holdout, and `256k` deep confirmation evaluations MUST run strictly on unbiased
/// natural rounds (`measure_seeds_fast_with_pool` / `SeedAccumulator::ingest_with_pool`).
pub fn measure_composed_training_cv(
    snapshot: &ResolvedSnapshot,
    seeds: &[Seed],
    cap: Amount,
) -> Option<(Metrics, BTreeSet<RoundAward>)> {
    measure_composed_training_cv_with_pool(snapshot, seeds, cap, &ComputePool::single_threaded())
}

/// Same as [`measure_composed_training_cv`], evaluating on `pool` with identical results.
pub fn measure_composed_training_cv_with_pool(
    snapshot: &ResolvedSnapshot,
    seeds: &[Seed],
    cap: Amount,
    pool: &ComputePool,
) -> Option<(Metrics, BTreeSet<RoundAward>)> {
    measure_composed_training_cv_inner(snapshot, seeds, cap, true, pool)
}

#[inline]
fn splitmix64(state: &mut u64) -> u64 {
    *state = state.wrapping_add(0x9e37_79b9_7f4a_7c15);
    let mut z = *state;
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    z ^ (z >> 31)
}

fn measure_composed_training_cv_inner(
    snapshot: &ResolvedSnapshot,
    seeds: &[Seed],
    cap: Amount,
    reject_cap_or_common: bool,
    pool: &ComputePool,
) -> Option<(Metrics, BTreeSet<RoundAward>)> {
    let comp = snapshot.composed()?;
    if comp.features.is_empty() || comp.is_buy_bonus() || seeds.is_empty() || cap.0 == 0 {
        return None;
    }
    let policy = snapshot.maximum_return_policy();
    let policy_kind = policy.map(|p| p.kind);
    let is_natural_limit = policy_kind == Some(PolicyKind::NaturalLimit);
    let is_capped_continuation = policy_kind == Some(PolicyKind::CappedContinuation);
    let is_pool_exclusion = policy_kind == Some(PolicyKind::PoolExclusion);
    let cap_u128 = u128::from(cap.0);
    let target_rounds = seeds.len() as u32;

    // 1. Base-spin micro-batch: 4x training rounds (scaling monotonically up to 16,384 so
    //    adaptive fine-tuning bumps strictly increase precision) for sharp P(trigger) and E[base].
    let n_base = target_rounds.saturating_mul(4).clamp(1_024, 16_384);
    let base_seeds = derive_seeds(b"emotiona-ga-ce-base-v3", seeds[0], n_base);

    const MAX_STATES_PER_COMBO: usize = 2_048;
    struct ComboBucket {
        count: u64,
        states: Vec<composed::FastBaseSpin>,
    }

    let mut reservoir_rng = u64::from_le_bytes(seeds[0][..8].try_into().expect("8 bytes"));
    let mut non_trig_units = 0_u128;
    let mut non_trig_hits = 0_u64;
    let mut non_trig_clipped = 0_u64;
    let mut non_trig_over_limit = 0_u64;
    let mut non_trig_excluded = 0_u64;
    let mut combos: BTreeMap<u8, ComboBucket> = BTreeMap::new();
    let mut payouts: BTreeSet<RoundAward> = BTreeSet::new();
    let mut max_payout: Option<RoundAward> = None;

    // Small chunks bound in-flight trigger states and let a cap hit end the Gen 0 probe early.
    for chunk in base_seeds.chunks(CV_BASE_CHUNK_SIZE) {
        let spins =
            pool.par_map_ordered(chunk, |&seed| composed::fast_base_spin(snapshot, seed, cap));
        for spin in spins {
            let spin = spin.ok()?;
            let base_cap_hit = spin.hit_hard_cap
                || spin.raw_award >= cap_u128
                || (is_pool_exclusion && spin.credited_award > cap_u128);
            if reject_cap_or_common && !is_natural_limit && base_cap_hit {
                // Base spin collided with cap under HardStop / CappedContinuation / PoolExclusion:
                // fall back cleanly to unbiased natural training.
                return None;
            }
            if spin.trigger_mask == 0 {
                let pool_eligible = !is_pool_exclusion || spin.credited_award <= cap_u128;
                if pool_eligible {
                    non_trig_units = non_trig_units.checked_add(spin.credited_award)?;
                    non_trig_hits += u64::from(spin.credited_award > 0);
                    if is_capped_continuation && spin.raw_award > spin.credited_award {
                        non_trig_clipped += 1;
                    }
                    if is_natural_limit && spin.raw_award > cap_u128 {
                        non_trig_over_limit += 1;
                    }
                    payouts.insert(RoundAward(spin.credited_award));
                } else {
                    non_trig_excluded += 1;
                }
                max_payout = max_payout.max(Some(RoundAward(spin.raw_award)));
            } else {
                let bucket = combos
                    .entry(spin.trigger_mask)
                    .or_insert_with(|| ComboBucket {
                        count: 0,
                        states: Vec::new(),
                    });
                bucket.count += 1;
                if bucket.states.len() < MAX_STATES_PER_COMBO {
                    bucket.states.push(spin);
                } else {
                    // Reservoir sampling keeps stored trigger states an unbiased uniform sample
                    // across all `bucket.count` observed triggers.
                    let slot = (splitmix64(&mut reservoir_rng) % bucket.count) as usize;
                    if slot < MAX_STATES_PER_COMBO {
                        bucket.states[slot] = spin;
                    }
                }
            }
        }
    }

    // 2. Forced-entry feature micro-batches starting strictly from real captured base trigger states.
    let mut total_units_ratio = Ratio::new(BigUint::from(non_trig_units), BigUint::from(n_base));
    let mut hit_ratio = Ratio::new(BigUint::from(non_trig_hits), BigUint::from(n_base));
    let mut clipped_ratio = Ratio::new(BigUint::from(non_trig_clipped), BigUint::from(n_base));
    let mut over_limit_ratio =
        Ratio::new(BigUint::from(non_trig_over_limit), BigUint::from(n_base));
    let mut excluded_ratio = Ratio::new(BigUint::from(non_trig_excluded), BigUint::from(n_base));

    if !combos.is_empty() {
        let base_per_combo =
            (((target_rounds as usize) / 2).clamp(64, 1_024) / combos.len()).max(64);
        for (&combo, bucket) in &combos {
            let expected_natural = ((u128::from(bucket.count) * u128::from(target_rounds))
                .div_ceil(u128::from(n_base))) as usize;
            if reject_cap_or_common && expected_natural >= 1_024 {
                // Ultra-common feature where natural rounds already collect >= 1,024 triggers:
                // unbiased natural training is faster and already low-variance.
                return None;
            }
            // Ensure BOTH stored trigger states S and forced evaluations m are >= 2 * E[natural triggers]
            // across 0..1,024 expected triggers so both between-state (P^2*sigma_b^2/S) and
            // within-state (P^2*sigma_w^2/m) terms stay <= 0.5x natural variance.
            let target_evals = base_per_combo
                .max(expected_natural.saturating_mul(2))
                .min(MAX_STATES_PER_COMBO);
            let used_states = bucket.states.len().min(target_evals.max(1));
            let reps_per_state = target_evals.div_ceil(used_states).max(1);
            let total_evals = (used_states * reps_per_state) as u32;
            let mut domain = Vec::with_capacity(24);
            domain.extend_from_slice(b"emotiona-ga-ce-feat-v3");
            domain.push(combo);
            let feat_seeds = derive_seeds(&domain, seeds[0], total_evals);
            let mut combo_units = 0_u128;
            let mut combo_hits = 0_u64;
            let mut combo_clipped = 0_u64;
            let mut combo_over_limit = 0_u64;
            let mut combo_excluded = 0_u64;
            let jobs: Vec<(&Seed, &composed::FastBaseSpin)> = feat_seeds
                .iter()
                .zip(bucket.states[..used_states].iter().cycle())
                .collect();
            for chunk in jobs.chunks(CV_FEATURE_CHUNK_SIZE) {
                let outcomes = pool.par_map_ordered(chunk, |&(&seed, state)| {
                    composed::fast_forced_features(snapshot, seed, cap, combo, state)
                });
                for outcome in outcomes {
                    let outcome = outcome.ok()?;
                    if reject_cap_or_common
                        && !is_natural_limit
                        && (!outcome.pool_eligible
                            || outcome.raw_award.0 >= cap_u128
                            || outcome.raw_award.0 > outcome.credited_award.0)
                    {
                        // Base+feature cap coupling detected under HardStop / CappedContinuation /
                        // PoolExclusion: fall back cleanly to unbiased natural training.
                        return None;
                    }
                    if outcome.pool_eligible {
                        combo_units = combo_units.checked_add(outcome.credited_award.0)?;
                        combo_hits += u64::from(outcome.credited_award.0 > 0);
                        if is_capped_continuation && outcome.raw_award.0 > outcome.credited_award.0
                        {
                            combo_clipped += 1;
                        }
                        if is_natural_limit && outcome.raw_award.0 > cap_u128 {
                            combo_over_limit += 1;
                        }
                        payouts.insert(outcome.credited_award);
                    } else {
                        combo_excluded += 1;
                    }
                    max_payout = max_payout.max(Some(outcome.raw_award));
                }
            }
            let denom = BigUint::from(n_base) * BigUint::from(total_evals);
            let weight = BigUint::from(bucket.count);
            total_units_ratio += Ratio::new(&weight * BigUint::from(combo_units), denom.clone());
            hit_ratio += Ratio::new(&weight * BigUint::from(combo_hits), denom.clone());
            if is_capped_continuation && combo_clipped > 0 {
                clipped_ratio += Ratio::new(&weight * BigUint::from(combo_clipped), denom.clone());
            }
            if is_natural_limit && combo_over_limit > 0 {
                over_limit_ratio +=
                    Ratio::new(&weight * BigUint::from(combo_over_limit), denom.clone());
            }
            if is_pool_exclusion && combo_excluded > 0 {
                excluded_ratio += Ratio::new(&weight * BigUint::from(combo_excluded), denom);
            }
        }
    }

    // 3. Scale exact rational conditional expectation to `target_rounds` for GA training metrics.
    let rounds_big = BigUint::from(target_rounds);
    let excluded = if is_pool_exclusion {
        (excluded_ratio * &rounds_big)
            .round()
            .to_integer()
            .to_u32()
            .unwrap_or(target_rounds)
            .min(target_rounds)
    } else {
        0
    };
    let scored_rounds = target_rounds.saturating_sub(excluded);
    let mut total_units = if scored_rounds == 0 {
        0
    } else {
        (total_units_ratio * &rounds_big)
            .round()
            .to_integer()
            .to_u128()?
    };
    if !is_natural_limit {
        total_units = total_units.min(cap_u128.saturating_mul(u128::from(scored_rounds)));
    }
    let mut hits = if scored_rounds == 0 || total_units == 0 {
        0
    } else {
        (hit_ratio * &rounds_big)
            .round()
            .to_integer()
            .to_u32()
            .unwrap_or(scored_rounds)
            .clamp(1, scored_rounds)
    };
    if total_units == 0 {
        hits = 0;
    }
    let clipped = if is_capped_continuation && scored_rounds > 0 {
        (clipped_ratio * &rounds_big)
            .round()
            .to_integer()
            .to_u32()
            .unwrap_or(scored_rounds)
            .min(scored_rounds)
    } else {
        0
    };
    let over_limit = if is_natural_limit {
        if scored_rounds == 0 {
            0
        } else {
            (over_limit_ratio * &rounds_big)
                .round()
                .to_integer()
                .to_u32()
                .unwrap_or(scored_rounds)
                .min(scored_rounds)
        }
    } else if is_capped_continuation {
        clipped
    } else if is_pool_exclusion {
        excluded
    } else {
        0
    };
    let distinct_payouts = if scored_rounds == 0 {
        0
    } else {
        payouts.len().clamp(1, scored_rounds as usize)
    };
    let metrics = Metrics {
        rounds: target_rounds,
        hits,
        total_units,
        distinct_payouts,
        wager: snapshot.wager(),
        eligible_rounds: policy.is_some().then_some(scored_rounds),
        clipped,
        over_limit,
        excluded,
        unclassified: 0,
        max_payout: policy.is_some().then_some(max_payout).flatten(),
        exact_rtp: None,
        exact_hit_rate: None,
    };
    Some((metrics, payouts))
}

/// Evaluate `snapshot` across `seeds` and compute both `Metrics` and nominal 95% confidence bounds.
/// Returns `None` for confidence when fewer than 2 eligible rounds are observed.
pub fn measure_seeds_fast(
    snapshot: &ResolvedSnapshot,
    seeds: &[Seed],
    cap: Amount,
) -> Option<(Metrics, Option<HoldoutConfidence>, BTreeSet<RoundAward>)> {
    measure_seeds_fast_with_pool(snapshot, seeds, cap, &ComputePool::single_threaded())
}

/// Same as [`measure_seeds_fast`], evaluating on `pool` with bit-identical results.
pub fn measure_seeds_fast_with_pool(
    snapshot: &ResolvedSnapshot,
    seeds: &[Seed],
    cap: Amount,
    pool: &ComputePool,
) -> Option<(Metrics, Option<HoldoutConfidence>, BTreeSet<RoundAward>)> {
    let mut acc = SeedAccumulator::new(snapshot.wager());
    if !acc.ingest_with_pool(snapshot, seeds, cap, pool) {
        return None;
    }
    Some(acc.snapshot(snapshot.maximum_return_policy()))
}

fn compute_holdout_confidence(metrics: &Metrics, m2: f64) -> Option<HoldoutConfidence> {
    let scored = metrics.scored_rounds();
    if scored < 2 || metrics.wager.0 == 0 {
        return None;
    }
    let n = f64::from(scored);
    let rtp_mean = (metrics.total_units as f64) / (n * (metrics.wager.0 as f64));
    let variance = (m2 / (n - 1.0)).max(0.0);
    let rtp_se = (variance / n).sqrt();
    let rtp_half = Z_95 * rtp_se;
    let rtp_low_ppm = ((rtp_mean - rtp_half).max(0.0) * f64::from(PPM)).round() as u64;
    let rtp_high_ppm = ((rtp_mean + rtp_half).max(0.0) * f64::from(PPM)).round() as u64;
    let rtp_se_ppm = (rtp_se * f64::from(PPM)).round() as u64;

    // Wilson 95% score interval for hit rate.
    let p = f64::from(metrics.hits) / n;
    let z2 = Z_95 * Z_95;
    let denom = 1.0 + z2 / n;
    let center = (p + z2 / (2.0 * n)) / denom;
    let margin = (Z_95 / denom) * ((p * (1.0 - p) + z2 / (4.0 * n)) / n).max(0.0).sqrt();
    let hit_low_ppm = ((center - margin).clamp(0.0, 1.0) * f64::from(PPM)).round() as u32;
    let hit_high_ppm = ((center + margin).clamp(0.0, 1.0) * f64::from(PPM)).round() as u32;

    Some(HoldoutConfidence {
        rtp_low_ppm,
        rtp_high_ppm,
        rtp_se_ppm,
        hit_low_ppm,
        hit_high_ppm,
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::resolution::resolve_lines;

    fn assert_studio_wire_invariants(m: &Metrics, cap: Amount, policy_kind: &str) {
        let allow_uncapped = policy_kind == "natural-limit";
        let eligible = m.eligible_rounds.unwrap_or(m.rounds);
        assert!(
            eligible + m.excluded + m.unclassified <= m.rounds,
            "{policy_kind}: eligible ({eligible}) + excluded ({}) + unclassified ({}) > rounds ({})",
            m.excluded,
            m.unclassified,
            m.rounds
        );
        assert!(
            m.hits <= eligible,
            "{policy_kind}: hits ({}) > eligible ({eligible})",
            m.hits
        );
        if eligible == 0 {
            assert_eq!(
                m.total_units, 0,
                "{policy_kind}: zero eligible must have 0 units"
            );
            assert_eq!(m.hits, 0, "{policy_kind}: zero eligible must have 0 hits");
            assert_eq!(
                m.distinct_payouts, 0,
                "{policy_kind}: zero eligible must have 0 distinct_payouts"
            );
        } else {
            assert!(
                m.distinct_payouts >= 1 && m.distinct_payouts <= eligible as usize,
                "{policy_kind}: distinct_payouts ({}) must be in 1..={eligible}",
                m.distinct_payouts
            );
        }
        if !allow_uncapped {
            assert!(
                m.total_units <= u128::from(cap.0) * u128::from(eligible),
                "{policy_kind}: total_units ({}) exceeded cap * eligible",
                m.total_units
            );
        }
        if policy_kind == "pool-exclusion" {
            assert_eq!(m.over_limit, m.excluded);
        } else if policy_kind == "capped-continuation" {
            assert_eq!(m.over_limit, m.clipped);
        }
    }

    #[test]
    fn cv_relaxed_path_enforces_studio_wire_invariants_on_clipped_excluded_and_zero_eligible() {
        let classic_win_rules = json!({
            "between": "sum",
            "stack": "highest",
            "rules": [{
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
            }],
            "wilds": [],
            "multipliers": []
        });
        let make_doc = |policy_kind: &str, a3: &str, coin_hi: &str| {
            json!({
                "version": 1,
                "evaluatorVersion": 8,
                "streamVersion": 1,
                "id": format!("cv-relaxed-unit-{policy_kind}"),
                "modeId": "base",
                "dimensions": { "reels": 5, "rows": 3 },
                "maximumReturnPolicy": { "version": 1, "kind": policy_kind },
                "winRules": classic_win_rules,
                "modes": [
                    {
                        "id": "base",
                        "symbols": ["A", "B", "S"],
                        "independentWeights": [["A", 6], ["B", 4], ["S", 2]],
                        "lines": [
                            { "id": "top", "rows": [0, 0, 0, 0, 0] },
                            { "id": "mid", "rows": [1, 1, 1, 1, 1] },
                            { "id": "bot", "rows": [2, 2, 2, 2, 2] }
                        ],
                        "awards": [
                            { "symbolId": "A", "count": 3, "amount": [a3], "quantize": "exact" },
                            { "symbolId": "A", "count": 4, "amount": ["8"], "quantize": "exact" },
                            { "symbolId": "A", "count": 5, "amount": ["12"], "quantize": "exact" },
                            { "symbolId": "B", "count": 3, "amount": ["1"], "quantize": "exact" }
                        ]
                    },
                    {
                        "id": "hold-spin",
                        "parent": "base",
                        "independentWeights": [["A", 5], ["B", 5], ["S", 3]],
                        "gridEffects": {
                            "repeat": "none",
                            "limit": 0,
                            "actions": [{
                                "id": "lock-coins",
                                "kind": "lock",
                                "select": { "kind": "symbol", "id": "S" },
                                "values": [
                                    ["1000000", 2],
                                    ["1250000", 2],
                                    ["1750000", 2],
                                    ["2500000", 2],
                                    [coin_hi, 2]
                                ],
                                "scope": "feature"
                            }]
                        }
                    }
                ],
                "features": [{
                    "modeId": "hold-spin",
                    "priority": 10,
                    "trigger": {
                        "symbolId": "S",
                        "from": ["base"],
                        "entryThreshold": 3,
                        "timing": "initial"
                    },
                    "behavior": {
                        "kind": "reset",
                        "initialSpins": 3,
                        "carryTriggerHolds": true,
                        "fullGridBonus": "25000000",
                        "multiplier": {
                            "initial": 1,
                            "increment": 0,
                            "stepOn": "spin",
                            "resetPerSpin": false,
                            "multiplyCoins": false
                        }
                    }
                }]
            })
        };

        let pool = ComputePool::single_threaded();
        let seeds_pe = derive_seeds(b"cv-relaxed-unit-pe", [33; 32], 12);
        let seeds = derive_seeds(b"cv-relaxed-unit", [33; 32], 32);

        // 1. Pool exclusion with partial exclusion AND more raw distinct payouts than scored_rounds
        //    (specifically exercising the distinct_payouts <= eligible_rounds clamp).
        let pe_snap =
            resolve_lines(&make_doc("pool-exclusion", "3", "4000000").to_string()).unwrap();
        let pe_cap = Amount(5_000_000);
        let (pe_m, pe_payouts) =
            measure_composed_training_cv_inner(&pe_snap, &seeds_pe, pe_cap, false, &pool).unwrap();
        assert!(
            pe_m.excluded > 0,
            "must exercise excluded > 0 under pool-exclusion"
        );
        assert!(
            pe_m.eligible_rounds.unwrap_or(0) > 0,
            "expected partial exclusion with positive eligible_rounds"
        );
        assert!(
            pe_payouts.len() > pe_m.eligible_rounds.unwrap() as usize,
            "raw payouts ({}) must exceed eligible_rounds ({}) so the distinct_payouts clamp is provably exercised",
            pe_payouts.len(),
            pe_m.eligible_rounds.unwrap()
        );
        assert_studio_wire_invariants(&pe_m, pe_cap, "pool-exclusion");

        // 2. Pool exclusion with extreme cap where EVERY non-zero payout exceeds cap and
        //    even 0-payout rounds can be overwhelmed: verify scored_rounds == 0 forces
        //    total_units == 0, hits == 0, distinct_payouts == 0.
        let pe_zero_doc = json!({
            "version": 1,
            "evaluatorVersion": 8,
            "streamVersion": 1,
            "id": "cv-relaxed-pe-zero",
            "modeId": "base",
            "dimensions": { "reels": 5, "rows": 3 },
            "maximumReturnPolicy": { "version": 1, "kind": "pool-exclusion" },
            "winRules": classic_win_rules,
            "modes": [
                {
                    "id": "base",
                    "symbols": ["A", "S"],
                    "independentWeights": [["A", 10], ["S", 1]],
                    "lines": [
                        { "id": "top", "rows": [0, 0, 0, 0, 0] },
                        { "id": "mid", "rows": [1, 1, 1, 1, 1] },
                        { "id": "bot", "rows": [2, 2, 2, 2, 2] }
                    ],
                    "awards": [
                        { "symbolId": "A", "count": 3, "amount": ["5"], "quantize": "exact" }
                    ]
                },
                {
                    "id": "free-spins",
                    "parent": "base"
                }
            ],
            "features": [{
                "modeId": "free-spins",
                "priority": 10,
                "trigger": {
                    "symbolId": "S",
                    "from": ["base"],
                    "entryThreshold": 3,
                    "timing": "initial"
                },
                "behavior": {
                    "kind": "additive",
                    "initialSpins": 2,
                    "retriggerThreshold": 5,
                    "retriggerSpins": 1,
                    "multiplier": {
                        "initial": 1,
                        "increment": 0,
                        "stepOn": "spin",
                        "resetPerSpin": false,
                        "multiplyCoins": false
                    }
                }
            }]
        });
        let pe_zero_snap = resolve_lines(&pe_zero_doc.to_string()).unwrap();
        let tiny_cap = Amount(1_000_000);
        let (pe_zero_m, _) =
            measure_composed_training_cv_inner(&pe_zero_snap, &seeds, tiny_cap, false, &pool)
                .unwrap();
        assert_eq!(
            pe_zero_m.eligible_rounds,
            Some(0),
            "must exercise scored_rounds == 0 under pool-exclusion"
        );
        assert_studio_wire_invariants(&pe_zero_m, tiny_cap, "pool-exclusion");

        // 3. Capped continuation with clipped > 0.
        let cc_snap =
            resolve_lines(&make_doc("capped-continuation", "3", "4000000").to_string()).unwrap();
        let (cc_m, _) =
            measure_composed_training_cv_inner(&cc_snap, &seeds, pe_cap, false, &pool).unwrap();
        assert!(
            cc_m.clipped > 0,
            "must exercise clipped > 0 under capped-continuation"
        );
        assert_studio_wire_invariants(&cc_m, pe_cap, "capped-continuation");

        // 4. Natural limit with over_limit > 0.
        let nl_snap =
            resolve_lines(&make_doc("natural-limit", "3", "4000000").to_string()).unwrap();
        let (nl_m, _) =
            measure_composed_training_cv_inner(&nl_snap, &seeds, pe_cap, false, &pool).unwrap();
        assert!(
            nl_m.over_limit > 0,
            "must exercise over_limit > 0 under natural-limit"
        );
        assert_studio_wire_invariants(&nl_m, pe_cap, "natural-limit");
    }

    #[test]
    fn pooled_seed_folding_keeps_the_exact_welford_bits_of_one_seed_at_a_time() {
        // Public confidence bounds round to whole ppm and would hide a few ULPs of drift, so
        // compare the raw accumulator moments.
        let snapshot =
            resolve_lines(include_str!("../../tests/fixtures/orchard-free-spins.json")).unwrap();
        let cap = Amount(10_000_000);
        let seeds = derive_seeds(b"welford-bits", [17; 32], 9_000);
        let bits =
            |acc: &SeedAccumulator| (acc.rounds, acc.count, acc.mean.to_bits(), acc.m2.to_bits());

        let mut reference = SeedAccumulator::new(snapshot.wager());
        let single = ComputePool::single_threaded();
        for seed in seeds.chunks(1) {
            assert!(reference.ingest_with_pool(&snapshot, seed, cap, &single));
        }
        assert!(reference.m2 > 0.0);

        for threads in [1, 2, 4, 8] {
            let pool = ComputePool::new(threads).unwrap();
            let mut acc = SeedAccumulator::new(snapshot.wager());
            assert!(acc.ingest_with_pool(&snapshot, &seeds, cap, &pool));
            assert_eq!(bits(&acc), bits(&reference), "{threads} threads");
        }
    }
}
