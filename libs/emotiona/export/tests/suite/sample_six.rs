//! The six-symbol math package for finished Mechanaria games:
//! `low-1`, `low-2`, `low-3`, `high-1`, `high-2`, and `top` on a 5x3 grid
//! with five left-to-right paylines (`line`) and a scatter rule (`feature`).
//!
//! Set `SAMPLE_SIX_OUT` to a folder to write `sample-six.tar`, `identity.json`,
//! and three recorded sample rounds (`loss.json`, `line-win.json`, `feature.json`).

use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Read,
    path::Path,
};

use emotiona_contract::{
    Amount,
    feasibility::{PlanInput, Share},
    generation::{Generation, RetentionPolicy, Settings},
    resolution::{ResolvedSnapshot, resolve_lines},
    win_rules,
};
use emotiona_export::{
    Kind, Origin, RunPackage, Supplements, encode_run_package_with_supplements, read_run_package,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

const SHA256: &str = "7595942cc3cabb65e2e48115eb44d1ce2414f8778847850e3f230015f6387a97";
const MAX_BYTES: usize = 2 * 1024 * 1024;
const WAGER: u64 = 1_000_000;
const SYMBOLS: [&str; 6] = ["low-1", "low-2", "low-3", "high-1", "high-2", "top"];

/// Payout plan in whole wagers and percent of rounds:
/// 35% hit rate, 96% RTP.
const PLAN: [(u64, u64); 8] = [
    (0, 65),
    (1, 12),
    (2, 9),
    (3, 6),
    (4, 3),
    (5, 2),
    (8, 2),
    (10, 1),
];

fn sample_six_game() -> Value {
    let strips = json!([
        [
            "low-1", "low-2", "low-3", "high-1", "high-2", "low-1", "low-2", "top", "low-3",
            "high-1", "high-2", "low-1", "low-2", "low-3", "high-1", "high-2", "low-1", "low-2"
        ],
        [
            "low-2", "low-3", "high-1", "low-1", "top", "high-2", "low-2", "low-3", "low-1",
            "high-1", "low-2", "high-2", "low-3", "low-1", "high-1", "high-2", "low-2", "low-3"
        ],
        [
            "low-3", "high-1", "low-1", "high-2", "low-2", "low-3", "low-1", "high-1", "low-2",
            "top", "high-2", "low-3", "low-1", "high-1", "low-2", "high-2", "low-3", "low-1"
        ],
        [
            "high-1", "low-1", "high-2", "low-2", "low-3", "top", "high-1", "low-1", "low-2",
            "high-2", "low-3", "high-1", "low-1", "low-2", "low-3", "high-2", "low-1", "low-2"
        ],
        [
            "high-2", "low-1", "low-2", "low-3", "high-1", "high-2", "low-1", "low-2", "low-3",
            "high-1", "low-1", "top", "high-2", "low-2", "low-3", "high-1", "low-2", "low-3"
        ]
    ]);
    let lines = json!([
        { "id": "middle", "rows": [1, 1, 1, 1, 1] },
        { "id": "top", "rows": [0, 0, 0, 0, 0] },
        { "id": "bottom", "rows": [2, 2, 2, 2, 2] },
        { "id": "v", "rows": [0, 1, 2, 1, 0] },
        { "id": "caret", "rows": [2, 1, 0, 1, 2] }
    ]);
    let awards = json!([
        { "symbolId": "low-1", "count": 3, "amount": ["1"], "quantize": "exact" },
        { "symbolId": "low-1", "count": 4, "amount": ["2"], "quantize": "exact" },
        { "symbolId": "low-1", "count": 5, "amount": ["4"], "quantize": "exact" },
        { "symbolId": "low-2", "count": 3, "amount": ["1"], "quantize": "exact" },
        { "symbolId": "low-2", "count": 4, "amount": ["2"], "quantize": "exact" },
        { "symbolId": "low-2", "count": 5, "amount": ["4"], "quantize": "exact" },
        { "symbolId": "low-3", "count": 3, "amount": ["1"], "quantize": "exact" },
        { "symbolId": "low-3", "count": 4, "amount": ["3"], "quantize": "exact" },
        { "symbolId": "low-3", "count": 5, "amount": ["5"], "quantize": "exact" },
        { "symbolId": "high-1", "count": 3, "amount": ["2"], "quantize": "exact" },
        { "symbolId": "high-1", "count": 4, "amount": ["4"], "quantize": "exact" },
        { "symbolId": "high-1", "count": 5, "amount": ["8"], "quantize": "exact" },
        { "symbolId": "high-2", "count": 3, "amount": ["2"], "quantize": "exact" },
        { "symbolId": "high-2", "count": 4, "amount": ["5"], "quantize": "exact" },
        { "symbolId": "high-2", "count": 5, "amount": ["10"], "quantize": "exact" }
    ]);
    json!({
        "version": 1,
        "evaluatorVersion": 4,
        "streamVersion": 1,
        "id": "sample-six",
        "modeId": "base",
        "modes": [{
            "id": "base",
            "symbols": SYMBOLS,
            "strips": strips,
            "lines": lines,
            "awards": awards
        }],
        "winRules": {
            "between": "sum",
            "stack": "highest",
            "wilds": [],
            "multipliers": [],
            "rules": [
                {
                    "id": "line",
                    "kind": "line",
                    "direction": "left-to-right",
                    "minimum": 3,
                    "priority": 0,
                    "exclusive": false,
                    "overlap": true,
                    "within": "highest-per-path",
                    "symbols": [],
                    "awards": []
                },
                {
                    "id": "feature",
                    "kind": "scatter",
                    "direction": "left-to-right",
                    "minimum": 3,
                    "priority": 0,
                    "exclusive": false,
                    "overlap": true,
                    "within": "highest",
                    "symbols": ["top"],
                    "awards": [
                        { "count": 3, "amount": (4 * WAGER).to_string() },
                        { "count": 4, "amount": (8 * WAGER).to_string() },
                        { "count": 5, "amount": (10 * WAGER).to_string() }
                    ]
                }
            ]
        }
    })
}

fn resolve(game: &Value) -> ResolvedSnapshot {
    resolve_lines(&game.to_string()).unwrap()
}

fn share(numerator: u64, denominator: u64) -> Share {
    Share::new(numerator, denominator).unwrap()
}

fn build() -> Vec<u8> {
    let snapshot = resolve(&sample_six_game());
    let exacts: Vec<Value> = PLAN
        .iter()
        .map(|&(wagers, percent)| {
            json!({
                "payout": (wagers * WAGER).to_string(),
                "probability": {"numerator": percent.to_string(), "denominator": "100"},
                "minima": {"distinctSeeds": 2}
            })
        })
        .collect();
    let plan: PlanInput = serde_json::from_value(json!({
        "cap": (25 * WAGER).to_string(),
        "exacts": exacts,
        "ranges": []
    }))
    .unwrap();
    let run = Generation::prepare(
        &snapshot,
        &plan,
        Settings {
            seed_prefix: *b"sample-six-demo-seed-001",
            seed_budget: 16384,
            evidence_seeds: 0,
            enumeration_limit: 4096,
            max_retained: 300,
            retention_policy: RetentionPolicy::PerBucket,
        },
    )
    .unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..16384).unwrap();
    encode_run_package_with_supplements(
        Kind::Verified,
        Origin {
            run_id: "mechanaria-sample-six".to_owned(),
            revision_id: Some("rev-1".to_owned()),
            input_digest: snapshot.math_hash().to_owned(),
            result_digest: sha256(&discovery.checkpoint().unwrap()),
        },
        &run,
        &snapshot,
        &discovery,
        Supplements {
            math_report: true,
            replay_evidence: true,
            visual_kit: false,
        },
        MAX_BYTES,
    )
    .unwrap()
}

fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn recorded_rounds(archive: &[u8]) -> Vec<String> {
    let mut archive = tar::Archive::new(archive);
    for entry in archive.entries().unwrap() {
        let mut entry = entry.unwrap();
        if entry.path().unwrap().as_ref() == Path::new("events.ndjson") {
            let mut text = String::new();
            entry.read_to_string(&mut text).unwrap();
            return text.lines().map(str::to_owned).collect();
        }
    }
    panic!("the package has no events");
}

fn events(round: &Value) -> &[Value] {
    round["events"].as_array().unwrap()
}

fn grid_of(round: &Value) -> Vec<Vec<String>> {
    let revealed = events(round)
        .iter()
        .find(|event| event["payload"]["kind"] == "grid-revealed")
        .unwrap();
    revealed["payload"]["columns"]
        .as_array()
        .unwrap()
        .iter()
        .map(|reel| {
            reel.as_array()
                .unwrap()
                .iter()
                .map(|cell| cell.as_str().unwrap().to_owned())
                .collect()
        })
        .collect()
}

fn applied_wins(round: &Value) -> Vec<Value> {
    let candidates: Vec<Value> = events(round)
        .iter()
        .filter(|event| event["payload"]["kind"] == "win-rules-evaluated")
        .flat_map(|event| event["payload"]["candidates"].as_array().unwrap().clone())
        .collect();
    events(round)
        .iter()
        .filter(|event| event["payload"]["kind"] == "award-applied")
        .map(|event| {
            let id = &event["payload"]["id"];
            candidates
                .iter()
                .find(|candidate| &candidate["id"] == id)
                .expect("an award names a recorded win")
                .clone()
        })
        .collect()
}

fn has_rule(round: &Value, rule_id: &str) -> bool {
    applied_wins(round)
        .iter()
        .any(|win| win["ruleId"] == rule_id)
}

fn write(folder: &Path, archive: &[u8], package: &RunPackage) {
    let rounds: Vec<(String, Value)> = recorded_rounds(archive)
        .into_iter()
        .map(|line| {
            let round = serde_json::from_str(&line).unwrap();
            (line, round)
        })
        .collect();
    let loss = &rounds
        .iter()
        .find(|(_, r)| r["total"] == "0" && applied_wins(r).is_empty())
        .expect("a losing round")
        .0;
    let line_win = &rounds
        .iter()
        .find(|(_, r)| has_rule(r, "line") && !has_rule(r, "feature"))
        .expect("a line-win round without feature")
        .0;
    let feature = &rounds
        .iter()
        .find(|(_, r)| has_rule(r, "feature"))
        .expect("a feature round")
        .0;

    fs::create_dir_all(folder.join("rounds")).unwrap();
    fs::write(folder.join("sample-six.tar"), archive).unwrap();
    let identity = json!({
        "archive": "sample-six.tar",
        "sha256": sha256(archive),
        "mathHash": package.math_hash,
    });
    fs::write(
        folder.join("identity.json"),
        format!("{}\n", serde_json::to_string_pretty(&identity).unwrap()),
    )
    .unwrap();
    fs::write(folder.join("rounds/loss.json"), format!("{loss}\n")).unwrap();
    fs::write(folder.join("rounds/line-win.json"), format!("{line_win}\n")).unwrap();
    fs::write(folder.join("rounds/feature.json"), format!("{feature}\n")).unwrap();
}

#[test]
fn independent_check_of_win_rules_by_hand() {
    let snapshot = resolve(&sample_six_game());
    let definition = &snapshot.snapshot().definition;
    let rules = snapshot.win_rules().unwrap();

    let actual_lines: Vec<(&str, [usize; 5])> = definition
        .lines
        .iter()
        .map(|line| (line.id.as_str(), line.rows))
        .collect();
    assert_eq!(
        actual_lines,
        [
            ("bottom", [2, 2, 2, 2, 2]),
            ("caret", [2, 1, 0, 1, 2]),
            ("middle", [1, 1, 1, 1, 1]),
            ("top", [0, 0, 0, 0, 0]),
            ("v", [0, 1, 2, 1, 0]),
        ]
    );

    // No line win, fewer than 3 `top` -> 0.
    let loss = [
        ["low-1", "low-2", "low-3"],
        ["high-1", "high-2", "top"],
        ["low-2", "low-3", "low-1"],
        ["high-2", "low-1", "top"],
        ["low-3", "high-1", "low-2"],
    ];
    assert_eq!(win_rules::total(&rules.evaluate(definition, &loss)), 0);

    // 3x `low-1` on `middle` ([1, 1, 1, 1, 1]) only -> 1 * WAGER.
    let middle_low1 = [
        ["low-2", "low-1", "low-3"],
        ["high-1", "low-1", "high-2"],
        ["low-3", "low-1", "low-2"],
        ["high-2", "low-2", "low-3"],
        ["low-1", "high-1", "low-3"],
    ];
    assert_eq!(
        win_rules::total(&rules.evaluate(definition, &middle_low1)),
        u128::from(WAGER)
    );

    // 3x `low-2` on `top` ([0, 0, 0, 0, 0]) only -> 1 * WAGER.
    let top_low2 = [
        ["low-2", "low-1", "low-3"],
        ["low-2", "high-1", "low-1"],
        ["low-2", "high-2", "low-2"],
        ["high-1", "low-2", "high-2"],
        ["low-3", "high-1", "low-1"],
    ];
    assert_eq!(
        win_rules::total(&rules.evaluate(definition, &top_low2)),
        u128::from(WAGER)
    );

    // 3x `high-1` on `bottom` ([2, 2, 2, 2, 2]) only -> 2 * WAGER.
    let bottom_high1 = [
        ["low-1", "low-2", "high-1"],
        ["low-3", "high-2", "high-1"],
        ["low-2", "low-1", "high-1"],
        ["high-2", "low-3", "low-2"],
        ["low-1", "high-2", "low-3"],
    ];
    assert_eq!(
        win_rules::total(&rules.evaluate(definition, &bottom_high1)),
        2 * u128::from(WAGER)
    );

    // 4x `high-2` on `v` ([0, 1, 2, 1, 0]) only -> 5 * WAGER.
    let v_high2 = [
        ["high-2", "low-1", "low-3"],
        ["low-2", "high-2", "low-1"],
        ["low-3", "low-1", "high-2"],
        ["low-1", "high-2", "low-2"],
        ["low-2", "low-3", "low-1"],
    ];
    assert_eq!(
        win_rules::total(&rules.evaluate(definition, &v_high2)),
        5 * u128::from(WAGER)
    );

    // 3x `low-3` on `caret` ([2, 1, 0, 1, 2]) only -> 1 * WAGER.
    let caret_low3 = [
        ["low-1", "low-2", "low-3"],
        ["high-1", "low-3", "low-1"],
        ["low-3", "high-2", "low-2"],
        ["high-2", "low-1", "high-1"],
        ["low-2", "high-1", "low-1"],
    ];
    assert_eq!(
        win_rules::total(&rules.evaluate(definition, &caret_low3)),
        u128::from(WAGER)
    );

    // 3x `low-3` on the three right reels of `middle` -> 0 (left-to-right only).
    let right_to_left_middle = [
        ["low-1", "low-2", "high-1"],
        ["high-2", "low-1", "low-2"],
        ["low-2", "low-3", "high-2"],
        ["high-1", "low-3", "low-1"],
        ["low-1", "low-3", "high-2"],
    ];
    assert_eq!(
        win_rules::total(&rules.evaluate(definition, &right_to_left_middle)),
        0
    );

    // 3x `top` scattered -> `feature` pays 4 * WAGER.
    let three_top = [
        ["top", "low-1", "low-3"],
        ["low-2", "high-1", "low-1"],
        ["low-3", "low-2", "top"],
        ["high-2", "low-1", "low-2"],
        ["low-1", "top", "low-3"],
    ];
    assert_eq!(
        win_rules::total(&rules.evaluate(definition, &three_top)),
        4 * u128::from(WAGER)
    );

    // 4x `top` scattered -> `feature` pays 8 * WAGER.
    let four_top = [
        ["top", "low-1", "low-3"],
        ["low-2", "high-1", "top"],
        ["low-3", "low-2", "low-1"],
        ["high-2", "top", "low-2"],
        ["top", "low-1", "low-3"],
    ];
    assert_eq!(
        win_rules::total(&rules.evaluate(definition, &four_top)),
        8 * u128::from(WAGER)
    );

    // 3x `low-3` on `top` (1 * WAGER) AND 3x `top` scattered (`feature` 4 * WAGER) -> 5 * WAGER.
    let line_and_feature = [
        ["low-3", "low-1", "top"],
        ["low-3", "high-1", "low-2"],
        ["low-3", "top", "low-1"],
        ["high-2", "low-2", "low-1"],
        ["low-1", "high-1", "top"],
    ];
    assert_eq!(
        win_rules::total(&rules.evaluate(definition, &line_and_feature)),
        5 * u128::from(WAGER)
    );
}

#[test]
fn builds_the_same_verified_package_every_time() {
    let archive = build();
    assert!(archive == build(), "two builds differ");
    let package = read_run_package(archive.as_slice(), None).unwrap();
    if let Some(folder) = std::env::var_os("SAMPLE_SIX_OUT") {
        write(Path::new(&folder), &archive, &package);
    }
    assert_eq!(sha256(&archive), SHA256);
    assert!(archive.len() <= MAX_BYTES);
    assert_eq!(package.kind, Kind::Verified);
    assert!(package.supplements.math_report && package.supplements.replay_evidence);
    assert!(!package.supplements.visual_kit);
    assert!(package.required_event_capabilities.is_empty());
    assert!(package.seed_shortfalls.is_empty());

    let odds: BTreeMap<Amount, Share> = PLAN
        .iter()
        .map(|&(wagers, percent)| (Amount(wagers * WAGER), share(percent, 100)))
        .collect();
    assert_eq!(package.payout_weights, odds);
    assert_eq!(package.total_mass, share(1, 1));
    assert_eq!(package.hit_rate, share(35, 100));
    assert_eq!(package.rtp, share(96, 100));

    let rounds: Vec<Value> = recorded_rounds(&archive)
        .into_iter()
        .map(|line| serde_json::from_str(&line).unwrap())
        .collect();
    assert_eq!(rounds.len(), package.pool.len());

    // At least 200 distinct rounds by grid and wins, not only by seed.
    let distinct: BTreeSet<(Vec<Vec<String>>, Vec<String>)> = rounds
        .iter()
        .map(|round| {
            let win_ids = applied_wins(round)
                .into_iter()
                .map(|win| win.to_string())
                .collect();
            (grid_of(round), win_ids)
        })
        .collect();
    assert!(
        distinct.len() >= 200,
        "expected at least 200 distinct rounds, got {}",
        distinct.len()
    );

    // Compute hit rate, RTP, and `feature` probability directly from pool weights and recorded rounds.
    let mut total_mass = Share::zero();
    let mut hit_mass = Share::zero();
    let mut rtp_mass = Share::zero();
    let mut feature_mass = Share::zero();
    for (pool_round, round) in package.pool.iter().zip(&rounds) {
        let total: u64 = round["total"].as_str().unwrap().parse().unwrap();
        total_mass = &total_mass + &pool_round.weight;
        if total > 0 {
            hit_mass = &hit_mass + &pool_round.weight;
        }
        let payout_wagers = share(total, WAGER);
        let weighted_payout = &pool_round.weight * &payout_wagers;
        rtp_mass = &rtp_mass + &weighted_payout;
        if has_rule(round, "feature") {
            feature_mass = &feature_mass + &pool_round.weight;
        }
    }
    assert_eq!(total_mass, share(1, 1));
    assert_eq!(hit_mass, share(35, 100));
    assert_eq!(rtp_mass, share(96, 100));
    assert!(
        share(1, 60) <= feature_mass && feature_mass <= share(1, 20),
        "feature probability {feature_mass:?} outside [1/60, 1/20]"
    );
}

#[test]
fn all_six_symbols_appear_on_every_reel_and_win() {
    let rounds = recorded_rounds(&build());
    let mut seen_on_reel: [BTreeSet<String>; 5] = Default::default();
    let mut winning_symbols = BTreeSet::new();
    for line in &rounds {
        let round: Value = serde_json::from_str(line).unwrap();
        for (reel, column) in grid_of(&round).into_iter().enumerate() {
            for symbol in column {
                seen_on_reel[reel].insert(symbol);
            }
        }
        for win in applied_wins(&round) {
            winning_symbols.insert(win["symbolId"].as_str().unwrap().to_owned());
        }
    }
    for (reel, seen) in seen_on_reel.iter().enumerate() {
        for symbol in SYMBOLS {
            assert!(seen.contains(symbol), "{symbol} missing on reel {reel}");
        }
    }
    for symbol in SYMBOLS {
        assert!(
            winning_symbols.contains(symbol),
            "{symbol} never won a paid award"
        );
    }
}

#[test]
fn every_award_names_a_recorded_win_with_its_cells() {
    let rounds = recorded_rounds(&build());
    let mut kinds = BTreeSet::new();
    for line in &rounds {
        let round: Value = serde_json::from_str(line).unwrap();
        let grid = grid_of(&round);
        let mut wins = Vec::new();
        for event in events(&round) {
            let payload = &event["payload"];
            let kind = payload["kind"].as_str().unwrap();
            kinds.insert(kind.to_owned());
            match kind {
                "win-rules-evaluated" => wins = payload["candidates"].as_array().unwrap().clone(),
                "award-applied" => {
                    let win = wins
                        .iter()
                        .find(|win| win["id"] == payload["id"])
                        .expect("an award names a recorded win");
                    assert_eq!(win["disposition"], "accepted");
                    assert_eq!(event["delta"], win["amount"]);
                    let positions: BTreeSet<[usize; 2]> = win["positions"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|pos| {
                            let pair = pos.as_array().unwrap();
                            [
                                pair[0].as_u64().unwrap() as usize,
                                pair[1].as_u64().unwrap() as usize,
                            ]
                        })
                        .collect();
                    assert!(positions.len() >= 3);
                    let symbol = win["symbolId"].as_str().unwrap();
                    for &[reel, row] in &positions {
                        assert_eq!(grid[reel][row], symbol);
                    }
                    if win["ruleId"] == "feature" {
                        assert_eq!(symbol, "top");
                        for (reel, column) in grid.iter().enumerate() {
                            for (row, cell) in column.iter().enumerate() {
                                if cell == "top" {
                                    assert!(
                                        positions.contains(&[reel, row]),
                                        "feature award missed top at [{reel}, {row}]"
                                    );
                                }
                            }
                        }
                    }
                }
                _ => {}
            }
        }
    }
    assert_eq!(
        kinds,
        [
            "award-applied",
            "drawn",
            "grid-revealed",
            "round-completed",
            "round-started",
            "spin-started",
            "win-rules-evaluated",
        ]
        .map(str::to_owned)
        .into()
    );
}
