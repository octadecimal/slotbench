use super::*;
use crate::{Kind, Origin, encode_run_package, read_run_package};
use emotiona_contract::{
    Amount, Share,
    composed::{GridDimensions, HoldScope, TriggerTiming},
    feasibility::{DiversityMinima, ExactTarget, PlanInput},
    generation::{Generation, PatternPins, RetentionPolicy, Settings},
    grid_effects::{ActionKind, Repeat, Selection},
    maximum_return::{PolicyKind, RoundAward},
    resolution::{read_canonical_lines, resolve_lines},
    round::play_resolved_round,
    win_rules::{Adjacency, Kind as RuleKind},
};
use num_bigint::BigUint;
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet};

fn share(n: u64, d: u64) -> Share {
    Share::new(n, d).unwrap()
}

fn approx_eq(actual: f64, expected: f64, tol: f64) {
    assert!(
        (actual - expected).abs() <= tol,
        "expected {expected} ± {tol}, got {actual}"
    );
}

#[test]
fn hand_calculated_v1_lines_draft_and_verified_run() {
    // Reel 0: [A, B, C, D] (len 4) — middle row (row 1) cycles through B, C, D, A (each 1/4).
    // Reels 1..4: [A] (len 1).
    // Line "mid" reads row 1 across all 5 reels:
    //   stop 0 -> B (0.5x)
    //   stop 1 -> C (1.0x)
    //   stop 2 -> D (4.0x)
    //   stop 3 -> A (0.0x)
    // Payouts in wager units: {0, 0.5, 1, 4} each with probability 1/4.
    // Exact stats:
    //   E[X] = (0 + 0.5 + 1 + 4) / 4 = 5.5 / 4 = 11/8 = 1.375
    //   E[X^2] = (0 + 0.25 + 1 + 16) / 4 = 17.25 / 4 = 69/16
    //   Var(X) = 69/16 - 121/64 = (276 - 121)/64 = 155/64 = 2.421875
    //   SD = sqrt(155) / 8 ≈ 1.5562374497485914
    //   VI = 1.96 * SD ≈ 3.050225401507239
    //   CV = SD / E[X] = sqrt(155) / 11 ≈ 1.131809054362612
    //   Third central moment:
    //     E[(X - 11/8)^3] = [(-11/8)^3 + (-7/8)^3 + (-3/8)^3 + (21/8)^3] / 4
    //                     = [-1331 - 343 - 27 + 9261] / (512 * 4) = 7560 / 2048 = 945 / 256
    //   Skewness = (945/256) / (155/64)^(3/2) = 1890 / 155^(3/2) ≈ 0.9794271894613364
    //   Quantiles: P50 = 0.5x (cum 2/4 = 50%), P95 = 4x, P99 = 4x
    //   Hit rate = 3/4, profit (>1x) = 1/4, break-even (==1x) = 1/4, partial (0<x<1x) = 1/4, zero = 1/4
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 1,
        "streamVersion": 1,
        "id": "hand-v1",
        "modeId": "base",
        "presentation": { "label": "Hand Calc V1", "layout": "5x3" },
        "modes": [{
            "id": "base",
            "symbols": ["A", "B", "C", "D"],
            "strips": [["A", "B", "C", "D"], ["A"], ["A"], ["A"], ["A"]],
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": [
                { "symbolId": "B", "count": 1, "amount": ["0.5"], "quantize": "exact" },
                { "symbolId": "C", "count": 1, "amount": ["1.0"], "quantize": "exact" },
                { "symbolId": "D", "count": 1, "amount": ["4.0"], "quantize": "exact" }
            ]
        }]
    });
    let snapshot = resolve_lines(&draft.to_string()).unwrap();

    // 1. DraftSpec without cap, default options (include_reel_strips=false, include_payout_ledger=false)
    let sheet_nocap =
        ParSheet::from_snapshot(&snapshot, None, None, 100, ParSheetOptions::default()).unwrap();
    assert_eq!(sheet_nocap.schema_version, 1);
    assert_eq!(sheet_nocap.scope, ParSheetScope::DraftSpec);
    assert_eq!(sheet_nocap.metadata.title, "Hand Calc V1");
    assert_eq!(sheet_nocap.metadata.cap, None);
    assert_eq!(sheet_nocap.metadata.evaluator_version, 1);
    assert_eq!(
        sheet_nocap.metadata.dimensions,
        GridDimensions { reels: 5, rows: 3 }
    );
    assert!(sheet_nocap.planned.is_none());
    assert!(sheet_nocap.final_pool.is_none());
    assert!(sheet_nocap.breakdown.is_none());
    assert!(sheet_nocap.verification.is_none());

    // Reel strip matrix checks
    assert_eq!(sheet_nocap.modes.len(), 1);
    let base_mode = &sheet_nocap.modes[0];
    assert!(base_mode.is_base);
    assert_eq!(base_mode.inheritance.symbols, SectionInheritance::Base);
    assert_eq!(base_mode.inheritance.grid_effects, None);
    match &base_mode.source {
        SourceSpec::Cyclic(matrix) => {
            assert_eq!(matrix.strip_lengths, vec![4, 1, 1, 1, 1]);
            assert_eq!(matrix.total_cycle, "4");
            assert!(matrix.ordered_strips.is_none());
            let row_a = matrix
                .symbol_matrix
                .iter()
                .find(|r| r.symbol_id == "A")
                .unwrap();
            assert_eq!(row_a.counts, vec![1, 1, 1, 1, 1]);
            assert_eq!(
                row_a.probabilities,
                vec![
                    share(1, 4),
                    share(1, 1),
                    share(1, 1),
                    share(1, 1),
                    share(1, 1)
                ]
            );
            assert_eq!(row_a.total_stops, 5);
        }
        other => panic!("expected cyclic source, got {other:?}"),
    }

    // Paytable checks
    let row_d = base_mode
        .paytable
        .iter()
        .find(|r| r.symbol_id == "D")
        .unwrap();
    assert_eq!(row_d.payouts[&1].amount, Amount(4_000_000));
    assert_eq!(row_d.payouts[&1].multiple, "4×");

    // Exact distribution checks
    let NaturalDistribution::Enumerated {
        combinations,
        clipped_at_cap,
        uncapped_maximum,
        summary,
    } = &sheet_nocap.natural
    else {
        panic!("expected enumerated natural distribution");
    };
    assert_eq!(combinations, "4");
    assert!(!clipped_at_cap);
    assert_eq!(*uncapped_maximum, Some(RoundAward(4_000_000)));
    assert_eq!(summary.coverage, share(1, 1));
    assert_eq!(summary.missing, share(0, 1));
    assert_eq!(summary.rtp, share(11, 8));
    assert_eq!(summary.mean, Some(share(11, 8)));
    assert_eq!(summary.variance, Some(share(155, 64)));
    assert_eq!(summary.hit_rate, share(3, 4));
    assert_eq!(summary.profit_rate, share(1, 4));
    assert_eq!(summary.break_even_rate, share(1, 4));
    assert_eq!(summary.partial_return_rate, share(1, 4));
    assert_eq!(summary.zero_win_rate, share(1, 4));
    assert_eq!(summary.max_observed_payout, Some(RoundAward(4_000_000)));
    assert_eq!(summary.max_observed_multiple.as_deref(), Some("4×"));
    assert_eq!(summary.cap_frequency, None);
    assert!(summary.payout_ledger.is_none());

    let expected_sd = (155.0_f64).sqrt() / 8.0;
    approx_eq(summary.standard_deviation.unwrap(), expected_sd, 1e-12);
    approx_eq(summary.volatility_index.unwrap(), 1.96 * expected_sd, 1e-12);
    approx_eq(
        summary.coefficient_of_variation.unwrap(),
        (155.0_f64).sqrt() / 11.0,
        1e-12,
    );
    approx_eq(
        summary.skewness.unwrap(),
        1890.0 / 155.0_f64.powf(1.5),
        1e-12,
    );
    assert_eq!(
        summary.quantiles,
        Some(Quantiles {
            p50: RoundAward(500_000),
            p95: RoundAward(4_000_000),
            p99: RoundAward(4_000_000),
        })
    );

    // Tail odds: 10 standard rows, NO Cap row when cap is None
    assert_eq!(summary.tail_odds.len(), 10);
    assert!(summary.tail_odds.iter().all(|t| t.label != "Cap"));
    let gt0 = &summary.tail_odds[0];
    assert_eq!(gt0.label, ">0×");
    assert_eq!(gt0.probability, share(3, 4));
    assert_eq!(gt0.one_in, Some(share(4, 3)));
    let ge1 = &summary.tail_odds[1];
    assert_eq!(ge1.label, ">=1×");
    assert_eq!(ge1.probability, share(1, 2));
    assert_eq!(ge1.one_in, Some(share(2, 1)));
    let gt1 = &summary.tail_odds[2];
    assert_eq!(gt1.label, ">1×");
    assert_eq!(gt1.probability, share(1, 4));
    assert_eq!(gt1.one_in, Some(share(4, 1)));
    // >=5× has 0 probability -> one_in is None
    let ge5 = &summary.tail_odds[3];
    assert_eq!(ge5.label, ">=5×");
    assert_eq!(ge5.probability, share(0, 1));
    assert_eq!(ge5.one_in, None);

    // Payout bands sum to probability 1, RTP 11/8, variance_share 1
    assert_eq!(summary.payout_bands.len(), 6);
    let band_prob_sum = summary
        .payout_bands
        .iter()
        .fold(Share::zero(), |acc, b| &acc + &b.probability);
    let band_rtp_sum = summary
        .payout_bands
        .iter()
        .fold(Share::zero(), |acc, b| &acc + &b.rtp);
    let band_var_sum = summary.payout_bands.iter().fold(Share::zero(), |acc, b| {
        &acc + b.variance_share.as_ref().unwrap()
    });
    assert_eq!(band_prob_sum, share(1, 1));
    assert_eq!(band_rtp_sum, share(11, 8));
    assert_eq!(band_var_sum, share(1, 1));

    // 2. With include_reel_strips=true, include_payout_ledger=true, and cap=4x
    let sheet_full = ParSheet::from_snapshot(
        &snapshot,
        Some("Custom Title"),
        Some(Amount(4_000_000)),
        100,
        ParSheetOptions {
            include_reel_strips: true,
            include_payout_ledger: true,
            include_visual_kit: false,
        },
    )
    .unwrap();
    assert_eq!(sheet_full.metadata.title, "Custom Title");
    assert_eq!(sheet_full.metadata.cap_multiple.as_deref(), Some("4×"));
    if let SourceSpec::Cyclic(matrix) = &sheet_full.modes[0].source {
        assert_eq!(matrix.ordered_strips.as_ref().unwrap().len(), 5);
    }
    if let NaturalDistribution::Enumerated { summary, .. } = &sheet_full.natural {
        assert_eq!(summary.cap_frequency, Some(share(1, 4)));
        assert_eq!(summary.tail_odds.len(), 11);
        let cap_row = summary.tail_odds.last().unwrap();
        assert_eq!(cap_row.label, "Cap");
        assert_eq!(cap_row.probability, share(1, 4));
        assert_eq!(cap_row.one_in, Some(share(4, 1)));
        let ledger = summary.payout_ledger.as_ref().unwrap();
        assert_eq!(ledger.len(), 4);
        assert_eq!(ledger[0].multiple, "0×");
        assert_eq!(ledger[1].multiple, "0.5×");
        assert_eq!(ledger[2].multiple, "1×");
        assert_eq!(ledger[3].multiple, "4×");
    }

    // 3. Input validation errors
    assert!(matches!(
        ParSheet::from_snapshot(
            &snapshot,
            None,
            Some(Amount(0)),
            100,
            ParSheetOptions::default()
        ),
        Err(ParSheetError::InvalidCap)
    ));
    assert!(matches!(
        ParSheet::from_snapshot(&snapshot, None, None, 0, ParSheetOptions::default()),
        Err(ParSheetError::InvalidEnumerationLimit)
    ));

    // 4. Determinism: identical JSON bytes across calls
    let bytes_a = serde_json::to_vec(&sheet_full).unwrap();
    let sheet_full_2 = ParSheet::from_snapshot(
        &snapshot,
        Some("Custom Title"),
        Some(Amount(4_000_000)),
        100,
        ParSheetOptions {
            include_reel_strips: true,
            include_payout_ledger: true,
            include_visual_kit: false,
        },
    )
    .unwrap();
    let bytes_b = serde_json::to_vec(&sheet_full_2).unwrap();
    assert_eq!(bytes_a, bytes_b);
}

#[test]
fn v3_independent_weights_and_exact_natural_distribution() {
    // 1 active cell (reel 0, row 1) because max award count is 1 on line "mid".
    // Independent weights: A=2, B=1 -> normalized total=3.
    // P(A)=2/3 -> 0x, P(B)=1/3 -> 3x.
    // Natural: RTP = 1/1, Var = (1/3)*9 - 1 = 2/1, SD = sqrt(2), VI = 1.96*sqrt(2).
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 3,
        "streamVersion": 1,
        "id": "hand-v3",
        "modeId": "base",
        "modes": [{
            "id": "base",
            "symbols": ["A", "B"],
            "independentWeights": [["A", 4], ["B", 2]],
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": [{ "symbolId": "B", "count": 1, "amount": ["3.0"], "quantize": "exact" }]
        }]
    });
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let sheet = ParSheet::from_snapshot(
        &snapshot,
        None,
        Some(Amount(3_000_000)),
        100,
        ParSheetOptions::default(),
    )
    .unwrap();
    assert_eq!(sheet.metadata.evaluator_version, 3);
    match &sheet.modes[0].source {
        SourceSpec::Independent(ind) => {
            // Normalized by GCD(4, 2) = 2 -> A=2, B=1, total=3
            assert_eq!(ind.total_weight, 3);
            assert_eq!(ind.weights[0].symbol_id, "A");
            assert_eq!(ind.weights[0].weight, 2);
            assert_eq!(ind.weights[0].probability, share(2, 3));
            assert_eq!(ind.weights[0].one_in, share(3, 2));
            assert_eq!(ind.weights[1].symbol_id, "B");
            assert_eq!(ind.weights[1].weight, 1);
            assert_eq!(ind.weights[1].probability, share(1, 3));
            assert_eq!(ind.weights[1].one_in, share(3, 1));
        }
        other => panic!("expected independent source, got {other:?}"),
    }
    let NaturalDistribution::Enumerated {
        combinations,
        summary,
        ..
    } = &sheet.natural
    else {
        panic!("expected enumerated v3 natural distribution");
    };
    assert_eq!(combinations, "3");
    assert_eq!(summary.rtp, share(1, 1));
    assert_eq!(summary.variance, Some(share(2, 1)));
    approx_eq(summary.standard_deviation.unwrap(), 2.0_f64.sqrt(), 1e-12);
    approx_eq(
        summary.volatility_index.unwrap(),
        1.96 * 2.0_f64.sqrt(),
        1e-12,
    );
}

#[test]
fn v5_free_spins_inheritance_and_multispin_natural() {
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 5,
        "streamVersion": 1,
        "id": "v5-fs",
        "modeId": "base",
        "modes": [
            {
                "id": "base",
                "symbols": ["A", "S", "W"],
                "strips": [["A", "S"], ["A", "W"], ["A"], ["A"], ["A"]],
                "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
                "awards": [{ "symbolId": "A", "count": 3, "amount": ["1.0"], "quantize": "exact" }]
            },
            {
                "id": "bonus",
                "parent": "base",
                "strips": [["A", "W"], ["A", "W"], ["A"], ["A"], ["A"]]
            }
        ],
        "winRules": {
            "between": "sum",
            "stack": "highest",
            "wilds": [{ "symbolId": "W", "excludes": ["S"], "ownPay": false }],
            "multipliers": [{ "symbolId": "W", "factor": 2, "scope": "substitution" }],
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
        "freeSpins": {
            "modeId": "bonus",
            "symbolId": "S",
            "entryThreshold": 3,
            "retriggerThreshold": 3,
            "initialSpins": 5,
            "retriggerSpins": 3,
            "initialMultiplier": 2,
            "multiplierIncrement": 1
        }
    });
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let sheet =
        ParSheet::from_snapshot(&snapshot, None, None, 100, ParSheetOptions::default()).unwrap();

    assert_eq!(sheet.metadata.evaluator_version, 5);
    assert_eq!(sheet.modes.len(), 2);
    assert_eq!(sheet.features.len(), 1);
    assert_eq!(sheet.features[0].mode_id, "bonus");
    assert_eq!(sheet.features[0].trigger.symbol_id, "S");
    assert!(matches!(
        sheet.features[0].behavior,
        FeatureBehaviorSpec::Additive {
            initial_spins: 5,
            retrigger_threshold: 3,
            retrigger_spins: 3,
            ..
        }
    ));

    // v5 free_spins always marks win_rules as Inherited and grid_effects as None (absent).
    let bonus = &sheet.modes[1];
    assert!(!bonus.is_base);
    assert_eq!(bonus.mode_id, "bonus");
    assert_eq!(bonus.inheritance.symbols, SectionInheritance::Inherited);
    assert_eq!(bonus.inheritance.source, SectionInheritance::Overridden);
    assert_eq!(bonus.inheritance.lines, SectionInheritance::Inherited);
    assert_eq!(bonus.inheritance.awards, SectionInheritance::Inherited);
    assert_eq!(bonus.inheritance.win_rules, SectionInheritance::Inherited);
    assert_eq!(bonus.inheritance.grid_effects, None);
    assert!(bonus.grid_effects.is_none());

    // Symbol roles: W is Wild + Multiplier, S is Trigger
    let base_w = sheet.modes[0]
        .paytable
        .iter()
        .find(|r| r.symbol_id == "W")
        .unwrap();
    assert_eq!(base_w.roles, vec![SymbolRole::Wild, SymbolRole::Multiplier]);
    let base_s = sheet.modes[0]
        .paytable
        .iter()
        .find(|r| r.symbol_id == "S")
        .unwrap();
    assert_eq!(base_s.roles, vec![SymbolRole::Trigger]);

    assert_eq!(
        sheet.natural,
        NaturalDistribution::MultiSpin {
            evaluator_version: 5
        }
    );
}

#[test]
fn v6_ways_and_cluster_with_irregular_layout() {
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 6,
        "streamVersion": 1,
        "id": "v6-topology",
        "modeId": "base",
        "modes": [{
            "id": "base",
            "symbols": ["A", "B", "W"],
            "strips": [
                ["A", "B"],
                ["A", "W"],
                ["A"],
                ["B"],
                ["B"]
            ],
            "lines": [],
            "awards": []
        }],
        "winRules": {
            "between": "sum",
            "stack": "product",
            "wilds": [{ "symbolId": "W", "excludes": [], "ownPay": false }],
            "multipliers": [{ "symbolId": "W", "factor": 2, "scope": "match" }],
            "layout": {
                "heights": [2, 3, 2, 3, 2],
                "inactive": [[1, 2]]
            },
            "rules": [
                {
                    "id": "ways-a",
                    "kind": "ways",
                    "direction": "left-to-right",
                    "minimum": 3,
                    "priority": 20,
                    "exclusive": false,
                    "overlap": true,
                    "within": "sum",
                    "symbols": ["A"],
                    "awards": [{ "count": 3, "amount": "1000000" }]
                },
                {
                    "id": "cluster-b",
                    "kind": "cluster",
                    "direction": "left-to-right",
                    "minimum": 4,
                    "priority": 10,
                    "exclusive": false,
                    "overlap": true,
                    "within": "sum",
                    "symbols": ["B"],
                    "awards": [{ "count": 4, "amount": "2000000" }],
                    "adjacency": "orthogonal"
                }
            ]
        }
    });
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let sheet =
        ParSheet::from_snapshot(&snapshot, None, None, 100, ParSheetOptions::default()).unwrap();

    assert_eq!(sheet.metadata.evaluator_version, 6);
    let layout = sheet.metadata.layout.as_ref().unwrap();
    assert_eq!(layout.heights, vec![2, 3, 2, 3, 2]);
    assert_eq!(layout.inactive, vec![[1, 2]]);
    assert_eq!(layout.active_cells, 11);
    assert_eq!(layout.total_cells, 15);

    let wr = sheet.modes[0].win_rules.as_ref().unwrap();
    assert_eq!(wr.rules.len(), 2);
    assert_eq!(wr.rules[0].kind, RuleKind::Ways);
    assert_eq!(wr.rules[1].kind, RuleKind::Cluster);
    assert_eq!(wr.rules[1].adjacency, Some(Adjacency::Orthogonal));
    assert_eq!(wr.rules[1].awards[0].multiple, "2×");

    assert!(matches!(
        sheet.natural,
        NaturalDistribution::Enumerated { .. }
    ));
}

#[test]
fn maximum_return_policies_natural_clipping_and_cap_frequency() {
    // Natural payouts: {0x, 1x, 5x, 10x} each with prob 1/4. Cap = 5x.
    let make_snapshot = |policy: Option<&str>| {
        let mut draft = json!({
            "version": 1,
            "evaluatorVersion": 1,
            "streamVersion": 1,
            "id": "policy-test",
            "modeId": "base",
            "modes": [{
                "id": "base",
                "symbols": ["A", "B", "C", "D"],
                "strips": [["A", "B", "C", "D"], ["A"], ["A"], ["A"], ["A"]],
                "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
                "awards": [
                    { "symbolId": "B", "count": 1, "amount": ["1.0"], "quantize": "exact" },
                    { "symbolId": "C", "count": 1, "amount": ["5.0"], "quantize": "exact" },
                    { "symbolId": "D", "count": 1, "amount": ["10.0"], "quantize": "exact" }
                ]
            }]
        });
        if let Some(kind) = policy {
            draft.as_object_mut().unwrap().insert(
                "maximumReturnPolicy".into(),
                json!({ "version": 1, "kind": kind }),
            );
        }
        resolve_lines(&draft.to_string()).unwrap()
    };

    let cap = Amount(5_000_000);

    // 1. None (HardStop): clips 10x -> 5x. RTP = (0 + 1 + 5 + 5)/4 = 11/4.
    //    capFrequency = P(payout >= 5x) = 2/4 = 1/2. max_observed = 5x. uncapped_max = 10x.
    let hard_stop = ParSheet::from_snapshot(
        &make_snapshot(None),
        None,
        Some(cap),
        100,
        ParSheetOptions::default(),
    )
    .unwrap();
    if let NaturalDistribution::Enumerated {
        clipped_at_cap,
        uncapped_maximum,
        summary,
        ..
    } = &hard_stop.natural
    {
        assert!(*clipped_at_cap);
        assert_eq!(*uncapped_maximum, Some(RoundAward(10_000_000)));
        assert_eq!(summary.rtp, share(11, 4));
        assert_eq!(summary.max_observed_payout, Some(RoundAward(5_000_000)));
        assert_eq!(summary.cap_frequency, Some(share(1, 2)));
        let cap_tail = summary.tail_odds.iter().find(|t| t.label == "Cap").unwrap();
        assert_eq!(cap_tail.probability, share(1, 2));
        assert_eq!(cap_tail.one_in, Some(share(2, 1)));
    } else {
        panic!("expected enumerated");
    }

    // 2. CappedContinuation: identical clipping behavior to HardStop for single-spin Natural
    let capped_cont = ParSheet::from_snapshot(
        &make_snapshot(Some("capped-continuation")),
        None,
        Some(cap),
        100,
        ParSheetOptions::default(),
    )
    .unwrap();
    assert_eq!(
        capped_cont.metadata.maximum_return_policy.unwrap().kind,
        PolicyKind::CappedContinuation
    );
    if let NaturalDistribution::Enumerated {
        clipped_at_cap,
        summary,
        ..
    } = &capped_cont.natural
    {
        assert!(*clipped_at_cap);
        assert_eq!(summary.rtp, share(11, 4));
        assert_eq!(summary.max_observed_payout, Some(RoundAward(5_000_000)));
        assert_eq!(summary.cap_frequency, Some(share(1, 2)));
    } else {
        panic!("expected enumerated");
    }

    // 3. PoolExclusion: keeps Natural pre-exclusion (unclipped). RTP = (0 + 1 + 5 + 10)/4 = 4/1.
    //    capFrequency = P(payout >= 5x) = 2/4 = 1/2 (counts both 5x and 10x!).
    let pool_excl = ParSheet::from_snapshot(
        &make_snapshot(Some("pool-exclusion")),
        None,
        Some(cap),
        100,
        ParSheetOptions::default(),
    )
    .unwrap();
    assert_eq!(
        pool_excl.metadata.maximum_return_policy.unwrap().kind,
        PolicyKind::PoolExclusion
    );
    if let NaturalDistribution::Enumerated {
        clipped_at_cap,
        summary,
        ..
    } = &pool_excl.natural
    {
        assert!(!*clipped_at_cap);
        assert_eq!(summary.rtp, share(4, 1));
        assert_eq!(summary.max_observed_payout, Some(RoundAward(10_000_000)));
        assert_eq!(summary.cap_frequency, Some(share(1, 2)));
    } else {
        panic!("expected enumerated");
    }

    // 4. NaturalLimit: keeps Natural uncapped. RTP = 4/1, capFrequency = P(>= 5x) = 1/2.
    let nat_limit = ParSheet::from_snapshot(
        &make_snapshot(Some("natural-limit")),
        None,
        Some(cap),
        100,
        ParSheetOptions::default(),
    )
    .unwrap();
    assert_eq!(
        nat_limit.metadata.maximum_return_policy.unwrap().kind,
        PolicyKind::NaturalLimit
    );
    if let NaturalDistribution::Enumerated {
        clipped_at_cap,
        summary,
        ..
    } = &nat_limit.natural
    {
        assert!(!*clipped_at_cap);
        assert_eq!(summary.rtp, share(4, 1));
        assert_eq!(summary.max_observed_payout, Some(RoundAward(10_000_000)));
        assert_eq!(summary.cap_frequency, Some(share(1, 2)));
    } else {
        panic!("expected enumerated");
    }
}

#[test]
fn v8_composable_free_spins_grid_effects_and_hold_spin_with_overrides_and_parity() {
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "v8-composed-par",
        "modeId": "base",
        "dimensions": { "reels": 4, "rows": 2 },
        "modes": [
            {
                "id": "base",
                "symbols": ["A", "B", "COIN", "S"],
                "independentWeights": [["A", 25], ["B", 20], ["COIN", 30], ["S", 25]],
                "lines": [{ "id": "top", "rows": [0, 0, 0, 0] }],
                "awards": [
                    { "symbolId": "A", "count": 3, "amount": ["1.0"], "quantize": "exact" },
                    { "symbolId": "B", "count": 3, "amount": ["0.5"], "quantize": "exact" }
                ],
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
                "gridEffects": {
                    "repeat": "cascade",
                    "limit": 2,
                    "refill": [["A", 1], ["B", 1]],
                    "actions": [{
                        "id": "base-collect",
                        "kind": "collect",
                        "select": { "kind": "symbol", "id": "COIN" },
                        "values": [["500000", 1], ["1500000", 3]]
                    }]
                }
            },
            {
                "id": "free-spins",
                "parent": "base",
                "independentWeights": [["A", 40], ["B", 20], ["S", 40]],
                "awards": [
                    { "symbolId": "A", "count": 3, "amount": ["2.0"], "quantize": "exact" },
                    { "symbolId": "B", "count": 3, "amount": ["1.0"], "quantize": "exact" }
                ],
                "gridEffects": null
            },
            {
                "id": "hold-spin",
                "parent": "base",
                "independentWeights": [["A", 40], ["COIN", 60]],
                "gridEffects": {
                    "repeat": "none",
                    "limit": 0,
                    "actions": [{
                        "id": "lock-coin",
                        "kind": "lock",
                        "select": { "kind": "symbol", "id": "COIN" },
                        "values": [["1000000", 2], ["5000000", 1]],
                        "scope": "feature"
                    }]
                }
            }
        ],
        "features": [
            {
                "modeId": "free-spins",
                "priority": 20,
                "trigger": {
                    "symbolId": "S",
                    "from": ["base"],
                    "entryThreshold": 3,
                    "timing": "initial"
                },
                "behavior": {
                    "kind": "additive",
                    "initialSpins": 2,
                    "retriggerThreshold": 3,
                    "retriggerSpins": 1,
                    "multiplier": {
                        "initial": 2,
                        "increment": 1,
                        "stepOn": "spin",
                        "resetPerSpin": false,
                        "multiplyCoins": false
                    }
                }
            },
            {
                "modeId": "hold-spin",
                "priority": 10,
                "trigger": {
                    "symbolId": "COIN",
                    "from": ["base"],
                    "entryThreshold": 3,
                    "timing": "initial"
                },
                "behavior": {
                    "kind": "reset",
                    "initialSpins": 2,
                    "carryTriggerHolds": true,
                    "fullGridBonus": "25000000",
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

    // Check mode extraction, inheritance, and coin EV tables
    let draft_sheet = ParSheet::from_snapshot(
        &snapshot,
        Some("V8 Dual Feature"),
        None,
        100,
        ParSheetOptions::default(),
    )
    .unwrap();
    assert_eq!(draft_sheet.metadata.evaluator_version, 8);
    assert_eq!(
        draft_sheet.metadata.dimensions,
        GridDimensions { reels: 4, rows: 2 }
    );
    assert_eq!(draft_sheet.modes.len(), 3);
    assert_eq!(draft_sheet.features.len(), 2);

    // Base mode
    let base = &draft_sheet.modes[0];
    assert!(base.is_base);
    assert_eq!(
        base.inheritance.grid_effects,
        Some(SectionInheritance::Base)
    );
    let base_ge = base.grid_effects.as_ref().unwrap();
    assert_eq!(base_ge.repeat, Repeat::Cascade);
    assert_eq!(base_ge.limit, 2);
    assert_eq!(base_ge.actions[0].kind, ActionKind::Collect);
    // Coin EV = (0.5 * 1 + 1.5 * 3) / 4 = 5 / 4 = 1.25x
    let base_coin_ev = base_ge.actions[0].coin_values.as_ref().unwrap();
    assert_eq!(base_coin_ev.total_weight, 4);
    assert_eq!(base_coin_ev.expected_value, share(5, 4));

    // Free Spins mode: disables base grid_effects -> SectionInheritance::Disabled
    let fs = &draft_sheet.modes[1];
    assert_eq!(fs.mode_id, "free-spins");
    assert_eq!(fs.inheritance.symbols, SectionInheritance::Inherited);
    assert_eq!(fs.inheritance.source, SectionInheritance::Overridden);
    assert_eq!(fs.inheritance.lines, SectionInheritance::Inherited);
    assert_eq!(fs.inheritance.awards, SectionInheritance::Overridden);
    assert_eq!(fs.inheritance.win_rules, SectionInheritance::Inherited);
    assert_eq!(
        fs.inheritance.grid_effects,
        Some(SectionInheritance::Disabled)
    );
    assert!(fs.grid_effects.is_none());

    // Hold & Spin mode: overrides grid_effects with Lock coin action (EV = (1*2 + 5*1)/3 = 7/3)
    let hs = &draft_sheet.modes[2];
    assert_eq!(hs.mode_id, "hold-spin");
    assert_eq!(
        hs.inheritance.grid_effects,
        Some(SectionInheritance::Overridden)
    );
    let hs_ge = hs.grid_effects.as_ref().unwrap();
    assert_eq!(hs_ge.repeat, Repeat::None);
    assert_eq!(hs_ge.actions[0].kind, ActionKind::Lock);
    assert_eq!(hs_ge.actions[0].scope, Some(HoldScope::Feature));
    assert_eq!(
        hs_ge.actions[0].select,
        Selection::Symbol {
            id: "COIN".to_owned()
        }
    );
    let hs_coin = hs_ge.actions[0].coin_values.as_ref().unwrap();
    assert_eq!(hs_coin.expected_value, share(7, 3));

    // Check features metadata
    assert_eq!(draft_sheet.features[0].priority, 20);
    assert_eq!(
        draft_sheet.features[0].trigger.timing,
        TriggerTiming::Initial
    );
    assert!(matches!(
        draft_sheet.features[1].behavior,
        FeatureBehaviorSpec::Reset {
            initial_spins: 2,
            carry_trigger_holds: true,
            full_grid_bonus: Some(Amount(25_000_000)),
            full_grid_bonus_multiple: Some(ref m),
            ..
        } if m == "25×"
    ));

    // Now build a Verified Generation run + export .tar + reopen + verify full from_run_package parity!
    let cap = Amount(500_000_000);
    let settings = Settings {
        seed_prefix: [7; 24],
        seed_budget: 64,
        evidence_seeds: 32,
        enumeration_limit: 100,
        max_retained: 64,
        retention_policy: RetentionPolicy::PerBucket,
    };
    let mut observed = BTreeSet::new();
    for i in 0..32_u32 {
        let mut seed = [0_u8; 32];
        seed[..24].copy_from_slice(&settings.seed_prefix);
        seed[24..].copy_from_slice(&u64::from(i).to_be_bytes());
        let round =
            play_resolved_round(&snapshot, seed, snapshot.default_rules(Some(cap))).unwrap();
        if let Some(p) = round.allocation_payout() {
            observed.insert(p);
        }
    }
    let count = observed.len() as u64;
    let plan = PlanInput {
        cap,
        hit_rate: None,
        rtp: None,
        exacts: observed
            .iter()
            .map(|&payout| ExactTarget {
                payout,
                probability: share(1, count),
                minima: DiversityMinima::default(),
            })
            .collect(),
        ranges: vec![],
    };
    let run = Generation::prepare(&snapshot, &plan, settings).unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..64).unwrap();

    let origin = Origin {
        run_id: "run-v8".into(),
        revision_id: Some("rev-1".into()),
        input_digest: "a".repeat(64),
        result_digest: "b".repeat(64),
    };
    let archive_bytes = encode_run_package(
        Kind::Verified,
        origin.clone(),
        &run,
        &snapshot,
        &discovery,
        usize::MAX,
    )
    .unwrap();
    let package = read_run_package(archive_bytes.as_slice(), None).unwrap();

    // Reconstruct using canonical snapshot (same as package.snapshot) for byte-for-byte parity check
    let canonical_snapshot = read_canonical_lines(snapshot.canonical_math()).unwrap();
    let canonical_run =
        Generation::from_allocation(&canonical_snapshot, run.allocation().clone(), settings)
            .unwrap();
    let from_run_sheet = ParSheet::from_run(
        &canonical_snapshot,
        &canonical_run,
        &discovery,
        Some("V8 Dual Feature"),
        Some(ParSheetProvenance::from(&origin)),
        ParSheetOptions {
            include_reel_strips: false,
            include_payout_ledger: true,
            include_visual_kit: false,
        },
    )
    .unwrap();
    let from_pkg_sheet = ParSheet::from_run_package(
        &package,
        Some("V8 Dual Feature"),
        ParSheetOptions {
            include_reel_strips: false,
            include_payout_ledger: true,
            include_visual_kit: false,
        },
    )
    .unwrap();

    assert_eq!(from_run_sheet, from_pkg_sheet);
    assert_eq!(
        serde_json::to_vec(&from_run_sheet).unwrap(),
        serde_json::to_vec(&from_pkg_sheet).unwrap()
    );

    // Verify run sheet sections
    assert_eq!(from_pkg_sheet.scope, ParSheetScope::VerifiedRun);
    assert_eq!(
        from_pkg_sheet.verification.as_ref().unwrap().eligibility,
        VerificationEligibility::Verified
    );
    let breakdown = from_pkg_sheet.breakdown.as_ref().unwrap();
    assert!(breakdown.unexamined_budget.is_complete);
    let mode_sum = breakdown
        .mode_rtp
        .iter()
        .fold(Share::zero(), |acc, m| &acc + &m.rtp);
    assert_eq!(mode_sum, breakdown.credited_rtp);
    assert_eq!(breakdown.feature_performance.len(), 2);
    for feat in &breakdown.feature_performance {
        if feat.entry_probability.is_zero() {
            assert!(feat.one_in.is_none());
            assert!(feat.avg_win_per_entry.is_none());
        } else {
            assert!(feat.one_in.is_some());
            assert!(feat.avg_win_per_entry.is_some());
        }
    }
}

#[test]
fn incomplete_pool_sets_vi_none_and_zero_probability_options_are_none() {
    // v5 game where free-spins trigger symbol "S" never appears on reel 0..4 enough times
    // in a 1-seed scan, and one planned payout bucket (2x) is uncovered.
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 5,
        "streamVersion": 1,
        "id": "incomplete-v5",
        "modeId": "base",
        "modes": [
            {
                "id": "base",
                "symbols": ["A", "B", "S"],
                "strips": [["A", "B"], ["A"], ["A"], ["A"], ["A"]],
                "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
                "awards": [{ "symbolId": "B", "count": 1, "amount": ["2.0"], "quantize": "exact" }]
            },
            {
                "id": "bonus",
                "parent": "base"
            }
        ],
        "winRules": {
            "between": "sum",
            "stack": "highest",
            "wilds": [],
            "multipliers": [],
            "rules": [{
                "id": "lines",
                "kind": "line",
                "direction": "left-to-right",
                "minimum": 1,
                "priority": 10,
                "exclusive": false,
                "overlap": true,
                "within": "highest-per-path",
                "symbols": [],
                "awards": []
            }]
        },
        "freeSpins": {
            "modeId": "bonus",
            "symbolId": "S",
            "entryThreshold": 3,
            "retriggerThreshold": 3,
            "initialSpins": 3,
            "retriggerSpins": 1,
            "initialMultiplier": 1,
            "multiplierIncrement": 0
        }
    });
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let settings = Settings {
        seed_prefix: [0; 24],
        seed_budget: 16,
        evidence_seeds: 16,
        enumeration_limit: 10,
        max_retained: 16,
        retention_policy: RetentionPolicy::GlobalLimit,
    };
    let plan = PlanInput {
        cap: Amount(2_000_000),
        hit_rate: None,
        rtp: None,
        exacts: vec![
            ExactTarget {
                payout: Amount(0),
                probability: share(1, 2),
                minima: DiversityMinima::default(),
            },
            ExactTarget {
                payout: Amount(2_000_000),
                probability: share(1, 2),
                minima: DiversityMinima::default(),
            },
        ],
        ranges: vec![],
    };
    let run = Generation::prepare(&snapshot, &plan, settings).unwrap();
    // Scan only a single seed (ordinal 0) so at most one of the two buckets is covered!
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..1).unwrap();

    let sheet = ParSheet::from_run(
        &snapshot,
        &run,
        &discovery,
        None,
        None,
        ParSheetOptions::default(),
    )
    .unwrap();
    assert_eq!(sheet.scope, ParSheetScope::DevelopmentRun);
    let verification = sheet.verification.as_ref().unwrap();
    assert_eq!(verification.eligibility, VerificationEligibility::Blocked);
    assert_eq!(verification.missing_probability, share(1, 2));

    let final_pool = sheet.final_pool.as_ref().unwrap();
    assert_eq!(final_pool.coverage, share(1, 2));
    assert_eq!(final_pool.missing, share(1, 2));
    assert_eq!(final_pool.mean, None);
    assert_eq!(final_pool.variance, None);
    assert_eq!(final_pool.standard_deviation, None);
    assert_eq!(final_pool.volatility_index, None);
    assert_eq!(final_pool.coefficient_of_variation, None);
    assert_eq!(final_pool.skewness, None);
    assert_eq!(final_pool.quantiles, None);

    // Declared feature "bonus" has 0 entry probability -> one_in == None and avg_win_per_entry == None
    let breakdown = sheet.breakdown.as_ref().unwrap();
    assert_eq!(breakdown.feature_performance.len(), 1);
    let feat = &breakdown.feature_performance[0];
    assert_eq!(feat.mode_path, vec!["base", "bonus"]);
    assert_eq!(feat.entry_probability, share(0, 1));
    assert_eq!(feat.one_in, None);
    assert_eq!(feat.avg_win_per_entry, None);
}

#[test]
fn development_run_with_seed_shortfalls_and_archive_parity() {
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 1,
        "streamVersion": 1,
        "id": "dev-shortfall",
        "modeId": "base",
        "modes": [{
            "id": "base",
            "symbols": ["A", "B"],
            "strips": [["A", "B"], ["A"], ["A"], ["A"], ["A"]],
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": [{ "symbolId": "B", "count": 1, "amount": ["2.0"], "quantize": "exact" }]
        }]
    });
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let settings = Settings {
        seed_prefix: [3; 24],
        seed_budget: 8,
        evidence_seeds: 0,
        enumeration_limit: 10,
        max_retained: 8,
        retention_policy: RetentionPolicy::GlobalLimit,
    };
    // Require 50 distinct seeds for 2x when budget is only 8 -> Development with seed_shortfalls!
    let plan = PlanInput {
        cap: Amount(2_000_000),
        hit_rate: None,
        rtp: None,
        exacts: vec![
            ExactTarget {
                payout: Amount(0),
                probability: share(1, 2),
                minima: DiversityMinima::default(),
            },
            ExactTarget {
                payout: Amount(2_000_000),
                probability: share(1, 2),
                minima: DiversityMinima {
                    distinct_seeds: 50,
                    grids: 0,
                    patterns: 0,
                    experiences: 0,
                },
            },
        ],
        ranges: vec![],
    };
    let run = Generation::prepare(&snapshot, &plan, settings).unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..8).unwrap();
    let first_pattern = discovery
        .outcomes()
        .find(|o| o.payout == Amount(2_000_000))
        .unwrap()
        .pattern_hash
        .clone();
    let run = run.with_pattern_pins(PatternPins::from([(
        Amount(2_000_000),
        BTreeMap::from([(first_pattern, 10_000)]),
    )]));

    let origin = Origin {
        run_id: "dev-run".into(),
        revision_id: None,
        input_digest: "c".repeat(64),
        result_digest: "d".repeat(64),
    };
    let archive = encode_run_package(
        Kind::Development,
        origin.clone(),
        &run,
        &snapshot,
        &discovery,
        usize::MAX,
    )
    .unwrap();
    let package = read_run_package(archive.as_slice(), None).unwrap();

    let pkg_sheet =
        ParSheet::from_run_package(&package, Some("Dev Run"), ParSheetOptions::default()).unwrap();
    assert_eq!(pkg_sheet.scope, ParSheetScope::DevelopmentRun);
    assert!(pkg_sheet.metadata.distribution_hash.is_some());
    let ver = pkg_sheet.verification.as_ref().unwrap();
    assert_eq!(ver.eligibility, VerificationEligibility::Development);
    assert_eq!(ver.seed_shortfalls.len(), 1);
    assert_eq!(ver.seed_shortfalls[0].required, Amount(50));
    assert!(ver.has_pattern_pins);
}

#[test]
fn u128_and_biguint_total_cycle_serializes_as_decimal_string() {
    // 8 reels, each strip length 300 -> total_cycle = 300^8 = 65_610_000_000_000_000_000
    // Exceeds both JS Number.MAX_SAFE_INTEGER (9_007_199_254_740_991) and u64::MAX (18_446_744_073_709_551_615).
    let strip: Vec<&str> = vec!["A"; 300];
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "huge-cycle-v8",
        "modeId": "base",
        "dimensions": { "reels": 8, "rows": 3 },
        "modes": [{
            "id": "base",
            "symbols": ["A"],
            "strips": [strip, strip, strip, strip, strip, strip, strip, strip],
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1, 1, 1, 1] }],
            "awards": [{ "symbolId": "A", "count": 3, "amount": ["1.0"], "quantize": "exact" }],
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
            }
        }]
    });
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let sheet =
        ParSheet::from_snapshot(&snapshot, None, None, 100, ParSheetOptions::default()).unwrap();

    // Single-spin v8 snapshot reports UnsupportedEvaluator for single-spin enumerator
    assert_eq!(
        sheet.natural,
        NaturalDistribution::UnsupportedEvaluator {
            evaluator_version: 8
        }
    );

    let expected_cycle = "65610000000000000000";
    match &sheet.modes[0].source {
        SourceSpec::Cyclic(matrix) => {
            assert_eq!(matrix.strip_lengths, vec![300; 8]);
            assert_eq!(matrix.total_cycle, expected_cycle);
        }
        other => panic!("expected cyclic source, got {other:?}"),
    }

    // Verify serialized JSON stores totalCycle as a string literal, not a JSON number
    let json_val = serde_json::to_value(&sheet).unwrap();
    assert_eq!(
        json_val["modes"][0]["source"]["totalCycle"],
        serde_json::Value::String(expected_cycle.to_owned())
    );
}

#[test]
fn degenerate_zero_variance_zero_mean_and_high_bit_ratios() {
    // 1. Constant 1x payout: variance = 0, SD = 0, VI = 0, CV = 0, skewness = None
    let constant = summarize_distribution(
        &[WeightedOutcome {
            payout: WAGER,
            probability: share(1, 1),
        }],
        Some(Amount(WAGER as u64)),
        false,
    );
    assert_eq!(constant.variance, Some(share(0, 1)));
    assert_eq!(constant.standard_deviation, Some(0.0));
    assert_eq!(constant.volatility_index, Some(0.0));
    assert_eq!(constant.coefficient_of_variation, Some(0.0));
    assert_eq!(constant.skewness, None);
    assert!(
        constant
            .payout_bands
            .iter()
            .all(|b| b.variance_share.is_none())
    );

    // 2. Always 0x payout: CV = None, hit_rate = 0, every tail odd one_in = None
    let zero_only = summarize_distribution(
        &[WeightedOutcome {
            payout: 0,
            probability: share(1, 1),
        }],
        None,
        false,
    );
    assert_eq!(zero_only.rtp, share(0, 1));
    assert_eq!(zero_only.hit_rate, share(0, 1));
    assert_eq!(zero_only.coefficient_of_variation, None);
    assert!(zero_only.tail_odds.iter().all(|t| t.one_in.is_none()));

    // 3. High-bit ratio (> 2000 bits in numerator & denominator) converts cleanly without Inf/NaN
    let two_2048 = BigUint::from(1_u64) << 2048_u32;
    let three_times = &two_2048 * BigUint::from(3_u64);
    let four_times = &two_2048 * BigUint::from(4_u64);
    let r = ratio_to_f64(&three_times, &four_times);
    approx_eq(r, 0.75, 1e-15);

    // 4. CombinationLimitExceeded when limit is smaller than total combinations
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 1,
        "streamVersion": 1,
        "id": "limit-v1",
        "modeId": "base",
        "modes": [{
            "id": "base",
            "symbols": ["A", "B"],
            "strips": [["A", "B"], ["A", "B"], ["A", "B"], ["A", "B"], ["A", "B"]],
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": [{ "symbolId": "B", "count": 1, "amount": ["1.0"], "quantize": "exact" }]
        }]
    });
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let sheet =
        ParSheet::from_snapshot(&snapshot, None, None, 10, ParSheetOptions::default()).unwrap();
    assert_eq!(
        sheet.natural,
        NaturalDistribution::CombinationLimitExceeded {
            combinations: "32".to_owned(),
            limit: 10,
        }
    );
}

#[test]
fn negative_skewness_hand_calculated_exact() {
    // {0x: 1/4, 4x: 3/4}:
    //   E[X] = 3
    //   Var(X) = (1/4)*(9) + (3/4)*(1) = 3
    //   SD = sqrt(3)
    //   Third central moment = (1/4)*(-27) + (3/4)*(1) = -6
    //   Skewness = -6 / 3^(3/2) = -2 / sqrt(3)
    let summary = summarize_distribution(
        &[
            WeightedOutcome {
                payout: 0,
                probability: share(1, 4),
            },
            WeightedOutcome {
                payout: 4 * WAGER,
                probability: share(3, 4),
            },
        ],
        Some(Amount((4 * WAGER) as u64)),
        true,
    );
    assert_eq!(summary.rtp, share(3, 1));
    assert_eq!(summary.variance, Some(share(3, 1)));
    approx_eq(summary.standard_deviation.unwrap(), 3.0_f64.sqrt(), 1e-12);
    approx_eq(
        summary.volatility_index.unwrap(),
        1.96 * 3.0_f64.sqrt(),
        1e-12,
    );
    approx_eq(summary.skewness.unwrap(), -2.0 / 3.0_f64.sqrt(), 1e-12);
}

#[test]
fn v4_win_rules_and_v7_grid_effects_extraction() {
    // v4 Win Rules with Wild, Multiplier, Line + Scatter rules
    let v4_draft = json!({
        "version": 1,
        "evaluatorVersion": 4,
        "streamVersion": 1,
        "id": "v4-rules",
        "modeId": "base",
        "modes": [{
            "id": "base",
            "symbols": ["A", "S", "W"],
            "strips": [["A", "W"], ["A"], ["A"], ["S"], ["S"]],
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": [{ "symbolId": "A", "count": 3, "amount": ["1.0"], "quantize": "exact" }]
        }],
        "winRules": {
            "between": "sum",
            "stack": "highest",
            "wilds": [{ "symbolId": "W", "excludes": ["S"], "ownPay": false }],
            "multipliers": [{ "symbolId": "W", "factor": 3, "scope": "substitution" }],
            "rules": [
                {
                    "id": "lines",
                    "kind": "line",
                    "direction": "left-to-right",
                    "minimum": 3,
                    "priority": 20,
                    "exclusive": false,
                    "overlap": true,
                    "within": "highest-per-path",
                    "symbols": [],
                    "awards": []
                },
                {
                    "id": "scatter",
                    "kind": "scatter",
                    "direction": "left-to-right",
                    "minimum": 3,
                    "priority": 10,
                    "exclusive": false,
                    "overlap": true,
                    "within": "highest",
                    "symbols": ["S"],
                    "awards": [{ "count": 3, "amount": "2000000" }]
                }
            ]
        }
    });
    let v4_snapshot = resolve_lines(&v4_draft.to_string()).unwrap();
    let v4_sheet =
        ParSheet::from_snapshot(&v4_snapshot, None, None, 100, ParSheetOptions::default()).unwrap();
    assert_eq!(v4_sheet.metadata.evaluator_version, 4);
    assert!(v4_sheet.metadata.layout.is_none());
    let wr = v4_sheet.modes[0].win_rules.as_ref().unwrap();
    assert_eq!(wr.rules.len(), 2);
    assert_eq!(wr.rules[0].kind, RuleKind::Line);
    assert_eq!(wr.rules[1].kind, RuleKind::Scatter);
    // Stop 0: [A,A,A,S,S] -> line 1x + scatter(6 S's on reels 3-4) 2x = 3x
    // Stop 1: [W,A,A,S,S] -> line 1x*3 = 3x + scatter 2x = 5x
    // Natural RTP = (3 + 5) / 2 = 4x
    if let NaturalDistribution::Enumerated {
        combinations,
        summary,
        ..
    } = &v4_sheet.natural
    {
        assert_eq!(combinations, "2");
        assert_eq!(summary.rtp, share(4, 1));
    } else {
        panic!("expected enumerated v4 natural distribution");
    }

    // v7 Grid Effects with Cascade, Refill weights, and Collect coin value EV
    let v7_draft = json!({
        "version": 1,
        "evaluatorVersion": 7,
        "streamVersion": 1,
        "id": "v7-grid",
        "modeId": "base",
        "modes": [{
            "id": "base",
            "symbols": ["A", "C"],
            "strips": [["A", "C"], ["A"], ["A"], ["A"], ["A"]],
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": [{ "symbolId": "A", "count": 3, "amount": ["1.0"], "quantize": "exact" }]
        }],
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
        "gridEffects": {
            "repeat": "cascade",
            "limit": 3,
            "refill": [["A", 3], ["C", 1]],
            "actions": [{
                "id": "collect-c",
                "kind": "collect",
                "select": { "kind": "symbol", "id": "C" },
                "values": [["1000000", 1], ["3000000", 3]]
            }]
        }
    });
    let v7_snapshot = resolve_lines(&v7_draft.to_string()).unwrap();
    let v7_sheet =
        ParSheet::from_snapshot(&v7_snapshot, None, None, 100, ParSheetOptions::default()).unwrap();
    assert_eq!(v7_sheet.metadata.evaluator_version, 7);
    assert_eq!(
        v7_sheet.natural,
        NaturalDistribution::MultiSpin {
            evaluator_version: 7
        }
    );
    let ge = v7_sheet.modes[0].grid_effects.as_ref().unwrap();
    assert_eq!(ge.repeat, Repeat::Cascade);
    assert_eq!(ge.limit, 3);
    assert_eq!(ge.refill_total_weight, 4);
    assert_eq!(ge.refill[0].probability, share(3, 4));
    assert_eq!(ge.refill[1].probability, share(1, 4));
    // Coin EV = (1*1 + 3*3) / 4 = 10/4 = 5/2 = 2.5x
    assert_eq!(
        ge.actions[0].coin_values.as_ref().unwrap().expected_value,
        share(5, 2)
    );
}

#[test]
fn stale_identity_and_mandatory_outcome_diversity_block_verification() {
    let draft_b = json!({
        "version": 1,
        "evaluatorVersion": 1,
        "streamVersion": 1,
        "id": "game-b",
        "modeId": "base",
        "modes": [{
            "id": "base",
            "symbols": ["A", "B"],
            "strips": [["A", "B"], ["A"], ["A"], ["A"], ["A"]],
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": [{ "symbolId": "B", "count": 1, "amount": ["3.0"], "quantize": "exact" }]
        }]
    });
    let snap_b = resolve_lines(&draft_b.to_string()).unwrap();

    // Require 2 distinct grids on 2x payout (game has 2 winning stops) and scan only 1 winning stop.
    let draft_two = json!({
        "version": 1,
        "evaluatorVersion": 1,
        "streamVersion": 1,
        "id": "game-two",
        "modeId": "base",
        "modes": [{
            "id": "base",
            "symbols": ["A", "B", "C"],
            "strips": [["A", "B"], ["A", "C"], ["A"], ["A"], ["A"]],
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": [{ "symbolId": "B", "count": 1, "amount": ["2.0"], "quantize": "exact" }]
        }]
    });
    let snap_two = resolve_lines(&draft_two.to_string()).unwrap();
    let settings = Settings {
        seed_prefix: [0; 24],
        seed_budget: 16,
        evidence_seeds: 0,
        enumeration_limit: 10,
        max_retained: 16,
        retention_policy: RetentionPolicy::GlobalLimit,
    };
    let plan = PlanInput {
        cap: Amount(2_000_000),
        hit_rate: None,
        rtp: None,
        exacts: vec![
            ExactTarget {
                payout: Amount(0),
                probability: share(1, 2),
                minima: DiversityMinima::default(),
            },
            ExactTarget {
                payout: Amount(2_000_000),
                probability: share(1, 2),
                minima: DiversityMinima {
                    distinct_seeds: 1,
                    grids: 2,
                    patterns: 0,
                    experiences: 0,
                },
            },
        ],
        ranges: vec![],
    };
    let run = Generation::prepare(&snap_two, &plan, settings).unwrap();
    // Find one 0x seed and one 2x seed so pool is 100% covered by mass, but 2x has only 1 grid (< required 2)!
    let mut all = run.start();
    run.scan(&mut all, 0..16).unwrap();
    let seed_zero = all
        .outcomes()
        .find(|o| o.payout == Amount(0))
        .unwrap()
        .ordinal;
    let seed_two = all
        .outcomes()
        .find(|o| o.payout == Amount(2_000_000))
        .unwrap()
        .ordinal;
    let mut partial_grids = run.start();
    run.scan(&mut partial_grids, seed_zero..seed_zero + 1)
        .unwrap();
    run.scan(&mut partial_grids, seed_two..seed_two + 1)
        .unwrap();

    // 1. StaleIdentity check when mismatched snapshot is passed
    assert!(matches!(
        ParSheet::from_run(
            &snap_b,
            &run,
            &partial_grids,
            None,
            None,
            ParSheetOptions::default()
        ),
        Err(ParSheetError::StaleIdentity)
    ));

    // 2. Mandatory grid diversity shortfall -> Blocked (even though missing_probability == 0)
    let sheet = ParSheet::from_run(
        &snap_two,
        &run,
        &partial_grids,
        None,
        None,
        ParSheetOptions::default(),
    )
    .unwrap();
    let ver = sheet.verification.as_ref().unwrap();
    assert_eq!(ver.missing_probability, share(0, 1));
    assert_eq!(ver.eligibility, VerificationEligibility::Blocked);
    assert!(!ver.blocking_reasons.is_empty());
    // Because pool mass IS complete (coverage == 1), final_pool still computes exact VI!
    assert!(
        sheet
            .final_pool
            .as_ref()
            .unwrap()
            .volatility_index
            .is_some()
    );
}

#[test]
fn premature_and_non_contiguous_scans_block_verification_while_saturated_prefix_passes() {
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 1,
        "streamVersion": 1,
        "id": "scan-gate-v1",
        "modeId": "base",
        "modes": [{
            "id": "base",
            "symbols": ["A", "B"],
            "strips": [["A", "B"], ["A"], ["A"], ["A"], ["A"]],
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": [{ "symbolId": "B", "count": 1, "amount": ["2.0"], "quantize": "exact" }]
        }]
    });
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let plan = PlanInput {
        cap: Amount(2_000_000),
        hit_rate: None,
        rtp: None,
        exacts: vec![
            ExactTarget {
                payout: Amount(0),
                probability: share(1, 2),
                minima: DiversityMinima::default(),
            },
            ExactTarget {
                payout: Amount(2_000_000),
                probability: share(1, 2),
                minima: DiversityMinima::default(),
            },
        ],
        ranges: vec![],
    };

    // GlobalLimit with seed_budget = 16
    let global_settings = Settings {
        seed_prefix: [11; 24],
        seed_budget: 16,
        evidence_seeds: 0,
        enumeration_limit: 10,
        max_retained: 16,
        retention_policy: RetentionPolicy::GlobalLimit,
    };
    let global_run = Generation::prepare(&snapshot, &plan, global_settings).unwrap();

    // 1. Premature scan (0..8 < 16) that fills both buckets and meets all diversity minima -> Blocked
    let mut premature = global_run.start();
    global_run.scan(&mut premature, 0..8).unwrap();
    let premature_pool = global_run.build_pool(&premature).unwrap();
    assert!(premature_pool.missing_probability().is_zero());
    assert!(premature_pool.shortfalls().is_empty());

    let premature_sheet = ParSheet::from_run(
        &snapshot,
        &global_run,
        &premature,
        None,
        None,
        ParSheetOptions::default(),
    )
    .unwrap();
    assert_eq!(premature_sheet.scope, ParSheetScope::DevelopmentRun);
    let premature_ver = premature_sheet.verification.as_ref().unwrap();
    assert_eq!(premature_ver.eligibility, VerificationEligibility::Blocked);
    assert!(
        premature_ver
            .blocking_reasons
            .iter()
            .any(|reason| reason.contains("incomplete or non-contiguous")),
        "expected scan-completeness blocking reason, got {:?}",
        premature_ver.blocking_reasons
    );

    // 2. Non-contiguous scan (0..4 and 6..16) that fills both buckets -> Blocked
    let mut non_contiguous = global_run.start();
    global_run.scan(&mut non_contiguous, 0..4).unwrap();
    global_run.scan(&mut non_contiguous, 6..16).unwrap();
    let nc_pool = global_run.build_pool(&non_contiguous).unwrap();
    assert!(nc_pool.missing_probability().is_zero());
    assert!(nc_pool.shortfalls().is_empty());

    let nc_sheet = ParSheet::from_run(
        &snapshot,
        &global_run,
        &non_contiguous,
        None,
        None,
        ParSheetOptions::default(),
    )
    .unwrap();
    assert_eq!(nc_sheet.scope, ParSheetScope::DevelopmentRun);
    let nc_ver = nc_sheet.verification.as_ref().unwrap();
    assert_eq!(nc_ver.eligibility, VerificationEligibility::Blocked);
    assert!(
        nc_ver
            .blocking_reasons
            .iter()
            .any(|reason| reason.contains("incomplete or non-contiguous"))
    );

    // 3. Complete full-budget scan (0..16) -> VerifiedRun / Verified
    let mut full = global_run.start();
    global_run.scan(&mut full, 0..16).unwrap();
    let full_sheet = ParSheet::from_run(
        &snapshot,
        &global_run,
        &full,
        None,
        None,
        ParSheetOptions::default(),
    )
    .unwrap();
    assert_eq!(full_sheet.scope, ParSheetScope::VerifiedRun);
    let full_ver = full_sheet.verification.as_ref().unwrap();
    assert_eq!(full_ver.eligibility, VerificationEligibility::Verified);
    assert!(full_ver.blocking_reasons.is_empty());

    // 4. PerBucket contiguous saturated prefix (0..end with end < seed_budget) -> VerifiedRun / Verified
    let per_bucket_settings = Settings {
        seed_prefix: [11; 24],
        seed_budget: 64,
        evidence_seeds: 0,
        enumeration_limit: 10,
        max_retained: 4,
        retention_policy: RetentionPolicy::PerBucket,
    };
    let pb_run = Generation::prepare(&snapshot, &plan, per_bucket_settings).unwrap();
    let mut saturated = pb_run.start();
    let mut end = 0_u32;
    while !saturated.is_saturated() && end < per_bucket_settings.seed_budget {
        pb_run.scan(&mut saturated, end..end + 1).unwrap();
        end += 1;
    }
    assert!(saturated.is_saturated());
    assert!(end < per_bucket_settings.seed_budget);

    let sat_sheet = ParSheet::from_run(
        &snapshot,
        &pb_run,
        &saturated,
        None,
        None,
        ParSheetOptions::default(),
    )
    .unwrap();
    assert_eq!(sat_sheet.scope, ParSheetScope::VerifiedRun);
    let sat_ver = sat_sheet.verification.as_ref().unwrap();
    assert!(sat_ver.saturated);
    assert_eq!(sat_ver.eligibility, VerificationEligibility::Verified);
    assert!(sat_ver.blocking_reasons.is_empty());
}

#[test]
fn wager_normalized_par_sheet_stats_match_hand_calculated_rationals() {
    use emotiona_contract::composed::{BASE_WAGER, MAX_WAGER_COST, WagerMode};

    // 1. Hand-calculated 1.25x Ante Bet distribution (W = 1_250_000):
    //    Payouts (in base-wager millionths):
    //      0         (0x base = 0x cost),   p = 1/4
    //      500_000   (0.5x base = 0.4x cost), p = 1/4
    //      1_250_000 (1.25x base = 1x cost),  p = 1/4
    //      2_500_000 (2.5x base = 2x cost),   p = 1/4
    //    Normalized return Y = X / W in {0, 2/5, 1, 2} each with p = 1/4:
    //      E[Y] = (0 + 2/5 + 1 + 2) / 4 = 17/20 = 0.85
    //      E[Y^2] = (0 + 4/25 + 1 + 4) / 4 = 129/100
    //      Var(Y) = 129/100 - 289/400 = (516 - 289)/400 = 227/400 = 0.5675
    //      SD(Y) = sqrt(227)/20 ≈ 0.7533259586659681
    //      VI = 1.96 * SD(Y) ≈ 1.4765188789852975
    //      CV = SD(Y) / E[Y] = sqrt(227) / 17
    //      Profit (>1.25M) = 1/4, Break-even (==1.25M) = 1/4, Partial (0 < x < 1.25M) = 1/4, Zero = 1/4
    let ante_weights = vec![
        WeightedOutcome {
            payout: 0,
            probability: share(1, 4),
        },
        WeightedOutcome {
            payout: 500_000,
            probability: share(1, 4),
        },
        WeightedOutcome {
            payout: 1_250_000,
            probability: share(1, 4),
        },
        WeightedOutcome {
            payout: 2_500_000,
            probability: share(1, 4),
        },
    ];
    let ante_summary = summarize_distribution_for_wager(
        &ante_weights,
        Some(Amount(10_000_000)),
        Amount(1_250_000),
        true,
    );
    assert_eq!(ante_summary.rtp, share(17, 20));
    assert_eq!(ante_summary.mean, Some(share(17, 20)));
    assert_eq!(ante_summary.hit_rate, share(3, 4));
    assert_eq!(ante_summary.profit_rate, share(1, 4));
    assert_eq!(ante_summary.break_even_rate, share(1, 4));
    assert_eq!(ante_summary.partial_return_rate, share(1, 4));
    assert_eq!(ante_summary.zero_win_rate, share(1, 4));
    assert_eq!(ante_summary.variance, Some(share(227, 400)));
    let expected_sd = (227.0_f64).sqrt() / 20.0;
    approx_eq(ante_summary.standard_deviation.unwrap(), expected_sd, 1e-12);
    approx_eq(
        ante_summary.volatility_index.unwrap(),
        PAR_VOLATILITY_Z * expected_sd,
        1e-12,
    );
    approx_eq(
        ante_summary.coefficient_of_variation.unwrap(),
        (227.0_f64).sqrt() / 17.0,
        1e-12,
    );
    // Tail odds and bands are cost-relative with explicit `× cost` labels:
    let ge_1x_cost = ante_summary
        .tail_odds
        .iter()
        .find(|t| t.label == ">=1× cost")
        .expect("missing >=1× cost tail odd");
    assert_eq!(ge_1x_cost.threshold, RoundAward(1_250_000));
    assert_eq!(ge_1x_cost.probability, share(1, 2)); // 1.25M and 2.5M
    let gt_1x_cost = ante_summary
        .tail_odds
        .iter()
        .find(|t| t.label == ">1× cost")
        .expect("missing >1× cost tail odd");
    assert_eq!(gt_1x_cost.probability, share(1, 4)); // 2.5M only
    let band_lt1 = ante_summary
        .payout_bands
        .iter()
        .find(|b| b.label == "<1× cost")
        .expect("missing <1× cost band");
    assert_eq!(band_lt1.outcome_count, 1);
    assert_eq!(band_lt1.probability, share(1, 4));
    assert_eq!(band_lt1.rtp, share(1, 10)); // 1/4 * 0.4
    assert_eq!(band_lt1.mean, Some(share(2, 5))); // 0.4x cost
    let band_1_5 = ante_summary
        .payout_bands
        .iter()
        .find(|b| b.label == "1–5× cost")
        .expect("missing 1–5× cost band");
    assert_eq!(band_1_5.outcome_count, 2); // 1.25M and 2.5M
    assert_eq!(band_1_5.probability, share(1, 2));
    assert_eq!(band_1_5.rtp, share(3, 4)); // 1/4 * 1 + 1/4 * 2
    assert_eq!(band_1_5.mean, Some(share(3, 2))); // 1.5x cost

    // Payout ledger RTP contributions sum exactly to summary.rtp:
    let ledger = ante_summary.payout_ledger.as_ref().unwrap();
    let ledger_rtp_sum = ledger
        .iter()
        .fold(Share::zero(), |acc, row| &acc + &row.rtp);
    assert_eq!(ledger_rtp_sum, share(17, 20));

    // 2. Hand-calculated 100x Buy Bonus (W = 100_000_000) & 10_000x MAX_WAGER_COST precision:
    //    100x Buy Bonus: 50x base (p=1/2), 100x base (p=1/4), 184x base (p=1/4)
    //    Y = X / 100 in {1/2, 1, 46/25}:
    //      E[Y] = 1/2*1/2 + 1/4*1 + 1/4*(46/25) = 1/4 + 1/4 + 23/50 = 24/25 = 96%.
    //      Profit = 1/4, Break-even = 1/4, Partial = 1/2, Zero = 0.
    let buy_weights = vec![
        WeightedOutcome {
            payout: 50_000_000,
            probability: share(1, 2),
        },
        WeightedOutcome {
            payout: 100_000_000,
            probability: share(1, 4),
        },
        WeightedOutcome {
            payout: 184_000_000,
            probability: share(1, 4),
        },
    ];
    let buy_summary = summarize_distribution_for_wager(
        &buy_weights,
        Some(Amount(500_000_000)),
        Amount(100_000_000),
        true,
    );
    assert_eq!(buy_summary.rtp, share(24, 25));
    assert_eq!(buy_summary.hit_rate, share(1, 1));
    assert_eq!(buy_summary.profit_rate, share(1, 4));
    assert_eq!(buy_summary.break_even_rate, share(1, 4));
    assert_eq!(buy_summary.partial_return_rate, share(1, 2));
    assert_eq!(buy_summary.zero_win_rate, Share::zero());

    // 10_000x MAX_WAGER_COST precision check (no overflow):
    let max_weights = vec![
        WeightedOutcome {
            payout: 0,
            probability: share(1, 2),
        },
        WeightedOutcome {
            payout: u128::from(MAX_WAGER_COST.0) * 2,
            probability: share(1, 2),
        },
    ];
    let max_summary = summarize_distribution_for_wager(&max_weights, None, MAX_WAGER_COST, false);
    assert_eq!(max_summary.rtp, share(1, 1));
    assert_eq!(max_summary.variance, Some(share(1, 1)));
    assert_eq!(max_summary.profit_rate, share(1, 2));

    // 3. 1x BASE_WAGER keeps exact legacy labels and omits wager metadata in JSON!
    let base_summary =
        summarize_distribution_for_wager(&ante_weights, Some(Amount(10_000_000)), BASE_WAGER, true);
    assert_eq!(
        base_summary,
        summarize_distribution(&ante_weights, Some(Amount(10_000_000)), true)
    );
    assert!(base_summary.tail_odds.iter().any(|t| t.label == ">=1×"));
    assert!(base_summary.payout_bands.iter().any(|b| b.label == "<1×"));

    // 4. Full ParSheet::from_snapshot, from_run, and from_run_package for 1.25x Ante Bet and 100x Buy Bonus
    let win_rules = json!({
        "between": "sum",
        "stack": "highest",
        "wilds": [],
        "multipliers": [],
        "rules": [{
            "id": "paylines",
            "kind": "line",
            "direction": "left-to-right",
            "minimum": 1,
            "priority": 10,
            "exclusive": false,
            "overlap": true,
            "within": "highest-per-path",
            "symbols": [],
            "awards": []
        }]
    });
    let ante_draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "par-ante-125x",
        "modeId": "ante-bet",
        "dimensions": { "reels": 5, "rows": 3 },
        "wagerMode": { "kind": "ante-bet", "id": "ante-bet", "cost": "1250000" },
        "modes": [
            {
                "id": "base",
                "symbols": ["A", "B", "C", "D"],
                "strips": [["A", "B", "C", "D"], ["A"], ["A"], ["A"], ["A"]],
                "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
                "awards": [
                    { "symbolId": "B", "count": 1, "amount": ["0.5"], "quantize": "exact" },
                    { "symbolId": "C", "count": 1, "amount": ["1.25"], "quantize": "exact" },
                    { "symbolId": "D", "count": 1, "amount": ["2.5"], "quantize": "exact" }
                ],
                "winRules": win_rules
            },
            {
                "id": "ante-bet",
                "parent": "base",
                "strips": [["A", "B", "C", "D"], ["A"], ["A"], ["A"], ["A"]]
            }
        ]
    });
    let ante_snap = resolve_lines(&ante_draft.to_string()).unwrap();
    let draft_sheet = ParSheet::from_snapshot(
        &ante_snap,
        Some("Ante 1.25x PAR"),
        Some(Amount(10_000_000)),
        100,
        ParSheetOptions::default(),
    )
    .unwrap();
    assert_eq!(draft_sheet.metadata.wager, Some(Amount(1_250_000)));
    assert_eq!(
        draft_sheet.metadata.wager_multiple.as_deref(),
        Some("1.25×")
    );
    assert_eq!(
        draft_sheet.metadata.wager_mode,
        Some(WagerMode::AnteBet {
            id: "ante-bet".into(),
            cost: Amount(1_250_000),
        })
    );
    assert!(
        draft_sheet
            .metadata
            .required_event_capabilities
            .contains(&EventCapability::AlternateWager)
    );

    let plan = PlanInput {
        cap: Amount(10_000_000),
        hit_rate: Some(share(3, 4)),
        rtp: Some(share(17, 20)),
        exacts: vec![
            ExactTarget {
                payout: Amount(0),
                probability: share(1, 4),
                minima: DiversityMinima::default(),
            },
            ExactTarget {
                payout: Amount(500_000),
                probability: share(1, 4),
                minima: DiversityMinima::default(),
            },
            ExactTarget {
                payout: Amount(1_250_000),
                probability: share(1, 4),
                minima: DiversityMinima::default(),
            },
            ExactTarget {
                payout: Amount(2_500_000),
                probability: share(1, 4),
                minima: DiversityMinima::default(),
            },
        ],
        ranges: vec![],
    };
    let settings = Settings {
        seed_prefix: [0x55; 24],
        seed_budget: 64,
        evidence_seeds: 32,
        enumeration_limit: 100,
        max_retained: 64,
        retention_policy: RetentionPolicy::GlobalLimit,
    };
    let run = Generation::prepare(&ante_snap, &plan, settings).unwrap();
    let mut disc = run.start();
    run.scan(&mut disc, 0..64).unwrap();
    let origin = Origin {
        run_id: "par-ante-run".into(),
        revision_id: None,
        input_digest: "a".repeat(64),
        result_digest: "b".repeat(64),
    };
    let bytes =
        encode_run_package(Kind::Verified, origin, &run, &ante_snap, &disc, usize::MAX).unwrap();
    let pkg = read_run_package(bytes.as_slice(), None).unwrap();
    let run_sheet = ParSheet::from_run_package(
        &pkg,
        Some("Ante 1.25x PAR"),
        ParSheetOptions {
            include_reel_strips: false,
            include_payout_ledger: true,
            include_visual_kit: false,
        },
    )
    .unwrap();
    assert_eq!(run_sheet.scope, ParSheetScope::VerifiedRun);
    assert_eq!(run_sheet.planned.as_ref().unwrap().rtp, share(17, 20));
    assert_eq!(run_sheet.final_pool.as_ref().unwrap().rtp, share(17, 20));
    assert_eq!(
        run_sheet.final_pool.as_ref().unwrap().variance,
        Some(share(227, 400))
    );
    assert_eq!(
        run_sheet.breakdown.as_ref().unwrap().credited_rtp,
        share(17, 20)
    );

    // Standard 1x ParSheet JSON omits wager, wagerMultiple, wagerMode completely:
    let base_snap = resolve_lines(
        &json!({
            "version": 1,
            "evaluatorVersion": 1,
            "streamVersion": 1,
            "id": "par-1x-check",
            "modeId": "base",
            "modes": [{
                "id": "base",
                "symbols": ["A", "B"],
                "strips": [["A", "B"], ["A"], ["A"], ["A"], ["A"]],
                "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
                "awards": [{ "symbolId": "B", "count": 1, "amount": ["2.0"], "quantize": "exact" }]
            }]
        })
        .to_string(),
    )
    .unwrap();
    let base_sheet =
        ParSheet::from_snapshot(&base_snap, None, None, 100, ParSheetOptions::default()).unwrap();
    let base_json = serde_json::to_value(&base_sheet).unwrap();
    let meta = base_json["metadata"].as_object().unwrap();
    assert!(!meta.contains_key("wager"));
    assert!(!meta.contains_key("wagerMultiple"));
    assert!(!meta.contains_key("wagerMode"));
}

#[test]
fn summarize_distribution_aggregates_duplicate_payouts_across_wagers() {
    // Duplicate 0 payouts (1/6 + 1/4 = 5/12) and duplicate positive payouts
    // (2x: 1/6 + 1/12 = 1/4), plus distinct payouts (1x: 1/6, 4x: 1/6),
    // using denominators 4, 6, and 12 to exercise combine_denominators.
    // Total mass = 5/12 + 3/12 + 2/12 + 2/12 = 1/1.
    let weights = [
        WeightedOutcome {
            payout: 0,
            probability: share(1, 6),
        },
        WeightedOutcome {
            payout: 2_000_000,
            probability: share(1, 6),
        },
        WeightedOutcome {
            payout: 0,
            probability: share(1, 4),
        },
        WeightedOutcome {
            payout: 1_000_000,
            probability: share(1, 6),
        },
        WeightedOutcome {
            payout: 2_000_000,
            probability: share(1, 12),
        },
        WeightedOutcome {
            payout: 4_000_000,
            probability: share(1, 6),
        },
    ];
    let cap = Some(Amount(4_000_000));

    // 1x base wager (1_000_000):
    //   E[X] = (0*5 + 1*2 + 2*3 + 4*2) / 12 = 16/12 = 4/3
    //   E[X^2] = (0*5 + 1*2 + 4*3 + 16*2) / 12 = 46/12 = 23/6
    //   Var(X) = 23/6 - 16/9 = 37/18
    let base_summary = summarize_distribution(&weights, cap, true);
    assert_eq!(base_summary.coverage, share(1, 1));
    assert_eq!(base_summary.missing, share(0, 1));
    assert_eq!(base_summary.hit_rate, share(7, 12));
    assert_eq!(base_summary.rtp, share(4, 3));
    assert_eq!(base_summary.mean, Some(share(4, 3)));
    assert_eq!(base_summary.variance, Some(share(37, 18)));
    let expected_base_sd = (37.0_f64 / 18.0_f64).sqrt();
    approx_eq(
        base_summary.standard_deviation.unwrap(),
        expected_base_sd,
        1e-12,
    );
    approx_eq(
        base_summary.volatility_index.unwrap(),
        PAR_VOLATILITY_Z * expected_base_sd,
        1e-12,
    );
    assert_eq!(base_summary.cap_frequency, Some(share(1, 6)));
    assert_eq!(base_summary.profit_rate, share(5, 12));
    assert_eq!(base_summary.break_even_rate, share(1, 6));
    assert_eq!(base_summary.partial_return_rate, share(0, 1));
    assert_eq!(base_summary.zero_win_rate, share(5, 12));
    let ledger = base_summary.payout_ledger.as_ref().unwrap();
    assert_eq!(ledger.len(), 4);
    assert_eq!(ledger[0].payout, RoundAward(0));
    assert_eq!(ledger[0].probability, share(5, 12));
    assert_eq!(ledger[2].payout, RoundAward(2_000_000));
    assert_eq!(ledger[2].probability, share(1, 4));

    // 2x alternate wager (2_000_000):
    //   E[Y] = E[X] / 2 = 2/3, Var(Y) = Var(X) / 4 = 37/72
    //   1x payout (1_000_000) -> partial return (1/6)
    //   2x payout (2_000_000) -> break-even (1/4)
    //   4x payout (4_000_000) -> profit (1/6)
    let double_summary = summarize_distribution_for_wager(&weights, cap, Amount(2_000_000), false);
    assert_eq!(double_summary.coverage, share(1, 1));
    assert_eq!(double_summary.missing, share(0, 1));
    assert_eq!(double_summary.hit_rate, share(7, 12));
    assert_eq!(double_summary.rtp, share(2, 3));
    assert_eq!(double_summary.mean, Some(share(2, 3)));
    assert_eq!(double_summary.variance, Some(share(37, 72)));
    let expected_double_sd = (37.0_f64 / 72.0_f64).sqrt();
    approx_eq(
        double_summary.standard_deviation.unwrap(),
        expected_double_sd,
        1e-12,
    );
    approx_eq(
        double_summary.volatility_index.unwrap(),
        PAR_VOLATILITY_Z * expected_double_sd,
        1e-12,
    );
    assert_eq!(double_summary.cap_frequency, Some(share(1, 6)));
    assert_eq!(double_summary.profit_rate, share(1, 6));
    assert_eq!(double_summary.break_even_rate, share(1, 4));
    assert_eq!(double_summary.partial_return_rate, share(1, 6));
    assert_eq!(double_summary.zero_win_rate, share(5, 12));
}
