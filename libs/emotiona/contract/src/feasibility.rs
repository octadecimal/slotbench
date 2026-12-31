//! Resolve a v1 Lines target ledger into exact, replay-compatible payout weights.
mod exact;
mod support;

pub use exact::Share;
pub use support::{
    ExactPayoutEvidence, MAX_SEARCH_SEEDS, NaturalSupport, PayoutStatus, SnapshotIdentity,
    SupportError, SupportEvidence, inspect_support,
};

use crate::{Amount, composed::BASE_WAGER, resolution::ResolvedSnapshot};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

const MAX_TARGET_BUCKETS: usize = 256;
const MAX_INPUT_RATIO_BITS: u64 = 4_096;
const MAX_FROZEN_KEYS: usize = 1_024;
const MAX_OUTPUT_RATIO_BITS: u64 = 1_000_000;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct DiversityMinima {
    pub distinct_seeds: u64,
    pub grids: u64,
    pub patterns: u64,
    pub experiences: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExactTarget {
    pub payout: Amount,
    pub probability: Share,
    #[serde(default)]
    pub minima: DiversityMinima,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RangeTarget {
    pub lower: Amount,
    /// Inclusive. The editor subtracts one unit from an exclusive upper endpoint.
    pub upper: Amount,
    /// Unconditional mass remaining after the range's explicit exact payouts.
    pub probability: Share,
    /// Conditional mean of the remainder, in original wager multiples.
    pub mean: Option<Share>,
    #[serde(default)]
    pub minima: DiversityMinima,
    #[serde(default)]
    pub range_minima: DiversityMinima,
}

/// The evaluated ledger. Exact leaves (including zero-share carve-outs) and
/// range remainders are disjoint and contain unconditional mass.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlanInput {
    pub cap: Amount,
    pub hit_rate: Option<Share>,
    /// Target expected return in wager multiples (0.96 represents 96% RTP).
    pub rtp: Option<Share>,
    pub exacts: Vec<ExactTarget>,
    pub ranges: Vec<RangeTarget>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(
    tag = "code",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum Blocker {
    StaleEvidence,
    InvalidCap,
    TooManyBuckets {
        limit: usize,
    },
    ArithmeticLimit {
        max_bits: u64,
    },
    AllocationKeyLimit {
        limit: usize,
    },
    InvalidExact {
        payout: Amount,
    },
    InvalidRange {
        lower: Amount,
        upper: Amount,
    },
    ProbabilityTotal {
        actual: Share,
    },
    HitRateConflict {
        requested: Share,
        actual: Share,
    },
    ImpossiblePayout {
        payout: Amount,
    },
    EmptyRange {
        lower: Amount,
        upper: Amount,
    },
    RangeMeanOutsideBounds {
        lower: Amount,
        requested: Share,
        minimum: Share,
        maximum: Share,
    },
    RtpOutsideBounds {
        requested: Share,
        minimum: Share,
        maximum: Share,
    },
    RangeNeedsEvidence {
        lower: Amount,
        upper: Amount,
        status: PayoutStatus,
    },
    RtpNeedsEvidence {
        requested: Share,
        minimum: Share,
        maximum: Share,
        status: PayoutStatus,
    },
    ImpossibleDiversity {
        scope: CoverageScope,
        lower: Amount,
        upper: Amount,
        required: DiversityMinima,
        stop_count_upper_bound: u64,
    },
    ReweightingDisabled,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyEvidence {
    pub payout: Amount,
    pub reachability: PayoutStatus,
    pub replayed_seeds: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum CoverageScope {
    Exact,
    Remainder,
    WholeRange,
}

/// Coverage observations are for discovery. Pool verification still has to
/// prove odds, replay and mandatory diversity against the actual retained pool.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverageGap {
    pub scope: CoverageScope,
    pub lower: Amount,
    pub upper: Amount,
    pub required_seeds: u64,
    pub replayed_seeds: u64,
    pub status: PayoutStatus,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Assessment {
    pub blockers: Vec<Blocker>,
    pub keys: Vec<KeyEvidence>,
    pub coverage_gaps: Vec<CoverageGap>,
    pub export: ExportStatus,
    pub allocation: Option<FrozenAllocation>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ExportStatus {
    Blocked,
    RequiresPoolVerification,
}

/// An owned immutable handoff. Generation uses the positive exact weights and
/// retains all explicit leaves and range-level requirements for verification.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FrozenAllocation {
    version: u32,
    identity: SnapshotIdentity,
    #[serde(deserialize_with = "deserialize_frozen_exacts")]
    exacts: Vec<ExactTarget>,
    ranges: Vec<FrozenRange>,
    #[serde(deserialize_with = "Share::deserialize_archive")]
    hit_rate: Share,
    #[serde(deserialize_with = "Share::deserialize_archive")]
    rtp: Share,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FrozenRange {
    target: RangeTarget,
    allocated_keys: Vec<Amount>,
}

fn deserialize_frozen_exacts<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> Result<Vec<ExactTarget>, D::Error> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct FrozenExact {
        payout: Amount,
        #[serde(deserialize_with = "Share::deserialize_archive")]
        probability: Share,
        minima: DiversityMinima,
    }
    Vec::<FrozenExact>::deserialize(input).map(|exacts| {
        exacts
            .into_iter()
            .map(|value| ExactTarget {
                payout: value.payout,
                probability: value.probability,
                minima: value.minima,
            })
            .collect()
    })
}

impl FrozenRange {
    pub fn target(&self) -> &RangeTarget {
        &self.target
    }

    pub fn allocated_keys(&self) -> &[Amount] {
        &self.allocated_keys
    }
}

impl FrozenAllocation {
    pub fn identity(&self) -> &SnapshotIdentity {
        &self.identity
    }

    pub fn exacts(&self) -> &[ExactTarget] {
        &self.exacts
    }

    pub fn ranges(&self) -> &[FrozenRange] {
        &self.ranges
    }

    pub fn hit_rate(&self) -> &Share {
        &self.hit_rate
    }

    pub fn rtp(&self) -> &Share {
        &self.rtp
    }

    /// Identifies the frozen requirements and weighted keys separately from
    /// the math hash. Reassessing with new support can change the allocation.
    pub fn plan_hash(&self) -> String {
        let mut digest = Sha256::new();
        digest.update(b"emotiona-lines-allocation-v1\0");
        digest.update(serde_json::to_vec(self).expect("allocation uses serializable values"));
        format!("{:x}", digest.finalize())
    }

    pub fn matches(&self, snapshot: &ResolvedSnapshot, cap: Amount) -> bool {
        self.identity == SnapshotIdentity::new(snapshot, cap)
    }
}

impl Assessment {
    fn blocked(blockers: Vec<Blocker>, keys: Vec<KeyEvidence>) -> Self {
        Self {
            blockers,
            keys,
            coverage_gaps: Vec::new(),
            export: ExportStatus::Blocked,
            allocation: None,
        }
    }
}

fn validated_exacts(
    plan: &PlanInput,
    payout_limit: Amount,
) -> Result<BTreeMap<Amount, ExactTarget>, Box<Blocker>> {
    if plan.cap.0 == 0 {
        return Err(Box::new(Blocker::InvalidCap));
    }
    if plan.exacts.len().saturating_add(plan.ranges.len()) > MAX_TARGET_BUCKETS {
        return Err(Box::new(Blocker::TooManyBuckets {
            limit: MAX_TARGET_BUCKETS,
        }));
    }
    let mut exacts = BTreeMap::new();
    for exact in &plan.exacts {
        if exact.payout > payout_limit || exacts.insert(exact.payout, exact.clone()).is_some() {
            return Err(Box::new(Blocker::InvalidExact {
                payout: exact.payout,
            }));
        }
    }
    let mut upper = Amount(0);
    for range in &plan.ranges {
        if range.lower <= upper || range.lower > range.upper || range.upper > payout_limit {
            return Err(Box::new(Blocker::InvalidRange {
                lower: range.lower,
                upper: range.upper,
            }));
        }
        upper = range.upper;
    }
    // The product of distinct denominators bounds the common denominator
    // before the first sum. Repeated denominators do not increase that bound.
    let ratios = plan
        .exacts
        .iter()
        .map(|exact| &exact.probability)
        .chain(
            plan.ranges
                .iter()
                .flat_map(|range| [&range.probability].into_iter().chain(range.mean.as_ref())),
        )
        .chain(plan.hit_rate.as_ref())
        .chain(plan.rtp.as_ref());
    let mut denominators = BTreeSet::new();
    let mut work = 0;
    for ratio in ratios {
        if denominators.insert(ratio.denominator()) {
            work += ratio.denominator().bits();
        }
        if work > MAX_INPUT_RATIO_BITS || ratio.numerator().bits() > MAX_INPUT_RATIO_BITS {
            return Err(Box::new(Blocker::ArithmeticLimit {
                max_bits: MAX_INPUT_RATIO_BITS,
            }));
        }
    }
    let total = plan
        .exacts
        .iter()
        .map(|exact| &exact.probability)
        .chain(plan.ranges.iter().map(|range| &range.probability))
        .fold(Share::zero(), |sum, share| &sum + share);
    if total != Share::new(1, 1).expect("nonzero denominator") {
        return Err(Box::new(Blocker::ProbabilityTotal { actual: total }));
    }
    Ok(exacts)
}

#[derive(Clone)]
struct ContributionBounds {
    minimum: Share,
    maximum: Share,
}

impl ContributionBounds {
    fn point(point: Share) -> Self {
        Self {
            minimum: point.clone(),
            maximum: point,
        }
    }

    fn for_range(range: &RangeTarget, keys: (Amount, Amount), wager: Amount) -> Self {
        Self {
            minimum: &range.probability * &Share::wager_ratio(keys.0, wager),
            maximum: &range.probability * &Share::wager_ratio(keys.1, wager),
        }
    }

    fn contains(&self, value: &Share) -> bool {
        self.minimum <= *value && *value <= self.maximum
    }

    fn add(&mut self, other: &Self) {
        self.minimum = &self.minimum + &other.minimum;
        self.maximum = &self.maximum + &other.maximum;
    }
}

struct RangeAllocation<'a> {
    range: &'a RangeTarget,
    possible: ContributionBounds,
    witnessed: Option<WitnessedRange>,
}

struct WitnessedRange {
    bounds: ContributionBounds,
    preferred: Share,
    uniform: Share,
    keys: Vec<Amount>,
}

fn assess_range<'a>(
    range: &'a RangeTarget,
    evidence: &SupportEvidence,
    excluded: &BTreeSet<Amount>,
    wager: Amount,
    remaining_keys: &mut usize,
    blockers: &mut Vec<Blocker>,
) -> Option<RangeAllocation<'a>> {
    if range.probability.is_zero() {
        return None;
    }
    let Some(bounds) = evidence.bounds(range.lower, range.upper, excluded) else {
        blockers.push(Blocker::EmptyRange {
            lower: range.lower,
            upper: range.upper,
        });
        return None;
    };
    let mut possible = ContributionBounds::for_range(range, bounds, wager);
    let base_to_wager = Share::new(BASE_WAGER.0, wager.0).expect("nonzero wager");
    let required = range
        .mean
        .as_ref()
        .map(|mean| &(&range.probability * mean) * &base_to_wager);
    if let Some(mean) = &range.mean {
        let min_mean = Share::wager(bounds.0);
        let max_mean = Share::wager(bounds.1);
        if *mean < min_mean || *mean > max_mean {
            blockers.push(Blocker::RangeMeanOutsideBounds {
                lower: range.lower,
                requested: mean.clone(),
                minimum: min_mean,
                maximum: max_mean,
            });
            return None;
        }
        let contribution = required.as_ref().expect("checked the range mean");
        debug_assert!(possible.contains(contribution));
        possible = ContributionBounds::point(contribution.clone());
    }
    let keys = evidence.witnessed_keys(range.lower, range.upper, excluded, *remaining_keys + 1);
    if keys.len() > *remaining_keys {
        blockers.push(Blocker::AllocationKeyLimit {
            limit: MAX_FROZEN_KEYS,
        });
        return None;
    }
    *remaining_keys -= keys.len();
    let witnessed = keys
        .first()
        .copied()
        .zip(keys.last().copied())
        .and_then(|(first, last)| {
            let mut bounds = ContributionBounds::for_range(range, (first, last), wager);
            let total = keys.iter().map(|key| u128::from(key.0)).sum();
            let uniform = &range.probability
                * &if wager == BASE_WAGER {
                    Share::wager_mean(total, keys.len() as u64)
                } else {
                    Share::wager_mean_for(total, keys.len() as u64, wager)
                };
            let preferred = match required {
                Some(contribution) if bounds.contains(&contribution) => {
                    bounds = ContributionBounds::point(contribution.clone());
                    contribution
                }
                Some(_) => return None,
                None => uniform.clone(),
            };
            Some(WitnessedRange {
                bounds,
                preferred,
                uniform,
                keys,
            })
        });
    Some(RangeAllocation {
        range,
        possible,
        witnessed,
    })
}

struct CoverageCheck<'a> {
    evidence: &'a SupportEvidence,
    blockers: &'a mut Vec<Blocker>,
    gaps: &'a mut Vec<CoverageGap>,
}

impl CoverageCheck<'_> {
    fn check(
        &mut self,
        scope: CoverageScope,
        (lower, upper): (Amount, Amount),
        keys: &[Amount],
        minima: DiversityMinima,
        seed_minimum: u64,
    ) {
        // A single Lines seed can supply at most one grid, pattern or experience.
        // This lower bound does not certify that the replayed seeds are diverse.
        let required_seeds = minima
            .distinct_seeds
            .max(minima.grids)
            .max(minima.patterns)
            .max(minima.experiences)
            .max(seed_minimum);
        if minima != DiversityMinima::default()
            && let Some(count) = self.evidence.stop_count(keys)
            && (minima.exceeds_stop_count(count) || (count == 0 && required_seeds > 0))
        {
            self.blockers.push(Blocker::ImpossibleDiversity {
                scope,
                lower,
                upper,
                required: minima,
                stop_count_upper_bound: count,
            });
            return;
        }
        if required_seeds == 0 {
            return;
        }
        let replayed_seeds = keys
            .iter()
            .map(|&key| self.evidence.replayed(key) as u64)
            .sum();
        if replayed_seeds < required_seeds {
            self.gaps.push(CoverageGap {
                scope,
                lower,
                upper,
                required_seeds,
                replayed_seeds,
                status: self.evidence.missing_status(),
            });
        }
    }
}

fn key_evidence(evidence: &SupportEvidence, payout: Amount) -> KeyEvidence {
    KeyEvidence {
        payout,
        reachability: evidence.status(payout),
        replayed_seeds: evidence.replayed(payout),
    }
}

/// Diagnose feasibility without changing any requested mass, contribution or
/// minimum. Unknown explicit keys may be searched. A range remainder needs actual
/// eligible keys from enumeration or replay before it can acquire exact weights.
pub fn assess(
    snapshot: &ResolvedSnapshot,
    plan: &PlanInput,
    evidence: &SupportEvidence,
) -> Assessment {
    let wager = snapshot.wager();
    if snapshot.has_round_counter() {
        let Some(analysis) = (match snapshot
            .composed()
            .map(crate::composed::Resolved::try_round_counter_analysis)
        {
            Some(Ok(Some(analysis))) => Some(analysis),
            _ => return Assessment::blocked(vec![Blocker::InvalidCap], Vec::new()),
        }) else {
            return Assessment::blocked(vec![Blocker::InvalidCap], Vec::new());
        };
        if analysis.validate_cap(Some(plan.cap)).is_err() {
            return Assessment::blocked(vec![Blocker::InvalidCap], Vec::new());
        }
        let exacts = match validated_exacts(plan, plan.cap) {
            Ok(exacts) => exacts,
            Err(error) => return Assessment::blocked(vec![*error], Vec::new()),
        };
        let identity = SnapshotIdentity::new(snapshot, plan.cap);
        if evidence.identity() != &identity {
            return Assessment::blocked(vec![Blocker::StaleEvidence], Vec::new());
        }
        let excluded: BTreeSet<_> = exacts.keys().copied().collect();
        let keys: Vec<_> = excluded
            .iter()
            .map(|&payout| key_evidence(evidence, payout))
            .collect();
        let mut blockers = Vec::new();
        let hit_rate = &Share::new(1, 1).expect("nonzero denominator")
            - &exacts
                .get(&Amount(0))
                .map_or_else(Share::zero, |zero| zero.probability.clone());
        if let Some(requested) = &plan.hit_rate
            && requested != &hit_rate
        {
            blockers.push(Blocker::HitRateConflict {
                requested: requested.clone(),
                actual: hit_rate.clone(),
            });
        }
        for key in &keys {
            let exact = &exacts[&key.payout];
            if key.reachability == PayoutStatus::Impossible
                && (!exact.probability.is_zero() || exact.minima != DiversityMinima::default())
            {
                blockers.push(Blocker::ImpossiblePayout { payout: key.payout });
            }
        }
        let mut remaining_keys = MAX_FROZEN_KEYS - exacts.len();
        for range in &plan.ranges {
            let _ = assess_range(
                range,
                evidence,
                &excluded,
                wager,
                &mut remaining_keys,
                &mut blockers,
            );
        }
        // Targets checks feasibility only for round-counter games; disable payout reweighting.
        // Accept both exact-only plans and range plans whose exact carve-outs + remaining range
        // probabilities and conditional means match the exact stationary Markov distribution.
        let exacts_match_stationary = exacts.iter().all(|(payout, exact)| {
            let actual = analysis
                .stationary_payouts
                .get(payout)
                .cloned()
                .unwrap_or_else(Share::zero);
            exact.probability == actual
        });
        let mut covered_remaining: BTreeSet<Amount> = BTreeSet::new();
        let mut ranges_match_stationary = true;
        for range in &plan.ranges {
            let mut range_prob = Share::zero();
            let mut range_contrib = Share::zero();
            for (&payout, prob) in &analysis.stationary_payouts {
                if !excluded.contains(&payout) && payout >= range.lower && payout <= range.upper {
                    covered_remaining.insert(payout);
                    range_prob = &range_prob + prob;
                    if payout.0 > 0 {
                        let mult = Share::wager_mean_for(u128::from(payout.0), 1, wager);
                        range_contrib = &range_contrib + &(prob * &mult);
                    }
                }
            }
            if range.probability != range_prob {
                ranges_match_stationary = false;
                break;
            }
            if let Some(req_mean) = &range.mean {
                let req_contrib = &range.probability * req_mean;
                if req_contrib != range_contrib {
                    ranges_match_stationary = false;
                    break;
                }
            }
        }
        let all_stationary_covered = analysis
            .stationary_payouts
            .keys()
            .all(|payout| excluded.contains(payout) || covered_remaining.contains(payout));
        let matches_stationary = exacts_match_stationary
            && ranges_match_stationary
            && all_stationary_covered
            && plan
                .rtp
                .as_ref()
                .is_none_or(|req| req == &analysis.stationary_rtp)
            && plan
                .hit_rate
                .as_ref()
                .is_none_or(|req| req == &analysis.stationary_hit_rate);
        if !matches_stationary {
            blockers.push(Blocker::ReweightingDisabled);
        }
        if !blockers.is_empty() {
            return Assessment::blocked(blockers, keys);
        }
        let mut coverage_gaps = Vec::new();
        let mut coverage = CoverageCheck {
            evidence,
            blockers: &mut blockers,
            gaps: &mut coverage_gaps,
        };
        for exact in exacts.values() {
            let positive = !exact.probability.is_zero();
            let key = [exact.payout];
            coverage.check(
                CoverageScope::Exact,
                (exact.payout, exact.payout),
                if positive { &key } else { &[] },
                exact.minima,
                u64::from(positive),
            );
        }
        for range in &plan.ranges {
            let scope = (range.lower, range.upper);
            let remainder_keys: Vec<Amount> = analysis
                .stationary_payouts
                .keys()
                .copied()
                .filter(|p| !excluded.contains(p) && *p >= range.lower && *p <= range.upper)
                .collect();
            coverage.check(
                CoverageScope::Remainder,
                scope,
                &remainder_keys,
                range.minima,
                0,
            );
            let whole_keys: Vec<Amount> = analysis
                .stationary_payouts
                .keys()
                .copied()
                .filter(|p| *p >= range.lower && *p <= range.upper)
                .collect();
            coverage.check(
                CoverageScope::WholeRange,
                scope,
                &whole_keys,
                range.range_minima,
                0,
            );
        }
        if !blockers.is_empty() {
            return Assessment::blocked(blockers, keys);
        }
        return Assessment {
            blockers: Vec::new(),
            keys,
            export: if coverage_gaps.is_empty() {
                ExportStatus::RequiresPoolVerification
            } else {
                ExportStatus::Blocked
            },
            coverage_gaps,
            allocation: None,
        };
    }
    let payout_limit = if snapshot
        .maximum_return_policy()
        .is_some_and(|policy| policy.kind == crate::maximum_return::PolicyKind::NaturalLimit)
    {
        Amount(u64::MAX)
    } else {
        plan.cap
    };
    let mut exacts = match validated_exacts(plan, payout_limit) {
        Ok(exacts) => exacts,
        Err(error) => return Assessment::blocked(vec![*error], Vec::new()),
    };
    let identity = SnapshotIdentity::new(snapshot, plan.cap);
    if evidence.identity() != &identity {
        return Assessment::blocked(vec![Blocker::StaleEvidence], Vec::new());
    }
    let excluded: BTreeSet<_> = exacts.keys().copied().collect();
    let keys: Vec<_> = excluded
        .iter()
        .map(|&payout| key_evidence(evidence, payout))
        .collect();
    let mut blockers = Vec::new();
    let hit_rate = &Share::new(1, 1).expect("nonzero denominator")
        - &exacts
            .get(&Amount(0))
            .map_or_else(Share::zero, |zero| zero.probability.clone());
    if let Some(requested) = &plan.hit_rate
        && requested != &hit_rate
    {
        blockers.push(Blocker::HitRateConflict {
            requested: requested.clone(),
            actual: hit_rate.clone(),
        });
    }
    let mut exact_rtp = Share::zero();
    for key in &keys {
        let exact = &exacts[&key.payout];
        if key.reachability == PayoutStatus::Impossible
            && (!exact.probability.is_zero() || exact.minima != DiversityMinima::default())
        {
            blockers.push(Blocker::ImpossiblePayout { payout: key.payout });
        }
        exact_rtp = &exact_rtp + &(&exact.probability * &Share::wager_ratio(key.payout, wager));
    }
    let mut remaining_keys = MAX_FROZEN_KEYS - exacts.len();
    let ranges: Vec<_> = plan
        .ranges
        .iter()
        .filter_map(|range| {
            assess_range(
                range,
                evidence,
                &excluded,
                wager,
                &mut remaining_keys,
                &mut blockers,
            )
        })
        .collect();
    if !blockers.is_empty() {
        return Assessment::blocked(blockers, keys);
    }
    let mut possible = ContributionBounds::point(exact_rtp.clone());
    let mut witnessed = possible.clone();
    let mut preferred = exact_rtp;
    for allocation in &ranges {
        possible.add(&allocation.possible);
        if let Some(observed) = &allocation.witnessed {
            witnessed.add(&observed.bounds);
            preferred = &preferred + &observed.preferred;
        } else {
            blockers.push(Blocker::RangeNeedsEvidence {
                lower: allocation.range.lower,
                upper: allocation.range.upper,
                status: evidence.missing_status(),
            });
        }
    }
    let rtp = plan.rtp.clone().unwrap_or_else(|| preferred.clone());
    if plan.rtp.is_some() && !possible.contains(&rtp) {
        blockers.push(Blocker::RtpOutsideBounds {
            requested: rtp.clone(),
            minimum: possible.minimum,
            maximum: possible.maximum,
        });
    } else if blockers.is_empty() && !witnessed.contains(&rtp) {
        blockers.push(Blocker::RtpNeedsEvidence {
            requested: rtp.clone(),
            minimum: witnessed.minimum.clone(),
            maximum: witnessed.maximum.clone(),
            status: evidence.missing_status(),
        });
    }
    if !blockers.is_empty() {
        return Assessment::blocked(blockers, keys);
    }

    // Adjust every flexible range by the same fraction of its available
    // contribution swing. Interior RTP preserves positive mass on every key
    // that the individual range constraints permit.
    let (increase, swing) = adjustment(&rtp, &preferred, &witnessed);
    let mut allocated_keys = BTreeMap::new();
    for allocation in ranges {
        let observed = allocation.witnessed.expect("checked witnessed bounds");
        let contribution = adjust(&observed.preferred, &observed.bounds, increase, &swing);
        let allocated =
            allocate_range(&mut exacts, allocation.range, observed, contribution, wager);
        allocated_keys.insert(allocation.range.lower, allocated);
    }
    let ratios = exacts
        .values()
        .map(|exact| &exact.probability)
        .chain([&rtp, &hit_rate]);
    let bits = ratios
        .map(|share| share.numerator().bits() + share.denominator().bits())
        .sum::<u64>();
    if bits > MAX_OUTPUT_RATIO_BITS {
        return Assessment::blocked(
            vec![Blocker::ArithmeticLimit {
                max_bits: MAX_OUTPUT_RATIO_BITS,
            }],
            keys,
        );
    }

    let mut coverage_gaps = Vec::new();
    let mut coverage = CoverageCheck {
        evidence,
        blockers: &mut blockers,
        gaps: &mut coverage_gaps,
    };
    for exact in exacts.values() {
        let positive = !exact.probability.is_zero();
        let key = [exact.payout];
        coverage.check(
            CoverageScope::Exact,
            (exact.payout, exact.payout),
            if positive { &key } else { &[] },
            exact.minima,
            u64::from(positive),
        );
    }
    let mut frozen_ranges = Vec::new();
    for range in &plan.ranges {
        let scope = (range.lower, range.upper);
        let allocated = allocated_keys.remove(&range.lower).unwrap_or_default();
        coverage.check(CoverageScope::Remainder, scope, &allocated, range.minima, 0);
        let positive: Vec<_> = exacts
            .range(range.lower..=range.upper)
            .filter(|(_, exact)| !exact.probability.is_zero())
            .map(|(&key, _)| key)
            .collect();
        coverage.check(
            CoverageScope::WholeRange,
            scope,
            &positive,
            range.range_minima,
            0,
        );
        frozen_ranges.push(FrozenRange {
            target: range.clone(),
            allocated_keys: allocated,
        });
    }
    let keys = exacts
        .keys()
        .map(|&payout| key_evidence(evidence, payout))
        .collect();
    if !blockers.is_empty() {
        return Assessment::blocked(blockers, keys);
    }
    Assessment {
        blockers,
        keys,
        export: if coverage_gaps.is_empty() {
            ExportStatus::RequiresPoolVerification
        } else {
            ExportStatus::Blocked
        },
        coverage_gaps,
        allocation: Some(FrozenAllocation {
            version: 1,
            identity,
            exacts: exacts.into_values().collect(),
            ranges: frozen_ranges,
            hit_rate,
            rtp,
        }),
    }
}

fn adjustment(requested: &Share, current: &Share, bounds: &ContributionBounds) -> (bool, Share) {
    match requested.cmp(current) {
        std::cmp::Ordering::Equal => (true, Share::zero()),
        std::cmp::Ordering::Greater => (
            true,
            (requested - current).divide(&(&bounds.maximum - current)),
        ),
        std::cmp::Ordering::Less => (
            false,
            (current - requested).divide(&(current - &bounds.minimum)),
        ),
    }
}

fn adjust(current: &Share, bounds: &ContributionBounds, increase: bool, swing: &Share) -> Share {
    if increase {
        current + &(&(&bounds.maximum - current) * swing)
    } else {
        current - &(&(current - &bounds.minimum) * swing)
    }
}

fn allocate_range(
    exacts: &mut BTreeMap<Amount, ExactTarget>,
    range: &RangeTarget,
    observed: WitnessedRange,
    contribution: Share,
    wager: Amount,
) -> Vec<Amount> {
    let first = observed.keys[0];
    let last = observed.keys[observed.keys.len() - 1];
    let limits = ContributionBounds::for_range(range, (first, last), wager);
    let (increase, swing) = adjustment(&contribution, &observed.uniform, &limits);
    let endpoint = if increase { last } else { first };
    let supplemental = &range.probability * &swing;
    let uniform = (&range.probability - &supplemental)
        .divide(&Share::new(observed.keys.len() as u64, 1).expect("nonzero denominator"));
    let mut allocated = Vec::new();
    for payout in observed.keys {
        let probability = if payout == endpoint {
            &uniform + &supplemental
        } else {
            uniform.clone()
        };
        if !probability.is_zero() {
            exacts.insert(
                payout,
                ExactTarget {
                    payout,
                    probability,
                    minima: DiversityMinima::default(),
                },
            );
            allocated.push(payout);
        }
    }
    allocated
}
