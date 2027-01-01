use emotiona_contract::{
    Amount,
    composed::{
        EVALUATOR_VERSION as COMPOSED_VERSION, ForcedComposedOptions, HoldScope, MAX_STEPS_V8,
        fast_outcome, fast_outcome_with_draws, forced_composed_round,
    },
    feasibility::{NaturalSupport, inspect_support},
    maximum_return::FastRoundOutcome,
    resolution::{ResolvedSnapshot, read_canonical_lines, resolve_lines},
    round::{
        Completion, GeneratedRound, Payload, RoundError, Rules, Scope, Variable,
        play_resolved_round,
    },
    stream::Seed,
};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    time::Instant,
};

fn seed_from_u64(n: u64) -> Seed {
    let mut seed = [0_u8; 32];
    seed[24..].copy_from_slice(&n.to_be_bytes());
    seed
}

fn line_win_rules() -> Value {
    json!({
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
            "symbols": [],
            "awards": []
        }]
    })
}

/// Independent event-only frame reconstructor. Uses ONLY the recorded `Event` slice
/// and `dimensions` (zero access to `ResolvedSnapshot` or engine state) to verify
/// that every spin's grid, `spin` vs. `feature` holds, variables, multipliers,
/// and credits rebuild deterministically and consistently.
fn reconstruct_and_verify_from_events_only(round: &GeneratedRound) {
    let dims = round
        .dimensions()
        .expect("v8 round must declare explicit dimensions");
    let events = round.events();
    assert!(events.len() >= 2, "round must have start and completion");

    match &events[0].payload {
        Payload::RoundStarted {
            dimensions,
            wager_mode,
            entry_counter: _,
        } => {
            assert_eq!(*dimensions, Some(dims));
            assert_eq!(*wager_mode, None);
        }
        other => panic!("expected RoundStarted first, got {other:?}"),
    }

    let mut mode_path: Vec<String> = events[0].mode_path.clone();
    assert_eq!(mode_path.len(), 1);

    let mut grid: Option<Vec<Vec<Option<String>>>> = None;
    let mut held: BTreeMap<[usize; 2], HoldScope> = BTreeMap::new();
    let mut held_symbols: BTreeMap<[usize; 2], Option<String>> = BTreeMap::new();
    let mut round_vars: HashMap<String, Variable> = HashMap::new();
    let mut feature_vars: Vec<HashMap<String, Variable>> = Vec::new();
    let mut spin_vars: Option<HashMap<String, Variable>> = None;

    let mut pending_draws: Vec<usize> = Vec::new();
    let mut pending_win_credits: HashMap<String, u64> = HashMap::new();
    let mut pending_collect_credit: Option<(String, u64)> = None;
    let mut seen_award_ids: HashSet<String> = HashSet::new();
    let mut running_total = 0_u128;
    let mut raw_award = 0_u128;

    for (idx, event) in events.iter().enumerate() {
        assert_eq!(event.sequence, idx, "event sequence mismatch");

        if matches!(event.payload, Payload::FeatureEntered) {
            let entering = event
                .mode_path
                .last()
                .expect("FeatureEntered has mode")
                .clone();
            mode_path.push(entering);
            feature_vars.push(HashMap::new());
            spin_vars = None;
        }
        assert_eq!(
            event.mode_path, mode_path,
            "mode_path mismatch at seq {idx}"
        );

        match &event.payload {
            Payload::RoundStarted { .. } => assert_eq!(idx, 0),
            Payload::SpinStarted => {
                spin_vars = Some(HashMap::new());
                // Spin-scoped holds clear at the start of every new spin; feature holds persist.
                held.retain(|_, scope| *scope == HoldScope::Feature);
                held_symbols.retain(|pos, _| held.contains_key(pos));
                pending_draws.clear();
                pending_win_credits.clear();
                pending_collect_credit = None;
            }
            Payload::Drawn { value, bound, .. } => {
                assert!(*value < *bound, "draw out of range at seq {idx}");
                pending_draws.push(idx);
            }
            Payload::GridRevealed {
                stops,
                columns,
                held_cells,
                locked_values,
            } => {
                assert_eq!(stops.len(), dims.reels);
                assert_eq!(columns.len(), dims.reels);
                assert!(columns.iter().all(|c| c.len() == dims.rows));
                assert_eq!(pending_draws.len(), dims.reels);
                assert!(locked_values.is_empty());
                let recorded_held: BTreeMap<[usize; 2], HoldScope> = held_cells
                    .iter()
                    .map(|hc| (hc.position, hc.scope))
                    .collect();
                assert_eq!(
                    recorded_held, held,
                    "reveal held_cells disagree with reconstructed holds at seq {idx}"
                );
                // Every feature-held cell must preserve its pinned symbol across reveals.
                for (&[col, row], pinned) in &held_symbols {
                    assert_eq!(
                        &columns[col][row], pinned,
                        "feature-held cell [{col},{row}] changed on cyclic reveal at seq {idx}"
                    );
                }
                grid = Some(columns.clone());
                pending_draws.clear();
            }
            Payload::CellsRevealed {
                columns,
                held_cells,
                locked_values,
            } => {
                assert_eq!(columns.len(), dims.reels);
                assert!(columns.iter().all(|c| c.len() == dims.rows));
                assert!(locked_values.is_empty());
                let recorded_held: BTreeMap<[usize; 2], HoldScope> = held_cells
                    .iter()
                    .map(|hc| (hc.position, hc.scope))
                    .collect();
                assert_eq!(
                    recorded_held, held,
                    "cells reveal held_cells disagree with reconstructed holds at seq {idx}"
                );
                // Independent reveal must draw ONLY for active unheld cells.
                let active_unheld_count = dims
                    .positions()
                    .filter(|&pos @ [c, r]| columns[c][r].is_some() && !held.contains_key(&pos))
                    .count();
                assert_eq!(
                    pending_draws.len(),
                    active_unheld_count,
                    "independent reveal draw count must equal active unheld cells at seq {idx}"
                );
                for (&[col, row], pinned) in &held_symbols {
                    assert_eq!(
                        &columns[col][row], pinned,
                        "feature-held cell [{col},{row}] changed on independent reveal at seq {idx}"
                    );
                }
                grid = Some(columns.clone());
                pending_draws.clear();
            }
            Payload::GridTransformed(change) => {
                assert_eq!(
                    pending_draws, change.draw_sequences,
                    "transform draw_sequences mismatch at seq {idx}"
                );
                pending_draws.clear();
                let current_grid = grid.as_ref().expect("grid must exist before transform");
                assert_eq!(
                    current_grid, &change.before,
                    "transform before grid mismatch at seq {idx}"
                );
                // Every previously held cell must remain held with the same symbol.
                for (&pos @ [col, row], &scope) in &held {
                    assert_eq!(
                        change.after[col][row], current_grid[col][row],
                        "held cell {pos:?} changed during {} at seq {idx}",
                        change.operation
                    );
                    assert!(
                        change
                            .held_cells
                            .iter()
                            .any(|hc| hc.position == pos && hc.scope == scope),
                        "held cell {pos:?} lost scope {scope:?} at seq {idx}"
                    );
                }
                let expected_changed: Vec<[usize; 2]> = dims
                    .positions()
                    .filter(|&[c, r]| change.before[c][r] != change.after[c][r])
                    .collect();
                assert_eq!(
                    change.positions, expected_changed,
                    "changed positions mismatch at seq {idx}"
                );
                held = change
                    .held_cells
                    .iter()
                    .map(|hc| (hc.position, hc.scope))
                    .collect();
                let held_pos_from_cells: Vec<[usize; 2]> =
                    change.held_cells.iter().map(|hc| hc.position).collect();
                assert_eq!(change.held, held_pos_from_cells);
                held_symbols = held
                    .keys()
                    .map(|&pos @ [c, r]| (pos, change.after[c][r].clone()))
                    .collect();
                if change.collected.0 > 0 {
                    pending_collect_credit =
                        Some((format!("grid-{idx}.collection"), change.collected.0));
                }
                grid = Some(change.after.clone());
            }
            Payload::WinRulesEvaluated { candidates } => {
                assert!(pending_draws.is_empty());
                pending_win_credits.clear();
                let current_mult = feature_vars
                    .last()
                    .and_then(|vars| match vars.get("current-multiplier") {
                        Some(Variable::Counter(v)) => Some(*v),
                        _ => None,
                    })
                    .unwrap_or(1);
                for cand in candidates {
                    if cand.accepted() {
                        let expected = cand.amount.0 * u64::from(current_mult);
                        pending_win_credits.insert(cand.id.clone(), expected);
                    }
                }
            }
            Payload::VariableSet {
                scope,
                id,
                previous,
                value,
            } => {
                let map = match scope {
                    Scope::Round => &mut round_vars,
                    Scope::Feature => feature_vars.last_mut().expect("active feature scope"),
                    Scope::Spin => spin_vars.as_mut().expect("active spin scope"),
                };
                assert_eq!(
                    map.get(id).copied(),
                    *previous,
                    "variable {id} previous mismatch at seq {idx}"
                );
                map.insert(id.clone(), *value);
            }
            Payload::FeatureEntered => {}
            Payload::FeatureExited => {
                assert!(mode_path.len() > 1);
                mode_path.pop();
                feature_vars.pop();
                spin_vars = None;
                held.clear();
                held_symbols.clear();
            }
            Payload::AwardApplied { id, requested } => {
                assert!(seen_award_ids.insert(id.clone()), "duplicate award id {id}");
                if let Some(expected_amt) = pending_win_credits.remove(id) {
                    assert_eq!(
                        requested.0, expected_amt,
                        "win credit {id} disagrees with candidate * current-multiplier"
                    );
                } else if let Some((col_id, col_amt)) = pending_collect_credit.take() {
                    assert_eq!(id, &col_id, "unexpected collection credit id");
                    assert_eq!(requested.0, col_amt, "collection credit amount mismatch");
                } else {
                    panic!("unexplained AwardApplied {id} at seq {idx}");
                }
                raw_award += u128::from(requested.0);
            }
            Payload::RoundCompleted { reason } => {
                assert_eq!(idx, events.len() - 1);
                if *reason == Completion::Finished {
                    assert_eq!(mode_path.len(), 1);
                    assert!(pending_win_credits.is_empty());
                    assert!(pending_collect_credit.is_none());
                }
            }
        }

        running_total += u128::from(event.delta.0);
        assert_eq!(event.running_total.0, running_total);
    }

    assert_eq!(round.total().0, running_total);
    if let Some(mr) = round.maximum_return() {
        assert_eq!(mr.raw_award.0, raw_award);
        assert_eq!(mr.credited_award.0, running_total);
    }
}

fn outcome_from_round(round: &GeneratedRound) -> (FastRoundOutcome, u64) {
    let draws = round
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
    (outcome, draws)
}

fn assert_fast_matches_play(snapshot: &ResolvedSnapshot, seed: Seed, cap: Amount) {
    let rules = Rules {
        step_limit: MAX_STEPS_V8,
        cap: Some(cap),
    };
    let play_res = play_resolved_round(snapshot, seed, rules);
    let fast_res = fast_outcome_with_draws(snapshot, seed, cap);
    match (play_res, fast_res) {
        (Ok(round), Ok((fast, fast_draws))) => {
            let (expected, play_draws) = outcome_from_round(&round);
            assert_eq!(
                fast, expected,
                "outcome mismatch for seed {seed:?} cap {}",
                cap.0
            );
            assert_eq!(
                fast_draws, play_draws,
                "RNG draw count mismatch for seed {seed:?} cap {}",
                cap.0
            );
        }
        (Err(e1), Err(e2)) => assert_eq!(e1, e2),
        (p, f) => panic!("play vs fast mismatch: play={p:?}, fast={f:?}"),
    }
}

/// Fixture 1: Hand-calculated Free Spins + Cascades + per-cascade multiplier
/// (`resetPerSpin: false` and `resetPerSpin: true`), plus clean settle at cascade limit.
#[test]
fn hand_calculated_cascading_free_spins_multiplier_reset_false_and_true() {
    // Deterministic 5x3 game:
    // - Base strips are all ["sc"] (length 1) -> 15 scatters >= 3 -> triggers Free Spins!
    //   Base has no paytable award for "sc", so base pays 0.
    // - Free Spins has 2 initial spins, retriggerThreshold=15 (won't retrigger since strips are "a"),
    //   strips are all ["a"], middle payline pays 1_000_000 for 3x "a",
    //   gridEffects: repeat="cascade", limit=2, refill=[["a", 1]] (always refills "a"!).
    //   Each feature spin:
    //     Pass 0 (reveal): pays 1M * mult0 -> removes 3 winning cells -> cascade #1 refills "a" -> mult steps +1
    //     Pass 1 (cascade 1): pays 1M * mult1 -> removes 3 winning cells -> cascade #2 refills "a" -> mult steps +1
    //     Pass 2 (cascade 2): pays 1M * mult2 -> hits limit=2 -> settles CLEANLY (NO GridRepeatLimit!).
    //   Multiplier config: initial=1, increment=1, stepOn="cascade":
    //   - resetPerSpin = false:
    //       Spin 1: 1M*1 + 1M*2 + 1M*3 = 6M (multiplier stays at 3x!)
    //       Spin 2: 1M*3 + 1M*4 + 1M*5 = 12M
    //       Total = 18_000_000!
    //   - resetPerSpin = true:
    //       Spin 1: 1M*1 + 1M*2 + 1M*3 = 6M
    //       Spin 2 (resets to 1x!): 1M*1 + 1M*2 + 1M*3 = 6M
    //       Total = 12_000_000!
    for (reset_per_spin, expected_total, expected_mults) in [
        (false, 18_000_000_u128, vec![1_u32, 2, 3, 3, 4, 5]),
        (true, 12_000_000_u128, vec![1_u32, 2, 3, 1, 2, 3]),
    ] {
        let draft = json!({
            "version": 1,
            "evaluatorVersion": COMPOSED_VERSION,
            "streamVersion": 1,
            "id": "cascade-fs-mult",
            "modeId": "base",
            "dimensions": { "reels": 5, "rows": 3 },
            "modes": [
                {
                    "id": "base",
                    "symbols": ["a", "sc"],
                    "strips": [["sc"], ["sc"], ["sc"], ["sc"], ["sc"]],
                    "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
                    "awards": [{ "symbolId": "a", "count": 3, "amount": ["1"], "quantize": "exact" }],
                    "winRules": line_win_rules()
                },
                {
                    "id": "fs",
                    "parent": "base",
                    "strips": [["a"], ["a"], ["a"], ["a"], ["a"]],
                    "gridEffects": {
                        "repeat": "cascade",
                        "limit": 2,
                        "refill": [["a", 1]],
                        "actions": []
                    }
                }
            ],
            "features": [{
                "modeId": "fs",
                "priority": 10,
                "trigger": {
                    "symbolId": "sc",
                    "from": ["base"],
                    "entryThreshold": 3,
                    "timing": "initial"
                },
                "behavior": {
                    "kind": "additive",
                    "initialSpins": 2,
                    "retriggerThreshold": 15,
                    "retriggerSpins": 1,
                    "multiplier": {
                        "initial": 1,
                        "increment": 1,
                        "stepOn": "cascade",
                        "resetPerSpin": reset_per_spin,
                        "multiplyCoins": false
                    }
                }
            }]
        });

        let snapshot = resolve_lines(&draft.to_string()).unwrap();
        let round =
            play_resolved_round(&snapshot, seed_from_u64(1), snapshot.default_rules(None)).unwrap();
        assert_eq!(round.total().0, expected_total);
        reconstruct_and_verify_from_events_only(&round);

        // Verify exact award amounts match 1M * expected_mults in order!
        let awarded: Vec<u32> = round
            .events()
            .iter()
            .filter_map(|e| match &e.payload {
                Payload::AwardApplied { requested, .. } => Some((requested.0 / 1_000_000) as u32),
                _ => None,
            })
            .collect();
        assert_eq!(awarded, expected_mults);

        // Canonical math reopen produces byte-identical round JSON.
        let reopened = read_canonical_lines(snapshot.canonical_math()).unwrap();
        let replayed =
            play_resolved_round(&reopened, seed_from_u64(1), reopened.default_rules(None)).unwrap();
        assert_eq!(
            serde_json::to_vec(&round).unwrap(),
            serde_json::to_vec(&replayed).unwrap()
        );

        assert_fast_matches_play(&snapshot, seed_from_u64(1), Amount(100_000_000));
    }
}

/// Fixture 2: Immediate `collect` inside a feature with `multiplyCoins: true` vs `false`,
/// plus verification that `stepOn: "cascade"` does NOT increment on `respin`.
#[test]
fn hand_calculated_immediate_collect_multiply_coins_true_and_false() {
    // 2 feature spins, stepOn="spin", initial=2, increment=3 => Spin 1 runs at 2x, Spin 2 runs at 5x.
    // Feature strip is ["a", "a", "coin"] on reel 0 (always lands 1 coin on reel 0 in 3-row window),
    // and ["a"] on reels 1..4.
    // Wait: reel 0 has 1 coin at any stop (3-row window over length-3 strip ["a", "a", "coin"] contains
    // exactly 1 "coin" and 2 "a"s regardless of stop!).
    // Feature gridEffects: collect symbol "coin" with deterministic value 1_000_000.
    // Feature has line award: none for "a" (count 5 on middle line would depend on where "coin" lands,
    // so give "a" count 3 on a line using reels 1,2,3? Better: give Scatter rule for "b" that never lands,
    // OR give 5-of-a-kind on "a" so coin on reel 0 prevents line win and ONLY collect pays,
    // AND add a 1-of-a-kind count/scatter on "z" on reel 4 row 0 = 2_000_000 so BOTH win-rule AND collect pay!).
    // Let's make reel 0 = ["coin"], reels 1..3 = ["a"], reel 4 = ["z"] (length-1 strips -> 100% deterministic!):
    // - Reel 0 has 3 "coin" -> collect removes 3 coins @ 1M each = 3M base!
    // - Reel 4 has 3 "z" -> scatter rule 3x "z" pays 2M base!
    // - Spin 1 (mult = 2x):
    //     multiplyCoins=true:  collect = 3M * 2 = 6M, scatter = 2M * 2 = 4M -> Spin 1 = 10M
    //     multiplyCoins=false: collect = 3M * 1 = 3M, scatter = 2M * 2 = 4M -> Spin 1 = 7M
    // - Spin 2 (mult = 5x):
    //     multiplyCoins=true:  collect = 3M * 5 = 15M, scatter = 2M * 5 = 10M -> Spin 2 = 25M
    //     multiplyCoins=false: collect = 3M * 1 = 3M,  scatter = 2M * 5 = 10M -> Spin 2 = 13M
    // Total: multiplyCoins=true -> 35M; multiplyCoins=false -> 20M!
    for (multiply_coins, expected_total, expected_credits) in [
        (true, 35_000_000_u128, vec![6_u64, 4, 15, 10]),
        (false, 20_000_000_u128, vec![3_u64, 4, 3, 10]),
    ] {
        let draft = json!({
            "version": 1,
            "evaluatorVersion": COMPOSED_VERSION,
            "streamVersion": 1,
            "id": "collect-mult",
            "modeId": "base",
            "dimensions": { "reels": 5, "rows": 3 },
            "modes": [
                {
                    "id": "base",
                    "symbols": ["a", "coin", "sc", "z"],
                    "strips": [["sc"], ["sc"], ["sc"], ["sc"], ["sc"]],
                    "lines": [],
                    "awards": [],
                    "winRules": {
                        "between": "sum",
                        "stack": "highest",
                        "wilds": [],
                        "multipliers": [],
                        "rules": [{
                            "id": "z-scatter",
                            "kind": "scatter",
                            "direction": "left-to-right",
                            "minimum": 3,
                            "priority": 10,
                            "exclusive": false,
                            "overlap": true,
                            "within": "highest-per-path",
                            "symbols": ["z"],
                            "awards": [{ "count": 3, "amount": "2000000" }]
                        }]
                    }
                },
                {
                    "id": "fs",
                    "parent": "base",
                    "strips": [["coin"], ["a"], ["a"], ["a"], ["z"]],
                    "gridEffects": {
                        "repeat": "none",
                        "limit": 0,
                        "actions": [{
                            "id": "grab-coins",
                            "kind": "collect",
                            "select": { "kind": "symbol", "id": "coin" },
                            "values": [["1000000", 1]]
                        }]
                    }
                }
            ],
            "features": [{
                "modeId": "fs",
                "priority": 10,
                "trigger": {
                    "symbolId": "sc",
                    "from": ["base"],
                    "entryThreshold": 3,
                    "timing": "initial"
                },
                "behavior": {
                    "kind": "additive",
                    "initialSpins": 2,
                    "retriggerThreshold": 15,
                    "retriggerSpins": 1,
                    "multiplier": {
                        "initial": 2,
                        "increment": 3,
                        "stepOn": "spin",
                        "resetPerSpin": false,
                        "multiplyCoins": multiply_coins
                    }
                }
            }]
        });

        let snapshot = resolve_lines(&draft.to_string()).unwrap();
        let round =
            play_resolved_round(&snapshot, seed_from_u64(7), snapshot.default_rules(None)).unwrap();
        assert_eq!(round.total().0, expected_total);
        reconstruct_and_verify_from_events_only(&round);

        let credits: Vec<u64> = round
            .events()
            .iter()
            .filter_map(|e| match &e.payload {
                Payload::AwardApplied { requested, .. } => Some(requested.0 / 1_000_000),
                _ => None,
            })
            .collect();
        assert_eq!(credits, expected_credits);
        assert_fast_matches_play(&snapshot, seed_from_u64(7), Amount(100_000_000));
    }

    // Verify `stepOn: "cascade"` does NOT increment on `repeat: "respin"`.
    let respin_draft = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "respin-no-cascade-step",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "modes": [
            {
                "id": "base",
                "symbols": ["a", "sc"],
                "strips": [["sc"], ["sc"], ["sc"], ["sc"], ["sc"]],
                "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
                "awards": [{ "symbolId": "a", "count": 3, "amount": ["1"], "quantize": "exact" }],
                "winRules": line_win_rules()
            },
            {
                "id": "fs",
                "parent": "base",
                "strips": [["a"], ["a"], ["a"], ["a"], ["a"]],
                "gridEffects": {
                    "repeat": "respin",
                    "limit": 2,
                    "refill": [["a", 1]],
                    "actions": []
                }
            }
        ],
        "features": [{
            "modeId": "fs",
            "priority": 10,
            "trigger": {
                "symbolId": "sc",
                "from": ["base"],
                "entryThreshold": 3,
                "timing": "initial"
            },
            "behavior": {
                "kind": "additive",
                "initialSpins": 1,
                "retriggerThreshold": 15,
                "retriggerSpins": 1,
                "multiplier": {
                    "initial": 1,
                    "increment": 5,
                    "stepOn": "cascade",
                    "resetPerSpin": false,
                    "multiplyCoins": false
                }
            }
        }]
    });
    let r_snap = resolve_lines(&respin_draft.to_string()).unwrap();
    let r_round =
        play_resolved_round(&r_snap, seed_from_u64(1), r_snap.default_rules(None)).unwrap();
    // 1 initial eval + 2 respins = 3 evals, all at 1x (never incremented to 6x!) => 3_000_000!
    assert_eq!(r_round.total().0, 3_000_000);
    reconstruct_and_verify_from_events_only(&r_round);
    assert_fast_matches_play(&r_snap, seed_from_u64(1), Amount(100_000_000));
}

/// Fixture 3: Sticky Wild Free Spins (`repeat: "none"`, `scope: "feature"`),
/// testing BOTH cyclic reveals (always `reels` draws + feature-held overlay + inactive `None`)
/// AND independent reveals (draws ONLY active unheld cells, skipping held & inactive cells),
/// plus `spin` vs `feature` hold clearing across spins.
#[test]
fn hand_calculated_sticky_wild_free_spins_cyclic_and_independent_with_layout() {
    // 5x3 grid with 2 inactive cells: [0, 2] and [4, 0] (13 active cells).
    // Base has cyclic strips all ["sc"] -> triggers Free Spins (3 spins).
    // Feature has:
    //   - `hold` on "w" with `scope: "feature"` (persists across feature spins!)
    //   - `hold` on "b" with `scope: "spin"` (cleared on next spin reveal!)
    //   - `repeat: "none"`, `limit: 0`, NO `refill`!
    //   - Wild "w" substitutes for "a"; 3x "a" on middle line [1,1,1,1,1] pays 2M.
    for is_independent in [false, true] {
        let feat_mode = if is_independent {
            json!({
                "id": "sticky-fs",
                "parent": "base",
                "independentWeights": [["a", 2], ["b", 1], ["w", 2]],
                "gridEffects": {
                    "repeat": "none",
                    "limit": 0,
                    "actions": [
                        { "id": "sticky-w", "kind": "hold", "select": { "kind": "symbol", "id": "w" }, "scope": "feature" },
                        { "id": "temp-b", "kind": "hold", "select": { "kind": "symbol", "id": "b" }, "scope": "spin" }
                    ]
                }
            })
        } else {
            json!({
                "id": "sticky-fs",
                "parent": "base",
                "strips": [
                    ["w", "a", "b"],
                    ["a", "w", "b"],
                    ["b", "a", "w"],
                    ["a", "b", "a"],
                    ["b", "a", "b"]
                ],
                "gridEffects": {
                    "repeat": "none",
                    "limit": 0,
                    "actions": [
                        { "id": "sticky-w", "kind": "hold", "select": { "kind": "symbol", "id": "w" }, "scope": "feature" },
                        { "id": "temp-b", "kind": "hold", "select": { "kind": "symbol", "id": "b" }, "scope": "spin" }
                    ]
                }
            })
        };

        let draft = json!({
            "version": 1,
            "evaluatorVersion": COMPOSED_VERSION,
            "streamVersion": 1,
            "id": "sticky-wild-fs",
            "modeId": "base",
            "dimensions": { "reels": 5, "rows": 3 },
            "layout": { "heights": [3, 3, 3, 3, 3], "inactive": [[0, 2], [4, 0]] },
            "modes": [
                {
                    "id": "base",
                    "symbols": ["a", "b", "sc", "w"],
                    "strips": [["sc"], ["sc"], ["sc"], ["sc"], ["sc"]],
                    "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
                    "awards": [{ "symbolId": "a", "count": 3, "amount": ["2"], "quantize": "exact" }],
                    "winRules": {
                        "between": "sum",
                        "stack": "highest",
                        "wilds": [{ "symbolId": "w", "excludes": ["sc"], "ownPay": false }],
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
                            "symbols": [],
                            "awards": []
                        }]
                    }
                },
                feat_mode
            ],
            "features": [{
                "modeId": "sticky-fs",
                "priority": 10,
                "trigger": {
                    "symbolId": "sc",
                    "from": ["base"],
                    "entryThreshold": 3,
                    "timing": "initial"
                },
                "behavior": {
                    "kind": "additive",
                    "initialSpins": 4,
                    "retriggerThreshold": 13,
                    "retriggerSpins": 1,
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

        let snapshot = resolve_lines(&draft.to_string()).unwrap();
        let mut saw_feature_hold_on_reveal = false;
        let mut saw_reduced_independent_draws = false;
        for s in 0..10_u64 {
            let round =
                play_resolved_round(&snapshot, seed_from_u64(s), snapshot.default_rules(None))
                    .unwrap();
            reconstruct_and_verify_from_events_only(&round);
            assert_fast_matches_play(&snapshot, seed_from_u64(s), Amount(100_000_000));

            // Verify inactive cells [0, 2] and [4, 0] are ALWAYS None on every reveal.
            for event in round.events() {
                match &event.payload {
                    Payload::GridRevealed {
                        columns,
                        held_cells,
                        ..
                    } => {
                        assert_eq!(columns[0][2], None);
                        assert_eq!(columns[4][0], None);
                        if !held_cells.is_empty() {
                            assert!(held_cells.iter().all(|h| h.scope == HoldScope::Feature));
                            saw_feature_hold_on_reveal = true;
                        }
                    }
                    Payload::CellsRevealed {
                        columns,
                        held_cells,
                        ..
                    } => {
                        assert_eq!(columns[0][2], None);
                        assert_eq!(columns[4][0], None);
                        if !held_cells.is_empty() {
                            assert!(held_cells.iter().all(|h| h.scope == HoldScope::Feature));
                            saw_feature_hold_on_reveal = true;
                            saw_reduced_independent_draws = true;
                        }
                    }
                    _ => {}
                }
            }
        }
        assert!(
            saw_feature_hold_on_reveal,
            "expected feature-held wilds to carry onto subsequent spin reveals"
        );
        if is_independent {
            assert!(
                saw_reduced_independent_draws,
                "independent reveals must skip held cells"
            );
        }
    }
}

/// Fixture 4: Sticky-scatter non-infinite retrigger invariant across all 3 timings.
#[test]
fn hand_calculated_sticky_scatter_never_retriggers_infinitely() {
    // Base lands 15 "sc" -> enters Free Spins with 1 initial spin, retriggerThreshold=3, retriggerSpins=2.
    // Feature holds "sc" with `scope: "feature"`!
    // Feature strips:
    //   Reels 0..2: ["sc", "a", "a", "a"] -> wait: make it deterministic!
    //   Reel 0..2 have strip ["sc"]? Wait: if ALL reels always land "sc", spin 1 holds 3 cells on reels 0..2,
    //   leaving reels 3..4 as ["a"]!
    //   Look how clean this is:
    //   - Reels 0, 1, 2: strip ["sc"] (all 3 rows = "sc" -> 9 fresh "sc" on Spin 1!)
    //   - Reels 3, 4: strip ["a"] (0 "sc")
    //   Spin 1: start_feature_held = empty. 9 fresh "sc" land on reels 0..2 -> held with `scope: "feature"`.
    //           Count of non-spin_start_feature_held "sc" = 9 >= 3 -> RETRIGGERS ONCE (+2 spins -> remaining = 2)!
    //   Spin 2: start_feature_held = all 9 cells on reels 0..2. Reels 3..4 land "a" (0 new "sc").
    //           Count of non-spin_start_feature_held "sc" = 0 < 3 -> NO retrigger (remaining = 1)!
    //   Spin 3: same -> 0 new "sc" -> NO retrigger (remaining = 0) -> EXITS CLEANLY!
    //   Total feature spins played = 1 + 2 = 3 (NEVER infinite!).
    //   Every spin pays 2M for 3x "sc"? No, give 3x "a" scatter on reels 3..4 (6 "a" -> pays 1M per spin)
    //   => Total = 3_000_000!
    for timing in ["initial", "settled", "accumulated"] {
        let draft = json!({
            "version": 1,
            "evaluatorVersion": COMPOSED_VERSION,
            "streamVersion": 1,
            "id": format!("sticky-sc-{timing}"),
            "modeId": "base",
            "dimensions": { "reels": 5, "rows": 3 },
            "modes": [
                {
                    "id": "base",
                    "symbols": ["a", "sc"],
                    "strips": [["sc"], ["sc"], ["sc"], ["sc"], ["sc"]],
                    "lines": [],
                    "awards": [],
                    "winRules": {
                        "between": "sum",
                        "stack": "highest",
                        "wilds": [],
                        "multipliers": [],
                        "rules": [{
                            "id": "a-pay",
                            "kind": "scatter",
                            "direction": "left-to-right",
                            "minimum": 3,
                            "priority": 10,
                            "exclusive": false,
                            "overlap": true,
                            "within": "highest-per-path",
                            "symbols": ["a"],
                            "awards": [{ "count": 3, "amount": "1000000" }]
                        }]
                    }
                },
                {
                    "id": "sticky-sc-fs",
                    "parent": "base",
                    "strips": [["sc"], ["sc"], ["sc"], ["a"], ["a"]],
                    "gridEffects": {
                        "repeat": "none",
                        "limit": 0,
                        "actions": [{
                            "id": "hold-sc",
                            "kind": "hold",
                            "select": { "kind": "symbol", "id": "sc" },
                            "scope": "feature"
                        }]
                    }
                }
            ],
            "features": [{
                "modeId": "sticky-sc-fs",
                "priority": 10,
                "trigger": {
                    "symbolId": "sc",
                    "from": ["base"],
                    "entryThreshold": 3,
                    "timing": timing
                },
                "behavior": {
                    "kind": "additive",
                    "initialSpins": 1,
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
            }]
        });

        let snapshot = resolve_lines(&draft.to_string()).unwrap();
        let round = play_resolved_round(&snapshot, seed_from_u64(42), snapshot.default_rules(None))
            .unwrap();
        // Exactly 3 feature spins (1 initial + 1 retrigger of 2, NO further retriggers) => 3_000_000!
        assert_eq!(round.total().0, 3_000_000, "timing={timing}");
        let feature_spins = round
            .events()
            .iter()
            .filter(|e| matches!(e.payload, Payload::SpinStarted) && e.mode_path.len() == 2)
            .count();
        assert_eq!(feature_spins, 3, "timing={timing}");
        reconstruct_and_verify_from_events_only(&round);
        assert_fast_matches_play(&snapshot, seed_from_u64(42), Amount(100_000_000));
    }
}

/// Fixture 5: Simultaneous sibling triggers on one base spin (`(Reverse(priority), modeId)` order)
/// and `initial` vs `settled` vs `accumulated` trigger timing (verifying surviving cascade symbols
/// are NOT double-counted under `accumulated`!).
#[test]
fn hand_calculated_simultaneous_sibling_triggers_and_trigger_timings() {
    // Base grid:
    //   Reels 0..2: ["a"], Reel 3: ["s1"], Reel 4: ["s2"]
    //   - Initial reveal has: 9 "a", 3 "s1", 3 "s2".
    //   - Base gridEffects:
    //       action 0: mystery on symbol "s1" -> refills "s3" (so "s1" disappears after initial reveal!)
    //       repeat: "cascade", limit: 1, refill: [["s3", 1]]
    //   - Base win rule: 3x "a" on middle line [1,1,1,1,1] pays 1M (removes [0,1], [1,1], [2,1]).
    //   - After mystery: 3 "s1" became 3 "s3"! (s1 initial=3, settled=0; s3 initial=0, accumulated=3, settled=3).
    //   - After middle line win + cascade #1: 3 cells on reels 0..2 refill as "s3"!
    //     Now:
    //       "s1": initial=3, settled=0, accumulated=3  -> triggers feat_zeta (priority=10, timing="initial", threshold=3)
    //       "s2": initial=3 (survives cascade!), settled=3, accumulated=3 (NOT 6! surviving cells not double-counted!)
    //             -> triggers feat_alpha (priority=50, timing="settled", threshold=3)
    //             -> does NOT trigger feat_never (timing="accumulated", threshold=4 — proves no double-counting!)
    //       "s3": initial=0, settled=6, accumulated=6 (3 from mystery + 3 from cascade!)
    //             -> triggers feat_beta (priority=50, timing="accumulated", threshold=6)
    //
    // Expected sibling execution order:
    //   1. "alpha" (priority 50, modeId "alpha" < "beta") -> 1 spin paying 2M
    //   2. "beta"  (priority 50, modeId "beta")           -> 1 spin paying 3M
    //   3. "zeta"  (priority 10, modeId "zeta")           -> 1 spin paying 5M
    //   ("never" does NOT trigger!)
    // Base spin pays 1M on pass 0 (removes row 1 "a", row 0 "a" drops to row 1, row 0 refills "s3")
    // and 1M on pass 1 (dropped "a" on row 1 wins again; limit=1 stops cascade cleanly) => 2M base.
    // Total = 2M (base) + 2M (alpha) + 3M (beta) + 5M (zeta) = 12_000_000!
    let draft = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "siblings-and-timings",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "modes": [
            {
                "id": "base",
                "symbols": ["a", "p1", "p2", "p3", "s1", "s2", "s3"],
                "strips": [["a"], ["a"], ["a"], ["s1"], ["s2"]],
                "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
                "awards": [
                    { "symbolId": "a", "count": 3, "amount": ["1"], "quantize": "exact" },
                    { "symbolId": "p1", "count": 3, "amount": ["2"], "quantize": "exact" },
                    { "symbolId": "p2", "count": 3, "amount": ["3"], "quantize": "exact" },
                    { "symbolId": "p3", "count": 3, "amount": ["5"], "quantize": "exact" }
                ],
                "winRules": line_win_rules(),
                "gridEffects": {
                    "repeat": "cascade",
                    "limit": 1,
                    "refill": [["s3", 1]],
                    "actions": [{
                        "id": "morph-s1",
                        "kind": "mystery",
                        "select": { "kind": "symbol", "id": "s1" }
                    }]
                }
            },
            {
                "id": "alpha",
                "parent": "base",
                "strips": [["p1"], ["p1"], ["p1"], ["p1"], ["p1"]],
                "gridEffects": null
            },
            {
                "id": "beta",
                "parent": "base",
                "strips": [["p2"], ["p2"], ["p2"], ["p2"], ["p2"]],
                "gridEffects": null
            },
            {
                "id": "zeta",
                "parent": "base",
                "strips": [["p3"], ["p3"], ["p3"], ["p3"], ["p3"]],
                "gridEffects": null
            },
            {
                "id": "never",
                "parent": "base",
                "strips": [["p3"], ["p3"], ["p3"], ["p3"], ["p3"]],
                "gridEffects": null
            }
        ],
        "features": [
            {
                "modeId": "zeta",
                "priority": 10,
                "trigger": { "symbolId": "s1", "from": ["base"], "entryThreshold": 3, "timing": "initial" },
                "behavior": {
                    "kind": "additive",
                    "initialSpins": 1,
                    "retriggerThreshold": 15,
                    "retriggerSpins": 1,
                    "multiplier": { "initial": 1, "increment": 0, "stepOn": "spin", "resetPerSpin": false, "multiplyCoins": false }
                }
            },
            {
                "modeId": "beta",
                "priority": 50,
                "trigger": { "symbolId": "s3", "from": ["base"], "entryThreshold": 6, "timing": "accumulated" },
                "behavior": {
                    "kind": "additive",
                    "initialSpins": 1,
                    "retriggerThreshold": 15,
                    "retriggerSpins": 1,
                    "multiplier": { "initial": 1, "increment": 0, "stepOn": "spin", "resetPerSpin": false, "multiplyCoins": false }
                }
            },
            {
                "modeId": "alpha",
                "priority": 50,
                "trigger": { "symbolId": "s2", "from": ["base"], "entryThreshold": 3, "timing": "settled" },
                "behavior": {
                    "kind": "additive",
                    "initialSpins": 1,
                    "retriggerThreshold": 15,
                    "retriggerSpins": 1,
                    "multiplier": { "initial": 1, "increment": 0, "stepOn": "spin", "resetPerSpin": false, "multiplyCoins": false }
                }
            },
            {
                "modeId": "never",
                "priority": 99,
                "trigger": { "symbolId": "s2", "from": ["base"], "entryThreshold": 4, "timing": "accumulated" },
                "behavior": {
                    "kind": "additive",
                    "initialSpins": 1,
                    "retriggerThreshold": 15,
                    "retriggerSpins": 1,
                    "multiplier": { "initial": 1, "increment": 0, "stepOn": "spin", "resetPerSpin": false, "multiplyCoins": false }
                }
            }
        ]
    });

    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let round =
        play_resolved_round(&snapshot, seed_from_u64(5), snapshot.default_rules(None)).unwrap();
    assert_eq!(round.total().0, 12_000_000);
    reconstruct_and_verify_from_events_only(&round);

    let entered_modes: Vec<&str> = round
        .events()
        .iter()
        .filter(|e| matches!(e.payload, Payload::FeatureEntered))
        .map(|e| e.mode_path.last().unwrap().as_str())
        .collect();
    assert_eq!(entered_modes, vec!["alpha", "beta", "zeta"]);

    // Verify all 4 MaximumReturnPolicy modes against this exact sibling fixture with cap = 5_000_000!
    // Uncapped sequence of credits: 1M + 1M (base=2M) -> 2M (alpha, total 4M) -> 3M (beta, total 7M!) -> 5M (zeta, total 12M!).
    let cap = Amount(5_000_000);
    // 1. HardStop (None): hits cap during beta (2M + 2M + 1M clipped = 5M), NEVER enters zeta!
    let hard_round = play_resolved_round(
        &snapshot,
        seed_from_u64(5),
        snapshot.default_rules(Some(cap)),
    )
    .unwrap();
    assert_eq!(hard_round.total().0, 5_000_000);
    assert!(matches!(
        hard_round.events().last().unwrap().payload,
        Payload::RoundCompleted {
            reason: Completion::HardCap
        }
    ));
    let hard_entered: Vec<&str> = hard_round
        .events()
        .iter()
        .filter(|e| matches!(e.payload, Payload::FeatureEntered))
        .map(|e| e.mode_path.last().unwrap().as_str())
        .collect();
    assert_eq!(hard_entered, vec!["alpha", "beta"]);
    reconstruct_and_verify_from_events_only(&hard_round);
    assert_fast_matches_play(&snapshot, seed_from_u64(5), cap);

    // 2. CappedContinuation, 3. NaturalLimit, 4. PoolExclusion:
    for (kind, expected_raw, expected_credited, expected_eligible) in [
        ("capped-continuation", 12_000_000_u128, 5_000_000_u128, true),
        ("natural-limit", 12_000_000_u128, 12_000_000_u128, true),
        ("pool-exclusion", 12_000_000_u128, 12_000_000_u128, false),
    ] {
        let mut d = draft.clone();
        d["maximumReturnPolicy"] = json!({ "version": 1, "kind": kind });
        let snap = resolve_lines(&d.to_string()).unwrap();
        let r =
            play_resolved_round(&snap, seed_from_u64(5), snap.default_rules(Some(cap))).unwrap();
        let mr = r.maximum_return().expect("policy evidence");
        assert_eq!(mr.raw_award.0, expected_raw, "policy={kind}");
        assert_eq!(mr.credited_award.0, expected_credited, "policy={kind}");
        assert_eq!(mr.pool_eligible, expected_eligible, "policy={kind}");
        assert!(matches!(
            r.events().last().unwrap().payload,
            Payload::RoundCompleted {
                reason: Completion::Finished
            }
        ));
        reconstruct_and_verify_from_events_only(&r);
        assert_fast_matches_play(&snap, seed_from_u64(5), cap);
    }
}

/// Fixture 6: Forced scenario helpers (`forced_composed_round`), Reset rejection in Slice 2,
/// and `inspect_support` on multi-spin `v8` snapshots.
#[test]
fn forced_composed_helpers_reset_rejection_and_multi_spin_support() {
    let draft = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "forced-and-support",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "modes": [
            {
                "id": "base",
                "symbols": ["a", "b", "sc"],
                "strips": [["b"], ["b"], ["b"], ["b"], ["b"]],
                "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
                "awards": [{ "symbolId": "a", "count": 3, "amount": ["1"], "quantize": "exact" }],
                "winRules": line_win_rules()
            },
            {
                "id": "fs",
                "parent": "base",
                "strips": [["a"], ["a"], ["a"], ["a"], ["a"]]
            }
        ],
        "features": [{
            "modeId": "fs",
            "priority": 10,
            "trigger": { "symbolId": "sc", "from": ["base"], "entryThreshold": 3, "timing": "initial" },
            "behavior": {
                "kind": "additive",
                "initialSpins": 2,
                "retriggerThreshold": 3,
                "retriggerSpins": 3,
                "multiplier": {
                    "initial": 1,
                    "increment": 1,
                    "stepOn": "spin",
                    "resetPerSpin": false,
                    "multiplyCoins": false
                }
            }
        }]
    });
    let snapshot = resolve_lines(&draft.to_string()).unwrap();

    // Natural play lands all "b" -> 0 award, no feature entry.
    let natural =
        play_resolved_round(&snapshot, seed_from_u64(0), snapshot.default_rules(None)).unwrap();
    assert_eq!(natural.total().0, 0);

    // Forced base symbol = "sc" -> triggers Free Spins naturally via forced-grid!
    // 2 spins at 1x, 2x => 1M + 2M = 3M.
    let forced_grid = forced_composed_round(
        &snapshot,
        seed_from_u64(0),
        snapshot.default_rules(None),
        None,
        ForcedComposedOptions {
            forced_base_symbol: Some("sc".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(
        forced_grid.events().last().unwrap().running_total.0,
        3_000_000
    );
    assert!(forced_grid.events().iter().any(|e| {
        matches!(&e.payload, Payload::GridTransformed(t) if t.operation == "forced-grid")
    }));

    // Forced feature entry + forced final-spin retrigger:
    // 2 initial + 3 retriggered = 5 spins @ 1x, 2x, 3x, 4x, 5x => 15M!
    let forced_retrig = forced_composed_round(
        &snapshot,
        seed_from_u64(0),
        snapshot.default_rules(None),
        None,
        ForcedComposedOptions {
            forced_base_symbol: None,
            force_enter_features: vec!["fs".into()],
            force_final_spin_retrigger: true,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(
        forced_retrig.events().last().unwrap().running_total.0,
        15_000_000
    );

    // Invalid forced symbol / mode returns InvalidId.
    assert_eq!(
        forced_composed_round(
            &snapshot,
            seed_from_u64(0),
            snapshot.default_rules(None),
            None,
            ForcedComposedOptions {
                forced_base_symbol: Some("unknown".into()),
                ..Default::default()
            },
        )
        .err(),
        Some(RoundError::InvalidId)
    );
    assert_eq!(
        forced_composed_round(
            &snapshot,
            seed_from_u64(0),
            snapshot.default_rules(None),
            None,
            ForcedComposedOptions {
                force_enter_features: vec!["unknown".into()],
                ..Default::default()
            },
        )
        .err(),
        Some(RoundError::InvalidId)
    );

    // Multi-spin v8 works in inspect_support -> NaturalSupport::Seeded with MAX_STEPS_V8 rules!
    let evidence = inspect_support(
        &snapshot,
        Amount(50_000_000),
        1_000_000,
        &[seed_from_u64(1), seed_from_u64(2)],
        2,
    )
    .unwrap();
    assert_eq!(evidence.natural(), &NaturalSupport::Seeded);
    assert_eq!(evidence.identity().rules().step_limit, MAX_STEPS_V8);
    assert_eq!(evidence.replayed(Amount(0)), 2);

    // Reset feature executes end-to-end (matching fast_outcome bit-for-bit).
    let reset_draft = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "reset-supported-in-slice-3",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "modes": [
            {
                "id": "base",
                "symbols": ["a", "coin"],
                "strips": [["a"], ["a"], ["a"], ["a"], ["a"]],
                "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
                "awards": [{ "symbolId": "a", "count": 3, "amount": ["1"], "quantize": "exact" }],
                "winRules": line_win_rules()
            },
            {
                "id": "hold-spin",
                "parent": "base",
                "independentWeights": [["a", 7], ["coin", 3]],
                "gridEffects": {
                    "repeat": "none",
                    "limit": 0,
                    "actions": [{
                        "id": "lock-coins",
                        "kind": "lock",
                        "select": { "kind": "symbol", "id": "coin" },
                        "values": [["1000000", 1]]
                    }]
                }
            }
        ],
        "features": [{
            "modeId": "hold-spin",
            "priority": 10,
            "trigger": { "symbolId": "coin", "from": ["base"], "entryThreshold": 6, "timing": "settled" },
            "behavior": {
                "kind": "reset",
                "initialSpins": 3,
                "carryTriggerHolds": true,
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
    let reset_snap = resolve_lines(&reset_draft.to_string()).unwrap();
    let reset_round = play_resolved_round(
        &reset_snap,
        seed_from_u64(0),
        reset_snap.default_rules(None),
    )
    .unwrap();
    assert_eq!(reset_round.total().0, 1_000_000);
    assert_fast_matches_play(&reset_snap, seed_from_u64(0), Amount(10_000_000));
}

/// Fixture 7: `Expand` under `accumulated` timing counts only newly transformed cells (no double-count),
/// base-only 6x4 `v8` execution works end-to-end, and `StepLimit` parity holds between `play` and `fast_outcome`.
#[test]
fn expand_accumulated_base_only_6x4_and_step_limit_parity() {
    // 1. Expand on reel 0: strip ["sc", "a", "a"] -> initial reveal has 1 "sc" on reel 0 (and 0 elsewhere).
    //    Expand "sc" transforms the other 2 cells on reel 0 into "sc" -> accumulated = 1 + 2 = 3 (NOT 4!).
    //    - feat_hit (threshold=3, timing="accumulated") MUST trigger.
    //    - feat_miss (threshold=4, timing="accumulated") MUST NOT trigger (proves source cell wasn't double-counted).
    let expand_draft = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "expand-accumulated",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "modes": [
            {
                "id": "base",
                "symbols": ["a", "sc"],
                "strips": [["sc", "a", "a"], ["a"], ["a"], ["a"], ["a"]],
                "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
                "awards": [{ "symbolId": "a", "count": 3, "amount": ["1"], "quantize": "exact" }],
                "winRules": line_win_rules(),
                "gridEffects": {
                    "repeat": "none",
                    "limit": 0,
                    "actions": [{
                        "id": "exp-sc",
                        "kind": "expand",
                        "select": { "kind": "symbol", "id": "sc" }
                    }]
                }
            },
            {
                "id": "feat-hit",
                "parent": "base",
                "strips": [["a"], ["a"], ["a"], ["a"], ["a"]],
                "gridEffects": null
            },
            {
                "id": "feat-miss",
                "parent": "base",
                "strips": [["a"], ["a"], ["a"], ["a"], ["a"]],
                "gridEffects": null
            }
        ],
        "features": [
            {
                "modeId": "feat-hit",
                "priority": 10,
                "trigger": { "symbolId": "sc", "from": ["base"], "entryThreshold": 3, "timing": "accumulated" },
                "behavior": {
                    "kind": "additive",
                    "initialSpins": 1,
                    "retriggerThreshold": 15,
                    "retriggerSpins": 1,
                    "multiplier": { "initial": 2, "increment": 0, "stepOn": "spin", "resetPerSpin": false, "multiplyCoins": false }
                }
            },
            {
                "modeId": "feat-miss",
                "priority": 20,
                "trigger": { "symbolId": "sc", "from": ["base"], "entryThreshold": 4, "timing": "accumulated" },
                "behavior": {
                    "kind": "additive",
                    "initialSpins": 1,
                    "retriggerThreshold": 15,
                    "retriggerSpins": 1,
                    "multiplier": { "initial": 5, "increment": 0, "stepOn": "spin", "resetPerSpin": false, "multiplyCoins": false }
                }
            }
        ]
    });
    let exp_snap = resolve_lines(&expand_draft.to_string()).unwrap();
    let exp_round =
        play_resolved_round(&exp_snap, seed_from_u64(0), exp_snap.default_rules(None)).unwrap();
    // Base has 3 "sc" on reel 0 after expand so base middle line pays 0; only feat-hit triggers (1 spin * 2x = 2M).
    assert_eq!(exp_round.total().0, 2_000_000);
    reconstruct_and_verify_from_events_only(&exp_round);
    assert_fast_matches_play(&exp_snap, seed_from_u64(0), Amount(50_000_000));

    // 2. Base-only 6x4 with inactive cells (no features, no gridEffects).
    let base_6x4 = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "base-only-6x4",
        "modeId": "base",
        "dimensions": { "reels": 6, "rows": 4 },
        "layout": { "heights": [4, 4, 4, 4, 4, 4], "inactive": [[0, 3], [5, 0]] },
        "modes": [{
            "id": "base",
            "symbols": ["a", "b"],
            "independentWeights": [["a", 1], ["b", 1]],
            "lines": [],
            "awards": [],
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
                    "symbols": ["a"],
                    "awards": [{ "count": 3, "amount": "100000" }]
                }]
            }
        }]
    });
    let snap6 = resolve_lines(&base_6x4.to_string()).unwrap();
    for s in 0..20_u64 {
        let r = play_resolved_round(&snap6, seed_from_u64(s), snap6.default_rules(None)).unwrap();
        reconstruct_and_verify_from_events_only(&r);
        assert_fast_matches_play(&snap6, seed_from_u64(s), Amount(50_000_000));
    }

    // 3. StepLimit parity: guaranteed infinite retrigger exceeds MAX_STEPS_V8 (16_384) cleanly
    //    in both play_resolved_round and fast_outcome, and counts as unclassified in inspect_support.
    let step_limit_draft = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "step-limit-v8",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "modes": [
            {
                "id": "base",
                "symbols": ["sc"],
                "strips": [["sc"], ["sc"], ["sc"], ["sc"], ["sc"]],
                "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
                "awards": [],
                "winRules": line_win_rules()
            },
            {
                "id": "loop-fs",
                "parent": "base"
            }
        ],
        "features": [{
            "modeId": "loop-fs",
            "priority": 10,
            "trigger": { "symbolId": "sc", "from": ["base"], "entryThreshold": 3, "timing": "initial" },
            "behavior": {
                "kind": "additive",
                "initialSpins": 5,
                "retriggerThreshold": 3,
                "retriggerSpins": 5,
                "multiplier": { "initial": 1, "increment": 0, "stepOn": "spin", "resetPerSpin": false, "multiplyCoins": false }
            }
        }]
    });
    let loop_snap = resolve_lines(&step_limit_draft.to_string()).unwrap();
    assert_eq!(
        play_resolved_round(&loop_snap, seed_from_u64(0), loop_snap.default_rules(None)).err(),
        Some(RoundError::StepLimit)
    );
    assert_eq!(
        fast_outcome(&loop_snap, seed_from_u64(0), Amount(50_000_000)).err(),
        Some(RoundError::StepLimit)
    );
    let support = inspect_support(
        &loop_snap,
        Amount(50_000_000),
        1_000_000,
        &[seed_from_u64(0)],
        1,
    )
    .unwrap();
    assert_eq!(support.unclassified_attempts(), 1);
}

fn cascading_free_spins_5x3_draft() -> Value {
    json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "cascading-fs-5x3",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "modes": [
            {
                "id": "base",
                "symbols": ["a", "b", "c", "d", "sc", "w"],
                "strips": [
                    ["a", "b", "c", "d", "a", "b", "c", "sc", "w", "d", "a", "c"],
                    ["b", "c", "d", "a", "b", "w", "c", "d", "sc", "a", "b", "d"],
                    ["c", "d", "a", "b", "sc", "c", "d", "a", "w", "b", "c", "a"],
                    ["d", "a", "b", "c", "d", "w", "a", "b", "c", "sc", "d", "b"],
                    ["a", "c", "b", "d", "a", "c", "sc", "b", "w", "d", "a", "c"]
                ],
                "lines": [
                    { "id": "l0", "rows": [0, 0, 0, 0, 0] },
                    { "id": "l1", "rows": [1, 1, 1, 1, 1] },
                    { "id": "l2", "rows": [2, 2, 2, 2, 2] },
                    { "id": "l3", "rows": [0, 1, 2, 1, 0] },
                    { "id": "l4", "rows": [2, 1, 0, 1, 2] }
                ],
                "awards": [
                    { "symbolId": "a", "count": 3, "amount": ["0.5"], "quantize": "exact" },
                    { "symbolId": "a", "count": 4, "amount": ["1.5"], "quantize": "exact" },
                    { "symbolId": "a", "count": 5, "amount": ["5"], "quantize": "exact" },
                    { "symbolId": "b", "count": 3, "amount": ["0.4"], "quantize": "exact" },
                    { "symbolId": "b", "count": 4, "amount": ["1"], "quantize": "exact" },
                    { "symbolId": "b", "count": 5, "amount": ["3"], "quantize": "exact" },
                    { "symbolId": "c", "count": 3, "amount": ["0.25"], "quantize": "exact" },
                    { "symbolId": "c", "count": 4, "amount": ["0.75"], "quantize": "exact" },
                    { "symbolId": "c", "count": 5, "amount": ["2"], "quantize": "exact" }
                ],
                "winRules": {
                    "between": "sum",
                    "stack": "additive-bonus",
                    "wilds": [{ "symbolId": "w", "excludes": ["sc"], "ownPay": false }],
                    "multipliers": [{ "symbolId": "w", "factor": 2, "scope": "substitution" }],
                    "rules": [{
                        "id": "paylines",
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
                },
                "gridEffects": {
                    "repeat": "cascade",
                    "limit": 4,
                    "refill": [["a", 3], ["b", 3], ["c", 4], ["d", 4], ["sc", 1], ["w", 1]],
                    "actions": []
                }
            },
            {
                "id": "free-spins",
                "parent": "base",
                "strips": [
                    ["a", "b", "w", "c", "a", "sc", "b", "c"],
                    ["b", "w", "a", "c", "b", "a", "sc", "c"],
                    ["a", "c", "b", "w", "a", "sc", "c", "b"],
                    ["c", "a", "b", "w", "c", "a", "b", "sc"],
                    ["b", "a", "c", "w", "b", "sc", "a", "c"]
                ],
                "gridEffects": {
                    "repeat": "cascade",
                    "limit": 5,
                    "refill": [["a", 4], ["b", 3], ["c", 3], ["d", 2], ["sc", 1], ["w", 2]],
                    "actions": []
                }
            }
        ],
        "features": [{
            "modeId": "free-spins",
            "priority": 10,
            "trigger": {
                "symbolId": "sc",
                "from": ["base"],
                "entryThreshold": 3,
                "timing": "accumulated"
            },
            "behavior": {
                "kind": "additive",
                "initialSpins": 6,
                "retriggerThreshold": 3,
                "retriggerSpins": 3,
                "multiplier": {
                    "initial": 1,
                    "increment": 1,
                    "stepOn": "cascade",
                    "resetPerSpin": false,
                    "multiplyCoins": false
                }
            }
        }]
    })
}

/// Differential fuzzing across cyclic/independent, cascades, respins, sticky holds,
/// mystery/expand/collect/remove/refill/random, non-5x3 topology, Ways/Cluster/Pattern,
/// simultaneous sibling triggers, and ALL FOUR `MaximumReturnPolicy` modes!
#[test]
fn differential_fuzz_fast_outcome_matches_play_resolved_round() {
    // Suite 1: 5x3 Cascading Free Spins across all 4 cap policies (low cap 4M to force frequent cap crossings).
    let mut suite: Vec<(&str, Value, Amount, u64)> = Vec::new();
    let cascading = cascading_free_spins_5x3_draft();
    for policy in [
        None,
        Some("capped-continuation"),
        Some("natural-limit"),
        Some("pool-exclusion"),
    ] {
        let mut d = cascading.clone();
        if let Some(kind) = policy {
            d["maximumReturnPolicy"] = json!({ "version": 1, "kind": kind });
        }
        suite.push(("cascading-fs-5x3", d, Amount(4_000_000), 150));
    }

    // Suite 2: Independent + Sticky Holds + Mystery + Expand + Collect (multiplyCoins: true & false) + Remove + Refill + Random.
    let rich_actions = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "rich-actions",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "modes": [
            {
                "id": "base",
                "symbols": ["a", "b", "coin", "m", "sc", "w"],
                "independentWeights": [["a", 4], ["b", 4], ["coin", 2], ["m", 2], ["sc", 2], ["w", 1]],
                "lines": [
                    { "id": "top", "rows": [0, 0, 0, 0, 0] },
                    { "id": "mid", "rows": [1, 1, 1, 1, 1] },
                    { "id": "bot", "rows": [2, 2, 2, 2, 2] }
                ],
                "awards": [
                    { "symbolId": "a", "count": 3, "amount": ["1"], "quantize": "exact" },
                    { "symbolId": "b", "count": 3, "amount": ["1.5"], "quantize": "exact" }
                ],
                "winRules": {
                    "between": "highest",
                    "stack": "product",
                    "wilds": [{ "symbolId": "w", "excludes": ["sc", "coin"], "ownPay": false }],
                    "multipliers": [
                        { "symbolId": "w", "factor": 2, "scope": "match" },
                        { "symbolId": "b", "factor": 2, "scope": "grid" }
                    ],
                    "rules": [
                        {
                            "id": "paylines",
                            "kind": "line",
                            "direction": "both",
                            "minimum": 3,
                            "priority": 20,
                            "exclusive": false,
                            "overlap": true,
                            "within": "sum",
                            "symbols": [],
                            "awards": []
                        },
                        {
                            "id": "scatters",
                            "kind": "scatter",
                            "direction": "left-to-right",
                            "minimum": 3,
                            "priority": 10,
                            "exclusive": false,
                            "overlap": true,
                            "within": "highest",
                            "symbols": ["a", "sc"],
                            "awards": [
                                { "count": 3, "amount": "500000" },
                                { "count": 4, "amount": "1500000" }
                            ]
                        }
                    ]
                },
                "gridEffects": {
                    "repeat": "respin",
                    "limit": 2,
                    "refill": [["a", 3], ["b", 3], ["coin", 2], ["m", 1], ["sc", 2], ["w", 1]],
                    "actions": [
                        { "id": "mys", "kind": "mystery", "select": { "kind": "symbol", "id": "m" } },
                        { "id": "exp", "kind": "expand", "select": { "kind": "symbol", "id": "w" } },
                        { "id": "hld", "kind": "hold", "select": { "kind": "random" }, "scope": "spin" },
                        { "id": "col", "kind": "collect", "select": { "kind": "symbol", "id": "coin" }, "values": [["500000", 2], ["1500000", 1]] },
                        { "id": "rm", "kind": "remove", "select": { "kind": "position", "column": 4, "row": 2 } },
                        { "id": "ref", "kind": "refill", "select": { "kind": "all" } }
                    ]
                }
            },
            {
                "id": "fs-indep",
                "parent": "base",
                "gridEffects": {
                    "repeat": "cascade",
                    "limit": 3,
                    "refill": [["a", 4], ["b", 3], ["coin", 2], ["sc", 1], ["w", 2]],
                    "actions": [
                        { "id": "sticky-w", "kind": "hold", "select": { "kind": "symbol", "id": "w" }, "scope": "feature" },
                        { "id": "col-feat", "kind": "collect", "select": { "kind": "symbol", "id": "coin" }, "values": [["500000", 1], ["1000000", 2]] }
                    ]
                }
            }
        ],
        "features": [{
            "modeId": "fs-indep",
            "priority": 10,
            "trigger": { "symbolId": "sc", "from": ["base"], "entryThreshold": 3, "timing": "accumulated" },
            "behavior": {
                "kind": "additive",
                "initialSpins": 3,
                "retriggerThreshold": 3,
                "retriggerSpins": 2,
                "multiplier": {
                    "initial": 2,
                    "increment": 1,
                    "stepOn": "cascade",
                    "resetPerSpin": true,
                    "multiplyCoins": true
                }
            }
        }]
    });
    for policy in [None, Some("capped-continuation"), Some("pool-exclusion")] {
        let mut d = rich_actions.clone();
        if let Some(kind) = policy {
            d["maximumReturnPolicy"] = json!({ "version": 1, "kind": kind });
        }
        suite.push(("rich-actions-indep", d, Amount(5_000_000), 100));
    }

    // Suite 3: 6x4 Non-rectangular Layout + Collapsed Ways (Direction::Both, HighestPerPath & Highest) + Simultaneous Sibling Features.
    let ways_6x4_siblings = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "ways-6x4-siblings",
        "modeId": "base",
        "dimensions": { "reels": 6, "rows": 4 },
        "layout": { "heights": [3, 4, 4, 4, 4, 3], "inactive": [[2, 0], [3, 3]] },
        "modes": [
            {
                "id": "base",
                "symbols": ["a", "b", "s1", "s2", "w"],
                "strips": [
                    ["a", "b", "s1", "s2", "w", "a", "b"],
                    ["b", "a", "w", "s1", "s2", "b", "a"],
                    ["a", "s1", "b", "w", "s2", "a", "b"],
                    ["b", "s2", "a", "s1", "w", "b", "a"],
                    ["a", "b", "w", "s2", "s1", "a", "b"],
                    ["b", "a", "s1", "s2", "w", "b", "a"]
                ],
                "lines": [],
                "awards": [],
                "winRules": {
                    "between": "sum",
                    "stack": "highest",
                    "wilds": [{ "symbolId": "w", "excludes": ["s1", "s2"], "ownPay": false }],
                    "multipliers": [{ "symbolId": "w", "factor": 3, "scope": "match" }],
                    "rules": [{
                        "id": "ways-both",
                        "kind": "ways",
                        "direction": "both",
                        "minimum": 3,
                        "priority": 10,
                        "exclusive": false,
                        "overlap": true,
                        "within": "highest-per-path",
                        "symbols": ["a", "b"],
                        "awards": [
                            { "count": 3, "amount": "100000" },
                            { "count": 4, "amount": "250000" },
                            { "count": 5, "amount": "500000" },
                            { "count": 6, "amount": "1000000" }
                        ]
                    }]
                },
                "gridEffects": {
                    "repeat": "cascade",
                    "limit": 3,
                    "refill": [["a", 3], ["b", 3], ["s1", 2], ["s2", 2], ["w", 1]],
                    "actions": []
                }
            },
            {
                "id": "feat-hi",
                "parent": "base",
                "winRules": {
                    "between": "sum",
                    "stack": "highest",
                    "wilds": [{ "symbolId": "w", "excludes": ["s1", "s2"], "ownPay": false }],
                    "multipliers": [{ "symbolId": "w", "factor": 2, "scope": "substitution" }],
                    "rules": [{
                        "id": "ways-highest",
                        "kind": "ways",
                        "direction": "right-to-left",
                        "minimum": 3,
                        "priority": 10,
                        "exclusive": false,
                        "overlap": true,
                        "within": "highest",
                        "symbols": ["a", "b"],
                        "awards": [
                            { "count": 3, "amount": "200000" },
                            { "count": 4, "amount": "500000" }
                        ]
                    }]
                },
                "gridEffects": null
            },
            {
                "id": "feat-lo",
                "parent": "base",
                "independentWeights": [["a", 3], ["b", 3], ["s2", 1], ["w", 2]],
                "gridEffects": {
                    "repeat": "none",
                    "limit": 0,
                    "actions": [{
                        "id": "sticky-w",
                        "kind": "hold",
                        "select": { "kind": "symbol", "id": "w" },
                        "scope": "feature"
                    }]
                }
            }
        ],
        "features": [
            {
                "modeId": "feat-hi",
                "priority": 20,
                "trigger": { "symbolId": "s1", "from": ["base"], "entryThreshold": 3, "timing": "initial" },
                "behavior": {
                    "kind": "additive",
                    "initialSpins": 3,
                    "retriggerThreshold": 4,
                    "retriggerSpins": 2,
                    "multiplier": { "initial": 1, "increment": 1, "stepOn": "spin", "resetPerSpin": false, "multiplyCoins": false }
                }
            },
            {
                "modeId": "feat-lo",
                "priority": 10,
                "trigger": { "symbolId": "s2", "from": ["base"], "entryThreshold": 3, "timing": "settled" },
                "behavior": {
                    "kind": "additive",
                    "initialSpins": 3,
                    "retriggerThreshold": 4,
                    "retriggerSpins": 2,
                    "multiplier": { "initial": 2, "increment": 0, "stepOn": "spin", "resetPerSpin": false, "multiplyCoins": false }
                }
            }
        ],
        "maximumReturnPolicy": { "version": 1, "kind": "natural-limit" }
    });
    suite.push((
        "ways-6x4-siblings",
        ways_6x4_siblings,
        Amount(10_000_000),
        150,
    ));

    // Suite 4: Fallback path in FastWinRules (Cluster + Pattern + overlap: false).
    let cluster_fallback = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "cluster-fallback",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "modes": [
            {
                "id": "base",
                "symbols": ["a", "b", "sc"],
                "independentWeights": [["a", 5], ["b", 4], ["sc", 2]],
                "lines": [],
                "awards": [],
                "winRules": {
                    "between": "priority",
                    "stack": "highest",
                    "wilds": [],
                    "multipliers": [],
                    "rules": [
                        {
                            "id": "pat",
                            "kind": "pattern",
                            "direction": "left-to-right",
                            "minimum": 2,
                            "priority": 20,
                            "exclusive": false,
                            "overlap": false,
                            "within": "highest",
                            "symbols": ["a"],
                            "patterns": [[[0, 0], [0, 1]]],
                            "awards": [{ "count": 2, "amount": "500000" }]
                        },
                        {
                            "id": "clus",
                            "kind": "cluster",
                            "direction": "left-to-right",
                            "minimum": 4,
                            "priority": 10,
                            "exclusive": false,
                            "overlap": true,
                            "within": "highest-per-path",
                            "symbols": ["a", "b"],
                            "adjacency": "orthogonal",
                            "awards": [{ "count": 4, "amount": "1000000" }]
                        }
                    ]
                },
                "gridEffects": {
                    "repeat": "cascade",
                    "limit": 3,
                    "refill": [["a", 3], ["b", 3], ["sc", 1]],
                    "actions": []
                }
            },
            {
                "id": "clus-fs",
                "parent": "base",
                "gridEffects": {
                    "repeat": "cascade",
                    "limit": 3,
                    "refill": [["a", 4], ["b", 3], ["sc", 1]],
                    "actions": []
                }
            }
        ],
        "features": [{
            "modeId": "clus-fs",
            "priority": 10,
            "trigger": { "symbolId": "sc", "from": ["base"], "entryThreshold": 3, "timing": "settled" },
            "behavior": {
                "kind": "additive",
                "initialSpins": 3,
                "retriggerThreshold": 4,
                "retriggerSpins": 2,
                "multiplier": { "initial": 1, "increment": 1, "stepOn": "cascade", "resetPerSpin": false, "multiplyCoins": false }
            }
        }]
    });
    suite.push(("cluster-fallback", cluster_fallback, Amount(3_000_000), 100));

    for (label, draft, cap, count) in suite {
        let snapshot = resolve_lines(&draft.to_string()).unwrap_or_else(|e| {
            panic!("failed to resolve {label}: {e}");
        });
        let mut completed = 0_u64;
        for s in 0..count {
            let seed = seed_from_u64(s + 1000);
            assert_fast_matches_play(&snapshot, seed, cap);
            if s < 15 {
                match play_resolved_round(&snapshot, seed, snapshot.default_rules(Some(cap))) {
                    Ok(round) => {
                        completed += 1;
                        reconstruct_and_verify_from_events_only(&round);
                    }
                    Err(RoundError::StepLimit) => {}
                    Err(other) => panic!("unexpected error on {label}: {other:?}"),
                }
            }
        }
        assert!(
            completed > 0,
            "expected completed rounds in spot check for {label}"
        );
    }
}

/// Single-thread release throughput benchmark on 5x3 Cascading Free Spins.
/// Run with:
/// `cargo +1.97.1-x86_64-pc-windows-gnu test --release -p emotiona-contract --test suite bench_5x3_cascading_free_spins_throughput -- --ignored --nocapture`
#[test]
#[ignore]
fn bench_5x3_cascading_free_spins_throughput() {
    let draft = cascading_free_spins_5x3_draft();
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let cap = Amount(100_000_000);

    // Warm up compiled fast tables + CPU caches.
    for i in 0..5_000_u64 {
        let _ = fast_outcome(&snapshot, seed_from_u64(i), cap).unwrap();
    }

    let rounds = 200_000_u64;
    let start = Instant::now();
    let mut checksum = 0_u128;
    for i in 0..rounds {
        let out = fast_outcome(&snapshot, seed_from_u64(i + 10_000), cap).unwrap();
        checksum = checksum.wrapping_add(out.credited_award.0);
    }
    let elapsed = start.elapsed();
    let rps = rounds as f64 / elapsed.as_secs_f64();
    println!(
        "5x3 Cascading Free Spins fast_outcome: {rounds} rounds in {:.3}s = {:.0} rounds/sec (checksum={checksum})",
        elapsed.as_secs_f64(),
        rps
    );
    assert!(
        rps >= 100_000.0,
        "expected >= 100,000 rounds/sec, measured {rps:.0} rounds/sec"
    );
}

#[test]
fn fast_cumulative_weighted_table_matches_reference_engine_at_boundaries() {
    // 8 coin outcomes with weights summing to 4097 (> 4096) and GCD = 1 so WeightedTable uses
    // Cumulative binary search rather than Direct lookup.
    let weights: Vec<(u64, u32)> = (0..8)
        .map(|i| (((i as u64) + 1) * 1_000_000, if i == 7 { 513 } else { 512 }))
        .collect();
    let total_weight: u32 = weights.iter().map(|(_, w)| *w).sum();
    assert_eq!(total_weight, 4097);

    let mut cumulative_boundaries = std::collections::BTreeSet::new();
    let mut acc = 0_u32;
    for (_, w) in &weights[..weights.len() - 1] {
        acc += *w;
        cumulative_boundaries.insert(acc);
    }

    let coin_values: Vec<Value> = weights
        .iter()
        .map(|(amount, w)| json!([amount.to_string(), w]))
        .collect();

    let draft = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "fast-cumulative-boundary-parity",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "modes": [{
            "id": "base",
            "symbols": ["a"],
            "strips": [["a"], ["a"], ["a"], ["a"], ["a"]],
            "lines": [],
            "awards": [],
            "winRules": {
                "between": "sum",
                "stack": "highest",
                "wilds": [],
                "multipliers": [],
                "rules": [{
                    "id": "base-scatter",
                    "kind": "scatter",
                    "direction": "left-to-right",
                    "minimum": 15,
                    "priority": 10,
                    "exclusive": false,
                    "overlap": true,
                    "within": "highest",
                    "symbols": ["a"],
                    "awards": [{ "count": 15, "amount": "1000000" }]
                }]
            },
            "gridEffects": {
                "repeat": "none",
                "limit": 0,
                "actions": [{
                    "id": "coins",
                    "kind": "collect",
                    "select": { "kind": "all" },
                    "values": coin_values
                }]
            }
        }]
    });

    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let cap = Amount(1_000_000_000);
    let mut hit_exact_boundary = false;

    for s in 0..300_u64 {
        let seed = seed_from_u64(s);
        assert_fast_matches_play(&snapshot, seed, cap);
        if !hit_exact_boundary {
            let round =
                play_resolved_round(&snapshot, seed, snapshot.default_rules(Some(cap))).unwrap();
            for event in round.events() {
                if let Payload::Drawn { bound, value, .. } = event.payload
                    && bound == total_weight
                    && cumulative_boundaries.contains(&value)
                {
                    hit_exact_boundary = true;
                }
            }
        }
    }

    assert!(
        hit_exact_boundary,
        "test must exercise at least one exact cumulative boundary ticket"
    );
}

#[test]
fn pay_once_until_no_win_9th_fall_32_boundary_and_fast_parity() {
    // 3x1 grid where A always wins 1x on 3-of-a-kind and X never wins.
    // Using independent weights and refill weights we can test:
    // (a) 9th fall succeeds,
    // (b) losing grid after fall 32 settles cleanly,
    // (c) winning grid after fall 32 raises GridRepeatLimit BEFORE crediting that win or drawing again,
    // (d) HardStop terminates immediately before fall 32 even on endless refill,
    // (e) fast_outcome_with_draws matches play_resolved_round bit-for-bit across all 4 policies.
    let make_doc = |refill: Value, policy: Option<&str>| {
        let mut doc = json!({
            "version": 1,
            "evaluatorVersion": COMPOSED_VERSION,
            "streamVersion": 1,
            "id": "pay-once-until-no-win",
            "modeId": "base",
            "dimensions": { "reels": 3, "rows": 1 },
            "modes": [{
                "id": "base",
                "symbols": ["A", "X"],
                "strips": [["A"], ["A"], ["A"]],
                "lines": [],
                "awards": [],
                "winRules": {
                    "between": "sum",
                    "stack": "highest",
                    "wilds": [],
                    "multipliers": [],
                    "rules": [{
                        "id": "pay-a",
                        "kind": "ways",
                        "direction": "left-to-right",
                        "minimum": 3,
                        "priority": 10,
                        "exclusive": false,
                        "overlap": true,
                        "within": "sum",
                        "symbols": ["A"],
                        "awards": [{ "count": 3, "amount": "1000000" }],
                        "payOnce": true
                    }]
                },
                "gridEffects": {
                    "repeat": "cascade",
                    "limit": 32,
                    "untilNoWin": true,
                    "refill": refill,
                    "actions": []
                }
            }]
        });
        if let Some(kind) = policy {
            doc["maximumReturnPolicy"] = json!({ "version": 1, "kind": kind });
        }
        doc
    };

    // 1. Endless refill (100% A): hits fall 32 with a winning grid after fall 32 -> GridRepeatLimit!
    let endless = resolve_lines(&make_doc(json!([["A", 1]]), None).to_string())
        .expect("valid endless untilNoWin draft");
    let big_cap = Amount(100_000_000);
    let seed0 = seed_from_u64(0);
    assert_eq!(
        play_resolved_round(&endless, seed0, endless.default_rules(Some(big_cap))).unwrap_err(),
        RoundError::GridRepeatLimit,
        "win after fall 32 must raise GridRepeatLimit"
    );
    assert_eq!(
        fast_outcome_with_draws(&endless, seed0, big_cap).unwrap_err(),
        RoundError::GridRepeatLimit,
        "fast engine must raise matching GridRepeatLimit"
    );

    // 2. Crucial boundary: if cap == 33x (33_000_000) under HardStop on endless refill:
    // Falls 0..31 credit 32 wins (total 32x < 33x). Fall 32 produces a winning grid.
    // Because GridRepeatLimit MUST be raised BEFORE crediting the 33rd win (after fall 32),
    // this MUST return Err(RoundError::GridRepeatLimit), NOT Ok(HardCap at 33x)!
    let boundary_cap = Amount(33_000_000);
    assert_eq!(
        play_resolved_round(&endless, seed0, endless.default_rules(Some(boundary_cap)))
            .unwrap_err(),
        RoundError::GridRepeatLimit,
        "win after fall 32 must raise GridRepeatLimit BEFORE crediting that win (even if crediting would hit cap)"
    );
    assert_eq!(
        fast_outcome_with_draws(&endless, seed0, boundary_cap).unwrap_err(),
        RoundError::GridRepeatLimit,
        "fast engine must also raise GridRepeatLimit before crediting the 33rd win"
    );

    // 3. HardStop cap == 32x (32_000_000) on endless refill:
    // Eval 0..31 produces 32 wins (falls 1..31 happen; eval 31 credits the 32nd win -> hits 32x HardCap BEFORE fall 32!).
    let cap_32 = Amount(32_000_000);
    let capped_round =
        play_resolved_round(&endless, seed0, endless.default_rules(Some(cap_32))).unwrap();
    assert_eq!(capped_round.total().0, 32_000_000);
    assert!(matches!(
        capped_round.events().last().unwrap().payload,
        Payload::RoundCompleted {
            reason: Completion::HardCap
        }
    ));
    let (fast_capped, fast_draws) = fast_outcome_with_draws(&endless, seed0, cap_32).unwrap();
    assert_eq!(fast_capped.credited_award.0, 32_000_000);
    let play_draws = capped_round
        .events()
        .iter()
        .filter(|e| matches!(e.payload, Payload::Drawn { .. }))
        .count() as u64;
    assert_eq!(fast_draws, play_draws);

    // 4. High probability of A on refill so we observe >= 9 falls, exact 32 falls settling, AND > 32 GridRepeatLimit!
    // P(all 3 cells are A) = (98/100)^3 ≈ 0.9412; P(reach fall 32) ≈ 0.9412^32 ≈ 0.144; P(settle on fall 32) ≈ 0.0085.
    let stochastic = resolve_lines(&make_doc(json!([["A", 98], ["X", 2]]), None).to_string())
        .expect("valid stochastic untilNoWin draft");
    let mut saw_ninth_fall = false;
    let mut saw_exact_32_settle = false;
    let mut saw_repeat_limit = false;

    for s in 0..1_200_u64 {
        let seed = seed_from_u64(s);
        let play_res =
            play_resolved_round(&stochastic, seed, stochastic.default_rules(Some(big_cap)));
        let fast_res = fast_outcome_with_draws(&stochastic, seed, big_cap);
        match (play_res, fast_res) {
            (Ok(round), Ok((fast_out, fast_draws))) => {
                let cascades = round
                    .events()
                    .iter()
                    .filter(|e| matches!(&e.payload, Payload::GridTransformed(t) if t.operation == "cascade"))
                    .count();
                if cascades >= 9 {
                    saw_ninth_fall = true;
                }
                if cascades == 32 {
                    saw_exact_32_settle = true;
                    assert_eq!(round.total().0, 32_000_000);
                }
                let play_draws = round
                    .events()
                    .iter()
                    .filter(|e| matches!(e.payload, Payload::Drawn { .. }))
                    .count() as u64;
                assert_eq!(fast_out.credited_award, round.total());
                assert_eq!(fast_draws, play_draws);
            }
            (Err(pe), Err(fe)) => {
                assert_eq!(pe, RoundError::GridRepeatLimit);
                assert_eq!(fe, RoundError::GridRepeatLimit);
                saw_repeat_limit = true;
            }
            (p, f) => panic!("seed {s} diverged: play={p:?}, fast={f:?}"),
        }
    }
    assert!(saw_ninth_fall, "expected a 9th+ fall to succeed");
    assert!(
        saw_exact_32_settle,
        "expected a losing grid after exact fall 32 to settle cleanly"
    );
    assert!(
        saw_repeat_limit,
        "expected a winning grid after fall 32 to fail with GridRepeatLimit"
    );

    // 5. Differential parity across all 4 maximum-return policies over 300 seeds each.
    for policy in [
        None,
        Some("capped-continuation"),
        Some("natural-limit"),
        Some("pool-exclusion"),
    ] {
        let snap =
            resolve_lines(&make_doc(json!([["A", 95], ["X", 5]]), policy).to_string()).unwrap();
        let cap = Amount(10_000_000);
        for s in 0..300_u64 {
            let seed = seed_from_u64(s);
            let p = play_resolved_round(&snap, seed, snap.default_rules(Some(cap)));
            let f = fast_outcome_with_draws(&snap, seed, cap);
            match (p, f) {
                (Ok(round), Ok((fast_out, fast_draws))) => {
                    let expected = match round.maximum_return() {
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
                    let play_draws = round
                        .events()
                        .iter()
                        .filter(|e| matches!(e.payload, Payload::Drawn { .. }))
                        .count() as u64;
                    assert_eq!(fast_out, expected, "policy={policy:?} seed={s}");
                    assert_eq!(fast_draws, play_draws, "policy={policy:?} seed={s}");
                }
                (Err(pe), Err(fe)) => assert_eq!(pe, fe, "policy={policy:?} seed={s}"),
                (p, f) => panic!("policy={policy:?} seed={s} mismatch: play={p:?} fast={f:?}"),
            }
        }
    }
}

#[test]
fn pay_once_until_no_win_step_margin_fallback_and_unclassified_accounting() {
    use emotiona_contract::{
        feasibility::{ExactTarget, PlanInput, Share, inspect_support},
        generation::{Generation, Settings},
    };

    // 1. Step-margin fallback: Free Spins with many spins + untilNoWin cascades crosses
    //    MAX_STEPS_V8 - 256 so fast_outcome_with_draws must replay via full play() to decide
    //    the exact 16,384-step boundary (StepLimit vs GridRepeatLimit vs completion).
    //    Each feature spin with 32 falls on 3x1 (A wins on reels 0..2, 3 refills per fall)
    //    consumes ~5 steps per fall * 32 ≈ 170 steps per spin. With 95..100 feature spins,
    //    the round crosses 16,384 steps right inside the 256-step fallback window!
    let make_step_boundary_doc = |initial_spins: u32, refill: serde_json::Value| {
        json!({
            "version": 1,
            "evaluatorVersion": COMPOSED_VERSION,
            "streamVersion": 1,
            "id": "pay-once-step-boundary",
            "modeId": "base",
            "dimensions": { "reels": 3, "rows": 1 },
            "modes": [
                {
                    "id": "base",
                    "symbols": ["A", "S", "X"],
                    "strips": [["S"], ["S"], ["S"]],
                    "lines": [],
                    "awards": [],
                    "winRules": {
                        "between": "sum",
                        "stack": "highest",
                        "wilds": [],
                        "multipliers": [],
                        "rules": [{
                            "id": "pay-a",
                            "kind": "ways",
                            "direction": "left-to-right",
                            "minimum": 3,
                            "priority": 10,
                            "exclusive": false,
                            "overlap": true,
                            "within": "sum",
                            "symbols": ["A"],
                            "awards": [{ "count": 3, "amount": "1000000" }],
                            "payOnce": true
                        }]
                    }
                },
                {
                    "id": "fs",
                    "parent": "base",
                    "strips": [["A"], ["A"], ["A"]],
                    "gridEffects": {
                        "repeat": "cascade",
                        "limit": 32,
                        "untilNoWin": true,
                        "refill": refill,
                        "actions": []
                    }
                }
            ],
            "features": [{
                "modeId": "fs",
                "priority": 10,
                "trigger": {
                    "symbolId": "S",
                    "from": ["base"],
                    "entryThreshold": 3,
                    "timing": "initial"
                },
                "behavior": {
                    "kind": "additive",
                    "initialSpins": initial_spins,
                    "retriggerThreshold": 3,
                    "retriggerSpins": 1,
                    "multiplier": {
                        "initial": 1,
                        "increment": 0,
                        "stepOn": "spin",
                        "resetPerSpin": false,
                        "multiplyCoins": false
                    }
                }
            }]
        })
    };

    let big_cap = Amount(1_000_000_000_000);
    // The smallest step limit that completes a round is the number of steps it takes.
    let steps_of = |snapshot: &ResolvedSnapshot, seed| {
        let completes = |step_limit| {
            play_resolved_round(
                snapshot,
                seed,
                Rules {
                    step_limit,
                    cap: Some(big_cap),
                },
            )
            .is_ok()
        };
        assert!(completes(16_384), "the round fits the step limit");
        let (mut short, mut enough) = (1_u32, 16_384_u32);
        while enough - short > 1 {
            let middle = short + (enough - short) / 2;
            if completes(middle) {
                enough = middle;
            } else {
                short = middle;
            }
        }
        enough
    };
    let assert_engines_agree = |snapshot: &ResolvedSnapshot, seed| {
        let round =
            play_resolved_round(snapshot, seed, snapshot.default_rules(Some(big_cap))).unwrap();
        let (outcome, draws) = fast_outcome_with_draws(snapshot, seed, big_cap).unwrap();
        assert_eq!(outcome.credited_award, round.total());
        let played_draws = round
            .events()
            .iter()
            .filter(|e| matches!(e.payload, Payload::Drawn { .. }))
            .count() as u64;
        assert_eq!(draws, played_draws);
    };

    // A losing refill makes every feature spin take the same number of steps, so
    // the spin count places a round on either side of the fast path's margin
    // (16,128) and of the step limit (16,384).
    let fixed = |spins| {
        resolve_lines(&make_step_boundary_doc(spins, json!([["X", 1]])).to_string())
            .expect("valid step boundary doc")
    };
    let seed = seed_from_u64(0);
    let one = steps_of(&fixed(1), seed);
    let per_spin = steps_of(&fixed(2), seed) - one;
    let spins_within = |steps: u32| (steps - one) / per_spin + 1;
    let below_margin = spins_within(16_128);
    let longest = spins_within(16_384);
    for (spins, lower, upper) in [
        (below_margin, 16_128 - per_spin, 16_128),
        (below_margin + 1, 16_128, 16_128 + per_spin),
        (longest, 16_384 - per_spin, 16_384),
    ] {
        let snapshot = fixed(spins);
        let steps = steps_of(&snapshot, seed);
        assert!(
            steps > lower && steps <= upper,
            "{spins} spins took {steps} steps"
        );
        assert_engines_agree(&snapshot, seed);
    }
    let too_long = fixed(longest + 1);
    assert_eq!(
        play_resolved_round(&too_long, seed, too_long.default_rules(Some(big_cap))).unwrap_err(),
        RoundError::StepLimit
    );
    assert_eq!(
        fast_outcome_with_draws(&too_long, seed, big_cap).unwrap_err(),
        RoundError::StepLimit
    );

    // Random falls land on both sides of the limit, and inside the margin.
    let random =
        resolve_lines(&make_step_boundary_doc(848, json!([["A", 80], ["X", 20]])).to_string())
            .expect("valid step boundary doc");
    let (mut completed_in_margin, mut step_limits) = (0_u32, 0_u32);
    for s in 0..40_u64 {
        let seed = seed_from_u64(s);
        match play_resolved_round(&random, seed, random.default_rules(Some(big_cap))) {
            Ok(_) => {
                assert_engines_agree(&random, seed);
                if steps_of(&random, seed) > 16_128 {
                    completed_in_margin += 1;
                }
            }
            Err(error) => {
                assert_eq!(error, RoundError::StepLimit, "seed {s}");
                assert_eq!(
                    fast_outcome_with_draws(&random, seed, big_cap).unwrap_err(),
                    error,
                    "seed {s}"
                );
                step_limits += 1;
            }
        }
    }
    assert!(
        completed_in_margin > 0,
        "no round completed inside the margin"
    );
    assert!(step_limits > 0, "no round reached the step limit");

    // Deterministic guaranteed StepLimit (> 16,384 steps with 1-fall losing refill on 3,000 spins):
    let guaranteed_step =
        resolve_lines(&make_step_boundary_doc(2_500, json!([["X", 1]])).to_string()).unwrap();
    let seed0 = seed_from_u64(0);
    assert_eq!(
        play_resolved_round(
            &guaranteed_step,
            seed0,
            guaranteed_step.default_rules(Some(big_cap))
        )
        .unwrap_err(),
        RoundError::StepLimit
    );
    assert_eq!(
        fast_outcome_with_draws(&guaranteed_step, seed0, big_cap).unwrap_err(),
        RoundError::StepLimit
    );

    // 2. Feasibility inspect_support and Generation discovery count GridRepeatLimit as
    //    unclassified and never score or retain failed attempts.
    let endless_doc = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "pay-once-unclassified",
        "modeId": "base",
        "dimensions": { "reels": 3, "rows": 1 },
        "modes": [{
            "id": "base",
            "symbols": ["A", "X"],
            "independentWeights": [["A", 1], ["X", 1]],
            "lines": [],
            "awards": [],
            "winRules": {
                "between": "sum",
                "stack": "highest",
                "wilds": [],
                "multipliers": [],
                "rules": [{
                    "id": "pay-a",
                    "kind": "ways",
                    "direction": "left-to-right",
                    "minimum": 3,
                    "priority": 10,
                    "exclusive": false,
                    "overlap": true,
                    "within": "sum",
                    "symbols": ["A"],
                    "awards": [{ "count": 3, "amount": "1000000" }],
                    "payOnce": true
                }]
            },
            "gridEffects": {
                "repeat": "cascade",
                "limit": 32,
                "untilNoWin": true,
                "refill": [["A", 1]],
                "actions": []
            }
        }]
    });
    let snap_unclass = resolve_lines(&endless_doc.to_string()).unwrap();
    // Initial 3x1 with 50% A / 50% X: 1/8 of seeds land AAA and endlessly refill A -> GridRepeatLimit;
    // 7/8 of seeds lose immediately -> payout 0.
    let seeds: Vec<_> = (0..64_u64).map(seed_from_u64).collect();
    let support = inspect_support(&snap_unclass, big_cap, 1_000, &seeds, 64).unwrap();
    assert!(
        support.unclassified_attempts() > 0,
        "expected GridRepeatLimit attempts to be counted as unclassified in feasibility"
    );
    assert_eq!(
        support.replayed(Amount(0)) + support.unclassified_attempts(),
        64,
        "failed GridRepeatLimit attempts must never be scored into replays"
    );

    let plan = PlanInput {
        cap: big_cap,
        hit_rate: None,
        rtp: None,
        exacts: vec![ExactTarget {
            payout: Amount(0),
            probability: Share::new(1, 1).unwrap(),
            minima: Default::default(),
        }],
        ranges: vec![],
    };
    let settings = Settings {
        seed_prefix: [7; 24],
        seed_budget: 64,
        evidence_seeds: 16,
        enumeration_limit: 1_000,
        max_retained: 64,
        retention_policy: Default::default(),
    };
    let generation = Generation::prepare(&snap_unclass, &plan, settings).unwrap();
    let mut discovery = generation.start();
    generation.scan(&mut discovery, 0..64).unwrap();
    assert!(
        discovery.unclassified_attempts() > 0,
        "expected GridRepeatLimit attempts to be counted as unclassified in discovery"
    );
    assert_eq!(
        discovery.outcomes().len() + discovery.unclassified_attempts() as usize,
        64,
        "failed GridRepeatLimit attempts must never be retained"
    );
    assert!(discovery.outcomes().all(|o| o.payout == Amount(0)));
}

#[test]
fn pay_once_seeded_masked_18_unit_example_and_internal_inactive_barrier() {
    // Part A: Deterministic full + fast seeded masked AAB | AB | AAB | B | A case.
    // Cyclic strips with those exact visible windows at stop [0, 0, 0, 0, 0], X-only refill.
    let masked_doc = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "pay-once-seeded-18",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "layout": {
            "heights": [3, 2, 3, 1, 1],
            "inactive": []
        },
        "modes": [{
            "id": "base",
            "symbols": ["A", "B", "X"],
            "strips": [
                ["A", "A", "B"],
                ["A", "B", "X"],
                ["A", "A", "B"],
                ["B", "X", "X"],
                ["A", "X", "X"]
            ],
            "lines": [],
            "awards": [],
            "winRules": {
                "between": "sum",
                "stack": "highest",
                "wilds": [],
                "multipliers": [],
                "rules": [
                    {
                        "id": "pay-a",
                        "kind": "ways",
                        "direction": "left-to-right",
                        "minimum": 3,
                        "priority": 20,
                        "exclusive": false,
                        "overlap": true,
                        "within": "sum",
                        "symbols": ["A"],
                        "awards": [
                            { "count": 3, "amount": "7000000" },
                            { "count": 4, "amount": "5000000" },
                            { "count": 5, "amount": "20000000" }
                        ],
                        "payOnce": true
                    },
                    {
                        "id": "pay-b",
                        "kind": "ways",
                        "direction": "left-to-right",
                        "minimum": 3,
                        "priority": 10,
                        "exclusive": false,
                        "overlap": true,
                        "within": "sum",
                        "symbols": ["B"],
                        "awards": [
                            { "count": 3, "amount": "4000000" },
                            { "count": 4, "amount": "11000000" },
                            { "count": 5, "amount": "25000000" }
                        ],
                        "payOnce": true
                    }
                ]
            },
            "gridEffects": {
                "repeat": "cascade",
                "limit": 32,
                "untilNoWin": true,
                "refill": [["X", 1]],
                "actions": []
            }
        }]
    });
    let masked_snap = resolve_lines(&masked_doc.to_string()).unwrap();
    let cap = Amount(50_000_000);

    // Find a deterministic seed whose initial reveal stops are [0, 0, 0, 0, 0].
    let target_seed = (0..5_000_u64)
        .map(seed_from_u64)
        .find(|&seed| {
            let round =
                play_resolved_round(&masked_snap, seed, masked_snap.default_rules(Some(cap)))
                    .unwrap();
            round.events().iter().any(|e| {
                matches!(
                    &e.payload,
                    Payload::GridRevealed { stops, .. } if stops.as_slice() == [0, 0, 0, 0, 0]
                )
            })
        })
        .expect("deterministic seed landing stops [0, 0, 0, 0, 0]");

    let round = play_resolved_round(
        &masked_snap,
        target_seed,
        masked_snap.default_rules(Some(cap)),
    )
    .unwrap();
    let (fast_out, fast_draws) = fast_outcome_with_draws(&masked_snap, target_seed, cap).unwrap();

    // 7 + 11 = 18 units; credited, raw, eligible, and draws all match across full and fast engines.
    assert_eq!(round.total().0, 18_000_000);
    assert_eq!(fast_out.credited_award.0, 18_000_000);
    assert_eq!(fast_out.raw_award.0, 18_000_000);
    assert!(fast_out.pool_eligible);
    let play_draws = round
        .events()
        .iter()
        .filter(|e| matches!(e.payload, Payload::Drawn { .. }))
        .count() as u64;
    assert_eq!(play_draws, 14, "5 initial reel draws + 9 refill cell draws");
    assert_eq!(fast_draws, 14, "fast engine draws must equal 14");

    // Verify revealed initial masked grid: AAB | AB | AAB | B | A.
    let initial_grid = round
        .events()
        .iter()
        .find_map(|e| match &e.payload {
            Payload::GridRevealed { stops, columns, .. } => Some((stops, columns)),
            _ => None,
        })
        .expect("GridRevealed");
    assert_eq!(initial_grid.0.as_slice(), [0, 0, 0, 0, 0]);
    assert_eq!(
        initial_grid.1,
        &vec![
            vec![Some("A".into()), Some("A".into()), Some("B".into())],
            vec![Some("A".into()), Some("B".into()), None],
            vec![Some("A".into()), Some("A".into()), Some("B".into())],
            vec![Some("B".into()), None, None],
            vec![Some("A".into()), None, None],
        ]
    );

    // Verify first WinRulesEvaluated has 2 accepted candidates (7M + 11M), no path count, 9 unique cells.
    let first_eval = round
        .events()
        .iter()
        .find_map(|e| match &e.payload {
            Payload::WinRulesEvaluated { candidates } => Some(candidates),
            _ => None,
        })
        .expect("first WinRulesEvaluated");
    let accepted: Vec<_> = first_eval.iter().filter(|c| c.accepted()).collect();
    assert_eq!(accepted.len(), 2);
    assert!(
        accepted.iter().all(|c| c.ways.is_none()),
        "payOnce must omit path count"
    );
    let cand_a = accepted.iter().find(|c| c.symbol_id == "A").unwrap();
    let cand_b = accepted.iter().find(|c| c.symbol_id == "B").unwrap();
    assert_eq!(cand_a.amount, Amount(7_000_000));
    assert_eq!(cand_b.amount, Amount(11_000_000));
    assert_eq!(
        cand_a.positions,
        vec![[0, 0], [0, 1], [1, 0], [2, 0], [2, 1]]
    );
    assert_eq!(cand_b.positions, vec![[0, 2], [1, 1], [2, 2], [3, 0]]);

    // Verify cascade GridTransformed: exact 9 refill draws of X, final A at [4,0] survives, terminal grid matches.
    let (cascade_idx, cascade) = round
        .events()
        .iter()
        .enumerate()
        .find_map(|(i, e)| match &e.payload {
            Payload::GridTransformed(t) if t.operation == "cascade" => Some((i, t)),
            _ => None,
        })
        .expect("cascade GridTransformed");
    let refill_draws = round.events()[..cascade_idx]
        .iter()
        .filter(|e| matches!(e.payload, Payload::Drawn { .. }))
        .count()
        - 5;
    assert_eq!(refill_draws, 9, "exact 9 refill draws");
    assert_eq!(
        cascade.positions.len(),
        9,
        "all 9 refilled cells changed to X"
    );
    assert_eq!(
        cascade.after,
        vec![
            vec![Some("X".into()), Some("X".into()), Some("X".into())],
            vec![Some("X".into()), Some("X".into()), None],
            vec![Some("X".into()), Some("X".into()), Some("X".into())],
            vec![Some("X".into()), None, None],
            vec![Some("A".into()), None, None],
        ],
        "final A at [4,0] survives and inactive cells remain None"
    );
    reconstruct_and_verify_from_events_only(&round);

    // Part B: True internal inactive barrier (inactive row 1 on reels 0, 1, 2 splits row 0 and row 2).
    // Row 0 has Z (above barrier), row 1 is inactive None (masks A on the strip), row 2 has A (below barrier).
    // Winning 3x A on row 2 removes [0,2],[1,2],[2,2]. Gravity stays within active segments so Z at row 0
    // MUST NOT fall across the inactive barrier at row 1; row 2 refills with Y!
    let barrier_doc = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "pay-once-internal-barrier",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "layout": {
            "heights": [3, 3, 3, 3, 3],
            "inactive": [[0, 1], [1, 1], [2, 1]]
        },
        "modes": [{
            "id": "base",
            "symbols": ["A", "Z", "Y"],
            "strips": [
                ["Z", "A", "A"],
                ["Z", "A", "A"],
                ["Z", "A", "A"],
                ["Z", "Z", "Z"],
                ["Z", "Z", "Z"]
            ],
            "lines": [],
            "awards": [],
            "winRules": {
                "between": "sum",
                "stack": "highest",
                "wilds": [],
                "multipliers": [],
                "rules": [{
                    "id": "pay-a",
                    "kind": "ways",
                    "direction": "left-to-right",
                    "minimum": 3,
                    "priority": 10,
                    "exclusive": false,
                    "overlap": true,
                    "within": "sum",
                    "symbols": ["A"],
                    "awards": [
                        { "count": 3, "amount": "7000000" },
                        { "count": 4, "amount": "10000000" },
                        { "count": 5, "amount": "20000000" }
                    ],
                    "payOnce": true
                }]
            },
            "gridEffects": {
                "repeat": "cascade",
                "limit": 32,
                "untilNoWin": true,
                "refill": [["Y", 1]],
                "actions": []
            }
        }]
    });
    let barrier_snap = resolve_lines(&barrier_doc.to_string()).unwrap();
    let barrier_seed = (0..5_000_u64)
        .map(seed_from_u64)
        .find(|&seed| {
            let r = play_resolved_round(&barrier_snap, seed, barrier_snap.default_rules(Some(cap)))
                .unwrap();
            r.events().iter().any(|e| {
                matches!(
                    &e.payload,
                    Payload::GridRevealed { stops, .. } if stops.as_slice() == [0, 0, 0, 0, 0]
                )
            })
        })
        .expect("deterministic seed for internal barrier stops [0, 0, 0, 0, 0]");

    let barrier_round = play_resolved_round(
        &barrier_snap,
        barrier_seed,
        barrier_snap.default_rules(Some(cap)),
    )
    .unwrap();
    let (barrier_fast, barrier_fast_draws) =
        fast_outcome_with_draws(&barrier_snap, barrier_seed, cap).unwrap();
    assert_eq!(barrier_round.total().0, 7_000_000);
    assert_eq!(barrier_fast.credited_award.0, 7_000_000);
    assert_eq!(barrier_fast.raw_award.0, 7_000_000);
    assert!(barrier_fast.pool_eligible);
    let barrier_play_draws = barrier_round
        .events()
        .iter()
        .filter(|e| matches!(e.payload, Payload::Drawn { .. }))
        .count() as u64;
    assert_eq!(
        barrier_play_draws, 8,
        "5 initial draws + 3 refill draws below barrier"
    );
    assert_eq!(barrier_fast_draws, 8);

    let barrier_cascade = barrier_round
        .events()
        .iter()
        .find_map(|e| match &e.payload {
            Payload::GridTransformed(t) if t.operation == "cascade" => Some(t),
            _ => None,
        })
        .expect("barrier cascade");
    assert_eq!(barrier_cascade.positions, vec![[0, 2], [1, 2], [2, 2]]);
    assert_eq!(
        barrier_cascade.after[0],
        vec![Some("Z".into()), None, Some("Y".into())],
        "Z above inactive barrier [0,1] must not fall across barrier; vacancy [0,2] refills with Y"
    );
    assert_eq!(
        barrier_cascade.after[1],
        vec![Some("Z".into()), None, Some("Y".into())]
    );
    assert_eq!(
        barrier_cascade.after[2],
        vec![Some("Z".into()), None, Some("Y".into())]
    );
    reconstruct_and_verify_from_events_only(&barrier_round);

    // Part C: Internal inactive cell masking the only A on reel 1 blocks the run completely (pays 0).
    let mut blocked_doc = barrier_doc;
    blocked_doc["modes"][0]["strips"][1] = json!(["Z", "A", "Z"]);
    let blocked_snap = resolve_lines(&blocked_doc.to_string()).unwrap();
    let blocked_round = play_resolved_round(
        &blocked_snap,
        barrier_seed,
        blocked_snap.default_rules(Some(cap)),
    )
    .unwrap();
    let (blocked_fast, blocked_fast_draws) =
        fast_outcome_with_draws(&blocked_snap, barrier_seed, cap).unwrap();
    assert_eq!(blocked_round.total().0, 0);
    assert_eq!(blocked_fast.credited_award.0, 0);
    assert_eq!(blocked_fast_draws, 5);
}

/// 3x1 (or 3x2) all-`A` game: every grid wins, so an ordinary cascade limit of
/// `limit` gives exactly `limit + 1` winning grids.
fn cascade_multiplier_doc(multipliers: Option<Value>, limit: u8, policy: Option<&str>) -> Value {
    let mut grid_effects = json!({
        "repeat": "cascade",
        "limit": limit,
        "refill": [["A", 1]],
        "actions": []
    });
    if let Some(list) = multipliers {
        grid_effects["cascadeMultipliers"] = list;
    }
    let mut doc = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "cascade-multipliers",
        "modeId": "base",
        "dimensions": { "reels": 3, "rows": 1 },
        "modes": [{
            "id": "base",
            "symbols": ["A"],
            "strips": [["A"], ["A"], ["A"]],
            "lines": [],
            "awards": [],
            "winRules": {
                "between": "sum",
                "stack": "highest",
                "wilds": [],
                "multipliers": [],
                "rules": [{
                    "id": "pay-a",
                    "kind": "ways",
                    "direction": "left-to-right",
                    "minimum": 3,
                    "priority": 10,
                    "exclusive": false,
                    "overlap": true,
                    "within": "sum",
                    "symbols": ["A"],
                    "awards": [{ "count": 3, "amount": "10000000" }]
                }]
            },
            "gridEffects": grid_effects
        }]
    });
    if let Some(kind) = policy {
        doc["maximumReturnPolicy"] = json!({ "version": 1, "kind": kind });
    }
    doc
}

/// (previous, value) of every `cascade-multiplier` event, checking its position
/// between the winning evaluation and its first credit.
fn cascade_multiplier_events(round: &GeneratedRound) -> Vec<(Option<u32>, u32)> {
    let events = round.events();
    let counter = |value: &Variable| match value {
        Variable::Counter(value) => *value,
        other => panic!("cascade-multiplier must be a counter, got {other:?}"),
    };
    events
        .iter()
        .enumerate()
        .filter_map(|(index, event)| match &event.payload {
            Payload::VariableSet {
                scope,
                id,
                previous,
                value,
            } if id == "cascade-multiplier" => {
                assert_eq!(*scope, Scope::Spin);
                assert!(matches!(
                    events[index - 1].payload,
                    Payload::WinRulesEvaluated { .. }
                ));
                assert!(matches!(
                    events[index + 1].payload,
                    Payload::AwardApplied { .. }
                ));
                Some((previous.as_ref().map(counter), counter(value)))
            }
            _ => None,
        })
        .collect()
}

fn requested_credits(round: &GeneratedRound) -> Vec<(u64, u64)> {
    round
        .events()
        .iter()
        .filter_map(|event| match &event.payload {
            Payload::AwardApplied { requested, .. } => Some((requested.0, event.delta.0)),
            _ => None,
        })
        .collect()
}

#[test]
fn cascade_multipliers_step_once_per_winning_grid_and_hold_the_last() {
    let snapshot =
        resolve_lines(&cascade_multiplier_doc(Some(json!([1, 2, 3, 5])), 4, None).to_string())
            .expect("valid cascade multiplier draft");
    let cap = Amount(1_000_000_000);
    let seed = seed_from_u64(0);
    let round = play_resolved_round(&snapshot, seed, snapshot.default_rules(Some(cap))).unwrap();

    // 10 + 20 + 30 + 50 + 50
    assert_eq!(round.total().0, 160_000_000);
    assert_eq!(
        cascade_multiplier_events(&round),
        vec![
            (None, 1),
            (Some(1), 2),
            (Some(2), 3),
            (Some(3), 5),
            (Some(5), 5)
        ]
    );
    assert_eq!(
        requested_credits(&round),
        [10, 20, 30, 50, 50]
            .map(|units| (units * 1_000_000, units * 1_000_000))
            .to_vec()
    );
    // Candidate amounts stay unmultiplied.
    for event in round.events() {
        if let Payload::WinRulesEvaluated { candidates } = &event.payload {
            for candidate in candidates.iter().filter(|c| c.accepted()) {
                assert_eq!(candidate.amount.0, 10_000_000);
            }
        }
    }
    assert_fast_matches_play(&snapshot, seed, cap);

    // The next spin starts again at x1.
    let again = play_resolved_round(
        &snapshot,
        seed_from_u64(1),
        snapshot.default_rules(Some(cap)),
    )
    .unwrap();
    assert_eq!(cascade_multiplier_events(&again)[0], (None, 1));

    let ones = resolve_lines(&cascade_multiplier_doc(Some(json!([1, 1, 1])), 4, None).to_string())
        .unwrap();
    let ones_round = play_resolved_round(&ones, seed, ones.default_rules(Some(cap))).unwrap();
    assert_eq!(ones_round.total().0, 50_000_000);
    assert_eq!(cascade_multiplier_events(&ones_round).len(), 5);
    assert_fast_matches_play(&ones, seed, cap);
}

#[test]
fn cascade_multipliers_keep_the_step_at_a_hard_cap_and_record_the_credited_delta() {
    let list = Some(json!([1, 2, 3, 5]));
    let cap = Amount(45_000_000);
    for policy in [
        None,
        Some("capped-continuation"),
        Some("natural-limit"),
        Some("pool-exclusion"),
    ] {
        let snapshot =
            resolve_lines(&cascade_multiplier_doc(list.clone(), 4, policy).to_string()).unwrap();
        for seed in 0..4 {
            assert_fast_matches_play(&snapshot, seed_from_u64(seed), cap);
        }
    }
    let hard = resolve_lines(&cascade_multiplier_doc(list, 4, None).to_string()).unwrap();
    let round =
        play_resolved_round(&hard, seed_from_u64(0), hard.default_rules(Some(cap))).unwrap();
    assert_eq!(round.total().0, 45_000_000);
    assert_eq!(
        requested_credits(&round),
        vec![
            (10_000_000, 10_000_000),
            (20_000_000, 20_000_000),
            (30_000_000, 15_000_000)
        ]
    );
    assert_eq!(cascade_multiplier_events(&round).len(), 3);
    assert!(matches!(
        round.events().last().unwrap().payload,
        Payload::RoundCompleted {
            reason: Completion::HardCap
        }
    ));
}

#[test]
fn cascade_multipliers_factor_every_accepted_credit_but_not_coins() {
    // Line 4, Ways 6 and scatter 1 all win on every all-`A` grid. The collected
    // coin keeps its amount.
    let doc = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "cascade-multipliers-mixed",
        "modeId": "base",
        "dimensions": { "reels": 3, "rows": 2 },
        "modes": [{
            "id": "base",
            "symbols": ["A", "C"],
            "strips": [["A"], ["A"], ["A"]],
            "lines": [{ "id": "top", "rows": [0, 0, 0] }],
            "awards": [{ "symbolId": "A", "count": 3, "amount": ["4"], "quantize": "exact" }],
            "winRules": {
                "between": "sum",
                "stack": "highest",
                "wilds": [],
                "multipliers": [],
                "rules": [
                    {
                        "id": "lines", "kind": "line", "direction": "left-to-right",
                        "minimum": 3, "priority": 30, "exclusive": false, "overlap": true,
                        "within": "highest-per-path", "symbols": [], "awards": []
                    },
                    {
                        "id": "ways", "kind": "ways", "direction": "left-to-right",
                        "minimum": 3, "priority": 20, "exclusive": false, "overlap": true,
                        "within": "highest", "symbols": ["A"],
                        "awards": [{ "count": 3, "amount": "6000000" }]
                    },
                    {
                        "id": "scatter", "kind": "scatter", "direction": "left-to-right",
                        "minimum": 3, "priority": 10, "exclusive": false, "overlap": true,
                        "within": "highest", "symbols": ["A"],
                        "awards": [{ "count": 3, "amount": "1000000" }]
                    }
                ]
            },
            "gridEffects": {
                "repeat": "cascade",
                "limit": 1,
                "cascadeMultipliers": [1, 2],
                "refill": [["C", 1]],
                "actions": [{
                    "id": "coins", "kind": "collect",
                    "select": { "kind": "symbol", "id": "C" },
                    "values": [["5000000", 1]]
                }]
            }
        }]
    });
    let snapshot = resolve_lines(&doc.to_string()).expect("valid mixed draft");
    let cap = Amount(1_000_000_000);
    for seed in 0..4 {
        assert_fast_matches_play(&snapshot, seed_from_u64(seed), cap);
    }
    // A refill of only coins: grid one wins at x1, grid two is all collected.
    let mut two_wins = doc.clone();
    two_wins["modes"][0]["gridEffects"]["refill"] = json!([["A", 1]]);
    let two = resolve_lines(&two_wins.to_string()).unwrap();
    let round = play_resolved_round(&two, seed_from_u64(0), two.default_rules(Some(cap))).unwrap();
    let requested: Vec<u64> = requested_credits(&round).iter().map(|&(r, _)| r).collect();
    assert_eq!(
        requested,
        vec![
            4_000_000, 6_000_000, 1_000_000, 8_000_000, 12_000_000, 2_000_000
        ]
    );

    // A hard cap at the first of a grid's wins credits none of the others and
    // keeps the step, on the first grid and on a later one.
    for (cap, credits, steps) in [
        (3_000_000_u64, vec![(4_000_000, 3_000_000)], vec![(None, 1)]),
        (
            15_000_000,
            vec![
                (4_000_000, 4_000_000),
                (6_000_000, 6_000_000),
                (1_000_000, 1_000_000),
                (8_000_000, 4_000_000),
            ],
            vec![(None, 1), (Some(1), 2)],
        ),
    ] {
        let cap = Amount(cap);
        let round =
            play_resolved_round(&two, seed_from_u64(0), two.default_rules(Some(cap))).unwrap();
        assert_eq!(requested_credits(&round), credits);
        assert_eq!(cascade_multiplier_events(&round), steps);
        assert!(matches!(
            round.events().last().unwrap().payload,
            Payload::RoundCompleted {
                reason: Completion::HardCap
            }
        ));
        assert_fast_matches_play(&two, seed_from_u64(0), cap);
    }

    // Coin credits stay unchanged at x2.
    let mut coins = two_wins;
    coins["modes"][0]["symbols"] = json!(["A", "C"]);
    coins["modes"][0]["strips"] = json!([["A"], ["A"], ["A"]]);
    coins["modes"][0]["gridEffects"]["actions"][0]["select"] =
        json!({ "kind": "position", "column": 0, "row": 1 });
    let coins = resolve_lines(&coins.to_string()).unwrap();
    let round =
        play_resolved_round(&coins, seed_from_u64(0), coins.default_rules(Some(cap))).unwrap();
    let requested: Vec<u64> = requested_credits(&round).iter().map(|&(r, _)| r).collect();
    assert_eq!(
        requested,
        [5, 4, 6, 1, 5, 8, 12, 2]
            .map(|units| units * 1_000_000_u64)
            .to_vec()
    );
    assert_fast_matches_play(&coins, seed_from_u64(0), cap);
}

#[test]
fn cascade_multipliers_count_only_winning_grids_and_match_the_fast_engine() {
    let mut doc = cascade_multiplier_doc(Some(json!([1, 2, 3, 5])), 8, None);
    doc["modes"][0]["symbols"] = json!(["A", "X"]);
    doc["modes"][0]["strips"] = json!([["A", "A", "A", "X"], ["A", "A", "X"], ["A", "X"]]);
    doc["modes"][0]["gridEffects"]["refill"] = json!([["A", 3], ["X", 1]]);
    let snapshot = resolve_lines(&doc.to_string()).unwrap();
    let factors = [1_u64, 2, 3, 5];
    let mut seen = HashSet::new();
    for n in 0..3_000 {
        let seed = seed_from_u64(n);
        for cap in [Amount(45_000_000), Amount(1_000_000_000)] {
            assert_fast_matches_play(&snapshot, seed, cap);
        }
        let round = play_resolved_round(
            &snapshot,
            seed,
            snapshot.default_rules(Some(Amount(1_000_000_000))),
        )
        .unwrap();
        let wins = cascade_multiplier_events(&round).len();
        seen.insert(wins.min(5));
        let expected: u64 = (0..wins)
            .map(|index| 10_000_000 * factors[index.min(factors.len() - 1)])
            .sum();
        assert_eq!(round.total().0, u128::from(expected));
    }
    assert!(
        seen.contains(&0) && seen.contains(&1) && seen.contains(&5),
        "{seen:?}"
    );
}

#[test]
fn cascade_multipliers_follow_pay_once_until_no_win_to_the_32nd_fall() {
    // A refill wins with probability (94/95)^3, so seeds spread from early
    // losses to a losing grid after fall 32 and a win there, which fails.
    let mut doc = cascade_multiplier_doc(Some(json!([1, 2, 3])), 32, None);
    doc["modes"][0]["symbols"] = json!(["A", "X"]);
    doc["modes"][0]["winRules"]["rules"][0]["payOnce"] = json!(true);
    doc["modes"][0]["gridEffects"]["untilNoWin"] = json!(true);
    doc["modes"][0]["gridEffects"]["refill"] = json!([["A", 94], ["X", 1]]);
    let snapshot = resolve_lines(&doc.to_string()).unwrap();
    let cap = Amount(1_000_000_000);
    let (mut early, mut last_fall, mut failed) = (false, false, false);
    for n in 0..600 {
        let seed = seed_from_u64(n);
        assert_fast_matches_play(&snapshot, seed, cap);
        match play_resolved_round(&snapshot, seed, snapshot.default_rules(Some(cap))) {
            Ok(round) => {
                let steps: Vec<u32> = cascade_multiplier_events(&round)
                    .iter()
                    .map(|&(_, value)| value)
                    .collect();
                let expected: Vec<u32> = (1..=steps.len() as u32).map(|win| win.min(3)).collect();
                assert_eq!(steps, expected);
                assert_eq!(
                    round.total().0,
                    steps
                        .iter()
                        .map(|&step| u128::from(step) * 10_000_000)
                        .sum()
                );
                early |= steps.len() < 32;
                last_fall |= steps.len() == 32;
            }
            Err(error) => {
                assert_eq!(error, RoundError::GridRepeatLimit);
                failed = true;
            }
        }
    }
    assert!(early && last_fall && failed, "{early} {last_fall} {failed}");
}

#[test]
fn cascade_multipliers_reject_invalid_lists_and_places() {
    let reject = |doc: &Value| resolve_lines(&doc.to_string()).expect_err("must be rejected");
    for list in [
        json!([]),
        json!([0, 1]),
        json!([2, 1]),
        json!([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]),
        json!(null),
        json!([1.5]),
    ] {
        reject(&cascade_multiplier_doc(Some(list), 4, None));
    }
    resolve_lines(
        &cascade_multiplier_doc(Some(json!([1, 2, 3, 4, 5, 6, 7, 8, 9])), 4, None).to_string(),
    )
    .expect("nine steps are allowed");

    let mut respin = cascade_multiplier_doc(Some(json!([1, 2])), 4, None);
    respin["modes"][0]["gridEffects"]["repeat"] = json!("respin");
    reject(&respin);

    // The largest step must keep every award inside the exact payout range.
    let mut overflow = cascade_multiplier_doc(Some(json!([1, 4_000_000_000_u32])), 4, None);
    overflow["modes"][0]["winRules"]["rules"][0]["awards"][0]["amount"] = json!("10000000000");
    reject(&overflow);

    let mut wager = cascade_multiplier_doc(Some(json!([1, 2])), 4, None);
    wager["wagerMode"] = json!({ "kind": "ante-bet", "id": "base", "cost": "1250000" });
    reject(&wager);
}

/// One row, one symbol per strip, so the starting grid is `cells`. P, Q and R
/// each have a Collect action worth 2x, 3x and 5x, guarded by the marker M.
fn marker_collect_doc(cells: &[&str]) -> Value {
    let coin = |symbol: &str, units: u64| {
        json!({
            "id": format!("coin-{}", symbol.to_lowercase()),
            "kind": "collect",
            "select": { "kind": "symbol", "id": symbol },
            "values": [[(units * 1_000_000).to_string(), 1]],
            "marker": "M"
        })
    };
    json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "marker-collect",
        "modeId": "base",
        "dimensions": { "reels": cells.len(), "rows": 1 },
        "modes": [{
            "id": "base",
            "symbols": ["M", "P", "Q", "R", "X", "Z"],
            "strips": cells.iter().map(|cell| vec![*cell]).collect::<Vec<_>>(),
            "lines": [],
            "awards": [],
            "winRules": {
                "between": "sum",
                "stack": "highest",
                "wilds": [],
                "multipliers": [],
                "rules": [{
                    "id": "pay-z", "kind": "scatter", "direction": "left-to-right",
                    "minimum": 3, "priority": 10, "exclusive": false, "overlap": true,
                    "within": "highest", "symbols": ["Z"],
                    "awards": [{ "count": 3, "amount": "1000000" }]
                }]
            },
            "gridEffects": {
                "repeat": "none",
                "limit": 0,
                "actions": [coin("P", 2), coin("Q", 3), coin("R", 5)]
            }
        }]
    })
}

/// Plays the doc on both engines and returns the round.
fn play_marker_collect(doc: &Value, cap: u64) -> GeneratedRound {
    let snapshot = resolve_lines(&doc.to_string()).expect("valid marker collect draft");
    let cap = Amount(cap);
    let seed = seed_from_u64(0);
    assert_fast_matches_play(&snapshot, seed, cap);
    play_resolved_round(&snapshot, seed, snapshot.default_rules(Some(cap))).unwrap()
}

/// (action, subtotal, marker count, collected) of every transformation.
fn marker_transforms(round: &GeneratedRound) -> Vec<(String, Option<u64>, Option<u32>, u64)> {
    round
        .events()
        .iter()
        .filter_map(|event| match &event.payload {
            Payload::GridTransformed(change) => Some((
                change.action.clone(),
                change.subtotal.map(|amount| amount.0),
                change.marker_count,
                change.collected.0,
            )),
            _ => None,
        })
        .collect()
}

fn draw_count(round: &GeneratedRound) -> usize {
    round
        .events()
        .iter()
        .filter(|event| matches!(event.payload, Payload::Drawn { .. }))
        .count()
}

fn reel_shift_doc() -> Value {
    serde_json::from_str(include_str!("../fixtures/reel-shift-v8.json")).unwrap()
}

#[test]
fn reel_shift_pays_each_grid_once_and_obeys_the_hard_cap() {
    let snapshot = resolve_lines(&reel_shift_doc().to_string()).expect("valid reel shift");
    let cap = Amount(100_000_000);
    let mut returns = [None; 3];
    for index in 0..2048 {
        let seed = seed_from_u64(index);
        assert_fast_matches_play(&snapshot, seed, cap);
        let round =
            play_resolved_round(&snapshot, seed, snapshot.default_rules(Some(cap))).unwrap();
        assert_eq!(draw_count(&round), 3);
        let stops = round
            .events()
            .iter()
            .find_map(|event| match &event.payload {
                Payload::GridRevealed { stops, .. } => Some(stops),
                _ => None,
            })
            .unwrap();
        let stop = stops[1] as usize;
        assert_eq!(
            round
                .events()
                .iter()
                .filter(|event| matches!(event.payload, Payload::WinRulesEvaluated { .. }))
                .count(),
            1 + usize::from(stop == 1)
        );
        let shifts = round
            .events()
            .iter()
            .filter_map(|event| match &event.payload {
                Payload::GridTransformed(change) => Some(change),
                _ => None,
            })
            .collect::<Vec<_>>();
        assert_eq!(shifts.len(), usize::from(stop == 1));
        if stop == 1 {
            let change = shifts[0];
            assert_eq!(change.operation, "reel-shift");
            assert!(change.draw_sequences.is_empty());
            let change = serde_json::to_value(change).unwrap();
            assert_eq!(change["reelMoves"], json!([[1, 1, 0]]));
            for (cap, expected_shifts) in [(Amount(4_000_000), 0), (Amount(6_000_000), 1)] {
                assert_fast_matches_play(&snapshot, seed, cap);
                let capped =
                    play_resolved_round(&snapshot, seed, snapshot.default_rules(Some(cap)))
                        .unwrap();
                assert_eq!(capped.total(), cap.into());
                assert_eq!(
                    capped
                        .events()
                        .iter()
                        .filter(|event| matches!(event.payload, Payload::GridTransformed(_)))
                        .count(),
                    expected_shifts
                );
            }
        }
        returns[stop] = Some(round.total().0);
    }
    let returns = returns.map(Option::unwrap);
    assert_eq!(returns, [4_000_000, 8_000_000, 4_000_000]);
    assert_eq!(
        (returns.iter().sum::<u128>(), returns.len()),
        (16_000_000, 3)
    );
}

#[test]
fn reel_shift_rechecks_losses_and_preserves_maximum_return_policies() {
    let mut draft = reel_shift_doc();
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let high_cap = Amount(100_000_000);
    let seed = (0..64)
        .map(seed_from_u64)
        .find(|&seed| {
            play_resolved_round(&snapshot, seed, snapshot.default_rules(Some(high_cap)))
                .is_ok_and(|round| round.total().0 == 8_000_000)
        })
        .unwrap();
    let cap = Amount(4_000_000);
    for (kind, credited, eligible) in [
        ("capped-continuation", 4_000_000, true),
        ("natural-limit", 8_000_000, true),
        ("pool-exclusion", 8_000_000, false),
    ] {
        draft["maximumReturnPolicy"] = json!({ "version": 1, "kind": kind });
        let snapshot = resolve_lines(&draft.to_string()).unwrap();
        let round =
            play_resolved_round(&snapshot, seed, snapshot.default_rules(Some(cap))).unwrap();
        let settlement = round.maximum_return().unwrap();
        assert_eq!(settlement.raw_award.0, 8_000_000);
        assert_eq!(settlement.credited_award.0, credited);
        assert_eq!(settlement.pool_eligible, eligible);
        assert_fast_matches_play(&snapshot, seed, cap);
    }
    draft.as_object_mut().unwrap().remove("maximumReturnPolicy");
    draft["modes"][0]["winRules"]["wilds"] = json!([]);
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let round =
        play_resolved_round(&snapshot, seed, snapshot.default_rules(Some(high_cap))).unwrap();
    assert_eq!(round.total().0, 4_000_000);
    let accepted: Vec<_> = round
        .events()
        .iter()
        .filter_map(|event| match &event.payload {
            Payload::WinRulesEvaluated { candidates } => {
                Some(candidates.iter().filter(|win| win.accepted()).count())
            }
            _ => None,
        })
        .collect();
    assert_eq!(accepted, [1, 0]);
    assert_fast_matches_play(&snapshot, seed, high_cap);
}

#[test]
fn reel_shift_moves_only_matching_eligible_reels_together() {
    let mut doc = reel_shift_doc();
    doc["dimensions"] = json!({ "reels": 5, "rows": 2 });
    doc["layout"] = json!({ "heights": [2, 2, 2, 1, 2], "inactive": [] });
    doc["modes"][0]["strips"] = json!([["M"], ["M"], ["A", "M", "M"], ["M"], ["A"]]);
    doc["modes"][0]["lines"][0]["rows"] = json!([0, 0, 0, 0, 0]);
    doc["modes"][0]["awards"][0]["count"] = json!(5);
    doc["modes"][0]["gridEffects"]["reelShift"]["reels"] = json!([1, 2, 3]);
    let snapshot = resolve_lines(&doc.to_string()).unwrap();
    let cap = Amount(100_000_000);
    let mut seen = [false; 3];
    for index in 0..64 {
        let seed = seed_from_u64(index);
        assert_fast_matches_play(&snapshot, seed, cap);
        let round =
            play_resolved_round(&snapshot, seed, snapshot.default_rules(Some(cap))).unwrap();
        assert_eq!(draw_count(&round), 5);
        let change = round
            .events()
            .iter()
            .find_map(|event| match &event.payload {
                Payload::GridTransformed(change) => Some(change),
                _ => None,
            })
            .unwrap();
        let original = match change.before[2].as_slice() {
            [Some(a), Some(b)] if a == "A" && b == "M" => 0,
            [Some(a), Some(b)] if a == "M" && b == "M" => 1,
            _ => 2,
        };
        seen[original] = true;
        let expected = match original {
            0 => vec![[1, 0, 0], [2, 0, 2], [3, 0, 0]],
            1 => vec![[1, 0, 0], [3, 0, 0]],
            _ => vec![[1, 0, 0], [2, 2, 1], [3, 0, 0]],
        };
        assert_eq!(change.reel_moves, expected);
        assert_eq!(change.before[0], change.after[0]);
        assert_eq!(change.before[1], change.after[1]);
        assert_eq!(change.after[3], [Some("M".into()), None]);
        assert!(change.draw_sequences.is_empty());
    }
    assert_eq!(seen, [true; 3]);
}

#[test]
fn marker_collect_multiplies_by_the_starting_marker_count() {
    // 2x + 3x + 5x pays 0x, 10x and 20x with no, one and two markers.
    for (cells, markers, total) in [
        (["P", "Q", "R", "X", "X"], 0_u64, 0_u128),
        (["P", "Q", "R", "M", "X"], 1, 10_000_000),
        (["P", "Q", "R", "M", "M"], 2, 20_000_000),
    ] {
        let round = play_marker_collect(&marker_collect_doc(&cells), 1_000_000_000);
        assert_eq!(round.total().0, total);
        // Five reel draws, plus one coin draw per action only with a marker.
        assert_eq!(draw_count(&round), 5 + if markers > 0 { 3 } else { 0 });
        let expected: Vec<_> = [("coin-p", 2), ("coin-q", 3), ("coin-r", 5)]
            .into_iter()
            .filter(|_| markers > 0)
            .map(|(action, units)| {
                (
                    action.to_owned(),
                    Some(units * 1_000_000),
                    Some(markers as u32),
                    units * 1_000_000 * markers,
                )
            })
            .collect();
        assert_eq!(marker_transforms(&round), expected);
        assert_eq!(
            requested_credits(&round),
            expected
                .iter()
                .map(|row| (row.3, row.3))
                .collect::<Vec<_>>()
        );
    }
}

#[test]
fn marker_collect_counts_the_starting_grid_once_over_active_cells() {
    // Removing a marker first still counts both.
    let mut removed = marker_collect_doc(&["P", "Q", "R", "M", "M"]);
    removed["modes"][0]["gridEffects"]["actions"]
        .as_array_mut()
        .unwrap()
        .insert(
            0,
            json!({
                "id": "clear", "kind": "remove",
                "select": { "kind": "symbol", "id": "M" }
            }),
        );
    assert_eq!(
        play_marker_collect(&removed, 1_000_000_000).total().0,
        20_000_000
    );

    // Markers on inactive cells do not count: two of the four marker cells show.
    let mut masked = marker_collect_doc(&["P", "Q", "R", "M", "M"]);
    masked["dimensions"]["rows"] = json!(2);
    masked["modes"][0]["strips"] = json!([["P"], ["Q"], ["R"], ["M"], ["M"]]);
    masked["layout"] =
        json!({ "heights": [2, 2, 2, 2, 2], "inactive": [[0, 1], [1, 1], [2, 1], [3, 0], [4, 1]] });
    let round = play_marker_collect(&masked, 1_000_000_000);
    assert_eq!(
        marker_transforms(&round)
            .iter()
            .map(|row| row.2)
            .collect::<HashSet<_>>(),
        HashSet::from([Some(2)])
    );
}

#[test]
fn marker_collect_skips_selection_and_draws_but_keeps_unguarded_actions() {
    // Without a marker the guarded random selection draws nothing, the later
    // Mystery still draws, and an unguarded Collect keeps its plain evidence.
    let mut doc = marker_collect_doc(&["P", "Q", "R", "X", "X"]);
    let actions = &mut doc["modes"][0]["gridEffects"]["actions"];
    actions[0]["select"] = json!({ "kind": "random" });
    actions[1].as_object_mut().unwrap().remove("marker");
    actions[2] = json!({ "id": "swap", "kind": "mystery", "select": { "kind": "position", "column": 3, "row": 0 } });
    doc["modes"][0]["gridEffects"]["refill"] = json!([["Z", 1]]);
    let round = play_marker_collect(&doc, 1_000_000_000);
    assert_eq!(round.total().0, 3_000_000);
    assert_eq!(draw_count(&round), 5 + 1 + 1);
    assert_eq!(
        marker_transforms(&round),
        vec![
            ("coin-q".to_owned(), None, None, 3_000_000),
            ("swap".to_owned(), None, None, 0),
        ]
    );

    // A marker but no eligible coin also draws nothing.
    let round = play_marker_collect(
        &marker_collect_doc(&["X", "X", "X", "M", "M"]),
        1_000_000_000,
    );
    assert_eq!((round.total().0, draw_count(&round)), (0, 5));
}

#[test]
fn marker_collect_scales_weighted_coins_and_stops_at_the_cap() {
    let mut weighted = marker_collect_doc(&["P", "P", "P", "M", "M"]);
    weighted["modes"][0]["gridEffects"]["actions"] = json!([{
        "id": "coin-p", "kind": "collect",
        "select": { "kind": "symbol", "id": "P" },
        "values": [["2000000", 1], ["7000000", 3]],
        "marker": "M"
    }]);
    let snapshot = resolve_lines(&weighted.to_string()).unwrap();
    let cap = Amount(1_000_000_000);
    let mut seen = HashSet::new();
    for n in 0..2_000 {
        let seed = seed_from_u64(n);
        assert_fast_matches_play(&snapshot, seed, cap);
        assert_fast_matches_play(&snapshot, seed, Amount(25_000_000));
        let round =
            play_resolved_round(&snapshot, seed, snapshot.default_rules(Some(cap))).unwrap();
        let [(_, Some(subtotal), Some(2), collected)] = &marker_transforms(&round)[..] else {
            panic!("expected one scaled collection");
        };
        assert_eq!(*collected, subtotal * 2);
        assert_eq!(round.total().0, u128::from(*collected));
        seen.insert(*subtotal);
    }
    assert_eq!(
        seen,
        HashSet::from([6_000_000, 11_000_000, 16_000_000, 21_000_000])
    );

    // The hard cap truncates the second credit and omits the third.
    let cap_doc = marker_collect_doc(&["P", "Q", "R", "M", "M"]);
    for policy in [
        None,
        Some("capped-continuation"),
        Some("natural-limit"),
        Some("pool-exclusion"),
    ] {
        let mut doc = cap_doc.clone();
        if let Some(kind) = policy {
            doc["maximumReturnPolicy"] = json!({ "version": 1, "kind": kind });
        }
        let round = play_marker_collect(&doc, 7_000_000);
        if policy.is_none() {
            assert_eq!(
                requested_credits(&round),
                vec![(4_000_000, 4_000_000), (6_000_000, 3_000_000)]
            );
        }
    }
}
