//! Natural distribution enumeration, verified breakdown attribution, and verification eligibility.

use std::{collections::BTreeMap, ops::Range};

use emotiona_contract::{
    Amount, Share,
    feasibility::{DiversityMinima, FrozenAllocation, PayoutStatus},
    generation::{
        Breakdown, DiversityShortfall, Pool, RetentionPolicy, Settings,
        breakdown::Award as BreakdownAward,
    },
    independent,
    lines::{EnumerationError, LINES_EVALUATOR_VERSION, enumerate_round_awards},
    maximum_return::{MaximumReturnStats, PolicyKind, RoundAward},
    resolution::ResolvedSnapshot,
    win_rules,
};
use num_bigint::BigUint;
use serde::Serialize;

use crate::{Kind, SeedShortfall, check_run_eligibility, required_event_capabilities};

use super::{
    ParSheetError,
    modes::{FeatureBehaviorSpec, FeatureSpec},
    stats::{
        DistributionSummary, WeightedOutcome, format_wager_multiple, inverse_share, ratio,
        summarize_distribution_for_wager,
    },
};

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(
    tag = "status",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum NaturalDistribution {
    Enumerated {
        combinations: String,
        clipped_at_cap: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        uncapped_maximum: Option<RoundAward>,
        summary: Box<DistributionSummary>,
    },
    MultiSpin {
        evaluator_version: u32,
    },
    CombinationLimitExceeded {
        combinations: String,
        limit: u64,
    },
    UnsupportedEvaluator {
        evaluator_version: u32,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModeRtpEntry {
    pub mode_path: Vec<String>,
    pub rtp: Share,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub share_of_rtp: Option<Share>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeaturePerformance {
    pub mode_path: Vec<String>,
    pub entry_probability: Share,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub one_in: Option<Share>,
    pub visits_per_round: Share,
    pub retriggers_per_round: Share,
    pub resets_per_round: Share,
    pub rtp: Share,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avg_win_per_entry: Option<Share>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conversion: Option<ConversionPerformance>,
}

/// Stage reach and added spins of a symbol conversion feature.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversionPerformance {
    pub stage_probability: Vec<Share>,
    pub spins_granted_per_round: Share,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolRtpEntry {
    pub symbol_id: String,
    pub rtp: Share,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub share_of_rtp: Option<Share>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleRtpEntry {
    pub mode_path: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rule_id: Option<String>,
    pub rtp: Share,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub share_of_rtp: Option<Share>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AwardAttribution {
    pub mode_path: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rule_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub symbol_id: Option<String>,
    pub rtp: Share,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub share_of_rtp: Option<Share>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagContribution {
    pub tag: String,
    pub rtp: Share,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub share_of_rtp: Option<Share>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnexaminedBudget {
    pub probability: Share,
    pub rtp: Share,
    pub is_complete: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BreakdownSummary {
    pub coverage: Share,
    pub missing: Share,
    pub credited_rtp: Share,
    pub seeds: usize,
    pub grids: usize,
    pub patterns: usize,
    pub experiences: usize,
    pub unexamined_budget: UnexaminedBudget,
    pub mode_rtp: Vec<ModeRtpEntry>,
    pub feature_performance: Vec<FeaturePerformance>,
    pub symbol_rtp: Vec<SymbolRtpEntry>,
    pub rule_rtp: Vec<RuleRtpEntry>,
    pub awards: Vec<AwardAttribution>,
    pub tags: Vec<TagContribution>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum VerificationEligibility {
    Verified,
    Development,
    Blocked,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BucketCoverage {
    pub payout: Amount,
    pub multiple: String,
    pub probability: Share,
    pub retained_seeds: usize,
    pub diversity: DiversityMinima,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub missing_status: Option<PayoutStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retention_cap: Option<u32>,
    pub saturated: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerificationSummary {
    pub eligibility: VerificationEligibility,
    pub searched_seeds: u32,
    pub seed_budget: u32,
    pub retained_seeds: usize,
    pub unclassified_attempts: u32,
    pub retention_policy: RetentionPolicy,
    pub saturated: bool,
    pub missing_probability: Share,
    pub covered_buckets: usize,
    pub total_buckets: usize,
    pub shortfalls: Vec<DiversityShortfall>,
    pub seed_shortfalls: Vec<SeedShortfall>,
    pub blocking_reasons: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub maximum_return: Option<MaximumReturnStats>,
    pub has_pattern_pins: bool,
    pub has_diversity_fits: bool,
    pub buckets: Vec<BucketCoverage>,
}

/// Enumerate the exact single-spin natural distribution matching `jobs/analysis.rs`.
pub(crate) fn compute_natural_distribution(
    snapshot: &ResolvedSnapshot,
    cap: Option<Amount>,
    enumeration_limit: u64,
    include_payout_ledger: bool,
) -> Result<NaturalDistribution, ParSheetError> {
    let evaluator_version = snapshot.snapshot().evaluator_version;
    if snapshot.is_multi_spin() {
        return Ok(NaturalDistribution::MultiSpin { evaluator_version });
    }
    if snapshot.composed().is_some()
        || !matches!(
            evaluator_version,
            LINES_EVALUATOR_VERSION
                | independent::EVALUATOR_VERSION
                | win_rules::EVALUATOR_VERSION
                | win_rules::TOPOLOGY_EVALUATOR_VERSION
        )
    {
        return Ok(NaturalDistribution::UnsupportedEvaluator { evaluator_version });
    }

    let policy = snapshot.maximum_return_policy();
    // Clip payouts at `cap` only when `cap.is_some()` and policy is None (HardStop)
    // or CappedContinuation. Keep pre-exclusion under PoolExclusion and uncapped under NaturalLimit.
    let clips = cap.is_some() && policy.is_none_or(|p| p.kind == PolicyKind::CappedContinuation);

    match enumerate_round_awards(snapshot, None, enumeration_limit) {
        Ok(exact) => {
            let uncapped_maximum = exact.counts.last_key_value().map(|(payout, _)| *payout);
            let mut counts: BTreeMap<RoundAward, u64> = BTreeMap::new();
            for (payout, count) in exact.counts {
                let credited = match (clips, cap) {
                    (true, Some(limit)) => payout.min(limit.into()),
                    _ => payout,
                };
                *counts.entry(credited).or_default() += count;
            }
            let total = BigUint::from(exact.combinations);
            let weights: Vec<WeightedOutcome> = counts
                .into_iter()
                .map(|(payout, count)| WeightedOutcome {
                    payout: payout.0,
                    probability: ratio(BigUint::from(count), total.clone()),
                })
                .collect();
            let summary = summarize_distribution_for_wager(
                &weights,
                cap,
                snapshot.wager(),
                include_payout_ledger,
            );
            Ok(NaturalDistribution::Enumerated {
                combinations: exact.combinations.to_string(),
                clipped_at_cap: clips,
                uncapped_maximum,
                summary: Box::new(summary),
            })
        }
        Err(EnumerationError::MultiSpin) => {
            Ok(NaturalDistribution::MultiSpin { evaluator_version })
        }
        Err(EnumerationError::UnsupportedEvaluator) => {
            Ok(NaturalDistribution::UnsupportedEvaluator { evaluator_version })
        }
        Err(EnumerationError::CombinationLimit {
            combinations,
            limit,
        }) => Ok(NaturalDistribution::CombinationLimitExceeded {
            combinations: combinations.to_string(),
            limit,
        }),
        Err(EnumerationError::InvalidCap) => Err(ParSheetError::InvalidCap),
        Err(EnumerationError::AwardOverflow) => Err(ParSheetError::EnumerationOverflow),
    }
}

pub(crate) fn summarize_planned(
    allocation: &FrozenAllocation,
    wager: Amount,
    include_payout_ledger: bool,
) -> DistributionSummary {
    let cap = Some(allocation.identity().cap());
    let weights: Vec<WeightedOutcome> = allocation
        .exacts()
        .iter()
        .filter(|e| !e.probability.is_zero())
        .map(|e| WeightedOutcome {
            payout: u128::from(e.payout.0),
            probability: e.probability.clone(),
        })
        .collect();
    summarize_distribution_for_wager(&weights, cap, wager, include_payout_ledger)
}

pub(crate) fn summarize_final_pool(
    pool: &Pool,
    cap: Amount,
    wager: Amount,
    include_payout_ledger: bool,
) -> DistributionSummary {
    let weights: Vec<WeightedOutcome> = pool
        .buckets()
        .iter()
        .filter(|b| !b.outcomes.is_empty() && !b.probability.is_zero())
        .map(|b| WeightedOutcome {
            payout: u128::from(b.payout.0),
            probability: b.probability.clone(),
        })
        .collect();
    summarize_distribution_for_wager(&weights, Some(cap), wager, include_payout_ledger)
}

pub(crate) fn summarize_breakdown(
    base_mode_id: &str,
    declared_features: &[FeatureSpec],
    breakdown: &Breakdown,
) -> BreakdownSummary {
    let share_of = |rtp: &Share| rtp.checked_div(&breakdown.credited_rtp);

    let mut mode_totals: BTreeMap<Vec<String>, Share> = BTreeMap::new();
    mode_totals.insert(vec![base_mode_id.to_owned()], Share::zero());
    for feat in declared_features {
        mode_totals.insert(
            vec![base_mode_id.to_owned(), feat.mode_id.clone()],
            Share::zero(),
        );
    }

    let mut symbol_totals: BTreeMap<String, Share> = BTreeMap::new();
    let mut rule_totals: BTreeMap<(Vec<String>, Option<String>), Share> = BTreeMap::new();
    let mut awards = Vec::with_capacity(breakdown.awards.len());

    for (
        BreakdownAward {
            mode,
            rule,
            line,
            symbol,
        },
        contribution,
    ) in &breakdown.awards
    {
        let mode_acc = mode_totals.entry(mode.clone()).or_insert_with(Share::zero);
        *mode_acc = &*mode_acc + &contribution.rtp;

        if let Some(sym) = symbol {
            let sym_acc = symbol_totals.entry(sym.clone()).or_insert_with(Share::zero);
            *sym_acc = &*sym_acc + &contribution.rtp;
        }

        let rule_acc = rule_totals
            .entry((mode.clone(), rule.clone()))
            .or_insert_with(Share::zero);
        *rule_acc = &*rule_acc + &contribution.rtp;

        awards.push(AwardAttribution {
            mode_path: mode.clone(),
            rule_id: rule.clone(),
            line_id: line.clone(),
            symbol_id: symbol.clone(),
            rtp: contribution.rtp.clone(),
            share_of_rtp: share_of(&contribution.rtp),
        });
    }

    let mode_rtp = mode_totals
        .into_iter()
        .map(|(mode_path, rtp)| {
            let share_of_rtp = share_of(&rtp);
            ModeRtpEntry {
                mode_path,
                rtp,
                share_of_rtp,
            }
        })
        .collect();

    let symbol_rtp = symbol_totals
        .into_iter()
        .map(|(symbol_id, rtp)| {
            let share_of_rtp = share_of(&rtp);
            SymbolRtpEntry {
                symbol_id,
                rtp,
                share_of_rtp,
            }
        })
        .collect();

    let rule_rtp = rule_totals
        .into_iter()
        .map(|((mode_path, rule_id), rtp)| {
            let share_of_rtp = share_of(&rtp);
            RuleRtpEntry {
                mode_path,
                rule_id,
                rtp,
                share_of_rtp,
            }
        })
        .collect();

    let mut feature_map: BTreeMap<Vec<String>, FeaturePerformance> = BTreeMap::new();
    for feat in declared_features {
        let path = vec![base_mode_id.to_owned(), feat.mode_id.clone()];
        feature_map.insert(
            path.clone(),
            FeaturePerformance {
                mode_path: path,
                entry_probability: Share::zero(),
                one_in: None,
                visits_per_round: Share::zero(),
                retriggers_per_round: Share::zero(),
                resets_per_round: Share::zero(),
                rtp: Share::zero(),
                avg_win_per_entry: None,
                conversion: matches!(feat.behavior, FeatureBehaviorSpec::SymbolConversion { .. })
                    .then(|| ConversionPerformance {
                        stage_probability: vec![
                            Share::zero();
                            emotiona_contract::composed::CONVERSION_STAGES
                                as usize
                        ],
                        spins_granted_per_round: Share::zero(),
                    }),
            },
        );
    }
    for (mode_path, feature) in &breakdown.features {
        let one_in = inverse_share(&feature.entry_probability);
        let avg_win_per_entry = feature.rtp.checked_div(&feature.entry_probability);
        feature_map.insert(
            mode_path.clone(),
            FeaturePerformance {
                mode_path: mode_path.clone(),
                entry_probability: feature.entry_probability.clone(),
                one_in,
                visits_per_round: feature.visits_per_round.clone(),
                retriggers_per_round: feature.retriggers_per_round.clone(),
                resets_per_round: feature.resets_per_round.clone(),
                rtp: feature.rtp.clone(),
                avg_win_per_entry,
                conversion: feature
                    .conversion
                    .as_ref()
                    .map(|conversion| ConversionPerformance {
                        stage_probability: conversion.stage_probability.to_vec(),
                        spins_granted_per_round: conversion.spins_granted_per_round.clone(),
                    }),
            },
        );
    }
    let feature_performance = feature_map.into_values().collect();

    let tags = breakdown
        .tags
        .iter()
        .map(|(tag, contribution)| TagContribution {
            tag: (*tag).to_owned(),
            rtp: contribution.rtp.clone(),
            share_of_rtp: share_of(&contribution.rtp),
        })
        .collect();

    BreakdownSummary {
        coverage: breakdown.coverage.clone(),
        missing: breakdown.missing.clone(),
        credited_rtp: breakdown.credited_rtp.clone(),
        seeds: breakdown.seeds,
        grids: breakdown.grids,
        patterns: breakdown.patterns,
        experiences: breakdown.experiences.len(),
        unexamined_budget: UnexaminedBudget {
            probability: breakdown.unexamined.clone(),
            rtp: breakdown.unexamined_rtp.clone(),
            is_complete: breakdown.unexamined.is_zero(),
        },
        mode_rtp,
        feature_performance,
        symbol_rtp,
        rule_rtp,
        awards,
        tags,
    }
}

pub(crate) fn summarize_verification(
    snapshot: &ResolvedSnapshot,
    pool: &Pool,
    scanned_ranges: &[Range<u32>],
    settings: Settings,
    has_pattern_pins: bool,
    has_diversity_fits: bool,
) -> VerificationSummary {
    let mut blocking_reasons = Vec::new();
    if let Err(err) = required_event_capabilities(snapshot) {
        blocking_reasons.push(err.to_string());
    }
    let full_budget = matches!(
        scanned_ranges,
        [range] if *range == (0..settings.seed_budget)
    );
    let saturated_prefix = settings.retention_policy == RetentionPolicy::PerBucket
        && pool.is_saturated()
        && matches!(
            scanned_ranges,
            [range] if range.start == 0 && range.end > 0 && range.end <= settings.seed_budget
        );
    if !full_budget && !saturated_prefix {
        blocking_reasons.push(
            "Seed scan is incomplete or non-contiguous; scan the full seed budget or saturate every bucket on a contiguous prefix from 0."
                .to_owned(),
        );
    }
    if !pool.missing_probability().is_zero() {
        blocking_reasons.push("Uncovered positive payout mass remains in the pool.".to_owned());
    }
    let has_outcome_diversity_shortfall = pool.shortfalls().iter().any(|gap| {
        gap.actual.grids < gap.required.grids
            || gap.actual.patterns < gap.required.patterns
            || gap.actual.experiences < gap.required.experiences
    });
    if has_outcome_diversity_shortfall {
        blocking_reasons
            .push("Mandatory grid, pattern, or experience diversity minima are unmet.".to_owned());
    }

    let (eligibility, seed_shortfalls) = if !blocking_reasons.is_empty() {
        (VerificationEligibility::Blocked, Vec::new())
    } else if check_run_eligibility(Kind::Verified, snapshot, pool).is_ok() {
        (VerificationEligibility::Verified, Vec::new())
    } else {
        match check_run_eligibility(Kind::Development, snapshot, pool) {
            Ok(shortfalls) => (VerificationEligibility::Development, shortfalls),
            Err(err) => {
                blocking_reasons.push(err.to_string());
                (VerificationEligibility::Blocked, Vec::new())
            }
        }
    };

    let retained_seeds: usize = pool.buckets().iter().map(|b| b.outcomes.len()).sum();
    let covered_buckets = pool
        .buckets()
        .iter()
        .filter(|b| !b.outcomes.is_empty())
        .count();
    let total_buckets = pool.buckets().len();

    let buckets = pool
        .buckets()
        .iter()
        .map(|b| BucketCoverage {
            payout: b.payout,
            multiple: format_wager_multiple(u128::from(b.payout.0)),
            probability: b.probability.clone(),
            retained_seeds: b.outcomes.len(),
            diversity: b.diversity,
            missing_status: b.missing_status,
            retention_cap: b.retention_cap,
            saturated: b.saturated,
        })
        .collect();

    let shortfalls = pool
        .shortfalls()
        .iter()
        .map(|s| DiversityShortfall {
            scope: s.scope,
            lower: s.lower,
            upper: s.upper,
            required: s.required,
            actual: s.actual,
        })
        .collect();

    VerificationSummary {
        eligibility,
        searched_seeds: pool.searched(),
        seed_budget: pool.seed_budget(),
        retained_seeds,
        unclassified_attempts: pool.unclassified_attempts(),
        retention_policy: settings.retention_policy,
        saturated: pool.is_saturated(),
        missing_probability: pool.missing_probability().clone(),
        covered_buckets,
        total_buckets,
        shortfalls,
        seed_shortfalls,
        blocking_reasons,
        maximum_return: pool.maximum_return(),
        has_pattern_pins,
        has_diversity_fits,
        buckets,
    }
}
