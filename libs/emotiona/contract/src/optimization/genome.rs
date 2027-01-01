use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;

use crate::{
    Amount, Award,
    composed::{
        self, BASE_WAGER, FeatureBehavior, MAX_REELS, MAX_STEPS_V8, MAX_WAGER_COST, ModeSource,
        StepOn, WagerMode,
    },
    free_spins, grid_effects, independent, lines,
    resolution::{ResolvedSnapshot, encode_composed_math, read_canonical_lines},
    round::MAX_STEPS,
    win_rules::{self, WinRules},
};

use super::{
    AwardBounds, AwardEdit, AwardKey, CountBounds, CountEdit, CountLock, PPM, Rejection, StopLock,
    genetic::{DeterministicRng, GeneticSettings},
    parameters::rebuild,
    variants::{ArrangementLimit, StripPatch, normalized_weights, respects_limits_with_rows},
};

pub(super) const MAX_V2_AWARDS: usize = 256;
pub(super) const MAX_V2_RULE_AWARDS: usize = 256;
pub(super) const MAX_V2_COUNTS: usize = MAX_REELS * 64;
pub(super) const MAX_V2_WEIGHTS: usize = 128;
pub(super) const MAX_V2_COLLECT_ACTIONS: usize = 8;
pub(super) const MAX_V2_ARRANGEMENTS: usize = MAX_REELS;
pub(super) const MAX_V2_AWARD_ORDER: usize = 1024;
pub(super) const MAX_V2_TIES: usize = 256;

/// Explicit per-section inheritance flags for a feature mode relative to the base mode.
/// `Some(true)` propagates base mutations into the feature mode; `Some(false)` preserves
/// the feature mode's own independent override (even if it currently equals base).
/// Omitted (`None`) sections fall back to the initial snapshot's sparse canonical override
/// presence (never re-inferred after mutations).
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ModeInheritanceFlags {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub awards: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lines: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub win_rules: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grid_effects: Option<bool>,
}

impl ModeInheritanceFlags {
    pub const fn all_inherited() -> Self {
        Self {
            source: Some(true),
            awards: Some(true),
            lines: Some(true),
            win_rules: Some(true),
            grid_effects: Some(true),
        }
    }
}

/// Feature weights are fitted for any Free Spins. Rule genes need `Additive`.
fn first_free_spins_feature(
    comp: &composed::Resolved,
) -> Option<(
    usize,
    &composed::FeatureConfig,
    &composed::ComposedModeDefinition,
)> {
    comp.features.iter().enumerate().find_map(|(idx, feat)| {
        (!matches!(feat.behavior, FeatureBehavior::Reset { .. })).then(|| {
            let mode = comp
                .mode(&feat.mode_id)
                .expect("validated composed feature mode");
            (idx, feat, mode)
        })
    })
}

fn is_false(value: &bool) -> bool {
    !*value
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum SupportBlockReason {
    MaximumReturnPolicy,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModeGeneSupport {
    #[serde(default, skip_serializing_if = "is_false")]
    pub awards: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub reel_counts: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub weights: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub strip_arrangement: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub grid_refill_weights: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub grid_coin_weights: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub free_spins_rules: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub hold_spin_rules: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneSupport {
    pub awards: bool,
    pub reel_counts: bool,
    pub base_weights: bool,
    pub feature_weights: bool,
    pub strip_arrangement: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub rule_awards: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub grid_refill_weights: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub grid_collect_weights: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub free_spins_rules: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub wager_cost: bool,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub modes: BTreeMap<String, ModeGeneSupport>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blocked_reason: Option<SupportBlockReason>,
}

impl GeneSupport {
    /// Enforce the Gene × Evaluator support matrix deterministically.
    /// All four Maximum Return policies (`HardStop`, `CappedContinuation`,
    /// `NaturalLimit`, and `PoolExclusion`) are supported in `lines-optimizer-v2`.
    pub fn for_snapshot(source: &ResolvedSnapshot) -> Self {
        if let Some(comp) = source.composed() {
            let base_is_independent = matches!(comp.base.source, ModeSource::Independent(_));
            let base_strips_adjustable = !base_is_independent
                && comp.reel_shift().is_none()
                && comp.symbol_drops().is_none();
            let first_free = first_free_spins_feature(comp);
            let feature_has_independent = first_free
                .is_some_and(|(_, _, mode)| matches!(mode.source, ModeSource::Independent(_)));
            let rule_awards = comp.base.win_rules.has_non_line_awards();
            let grid_refill_weights = comp
                .base
                .grid_effects
                .as_ref()
                .is_some_and(grid_effects::Config::uses_refill);
            let grid_collect_weights = comp
                .base
                .grid_effects
                .as_ref()
                .is_some_and(grid_effects::Config::has_collect_actions);
            let free_spins_rules = first_free.is_some_and(|(_, feat, _)| {
                matches!(feat.behavior, FeatureBehavior::Additive { .. })
            });
            let mut modes = BTreeMap::new();
            for feat in &comp.features {
                let Some(mode) = comp.mode(&feat.mode_id) else {
                    continue;
                };
                let is_independent = matches!(mode.source, ModeSource::Independent(_));
                modes.insert(
                    feat.mode_id.clone(),
                    ModeGeneSupport {
                        awards: !mode.awards.is_empty() && mode.win_rules.has_line_rule(),
                        reel_counts: !is_independent,
                        weights: is_independent,
                        strip_arrangement: !is_independent,
                        grid_refill_weights: mode
                            .grid_effects
                            .as_ref()
                            .is_some_and(grid_effects::Config::uses_refill),
                        grid_coin_weights: mode
                            .grid_effects
                            .as_ref()
                            .is_some_and(grid_effects::Config::has_coin_actions),
                        free_spins_rules: matches!(feat.behavior, FeatureBehavior::Additive { .. }),
                        hold_spin_rules: matches!(feat.behavior, FeatureBehavior::Reset { .. }),
                    },
                );
            }
            return Self {
                awards: !comp.base.awards.is_empty() && comp.base.win_rules.has_line_rule(),
                reel_counts: base_strips_adjustable,
                base_weights: base_is_independent,
                feature_weights: feature_has_independent,
                strip_arrangement: base_strips_adjustable,
                rule_awards,
                grid_refill_weights,
                grid_collect_weights,
                free_spins_rules,
                wager_cost: comp.wager_mode.is_some(),
                modes,
                blocked_reason: None,
            };
        }
        let version = source.snapshot().evaluator_version;
        let supported_evaluator = matches!(
            version,
            lines::LINES_EVALUATOR_VERSION
                | independent::EVALUATOR_VERSION
                | win_rules::EVALUATOR_VERSION
                | win_rules::TOPOLOGY_EVALUATOR_VERSION
                | free_spins::EVALUATOR_VERSION
                | grid_effects::EVALUATOR_VERSION
        );
        if !supported_evaluator {
            return Self {
                awards: false,
                reel_counts: false,
                base_weights: false,
                feature_weights: false,
                strip_arrangement: false,
                rule_awards: false,
                grid_refill_weights: false,
                grid_collect_weights: false,
                free_spins_rules: false,
                wager_cost: false,
                modes: BTreeMap::new(),
                blocked_reason: None,
            };
        }
        let base_is_independent = source.snapshot().definition.independent_weights.is_some();
        let feature_has_independent = source
            .free_spins()
            .is_some_and(|fs| fs.definition.independent_weights.is_some());
        let has_line_rule = source.win_rules().is_none_or(WinRules::has_line_rule);
        let rule_awards = source
            .win_rules()
            .is_some_and(WinRules::has_non_line_awards);
        let grid_refill_weights = source.grid_effects().is_some();
        let grid_collect_weights = source
            .grid_effects()
            .is_some_and(grid_effects::Config::has_collect_actions);
        let free_spins_rules = source.free_spins().is_some();
        Self {
            awards: !source.snapshot().definition.awards.is_empty() && has_line_rule,
            reel_counts: !base_is_independent,
            base_weights: base_is_independent,
            feature_weights: feature_has_independent,
            strip_arrangement: !base_is_independent,
            rule_awards,
            grid_refill_weights,
            grid_collect_weights,
            free_spins_rules,
            wager_cost: false,
            modes: BTreeMap::new(),
            blocked_reason: None,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RuleAwardKey {
    pub rule_id: String,
    pub count: usize,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RuleAwardBounds {
    pub rule_id: String,
    pub count: usize,
    pub min: Amount,
    pub max: Amount,
    pub increment: Amount,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleAwardEdit {
    pub rule_id: String,
    pub count: usize,
    pub amount: Amount,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GridCoinWeightBounds {
    pub amount: Amount,
    pub min: u32,
    pub max: u32,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GridCollectWeightsSpec {
    pub action_id: String,
    /// Raw pre-normalization baseline `(amount, weight)` pairs sorted by ascending `amount`.
    pub baseline: Vec<(Amount, u32)>,
    /// Adjustable coin weight bounds referring to amounts present in `baseline`.
    pub bounds: Vec<GridCoinWeightBounds>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GridCoinWeightEdit {
    pub action_id: String,
    pub amount: Amount,
    pub weight: u32,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct U32Bounds {
    pub min: u32,
    pub max: u32,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AmountBounds {
    pub min: Amount,
    pub max: Amount,
    pub increment: Amount,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HoldSpinRuleBounds {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_spins: Option<U32Bounds>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub full_grid_bonus: Option<AmountBounds>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_multiplier: Option<U32Bounds>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub multiplier_increment: Option<U32Bounds>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HoldSpinRuleGenome {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_spins: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub full_grid_bonus: Option<Amount>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_multiplier: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub multiplier_increment: Option<u32>,
}

impl HoldSpinRuleGenome {
    pub fn count(&self) -> usize {
        usize::from(self.initial_spins.is_some())
            + usize::from(self.full_grid_bonus.is_some())
            + usize::from(self.initial_multiplier.is_some())
            + usize::from(self.multiplier_increment.is_some())
    }

    pub fn is_empty(&self) -> bool {
        self.count() == 0
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FreeSpinsRuleBounds {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_spins: Option<U32Bounds>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retrigger_spins: Option<U32Bounds>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_multiplier: Option<U32Bounds>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub multiplier_increment: Option<U32Bounds>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FreeSpinsRuleGenome {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_spins: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retrigger_spins: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_multiplier: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub multiplier_increment: Option<u32>,
}

impl FreeSpinsRuleGenome {
    pub fn count(&self) -> usize {
        usize::from(self.initial_spins.is_some())
            + usize::from(self.retrigger_spins.is_some())
            + usize::from(self.initial_multiplier.is_some())
            + usize::from(self.multiplier_increment.is_some())
    }

    pub fn is_empty(&self) -> bool {
        self.count() == 0
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WeightBounds {
    pub symbol_id: String,
    pub min: u32,
    pub max: u32,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WeightGeneSpec {
    /// Raw pre-normalization baseline weights for all enabled symbols (sorted by `symbol_id`).
    pub baseline: Vec<(String, u32)>,
    /// Adjustable symbol weight bounds referring to symbols present in `baseline`.
    pub bounds: Vec<WeightBounds>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StripArrangementBounds {
    pub reel: usize,
    pub min_length: usize,
    pub max_length: usize,
    #[serde(default)]
    pub limits: Vec<ArrangementLimit>,
    #[serde(default)]
    pub fill_symbols: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeightEdit {
    pub symbol_id: String,
    pub weight: u32,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StripArrangementEdit {
    pub reel: usize,
    pub patch: StripPatch,
}

/// Per-mode feature gene settings keyed by `modeId` on `Evaluator 8` snapshots.
/// Base mutations never clobber overridden sections; per-mode genes evolve only
/// explicitly overridden sections or feature-specific rule knobs.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ModeGeneSettings {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub awards: Vec<AwardBounds>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ties: Vec<Vec<AwardKey>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub award_order: Vec<[AwardKey; 2]>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub counts: Vec<CountBounds>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub stop_locks: Vec<StopLock>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub count_locks: Vec<CountLock>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub strip_arrangements: Vec<StripArrangementBounds>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weights: Option<WeightGeneSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grid_refill_weights: Option<WeightGeneSpec>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub grid_coin_weights: Vec<GridCollectWeightsSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub free_spins_rules: Option<FreeSpinsRuleBounds>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hold_spin_rules: Option<HoldSpinRuleBounds>,
}

impl ModeGeneSettings {
    pub fn valid_limits(&self) -> bool {
        self.awards.len() <= MAX_V2_AWARDS
            && self.counts.len() <= MAX_V2_COUNTS
            && self.ties.len() <= MAX_V2_TIES
            && self.ties.iter().map(Vec::len).sum::<usize>() <= MAX_V2_AWARDS * 2
            && self.award_order.len() <= MAX_V2_AWARD_ORDER
            && self.stop_locks.len() <= MAX_REELS * 4096
            && self.count_locks.len() <= MAX_REELS * 128
            && self.strip_arrangements.len() <= MAX_V2_ARRANGEMENTS
            && self
                .weights
                .as_ref()
                .is_none_or(|w| w.bounds.len() <= MAX_V2_WEIGHTS)
            && self
                .grid_refill_weights
                .as_ref()
                .is_none_or(|w| w.bounds.len() <= MAX_V2_WEIGHTS)
            && self.grid_coin_weights.len() <= MAX_V2_COLLECT_ACTIONS
            && self
                .grid_coin_weights
                .iter()
                .all(|c| c.bounds.len() <= 8 && c.baseline.len() <= 8)
    }
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModeGeneticEdits {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub awards: Vec<AwardEdit>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub counts: Vec<CountEdit>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub weights: Vec<WeightEdit>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub strip_arrangements: Vec<StripArrangementEdit>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub grid_refill_weights: Vec<WeightEdit>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub grid_coin_weights: Vec<GridCoinWeightEdit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub free_spins_rules: Option<FreeSpinsRuleGenome>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hold_spin_rules: Option<HoldSpinRuleGenome>,
}

impl ModeGeneticEdits {
    pub fn len(&self) -> usize {
        self.awards.len()
            + self.counts.len()
            + self.weights.len()
            + self.strip_arrangements.len()
            + self.grid_refill_weights.len()
            + self.grid_coin_weights.len()
            + self
                .free_spins_rules
                .as_ref()
                .map_or(0, FreeSpinsRuleGenome::count)
            + self
                .hold_spin_rules
                .as_ref()
                .map_or(0, HoldSpinRuleGenome::count)
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

#[derive(Clone, Debug, Default, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModeCompactGenome {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub awards: Vec<Amount>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reel_counts: Vec<Vec<u32>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub weights: Vec<u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub strip_arrangements: Vec<StripPatch>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub grid_refill_weights: Vec<u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub grid_coin_weights: Vec<Vec<u32>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub free_spins_rules: Option<FreeSpinsRuleGenome>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hold_spin_rules: Option<HoldSpinRuleGenome>,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneticEdits {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub awards: Vec<AwardEdit>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub counts: Vec<CountEdit>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub base_weights: Vec<WeightEdit>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub feature_weights: Vec<WeightEdit>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub strip_arrangements: Vec<StripArrangementEdit>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rule_awards: Vec<RuleAwardEdit>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub grid_refill_weights: Vec<WeightEdit>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub grid_collect_weights: Vec<GridCoinWeightEdit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub free_spins_rules: Option<FreeSpinsRuleGenome>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wager_cost: Option<Amount>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub modes: BTreeMap<String, ModeGeneticEdits>,
}

impl GeneticEdits {
    pub fn len(&self) -> usize {
        self.awards.len()
            + self.counts.len()
            + self.base_weights.len()
            + self.feature_weights.len()
            + self.strip_arrangements.len()
            + self.rule_awards.len()
            + self.grid_refill_weights.len()
            + self.grid_collect_weights.len()
            + self
                .free_spins_rules
                .as_ref()
                .map_or(0, FreeSpinsRuleGenome::count)
            + usize::from(self.wager_cost.is_some())
            + self
                .modes
                .values()
                .map(ModeGeneticEdits::len)
                .sum::<usize>()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// Compact full-genome representation persisted with archived champions so any
/// candidate can be deterministically reconstructed via `GeneSpace::snapshot_for`.
#[derive(Clone, Debug, Default, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactGenome {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub awards: Vec<Amount>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reel_counts: Vec<Vec<u32>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub base_weights: Vec<u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub feature_weights: Vec<u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub strip_arrangements: Vec<StripPatch>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rule_awards: Vec<Amount>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub grid_refill_weights: Vec<u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub grid_collect_weights: Vec<Vec<u32>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub free_spins_rules: Option<FreeSpinsRuleGenome>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wager_cost: Option<Amount>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub modes: BTreeMap<String, ModeCompactGenome>,
}

struct LinesMathParts<'a> {
    header: [&'a RawValue; 7],
    source: &'a RawValue,
    lines: &'a RawValue,
    awards: &'a RawValue,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct IndependentSourceRef<'a> {
    independent_weights: &'a [(String, u32)],
}

impl<'a> LinesMathParts<'a> {
    fn parse(bytes: &'a [u8]) -> Option<Self> {
        let items: [&RawValue; 10] = serde_json::from_slice(bytes).ok()?;
        let [
            tag,
            version,
            def_version,
            eval_version,
            stream,
            mode_id,
            symbols,
            source,
            lines,
            awards,
        ] = items;
        if tag.get() != r#""emotiona-lines-math""# {
            return None;
        }
        Some(Self {
            header: [
                tag,
                version,
                def_version,
                eval_version,
                stream,
                mode_id,
                symbols,
            ],
            source,
            lines,
            awards,
        })
    }

    fn serialize_raw(
        &self,
        new_strips: Option<&[Vec<String>]>,
        new_weights: Option<&[(String, u32)]>,
        new_awards: Option<&[(&str, usize, Amount)]>,
    ) -> Result<Box<RawValue>, Rejection> {
        let [
            tag,
            version,
            def_version,
            eval_version,
            stream,
            mode_id,
            symbols,
        ] = self.header;
        let source_raw: Box<RawValue> = match (new_strips, new_weights) {
            (Some(strips), None) => {
                let strips_5: &[Vec<String>; 5] =
                    strips.try_into().map_err(|_| Rejection::InvalidSnapshot)?;
                serde_json::value::to_raw_value(strips_5).map_err(|_| Rejection::InvalidSnapshot)?
            }
            (None, Some(weights)) => serde_json::value::to_raw_value(&IndependentSourceRef {
                independent_weights: weights,
            })
            .map_err(|_| Rejection::InvalidSnapshot)?,
            (None, None) => self.source.to_owned(),
            (Some(_), Some(_)) => return Err(Rejection::InvalidSnapshot),
        };
        let awards_raw: Box<RawValue> = match new_awards {
            Some(awards) => {
                serde_json::value::to_raw_value(awards).map_err(|_| Rejection::InvalidSnapshot)?
            }
            None => self.awards.to_owned(),
        };
        serde_json::value::to_raw_value(&(
            tag,
            version,
            def_version,
            eval_version,
            stream,
            mode_id,
            symbols,
            source_raw,
            self.lines,
            awards_raw,
        ))
        .map_err(|_| Rejection::InvalidSnapshot)
    }
}

#[derive(Clone, Copy, Debug)]
struct ResolvedModeInheritance {
    source: bool,
    awards: bool,
    lines: bool,
    win_rules: bool,
    grid_effects: bool,
}

fn resolve_inheritance_flag(explicit: Option<bool>, initially_equal_to_base: bool) -> Option<bool> {
    match explicit {
        Some(true) => initially_equal_to_base.then_some(true),
        Some(false) => Some(false),
        None => Some(initially_equal_to_base),
    }
}

struct CanonicalPatcher<'a> {
    maximum_return: Option<(&'a RawValue, &'a RawValue)>,
    inner: InnerPatcher<'a>,
}

enum InnerPatcher<'a> {
    Classic(LinesMathParts<'a>),
    WinRules {
        tag: &'a RawValue,
        version: &'a RawValue,
        base: LinesMathParts<'a>,
        rules: &'a RawValue,
    },
    FreeSpins {
        tag: &'a RawValue,
        version: &'a RawValue,
        base_tag: &'a RawValue,
        base_version: &'a RawValue,
        base: LinesMathParts<'a>,
        rules: &'a RawValue,
        feature: LinesMathParts<'a>,
        config: &'a RawValue,
        mirror_awards: bool,
        mirror_source: bool,
    },
    GridEffects {
        tag: &'a RawValue,
        version: &'a RawValue,
        base_tag: &'a RawValue,
        base_version: &'a RawValue,
        base: LinesMathParts<'a>,
        rules: &'a RawValue,
        config: &'a RawValue,
    },
    Composed {
        first_free_index: Option<usize>,
        first_free_mode_id: Option<String>,
        mode_inheritance: Vec<ResolvedModeInheritance>,
    },
}

#[derive(Default)]
struct ModeMaterializePatch {
    strips: Option<Vec<Vec<String>>>,
    weights: Option<Vec<(String, u32)>>,
    awards: Option<Vec<Amount>>,
    grid_effects: Option<grid_effects::Config>,
    free_spins_rules: Option<FreeSpinsRuleGenome>,
    hold_spin_rules: Option<HoldSpinRuleGenome>,
}

struct MaterializePatch<'a> {
    base_strips: Option<&'a [Vec<String>]>,
    base_weights: Option<&'a [(String, u32)]>,
    feature_weights: Option<&'a [(String, u32)]>,
    awards: Option<&'a [Amount]>,
    win_rules: Option<&'a WinRules>,
    grid_effects: Option<&'a grid_effects::Config>,
    free_spins_config: Option<&'a free_spins::Config>,
    composed_free_spins_rules: Option<FreeSpinsRuleGenome>,
    wager_cost: Option<Amount>,
    mode_patches: &'a BTreeMap<String, ModeMaterializePatch>,
}

impl<'a> CanonicalPatcher<'a> {
    fn composed_mode_inheritance(&self) -> Option<&[ResolvedModeInheritance]> {
        match &self.inner {
            InnerPatcher::Composed {
                mode_inheritance, ..
            } => Some(mode_inheritance.as_slice()),
            _ => None,
        }
    }

    fn parse(
        source: &'a ResolvedSnapshot,
        has_feature_weight_gene: bool,
        mirror_feature_source: Option<bool>,
        inherited_from_base: &BTreeMap<String, ModeInheritanceFlags>,
    ) -> Option<Self> {
        let bytes = source.canonical_math();
        let (maximum_return, inner_bytes) =
            if bytes.starts_with(br#"["emotiona-maximum-return-math","#) {
                let [mr_tag, inner_raw, policy_raw]: [&RawValue; 3] =
                    serde_json::from_slice(bytes).ok()?;
                (Some((mr_tag, policy_raw)), inner_raw.get().as_bytes())
            } else {
                (None, bytes)
            };
        let inner = InnerPatcher::parse(
            source,
            inner_bytes,
            has_feature_weight_gene,
            mirror_feature_source,
            inherited_from_base,
        )?;
        Some(Self {
            maximum_return,
            inner,
        })
    }

    fn materialize(
        &self,
        source: &ResolvedSnapshot,
        patch: &MaterializePatch<'_>,
    ) -> Result<ResolvedSnapshot, Rejection> {
        let inner_bytes = self.inner.materialize_bytes(source, patch)?;
        let bytes = if let Some((mr_tag, policy_raw)) = self.maximum_return {
            let inner_raw = serde_json::from_slice::<&RawValue>(&inner_bytes)
                .map_err(|_| Rejection::InvalidSnapshot)?;
            serde_json::to_vec(&(mr_tag, inner_raw, policy_raw))
                .map_err(|_| Rejection::InvalidSnapshot)?
        } else {
            inner_bytes
        };
        read_canonical_lines(&bytes).map_err(|_| Rejection::InvalidSnapshot)
    }
}

impl<'a> InnerPatcher<'a> {
    fn parse(
        source: &'a ResolvedSnapshot,
        bytes: &'a [u8],
        has_feature_weight_gene: bool,
        mirror_feature_source: Option<bool>,
        inherited_from_base: &BTreeMap<String, ModeInheritanceFlags>,
    ) -> Option<Self> {
        if bytes.starts_with(br#"["emotiona-maximum-return-math","#) {
            return None;
        }
        if bytes.starts_with(br#"["emotiona-composed-math","#) {
            let comp = source.composed()?;
            if !inherited_from_base
                .keys()
                .all(|mode_id| comp.feature_modes.iter().any(|m| &m.mode_id == mode_id))
            {
                return None;
            }
            let first_free = first_free_spins_feature(comp);
            let first_free_index = first_free.map(|(idx, _, _)| idx);
            let first_free_mode_id = first_free.map(|(_, feat, _)| feat.mode_id.clone());
            let mut mode_inheritance = Vec::with_capacity(comp.feature_modes.len());
            for mode in &comp.feature_modes {
                let explicit = inherited_from_base.get(&mode.mode_id).copied();
                let init_source = mode.source == comp.base.source;
                let init_awards = mode.awards == comp.base.awards;
                let init_lines = mode.lines == comp.base.lines;
                let init_win_rules = mode.win_rules == comp.base.win_rules;
                let init_grid_effects = mode.grid_effects == comp.feature_base_grid_effects();
                let is_first_free = first_free_mode_id.as_deref() == Some(mode.mode_id.as_str());
                let explicit_source = explicit.and_then(|f| f.source);
                if is_first_free
                    && let (Some(es), Some(ms)) = (explicit_source, mirror_feature_source)
                    && es != ms
                {
                    return None;
                }
                let source_hint = explicit_source.or(if is_first_free {
                    mirror_feature_source
                } else {
                    None
                });
                let inherit_source = if has_feature_weight_gene && is_first_free {
                    if source_hint == Some(true) {
                        return None;
                    }
                    false
                } else {
                    resolve_inheritance_flag(source_hint, init_source)?
                };
                mode_inheritance.push(ResolvedModeInheritance {
                    source: inherit_source,
                    awards: resolve_inheritance_flag(explicit.and_then(|f| f.awards), init_awards)?,
                    lines: resolve_inheritance_flag(explicit.and_then(|f| f.lines), init_lines)?,
                    win_rules: resolve_inheritance_flag(
                        explicit.and_then(|f| f.win_rules),
                        init_win_rules,
                    )?,
                    grid_effects: resolve_inheritance_flag(
                        explicit.and_then(|f| f.grid_effects),
                        init_grid_effects,
                    )?,
                });
            }
            return Some(Self::Composed {
                first_free_index,
                first_free_mode_id,
                mode_inheritance,
            });
        }
        if bytes.starts_with(br#"["emotiona-grid-effects-math","#) {
            if !inherited_from_base.is_empty() {
                return None;
            }
            let [tag, version, base_raw, config]: [&RawValue; 4] =
                serde_json::from_slice(bytes).ok()?;
            let [base_tag, base_version, inner_raw, rules]: [&RawValue; 4] =
                serde_json::from_slice(base_raw.get().as_bytes()).ok()?;
            let base = LinesMathParts::parse(inner_raw.get().as_bytes())?;
            return Some(Self::GridEffects {
                tag,
                version,
                base_tag,
                base_version,
                base,
                rules,
                config,
            });
        }
        if bytes.starts_with(br#"["emotiona-free-spins-math","#) {
            let [tag, version, base_raw, feature_raw, config]: [&RawValue; 5] =
                serde_json::from_slice(bytes).ok()?;
            let [base_tag, base_version, inner_raw, rules]: [&RawValue; 4] =
                serde_json::from_slice(base_raw.get().as_bytes()).ok()?;
            let base = LinesMathParts::parse(inner_raw.get().as_bytes())?;
            let feature = LinesMathParts::parse(feature_raw.get().as_bytes())?;
            let base_def = &source.snapshot().definition;
            let feat_def = &source.free_spins()?.definition;
            if !inherited_from_base
                .keys()
                .all(|mode_id| mode_id == &feat_def.mode_id)
            {
                return None;
            }
            let explicit = inherited_from_base.get(&feat_def.mode_id).copied();
            let init_awards = base.awards.get() == feature.awards.get();
            let mirror_awards =
                resolve_inheritance_flag(explicit.and_then(|f| f.awards), init_awards)?;
            let same_source_kind =
                base_def.independent_weights.is_some() == feat_def.independent_weights.is_some();
            let explicit_source = explicit.and_then(|f| f.source);
            if let (Some(es), Some(ms)) = (explicit_source, mirror_feature_source)
                && es != ms
            {
                return None;
            }
            let source_hint = explicit_source.or(mirror_feature_source);
            let init_source = same_source_kind
                && if base_def.independent_weights.is_none() {
                    base_def.strips == feat_def.strips
                } else {
                    base_def.independent_weights == feat_def.independent_weights
                };
            let mirror_source = if has_feature_weight_gene || !same_source_kind {
                if source_hint == Some(true) {
                    return None;
                }
                false
            } else {
                resolve_inheritance_flag(source_hint, init_source)?
            };
            return Some(Self::FreeSpins {
                tag,
                version,
                base_tag,
                base_version,
                base,
                rules,
                feature,
                config,
                mirror_awards,
                mirror_source,
            });
        }
        if bytes.starts_with(br#"["emotiona-win-rules-math","#) {
            if !inherited_from_base.is_empty() {
                return None;
            }
            let [tag, version, inner_raw, rules]: [&RawValue; 4] =
                serde_json::from_slice(bytes).ok()?;
            let base = LinesMathParts::parse(inner_raw.get().as_bytes())?;
            return Some(Self::WinRules {
                tag,
                version,
                base,
                rules,
            });
        }
        if !inherited_from_base.is_empty() {
            return None;
        }
        Some(Self::Classic(LinesMathParts::parse(bytes)?))
    }

    fn materialize_bytes(
        &self,
        source: &ResolvedSnapshot,
        patch: &MaterializePatch<'_>,
    ) -> Result<Vec<u8>, Rejection> {
        if let Self::Composed {
            first_free_index,
            first_free_mode_id,
            mode_inheritance,
        } = self
        {
            if patch.free_spins_config.is_some() {
                return Err(Rejection::InvalidSnapshot);
            }
            let comp = source.composed().ok_or(Rejection::InvalidSnapshot)?;
            let mut base = comp.base.clone();
            let mut feature_modes = comp.feature_modes.clone();
            let mut features = comp.features.clone();

            match (patch.base_strips, patch.base_weights) {
                (Some(strips), None) => {
                    base.source = ModeSource::Cyclic(strips.to_vec());
                }
                (None, Some(weights)) => {
                    base.source = ModeSource::Independent(weights.to_vec());
                }
                (None, None) => {}
                (Some(_), Some(_)) => return Err(Rejection::InvalidSnapshot),
            }
            if let Some(values) = patch.awards {
                if values.len() != base.awards.len() {
                    return Err(Rejection::InvalidSnapshot);
                }
                for (award, &amount) in base.awards.iter_mut().zip(values) {
                    award.amount = amount;
                }
            }
            if let Some(updated_rules) = patch.win_rules {
                base.win_rules = updated_rules.clone();
            } else if patch.awards.is_some() {
                let largest_multiplier = base
                    .grid_effects
                    .as_ref()
                    .map_or(1, grid_effects::Config::largest_cascade_multiplier);
                base.win_rules
                    .normalize_for_v8(
                        &base.symbols,
                        &base.lines,
                        &base.awards,
                        comp.dimensions,
                        comp.layout.as_ref(),
                        largest_multiplier,
                    )
                    .map_err(|_| Rejection::InvalidSnapshot)?;
            }
            if let Some(updated_grid) = patch.grid_effects {
                base.grid_effects = Some(updated_grid.clone());
            }

            let base_source_changed = patch.base_strips.is_some() || patch.base_weights.is_some();
            for (feat_mode, inh) in feature_modes.iter_mut().zip(mode_inheritance) {
                let mode_patch = patch.mode_patches.get(&feat_mode.mode_id);
                if let Some(strips) = mode_patch.and_then(|p| p.strips.as_ref()) {
                    feat_mode.source = ModeSource::Cyclic(strips.clone());
                } else if let Some(weights) = mode_patch.and_then(|p| p.weights.as_ref()) {
                    feat_mode.source = ModeSource::Independent(weights.clone());
                } else if first_free_mode_id.as_deref() == Some(feat_mode.mode_id.as_str())
                    && let Some(fw) = patch.feature_weights
                {
                    feat_mode.source = ModeSource::Independent(fw.to_vec());
                } else if inh.source && base_source_changed {
                    feat_mode.source = base.source.clone();
                }

                let mut mode_awards_changed = false;
                if let Some(values) = mode_patch.and_then(|p| p.awards.as_ref()) {
                    if values.len() != feat_mode.awards.len() {
                        return Err(Rejection::InvalidSnapshot);
                    }
                    for (award, &amount) in feat_mode.awards.iter_mut().zip(values) {
                        award.amount = amount;
                    }
                    mode_awards_changed = true;
                } else if inh.awards && patch.awards.is_some() {
                    feat_mode.awards = base.awards.clone();
                    mode_awards_changed = true;
                }
                let _ = inh.lines;
                if inh.win_rules && patch.win_rules.is_some() {
                    feat_mode.win_rules = base.win_rules.clone();
                } else if mode_awards_changed {
                    feat_mode
                        .win_rules
                        .normalize_for_v8(
                            &feat_mode.symbols,
                            &feat_mode.lines,
                            &feat_mode.awards,
                            comp.dimensions,
                            comp.layout.as_ref(),
                            1,
                        )
                        .map_err(|_| Rejection::InvalidSnapshot)?;
                }
                if let Some(updated_grid) = mode_patch.and_then(|p| p.grid_effects.as_ref()) {
                    feat_mode.grid_effects = Some(updated_grid.clone());
                } else if inh.grid_effects && patch.grid_effects.is_some() {
                    feat_mode.grid_effects = base
                        .grid_effects
                        .as_ref()
                        .map(grid_effects::Config::without_cascade_multipliers);
                }
            }

            if let Some(fs_patch) = patch.composed_free_spins_rules {
                let idx = (*first_free_index).ok_or(Rejection::InvalidSnapshot)?;
                let FeatureBehavior::Additive {
                    initial_spins,
                    retrigger_spins,
                    multiplier,
                    ..
                } = &mut features[idx].behavior
                else {
                    return Err(Rejection::InvalidSnapshot);
                };
                if let Some(v) = fs_patch.initial_spins {
                    *initial_spins = v;
                }
                if let Some(v) = fs_patch.retrigger_spins {
                    *retrigger_spins = v;
                }
                if let Some(v) = fs_patch.initial_multiplier {
                    multiplier.initial = v;
                }
                if let Some(v) = fs_patch.multiplier_increment {
                    multiplier.increment = v;
                }
            }

            for feature in &mut features {
                let Some(mode_patch) = patch.mode_patches.get(&feature.mode_id) else {
                    continue;
                };
                if let Some(fs_patch) = mode_patch.free_spins_rules {
                    let FeatureBehavior::Additive {
                        initial_spins,
                        retrigger_spins,
                        multiplier,
                        ..
                    } = &mut feature.behavior
                    else {
                        return Err(Rejection::InvalidSnapshot);
                    };
                    if let Some(v) = fs_patch.initial_spins {
                        *initial_spins = v;
                    }
                    if let Some(v) = fs_patch.retrigger_spins {
                        *retrigger_spins = v;
                    }
                    if let Some(v) = fs_patch.initial_multiplier {
                        multiplier.initial = v;
                    }
                    if let Some(v) = fs_patch.multiplier_increment {
                        multiplier.increment = v;
                    }
                }
                if let Some(hs_patch) = mode_patch.hold_spin_rules {
                    let FeatureBehavior::Reset {
                        initial_spins,
                        full_grid_bonus,
                        multiplier,
                        ..
                    } = &mut feature.behavior
                    else {
                        return Err(Rejection::InvalidSnapshot);
                    };
                    if let Some(v) = hs_patch.initial_spins {
                        *initial_spins = v;
                    }
                    if let Some(v) = hs_patch.full_grid_bonus {
                        *full_grid_bonus = Some(v);
                    }
                    if let Some(v) = hs_patch.initial_multiplier {
                        multiplier.initial = v;
                    }
                    if let Some(v) = hs_patch.multiplier_increment {
                        multiplier.increment = v;
                    }
                }
            }

            composed::normalize_features(
                &mut features,
                &base,
                &mut feature_modes,
                comp.dimensions,
                comp.layout.as_ref(),
            )
            .map_err(|_| Rejection::InvalidSnapshot)?;

            let mut wager_mode = comp.wager_mode.clone();
            if let Some(new_cost) = patch.wager_cost {
                let mode = wager_mode.as_mut().ok_or(Rejection::InvalidSnapshot)?;
                match mode {
                    WagerMode::AnteBet { cost, .. } | WagerMode::BuyBonus { cost, .. } => {
                        *cost = new_cost;
                    }
                }
            }
            composed::validate_base_grid_options(
                &base,
                &feature_modes,
                &features,
                wager_mode.as_ref(),
            )
            .map_err(|_| Rejection::InvalidSnapshot)?;
            composed::validate_round_counter(
                &base,
                &feature_modes,
                &features,
                wager_mode.as_ref(),
                comp.dimensions,
                comp.layout.as_ref(),
            )
            .map_err(|_| Rejection::InvalidSnapshot)?;

            let next_resolved = composed::Resolved {
                dimensions: comp.dimensions,
                layout: comp.layout.clone(),
                base,
                feature_modes,
                features,
                wager_mode,
                fast: std::sync::OnceLock::new(),
                round_counter_analysis: std::sync::OnceLock::new(),
            };
            return encode_composed_math(&next_resolved, source.stream_version())
                .map_err(|_| Rejection::InvalidSnapshot);
        }

        if patch.composed_free_spins_rules.is_some()
            || !patch.mode_patches.is_empty()
            || patch.wager_cost.is_some()
        {
            return Err(Rejection::InvalidSnapshot);
        }
        let base_def = &source.snapshot().definition;
        let award_tuples: Option<Vec<(&str, usize, Amount)>> = patch.awards.map(|values| {
            base_def
                .awards
                .iter()
                .zip(values)
                .map(|(award, &amount)| (award.symbol_id.as_str(), award.count, amount))
                .collect()
        });
        let award_slice = award_tuples.as_deref();
        match self {
            Self::Composed { .. } => unreachable!(),
            Self::Classic(parts) => {
                if patch.win_rules.is_some()
                    || patch.grid_effects.is_some()
                    || patch.free_spins_config.is_some()
                {
                    return Err(Rejection::InvalidSnapshot);
                }
                let raw =
                    parts.serialize_raw(patch.base_strips, patch.base_weights, award_slice)?;
                Ok(raw.get().as_bytes().to_vec())
            }
            Self::WinRules {
                tag,
                version,
                base,
                rules,
            } => {
                if patch.grid_effects.is_some() || patch.free_spins_config.is_some() {
                    return Err(Rejection::InvalidSnapshot);
                }
                let inner =
                    base.serialize_raw(patch.base_strips, patch.base_weights, award_slice)?;
                let rules_raw: Box<RawValue> = match patch.win_rules {
                    Some(updated) => serde_json::value::to_raw_value(updated)
                        .map_err(|_| Rejection::InvalidSnapshot)?,
                    None => (*rules).to_owned(),
                };
                serde_json::to_vec(&(tag, version, inner, rules_raw))
                    .map_err(|_| Rejection::InvalidSnapshot)
            }
            Self::FreeSpins {
                tag,
                version,
                base_tag,
                base_version,
                base,
                rules,
                feature,
                config,
                mirror_awards,
                mirror_source,
            } => {
                if patch.grid_effects.is_some() {
                    return Err(Rejection::InvalidSnapshot);
                }
                let inner_base =
                    base.serialize_raw(patch.base_strips, patch.base_weights, award_slice)?;
                let rules_raw: Box<RawValue> = match patch.win_rules {
                    Some(updated) => serde_json::value::to_raw_value(updated)
                        .map_err(|_| Rejection::InvalidSnapshot)?,
                    None => (*rules).to_owned(),
                };
                let base_wrapped = serde_json::value::to_raw_value(&(
                    base_tag,
                    base_version,
                    inner_base,
                    rules_raw,
                ))
                .map_err(|_| Rejection::InvalidSnapshot)?;
                let (feat_strips, feat_weights) = if let Some(fw) = patch.feature_weights {
                    (None, Some(fw))
                } else if *mirror_source {
                    (patch.base_strips, patch.base_weights)
                } else {
                    (None, None)
                };
                let feat_awards = if *mirror_awards { award_slice } else { None };
                let feature_raw = feature.serialize_raw(feat_strips, feat_weights, feat_awards)?;
                let config_raw: Box<RawValue> = match patch.free_spins_config {
                    Some(updated) => serde_json::value::to_raw_value(updated)
                        .map_err(|_| Rejection::InvalidSnapshot)?,
                    None => (*config).to_owned(),
                };
                serde_json::to_vec(&(tag, version, base_wrapped, feature_raw, config_raw))
                    .map_err(|_| Rejection::InvalidSnapshot)
            }
            Self::GridEffects {
                tag,
                version,
                base_tag,
                base_version,
                base,
                rules,
                config,
            } => {
                if patch.free_spins_config.is_some() {
                    return Err(Rejection::InvalidSnapshot);
                }
                let inner_base =
                    base.serialize_raw(patch.base_strips, patch.base_weights, award_slice)?;
                let rules_raw: Box<RawValue> = match patch.win_rules {
                    Some(updated) => serde_json::value::to_raw_value(updated)
                        .map_err(|_| Rejection::InvalidSnapshot)?,
                    None => (*rules).to_owned(),
                };
                let base_wrapped = serde_json::value::to_raw_value(&(
                    base_tag,
                    base_version,
                    inner_base,
                    rules_raw,
                ))
                .map_err(|_| Rejection::InvalidSnapshot)?;
                let config_raw: Box<RawValue> = match patch.grid_effects {
                    Some(updated) => serde_json::value::to_raw_value(updated)
                        .map_err(|_| Rejection::InvalidSnapshot)?,
                    None => (*config).to_owned(),
                };
                serde_json::to_vec(&(tag, version, base_wrapped, config_raw))
                    .map_err(|_| Rejection::InvalidSnapshot)
            }
        }
    }
}

#[derive(Clone, Debug)]
struct AwardAxis {
    indices: Vec<usize>,
    min: u64,
    max: u64,
    step: u64,
    baseline: u64,
}

impl AwardAxis {
    fn snap(&self, value: u64) -> u64 {
        let clamped = value.clamp(self.min, self.max);
        let rem = clamped % self.step;
        let down = clamped - rem;
        let up = down.saturating_add(self.step);
        if down < self.min {
            up.min(self.max)
        } else if up > self.max || clamped - down <= up - clamped {
            down
        } else {
            up
        }
    }

    fn ceil_grid(&self, lower: u64) -> u64 {
        let target = lower.max(self.min);
        let rem = target % self.step;
        let aligned = if rem == 0 {
            target
        } else {
            target.saturating_add(self.step - rem)
        };
        if aligned <= self.max {
            aligned
        } else {
            self.floor_grid(self.max)
        }
    }

    fn floor_grid(&self, upper: u64) -> u64 {
        let target = upper.min(self.max);
        let aligned = target - (target % self.step);
        if aligned >= self.min {
            aligned
        } else {
            self.ceil_grid(self.min)
        }
    }

    fn step_count(&self) -> u64 {
        let first = self.ceil_grid(self.min);
        let last = self.floor_grid(self.max);
        if last < first {
            1
        } else {
            (last - first) / self.step + 1
        }
    }

    fn value_at_step(&self, idx: u64) -> u64 {
        let first = self.ceil_grid(self.min);
        (first + idx.saturating_mul(self.step)).min(self.floor_grid(self.max))
    }
}

#[derive(Clone, Debug)]
struct CountRule {
    symbol: String,
    min: u32,
    max: u32,
    baseline: u32,
}

#[derive(Clone, Debug)]
struct ReelCountGroup {
    reel: usize,
    slots: u32,
    rules: Vec<CountRule>,
}

#[derive(Clone, Debug)]
struct WeightRule {
    baseline_index: usize,
    symbol: String,
    min: u32,
    max: u32,
    baseline: u32,
}

#[derive(Clone, Debug)]
struct WeightGeneSpace {
    baseline: Vec<(String, u32)>,
    rules: Vec<WeightRule>,
    has_fixed_positive: bool,
}

#[derive(Clone, Debug)]
struct ArrangementGeneSpace {
    reel: usize,
    min_length: usize,
    max_length: usize,
    limits: Vec<ArrangementLimit>,
    fill_symbols: Vec<String>,
    locked_stops: BTreeSet<usize>,
    count_locks: Vec<(String, u32)>,
}

#[derive(Clone, Debug)]
struct GridCoinWeightRule {
    baseline_index: usize,
    amount: Amount,
    min: u32,
    max: u32,
    baseline: u32,
}

#[derive(Clone, Debug)]
struct GridCollectGeneSpace {
    action_id: String,
    baseline: Vec<(Amount, u32)>,
    rules: Vec<GridCoinWeightRule>,
}

#[derive(Clone, Copy, Debug)]
struct FreeSpinsRuleAxis {
    min: u32,
    max: u32,
    baseline: u32,
}

#[derive(Clone, Copy, Debug, Default)]
struct FreeSpinsRuleSpace {
    initial_spins: Option<FreeSpinsRuleAxis>,
    retrigger_spins: Option<FreeSpinsRuleAxis>,
    initial_multiplier: Option<FreeSpinsRuleAxis>,
    multiplier_increment: Option<FreeSpinsRuleAxis>,
}

impl FreeSpinsRuleSpace {
    fn active_count(&self) -> usize {
        usize::from(self.initial_spins.is_some())
            + usize::from(self.retrigger_spins.is_some())
            + usize::from(self.initial_multiplier.is_some())
            + usize::from(self.multiplier_increment.is_some())
    }

    fn baseline(&self) -> FreeSpinsRuleGenome {
        FreeSpinsRuleGenome {
            initial_spins: self.initial_spins.map(|a| a.baseline),
            retrigger_spins: self.retrigger_spins.map(|a| a.baseline),
            initial_multiplier: self.initial_multiplier.map(|a| a.baseline),
            multiplier_increment: self.multiplier_increment.map(|a| a.baseline),
        }
    }
}

#[derive(Clone, Copy, Debug)]
struct FreeSpinsRuleBaseline {
    initial_spins: u32,
    retrigger_spins: u32,
    initial_multiplier: u32,
    multiplier_increment: u32,
    max_spins: u32,
    mult_steps: u32,
}

#[derive(Clone, Debug, Default)]
struct HoldSpinRuleSpace {
    initial_spins: Option<FreeSpinsRuleAxis>,
    full_grid_bonus: Option<AwardAxis>,
    initial_multiplier: Option<FreeSpinsRuleAxis>,
    multiplier_increment: Option<FreeSpinsRuleAxis>,
    baseline: HoldSpinRuleBaseline,
}

impl HoldSpinRuleSpace {
    fn active_count(&self) -> usize {
        usize::from(self.initial_spins.is_some())
            + usize::from(self.full_grid_bonus.is_some())
            + usize::from(self.initial_multiplier.is_some())
            + usize::from(self.multiplier_increment.is_some())
    }

    fn baseline_genome(&self) -> HoldSpinRuleGenome {
        HoldSpinRuleGenome {
            initial_spins: self.initial_spins.map(|a| a.baseline),
            full_grid_bonus: self.full_grid_bonus.as_ref().map(|a| Amount(a.baseline)),
            initial_multiplier: self.initial_multiplier.map(|a| a.baseline),
            multiplier_increment: self.multiplier_increment.map(|a| a.baseline),
        }
    }
}

#[derive(Clone, Copy, Debug, Default)]
struct HoldSpinRuleBaseline {
    initial_spins: u32,
    full_grid_bonus: Option<Amount>,
    initial_multiplier: u32,
    multiplier_increment: u32,
    mult_steps: u32,
    multiply_coins: bool,
    max_coin_value: u64,
    active_cells: usize,
}

fn free_spins_rule_baseline_for_feature(
    feat: &composed::FeatureConfig,
    mode: &composed::ComposedModeDefinition,
) -> Option<FreeSpinsRuleBaseline> {
    let FeatureBehavior::Additive {
        initial_spins,
        retrigger_spins,
        multiplier,
        ..
    } = feat.behavior
    else {
        return None;
    };
    let cascade_limit = mode
        .grid_effects
        .as_ref()
        .map_or(0, grid_effects::Config::cascade_limit);
    let mult_steps = if multiplier.step_on == StepOn::Cascade && multiplier.reset_per_spin {
        u32::from(cascade_limit)
    } else {
        MAX_STEPS_V8
    };
    Some(FreeSpinsRuleBaseline {
        initial_spins,
        retrigger_spins,
        initial_multiplier: multiplier.initial,
        multiplier_increment: multiplier.increment,
        max_spins: MAX_STEPS_V8,
        mult_steps,
    })
}

fn hold_spin_rule_baseline_for_feature(
    comp: &composed::Resolved,
    feat: &composed::FeatureConfig,
    mode: &composed::ComposedModeDefinition,
) -> Option<HoldSpinRuleBaseline> {
    let FeatureBehavior::Reset {
        initial_spins,
        full_grid_bonus,
        multiplier,
        ..
    } = feat.behavior
    else {
        return None;
    };
    let cascade_limit = mode
        .grid_effects
        .as_ref()
        .map_or(0, grid_effects::Config::cascade_limit);
    let mult_steps = if multiplier.step_on == StepOn::Cascade && multiplier.reset_per_spin {
        u32::from(cascade_limit)
    } else {
        MAX_STEPS_V8
    };
    let max_coin_value = mode
        .grid_effects
        .as_ref()
        .map(|cfg| {
            cfg.actions_iter()
                .filter_map(|a| a.values.as_ref())
                .flat_map(|vals| vals.iter().map(|(amt, _)| amt.0))
                .max()
                .unwrap_or(0)
        })
        .unwrap_or(0);
    Some(HoldSpinRuleBaseline {
        initial_spins,
        full_grid_bonus,
        initial_multiplier: multiplier.initial,
        multiplier_increment: multiplier.increment,
        mult_steps,
        multiply_coins: multiplier.multiply_coins,
        max_coin_value,
        active_cells: comp.active_cell_count(),
    })
}

fn free_spins_rule_baseline(source: &ResolvedSnapshot) -> Option<FreeSpinsRuleBaseline> {
    if let Some(comp) = source.composed() {
        let (_, feat, mode) = first_free_spins_feature(comp)?;
        free_spins_rule_baseline_for_feature(feat, mode)
    } else {
        let cfg = &source.free_spins()?.config;
        Some(FreeSpinsRuleBaseline {
            initial_spins: cfg.initial_spins,
            retrigger_spins: cfg.retrigger_spins,
            initial_multiplier: cfg.initial_multiplier,
            multiplier_increment: cfg.multiplier_increment,
            max_spins: MAX_STEPS,
            mult_steps: MAX_STEPS,
        })
    }
}

struct ModeGeneSpace {
    mode_id: String,
    mode_index: usize,
    feature_index: usize,
    award_axes: Vec<AwardAxis>,
    award_to_axis: Vec<Option<usize>>,
    award_order: Vec<(usize, usize)>,
    reel_counts: Vec<ReelCountGroup>,
    locked_stops: Vec<BTreeSet<usize>>,
    weights: Option<WeightGeneSpace>,
    strip_arrangements: Vec<ArrangementGeneSpace>,
    grid_refill_weights: Option<WeightGeneSpace>,
    grid_coin_weights: Vec<GridCollectGeneSpace>,
    free_spins_rules: Option<FreeSpinsRuleSpace>,
    hold_spin_rules: Option<HoldSpinRuleSpace>,
}

impl ModeGeneSpace {
    fn eligible_edits(&self) -> usize {
        self.award_axes
            .iter()
            .map(|a| a.indices.len())
            .sum::<usize>()
            + self
                .reel_counts
                .iter()
                .map(|g| g.rules.len())
                .sum::<usize>()
            + self.weights.as_ref().map_or(0, |w| w.rules.len())
            + self.strip_arrangements.len()
            + self
                .grid_refill_weights
                .as_ref()
                .map_or(0, |w| w.rules.len())
            + self
                .grid_coin_weights
                .iter()
                .map(|g| g.rules.len())
                .sum::<usize>()
            + self
                .free_spins_rules
                .as_ref()
                .map_or(0, FreeSpinsRuleSpace::active_count)
            + self
                .hold_spin_rules
                .as_ref()
                .map_or(0, HoldSpinRuleSpace::active_count)
    }

    fn locus_count(&self) -> usize {
        self.award_axes.len()
            + self.reel_counts.len()
            + self.weights.as_ref().map_or(0, |w| w.rules.len())
            + self.strip_arrangements.len()
            + self
                .grid_refill_weights
                .as_ref()
                .map_or(0, |w| w.rules.len())
            + self
                .grid_coin_weights
                .iter()
                .map(|g| g.rules.len())
                .sum::<usize>()
            + self
                .free_spins_rules
                .as_ref()
                .map_or(0, FreeSpinsRuleSpace::active_count)
            + self
                .hold_spin_rules
                .as_ref()
                .map_or(0, HoldSpinRuleSpace::active_count)
    }
}

fn source_reel_heights(source: &ResolvedSnapshot) -> Vec<usize> {
    if let Some(comp) = source.composed() {
        if let Some(layout) = comp.layout.as_ref() {
            return layout.heights.clone();
        }
        return vec![comp.dimensions.rows; comp.dimensions.reels];
    }
    if let Some(layout) = source.win_rules().and_then(WinRules::layout) {
        return layout.heights.clone();
    }
    vec![3; 5]
}

fn base_symbols(source: &ResolvedSnapshot) -> &[String] {
    if let Some(comp) = source.composed() {
        &comp.base.symbols
    } else {
        &source.snapshot().definition.symbols
    }
}

fn base_awards(source: &ResolvedSnapshot) -> &[Award] {
    if let Some(comp) = source.composed() {
        &comp.base.awards
    } else {
        &source.snapshot().definition.awards
    }
}

fn base_strips(source: &ResolvedSnapshot) -> Option<&[Vec<String>]> {
    if let Some(comp) = source.composed() {
        match &comp.base.source {
            ModeSource::Cyclic(strips) => Some(strips.as_slice()),
            ModeSource::Independent(_) => None,
        }
    } else {
        let def = &source.snapshot().definition;
        def.independent_weights
            .is_none()
            .then_some(def.strips.as_slice())
    }
}

fn base_independent_weights(source: &ResolvedSnapshot) -> Option<&[(String, u32)]> {
    if let Some(comp) = source.composed() {
        match &comp.base.source {
            ModeSource::Independent(weights) => Some(weights.as_slice()),
            ModeSource::Cyclic(_) => None,
        }
    } else {
        source.snapshot().definition.independent_weights.as_deref()
    }
}

type FeatureIndependentRef<'a> = (&'a [String], &'a [(String, u32)]);

fn feature_independent_source(source: &ResolvedSnapshot) -> Option<FeatureIndependentRef<'_>> {
    if let Some(comp) = source.composed() {
        let (_, _, mode) = first_free_spins_feature(comp)?;
        match &mode.source {
            ModeSource::Independent(weights) => Some((mode.symbols.as_slice(), weights.as_slice())),
            ModeSource::Cyclic(_) => None,
        }
    } else {
        let feat_def = &source.free_spins()?.definition;
        feat_def
            .independent_weights
            .as_deref()
            .map(|w| (feat_def.symbols.as_slice(), w))
    }
}

fn base_win_rules(source: &ResolvedSnapshot) -> Option<&WinRules> {
    if let Some(comp) = source.composed() {
        Some(&comp.base.win_rules)
    } else {
        source.win_rules()
    }
}

fn base_grid_effects(source: &ResolvedSnapshot) -> Option<&grid_effects::Config> {
    if let Some(comp) = source.composed() {
        comp.base.grid_effects.as_ref()
    } else {
        source.grid_effects()
    }
}

pub struct GeneSpace<'a> {
    source: &'a ResolvedSnapshot,
    support: GeneSupport,
    patcher: CanonicalPatcher<'a>,
    reel_heights: Vec<usize>,
    award_axes: Vec<AwardAxis>,
    /// Map from base `awards` index -> `award_axes` index (if adjustable).
    award_to_axis: Vec<Option<usize>>,
    award_order: Vec<(usize, usize)>,
    reel_counts: Vec<ReelCountGroup>,
    locked_stops: Vec<BTreeSet<usize>>,
    base_weights: Option<WeightGeneSpace>,
    feature_weights: Option<WeightGeneSpace>,
    strip_arrangements: Vec<ArrangementGeneSpace>,
    rule_award_entries: Vec<(String, usize, Amount)>,
    rule_award_axes: Vec<AwardAxis>,
    rule_award_to_axis: Vec<Option<usize>>,
    rule_award_order: Vec<(usize, usize)>,
    grid_refill_weights: Option<WeightGeneSpace>,
    grid_collect_weights: Vec<GridCollectGeneSpace>,
    free_spins_rules: Option<FreeSpinsRuleSpace>,
    wager_cost: Option<AwardAxis>,
    mode_spaces: Vec<ModeGeneSpace>,
    eligible_edits: usize,
}

fn gcd_u64(mut a: u64, mut b: u64) -> u64 {
    while b != 0 {
        (a, b) = (b, a % b);
    }
    a
}

fn build_award_axis(
    group: Vec<usize>,
    bounds: &BTreeMap<usize, &AwardBounds>,
    awards: &[Award],
) -> Option<Option<AwardAxis>> {
    let baseline = awards[*group.first()?].amount.0;
    if group.iter().any(|&i| awards[i].amount.0 != baseline) {
        return None;
    }
    let (mut min, mut max, mut step) = (1_u64, u64::MAX, 1_u64);
    for index in &group {
        let Some(rule) = bounds.get(index) else {
            // A tie to a locked award fixes the entire group.
            return Some(None);
        };
        min = min.max(rule.min.0);
        max = max.min(rule.max.0);
        let g = gcd_u64(step, rule.increment.0);
        step = (step / g).checked_mul(rule.increment.0)?;
    }
    if !(min..=max).contains(&baseline) || !baseline.is_multiple_of(step) {
        return None;
    }
    let axis = AwardAxis {
        indices: group,
        min,
        max,
        step,
        baseline,
    };
    Some((axis.step_count() > 1).then_some(axis))
}

fn build_weight_space(
    spec: &WeightGeneSpec,
    symbols: &[String],
    expected: &[(String, u32)],
) -> Option<WeightGeneSpace> {
    if spec.baseline.len() > symbols.len()
        || !spec.baseline.windows(2).all(|p| p[0].0 < p[1].0)
        || !spec
            .baseline
            .iter()
            .all(|(id, w)| symbols.contains(id) && *w <= independent::MAX_WEIGHT)
        || normalized_weights(&spec.baseline).as_deref() != Some(expected)
    {
        return None;
    }
    let mut seen = BTreeSet::new();
    let mut rules = Vec::new();
    for bound in &spec.bounds {
        if !seen.insert(bound.symbol_id.as_str())
            || bound.min > bound.max
            || bound.max > independent::MAX_WEIGHT
        {
            return None;
        }
        let baseline_index = spec
            .baseline
            .binary_search_by(|(id, _)| id.as_str().cmp(bound.symbol_id.as_str()))
            .ok()?;
        let baseline_val = spec.baseline[baseline_index].1;
        if !(bound.min..=bound.max).contains(&baseline_val) {
            return None;
        }
        if bound.min < bound.max {
            rules.push(WeightRule {
                baseline_index,
                symbol: bound.symbol_id.clone(),
                min: bound.min,
                max: bound.max,
                baseline: baseline_val,
            });
        }
    }
    rules.sort_unstable_by(|a, b| a.symbol.cmp(&b.symbol));
    let adjustable_indices: BTreeSet<usize> = rules.iter().map(|r| r.baseline_index).collect();
    let has_fixed_positive = spec
        .baseline
        .iter()
        .enumerate()
        .any(|(i, (_, w))| !adjustable_indices.contains(&i) && *w > 0);
    if !has_fixed_positive && !rules.iter().any(|r| r.max > 0) {
        return None;
    }
    Some(WeightGeneSpace {
        baseline: spec.baseline.clone(),
        rules,
        has_fixed_positive,
    })
}

fn build_rule_award_axis(
    group: Vec<usize>,
    bounds: &BTreeMap<usize, &RuleAwardBounds>,
    entries: &[(String, usize, Amount)],
) -> Option<Option<AwardAxis>> {
    let baseline = entries[*group.first()?].2.0;
    if group.iter().any(|&i| entries[i].2.0 != baseline) {
        return None;
    }
    let (mut min, mut max, mut step) = (1_u64, u64::MAX, 1_u64);
    for index in &group {
        let Some(rule) = bounds.get(index) else {
            return Some(None);
        };
        min = min.max(rule.min.0);
        max = max.min(rule.max.0);
        let g = gcd_u64(step, rule.increment.0);
        step = (step / g).checked_mul(rule.increment.0)?;
    }
    if !(min..=max).contains(&baseline) || !baseline.is_multiple_of(step) {
        return None;
    }
    let axis = AwardAxis {
        indices: group,
        min,
        max,
        step,
        baseline,
    };
    Some((axis.step_count() > 1).then_some(axis))
}

fn build_grid_refill_weight_space(
    spec: &WeightGeneSpec,
    config: &grid_effects::Config,
) -> Option<WeightGeneSpace> {
    if !config.uses_refill() {
        return None;
    }
    let expected = config.refill();
    if spec.baseline.len() != expected.len() || !spec.baseline.windows(2).all(|p| p[0].0 < p[1].0) {
        return None;
    }
    let mut normalized = spec.baseline.clone();
    grid_effects::normalize_weights(&mut normalized).ok()?;
    if normalized != expected {
        return None;
    }
    let mut seen = BTreeSet::new();
    let mut rules = Vec::new();
    for bound in &spec.bounds {
        if !seen.insert(bound.symbol_id.as_str())
            || bound.min == 0
            || bound.min > bound.max
            || bound.max > grid_effects::MAX_WEIGHT
        {
            return None;
        }
        let baseline_index = spec
            .baseline
            .binary_search_by(|(id, _)| id.as_str().cmp(bound.symbol_id.as_str()))
            .ok()?;
        let baseline_val = spec.baseline[baseline_index].1;
        if !(bound.min..=bound.max).contains(&baseline_val) {
            return None;
        }
        if bound.min < bound.max {
            rules.push(WeightRule {
                baseline_index,
                symbol: bound.symbol_id.clone(),
                min: bound.min,
                max: bound.max,
                baseline: baseline_val,
            });
        }
    }
    rules.sort_unstable_by(|a, b| a.symbol.cmp(&b.symbol));
    Some(WeightGeneSpace {
        baseline: spec.baseline.clone(),
        rules,
        has_fixed_positive: true,
    })
}

fn build_grid_collect_weight_space(
    spec: &GridCollectWeightsSpec,
    config: &grid_effects::Config,
    allow_lock: bool,
) -> Option<Option<GridCollectGeneSpace>> {
    let expected = if allow_lock {
        config.coin_values(&spec.action_id)?
    } else {
        config.collect_values(&spec.action_id)?
    };
    if spec.baseline.len() != expected.len() || !spec.baseline.windows(2).all(|p| p[0].0 < p[1].0) {
        return None;
    }
    let mut normalized = spec.baseline.clone();
    grid_effects::normalize_weights(&mut normalized).ok()?;
    if normalized != expected {
        return None;
    }
    let mut seen = BTreeSet::new();
    let mut rules = Vec::new();
    for bound in &spec.bounds {
        if !seen.insert(bound.amount)
            || bound.min == 0
            || bound.min > bound.max
            || bound.max > grid_effects::MAX_WEIGHT
        {
            return None;
        }
        let baseline_index = spec
            .baseline
            .binary_search_by_key(&bound.amount, |(amount, _)| *amount)
            .ok()?;
        let baseline_val = spec.baseline[baseline_index].1;
        if !(bound.min..=bound.max).contains(&baseline_val) {
            return None;
        }
        if bound.min < bound.max {
            rules.push(GridCoinWeightRule {
                baseline_index,
                amount: bound.amount,
                min: bound.min,
                max: bound.max,
                baseline: baseline_val,
            });
        }
    }
    rules.sort_unstable_by_key(|r| r.amount);
    Some((!rules.is_empty()).then_some(GridCollectGeneSpace {
        action_id: spec.action_id.clone(),
        baseline: spec.baseline.clone(),
        rules,
    }))
}

fn build_hold_spin_rule_space(
    bounds: HoldSpinRuleBounds,
    baseline: HoldSpinRuleBaseline,
) -> Option<Option<HoldSpinRuleSpace>> {
    let mut space = HoldSpinRuleSpace {
        baseline,
        ..HoldSpinRuleSpace::default()
    };
    if let Some(b) = bounds.initial_spins {
        if b.min == 0 || b.max > MAX_STEPS_V8 || !(b.min..=b.max).contains(&baseline.initial_spins)
        {
            return None;
        }
        if b.min < b.max {
            space.initial_spins = Some(FreeSpinsRuleAxis {
                min: b.min,
                max: b.max,
                baseline: baseline.initial_spins,
            });
        }
    }
    if let Some(b) = bounds.full_grid_bonus {
        let current = baseline.full_grid_bonus?.0;
        if b.min.0 == 0
            || b.increment.0 == 0
            || !(b.min.0..=b.max.0).contains(&current)
            || !current.is_multiple_of(b.increment.0)
        {
            return None;
        }
        let axis = AwardAxis {
            indices: vec![0],
            min: b.min.0,
            max: b.max.0,
            step: b.increment.0,
            baseline: current,
        };
        if axis.step_count() > 1 {
            space.full_grid_bonus = Some(axis);
        }
    }
    if let Some(b) = bounds.initial_multiplier {
        if b.min == 0 || !(b.min..=b.max).contains(&baseline.initial_multiplier) {
            return None;
        }
        if b.min < b.max {
            space.initial_multiplier = Some(FreeSpinsRuleAxis {
                min: b.min,
                max: b.max,
                baseline: baseline.initial_multiplier,
            });
        }
    }
    if let Some(b) = bounds.multiplier_increment {
        if b.max.checked_mul(baseline.mult_steps).is_none()
            || !(b.min..=b.max).contains(&baseline.multiplier_increment)
        {
            return None;
        }
        if b.min < b.max {
            space.multiplier_increment = Some(FreeSpinsRuleAxis {
                min: b.min,
                max: b.max,
                baseline: baseline.multiplier_increment,
            });
        }
    }
    Some((space.active_count() > 0).then_some(space))
}

type BuiltAwardSpace = (Vec<AwardAxis>, Vec<Option<usize>>, Vec<(usize, usize)>);

fn build_awards_space(
    awards_ref: &[Award],
    bounds_in: &[AwardBounds],
    ties_in: &[Vec<AwardKey>],
    order_in: &[[AwardKey; 2]],
) -> Option<BuiltAwardSpace> {
    let award_index = |symbol: &str, count: usize| {
        awards_ref
            .binary_search_by(|award| (award.symbol_id.as_str(), award.count).cmp(&(symbol, count)))
            .ok()
    };
    let mut award_bounds = BTreeMap::new();
    for award in bounds_in {
        let i = award_index(&award.symbol_id, award.count)?;
        let current = awards_ref[i].amount.0;
        if award.min.0 == 0
            || !(award.min..=award.max).contains(&Amount(current))
            || award.increment.0 == 0
            || !current.is_multiple_of(award.increment.0)
            || award_bounds.insert(i, award).is_some()
        {
            return None;
        }
    }
    let mut tied = BTreeSet::new();
    let mut axes_map = BTreeMap::new();
    for group in ties_in {
        if group.len() < 2 {
            return None;
        }
        let mut members = Vec::new();
        for key in group {
            let i = award_index(&key.symbol_id, key.count)?;
            if !tied.insert(i) {
                return None;
            }
            members.push(i);
        }
        members.sort_unstable();
        if let Some(axis) = build_award_axis(members.clone(), &award_bounds, awards_ref)? {
            axes_map.insert(members[0], axis);
        }
    }
    for i in award_bounds.keys().copied().filter(|i| !tied.contains(i)) {
        if let Some(axis) = build_award_axis(vec![i], &award_bounds, awards_ref)? {
            axes_map.insert(i, axis);
        }
    }
    let award_axes: Vec<AwardAxis> = axes_map.into_values().collect();
    let mut award_to_axis = vec![None; awards_ref.len()];
    for (axis_idx, axis) in award_axes.iter().enumerate() {
        for &award_idx in &axis.indices {
            award_to_axis[award_idx] = Some(axis_idx);
        }
    }
    let mut order = BTreeSet::new();
    for [low, high] in order_in {
        let pair = (
            award_index(&low.symbol_id, low.count)?,
            award_index(&high.symbol_id, high.count)?,
        );
        if pair.0 == pair.1 || !order.insert(pair) {
            return None;
        }
    }
    for (i, pair) in awards_ref.windows(2).enumerate() {
        if pair[0].symbol_id == pair[1].symbol_id && pair[0].amount <= pair[1].amount {
            order.insert((i, i + 1));
        }
    }
    Some((award_axes, award_to_axis, order.into_iter().collect()))
}

type BuiltCyclicStripSpace = (
    Vec<BTreeSet<usize>>,
    Vec<ArrangementGeneSpace>,
    Vec<ReelCountGroup>,
);

#[allow(clippy::too_many_arguments)]
fn build_cyclic_strip_spaces(
    symbols: &[String],
    strips_opt: Option<&[Vec<String>]>,
    num_reels: usize,
    reel_heights: &[usize],
    allow_cyclic: bool,
    stop_locks_in: &[StopLock],
    count_locks_in: &[CountLock],
    arrangements_in: &[StripArrangementBounds],
    counts_in: &[CountBounds],
) -> Option<BuiltCyclicStripSpace> {
    let mut locked_stops: Vec<BTreeSet<usize>> = vec![BTreeSet::new(); num_reels];
    for &StopLock { reel, stop } in stop_locks_in {
        if !allow_cyclic {
            return None;
        }
        let strips = strips_opt?;
        if stop >= strips.get(reel)?.len() || !locked_stops[reel].insert(stop) {
            return None;
        }
    }
    let mut locked_counts_map: BTreeMap<(usize, String), u32> = BTreeMap::new();
    for lock in count_locks_in {
        if !allow_cyclic {
            return None;
        }
        let strips = strips_opt?;
        let strip = strips.get(lock.reel)?;
        if symbols.binary_search(&lock.symbol_id).is_err()
            || strip.iter().filter(|id| **id == lock.symbol_id).count() != lock.count as usize
            || locked_counts_map
                .insert((lock.reel, lock.symbol_id.clone()), lock.count)
                .is_some()
        {
            return None;
        }
    }

    let mut arrangement_reels = BTreeSet::new();
    let mut strip_arrangements = Vec::new();
    for arr in arrangements_in {
        if !allow_cyclic || arr.reel >= num_reels || !arrangement_reels.insert(arr.reel) {
            return None;
        }
        let strips = strips_opt?;
        let strip = strips.get(arr.reel)?;
        let reel_height = *reel_heights.get(arr.reel)?;
        if !(1..=4096).contains(&arr.min_length)
            || !(arr.min_length..=4096).contains(&arr.max_length)
            || !(arr.min_length..=arr.max_length).contains(&strip.len())
            || arr.limits.len() > symbols.len()
            || !arr.limits.iter().all(|limit| {
                symbols.contains(&limit.symbol_id)
                    && limit.min_separation < 4096
                    && (1..=4096).contains(&limit.max_stack)
                    && limit.max_visible <= reel_height
            })
            || !respects_limits_with_rows(strip, &arr.limits, reel_height)
        {
            return None;
        }
        let reel_count_locks: Vec<(String, u32)> = locked_counts_map
            .iter()
            .filter(|((r, _), _)| *r == arr.reel)
            .map(|((_, sym), &cnt)| (sym.clone(), cnt))
            .collect();
        let fill_symbols = if arr.fill_symbols.is_empty() {
            symbols
                .iter()
                .filter(|sym| !reel_count_locks.iter().any(|(locked, _)| locked == *sym))
                .cloned()
                .collect()
        } else {
            if !arr.fill_symbols.iter().all(|sym| symbols.contains(sym)) {
                return None;
            }
            arr.fill_symbols.clone()
        };
        strip_arrangements.push(ArrangementGeneSpace {
            reel: arr.reel,
            min_length: arr.min_length,
            max_length: arr.max_length,
            limits: arr.limits.clone(),
            fill_symbols,
            locked_stops: locked_stops[arr.reel].clone(),
            count_locks: reel_count_locks,
        });
    }
    strip_arrangements.sort_unstable_by_key(|a| a.reel);

    let mut per_reel_counts: Vec<Vec<CountRule>> = vec![Vec::new(); num_reels];
    let mut count_keys = BTreeSet::new();
    for rule in counts_in {
        if !allow_cyclic || arrangement_reels.contains(&rule.reel) {
            return None;
        }
        let strips = strips_opt?;
        let strip = strips.get(rule.reel)?;
        if symbols.binary_search(&rule.symbol_id).is_err()
            || !count_keys.insert((rule.reel, &rule.symbol_id))
            || rule.max as usize > strip.len()
        {
            return None;
        }
        let baseline = strip.iter().filter(|id| **id == rule.symbol_id).count() as u32;
        let fixed = locked_stops[rule.reel]
            .iter()
            .filter(|&&stop| strip[stop] == rule.symbol_id)
            .count() as u32;
        let min = rule.min.max(fixed);
        let max = rule.max;
        if !(min..=max).contains(&baseline) {
            return None;
        }
        if min != max && !locked_counts_map.contains_key(&(rule.reel, rule.symbol_id.clone())) {
            per_reel_counts[rule.reel].push(CountRule {
                symbol: rule.symbol_id.clone(),
                min,
                max,
                baseline,
            });
        }
    }
    let mut reel_counts = Vec::new();
    for (reel, mut rules) in per_reel_counts.into_iter().enumerate() {
        rules.sort_unstable_by(|a, b| a.symbol.cmp(&b.symbol));
        let slots: u32 = rules.iter().map(|r| r.baseline).sum();
        let min_sum: u32 = rules.iter().map(|r| r.min).sum();
        let max_sum: u32 = rules.iter().map(|r| r.max).sum();
        for rule in &mut rules {
            let other_min = min_sum - rule.min;
            let other_max = max_sum - rule.max;
            rule.min = rule.min.max(slots.saturating_sub(other_max));
            rule.max = rule.max.min(slots.saturating_sub(other_min));
        }
        rules.retain(|r| r.min < r.max);
        if rules.len() >= 2 {
            let adjusted_slots: u32 = rules.iter().map(|r| r.baseline).sum();
            reel_counts.push(ReelCountGroup {
                reel,
                slots: adjusted_slots,
                rules,
            });
        }
    }
    Some((locked_stops, strip_arrangements, reel_counts))
}

fn build_free_spins_rule_space(
    bounds: FreeSpinsRuleBounds,
    baseline: FreeSpinsRuleBaseline,
) -> Option<Option<FreeSpinsRuleSpace>> {
    let mut space = FreeSpinsRuleSpace::default();
    if let Some(b) = bounds.initial_spins {
        if b.min == 0
            || b.max > baseline.max_spins
            || !(b.min..=b.max).contains(&baseline.initial_spins)
        {
            return None;
        }
        if b.min < b.max {
            space.initial_spins = Some(FreeSpinsRuleAxis {
                min: b.min,
                max: b.max,
                baseline: baseline.initial_spins,
            });
        }
    }
    if let Some(b) = bounds.retrigger_spins {
        if b.min == 0
            || b.max > baseline.max_spins
            || !(b.min..=b.max).contains(&baseline.retrigger_spins)
        {
            return None;
        }
        if b.min < b.max {
            space.retrigger_spins = Some(FreeSpinsRuleAxis {
                min: b.min,
                max: b.max,
                baseline: baseline.retrigger_spins,
            });
        }
    }
    if let Some(b) = bounds.initial_multiplier {
        if b.min == 0 || !(b.min..=b.max).contains(&baseline.initial_multiplier) {
            return None;
        }
        if b.min < b.max {
            space.initial_multiplier = Some(FreeSpinsRuleAxis {
                min: b.min,
                max: b.max,
                baseline: baseline.initial_multiplier,
            });
        }
    }
    if let Some(b) = bounds.multiplier_increment {
        if b.max.checked_mul(baseline.mult_steps).is_none()
            || !(b.min..=b.max).contains(&baseline.multiplier_increment)
        {
            return None;
        }
        if b.min < b.max {
            space.multiplier_increment = Some(FreeSpinsRuleAxis {
                min: b.min,
                max: b.max,
                baseline: baseline.multiplier_increment,
            });
        }
    }
    Some((space.active_count() > 0).then_some(space))
}

impl<'a> GeneSpace<'a> {
    pub fn new(source: &'a ResolvedSnapshot, settings: &GeneticSettings) -> Option<Self> {
        let mut support = GeneSupport::for_snapshot(source);
        if support.blocked_reason.is_some() {
            return None;
        }
        let patcher = CanonicalPatcher::parse(
            source,
            settings.feature_weights.is_some(),
            settings.mirror_feature_source,
            &settings.inherited_from_base,
        )?;
        // On Buy Bonus snapshots, `comp.base` never executes directly: exclude base-level
        // genes for any section where the bought feature overrides base, while still
        // allowing base genes for sections the bought feature explicitly inherits.
        if let Some(comp) = source.composed()
            && comp.is_buy_bonus()
        {
            let inh = *patcher.composed_mode_inheritance()?.first()?;
            if !inh.awards {
                support.awards = false;
            }
            if !inh.source {
                support.reel_counts = false;
                support.base_weights = false;
                support.strip_arrangement = false;
            }
            if !inh.win_rules {
                support.rule_awards = false;
            }
            if !inh.grid_effects {
                support.grid_refill_weights = false;
                support.grid_collect_weights = false;
            }
        }
        if (!support.awards
            && (!settings.awards.is_empty()
                || !settings.ties.is_empty()
                || !settings.award_order.is_empty()))
            || (!support.reel_counts
                && (!settings.counts.is_empty()
                    || !settings.stop_locks.is_empty()
                    || !settings.count_locks.is_empty()))
            || (!support.base_weights && settings.base_weights.is_some())
            || (!support.feature_weights && settings.feature_weights.is_some())
            || (!support.strip_arrangement && !settings.strip_arrangements.is_empty())
            || (!support.rule_awards
                && (!settings.rule_awards.is_empty()
                    || !settings.rule_award_ties.is_empty()
                    || !settings.rule_award_order.is_empty()))
            || (!support.grid_refill_weights && settings.grid_refill_weights.is_some())
            || (!support.grid_collect_weights && !settings.grid_collect_weights.is_empty())
            || (!support.free_spins_rules && settings.free_spins_rules.is_some())
            || (!support.wager_cost && settings.wager_cost.is_some())
        {
            return None;
        }
        if source.composed().is_none() && !settings.mode_genes.is_empty() {
            return None;
        }
        let reel_heights = source_reel_heights(source);
        let num_reels = reel_heights.len();
        let symbols = base_symbols(source);
        let awards_ref = base_awards(source);
        let strips_opt = base_strips(source);

        // 1. Awards
        let (award_axes, award_to_axis, award_order) = build_awards_space(
            awards_ref,
            &settings.awards,
            &settings.ties,
            &settings.award_order,
        )?;

        // 2-4. Base stop locks, count locks, strip arrangements, and reel counts
        let (locked_stops, strip_arrangements, reel_counts) = build_cyclic_strip_spaces(
            symbols,
            strips_opt,
            num_reels,
            &reel_heights,
            support.reel_counts,
            &settings.stop_locks,
            &settings.count_locks,
            &settings.strip_arrangements,
            &settings.counts,
        )?;

        // 5. Base & Feature independent weights
        let base_weights = match &settings.base_weights {
            Some(spec) => Some(build_weight_space(
                spec,
                symbols,
                base_independent_weights(source)?,
            )?),
            None => None,
        };
        let feature_weights = match &settings.feature_weights {
            Some(spec) => {
                let (feat_symbols, feat_expected) = feature_independent_source(source)?;
                Some(build_weight_space(spec, feat_symbols, feat_expected)?)
            }
            None => None,
        };

        // 6. Non-line Win Rules awards (Scatter, Count, Ways, Pattern, Cluster)
        let rule_award_entries =
            base_win_rules(source).map_or_else(Vec::new, WinRules::non_line_awards);
        let rule_award_index = |rule_id: &str, count: usize| {
            rule_award_entries
                .binary_search_by(|(id, c, _)| (id.as_str(), *c).cmp(&(rule_id, count)))
                .ok()
        };
        let mut rule_award_bounds = BTreeMap::new();
        for award in &settings.rule_awards {
            let i = rule_award_index(&award.rule_id, award.count)?;
            let current = rule_award_entries[i].2.0;
            if award.min.0 == 0
                || !(award.min..=award.max).contains(&Amount(current))
                || award.increment.0 == 0
                || !current.is_multiple_of(award.increment.0)
                || rule_award_bounds.insert(i, award).is_some()
            {
                return None;
            }
        }
        let mut rule_tied = BTreeSet::new();
        let mut rule_axes_map = BTreeMap::new();
        for group in &settings.rule_award_ties {
            if group.len() < 2 {
                return None;
            }
            let mut members = Vec::new();
            for key in group {
                let i = rule_award_index(&key.rule_id, key.count)?;
                if !rule_tied.insert(i) {
                    return None;
                }
                members.push(i);
            }
            members.sort_unstable();
            if let Some(axis) =
                build_rule_award_axis(members.clone(), &rule_award_bounds, &rule_award_entries)?
            {
                rule_axes_map.insert(members[0], axis);
            }
        }
        for i in rule_award_bounds
            .keys()
            .copied()
            .filter(|i| !rule_tied.contains(i))
        {
            if let Some(axis) =
                build_rule_award_axis(vec![i], &rule_award_bounds, &rule_award_entries)?
            {
                rule_axes_map.insert(i, axis);
            }
        }
        let rule_award_axes: Vec<AwardAxis> = rule_axes_map.into_values().collect();
        let mut rule_award_to_axis = vec![None; rule_award_entries.len()];
        for (axis_idx, axis) in rule_award_axes.iter().enumerate() {
            for &entry_idx in &axis.indices {
                rule_award_to_axis[entry_idx] = Some(axis_idx);
            }
        }
        let mut rule_order = BTreeSet::new();
        for [low, high] in &settings.rule_award_order {
            let pair = (
                rule_award_index(&low.rule_id, low.count)?,
                rule_award_index(&high.rule_id, high.count)?,
            );
            if pair.0 == pair.1
                || rule_award_entries[pair.0].2 > rule_award_entries[pair.1].2
                || !rule_order.insert(pair)
            {
                return None;
            }
        }
        for (i, pair) in rule_award_entries.windows(2).enumerate() {
            if pair[0].0 == pair[1].0 && pair[0].2 <= pair[1].2 {
                rule_order.insert((i, i + 1));
            }
        }

        // 7. Grid Effects refill and opt-in Collect coin weights
        let grid_refill_weights = match &settings.grid_refill_weights {
            Some(spec) => Some(build_grid_refill_weight_space(
                spec,
                base_grid_effects(source)?,
            )?),
            None => None,
        };
        let mut grid_collect_weights = Vec::new();
        let mut collect_action_ids = BTreeSet::new();
        for spec in &settings.grid_collect_weights {
            if !collect_action_ids.insert(spec.action_id.as_str()) {
                return None;
            }
            if let Some(space) =
                build_grid_collect_weight_space(spec, base_grid_effects(source)?, false)?
            {
                grid_collect_weights.push(space);
            }
        }
        grid_collect_weights.sort_unstable_by(|a, b| a.action_id.cmp(&b.action_id));

        // 8. Opt-in Free Spins rules
        let free_spins_rules = match settings.free_spins_rules {
            Some(bounds) => build_free_spins_rule_space(bounds, free_spins_rule_baseline(source)?)?,
            None => None,
        };

        // 9. Per-mode feature genes (Evaluator 8 only, keyed by modeId)
        let mut mode_spaces = Vec::new();
        if let Some(comp) = source.composed() {
            let mode_inheritance = patcher.composed_mode_inheritance()?;
            let first_free_id = first_free_spins_feature(comp).map(|(_, f, _)| f.mode_id.as_str());
            for (mode_id, mg) in &settings.mode_genes {
                let mode_index = comp
                    .feature_modes
                    .iter()
                    .position(|m| &m.mode_id == mode_id)?;
                let feature_index = comp.features.iter().position(|f| &f.mode_id == mode_id)?;
                let mode = &comp.feature_modes[mode_index];
                let feat = &comp.features[feature_index];
                let inh = mode_inheritance[mode_index];
                let mode_support = support.modes.get(mode_id).copied()?;

                let is_first_free = first_free_id == Some(mode_id.as_str());
                if is_first_free && settings.feature_weights.is_some() && mg.weights.is_some() {
                    return None;
                }
                if is_first_free
                    && settings.free_spins_rules.is_some()
                    && mg.free_spins_rules.is_some()
                {
                    return None;
                }

                // Respect explicit inheritedFromBase flags: never evolve inherited sections.
                let has_award_req =
                    !mg.awards.is_empty() || !mg.ties.is_empty() || !mg.award_order.is_empty();
                if has_award_req && (inh.awards || !mode_support.awards) {
                    return None;
                }
                let has_cyclic_req = !mg.counts.is_empty()
                    || !mg.stop_locks.is_empty()
                    || !mg.count_locks.is_empty()
                    || !mg.strip_arrangements.is_empty();
                if has_cyclic_req && (inh.source || !mode_support.reel_counts) {
                    return None;
                }
                if mg.weights.is_some() && (inh.source || !mode_support.weights) {
                    return None;
                }
                if mg.grid_refill_weights.is_some()
                    && (inh.grid_effects || !mode_support.grid_refill_weights)
                {
                    return None;
                }
                if !mg.grid_coin_weights.is_empty()
                    && (inh.grid_effects || !mode_support.grid_coin_weights)
                {
                    return None;
                }
                if mg.free_spins_rules.is_some() && !mode_support.free_spins_rules {
                    return None;
                }
                if mg.hold_spin_rules.is_some() && !mode_support.hold_spin_rules {
                    return None;
                }

                let (m_award_axes, m_award_to_axis, m_award_order) =
                    build_awards_space(&mode.awards, &mg.awards, &mg.ties, &mg.award_order)?;

                let mode_strips_opt = match &mode.source {
                    ModeSource::Cyclic(strips) => Some(strips.as_slice()),
                    ModeSource::Independent(_) => None,
                };
                let (m_locked_stops, m_strip_arrangements, m_reel_counts) =
                    build_cyclic_strip_spaces(
                        &mode.symbols,
                        mode_strips_opt,
                        num_reels,
                        &reel_heights,
                        !inh.source && mode_support.reel_counts,
                        &mg.stop_locks,
                        &mg.count_locks,
                        &mg.strip_arrangements,
                        &mg.counts,
                    )?;

                let m_weights = match &mg.weights {
                    Some(spec) => {
                        let ModeSource::Independent(expected) = &mode.source else {
                            return None;
                        };
                        Some(build_weight_space(spec, &mode.symbols, expected)?)
                    }
                    None => None,
                };

                let m_grid_refill = match &mg.grid_refill_weights {
                    Some(spec) => Some(build_grid_refill_weight_space(
                        spec,
                        mode.grid_effects.as_ref()?,
                    )?),
                    None => None,
                };

                let mut m_grid_coin_weights = Vec::new();
                let mut m_coin_ids = BTreeSet::new();
                for spec in &mg.grid_coin_weights {
                    if !m_coin_ids.insert(spec.action_id.as_str()) {
                        return None;
                    }
                    if let Some(space) =
                        build_grid_collect_weight_space(spec, mode.grid_effects.as_ref()?, true)?
                    {
                        m_grid_coin_weights.push(space);
                    }
                }
                m_grid_coin_weights.sort_unstable_by(|a, b| a.action_id.cmp(&b.action_id));

                let m_free_spins_rules = match mg.free_spins_rules {
                    Some(bounds) => build_free_spins_rule_space(
                        bounds,
                        free_spins_rule_baseline_for_feature(feat, mode)?,
                    )?,
                    None => None,
                };

                let m_hold_spin_rules = match mg.hold_spin_rules {
                    Some(bounds) => build_hold_spin_rule_space(
                        bounds,
                        hold_spin_rule_baseline_for_feature(comp, feat, mode)?,
                    )?,
                    None => None,
                };

                let m_space = ModeGeneSpace {
                    mode_id: mode_id.clone(),
                    mode_index,
                    feature_index,
                    award_axes: m_award_axes,
                    award_to_axis: m_award_to_axis,
                    award_order: m_award_order,
                    reel_counts: m_reel_counts,
                    locked_stops: m_locked_stops,
                    weights: m_weights,
                    strip_arrangements: m_strip_arrangements,
                    grid_refill_weights: m_grid_refill,
                    grid_coin_weights: m_grid_coin_weights,
                    free_spins_rules: m_free_spins_rules,
                    hold_spin_rules: m_hold_spin_rules,
                };
                if m_space.eligible_edits() > 0 {
                    mode_spaces.push(m_space);
                }
            }
        }

        // 10. Optional wager_cost gene (Evaluator 8 alternate wager modes)
        let wager_cost = match settings.wager_cost {
            Some(bounds) => {
                let current = source.wager_mode()?.cost().0;
                if bounds.min < BASE_WAGER
                    || bounds.max > MAX_WAGER_COST
                    || bounds.min > bounds.max
                    || bounds.increment.0 == 0
                    || !(bounds.min.0..=bounds.max.0).contains(&current)
                    || !current.is_multiple_of(bounds.increment.0)
                {
                    return None;
                }
                let axis = AwardAxis {
                    indices: vec![0],
                    min: bounds.min.0,
                    max: bounds.max.0,
                    step: bounds.increment.0,
                    baseline: current,
                };
                (axis.step_count() > 1).then_some(axis)
            }
            None => None,
        };

        let eligible_edits = award_axes.iter().map(|a| a.indices.len()).sum::<usize>()
            + reel_counts.iter().map(|g| g.rules.len()).sum::<usize>()
            + base_weights.as_ref().map_or(0, |w| w.rules.len())
            + feature_weights.as_ref().map_or(0, |w| w.rules.len())
            + strip_arrangements.len()
            + rule_award_axes
                .iter()
                .map(|a| a.indices.len())
                .sum::<usize>()
            + grid_refill_weights.as_ref().map_or(0, |w| w.rules.len())
            + grid_collect_weights
                .iter()
                .map(|g| g.rules.len())
                .sum::<usize>()
            + free_spins_rules
                .as_ref()
                .map_or(0, FreeSpinsRuleSpace::active_count)
            + usize::from(wager_cost.is_some())
            + mode_spaces
                .iter()
                .map(ModeGeneSpace::eligible_edits)
                .sum::<usize>();

        Some(Self {
            source,
            support,
            patcher,
            reel_heights,
            award_axes,
            award_to_axis,
            award_order,
            reel_counts,
            locked_stops,
            base_weights,
            feature_weights,
            strip_arrangements,
            rule_award_entries,
            rule_award_axes,
            rule_award_to_axis,
            rule_award_order: rule_order.into_iter().collect(),
            grid_refill_weights,
            grid_collect_weights,
            free_spins_rules,
            wager_cost,
            mode_spaces,
            eligible_edits,
        })
    }

    pub fn support(&self) -> GeneSupport {
        self.support.clone()
    }

    pub fn eligible_edits(&self) -> usize {
        self.eligible_edits
    }

    pub fn has_adjustable_genes(&self) -> bool {
        self.eligible_edits > 0
    }

    pub fn baseline_genome(&self) -> CompactGenome {
        let mut modes = BTreeMap::new();
        if let Some(comp) = self.source.composed() {
            for ms in &self.mode_spaces {
                let mode = &comp.feature_modes[ms.mode_index];
                let mode_strips = match &mode.source {
                    ModeSource::Cyclic(s) => Some(s.as_slice()),
                    ModeSource::Independent(_) => None,
                };
                modes.insert(
                    ms.mode_id.clone(),
                    ModeCompactGenome {
                        awards: ms.award_axes.iter().map(|a| Amount(a.baseline)).collect(),
                        reel_counts: ms
                            .reel_counts
                            .iter()
                            .map(|g| g.rules.iter().map(|r| r.baseline).collect())
                            .collect(),
                        weights: ms.weights.as_ref().map_or_else(Vec::new, |w| {
                            w.rules.iter().map(|r| r.baseline).collect()
                        }),
                        strip_arrangements: ms
                            .strip_arrangements
                            .iter()
                            .map(|a| StripPatch {
                                length: mode_strips.expect("cyclic feature strips")[a.reel].len(),
                                stops: Vec::new(),
                            })
                            .collect(),
                        grid_refill_weights: ms
                            .grid_refill_weights
                            .as_ref()
                            .map_or_else(Vec::new, |w| {
                                w.rules.iter().map(|r| r.baseline).collect()
                            }),
                        grid_coin_weights: ms
                            .grid_coin_weights
                            .iter()
                            .map(|g| g.rules.iter().map(|r| r.baseline).collect())
                            .collect(),
                        free_spins_rules: ms
                            .free_spins_rules
                            .as_ref()
                            .map(FreeSpinsRuleSpace::baseline),
                        hold_spin_rules: ms
                            .hold_spin_rules
                            .as_ref()
                            .map(HoldSpinRuleSpace::baseline_genome),
                    },
                );
            }
        }
        CompactGenome {
            awards: self.award_axes.iter().map(|a| Amount(a.baseline)).collect(),
            reel_counts: self
                .reel_counts
                .iter()
                .map(|g| g.rules.iter().map(|r| r.baseline).collect())
                .collect(),
            base_weights: self
                .base_weights
                .as_ref()
                .map_or_else(Vec::new, |w| w.rules.iter().map(|r| r.baseline).collect()),
            feature_weights: self
                .feature_weights
                .as_ref()
                .map_or_else(Vec::new, |w| w.rules.iter().map(|r| r.baseline).collect()),
            strip_arrangements: self
                .strip_arrangements
                .iter()
                .map(|a| StripPatch {
                    length: base_strips(self.source).expect("cyclic base strips")[a.reel].len(),
                    stops: Vec::new(),
                })
                .collect(),
            rule_awards: self
                .rule_award_axes
                .iter()
                .map(|a| Amount(a.baseline))
                .collect(),
            grid_refill_weights: self
                .grid_refill_weights
                .as_ref()
                .map_or_else(Vec::new, |w| w.rules.iter().map(|r| r.baseline).collect()),
            grid_collect_weights: self
                .grid_collect_weights
                .iter()
                .map(|g| g.rules.iter().map(|r| r.baseline).collect())
                .collect(),
            free_spins_rules: self
                .free_spins_rules
                .as_ref()
                .map(FreeSpinsRuleSpace::baseline),
            wager_cost: self.wager_cost.as_ref().map(|a| Amount(a.baseline)),
            modes,
        }
    }

    /// Deterministically repair a genome so it satisfies bounds, ties, award ordering,
    /// reel count sums, and positive weight sums whenever possible.
    pub fn repair(&self, genome: &mut CompactGenome, rng: &mut DeterministicRng) {
        // 1. Awards: snap to grid + bound-propagating monotone order projection.
        for (axis, amount) in self.award_axes.iter().zip(&mut genome.awards) {
            *amount = Amount(axis.snap(amount.0));
        }
        if !self.award_order.is_empty() && !self.award_axes.is_empty() {
            let mut values: Vec<u64> = base_awards(self.source)
                .iter()
                .map(|a| a.amount.0)
                .collect();
            for (axis, amount) in self.award_axes.iter().zip(&genome.awards) {
                for &idx in &axis.indices {
                    values[idx] = amount.0;
                }
            }
            repair_award_ladder(
                &mut values,
                &self.award_axes,
                &self.award_to_axis,
                &self.award_order,
            );
            for (axis, amount) in self.award_axes.iter().zip(&mut genome.awards) {
                *amount = Amount(values[axis.indices[0]]);
            }
        }

        // 2. Reel counts: clamp to [min, max] and rebalance sum to `slots`.
        for (group, counts) in self.reel_counts.iter().zip(&mut genome.reel_counts) {
            for (rule, count) in group.rules.iter().zip(counts.iter_mut()) {
                *count = (*count).clamp(rule.min, rule.max);
            }
            let mut sum: u32 = counts.iter().sum();
            let n = counts.len();
            let mut guard = 0usize;
            while sum != group.slots && guard < 1024 {
                guard += 1;
                let start = rng.gen_usize(n);
                let mut adjusted = false;
                for offset in 0..n {
                    let i = (start + offset) % n;
                    if sum > group.slots && counts[i] > group.rules[i].min {
                        let diff = (counts[i] - group.rules[i].min).min(sum - group.slots);
                        let step = if diff > 1 { 1 + rng.gen_u32(diff) } else { 1 };
                        counts[i] -= step;
                        sum -= step;
                        adjusted = true;
                        break;
                    } else if sum < group.slots && counts[i] < group.rules[i].max {
                        let diff = (group.rules[i].max - counts[i]).min(group.slots - sum);
                        let step = if diff > 1 { 1 + rng.gen_u32(diff) } else { 1 };
                        counts[i] += step;
                        sum += step;
                        adjusted = true;
                        break;
                    }
                }
                if !adjusted {
                    break;
                }
            }
        }

        // 3. Base & Feature weights: clamp and ensure >= 1 positive weight.
        if let Some(space) = &self.base_weights {
            repair_weights(space, &mut genome.base_weights, rng);
        }
        if let Some(space) = &self.feature_weights {
            repair_weights(space, &mut genome.feature_weights, rng);
        }

        // 4. Non-line rule awards: snap to grid + bound-propagating monotone order projection.
        for (axis, amount) in self.rule_award_axes.iter().zip(&mut genome.rule_awards) {
            *amount = Amount(axis.snap(amount.0));
        }
        if !self.rule_award_order.is_empty() && !self.rule_award_axes.is_empty() {
            let mut values: Vec<u64> = self.rule_award_entries.iter().map(|e| e.2.0).collect();
            for (axis, amount) in self.rule_award_axes.iter().zip(&genome.rule_awards) {
                for &idx in &axis.indices {
                    values[idx] = amount.0;
                }
            }
            repair_award_ladder(
                &mut values,
                &self.rule_award_axes,
                &self.rule_award_to_axis,
                &self.rule_award_order,
            );
            for (axis, amount) in self.rule_award_axes.iter().zip(&mut genome.rule_awards) {
                *amount = Amount(values[axis.indices[0]]);
            }
        }

        // 5. Grid Effects refill & Collect coin weights: clamp to [min, max] (all min >= 1).
        if let Some(space) = &self.grid_refill_weights {
            for (rule, val) in space.rules.iter().zip(&mut genome.grid_refill_weights) {
                *val = (*val).clamp(rule.min, rule.max);
            }
        }
        for (group, values) in self
            .grid_collect_weights
            .iter()
            .zip(&mut genome.grid_collect_weights)
        {
            for (rule, val) in group.rules.iter().zip(values.iter_mut()) {
                *val = (*val).clamp(rule.min, rule.max);
            }
        }

        // 6. Free Spins rule genes: clamp to [min, max] and avoid counter overflow.
        if let (Some(space), Some(rules)) = (&self.free_spins_rules, &mut genome.free_spins_rules) {
            repair_free_spins_rules(space, rules, free_spins_rule_baseline(self.source));
        }

        // 6b. Wager cost gene: snap to valid [min, max] step grid.
        if let (Some(axis), Some(cost)) = (&self.wager_cost, &mut genome.wager_cost) {
            *cost = Amount(axis.snap(cost.0));
        }

        // 7. Per-mode feature genes (Evaluator 8)
        if let Some(comp) = self.source.composed() {
            for ms in &self.mode_spaces {
                let Some(mg) = genome.modes.get_mut(&ms.mode_id) else {
                    continue;
                };
                let mode = &comp.feature_modes[ms.mode_index];
                let feat = &comp.features[ms.feature_index];
                for (axis, amount) in ms.award_axes.iter().zip(&mut mg.awards) {
                    *amount = Amount(axis.snap(amount.0));
                }
                if !ms.award_order.is_empty() && !ms.award_axes.is_empty() {
                    let mut values: Vec<u64> = mode.awards.iter().map(|a| a.amount.0).collect();
                    for (axis, amount) in ms.award_axes.iter().zip(&mg.awards) {
                        for &idx in &axis.indices {
                            values[idx] = amount.0;
                        }
                    }
                    repair_award_ladder(
                        &mut values,
                        &ms.award_axes,
                        &ms.award_to_axis,
                        &ms.award_order,
                    );
                    for (axis, amount) in ms.award_axes.iter().zip(&mut mg.awards) {
                        *amount = Amount(values[axis.indices[0]]);
                    }
                }
                repair_reel_count_groups(&ms.reel_counts, &mut mg.reel_counts, rng);
                if let Some(space) = &ms.weights {
                    repair_weights(space, &mut mg.weights, rng);
                }
                if let Some(space) = &ms.grid_refill_weights {
                    for (rule, val) in space.rules.iter().zip(&mut mg.grid_refill_weights) {
                        *val = (*val).clamp(rule.min, rule.max);
                    }
                }
                for (group, values) in ms.grid_coin_weights.iter().zip(&mut mg.grid_coin_weights) {
                    for (rule, val) in group.rules.iter().zip(values.iter_mut()) {
                        *val = (*val).clamp(rule.min, rule.max);
                    }
                }
                if let (Some(space), Some(rules)) = (&ms.free_spins_rules, &mut mg.free_spins_rules)
                {
                    repair_free_spins_rules(
                        space,
                        rules,
                        free_spins_rule_baseline_for_feature(feat, mode),
                    );
                }
                if let (Some(space), Some(rules)) = (&ms.hold_spin_rules, &mut mg.hold_spin_rules) {
                    repair_hold_spin_rules(space, rules);
                }
            }
        }
    }

    pub fn random_genome(&self, rng: &mut DeterministicRng) -> CompactGenome {
        let mut modes = BTreeMap::new();
        if let Some(comp) = self.source.composed() {
            for ms in &self.mode_spaces {
                let mode = &comp.feature_modes[ms.mode_index];
                let mode_strips = match &mode.source {
                    ModeSource::Cyclic(s) => Some(s.as_slice()),
                    ModeSource::Independent(_) => None,
                };
                modes.insert(
                    ms.mode_id.clone(),
                    ModeCompactGenome {
                        awards: ms
                            .award_axes
                            .iter()
                            .map(|axis| {
                                let pick = rng.gen_u64(axis.step_count());
                                Amount(axis.value_at_step(pick))
                            })
                            .collect(),
                        reel_counts: ms
                            .reel_counts
                            .iter()
                            .map(|group| {
                                group
                                    .rules
                                    .iter()
                                    .map(|r| r.min + rng.gen_u32(r.max - r.min + 1))
                                    .collect()
                            })
                            .collect(),
                        weights: ms.weights.as_ref().map_or_else(Vec::new, |space| {
                            space
                                .rules
                                .iter()
                                .map(|r| r.min + rng.gen_u32(r.max - r.min + 1))
                                .collect()
                        }),
                        strip_arrangements: ms
                            .strip_arrangements
                            .iter()
                            .map(|arr| {
                                let original =
                                    &mode_strips.expect("cyclic feature strips")[arr.reel];
                                let mut strip = original.clone();
                                let swaps = 1 + rng.gen_usize(3);
                                for _ in 0..swaps {
                                    let _ = try_mutate_arrangement(
                                        &mut strip,
                                        arr,
                                        &self.reel_heights,
                                        rng,
                                    );
                                }
                                strip_to_patch(original, &strip)
                            })
                            .collect(),
                        grid_refill_weights: ms.grid_refill_weights.as_ref().map_or_else(
                            Vec::new,
                            |space| {
                                space
                                    .rules
                                    .iter()
                                    .map(|r| r.min + rng.gen_u32(r.max - r.min + 1))
                                    .collect()
                            },
                        ),
                        grid_coin_weights: ms
                            .grid_coin_weights
                            .iter()
                            .map(|group| {
                                group
                                    .rules
                                    .iter()
                                    .map(|r| r.min + rng.gen_u32(r.max - r.min + 1))
                                    .collect()
                            })
                            .collect(),
                        free_spins_rules: ms.free_spins_rules.map(|space| FreeSpinsRuleGenome {
                            initial_spins: space
                                .initial_spins
                                .map(|a| a.min + rng.gen_u32(a.max - a.min + 1)),
                            retrigger_spins: space
                                .retrigger_spins
                                .map(|a| a.min + rng.gen_u32(a.max - a.min + 1)),
                            initial_multiplier: space
                                .initial_multiplier
                                .map(|a| a.min + rng.gen_u32(a.max - a.min + 1)),
                            multiplier_increment: space
                                .multiplier_increment
                                .map(|a| a.min + rng.gen_u32(a.max - a.min + 1)),
                        }),
                        hold_spin_rules: ms.hold_spin_rules.as_ref().map(|space| {
                            HoldSpinRuleGenome {
                                initial_spins: space
                                    .initial_spins
                                    .map(|a| a.min + rng.gen_u32(a.max - a.min + 1)),
                                full_grid_bonus: space.full_grid_bonus.as_ref().map(|axis| {
                                    let pick = rng.gen_u64(axis.step_count());
                                    Amount(axis.value_at_step(pick))
                                }),
                                initial_multiplier: space
                                    .initial_multiplier
                                    .map(|a| a.min + rng.gen_u32(a.max - a.min + 1)),
                                multiplier_increment: space
                                    .multiplier_increment
                                    .map(|a| a.min + rng.gen_u32(a.max - a.min + 1)),
                            }
                        }),
                    },
                );
            }
        }
        let mut genome = CompactGenome {
            awards: self
                .award_axes
                .iter()
                .map(|axis| {
                    let steps = axis.step_count();
                    let pick = rng.gen_u64(steps);
                    Amount(axis.value_at_step(pick))
                })
                .collect(),
            reel_counts: self
                .reel_counts
                .iter()
                .map(|group| {
                    group
                        .rules
                        .iter()
                        .map(|r| r.min + rng.gen_u32(r.max - r.min + 1))
                        .collect()
                })
                .collect(),
            base_weights: self.base_weights.as_ref().map_or_else(Vec::new, |space| {
                space
                    .rules
                    .iter()
                    .map(|r| r.min + rng.gen_u32(r.max - r.min + 1))
                    .collect()
            }),
            feature_weights: self
                .feature_weights
                .as_ref()
                .map_or_else(Vec::new, |space| {
                    space
                        .rules
                        .iter()
                        .map(|r| r.min + rng.gen_u32(r.max - r.min + 1))
                        .collect()
                }),
            strip_arrangements: self
                .strip_arrangements
                .iter()
                .map(|arr| {
                    let original = &base_strips(self.source).expect("cyclic base strips")[arr.reel];
                    let mut strip = original.clone();
                    let swaps = 1 + rng.gen_usize(3);
                    for _ in 0..swaps {
                        let _ = try_mutate_arrangement(&mut strip, arr, &self.reel_heights, rng);
                    }
                    strip_to_patch(original, &strip)
                })
                .collect(),
            rule_awards: self
                .rule_award_axes
                .iter()
                .map(|axis| {
                    let steps = axis.step_count();
                    let pick = rng.gen_u64(steps);
                    Amount(axis.value_at_step(pick))
                })
                .collect(),
            grid_refill_weights: self
                .grid_refill_weights
                .as_ref()
                .map_or_else(Vec::new, |space| {
                    space
                        .rules
                        .iter()
                        .map(|r| r.min + rng.gen_u32(r.max - r.min + 1))
                        .collect()
                }),
            grid_collect_weights: self
                .grid_collect_weights
                .iter()
                .map(|group| {
                    group
                        .rules
                        .iter()
                        .map(|r| r.min + rng.gen_u32(r.max - r.min + 1))
                        .collect()
                })
                .collect(),
            free_spins_rules: self.free_spins_rules.map(|space| FreeSpinsRuleGenome {
                initial_spins: space
                    .initial_spins
                    .map(|a| a.min + rng.gen_u32(a.max - a.min + 1)),
                retrigger_spins: space
                    .retrigger_spins
                    .map(|a| a.min + rng.gen_u32(a.max - a.min + 1)),
                initial_multiplier: space
                    .initial_multiplier
                    .map(|a| a.min + rng.gen_u32(a.max - a.min + 1)),
                multiplier_increment: space
                    .multiplier_increment
                    .map(|a| a.min + rng.gen_u32(a.max - a.min + 1)),
            }),
            wager_cost: self.wager_cost.as_ref().map(|axis| {
                let pick = rng.gen_u64(axis.step_count());
                Amount(axis.value_at_step(pick))
            }),
            modes,
        };
        self.repair(&mut genome, rng);
        genome
    }

    pub fn crossover(
        &self,
        a: &CompactGenome,
        b: &CompactGenome,
        rng: &mut DeterministicRng,
    ) -> CompactGenome {
        let awards = self
            .award_axes
            .iter()
            .enumerate()
            .map(|(i, axis)| {
                let va = a.awards[i].0;
                let vb = b.awards[i].0;
                let choice = rng.gen_u32(4);
                let raw = match choice {
                    0 => va,
                    1 => vb,
                    2 => va.midpoint(vb),
                    _ => {
                        let lo = va.min(vb);
                        let hi = va.max(vb);
                        lo + rng.gen_u64(hi - lo + 1)
                    }
                };
                Amount(axis.snap(raw))
            })
            .collect();

        let reel_counts = self
            .reel_counts
            .iter()
            .enumerate()
            .map(|(i, _)| {
                let ca = &a.reel_counts[i];
                let cb = &b.reel_counts[i];
                match rng.gen_u32(3) {
                    0 => ca.clone(),
                    1 => cb.clone(),
                    _ => ca.iter().zip(cb).map(|(&x, &y)| x.midpoint(y)).collect(),
                }
            })
            .collect();

        let base_weights = crossover_u32_vec(&a.base_weights, &b.base_weights, rng);
        let feature_weights = crossover_u32_vec(&a.feature_weights, &b.feature_weights, rng);

        let strip_arrangements = self
            .strip_arrangements
            .iter()
            .enumerate()
            .map(|(i, _)| {
                if rng.gen_bool(500_000) {
                    a.strip_arrangements[i].clone()
                } else {
                    b.strip_arrangements[i].clone()
                }
            })
            .collect();

        let rule_awards = self
            .rule_award_axes
            .iter()
            .enumerate()
            .map(|(i, axis)| {
                let va = a.rule_awards[i].0;
                let vb = b.rule_awards[i].0;
                let choice = rng.gen_u32(4);
                let raw = match choice {
                    0 => va,
                    1 => vb,
                    2 => va.midpoint(vb),
                    _ => {
                        let lo = va.min(vb);
                        let hi = va.max(vb);
                        lo + rng.gen_u64(hi - lo + 1)
                    }
                };
                Amount(axis.snap(raw))
            })
            .collect();

        let grid_refill_weights =
            crossover_u32_vec(&a.grid_refill_weights, &b.grid_refill_weights, rng);
        let grid_collect_weights = self
            .grid_collect_weights
            .iter()
            .enumerate()
            .map(|(i, _)| {
                crossover_u32_vec(&a.grid_collect_weights[i], &b.grid_collect_weights[i], rng)
            })
            .collect();

        let free_spins_rules = match (a.free_spins_rules, b.free_spins_rules) {
            (Some(fa), Some(fb)) => Some(FreeSpinsRuleGenome {
                initial_spins: crossover_opt_u32(fa.initial_spins, fb.initial_spins, rng),
                retrigger_spins: crossover_opt_u32(fa.retrigger_spins, fb.retrigger_spins, rng),
                initial_multiplier: crossover_opt_u32(
                    fa.initial_multiplier,
                    fb.initial_multiplier,
                    rng,
                ),
                multiplier_increment: crossover_opt_u32(
                    fa.multiplier_increment,
                    fb.multiplier_increment,
                    rng,
                ),
            }),
            _ => None,
        };

        let mut modes = BTreeMap::new();
        for ms in &self.mode_spaces {
            let (Some(ma), Some(mb)) = (a.modes.get(&ms.mode_id), b.modes.get(&ms.mode_id)) else {
                continue;
            };
            let m_awards = ms
                .award_axes
                .iter()
                .enumerate()
                .map(|(i, axis)| {
                    let va = ma.awards[i].0;
                    let vb = mb.awards[i].0;
                    let raw = match rng.gen_u32(4) {
                        0 => va,
                        1 => vb,
                        2 => va.midpoint(vb),
                        _ => {
                            let lo = va.min(vb);
                            let hi = va.max(vb);
                            lo + rng.gen_u64(hi - lo + 1)
                        }
                    };
                    Amount(axis.snap(raw))
                })
                .collect();
            let m_reel_counts = ms
                .reel_counts
                .iter()
                .enumerate()
                .map(|(i, _)| {
                    let ca = &ma.reel_counts[i];
                    let cb = &mb.reel_counts[i];
                    match rng.gen_u32(3) {
                        0 => ca.clone(),
                        1 => cb.clone(),
                        _ => ca.iter().zip(cb).map(|(&x, &y)| x.midpoint(y)).collect(),
                    }
                })
                .collect();
            let m_weights = crossover_u32_vec(&ma.weights, &mb.weights, rng);
            let m_strip_arrangements = ms
                .strip_arrangements
                .iter()
                .enumerate()
                .map(|(i, _)| {
                    if rng.gen_bool(500_000) {
                        ma.strip_arrangements[i].clone()
                    } else {
                        mb.strip_arrangements[i].clone()
                    }
                })
                .collect();
            let m_grid_refill =
                crossover_u32_vec(&ma.grid_refill_weights, &mb.grid_refill_weights, rng);
            let m_grid_coin = ms
                .grid_coin_weights
                .iter()
                .enumerate()
                .map(|(i, _)| {
                    crossover_u32_vec(&ma.grid_coin_weights[i], &mb.grid_coin_weights[i], rng)
                })
                .collect();
            let m_fs = match (ma.free_spins_rules, mb.free_spins_rules) {
                (Some(fa), Some(fb)) => Some(FreeSpinsRuleGenome {
                    initial_spins: crossover_opt_u32(fa.initial_spins, fb.initial_spins, rng),
                    retrigger_spins: crossover_opt_u32(fa.retrigger_spins, fb.retrigger_spins, rng),
                    initial_multiplier: crossover_opt_u32(
                        fa.initial_multiplier,
                        fb.initial_multiplier,
                        rng,
                    ),
                    multiplier_increment: crossover_opt_u32(
                        fa.multiplier_increment,
                        fb.multiplier_increment,
                        rng,
                    ),
                }),
                _ => None,
            };
            let m_hs = match (ma.hold_spin_rules, mb.hold_spin_rules) {
                (Some(ha), Some(hb)) => Some(HoldSpinRuleGenome {
                    initial_spins: crossover_opt_u32(ha.initial_spins, hb.initial_spins, rng),
                    full_grid_bonus: match (
                        ms.hold_spin_rules
                            .as_ref()
                            .and_then(|s| s.full_grid_bonus.as_ref()),
                        ha.full_grid_bonus,
                        hb.full_grid_bonus,
                    ) {
                        (Some(axis), Some(va), Some(vb)) => {
                            let raw = match rng.gen_u32(4) {
                                0 => va.0,
                                1 => vb.0,
                                2 => va.0.midpoint(vb.0),
                                _ => {
                                    let lo = va.0.min(vb.0);
                                    let hi = va.0.max(vb.0);
                                    lo + rng.gen_u64(hi - lo + 1)
                                }
                            };
                            Some(Amount(axis.snap(raw)))
                        }
                        _ => None,
                    },
                    initial_multiplier: crossover_opt_u32(
                        ha.initial_multiplier,
                        hb.initial_multiplier,
                        rng,
                    ),
                    multiplier_increment: crossover_opt_u32(
                        ha.multiplier_increment,
                        hb.multiplier_increment,
                        rng,
                    ),
                }),
                _ => None,
            };
            modes.insert(
                ms.mode_id.clone(),
                ModeCompactGenome {
                    awards: m_awards,
                    reel_counts: m_reel_counts,
                    weights: m_weights,
                    strip_arrangements: m_strip_arrangements,
                    grid_refill_weights: m_grid_refill,
                    grid_coin_weights: m_grid_coin,
                    free_spins_rules: m_fs,
                    hold_spin_rules: m_hs,
                },
            );
        }

        let wager_cost = match (&self.wager_cost, a.wager_cost, b.wager_cost) {
            (Some(axis), Some(va), Some(vb)) => {
                let raw = match rng.gen_u32(4) {
                    0 => va.0,
                    1 => vb.0,
                    2 => va.0.midpoint(vb.0),
                    _ => {
                        let lo = va.0.min(vb.0);
                        let hi = va.0.max(vb.0);
                        lo + rng.gen_u64(hi - lo + 1)
                    }
                };
                Some(Amount(axis.snap(raw)))
            }
            _ => None,
        };

        let mut child = CompactGenome {
            awards,
            reel_counts,
            base_weights,
            feature_weights,
            strip_arrangements,
            rule_awards,
            grid_refill_weights,
            grid_collect_weights,
            free_spins_rules,
            wager_cost,
            modes,
        };
        self.repair(&mut child, rng);
        child
    }

    /// Mutate a genome using annealed `strength` in `(0.0, 1.0]` and per-gene probability `rate_ppm`.
    /// Automatically scales per-gene probability by genome dimension (`1/L` rule) so high-dimensional
    /// multi-gene genomes mutate ~1–4 genes per offspring instead of scrambling every gene at once.
    pub fn mutate(
        &self,
        parent: &CompactGenome,
        rng: &mut DeterministicRng,
        strength: f64,
        rate_ppm: u32,
        force_change: bool,
    ) -> CompactGenome {
        let mut child = parent.clone();
        let mut mutated = false;

        let total_loci = self.award_axes.len()
            + self.reel_counts.len()
            + self.base_weights.as_ref().map_or(0, |w| w.rules.len())
            + self.feature_weights.as_ref().map_or(0, |w| w.rules.len())
            + self.strip_arrangements.len()
            + self.rule_award_axes.len()
            + self
                .grid_refill_weights
                .as_ref()
                .map_or(0, |w| w.rules.len())
            + self
                .grid_collect_weights
                .iter()
                .map(|g| g.rules.len())
                .sum::<usize>()
            + self
                .free_spins_rules
                .as_ref()
                .map_or(0, FreeSpinsRuleSpace::active_count)
            + usize::from(self.wager_cost.is_some())
            + self
                .mode_spaces
                .iter()
                .map(ModeGeneSpace::locus_count)
                .sum::<usize>();
        let expected_genes = (1.5 + 2.5 * strength).max(1.0);
        let scaled_ppm = if total_loci > 0 {
            ((expected_genes / (total_loci as f64)) * f64::from(PPM)).round() as u32
        } else {
            rate_ppm
        };
        let eff_ppm = rate_ppm.min(scaled_ppm).max(20_000);

        // 1. Awards
        for (i, axis) in self.award_axes.iter().enumerate() {
            if rng.gen_bool(eff_ppm) {
                child.awards[i] = Amount(mutate_award(axis, child.awards[i].0, strength, rng));
                mutated = true;
            }
        }

        // 2. Reel counts: transfer delta between two symbols on the same reel (sum-preserving!).
        for (i, group) in self.reel_counts.iter().enumerate() {
            if rng.gen_bool(eff_ppm)
                && mutate_reel_counts(group, &mut child.reel_counts[i], strength, rng)
            {
                mutated = true;
            }
        }

        // 3. Base weights
        if let Some(space) = &self.base_weights {
            for (i, rule) in space.rules.iter().enumerate() {
                if rng.gen_bool(eff_ppm) {
                    child.base_weights[i] =
                        mutate_u32_bound(rule.min, rule.max, child.base_weights[i], strength, rng);
                    mutated = true;
                }
            }
        }

        // 4. Feature weights
        if let Some(space) = &self.feature_weights {
            for (i, rule) in space.rules.iter().enumerate() {
                if rng.gen_bool(eff_ppm) {
                    child.feature_weights[i] = mutate_u32_bound(
                        rule.min,
                        rule.max,
                        child.feature_weights[i],
                        strength,
                        rng,
                    );
                    mutated = true;
                }
            }
        }

        // 5. Strip arrangements
        for (i, arr) in self.strip_arrangements.iter().enumerate() {
            if rng.gen_bool(eff_ppm) {
                let original = &base_strips(self.source).expect("cyclic base strips")[arr.reel];
                if let Ok(mut strip) = apply_strip_patch(original, &child.strip_arrangements[i])
                    && try_mutate_arrangement(&mut strip, arr, &self.reel_heights, rng)
                {
                    child.strip_arrangements[i] = strip_to_patch(original, &strip);
                    mutated = true;
                }
            }
        }

        // 6. Non-line rule awards
        for (i, axis) in self.rule_award_axes.iter().enumerate() {
            if rng.gen_bool(eff_ppm) {
                child.rule_awards[i] =
                    Amount(mutate_award(axis, child.rule_awards[i].0, strength, rng));
                mutated = true;
            }
        }

        // 7. Grid Effects refill weights
        if let Some(space) = &self.grid_refill_weights {
            for (i, rule) in space.rules.iter().enumerate() {
                if rng.gen_bool(eff_ppm) {
                    child.grid_refill_weights[i] = mutate_u32_bound(
                        rule.min,
                        rule.max,
                        child.grid_refill_weights[i],
                        strength,
                        rng,
                    );
                    mutated = true;
                }
            }
        }

        // 8. Grid Effects Collect coin weights
        for (g_idx, group) in self.grid_collect_weights.iter().enumerate() {
            for (i, rule) in group.rules.iter().enumerate() {
                if rng.gen_bool(eff_ppm) {
                    child.grid_collect_weights[g_idx][i] = mutate_u32_bound(
                        rule.min,
                        rule.max,
                        child.grid_collect_weights[g_idx][i],
                        strength,
                        rng,
                    );
                    mutated = true;
                }
            }
        }

        // 9. Free Spins rules
        if let (Some(space), Some(rules)) = (&self.free_spins_rules, &mut child.free_spins_rules) {
            if let (Some(a), Some(v)) = (space.initial_spins, &mut rules.initial_spins)
                && rng.gen_bool(eff_ppm)
            {
                *v = mutate_u32_bound(a.min, a.max, *v, strength, rng);
                mutated = true;
            }
            if let (Some(a), Some(v)) = (space.retrigger_spins, &mut rules.retrigger_spins)
                && rng.gen_bool(eff_ppm)
            {
                *v = mutate_u32_bound(a.min, a.max, *v, strength, rng);
                mutated = true;
            }
            if let (Some(a), Some(v)) = (space.initial_multiplier, &mut rules.initial_multiplier)
                && rng.gen_bool(eff_ppm)
            {
                *v = mutate_u32_bound(a.min, a.max, *v, strength, rng);
                mutated = true;
            }
            if let (Some(a), Some(v)) =
                (space.multiplier_increment, &mut rules.multiplier_increment)
                && rng.gen_bool(eff_ppm)
            {
                *v = mutate_u32_bound(a.min, a.max, *v, strength, rng);
                mutated = true;
            }
        }

        // 10. Per-mode feature genes (Evaluator 8)
        if let Some(comp) = self.source.composed() {
            for ms in &self.mode_spaces {
                let Some(mg) = child.modes.get_mut(&ms.mode_id) else {
                    continue;
                };
                let mode = &comp.feature_modes[ms.mode_index];
                let mode_strips = match &mode.source {
                    ModeSource::Cyclic(s) => Some(s.as_slice()),
                    ModeSource::Independent(_) => None,
                };
                for (i, axis) in ms.award_axes.iter().enumerate() {
                    if rng.gen_bool(eff_ppm) {
                        mg.awards[i] = Amount(mutate_award(axis, mg.awards[i].0, strength, rng));
                        mutated = true;
                    }
                }
                for (i, group) in ms.reel_counts.iter().enumerate() {
                    if rng.gen_bool(eff_ppm)
                        && mutate_reel_counts(group, &mut mg.reel_counts[i], strength, rng)
                    {
                        mutated = true;
                    }
                }
                if let Some(space) = &ms.weights {
                    for (i, rule) in space.rules.iter().enumerate() {
                        if rng.gen_bool(eff_ppm) {
                            mg.weights[i] =
                                mutate_u32_bound(rule.min, rule.max, mg.weights[i], strength, rng);
                            mutated = true;
                        }
                    }
                }
                for (i, arr) in ms.strip_arrangements.iter().enumerate() {
                    if rng.gen_bool(eff_ppm) {
                        let original = &mode_strips.expect("cyclic feature strips")[arr.reel];
                        if let Ok(mut strip) =
                            apply_strip_patch(original, &mg.strip_arrangements[i])
                            && try_mutate_arrangement(&mut strip, arr, &self.reel_heights, rng)
                        {
                            mg.strip_arrangements[i] = strip_to_patch(original, &strip);
                            mutated = true;
                        }
                    }
                }
                if let Some(space) = &ms.grid_refill_weights {
                    for (i, rule) in space.rules.iter().enumerate() {
                        if rng.gen_bool(eff_ppm) {
                            mg.grid_refill_weights[i] = mutate_u32_bound(
                                rule.min,
                                rule.max,
                                mg.grid_refill_weights[i],
                                strength,
                                rng,
                            );
                            mutated = true;
                        }
                    }
                }
                for (g_idx, group) in ms.grid_coin_weights.iter().enumerate() {
                    for (i, rule) in group.rules.iter().enumerate() {
                        if rng.gen_bool(eff_ppm) {
                            mg.grid_coin_weights[g_idx][i] = mutate_u32_bound(
                                rule.min,
                                rule.max,
                                mg.grid_coin_weights[g_idx][i],
                                strength,
                                rng,
                            );
                            mutated = true;
                        }
                    }
                }
                if let (Some(space), Some(rules)) = (&ms.free_spins_rules, &mut mg.free_spins_rules)
                {
                    if let (Some(a), Some(v)) = (space.initial_spins, &mut rules.initial_spins)
                        && rng.gen_bool(eff_ppm)
                    {
                        *v = mutate_u32_bound(a.min, a.max, *v, strength, rng);
                        mutated = true;
                    }
                    if let (Some(a), Some(v)) = (space.retrigger_spins, &mut rules.retrigger_spins)
                        && rng.gen_bool(eff_ppm)
                    {
                        *v = mutate_u32_bound(a.min, a.max, *v, strength, rng);
                        mutated = true;
                    }
                    if let (Some(a), Some(v)) =
                        (space.initial_multiplier, &mut rules.initial_multiplier)
                        && rng.gen_bool(eff_ppm)
                    {
                        *v = mutate_u32_bound(a.min, a.max, *v, strength, rng);
                        mutated = true;
                    }
                    if let (Some(a), Some(v)) =
                        (space.multiplier_increment, &mut rules.multiplier_increment)
                        && rng.gen_bool(eff_ppm)
                    {
                        *v = mutate_u32_bound(a.min, a.max, *v, strength, rng);
                        mutated = true;
                    }
                }
                if let (Some(space), Some(rules)) = (&ms.hold_spin_rules, &mut mg.hold_spin_rules) {
                    if let (Some(a), Some(v)) = (space.initial_spins, &mut rules.initial_spins)
                        && rng.gen_bool(eff_ppm)
                    {
                        *v = mutate_u32_bound(a.min, a.max, *v, strength, rng);
                        mutated = true;
                    }
                    if let (Some(axis), Some(v)) =
                        (&space.full_grid_bonus, &mut rules.full_grid_bonus)
                        && rng.gen_bool(eff_ppm)
                    {
                        *v = Amount(mutate_award(axis, v.0, strength, rng));
                        mutated = true;
                    }
                    if let (Some(a), Some(v)) =
                        (space.initial_multiplier, &mut rules.initial_multiplier)
                        && rng.gen_bool(eff_ppm)
                    {
                        *v = mutate_u32_bound(a.min, a.max, *v, strength, rng);
                        mutated = true;
                    }
                    if let (Some(a), Some(v)) =
                        (space.multiplier_increment, &mut rules.multiplier_increment)
                        && rng.gen_bool(eff_ppm)
                    {
                        *v = mutate_u32_bound(a.min, a.max, *v, strength, rng);
                        mutated = true;
                    }
                }
            }
        }

        // 11. Wager cost gene
        if let (Some(axis), Some(cost)) = (&self.wager_cost, &mut child.wager_cost)
            && rng.gen_bool(eff_ppm)
        {
            *cost = Amount(mutate_wager_cost(axis, cost.0, strength, rng));
            mutated = true;
        }

        // Guarantee at least one gene mutates when requested so we don't waste evals on clones.
        if force_change && !mutated && self.has_adjustable_genes() {
            self.mutate_one_random_gene(&mut child, strength, rng);
        }

        self.repair(&mut child, rng);
        child
    }

    fn mutate_one_random_gene(
        &self,
        genome: &mut CompactGenome,
        strength: f64,
        rng: &mut DeterministicRng,
    ) {
        let mut active_layers: Vec<u8> = Vec::with_capacity(11);
        if !self.award_axes.is_empty() {
            active_layers.push(0);
        }
        if !self.reel_counts.is_empty() {
            active_layers.push(1);
        }
        if self
            .base_weights
            .as_ref()
            .is_some_and(|w| !w.rules.is_empty())
        {
            active_layers.push(2);
        }
        if self
            .feature_weights
            .as_ref()
            .is_some_and(|w| !w.rules.is_empty())
        {
            active_layers.push(3);
        }
        if !self.strip_arrangements.is_empty() {
            active_layers.push(4);
        }
        if !self.rule_award_axes.is_empty() {
            active_layers.push(5);
        }
        if self
            .grid_refill_weights
            .as_ref()
            .is_some_and(|w| !w.rules.is_empty())
        {
            active_layers.push(6);
        }
        if !self.grid_collect_weights.is_empty() {
            active_layers.push(7);
        }
        if self.free_spins_rules.is_some() {
            active_layers.push(8);
        }
        if !self.mode_spaces.is_empty() {
            active_layers.push(9);
        }
        if self.wager_cost.is_some() {
            active_layers.push(10);
        }
        if active_layers.is_empty() {
            return;
        }
        let layer = active_layers[rng.gen_usize(active_layers.len())];
        match layer {
            0 => {
                let i = rng.gen_usize(self.award_axes.len());
                genome.awards[i] = Amount(mutate_award(
                    &self.award_axes[i],
                    genome.awards[i].0,
                    strength,
                    rng,
                ));
            }
            1 => {
                let i = rng.gen_usize(self.reel_counts.len());
                let _ = mutate_reel_counts(
                    &self.reel_counts[i],
                    &mut genome.reel_counts[i],
                    strength,
                    rng,
                );
            }
            2 => {
                if let Some(space) = &self.base_weights {
                    let i = rng.gen_usize(space.rules.len());
                    let rule = &space.rules[i];
                    genome.base_weights[i] =
                        mutate_u32_bound(rule.min, rule.max, genome.base_weights[i], strength, rng);
                }
            }
            3 => {
                if let Some(space) = &self.feature_weights {
                    let i = rng.gen_usize(space.rules.len());
                    let rule = &space.rules[i];
                    genome.feature_weights[i] = mutate_u32_bound(
                        rule.min,
                        rule.max,
                        genome.feature_weights[i],
                        strength,
                        rng,
                    );
                }
            }
            4 => {
                let i = rng.gen_usize(self.strip_arrangements.len());
                let arr = &self.strip_arrangements[i];
                let original = &base_strips(self.source).expect("cyclic base strips")[arr.reel];
                if let Ok(mut strip) = apply_strip_patch(original, &genome.strip_arrangements[i])
                    && try_mutate_arrangement(&mut strip, arr, &self.reel_heights, rng)
                {
                    genome.strip_arrangements[i] = strip_to_patch(original, &strip);
                }
            }
            5 => {
                let i = rng.gen_usize(self.rule_award_axes.len());
                genome.rule_awards[i] = Amount(mutate_award(
                    &self.rule_award_axes[i],
                    genome.rule_awards[i].0,
                    strength,
                    rng,
                ));
            }
            6 => {
                if let Some(space) = &self.grid_refill_weights {
                    let i = rng.gen_usize(space.rules.len());
                    let rule = &space.rules[i];
                    genome.grid_refill_weights[i] = mutate_u32_bound(
                        rule.min,
                        rule.max,
                        genome.grid_refill_weights[i],
                        strength,
                        rng,
                    );
                }
            }
            7 => {
                let g = rng.gen_usize(self.grid_collect_weights.len());
                let group = &self.grid_collect_weights[g];
                let i = rng.gen_usize(group.rules.len());
                let rule = &group.rules[i];
                genome.grid_collect_weights[g][i] = mutate_u32_bound(
                    rule.min,
                    rule.max,
                    genome.grid_collect_weights[g][i],
                    strength,
                    rng,
                );
            }
            8 => {
                if let (Some(space), Some(rules)) =
                    (&self.free_spins_rules, &mut genome.free_spins_rules)
                {
                    mutate_one_free_spins_field(space, rules, strength, rng);
                }
            }
            9 => {
                if let Some(comp) = self.source.composed()
                    && !self.mode_spaces.is_empty()
                {
                    let ms = &self.mode_spaces[rng.gen_usize(self.mode_spaces.len())];
                    if let Some(mg) = genome.modes.get_mut(&ms.mode_id) {
                        let mode = &comp.feature_modes[ms.mode_index];
                        mutate_one_mode_gene(ms, mg, mode, &self.reel_heights, strength, rng);
                    }
                }
            }
            _ => {
                if let (Some(axis), Some(cost)) = (&self.wager_cost, &mut genome.wager_cost) {
                    *cost = Amount(mutate_wager_cost(axis, cost.0, strength, rng));
                }
            }
        }
    }

    /// Deterministically reconstruct and validate a `ResolvedSnapshot` and its `GeneticEdits`
    /// directly from any `CompactGenome`, independent of search order or iteration index.
    pub fn snapshot_for(
        &self,
        genome: &CompactGenome,
    ) -> Result<(ResolvedSnapshot, GeneticEdits), Rejection> {
        if genome.awards.len() != self.award_axes.len()
            || genome.reel_counts.len() != self.reel_counts.len()
            || genome.base_weights.len() != self.base_weights.as_ref().map_or(0, |w| w.rules.len())
            || genome.feature_weights.len()
                != self.feature_weights.as_ref().map_or(0, |w| w.rules.len())
            || genome.strip_arrangements.len() != self.strip_arrangements.len()
            || genome.rule_awards.len() != self.rule_award_axes.len()
            || genome.grid_refill_weights.len()
                != self
                    .grid_refill_weights
                    .as_ref()
                    .map_or(0, |w| w.rules.len())
            || genome.grid_collect_weights.len() != self.grid_collect_weights.len()
            || genome.free_spins_rules.is_some() != self.free_spins_rules.is_some()
            || genome.wager_cost.is_some() != self.wager_cost.is_some()
            || genome.modes.len() != self.mode_spaces.len()
        {
            return Err(Rejection::InvalidSnapshot);
        }

        let symbols = base_symbols(self.source);
        let awards_ref = base_awards(self.source);
        let mut edits = GeneticEdits::default();

        // 1. Awards
        let mut awards: Vec<Amount> = awards_ref.iter().map(|a| a.amount).collect();
        let mut awards_changed = false;
        for (axis, &amount) in self.award_axes.iter().zip(&genome.awards) {
            if !(axis.min..=axis.max).contains(&amount.0) || !amount.0.is_multiple_of(axis.step) {
                return Err(Rejection::AwardOrder);
            }
            for &idx in &axis.indices {
                awards[idx] = amount;
                if amount != awards_ref[idx].amount {
                    awards_changed = true;
                }
            }
        }
        if self
            .award_order
            .iter()
            .any(|&(low, high)| awards[low] > awards[high])
        {
            return Err(Rejection::AwardOrder);
        }
        if awards_changed {
            for (&amount, award) in awards.iter().zip(awards_ref) {
                if amount != award.amount {
                    edits.awards.push(AwardEdit {
                        symbol_id: award.symbol_id.clone(),
                        count: award.count,
                        amount,
                    });
                }
            }
        }

        // 2. Strips (Reel counts + Strip arrangements)
        let mut strips: Vec<Vec<String>> =
            base_strips(self.source).map_or_else(Vec::new, <[Vec<String>]>::to_vec);
        let mut strips_changed = false;
        for (group, counts) in self.reel_counts.iter().zip(&genome.reel_counts) {
            if counts.len() != group.rules.len() {
                return Err(Rejection::ReelCountBounds);
            }
            let sum: u64 = counts.iter().map(|&c| u64::from(c)).sum();
            if sum != u64::from(group.slots) {
                return Err(Rejection::ReelCountBounds);
            }
            let mut delta = BTreeMap::new();
            for (rule, &count) in group.rules.iter().zip(counts) {
                if !(rule.min..=rule.max).contains(&count) {
                    return Err(Rejection::ReelCountBounds);
                }
                if count != rule.baseline {
                    strips_changed = true;
                    edits.counts.push(CountEdit {
                        reel: group.reel,
                        symbol_id: rule.symbol.clone(),
                        count,
                    });
                    delta.insert(
                        rule.symbol.as_str(),
                        i64::from(count) - i64::from(rule.baseline),
                    );
                }
            }
            if !delta.is_empty() {
                rebuild(
                    &mut strips[group.reel],
                    &self.locked_stops[group.reel],
                    &mut delta,
                );
            }
        }

        for (arr, patch) in self
            .strip_arrangements
            .iter()
            .zip(&genome.strip_arrangements)
        {
            let original = &base_strips(self.source).ok_or(Rejection::InvalidSnapshot)?[arr.reel];
            if !(arr.min_length..=arr.max_length).contains(&patch.length) {
                return Err(Rejection::ReelCountBounds);
            }
            let candidate = apply_strip_patch(original, patch)?;
            if !validate_arrangement(&candidate, original, arr, symbols, &self.reel_heights) {
                return Err(Rejection::ReelCountBounds);
            }
            if candidate != *original {
                strips_changed = true;
                edits.strip_arrangements.push(StripArrangementEdit {
                    reel: arr.reel,
                    patch: strip_to_patch(original, &candidate),
                });
                strips[arr.reel] = candidate;
            }
        }

        // 3. Base weights
        let base_weights_norm = if let Some(space) = &self.base_weights {
            let (norm, weight_edits) = materialize_weights(space, &genome.base_weights)?;
            edits.base_weights = weight_edits;
            Some(norm)
        } else {
            None
        };

        // 4. Feature weights
        let feature_weights_norm = if let Some(space) = &self.feature_weights {
            let (norm, weight_edits) = materialize_weights(space, &genome.feature_weights)?;
            edits.feature_weights = weight_edits;
            Some(norm)
        } else {
            None
        };

        // 5. Non-line Win Rules awards
        let patched_win_rules = if !self.rule_award_axes.is_empty() {
            let mut values: Vec<Amount> = self.rule_award_entries.iter().map(|e| e.2).collect();
            let mut changed = false;
            for (axis, &amount) in self.rule_award_axes.iter().zip(&genome.rule_awards) {
                if !(axis.min..=axis.max).contains(&amount.0) || !amount.0.is_multiple_of(axis.step)
                {
                    return Err(Rejection::AwardOrder);
                }
                for &idx in &axis.indices {
                    values[idx] = amount;
                    if amount != self.rule_award_entries[idx].2 {
                        changed = true;
                    }
                }
            }
            if self
                .rule_award_order
                .iter()
                .any(|&(low, high)| values[low] > values[high])
            {
                return Err(Rejection::AwardOrder);
            }
            if changed {
                let mut updates = BTreeMap::new();
                for (&amount, (rule_id, count, baseline)) in
                    values.iter().zip(&self.rule_award_entries)
                {
                    if amount != *baseline {
                        edits.rule_awards.push(RuleAwardEdit {
                            rule_id: rule_id.clone(),
                            count: *count,
                            amount,
                        });
                        updates.insert((rule_id.clone(), *count), amount);
                    }
                }
                if let Some(comp) = self.source.composed() {
                    let next_awards: Vec<Award> = awards_ref
                        .iter()
                        .zip(&awards)
                        .map(|(a, &amount)| Award {
                            symbol_id: a.symbol_id.clone(),
                            count: a.count,
                            amount,
                        })
                        .collect();
                    Some(
                        comp.base
                            .win_rules
                            .with_patched_awards_v8(
                                &comp.base.symbols,
                                &comp.base.lines,
                                &next_awards,
                                comp.dimensions,
                                comp.layout.as_ref(),
                                &updates,
                            )
                            .map_err(|_| Rejection::InvalidSnapshot)?,
                    )
                } else {
                    let rules = self.source.win_rules().ok_or(Rejection::InvalidSnapshot)?;
                    Some(
                        rules
                            .with_patched_awards(&self.source.snapshot().definition, &updates)
                            .map_err(|_| Rejection::InvalidSnapshot)?,
                    )
                }
            } else {
                None
            }
        } else {
            None
        };

        // 6. Grid Effects refill & Collect coin weights
        let patched_grid_effects =
            if self.grid_refill_weights.is_some() || !self.grid_collect_weights.is_empty() {
                let mut refill_raw = None;
                if let Some(space) = &self.grid_refill_weights {
                    let mut raw = space.baseline.clone();
                    let mut changed = false;
                    for (rule, &value) in space.rules.iter().zip(&genome.grid_refill_weights) {
                        if !(rule.min..=rule.max).contains(&value) {
                            return Err(Rejection::InvalidSnapshot);
                        }
                        raw[rule.baseline_index].1 = value;
                        if value != rule.baseline {
                            changed = true;
                            edits.grid_refill_weights.push(WeightEdit {
                                symbol_id: rule.symbol.clone(),
                                weight: value,
                            });
                        }
                    }
                    if changed {
                        refill_raw = Some(raw);
                    }
                }
                let mut collect_updates = Vec::new();
                for (group, values) in self
                    .grid_collect_weights
                    .iter()
                    .zip(&genome.grid_collect_weights)
                {
                    if values.len() != group.rules.len() {
                        return Err(Rejection::InvalidSnapshot);
                    }
                    let mut raw = group.baseline.clone();
                    let mut changed = false;
                    for (rule, &value) in group.rules.iter().zip(values) {
                        if !(rule.min..=rule.max).contains(&value) {
                            return Err(Rejection::InvalidSnapshot);
                        }
                        raw[rule.baseline_index].1 = value;
                        if value != rule.baseline {
                            changed = true;
                            edits.grid_collect_weights.push(GridCoinWeightEdit {
                                action_id: group.action_id.clone(),
                                amount: rule.amount,
                                weight: value,
                            });
                        }
                    }
                    if changed {
                        collect_updates.push((group.action_id.clone(), raw));
                    }
                }
                if refill_raw.is_some() || !collect_updates.is_empty() {
                    if let Some(comp) = self.source.composed() {
                        let config = comp
                            .base
                            .grid_effects
                            .as_ref()
                            .ok_or(Rejection::InvalidSnapshot)?;
                        Some(
                            config
                                .with_patched_weights_v8(
                                    &comp.base.symbols,
                                    comp.dimensions,
                                    comp.layout.as_ref(),
                                    refill_raw,
                                    &collect_updates,
                                )
                                .map_err(|_| Rejection::InvalidSnapshot)?,
                        )
                    } else {
                        let config = self
                            .source
                            .grid_effects()
                            .ok_or(Rejection::InvalidSnapshot)?;
                        let active_rules = patched_win_rules
                            .as_ref()
                            .or_else(|| self.source.win_rules())
                            .ok_or(Rejection::InvalidSnapshot)?;
                        Some(
                            config
                                .with_patched_weights(
                                    &self.source.snapshot().definition,
                                    active_rules,
                                    refill_raw,
                                    &collect_updates,
                                )
                                .map_err(|_| Rejection::InvalidSnapshot)?,
                        )
                    }
                } else {
                    None
                }
            } else {
                None
            };

        // 7. Free Spins rule genes
        let (patched_free_spins, patched_composed_free_spins) = if let (Some(space), Some(values)) =
            (&self.free_spins_rules, &genome.free_spins_rules)
        {
            if values.initial_spins.is_some() != space.initial_spins.is_some()
                || values.retrigger_spins.is_some() != space.retrigger_spins.is_some()
                || values.initial_multiplier.is_some() != space.initial_multiplier.is_some()
                || values.multiplier_increment.is_some() != space.multiplier_increment.is_some()
            {
                return Err(Rejection::InvalidSnapshot);
            }
            let mut fs_edit = FreeSpinsRuleGenome::default();
            if let (Some(a), Some(v)) = (space.initial_spins, values.initial_spins) {
                if !(a.min..=a.max).contains(&v) {
                    return Err(Rejection::InvalidSnapshot);
                }
                if v != a.baseline {
                    fs_edit.initial_spins = Some(v);
                }
            }
            if let (Some(a), Some(v)) = (space.retrigger_spins, values.retrigger_spins) {
                if !(a.min..=a.max).contains(&v) {
                    return Err(Rejection::InvalidSnapshot);
                }
                if v != a.baseline {
                    fs_edit.retrigger_spins = Some(v);
                }
            }
            if let (Some(a), Some(v)) = (space.initial_multiplier, values.initial_multiplier) {
                if !(a.min..=a.max).contains(&v) {
                    return Err(Rejection::InvalidSnapshot);
                }
                if v != a.baseline {
                    fs_edit.initial_multiplier = Some(v);
                }
            }
            if let (Some(a), Some(v)) = (space.multiplier_increment, values.multiplier_increment) {
                if !(a.min..=a.max).contains(&v) {
                    return Err(Rejection::InvalidSnapshot);
                }
                if v != a.baseline {
                    fs_edit.multiplier_increment = Some(v);
                }
            }
            if !fs_edit.is_empty() {
                edits.free_spins_rules = Some(fs_edit);
                if self.source.composed().is_some() {
                    (None, Some(fs_edit))
                } else {
                    let base_cfg = &self
                        .source
                        .free_spins()
                        .ok_or(Rejection::InvalidSnapshot)?
                        .config;
                    let mut next = base_cfg.clone();
                    if let Some(v) = fs_edit.initial_spins {
                        next.initial_spins = v;
                    }
                    if let Some(v) = fs_edit.retrigger_spins {
                        next.retrigger_spins = v;
                    }
                    if let Some(v) = fs_edit.initial_multiplier {
                        next.initial_multiplier = v;
                    }
                    if let Some(v) = fs_edit.multiplier_increment {
                        next.multiplier_increment = v;
                    }
                    (Some(next), None)
                }
            } else {
                (None, None)
            }
        } else {
            (None, None)
        };

        // 8. Per-mode feature genes (Evaluator 8)
        let mut mode_patches: BTreeMap<String, ModeMaterializePatch> = BTreeMap::new();
        if let Some(comp) = self.source.composed() {
            for ms in &self.mode_spaces {
                let mg = genome
                    .modes
                    .get(&ms.mode_id)
                    .ok_or(Rejection::InvalidSnapshot)?;
                if mg.awards.len() != ms.award_axes.len()
                    || mg.reel_counts.len() != ms.reel_counts.len()
                    || mg.weights.len() != ms.weights.as_ref().map_or(0, |w| w.rules.len())
                    || mg.strip_arrangements.len() != ms.strip_arrangements.len()
                    || mg.grid_refill_weights.len()
                        != ms.grid_refill_weights.as_ref().map_or(0, |w| w.rules.len())
                    || mg.grid_coin_weights.len() != ms.grid_coin_weights.len()
                    || mg.free_spins_rules.is_some() != ms.free_spins_rules.is_some()
                    || mg.hold_spin_rules.is_some() != ms.hold_spin_rules.is_some()
                {
                    return Err(Rejection::InvalidSnapshot);
                }
                let mode = &comp.feature_modes[ms.mode_index];
                let mut m_edits = ModeGeneticEdits::default();
                let mut m_patch = ModeMaterializePatch::default();

                // Per-mode awards
                if !ms.award_axes.is_empty() {
                    let mut m_awards: Vec<Amount> = mode.awards.iter().map(|a| a.amount).collect();
                    let mut changed = false;
                    for (axis, &amount) in ms.award_axes.iter().zip(&mg.awards) {
                        if !(axis.min..=axis.max).contains(&amount.0)
                            || !amount.0.is_multiple_of(axis.step)
                        {
                            return Err(Rejection::AwardOrder);
                        }
                        for &idx in &axis.indices {
                            m_awards[idx] = amount;
                            if amount != mode.awards[idx].amount {
                                changed = true;
                            }
                        }
                    }
                    if ms
                        .award_order
                        .iter()
                        .any(|&(low, high)| m_awards[low] > m_awards[high])
                    {
                        return Err(Rejection::AwardOrder);
                    }
                    if changed {
                        for (&amount, award) in m_awards.iter().zip(&mode.awards) {
                            if amount != award.amount {
                                m_edits.awards.push(AwardEdit {
                                    symbol_id: award.symbol_id.clone(),
                                    count: award.count,
                                    amount,
                                });
                            }
                        }
                        m_patch.awards = Some(m_awards);
                    }
                }

                // Per-mode cyclic strips (counts + arrangements)
                if !ms.reel_counts.is_empty() || !ms.strip_arrangements.is_empty() {
                    let ModeSource::Cyclic(orig_strips) = &mode.source else {
                        return Err(Rejection::InvalidSnapshot);
                    };
                    let mut m_strips = orig_strips.clone();
                    let mut m_strips_changed = false;
                    for (group, counts) in ms.reel_counts.iter().zip(&mg.reel_counts) {
                        if counts.len() != group.rules.len() {
                            return Err(Rejection::ReelCountBounds);
                        }
                        let sum: u64 = counts.iter().map(|&c| u64::from(c)).sum();
                        if sum != u64::from(group.slots) {
                            return Err(Rejection::ReelCountBounds);
                        }
                        let mut delta = BTreeMap::new();
                        for (rule, &count) in group.rules.iter().zip(counts) {
                            if !(rule.min..=rule.max).contains(&count) {
                                return Err(Rejection::ReelCountBounds);
                            }
                            if count != rule.baseline {
                                m_strips_changed = true;
                                m_edits.counts.push(CountEdit {
                                    reel: group.reel,
                                    symbol_id: rule.symbol.clone(),
                                    count,
                                });
                                delta.insert(
                                    rule.symbol.as_str(),
                                    i64::from(count) - i64::from(rule.baseline),
                                );
                            }
                        }
                        if !delta.is_empty() {
                            rebuild(
                                &mut m_strips[group.reel],
                                &ms.locked_stops[group.reel],
                                &mut delta,
                            );
                        }
                    }
                    for (arr, patch) in ms.strip_arrangements.iter().zip(&mg.strip_arrangements) {
                        let original = &orig_strips[arr.reel];
                        if !(arr.min_length..=arr.max_length).contains(&patch.length) {
                            return Err(Rejection::ReelCountBounds);
                        }
                        let candidate = apply_strip_patch(original, patch)?;
                        if !validate_arrangement(
                            &candidate,
                            original,
                            arr,
                            &mode.symbols,
                            &self.reel_heights,
                        ) {
                            return Err(Rejection::ReelCountBounds);
                        }
                        if candidate != *original {
                            m_strips_changed = true;
                            m_edits.strip_arrangements.push(StripArrangementEdit {
                                reel: arr.reel,
                                patch: strip_to_patch(original, &candidate),
                            });
                            m_strips[arr.reel] = candidate;
                        }
                    }
                    if m_strips_changed {
                        m_patch.strips = Some(m_strips);
                    }
                }

                // Per-mode independent weights
                if let Some(space) = &ms.weights {
                    let (norm, weight_edits) = materialize_weights(space, &mg.weights)?;
                    if !weight_edits.is_empty() {
                        m_edits.weights = weight_edits;
                        m_patch.weights = Some(norm);
                    }
                }

                // Per-mode Grid Effects refill & coin (Collect / Lock) weights
                if ms.grid_refill_weights.is_some() || !ms.grid_coin_weights.is_empty() {
                    let mut refill_raw = None;
                    if let Some(space) = &ms.grid_refill_weights {
                        let mut raw = space.baseline.clone();
                        let mut changed = false;
                        for (rule, &value) in space.rules.iter().zip(&mg.grid_refill_weights) {
                            if !(rule.min..=rule.max).contains(&value) {
                                return Err(Rejection::InvalidSnapshot);
                            }
                            raw[rule.baseline_index].1 = value;
                            if value != rule.baseline {
                                changed = true;
                                m_edits.grid_refill_weights.push(WeightEdit {
                                    symbol_id: rule.symbol.clone(),
                                    weight: value,
                                });
                            }
                        }
                        if changed {
                            refill_raw = Some(raw);
                        }
                    }
                    let mut coin_updates = Vec::new();
                    for (group, values) in ms.grid_coin_weights.iter().zip(&mg.grid_coin_weights) {
                        if values.len() != group.rules.len() {
                            return Err(Rejection::InvalidSnapshot);
                        }
                        let mut raw = group.baseline.clone();
                        let mut changed = false;
                        for (rule, &value) in group.rules.iter().zip(values) {
                            if !(rule.min..=rule.max).contains(&value) {
                                return Err(Rejection::InvalidSnapshot);
                            }
                            raw[rule.baseline_index].1 = value;
                            if value != rule.baseline {
                                changed = true;
                                m_edits.grid_coin_weights.push(GridCoinWeightEdit {
                                    action_id: group.action_id.clone(),
                                    amount: rule.amount,
                                    weight: value,
                                });
                            }
                        }
                        if changed {
                            coin_updates.push((group.action_id.clone(), raw));
                        }
                    }
                    if refill_raw.is_some() || !coin_updates.is_empty() {
                        let config = mode
                            .grid_effects
                            .as_ref()
                            .ok_or(Rejection::InvalidSnapshot)?;
                        m_patch.grid_effects = Some(
                            config
                                .with_patched_weights_v8(
                                    &mode.symbols,
                                    comp.dimensions,
                                    comp.layout.as_ref(),
                                    refill_raw,
                                    &coin_updates,
                                )
                                .map_err(|_| Rejection::InvalidSnapshot)?,
                        );
                    }
                }

                // Per-mode Free Spins rules
                if let (Some(space), Some(values)) = (&ms.free_spins_rules, &mg.free_spins_rules) {
                    if values.initial_spins.is_some() != space.initial_spins.is_some()
                        || values.retrigger_spins.is_some() != space.retrigger_spins.is_some()
                        || values.initial_multiplier.is_some() != space.initial_multiplier.is_some()
                        || values.multiplier_increment.is_some()
                            != space.multiplier_increment.is_some()
                    {
                        return Err(Rejection::InvalidSnapshot);
                    }
                    let mut fs_edit = FreeSpinsRuleGenome::default();
                    if let (Some(a), Some(v)) = (space.initial_spins, values.initial_spins) {
                        if !(a.min..=a.max).contains(&v) {
                            return Err(Rejection::InvalidSnapshot);
                        }
                        if v != a.baseline {
                            fs_edit.initial_spins = Some(v);
                        }
                    }
                    if let (Some(a), Some(v)) = (space.retrigger_spins, values.retrigger_spins) {
                        if !(a.min..=a.max).contains(&v) {
                            return Err(Rejection::InvalidSnapshot);
                        }
                        if v != a.baseline {
                            fs_edit.retrigger_spins = Some(v);
                        }
                    }
                    if let (Some(a), Some(v)) =
                        (space.initial_multiplier, values.initial_multiplier)
                    {
                        if !(a.min..=a.max).contains(&v) {
                            return Err(Rejection::InvalidSnapshot);
                        }
                        if v != a.baseline {
                            fs_edit.initial_multiplier = Some(v);
                        }
                    }
                    if let (Some(a), Some(v)) =
                        (space.multiplier_increment, values.multiplier_increment)
                    {
                        if !(a.min..=a.max).contains(&v) {
                            return Err(Rejection::InvalidSnapshot);
                        }
                        if v != a.baseline {
                            fs_edit.multiplier_increment = Some(v);
                        }
                    }
                    if !fs_edit.is_empty() {
                        m_edits.free_spins_rules = Some(fs_edit);
                        m_patch.free_spins_rules = Some(fs_edit);
                    }
                }

                // Per-mode Hold & Spin (Reset) rules
                if let (Some(space), Some(values)) = (&ms.hold_spin_rules, &mg.hold_spin_rules) {
                    if values.initial_spins.is_some() != space.initial_spins.is_some()
                        || values.full_grid_bonus.is_some() != space.full_grid_bonus.is_some()
                        || values.initial_multiplier.is_some() != space.initial_multiplier.is_some()
                        || values.multiplier_increment.is_some()
                            != space.multiplier_increment.is_some()
                    {
                        return Err(Rejection::InvalidSnapshot);
                    }
                    let mut hs_edit = HoldSpinRuleGenome::default();
                    if let (Some(a), Some(v)) = (space.initial_spins, values.initial_spins) {
                        if !(a.min..=a.max).contains(&v) {
                            return Err(Rejection::InvalidSnapshot);
                        }
                        if v != a.baseline {
                            hs_edit.initial_spins = Some(v);
                        }
                    }
                    if let (Some(axis), Some(v)) = (&space.full_grid_bonus, values.full_grid_bonus)
                    {
                        if !(axis.min..=axis.max).contains(&v.0) || !v.0.is_multiple_of(axis.step) {
                            return Err(Rejection::InvalidSnapshot);
                        }
                        if v.0 != axis.baseline {
                            hs_edit.full_grid_bonus = Some(v);
                        }
                    }
                    if let (Some(a), Some(v)) =
                        (space.initial_multiplier, values.initial_multiplier)
                    {
                        if !(a.min..=a.max).contains(&v) {
                            return Err(Rejection::InvalidSnapshot);
                        }
                        if v != a.baseline {
                            hs_edit.initial_multiplier = Some(v);
                        }
                    }
                    if let (Some(a), Some(v)) =
                        (space.multiplier_increment, values.multiplier_increment)
                    {
                        if !(a.min..=a.max).contains(&v) {
                            return Err(Rejection::InvalidSnapshot);
                        }
                        if v != a.baseline {
                            hs_edit.multiplier_increment = Some(v);
                        }
                    }
                    if !hs_edit.is_empty() {
                        m_edits.hold_spin_rules = Some(hs_edit);
                        m_patch.hold_spin_rules = Some(hs_edit);
                    }
                }

                if !m_edits.is_empty() {
                    edits.modes.insert(ms.mode_id.clone(), m_edits);
                    mode_patches.insert(ms.mode_id.clone(), m_patch);
                }
            }
        }

        // 9. Wager cost gene (Evaluator 8 alternate wager modes)
        let patched_wager_cost =
            if let (Some(axis), Some(cost)) = (&self.wager_cost, genome.wager_cost) {
                if !(axis.min..=axis.max).contains(&cost.0)
                    || !cost.0.is_multiple_of(axis.step)
                    || cost < BASE_WAGER
                    || cost > MAX_WAGER_COST
                {
                    return Err(Rejection::InvalidSnapshot);
                }
                if cost.0 != axis.baseline {
                    edits.wager_cost = Some(cost);
                    Some(cost)
                } else {
                    None
                }
            } else {
                None
            };

        let snapshot = self.patcher.materialize(
            self.source,
            &MaterializePatch {
                base_strips: strips_changed.then_some(strips.as_slice()),
                base_weights: base_weights_norm
                    .as_deref()
                    .filter(|_| !edits.base_weights.is_empty()),
                feature_weights: feature_weights_norm
                    .as_deref()
                    .filter(|_| !edits.feature_weights.is_empty()),
                awards: awards_changed.then_some(&awards),
                win_rules: patched_win_rules.as_ref(),
                grid_effects: patched_grid_effects.as_ref(),
                free_spins_config: patched_free_spins.as_ref(),
                composed_free_spins_rules: patched_composed_free_spins,
                wager_cost: patched_wager_cost,
                mode_patches: &mode_patches,
            },
        )?;
        Ok((snapshot, edits))
    }
}

type MaterializedWeights = (Vec<(String, u32)>, Vec<WeightEdit>);

/// Propagate feasible lower/upper bounds across ordering edges (including locked
/// awards and tied groups), clamp into feasible bounds, and project monotonically
/// without oscillation.
fn repair_award_ladder(
    values: &mut [u64],
    axes: &[AwardAxis],
    to_axis: &[Option<usize>],
    order: &[(usize, usize)],
) {
    let n = values.len();
    let mut lower = vec![0_u64; n];
    let mut upper = vec![u64::MAX; n];
    for i in 0..n {
        if let Some(ax) = to_axis[i] {
            lower[i] = axes[ax].ceil_grid(axes[ax].min);
            upper[i] = axes[ax].floor_grid(axes[ax].max);
        } else {
            lower[i] = values[i];
            upper[i] = values[i];
        }
    }
    let max_passes = (axes.len() + 2).min(64);
    for _ in 0..max_passes {
        let mut changed = false;
        for &(low, high) in order {
            if upper[low] > upper[high]
                && let Some(ax) = to_axis[low]
            {
                let cap = axes[ax].floor_grid(upper[high]);
                let next_u = upper[low].min(cap);
                if next_u < upper[low] {
                    for &idx in &axes[ax].indices {
                        upper[idx] = next_u;
                    }
                    changed = true;
                }
            }
            if lower[high] < lower[low]
                && let Some(ax) = to_axis[high]
            {
                let floor = axes[ax].ceil_grid(lower[low]);
                let next_l = lower[high].max(floor);
                if next_l > lower[high] {
                    for &idx in &axes[ax].indices {
                        lower[idx] = next_l;
                    }
                    changed = true;
                }
            }
        }
        if !changed {
            break;
        }
    }
    for axis in axes {
        let rep = axis.indices[0];
        let lo = lower[rep];
        let hi = upper[rep].max(lo);
        let clamped = axis.snap(values[rep].clamp(lo, hi));
        let final_val = if clamped < lo {
            axis.ceil_grid(lo)
        } else if clamped > hi {
            axis.floor_grid(hi)
        } else {
            clamped
        };
        for &idx in &axis.indices {
            values[idx] = final_val;
        }
    }
    // Monotone lifting pass: because values[low] <= upper[low] <= upper[high],
    // lifting high to ceil_grid(values[low]) never exceeds upper[high] and converges.
    for _ in 0..max_passes {
        let mut changed = false;
        for &(low, high) in order {
            if values[low] > values[high] {
                if let Some(ax) = to_axis[high] {
                    let lifted = axes[ax].ceil_grid(values[low]).min(upper[high]);
                    if lifted > values[high] {
                        for &idx in &axes[ax].indices {
                            values[idx] = lifted;
                        }
                        changed = true;
                    }
                }
                if values[low] > values[high]
                    && let Some(ax) = to_axis[low]
                {
                    let lowered = axes[ax].floor_grid(values[high]).max(lower[low]);
                    if lowered < values[low] {
                        for &idx in &axes[ax].indices {
                            values[idx] = lowered;
                        }
                        changed = true;
                    }
                }
            }
        }
        if !changed {
            break;
        }
    }
}

fn materialize_weights(
    space: &WeightGeneSpace,
    values: &[u32],
) -> Result<MaterializedWeights, Rejection> {
    let mut raw = space.baseline.clone();
    let mut edits = Vec::new();
    for (rule, &value) in space.rules.iter().zip(values) {
        if !(rule.min..=rule.max).contains(&value) {
            return Err(Rejection::InvalidSnapshot);
        }
        raw[rule.baseline_index].1 = value;
        if value != rule.baseline {
            edits.push(WeightEdit {
                symbol_id: rule.symbol.clone(),
                weight: value,
            });
        }
    }
    let normalized = normalized_weights(&raw).ok_or(Rejection::InvalidSnapshot)?;
    Ok((normalized, edits))
}

fn repair_weights(space: &WeightGeneSpace, values: &mut [u32], rng: &mut DeterministicRng) {
    let mut any_positive = space.has_fixed_positive;
    for (rule, val) in space.rules.iter().zip(values.iter_mut()) {
        *val = (*val).clamp(rule.min, rule.max);
        if *val > 0 {
            any_positive = true;
        }
    }
    if !any_positive {
        let candidates: Vec<usize> = space
            .rules
            .iter()
            .enumerate()
            .filter_map(|(i, r)| (r.max > 0).then_some(i))
            .collect();
        if !candidates.is_empty() {
            let pick = candidates[rng.gen_usize(candidates.len())];
            values[pick] = 1.max(space.rules[pick].min);
        }
    }
}

fn crossover_u32_vec(a: &[u32], b: &[u32], rng: &mut DeterministicRng) -> Vec<u32> {
    a.iter()
        .zip(b)
        .map(|(&va, &vb)| match rng.gen_u32(3) {
            0 => va,
            1 => vb,
            _ => va.midpoint(vb),
        })
        .collect()
}

fn crossover_opt_u32(a: Option<u32>, b: Option<u32>, rng: &mut DeterministicRng) -> Option<u32> {
    match (a, b) {
        (Some(va), Some(vb)) => Some(match rng.gen_u32(3) {
            0 => va,
            1 => vb,
            _ => va.midpoint(vb),
        }),
        _ => None,
    }
}

fn mutate_award(axis: &AwardAxis, current: u64, strength: f64, rng: &mut DeterministicRng) -> u64 {
    let steps = axis.step_count();
    if steps <= 1 {
        return current;
    }
    let first = axis.ceil_grid(axis.min);
    let cur_idx = current.saturating_sub(first) / axis.step;
    let max_delta = (((steps - 1) as f64 * 0.20 * strength).ceil() as u64).clamp(1, 4);
    let delta = 1 + rng.gen_u64(max_delta);
    let go_up = if cur_idx == 0 {
        true
    } else if cur_idx + 1 >= steps {
        false
    } else {
        rng.gen_bool(500_000)
    };
    let next_idx = if go_up {
        (cur_idx + delta).min(steps - 1)
    } else {
        cur_idx.saturating_sub(delta)
    };
    axis.value_at_step(next_idx)
}

fn mutate_wager_cost(
    axis: &AwardAxis,
    current: u64,
    strength: f64,
    rng: &mut DeterministicRng,
) -> u64 {
    let steps = axis.step_count();
    if steps <= 1 {
        return current;
    }
    let first = axis.ceil_grid(axis.min);
    let cur_idx = current.saturating_sub(first) / axis.step;
    let broad_max = (((steps - 1) as f64 * 0.25 * strength).ceil() as u64).max(1);
    let max_delta = if rng.gen_bool(500_000) {
        broad_max.min(3)
    } else {
        broad_max
    };
    let delta = 1 + rng.gen_u64(max_delta);
    let go_up = if cur_idx == 0 {
        true
    } else if cur_idx + 1 >= steps {
        false
    } else {
        rng.gen_bool(500_000)
    };
    let next_idx = if go_up {
        (cur_idx + delta).min(steps - 1)
    } else {
        cur_idx.saturating_sub(delta)
    };
    axis.value_at_step(next_idx)
}

fn mutate_u32_bound(
    min: u32,
    max: u32,
    current: u32,
    strength: f64,
    rng: &mut DeterministicRng,
) -> u32 {
    if min >= max {
        return min;
    }
    let span = max - min;
    let max_delta = ((f64::from(span) * 0.25 * strength).ceil() as u32).max(1);
    let delta = 1 + rng.gen_u32(max_delta);
    let go_up = if current <= min {
        true
    } else if current >= max {
        false
    } else {
        rng.gen_bool(500_000)
    };
    if go_up {
        current.saturating_add(delta).min(max)
    } else {
        current.saturating_sub(delta).max(min)
    }
}

fn mutate_reel_counts(
    group: &ReelCountGroup,
    counts: &mut [u32],
    strength: f64,
    rng: &mut DeterministicRng,
) -> bool {
    let n = group.rules.len();
    if n < 2 {
        return false;
    }
    let dec_candidates: Vec<usize> = (0..n).filter(|&i| counts[i] > group.rules[i].min).collect();
    let inc_candidates: Vec<usize> = (0..n).filter(|&i| counts[i] < group.rules[i].max).collect();
    if dec_candidates.is_empty() || inc_candidates.is_empty() {
        return false;
    }
    let from = dec_candidates[rng.gen_usize(dec_candidates.len())];
    let to_choices: Vec<usize> = inc_candidates.into_iter().filter(|&i| i != from).collect();
    if to_choices.is_empty() {
        return false;
    }
    let to = to_choices[rng.gen_usize(to_choices.len())];
    let avail = (counts[from] - group.rules[from].min).min(group.rules[to].max - counts[to]);
    if avail == 0 {
        return false;
    }
    let max_transfer = ((f64::from(avail) * 0.35 * strength).ceil() as u32)
        .clamp(1, 2)
        .min(avail);
    let transfer = 1 + rng.gen_u32(max_transfer);
    counts[from] -= transfer;
    counts[to] += transfer;
    true
}

fn apply_strip_patch(original: &[String], patch: &StripPatch) -> Result<Vec<String>, Rejection> {
    if patch.length == 0 || patch.length > 4096 || patch.stops.len() > 4096 {
        return Err(Rejection::InvalidSnapshot);
    }
    let mut strip: Vec<String> = (0..patch.length)
        .map(|i| original.get(i).cloned().unwrap_or_default())
        .collect();
    let mut seen = BTreeSet::new();
    for (stop, sym) in &patch.stops {
        if !seen.insert(*stop) || *stop >= patch.length {
            return Err(Rejection::InvalidSnapshot);
        }
        strip[*stop].clone_from(sym);
    }
    if strip.iter().any(String::is_empty) {
        return Err(Rejection::InvalidSnapshot);
    }
    Ok(strip)
}

fn strip_to_patch(original: &[String], candidate: &[String]) -> StripPatch {
    let stops = candidate
        .iter()
        .enumerate()
        .filter(|&(i, sym)| original.get(i) != Some(sym))
        .map(|(i, sym)| (i, sym.clone()))
        .collect();
    StripPatch {
        length: candidate.len(),
        stops,
    }
}

fn validate_arrangement(
    candidate: &[String],
    original: &[String],
    arr: &ArrangementGeneSpace,
    symbols: &[String],
    reel_heights: &[usize],
) -> bool {
    (arr.min_length..=arr.max_length).contains(&candidate.len())
        && candidate.iter().all(|s| symbols.contains(s))
        && arr
            .locked_stops
            .iter()
            .all(|&stop| candidate.get(stop) == original.get(stop))
        && arr
            .count_locks
            .iter()
            .all(|(sym, count)| candidate.iter().filter(|s| *s == sym).count() == *count as usize)
        && reel_heights
            .get(arr.reel)
            .copied()
            .is_some_and(|reel_height| {
                respects_limits_with_rows(candidate, &arr.limits, reel_height)
            })
}

fn try_mutate_arrangement(
    strip: &mut Vec<String>,
    arr: &ArrangementGeneSpace,
    reel_heights: &[usize],
    rng: &mut DeterministicRng,
) -> bool {
    let Some(&reel_height) = reel_heights.get(arr.reel) else {
        return false;
    };
    let can_shrink = strip.len() > arr.min_length
        && !arr.locked_stops.contains(&(strip.len() - 1))
        && arr
            .count_locks
            .iter()
            .all(|(sym, _)| sym != &strip[strip.len() - 1]);
    let can_grow = strip.len() < arr.max_length && !arr.fill_symbols.is_empty();

    // 25% chance to try length change if allowed, otherwise swap two unlocked stops.
    if (can_shrink || can_grow) && rng.gen_bool(250_000) {
        if can_grow && (!can_shrink || rng.gen_bool(500_000)) {
            let sym = arr.fill_symbols[rng.gen_usize(arr.fill_symbols.len())].clone();
            strip.push(sym);
            if respects_limits_with_rows(strip, &arr.limits, reel_height) {
                return true;
            }
            strip.pop();
        } else if can_shrink {
            let removed = strip.pop().expect("non-empty strip");
            if respects_limits_with_rows(strip, &arr.limits, reel_height) {
                return true;
            }
            strip.push(removed);
        }
    }

    let unlocked: Vec<usize> = (0..strip.len())
        .filter(|i| !arr.locked_stops.contains(i))
        .collect();
    if unlocked.len() < 2 {
        return false;
    }
    for _ in 0..8 {
        let a = unlocked[rng.gen_usize(unlocked.len())];
        let b = unlocked[rng.gen_usize(unlocked.len())];
        if a == b || strip[a] == strip[b] {
            continue;
        }
        strip.swap(a, b);
        if respects_limits_with_rows(strip, &arr.limits, reel_height) {
            return true;
        }
        strip.swap(a, b);
    }
    false
}

fn repair_reel_count_groups(
    groups: &[ReelCountGroup],
    counts_vec: &mut [Vec<u32>],
    rng: &mut DeterministicRng,
) {
    for (group, counts) in groups.iter().zip(counts_vec.iter_mut()) {
        for (rule, count) in group.rules.iter().zip(counts.iter_mut()) {
            *count = (*count).clamp(rule.min, rule.max);
        }
        let mut sum: u32 = counts.iter().sum();
        let n = counts.len();
        let mut guard = 0usize;
        while sum != group.slots && guard < 1024 {
            guard += 1;
            let start = rng.gen_usize(n);
            let mut adjusted = false;
            for offset in 0..n {
                let i = (start + offset) % n;
                if sum > group.slots && counts[i] > group.rules[i].min {
                    let diff = (counts[i] - group.rules[i].min).min(sum - group.slots);
                    let step = if diff > 1 { 1 + rng.gen_u32(diff) } else { 1 };
                    counts[i] -= step;
                    sum -= step;
                    adjusted = true;
                    break;
                } else if sum < group.slots && counts[i] < group.rules[i].max {
                    let diff = (group.rules[i].max - counts[i]).min(group.slots - sum);
                    let step = if diff > 1 { 1 + rng.gen_u32(diff) } else { 1 };
                    counts[i] += step;
                    sum += step;
                    adjusted = true;
                    break;
                }
            }
            if !adjusted {
                break;
            }
        }
    }
}

fn repair_free_spins_rules(
    space: &FreeSpinsRuleSpace,
    rules: &mut FreeSpinsRuleGenome,
    base_fs: Option<FreeSpinsRuleBaseline>,
) {
    if let (Some(a), Some(v)) = (space.initial_spins, &mut rules.initial_spins) {
        *v = (*v).clamp(a.min, a.max);
    }
    if let (Some(a), Some(v)) = (space.retrigger_spins, &mut rules.retrigger_spins) {
        *v = (*v).clamp(a.min, a.max);
    }
    if let (Some(a), Some(v)) = (space.initial_multiplier, &mut rules.initial_multiplier) {
        *v = (*v).clamp(a.min, a.max);
    }
    if let (Some(a), Some(v)) = (space.multiplier_increment, &mut rules.multiplier_increment) {
        *v = (*v).clamp(a.min, a.max);
    }
    if let Some(base_fs) = base_fs {
        let init = rules
            .initial_multiplier
            .unwrap_or(base_fs.initial_multiplier);
        let mut inc = rules
            .multiplier_increment
            .unwrap_or(base_fs.multiplier_increment);
        let steps = base_fs.mult_steps;
        if steps > 0
            && inc
                .checked_mul(steps)
                .and_then(|d| init.checked_add(d))
                .is_none()
        {
            if let (Some(a), Some(v)) =
                (space.multiplier_increment, &mut rules.multiplier_increment)
            {
                let max_inc = (u32::MAX - init) / steps;
                *v = (*v).min(max_inc).clamp(a.min, a.max);
                inc = *v;
            }
            if inc
                .checked_mul(steps)
                .and_then(|d| init.checked_add(d))
                .is_none()
                && let (Some(a), Some(v)) =
                    (space.initial_multiplier, &mut rules.initial_multiplier)
            {
                let max_init = u32::MAX.saturating_sub(inc.saturating_mul(steps));
                *v = (*v).min(max_init).clamp(a.min, a.max);
            }
        }
    }
}

fn repair_hold_spin_rules(space: &HoldSpinRuleSpace, rules: &mut HoldSpinRuleGenome) {
    if let (Some(a), Some(v)) = (space.initial_spins, &mut rules.initial_spins) {
        *v = (*v).clamp(a.min, a.max);
    }
    if let (Some(axis), Some(v)) = (&space.full_grid_bonus, &mut rules.full_grid_bonus) {
        *v = Amount(axis.snap(v.0));
    }
    if let (Some(a), Some(v)) = (space.initial_multiplier, &mut rules.initial_multiplier) {
        *v = (*v).clamp(a.min, a.max);
    }
    if let (Some(a), Some(v)) = (space.multiplier_increment, &mut rules.multiplier_increment) {
        *v = (*v).clamp(a.min, a.max);
    }
    let b = space.baseline;
    let mut init = rules.initial_multiplier.unwrap_or(b.initial_multiplier);
    let mut inc = rules.multiplier_increment.unwrap_or(b.multiplier_increment);
    let steps = b.mult_steps;
    let mut max_mult_limit = u32::MAX;
    if b.multiply_coins {
        let coin_base = u128::from(b.max_coin_value).saturating_mul(b.active_cells as u128);
        if let Some(q) = u128::from(u64::MAX).checked_div(coin_base) {
            let cap = q.min(u128::from(u32::MAX)) as u32;
            max_mult_limit = max_mult_limit.min(cap.max(1));
        }
    }
    if steps > 0
        && inc
            .checked_mul(steps)
            .and_then(|d| init.checked_add(d))
            .is_none_or(|m| m > max_mult_limit)
    {
        if let (Some(a), Some(v)) = (space.multiplier_increment, &mut rules.multiplier_increment) {
            let max_inc = max_mult_limit.saturating_sub(init) / steps;
            if max_inc >= a.min {
                *v = (*v).min(max_inc).clamp(a.min, a.max);
                inc = *v;
            } else {
                *v = a.min;
                inc = *v;
            }
        }
        if inc
            .checked_mul(steps)
            .and_then(|d| init.checked_add(d))
            .is_none_or(|m| m > max_mult_limit)
            && let (Some(a), Some(v)) = (space.initial_multiplier, &mut rules.initial_multiplier)
        {
            let max_init = max_mult_limit.saturating_sub(inc.saturating_mul(steps));
            if max_init >= a.min {
                *v = (*v).min(max_init).clamp(a.min, a.max);
                init = *v;
            } else {
                *v = a.min;
                init = *v;
            }
        }
    }
    if b.multiply_coins
        && let (Some(axis), Some(v)) = (&space.full_grid_bonus, &mut rules.full_grid_bonus)
    {
        let max_mult = u128::from(init).saturating_add(u128::from(inc) * u128::from(steps));
        if let Some(q) = u128::from(u64::MAX).checked_div(max_mult) {
            let max_bonus = q.min(u128::from(u64::MAX)) as u64;
            if v.0 > max_bonus {
                *v = Amount(axis.floor_grid(max_bonus));
            }
        }
    }
}

fn mutate_one_free_spins_field(
    space: &FreeSpinsRuleSpace,
    rules: &mut FreeSpinsRuleGenome,
    strength: f64,
    rng: &mut DeterministicRng,
) {
    let mut fields: Vec<u8> = Vec::with_capacity(4);
    if space.initial_spins.is_some() {
        fields.push(0);
    }
    if space.retrigger_spins.is_some() {
        fields.push(1);
    }
    if space.initial_multiplier.is_some() {
        fields.push(2);
    }
    if space.multiplier_increment.is_some() {
        fields.push(3);
    }
    if fields.is_empty() {
        return;
    }
    match fields[rng.gen_usize(fields.len())] {
        0 => {
            if let (Some(a), Some(v)) = (space.initial_spins, &mut rules.initial_spins) {
                *v = mutate_u32_bound(a.min, a.max, *v, strength, rng);
            }
        }
        1 => {
            if let (Some(a), Some(v)) = (space.retrigger_spins, &mut rules.retrigger_spins) {
                *v = mutate_u32_bound(a.min, a.max, *v, strength, rng);
            }
        }
        2 => {
            if let (Some(a), Some(v)) = (space.initial_multiplier, &mut rules.initial_multiplier) {
                *v = mutate_u32_bound(a.min, a.max, *v, strength, rng);
            }
        }
        _ => {
            if let (Some(a), Some(v)) =
                (space.multiplier_increment, &mut rules.multiplier_increment)
            {
                *v = mutate_u32_bound(a.min, a.max, *v, strength, rng);
            }
        }
    }
}

fn mutate_one_mode_gene(
    ms: &ModeGeneSpace,
    mg: &mut ModeCompactGenome,
    mode: &composed::ComposedModeDefinition,
    reel_heights: &[usize],
    strength: f64,
    rng: &mut DeterministicRng,
) {
    let mut layers: Vec<u8> = Vec::with_capacity(8);
    if !ms.award_axes.is_empty() {
        layers.push(0);
    }
    if !ms.reel_counts.is_empty() {
        layers.push(1);
    }
    if ms.weights.as_ref().is_some_and(|w| !w.rules.is_empty()) {
        layers.push(2);
    }
    if !ms.strip_arrangements.is_empty() {
        layers.push(3);
    }
    if ms
        .grid_refill_weights
        .as_ref()
        .is_some_and(|w| !w.rules.is_empty())
    {
        layers.push(4);
    }
    if !ms.grid_coin_weights.is_empty() {
        layers.push(5);
    }
    if ms.free_spins_rules.is_some() {
        layers.push(6);
    }
    if ms.hold_spin_rules.is_some() {
        layers.push(7);
    }
    if layers.is_empty() {
        return;
    }
    match layers[rng.gen_usize(layers.len())] {
        0 => {
            let i = rng.gen_usize(ms.award_axes.len());
            mg.awards[i] = Amount(mutate_award(
                &ms.award_axes[i],
                mg.awards[i].0,
                strength,
                rng,
            ));
        }
        1 => {
            let i = rng.gen_usize(ms.reel_counts.len());
            let _ = mutate_reel_counts(&ms.reel_counts[i], &mut mg.reel_counts[i], strength, rng);
        }
        2 => {
            if let Some(space) = &ms.weights {
                let i = rng.gen_usize(space.rules.len());
                let rule = &space.rules[i];
                mg.weights[i] = mutate_u32_bound(rule.min, rule.max, mg.weights[i], strength, rng);
            }
        }
        3 => {
            if let ModeSource::Cyclic(strips) = &mode.source {
                let i = rng.gen_usize(ms.strip_arrangements.len());
                let arr = &ms.strip_arrangements[i];
                let original = &strips[arr.reel];
                if let Ok(mut strip) = apply_strip_patch(original, &mg.strip_arrangements[i])
                    && try_mutate_arrangement(&mut strip, arr, reel_heights, rng)
                {
                    mg.strip_arrangements[i] = strip_to_patch(original, &strip);
                }
            }
        }
        4 => {
            if let Some(space) = &ms.grid_refill_weights {
                let i = rng.gen_usize(space.rules.len());
                let rule = &space.rules[i];
                mg.grid_refill_weights[i] =
                    mutate_u32_bound(rule.min, rule.max, mg.grid_refill_weights[i], strength, rng);
            }
        }
        5 => {
            let g = rng.gen_usize(ms.grid_coin_weights.len());
            let group = &ms.grid_coin_weights[g];
            let i = rng.gen_usize(group.rules.len());
            let rule = &group.rules[i];
            mg.grid_coin_weights[g][i] = mutate_u32_bound(
                rule.min,
                rule.max,
                mg.grid_coin_weights[g][i],
                strength,
                rng,
            );
        }
        6 => {
            if let (Some(space), Some(rules)) = (&ms.free_spins_rules, &mut mg.free_spins_rules) {
                mutate_one_free_spins_field(space, rules, strength, rng);
            }
        }
        _ => {
            if let (Some(space), Some(rules)) = (&ms.hold_spin_rules, &mut mg.hold_spin_rules) {
                let mut fields: Vec<u8> = Vec::with_capacity(4);
                if space.initial_spins.is_some() {
                    fields.push(0);
                }
                if space.full_grid_bonus.is_some() {
                    fields.push(1);
                }
                if space.initial_multiplier.is_some() {
                    fields.push(2);
                }
                if space.multiplier_increment.is_some() {
                    fields.push(3);
                }
                if !fields.is_empty() {
                    match fields[rng.gen_usize(fields.len())] {
                        0 => {
                            if let (Some(a), Some(v)) =
                                (space.initial_spins, &mut rules.initial_spins)
                            {
                                *v = mutate_u32_bound(a.min, a.max, *v, strength, rng);
                            }
                        }
                        1 => {
                            if let (Some(axis), Some(v)) =
                                (&space.full_grid_bonus, &mut rules.full_grid_bonus)
                            {
                                *v = Amount(mutate_award(axis, v.0, strength, rng));
                            }
                        }
                        2 => {
                            if let (Some(a), Some(v)) =
                                (space.initial_multiplier, &mut rules.initial_multiplier)
                            {
                                *v = mutate_u32_bound(a.min, a.max, *v, strength, rng);
                            }
                        }
                        _ => {
                            if let (Some(a), Some(v)) =
                                (space.multiplier_increment, &mut rules.multiplier_increment)
                            {
                                *v = mutate_u32_bound(a.min, a.max, *v, strength, rng);
                            }
                        }
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use crate::{
        Amount,
        optimization::{
            Constraints,
            genetic::{GeneticConfig, PriorityWeights},
        },
        resolution::resolve_lines,
    };

    use super::*;

    fn settings_with_arrangements(
        strip_arrangements: Vec<StripArrangementBounds>,
        mode_genes: BTreeMap<String, ModeGeneSettings>,
    ) -> GeneticSettings {
        GeneticSettings {
            config: GeneticConfig::quick(),
            max_seconds: None,
            sample_seed: [1; 32],
            cap: Amount(50_000_000),
            target_rtp: Some(Amount(950_000)),
            target_hit_ppm: Some(250_000),
            priority: PriorityWeights::prioritize_rtp(),
            awards: Vec::new(),
            counts: Vec::new(),
            ties: Vec::new(),
            award_order: Vec::new(),
            stop_locks: Vec::new(),
            count_locks: Vec::new(),
            base_weights: None,
            feature_weights: None,
            strip_arrangements,
            rule_awards: Vec::new(),
            rule_award_ties: Vec::new(),
            rule_award_order: Vec::new(),
            grid_refill_weights: None,
            grid_collect_weights: Vec::new(),
            free_spins_rules: None,
            mirror_feature_source: None,
            inherited_from_base: BTreeMap::new(),
            mode_genes,
            wager_cost: None,
            constraints: Constraints::default(),
        }
    }

    fn staggered_v8_snapshot(
        reel0_strip: &[&str],
        reel2_strip: &[&str],
        with_feature_mode: bool,
    ) -> ResolvedSnapshot {
        let filler = vec!["A", "B", "B", "B", "B", "B", "B", "B", "B", "B"];
        let strips = json!([reel0_strip, filler, reel2_strip, filler, filler]);
        let mut modes = vec![json!({
            "id": "base",
            "symbols": ["A", "B"],
            "strips": strips,
            "lines": [{ "id": "top", "rows": [0, 0, 0, 0, 0] }],
            "awards": [
                { "symbolId": "A", "count": 3, "amount": ["2"], "quantize": "exact" }
            ]
        })];
        let mut features = Vec::new();
        if with_feature_mode {
            modes.push(json!({
                "id": "free-spins",
                "parent": "base",
                "strips": strips
            }));
            features.push(json!({
                "modeId": "free-spins",
                "priority": 10,
                "trigger": {
                    "symbolId": "A",
                    "from": ["base"],
                    "entryThreshold": 3,
                    "timing": "initial"
                },
                "behavior": {
                    "kind": "additive",
                    "initialSpins": 3,
                    "retriggerThreshold": 3,
                    "retriggerSpins": 2,
                    "multiplier": {
                        "initial": 1,
                        "increment": 0,
                        "stepOn": "spin",
                        "resetPerSpin": false,
                        "multiplyCoins": false
                    }
                }
            }));
        }
        let draft = json!({
            "version": 1,
            "evaluatorVersion": 8,
            "streamVersion": 1,
            "id": "staggered-arrangement-test",
            "modeId": "base",
            "dimensions": { "reels": 5, "rows": 5 },
            "layout": { "heights": [3, 4, 5, 4, 3], "inactive": [] },
            "winRules": {
                "between": "sum",
                "stack": "highest",
                "wilds": [],
                "multipliers": [],
                "rules": [{
                    "id": "lines",
                    "kind": "line",
                    "direction": "left-to-right",
                    "minimum": 3,
                    "priority": 0,
                    "exclusive": false,
                    "overlap": true,
                    "within": "highest-per-path",
                    "symbols": [],
                    "awards": []
                }]
            },
            "features": features,
            "modes": modes
        });
        resolve_lines(&draft.to_string()).expect("valid staggered v8 snapshot")
    }

    #[test]
    fn staggered_v8_enforces_per_reel_max_visible_bounds_and_windows() {
        // On reel 0 (height 3): ["A", "B", "B", "A", "B", "B"] has at most 1 "A" in every
        // 3-stop sliding window, whereas any 5-stop window contains 2 "A"s.
        let strip_period_3 = ["A", "B", "B", "A", "B", "B"];
        // On reel 2 (height 5): ["A", "B", "B", "B", "B", "A", "B", "B", "B", "B"] has at
        // most 1 "A" in every 5-stop sliding window.
        let strip_period_5 = ["A", "B", "B", "B", "B", "A", "B", "B", "B", "B"];
        let snapshot = staggered_v8_snapshot(&strip_period_3, &strip_period_5, false);

        // 1. Reel 0 (height 3) rejects max_visible = 4 even though global rows == 5.
        let too_high_reel0 = settings_with_arrangements(
            vec![StripArrangementBounds {
                reel: 0,
                min_length: 6,
                max_length: 6,
                limits: vec![ArrangementLimit {
                    symbol_id: "A".to_string(),
                    min_separation: 0,
                    max_stack: 4096,
                    max_visible: 4,
                }],
                fill_symbols: vec!["A".to_string(), "B".to_string()],
            }],
            BTreeMap::new(),
        );
        assert!(
            GeneSpace::new(&snapshot, &too_high_reel0).is_none(),
            "reel 0 height is 3, so max_visible = 4 must be rejected"
        );

        // 2. Reel 0 accepts max_visible = 1 on period-3 strip (3-stop window),
        //    while reel 2 accepts max_visible = 5 (5-stop height) and enforces 5-stop window.
        let valid_staggered = settings_with_arrangements(
            vec![
                StripArrangementBounds {
                    reel: 0,
                    min_length: 6,
                    max_length: 8,
                    limits: vec![ArrangementLimit {
                        symbol_id: "A".to_string(),
                        min_separation: 0,
                        max_stack: 4096,
                        max_visible: 1,
                    }],
                    fill_symbols: vec!["A".to_string(), "B".to_string()],
                },
                StripArrangementBounds {
                    reel: 2,
                    min_length: 10,
                    max_length: 12,
                    limits: vec![ArrangementLimit {
                        symbol_id: "A".to_string(),
                        min_separation: 0,
                        max_stack: 4096,
                        max_visible: 1,
                    }],
                    fill_symbols: vec!["A".to_string(), "B".to_string()],
                },
            ],
            BTreeMap::new(),
        );
        let space = GeneSpace::new(&snapshot, &valid_staggered)
            .expect("staggered per-reel arrangement limits must be accepted");

        // Mutate many times and ensure every generated candidate passes snapshot_for
        // and strictly satisfies 3-stop window on reel 0 and 5-stop window on reel 2.
        let mut rng = DeterministicRng::new([42; 32]);
        let mut genome = space.baseline_genome();
        for _ in 0..40 {
            genome = space.mutate(&genome, &mut rng, 1.0, 1_000_000, true);
            let (resolved, _) = space
                .snapshot_for(&genome)
                .expect("mutated staggered arrangement must remain valid");
            let comp = resolved.composed().expect("composed snapshot");
            let ModeSource::Cyclic(strips) = &comp.base.source else {
                panic!("expected cyclic base strips");
            };
            assert!(respects_limits_with_rows(
                &strips[0],
                &valid_staggered.strip_arrangements[0].limits,
                3
            ));
            assert!(respects_limits_with_rows(
                &strips[2],
                &valid_staggered.strip_arrangements[1].limits,
                5
            ));
        }

        // 3. validate_arrangement / snapshot_for rejects a reel 2 patch that satisfies
        //    a 3-stop window (distance 3) but violates reel 2's 5-stop window.
        let mut bad_genome = space.baseline_genome();
        // Original reel 2 has A at stops 0 and 5; move stop 5 -> stop 3 (gap 3 < 5).
        bad_genome.strip_arrangements[1] = StripPatch {
            length: 10,
            stops: vec![(3, "A".to_string()), (5, "B".to_string())],
        };
        assert_eq!(
            space.snapshot_for(&bad_genome).unwrap_err(),
            Rejection::ReelCountBounds,
            "reel 2 must reject two A symbols within a 5-stop window"
        );

        // 4. Reel 2 accepts max_visible = 5 (height 5) and rejects max_visible = 6.
        let reel2_max5 = settings_with_arrangements(
            vec![StripArrangementBounds {
                reel: 2,
                min_length: 10,
                max_length: 10,
                limits: vec![ArrangementLimit {
                    symbol_id: "A".to_string(),
                    min_separation: 0,
                    max_stack: 4096,
                    max_visible: 5,
                }],
                fill_symbols: vec!["A".to_string(), "B".to_string()],
            }],
            BTreeMap::new(),
        );
        assert!(GeneSpace::new(&snapshot, &reel2_max5).is_some());

        let reel2_max6 = settings_with_arrangements(
            vec![StripArrangementBounds {
                reel: 2,
                min_length: 10,
                max_length: 10,
                limits: vec![ArrangementLimit {
                    symbol_id: "A".to_string(),
                    min_separation: 0,
                    max_stack: 4096,
                    max_visible: 6,
                }],
                fill_symbols: vec!["A".to_string(), "B".to_string()],
            }],
            BTreeMap::new(),
        );
        assert!(GeneSpace::new(&snapshot, &reel2_max6).is_none());

        // 5. Same period-3 strip placed on reel 2 (height 5) is rejected for max_visible = 1.
        let bad_reel2_snapshot = staggered_v8_snapshot(&strip_period_3, &strip_period_3, false);
        let reel2_limit1 = settings_with_arrangements(
            vec![StripArrangementBounds {
                reel: 2,
                min_length: 6,
                max_length: 6,
                limits: vec![ArrangementLimit {
                    symbol_id: "A".to_string(),
                    min_separation: 0,
                    max_stack: 4096,
                    max_visible: 1,
                }],
                fill_symbols: vec!["A".to_string(), "B".to_string()],
            }],
            BTreeMap::new(),
        );
        assert!(
            GeneSpace::new(&bad_reel2_snapshot, &reel2_limit1).is_none(),
            "reel 2 has height 5, so period-3 strip violates max_visible = 1"
        );
    }

    #[test]
    fn staggered_v8_feature_mode_and_v6_topology_respect_per_reel_heights() {
        // Feature mode cyclic override with staggered [3, 4, 5, 4, 3]
        let strip_period_3 = ["A", "B", "B", "A", "B", "B"];
        let strip_period_5 = ["A", "B", "B", "B", "B", "A", "B", "B", "B", "B"];
        let snapshot = staggered_v8_snapshot(&strip_period_3, &strip_period_5, true);

        let mut mode_genes = BTreeMap::new();
        mode_genes.insert(
            "free-spins".to_string(),
            ModeGeneSettings {
                strip_arrangements: vec![
                    StripArrangementBounds {
                        reel: 0,
                        min_length: 6,
                        max_length: 6,
                        limits: vec![ArrangementLimit {
                            symbol_id: "A".to_string(),
                            min_separation: 0,
                            max_stack: 4096,
                            max_visible: 1,
                        }],
                        fill_symbols: vec!["A".to_string(), "B".to_string()],
                    },
                    StripArrangementBounds {
                        reel: 2,
                        min_length: 10,
                        max_length: 10,
                        limits: vec![ArrangementLimit {
                            symbol_id: "A".to_string(),
                            min_separation: 0,
                            max_stack: 4096,
                            max_visible: 1,
                        }],
                        fill_symbols: vec!["A".to_string(), "B".to_string()],
                    },
                ],
                ..ModeGeneSettings::default()
            },
        );
        let mut settings = settings_with_arrangements(Vec::new(), mode_genes);
        settings.inherited_from_base.insert(
            "free-spins".to_string(),
            ModeInheritanceFlags {
                source: Some(false),
                awards: Some(true),
                lines: Some(true),
                win_rules: Some(true),
                grid_effects: Some(true),
            },
        );
        let space = GeneSpace::new(&snapshot, &settings)
            .expect("feature mode per-reel arrangement limits must be accepted");
        let mut rng = DeterministicRng::new([9; 32]);
        let mut genome = space.baseline_genome();
        for _ in 0..25 {
            genome = space.mutate(&genome, &mut rng, 1.0, 0, true);
            space
                .snapshot_for(&genome)
                .expect("feature mode mutation must satisfy per-reel heights");
        }

        // Legacy v6 topology snapshot with staggered heights [2, 3, 3, 3, 2]
        let v6_draft = json!({
            "version": 1,
            "evaluatorVersion": 6,
            "streamVersion": 1,
            "id": "v6-staggered",
            "modeId": "base",
            "winRules": {
                "between": "sum",
                "stack": "highest",
                "layout": { "heights": [2, 3, 3, 3, 2], "inactive": [] },
                "wilds": [],
                "multipliers": [],
                "rules": [{
                    "id": "lines",
                    "kind": "line",
                    "direction": "left-to-right",
                    "minimum": 3,
                    "priority": 0,
                    "exclusive": false,
                    "overlap": true,
                    "within": "highest-per-path",
                    "symbols": [],
                    "awards": []
                }]
            },
            "modes": [{
                "id": "base",
                "symbols": ["A", "B"],
                "strips": [
                    ["A", "B", "A", "B"],
                    ["A", "B", "B", "A", "B", "B"],
                    ["A", "B", "B", "A", "B", "B"],
                    ["A", "B", "B", "A", "B", "B"],
                    ["A", "B", "A", "B"]
                ],
                "lines": [{ "id": "top", "rows": [0, 0, 0, 0, 0] }],
                "awards": [
                    { "symbolId": "A", "count": 3, "amount": ["2"], "quantize": "exact" }
                ]
            }]
        });
        let v6_snapshot = resolve_lines(&v6_draft.to_string()).expect("valid v6 topology");
        // Reel 0 height is 2: max_visible = 3 must be rejected; max_visible = 1 on ["A","B","A","B"] must be accepted.
        let v6_bad = settings_with_arrangements(
            vec![StripArrangementBounds {
                reel: 0,
                min_length: 4,
                max_length: 4,
                limits: vec![ArrangementLimit {
                    symbol_id: "A".to_string(),
                    min_separation: 0,
                    max_stack: 4096,
                    max_visible: 3,
                }],
                fill_symbols: vec!["A".to_string(), "B".to_string()],
            }],
            BTreeMap::new(),
        );
        assert!(GeneSpace::new(&v6_snapshot, &v6_bad).is_none());

        let v6_ok = settings_with_arrangements(
            vec![StripArrangementBounds {
                reel: 0,
                min_length: 4,
                max_length: 4,
                limits: vec![ArrangementLimit {
                    symbol_id: "A".to_string(),
                    min_separation: 0,
                    max_stack: 4096,
                    max_visible: 1,
                }],
                fill_symbols: vec!["A".to_string(), "B".to_string()],
            }],
            BTreeMap::new(),
        );
        assert!(GeneSpace::new(&v6_snapshot, &v6_ok).is_some());
    }
}
