use super::{
    CONVERSION_ACTION_ID, CONVERSION_MAX_PROGRESS, CONVERSION_STAGE_MARKERS,
    CONVERSION_STAGE_SPINS, ComposedModeDefinition, EVALUATOR_VERSION, FeatureBehavior,
    GridDimensions, HeldCell, HoldScope, MAX_REELS, ModeSource, Resolved, StepOn, TriggerTiming,
    drops::{Cell, Leaving, Tiles, Trios},
};
use crate::{
    Amount,
    grid_effects::{
        Action, ActionKind, ROUND_COUNTER_ACTION_ID, Repeat, Selection, Transformation,
        matching_preceding_stop,
    },
    resolution::ResolvedSnapshot,
    round::{
        Context, Effect, Evaluation, ForcedRound, GeneratedRound, Payload, RoundCounterState,
        RoundError, Rules, Scope, Variable, play_round_with_event_budget_and_counter,
    },
    stream::Seed,
};
use std::{
    cell::RefCell,
    collections::{BTreeMap, VecDeque},
    num::NonZeroU32,
};

pub(crate) const REMAINING: &str = "spins-remaining";
pub(crate) const COUNTER_MODE: &str = "counter-mode";
pub(crate) const CURRENT_MULTIPLIER: &str = "current-multiplier";
pub(crate) const CASCADE_MULTIPLIER: &str = "cascade-multiplier";
pub(crate) const NEXT_MULTIPLIER: &str = "next-multiplier";
pub(crate) const ROUND_COUNTER_VAR: &str = "round-counter";
pub(crate) const CONVERSION_PROGRESS: &str = "conversion-progress";

type Position = [usize; 2];
type Grid = Vec<Vec<Option<String>>>;

/// Options for deterministic forced scenarios on `Evaluator 8` rounds.
#[derive(Clone, Debug, Default)]
pub struct ForcedComposedOptions {
    /// Overwrite all active cells on the initial base grid with this symbol
    /// via a `forced-grid` transformation right after the base reveal.
    pub forced_base_symbol: Option<String>,
    /// Force entry into these feature mode IDs (executed in canonical order)
    /// even if the base spin did not naturally meet their entry thresholds.
    pub force_enter_features: Vec<String>,
    /// For any Additive feature entered, force a single retrigger on its last
    /// originally awarded spin (suppressing natural retriggers while active).
    pub force_final_spin_retrigger: bool,
    /// For any Reset (Hold & Spin) feature entered, ensure at least one unheld
    /// active cell receives the trigger symbol on its final spin
    /// (`spins-remaining == 0`) via a `forced-grid` transformation if none
    /// landed naturally, demonstrating a counter reset back to `initialSpins`.
    pub force_final_spin_reset: bool,
    /// For any Reset (Hold & Spin) feature entered, fill all remaining unheld
    /// active cells with the feature's trigger symbol on its first spin via a
    /// `forced-grid` transformation so `lock` completes a full grid.
    pub force_hold_spin_full_grid: bool,
    /// For a symbol conversion feature entered, add enough markers to the last
    /// originally awarded spin to cross the next stage via a `forced-grid`
    /// transformation.
    pub force_stage_crossing: bool,
    /// Required explicit entry counter (`0..threshold`) for round-counter snapshots.
    pub entry_counter: Option<u32>,
}

pub(crate) fn play(
    resolved: &ResolvedSnapshot,
    seed: Seed,
    rules: Rules,
    event_bytes: Option<usize>,
) -> Result<GeneratedRound, RoundError> {
    play_with_counter(resolved, seed, rules, None, event_bytes)
}

pub(crate) fn play_with_counter(
    resolved: &ResolvedSnapshot,
    seed: Seed,
    rules: Rules,
    entry_counter: Option<u32>,
    event_bytes: Option<usize>,
) -> Result<GeneratedRound, RoundError> {
    play_inner(resolved, seed, rules, entry_counter, event_bytes, None)
}

/// Play a forced scenario on an `Evaluator 8` snapshot, returning its ledger
/// without replay identity. For `roundCounter` snapshots, `options.entry_counter`
/// must explicitly provide the entry counter in `0..threshold`.
pub fn forced_composed_round(
    resolved: &ResolvedSnapshot,
    seed: Seed,
    rules: Rules,
    event_bytes: Option<usize>,
    options: ForcedComposedOptions,
) -> Result<ForcedRound, RoundError> {
    let entry_counter = options.entry_counter;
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
    play_inner(
        resolved,
        seed,
        rules,
        entry_counter,
        event_bytes,
        Some(options),
    )
    .map(ForcedRound)
}

fn play_inner(
    resolved: &ResolvedSnapshot,
    seed: Seed,
    rules: Rules,
    entry_counter: Option<u32>,
    event_bytes: Option<usize>,
    forced: Option<ForcedComposedOptions>,
) -> Result<GeneratedRound, RoundError> {
    let composed = resolved
        .composed()
        .ok_or(RoundError::UnsupportedEvaluatorVersion)?;
    if let Some(rc) = composed.round_counter() {
        let Some(entry) = entry_counter else {
            return Err(RoundError::InvalidState);
        };
        if entry >= rc.threshold {
            return Err(RoundError::InvalidState);
        }
    } else if entry_counter.is_some() {
        return Err(RoundError::InvalidState);
    }
    if let Some(opts) = &forced {
        if opts.forced_base_symbol.is_some() && composed.reel_shift().is_some() {
            return Err(RoundError::Evaluation(
                "reel shifts require natural reel stops",
            ));
        }
        if opts.forced_base_symbol.is_some() && composed.symbol_drops().is_some() {
            return Err(RoundError::Evaluation(
                "symbol drops require natural reel stops",
            ));
        }
        if opts.force_final_spin_retrigger && composed.has_symbol_conversion() {
            return Err(RoundError::Evaluation(
                "symbol conversion features never retrigger",
            ));
        }
        if let Some(symbol) = &opts.forced_base_symbol
            && !composed.base.symbols.contains(symbol)
        {
            return Err(RoundError::InvalidId);
        }
        for mode_id in &opts.force_enter_features {
            if !composed
                .features
                .iter()
                .any(|feature| feature.mode_id == *mode_id)
            {
                return Err(RoundError::InvalidId);
            }
        }
    }

    let mut inactive = 0_u64;
    let mut active_mask = 0_u64;
    for pos in composed.dimensions.positions() {
        let bit = composed.dimensions.bit(pos);
        if composed
            .layout
            .as_ref()
            .is_none_or(|layout| layout.is_active(pos))
        {
            active_mask |= bit;
        } else {
            inactive |= bit;
        }
    }
    let feature_count = composed.features.len();
    let empty_grid = vec![vec![None; composed.dimensions.rows]; composed.dimensions.reels];
    let (pending_features, stage) = if composed.is_buy_bonus() {
        (VecDeque::from([0]), Stage::NextFeature)
    } else if entry_counter.is_some() {
        (VecDeque::new(), Stage::RoundCounterInit)
    } else {
        (VecDeque::new(), Stage::SpinStart)
    };

    let evaluator = ComposedRound {
        composed,
        forced,
        entry_counter,
        state: RefCell::new(EngineState {
            inactive,
            active_mask,
            grid: empty_grid,
            shift_stops: None,
            drops: None,
            spin_held: 0,
            feature_held: 0,
            spin_start_feature_held: 0,
            locked_values: BTreeMap::new(),
            locked_this_spin: false,
            repeats: 0,
            winning_grids: 0,
            active_feature: None,
            feature_entry_seq: 0,
            pending_features,
            base_initial_counts: vec![0; feature_count],
            base_accumulated_counts: vec![0; feature_count],
            base_initial_grid: None,
            marker_grid: None,
            base_settled_grid: None,
            spins_remaining: 0,
            current_multiplier: 1,
            next_multiplier: 1,
            feature_initial_count: 0,
            feature_accumulated_count: 0,
            forced_retriggered: false,
            forced_hold_spin_filled: false,
            forced_stage_crossed: false,
            conversion_progress: 0,
            round_counter_state: None,
            stage,
        }),
    };

    play_round_with_event_budget_and_counter(
        resolved,
        seed,
        rules,
        &evaluator,
        entry_counter,
        event_bytes,
    )
}

struct ComposedRound<'a> {
    composed: &'a Resolved,
    forced: Option<ForcedComposedOptions>,
    entry_counter: Option<u32>,
    state: RefCell<EngineState<'a>>,
}

struct EngineState<'a> {
    inactive: u64,
    active_mask: u64,
    grid: Grid,
    shift_stops: Option<Vec<u32>>,
    /// Tiles and paid trios of a spin with symbol drops.
    drops: Option<(Tiles, Trios)>,
    spin_held: u64,
    feature_held: u64,
    spin_start_feature_held: u64,
    locked_values: BTreeMap<Position, Amount>,
    locked_this_spin: bool,
    repeats: u8,
    /// Winning grids of this spin, for the base cascade multipliers.
    winning_grids: u32,
    active_feature: Option<usize>,
    feature_entry_seq: usize,
    pending_features: VecDeque<usize>,
    base_initial_counts: Vec<usize>,
    base_accumulated_counts: Vec<usize>,
    base_initial_grid: Option<Grid>,
    /// The paid grid before its first action, for marker conditions.
    marker_grid: Option<Grid>,
    base_settled_grid: Option<Grid>,
    spins_remaining: u32,
    current_multiplier: u32,
    next_multiplier: u32,
    feature_initial_count: usize,
    feature_accumulated_count: usize,
    forced_retriggered: bool,
    forced_hold_spin_filled: bool,
    forced_stage_crossed: bool,
    /// Markers collected by a symbol conversion feature, at most twelve.
    conversion_progress: u32,
    round_counter_state: Option<RoundCounterState>,
    stage: Stage<'a>,
}

impl EngineState<'_> {
    fn blocked_mask(&self) -> u64 {
        self.inactive | self.spin_held | self.feature_held
    }

    fn blocked(&self, dimensions: GridDimensions, pos: Position) -> bool {
        self.blocked_mask() & dimensions.bit(pos) != 0
    }

    fn all_active_held(&self) -> bool {
        self.active_mask & !self.feature_held == 0
    }

    fn clear_feature_state(&mut self) {
        self.active_feature = None;
        self.feature_held = 0;
        self.spin_held = 0;
        self.spin_start_feature_held = 0;
        self.locked_values.clear();
        self.locked_this_spin = false;
        self.forced_retriggered = false;
        self.forced_hold_spin_filled = false;
        self.forced_stage_crossed = false;
        self.conversion_progress = 0;
    }
}

#[derive(Default)]
enum Stage<'a> {
    #[default]
    SpinStart,
    RoundCounterInit,
    RoundCounterUpdate,
    ConversionInit,
    ConversionProgress,
    ConversionSpins {
        added: u32,
    },
    ConversionConvert,
    RoundCounterConvert,
    FeatureSpinMultiplier,
    RevealDraw {
        next_index: usize,
        draws: Vec<usize>,
        active_unheld: Vec<Position>,
    },
    ForcedBaseGrid,
    ForcedFeatureGrid {
        positions: Vec<Position>,
    },
    Action(usize),
    Select {
        action: usize,
        positions: Vec<Position>,
    },
    Work(Work<'a>),
    CollectCredit {
        next_action: usize,
        transform_seq: usize,
        amount: Amount,
    },
    CascadeMultiplierStep,
    CascadeNextMultiplierSync,
    BaseCascadeMultiplier {
        trace: usize,
    },
    Evaluate,
    Credit {
        trace: usize,
        next: usize,
    },
    SymbolLeave,
    SymbolCollect {
        transform_seq: usize,
        amount: Amount,
        removed: [u8; MAX_REELS],
    },
    SymbolFall {
        /// The rows each reel lost.
        removed: [u8; MAX_REELS],
    },
    SpinSettled,
    FeatureRetriggerCheck,
    FeatureConsume,
    ResetEarlyExit,
    FeatureSettleBonus,
    FeatureSettleCoins {
        coins: Vec<(Position, Amount)>,
        next: usize,
    },
    NextFeature,
    FeatureInit(u8),
    BuySeed {
        pool: Vec<Position>,
        next: usize,
        count: usize,
    },
    CarryLock {
        positions: Vec<Position>,
        drawn: Vec<usize>,
    },
}

#[derive(Clone, Copy)]
enum Operation<'a> {
    Action(&'a Action),
    Repeat(Repeat),
}

struct Work<'a> {
    operation: Operation<'a>,
    positions: Vec<Position>,
    slots: Vec<Position>,
    has_random_draw: bool,
    drawn: Vec<usize>,
    next: usize,
}

fn weight_bound<T>(rows: &[(T, u32)]) -> NonZeroU32 {
    NonZeroU32::new(rows.iter().map(|(_, weight)| weight).sum()).expect("validated distribution")
}

fn pick<T>(rows: &[(T, u32)], mut ticket: u32) -> &T {
    for (value, weight) in rows {
        if ticket < *weight {
            return value;
        }
        ticket -= weight;
    }
    unreachable!("draw ticket is within validated bound")
}

fn draw_value(context: &Context<'_>, sequence: usize) -> Result<u32, &'static str> {
    match context.events().get(sequence).map(|event| &event.payload) {
        Some(Payload::Drawn { value, .. }) => Ok(*value),
        _ => Err("missing composed draw"),
    }
}

fn drop_symbols(grid: &mut [Vec<Option<String>>], barriers: u64, dimensions: GridDimensions) {
    for (col, column) in grid.iter_mut().enumerate() {
        let mut bottom = dimensions.rows;
        for row in (0..dimensions.rows).rev() {
            if barriers & dimensions.bit([col, row]) != 0 {
                bottom = row;
            } else if column[row].is_some() {
                bottom -= 1;
                column.swap(row, bottom);
            }
        }
    }
}

fn count_symbol(
    grid: &[Vec<Option<String>>],
    dimensions: GridDimensions,
    inactive: u64,
    exclude_mask: u64,
    symbol_id: &str,
) -> usize {
    let skip = inactive | exclude_mask;
    dimensions
        .positions()
        .filter(|&pos @ [col, row]| {
            skip & dimensions.bit(pos) == 0 && grid[col][row].as_deref() == Some(symbol_id)
        })
        .count()
}

fn held_positions(dimensions: GridDimensions, spin_held: u64, feature_held: u64) -> Vec<Position> {
    let combined = spin_held | feature_held;
    if combined == 0 {
        return Vec::new();
    }
    dimensions
        .positions()
        .filter(|&pos| combined & dimensions.bit(pos) != 0)
        .collect()
}

fn held_cells_list(dimensions: GridDimensions, spin_held: u64, feature_held: u64) -> Vec<HeldCell> {
    let combined = spin_held | feature_held;
    if combined == 0 {
        return Vec::new();
    }
    dimensions
        .positions()
        .filter_map(|pos| {
            let bit = dimensions.bit(pos);
            if feature_held & bit != 0 {
                Some(HeldCell {
                    position: pos,
                    scope: HoldScope::Feature,
                })
            } else if spin_held & bit != 0 {
                Some(HeldCell {
                    position: pos,
                    scope: HoldScope::Spin,
                })
            } else {
                None
            }
        })
        .collect()
}

fn locked_values_list(locked: &BTreeMap<Position, Amount>) -> Vec<(Position, Amount)> {
    locked.iter().map(|(&pos, &amt)| (pos, amt)).collect()
}

/// Visible markers on the starting grid. Inactive cells hold no symbol.
fn marker_count(state: &EngineState<'_>, dims: GridDimensions, marker: &str) -> u32 {
    state.marker_grid.as_ref().map_or(0, |grid| {
        dims.positions()
            .filter(|&[col, row]| grid[col][row].as_deref() == Some(marker))
            .count() as u32
    })
}

fn set_counter(scope: Scope, id: &str, value: u32) -> Effect {
    Effect::SetVariable {
        scope,
        id: id.into(),
        value: Variable::Counter(value),
    }
}

fn set_text(scope: Scope, id: &str, value: &'static str) -> Effect {
    Effect::SetVariable {
        scope,
        id: id.into(),
        value: Variable::Text(value),
    }
}

impl<'a> ComposedRound<'a> {
    fn current_mode(&self, active_feature: Option<usize>) -> &'a ComposedModeDefinition {
        match active_feature {
            None => &self.composed.base,
            Some(idx) => {
                let mode_id = &self.composed.features[idx].mode_id;
                self.composed
                    .mode(mode_id)
                    .expect("validated feature mode exists")
            }
        }
    }

    fn record_initial_counts(&self, state: &mut EngineState<'a>) {
        let dims = self.composed.dimensions;
        if let Some(feat_idx) = state.active_feature {
            let sym = &self.composed.features[feat_idx].trigger.symbol_id;
            let count = count_symbol(
                &state.grid,
                dims,
                state.inactive,
                state.spin_start_feature_held,
                sym,
            );
            state.feature_initial_count = count;
            state.feature_accumulated_count = count;
        } else {
            state.base_initial_grid = Some(state.grid.clone());
            for (idx, feature) in self.composed.features.iter().enumerate() {
                let count = count_symbol(
                    &state.grid,
                    dims,
                    state.inactive,
                    0,
                    &feature.trigger.symbol_id,
                );
                state.base_initial_counts[idx] = count;
                state.base_accumulated_counts[idx] = count;
            }
        }
    }

    fn add_accumulated_symbols(&self, state: &mut EngineState<'a>, positions: &[Position]) {
        if let Some(feat_idx) = state.active_feature {
            let sym = self.composed.features[feat_idx].trigger.symbol_id.as_str();
            for &[col, row] in positions {
                if state.grid[col][row].as_deref() == Some(sym) {
                    state.feature_accumulated_count += 1;
                }
            }
        } else {
            for &[col, row] in positions {
                if let Some(actual) = state.grid[col][row].as_deref() {
                    for (idx, feature) in self.composed.features.iter().enumerate() {
                        if feature.trigger.symbol_id == actual {
                            state.base_accumulated_counts[idx] += 1;
                        }
                    }
                }
            }
        }
    }

    fn post_reveal_stage(&self, state: &mut EngineState<'a>) -> Stage<'a> {
        let dims = self.composed.dimensions;
        if state.active_feature.is_none()
            && self
                .forced
                .as_ref()
                .is_some_and(|opts| opts.forced_base_symbol.is_some())
        {
            return Stage::ForcedBaseGrid;
        }
        if let Some(feat_idx) = state.active_feature
            && let Some(opts) = &self.forced
        {
            let feature = &self.composed.features[feat_idx];
            if feature.behavior.is_reset() {
                let trigger_sym = feature.trigger.symbol_id.as_str();
                if opts.force_hold_spin_full_grid && !state.forced_hold_spin_filled {
                    state.forced_hold_spin_filled = true;
                    let positions: Vec<Position> = dims
                        .positions()
                        .filter(|&pos @ [col, row]| {
                            !state.blocked(dims, pos)
                                && state.grid[col][row].as_deref() != Some(trigger_sym)
                        })
                        .collect();
                    if !positions.is_empty() {
                        return Stage::ForcedFeatureGrid { positions };
                    }
                } else if opts.force_final_spin_reset
                    && state.spins_remaining == 0
                    && !state.forced_retriggered
                {
                    state.forced_retriggered = true;
                    let already_present = dims.positions().any(|pos @ [col, row]| {
                        !state.blocked(dims, pos)
                            && state.grid[col][row].as_deref() == Some(trigger_sym)
                    });
                    if !already_present
                        && let Some(pos) = dims.positions().find(|&pos| !state.blocked(dims, pos))
                    {
                        return Stage::ForcedFeatureGrid {
                            positions: vec![pos],
                        };
                    }
                }
            }
        }
        if let Some(feat_idx) = state.active_feature
            && let FeatureBehavior::SymbolConversion { .. } =
                self.composed.features[feat_idx].behavior
        {
            let marker = &self.composed.features[feat_idx].trigger.symbol_id;
            if self
                .forced
                .as_ref()
                .is_some_and(|opts| opts.force_stage_crossing)
                && state.spins_remaining == 0
                && !state.forced_stage_crossed
                && state.conversion_progress < CONVERSION_MAX_PROGRESS
            {
                state.forced_stage_crossed = true;
                let visible = count_symbol(&state.grid, dims, state.inactive, 0, marker) as u32;
                let needed =
                    CONVERSION_STAGE_MARKERS - state.conversion_progress % CONVERSION_STAGE_MARKERS;
                let positions: Vec<Position> = dims
                    .positions()
                    .filter(|&pos @ [col, row]| {
                        !state.blocked(dims, pos) && state.grid[col][row].as_ref() != Some(marker)
                    })
                    .take(needed.saturating_sub(visible) as usize)
                    .collect();
                if !positions.is_empty() {
                    return Stage::ForcedFeatureGrid { positions };
                }
            }
            return Stage::ConversionProgress;
        }
        let mode = self.current_mode(state.active_feature);
        if state.active_feature.is_none() && self.composed.has_round_counter() {
            return Stage::RoundCounterUpdate;
        }
        if mode.grid_effects.is_some() {
            Stage::Action(0)
        } else {
            Stage::Evaluate
        }
    }

    fn schedule_action_work(
        &self,
        action: &'a Action,
        index: usize,
        positions: Vec<Position>,
        has_random_draw: bool,
        drawn: Vec<usize>,
    ) -> Stage<'a> {
        let slots = match action.kind {
            ActionKind::Mystery | ActionKind::Refill | ActionKind::Collect | ActionKind::Lock => {
                positions.clone()
            }
            ActionKind::Expand | ActionKind::Hold | ActionKind::Remove => Vec::new(),
        };
        Stage::Work(Work {
            operation: Operation::Action(action),
            positions,
            slots,
            has_random_draw,
            drawn,
            next: index + 1,
        })
    }

    fn advance(
        &self,
        state: &mut EngineState<'a>,
        context: &Context<'_>,
    ) -> Result<Effect, &'static str> {
        let dims = self.composed.dimensions;
        let sequence = context.events().len();
        loop {
            let mode = self.current_mode(state.active_feature);
            match std::mem::take(&mut state.stage) {
                Stage::RoundCounterInit => {
                    let entry = self
                        .entry_counter
                        .ok_or("missing roundCounter entry state")?;
                    state.stage = Stage::SpinStart;
                    return Ok(set_counter(Scope::Round, ROUND_COUNTER_VAR, entry));
                }
                Stage::RoundCounterUpdate => {
                    let rc = self
                        .composed
                        .round_counter()
                        .ok_or("missing roundCounter config")?;
                    let entry = self
                        .entry_counter
                        .ok_or("missing roundCounter entry state")?;
                    let visible =
                        count_symbol(&state.grid, dims, state.inactive, 0, &rc.marker_symbol_id)
                            as u32;
                    let converted = entry.saturating_add(visible) >= rc.threshold;
                    let exit = if converted { 0 } else { entry + visible };
                    state.round_counter_state = Some(RoundCounterState {
                        entry,
                        visible,
                        exit,
                        converted,
                    });
                    state.stage = if converted {
                        Stage::RoundCounterConvert
                    } else {
                        Stage::Evaluate
                    };
                    return Ok(set_counter(Scope::Round, ROUND_COUNTER_VAR, exit));
                }
                Stage::RoundCounterConvert => {
                    let rc = self
                        .composed
                        .round_counter()
                        .ok_or("missing roundCounter config")?;
                    let before = state.grid.clone();
                    for pos @ [col, row] in dims.positions() {
                        if state.inactive & dims.bit(pos) == 0
                            && state.grid[col][row].as_deref() == Some(rc.marker_symbol_id.as_str())
                        {
                            state.grid[col][row] = Some(rc.wild_symbol_id.clone());
                        }
                    }
                    let changed: Vec<Position> = dims
                        .positions()
                        .filter(|&[col, row]| before[col][row] != state.grid[col][row])
                        .collect();
                    state.stage = Stage::Evaluate;
                    return Ok(Effect::TransformGrid(Box::new(Transformation {
                        action: ROUND_COUNTER_ACTION_ID.to_owned(),
                        operation: "mystery",
                        before,
                        after: state.grid.clone(),
                        positions: changed,
                        held: Vec::new(),
                        held_cells: Vec::new(),
                        locked_values: Vec::new(),
                        draw_sequences: Vec::new(),
                        collected: Amount(0),
                        subtotal: None,
                        marker_count: None,
                        reel_moves: Vec::new(),
                    })));
                }
                Stage::ConversionInit => {
                    state.stage = Stage::FeatureConsume;
                    return Ok(set_counter(Scope::Feature, CONVERSION_PROGRESS, 0));
                }
                Stage::ConversionProgress => {
                    let feat_idx = state
                        .active_feature
                        .ok_or("missing active feature for conversion progress")?;
                    let marker = &self.composed.features[feat_idx].trigger.symbol_id;
                    let visible = count_symbol(&state.grid, dims, state.inactive, 0, marker) as u32;
                    let before = state.conversion_progress;
                    let after = (before + visible).min(CONVERSION_MAX_PROGRESS);
                    if after == before {
                        state.stage = Stage::ConversionConvert;
                        continue;
                    }
                    state.conversion_progress = after;
                    let added = CONVERSION_STAGE_SPINS
                        * (after / CONVERSION_STAGE_MARKERS - before / CONVERSION_STAGE_MARKERS);
                    state.stage = if added > 0 {
                        Stage::ConversionSpins { added }
                    } else {
                        Stage::ConversionConvert
                    };
                    return Ok(set_counter(Scope::Feature, CONVERSION_PROGRESS, after));
                }
                Stage::ConversionSpins { added } => {
                    state.spins_remaining = state
                        .spins_remaining
                        .checked_add(added)
                        .ok_or("composed feature spins overflow")?;
                    state.stage = Stage::ConversionConvert;
                    return Ok(set_counter(
                        Scope::Feature,
                        REMAINING,
                        state.spins_remaining,
                    ));
                }
                Stage::ConversionConvert => {
                    let feat_idx = state
                        .active_feature
                        .ok_or("missing active feature for conversion")?;
                    let FeatureBehavior::SymbolConversion {
                        sources,
                        destination,
                    } = &self.composed.features[feat_idx].behavior
                    else {
                        return Err("unexpected conversion for another feature");
                    };
                    let unlocked =
                        &sources[..(state.conversion_progress / CONVERSION_STAGE_MARKERS) as usize];
                    let before = state.grid.clone();
                    let mut changed = Vec::new();
                    for pos @ [col, row] in dims.positions() {
                        if state.inactive & dims.bit(pos) == 0
                            && state.grid[col][row]
                                .as_ref()
                                .is_some_and(|symbol| unlocked.contains(symbol))
                        {
                            state.grid[col][row] = Some(destination.clone());
                            changed.push(pos);
                        }
                    }
                    state.stage = Stage::Evaluate;
                    if changed.is_empty() {
                        continue;
                    }
                    return Ok(Effect::TransformGrid(Box::new(Transformation {
                        action: CONVERSION_ACTION_ID.to_owned(),
                        operation: CONVERSION_ACTION_ID,
                        before,
                        after: state.grid.clone(),
                        positions: changed,
                        held: Vec::new(),
                        held_cells: Vec::new(),
                        locked_values: Vec::new(),
                        draw_sequences: Vec::new(),
                        collected: Amount(0),
                        subtotal: None,
                        marker_count: None,
                        reel_moves: Vec::new(),
                    })));
                }
                Stage::SpinStart => {
                    state.spin_held = 0;
                    state.repeats = 0;
                    state.winning_grids = 0;
                    state.spin_start_feature_held = state.feature_held;
                    state.locked_this_spin = false;
                    if state.active_feature.is_some() {
                        state.stage = Stage::FeatureSpinMultiplier;
                    } else {
                        let active_unheld = match &mode.source {
                            ModeSource::Cyclic(_) => Vec::new(),
                            ModeSource::Independent(_) => dims
                                .positions()
                                .filter(|&pos| !state.blocked(dims, pos))
                                .collect(),
                        };
                        state.stage = Stage::RevealDraw {
                            next_index: 0,
                            draws: Vec::new(),
                            active_unheld,
                        };
                    }
                    return Ok(Effect::BeginSpin);
                }
                Stage::FeatureSpinMultiplier => {
                    let feat_idx = state
                        .active_feature
                        .ok_or("missing active feature for multiplier update")?;
                    let mult_cfg = self.composed.features[feat_idx].behavior.multiplier();
                    if mult_cfg.step_on == StepOn::Cascade && mult_cfg.reset_per_spin {
                        if state.next_multiplier != mult_cfg.initial {
                            state.next_multiplier = mult_cfg.initial;
                            state.stage = Stage::FeatureSpinMultiplier;
                            return Ok(set_counter(
                                Scope::Feature,
                                NEXT_MULTIPLIER,
                                state.next_multiplier,
                            ));
                        }
                        if state.current_multiplier != mult_cfg.initial {
                            state.current_multiplier = mult_cfg.initial;
                            let active_unheld = match &mode.source {
                                ModeSource::Cyclic(_) => Vec::new(),
                                ModeSource::Independent(_) => dims
                                    .positions()
                                    .filter(|&pos| !state.blocked(dims, pos))
                                    .collect(),
                            };
                            state.stage = Stage::RevealDraw {
                                next_index: 0,
                                draws: Vec::new(),
                                active_unheld,
                            };
                            return Ok(set_counter(
                                Scope::Feature,
                                CURRENT_MULTIPLIER,
                                state.current_multiplier,
                            ));
                        }
                    } else if state.current_multiplier != state.next_multiplier {
                        state.current_multiplier = state.next_multiplier;
                        let active_unheld = match &mode.source {
                            ModeSource::Cyclic(_) => Vec::new(),
                            ModeSource::Independent(_) => dims
                                .positions()
                                .filter(|&pos| !state.blocked(dims, pos))
                                .collect(),
                        };
                        state.stage = Stage::RevealDraw {
                            next_index: 0,
                            draws: Vec::new(),
                            active_unheld,
                        };
                        return Ok(set_counter(
                            Scope::Feature,
                            CURRENT_MULTIPLIER,
                            state.current_multiplier,
                        ));
                    }
                    let active_unheld = match &mode.source {
                        ModeSource::Cyclic(_) => Vec::new(),
                        ModeSource::Independent(_) => dims
                            .positions()
                            .filter(|&pos| !state.blocked(dims, pos))
                            .collect(),
                    };
                    state.stage = Stage::RevealDraw {
                        next_index: 0,
                        draws: Vec::new(),
                        active_unheld,
                    };
                }
                Stage::RevealDraw {
                    next_index,
                    mut draws,
                    active_unheld,
                } => match &mode.source {
                    ModeSource::Cyclic(strips) => {
                        if next_index < dims.reels {
                            let bound = NonZeroU32::new(strips[next_index].len() as u32)
                                .ok_or("empty composed strip")?;
                            draws.push(sequence);
                            state.stage = Stage::RevealDraw {
                                next_index: next_index + 1,
                                draws,
                                active_unheld,
                            };
                            return Ok(Effect::Draw {
                                id: format!("reel-{next_index}"),
                                bound,
                            });
                        }
                        let mut stops = Vec::with_capacity(dims.reels);
                        for &draw_seq in &draws {
                            stops.push(draw_value(context, draw_seq)?);
                        }
                        let mut new_grid = vec![vec![None; dims.rows]; dims.reels];
                        for (reel, strip) in strips.iter().enumerate() {
                            let stop = stops[reel] as usize;
                            for (row, cell) in new_grid[reel].iter_mut().enumerate() {
                                let bit = dims.bit([reel, row]);
                                if state.inactive & bit != 0 {
                                    *cell = None;
                                } else if state.feature_held & bit != 0 {
                                    *cell = state.grid[reel][row].clone();
                                } else {
                                    *cell = Some(strip[(stop + row) % strip.len()].clone());
                                }
                            }
                        }
                        state.grid = new_grid;
                        if mode
                            .grid_effects
                            .as_ref()
                            .is_some_and(|cfg| cfg.reel_shift().is_some())
                        {
                            state.shift_stops = Some(stops.clone());
                        }
                        if mode
                            .grid_effects
                            .as_ref()
                            .is_some_and(|cfg| cfg.symbol_drops().is_some())
                        {
                            let mut tiles = Tiles::empty(dims.rows);
                            for (reel, strip) in strips.iter().enumerate() {
                                tiles.reveal(reel, stops[reel], strip.len());
                            }
                            state.drops = Some((tiles, Trios::default()));
                        }
                        self.record_initial_counts(state);
                        let held_cells = held_cells_list(dims, state.spin_held, state.feature_held);
                        let locked_values = locked_values_list(&state.locked_values);
                        state.stage = self.post_reveal_stage(state);
                        return Ok(Effect::RevealComposedGrid {
                            stops,
                            columns: state.grid.clone(),
                            held_cells,
                            locked_values,
                        });
                    }
                    ModeSource::Independent(weights) => {
                        if let Some(&[col, row]) = active_unheld.get(next_index) {
                            let bound = weight_bound(weights);
                            draws.push(sequence);
                            state.stage = Stage::RevealDraw {
                                next_index: next_index + 1,
                                draws,
                                active_unheld,
                            };
                            return Ok(Effect::Draw {
                                id: format!("cell-{col}-{row}"),
                                bound,
                            });
                        }
                        let mut new_grid = vec![vec![None; dims.rows]; dims.reels];
                        for pos @ [col, row] in dims.positions() {
                            if state.feature_held & dims.bit(pos) != 0 {
                                new_grid[col][row] = state.grid[col][row].clone();
                            }
                        }
                        for (&[col, row], &draw_seq) in active_unheld.iter().zip(&draws) {
                            let ticket = draw_value(context, draw_seq)?;
                            new_grid[col][row] = Some(pick(weights, ticket).clone());
                        }
                        state.grid = new_grid;
                        self.record_initial_counts(state);
                        let held_cells = held_cells_list(dims, state.spin_held, state.feature_held);
                        let locked_values = locked_values_list(&state.locked_values);
                        state.stage = self.post_reveal_stage(state);
                        return Ok(Effect::RevealComposedCells {
                            columns: state.grid.clone(),
                            held_cells,
                            locked_values,
                        });
                    }
                },
                Stage::ForcedBaseGrid => {
                    let symbol = self
                        .forced
                        .as_ref()
                        .and_then(|opts| opts.forced_base_symbol.as_deref())
                        .ok_or("missing forced base symbol")?;
                    let before = state.grid.clone();
                    for pos @ [col, row] in dims.positions() {
                        if state.inactive & dims.bit(pos) == 0 {
                            state.grid[col][row] = Some(symbol.to_owned());
                        }
                    }
                    self.record_initial_counts(state);
                    let changed: Vec<Position> = dims
                        .positions()
                        .filter(|&[col, row]| before[col][row] != state.grid[col][row])
                        .collect();
                    state.stage = if self.composed.has_round_counter() {
                        Stage::RoundCounterUpdate
                    } else if mode.grid_effects.is_some() {
                        Stage::Action(0)
                    } else {
                        Stage::Evaluate
                    };
                    return Ok(Effect::TransformGrid(Box::new(Transformation {
                        action: "forced-grid".to_owned(),
                        operation: "forced-grid",
                        before,
                        after: state.grid.clone(),
                        positions: changed,
                        held: Vec::new(),
                        held_cells: Vec::new(),
                        locked_values: Vec::new(),
                        draw_sequences: Vec::new(),
                        collected: Amount(0),
                        subtotal: None,
                        marker_count: None,
                        reel_moves: Vec::new(),
                    })));
                }
                Stage::ForcedFeatureGrid { positions } => {
                    let feat_idx = state
                        .active_feature
                        .ok_or("missing active feature for forced feature grid")?;
                    let symbol = &self.composed.features[feat_idx].trigger.symbol_id;
                    let before = state.grid.clone();
                    for &[col, row] in &positions {
                        state.grid[col][row] = Some(symbol.clone());
                    }
                    self.record_initial_counts(state);
                    let changed: Vec<Position> = dims
                        .positions()
                        .filter(|&[col, row]| before[col][row] != state.grid[col][row])
                        .collect();
                    let held = held_positions(dims, state.spin_held, state.feature_held);
                    let held_cells = held_cells_list(dims, state.spin_held, state.feature_held);
                    let locked_values = locked_values_list(&state.locked_values);
                    state.stage = if self.composed.features[feat_idx]
                        .behavior
                        .is_symbol_conversion()
                    {
                        Stage::ConversionProgress
                    } else if mode.grid_effects.is_some() {
                        Stage::Action(0)
                    } else {
                        Stage::Evaluate
                    };
                    return Ok(Effect::TransformGrid(Box::new(Transformation {
                        action: "forced-grid".to_owned(),
                        operation: "forced-grid",
                        before,
                        after: state.grid.clone(),
                        positions: changed,
                        held,
                        held_cells,
                        locked_values,
                        draw_sequences: Vec::new(),
                        collected: Amount(0),
                        subtotal: None,
                        marker_count: None,
                        reel_moves: Vec::new(),
                    })));
                }
                Stage::Action(index) => {
                    let Some(grid_cfg) = &mode.grid_effects else {
                        state.stage = Stage::Evaluate;
                        continue;
                    };
                    let Some(action) = grid_cfg.actions.get(index) else {
                        state.stage = Stage::Evaluate;
                        continue;
                    };
                    // Guarded actions count the starting grid, so earlier
                    // actions cannot change the count.
                    if index == 0 && grid_cfg.has_marker_collect() {
                        state.marker_grid = Some(state.grid.clone());
                    }
                    if let Some(marker) = &action.marker
                        && marker_count(state, dims, marker) == 0
                    {
                        state.stage = Stage::Action(index + 1);
                        continue;
                    }
                    let positions: Vec<Position> = dims
                        .positions()
                        .filter(|&pos @ [col, row]| {
                            let symbol = &state.grid[col][row];
                            if state.blocked(dims, pos)
                                || (symbol.is_none() != matches!(action.kind, ActionKind::Refill))
                            {
                                return false;
                            }
                            match &action.select {
                                Selection::All | Selection::Random => true,
                                Selection::Symbol { id } => symbol.as_ref() == Some(id),
                                Selection::Position { column: c, row: r } => (col, row) == (*c, *r),
                            }
                        })
                        .collect();
                    if positions.is_empty() {
                        state.stage = Stage::Action(index + 1);
                    } else if matches!(action.select, Selection::Random) {
                        let bound =
                            NonZeroU32::new(positions.len() as u32).expect("eligible positions");
                        state.stage = Stage::Select {
                            action: index,
                            positions,
                        };
                        return Ok(Effect::Draw {
                            id: format!("grid-{sequence}-position"),
                            bound,
                        });
                    } else {
                        state.stage =
                            self.schedule_action_work(action, index, positions, false, Vec::new());
                    }
                }
                Stage::Select { action, positions } => {
                    let grid_cfg = mode
                        .grid_effects
                        .as_ref()
                        .ok_or("missing grid effects config")?;
                    let ticket = draw_value(context, sequence - 1)? as usize;
                    state.stage = self.schedule_action_work(
                        &grid_cfg.actions[action],
                        action,
                        vec![positions[ticket]],
                        true,
                        vec![sequence - 1],
                    );
                }
                Stage::Work(mut work) => {
                    let grid_cfg = mode
                        .grid_effects
                        .as_ref()
                        .ok_or("missing grid effects config")?;
                    let draw_start = usize::from(work.has_random_draw);
                    let coin_values = match work.operation {
                        Operation::Action(action)
                            if matches!(action.kind, ActionKind::Collect | ActionKind::Lock) =>
                        {
                            action.values.as_deref()
                        }
                        _ => None,
                    };
                    let drawn = &work.drawn[draw_start..];
                    if let Some(&[col, row]) = work.slots.get(drawn.len()) {
                        let bound = coin_values
                            .map_or_else(|| weight_bound(&grid_cfg.refill), weight_bound);
                        work.drawn.push(sequence);
                        state.stage = Stage::Work(work);
                        return Ok(Effect::Draw {
                            id: format!("grid-{sequence}-{col}-{row}"),
                            bound,
                        });
                    }

                    let mut after = state.grid.clone();
                    let mut collected = Amount(0);
                    let mut scaled = None;
                    let (op_name, action_id): (&'static str, &str) = match work.operation {
                        Operation::Repeat(Repeat::None) => {
                            return Err("repeat none cannot schedule repeat work");
                        }
                        Operation::Repeat(Repeat::Respin) => {
                            for (&[col, row], &draw_seq) in work.slots.iter().zip(drawn) {
                                let ticket = draw_value(context, draw_seq)?;
                                after[col][row] = Some(pick(&grid_cfg.refill, ticket).clone());
                            }
                            ("respin", "respin")
                        }
                        Operation::Repeat(Repeat::Cascade) => {
                            for &[col, row] in &work.positions {
                                after[col][row] = None;
                            }
                            let barriers = state.blocked_mask();
                            drop_symbols(&mut after, barriers, dims);
                            for (&[col, row], &draw_seq) in work.slots.iter().zip(drawn) {
                                let ticket = draw_value(context, draw_seq)?;
                                after[col][row] = Some(pick(&grid_cfg.refill, ticket).clone());
                            }
                            ("cascade", "cascade")
                        }
                        Operation::Action(action) => {
                            let op = match action.kind {
                                ActionKind::Mystery => {
                                    for (&[col, row], &draw_seq) in work.slots.iter().zip(drawn) {
                                        let ticket = draw_value(context, draw_seq)?;
                                        after[col][row] =
                                            Some(pick(&grid_cfg.refill, ticket).clone());
                                    }
                                    "mystery"
                                }
                                ActionKind::Refill => {
                                    for (&[col, row], &draw_seq) in work.slots.iter().zip(drawn) {
                                        let ticket = draw_value(context, draw_seq)?;
                                        after[col][row] =
                                            Some(pick(&grid_cfg.refill, ticket).clone());
                                    }
                                    "refill"
                                }
                                ActionKind::Hold => {
                                    let scope = action.scope.unwrap_or(HoldScope::Spin);
                                    for &pos in &work.positions {
                                        let bit = dims.bit(pos);
                                        match scope {
                                            HoldScope::Spin => state.spin_held |= bit,
                                            HoldScope::Feature => state.feature_held |= bit,
                                        }
                                    }
                                    "hold"
                                }
                                ActionKind::Remove => {
                                    for &[col, row] in &work.positions {
                                        after[col][row] = None;
                                    }
                                    "remove"
                                }
                                ActionKind::Collect => {
                                    let values = coin_values.ok_or("missing coin values")?;
                                    let mut base_sum = 0_u64;
                                    for (&[col, row], &draw_seq) in work.slots.iter().zip(drawn) {
                                        let ticket = draw_value(context, draw_seq)?;
                                        base_sum = base_sum
                                            .checked_add(pick(values, ticket).0)
                                            .ok_or("composed coin collection overflow")?;
                                        after[col][row] = None;
                                    }
                                    let coin_mult = match state.active_feature {
                                        Some(idx)
                                            if self.composed.features[idx]
                                                .behavior
                                                .multiplier()
                                                .multiply_coins =>
                                        {
                                            state.current_multiplier
                                        }
                                        _ => 1,
                                    };
                                    collected = Amount(
                                        base_sum
                                            .checked_mul(u64::from(coin_mult))
                                            .ok_or("composed coin collection overflow")?,
                                    );
                                    if let Some(marker) = &action.marker {
                                        let count = marker_count(state, dims, marker);
                                        scaled = Some((collected, count));
                                        collected = Amount(
                                            collected
                                                .0
                                                .checked_mul(u64::from(count))
                                                .ok_or("composed coin collection overflow")?,
                                        );
                                    }
                                    "collect"
                                }
                                ActionKind::Expand => {
                                    for (col, cells) in after.iter_mut().enumerate() {
                                        if let Some(&[_, first_row]) =
                                            work.positions.iter().find(|pos| pos[0] == col)
                                        {
                                            let symbol = &state.grid[col][first_row];
                                            for (row, cell) in cells.iter_mut().enumerate() {
                                                if !state.blocked(dims, [col, row]) {
                                                    cell.clone_from(symbol);
                                                }
                                            }
                                        }
                                    }
                                    "expand"
                                }
                                ActionKind::Lock => {
                                    let values = coin_values.ok_or("missing lock coin values")?;
                                    for (&pos, &draw_seq) in work.slots.iter().zip(drawn) {
                                        let ticket = draw_value(context, draw_seq)?;
                                        let amount = *pick(values, ticket);
                                        state.feature_held |= dims.bit(pos);
                                        state.locked_values.insert(pos, amount);
                                    }
                                    state.locked_this_spin = true;
                                    "lock"
                                }
                            };
                            (op, action.id.as_str())
                        }
                    };

                    let before = std::mem::replace(&mut state.grid, after);
                    let changed: Vec<Position> = dims
                        .positions()
                        .filter(|&[col, row]| before[col][row] != state.grid[col][row])
                        .collect();

                    match work.operation {
                        Operation::Repeat(Repeat::Cascade | Repeat::Respin) => {
                            self.add_accumulated_symbols(state, &work.slots);
                        }
                        Operation::Action(action)
                            if matches!(action.kind, ActionKind::Mystery | ActionKind::Refill) =>
                        {
                            self.add_accumulated_symbols(state, &work.slots);
                        }
                        Operation::Action(action) if action.kind == ActionKind::Expand => {
                            self.add_accumulated_symbols(state, &changed);
                        }
                        _ => {}
                    }

                    let held = held_positions(dims, state.spin_held, state.feature_held);
                    let held_cells = held_cells_list(dims, state.spin_held, state.feature_held);
                    let locked_values = locked_values_list(&state.locked_values);

                    state.stage = if collected.0 > 0 {
                        Stage::CollectCredit {
                            next_action: work.next,
                            transform_seq: sequence,
                            amount: collected,
                        }
                    } else if matches!(work.operation, Operation::Repeat(Repeat::Cascade))
                        && let Some(feat_idx) = state.active_feature
                        && {
                            let mult = self.composed.features[feat_idx].behavior.multiplier();
                            mult.step_on == StepOn::Cascade && mult.increment > 0
                        }
                    {
                        Stage::CascadeMultiplierStep
                    } else {
                        Stage::Action(work.next)
                    };

                    return Ok(Effect::TransformGrid(Box::new(Transformation {
                        action: action_id.to_owned(),
                        operation: op_name,
                        before,
                        after: state.grid.clone(),
                        positions: changed,
                        held,
                        held_cells,
                        locked_values,
                        draw_sequences: work.drawn,
                        collected,
                        subtotal: scaled.map(|(subtotal, _)| subtotal),
                        marker_count: scaled.map(|(_, count)| count),
                        reel_moves: Vec::new(),
                    })));
                }
                Stage::CollectCredit {
                    next_action,
                    transform_seq,
                    amount,
                } => {
                    state.stage = Stage::Action(next_action);
                    return Ok(Effect::Credit {
                        id: format!("grid-{transform_seq}.collection"),
                        amount,
                    });
                }
                Stage::CascadeMultiplierStep => {
                    let feat_idx = state
                        .active_feature
                        .ok_or("missing active feature for cascade multiplier")?;
                    let increment = self.composed.features[feat_idx]
                        .behavior
                        .multiplier()
                        .increment;
                    state.current_multiplier = state
                        .current_multiplier
                        .checked_add(increment)
                        .ok_or("composed multiplier overflow")?;
                    state.stage = Stage::CascadeNextMultiplierSync;
                    return Ok(set_counter(
                        Scope::Feature,
                        CURRENT_MULTIPLIER,
                        state.current_multiplier,
                    ));
                }
                Stage::CascadeNextMultiplierSync => {
                    state.next_multiplier = state.current_multiplier;
                    state.stage = Stage::Action(0);
                    return Ok(set_counter(
                        Scope::Feature,
                        NEXT_MULTIPLIER,
                        state.next_multiplier,
                    ));
                }
                Stage::Evaluate => {
                    let grid_refs: Vec<Vec<Option<&str>>> = state
                        .grid
                        .iter()
                        .map(|col| col.iter().map(|cell| cell.as_deref()).collect())
                        .collect();
                    let mut candidates = mode.win_rules.evaluate_composed(
                        &mode.lines,
                        &mode.awards,
                        dims,
                        self.composed.layout.as_ref(),
                        &grid_refs,
                    );
                    if mode
                        .grid_effects
                        .as_ref()
                        .is_some_and(|cfg| cfg.is_until_no_win() && state.repeats >= cfg.limit)
                        && candidates.iter().any(|win| win.accepted())
                    {
                        return Ok(Effect::GridRepeatLimit);
                    }
                    for candidate in &mut candidates {
                        candidate.id = format!("grid-{sequence}.{}", candidate.id);
                    }
                    state.stage = if mode
                        .grid_effects
                        .as_ref()
                        .is_some_and(|cfg| !cfg.cascade_multipliers().is_empty())
                        && candidates.iter().any(|win| win.accepted())
                    {
                        Stage::BaseCascadeMultiplier { trace: sequence }
                    } else {
                        Stage::Credit {
                            trace: sequence,
                            next: 0,
                        }
                    };
                    return Ok(Effect::EvaluateWinRules { candidates });
                }
                Stage::BaseCascadeMultiplier { trace } => {
                    state.winning_grids += 1;
                    let factor = mode
                        .grid_effects
                        .as_ref()
                        .ok_or("missing base cascade multipliers")?
                        .cascade_multiplier(state.winning_grids);
                    state.stage = Stage::Credit { trace, next: 0 };
                    return Ok(set_counter(Scope::Spin, CASCADE_MULTIPLIER, factor));
                }
                Stage::Credit { trace, next } => {
                    let Payload::WinRulesEvaluated { candidates } =
                        &context.events()[trace].payload
                    else {
                        return Err("missing composed win trace");
                    };
                    for (index, candidate) in candidates
                        .iter()
                        .enumerate()
                        .skip(next)
                        .filter(|(_, win)| win.accepted())
                    {
                        // Feature modes never carry cascade multipliers.
                        let mult = if state.active_feature.is_some() {
                            state.current_multiplier
                        } else {
                            mode.grid_effects
                                .as_ref()
                                .map_or(1, |cfg| cfg.cascade_multiplier(state.winning_grids))
                        };
                        let mut amount = candidate
                            .amount
                            .0
                            .checked_mul(u64::from(mult))
                            .ok_or("composed award overflow")?;
                        if let Some((tiles, trios)) = &mut state.drops {
                            amount = trios.claim(tiles.trio(candidate.positions[0][1]), amount);
                            if amount == 0 {
                                continue;
                            }
                        }
                        state.stage = Stage::Credit {
                            trace,
                            next: index + 1,
                        };
                        return Ok(Effect::Credit {
                            id: candidate.id.clone(),
                            amount: Amount(amount),
                        });
                    }
                    if let Some(grid_cfg) = &mode.grid_effects {
                        match grid_cfg.repeat {
                            Repeat::None => {
                                state.stage = if state.drops.is_some() {
                                    Stage::SymbolLeave
                                } else {
                                    Stage::SpinSettled
                                };
                                if let (Some(shift), Some(stops), ModeSource::Cyclic(strips)) = (
                                    grid_cfg.reel_shift(),
                                    state.shift_stops.take(),
                                    &mode.source,
                                ) {
                                    let reel_moves: Vec<_> = shift
                                        .reels
                                        .iter()
                                        .filter_map(|&reel| {
                                            let stop = stops[reel] as usize;
                                            matching_preceding_stop(
                                                &strips[reel],
                                                stop,
                                                &shift.marker,
                                            )
                                            .map(|final_stop| [reel, stop, final_stop])
                                        })
                                        .collect();
                                    if !reel_moves.is_empty() {
                                        let before = state.grid.clone();
                                        let mut positions = Vec::new();
                                        for &[reel, _, final_stop] in &reel_moves {
                                            let strip = &strips[reel];
                                            for (row, cell) in
                                                state.grid[reel].iter_mut().enumerate()
                                            {
                                                if state.inactive & dims.bit([reel, row]) == 0 {
                                                    *cell = Some(
                                                        strip[(final_stop + row) % strip.len()]
                                                            .clone(),
                                                    );
                                                    positions.push([reel, row]);
                                                }
                                            }
                                        }
                                        state.stage = Stage::Evaluate;
                                        return Ok(Effect::TransformGrid(Box::new(
                                            Transformation {
                                                action: "reel-shift".to_owned(),
                                                operation: "reel-shift",
                                                before,
                                                after: state.grid.clone(),
                                                positions,
                                                held: Vec::new(),
                                                held_cells: Vec::new(),
                                                locked_values: Vec::new(),
                                                draw_sequences: Vec::new(),
                                                collected: Amount(0),
                                                subtotal: None,
                                                marker_count: None,
                                                reel_moves,
                                            },
                                        )));
                                    }
                                }
                            }
                            Repeat::Cascade => {
                                let mut remove_mask = 0_u64;
                                for winner in candidates.iter().filter(|win| win.accepted()) {
                                    for &pos in &winner.positions {
                                        remove_mask |= dims.bit(pos);
                                    }
                                }
                                let barriers = state.blocked_mask();
                                let selected: Vec<Position> = dims
                                    .positions()
                                    .filter(|&pos| {
                                        let bit = dims.bit(pos);
                                        remove_mask & bit != 0 && barriers & bit == 0
                                    })
                                    .collect();
                                if selected.is_empty() || state.repeats >= grid_cfg.limit {
                                    // Reaching grid_effects.limit settles cleanly in v8.
                                    state.stage = Stage::SpinSettled;
                                } else {
                                    state.repeats += 1;
                                    let mut preview = state.grid.clone();
                                    for &[col, row] in &selected {
                                        preview[col][row] = None;
                                    }
                                    drop_symbols(&mut preview, barriers, dims);
                                    let slots: Vec<Position> = dims
                                        .positions()
                                        .filter(|&pos @ [col, row]| {
                                            barriers & dims.bit(pos) == 0
                                                && preview[col][row].is_none()
                                        })
                                        .collect();
                                    state.stage = Stage::Work(Work {
                                        operation: Operation::Repeat(Repeat::Cascade),
                                        positions: selected,
                                        slots,
                                        has_random_draw: false,
                                        drawn: Vec::new(),
                                        next: 0,
                                    });
                                }
                            }
                            Repeat::Respin => {
                                let selected: Vec<Position> = dims
                                    .positions()
                                    .filter(|&pos| !state.blocked(dims, pos))
                                    .collect();
                                if selected.is_empty() || state.repeats >= grid_cfg.limit {
                                    state.stage = Stage::SpinSettled;
                                } else {
                                    state.repeats += 1;
                                    state.stage = Stage::Work(Work {
                                        operation: Operation::Repeat(Repeat::Respin),
                                        slots: selected.clone(),
                                        positions: selected,
                                        has_random_draw: false,
                                        drawn: Vec::new(),
                                        next: 0,
                                    });
                                }
                            }
                        }
                    } else {
                        state.stage = Stage::SpinSettled;
                    }
                }
                Stage::SymbolLeave => {
                    let drops = mode
                        .grid_effects
                        .as_ref()
                        .and_then(|cfg| cfg.symbol_drops())
                        .ok_or("missing symbol drop settings")?;
                    let Some(leaving) =
                        Leaving::find(dims, drops.only_when_collected(), |reel, row| {
                            match state.grid[reel][row].as_deref() {
                                Some(symbol) if symbol == drops.collector => Cell::Collector,
                                symbol => symbol
                                    .and_then(|symbol| drops.value(symbol))
                                    .map_or(Cell::Staying, |value| Cell::Value(value.0)),
                            }
                        })
                    else {
                        state.stage = Stage::SpinSettled;
                        continue;
                    };
                    let before = state.grid.clone();
                    let positions: Vec<Position> = dims
                        .positions()
                        .filter(|&[reel, row]| leaving.removed[reel] & (1 << row) != 0)
                        .collect();
                    for &[reel, row] in &positions {
                        state.grid[reel][row] = None;
                    }
                    let amount = Amount(leaving.collected());
                    let removed = leaving.removed;
                    state.stage = if amount.0 > 0 {
                        Stage::SymbolCollect {
                            transform_seq: sequence,
                            amount,
                            removed,
                        }
                    } else {
                        Stage::SymbolFall { removed }
                    };
                    return Ok(Effect::TransformGrid(Box::new(Transformation {
                        action: "symbol-leave".to_owned(),
                        operation: "symbol-leave",
                        before,
                        after: state.grid.clone(),
                        positions,
                        held: Vec::new(),
                        held_cells: Vec::new(),
                        locked_values: Vec::new(),
                        draw_sequences: Vec::new(),
                        collected: amount,
                        subtotal: Some(Amount(leaving.subtotal)),
                        marker_count: Some(leaving.collectors),
                        reel_moves: Vec::new(),
                    })));
                }
                Stage::SymbolCollect {
                    transform_seq,
                    amount,
                    removed,
                } => {
                    state.stage = Stage::SymbolFall { removed };
                    return Ok(Effect::Credit {
                        id: format!("grid-{transform_seq}.collection"),
                        amount,
                    });
                }
                Stage::SymbolFall { removed } => {
                    let ModeSource::Cyclic(strips) = &mode.source else {
                        return Err("symbol drops require cyclic strips");
                    };
                    let (tiles, _) = state.drops.as_mut().ok_or("missing symbol drop tiles")?;
                    let before = state.grid.clone();
                    let mut reel_moves = Vec::new();
                    for (reel, strip) in strips.iter().enumerate() {
                        if let Some([previous, top]) = tiles.fall(reel, removed[reel], strip.len())
                        {
                            reel_moves.push([reel, previous, top]);
                            for (row, cell) in state.grid[reel].iter_mut().enumerate() {
                                *cell = Some(strip[tiles.stop(reel, row)].clone());
                            }
                        }
                    }
                    let positions: Vec<Position> = dims
                        .positions()
                        .filter(|&[reel, row]| before[reel][row] != state.grid[reel][row])
                        .collect();
                    state.stage = Stage::Evaluate;
                    return Ok(Effect::TransformGrid(Box::new(Transformation {
                        action: "symbol-fall".to_owned(),
                        operation: "symbol-fall",
                        before,
                        after: state.grid.clone(),
                        positions,
                        held: Vec::new(),
                        held_cells: Vec::new(),
                        locked_values: Vec::new(),
                        draw_sequences: Vec::new(),
                        collected: Amount(0),
                        subtotal: None,
                        marker_count: None,
                        reel_moves,
                    })));
                }
                Stage::SpinSettled => {
                    if let Some(feat_idx) = state.active_feature {
                        let mult = self.composed.features[feat_idx].behavior.multiplier();
                        if mult.step_on == StepOn::Spin && mult.increment > 0 {
                            state.next_multiplier = state
                                .next_multiplier
                                .checked_add(mult.increment)
                                .ok_or("composed multiplier overflow")?;
                            state.stage = Stage::FeatureRetriggerCheck;
                            return Ok(set_counter(
                                Scope::Feature,
                                NEXT_MULTIPLIER,
                                state.next_multiplier,
                            ));
                        }
                        state.stage = Stage::FeatureRetriggerCheck;
                    } else {
                        state.base_settled_grid = Some(state.grid.clone());
                        for (idx, feature) in self.composed.features.iter().enumerate() {
                            let count = match feature.trigger.timing {
                                TriggerTiming::Initial => state.base_initial_counts[idx],
                                TriggerTiming::Settled => count_symbol(
                                    &state.grid,
                                    dims,
                                    state.inactive,
                                    0,
                                    &feature.trigger.symbol_id,
                                ),
                                TriggerTiming::Accumulated => state.base_accumulated_counts[idx],
                            };
                            let forced_entry = self.forced.as_ref().is_some_and(|opts| {
                                opts.force_enter_features
                                    .iter()
                                    .any(|mode_id| mode_id == &feature.mode_id)
                            });
                            if forced_entry || count >= feature.trigger.entry_threshold {
                                state.pending_features.push_back(idx);
                            }
                        }
                        state.stage = Stage::NextFeature;
                    }
                }
                Stage::FeatureRetriggerCheck => {
                    let feat_idx = state
                        .active_feature
                        .ok_or("missing active feature for retrigger check")?;
                    let feature = &self.composed.features[feat_idx];
                    match feature.behavior {
                        FeatureBehavior::SymbolConversion { .. } => {
                            state.stage = Stage::FeatureConsume;
                        }
                        FeatureBehavior::Additive {
                            retrigger_threshold,
                            retrigger_spins,
                            ..
                        } => {
                            let count = match feature.trigger.timing {
                                TriggerTiming::Initial => state.feature_initial_count,
                                TriggerTiming::Settled => count_symbol(
                                    &state.grid,
                                    dims,
                                    state.inactive,
                                    state.spin_start_feature_held,
                                    &feature.trigger.symbol_id,
                                ),
                                TriggerTiming::Accumulated => state.feature_accumulated_count,
                            };
                            let retriggered = if self
                                .forced
                                .as_ref()
                                .is_some_and(|opts| opts.force_final_spin_retrigger)
                            {
                                state.spins_remaining == 0
                                    && !std::mem::replace(&mut state.forced_retriggered, true)
                            } else {
                                count >= retrigger_threshold
                            };
                            if retriggered {
                                state.spins_remaining = state
                                    .spins_remaining
                                    .checked_add(retrigger_spins)
                                    .ok_or("composed feature spins overflow")?;
                                state.stage = Stage::FeatureConsume;
                                return Ok(set_counter(
                                    Scope::Feature,
                                    REMAINING,
                                    state.spins_remaining,
                                ));
                            }
                            state.stage = Stage::FeatureConsume;
                        }
                        FeatureBehavior::Reset { initial_spins, .. } => {
                            if state.all_active_held() {
                                if state.spins_remaining != 0 {
                                    state.spins_remaining = 0;
                                    state.stage = Stage::FeatureSettleBonus;
                                    return Ok(set_counter(Scope::Feature, REMAINING, 0));
                                }
                                state.stage = Stage::FeatureSettleBonus;
                            } else if state.locked_this_spin {
                                state.spins_remaining = initial_spins;
                                state.stage = Stage::FeatureConsume;
                                return Ok(set_counter(
                                    Scope::Feature,
                                    REMAINING,
                                    state.spins_remaining,
                                ));
                            } else {
                                state.stage = Stage::FeatureConsume;
                            }
                        }
                    }
                }
                Stage::FeatureConsume => {
                    if let Some(next_remaining) = state.spins_remaining.checked_sub(1) {
                        state.spins_remaining = next_remaining;
                        state.stage = Stage::SpinStart;
                        return Ok(set_counter(
                            Scope::Feature,
                            REMAINING,
                            state.spins_remaining,
                        ));
                    }
                    if state
                        .active_feature
                        .is_some_and(|idx| self.composed.features[idx].behavior.is_reset())
                    {
                        state.stage = Stage::FeatureSettleBonus;
                        continue;
                    }
                    state.clear_feature_state();
                    state.stage = Stage::NextFeature;
                    return Ok(Effect::ExitFeature);
                }
                Stage::ResetEarlyExit => {
                    state.spins_remaining = 0;
                    state.stage = Stage::FeatureSettleBonus;
                    return Ok(set_counter(Scope::Feature, REMAINING, 0));
                }
                Stage::FeatureSettleBonus => {
                    let feat_idx = state
                        .active_feature
                        .ok_or("missing active feature for settlement")?;
                    let FeatureBehavior::Reset {
                        full_grid_bonus,
                        multiplier,
                        ..
                    } = self.composed.features[feat_idx].behavior
                    else {
                        return Err("unexpected bonus settlement for non-reset feature");
                    };
                    let coins = locked_values_list(&state.locked_values);
                    state.stage = Stage::FeatureSettleCoins { coins, next: 0 };
                    if state.all_active_held()
                        && let Some(bonus) = full_grid_bonus
                    {
                        let coin_mult = if multiplier.multiply_coins {
                            state.current_multiplier
                        } else {
                            1
                        };
                        let amount = bonus
                            .0
                            .checked_mul(u64::from(coin_mult))
                            .ok_or("composed full-grid bonus overflow")?;
                        return Ok(Effect::Credit {
                            id: format!("feat-{}-full-grid", state.feature_entry_seq),
                            amount: Amount(amount),
                        });
                    }
                }
                Stage::FeatureSettleCoins { coins, next } => {
                    if let Some(&([col, row], coin_value)) = coins.get(next) {
                        let feat_idx = state
                            .active_feature
                            .ok_or("missing active feature for coin settlement")?;
                        let mult = self.composed.features[feat_idx].behavior.multiplier();
                        let coin_mult = if mult.multiply_coins {
                            state.current_multiplier
                        } else {
                            1
                        };
                        let amount = coin_value
                            .0
                            .checked_mul(u64::from(coin_mult))
                            .ok_or("composed coin settlement overflow")?;
                        let entry_seq = state.feature_entry_seq;
                        state.stage = Stage::FeatureSettleCoins {
                            coins,
                            next: next + 1,
                        };
                        return Ok(Effect::Credit {
                            id: format!("feat-{entry_seq}-lock-{col}-{row}"),
                            amount: Amount(amount),
                        });
                    }
                    state.clear_feature_state();
                    state.stage = Stage::NextFeature;
                    return Ok(Effect::ExitFeature);
                }
                Stage::NextFeature => {
                    if let Some(feat_idx) = state.pending_features.pop_front() {
                        let feature = &self.composed.features[feat_idx];
                        let initial_spins = feature.behavior.initial_spins();
                        let multiplier = feature.behavior.multiplier();
                        state.clear_feature_state();
                        state.active_feature = Some(feat_idx);
                        state.feature_entry_seq = sequence;
                        state.spins_remaining = initial_spins;
                        state.current_multiplier = multiplier.initial;
                        state.next_multiplier = multiplier.initial;
                        state.grid = vec![vec![None; dims.rows]; dims.reels];
                        state.stage = Stage::FeatureInit(0);
                        return Ok(Effect::EnterFeature {
                            mode: feature.mode_id.clone(),
                        });
                    }
                    return Ok(Effect::Finish);
                }
                Stage::FeatureInit(step) => {
                    let feat_idx = state
                        .active_feature
                        .ok_or("missing active feature during initialization")?;
                    let feature = &self.composed.features[feat_idx];
                    match step {
                        0 => {
                            state.stage = Stage::FeatureInit(1);
                            return Ok(set_counter(
                                Scope::Feature,
                                REMAINING,
                                state.spins_remaining,
                            ));
                        }
                        1 => {
                            state.stage = Stage::FeatureInit(2);
                            let mode_label = match feature.behavior {
                                FeatureBehavior::Additive { .. } => "additive",
                                FeatureBehavior::Reset { .. } => "reset",
                                FeatureBehavior::SymbolConversion { .. } => "symbol-conversion",
                            };
                            return Ok(set_text(Scope::Feature, COUNTER_MODE, mode_label));
                        }
                        2 => {
                            state.stage = Stage::FeatureInit(3);
                            return Ok(set_counter(
                                Scope::Feature,
                                NEXT_MULTIPLIER,
                                state.next_multiplier,
                            ));
                        }
                        _ => {
                            state.stage = match feature.behavior {
                                FeatureBehavior::Reset {
                                    carry_trigger_holds: true,
                                    ..
                                } => {
                                    if self.composed.is_buy_bonus() {
                                        let pool: Vec<Position> = dims
                                            .positions()
                                            .filter(|&pos| state.inactive & dims.bit(pos) == 0)
                                            .collect();
                                        let count = feature.trigger.entry_threshold;
                                        if count == 0 {
                                            Stage::FeatureConsume
                                        } else {
                                            Stage::BuySeed {
                                                pool,
                                                next: 0,
                                                count,
                                            }
                                        }
                                    } else {
                                        let frozen = match feature.trigger.timing {
                                            TriggerTiming::Initial => state
                                                .base_initial_grid
                                                .as_ref()
                                                .ok_or("missing frozen base initial grid")?,
                                            TriggerTiming::Settled => state
                                                .base_settled_grid
                                                .as_ref()
                                                .ok_or("missing frozen base settled grid")?,
                                            TriggerTiming::Accumulated => {
                                                return Err(
                                                    "carryTriggerHolds cannot use accumulated trigger timing",
                                                );
                                            }
                                        };
                                        let trigger_sym = feature.trigger.symbol_id.as_str();
                                        let carried: Vec<Position> = dims
                                            .positions()
                                            .filter(|&pos @ [col, row]| {
                                                state.inactive & dims.bit(pos) == 0
                                                    && frozen[col][row].as_deref()
                                                        == Some(trigger_sym)
                                            })
                                            .collect();
                                        if carried.is_empty() {
                                            Stage::FeatureConsume
                                        } else {
                                            Stage::CarryLock {
                                                positions: carried,
                                                drawn: Vec::new(),
                                            }
                                        }
                                    }
                                }
                                FeatureBehavior::SymbolConversion { .. } => Stage::ConversionInit,
                                _ => Stage::FeatureConsume,
                            };
                            return Ok(set_counter(
                                Scope::Feature,
                                CURRENT_MULTIPLIER,
                                state.current_multiplier,
                            ));
                        }
                    }
                }
                Stage::BuySeed {
                    mut pool,
                    next,
                    count,
                } => {
                    if next > 0 {
                        let i = next - 1;
                        let offset = draw_value(context, sequence - 1)? as usize;
                        let pick = i + offset;
                        if pick >= pool.len() {
                            return Err("invalid buy seed draw index");
                        }
                        pool.swap(i, pick);
                    }
                    if next < count {
                        let remaining = pool
                            .len()
                            .checked_sub(next)
                            .ok_or("invalid buy seed pool size")?;
                        let bound = NonZeroU32::new(remaining as u32)
                            .ok_or("invalid buy seed draw bound")?;
                        state.stage = Stage::BuySeed {
                            pool,
                            next: next + 1,
                            count,
                        };
                        return Ok(Effect::Draw {
                            id: format!("buy-seed-{next}"),
                            bound,
                        });
                    }
                    let mut selected = pool[..count].to_vec();
                    selected.sort_unstable();
                    state.stage = Stage::CarryLock {
                        positions: selected,
                        drawn: Vec::new(),
                    };
                }
                Stage::CarryLock {
                    positions,
                    mut drawn,
                } => {
                    let feat_idx = state
                        .active_feature
                        .ok_or("missing active feature for carry-lock")?;
                    let lock_values = mode
                        .grid_effects
                        .as_ref()
                        .and_then(|cfg| cfg.lock_values())
                        .ok_or("missing lock action values for carry-lock")?;
                    if let Some(&[col, row]) = positions.get(drawn.len()) {
                        let bound = weight_bound(lock_values);
                        let entry_seq = state.feature_entry_seq;
                        drawn.push(sequence);
                        state.stage = Stage::CarryLock { positions, drawn };
                        return Ok(Effect::Draw {
                            id: format!("carry-{entry_seq}-{col}-{row}"),
                            bound,
                        });
                    }
                    let before = vec![vec![None; dims.rows]; dims.reels];
                    let mut after = vec![vec![None; dims.rows]; dims.reels];
                    let trigger_sym = &self.composed.features[feat_idx].trigger.symbol_id;
                    for (&pos @ [col, row], &draw_seq) in positions.iter().zip(&drawn) {
                        let ticket = draw_value(context, draw_seq)?;
                        let amount = *pick(lock_values, ticket);
                        after[col][row] = Some(trigger_sym.clone());
                        state.feature_held |= dims.bit(pos);
                        state.locked_values.insert(pos, amount);
                    }
                    state.grid = after.clone();
                    let held = held_positions(dims, state.spin_held, state.feature_held);
                    let held_cells = held_cells_list(dims, state.spin_held, state.feature_held);
                    let locked_values = locked_values_list(&state.locked_values);
                    state.stage = if state.all_active_held() {
                        Stage::ResetEarlyExit
                    } else {
                        Stage::FeatureConsume
                    };
                    return Ok(Effect::TransformGrid(Box::new(Transformation {
                        action: "carry-lock".to_owned(),
                        operation: "carry-lock",
                        before,
                        after,
                        positions,
                        held,
                        held_cells,
                        locked_values,
                        draw_sequences: drawn,
                        collected: Amount(0),
                        subtotal: None,
                        marker_count: None,
                        reel_moves: Vec::new(),
                    })));
                }
            }
        }
    }
}

impl Evaluation for ComposedRound<'_> {
    fn version(&self) -> u32 {
        EVALUATOR_VERSION
    }

    fn step(&self, context: &Context<'_>) -> Result<Option<Effect>, &'static str> {
        self.advance(&mut self.state.borrow_mut(), context)
            .map(Some)
    }

    fn round_counter_state(&self) -> Option<RoundCounterState> {
        self.state.borrow().round_counter_state
    }
}
