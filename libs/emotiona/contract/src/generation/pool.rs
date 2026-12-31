use super::{
    Discovery, Error, Generation, Outcome,
    fit::fitted_shares,
    is_zero,
    sampling::{ConditionalWeights, pick_seed},
};
use crate::{
    Amount,
    feasibility::{CoverageScope, DiversityMinima, PayoutStatus, Share},
    maximum_return::MaximumReturnStats,
    stream::Seed,
};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

/// Payout → replay pattern fingerprint → conditional share in basis points.
pub type PatternPins = BTreeMap<Amount, BTreeMap<String, u16>>;
pub(super) const FULL_SHARE: u64 = 10_000;

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bucket {
    pub payout: Amount,
    pub probability: Share,
    pub conditional_share: Option<Share>,
    pub missing_status: Option<PayoutStatus>,
    pub diversity: DiversityMinima,
    pub outcomes: Vec<Outcome>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retention_cap: Option<u32>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub saturated: bool,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pattern_share_per_seed: BTreeMap<String, Share>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    seed_shares: BTreeMap<u32, Share>,
    #[serde(skip)]
    conditional_weights: Option<ConditionalWeights>,
}

impl Bucket {
    pub fn probability_per_outcome(&self) -> Option<Share> {
        self.conditional_share
            .as_ref()
            .map(|conditional| &self.probability * conditional)
    }

    pub fn outcome_weights(&self) -> impl Iterator<Item = (&Outcome, Share)> {
        self.outcomes
            .iter()
            .zip(self.conditional_shares())
            .map(|(outcome, share)| (outcome, &self.probability * &share))
    }

    pub(super) fn conditional_shares(&self) -> impl Iterator<Item = Share> {
        self.outcomes.iter().map(|outcome| {
            self.conditional_share
                .as_ref()
                .or_else(|| self.seed_shares.get(&outcome.ordinal))
                .unwrap_or_else(|| &self.pattern_share_per_seed[&outcome.pattern_hash])
                .clone()
        })
    }

    fn refine(&mut self, pins: &BTreeMap<String, u16>) -> Result<(), Error> {
        let (mut shares, remainder) = pin_shares(&self.outcomes, pins)?;
        let automatic = self
            .outcomes
            .iter()
            .filter(|outcome| !pins.contains_key(&outcome.pattern_hash))
            .count() as u64;
        for outcome in &self.outcomes {
            if !pins.contains_key(&outcome.pattern_hash) {
                shares
                    .entry(outcome.pattern_hash.clone())
                    .or_insert_with(|| share(remainder, FULL_SHARE * automatic));
            }
        }
        self.conditional_weights = Some(ConditionalWeights::new(
            self.outcomes
                .iter()
                .map(|outcome| &shares[&outcome.pattern_hash]),
        )?);
        self.pattern_share_per_seed = shares;
        self.conditional_share = None;
        Ok(())
    }
}

pub(super) fn pin_shares(
    outcomes: &[Outcome],
    pins: &BTreeMap<String, u16>,
) -> Result<(BTreeMap<String, Share>, u64), Error> {
    let mut counts = BTreeMap::new();
    for outcome in outcomes {
        *counts.entry(outcome.pattern_hash.clone()).or_insert(0u64) += 1;
    }
    if outcomes.is_empty() || pins.keys().any(|key| !counts.contains_key(key)) {
        return Err(Error::InvalidPatternPins(
            "A pinned pattern has no retained seeds.",
        ));
    }
    let pinned: u64 = pins.values().copied().map(u64::from).sum();
    if pinned > FULL_SHARE {
        return Err(Error::InvalidPatternPins("Pinned shares exceed 100%."));
    }
    if pins.values().any(|&share| share == 0) {
        return Err(Error::InvalidPatternPins(
            "Every retained pattern must keep a positive share.",
        ));
    }
    let automatic: u64 = counts
        .iter()
        .filter(|(key, _)| !pins.contains_key(*key))
        .map(|(_, count)| count)
        .sum();
    let remainder = FULL_SHARE - pinned;
    if (automatic == 0) != (remainder == 0) {
        return Err(Error::InvalidPatternPins(
            "Leave a positive share for automatic patterns, or pin every pattern to a total of 100%.",
        ));
    }
    Ok((
        pins.iter()
            .map(|(key, &points)| (key.clone(), share(points.into(), FULL_SHARE * counts[key])))
            .collect(),
        remainder,
    ))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiversityShortfall {
    pub scope: CoverageScope,
    pub lower: Amount,
    pub upper: Amount,
    pub required: DiversityMinima,
    pub actual: DiversityMinima,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pool {
    run_hash: String,
    plan_hash: String,
    searched: u32,
    #[serde(skip_serializing_if = "is_zero")]
    unclassified_attempts: u32,
    #[serde(skip_serializing_if = "is_zero")]
    unscanned_probe_failures: u32,
    seed_budget: u32,
    buckets: Vec<Bucket>,
    missing_probability: Share,
    assigned_hit_rate: Share,
    assigned_rtp: Share,
    shortfalls: Vec<DiversityShortfall>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    saturated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    maximum_return: Option<MaximumReturnStats>,
}

impl Pool {
    pub fn run_hash(&self) -> &str {
        &self.run_hash
    }

    pub fn plan_hash(&self) -> &str {
        &self.plan_hash
    }

    pub fn searched(&self) -> u32 {
        self.searched
    }

    pub fn seed_budget(&self) -> u32 {
        self.seed_budget
    }

    pub fn buckets(&self) -> &[Bucket] {
        &self.buckets
    }

    pub fn unscanned_probe_failures(&self) -> u32 {
        self.unscanned_probe_failures
    }

    pub fn unclassified_attempts(&self) -> u32 {
        self.unclassified_attempts
    }

    pub fn maximum_return(&self) -> Option<MaximumReturnStats> {
        self.maximum_return
    }

    pub fn missing_probability(&self) -> &Share {
        &self.missing_probability
    }

    pub fn assigned_hit_rate(&self) -> &Share {
        &self.assigned_hit_rate
    }

    pub fn assigned_rtp(&self) -> &Share {
        &self.assigned_rtp
    }

    pub fn shortfalls(&self) -> &[DiversityShortfall] {
        &self.shortfalls
    }

    pub fn is_complete(&self) -> bool {
        self.missing_probability.is_zero() && self.shortfalls.is_empty()
    }

    /// True for a per-bucket run once every positive bucket has reached its
    /// retention cap.
    pub fn is_saturated(&self) -> bool {
        self.saturated
    }
}

impl Generation<'_> {
    pub fn build_pool(&self, discovery: &Discovery) -> Result<Pool, Error> {
        self.check_discovery(discovery)?;
        let mut by_payout: BTreeMap<Amount, Vec<Outcome>> = BTreeMap::new();
        for outcome in discovery.outcomes() {
            by_payout
                .entry(outcome.payout)
                .or_default()
                .push(outcome.clone());
        }
        let searched = discovery.searched();
        let seed_budget = self.settings.seed_budget;
        let missing = if searched == seed_budget {
            PayoutStatus::Exhausted
        } else {
            PayoutStatus::Unsearched
        };
        let mut pool = Pool {
            run_hash: self.run_hash.clone(),
            plan_hash: self.plan_hash.clone(),
            searched,
            unclassified_attempts: discovery.unclassified_attempts(),
            unscanned_probe_failures: discovery.unscanned_probe_failures(),
            seed_budget,
            buckets: Vec::new(),
            missing_probability: share(0, 1),
            assigned_hit_rate: share(0, 1),
            assigned_rtp: share(0, 1),
            shortfalls: Vec::new(),
            saturated: false,
            maximum_return: discovery.maximum_return(),
        };
        let mut positive_index = 0usize;
        for key in self.allocation.exacts() {
            let outcomes = by_payout.remove(&key.payout).unwrap_or_default();
            let diversity = count_diversity(outcomes.iter());
            pool.check_minima(
                CoverageScope::Exact,
                (key.payout, key.payout),
                key.minima,
                diversity,
            );
            if key.probability.is_zero() {
                continue;
            }
            let (retention_cap, saturated) = match (&self.retention, discovery.tracker()) {
                (Some(plan), Some(tracker)) => (
                    Some(plan.cap(positive_index)),
                    tracker.is_bucket_saturated(plan, positive_index),
                ),
                _ => (None, false),
            };
            positive_index += 1;
            let (conditional_share, missing_status) = if outcomes.is_empty() {
                pool.missing_probability = &pool.missing_probability + &key.probability;
                (None, Some(missing))
            } else {
                if key.payout.0 > 0 {
                    pool.assigned_hit_rate = &pool.assigned_hit_rate + &key.probability;
                }
                let contribution =
                    &key.probability * &Share::wager_ratio(key.payout, self.snapshot.wager());
                pool.assigned_rtp = &pool.assigned_rtp + &contribution;
                (Some(share(1, diversity.distinct_seeds)), None)
            };
            let mut bucket = Bucket {
                payout: key.payout,
                probability: key.probability.clone(),
                conditional_share,
                missing_status,
                diversity,
                outcomes,
                retention_cap,
                saturated,
                pattern_share_per_seed: BTreeMap::new(),
                seed_shares: BTreeMap::new(),
                conditional_weights: None,
            };
            if let Some(fit) = self.diversity_fits.get(&key.payout) {
                let empty = BTreeMap::new();
                let pins = self.pattern_pins.get(&key.payout).unwrap_or(&empty);
                let shares = fitted_shares(&bucket.outcomes, pins, fit)?;
                bucket.conditional_weights = Some(ConditionalWeights::new(shares.iter())?);
                bucket.seed_shares = bucket
                    .outcomes
                    .iter()
                    .map(|outcome| outcome.ordinal)
                    .zip(shares)
                    .collect();
                bucket.conditional_share = None;
            } else if let Some(pins) = self.pattern_pins.get(&key.payout) {
                if pins.is_empty() {
                    return Err(Error::InvalidPatternPins(
                        "A pinned pattern has no retained seeds.",
                    ));
                }
                bucket.refine(pins)?;
            }
            pool.buckets.push(bucket);
        }
        if self
            .pattern_pins
            .keys()
            .any(|payout| !self.weights.contains(*payout))
        {
            return Err(Error::InvalidPatternPins(
                "Choose a positive exact payout with retained seeds.",
            ));
        }
        if self
            .diversity_fits
            .keys()
            .any(|payout| !self.weights.contains(*payout))
        {
            return Err(Error::InvalidDiversityFit(
                "Choose a positive exact payout with retained seeds.",
            ));
        }

        for range in self.allocation.ranges() {
            let target = range.target();
            let bounds = (target.lower, target.upper);
            let first = pool
                .buckets
                .partition_point(|bucket| bucket.payout < bounds.0);
            let last = pool
                .buckets
                .partition_point(|bucket| bucket.payout <= bounds.1);
            let buckets = &pool.buckets[first..last];
            let remainder = count_diversity(
                buckets
                    .iter()
                    .filter(|bucket| range.allocated_keys().binary_search(&bucket.payout).is_ok())
                    .flat_map(|bucket| &bucket.outcomes),
            );
            let whole = count_diversity(buckets.iter().flat_map(|bucket| &bucket.outcomes));
            pool.check_minima(CoverageScope::Remainder, bounds, target.minima, remainder);
            pool.check_minima(
                CoverageScope::WholeRange,
                bounds,
                target.range_minima,
                whole,
            );
        }
        pool.saturated = self.retention.is_some()
            && !pool.buckets.is_empty()
            && pool.buckets.iter().all(|bucket| bucket.saturated);
        debug_assert_eq!(pool.saturated, discovery.is_saturated());
        Ok(pool)
    }

    /// Each play supplies fresh entropy. Two separate hash domains select the
    /// payout key and its conditional outcome. Missing mass blocks
    /// sampling. Diversity shortfalls remain available for readiness policy.
    pub fn sample<'pool>(&self, pool: &'pool Pool, entropy: Seed) -> Result<&'pool Outcome, Error> {
        self.check_run(&pool.run_hash)?;
        if !pool.missing_probability.is_zero() {
            return Err(Error::IncompleteCoverage);
        }
        let bucket = &pool.buckets[self.weights.pick_key(entropy)?];
        let index = match &bucket.conditional_weights {
            Some(weights) => weights.pick(entropy)?,
            None => pick_seed(entropy, bucket.outcomes.len())?,
        };
        Ok(&bucket.outcomes[index])
    }
}

impl Pool {
    fn check_minima(
        &mut self,
        scope: CoverageScope,
        (lower, upper): (Amount, Amount),
        required: DiversityMinima,
        actual: DiversityMinima,
    ) {
        if actual.distinct_seeds < required.distinct_seeds
            || actual.grids < required.grids
            || actual.patterns < required.patterns
            || actual.experiences < required.experiences
        {
            self.shortfalls.push(DiversityShortfall {
                scope,
                lower,
                upper,
                required,
                actual,
            });
        }
    }
}

pub(super) fn share(numerator: u64, denominator: u64) -> Share {
    Share::new(numerator, denominator).expect("nonzero pool denominator")
}

fn count_diversity<'a>(outcomes: impl Iterator<Item = &'a Outcome>) -> DiversityMinima {
    let mut seeds = 0;
    let mut grids = BTreeSet::new();
    let mut patterns = BTreeSet::new();
    let mut experiences = BTreeSet::new();
    for outcome in outcomes {
        seeds += 1;
        grids.insert(&outcome.grid_hash);
        patterns.insert(&outcome.pattern_hash);
        experiences.insert(&outcome.experience_hash);
    }
    DiversityMinima {
        distinct_seeds: seeds,
        grids: grids.len() as u64,
        patterns: patterns.len() as u64,
        experiences: experiences.len() as u64,
    }
}
