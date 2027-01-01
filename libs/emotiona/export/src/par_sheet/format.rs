//! Shared deterministic formatting helpers for PAR sheet renderers.

use std::collections::BTreeSet;

use emotiona_contract::{
    Amount, Share,
    composed::{BASE_WAGER, HoldScope, MultiplierConfig, StepOn, TriggerTiming, WagerMode},
    feasibility::{CoverageScope, PayoutStatus},
    generation::RetentionPolicy,
    grid_effects,
    maximum_return::{PolicyKind, RoundAward},
    win_rules,
};

use crate::EventCapability;

use super::{
    DistributionSummary, NaturalDistribution, ParSheet, ParSheetScope, PaytableRow,
    SectionInheritance, SymbolRole, VerificationEligibility,
    stats::{format_wager_multiple, share_to_f64},
};

/// Canonical em-dash placeholder for absent `Option` metrics in human-readable formats.
pub(crate) const ABSENT: &str = "—";

/// Normalize `-0.0` to `+0.0` so signed zero never leaks into formatted output.
pub(crate) fn clean_f64(value: f64) -> f64 {
    if value == 0.0 { 0.0 } else { value }
}

pub(crate) fn format_f64(value: f64, decimals: usize) -> String {
    format!("{:.decimals$}", clean_f64(value))
}

pub(crate) fn format_opt_f64(value: Option<f64>, decimals: usize) -> String {
    match value {
        Some(v) => format_f64(v, decimals),
        None => ABSENT.to_owned(),
    }
}

pub(crate) fn format_percent(share: &Share) -> String {
    format!("{:.4}%", clean_f64(share_to_f64(share) * 100.0))
}

pub(crate) fn format_opt_percent(share: Option<&Share>) -> String {
    match share {
        Some(s) => format_percent(s),
        None => ABSENT.to_owned(),
    }
}

pub(crate) fn format_percent_number(share: &Share) -> String {
    format!("{:.6}", clean_f64(share_to_f64(share) * 100.0))
}

pub(crate) fn format_decimal_share(share: &Share, decimals: usize) -> String {
    format_f64(share_to_f64(share), decimals)
}

pub(crate) fn format_share_ratio(share: &Share) -> String {
    format!("{}/{}", share.numerator(), share.denominator())
}

pub(crate) fn format_share_multiple(share: &Share) -> String {
    format!("{:.4}×", clean_f64(share_to_f64(share)))
}

pub(crate) fn format_opt_share_multiple_with_unit(share: Option<&Share>, alt_cost: bool) -> String {
    match share {
        Some(s) if alt_cost => format!("{:.4}× cost", clean_f64(share_to_f64(s))),
        Some(s) => format_share_multiple(s),
        None => ABSENT.to_owned(),
    }
}

pub(crate) fn has_alternate_cost(sheet: &ParSheet) -> bool {
    sheet.metadata.wager.is_some_and(|w| w != BASE_WAGER)
}

pub(crate) fn with_base_unit(multiple: &str, alt_cost: bool) -> String {
    if alt_cost {
        format!("{multiple} base")
    } else {
        multiple.to_owned()
    }
}

pub(crate) fn wager_mode_kind_label(mode: &WagerMode) -> &'static str {
    match mode {
        WagerMode::AnteBet { .. } => "ante-bet",
        WagerMode::BuyBonus { .. } => "buy-bonus",
    }
}

pub(crate) fn format_wager_mode_display(mode: &WagerMode) -> String {
    match mode {
        WagerMode::AnteBet { id, cost } => {
            format!("Ante Bet ({id}, {} base)", format_amount_multiple(*cost))
        }
        WagerMode::BuyBonus {
            id,
            cost,
            feature_mode_id,
        } => format!(
            "Buy Bonus ({id}, {} base → {feature_mode_id})",
            format_amount_multiple(*cost)
        ),
    }
}

pub(crate) fn format_one_in(one_in: Option<&Share>) -> String {
    match one_in {
        Some(s) => format!("1 in {:.2}", clean_f64(share_to_f64(s))),
        None => ABSENT.to_owned(),
    }
}

pub(crate) fn format_award_multiple(award: RoundAward) -> String {
    format_wager_multiple(award.0)
}

pub(crate) fn format_amount_multiple(amount: Amount) -> String {
    format_wager_multiple(u128::from(amount.0))
}

pub(crate) fn scope_code(scope: ParSheetScope) -> &'static str {
    match scope {
        ParSheetScope::DraftSpec => "draft-spec",
        ParSheetScope::VerifiedRun => "verified-run",
        ParSheetScope::DevelopmentRun => "development-run",
    }
}

pub(crate) fn scope_label(scope: ParSheetScope) -> &'static str {
    match scope {
        ParSheetScope::DraftSpec => "Draft Math Spec — unverified",
        ParSheetScope::VerifiedRun => "Verified Run",
        ParSheetScope::DevelopmentRun => "Development Run",
    }
}

pub(crate) fn eligibility_code(eligibility: VerificationEligibility) -> &'static str {
    match eligibility {
        VerificationEligibility::Verified => "verified",
        VerificationEligibility::Development => "development",
        VerificationEligibility::Blocked => "blocked",
    }
}

pub(crate) fn eligibility_label(eligibility: VerificationEligibility) -> &'static str {
    match eligibility {
        VerificationEligibility::Verified => "Verified",
        VerificationEligibility::Development => "Development",
        VerificationEligibility::Blocked => "Blocked",
    }
}

pub(crate) fn inheritance_label(state: SectionInheritance) -> &'static str {
    match state {
        SectionInheritance::Base => "base",
        SectionInheritance::Inherited => "inherited",
        SectionInheritance::Overridden => "overridden",
        SectionInheritance::Disabled => "disabled",
    }
}

pub(crate) fn symbol_role_label(role: SymbolRole) -> &'static str {
    match role {
        SymbolRole::Wild => "wild",
        SymbolRole::Multiplier => "multiplier",
        SymbolRole::Trigger => "trigger",
    }
}

pub(crate) fn policy_kind_label(kind: PolicyKind) -> &'static str {
    match kind {
        PolicyKind::CappedContinuation => "capped-continuation",
        PolicyKind::NaturalLimit => "natural-limit",
        PolicyKind::PoolExclusion => "pool-exclusion",
    }
}

pub(crate) fn retention_policy_label(policy: RetentionPolicy) -> &'static str {
    match policy {
        RetentionPolicy::GlobalLimit => "global-limit",
        RetentionPolicy::PerBucket => "per-bucket",
    }
}

pub(crate) fn coverage_scope_label(scope: CoverageScope) -> &'static str {
    match scope {
        CoverageScope::Exact => "exact",
        CoverageScope::Remainder => "remainder",
        CoverageScope::WholeRange => "whole-range",
    }
}

pub(crate) fn payout_status_label(status: PayoutStatus) -> &'static str {
    match status {
        PayoutStatus::Reachable => "reachable",
        PayoutStatus::Impossible => "impossible",
        PayoutStatus::Unsearched => "unsearched",
        PayoutStatus::Exhausted => "exhausted",
    }
}

pub(crate) fn event_capability_label(capability: EventCapability) -> &'static str {
    match capability {
        EventCapability::FeatureTransitions => "feature-transitions",
        EventCapability::ScopedVariables => "scoped-variables",
        EventCapability::TopologyWinRules => "topology-win-rules",
        EventCapability::GridTransformations => "grid-transformations",
        EventCapability::LockedCoins => "locked-coins",
        EventCapability::AlternateWager => "alternate-wager",
        EventCapability::RoundCounter => "round-counter",
        EventCapability::ScaledCollect => "scaled-collect",
        EventCapability::ReelShift => "reel-shift",
        EventCapability::SymbolDrops => "symbol-drops",
        EventCapability::SymbolConversion => "symbol-conversion",
    }
}

pub(crate) fn trigger_timing_label(timing: TriggerTiming) -> &'static str {
    match timing {
        TriggerTiming::Initial => "initial",
        TriggerTiming::Settled => "settled",
        TriggerTiming::Accumulated => "accumulated",
    }
}

pub(crate) fn step_on_label(step_on: StepOn) -> &'static str {
    match step_on {
        StepOn::Spin => "spin",
        StepOn::Cascade => "cascade",
    }
}

pub(crate) fn hold_scope_label(scope: HoldScope) -> &'static str {
    match scope {
        HoldScope::Spin => "spin",
        HoldScope::Feature => "feature",
    }
}

pub(crate) fn repeat_label(repeat: grid_effects::Repeat) -> &'static str {
    match repeat {
        grid_effects::Repeat::None => "none",
        grid_effects::Repeat::Cascade => "cascade",
        grid_effects::Repeat::Respin => "respin",
    }
}

pub(crate) fn action_kind_label(kind: grid_effects::ActionKind) -> &'static str {
    match kind {
        grid_effects::ActionKind::Mystery => "mystery",
        grid_effects::ActionKind::Expand => "expand",
        grid_effects::ActionKind::Hold => "hold",
        grid_effects::ActionKind::Collect => "collect",
        grid_effects::ActionKind::Lock => "lock",
        grid_effects::ActionKind::Remove => "remove",
        grid_effects::ActionKind::Refill => "refill",
    }
}

pub(crate) fn selection_label(selection: &grid_effects::Selection) -> String {
    match selection {
        grid_effects::Selection::All => "all".to_owned(),
        grid_effects::Selection::Symbol { id } => format!("symbol:{id}"),
        grid_effects::Selection::Position { column, row } => {
            format!("position:({column},{row})")
        }
        grid_effects::Selection::Random => "random".to_owned(),
    }
}

pub(crate) fn between_label(between: win_rules::Between) -> &'static str {
    match between {
        win_rules::Between::Sum => "sum",
        win_rules::Between::Highest => "highest",
        win_rules::Between::Priority => "priority",
    }
}

pub(crate) fn stack_label(stack: win_rules::Stack) -> &'static str {
    match stack {
        win_rules::Stack::Highest => "highest",
        win_rules::Stack::AdditiveBonus => "additive-bonus",
        win_rules::Stack::Product => "product",
    }
}

pub(crate) fn rule_kind_label(kind: win_rules::Kind) -> &'static str {
    match kind {
        win_rules::Kind::Line => "line",
        win_rules::Kind::Scatter => "scatter",
        win_rules::Kind::Count => "count",
        win_rules::Kind::Ways => "ways",
        win_rules::Kind::Pattern => "pattern",
        win_rules::Kind::Cluster => "cluster",
    }
}

pub(crate) fn direction_label(direction: win_rules::Direction) -> &'static str {
    match direction {
        win_rules::Direction::LeftToRight => "left-to-right",
        win_rules::Direction::RightToLeft => "right-to-left",
        win_rules::Direction::Both => "both",
    }
}

pub(crate) fn within_label(within: win_rules::Within) -> &'static str {
    match within {
        win_rules::Within::HighestPerPath => "highest-per-path",
        win_rules::Within::Highest => "highest",
        win_rules::Within::Sum => "sum",
    }
}

pub(crate) fn mult_scope_label(scope: win_rules::Scope) -> &'static str {
    match scope {
        win_rules::Scope::Match => "match",
        win_rules::Scope::Substitution => "substitution",
        win_rules::Scope::Grid => "grid",
    }
}

pub(crate) fn adjacency_label(adjacency: win_rules::Adjacency) -> &'static str {
    match adjacency {
        win_rules::Adjacency::Orthogonal => "orthogonal",
        win_rules::Adjacency::Diagonal => "diagonal",
    }
}

pub(crate) fn format_mode_path(path: &[String]) -> String {
    path.join(" -> ")
}

pub(crate) fn format_multiplier_config(config: &MultiplierConfig) -> String {
    let mut parts = vec![format!("{}× start", config.initial)];
    if config.increment > 0 {
        parts.push(format!(
            "+{}× per {}",
            config.increment,
            step_on_label(config.step_on)
        ));
    } else {
        parts.push("fixed".to_owned());
    }
    if config.reset_per_spin {
        parts.push("resets per spin".to_owned());
    }
    if config.multiply_coins {
        parts.push("multiplies coins".to_owned());
    }
    parts.join(", ")
}

pub(crate) fn format_natural_status_note(natural: &NaturalDistribution) -> String {
    match natural {
        NaturalDistribution::Enumerated {
            combinations,
            clipped_at_cap,
            uncapped_maximum,
            ..
        } => {
            let cap_note = if *clipped_at_cap {
                "clipped at cap"
            } else {
                "unclipped"
            };
            match uncapped_maximum {
                Some(max) => format!(
                    "Enumerated ({combinations} combinations, {cap_note}, uncapped max {})",
                    format_award_multiple(*max)
                ),
                None => format!("Enumerated ({combinations} combinations, {cap_note})"),
            }
        }
        NaturalDistribution::MultiSpin { evaluator_version } => format!(
            "Multi-spin evaluator (v{evaluator_version}); single-spin natural enumeration does not apply"
        ),
        NaturalDistribution::CombinationLimitExceeded {
            combinations,
            limit,
        } => format!(
            "Not enumerated ({combinations} combinations exceeds enumeration limit {limit})"
        ),
        NaturalDistribution::UnsupportedEvaluator { evaluator_version } => {
            format!(
                "Not enumerated (evaluator v{evaluator_version} does not support exact natural enumeration)"
            )
        }
    }
}

/// Ordered list of all available distributions in a [`ParSheet`] for comparison tables.
pub(crate) fn active_distributions(
    sheet: &ParSheet,
) -> Vec<(&'static str, &'static str, &DistributionSummary)> {
    let mut list = Vec::with_capacity(3);
    if let NaturalDistribution::Enumerated { summary, .. } = &sheet.natural {
        list.push(("natural", "Natural", summary.as_ref()));
    }
    if let Some(planned) = &sheet.planned {
        list.push(("planned", "Planned", planned));
    }
    if let Some(final_pool) = &sheet.final_pool {
        list.push(("final-pool", "Final Pool", final_pool));
    }
    list
}

/// Distinct match counts across a mode's paytable rows, sorted ascending.
pub(crate) fn paytable_counts(paytable: &[PaytableRow]) -> Vec<usize> {
    let mut counts = BTreeSet::new();
    for row in paytable {
        for &count in row.payouts.keys() {
            counts.insert(count);
        }
    }
    counts.into_iter().collect()
}

pub(crate) fn format_rows_tuple(rows: &[usize]) -> String {
    rows.iter()
        .map(usize::to_string)
        .collect::<Vec<_>>()
        .join(", ")
}

pub(crate) fn format_inactive_cells(cells: &[[usize; 2]]) -> String {
    if cells.is_empty() {
        return "none".to_owned();
    }
    cells
        .iter()
        .map(|[col, row]| format!("({col},{row})"))
        .collect::<Vec<_>>()
        .join(", ")
}

pub(crate) fn format_patterns_summary(patterns: &[Vec<[usize; 2]>]) -> String {
    patterns
        .iter()
        .map(|pattern| {
            let coords = pattern
                .iter()
                .map(|[c, r]| format!("({c},{r})"))
                .collect::<Vec<_>>()
                .join("-");
            format!("[{coords}]")
        })
        .collect::<Vec<_>>()
        .join("; ")
}

/// Describe artwork without its payload, such as `image/png · 16×16 px · 155 bytes`.
pub(super) fn asset_summary(asset: &crate::visual_kit::ParSheetAsset) -> String {
    format!(
        "{} · {}×{} px · {} bytes",
        asset.mime_type, asset.width, asset.height, asset.bytes
    )
}
