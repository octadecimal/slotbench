use emotiona_contract::{
    Amount,
    composed::{
        COMPOSED_MATH_TAG, EVALUATOR_VERSION as COMPOSED_VERSION, GridDimensions, MAX_STEPS_V8,
    },
    feasibility::{NaturalSupport, inspect_support},
    lines::{EnumerationError, enumerate_round_awards, evaluate_scenario},
    resolution::{read_canonical_lines, resolve_lines},
    win_rules::{Candidate, total},
};
use serde_json::{Value, json};
use std::collections::BTreeSet;

fn base_win_rules() -> Value {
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

fn composed_5x3_draft() -> Value {
    json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "composed-demo",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "modes": [
            {
                "id": "base",
                "symbols": ["a", "b", "coin", "star"],
                "strips": [
                    ["a", "b", "coin", "star"],
                    ["a", "b", "coin", "star"],
                    ["a", "b", "coin", "star"],
                    ["a", "b", "coin", "star"],
                    ["a", "b", "coin", "star"]
                ],
                "lines": [
                    { "id": "mid", "rows": [1, 1, 1, 1, 1] },
                    { "id": "top", "rows": [0, 0, 0, 0, 0] }
                ],
                "awards": [
                    { "symbolId": "a", "count": 3, "amount": ["1"], "quantize": "exact" },
                    { "symbolId": "b", "count": 3, "amount": ["2"], "quantize": "exact" }
                ],
                "winRules": base_win_rules(),
                "gridEffects": {
                    "repeat": "cascade",
                    "limit": 3,
                    "refill": [["a", 4], ["b", 3], ["coin", 2], ["star", 1]],
                    "actions": [
                        { "id": "spin-hold", "kind": "hold", "select": { "kind": "symbol", "id": "star" }, "scope": "spin" }
                    ]
                }
            },
            {
                "id": "free-spins",
                "parent": "base",
                "strips": [
                    ["a", "a", "star"],
                    ["a", "a", "star"],
                    ["a", "a", "star"],
                    ["a", "b", "star"],
                    ["a", "b", "star"]
                ],
                "awards": [
                    { "symbolId": "a", "count": 3, "amount": ["2"], "quantize": "exact" },
                    { "symbolId": "b", "count": 3, "amount": ["4"], "quantize": "exact" }
                ],
                "gridEffects": null
            },
            {
                "id": "hold-spin",
                "parent": "base",
                "independentWeights": [["a", 7], ["coin", 3]],
                "lines": [
                    { "id": "mid", "rows": [1, 1, 1, 1, 1] },
                    { "id": "top", "rows": [0, 0, 0, 0, 0] }
                ],
                "winRules": base_win_rules(),
                "gridEffects": {
                    "repeat": "none",
                    "limit": 0,
                    "actions": [
                        {
                            "id": "lock-coins",
                            "kind": "lock",
                            "select": { "kind": "symbol", "id": "coin" },
                            "values": [["1000000", 3], ["5000000", 1]]
                        }
                    ]
                }
            }
        ],
        "features": [
            {
                "modeId": "free-spins",
                "priority": 100,
                "trigger": {
                    "symbolId": "star",
                    "from": ["base"],
                    "entryThreshold": 3,
                    "timing": "settled"
                },
                "behavior": {
                    "kind": "additive",
                    "initialSpins": 8,
                    "retriggerThreshold": 3,
                    "retriggerSpins": 4,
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
                "trigger": {
                    "symbolId": "coin",
                    "from": ["base"],
                    "entryThreshold": 6,
                    "timing": "settled"
                },
                "behavior": {
                    "kind": "reset",
                    "initialSpins": 3,
                    "carryTriggerHolds": true,
                    "fullGridBonus": "50000000",
                    "multiplier": {
                        "initial": 1,
                        "increment": 0,
                        "stepOn": "spin",
                        "resetPerSpin": false,
                        "multiplyCoins": true
                    }
                }
            }
        ],
        "maximumReturnPolicy": { "version": 1, "kind": "capped-continuation" }
    })
}

fn composed_6x4_ways_draft() -> Value {
    json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "composed-6x4",
        "modeId": "base",
        "dimensions": { "reels": 6, "rows": 4 },
        "layout": { "heights": [4, 4, 4, 4, 4, 4], "inactive": [[0, 3], [5, 0]] },
        "modes": [
            {
                "id": "base",
                "symbols": ["a", "b", "sc", "w"],
                "strips": [
                    ["a", "b", "sc", "w"],
                    ["a", "b", "sc", "w"],
                    ["a", "b", "sc", "w"],
                    ["a", "b", "sc", "w"],
                    ["a", "b", "sc", "w"],
                    ["a", "b", "sc", "w"]
                ],
                "lines": [],
                "awards": [],
                "winRules": {
                    "between": "sum",
                    "stack": "product",
                    "wilds": [{ "symbolId": "w", "excludes": ["sc"], "ownPay": false }],
                    "multipliers": [{ "symbolId": "w", "factor": 2, "scope": "substitution" }],
                    "rules": [
                        {
                            "id": "ways-6x4",
                            "kind": "ways",
                            "direction": "left-to-right",
                            "minimum": 3,
                            "priority": 20,
                            "exclusive": false,
                            "overlap": true,
                            "within": "sum",
                            "symbols": ["a", "b"],
                            "awards": [
                                { "count": 3, "amount": "500000" },
                                { "count": 6, "amount": "2000000" }
                            ]
                        },
                        {
                            "id": "clusters",
                            "kind": "cluster",
                            "direction": "left-to-right",
                            "minimum": 5,
                            "priority": 10,
                            "exclusive": false,
                            "overlap": true,
                            "within": "highest-per-path",
                            "symbols": ["b"],
                            "adjacency": "orthogonal",
                            "awards": [
                                { "count": 5, "amount": "1500000" }
                            ]
                        }
                    ]
                }
            },
            {
                "id": "bonus",
                "parent": "base",
                "independentWeights": [["a", 4], ["b", 4], ["sc", 1], ["w", 1]]
            }
        ],
        "features": [
            {
                "modeId": "bonus",
                "priority": 10,
                "trigger": {
                    "symbolId": "sc",
                    "from": ["base"],
                    "entryThreshold": 3,
                    "timing": "initial"
                },
                "behavior": {
                    "kind": "additive",
                    "initialSpins": 6,
                    "retriggerThreshold": 3,
                    "retriggerSpins": 3,
                    "multiplier": {
                        "initial": 2,
                        "increment": 1,
                        "stepOn": "cascade",
                        "resetPerSpin": true,
                        "multiplyCoins": false
                    }
                }
            }
        ]
    })
}

fn evaluate_v6_vs_v8(
    win_rules_json: Value,
    symbols: &[&str],
    lines: Vec<Value>,
    awards: Vec<Value>,
    grid: &[[&str; 3]; 5],
) -> (Vec<Candidate>, Vec<Candidate>) {
    let strips: Vec<Vec<&str>> = (0..5).map(|_| symbols.to_vec()).collect();

    // v6 (topology) draft: attach default 5x3 layout inside winRules so v6 evaluates it.
    let mut v6_wr = win_rules_json.clone();
    v6_wr.as_object_mut().unwrap().insert(
        "layout".to_owned(),
        json!({ "heights": [3, 3, 3, 3, 3], "inactive": [] }),
    );
    let v6_draft = json!({
        "version": 1,
        "evaluatorVersion": 6,
        "streamVersion": 1,
        "id": "parity-v6",
        "modeId": "base",
        "modes": [{
            "id": "base",
            "symbols": symbols,
            "strips": strips,
            "lines": lines,
            "awards": awards
        }],
        "winRules": v6_wr
    });
    let v6_resolved = resolve_lines(&v6_draft.to_string()).expect("v6 draft must resolve");
    let v6_cands = v6_resolved
        .win_rules()
        .expect("v6 win rules")
        .evaluate(&v6_resolved.snapshot().definition, grid);

    // v8 (composed) draft: no layout inside winRules.
    let v8_draft = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "parity-v8",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "modes": [{
            "id": "base",
            "symbols": symbols,
            "strips": strips,
            "lines": lines,
            "awards": awards,
            "winRules": win_rules_json
        }]
    });
    let v8_resolved = resolve_lines(&v8_draft.to_string()).expect("v8 draft must resolve");
    let composed = v8_resolved.composed().expect("v8 composed");
    let dyn_grid: Vec<Vec<Option<&str>>> = grid
        .iter()
        .map(|col| col.iter().map(|&s| Some(s)).collect())
        .collect();
    let v8_cands = composed.base.win_rules.evaluate_composed(
        &composed.base.lines,
        &composed.base.awards,
        composed.dimensions,
        composed.layout.as_ref(),
        &dyn_grid,
    );

    (v6_cands, v8_cands)
}

fn accepted_cells(candidates: &[Candidate]) -> BTreeSet<[usize; 2]> {
    candidates
        .iter()
        .filter(|c| c.accepted())
        .flat_map(|c| c.positions.iter().copied())
        .collect()
}

#[test]
fn v8_resolution_round_trips_canonical_math_and_elides_equal_to_base_overrides() {
    let draft = composed_5x3_draft();
    let resolved = resolve_lines(&draft.to_string()).expect("v8 draft should resolve");
    assert_eq!(resolved.snapshot().evaluator_version, COMPOSED_VERSION);
    assert!(resolved.is_multi_spin());
    assert_eq!(resolved.default_step_limit(), MAX_STEPS_V8);
    assert!(
        enumerate_round_awards(&resolved, None, 1_000_000).is_err(),
        "v8 multi-spin snapshot must never fall through to single-spin exact enumeration"
    );

    // Canonical math is wrapped by maximum-return tag and elides equal-to-base sections.
    let parsed: Value = serde_json::from_slice(resolved.canonical_math()).unwrap();
    assert_eq!(parsed[0], "emotiona-maximum-return-math");
    let inner = &parsed[1];
    assert_eq!(inner[0], COMPOSED_MATH_TAG);
    assert_eq!(inner[1], COMPOSED_VERSION);
    // Base spin-scoped hold canonicalizes by omitting "scope".
    assert!(inner[5][6]["actions"][0].get("scope").is_none());

    // Feature overrides: sorted by modeId: ["free-spins", ...], ["hold-spin", ...]
    let overrides = inner[6].as_array().unwrap();
    assert_eq!(overrides.len(), 2);
    assert_eq!(overrides[0][0], "free-spins");
    let fs_ov = overrides[0][1].as_object().unwrap();
    assert!(!fs_ov.contains_key("symbols"));
    assert!(fs_ov.contains_key("source"));
    assert!(!fs_ov.contains_key("lines"));
    assert!(fs_ov.contains_key("awards"));
    assert!(!fs_ov.contains_key("winRules"));
    assert_eq!(fs_ov.get("gridEffects"), Some(&Value::Null));

    assert_eq!(overrides[1][0], "hold-spin");
    let hs_ov = overrides[1][1].as_object().unwrap();
    assert!(!hs_ov.contains_key("symbols"));
    assert!(hs_ov.contains_key("source"));
    // Identical lines and winRules in hold-spin MUST be elided!
    assert!(!hs_ov.contains_key("lines"));
    assert!(!hs_ov.contains_key("awards"));
    assert!(!hs_ov.contains_key("winRules"));
    assert!(hs_ov["gridEffects"].get("refill").is_none());

    // Reopening canonical math produces byte-identical canonical_math and math_hash.
    let reopened =
        read_canonical_lines(resolved.canonical_math()).expect("canonical v8 math should reopen");
    assert_eq!(reopened.canonical_math(), resolved.canonical_math());
    assert_eq!(reopened.math_hash(), resolved.math_hash());
    assert!(reopened.is_multi_spin());
    assert_eq!(reopened.default_step_limit(), MAX_STEPS_V8);

    // Omitting "scope": "spin" on base hold produces identical math_hash.
    let mut draft_no_scope = draft.clone();
    draft_no_scope["modes"][0]["gridEffects"]["actions"][0]
        .as_object_mut()
        .unwrap()
        .remove("scope");
    let resolved_no_scope =
        resolve_lines(&draft_no_scope.to_string()).expect("omitted spin scope should resolve");
    assert_eq!(resolved_no_scope.math_hash(), resolved.math_hash());
}

#[test]
fn v8_canonical_reader_rejects_redundant_equal_to_base_overrides() {
    // Use an unwrapped draft (no maximumReturnPolicy) so canonical bytes are the direct tuple.
    let mut draft = composed_5x3_draft();
    draft.as_object_mut().unwrap().remove("maximumReturnPolicy");
    let resolved = resolve_lines(&draft.to_string()).unwrap();
    let canonical: Value = serde_json::from_slice(resolved.canonical_math()).unwrap();
    let base_tuple = &canonical[5];

    // Inject redundant equal-to-base sections into free-spins override (overrides[0][1]).
    for (field, base_idx) in [("symbols", 1usize), ("lines", 3), ("winRules", 5)] {
        let mut tampered = canonical.clone();
        tampered[6][0][1]
            .as_object_mut()
            .unwrap()
            .insert(field.to_owned(), base_tuple[base_idx].clone());
        let bytes = serde_json::to_vec(&tampered).unwrap();
        assert!(
            read_canonical_lines(&bytes).is_err(),
            "redundant equal-to-base `{field}` override must be rejected"
        );
    }

    // Also test redundant source, awards, and equal gridEffects object.
    let mut tampered_awards = canonical.clone();
    tampered_awards[6][1][1]
        .as_object_mut()
        .unwrap()
        .insert("awards".to_owned(), base_tuple[4].clone());
    assert!(read_canonical_lines(&serde_json::to_vec(&tampered_awards).unwrap()).is_err());

    let mut tampered_grid = canonical.clone();
    tampered_grid[6][0][1]
        .as_object_mut()
        .unwrap()
        .insert("gridEffects".to_owned(), base_tuple[6].clone());
    assert!(read_canonical_lines(&serde_json::to_vec(&tampered_grid).unwrap()).is_err());

    // And test redundant `"gridEffects": null` when base has no gridEffects.
    let no_grid_draft = composed_6x4_ways_draft();
    let resolved_ng = resolve_lines(&no_grid_draft.to_string()).unwrap();
    let mut tampered_null_grid: Value =
        serde_json::from_slice(resolved_ng.canonical_math()).unwrap();
    tampered_null_grid[6][0][1]
        .as_object_mut()
        .unwrap()
        .insert("gridEffects".to_owned(), Value::Null);
    assert!(read_canonical_lines(&serde_json::to_vec(&tampered_null_grid).unwrap()).is_err());
}

#[test]
fn v8_validation_rejects_invalid_dimensions_rules_and_features() {
    let base_draft = composed_5x3_draft();

    // 1. Invalid dimensions (0x3, 9x3, 8x9) rejected; 8x8 accepted.
    for dims in [
        json!({ "reels": 0, "rows": 3 }),
        json!({ "reels": 9, "rows": 3 }),
        json!({ "reels": 8, "rows": 9 }),
    ] {
        let mut d = base_draft.clone();
        d["dimensions"] = dims;
        assert!(resolve_lines(&d.to_string()).is_err());
    }

    // 2. Mode-local winRules.layout rejected in v8.
    let mut d = base_draft.clone();
    d["modes"][0]["winRules"]["layout"] = json!({ "heights": [3, 3, 3, 3, 3], "inactive": [] });
    assert!(resolve_lines(&d.to_string()).is_err());

    // 3. Base mode feature-scoped hold rejected.
    let mut d = base_draft.clone();
    d["modes"][0]["gridEffects"]["actions"][0]["scope"] = json!("feature");
    assert!(resolve_lines(&d.to_string()).is_err());

    // 4. Base mode Lock action rejected.
    let mut d = base_draft.clone();
    d["modes"][0]["gridEffects"]["actions"] = json!([{
        "id": "bad-lock",
        "kind": "lock",
        "select": { "kind": "symbol", "id": "coin" },
        "values": [["1000000", 1]]
    }]);
    assert!(resolve_lines(&d.to_string()).is_err());

    // 5. Lock action in Additive feature rejected.
    let mut d = base_draft.clone();
    d["modes"][1]["gridEffects"] = json!({
        "repeat": "none",
        "limit": 0,
        "actions": [{
            "id": "bad-fs-lock",
            "kind": "lock",
            "select": { "kind": "symbol", "id": "star" },
            "values": [["1000000", 1]]
        }]
    });
    assert!(resolve_lines(&d.to_string()).is_err());

    // 6. Reset feature with 0 locks, 2 trigger locks, extra lock on another symbol, or non-symbol lock rejected.
    let mut d = base_draft.clone();
    d["modes"][2]["gridEffects"] = Value::Null;
    assert!(resolve_lines(&d.to_string()).is_err());

    let mut d = base_draft.clone();
    d["modes"][2]["gridEffects"]["actions"] = json!([
        { "id": "l1", "kind": "lock", "select": { "kind": "symbol", "id": "coin" }, "values": [["1000000", 1]] },
        { "id": "l2", "kind": "lock", "select": { "kind": "symbol", "id": "coin" }, "values": [["2000000", 1]] }
    ]);
    assert!(resolve_lines(&d.to_string()).is_err());

    let mut d = base_draft.clone();
    d["modes"][2]["gridEffects"]["actions"] = json!([
        { "id": "l1", "kind": "lock", "select": { "kind": "symbol", "id": "coin" }, "values": [["1000000", 1]] },
        { "id": "l2", "kind": "lock", "select": { "kind": "symbol", "id": "a" }, "values": [["2000000", 1]] }
    ]);
    assert!(resolve_lines(&d.to_string()).is_err());

    let mut d = base_draft.clone();
    d["modes"][2]["gridEffects"]["actions"] = json!([
        { "id": "l1", "kind": "lock", "select": { "kind": "all" }, "values": [["1000000", 1]] }
    ]);
    assert!(resolve_lines(&d.to_string()).is_err());

    // 6b. Lock accepts explicit scope: "feature" (same canonical hash) and rejects scope: "spin".
    let mut d = base_draft.clone();
    d["modes"][2]["gridEffects"]["actions"][0]["scope"] = json!("feature");
    let resolved_explicit_lock =
        resolve_lines(&d.to_string()).expect("lock scope: feature accepted");
    assert_eq!(
        resolved_explicit_lock.math_hash(),
        resolve_lines(&base_draft.to_string()).unwrap().math_hash()
    );

    let mut d = base_draft.clone();
    d["modes"][2]["gridEffects"]["actions"][0]["scope"] = json!("spin");
    assert!(resolve_lines(&d.to_string()).is_err());

    // 6c. Null rejected for features, fullGridBonus, and action scope (matching TypeScript).
    let mut d = base_draft.clone();
    d["features"] = Value::Null;
    assert!(resolve_lines(&d.to_string()).is_err());

    let mut d = base_draft.clone();
    d["features"][1]["behavior"]["fullGridBonus"] = Value::Null;
    assert!(resolve_lines(&d.to_string()).is_err());

    let mut d = base_draft.clone();
    d["modes"][0]["gridEffects"]["actions"][0]["scope"] = Value::Null;
    assert!(resolve_lines(&d.to_string()).is_err());

    // 7. carryTriggerHolds + accumulated rejected.
    let mut d = base_draft.clone();
    d["features"][1]["trigger"]["timing"] = json!("accumulated");
    assert!(resolve_lines(&d.to_string()).is_err());

    // 8. Settled timing conflicts with collect/remove (Symbol==trigger, All, Random, active Position).
    for sel in [
        json!({ "kind": "symbol", "id": "star" }),
        json!({ "kind": "all" }),
        json!({ "kind": "random" }),
        json!({ "kind": "position", "column": 0, "row": 0 }),
    ] {
        let mut d = base_draft.clone();
        d["modes"][0]["gridEffects"]["actions"] = json!([{
            "id": "rm",
            "kind": "remove",
            "select": sel
        }]);
        assert!(resolve_lines(&d.to_string()).is_err());
    }
    // Collecting a DIFFERENT symbol under settled timing IS allowed.
    let mut d = base_draft.clone();
    d["modes"][0]["gridEffects"]["actions"] = json!([{
        "id": "collect-a",
        "kind": "collect",
        "select": { "kind": "symbol", "id": "a" },
        "values": [["1000000", 1]]
    }]);
    assert!(resolve_lines(&d.to_string()).is_ok());

    // 9. stepOn: "spin" with resetPerSpin: true rejected.
    let mut d = base_draft.clone();
    d["features"][0]["behavior"]["multiplier"]["resetPerSpin"] = json!(true);
    assert!(resolve_lines(&d.to_string()).is_err());

    // 10. Unused refill with repeat: "none" rejected.
    let mut d = base_draft.clone();
    d["modes"][2]["gridEffects"]["refill"] = json!([["a", 1]]);
    assert!(resolve_lines(&d.to_string()).is_err());

    // 11. Reserved action ID "carry-lock" rejected.
    let mut d = base_draft.clone();
    d["modes"][2]["gridEffects"]["actions"][0]["id"] = json!("carry-lock");
    assert!(resolve_lines(&d.to_string()).is_err());

    // 12. Stack::Product checked u128 overflow on 6x4 grid does not panic and rejects cleanly.
    let mut d6 = composed_6x4_ways_draft();
    d6["modes"][0]["winRules"]["multipliers"] =
        json!([{ "symbolId": "w", "factor": 16, "scope": "grid" }]);
    assert!(resolve_lines(&d6.to_string()).is_err());

    // 13. Base-only v8 (no features, no gridEffects) has is_multi_spin() == false, and is
    // rejected cleanly by enumerate_round_awards, natural_support, and evaluate_scenario.
    let base_only = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "base-only-v8",
        "modeId": "base",
        "modes": [{
            "id": "base",
            "symbols": ["a"],
            "strips": [["a"], ["a"], ["a"], ["a"], ["a"]],
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": [{ "symbolId": "a", "count": 3, "amount": ["1"], "quantize": "exact" }],
            "winRules": base_win_rules()
        }]
    });
    let r_base = resolve_lines(&base_only.to_string()).unwrap();
    assert!(!r_base.is_multi_spin());
    assert_eq!(
        enumerate_round_awards(&r_base, None, 1_000_000).err(),
        Some(EnumerationError::UnsupportedEvaluator)
    );
    let support = inspect_support(&r_base, Amount(10_000_000), 1_000_000, &[], 0).unwrap();
    assert_eq!(support.natural(), &NaturalSupport::Seeded);
    assert_eq!(support.identity().rules().step_limit, MAX_STEPS_V8);
    assert!(evaluate_scenario(&r_base, [["a"; 3]; 5]).is_err());
}

#[test]
fn v8_exact_ways_parity_matches_v6_across_all_edge_cases() {
    // Fixture 1: `highest-per-path`, symbols A and B, with one shared way made only of wilds.
    // v6 pays 3_000_000 (NOT 4_000_000) because the shared wild-only way pays once.
    {
        let wr = json!({
            "between": "sum",
            "stack": "highest",
            "wilds": [{ "symbolId": "w", "excludes": [], "ownPay": false }],
            "multipliers": [],
            "rules": [{
                "id": "ways",
                "kind": "ways",
                "direction": "left-to-right",
                "minimum": 3,
                "priority": 10,
                "exclusive": false,
                "overlap": true,
                "within": "highest-per-path",
                "symbols": ["a", "b"],
                "awards": [{ "count": 3, "amount": "1000000" }]
            }]
        });
        // Reel 0: [w, a, b], Reel 1: [w, x, x], Reel 2: [w, x, x]
        // A ways: [w,w,w] + [a,w,w] = 2 ways; B ways: [w,w,w] + [b,w,w] = 2 ways.
        // Shared [w,w,w] counts once => 3 ways total = 3_000_000.
        let grid = [
            ["w", "a", "b"],
            ["w", "x", "x"],
            ["w", "x", "x"],
            ["x", "x", "x"],
            ["x", "x", "x"],
        ];
        let (v6, v8) = evaluate_v6_vs_v8(wr, &["a", "b", "w", "x"], vec![], vec![], &grid);
        assert_eq!(total(&v6), 3_000_000);
        assert_eq!(total(&v8), 3_000_000);
        assert_eq!(accepted_cells(&v6), accepted_cells(&v8));
    }

    // Fixture 2: Earlier `overlap: false` rule takes cell [0,0], then Ways with `overlap: true`.
    // v6 rejects only the ways touching [0,0] and pays 1_000_001 (NOT 1).
    {
        let wr = json!({
            "between": "sum",
            "stack": "highest",
            "wilds": [],
            "multipliers": [],
            "rules": [
                {
                    "id": "blocker",
                    "kind": "pattern",
                    "direction": "left-to-right",
                    "minimum": 1,
                    "priority": 20,
                    "exclusive": false,
                    "overlap": false,
                    "within": "highest",
                    "symbols": ["a"],
                    "patterns": [[[0, 0]]],
                    "awards": [{ "count": 1, "amount": "1" }]
                },
                {
                    "id": "ways",
                    "kind": "ways",
                    "direction": "left-to-right",
                    "minimum": 3,
                    "priority": 10,
                    "exclusive": false,
                    "overlap": true,
                    "within": "sum",
                    "symbols": ["a"],
                    "awards": [{ "count": 3, "amount": "1000000" }]
                }
            ]
        });
        let grid = [
            ["a", "a", "x"],
            ["a", "x", "x"],
            ["a", "x", "x"],
            ["x", "x", "x"],
            ["x", "x", "x"],
        ];
        let (v6, v8) = evaluate_v6_vs_v8(wr, &["a", "x"], vec![], vec![], &grid);
        assert_eq!(total(&v6), 1_000_001);
        assert_eq!(total(&v8), 1_000_001);
        assert_eq!(accepted_cells(&v6), accepted_cells(&v8));
    }

    // Fixture 3a: `within: highest` + `stack: highest` tied ways pick lexicographically first way
    // `[0,0],[1,1],[2,0]` (NOT `[0,1],[1,1],[2,0]`).
    {
        let wr = json!({
            "between": "sum",
            "stack": "highest",
            "wilds": [{ "symbolId": "w", "excludes": [], "ownPay": false }],
            "multipliers": [{ "symbolId": "w", "factor": 2, "scope": "match" }],
            "rules": [{
                "id": "ways",
                "kind": "ways",
                "direction": "left-to-right",
                "minimum": 3,
                "priority": 10,
                "exclusive": false,
                "overlap": true,
                "within": "highest",
                "symbols": ["a"],
                "awards": [{ "count": 3, "amount": "1000000" }]
            }]
        });
        // Reel 0: [a, w, x], Reel 1: [x, w, x], Reel 2: [a, x, x].
        // Both [0,0],[1,1],[2,0] and [0,1],[1,1],[2,0] achieve max factor 2x => pick [0,0],[1,1],[2,0].
        let grid = [
            ["a", "w", "x"],
            ["x", "w", "x"],
            ["a", "x", "x"],
            ["x", "x", "x"],
            ["x", "x", "x"],
        ];
        let (v6, v8) = evaluate_v6_vs_v8(wr, &["a", "w", "x"], vec![], vec![], &grid);
        assert_eq!(total(&v6), 2_000_000);
        assert_eq!(total(&v8), 2_000_000);
        let expected_cells: BTreeSet<[usize; 2]> = [[0, 0], [1, 1], [2, 0]].into_iter().collect();
        assert_eq!(accepted_cells(&v6), expected_cells);
        assert_eq!(accepted_cells(&v8), expected_cells);
    }

    // Fixture 3b: `within: highest` + `stack: highest` with Grid-scoped multiplier dominating cell
    // multipliers -> must pick lowest matching row on every reel.
    {
        let wr = json!({
            "between": "sum",
            "stack": "highest",
            "wilds": [{ "symbolId": "w", "excludes": [], "ownPay": false }],
            "multipliers": [
                { "symbolId": "w", "factor": 2, "scope": "match" },
                { "symbolId": "g", "factor": 5, "scope": "grid" }
            ],
            "rules": [{
                "id": "ways",
                "kind": "ways",
                "direction": "left-to-right",
                "minimum": 3,
                "priority": 10,
                "exclusive": false,
                "overlap": true,
                "within": "highest",
                "symbols": ["a"],
                "awards": [{ "count": 3, "amount": "1000000" }]
            }]
        });
        let grid = [
            ["a", "w", "x"],
            ["a", "w", "x"],
            ["a", "w", "x"],
            ["g", "x", "x"],
            ["x", "x", "x"],
        ];
        let (v6, v8) = evaluate_v6_vs_v8(wr, &["a", "g", "w", "x"], vec![], vec![], &grid);
        assert_eq!(total(&v6), 5_000_000);
        assert_eq!(total(&v8), 5_000_000);
        let expected_cells: BTreeSet<[usize; 2]> = [[0, 0], [1, 0], [2, 0]].into_iter().collect();
        assert_eq!(accepted_cells(&v6), expected_cells);
        assert_eq!(accepted_cells(&v8), expected_cells);
    }

    // Fixture 3c: Right-to-left `within: highest` + `stack: highest` tie-break keeps traversal
    // order (matching v6's `[4,0],[3,0],[2,1]`, NOT ascending-reel `[2,0],[3,2],[4,0]`).
    {
        let wr = json!({
            "between": "sum",
            "stack": "highest",
            "wilds": [{ "symbolId": "w", "excludes": [], "ownPay": false }],
            "multipliers": [{ "symbolId": "w", "factor": 2, "scope": "match" }],
            "rules": [{
                "id": "ways",
                "kind": "ways",
                "direction": "right-to-left",
                "minimum": 3,
                "priority": 10,
                "exclusive": false,
                "overlap": true,
                "within": "highest",
                "symbols": ["a"],
                "awards": [{ "count": 3, "amount": "1000000" }]
            }]
        });
        // Reel 4: [a, x, x], Reel 3: [a, x, w], Reel 2: [a, w, x].
        // R->L traversal picks [4,0], then [3,0] (since reel 2 still has 2x at [2,1]), then [2,1].
        let grid = [
            ["x", "x", "x"],
            ["x", "x", "x"],
            ["a", "w", "x"],
            ["a", "x", "w"],
            ["a", "x", "x"],
        ];
        let (v6, v8) = evaluate_v6_vs_v8(wr, &["a", "w", "x"], vec![], vec![], &grid);
        assert_eq!(total(&v6), 2_000_000);
        assert_eq!(total(&v8), 2_000_000);
        let expected_cells: BTreeSet<[usize; 2]> = [[2, 1], [3, 0], [4, 0]].into_iter().collect();
        assert_eq!(accepted_cells(&v6), expected_cells);
        assert_eq!(accepted_cells(&v8), expected_cells);
    }

    // Exhaustive differential sweep across stack x within x direction x scope on rich grids.
    let grids = [
        [
            ["a", "w", "b"],
            ["w", "a", "g"],
            ["b", "w", "a"],
            ["a", "b", "w"],
            ["w", "a", "b"],
        ],
        [
            ["w", "a", "x"],
            ["b", "w", "a"],
            ["w", "x", "b"],
            ["g", "a", "w"],
            ["a", "w", "x"],
        ],
    ];
    for stack in ["highest", "additive-bonus", "product"] {
        for within in ["sum", "highest", "highest-per-path"] {
            for direction in ["left-to-right", "right-to-left", "both"] {
                for scope in ["match", "substitution"] {
                    let wr = json!({
                        "between": "sum",
                        "stack": stack,
                        "wilds": [{ "symbolId": "w", "excludes": ["g", "x"], "ownPay": false }],
                        "multipliers": [
                            { "symbolId": "w", "factor": 2, "scope": scope },
                            { "symbolId": "g", "factor": 3, "scope": "grid" }
                        ],
                        "rules": [{
                            "id": "ways",
                            "kind": "ways",
                            "direction": direction,
                            "minimum": 3,
                            "priority": 10,
                            "exclusive": false,
                            "overlap": true,
                            "within": within,
                            "symbols": ["a", "b"],
                            "awards": [
                                { "count": 3, "amount": "100000" },
                                { "count": 4, "amount": "250000" },
                                { "count": 5, "amount": "1000000" }
                            ]
                        }]
                    });
                    for grid in &grids {
                        let (v6, v8) = evaluate_v6_vs_v8(
                            wr.clone(),
                            &["a", "b", "g", "w", "x"],
                            vec![],
                            vec![],
                            grid,
                        );
                        assert_eq!(
                            total(&v6),
                            total(&v8),
                            "payout mismatch for stack={stack} within={within} dir={direction} scope={scope}"
                        );
                        assert_eq!(
                            accepted_cells(&v6),
                            accepted_cells(&v8),
                            "cell union mismatch for stack={stack} within={within} dir={direction} scope={scope}"
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn v8_non_5x3_6x4_and_8x8_resolve_and_evaluate() {
    // 6x4 full grid with 4^6 = 4096 Ways (> MAX_CANDIDATES = 4000) resolves & collapses to 1 candidate!
    let full_6x4 = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "full-6x4",
        "modeId": "base",
        "dimensions": { "reels": 6, "rows": 4 },
        "modes": [{
            "id": "base",
            "symbols": ["a", "b", "w"],
            "strips": [["a"], ["a"], ["a"], ["a"], ["a"], ["a"]],
            "lines": [{ "id": "bottom", "rows": [3, 3, 3, 3, 3, 3] }],
            "awards": [{ "symbolId": "a", "count": 6, "amount": ["10"], "quantize": "exact" }],
            "winRules": {
                "between": "sum",
                "stack": "product",
                "wilds": [{ "symbolId": "w", "excludes": [], "ownPay": false }],
                "multipliers": [{ "symbolId": "w", "factor": 2, "scope": "match" }],
                "rules": [
                    {
                        "id": "ways",
                        "kind": "ways",
                        "direction": "left-to-right",
                        "minimum": 3,
                        "priority": 20,
                        "exclusive": false,
                        "overlap": true,
                        "within": "sum",
                        "symbols": ["a"],
                        "awards": [{ "count": 6, "amount": "1000" }]
                    },
                    {
                        "id": "line",
                        "kind": "line",
                        "direction": "left-to-right",
                        "minimum": 3,
                        "priority": 10,
                        "exclusive": false,
                        "overlap": true,
                        "within": "highest-per-path",
                        "symbols": ["a"],
                        "awards": []
                    }
                ]
            }
        }]
    });
    let resolved = resolve_lines(&full_6x4.to_string()).expect("6x4 full Ways should resolve");
    let composed = resolved.composed().unwrap();
    assert_eq!(composed.dimensions, GridDimensions { reels: 6, rows: 4 });
    // Grid filled with "a" except cell [5,3] = "w" (2x match multiplier on cell bit 23 > u16!).
    let mut grid = vec![vec![Some("a"); 4]; 6];
    grid[5][3] = Some("w");
    let cands = composed.base.win_rules.evaluate_composed(
        &composed.base.lines,
        &composed.base.awards,
        composed.dimensions,
        composed.layout.as_ref(),
        &grid,
    );
    let ways_cand = cands
        .iter()
        .find(|c| c.rule_id == "ways" && c.accepted())
        .unwrap();
    let ways_json = serde_json::to_value(ways_cand).unwrap();
    assert_eq!(ways_cand.ways, Some(4096));
    assert_eq!(ways_json["ways"], 4096);
    // Reel 5 has 3x "a" (1x) + 1x "w" (2x) => sum = 5, other 5 reels sum = 4 each => 4^5 * 5 = 5120.
    assert_eq!(ways_json["multiplier"], "5120");
    assert_eq!(ways_cand.amount.0, 5_120_000);
    // Bottom payline [3,3,3,3,3,3] hits cell [5,3] = "w" (2x) => 10_000_000 * 2 = 20_000_000.
    let line_cand = cands
        .iter()
        .find(|c| c.rule_id == "line" && c.accepted())
        .unwrap();
    assert_eq!(line_cand.amount.0, 20_000_000);

    // 8x8 grid (64 cells, testing bit 63 in u64 mask!) resolves & evaluates cell [7, 7].
    let grid_8x8 = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "grid-8x8",
        "modeId": "base",
        "dimensions": { "reels": 8, "rows": 8 },
        "modes": [{
            "id": "base",
            "symbols": ["a"],
            "strips": [["a"], ["a"], ["a"], ["a"], ["a"], ["a"], ["a"], ["a"]],
            "lines": [],
            "awards": [],
            "winRules": {
                "between": "sum",
                "stack": "highest",
                "wilds": [],
                "multipliers": [],
                "rules": [{
                    "id": "corner",
                    "kind": "pattern",
                    "direction": "left-to-right",
                    "minimum": 2,
                    "priority": 10,
                    "exclusive": false,
                    "overlap": true,
                    "within": "highest",
                    "symbols": ["a"],
                    "patterns": [[[0, 0], [7, 7]]],
                    "awards": [{ "count": 2, "amount": "5000000" }]
                }]
            }
        }]
    });
    let r8 = resolve_lines(&grid_8x8.to_string()).expect("8x8 grid should resolve");
    let c8 = r8.composed().unwrap();
    let g8 = vec![vec![Some("a"); 8]; 8];
    let cands8 = c8.base.win_rules.evaluate_composed(
        &c8.base.lines,
        &c8.base.awards,
        c8.dimensions,
        c8.layout.as_ref(),
        &g8,
    );
    assert_eq!(total(&cands8), 5_000_000);
}

#[test]
fn v8_accepts_drafts_above_256kib_while_v1_rejects_them() {
    // Build a ~300 KiB draft using long strips (up to 4096 stops per reel) — valid in v8, rejected in v1.
    let long_strip: Vec<String> = (0..4096)
        .map(|i| format!("sym_{:02}_{:04}", i % 10, i % 10))
        .collect();
    let symbols: Vec<String> = (0..10).map(|i| format!("sym_{i:02}_{i:04}")).collect();
    let mut strips = Vec::new();
    for _ in 0..5 {
        strips.push(long_strip.clone());
    }
    let v8_large = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "large-v8",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "modes": [{
            "id": "base",
            "symbols": symbols,
            "strips": strips,
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": [{ "symbolId": "sym_00_0000", "count": 3, "amount": ["1"], "quantize": "exact" }],
            "winRules": base_win_rules()
        }]
    })
    .to_string();
    assert!(
        v8_large.len() > 256 * 1024,
        "test draft must exceed 256 KiB"
    );
    let resolved = resolve_lines(&v8_large).expect("v8 should accept >256 KiB draft up to 1 MiB");
    let reopened =
        read_canonical_lines(resolved.canonical_math()).expect("reopen >256 KiB v8 math");
    assert_eq!(reopened.math_hash(), resolved.math_hash());

    let v1_large = json!({
        "version": 1,
        "evaluatorVersion": 1,
        "streamVersion": 1,
        "id": "large-v1",
        "modeId": "base",
        "modes": [{
            "id": "base",
            "symbols": symbols,
            "strips": strips,
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": [{ "symbolId": "sym_00_0000", "count": 3, "amount": "1" }]
        }]
    })
    .to_string();
    assert!(v1_large.len() > 256 * 1024);
    assert!(
        resolve_lines(&v1_large).is_err(),
        "v1 must preserve its 256 KiB byte limit"
    );
}

#[test]
fn v8_pins_shared_rust_ts_parity_vectors() {
    let r5 = resolve_lines(&composed_5x3_draft().to_string()).unwrap();
    let r6 = resolve_lines(&composed_6x4_ways_draft().to_string()).unwrap();
    assert_eq!(
        r5.math_hash(),
        "deff994b9ea37041ce88420b449ec6b6bf7d30636205cb76f8e240bf502df7fe"
    );
    assert_eq!(
        r6.math_hash(),
        "40dc2e7c90f8c6a0f162eab957e528afec00ff33779454304b7a84e4b0d118b0"
    );
}

#[test]
fn pay_once_wire_validation_and_hand_checked_18_unit_example() {
    let make_pay_once_draft = |reels: usize,
                               rows: usize,
                               layout: Option<Value>,
                               rules: Value,
                               grid_effects: Option<Value>| {
        let mut base = json!({
            "id": "base",
            "symbols": ["A", "B", "X"],
            "independentWeights": [["A", 1], ["B", 1], ["X", 1]],
            "lines": [],
            "awards": [],
            "winRules": {
                "between": "sum",
                "stack": "highest",
                "wilds": [],
                "multipliers": [],
                "rules": rules
            }
        });
        if let Some(ge) = grid_effects {
            base["gridEffects"] = ge;
        }
        let mut doc = json!({
            "version": 1,
            "evaluatorVersion": COMPOSED_VERSION,
            "streamVersion": 1,
            "id": "pay-once-hand-check",
            "modeId": "base",
            "dimensions": { "reels": reels, "rows": rows },
            "modes": [base]
        });
        if let Some(l) = layout {
            doc["layout"] = l;
        }
        doc
    };

    let valid_rules = json!([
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
    ]);

    let valid_ge = json!({
        "repeat": "cascade",
        "limit": 32,
        "untilNoWin": true,
        "refill": [["A", 1], ["B", 1], ["X", 2]],
        "actions": []
    });

    // Masked 5x3 grid: heights [3, 2, 3, 1, 1] -> AAB | AB | AAB | B | A
    let masked_layout = json!({
        "heights": [3, 2, 3, 1, 1],
        "inactive": []
    });

    let draft = make_pay_once_draft(
        5,
        3,
        Some(masked_layout),
        valid_rules.clone(),
        Some(valid_ge),
    );
    let resolved = resolve_lines(&draft.to_string()).expect("valid payOnce + untilNoWin draft");
    let reopened =
        read_canonical_lines(resolved.canonical_math()).expect("reopen canonical payOnce math");
    assert_eq!(reopened.math_hash(), resolved.math_hash());

    // Exact Rust <-> TypeScript masked 5x3 mathHash parity pinned to the shared golden draft.
    let golden_masked = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "sdk-v8-pay-once-until-no-win",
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
                ["A", "B", "X", "X"],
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
                "rules": valid_rules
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
    let golden_resolved =
        resolve_lines(&golden_masked.to_string()).expect("golden masked payOnce draft");
    assert_eq!(
        golden_resolved.math_hash(),
        "2e36b1cf7e0016dfe66fd1fdc996934f236c0d3359e4fcc720f8d9f708d91400"
    );

    let comp = resolved.composed().unwrap();
    let grid: Vec<Vec<Option<&str>>> = vec![
        vec![Some("A"), Some("A"), Some("B")],
        vec![Some("A"), Some("B"), None],
        vec![Some("A"), Some("A"), Some("B")],
        vec![Some("B"), None, None],
        vec![Some("A"), None, None],
    ];
    let candidates = comp.base.win_rules.evaluate_composed(
        &comp.base.lines,
        &comp.base.awards,
        comp.dimensions,
        comp.layout.as_ref(),
        &grid,
    );
    let accepted: Vec<&Candidate> = candidates.iter().filter(|c| c.accepted()).collect();
    assert_eq!(accepted.len(), 2, "both A and B win simultaneously");
    assert_eq!(total(&candidates), 18_000_000, "7 + 11 = 18 units");
    for cand in &accepted {
        assert_eq!(cand.ways, None, "payOnce must omit path count");
    }
    let cand_a = accepted.iter().find(|c| c.symbol_id == "A").unwrap();
    assert_eq!(cand_a.amount, Amount(7_000_000));
    assert_eq!(
        cand_a.positions,
        vec![[0, 0], [0, 1], [1, 0], [2, 0], [2, 1]],
        "five A cells removed; last A on reel 4 survives"
    );
    let cand_b = accepted.iter().find(|c| c.symbol_id == "B").unwrap();
    assert_eq!(cand_b.amount, Amount(11_000_000));
    assert_eq!(
        cand_b.positions,
        vec![[0, 2], [1, 1], [2, 2], [3, 0]],
        "four B cells removed"
    );
    let removed_union: BTreeSet<[usize; 2]> = accepted
        .iter()
        .flat_map(|c| c.positions.iter().copied())
        .collect();
    assert_eq!(removed_union.len(), 9, "5 A + 4 B = 9 removed cells");
    assert!(
        !removed_union.contains(&[4, 0]),
        "last A on reel 4 survives"
    );

    // Longer run takes ONLY its own rate even when lower (A: 3->7, 4->5)
    let four_a_grid: Vec<Vec<Option<&str>>> = vec![
        vec![Some("A"), Some("X"), Some("X")],
        vec![Some("A"), Some("X"), None],
        vec![Some("A"), Some("X"), Some("X")],
        vec![Some("A"), None, None],
        vec![Some("X"), None, None],
    ];
    let four_a = comp.base.win_rules.evaluate_composed(
        &comp.base.lines,
        &comp.base.awards,
        comp.dimensions,
        comp.layout.as_ref(),
        &four_a_grid,
    );
    assert_eq!(
        total(&four_a),
        5_000_000,
        "4-reel A pays exact span-4 rate 5, not 7"
    );

    // Missing first reel -> 0
    let missing_first: Vec<Vec<Option<&str>>> = vec![
        vec![Some("X"), Some("X"), Some("X")],
        vec![Some("A"), Some("A"), None],
        vec![Some("A"), Some("A"), Some("A")],
        vec![Some("A"), None, None],
        vec![Some("A"), None, None],
    ];
    assert_eq!(
        total(&comp.base.win_rules.evaluate_composed(
            &comp.base.lines,
            &comp.base.awards,
            comp.dimensions,
            comp.layout.as_ref(),
            &missing_first,
        )),
        0
    );

    // Two reels -> 0
    let two_reels: Vec<Vec<Option<&str>>> = vec![
        vec![Some("A"), Some("A"), Some("A")],
        vec![Some("A"), Some("A"), None],
        vec![Some("X"), Some("X"), Some("X")],
        vec![Some("A"), None, None],
        vec![Some("A"), None, None],
    ];
    assert_eq!(
        total(&comp.base.win_rules.evaluate_composed(
            &comp.base.lines,
            &comp.base.awards,
            comp.dimensions,
            comp.layout.as_ref(),
            &two_reels,
        )),
        0
    );

    // Validation rejections:
    // 1. Reels < 3
    let two_reel_draft = make_pay_once_draft(
        2,
        3,
        None,
        json!([{
            "id": "pay-a",
            "kind": "ways",
            "direction": "left-to-right",
            "minimum": 2,
            "priority": 10,
            "exclusive": false,
            "overlap": true,
            "within": "sum",
            "symbols": ["A"],
            "awards": [{ "count": 2, "amount": "1000000" }],
            "payOnce": true
        }]),
        None,
    );
    assert!(resolve_lines(&two_reel_draft.to_string()).is_err());

    // 2. Overlapping symbol groups across rules
    let overlap_syms = make_pay_once_draft(
        5,
        3,
        None,
        json!([
            {
                "id": "r1",
                "kind": "ways",
                "direction": "left-to-right",
                "minimum": 3,
                "priority": 20,
                "exclusive": false,
                "overlap": true,
                "within": "sum",
                "symbols": ["A", "B"],
                "awards": [
                    { "count": 3, "amount": "1000000" },
                    { "count": 4, "amount": "2000000" },
                    { "count": 5, "amount": "3000000" }
                ],
                "payOnce": true
            },
            {
                "id": "r2",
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
                    { "count": 4, "amount": "5000000" },
                    { "count": 5, "amount": "6000000" }
                ],
                "payOnce": true
            }
        ]),
        None,
    );
    assert!(resolve_lines(&overlap_syms.to_string()).is_err());

    // 3. Wilds rejected
    let mut with_wild = make_pay_once_draft(5, 3, None, valid_rules.clone(), None);
    with_wild["modes"][0]["winRules"]["wilds"] =
        json!([{ "symbolId": "X", "excludes": [], "ownPay": false }]);
    assert!(resolve_lines(&with_wild.to_string()).is_err());

    // 4. Multipliers rejected
    let mut with_mult = make_pay_once_draft(5, 3, None, valid_rules.clone(), None);
    with_mult["modes"][0]["winRules"]["multipliers"] =
        json!([{ "symbolId": "X", "factor": 2, "scope": "match" }]);
    assert!(resolve_lines(&with_mult.to_string()).is_err());

    // 5. Missing span award (only 3 and 5, missing 4)
    let missing_span = make_pay_once_draft(
        5,
        3,
        None,
        json!([{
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
                { "count": 3, "amount": "1000000" },
                { "count": 5, "amount": "3000000" }
            ],
            "payOnce": true
        }]),
        None,
    );
    assert!(resolve_lines(&missing_span.to_string()).is_err());

    // 6. untilNoWin with limit != 32 rejected
    let bad_limit = make_pay_once_draft(
        5,
        3,
        None,
        valid_rules.clone(),
        Some(json!({
            "repeat": "cascade",
            "limit": 8,
            "untilNoWin": true,
            "refill": [["A", 1], ["X", 1]],
            "actions": []
        })),
    );
    assert!(resolve_lines(&bad_limit.to_string()).is_err());

    // 7. untilNoWin with Hold action rejected
    let with_hold = make_pay_once_draft(
        5,
        3,
        None,
        valid_rules,
        Some(json!({
            "repeat": "cascade",
            "limit": 32,
            "untilNoWin": true,
            "refill": [["A", 1], ["X", 1]],
            "actions": [{
                "id": "h",
                "kind": "hold",
                "select": { "kind": "symbol", "id": "A" }
            }]
        })),
    );
    assert!(resolve_lines(&with_hold.to_string()).is_err());

    // 8. untilNoWin without payOnce rejected
    let non_pay_once_until = make_pay_once_draft(
        5,
        3,
        None,
        json!([{
            "id": "ordinary-ways",
            "kind": "ways",
            "direction": "left-to-right",
            "minimum": 3,
            "priority": 10,
            "exclusive": false,
            "overlap": true,
            "within": "sum",
            "symbols": ["A"],
            "awards": [{ "count": 3, "amount": "1000000" }]
        }]),
        Some(json!({
            "repeat": "cascade",
            "limit": 32,
            "untilNoWin": true,
            "refill": [["A", 1], ["X", 1]],
            "actions": []
        })),
    );
    assert!(resolve_lines(&non_pay_once_until.to_string()).is_err());

    // 9. Child mode inheritance, override, and revert for payOnce + untilNoWin:
    let mut with_child = draft.clone();
    with_child["modes"].as_array_mut().unwrap().push(json!({
        "id": "bonus",
        "parent": "base"
    }));
    with_child["features"] = json!([{
        "modeId": "bonus",
        "priority": 10,
        "trigger": {
            "symbolId": "X",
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
    }]);
    // Inheriting both payOnce and untilNoWin from base succeeds.
    let inherited = resolve_lines(&with_child.to_string())
        .expect("child inheriting both payOnce and untilNoWin should resolve");
    assert!(inherited.has_until_no_win());

    // Child overriding winRules to non-payOnce while still inheriting untilNoWin must fail.
    let mut bad_override = with_child.clone();
    bad_override["modes"][1]["winRules"] = json!({
        "between": "sum",
        "stack": "highest",
        "wilds": [],
        "multipliers": [],
        "rules": [{
            "id": "ordinary-ways",
            "kind": "ways",
            "direction": "left-to-right",
            "minimum": 3,
            "priority": 10,
            "exclusive": false,
            "overlap": true,
            "within": "sum",
            "symbols": ["A"],
            "awards": [{ "count": 3, "amount": "1000000" }]
        }]
    });
    assert!(
        resolve_lines(&bad_override.to_string()).is_err(),
        "child overriding winRules to non-payOnce while inheriting untilNoWin must be rejected"
    );

    // Child overriding both winRules (non-payOnce) and gridEffects (ordinary cascade limit 4) succeeds.
    let mut valid_override = bad_override;
    valid_override["modes"][1]["gridEffects"] = json!({
        "repeat": "cascade",
        "limit": 4,
        "refill": [["A", 1], ["X", 1]],
        "actions": []
    });
    let overridden = resolve_lines(&valid_override.to_string())
        .expect("child overriding both winRules and gridEffects should resolve");
    assert_ne!(overridden.math_hash(), inherited.math_hash());

    // Reverting child overrides restores exact inherited mathHash.
    let reverted = resolve_lines(&with_child.to_string()).unwrap();
    assert_eq!(reverted.math_hash(), inherited.math_hash());
}

#[test]
fn cascade_multipliers_stay_with_the_base_spin_and_leave_other_bytes_unchanged() {
    let mut draft = composed_5x3_draft();
    // Free Spins inherits the base Grid Effects instead of disabling them.
    draft["modes"][1]
        .as_object_mut()
        .unwrap()
        .remove("gridEffects");
    let plain = resolve_lines(&draft.to_string()).unwrap();

    let mut listed = draft.clone();
    listed["modes"][0]["gridEffects"]["cascadeMultipliers"] = json!([1, 2, 3, 5]);
    let listed = resolve_lines(&listed.to_string()).expect("base list is allowed");
    assert_ne!(listed.math_hash(), plain.math_hash());

    let canonical: Value = serde_json::from_slice(listed.canonical_math()).unwrap();
    let inner = &canonical[1];
    assert_eq!(inner[5][6]["cascadeMultipliers"], json!([1, 2, 3, 5]));
    // The inheriting feature takes the settings without the list, so it has no
    // Grid Effects override of its own.
    assert!(inner[6][0][1].get("gridEffects").is_none());
    let reopened = read_canonical_lines(listed.canonical_math()).unwrap();
    assert_eq!(reopened.canonical_math(), listed.canonical_math());

    // A detached feature copy that still carries the base settings elides too.
    let mut detached = draft.clone();
    detached["modes"][0]["gridEffects"]["cascadeMultipliers"] = json!([1, 2, 3, 5]);
    detached["modes"][1]["gridEffects"] = draft["modes"][0]["gridEffects"].clone();
    let detached = resolve_lines(&detached.to_string()).unwrap();
    assert_eq!(detached.math_hash(), listed.math_hash());

    // Draft-level settings are base settings too.
    let mut shared = draft.clone();
    let mut grid = shared["modes"][0]["gridEffects"].take();
    shared["modes"][0]
        .as_object_mut()
        .unwrap()
        .remove("gridEffects");
    grid["cascadeMultipliers"] = json!([1, 2, 3, 5]);
    shared["gridEffects"] = grid;
    assert_eq!(
        resolve_lines(&shared.to_string()).unwrap().math_hash(),
        listed.math_hash()
    );

    // An explicit child list is rejected.
    let mut child = draft.clone();
    child["modes"][1]["gridEffects"] = draft["modes"][0]["gridEffects"].clone();
    // Naming the field at all counts, even with an empty list.
    for list in [json!([2]), json!([])] {
        child["modes"][1]["gridEffects"]["cascadeMultipliers"] = list;
        assert!(resolve_lines(&child.to_string()).is_err());
    }

    // The canonical reader rejects an empty list on a real override too.
    let mut shorter = draft.clone();
    shorter["modes"][0]["gridEffects"]["cascadeMultipliers"] = json!([1, 2, 3, 5]);
    shorter["modes"][1]["gridEffects"] = draft["modes"][0]["gridEffects"].clone();
    shorter["modes"][1]["gridEffects"]["limit"] = json!(2);
    let shorter = resolve_lines(&shorter.to_string()).unwrap();
    let text = std::str::from_utf8(shorter.canonical_math()).unwrap();
    assert_eq!(text.matches(r#""limit":2,"#).count(), 1);
    let emptied = text.replace(r#""limit":2,"#, r#""limit":2,"cascadeMultipliers":[],"#);
    assert!(read_canonical_lines(emptied.as_bytes()).is_err());

    // The canonical reader rejects a child list and a redundant override.
    let plain_override = {
        let mut grid = inner[5][6].clone();
        grid.as_object_mut().unwrap().remove("cascadeMultipliers");
        grid
    };
    for grid in [inner[5][6].clone(), plain_override] {
        let mut tampered = canonical.clone();
        tampered[1][6][0][1]
            .as_object_mut()
            .unwrap()
            .insert("gridEffects".to_owned(), grid);
        assert!(read_canonical_lines(&serde_json::to_vec(&tampered).unwrap()).is_err());
    }
}

/// The base turns Grid Effects off, so only the detached Free Spins mode takes
/// the draft-level settings.
fn draft_only_a_feature_takes(grid: &Value) -> Value {
    let mut draft = composed_5x3_draft();
    draft["gridEffects"] = grid.clone();
    draft["modes"][0]["gridEffects"] = Value::Null;
    let base = draft["modes"][0].clone();
    let child = draft["modes"][1].as_object_mut().unwrap();
    child.remove("parent");
    child.remove("gridEffects");
    for section in ["symbols", "winRules", "lines"] {
        child.insert(section.to_owned(), base[section].clone());
    }
    draft
}

/// The same, taken from a parent of the base mode that the base overrides.
fn draft_only_a_feature_takes_from_a_base_parent(grid: &Value) -> Value {
    let mut draft = composed_5x3_draft();
    draft["modes"][0]["parent"] = json!("root");
    draft["modes"][0]["gridEffects"] = Value::Null;
    draft["modes"][1]["parent"] = json!("root");
    let base = draft["modes"][0].clone();
    let child = draft["modes"][1].as_object_mut().unwrap();
    child.remove("gridEffects");
    for section in ["symbols", "winRules", "lines"] {
        child.insert(section.to_owned(), base[section].clone());
    }
    draft["modes"]
        .as_array_mut()
        .unwrap()
        .push(json!({ "id": "root", "gridEffects": grid }));
    draft
}

#[test]
fn settings_a_feature_takes_over_are_checked_before_their_list_is_dropped() {
    let plain = composed_5x3_draft()["modes"][0]["gridEffects"].clone();
    for build in [
        draft_only_a_feature_takes,
        draft_only_a_feature_takes_from_a_base_parent,
    ] {
        let omitted = resolve_lines(&build(&plain).to_string()).expect("no list is valid");

        let mut listed = plain.clone();
        listed["cascadeMultipliers"] = json!([1, 2]);
        let listed = resolve_lines(&build(&listed).to_string()).expect("a valid list is dropped");
        assert_eq!(listed.math_hash(), omitted.math_hash());
        assert!(!listed.composed().unwrap().has_cascade_multipliers());
        assert!(
            listed
                .composed()
                .unwrap()
                .feature_modes
                .iter()
                .filter_map(|mode| mode.grid_effects.as_ref())
                .all(|grid| grid.cascade_multipliers().is_empty())
        );

        for list in [
            json!([]),
            json!([0, 1]),
            json!([2, 1]),
            json!([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]),
        ] {
            let mut grid = plain.clone();
            grid["cascadeMultipliers"] = list.clone();
            assert!(
                resolve_lines(&build(&grid).to_string()).is_err(),
                "list {list} must be rejected"
            );
        }

        let mut respin = plain.clone();
        respin["repeat"] = json!("respin");
        respin["cascadeMultipliers"] = json!([1, 2]);
        assert!(resolve_lines(&build(&respin).to_string()).is_err());
    }
}

/// Studio pins the same two hashes in `cascade-multipliers.test.ts`.
#[test]
fn cascade_multipliers_pin_shared_rust_ts_parity_vectors() {
    let win_rules = json!({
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
    });
    let base = json!({
        "id": "base",
        "symbols": ["A", "X"],
        "strips": [["A", "X"], ["A"], ["A"]],
        "lines": [],
        "awards": [],
        "winRules": win_rules,
        "gridEffects": {
            "repeat": "cascade",
            "limit": 4,
            "cascadeMultipliers": [1, 2, 3, 5],
            "refill": [["A", 1]],
            "actions": []
        }
    });
    let mut draft = json!({
        "version": 1,
        "evaluatorVersion": COMPOSED_VERSION,
        "streamVersion": 1,
        "id": "cascade-multiplier-vector",
        "modeId": "base",
        "dimensions": { "reels": 3, "rows": 1 },
        "modes": [base.clone()]
    });
    assert_eq!(
        resolve_lines(&draft.to_string()).unwrap().math_hash(),
        "b949298563533f60b04bb32c9f960bb6fbacd88afdc23659cd5e0865f364261d"
    );

    draft["modes"]
        .as_array_mut()
        .unwrap()
        .push(json!({ "id": "free", "parent": "base" }));
    draft["features"] = json!([{
        "modeId": "free",
        "priority": 1,
        "trigger": {
            "symbolId": "A",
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
    }]);
    assert_eq!(
        resolve_lines(&draft.to_string()).unwrap().math_hash(),
        "202da2c20815db4548d1e399b407416d911bb2bd09a4fecedc13952f786d1120"
    );

    // Only a detached feature takes the draft-level settings, without the list.
    draft["gridEffects"] = base["gridEffects"].clone();
    draft["modes"][0]["gridEffects"] = Value::Null;
    let mut detached = base.clone();
    detached["id"] = json!("free");
    detached.as_object_mut().unwrap().remove("gridEffects");
    draft["modes"][1] = detached;
    assert_eq!(
        resolve_lines(&draft.to_string()).unwrap().math_hash(),
        "268ca0bd02954efbd33fbe3ea485286244312481d95aa8afa8d6622c40160746"
    );
}

fn marker_collect_wire_doc() -> Value {
    json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "marker-wire",
        "modeId": "base",
        "dimensions": { "reels": 3, "rows": 1 },
        "modes": [{
            "id": "base",
            "symbols": ["C", "M", "Z"],
            "strips": [["C"], ["M"], ["Z"]],
            "lines": [],
            "awards": [],
            "winRules": {
                "between": "sum", "stack": "highest", "wilds": [], "multipliers": [],
                "rules": [{
                    "id": "pay-z", "kind": "scatter", "direction": "left-to-right",
                    "minimum": 3, "priority": 10, "exclusive": false, "overlap": true,
                    "within": "highest", "symbols": ["Z"],
                    "awards": [{ "count": 3, "amount": "1000000" }]
                }]
            },
            "gridEffects": {
                "repeat": "none", "limit": 0,
                "actions": [{
                    "id": "coins", "kind": "collect",
                    "select": { "kind": "symbol", "id": "C" },
                    "values": [["2000000", 1]],
                    "marker": "M"
                }]
            }
        }]
    })
}

#[test]
fn reel_shift_wire_is_optional_and_rejects_unsupported_configs() {
    let draft: Value =
        serde_json::from_str(include_str!("../fixtures/reel-shift-v8.json")).unwrap();
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    assert_eq!(
        read_canonical_lines(snapshot.canonical_math())
            .unwrap()
            .math_hash(),
        snapshot.math_hash(),
    );
    let mut plain = draft.clone();
    plain["modes"][0]["gridEffects"]
        .as_object_mut()
        .unwrap()
        .remove("reelShift");
    assert_ne!(
        resolve_lines(&plain.to_string()).unwrap().math_hash(),
        snapshot.math_hash()
    );
    for shift in [
        Value::Null,
        json!({"marker": "missing", "reels": [1]}),
        json!({"marker": "M", "reels": []}),
        json!({"marker": "M", "reels": [1, 1]}),
        json!({"marker": "M", "reels": [2, 1]}),
        json!({"marker": "M", "reels": [3]}),
        json!({"marker": "M", "reels": [1], "threshold": 1}),
    ] {
        let mut invalid = draft.clone();
        invalid["modes"][0]["gridEffects"]["reelShift"] = shift;
        assert!(resolve_lines(&invalid.to_string()).is_err(), "{invalid}");
    }
    let mut independent = draft.clone();
    independent["modes"][0]
        .as_object_mut()
        .unwrap()
        .remove("strips");
    independent["modes"][0]["independentWeights"] = json!([["A", 1], ["M", 1]]);
    assert!(resolve_lines(&independent.to_string()).is_err());
    let mut masked = draft;
    masked["dimensions"]["rows"] = json!(3);
    masked["layout"] = json!({ "heights": [3, 3, 3], "inactive": [[1, 1]] });
    assert!(resolve_lines(&masked.to_string()).is_err_and(|error| error.contains("contiguous")));
}

#[test]
fn marker_collect_is_canonical_and_changes_the_math_identity() {
    let doc = marker_collect_wire_doc();
    let guarded = resolve_lines(&doc.to_string()).expect("valid marker draft");
    let mut plain = doc.clone();
    plain["modes"][0]["gridEffects"]["actions"][0]
        .as_object_mut()
        .unwrap()
        .remove("marker");
    let plain = resolve_lines(&plain.to_string()).unwrap();
    assert_ne!(guarded.math_hash(), plain.math_hash());
    let text = |snapshot: &emotiona_contract::resolution::ResolvedSnapshot| {
        String::from_utf8(snapshot.canonical_math().to_vec()).unwrap()
    };
    assert!(text(&guarded).contains(r#""marker":"M""#));
    assert!(!text(&plain).contains("marker"));
    let reopened = read_canonical_lines(guarded.canonical_math()).unwrap();
    assert_eq!(reopened.math_hash(), guarded.math_hash());
}

#[test]
fn marker_collect_rejects_malformed_and_unsupported_use() {
    type Edit = fn(&mut Value);
    let edits: [(&str, Edit); 9] = [
        ("disabled marker", |doc| {
            doc["modes"][0]["gridEffects"]["actions"][0]["marker"] = json!("Q");
        }),
        ("null marker", |doc| {
            doc["modes"][0]["gridEffects"]["actions"][0]["marker"] = Value::Null;
        }),
        ("threshold", |doc| {
            doc["modes"][0]["gridEffects"]["actions"][0]["threshold"] = json!(2);
        }),
        ("marker on remove", |doc| {
            doc["modes"][0]["gridEffects"]["actions"][0] = json!({
                "id": "gone", "kind": "remove",
                "select": { "kind": "all" }, "marker": "M"
            });
        }),
        ("respin", |doc| {
            doc["modes"][0]["gridEffects"]["repeat"] = json!("respin");
            doc["modes"][0]["gridEffects"]["limit"] = json!(1);
            doc["modes"][0]["gridEffects"]["refill"] = json!([["C", 1]]);
        }),
        ("cascade", |doc| {
            doc["modes"][0]["gridEffects"]["repeat"] = json!("cascade");
            doc["modes"][0]["gridEffects"]["limit"] = json!(1);
            doc["modes"][0]["gridEffects"]["refill"] = json!([["C", 1]]);
        }),
        ("ante bet", |doc| {
            doc["wagerMode"] = json!({ "kind": "ante-bet", "id": "base", "cost": "1250000" });
        }),
        ("features", |doc| {
            doc["features"] = json!([{
                "modeId": "bonus",
                "trigger": { "symbolId": "M", "threshold": 1, "timing": "initial" },
                "behavior": {
                    "kind": "additive", "initialSpins": 1,
                    "retriggerThreshold": 3, "retriggerSpins": 0,
                    "multiplier": { "initial": 1, "increment": 0, "stepOn": "spin", "resetPerSpin": false, "multiplyCoins": false }
                }
            }]);
            let mut bonus = json!({ "id": "bonus", "parentId": "base", "gridEffects": null });
            bonus["strips"] = json!([["C"], ["C"], ["C"]]);
            doc["modes"].as_array_mut().unwrap().push(bonus);
        }),
        ("evaluator 7", |doc| {
            doc["evaluatorVersion"] = json!(7);
            doc.as_object_mut().unwrap().remove("dimensions");
        }),
    ];
    for (name, edit) in edits {
        let mut doc = marker_collect_wire_doc();
        edit(&mut doc);
        assert!(resolve_lines(&doc.to_string()).is_err(), "{name}");
    }
}
