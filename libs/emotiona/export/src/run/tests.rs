use super::*;
use crate::visual_kit::{
    ValidatedAsset,
    tests::{sample_bundle, sample_valid_png},
};
use emotiona_contract::{feasibility::PlanInput, resolution::resolve_lines};
use serde_json::json;

fn draft(last_award: &str) -> emotiona_contract::resolution::ResolvedSnapshot {
    resolve_lines(
        &json!({
            "version":1,"evaluatorVersion":1,"streamVersion":1,"id":"test","modeId":"base",
            "modes":[{
                "id":"base","symbols":["A","B","C"],
                "strips":[["A","B","C"],["A"],["A"],["A"],["A"]],
                "lines":[{"id":"middle","rows":[1,1,1,1,1]}],
                "awards":[{"symbolId":"B","count":1,"amount":["1.0"],"quantize":"exact"},
                          {"symbolId":"C","count":1,"amount":[last_award],"quantize":"exact"}]
            }]
        })
        .to_string(),
    )
    .unwrap()
}

fn make(kind: Kind, minimum: u32) -> io::Result<Vec<u8>> {
    make_with_limit(kind, minimum, usize::MAX)
}

fn make_with_limit(kind: Kind, minimum: u32, max_bytes: usize) -> io::Result<Vec<u8>> {
    make_with_budget(kind, minimum, max_bytes, 12)
}

fn make_with_budget(
    kind: Kind,
    minimum: u32,
    max_bytes: usize,
    budget: u32,
) -> io::Result<Vec<u8>> {
    make_with_supplements(kind, minimum, max_bytes, budget, Supplements::default())
}

fn make_with_supplements(
    kind: Kind,
    minimum: u32,
    max_bytes: usize,
    budget: u32,
    supplements: Supplements,
) -> io::Result<Vec<u8>> {
    let snapshot = draft("2.0");
    let plan: PlanInput = serde_json::from_value(json!({
        "cap":"2000000", "ranges":[], "exacts":[
            {"payout":"0","probability":{"numerator":"1","denominator":"4"}},
            {"payout":"1000000","probability":{"numerator":"1","denominator":"2"},
             "minima":{"distinctSeeds":minimum}},
            {"payout":"2000000","probability":{"numerator":"1","denominator":"4"}}
        ]
    }))
    .unwrap();
    let run = Generation::prepare(
        &snapshot,
        &plan,
        Settings {
            seed_prefix: [0; 24],
            seed_budget: budget,
            evidence_seeds: 0,
            enumeration_limit: 3,
            max_retained: budget,
            retention_policy: Default::default(),
        },
    )
    .unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..budget).unwrap();
    encode_run_package_with_supplements(
        kind,
        Origin {
            run_id: "run".into(),
            revision_id: Some("revision".into()),
            input_digest: "a".repeat(64),
            result_digest: "b".repeat(64),
        },
        &run,
        &snapshot,
        &discovery,
        supplements,
        max_bytes,
    )
}

#[test]
fn each_supplement_can_be_included_independently_and_is_checked() {
    for supplements in [
        Supplements {
            math_report: true,
            replay_evidence: false,
            visual_kit: false,
        },
        Supplements {
            math_report: false,
            replay_evidence: true,
            visual_kit: false,
        },
        Supplements {
            math_report: true,
            replay_evidence: true,
            visual_kit: false,
        },
    ] {
        let bytes = make_with_supplements(Kind::Verified, 1, usize::MAX, 12, supplements).unwrap();
        let package = read_run_package(bytes.as_slice(), Some(1)).unwrap();
        assert_eq!(package.supplements, supplements);
        assert_eq!(package.total_mass, share(1, 1));
        assert!(package.round.is_some());

        let mut tar = tar::Archive::new(bytes.as_slice());
        let mut entries = tar.entries().unwrap();
        let mut manifest = String::new();
        entries
            .next()
            .unwrap()
            .unwrap()
            .read_to_string(&mut manifest)
            .unwrap();
        let mut manifest: Manifest = serde_json::from_str(&manifest).unwrap();
        assert_eq!(manifest.version, 3);
        manifest.version = 2;
        rejects(
            archive_with_manifest(&bytes, &manifest),
            "archive version disagrees with optional files",
        );
        manifest.version = 3;
        let mut bodies: Vec<_> = entries
            .map(|entry| {
                let mut body = Vec::new();
                entry.unwrap().read_to_end(&mut body).unwrap();
                body
            })
            .collect();
        let last = bodies.last_mut().unwrap();
        let mut forged: Value = serde_json::from_slice(last).unwrap();
        if supplements.replay_evidence {
            forged["roundCount"] = 13.into();
        } else {
            forged["odds"]["roundCount"] = 13.into();
        }
        *last = encode(&forged).unwrap();
        let evidence = manifest.files.last_mut().unwrap();
        evidence.sha256 = sha256(last);
        evidence.bytes = Amount(last.len() as u64);
        let manifest = encode(&manifest).unwrap();
        let files = FILES.iter().chain(
            [
                supplements.math_report.then_some(&MATH_REPORT),
                supplements.replay_evidence.then_some(&REPLAY_EVIDENCE),
            ]
            .into_iter()
            .flatten(),
        );
        let mut forged_archive = Vec::new();
        let entries: Vec<_> = std::iter::once((MANIFEST.path, MANIFEST.limit, manifest.as_slice()))
            .chain(
                files
                    .zip(&bodies)
                    .map(|(file, bytes)| (file.path, file.limit, bytes.as_slice())),
            )
            .collect();
        archive::write(&mut forged_archive, &entries).unwrap();
        rejects(forged_archive, "optional file disagrees with verified data");
    }
}

fn archive_with_manifest(bytes: &[u8], manifest: &Manifest) -> Vec<u8> {
    // Keep the original bodies and only rewrite the manifest header and padding.
    let original_size = tar::Header::from_byte_slice(&bytes[..512])
        .entry_size()
        .unwrap() as usize;
    let manifest = encode(manifest).unwrap();
    let mut archive_bytes = Vec::new();
    archive::write(
        &mut archive_bytes,
        &[(MANIFEST.path, MANIFEST.limit, &manifest)],
    )
    .unwrap();
    archive_bytes.truncate(archive_bytes.len() - 1024);
    archive_bytes.extend_from_slice(&bytes[512 + original_size.next_multiple_of(512)..]);
    archive_bytes
}

fn unpack(bytes: &[u8]) -> [Vec<u8>; 5] {
    let mut archive = tar::Archive::new(bytes);
    let mut bodies = archive.entries().unwrap().map(|entry| {
        let mut bytes = Vec::new();
        entry.unwrap().read_to_end(&mut bytes).unwrap();
        bytes
    });
    let parts = std::array::from_fn(|_| bodies.next().unwrap());
    assert!(bodies.next().is_none());
    parts
}

fn repack(mut parts: [Vec<u8>; 5], change: impl FnOnce(&mut Value, &mut [Vec<u8>; 4])) -> Vec<u8> {
    let [manifest, definition, targets, pool, events] = &mut parts;
    let mut manifest: Value = serde_json::from_slice(manifest).unwrap();
    let mut bodies = [definition, targets, pool, events].map(std::mem::take);
    change(&mut manifest, &mut bodies);
    for (index, bytes) in bodies.iter().enumerate() {
        manifest["files"][index]["sha256"] = json!(sha256(bytes));
        manifest["files"][index]["bytes"] = json!(bytes.len().to_string());
    }
    let head = encode(&manifest).unwrap();
    let mut output = Vec::new();
    let entries: Vec<_> = std::iter::once(&MANIFEST)
        .chain(&FILES)
        .zip(std::iter::once(&head).chain(&bodies))
        .map(|(file, bytes)| (file.path, file.limit, bytes.as_slice()))
        .collect();
    archive::write(&mut output, &entries).unwrap();
    output
}

fn records(bytes: &[u8]) -> Vec<Value> {
    bytes
        .strip_suffix(b"\n")
        .unwrap()
        .split(|byte| *byte == b'\n')
        .map(|line| serde_json::from_slice(line).unwrap())
        .collect()
}

fn encode_records(records: Vec<Value>) -> Vec<u8> {
    records
        .into_iter()
        .flat_map(|row| encode(&row).unwrap())
        .collect()
}

fn rejects(bytes: Vec<u8>, expected: &str) {
    let error = read_run_package(bytes.as_slice(), None)
        .unwrap_err()
        .to_string();
    assert!(error.contains(expected), "{error}");
}

fn refined_fixture<T>(
    test: impl FnOnce(Generation<'_>, &ResolvedSnapshot, Discovery, Vec<String>) -> T,
) -> T {
    let snapshot = resolve_lines(
        &json!({
            "version":1,"evaluatorVersion":1,"streamVersion":1,"id":"test","modeId":"base",
            "modes":[{
                "id":"base","symbols":["A","B"],
                "strips":[["A","B"],["A"],["A"],["A"],["A"]],
                "lines":[{"id":"middle","rows":[1,1,1,1,1]}],
                "awards":[{"symbolId":"A","count":5,"amount":["2"],"quantize":"exact"},
                          {"symbolId":"B","count":1,"amount":["2"],"quantize":"exact"}]
            }]
        })
        .to_string(),
    )
    .unwrap();
    let plan = serde_json::from_value(json!({
        "cap":"2000000","ranges":[],
        "exacts":[{"payout":"2000000","probability":{"numerator":"1","denominator":"1"}}]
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
            retention_policy: Default::default(),
        },
    )
    .unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..12).unwrap();
    let patterns: Vec<_> = discovery
        .outcomes()
        .map(|outcome| outcome.pattern_hash.clone())
        .collect::<std::collections::BTreeSet<_>>()
        .into_iter()
        .collect();
    assert_eq!(patterns.len(), 2);
    test(run, &snapshot, discovery, patterns)
}

fn make_refined(points: u16, supplements: Supplements) -> Vec<u8> {
    refined_fixture(|run, snapshot, discovery, patterns| {
        let pins = BTreeMap::from([(
            Amount(2_000_000),
            BTreeMap::from([(patterns[0].clone(), points)]),
        )]);
        encode_run_package_with_supplements(
            Kind::Verified,
            Origin {
                run_id: "refined".into(),
                revision_id: None,
                input_digest: "a".repeat(64),
                result_digest: "b".repeat(64),
            },
            &run.with_pattern_pins(pins),
            snapshot,
            &discovery,
            supplements,
            usize::MAX,
        )
        .unwrap()
    })
}

#[test]
fn refined_archives_bind_reweighted_rows_and_pins_to_the_distribution_identity() {
    let first = make_refined(6_000, Supplements::default());
    let second = make_refined(7_000, Supplements::default());
    let first: Value = serde_json::from_slice(&unpack(&first)[0]).unwrap();
    let second_parts = unpack(&second);
    let manifest: Value = serde_json::from_slice(&second_parts[0]).unwrap();
    assert_eq!(first["runHash"], manifest["runHash"]);
    assert!(
        first["distributionHash"].is_string(),
        "refinement requires a distribution identity"
    );
    assert_ne!(first["distributionHash"], manifest["distributionHash"]);
    rejects(
        repack(second_parts.clone(), |manifest, _| {
            manifest["distributionHash"] = first["distributionHash"].clone();
        }),
        "distribution identity disagrees",
    );
    rejects(
        repack(second_parts.clone(), |_, bodies| {
            let mut rows = records(&bodies[2]);
            rows[0]["weight"] = json!(share(1, 100));
            bodies[2] = encode_records(rows);
        }),
        "pool row differs",
    );
    for legacy in [2, 3] {
        rejects(
            repack(second_parts.clone(), |manifest, _| {
                manifest["version"] = json!(legacy);
                manifest.as_object_mut().unwrap().remove("distributionHash");
            }),
            "archive version disagrees",
        );
    }
    rejects(
        repack(unpack(&make(Kind::Verified, 1).unwrap()), |manifest, _| {
            manifest["version"] = json!(5);
            manifest["distributionHash"] = first["distributionHash"].clone();
        }),
        "archive version disagrees",
    );
    rejects(
        repack(second_parts, |manifest, _| {
            manifest.as_object_mut().unwrap().remove("distributionHash");
        }),
        "distribution identity disagrees",
    );

    for supplements in [
        Supplements::default(),
        Supplements {
            math_report: true,
            replay_evidence: true,
            visual_kit: false,
        },
    ] {
        let archive = make_refined(6_000, supplements);
        let package = read_run_package(archive.as_slice(), Some(0)).unwrap();
        assert_eq!(package.kind, Kind::Verified);
        assert_eq!(package.supplements, supplements);
        assert_eq!(package.payout_weights[&Amount(2_000_000)], share(1, 1));
        assert_eq!(package.rtp, share(2, 1));
        assert_eq!(package.pool.len(), 12);
        assert!(package.round.is_some());
    }
}

#[test]
fn fitted_archive_recomputes_conditional_rows_with_pins_and_rejects_tampering() {
    use emotiona_contract::generation::{Family, FitPreferences};

    refined_fixture(|run, snapshot, discovery, patterns| {
        let payout = Amount(2_000_000);
        let pins = BTreeMap::from([(payout, BTreeMap::from([(patterns[0].clone(), 6_000)]))]);
        let run = run.with_pattern_pins(pins.clone());
        let pinned_hash = run.distribution_hash().unwrap();
        let preferences = FitPreferences {
            priorities: BTreeMap::from([(Family::Symbols, 1)]),
            experience_minima: BTreeMap::new(),
        };
        let (_, fit) = run
            .compare_diversity(&discovery, payout, Some(&preferences))
            .unwrap();
        let fits = BTreeMap::from([(payout, fit.unwrap())]);
        let run = run.with_diversity_fits(fits.clone());
        let origin = Origin {
            run_id: "fitted".into(),
            revision_id: None,
            input_digest: "a".repeat(64),
            result_digest: "b".repeat(64),
        };
        let archive = encode_run_package_with_supplements(
            Kind::Verified,
            origin,
            &run,
            snapshot,
            &discovery,
            Supplements::default(),
            usize::MAX,
        )
        .unwrap();
        let package = read_run_package(&archive[..], None).unwrap();
        assert_eq!(package.total_mass, share(1, 1));
        assert_eq!(package.rtp, share(2, 1));
        assert_eq!(package.pattern_pins, pins);
        assert_eq!(package.diversity_fits, fits);
        assert_ne!(package.distribution_hash, pinned_hash);

        let parts = unpack(&archive);
        let manifest: Value = serde_json::from_slice(&parts[0]).unwrap();
        assert_eq!(manifest["version"], 6);
        rejects(
            repack(parts.clone(), |manifest, _| {
                manifest["version"] = json!(5);
            }),
            "archive version disagrees",
        );
        rejects(
            repack(parts.clone(), |_, bodies| {
                let mut targets: Value = serde_json::from_slice(&bodies[1]).unwrap();
                targets["diversityFits"]["2000000"]["preferences"]["priorities"]["symbols"] =
                    json!(2);
                bodies[1] = encode_records(vec![targets]);
            }),
            "distribution identity disagrees",
        );
        rejects(
            repack(parts, |_, bodies| {
                let mut rows = records(&bodies[2]);
                rows[0]["weight"] = json!(share(1, 1000));
                bodies[2] = encode_records(rows);
            }),
            "pool row differs",
        );
    });
}

#[test]
fn refined_pool_bounds_pins_and_draws_the_exact_conditional_intervals() {
    use emotiona_contract::generation::Error;

    refined_fixture(|run, snapshot, discovery, _| {
        let first = discovery.outcomes().next().unwrap().pattern_hash.clone();
        let second = discovery
            .outcomes()
            .find(|outcome| outcome.pattern_hash != first)
            .unwrap()
            .pattern_hash
            .clone();
        let pins = |entries| BTreeMap::from([(Amount(2_000_000), entries)]);
        for (entries, message) in [
            (
                BTreeMap::from([(first.clone(), 0)]),
                "Every retained pattern",
            ),
            (
                BTreeMap::from([(first.clone(), 10_001)]),
                "Pinned shares exceed",
            ),
            (
                BTreeMap::from([(first.clone(), 10_000)]),
                "Leave a positive share",
            ),
            (
                BTreeMap::from([(first.clone(), 1), (second.clone(), 9_998)]),
                "Leave a positive share",
            ),
            (BTreeMap::from([("0".repeat(64), 1)]), "no retained seeds"),
        ] {
            let attempt =
                Generation::from_allocation(snapshot, run.allocation().clone(), run.settings());
            let attempt = attempt.unwrap().with_pattern_pins(pins(entries));
            assert!(
                matches!(attempt.build_pool(&discovery), Err(Error::InvalidPatternPins(reason)) if reason.contains(message))
            );
        }

        let run = run.with_pattern_pins(pins(BTreeMap::from([
            (first.clone(), 6_000),
            (second, 4_000),
        ])));
        let pool = run.build_pool(&discovery).unwrap();
        assert!(pool.is_complete());
        let outcomes: Vec<_> = pool.buckets()[0].outcome_weights().collect();
        assert_eq!(
            outcomes
                .iter()
                .filter(|(outcome, _)| outcome.pattern_hash == first)
                .count(),
            8
        );
        assert!(outcomes.iter().all(|(outcome, weight)| {
            weight
                == &if outcome.pattern_hash == first {
                    share(3, 40)
                } else {
                    share(1, 10)
                }
        }));
        // Independent Final sample tickets out of 40: 33, 18, 30, 28, 32, 29.
        let sampled: Vec<_> = (0u32..6)
            .map(|index| {
                let entropy = Sha256::new()
                    .chain_update(b"emotiona-analysis-sampling-v1\0")
                    .chain_update([0; 32])
                    .chain_update(index.to_be_bytes())
                    .finalize()
                    .into();
                run.sample(&pool, entropy).unwrap().ordinal
            })
            .collect();
        assert_eq!(sampled, [10, 5, 9, 8, 10, 9]);
    });
}

#[test]
fn verified_archive_reopens_with_exact_odds_and_selected_ledger() {
    let bytes = make(Kind::Verified, 1).unwrap();
    // Produced by the original five-entry writer at 5a5dd5e.
    assert_eq!(
        sha256(&bytes),
        "fd51b0cc1152c6350892f968429140ce0839c6b6c2981e38e5cd04dd6ff1d644"
    );
    assert_eq!(
        make_with_limit(Kind::Verified, 1, bytes.len()).unwrap(),
        bytes
    );
    assert_eq!(
        make_with_limit(Kind::Verified, 1, bytes.len() - 1)
            .unwrap_err()
            .kind(),
        io::ErrorKind::FileTooLarge
    );
    let package = read_run_package(bytes.as_slice(), Some(1)).unwrap();
    assert_eq!(package.kind, Kind::Verified);
    assert_eq!(package.total_mass, share(1, 1));
    assert_eq!(package.hit_rate, share(3, 4));
    assert_eq!(package.rtp, share(1, 1));
    assert_eq!(package.payout_weights[&Amount(1_000_000)], share(1, 2));
    assert_eq!(package.pool.len(), 12);
    assert!(package.seed_shortfalls.is_empty());
    assert_eq!(
        package.round.unwrap()["events"][0]["payload"]["kind"],
        "round-started"
    );
}

#[test]
fn core_layout_rejects_the_supplemented_version() {
    rejects(
        repack(unpack(&make(Kind::Verified, 1).unwrap()), |manifest, _| {
            manifest["version"] = 3.into();
        }),
        "archive version disagrees with optional files",
    );
}

#[test]
fn replays_the_versioned_win_rules_fixture_from_packaged_math() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../contract/tests/fixtures/win-rules-v4.json"
    ))
    .unwrap();
    let snapshot = resolve_lines(&fixture["draft"].to_string()).unwrap();
    let plan = serde_json::from_value(json!({
       "cap":"15000000", "ranges":[], "exacts":[
           {"payout":"15000000","probability":{"numerator":"1","denominator":"1"}}
       ]
    }))
    .unwrap();
    let run = Generation::prepare(
        &snapshot,
        &plan,
        Settings {
            seed_prefix: [0; 24],
            seed_budget: 1,
            evidence_seeds: 0,
            enumeration_limit: 1,
            max_retained: 1,
            retention_policy: Default::default(),
        },
    )
    .unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..1).unwrap();
    let archive = encode_run_package(
        Kind::Verified,
        Origin {
            run_id: "win-rules".into(),
            revision_id: None,
            input_digest: "a".repeat(64),
            result_digest: "b".repeat(64),
        },
        &run,
        &snapshot,
        &discovery,
        usize::MAX,
    )
    .unwrap();
    let package = read_run_package(archive.as_slice(), Some(0)).unwrap();
    assert_eq!(
        package.math_hash,
        fixture["round"]["snapshotId"].as_str().unwrap()
    );
    assert_eq!(package.round.unwrap(), fixture["round"]);
}

#[test]
fn reads_independent_cells_and_rejects_future_evaluators() {
    let snapshot = resolve_lines(
        &json!({
            "version":1,"evaluatorVersion":3,"streamVersion":1,"id":"cells","modeId":"base",
            "modes":[{
                "id":"base","symbols":["A"],"independentWeights":[["A",1]],
                "lines":[{"id":"middle","rows":[1,1,1,1,1]}],
                "awards":[{"symbolId":"A","count":5,"amount":["2"],"quantize":"exact"}]
            }]
        })
        .to_string(),
    )
    .unwrap();
    let plan = serde_json::from_value(json!({
        "cap":"2000000","ranges":[],"exacts":[{"payout":"2000000",
        "probability":{"numerator":"1","denominator":"1"}}]
    }))
    .unwrap();
    let run = Generation::prepare(
        &snapshot,
        &plan,
        Settings {
            seed_prefix: [0; 24],
            seed_budget: 1,
            evidence_seeds: 0,
            enumeration_limit: 1,
            max_retained: 1,
            retention_policy: Default::default(),
        },
    )
    .unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..1).unwrap();
    let archive = encode_run_package(
        Kind::Verified,
        Origin {
            run_id: "cells".into(),
            revision_id: None,
            input_digest: "a".repeat(64),
            result_digest: "b".repeat(64),
        },
        &run,
        &snapshot,
        &discovery,
        usize::MAX,
    )
    .unwrap();
    let package = read_run_package(archive.as_slice(), Some(0)).unwrap();
    assert!(
        package.round.unwrap()["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|event| event["payload"]["kind"] == "cells-revealed")
    );
    for version in [0, 2, 9] {
        let unrecognized = repack(unpack(&archive), |manifest, bodies| {
            let mut math: Value = serde_json::from_slice(&bodies[0]).unwrap();
            math[3] = json!(version);
            let bytes = encode(&math).unwrap();
            manifest["mathHash"] = json!(sha256(&bytes[..bytes.len() - 1]));
            bodies[0] = bytes;
        });
        assert!(read_run_package(unrecognized.as_slice(), None).is_err());
    }
}

#[test]
fn bounds_a_real_large_ledger_at_the_reserved_size() {
    let archive = make_with_budget(Kind::Verified, 2, 2 * 1024 * 1024, 1000).unwrap();
    assert!(archive.len() > 1024 * 1024);
    assert_eq!(
        read_run_package(archive.as_slice(), None)
            .unwrap()
            .pool
            .len(),
        1000
    );
    assert_eq!(
        make_with_budget(Kind::Verified, 2, archive.len() - 1, 1000)
            .unwrap_err()
            .kind(),
        io::ErrorKind::FileTooLarge
    );
}

#[test]
fn reads_feature_evaluators_only_in_capability_archives() {
    let free_spins = resolve_lines(include_str!(
        "../../../contract/tests/fixtures/free-spins-v5.json"
    ))
    .unwrap();
    let mut ways: Value = serde_json::from_str(include_str!(
        "../../../contract/tests/fixtures/seeded-lines-v1.json"
    ))
    .unwrap();
    ways["evaluatorVersion"] = json!(6);
    ways["modes"][0]["strips"] = json!([["a"], ["a"], ["a"], ["a"], ["a"]]);
    ways["winRules"] = json!({
        "between":"sum","stack":"highest","wilds":[],"multipliers":[],
        "layout":{"heights":[3,2,3,1,1],"inactive":[[0,1]]},
        "rules":[{
            "id":"ways","kind":"ways","direction":"left-to-right","minimum":3,
            "priority":0,"exclusive":false,"overlap":true,"within":"highest-per-path",
            "symbols":["a"],"awards":[{"count":3,"amount":"2000000"}]
        }]
    });
    let mut effects = ways.clone();
    effects["evaluatorVersion"] = json!(7);
    effects["gridEffects"] = json!({"repeat":"respin","limit":1,"refill":[["a",1]],"actions":[]});
    let mut policy_effects = effects.clone();
    policy_effects["maximumReturnPolicy"] = json!({"version": 1, "kind": "capped-continuation"});
    let policy_effects = resolve_lines(&policy_effects.to_string()).unwrap();
    let effects = resolve_lines(&effects.to_string()).unwrap();
    let ways = resolve_lines(&ways.to_string()).unwrap();
    let base_archive = make(Kind::Verified, 1).unwrap();
    for (version, snapshot) in [
        (5, free_spins),
        (6, ways),
        (7, effects),
        (7, policy_effects),
    ] {
        assert_eq!(snapshot.snapshot().evaluator_version, version);
        let plan = serde_json::from_value(json!({
            "rtp":null,"hitRate":null,"cap":"2000000","ranges":[],
            "exacts":[{"payout":"2000000","probability":{"numerator":"1","denominator":"1"}}]
        }))
        .unwrap();
        let run = Generation::prepare(
            &snapshot,
            &plan,
            Settings {
                seed_prefix: [0; 24],
                seed_budget: 1,
                evidence_seeds: 1,
                enumeration_limit: 1,
                max_retained: 1,
                retention_policy: Default::default(),
            },
        )
        .unwrap();
        let mut discovery = run.start();
        run.scan(&mut discovery, 0..1).unwrap();
        assert!(run.build_pool(&discovery).unwrap().is_complete());
        let exported = encode_run_package(
            Kind::Verified,
            Origin {
                run_id: "feature".into(),
                revision_id: None,
                input_digest: "a".repeat(64),
                result_digest: "b".repeat(64),
            },
            &run,
            &snapshot,
            &discovery,
            usize::MAX,
        )
        .unwrap();
        let manifest: Value = serde_json::from_slice(&unpack(&exported)[0]).unwrap();
        assert_eq!(manifest["version"], 7);
        let package = read_run_package(exported.as_slice(), Some(0)).unwrap();
        assert_eq!(package.round.unwrap()["total"], "2000000");
        let forged = repack(unpack(&base_archive), |manifest, bodies| {
            manifest["mathHash"] = json!(snapshot.math_hash());
            bodies[0] = [snapshot.canonical_math(), b"\n"].concat();
        });
        rejects(forged, "event capabilities");
    }
}

const FEATURE_STUDY: &str =
    include_str!("../../../contract/tests/fixtures/free-spins-export-v7.json");

fn feature_archive(
    draft: &str,
    payout: u64,
    cap: u64,
    budget: u32,
    pin_all: bool,
) -> io::Result<Vec<u8>> {
    let snapshot = resolve_lines(draft).unwrap();
    let plan = serde_json::from_value(json!({
        "cap":Amount(cap),"ranges":[],"exacts":[{"payout":Amount(payout),
        "probability":{"numerator":"1","denominator":"1"}}]
    }))
    .unwrap();
    let mut run = Generation::prepare(
        &snapshot,
        &plan,
        Settings {
            seed_prefix: [0; 24],
            seed_budget: budget,
            evidence_seeds: 0,
            enumeration_limit: 1,
            max_retained: budget,
            retention_policy: Default::default(),
        },
    )
    .unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..budget).unwrap();
    if pin_all {
        let pattern = discovery.outcomes().next().unwrap().pattern_hash.clone();
        run = run.with_pattern_pins(BTreeMap::from([(
            Amount(payout),
            BTreeMap::from([(pattern, 10_000)]),
        )]));
    }
    encode_run_package(
        Kind::Verified,
        Origin {
            run_id: "feature-study".into(),
            revision_id: None,
            input_digest: "a".repeat(64),
            result_digest: "b".repeat(64),
        },
        &run,
        &snapshot,
        &discovery,
        usize::MAX,
    )
}

#[test]
fn fitted_feature_archive_checks_capabilities_and_distribution_independently() {
    use emotiona_contract::generation::{Family, FitPreferences};

    let snapshot = resolve_lines(FEATURE_STUDY).unwrap();
    let payout = Amount(5_000_000);
    let plan = serde_json::from_value(json!({
        "cap":"8000000","ranges":[],
        "exacts":[{"payout":payout,"probability":{"numerator":"1","denominator":"1"}}]
    }))
    .unwrap();
    let run = Generation::prepare(
        &snapshot,
        &plan,
        Settings {
            seed_prefix: [0; 24],
            seed_budget: 8,
            evidence_seeds: 4,
            enumeration_limit: 10,
            max_retained: 8,
            retention_policy: Default::default(),
        },
    )
    .unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..8).unwrap();
    let (_, fit) = run
        .compare_diversity(
            &discovery,
            payout,
            Some(&FitPreferences {
                priorities: BTreeMap::from([(Family::Features, 1)]),
                experience_minima: BTreeMap::new(),
            }),
        )
        .unwrap();
    let run = run.with_diversity_fits(BTreeMap::from([(payout, fit.unwrap())]));
    let archive = encode_run_package_with_supplements(
        Kind::Verified,
        Origin {
            run_id: "fitted-feature".into(),
            revision_id: None,
            input_digest: "a".repeat(64),
            result_digest: "b".repeat(64),
        },
        &run,
        &snapshot,
        &discovery,
        Supplements::default(),
        usize::MAX,
    )
    .unwrap();
    let verified = read_run_package(&archive[..], Some(0)).unwrap();
    assert_eq!(verified.version, 7);
    assert_eq!(
        verified.required_event_capabilities,
        [
            EventCapability::FeatureTransitions,
            EventCapability::ScopedVariables
        ]
    );
    assert_eq!(verified.distribution_hash, run.distribution_hash().unwrap());
    assert_eq!(verified.diversity_fits, *run.diversity_fits());
    assert_eq!(verified.total_mass, share(1, 1));
    let parts = unpack(&archive);
    rejects(
        repack(parts.clone(), |manifest, _| {
            manifest["requiredEventCapabilities"] = json!(["feature-transitions"]);
        }),
        "required event capabilities disagree",
    );
    rejects(
        repack(parts.clone(), |manifest, _| {
            manifest["distributionHash"] = json!("0".repeat(64));
        }),
        "distribution identity disagrees",
    );
    rejects(
        repack(parts, |manifest, _| {
            manifest["version"] = json!(6);
        }),
        "required event capabilities disagree",
    );
}

#[test]
fn reads_the_five_times_study_and_rejects_a_missing_multiplier_at_the_same_total() {
    let bytes = feature_archive(FEATURE_STUDY, 5_000_000, 8_000_000, 1, false).unwrap();
    let read = read_run_package(bytes.as_slice(), Some(0)).unwrap();
    assert_eq!(read.version, 7);
    assert_eq!(
        read.required_event_capabilities,
        [
            EventCapability::FeatureTransitions,
            EventCapability::ScopedVariables
        ]
    );
    assert_eq!(read.rtp, share(5, 1));
    let round = read.round.unwrap();
    let events = round["events"].as_array().unwrap();
    let credits: Vec<_> = events
        .iter()
        .filter(|event| event["payload"]["kind"] == "award-applied")
        .map(|event| event["delta"].as_str().unwrap())
        .collect();
    assert_eq!(credits, ["2000000", "1000000", "2000000"]);
    let multipliers: Vec<_> = events
        .iter()
        .filter(|event| event["payload"]["id"] == "current-multiplier")
        .map(|event| {
            (
                &event["payload"]["scope"],
                &event["payload"]["value"]["value"],
            )
        })
        .collect();
    assert_eq!(
        multipliers,
        [(&json!("spin"), &json!(1)), (&json!("spin"), &json!(2))]
    );
    assert_eq!(events.last().unwrap()["runningTotal"], "5000000");

    let missing_multiplier = repack(unpack(&bytes), |manifest, bodies| {
        let mut rounds = records(&bodies[3]);
        let events = rounds[0]["events"].as_array_mut().unwrap();
        let multiplier = events
            .iter()
            .position(|event| event["payload"]["id"] == "current-multiplier")
            .unwrap();
        events.remove(multiplier);
        for (sequence, event) in events.iter_mut().enumerate() {
            event["sequence"] = json!(sequence);
        }
        assert_eq!(events.last().unwrap()["runningTotal"], "5000000");
        manifest["odds"]["eventCount"] = json!(events.len());
        bodies[3] = encode_records(rounds);
    });
    rejects(
        missing_multiplier,
        "delivered events differ from deterministic replay",
    );

    for invalid_capabilities in [
        json!([]),
        json!(["scoped-variables", "feature-transitions"]),
        json!(["feature-transitions", "feature-transitions"]),
        json!([
            "feature-transitions",
            "scoped-variables",
            "grid-transformations"
        ]),
    ] {
        rejects(
            repack(unpack(&bytes), |manifest, _| {
                manifest["requiredEventCapabilities"] = invalid_capabilities;
            }),
            "event capabilities",
        );
    }
    rejects(
        repack(unpack(&bytes), |manifest, _| {
            manifest
                .as_object_mut()
                .unwrap()
                .remove("requiredEventCapabilities");
        }),
        "event capabilities",
    );
    rejects(
        repack(unpack(&bytes), |manifest, _| {
            manifest["requiredEventCapabilities"][0] = json!("future-event");
        }),
        "unknown variant",
    );
    for downgrade in [5, 6] {
        rejects(
            repack(unpack(&bytes), |manifest, _| {
                manifest["version"] = json!(downgrade);
            }),
            "archive version",
        );
    }
    let lines = make(Kind::Verified, 1).unwrap();
    rejects(
        repack(unpack(&lines), |manifest, _| {
            manifest["requiredEventCapabilities"] = json!(["scoped-variables"]);
        }),
        "event capabilities",
    );
    rejects(
        repack(unpack(&lines), |manifest, _| {
            manifest["version"] = json!(7);
            manifest["requiredEventCapabilities"] =
                json!(["feature-transitions", "scoped-variables"]);
        }),
        "event capabilities",
    );
}

#[test]
fn free_spins_preserve_an_in_feature_cap_stop_and_a_complete_capped_continuation() {
    let cap = 4_000_000;
    let bytes = feature_archive(FEATURE_STUDY, cap, cap, 1, false).unwrap();
    let read = read_run_package(bytes.as_slice(), Some(0)).unwrap();
    let round = read.round.unwrap();
    let events = round["events"].as_array().unwrap();
    assert_eq!(events.last().unwrap()["payload"]["reason"], "hard-cap");
    assert_eq!(
        events.last().unwrap()["modePath"],
        json!(["base", "free-spins"])
    );
    assert!(
        !events
            .iter()
            .any(|event| event["payload"]["kind"] == "feature-exited")
    );
    let last_credit = &events[events.len() - 2];
    assert_eq!(last_credit["delta"], "1000000");
    assert_eq!(last_credit["payload"]["requested"], "2000000");
    assert_eq!(round["total"], "4000000");

    let mut study: Value = serde_json::from_str(FEATURE_STUDY).unwrap();
    study["maximumReturnPolicy"] = json!({"version":1,"kind":"capped-continuation"});
    let bytes = feature_archive(&study.to_string(), cap, cap, 1, false).unwrap();
    let read = read_run_package(bytes.as_slice(), Some(0)).unwrap();
    assert_eq!(read.pool[0].raw_award, Some(RoundAward(5_000_000)));
    assert_eq!(read.pool[0].payout, Amount(cap));
    let round = read.round.unwrap();
    let events = round["events"].as_array().unwrap();
    assert_eq!(
        events[events.len() - 2]["payload"]["kind"],
        "feature-exited"
    );
    assert_eq!(events.last().unwrap()["payload"]["reason"], "finished");
    assert_eq!(round["maximumReturn"]["rawAward"], "5000000");
    assert_eq!(round["maximumReturn"]["creditedAward"], "4000000");
}

#[test]
fn reads_a_final_spin_retrigger_and_the_feature_boundary() {
    let draft = include_str!("../../../contract/tests/fixtures/free-spins-v5.json");
    let bytes = feature_archive(draft, 17_000_000, 20_000_000, 4, false).unwrap();
    let package = read_run_package(bytes.as_slice(), Some(3)).unwrap();
    let round = package.round.unwrap();
    let events = round["events"].as_array().unwrap();
    let spins: Vec<_> = events
        .iter()
        .filter(|event| event["payload"]["id"] == "spins-remaining")
        .map(|event| {
            assert_eq!(event["payload"]["scope"], "feature");
            event["payload"]["value"]["value"].as_u64().unwrap()
        })
        .collect();
    assert_eq!(spins, [2, 1, 0, 3, 2, 1, 0]);
    assert_eq!(
        events[events.len() - 2]["payload"]["kind"],
        "feature-exited"
    );
    assert_eq!(events.last().unwrap()["modePath"], json!(["base"]));
    assert_eq!(round["total"], "17000000");
}

#[test]
fn feature_archives_bind_pins_and_policy_while_replaying_cap_stops_and_refills() {
    let mut grid: Value = serde_json::from_str(FEATURE_STUDY).unwrap();
    grid["evaluatorVersion"] = json!(7);
    grid.as_object_mut().unwrap().remove("freeSpins");
    grid["winRules"]["rules"]
        .as_array_mut()
        .unwrap()
        .truncate(1);
    grid["gridEffects"] = json!({"repeat":"cascade","limit":1,"refill":[["a",1]],"actions":[]});
    let hard_stop = feature_archive(&grid.to_string(), 1_000_000, 1_000_000, 1, false).unwrap();
    let stop = read_run_package(hard_stop.as_slice(), Some(0))
        .unwrap()
        .round
        .unwrap();
    let events = stop["events"].as_array().unwrap();
    assert_eq!(events.last().unwrap()["payload"]["reason"], "hard-cap");
    assert!(
        !events
            .iter()
            .any(|event| event["payload"]["kind"] == "grid-transformed")
    );

    let policy = json!({"version":1,"kind":"capped-continuation"});
    grid["maximumReturnPolicy"] = policy.clone();
    let continued = feature_archive(&grid.to_string(), 1_000_000, 1_000_000, 1, true).unwrap();
    let package = read_run_package(continued.as_slice(), Some(0)).unwrap();
    assert_eq!(package.version, 7);
    assert_eq!(package.pool[0].raw_award, Some(RoundAward(2_000_000)));
    assert_eq!(package.pool[0].weight, share(1, 1));
    assert!(package.pattern_pins.contains_key(&Amount(1_000_000)));
    let round = package.round.unwrap();
    let events = round["events"].as_array().unwrap();
    assert_eq!(
        round["maximumReturn"],
        json!({
            "policy":policy,"rawAward":"2000000","creditedAward":"1000000","poolEligible":true
        })
    );
    assert_eq!(events.last().unwrap()["payload"]["reason"], "finished");
    let refill = events
        .iter()
        .find(|event| event["payload"]["operation"] == "cascade")
        .unwrap();
    assert_eq!(refill["payload"]["before"], json!(vec![vec!["star"; 3]; 5]));
    assert_eq!(refill["payload"]["after"], json!(vec![vec!["a"; 3]; 5]));
    let draws = refill["payload"]["drawSequences"].as_array().unwrap();
    assert_eq!(draws.len(), 15);
    for index in draws {
        let draw = &events[index.as_u64().unwrap() as usize]["payload"];
        assert_eq!(draw["kind"], "drawn");
        assert_eq!(draw["value"], 0);
    }
    rejects(
        repack(unpack(&continued), |manifest, _| {
            manifest["maximumReturn"]["policy"]["kind"] = json!("natural-limit");
        }),
        "maximum return policy",
    );
    rejects(
        repack(unpack(&continued), |manifest, _| {
            manifest["distributionHash"] = json!("0".repeat(64));
        }),
        "distribution identity",
    );

    grid["maximumReturnPolicy"]["kind"] = json!("pool-exclusion");
    let error = feature_archive(&grid.to_string(), 1_000_000, 1_000_000, 1, false).unwrap_err();
    assert!(error.to_string().contains("uncovered positive payout"));
    grid["maximumReturnPolicy"]["kind"] = json!("natural-limit");
    let natural = feature_archive(&grid.to_string(), 2_000_000, 3_000_000, 1, false).unwrap();
    let package = read_run_package(natural.as_slice(), Some(0)).unwrap();
    assert_eq!(package.rtp, share(2, 1));
    assert_eq!(
        package.round.unwrap()["maximumReturn"]["creditedAward"],
        "2000000"
    );
}

#[test]
fn archive_ratios_can_exceed_the_original_member_parser_bound() {
    let weight = json!({"numerator":"1", "denominator":format!("{}1", "9".repeat(4300))});
    assert!(serde_json::from_value::<Share>(weight.clone()).is_err());
    let row: RunPoolRound = serde_json::from_value(json!({
        "ordinal": 0, "seed": vec![0; 32], "payout":"0", "weight":weight,
    }))
    .unwrap();
    assert_eq!(row.weight.denominator().to_string().len(), 4301);
}

#[test]
fn rejects_missing_and_inaccurate_disclosure_even_with_intact_files() {
    assert!(make(Kind::Verified, 11).is_err());
    let bytes = make(Kind::Development, 11).unwrap();
    let package = read_run_package(bytes.as_slice(), None).unwrap();
    assert_eq!(package.seed_shortfalls.len(), 1);
    assert_eq!(package.seed_shortfalls[0].required, Amount(11));
    for mutation in 0..4 {
        rejects(
            repack(unpack(&bytes), |manifest, _| match mutation {
                0 => manifest["seedShortfalls"] = json!([]),
                1 => manifest["seedShortfalls"][0]["actual"] = json!("11"),
                2 => manifest["seedShortfalls"]
                    .as_array_mut()
                    .unwrap()
                    .push(json!({
                        "scope":"exact","lower":"0","upper":"0","actual":"0","required":"1"
                    })),
                _ => manifest
                    .as_object_mut()
                    .unwrap()
                    .remove("seedShortfalls")
                    .map(|_| ())
                    .unwrap(),
            }),
            if mutation == 3 {
                "missing field"
            } else {
                "inaccurate seed shortfall"
            },
        );
    }
}

#[test]
fn rejects_payout_removal_even_when_exact_rtp_is_preserved() {
    let bytes = make(Kind::Verified, 1).unwrap();
    let forged = repack(unpack(&bytes), |manifest, bodies| {
        let pool = records(&bodies[2]);
        let mut kept = Vec::new();
        let mut events = Vec::new();
        for (mut row, round) in pool.into_iter().zip(records(&bodies[3])) {
            if row["payout"] != "1000000" {
                let weight: Share = serde_json::from_value(row["weight"].clone()).unwrap();
                row["weight"] = json!(&weight + &weight);
                kept.push(row);
                events.push(round);
            }
        }
        manifest["odds"]["roundCount"] = json!(kept.len());
        manifest["odds"]["eventCount"] = json!(
            events
                .iter()
                .map(|event| event["events"].as_array().unwrap().len())
                .sum::<usize>()
        );
        manifest["odds"]["hitRate"] = json!(share(1, 2));
        assert_eq!(manifest["odds"]["rtp"], json!(share(1, 1)));
        bodies[2] = encode_records(kept);
        bodies[3] = encode_records(events);
    });
    rejects(forged, "pool row differs");
}

#[test]
fn rejects_rehashed_definition_weight_round_and_award_changes() {
    let bytes = make(Kind::Verified, 1).unwrap();
    rejects(
        repack(unpack(&bytes), |_, bodies| {
            bodies[0] = [draft("3.0").canonical_math(), b"\n"].concat();
        }),
        "definition identity disagrees",
    );
    rejects(
        repack(unpack(&bytes), |_, bodies| {
            let mut rows = records(&bodies[2]);
            rows[0]["weight"] = json!(share(1, 99));
            bodies[2] = encode_records(rows);
        }),
        "pool row differs",
    );
    rejects(
        repack(unpack(&bytes), |_, bodies| {
            let mut rounds = records(&bodies[3]);
            rounds.pop();
            bodies[3] = encode_records(rounds);
        }),
        "missing archive record",
    );
    rejects(
        repack(unpack(&bytes), |_, bodies| {
            let mut rounds = records(&bodies[3]);
            let award = rounds
                .iter_mut()
                .find_map(|round| {
                    round["events"]
                        .as_array_mut()
                        .unwrap()
                        .iter_mut()
                        .find(|event| event["payload"]["kind"] == "award-applied")
                })
                .unwrap();
            award["payload"]["id"] = json!("substituted");
            bodies[3] = encode_records(rounds);
        }),
        "delivered events differ",
    );
}

#[test]
fn policy_package_binds_observed_statistics_and_credits_to_seeded_replay() {
    let package = |policy: &str, exact: &str, budget: u32, supplements| {
        let mut draft: Value = serde_json::from_str(include_str!(
            "../../../contract/tests/fixtures/seeded-lines-v1.json"
        ))
        .unwrap();
        draft["maximumReturnPolicy"] = json!({"version": 1, "kind": policy});
        draft["modes"][0]["strips"] = json!([["b", "a"], ["a"], ["a"], ["a"], ["a"]]);
        draft["modes"][0]["lines"] = json!([{"id":"middle","rows":[1,1,1,1,1]}]);
        draft["modes"][0]["awards"] = json!([
            {"symbolId":"a","count":5,"amount":["5500"],"quantize":"exact"}
        ]);
        let snapshot = resolve_lines(&draft.to_string()).unwrap();
        let plan = serde_json::from_value(json!({
            "cap":"5000000000", "ranges":[], "exacts":[
                {"payout":exact,"probability":{"numerator":"1","denominator":"1"}}
            ]
        }))
        .unwrap();
        let run = Generation::prepare(
            &snapshot,
            &plan,
            Settings {
                seed_prefix: [0; 24],
                seed_budget: budget,
                evidence_seeds: 0,
                enumeration_limit: 2,
                max_retained: budget,
                retention_policy: Default::default(),
            },
        )
        .unwrap();
        let mut discovery = run.start();
        run.scan(&mut discovery, 0..budget).unwrap();
        encode_run_package_with_supplements(
            Kind::Verified,
            Origin {
                run_id: "maximum-return".into(),
                revision_id: None,
                input_digest: "a".repeat(64),
                result_digest: "b".repeat(64),
            },
            &run,
            &snapshot,
            &discovery,
            supplements,
            usize::MAX,
        )
    };
    // The first seed lands on A, so only an excluded observation is seen.
    assert!(
        package("pool-exclusion", "0", 1, Supplements::default())
            .unwrap_err()
            .to_string()
            .contains("uncovered positive payout")
    );
    let bytes = package(
        "capped-continuation",
        "5000000000",
        12,
        Supplements::default(),
    )
    .unwrap();
    let reopened = read_run_package(bytes.as_slice(), Some(0)).unwrap();
    assert_eq!(
        reopened.round.unwrap()["maximumReturn"]["rawAward"],
        json!("5500000000")
    );
    let manifest: Value = serde_json::from_slice(&unpack(&bytes)[0]).unwrap();
    assert_eq!(manifest["version"], 4);
    assert_eq!(manifest["maximumReturn"]["creditedMaximum"], "5000000000");
    assert_eq!(manifest["maximumReturn"]["rawMaximum"], "5500000000");
    for version in [2, 3] {
        rejects(
            repack(unpack(&bytes), |manifest, _| {
                manifest["version"] = json!(version)
            }),
            "archive version",
        );
    }
    rejects(
        repack(unpack(&bytes), |manifest, _| {
            manifest["maximumReturn"]["policy"]["kind"] = json!("natural-limit");
        }),
        "maximum return policy",
    );
    rejects(
        repack(unpack(&bytes), |manifest, _| {
            manifest["maximumReturn"]["rawMaximum"] = json!("5500000001");
        }),
        "maximum return statistics disagree with replayed discovery",
    );
    rejects(
        repack(unpack(&bytes), |_, bodies| {
            let mut pool = records(&bodies[2]);
            pool[0]["rawAward"] = json!("5500000001");
            bodies[2] = encode_records(pool);
        }),
        "pool row differs from frozen allocation and seed",
    );
    rejects(
        repack(unpack(&bytes), |_, bodies| {
            let mut events = records(&bodies[3]);
            events[0]["maximumReturn"]["rawAward"] = json!("5500000001");
            bodies[3] = encode_records(events);
        }),
        "deterministic replay",
    );
    rejects(
        repack(unpack(&make(Kind::Verified, 1).unwrap()), |manifest, _| {
            manifest["version"] = json!(4);
        }),
        "archive version",
    );

    for math_report in [false, true] {
        for replay_evidence in [false, true] {
            let supplements = Supplements {
                math_report,
                replay_evidence,
                visual_kit: false,
            };
            let bytes = package("capped-continuation", "5000000000", 12, supplements).unwrap();
            let verified = read_run_package(bytes.as_slice(), Some(0)).unwrap();
            assert_eq!(verified.supplements, supplements);
            assert_eq!(verified.pool[0].raw_award, Some(RoundAward(5_500_000_000)));
            let mut tar = tar::Archive::new(bytes.as_slice());
            let manifest: Value =
                serde_json::from_reader(tar.entries().unwrap().next().unwrap().unwrap()).unwrap();
            assert_eq!(manifest["version"], 4);
            assert_eq!(
                manifest["files"].as_array().unwrap().len(),
                4 + usize::from(math_report) + usize::from(replay_evidence)
            );
        }
    }

    let natural = package("natural-limit", "5500000000", 12, Supplements::default()).unwrap();
    let reopened = read_run_package(natural.as_slice(), None).unwrap();
    assert_eq!(reopened.pool[0].payout, Amount(5_500_000_000));
    let excluded = package("pool-exclusion", "0", 12, Supplements::default()).unwrap();
    let reopened = read_run_package(excluded.as_slice(), None).unwrap();
    assert!(reopened.pool.iter().all(|row| row.payout == Amount(0)));
    assert!(reopened.pool.len() < 12);
}

#[test]
fn pattern_pins_and_maximum_return_verify_independently_in_version_five() {
    let base = json!({
        "version":1,"evaluatorVersion":1,"streamVersion":1,"id":"test","modeId":"base",
        "modes":[{
            "id":"base","symbols":["a","b"],
            "strips":[["b","a"],["a"],["a"],["a"],["a"]],
            "lines":[{"id":"middle","rows":[1,1,1,1,1]},{"id":"top","rows":[0,0,0,0,0]}],
            "awards":[{"symbolId":"a","count":5,"amount":["5500"],"quantize":"exact"}]
        }]
    });
    let cap = Amount(5_000_000_000);
    let plan = serde_json::from_value(json!({
        "cap":cap,"ranges":[],"exacts":[{"payout":cap,"probability":{"numerator":"1","denominator":"1"}}]
    })).unwrap();
    let mut baseline_distribution = None;
    for opted_in in [false, true] {
        let mut authored = base.clone();
        if opted_in {
            authored["maximumReturnPolicy"] = json!({"version":1,"kind":"capped-continuation"});
        }
        let snapshot = resolve_lines(&authored.to_string()).unwrap();
        let run = Generation::prepare(
            &snapshot,
            &plan,
            Settings {
                seed_prefix: [0; 24],
                seed_budget: 12,
                evidence_seeds: 0,
                enumeration_limit: 2,
                max_retained: 12,
                retention_policy: Default::default(),
            },
        )
        .unwrap();
        let mut discovery = run.start();
        run.scan(&mut discovery, 0..12).unwrap();
        let checkpoint = discovery.checkpoint().unwrap();
        let pattern = discovery.outcomes().next().unwrap().pattern_hash.clone();
        assert!(
            discovery
                .outcomes()
                .any(|outcome| outcome.pattern_hash != pattern)
        );
        let pins = BTreeMap::from([(cap, BTreeMap::from([(pattern.clone(), 2500)]))]);
        let run = run.with_pattern_pins(pins.clone());
        assert_eq!(
            run.restore(&checkpoint).unwrap().checkpoint().unwrap(),
            checkpoint
        );
        let bytes = encode_run_package_with_supplements(
            Kind::Verified,
            Origin {
                run_id: "pinned-policy".into(),
                revision_id: None,
                input_digest: "a".repeat(64),
                result_digest: "b".repeat(64),
            },
            &run,
            &snapshot,
            &discovery,
            Supplements::default(),
            usize::MAX,
        )
        .unwrap();
        let package = read_run_package(bytes.as_slice(), Some(0)).unwrap();
        assert_eq!(package.pattern_pins, pins);
        let distribution = run.distribution_hash().unwrap().unwrap();
        assert_eq!(
            package.distribution_hash.as_deref(),
            Some(distribution.as_str())
        );
        if opted_in {
            assert_ne!(baseline_distribution.as_ref(), Some(&distribution));
        } else {
            baseline_distribution = Some(distribution.clone());
        }
        assert_eq!(package.maximum_return, discovery.maximum_return());
        let pinned_mass = package
            .pool
            .iter()
            .zip(discovery.outcomes())
            .filter(|(_, outcome)| outcome.pattern_hash == pattern)
            .fold(share(0, 1), |mass, (row, _)| &mass + &row.weight);
        assert_eq!(pinned_mass, share(1, 4));
        let manifest: Value = serde_json::from_slice(&unpack(&bytes)[0]).unwrap();
        assert_eq!(manifest["version"], 5);
        assert_eq!(manifest["distributionHash"], distribution);
        assert_eq!(manifest.get("maximumReturn").is_some(), opted_in);
        assert!(
            package
                .pool
                .iter()
                .all(|row| row.raw_award == opted_in.then_some(RoundAward(5_500_000_000)))
        );
        rejects(
            repack(unpack(&bytes), |manifest, _| manifest["version"] = json!(4)),
            "archive version",
        );
        rejects(
            repack(unpack(&bytes), |_, bodies| {
                let mut targets: Value = serde_json::from_slice(&bodies[1]).unwrap();
                targets["patternPins"]["5000000000"][&pattern] = json!(3000);
                bodies[1] = encode(&targets).unwrap();
            }),
            "distribution identity disagrees",
        );
        rejects(
            repack(unpack(&bytes), |_, bodies| {
                let mut pool = records(&bodies[2]);
                pool[0]["weight"] = json!({"numerator":"1","denominator":"1"});
                bodies[2] = encode_records(pool);
            }),
            "pool row differs",
        );
        if opted_in {
            rejects(
                repack(unpack(&bytes), |manifest, _| {
                    manifest["maximumReturn"]["rawMaximum"] = json!("5500000001")
                }),
                "maximum return statistics",
            );
            rejects(
                repack(unpack(&bytes), |_, bodies| {
                    let mut targets: Value = serde_json::from_slice(&bodies[1]).unwrap();
                    targets["checkpoint"]["maximumReturn"]["rawMaximum"] = json!("5500000001");
                    bodies[1] = encode(&targets).unwrap();
                }),
                "InvalidCheckpoint",
            );
        }
    }
}

#[test]
fn per_bucket_saturated_early_stop_archive_verifies_and_rejects_tampering() {
    let snapshot = draft("2.0");
    let plan: PlanInput = serde_json::from_value(json!({
        "cap": "2000000", "ranges": [], "exacts": [
            {"payout": "0", "probability": {"numerator": "1", "denominator": "4"}},
            {"payout": "1000000", "probability": {"numerator": "1", "denominator": "2"},
             "minima": {"distinctSeeds": 2}},
            {"payout": "2000000", "probability": {"numerator": "1", "denominator": "4"}}
        ]
    }))
    .unwrap();
    let run = Generation::prepare(
        &snapshot,
        &plan,
        Settings {
            seed_prefix: [2; 24],
            seed_budget: 2_000,
            evidence_seeds: 0,
            enumeration_limit: 3,
            max_retained: 24,
            retention_policy: RetentionPolicy::PerBucket,
        },
    )
    .unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..2_000).unwrap();
    assert!(discovery.is_saturated());
    let stopped_at = discovery.searched();
    assert!(stopped_at < 2_000);

    let origin = Origin {
        run_id: "per-bucket-early".into(),
        revision_id: Some("rev-1".into()),
        input_digest: "a".repeat(64),
        result_digest: "b".repeat(64),
    };
    for supplements in [
        Supplements::default(),
        Supplements {
            math_report: true,
            replay_evidence: true,
            visual_kit: false,
        },
    ] {
        let bytes = encode_run_package_with_supplements(
            Kind::Verified,
            origin.clone(),
            &run,
            &snapshot,
            &discovery,
            supplements,
            usize::MAX,
        )
        .unwrap();
        let first_ordinal = discovery.outcomes().next().unwrap().ordinal;
        let package = read_run_package(bytes.as_slice(), Some(first_ordinal)).unwrap();
        assert_eq!(package.version, 8);
        assert_eq!(package.kind, Kind::Verified);
        assert_eq!(package.supplements, supplements);
        assert_eq!(package.total_mass, share(1, 1));
        assert_eq!(package.hit_rate, share(3, 4));
        assert_eq!(package.rtp, share(1, 1));
        assert_eq!(package.pool.len(), 24);
        assert!(package.seed_shortfalls.is_empty());
        assert!(package.round.is_some());
    }

    let bytes = encode_run_package(
        Kind::Verified,
        origin.clone(),
        &run,
        &snapshot,
        &discovery,
        usize::MAX,
    )
    .unwrap();
    let parts = unpack(&bytes);
    let manifest: Value = serde_json::from_slice(&parts[0]).unwrap();
    assert_eq!(manifest["version"], 8);
    assert!(manifest.get("requiredEventCapabilities").is_none());
    let targets: Value = serde_json::from_slice(&parts[2]).unwrap();
    assert_eq!(targets["settings"]["retentionPolicy"], json!("per-bucket"));
    assert_eq!(
        targets["checkpoint"]["ranges"],
        json!([{"start": 0, "end": stopped_at}])
    );

    // Per-bucket archives require version 8; v2-v7 and unknown versions are rejected.
    for version in [2, 3, 4, 5, 6, 7] {
        rejects(
            repack(parts.clone(), |manifest, _| {
                manifest["version"] = json!(version);
            }),
            "archive version",
        );
    }
    for (version, expected) in [
        (9, "a visual kit requires version 9"),
        (10, "unsupported run archive version"),
    ] {
        rejects(
            repack(parts.clone(), |manifest, _| {
                manifest["version"] = json!(version);
            }),
            expected,
        );
    }
    // Legacy global-limit archive relabelled as v8 is rejected.
    rejects(
        repack(unpack(&make(Kind::Verified, 1).unwrap()), |manifest, _| {
            manifest["version"] = json!(8);
        }),
        "archive version disagrees",
    );
    // Spurious feature capabilities on a base evaluator v8 archive are rejected.
    rejects(
        repack(parts.clone(), |manifest, _| {
            manifest["requiredEventCapabilities"] = json!(["feature-transitions"]);
        }),
        "event capabilities",
    );

    // Required post-serialization tamper checks: weight, missing round, award.
    rejects(
        repack(parts.clone(), |_, bodies| {
            let mut rows = records(&bodies[2]);
            rows[0]["weight"] = json!(share(1, 100));
            bodies[2] = encode_records(rows);
        }),
        "pool row differs",
    );
    rejects(
        repack(parts.clone(), |manifest, bodies| {
            let mut rows = records(&bodies[2]);
            rows.pop();
            let mut events = records(&bodies[3]);
            events.pop();
            manifest["odds"]["roundCount"] = json!(rows.len());
            bodies[2] = encode_records(rows);
            bodies[3] = encode_records(events);
        }),
        "missing archive record",
    );
    rejects(
        repack(parts.clone(), |_, bodies| {
            let mut events = records(&bodies[3]);
            events[0]["total"] = json!("9999999");
            bodies[3] = encode_records(events);
        }),
        "deterministic replay",
    );

    // Stripping retentionPolicy breaks v8 version agreement, and downgrading to v2
    // breaks runHash binding.
    rejects(
        repack(parts.clone(), |_, bodies| {
            let mut targets: Value = serde_json::from_slice(&bodies[1]).unwrap();
            targets["settings"]
                .as_object_mut()
                .unwrap()
                .remove("retentionPolicy");
            bodies[1] = encode(&targets).unwrap();
        }),
        "archive version disagrees",
    );
    rejects(
        repack(parts.clone(), |manifest, bodies| {
            manifest["version"] = json!(2);
            let mut targets: Value = serde_json::from_slice(&bodies[1]).unwrap();
            targets["settings"]
                .as_object_mut()
                .unwrap()
                .remove("retentionPolicy");
            bodies[1] = encode(&targets).unwrap();
        }),
        "run identity disagrees",
    );

    // Claiming scanned seeds past the deterministic early-stop point is rejected.
    rejects(
        repack(parts, |_, bodies| {
            let mut targets: Value = serde_json::from_slice(&bodies[1]).unwrap();
            targets["checkpoint"]["ranges"][0]["end"] = json!(stopped_at + 4);
            bodies[1] = encode(&targets).unwrap();
        }),
        "InvalidCheckpoint",
    );

    // A premature prefix that covers all payouts without saturating buckets is rejected.
    let mut premature = run.start();
    let mut prefix = 1;
    loop {
        run.scan(&mut premature, (prefix - 1)..prefix).unwrap();
        let pool = run.build_pool(&premature).unwrap();
        if pool.is_complete() {
            assert!(!pool.is_saturated());
            break;
        }
        prefix += 1;
    }
    let premature_bytes = encode_run_package(
        Kind::Verified,
        origin,
        &run,
        &snapshot,
        &premature,
        usize::MAX,
    )
    .unwrap();
    rejects(premature_bytes, "incomplete or noncanonical checkpoint");
}

#[test]
fn per_bucket_deep_budget_rare_recovery_and_development_shortfall_round_trip() {
    let mut strip = vec!["b"; 50];
    strip[0] = "a";
    let snapshot = resolve_lines(
        &json!({
            "version": 1, "evaluatorVersion": 1, "streamVersion": 1,
            "id": "deep-export", "modeId": "base",
            "modes": [{
                "id": "base", "symbols": ["a", "b"],
                "strips": [strip, strip, ["a"], ["a"], ["a"]],
                "lines": [{"id": "middle", "rows": [1, 1, 1, 1, 1]}],
                "awards": [{"symbolId": "a", "count": 5, "amount": ["25"], "quantize": "exact"}]
            }]
        })
        .to_string(),
    )
    .unwrap();
    let plan: PlanInput = serde_json::from_value(json!({
        "cap": "25000000", "ranges": [], "exacts": [
            {"payout": "0", "probability": {"numerator": "99", "denominator": "100"}},
            {"payout": "25000000", "probability": {"numerator": "1", "denominator": "100"},
             "minima": {"distinctSeeds": 20}}
        ]
    }))
    .unwrap();
    let run = Generation::prepare(
        &snapshot,
        &plan,
        Settings {
            seed_prefix: [9; 24],
            seed_budget: 20_000,
            evidence_seeds: 0,
            enumeration_limit: 2_500,
            max_retained: 64,
            retention_policy: RetentionPolicy::PerBucket,
        },
    )
    .unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..20_000).unwrap();
    assert_eq!(discovery.searched(), 20_000);
    assert!(!discovery.is_saturated());
    let pool = run.build_pool(&discovery).unwrap();
    assert!(pool.missing_probability().is_zero());
    assert!(pool.buckets()[0].saturated);
    assert!(!pool.buckets()[1].outcomes.is_empty() && pool.buckets()[1].outcomes.len() < 20);

    let origin = Origin {
        run_id: "deep-shortfall".into(),
        revision_id: None,
        input_digest: "a".repeat(64),
        result_digest: "b".repeat(64),
    };
    assert!(
        encode_run_package(
            Kind::Verified,
            origin.clone(),
            &run,
            &snapshot,
            &discovery,
            usize::MAX,
        )
        .unwrap_err()
        .to_string()
        .contains("mandatory distinct seed shortfall")
    );
    let archive = encode_run_package(
        Kind::Development,
        origin,
        &run,
        &snapshot,
        &discovery,
        usize::MAX,
    )
    .unwrap();
    let rare_ordinal = pool.buckets()[1].outcomes[0].ordinal;
    let verified = read_run_package(archive.as_slice(), Some(rare_ordinal)).unwrap();
    assert_eq!(verified.version, 8);
    assert_eq!(verified.kind, Kind::Development);
    assert_eq!(verified.total_mass, share(1, 1));
    assert_eq!(verified.hit_rate, share(1, 100));
    assert_eq!(verified.rtp, share(25, 100));
    assert_eq!(verified.seed_shortfalls.len(), 1);
    assert!(verified.round.is_some());

    // V8 composes cleanly with feature evaluators and requires their exact capabilities.
    let feature_snapshot = resolve_lines(FEATURE_STUDY).unwrap();
    let feature_plan = serde_json::from_value(json!({
        "cap": "8000000", "ranges": [],
        "exacts": [{"payout": "5000000", "probability": {"numerator": "1", "denominator": "1"}}]
    }))
    .unwrap();
    let feature_run = Generation::prepare(
        &feature_snapshot,
        &feature_plan,
        Settings {
            seed_prefix: [4; 24],
            seed_budget: 64,
            evidence_seeds: 4,
            enumeration_limit: 10,
            max_retained: 4,
            retention_policy: RetentionPolicy::PerBucket,
        },
    )
    .unwrap();
    let mut feature_discovery = feature_run.start();
    feature_run.scan(&mut feature_discovery, 0..64).unwrap();
    assert!(feature_discovery.is_saturated());
    assert!(feature_discovery.searched() < 64);
    let feature_archive = encode_run_package(
        Kind::Verified,
        Origin {
            run_id: "per-bucket-feature".into(),
            revision_id: None,
            input_digest: "a".repeat(64),
            result_digest: "b".repeat(64),
        },
        &feature_run,
        &feature_snapshot,
        &feature_discovery,
        usize::MAX,
    )
    .unwrap();
    let feature_package = read_run_package(feature_archive.as_slice(), Some(0)).unwrap();
    assert_eq!(feature_package.version, 8);
    assert_eq!(
        feature_package.required_event_capabilities,
        [
            EventCapability::FeatureTransitions,
            EventCapability::ScopedVariables
        ]
    );
    let feature_parts = unpack(&feature_archive);
    rejects(
        repack(feature_parts.clone(), |manifest, _| {
            manifest
                .as_object_mut()
                .unwrap()
                .remove("requiredEventCapabilities");
        }),
        "event capabilities",
    );
    rejects(
        repack(feature_parts, |manifest, _| {
            manifest["version"] = json!(7);
        }),
        "archive version disagrees",
    );
}

#[test]
fn per_bucket_early_stop_with_unmet_minimum_reports_shortfall_and_accepts_development_export() {
    let snapshot = draft("2.0");
    // 1. Feasible per-bucket run with an unmet `grids` minimum stops early once
    //    every positive bucket reaches its cap and reports the diversity shortfall.
    let grids_plan: PlanInput = serde_json::from_value(json!({
        "cap": "2000000", "ranges": [], "exacts": [
            {"payout": "0", "probability": {"numerator": "1", "denominator": "2"}},
            {"payout": "2000000", "probability": {"numerator": "1", "denominator": "2"},
             "minima": {"grids": 2}}
        ]
    }))
    .unwrap();
    // In `draft("2.0")`, payout 2x only has one stop combination on reel 1, so
    // `enumeration_limit: 0` admits the plan and every 2x seed shares 1 grid.
    let grids_run = Generation::prepare(
        &snapshot,
        &grids_plan,
        Settings {
            seed_prefix: [17; 24],
            seed_budget: 2_000,
            evidence_seeds: 0,
            enumeration_limit: 0,
            max_retained: 12,
            retention_policy: RetentionPolicy::PerBucket,
        },
    )
    .unwrap();
    let mut grids_discovery = grids_run.start();
    grids_run.scan(&mut grids_discovery, 0..2_000).unwrap();
    assert!(grids_discovery.is_saturated());
    assert!(grids_discovery.searched() < 2_000);
    let grids_pool = grids_run.build_pool(&grids_discovery).unwrap();
    assert!(grids_pool.is_saturated());
    assert!(!grids_pool.is_complete());
    assert_eq!(grids_pool.shortfalls().len(), 1);
    assert!(grids_pool.shortfalls()[0].actual.grids < 2);
    let origin = Origin {
        run_id: "early-shortfall".into(),
        revision_id: None,
        input_digest: "a".repeat(64),
        result_digest: "b".repeat(64),
    };
    assert!(
        encode_run_package(
            Kind::Development,
            origin.clone(),
            &grids_run,
            &snapshot,
            &grids_discovery,
            usize::MAX,
        )
        .unwrap_err()
        .to_string()
        .contains("mandatory outcome diversity shortfall")
    );

    // 2. Frozen allocation with an unmet `distinct_seeds` shortfall on an empty
    //    range remainder stops early once all positive buckets reach their caps,
    //    discloses the shortfall, and verifies cleanly as a v8 Development archive.
    let mut allocation_json = serde_json::to_value(grids_run.allocation()).unwrap();
    allocation_json["exacts"][1]["minima"] = json!({});
    allocation_json["ranges"] = json!([{
        "target": {
            "lower": "1000000",
            "upper": "2000000",
            "probability": {"numerator": "0", "denominator": "1"},
            "mean": null,
            "minima": {"distinctSeeds": 2},
            "rangeMinima": {}
        },
        "allocatedKeys": []
    }]);
    let allocation: FrozenAllocation = serde_json::from_value(allocation_json).unwrap();
    let run = Generation::from_allocation(&snapshot, allocation, grids_run.settings()).unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..2_000).unwrap();
    assert!(discovery.is_saturated());
    assert!(discovery.searched() < 2_000);
    let pool = run.build_pool(&discovery).unwrap();
    assert!(pool.is_saturated());
    assert!(!pool.is_complete());
    assert_eq!(pool.shortfalls().len(), 1);
    assert_eq!(pool.shortfalls()[0].scope, CoverageScope::Remainder);

    assert!(
        encode_run_package(
            Kind::Verified,
            origin.clone(),
            &run,
            &snapshot,
            &discovery,
            usize::MAX,
        )
        .unwrap_err()
        .to_string()
        .contains("mandatory distinct seed shortfall")
    );
    let archive = encode_run_package(
        Kind::Development,
        origin,
        &run,
        &snapshot,
        &discovery,
        usize::MAX,
    )
    .unwrap();
    let first_ordinal = discovery.outcomes().next().unwrap().ordinal;
    let verified = read_run_package(archive.as_slice(), Some(first_ordinal)).unwrap();
    assert_eq!(verified.version, 8);
    assert_eq!(verified.kind, Kind::Development);
    assert_eq!(verified.total_mass, share(1, 1));
    assert_eq!(verified.seed_shortfalls.len(), 1);
    assert_eq!(verified.seed_shortfalls[0].scope, CoverageScope::Remainder);
    assert_eq!(verified.seed_shortfalls[0].required, Amount(2));
    assert_eq!(verified.seed_shortfalls[0].actual, Amount(0));
    assert!(verified.round.is_some());
}

fn prepare_v8_archive(
    draft: &Value,
    seed_prefix: [u8; 24],
    budget: u32,
) -> (
    emotiona_contract::resolution::ResolvedSnapshot,
    Vec<u8>,
    u32,
) {
    use emotiona_contract::{
        feasibility::{DiversityMinima, ExactTarget},
        round::play_resolved_round,
    };
    use std::collections::BTreeSet;

    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let settings = Settings {
        seed_prefix,
        seed_budget: budget,
        evidence_seeds: budget.min(32),
        enumeration_limit: 0,
        max_retained: budget,
        retention_policy: RetentionPolicy::GlobalLimit,
    };
    let cap = Amount(500_000_000);
    let mut payouts = BTreeSet::new();
    for i in 0..budget.min(32) {
        let mut seed = [0u8; 32];
        seed[..24].copy_from_slice(&seed_prefix);
        seed[24..].copy_from_slice(&u64::from(i).to_be_bytes());
        if let Ok(round) = play_resolved_round(&snapshot, seed, snapshot.default_rules(Some(cap)))
            && let Some(p) = round.allocation_payout()
        {
            payouts.insert(p);
        }
    }
    let count = payouts.len() as u64;
    let plan = PlanInput {
        cap,
        hit_rate: None,
        rtp: None,
        exacts: payouts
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
    run.scan(&mut discovery, 0..budget).unwrap();
    let first_ordinal = discovery.outcomes().next().unwrap().ordinal;
    let archive = encode_run_package(
        Kind::Verified,
        Origin {
            run_id: "v8-run".into(),
            revision_id: Some("v8-rev".into()),
            input_digest: "a".repeat(64),
            result_digest: "b".repeat(64),
        },
        &run,
        &snapshot,
        &discovery,
        usize::MAX,
    )
    .unwrap();
    (snapshot, archive, first_ordinal)
}

fn assert_tampered_archive_fails(archive: &[u8]) {
    // 1. Tampered weight in pool.ndjson
    let tampered_weight = repack(unpack(archive), |_manifest, bodies| {
        let mut pool_rows = records(&bodies[2]);
        let old_num: u128 = pool_rows[0]["weight"]["numerator"]
            .as_str()
            .unwrap()
            .parse()
            .unwrap();
        pool_rows[0]["weight"]["numerator"] = json!((old_num + 1).to_string());
        bodies[2] = encode_records(pool_rows);
    });
    assert!(read_run_package(tampered_weight.as_slice(), None).is_err());

    // 2. Missing round in events.ndjson
    let missing_round = repack(unpack(archive), |_manifest, bodies| {
        let mut event_rows = records(&bodies[3]);
        assert!(event_rows.len() > 1);
        event_rows.pop();
        bodies[3] = encode_records(event_rows);
    });
    assert!(read_run_package(missing_round.as_slice(), None).is_err());

    // 3. Mismatched award in events.ndjson
    let mismatched_award = repack(unpack(archive), |_manifest, bodies| {
        let mut event_rows = records(&bodies[3]);
        let old_total: u64 = event_rows[0]["total"].as_str().unwrap().parse().unwrap();
        event_rows[0]["total"] = json!((old_total + 1_000_000).to_string());
        bodies[3] = encode_records(event_rows);
    });
    assert!(read_run_package(mismatched_award.as_slice(), None).is_err());
}

#[test]
fn verifies_and_guards_v8_cascading_free_spins_with_overridden_strips_and_paytable() {
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "v8-cascading-fs-export",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "modes": [
            {
                "id": "base",
                "symbols": ["A", "B", "S"],
                "strips": [
                    ["A", "B", "S", "A"],
                    ["A", "S", "B", "A"],
                    ["S", "A", "B", "A"],
                    ["A", "B", "A", "S"],
                    ["B", "A", "S", "A"]
                ],
                "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
                "awards": [
                    { "symbolId": "A", "count": 3, "amount": ["1"], "quantize": "exact" },
                    { "symbolId": "B", "count": 3, "amount": ["2"], "quantize": "exact" }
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
                        "symbols": ["A", "B"],
                        "awards": []
                    }]
                },
                "gridEffects": {
                    "repeat": "cascade",
                    "limit": 2,
                    "refill": [["A", 50], ["B", 50]],
                    "actions": []
                }
            },
            {
                "id": "free-spins",
                "parent": "base",
                "strips": [
                    ["A", "A", "B", "S"],
                    ["A", "A", "S", "B"],
                    ["A", "S", "A", "B"],
                    ["A", "A", "B", "A"],
                    ["A", "B", "A", "A"]
                ],
                "awards": [
                    { "symbolId": "A", "count": 3, "amount": ["3"], "quantize": "exact" },
                    { "symbolId": "B", "count": 3, "amount": ["4"], "quantize": "exact" }
                ]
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
                "initialSpins": 2,
                "retriggerThreshold": 3,
                "retriggerSpins": 1,
                "multiplier": {
                    "initial": 2,
                    "increment": 1,
                    "stepOn": "cascade",
                    "resetPerSpin": false,
                    "multiplyCoins": false
                }
            }
        }]
    });

    let (snapshot, archive, first_ordinal) = prepare_v8_archive(&draft, [3; 24], 24);
    assert_eq!(
        required_event_capabilities(&snapshot).unwrap(),
        vec![
            EventCapability::FeatureTransitions,
            EventCapability::ScopedVariables,
            EventCapability::GridTransformations,
        ]
    );
    let verified = read_run_package(archive.as_slice(), Some(first_ordinal)).unwrap();
    assert_eq!(verified.version, FEATURE_VERSION);
    assert_eq!(
        verified.required_event_capabilities,
        vec![
            EventCapability::FeatureTransitions,
            EventCapability::ScopedVariables,
            EventCapability::GridTransformations,
        ]
    );
    assert_eq!(verified.total_mass, share(1, 1));
    assert!(verified.round.is_some());

    assert_tampered_archive_fails(&archive);

    // Stripping a required capability from manifest must fail verification.
    let missing_cap = repack(unpack(&archive), |manifest, _| {
        manifest["requiredEventCapabilities"] = json!(["feature-transitions", "scoped-variables"]);
    });
    rejects(
        missing_cap,
        "archive version or required event capabilities disagree",
    );
}

#[test]
fn verifies_and_guards_v8_hold_and_spin_package() {
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "v8-hold-spin-export",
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
    });

    let (snapshot, archive, first_ordinal) = prepare_v8_archive(&draft, [4; 24], 24);
    assert_eq!(
        required_event_capabilities(&snapshot).unwrap(),
        vec![
            EventCapability::FeatureTransitions,
            EventCapability::ScopedVariables,
            EventCapability::GridTransformations,
            EventCapability::LockedCoins,
        ]
    );
    let verified = read_run_package(archive.as_slice(), Some(first_ordinal)).unwrap();
    assert_eq!(verified.version, FEATURE_VERSION);
    assert_eq!(
        verified.required_event_capabilities,
        vec![
            EventCapability::FeatureTransitions,
            EventCapability::ScopedVariables,
            EventCapability::GridTransformations,
            EventCapability::LockedCoins,
        ]
    );
    assert_eq!(verified.total_mass, share(1, 1));
    assert!(verified.round.is_some());

    assert_tampered_archive_fails(&archive);

    let missing_locked_cap = repack(unpack(&archive), |manifest, _| {
        manifest["requiredEventCapabilities"] = json!([
            "feature-transitions",
            "scoped-variables",
            "grid-transformations"
        ]);
    });
    rejects(
        missing_locked_cap,
        "archive version or required event capabilities disagree",
    );
}

#[test]
fn v8_allows_definition_and_records_above_256_kib_while_legacy_enforces_256_kib() {
    // Build a valid v8 draft whose canonical definition.json exceeds 256 KiB (well under 1 MiB).
    let long_strip: Vec<String> = (0..3500)
        .map(|i| {
            if i % 2 == 0 {
                "SYM_ALPHA_001".to_owned()
            } else {
                "SYM_BETA_002".to_owned()
            }
        })
        .collect();
    let base_strips: Vec<Vec<String>> = (0..5).map(|_| long_strip.clone()).collect();
    let v8_large = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "v8-large-def",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "modes": [{
            "id": "base",
            "symbols": ["SYM_ALPHA_001", "SYM_BETA_002"],
            "strips": base_strips,
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": [
                { "symbolId": "SYM_ALPHA_001", "count": 3, "amount": ["1"], "quantize": "exact" },
                { "symbolId": "SYM_BETA_002", "count": 3, "amount": ["2"], "quantize": "exact" }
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
                    "symbols": ["SYM_ALPHA_001", "SYM_BETA_002"],
                    "awards": []
                }]
            }
        }]
    });
    let (snapshot, archive, first_ordinal) = prepare_v8_archive(&v8_large, [5; 24], 8);
    assert!(
        snapshot.canonical_math().len() > 256 * 1024,
        "expected v8 canonical math > 256 KiB, got {} bytes",
        snapshot.canonical_math().len()
    );
    let verified = read_run_package(archive.as_slice(), Some(first_ordinal)).unwrap();
    assert!(verified.required_event_capabilities.is_empty());
    assert!(verified.round.is_some());

    // Wire helper: next_record_with_limit allows > 256 KiB for v8 (2 MiB) while legacy MAX_RECORD stays 256 KiB.
    let big_payload = format!("{{\"pad\":\"{}\"}}\n", "x".repeat(300 * 1024));
    let mut buf = Vec::new();
    let legacy_err =
        crate::wire::next_record::<Value>(&mut big_payload.as_bytes(), &mut buf).unwrap_err();
    assert!(
        legacy_err
            .to_string()
            .contains("NDJSON record exceeds bounds")
    );
    let v8_ok = crate::wire::next_record_with_limit::<Value>(
        &mut big_payload.as_bytes(),
        &mut buf,
        crate::wire::MAX_RECORD_V8,
    )
    .unwrap();
    assert!(v8_ok.is_some());
}

#[test]
fn alternate_wager_modes_export_verify_reopen_and_reject_tampering() {
    use emotiona_contract::{
        composed::BASE_WAGER,
        feasibility::{DiversityMinima, ExactTarget},
        round::play_resolved_round,
    };

    let line_win_rules = json!({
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

    // 1. 1.25x Ante Bet (wager = 1_250_000)
    // Reel 0: [A, B, C, D], Reels 1..4: [A]. Line "mid" pays:
    //   A -> 0x, B -> 0.5x, C -> 1.25x, D -> 2.5x.
    // Plan: 1/4 each -> exact RTP = (0 + 0.5 + 1.25 + 2.5) / (4 * 1.25) = 4.25 / 5 = 17/20 = 85%.
    let ante_snapshot = resolve_lines(
        &json!({
            "version": 1,
            "evaluatorVersion": 8,
            "streamVersion": 1,
            "id": "export-ante-125x",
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
                    "winRules": line_win_rules
                },
                {
                    "id": "ante-bet",
                    "parent": "base",
                    "strips": [["A", "B", "C", "D"], ["A"], ["A"], ["A"], ["A"]]
                }
            ]
        })
        .to_string(),
    )
    .unwrap();
    assert_eq!(
        required_event_capabilities(&ante_snapshot).unwrap(),
        vec![EventCapability::AlternateWager]
    );

    let ante_plan = PlanInput {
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
    let ante_settings = Settings {
        seed_prefix: [0x41; 24],
        seed_budget: 64,
        evidence_seeds: 32,
        enumeration_limit: 100,
        max_retained: 64,
        retention_policy: RetentionPolicy::GlobalLimit,
    };
    let ante_run = Generation::prepare(&ante_snapshot, &ante_plan, ante_settings).unwrap();
    let mut ante_disc = ante_run.start();
    ante_run.scan(&mut ante_disc, 0..64).unwrap();
    let ante_origin = Origin {
        run_id: "ante-125x-run".into(),
        revision_id: Some("rev-1".into()),
        input_digest: "a".repeat(64),
        result_digest: "b".repeat(64),
    };
    let both_supplements = Supplements {
        math_report: true,
        replay_evidence: true,
        visual_kit: false,
    };
    let ante_bytes = encode_run_package_with_supplements(
        Kind::Verified,
        ante_origin.clone(),
        &ante_run,
        &ante_snapshot,
        &ante_disc,
        both_supplements,
        usize::MAX,
    )
    .unwrap();
    let ante_first = ante_disc.outcomes().next().unwrap().ordinal;
    let ante_pkg = read_run_package(ante_bytes.as_slice(), Some(ante_first)).unwrap();
    assert_eq!(ante_pkg.version, FEATURE_VERSION);
    assert_eq!(ante_pkg.wager, Amount(1_250_000));
    assert_eq!(ante_pkg.rtp, share(17, 20));
    assert_eq!(ante_pkg.hit_rate, share(3, 4));
    assert_eq!(
        ante_pkg.required_event_capabilities,
        vec![EventCapability::AlternateWager]
    );
    assert!(ante_pkg.round.is_some());

    // A visual kit keeps the wager, its capability and every odds figure.
    let kit = sample_bundle(&["A", "D"]);
    let kit_bytes = encode_run_package_with_visual_kit(
        Kind::Verified,
        ante_origin.clone(),
        &ante_run,
        &ante_snapshot,
        &ante_disc,
        Supplements {
            visual_kit: true,
            ..both_supplements
        },
        Some(&kit),
        usize::MAX,
    )
    .unwrap();
    let kit_pkg = read_run_package(kit_bytes.as_slice(), Some(ante_first)).unwrap();
    assert_eq!(kit_pkg.version, VISUAL_KIT_VERSION);
    assert_eq!(kit_pkg.visual_kit, Some(kit));
    assert_eq!(kit_pkg.wager, ante_pkg.wager);
    assert_eq!(kit_pkg.rtp, ante_pkg.rtp);
    assert_eq!(kit_pkg.hit_rate, ante_pkg.hit_rate);
    assert_eq!(
        kit_pkg.required_event_capabilities,
        ante_pkg.required_event_capabilities
    );

    let ante_core_bytes = encode_run_package(
        Kind::Verified,
        ante_origin.clone(),
        &ante_run,
        &ante_snapshot,
        &ante_disc,
        usize::MAX,
    )
    .unwrap();
    let ante_parts = unpack(&ante_core_bytes);
    let ante_manifest: Value = serde_json::from_slice(&ante_parts[0]).unwrap();
    assert_eq!(ante_manifest["wager"], json!("1250000"));
    assert_eq!(
        ante_manifest["requiredEventCapabilities"],
        json!(["alternate-wager"])
    );
    assert_eq!(
        ante_manifest["odds"]["rtp"],
        json!({ "numerator": "17", "denominator": "20" })
    );

    // 1x archive omits manifest.wager and rejects spurious manifest.wager!
    let base_bytes = make(Kind::Verified, 1).unwrap();
    let base_pkg = read_run_package(base_bytes.as_slice(), None).unwrap();
    assert_eq!(base_pkg.wager, BASE_WAGER);
    let base_parts = unpack(&base_bytes);
    let base_manifest: Value = serde_json::from_slice(&base_parts[0]).unwrap();
    assert!(base_manifest.get("wager").is_none());
    rejects(
        repack(base_parts, |manifest, _| {
            manifest["wager"] = json!("1000000");
        }),
        "disagree on wager",
    );

    // Tamper rejections on Ante Bet archive:
    // a) Tampered manifest.wager value
    rejects(
        repack(ante_parts.clone(), |manifest, _| {
            manifest["wager"] = json!("1000000");
        }),
        "disagree on wager",
    );
    // b) Missing manifest.wager on alternate-wager archive
    rejects(
        repack(ante_parts.clone(), |manifest, _| {
            manifest.as_object_mut().unwrap().remove("wager");
        }),
        "disagree on wager",
    );
    // c) Missing alternate-wager capability in manifest
    rejects(
        repack(ante_parts.clone(), |manifest, _| {
            manifest
                .as_object_mut()
                .unwrap()
                .remove("requiredEventCapabilities");
        }),
        "event capabilities",
    );
    // d) Tampered pool weight
    rejects(
        repack(ante_parts.clone(), |_, bodies| {
            let mut rows = records(&bodies[2]);
            rows[0]["weight"] = json!(share(1, 999));
            bodies[2] = encode_records(rows);
        }),
        "pool row differs",
    );
    // e) Tampered events.jsonl award
    rejects(
        repack(ante_parts.clone(), |_, bodies| {
            let mut events = records(&bodies[3]);
            events[0]["total"] = json!("9999999");
            bodies[3] = encode_records(events);
        }),
        "deterministic replay",
    );
    // f) Direct capabilities::check_events rejects RoundStarted { wager_mode: Some(_) } without AlternateWager
    let sample_round = play_resolved_round(
        &ante_snapshot,
        ante_disc.outcomes().next().unwrap().seed,
        ante_snapshot.default_rules(Some(Amount(10_000_000))),
    )
    .unwrap();
    let cap_err = capabilities::check_events(&[], sample_round.events()).unwrap_err();
    assert!(
        cap_err.to_string().contains("undeclared capability"),
        "expected undeclared capability error, got: {cap_err}"
    );

    // 2. 80x Buy Bonus Hold & Spin zero-spin ResetEarlyExit (entryThreshold == active_cells == 4)
    //    with both Verified and Development archive round-trips (plus PerBucket v8 & supplements).
    let buy_hs_snapshot = resolve_lines(
        &json!({
            "version": 1,
            "evaluatorVersion": 8,
            "streamVersion": 1,
            "id": "export-buy-hs-early-exit",
            "modeId": "base",
            "dimensions": { "reels": 2, "rows": 2 },
            "wagerMode": {
                "kind": "buy-bonus",
                "id": "buy-hs",
                "cost": "80000000",
                "featureModeId": "hold-spin"
            },
            "modes": [
                {
                    "id": "base",
                    "symbols": ["A", "COIN"],
                    "independentWeights": [["A", 50], ["COIN", 50]],
                    "lines": [{ "id": "top", "rows": [0, 0] }],
                    "awards": [{ "symbolId": "A", "count": 2, "amount": ["1"], "quantize": "exact" }],
                    "winRules": {
                        "between": "sum",
                        "stack": "highest",
                        "wilds": [],
                        "multipliers": [],
                        "rules": [{
                            "id": "paylines",
                            "kind": "line",
                            "direction": "left-to-right",
                            "minimum": 2,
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
                    "id": "hold-spin",
                    "parent": "base",
                    "independentWeights": [["A", 50], ["COIN", 50]],
                    "gridEffects": {
                        "repeat": "none",
                        "limit": 0,
                        "actions": [{
                            "id": "lock-coin",
                            "kind": "lock",
                            "select": { "kind": "symbol", "id": "COIN" },
                            "values": [["10000000", 1], ["20000000", 1]],
                            "scope": "feature"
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
                    "entryThreshold": 4,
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
        })
        .to_string(),
    )
    .unwrap();
    assert_eq!(
        required_event_capabilities(&buy_hs_snapshot).unwrap(),
        vec![
            EventCapability::FeatureTransitions,
            EventCapability::ScopedVariables,
            EventCapability::GridTransformations,
            EventCapability::LockedCoins,
            EventCapability::AlternateWager,
        ]
    );

    // Hand-calculated exact RTP at wager = 80x:
    //   1/4 * (70/80) + 1/2 * (80/80) + 1/4 * (90/80) = 1/1 = 100%.
    // Development plan sets distinct_seeds = 999 on 70x so Verified rejects and Development records shortfall.
    let buy_verified_plan = PlanInput {
        cap: Amount(100_000_000),
        hit_rate: Some(share(1, 1)),
        rtp: Some(share(1, 1)),
        exacts: vec![
            ExactTarget {
                payout: Amount(70_000_000),
                probability: share(1, 4),
                minima: DiversityMinima::default(),
            },
            ExactTarget {
                payout: Amount(80_000_000),
                probability: share(1, 2),
                minima: DiversityMinima::default(),
            },
            ExactTarget {
                payout: Amount(90_000_000),
                probability: share(1, 4),
                minima: DiversityMinima::default(),
            },
        ],
        ranges: vec![],
    };
    let buy_settings = Settings {
        seed_prefix: [0x42; 24],
        seed_budget: 128,
        evidence_seeds: 64,
        enumeration_limit: 100,
        max_retained: 30,
        retention_policy: RetentionPolicy::PerBucket,
    };
    let buy_run = Generation::prepare(&buy_hs_snapshot, &buy_verified_plan, buy_settings).unwrap();
    let mut buy_disc = buy_run.start();
    buy_run.scan(&mut buy_disc, 0..128).unwrap();
    let buy_bytes = encode_run_package_with_supplements(
        Kind::Verified,
        Origin {
            run_id: "buy-hs-verified".into(),
            revision_id: None,
            input_digest: "c".repeat(64),
            result_digest: "d".repeat(64),
        },
        &buy_run,
        &buy_hs_snapshot,
        &buy_disc,
        both_supplements,
        usize::MAX,
    )
    .unwrap();
    let buy_pkg = read_run_package(buy_bytes.as_slice(), None).unwrap();
    assert_eq!(buy_pkg.version, PER_BUCKET_VERSION);
    assert_eq!(buy_pkg.kind, Kind::Verified);
    assert_eq!(buy_pkg.wager, Amount(80_000_000));
    assert_eq!(buy_pkg.rtp, share(1, 1));
    assert_eq!(
        buy_pkg.required_event_capabilities,
        vec![
            EventCapability::FeatureTransitions,
            EventCapability::ScopedVariables,
            EventCapability::GridTransformations,
            EventCapability::LockedCoins,
            EventCapability::AlternateWager,
        ]
    );

    // Development archive with distinct-seed shortfall
    let mut buy_dev_plan = buy_verified_plan;
    buy_dev_plan.exacts[0].minima.distinct_seeds = 999;
    let dev_settings = Settings {
        retention_policy: RetentionPolicy::GlobalLimit,
        max_retained: 128,
        ..buy_settings
    };
    let dev_run = Generation::prepare(&buy_hs_snapshot, &buy_dev_plan, dev_settings).unwrap();
    let mut dev_disc = dev_run.start();
    dev_run.scan(&mut dev_disc, 0..128).unwrap();
    let dev_bytes = encode_run_package_with_supplements(
        Kind::Development,
        Origin {
            run_id: "buy-hs-dev".into(),
            revision_id: None,
            input_digest: "e".repeat(64),
            result_digest: "f".repeat(64),
        },
        &dev_run,
        &buy_hs_snapshot,
        &dev_disc,
        both_supplements,
        usize::MAX,
    )
    .unwrap();
    let dev_pkg = read_run_package(dev_bytes.as_slice(), None).unwrap();
    assert_eq!(dev_pkg.kind, Kind::Development);
    assert_eq!(dev_pkg.wager, Amount(80_000_000));
    assert_eq!(dev_pkg.rtp, share(1, 1));
    assert_eq!(dev_pkg.seed_shortfalls.len(), 1);
}

/// Hold & Spin draft whose `GEM` symbol exists only in the feature mode.
fn feature_only_symbol_draft() -> Value {
    json!({
        "version":1,"evaluatorVersion":8,"streamVersion":1,"id":"kit","modeId":"base",
        "dimensions":{"reels":4,"rows":2},
        "modes":[
            {
                "id":"base","symbols":["A","COIN"],
                "independentWeights":[["A",50],["COIN",50]],
                "lines":[{"id":"top","rows":[0,0,0,0]}],
                "awards":[{"symbolId":"A","count":3,"amount":["1"],"quantize":"exact"}],
                "winRules":{
                    "between":"sum","stack":"highest","wilds":[],"multipliers":[],
                    "rules":[{
                        "id":"paylines","kind":"line","direction":"left-to-right","minimum":3,
                        "priority":10,"exclusive":false,"overlap":true,
                        "within":"highest-per-path","symbols":["A"],"awards":[]
                    }]
                }
            },
            {
                "id":"hold-spin","parent":"base","symbols":["A","COIN","GEM"],
                "independentWeights":[["A",30],["COIN",60],["GEM",10]],
                "gridEffects":{
                    "repeat":"none","limit":0,
                    "actions":[{
                        "id":"lock-coins","kind":"lock","scope":"feature",
                        "select":{"kind":"symbol","id":"COIN"},
                        "values":[["2000000",1],["5000000",1]]
                    }]
                }
            }
        ],
        "features":[{
            "modeId":"hold-spin","priority":10,
            "trigger":{"symbolId":"COIN","from":["base"],"entryThreshold":3,"timing":"initial"},
            "behavior":{
                "kind":"reset","initialSpins":3,"carryTriggerHolds":true,"fullGridBonus":"10000000",
                "multiplier":{"initial":1,"increment":0,"stepOn":"spin","resetPerSpin":false,"multiplyCoins":false}
            }
        }]
    })
}

/// Encode a per-bucket composed run, optionally with a visual kit.
fn composed_package(
    supplements: Supplements,
    kit: Option<&VisualKitBundle>,
    max_bytes: usize,
) -> io::Result<Vec<u8>> {
    use emotiona_contract::round::play_resolved_round;

    let snapshot = resolve_lines(&feature_only_symbol_draft().to_string()).unwrap();
    let cap = Amount(100_000_000);
    let payout = (0..16u64)
        .find_map(|ordinal| {
            let mut seed = [0; 32];
            seed[24..].copy_from_slice(&ordinal.to_be_bytes());
            play_resolved_round(&snapshot, seed, snapshot.default_rules(Some(cap)))
                .ok()?
                .allocation_payout()
        })
        .unwrap();
    let plan = serde_json::from_value(json!({
        "cap":cap,"ranges":[],
        "exacts":[{"payout":payout,"probability":{"numerator":"1","denominator":"1"}}]
    }))
    .unwrap();
    let run = Generation::prepare(
        &snapshot,
        &plan,
        Settings {
            seed_prefix: [0; 24],
            seed_budget: 16,
            evidence_seeds: 16,
            enumeration_limit: 1,
            max_retained: 1,
            retention_policy: RetentionPolicy::PerBucket,
        },
    )
    .unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..16).unwrap();
    encode_run_package_with_visual_kit(
        Kind::Verified,
        Origin {
            run_id: "kit-run".into(),
            revision_id: None,
            input_digest: "a".repeat(64),
            result_digest: "b".repeat(64),
        },
        &run,
        &snapshot,
        &discovery,
        supplements,
        kit,
        max_bytes,
    )
}

const KIT_ONLY: Supplements = Supplements {
    math_report: false,
    replay_evidence: false,
    visual_kit: true,
};

/// Archive paths and bodies, in order.
type Entries = Vec<(String, Vec<u8>)>;

/// The parsed manifest, then every entry after `manifest.json`.
fn unpack_all(bytes: &[u8]) -> (Value, Entries) {
    let mut archive = tar::Archive::new(bytes);
    let mut entries: Vec<_> = archive
        .entries()
        .unwrap()
        .map(|entry| {
            let mut entry = entry.unwrap();
            let path = entry.path().unwrap().to_string_lossy().into_owned();
            let mut bytes = Vec::new();
            entry.read_to_end(&mut bytes).unwrap();
            (path, bytes)
        })
        .collect();
    let manifest = serde_json::from_slice(&entries.remove(0).1).unwrap();
    (manifest, entries)
}

/// Pack entries with freshly computed evidence, so only a semantic check can fail.
fn pack_all(
    manifest: &Value,
    entries: &[(String, Vec<u8>)],
    change: impl FnOnce(&mut Value),
) -> Vec<u8> {
    let mut manifest = manifest.clone();
    manifest["files"] = entries
        .iter()
        .map(|(path, bytes)| {
            json!({"path":path,"sha256":sha256(bytes),"bytes":bytes.len().to_string()})
        })
        .collect();
    change(&mut manifest);
    let head = encode(&manifest).unwrap();
    let mut output = Vec::new();
    let all: Vec<_> = std::iter::once((MANIFEST.path, u64::MAX, head.as_slice()))
        .chain(
            entries
                .iter()
                .map(|(path, bytes)| (path.as_str(), u64::MAX, bytes.as_slice())),
        )
        .collect();
    archive::write(&mut output, &all).unwrap();
    output
}

#[test]
fn visual_kit_archives_round_trip_in_version_nine_with_every_supplement() {
    let kit = sample_bundle(&["A", "COIN", "GEM"]);
    for math_report in [false, true] {
        for replay_evidence in [false, true] {
            let supplements = Supplements {
                math_report,
                replay_evidence,
                visual_kit: true,
            };
            let bytes = composed_package(supplements, Some(&kit), usize::MAX).unwrap();
            let package = read_run_package(bytes.as_slice(), Some(0)).unwrap();
            assert_eq!(package.version, VISUAL_KIT_VERSION);
            assert_eq!(package.supplements, supplements);
            assert_eq!(package.visual_kit.as_ref(), Some(&kit));
            assert!(package.round.is_some());

            let (_, entries) = unpack_all(&bytes);
            let mut expected: Vec<String> = FILES.iter().map(|file| file.path.into()).collect();
            expected.extend(math_report.then(|| MATH_REPORT.path.into()));
            expected.extend(replay_evidence.then(|| REPLAY_EVIDENCE.path.into()));
            expected.push(VISUAL_KIT_MANIFEST.path.into());
            expected.extend(kit.assets.values().map(ValidatedAsset::archive_path));
            assert_eq!(
                entries
                    .iter()
                    .map(|(path, _)| path.clone())
                    .collect::<Vec<_>>(),
                expected
            );

            // The kit adds only the version, its two kinds of file and nothing else.
            let plain = Supplements {
                visual_kit: false,
                ..supplements
            };
            let plain_bytes = composed_package(plain, None, usize::MAX).unwrap();
            let plain_package = read_run_package(plain_bytes.as_slice(), None).unwrap();
            assert_eq!(plain_package.version, PER_BUCKET_VERSION);
            assert!(plain_package.visual_kit.is_none());
            assert_eq!(plain_package.math_hash, package.math_hash);
            assert_eq!(plain_package.distribution_hash, package.distribution_hash);
            let (_, plain_entries) = unpack_all(&plain_bytes);
            assert_eq!(plain_entries, entries[..plain_entries.len()]);
        }
    }
}

#[test]
fn visual_kit_encoder_rejects_mismatched_options_symbols_and_sizes() {
    let kit = sample_bundle(&["A"]);
    for (supplements, bundle) in [(KIT_ONLY, None), (Supplements::default(), Some(&kit))] {
        let error = composed_package(supplements, bundle, usize::MAX).unwrap_err();
        assert!(
            error.to_string().contains("supplement disagrees"),
            "{error}"
        );
    }
    let unknown = sample_bundle(&["A", "Z"]);
    let error = composed_package(KIT_ONLY, Some(&unknown), usize::MAX).unwrap_err();
    assert!(error.to_string().contains("symbol Z is absent"), "{error}");

    let mut broken = kit.clone();
    broken.assets.clear();
    assert!(composed_package(KIT_ONLY, Some(&broken), usize::MAX).is_err());

    let length = composed_package(KIT_ONLY, Some(&kit), usize::MAX)
        .unwrap()
        .len();
    assert!(composed_package(KIT_ONLY, Some(&kit), length).is_ok());
    assert!(composed_package(KIT_ONLY, Some(&kit), length - 1).is_err());
}

#[test]
fn theme_only_visual_kits_need_no_assets() {
    let kit = VisualKitBundle::new(
        VisualKitManifest {
            version: 1,
            theme_kit: Default::default(),
            symbols: vec![],
            logo: None,
        },
        BTreeMap::new(),
    )
    .unwrap();
    let bytes = composed_package(KIT_ONLY, Some(&kit), usize::MAX).unwrap();
    let package = read_run_package(bytes.as_slice(), None).unwrap();
    assert_eq!(package.visual_kit, Some(kit));
}

#[test]
fn visual_kit_files_belong_to_version_nine_only() {
    let kit = sample_bundle(&["A"]);
    let bytes = composed_package(KIT_ONLY, Some(&kit), usize::MAX).unwrap();
    let (manifest, entries) = unpack_all(&bytes);
    for version in 2..=8 {
        rejects(
            pack_all(&manifest, &entries, |manifest| {
                manifest["version"] = json!(version);
            }),
            "archive version disagrees with optional files",
        );
        // Assets alone are never a legal optional file.
        let mut assets_only = entries.clone();
        assets_only.retain(|(path, _)| path != VISUAL_KIT_MANIFEST.path);
        rejects(
            pack_all(&manifest, &assets_only, |manifest| {
                manifest["version"] = json!(version);
            }),
            "invalid optional file evidence",
        );
    }
    rejects(
        pack_all(&manifest, &entries[..FILES.len()], |_| {}),
        "archive version disagrees with optional files",
    );
    rejects(
        pack_all(&manifest, &entries, |manifest| {
            manifest["version"] = json!(10);
        }),
        "unsupported run",
    );
}

#[test]
fn rehashed_visual_kit_tampering_is_rejected() {
    let kit = sample_bundle(&["A", "COIN", "GEM"]);
    let supplements = Supplements {
        math_report: true,
        replay_evidence: true,
        visual_kit: true,
    };
    let bytes = composed_package(supplements, Some(&kit), usize::MAX).unwrap();
    let (manifest, entries) = unpack_all(&bytes);
    assert_eq!(pack_all(&manifest, &entries, |_| {}), bytes);
    let kit_at = FILES.len() + 2;
    let first_asset = kit_at + 1;
    let tamper = |expected: &str, change: &dyn Fn(&mut Entries)| {
        let mut entries = entries.clone();
        change(&mut entries);
        rejects(pack_all(&manifest, &entries, |_| {}), expected);
    };
    let edit_kit = |expected: &str, change: &dyn Fn(&mut Value)| {
        tamper(expected, &|entries| {
            let mut value: Value = serde_json::from_slice(&entries[kit_at].1).unwrap();
            change(&mut value);
            entries[kit_at].1 = encode(&value).unwrap();
        });
    };

    // Files: order, uniqueness, presence and naming.
    tamper("must be unique and sorted", &|entries| {
        entries.swap(first_asset, first_asset + 1);
    });
    tamper("must be unique and sorted", &|entries| {
        let copy = entries[first_asset].clone();
        entries.insert(first_asset, copy);
    });
    tamper("list different assets", &|entries| {
        entries.remove(first_asset);
    });
    tamper("list different assets", &|entries| {
        let bytes = sample_valid_png(9, 9);
        entries.push((format!("assets/{}.png", sha256(&bytes)), bytes));
        entries[first_asset..].sort();
    });
    tamper("path disagrees with its digest", &|entries| {
        entries[first_asset].1.push(0);
    });
    for path in [
        "assets/../manifest.json",
        "assets/a.gif",
        "asset/a.png",
        "unknown.json",
    ] {
        rejects(
            pack_all(&manifest, &entries, |manifest| {
                manifest["files"][first_asset]["path"] = json!(path);
            }),
            "path disagrees with its digest",
        );
    }
    tamper("path disagrees with its digest", &|entries| {
        entries.swap(kit_at - 1, kit_at);
    });
    tamper("path disagrees with its digest", &|entries| {
        let copy = entries[kit_at].clone();
        entries.insert(kit_at, copy);
    });
    tamper("too many visual-kit assets", &|entries| {
        for size in 1..=33 {
            let bytes = sample_valid_png(size, 1);
            entries.push((format!("assets/{}.png", sha256(&bytes)), bytes));
        }
    });

    // Manifest: every semantic rule, with fresh hashes.
    edit_kit("absent from every mode", &|kit| {
        kit["symbols"][2]["id"] = json!("ZZZ");
    });
    edit_kit("must be sorted by id", &|kit| {
        kit["symbols"].as_array_mut().unwrap().swap(0, 1);
    });
    edit_kit("duplicate symbol ID", &|kit| {
        kit["symbols"][1]["id"] = json!("A");
    });
    edit_kit("invalid lowercase #rrggbb", &|kit| {
        kit["themeKit"]["palette"]["cellBg"] = json!("red;background:url(x)");
    });
    edit_kit("unsupported visual-kit manifest version", &|kit| {
        kit["version"] = json!(2);
    });
    edit_kit("disagrees with manifest", &|kit| {
        kit["symbols"][0]["artwork"]["width"] = json!(77);
    });
    edit_kit("unknown field", &|kit| kit["extra"] = json!(true));
    edit_kit("list different assets", &|kit| {
        kit.as_object_mut().unwrap().remove("logo");
    });
    tamper("noncanonical", &|entries| {
        let value: Value = serde_json::from_slice(&entries[kit_at].1).unwrap();
        entries[kit_at].1 = serde_json::to_vec_pretty(&value).unwrap();
        entries[kit_at].1.push(b'\n');
    });

    // Assets: content that the validator would reject or rewrite.
    let replace_logo = |expected: &str, body: &[u8]| {
        let logo = kit.manifest.logo.as_ref().unwrap();
        let path = format!("assets/{}.svg", sha256(body));
        tamper(expected, &|entries| {
            entries.retain(|(entry, _)| *entry != logo.path);
            entries.push((path.clone(), body.to_vec()));
            entries[first_asset..].sort();
            let mut value: Value = serde_json::from_slice(&entries[kit_at].1).unwrap();
            value["logo"]["assetId"] = json!(sha256(body));
            value["logo"]["path"] = json!(path);
            entries[kit_at].1 = encode(&value).unwrap();
        });
    };
    let logo = &kit.assets[&kit.manifest.logo.as_ref().unwrap().asset_id];
    let mut padded = logo.bytes.clone();
    padded.extend_from_slice(b"\n\n");
    replace_logo("is not canonical", &padded);
    let script = String::from_utf8(logo.bytes.clone())
        .unwrap()
        .replace("</svg>", "<script>alert(1)</script></svg>");
    replace_logo("invalid SVG artwork", script.as_bytes());

    // Bytes that disagree with their declared evidence.
    rejects(
        pack_all(&manifest, &entries, |manifest| {
            let bytes = entries[first_asset].1.len() + 1;
            manifest["files"][first_asset]["bytes"] = json!(bytes.to_string());
        }),
        "wrong length for assets/",
    );
    let mut flipped = entries.clone();
    *flipped[first_asset].1.last_mut().unwrap() ^= 1;
    rejects(
        pack_all(&manifest, &flipped, |manifest| {
            manifest["files"][first_asset]["sha256"] = json!(sha256(&entries[first_asset].1));
        }),
        "digest",
    );
    rejects(
        pack_all(&manifest, &entries, |manifest| {
            for index in 0..entries.len() - first_asset {
                manifest["files"][first_asset + index]["bytes"] = json!((u64::MAX).to_string());
            }
        }),
        "total size limit",
    );
}

#[test]
fn version_nine_also_wraps_core_and_wager_free_archives() {
    // A version 1 evaluator would otherwise export as version 2.
    let kit = sample_bundle(&["A"]);
    let snapshot = draft("2.0");
    let plan: PlanInput = serde_json::from_value(json!({
        "cap":"2000000","ranges":[],
        "exacts":[{"payout":"1000000","probability":{"numerator":"1","denominator":"1"}}]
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
            retention_policy: Default::default(),
        },
    )
    .unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..12).unwrap();
    let bytes = encode_run_package_with_visual_kit(
        Kind::Development,
        Origin {
            run_id: "run".into(),
            revision_id: None,
            input_digest: "a".repeat(64),
            result_digest: "b".repeat(64),
        },
        &run,
        &snapshot,
        &discovery,
        KIT_ONLY,
        Some(&kit),
        usize::MAX,
    )
    .unwrap();
    let package = read_run_package(bytes.as_slice(), None).unwrap();
    assert_eq!(package.version, 9);
    assert_eq!(package.visual_kit, Some(kit));
}

#[test]
fn rejects_tampered_manifest_odds_alone_when_pool_and_events_are_intact() {
    let bytes = make(Kind::Verified, 1).unwrap();
    // Untampered repack passes, so each failure below has a single cause.
    read_run_package(repack(unpack(&bytes), |_, _| {}).as_slice(), None).unwrap();

    for (label, mutate) in [
        (
            "rtp",
            Box::new(|manifest: &mut Value| {
                manifest["odds"]["rtp"] = json!(share(99, 100));
            }) as Box<dyn FnOnce(&mut Value)>,
        ),
        (
            "hitRate",
            Box::new(|manifest: &mut Value| {
                manifest["odds"]["hitRate"] = json!(share(1, 2));
            }),
        ),
        (
            "totalMass",
            Box::new(|manifest: &mut Value| {
                manifest["odds"]["totalMass"] = json!(share(99, 100));
            }),
        ),
        (
            "roundCount",
            Box::new(|manifest: &mut Value| {
                let count = manifest["odds"]["roundCount"].as_u64().unwrap();
                manifest["odds"]["roundCount"] = json!(count + 1);
            }),
        ),
        (
            "eventCount",
            Box::new(|manifest: &mut Value| {
                let count = manifest["odds"]["eventCount"].as_u64().unwrap();
                manifest["odds"]["eventCount"] = json!(count + 1);
            }),
        ),
    ] {
        let forged = repack(unpack(&bytes), |manifest, _| mutate(manifest));
        let err = read_run_package(forged.as_slice(), None).unwrap_err();
        assert!(
            err.to_string().contains("delivered odds differ"),
            "{label}: unexpected error {err}"
        );
    }
}

#[test]
fn pay_once_until_no_win_unclassified_blocks_verified_and_checks_record_bounds() {
    use crate::par_sheet::{ParSheet, ParSheetOptions, render_csv, render_html, render_markdown};
    use crate::{find_oversized_retained_rounds, max_record_bytes};
    use emotiona_contract::compute::ComputePool;

    let make_doc = |refill: Value, initial_weights: Value| {
        json!({
            "version": 1,
            "evaluatorVersion": 8,
            "streamVersion": 1,
            "id": "pay-once-export-check",
            "modeId": "base",
            "dimensions": { "reels": 3, "rows": 1 },
            "modes": [{
                "id": "base",
                "symbols": ["A", "X"],
                "independentWeights": initial_weights,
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
                    "refill": refill,
                    "actions": []
                }
            }]
        })
    };

    // 1. Full-quota run blocked for Verified export by unclassified GridRepeatLimit attempts,
    //    allowed for Development, and rejected if relabeled Verified on reopen.
    let unclass_snap =
        resolve_lines(&make_doc(json!([["A", 1]]), json!([["A", 1], ["X", 1]])).to_string())
            .unwrap();
    let plan: PlanInput = serde_json::from_value(json!({
        "cap": "50000000",
        "exacts": [{ "payout": "0", "probability": { "numerator": "1", "denominator": "1" } }],
        "ranges": []
    }))
    .unwrap();
    let run = Generation::prepare(
        &unclass_snap,
        &plan,
        Settings {
            seed_prefix: [3; 24],
            seed_budget: 32,
            evidence_seeds: 8,
            enumeration_limit: 100,
            max_retained: 32,
            retention_policy: Default::default(),
        },
    )
    .unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..32).unwrap();
    assert!(discovery.unclassified_attempts() > 0);
    let pool = run.build_pool(&discovery).unwrap();
    assert!(pool.shortfalls().is_empty(), "all quotas must be met");
    assert!(pool.missing_probability().is_zero());

    // Readiness check blocks Verified, allows Development.
    let readiness_err = check_run_eligibility(Kind::Verified, &unclass_snap, &pool).unwrap_err();
    assert!(readiness_err.to_string().contains("unclassified"));
    check_run_eligibility(Kind::Development, &unclass_snap, &pool).unwrap();

    // Encoding blocks Verified, allows Development.
    let origin = Origin {
        run_id: "pay-once-run".into(),
        revision_id: None,
        input_digest: "a".repeat(64),
        result_digest: "b".repeat(64),
    };
    let encode_err = encode_run_package(
        Kind::Verified,
        origin.clone(),
        &run,
        &unclass_snap,
        &discovery,
        usize::MAX,
    )
    .unwrap_err();
    assert!(encode_err.to_string().contains("unclassified"));

    let dev_bytes = encode_run_package(
        Kind::Development,
        origin.clone(),
        &run,
        &unclass_snap,
        &discovery,
        usize::MAX,
    )
    .unwrap();
    let reopened = read_run_package(dev_bytes.as_slice(), None).unwrap();
    assert_eq!(reopened.kind, Kind::Development);

    // Reopening rejects relabeling the archive as Verified.
    let relabeled = repack(unpack(&dev_bytes), |manifest, _| {
        manifest["kind"] = json!("verified");
    });
    rejects(relabeled, "unclassified");

    // 2. Clean 0-unclassified payOnce+untilNoWin Verified archive round-trip + tamper checks + PAR sheet.
    let clean_snap =
        resolve_lines(&make_doc(json!([["X", 1]]), json!([["A", 1], ["X", 1]])).to_string())
            .unwrap();
    let clean_plan: PlanInput = serde_json::from_value(json!({
        "cap": "50000000",
        "exacts": [
            { "payout": "0", "probability": { "numerator": "1", "denominator": "2" } },
            { "payout": "1000000", "probability": { "numerator": "1", "denominator": "2" } }
        ],
        "ranges": []
    }))
    .unwrap();
    let clean_run = Generation::prepare(
        &clean_snap,
        &clean_plan,
        Settings {
            seed_prefix: [5; 24],
            seed_budget: 64,
            evidence_seeds: 16,
            enumeration_limit: 100,
            max_retained: 64,
            retention_policy: Default::default(),
        },
    )
    .unwrap();
    let mut clean_disc = clean_run.start();
    clean_run.scan(&mut clean_disc, 0..64).unwrap();
    assert_eq!(clean_disc.unclassified_attempts(), 0);
    let clean_pool = clean_run.build_pool(&clean_disc).unwrap();
    assert_eq!(max_record_bytes(&clean_snap), 2 * 1024 * 1024);
    assert!(
        find_oversized_retained_rounds(
            &clean_run,
            &clean_snap,
            &clean_pool,
            &ComputePool::single_threaded(),
        )
        .unwrap()
        .is_empty()
    );

    let verified_bytes = encode_run_package(
        Kind::Verified,
        origin.clone(),
        &clean_run,
        &clean_snap,
        &clean_disc,
        usize::MAX,
    )
    .unwrap();
    let verified_pkg = read_run_package(verified_bytes.as_slice(), Some(0)).unwrap();
    assert_eq!(verified_pkg.kind, Kind::Verified);

    // Tamper checks: changed award, missing round, changed weight.
    let changed_award = repack(unpack(&verified_bytes), |_, bodies| {
        let mut rounds = records(&bodies[3]);
        rounds[0]["total"] = json!("9999999");
        bodies[3] = encode_records(rounds);
    });
    rejects(changed_award, "delivered events differ");

    let missing_round = repack(unpack(&verified_bytes), |_, bodies| {
        let mut rows = records(&bodies[2]);
        rows.pop();
        bodies[2] = encode_records(rows);
    });
    rejects(missing_round, "missing archive record");

    let changed_weight = repack(unpack(&verified_bytes), |_, bodies| {
        let mut rows = records(&bodies[2]);
        rows[0]["weight"] = json!({ "numerator": "1", "denominator": "999" });
        bodies[2] = encode_records(rows);
    });
    rejects(changed_weight, "pool row differs");

    // PAR sheet renders payOnce and untilNoWin across Markdown, CSV, and HTML.
    let sheet = ParSheet::from_snapshot(
        &clean_snap,
        Some("Pay Once Check"),
        None,
        1_000,
        ParSheetOptions::default(),
    )
    .unwrap();
    assert!(sheet.modes[0].win_rules.as_ref().unwrap().rules[0].pay_once);
    assert!(sheet.modes[0].grid_effects.as_ref().unwrap().until_no_win);
    assert!(render_markdown(&sheet).contains("pay once per symbol"));
    assert!(render_markdown(&sheet).contains("until no win"));
    assert!(render_csv(&sheet).contains("ways (pay-once)"));
    assert!(render_csv(&sheet).contains("cascade (until-no-win)"));
    assert!(render_html(&sheet).contains("pay once per symbol"));
    assert!(render_html(&sheet).contains("until no win"));

    // 3. Retained round exceeding the 2 MiB v8 record bound (including newline) is flagged at
    //    readiness and rejected at encoding without truncating or replacing rounds.
    //    8x8 grid with 220 spins of losing reveals (~10 KiB per spin -> ~2.2 MiB in ~440 steps < 16,384).
    let long_symbol = "S".repeat(48);
    let long_trigger = "T".repeat(48);
    let huge_doc = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "oversized-record-check",
        "modeId": "base",
        "dimensions": { "reels": 8, "rows": 8 },
        "modes": [
            {
                "id": "base",
                "symbols": [long_symbol, long_trigger],
                "strips": vec![vec![long_trigger.clone()]; 8],
                "lines": [],
                "awards": [],
                "winRules": {
                    "between": "sum",
                    "stack": "highest",
                    "wilds": [],
                    "multipliers": [],
                    "rules": [{
                        "id": "pay-s",
                        "kind": "ways",
                        "direction": "left-to-right",
                        "minimum": 3,
                        "priority": 10,
                        "exclusive": false,
                        "overlap": true,
                        "within": "sum",
                        "symbols": [long_symbol],
                        "awards": [
                            { "count": 3, "amount": "1000000" },
                            { "count": 4, "amount": "1000000" },
                            { "count": 5, "amount": "1000000" },
                            { "count": 6, "amount": "1000000" },
                            { "count": 7, "amount": "1000000" },
                            { "count": 8, "amount": "1000000" }
                        ],
                        "payOnce": true
                    }]
                }
            },
            {
                "id": "fs",
                "parent": "base",
                "strips": [
                    [long_symbol.clone()],
                    [long_trigger.clone()],
                    [long_trigger.clone()],
                    [long_trigger.clone()],
                    [long_trigger.clone()],
                    [long_trigger.clone()],
                    [long_trigger.clone()],
                    [long_trigger.clone()]
                ]
            }
        ],
        "features": [{
            "modeId": "fs",
            "priority": 10,
            "trigger": {
                "symbolId": long_trigger,
                "from": ["base"],
                "entryThreshold": 64,
                "timing": "initial"
            },
            "behavior": {
                "kind": "additive",
                "initialSpins": 700,
                "retriggerThreshold": 64,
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
    let huge_snap = resolve_lines(&huge_doc.to_string()).unwrap();
    let huge_plan: PlanInput = serde_json::from_value(json!({
        "cap": "50000000",
        "exacts": [{ "payout": "0", "probability": { "numerator": "1", "denominator": "1" } }],
        "ranges": []
    }))
    .unwrap();
    let huge_run = Generation::prepare(
        &huge_snap,
        &huge_plan,
        Settings {
            seed_prefix: [9; 24],
            seed_budget: 1,
            evidence_seeds: 1,
            enumeration_limit: 100,
            max_retained: 1,
            retention_policy: Default::default(),
        },
    )
    .unwrap();
    let mut huge_disc = huge_run.start();
    huge_run.scan(&mut huge_disc, 0..1).unwrap();
    let huge_pool = huge_run.build_pool(&huge_disc).unwrap();
    let oversized = find_oversized_retained_rounds(
        &huge_run,
        &huge_snap,
        &huge_pool,
        &ComputePool::single_threaded(),
    )
    .unwrap();
    assert_eq!(oversized.len(), 1, "expected 1 oversized retained round");
    assert_eq!(oversized[0].ordinal, 0);
    assert_eq!(oversized[0].limit, 2 * 1024 * 1024);
    assert!(oversized[0].bytes > 2 * 1024 * 1024);
    // The reported size is the whole record line, newline included.
    let record = encode(
        &huge_run
            .replay(huge_disc.outcome_by_ordinal(0).unwrap())
            .unwrap(),
    )
    .unwrap();
    assert_eq!(record.last(), Some(&b'\n'));
    assert_eq!(oversized[0].bytes, record.len());

    let record_err = encode_run_package(
        Kind::Development,
        origin,
        &huge_run,
        &huge_snap,
        &huge_disc,
        usize::MAX,
    )
    .unwrap_err();
    assert_eq!(record_err.kind(), std::io::ErrorKind::InvalidData);
    assert!(record_err.to_string().contains("archive record limit"));
}

#[test]
fn probe_failures_past_early_saturation_still_block_verified_packages() {
    use emotiona_contract::generation::RetentionPolicy;

    let weights = json!([["A", 1], ["X", 1]]);
    let doc = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "pay-once-probe-check",
        "modeId": "base",
        "dimensions": { "reels": 3, "rows": 1 },
        "modes": [{
            "id": "base",
            "symbols": ["A", "X"],
            "independentWeights": weights,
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
    let snapshot = resolve_lines(&doc.to_string()).unwrap();
    let plan: PlanInput = serde_json::from_value(json!({
        "cap": "50000000",
        "exacts": [{ "payout": "0", "probability": { "numerator": "1", "denominator": "1" } }],
        "ranges": []
    }))
    .unwrap();
    let origin = Origin {
        run_id: "probe-run".into(),
        revision_id: None,
        input_digest: "a".repeat(64),
        result_digest: "b".repeat(64),
    };
    for retention_policy in [RetentionPolicy::PerBucket, RetentionPolicy::GlobalLimit] {
        let run = Generation::prepare(
            &snapshot,
            &plan,
            Settings {
                seed_prefix: [4; 24],
                seed_budget: 8,
                evidence_seeds: 8,
                enumeration_limit: 100,
                max_retained: if retention_policy == RetentionPolicy::PerBucket {
                    1
                } else {
                    8
                },
                retention_policy,
            },
        )
        .unwrap();
        let mut discovery = run.start();
        run.scan(&mut discovery, 0..8).unwrap();
        if retention_policy == RetentionPolicy::PerBucket {
            assert_eq!(discovery.searched(), 1, "the first seed saturates");
            assert_eq!(discovery.unclassified_attempts(), 0);
        }
        let restored = run.restore(&discovery.checkpoint().unwrap()).unwrap();
        for found in [&discovery, &restored] {
            let pool = run.build_pool(found).unwrap();
            assert!(pool.missing_probability().is_zero());
            let error = check_run_eligibility(Kind::Verified, &snapshot, &pool).unwrap_err();
            assert!(error.to_string().contains("unclassified"), "{error}");
            check_run_eligibility(Kind::Development, &snapshot, &pool).unwrap();
            // A failed probe inside the scanned prefix is counted once.
            let known = pool.unclassified_attempts() + pool.unscanned_probe_failures();
            let every_seed = {
                let full = Generation::prepare(
                    &snapshot,
                    &plan,
                    Settings {
                        retention_policy: RetentionPolicy::GlobalLimit,
                        max_retained: 8,
                        ..run.settings()
                    },
                )
                .unwrap();
                let mut scan = full.start();
                full.scan(&mut scan, 0..8).unwrap();
                scan.unclassified_attempts()
            };
            assert_eq!(known, every_seed);
        }

        let encode = |kind| {
            encode_run_package(
                kind,
                origin.clone(),
                &run,
                &snapshot,
                &discovery,
                usize::MAX,
            )
        };
        let error = encode(Kind::Verified).unwrap_err();
        assert!(error.to_string().contains("unclassified"), "{error}");
        let development = encode(Kind::Development).unwrap();
        assert_eq!(
            read_run_package(development.as_slice(), None).unwrap().kind,
            Kind::Development
        );
        rejects(
            repack(unpack(&development), |manifest, _| {
                manifest["kind"] = json!("verified");
            }),
            "unclassified",
        );
    }
}

#[test]
fn a_record_may_fill_the_bound_exactly_counting_its_newline() {
    let limit = 2 * 1024 * 1024;
    // Two quotes and the newline surround the text.
    let record = |bytes: usize| "a".repeat(bytes - 3);
    let mut output = Vec::new();
    append_record(&mut output, &record(limit), u64::MAX, limit).unwrap();
    assert_eq!(output.len(), limit);
    let error = append_record(&mut output, &record(limit + 1), u64::MAX, limit).unwrap_err();
    assert!(error.to_string().contains("archive record limit"));
    assert_eq!(output.len(), limit, "a rejected record adds nothing");
}
