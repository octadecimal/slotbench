//! Unified composable Evaluator 8 (`emotiona-composed-math`) domain types and validation.
mod drops;
mod engine;
mod fast;

pub(crate) use drops::validate_symbol_drops;
pub(crate) use engine::{CONVERSION_PROGRESS, play, play_with_counter};
pub use engine::{ForcedComposedOptions, forced_composed_round};
pub(crate) use fast::{FastBaseSpin, fast_base_spin, fast_forced_features};
pub use fast::{fast_outcome, fast_outcome_with_draws};

use crate::{
    Amount, Award,
    grid_effects::{self, ActionKind, Selection},
    require,
    resolution::valid_id,
    win_rules::{Layout, WinRules},
};
use serde::{Deserialize, Serialize};
use std::cmp::Reverse;
use std::collections::BTreeSet;
use std::sync::OnceLock;

pub const EVALUATOR_VERSION: u32 = 8;
pub const MAX_BYTES_V8: usize = 1024 * 1024;
pub const MAX_STEPS_V8: u32 = 16_384;
pub const MAX_REELS: usize = 8;
pub const MAX_ROWS: usize = 8;
pub const MAX_CELLS: usize = 64;
pub const MAX_FEATURES: usize = 8;
pub const MAX_LINES_V8: usize = 1024;
pub const MAX_AWARDS_V8: usize = 128 * MAX_REELS;
pub const COMPOSED_MATH_TAG: &str = "emotiona-composed-math";

/// Symbol conversion Free Spins start with this many spins.
pub const CONVERSION_SPINS: u32 = 8;
/// Collected markers that unlock the next symbol type.
pub const CONVERSION_STAGE_MARKERS: u32 = 3;
/// Symbol types a conversion feature unlocks, in order.
pub const CONVERSION_STAGES: u32 = 4;
/// Spins each newly unlocked stage adds.
pub const CONVERSION_STAGE_SPINS: u32 = 2;
/// Progress is clamped here: later markers add nothing.
pub const CONVERSION_MAX_PROGRESS: u32 = CONVERSION_STAGE_MARKERS * CONVERSION_STAGES;
/// The built-in action and operation of a conversion transformation.
pub const CONVERSION_ACTION_ID: &str = "symbol-convert";

/// The multiplier of a behavior that has none of its own.
const NEUTRAL_MULTIPLIER: MultiplierConfig = MultiplierConfig {
    initial: 1,
    increment: 0,
    step_on: StepOn::Spin,
    reset_per_spin: false,
    multiply_coins: false,
};
pub const BASE_WAGER: Amount = Amount(1_000_000);
pub const MAX_WAGER_COST: Amount = Amount(10_000_000_000);

pub const DEFAULT_DIMENSIONS: GridDimensions = GridDimensions { reels: 5, rows: 3 };

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum WagerMode {
    AnteBet {
        id: String,
        cost: Amount,
    },
    BuyBonus {
        id: String,
        cost: Amount,
        feature_mode_id: String,
    },
}

impl WagerMode {
    pub fn id(&self) -> &str {
        match self {
            Self::AnteBet { id, .. } | Self::BuyBonus { id, .. } => id,
        }
    }

    pub fn cost(&self) -> Amount {
        match self {
            Self::AnteBet { cost, .. } | Self::BuyBonus { cost, .. } => *cost,
        }
    }

    pub fn is_buy_bonus(&self) -> bool {
        matches!(self, Self::BuyBonus { .. })
    }

    pub fn is_ante_bet(&self) -> bool {
        matches!(self, Self::AnteBet { .. })
    }

    pub fn feature_mode_id(&self) -> Option<&str> {
        match self {
            Self::BuyBonus {
                feature_mode_id, ..
            } => Some(feature_mode_id),
            Self::AnteBet { .. } => None,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct GridDimensions {
    pub reels: usize,
    pub rows: usize,
}

impl Default for GridDimensions {
    fn default() -> Self {
        DEFAULT_DIMENSIONS
    }
}

impl GridDimensions {
    pub fn validate(self) -> Result<(), &'static str> {
        require(
            (1..=MAX_REELS).contains(&self.reels)
                && (1..=MAX_ROWS).contains(&self.rows)
                && self.reels.saturating_mul(self.rows) <= MAX_CELLS,
            "invalid grid dimensions",
        )
    }

    pub const fn cells(self) -> usize {
        self.reels * self.rows
    }

    pub fn positions(self) -> impl Iterator<Item = [usize; 2]> {
        (0..self.reels).flat_map(move |reel| (0..self.rows).map(move |row| [reel, row]))
    }

    pub const fn bit(self, [reel, row]: [usize; 2]) -> u64 {
        1_u64 << (reel * self.rows + row)
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum HoldScope {
    #[default]
    Spin,
    Feature,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HeldCell {
    pub position: [usize; 2],
    pub scope: HoldScope,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum TriggerTiming {
    Initial,
    Settled,
    Accumulated,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum StepOn {
    Spin,
    Cascade,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MultiplierConfig {
    pub initial: u32,
    pub increment: u32,
    pub step_on: StepOn,
    pub reset_per_spin: bool,
    pub multiply_coins: bool,
}

impl MultiplierConfig {
    pub fn max_feature_multiplier(self, cascade_limit: u8) -> Result<u32, &'static str> {
        require(self.initial > 0, "Invalid feature starting multiplier")?;
        require(
            !(self.step_on == StepOn::Spin && self.reset_per_spin),
            "Spin-stepped multipliers cannot reset per spin",
        )?;
        let steps = if self.step_on == StepOn::Cascade && self.reset_per_spin {
            u128::from(cascade_limit)
        } else {
            u128::from(MAX_STEPS_V8)
        };
        let max = u128::from(self.increment)
            .checked_mul(steps)
            .and_then(|increase| u128::from(self.initial).checked_add(increase))
            .ok_or("Feature multiplier can exceed the counter limit")?;
        u32::try_from(max).map_err(|_| "Feature multiplier can exceed the counter limit")
    }

    pub fn max_coin_multiplier(self, cascade_limit: u8) -> Result<u32, &'static str> {
        let max_feature = self.max_feature_multiplier(cascade_limit)?;
        Ok(if self.multiply_coins { max_feature } else { 1 })
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FeatureTrigger {
    pub symbol_id: String,
    pub from: Vec<String>,
    pub entry_threshold: usize,
    pub timing: TriggerTiming,
}

fn present_amount<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Option<Amount>, D::Error> {
    Amount::deserialize(input).map(Some)
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum FeatureBehavior {
    Additive {
        initial_spins: u32,
        retrigger_threshold: usize,
        retrigger_spins: u32,
        multiplier: MultiplierConfig,
    },
    Reset {
        initial_spins: u32,
        carry_trigger_holds: bool,
        #[serde(
            default,
            deserialize_with = "present_amount",
            skip_serializing_if = "Option::is_none"
        )]
        full_grid_bonus: Option<Amount>,
        multiplier: MultiplierConfig,
    },
    /// Markers collected during the feature unlock `sources` in order. Every
    /// copy of an unlocked type shows `destination`.
    SymbolConversion {
        sources: Vec<String>,
        destination: String,
    },
}

impl FeatureBehavior {
    pub fn multiplier(&self) -> MultiplierConfig {
        match self {
            Self::Additive { multiplier, .. } | Self::Reset { multiplier, .. } => *multiplier,
            Self::SymbolConversion { .. } => NEUTRAL_MULTIPLIER,
        }
    }

    pub fn initial_spins(&self) -> u32 {
        match self {
            Self::Additive { initial_spins, .. } | Self::Reset { initial_spins, .. } => {
                *initial_spins
            }
            Self::SymbolConversion { .. } => CONVERSION_SPINS,
        }
    }

    pub fn is_reset(&self) -> bool {
        matches!(self, Self::Reset { .. })
    }

    pub fn is_symbol_conversion(&self) -> bool {
        matches!(self, Self::SymbolConversion { .. })
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FeatureConfig {
    pub mode_id: String,
    pub priority: u16,
    pub trigger: FeatureTrigger,
    pub behavior: FeatureBehavior,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ModeSource {
    Cyclic(Vec<Vec<String>>),
    Independent(Vec<(String, u32)>),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ComposedLine {
    pub id: String,
    pub rows: Vec<usize>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ComposedModeDefinition {
    pub mode_id: String,
    pub symbols: Vec<String>,
    pub source: ModeSource,
    pub lines: Vec<ComposedLine>,
    pub awards: Vec<Award>,
    pub win_rules: WinRules,
    pub grid_effects: Option<grid_effects::Config>,
}

#[derive(Debug)]
pub struct Resolved {
    pub dimensions: GridDimensions,
    pub layout: Option<Layout>,
    pub base: ComposedModeDefinition,
    pub feature_modes: Vec<ComposedModeDefinition>,
    pub features: Vec<FeatureConfig>,
    pub wager_mode: Option<WagerMode>,
    pub(crate) fast: OnceLock<fast::FastComposed>,
    pub(crate) round_counter_analysis:
        OnceLock<Result<crate::round_counter::RoundCounterAnalysis, &'static str>>,
}

impl Resolved {
    pub(crate) fn fast(&self) -> &fast::FastComposed {
        self.fast.get_or_init(|| fast::FastComposed::compile(self))
    }

    pub fn round_counter(&self) -> Option<&grid_effects::RoundCounterConfig> {
        self.base
            .grid_effects
            .as_ref()
            .and_then(grid_effects::Config::round_counter)
    }

    pub fn has_round_counter(&self) -> bool {
        self.round_counter().is_some()
    }

    pub fn try_round_counter_analysis(
        &self,
    ) -> Result<Option<&crate::round_counter::RoundCounterAnalysis>, &'static str> {
        if !self.has_round_counter() {
            return Ok(None);
        }
        self.round_counter_analysis
            .get_or_init(|| crate::round_counter::enumerate_resolved(self))
            .as_ref()
            .map(Some)
            .map_err(|err| *err)
    }

    pub fn round_counter_analysis(&self) -> Option<&crate::round_counter::RoundCounterAnalysis> {
        self.try_round_counter_analysis().ok().flatten()
    }

    pub fn wager(&self) -> Amount {
        self.wager_mode.as_ref().map_or(BASE_WAGER, WagerMode::cost)
    }

    pub fn is_buy_bonus(&self) -> bool {
        self.wager_mode
            .as_ref()
            .is_some_and(WagerMode::is_buy_bonus)
    }

    pub fn wager_mode(&self) -> Option<&WagerMode> {
        self.wager_mode.as_ref()
    }

    pub fn is_multi_spin(&self) -> bool {
        !self.features.is_empty() || (!self.is_buy_bonus() && self.base.grid_effects.is_some())
    }

    pub fn mode(&self, mode_id: &str) -> Option<&ComposedModeDefinition> {
        if self.base.mode_id == mode_id {
            Some(&self.base)
        } else {
            self.feature_modes
                .iter()
                .find(|mode| mode.mode_id == mode_id)
        }
    }

    pub fn active_cell_count(&self) -> usize {
        match &self.layout {
            Some(layout) => layout.positions_for(self.dimensions).count(),
            None => self.dimensions.cells(),
        }
    }

    pub fn has_topology(&self) -> bool {
        self.layout.is_some()
            || (!self.is_buy_bonus() && self.base.win_rules.has_topology_rules())
            || self
                .feature_modes
                .iter()
                .any(|mode| mode.win_rules.has_topology_rules())
    }

    pub fn has_features(&self) -> bool {
        !self.features.is_empty()
    }

    pub fn has_grid_effects(&self) -> bool {
        (!self.is_buy_bonus() && self.base.grid_effects.is_some())
            || self
                .feature_modes
                .iter()
                .any(|mode| mode.grid_effects.is_some())
    }

    pub fn has_until_no_win(&self) -> bool {
        (!self.is_buy_bonus()
            && self
                .base
                .grid_effects
                .as_ref()
                .is_some_and(grid_effects::Config::is_until_no_win))
            || self.feature_modes.iter().any(|mode| {
                mode.grid_effects
                    .as_ref()
                    .is_some_and(grid_effects::Config::is_until_no_win)
            })
    }

    /// Whether the base spin plays with cascade multipliers.
    pub fn has_cascade_multipliers(&self) -> bool {
        !self.is_buy_bonus() && !self.cascade_multipliers().is_empty()
    }

    pub fn cascade_multipliers(&self) -> &[u32] {
        self.base
            .grid_effects
            .as_ref()
            .map_or(&[], grid_effects::Config::cascade_multipliers)
    }

    /// The base Grid Effects as a feature mode takes them over.
    pub fn feature_base_grid_effects(&self) -> Option<grid_effects::Config> {
        self.base
            .grid_effects
            .as_ref()
            .map(grid_effects::Config::without_cascade_multipliers)
    }

    /// Whether any base Collect action multiplies by a marker count.
    pub fn has_marker_collect(&self) -> bool {
        self.base
            .grid_effects
            .as_ref()
            .is_some_and(grid_effects::Config::has_marker_collect)
    }

    pub fn reel_shift(&self) -> Option<&grid_effects::ReelShift> {
        self.base
            .grid_effects
            .as_ref()
            .and_then(grid_effects::Config::reel_shift)
    }

    pub fn symbol_drops(&self) -> Option<&grid_effects::SymbolDrops> {
        self.base
            .grid_effects
            .as_ref()
            .and_then(grid_effects::Config::symbol_drops)
    }

    pub fn has_symbol_conversion(&self) -> bool {
        self.features
            .iter()
            .any(|feature| feature.behavior.is_symbol_conversion())
    }

    pub fn has_locked_coins(&self) -> bool {
        self.features
            .iter()
            .any(|feature| feature.behavior.is_reset())
    }
}

pub(crate) fn validate_base_grid_options(
    base: &ComposedModeDefinition,
    feature_modes: &[ComposedModeDefinition],
    features: &[FeatureConfig],
    wager_mode: Option<&WagerMode>,
) -> Result<(), &'static str> {
    let shifts = |mode: &ComposedModeDefinition| {
        mode.grid_effects
            .as_ref()
            .and_then(grid_effects::Config::reel_shift)
            .is_some()
    };
    if shifts(base) || feature_modes.iter().any(shifts) {
        require(
            features.is_empty()
                && feature_modes.is_empty()
                && wager_mode.is_none()
                && matches!(base.source, ModeSource::Cyclic(_)),
            "reelShift requires ordinary-stake cyclic base play without features",
        )?;
    }
    let drops = |mode: &ComposedModeDefinition| {
        mode.grid_effects
            .as_ref()
            .and_then(grid_effects::Config::symbol_drops)
            .is_some()
    };
    if drops(base) || feature_modes.iter().any(drops) {
        require(
            features.is_empty()
                && feature_modes.is_empty()
                && wager_mode.is_none()
                && matches!(base.source, ModeSource::Cyclic(_)),
            "symbolDrops requires ordinary-stake cyclic base play without features",
        )?;
    }
    if features
        .iter()
        .any(|feature| feature.behavior.is_symbol_conversion())
    {
        require(
            features.len() == 1 && wager_mode.is_none(),
            "symbol conversion requires a single feature and the ordinary wager",
        )?;
        require(
            base.grid_effects.is_none()
                && feature_modes.iter().all(|mode| mode.grid_effects.is_none()),
            "symbol conversion excludes grid actions and repeats in both modes",
        )?;
    }
    let guarded = |mode: &ComposedModeDefinition| {
        mode.grid_effects
            .as_ref()
            .is_some_and(grid_effects::Config::has_marker_collect)
    };
    if !guarded(base) && !feature_modes.iter().any(guarded) {
        return Ok(());
    }
    require(
        features.is_empty() && feature_modes.is_empty(),
        "a marker condition excludes features",
    )?;
    require(
        wager_mode.is_none(),
        "a marker condition requires ordinary base wager",
    )
}

pub(crate) fn validate_round_counter(
    base: &ComposedModeDefinition,
    feature_modes: &[ComposedModeDefinition],
    features: &[FeatureConfig],
    wager_mode: Option<&WagerMode>,
    dimensions: GridDimensions,
    layout: Option<&Layout>,
) -> Result<(), &'static str> {
    for mode in feature_modes {
        require(
            mode.grid_effects
                .as_ref()
                .and_then(grid_effects::Config::round_counter)
                .is_none(),
            "roundCounter is allowed only in the base mode without features",
        )?;
    }
    let Some(rc) = base
        .grid_effects
        .as_ref()
        .and_then(grid_effects::Config::round_counter)
    else {
        return Ok(());
    };
    require(
        features.is_empty() && feature_modes.is_empty(),
        "roundCounter excludes features",
    )?;
    require(
        wager_mode.is_none(),
        "roundCounter requires ordinary base wager",
    )?;
    let ModeSource::Cyclic(strips) = &base.source else {
        return Err("roundCounter requires cyclic strips");
    };
    require(
        base.win_rules
            .wilds()
            .iter()
            .any(|w| w.symbol_id == rc.wild_symbol_id),
        "roundCounter wildSymbolId must be configured as a wild in Win Rules",
    )?;
    require(
        strips.iter().all(|strip| {
            !strip.contains(&rc.wild_symbol_id)
                && base
                    .win_rules
                    .wilds()
                    .iter()
                    .all(|wild| !strip.contains(&wild.symbol_id))
        }),
        "roundCounter requires wilds to stay off all strips",
    )?;
    require(
        base.awards
            .iter()
            .all(|award| award.symbol_id != rc.wild_symbol_id),
        "roundCounter excludes wild own line awards",
    )?;
    // If an optional crossing-prize rule targets the wild symbol, enforce that it is a single
    // non-stacking scatter rule, the wild has ownPay enabled, no rule can suppress it via
    // between/exclusive/overlap, and no wild/grid multiplier can scale it.
    let wild_target_rules: Vec<_> = base
        .win_rules
        .rules()
        .iter()
        .filter(|rule| {
            rule.kind != crate::win_rules::Kind::Line
                && rule.symbols.iter().any(|sym| sym == &rc.wild_symbol_id)
        })
        .collect();
    require(
        wild_target_rules.len() <= 1,
        "roundCounter allows at most one optional crossing-prize scatter rule targeting wildSymbolId",
    )?;
    if let Some(crossing_rule) = wild_target_rules.first() {
        require(
            crossing_rule.kind == crate::win_rules::Kind::Scatter
                && crossing_rule.within != crate::win_rules::Within::Sum,
            "roundCounter crossing prize must be a single non-summing scatter rule",
        )?;
        require(
            base.win_rules
                .wilds()
                .iter()
                .any(|w| w.symbol_id == rc.wild_symbol_id && w.own_pay),
            "roundCounter crossing prize requires wild ownPay = true",
        )?;
        require(
            base.win_rules.between() == crate::win_rules::Between::Sum,
            "roundCounter crossing prize requires Win Rules between = sum",
        )?;
        require(
            base.win_rules
                .rules()
                .iter()
                .all(|rule| !rule.exclusive && rule.overlap),
            "roundCounter crossing prize requires all rules to allow overlap and not be exclusive",
        )?;
        require(
            base.win_rules.multipliers().iter().all(|m| {
                m.symbol_id != rc.wild_symbol_id && m.scope != crate::win_rules::Scope::Grid
            }),
            "roundCounter crossing prize cannot be scaled by wild or grid multipliers",
        )?;
    }

    let mut combinations = 1_u128;
    for strip in strips {
        combinations = combinations
            .checked_mul(strip.len() as u128)
            .ok_or("roundCounter exceeds 1,000,000 combinations")?;
        require(
            combinations <= u128::from(grid_effects::MAX_ROUND_COUNTER_COMBINATIONS),
            "roundCounter exceeds 1,000,000 combinations",
        )?;
    }
    let work = base
        .win_rules
        .work_for(base.lines.len(), &base.awards, dimensions, layout, true) as u128;
    let path_checks = combinations
        .checked_mul(2)
        .and_then(|v| v.checked_mul(work))
        .ok_or("roundCounter exceeds 10,000,000 path checks across both branches")?;
    require(
        path_checks <= u128::from(grid_effects::MAX_ROUND_COUNTER_PATH_CHECKS),
        "roundCounter exceeds 10,000,000 path checks across both branches",
    )?;

    // Because reels spin independently, threshold 7 is reachable from 0 iff at least
    // one (reel, stop) reveals the marker on an active cell.
    let marker_reachable = strips.iter().enumerate().any(|(reel, strip)| {
        let len = strip.len();
        (0..len).any(|stop| {
            (0..dimensions.rows).any(|row| {
                layout.is_none_or(|l| l.is_active([reel, row]))
                    && strip[(stop + row) % len] == rc.marker_symbol_id
            })
        })
    });
    require(
        marker_reachable,
        "roundCounter threshold 7 is unreachable from zero",
    )?;
    Ok(())
}

pub(crate) fn validate_wager_mode(
    wager_mode: Option<&WagerMode>,
    base: &ComposedModeDefinition,
    feature_modes: &[ComposedModeDefinition],
    features: &[FeatureConfig],
) -> Result<(), &'static str> {
    let Some(wager_mode) = wager_mode else {
        return Ok(());
    };
    require(valid_id(wager_mode.id()), "invalid wager mode ID")?;
    require(
        base.grid_effects
            .as_ref()
            .is_none_or(|grid| grid.cascade_multipliers().is_empty()),
        "cascadeMultipliers cannot be used with an Ante Bet or Buy Bonus",
    )?;
    require(
        (BASE_WAGER.0..=MAX_WAGER_COST.0).contains(&wager_mode.cost().0),
        "wager mode cost must be between 1x and 10000x base wager",
    )?;
    match wager_mode {
        WagerMode::AnteBet { id, .. } => {
            require(
                id == &base.mode_id,
                "Ante Bet wagerMode id must match base modeId",
            )?;
        }
        WagerMode::BuyBonus {
            feature_mode_id, ..
        } => {
            require(valid_id(feature_mode_id), "invalid Buy Bonus featureModeId")?;
            require(
                features.len() == 1
                    && features[0].mode_id == *feature_mode_id
                    && feature_modes.len() == 1
                    && feature_modes[0].mode_id == *feature_mode_id,
                "Buy Bonus requires exactly one feature matching featureModeId",
            )?;
        }
    }
    Ok(())
}

pub(crate) fn normalize_features(
    features: &mut [FeatureConfig],
    base: &ComposedModeDefinition,
    feature_modes: &mut [ComposedModeDefinition],
    dimensions: GridDimensions,
    layout: Option<&Layout>,
) -> Result<(), &'static str> {
    require(features.len() <= MAX_FEATURES, "too many features")?;
    let active_cells = match layout {
        Some(layout) => layout.positions_for(dimensions).count(),
        None => dimensions.cells(),
    };

    // Validate base mode grid_effects does not use feature-only actions/scopes.
    if let Some(grid) = &base.grid_effects {
        require(
            !grid.has_lock_actions() && !grid.has_feature_scoped_hold(),
            "Base mode cannot use feature-scoped holds or lock actions",
        )?;
    }

    features.sort_unstable_by(|a, b| {
        (Reverse(a.priority), &a.mode_id).cmp(&(Reverse(b.priority), &b.mode_id))
    });

    let mut seen_modes = BTreeSet::new();
    for feature in features.iter_mut() {
        require(
            valid_id(&feature.mode_id)
                && feature.mode_id != base.mode_id
                && seen_modes.insert(feature.mode_id.clone()),
            "Features require unique mode IDs distinct from the base mode",
        )?;

        feature.trigger.from.sort_unstable();
        require(
            feature
                .trigger
                .from
                .windows(2)
                .all(|pair| pair[0] != pair[1]),
            "Duplicate feature trigger source mode",
        )?;
        // v8.0 forbids cycles and nested feature entry: features trigger only from the resolved base mode.
        require(
            feature.trigger.from.len() == 1 && feature.trigger.from[0] == base.mode_id,
            "Features must trigger from the base mode in v8",
        )?;

        let mode = feature_modes
            .iter_mut()
            .find(|mode| mode.mode_id == feature.mode_id)
            .ok_or("Unknown feature mode reference")?;

        require(
            base.symbols.contains(&feature.trigger.symbol_id)
                && mode.symbols.contains(&feature.trigger.symbol_id),
            "Feature trigger symbol must be enabled in both base and feature modes",
        )?;
        require(
            (1..=active_cells).contains(&feature.trigger.entry_threshold),
            "Invalid feature entry threshold",
        )?;

        if feature.trigger.timing == TriggerTiming::Settled
            && let Some(base_grid) = &base.grid_effects
        {
            require(
                !base_grid.can_remove_trigger_symbol(&feature.trigger.symbol_id, layout),
                "Settled trigger timing conflicts with a base collect or remove action",
            )?;
        }

        let cascade_limit = mode
            .grid_effects
            .as_ref()
            .map_or(0, grid_effects::Config::cascade_limit);
        let max_feature_mult = feature
            .behavior
            .multiplier()
            .max_feature_multiplier(cascade_limit)?;
        let max_coin_mult = feature
            .behavior
            .multiplier()
            .max_coin_multiplier(cascade_limit)?;

        match &feature.behavior {
            FeatureBehavior::SymbolConversion {
                sources,
                destination,
            } => {
                require(
                    feature.trigger.entry_threshold == CONVERSION_STAGE_MARKERS as usize
                        && feature.trigger.timing == TriggerTiming::Initial,
                    "symbol conversion enters on three markers on the initial grid",
                )?;
                require(
                    sources.len() == CONVERSION_STAGES as usize,
                    "symbol conversion needs four source symbols",
                )?;
                let chosen: Vec<&String> = sources
                    .iter()
                    .chain([destination, &feature.trigger.symbol_id])
                    .collect();
                require(
                    chosen.iter().collect::<BTreeSet<_>>().len() == chosen.len(),
                    "the marker, source and destination symbols must be six different symbols",
                )?;
                require(
                    chosen.iter().all(|symbol| mode.symbols.contains(symbol)),
                    "symbol conversion symbols must be enabled in the feature mode",
                )?;
            }
            FeatureBehavior::Additive {
                initial_spins,
                retrigger_threshold,
                retrigger_spins,
                ..
            } => {
                require(
                    (1..=MAX_STEPS_V8).contains(initial_spins)
                        && (1..=MAX_STEPS_V8).contains(retrigger_spins)
                        && (1..=active_cells).contains(retrigger_threshold),
                    "Invalid additive feature spin counts or retrigger threshold",
                )?;
                if let Some(grid) = &mode.grid_effects {
                    require(
                        !grid.has_lock_actions(),
                        "Lock actions are allowed only in Reset features",
                    )?;
                    if feature.trigger.timing == TriggerTiming::Settled {
                        require(
                            !grid.can_remove_trigger_symbol(&feature.trigger.symbol_id, layout),
                            "Settled retrigger timing conflicts with a feature collect or remove action",
                        )?;
                    }
                }
            }
            FeatureBehavior::Reset {
                initial_spins,
                carry_trigger_holds,
                full_grid_bonus,
                ..
            } => {
                require(
                    (1..=MAX_STEPS_V8).contains(initial_spins),
                    "Invalid Reset feature spin count",
                )?;
                require(
                    !(*carry_trigger_holds && feature.trigger.timing == TriggerTiming::Accumulated),
                    "carryTriggerHolds cannot use accumulated trigger timing",
                )?;
                if let Some(bonus) = full_grid_bonus {
                    require(bonus.0 > 0, "Full-grid bonus must be positive")?;
                    let scaled = u128::from(bonus.0)
                        .checked_mul(u128::from(max_coin_mult))
                        .ok_or("Full-grid bonus exceeds exact payout limit")?;
                    require(
                        scaled <= u128::from(u64::MAX),
                        "Full-grid bonus exceeds exact payout limit",
                    )?;
                }
                let grid = mode
                    .grid_effects
                    .as_ref()
                    .ok_or("Reset feature requires Grid Effects with a lock action")?;
                let total_locks = grid
                    .actions_iter()
                    .filter(|action| action.kind == ActionKind::Lock)
                    .count();
                let trigger_locks = grid
                    .actions_iter()
                    .filter(|action| {
                        action.kind == ActionKind::Lock
                            && matches!(
                                &action.select,
                                Selection::Symbol { id } if id == &feature.trigger.symbol_id
                            )
                    })
                    .count();
                require(
                    total_locks == 1 && trigger_locks == 1,
                    "Reset feature requires exactly one lock action targeting its trigger symbol",
                )?;
            }
        }

        // Verify win-rule and coin overflow bounds under this feature's max multiplier.
        mode.win_rules.normalize_for_v8(
            &mode.symbols,
            &mode.lines,
            &mode.awards,
            dimensions,
            layout,
            max_feature_mult,
        )?;
        if let Some(grid) = &mode.grid_effects {
            grid.check_coin_overflow(active_cells, max_coin_mult)?;
        }
    }

    // Check base-mode coin overflow under base multiplier (1x).
    if let Some(grid) = &base.grid_effects {
        grid.check_coin_overflow(active_cells, 1)?;
    }

    // Ensure every feature_mode referenced in feature_modes corresponds to a declared feature.
    require(
        feature_modes.len() == features.len(),
        "Unused or missing feature mode definition",
    )?;
    feature_modes.sort_unstable_by(|a, b| a.mode_id.cmp(&b.mode_id));
    Ok(())
}
