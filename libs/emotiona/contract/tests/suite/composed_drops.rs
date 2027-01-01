//! Symbol drops: value symbols leave, the rest fall and each reel's next stops
//! enter from above. Expected values come from hand calculations and from a
//! second, deliberately separate enumerator in this file.
use emotiona_contract::{
    Amount,
    composed::{ForcedComposedOptions, fast_outcome_with_draws, forced_composed_round},
    maximum_return::FastRoundOutcome,
    resolution::{ResolvedSnapshot, read_canonical_lines, resolve_lines},
    round::{Completion, GeneratedRound, Payload, RoundError, play_resolved_round},
    stream::Seed,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;

const UNIT: u64 = 1_000_000;

fn seed_from_u64(n: u64) -> Seed {
    let mut seed = [0_u8; 32];
    seed[24..].copy_from_slice(&n.to_be_bytes());
    seed
}

fn doc() -> Value {
    serde_json::from_str(include_str!("../fixtures/symbol-drops-v8.json")).unwrap()
}

fn drops(doc: &mut Value) -> &mut Value {
    &mut doc["modes"][0]["gridEffects"]["symbolDrops"]
}

fn collected_only() -> Value {
    let mut draft = doc();
    drops(&mut draft)["leave"] = json!("collected");
    draft
}

fn resolve(draft: &Value) -> ResolvedSnapshot {
    resolve_lines(&draft.to_string()).expect("valid symbol drops")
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

fn completion(round: &GeneratedRound) -> Completion {
    match round.events().last().map(|event| &event.payload) {
        Some(Payload::RoundCompleted { reason }) => *reason,
        _ => panic!("unfinished round"),
    }
}

fn stops(round: &GeneratedRound) -> Vec<usize> {
    round
        .events()
        .iter()
        .find_map(|event| match &event.payload {
            Payload::GridRevealed { stops, .. } => {
                Some(stops.iter().map(|&stop| stop as usize).collect())
            }
            _ => None,
        })
        .unwrap()
}

fn seeds_for(snapshot: &ResolvedSnapshot, wanted: &[usize]) -> Seed {
    (0..200_000)
        .map(seed_from_u64)
        .find(|&seed| stops(&play(snapshot, seed, 1_000 * UNIT)) == wanted)
        .expect("a seed reaches the wanted stops")
}

/// Credits as the ledger records them: (requested, credited).
fn credits(round: &GeneratedRound) -> Vec<(u64, u64)> {
    round
        .events()
        .iter()
        .filter_map(|event| match &event.payload {
            Payload::AwardApplied { requested, .. } => Some((requested.0, event.delta.0)),
            _ => None,
        })
        .collect()
}

fn transforms(round: &GeneratedRound) -> Vec<Value> {
    round
        .events()
        .iter()
        .filter_map(|event| match &event.payload {
            Payload::GridTransformed(change) => Some(serde_json::to_value(change).unwrap()),
            _ => None,
        })
        .collect()
}

#[test]
fn symbol_drops_pay_the_example_and_only_differences_for_the_same_trio() {
    let snapshot = resolve(&doc());
    let seed = seeds_for(&snapshot, &[3, 1, 1, 0, 0]);
    let round = play(&snapshot, seed, 1_000 * UNIT);
    assert_eq!(round.total(), Amount(14 * UNIT).into());
    assert_eq!(
        credits(&round)
            .iter()
            .map(|c| c.0 / UNIT)
            .collect::<Vec<_>>(),
        [2, 3, 3, 4, 2]
    );
    let changes = transforms(&round);
    assert_eq!(
        changes
            .iter()
            .map(|c| c["operation"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["symbol-leave", "symbol-fall"].repeat(3)
    );
    assert_eq!(changes[0]["action"], "symbol-leave");
    assert_eq!(changes[0]["markerCount"], 1);
    assert_eq!(changes[0]["subtotal"], "3000000");
    assert_eq!(changes[0]["collected"], "3000000");
    assert_eq!(changes[0]["positions"], json!([[0, 2], [1, 2], [2, 2]]));
    assert_eq!(changes[1]["collected"], "0");
    assert_eq!(
        changes[1]["reelMoves"],
        json!([[0, 3, 2], [1, 1, 0], [2, 1, 0]])
    );
    assert_eq!(changes[2]["markerCount"], 2);
    assert!(changes.iter().all(|c| c["drawSequences"] == json!([])));
    assert_fast_matches_play(&snapshot, seed, 1_000 * UNIT);
}

#[test]
fn symbol_drops_leave_setting_changes_the_unpaid_removal() {
    let mut always = doc();
    always["modes"][0]["strips"][4] = json!(["D", "C", "B"]);
    let snapshot = resolve(&always);
    let seed = seeds_for(&snapshot, &[3, 1, 1, 0, 0]);
    let round = play(&snapshot, seed, 1_000 * UNIT);
    assert_eq!(round.total(), Amount(8 * UNIT).into());
    assert_eq!(transforms(&round)[0]["markerCount"], 0);
    assert_eq!(transforms(&round)[0]["collected"], "0");
    assert_fast_matches_play(&snapshot, seed, 1_000 * UNIT);

    drops(&mut always)["leave"] = json!("collected");
    let snapshot = resolve(&always);
    let round = play(
        &snapshot,
        seeds_for(&snapshot, &[3, 1, 1, 0, 0]),
        1_000 * UNIT,
    );
    assert_eq!(round.total(), Amount(2 * UNIT).into());
    assert!(transforms(&round).is_empty());
}

#[test]
fn symbol_drops_stop_at_a_hard_cap_before_leaving_or_falling() {
    let snapshot = resolve(&doc());
    let seed = seeds_for(&snapshot, &[3, 1, 1, 0, 0]);
    for (cap, expected) in [(2, vec![]), (4, vec!["symbol-leave"])] {
        let round = play(&snapshot, seed, cap * UNIT);
        assert_eq!(round.total(), Amount(cap * UNIT).into());
        assert_eq!(completion(&round), Completion::HardCap);
        assert_eq!(
            transforms(&round)
                .iter()
                .map(|c| c["operation"].as_str().unwrap())
                .collect::<Vec<_>>(),
            expected
        );
        assert_fast_matches_play(&snapshot, seed, cap * UNIT);
    }
}

#[test]
fn symbol_drops_match_the_fast_path_under_every_maximum_return_policy() {
    for base in [doc(), collected_only()] {
        for kind in [
            None,
            Some("capped-continuation"),
            Some("natural-limit"),
            Some("pool-exclusion"),
        ] {
            let mut draft = base.clone();
            if let Some(kind) = kind {
                draft["maximumReturnPolicy"] = json!({ "version": 1, "kind": kind });
            }
            let snapshot = resolve(&draft);
            for index in 0..2000 {
                assert_fast_matches_play(&snapshot, seed_from_u64(index), 6 * UNIT);
            }
        }
    }
}

/// A second implementation over strings: it knows the rules, not the engine.
fn enumerate(strips: &[Vec<&str>], start: &[usize], collected_only: bool) -> u64 {
    const ROWS: usize = 3;
    let mut grid: Vec<Vec<(usize, &str)>> = strips
        .iter()
        .zip(start)
        .map(|(strip, &stop)| {
            (0..ROWS)
                .map(|row| {
                    let stop = (stop + row) % strip.len();
                    (stop, strip[stop])
                })
                .collect()
        })
        .collect();
    let mut paid = BTreeMap::<[usize; 3], u64>::new();
    let mut total = 0;
    loop {
        for row in 0..ROWS {
            let run = grid.iter().take_while(|reel| reel[row].1 == "A").count();
            let award = [0, 0, 0, 2, 5, 12][run];
            let trio = [grid[0][row].0, grid[1][row].0, grid[2][row].0];
            if run >= 3 {
                let best = paid.entry(trio).or_default();
                total += award.max(*best) - *best;
                *best = award.max(*best);
            }
        }
        let value = |symbol: &str| match symbol {
            "P" => 1,
            "Q" => 2,
            _ => 0,
        };
        let cells = grid.iter().flatten();
        let sum: u64 = cells.clone().map(|&(_, symbol)| value(symbol)).sum();
        let collectors = cells.filter(|&&(_, symbol)| symbol == "K").count() as u64;
        if sum == 0 || (collected_only && collectors == 0) {
            return total * UNIT;
        }
        total += sum * collectors;
        for (reel, strip) in grid.iter_mut().zip(strips) {
            let mut top = reel[0].0;
            reel.retain(|&(_, symbol)| value(symbol) == 0);
            while reel.len() < ROWS {
                top = (top + strip.len() - 1) % strip.len();
                reel.insert(0, (top, strip[top]));
            }
        }
    }
}

/// Plays every one of the 864 starting stops and compares each return, and so
/// the mean, with the separate enumerator. Returns the totals of both settings.
fn compare_all_stops(last_reel: [&str; 3]) -> [u64; 2] {
    let strips = vec![
        vec!["C", "P", "Q", "A", "B", "P"],
        vec!["K", "A", "C", "P"],
        vec!["D", "A", "B", "P"],
        vec!["B", "A", "D"],
        last_reel.to_vec(),
    ];
    let mut draft = doc();
    draft["modes"][0]["strips"][4] = json!(last_reel);
    let always = resolve(&draft);
    drops(&mut draft)["leave"] = json!("collected");
    let only = resolve(&draft);
    let mut seen = BTreeMap::new();
    for index in 0.. {
        let seed = seed_from_u64(index);
        seen.entry(stops(&play(&always, seed, 1_000 * UNIT)))
            .or_insert(seed);
        if seen.len() == 864 {
            break;
        }
        assert!(index < 200_000, "some stops are unreachable");
    }
    let mut totals = [0_u64; 2];
    for (start, &seed) in &seen {
        let mut paid = [0_u64; 2];
        for (index, snapshot) in [&always, &only].into_iter().enumerate() {
            let round = play(snapshot, seed, 1_000 * UNIT);
            paid[index] = enumerate(&strips, start, index == 1);
            assert_eq!(round.total(), Amount(paid[index]).into(), "stops {start:?}");
            totals[index] += paid[index];
            assert_fast_matches_play(snapshot, seed, 1_000 * UNIT);
        }
        // Collectors never leave, so this setting either ends on the opening
        // board or plays exactly like the default.
        let stopped = transforms(&play(&only, seed, 1_000 * UNIT)).is_empty();
        assert!(stopped || paid[0] == paid[1], "stops {start:?}");
    }
    totals
}

#[test]
fn symbol_drops_agree_with_an_independent_enumerator_on_all_864_starting_stops() {
    // Every window of the example's last reel shows its collector.
    let [always, only] = compare_all_stops(["D", "C", "K"]);
    assert_eq!(always, only);
    let [always, only] = compare_all_stops(["D", "C", "B"]);
    assert!(always > only);
}

fn strip_doc(strip: Vec<&str>) -> Value {
    let mut draft = doc();
    let mode = &mut draft["modes"][0];
    mode["strips"][0] = json!(strip);
    draft
}

fn rejected(draft: &Value) -> String {
    resolve_lines(&draft.to_string()).expect_err("must be rejected")
}

#[test]
fn symbol_drops_bound_the_drops_of_every_stop_while_resolving() {
    // Three staying stops are exactly enough for three rows. With A and B
    // staying below it, each value symbol takes its own drop.
    let strip = |values: usize| {
        let mut strip = vec!["A", "B", "C"];
        strip.extend(std::iter::repeat_n("P", values));
        strip
    };
    let snapshot = resolve(&strip_doc(strip(32)));
    let longest = (0..2000)
        .map(|index| play(&snapshot, seed_from_u64(index), 100_000 * UNIT))
        .find(|round| stops(round)[0] == 34)
        .expect("a seed reaches the longest sequence");
    assert_eq!(
        transforms(&longest)
            .iter()
            .filter(|change| change["operation"] == "symbol-fall")
            .count(),
        32
    );
    let error = rejected(&strip_doc(strip(33)));
    assert!(
        error.contains("reel 1") && error.contains("stop ") && error.contains("33"),
        "{error}"
    );
    let error = rejected(&strip_doc(vec!["A", "B", "P", "P"]));
    assert!(error.contains("staying stops on reel 1"), "{error}");
}

#[test]
fn symbol_drops_reject_every_unsupported_setting() {
    let amount = |value: &str| {
        let mut draft = doc();
        drops(&mut draft)["values"] = json!([["P", value]]);
        draft
    };
    resolve(&amount("1"));
    resolve(&amount("1000000000000"));
    rejected(&amount("0"));
    rejected(&amount("1000000000001"));

    let edits: [fn(&mut Value); 25] = [
        |d| drops(d)["leave"] = json!("always"),
        |d| drops(d)["leave"] = Value::Null,
        |d| drops(d)["extra"] = json!(1),
        |d| drops(d)["values"] = json!([]),
        |d| drops(d)["values"] = json!([["P", "1"], ["P", "2"]]),
        |d| drops(d)["values"] = json!([["K", "1"]]),
        |d| drops(d)["values"] = json!([["Z", "1"]]),
        |d| drops(d)["collector"] = json!("Z"),
        |d| d["modes"][0]["gridEffects"]["repeat"] = json!("respin"),
        |d| d["modes"][0]["gridEffects"]["limit"] = json!(1),
        |d| {
            d["modes"][0]["gridEffects"]["actions"] =
                json!([{ "id": "x", "kind": "remove", "select": { "kind": "symbol", "id": "B" } }])
        },
        |d| d["modes"][0]["gridEffects"]["reelShift"] = json!({ "marker": "B", "reels": [0] }),
        |d| {
            d["modes"][0]["gridEffects"]["roundCounter"] =
                json!({ "markerSymbolId": "B", "wildSymbolId": "C", "threshold": 7 })
        },
        |d| d["layout"] = json!({ "heights": [3, 3, 3, 3, 2], "inactive": [] }),
        |d| d["modes"][0]["lines"][0]["rows"] = json!([0, 1, 0, 0, 0]),
        |d| {
            d["modes"][0]["winRules"]["wilds"] =
                json!([{ "symbolId": "B", "excludes": [], "ownPay": false }])
        },
        |d| {
            d["modes"][0]["winRules"]["multipliers"] =
                json!([{ "symbolId": "B", "factor": 2, "scope": "match" }])
        },
        |d| d["modes"][0]["winRules"]["rules"][0]["minimum"] = json!(2),
        |d| d["modes"][0]["winRules"]["rules"][0]["direction"] = json!("both"),
        |d| d["modes"][0]["winRules"]["rules"][0]["overlap"] = json!(false),
        |d| d["modes"][0]["winRules"]["rules"][0]["exclusive"] = json!(true),
        |d| d["modes"][0]["winRules"]["rules"][0]["within"] = json!("sum"),
        |d| d["modes"][0]["awards"][0]["count"] = json!(2),
        |d| d["modes"][0]["awards"][0]["count"] = json!(1),
        |d| d["modes"][0]["awards"][1]["amount"] = json!(["1"]),
    ];
    for (index, edit) in edits.into_iter().enumerate() {
        let mut draft = doc();
        edit(&mut draft);
        assert!(
            resolve_lines(&draft.to_string()).is_err(),
            "edit {index} was accepted"
        );
    }
    let mut value_award = doc();
    value_award["modes"][0]["awards"]
        .as_array_mut()
        .unwrap()
        .push(json!({ "symbolId": "P", "count": 3, "amount": ["1"], "quantize": "exact" }));
    rejected(&value_award);
    let mut two_reels = doc();
    two_reels["dimensions"] = json!({ "reels": 2, "rows": 3 });
    rejected(&two_reels);
}

#[test]
fn symbol_drops_keep_canonical_bytes_and_reject_forced_grids() {
    let snapshot = resolve(&doc());
    let bytes = snapshot.canonical_math().to_vec();
    let text = String::from_utf8(bytes.clone()).unwrap();
    assert!(
        text.contains(
            r#""symbolDrops":{"collector":"K","values":[["P","1000000"],["Q","2000000"]]}"#
        ),
        "{text}"
    );
    assert_eq!(
        read_canonical_lines(&bytes).unwrap().math_hash(),
        snapshot.math_hash()
    );
    assert_ne!(resolve(&collected_only()).math_hash(), snapshot.math_hash());
    let mut unsorted = doc();
    drops(&mut unsorted)["values"] = json!([["Q", "2000000"], ["P", "1000000"]]);
    assert_eq!(resolve(&unsorted).math_hash(), snapshot.math_hash());

    let forced = forced_composed_round(
        &snapshot,
        seed_from_u64(0),
        snapshot.default_rules(Some(Amount(100 * UNIT))),
        None,
        ForcedComposedOptions {
            forced_base_symbol: Some("A".into()),
            ..Default::default()
        },
    );
    assert!(matches!(forced, Err(RoundError::Evaluation(_))));
}

/// Edge cases that the random games must actually have produced.
#[derive(Default)]
struct Seen {
    regrown: bool,
    five: bool,
    shares_two_tiles: bool,
    equal_award_longer_run: bool,
    final_board_win: bool,
    collector_after_unpaid: bool,
    wrapped: bool,
}

struct Game {
    strips: Vec<Vec<&'static str>>,
    /// Awards of A for three, four and five.
    awards: [u64; 3],
    collected_only: bool,
}

/// The same separate rules over any strips and awards, recording edge cases.
fn enumerate_game(game: &Game, start: &[usize], seen: &mut Seen) -> u64 {
    let mut grid: Vec<Vec<(usize, &str)>> = game
        .strips
        .iter()
        .zip(start)
        .map(|(strip, &stop)| {
            (0..3)
                .map(|row| {
                    (
                        (stop + row) % strip.len(),
                        strip[(stop + row) % strip.len()],
                    )
                })
                .collect()
        })
        .collect();
    // Best award, longest run and whether the run has shrunk, for each trio.
    let mut paid = BTreeMap::<[usize; 3], (u64, usize, bool)>::new();
    let (mut total, mut unpaid_removal) = (0, false);
    loop {
        let mut won = false;
        let mut present = Vec::new();
        for row in 0..3 {
            let run = grid.iter().take_while(|reel| reel[row].1 == "A").count();
            if run < 3 {
                continue;
            }
            let trio = [grid[0][row].0, grid[1][row].0, grid[2][row].0];
            present.push(trio);
            let award = game.awards[run - 3];
            seen.five |= run == 5;
            if !paid.contains_key(&trio)
                && paid
                    .keys()
                    .any(|old| old.iter().zip(&trio).filter(|(a, b)| a == b).count() == 2)
            {
                seen.shares_two_tiles = true;
            }
            let entry = paid.entry(trio).or_insert((0, 0, false));
            seen.equal_award_longer_run |= entry.1 > 0 && run > entry.1 && award == entry.0;
            seen.regrown |= entry.2 && run > entry.1 && award > entry.0;
            if run < entry.1 {
                entry.2 = true;
            }
            if award > entry.0 {
                total += award - entry.0;
                entry.0 = award;
                won = true;
            }
            entry.1 = entry.1.max(run);
        }
        for (trio, entry) in &mut paid {
            entry.2 |= !present.contains(trio);
        }
        let value = |symbol: &str| match symbol {
            "P" => 1,
            "Q" => 2,
            _ => 0,
        };
        let sum: u64 = grid
            .iter()
            .flatten()
            .map(|&(_, symbol)| value(symbol))
            .sum();
        let collectors = grid
            .iter()
            .flatten()
            .filter(|&&(_, symbol)| symbol == "K")
            .count() as u64;
        if sum == 0 || (game.collected_only && collectors == 0) {
            seen.final_board_win |= won && !paid.is_empty() && total > 0;
            return total * UNIT;
        }
        seen.collector_after_unpaid |= unpaid_removal && collectors > 0;
        unpaid_removal |= collectors == 0;
        total += sum * collectors;
        for (reel, strip) in grid.iter_mut().zip(&game.strips) {
            let mut top = reel[0].0;
            reel.retain(|&(_, symbol)| value(symbol) == 0);
            while reel.len() < 3 {
                seen.wrapped |= top == 0;
                top = (top + strip.len() - 1) % strip.len();
                reel.insert(0, (top, strip[top]));
            }
        }
    }
}

#[test]
fn symbol_drops_agree_with_an_independent_enumerator_on_random_games() {
    let mut state = 0x9E37_79B9_7F4A_7C15_u64;
    let mut next = move |bound: u64| {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        state % bound
    };
    let mut seen = Seen::default();
    for game_index in 0..400 {
        let strips = (0..5)
            .map(|_| {
                let mut strip = vec!["A", "A", "X"];
                for _ in 0..(3 + next(8)) {
                    strip.push(["A", "A", "A", "X", "K", "P", "P", "Q"][next(8) as usize]);
                }
                for index in (1..strip.len()).rev() {
                    strip.swap(index, next(index as u64 + 1) as usize);
                }
                strip
            })
            .collect();
        let three = 1 + next(3);
        let four = three + next(3);
        let game = Game {
            strips,
            awards: [three, four, four + next(3)],
            collected_only: game_index % 2 == 1,
        };
        let mut draft = doc();
        let mode = &mut draft["modes"][0];
        mode["symbols"] = json!(["A", "K", "P", "Q", "X"]);
        mode["strips"] = json!(game.strips);
        mode["awards"] = json!(
            (3..=5)
                .zip(game.awards)
                .map(|(count, amount)| json!({
                    "symbolId": "A",
                    "count": count,
                    "amount": [amount.to_string()],
                    "quantize": "exact"
                }))
                .collect::<Vec<_>>()
        );
        if game.collected_only {
            drops(&mut draft)["leave"] = json!("collected");
        }
        let snapshot = resolve(&draft);
        for index in 0..60 {
            let seed = seed_from_u64(index);
            let round = play(&snapshot, seed, 1_000_000 * UNIT);
            let expected = enumerate_game(&game, &stops(&round), &mut seen);
            assert_eq!(
                round.total(),
                Amount(expected).into(),
                "game {game_index} seed {index}"
            );
            assert_fast_matches_play(&snapshot, seed, 1_000_000 * UNIT);
            assert_fast_matches_play(&snapshot, seed, 5 * UNIT);
        }
    }
    assert!(seen.regrown, "no trio shrank and grew again");
    assert!(seen.five, "no run of five");
    assert!(seen.shares_two_tiles, "no new trio with two old tiles");
    assert!(
        seen.equal_award_longer_run,
        "no equal award for a longer run"
    );
    assert!(seen.final_board_win, "no win on a final board");
    assert!(
        seen.collector_after_unpaid,
        "no collector after an unpaid removal"
    );
    assert!(seen.wrapped, "no wrapped stops");
}

#[test]
fn symbol_drops_bound_round_totals_beyond_u64() {
    // Every reel holds one run of A, and each value symbol drops a new trio in.
    let mut draft = doc();
    let mode = &mut draft["modes"][0];
    let strip: Vec<&str> = std::iter::once("P")
        .chain(std::iter::repeat_n("A", 6))
        .collect();
    mode["strips"] = json!(vec![strip; 5]);
    // The largest award the static bound accepts.
    mode["awards"] = json!([
        { "symbolId": "A", "count": 3, "amount": [(u64::MAX / UNIT).to_string()], "quantize": "exact" }
    ]);
    let snapshot = resolve(&draft);
    for index in 0..200 {
        let seed = seed_from_u64(index);
        assert_fast_matches_play(&snapshot, seed, u64::MAX);
        assert_fast_matches_play(&snapshot, seed, 100 * UNIT);
    }
}

#[test]
fn symbol_drops_leave_older_action_names_and_options_unchanged() {
    // The two operation names are not reserved, so an older action may use them.
    for name in ["symbol-leave", "symbol-fall"] {
        let mut draft = doc();
        draft["modes"][0]["gridEffects"] = json!({
            "repeat": "none",
            "limit": 0,
            "actions": [{ "id": name, "kind": "remove", "select": { "kind": "symbol", "id": "B" } }]
        });
        let snapshot = resolve(&draft);
        for index in 0..64 {
            assert_fast_matches_play(&snapshot, seed_from_u64(index), 100 * UNIT);
        }
        let text = String::from_utf8(snapshot.canonical_math().to_vec()).unwrap();
        assert!(!text.contains("symbolDrops"));
    }
}
