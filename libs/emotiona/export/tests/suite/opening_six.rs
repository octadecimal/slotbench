//! The six-symbol math package for Mechanaria in which reels open (`opening-six`):
//! `low-1`, `low-2`, `low-3`, `high-1`, `high-2`, and `top` on a 5x3 grid with
//! five left-to-right paylines, on Evaluator 8. `top` lies only on the three
//! middle reels, stands for every symbol and opens its whole reel after landing.
//!
//! Set `OPENING_SIX_OUT` to a folder to write `opening-six.tar`, `identity.json`,
//! and six recorded sample rounds (`loss.json`, `loss-open.json`, `one-open.json`,
//! `two-open.json`, `big-win.json` with three open reels, `just-the-bet.json`).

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

const SHA256: &str = "84bcf37c79a58cacfa4e5d005c351d390c3d490e48ba64d1cb22840cef491014";
const MAX_BYTES: usize = 2 * 1024 * 1024;
const WAGER: u64 = 1_000_000;
const SYMBOLS: [&str; 6] = ["low-1", "low-2", "low-3", "high-1", "high-2", "top"];
const SEEDS: u32 = 500_000;

/// Payout in millionths of a wager and thousandths of all rounds:
/// 29% hit rate, 96% RTP.
const PLAN: [(u64, u64); 10] = [
    (0, 710),
    (400_000, 41),
    (600_000, 21),
    (1_000_000, 30),
    (1_600_000, 10),
    (2_000_000, 49),
    (3_000_000, 52),
    (5_000_000, 47),
    (9_600_000, 20),
    (10_200_000, 20),
];

fn opening_six_game() -> Value {
    let strips = json!([
        [
            "low-2", "low-1", "low-2", "low-2", "high-2", "low-2", "low-1", "low-1", "low-1",
            "high-1", "low-3", "low-2", "high-2", "low-2", "low-3", "low-1", "high-1", "low-2",
            "low-1", "low-3", "low-2", "low-1", "low-2", "high-1", "low-3", "high-1", "low-2",
            "low-2", "low-2", "high-1", "low-3", "low-1", "low-1", "low-1", "low-2", "high-2",
            "low-1", "high-1", "low-3", "high-2", "low-1", "low-1", "high-1", "low-3", "high-2",
            "low-3", "high-1", "low-3"
        ],
        [
            "low-2", "low-1", "low-1", "high-1", "high-1", "low-3", "low-1", "high-1", "low-2",
            "low-2", "low-2", "low-3", "low-2", "high-1", "high-2", "low-1", "low-3", "high-2",
            "high-1", "low-1", "low-3", "low-2", "low-2", "low-1", "low-3", "low-2", "low-1",
            "low-1", "low-1", "low-1", "low-1", "low-3", "high-1", "high-1", "low-2", "low-3",
            "high-2", "high-2", "low-2", "top", "low-2", "low-1", "low-2", "high-2", "low-3",
            "high-1", "low-2", "low-3"
        ],
        [
            "low-2", "low-3", "low-1", "low-3", "low-2", "low-3", "high-2", "low-2", "low-1",
            "low-1", "low-1", "high-1", "low-3", "low-1", "low-3", "low-2", "low-1", "high-1",
            "low-2", "low-2", "high-1", "high-1", "low-2", "low-1", "low-3", "high-1", "top",
            "low-2", "low-2", "low-3", "high-1", "low-3", "low-1", "high-2", "low-2", "low-3",
            "low-1", "low-1", "high-2", "high-1", "low-1", "low-2", "high-1", "low-1", "high-2",
            "high-2", "low-2", "low-2"
        ],
        [
            "low-2", "low-2", "high-2", "high-1", "low-1", "low-3", "low-1", "low-2", "low-2",
            "high-1", "low-1", "low-1", "low-1", "high-1", "top", "high-2", "low-2", "high-2",
            "low-1", "high-1", "low-3", "low-2", "low-2", "low-3", "low-1", "high-2", "low-1",
            "low-1", "high-1", "low-3", "low-3", "high-1", "low-1", "low-3", "low-2", "low-3",
            "low-2", "low-3", "low-1", "low-2", "low-2", "low-2", "low-2", "low-3", "high-1",
            "high-2", "high-1", "low-1"
        ],
        [
            "low-3", "high-2", "low-1", "low-3", "low-3", "high-2", "high-1", "low-2", "low-3",
            "low-1", "high-1", "low-1", "high-2", "low-2", "high-1", "high-1", "low-2", "low-2",
            "low-2", "high-1", "high-2", "low-2", "high-1", "low-3", "high-2", "low-3", "low-1",
            "low-3", "high-1", "low-1", "low-1", "low-2", "low-2", "low-2", "low-3", "low-2",
            "low-1", "high-1", "low-2", "low-1", "low-1", "low-1", "low-2", "low-1", "low-1",
            "low-3", "low-1", "low-2"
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
        { "symbolId": "low-1", "count": 3, "amount": ["0.4"], "quantize": "exact" },
        { "symbolId": "low-1", "count": 4, "amount": ["1"], "quantize": "exact" },
        { "symbolId": "low-1", "count": 5, "amount": ["2"], "quantize": "exact" },
        { "symbolId": "low-2", "count": 3, "amount": ["0.4"], "quantize": "exact" },
        { "symbolId": "low-2", "count": 4, "amount": ["1"], "quantize": "exact" },
        { "symbolId": "low-2", "count": 5, "amount": ["2"], "quantize": "exact" },
        { "symbolId": "low-3", "count": 3, "amount": ["0.6"], "quantize": "exact" },
        { "symbolId": "low-3", "count": 4, "amount": ["1.6"], "quantize": "exact" },
        { "symbolId": "low-3", "count": 5, "amount": ["3"], "quantize": "exact" },
        { "symbolId": "high-1", "count": 3, "amount": ["1"], "quantize": "exact" },
        { "symbolId": "high-1", "count": 4, "amount": ["2"], "quantize": "exact" },
        { "symbolId": "high-1", "count": 5, "amount": ["5"], "quantize": "exact" },
        { "symbolId": "high-2", "count": 3, "amount": ["1"], "quantize": "exact" },
        { "symbolId": "high-2", "count": 4, "amount": ["3"], "quantize": "exact" },
        { "symbolId": "high-2", "count": 5, "amount": ["6"], "quantize": "exact" }
    ]);
    json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "opening-six",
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
            "wilds": [{ "symbolId": "top", "excludes": [], "ownPay": false }],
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
                }
            ]
        },
        "gridEffects": {
            "repeat": "none",
            "limit": 0,
            "actions": [
                { "id": "open", "kind": "expand", "select": { "kind": "symbol", "id": "top" } }
            ]
        }
    })
}

fn resolve(game: &Value) -> ResolvedSnapshot {
    resolve_lines(&game.to_string()).expect("opening-six game should resolve for Studio import")
}

fn share(numerator: u64, denominator: u64) -> Share {
    Share::new(numerator, denominator).expect("valid rational share")
}

fn build() -> Vec<u8> {
    let snapshot = resolve(&opening_six_game());
    let exacts: Vec<Value> = PLAN
        .iter()
        .map(|&(payout, mille)| {
            json!({
                "payout": payout.to_string(),
                "probability": {"numerator": mille.to_string(), "denominator": "1000"},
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
            seed_prefix: *b"opening-six-demo-seed-01",
            seed_budget: SEEDS,
            evidence_seeds: 512,
            enumeration_limit: 4096,
            max_retained: 300,
            retention_policy: RetentionPolicy::PerBucket,
        },
    )
    .expect("Generation::prepare should succeed");
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..SEEDS)
        .expect("scan should succeed");
    encode_run_package_with_supplements(
        Kind::Verified,
        Origin {
            run_id: "mechanaria-opening-six".to_owned(),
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

/// The reels whose every cell is `top` once the reels have opened.
fn open_reels(round: &Value) -> usize {
    events(round)
        .iter()
        .find(|event| event["payload"]["kind"] == "grid-transformed")
        .map_or(0, |event| {
            parse_grid(&event["payload"]["after"])
                .iter()
                .filter(|reel| reel.iter().all(|symbol| symbol == "top"))
                .count()
        })
}

fn total(round: &Value) -> u64 {
    round["total"]
        .as_str()
        .expect("total")
        .parse()
        .expect("u64 total")
}

fn parsed(archive: &[u8]) -> Vec<Value> {
    recorded_rounds(archive)
        .into_iter()
        .map(|line| serde_json::from_str(&line).expect("valid round JSON"))
        .collect()
}

/// The sample rounds by name: what each holds is all that tells them apart.
type Wanted = (&'static str, fn(&Value) -> bool);
const ROUNDS: [Wanted; 6] = [
    ("loss", |r| total(r) == 0 && open_reels(r) == 0),
    ("loss-open", |r| total(r) == 0 && open_reels(r) == 1),
    ("one-open", |r| total(r) > WAGER && open_reels(r) == 1),
    ("two-open", |r| total(r) > WAGER && open_reels(r) == 2),
    ("big-win", |r| open_reels(r) == 3),
    ("just-the-bet", |r| total(r) == WAGER && open_reels(r) > 0),
];

fn write(folder: &Path, archive: &[u8], package: &RunPackage) {
    fs::create_dir_all(folder.join("rounds")).expect("create rounds directory");
    fs::write(folder.join("opening-six.tar"), archive).expect("write opening-six.tar");
    let identity = json!({
        "archive": "opening-six.tar",
        "sha256": sha256(archive),
        "mathHash": package.math_hash,
    });
    fs::write(
        folder.join("identity.json"),
        format!("{}\n", serde_json::to_string_pretty(&identity).unwrap()),
    )
    .expect("write identity.json");
    let lines = recorded_rounds(archive);
    let rounds = parsed(archive);
    for (name, wanted) in ROUNDS {
        let at = rounds.iter().position(wanted).expect(name);
        fs::write(
            folder.join(format!("rounds/{name}.json")),
            format!("{}\n", lines[at]),
        )
        .expect("write a round");
    }
}

#[test]
fn opens_in_studio_import_without_changes() {
    let snapshot = resolve(&opening_six_game());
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
    if let Some(folder) = std::env::var_os("OPENING_SIX_OUT") {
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
        .map(|&(payout, mille)| (Amount(payout), share(mille, 1000)))
        .collect();
    assert_eq!(package.payout_weights, odds);
    assert_eq!(package.total_mass, share(1, 1));
    assert_eq!(package.rtp, share(96, 100));

    let rounds = parsed(&archive);
    assert_eq!(rounds.len(), package.pool.len());
    for (name, wanted) in ROUNDS {
        assert!(rounds.iter().any(wanted), "no round for {name}");
    }

    let distinct: BTreeSet<(Vec<Vec<String>>, u64)> = rounds
        .iter()
        .map(|round| (grid_of(round), total(round)))
        .collect();
    assert!(distinct.len() >= 200, "{} distinct rounds", distinct.len());

    let mut hit_mass = Share::zero();
    let mut open_mass = Share::zero();
    for (pool_round, round) in package.pool.iter().zip(&rounds) {
        if total(round) > 0 {
            hit_mass = &hit_mass + &pool_round.weight;
        }
        if open_reels(round) > 0 {
            open_mass = &open_mass + &pool_round.weight;
        }
    }
    assert!(share(25, 100) <= hit_mass && hit_mass <= share(35, 100));
    assert!(
        share(1, 6) <= open_mass && open_mass <= share(1, 4),
        "a reel opens with probability {open_mass:?}"
    );
}

#[test]
fn every_opening_follows_the_expand_rule() {
    for round in parsed(&build()) {
        assert_eq!(round["evaluatorVersion"], 8);
        let kinds: Vec<&str> = events(&round)
            .iter()
            .map(|event| event["payload"]["kind"].as_str().expect("event kind"))
            .collect();
        let at = |kind: &str| kinds.iter().position(|k| *k == kind);
        let grid = grid_of(&round);
        let opening: Vec<usize> = (0..5)
            .filter(|&reel| grid[reel].iter().any(|symbol| symbol == "top"))
            .collect();
        assert!(opening.iter().all(|reel| (1..=3).contains(reel)));
        assert_eq!(
            kinds.iter().filter(|k| **k == "grid-transformed").count(),
            usize::from(!opening.is_empty())
        );
        let Some(transformed) = at("grid-transformed") else {
            continue;
        };
        assert!(at("grid-revealed").expect("revealed") < transformed);
        assert!(transformed < at("win-rules-evaluated").expect("evaluated"));
        let payload = &events(&round)[transformed]["payload"];
        assert_eq!(payload["operation"], "expand");
        assert_eq!(parse_grid(&payload["before"]), grid);
        for (reel, column) in parse_grid(&payload["after"]).iter().enumerate() {
            let expected = if opening.contains(&reel) {
                vec!["top".to_owned(); 3]
            } else {
                grid[reel].clone()
            };
            assert_eq!(*column, expected, "reel {reel}");
        }
    }
}
