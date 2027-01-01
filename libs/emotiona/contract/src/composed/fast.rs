use super::{
    CONVERSION_MAX_PROGRESS, CONVERSION_STAGE_MARKERS, CONVERSION_STAGE_SPINS, CONVERSION_STAGES,
    ComposedModeDefinition, FeatureBehavior, GridDimensions, HoldScope, MAX_CELLS, MAX_FEATURES,
    MAX_REELS, MAX_STEPS_V8, ModeSource, MultiplierConfig, Resolved, StepOn, TriggerTiming,
    drops::{Cell, Leaving, Tiles, Trios},
    play,
};
use crate::{
    Amount,
    grid_effects::{ActionKind, Repeat, Selection, cascade_multiplier, matching_preceding_stop},
    maximum_return::{FastRoundOutcome, PolicyKind, RoundAward},
    resolution::ResolvedSnapshot,
    round::{Payload, RoundError, Rules},
    stream::{DrawStream, Seed},
    win_rules::fast::{EMPTY_SYM, FastWin, FastWinRules},
};
use std::{collections::HashMap, num::NonZeroU32};

const FALLBACK_STEP_MARGIN: u32 = 256;

#[derive(Debug)]
enum WeightedTable<T: Copy> {
    Direct {
        bound: NonZeroU32,
        entries: Vec<T>,
    },
    Cumulative {
        bound: NonZeroU32,
        entries: Vec<(u32, T)>,
    },
}

impl<T: Copy> WeightedTable<T> {
    fn from_pairs(pairs: &[(T, u32)]) -> Self {
        let total: u32 = pairs.iter().map(|&(_, w)| w).sum();
        let bound = NonZeroU32::new(total).expect("validated non-zero distribution");
        if total <= 4096 {
            let mut entries = Vec::with_capacity(total as usize);
            for &(value, weight) in pairs {
                for _ in 0..weight {
                    entries.push(value);
                }
            }
            Self::Direct { bound, entries }
        } else {
            let mut entries = Vec::with_capacity(pairs.len());
            let mut acc = 0_u32;
            for &(value, weight) in pairs {
                acc += weight;
                entries.push((acc, value));
            }
            Self::Cumulative { bound, entries }
        }
    }

    #[inline]
    fn bound(&self) -> NonZeroU32 {
        match self {
            Self::Direct { bound, .. } | Self::Cumulative { bound, .. } => *bound,
        }
    }

    #[inline]
    fn pick(&self, ticket: u32) -> T {
        match self {
            Self::Direct { entries, .. } => entries[ticket as usize],
            Self::Cumulative { entries, .. } => {
                let idx = entries.partition_point(|&(cum, _)| cum <= ticket);
                entries[idx].1
            }
        }
    }
}

#[derive(Debug)]
enum FastSource {
    Cyclic {
        strips: Vec<Vec<u16>>,
        bounds: Vec<NonZeroU32>,
    },
    Independent(WeightedTable<u16>),
}

#[derive(Clone, Copy, Debug)]
enum FastSelection {
    All,
    Symbol(u16),
    Position(u8),
    Random,
}

#[derive(Debug)]
struct FastAction {
    kind: ActionKind,
    select: FastSelection,
    values: Option<WeightedTable<u64>>,
    scope: HoldScope,
    marker: Option<u16>,
}

#[derive(Debug)]
struct FastGridEffects {
    repeat: Repeat,
    limit: u8,
    until_no_win: bool,
    cascade_multipliers: Vec<u32>,
    refill: Option<WeightedTable<u16>>,
    actions: Vec<FastAction>,
    reel_shift: Option<(u16, Vec<usize>)>,
    symbol_drops: Option<FastSymbolDrops>,
}

#[derive(Debug)]
struct FastSymbolDrops {
    collector: u16,
    /// Value of each value symbol by its global ID.
    values: Vec<(u16, u64)>,
    only_when_collected: bool,
}

#[derive(Debug)]
struct FastMode {
    source: FastSource,
    win_rules: FastWinRules,
    grid_effects: Option<FastGridEffects>,
}

#[derive(Clone, Copy, Debug)]
enum FastFeatureBehavior {
    Additive {
        retrigger_threshold: usize,
        retrigger_spins: u32,
    },
    Reset {
        carry_trigger_holds: bool,
        full_grid_bonus: Option<u64>,
        lock_action_index: usize,
    },
    SymbolConversion {
        sources: [u16; CONVERSION_STAGES as usize],
        destination: u16,
    },
}

/// Collected markers of one conversion feature and the spins its latest stages
/// added.
#[derive(Clone, Copy, Debug, Default)]
struct FastConversion {
    progress: u32,
    added_spins: u32,
}

#[derive(Clone, Copy, Debug)]
struct FastFeature {
    trigger_sym: u16,
    entry_threshold: usize,
    timing: TriggerTiming,
    initial_spins: u32,
    multiplier: MultiplierConfig,
    behavior: FastFeatureBehavior,
}

#[derive(Debug)]
pub(crate) struct FastComposed {
    dimensions: GridDimensions,
    inactive_mask: u64,
    active_mask: u64,
    global_symbols: Vec<String>,
    base: FastMode,
    /// Aligned 1-to-1 with `Resolved.features` (already sorted in canonical priority order).
    feature_modes: Vec<FastMode>,
    /// Index into `Resolved.feature_modes` for fallback `evaluate_composed` access.
    feature_mode_indices: Vec<usize>,
    features: Vec<FastFeature>,
    has_carry_reset: bool,
    is_buy_bonus: bool,
}

impl FastComposed {
    pub(crate) fn compile(resolved: &Resolved) -> Self {
        let dims = resolved.dimensions;
        let mut inactive_mask = 0_u64;
        let mut active_mask = 0_u64;
        for pos in dims.positions() {
            let bit = dims.bit(pos);
            if resolved.layout.as_ref().is_none_or(|l| l.is_active(pos)) {
                active_mask |= bit;
            } else {
                inactive_mask |= bit;
            }
        }

        // Collect all symbols in sorted lexical order so u16 comparison == &str lexical order.
        let mut global_symbols: Vec<String> = resolved.base.symbols.clone();
        for mode in &resolved.feature_modes {
            global_symbols.extend(mode.symbols.iter().cloned());
        }
        global_symbols.sort_unstable();
        global_symbols.dedup();

        let sym_to_id: HashMap<&str, u16> = global_symbols
            .iter()
            .enumerate()
            .map(|(i, s)| (s.as_str(), i as u16))
            .collect();
        let num_syms = global_symbols.len();

        let compile_mode = |mode: &ComposedModeDefinition| -> FastMode {
            let source = match &mode.source {
                ModeSource::Cyclic(strips) => {
                    let compiled_strips: Vec<Vec<u16>> = strips
                        .iter()
                        .map(|strip| strip.iter().map(|s| sym_to_id[s.as_str()]).collect())
                        .collect();
                    let bounds: Vec<NonZeroU32> = compiled_strips
                        .iter()
                        .map(|s| NonZeroU32::new(s.len() as u32).expect("validated strip"))
                        .collect();
                    FastSource::Cyclic {
                        strips: compiled_strips,
                        bounds,
                    }
                }
                ModeSource::Independent(weights) => {
                    let pairs: Vec<(u16, u32)> = weights
                        .iter()
                        .map(|(s, w)| (sym_to_id[s.as_str()], *w))
                        .collect();
                    FastSource::Independent(WeightedTable::from_pairs(&pairs))
                }
            };
            let win_rules = FastWinRules::compile(
                &mode.win_rules,
                &mode.lines,
                &mode.awards,
                dims,
                resolved.layout.as_ref(),
                &sym_to_id,
                num_syms,
            );
            let grid_effects = mode.grid_effects.as_ref().map(|cfg| {
                let refill = (!cfg.refill.is_empty()).then(|| {
                    let pairs: Vec<(u16, u32)> = cfg
                        .refill
                        .iter()
                        .map(|(s, w)| (sym_to_id[s.as_str()], *w))
                        .collect();
                    WeightedTable::from_pairs(&pairs)
                });
                let actions = cfg
                    .actions
                    .iter()
                    .map(|action| {
                        let select = match &action.select {
                            Selection::All => FastSelection::All,
                            Selection::Random => FastSelection::Random,
                            Selection::Symbol { id } => {
                                FastSelection::Symbol(sym_to_id[id.as_str()])
                            }
                            Selection::Position { column, row } => {
                                FastSelection::Position((*column * dims.rows + *row) as u8)
                            }
                        };
                        let values = action.values.as_ref().map(|vals| {
                            let pairs: Vec<(u64, u32)> =
                                vals.iter().map(|(amt, w)| (amt.0, *w)).collect();
                            WeightedTable::from_pairs(&pairs)
                        });
                        FastAction {
                            kind: action.kind,
                            select,
                            values,
                            scope: action.scope.unwrap_or(HoldScope::Spin),
                            marker: action
                                .marker
                                .as_ref()
                                .map(|marker| sym_to_id[marker.as_str()]),
                        }
                    })
                    .collect();
                FastGridEffects {
                    repeat: cfg.repeat,
                    limit: cfg.limit,
                    until_no_win: cfg.is_until_no_win(),
                    cascade_multipliers: cfg.cascade_multipliers().to_vec(),
                    refill,
                    actions,
                    reel_shift: cfg
                        .reel_shift()
                        .map(|shift| (sym_to_id[shift.marker.as_str()], shift.reels.clone())),
                    symbol_drops: cfg.symbol_drops().map(|drops| FastSymbolDrops {
                        collector: sym_to_id[drops.collector.as_str()],
                        values: drops
                            .values
                            .iter()
                            .map(|(symbol, amount)| (sym_to_id[symbol.as_str()], amount.0))
                            .collect(),
                        only_when_collected: drops.only_when_collected(),
                    }),
                }
            });
            FastMode {
                source,
                win_rules,
                grid_effects,
            }
        };

        let base = compile_mode(&resolved.base);
        let has_carry_reset = resolved.features.iter().any(|f| {
            matches!(
                f.behavior,
                FeatureBehavior::Reset {
                    carry_trigger_holds: true,
                    ..
                }
            )
        });
        let mut feature_modes = Vec::with_capacity(resolved.features.len());
        let mut feature_mode_indices = Vec::with_capacity(resolved.features.len());
        let mut features = Vec::with_capacity(resolved.features.len());
        for feat in &resolved.features {
            let mode_idx = resolved
                .feature_modes
                .iter()
                .position(|m| m.mode_id == feat.mode_id)
                .expect("validated feature mode");
            feature_mode_indices.push(mode_idx);
            let compiled_mode = compile_mode(&resolved.feature_modes[mode_idx]);
            let initial_spins = feat.behavior.initial_spins();
            let multiplier = feat.behavior.multiplier();
            let behavior = match &feat.behavior {
                FeatureBehavior::Additive {
                    retrigger_threshold,
                    retrigger_spins,
                    ..
                } => FastFeatureBehavior::Additive {
                    retrigger_threshold: *retrigger_threshold,
                    retrigger_spins: *retrigger_spins,
                },
                FeatureBehavior::SymbolConversion {
                    sources,
                    destination,
                } => FastFeatureBehavior::SymbolConversion {
                    sources: std::array::from_fn(|stage| sym_to_id[sources[stage].as_str()]),
                    destination: sym_to_id[destination.as_str()],
                },
                FeatureBehavior::Reset {
                    carry_trigger_holds,
                    full_grid_bonus,
                    ..
                } => {
                    let lock_action_index = compiled_mode
                        .grid_effects
                        .as_ref()
                        .and_then(|cfg| {
                            cfg.actions
                                .iter()
                                .position(|action| action.kind == ActionKind::Lock)
                        })
                        .expect("validated Reset feature has unique lock action");
                    FastFeatureBehavior::Reset {
                        carry_trigger_holds: *carry_trigger_holds,
                        full_grid_bonus: full_grid_bonus.map(|amt| amt.0),
                        lock_action_index,
                    }
                }
            };
            feature_modes.push(compiled_mode);
            features.push(FastFeature {
                trigger_sym: sym_to_id[feat.trigger.symbol_id.as_str()],
                entry_threshold: feat.trigger.entry_threshold,
                timing: feat.trigger.timing,
                initial_spins,
                multiplier,
                behavior,
            });
        }

        Self {
            dimensions: dims,
            inactive_mask,
            active_mask,
            global_symbols,
            base,
            feature_modes,
            feature_mode_indices,
            features,
            has_carry_reset,
            is_buy_bonus: resolved.is_buy_bonus(),
        }
    }
    pub(crate) fn dimensions(&self) -> GridDimensions {
        self.dimensions
    }

    pub(crate) fn active_mask(&self) -> u64 {
        self.active_mask
    }

    pub(crate) fn inactive_mask(&self) -> u64 {
        self.inactive_mask
    }

    pub(crate) fn symbol_id(&self, name: &str) -> Option<u16> {
        self.global_symbols
            .binary_search_by(|s| s.as_str().cmp(name))
            .ok()
            .map(|idx| idx as u16)
    }

    pub(crate) fn base_cyclic_strips(&self) -> Option<(&[Vec<u16>], &[NonZeroU32])> {
        match &self.base.source {
            FastSource::Cyclic { strips, bounds } => Some((strips.as_slice(), bounds.as_slice())),
            FastSource::Independent(_) => None,
        }
    }

    pub(crate) fn evaluate_base_grid(
        &self,
        resolved: &Resolved,
        grid: &[u16; MAX_CELLS],
        scratch_wins: &mut Vec<FastWin>,
    ) -> Result<u64, &'static str> {
        self.base.win_rules.evaluate(
            grid,
            &resolved.base.win_rules,
            &resolved.base.lines,
            &resolved.base.awards,
            resolved.layout.as_ref(),
            &self.global_symbols,
            scratch_wins,
        );
        let mut total = 0_u128;
        for win in scratch_wins.iter() {
            total += u128::from(win.amount);
        }
        u64::try_from(total).map_err(|_| "composed award overflow")
    }
}

/// Fast policy-aware `Evaluator 8` execution matching [`crate::round::play_resolved_round`]
/// bit-for-bit across all four `MaximumReturnPolicy` modes without event ledger allocations.
pub fn fast_outcome(
    snapshot: &ResolvedSnapshot,
    seed: Seed,
    cap: Amount,
) -> Result<FastRoundOutcome, RoundError> {
    fast_outcome_with_draws(snapshot, seed, cap).map(|(outcome, _)| outcome)
}

/// Same as [`fast_outcome`], also returning the exact RNG draw count consumed by the round.
pub fn fast_outcome_with_draws(
    snapshot: &ResolvedSnapshot,
    seed: Seed,
    cap: Amount,
) -> Result<(FastRoundOutcome, u64), RoundError> {
    if cap.0 == 0 {
        return Err(RoundError::InvalidRules);
    }
    let resolved = snapshot
        .composed()
        .ok_or(RoundError::UnsupportedEvaluatorVersion)?;
    if resolved.has_round_counter() {
        return Err(RoundError::InvalidState);
    }
    let fast = resolved.fast();

    let policy = snapshot.maximum_return_policy();
    let stop_at_cap = policy.is_none();
    let apply_cap = matches!(
        policy.map(|p| p.kind),
        None | Some(PolicyKind::CappedContinuation)
    );
    let cap_u128 = u128::from(cap.0);

    let mut stream =
        DrawStream::new(snapshot.stream_version(), seed).map_err(RoundError::Stream)?;
    let mut draws = 0_u64;
    let mut scratch_wins: Vec<FastWin> = Vec::new();

    let fallback = || -> Result<(FastRoundOutcome, u64), RoundError> {
        let round = play(
            snapshot,
            seed,
            Rules {
                step_limit: MAX_STEPS_V8,
                cap: Some(cap),
            },
            None,
        )?;
        let draw_count = round
            .events()
            .iter()
            .filter(|e| matches!(e.payload, Payload::Drawn { .. }))
            .count() as u64;
        let outcome = match round.maximum_return() {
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
        };
        Ok((outcome, draw_count))
    };

    if fast.is_buy_bonus {
        let empty_base = FastBaseSpin {
            raw_award: 0,
            credited_award: 0,
            hit_hard_cap: false,
            steps: 0,
            trigger_mask: 1_u8,
            initial_grid: [EMPTY_SYM; MAX_CELLS],
            settled_grid: [EMPTY_SYM; MAX_CELLS],
        };
        return match run_triggered_features_fast(
            fast,
            resolved,
            policy,
            cap_u128,
            stop_at_cap,
            apply_cap,
            1_u8,
            &empty_base,
            true,
            &mut stream,
            &mut draws,
            &mut scratch_wins,
        )? {
            FastFeatureRun::Complete(outcome) => Ok((outcome, draws)),
            FastFeatureRun::StepMarginFallback => fallback(),
        };
    }

    let base_state = match run_base_spin_fast(
        fast,
        resolved,
        cap_u128,
        stop_at_cap,
        apply_cap,
        &mut stream,
        &mut draws,
        &mut scratch_wins,
    )? {
        FastBaseRun::Complete(state) => state,
        FastBaseRun::StepMarginFallback => return fallback(),
    };

    if base_state.hit_hard_cap {
        return Ok((
            FastRoundOutcome {
                raw_award: RoundAward(base_state.credited_award),
                credited_award: RoundAward(base_state.credited_award),
                pool_eligible: true,
            },
            draws,
        ));
    }

    match run_triggered_features_fast(
        fast,
        resolved,
        policy,
        cap_u128,
        stop_at_cap,
        apply_cap,
        base_state.trigger_mask,
        &base_state,
        false,
        &mut stream,
        &mut draws,
        &mut scratch_wins,
    )? {
        FastFeatureRun::Complete(outcome) => Ok((outcome, draws)),
        FastFeatureRun::StepMarginFallback => fallback(),
    }
}

/// Result of a single base spin for training-only conditional-expectation estimation.
#[derive(Clone, Copy, Debug)]
pub(crate) struct FastBaseSpin {
    pub raw_award: u128,
    pub credited_award: u128,
    pub hit_hard_cap: bool,
    pub steps: u32,
    pub trigger_mask: u8,
    pub initial_grid: [u16; MAX_CELLS],
    pub settled_grid: [u16; MAX_CELLS],
}

#[allow(clippy::large_enum_variant)]
enum FastBaseRun {
    Complete(FastBaseSpin),
    StepMarginFallback,
}

enum FastFeatureRun {
    Complete(FastRoundOutcome),
    StepMarginFallback,
}

#[allow(clippy::too_many_arguments)]
fn run_base_spin_fast(
    fast: &FastComposed,
    resolved: &Resolved,
    cap_u128: u128,
    stop_at_cap: bool,
    apply_cap: bool,
    stream: &mut DrawStream,
    draws: &mut u64,
    scratch_wins: &mut Vec<FastWin>,
) -> Result<FastBaseRun, RoundError> {
    let mut steps = 0_u32;
    let mut raw = 0_u128;
    let mut credited = 0_u128;

    let mut grid = [EMPTY_SYM; MAX_CELLS];
    let mut base_initial_counts = [0_usize; MAX_FEATURES];
    let mut base_accumulated_counts = [0_usize; MAX_FEATURES];
    let mut base_initial_grid = [EMPTY_SYM; MAX_CELLS];
    let mut feature_held = 0_u64;
    let mut locked_mask = 0_u64;
    let mut locked_amounts = [0_u64; MAX_CELLS];
    let mut locked_this_spin = false;

    let hit_cap = run_spin(
        fast,
        resolved,
        &fast.base,
        &resolved.base,
        None,
        &mut grid,
        if fast.has_carry_reset {
            Some(&mut base_initial_grid)
        } else {
            None
        },
        &mut feature_held,
        &mut locked_mask,
        &mut locked_amounts,
        &mut locked_this_spin,
        stream,
        draws,
        &mut steps,
        &mut raw,
        &mut credited,
        cap_u128,
        stop_at_cap,
        apply_cap,
        &mut base_initial_counts,
        &mut base_accumulated_counts,
        &mut 0,
        &mut 0,
        &mut 1,
        &mut 1,
        &mut FastConversion::default(),
        scratch_wins,
    )?;

    if hit_cap {
        if steps > MAX_STEPS_V8 - FALLBACK_STEP_MARGIN {
            return Ok(FastBaseRun::StepMarginFallback);
        }
        return Ok(FastBaseRun::Complete(FastBaseSpin {
            raw_award: credited,
            credited_award: credited,
            hit_hard_cap: true,
            steps,
            trigger_mask: 0,
            initial_grid: base_initial_grid,
            settled_grid: grid,
        }));
    }
    if steps >= MAX_STEPS_V8 - FALLBACK_STEP_MARGIN {
        return Ok(FastBaseRun::StepMarginFallback);
    }

    let mut trigger_mask = 0_u8;
    for (idx, feat) in fast.features.iter().enumerate() {
        let count = match feat.timing {
            TriggerTiming::Initial => base_initial_counts[idx],
            TriggerTiming::Settled => count_sym_fast(&grid, fast.active_mask, feat.trigger_sym),
            TriggerTiming::Accumulated => base_accumulated_counts[idx],
        };
        if count >= feat.entry_threshold {
            trigger_mask |= 1_u8 << idx;
        }
    }

    Ok(FastBaseRun::Complete(FastBaseSpin {
        raw_award: if stop_at_cap { credited } else { raw },
        credited_award: credited,
        hit_hard_cap: false,
        steps,
        trigger_mask,
        initial_grid: base_initial_grid,
        settled_grid: grid,
    }))
}

/// Shared fast feature execution loop used by BOTH natural `fast_outcome_with_draws` and
/// training-only `fast_forced_features` so conditional-expectation rollouts can never drift
/// from natural feature execution.
#[allow(clippy::too_many_arguments)]
fn run_triggered_features_fast(
    fast: &FastComposed,
    resolved: &Resolved,
    policy: Option<crate::maximum_return::MaximumReturnPolicy>,
    cap_u128: u128,
    stop_at_cap: bool,
    apply_cap: bool,
    trigger_mask: u8,
    base_state: &FastBaseSpin,
    buy_seed_carry: bool,
    stream: &mut DrawStream,
    draws: &mut u64,
    scratch_wins: &mut Vec<FastWin>,
) -> Result<FastFeatureRun, RoundError> {
    let mut steps = base_state.steps;
    let mut raw = base_state.raw_award;
    let mut credited = base_state.credited_award;

    let mut base_initial_counts = [0_usize; MAX_FEATURES];
    let mut base_accumulated_counts = [0_usize; MAX_FEATURES];
    let mut locked_amounts = [0_u64; MAX_CELLS];

    for feat_idx in 0..fast.features.len() {
        if (trigger_mask & (1_u8 << feat_idx)) == 0 {
            continue;
        }
        if steps >= MAX_STEPS_V8 - FALLBACK_STEP_MARGIN {
            return Ok(FastFeatureRun::StepMarginFallback);
        }
        let feat = fast.features[feat_idx];
        let feat_mode = &fast.feature_modes[feat_idx];
        let feat_def = &resolved.feature_modes[fast.feature_mode_indices[feat_idx]];
        let mult_cfg = feat.multiplier;

        let mut remaining = feat.initial_spins;
        let mut current_mult = mult_cfg.initial;
        let mut next_mult = mult_cfg.initial;
        let mut feature_held = 0_u64;
        let mut locked_mask = 0_u64;
        let mut grid = [EMPTY_SYM; MAX_CELLS];

        // EnterFeature + 4 FeatureInit SetVariable effects.
        steps += 5;
        let mut conversion = FastConversion::default();
        if matches!(feat.behavior, FastFeatureBehavior::SymbolConversion { .. }) {
            // SetVariable(conversion-progress, 0)
            steps += 1;
        }

        if let FastFeatureBehavior::Reset {
            carry_trigger_holds: true,
            lock_action_index,
            ..
        } = feat.behavior
        {
            let lock_values = feat_mode
                .grid_effects
                .as_ref()
                .and_then(|cfg| cfg.actions[lock_action_index].values.as_ref())
                .expect("validated lock coin values");
            let bound = lock_values.bound();
            let mut carried_count = 0_u32;
            if buy_seed_carry {
                let mut pool = [0_u8; MAX_CELLS];
                let mut active_count = 0_usize;
                let mut active = fast.active_mask;
                while active != 0 {
                    let cell = active.trailing_zeros() as usize;
                    active &= active - 1;
                    pool[active_count] = cell as u8;
                    active_count += 1;
                }
                let k = feat.entry_threshold;
                for i in 0..k {
                    let seed_bound =
                        NonZeroU32::new((active_count - i) as u32).expect("validated buy seed");
                    let offset =
                        stream.draw(seed_bound).map_err(RoundError::Stream)?.value as usize;
                    *draws += 1;
                    pool.swap(i, i + offset);
                }
                steps += k as u32;
                let mut selected_mask = 0_u64;
                for &cell in &pool[..k] {
                    selected_mask |= 1_u64 << cell;
                }
                let mut selected = selected_mask;
                while selected != 0 {
                    let cell = selected.trailing_zeros() as usize;
                    selected &= selected - 1;
                    let ticket = stream.draw(bound).map_err(RoundError::Stream)?.value;
                    *draws += 1;
                    carried_count += 1;
                    let bit = 1_u64 << cell;
                    grid[cell] = feat.trigger_sym;
                    feature_held |= bit;
                    locked_mask |= bit;
                    locked_amounts[cell] = lock_values.pick(ticket);
                }
            } else {
                let frozen = match feat.timing {
                    TriggerTiming::Initial => &base_state.initial_grid,
                    TriggerTiming::Settled => &base_state.settled_grid,
                    TriggerTiming::Accumulated => {
                        return Err(RoundError::Evaluation(
                            "carryTriggerHolds cannot use accumulated trigger timing",
                        ));
                    }
                };
                let mut active = fast.active_mask;
                while active != 0 {
                    let cell = active.trailing_zeros() as usize;
                    active &= active - 1;
                    if frozen[cell] == feat.trigger_sym {
                        let ticket = stream.draw(bound).map_err(RoundError::Stream)?.value;
                        *draws += 1;
                        carried_count += 1;
                        let bit = 1_u64 << cell;
                        grid[cell] = feat.trigger_sym;
                        feature_held |= bit;
                        locked_mask |= bit;
                        locked_amounts[cell] = lock_values.pick(ticket);
                    }
                }
            }
            if carried_count > 0 {
                // carried_count Draw effects + 1 TransformGrid("carry-lock")
                steps += carried_count + 1;
            }
            if fast.active_mask & !feature_held == 0 {
                remaining = 0;
                // ResetEarlyExit SetVariable(spins-remaining, 0)
                steps += 1;
            }
            if steps >= MAX_STEPS_V8 - FALLBACK_STEP_MARGIN {
                return Ok(FastFeatureRun::StepMarginFallback);
            }
        }

        while remaining > 0 {
            if steps >= MAX_STEPS_V8 - FALLBACK_STEP_MARGIN {
                return Ok(FastFeatureRun::StepMarginFallback);
            }
            remaining -= 1;
            // FeatureConsume SetVariable (spins-remaining)
            steps += 1;

            // FeatureSpinMultiplier right after BeginSpin (counted inside run_spin):
            if mult_cfg.step_on == StepOn::Cascade && mult_cfg.reset_per_spin {
                if next_mult != mult_cfg.initial {
                    next_mult = mult_cfg.initial;
                    steps += 1;
                }
                if current_mult != mult_cfg.initial {
                    current_mult = mult_cfg.initial;
                    steps += 1;
                }
            } else if current_mult != next_mult {
                current_mult = next_mult;
                steps += 1;
            }

            let spin_start_feature_held = feature_held;
            let mut feat_initial_count = 0_usize;
            let mut feat_accumulated_count = 0_usize;
            let mut locked_this_spin = false;

            let hit_cap = run_spin(
                fast,
                resolved,
                feat_mode,
                feat_def,
                Some(feat_idx),
                &mut grid,
                None,
                &mut feature_held,
                &mut locked_mask,
                &mut locked_amounts,
                &mut locked_this_spin,
                stream,
                draws,
                &mut steps,
                &mut raw,
                &mut credited,
                cap_u128,
                stop_at_cap,
                apply_cap,
                &mut base_initial_counts,
                &mut base_accumulated_counts,
                &mut feat_initial_count,
                &mut feat_accumulated_count,
                &mut current_mult,
                &mut next_mult,
                &mut conversion,
                scratch_wins,
            )?;
            remaining = remaining
                .checked_add(std::mem::take(&mut conversion.added_spins))
                .ok_or(RoundError::Evaluation("composed feature spins overflow"))?;

            if hit_cap {
                if steps > MAX_STEPS_V8 - FALLBACK_STEP_MARGIN {
                    return Ok(FastFeatureRun::StepMarginFallback);
                }
                return Ok(FastFeatureRun::Complete(FastRoundOutcome {
                    raw_award: RoundAward(credited),
                    credited_award: RoundAward(credited),
                    pool_eligible: true,
                }));
            }
            if steps >= MAX_STEPS_V8 - FALLBACK_STEP_MARGIN {
                return Ok(FastFeatureRun::StepMarginFallback);
            }

            // End of feature spin: stepOn: "spin" updates next_multiplier before retrigger/exit.
            if mult_cfg.step_on == StepOn::Spin && mult_cfg.increment > 0 {
                next_mult = next_mult
                    .checked_add(mult_cfg.increment)
                    .ok_or(RoundError::Evaluation("composed multiplier overflow"))?;
                steps += 1;
            }

            match feat.behavior {
                FastFeatureBehavior::SymbolConversion { .. } => {}
                FastFeatureBehavior::Additive {
                    retrigger_threshold,
                    retrigger_spins,
                } => {
                    // Retrigger check (counting only non-spin_start_feature_held active cells).
                    let count = match feat.timing {
                        TriggerTiming::Initial => feat_initial_count,
                        TriggerTiming::Settled => count_sym_fast(
                            &grid,
                            fast.active_mask & !spin_start_feature_held,
                            feat.trigger_sym,
                        ),
                        TriggerTiming::Accumulated => feat_accumulated_count,
                    };
                    if count >= retrigger_threshold {
                        remaining = remaining
                            .checked_add(retrigger_spins)
                            .ok_or(RoundError::Evaluation("composed feature spins overflow"))?;
                        steps += 1;
                    }
                }
                FastFeatureBehavior::Reset { .. } => {
                    if fast.active_mask & !feature_held == 0 {
                        if remaining != 0 {
                            steps += 1;
                        }
                        break;
                    } else if locked_this_spin {
                        remaining = feat.initial_spins;
                        steps += 1;
                    }
                }
            }
        }

        if let FastFeatureBehavior::Reset {
            full_grid_bonus, ..
        } = feat.behavior
        {
            let coin_mult = if mult_cfg.multiply_coins {
                current_mult
            } else {
                1
            };
            if fast.active_mask & !feature_held == 0
                && let Some(bonus) = full_grid_bonus
            {
                let amount = bonus
                    .checked_mul(u64::from(coin_mult))
                    .ok_or(RoundError::Evaluation("composed full-grid bonus overflow"))?;
                steps += 1;
                if apply_credit(
                    amount,
                    &mut raw,
                    &mut credited,
                    cap_u128,
                    stop_at_cap,
                    apply_cap,
                ) {
                    if steps > MAX_STEPS_V8 - FALLBACK_STEP_MARGIN {
                        return Ok(FastFeatureRun::StepMarginFallback);
                    }
                    return Ok(FastFeatureRun::Complete(FastRoundOutcome {
                        raw_award: RoundAward(credited),
                        credited_award: RoundAward(credited),
                        pool_eligible: true,
                    }));
                }
            }
            let mut settle_mask = locked_mask;
            while settle_mask != 0 {
                let cell = settle_mask.trailing_zeros() as usize;
                settle_mask &= settle_mask - 1;
                let amount = locked_amounts[cell]
                    .checked_mul(u64::from(coin_mult))
                    .ok_or(RoundError::Evaluation("composed coin settlement overflow"))?;
                steps += 1;
                if apply_credit(
                    amount,
                    &mut raw,
                    &mut credited,
                    cap_u128,
                    stop_at_cap,
                    apply_cap,
                ) {
                    if steps > MAX_STEPS_V8 - FALLBACK_STEP_MARGIN {
                        return Ok(FastFeatureRun::StepMarginFallback);
                    }
                    return Ok(FastFeatureRun::Complete(FastRoundOutcome {
                        raw_award: RoundAward(credited),
                        credited_award: RoundAward(credited),
                        pool_eligible: true,
                    }));
                }
            }
            if steps >= MAX_STEPS_V8 - FALLBACK_STEP_MARGIN {
                return Ok(FastFeatureRun::StepMarginFallback);
            }
        }

        // ExitFeature
        steps += 1;
    }

    // Finish
    steps += 1;
    if steps >= MAX_STEPS_V8 - FALLBACK_STEP_MARGIN {
        return Ok(FastFeatureRun::StepMarginFallback);
    }

    let pool_eligible =
        policy.map(|p| p.kind) != Some(PolicyKind::PoolExclusion) || credited <= cap_u128;
    Ok(FastFeatureRun::Complete(FastRoundOutcome {
        raw_award: RoundAward(if stop_at_cap { credited } else { raw }),
        credited_award: RoundAward(credited),
        pool_eligible,
    }))
}

/// Evaluate ONLY the base spin of a `v8` composed snapshot under its real trigger timing
/// (`Initial` / `Settled` / `Accumulated`), returning the base payout, trigger combination mask,
/// and frozen base grids for real-state forced feature entry.
pub(crate) fn fast_base_spin(
    snapshot: &ResolvedSnapshot,
    seed: Seed,
    cap: Amount,
) -> Result<FastBaseSpin, RoundError> {
    if cap.0 == 0 {
        return Err(RoundError::InvalidRules);
    }
    let resolved = snapshot
        .composed()
        .ok_or(RoundError::UnsupportedEvaluatorVersion)?;
    let fast = resolved.fast();
    let policy = snapshot.maximum_return_policy();
    let stop_at_cap = policy.is_none();
    let apply_cap = matches!(
        policy.map(|p| p.kind),
        None | Some(PolicyKind::CappedContinuation)
    );
    let cap_u128 = u128::from(cap.0);

    let mut stream =
        DrawStream::new(snapshot.stream_version(), seed).map_err(RoundError::Stream)?;
    let mut draws = 0_u64;
    let mut scratch_wins: Vec<FastWin> = Vec::new();
    match run_base_spin_fast(
        fast,
        resolved,
        cap_u128,
        stop_at_cap,
        apply_cap,
        &mut stream,
        &mut draws,
        &mut scratch_wins,
    )? {
        FastBaseRun::Complete(state) => Ok(state),
        FastBaseRun::StepMarginFallback => Err(RoundError::StepLimit),
    }
}

/// Evaluate forced-entry feature execution starting from a real captured `FastBaseSpin` trigger
/// state for all features enabled in `trigger_mask` (in canonical `(Reverse(priority), modeId)`
/// order). Used strictly for training-only conditional-expectation ranking.
pub(crate) fn fast_forced_features(
    snapshot: &ResolvedSnapshot,
    seed: Seed,
    cap: Amount,
    trigger_mask: u8,
    base_state: &FastBaseSpin,
) -> Result<FastRoundOutcome, RoundError> {
    if cap.0 == 0 {
        return Err(RoundError::InvalidRules);
    }
    let resolved = snapshot
        .composed()
        .ok_or(RoundError::UnsupportedEvaluatorVersion)?;
    let fast = resolved.fast();
    let policy = snapshot.maximum_return_policy();
    let stop_at_cap = policy.is_none();
    let apply_cap = matches!(
        policy.map(|p| p.kind),
        None | Some(PolicyKind::CappedContinuation)
    );
    let cap_u128 = u128::from(cap.0);

    let mut stream =
        DrawStream::new(snapshot.stream_version(), seed).map_err(RoundError::Stream)?;
    let mut draws = 0_u64;
    let mut scratch_wins: Vec<FastWin> = Vec::new();
    match run_triggered_features_fast(
        fast,
        resolved,
        policy,
        cap_u128,
        stop_at_cap,
        apply_cap,
        trigger_mask,
        base_state,
        false,
        &mut stream,
        &mut draws,
        &mut scratch_wins,
    )? {
        FastFeatureRun::Complete(outcome) => Ok(outcome),
        FastFeatureRun::StepMarginFallback => Err(RoundError::StepLimit),
    }
}

#[inline]
fn apply_credit(
    amount: u64,
    raw: &mut u128,
    credited: &mut u128,
    cap_u128: u128,
    stop_at_cap: bool,
    apply_cap: bool,
) -> bool {
    let amt = u128::from(amount);
    *raw += amt;
    *credited = if apply_cap {
        (*credited + amt).min(cap_u128)
    } else {
        *credited + amt
    };
    stop_at_cap && *credited == cap_u128
}

#[allow(clippy::too_many_arguments)]
#[inline]
fn run_spin(
    fast: &FastComposed,
    resolved: &Resolved,
    mode: &FastMode,
    mode_def: &ComposedModeDefinition,
    active_feature: Option<usize>,
    grid: &mut [u16; MAX_CELLS],
    save_initial_grid: Option<&mut [u16; MAX_CELLS]>,
    feature_held: &mut u64,
    locked_mask: &mut u64,
    locked_amounts: &mut [u64; MAX_CELLS],
    locked_this_spin: &mut bool,
    stream: &mut DrawStream,
    draws: &mut u64,
    steps: &mut u32,
    raw: &mut u128,
    credited: &mut u128,
    cap_u128: u128,
    stop_at_cap: bool,
    apply_cap: bool,
    base_initial_counts: &mut [usize; MAX_FEATURES],
    base_accumulated_counts: &mut [usize; MAX_FEATURES],
    feat_initial_count: &mut usize,
    feat_accumulated_count: &mut usize,
    current_mult: &mut u32,
    next_mult: &mut u32,
    conversion: &mut FastConversion,
    scratch_wins: &mut Vec<FastWin>,
) -> Result<bool, RoundError> {
    let dims = fast.dimensions;
    let mut spin_held = 0_u64;
    let spin_start_feature_held = *feature_held;
    let mut repeats = 0_u8;
    let mut winning_grids = 0_u32;
    let mut stops = [0_usize; MAX_REELS];
    let mut shifted = false;
    let mut drops = mode
        .grid_effects
        .as_ref()
        .and_then(|cfg| cfg.symbol_drops.as_ref())
        .map(|settings| (settings, Tiles::empty(dims.rows), Trios::default()));

    // BeginSpin
    *steps += 1;

    // Reveal
    match &mode.source {
        FastSource::Cyclic { strips, bounds } => {
            for (reel, &bound) in bounds.iter().enumerate() {
                stops[reel] = stream.draw(bound).map_err(RoundError::Stream)?.value as usize;
                *draws += 1;
            }
            *steps += dims.reels as u32 + 1;
            for (reel, strip) in strips.iter().enumerate() {
                let stop = stops[reel];
                let len = strip.len();
                let col_base = reel * dims.rows;
                if let Some((_, tiles, _)) = &mut drops {
                    tiles.reveal(reel, stop as u32, len);
                }
                for row in 0..dims.rows {
                    let cell = col_base + row;
                    let bit = 1_u64 << cell;
                    if fast.inactive_mask & bit != 0 {
                        grid[cell] = EMPTY_SYM;
                    } else if *feature_held & bit == 0 {
                        grid[cell] = strip[(stop + row) % len];
                    }
                }
            }
        }
        FastSource::Independent(table) => {
            let bound = table.bound();
            let mut draw_cells = fast.active_mask & !*feature_held;
            let mut draw_count = 0_u32;
            // Clear inactive cells (feature_held cells retain their pinned symbol).
            let mut inactive = fast.inactive_mask;
            while inactive != 0 {
                let cell = inactive.trailing_zeros() as usize;
                inactive &= inactive - 1;
                grid[cell] = EMPTY_SYM;
            }
            while draw_cells != 0 {
                let cell = draw_cells.trailing_zeros() as usize;
                draw_cells &= draw_cells - 1;
                let ticket = stream.draw(bound).map_err(RoundError::Stream)?.value;
                *draws += 1;
                draw_count += 1;
                grid[cell] = table.pick(ticket);
            }
            *steps += draw_count + 1;
        }
    }

    if let Some(dst) = save_initial_grid {
        *dst = *grid;
    }

    // Initial trigger counts
    if let Some(feat_idx) = active_feature {
        let sym = fast.features[feat_idx].trigger_sym;
        let cnt = count_sym_fast(grid, fast.active_mask & !spin_start_feature_held, sym);
        *feat_initial_count = cnt;
        *feat_accumulated_count = cnt;
    } else {
        for (idx, feat) in fast.features.iter().enumerate() {
            let cnt = count_sym_fast(grid, fast.active_mask, feat.trigger_sym);
            base_initial_counts[idx] = cnt;
            base_accumulated_counts[idx] = cnt;
        }
    }

    if let Some(feat_idx) = active_feature
        && let FastFeatureBehavior::SymbolConversion {
            sources,
            destination,
        } = fast.features[feat_idx].behavior
    {
        let visible = count_sym_fast(grid, fast.active_mask, fast.features[feat_idx].trigger_sym);
        let before = conversion.progress;
        let after = (before + visible as u32).min(CONVERSION_MAX_PROGRESS);
        if after != before {
            conversion.progress = after;
            // SetVariable(conversion-progress)
            *steps += 1;
            let added = CONVERSION_STAGE_SPINS
                * (after / CONVERSION_STAGE_MARKERS - before / CONVERSION_STAGE_MARKERS);
            if added > 0 {
                conversion.added_spins += added;
                // SetVariable(spins-remaining)
                *steps += 1;
            }
        }
        let unlocked = &sources[..(conversion.progress / CONVERSION_STAGE_MARKERS) as usize];
        let mut changed = false;
        let mut active = fast.active_mask;
        while active != 0 {
            let cell = active.trailing_zeros() as usize;
            active &= active - 1;
            if unlocked.contains(&grid[cell]) {
                grid[cell] = destination;
                changed = true;
            }
        }
        if changed {
            // TransformGrid("symbol-convert")
            *steps += 1;
        }
    }

    let feat_mult_cfg = active_feature.map(|idx| fast.features[idx].multiplier);
    let mut pos_buf = [0_u8; MAX_CELLS];

    loop {
        if *steps >= MAX_STEPS_V8 - FALLBACK_STEP_MARGIN {
            return Ok(false);
        }

        // Grid actions (if any)
        if let Some(grid_cfg) = &mode.grid_effects {
            // Guarded actions count the grid as it stood before any action.
            // Marker conditions exclude repeats, so this runs once per grid.
            let marker_grid = *grid;
            for action in &grid_cfg.actions {
                let markers = action
                    .marker
                    .map(|marker| count_sym_fast(&marker_grid, fast.active_mask, marker));
                if markers == Some(0) {
                    continue;
                }
                let blocked = fast.inactive_mask | spin_held | *feature_held;
                let mut pos_len = 0_usize;
                let is_refill = action.kind == ActionKind::Refill;
                match action.select {
                    FastSelection::Position(cell) => {
                        let c = cell as usize;
                        if (blocked & (1_u64 << cell)) == 0 && (grid[c] == EMPTY_SYM) == is_refill {
                            pos_buf[0] = cell;
                            pos_len = 1;
                        }
                    }
                    FastSelection::Symbol(target) => {
                        let mut eligible = fast.active_mask & !blocked;
                        while eligible != 0 {
                            let cell = eligible.trailing_zeros() as usize;
                            eligible &= eligible - 1;
                            if grid[cell] == target {
                                pos_buf[pos_len] = cell as u8;
                                pos_len += 1;
                            }
                        }
                    }
                    FastSelection::All | FastSelection::Random => {
                        let mut eligible = fast.active_mask & !blocked;
                        while eligible != 0 {
                            let cell = eligible.trailing_zeros() as usize;
                            eligible &= eligible - 1;
                            if (grid[cell] == EMPTY_SYM) == is_refill {
                                pos_buf[pos_len] = cell as u8;
                                pos_len += 1;
                            }
                        }
                    }
                }
                if pos_len == 0 {
                    continue;
                }
                if matches!(action.select, FastSelection::Random) {
                    let bound = NonZeroU32::new(pos_len as u32).expect("eligible positions");
                    let ticket = stream.draw(bound).map_err(RoundError::Stream)?.value as usize;
                    *draws += 1;
                    *steps += 1;
                    pos_buf[0] = pos_buf[ticket];
                    pos_len = 1;
                }

                match action.kind {
                    ActionKind::Mystery | ActionKind::Refill => {
                        let refill = grid_cfg.refill.as_ref().expect("validated refill");
                        let bound = refill.bound();
                        for &cell in &pos_buf[..pos_len] {
                            let ticket = stream.draw(bound).map_err(RoundError::Stream)?.value;
                            *draws += 1;
                            let sym = refill.pick(ticket);
                            grid[cell as usize] = sym;
                            add_accumulated_sym(
                                fast,
                                active_feature,
                                sym,
                                base_accumulated_counts,
                                feat_accumulated_count,
                            );
                        }
                        *steps += pos_len as u32 + 1;
                    }
                    ActionKind::Hold => {
                        for &cell in &pos_buf[..pos_len] {
                            let bit = 1_u64 << cell;
                            match action.scope {
                                HoldScope::Spin => spin_held |= bit,
                                HoldScope::Feature => *feature_held |= bit,
                            }
                        }
                        *steps += 1;
                    }
                    ActionKind::Remove => {
                        for &cell in &pos_buf[..pos_len] {
                            grid[cell as usize] = EMPTY_SYM;
                        }
                        *steps += 1;
                    }
                    ActionKind::Collect => {
                        let values = action.values.as_ref().expect("validated coin values");
                        let bound = values.bound();
                        let mut base_sum = 0_u64;
                        for &cell in &pos_buf[..pos_len] {
                            let ticket = stream.draw(bound).map_err(RoundError::Stream)?.value;
                            *draws += 1;
                            base_sum = base_sum.checked_add(values.pick(ticket)).ok_or(
                                RoundError::Evaluation("composed coin collection overflow"),
                            )?;
                            grid[cell as usize] = EMPTY_SYM;
                        }
                        let coin_mult = match feat_mult_cfg {
                            Some(cfg) if cfg.multiply_coins => *current_mult,
                            _ => 1,
                        };
                        let collected = base_sum
                            .checked_mul(u64::from(coin_mult))
                            .and_then(|sum| sum.checked_mul(markers.unwrap_or(1) as u64))
                            .ok_or(RoundError::Evaluation("composed coin collection overflow"))?;
                        // draws + TransformGrid + CollectCredit
                        *steps += pos_len as u32 + 2;
                        if apply_credit(collected, raw, credited, cap_u128, stop_at_cap, apply_cap)
                        {
                            return Ok(true);
                        }
                    }
                    ActionKind::Expand => {
                        let mut col_sym = [EMPTY_SYM; MAX_REELS];
                        for &cell in &pos_buf[..pos_len] {
                            let col = (cell as usize) / dims.rows;
                            if col_sym[col] == EMPTY_SYM {
                                col_sym[col] = grid[cell as usize];
                            }
                        }
                        for (col, &sym) in col_sym.iter().enumerate().take(dims.reels) {
                            if sym == EMPTY_SYM {
                                continue;
                            }
                            let col_base = col * dims.rows;
                            for row in 0..dims.rows {
                                let cell = col_base + row;
                                if (blocked & (1_u64 << cell)) == 0 && grid[cell] != sym {
                                    grid[cell] = sym;
                                    add_accumulated_sym(
                                        fast,
                                        active_feature,
                                        sym,
                                        base_accumulated_counts,
                                        feat_accumulated_count,
                                    );
                                }
                            }
                        }
                        *steps += 1;
                    }
                    ActionKind::Lock => {
                        let values = action.values.as_ref().expect("validated lock coin values");
                        let bound = values.bound();
                        for &cell in &pos_buf[..pos_len] {
                            let ticket = stream.draw(bound).map_err(RoundError::Stream)?.value;
                            *draws += 1;
                            let bit = 1_u64 << cell;
                            *feature_held |= bit;
                            *locked_mask |= bit;
                            locked_amounts[cell as usize] = values.pick(ticket);
                        }
                        *locked_this_spin = true;
                        // draws + TransformGrid (no immediate credit)
                        *steps += pos_len as u32 + 1;
                    }
                }
            }
        }

        // Evaluate Win Rules
        let win_mask = mode.win_rules.evaluate(
            grid,
            &mode_def.win_rules,
            &mode_def.lines,
            &mode_def.awards,
            resolved.layout.as_ref(),
            &fast.global_symbols,
            scratch_wins,
        );
        if mode
            .grid_effects
            .as_ref()
            .is_some_and(|cfg| cfg.until_no_win && repeats >= cfg.limit)
            && !scratch_wins.is_empty()
        {
            *steps += 1;
            if *steps >= MAX_STEPS_V8 - FALLBACK_STEP_MARGIN {
                return Ok(false);
            }
            return Err(RoundError::GridRepeatLimit);
        }
        *steps += 1;

        // Feature modes never carry cascade multipliers.
        let cascade_multipliers = mode
            .grid_effects
            .as_ref()
            .map_or(&[][..], |cfg| cfg.cascade_multipliers.as_slice());
        let mult = if active_feature.is_some() {
            *current_mult
        } else if cascade_multipliers.is_empty() || scratch_wins.is_empty() {
            1
        } else {
            winning_grids += 1;
            // The `cascade-multiplier` variable event.
            *steps += 1;
            cascade_multiplier(cascade_multipliers, winning_grids)
        };
        for win in scratch_wins.iter() {
            let mut amount = win
                .amount
                .checked_mul(u64::from(mult))
                .ok_or(RoundError::Evaluation("composed award overflow"))?;
            if let Some((_, tiles, trios)) = &mut drops {
                // A left-to-right line starts on reel one, whose bit is its row.
                let row = win.mask.trailing_zeros() as usize;
                amount = trios.claim(tiles.trio(row), amount);
                if amount == 0 {
                    continue;
                }
            }
            *steps += 1;
            if apply_credit(amount, raw, credited, cap_u128, stop_at_cap, apply_cap) {
                return Ok(true);
            }
        }

        // Check repeat
        let Some(grid_cfg) = &mode.grid_effects else {
            return Ok(false);
        };
        match grid_cfg.repeat {
            Repeat::None => {
                if !shifted
                    && let Some((marker, eligible)) = &grid_cfg.reel_shift
                    && let FastSource::Cyclic { strips, .. } = &mode.source
                {
                    for &reel in eligible {
                        let strip = &strips[reel];
                        if let Some(stop) = matching_preceding_stop(strip, stops[reel], marker) {
                            shifted = true;
                            for row in 0..dims.rows {
                                let cell = reel * dims.rows + row;
                                if fast.inactive_mask & (1_u64 << cell) == 0 {
                                    grid[cell] = strip[(stop + row) % strip.len()];
                                }
                            }
                        }
                    }
                    if shifted {
                        *steps += 1;
                        continue;
                    }
                }
                if let Some((settings, tiles, _)) = &mut drops
                    && let FastSource::Cyclic { strips, .. } = &mode.source
                    && let Some(leaving) =
                        Leaving::find(dims, settings.only_when_collected, |reel, row| {
                            let symbol = grid[reel * dims.rows + row];
                            if symbol == settings.collector {
                                Cell::Collector
                            } else {
                                settings
                                    .values
                                    .iter()
                                    .find(|&&(id, _)| id == symbol)
                                    .map_or(Cell::Staying, |&(_, value)| Cell::Value(value))
                            }
                        })
                {
                    // The leaving transformation.
                    *steps += 1;
                    let collected = leaving.collected();
                    if collected > 0 {
                        *steps += 1;
                        if apply_credit(collected, raw, credited, cap_u128, stop_at_cap, apply_cap)
                        {
                            return Ok(true);
                        }
                    }
                    for (reel, strip) in strips.iter().enumerate() {
                        if tiles
                            .fall(reel, leaving.removed[reel], strip.len())
                            .is_some()
                        {
                            for row in 0..dims.rows {
                                grid[reel * dims.rows + row] = strip[tiles.stop(reel, row)];
                            }
                        }
                    }
                    // The falling transformation.
                    *steps += 1;
                    continue;
                }
                return Ok(false);
            }
            Repeat::Cascade => {
                let barriers = fast.inactive_mask | spin_held | *feature_held;
                let remove_mask = win_mask & !barriers;
                if remove_mask == 0 || repeats >= grid_cfg.limit {
                    return Ok(false);
                }
                repeats += 1;
                // Remove winning non-barrier cells
                let mut rm = remove_mask;
                while rm != 0 {
                    let cell = rm.trailing_zeros() as usize;
                    rm &= rm - 1;
                    grid[cell] = EMPTY_SYM;
                }
                // Gravity drop within each reel respecting barriers
                for col in 0..dims.reels {
                    let col_base = col * dims.rows;
                    let mut bottom = dims.rows;
                    for row in (0..dims.rows).rev() {
                        let cell = col_base + row;
                        if (barriers & (1_u64 << cell)) != 0 {
                            bottom = row;
                        } else if grid[cell] != EMPTY_SYM {
                            bottom -= 1;
                            grid.swap(cell, col_base + bottom);
                        }
                    }
                }
                // Refill empty non-barrier cells in canonical (col, row) order
                let refill = grid_cfg.refill.as_ref().expect("validated refill");
                let bound = refill.bound();
                let mut refill_count = 0_u32;
                let mut open = fast.active_mask & !barriers;
                while open != 0 {
                    let cell = open.trailing_zeros() as usize;
                    open &= open - 1;
                    if grid[cell] == EMPTY_SYM {
                        let ticket = stream.draw(bound).map_err(RoundError::Stream)?.value;
                        *draws += 1;
                        refill_count += 1;
                        let sym = refill.pick(ticket);
                        grid[cell] = sym;
                        add_accumulated_sym(
                            fast,
                            active_feature,
                            sym,
                            base_accumulated_counts,
                            feat_accumulated_count,
                        );
                    }
                }
                // draws + TransformGrid
                *steps += refill_count + 1;

                // stepOn: "cascade" multiplier progression
                if let Some(cfg) = feat_mult_cfg
                    && cfg.step_on == StepOn::Cascade
                    && cfg.increment > 0
                {
                    *current_mult = current_mult
                        .checked_add(cfg.increment)
                        .ok_or(RoundError::Evaluation("composed multiplier overflow"))?;
                    *next_mult = *current_mult;
                    *steps += 2;
                }
            }
            Repeat::Respin => {
                let barriers = fast.inactive_mask | spin_held | *feature_held;
                let mut open = fast.active_mask & !barriers;
                if open == 0 || repeats >= grid_cfg.limit {
                    return Ok(false);
                }
                repeats += 1;
                let refill = grid_cfg.refill.as_ref().expect("validated refill");
                let bound = refill.bound();
                let mut refill_count = 0_u32;
                while open != 0 {
                    let cell = open.trailing_zeros() as usize;
                    open &= open - 1;
                    let ticket = stream.draw(bound).map_err(RoundError::Stream)?.value;
                    *draws += 1;
                    refill_count += 1;
                    let sym = refill.pick(ticket);
                    grid[cell] = sym;
                    add_accumulated_sym(
                        fast,
                        active_feature,
                        sym,
                        base_accumulated_counts,
                        feat_accumulated_count,
                    );
                }
                *steps += refill_count + 1;
            }
        }
    }
}

#[inline]
fn count_sym_fast(grid: &[u16; MAX_CELLS], mut mask: u64, sym: u16) -> usize {
    let mut count = 0_usize;
    while mask != 0 {
        let cell = mask.trailing_zeros() as usize;
        mask &= mask - 1;
        if grid[cell] == sym {
            count += 1;
        }
    }
    count
}

#[inline]
fn add_accumulated_sym(
    fast: &FastComposed,
    active_feature: Option<usize>,
    sym: u16,
    base_accumulated_counts: &mut [usize; MAX_FEATURES],
    feat_accumulated_count: &mut usize,
) {
    if let Some(feat_idx) = active_feature {
        if fast.features[feat_idx].trigger_sym == sym {
            *feat_accumulated_count += 1;
        }
    } else {
        for (idx, feat) in fast.features.iter().enumerate() {
            if feat.trigger_sym == sym {
                base_accumulated_counts[idx] += 1;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use serde_json::json;

    use super::*;
    use crate::{optimization::genetic::derive_seeds, resolution::resolve_lines};

    fn assert_forced_matches_natural_conditional_mean(doc: serde_json::Value, label: &str) {
        let snap = resolve_lines(&doc.to_string()).expect("valid composed doc");
        let cap = Amount(1_000_000_000);
        let seeds = derive_seeds(b"fast-forced-cond-mean", [7; 32], 4_000);

        let mut nat_by_combo: BTreeMap<u8, (u128, u64)> = BTreeMap::new();
        let mut forced_by_combo: BTreeMap<u8, (u128, u64)> = BTreeMap::new();

        for (i, &seed) in seeds.iter().enumerate() {
            let base = fast_base_spin(&snap, seed, cap).expect("base spin ok");
            let (nat, _) = fast_outcome_with_draws(&snap, seed, cap).expect("natural outcome ok");
            if base.trigger_mask == 0 {
                assert_eq!(
                    nat.credited_award.0, base.credited_award,
                    "{label}: non-triggering seed must match base credited award exactly"
                );
                continue;
            }
            let nat_entry = nat_by_combo.entry(base.trigger_mask).or_insert((0, 0));
            nat_entry.0 += nat.credited_award.0;
            nat_entry.1 += 1;

            let mut seed_key = [0_u8; 32];
            seed_key[0] = (i & 0xff) as u8;
            seed_key[1] = ((i >> 8) & 0xff) as u8;
            seed_key[2] = base.trigger_mask;
            seed_key[3] = 42;
            let fseeds = derive_seeds(b"fast-forced-cond-reps", seed_key, 4);
            let forced_entry = forced_by_combo.entry(base.trigger_mask).or_insert((0, 0));
            for fseed in fseeds {
                let outcome = fast_forced_features(&snap, fseed, cap, base.trigger_mask, &base)
                    .expect("forced feature ok");
                forced_entry.0 += outcome.credited_award.0;
                forced_entry.1 += 1;
            }
        }

        assert!(
            !nat_by_combo.is_empty(),
            "{label}: expected at least one triggered combination"
        );
        for (combo, (nat_sum, nat_n)) in nat_by_combo {
            if nat_n < 30 {
                continue;
            }
            let (forced_sum, forced_n) = forced_by_combo[&combo];
            let nat_mean = nat_sum as f64 / nat_n as f64;
            let forced_mean = forced_sum as f64 / forced_n as f64;
            let rel_err = (forced_mean - nat_mean).abs() / nat_mean.max(1_000_000.0);
            assert!(
                rel_err < 0.15,
                "{label} combo {combo:#b} (n={nat_n}): forced mean {forced_mean:.0} drifted from natural conditional mean {nat_mean:.0} (rel_err={rel_err:.3})"
            );
        }
    }

    #[test]
    fn forced_features_match_natural_conditional_mean_across_timings_and_siblings() {
        let lines = json!([
            { "id": "top", "rows": [0, 0, 0, 0, 0] },
            { "id": "mid", "rows": [1, 1, 1, 1, 1] },
            { "id": "bot", "rows": [2, 2, 2, 2, 2] }
        ]);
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
        let make_cascading_fs = |timing: &str| {
            json!({
                "version": 1,
                "evaluatorVersion": 8,
                "streamVersion": 1,
                "id": format!("cascading-fs-{timing}"),
                "modeId": "base",
                "dimensions": { "reels": 5, "rows": 3 },
                "winRules": classic_win_rules,
                "modes": [
                    {
                        "id": "base",
                        "symbols": ["A", "B", "S"],
                        "independentWeights": [["A", 5], ["B", 5], ["S", 3]],
                        "lines": lines,
                        "awards": [
                            { "symbolId": "A", "count": 3, "amount": ["1"], "quantize": "exact" },
                            { "symbolId": "B", "count": 3, "amount": ["0.5"], "quantize": "exact" }
                        ],
                        "gridEffects": {
                            "repeat": "cascade",
                            "limit": 4,
                            "refill": [["A", 4], ["B", 4], ["S", 4]],
                            "actions": []
                        }
                    },
                    {
                        "id": "free-spins",
                        "parent": "base",
                        "awards": [
                            { "symbolId": "A", "count": 3, "amount": ["2"], "quantize": "exact" },
                            { "symbolId": "B", "count": 3, "amount": ["1"], "quantize": "exact" }
                        ]
                    }
                ],
                "features": [{
                    "modeId": "free-spins",
                    "priority": 100,
                    "trigger": {
                        "symbolId": "S",
                        "from": ["base"],
                        "entryThreshold": 4,
                        "timing": timing
                    },
                    "behavior": {
                        "kind": "additive",
                        "initialSpins": 4,
                        "retriggerThreshold": 7,
                        "retriggerSpins": 2,
                        "multiplier": {
                            "initial": 1,
                            "increment": 1,
                            "stepOn": "cascade",
                            "resetPerSpin": true,
                            "multiplyCoins": false
                        }
                    }
                }]
            })
        };

        assert_forced_matches_natural_conditional_mean(
            make_cascading_fs("settled"),
            "cascading-fs-settled",
        );
        assert_forced_matches_natural_conditional_mean(
            make_cascading_fs("accumulated"),
            "cascading-fs-accumulated",
        );

        let siblings = json!({
            "version": 1,
            "evaluatorVersion": 8,
            "streamVersion": 1,
            "id": "simultaneous-fs-hold-spin",
            "modeId": "base",
            "dimensions": { "reels": 5, "rows": 3 },
            "winRules": classic_win_rules,
            "modes": [
                {
                    "id": "base",
                    "symbols": ["A", "B", "F", "C"],
                    "independentWeights": [["A", 4], ["B", 4], ["F", 3], ["C", 3]],
                    "lines": lines,
                    "awards": [
                        { "symbolId": "A", "count": 3, "amount": ["1"], "quantize": "exact" },
                        { "symbolId": "B", "count": 3, "amount": ["0.5"], "quantize": "exact" }
                    ]
                },
                {
                    "id": "free-spins",
                    "parent": "base",
                    "awards": [
                        { "symbolId": "A", "count": 3, "amount": ["3"], "quantize": "exact" },
                        { "symbolId": "B", "count": 3, "amount": ["1"], "quantize": "exact" }
                    ]
                },
                {
                    "id": "hold-spin",
                    "parent": "base",
                    "independentWeights": [["A", 5], ["B", 5], ["F", 1], ["C", 3]],
                    "gridEffects": {
                        "repeat": "none",
                        "limit": 0,
                        "actions": [{
                            "id": "lock-coins",
                            "kind": "lock",
                            "select": { "kind": "symbol", "id": "C" },
                            "values": [["1000000", 2], ["5000000", 1]],
                            "scope": "feature"
                        }]
                    }
                }
            ],
            "features": [
                {
                    "modeId": "free-spins",
                    "priority": 100,
                    "trigger": {
                        "symbolId": "F",
                        "from": ["base"],
                        "entryThreshold": 3,
                        "timing": "initial"
                    },
                    "behavior": {
                        "kind": "additive",
                        "initialSpins": 3,
                        "retriggerThreshold": 4,
                        "retriggerSpins": 2,
                        "multiplier": {
                            "initial": 2,
                            "increment": 0,
                            "stepOn": "spin",
                            "resetPerSpin": false,
                            "multiplyCoins": false
                        }
                    }
                },
                {
                    "modeId": "hold-spin",
                    "priority": 50,
                    "trigger": {
                        "symbolId": "C",
                        "from": ["base"],
                        "entryThreshold": 3,
                        "timing": "initial"
                    },
                    "behavior": {
                        "kind": "reset",
                        "initialSpins": 3,
                        "carryTriggerHolds": true,
                        "fullGridBonus": "20000000",
                        "multiplier": {
                            "initial": 1,
                            "increment": 0,
                            "stepOn": "spin",
                            "resetPerSpin": false,
                            "multiplyCoins": false
                        }
                    }
                }
            ]
        });
        assert_forced_matches_natural_conditional_mean(siblings, "simultaneous-fs-plus-hold-spin");
    }

    #[test]
    fn forced_symbol_conversion_starts_at_zero_progress() {
        let mut doc: serde_json::Value = serde_json::from_str(include_str!(
            "../../tests/fixtures/symbol-conversion-v8.json"
        ))
        .expect("fixture JSON");
        // Markers arrive in bursts, so stages differ between features.
        doc["modes"][1]["strips"] = json!([
            ["M", "M", "A", "B", "X", "X", "S", "C"],
            ["M", "X", "B", "D", "X", "M", "A", "S"],
            ["M", "C", "X", "S", "X", "A", "B", "X"],
            ["D", "M", "X", "A", "C", "X", "S", "M"],
            ["X", "B", "M", "D", "X", "S", "X", "A"]
        ]);
        assert_forced_matches_natural_conditional_mean(doc, "symbol-conversion");
    }
}
