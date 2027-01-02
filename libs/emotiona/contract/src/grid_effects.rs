use crate::{
    Amount, Definition,
    composed::{GridDimensions, HeldCell, HoldScope},
    independent::CellDraws,
    lines::reveal_step,
    require,
    resolution::{ResolvedSnapshot, valid_id},
    round::{
        Context, Effect, Evaluation, ForcedRound, GeneratedRound, Payload, RoundError, Rules,
        play_round_with_event_budget,
    },
    stream::Seed,
    win_rules::{Layout, WinRules},
};
use serde::{Deserialize, Serialize};
use std::{cell::RefCell, num::NonZeroU32};

pub const EVALUATOR_VERSION: u32 = 7;
pub const ROUND_COUNTER_THRESHOLD: u32 = 7;
pub const ROUND_COUNTER_ACTION_ID: &str = "round-counter-mystery";
pub const MAX_ROUND_COUNTER_COMBINATIONS: u64 = 1_000_000;
pub const MAX_ROUND_COUNTER_PATH_CHECKS: u64 = 10_000_000;
const MAX_REPEATS: u8 = 8;
pub const MAX_UNTIL_NO_WIN_REPEATS: u8 = 32;
const MAX_ACTIONS: usize = 8;
const MAX_CASCADE_MULTIPLIERS: usize = 9;
pub(crate) const MAX_WEIGHT: u32 = 10_000;
const MAX_COIN: u64 = 1_000_000_000_000;

type Position = [usize; 2];
type Grid = [[Option<String>; 3]; 5];
type Mask = [[bool; 3]; 5];

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RoundCounterConfig {
    pub marker_symbol_id: String,
    pub wild_symbol_id: String,
    pub threshold: u32,
}

fn present_round_counter<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> Result<Option<RoundCounterConfig>, D::Error> {
    RoundCounterConfig::deserialize(input).map(Some)
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ReelShift {
    pub marker: String,
    pub reels: Vec<usize>,
}

fn present_reel_shift<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> Result<Option<ReelShift>, D::Error> {
    ReelShift::deserialize(input).map(Some)
}

/// Value symbols leave together, the rest fall and each reel's next stops enter
/// from above. `leave` is omitted for the default, which removes them even when
/// no collector pays for them.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SymbolDrops {
    pub collector: String,
    pub values: Vec<(String, Amount)>,
    #[serde(
        default,
        deserialize_with = "present_leave",
        skip_serializing_if = "Option::is_none"
    )]
    pub leave: Option<DropLeave>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum DropLeave {
    Collected,
}

impl SymbolDrops {
    pub fn value(&self, symbol: &str) -> Option<Amount> {
        self.values
            .iter()
            .find(|(id, _)| id == symbol)
            .map(|&(_, amount)| amount)
    }

    pub fn only_when_collected(&self) -> bool {
        self.leave == Some(DropLeave::Collected)
    }
}

fn present_leave<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> Result<Option<DropLeave>, D::Error> {
    DropLeave::deserialize(input).map(Some)
}

fn present_symbol_drops<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> Result<Option<Box<SymbolDrops>>, D::Error> {
    Box::<SymbolDrops>::deserialize(input).map(Some)
}

pub(crate) fn matching_preceding_stop<T: PartialEq>(
    strip: &[T],
    stop: usize,
    marker: &T,
) -> Option<usize> {
    let preceding = if stop == 0 { strip.len() - 1 } else { stop - 1 };
    (&strip[preceding] == marker).then_some(preceding)
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub(crate) repeat: Repeat,
    pub(crate) limit: u8,
    #[serde(
        default,
        rename = "untilNoWin",
        deserialize_with = "present_bool",
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) until_no_win: Option<bool>,
    /// Base-spin factor for each winning grid in turn; the last one holds.
    #[serde(
        default,
        rename = "cascadeMultipliers",
        deserialize_with = "present_multipliers",
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) cascade_multipliers: Option<Vec<u32>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) refill: Vec<(String, u32)>,
    pub(crate) actions: Vec<Action>,
    #[serde(
        default,
        rename = "roundCounter",
        deserialize_with = "present_round_counter",
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) round_counter: Option<RoundCounterConfig>,
    #[serde(
        default,
        rename = "reelShift",
        deserialize_with = "present_reel_shift",
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) reel_shift: Option<ReelShift>,
    #[serde(
        default,
        rename = "symbolDrops",
        deserialize_with = "present_symbol_drops",
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) symbol_drops: Option<Box<SymbolDrops>>,
}

fn present_bool<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Option<bool>, D::Error> {
    bool::deserialize(input).map(Some)
}

fn present_multipliers<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> Result<Option<Vec<u32>>, D::Error> {
    Vec::deserialize(input).map(Some)
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Repeat {
    None,
    Cascade,
    Respin,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Action {
    pub id: String,
    pub kind: ActionKind,
    pub select: Selection,
    #[serde(
        default,
        deserialize_with = "coin_values",
        skip_serializing_if = "Option::is_none"
    )]
    pub values: Option<Vec<(Amount, u32)>>,
    #[serde(
        default,
        deserialize_with = "present_scope",
        skip_serializing_if = "Option::is_none"
    )]
    pub scope: Option<HoldScope>,
    /// A Collect condition: the action runs only when this symbol is visible on
    /// the starting grid, and multiplies what it collects by the visible count.
    #[serde(
        default,
        deserialize_with = "present_marker",
        skip_serializing_if = "Option::is_none"
    )]
    pub marker: Option<String>,
}

fn present_marker<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Option<String>, D::Error> {
    String::deserialize(input).map(Some)
}

fn present_scope<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> Result<Option<HoldScope>, D::Error> {
    HoldScope::deserialize(input).map(Some)
}

fn coin_values<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> Result<Option<Vec<(Amount, u32)>>, D::Error> {
    Vec::deserialize(input).map(Some)
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ActionKind {
    Mystery,
    Expand,
    Hold,
    Collect,
    Lock,
    Remove,
    Refill,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
pub enum Selection {
    All,
    Symbol { id: String },
    Position { column: usize, row: usize },
    Random,
}

impl Config {
    pub fn repeat(&self) -> Repeat {
        self.repeat
    }

    pub fn limit(&self) -> u8 {
        self.limit
    }

    pub fn is_until_no_win(&self) -> bool {
        self.until_no_win == Some(true)
    }

    pub fn cascade_multipliers(&self) -> &[u32] {
        self.cascade_multipliers.as_deref().unwrap_or_default()
    }

    /// Whether these settings name a list at all, even an empty one.
    pub(crate) fn lists_cascade_multipliers(&self) -> bool {
        self.cascade_multipliers.is_some()
    }

    /// Factor for the given winning grid of a spin, counted from one.
    pub(crate) fn cascade_multiplier(&self, winning_grid: u32) -> u32 {
        cascade_multiplier(self.cascade_multipliers(), winning_grid)
    }

    pub(crate) fn largest_cascade_multiplier(&self) -> u32 {
        self.cascade_multipliers()
            .iter()
            .copied()
            .max()
            .unwrap_or(1)
    }

    /// The settings a feature takes over from the base mode. The cascade
    /// multipliers stay with the base spin.
    pub(crate) fn without_cascade_multipliers(&self) -> Self {
        Self {
            cascade_multipliers: None,
            ..self.clone()
        }
    }

    pub fn refill(&self) -> &[(String, u32)] {
        &self.refill
    }

    pub fn actions(&self) -> &[Action] {
        &self.actions
    }

    pub fn round_counter(&self) -> Option<&RoundCounterConfig> {
        self.round_counter.as_ref()
    }

    pub fn reel_shift(&self) -> Option<&ReelShift> {
        self.reel_shift.as_ref()
    }

    pub fn symbol_drops(&self) -> Option<&SymbolDrops> {
        self.symbol_drops.as_deref()
    }

    pub(crate) fn uses_refill(&self) -> bool {
        (self.repeat != Repeat::None
            || self
                .actions
                .iter()
                .any(|action| matches!(action.kind, ActionKind::Mystery | ActionKind::Refill)))
            && !self.refill.is_empty()
    }

    pub(crate) fn has_collect_actions(&self) -> bool {
        self.actions
            .iter()
            .any(|action| action.kind == ActionKind::Collect && action.values.is_some())
    }

    pub fn has_marker_collect(&self) -> bool {
        self.actions.iter().any(|action| action.marker.is_some())
    }

    pub(crate) fn has_coin_actions(&self) -> bool {
        self.actions.iter().any(|action| {
            matches!(action.kind, ActionKind::Collect | ActionKind::Lock) && action.values.is_some()
        })
    }

    pub(crate) fn collect_values(&self, action_id: &str) -> Option<&[(Amount, u32)]> {
        self.actions
            .iter()
            .find(|action| action.kind == ActionKind::Collect && action.id == action_id)
            .and_then(|action| action.values.as_deref())
    }

    pub(crate) fn coin_values(&self, action_id: &str) -> Option<&[(Amount, u32)]> {
        self.actions
            .iter()
            .find(|action| {
                matches!(action.kind, ActionKind::Collect | ActionKind::Lock)
                    && action.id == action_id
            })
            .and_then(|action| action.values.as_deref())
    }

    pub(crate) fn with_patched_weights(
        &self,
        definition: &Definition,
        rules: &WinRules,
        refill: Option<Vec<(String, u32)>>,
        collect: &[(String, Vec<(Amount, u32)>)],
    ) -> Result<Self, &'static str> {
        let mut next = self.clone();
        if let Some(refill) = refill {
            next.refill = refill;
        }
        for (action_id, values) in collect {
            let action = next
                .actions
                .iter_mut()
                .find(|action| action.kind == ActionKind::Collect && action.id == *action_id)
                .ok_or("unknown grid collect action")?;
            action.values = Some(values.clone());
        }
        next.normalize(definition, rules)?;
        Ok(next)
    }

    pub(crate) fn with_patched_weights_v8(
        &self,
        symbols: &[String],
        dimensions: GridDimensions,
        layout: Option<&Layout>,
        refill: Option<Vec<(String, u32)>>,
        coin_updates: &[(String, Vec<(Amount, u32)>)],
    ) -> Result<Self, &'static str> {
        let mut next = self.clone();
        if let Some(refill) = refill {
            next.refill = refill;
        }
        for (action_id, values) in coin_updates {
            let action = next
                .actions
                .iter_mut()
                .find(|action| {
                    matches!(action.kind, ActionKind::Collect | ActionKind::Lock)
                        && action.id == *action_id
                })
                .ok_or("unknown grid coin action")?;
            action.values = Some(values.clone());
        }
        next.normalize_for_v8(symbols, dimensions, layout)?;
        Ok(next)
    }

    pub(crate) fn actions_iter(&self) -> impl Iterator<Item = &Action> {
        self.actions.iter()
    }

    pub(crate) fn has_lock_actions(&self) -> bool {
        self.actions
            .iter()
            .any(|action| action.kind == ActionKind::Lock)
    }

    pub(crate) fn lock_values(&self) -> Option<&[(Amount, u32)]> {
        self.actions
            .iter()
            .find(|action| action.kind == ActionKind::Lock)
            .and_then(|action| action.values.as_deref())
    }

    pub(crate) fn has_feature_scoped_hold(&self) -> bool {
        self.actions.iter().any(|action| {
            action.kind == ActionKind::Hold && action.scope == Some(HoldScope::Feature)
        })
    }

    pub(crate) fn cascade_limit(&self) -> u8 {
        if self.repeat == Repeat::Cascade {
            self.limit
        } else {
            0
        }
    }

    pub(crate) fn can_remove_trigger_symbol(
        &self,
        symbol_id: &str,
        layout: Option<&Layout>,
    ) -> bool {
        self.actions.iter().any(|action| {
            matches!(action.kind, ActionKind::Collect | ActionKind::Remove)
                && match &action.select {
                    Selection::All | Selection::Random => true,
                    Selection::Symbol { id } => id == symbol_id,
                    Selection::Position { column, row } => {
                        layout.is_none_or(|l| l.is_active([*column, *row]))
                    }
                }
        })
    }

    pub(crate) fn check_coin_overflow(
        &self,
        active_cells: usize,
        max_coin_mult: u32,
    ) -> Result<(), &'static str> {
        let cells = active_cells as u128;
        let mult = u128::from(max_coin_mult);
        for action in &self.actions {
            if let Some(values) = &action.values {
                let markers = if action.marker.is_some() { cells } else { 1 };
                for (amount, _) in values {
                    let scaled = u128::from(amount.0)
                        .checked_mul(cells)
                        .and_then(|v| v.checked_mul(mult))
                        .and_then(|v| v.checked_mul(markers))
                        .ok_or("Coin award can exceed the exact payout limit")?;
                    require(
                        scaled <= u128::from(u64::MAX),
                        "Coin award can exceed the exact payout limit",
                    )?;
                }
            }
        }
        Ok(())
    }

    pub(crate) fn normalize(
        &mut self,
        definition: &Definition,
        rules: &WinRules,
    ) -> Result<(), &'static str> {
        require(
            self.until_no_win.is_none(),
            "Evaluator 7 does not support untilNoWin cascades",
        )?;
        require(
            self.cascade_multipliers.is_none(),
            "Evaluator 7 does not support cascade multipliers",
        )?;
        require(
            self.repeat != Repeat::None,
            "Evaluator 7 requires cascade or respin repeat",
        )?;
        require(
            !self.has_marker_collect(),
            "Evaluator 7 does not support marker conditions",
        )?;
        require(
            !self.has_lock_actions() && self.actions.iter().all(|a| a.scope.is_none()),
            "Evaluator 7 does not support lock actions or hold scopes",
        )?;
        require(
            self.round_counter.is_none(),
            "Evaluator 7 does not support round counters",
        )?;
        require(
            self.reel_shift.is_none(),
            "Evaluator 7 does not support reel shifts",
        )?;
        require(
            self.symbol_drops.is_none(),
            "Evaluator 7 does not support symbol drops",
        )?;
        require(
            (1..=MAX_REPEATS).contains(&self.limit),
            "invalid grid repeat limit",
        )?;
        require(self.actions.len() <= MAX_ACTIONS, "too many grid actions")?;
        require(
            self.refill.len() <= definition.symbols.len()
                && self
                    .refill
                    .iter()
                    .all(|(id, _)| definition.symbols.contains(id)),
            "unknown grid refill symbol",
        )?;
        normalize_weights(&mut self.refill)?;
        let mut ids = std::collections::HashSet::new();
        for action in &mut self.actions {
            require(
                valid_id(&action.id)
                    && !matches!(
                        action.id.as_str(),
                        "cascade" | "respin" | "forced-grid" | "carry-lock" | "symbol-convert"
                    )
                    && ids.insert(action.id.as_str()),
                "invalid or duplicate grid action ID",
            )?;
            match &action.select {
                Selection::Symbol { id } => require(
                    definition.symbols.contains(id) && !matches!(action.kind, ActionKind::Refill),
                    "invalid grid action symbol",
                )?,
                Selection::Position { column, row } => {
                    require(
                        *column < 5
                            && *row < 3
                            && rules
                                .layout()
                                .is_none_or(|layout| layout.is_active([*column, *row])),
                        "invalid grid position",
                    )?;
                }
                _ => (),
            }
            match (action.kind, &mut action.values) {
                (ActionKind::Collect, Some(values)) => {
                    require(
                        values.len() <= 8
                            && values
                                .iter()
                                .all(|(amount, _)| (1..=MAX_COIN).contains(&amount.0)),
                        "invalid weighted coin values",
                    )?;
                    normalize_weights(values)?;
                }
                (ActionKind::Collect, None) | (_, Some(_)) => {
                    return Err("coin values are required only for collection");
                }
                _ => (),
            }
        }
        Ok(())
    }

    /// The list's own rules, which hold even for settings whose list a feature
    /// mode drops.
    pub(crate) fn check_cascade_multipliers(&self) -> Result<(), &'static str> {
        let Some(list) = &self.cascade_multipliers else {
            return Ok(());
        };
        require(
            self.repeat == Repeat::Cascade,
            "cascadeMultipliers require cascade repeat",
        )?;
        require(
            (1..=MAX_CASCADE_MULTIPLIERS).contains(&list.len())
                && list.iter().all(|&factor| factor > 0)
                && list.is_sorted(),
            "cascadeMultipliers need one to nine positive values that never decrease",
        )
    }

    pub(crate) fn normalize_for_v8(
        &mut self,
        symbols: &[String],
        dimensions: GridDimensions,
        layout: Option<&Layout>,
    ) -> Result<(), &'static str> {
        if self.until_no_win == Some(false) {
            self.until_no_win = None;
        }
        let until_no_win = self.is_until_no_win();
        match self.repeat {
            Repeat::None => {
                require(!until_no_win, "untilNoWin requires cascade repeat")?;
                require(self.limit == 0, "repeat 'none' requires limit 0")?;
            }
            Repeat::Cascade => {
                if until_no_win {
                    require(
                        self.limit == MAX_UNTIL_NO_WIN_REPEATS,
                        "untilNoWin cascades require limit 32",
                    )?;
                } else {
                    require(
                        (1..=MAX_REPEATS).contains(&self.limit),
                        "invalid grid repeat limit",
                    )?;
                }
            }
            Repeat::Respin => {
                require(!until_no_win, "untilNoWin requires cascade repeat")?;
                require(
                    (1..=MAX_REPEATS).contains(&self.limit),
                    "invalid grid repeat limit",
                )?;
            }
        }
        if until_no_win {
            require(
                !self
                    .actions
                    .iter()
                    .any(|action| matches!(action.kind, ActionKind::Hold | ActionKind::Lock)),
                "untilNoWin cascades cannot include hold or lock actions",
            )?;
        }
        self.check_cascade_multipliers()?;
        if let Some(shift) = &self.reel_shift {
            require(
                self.repeat == Repeat::None
                    && self.actions.is_empty()
                    && self.round_counter.is_none(),
                "reelShift excludes repeats and other grid actions",
            )?;
            require(
                symbols.contains(&shift.marker),
                "the reel shift marker must be an enabled symbol",
            )?;
            require(
                !shift.reels.is_empty()
                    && shift.reels.iter().all(|&reel| reel < dimensions.reels)
                    && shift.reels.windows(2).all(|pair| pair[0] < pair[1]),
                "reelShift requires sorted distinct in-range reels",
            )?;
            require(
                layout.is_none_or(|layout| {
                    (0..dimensions.reels).all(|reel| {
                        (1..dimensions.rows).all(|row| {
                            !layout.is_active([reel, row]) || layout.is_active([reel, row - 1])
                        })
                    })
                }),
                "reelShift requires contiguous active rows from the top",
            )?;
        }
        if let Some(drops) = &mut self.symbol_drops {
            require(
                self.repeat == Repeat::None
                    && self.actions.is_empty()
                    && self.reel_shift.is_none()
                    && self.round_counter.is_none(),
                "symbolDrops excludes repeats, grid actions, reel shifts and round counters",
            )?;
            require(
                symbols.contains(&drops.collector),
                "the symbol drop collector must be an enabled symbol",
            )?;
            drops.values.sort_unstable_by(|a, b| a.0.cmp(&b.0));
            require(
                (1..=8).contains(&drops.values.len())
                    && drops.values.windows(2).all(|pair| pair[0].0 != pair[1].0),
                "symbolDrops needs one to eight distinct value symbols",
            )?;
            require(
                drops.values.iter().all(|(id, amount)| {
                    symbols.contains(id)
                        && *id != drops.collector
                        && (1..=MAX_COIN).contains(&amount.0)
                }),
                "invalid symbol drop value",
            )?;
        }
        require(self.actions.len() <= MAX_ACTIONS, "too many grid actions")?;
        let needs_refill = self.repeat != Repeat::None
            || self
                .actions
                .iter()
                .any(|action| matches!(action.kind, ActionKind::Mystery | ActionKind::Refill));
        if needs_refill {
            require(
                self.refill.len() <= symbols.len()
                    && self.refill.iter().all(|(id, _)| symbols.contains(id)),
                "unknown grid refill symbol",
            )?;
            normalize_weights(&mut self.refill)?;
        } else {
            require(
                self.refill.is_empty(),
                "unused grid refill weights must be omitted when repeat is none",
            )?;
        }
        let mut ids = std::collections::HashSet::new();
        for action in &mut self.actions {
            require(
                valid_id(&action.id)
                    && !matches!(
                        action.id.as_str(),
                        "cascade" | "respin" | "forced-grid" | "carry-lock" | "symbol-convert"
                    )
                    && ids.insert(action.id.as_str()),
                "invalid or duplicate grid action ID",
            )?;
            match action.kind {
                ActionKind::Hold => {
                    if action.scope == Some(HoldScope::Spin) {
                        action.scope = None;
                    }
                }
                ActionKind::Lock => {
                    require(
                        action.scope != Some(HoldScope::Spin),
                        "lock actions require feature scope",
                    )?;
                    action.scope = Some(HoldScope::Feature);
                }
                _ => {
                    require(
                        action.scope.is_none(),
                        "hold scope is allowed only on hold or lock actions",
                    )?;
                }
            }
            if let Some(marker) = &action.marker {
                require(
                    action.kind == ActionKind::Collect,
                    "a marker condition is allowed only on collect actions",
                )?;
                require(
                    symbols.contains(marker),
                    "the collect marker must be an enabled symbol",
                )?;
                require(
                    self.repeat == Repeat::None,
                    "a marker condition requires repeat 'none'",
                )?;
            }
            match &action.select {
                Selection::Symbol { id } => require(
                    symbols.contains(id) && !matches!(action.kind, ActionKind::Refill),
                    "invalid grid action symbol",
                )?,
                Selection::Position { column, row } => {
                    require(
                        *column < dimensions.reels
                            && *row < dimensions.rows
                            && layout.is_none_or(|l| l.is_active([*column, *row])),
                        "invalid grid position",
                    )?;
                }
                _ => (),
            }
            match (action.kind, &mut action.values) {
                (ActionKind::Collect | ActionKind::Lock, Some(values)) => {
                    require(
                        values.len() <= 8
                            && values
                                .iter()
                                .all(|(amount, _)| (1..=MAX_COIN).contains(&amount.0)),
                        "invalid weighted coin values",
                    )?;
                    normalize_weights(values)?;
                }
                (ActionKind::Collect | ActionKind::Lock, None) | (_, Some(_)) => {
                    return Err("coin values are required only for collection and lock actions");
                }
                _ => (),
            }
        }
        if let Some(rc) = &self.round_counter {
            require(
                self.repeat == Repeat::None && self.limit == 0,
                "roundCounter requires repeat 'none' with limit 0",
            )?;
            require(
                self.actions.is_empty(),
                "roundCounter excludes other grid actions",
            )?;
            require(
                self.refill.is_empty(),
                "roundCounter requires empty refill weights",
            )?;
            require(
                rc.threshold == ROUND_COUNTER_THRESHOLD,
                "roundCounter threshold must be 7",
            )?;
            require(
                symbols.contains(&rc.marker_symbol_id)
                    && symbols.contains(&rc.wild_symbol_id)
                    && rc.marker_symbol_id != rc.wild_symbol_id,
                "roundCounter requires distinct enabled marker and wild symbols",
            )?;
        }
        Ok(())
    }
}

pub(crate) fn normalize_weights<T: Ord>(rows: &mut [(T, u32)]) -> Result<(), &'static str> {
    require(
        !rows.is_empty()
            && rows
                .iter()
                .all(|(_, weight)| (1..=MAX_WEIGHT).contains(weight)),
        "invalid grid choice weights",
    )?;
    rows.sort_unstable();
    require(
        rows.windows(2).all(|pair| pair[0].0 < pair[1].0),
        "duplicate grid choice",
    )?;
    let divisor = rows.iter().fold(0, |mut a, &(_, mut b)| {
        while b != 0 {
            (a, b) = (b, a % b);
        }
        a
    });
    for (_, weight) in rows {
        *weight /= divisor;
    }
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Transformation {
    pub action: String,
    pub operation: &'static str,
    pub before: Vec<Vec<Option<String>>>,
    pub after: Vec<Vec<Option<String>>>,
    pub positions: Vec<Position>,
    pub held: Vec<Position>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub held_cells: Vec<HeldCell>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub locked_values: Vec<(Position, Amount)>,
    pub draw_sequences: Vec<usize>,
    pub collected: Amount,
    /// A marker collection records the coin sum before multiplying it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtotal: Option<Amount>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub marker_count: Option<u32>,
    /// Ordered triples of reel index, original stop and final stop.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reel_moves: Vec<[usize; 3]>,
}

pub(crate) fn play(
    resolved: &ResolvedSnapshot,
    seed: Seed,
    rules: Rules,
    event_bytes: Option<usize>,
    forced: Option<&str>,
) -> Result<GeneratedRound, RoundError> {
    let config = resolved
        .grid_effects()
        .ok_or(RoundError::UnsupportedEvaluatorVersion)?;
    let win_rules = resolved
        .win_rules()
        .ok_or(RoundError::UnsupportedEvaluatorVersion)?;
    let definition = &resolved.snapshot().definition;
    if forced.is_some_and(|symbol| !definition.symbols.iter().any(|id| id == symbol)) {
        return Err(RoundError::InvalidId);
    }
    let evaluator = GridRound {
        win_rules,
        config,
        cells: CellDraws::new(definition),
        forced,
        state: RefCell::new(State {
            inactive: std::array::from_fn(|column| {
                std::array::from_fn(|row| {
                    win_rules
                        .layout()
                        .is_some_and(|layout| !layout.is_active([column, row]))
                })
            }),
            ..State::default()
        }),
    };
    play_round_with_event_budget(resolved, seed, rules, &evaluator, event_bytes)
}

/// The API exposes only the scenario events from a forced play.
pub fn test_grid_effects(
    resolved: &ResolvedSnapshot,
    seed: Seed,
    rules: Rules,
    event_bytes: usize,
    symbol: &str,
) -> Result<ForcedRound, RoundError> {
    play(resolved, seed, rules, Some(event_bytes), Some(symbol)).map(ForcedRound)
}

struct GridRound<'a> {
    win_rules: &'a WinRules,
    config: &'a Config,
    cells: Option<CellDraws<'a>>,
    forced: Option<&'a str>,
    state: RefCell<State<'a>>,
}

#[derive(Default)]
struct State<'a> {
    grid: Grid,
    held: Mask,
    inactive: Mask,
    stage: Stage<'a>,
    repeats: u8,
}

#[derive(Default)]
enum Stage<'a> {
    #[default]
    Reveal,
    Action(usize),
    Select {
        action: usize,
        positions: Vec<Position>,
    },
    Work(Work<'a>),
    Evaluate,
    CollectCredit {
        action: usize,
        sequence: usize,
        amount: Amount,
    },
    Credit {
        trace: usize,
        next: usize,
    },
}

#[derive(Clone, Copy)]
enum Operation<'a> {
    Action(&'a Action),
    Repeat(Repeat),
    Forced(&'a str),
}

struct Work<'a> {
    operation: Operation<'a>,
    positions: Vec<Position>,
    drawn: Vec<usize>,
    next: usize,
}

fn positions() -> impl Iterator<Item = Position> {
    (0..5).flat_map(|column| (0..3).map(move |row| [column, row]))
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
    unreachable!("the draw is in range")
}

fn draw_value(context: &Context<'_>, sequence: usize) -> Result<u32, &'static str> {
    match context.events().get(sequence).map(|event| &event.payload) {
        Some(Payload::Drawn { value, .. }) => Ok(*value),
        _ => Err("missing grid draw"),
    }
}

fn drop_symbols(grid: &mut Grid, held: &Mask) {
    for (column, locked) in grid.iter_mut().zip(held) {
        // A sticky cell is a fixed barrier within its reel.
        let mut bottom = column.len();
        for row in (0..column.len()).rev() {
            if locked[row] {
                bottom = row;
            } else if column[row].is_some() {
                bottom -= 1;
                column.swap(row, bottom);
            }
        }
    }
}

impl<'a> GridRound<'a> {
    fn advance(
        &self,
        state: &mut State<'a>,
        context: &Context<'_>,
    ) -> Result<Effect, &'static str> {
        let sequence = context.events().len();
        loop {
            match std::mem::take(&mut state.stage) {
                Stage::Reveal => {
                    if let Some(effect) = reveal_step(context, self.cells.as_ref())? {
                        state.stage = Stage::Reveal;
                        return Ok(effect);
                    }
                    let columns = match &context.events()[sequence - 1].payload {
                        Payload::GridRevealed { columns, .. }
                        | Payload::CellsRevealed { columns, .. } => columns,
                        _ => return Err("missing starting grid"),
                    };
                    state.grid = std::array::from_fn(|column| {
                        std::array::from_fn(|row| {
                            columns
                                .get(column)
                                .and_then(|col| col.get(row))
                                .cloned()
                                .flatten()
                        })
                    });
                    if let Some(symbol) = self.forced {
                        state.stage = Stage::Work(Work {
                            operation: Operation::Forced(symbol),
                            positions: positions()
                                .filter(|&[column, row]| !state.inactive[column][row])
                                .collect(),
                            drawn: Vec::new(),
                            next: 0,
                        });
                    } else {
                        state.stage = Stage::Action(0);
                    }
                }
                Stage::Action(index) => {
                    let Some(action) = self.config.actions.get(index) else {
                        state.stage = Stage::Evaluate;
                        continue;
                    };
                    let positions: Vec<_> = positions()
                        .filter(|&[column, row]| {
                            let symbol = &state.grid[column][row];
                            if state.blocked([column, row])
                                || (symbol.is_none() != matches!(action.kind, ActionKind::Refill))
                            {
                                return false;
                            }
                            match &action.select {
                                Selection::All | Selection::Random => true,
                                Selection::Symbol { id } => symbol.as_ref() == Some(id),
                                Selection::Position { column: c, row: r } => {
                                    (column, row) == (*c, *r)
                                }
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
                        state.stage = action_work(action, index, positions, Vec::new());
                    }
                }
                Stage::Select { action, positions } => {
                    let ticket = draw_value(context, sequence - 1)? as usize;
                    state.stage = action_work(
                        &self.config.actions[action],
                        action,
                        vec![positions[ticket]],
                        vec![sequence - 1],
                    );
                }
                Stage::Work(mut work) => {
                    let draw_start = usize::from(matches!(
                        work.operation,
                        Operation::Action(Action {
                            select: Selection::Random,
                            ..
                        })
                    ));
                    let (mut after, targets, name, id) = work.prepare(state);
                    let coin_values = match work.operation {
                        Operation::Action(action) => action.values.as_deref(),
                        _ => None,
                    };
                    let drawn = &work.drawn[draw_start..];
                    let slots = if coin_values.is_some() {
                        &work.positions
                    } else {
                        &targets
                    };
                    if let Some(&[column, row]) = slots.get(drawn.len()) {
                        let bound = coin_values
                            .map_or_else(|| weight_bound(&self.config.refill), weight_bound);
                        work.drawn.push(sequence);
                        state.stage = Stage::Work(work);
                        return Ok(Effect::Draw {
                            id: format!("grid-{sequence}-{column}-{row}"),
                            bound,
                        });
                    }
                    let mut collected = Amount(0);
                    for (&slot, &draw) in slots.iter().zip(drawn) {
                        let ticket = draw_value(context, draw)?;
                        let [column, row] = slot;
                        if let Some(values) = coin_values {
                            collected.0 += pick(values, ticket).0;
                            after[column][row] = None;
                        } else {
                            after[column][row] = Some(pick(&self.config.refill, ticket).clone());
                        }
                    }
                    let before = std::mem::replace(&mut state.grid, after);
                    let changed = positions()
                        .filter(|&[column, row]| before[column][row] != state.grid[column][row])
                        .collect();
                    let held = positions()
                        .filter(|&[column, row]| state.held[column][row])
                        .collect();
                    state.stage = if collected.0 > 0 {
                        Stage::CollectCredit {
                            action: work.next,
                            sequence,
                            amount: collected,
                        }
                    } else {
                        Stage::Action(work.next)
                    };
                    return Ok(Effect::TransformGrid(Box::new(Transformation {
                        action: id.to_owned(),
                        operation: name,
                        before: before
                            .into_iter()
                            .map(|col| col.into_iter().collect())
                            .collect(),
                        after: state.grid.iter().map(|col| col.to_vec()).collect(),
                        positions: changed,
                        held,
                        held_cells: Vec::new(),
                        locked_values: Vec::new(),
                        draw_sequences: work.drawn,
                        collected,
                        subtotal: None,
                        marker_count: None,
                        reel_moves: Vec::new(),
                    })));
                }
                Stage::CollectCredit {
                    action,
                    sequence,
                    amount,
                } => {
                    state.stage = Stage::Action(action);
                    return Ok(Effect::Credit {
                        id: format!("grid-{sequence}.collection"),
                        amount,
                    });
                }
                Stage::Evaluate => {
                    let grid = state
                        .grid
                        .each_ref()
                        .map(|column| column.each_ref().map(|id| id.as_deref().unwrap_or("")));
                    let mut candidates = self.win_rules.evaluate(context.definition(), &grid);
                    for candidate in &mut candidates {
                        candidate.id = format!("grid-{sequence}.{}", candidate.id);
                    }
                    state.stage = Stage::Credit {
                        trace: sequence,
                        next: 0,
                    };
                    return Ok(Effect::EvaluateWinRules { candidates });
                }
                Stage::Credit { trace, next } => {
                    let Payload::WinRulesEvaluated { candidates } =
                        &context.events()[trace].payload
                    else {
                        return Err("missing grid win trace");
                    };
                    if let Some((index, candidate)) = candidates
                        .iter()
                        .enumerate()
                        .skip(next)
                        .find(|(_, win)| win.accepted())
                    {
                        state.stage = Stage::Credit {
                            trace,
                            next: index + 1,
                        };
                        return Ok(Effect::Credit {
                            id: candidate.id.clone(),
                            amount: candidate.amount,
                        });
                    }
                    let repeat = self.config.repeat;
                    let selected = match repeat {
                        Repeat::None => Vec::new(),
                        Repeat::Cascade => {
                            let mut remove = [[false; 3]; 5];
                            for winner in candidates.iter().filter(|win| win.accepted()) {
                                for &[column, row] in &winner.positions {
                                    remove[column][row] = true;
                                }
                            }
                            positions()
                                .filter(|&[column, row]| {
                                    remove[column][row] && !state.blocked([column, row])
                                })
                                .collect::<Vec<_>>()
                        }
                        Repeat::Respin => positions()
                            .filter(|&position| !state.blocked(position))
                            .collect(),
                    };
                    if selected.is_empty()
                        || (matches!(repeat, Repeat::Respin) && state.repeats == self.config.limit)
                    {
                        return Ok(Effect::Finish);
                    }
                    if state.repeats == self.config.limit {
                        return Ok(Effect::GridRepeatLimit);
                    }
                    state.repeats += 1;
                    state.stage = Stage::Work(Work {
                        operation: Operation::Repeat(repeat),
                        positions: selected,
                        drawn: Vec::new(),
                        next: 0,
                    });
                }
            }
        }
    }
}

impl Evaluation for GridRound<'_> {
    fn version(&self) -> u32 {
        EVALUATOR_VERSION
    }

    fn step(&self, context: &Context<'_>) -> Result<Option<Effect>, &'static str> {
        self.advance(&mut self.state.borrow_mut(), context)
            .map(Some)
    }
}

impl State<'_> {
    fn blocked(&self, [column, row]: Position) -> bool {
        self.held[column][row] || self.inactive[column][row]
    }
}

fn action_work<'a>(
    action: &'a Action,
    index: usize,
    positions: Vec<Position>,
    drawn: Vec<usize>,
) -> Stage<'a> {
    Stage::Work(Work {
        operation: Operation::Action(action),
        positions,
        drawn,
        next: index + 1,
    })
}

impl<'a> Work<'a> {
    fn prepare(&self, state: &mut State<'_>) -> (Grid, Vec<Position>, &'static str, &'a str) {
        let mut after = state.grid.clone();
        let mut draws = Vec::new();
        let (name, id) = match self.operation {
            Operation::Forced(symbol) => {
                for &[column, row] in &self.positions {
                    after[column][row] = Some(symbol.to_owned());
                }
                ("forced-grid", "forced-grid")
            }
            Operation::Repeat(Repeat::None) => {
                unreachable!("Repeat::None never schedules a repeat work step")
            }
            Operation::Repeat(Repeat::Respin) => {
                draws.clone_from(&self.positions);
                ("respin", "respin")
            }
            Operation::Repeat(Repeat::Cascade) => {
                for &[column, row] in &self.positions {
                    after[column][row] = None;
                }
                let barriers = std::array::from_fn(|column| {
                    std::array::from_fn(|row| state.blocked([column, row]))
                });
                drop_symbols(&mut after, &barriers);
                draws.extend(positions().filter(|&[column, row]| {
                    !barriers[column][row] && after[column][row].is_none()
                }));
                ("cascade", "cascade")
            }
            Operation::Action(action) => {
                let name = match action.kind {
                    ActionKind::Mystery | ActionKind::Refill => {
                        draws.clone_from(&self.positions);
                        if matches!(action.kind, ActionKind::Mystery) {
                            "mystery"
                        } else {
                            "refill"
                        }
                    }
                    ActionKind::Hold => {
                        for &[column, row] in &self.positions {
                            state.held[column][row] = true;
                        }
                        "hold"
                    }
                    ActionKind::Remove => {
                        for &[column, row] in &self.positions {
                            after[column][row] = None;
                        }
                        "remove"
                    }
                    ActionKind::Collect | ActionKind::Lock => "collect",
                    ActionKind::Expand => {
                        for (column, cells) in after.iter_mut().enumerate() {
                            if let Some(&[_, row]) =
                                self.positions.iter().find(|position| position[0] == column)
                            {
                                let symbol = &state.grid[column][row];
                                for (row, cell) in cells.iter_mut().enumerate() {
                                    if !state.blocked([column, row]) {
                                        cell.clone_from(symbol);
                                    }
                                }
                            }
                        }
                        "expand"
                    }
                };
                (name, action.id.as_str())
            }
        };
        (after, draws, name, id)
    }
}

pub(crate) fn cascade_multiplier(list: &[u32], winning_grid: u32) -> u32 {
    let step = usize::try_from(winning_grid).unwrap_or(usize::MAX);
    list.get(step.min(list.len()).saturating_sub(1))
        .copied()
        .unwrap_or(1)
}

#[cfg(test)]
mod marker_overflow_tests {
    use super::*;

    #[test]
    fn a_marker_coin_is_bounded_by_both_cell_counts() {
        let mut config: Config = serde_json::from_value(serde_json::json!({
            "repeat": "none",
            "limit": 0,
            "actions": [{
                "id": "coins", "kind": "collect", "select": { "kind": "all" },
                "values": [["1000000000000", 1]], "marker": "M"
            }]
        }))
        .unwrap();
        // 10^12 * 4296^2 exceeds u64; the unguarded coin does not.
        assert!(config.check_coin_overflow(4_294, 1).is_ok());
        assert!(config.check_coin_overflow(4_296, 1).is_err());
        config.actions[0].marker = None;
        assert!(config.check_coin_overflow(4_296, 1).is_ok());
    }
}
