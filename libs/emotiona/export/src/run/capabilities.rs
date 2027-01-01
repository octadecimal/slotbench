use crate::{invalid, require};
use emotiona_contract::{
    free_spins, grid_effects, independent, lines,
    resolution::ResolvedSnapshot,
    round::{Event, Payload, Variable},
    win_rules,
};
use serde::{Deserialize, Serialize};
use std::io;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum EventCapability {
    FeatureTransitions,
    ScopedVariables,
    TopologyWinRules,
    GridTransformations,
    LockedCoins,
    AlternateWager,
    RoundCounter,
    ScaledCollect,
    ReelShift,
    SymbolDrops,
    SymbolConversion,
}

/// Event capabilities a seeded archive must declare for this resolved snapshot.
pub fn required_event_capabilities(
    snapshot: &ResolvedSnapshot,
) -> io::Result<Vec<EventCapability>> {
    use EventCapability::*;
    if let Some(composed) = snapshot.composed() {
        let mut capabilities = Vec::new();
        if composed.has_features() {
            capabilities.push(FeatureTransitions);
            capabilities.push(ScopedVariables);
        } else if composed.has_round_counter() || composed.has_cascade_multipliers() {
            capabilities.push(ScopedVariables);
        }
        if composed.has_topology() {
            capabilities.push(TopologyWinRules);
        }
        if composed.has_grid_effects() || composed.has_symbol_conversion() {
            capabilities.push(GridTransformations);
        }
        if composed.has_locked_coins() {
            capabilities.push(LockedCoins);
        }
        if composed.wager_mode.is_some() {
            capabilities.push(AlternateWager);
        }
        if composed.has_round_counter() {
            capabilities.push(RoundCounter);
        }
        if composed.has_marker_collect() {
            capabilities.push(ScaledCollect);
        }
        if composed.reel_shift().is_some() {
            capabilities.push(ReelShift);
        }
        if composed.symbol_drops().is_some() {
            capabilities.push(SymbolDrops);
        }
        if composed.has_symbol_conversion() {
            capabilities.push(SymbolConversion);
        }
        return Ok(capabilities);
    }
    Ok(match snapshot.snapshot().evaluator_version {
        lines::LINES_EVALUATOR_VERSION
        | independent::EVALUATOR_VERSION
        | win_rules::EVALUATOR_VERSION => Vec::new(),
        free_spins::EVALUATOR_VERSION => vec![FeatureTransitions, ScopedVariables],
        win_rules::TOPOLOGY_EVALUATOR_VERSION => vec![TopologyWinRules],
        // Grid effects can run with either kind of win-rule layout.
        grid_effects::EVALUATOR_VERSION => vec![TopologyWinRules, GridTransformations],
        _ => {
            return Err(invalid(
                "evaluator is unsupported by the seeded archive event contract",
            ));
        }
    })
}

pub(crate) fn check_events(capabilities: &[EventCapability], events: &[Event]) -> io::Result<()> {
    use EventCapability::*;
    for event in events {
        match &event.payload {
            Payload::FeatureEntered | Payload::FeatureExited => {
                require(
                    capabilities.contains(&FeatureTransitions),
                    "event requires an undeclared capability",
                )?;
            }
            Payload::VariableSet { id, value, .. } => {
                require(
                    capabilities.contains(&ScopedVariables),
                    "event requires an undeclared capability",
                )?;
                let conversion = id == "conversion-progress"
                    || (id == "counter-mode" && *value == Variable::Text("symbol-conversion"));
                require(
                    !conversion || capabilities.contains(&SymbolConversion),
                    "event requires an undeclared capability",
                )?;
            }
            Payload::GridTransformed(change) => {
                require(
                    capabilities.contains(&GridTransformations),
                    "event requires an undeclared capability",
                )?;
                // Symbol drop operations carry counts and reel moves of their
                // own, so they need their capability in place of the two below.
                if change.operation == "symbol-convert" {
                    require(
                        capabilities.contains(&SymbolConversion),
                        "event requires an undeclared capability",
                    )?;
                }
                let drop = matches!(change.operation, "symbol-leave" | "symbol-fall");
                if drop {
                    require(
                        capabilities.contains(&SymbolDrops),
                        "event requires an undeclared capability",
                    )?;
                }
                if !drop && (change.subtotal.is_some() || change.marker_count.is_some()) {
                    require(
                        capabilities.contains(&ScaledCollect),
                        "event requires an undeclared capability",
                    )?;
                }
                if !drop && (change.operation == "reel-shift" || !change.reel_moves.is_empty()) {
                    require(
                        capabilities.contains(&ReelShift),
                        "event requires an undeclared capability",
                    )?;
                }
                if !change.locked_values.is_empty()
                    || matches!(change.operation, "lock" | "carry-lock")
                {
                    require(
                        capabilities.contains(&LockedCoins),
                        "event requires an undeclared capability",
                    )?;
                }
            }
            Payload::GridRevealed { locked_values, .. }
            | Payload::CellsRevealed { locked_values, .. } => {
                if !locked_values.is_empty() {
                    require(
                        capabilities.contains(&LockedCoins),
                        "event requires an undeclared capability",
                    )?;
                }
            }
            Payload::RoundStarted {
                wager_mode,
                entry_counter,
                ..
            } => {
                if wager_mode.is_some() {
                    require(
                        capabilities.contains(&AlternateWager),
                        "event requires an undeclared capability",
                    )?;
                }
                if entry_counter.is_some() {
                    require(
                        capabilities.contains(&RoundCounter),
                        "event requires an undeclared capability",
                    )?;
                }
            }
            Payload::SpinStarted
            | Payload::Drawn { .. }
            | Payload::WinRulesEvaluated { .. }
            | Payload::AwardApplied { .. }
            | Payload::RoundCompleted { .. } => {}
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use emotiona_contract::{Amount, maximum_return::RoundAward, round::Scope};

    #[test]
    fn conversion_variables_need_their_capability() {
        use EventCapability::*;
        for (id, value) in [
            ("conversion-progress", Variable::Counter(0)),
            ("counter-mode", Variable::Text("symbol-conversion")),
        ] {
            let event = Event {
                sequence: 0,
                mode_path: vec!["base".into(), "free".into()],
                delta: Amount(0),
                running_total: RoundAward(0),
                payload: Payload::VariableSet {
                    scope: Scope::Feature,
                    id: id.into(),
                    previous: None,
                    value,
                },
            };
            let events = std::slice::from_ref(&event);
            assert!(check_events(&[ScopedVariables], events).is_err(), "{id}");
            assert!(check_events(&[ScopedVariables, SymbolConversion], events).is_ok());
        }
    }
}
