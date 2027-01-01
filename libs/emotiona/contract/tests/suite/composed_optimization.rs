use std::collections::BTreeMap;

use emotiona_contract::{
    Amount,
    composed::{self, MAX_STEPS_V8},
    optimization::{
        AmountBounds, ArrangementLimit, AwardBounds, AwardKey, CHECKPOINT_VERSION, Constraints,
        CountBounds, FreeSpinsRuleBounds, GeneSpace, GeneSupport, GeneticCheckpoint, GeneticConfig,
        GeneticPreset, GeneticSearch, GeneticSettings, GridCoinWeightBounds,
        GridCollectWeightsSpec, HoldSpinRuleBounds, ModeGeneSettings, ModeGeneSupport,
        ModeInheritanceFlags, PriorityWeights, Rejection, RuleAwardBounds, StopReason,
        StripArrangementBounds, TargetStopConfig, U32Bounds, WeightBounds, WeightGeneSpec,
        derive_seeds, measure_composed_training_cv, measure_seeds_fast, metrics_rtp_ppm,
    },
    resolution::{read_canonical_lines, resolve_lines},
    round::{RoundError, play_resolved_round},
};
use serde_json::{Value, json};

fn classic_line_win_rules() -> Value {
    json!({
        "between": "sum",
        "stack": "highest",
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
        }],
        "wilds": [],
        "multipliers": []
    })
}

fn ways_win_rules(symbol: &str, awards: Value) -> Value {
    json!({
        "between": "sum",
        "stack": "highest",
        "rules": [{
            "id": "ways-a",
            "kind": "ways",
            "direction": "left-to-right",
            "minimum": 3,
            "priority": 10,
            "exclusive": false,
            "overlap": true,
            "within": "sum",
            "symbols": [symbol],
            "awards": awards
        }],
        "wilds": [],
        "multipliers": []
    })
}

fn orchard_v8_json(policy: Option<&str>) -> Value {
    let mut doc = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "orchard-free-spins-v8",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "winRules": classic_line_win_rules(),
        "modes": [
            {
                "id": "base",
                "symbols": ["bell", "cherry", "diamond", "lemon", "seven", "star"],
                "strips": [
                    ["cherry", "lemon", "bell", "star", "cherry", "diamond", "lemon", "seven"],
                    ["lemon", "cherry", "star", "bell", "lemon", "cherry", "diamond", "seven"],
                    ["cherry", "bell", "lemon", "star", "cherry", "seven", "lemon", "diamond"],
                    ["lemon", "cherry", "bell", "cherry", "star", "lemon", "diamond", "seven"],
                    ["cherry", "lemon", "bell", "star", "cherry", "diamond", "seven", "lemon"]
                ],
                "lines": [
                    { "id": "middle", "rows": [1, 1, 1, 1, 1] },
                    { "id": "top", "rows": [0, 0, 0, 0, 0] },
                    { "id": "bottom", "rows": [2, 2, 2, 2, 2] }
                ],
                "awards": [
                    { "symbolId": "bell", "count": 3, "amount": ["2"], "quantize": "exact" },
                    { "symbolId": "bell", "count": 4, "amount": ["4"], "quantize": "exact" },
                    { "symbolId": "bell", "count": 5, "amount": ["8"], "quantize": "exact" },
                    { "symbolId": "cherry", "count": 3, "amount": ["1"], "quantize": "exact" },
                    { "symbolId": "cherry", "count": 4, "amount": ["2"], "quantize": "exact" },
                    { "symbolId": "cherry", "count": 5, "amount": ["4"], "quantize": "exact" },
                    { "symbolId": "diamond", "count": 3, "amount": ["3"], "quantize": "exact" },
                    { "symbolId": "diamond", "count": 5, "amount": ["10"], "quantize": "exact" },
                    { "symbolId": "lemon", "count": 3, "amount": ["1.5"], "quantize": "exact" },
                    { "symbolId": "lemon", "count": 5, "amount": ["5"], "quantize": "exact" },
                    { "symbolId": "seven", "count": 3, "amount": ["4"], "quantize": "exact" },
                    { "symbolId": "seven", "count": 5, "amount": ["12"], "quantize": "exact" },
                    { "symbolId": "star", "count": 3, "amount": ["1"], "quantize": "exact" }
                ]
            },
            {
                "id": "free-spins",
                "parent": "base",
                "independentWeights": [
                    ["bell", 30],
                    ["cherry", 16],
                    ["diamond", 18],
                    ["lemon", 14],
                    ["seven", 18],
                    ["star", 4]
                ]
            }
        ],
        "features": [{
            "modeId": "free-spins",
            "priority": 10,
            "trigger": {
                "symbolId": "star",
                "from": ["base"],
                "entryThreshold": 3,
                "timing": "initial"
            },
            "behavior": {
                "kind": "additive",
                "initialSpins": 6,
                "retriggerThreshold": 3,
                "retriggerSpins": 4,
                "multiplier": {
                    "initial": 2,
                    "increment": 1,
                    "stepOn": "spin",
                    "resetPerSpin": false,
                    "multiplyCoins": false
                }
            }
        }]
    });
    if let Some(kind) = policy {
        doc["maximumReturnPolicy"] = json!({ "version": 1, "kind": kind });
    }
    doc
}

fn pocket_v8_json(feature_matches_base: bool, policy: Option<&str>) -> Value {
    let feat_weights = if feature_matches_base {
        json!([["A", 2], ["B", 4], ["S", 2]])
    } else {
        json!([["A", 4], ["B", 2], ["S", 2]])
    };
    let mut doc = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "pocket-free-spins-v8",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "winRules": classic_line_win_rules(),
        "modes": [
            {
                "id": "base",
                "symbols": ["A", "B", "S"],
                "independentWeights": [["A", 2], ["B", 4], ["S", 2]],
                "lines": [{ "id": "middle", "rows": [1, 1, 1, 1, 1] }],
                "awards": [
                    { "symbolId": "A", "count": 3, "amount": ["2"], "quantize": "exact" },
                    { "symbolId": "A", "count": 4, "amount": ["4"], "quantize": "exact" },
                    { "symbolId": "A", "count": 5, "amount": ["8"], "quantize": "exact" },
                    { "symbolId": "B", "count": 3, "amount": ["1"], "quantize": "exact" },
                    { "symbolId": "B", "count": 5, "amount": ["3"], "quantize": "exact" }
                ]
            },
            {
                "id": "free-spins",
                "parent": "base",
                "independentWeights": feat_weights
            }
        ],
        "features": [{
            "modeId": "free-spins",
            "priority": 10,
            "trigger": {
                "symbolId": "S",
                "from": ["base"],
                "entryThreshold": 4,
                "timing": "initial"
            },
            "behavior": {
                "kind": "additive",
                "initialSpins": 5,
                "retriggerThreshold": 5,
                "retriggerSpins": 3,
                "multiplier": {
                    "initial": 2,
                    "increment": 0,
                    "stepOn": "spin",
                    "resetPerSpin": false,
                    "multiplyCoins": false
                }
            }
        }]
    });
    if let Some(kind) = policy {
        doc["maximumReturnPolicy"] = json!({ "version": 1, "kind": kind });
    }
    doc
}

fn grid_effects_v8_json(repeat: &str, include_mystery: bool, policy: Option<&str>) -> Value {
    let mut actions = vec![json!({
        "id": "coin",
        "kind": "collect",
        "select": { "kind": "symbol", "id": "C" },
        "values": [["2000000", 2], ["5000000", 6]]
    })];
    if include_mystery {
        actions.push(json!({
            "id": "myst",
            "kind": "mystery",
            "select": { "kind": "symbol", "id": "B" }
        }));
    }
    let mut grid_effects = json!({
        "repeat": repeat,
        "limit": if repeat == "none" { 0 } else { 3 },
        "actions": actions
    });
    if repeat != "none" || include_mystery {
        grid_effects["refill"] = json!([["A", 4], ["B", 4], ["C", 2]]);
    }
    let mut doc = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "grid-effects-v8",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "winRules": ways_win_rules(
            "A",
            json!([
                { "count": 3, "amount": "1000000" },
                { "count": 4, "amount": "2000000" },
                { "count": 5, "amount": "4000000" }
            ]),
        ),
        "gridEffects": grid_effects,
        "modes": [{
            "id": "base",
            "symbols": ["A", "B", "C"],
            "strips": [
                ["A", "B", "C", "A", "B", "A"],
                ["B", "A", "C", "B", "A", "B"],
                ["A", "C", "B", "A", "B", "C"],
                ["B", "A", "B", "C", "A", "B"],
                ["A", "B", "A", "C", "B", "A"]
            ],
            "lines": [],
            "awards": []
        }]
    });
    if let Some(kind) = policy {
        doc["maximumReturnPolicy"] = json!({ "version": 1, "kind": kind });
    }
    doc
}

fn cascading_free_spins_v8_json(policy: Option<&str>) -> Value {
    let mut doc = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "cascading-fs-v8",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "winRules": classic_line_win_rules(),
        "gridEffects": {
            "repeat": "cascade",
            "limit": 3,
            "refill": [["A", 4], ["B", 4], ["S", 2]],
            "actions": []
        },
        "modes": [
            {
                "id": "base",
                "symbols": ["A", "B", "S"],
                "strips": [
                    ["A", "B", "S", "A", "B", "A"],
                    ["B", "A", "S", "B", "A", "B"],
                    ["A", "S", "B", "A", "B", "A"],
                    ["B", "A", "B", "S", "A", "B"],
                    ["A", "B", "A", "S", "B", "A"]
                ],
                "lines": [{ "id": "middle", "rows": [1, 1, 1, 1, 1] }],
                "awards": [
                    { "symbolId": "A", "count": 3, "amount": ["2"], "quantize": "exact" },
                    { "symbolId": "A", "count": 4, "amount": ["4"], "quantize": "exact" },
                    { "symbolId": "A", "count": 5, "amount": ["8"], "quantize": "exact" },
                    { "symbolId": "B", "count": 3, "amount": ["1"], "quantize": "exact" }
                ]
            },
            {
                "id": "free-spins",
                "parent": "base",
                "independentWeights": [["A", 10], ["B", 8], ["S", 1]]
            }
        ],
        "features": [{
            "modeId": "free-spins",
            "priority": 10,
            "trigger": {
                "symbolId": "S",
                "from": ["base"],
                "entryThreshold": 3,
                "timing": "accumulated"
            },
            "behavior": {
                "kind": "additive",
                "initialSpins": 5,
                "retriggerThreshold": 5,
                "retriggerSpins": 2,
                "multiplier": {
                    "initial": 1,
                    "increment": 1,
                    "stepOn": "cascade",
                    "resetPerSpin": true,
                    "multiplyCoins": false
                }
            }
        }]
    });
    if let Some(kind) = policy {
        doc["maximumReturnPolicy"] = json!({ "version": 1, "kind": kind });
    }
    doc
}

fn hold_spin_v8_json(policy: Option<&str>) -> Value {
    let mut doc = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "hold-spin-v8",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "winRules": classic_line_win_rules(),
        "modes": [
            {
                "id": "base",
                "symbols": ["A", "B", "C"],
                "strips": [
                    ["A", "B", "C", "A", "B", "C"],
                    ["B", "A", "C", "B", "A", "C"],
                    ["A", "C", "B", "A", "C", "B"],
                    ["B", "A", "B", "C", "A", "B"],
                    ["A", "B", "A", "C", "B", "A"]
                ],
                "lines": [{ "id": "middle", "rows": [1, 1, 1, 1, 1] }],
                "awards": [
                    { "symbolId": "A", "count": 3, "amount": ["2"], "quantize": "exact" },
                    { "symbolId": "A", "count": 5, "amount": ["6"], "quantize": "exact" },
                    { "symbolId": "B", "count": 3, "amount": ["1"], "quantize": "exact" }
                ]
            },
            {
                "id": "hold-spin",
                "parent": "base",
                "independentWeights": [["A", 4], ["B", 4], ["C", 2]],
                "gridEffects": {
                    "repeat": "none",
                    "limit": 0,
                    "actions": [{
                        "id": "lock-coins",
                        "kind": "lock",
                        "select": { "kind": "symbol", "id": "C" },
                        "values": [["1000000", 3], ["3000000", 1]],
                        "scope": "feature"
                    }]
                }
            }
        ],
        "features": [{
            "modeId": "hold-spin",
            "priority": 10,
            "trigger": {
                "symbolId": "C",
                "from": ["base"],
                "entryThreshold": 3,
                "timing": "initial"
            },
            "behavior": {
                "kind": "reset",
                "initialSpins": 3,
                "carryTriggerHolds": true,
                "fullGridBonus": "20000000",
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
        doc["maximumReturnPolicy"] = json!({ "version": 1, "kind": kind });
    }
    doc
}

fn topology_v8_json(policy: Option<&str>) -> Value {
    let mut doc = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "topology-ways-v8",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "layout": {
            "heights": [2, 3, 3, 3, 2],
            "inactive": []
        },
        "winRules": ways_win_rules(
            "A",
            json!([
                { "count": 3, "amount": "1000000" },
                { "count": 4, "amount": "2500000" },
                { "count": 5, "amount": "5000000" }
            ]),
        ),
        "modes": [{
            "id": "base",
            "symbols": ["A", "B"],
            "strips": [
                ["A", "B", "A", "B"],
                ["A", "B", "A", "B"],
                ["A", "B", "A", "B"],
                ["A", "B", "A", "B"],
                ["A", "B", "A", "B"]
            ],
            "lines": [],
            "awards": []
        }]
    });
    if let Some(kind) = policy {
        doc["maximumReturnPolicy"] = json!({ "version": 1, "kind": kind });
    }
    doc
}

fn small_ga_config() -> GeneticConfig {
    GeneticConfig {
        preset: GeneticPreset::Custom,
        generations: 2,
        population_size: 6,
        training_rounds: 32,
        holdout_rounds: 256,
        holdout_top_k: 3,
        elitism_count: None,
        tournament_size: None,
        crossover_rate_ppm: None,
        mutation_rate_ppm: None,
        target_stop: None,
    }
}

fn empty_settings(seed_byte: u8, config: GeneticConfig) -> GeneticSettings {
    GeneticSettings {
        config,
        max_seconds: Some(60),
        sample_seed: [seed_byte; 32],
        cap: Amount(50_000_000),
        target_rtp: Some(Amount(960_000)),
        target_hit_ppm: Some(300_000),
        priority: PriorityWeights::prioritize_rtp(),
        awards: Vec::new(),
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
    }
}

#[test]
fn v8_symbol_conversion_disables_free_spins_rule_genes_at_both_levels() {
    let draft: Value =
        serde_json::from_str(include_str!("../fixtures/symbol-conversion-v8.json")).unwrap();
    let support = GeneSupport::for_snapshot(&resolve_lines(&draft.to_string()).unwrap());
    assert!(!support.free_spins_rules);
    assert!(support.awards && support.reel_counts);
    let mode = &support.modes["free"];
    assert!(!mode.free_spins_rules && !mode.hold_spin_rules);
}

#[test]
fn v8_gene_support_matrix_and_repeat_none_omits_refill() {
    // 1. Orchard Free Spins v8
    let orchard = resolve_lines(&orchard_v8_json(None).to_string()).unwrap();
    assert_eq!(
        GeneSupport::for_snapshot(&orchard),
        GeneSupport {
            awards: true,
            reel_counts: true,
            base_weights: false,
            feature_weights: true,
            strip_arrangement: true,
            rule_awards: false,
            grid_refill_weights: false,
            grid_collect_weights: false,
            free_spins_rules: true,
            wager_cost: false,
            modes: BTreeMap::from([(
                "free-spins".into(),
                ModeGeneSupport {
                    awards: true,
                    reel_counts: false,
                    weights: true,
                    strip_arrangement: false,
                    grid_refill_weights: false,
                    grid_coin_weights: false,
                    free_spins_rules: true,
                    hold_spin_rules: false,
                },
            )]),
            blocked_reason: None,
        }
    );

    // 2. Pocket Free Spins v8
    let pocket = resolve_lines(&pocket_v8_json(false, None).to_string()).unwrap();
    assert_eq!(
        GeneSupport::for_snapshot(&pocket),
        GeneSupport {
            awards: true,
            reel_counts: false,
            base_weights: true,
            feature_weights: true,
            strip_arrangement: false,
            rule_awards: false,
            grid_refill_weights: false,
            grid_collect_weights: false,
            free_spins_rules: true,
            wager_cost: false,
            modes: BTreeMap::from([(
                "free-spins".into(),
                ModeGeneSupport {
                    awards: true,
                    reel_counts: false,
                    weights: true,
                    strip_arrangement: false,
                    grid_refill_weights: false,
                    grid_coin_weights: false,
                    free_spins_rules: true,
                    hold_spin_rules: false,
                },
            )]),
            blocked_reason: None,
        }
    );

    // 3. Grid Effects v8 with repeat: "cascade"
    let grid_cascade =
        resolve_lines(&grid_effects_v8_json("cascade", false, None).to_string()).unwrap();
    assert_eq!(
        GeneSupport::for_snapshot(&grid_cascade),
        GeneSupport {
            awards: false,
            reel_counts: true,
            base_weights: false,
            feature_weights: false,
            strip_arrangement: true,
            rule_awards: true,
            grid_refill_weights: true,
            grid_collect_weights: true,
            free_spins_rules: false,
            wager_cost: false,
            modes: BTreeMap::new(),
            blocked_reason: None,
        }
    );

    // 4. Grid Effects v8 with repeat: "none" and NO mystery/refill strictly omits grid_refill_weights
    let grid_none = resolve_lines(&grid_effects_v8_json("none", false, None).to_string()).unwrap();
    let support_none = GeneSupport::for_snapshot(&grid_none);
    assert!(!support_none.grid_refill_weights);
    assert!(support_none.grid_collect_weights);
    assert!(support_none.rule_awards);
    let mut bad_refill = empty_settings(1, small_ga_config());
    bad_refill.grid_refill_weights = Some(WeightGeneSpec {
        baseline: vec![("A".into(), 2), ("B".into(), 2), ("C".into(), 1)],
        bounds: vec![WeightBounds {
            symbol_id: "A".into(),
            min: 1,
            max: 10,
        }],
    });
    assert!(
        GeneSpace::new(&grid_none, &bad_refill).is_none(),
        "repeat: none without mystery/refill must reject grid_refill_weights"
    );

    // 5. Grid Effects v8 with repeat: "none" WITH mystery enables grid_refill_weights
    let grid_none_mystery =
        resolve_lines(&grid_effects_v8_json("none", true, None).to_string()).unwrap();
    assert!(GeneSupport::for_snapshot(&grid_none_mystery).grid_refill_weights);

    // 6. Topology v8
    let topo = resolve_lines(&topology_v8_json(None).to_string()).unwrap();
    assert_eq!(
        GeneSupport::for_snapshot(&topo),
        GeneSupport {
            awards: false,
            reel_counts: true,
            base_weights: false,
            feature_weights: false,
            strip_arrangement: true,
            rule_awards: true,
            grid_refill_weights: false,
            grid_collect_weights: false,
            free_spins_rules: false,
            wager_cost: false,
            modes: BTreeMap::new(),
            blocked_reason: None,
        }
    );

    // 7. Hold & Spin v8 (Reset feature only: no Additive feature)
    let hold_spin = resolve_lines(&hold_spin_v8_json(None).to_string()).unwrap();
    assert_eq!(
        GeneSupport::for_snapshot(&hold_spin),
        GeneSupport {
            awards: true,
            reel_counts: true,
            base_weights: false,
            feature_weights: false,
            strip_arrangement: true,
            rule_awards: false,
            grid_refill_weights: false,
            grid_collect_weights: false,
            free_spins_rules: false,
            wager_cost: false,
            modes: BTreeMap::from([(
                "hold-spin".into(),
                ModeGeneSupport {
                    awards: true,
                    reel_counts: false,
                    weights: true,
                    strip_arrangement: false,
                    grid_refill_weights: false,
                    grid_coin_weights: true,
                    free_spins_rules: false,
                    hold_spin_rules: true,
                },
            )]),
            blocked_reason: None,
        }
    );
}

#[test]
fn v8_all_game_archetypes_optimize_across_all_four_policies() {
    let policies = [
        None,
        Some("capped-continuation"),
        Some("natural-limit"),
        Some("pool-exclusion"),
    ];

    for policy in policies {
        // 1. Orchard Free Spins v8 (awards + counts + feature_weights + free_spins_rules)
        {
            let source = resolve_lines(&orchard_v8_json(policy).to_string()).unwrap();
            let mut settings = empty_settings(11, small_ga_config());
            settings.awards = vec![
                AwardBounds {
                    symbol_id: "bell".into(),
                    count: 3,
                    min: Amount(1_000_000),
                    max: Amount(4_000_000),
                    increment: Amount(500_000),
                },
                AwardBounds {
                    symbol_id: "seven".into(),
                    count: 5,
                    min: Amount(8_000_000),
                    max: Amount(20_000_000),
                    increment: Amount(1_000_000),
                },
            ];
            settings.counts = vec![
                CountBounds {
                    reel: 0,
                    symbol_id: "cherry".into(),
                    min: 1,
                    max: 4,
                },
                CountBounds {
                    reel: 0,
                    symbol_id: "lemon".into(),
                    min: 1,
                    max: 4,
                },
            ];
            settings.feature_weights = Some(WeightGeneSpec {
                baseline: vec![
                    ("bell".into(), 30),
                    ("cherry".into(), 16),
                    ("diamond".into(), 18),
                    ("lemon".into(), 14),
                    ("seven".into(), 18),
                    ("star".into(), 4),
                ],
                bounds: vec![
                    WeightBounds {
                        symbol_id: "bell".into(),
                        min: 10,
                        max: 50,
                    },
                    WeightBounds {
                        symbol_id: "star".into(),
                        min: 1,
                        max: 12,
                    },
                ],
            });
            settings.free_spins_rules = Some(FreeSpinsRuleBounds {
                initial_spins: Some(U32Bounds { min: 4, max: 10 }),
                retrigger_spins: Some(U32Bounds { min: 2, max: 6 }),
                initial_multiplier: Some(U32Bounds { min: 1, max: 4 }),
                multiplier_increment: Some(U32Bounds { min: 0, max: 2 }),
            });
            settings.inherited_from_base.insert(
                "free-spins".into(),
                ModeInheritanceFlags {
                    source: Some(false),
                    awards: Some(true),
                    lines: Some(true),
                    win_rules: Some(true),
                    grid_effects: Some(true),
                },
            );

            let search = GeneticSearch::new(&source, &settings).expect("valid v8 orchard search");
            let state = search.run_all();
            assert_eq!(state.version, CHECKPOINT_VERSION);
            let report = search.report(&state, None, false);
            assert!(report.holdout_verified);
            assert!(!report.ranked.is_empty());
            for cand in &report.ranked {
                let (rebuilt, _) = search.snapshot_for(&cand.genome).unwrap();
                assert_eq!(rebuilt.math_hash(), cand.snapshot_hash);
                let reopened = read_canonical_lines(rebuilt.canonical_math()).unwrap();
                assert_eq!(reopened.math_hash(), cand.snapshot_hash);
            }
            // Verify composed::fast_outcome matches play_resolved_round on the champion.
            let (champ, _) = search.snapshot_for(&report.ranked[0].genome).unwrap();
            for seed in derive_seeds(b"v8-opt-parity", [42; 32], 12) {
                let fast = composed::fast_outcome(&champ, seed, settings.cap).unwrap();
                let full =
                    play_resolved_round(&champ, seed, champ.default_rules(Some(settings.cap)))
                        .unwrap();
                let expected = full.allocation_payout().map(|a| u128::from(a.0));
                if fast.pool_eligible {
                    assert_eq!(Some(fast.credited_award.0), expected);
                } else {
                    assert_eq!(expected, None);
                }
            }
        }

        // 2. Pocket Free Spins v8 (base_weights + feature_weights)
        {
            let source = resolve_lines(&pocket_v8_json(false, policy).to_string()).unwrap();
            let mut settings = empty_settings(12, small_ga_config());
            settings.base_weights = Some(WeightGeneSpec {
                baseline: vec![("A".into(), 2), ("B".into(), 4), ("S".into(), 2)],
                bounds: vec![
                    WeightBounds {
                        symbol_id: "A".into(),
                        min: 1,
                        max: 10,
                    },
                    WeightBounds {
                        symbol_id: "B".into(),
                        min: 1,
                        max: 10,
                    },
                ],
            });
            settings.feature_weights = Some(WeightGeneSpec {
                baseline: vec![("A".into(), 4), ("B".into(), 2), ("S".into(), 2)],
                bounds: vec![WeightBounds {
                    symbol_id: "A".into(),
                    min: 1,
                    max: 10,
                }],
            });
            let search = GeneticSearch::new(&source, &settings).expect("valid v8 pocket search");
            let state = search.run_all();
            let report = search.report(&state, None, false);
            assert!(report.holdout_verified);
            assert!(!report.ranked.is_empty());
        }

        // 3. Cascading Free Spins v8 (cascade + refill + free spins rules)
        {
            let source = resolve_lines(&cascading_free_spins_v8_json(policy).to_string()).unwrap();
            let mut settings = empty_settings(13, small_ga_config());
            settings.grid_refill_weights = Some(WeightGeneSpec {
                baseline: vec![("A".into(), 4), ("B".into(), 4), ("S".into(), 2)],
                bounds: vec![
                    WeightBounds {
                        symbol_id: "A".into(),
                        min: 1,
                        max: 10,
                    },
                    WeightBounds {
                        symbol_id: "B".into(),
                        min: 1,
                        max: 10,
                    },
                ],
            });
            settings.free_spins_rules = Some(FreeSpinsRuleBounds {
                initial_spins: Some(U32Bounds { min: 3, max: 8 }),
                retrigger_spins: None,
                initial_multiplier: Some(U32Bounds { min: 1, max: 3 }),
                multiplier_increment: Some(U32Bounds { min: 0, max: 2 }),
            });
            let search =
                GeneticSearch::new(&source, &settings).expect("valid v8 cascading FS search");
            let state = search.run_all();
            let report = search.report(&state, None, false);
            assert!(report.holdout_verified);
            assert!(!report.ranked.is_empty());
        }

        // 4. Grid Effects v8 (cascade + collect + rule_awards) AND repeat: "none" + collect
        {
            let source =
                resolve_lines(&grid_effects_v8_json("cascade", false, policy).to_string()).unwrap();
            let mut settings = empty_settings(14, small_ga_config());
            settings.rule_awards = vec![RuleAwardBounds {
                rule_id: "ways-a".into(),
                count: 3,
                min: Amount(500_000),
                max: Amount(2_000_000),
                increment: Amount(500_000),
            }];
            settings.grid_refill_weights = Some(WeightGeneSpec {
                baseline: vec![("A".into(), 4), ("B".into(), 4), ("C".into(), 2)],
                bounds: vec![WeightBounds {
                    symbol_id: "C".into(),
                    min: 1,
                    max: 8,
                }],
            });
            settings.grid_collect_weights = vec![GridCollectWeightsSpec {
                action_id: "coin".into(),
                baseline: vec![(Amount(2_000_000), 2), (Amount(5_000_000), 6)],
                bounds: vec![GridCoinWeightBounds {
                    amount: Amount(5_000_000),
                    min: 1,
                    max: 12,
                }],
            }];
            let search =
                GeneticSearch::new(&source, &settings).expect("valid v8 grid effects search");
            let state = search.run_all();
            let report = search.report(&state, None, false);
            assert!(report.holdout_verified);
            assert!(!report.ranked.is_empty());

            // repeat: "none" + collect (grid_refill_weights omitted)
            let source_none =
                resolve_lines(&grid_effects_v8_json("none", false, policy).to_string()).unwrap();
            let mut settings_none = empty_settings(15, small_ga_config());
            settings_none.grid_collect_weights = settings.grid_collect_weights.clone();
            let search_none =
                GeneticSearch::new(&source_none, &settings_none).expect("valid v8 repeat=none");
            let state_none = search_none.run_all();
            assert!(
                !search_none
                    .report(&state_none, None, false)
                    .ranked
                    .is_empty()
            );
        }

        // 5. Topology Ways v8 (rule_awards + strip_arrangements)
        {
            let source = resolve_lines(&topology_v8_json(policy).to_string()).unwrap();
            let mut settings = empty_settings(16, small_ga_config());
            settings.rule_awards = vec![RuleAwardBounds {
                rule_id: "ways-a".into(),
                count: 3,
                min: Amount(500_000),
                max: Amount(2_000_000),
                increment: Amount(500_000),
            }];
            settings.strip_arrangements = vec![StripArrangementBounds {
                reel: 0,
                min_length: 4,
                max_length: 6,
                limits: vec![],
                fill_symbols: vec!["A".into(), "B".into()],
            }];
            let search = GeneticSearch::new(&source, &settings).expect("valid v8 topology search");
            let state = search.run_all();
            let report = search.report(&state, None, false);
            assert!(report.holdout_verified);
            assert!(!report.ranked.is_empty());
        }

        // 6. Hold & Spin v8 (Reset + Lock + carryTriggerHolds + fullGridBonus)
        {
            let source = resolve_lines(&hold_spin_v8_json(policy).to_string()).unwrap();
            let mut settings = empty_settings(17, small_ga_config());
            settings.awards = vec![AwardBounds {
                symbol_id: "A".into(),
                count: 3,
                min: Amount(1_000_000),
                max: Amount(4_000_000),
                increment: Amount(500_000),
            }];
            settings.counts = vec![
                CountBounds {
                    reel: 0,
                    symbol_id: "A".into(),
                    min: 1,
                    max: 3,
                },
                CountBounds {
                    reel: 0,
                    symbol_id: "B".into(),
                    min: 1,
                    max: 3,
                },
            ];
            let search =
                GeneticSearch::new(&source, &settings).expect("valid v8 hold & spin search");
            let state = search.run_all();
            let report = search.report(&state, None, false);
            assert!(report.holdout_verified);
            assert!(!report.ranked.is_empty());
        }
    }
}

#[test]
fn v8_explicit_inherited_from_base_propagates_only_inherited_and_never_clobbers_equal_override() {
    // Construct a v8 Free Spins draft where `free-spins` initially has the exact same
    // strips and awards as `base` (so canonical bytes elide both overrides).
    let doc = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "equal-override-v8",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "winRules": classic_line_win_rules(),
        "modes": [
            {
                "id": "base",
                "symbols": ["A", "B", "S"],
                "strips": [
                    ["A", "B", "S", "A", "B"],
                    ["B", "A", "S", "B", "A"],
                    ["A", "S", "B", "A", "B"],
                    ["B", "A", "B", "S", "A"],
                    ["A", "B", "A", "S", "B"]
                ],
                "lines": [{ "id": "middle", "rows": [1, 1, 1, 1, 1] }],
                "awards": [
                    { "symbolId": "A", "count": 3, "amount": ["2"], "quantize": "exact" },
                    { "symbolId": "B", "count": 3, "amount": ["1"], "quantize": "exact" }
                ]
            },
            {
                "id": "free-spins",
                "parent": "base"
            }
        ],
        "features": [{
            "modeId": "free-spins",
            "priority": 10,
            "trigger": {
                "symbolId": "S",
                "from": ["base"],
                "entryThreshold": 3,
                "timing": "initial"
            },
            "behavior": {
                "kind": "additive",
                "initialSpins": 5,
                "retriggerThreshold": 3,
                "retriggerSpins": 3,
                "multiplier": {
                    "initial": 2,
                    "increment": 0,
                    "stepOn": "spin",
                    "resetPerSpin": false,
                    "multiplyCoins": false
                }
            }
        }]
    });
    let source = resolve_lines(&doc.to_string()).unwrap();

    // Case A: awards is explicitly overridden (even though currently equal to base!),
    // while source is explicitly inherited.
    let mut settings_a = empty_settings(21, small_ga_config());
    settings_a.awards = vec![AwardBounds {
        symbol_id: "A".into(),
        count: 3,
        min: Amount(1_000_000),
        max: Amount(5_000_000),
        increment: Amount(1_000_000),
    }];
    settings_a.counts = vec![
        CountBounds {
            reel: 0,
            symbol_id: "A".into(),
            min: 1,
            max: 3,
        },
        CountBounds {
            reel: 0,
            symbol_id: "B".into(),
            min: 1,
            max: 3,
        },
    ];
    settings_a.inherited_from_base.insert(
        "free-spins".into(),
        ModeInheritanceFlags {
            source: Some(true),
            awards: Some(false),
            lines: Some(true),
            win_rules: Some(true),
            grid_effects: Some(true),
        },
    );
    let space_a = GeneSpace::new(&source, &settings_a).expect("valid space A");
    let mut genome_a = space_a.baseline_genome();
    genome_a.awards[0] = Amount(4_000_000);
    genome_a.reel_counts[0] = vec![3, 1];
    let (mutated_a, _) = space_a.snapshot_for(&genome_a).unwrap();
    let comp_a = mutated_a.composed().unwrap();
    let fs_a = comp_a.mode("free-spins").unwrap();
    assert_eq!(comp_a.base.awards[0].amount, Amount(4_000_000));
    assert_eq!(
        fs_a.awards[0].amount,
        Amount(2_000_000),
        "explicit awards=false override must never be clobbered by base award mutation"
    );
    assert_eq!(
        fs_a.source, comp_a.base.source,
        "explicit source=true must propagate base strip mutations into feature mode"
    );

    // Case B: awards is inherited, source is explicitly overridden (even though equal to base!).
    let mut settings_b = settings_a.clone();
    settings_b.inherited_from_base.insert(
        "free-spins".into(),
        ModeInheritanceFlags {
            source: Some(false),
            awards: Some(true),
            lines: Some(true),
            win_rules: Some(true),
            grid_effects: Some(true),
        },
    );
    let space_b = GeneSpace::new(&source, &settings_b).expect("valid space B");
    let (mutated_b, _) = space_b.snapshot_for(&genome_a).unwrap();
    let comp_b = mutated_b.composed().unwrap();
    let fs_b = comp_b.mode("free-spins").unwrap();
    assert_eq!(
        fs_b.awards[0].amount,
        Amount(4_000_000),
        "explicit awards=true must propagate base award mutations"
    );
    assert_eq!(
        fs_b.source,
        source.composed().unwrap().base.source,
        "explicit source=false override must never be clobbered by base strip mutation"
    );
    assert_ne!(fs_b.source, comp_b.base.source);

    // Case C: contradictory inheritedFromBase (claiming source: true when feature already differs).
    let divergent = resolve_lines(&pocket_v8_json(false, None).to_string()).unwrap();
    let mut bad_inh = empty_settings(22, small_ga_config());
    bad_inh.inherited_from_base.insert(
        "free-spins".into(),
        ModeInheritanceFlags {
            source: Some(true),
            awards: Some(true),
            lines: Some(true),
            win_rules: Some(true),
            grid_effects: Some(true),
        },
    );
    assert!(GeneSpace::new(&divergent, &bad_inh).is_none());

    // Case D: unknown modeId in inheritedFromBase is rejected.
    let mut unknown_mode = empty_settings(23, small_ga_config());
    unknown_mode
        .inherited_from_base
        .insert("nonexistent".into(), ModeInheritanceFlags::all_inherited());
    assert!(GeneSpace::new(&source, &unknown_mode).is_none());
}

#[test]
fn v8_canonical_elision_and_math_hash_parity_when_evolved_override_matches_base() {
    // Base has [["A", 2], ["B", 4], ["S", 2]] -> normalized [("A", 1), ("B", 2), ("S", 1)].
    // Feature starts overridden as [["A", 4], ["B", 2], ["S", 2]] -> normalized [("A", 2), ("B", 1), ("S", 1)].
    let source = resolve_lines(&pocket_v8_json(false, None).to_string()).unwrap();
    let mut settings = empty_settings(31, small_ga_config());
    settings.awards = vec![AwardBounds {
        symbol_id: "A".into(),
        count: 3,
        min: Amount(1_000_000),
        max: Amount(5_000_000),
        increment: Amount(1_000_000),
    }];
    settings.feature_weights = Some(WeightGeneSpec {
        baseline: vec![("A".into(), 4), ("B".into(), 2), ("S".into(), 2)],
        bounds: vec![
            WeightBounds {
                symbol_id: "A".into(),
                min: 1,
                max: 8,
            },
            WeightBounds {
                symbol_id: "B".into(),
                min: 1,
                max: 8,
            },
        ],
    });
    settings.inherited_from_base.insert(
        "free-spins".into(),
        ModeInheritanceFlags {
            source: Some(false),
            awards: Some(true),
            lines: Some(true),
            win_rules: Some(true),
            grid_effects: Some(true),
        },
    );

    let space = GeneSpace::new(&source, &settings).expect("valid pocket v8 space");
    let mut genome = space.baseline_genome();
    // Evolve feature_weights to [("A", 2), ("B", 4), ("S", 2)] which normalizes to
    // [("A", 1), ("B", 2), ("S", 1)] — identical to base!
    genome.awards[0] = Amount(3_000_000);
    genome.feature_weights = vec![2, 4];
    let (evolved, edits) = space
        .snapshot_for(&genome)
        .expect("evolved equal-to-base override must canonically elide cleanly");
    assert_eq!(edits.awards.len(), 1);
    assert_eq!(edits.feature_weights.len(), 2);

    // Verify canonical bytes elide `source` from feature_overrides and reopen cleanly.
    let canonical_json: Value = serde_json::from_slice(evolved.canonical_math()).unwrap();
    let feature_overrides = canonical_json[6].as_array().unwrap();
    assert_eq!(feature_overrides.len(), 1);
    assert_eq!(feature_overrides[0][0], "free-spins");
    assert_eq!(
        feature_overrides[0][1],
        json!({}),
        "equal-to-base evolved source must be elided from canonical sparse override"
    );
    let reopened = read_canonical_lines(evolved.canonical_math()).unwrap();
    assert_eq!(reopened.math_hash(), evolved.math_hash());

    // Build the exact same mutated authoring JSON directly and verify byte-identical mathHash!
    let mut expected_doc = pocket_v8_json(true, None);
    expected_doc["modes"][0]["awards"][0]["amount"] = json!(["3"]);
    let expected = resolve_lines(&expected_doc.to_string()).unwrap();
    assert_eq!(evolved.canonical_math(), expected.canonical_math());
    assert_eq!(evolved.math_hash(), expected.math_hash());
    assert_eq!(
        evolved.math_hash(),
        "7142734bba3799eb73ecd842661b6640f0148f05eee64872ace3610d8fe811ca",
        "pinned v8 evolved elided-override mathHash must match Studio resolveLines byte-for-byte"
    );
}

#[test]
fn v8_step_limit_unclassified_attempt_rejected_as_incomplete_natural_evidence() {
    // 100% trigger in base and 100% retrigger in free-spins guarantees StepLimit at MAX_STEPS_V8.
    let doc = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "infinite-retrigger-v8",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "winRules": classic_line_win_rules(),
        "modes": [
            {
                "id": "base",
                "symbols": ["A", "S"],
                "strips": [["S"], ["S"], ["S"], ["S"], ["S"]],
                "lines": [{ "id": "middle", "rows": [1, 1, 1, 1, 1] }],
                "awards": [
                    { "symbolId": "A", "count": 3, "amount": ["1"], "quantize": "exact" },
                    { "symbolId": "S", "count": 3, "amount": ["1"], "quantize": "exact" }
                ]
            },
            {
                "id": "free-spins",
                "parent": "base"
            }
        ],
        "features": [{
            "modeId": "free-spins",
            "priority": 10,
            "trigger": {
                "symbolId": "S",
                "from": ["base"],
                "entryThreshold": 3,
                "timing": "initial"
            },
            "behavior": {
                "kind": "additive",
                "initialSpins": 10,
                "retriggerThreshold": 1,
                "retriggerSpins": 10,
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
    let source = resolve_lines(&doc.to_string()).unwrap();
    assert_eq!(source.default_step_limit(), MAX_STEPS_V8);

    // Direct fast_outcome hits StepLimit under CappedContinuation/HardStop with high cap.
    let seed = derive_seeds(b"v8-step-limit", [9; 32], 1)[0];
    let err = composed::fast_outcome(&source, seed, Amount(u64::MAX)).unwrap_err();
    assert_eq!(err, RoundError::StepLimit);

    let (metrics, _, _) =
        measure_seeds_fast(&source, &[seed], Amount(u64::MAX)).expect("measures unclassified");
    assert_eq!(metrics.unclassified, 1);
    assert_eq!(metrics.eligible_rounds, Some(0));

    let mut settings = empty_settings(41, small_ga_config());
    settings.cap = Amount(u64::MAX);
    settings.awards = vec![AwardBounds {
        symbol_id: "S".into(),
        count: 3,
        min: Amount(500_000),
        max: Amount(2_000_000),
        increment: Amount(500_000),
    }];
    let search = GeneticSearch::new(&source, &settings).unwrap();
    let state = search.run_all();
    let report = search.report(&state, None, false);
    assert!(
        report.ranked.is_empty(),
        "StepLimit candidates must never be admitted into ranked"
    );
    assert!(
        report
            .rejections
            .get(&Rejection::IncompleteNaturalEvidence)
            .copied()
            .unwrap_or(0)
            > 0
    );
    assert!(
        report.generations.iter().all(|g| g.best_metrics.is_none()),
        "StepLimit candidates must never appear as generation bestMetrics"
    );
}

#[test]
fn v8_until_target_confirmation_funnel_and_checkpoint_round_trip() {
    let source = resolve_lines(&pocket_v8_json(false, None).to_string()).unwrap();
    let mut settings = empty_settings(
        51,
        GeneticConfig {
            preset: GeneticPreset::UntilTarget,
            generations: 8,
            population_size: 8,
            training_rounds: 64,
            holdout_rounds: 256,
            holdout_top_k: 4,
            elitism_count: None,
            tournament_size: None,
            crossover_rate_ppm: None,
            mutation_rate_ppm: None,
            target_stop: Some(TargetStopConfig {
                rtp_tolerance_ppm: Some(50_000),
                hit_tolerance_ppm: None,
                confirm_rounds: Some(32_000),
            }),
        },
    );
    settings.awards = vec![
        AwardBounds {
            symbol_id: "A".into(),
            count: 3,
            min: Amount(1_000_000),
            max: Amount(5_000_000),
            increment: Amount(500_000),
        },
        AwardBounds {
            symbol_id: "B".into(),
            count: 3,
            min: Amount(500_000),
            max: Amount(3_000_000),
            increment: Amount(500_000),
        },
    ];
    settings.base_weights = Some(WeightGeneSpec {
        baseline: vec![("A".into(), 2), ("B".into(), 4), ("S".into(), 2)],
        bounds: vec![WeightBounds {
            symbol_id: "A".into(),
            min: 1,
            max: 10,
        }],
    });

    let search = GeneticSearch::new(&source, &settings).unwrap();
    let state_a = search.run_all();
    assert_eq!(state_a.version, CHECKPOINT_VERSION);

    // Checkpoint JSON round-trip across every step must be byte-identical to uninterrupted run.
    let mut state_b = search.initial_checkpoint();
    assert_eq!(state_b.version, CHECKPOINT_VERSION);
    while search.step(&mut state_b) {
        let bytes = serde_json::to_vec(&state_b).unwrap();
        assert!(bytes.len() < 7 * 1024 * 1024);
        let parsed: GeneticCheckpoint = serde_json::from_slice(&bytes).unwrap();
        assert!(parsed.is_compatible(parsed.completed_steps, source.math_hash()));
        state_b = parsed;
    }
    assert_eq!(state_a, state_b);

    let report = search.report(&state_b, None, false);
    assert!(matches!(
        report.stop_reason,
        StopReason::TargetReached | StopReason::SafetyLimit
    ));
    assert!(report.holdout_verified);
    assert!(!report.ranked.is_empty());

    // Early graceful finalize also succeeds cleanly on v8.
    let mut state_early = search.initial_checkpoint();
    assert!(search.step(&mut state_early));
    assert!(search.finalize_early(&mut state_early, StopReason::UserStopped));
    let early_report = search.report(&state_early, None, false);
    assert!(matches!(
        early_report.stop_reason,
        StopReason::UserStopped | StopReason::TargetReached
    ));
    assert!(early_report.holdout_verified);
}

#[test]
fn v8_non_5x3_dimensions_optimize_with_counts_arrangements_and_rule_awards() {
    let doc = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "six-by-four-v8",
        "modeId": "base",
        "dimensions": { "reels": 6, "rows": 4 },
        "winRules": ways_win_rules(
            "A",
            json!([
                { "count": 3, "amount": "500000" },
                { "count": 6, "amount": "4000000" }
            ]),
        ),
        "modes": [{
            "id": "base",
            "symbols": ["A", "B", "C"],
            "strips": [
                ["A", "B", "C", "A", "B", "C"],
                ["B", "A", "C", "B", "A", "C"],
                ["C", "A", "B", "C", "A", "B"],
                ["A", "C", "B", "A", "C", "B"],
                ["B", "C", "A", "B", "C", "A"],
                ["C", "B", "A", "C", "B", "A"]
            ],
            "lines": [],
            "awards": []
        }]
    });
    let source = resolve_lines(&doc.to_string()).unwrap();
    let mut settings = empty_settings(61, small_ga_config());
    settings.counts = vec![
        CountBounds {
            reel: 5,
            symbol_id: "A".into(),
            min: 1,
            max: 3,
        },
        CountBounds {
            reel: 5,
            symbol_id: "B".into(),
            min: 1,
            max: 3,
        },
    ];
    settings.strip_arrangements = vec![StripArrangementBounds {
        reel: 0,
        min_length: 6,
        max_length: 8,
        limits: vec![ArrangementLimit {
            symbol_id: "A".into(),
            min_separation: 0,
            max_stack: 2,
            max_visible: 4,
        }],
        fill_symbols: vec!["A".into(), "B".into(), "C".into()],
    }];
    settings.rule_awards = vec![RuleAwardBounds {
        rule_id: "ways-a".into(),
        count: 3,
        min: Amount(250_000),
        max: Amount(1_500_000),
        increment: Amount(250_000),
    }];
    let search = GeneticSearch::new(&source, &settings).expect("6x4 v8 search");
    let state = search.run_all();
    let report = search.report(&state, None, false);
    assert!(report.holdout_verified);
    assert!(!report.ranked.is_empty());
    for cand in &report.ranked {
        let (rebuilt, _) = search.snapshot_for(&cand.genome).unwrap();
        assert_eq!(rebuilt.math_hash(), cand.snapshot_hash);
        assert_eq!(rebuilt.composed().unwrap().dimensions.reels, 6);
        assert_eq!(rebuilt.composed().unwrap().dimensions.rows, 4);
    }
}

#[test]
fn v8_award_order_and_stale_checkpoint_compatibility_checks() {
    let source = resolve_lines(&orchard_v8_json(None).to_string()).unwrap();
    let mut settings = empty_settings(71, small_ga_config());
    settings.awards = vec![
        AwardBounds {
            symbol_id: "cherry".into(),
            count: 3,
            min: Amount(500_000),
            max: Amount(3_000_000),
            increment: Amount(500_000),
        },
        AwardBounds {
            symbol_id: "bell".into(),
            count: 3,
            min: Amount(1_000_000),
            max: Amount(5_000_000),
            increment: Amount(500_000),
        },
    ];
    settings.award_order = vec![[
        AwardKey {
            symbol_id: "cherry".into(),
            count: 3,
        },
        AwardKey {
            symbol_id: "bell".into(),
            count: 3,
        },
    ]];
    let search = GeneticSearch::new(&source, &settings).unwrap();
    let mut state = search.initial_checkpoint();
    assert_eq!(state.version, 4);
    assert!(state.is_compatible(0, source.math_hash()));
    for stale_version in [1_u8, 2_u8, 3_u8] {
        state.version = stale_version;
        assert!(
            !state.is_compatible(0, source.math_hash()),
            "stale v{stale_version} checkpoints must be rejected under CHECKPOINT_VERSION = 4"
        );
    }
}

#[test]
fn v8_per_mode_feature_genes_co_evolve_and_enforce_inheritance() {
    // Dual-feature v8 draft:
    // - `free-spins` overrides cyclic strips, paytable awards, and cascading gridEffects (+ collect).
    // - `hold-spin` overrides independent weights and Reset lock coin gridEffects + fullGridBonus.
    let doc = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "dual-feature-per-mode-v8",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "winRules": classic_line_win_rules(),
        "modes": [
            {
                "id": "base",
                "symbols": ["A", "B", "C", "S"],
                "strips": [
                    ["A", "B", "S", "C", "A", "B"],
                    ["B", "A", "S", "C", "B", "A"],
                    ["A", "S", "B", "C", "A", "B"],
                    ["B", "A", "C", "S", "A", "B"],
                    ["A", "B", "C", "S", "B", "A"]
                ],
                "lines": [{ "id": "middle", "rows": [1, 1, 1, 1, 1] }],
                "awards": [
                    { "symbolId": "A", "count": 3, "amount": ["2"], "quantize": "exact" },
                    { "symbolId": "B", "count": 3, "amount": ["1"], "quantize": "exact" }
                ]
            },
            {
                "id": "free-spins",
                "parent": "base",
                "strips": [
                    ["A", "A", "B", "S", "C", "A"],
                    ["A", "B", "A", "S", "C", "B"],
                    ["A", "S", "A", "B", "C", "A"],
                    ["B", "A", "A", "S", "C", "B"],
                    ["A", "B", "A", "S", "C", "A"]
                ],
                "awards": [
                    { "symbolId": "A", "count": 3, "amount": ["3"], "quantize": "exact" },
                    { "symbolId": "B", "count": 3, "amount": ["1.5"], "quantize": "exact" }
                ],
                "gridEffects": {
                    "repeat": "cascade",
                    "limit": 2,
                    "refill": [["A", 4], ["B", 4], ["C", 2], ["S", 1]],
                    "actions": [{
                        "id": "fs-coin",
                        "kind": "collect",
                        "select": { "kind": "symbol", "id": "C" },
                        "values": [["1000000", 3], ["4000000", 1]]
                    }]
                }
            },
            {
                "id": "hold-spin",
                "parent": "base",
                "independentWeights": [["A", 4], ["B", 4], ["C", 2], ["S", 1]],
                "gridEffects": {
                    "repeat": "none",
                    "limit": 0,
                    "actions": [{
                        "id": "lock-coins",
                        "kind": "lock",
                        "select": { "kind": "symbol", "id": "C" },
                        "values": [["1000000", 4], ["5000000", 1]],
                        "scope": "feature"
                    }]
                }
            }
        ],
        "features": [
            {
                "modeId": "free-spins",
                "priority": 100,
                "trigger": {
                    "symbolId": "S",
                    "from": ["base"],
                    "entryThreshold": 3,
                    "timing": "initial"
                },
                "behavior": {
                    "kind": "additive",
                    "initialSpins": 4,
                    "retriggerThreshold": 4,
                    "retriggerSpins": 2,
                    "multiplier": {
                        "initial": 1,
                        "increment": 1,
                        "stepOn": "cascade",
                        "resetPerSpin": true,
                        "multiplyCoins": false
                    }
                }
            },
            {
                "modeId": "hold-spin",
                "priority": 50,
                "trigger": {
                    "symbolId": "C",
                    "from": ["base"],
                    "entryThreshold": 3,
                    "timing": "initial"
                },
                "behavior": {
                    "kind": "reset",
                    "initialSpins": 3,
                    "carryTriggerHolds": true,
                    "fullGridBonus": "20000000",
                    "multiplier": {
                        "initial": 1,
                        "increment": 1,
                        "stepOn": "spin",
                        "resetPerSpin": false,
                        "multiplyCoins": false
                    }
                }
            }
        ]
    });

    let source = resolve_lines(&doc.to_string()).unwrap();
    let support = GeneSupport::for_snapshot(&source);
    let fs_sup = support.modes.get("free-spins").unwrap();
    assert!(fs_sup.awards && fs_sup.reel_counts && fs_sup.strip_arrangement);
    assert!(fs_sup.grid_refill_weights && fs_sup.grid_coin_weights && fs_sup.free_spins_rules);
    assert!(!fs_sup.weights && !fs_sup.hold_spin_rules);

    let hs_sup = support.modes.get("hold-spin").unwrap();
    assert!(hs_sup.weights && hs_sup.grid_coin_weights && hs_sup.hold_spin_rules);
    assert!(!hs_sup.grid_refill_weights && !hs_sup.reel_counts && !hs_sup.free_spins_rules);

    let mut settings = empty_settings(81, small_ga_config());
    settings.inherited_from_base.insert(
        "free-spins".into(),
        ModeInheritanceFlags {
            source: Some(false),
            awards: Some(false),
            lines: Some(true),
            win_rules: Some(true),
            grid_effects: Some(false),
        },
    );
    settings.inherited_from_base.insert(
        "hold-spin".into(),
        ModeInheritanceFlags {
            source: Some(false),
            awards: Some(true),
            lines: Some(true),
            win_rules: Some(true),
            grid_effects: Some(false),
        },
    );
    settings.awards = vec![AwardBounds {
        symbol_id: "A".into(),
        count: 3,
        min: Amount(1_000_000),
        max: Amount(4_000_000),
        increment: Amount(500_000),
    }];
    settings.mode_genes.insert(
        "free-spins".into(),
        ModeGeneSettings {
            awards: vec![AwardBounds {
                symbol_id: "A".into(),
                count: 3,
                min: Amount(2_000_000),
                max: Amount(6_000_000),
                increment: Amount(500_000),
            }],
            counts: vec![
                CountBounds {
                    reel: 0,
                    symbol_id: "A".into(),
                    min: 1,
                    max: 4,
                },
                CountBounds {
                    reel: 0,
                    symbol_id: "B".into(),
                    min: 1,
                    max: 4,
                },
            ],
            strip_arrangements: vec![StripArrangementBounds {
                reel: 1,
                min_length: 5,
                max_length: 7,
                limits: vec![],
                fill_symbols: vec!["A".into(), "B".into()],
            }],
            grid_refill_weights: Some(WeightGeneSpec {
                baseline: vec![
                    ("A".into(), 4),
                    ("B".into(), 4),
                    ("C".into(), 2),
                    ("S".into(), 1),
                ],
                bounds: vec![WeightBounds {
                    symbol_id: "A".into(),
                    min: 1,
                    max: 10,
                }],
            }),
            grid_coin_weights: vec![GridCollectWeightsSpec {
                action_id: "fs-coin".into(),
                baseline: vec![(Amount(1_000_000), 3), (Amount(4_000_000), 1)],
                bounds: vec![GridCoinWeightBounds {
                    amount: Amount(4_000_000),
                    min: 1,
                    max: 6,
                }],
            }],
            free_spins_rules: Some(FreeSpinsRuleBounds {
                initial_spins: Some(U32Bounds { min: 2, max: 7 }),
                retrigger_spins: None,
                initial_multiplier: Some(U32Bounds { min: 1, max: 3 }),
                multiplier_increment: Some(U32Bounds { min: 0, max: 2 }),
            }),
            ..ModeGeneSettings::default()
        },
    );
    settings.mode_genes.insert(
        "hold-spin".into(),
        ModeGeneSettings {
            weights: Some(WeightGeneSpec {
                baseline: vec![
                    ("A".into(), 4),
                    ("B".into(), 4),
                    ("C".into(), 2),
                    ("S".into(), 1),
                ],
                bounds: vec![WeightBounds {
                    symbol_id: "C".into(),
                    min: 1,
                    max: 6,
                }],
            }),
            grid_coin_weights: vec![GridCollectWeightsSpec {
                action_id: "lock-coins".into(),
                baseline: vec![(Amount(1_000_000), 4), (Amount(5_000_000), 1)],
                bounds: vec![GridCoinWeightBounds {
                    amount: Amount(5_000_000),
                    min: 1,
                    max: 6,
                }],
            }],
            hold_spin_rules: Some(HoldSpinRuleBounds {
                initial_spins: Some(U32Bounds { min: 2, max: 5 }),
                full_grid_bonus: Some(AmountBounds {
                    min: Amount(10_000_000),
                    max: Amount(40_000_000),
                    increment: Amount(5_000_000),
                }),
                initial_multiplier: Some(U32Bounds { min: 1, max: 3 }),
                multiplier_increment: Some(U32Bounds { min: 0, max: 2 }),
            }),
            ..ModeGeneSettings::default()
        },
    );

    // Rejects per-mode awards on an inherited section (`hold-spin` inherits awards).
    let mut bad_inherited = settings.clone();
    bad_inherited
        .mode_genes
        .get_mut("hold-spin")
        .unwrap()
        .awards = vec![AwardBounds {
        symbol_id: "A".into(),
        count: 3,
        min: Amount(1_000_000),
        max: Amount(4_000_000),
        increment: Amount(500_000),
    }];
    assert!(
        GeneSpace::new(&source, &bad_inherited).is_none(),
        "per-mode awards on an inherited section must be rejected"
    );

    // Rejects duplicate free_spins_rules specification across top-level and mode_genes.
    let mut bad_dup_fs = settings.clone();
    bad_dup_fs.free_spins_rules = Some(FreeSpinsRuleBounds {
        initial_spins: Some(U32Bounds { min: 2, max: 7 }),
        ..FreeSpinsRuleBounds::default()
    });
    assert!(
        GeneSpace::new(&source, &bad_dup_fs).is_none(),
        "duplicate top-level and per-mode free_spins_rules must be rejected"
    );

    let search = GeneticSearch::new(&source, &settings).expect("valid dual-feature per-mode GA");
    let state = search.run_all();
    let report = search.report(&state, None, false);
    assert!(report.holdout_verified);
    assert!(!report.ranked.is_empty());

    // Every ranked candidate must reconstruct byte-identically and match full play_resolved_round.
    for cand in &report.ranked {
        let (rebuilt, _) = search.snapshot_for(&cand.genome).unwrap();
        assert_eq!(rebuilt.math_hash(), cand.snapshot_hash);
        let reopened = read_canonical_lines(rebuilt.canonical_math()).unwrap();
        assert_eq!(reopened.math_hash(), cand.snapshot_hash);
        // Verify base award mutation propagated to inherited `hold-spin` awards,
        // without clobbering overridden `free-spins` awards.
        let comp = rebuilt.composed().unwrap();
        assert_eq!(comp.mode("hold-spin").unwrap().awards, comp.base.awards);
    }

    // Verify canonical elision when evolved `free-spins` awards match base awards:
    let mut elide_genome = search.space().baseline_genome();
    elide_genome.awards[0] = Amount(3_000_000);
    // Base A=3 -> 3x, B=3 -> 1x; set free-spins A=3 -> 3x (still differs on B=3: 1.5x).
    // Now also test explicit exact elision on hold-spin lock + rules mutation:
    let hs_mut = elide_genome.modes.get_mut("hold-spin").unwrap();
    hs_mut.hold_spin_rules = Some(emotiona_contract::optimization::HoldSpinRuleGenome {
        initial_spins: Some(4),
        full_grid_bonus: Some(Amount(30_000_000)),
        initial_multiplier: Some(2),
        multiplier_increment: Some(1),
    });
    hs_mut.grid_coin_weights[0] = vec![3];
    let (hs_rebuilt, hs_edits) = search.snapshot_for(&elide_genome).unwrap();
    let hs_mode_edits = hs_edits.modes.get("hold-spin").unwrap();
    assert_eq!(hs_mode_edits.grid_coin_weights.len(), 1);
    assert_eq!(
        hs_mode_edits.hold_spin_rules.unwrap().full_grid_bonus,
        Some(Amount(30_000_000))
    );
    let mut expected_doc = doc.clone();
    expected_doc["modes"][0]["awards"][0]["amount"] = json!(["3"]);
    expected_doc["modes"][2]["gridEffects"]["actions"][0]["values"] =
        json!([["1000000", 4], ["5000000", 3]]);
    expected_doc["features"][1]["behavior"]["initialSpins"] = json!(4);
    expected_doc["features"][1]["behavior"]["fullGridBonus"] = json!("30000000");
    expected_doc["features"][1]["behavior"]["multiplier"]["initial"] = json!(2);
    let expected = resolve_lines(&expected_doc.to_string()).unwrap();
    assert_eq!(hs_rebuilt.canonical_math(), expected.canonical_math());
    assert_eq!(hs_rebuilt.math_hash(), expected.math_hash());
}

#[test]
fn v8_non_line_awards_support_and_conflicting_source_inheritance_flags() {
    // Slice 5 #3a: Ways-only v8 game with stray classic awards reports awards == false (aligned with Studio hasLineRule).
    let mut ways_doc = topology_v8_json(None);
    ways_doc["modes"][0]["awards"] =
        json!([{ "symbolId": "A", "count": 3, "amount": ["2"], "quantize": "exact" }]);
    let ways = resolve_lines(&ways_doc.to_string()).unwrap();
    let sup = GeneSupport::for_snapshot(&ways);
    assert!(
        !sup.awards,
        "non-line v8 games must report awards: false matching Studio hasLineRule"
    );
    let mut bad_awards = empty_settings(82, small_ga_config());
    bad_awards.awards = vec![AwardBounds {
        symbol_id: "A".into(),
        count: 3,
        min: Amount(1_000_000),
        max: Amount(4_000_000),
        increment: Amount(500_000),
    }];
    assert!(GeneSpace::new(&ways, &bad_awards).is_none());

    // Slice 5 #3b: Conflicting inheritedFromBase.source vs mirrorFeatureSource rejected consistently on v8 & v5.
    let pocket_v8 = resolve_lines(&pocket_v8_json(true, None).to_string()).unwrap();
    let mut conflict_v8 = empty_settings(83, small_ga_config());
    conflict_v8.awards = vec![AwardBounds {
        symbol_id: "A".into(),
        count: 3,
        min: Amount(1_000_000),
        max: Amount(4_000_000),
        increment: Amount(500_000),
    }];
    conflict_v8.mirror_feature_source = Some(false);
    conflict_v8.inherited_from_base.insert(
        "free-spins".into(),
        ModeInheritanceFlags {
            source: Some(true),
            awards: Some(true),
            lines: Some(true),
            win_rules: Some(true),
            grid_effects: Some(true),
        },
    );
    assert!(
        GeneSpace::new(&pocket_v8, &conflict_v8).is_none(),
        "v8 must reject conflicting inheritedFromBase.source=true vs mirrorFeatureSource=false"
    );

    let pocket_v5 = resolve_lines(
        &json!({
            "version": 1,
            "evaluatorVersion": 5,
            "streamVersion": 1,
            "id": "pocket-v5",
            "modeId": "base",
            "winRules": classic_line_win_rules(),
            "freeSpins": {
                "modeId": "free-spins",
                "symbolId": "S",
                "entryThreshold": 4,
                "initialSpins": 5,
                "retriggerThreshold": 5,
                "retriggerSpins": 3,
                "initialMultiplier": 2,
                "multiplierIncrement": 0
            },
            "modes": [
                {
                    "id": "base",
                    "symbols": ["A", "B", "S"],
                    "independentWeights": [["A", 2], ["B", 4], ["S", 2]],
                    "lines": [{ "id": "middle", "rows": [1, 1, 1, 1, 1] }],
                    "awards": [
                        { "symbolId": "A", "count": 3, "amount": ["2"], "quantize": "exact" },
                        { "symbolId": "A", "count": 4, "amount": ["4"], "quantize": "exact" },
                        { "symbolId": "A", "count": 5, "amount": ["8"], "quantize": "exact" },
                        { "symbolId": "B", "count": 3, "amount": ["1"], "quantize": "exact" },
                        { "symbolId": "B", "count": 5, "amount": ["3"], "quantize": "exact" }
                    ]
                },
                {
                    "id": "free-spins",
                    "parent": "base",
                    "independentWeights": [["A", 2], ["B", 4], ["S", 2]]
                }
            ]
        })
        .to_string(),
    )
    .unwrap();
    assert!(
        GeneSpace::new(&pocket_v5, &conflict_v8).is_none(),
        "v5 must reject conflicting inheritedFromBase.source=true vs mirrorFeatureSource=false"
    );
}

#[test]
fn v5_vs_v8_optimizer_equivalence_on_pocket_and_orchard() {
    // Slice 5 #1: Run identical Pocket Free Spins settings & seeds on v5 vs v8.
    let v5_doc = json!({
        "version": 1,
        "evaluatorVersion": 5,
        "streamVersion": 1,
        "id": "pocket-v5-eq",
        "modeId": "base",
        "winRules": classic_line_win_rules(),
        "freeSpins": {
            "modeId": "free-spins",
            "symbolId": "S",
            "entryThreshold": 4,
            "initialSpins": 5,
            "retriggerThreshold": 5,
            "retriggerSpins": 3,
            "initialMultiplier": 2,
            "multiplierIncrement": 0
        },
        "modes": [
            {
                "id": "base",
                "symbols": ["A", "B", "S"],
                "independentWeights": [["A", 2], ["B", 4], ["S", 2]],
                "lines": [{ "id": "middle", "rows": [1, 1, 1, 1, 1] }],
                "awards": [
                    { "symbolId": "A", "count": 3, "amount": ["2"], "quantize": "exact" },
                    { "symbolId": "A", "count": 4, "amount": ["4"], "quantize": "exact" },
                    { "symbolId": "A", "count": 5, "amount": ["8"], "quantize": "exact" },
                    { "symbolId": "B", "count": 3, "amount": ["1"], "quantize": "exact" },
                    { "symbolId": "B", "count": 5, "amount": ["3"], "quantize": "exact" }
                ]
            },
            {
                "id": "free-spins",
                "parent": "base",
                "independentWeights": [["A", 4], ["B", 2], ["S", 2]]
            }
        ]
    });
    let snap_v5 = resolve_lines(&v5_doc.to_string()).unwrap();
    let snap_v8 = resolve_lines(&pocket_v8_json(false, None).to_string()).unwrap();

    // Identical natural holdout distribution on identical seeds!
    let check_seeds = derive_seeds(b"v5-v8-eq-check", [77; 32], 2_000);
    let (m_v5, _, _) = measure_seeds_fast(&snap_v5, &check_seeds, Amount(50_000_000)).unwrap();
    let (m_v8, _, _) = measure_seeds_fast(&snap_v8, &check_seeds, Amount(50_000_000)).unwrap();
    assert_eq!(
        m_v5.total_units, m_v8.total_units,
        "v5 and v8 Pocket Free Spins must yield identical natural totals on full 5x3 grid"
    );
    assert_eq!(m_v5.hits, m_v8.hits);

    let cfg = GeneticConfig {
        preset: GeneticPreset::Custom,
        generations: 3,
        population_size: 8,
        training_rounds: 64,
        holdout_rounds: 512,
        holdout_top_k: 4,
        elitism_count: None,
        tournament_size: None,
        crossover_rate_ppm: None,
        mutation_rate_ppm: None,
        target_stop: None,
    };
    let mut settings = empty_settings(84, cfg);
    settings.awards = vec![
        AwardBounds {
            symbol_id: "A".into(),
            count: 3,
            min: Amount(1_000_000),
            max: Amount(5_000_000),
            increment: Amount(500_000),
        },
        AwardBounds {
            symbol_id: "B".into(),
            count: 3,
            min: Amount(500_000),
            max: Amount(3_000_000),
            increment: Amount(500_000),
        },
    ];
    settings.feature_weights = Some(WeightGeneSpec {
        baseline: vec![("A".into(), 4), ("B".into(), 2), ("S".into(), 2)],
        bounds: vec![WeightBounds {
            symbol_id: "A".into(),
            min: 1,
            max: 10,
        }],
    });

    let search_v5 = GeneticSearch::new(&snap_v5, &settings).unwrap();
    let search_v8 = GeneticSearch::new(&snap_v8, &settings).unwrap();
    let rep_v5 = search_v5.report(&search_v5.run_all(), None, false);
    let rep_v8 = search_v8.report(&search_v8.run_all(), None, false);
    assert!(rep_v5.holdout_verified && rep_v8.holdout_verified);
    assert!(!rep_v5.ranked.is_empty() && !rep_v8.ranked.is_empty());

    // Baseline holdout metrics must match identically between v5 and v8.
    assert_eq!(rep_v5.baseline_metrics, rep_v8.baseline_metrics);

    // Ranked champions must reconstruct cleanly and achieve comparable holdout loss
    // improving over the shared baseline.
    let (champ_v5, _) = search_v5.snapshot_for(&rep_v5.ranked[0].genome).unwrap();
    let (champ_v8, _) = search_v8.snapshot_for(&rep_v8.ranked[0].genome).unwrap();
    assert_eq!(champ_v5.math_hash(), rep_v5.ranked[0].snapshot_hash);
    assert_eq!(champ_v8.math_hash(), rep_v8.ranked[0].snapshot_hash);
    let baseline_m = rep_v5.baseline_metrics.as_ref().unwrap();
    let base_loss = emotiona_contract::optimization::ExactLoss::compute(
        baseline_m,
        0,
        rep_v5.eligible_edits,
        settings.target_rtp,
        settings.target_hit_ppm,
        settings.priority,
    )
    .to_ppm();
    let loss_v5 = rep_v5.ranked[0].effective_loss().to_ppm();
    let loss_v8 = rep_v8.ranked[0].effective_loss().to_ppm();
    assert!(
        loss_v5 <= base_loss && loss_v8 <= base_loss,
        "both v5 ({loss_v5}) and v8 ({loss_v8}) must improve on baseline ({base_loss})"
    );
    assert!(
        loss_v5.abs_diff(loss_v8) <= (base_loss / 4).max(1_000_000),
        "v5 ({loss_v5}) and v8 ({loss_v8}) ranked holdout fits must stay comparable (baseline {base_loss})"
    );
}

#[test]
fn v8_conditional_expectation_estimator_tracks_natural_reduces_variance_and_falls_back_on_tight_cap()
 {
    // Rare-feature Hold & Spin + Free Spins game (~0.75% trigger rate with rich feature payout).
    // P(S >= 4 out of 15 with p_S = 1/16) = sum_{k=4..15} C(15,k)(1/16)^k(15/16)^(15-k) ~= 1.35%.
    let rare_doc = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "rare-feature-cv-v8",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "winRules": classic_line_win_rules(),
        "modes": [
            {
                "id": "base",
                "symbols": ["A", "B", "S"],
                "independentWeights": [["A", 5], ["B", 10], ["S", 1]],
                "lines": [{ "id": "middle", "rows": [1, 1, 1, 1, 1] }],
                "awards": [
                    { "symbolId": "A", "count": 3, "amount": ["2"], "quantize": "exact" },
                    { "symbolId": "A", "count": 4, "amount": ["5"], "quantize": "exact" },
                    { "symbolId": "A", "count": 5, "amount": ["12"], "quantize": "exact" },
                    { "symbolId": "B", "count": 3, "amount": ["0.5"], "quantize": "exact" }
                ]
            },
            {
                "id": "hold-spin",
                "parent": "base",
                "independentWeights": [["A", 6], ["B", 8], ["S", 2]],
                "gridEffects": {
                    "repeat": "none",
                    "limit": 0,
                    "actions": [{
                        "id": "lock-coins",
                        "kind": "lock",
                        "select": { "kind": "symbol", "id": "S" },
                        "values": [["2000000", 3], ["10000000", 1]],
                        "scope": "feature"
                    }]
                }
            }
        ],
        "features": [{
            "modeId": "hold-spin",
            "priority": 10,
            "trigger": {
                "symbolId": "S",
                "from": ["base"],
                "entryThreshold": 4,
                "timing": "initial"
            },
            "behavior": {
                "kind": "reset",
                "initialSpins": 3,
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
        }]
    });
    let snap = resolve_lines(&rare_doc.to_string()).unwrap();
    let high_cap = Amount(500_000_000);

    // Ground truth on 120,000 unbiased natural rounds (SE ~1.4pp on this rare-feature game).
    let truth_seeds = derive_seeds(b"rare-truth", [99; 32], 120_000);
    let (truth_metrics, _, _) = measure_seeds_fast(&snap, &truth_seeds, high_cap).unwrap();
    let truth_rtp = metrics_rtp_ppm(&truth_metrics) as f64;

    // Compare 48 independent training batches of 256 rounds: natural vs conditional-expectation.
    let mut nat_rtps = Vec::with_capacity(48);
    let mut cv_rtps = Vec::with_capacity(48);
    for batch in 0_u8..48 {
        let batch_seeds = derive_seeds(b"rare-batch", [batch + 1; 32], 256);
        let (nat_m, _, _) = measure_seeds_fast(&snap, &batch_seeds, high_cap).unwrap();
        let (cv_m, _) = measure_composed_training_cv(&snap, &batch_seeds, high_cap)
            .expect("high-cap rare feature must use conditional-expectation estimator");
        nat_rtps.push(metrics_rtp_ppm(&nat_m) as f64);
        cv_rtps.push(metrics_rtp_ppm(&cv_m) as f64);
    }
    let mean = |xs: &[f64]| xs.iter().sum::<f64>() / xs.len() as f64;
    let var = |xs: &[f64]| {
        let m = mean(xs);
        xs.iter().map(|x| (x - m).powi(2)).sum::<f64>() / (xs.len() as f64 - 1.0)
    };
    let cv_mean = mean(&cv_rtps);
    let nat_var = var(&nat_rtps);
    let cv_var = var(&cv_rtps);

    // (a) Unbiasedness: mean of CV estimates closely tracks 120k natural truth (within 5pp).
    assert!(
        (cv_mean - truth_rtp).abs() < 50_000.0,
        "CV mean ({cv_mean:.0} ppm) drifted from natural truth ({truth_rtp:.0} ppm)"
    );
    // (b) Variance reduction: CV variance is strictly lower than raw natural training variance.
    assert!(
        cv_var < nat_var * 0.75,
        "expected measurable variance reduction: cv_var={cv_var:.0}, nat_var={nat_var:.0}"
    );

    // (c) Tight-cap fallback under HardStop AND CappedContinuation:
    let tight_cap = Amount(4_000_000);
    let tight_seeds = derive_seeds(b"tight-cap", [5; 32], 256);
    assert!(
        measure_composed_training_cv(&snap, &tight_seeds, tight_cap).is_none(),
        "tight-cap HardStop must fall back to unbiased natural training"
    );
    let mut capped_doc = rare_doc.clone();
    capped_doc["maximumReturnPolicy"] = json!({ "version": 1, "kind": "capped-continuation" });
    let snap_capped = resolve_lines(&capped_doc.to_string()).unwrap();
    assert!(
        measure_composed_training_cv(&snap_capped, &tight_seeds, tight_cap).is_none(),
        "tight-cap CappedContinuation must fall back to unbiased natural training"
    );

    // (d) Critical honesty invariant: holdout verification in GeneticSearch MUST match
    //     unbiased natural `measure_seeds_fast` bit-for-bit (never CV!).
    let mut settings = empty_settings(88, small_ga_config());
    settings.cap = high_cap;
    settings.awards = vec![AwardBounds {
        symbol_id: "A".into(),
        count: 3,
        min: Amount(1_000_000),
        max: Amount(4_000_000),
        increment: Amount(500_000),
    }];
    let search = GeneticSearch::new(&snap, &settings).unwrap();
    let report = search.report(&search.run_all(), None, false);
    assert!(report.holdout_verified);
    assert!(!report.ranked.is_empty());
    let holdout_seeds = derive_seeds(
        b"emotiona-ga-holdout-v2",
        settings.sample_seed,
        settings.config.holdout_rounds,
    );
    for cand in &report.ranked {
        let (rebuilt, _) = search.snapshot_for(&cand.genome).unwrap();
        let (natural_holdout, natural_conf, _) =
            measure_seeds_fast(&rebuilt, &holdout_seeds, settings.cap).unwrap();
        assert_eq!(
            cand.holdout_metrics.as_ref(),
            Some(&natural_holdout),
            "holdout metrics MUST come strictly from unbiased natural rounds"
        );
        assert_eq!(cand.holdout_confidence, natural_conf);
    }

    // (e) Pre-holdout baseline_training_metrics also uses unbiased natural rounds.
    let mut gen0 = search.initial_checkpoint();
    assert!(search.step(&mut gen0));
    let train_seeds = derive_seeds(
        b"emotiona-ga-train-v2",
        settings.sample_seed,
        settings.config.training_rounds,
    );
    let (natural_baseline_train, _, _) =
        measure_seeds_fast(&snap, &train_seeds, settings.cap).unwrap();
    assert_eq!(
        gen0.baseline_training_metrics.as_ref(),
        Some(&natural_baseline_train),
        "pre-holdout baseline_training_metrics must come from unbiased natural rounds"
    );
}

#[test]
fn v8_conditional_expectation_scales_with_training_rounds_and_beats_natural_on_common_features() {
    // Common feature (~23% trigger rate: P(S >= 3 of 15, p = 2/18) ~= 0.228) at 4,096 training rounds:
    // verifies that (1) estimator variance <= natural variance even on common features,
    // and (2) bumping training_rounds (512 -> 4,096) measurably cuts estimator variance
    // so adaptive fine-tuning genuinely sharpens selection.
    let common_doc = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "common-feature-cv-v8",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "winRules": classic_line_win_rules(),
        "modes": [
            {
                "id": "base",
                "symbols": ["A", "B", "S"],
                "independentWeights": [["A", 8], ["B", 8], ["S", 2]],
                "lines": [
                    { "id": "top", "rows": [0, 0, 0, 0, 0] },
                    { "id": "mid", "rows": [1, 1, 1, 1, 1] },
                    { "id": "bot", "rows": [2, 2, 2, 2, 2] }
                ],
                "awards": [
                    { "symbolId": "A", "count": 3, "amount": ["1"], "quantize": "exact" },
                    { "symbolId": "B", "count": 3, "amount": ["0.5"], "quantize": "exact" }
                ]
            },
            {
                "id": "hold-spin",
                "parent": "base",
                "independentWeights": [["A", 7], ["B", 7], ["S", 2]],
                "gridEffects": {
                    "repeat": "none",
                    "limit": 0,
                    "actions": [{
                        "id": "lock-coins",
                        "kind": "lock",
                        "select": { "kind": "symbol", "id": "S" },
                        "values": [["2000000", 3], ["12000000", 1]],
                        "scope": "feature"
                    }]
                }
            }
        ],
        "features": [{
            "modeId": "hold-spin",
            "priority": 10,
            "trigger": {
                "symbolId": "S",
                "from": ["base"],
                "entryThreshold": 3,
                "timing": "initial"
            },
            "behavior": {
                "kind": "reset",
                "initialSpins": 3,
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
        }]
    });
    let snap = resolve_lines(&common_doc.to_string()).unwrap();
    let cap = Amount(1_000_000_000);

    let mut nat_4096 = Vec::with_capacity(16);
    let mut cv_512 = Vec::with_capacity(16);
    let mut cv_4096 = Vec::with_capacity(16);
    for batch in 0_u8..16 {
        let seeds_512 = derive_seeds(b"common-512", [batch + 20; 32], 512);
        let seeds_4096 = derive_seeds(b"common-4096", [batch + 50; 32], 4_096);
        let (nat_m, _, _) = measure_seeds_fast(&snap, &seeds_4096, cap).unwrap();
        let (cv_small, _) = measure_composed_training_cv(&snap, &seeds_512, cap)
            .expect("common feature at 512 rounds should use CV");
        let (cv_large, _) = measure_composed_training_cv(&snap, &seeds_4096, cap)
            .expect("common feature at 4096 rounds should use CV");
        nat_4096.push(metrics_rtp_ppm(&nat_m) as f64);
        cv_512.push(metrics_rtp_ppm(&cv_small) as f64);
        cv_4096.push(metrics_rtp_ppm(&cv_large) as f64);
    }
    let mean = |xs: &[f64]| xs.iter().sum::<f64>() / xs.len() as f64;
    let var = |xs: &[f64]| {
        let m = mean(xs);
        xs.iter().map(|x| (x - m).powi(2)).sum::<f64>() / (xs.len() as f64 - 1.0)
    };
    let nat_var = var(&nat_4096);
    let small_var = var(&cv_512);
    let large_var = var(&cv_4096);

    assert!(
        large_var <= nat_var,
        "at 4096 rounds on a common feature, CV variance ({large_var:.0}) must not exceed natural variance ({nat_var:.0})"
    );
    assert!(
        large_var < small_var * 0.5,
        "bumping training_rounds 512 -> 4096 must sharply cut CV variance: small={small_var:.0}, large={large_var:.0}"
    );
}

#[test]
fn v8_cv_search_preserves_studio_wire_invariants_under_pool_exclusion_and_capped_continuation() {
    // Baseline starts safely below cap (enabling CV on Gen 0), while award bounds allow
    // evolved candidates to exceed cap and trigger PoolExclusion / CappedContinuation /
    // NaturalLimit accounting under `reject_cap_or_common = false` with small `training_rounds = 32`.
    let make_doc = |policy_kind: &str| {
        json!({
            "version": 1,
            "evaluatorVersion": 8,
            "streamVersion": 1,
            "id": format!("cv-wire-invariants-{policy_kind}"),
            "modeId": "base",
            "dimensions": { "reels": 5, "rows": 3 },
            "maximumReturnPolicy": { "version": 1, "kind": policy_kind },
            "winRules": classic_line_win_rules(),
            "modes": [
                {
                    "id": "base",
                    "symbols": ["A", "B", "S"],
                    "independentWeights": [["A", 5], ["B", 5], ["S", 2]],
                    "lines": [
                        { "id": "top", "rows": [0, 0, 0, 0, 0] },
                        { "id": "mid", "rows": [1, 1, 1, 1, 1] },
                        { "id": "bot", "rows": [2, 2, 2, 2, 2] }
                    ],
                    "awards": [
                        { "symbolId": "A", "count": 3, "amount": ["1"], "quantize": "exact" },
                        { "symbolId": "B", "count": 3, "amount": ["0.5"], "quantize": "exact" }
                    ]
                },
                {
                    "id": "hold-spin",
                    "parent": "base",
                    "independentWeights": [["A", 8], ["B", 8], ["S", 1]],
                    "gridEffects": {
                        "repeat": "none",
                        "limit": 0,
                        "actions": [{
                            "id": "lock-coins",
                            "kind": "lock",
                            "select": { "kind": "symbol", "id": "S" },
                            "values": [["1000000", 3], ["2000000", 1]],
                            "scope": "feature"
                        }]
                    }
                }
            ],
            "features": [{
                "modeId": "hold-spin",
                "priority": 10,
                "trigger": {
                    "symbolId": "S",
                    "from": ["base"],
                    "entryThreshold": 4,
                    "timing": "initial"
                },
                "behavior": {
                    "kind": "reset",
                    "initialSpins": 2,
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
        })
    };

    for policy_kind in ["pool-exclusion", "capped-continuation", "natural-limit"] {
        let snap = resolve_lines(&make_doc(policy_kind).to_string()).unwrap();
        let cap = Amount(40_000_000);
        let mut cfg = small_ga_config();
        cfg.training_rounds = 32;
        cfg.generations = 3;
        cfg.population_size = 10;
        let mut settings = empty_settings(77, cfg);
        settings.cap = cap;
        // Baseline stays strictly below 40x cap (enabling CV on Gen 0), while award + multiplier
        // bounds allow evolved candidates to exceed cap and trigger policy accounting.
        settings.awards = vec![AwardBounds {
            symbol_id: "A".into(),
            count: 3,
            min: Amount(1_000_000),
            max: Amount(40_000_000),
            increment: Amount(1_000_000),
        }];
        let mut mode_genes = BTreeMap::new();
        mode_genes.insert(
            "hold-spin".to_owned(),
            ModeGeneSettings {
                hold_spin_rules: Some(HoldSpinRuleBounds {
                    initial_spins: Some(U32Bounds { min: 2, max: 5 }),
                    full_grid_bonus: None,
                    initial_multiplier: Some(U32Bounds { min: 1, max: 12 }),
                    multiplier_increment: Some(U32Bounds { min: 0, max: 4 }),
                }),
                ..ModeGeneSettings::default()
            },
        );
        settings.mode_genes = mode_genes;

        let search = GeneticSearch::new(&snap, &settings).unwrap();
        let checkpoint = search.run_all();
        assert!(
            checkpoint.is_training_cv_enabled(),
            "{policy_kind}: baseline must stay below cap so CV estimator is enabled for the search"
        );
        let report = search.report(&checkpoint, None, false);
        assert!(
            !report.ranked.is_empty(),
            "{policy_kind}: expected ranked candidates"
        );
        let allow_uncapped = policy_kind == "natural-limit";
        for cand in &report.ranked {
            for m in [&cand.training_metrics]
                .into_iter()
                .chain(cand.holdout_metrics.iter())
            {
                let eligible = m.eligible_rounds.unwrap_or(m.rounds);
                assert!(
                    eligible + m.excluded + m.unclassified <= m.rounds,
                    "{policy_kind}: eligible+excluded+unclassified exceeded rounds"
                );
                assert!(
                    m.hits <= eligible,
                    "{policy_kind}: hits ({}) > eligible ({eligible})",
                    m.hits
                );
                if eligible == 0 {
                    assert_eq!(
                        m.total_units, 0,
                        "{policy_kind}: zero eligible must have 0 units"
                    );
                    assert_eq!(m.hits, 0, "{policy_kind}: zero eligible must have 0 hits");
                    assert_eq!(
                        m.distinct_payouts, 0,
                        "{policy_kind}: zero eligible must have 0 distinct_payouts"
                    );
                } else {
                    assert!(
                        m.distinct_payouts >= 1 && m.distinct_payouts <= eligible as usize,
                        "{policy_kind}: distinct_payouts ({}) must be in 1..={eligible}",
                        m.distinct_payouts
                    );
                }
                if !allow_uncapped {
                    assert!(
                        m.total_units <= u128::from(cap.0) * u128::from(eligible),
                        "{policy_kind}: total_units ({}) exceeded cap * eligible",
                        m.total_units
                    );
                }
                if policy_kind == "pool-exclusion" {
                    assert_eq!(m.over_limit, m.excluded);
                } else if policy_kind == "capped-continuation" {
                    assert_eq!(m.over_limit, m.clipped);
                }
            }
        }
    }
}

#[test]
fn pay_once_until_no_win_optimization_and_forced_training_fallback() {
    use emotiona_contract::optimization::genetic::measure_composed_training_cv;

    // 1. Optimize rule awards + base independent weights + refill weights while preserving
    //    payOnce: true, untilNoWin: true, and fixed limit: 32.
    let doc = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "pay-once-opt",
        "modeId": "base",
        "dimensions": { "reels": 4, "rows": 2 },
        "modes": [{
            "id": "base",
            "symbols": ["A", "B", "X"],
            "independentWeights": [["A", 2], ["B", 2], ["X", 6]],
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
                        "priority": 10,
                        "exclusive": false,
                        "overlap": true,
                        "within": "sum",
                        "symbols": ["A"],
                        "awards": [
                            { "count": 3, "amount": "2000000" },
                            { "count": 4, "amount": "5000000" }
                        ],
                        "payOnce": true
                    },
                    {
                        "id": "pay-b",
                        "kind": "ways",
                        "direction": "left-to-right",
                        "minimum": 3,
                        "priority": 5,
                        "exclusive": false,
                        "overlap": true,
                        "within": "sum",
                        "symbols": ["B"],
                        "awards": [
                            { "count": 3, "amount": "1000000" },
                            { "count": 4, "amount": "3000000" }
                        ],
                        "payOnce": true
                    }
                ]
            },
            "gridEffects": {
                "repeat": "cascade",
                "limit": 32,
                "untilNoWin": true,
                "refill": [["A", 1], ["B", 1], ["X", 8]],
                "actions": []
            }
        }]
    });
    let snap = resolve_lines(&doc.to_string()).expect("valid payOnce+untilNoWin opt draft");
    let support = GeneSupport::for_snapshot(&snap);
    assert!(support.rule_awards);
    assert!(support.base_weights);
    assert!(support.grid_refill_weights);

    let mut cfg = small_ga_config();
    cfg.training_rounds = 64;
    cfg.generations = 2;
    cfg.population_size = 8;
    let mut settings = empty_settings(19, cfg);
    settings.rule_awards = vec![RuleAwardBounds {
        rule_id: "pay-a".into(),
        count: 3,
        min: Amount(1_000_000),
        max: Amount(4_000_000),
        increment: Amount(1_000_000),
    }];
    settings.base_weights = Some(WeightGeneSpec {
        baseline: vec![("A".into(), 2), ("B".into(), 2), ("X".into(), 6)],
        bounds: vec![WeightBounds {
            symbol_id: "A".into(),
            min: 1,
            max: 4,
        }],
    });
    settings.grid_refill_weights = Some(WeightGeneSpec {
        baseline: vec![("A".into(), 1), ("B".into(), 1), ("X".into(), 8)],
        bounds: vec![WeightBounds {
            symbol_id: "A".into(),
            min: 1,
            max: 3,
        }],
    });

    let search = GeneticSearch::new(&snap, &settings).expect("valid payOnce GeneticSearch");
    let checkpoint = search.run_all();
    let report = search.report(&checkpoint, None, false);
    assert!(
        !report.ranked.is_empty(),
        "expected ranked payOnce candidates"
    );
    for cand in &report.ranked {
        let (rebuilt, _) = search.snapshot_for(&cand.genome).unwrap();
        let comp = rebuilt.composed().unwrap();
        assert!(comp.base.win_rules.is_pay_once());
        let ge = comp.base.grid_effects.as_ref().unwrap();
        assert!(ge.is_until_no_win());
        assert_eq!(ge.limit(), 32);
        let reopened = read_canonical_lines(rebuilt.canonical_math()).unwrap();
        assert_eq!(reopened.math_hash(), rebuilt.math_hash());
    }

    // 2. Endless untilNoWin refill produces GridRepeatLimit -> counted as unclassified
    //    and rejected as IncompleteNaturalEvidence (never scored or admitted).
    let endless_doc = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "pay-once-opt-endless",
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
    let endless_snap = resolve_lines(&endless_doc.to_string()).unwrap();
    let mut endless_cfg = small_ga_config();
    endless_cfg.training_rounds = 64;
    endless_cfg.generations = 1;
    endless_cfg.population_size = 4;
    let endless_settings = empty_settings(23, endless_cfg);
    let endless_search = GeneticSearch::new(&endless_snap, &endless_settings).unwrap();
    let endless_cp = endless_search.run_all();
    let endless_report = endless_search.report(&endless_cp, None, false);
    assert!(
        endless_report.ranked.is_empty(),
        "candidate with GridRepeatLimit unclassified attempts must never be admitted"
    );
    assert!(
        endless_report
            .rejections
            .get(&Rejection::IncompleteNaturalEvidence)
            .copied()
            .unwrap_or(0)
            > 0,
        "expected IncompleteNaturalEvidence rejection for unclassified GridRepeatLimit attempts"
    );

    // 3. Forced training CV falls back cleanly to natural scoring (returns None) when
    //    forced feature execution hits GridRepeatLimit.
    let fs_endless = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "pay-once-cv-fallback",
        "modeId": "base",
        "dimensions": { "reels": 3, "rows": 1 },
        "modes": [
            {
                "id": "base",
                "symbols": ["A", "S", "X"],
                "independentWeights": [["A", 2], ["S", 4], ["X", 4]],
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
                    "refill": [["A", 1]],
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
                "initialSpins": 2,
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
    });
    let fs_snap = resolve_lines(&fs_endless.to_string()).unwrap();
    let seeds = derive_seeds(b"pay-once-cv-fallback", [9; 32], 64);
    assert!(
        measure_composed_training_cv(&fs_snap, &seeds, Amount(1_000_000_000)).is_none(),
        "forced training CV must return None (fall back to natural scoring) when feature hits GridRepeatLimit"
    );
}

#[test]
fn cascade_multipliers_stay_fixed_through_optimization_and_forced_training() {
    let mut doc = cascading_free_spins_v8_json(None);
    doc["gridEffects"]["cascadeMultipliers"] = json!([1, 2, 3, 5]);
    let snap = resolve_lines(&doc.to_string()).expect("valid cascade multiplier draft");

    let mut settings = empty_settings(23, small_ga_config());
    settings.rule_awards = Vec::new();
    let search = GeneticSearch::new(&snap, &settings).expect("valid GeneticSearch");
    let checkpoint = search.run_all();
    let report = search.report(&checkpoint, None, false);
    assert!(!report.ranked.is_empty());
    for cand in &report.ranked {
        let (rebuilt, _) = search.snapshot_for(&cand.genome).unwrap();
        let comp = rebuilt.composed().unwrap();
        assert_eq!(comp.cascade_multipliers(), [1, 2, 3, 5]);
        for mode in &comp.feature_modes {
            assert!(
                mode.grid_effects
                    .as_ref()
                    .is_none_or(|grid| grid.cascade_multipliers().is_empty())
            );
        }
        let reopened = read_canonical_lines(rebuilt.canonical_math()).unwrap();
        assert_eq!(reopened.math_hash(), rebuilt.math_hash());
    }

    // The fast engine agrees with the full evaluator, including feature entry.
    for n in 0..2_000_u64 {
        let mut seed = [0_u8; 32];
        seed[24..].copy_from_slice(&n.to_be_bytes());
        let cap = Amount(50_000_000);
        let round = play_resolved_round(&snap, seed, snap.default_rules(Some(cap)));
        let fast = composed::fast_outcome_with_draws(&snap, seed, cap);
        match (round, fast) {
            (Ok(round), Ok((fast, draws))) => {
                assert_eq!(fast.credited_award, round.total(), "seed {n}");
                let drawn = round
                    .events()
                    .iter()
                    .filter(|event| {
                        matches!(
                            event.payload,
                            emotiona_contract::round::Payload::Drawn { .. }
                        )
                    })
                    .count() as u64;
                assert_eq!(draws, drawn, "seed {n}");
            }
            (Err(full), Err(fast)) => assert_eq!(full, fast),
            (full, fast) => panic!("seed {n}: {full:?} {fast:?}"),
        }
    }
}

#[test]
fn reel_shift_keeps_strips_fixed_and_awards_adjustable() {
    let fixture = include_str!("../fixtures/reel-shift-v8.json");
    let snapshot = resolve_lines(fixture).unwrap();
    let support = GeneSupport::for_snapshot(&snapshot);
    assert!(!support.reel_counts);
    assert!(!support.strip_arrangement);
    assert!(support.awards);

    let mut settings = empty_settings(31, small_ga_config());
    settings.awards = vec![AwardBounds {
        symbol_id: "A".into(),
        count: 3,
        min: Amount(1_000_000),
        max: Amount(4_000_000),
        increment: Amount(1_000_000),
    }];
    let search = GeneticSearch::new(&snapshot, &settings).expect("award-only search");
    let mut checkpoint = search.initial_checkpoint();
    assert!(search.step(&mut checkpoint));
    assert_eq!(checkpoint.completed_steps, 1);
    let report = search.report(&checkpoint, None, false);
    let original = &snapshot.composed().unwrap().base;
    let mut changed_awards = false;
    for candidate in &report.ranked {
        let (rebuilt, _) = search.snapshot_for(&candidate.genome).unwrap();
        let base = &rebuilt.composed().unwrap().base;
        assert_eq!(base.source, original.source);
        assert_eq!(base.grid_effects, original.grid_effects);
        changed_awards |= base.awards != original.awards;
    }
    assert!(changed_awards, "the search must evaluate an adjusted award");

    let mut plain: Value = serde_json::from_str(fixture).unwrap();
    plain["modes"][0]
        .as_object_mut()
        .unwrap()
        .remove("gridEffects");
    let plain = resolve_lines(&plain.to_string()).unwrap();
    let mut counts = settings.clone();
    counts.counts = vec![
        CountBounds {
            reel: 1,
            symbol_id: "A".into(),
            min: 1,
            max: 2,
        },
        CountBounds {
            reel: 1,
            symbol_id: "M".into(),
            min: 1,
            max: 2,
        },
    ];
    assert!(GeneSpace::new(&plain, &counts).is_some());
    assert!(GeneSpace::new(&snapshot, &counts).is_none());

    settings.strip_arrangements = vec![StripArrangementBounds {
        reel: 1,
        min_length: 3,
        max_length: 3,
        limits: vec![],
        fill_symbols: vec!["A".into(), "M".into()],
    }];
    assert!(GeneSpace::new(&plain, &settings).is_some());
    assert!(GeneSpace::new(&snapshot, &settings).is_none());
}

#[test]
fn marker_collect_stays_fixed_while_coin_weights_are_fitted() {
    let mut doc = grid_effects_v8_json("none", false, None);
    doc["gridEffects"]["actions"] = json!([{
        "id": "coins", "kind": "collect",
        "select": { "kind": "symbol", "id": "C" },
        "values": [["1000000", 1], ["3000000", 1]],
        "marker": "B"
    }]);
    doc["gridEffects"].as_object_mut().unwrap().remove("refill");
    let snap = resolve_lines(&doc.to_string()).expect("valid marker draft");
    let mut settings = empty_settings(31, small_ga_config());
    settings.rule_awards = Vec::new();
    settings.grid_collect_weights = vec![GridCollectWeightsSpec {
        action_id: "coins".into(),
        baseline: vec![(Amount(1_000_000), 1), (Amount(3_000_000), 1)],
        bounds: vec![GridCoinWeightBounds {
            amount: Amount(1_000_000),
            min: 1,
            max: 5,
        }],
    }];
    let search = GeneticSearch::new(&snap, &settings).expect("valid GeneticSearch");
    let checkpoint = search.run_all();
    let report = search.report(&checkpoint, None, false);
    assert!(!report.ranked.is_empty());
    for cand in &report.ranked {
        let (rebuilt, _) = search.snapshot_for(&cand.genome).unwrap();
        let action = &rebuilt
            .composed()
            .unwrap()
            .base
            .grid_effects
            .as_ref()
            .unwrap()
            .actions()[0];
        assert_eq!(action.marker.as_deref(), Some("B"));
    }
}

#[test]
fn symbol_drops_keep_strips_and_values_fixed_and_awards_adjustable() {
    let snapshot = resolve_lines(include_str!("../fixtures/symbol-drops-v8.json")).unwrap();
    let support = GeneSupport::for_snapshot(&snapshot);
    assert!(!support.reel_counts);
    assert!(!support.strip_arrangement);
    assert!(support.awards);

    // A four-match award that may only move between the locked three-match
    // award and the locked five-match award.
    let mut settings = empty_settings(31, small_ga_config());
    settings.awards = vec![AwardBounds {
        symbol_id: "A".into(),
        count: 4,
        min: Amount(2_000_000),
        max: Amount(12_000_000),
        increment: Amount(1_000_000),
    }];
    let search = GeneticSearch::new(&snapshot, &settings).expect("award-only search");
    let mut checkpoint = search.initial_checkpoint();
    assert!(search.step(&mut checkpoint));
    let report = search.report(&checkpoint, None, false);
    let original = &snapshot.composed().unwrap().base;
    let mut changed = false;
    for candidate in &report.ranked {
        let (rebuilt, _) = search.snapshot_for(&candidate.genome).unwrap();
        let base = &rebuilt.composed().unwrap().base;
        assert_eq!(base.source, original.source);
        assert_eq!(base.grid_effects, original.grid_effects);
        assert!(
            base.awards
                .windows(2)
                .all(|pair| pair[0].amount <= pair[1].amount)
        );
        changed |= base.awards != original.awards;
    }
    assert!(changed, "the search must evaluate an adjusted award");

    settings.strip_arrangements = vec![StripArrangementBounds {
        reel: 0,
        min_length: 6,
        max_length: 6,
        limits: vec![],
        fill_symbols: vec!["A".into(), "C".into()],
    }];
    assert!(GeneSpace::new(&snapshot, &settings).is_none());
}
