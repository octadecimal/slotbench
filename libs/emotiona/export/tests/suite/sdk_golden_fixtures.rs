use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::PathBuf,
};

use emotiona_contract::{
    Amount,
    composed::MAX_STEPS_V8,
    feasibility::{DiversityMinima, ExactTarget, PlanInput, RangeTarget, Share},
    generation::{Family, FitPreferences, Generation, RetentionPolicy, Settings},
    resolution::{ResolvedSnapshot, resolve_lines},
    round::play_resolved_round,
};
use emotiona_export::{
    EventCapability, Kind, Origin, ParSheet, ParSheetOptions, Supplements, VISUAL_KIT_VERSION,
    encode_run_package, encode_run_package_with_supplements, encode_run_package_with_visual_kit,
    read_package, read_run_package, render_csv, render_html, render_markdown,
    visual_kit::{
        AssetMimeType, SymbolArtworkFit, ThemePresetId, VISUAL_KIT_MANIFEST_VERSION,
        ValidatedAsset, VisualKitBundle, VisualKitManifest, VisualKitSymbol, VisualThemeKit,
        validate_asset,
    },
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tar::Header;

const MAX_FIXTURE_BYTES: usize = 32 * 1024;

fn share(numerator: u64, denominator: u64) -> Share {
    Share::new(numerator, denominator).expect("nonzero denominator")
}

fn origin(run_id: &str, revision_id: Option<&str>) -> Origin {
    Origin {
        run_id: run_id.to_owned(),
        revision_id: revision_id.map(str::to_owned),
        input_digest: "a".repeat(64),
        result_digest: "b".repeat(64),
    }
}

fn fixtures_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn classic_snapshot(last_award: &str, policy: Option<&str>) -> ResolvedSnapshot {
    let mut doc = json!({
        "version": 1,
        "evaluatorVersion": 1,
        "streamVersion": 1,
        "id": "sdk-classic",
        "modeId": "base",
        "modes": [{
            "id": "base",
            "symbols": ["A", "B", "C"],
            "strips": [["A", "B", "C"], ["A"], ["A"], ["A"], ["A"]],
            "lines": [{"id": "middle", "rows": [1, 1, 1, 1, 1]}],
            "awards": [
                {"symbolId": "B", "count": 1, "amount": ["1.0"], "quantize": "exact"},
                {"symbolId": "C", "count": 1, "amount": [last_award], "quantize": "exact"}
            ]
        }]
    });
    if let Some(kind) = policy {
        doc["maximumReturnPolicy"] = json!({"version": 1, "kind": kind});
    }
    resolve_lines(&doc.to_string()).unwrap()
}

fn build_v2_core() -> Vec<u8> {
    let snapshot = classic_snapshot("2.0", None);
    let plan: PlanInput = serde_json::from_value(json!({
        "cap": "2000000",
        "ranges": [],
        "exacts": [
            {"payout": "0", "probability": {"numerator": "1", "denominator": "4"}},
            {"payout": "1000000", "probability": {"numerator": "1", "denominator": "2"}, "minima": {"distinctSeeds": 1}},
            {"payout": "2000000", "probability": {"numerator": "1", "denominator": "4"}}
        ]
    }))
    .unwrap();
    let run = Generation::prepare(
        &snapshot,
        &plan,
        Settings {
            seed_prefix: [0; 24],
            seed_budget: 12,
            evidence_seeds: 0,
            enumeration_limit: 3,
            max_retained: 12,
            retention_policy: RetentionPolicy::GlobalLimit,
        },
    )
    .unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..12).unwrap();
    encode_run_package(
        Kind::Verified,
        origin("sdk-v2-core", Some("rev-1")),
        &run,
        &snapshot,
        &discovery,
        MAX_FIXTURE_BYTES,
    )
    .unwrap()
}

fn build_v3_supplemented() -> Vec<u8> {
    let snapshot = classic_snapshot("2.0", None);
    let plan: PlanInput = serde_json::from_value(json!({
        "cap": "2000000",
        "ranges": [],
        "exacts": [
            {"payout": "0", "probability": {"numerator": "1", "denominator": "4"}},
            {"payout": "1000000", "probability": {"numerator": "1", "denominator": "2"}},
            {"payout": "2000000", "probability": {"numerator": "1", "denominator": "4"}}
        ]
    }))
    .unwrap();
    let run = Generation::prepare(
        &snapshot,
        &plan,
        Settings {
            seed_prefix: [1; 24],
            seed_budget: 12,
            evidence_seeds: 0,
            enumeration_limit: 3,
            max_retained: 12,
            retention_policy: RetentionPolicy::GlobalLimit,
        },
    )
    .unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..12).unwrap();
    encode_run_package_with_supplements(
        Kind::Verified,
        origin("sdk-v3-supp", Some("rev-1")),
        &run,
        &snapshot,
        &discovery,
        Supplements {
            math_report: true,
            replay_evidence: true,
            visual_kit: false,
        },
        MAX_FIXTURE_BYTES,
    )
    .unwrap()
}

fn build_v4_max_return() -> Vec<u8> {
    let snapshot = classic_snapshot("5.0", Some("capped-continuation"));
    let plan: PlanInput = serde_json::from_value(json!({
        "cap": "2000000",
        "ranges": [],
        "exacts": [
            {"payout": "0", "probability": {"numerator": "1", "denominator": "4"}},
            {"payout": "1000000", "probability": {"numerator": "1", "denominator": "2"}},
            {"payout": "2000000", "probability": {"numerator": "1", "denominator": "4"}}
        ]
    }))
    .unwrap();
    let run = Generation::prepare(
        &snapshot,
        &plan,
        Settings {
            seed_prefix: [2; 24],
            seed_budget: 10,
            evidence_seeds: 0,
            enumeration_limit: 3,
            max_retained: 10,
            retention_policy: RetentionPolicy::GlobalLimit,
        },
    )
    .unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..10).unwrap();
    encode_run_package_with_supplements(
        Kind::Verified,
        origin("sdk-v4-maxret", Some("rev-1")),
        &run,
        &snapshot,
        &discovery,
        Supplements {
            math_report: true,
            replay_evidence: true,
            visual_kit: false,
        },
        MAX_FIXTURE_BYTES,
    )
    .unwrap()
}

fn refined_snapshot() -> ResolvedSnapshot {
    resolve_lines(
        &json!({
            "version": 1,
            "evaluatorVersion": 1,
            "streamVersion": 1,
            "id": "sdk-refined",
            "modeId": "base",
            "modes": [{
                "id": "base",
                "symbols": ["A", "B"],
                "strips": [["A", "B"], ["A"], ["A"], ["A"], ["A"]],
                "lines": [{"id": "middle", "rows": [1, 1, 1, 1, 1]}],
                "awards": [
                    {"symbolId": "A", "count": 5, "amount": ["2"], "quantize": "exact"},
                    {"symbolId": "B", "count": 1, "amount": ["2"], "quantize": "exact"}
                ]
            }]
        })
        .to_string(),
    )
    .unwrap()
}

fn build_v5_pinned() -> Vec<u8> {
    let snapshot = refined_snapshot();
    let plan: PlanInput = serde_json::from_value(json!({
        "cap": "2000000",
        "ranges": [],
        "exacts": [
            {"payout": "2000000", "probability": {"numerator": "1", "denominator": "1"}}
        ]
    }))
    .unwrap();
    let run = Generation::prepare(
        &snapshot,
        &plan,
        Settings {
            seed_prefix: [0; 24],
            seed_budget: 12,
            evidence_seeds: 0,
            enumeration_limit: 2,
            max_retained: 12,
            retention_policy: RetentionPolicy::GlobalLimit,
        },
    )
    .unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..12).unwrap();
    let patterns: Vec<_> = discovery
        .outcomes()
        .map(|o| o.pattern_hash.clone())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    assert_eq!(patterns.len(), 2);
    let pins = BTreeMap::from([(
        Amount(2_000_000),
        BTreeMap::from([(patterns[0].clone(), 6_000)]),
    )]);
    encode_run_package(
        Kind::Verified,
        origin("sdk-v5-pinned", None),
        &run.with_pattern_pins(pins),
        &snapshot,
        &discovery,
        MAX_FIXTURE_BYTES,
    )
    .unwrap()
}

fn build_v6_fitted() -> Vec<u8> {
    let snapshot = refined_snapshot();
    let plan: PlanInput = serde_json::from_value(json!({
        "cap": "2000000",
        "ranges": [],
        "exacts": [
            {"payout": "2000000", "probability": {"numerator": "1", "denominator": "1"}}
        ]
    }))
    .unwrap();
    let run = Generation::prepare(
        &snapshot,
        &plan,
        Settings {
            seed_prefix: [0; 24],
            seed_budget: 12,
            evidence_seeds: 0,
            enumeration_limit: 2,
            max_retained: 12,
            retention_policy: RetentionPolicy::GlobalLimit,
        },
    )
    .unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..12).unwrap();
    let patterns: Vec<_> = discovery
        .outcomes()
        .map(|o| o.pattern_hash.clone())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    let payout = Amount(2_000_000);
    let pins = BTreeMap::from([(payout, BTreeMap::from([(patterns[0].clone(), 6_000)]))]);
    let run = run.with_pattern_pins(pins);
    // Exercise non-alphabetical Rust Family declaration order (Symbols < Patterns < Experiences).
    let preferences = FitPreferences {
        priorities: BTreeMap::from([
            (Family::Symbols, 3),
            (Family::Patterns, 2),
            (Family::Experiences, 1),
        ]),
        experience_minima: BTreeMap::new(),
    };
    let (_, fit) = run
        .compare_diversity(&discovery, payout, Some(&preferences))
        .unwrap();
    let fits = BTreeMap::from([(payout, fit.unwrap())]);
    let run = run.with_diversity_fits(fits);
    encode_run_package_with_supplements(
        Kind::Verified,
        origin("sdk-v6-fitted", None),
        &run,
        &snapshot,
        &discovery,
        Supplements {
            math_report: true,
            replay_evidence: true,
            visual_kit: false,
        },
        MAX_FIXTURE_BYTES,
    )
    .unwrap()
}

fn build_v7_free_spins() -> Vec<u8> {
    let draft = include_str!("../../../contract/tests/fixtures/free-spins-v5.json");
    let snapshot = resolve_lines(draft).unwrap();
    let plan: PlanInput = serde_json::from_value(json!({
        "cap": "20000000",
        "ranges": [],
        "exacts": [
            {"payout": "17000000", "probability": {"numerator": "1", "denominator": "1"}}
        ]
    }))
    .unwrap();
    let run = Generation::prepare(
        &snapshot,
        &plan,
        Settings {
            seed_prefix: [0; 24],
            seed_budget: 4,
            evidence_seeds: 4,
            enumeration_limit: 1,
            max_retained: 4,
            retention_policy: RetentionPolicy::GlobalLimit,
        },
    )
    .unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..4).unwrap();
    encode_run_package_with_supplements(
        Kind::Verified,
        origin("sdk-v7-freespins", Some("rev-1")),
        &run,
        &snapshot,
        &discovery,
        Supplements {
            math_report: true,
            replay_evidence: true,
            visual_kit: false,
        },
        MAX_FIXTURE_BYTES,
    )
    .unwrap()
}

fn composed_draft() -> Value {
    json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "sdk-v8-hold-spin",
        "modeId": "base",
        "dimensions": { "reels": 4, "rows": 2 },
        "modes": [
            {
                "id": "base",
                "symbols": ["A", "COIN"],
                "independentWeights": [["A", 50], ["COIN", 50]],
                "lines": [{ "id": "top", "rows": [0, 0, 0, 0] }],
                "awards": [
                    { "symbolId": "A", "count": 3, "amount": ["1"], "quantize": "exact" }
                ],
                "winRules": {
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
                        "symbols": ["A"],
                        "awards": []
                    }]
                }
            },
            {
                "id": "hold-spin",
                "parent": "base",
                "independentWeights": [["A", 40], ["COIN", 60]],
                "gridEffects": {
                    "repeat": "none",
                    "limit": 0,
                    "actions": [{
                        "id": "lock-coins",
                        "kind": "lock",
                        "scope": "feature",
                        "select": { "kind": "symbol", "id": "COIN" },
                        "values": [["2000000", 1], ["5000000", 1]]
                    }]
                }
            }
        ],
        "features": [{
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
    })
}

fn build_v8_composed_per_bucket() -> Vec<u8> {
    build_composed_per_bucket(&composed_draft(), "sdk-v8-composed", 3, None)
}

/// Keep the first `outcomes` payouts of a small composed run, one round each.
fn build_composed_per_bucket(
    draft: &Value,
    run_id: &str,
    outcomes: u32,
    visual_kit: Option<&VisualKitBundle>,
) -> Vec<u8> {
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let seed_prefix = [4u8; 24];
    let budget = 16u32;
    let rules = snapshot.default_rules(Some(Amount(100_000_000)));
    let mut payouts = BTreeSet::new();
    for i in 0..budget {
        let mut seed = [0u8; 32];
        seed[..24].copy_from_slice(&seed_prefix);
        seed[24..].copy_from_slice(&u64::from(i).to_be_bytes());
        if let Ok(round) = emotiona_contract::round::play_resolved_round(&snapshot, seed, rules)
            && let Some(payout) = round.allocation_payout()
        {
            payouts.insert(payout);
        }
    }
    // Keep the fixture compact (< 32 KiB) while covering multiple payouts including Hold & Spin feature wins.
    let selected: Vec<Amount> = payouts.into_iter().take(outcomes as usize).collect();
    assert!(!selected.is_empty());
    let count = selected.len() as u64;
    let plan = PlanInput {
        cap: Amount(100_000_000),
        hit_rate: None,
        rtp: None,
        exacts: selected
            .into_iter()
            .map(|payout| ExactTarget {
                payout,
                probability: share(1, count),
                minima: DiversityMinima::default(),
            })
            .collect(),
        ranges: vec![],
    };
    let settings = Settings {
        seed_prefix,
        seed_budget: budget,
        evidence_seeds: budget,
        enumeration_limit: 1,
        max_retained: outcomes,
        retention_policy: RetentionPolicy::PerBucket,
    };
    let run = Generation::prepare(&snapshot, &plan, settings).unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..budget).unwrap();
    encode_run_package_with_visual_kit(
        Kind::Verified,
        origin(run_id, Some("rev-1")),
        &run,
        &snapshot,
        &discovery,
        Supplements {
            math_report: true,
            replay_evidence: true,
            visual_kit: visual_kit.is_some(),
        },
        visual_kit,
        MAX_FIXTURE_BYTES,
    )
    .unwrap()
}

fn build_v7_topology() -> Vec<u8> {
    let mut draft: Value = serde_json::from_str(include_str!(
        "../../../contract/tests/fixtures/seeded-lines-v1.json"
    ))
    .unwrap();
    draft["id"] = json!("sdk-v7-topology");
    draft["evaluatorVersion"] = json!(6);
    draft["modes"][0]["strips"] = json!([["a"], ["a"], ["a"], ["a"], ["a"]]);
    draft["winRules"] = json!({
        "between": "sum",
        "stack": "highest",
        "wilds": [],
        "multipliers": [],
        "layout": { "heights": [3, 2, 3, 1, 1], "inactive": [[0, 1]] },
        "rules": [{
            "id": "ways",
            "kind": "ways",
            "direction": "left-to-right",
            "minimum": 3,
            "priority": 0,
            "exclusive": false,
            "overlap": true,
            "within": "highest-per-path",
            "symbols": ["a"],
            "awards": [{ "count": 3, "amount": "2000000" }]
        }]
    });
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let plan: PlanInput = serde_json::from_value(json!({
        "cap": "2000000",
        "ranges": [],
        "exacts": [
            {"payout": "2000000", "probability": {"numerator": "1", "denominator": "1"}}
        ]
    }))
    .unwrap();
    let run = Generation::prepare(
        &snapshot,
        &plan,
        Settings {
            seed_prefix: [5; 24],
            seed_budget: 2,
            evidence_seeds: 2,
            enumeration_limit: 1,
            max_retained: 2,
            retention_policy: RetentionPolicy::GlobalLimit,
        },
    )
    .unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..2).unwrap();
    encode_run_package_with_supplements(
        Kind::Verified,
        origin("sdk-v7-topology", Some("rev-1")),
        &run,
        &snapshot,
        &discovery,
        Supplements {
            math_report: true,
            replay_evidence: true,
            visual_kit: false,
        },
        MAX_FIXTURE_BYTES,
    )
    .unwrap()
}

fn build_v7_grid_effects() -> Vec<u8> {
    let mut draft: Value = serde_json::from_str(include_str!(
        "../../../contract/tests/fixtures/seeded-lines-v1.json"
    ))
    .unwrap();
    draft["id"] = json!("sdk-v7-grid-effects");
    draft["evaluatorVersion"] = json!(7);
    draft["modes"][0]["strips"] = json!([["a"], ["a"], ["a"], ["a"], ["a"]]);
    draft["winRules"] = json!({
        "between": "sum",
        "stack": "highest",
        "wilds": [],
        "multipliers": [],
        "layout": { "heights": [3, 2, 3, 1, 1], "inactive": [[0, 1]] },
        "rules": [{
            "id": "ways",
            "kind": "ways",
            "direction": "left-to-right",
            "minimum": 3,
            "priority": 0,
            "exclusive": false,
            "overlap": true,
            "within": "highest-per-path",
            "symbols": ["a"],
            "awards": [{ "count": 3, "amount": "2000000" }]
        }]
    });
    draft["gridEffects"] = json!({
        "repeat": "respin",
        "limit": 1,
        "refill": [["a", 1]],
        "actions": []
    });
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let plan: PlanInput = serde_json::from_value(json!({
        "cap": "4000000",
        "ranges": [],
        "exacts": [
            {"payout": "4000000", "probability": {"numerator": "1", "denominator": "1"}}
        ]
    }))
    .unwrap();
    let run = Generation::prepare(
        &snapshot,
        &plan,
        Settings {
            seed_prefix: [6; 24],
            seed_budget: 2,
            evidence_seeds: 2,
            enumeration_limit: 1,
            max_retained: 2,
            retention_policy: RetentionPolicy::GlobalLimit,
        },
    )
    .unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..2).unwrap();
    encode_run_package_with_supplements(
        Kind::Verified,
        origin("sdk-v7-grideffects", Some("rev-1")),
        &run,
        &snapshot,
        &discovery,
        Supplements {
            math_report: true,
            replay_evidence: true,
            visual_kit: false,
        },
        MAX_FIXTURE_BYTES,
    )
    .unwrap()
}

fn build_v8_alternate_wager() -> Vec<u8> {
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "sdk-v8-ante-125x",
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
                "winRules": {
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
                }
            },
            {
                "id": "ante-bet",
                "parent": "base",
                "strips": [["A", "B", "C", "D"], ["A"], ["A"], ["A"], ["A"]]
            }
        ]
    });
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    // Hand-calculated exact wager-normalized RTP at wager = 1.25x (1_250_000):
    //   1/4 * (0 + 0.5 + 1.25 + 2.5) / 1.25 = 4.25 / 5 = 17/20 = 85%.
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
        seed_prefix: [7; 24],
        seed_budget: 24,
        evidence_seeds: 24,
        enumeration_limit: 4,
        max_retained: 4,
        retention_policy: RetentionPolicy::PerBucket,
    };
    let run = Generation::prepare(&snapshot, &plan, settings).unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..24).unwrap();
    encode_run_package_with_supplements(
        Kind::Verified,
        origin("sdk-v8-altwager", Some("rev-1")),
        &run,
        &snapshot,
        &discovery,
        Supplements {
            math_report: true,
            replay_evidence: true,
            visual_kit: false,
        },
        MAX_FIXTURE_BYTES,
    )
    .unwrap()
}

fn build_v8_pay_once_until_no_win() -> Vec<u8> {
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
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
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let plan = PlanInput {
        cap: Amount(50_000_000),
        hit_rate: None,
        rtp: None,
        exacts: vec![
            ExactTarget {
                payout: Amount(0),
                probability: share(1, 2),
                minima: DiversityMinima::default(),
            },
            ExactTarget {
                payout: Amount(18_000_000),
                probability: share(1, 2),
                minima: DiversityMinima::default(),
            },
        ],
        ranges: vec![],
    };
    let settings = Settings {
        seed_prefix: [11; 24],
        seed_budget: 64,
        evidence_seeds: 32,
        enumeration_limit: 0,
        max_retained: 2,
        retention_policy: RetentionPolicy::PerBucket,
    };
    let run = Generation::prepare(&snapshot, &plan, settings).unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..64).unwrap();
    encode_run_package_with_supplements(
        Kind::Verified,
        origin("sdk-v8-pay-once", Some("rev-1")),
        &run,
        &snapshot,
        &discovery,
        Supplements {
            math_report: true,
            replay_evidence: true,
            visual_kit: false,
        },
        MAX_FIXTURE_BYTES,
    )
    .unwrap()
}

/// Reel one shows `A` half the time. Then every grid wins until the four-fall
/// limit: 10 + 20 + 30 + 50 + 50 = 160 times the wager. Otherwise nothing.
fn build_v8_cascade_multipliers() -> Vec<u8> {
    cascade_multiplier_package("sdk-v8-cascade-multipliers", 200_000_000, 160_000_000)
}

/// The same game under a 45x hard cap, which cuts the third step's credit.
fn build_v8_cascade_multipliers_hard_cap() -> Vec<u8> {
    cascade_multiplier_package(
        "sdk-v8-cascade-multipliers-hard-cap",
        45_000_000,
        45_000_000,
    )
}

fn cascade_multiplier_package(id: &str, cap: u64, winning_payout: u64) -> Vec<u8> {
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": id,
        "modeId": "base",
        "dimensions": { "reels": 3, "rows": 1 },
        "modes": [{
            "id": "base",
            "symbols": ["A", "X"],
            "strips": [["A", "X"], ["A"], ["A"]],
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
            "gridEffects": {
                "repeat": "cascade",
                "limit": 4,
                "cascadeMultipliers": [1, 2, 3, 5],
                "refill": [["A", 1]],
                "actions": []
            }
        }]
    });
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let plan = PlanInput {
        cap: Amount(cap),
        hit_rate: None,
        rtp: None,
        exacts: vec![
            ExactTarget {
                payout: Amount(0),
                probability: share(1, 2),
                minima: DiversityMinima::default(),
            },
            ExactTarget {
                payout: Amount(winning_payout),
                probability: share(1, 2),
                minima: DiversityMinima::default(),
            },
        ],
        ranges: vec![],
    };
    let settings = Settings {
        seed_prefix: [13; 24],
        seed_budget: 64,
        evidence_seeds: 32,
        enumeration_limit: 0,
        max_retained: 2,
        retention_policy: RetentionPolicy::PerBucket,
    };
    let run = Generation::prepare(&snapshot, &plan, settings).unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..64).unwrap();
    encode_run_package_with_supplements(
        Kind::Verified,
        origin(id, Some("rev-1")),
        &run,
        &snapshot,
        &discovery,
        Supplements {
            math_report: true,
            replay_evidence: true,
            visual_kit: false,
        },
        MAX_FIXTURE_BYTES,
    )
    .unwrap()
}

/// P, Q and R pay 2x, 3x and 5x, times the markers showing on reels four and
/// five: zero, ten or twenty times the wager.
fn build_v8_marker_collect() -> Vec<u8> {
    marker_collect_package("sdk-v8-marker-collect", 200_000_000, 20_000_000)
}

/// The same game under a 15x hard cap, which cuts the third doubled credit.
fn build_v8_marker_collect_hard_cap() -> Vec<u8> {
    marker_collect_package("sdk-v8-marker-collect-hard-cap", 15_000_000, 15_000_000)
}

fn marker_collect_package(id: &str, cap: u64, top_payout: u64) -> Vec<u8> {
    let coin = |symbol: &str, amount: &str| {
        json!({
            "id": format!("coin-{}", symbol.to_lowercase()),
            "kind": "collect",
            "select": { "kind": "symbol", "id": symbol },
            "values": [[amount, 1]],
            "marker": "M"
        })
    };
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": id,
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 1 },
        "modes": [{
            "id": "base",
            "symbols": ["M", "P", "Q", "R", "X"],
            "strips": [["P"], ["Q"], ["R"], ["M", "X"], ["M", "X"]],
            "lines": [],
            "awards": [],
            "winRules": {
                "between": "sum",
                "stack": "highest",
                "wilds": [],
                "multipliers": [],
                "rules": [{
                    "id": "pay-x", "kind": "scatter", "direction": "left-to-right",
                    "minimum": 3, "priority": 10, "exclusive": false, "overlap": true,
                    "within": "highest", "symbols": ["X"],
                    "awards": [{ "count": 3, "amount": "1000000" }]
                }]
            },
            "gridEffects": {
                "repeat": "none",
                "limit": 0,
                "actions": [coin("P", "2000000"), coin("Q", "3000000"), coin("R", "5000000")]
            }
        }]
    });
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let plan = PlanInput {
        cap: Amount(cap),
        hit_rate: None,
        rtp: None,
        exacts: [(0, 1), (10_000_000, 2), (top_payout, 1)]
            .into_iter()
            .map(|(payout, quarters)| ExactTarget {
                payout: Amount(payout),
                probability: share(quarters, 4),
                minima: DiversityMinima::default(),
            })
            .collect(),
        ranges: vec![],
    };
    let settings = Settings {
        seed_prefix: [13; 24],
        seed_budget: 64,
        evidence_seeds: 32,
        enumeration_limit: 0,
        max_retained: 3,
        retention_policy: RetentionPolicy::PerBucket,
    };
    let run = Generation::prepare(&snapshot, &plan, settings).unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..64).unwrap();
    encode_run_package_with_supplements(
        Kind::Verified,
        origin(id, Some("rev-1")),
        &run,
        &snapshot,
        &discovery,
        Supplements {
            math_report: true,
            replay_evidence: true,
            visual_kit: false,
        },
        MAX_FIXTURE_BYTES,
    )
    .unwrap()
}

/// One paid 3x2 grid with a masked cell, where unguarded actions change the
/// grid around random and fixed guarded collections.
fn build_v8_marker_collect_mixed() -> Vec<u8> {
    let coins = json!([["1000000", 3], ["2000000", 1]]);
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "sdk-v8-marker-collect-mixed",
        "modeId": "base",
        "dimensions": { "reels": 3, "rows": 2 },
        "layout": { "heights": [2, 2, 2], "inactive": [[2, 1]] },
        "modes": [{
            "id": "base",
            "symbols": ["M", "P", "Q", "X"],
            "strips": [["P", "Q"], ["Q", "M"], ["M", "X"]],
            "lines": [],
            "awards": [],
            "winRules": {
                "between": "sum",
                "stack": "highest",
                "wilds": [],
                "multipliers": [],
                "rules": [{
                    "id": "pay-x", "kind": "scatter", "direction": "left-to-right",
                    "minimum": 3, "priority": 10, "exclusive": false, "overlap": true,
                    "within": "highest", "symbols": ["X"],
                    "awards": [{ "count": 3, "amount": "1000000" }]
                }]
            },
            "gridEffects": {
                "repeat": "none",
                "limit": 0,
                "refill": [["M", 1], ["P", 1], ["Q", 2]],
                "actions": [
                    { "id": "clear", "kind": "remove",
                      "select": { "kind": "position", "column": 2, "row": 0 } },
                    { "id": "change", "kind": "mystery", "select": { "kind": "random" } },
                    { "id": "keep", "kind": "hold",
                      "select": { "kind": "position", "column": 0, "row": 0 } },
                    { "id": "coin-random", "kind": "collect",
                      "select": { "kind": "random" }, "values": coins, "marker": "M" },
                    { "id": "spread", "kind": "expand",
                      "select": { "kind": "symbol", "id": "Q" } },
                    { "id": "coin-q", "kind": "collect",
                      "select": { "kind": "symbol", "id": "Q" }, "values": coins,
                      "marker": "M" },
                    { "id": "coin-plain", "kind": "collect",
                      "select": { "kind": "symbol", "id": "P" }, "values": coins },
                    { "id": "fill", "kind": "refill", "select": { "kind": "all" } }
                ]
            }
        }]
    });
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let cap = Amount(1_000_000_000);
    let plan = PlanInput {
        cap,
        hit_rate: None,
        rtp: None,
        exacts: vec![],
        ranges: vec![RangeTarget {
            lower: Amount(1),
            upper: cap,
            probability: share(1, 1),
            mean: None,
            minima: DiversityMinima::default(),
            range_minima: DiversityMinima::default(),
        }],
    };
    let settings = Settings {
        seed_prefix: [17; 24],
        seed_budget: 4,
        evidence_seeds: 4,
        enumeration_limit: 0,
        max_retained: 4,
        retention_policy: RetentionPolicy::default(),
    };
    let run = Generation::prepare(&snapshot, &plan, settings).unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..4).unwrap();
    encode_run_package_with_supplements(
        Kind::Verified,
        origin("sdk-v8-marker-collect-mixed", Some("rev-1")),
        &run,
        &snapshot,
        &discovery,
        Supplements {
            math_report: false,
            replay_evidence: false,
            visual_kit: false,
        },
        // The allowance covers the worst case, so it exceeds the written size.
        32 * MAX_FIXTURE_BYTES,
    )
    .unwrap()
}

#[test]
fn marker_collect_par_sheet_names_the_marker_in_every_format() {
    let package = build_v8_marker_collect();
    let run = read_run_package(package.as_slice(), None).unwrap();
    let sheet = ParSheet::from_run_package(&run, None, ParSheetOptions::default()).unwrap();
    for rendered in [
        render_markdown(&sheet),
        render_csv(&sheet),
        render_html(&sheet),
    ] {
        assert_eq!(
            rendered
                .matches("times visible M on the starting grid")
                .count(),
            3
        );
    }
}

fn build_v8_reel_shift() -> Vec<u8> {
    let snapshot = resolve_lines(include_str!(
        "../../../contract/tests/fixtures/reel-shift-v8.json"
    ))
    .unwrap();
    let plan = PlanInput {
        cap: Amount(100_000_000),
        hit_rate: None,
        rtp: None,
        exacts: [(4_000_000, 2), (8_000_000, 1)]
            .into_iter()
            .map(|(payout, thirds)| ExactTarget {
                payout: Amount(payout),
                probability: share(thirds, 3),
                minima: DiversityMinima::default(),
            })
            .collect(),
        ranges: vec![],
    };
    let run = Generation::prepare(
        &snapshot,
        &plan,
        Settings {
            seed_prefix: [13; 24],
            seed_budget: 64,
            evidence_seeds: 32,
            enumeration_limit: 0,
            max_retained: 2,
            retention_policy: RetentionPolicy::PerBucket,
        },
    )
    .unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..64).unwrap();
    encode_run_package(
        Kind::Verified,
        origin("sdk-v8-reel-shift", Some("rev-1")),
        &run,
        &snapshot,
        &discovery,
        MAX_FIXTURE_BYTES,
    )
    .unwrap()
}

#[test]
fn reel_shift_par_reconciles_both_grid_contributions() {
    let bytes = build_v8_reel_shift();
    let run = read_run_package(bytes.as_slice(), None).unwrap();
    assert_eq!(run.rtp, share(16, 3));
    let sheet = ParSheet::from_run_package(&run, None, ParSheetOptions::default()).unwrap();
    let breakdown = sheet.breakdown.as_ref().unwrap();
    assert_eq!(breakdown.credited_rtp, share(16, 3));
    for (tag, rtp) in [
        ("Original reel grid", share(4, 1)),
        ("Shifted reel grid", share(4, 3)),
    ] {
        assert!(
            breakdown
                .tags
                .iter()
                .any(|entry| entry.tag == tag && entry.rtp == rtp)
        );
    }
    for rendered in [
        render_markdown(&sheet),
        render_csv(&sheet),
        render_html(&sheet),
    ] {
        assert!(rendered.contains("Reel shift with marker M on reels 2"));
        assert!(rendered.contains("Original reel grid"));
        assert!(rendered.contains("Shifted reel grid"));
    }
}

#[test]
fn reel_shift_replay_rejects_changed_stop_evidence() {
    let bytes = build_v8_reel_shift();
    let altered = repack_with_recomputed_digests(&bytes, |_, parts| {
        let (_, ledger) = parts
            .iter_mut()
            .find(|(path, _)| path == "events.ndjson")
            .unwrap();
        let mut changed = false;
        *ledger = ledger
            .split(|byte| *byte == b'\n')
            .filter(|line| !line.is_empty())
            .flat_map(|line| {
                let mut round: Value = serde_json::from_slice(line).unwrap();
                for event in round["events"].as_array_mut().unwrap() {
                    let payload = &mut event["payload"];
                    if payload["operation"] == "reel-shift" {
                        payload["reelMoves"][0][2] = json!(2);
                        changed = true;
                    }
                }
                canonical_line(&round)
            })
            .collect();
        assert!(changed);
    });
    let error = read_run_package(altered.as_slice(), None).err().unwrap();
    assert!(error.to_string().contains("deterministic replay"));
}

fn symbol_drops_doc() -> Value {
    serde_json::from_str(include_str!(
        "../../../contract/tests/fixtures/symbol-drops-v8.json"
    ))
    .unwrap()
}

fn symbol_drops_package(draft: &Value, id: &str, exacts: &[(u64, u64)], seeds: u32) -> Vec<u8> {
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let whole = exacts.iter().map(|&(_, parts)| parts).sum();
    let plan = PlanInput {
        cap: Amount(100_000_000),
        hit_rate: None,
        rtp: None,
        exacts: exacts
            .iter()
            .map(|&(payout, parts)| ExactTarget {
                payout: Amount(payout),
                probability: share(parts, whole),
                minima: DiversityMinima::default(),
            })
            .collect(),
        ranges: vec![],
    };
    let run = Generation::prepare(
        &snapshot,
        &plan,
        Settings {
            seed_prefix: [17; 24],
            seed_budget: seeds,
            evidence_seeds: 32,
            enumeration_limit: 0,
            max_retained: exacts.len() as u32,
            retention_policy: RetentionPolicy::PerBucket,
        },
    )
    .unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..seeds).unwrap();
    encode_run_package(
        Kind::Verified,
        origin(id, Some("rev-1")),
        &run,
        &snapshot,
        &discovery,
        MAX_FIXTURE_BYTES,
    )
    .unwrap()
}

/// The planned example, whose 14× round drops three times.
fn build_v8_symbol_drops() -> Vec<u8> {
    symbol_drops_package(
        &symbol_drops_doc(),
        "sdk-v8-symbol-drops",
        &[(4_000_000, 1), (14_000_000, 1)],
        8_192,
    )
}

/// Symbols leave only once collected, and the last reel often shows no collector.
fn build_v8_symbol_drops_collected() -> Vec<u8> {
    let mut draft = symbol_drops_doc();
    draft["modes"][0]["strips"][4] = json!(["D", "C", "B"]);
    draft["modes"][0]["gridEffects"]["symbolDrops"]["leave"] = json!("collected");
    symbol_drops_package(
        &draft,
        "sdk-v8-symbol-drops-collected",
        &[(2_000_000, 1), (5_000_000, 1)],
        256,
    )
}

fn symbol_conversion_doc() -> Value {
    let mut draft: Value = serde_json::from_str(include_str!(
        "../../../contract/tests/fixtures/symbol-conversion-v8.json"
    ))
    .unwrap();
    // Markers arrive in bursts, so retained rounds unlock several types.
    draft["modes"][1]["strips"] = json!([
        ["M", "M", "A", "B", "X", "X", "S", "C"],
        ["M", "X", "B", "D", "X", "M", "A", "S"],
        ["M", "C", "X", "S", "X", "A", "B", "X"],
        ["D", "M", "X", "A", "C", "X", "S", "M"],
        ["X", "B", "M", "D", "X", "S", "X", "A"]
    ]);
    draft
}

/// Free Spins that convert symbol types, with rounds that cross several stages.
fn build_v8_symbol_conversion() -> Vec<u8> {
    symbol_conversion_package(&symbol_conversion_doc(), "sdk-v8-symbol-conversion")
}

/// Replaces one mode's strips with independent cell weights. Three converted
/// cells reach the cap, which ends a round early and keeps the record small.
fn conversion_cells(mode: usize) -> Value {
    let mut draft = symbol_conversion_doc();
    draft["modes"][0]["awards"] =
        json!([{ "symbolId": "S", "count": 3, "amount": ["10"], "quantize": "exact" }]);
    let cells = draft["modes"][mode].as_object_mut().unwrap();
    cells.remove("strips");
    let mut weights = vec![("A", 2), ("B", 2), ("C", 2), ("D", 2), ("M", 3), ("X", 1)];
    // Without the destination, the paid spin of a cell base game cannot win.
    if mode == 1 {
        weights.push(("S", 1));
        weights.sort_unstable();
    }
    cells.insert("independentWeights".into(), json!(weights));
    draft
}

/// Base strips pay the first spin, then Free Spins deal independent cells.
fn build_v8_symbol_conversion_feature_cells() -> Vec<u8> {
    symbol_conversion_package(&conversion_cells(1), "sdk-v8-conversion-feature-cells")
}

/// Independent base cells lead into Free Spins on strips.
fn build_v8_symbol_conversion_base_cells() -> Vec<u8> {
    symbol_conversion_package(&conversion_cells(0), "sdk-v8-conversion-base-cells")
}

fn symbol_conversion_package(draft: &Value, id: &str) -> Vec<u8> {
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    // The cap ends a round at its first converted line, which keeps records small.
    let plan = PlanInput {
        cap: Amount(10_000_000),
        hit_rate: None,
        rtp: None,
        exacts: vec![ExactTarget {
            payout: Amount(10_000_000),
            probability: share(1, 1),
            minima: DiversityMinima::default(),
        }],
        ranges: vec![],
    };
    let run = Generation::prepare(
        &snapshot,
        &plan,
        Settings {
            seed_prefix: [17; 24],
            seed_budget: 4_096,
            evidence_seeds: 4,
            enumeration_limit: 0,
            max_retained: 1,
            retention_policy: RetentionPolicy::PerBucket,
        },
    )
    .unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..4_096).unwrap();
    encode_run_package(
        Kind::Verified,
        origin(id, Some("rev-1")),
        &run,
        &snapshot,
        &discovery,
        MAX_FIXTURE_BYTES,
    )
    .unwrap()
}

#[test]
fn symbol_conversion_replay_and_par_report_stages() {
    let bytes = build_v8_symbol_conversion();
    let run = read_run_package(bytes.as_slice(), None).unwrap();
    let sheet = ParSheet::from_run_package(&run, None, ParSheetOptions::default()).unwrap();
    let breakdown = sheet.breakdown.as_ref().unwrap();
    let conversion = breakdown
        .feature_performance
        .iter()
        .find_map(|feature| feature.conversion.as_ref())
        .unwrap();
    assert_eq!(conversion.stage_probability.len(), 4);
    assert_ne!(conversion.spins_granted_per_round, share(0, 1));
    assert_eq!(
        breakdown.feature_performance[0].retriggers_per_round,
        share(0, 1)
    );
    for rendered in [
        render_markdown(&sheet),
        render_csv(&sheet),
        render_html(&sheet),
    ] {
        assert!(rendered.contains("symbol-conversion"));
        assert!(rendered.to_lowercase().contains("conversion"));
    }

    let edit = |change: &dyn Fn(&mut Vec<Value>) -> bool| {
        repack_with_recomputed_digests(&bytes, |_, parts| {
            let (_, ledger) = parts
                .iter_mut()
                .find(|(path, _)| path == "events.ndjson")
                .unwrap();
            let mut changed = false;
            *ledger = ledger
                .split(|byte| *byte == b'\n')
                .filter(|line| !line.is_empty())
                .flat_map(|line| {
                    let mut round: Value = serde_json::from_slice(line).unwrap();
                    changed |= change(round["events"].as_array_mut().unwrap());
                    canonical_line(&round)
                })
                .collect();
            assert!(changed);
        })
    };
    let progress = |events: &mut Vec<Value>| {
        events
            .iter_mut()
            .filter(|event| event["payload"]["id"] == "conversion-progress")
            .last()
            .map(|event| event["payload"]["value"]["value"] = json!(11))
            .is_some()
    };
    let after = |events: &mut Vec<Value>| {
        events
            .iter_mut()
            .find(|event| event["payload"]["operation"] == "symbol-convert")
            .map(|event| event["payload"]["after"][0][0] = json!("X"))
            .is_some()
    };
    let missing = |events: &mut Vec<Value>| {
        events
            .iter()
            .position(|event| event["payload"]["operation"] == "symbol-convert")
            .map(|index| events.remove(index))
            .is_some()
    };
    let changes: [&Edit; 3] = [&progress, &after, &missing];
    for change in changes {
        assert!(read_run_package(edit(change).as_slice(), None).is_err());
    }
    let undeclared = repack_with_recomputed_digests(&bytes, |manifest, _| {
        manifest["requiredEventCapabilities"] = json!([
            "feature-transitions",
            "scoped-variables",
            "grid-transformations"
        ]);
    });
    assert!(read_run_package(undeclared.as_slice(), None).is_err());
}

#[test]
fn symbol_drops_par_reconciles_every_part_of_the_return() {
    let bytes = build_v8_symbol_drops();
    let run = read_run_package(bytes.as_slice(), None).unwrap();
    assert_eq!(run.rtp, share(9, 1));
    let sheet = ParSheet::from_run_package(&run, None, ParSheetOptions::default()).unwrap();
    let breakdown = sheet.breakdown.as_ref().unwrap();
    assert_eq!(breakdown.credited_rtp, share(9, 1));
    let rtp = |tag: &str| {
        breakdown
            .tags
            .iter()
            .find(|entry| entry.tag == tag)
            .map_or_else(|| share(0, 1), |entry| entry.rtp.clone())
    };
    for parts in [
        &[
            "First line pay",
            "Longer-run difference",
            "Symbol collection",
        ][..],
        &["Opening board", "Later boards"][..],
    ] {
        let sum = parts
            .iter()
            .fold(share(0, 1), |sum, part| &sum + &rtp(part));
        assert_eq!(sum, share(9, 1), "{parts:?}");
        assert!(parts.iter().all(|part| rtp(part) != share(0, 1)));
    }
    for rendered in [
        render_markdown(&sheet),
        render_csv(&sheet),
        render_html(&sheet),
    ] {
        assert!(rendered.contains("Symbol drops with collector K"));
        assert!(rendered.contains("Longer-run difference"));
        assert!(rendered.contains("Later boards"));
    }
}

type Edit = dyn Fn(&mut Vec<Value>) -> bool;

#[test]
fn symbol_drops_replay_rejects_every_changed_piece_of_evidence() {
    let bytes = build_v8_symbol_drops();
    let edit = |change: &dyn Fn(&mut Vec<Value>) -> bool| {
        repack_with_recomputed_digests(&bytes, |_, parts| {
            let (_, ledger) = parts
                .iter_mut()
                .find(|(path, _)| path == "events.ndjson")
                .unwrap();
            let mut changed = false;
            *ledger = ledger
                .split(|byte| *byte == b'\n')
                .filter(|line| !line.is_empty())
                .flat_map(|line| {
                    let mut round: Value = serde_json::from_slice(line).unwrap();
                    changed |= change(round["events"].as_array_mut().unwrap());
                    canonical_line(&round)
                })
                .collect();
            assert!(changed);
        })
    };
    let on_operation = |operation: &'static str, change: fn(&mut Value)| {
        move |events: &mut Vec<Value>| {
            events
                .iter_mut()
                .find(|event| event["payload"]["operation"] == operation)
                .map(|event| change(&mut event["payload"]))
                .is_some()
        }
    };
    let top_stop = on_operation("symbol-fall", |fall| fall["reelMoves"][0][2] = json!(1));
    let entering = on_operation("symbol-fall", |fall| fall["after"][0][0] = json!("C"));
    let collectors = on_operation("symbol-leave", |leave| leave["markerCount"] = json!(2));
    let repeated_credit = |events: &mut Vec<Value>| {
        events
            .iter_mut()
            .filter(|event| {
                let payload = &event["payload"];
                let line = payload["id"]
                    .as_str()
                    .is_some_and(|id| !id.ends_with(".collection"));
                line && payload["requested"] == "3000000"
            })
            .map(|event| event["payload"]["requested"] = json!("5000000"))
            .count()
            > 0
    };
    let missing_drop = |events: &mut Vec<Value>| {
        let fall = events
            .iter()
            .rposition(|event| event["payload"]["operation"] == "symbol-fall");
        fall.map(|index| events.remove(index)).is_some()
    };
    let changes: [&Edit; 5] = [
        &top_stop,
        &entering,
        &collectors,
        &repeated_credit,
        &missing_drop,
    ];
    for change in changes {
        assert!(read_run_package(edit(change).as_slice(), None).is_err());
    }
    let undeclared = repack_with_recomputed_digests(&bytes, |manifest, _| {
        manifest["requiredEventCapabilities"] = json!(["grid-transformations"]);
    });
    assert!(read_run_package(undeclared.as_slice(), None).is_err());
}

#[test]
fn symbol_drops_replay_rejects_an_unpaid_removal_once_collected_only() {
    let bytes = build_v8_symbol_drops_collected();
    assert!(read_run_package(bytes.as_slice(), None).is_ok());
    let altered = repack_with_recomputed_digests(&bytes, |_, parts| {
        let (_, ledger) = parts
            .iter_mut()
            .find(|(path, _)| path == "events.ndjson")
            .unwrap();
        let mut rounds = parse_ndjson(ledger);
        let round = rounds
            .iter_mut()
            .find(|round| round["total"] == "2000000")
            .unwrap();
        let events = round["events"].as_array_mut().unwrap();
        let grid = events
            .iter()
            .find(|event| event["payload"]["kind"] == "grid-revealed")
            .map(|event| event["payload"]["columns"].clone())
            .unwrap();
        // Three P show on the bottom row, with no collector on the board.
        let positions = [[0, 2], [1, 2], [2, 2]];
        let mut emptied = grid.clone();
        for [reel, row] in positions {
            assert_eq!(grid[reel][row], "P");
            emptied[reel][row] = Value::Null;
        }
        let left = emptied.to_string();
        assert!(
            !["\"K\"", "\"P\"", "\"Q\""]
                .iter()
                .any(|symbol| left.contains(symbol))
        );
        let end = events.len() - 1;
        let mut leave = events[end].clone();
        leave["payload"] = json!({
            "kind": "grid-transformed",
            "operation": "symbol-leave",
            "action": "symbol-leave",
            "before": grid,
            "after": emptied,
            "positions": positions,
            "held": [],
            "drawSequences": [],
            "collected": "0",
            "subtotal": "3000000",
            "markerCount": 0,
        });
        events.insert(end, leave);
        for (sequence, event) in events.iter_mut().enumerate() {
            event["sequence"] = json!(sequence);
        }
        *ledger = rounds.iter().flat_map(canonical_line).collect();
    });
    let error = read_run_package(altered.as_slice(), None).expect_err("unpaid removal");
    assert_eq!(
        error.to_string(),
        "delivered events differ from deterministic replay"
    );
}

#[test]
fn largest_symbol_drop_records_stay_within_the_limit() {
    let id = |letter: char| letter.to_string().repeat(64);
    let (line, collector, value) = (id('A'), id('K'), id('P'));
    let strip: Vec<&String> = std::iter::repeat_n(&line, 7)
        .chain([&collector])
        .chain(std::iter::repeat_n(&value, 32))
        .collect();
    let mut draft = symbol_drops_doc();
    draft["dimensions"] = json!({ "reels": 8, "rows": 8 });
    let mode = &mut draft["modes"][0];
    mode["symbols"] = json!([line, collector, value]);
    mode["strips"] = json!(vec![strip; 8]);
    mode["lines"] = json!(
        (0..8)
            .map(|row| json!({ "id": id((b'a' + row) as char), "rows": vec![row; 8] }))
            .collect::<Vec<_>>()
    );
    mode["awards"] = json!(
        (3..=8)
            .map(|count| json!({
                "symbolId": line, "count": count, "amount": [count.to_string()], "quantize": "exact"
            }))
            .collect::<Vec<_>>()
    );
    mode["gridEffects"]["symbolDrops"] =
        json!({ "collector": collector, "values": [[value, "1000000000000"]] });
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let mut longest = (0, 0);
    for index in 0..64_u8 {
        let round = play_resolved_round(&snapshot, [index; 32], snapshot.default_rules(None))
            .expect("the largest game stays within the step budget");
        let bytes = serde_json::to_vec(round.events()).unwrap().len();
        longest = (longest.0.max(round.events().len()), longest.1.max(bytes));
    }
    assert!(longest.0 < MAX_STEPS_V8 as usize / 10, "{longest:?}");
    assert!(longest.1 < 2 * 1024 * 1024 * 3 / 4, "{longest:?}");
}

struct GoldenSpec {
    filename: &'static str,
    expected_version: u32,
    expected_capabilities: &'static [EventCapability],
    build: fn() -> Vec<u8>,
}

const SPECS: &[GoldenSpec] = &[
    GoldenSpec {
        filename: "run-v2-core.tar",
        expected_version: 2,
        expected_capabilities: &[],
        build: build_v2_core,
    },
    GoldenSpec {
        filename: "run-v3-supplemented.tar",
        expected_version: 3,
        expected_capabilities: &[],
        build: build_v3_supplemented,
    },
    GoldenSpec {
        filename: "run-v4-max-return.tar",
        expected_version: 4,
        expected_capabilities: &[],
        build: build_v4_max_return,
    },
    GoldenSpec {
        filename: "run-v5-pinned.tar",
        expected_version: 5,
        expected_capabilities: &[],
        build: build_v5_pinned,
    },
    GoldenSpec {
        filename: "run-v6-fitted.tar",
        expected_version: 6,
        expected_capabilities: &[],
        build: build_v6_fitted,
    },
    GoldenSpec {
        filename: "run-v7-free-spins.tar",
        expected_version: 7,
        expected_capabilities: &[
            EventCapability::FeatureTransitions,
            EventCapability::ScopedVariables,
        ],
        build: build_v7_free_spins,
    },
    GoldenSpec {
        filename: "run-v7-topology.tar",
        expected_version: 7,
        expected_capabilities: &[EventCapability::TopologyWinRules],
        build: build_v7_topology,
    },
    GoldenSpec {
        filename: "run-v7-grid-effects.tar",
        expected_version: 7,
        expected_capabilities: &[
            EventCapability::TopologyWinRules,
            EventCapability::GridTransformations,
        ],
        build: build_v7_grid_effects,
    },
    GoldenSpec {
        filename: "run-v8-composed-per-bucket.tar",
        expected_version: 8,
        expected_capabilities: &[
            EventCapability::FeatureTransitions,
            EventCapability::ScopedVariables,
            EventCapability::GridTransformations,
            EventCapability::LockedCoins,
        ],
        build: build_v8_composed_per_bucket,
    },
    GoldenSpec {
        filename: "run-v8-alternate-wager.tar",
        expected_version: 8,
        expected_capabilities: &[EventCapability::AlternateWager],
        build: build_v8_alternate_wager,
    },
    GoldenSpec {
        filename: "run-v8-pay-once-until-no-win.tar",
        expected_version: 8,
        expected_capabilities: &[
            EventCapability::TopologyWinRules,
            EventCapability::GridTransformations,
        ],
        build: build_v8_pay_once_until_no_win,
    },
    GoldenSpec {
        filename: "run-v8-cascade-multipliers.tar",
        expected_version: 8,
        expected_capabilities: &[
            EventCapability::ScopedVariables,
            EventCapability::TopologyWinRules,
            EventCapability::GridTransformations,
        ],
        build: build_v8_cascade_multipliers,
    },
    GoldenSpec {
        filename: "run-v8-cascade-multipliers-hard-cap.tar",
        expected_version: 8,
        expected_capabilities: &[
            EventCapability::ScopedVariables,
            EventCapability::TopologyWinRules,
            EventCapability::GridTransformations,
        ],
        build: build_v8_cascade_multipliers_hard_cap,
    },
    GoldenSpec {
        filename: "run-v8-marker-collect.tar",
        expected_version: 8,
        expected_capabilities: &[
            EventCapability::GridTransformations,
            EventCapability::ScaledCollect,
        ],
        build: build_v8_marker_collect,
    },
    GoldenSpec {
        filename: "run-v8-marker-collect-hard-cap.tar",
        expected_version: 8,
        expected_capabilities: &[
            EventCapability::GridTransformations,
            EventCapability::ScaledCollect,
        ],
        build: build_v8_marker_collect_hard_cap,
    },
    GoldenSpec {
        filename: "run-v8-marker-collect-mixed.tar",
        expected_version: 7,
        expected_capabilities: &[
            EventCapability::TopologyWinRules,
            EventCapability::GridTransformations,
            EventCapability::ScaledCollect,
        ],
        build: build_v8_marker_collect_mixed,
    },
    GoldenSpec {
        filename: "run-v8-reel-shift.tar",
        expected_version: 8,
        expected_capabilities: &[
            EventCapability::GridTransformations,
            EventCapability::ReelShift,
        ],
        build: build_v8_reel_shift,
    },
    GoldenSpec {
        filename: "run-v8-symbol-drops.tar",
        expected_version: 8,
        expected_capabilities: &[
            EventCapability::GridTransformations,
            EventCapability::SymbolDrops,
        ],
        build: build_v8_symbol_drops,
    },
    GoldenSpec {
        filename: "run-v8-symbol-drops-collected.tar",
        expected_version: 8,
        expected_capabilities: &[
            EventCapability::GridTransformations,
            EventCapability::SymbolDrops,
        ],
        build: build_v8_symbol_drops_collected,
    },
    GoldenSpec {
        filename: "run-v8-symbol-conversion.tar",
        expected_version: 8,
        expected_capabilities: &[
            EventCapability::FeatureTransitions,
            EventCapability::ScopedVariables,
            EventCapability::GridTransformations,
            EventCapability::SymbolConversion,
        ],
        build: build_v8_symbol_conversion,
    },
    GoldenSpec {
        filename: "run-v8-symbol-conversion-feature-cells.tar",
        expected_version: 8,
        expected_capabilities: &[
            EventCapability::FeatureTransitions,
            EventCapability::ScopedVariables,
            EventCapability::GridTransformations,
            EventCapability::SymbolConversion,
        ],
        build: build_v8_symbol_conversion_feature_cells,
    },
    GoldenSpec {
        filename: "run-v8-symbol-conversion-base-cells.tar",
        expected_version: 8,
        expected_capabilities: &[
            EventCapability::FeatureTransitions,
            EventCapability::ScopedVariables,
            EventCapability::GridTransformations,
            EventCapability::SymbolConversion,
        ],
        build: build_v8_symbol_conversion_base_cells,
    },
    GoldenSpec {
        filename: V9_FIXTURE,
        expected_version: VISUAL_KIT_VERSION,
        expected_capabilities: &[
            EventCapability::FeatureTransitions,
            EventCapability::ScopedVariables,
            EventCapability::GridTransformations,
            EventCapability::LockedCoins,
        ],
        build: build_v9_visual_kit,
    },
];

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
struct ParityShare {
    numerator: String,
    denominator: String,
}

impl From<&Share> for ParityShare {
    fn from(value: &Share) -> Self {
        Self {
            numerator: value.numerator().to_string(),
            denominator: value.denominator().to_string(),
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct ParityFixtureEntry {
    id: String,
    path: String,
    version: u32,
    kind: String,
    math_hash: Option<String>,
    plan_hash: Option<String>,
    run_hash: Option<String>,
    distribution_hash: Option<String>,
    checkpoint_sha256: Option<String>,
    wager: String,
    hit_rate: ParityShare,
    rtp: ParityShare,
    round_count: u32,
    event_count: u32,
    required_event_capabilities: Vec<EventCapability>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
struct ParityManifest {
    fixtures: Vec<ParityFixtureEntry>,
}

fn sha256_hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

#[test]
fn sdk_golden_fixtures_stay_valid_and_compact() {
    let dir = fixtures_dir();
    let update = std::env::var_os("UPDATE_SDK_GOLDEN_FIXTURES").is_some();
    if update {
        fs::create_dir_all(&dir).unwrap();
    }

    let mut manifest_entries = Vec::new();

    // Verify existing v1 illustrative golden fixture.
    let v1_bytes = include_bytes!("../../examples/fixtures/lines-v1.tar");
    let v1_pkg = read_package(v1_bytes.as_slice(), Some("win")).unwrap();
    assert_eq!(v1_pkg.total_weight, 4);
    assert_eq!(v1_pkg.event_count, 10);
    let v1_hit_rate = Share::new(v1_pkg.hit_weight, v1_pkg.total_weight).unwrap();
    let v1_rtp = Share::new(
        u64::try_from(v1_pkg.weighted_return).unwrap(),
        v1_pkg.total_weight * 1_000_000,
    )
    .unwrap();
    manifest_entries.push(ParityFixtureEntry {
        id: "lines-v1".into(),
        path: "libs/emotiona/export/examples/fixtures/lines-v1.tar".into(),
        version: 1,
        kind: "v1-illustrative".into(),
        math_hash: None,
        plan_hash: None,
        run_hash: None,
        distribution_hash: None,
        checkpoint_sha256: None,
        wager: "1000000".into(),
        hit_rate: ParityShare::from(&v1_hit_rate),
        rtp: ParityShare::from(&v1_rtp),
        round_count: v1_pkg.pool.len() as u32,
        event_count: u32::try_from(v1_pkg.event_count).unwrap(),
        required_event_capabilities: vec![],
    });

    for spec in SPECS {
        let generated = (spec.build)();
        assert!(
            generated.len() < MAX_FIXTURE_BYTES,
            "{} is {} bytes (must be < {} bytes)",
            spec.filename,
            generated.len(),
            MAX_FIXTURE_BYTES
        );
        let path = dir.join(spec.filename);
        if update {
            fs::write(&path, &generated).unwrap();
        }
        let committed = fs::read(&path).unwrap_or_else(|err| {
            panic!(
                "missing golden fixture {}: {err} (run with UPDATE_SDK_GOLDEN_FIXTURES=1)",
                path.display()
            )
        });
        assert_eq!(
            committed, generated,
            "committed fixture {} drifted from Rust generator",
            spec.filename
        );
        let parsed = read_run_package(committed.as_slice(), None)
            .unwrap_or_else(|err| panic!("Rust reader rejected {}: {err}", spec.filename));
        assert_eq!(parsed.version, spec.expected_version, "{}", spec.filename);
        assert_eq!(
            parsed.required_event_capabilities, spec.expected_capabilities,
            "{}",
            spec.filename
        );
        assert_eq!(parsed.total_mass, share(1, 1), "{}", spec.filename);
        assert_eq!(parsed.kind, Kind::Verified, "{}", spec.filename);

        manifest_entries.push(ParityFixtureEntry {
            id: spec.filename.trim_end_matches(".tar").into(),
            path: format!("libs/emotiona/export/tests/fixtures/{}", spec.filename),
            version: parsed.version,
            kind: match parsed.kind {
                Kind::Verified => "verified".into(),
                Kind::Development => "development".into(),
            },
            math_hash: Some(parsed.math_hash.clone()),
            plan_hash: Some(parsed.plan_hash.clone()),
            run_hash: Some(parsed.run_hash.clone()),
            distribution_hash: parsed.distribution_hash.clone(),
            checkpoint_sha256: parsed
                .supplements
                .replay_evidence
                .then(|| sha256_hex(&parsed.checkpoint)),
            wager: parsed.wager.0.to_string(),
            hit_rate: ParityShare::from(&parsed.hit_rate),
            rtp: ParityShare::from(&parsed.rtp),
            round_count: parsed.pool.len() as u32,
            event_count: parsed.event_count,
            required_event_capabilities: parsed.required_event_capabilities.clone(),
        });
    }

    let manifest = ParityManifest {
        fixtures: manifest_entries,
    };
    let manifest_path = dir.join("parity-manifest.json");
    let rendered = format!("{}\n", serde_json::to_string_pretty(&manifest).unwrap());
    if update {
        fs::write(&manifest_path, &rendered).unwrap();
    }
    let committed_manifest_text = fs::read_to_string(&manifest_path).unwrap_or_else(|err| {
        panic!(
            "missing parity manifest {}: {err} (run with UPDATE_SDK_GOLDEN_FIXTURES=1)",
            manifest_path.display()
        )
    });
    let committed_manifest: ParityManifest =
        serde_json::from_str(&committed_manifest_text).unwrap();
    assert_eq!(
        committed_manifest, manifest,
        "committed parity-manifest.json drifted from Rust read_package/read_run_package output"
    );
}

// ---------------------------------------------------------------------------
// Adversarial mutation matrix (21 vectors shared with @emotiona/consumer)
// ---------------------------------------------------------------------------

const TAR_BLOCK: usize = 512;

fn unpack_tar(archive: &[u8]) -> Vec<(String, Vec<u8>)> {
    let mut parts = Vec::new();
    let mut offset = 0;
    while offset + TAR_BLOCK <= archive.len() {
        let header = &archive[offset..offset + TAR_BLOCK];
        if header.iter().all(|&b| b == 0) {
            break;
        }
        let name_end = header[..100].iter().position(|&b| b == 0).unwrap_or(100);
        let path = String::from_utf8(header[..name_end].to_vec()).unwrap();
        let size_str = std::str::from_utf8(&header[124..135]).unwrap();
        let size = usize::from_str_radix(size_str, 8).unwrap();
        let body_start = offset + TAR_BLOCK;
        let body = archive[body_start..body_start + size].to_vec();
        parts.push((path, body));
        offset = body_start + size.next_multiple_of(TAR_BLOCK);
    }
    parts
}

fn pack_tar_with_header_hook(
    parts: &[(String, Vec<u8>)],
    mut mutate_header: impl FnMut(usize, &mut [u8; TAR_BLOCK]),
) -> Vec<u8> {
    let mut out = Vec::new();
    for (idx, (path, body)) in parts.iter().enumerate() {
        let mut header = Header::new_ustar();
        header.set_path(path).unwrap();
        header.set_size(body.len() as u64);
        header.set_entry_type(tar::EntryType::Regular);
        let mut raw = [0u8; TAR_BLOCK];
        raw.copy_from_slice(header.as_bytes());
        mutate_header(idx, &mut raw);
        // Recompute checksum unless hook already wrote a custom checksum.
        let sum: u32 = raw
            .iter()
            .enumerate()
            .map(|(i, &b)| u32::from(if (148..156).contains(&i) { b' ' } else { b }))
            .sum();
        let cksum = format!("{sum:06o}\0 ");
        raw[148..156].copy_from_slice(cksum.as_bytes());
        out.extend_from_slice(&raw);
        out.extend_from_slice(body);
        let pad = (TAR_BLOCK - (body.len() % TAR_BLOCK)) % TAR_BLOCK;
        out.extend(std::iter::repeat_n(0u8, pad));
    }
    out.extend(std::iter::repeat_n(0u8, 2 * TAR_BLOCK));
    out
}

fn canonical_line(value: &Value) -> Vec<u8> {
    let mut sorted = value.clone();
    sorted.sort_all_objects();
    let mut bytes = serde_json::to_vec(&sorted).unwrap();
    bytes.push(b'\n');
    bytes
}

fn parse_ndjson(bytes: &[u8]) -> Vec<Value> {
    std::str::from_utf8(bytes)
        .unwrap()
        .trim_end_matches('\n')
        .split('\n')
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

fn encode_ndjson(records: &[Value]) -> Vec<u8> {
    let mut out = Vec::new();
    for rec in records {
        out.extend(canonical_line(rec));
    }
    out
}

fn repack_with_recomputed_digests(
    archive: &[u8],
    mutate: impl FnOnce(&mut Value, &mut Vec<(String, Vec<u8>)>),
) -> Vec<u8> {
    let mut parts = unpack_tar(archive);
    let mut manifest: Value = serde_json::from_slice(&parts[0].1).unwrap();
    mutate(&mut manifest, &mut parts);
    let files = manifest["files"].as_array_mut().unwrap();
    for (idx, (_, body)) in parts.iter().skip(1).enumerate() {
        if let Some(entry) = files.get_mut(idx) {
            entry["bytes"] = json!(body.len().to_string());
            entry["sha256"] = json!(sha256_hex(body));
        }
    }
    parts[0].1 = canonical_line(&manifest);
    pack_tar_with_header_hook(&parts, |_, _| {})
}

#[test]
fn adversarial_mutation_matrix_is_rejected_by_rust_reader() {
    let dir = fixtures_dir();
    let v2 = fs::read(dir.join("run-v2-core.tar")).unwrap();
    let v3 = fs::read(dir.join("run-v3-supplemented.tar")).unwrap();
    let v6 = fs::read(dir.join("run-v6-fitted.tar")).unwrap();
    let v8 = fs::read(dir.join("run-v8-composed-per-bucket.tar")).unwrap();
    let v8_alt = fs::read(dir.join("run-v8-alternate-wager.tar")).unwrap();

    // 1. Bad TAR checksum
    let mut bad_cksum = v2.clone();
    bad_cksum[148] = if bad_cksum[148] == b'0' { b'1' } else { b'0' };

    // 2. Non-zero TAR block padding
    let mut nonzero_padding = v2.clone();
    let manifest_size = unpack_tar(&v2)[0].1.len();
    assert_ne!(manifest_size % TAR_BLOCK, 0);
    nonzero_padding[TAR_BLOCK + manifest_size] = 0x01;

    // 3. Trailing archive bytes after EOF trailer
    let mut trailing_bytes = v2.clone();
    trailing_bytes.push(0x00);

    // 4. Path traversal (../definition.json)
    let path_traversal = {
        let parts = unpack_tar(&v2);
        pack_tar_with_header_hook(&parts, |idx, raw| {
            if idx == 1 {
                raw[..100].fill(0);
                let bad = b"../definition.json";
                raw[..bad.len()].copy_from_slice(bad);
            }
        })
    };

    // 5. PAX extended header (typeflag = 'x')
    let pax_header = {
        let parts = unpack_tar(&v2);
        pack_tar_with_header_hook(&parts, |idx, raw| {
            if idx == 0 {
                raw[156] = b'x';
            }
        })
    };

    // 6. Manifest SHA-256 mismatch
    let manifest_sha_mismatch = {
        let mut parts = unpack_tar(&v2);
        parts[1].1[0] ^= 0x01;
        pack_tar_with_header_hook(&parts, |_, _| {})
    };

    // 7. Unsorted JSON keys
    let unsorted_keys = {
        let mut parts = unpack_tar(&v2);
        let text = std::str::from_utf8(&parts[0].1).unwrap();
        assert!(text.starts_with("{\"files\":"));
        let unsorted = format!(
            "{{\"version\":2,{}",
            text[1..].replacen(",\"version\":2", "", 1)
        );
        parts[0].1 = unsorted.into_bytes();
        pack_tar_with_header_hook(&parts, |_, _| {})
    };

    // 8. Duplicate Unicode-escaped JSON key (vers\u0069on)
    let duplicate_escaped_key = {
        let mut parts = unpack_tar(&v2);
        let text = std::str::from_utf8(&parts[0].1).unwrap();
        assert!(text.contains("\"version\":2"));
        parts[0].1 = text
            .replacen("\"version\":2", "\"vers\\u0069on\":2,\"version\":2", 1)
            .into_bytes();
        pack_tar_with_header_hook(&parts, |_, _| {})
    };

    // 9. Float bare number token (1.0)
    let float_token = repack_with_recomputed_digests(&v2, |_, parts| {
        let text = std::str::from_utf8(&parts[2].1).unwrap();
        assert!(text.contains("\"roundVersion\":1"));
        parts[2].1 = text
            .replacen("\"roundVersion\":1", "\"roundVersion\":1.0", 1)
            .into_bytes();
    });

    // 10. Evaluator 8 vs non-Evaluator-8 cap violation (oversized >256 KiB NDJSON record & definition.json on non-Eval-8)
    let non_v8_cap_violation = repack_with_recomputed_digests(&v2, |_, parts| {
        let oversized_record = format!("{{\"padding\":\"{}\"}}\n", "a".repeat(260 * 1024));
        parts[4].1 = oversized_record.into_bytes();
    });
    let non_v8_definition_cap_violation = repack_with_recomputed_digests(&v2, |m, parts| {
        let mut strip = String::from("[\"A\"");
        for _ in 0..70_000 {
            strip.push_str(",\"A\"");
        }
        strip.push(']');
        let oversized_def = format!(
            "[\"emotiona-lines-math\",1,1,1,1,\"base\",[\"A\"],[{strip},[\"A\"],[\"A\"],[\"A\"],[\"A\"]],[],[]]\n"
        );
        assert!(oversized_def.len() > 256 * 1024 + 1 && oversized_def.len() < 1024 * 1024);
        let def_bytes = oversized_def.into_bytes();
        m["mathHash"] = json!(sha256_hex(&def_bytes[..def_bytes.len() - 1]));
        parts[1].1 = def_bytes;
    });
    assert!(
        read_run_package(non_v8_definition_cap_violation.as_slice(), None).is_err(),
        "Rust read_run_package unexpectedly accepted >256 KiB non-Evaluator-8 definition.json"
    );

    // 11. Tampered planHash
    let bad_plan_hash = repack_with_recomputed_digests(&v2, |m, _| {
        m["planHash"] = json!("0".repeat(64));
    });

    // 12. Tampered runHash
    let bad_run_hash = repack_with_recomputed_digests(&v2, |m, _| {
        m["runHash"] = json!("0".repeat(64));
    });

    // 13. Tampered distributionHash
    let bad_distribution_hash = repack_with_recomputed_digests(&v6, |m, _| {
        m["distributionHash"] = json!("0".repeat(64));
    });

    // 14. Tampered checkpointSha256 in replay-evidence.json
    let bad_checkpoint_sha = repack_with_recomputed_digests(&v3, |_, parts| {
        let replay = parts
            .iter_mut()
            .find(|(p, _)| p == "replay-evidence.json")
            .unwrap();
        let mut obj: Value = serde_json::from_slice(&replay.1).unwrap();
        obj["checkpointSha256"] = json!("0".repeat(64));
        replay.1 = canonical_line(&obj);
    });

    // 15. Wrong archiveVersion
    let wrong_version = repack_with_recomputed_digests(&v2, |m, _| {
        m["version"] = json!(3);
    });

    // 16. Undeclared EventCapability
    let undeclared_capability = repack_with_recomputed_digests(&v8, |m, _| {
        m["requiredEventCapabilities"] = json!([
            "feature-transitions",
            "scoped-variables",
            "grid-transformations"
        ]);
    });

    // 17. Altered pool weight breaking totalMass = 1/1
    let bad_pool_weight = repack_with_recomputed_digests(&v2, |_, parts| {
        let mut rows = parse_ndjson(&parts[3].1);
        rows[0]["weight"] = json!({ "denominator": "999", "numerator": "1" });
        parts[3].1 = encode_ndjson(&rows);
    });

    // 18. Altered math-report.json
    let bad_math_report = repack_with_recomputed_digests(&v3, |_, parts| {
        let report = parts
            .iter_mut()
            .find(|(p, _)| p == "math-report.json")
            .unwrap();
        let mut obj: Value = serde_json::from_slice(&report.1).unwrap();
        obj["odds"]["roundCount"] = json!(999);
        report.1 = canonical_line(&obj);
    });

    // 19. Altered replay-evidence.json
    let bad_replay_evidence = repack_with_recomputed_digests(&v3, |_, parts| {
        let replay = parts
            .iter_mut()
            .find(|(p, _)| p == "replay-evidence.json")
            .unwrap();
        let mut obj: Value = serde_json::from_slice(&replay.1).unwrap();
        obj["eventCount"] = json!(999);
        replay.1 = canonical_line(&obj);
    });

    // 20. Event ledger running-total / payout mismatch
    let bad_event_ledger = repack_with_recomputed_digests(&v2, |_, parts| {
        let mut rounds = parse_ndjson(&parts[4].1);
        rounds[0]["events"][0]["runningTotal"] = json!("1");
        parts[4].1 = encode_ndjson(&rounds);
    });

    // 21. Mismatched manifest.wager on AlternateWager archive
    let bad_manifest_wager = repack_with_recomputed_digests(&v8_alt, |m, _| {
        m["wager"] = json!("2000000");
    });

    let cases: &[(&str, Vec<u8>)] = &[
        ("01-bad-tar-checksum", bad_cksum),
        ("02-nonzero-tar-padding", nonzero_padding),
        ("03-trailing-archive-bytes", trailing_bytes),
        ("04-path-traversal", path_traversal),
        ("05-pax-extended-header", pax_header),
        ("06-manifest-sha256-mismatch", manifest_sha_mismatch),
        ("07-unsorted-json-keys", unsorted_keys),
        ("08-duplicate-unicode-escaped-key", duplicate_escaped_key),
        ("09-float-bare-number-token", float_token),
        ("10-non-eval8-cap-violation", non_v8_cap_violation),
        ("11-tampered-plan-hash", bad_plan_hash),
        ("12-tampered-run-hash", bad_run_hash),
        ("13-tampered-distribution-hash", bad_distribution_hash),
        ("14-tampered-checkpoint-sha256", bad_checkpoint_sha),
        ("15-wrong-archive-version", wrong_version),
        ("16-undeclared-event-capability", undeclared_capability),
        ("17-altered-pool-weight-mass", bad_pool_weight),
        ("18-altered-math-report", bad_math_report),
        ("19-altered-replay-evidence", bad_replay_evidence),
        ("20-event-ledger-running-total", bad_event_ledger),
        ("21-mismatched-manifest-wager", bad_manifest_wager),
    ];

    assert_eq!(cases.len(), 21);
    for (name, bytes) in cases {
        let res = read_run_package(bytes.as_slice(), None);
        assert!(
            res.is_err(),
            "Rust read_run_package unexpectedly accepted adversarial vector {name}"
        );
    }
}

// ---------------------------------------------------------------------------
// Version 9 visual kit
// ---------------------------------------------------------------------------

const V9_FIXTURE: &str = "run-v9-visual-kit.tar";
/// Symbol that only the Hold & Spin mode draws. Its ID is legal in the contract
/// but not in archive record IDs.
const FEATURE_ONLY_SYMBOL: &str = "_GEM.1";
// 16x16 indexed-color PNG and lossless WebP that browsers decode.
const COIN_PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQAgMAAABinRfyAAAACVBMVEUQJB491qP30GtvIhB1AAAANklEQVR42mNgAANGByDBGgAkREOARNhUoFDUUgcG1qyVAQyiq1aFQAgwFywBVgJRDNYGNgAIAPUiDJ+ccWedAAAAAElFTkSuQmCC";
const ACE_WEBP: &str = "UklGRhgAAABXRUJQVlA4TAwAAAAvD8ADACh077vW/wA=";
const GEM_SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M12 2 22 12 12 22 2 12Z" fill="#72e0d1"/></svg>"##;
const LOGO_SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 32"><rect width="96" height="32" rx="8" fill="#21473b"/><circle cx="48" cy="16" r="10" fill="#f7d06b"/></svg>"##;

fn v9_visual_kit() -> VisualKitBundle {
    use base64::{Engine as _, engine::general_purpose::STANDARD};

    let asset = |mime, bytes: &[u8]| validate_asset(mime, bytes).unwrap();
    let logo = asset(AssetMimeType::Svg, LOGO_SVG.as_bytes());
    let ace = asset(AssetMimeType::Webp, &STANDARD.decode(ACE_WEBP).unwrap());
    let coin = asset(AssetMimeType::Png, &STANDARD.decode(COIN_PNG).unwrap());
    let gem = asset(AssetMimeType::Svg, GEM_SVG.as_bytes());
    let symbol =
        |id: &str, name: &str, color: &str, icon, art: &ValidatedAsset, fit| VisualKitSymbol {
            id: id.into(),
            name: name.into(),
            color: Some(color.into()),
            icon: Some(str::to_owned(icon)),
            artwork: Some(art.to_asset_ref(fit)),
        };
    let manifest = VisualKitManifest {
        version: VISUAL_KIT_MANIFEST_VERSION,
        theme_kit: VisualThemeKit::preset_defaults(ThemePresetId::EmeraldVelvet),
        symbols: vec![
            symbol(
                "A",
                "Ace",
                "#f7d06b",
                "A",
                &ace,
                Some(SymbolArtworkFit::Cover),
            ),
            symbol("COIN", "Coin", "#3dd6a3", "$", &coin, None),
            symbol(FEATURE_ONLY_SYMBOL, "Gem", "#72e0d1", "◆", &gem, None),
        ],
        logo: Some(logo.to_asset_ref(None)),
    };
    let assets = [logo, ace, coin, gem]
        .map(|asset| (asset.asset_id.clone(), asset))
        .into();
    VisualKitBundle::new(manifest, assets).unwrap()
}

fn build_v9_visual_kit() -> Vec<u8> {
    let mut draft = composed_draft();
    draft["id"] = json!("sdk-v9-visual-kit");
    let feature = &mut draft["modes"][1];
    feature["symbols"] = json!(["A", "COIN", FEATURE_ONLY_SYMBOL]);
    feature["independentWeights"] = json!([["A", 30], ["COIN", 60], [FEATURE_ONLY_SYMBOL, 10]]);
    build_composed_per_bucket(&draft, "sdk-v9-visual-kit", 2, Some(&v9_visual_kit()))
}

/// `sdk_golden_fixtures_stay_valid_and_compact` covers drift, version and math parity.
#[test]
fn v9_visual_kit_fixture_restores_the_kit_and_rejects_tampering() {
    let committed = fs::read(fixtures_dir().join(V9_FIXTURE)).unwrap();

    let package = read_run_package(committed.as_slice(), None).unwrap();
    let selected = package.pool[0].ordinal;
    let replay = read_run_package(committed.as_slice(), Some(selected)).unwrap();
    assert!(replay.round.is_some());
    assert_eq!(package.visual_kit, Some(v9_visual_kit()));
    let parts = unpack_tar(&committed);
    let paths: Vec<&str> = parts.iter().map(|(path, _)| path.as_str()).collect();
    assert_eq!(
        paths[5..8],
        [
            "math-report.json",
            "replay-evidence.json",
            "visual-kit.json"
        ]
    );
    assert_eq!(paths.len(), 12);
    assert!(paths[8..].is_sorted());

    let rejected = |label: &str, bytes: Vec<u8>| {
        assert!(
            read_run_package(bytes.as_slice(), None).is_err(),
            "{label} was accepted"
        );
    };
    let header = |change: &dyn Fn(&mut [u8; TAR_BLOCK])| {
        pack_tar_with_header_hook(&parts, |index, raw| {
            if index == 8 {
                change(raw);
            }
        })
    };
    // Untampered repacks still open, so each rejection below has one cause.
    for control in [
        header(&|_| {}),
        repack_with_recomputed_digests(&committed, |_, _| {}),
    ] {
        read_run_package(control.as_slice(), None).unwrap();
    }
    rejected("USTAR prefix", header(&|raw| raw[345] = b'x'));
    rejected("link entry", header(&|raw| raw[156] = b'2'));
    rejected(
        "path traversal",
        header(&|raw| raw[..3].copy_from_slice(b"../")),
    );
    rejected("trailing bytes", [committed.as_slice(), b"\0"].concat());
    rejected("asset padding", {
        let mut bytes = committed.clone();
        let at = bytes.len() - 2 * TAR_BLOCK - 1;
        assert_eq!(bytes[at], 0);
        bytes[at] = 1;
        bytes
    });
    rejected(
        "version downgrade",
        repack_with_recomputed_digests(&committed, |manifest, _| {
            manifest["version"] = json!(8);
        }),
    );
    rejected(
        "unlisted asset",
        repack_with_recomputed_digests(&committed, |manifest, _| {
            manifest["files"].as_array_mut().unwrap().pop();
        }),
    );
    rejected(
        "unknown symbol",
        repack_with_recomputed_digests(&committed, |_, parts| {
            let mut kit: Value = serde_json::from_slice(&parts[7].1).unwrap();
            kit["symbols"][2]["id"] = json!("_GEM.2");
            parts[7].1 = canonical_line(&kit);
        }),
    );
}

#[test]
fn strict_ustar_rejects_non_octal_size_nonzero_metadata_and_nonzero_eof_trailer() {
    let v2 = fs::read(fixtures_dir().join("run-v2-core.tar")).unwrap();
    let parts = unpack_tar(&v2);

    // Control repack succeeds, so each rejection below tests one USTAR invariant.
    let control = pack_tar_with_header_hook(&parts, |_, _| {});
    read_run_package(control.as_slice(), None).unwrap();

    // 1. GNU base-256 binary size encoding (high bit 0x80) in header[124..136].
    let gnu_base256_size = pack_tar_with_header_hook(&parts, |idx, raw| {
        if idx == 0 {
            let len = parts[0].1.len() as u64;
            let mut encoded = [0u8; 12];
            encoded[0] = 0x80;
            encoded[4..12].copy_from_slice(&len.to_be_bytes());
            raw[124..136].copy_from_slice(&encoded);
        }
    });
    let err = read_run_package(gnu_base256_size.as_slice(), None).unwrap_err();
    assert!(
        err.to_string().contains("expected octal USTAR size"),
        "GNU base-256 size: {err}"
    );

    // 2. Space-terminated octal size (header[135] = b' ') instead of NUL terminator.
    let space_terminated_size = pack_tar_with_header_hook(&parts, |idx, raw| {
        if idx == 0 {
            raw[135] = b' ';
        }
    });
    let err = read_run_package(space_terminated_size.as_slice(), None).unwrap_err();
    assert!(
        err.to_string().contains("expected octal USTAR size"),
        "space-terminated size: {err}"
    );

    // 2b. Non-octal digit ('8') with a valid NUL terminator (isolates octal digit validation).
    let non_octal_digit_size = pack_tar_with_header_hook(&parts, |idx, raw| {
        if idx == 0 {
            assert_eq!(raw[135], 0);
            raw[124] = b'8';
        }
    });
    let err = read_run_package(non_octal_digit_size.as_slice(), None).unwrap_err();
    assert!(
        err.to_string().contains("expected octal USTAR size"),
        "non-octal digit size: {err}"
    );

    // 3. Non-zero linkname[157..257] and non-zero pad[500..512] on a regular ('0') entry.
    for (label, offset, byte) in [("nonzero linkname", 157, b'x'), ("nonzero pad", 500, 0x01)] {
        let mutated = pack_tar_with_header_hook(&parts, |idx, raw| {
            if idx == 1 {
                raw[offset] = byte;
            }
        });
        let err = read_run_package(mutated.as_slice(), None).unwrap_err();
        assert!(
            err.to_string().contains("expected regular USTAR file"),
            "{label}: {err}"
        );
    }

    // 4. Non-zero byte inside either 512-byte block of the 1024-byte EOF trailer.
    for (label, tail_offset) in [
        ("first EOF trailer block", 2 * TAR_BLOCK),
        ("second EOF trailer block", TAR_BLOCK),
    ] {
        let mut mutated = v2.clone();
        let at = mutated.len() - tail_offset;
        assert_eq!(mutated[at], 0);
        mutated[at] = 0x01;
        let err = read_run_package(mutated.as_slice(), None).unwrap_err();
        assert!(
            err.to_string().contains("nonzero TAR padding or trailer"),
            "{label}: {err}"
        );
    }
}
