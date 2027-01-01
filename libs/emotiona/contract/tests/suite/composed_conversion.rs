//! Symbol conversion Free Spins: markers collected during the feature unlock
//! four symbol types in order, which then show the destination symbol. Expected
//! values come from hand calculations and from a second, deliberately separate
//! model of the rules in this file.
use emotiona_contract::{
    Amount,
    composed::{ForcedComposedOptions, fast_outcome_with_draws, forced_composed_round},
    maximum_return::FastRoundOutcome,
    optimization::{GeneSpace, GeneSupport, GeneticSettings, Search, Settings},
    resolution::{ResolvedSnapshot, read_canonical_lines, resolve_lines},
    round::{Completion, GeneratedRound, Payload, RoundError, Variable, play_resolved_round},
    stream::Seed,
};
use serde_json::{Value, json};

const UNIT: u64 = 1_000_000;
const SOURCES: [&str; 4] = ["A", "B", "C", "D"];

fn seed_from_u64(n: u64) -> Seed {
    let mut seed = [0_u8; 32];
    seed[24..].copy_from_slice(&n.to_be_bytes());
    seed
}

fn doc() -> Value {
    serde_json::from_str(include_str!("../fixtures/symbol-conversion-v8.json")).unwrap()
}

/// Feature strips on which markers arrive in bursts, with every source present.
fn busy() -> Value {
    let mut draft = doc();
    draft["modes"][1]["strips"] = json!([
        ["M", "M", "A", "B", "X", "X", "S", "C"],
        ["M", "X", "B", "D", "X", "M", "A", "S"],
        ["M", "C", "X", "S", "X", "A", "B", "X"],
        ["D", "M", "X", "A", "C", "X", "S", "M"],
        ["X", "B", "M", "D", "X", "S", "X", "A"]
    ]);
    draft
}

fn resolve(draft: &Value) -> ResolvedSnapshot {
    resolve_lines(&draft.to_string()).expect("valid symbol conversion")
}

fn play(snapshot: &ResolvedSnapshot, seed: Seed, cap: u64) -> GeneratedRound {
    play_resolved_round(snapshot, seed, snapshot.default_rules(Some(Amount(cap)))).unwrap()
}

fn assert_fast_matches_play(snapshot: &ResolvedSnapshot, seed: Seed, cap: u64) {
    let cap = Amount(cap);
    let played = play_resolved_round(snapshot, seed, snapshot.default_rules(Some(cap)));
    match (played, fast_outcome_with_draws(snapshot, seed, cap)) {
        (Ok(round), Ok((fast, draws))) => {
            let expected = round.maximum_return().map_or(
                FastRoundOutcome {
                    raw_award: round.total(),
                    credited_award: round.total(),
                    pool_eligible: true,
                },
                |policy| FastRoundOutcome {
                    raw_award: policy.raw_award,
                    credited_award: policy.credited_award,
                    pool_eligible: policy.pool_eligible,
                },
            );
            assert_eq!(fast, expected, "seed {seed:?}");
            let drawn = round
                .events()
                .iter()
                .filter(|event| matches!(event.payload, Payload::Drawn { .. }))
                .count();
            assert_eq!(draws, drawn as u64);
        }
        (Err(played), Err(fast)) => assert_eq!(played, fast),
        (played, fast) => panic!("play {played:?} and fast {fast:?} differ"),
    }
}

type Grid = Vec<Vec<Option<String>>>;

#[derive(Clone, Debug)]
struct Spin {
    shown: Grid,
    converted: Grid,
    progress_before: u32,
    progress: u32,
    remaining_after: u32,
    credited: u64,
}

/// Rebuild the feature from revealed grids alone, then hold the ledger to it.
fn model(round: &GeneratedRound) -> Vec<Spin> {
    let mut spins: Vec<Spin> = Vec::new();
    let mut in_feature = false;
    let (mut progress, mut remaining) = (0_u32, 8_u32);
    let mut recorded_progress = Vec::new();
    let mut recorded_remaining = Vec::new();
    let mut expected_progress = vec![0];
    let mut expected_remaining = vec![8];
    let mut transforms: Vec<(Grid, Grid, Vec<[usize; 2]>)> = Vec::new();
    let mut expected_transforms: Vec<(Grid, Grid, Vec<[usize; 2]>)> = Vec::new();
    for event in round.events() {
        match &event.payload {
            Payload::FeatureEntered => in_feature = true,
            Payload::FeatureExited => in_feature = false,
            Payload::SpinStarted if in_feature => {
                remaining -= 1;
                expected_remaining.push(remaining);
            }
            Payload::GridRevealed { columns, .. } if in_feature => {
                let shown: Grid = serde_json::from_value(json!(columns)).unwrap();
                let markers = shown
                    .iter()
                    .flatten()
                    .filter(|cell| cell.as_deref() == Some("M"))
                    .count() as u32;
                let before = progress;
                progress = (progress + markers).min(12);
                if progress != before {
                    expected_progress.push(progress);
                }
                let added = 2 * (progress / 3 - before / 3);
                if added > 0 {
                    remaining += added;
                    expected_remaining.push(remaining);
                }
                let unlocked = &SOURCES[..(progress / 3) as usize];
                let mut converted = shown.clone();
                let mut positions = Vec::new();
                for (reel, column) in converted.iter_mut().enumerate() {
                    for (row, cell) in column.iter_mut().enumerate() {
                        if cell.as_deref().is_some_and(|id| unlocked.contains(&id)) {
                            *cell = Some("S".into());
                            positions.push([reel, row]);
                        }
                    }
                }
                if !positions.is_empty() {
                    expected_transforms.push((shown.clone(), converted.clone(), positions));
                }
                spins.push(Spin {
                    shown,
                    converted,
                    progress_before: before,
                    progress,
                    remaining_after: remaining,
                    credited: 0,
                });
            }
            Payload::VariableSet {
                id,
                value: Variable::Counter(value),
                ..
            } if id == "conversion-progress" => recorded_progress.push(*value),
            Payload::VariableSet {
                id,
                value: Variable::Counter(value),
                ..
            } if id == "spins-remaining" => recorded_remaining.push(*value),
            Payload::GridTransformed(change) => {
                assert_eq!(change.action, "symbol-convert");
                assert_eq!(change.operation, "symbol-convert");
                assert!(change.draw_sequences.is_empty());
                assert!(change.held.is_empty() && change.held_cells.is_empty());
                assert_eq!(change.collected, Amount(0));
                transforms.push((
                    change.before.clone(),
                    change.after.clone(),
                    change.positions.clone(),
                ));
            }
            Payload::AwardApplied { .. } => {
                spins.last_mut().unwrap().credited += event.delta.0;
            }
            _ => {}
        }
    }
    assert_eq!(recorded_progress, expected_progress);
    assert_eq!(recorded_remaining, expected_remaining);
    assert_eq!(transforms, expected_transforms);
    assert_eq!(remaining, 0);
    assert_eq!(spins.len() as u32, 8 + 2 * (progress / 3));
    for spin in &spins {
        let line_of_s = spin
            .converted
            .iter()
            .all(|column| column[0].as_deref() == Some("S"));
        assert_eq!(spin.credited, if line_of_s { 10 * UNIT } else { 0 });
    }
    spins
}

fn find(snapshot: &ResolvedSnapshot, wanted: impl Fn(&[Spin]) -> bool) -> (Seed, Vec<Spin>) {
    (0..400_000)
        .map(seed_from_u64)
        .find_map(|seed| {
            let spins = model(&play(snapshot, seed, 1_000 * UNIT));
            wanted(&spins).then_some((seed, spins))
        })
        .expect("a seed plays the wanted spins")
}

fn column(cells: [&str; 2]) -> Vec<Option<String>> {
    cells.iter().map(|id| Some((*id).to_string())).collect()
}

/// The plan's example: two markers, one spin left. One marker lands, both A
/// symbols on `S A S A S` and two more off the line become S, the line of five S
/// pays 10× and two spins remain.
#[test]
fn a_third_marker_on_the_last_spin_converts_the_line_and_adds_two_spins() {
    let snapshot = resolve(&doc());
    let wanted: Grid = vec![
        column(["S", "A"]),
        column(["A", "M"]),
        column(["S", "X"]),
        column(["A", "A"]),
        column(["S", "X"]),
    ];
    let (seed, spins) = find(&snapshot, |spins| {
        spins.len() > 7 && spins[7].progress_before == 2 && spins[7].shown == wanted
    });
    let last = &spins[7];
    assert_eq!(last.progress, 3);
    assert_eq!(last.remaining_after, 2);
    assert_eq!(last.credited, 10 * UNIT);
    assert_eq!(
        last.converted,
        vec![
            column(["S", "S"]),
            column(["S", "M"]),
            column(["S", "X"]),
            column(["S", "S"]),
            column(["S", "X"]),
        ]
    );
    assert_fast_matches_play(&snapshot, seed, 1_000 * UNIT);
}

#[test]
fn partial_progress_stages_and_the_sixteen_spin_bound_follow_the_counter() {
    let snapshot = resolve(&busy());
    // Two markers, then five more: seven unlocks two types and adds four spins.
    let (_, spins) = find(&snapshot, |spins| {
        spins
            .iter()
            .any(|spin| spin.progress_before == 2 && spin.progress == 7)
    });
    let at = spins
        .iter()
        .position(|spin| spin.progress_before == 2 && spin.progress == 7)
        .unwrap();
    let before = at.checked_sub(1).map_or(8, |i| spins[i].remaining_after);
    assert_eq!(spins[at].remaining_after, before - 1 + 4);
    // Five more finish all four stages, and later markers add nothing.
    let (_, spins) = find(&snapshot, |spins| {
        spins
            .iter()
            .any(|spin| spin.progress_before == 7 && spin.progress == 12)
    });
    assert_eq!(spins.len(), 16);
    assert!(spins.iter().any(|spin| {
        spin.progress_before == 12
            && spin
                .shown
                .iter()
                .flatten()
                .any(|cell| cell.as_deref() == Some("M"))
    }));
}

#[test]
fn the_ledger_and_the_fast_path_follow_the_rules_over_many_seeds() {
    let mut masked = busy();
    masked["layout"] = json!({ "heights": [2, 2, 2, 2, 2], "inactive": [[1, 1], [3, 1]] });
    for draft in [doc(), busy(), masked] {
        let snapshot = resolve(&draft);
        for n in 0..3_000 {
            let seed = seed_from_u64(n);
            let spins = model(&play(&snapshot, seed, 1_000 * UNIT));
            assert!(spins.len() <= 16);
            assert_fast_matches_play(&snapshot, seed, 1_000 * UNIT);
        }
    }
}

#[test]
fn every_maximum_return_policy_agrees_and_a_hard_cap_ends_at_once() {
    for policy in [
        None,
        Some("capped-continuation"),
        Some("natural-limit"),
        Some("pool-exclusion"),
    ] {
        let mut draft = busy();
        if let Some(policy) = policy {
            draft["maximumReturnPolicy"] = json!({ "version": 1, "kind": policy });
        }
        let snapshot = resolve(&draft);
        let mut capped = 0;
        for n in 0..2_000 {
            let seed = seed_from_u64(n);
            let cap = Amount(25 * UNIT);
            if policy != Some("natural-limit") {
                assert_fast_matches_play(&snapshot, seed, cap.0);
            }
            if policy.is_none() {
                let round = play(&snapshot, seed, cap.0);
                if matches!(
                    round.events().last().map(|event| &event.payload),
                    Some(Payload::RoundCompleted {
                        reason: Completion::HardCap
                    })
                ) {
                    assert_eq!(round.total(), cap.into());
                    capped += 1;
                }
            }
        }
        if policy.is_none() {
            assert!(capped > 0);
        }
    }
}

#[test]
fn a_new_paid_round_starts_at_zero() {
    let snapshot = resolve(&busy());
    for n in 0..200 {
        let spins = model(&play(&snapshot, seed_from_u64(n), 1_000 * UNIT));
        assert_eq!(spins[0].progress_before, 0);
    }
}

#[test]
fn the_definition_round_trips_and_keeps_source_order() {
    let snapshot = resolve(&doc());
    let bytes = snapshot.canonical_math().to_vec();
    assert_eq!(
        read_canonical_lines(&bytes).unwrap().canonical_math(),
        bytes
    );
    let text = String::from_utf8(bytes).unwrap();
    assert!(text.contains(r#""kind":"symbol-conversion""#), "{text}");
    let mut reordered = doc();
    reordered["features"][0]["behavior"]["sources"] = json!(["D", "B", "C", "A"]);
    assert_ne!(resolve(&reordered).math_hash(), snapshot.math_hash());
}

#[test]
fn invalid_conversion_settings_are_rejected() {
    let reject = |edit: &dyn Fn(&mut Value)| {
        let mut draft = doc();
        edit(&mut draft);
        assert!(resolve_lines(&draft.to_string()).is_err(), "{draft}");
    };
    let behavior = |draft: &mut Value, key: &str, value: Value| {
        draft["features"][0]["behavior"][key] = value;
    };
    reject(&|d| behavior(d, "sources", json!(["A", "B", "C"])));
    reject(&|d| behavior(d, "sources", json!(["A", "B", "C", "D", "X"])));
    reject(&|d| behavior(d, "sources", json!(["A", "B", "C", "A"])));
    reject(&|d| behavior(d, "sources", json!(["A", "B", "C", "M"])));
    reject(&|d| behavior(d, "destination", json!("A")));
    reject(&|d| behavior(d, "destination", json!("M")));
    reject(&|d| behavior(d, "destination", json!("Z")));
    reject(&|d| behavior(d, "retriggerSpins", json!(2)));
    reject(&|d| behavior(d, "initialSpins", json!(8)));
    reject(&|d| behavior(d, "multiplier", json!(null)));
    reject(&|d| d["features"][0]["trigger"]["entryThreshold"] = json!(2));
    reject(&|d| d["features"][0]["trigger"]["entryThreshold"] = json!(4));
    reject(&|d| d["features"][0]["trigger"]["timing"] = json!("accumulated"));
    reject(&|d| {
        d["modes"][0]["gridEffects"] = json!({ "repeat": "none", "limit": 0, "actions": [
            { "id": "hold", "kind": "hold", "select": { "type": "symbol", "id": "A" } }
        ] });
    });
    reject(&|d| {
        d["modes"][1]["gridEffects"] = json!({ "repeat": "cascade", "limit": 2,
            "refill": [["A", 1]], "actions": [] });
    });
    reject(&|d| {
        d["wagerMode"] = json!({ "kind": "buy-bonus", "id": "buy", "cost": "50000000",
            "featureModeId": "free" });
    });
    reject(&|d| {
        d["wagerMode"] = json!({ "kind": "ante-bet", "id": "base", "cost": "2000000" });
    });
    reject(&|d| {
        let mut second = d["modes"][1].clone();
        second["id"] = json!("other");
        d["modes"].as_array_mut().unwrap().push(second);
        let mut feature = d["features"][0].clone();
        feature["modeId"] = json!("other");
        d["features"].as_array_mut().unwrap().push(feature);
    });
}

#[test]
fn forced_retriggers_are_rejected_and_forced_crossings_unlock_a_stage() {
    let snapshot = resolve(&doc());
    let rules = snapshot.default_rules(Some(Amount(1_000 * UNIT)));
    let retrigger = forced_composed_round(
        &snapshot,
        seed_from_u64(1),
        rules,
        None,
        ForcedComposedOptions {
            force_final_spin_retrigger: true,
            ..Default::default()
        },
    );
    assert!(matches!(retrigger, Err(RoundError::Evaluation(_))));
    let crossed = forced_composed_round(
        &snapshot,
        seed_from_u64(1),
        rules,
        None,
        ForcedComposedOptions {
            force_stage_crossing: true,
            ..Default::default()
        },
    )
    .unwrap();
    let progress: Vec<u32> = crossed
        .events()
        .iter()
        .filter_map(|event| match &event.payload {
            Payload::VariableSet {
                id,
                value: Variable::Counter(value),
                ..
            } if id == "conversion-progress" => Some(*value),
            _ => None,
        })
        .collect();
    assert!(
        progress.last().is_some_and(|value| *value >= 3),
        "{progress:?}"
    );
}

/// Free Spins deal independent cells while the paid spin keeps its strips.
fn independent_feature() -> Value {
    let mut draft = doc();
    draft["modes"][1] = json!({
        "id": "free",
        "parent": "base",
        "independentWeights": [["A", 2], ["B", 1], ["C", 1], ["D", 1], ["M", 1], ["X", 2]]
    });
    draft
}

#[test]
fn optimizers_fit_independent_feature_weights_but_not_free_spins_rules() {
    let snapshot = resolve(&independent_feature());
    let support = GeneSupport::for_snapshot(&snapshot);
    assert!(support.feature_weights);
    assert!(!support.free_spins_rules);

    let genetic: GeneticSettings = serde_json::from_value(json!({
        "sampleSeed": [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
                       1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
        "cap": "1000000000",
        "targetRtp": "960000",
        "featureWeights": {
            "baseline": [["A", 2], ["B", 1], ["C", 1], ["D", 1], ["M", 1], ["X", 2]],
            "bounds": [{"symbolId": "M", "min": 1, "max": 4}]
        }
    }))
    .unwrap();
    assert!(GeneSpace::new(&snapshot, &genetic).is_some());

    let variants: Settings = serde_json::from_value(json!({
        "iterations": 2,
        "samples": 16,
        "sampleSeed": [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
                       1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
        "cap": "1000000000",
        "targetRtp": "960000",
        "variants": {
            "kind": "weights", "feature": true, "symbolId": "M",
            "weights": [["A", 2], ["B", 1], ["C", 1], ["D", 1], ["M", 1], ["X", 2]],
            "min": 1, "max": 4, "values": [2]
        }
    }))
    .unwrap();
    let search = Search::new(&snapshot, &variants).expect("feature weight variants");
    assert!(search.evaluate(1).is_some());
}
