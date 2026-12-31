//! Bounded, snapshot-bound natural support and deterministic seed evidence.
use super::{DiversityMinima, ExactTarget, MAX_TARGET_BUCKETS, Share};
use crate::{
    Amount,
    lines::{EnumerationError, enumerate_round_awards, natural_cells},
    maximum_return::{MaximumReturnStats, PolicyKind},
    optimization::derive_seeds,
    resolution::ResolvedSnapshot,
    round::{MAX_STEPS, RoundError, Rules, fast_round_outcome, play_resolved_round},
    stream::Seed,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

pub const MAX_SEARCH_SEEDS: usize = 10_000;
const EXACT_PAYOUT_SAMPLE: u32 = 512;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SnapshotIdentity {
    math_hash: String,
    round_version: u32,
    evaluator_version: u32,
    stream_version: u32,
    cap: Amount,
}

impl SnapshotIdentity {
    pub(super) fn new(snapshot: &ResolvedSnapshot, cap: Amount) -> Self {
        Self {
            math_hash: snapshot.math_hash().to_owned(),
            round_version: if snapshot.has_round_counter() {
                crate::round::STATEFUL_ROUND_VERSION
            } else {
                crate::round::ROUND_VERSION
            },
            evaluator_version: snapshot.snapshot().evaluator_version,
            stream_version: snapshot.stream_version(),
            cap,
        }
    }

    pub fn round_version(&self) -> u32 {
        self.round_version
    }

    pub fn math_hash(&self) -> &str {
        &self.math_hash
    }

    pub fn stream_version(&self) -> u32 {
        self.stream_version
    }

    pub fn evaluator_version(&self) -> u32 {
        self.evaluator_version
    }

    pub fn cap(&self) -> Amount {
        self.cap
    }

    pub fn rules(&self) -> Rules {
        let step_limit = if self.evaluator_version == crate::composed::EVALUATOR_VERSION {
            crate::composed::MAX_STEPS_V8
        } else {
            MAX_STEPS
        };
        Rules {
            step_limit,
            cap: Some(self.cap),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum PayoutStatus {
    Reachable,
    Impossible,
    Unsearched,
    Exhausted,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "method", rename_all = "kebab-case")]
pub enum ExactPayoutEvidence {
    Impossible {
        payout: Amount,
    },
    Enumerated {
        payout: Amount,
        hits: u64,
        trials: u64,
    },
    Stationary {
        payout: Amount,
        probability: Share,
    },
    Sampled {
        payout: Amount,
        hits: u32,
        trials: u32,
    },
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(
    tag = "method",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum NaturalSupport {
    Enumerated {
        combinations: u64,
        counts: BTreeMap<Amount, u64>,
    },
    RoundCounter {
        combinations: u64,
        stationary_shares: BTreeMap<Amount, Share>,
        #[serde(skip)]
        stop_upper_bounds: BTreeMap<Amount, u64>,
    },
    Bounded {
        combinations: u64,
        limit: u64,
        maximum: Amount,
        payout_step: Amount,
        cap_possible: bool,
    },
    Seeded,
}

#[derive(Debug, PartialEq, Eq)]
pub enum SupportError {
    Enumeration(EnumerationError),
    SearchLimit,
    DuplicateSeed,
    Replay(RoundError),
}

#[derive(Debug)]
pub struct SupportEvidence {
    identity: SnapshotIdentity,
    natural: NaturalSupport,
    budget: usize,
    replays: BTreeMap<Amount, usize>,
    searched: usize,
    unclassified_attempts: usize,
    unused_completions: u64,
    payout_limit: Amount,
    clips: bool,
    maximum_return: Option<MaximumReturnStats>,
}

fn gcd(mut left: u64, mut right: u64) -> u64 {
    while right != 0 {
        (left, right) = (right, left % right);
    }
    left
}

fn natural_support(
    snapshot: &ResolvedSnapshot,
    cap: Amount,
    enumeration_limit: u64,
) -> Result<NaturalSupport, SupportError> {
    if snapshot.has_round_counter() {
        let analysis = snapshot
            .composed()
            .ok_or(SupportError::Enumeration(
                EnumerationError::UnsupportedEvaluator,
            ))?
            .try_round_counter_analysis()
            .map_err(|_| SupportError::Enumeration(EnumerationError::InvalidCap))?
            .ok_or(SupportError::Enumeration(
                EnumerationError::UnsupportedEvaluator,
            ))?;
        if analysis.validate_cap(Some(cap)).is_err() {
            return Err(SupportError::Enumeration(EnumerationError::InvalidCap));
        }
        let mut stationary_shares: BTreeMap<Amount, Share> = BTreeMap::new();
        let mut stop_upper_bounds: BTreeMap<Amount, u64> = BTreeMap::new();
        for &state in &analysis.reachable_states {
            let pi_s = &analysis.stationary_weights[state as usize];
            if pi_s.is_zero() {
                continue;
            }
            for (&(_, payout), &count) in &analysis.groups[state as usize] {
                if count == 0 {
                    continue;
                }
                let cond =
                    Share::new(count, analysis.total_combinations).expect("total_combinations > 0");
                let contribution = pi_s * &cond;
                if !contribution.is_zero() {
                    let entry = stationary_shares.entry(payout).or_insert_with(Share::zero);
                    *entry = &*entry + &contribution;
                    let bound = stop_upper_bounds.entry(payout).or_insert(0);
                    *bound = bound.saturating_add(count).min(analysis.total_combinations);
                }
            }
        }
        return Ok(NaturalSupport::RoundCounter {
            combinations: analysis.total_combinations,
            stationary_shares,
            stop_upper_bounds,
        });
    }
    let policy = snapshot.maximum_return_policy().map(|policy| policy.kind);
    let clips = matches!(policy, None | Some(PolicyKind::CappedContinuation));
    let payout_limit = if policy == Some(PolicyKind::NaturalLimit) {
        Amount(u64::MAX)
    } else {
        cap
    };
    match enumerate_round_awards(snapshot, clips.then_some(cap), enumeration_limit) {
        Ok(distribution) => {
            let counts = distribution
                .counts
                .into_iter()
                .filter_map(|(payout, count)| {
                    let key = payout.as_amount().filter(|key| *key <= payout_limit)?;
                    Some((key, count))
                })
                .collect();
            Ok(NaturalSupport::Enumerated {
                combinations: distribution.combinations,
                counts,
            })
        }
        Err(EnumerationError::MultiSpin) => Ok(NaturalSupport::Seeded),
        Err(EnumerationError::UnsupportedEvaluator) if snapshot.composed().is_some() => {
            Ok(NaturalSupport::Seeded)
        }
        Err(EnumerationError::CombinationLimit {
            combinations,
            limit,
        }) => {
            if snapshot.win_rules().is_some() {
                // Legacy prefix bounds cannot exclude payouts from substitutions,
                // reverse paths, grid matches or their multipliers.
                if policy == Some(PolicyKind::NaturalLimit) {
                    return Ok(NaturalSupport::Seeded);
                }
                return Ok(NaturalSupport::Bounded {
                    combinations,
                    limit,
                    maximum: payout_limit,
                    payout_step: Amount(1),
                    cap_possible: clips,
                });
            }
            let definition = &snapshot.snapshot().definition;
            let symbols = match &definition.independent_weights {
                Some(weights) => std::array::from_fn(|_| {
                    weights
                        .iter()
                        .map(|(id, _)| id.as_str())
                        .collect::<BTreeSet<_>>()
                }),
                None => definition
                    .strips
                    .each_ref()
                    .map(|strip| strip.iter().map(String::as_str).collect::<BTreeSet<_>>()),
            };
            // Every paid prefix requires its symbol on each reel it spans.
            let amounts = definition
                .awards
                .iter()
                .filter(|award| {
                    symbols[..award.count]
                        .iter()
                        .all(|reel| reel.contains(award.symbol_id.as_str()))
                })
                .map(|award| award.amount.0);
            let (maximum, step) = amounts.fold((0, 0), |(maximum, step), amount| {
                (maximum.max(amount), gcd(step, amount))
            });
            let uncapped = u128::from(maximum) * definition.lines.len() as u128;
            Ok(NaturalSupport::Bounded {
                combinations,
                limit,
                maximum: Amount(uncapped.min(u128::from(payout_limit.0)) as u64),
                payout_step: Amount(step),
                cap_possible: clips && uncapped >= u128::from(cap.0),
            })
        }
        Err(error) => Err(SupportError::Enumeration(error)),
    }
}

/// Evaluate support at the exact cap used by the plan. Seed results are replayed
/// here, so exhaustion and retained coverage cannot come from caller assertions.
pub fn inspect_support(
    snapshot: &ResolvedSnapshot,
    cap: Amount,
    enumeration_limit: u64,
    seeds: &[Seed],
    search_budget: usize,
) -> Result<SupportEvidence, SupportError> {
    if seeds.len() > MAX_SEARCH_SEEDS
        || search_budget > crate::generation::MAX_SEED_BUDGET as usize
        || seeds.len() > search_budget
    {
        return Err(SupportError::SearchLimit);
    }
    if seeds.iter().collect::<BTreeSet<_>>().len() != seeds.len() {
        return Err(SupportError::DuplicateSeed);
    }
    let natural = natural_support(snapshot, cap, enumeration_limit)?;
    let identity = SnapshotIdentity::new(snapshot, cap);
    let mut replays = BTreeMap::new();
    let mut unclassified_attempts = 0;
    let mut maximum_return = snapshot
        .maximum_return_policy()
        .map(MaximumReturnStats::new);
    for seed in seeds {
        match play_resolved_round(snapshot, *seed, identity.rules()) {
            Ok(round) => {
                if let (Some(stats), Some(observation)) =
                    (&mut maximum_return, round.maximum_return())
                {
                    stats.observe(observation, cap);
                }
                if let Some(key) = round.allocation_payout() {
                    *replays.entry(key).or_default() += 1;
                }
            }
            Err(error) if error.is_unclassified_attempt(snapshot) => unclassified_attempts += 1,
            Err(error) => return Err(SupportError::Replay(error)),
        }
    }
    Ok(SupportEvidence {
        identity,
        natural,
        budget: search_budget,
        replays,
        searched: seeds.len(),
        unclassified_attempts,
        maximum_return,
        payout_limit: if snapshot
            .maximum_return_policy()
            .is_some_and(|policy| policy.kind == PolicyKind::NaturalLimit)
        {
            Amount(u64::MAX)
        } else {
            cap
        },
        clips: snapshot
            .maximum_return_policy()
            .is_none_or(|policy| policy.kind == PolicyKind::CappedContinuation),
        unused_completions: {
            natural_cells(snapshot)
                .map(|cells| cells.unused_completions())
                .unwrap_or(1)
        },
    })
}

impl SupportEvidence {
    pub fn identity(&self) -> &SnapshotIdentity {
        &self.identity
    }

    pub fn natural(&self) -> &NaturalSupport {
        &self.natural
    }

    pub fn searched(&self) -> usize {
        self.searched
    }

    pub fn maximum_return(&self) -> Option<MaximumReturnStats> {
        self.maximum_return
    }

    pub fn unclassified_attempts(&self) -> usize {
        self.unclassified_attempts
    }

    pub fn search_budget(&self) -> usize {
        self.budget
    }

    pub fn missing_status(&self) -> PayoutStatus {
        if self.budget > 0 && self.searched == self.budget {
            PayoutStatus::Exhausted
        } else {
            PayoutStatus::Unsearched
        }
    }

    pub fn replayed(&self, payout: Amount) -> usize {
        self.replays.get(&payout).copied().unwrap_or_default()
    }

    /// Bounded evidence for an advisory when committing a proposed game edit.
    pub fn exact_payouts(
        &self,
        snapshot: &ResolvedSnapshot,
        targets: &[ExactTarget],
    ) -> Result<Vec<ExactPayoutEvidence>, SupportError> {
        let cap = self.identity.cap;
        if targets.len() > MAX_TARGET_BUCKETS || self.identity.math_hash != snapshot.math_hash() {
            return Err(SupportError::SearchLimit);
        }
        let mut unresolved = BTreeMap::new();
        let mut evidence = Vec::new();
        for ExactTarget {
            payout,
            probability,
            ..
        } in targets
        {
            let payout = *payout;
            if probability.is_zero() {
                continue;
            }
            if self.status(payout) == PayoutStatus::Impossible
                || composed_awards_exclude(snapshot, cap, payout)
            {
                evidence.push(ExactPayoutEvidence::Impossible { payout });
            } else if let NaturalSupport::Enumerated {
                combinations,
                counts,
            } = &self.natural
            {
                evidence.push(ExactPayoutEvidence::Enumerated {
                    payout,
                    hits: counts.get(&payout).copied().unwrap_or_default(),
                    trials: *combinations,
                });
            } else if let NaturalSupport::RoundCounter {
                stationary_shares, ..
            } = &self.natural
            {
                if let Some(probability) = stationary_shares.get(&payout) {
                    evidence.push(ExactPayoutEvidence::Stationary {
                        payout,
                        probability: probability.clone(),
                    });
                } else {
                    evidence.push(ExactPayoutEvidence::Impossible { payout });
                }
            } else {
                unresolved.insert(payout, 0);
            }
        }
        if !unresolved.is_empty() {
            for seed in derive_seeds(b"apply-exact-payouts-v1", [0; 32], EXACT_PAYOUT_SAMPLE) {
                match fast_round_outcome(snapshot, seed, cap) {
                    Ok(outcome) => {
                        if outcome.pool_eligible
                            && let Some(key) = outcome.credited_award.as_amount()
                            && let Some(hits) = unresolved.get_mut(&key)
                        {
                            *hits += 1;
                        }
                    }
                    Err(error) if error.is_unclassified_attempt(snapshot) => {}
                    Err(error) => return Err(SupportError::Replay(error)),
                }
            }
            evidence.extend(unresolved.into_iter().map(|(payout, hits)| {
                ExactPayoutEvidence::Sampled {
                    payout,
                    hits,
                    trials: EXACT_PAYOUT_SAMPLE,
                }
            }));
        }
        Ok(evidence)
    }

    pub fn status(&self, payout: Amount) -> PayoutStatus {
        if self.replayed(payout) > 0 {
            return PayoutStatus::Reachable;
        }
        match &self.natural {
            NaturalSupport::Enumerated { counts, .. } => {
                if counts.contains_key(&payout) {
                    PayoutStatus::Reachable
                } else {
                    PayoutStatus::Impossible
                }
            }
            NaturalSupport::RoundCounter {
                stationary_shares, ..
            } => {
                if stationary_shares.contains_key(&payout) {
                    PayoutStatus::Reachable
                } else {
                    PayoutStatus::Impossible
                }
            }
            NaturalSupport::Bounded { .. } | NaturalSupport::Seeded => {
                if self.bounds(payout, payout, &BTreeSet::new()).is_none() {
                    PayoutStatus::Impossible
                } else {
                    self.missing_status()
                }
            }
        }
    }

    pub(super) fn witnessed_bounds(
        &self,
        lower: Amount,
        upper: Amount,
        excluded: &BTreeSet<Amount>,
    ) -> Option<(Amount, Amount)> {
        match &self.natural {
            NaturalSupport::Enumerated { counts, .. } => bounds_in(counts, lower, upper, excluded),
            NaturalSupport::RoundCounter {
                stationary_shares, ..
            } => bounds_in(stationary_shares, lower, upper, excluded),
            NaturalSupport::Bounded { .. } | NaturalSupport::Seeded => {
                bounds_in(&self.replays, lower, upper, excluded)
            }
        }
    }

    pub(super) fn witnessed_keys(
        &self,
        lower: Amount,
        upper: Amount,
        excluded: &BTreeSet<Amount>,
        limit: usize,
    ) -> Vec<Amount> {
        match &self.natural {
            NaturalSupport::Enumerated { counts, .. } => keys_in(counts, lower, upper, excluded)
                .take(limit)
                .collect(),
            NaturalSupport::RoundCounter {
                stationary_shares, ..
            } => keys_in(stationary_shares, lower, upper, excluded)
                .take(limit)
                .collect(),
            NaturalSupport::Bounded { .. } | NaturalSupport::Seeded => {
                keys_in(&self.replays, lower, upper, excluded)
                    .take(limit)
                    .collect()
            }
        }
    }

    pub(super) fn bounds(
        &self,
        lower: Amount,
        upper: Amount,
        excluded: &BTreeSet<Amount>,
    ) -> Option<(Amount, Amount)> {
        let (maximum, payout_step, cap_possible) = match self.natural {
            NaturalSupport::Bounded {
                maximum,
                payout_step,
                cap_possible,
                ..
            } => (maximum, payout_step, cap_possible),
            NaturalSupport::Seeded => (self.payout_limit, Amount(1), self.clips),
            NaturalSupport::Enumerated { .. } | NaturalSupport::RoundCounter { .. } => {
                return self.witnessed_bounds(lower, upper, excluded);
            }
        };
        let upper = upper.min(maximum);
        if lower > upper {
            return None;
        }
        let cap = self.identity.cap;
        let include_cap = cap_possible && lower <= cap && cap <= upper && !excluded.contains(&cap);
        let step = payout_step.0.max(1);
        let first = lower.0.div_ceil(step).checked_mul(step);
        let low = first.and_then(|first| {
            let mut key = Amount(first);
            while key <= upper && excluded.contains(&key) {
                key = Amount(key.0.checked_add(step)?);
            }
            (key <= upper).then_some(key)
        });
        let high = || {
            let mut key = Amount(upper.0 / step * step);
            while key >= lower && excluded.contains(&key) {
                key = Amount(key.0.checked_sub(step)?);
            }
            (key >= lower).then_some(key)
        };
        match (low, include_cap) {
            (Some(first), true) => Some((first.min(cap), cap)),
            (Some(first), false) => high().map(|last| (first, last)),
            (None, true) => Some((cap, cap)),
            (None, false) => None,
        }
    }

    pub(super) fn stop_count(&self, keys: &[Amount]) -> Option<u64> {
        if keys.is_empty() {
            return Some(0);
        }
        match &self.natural {
            NaturalSupport::Enumerated { counts, .. } => {
                let count = keys.iter().filter_map(|key| counts.get(key)).sum::<u64>();
                Some(count.saturating_mul(self.unused_completions))
            }
            NaturalSupport::RoundCounter {
                combinations,
                stop_upper_bounds,
                ..
            } => {
                let count = keys
                    .iter()
                    .filter_map(|key| stop_upper_bounds.get(key))
                    .fold(0_u64, |acc, &c| acc.saturating_add(c))
                    .min(*combinations);
                Some(count)
            }
            _ => None,
        }
    }
}

fn composed_awards_exclude(snapshot: &ResolvedSnapshot, cap: Amount, payout: Amount) -> bool {
    let Some(game) = snapshot.composed() else {
        return false;
    };
    if payout.0 == 0 || payout >= cap || game.has_grid_effects() || game.has_locked_coins() {
        return false;
    }
    // With no grid effects or reset features, credits below the cap are sums
    // of integer multiples of authored awards. Awards above the target can
    // never contribute. Taking all remaining awards is deliberately generous:
    // it includes mutually exclusive wins and awards that may never be drawn.
    let modes = std::iter::once(&game.base)
        .filter(|_| !game.is_buy_bonus())
        .chain(&game.feature_modes);
    let step = modes
        .flat_map(|mode| {
            mode.awards.iter().map(|award| award.amount).chain(
                mode.win_rules
                    .rules()
                    .iter()
                    .flat_map(|rule| rule.awards.iter().map(|award| award.amount)),
            )
        })
        .filter(|amount| *amount <= payout)
        .fold(0, |step, amount| gcd(step, amount.0));
    step == 0 || !payout.0.is_multiple_of(step)
}

fn keys_in<'a, T>(
    keys: &'a BTreeMap<Amount, T>,
    lower: Amount,
    upper: Amount,
    excluded: &'a BTreeSet<Amount>,
) -> impl DoubleEndedIterator<Item = Amount> + 'a {
    keys.range(lower..=upper)
        .map(|(key, _)| *key)
        .filter(|key| !excluded.contains(key))
}

fn bounds_in<T>(
    keys: &BTreeMap<Amount, T>,
    lower: Amount,
    upper: Amount,
    excluded: &BTreeSet<Amount>,
) -> Option<(Amount, Amount)> {
    let mut candidates = keys_in(keys, lower, upper, excluded);
    let first = candidates.next()?;
    Some((first, candidates.next_back().unwrap_or(first)))
}

impl DiversityMinima {
    pub(super) fn exceeds_stop_count(self, count: u64) -> bool {
        [self.grids, self.patterns, self.experiences]
            .into_iter()
            .any(|required| required > count)
    }
}
