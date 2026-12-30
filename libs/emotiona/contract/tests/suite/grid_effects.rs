use emotiona_contract::{
    Amount,
    feasibility::{DiversityMinima, ExactTarget, PlanInput, Share},
    generation::{Generation, Settings},
    resolution::{read_canonical_lines, resolve_lines},
    round::{RoundError, Rules, play_resolved_round},
};
use serde_json::{Value, json, to_value};

fn draft(loop_kind: &str, refill: &str, actions: Value) -> Value {
    let mut draft: Value =
        serde_json::from_str(include_str!("../fixtures/free-spins-v5.json")).unwrap();
    draft["evaluatorVersion"] = json!(7);
    draft.as_object_mut().unwrap().remove("freeSpins");
    draft["gridEffects"] = json!({
        "repeat": loop_kind,
        "limit": 1,
        "refill": [[refill, 1]],
        "actions": actions,
    });
    draft
}

#[test]
fn topology_and_normalized_grid_choices_match_the_shared_identity() {
    let fixture: Value =
        serde_json::from_str(include_str!("../fixtures/grid-effects-v7-identity.json")).unwrap();
    let snapshot = resolve_lines(&fixture["draft"].to_string()).unwrap();
    assert_eq!(snapshot.math_hash(), fixture["hash"].as_str().unwrap());
    let math: Value = serde_json::from_slice(snapshot.canonical_math()).unwrap();
    assert_eq!(math[2][1], 6);
    assert_eq!(math[3]["refill"], json!([["a", 1], ["star", 3]]));
    assert_eq!(
        math[3]["actions"][1]["values"],
        json!([["3000000", 1], ["5000000", 3]])
    );
    let reopened = read_canonical_lines(snapshot.canonical_math()).unwrap();
    assert_eq!(reopened.math_hash(), snapshot.math_hash());
}

#[test]
fn cascades_remove_wins_and_replay_the_refill_from_canonical_math() {
    let mut input = draft("cascade", "a", json!([]));
    input["winRules"]["rules"]
        .as_array_mut()
        .unwrap()
        .truncate(1);
    let snapshot = resolve_lines(&input.to_string()).unwrap();
    let replay = play_resolved_round(&snapshot, [0; 32], Rules::default()).unwrap();
    assert_eq!(replay.total(), Amount(2_000_000).into());
    let inspected = to_value(&replay).unwrap();
    let transformed = inspected["events"]
        .as_array()
        .unwrap()
        .iter()
        .find(|event| event["payload"]["action"] == "cascade")
        .unwrap();
    assert_eq!(
        transformed["payload"]["before"][0],
        json!(["star", "star", "star"])
    );
    assert_eq!(transformed["payload"]["after"][0], json!(["a", "a", "a"]));
    assert_eq!(
        transformed["payload"]["drawSequences"]
            .as_array()
            .unwrap()
            .len(),
        15
    );
    let reopened = read_canonical_lines(snapshot.canonical_math()).unwrap();
    assert_eq!(
        inspected,
        to_value(play_resolved_round(&reopened, [0; 32], Rules::default()).unwrap()).unwrap()
    );
}

#[test]
fn maximum_return_wraps_grid_effects_and_settles_through_the_last_transform() {
    let mut input = draft("cascade", "a", json!([]));
    input["winRules"]["rules"]
        .as_array_mut()
        .unwrap()
        .truncate(1);
    let rules = Rules {
        cap: Some(Amount(1_000_000)),
        ..Rules::default()
    };
    let baseline = resolve_lines(&input.to_string()).unwrap();
    let hard_stop = play_resolved_round(&baseline, [0; 32], rules).unwrap();
    let capped = json!({"version":1,"kind":"capped-continuation"});
    input["maximumReturnPolicy"] = capped.clone();
    let snapshot = resolve_lines(&input.to_string()).unwrap();
    let canonical: Value = serde_json::from_slice(snapshot.canonical_math()).unwrap();
    assert_eq!(canonical[0], "emotiona-maximum-return-math");
    assert_eq!(canonical[1][0], "emotiona-grid-effects-math");
    assert_eq!(canonical[2], capped);
    assert_ne!(baseline.math_hash(), snapshot.math_hash());

    let reopened = read_canonical_lines(snapshot.canonical_math()).unwrap();
    let replay = play_resolved_round(&reopened, [0; 32], rules).unwrap();
    assert!(replay.events().len() > hard_stop.events().len());
    let evidence = to_value(&replay).unwrap();
    assert_eq!(evidence["evaluatorVersion"], 7);
    assert_eq!(
        evidence["maximumReturn"],
        json!({
            "policy": capped, "rawAward": "2000000", "creditedAward": "1000000", "poolEligible": true
        })
    );
    assert_eq!(
        evidence,
        to_value(play_resolved_round(&snapshot, [0; 32], rules).unwrap()).unwrap()
    );
}

#[test]
fn respins_keep_sticky_cells_and_credit_weighted_coins_once() {
    let snapshot = resolve_lines(
        &draft(
            "respin",
            "a",
            json!([
                {"id":"hold", "kind":"hold", "select":{"kind":"position","column":0,"row":0}},
                {"id":"coin", "kind":"collect", "select":{"kind":"random"},
                    "values":[["3000000",1],["5000000",3]]}
            ]),
        )
        .to_string(),
    )
    .unwrap();
    let replay = play_resolved_round(&snapshot, [0; 32], Rules::default()).unwrap();
    let ledger = to_value(replay).unwrap();
    let events = ledger["events"].as_array().unwrap();
    let respin = events
        .iter()
        .find(|event| event["payload"]["action"] == "respin")
        .unwrap();
    assert_eq!(respin["payload"]["after"][0], json!(["star", "a", "a"]));
    let coin = events
        .iter()
        .find(|event| event["payload"]["action"] == "coin")
        .unwrap();
    let draws = coin["payload"]["drawSequences"].as_array().unwrap();
    assert_eq!(draws.len(), 2);
    let ticket = events[draws[1].as_u64().unwrap() as usize]["payload"]["value"]
        .as_u64()
        .unwrap();
    assert_eq!(
        coin["payload"]["collected"],
        if ticket == 0 { "3000000" } else { "5000000" }
    );
}

#[test]
fn a_cascade_exceeding_its_limit_remains_unclassified() {
    let mut input = draft("cascade", "star", json!([]));
    input["winRules"]["rules"]
        .as_array_mut()
        .unwrap()
        .truncate(1);
    let snapshot = resolve_lines(&input.to_string()).unwrap();
    assert!(matches!(
        play_resolved_round(&snapshot, [0; 32], Rules::default()),
        Err(RoundError::GridRepeatLimit)
    ));
    let run = generation(&snapshot, 4_000_000);
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..2).unwrap();
    assert_eq!(discovery.unclassified_attempts(), 2);
    assert_eq!(discovery.outcomes().count(), 0);
    let decisions = run.recent_seed_decisions(&discovery, 48).unwrap();
    assert_eq!(decisions.len(), 2);
    assert!(decisions.iter().all(|d| {
        !d.kept
            && d.payout.is_none()
            && d.reason == emotiona_contract::generation::SeedDecisionReason::Unclassified
    }));
}

fn generation(
    snapshot: &emotiona_contract::resolution::ResolvedSnapshot,
    payout: u64,
) -> Generation<'_> {
    Generation::prepare(
        snapshot,
        &PlanInput {
            cap: Amount(20_000_000),
            hit_rate: None,
            rtp: None,
            exacts: vec![ExactTarget {
                payout: Amount(payout),
                probability: Share::new(1, 1).unwrap(),
                minima: DiversityMinima::default(),
            }],
            ranges: vec![],
        },
        Settings {
            seed_prefix: [0; 24],
            seed_budget: 2,
            evidence_seeds: 2,
            enumeration_limit: 100,
            max_retained: 2,
            retention_policy: Default::default(),
        },
    )
    .unwrap()
}

#[test]
fn actions_compose_in_order_and_topology_keeps_inactive_cells_fixed() {
    let mut input = draft(
        "respin",
        "a",
        json!([
            {"id":"mystery", "kind":"mystery", "select":{"kind":"position","column":0,"row":0}},
            {"id":"expand", "kind":"expand", "select":{"kind":"symbol","id":"a"}},
            {"id":"remove", "kind":"remove", "select":{"kind":"position","column":0,"row":2}},
            {"id":"refill", "kind":"refill", "select":{"kind":"all"}}
        ]),
    );
    input["winRules"]["layout"] = json!({"heights":[3,3,3,3,3],"inactive":[[0,1]]});
    input["winRules"]["rules"].as_array_mut().unwrap().remove(0);
    let snapshot = resolve_lines(&input.to_string()).unwrap();
    let ledger =
        to_value(play_resolved_round(&snapshot, [0; 32], Rules::default()).unwrap()).unwrap();
    let first_grid_changes: Vec<_> = ledger["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|event| event["payload"]["kind"] == "grid-transformed")
        .take(5)
        .map(|event| event["payload"]["after"][0].clone())
        .collect();
    assert_eq!(
        first_grid_changes,
        [
            json!(["a", "star", "star"]),
            json!(["a", "star", "a"]),
            json!(["a", "star", null]),
            json!(["a", "star", "a"]),
            json!(["a", "star", "a"]),
        ]
    );
}

#[test]
fn cascade_gravity_drops_surviving_symbols_and_respects_sticky_and_inactive_barriers() {
    let input = json!({
        "version": 1,
        "evaluatorVersion": 7,
        "streamVersion": 1,
        "id": "cascade-barrier-physics",
        "modeId": "base",
        "modes": [{
            "id": "base",
            "symbols": ["a", "b", "c", "star"],
            "strips": [
                ["a", "star", "b"],
                ["a", "star", "b"],
                ["a", "star", "b"],
                ["b"],
                ["b"]
            ],
            "lines": [
                { "id": "bottom", "rows": [2, 2, 2, 2, 2] },
                { "id": "post-drop", "rows": [0, 0, 1, 0, 0] }
            ],
            "awards": [
                { "symbolId": "b", "count": 5, "amount": ["2"], "quantize": "exact" },
                { "symbolId": "a", "count": 3, "amount": ["5"], "quantize": "exact" }
            ]
        }],
        "winRules": {
            "layout": { "heights": [3, 3, 3, 3, 3], "inactive": [[1, 1]] },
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
        },
        "gridEffects": {
            "repeat": "cascade",
            "limit": 2,
            "refill": [["c", 1]],
            "actions": [
                { "id": "sticky-mid", "kind": "hold", "select": { "kind": "position", "column": 0, "row": 1 } }
            ]
        }
    });
    let snapshot = resolve_lines(&input.to_string()).unwrap();

    // Find a deterministic seed where reels 0..3 all land at stop 0: ["a", "star", "b"].
    let (replay, ledger) = (0_u32..512)
        .find_map(|s| {
            let mut seed = [0_u8; 32];
            seed[..4].copy_from_slice(&s.to_be_bytes());
            let round = play_resolved_round(&snapshot, seed, Rules::default()).unwrap();
            let value = to_value(&round).unwrap();
            let revealed = value["events"]
                .as_array()
                .unwrap()
                .iter()
                .find(|ev| ev["payload"]["kind"] == "grid-revealed")
                .unwrap();
            if revealed["payload"]["stops"] == json!([0, 0, 0, 0, 0]) {
                Some((round, value))
            } else {
                None
            }
        })
        .expect("found seed landing stop 0 on reels 0..3");

    let cascade = ledger["events"]
        .as_array()
        .unwrap()
        .iter()
        .find(|ev| ev["payload"]["action"] == "cascade")
        .expect("cascade event");

    // Reel 0: [0,1] is sticky "star", so [0,0]="a" cannot fall past it; [0,2] refills with "c".
    assert_eq!(cascade["payload"]["after"][0], json!(["a", "star", "c"]));
    // Reel 1: [1,1] is inactive (keeps its underlying strip symbol "star" as an immovable barrier),
    // so [1,0]="a" cannot fall past it; [1,2] refills with "c".
    assert_eq!(cascade["payload"]["after"][1], json!(["a", "star", "c"]));
    // Reel 2: no barrier, so "a" drops 0->1, "star" drops 1->2, and [2,0] refills with "c".
    assert_eq!(cascade["payload"]["after"][2], json!(["c", "a", "star"]));

    // Bottom line (5x "b" = 2M) triggers cascade; post-drop line [0,0,1,0,0] now has 3x "a" (5M).
    assert_eq!(replay.total(), Amount(7_000_000).into());
}

#[test]
fn collect_sums_every_selected_coin_cell_into_one_credit() {
    let mut input = draft(
        "respin",
        "a",
        json!([
            {
                "id": "multi-coin",
                "kind": "collect",
                "select": { "kind": "symbol", "id": "star" },
                "values": [["3000000", 1], ["5000000", 3]]
            }
        ]),
    );
    // Exactly 3 "star" cells on reel 0; all other reels land "a" (no line/scatter wins).
    input["modes"][0]["strips"] = json!([["star"], ["a"], ["a"], ["a"], ["a"]]);
    input["winRules"]["rules"] = json!([{
        "id": "never-wins",
        "kind": "scatter",
        "direction": "left-to-right",
        "minimum": 15,
        "priority": 0,
        "exclusive": false,
        "overlap": true,
        "within": "highest",
        "symbols": ["star"],
        "awards": [{ "count": 15, "amount": "1000000" }]
    }]);
    let snapshot = resolve_lines(&input.to_string()).unwrap();
    let replay = play_resolved_round(&snapshot, [7; 32], Rules::default()).unwrap();
    let ledger = to_value(&replay).unwrap();
    let events = ledger["events"].as_array().unwrap();

    let collect = events
        .iter()
        .find(|ev| ev["payload"]["action"] == "multi-coin")
        .expect("collect transform event");
    let draws = collect["payload"]["drawSequences"].as_array().unwrap();
    let draw_sequences: Vec<usize> = draws
        .iter()
        .map(|seq| seq.as_u64().unwrap() as usize)
        .collect();
    assert_eq!(
        draw_sequences.len(),
        3,
        "must draw one coin for each of the 3 star cells"
    );
    let distinct_draws: std::collections::BTreeSet<usize> =
        draw_sequences.iter().copied().collect();
    assert_eq!(
        distinct_draws.len(),
        3,
        "all 3 coin draws must reference distinct draw events"
    );

    let expected_sum: u64 = draw_sequences
        .iter()
        .map(|&seq| {
            let payload = &events[seq]["payload"];
            assert_eq!(payload["kind"], "drawn");
            let ticket = payload["value"].as_u64().unwrap();
            if ticket == 0 { 3_000_000 } else { 5_000_000 }
        })
        .sum();
    let expected_str = expected_sum.to_string();
    assert_eq!(collect["payload"]["collected"], json!(expected_str));

    let awards: Vec<&Value> = events
        .iter()
        .filter(|ev| ev["payload"]["kind"] == "award-applied")
        .collect();
    assert_eq!(
        awards.len(),
        1,
        "multi-coin collect must emit exactly one combined award-applied event"
    );
    assert_eq!(awards[0]["delta"], json!(expected_str));
    assert_eq!(replay.total(), Amount(expected_sum).into());
}
