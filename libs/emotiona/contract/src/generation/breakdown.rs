use super::{Discovery, Error, Generation, Outcome, discovery::parse_composed_feature_award};
use crate::composed::CONVERSION_PROGRESS;
use crate::{
    Amount,
    feasibility::Share,
    lines::{MatchDisposition, trace_grid},
    round::{Event, GeneratedRound, Payload, RoundError, Scope, Variable},
    win_rules::Candidate,
};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

const MAX_LEDGER_BYTES: usize = 8 * 1024 * 1024;
const MAX_EVENTS: usize = 500_000;
const MAX_OVERSIZED_LEDGERS: usize = 4;
const EXAMPLES_PER_ROW: usize = 3;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Breakdown {
    pub coverage: Share,
    pub missing: Share,
    pub unexamined: Share,
    pub credited_rtp: Share,
    pub unexamined_rtp: Share,
    pub seeds: usize,
    pub grids: usize,
    pub patterns: usize,
    pub experiences: Vec<Experience>,
    pub awards: Vec<(Award, Contribution)>,
    pub tags: Vec<(&'static str, Contribution)>,
    pub features: Vec<(Vec<String>, Feature)>,
}

#[derive(Clone, Copy, Serialize)]
pub struct EventRef {
    pub ordinal: u32,
    pub sequence: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Experience {
    pub fingerprint: String,
    pub chance: Share,
    pub events: Vec<ExperienceSeed>,
}

#[derive(Serialize)]
pub struct ExperienceSeed {
    pub ordinal: u32,
    pub sequence: Option<usize>,
}

#[derive(PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Award {
    pub mode: Vec<String>,
    pub rule: Option<String>,
    pub line: Option<String>,
    pub symbol: Option<String>,
}

#[derive(Serialize)]
pub struct Contribution {
    pub rtp: Share,
    pub events: Vec<EventRef>,
}

impl Default for Contribution {
    fn default() -> Self {
        Self {
            rtp: Share::zero(),
            events: Vec::new(),
        }
    }
}

impl Contribution {
    fn credit(&mut self, weight: &Share, amount: Amount, wager: Amount, event: EventRef) {
        self.rtp = &self.rtp + &(weight * &Share::wager_ratio(amount, wager));
        example(&mut self.events, event);
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Feature {
    pub entry_probability: Share,
    pub visits_per_round: Share,
    pub retriggers_per_round: Share,
    pub resets_per_round: Share,
    pub rtp: Share,
    pub entries: Vec<EventRef>,
    pub retriggers: Vec<EventRef>,
    pub resets: Vec<EventRef>,
    /// Stage reach of a symbol conversion feature, apart from retriggers.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conversion: Option<Conversion>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Conversion {
    /// The chance a round unlocks at least stage one, two, three and four.
    pub stage_probability: [Share; crate::composed::CONVERSION_STAGES as usize],
    pub spins_granted_per_round: Share,
    pub crossings: Vec<EventRef>,
}

impl Default for Conversion {
    fn default() -> Self {
        Self {
            stage_probability: std::array::from_fn(|_| Share::zero()),
            spins_granted_per_round: Share::zero(),
            crossings: Vec::new(),
        }
    }
}

impl Default for Feature {
    fn default() -> Self {
        Self {
            entry_probability: Share::zero(),
            visits_per_round: Share::zero(),
            retriggers_per_round: Share::zero(),
            resets_per_round: Share::zero(),
            rtp: Share::zero(),
            entries: Vec::new(),
            retriggers: Vec::new(),
            resets: Vec::new(),
            conversion: None,
        }
    }
}

fn example(examples: &mut Vec<EventRef>, event: EventRef) {
    if examples.len() < EXAMPLES_PER_ROW {
        examples.push(event);
    }
}

struct Credit<'a> {
    event: &'a Event,
    award: Award,
    requested: Amount,
    positions: Vec<[usize; 2]>,
    grid_sequence: usize,
    substitutes: Vec<[usize; 2]>,
    /// Which part of a symbol drop return this credit is.
    drop_part: Option<&'static str>,
    later_board: bool,
}

struct InspectionBudget {
    events: usize,
    ledger_bytes: usize,
    oversized_ledgers: usize,
}

impl InspectionBudget {
    fn replay(
        &mut self,
        generation: &Generation<'_>,
        outcome: &Outcome,
    ) -> Result<Option<GeneratedRound>, Error> {
        if self.events == 0 || self.oversized_ledgers == 0 {
            return Ok(None);
        }
        match generation.replay_bounded(outcome, self.ledger_bytes) {
            Ok(round) if round.events().len() <= self.events => {
                self.events -= round.events().len();
                Ok(Some(round))
            }
            Ok(_) => {
                self.events = 0;
                Ok(None)
            }
            Err(Error::Replay(RoundError::LedgerLimit)) => {
                // A failed replay returns no event count. Charge the maximum
                // possible ledger length and separately bound these large attempts.
                self.events = self
                    .events
                    .saturating_sub(generation.snapshot.default_step_limit() as usize + 2);
                self.oversized_ledgers -= 1;
                Ok(None)
            }
            Err(error) => Err(error),
        }
    }
}

impl Generation<'_> {
    pub fn breakdown(
        &self,
        discovery: &Discovery,
        payout: Option<Amount>,
    ) -> Result<Breakdown, Error> {
        self.breakdown_with_budget(
            discovery,
            payout,
            InspectionBudget {
                events: MAX_EVENTS,
                ledger_bytes: MAX_LEDGER_BYTES,
                oversized_ledgers: MAX_OVERSIZED_LEDGERS,
            },
        )
    }

    fn breakdown_with_budget(
        &self,
        discovery: &Discovery,
        payout: Option<Amount>,
        mut budget: InspectionBudget,
    ) -> Result<Breakdown, Error> {
        let pool = self.build_pool(discovery)?;
        let mut awards = BTreeMap::<_, Contribution>::new();
        let mut tags = BTreeMap::<_, Contribution>::new();
        let mut features = BTreeMap::<_, Feature>::new();
        let mut grids = BTreeSet::new();
        let mut patterns = BTreeSet::new();
        let mut experiences = BTreeMap::new();
        let mut coverage = Share::zero();
        let mut missing = Share::zero();
        let mut unexamined = Share::zero();
        let mut credited_rtp = Share::zero();
        let mut unexamined_rtp = Share::zero();
        let mut seeds = 0;
        let wager = self.snapshot.wager();
        let mut matched = payout.is_none();
        for bucket in pool
            .buckets()
            .iter()
            .filter(|bucket| payout.is_none_or(|payout| bucket.payout == payout))
        {
            matched = true;
            if bucket.outcomes.is_empty() {
                missing = &missing + &bucket.probability;
            }
            for (outcome, weight) in bucket.outcome_weights() {
                seeds += 1;
                grids.insert(&outcome.grid_hash);
                patterns.insert(&outcome.pattern_hash);
                coverage = &coverage + &weight;
                let rtp = &weight * &Share::wager_ratio(outcome.payout, wager);
                credited_rtp = &credited_rtp + &rtp;
                let experience = experiences
                    .entry(&outcome.experience_hash)
                    .or_insert_with(|| Experience {
                        fingerprint: outcome.experience_hash.clone(),
                        chance: Share::zero(),
                        events: Vec::new(),
                    });
                experience.chance = &experience.chance + &weight;
                let sequence = if let Some(round) = budget.replay(self, outcome)? {
                    Some(record_round(
                        self,
                        &round,
                        outcome.ordinal,
                        &weight,
                        &mut awards,
                        &mut tags,
                        &mut features,
                    )?)
                } else {
                    unexamined = &unexamined + &weight;
                    unexamined_rtp = &unexamined_rtp + &rtp;
                    None
                };
                experience.events.push(ExperienceSeed {
                    ordinal: outcome.ordinal,
                    sequence,
                });
            }
        }
        if !matched {
            return Err(Error::InvalidRange);
        }
        if awards
            .values()
            .fold(unexamined_rtp.clone(), |sum, item| &sum + &item.rtp)
            != credited_rtp
            || (payout.is_none()
                && (&credited_rtp != pool.assigned_rtp() || &missing != pool.missing_probability()))
        {
            return Err(Error::InvalidTrace);
        }
        let mut experiences: Vec<_> = experiences.into_values().collect();
        experiences.sort_by(|a, b| {
            b.events
                .len()
                .cmp(&a.events.len())
                .then_with(|| b.chance.cmp(&a.chance))
                .then_with(|| a.fingerprint.cmp(&b.fingerprint))
        });
        Ok(Breakdown {
            coverage,
            missing,
            unexamined,
            credited_rtp,
            unexamined_rtp,
            seeds,
            grids: grids.len(),
            patterns: patterns.len(),
            experiences,
            awards: awards.into_iter().collect(),
            tags: tags.into_iter().collect(),
            features: features.into_iter().collect(),
        })
    }
}

fn record_round(
    generation: &Generation<'_>,
    round: &GeneratedRound,
    ordinal: u32,
    weight: &Share,
    awards: &mut BTreeMap<Award, Contribution>,
    tags: &mut BTreeMap<&'static str, Contribution>,
    features: &mut BTreeMap<Vec<String>, Feature>,
) -> Result<usize, Error> {
    let mut entries = BTreeSet::new();
    let mut reached_stages = BTreeSet::new();
    let mut credits = Vec::new();
    let mut classic = BTreeMap::new();
    let mut candidates: BTreeMap<&str, &Candidate> = BTreeMap::new();
    let mut collection = None;
    let mut entry_seqs: Vec<usize> = Vec::new();
    let mut counter_modes: Vec<Option<&str>> = Vec::new();
    let mut locked_actions = BTreeMap::<[usize; 2], String>::new();
    let mut grid: Vec<Vec<Option<String>>> = Vec::new();
    let mut grid_sequence = 0;
    let mut shifted_grid = None;
    // Boards after the first fall of a game with symbol drops.
    let mut later_board = false;
    let symbol_drops = generation
        .snapshot
        .composed()
        .is_some_and(|game| game.symbol_drops().is_some());
    let mut first_grid = None;
    let wager = generation.snapshot.wager();
    let is_classic =
        generation.snapshot.win_rules().is_none() && generation.snapshot.composed().is_none();
    for event in round.events() {
        let reference = EventRef {
            ordinal,
            sequence: event.sequence,
        };
        match &event.payload {
            Payload::GridRevealed { columns, .. } | Payload::CellsRevealed { columns, .. } => {
                first_grid.get_or_insert(event.sequence);
                grid_sequence = event.sequence;
                grid = columns.clone();
                if is_classic {
                    let columns: [[&str; 3]; 5] = std::array::from_fn(|reel| {
                        std::array::from_fn(|row| {
                            grid.get(reel)
                                .and_then(|col| col.get(row))
                                .and_then(|cell| cell.as_deref())
                                .unwrap_or("")
                        })
                    });
                    classic = trace_grid(&generation.snapshot.snapshot().definition, &columns)
                        .into_iter()
                        .filter_map(|trace| {
                            trace
                                .matches
                                .into_iter()
                                .find(|item| item.disposition == MatchDisposition::Accepted)
                                .map(|item| (trace.line_id, item))
                        })
                        .collect();
                }
                candidates.clear();
                collection = None;
                later_board = false;
            }
            Payload::GridTransformed(change) => {
                later_board |= change.operation == "symbol-fall";
                if change.operation == "reel-shift" {
                    shifted_grid = Some(event.sequence);
                }
                if change.operation == "carry-lock" {
                    first_grid.get_or_insert(event.sequence);
                }
                grid_sequence = event.sequence;
                grid = change.after.clone();
                for &(pos, _) in &change.locked_values {
                    locked_actions
                        .entry(pos)
                        .or_insert_with(|| change.action.clone());
                }
                candidates.clear();
                collection = (change.collected.0 > 0)
                    .then(|| (format!("grid-{}.collection", event.sequence), change));
            }
            Payload::WinRulesEvaluated { candidates: wins } => {
                candidates = wins
                    .iter()
                    .filter(|win| win.accepted())
                    .map(|win| (win.id.as_str(), win))
                    .collect();
            }
            Payload::FeatureEntered => {
                entry_seqs.push(event.sequence);
                counter_modes.push(None);
                locked_actions.clear();
                let feature = features.entry(event.mode_path.clone()).or_default();
                feature.visits_per_round = &feature.visits_per_round + weight;
                if entries.insert(&event.mode_path) {
                    feature.entry_probability = &feature.entry_probability + weight;
                }
                example(&mut feature.entries, reference);
            }
            Payload::FeatureExited => {
                entry_seqs.pop();
                counter_modes.pop();
                locked_actions.clear();
            }
            Payload::VariableSet {
                scope: Scope::Feature,
                id,
                value: Variable::Text(mode),
                ..
            } if id == "counter-mode" => {
                if let Some(current) = counter_modes.last_mut() {
                    *current = Some(*mode);
                }
                if *mode == "symbol-conversion" {
                    features
                        .get_mut(&event.mode_path)
                        .ok_or(Error::InvalidTrace)?
                        .conversion
                        .get_or_insert_default();
                }
            }
            Payload::VariableSet {
                scope: Scope::Feature,
                id,
                previous: Some(Variable::Counter(previous)),
                value: Variable::Counter(next),
            } if id == CONVERSION_PROGRESS => {
                let conversion = features
                    .get_mut(&event.mode_path)
                    .and_then(|feature| feature.conversion.as_mut())
                    .ok_or(Error::InvalidTrace)?;
                let stage = |progress: u32| progress / crate::composed::CONVERSION_STAGE_MARKERS;
                for unlocked in stage(*previous)..stage(*next) {
                    if reached_stages.insert((&event.mode_path, unlocked)) {
                        let reach = conversion
                            .stage_probability
                            .get_mut(unlocked as usize)
                            .ok_or(Error::InvalidTrace)?;
                        *reach = &*reach + weight;
                    }
                    for _ in 0..crate::composed::CONVERSION_STAGE_SPINS {
                        conversion.spins_granted_per_round =
                            &conversion.spins_granted_per_round + weight;
                    }
                }
                if stage(*next) > stage(*previous) {
                    example(&mut conversion.crossings, reference);
                }
            }
            Payload::VariableSet {
                scope: Scope::Feature,
                id,
                previous: Some(Variable::Counter(previous)),
                value: Variable::Counter(next),
            } if id == crate::free_spins::REMAINING && next > previous => {
                if generation.snapshot.free_spins().is_some()
                    || (generation.snapshot.composed().is_some()
                        && counter_modes.last().copied().flatten() == Some("additive"))
                {
                    let feature = features
                        .get_mut(&event.mode_path)
                        .ok_or(Error::InvalidTrace)?;
                    feature.retriggers_per_round = &feature.retriggers_per_round + weight;
                    example(&mut feature.retriggers, reference);
                } else if generation.snapshot.composed().is_some()
                    && counter_modes.last().copied().flatten() == Some("reset")
                {
                    let feature = features
                        .get_mut(&event.mode_path)
                        .ok_or(Error::InvalidTrace)?;
                    feature.resets_per_round = &feature.resets_per_round + weight;
                    example(&mut feature.resets, reference);
                }
            }
            Payload::AwardApplied { id, requested } => {
                let drop_part = symbol_drops.then(|| {
                    // A difference requests less than the run's full award, and
                    // a capped credit does not change what was requested.
                    match candidates.get(id.as_str()) {
                        Some(win) if *requested < win.amount => "Longer-run difference",
                        Some(_) => "First line pay",
                        None => "Symbol collection",
                    }
                });
                let (rule, line, symbol, positions) = if let Some(win) = candidates.get(id.as_str())
                {
                    (
                        Some(win.rule_id.clone()),
                        win.line_id.clone(),
                        Some(win.symbol_id.clone()),
                        win.positions.clone(),
                    )
                } else if let Some(win) = classic.get(id.as_str()) {
                    (
                        None,
                        Some(id.clone()),
                        Some(win.symbol_id.to_owned()),
                        win.positions.clone(),
                    )
                } else if let Some((_, change)) = collection.as_ref().filter(|(key, _)| key == id) {
                    (
                        Some(change.action.clone()),
                        None,
                        None,
                        change.positions.clone(),
                    )
                } else if let Some(entry_seq) = entry_seqs.last().copied()
                    && let Some((rule, symbol, positions)) = parse_composed_feature_award(
                        id,
                        entry_seq,
                        &locked_actions,
                        Some(grid.as_slice()),
                    )
                {
                    (Some(rule), None, symbol, positions)
                } else {
                    return Err(Error::InvalidTrace);
                };
                let substitutes = positions
                    .iter()
                    .copied()
                    .filter(|&[column, row]| {
                        symbol.as_deref().is_some_and(|symbol| {
                            grid.get(column)
                                .and_then(|col| col.get(row))
                                .and_then(|cell| cell.as_deref())
                                .is_some_and(|cell| cell != symbol)
                        })
                    })
                    .collect();
                credits.push(Credit {
                    event,
                    award: Award {
                        mode: event.mode_path.clone(),
                        rule,
                        line,
                        symbol,
                    },
                    requested: *requested,
                    positions,
                    grid_sequence,
                    substitutes,
                    drop_part,
                    later_board,
                });
                if let Some(feature) = features.get_mut(&event.mode_path) {
                    feature.rtp =
                        &feature.rtp + &(weight * &Share::wager_ratio(event.delta, wager));
                }
            }
            _ => {}
        }
    }
    let mut uses = BTreeMap::<_, usize>::new();
    for credit in credits.iter().filter(|credit| credit.event.delta.0 > 0) {
        for &cell in &credit.positions {
            *uses.entry((credit.grid_sequence, cell)).or_default() += 1;
        }
    }
    for credit in credits {
        let Credit {
            event,
            award,
            requested,
            grid_sequence,
            substitutes,
            drop_part,
            later_board,
            ..
        } = credit;
        let reference = EventRef {
            ordinal,
            sequence: event.sequence,
        };
        let delta = event.delta;
        awards
            .entry(award)
            .or_default()
            .credit(weight, delta, wager, reference);
        let shared_wild = substitutes.iter().any(|&cell| {
            uses.get(&(grid_sequence, cell))
                .is_some_and(|&count| count > 1)
        });
        for (applies, tag) in [
            (!substitutes.is_empty(), "Wild substitution"),
            (delta.0 > 0 && shared_wild, "Shared wild"),
            (delta < requested, "Truncated award"),
            (
                generation
                    .snapshot
                    .composed()
                    .is_some_and(|game| game.reel_shift().is_some())
                    && shifted_grid != Some(grid_sequence),
                "Original reel grid",
            ),
            (shifted_grid == Some(grid_sequence), "Shifted reel grid"),
            (symbol_drops && !later_board, "Opening board"),
            (symbol_drops && later_board, "Later boards"),
        ]
        .into_iter()
        .chain(drop_part.map(|part| (true, part)))
        {
            if applies {
                tags.entry(tag)
                    .or_default()
                    .credit(weight, delta, wager, reference);
            }
        }
    }
    first_grid.ok_or(Error::InvalidTrace)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        feasibility::{DiversityMinima, ExactTarget, PlanInput},
        generation::Settings,
        resolution::resolve_lines,
    };

    fn share(numerator: u64, denominator: u64) -> Share {
        Share::new(numerator, denominator).unwrap()
    }

    #[test]
    fn pinned_awards_and_unexamined_rtp_conserve_their_weight() {
        let snapshot =
            resolve_lines(include_str!("../../tests/fixtures/seeded-lines-v1.json")).unwrap();
        let payout = Amount(5_000_000);
        let run = Generation::prepare(
            &snapshot,
            &PlanInput {
                cap: Amount(7_000_000),
                hit_rate: None,
                rtp: None,
                exacts: vec![ExactTarget {
                    payout,
                    probability: share(1, 1),
                    minima: DiversityMinima::default(),
                }],
                ranges: vec![],
            },
            Settings {
                seed_prefix: [0; 24],
                seed_budget: 128,
                evidence_seeds: 0,
                enumeration_limit: 72,
                max_retained: 128,
                retention_policy: Default::default(),
            },
        )
        .unwrap();
        let mut discovered = run.start();
        run.scan(&mut discovered, 0..128).unwrap();
        let first = discovered.outcomes().next().unwrap();
        let second = discovered
            .outcomes()
            .find(|other| other.pattern_hash != first.pattern_hash)
            .unwrap();
        let mut selected = run.start();
        for outcome in [first, second] {
            run.scan(&mut selected, outcome.ordinal..outcome.ordinal + 1)
                .unwrap();
        }
        let first_ledger_length = run.replay(first).unwrap().events().len();
        let run = run.with_pattern_pins(BTreeMap::from([(
            payout,
            BTreeMap::from([(first.pattern_hash.clone(), 7_500)]),
        )]));

        // The two 5× awards pay on different lines. The pinned seed carries
        // 75% of the payout's probability and the other seed carries 25%.
        let full = run.breakdown(&selected, None).unwrap();
        let mut credits: Vec<_> = full.awards.into_iter().map(|(_, row)| row.rtp).collect();
        credits.sort();
        assert_eq!(credits, [share(5, 4), share(15, 4)]);

        let partial = run
            .breakdown_with_budget(
                &selected,
                None,
                InspectionBudget {
                    events: first_ledger_length,
                    ledger_bytes: MAX_LEDGER_BYTES,
                    oversized_ledgers: MAX_OVERSIZED_LEDGERS,
                },
            )
            .unwrap();
        assert_eq!(partial.coverage, share(1, 1));
        assert_eq!(partial.missing, share(0, 1));
        assert_eq!(partial.credited_rtp, share(5, 1));
        assert_eq!(partial.unexamined, share(1, 4));
        assert_eq!(partial.unexamined_rtp, share(5, 4));
        assert_eq!(partial.awards.len(), 1);
        assert_eq!(partial.awards[0].1.rtp, share(15, 4));
        let unavailable = partial
            .experiences
            .iter()
            .flat_map(|experience| &experience.events)
            .find(|seed| seed.ordinal == second.ordinal)
            .unwrap();
        assert_eq!(unavailable.sequence, None);

        let mut budget = InspectionBudget {
            events: MAX_EVENTS,
            ledger_bytes: 1,
            oversized_ledgers: 1,
        };
        assert!(budget.replay(&run, first).unwrap().is_none());
        assert_eq!(
            budget.events,
            MAX_EVENTS - crate::round::MAX_STEPS as usize - 2
        );
        // Even a replay that fits the ledger limit cannot start once the
        // budget for failed attempts is exhausted.
        budget.ledger_bytes = MAX_LEDGER_BYTES;
        assert!(budget.replay(&run, second).unwrap().is_none());
    }

    #[test]
    fn v8_discovery_and_breakdown_classify_cascading_free_spins_collect_ways_and_hold_spin() {
        use serde_json::json;

        // 1. Cascading Free Spins (with collapsed Ways, immediate collect, overridden feature paytable, and retriggers)
        let fs_draft = json!({
            "version": 1,
            "evaluatorVersion": 8,
            "streamVersion": 1,
            "id": "v8-fs-breakdown",
            "modeId": "base",
            "dimensions": { "reels": 5, "rows": 3 },
            "modes": [
                {
                    "id": "base",
                    "symbols": ["A", "B", "C", "S"],
                    "independentWeights": [["A", 30], ["B", 30], ["C", 15], ["S", 25]],
                    "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
                    "awards": [
                        { "symbolId": "A", "count": 3, "amount": ["1"], "quantize": "exact" },
                        { "symbolId": "B", "count": 3, "amount": ["1"], "quantize": "exact" }
                    ],
                    "winRules": {
                        "between": "sum",
                        "stack": "highest",
                        "wilds": [],
                        "multipliers": [],
                        "rules": [{
                            "id": "ways",
                            "kind": "ways",
                            "direction": "left-to-right",
                            "minimum": 3,
                            "priority": 10,
                            "exclusive": false,
                            "overlap": true,
                            "within": "sum",
                            "symbols": ["A", "B"],
                            "awards": [{ "count": 3, "amount": "1000000" }]
                        }]
                    },
                    "gridEffects": {
                        "repeat": "cascade",
                        "limit": 2,
                        "refill": [["A", 50], ["B", 50]],
                        "actions": [{
                            "id": "coin-collect",
                            "kind": "collect",
                            "select": { "kind": "symbol", "id": "C" },
                            "values": [["500000", 1]]
                        }]
                    }
                },
                {
                    "id": "free-spins",
                    "parent": "base",
                    "independentWeights": [["A", 40], ["B", 20], ["S", 40]],
                    "gridEffects": {
                        "repeat": "cascade",
                        "limit": 2,
                        "refill": [["A", 60], ["B", 40]],
                        "actions": []
                    }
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
                    "retriggerThreshold": 3,
                    "retriggerSpins": 1,
                    "multiplier": {
                        "initial": 2,
                        "increment": 1,
                        "stepOn": "cascade",
                        "resetPerSpin": true,
                        "multiplyCoins": false
                    }
                }
            }]
        });
        let fs_snapshot = resolve_lines(&fs_draft.to_string()).unwrap();
        let fs_settings = Settings {
            seed_prefix: [1; 24],
            seed_budget: 64,
            evidence_seeds: 32,
            enumeration_limit: 100,
            max_retained: 64,
            retention_policy: Default::default(),
        };
        // Find observed payouts across 32 seeds so plan is guaranteed feasible.
        let mut fs_payouts = BTreeSet::new();
        for i in 0..32 {
            let round = crate::round::play_resolved_round(
                &fs_snapshot,
                fs_settings.seed(i),
                fs_snapshot.default_rules(Some(Amount(200_000_000))),
            )
            .unwrap();
            if let Some(p) = round.allocation_payout() {
                fs_payouts.insert(p);
            }
        }
        let exact_count = fs_payouts.len() as u64;
        let fs_plan = PlanInput {
            cap: Amount(200_000_000),
            hit_rate: None,
            rtp: None,
            exacts: fs_payouts
                .iter()
                .map(|&payout| ExactTarget {
                    payout,
                    probability: share(1, exact_count),
                    minima: DiversityMinima::default(),
                })
                .collect(),
            ranges: vec![],
        };
        let fs_run = Generation::prepare(&fs_snapshot, &fs_plan, fs_settings).unwrap();
        let mut fs_disc = fs_run.start();
        fs_run.scan(&mut fs_disc, 0..64).unwrap();
        assert!(fs_disc.outcomes().len() > 0);
        let fs_breakdown = fs_run.breakdown(&fs_disc, None).unwrap();
        assert_eq!(fs_breakdown.unexamined, share(0, 1));
        assert!(
            fs_breakdown
                .awards
                .iter()
                .any(|(award, _)| award.rule.as_deref() == Some("coin-collect")),
            "expected immediate collect attribution in breakdown"
        );
        assert!(
            fs_breakdown
                .awards
                .iter()
                .any(|(award, _)| award.rule.as_deref() == Some("ways")),
            "expected collapsed Ways attribution in breakdown"
        );
        let fs_feature = fs_breakdown
            .features
            .iter()
            .find(|(path, _)| path == &["base", "free-spins"])
            .map(|(_, feature)| feature)
            .expect("expected free-spins feature stats");
        assert!(fs_feature.retriggers_per_round > share(0, 1));

        // 2. Hold & Spin (6x4 non-5x3 grid, carryTriggerHolds, fullGridBonus, deferred lock coins, Reset counter)
        let hs_draft = json!({
            "version": 1,
            "evaluatorVersion": 8,
            "streamVersion": 1,
            "id": "v8-hs-breakdown",
            "modeId": "base",
            "dimensions": { "reels": 4, "rows": 2 },
            "modes": [
                {
                    "id": "base",
                    "symbols": ["A", "COIN"],
                    "independentWeights": [["A", 2], ["COIN", 3]],
                    "lines": [{ "id": "top", "rows": [0, 0, 0, 0] }],
                    "awards": [
                        { "symbolId": "A", "count": 3, "amount": ["1"], "quantize": "exact" }
                    ],
                    "winRules": {
                        "between": "sum",
                        "stack": "highest",
                        "wilds": [],
                        "multipliers": [],
                        "rules": [{
                            "id": "paylines",
                            "kind": "line",
                            "direction": "left-to-right",
                            "minimum": 3,
                            "priority": 10,
                            "exclusive": false,
                            "overlap": true,
                            "within": "highest-per-path",
                            "symbols": ["A"],
                            "awards": []
                        }]
                    }
                },
                {
                    "id": "hold-spin",
                    "parent": "base",
                    "independentWeights": [["A", 3], ["COIN", 7]],
                    "gridEffects": {
                        "repeat": "none",
                        "limit": 0,
                        "actions": [{
                            "id": "lock-coins",
                            "kind": "lock",
                            "scope": "feature",
                            "select": { "kind": "symbol", "id": "COIN" },
                            "values": [["2000000", 1]]
                        }]
                    }
                }
            ],
            "features": [{
                "modeId": "hold-spin",
                "priority": 10,
                "trigger": {
                    "symbolId": "COIN",
                    "from": ["base"],
                    "entryThreshold": 3,
                    "timing": "initial"
                },
                "behavior": {
                    "kind": "reset",
                    "initialSpins": 3,
                    "carryTriggerHolds": true,
                    "fullGridBonus": "10000000",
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
        let hs_snapshot = resolve_lines(&hs_draft.to_string()).unwrap();
        let hs_settings = Settings {
            seed_prefix: [2; 24],
            seed_budget: 64,
            evidence_seeds: 32,
            enumeration_limit: 100,
            max_retained: 64,
            retention_policy: Default::default(),
        };
        let mut hs_payouts = BTreeSet::new();
        for i in 0..32 {
            let round = crate::round::play_resolved_round(
                &hs_snapshot,
                hs_settings.seed(i),
                hs_snapshot.default_rules(Some(Amount(200_000_000))),
            )
            .unwrap();
            if let Some(p) = round.allocation_payout() {
                hs_payouts.insert(p);
            }
        }
        let hs_count = hs_payouts.len() as u64;
        let hs_plan = PlanInput {
            cap: Amount(200_000_000),
            hit_rate: None,
            rtp: None,
            exacts: hs_payouts
                .iter()
                .map(|&payout| ExactTarget {
                    payout,
                    probability: share(1, hs_count),
                    minima: DiversityMinima::default(),
                })
                .collect(),
            ranges: vec![],
        };
        let hs_run = Generation::prepare(&hs_snapshot, &hs_plan, hs_settings).unwrap();
        let mut hs_disc = hs_run.start();
        hs_run.scan(&mut hs_disc, 0..64).unwrap();
        let hs_breakdown = hs_run.breakdown(&hs_disc, None).unwrap();
        assert_eq!(hs_breakdown.unexamined, share(0, 1));
        assert!(
            hs_breakdown
                .awards
                .iter()
                .any(|(award, _)| award.rule.as_deref() == Some("full-grid-bonus")),
            "expected fullGridBonus attribution in Hold & Spin breakdown"
        );
        assert!(
            hs_breakdown
                .awards
                .iter()
                .any(|(award, _)| award.rule.as_deref() == Some("lock-coins")
                    || award.rule.as_deref() == Some("carry-lock")),
            "expected deferred lock coin attribution in Hold & Spin breakdown"
        );
        let hs_feature = hs_breakdown
            .features
            .iter()
            .find(|(path, _)| path == &["base", "hold-spin"])
            .map(|(_, feature)| feature)
            .expect("expected hold-spin feature stats");
        assert!(hs_feature.entry_probability > share(0, 1));
        assert_eq!(
            hs_feature.retriggers_per_round,
            share(0, 1),
            "Hold & Spin counter resets must NOT be counted as Free Spins retriggers"
        );
        assert!(hs_feature.retriggers.is_empty());
        assert!(
            hs_feature.resets_per_round > share(0, 1),
            "Hold & Spin counter resets should be tracked separately in resets_per_round"
        );
        assert!(!hs_feature.resets.is_empty());
        assert_eq!(fs_feature.resets_per_round, share(0, 1));
        assert!(fs_feature.resets.is_empty());
    }
}
