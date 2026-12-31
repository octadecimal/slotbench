use super::{
    Error, Generation, digest_hex, is_zero,
    retention::RetentionTracker,
    split::{AwardSplit, KeptSeed, MAX_LATEST_KEPT},
};
use crate::{
    Amount,
    compute::ComputePool,
    maximum_return::{FastRoundOutcome, MaximumReturnStats, RoundAward, RoundMaximumReturn},
    round::{
        GeneratedRound, Payload, fast_round_outcome, play_resolved_round_with_event_budget,
        supports_fast_outcome,
    },
    stream::Seed,
};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, ops::Range};

const MAX_CHECKPOINT_BYTES: usize = 512 * 1024;
/// Seeds screened together. The size bounds buffered rounds and the work
/// discarded past a saturation cutoff; it never affects results.
const SCAN_CHUNK_SIZE: u32 = 512;

/// Replay inputs and fingerprints. The trace hash binds the complete seeded
/// ledger, including draws and completion. Replay materializes it on demand.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Outcome {
    pub ordinal: u32,
    pub seed: Seed,
    pub payout: Amount,
    pub trace_hash: String,
    /// The visible cells, so different random inputs can show the same grid.
    pub grid_hash: String,
    /// The ordered set of credited Lines paths and their winning symbols.
    pub pattern_hash: String,
    /// The visible grid, credited pattern, requested and paid awards, and completion.
    pub experience_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_award: Option<RoundAward>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SeedDecisionReason {
    Kept,
    Saturated,
    Unweighted,
    Unclassified,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeedDecision {
    pub ordinal: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub payout: Option<Amount>,
    pub kept: bool,
    pub reason: SeedDecisionReason,
}

#[derive(Clone, Debug)]
pub struct Discovery {
    run_hash: String,
    ranges: Vec<Range<u32>>,
    outcomes: BTreeMap<u32, Kept>,
    unclassified_attempts: u32,
    probe_failures: Vec<u32>,
    maximum_return: Option<MaximumReturnStats>,
    tracker: Option<RetentionTracker>,
    saturated: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Checkpoint {
    run_hash: String,
    ranges: Vec<Range<u32>>,
    retained_ordinals: Vec<u32>,
    #[serde(default, skip_serializing_if = "is_zero")]
    unclassified_attempts: u32,
    #[serde(default, skip_serializing_if = "is_zero")]
    unscanned_probe_failures: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    maximum_return: Option<MaximumReturnStats>,
}

/// A retained outcome and its award split. The split stays out of `Outcome`,
/// whose encoding is part of every result digest an archive records.
#[derive(Clone, Debug)]
struct Kept {
    outcome: Outcome,
    split: AwardSplit,
}

impl Discovery {
    pub fn scanned_ranges(&self) -> &[Range<u32>] {
        &self.ranges
    }

    pub fn searched(&self) -> u32 {
        self.ranges
            .iter()
            .map(|range| range.end - range.start)
            .sum()
    }

    pub fn outcomes(&self) -> impl ExactSizeIterator<Item = &Outcome> {
        self.outcomes.values().map(|kept| &kept.outcome)
    }

    pub fn outcome_by_ordinal(&self, ordinal: u32) -> Option<&Outcome> {
        self.outcomes.get(&ordinal).map(|kept| &kept.outcome)
    }

    /// Where a retained seed's payout was credited.
    pub fn split(&self, ordinal: u32) -> Option<AwardSplit> {
        self.outcomes.get(&ordinal).map(|kept| kept.split)
    }

    /// Up to [`MAX_LATEST_KEPT`] seeds for each payout, newest first.
    pub fn latest_kept(&self) -> BTreeMap<Amount, Vec<KeptSeed>> {
        let mut latest = BTreeMap::<Amount, Vec<KeptSeed>>::new();
        for kept in self.outcomes.values().rev() {
            let seeds = latest.entry(kept.outcome.payout).or_default();
            if seeds.len() < MAX_LATEST_KEPT {
                seeds.push(KeptSeed::new(&kept.outcome, kept.split));
            }
        }
        latest
    }

    pub fn unclassified_attempts(&self) -> u32 {
        self.unclassified_attempts
    }

    /// Failed probes outside the scanned ranges. Failures inside them are
    /// already in [`Self::unclassified_attempts`].
    pub fn unscanned_probe_failures(&self) -> u32 {
        self.probe_failures
            .iter()
            .filter(|ordinal| !self.ranges.iter().any(|range| range.contains(ordinal)))
            .count() as u32
    }

    pub fn maximum_return(&self) -> Option<MaximumReturnStats> {
        self.maximum_return
    }

    /// True for a per-bucket run once every positive bucket has reached its
    /// retention cap.
    pub fn is_saturated(&self) -> bool {
        self.saturated
    }

    pub(super) fn tracker(&self) -> Option<&RetentionTracker> {
        self.tracker.as_ref()
    }

    /// Version and immutable inputs are bound by the run hash. Retained IDs
    /// and cursor ranges are persisted together by the caller.
    pub fn checkpoint(&self) -> Result<Vec<u8>, Error> {
        serde_json::to_vec(&Checkpoint {
            run_hash: self.run_hash.clone(),
            ranges: self.ranges.clone(),
            retained_ordinals: self.outcomes.keys().copied().collect(),
            unclassified_attempts: self.unclassified_attempts,
            unscanned_probe_failures: self.unscanned_probe_failures(),
            maximum_return: self.maximum_return,
        })
        .map_err(Error::Encoding)
    }
}

/// One seed's settlement. Evaluators without a ledger-free path have already
/// played the round, so an allocatable one is carried along for description.
struct Screened {
    settlement: FastRoundOutcome,
    round: Option<GeneratedRound>,
}

struct Selected {
    ordinal: u32,
    payout: Amount,
    screened: Screened,
}

fn settlement(round: &GeneratedRound) -> FastRoundOutcome {
    FastRoundOutcome {
        raw_award: round
            .maximum_return()
            .map_or(round.total(), |evidence| evidence.raw_award),
        credited_award: round.total(),
        pool_eligible: round.pool_eligible(),
    }
}

/// Matches `GeneratedRound::allocation_payout`.
fn allocation_payout(settlement: &FastRoundOutcome) -> Option<Amount> {
    settlement
        .pool_eligible
        .then(|| settlement.credited_award.as_amount())
        .flatten()
}

impl Generation<'_> {
    pub fn start(&self) -> Discovery {
        Discovery {
            run_hash: self.run_hash.clone(),
            ranges: Vec::new(),
            outcomes: BTreeMap::new(),
            unclassified_attempts: 0,
            probe_failures: self.probe_failures.clone(),
            maximum_return: self.maximum_return_stats(),
            tracker: self.retention.as_ref().map(RetentionTracker::new),
            saturated: false,
        }
    }

    /// [`Self::scan_with_pool`] on the calling thread.
    pub fn scan(&self, discovery: &mut Discovery, range: Range<u32>) -> Result<(), Error> {
        self.scan_with_pool(discovery, range, &ComputePool::single_threaded())
    }

    /// Scan a half-open range. A failed scan commits neither outcomes nor
    /// cursor, so a caller can safely retry it. Independently scanned shards
    /// can be joined in any completion order under the legacy global limit;
    /// per-bucket runs scan a contiguous zero-based prefix and stop early once
    /// every positive bucket has reached its retention cap.
    ///
    /// Workers screen and describe seeds, while every decision is committed in
    /// ordinal order, so results are identical for any thread count.
    pub fn scan_with_pool(
        &self,
        discovery: &mut Discovery,
        range: Range<u32>,
        pool: &ComputePool,
    ) -> Result<(), Error> {
        self.check_run(&discovery.run_hash)?;
        self.check_range(&range)?;
        let full_ranges = joined_ranges(&discovery.ranges, std::slice::from_ref(&range))?;
        let cap = self
            .allocation
            .identity()
            .rules()
            .cap
            .ok_or(Error::StaleIdentity)?;
        let mut limits = None;
        if let Some(plan) = &self.retention {
            let expected_start = discovery.ranges.last().map_or(0, |last| last.end);
            if range.start != expected_start {
                return Err(Error::InvalidRange);
            }
            if discovery.saturated {
                return Ok(());
            }
            let tracker = discovery
                .tracker
                .clone()
                .unwrap_or_else(|| RetentionTracker::new(plan));
            limits = Some((plan, tracker));
        }
        let mut retained = BTreeMap::new();
        let mut unclassified_attempts = 0;
        let mut maximum_return = self.maximum_return_stats();
        let mut scanned_end = range.start;
        let mut saturated = false;
        while scanned_end < range.end && !saturated {
            let chunk = scanned_end..range.end.min(scanned_end + SCAN_CHUNK_SIZE);
            let screened = self.screen(chunk.clone(), cap, pool);
            let mut selected = Vec::new();
            let mut failure = None;
            for (ordinal, attempt) in chunk.zip(screened) {
                let screened = match attempt {
                    Ok(screened) => screened,
                    Err(Error::Replay(error)) if error.is_unclassified_attempt(self.snapshot) => {
                        unclassified_attempts += 1;
                        scanned_end = ordinal + 1;
                        continue;
                    }
                    Err(error) => {
                        failure = Some(error);
                        break;
                    }
                };
                scanned_end = ordinal + 1;
                let FastRoundOutcome {
                    raw_award,
                    credited_award,
                    pool_eligible,
                } = screened.settlement;
                if let Some(stats) = &mut maximum_return {
                    let policy = stats.policy;
                    stats.observe(
                        RoundMaximumReturn {
                            policy,
                            raw_award,
                            credited_award,
                            pool_eligible,
                        },
                        cap,
                    );
                }
                let Some((payout, bucket)) =
                    allocation_payout(&screened.settlement).and_then(|payout| {
                        self.weights.index_of(payout).map(|bucket| (payout, bucket))
                    })
                else {
                    continue;
                };
                if let Some((plan, tracker)) = &mut limits {
                    if !tracker.can_retain(plan, bucket) {
                        continue;
                    }
                    tracker.record(plan, bucket);
                    saturated = tracker.is_all_saturated(plan);
                } else if let Err(error) = self
                    .check_retention(discovery.outcomes.len() + retained.len() + selected.len() + 1)
                {
                    failure = Some(error);
                    break;
                }
                selected.push(Selected {
                    ordinal,
                    payout,
                    screened,
                });
                if saturated {
                    break;
                }
            }
            // Describing comes before a later seed's failure, so the first
            // error in ordinal order is the one reported.
            for kept in pool.par_map_ordered(&selected, |seed| self.materialize(seed)) {
                let kept = kept?;
                retained.insert(kept.outcome.ordinal, kept);
            }
            if let Some(error) = failure {
                return Err(error);
            }
        }
        let ranges = if scanned_end == range.end {
            full_ranges
        } else {
            joined_ranges(
                &discovery.ranges,
                std::slice::from_ref(&(range.start..scanned_end)),
            )?
        };
        discovery.outcomes.append(&mut retained);
        discovery.ranges = ranges;
        discovery.unclassified_attempts += unclassified_attempts;
        if let (Some(stats), Some(shard)) = (&mut discovery.maximum_return, maximum_return) {
            stats.merge(shard);
        }
        if let Some((_, tracker)) = limits {
            discovery.tracker = Some(tracker);
            discovery.saturated = saturated;
        }
        Ok(())
    }

    /// The probed ordinals that cannot be classified.
    pub(super) fn failed_probes(&self, cap: Amount) -> Result<Vec<u32>, Error> {
        let probes = 0..self.settings.evidence_seeds;
        let screened = self.screen(probes.clone(), cap, &ComputePool::single_threaded());
        let mut failed = Vec::new();
        for (ordinal, attempt) in probes.zip(screened) {
            match attempt {
                Ok(_) => {}
                Err(Error::Replay(error)) if error.is_unclassified_attempt(self.snapshot) => {
                    failed.push(ordinal);
                }
                Err(error) => return Err(error),
            }
        }
        Ok(failed)
    }

    /// Settle each seed in the range, in order. The ledger-free path assumes
    /// the default step limit, so any other limit plays the full round.
    fn screen(
        &self,
        range: Range<u32>,
        cap: Amount,
        pool: &ComputePool,
    ) -> Vec<Result<Screened, Error>> {
        let step_limit = self.allocation.identity().rules().step_limit;
        let ledger_free = supports_fast_outcome(self.snapshot)
            && step_limit == self.snapshot.default_step_limit();
        pool.par_map_range(range, |ordinal| {
            if ledger_free {
                return fast_round_outcome(self.snapshot, self.settings.seed(ordinal), cap)
                    .map(|settlement| Screened {
                        settlement,
                        round: None,
                    })
                    .map_err(Error::Replay);
            }
            let round = self.play(ordinal, None)?;
            // Drop ledgers that cannot be retained before buffering the chunk.
            let allocatable = round
                .allocation_payout()
                .is_some_and(|payout| self.weights.contains(payout));
            Ok(Screened {
                settlement: settlement(&round),
                round: allocatable.then_some(round),
            })
        })
    }

    fn materialize(&self, selected: &Selected) -> Result<Kept, Error> {
        let &Selected {
            ordinal,
            payout,
            ref screened,
        } = selected;
        if let Some(round) = &screened.round {
            return self.keep(ordinal, round, payout);
        }
        let round = self.play(ordinal, None)?;
        // The complete ledger is authoritative: refuse a screen it contradicts.
        if settlement(&round) != screened.settlement {
            return Err(Error::InvalidTrace);
        }
        self.keep(ordinal, &round, payout)
    }

    fn keep(&self, ordinal: u32, round: &GeneratedRound, payout: Amount) -> Result<Kept, Error> {
        Ok(Kept {
            outcome: self.describe(ordinal, round, payout)?,
            split: AwardSplit::of(round, payout)?,
        })
    }

    pub fn merge(&self, discovery: &mut Discovery, shard: Discovery) -> Result<(), Error> {
        self.check_run(&discovery.run_hash)?;
        self.check_run(&shard.run_hash)?;
        if self.retention.is_some() {
            if shard.ranges.is_empty() {
                return Ok(());
            }
            if discovery.ranges.is_empty() {
                *discovery = shard;
                return Ok(());
            }
            return Err(Error::InvalidRange);
        }
        let ranges = joined_ranges(&discovery.ranges, &shard.ranges)?;
        self.check_retention(discovery.outcomes.len() + shard.outcomes.len())?;
        discovery.outcomes.extend(shard.outcomes);
        discovery.ranges = ranges;
        discovery.unclassified_attempts += shard.unclassified_attempts;
        if let (Some(stats), Some(shard)) = (&mut discovery.maximum_return, shard.maximum_return) {
            stats.merge(shard);
        }
        Ok(())
    }

    /// [`Self::restore_with_pool`] on the calling thread.
    pub fn restore(&self, bytes: &[u8]) -> Result<Discovery, Error> {
        self.restore_with_pool(bytes, &ComputePool::single_threaded())
    }

    /// Restore only from canonical ranges and the same frozen run. Replaying
    /// the bounded scanned positions checks both retained IDs and omissions.
    pub fn restore_with_pool(&self, bytes: &[u8], pool: &ComputePool) -> Result<Discovery, Error> {
        let checkpoint = read_checkpoint(bytes)?;
        self.check_run(&checkpoint.run_hash)?;
        if checkpoint.ranges.len() > self.settings.seed_budget as usize
            || !checkpoint
                .ranges
                .windows(2)
                .all(|pair| pair[0].end < pair[1].start)
            || (self.retention.is_some()
                && !checkpoint.ranges.is_empty()
                && (checkpoint.ranges.len() != 1 || checkpoint.ranges[0].start != 0))
        {
            return Err(Error::InvalidCheckpoint);
        }
        for range in &checkpoint.ranges {
            self.check_range(range)?;
        }
        self.check_retention(checkpoint.retained_ordinals.len())?;
        let mut discovery = self.start();
        for range in &checkpoint.ranges {
            self.scan_with_pool(&mut discovery, range.clone(), pool)?;
        }
        if discovery.ranges != checkpoint.ranges
            || discovery.unclassified_attempts != checkpoint.unclassified_attempts
            || discovery.unscanned_probe_failures() != checkpoint.unscanned_probe_failures
            || discovery.maximum_return != checkpoint.maximum_return
            || !discovery
                .outcomes
                .keys()
                .copied()
                .eq(checkpoint.retained_ordinals)
        {
            return Err(Error::InvalidCheckpoint);
        }
        Ok(discovery)
    }

    /// [`Self::extend_with_pool`] on the calling thread.
    pub fn extend(
        self,
        discovery: Discovery,
        seed_budget: u32,
        max_retained: u32,
    ) -> Result<(Self, Discovery), Error> {
        self.extend_with_pool(
            discovery,
            seed_budget,
            max_retained,
            &ComputePool::single_threaded(),
        )
    }

    /// Transfer already verified progress to a run with the same frozen
    /// allocation and seed ordering and budgets at least as large.
    pub fn extend_with_pool(
        self,
        mut discovery: Discovery,
        seed_budget: u32,
        max_retained: u32,
        pool: &ComputePool,
    ) -> Result<(Self, Discovery), Error> {
        self.check_discovery(&discovery)?;
        let rescan = self.retention.is_some() && max_retained != self.settings.max_retained;
        let extended = self.with_budget(seed_budget, max_retained)?;
        if rescan {
            let mut rescanned = extended.start();
            for range in discovery.scanned_ranges() {
                extended.scan_with_pool(&mut rescanned, range.clone(), pool)?;
            }
            return Ok((extended, rescanned));
        }
        discovery.run_hash.clone_from(&extended.run_hash);
        Ok((extended, discovery))
    }

    /// Materialize the complete ledger for a retained outcome and confirm
    /// its identity and fingerprints against a fresh execution.
    pub fn replay(&self, outcome: &Outcome) -> Result<GeneratedRound, Error> {
        self.replay_with_event_budget(outcome, None)
    }

    pub fn replay_bounded(
        &self,
        outcome: &Outcome,
        event_bytes: usize,
    ) -> Result<GeneratedRound, Error> {
        self.replay_with_event_budget(outcome, Some(event_bytes))
    }

    /// Replay a retained outcome and report it as a listed seed.
    pub fn kept_seed(&self, outcome: &Outcome) -> Result<KeptSeed, Error> {
        let split = AwardSplit::of(&self.replay(outcome)?, outcome.payout)?;
        Ok(KeptSeed::new(outcome, split))
    }

    /// Play one seed a checkpoint lists, without scanning the seeds around it.
    /// `None` means the checkpoint does not list the seed.
    ///
    /// A checkpoint holds no fingerprints, so this trusts its list: verify the
    /// bytes against a saved digest first. Restoring is what proves the list.
    pub fn replay_checkpointed(
        &self,
        bytes: &[u8],
        ordinal: u32,
        event_bytes: usize,
    ) -> Result<Option<GeneratedRound>, Error> {
        let checkpoint = read_checkpoint(bytes)?;
        self.check_run(&checkpoint.run_hash)?;
        if !checkpoint.retained_ordinals.contains(&ordinal) {
            return Ok(None);
        }
        if ordinal >= self.settings.seed_budget {
            return Err(Error::InvalidCheckpoint);
        }
        let round = self.play(ordinal, Some(event_bytes))?;
        if !round
            .allocation_payout()
            .is_some_and(|payout| self.weights.contains(payout))
        {
            return Err(Error::InvalidTrace);
        }
        Ok(Some(round))
    }

    fn replay_with_event_budget(
        &self,
        outcome: &Outcome,
        event_bytes: Option<usize>,
    ) -> Result<GeneratedRound, Error> {
        if outcome.ordinal >= self.settings.seed_budget {
            return Err(Error::InvalidTrace);
        }
        let round = self.play(outcome.ordinal, event_bytes)?;
        if round.allocation_payout() != Some(outcome.payout)
            || !self.weights.contains(outcome.payout)
            || self.describe(outcome.ordinal, &round, outcome.payout)? != *outcome
        {
            return Err(Error::InvalidTrace);
        }
        Ok(round)
    }

    fn check_range(&self, range: &Range<u32>) -> Result<(), Error> {
        if range.start >= range.end || range.end > self.settings.seed_budget {
            return Err(Error::InvalidRange);
        }
        Ok(())
    }

    fn maximum_return_stats(&self) -> Option<MaximumReturnStats> {
        self.snapshot
            .maximum_return_policy()
            .map(MaximumReturnStats::new)
    }

    fn check_retention(&self, count: usize) -> Result<(), Error> {
        if count > self.settings.max_retained as usize {
            return Err(Error::RetentionLimit);
        }
        Ok(())
    }

    fn play(&self, index: u32, event_bytes: Option<usize>) -> Result<GeneratedRound, Error> {
        play_resolved_round_with_event_budget(
            self.snapshot,
            self.settings.seed(index),
            self.allocation.identity().rules(),
            event_bytes,
        )
        .map_err(Error::Replay)
    }

    pub(super) fn describe(
        &self,
        index: u32,
        round: &GeneratedRound,
        payout: Amount,
    ) -> Result<Outcome, Error> {
        let Some(Payload::RoundCompleted { reason }) =
            round.events().last().map(|event| &event.payload)
        else {
            return Err(Error::InvalidTrace);
        };
        if self.snapshot.composed().is_some() {
            return self.describe_composed(index, round, payout);
        }
        let grid = revealed_grid(round).ok_or(Error::InvalidTrace)?;
        if self.snapshot.free_spins().is_some() {
            return self.describe_free_spins(index, round, payout);
        }
        if self.snapshot.grid_effects().is_some() {
            return self.describe_grid_effects(index, round, &grid, payout);
        }
        let credits: Vec<_> = round
            .events()
            .iter()
            .filter_map(|event| match &event.payload {
                Payload::AwardApplied { id, requested } => {
                    Some((id.as_str(), *requested, event.delta))
                }
                _ => None,
            })
            .collect();
        let raw_award = round.maximum_return().map(|evidence| evidence.raw_award);
        if let Some(win_rules) = self.snapshot.win_rules() {
            let candidates = round
                .events()
                .iter()
                .find_map(|event| match &event.payload {
                    Payload::WinRulesEvaluated { candidates } => Some(candidates),
                    _ => None,
                })
                .ok_or(Error::InvalidTrace)?;
            let by_id: BTreeMap<_, _> = candidates
                .iter()
                .filter(|candidate| candidate.accepted())
                .map(|candidate| (candidate.id.as_str(), candidate))
                .collect();
            let pattern = credits
                .iter()
                .map(|&(id, _, _)| {
                    let candidate = by_id.get(id).ok_or(Error::InvalidTrace)?;
                    Ok((
                        &candidate.rule_id,
                        &candidate.line_id,
                        &candidate.symbol_id,
                        &candidate.positions,
                    ))
                })
                .collect::<Result<Vec<_>, Error>>()?;
            if let Some(active_grid) = win_rules.project_grid(&grid) {
                return Ok(Outcome {
                    ordinal: index,
                    seed: self.settings.seed(index),
                    payout,
                    raw_award,
                    trace_hash: digest_hex(b"emotiona-lines-trace-v1\0", round)?,
                    grid_hash: digest_hex(b"emotiona-topology-grid-v6\0", &active_grid)?,
                    pattern_hash: digest_hex(b"emotiona-topology-pattern-v6\0", &pattern)?,
                    experience_hash: digest_hex(
                        b"emotiona-topology-experience-v6\0",
                        &(active_grid, &pattern, &credits, reason),
                    )?,
                });
            }
            return Ok(Outcome {
                ordinal: index,
                seed: self.settings.seed(index),
                payout,
                raw_award,
                trace_hash: digest_hex(b"emotiona-lines-trace-v1\0", round)?,
                grid_hash: digest_hex(b"emotiona-lines-grid-v1\0", &grid)?,
                pattern_hash: digest_hex(b"emotiona-win-rules-pattern-v4\0", &pattern)?,
                experience_hash: digest_hex(
                    b"emotiona-win-rules-experience-v4\0",
                    &(&grid, &pattern, &credits, reason),
                )?,
            });
        }
        let lines = &self.snapshot.snapshot().definition.lines;
        let pattern = credits
            .iter()
            .map(|&(id, _, _)| {
                let index = lines
                    .binary_search_by(|line| line.id.as_str().cmp(id))
                    .map_err(|_| Error::InvalidTrace)?;
                Ok((id, &grid[0][lines[index].rows[0]]))
            })
            .collect::<Result<Vec<_>, Error>>()?;
        Ok(Outcome {
            ordinal: index,
            seed: self.settings.seed(index),
            payout,
            raw_award,
            trace_hash: digest_hex(b"emotiona-lines-trace-v1\0", round)?,
            grid_hash: digest_hex(b"emotiona-lines-grid-v1\0", &grid)?,
            pattern_hash: digest_hex(b"emotiona-lines-pattern-v1\0", &pattern)?,
            experience_hash: digest_hex(
                b"emotiona-lines-experience-v1\0",
                &(&grid, &pattern, &credits, reason),
            )?,
        })
    }

    fn describe_grid_effects(
        &self,
        index: u32,
        round: &GeneratedRound,
        initial: &[[String; 3]; 5],
        payout: Amount,
    ) -> Result<Outcome, Error> {
        let layout = self.snapshot.win_rules().and_then(|rules| rules.layout());
        let active = (0..5)
            .flat_map(|column| (0..3).map(move |row| [column, row]))
            .filter(|&cell| layout.is_none_or(|layout| layout.is_active(cell)))
            .collect::<Vec<_>>();
        let mut grids = vec![
            active
                .iter()
                .map(|&[column, row]| Some(initial[column][row].as_str()))
                .collect::<Vec<_>>(),
        ];
        let mut awards = BTreeMap::new();
        let mut credits = Vec::new();
        let mut patterns = Vec::new();
        let mut transforms = Vec::new();
        for event in round.events() {
            match &event.payload {
                Payload::GridTransformed(change) => {
                    grids.push(
                        active
                            .iter()
                            .map(|&[column, row]| change.after[column][row].as_deref())
                            .collect(),
                    );
                    transforms.push(&event.payload);
                    if change.collected.0 > 0 {
                        awards.insert(
                            format!("grid-{}.collection", event.sequence),
                            (
                                change.action.as_str(),
                                None,
                                None,
                                change.positions.as_slice(),
                                grids.len(),
                            ),
                        );
                    }
                }
                Payload::WinRulesEvaluated { candidates } => {
                    for win in candidates.iter().filter(|win| win.accepted()) {
                        awards.insert(
                            win.id.clone(),
                            (
                                win.rule_id.as_str(),
                                win.line_id.as_deref(),
                                Some(win.symbol_id.as_str()),
                                win.positions.as_slice(),
                                grids.len(),
                            ),
                        );
                    }
                }
                Payload::AwardApplied { id, requested } => {
                    patterns.push(awards.remove(id).ok_or(Error::InvalidTrace)?);
                    credits.push((requested, event.delta));
                }
                _ => {}
            }
        }
        Ok(Outcome {
            ordinal: index,
            seed: self.settings.seed(index),
            payout,
            raw_award: round.maximum_return().map(|evidence| evidence.raw_award),
            trace_hash: digest_hex(b"emotiona-lines-trace-v1\0", round)?,
            grid_hash: digest_hex(b"emotiona-effects-grids-v7\0", &grids)?,
            pattern_hash: digest_hex(b"emotiona-effects-pattern-v7\0", &patterns)?,
            experience_hash: digest_hex(
                b"emotiona-effects-experience-v7\0",
                &(
                    grids,
                    patterns,
                    credits,
                    transforms,
                    round.events().last().map(|event| &event.payload),
                ),
            )?,
        })
    }

    fn describe_free_spins(
        &self,
        index: u32,
        round: &GeneratedRound,
        payout: Amount,
    ) -> Result<Outcome, Error> {
        let mut grids = Vec::new();
        let mut candidates = BTreeMap::new();
        let mut pattern = Vec::new();
        let mut state = Vec::new();
        for event in round.events() {
            match &event.payload {
                Payload::GridRevealed { columns, .. } | Payload::CellsRevealed { columns, .. } => {
                    grids.push(columns);
                }
                Payload::WinRulesEvaluated {
                    candidates: evaluated,
                } => {
                    candidates.clear();
                    candidates.extend(
                        evaluated
                            .iter()
                            .filter(|win| win.accepted())
                            .map(|win| (win.id.as_str(), win)),
                    );
                }
                Payload::AwardApplied { id, requested } => {
                    let win = candidates.get(id.as_str()).ok_or(Error::InvalidTrace)?;
                    pattern.push((
                        grids.len(),
                        &win.rule_id,
                        &win.line_id,
                        &win.symbol_id,
                        &win.positions,
                        *requested,
                        event.delta,
                    ));
                }
                Payload::VariableSet { .. }
                | Payload::FeatureEntered
                | Payload::FeatureExited
                | Payload::RoundCompleted { .. } => {
                    state.push((grids.len(), &event.mode_path, &event.payload));
                }
                _ => {}
            }
        }
        // Keep credits separate from winning patterns so amounts alone do not
        // create new patterns. Spin ordinals associate wins with their grids.
        let positions: Vec<_> = pattern
            .iter()
            .map(|(spin, rule, line, symbol, cells, _, _)| (spin, rule, line, symbol, cells))
            .collect();
        Ok(Outcome {
            ordinal: index,
            seed: self.settings.seed(index),
            payout,
            raw_award: round.maximum_return().map(|evidence| evidence.raw_award),
            trace_hash: digest_hex(b"emotiona-lines-trace-v1\0", round)?,
            grid_hash: digest_hex(b"emotiona-free-spins-grids-v5\0", &grids)?,
            pattern_hash: digest_hex(b"emotiona-free-spins-pattern-v5\0", &positions)?,
            experience_hash: digest_hex(
                b"emotiona-free-spins-experience-v5\0",
                &(grids, &pattern, state),
            )?,
        })
    }

    fn describe_composed(
        &self,
        index: u32,
        round: &GeneratedRound,
        payout: Amount,
    ) -> Result<Outcome, Error> {
        type AwardSpec<'a> = (
            String,
            Option<String>,
            Option<String>,
            Vec<[usize; 2]>,
            Option<u64>,
            usize,
        );
        let mut grids: Vec<&[Vec<Option<String>>]> = Vec::new();
        let mut current_grid: Option<&[Vec<Option<String>>]> = None;
        let mut awards = BTreeMap::<String, AwardSpec<'_>>::new();
        let mut locked_actions = BTreeMap::<[usize; 2], String>::new();
        let mut entry_seqs: Vec<usize> = Vec::new();
        let mut pattern = Vec::new();
        let mut transforms = Vec::new();
        let mut state = Vec::new();
        for event in round.events() {
            match &event.payload {
                Payload::GridRevealed { columns, .. } | Payload::CellsRevealed { columns, .. } => {
                    grids.push(columns.as_slice());
                    current_grid = Some(columns.as_slice());
                    awards.clear();
                }
                Payload::GridTransformed(change) => {
                    grids.push(change.after.as_slice());
                    current_grid = Some(change.after.as_slice());
                    transforms.push(&event.payload);
                    for &(pos, _) in &change.locked_values {
                        locked_actions
                            .entry(pos)
                            .or_insert_with(|| change.action.clone());
                    }
                    if change.collected.0 > 0 {
                        awards.insert(
                            format!("grid-{}.collection", event.sequence),
                            (
                                change.action.clone(),
                                None,
                                None,
                                change.positions.clone(),
                                None,
                                grids.len(),
                            ),
                        );
                    }
                }
                Payload::WinRulesEvaluated { candidates } => {
                    for win in candidates.iter().filter(|win| win.accepted()) {
                        awards.insert(
                            win.id.clone(),
                            (
                                win.rule_id.clone(),
                                win.line_id.clone(),
                                Some(win.symbol_id.clone()),
                                win.positions.clone(),
                                win.ways,
                                grids.len(),
                            ),
                        );
                    }
                }
                Payload::FeatureEntered => {
                    entry_seqs.push(event.sequence);
                    locked_actions.clear();
                    state.push((grids.len(), &event.mode_path, &event.payload));
                }
                Payload::FeatureExited => {
                    entry_seqs.pop();
                    locked_actions.clear();
                    state.push((grids.len(), &event.mode_path, &event.payload));
                }
                Payload::VariableSet { .. } | Payload::RoundCompleted { .. } => {
                    state.push((grids.len(), &event.mode_path, &event.payload));
                }
                Payload::AwardApplied { id, requested } => {
                    let (rule, line, symbol, cells, ways, grid_idx) =
                        if let Some(award) = awards.remove(id) {
                            award
                        } else if let Some(entry_seq) = entry_seqs.last().copied() {
                            if let Some((rule, symbol, cells)) = parse_composed_feature_award(
                                id,
                                entry_seq,
                                &locked_actions,
                                current_grid,
                            ) {
                                (rule, None, symbol, cells, None, grids.len())
                            } else {
                                return Err(Error::InvalidTrace);
                            }
                        } else {
                            return Err(Error::InvalidTrace);
                        };
                    pattern.push((
                        grid_idx,
                        rule,
                        line,
                        symbol,
                        cells,
                        ways,
                        *requested,
                        event.delta,
                    ));
                }
                _ => {}
            }
        }
        if grids.is_empty() {
            return Err(Error::InvalidTrace);
        }
        let positions: Vec<_> = pattern
            .iter()
            .map(|(grid_idx, rule, line, symbol, cells, ways, _, _)| {
                (grid_idx, rule, line, symbol, cells, ways)
            })
            .collect();
        Ok(Outcome {
            ordinal: index,
            seed: self.settings.seed(index),
            payout,
            raw_award: round.maximum_return().map(|evidence| evidence.raw_award),
            trace_hash: digest_hex(b"emotiona-lines-trace-v1\0", round)?,
            grid_hash: digest_hex(b"emotiona-composed-grids-v8\0", &grids)?,
            pattern_hash: digest_hex(b"emotiona-composed-pattern-v8\0", &positions)?,
            experience_hash: digest_hex(
                b"emotiona-composed-experience-v8\0",
                &(grids, &pattern, transforms, state),
            )?,
        })
    }
}

pub(super) fn parse_composed_feature_award(
    id: &str,
    entry_seq: usize,
    locked_actions: &BTreeMap<[usize; 2], String>,
    current_grid: Option<&[Vec<Option<String>>]>,
) -> Option<(String, Option<String>, Vec<[usize; 2]>)> {
    let rest = id.strip_prefix("feat-")?;
    let rest = rest.strip_prefix(&entry_seq.to_string())?;
    if rest == "-full-grid" {
        return Some(("full-grid-bonus".to_owned(), None, Vec::new()));
    }
    let coords = rest.strip_prefix("-lock-")?;
    let (col_str, row_str) = coords.split_once('-')?;
    let col: usize = col_str.parse().ok()?;
    let row: usize = row_str.parse().ok()?;
    let action = locked_actions.get(&[col, row])?;
    let symbol = current_grid
        .and_then(|grid| grid.get(col))
        .and_then(|column| column.get(row))
        .and_then(|cell| cell.clone());
    Some((action.clone(), symbol, vec![[col, row]]))
}

pub(super) fn revealed_columns(round: &GeneratedRound) -> Option<&[Vec<Option<String>>]> {
    round
        .events()
        .iter()
        .find_map(|event| match &event.payload {
            Payload::GridRevealed { columns, .. } | Payload::CellsRevealed { columns, .. } => {
                Some(columns.as_slice())
            }
            _ => None,
        })
}

pub(super) fn revealed_grid(round: &GeneratedRound) -> Option<[[String; 3]; 5]> {
    round
        .events()
        .iter()
        .find_map(|event| match &event.payload {
            Payload::GridRevealed { columns, .. } | Payload::CellsRevealed { columns, .. } => {
                if columns.len() != 5 || columns.iter().any(|c| c.len() != 3) {
                    return None;
                }
                let mut out: [[String; 3]; 5] = Default::default();
                for (reel, col) in columns.iter().enumerate() {
                    for (row, cell) in col.iter().enumerate() {
                        out[reel][row] = cell.clone()?;
                    }
                }
                Some(out)
            }
            _ => None,
        })
}

fn read_checkpoint(bytes: &[u8]) -> Result<Checkpoint, Error> {
    if bytes.len() > MAX_CHECKPOINT_BYTES {
        return Err(Error::InvalidCheckpoint);
    }
    serde_json::from_slice(bytes).map_err(Error::Encoding)
}

/// Whether a checkpoint lists a seed as kept, without preparing its run.
pub fn checkpoint_lists(bytes: &[u8], ordinal: u32) -> Result<bool, Error> {
    Ok(read_checkpoint(bytes)?.retained_ordinals.contains(&ordinal))
}

fn joined_ranges(left: &[Range<u32>], right: &[Range<u32>]) -> Result<Vec<Range<u32>>, Error> {
    let mut ranges = [left, right].concat();
    ranges.sort_unstable_by_key(|range| range.start);
    let mut joined: Vec<Range<u32>> = Vec::with_capacity(ranges.len());
    for range in ranges {
        if let Some(previous) = joined.last_mut() {
            if range.start < previous.end {
                return Err(Error::OverlappingRange);
            }
            if range.start == previous.end {
                previous.end = range.end;
                continue;
            }
        }
        joined.push(range);
    }
    Ok(joined)
}

impl Generation<'_> {
    pub(super) fn check_discovery(&self, discovery: &Discovery) -> Result<(), Error> {
        self.check_run(&discovery.run_hash)
    }

    /// Deterministic decisions for the last `limit` scanned ordinals, used by
    /// both slim progress and terminal result responses.
    pub fn recent_seed_decisions(
        &self,
        discovery: &Discovery,
        limit: usize,
    ) -> Result<Vec<SeedDecision>, Error> {
        self.check_discovery(discovery)?;
        if limit == 0 || discovery.ranges.is_empty() {
            return Ok(Vec::new());
        }
        let mut ordinals = Vec::with_capacity(limit);
        let mut remaining = limit;
        for range in discovery.ranges.iter().rev() {
            if remaining == 0 {
                break;
            }
            let count = (range.end - range.start) as usize;
            let take = count.min(remaining);
            let start = range.end - take as u32;
            ordinals.extend(start..range.end);
            remaining -= take;
        }
        ordinals.sort_unstable();
        let caps = self.retention_caps();
        let mut decisions = Vec::with_capacity(ordinals.len());
        for ordinal in ordinals {
            if let Some(outcome) = discovery.outcome_by_ordinal(ordinal) {
                decisions.push(SeedDecision {
                    ordinal,
                    payout: Some(outcome.payout),
                    kept: true,
                    reason: SeedDecisionReason::Kept,
                });
                continue;
            }
            let round = match self.play(ordinal, None) {
                Ok(round) => round,
                Err(Error::Replay(error)) if error.is_unclassified_attempt(self.snapshot) => {
                    decisions.push(SeedDecision {
                        ordinal,
                        payout: None,
                        kept: false,
                        reason: SeedDecisionReason::Unclassified,
                    });
                    continue;
                }
                Err(error) => return Err(error),
            };
            let payout = round.allocation_payout();
            let has_quota = payout.is_some_and(|key| {
                caps.as_ref()
                    .map_or_else(|| self.weights.contains(key), |map| map.contains_key(&key))
            });
            let reason = if has_quota {
                SeedDecisionReason::Saturated
            } else {
                SeedDecisionReason::Unweighted
            };
            decisions.push(SeedDecision {
                ordinal,
                payout,
                kept: false,
                reason,
            });
        }
        Ok(decisions)
    }
}
