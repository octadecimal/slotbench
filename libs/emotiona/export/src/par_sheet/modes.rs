//! Uniform per-mode specification extraction across evaluators `v1`, `v3`–`v8`.

use std::collections::{BTreeMap, BTreeSet};

use emotiona_contract::{
    Amount, Award, Definition, Share,
    composed::{
        ComposedLine, ComposedModeDefinition, DEFAULT_DIMENSIONS, FeatureBehavior, FeatureConfig,
        FeatureTrigger, GridDimensions, HoldScope, ModeSource, MultiplierConfig, StepOn,
        TriggerTiming,
    },
    grid_effects,
    resolution::ResolvedSnapshot,
    win_rules::{
        self, Adjacency, Between, Direction, Kind, Layout, Scope, Stack, WinRules, Within,
    },
};
use num_bigint::BigUint;
use num_traits::One;
use serde::Serialize;

use super::stats::{WAGER, format_wager_multiple, ratio};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum SectionInheritance {
    Base,
    Inherited,
    Overridden,
    Disabled,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModeInheritance {
    pub symbols: SectionInheritance,
    pub source: SectionInheritance,
    pub lines: SectionInheritance,
    pub awards: SectionInheritance,
    pub win_rules: SectionInheritance,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub grid_effects: Option<SectionInheritance>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutSpec {
    pub heights: Vec<usize>,
    pub inactive: Vec<[usize; 2]>,
    pub active_cells: usize,
    pub total_cells: usize,
}

impl LayoutSpec {
    pub fn from_layout(dimensions: GridDimensions, layout: &Layout) -> Self {
        let active_cells = dimensions
            .positions()
            .filter(|&pos| layout.is_active(pos))
            .count();
        Self {
            heights: layout.heights().to_vec(),
            inactive: layout.inactive().to_vec(),
            active_cells,
            total_cells: dimensions.cells(),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum SymbolRole {
    Wild,
    Multiplier,
    Trigger,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaytableAmount {
    pub amount: Amount,
    pub multiple: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaytableRow {
    pub symbol_id: String,
    pub roles: Vec<SymbolRole>,
    pub payouts: BTreeMap<usize, PaytableAmount>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolStopRow {
    pub symbol_id: String,
    pub counts: Vec<usize>,
    pub probabilities: Vec<Share>,
    pub total_stops: usize,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReelStripMatrix {
    pub strip_lengths: Vec<usize>,
    /// Exact product `Π L_r` serialized as a decimal string to avoid `u64` / JS precision overflow.
    pub total_cycle: String,
    pub symbol_matrix: Vec<SymbolStopRow>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ordered_strips: Option<Vec<Vec<String>>>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndependentWeightEntry {
    pub symbol_id: String,
    pub weight: u32,
    pub probability: Share,
    pub one_in: Share,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndependentWeightsSpec {
    pub total_weight: u64,
    pub weights: Vec<IndependentWeightEntry>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum SourceSpec {
    Cyclic(ReelStripMatrix),
    Independent(IndependentWeightsSpec),
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaylineSpec {
    pub id: String,
    pub rows: Vec<usize>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WildSpec {
    pub symbol_id: String,
    pub excludes: Vec<String>,
    pub own_pay: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MultiplierSpec {
    pub symbol_id: String,
    pub factor: u32,
    pub scope: Scope,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleAwardSpec {
    pub count: usize,
    pub amount: Amount,
    pub multiple: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleSpec {
    pub id: String,
    pub kind: Kind,
    pub direction: Direction,
    pub minimum: usize,
    pub priority: u16,
    pub exclusive: bool,
    pub overlap: bool,
    pub within: Within,
    pub symbols: Vec<String>,
    pub awards: Vec<RuleAwardSpec>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub adjacency: Option<Adjacency>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub patterns: Option<Vec<Vec<[usize; 2]>>>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pay_once: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WinRulesSpec {
    pub between: Between,
    pub stack: Stack,
    pub wilds: Vec<WildSpec>,
    pub multipliers: Vec<MultiplierSpec>,
    pub rules: Vec<RuleSpec>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RefillWeightEntry {
    pub symbol_id: String,
    pub weight: u32,
    pub probability: Share,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoinValueEntry {
    pub amount: Amount,
    pub multiple: String,
    pub weight: u32,
    pub probability: Share,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoinValueTable {
    pub total_weight: u64,
    pub expected_value: Share,
    pub entries: Vec<CoinValueEntry>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GridActionSpec {
    pub id: String,
    pub kind: grid_effects::ActionKind,
    pub select: grid_effects::Selection,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scope: Option<HoldScope>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub coin_values: Option<CoinValueTable>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub marker: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoundCounterSpec {
    pub marker_symbol_id: String,
    pub wild_symbol_id: String,
    pub threshold: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GridEffectsSpec {
    pub repeat: grid_effects::Repeat,
    pub limit: u8,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub until_no_win: bool,
    /// Base-spin factor for each winning grid in turn; the last one holds.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cascade_multipliers: Vec<u32>,
    pub refill_total_weight: u64,
    pub refill: Vec<RefillWeightEntry>,
    pub actions: Vec<GridActionSpec>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub round_counter: Option<RoundCounterSpec>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reel_shift: Option<grid_effects::ReelShift>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub symbol_drops: Option<grid_effects::SymbolDrops>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum FeatureBehaviorSpec {
    Additive {
        initial_spins: u32,
        retrigger_threshold: usize,
        retrigger_spins: u32,
        multiplier: MultiplierConfig,
    },
    Reset {
        initial_spins: u32,
        carry_trigger_holds: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        full_grid_bonus: Option<Amount>,
        #[serde(skip_serializing_if = "Option::is_none")]
        full_grid_bonus_multiple: Option<String>,
        multiplier: MultiplierConfig,
    },
    SymbolConversion {
        initial_spins: u32,
        stage_markers: u32,
        stage_spins: u32,
        sources: Vec<String>,
        destination: String,
    },
}

/// The conversion rules as the reports print them.
pub(crate) fn conversion_description(
    stage_markers: u32,
    stage_spins: u32,
    sources: &[String],
    destination: &str,
) -> String {
    format!(
        "every {stage_markers} markers unlock the next of {} as {destination} and add \
         {stage_spins} spins",
        sources.join(", ")
    )
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeatureSpec {
    pub mode_id: String,
    pub priority: u16,
    pub trigger: FeatureTrigger,
    pub behavior: FeatureBehaviorSpec,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModeSpec {
    pub mode_id: String,
    pub is_base: bool,
    pub inheritance: ModeInheritance,
    pub symbols: Vec<String>,
    pub source: SourceSpec,
    pub paytable: Vec<PaytableRow>,
    pub lines: Vec<PaylineSpec>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub win_rules: Option<WinRulesSpec>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub grid_effects: Option<GridEffectsSpec>,
}

pub(crate) struct ExtractedGeometry {
    pub dimensions: GridDimensions,
    pub layout: Option<LayoutSpec>,
    pub modes: Vec<ModeSpec>,
    pub features: Vec<FeatureSpec>,
}

fn definition_source(definition: &Definition) -> ModeSource {
    match &definition.independent_weights {
        Some(weights) => ModeSource::Independent(weights.clone()),
        None => ModeSource::Cyclic(definition.strips.to_vec()),
    }
}

fn definition_lines(definition: &Definition) -> Vec<ComposedLine> {
    definition
        .lines
        .iter()
        .map(|line| ComposedLine {
            id: line.id.clone(),
            rows: line.rows.to_vec(),
        })
        .collect()
}

fn extract_source(
    symbols: &[String],
    source: &ModeSource,
    include_reel_strips: bool,
) -> SourceSpec {
    match source {
        ModeSource::Cyclic(strips) => {
            let strip_lengths: Vec<usize> = strips.iter().map(Vec::len).collect();
            let total_cycle: BigUint = strip_lengths
                .iter()
                .fold(BigUint::one(), |acc, &len| acc * BigUint::from(len));

            let symbol_matrix = symbols
                .iter()
                .map(|symbol_id| {
                    let mut counts = Vec::with_capacity(strips.len());
                    let mut probabilities = Vec::with_capacity(strips.len());
                    let mut total_stops = 0_usize;
                    for strip in strips {
                        let count = strip.iter().filter(|s| *s == symbol_id).count();
                        total_stops += count;
                        counts.push(count);
                        probabilities.push(ratio(BigUint::from(count), BigUint::from(strip.len())));
                    }
                    SymbolStopRow {
                        symbol_id: symbol_id.clone(),
                        counts,
                        probabilities,
                        total_stops,
                    }
                })
                .collect();

            SourceSpec::Cyclic(ReelStripMatrix {
                strip_lengths,
                total_cycle: total_cycle.to_string(),
                symbol_matrix,
                ordered_strips: include_reel_strips.then(|| strips.clone()),
            })
        }
        ModeSource::Independent(weights) => {
            let total_weight: u64 = weights.iter().map(|(_, w)| u64::from(*w)).sum();
            let entries = weights
                .iter()
                .map(|(symbol_id, weight)| {
                    let w = u64::from(*weight);
                    IndependentWeightEntry {
                        symbol_id: symbol_id.clone(),
                        weight: *weight,
                        probability: ratio(BigUint::from(w), BigUint::from(total_weight)),
                        one_in: ratio(BigUint::from(total_weight), BigUint::from(w)),
                    }
                })
                .collect();
            SourceSpec::Independent(IndependentWeightsSpec {
                total_weight,
                weights: entries,
            })
        }
    }
}

fn extract_win_rules(rules: &WinRules) -> WinRulesSpec {
    WinRulesSpec {
        between: rules.between(),
        stack: rules.stack(),
        wilds: rules
            .wilds()
            .iter()
            .map(|w| WildSpec {
                symbol_id: w.symbol_id.clone(),
                excludes: w.excludes.clone(),
                own_pay: w.own_pay,
            })
            .collect(),
        multipliers: rules
            .multipliers()
            .iter()
            .map(|m| MultiplierSpec {
                symbol_id: m.symbol_id.clone(),
                factor: m.factor,
                scope: m.scope,
            })
            .collect(),
        rules: rules
            .rules()
            .iter()
            .map(|r| RuleSpec {
                id: r.id.clone(),
                kind: r.kind,
                direction: r.direction,
                minimum: r.minimum,
                priority: r.priority,
                exclusive: r.exclusive,
                overlap: r.overlap,
                within: r.within,
                symbols: r.symbols.clone(),
                awards: r
                    .awards
                    .iter()
                    .map(|a| RuleAwardSpec {
                        count: a.count,
                        amount: a.amount,
                        multiple: format_wager_multiple(u128::from(a.amount.0)),
                    })
                    .collect(),
                adjacency: r.adjacency,
                patterns: r.patterns.clone(),
                pay_once: r.is_pay_once(),
            })
            .collect(),
    }
}

fn extract_grid_effects(config: &grid_effects::Config) -> GridEffectsSpec {
    let refill_total_weight: u64 = config.refill().iter().map(|(_, w)| u64::from(*w)).sum();
    let refill = config
        .refill()
        .iter()
        .map(|(symbol_id, weight)| RefillWeightEntry {
            symbol_id: symbol_id.clone(),
            weight: *weight,
            probability: ratio(
                BigUint::from(u64::from(*weight)),
                BigUint::from(refill_total_weight),
            ),
        })
        .collect();

    let actions = config
        .actions()
        .iter()
        .map(|action| {
            let coin_values = action.values.as_ref().map(|values| {
                let total_weight: u64 = values.iter().map(|(_, w)| u64::from(*w)).sum();
                let mut weighted_sum = BigUint::from(0_u64);
                let entries = values
                    .iter()
                    .map(|(amount, weight)| {
                        let w = u64::from(*weight);
                        weighted_sum += BigUint::from(amount.0) * BigUint::from(w);
                        CoinValueEntry {
                            amount: *amount,
                            multiple: format_wager_multiple(u128::from(amount.0)),
                            weight: *weight,
                            probability: ratio(BigUint::from(w), BigUint::from(total_weight)),
                        }
                    })
                    .collect();
                let expected_value = ratio(
                    weighted_sum,
                    BigUint::from(total_weight) * BigUint::from(WAGER),
                );
                CoinValueTable {
                    total_weight,
                    expected_value,
                    entries,
                }
            });
            GridActionSpec {
                id: action.id.clone(),
                kind: action.kind,
                select: action.select.clone(),
                scope: action.scope,
                coin_values,
                marker: action.marker.clone(),
            }
        })
        .collect();

    GridEffectsSpec {
        repeat: config.repeat(),
        limit: config.limit(),
        until_no_win: config.is_until_no_win(),
        cascade_multipliers: config.cascade_multipliers().to_vec(),
        refill_total_weight,
        refill,
        actions,
        round_counter: config.round_counter().map(|rc| RoundCounterSpec {
            marker_symbol_id: rc.marker_symbol_id.clone(),
            wild_symbol_id: rc.wild_symbol_id.clone(),
            threshold: rc.threshold,
        }),
        reel_shift: config.reel_shift().cloned(),
        symbol_drops: config.symbol_drops().cloned(),
    }
}

pub(crate) fn reel_shift_description(shift: &grid_effects::ReelShift) -> String {
    let reels = shift
        .reels
        .iter()
        .map(|reel| (reel + 1).to_string())
        .collect::<Vec<_>>();
    format!(
        "Reel shift with marker {} on reels {}. Score the initial grid and score again if a reel moves.",
        shift.marker,
        reels.join(", "),
    )
}

pub(crate) fn symbol_drops_description(drops: &grid_effects::SymbolDrops) -> String {
    let values: Vec<_> = drops
        .values
        .iter()
        .map(|(symbol, amount)| format!("{symbol} {}", multiple(*amount)))
        .collect();
    let leave = if drops.only_when_collected() {
        "only when collected"
    } else {
        "always"
    };
    format!(
        "Symbol drops with collector {}. Values {}. Value symbols leave {leave}. \
         A run with the same first three tiles pays only what it adds.",
        drops.collector,
        values.join(", "),
    )
}

/// A value in wager multiples, such as `2×` or `0.5×`.
fn multiple(amount: Amount) -> String {
    let fraction = format!("{:06}", amount.0 % 1_000_000);
    let fraction = fraction.trim_end_matches('0');
    let point = if fraction.is_empty() { "" } else { "." };
    format!("{}{point}{fraction}×", amount.0 / 1_000_000)
}

/// The listed steps as the reports print them, such as `×1, ×2, ×5`.
/// The condition shown after a guarded action's selection.
pub(crate) fn marker_condition(marker: Option<&str>) -> String {
    marker.map_or_else(String::new, |marker| {
        format!(", times visible {marker} on the starting grid")
    })
}

pub(crate) fn cascade_multiplier_steps(multipliers: &[u32]) -> String {
    multipliers
        .iter()
        .map(|factor| format!("×{factor}"))
        .collect::<Vec<_>>()
        .join(", ")
}

fn extract_feature(config: &FeatureConfig) -> FeatureSpec {
    let behavior = match &config.behavior {
        FeatureBehavior::Additive {
            initial_spins,
            retrigger_threshold,
            retrigger_spins,
            multiplier,
        } => FeatureBehaviorSpec::Additive {
            initial_spins: *initial_spins,
            retrigger_threshold: *retrigger_threshold,
            retrigger_spins: *retrigger_spins,
            multiplier: *multiplier,
        },
        FeatureBehavior::Reset {
            initial_spins,
            carry_trigger_holds,
            full_grid_bonus,
            multiplier,
        } => FeatureBehaviorSpec::Reset {
            initial_spins: *initial_spins,
            carry_trigger_holds: *carry_trigger_holds,
            full_grid_bonus: *full_grid_bonus,
            full_grid_bonus_multiple: full_grid_bonus
                .map(|bonus| format_wager_multiple(u128::from(bonus.0))),
            multiplier: *multiplier,
        },
        FeatureBehavior::SymbolConversion {
            sources,
            destination,
        } => FeatureBehaviorSpec::SymbolConversion {
            initial_spins: config.behavior.initial_spins(),
            stage_markers: emotiona_contract::composed::CONVERSION_STAGE_MARKERS,
            stage_spins: emotiona_contract::composed::CONVERSION_STAGE_SPINS,
            sources: sources.clone(),
            destination: destination.clone(),
        },
    };
    FeatureSpec {
        mode_id: config.mode_id.clone(),
        priority: config.priority,
        trigger: config.trigger.clone(),
        behavior,
    }
}

fn extract_paytable(
    mode_id: &str,
    symbols: &[String],
    awards: &[Award],
    win_rules: Option<&WinRules>,
    features: &[FeatureSpec],
) -> Vec<PaytableRow> {
    let wild_set: BTreeSet<&str> = win_rules
        .into_iter()
        .flat_map(|r| r.wilds().iter().map(|w| w.symbol_id.as_str()))
        .collect();
    let mult_set: BTreeSet<&str> = win_rules
        .into_iter()
        .flat_map(|r| r.multipliers().iter().map(|m| m.symbol_id.as_str()))
        .collect();
    let trigger_set: BTreeSet<&str> = features
        .iter()
        .filter(|f| f.mode_id == mode_id || f.trigger.from.iter().any(|src| src == mode_id))
        .map(|f| f.trigger.symbol_id.as_str())
        .collect();

    let mut payouts_by_symbol: BTreeMap<&str, BTreeMap<usize, PaytableAmount>> = BTreeMap::new();
    for award in awards {
        payouts_by_symbol
            .entry(award.symbol_id.as_str())
            .or_default()
            .insert(
                award.count,
                PaytableAmount {
                    amount: award.amount,
                    multiple: format_wager_multiple(u128::from(award.amount.0)),
                },
            );
    }

    symbols
        .iter()
        .map(|symbol_id| {
            let mut roles = Vec::new();
            if wild_set.contains(symbol_id.as_str()) {
                roles.push(SymbolRole::Wild);
            }
            if mult_set.contains(symbol_id.as_str()) {
                roles.push(SymbolRole::Multiplier);
            }
            if trigger_set.contains(symbol_id.as_str()) {
                roles.push(SymbolRole::Trigger);
            }
            PaytableRow {
                symbol_id: symbol_id.clone(),
                roles,
                payouts: payouts_by_symbol
                    .remove(symbol_id.as_str())
                    .unwrap_or_default(),
            }
        })
        .collect()
}

fn extract_lines(lines: &[ComposedLine]) -> Vec<PaylineSpec> {
    lines
        .iter()
        .map(|line| PaylineSpec {
            id: line.id.clone(),
            rows: line.rows.clone(),
        })
        .collect()
}

fn compare_section<T: PartialEq>(base: &T, feature: &T) -> SectionInheritance {
    if base == feature {
        SectionInheritance::Inherited
    } else {
        SectionInheritance::Overridden
    }
}

fn compare_grid_effects(
    base: Option<&grid_effects::Config>,
    feature: Option<&grid_effects::Config>,
) -> Option<SectionInheritance> {
    match (base, feature) {
        (None, None) => None,
        (Some(_), None) => Some(SectionInheritance::Disabled),
        (Some(b), Some(f)) if b == f => Some(SectionInheritance::Inherited),
        (Some(_), Some(_)) | (None, Some(_)) => Some(SectionInheritance::Overridden),
    }
}

fn build_composed_mode(
    mode: &ComposedModeDefinition,
    is_base: bool,
    inheritance: ModeInheritance,
    features: &[FeatureSpec],
    include_reel_strips: bool,
) -> ModeSpec {
    ModeSpec {
        mode_id: mode.mode_id.clone(),
        is_base,
        inheritance,
        symbols: mode.symbols.clone(),
        source: extract_source(&mode.symbols, &mode.source, include_reel_strips),
        paytable: extract_paytable(
            &mode.mode_id,
            &mode.symbols,
            &mode.awards,
            Some(&mode.win_rules),
            features,
        ),
        lines: extract_lines(&mode.lines),
        win_rules: Some(extract_win_rules(&mode.win_rules)),
        grid_effects: mode.grid_effects.as_ref().map(extract_grid_effects),
    }
}

pub(crate) fn extract_geometry(
    snapshot: &ResolvedSnapshot,
    include_reel_strips: bool,
) -> ExtractedGeometry {
    if let Some(composed) = snapshot.composed() {
        let dimensions = composed.dimensions;
        let layout = composed
            .layout
            .as_ref()
            .map(|l| LayoutSpec::from_layout(dimensions, l));
        let features: Vec<FeatureSpec> = composed.features.iter().map(extract_feature).collect();

        let base = &composed.base;
        // What a feature inherits, which is not everything the base spin has.
        let inheritable_grid_effects = composed.feature_base_grid_effects();
        let base_inheritance = ModeInheritance {
            symbols: SectionInheritance::Base,
            source: SectionInheritance::Base,
            lines: SectionInheritance::Base,
            awards: SectionInheritance::Base,
            win_rules: SectionInheritance::Base,
            grid_effects: base.grid_effects.as_ref().map(|_| SectionInheritance::Base),
        };
        let mut modes = Vec::with_capacity(1 + composed.features.len());
        modes.push(build_composed_mode(
            base,
            true,
            base_inheritance,
            &features,
            include_reel_strips,
        ));

        for feature in &composed.features {
            if let Some(feat_mode) = composed.mode(&feature.mode_id) {
                let inheritance = ModeInheritance {
                    symbols: compare_section(&base.symbols, &feat_mode.symbols),
                    source: compare_section(&base.source, &feat_mode.source),
                    lines: compare_section(&base.lines, &feat_mode.lines),
                    awards: compare_section(&base.awards, &feat_mode.awards),
                    win_rules: compare_section(&base.win_rules, &feat_mode.win_rules),
                    grid_effects: compare_grid_effects(
                        inheritable_grid_effects.as_ref(),
                        feat_mode.grid_effects.as_ref(),
                    ),
                };
                modes.push(build_composed_mode(
                    feat_mode,
                    false,
                    inheritance,
                    &features,
                    include_reel_strips,
                ));
            }
        }

        return ExtractedGeometry {
            dimensions,
            layout,
            modes,
            features,
        };
    }

    // Legacy evaluators v1, v3, v4, v5, v6, v7
    let dimensions = DEFAULT_DIMENSIONS;
    let base_def = &snapshot.snapshot().definition;
    let base_source = definition_source(base_def);
    let base_lines = definition_lines(base_def);
    let win_rules = snapshot.win_rules();
    let grid_effects = snapshot.grid_effects();
    let layout = win_rules
        .and_then(win_rules::WinRules::layout)
        .map(|l| LayoutSpec::from_layout(dimensions, l));

    let features: Vec<FeatureSpec> = snapshot
        .free_spins()
        .map(|fs| {
            let cfg = &fs.config;
            FeatureSpec {
                mode_id: cfg.mode_id.clone(),
                priority: 0,
                trigger: FeatureTrigger {
                    symbol_id: cfg.symbol_id.clone(),
                    from: vec![base_def.mode_id.clone()],
                    entry_threshold: cfg.entry_threshold,
                    timing: TriggerTiming::Initial,
                },
                behavior: FeatureBehaviorSpec::Additive {
                    initial_spins: cfg.initial_spins,
                    retrigger_threshold: cfg.retrigger_threshold,
                    retrigger_spins: cfg.retrigger_spins,
                    multiplier: MultiplierConfig {
                        initial: cfg.initial_multiplier,
                        increment: cfg.multiplier_increment,
                        step_on: StepOn::Spin,
                        reset_per_spin: false,
                        multiply_coins: false,
                    },
                },
            }
        })
        .into_iter()
        .collect();

    let base_mode = ModeSpec {
        mode_id: base_def.mode_id.clone(),
        is_base: true,
        inheritance: ModeInheritance {
            symbols: SectionInheritance::Base,
            source: SectionInheritance::Base,
            lines: SectionInheritance::Base,
            awards: SectionInheritance::Base,
            win_rules: SectionInheritance::Base,
            grid_effects: grid_effects.map(|_| SectionInheritance::Base),
        },
        symbols: base_def.symbols.clone(),
        source: extract_source(&base_def.symbols, &base_source, include_reel_strips),
        paytable: extract_paytable(
            &base_def.mode_id,
            &base_def.symbols,
            &base_def.awards,
            win_rules,
            &features,
        ),
        lines: extract_lines(&base_lines),
        win_rules: win_rules.map(extract_win_rules),
        grid_effects: grid_effects.map(extract_grid_effects),
    };

    let mut modes = vec![base_mode];

    if let Some(fs) = snapshot.free_spins() {
        let feat_def = &fs.definition;
        let feat_source = definition_source(feat_def);
        let feat_lines = definition_lines(feat_def);
        let inheritance = ModeInheritance {
            symbols: compare_section(&base_def.symbols, &feat_def.symbols),
            source: compare_section(&base_source, &feat_source),
            lines: compare_section(&base_lines, &feat_lines),
            awards: compare_section(&base_def.awards, &feat_def.awards),
            // v5 free_spins always shares base WinRules and has no grid_effects.
            win_rules: SectionInheritance::Inherited,
            grid_effects: None,
        };
        modes.push(ModeSpec {
            mode_id: feat_def.mode_id.clone(),
            is_base: false,
            inheritance,
            symbols: feat_def.symbols.clone(),
            source: extract_source(&feat_def.symbols, &feat_source, include_reel_strips),
            paytable: extract_paytable(
                &feat_def.mode_id,
                &feat_def.symbols,
                &feat_def.awards,
                win_rules,
                &features,
            ),
            lines: extract_lines(&feat_lines),
            win_rules: win_rules.map(extract_win_rules),
            grid_effects: None,
        });
    }

    ExtractedGeometry {
        dimensions,
        layout,
        modes,
        features,
    }
}
