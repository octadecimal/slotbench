//! The six-symbol cascading math package for Mechanaria (`falling-six`):
//! `low-1`, `low-2`, `low-3`, `high-1`, `high-2`, and `top` on a 5x3 grid
//! with five left-to-right paylines (`line`), a scatter rule (`feature`),
//! and `cascade` up to 8 times on Evaluator 8.
//!
//! Set `FALLING_SIX_OUT` to a folder to write `falling-six.tar`, `identity.json`,
//! and six recorded sample rounds (`loss.json`, `feature.json`, `big-win.json`,
//! `one-win.json`, `two-wins.json`, `just-the-bet.json`).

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
    resolution::{ResolvedSnapshot, read_canonical_lines, resolve_lines},
    round::{Rules, play_resolved_round},
    stream::Seed,
};
use emotiona_export::{
    EventCapability, Kind, Origin, RunPackage, Supplements, encode_run_package_with_supplements,
    read_run_package,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

const SHA256: &str = "1d39fb5cf669156d186dba5bdc81fac41938ca398bd6bde43eb46ce7d497352d";
const MAX_BYTES: usize = 2 * 1024 * 1024;
const WAGER: u64 = 1_000_000;
const SYMBOLS: [&str; 6] = ["low-1", "low-2", "low-3", "high-1", "high-2", "top"];

/// Payout plan in tenths of a wager (stored in millionths) and percent of rounds:
/// 43% hit rate, 96% RTP.
const PLAN: [(u64, u64); 6] = [
    (0, 57),
    (500_000, 24),
    (1_000_000, 6),
    (5_500_000, 10),
    (7_500_000, 2),
    (8_000_000, 1),
];

fn falling_six_game() -> Value {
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
        { "symbolId": "low-1", "count": 3, "amount": ["0.5"], "quantize": "exact" },
        { "symbolId": "low-1", "count": 4, "amount": ["1"], "quantize": "exact" },
        { "symbolId": "low-1", "count": 5, "amount": ["2"], "quantize": "exact" },
        { "symbolId": "low-2", "count": 3, "amount": ["0.5"], "quantize": "exact" },
        { "symbolId": "low-2", "count": 4, "amount": ["1.5"], "quantize": "exact" },
        { "symbolId": "low-2", "count": 5, "amount": ["3"], "quantize": "exact" },
        { "symbolId": "low-3", "count": 3, "amount": ["1"], "quantize": "exact" },
        { "symbolId": "low-3", "count": 4, "amount": ["2"], "quantize": "exact" },
        { "symbolId": "low-3", "count": 5, "amount": ["4"], "quantize": "exact" },
        { "symbolId": "high-1", "count": 3, "amount": ["1.5"], "quantize": "exact" },
        { "symbolId": "high-1", "count": 4, "amount": ["3"], "quantize": "exact" },
        { "symbolId": "high-1", "count": 5, "amount": ["6"], "quantize": "exact" },
        { "symbolId": "high-2", "count": 3, "amount": ["2"], "quantize": "exact" },
        { "symbolId": "high-2", "count": 4, "amount": ["4"], "quantize": "exact" },
        { "symbolId": "high-2", "count": 5, "amount": ["8"], "quantize": "exact" }
    ]);
    json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "falling-six",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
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
                        { "count": 3, "amount": (3 * WAGER).to_string() },
                        { "count": 4, "amount": (6 * WAGER).to_string() },
                        { "count": 5, "amount": (10 * WAGER).to_string() }
                    ]
                }
            ]
        },
        "gridEffects": {
            "repeat": "cascade",
            "limit": 8,
            "refill": [
                ["low-1", 65],
                ["low-2", 50],
                ["low-3", 20],
                ["high-1", 8],
                ["high-2", 5],
                ["top", 2]
            ],
            "actions": []
        }
    })
}

fn resolve(game: &Value) -> ResolvedSnapshot {
    resolve_lines(&game.to_string()).expect("falling-six game should resolve for Studio import")
}

fn share(numerator: u64, denominator: u64) -> Share {
    Share::new(numerator, denominator).expect("valid rational share")
}

fn build() -> Vec<u8> {
    let snapshot = resolve(&falling_six_game());
    let exacts: Vec<Value> = PLAN
        .iter()
        .map(|&(payout, percent)| {
            json!({
                "payout": payout.to_string(),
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
    .expect("valid PlanInput");
    let run = Generation::prepare(
        &snapshot,
        &plan,
        Settings {
            seed_prefix: *b"falling-six-demo-seed-01",
            seed_budget: 32768,
            evidence_seeds: 512,
            enumeration_limit: 4096,
            max_retained: 300,
            retention_policy: RetentionPolicy::PerBucket,
        },
    )
    .expect("Generation::prepare should succeed");
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..32768)
        .expect("scan should succeed");
    encode_run_package_with_supplements(
        Kind::Verified,
        Origin {
            run_id: "mechanaria-falling-six".to_owned(),
            revision_id: Some("rev-1".to_owned()),
            input_digest: snapshot.math_hash().to_owned(),
            result_digest: sha256(&discovery.checkpoint().expect("checkpoint")),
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
    .expect("encode_run_package_with_supplements should succeed")
}

fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn recorded_rounds(archive: &[u8]) -> Vec<String> {
    let mut archive = tar::Archive::new(archive);
    for entry in archive.entries().expect("tar entries") {
        let mut entry = entry.expect("tar entry");
        if entry.path().expect("entry path").as_ref() == Path::new("events.ndjson") {
            let mut text = String::new();
            entry.read_to_string(&mut text).expect("read events.ndjson");
            return text.lines().map(str::to_owned).collect();
        }
    }
    panic!("the package has no events");
}

fn events(round: &Value) -> &[Value] {
    round["events"].as_array().expect("round events array")
}

fn grid_of(round: &Value) -> Vec<Vec<String>> {
    let revealed = events(round)
        .iter()
        .find(|event| event["payload"]["kind"] == "grid-revealed")
        .expect("round has grid-revealed");
    parse_grid(&revealed["payload"]["columns"])
}

fn parse_grid(columns: &Value) -> Vec<Vec<String>> {
    columns
        .as_array()
        .expect("grid columns array")
        .iter()
        .map(|reel| {
            reel.as_array()
                .expect("reel array")
                .iter()
                .map(|cell| cell.as_str().expect("symbol string").to_owned())
                .collect()
        })
        .collect()
}

fn applied_wins(round: &Value) -> Vec<Value> {
    let candidates: Vec<Value> = events(round)
        .iter()
        .filter(|event| event["payload"]["kind"] == "win-rules-evaluated")
        .flat_map(|event| {
            event["payload"]["candidates"]
                .as_array()
                .expect("candidates array")
                .clone()
        })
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

fn winning_steps_count(round: &Value) -> usize {
    events(round)
        .iter()
        .filter(|event| {
            event["payload"]["kind"] == "win-rules-evaluated"
                && event["payload"]["candidates"]
                    .as_array()
                    .expect("candidates array")
                    .iter()
                    .any(|c| c["disposition"] == "accepted")
        })
        .count()
}

fn cascade_count(round: &Value) -> usize {
    events(round)
        .iter()
        .filter(|event| event["payload"]["kind"] == "grid-transformed")
        .count()
}

fn write(folder: &Path, archive: &[u8], package: &RunPackage) {
    let rounds: Vec<(String, Value)> = recorded_rounds(archive)
        .into_iter()
        .map(|line| {
            let round = serde_json::from_str(&line).expect("valid round JSON");
            (line, round)
        })
        .collect();
    let loss = &rounds
        .iter()
        .find(|(_, r)| r["total"] == "0" && applied_wins(r).is_empty())
        .expect("a losing round")
        .0;
    let feature = &rounds
        .iter()
        .find(|(_, r)| has_rule(r, "feature"))
        .expect("a feature round")
        .0;
    let big_win = &rounds
        .iter()
        .find(|(_, r)| {
            let total: u64 = r["total"].as_str().expect("total").parse().expect("u64");
            total >= 8 * WAGER && winning_steps_count(r) >= 4
        })
        .expect("a big-win round with at least four wins in a row")
        .0;
    let one_win = &rounds
        .iter()
        .find(|(_, r)| winning_steps_count(r) == 1 && !has_rule(r, "feature"))
        .expect("a one-win round")
        .0;
    let two_wins = &rounds
        .iter()
        .find(|(_, r)| {
            let total: u64 = r["total"].as_str().expect("total").parse().expect("u64");
            let first_step_total: u64 = r["events"]
                .as_array()
                .expect("events")
                .iter()
                .find(|e| e["payload"]["kind"] == "win-rules-evaluated")
                .and_then(|e| e["payload"]["candidates"].as_array())
                .map(|cands| {
                    cands
                        .iter()
                        .filter(|c| c["disposition"] == "accepted")
                        .map(|c| {
                            c["amount"]
                                .as_str()
                                .expect("amount")
                                .parse::<u64>()
                                .expect("u64")
                        })
                        .sum()
                })
                .unwrap_or(0);
            winning_steps_count(r) == 2
                && !has_rule(r, "feature")
                && first_step_total <= WAGER
                && total > WAGER
        })
        .expect("a two-wins round whose second win brings it above the bet")
        .0;
    let just_the_bet = &rounds
        .iter()
        .find(|(_, r)| r["total"].as_str() == Some("1000000"))
        .expect("a round whose total is exactly the bet")
        .0;

    fs::create_dir_all(folder.join("rounds")).expect("create rounds directory");
    fs::write(folder.join("falling-six.tar"), archive).expect("write falling-six.tar");
    let identity = json!({
        "archive": "falling-six.tar",
        "sha256": sha256(archive),
        "mathHash": package.math_hash,
    });
    fs::write(
        folder.join("identity.json"),
        format!("{}\n", serde_json::to_string_pretty(&identity).unwrap()),
    )
    .expect("write identity.json");
    fs::write(folder.join("rounds/loss.json"), format!("{loss}\n")).expect("write loss.json");
    fs::write(folder.join("rounds/feature.json"), format!("{feature}\n"))
        .expect("write feature.json");
    fs::write(folder.join("rounds/big-win.json"), format!("{big_win}\n"))
        .expect("write big-win.json");
    fs::write(folder.join("rounds/one-win.json"), format!("{one_win}\n"))
        .expect("write one-win.json");
    fs::write(folder.join("rounds/two-wins.json"), format!("{two_wins}\n"))
        .expect("write two-wins.json");
    fs::write(
        folder.join("rounds/just-the-bet.json"),
        format!("{just_the_bet}\n"),
    )
    .expect("write just-the-bet.json");
}

#[test]
fn opens_in_studio_import_without_changes() {
    let snapshot = resolve(&falling_six_game());
    let reopened = read_canonical_lines(snapshot.canonical_math())
        .expect("canonical math should reopen cleanly");
    assert_eq!(reopened.math_hash(), snapshot.math_hash());

    // Verify a deterministic round replays identically from the reopened snapshot.
    let seed: Seed = [0x42; 32];
    let direct = play_resolved_round(&snapshot, seed, Rules::default()).expect("direct play");
    let via_canonical =
        play_resolved_round(&reopened, seed, Rules::default()).expect("canonical play");
    assert_eq!(direct.total(), via_canonical.total());
    assert_eq!(
        serde_json::to_value(&direct).expect("direct json"),
        serde_json::to_value(&via_canonical).expect("canonical json")
    );
}

#[test]
fn builds_the_same_verified_package_every_time() {
    let archive = build();
    assert!(archive == build(), "two builds differ");
    let package = read_run_package(archive.as_slice(), None).expect("read_run_package");
    if let Some(folder) = std::env::var_os("FALLING_SIX_OUT") {
        write(Path::new(&folder), &archive, &package);
    }
    assert_eq!(sha256(&archive), SHA256);
    assert!(
        archive.len() <= MAX_BYTES,
        "archive size {} exceeds {MAX_BYTES}",
        archive.len()
    );
    assert_eq!(package.kind, Kind::Verified);
    assert!(package.supplements.math_report && package.supplements.replay_evidence);
    assert!(!package.supplements.visual_kit);
    assert_eq!(
        package.required_event_capabilities,
        vec![EventCapability::GridTransformations]
    );
    assert!(package.seed_shortfalls.is_empty());

    let odds: BTreeMap<Amount, Share> = PLAN
        .iter()
        .map(|&(payout, percent)| (Amount(payout), share(percent, 100)))
        .collect();
    assert_eq!(package.payout_weights, odds);
    assert_eq!(package.total_mass, share(1, 1));
    assert_eq!(package.rtp, share(96, 100));

    let rounds: Vec<Value> = recorded_rounds(&archive)
        .into_iter()
        .map(|line| serde_json::from_str(&line).expect("valid round JSON"))
        .collect();
    assert_eq!(rounds.len(), package.pool.len());

    // At least 200 distinct rounds by initial grid and applied wins, not only by seed.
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

    // Compute hit rate, RTP, and >=3-wins-in-a-row probability directly from pool weights.
    let mut total_mass = Share::zero();
    let mut hit_mass = Share::zero();
    let mut rtp_mass = Share::zero();
    let mut ge3_wins_mass = Share::zero();
    for (pool_round, round) in package.pool.iter().zip(&rounds) {
        let total: u64 = round["total"]
            .as_str()
            .expect("total")
            .parse()
            .expect("u64 total");
        total_mass = &total_mass + &pool_round.weight;
        if total > 0 {
            hit_mass = &hit_mass + &pool_round.weight;
        }
        let payout_wagers = share(total, WAGER);
        let weighted_payout = &pool_round.weight * &payout_wagers;
        rtp_mass = &rtp_mass + &weighted_payout;
        if winning_steps_count(round) >= 3 {
            ge3_wins_mass = &ge3_wins_mass + &pool_round.weight;
        }
        assert!(
            cascade_count(round) < 8,
            "round reached the eighth fall ({} cascades)",
            cascade_count(round)
        );
    }
    assert_eq!(total_mass, share(1, 1));
    assert_eq!(rtp_mass, share(96, 100));
    assert!(
        share(35, 100) <= hit_mass && hit_mass <= share(50, 100),
        "hit rate {hit_mass:?} outside [35/100, 50/100]"
    );
    assert!(
        ge3_wins_mass >= share(1, 15),
        "three-wins-in-a-row probability {ge3_wins_mass:?} below 1/15"
    );
}

#[test]
fn all_six_symbols_appear_on_every_reel_and_win() {
    let rounds = recorded_rounds(&build());
    let mut seen_on_reel: [BTreeSet<String>; 5] = Default::default();
    let mut winning_symbols = BTreeSet::new();
    for line in &rounds {
        let round: Value = serde_json::from_str(line).expect("valid round JSON");
        for (reel, column) in grid_of(&round).into_iter().enumerate() {
            for symbol in column {
                seen_on_reel[reel].insert(symbol);
            }
        }
        for win in applied_wins(&round) {
            winning_symbols.insert(win["symbolId"].as_str().expect("symbolId").to_owned());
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
fn every_fall_follows_the_cascade_rule() {
    let rounds = recorded_rounds(&build());
    let mut total_cascades = 0usize;
    let mut kinds = BTreeSet::new();

    for line in &rounds {
        let round: Value = serde_json::from_str(line).expect("valid round JSON");
        assert_eq!(round["evaluatorVersion"], 8);
        assert_eq!(round["dimensions"], json!({ "reels": 5, "rows": 3 }));

        let mut current_grid: Option<Vec<Vec<String>>> = None;
        let mut last_candidates: Vec<Value> = Vec::new();
        let mut last_accepted_cells: BTreeSet<[usize; 2]> = BTreeSet::new();
        let mut unpaid_win_ids: BTreeSet<String> = BTreeSet::new();
        let mut drawn_sequences: BTreeSet<u64> = BTreeSet::new();
        let mut pending_post_fall_eval = false;
        let mut cascades_in_round = 0usize;

        for event in events(&round) {
            let seq = event["sequence"].as_u64().expect("sequence");
            let payload = &event["payload"];
            let kind = payload["kind"].as_str().expect("event kind");
            kinds.insert(kind.to_owned());

            match kind {
                "round-started" => {
                    assert_eq!(payload["dimensions"], json!({ "reels": 5, "rows": 3 }));
                }
                "drawn" => {
                    drawn_sequences.insert(seq);
                }
                "grid-revealed" => {
                    current_grid = Some(parse_grid(&payload["columns"]));
                }
                "win-rules-evaluated" => {
                    assert!(
                        unpaid_win_ids.is_empty(),
                        "previous accepted wins must be awarded before next evaluation"
                    );
                    pending_post_fall_eval = false;
                    let grid = current_grid
                        .as_ref()
                        .expect("grid must stand before win evaluation");
                    last_candidates = payload["candidates"]
                        .as_array()
                        .expect("candidates array")
                        .clone();
                    last_accepted_cells.clear();
                    for candidate in &last_candidates {
                        if candidate["disposition"] == "accepted" {
                            let id = candidate["id"].as_str().expect("win id").to_owned();
                            unpaid_win_ids.insert(id);
                            let symbol = candidate["symbolId"].as_str().expect("symbolId");
                            for pos in candidate["positions"].as_array().expect("positions") {
                                let pair = pos.as_array().expect("pos pair");
                                let reel = pair[0].as_u64().expect("reel") as usize;
                                let row = pair[1].as_u64().expect("row") as usize;
                                assert_eq!(grid[reel][row], symbol);
                                last_accepted_cells.insert([reel, row]);
                            }
                        }
                    }
                }
                "award-applied" => {
                    let id = payload["id"].as_str().expect("award id");
                    assert!(
                        unpaid_win_ids.remove(id),
                        "award {id} must match an unpaid accepted win"
                    );
                    let win = last_candidates
                        .iter()
                        .find(|c| c["id"] == id)
                        .expect("award names a recorded candidate");
                    assert_eq!(win["disposition"], "accepted");
                    assert_eq!(event["delta"], win["amount"]);
                }
                "grid-transformed" => {
                    cascades_in_round += 1;
                    total_cascades += 1;
                    assert_eq!(payload["operation"], "cascade");
                    assert_eq!(payload["held"], json!([]));
                    assert_eq!(payload["collected"], "0");
                    assert!(
                        unpaid_win_ids.is_empty(),
                        "all awards must precede grid-transformed"
                    );
                    assert!(
                        !last_accepted_cells.is_empty(),
                        "cascade must follow accepted wins"
                    );

                    let standing = current_grid
                        .as_ref()
                        .expect("grid must stand before cascade");
                    let before = parse_grid(&payload["before"]);
                    let after = parse_grid(&payload["after"]);
                    assert_eq!(&before, standing, "cascade must start from standing grid");

                    // Survivors in each reel keep their order and settle at the bottom.
                    for (reel, (before_col, after_col)) in before.iter().zip(&after).enumerate() {
                        let survivors: Vec<&String> = before_col
                            .iter()
                            .enumerate()
                            .filter(|&(row, _)| !last_accepted_cells.contains(&[reel, row]))
                            .map(|(_, sym)| sym)
                            .collect();
                        let removed_count = before_col.len() - survivors.len();
                        let bottom_after: Vec<&String> =
                            after_col[removed_count..].iter().collect();
                        assert_eq!(
                            bottom_after, survivors,
                            "survivors on reel {reel} did not keep order at bottom"
                        );
                    }

                    // One drawn symbol for each cell taken away.
                    let draw_seqs = payload["drawSequences"]
                        .as_array()
                        .expect("drawSequences array");
                    assert_eq!(
                        draw_seqs.len(),
                        last_accepted_cells.len(),
                        "drawSequences count must equal removed cell count"
                    );
                    for ds in draw_seqs {
                        let draw_seq = ds.as_u64().expect("draw sequence");
                        assert!(
                            drawn_sequences.contains(&draw_seq),
                            "draw sequence {draw_seq} was not drawn before cascade"
                        );
                    }

                    // `positions` lists exactly the cells whose symbol differs before and after.
                    let mut expected_diff = BTreeSet::new();
                    for reel in 0..5 {
                        for row in 0..3 {
                            if before[reel][row] != after[reel][row] {
                                expected_diff.insert([reel, row]);
                            }
                        }
                    }
                    let recorded_positions: BTreeSet<[usize; 2]> = payload["positions"]
                        .as_array()
                        .expect("positions array")
                        .iter()
                        .map(|pos| {
                            let pair = pos.as_array().expect("pos pair");
                            [
                                pair[0].as_u64().expect("reel") as usize,
                                pair[1].as_u64().expect("row") as usize,
                            ]
                        })
                        .collect();
                    assert_eq!(
                        recorded_positions, expected_diff,
                        "grid-transformed.positions must match cells differing before/after"
                    );

                    current_grid = Some(after);
                    pending_post_fall_eval = true;
                }
                "round-completed" => {
                    assert!(
                        !pending_post_fall_eval,
                        "missing win-rules-evaluated after grid-transformed"
                    );
                    assert!(
                        unpaid_win_ids.is_empty(),
                        "unpaid accepted wins remaining at round-completed"
                    );
                }
                _ => {}
            }
        }
        assert!(cascades_in_round < 8, "round reached eighth fall");
    }

    assert!(total_cascades > 0, "expected cascades in package");
    assert_eq!(
        kinds,
        [
            "award-applied",
            "drawn",
            "grid-revealed",
            "grid-transformed",
            "round-completed",
            "round-started",
            "spin-started",
            "win-rules-evaluated",
        ]
        .map(str::to_owned)
        .into()
    );
}
