use emotiona_contract::{
    Amount,
    composed::{
        EVALUATOR_VERSION as COMPOSED_VERSION, ForcedComposedOptions, HoldScope, MAX_STEPS_V8,
        fast_outcome_with_draws, forced_composed_round,
    },
    maximum_return::FastRoundOutcome,
    resolution::{ResolvedSnapshot, read_canonical_lines, resolve_lines},
    round::{
        Completion, GeneratedRound, Payload, RoundError, Rules, Scope, Variable,
        play_resolved_round,
    },
    stream::Seed,
};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};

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

/// Independent event-only frame reconstructor for `Evaluator 8` including Hold & Spin
/// (`carry-lock`, `lock`, persistent `held_cells` + `locked_values`, `fullGridBonus`,
/// and deferred per-cell coin credits). Uses ONLY the recorded `Event` slice and
/// `dimensions` (zero access to `ResolvedSnapshot` or engine state).
fn reconstruct_hold_spin_from_events_only(round: &GeneratedRound) {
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
    let mut locked: BTreeMap<[usize; 2], u64> = BTreeMap::new();
    let mut round_vars: HashMap<String, Variable> = HashMap::new();
    let mut feature_vars: Vec<HashMap<String, Variable>> = Vec::new();
    let mut feature_entry_seqs: Vec<usize> = Vec::new();
    let mut spin_vars: Option<HashMap<String, Variable>> = None;

    let mut pending_draws: Vec<(usize, String)> = Vec::new();
    let mut pending_win_credits: HashMap<String, u64> = HashMap::new();
    let mut pending_collect_credit: Option<(String, u64)> = None;
    let mut settled_lock_positions: Vec<[usize; 2]> = Vec::new();
    let mut saw_full_grid_credit = false;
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
            feature_entry_seqs.push(idx);
            spin_vars = None;
            grid = None;
            held.clear();
            held_symbols.clear();
            locked.clear();
            settled_lock_positions.clear();
            saw_full_grid_credit = false;
        }
        assert_eq!(
            event.mode_path, mode_path,
            "mode_path mismatch at seq {idx}"
        );

        match &event.payload {
            Payload::RoundStarted { .. } => assert_eq!(idx, 0),
            Payload::SpinStarted => {
                spin_vars = Some(HashMap::new());
                // Spin-scoped holds clear at the start of every new spin; feature holds & locked coins persist.
                held.retain(|_, scope| *scope == HoldScope::Feature);
                held_symbols.retain(|pos, _| held.contains_key(pos));
                pending_draws.clear();
                pending_win_credits.clear();
                pending_collect_credit = None;
            }
            Payload::Drawn {
                id, value, bound, ..
            } => {
                assert!(*value < *bound, "draw out of range at seq {idx}");
                pending_draws.push((idx, id.clone()));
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
                let recorded_held: BTreeMap<[usize; 2], HoldScope> = held_cells
                    .iter()
                    .map(|hc| (hc.position, hc.scope))
                    .collect();
                assert_eq!(
                    recorded_held, held,
                    "reveal held_cells disagree with reconstructed holds at seq {idx}"
                );
                let expected_locked: Vec<([usize; 2], Amount)> =
                    locked.iter().map(|(&p, &v)| (p, Amount(v))).collect();
                assert_eq!(
                    locked_values, &expected_locked,
                    "reveal locked_values disagree with reconstructed locks at seq {idx}"
                );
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
                let recorded_held: BTreeMap<[usize; 2], HoldScope> = held_cells
                    .iter()
                    .map(|hc| (hc.position, hc.scope))
                    .collect();
                assert_eq!(
                    recorded_held, held,
                    "cells reveal held_cells disagree with reconstructed holds at seq {idx}"
                );
                let expected_locked: Vec<([usize; 2], Amount)> =
                    locked.iter().map(|(&p, &v)| (p, Amount(v))).collect();
                assert_eq!(
                    locked_values, &expected_locked,
                    "cells reveal locked_values disagree with reconstructed locks at seq {idx}"
                );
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
                let draw_seqs: Vec<usize> = pending_draws.iter().map(|(s, _)| *s).collect();
                assert_eq!(
                    draw_seqs, change.draw_sequences,
                    "transform draw_sequences mismatch at seq {idx}"
                );

                if change.operation == "carry-lock" {
                    assert_eq!(change.action, "carry-lock");
                    assert_eq!(change.collected, Amount(0));
                    let all_none = vec![vec![None; dims.rows]; dims.reels];
                    assert_eq!(
                        change.before, all_none,
                        "carry-lock before grid must be all-None"
                    );
                    let entry_seq = *feature_entry_seqs
                        .last()
                        .expect("carry-lock requires active feature");
                    assert_eq!(pending_draws.len(), change.positions.len());
                    for ((_, draw_id), &[col, row]) in pending_draws.iter().zip(&change.positions) {
                        assert_eq!(draw_id, &format!("carry-{entry_seq}-{col}-{row}"));
                    }
                    assert_eq!(change.held, change.positions);
                    assert_eq!(change.held_cells.len(), change.positions.len());
                    assert!(
                        change
                            .held_cells
                            .iter()
                            .all(|hc| hc.scope == HoldScope::Feature)
                    );
                    assert_eq!(change.locked_values.len(), change.positions.len());
                    for (&(pos, amt), &expected_pos) in
                        change.locked_values.iter().zip(&change.positions)
                    {
                        assert_eq!(pos, expected_pos);
                        assert!(amt.0 > 0);
                    }
                } else {
                    let current_grid = grid.as_ref().expect("grid must exist before transform");
                    assert_eq!(
                        current_grid, &change.before,
                        "transform before grid mismatch at seq {idx}"
                    );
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
                }

                let expected_changed: Vec<[usize; 2]> = dims
                    .positions()
                    .filter(|&[c, r]| change.before[c][r] != change.after[c][r])
                    .collect();
                assert_eq!(
                    change.positions, expected_changed,
                    "changed positions mismatch at seq {idx}"
                );

                // Verify locked_values monotonic preservation and canonical order.
                for w in change.locked_values.windows(2) {
                    assert!(
                        w[0].0 < w[1].0,
                        "locked_values must be strictly sorted in canonical (col, row) order at seq {idx}"
                    );
                }
                let next_locked: BTreeMap<[usize; 2], u64> = change
                    .locked_values
                    .iter()
                    .map(|&(p, amt)| (p, amt.0))
                    .collect();
                for (&pos, &amt) in &locked {
                    assert_eq!(
                        next_locked.get(&pos).copied(),
                        Some(amt),
                        "locked value at {pos:?} changed or vanished at seq {idx}"
                    );
                }
                if change.operation == "lock" {
                    assert_eq!(change.collected, Amount(0));
                    assert_eq!(change.before, change.after);
                    let newly_locked = next_locked.len() - locked.len();
                    assert_eq!(newly_locked, change.draw_sequences.len());
                    assert!(newly_locked >= 1);
                } else if change.operation != "carry-lock" {
                    assert_eq!(next_locked, locked);
                }
                locked = next_locked;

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
                pending_draws.clear();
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
                // Every locked coin must have been settled in canonical order before FeatureExited.
                let expected_settled: Vec<[usize; 2]> = locked.keys().copied().collect();
                assert_eq!(
                    settled_lock_positions, expected_settled,
                    "not all locked coins settled in canonical order before FeatureExited at seq {idx}"
                );
                mode_path.pop();
                feature_vars.pop();
                feature_entry_seqs.pop();
                spin_vars = None;
                held.clear();
                held_symbols.clear();
                locked.clear();
                settled_lock_positions.clear();
                saw_full_grid_credit = false;
            }
            Payload::AwardApplied { id, requested } => {
                assert!(seen_award_ids.insert(id.clone()), "duplicate award id {id}");
                let current_mult = feature_vars
                    .last()
                    .and_then(|vars| match vars.get("current-multiplier") {
                        Some(Variable::Counter(v)) => Some(*v),
                        _ => None,
                    })
                    .unwrap_or(1);
                if let Some(expected_amt) = pending_win_credits.remove(id) {
                    assert_eq!(
                        requested.0, expected_amt,
                        "win credit {id} disagrees with candidate * current-multiplier"
                    );
                } else if let Some((col_id, col_amt)) = pending_collect_credit.take() {
                    assert_eq!(id, &col_id, "unexpected collection credit id");
                    assert_eq!(requested.0, col_amt, "collection credit amount mismatch");
                } else if let Some(&entry_seq) = feature_entry_seqs.last() {
                    let full_grid_id = format!("feat-{entry_seq}-full-grid");
                    let lock_prefix = format!("feat-{entry_seq}-lock-");
                    if id == &full_grid_id {
                        assert!(
                            !saw_full_grid_credit && settled_lock_positions.is_empty(),
                            "full-grid bonus must precede deferred lock credits"
                        );
                        saw_full_grid_credit = true;
                    } else if let Some(coords) = id.strip_prefix(&lock_prefix) {
                        let (c_str, r_str) = coords
                            .split_once('-')
                            .expect("valid feat-<seq>-lock-<col>-<row> id");
                        let pos = [
                            c_str.parse::<usize>().unwrap(),
                            r_str.parse::<usize>().unwrap(),
                        ];
                        let base_coin = *locked
                            .get(&pos)
                            .unwrap_or_else(|| panic!("credit for unlocked cell {pos:?}"));
                        assert!(
                            requested.0 == base_coin
                                || requested.0 == base_coin * u64::from(current_mult),
                            "deferred coin credit {id} amount {} does not match base {} or multiplied {}",
                            requested.0,
                            base_coin,
                            base_coin * u64::from(current_mult)
                        );
                        if let Some(&prev) = settled_lock_positions.last() {
                            assert!(
                                prev < pos,
                                "deferred coin credits out of canonical order: {prev:?} then {pos:?}"
                            );
                        }
                        settled_lock_positions.push(pos);
                    } else {
                        panic!("unexplained AwardApplied {id} at seq {idx}");
                    }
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
                } else {
                    // Even on HardCap mid-settlement, settled_lock_positions must be a prefix of locked keys.
                    let expected_prefix: Vec<[usize; 2]> = locked
                        .keys()
                        .copied()
                        .take(settled_lock_positions.len())
                        .collect();
                    assert_eq!(settled_lock_positions, expected_prefix);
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

/// Fixture 1: Reset on the last spin (`spins-remaining` drops 3 -> 2 -> 1 -> 0,
/// spin 3 locks a coin -> resets back to 3 -> 3 more empty spins -> settles all locked coins
/// in canonical `(col, row)` order), verified for both `multiplyCoins: false` and `true`.
#[test]
fn hand_calculated_hold_spin_reset_on_last_spin() {
    // 5x3 game:
    // - Base strips: reel 0 = ["coin"], reels 1..4 = ["a"].
    //   Base lands 3 coins at [0,0], [0,1], [0,2] (>= entryThreshold 3) -> enters "hold-spin"!
    //   Base has no award for "a" on 4 reels starting at reel 1 -> base pays 0.
    // - Hold & Spin:
    //   - initialSpins: 3, carryTriggerHolds: true (carries [0,0], [0,1], [0,2] @ deterministic 2M each)
    //   - multiplier: initial=1, increment=1, stepOn="spin", resetPerSpin=false
    //   - strips: reel 0..3 = ["a"], reel 4 = ["a", "a", "a", "a", "a", "coin"] (len 6).
    //     For reel 4: stops 0,1,2 -> ["a","a","a"] (0 coins); stops 3,4,5 -> 1 "coin" at row (5-stop).
    //     Once that cell on reel 4 is locked, future spins hitting that same row are already held;
    //     find a seed where Spin 1 & Spin 2 draw stop in 0..=2 (miss), Spin 3 draws stop in 3..=5
    //     (hits & locks 1 coin on the LAST spin, resetting 0 -> 3!), and Spins 4, 5, 6 draw stops in 0..=2 (miss).
    //   - Total spins played = 6 (Spins 1..6 run at 1x, 2x, 3x, 4x, 5x, 6x -> final current_multiplier = 6!).
    //   - Locked coins = 4 cells: [0,0], [0,1], [0,2], [4, r], each 2M -> 8M base.
    //   - multiplyCoins = false: 4 credits of 2M each = 8_000_000.
    //   - multiplyCoins = true:  4 credits of 2M * 6 = 12M each = 48_000_000.
    for (multiply_coins, expected_total, expected_per_coin) in [
        (false, 8_000_000_u128, 2_000_000_u64),
        (true, 48_000_000_u128, 12_000_000_u64),
    ] {
        let draft = json!({
            "version": 1,
            "evaluatorVersion": COMPOSED_VERSION,
            "streamVersion": 1,
            "id": "hold-spin-last-spin-reset",
            "modeId": "base",
            "dimensions": { "reels": 5, "rows": 3 },
            "modes": [
                {
                    "id": "base",
                    "symbols": ["a", "coin"],
                    "strips": [["coin"], ["a"], ["a"], ["a"], ["a"]],
                    "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
                    "awards": [{ "symbolId": "a", "count": 5, "amount": ["1"], "quantize": "exact" }],
                    "winRules": line_win_rules()
                },
                {
                    "id": "hold-spin",
                    "parent": "base",
                    "strips": [["a"], ["a"], ["a"], ["a"], ["a", "a", "a", "a", "a", "coin"]],
                    "gridEffects": {
                        "repeat": "none",
                        "limit": 0,
                        "actions": [{
                            "id": "lock-coins",
                            "kind": "lock",
                            "select": { "kind": "symbol", "id": "coin" },
                            "values": [["2000000", 1]]
                        }]
                    }
                }
            ],
            "features": [{
                "modeId": "hold-spin",
                "priority": 10,
                "trigger": { "symbolId": "coin", "from": ["base"], "entryThreshold": 3, "timing": "initial" },
                "behavior": {
                    "kind": "reset",
                    "initialSpins": 3,
                    "carryTriggerHolds": true,
                    "fullGridBonus": "50000000",
                    "multiplier": {
                        "initial": 1,
                        "increment": 1,
                        "stepOn": "spin",
                        "resetPerSpin": false,
                        "multiplyCoins": multiply_coins
                    }
                }
            }]
        });

        let snapshot = resolve_lines(&draft.to_string()).unwrap();
        // Find a natural seed exhibiting the exact trajectory:
        // spins-remaining: init 3 -> spin1(2) -> spin2(1) -> spin3(0) -> reset(3) -> spin4(2) -> spin5(1) -> spin6(0) -> settle!
        let target_trajectory = vec![3_u32, 2, 1, 0, 3, 2, 1, 0];
        let mut found = None;
        for s in 0..500_u64 {
            let round =
                play_resolved_round(&snapshot, seed_from_u64(s), snapshot.default_rules(None))
                    .unwrap();
            let traj: Vec<u32> = round
                .events()
                .iter()
                .filter_map(|e| match &e.payload {
                    Payload::VariableSet {
                        scope: Scope::Feature,
                        id,
                        value: Variable::Counter(v),
                        ..
                    } if id == "spins-remaining" => Some(*v),
                    _ => None,
                })
                .collect();
            if traj == target_trajectory {
                found = Some((s, round));
                break;
            }
        }
        let (seed_num, round) =
            found.expect("expected natural seed with exact last-spin reset trajectory");

        reconstruct_hold_spin_from_events_only(&round);
        assert_eq!(round.total().0, expected_total);

        // Verify counter-mode is "reset".
        assert!(round.events().iter().any(|e| matches!(
            &e.payload,
            Payload::VariableSet {
                scope: Scope::Feature,
                id,
                value: Variable::Text("reset"),
                ..
            } if id == "counter-mode"
        )));

        // Verify entry_seq and exact deferred credit IDs & amounts in canonical (col, row) order.
        let entry_seq = round
            .events()
            .iter()
            .find(|e| matches!(e.payload, Payload::FeatureEntered))
            .unwrap()
            .sequence;
        let awards: Vec<(&str, u64)> = round
            .events()
            .iter()
            .filter_map(|e| match &e.payload {
                Payload::AwardApplied { id, requested } => Some((id.as_str(), requested.0)),
                _ => None,
            })
            .collect();
        assert_eq!(awards.len(), 4);
        assert_eq!(
            awards[0],
            (
                format!("feat-{entry_seq}-lock-0-0").as_str(),
                expected_per_coin
            )
        );
        assert_eq!(
            awards[1],
            (
                format!("feat-{entry_seq}-lock-0-1").as_str(),
                expected_per_coin
            )
        );
        assert_eq!(
            awards[2],
            (
                format!("feat-{entry_seq}-lock-0-2").as_str(),
                expected_per_coin
            )
        );
        assert!(
            awards[3]
                .0
                .starts_with(&format!("feat-{entry_seq}-lock-4-"))
        );
        assert_eq!(awards[3].1, expected_per_coin);

        assert_fast_matches_play(&snapshot, seed_from_u64(seed_num), Amount(200_000_000));
    }
}

/// Fixture 2: Full grid on entry (`carryTriggerHolds: true` where all 15 active cells match
/// trigger on the base spin -> zero spins played, `current-multiplier` initialized to `initial`,
/// `carry-lock` emitted with all-`None` `before` and carried `after`, `fullGridBonus` credited
/// BEFORE per-cell `feat-<entrySeq>-lock-<col>-<row>` credits, both `multiplyCoins: false` and `true`).
#[test]
fn hand_calculated_hold_spin_full_grid_on_entry() {
    for (multiply_coins, expected_bonus, expected_coin, expected_total) in [
        (false, 50_000_000_u64, 2_000_000_u64, 80_000_000_u128),
        (true, 100_000_000_u64, 4_000_000_u64, 160_000_000_u128),
    ] {
        let draft = json!({
            "version": 1,
            "evaluatorVersion": COMPOSED_VERSION,
            "streamVersion": 1,
            "id": "hold-spin-full-on-entry",
            "modeId": "base",
            "dimensions": { "reels": 5, "rows": 3 },
            "modes": [
                {
                    "id": "base",
                    "symbols": ["a", "coin"],
                    "strips": [["coin"], ["coin"], ["coin"], ["coin"], ["coin"]],
                    "lines": [],
                    "awards": [],
                    "winRules": line_win_rules()
                },
                {
                    "id": "hold-spin",
                    "parent": "base",
                    "independentWeights": [["a", 1], ["coin", 1]],
                    "gridEffects": {
                        "repeat": "none",
                        "limit": 0,
                        "actions": [{
                            "id": "lock-coins",
                            "kind": "lock",
                            "select": { "kind": "symbol", "id": "coin" },
                            "values": [["2000000", 1]]
                        }]
                    }
                }
            ],
            "features": [{
                "modeId": "hold-spin",
                "priority": 10,
                "trigger": { "symbolId": "coin", "from": ["base"], "entryThreshold": 6, "timing": "initial" },
                "behavior": {
                    "kind": "reset",
                    "initialSpins": 3,
                    "carryTriggerHolds": true,
                    "fullGridBonus": "50000000",
                    "multiplier": {
                        "initial": 2,
                        "increment": 1,
                        "stepOn": "spin",
                        "resetPerSpin": false,
                        "multiplyCoins": multiply_coins
                    }
                }
            }]
        });

        let snapshot = resolve_lines(&draft.to_string()).unwrap();
        let round = play_resolved_round(&snapshot, seed_from_u64(42), snapshot.default_rules(None))
            .unwrap();
        reconstruct_hold_spin_from_events_only(&round);
        assert_eq!(round.total().0, expected_total);

        // Zero spins played inside the feature! (Only 1 SpinStarted in the entire round: the base spin.)
        let feature_spins = round
            .events()
            .iter()
            .filter(|e| matches!(e.payload, Payload::SpinStarted) && e.mode_path.len() > 1)
            .count();
        assert_eq!(feature_spins, 0, "full grid on entry must skip spin loop");

        // Verify current-multiplier initialized to 2 before carry-lock & settlement.
        let entry_seq = round
            .events()
            .iter()
            .find(|e| matches!(e.payload, Payload::FeatureEntered))
            .unwrap()
            .sequence;
        let carry_seq = round
            .events()
            .iter()
            .find(|e| {
                matches!(
                    &e.payload,
                    Payload::GridTransformed(t) if t.operation == "carry-lock"
                )
            })
            .unwrap()
            .sequence;
        let cur_mult_seq = round
            .events()
            .iter()
            .find(|e| {
                matches!(
                    &e.payload,
                    Payload::VariableSet {
                        scope: Scope::Feature,
                        id,
                        value: Variable::Counter(2),
                        ..
                    } if id == "current-multiplier"
                )
            })
            .unwrap()
            .sequence;
        assert!(entry_seq < cur_mult_seq && cur_mult_seq < carry_seq);

        // Verify spins-remaining went 3 -> 0 right after carry-lock.
        let rem_seq: Vec<u32> = round
            .events()
            .iter()
            .filter_map(|e| match &e.payload {
                Payload::VariableSet {
                    scope: Scope::Feature,
                    id,
                    value: Variable::Counter(v),
                    ..
                } if id == "spins-remaining" => Some(*v),
                _ => None,
            })
            .collect();
        assert_eq!(rem_seq, vec![3, 0]);

        // Verify exact settlement order: full-grid bonus first, then 15 coins in (col, row) order!
        let awards: Vec<(&str, u64)> = round
            .events()
            .iter()
            .filter_map(|e| match &e.payload {
                Payload::AwardApplied { id, requested } => Some((id.as_str(), requested.0)),
                _ => None,
            })
            .collect();
        assert_eq!(awards.len(), 16);
        assert_eq!(
            awards[0],
            (
                format!("feat-{entry_seq}-full-grid").as_str(),
                expected_bonus
            )
        );
        let mut idx = 1;
        for col in 0..5 {
            for row in 0..3 {
                assert_eq!(
                    awards[idx],
                    (
                        format!("feat-{entry_seq}-lock-{col}-{row}").as_str(),
                        expected_coin
                    )
                );
                idx += 1;
            }
        }

        // Canonical reopen produces byte-identical JSON.
        let reopened = read_canonical_lines(snapshot.canonical_math()).unwrap();
        let replayed =
            play_resolved_round(&reopened, seed_from_u64(42), reopened.default_rules(None))
                .unwrap();
        assert_eq!(
            serde_json::to_vec(&round).unwrap(),
            serde_json::to_vec(&replayed).unwrap()
        );
        assert_fast_matches_play(&snapshot, seed_from_u64(42), Amount(500_000_000));
    }
}

/// Fixture 3: Simultaneous Free Spins + Hold & Spin sibling triggers on one base spin.
/// Proves Hold & Spin carries from the FROZEN base trigger grid (`base_initial_grid` for `initial`,
/// `base_settled_grid` for `settled`), NOT the final grid left behind by Free Spins!
#[test]
fn hand_calculated_simultaneous_free_spins_and_hold_spin_frozen_base_carry() {
    // Base grid reveal:
    //   reel 0 = ["coin"], reel 1 = ["star"], reels 2..4 = ["a"] -> 3 "coin" on reel 0, 3 "star" on reel 1.
    // Base gridEffects:
    //   mystery on "a" at position [2, 0]? Even cleaner: `expand` on "coin" doesn't change reel 0,
    //   let's put a `mystery` on position [4, 2] refilling deterministic "coin" (weight 1)!
    //   So:
    //     - base_initial_grid has 3 coins: [0,0], [0,1], [0,2]
    //     - base_settled_grid has 4 coins: [0,0], [0,1], [0,2], [4,2]
    // Feature 1: "free-spins" (priority 100, Additive, 2 spins, strips ALL ["coin"] -> leaves 15 coins on grid!).
    //   Line award for "coin" on middle line: 1M * 1x = 1M per spin -> 2M across 2 Free Spins (and 0 on base since reel 1 is "star").
    // Feature 2: "hold-spin" (priority 50, Reset, 1 spin, strips ALL ["a"], carryTriggerHolds: true, coin value 5M).
    //   Because "hold-spin" runs SECOND (after Free Spins filled all 15 cells with "coin"),
    //   if it erroneously read Free Spins' final grid it would carry 15 coins (= 75M + full-grid bonus)!
    //   Instead:
    //     - Under timing: "initial": carries ONLY the 3 frozen base_initial_grid coins ([0,0], [0,1], [0,2]) -> 15M!
    //       Round total = 2M (Free Spins) + 15M (Hold & Spin) = 17M!
    //     - Under timing: "settled": carries ONLY the 4 frozen base_settled_grid coins ([0,0], [0,1], [0,2], [4,2]) -> 20M!
    //       Round total = 2M (Free Spins) + 20M (Hold & Spin) = 22M!
    for (timing, expected_carried, expected_total) in [
        ("initial", vec![[0, 0], [0, 1], [0, 2]], 17_000_000_u128),
        (
            "settled",
            vec![[0, 0], [0, 1], [0, 2], [4, 2]],
            22_000_000_u128,
        ),
    ] {
        let draft = json!({
            "version": 1,
            "evaluatorVersion": COMPOSED_VERSION,
            "streamVersion": 1,
            "id": "sibling-fs-and-hs",
            "modeId": "base",
            "dimensions": { "reels": 5, "rows": 3 },
            "modes": [
                {
                    "id": "base",
                    "symbols": ["a", "coin", "star"],
                    "strips": [["coin"], ["star"], ["a"], ["a"], ["a"]],
                    "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
                    "awards": [{ "symbolId": "coin", "count": 5, "amount": ["1"], "quantize": "exact" }],
                    "winRules": line_win_rules(),
                    "gridEffects": {
                        "repeat": "none",
                        "limit": 0,
                        "refill": [["coin", 1]],
                        "actions": [{
                            "id": "add-coin",
                            "kind": "mystery",
                            "select": { "kind": "position", "column": 4, "row": 2 }
                        }]
                    }
                },
                {
                    "id": "free-spins",
                    "parent": "base",
                    "strips": [["coin"], ["coin"], ["coin"], ["coin"], ["coin"]],
                    "gridEffects": null
                },
                {
                    "id": "hold-spin",
                    "parent": "base",
                    "strips": [["a"], ["a"], ["a"], ["a"], ["a"]],
                    "gridEffects": {
                        "repeat": "none",
                        "limit": 0,
                        "actions": [{
                            "id": "lock-coins",
                            "kind": "lock",
                            "select": { "kind": "symbol", "id": "coin" },
                            "values": [["5000000", 1]]
                        }]
                    }
                }
            ],
            "features": [
                {
                    "modeId": "free-spins",
                    "priority": 100,
                    "trigger": { "symbolId": "star", "from": ["base"], "entryThreshold": 3, "timing": "initial" },
                    "behavior": {
                        "kind": "additive",
                        "initialSpins": 2,
                        "retriggerThreshold": 15,
                        "retriggerSpins": 1,
                        "multiplier": {
                            "initial": 1,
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
                    "trigger": { "symbolId": "coin", "from": ["base"], "entryThreshold": 3, "timing": timing },
                    "behavior": {
                        "kind": "reset",
                        "initialSpins": 1,
                        "carryTriggerHolds": true,
                        "fullGridBonus": "99000000",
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

        let snapshot = resolve_lines(&draft.to_string()).unwrap();
        let round =
            play_resolved_round(&snapshot, seed_from_u64(9), snapshot.default_rules(None)).unwrap();
        reconstruct_hold_spin_from_events_only(&round);
        assert_eq!(round.total().0, expected_total);

        // Verify sibling execution order: free-spins first, then hold-spin.
        let entered: Vec<&str> = round
            .events()
            .iter()
            .filter(|e| matches!(e.payload, Payload::FeatureEntered))
            .map(|e| e.mode_path.last().unwrap().as_str())
            .collect();
        assert_eq!(entered, vec!["free-spins", "hold-spin"]);

        // Verify carry-lock carried ONLY the frozen base positions (never Free Spins' 15 coins!).
        let carry = round
            .events()
            .iter()
            .find_map(|e| match &e.payload {
                Payload::GridTransformed(t) if t.operation == "carry-lock" => Some(t),
                _ => None,
            })
            .expect("expected carry-lock transform");
        assert_eq!(carry.positions, expected_carried);

        assert_fast_matches_play(&snapshot, seed_from_u64(9), Amount(500_000_000));
    }
}

/// Fixture 4: All four `MaximumReturnPolicy` modes crossing `cap` specifically
/// DURING deferred locked coin settlement (proving locked coins do not count toward
/// `cap` until settlement, and `HardStop` terminates mid-settlement leaving remaining
/// locked coins unsettled).
#[test]
fn hand_calculated_cap_policies_crossing_during_deferred_coin_settlement() {
    // 2x2 grid (4 active cells):
    // - Base strips: [["coin"], ["coin"]] -> 4 coins on base reveal (no base win) -> triggers Hold & Spin.
    // - Hold & Spin:
    //   - carryTriggerHolds: true, fullGridBonus: 5M, coin values: 2M each (4 coins = 8M).
    //   - Raw settlement credits in order:
    //       1. feat-<seq>-full-grid: 5M  (running raw = 5M)
    //       2. feat-<seq>-lock-0-0:  2M  (running raw = 7M)
    //       3. feat-<seq>-lock-0-1:  2M  (running raw = 9M)
    //       4. feat-<seq>-lock-1-0:  2M  (running raw = 11M -> CROSSES cap = 10M!)
    //       5. feat-<seq>-lock-1-1:  2M  (running raw = 13M)
    let cap = Amount(10_000_000);

    let cases = [
        // (policy, completion, award_event_count, expected_raw, expected_credited, expected_pool_eligible)
        (
            None,
            Completion::HardCap,
            4_usize,
            10_000_000_u128,
            10_000_000_u128,
            true,
        ),
        (
            Some("capped-continuation"),
            Completion::Finished,
            5,
            13_000_000,
            10_000_000,
            true,
        ),
        (
            Some("natural-limit"),
            Completion::Finished,
            5,
            13_000_000,
            13_000_000,
            true,
        ),
        (
            Some("pool-exclusion"),
            Completion::Finished,
            5,
            13_000_000,
            13_000_000,
            false,
        ),
    ];

    for (
        policy,
        expected_completion,
        expected_awards,
        expected_raw,
        expected_credited,
        expected_eligible,
    ) in cases
    {
        let mut draft = json!({
            "version": 1,
            "evaluatorVersion": COMPOSED_VERSION,
            "streamVersion": 1,
            "id": "cap-during-coin-settlement",
            "modeId": "base",
            "dimensions": { "reels": 2, "rows": 2 },
            "modes": [
                {
                    "id": "base",
                    "symbols": ["a", "coin"],
                    "strips": [["coin"], ["coin"]],
                    "lines": [],
                    "awards": [],
                    "winRules": {
                        "between": "sum",
                        "stack": "highest",
                        "wilds": [],
                        "multipliers": [],
                        "rules": [{
                            "id": "paylines",
                            "kind": "line",
                            "direction": "left-to-right",
                            "minimum": 2,
                            "priority": 10,
                            "exclusive": false,
                            "overlap": true,
                            "within": "highest-per-path",
                            "symbols": [],
                            "awards": []
                        }]
                    }
                },
                {
                    "id": "hold-spin",
                    "parent": "base",
                    "strips": [["a"], ["a"]],
                    "gridEffects": {
                        "repeat": "none",
                        "limit": 0,
                        "actions": [{
                            "id": "lock-coins",
                            "kind": "lock",
                            "select": { "kind": "symbol", "id": "coin" },
                            "values": [["2000000", 1]]
                        }]
                    }
                }
            ],
            "features": [{
                "modeId": "hold-spin",
                "priority": 10,
                "trigger": { "symbolId": "coin", "from": ["base"], "entryThreshold": 2, "timing": "initial" },
                "behavior": {
                    "kind": "reset",
                    "initialSpins": 3,
                    "carryTriggerHolds": true,
                    "fullGridBonus": "5000000",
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
        if let Some(kind) = policy {
            draft["maximumReturnPolicy"] = json!({ "version": 1, "kind": kind });
        }

        let snapshot = resolve_lines(&draft.to_string()).unwrap();
        let round = play_resolved_round(
            &snapshot,
            seed_from_u64(1),
            snapshot.default_rules(Some(cap)),
        )
        .unwrap();
        reconstruct_hold_spin_from_events_only(&round);

        match round.events().last().unwrap().payload {
            Payload::RoundCompleted { reason } => assert_eq!(reason, expected_completion),
            ref other => panic!("expected RoundCompleted, got {other:?}"),
        }

        let award_events: Vec<(&str, u64, u64)> = round
            .events()
            .iter()
            .filter_map(|e| match &e.payload {
                Payload::AwardApplied { id, requested } => {
                    Some((id.as_str(), requested.0, e.delta.0))
                }
                _ => None,
            })
            .collect();
        assert_eq!(award_events.len(), expected_awards);
        assert_eq!(round.total().0, expected_credited);
        assert_eq!(round.pool_eligible(), expected_eligible);

        if policy.is_none() {
            // HardStop left [1, 1] unsettled and stopped before FeatureExited!
            assert!(
                !round
                    .events()
                    .iter()
                    .any(|e| matches!(e.payload, Payload::FeatureExited))
            );
            assert_eq!(award_events[3].1, 2_000_000);
            assert_eq!(award_events[3].2, 1_000_000);
        } else {
            let mr = round.maximum_return().unwrap();
            assert_eq!(mr.raw_award.0, expected_raw);
            assert_eq!(mr.credited_award.0, expected_credited);
            assert_eq!(mr.pool_eligible, expected_eligible);
        }

        assert_fast_matches_play(&snapshot, seed_from_u64(1), cap);
    }

    // Also verify locked coins do NOT count toward `cap` while being locked during spins:
    // Lock 2 coins @ 10M each (= 20M deferred!) on spin 1 with cap = 5M (HardStop):
    // Spin 1's 1M win MUST still be credited (and Spin 2 must STILL run and credit 1M!)
    // because the 20M locked coins are NOT credited until feature exit!
    let deferred_cap_draft = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "deferred-coins-dont-trigger-early-cap",
        "modeId": "base",
        "dimensions": { "reels": 3, "rows": 1 },
        "modes": [
            {
                "id": "base",
                "symbols": ["a", "coin"],
                "strips": [["coin"], ["a"], ["a"]],
                "lines": [{ "id": "row0", "rows": [0, 0, 0] }],
                "awards": [{ "symbolId": "a", "count": 2, "amount": ["1"], "quantize": "exact" }],
                "winRules": {
                    "between": "sum",
                    "stack": "highest",
                    "wilds": [],
                    "multipliers": [],
                    "rules": [{
                        "id": "scatter-a",
                        "kind": "scatter",
                        "direction": "left-to-right",
                        "minimum": 2,
                        "priority": 10,
                        "exclusive": false,
                        "overlap": true,
                        "within": "highest-per-path",
                        "symbols": ["a"],
                        "awards": [{ "count": 2, "amount": "1000000" }]
                    }]
                }
            },
            {
                "id": "hold-spin",
                "parent": "base",
                "strips": [["a"], ["a"], ["a"]],
                "gridEffects": {
                    "repeat": "none",
                    "limit": 0,
                    "actions": [{
                        "id": "lock-coins",
                        "kind": "lock",
                        "select": { "kind": "symbol", "id": "coin" },
                        "values": [["10000000", 1]]
                    }]
                }
            }
        ],
        "features": [{
            "modeId": "hold-spin",
            "priority": 10,
            "trigger": { "symbolId": "coin", "from": ["base"], "entryThreshold": 1, "timing": "initial" },
            "behavior": {
                "kind": "reset",
                "initialSpins": 2,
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
    let dc_snap = resolve_lines(&deferred_cap_draft.to_string()).unwrap();
    let dc_round = play_resolved_round(
        &dc_snap,
        seed_from_u64(0),
        dc_snap.default_rules(Some(Amount(5_000_000))),
    )
    .unwrap();
    reconstruct_hold_spin_from_events_only(&dc_round);
    // Base spin pays 1M (2 "a"), then Hold & Spin carries [0,0] @ 10M (NOT credited yet!),
    // Spin 1 pays 1M (total 2M), Spin 2 pays 1M (total 3M), THEN settlement credits [0,0] @ 10M
    // which clamps delta to 2M -> HardCap @ 5M!
    let feature_spins = dc_round
        .events()
        .iter()
        .filter(|e| matches!(e.payload, Payload::SpinStarted) && e.mode_path.len() > 1)
        .count();
    assert_eq!(feature_spins, 2);
    assert_eq!(dc_round.total().0, 5_000_000);
    assert_fast_matches_play(&dc_snap, seed_from_u64(0), Amount(5_000_000));
}

/// Fixture 5: Non-5x3 (`6x4` with inactive cells) Hold & Spin verifying full-grid triggers on
/// all 22 active cells (skipping inactive cells), independent reveals skip both held and inactive
/// cells, and `fast_outcome` matches `play_resolved_round` bit-for-bit.
#[test]
fn hand_calculated_6x4_layout_hold_spin_skips_inactive_cells() {
    // 6x4 with 2 inactive cells [0, 3] and [5, 0] => 22 active cells!
    // Base: independent weights [["coin", 1]] -> all 22 active cells are "coin" (22 draws!).
    //   Enters Hold & Spin with carryTriggerHolds: false, initialSpins: 3, fullGridBonus: 100M.
    //   Hold & Spin: independent weights [["a", 1], ["coin", 2]], lock coin value = 1M.
    //   Let's also test a deterministic full-grid on Spin 1 (weights [["coin", 1]] -> 22 active cells locked on Spin 1 ->
    //   immediate early exit with spins-remaining 2 -> 0, fullGridBonus 100M + 22 * 1M = 122M!).
    let det_6x4 = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "hs-6x4-layout",
        "modeId": "base",
        "dimensions": { "reels": 6, "rows": 4 },
        "layout": { "heights": [4, 4, 4, 4, 4, 4], "inactive": [[0, 3], [5, 0]] },
        "modes": [
            {
                "id": "base",
                "symbols": ["a", "coin"],
                "independentWeights": [["coin", 1]],
                "lines": [],
                "awards": [],
                "winRules": line_win_rules()
            },
            {
                "id": "hold-spin",
                "parent": "base",
                "independentWeights": [["coin", 1]],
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
            "trigger": { "symbolId": "coin", "from": ["base"], "entryThreshold": 6, "timing": "initial" },
            "behavior": {
                "kind": "reset",
                "initialSpins": 3,
                "carryTriggerHolds": false,
                "fullGridBonus": "100000000",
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
    let snap = resolve_lines(&det_6x4.to_string()).unwrap();
    let round = play_resolved_round(&snap, seed_from_u64(3), snap.default_rules(None)).unwrap();
    reconstruct_hold_spin_from_events_only(&round);
    // 100M fullGridBonus + 22 * 1M locked coins = 122M, with ONLY 1 feature spin played!
    assert_eq!(round.total().0, 122_000_000);
    let feature_spins = round
        .events()
        .iter()
        .filter(|e| matches!(e.payload, Payload::SpinStarted) && e.mode_path.len() > 1)
        .count();
    assert_eq!(feature_spins, 1);
    // Total draws = 22 (base reveal) + 22 (spin 1 reveal) + 22 (spin 1 lock) = 66 draws (inactive skipped!).
    let total_draws = round
        .events()
        .iter()
        .filter(|e| matches!(e.payload, Payload::Drawn { .. }))
        .count();
    assert_eq!(total_draws, 66);
    assert_fast_matches_play(&snap, seed_from_u64(3), Amount(500_000_000));

    // 2. Also test Reset feature with StepLimit parity (`initialSpins = 5000` -> exceeds MAX_STEPS_V8).
    let step_limit_hs = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "hs-step-limit",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "modes": [
            {
                "id": "base",
                "symbols": ["a", "coin"],
                "strips": [["coin"], ["a"], ["a"], ["a"], ["a"]],
                "lines": [],
                "awards": [],
                "winRules": line_win_rules()
            },
            {
                "id": "hold-spin",
                "parent": "base",
                "strips": [["a"], ["a"], ["a"], ["a"], ["a"]],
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
            "trigger": { "symbolId": "coin", "from": ["base"], "entryThreshold": 3, "timing": "initial" },
            "behavior": {
                "kind": "reset",
                "initialSpins": 5000,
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
    let sl_snap = resolve_lines(&step_limit_hs.to_string()).unwrap();
    assert_eq!(
        play_resolved_round(&sl_snap, seed_from_u64(0), sl_snap.default_rules(None)).err(),
        Some(RoundError::StepLimit)
    );
    assert_eq!(
        fast_outcome_with_draws(&sl_snap, seed_from_u64(0), Amount(50_000_000)).err(),
        Some(RoundError::StepLimit)
    );

    // 3. Also test Reset feature where `Hold(scope: feature)` fills non-coin cells so all active cells
    //    become feature-held: triggers early exit + fullGridBonus + deferred credits ONLY for locked coins!
    let mixed_hold_lock = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "hs-mixed-hold-lock",
        "modeId": "base",
        "dimensions": { "reels": 2, "rows": 2 },
        "modes": [
            {
                "id": "base",
                "symbols": ["a", "coin"],
                "strips": [["coin"], ["a"]],
                "lines": [],
                "awards": [],
                "winRules": {
                    "between": "sum",
                    "stack": "highest",
                    "wilds": [],
                    "multipliers": [],
                    "rules": [{
                        "id": "paylines",
                        "kind": "line",
                        "direction": "left-to-right",
                        "minimum": 2,
                        "priority": 10,
                        "exclusive": false,
                        "overlap": true,
                        "within": "highest-per-path",
                        "symbols": [],
                        "awards": []
                    }]
                }
            },
            {
                "id": "hold-spin",
                "parent": "base",
                "strips": [["a"], ["a"]],
                "gridEffects": {
                    "repeat": "none",
                    "limit": 0,
                    "actions": [
                        {
                            "id": "lock-coins",
                            "kind": "lock",
                            "select": { "kind": "symbol", "id": "coin" },
                            "values": [["3000000", 1]]
                        },
                        {
                            "id": "hold-a",
                            "kind": "hold",
                            "select": { "kind": "symbol", "id": "a" },
                            "scope": "feature"
                        }
                    ]
                }
            }
        ],
        "features": [{
            "modeId": "hold-spin",
            "priority": 10,
            "trigger": { "symbolId": "coin", "from": ["base"], "entryThreshold": 2, "timing": "initial" },
            "behavior": {
                "kind": "reset",
                "initialSpins": 3,
                "carryTriggerHolds": true,
                "fullGridBonus": "10000000",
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
    let m_snap = resolve_lines(&mixed_hold_lock.to_string()).unwrap();
    let m_round =
        play_resolved_round(&m_snap, seed_from_u64(0), m_snap.default_rules(None)).unwrap();
    reconstruct_hold_spin_from_events_only(&m_round);
    // Carried 2 coins ([0,0], [0,1] @ 3M = 6M); Spin 1 holds [1,0], [1,1] via feature-hold ->
    // all 4 active cells held -> early exit + fullGridBonus (10M) + 2 locked coin credits (6M) = 16M!
    assert_eq!(m_round.total().0, 16_000_000);
    assert_fast_matches_play(&m_snap, seed_from_u64(0), Amount(50_000_000));
}

/// Fixture 6: Forced Hold & Spin scenario helpers (`forced_composed_round`):
/// - forced entry with 0 base coins (`carryTriggerHolds: true` skips empty `carry-lock`)
/// - `forced_base_symbol` for full grid on entry
/// - `force_final_spin_reset` for deterministic last-spin reset
/// - `force_hold_spin_full_grid` for deterministic mid-feature full-grid bonus
#[test]
fn forced_hold_spin_scenario_helpers() {
    let draft = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "forced-hs-helpers",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "modes": [
            {
                "id": "base",
                "symbols": ["a", "coin"],
                "strips": [["a"], ["a"], ["a"], ["a"], ["a"]],
                "lines": [],
                "awards": [],
                "winRules": line_win_rules()
            },
            {
                "id": "hold-spin",
                "parent": "base",
                "strips": [["a"], ["a"], ["a"], ["a"], ["a"]],
                "gridEffects": {
                    "repeat": "none",
                    "limit": 0,
                    "actions": [{
                        "id": "lock-coins",
                        "kind": "lock",
                        "select": { "kind": "symbol", "id": "coin" },
                        "values": [["2000000", 1]]
                    }]
                }
            }
        ],
        "features": [{
            "modeId": "hold-spin",
            "priority": 10,
            "trigger": { "symbolId": "coin", "from": ["base"], "entryThreshold": 6, "timing": "initial" },
            "behavior": {
                "kind": "reset",
                "initialSpins": 3,
                "carryTriggerHolds": true,
                "fullGridBonus": "40000000",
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
    let snap = resolve_lines(&draft.to_string()).unwrap();

    // 1. Forced entry with 0 base coins -> enters Hold & Spin, skips carry-lock, plays 3 empty spins, pays 0.
    let entry_only = forced_composed_round(
        &snap,
        seed_from_u64(0),
        snap.default_rules(None),
        None,
        ForcedComposedOptions {
            force_enter_features: vec!["hold-spin".into()],
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(entry_only.events().last().unwrap().running_total.0, 0);
    assert!(
        !entry_only.events().iter().any(
            |e| matches!(&e.payload, Payload::GridTransformed(t) if t.operation == "carry-lock")
        )
    );

    // 2. Forced base symbol = "coin" -> full grid on entry via carry-lock (40M + 15*2M = 70M, 0 feature spins!).
    let full_entry = forced_composed_round(
        &snap,
        seed_from_u64(0),
        snap.default_rules(None),
        None,
        ForcedComposedOptions {
            forced_base_symbol: Some("coin".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(
        full_entry.events().last().unwrap().running_total.0,
        70_000_000
    );

    // 3. Forced last-spin reset -> plays 3 spins, forces 1 coin on spin 3 ([0, 0]), resets 0 -> 3,
    //    plays 3 more spins (6 total!), settles 1 coin = 2M!
    let last_reset = forced_composed_round(
        &snap,
        seed_from_u64(0),
        snap.default_rules(None),
        None,
        ForcedComposedOptions {
            force_enter_features: vec!["hold-spin".into()],
            force_final_spin_reset: true,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(
        last_reset.events().last().unwrap().running_total.0,
        2_000_000
    );
    let rem_traj: Vec<u32> = last_reset
        .events()
        .iter()
        .filter_map(|e| match &e.payload {
            Payload::VariableSet {
                scope: Scope::Feature,
                id,
                value: Variable::Counter(v),
                ..
            } if id == "spins-remaining" => Some(*v),
            _ => None,
        })
        .collect();
    assert_eq!(rem_traj, vec![3, 2, 1, 0, 3, 2, 1, 0]);

    // 4. Forced full grid inside Hold & Spin -> Spin 1 fills all 15 cells via forced-grid,
    //    lock locks all 15 cells, exits immediately with 40M + 30M = 70M!
    let mid_full = forced_composed_round(
        &snap,
        seed_from_u64(0),
        snap.default_rules(None),
        None,
        ForcedComposedOptions {
            force_enter_features: vec!["hold-spin".into()],
            force_hold_spin_full_grid: true,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(
        mid_full.events().last().unwrap().running_total.0,
        70_000_000
    );
    let spins = mid_full
        .events()
        .iter()
        .filter(|e| matches!(e.payload, Payload::SpinStarted) && e.mode_path.len() > 1)
        .count();
    assert_eq!(spins, 1);
}

/// Fixture 7: Differential fuzzing (thousands of seeds) across cyclic/independent Hold & Spin,
/// simultaneous Free Spins + Hold & Spin, `carryTriggerHolds` true/false, `multiplyCoins` true/false,
/// cascades inside Hold & Spin, 6x4 non-rectangular layout, and all 4 `MaximumReturnPolicy` modes!
#[test]
fn differential_fuzz_hold_spin_fast_matches_play() {
    let mut suite: Vec<(&str, Value, Amount, u64)> = Vec::new();

    // Suite A: 5x3 Cyclic Hold & Spin with carryTriggerHolds: true, fullGridBonus, multiplyCoins: true,
    // across all 4 cap policies (low cap 12M to cross cap during settlement frequently!).
    let cyclic_hs = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "fuzz-cyclic-hs",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "modes": [
            {
                "id": "base",
                "symbols": ["a", "b", "coin"],
                "strips": [
                    ["a", "coin", "b", "coin", "a"],
                    ["coin", "a", "coin", "b", "a"],
                    ["b", "coin", "a", "coin", "b"],
                    ["a", "b", "coin", "a", "coin"],
                    ["coin", "b", "a", "coin", "a"]
                ],
                "lines": [
                    { "id": "top", "rows": [0, 0, 0, 0, 0] },
                    { "id": "mid", "rows": [1, 1, 1, 1, 1] },
                    { "id": "bot", "rows": [2, 2, 2, 2, 2] }
                ],
                "awards": [
                    { "symbolId": "a", "count": 3, "amount": ["0.5"], "quantize": "exact" },
                    { "symbolId": "b", "count": 3, "amount": ["1"], "quantize": "exact" }
                ],
                "winRules": line_win_rules()
            },
            {
                "id": "hold-spin",
                "parent": "base",
                "strips": [
                    ["a", "a", "coin", "b", "a", "coin"],
                    ["a", "coin", "a", "b", "coin", "a"],
                    ["b", "a", "a", "coin", "a", "b"],
                    ["a", "b", "coin", "a", "a", "coin"],
                    ["a", "a", "b", "coin", "a", "a"]
                ],
                "gridEffects": {
                    "repeat": "none",
                    "limit": 0,
                    "actions": [{
                        "id": "lock-coins",
                        "kind": "lock",
                        "select": { "kind": "symbol", "id": "coin" },
                        "values": [["1000000", 4], ["2500000", 2], ["5000000", 1]]
                    }]
                }
            }
        ],
        "features": [{
            "modeId": "hold-spin",
            "priority": 10,
            "trigger": { "symbolId": "coin", "from": ["base"], "entryThreshold": 4, "timing": "initial" },
            "behavior": {
                "kind": "reset",
                "initialSpins": 3,
                "carryTriggerHolds": true,
                "fullGridBonus": "25000000",
                "multiplier": {
                    "initial": 1,
                    "increment": 1,
                    "stepOn": "spin",
                    "resetPerSpin": false,
                    "multiplyCoins": true
                }
            }
        }]
    });
    for policy in [
        None,
        Some("capped-continuation"),
        Some("natural-limit"),
        Some("pool-exclusion"),
    ] {
        let mut d = cyclic_hs.clone();
        if let Some(kind) = policy {
            d["maximumReturnPolicy"] = json!({ "version": 1, "kind": kind });
        }
        suite.push(("cyclic-hs-5x3", d, Amount(12_000_000), 250));
    }

    // Suite B: Independent Hold & Spin with cascades, carryTriggerHolds: false,
    // stepOn: "cascade" (both resetPerSpin: false & true, multiplyCoins: false & true).
    for (reset_per_spin, multiply_coins) in [(false, false), (true, true)] {
        let indep_cascade_hs = json!({
            "version": 1,
            "evaluatorVersion": COMPOSED_VERSION,
            "streamVersion": 1,
            "id": "fuzz-indep-cascade-hs",
            "modeId": "base",
            "dimensions": { "reels": 5, "rows": 3 },
            "modes": [
                {
                    "id": "base",
                    "symbols": ["a", "b", "coin"],
                    "independentWeights": [["a", 4], ["b", 3], ["coin", 3]],
                    "lines": [
                        { "id": "top", "rows": [0, 0, 0, 0, 0] },
                        { "id": "mid", "rows": [1, 1, 1, 1, 1] },
                        { "id": "bot", "rows": [2, 2, 2, 2, 2] }
                    ],
                    "awards": [
                        { "symbolId": "a", "count": 3, "amount": ["0.5"], "quantize": "exact" },
                        { "symbolId": "b", "count": 3, "amount": ["1"], "quantize": "exact" }
                    ],
                    "winRules": line_win_rules()
                },
                {
                    "id": "hold-spin",
                    "parent": "base",
                    "independentWeights": [["a", 5], ["b", 3], ["coin", 2]],
                    "gridEffects": {
                        "repeat": "cascade",
                        "limit": 3,
                        "refill": [["a", 4], ["b", 3], ["coin", 2]],
                        "actions": [{
                            "id": "lock-coins",
                            "kind": "lock",
                            "select": { "kind": "symbol", "id": "coin" },
                            "values": [["500000", 3], ["2000000", 1]]
                        }]
                    }
                }
            ],
            "features": [{
                "modeId": "hold-spin",
                "priority": 10,
                "trigger": { "symbolId": "coin", "from": ["base"], "entryThreshold": 5, "timing": "accumulated" },
                "behavior": {
                    "kind": "reset",
                    "initialSpins": 3,
                    "carryTriggerHolds": false,
                    "fullGridBonus": "20000000",
                    "multiplier": {
                        "initial": 2,
                        "increment": 1,
                        "stepOn": "cascade",
                        "resetPerSpin": reset_per_spin,
                        "multiplyCoins": multiply_coins
                    }
                }
            }],
            "maximumReturnPolicy": { "version": 1, "kind": "capped-continuation" }
        });
        suite.push((
            "indep-cascade-hs",
            indep_cascade_hs,
            Amount(15_000_000),
            250,
        ));
    }

    // Suite C: Simultaneous Free Spins + Hold & Spin sibling triggers (both initial & settled timings)
    // across all 4 cap policies.
    let siblings = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "fuzz-siblings-fs-hs",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "modes": [
            {
                "id": "base",
                "symbols": ["a", "b", "coin", "star"],
                "independentWeights": [["a", 3], ["b", 2], ["coin", 3], ["star", 2]],
                "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
                "awards": [
                    { "symbolId": "a", "count": 3, "amount": ["1"], "quantize": "exact" },
                    { "symbolId": "b", "count": 3, "amount": ["2"], "quantize": "exact" }
                ],
                "winRules": line_win_rules(),
                "gridEffects": {
                    "repeat": "cascade",
                    "limit": 2,
                    "refill": [["a", 3], ["b", 2], ["coin", 3], ["star", 2]],
                    "actions": []
                }
            },
            {
                "id": "free-spins",
                "parent": "base",
                "independentWeights": [["a", 4], ["b", 3], ["coin", 2], ["star", 1]],
                "gridEffects": null
            },
            {
                "id": "hold-spin",
                "parent": "base",
                "independentWeights": [["a", 6], ["coin", 2]],
                "gridEffects": {
                    "repeat": "none",
                    "limit": 0,
                    "actions": [{
                        "id": "lock-coins",
                        "kind": "lock",
                        "select": { "kind": "symbol", "id": "coin" },
                        "values": [["1000000", 2], ["3000000", 1]]
                    }]
                }
            }
        ],
        "features": [
            {
                "modeId": "free-spins",
                "priority": 100,
                "trigger": { "symbolId": "star", "from": ["base"], "entryThreshold": 3, "timing": "initial" },
                "behavior": {
                    "kind": "additive",
                    "initialSpins": 3,
                    "retriggerThreshold": 4,
                    "retriggerSpins": 2,
                    "multiplier": {
                        "initial": 1,
                        "increment": 1,
                        "stepOn": "spin",
                        "resetPerSpin": false,
                        "multiplyCoins": false
                    }
                }
            },
            {
                "modeId": "hold-spin",
                "priority": 50,
                "trigger": { "symbolId": "coin", "from": ["base"], "entryThreshold": 4, "timing": "settled" },
                "behavior": {
                    "kind": "reset",
                    "initialSpins": 3,
                    "carryTriggerHolds": true,
                    "fullGridBonus": "30000000",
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
    for policy in [
        None,
        Some("capped-continuation"),
        Some("natural-limit"),
        Some("pool-exclusion"),
    ] {
        let mut d = siblings.clone();
        if let Some(kind) = policy {
            d["maximumReturnPolicy"] = json!({ "version": 1, "kind": kind });
        }
        suite.push(("siblings-fs-hs", d, Amount(10_000_000), 200));
    }

    // Suite D: 6x4 Non-rectangular Layout Hold & Spin (independent + Ways + extra spin hold + collect + lock).
    let layout_6x4_hs = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "fuzz-6x4-layout-hs",
        "modeId": "base",
        "dimensions": { "reels": 6, "rows": 4 },
        "layout": { "heights": [3, 4, 4, 4, 4, 3], "inactive": [[2, 0], [3, 3]] },
        "modes": [
            {
                "id": "base",
                "symbols": ["a", "b", "coin", "gem"],
                "independentWeights": [["a", 4], ["b", 3], ["coin", 3], ["gem", 1]],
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
                        "awards": [{ "count": 3, "amount": "200000" }]
                    }]
                }
            },
            {
                "id": "hold-spin",
                "parent": "base",
                "independentWeights": [["a", 6], ["b", 4], ["coin", 3], ["gem", 1]],
                "gridEffects": {
                    "repeat": "none",
                    "limit": 0,
                    "actions": [
                        {
                            "id": "lock-coins",
                            "kind": "lock",
                            "select": { "kind": "symbol", "id": "coin" },
                            "values": [["500000", 3], ["2000000", 1]]
                        },
                        {
                            "id": "collect-gems",
                            "kind": "collect",
                            "select": { "kind": "symbol", "id": "gem" },
                            "values": [["1000000", 1]]
                        },
                        {
                            "id": "hold-b-spin",
                            "kind": "hold",
                            "select": { "kind": "symbol", "id": "b" },
                            "scope": "spin"
                        }
                    ]
                }
            }
        ],
        "features": [{
            "modeId": "hold-spin",
            "priority": 10,
            "trigger": { "symbolId": "coin", "from": ["base"], "entryThreshold": 6, "timing": "initial" },
            "behavior": {
                "kind": "reset",
                "initialSpins": 3,
                "carryTriggerHolds": true,
                "fullGridBonus": "40000000",
                "multiplier": {
                    "initial": 1,
                    "increment": 1,
                    "stepOn": "spin",
                    "resetPerSpin": false,
                    "multiplyCoins": true
                }
            }
        }]
    });
    suite.push(("layout-6x4-hs", layout_6x4_hs, Amount(20_000_000), 300));

    let mut total_seeds = 0_u64;
    let mut saw_hold_spin_entries = 0_u64;
    let mut saw_simultaneous_siblings = 0_u64;
    for (label, draft, cap, count) in suite {
        let snapshot = resolve_lines(&draft.to_string()).unwrap_or_else(|e| {
            panic!("failed to resolve {label}: {e}");
        });
        for s in 0..count {
            let seed = seed_from_u64(s + 5000);
            assert_fast_matches_play(&snapshot, seed, cap);
            total_seeds += 1;
            if s < 25 {
                match play_resolved_round(&snapshot, seed, snapshot.default_rules(Some(cap))) {
                    Ok(round) => {
                        reconstruct_hold_spin_from_events_only(&round);
                        let entered: Vec<&str> = round
                            .events()
                            .iter()
                            .filter(|e| matches!(e.payload, Payload::FeatureEntered))
                            .map(|e| e.mode_path.last().unwrap().as_str())
                            .collect();
                        if entered.contains(&"hold-spin") {
                            saw_hold_spin_entries += 1;
                        }
                        if entered.len() >= 2 {
                            saw_simultaneous_siblings += 1;
                        }
                    }
                    Err(RoundError::StepLimit) => {}
                    Err(other) => panic!("unexpected error on {label}: {other:?}"),
                }
            }
        }
    }
    assert!(total_seeds >= 2_500);
    assert!(
        saw_hold_spin_entries > 20,
        "expected frequent Hold & Spin entries in fuzz suite, saw {saw_hold_spin_entries}"
    );
    assert!(
        saw_simultaneous_siblings > 0,
        "expected simultaneous sibling triggers in fuzz suite"
    );
}

/// Fixture 8: Verify serialized `GeneratedRound` JSON schema for a full Hold & Spin lifecycle
/// (`carry-lock` -> reveal with `heldCells` & `lockedValues` -> `lock` -> `fullGridBonus` ->
/// deferred `feat-<seq>-lock-<col>-<row>` credits -> `feature-exited`) and `HardCap` mid-settlement.
#[test]
fn serialized_hold_spin_json_contract_vectors() {
    let draft = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "hs-json-vector",
        "modeId": "base",
        "dimensions": { "reels": 2, "rows": 2 },
        "modes": [
            {
                "id": "base",
                "symbols": ["a", "coin"],
                "strips": [["coin"], ["a"]],
                "lines": [],
                "awards": [],
                "winRules": {
                    "between": "sum",
                    "stack": "highest",
                    "wilds": [],
                    "multipliers": [],
                    "rules": [{
                        "id": "paylines",
                        "kind": "line",
                        "direction": "left-to-right",
                        "minimum": 2,
                        "priority": 10,
                        "exclusive": false,
                        "overlap": true,
                        "within": "highest-per-path",
                        "symbols": [],
                        "awards": []
                    }]
                }
            },
            {
                "id": "hold-spin",
                "parent": "base",
                "strips": [["a"], ["coin"]],
                "gridEffects": {
                    "repeat": "none",
                    "limit": 0,
                    "actions": [{
                        "id": "lock-coins",
                        "kind": "lock",
                        "select": { "kind": "symbol", "id": "coin" },
                        "values": [["2000000", 1]]
                    }]
                }
            }
        ],
        "features": [{
            "modeId": "hold-spin",
            "priority": 10,
            "trigger": { "symbolId": "coin", "from": ["base"], "entryThreshold": 2, "timing": "initial" },
            "behavior": {
                "kind": "reset",
                "initialSpins": 3,
                "carryTriggerHolds": true,
                "fullGridBonus": "5000000",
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
    let snap = resolve_lines(&draft.to_string()).unwrap();

    // 1. Full completion: carry [0,0],[0,1] -> spin 1 reveals with heldCells + lockedValues ->
    //    lock locks [1,0],[1,1] -> fullGridBonus (5M) + 4 coins (8M) = 13M.
    let full_round =
        play_resolved_round(&snap, seed_from_u64(0), snap.default_rules(None)).unwrap();
    reconstruct_hold_spin_from_events_only(&full_round);
    assert_eq!(full_round.total().0, 13_000_000);
    let full_json: Value = serde_json::to_value(&full_round).unwrap();
    assert_eq!(full_json["evaluatorVersion"], COMPOSED_VERSION);
    assert_eq!(full_json["dimensions"], json!({ "reels": 2, "rows": 2 }));
    assert_eq!(full_json["total"], "13000000");

    // 2. HardCap mid-settlement at cap = 10M (stops on 3rd coin [1,0], leaving [1,1] unsettled).
    let cap_round = play_resolved_round(
        &snap,
        seed_from_u64(0),
        snap.default_rules(Some(Amount(10_000_000))),
    )
    .unwrap();
    reconstruct_hold_spin_from_events_only(&cap_round);
    assert_eq!(cap_round.total().0, 10_000_000);
    let cap_json: Value = serde_json::to_value(&cap_round).unwrap();
    assert_eq!(cap_json["total"], "10000000");
    assert_eq!(
        cap_json["events"].as_array().unwrap().last().unwrap()["payload"],
        json!({ "kind": "round-completed", "reason": "hard-cap" })
    );
    assert_fast_matches_play(&snap, seed_from_u64(0), Amount(10_000_000));
}
