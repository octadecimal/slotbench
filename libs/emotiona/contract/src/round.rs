use crate::{
    Amount, Definition,
    composed::{GridDimensions, HeldCell, MAX_STEPS_V8, WagerMode},
    independent::{CELLS, CellDraws},
    lines::{
        CyclicLines, LINES_EVALUATOR_VERSION, LinesEvaluator, MatchDisposition, cyclic_window,
        trace_grid,
    },
    maximum_return::{FastRoundOutcome, PolicyKind, RoundAward, RoundMaximumReturn},
    resolution::{ResolvedSnapshot, valid_id},
    stream::{DrawStream, Seed, StreamError},
    win_rules::{
        Candidate, EVALUATOR_VERSION as WIN_RULES_VERSION, RuleRound, TOPOLOGY_EVALUATOR_VERSION,
    },
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    io,
    mem::discriminant,
    num::NonZeroU32,
};

pub const ROUND_VERSION: u32 = 1;
pub const STATEFUL_ROUND_VERSION: u32 = 2;
pub const MAX_STEPS: u32 = 4096;
pub const MAX_FEATURE_DEPTH: usize = 16;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RoundCounterState {
    pub entry: u32,
    pub visible: u32,
    pub exit: u32,
    pub converted: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Rules {
    pub step_limit: u32,
    pub cap: Option<Amount>,
}

impl Default for Rules {
    fn default() -> Self {
        Self {
            step_limit: MAX_STEPS,
            cap: None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RoundError {
    InvalidRules,
    InvalidState,
    UnsupportedEvaluatorVersion,
    Evaluation(&'static str),
    Stream(StreamError),
    StepLimit,
    GridRepeatLimit,
    LedgerLimit,
    Unfinished,
    FeatureDepth,
    NoActiveFeature,
    InactiveScope,
    VariableTypeMismatch,
    InvalidId,
    InvalidStop,
    ZeroAward,
    DuplicateAward,
    AwardOverflow,
}

impl RoundError {
    pub(crate) fn is_unclassified_attempt(self, snapshot: &ResolvedSnapshot) -> bool {
        self == Self::GridRepeatLimit
            || (self == Self::StepLimit
                && matches!(
                    snapshot.snapshot().evaluator_version,
                    crate::free_spins::EVALUATOR_VERSION
                        | crate::grid_effects::EVALUATOR_VERSION
                        | crate::composed::EVALUATOR_VERSION
                ))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Scope {
    Round,
    Feature,
    Spin,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "type", content = "value", rename_all = "kebab-case")]
pub enum Variable {
    Flag(bool),
    Counter(u32),
    Amount(Amount),
    Text(&'static str),
}

#[derive(Debug)]
pub enum Effect {
    BeginSpin,
    Draw {
        id: String,
        bound: NonZeroU32,
    },
    RevealLines {
        stops: [u32; 5],
    },
    RevealCells {
        tickets: [u32; CELLS],
    },
    RevealComposedGrid {
        stops: Vec<u32>,
        columns: Vec<Vec<Option<String>>>,
        held_cells: Vec<HeldCell>,
        locked_values: Vec<([usize; 2], Amount)>,
    },
    RevealComposedCells {
        columns: Vec<Vec<Option<String>>>,
        held_cells: Vec<HeldCell>,
        locked_values: Vec<([usize; 2], Amount)>,
    },
    EvaluateWinRules {
        candidates: Vec<Candidate>,
    },
    TransformGrid(Box<crate::grid_effects::Transformation>),
    GridRepeatLimit,
    SetVariable {
        scope: Scope,
        id: String,
        value: Variable,
    },
    EnterFeature {
        mode: String,
    },
    ExitFeature,
    Credit {
        id: String,
        amount: Amount,
    },
    Finish,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Completion {
    Finished,
    HardCap,
}

#[derive(Debug, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum Payload {
    RoundStarted {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        dimensions: Option<GridDimensions>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        wager_mode: Option<WagerMode>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        entry_counter: Option<u32>,
    },
    SpinStarted,
    Drawn {
        id: String,
        bound: u32,
        value: u32,
        rejected: u32,
    },
    GridRevealed {
        stops: Vec<u32>,
        columns: Vec<Vec<Option<String>>>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        held_cells: Vec<HeldCell>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        locked_values: Vec<([usize; 2], Amount)>,
    },
    CellsRevealed {
        columns: Vec<Vec<Option<String>>>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        held_cells: Vec<HeldCell>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        locked_values: Vec<([usize; 2], Amount)>,
    },
    WinRulesEvaluated {
        candidates: Vec<Candidate>,
    },
    GridTransformed(Box<crate::grid_effects::Transformation>),
    VariableSet {
        scope: Scope,
        id: String,
        previous: Option<Variable>,
        value: Variable,
    },
    FeatureEntered,
    FeatureExited,
    AwardApplied {
        id: String,
        requested: Amount,
    },
    RoundCompleted {
        reason: Completion,
    },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    pub sequence: usize,
    pub mode_path: Vec<String>,
    pub delta: Amount,
    pub running_total: RoundAward,
    pub payload: Payload,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneratedRound {
    version: u32,
    stream_version: u32,
    evaluator_version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    dimensions: Option<GridDimensions>,
    snapshot_id: String,
    seed: Seed,
    wager: Amount,
    rules: Rules,
    total: RoundAward,
    events: Vec<Event>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    round_counter: Option<RoundCounterState>,
    #[serde(skip_serializing_if = "Option::is_none")]
    maximum_return: Option<RoundMaximumReturn>,
}

impl GeneratedRound {
    pub fn version(&self) -> u32 {
        self.version
    }

    pub fn round_counter(&self) -> Option<RoundCounterState> {
        self.round_counter
    }

    pub fn snapshot_id(&self) -> &str {
        &self.snapshot_id
    }

    pub fn seed(&self) -> Seed {
        self.seed
    }

    pub fn rules(&self) -> Rules {
        self.rules
    }

    pub fn dimensions(&self) -> Option<GridDimensions> {
        self.dimensions
    }

    pub fn wager(&self) -> Amount {
        self.wager
    }
    pub fn events(&self) -> &[Event] {
        &self.events
    }

    pub fn total(&self) -> RoundAward {
        self.total
    }

    pub fn maximum_return(&self) -> Option<RoundMaximumReturn> {
        self.maximum_return
    }

    pub fn pool_eligible(&self) -> bool {
        self.maximum_return
            .is_none_or(|evidence| evidence.pool_eligible)
    }

    /// Complete credited total usable as an allocation key, if eligible and in range.
    pub fn allocation_payout(&self) -> Option<Amount> {
        self.pool_eligible()
            .then(|| self.total.as_amount())
            .flatten()
    }
}

/// The settlement ledger for a forced test, without a replay identity.
pub struct ForcedRound(pub(crate) GeneratedRound);

impl ForcedRound {
    pub fn events(&self) -> &[Event] {
        self.0.events()
    }

    pub fn maximum_return(&self) -> Option<RoundMaximumReturn> {
        self.0.maximum_return()
    }

    pub fn snapshot_id(&self) -> &str {
        self.0.snapshot_id()
    }

    pub fn round_counter(&self) -> Option<RoundCounterState> {
        self.0.round_counter()
    }
}

impl AsRef<[Event]> for ForcedRound {
    fn as_ref(&self) -> &[Event] {
        self.events()
    }
}

pub struct Context<'a> {
    state: &'a State<'a>,
}

impl Context<'_> {
    pub fn definition(&self) -> &Definition {
        self.state.active_definition()
    }

    pub fn events(&self) -> &[Event] {
        &self.state.events
    }

    pub fn running_total(&self) -> RoundAward {
        self.state.total
    }

    pub fn mode_path(&self) -> impl Iterator<Item = &str> {
        self.state.mode_path()
    }

    pub fn variable(&self, scope: Scope, id: &str) -> Option<Variable> {
        self.state.variables(scope)?.get(id).copied()
    }
}

/// A trusted implementation must derive each effect from the supplied context
/// and the executable rules for its version.
pub trait Evaluation {
    fn version(&self) -> u32;
    fn step(&self, context: &Context<'_>) -> Result<Option<Effect>, &'static str>;
    fn round_counter_state(&self) -> Option<RoundCounterState> {
        None
    }
}

/// True when `snapshot` has a ledger-free fast outcome path (everything except
/// `v7` Grid Effects, whose `fast_round_outcome` delegates to `play_resolved_round`).
#[allow(dead_code)]
pub(crate) fn supports_fast_outcome(snapshot: &ResolvedSnapshot) -> bool {
    matches!(
        snapshot.snapshot().evaluator_version,
        LINES_EVALUATOR_VERSION
            | crate::independent::EVALUATOR_VERSION
            | WIN_RULES_VERSION
            | crate::free_spins::EVALUATOR_VERSION
            | TOPOLOGY_EVALUATOR_VERSION
            | crate::composed::EVALUATOR_VERSION
    )
}

/// Evaluate a resolved snapshot's round outcome without materializing a full event ledger
/// for evaluators with dedicated fast paths (`v1`, `v2`, `v4`, `v5`, `v6`, `v8`).
pub(crate) fn fast_round_outcome(
    snapshot: &ResolvedSnapshot,
    seed: Seed,
    cap: Amount,
) -> Result<FastRoundOutcome, RoundError> {
    if cap.0 == 0 {
        return Err(RoundError::InvalidRules);
    }
    let version = snapshot.snapshot().evaluator_version;
    let def = &snapshot.snapshot().definition;
    let policy = snapshot.maximum_return_policy();
    let stop_at_cap = policy.is_none();
    let cap_u128 = u128::from(cap.0);
    match version {
        LINES_EVALUATOR_VERSION => {
            let lengths = def
                .strips
                .each_ref()
                .map(|strip| NonZeroU32::new(strip.len() as u32).expect("validated strip lengths"));
            let mut stream =
                DrawStream::new(snapshot.stream_version(), seed).map_err(RoundError::Stream)?;
            let mut stops = [0_u32; 5];
            for (stop, length) in stops.iter_mut().zip(lengths) {
                *stop = stream.draw(length).map_err(RoundError::Stream)?.value;
            }
            let raw = CyclicLines::new(def).raw_total_at(def, stops);
            Ok(FastRoundOutcome::from_single_spin(raw, cap, policy))
        }
        crate::independent::EVALUATOR_VERSION => {
            let cells =
                CellDraws::new(def).ok_or(RoundError::Evaluation("invalid independent weights"))?;
            let mut stream =
                DrawStream::new(snapshot.stream_version(), seed).map_err(RoundError::Stream)?;
            let mut tickets = [0_u32; CELLS];
            for ticket in &mut tickets {
                *ticket = stream.draw(cells.bound).map_err(RoundError::Stream)?.value;
            }
            let grid = cells
                .grid(tickets)
                .ok_or(RoundError::Evaluation("invalid independent cell tickets"))?;
            let mut raw = 0_u128;
            for trace in trace_grid(def, &grid) {
                for candidate in trace.matches {
                    if candidate.disposition == MatchDisposition::Accepted {
                        raw += u128::from(candidate.amount.0);
                        if stop_at_cap && raw >= cap_u128 {
                            return Ok(FastRoundOutcome::from_single_spin(cap_u128, cap, policy));
                        }
                    }
                }
            }
            Ok(FastRoundOutcome::from_single_spin(raw, cap, policy))
        }
        WIN_RULES_VERSION | TOPOLOGY_EVALUATOR_VERSION => {
            let rules = snapshot
                .win_rules()
                .ok_or(RoundError::UnsupportedEvaluatorVersion)?;
            let mut stream =
                DrawStream::new(snapshot.stream_version(), seed).map_err(RoundError::Stream)?;
            let grid = if let Some(cells) = CellDraws::new(def) {
                let mut tickets = [0_u32; CELLS];
                for ticket in &mut tickets {
                    *ticket = stream.draw(cells.bound).map_err(RoundError::Stream)?.value;
                }
                cells
                    .grid(tickets)
                    .ok_or(RoundError::Evaluation("invalid independent cell tickets"))?
            } else {
                let lengths = def.strips.each_ref().map(|strip| {
                    NonZeroU32::new(strip.len() as u32).expect("validated strip lengths")
                });
                let mut stops = [0_u32; 5];
                for (stop, length) in stops.iter_mut().zip(lengths) {
                    *stop = stream.draw(length).map_err(RoundError::Stream)?.value;
                }
                cyclic_window(def, stops)?
            };
            let mut raw = 0_u128;
            for candidate in rules.evaluate(def, &grid) {
                if candidate.accepted() {
                    raw += u128::from(candidate.amount.0);
                    if stop_at_cap && raw >= cap_u128 {
                        return Ok(FastRoundOutcome::from_single_spin(cap_u128, cap, policy));
                    }
                }
            }
            Ok(FastRoundOutcome::from_single_spin(raw, cap, policy))
        }
        crate::free_spins::EVALUATOR_VERSION => {
            crate::free_spins::fast_outcome(snapshot, seed, cap)
        }
        crate::composed::EVALUATOR_VERSION => crate::composed::fast_outcome(snapshot, seed, cap),
        crate::grid_effects::EVALUATOR_VERSION => {
            let round = play_resolved_round(
                snapshot,
                seed,
                Rules {
                    cap: Some(cap),
                    ..Rules::default()
                },
            )?;
            Ok(match round.maximum_return() {
                Some(mr) => FastRoundOutcome {
                    raw_award: mr.raw_award,
                    credited_award: mr.credited_award,
                    pool_eligible: mr.pool_eligible,
                },
                None => FastRoundOutcome {
                    raw_award: round.total(),
                    credited_award: round.total(),
                    pool_eligible: true,
                },
            })
        }
        _ => Err(RoundError::UnsupportedEvaluatorVersion),
    }
}

/// Play the resolved snapshot with the production evaluator registered for its version.
/// Rejects stateful `roundCounter` snapshots (`RoundError::InvalidState`); stateful callers
/// must use [`play_resolved_round_with_counter`] with an explicit entry counter.
pub fn play_resolved_round(
    resolved: &ResolvedSnapshot,
    seed: Seed,
    rules: Rules,
) -> Result<GeneratedRound, RoundError> {
    play_resolved_round_with_counter_bounded(resolved, seed, rules, None, None)
}

/// Play a resolved snapshot with an explicit round-counter entry state (required for
/// `roundCounter` snapshots; must be `None` for stateless snapshots).
pub fn play_resolved_round_with_counter(
    resolved: &ResolvedSnapshot,
    seed: Seed,
    rules: Rules,
    entry_counter: Option<u32>,
) -> Result<GeneratedRound, RoundError> {
    play_resolved_round_with_counter_bounded(resolved, seed, rules, entry_counter, None)
}

/// Limit the serialized events retained in memory. The caller still checks
/// the complete response size, which includes the round metadata.
/// Rejects stateful `roundCounter` snapshots (`RoundError::InvalidState`).
pub fn play_resolved_round_bounded(
    resolved: &ResolvedSnapshot,
    seed: Seed,
    rules: Rules,
    event_bytes: usize,
) -> Result<GeneratedRound, RoundError> {
    play_resolved_round_with_counter_bounded(resolved, seed, rules, None, Some(event_bytes))
}

pub fn play_resolved_round_with_counter_bounded(
    resolved: &ResolvedSnapshot,
    seed: Seed,
    rules: Rules,
    entry_counter: Option<u32>,
    event_bytes: Option<usize>,
) -> Result<GeneratedRound, RoundError> {
    if let Some(rc) = resolved.round_counter() {
        let Some(entry) = entry_counter else {
            return Err(RoundError::InvalidState);
        };
        if entry >= rc.threshold {
            return Err(RoundError::InvalidState);
        }
        let analysis = resolved
            .composed()
            .ok_or(RoundError::InvalidState)?
            .try_round_counter_analysis()
            .map_err(|_| RoundError::InvalidRules)?
            .ok_or(RoundError::InvalidState)?;
        analysis.validate_cap(rules.cap)?;
    } else if entry_counter.is_some() {
        return Err(RoundError::InvalidState);
    }
    play_resolved_round_with_event_budget_and_counter(
        resolved,
        seed,
        rules,
        entry_counter,
        event_bytes,
    )
}

pub(crate) fn play_resolved_round_with_event_budget(
    resolved: &ResolvedSnapshot,
    seed: Seed,
    rules: Rules,
    event_bytes: Option<usize>,
) -> Result<GeneratedRound, RoundError> {
    play_resolved_round_with_counter_bounded(resolved, seed, rules, None, event_bytes)
}

fn play_resolved_round_with_event_budget_and_counter(
    resolved: &ResolvedSnapshot,
    seed: Seed,
    rules: Rules,
    entry_counter: Option<u32>,
    event_bytes: Option<usize>,
) -> Result<GeneratedRound, RoundError> {
    let snapshot = resolved.snapshot();
    match snapshot.evaluator_version {
        LINES_EVALUATOR_VERSION | crate::independent::EVALUATOR_VERSION => {
            play_round_with_event_budget(
                resolved,
                seed,
                rules,
                &LinesEvaluator::new(&snapshot.definition),
                event_bytes,
            )
        }
        WIN_RULES_VERSION | TOPOLOGY_EVALUATOR_VERSION => play_round_with_event_budget(
            resolved,
            seed,
            rules,
            &RuleRound::new(
                &snapshot.definition,
                resolved
                    .win_rules()
                    .ok_or(RoundError::UnsupportedEvaluatorVersion)?,
            ),
            event_bytes,
        ),
        crate::free_spins::EVALUATOR_VERSION => {
            crate::free_spins::play(resolved, seed, rules, event_bytes)
        }
        crate::grid_effects::EVALUATOR_VERSION => {
            crate::grid_effects::play(resolved, seed, rules, event_bytes, None)
        }
        crate::composed::EVALUATOR_VERSION => {
            crate::composed::play_with_counter(resolved, seed, rules, entry_counter, event_bytes)
        }
        _ => Err(RoundError::UnsupportedEvaluatorVersion),
    }
}

pub fn play_round(
    resolved: &ResolvedSnapshot,
    seed: Seed,
    rules: Rules,
    evaluator: &(impl Evaluation + ?Sized),
) -> Result<GeneratedRound, RoundError> {
    play_round_with_event_budget(resolved, seed, rules, evaluator, None)
}

pub(crate) fn play_round_with_event_budget(
    resolved: &ResolvedSnapshot,
    seed: Seed,
    rules: Rules,
    evaluator: &(impl Evaluation + ?Sized),
    event_bytes: Option<usize>,
) -> Result<GeneratedRound, RoundError> {
    play_round_with_event_budget_and_counter(resolved, seed, rules, evaluator, None, event_bytes)
}

pub(crate) fn play_round_with_event_budget_and_counter(
    resolved: &ResolvedSnapshot,
    seed: Seed,
    rules: Rules,
    evaluator: &(impl Evaluation + ?Sized),
    entry_counter: Option<u32>,
    event_bytes: Option<usize>,
) -> Result<GeneratedRound, RoundError> {
    validate_rules_for(rules, resolved.default_step_limit())?;
    let version = evaluator.version();
    if version != resolved.snapshot().evaluator_version {
        return Err(RoundError::UnsupportedEvaluatorVersion);
    }
    play_identified_round(
        resolved,
        resolved.math_hash(),
        seed,
        rules,
        evaluator,
        version,
        entry_counter,
        event_bytes,
    )
}

pub(crate) fn play_mode_round(
    resolved: &ResolvedSnapshot,
    snapshot_id: &str,
    seed: Seed,
    rules: Rules,
    evaluator: &crate::modes::ModeEvaluator<'_>,
) -> Result<GeneratedRound, RoundError> {
    validate_rules(rules)?;
    // Mode evaluator v2 consumes the resolved Lines v1 input contract.
    if resolved.snapshot().evaluator_version != 1 {
        return Err(RoundError::UnsupportedEvaluatorVersion);
    }
    play_identified_round(
        resolved,
        snapshot_id,
        seed,
        rules,
        evaluator,
        evaluator.version(),
        None,
        None,
    )
}

fn validate_rules(rules: Rules) -> Result<(), RoundError> {
    validate_rules_for(rules, MAX_STEPS)
}

fn validate_rules_for(rules: Rules, max_steps: u32) -> Result<(), RoundError> {
    let cap_limit = max_steps.clamp(MAX_STEPS, MAX_STEPS_V8);
    if !(1..=cap_limit).contains(&rules.step_limit) || rules.cap == Some(Amount(0)) {
        return Err(RoundError::InvalidRules);
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn play_identified_round(
    resolved: &ResolvedSnapshot,
    snapshot_id: &str,
    seed: Seed,
    rules: Rules,
    evaluator: &(impl Evaluation + ?Sized),
    evaluator_version: u32,
    entry_counter: Option<u32>,
    event_bytes: Option<usize>,
) -> Result<GeneratedRound, RoundError> {
    let stream_version = resolved.stream_version();
    let policy = resolved.maximum_return_policy();
    let mut state = State {
        definition: &resolved.snapshot().definition,
        free_spins_definition: resolved.free_spins().map(|feature| &feature.definition),
        stream: DrawStream::new(stream_version, seed).map_err(RoundError::Stream)?,
        cap: match policy.map(|policy| policy.kind) {
            Some(PolicyKind::NaturalLimit | PolicyKind::PoolExclusion) => None,
            _ => rules.cap,
        },
        stop_at_cap: policy.is_none(),
        total: RoundAward::default(),
        raw_award: RoundAward::default(),
        awards: HashSet::new(),
        round: Variables::new(),
        spin: None,
        features: Vec::new(),
        events: Vec::new(),
        event_budget: event_bytes.map(EventBudget),
    };
    let dimensions = resolved.composed().map(|composed| composed.dimensions);
    let wager_mode = resolved.wager_mode().cloned();
    state.record(
        Amount(0),
        Payload::RoundStarted {
            dimensions,
            wager_mode,
            entry_counter,
        },
    )?;
    for _ in 0..rules.step_limit {
        let effect = evaluator
            .step(&Context { state: &state })
            .map_err(RoundError::Evaluation)?
            .ok_or(RoundError::Unfinished)?;
        if let Some(reason) = state.apply(effect)? {
            state.record(Amount(0), Payload::RoundCompleted { reason })?;
            let round_counter = evaluator.round_counter_state();
            let round_version = if round_counter.is_some() {
                STATEFUL_ROUND_VERSION
            } else {
                ROUND_VERSION
            };
            return Ok(GeneratedRound {
                version: round_version,
                stream_version,
                evaluator_version,
                dimensions,
                snapshot_id: snapshot_id.into(),
                seed,
                wager: resolved.wager(),
                rules,
                total: state.total,
                events: state.events,
                round_counter,
                maximum_return: policy.map(|policy| RoundMaximumReturn {
                    policy,
                    raw_award: state.raw_award,
                    credited_award: state.total,
                    pool_eligible: policy.kind != PolicyKind::PoolExclusion
                        || rules.cap.is_none_or(|cap| state.total <= cap.into()),
                }),
            });
        }
    }
    Err(RoundError::StepLimit)
}

type Variables = HashMap<String, Variable>;

struct EventBudget(usize);

impl io::Write for EventBudget {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0 = self
            .0
            .checked_sub(bytes.len())
            .ok_or_else(|| io::Error::other("round events exceed their byte budget"))?;
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

struct Feature {
    mode: String,
    variables: Variables,
}

struct State<'a> {
    definition: &'a Definition,
    free_spins_definition: Option<&'a Definition>,
    stream: DrawStream,
    cap: Option<Amount>,
    stop_at_cap: bool,
    total: RoundAward,
    raw_award: RoundAward,
    awards: HashSet<String>,
    round: Variables,
    spin: Option<Variables>,
    features: Vec<Feature>,
    events: Vec<Event>,
    event_budget: Option<EventBudget>,
}

impl State<'_> {
    fn active_definition(&self) -> &Definition {
        match (self.features.last(), self.free_spins_definition) {
            (Some(frame), Some(definition)) if frame.mode == definition.mode_id => definition,
            _ => self.definition,
        }
    }

    fn variables(&self, scope: Scope) -> Option<&Variables> {
        match scope {
            Scope::Round => Some(&self.round),
            Scope::Feature => self.features.last().map(|feature| &feature.variables),
            Scope::Spin => self.spin.as_ref(),
        }
    }

    fn variables_mut(&mut self, scope: Scope) -> Result<&mut Variables, RoundError> {
        match scope {
            Scope::Round => Some(&mut self.round),
            Scope::Feature => self
                .features
                .last_mut()
                .map(|feature| &mut feature.variables),
            Scope::Spin => self.spin.as_mut(),
        }
        .ok_or(RoundError::InactiveScope)
    }

    fn mode_path(&self) -> impl Iterator<Item = &str> {
        std::iter::once(self.definition.mode_id.as_str())
            .chain(self.features.iter().map(|feature| feature.mode.as_str()))
    }

    fn record(&mut self, delta: Amount, payload: Payload) -> Result<(), RoundError> {
        let event = Event {
            sequence: self.events.len(),
            mode_path: self.mode_path().map(str::to_owned).collect(),
            delta,
            running_total: self.total,
            payload,
        };
        if let Some(budget) = &mut self.event_budget {
            // Account for a separator per event. The envelope is checked by the caller.
            budget.0 = budget.0.checked_sub(1).ok_or(RoundError::LedgerLimit)?;
            serde_json::to_writer(budget, &event).map_err(|_| RoundError::LedgerLimit)?;
        }
        self.events.push(event);
        Ok(())
    }

    fn apply(&mut self, effect: Effect) -> Result<Option<Completion>, RoundError> {
        let mut delta = Amount(0);
        let payload = match effect {
            Effect::BeginSpin => {
                self.spin = Some(Variables::new());
                Payload::SpinStarted
            }
            Effect::Draw { id, bound } => {
                check_id(&id)?;
                let draw = self.stream.draw(bound).map_err(RoundError::Stream)?;
                Payload::Drawn {
                    id,
                    bound: bound.get(),
                    value: draw.value,
                    rejected: draw.rejected,
                }
            }
            Effect::RevealLines { stops } => self.reveal(stops)?,
            Effect::RevealCells { tickets } => {
                let columns = CellDraws::new(self.active_definition())
                    .and_then(|draws| draws.grid(tickets))
                    .ok_or(RoundError::Evaluation("invalid independent cell tickets"))?
                    .into_iter()
                    .map(|column| column.into_iter().map(|s| Some(s.to_owned())).collect())
                    .collect();
                Payload::CellsRevealed {
                    columns,
                    held_cells: Vec::new(),
                    locked_values: Vec::new(),
                }
            }
            Effect::RevealComposedGrid {
                stops,
                columns,
                held_cells,
                locked_values,
            } => Payload::GridRevealed {
                stops,
                columns,
                held_cells,
                locked_values,
            },
            Effect::RevealComposedCells {
                columns,
                held_cells,
                locked_values,
            } => Payload::CellsRevealed {
                columns,
                held_cells,
                locked_values,
            },
            Effect::EvaluateWinRules { candidates } => Payload::WinRulesEvaluated { candidates },
            Effect::TransformGrid(transformation) => Payload::GridTransformed(transformation),
            Effect::GridRepeatLimit => return Err(RoundError::GridRepeatLimit),
            Effect::SetVariable { scope, id, value } => {
                check_id(&id)?;
                let variables = self.variables_mut(scope)?;
                let previous = variables.get(&id).copied();
                if previous.is_some_and(|old| discriminant(&old) != discriminant(&value)) {
                    return Err(RoundError::VariableTypeMismatch);
                }
                variables.insert(id.clone(), value);
                Payload::VariableSet {
                    scope,
                    id,
                    previous,
                    value,
                }
            }
            Effect::EnterFeature { mode } => {
                check_id(&mode)?;
                if self.features.len() == MAX_FEATURE_DEPTH {
                    return Err(RoundError::FeatureDepth);
                }
                self.spin = None;
                self.features.push(Feature {
                    mode,
                    variables: Variables::new(),
                });
                Payload::FeatureEntered
            }
            Effect::ExitFeature => {
                if self.features.is_empty() {
                    return Err(RoundError::NoActiveFeature);
                }
                self.record(delta, Payload::FeatureExited)?;
                self.features.pop();
                self.spin = None;
                return Ok(None);
            }
            Effect::Credit { id, amount } => {
                delta = self.credit(&id, amount)?;
                Payload::AwardApplied {
                    id,
                    requested: amount,
                }
            }
            Effect::Finish => {
                if !self.features.is_empty() {
                    return Err(RoundError::Unfinished);
                }
                return Ok(Some(Completion::Finished));
            }
        };
        self.record(delta, payload)?;
        Ok(
            (self.stop_at_cap && self.cap.map(RoundAward::from) == Some(self.total))
                .then_some(Completion::HardCap),
        )
    }

    fn credit(&mut self, id: &str, amount: Amount) -> Result<Amount, RoundError> {
        check_id(id)?;
        if amount.0 == 0 {
            return Err(RoundError::ZeroAward);
        }
        if !self.awards.insert(id.to_owned()) {
            return Err(RoundError::DuplicateAward);
        }
        self.raw_award.0 += u128::from(amount.0);
        // Each credit is a u64 and the step budget bounds the number of credits.
        let after = self.total.0 + u128::from(amount.0);
        let total = RoundAward(self.cap.map_or(after, |cap| after.min(u128::from(cap.0))));
        if self.stop_at_cap && total.as_amount().is_none() {
            return Err(RoundError::AwardOverflow);
        }
        let credited = Amount((total.0 - self.total.0) as u64);
        self.total = total;
        Ok(credited)
    }

    fn reveal(&self, stops: [u32; 5]) -> Result<Payload, RoundError> {
        let columns = cyclic_window(self.active_definition(), stops)?
            .into_iter()
            .map(|column| column.into_iter().map(|s| Some(s.to_owned())).collect())
            .collect();
        Ok(Payload::GridRevealed {
            stops: stops.to_vec(),
            columns,
            held_cells: Vec::new(),
            locked_values: Vec::new(),
        })
    }
}

fn check_id(id: &str) -> Result<(), RoundError> {
    valid_id(id).then_some(()).ok_or(RoundError::InvalidId)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::resolution::resolve_lines;
    use serde_json::json;

    #[test]
    fn supports_fast_outcome_matches_evaluator_versions() {
        let strip = ["A", "B", "A", "B", "A"];
        let base_cyclic = json!({
            "id": "base",
            "symbols": ["A", "B"],
            "strips": [strip, strip, strip, strip, strip],
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": [{ "symbolId": "A", "count": 3, "amount": ["1"], "quantize": "exact" }]
        });
        let base_indep = json!({
            "id": "base",
            "symbols": ["A", "B"],
            "independentWeights": [["A", 1], ["B", 1]],
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": [{ "symbolId": "A", "count": 3, "amount": ["1"], "quantize": "exact" }]
        });
        let line_win_rules = json!({
            "between": "sum",
            "stack": "highest",
            "wilds": [],
            "multipliers": [],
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
            }]
        });

        let v1 = json!({
            "version": 1,
            "evaluatorVersion": 1,
            "streamVersion": 1,
            "id": "v1-lines",
            "modeId": "base",
            "modes": [base_cyclic]
        });
        let snap_v1 = resolve_lines(&v1.to_string()).expect("v1 resolves");
        assert!(supports_fast_outcome(&snap_v1));

        let v3 = json!({
            "version": 1,
            "evaluatorVersion": 3,
            "streamVersion": 1,
            "id": "v3-indep",
            "modeId": "base",
            "modes": [base_indep]
        });
        let snap_v3 = resolve_lines(&v3.to_string()).expect("v3 resolves");
        assert!(supports_fast_outcome(&snap_v3));

        let v4 = json!({
            "version": 1,
            "evaluatorVersion": 4,
            "streamVersion": 1,
            "id": "v4-rules",
            "modeId": "base",
            "winRules": line_win_rules,
            "modes": [base_indep]
        });
        let snap_v4 = resolve_lines(&v4.to_string()).expect("v4 resolves");
        assert!(supports_fast_outcome(&snap_v4));

        let v5 = json!({
            "version": 1,
            "evaluatorVersion": 5,
            "streamVersion": 1,
            "id": "v5-free-spins",
            "modeId": "base",
            "winRules": line_win_rules,
            "freeSpins": {
                "modeId": "free-spins",
                "symbolId": "B",
                "entryThreshold": 3,
                "retriggerThreshold": 3,
                "initialSpins": 3,
                "retriggerSpins": 2,
                "initialMultiplier": 2,
                "multiplierIncrement": 0
            },
            "modes": [
                base_indep,
                {
                    "id": "free-spins",
                    "symbols": ["A", "B"],
                    "independentWeights": [["A", 2], ["B", 1]],
                    "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
                    "awards": [{ "symbolId": "A", "count": 3, "amount": ["1"], "quantize": "exact" }]
                }
            ]
        });
        let snap_v5 = resolve_lines(&v5.to_string()).expect("v5 resolves");
        assert!(supports_fast_outcome(&snap_v5));

        let v6 = json!({
            "version": 1,
            "evaluatorVersion": 6,
            "streamVersion": 1,
            "id": "v6-topology",
            "modeId": "base",
            "winRules": {
                "between": "sum",
                "stack": "highest",
                "wilds": [],
                "multipliers": [],
                "layout": { "heights": [3, 3, 3, 3, 3], "inactive": [] },
                "rules": [{
                    "id": "clusters",
                    "kind": "cluster",
                    "direction": "left-to-right",
                    "minimum": 3,
                    "priority": 10,
                    "exclusive": false,
                    "overlap": true,
                    "within": "sum",
                    "symbols": ["A"],
                    "adjacency": "orthogonal",
                    "awards": [{ "count": 3, "amount": "1000000" }]
                }]
            },
            "modes": [base_indep]
        });
        let snap_v6 = resolve_lines(&v6.to_string()).expect("v6 resolves");
        assert!(supports_fast_outcome(&snap_v6));

        let v7 = json!({
            "version": 1,
            "evaluatorVersion": 7,
            "streamVersion": 1,
            "id": "v7-grid-effects",
            "modeId": "base",
            "winRules": line_win_rules,
            "gridEffects": {
                "repeat": "cascade",
                "limit": 2,
                "refill": [["A", 1], ["B", 1]],
                "actions": []
            },
            "modes": [base_indep]
        });
        let snap_v7 = resolve_lines(&v7.to_string()).expect("v7 resolves");
        assert!(!supports_fast_outcome(&snap_v7));

        let v8 = json!({
            "version": 1,
            "evaluatorVersion": 8,
            "streamVersion": 1,
            "id": "v8-composed",
            "modeId": "base",
            "dimensions": { "reels": 5, "rows": 3 },
            "winRules": line_win_rules,
            "modes": [base_indep],
            "features": []
        });
        let snap_v8 = resolve_lines(&v8.to_string()).expect("v8 resolves");
        assert!(supports_fast_outcome(&snap_v8));

        let seed = [7_u8; 32];
        let cap = Amount(10_000_000);
        for snap in [
            &snap_v1, &snap_v3, &snap_v4, &snap_v5, &snap_v6, &snap_v7, &snap_v8,
        ] {
            let fast = fast_round_outcome(snap, seed, cap).expect("fast outcome");
            let round = play_resolved_round(
                snap,
                seed,
                Rules {
                    step_limit: snap.default_step_limit(),
                    cap: Some(cap),
                },
            )
            .expect("play resolved round");
            assert_eq!(fast.credited_award, round.total());
        }
        assert_eq!(
            fast_round_outcome(&snap_v1, seed, Amount(0)),
            Err(RoundError::InvalidRules)
        );
    }
}
