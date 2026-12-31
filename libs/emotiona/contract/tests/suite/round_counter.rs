use std::collections::BTreeMap;

use emotiona_contract::{
    Amount, Share,
    composed::{
        BASE_WAGER, ForcedComposedOptions, fast_outcome, fast_outcome_with_draws,
        forced_composed_round,
    },
    feasibility::{Blocker, DiversityMinima, ExactTarget, PlanInput, assess, inspect_support},
    optimization::{
        AwardBounds, Constraints, Method,
        genetic::{GeneticConfig, GeneticSearch, GeneticSettings, PriorityWeights},
    },
    resolution::{read_canonical_lines, resolve_lines},
    round::{
        Payload, ROUND_VERSION, RoundCounterState, RoundError, Rules, STATEFUL_ROUND_VERSION,
        Scope, Variable, play_resolved_round, play_resolved_round_bounded,
        play_resolved_round_with_counter,
    },
    round_counter::{
        ROUND_COUNTER_ACTION_ID, ROUND_COUNTER_THRESHOLD, enumerate_round_counter,
        fast_outcome_with_counter,
    },
};
use serde_json::{Value, json};

fn sample_round_counter_draft(
    strips: Value,
    awards: Value,
    include_crossing_prize: bool,
    crossing_prize: &str,
) -> Value {
    let mut rules = vec![json!({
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
    })];
    if include_crossing_prize {
        rules.push(json!({
            "id": "crossing-prize",
            "kind": "scatter",
            "direction": "left-to-right",
            "minimum": 1,
            "priority": 5,
            "exclusive": false,
            "overlap": true,
            "within": "highest",
            "symbols": ["W"],
            "awards": [{ "count": 1, "amount": crossing_prize }]
        }));
    }
    json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "round-counter-fixture",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "winRules": {
            "between": "sum",
            "stack": "highest",
            "wilds": [{ "symbolId": "W", "excludes": [], "ownPay": include_crossing_prize }],
            "multipliers": [],
            "rules": rules
        },
        "gridEffects": {
            "repeat": "none",
            "limit": 0,
            "actions": [],
            "roundCounter": {
                "markerSymbolId": "M",
                "wildSymbolId": "W",
                "threshold": 7
            }
        },
        "modes": [{
            "id": "base",
            "symbols": ["A", "B", "M", "W"],
            "strips": strips,
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": awards
        }],
        "features": []
    })
}

fn find_seed_with_stops(
    snap: &emotiona_contract::resolution::ResolvedSnapshot,
    entry: u32,
    cap: Amount,
    target_visible: u32,
) -> [u8; 32] {
    let rules = Rules {
        step_limit: snap.default_step_limit(),
        cap: Some(cap),
    };
    for i in 0_u32..50_000 {
        let mut seed = [0_u8; 32];
        seed[..4].copy_from_slice(&i.to_be_bytes());
        let round =
            play_resolved_round_with_counter(snap, seed, rules, Some(entry)).expect("valid round");
        if round.round_counter().expect("counter state").visible == target_visible {
            return seed;
        }
    }
    panic!("no seed found with visible markers = {target_visible}");
}

#[test]
fn marker_sequence_2_2_1_2_2_from_zero_converts_only_on_fourth_and_ends_at_two() {
    // Strip setup so reels can produce 0, 1, or 2 visible markers on the 5x3 grid:
    // Reel 0: ["M", "B", "B", "B"] -> stop 0 shows 1 M (at row 0), stop 1 shows 0 M, stop 2 shows 1 M (row 2), stop 3 shows 1 M (row 1)
    // Reel 1: ["M", "B", "B", "B"] -> 0 or 1 M
    // Reels 2..4: ["B", "B", "B"] -> 0 M
    // So visible markers on any spin are in {0, 1, 2}.
    let draft = sample_round_counter_draft(
        json!([
            ["M", "B", "B", "B"],
            ["M", "B", "B", "B"],
            ["B", "B", "B"],
            ["B", "B", "B"],
            ["B", "B", "B"]
        ]),
        json!([{ "symbolId": "A", "count": 3, "amount": ["10"], "quantize": "exact" }]),
        true,
        "2000000",
    );
    let snap = resolve_lines(&draft.to_string()).expect("valid round-counter draft");
    let canonical = read_canonical_lines(snap.canonical_math()).expect("canonical round-trip");
    assert_eq!(canonical.math_hash(), snap.math_hash());

    let cap = Amount(20 * BASE_WAGER.0);
    let rules = Rules {
        step_limit: snap.default_step_limit(),
        cap: Some(cap),
    };

    // Sequence of visible marker counts: 2, 2, 1, 2, 2 starting from counter = 0.
    let sequence = [2_u32, 2, 1, 2, 2];
    let expected = [
        (0_u32, 2_u32, 2_u32, false, Amount(0)),
        (2, 2, 4, false, Amount(0)),
        (4, 1, 5, false, Amount(0)),
        (5, 2, 0, true, Amount(2 * BASE_WAGER.0)),
        (0, 2, 2, false, Amount(0)),
    ];

    let mut counter = 0_u32;
    for (spin_idx, (&target_visible, &(exp_entry, exp_vis, exp_exit, exp_conv, exp_pay))) in
        sequence.iter().zip(&expected).enumerate()
    {
        let seed = find_seed_with_stops(&snap, counter, cap, target_visible);
        let round = play_resolved_round_with_counter(&snap, seed, rules, Some(counter))
            .expect("ledger round");
        assert_eq!(round.version(), STATEFUL_ROUND_VERSION);
        let rc = round.round_counter().expect("round counter binding");
        assert_eq!(
            rc,
            RoundCounterState {
                entry: exp_entry,
                visible: exp_vis,
                exit: exp_exit,
                converted: exp_conv,
            },
            "spin {} mismatch",
            spin_idx + 1
        );
        assert_eq!(round.total().0, u128::from(exp_pay.0));

        // Check Mystery transformation emitted iff converted.
        let mystery_events: Vec<_> = round
            .events()
            .iter()
            .filter(|e| matches!(&e.payload, Payload::GridTransformed(t) if t.action == ROUND_COUNTER_ACTION_ID && t.operation == "mystery"))
            .collect();
        assert_eq!(mystery_events.len(), usize::from(exp_conv));

        // Check RoundStarted entry_counter binding and VariableSet round-counter events.
        assert!(matches!(
            round.events().first().map(|e| &e.payload),
            Some(Payload::RoundStarted { entry_counter: Some(c), .. }) if *c == exp_entry
        ));
        let var_sets: Vec<_> = round
            .events()
            .iter()
            .filter_map(|e| match &e.payload {
                Payload::VariableSet {
                    scope: Scope::Round,
                    id,
                    previous,
                    value: Variable::Counter(v),
                } if id == "round-counter" => Some((previous, v)),
                _ => None,
            })
            .collect();
        assert_eq!(
            var_sets,
            vec![
                (&None, &exp_entry),
                (&Some(Variable::Counter(exp_entry)), &exp_exit),
            ]
        );

        // Verify fast evaluator matches bit-for-bit.
        let (fast, fast_rc, fast_draws) =
            fast_outcome_with_counter(&snap, seed, cap, counter).expect("fast outcome");
        assert_eq!(fast_rc, rc);
        assert_eq!(fast.credited_award, round.total());
        assert_eq!(fast.raw_award, round.total());
        assert!(fast.pool_eligible);
        let ledger_draws = round
            .events()
            .iter()
            .filter(|e| matches!(e.payload, Payload::Drawn { .. }))
            .count() as u64;
        assert_eq!(fast_draws, ledger_draws);

        counter = rc.exit;
    }
    assert_eq!(counter, 2, "final counter balance after spin 5 must be 2");
}

#[test]
fn conversion_only_0x_flat_2x_and_combined_12x_examples_match_both_evaluators() {
    // Deterministic 1-stop strips where every spin shows:
    // Reel 0: [B, M, B], Reel 1: [B, M, B], Reel 2: [B, A, B], Reel 3: [B, B, B], Reel 4: [B, B, B]
    // Middle row (row 1): M, M, A, B, B.
    // Visible markers = 2.
    // When converted (M -> W): middle row becomes W, W, A, B, B -> 3-of-a-kind A on mid line!
    // If A-3 pays 10x:
    //   - Without crossing prize and without A-3 award: 0x
    //   - With 2x crossing prize and without A-3 award: 2x (paid ONCE despite 2 wilds!)
    //   - With 2x crossing prize and with 10x A-3 award: 12x (2x scatter + 10x line!)
    let strips = json!([
        ["B", "M", "B"],
        ["B", "M", "B"],
        ["B", "A", "B"],
        ["B", "B", "B"],
        ["B", "B", "B"]
    ]);

    // Case 1: 0x conversion alone (no scatter, no matching line award)
    let draft_0x = sample_round_counter_draft(
        strips.clone(),
        json!([{ "symbolId": "A", "count": 5, "amount": ["10"], "quantize": "exact" }]),
        false,
        "2000000",
    );
    let snap_0x = resolve_lines(&draft_0x.to_string()).expect("0x draft");
    let cap_0x = Amount(10 * BASE_WAGER.0);
    let rules_0x = Rules {
        step_limit: snap_0x.default_step_limit(),
        cap: Some(cap_0x),
    };
    // Find a seed that lands stops [0, 0, 0, 0, 0] -> row 1 is [M, M, A, B, B] (2 visible markers).
    let seed = (0_u32..50_000)
        .find_map(|i| {
            let mut s = [0_u8; 32];
            s[..4].copy_from_slice(&i.to_be_bytes());
            let r = play_resolved_round_with_counter(&snap_0x, s, rules_0x, Some(5)).ok()?;
            let stops = r.events().iter().find_map(|e| match &e.payload {
                Payload::GridRevealed { stops, .. } => Some(stops.as_slice()),
                _ => None,
            })?;
            (stops == [0, 0, 0, 0, 0]).then_some(s)
        })
        .expect("seed with stops [0,0,0,0,0]");
    let r0 = play_resolved_round_with_counter(&snap_0x, seed, rules_0x, Some(5)).expect("r0");
    let (f0, frc0, _) = fast_outcome_with_counter(&snap_0x, seed, cap_0x, 5).expect("f0");
    assert_eq!(r0.total().0, 0);
    assert_eq!(f0.credited_award.0, 0);
    assert_eq!(r0.round_counter(), Some(frc0));
    assert!(frc0.converted);
    assert_eq!(frc0.exit, 0);

    // Case 2: 2x flat crossing prize alone (scatter count 1 pays 2x once even with 2 wilds)
    let draft_2x = sample_round_counter_draft(
        strips.clone(),
        json!([{ "symbolId": "A", "count": 5, "amount": ["10"], "quantize": "exact" }]),
        true,
        "2000000",
    );
    let snap_2x = resolve_lines(&draft_2x.to_string()).expect("2x draft");
    let cap_2x = Amount(10 * BASE_WAGER.0);
    let rules_2x = Rules {
        step_limit: snap_2x.default_step_limit(),
        cap: Some(cap_2x),
    };
    let r2 = play_resolved_round_with_counter(&snap_2x, seed, rules_2x, Some(5)).expect("r2");
    let (f2, frc2, _) = fast_outcome_with_counter(&snap_2x, seed, cap_2x, 5).expect("f2");
    assert_eq!(r2.total().0, u128::from(2 * BASE_WAGER.0));
    assert_eq!(f2.credited_award.0, u128::from(2 * BASE_WAGER.0));
    assert_eq!(r2.round_counter(), Some(frc2));
    assert!(frc2.converted && frc2.exit == 0);

    // Case 3: 12x combined (2x crossing prize + 10x line with wild substitution)
    let draft_12x = sample_round_counter_draft(
        strips,
        json!([{ "symbolId": "A", "count": 3, "amount": ["10"], "quantize": "exact" }]),
        true,
        "2000000",
    );
    let snap_12x = resolve_lines(&draft_12x.to_string()).expect("12x draft");
    // Cap below 12x or non-wager-multiple must be rejected!
    assert_eq!(
        play_resolved_round_with_counter(
            &snap_12x,
            seed,
            Rules {
                step_limit: snap_12x.default_step_limit(),
                cap: Some(Amount(11 * BASE_WAGER.0)),
            },
            Some(5),
        )
        .unwrap_err(),
        RoundError::InvalidRules
    );
    assert_eq!(
        play_resolved_round_with_counter(
            &snap_12x,
            seed,
            Rules {
                step_limit: snap_12x.default_step_limit(),
                cap: Some(Amount(12 * BASE_WAGER.0 + 500_000)),
            },
            Some(5),
        )
        .unwrap_err(),
        RoundError::InvalidRules
    );
    assert_eq!(
        play_resolved_round_with_counter(
            &snap_12x,
            seed,
            Rules {
                step_limit: snap_12x.default_step_limit(),
                cap: None,
            },
            Some(5),
        )
        .unwrap_err(),
        RoundError::InvalidRules
    );
    // Out-of-range entry state (>= 7) rejected as InvalidState.
    assert_eq!(
        play_resolved_round_with_counter(
            &snap_12x,
            seed,
            Rules {
                step_limit: snap_12x.default_step_limit(),
                cap: Some(Amount(12 * BASE_WAGER.0)),
            },
            Some(ROUND_COUNTER_THRESHOLD),
        )
        .unwrap_err(),
        RoundError::InvalidState
    );

    let cap_12x = Amount(12 * BASE_WAGER.0);
    let rules_12x = Rules {
        step_limit: snap_12x.default_step_limit(),
        cap: Some(cap_12x),
    };
    let r12 = play_resolved_round_with_counter(&snap_12x, seed, rules_12x, Some(5)).expect("r12");
    let (f12, frc12, _) = fast_outcome_with_counter(&snap_12x, seed, cap_12x, 5).expect("f12");
    assert_eq!(r12.total().0, u128::from(12 * BASE_WAGER.0));
    assert_eq!(f12.credited_award.0, u128::from(12 * BASE_WAGER.0));
    assert_eq!(r12.round_counter(), Some(frc12));
    assert!(frc12.converted && frc12.exit == 0);

    // Below threshold (entry 4 + visible 2 = 6 < 7): no conversion, 0x payout, exit 6.
    let r_no = play_resolved_round_with_counter(&snap_12x, seed, rules_12x, Some(4)).expect("r_no");
    let (f_no, frc_no, _) = fast_outcome_with_counter(&snap_12x, seed, cap_12x, 4).expect("f_no");
    assert_eq!(r_no.total().0, 0);
    assert_eq!(f_no.credited_award.0, 0);
    assert_eq!(frc_no.entry, 4);
    assert_eq!(frc_no.visible, 2);
    assert_eq!(frc_no.exit, 6);
    assert!(!frc_no.converted);
}

#[test]
fn excess_markers_reset_to_zero_and_discard_excess() {
    // Every spin shows 4 markers (row 1 of reels 0..3 has M).
    // From entry 5: 5 + 4 = 9 >= 7 -> converts all 4, resets to 0 (excess 2 discarded).
    let draft = sample_round_counter_draft(
        json!([
            ["B", "M", "B"],
            ["B", "M", "B"],
            ["B", "M", "B"],
            ["B", "M", "B"],
            ["B", "A", "B"]
        ]),
        json!([{ "symbolId": "A", "count": 5, "amount": ["10"], "quantize": "exact" }]),
        true,
        "2000000",
    );
    let snap = resolve_lines(&draft.to_string()).expect("excess draft");
    let cap = Amount(12 * BASE_WAGER.0);
    let rules = Rules {
        step_limit: snap.default_step_limit(),
        cap: Some(cap),
    };
    let seed = (0_u32..50_000)
        .find_map(|i| {
            let mut s = [0_u8; 32];
            s[..4].copy_from_slice(&i.to_be_bytes());
            let r = play_resolved_round_with_counter(&snap, s, rules, Some(5)).ok()?;
            let stops = r.events().iter().find_map(|e| match &e.payload {
                Payload::GridRevealed { stops, .. } => Some(stops.as_slice()),
                _ => None,
            })?;
            (stops == [0, 0, 0, 0, 0]).then_some(s)
        })
        .expect("seed with stops [0,0,0,0,0]");
    let round = play_resolved_round_with_counter(&snap, seed, rules, Some(5)).expect("round");
    let rc = round.round_counter().expect("rc");
    assert_eq!(
        rc,
        RoundCounterState {
            entry: 5,
            visible: 4,
            exit: 0,
            converted: true,
        }
    );
    // 4 converted wilds + A on reel 4 => 5-of-a-kind A (10x) + flat 2x scatter = 12x!
    assert_eq!(round.total().0, u128::from(12 * BASE_WAGER.0));
    let (fast, fast_rc, _) = fast_outcome_with_counter(&snap, seed, cap, 5).expect("fast");
    assert_eq!(fast_rc, rc);
    assert_eq!(fast.credited_award, round.total());
}

#[test]
fn exact_stationary_analysis_periodic_and_aperiodic_hand_counted_strips() {
    // 1) Periodic chain: every stop has exactly 2 visible markers.
    //    State cycle: 0 -> 2 -> 4 -> 6 -> 0 (period = 4).
    //    Reachable states: [0, 2, 4, 6].
    //    Stationary weights: pi_0 = pi_2 = pi_4 = pi_6 = 1/4, others 0.
    //    State 6 converts and pays 12x; states 0, 2, 4 pay 0x.
    //    Stationary RTP = 1/4 * 12 = 3/1 (300%).
    let periodic = sample_round_counter_draft(
        json!([
            ["B", "M", "B"],
            ["B", "M", "B"],
            ["B", "A", "B"],
            ["B", "B", "B"],
            ["B", "B", "B"]
        ]),
        json!([{ "symbolId": "A", "count": 3, "amount": ["10"], "quantize": "exact" }]),
        true,
        "2000000",
    );
    let snap_p = resolve_lines(&periodic.to_string()).expect("periodic");
    let analysis_p = enumerate_round_counter(&snap_p).expect("periodic analysis");
    assert_eq!(analysis_p.total_combinations, 243); // 3^5
    assert_eq!(analysis_p.period, 4);
    assert_eq!(analysis_p.reachable_states, vec![0, 2, 4, 6]);
    assert_eq!(analysis_p.max_combined_award, Amount(12 * BASE_WAGER.0));
    for s in 0..7 {
        let expected_pi = if [0, 2, 4, 6].contains(&s) {
            Share::new(1, 4).unwrap()
        } else {
            Share::zero()
        };
        assert_eq!(analysis_p.stationary_weights[s], expected_pi);
        // Unit row sum of transitions and groups
        let row_sum = analysis_p.transitions[s]
            .iter()
            .fold(Share::zero(), |acc, x| &acc + x);
        assert_eq!(row_sum, Share::new(1, 1).unwrap());
    }
    // Wait: on reel 0,1,2 strips of length 3:
    // Reel 0 = [B,M,B], Reel 1 = [B,M,B], Reel 2 = [B,A,B].
    // Mid row (row 1) has M on reel 0 iff stop0 == 0 (1/3), M on reel 1 iff stop1 == 0 (1/3), A on reel 2 iff stop2 == 0 (1/3).
    // Every stop of reel 0 shows 1 M (somewhere in rows 0..2), every stop of reel 1 shows 1 M, so visible M is ALWAYS 2!
    // When converting (state 6): scatter pays 2x ALWAYS, plus 10x line iff stop0 == 0 && stop1 == 0 && stop2 == 0 (prob 1/27).
    // Wait: what if stop0 == 0 (mid=M->W), stop1 == 0 (mid=M->W), stop2 == 0 (mid=A)? Prob = 1/3 * 1/3 * 1/3 = 1/27!
    // So mean_return[6] = 2 + 10/27 = 64/27!
    // Stationary RTP = 1/4 * 64/27 = 16/27!
    assert_eq!(
        analysis_p.state_mean_returns[6],
        Share::new(64, 27).unwrap()
    );
    assert_eq!(analysis_p.stationary_rtp, Share::new(16, 27).unwrap());
    assert_eq!(analysis_p.stationary_hit_rate, Share::new(1, 4).unwrap());

    // 2) Aperiodic chain reaching all 7 states {0..=6}:
    //    Reel 0: ["M", "B", "B", "B"] -> 3 of 4 stops show 1 M, 1 of 4 stops (stop 1: B,B,B) shows 0 M.
    //    Reel 1: ["M", "B", "B", "B"] -> 3 of 4 stops show 1 M, 1 of 4 stops shows 0 M.
    //    Reels 2..4: ["B"] (length 1 -> total combinations = 4 * 4 * 1 * 1 * 1 = 16!).
    //    Marker count distribution per spin:
    //      m = 0: 1/16
    //      m = 1: 6/16 = 3/8
    //      m = 2: 9/16
    let aperiodic = sample_round_counter_draft(
        json!([
            ["M", "B", "B", "B"],
            ["M", "B", "B", "B"],
            ["B"],
            ["B"],
            ["B"]
        ]),
        json!([{ "symbolId": "A", "count": 3, "amount": ["10"], "quantize": "exact" }]),
        true,
        "2000000",
    );
    let snap_a = resolve_lines(&aperiodic.to_string()).expect("aperiodic");
    let analysis_a = enumerate_round_counter(&snap_a).expect("aperiodic analysis");
    assert_eq!(analysis_a.total_combinations, 16);
    assert_eq!(analysis_a.period, 1);
    assert_eq!(analysis_a.reachable_states, vec![0, 1, 2, 3, 4, 5, 6]);

    // Check pi^T * P == pi^T and sum(pi) == 1 exactly!
    let pi_sum = analysis_a
        .stationary_weights
        .iter()
        .fold(Share::zero(), |acc, w| &acc + w);
    assert_eq!(pi_sum, Share::new(1, 1).unwrap());
    for j in 0..7 {
        let mut lhs = Share::zero();
        for i in 0..7 {
            let term = &analysis_a.stationary_weights[i] * &analysis_a.transitions[i][j];
            lhs = &lhs + &term;
        }
        assert_eq!(
            lhs, analysis_a.stationary_weights[j],
            "balance eq state {j}"
        );
    }
    // Check weighted stationary RTP equals sum_s pi[s] * mean[s]
    let weighted_rtp = (0..7).fold(Share::zero(), |acc, s| {
        let term = &analysis_a.stationary_weights[s] * &analysis_a.state_mean_returns[s];
        &acc + &term
    });
    assert_eq!(analysis_a.stationary_rtp, weighted_rtp);
    // For state 5: m=2 converts (9/16) -> 2x => mean[5] = 9/8.
    // For state 6: m=1 or m=2 converts (15/16) -> 2x => mean[6] = 15/8.
    assert_eq!(analysis_a.state_mean_returns[5], Share::new(9, 8).unwrap());
    assert_eq!(analysis_a.state_mean_returns[6], Share::new(15, 8).unwrap());
}

#[test]
fn rejects_invalid_round_counter_configurations_and_preserves_legacy_hashes() {
    // Wild on strip rejected
    let mut bad = sample_round_counter_draft(
        json!([["M", "W", "B"], ["B"], ["B"], ["B"], ["B"]]),
        json!([{ "symbolId": "A", "count": 3, "amount": ["10"], "quantize": "exact" }]),
        true,
        "2000000",
    );
    assert!(resolve_lines(&bad.to_string()).is_err());

    // Wild own line award rejected
    bad = sample_round_counter_draft(
        json!([["M", "B", "B"], ["B"], ["B"], ["B"], ["B"]]),
        json!([
            { "symbolId": "A", "count": 3, "amount": ["10"], "quantize": "exact" },
            { "symbolId": "W", "count": 3, "amount": ["5"], "quantize": "exact" }
        ]),
        true,
        "2000000",
    );
    assert!(resolve_lines(&bad.to_string()).is_err());

    // Seven unreachable from zero (no marker on any strip) rejected
    bad = sample_round_counter_draft(
        json!([["A", "B", "B"], ["B"], ["B"], ["B"], ["B"]]),
        json!([{ "symbolId": "A", "count": 3, "amount": ["10"], "quantize": "exact" }]),
        true,
        "2000000",
    );
    assert!(resolve_lines(&bad.to_string()).is_err());

    // > 1,000,000 combinations rejected (20^5 = 3,200,000)
    let long_strip: Vec<&str> = std::iter::once("M")
        .chain(std::iter::repeat_n("B", 19))
        .collect();
    bad = sample_round_counter_draft(
        json!([long_strip, long_strip, long_strip, long_strip, long_strip]),
        json!([{ "symbolId": "A", "count": 3, "amount": ["10"], "quantize": "exact" }]),
        true,
        "2000000",
    );
    assert!(resolve_lines(&bad.to_string()).is_err());

    // > 10,000,000 path checks across both branches rejected:
    // 10^5 = 100,000 combinations; with 51 work (e.g. 17 lines x 3 awards = 51 -> 100,000 * 2 * 51 = 10,200,000 > 10,000,000)
    let ten_strip: Vec<&str> = std::iter::once("M")
        .chain(std::iter::repeat_n("B", 9))
        .collect();
    let lines_20: Vec<Value> = (0..20)
        .map(|i| {
            json!({
                "id": format!("l{i}"),
                "rows": [i % 3, (i / 3) % 3, (i / 9) % 3, 0, 0]
            })
        })
        .collect();
    bad = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "too-many-checks",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "winRules": {
            "between": "sum",
            "stack": "highest",
            "wilds": [{ "symbolId": "W", "excludes": [], "ownPay": true }],
            "multipliers": [],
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
            }]
        },
        "gridEffects": {
            "repeat": "none",
            "limit": 0,
            "actions": [],
            "roundCounter": {
                "markerSymbolId": "M",
                "wildSymbolId": "W",
                "threshold": 7
            }
        },
        "modes": [{
            "id": "base",
            "symbols": ["A", "B", "M", "W"],
            "strips": [ten_strip, ten_strip, ten_strip, ten_strip, ten_strip],
            "lines": lines_20,
            "awards": [
                { "symbolId": "A", "count": 3, "amount": ["1"], "quantize": "exact" },
                { "symbolId": "A", "count": 4, "amount": ["2"], "quantize": "exact" },
                { "symbolId": "A", "count": 5, "amount": ["3"], "quantize": "exact" }
            ]
        }],
        "features": []
    });
    assert!(resolve_lines(&bad.to_string()).is_err());

    // Non-counter v8 round still produces version 1 with round_counter == None and rejects Some(counter)
    let plain_v8 = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "plain-v8",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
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
                "priority": 10,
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
            "strips": [["A", "B"], ["A", "B"], ["A", "B"], ["A", "B"], ["A", "B"]],
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": [{ "symbolId": "A", "count": 3, "amount": ["1"], "quantize": "exact" }]
        }],
        "features": []
    });
    let plain_snap = resolve_lines(&plain_v8.to_string()).expect("plain v8");
    let plain_round = play_resolved_round_with_counter(
        &plain_snap,
        [1_u8; 32],
        plain_snap.default_rules(Some(Amount(10 * BASE_WAGER.0))),
        None,
    )
    .expect("plain round");
    assert_eq!(plain_round.version(), ROUND_VERSION);
    assert!(plain_round.round_counter().is_none());
    assert_eq!(
        play_resolved_round_with_counter(
            &plain_snap,
            [1_u8; 32],
            plain_snap.default_rules(Some(Amount(10 * BASE_WAGER.0))),
            Some(0),
        )
        .unwrap_err(),
        RoundError::InvalidState
    );
    let _ = fast_outcome_with_draws(&plain_snap, [1_u8; 32], Amount(10 * BASE_WAGER.0))
        .expect("plain fast ok");
}

#[test]
fn differential_fuzz_both_evaluators_across_all_entry_states() {
    let draft = sample_round_counter_draft(
        json!([
            ["M", "A", "B", "B"],
            ["M", "A", "B", "B"],
            ["M", "A", "B", "B"],
            ["A", "B", "B"],
            ["A", "B", "B"]
        ]),
        json!([
            { "symbolId": "A", "count": 3, "amount": ["4"], "quantize": "exact" },
            { "symbolId": "A", "count": 4, "amount": ["7"], "quantize": "exact" },
            { "symbolId": "A", "count": 5, "amount": ["10"], "quantize": "exact" }
        ]),
        true,
        "2000000",
    );
    let snap = resolve_lines(&draft.to_string()).expect("fuzz draft");
    let analysis = enumerate_round_counter(&snap).expect("analysis");
    let cap = Amount(12 * BASE_WAGER.0);
    assert!(cap >= analysis.max_combined_award);
    let rules = Rules {
        step_limit: snap.default_step_limit(),
        cap: Some(cap),
    };

    let mut group_seen = BTreeMap::<(u32, u32, Amount), usize>::new();
    for entry in 0..7_u32 {
        for i in 0_u32..300 {
            let mut seed = [0_u8; 32];
            seed[0] = entry as u8;
            seed[4..8].copy_from_slice(&i.to_be_bytes());
            let round = play_resolved_round_with_counter(&snap, seed, rules, Some(entry))
                .expect("ledger round");
            let (fast, fast_rc, fast_draws) =
                fast_outcome_with_counter(&snap, seed, cap, entry).expect("fast outcome");
            let rc = round.round_counter().expect("round counter");
            assert_eq!(fast_rc, rc);
            assert_eq!(fast.credited_award, round.total());
            assert_eq!(fast.raw_award, round.total());
            assert!(fast.pool_eligible);
            let ledger_draws = round
                .events()
                .iter()
                .filter(|e| matches!(e.payload, Payload::Drawn { .. }))
                .count() as u64;
            assert_eq!(fast_draws, ledger_draws);
            let payout = round.total().as_amount().unwrap();
            *group_seen.entry((entry, rc.exit, payout)).or_default() += 1;
        }
    }
    // Every observed (entry, exit, payout) must exist in the exact enumeration groups!
    for ((entry, exit, payout), _) in group_seen {
        assert!(
            analysis.groups[entry as usize].contains_key(&(exit, payout)),
            "observed group ({entry}, {exit}, {payout:?}) missing from exact enumeration"
        );
    }
}

#[test]
fn regression_no_counter_v7_and_v8_preserve_action_id_round_counter_mystery() {
    let base_mode = json!({
        "id": "base",
        "symbols": ["A", "B"],
        "strips": [["A", "B"], ["A", "B"], ["A", "B"], ["A", "B"], ["A", "B"]],
        "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
        "awards": [{ "symbolId": "A", "count": 3, "amount": ["1"], "quantize": "exact" }]
    });
    let win_rules = json!({
        "between": "sum",
        "stack": "highest",
        "wilds": [],
        "multipliers": [],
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
        }]
    });
    let grid_effects = json!({
        "repeat": "respin",
        "limit": 1,
        "refill": [["A", 1], ["B", 1]],
        "actions": [{
            "id": "round-counter-mystery",
            "kind": "mystery",
            "select": { "kind": "position", "column": 0, "row": 1 }
        }]
    });

    // v7 legacy game using action id "round-counter-mystery" must stay valid and playable.
    let v7 = json!({
        "version": 1,
        "evaluatorVersion": 7,
        "streamVersion": 1,
        "id": "legacy-v7-action-id",
        "modeId": "base",
        "winRules": win_rules,
        "gridEffects": grid_effects,
        "modes": [base_mode]
    });
    let snap_v7 = resolve_lines(&v7.to_string()).expect("v7 action id must remain valid");
    let canonical_v7 = read_canonical_lines(snap_v7.canonical_math()).expect("v7 canonical");
    assert_eq!(canonical_v7.math_hash(), snap_v7.math_hash());
    let r7 = play_resolved_round(
        &snap_v7,
        [5_u8; 32],
        snap_v7.default_rules(Some(Amount(10 * BASE_WAGER.0))),
    )
    .expect("v7 plays");
    assert_eq!(r7.version(), ROUND_VERSION);

    // v8 non-counter game using action id "round-counter-mystery" must stay valid and playable.
    let v8 = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "legacy-v8-action-id",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "winRules": win_rules,
        "gridEffects": grid_effects,
        "modes": [base_mode],
        "features": []
    });
    let snap_v8 = resolve_lines(&v8.to_string()).expect("v8 action id must remain valid");
    let canonical_v8 = read_canonical_lines(snap_v8.canonical_math()).expect("v8 canonical");
    assert_eq!(canonical_v8.math_hash(), snap_v8.math_hash());
    let r8 = play_resolved_round(
        &snap_v8,
        [5_u8; 32],
        snap_v8.default_rules(Some(Amount(10 * BASE_WAGER.0))),
    )
    .expect("v8 plays");
    assert_eq!(r8.version(), ROUND_VERSION);
    assert!(r8.round_counter().is_none());
}

#[test]
fn regression_max_combined_award_ignores_unreachable_plain_branch_when_every_entry_converts() {
    // 5x3 singleton cyclic strips M|M|M|B|B show 9 visible markers on every spin.
    // Every entry state (0..=6) has entry + 9 >= 7, so EVERY spin converts M -> W!
    // MMM pays 10x on mid line, W excludes M, and W has a 2x own-pay scatter.
    // After conversion the grid is W|W|W|B|B which pays ONLY 2x (W excludes M and has no line award).
    // The 10x MMM plain payout is impossible, so max_combined_award must be 2x and a 2x cap must be accepted.
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "always-convert-singleton",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "winRules": {
            "between": "sum",
            "stack": "highest",
            "wilds": [{ "symbolId": "W", "excludes": ["M"], "ownPay": true }],
            "multipliers": [],
            "rules": [
                {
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
                },
                {
                    "id": "crossing-prize",
                    "kind": "scatter",
                    "direction": "left-to-right",
                    "minimum": 1,
                    "priority": 5,
                    "exclusive": false,
                    "overlap": true,
                    "within": "highest",
                    "symbols": ["W"],
                    "awards": [{ "count": 1, "amount": "2000000" }]
                }
            ]
        },
        "gridEffects": {
            "repeat": "none",
            "limit": 0,
            "actions": [],
            "roundCounter": {
                "markerSymbolId": "M",
                "wildSymbolId": "W",
                "threshold": 7
            }
        },
        "modes": [{
            "id": "base",
            "symbols": ["B", "M", "W"],
            "strips": [["M"], ["M"], ["M"], ["B"], ["B"]],
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": [{ "symbolId": "M", "count": 3, "amount": ["10"], "quantize": "exact" }]
        }],
        "features": []
    });
    let snap = resolve_lines(&draft.to_string()).expect("valid singleton draft");
    let analysis = enumerate_round_counter(&snap).expect("enumerates");
    assert_eq!(analysis.max_combined_award, Amount(2 * BASE_WAGER.0));
    assert_eq!(analysis.stationary_rtp, Share::new(2, 1).unwrap());
    let cap_2x = Amount(2 * BASE_WAGER.0);
    assert!(analysis.validate_cap(Some(cap_2x)).is_ok());
    let rules = Rules {
        step_limit: snap.default_step_limit(),
        cap: Some(cap_2x),
    };
    let round = play_resolved_round_with_counter(&snap, [1_u8; 32], rules, Some(0))
        .expect("2x cap must be accepted");
    assert_eq!(round.total().0, u128::from(2 * BASE_WAGER.0));
}

#[test]
fn regression_stateless_paths_reject_counter_snapshots_instead_of_implicit_zero() {
    let draft = sample_round_counter_draft(
        json!([
            ["M", "B", "B", "B"],
            ["M", "B", "B", "B"],
            ["B"],
            ["B"],
            ["B"]
        ]),
        json!([{ "symbolId": "A", "count": 3, "amount": ["10"], "quantize": "exact" }]),
        true,
        "2000000",
    );
    let snap = resolve_lines(&draft.to_string()).expect("counter draft");
    let cap = Amount(12 * BASE_WAGER.0);
    let rules = Rules {
        step_limit: snap.default_step_limit(),
        cap: Some(cap),
    };
    let seed = [9_u8; 32];

    assert_eq!(
        play_resolved_round(&snap, seed, rules).unwrap_err(),
        RoundError::InvalidState
    );
    assert_eq!(
        play_resolved_round_bounded(&snap, seed, rules, 64 * 1024).unwrap_err(),
        RoundError::InvalidState
    );
    assert_eq!(
        fast_outcome(&snap, seed, cap).unwrap_err(),
        RoundError::InvalidState
    );
    assert_eq!(
        fast_outcome_with_draws(&snap, seed, cap).unwrap_err(),
        RoundError::InvalidState
    );
    assert!(matches!(
        forced_composed_round(&snap, seed, rules, None, ForcedComposedOptions::default()),
        Err(RoundError::InvalidState)
    ));
    // Explicit nonzero entry counter works on forced_composed_round!
    let forced = forced_composed_round(
        &snap,
        seed,
        rules,
        None,
        ForcedComposedOptions {
            entry_counter: Some(5),
            ..ForcedComposedOptions::default()
        },
    )
    .expect("explicit entry counter succeeds on forced round");
    assert!(matches!(
        forced.events().first().map(|e| &e.payload),
        Some(Payload::RoundStarted {
            entry_counter: Some(5),
            ..
        })
    ));
}

#[test]
fn feasibility_targets_checks_cap_reachability_and_disables_reweighting() {
    let draft = sample_round_counter_draft(
        json!([
            ["M", "B", "B", "B"],
            ["M", "B", "B", "B"],
            ["B"],
            ["B"],
            ["B"]
        ]),
        json!([{ "symbolId": "A", "count": 3, "amount": ["10"], "quantize": "exact" }]),
        true,
        "2000000",
    );
    let snap = resolve_lines(&draft.to_string()).expect("draft");
    let analysis = enumerate_round_counter(&snap).expect("analysis");
    let cap = Amount(10 * BASE_WAGER.0);

    // Cap below max_combined_award (2x) or non-wager-multiple rejected by inspect_support
    assert!(inspect_support(&snap, Amount(BASE_WAGER.0), 100_000, &[], 0).is_err());
    assert!(inspect_support(&snap, Amount(2 * BASE_WAGER.0 + 1), 100_000, &[], 0).is_err());

    let evidence = inspect_support(&snap, cap, 100_000, &[], 0).expect("valid support");

    // 1) Exact stationary distribution passes feasibility with zero blockers and no reweighted allocation
    let exacts: Vec<ExactTarget> = analysis
        .stationary_payouts
        .iter()
        .map(|(&payout, prob)| ExactTarget {
            payout,
            probability: prob.clone(),
            minima: DiversityMinima::default(),
        })
        .collect();
    let plan_ok = PlanInput {
        cap,
        hit_rate: Some(analysis.stationary_hit_rate.clone()),
        rtp: Some(analysis.stationary_rtp.clone()),
        exacts,
        ranges: Vec::new(),
    };
    let ok_assessment = assess(&snap, &plan_ok, &evidence);
    assert!(
        ok_assessment.blockers.is_empty(),
        "{:?}",
        ok_assessment.blockers
    );
    assert!(ok_assessment.allocation.is_none());

    // 2) Reweighted target probabilities are rejected with Blocker::ReweightingDisabled
    let plan_reweighted = PlanInput {
        cap,
        hit_rate: None,
        rtp: None,
        exacts: vec![
            ExactTarget {
                payout: Amount(0),
                probability: Share::new(1, 2).unwrap(),
                minima: DiversityMinima::default(),
            },
            ExactTarget {
                payout: Amount(2 * BASE_WAGER.0),
                probability: Share::new(1, 2).unwrap(),
                minima: DiversityMinima::default(),
            },
        ],
        ranges: Vec::new(),
    };
    let reweighted = assess(&snap, &plan_reweighted, &evidence);
    assert!(reweighted.blockers.contains(&Blocker::ReweightingDisabled));

    // 3) Impossible payout is still diagnosed accurately
    let plan_impossible = PlanInput {
        cap,
        hit_rate: None,
        rtp: None,
        exacts: vec![
            ExactTarget {
                payout: Amount(0),
                probability: Share::new(1, 2).unwrap(),
                minima: DiversityMinima::default(),
            },
            ExactTarget {
                payout: Amount(7 * BASE_WAGER.0),
                probability: Share::new(1, 2).unwrap(),
                minima: DiversityMinima::default(),
            },
        ],
        ranges: Vec::new(),
    };
    let impossible = assess(&snap, &plan_impossible, &evidence);
    assert!(impossible.blockers.contains(&Blocker::ImpossiblePayout {
        payout: Amount(7 * BASE_WAGER.0),
    }));
}

#[test]
fn genetic_optimizer_scores_both_branches_exactly_and_keeps_round_counter_fixed() {
    // Periodic strip: 0 -> 2 -> 4 -> 6 -> 0 (stationary weight 1/4 on state 6).
    // On state 6, stop [0,0,0,*,*] gives A-3 line win (prob 1/27) + 2x scatter (prob 1).
    // Baseline A-3 = 10x => stationary RTP = (1/4)*(2 + 10/27) = 16/27 (~59.26%).
    // Target RTP = 96.30% (963,000 ppm) -> raising A-3 to 50x gives (1/4)*(2 + 50/27) = 104/108 (~96.30%)!
    let draft = sample_round_counter_draft(
        json!([
            ["B", "M", "B"],
            ["B", "M", "B"],
            ["B", "A", "B"],
            ["B"],
            ["B"]
        ]),
        json!([{ "symbolId": "A", "count": 3, "amount": ["10"], "quantize": "exact" }]),
        true,
        "2000000",
    );
    let snap = resolve_lines(&draft.to_string()).expect("opt draft");
    let settings = GeneticSettings {
        config: GeneticConfig {
            generations: 10,
            population_size: 16,
            ..GeneticConfig::quick()
        },
        max_seconds: Some(60),
        sample_seed: [7_u8; 32],
        cap: Amount(100 * BASE_WAGER.0),
        target_rtp: Some(Amount(963_000)),
        target_hit_ppm: None,
        priority: PriorityWeights::prioritize_rtp(),
        awards: vec![AwardBounds {
            symbol_id: "A".into(),
            count: 3,
            min: BASE_WAGER,
            max: Amount(60 * BASE_WAGER.0),
            increment: BASE_WAGER,
        }],
        counts: Vec::new(),
        ties: Vec::new(),
        award_order: Vec::new(),
        stop_locks: Vec::new(),
        count_locks: Vec::new(),
        base_weights: None,
        feature_weights: None,
        strip_arrangements: Vec::new(),
        rule_awards: Vec::new(),
        rule_award_ties: Vec::new(),
        rule_award_order: Vec::new(),
        grid_refill_weights: None,
        grid_collect_weights: Vec::new(),
        free_spins_rules: None,
        mirror_feature_source: None,
        inherited_from_base: BTreeMap::new(),
        mode_genes: BTreeMap::new(),
        wager_cost: None,
        constraints: Constraints::default(),
    };

    let search = GeneticSearch::new(&snap, &settings).expect("search initializes");
    assert_eq!(search.method(), Method::Exact);
    let mut cp = search.initial_checkpoint();
    while search.step(&mut cp) {}

    let report = search.report(&cp, None, false);
    let best = report.ranked.first().expect("best candidate");
    let (best_snap, _) = search.snapshot_for(&best.genome).expect("best resolves");
    // Round counter config must remain untouched!
    assert_eq!(best_snap.round_counter(), snap.round_counter());
    let best_analysis = enumerate_round_counter(&best_snap).expect("best analysis");
    let base_analysis = enumerate_round_counter(&snap).expect("base analysis");
    let target = Share::new(963, 1000).unwrap();
    let dist = |s: &Share| {
        if s >= &target {
            s - &target
        } else {
            &target - s
        }
    };
    assert!(
        dist(&best_analysis.stationary_rtp) < dist(&base_analysis.stationary_rtp),
        "optimizer must improve exact stationary RTP toward target: base={:?}, best={:?}",
        base_analysis.stationary_rtp,
        best_analysis.stationary_rtp
    );
}

#[test]
fn feasibility_support_and_exact_payouts_report_stationary_shares_and_round_version_2() {
    // MBBB / MBBB example: 16 stops, 7 reachable states, only 2x scatter crossing prize.
    // By hand: per reel P(0 M) = 1/4, P(1 M) = 3/4 -> P(0)=1/16, P(1)=6/16, P(2)=9/16.
    // Exact stationary P(2x) = 234375 / 1153984, P(0x) = 919609 / 1153984, RTP = 234375 / 576992.
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "rc-mbbb-stationary",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "winRules": {
            "between": "sum",
            "stack": "highest",
            "wilds": [{ "symbolId": "W", "excludes": ["A", "B", "M"], "ownPay": true }],
            "multipliers": [],
            "rules": [
                {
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
                },
                {
                    "id": "crossing-prize",
                    "kind": "scatter",
                    "direction": "left-to-right",
                    "minimum": 1,
                    "priority": 5,
                    "exclusive": false,
                    "overlap": true,
                    "within": "highest",
                    "symbols": ["W"],
                    "awards": [{ "count": 1, "amount": "2000000" }]
                }
            ]
        },
        "gridEffects": {
            "repeat": "none",
            "limit": 0,
            "actions": [],
            "roundCounter": {
                "markerSymbolId": "M",
                "wildSymbolId": "W",
                "threshold": 7
            }
        },
        "modes": [{
            "id": "base",
            "symbols": ["A", "B", "M", "W"],
            "strips": [
                ["M", "B", "B", "B"],
                ["M", "B", "B", "B"],
                ["B"],
                ["B"],
                ["B"]
            ],
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": [{ "symbolId": "A", "count": 3, "amount": ["10"], "quantize": "exact" }]
        }],
        "features": []
    });
    let snap = resolve_lines(&draft.to_string()).expect("valid MBBB draft");
    let analysis = enumerate_round_counter(&snap).expect("exact analysis");
    let expected_p2 = Share::new(234_375, 1_153_984).unwrap();
    let expected_p0 = Share::new(919_609, 1_153_984).unwrap();
    let expected_rtp = Share::new(234_375, 576_992).unwrap();
    assert_eq!(analysis.stationary_hit_rate, expected_p2);
    assert_eq!(analysis.stationary_rtp, expected_rtp);

    let cap = Amount(2 * BASE_WAGER.0);
    let evidence = inspect_support(&snap, cap, 100_000, &[], 0).expect("support");
    assert_eq!(
        evidence.identity().round_version(),
        STATEFUL_ROUND_VERSION,
        "stateful snapshot identity must record round_version = 2"
    );
    match evidence.natural() {
        emotiona_contract::feasibility::NaturalSupport::RoundCounter {
            combinations,
            stationary_shares,
            ..
        } => {
            assert_eq!(*combinations, 16);
            assert_eq!(
                stationary_shares.get(&Amount(2 * BASE_WAGER.0)),
                Some(&expected_p2)
            );
            assert_eq!(stationary_shares.get(&Amount(0)), Some(&expected_p0));
        }
        other => panic!("expected NaturalSupport::RoundCounter, got {other:?}"),
    }

    let targets = vec![
        emotiona_contract::feasibility::ExactTarget {
            payout: Amount(0),
            probability: expected_p0.clone(),
            minima: Default::default(),
        },
        emotiona_contract::feasibility::ExactTarget {
            payout: Amount(2 * BASE_WAGER.0),
            probability: expected_p2.clone(),
            minima: Default::default(),
        },
        emotiona_contract::feasibility::ExactTarget {
            payout: Amount(5 * BASE_WAGER.0),
            probability: Share::new(1, 100).unwrap(),
            minima: Default::default(),
        },
    ];
    let exact = evidence
        .exact_payouts(&snap, &targets)
        .expect("exact payouts");
    assert_eq!(
        exact,
        vec![
            emotiona_contract::feasibility::ExactPayoutEvidence::Stationary {
                payout: Amount(0),
                probability: expected_p0,
            },
            emotiona_contract::feasibility::ExactPayoutEvidence::Stationary {
                payout: Amount(2 * BASE_WAGER.0),
                probability: expected_p2,
            },
            emotiona_contract::feasibility::ExactPayoutEvidence::Impossible {
                payout: Amount(5 * BASE_WAGER.0),
            },
        ]
    );
}

#[test]
fn feasibility_accepts_matching_ranges_after_exact_carve_outs_and_rejects_reweighting() {
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "rc-mbbb-range",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "winRules": {
            "between": "sum",
            "stack": "highest",
            "wilds": [{ "symbolId": "W", "excludes": ["A", "B", "M"], "ownPay": true }],
            "multipliers": [],
            "rules": [
                {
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
                },
                {
                    "id": "crossing-prize",
                    "kind": "scatter",
                    "direction": "left-to-right",
                    "minimum": 1,
                    "priority": 5,
                    "exclusive": false,
                    "overlap": true,
                    "within": "highest",
                    "symbols": ["W"],
                    "awards": [{ "count": 1, "amount": "2000000" }]
                }
            ]
        },
        "gridEffects": {
            "repeat": "none",
            "limit": 0,
            "actions": [],
            "roundCounter": {
                "markerSymbolId": "M",
                "wildSymbolId": "W",
                "threshold": 7
            }
        },
        "modes": [{
            "id": "base",
            "symbols": ["A", "B", "M", "W"],
            "strips": [
                ["M", "B", "B", "B"],
                ["M", "B", "B", "B"],
                ["B"],
                ["B"],
                ["B"]
            ],
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": [{ "symbolId": "A", "count": 3, "amount": ["10"], "quantize": "exact" }]
        }],
        "features": []
    });
    let snap = resolve_lines(&draft.to_string()).expect("valid MBBB");
    let cap = Amount(10 * BASE_WAGER.0);
    let evidence =
        emotiona_contract::feasibility::inspect_support(&snap, cap, 0, &[], 100).expect("evidence");
    let p0 = Share::new(919_609, 1_153_984).unwrap();
    let p2 = Share::new(234_375, 1_153_984).unwrap();
    let rtp = Share::new(234_375, 576_992).unwrap();

    // 1. Exact 0x carve-out + remaining 234375/1153984 in [1x, 5x] range with mean 2 -> ACCEPTED!
    let matching_plan = emotiona_contract::feasibility::PlanInput {
        cap,
        hit_rate: Some(p2.clone()),
        rtp: Some(rtp.clone()),
        exacts: vec![emotiona_contract::feasibility::ExactTarget {
            payout: Amount(0),
            probability: p0.clone(),
            minima: Default::default(),
        }],
        ranges: vec![emotiona_contract::feasibility::RangeTarget {
            lower: Amount(BASE_WAGER.0),
            upper: Amount(5 * BASE_WAGER.0),
            probability: p2.clone(),
            mean: Some(Share::new(2, 1).unwrap()),
            minima: Default::default(),
            range_minima: Default::default(),
        }],
    };
    let ok = emotiona_contract::feasibility::assess(&snap, &matching_plan, &evidence);
    assert!(
        ok.blockers.is_empty(),
        "matching range after exact carve-out must pass feasibility: {:?}",
        ok.blockers
    );

    // 2. Genuine reweighting (50% / 50%) -> REJECTED with ReweightingDisabled!
    let reweighted = emotiona_contract::feasibility::PlanInput {
        cap,
        hit_rate: Some(Share::new(1, 2).unwrap()),
        rtp: Some(Share::new(1, 1).unwrap()),
        exacts: vec![emotiona_contract::feasibility::ExactTarget {
            payout: Amount(0),
            probability: Share::new(1, 2).unwrap(),
            minima: Default::default(),
        }],
        ranges: vec![emotiona_contract::feasibility::RangeTarget {
            lower: Amount(BASE_WAGER.0),
            upper: Amount(5 * BASE_WAGER.0),
            probability: Share::new(1, 2).unwrap(),
            mean: Some(Share::new(2, 1).unwrap()),
            minima: Default::default(),
            range_minima: Default::default(),
        }],
    };
    let blocked = emotiona_contract::feasibility::assess(&snap, &reweighted, &evidence);
    assert!(
        blocked
            .blockers
            .contains(&emotiona_contract::feasibility::Blocker::ReweightingDisabled),
        "reweighted range must be rejected: {:?}",
        blocked.blockers
    );

    // 3. Wrong mean inside range -> REJECTED!
    let bad_mean = emotiona_contract::feasibility::PlanInput {
        cap,
        hit_rate: Some(p2.clone()),
        rtp: None,
        exacts: vec![emotiona_contract::feasibility::ExactTarget {
            payout: Amount(0),
            probability: p0,
            minima: Default::default(),
        }],
        ranges: vec![emotiona_contract::feasibility::RangeTarget {
            lower: Amount(BASE_WAGER.0),
            upper: Amount(5 * BASE_WAGER.0),
            probability: p2,
            mean: Some(Share::new(3, 1).unwrap()),
            minima: Default::default(),
            range_minima: Default::default(),
        }],
    };
    let blocked_mean = emotiona_contract::feasibility::assess(&snap, &bad_mean, &evidence);
    assert!(
        !blocked_mean.blockers.is_empty(),
        "range with impossible/shifted mean must be blocked"
    );
}

#[test]
fn round_counter_rejects_suppressed_or_multiplied_crossing_prize() {
    let make_draft = |between: &str, exclusive: bool, multipliers: serde_json::Value| {
        json!({
            "version": 1,
            "evaluatorVersion": 8,
            "streamVersion": 1,
            "id": "rc-crossing-guard",
            "modeId": "base",
            "dimensions": { "reels": 5, "rows": 3 },
            "winRules": {
                "between": between,
                "stack": "highest",
                "wilds": [{ "symbolId": "W", "excludes": [], "ownPay": true }],
                "multipliers": multipliers,
                "rules": [
                    {
                        "id": "lines",
                        "kind": "line",
                        "direction": "left-to-right",
                        "minimum": 3,
                        "priority": 10,
                        "exclusive": exclusive,
                        "overlap": true,
                        "within": "highest-per-path",
                        "symbols": [],
                        "awards": []
                    },
                    {
                        "id": "crossing-prize",
                        "kind": "scatter",
                        "direction": "left-to-right",
                        "minimum": 1,
                        "priority": 5,
                        "exclusive": false,
                        "overlap": true,
                        "within": "highest",
                        "symbols": ["W"],
                        "awards": [{ "count": 1, "amount": "2000000" }]
                    }
                ]
            },
            "gridEffects": {
                "repeat": "none",
                "limit": 0,
                "actions": [],
                "roundCounter": {
                    "markerSymbolId": "M",
                    "wildSymbolId": "W",
                    "threshold": 7
                }
            },
            "modes": [{
                "id": "base",
                "symbols": ["A", "B", "M", "W"],
                "strips": [["M", "B"], ["M", "B"], ["A", "B"], ["B"], ["B"]],
                "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
                "awards": [{ "symbolId": "A", "count": 3, "amount": ["10"], "quantize": "exact" }]
            }],
            "features": []
        })
    };

    assert!(resolve_lines(&make_draft("priority", false, json!([])).to_string()).is_err());
    assert!(resolve_lines(&make_draft("sum", true, json!([])).to_string()).is_err());
    assert!(
        resolve_lines(
            &make_draft(
                "sum",
                false,
                json!([{ "symbolId": "W", "factor": 2, "scope": "match" }])
            )
            .to_string()
        )
        .is_err()
    );
    assert!(resolve_lines(&make_draft("sum", false, json!([])).to_string()).is_ok());

    // Higher-priority line with overlap: false suppresses the 2x crossing scatter -> rejected!
    let mut line_no_overlap = make_draft("sum", false, json!([]));
    line_no_overlap["winRules"]["rules"][0]["overlap"] = json!(false);
    assert!(
        resolve_lines(&line_no_overlap.to_string()).is_err(),
        "higher-priority non-overlapping line must be rejected when crossing prize is configured"
    );

    // Wild with ownPay: false prevents the 2x crossing scatter from paying -> rejected!
    let mut wild_no_own_pay = make_draft("sum", false, json!([]));
    wild_no_own_pay["winRules"]["wilds"][0]["ownPay"] = json!(false);
    assert!(
        resolve_lines(&wild_no_own_pay.to_string()).is_err(),
        "wild ownPay: false must be rejected when crossing prize is configured"
    );

    // Second scatter targeting W would pay the crossing prize twice (14x) -> rejected!
    let mut dup_crossing = make_draft("sum", false, json!([]));
    dup_crossing["winRules"]["rules"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "id": "crossing-prize-2",
            "kind": "scatter",
            "direction": "left-to-right",
            "minimum": 1,
            "priority": 4,
            "exclusive": false,
            "overlap": true,
            "within": "highest",
            "symbols": ["W"],
            "awards": [{ "count": 1, "amount": "2000000" }]
        }));
    assert!(
        resolve_lines(&dup_crossing.to_string()).is_err(),
        "second scatter targeting W must be rejected"
    );
}

#[test]
fn optimizer_decisions_use_exact_stationary_metrics_not_rounded_counts() {
    use emotiona_contract::optimization::{
        AwardBounds, Constraints, GeneticConfig, GeneticSearch, GeneticSettings, PriorityWeights,
        Rejection, TargetStopConfig,
    };
    // 27-stop hand fixture (3x3x3x1x1): reel 0 = ["M","M","B"] -> always 2 M's visible ->
    // period-4 cycle 0->2->4->6->0, exact stationary hit rate = 1/4 (250,000 ppm),
    // exact stationary RTP = 1/2 (500,000 ppm), while rounded hits = round(27/4) = 7 (7/27 = 25.93%).
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "rc-opt-exact-27",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "winRules": {
            "between": "sum",
            "stack": "highest",
            "wilds": [{ "symbolId": "W", "excludes": ["A", "B", "M"], "ownPay": true }],
            "multipliers": [],
            "rules": [
                {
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
                },
                {
                    "id": "crossing-prize",
                    "kind": "scatter",
                    "direction": "left-to-right",
                    "minimum": 1,
                    "priority": 5,
                    "exclusive": false,
                    "overlap": true,
                    "within": "highest",
                    "symbols": ["W"],
                    "awards": [{ "count": 1, "amount": "2000000" }]
                }
            ]
        },
        "gridEffects": {
            "repeat": "none",
            "limit": 0,
            "actions": [],
            "roundCounter": {
                "markerSymbolId": "M",
                "wildSymbolId": "W",
                "threshold": 7
            }
        },
        "modes": [{
            "id": "base",
            "symbols": ["A", "B", "M", "W"],
            "strips": [
                ["M", "M", "B"],
                ["B", "B", "B"],
                ["B", "B", "B"],
                ["B"],
                ["B"]
            ],
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": [{ "symbolId": "A", "count": 3, "amount": ["10"], "quantize": "exact" }]
        }],
        "features": []
    });
    let snap = resolve_lines(&draft.to_string()).unwrap();
    let analysis = snap
        .composed()
        .unwrap()
        .try_round_counter_analysis()
        .unwrap()
        .unwrap();
    assert_eq!(analysis.total_combinations, 27);
    assert_eq!(analysis.stationary_hit_rate, Share::new(1, 4).unwrap());
    assert_eq!(analysis.stationary_rtp, Share::new(1, 2).unwrap());

    let mut cfg = GeneticConfig::quick();
    cfg.generations = 1;
    cfg.population_size = 4;
    cfg.target_stop = Some(TargetStopConfig {
        rtp_tolerance_ppm: Some(100),
        hit_tolerance_ppm: Some(500),
        confirm_rounds: Some(32_000),
    });
    let settings = GeneticSettings {
        config: cfg,
        max_seconds: Some(30),
        sample_seed: [3_u8; 32],
        cap: Amount(20_000_000),
        target_rtp: Some(Amount(500_000)),
        target_hit_ppm: Some(250_000),
        priority: PriorityWeights {
            rtp: 50,
            hit: 50,
            edits: 0,
            diversity: 0,
        },
        awards: vec![AwardBounds {
            symbol_id: "A".into(),
            count: 3,
            min: Amount(5_000_000),
            max: Amount(15_000_000),
            increment: BASE_WAGER,
        }],
        counts: vec![],
        ties: vec![],
        award_order: vec![],
        stop_locks: vec![],
        count_locks: vec![],
        base_weights: None,
        feature_weights: None,
        strip_arrangements: vec![],
        rule_awards: vec![],
        rule_award_ties: vec![],
        rule_award_order: vec![],
        grid_refill_weights: None,
        grid_collect_weights: vec![],
        free_spins_rules: None,
        mirror_feature_source: None,
        inherited_from_base: Default::default(),
        mode_genes: Default::default(),
        wager_cost: None,
        constraints: Constraints {
            min_rtp: Some(Amount(500_000)),
            max_rtp: Some(Amount(500_000)),
            min_hit_ppm: Some(250_000),
            max_hit_ppm: Some(250_000),
            required_payouts: vec![],
        },
    };
    let search = GeneticSearch::new(&snap, &settings).unwrap();
    let mut cp = search.initial_checkpoint();
    while search.step(&mut cp) {}
    let report = search.report(&cp, None, false);
    let baseline = report.baseline_metrics.as_ref().expect("baseline metrics");
    assert_eq!(baseline.rounds, 27);
    assert_eq!(baseline.exact_hit_rate, Some(Share::new(1, 4).unwrap()));
    assert_eq!(baseline.exact_rtp, Some(Share::new(1, 2).unwrap()));

    // 1. Exact 25% hit / 50% RTP must satisfy 0-tolerance target stop!
    assert!(
        search.within_target(baseline),
        "exact 25% hit / 50% RTP must satisfy 0-tolerance target stop"
    );
    // 2. Hard constraints max_hit_ppm=250_000 & max_rtp=500_000 MUST NOT reject the exact match!
    assert!(
        !report.rejections.contains_key(&Rejection::HitBounds),
        "exact 25% hit rate must not be rejected by max_hit_ppm=250_000: {:?}",
        report.rejections
    );
    assert!(
        !report.rejections.contains_key(&Rejection::RtpBounds),
        "exact 50% RTP must not be rejected by max_rtp=500_000: {:?}",
        report.rejections
    );
    assert!(
        !report.ranked.is_empty(),
        "exact matching candidate must survive hard constraints"
    );
    // 3. Exact loss on the exact matching candidate MUST be zero (not |7/27 - 1/4|)!
    assert_eq!(
        report.ranked[0].training_loss.numerator, 0,
        "exact match must have zero loss, got {:?}",
        report.ranked[0].training_loss
    );
}

#[test]
fn feasibility_reports_coverage_gaps_and_impossible_diversity_for_round_counter_minima() {
    use emotiona_contract::feasibility::{
        Blocker, CoverageScope, DiversityMinima, ExactTarget, ExportStatus, PlanInput, RangeTarget,
        assess, inspect_support,
    };
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "rc-feas-diversity",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "winRules": {
            "between": "sum",
            "stack": "highest",
            "wilds": [{ "symbolId": "W", "excludes": ["A", "B", "M"], "ownPay": true }],
            "multipliers": [],
            "rules": [
                {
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
                },
                {
                    "id": "crossing-prize",
                    "kind": "scatter",
                    "direction": "left-to-right",
                    "minimum": 1,
                    "priority": 5,
                    "exclusive": false,
                    "overlap": true,
                    "within": "highest",
                    "symbols": ["W"],
                    "awards": [{ "count": 1, "amount": "2000000" }]
                }
            ]
        },
        "gridEffects": {
            "repeat": "none",
            "limit": 0,
            "actions": [],
            "roundCounter": {
                "markerSymbolId": "M",
                "wildSymbolId": "W",
                "threshold": 7
            }
        },
        "modes": [{
            "id": "base",
            "symbols": ["A", "B", "M", "W"],
            "strips": [
                ["M", "B", "B", "B"],
                ["M", "B", "B", "B"],
                ["B"],
                ["B"],
                ["B"]
            ],
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": [{ "symbolId": "A", "count": 3, "amount": ["10"], "quantize": "exact" }]
        }],
        "features": []
    });
    let snap = resolve_lines(&draft.to_string()).unwrap();
    let cap = Amount(2_000_000);
    let evidence = inspect_support(&snap, cap, 100_000, &[], 0).unwrap();

    let plan_gap = PlanInput {
        cap,
        hit_rate: Some(Share::new(234_375, 1_153_984).unwrap()),
        rtp: Some(Share::new(234_375, 576_992).unwrap()),
        exacts: vec![ExactTarget {
            payout: Amount(0),
            probability: Share::new(919_609, 1_153_984).unwrap(),
            minima: DiversityMinima::default(),
        }],
        ranges: vec![RangeTarget {
            lower: Amount(1),
            upper: cap,
            probability: Share::new(234_375, 1_153_984).unwrap(),
            mean: Some(Share::new(2, 1).unwrap()),
            minima: DiversityMinima {
                distinct_seeds: 1000,
                ..DiversityMinima::default()
            },
            range_minima: DiversityMinima::default(),
        }],
    };
    let res_gap = assess(&snap, &plan_gap, &evidence);
    assert!(res_gap.blockers.is_empty(), "{:?}", res_gap.blockers);
    assert_eq!(res_gap.export, ExportStatus::Blocked);
    assert!(
        res_gap.coverage_gaps.iter().any(|g| {
            g.scope == CoverageScope::Remainder
                && g.lower == Amount(1)
                && g.upper == cap
                && g.required_seeds == 1000
                && g.replayed_seeds == 0
        }),
        "expected remainder coverage gap for distinctSeeds=1000, got {:?}",
        res_gap.coverage_gaps
    );

    let mut plan_impossible = plan_gap;
    plan_impossible.ranges[0].minima = DiversityMinima {
        grids: 100,
        ..DiversityMinima::default()
    };
    let res_imp = assess(&snap, &plan_impossible, &evidence);
    assert!(
        res_imp
            .blockers
            .iter()
            .any(|b| matches!(b, Blocker::ImpossibleDiversity { .. })),
        "expected ImpossibleDiversity blocker for grids=100 > 16 stops, got {:?}",
        res_imp.blockers
    );
}

#[test]
fn optimizer_reports_exact_stationary_metrics_for_small_and_over_4096_stop_games() {
    // 1) 27 stops (3 x 3 x 3 x 1 x 1)
    let small_draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "rc-opt-27",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "winRules": {
            "between": "sum",
            "stack": "highest",
            "wilds": [{ "symbolId": "W", "excludes": [], "ownPay": true }],
            "multipliers": [],
            "rules": [
                {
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
                },
                {
                    "id": "crossing-prize",
                    "kind": "scatter",
                    "direction": "left-to-right",
                    "minimum": 1,
                    "priority": 5,
                    "exclusive": false,
                    "overlap": true,
                    "within": "highest",
                    "symbols": ["W"],
                    "awards": [{ "count": 1, "amount": "2000000" }]
                }
            ]
        },
        "gridEffects": {
            "repeat": "none",
            "limit": 0,
            "actions": [],
            "roundCounter": {
                "markerSymbolId": "M",
                "wildSymbolId": "W",
                "threshold": 7
            }
        },
        "modes": [{
            "id": "base",
            "symbols": ["A", "B", "M", "W"],
            "strips": [
                ["M", "B", "B"],
                ["M", "B", "B"],
                ["A", "B", "B"],
                ["B"],
                ["B"]
            ],
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": [{ "symbolId": "A", "count": 3, "amount": ["10"], "quantize": "exact" }]
        }],
        "features": []
    });
    let small_snap = resolve_lines(&small_draft.to_string()).expect("27-stop snapshot");
    let small_settings = GeneticSettings {
        config: GeneticConfig {
            generations: 2,
            population_size: 4,
            ..GeneticConfig::quick()
        },
        max_seconds: Some(60),
        sample_seed: [7_u8; 32],
        cap: Amount(20 * BASE_WAGER.0),
        target_rtp: Some(Amount(960_000)),
        target_hit_ppm: None,
        priority: PriorityWeights::prioritize_rtp(),
        awards: vec![AwardBounds {
            symbol_id: "A".into(),
            count: 3,
            min: BASE_WAGER,
            max: Amount(18 * BASE_WAGER.0),
            increment: BASE_WAGER,
        }],
        counts: Vec::new(),
        ties: Vec::new(),
        award_order: Vec::new(),
        stop_locks: Vec::new(),
        count_locks: Vec::new(),
        base_weights: None,
        feature_weights: None,
        strip_arrangements: Vec::new(),
        rule_awards: Vec::new(),
        rule_award_ties: Vec::new(),
        rule_award_order: Vec::new(),
        grid_refill_weights: None,
        grid_collect_weights: Vec::new(),
        free_spins_rules: None,
        mirror_feature_source: None,
        inherited_from_base: BTreeMap::new(),
        mode_genes: BTreeMap::new(),
        wager_cost: None,
        constraints: Constraints::default(),
    };
    let small_search = GeneticSearch::new(&small_snap, &small_settings).expect("27-stop search");
    assert_eq!(small_search.training_rounds(), 27);
    let mut small_cp = small_search.initial_checkpoint();
    while small_search.step(&mut small_cp) {}
    let small_report = small_search.report(&small_cp, None, false);
    assert_eq!(small_report.training_rounds, 27);
    let small_base = small_report
        .baseline_metrics
        .as_ref()
        .expect("baseline metrics");
    assert_eq!(small_base.rounds, 27);
    let small_analysis = enumerate_round_counter(&small_snap).unwrap();
    assert_eq!(
        small_base.exact_rtp.as_ref(),
        Some(&small_analysis.stationary_rtp)
    );
    assert_eq!(
        small_base.exact_hit_rate.as_ref(),
        Some(&small_analysis.stationary_hit_rate)
    );

    // 2) > 4,096 stops (9 x 9 x 9 x 9 x 1 = 6,561 stops)
    let mut large_draft = small_draft.clone();
    large_draft["id"] = json!("rc-opt-6561");
    large_draft["modes"][0]["strips"] = json!([
        ["M", "B", "B", "B", "B", "B", "B", "B", "B"],
        ["M", "B", "B", "B", "B", "B", "B", "B", "B"],
        ["A", "B", "B", "B", "B", "B", "B", "B", "B"],
        ["B", "B", "B", "B", "B", "B", "B", "B", "B"],
        ["B"]
    ]);
    let large_snap = resolve_lines(&large_draft.to_string()).expect("6561-stop snapshot");
    let large_search = GeneticSearch::new(&large_snap, &small_settings).expect("6561-stop search");
    assert_eq!(large_search.training_rounds(), 6_561);
    let mut large_cp = large_search.initial_checkpoint();
    while large_search.step(&mut large_cp) {}
    let large_report = large_search.report(&large_cp, None, false);
    assert_eq!(large_report.training_rounds, 6_561);
    let large_base = large_report
        .baseline_metrics
        .as_ref()
        .expect("large baseline metrics");
    assert_eq!(large_base.rounds, 6_561);
    let large_analysis = enumerate_round_counter(&large_snap).unwrap();
    assert_eq!(
        large_base.exact_rtp.as_ref(),
        Some(&large_analysis.stationary_rtp)
    );
}
