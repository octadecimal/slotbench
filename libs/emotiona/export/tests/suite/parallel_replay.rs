//! Pooled archive verification must accept, reject and report exactly what a
//! row-by-row reader does, whatever the thread count.

use std::{
    collections::BTreeMap,
    io::{self, Read},
    path::PathBuf,
};

use emotiona_contract::{
    Amount,
    compute::ComputePool,
    feasibility::{DiversityMinima, ExactTarget, PlanInput, Share},
    generation::{Generation, RetentionPolicy, Settings},
    resolution::resolve_lines,
    round::play_resolved_round,
};
use emotiona_export::{
    Kind, Origin, RunPackage, encode_run_package, read_round_counter_package, read_run_package,
    read_run_package_with_pool,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

const FORGED: &str = "delivered events differ from deterministic replay";
const PREFIX: [u8; 24] = [9; 24];

fn pools() -> Vec<ComputePool> {
    [1, 2, 4, 8]
        .into_iter()
        .map(|threads| ComputePool::new(threads).unwrap())
        .collect()
}

/// Discover a run over its most frequent payouts and package it.
fn archive(draft: &Value, cap: u64, budget: u32, retained: u32, policy: RetentionPolicy) -> Bytes {
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let cap = Amount(cap);
    let mut counts = BTreeMap::<Amount, u32>::new();
    for ordinal in 0..64_u64 {
        let mut seed = [0; 32];
        seed[..24].copy_from_slice(&PREFIX);
        seed[24..].copy_from_slice(&ordinal.to_be_bytes());
        let round =
            play_resolved_round(&snapshot, seed, snapshot.default_rules(Some(cap))).unwrap();
        if let Some(payout) = round.allocation_payout() {
            *counts.entry(payout).or_default() += 1;
        }
    }
    let mut keys: Vec<_> = counts.into_iter().collect();
    keys.sort_by_key(|&(payout, count)| (std::cmp::Reverse(count), payout));
    keys.truncate(3);
    keys.sort();
    let plan = PlanInput {
        cap,
        hit_rate: None,
        rtp: None,
        exacts: keys
            .iter()
            .map(|&(payout, _)| ExactTarget {
                payout,
                probability: Share::new(1, keys.len() as u64).unwrap(),
                minima: DiversityMinima::default(),
            })
            .collect(),
        ranges: vec![],
    };
    let run = Generation::prepare(
        &snapshot,
        &plan,
        Settings {
            seed_prefix: PREFIX,
            seed_budget: budget,
            evidence_seeds: 0,
            enumeration_limit: 0,
            max_retained: retained,
            retention_policy: policy,
        },
    )
    .unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..budget).unwrap();
    assert_eq!(
        discovery.is_saturated(),
        policy == RetentionPolicy::PerBucket
    );
    encode_run_package(
        Kind::Verified,
        Origin {
            run_id: "run".into(),
            revision_id: None,
            input_digest: "a".repeat(64),
            result_digest: "b".repeat(64),
        },
        &run,
        &snapshot,
        &discovery,
        usize::MAX,
    )
    .unwrap()
}

type Bytes = Vec<u8>;

fn cyclic_lines() -> Value {
    serde_json::from_str(include_str!(
        "../../../contract/tests/fixtures/seeded-lines-v1.json"
    ))
    .unwrap()
}

/// A verified archive spanning three replay chunks, ending in a partial one.
fn saturated_archive() -> Bytes {
    archive(
        &cyclic_lines(),
        7_000_000,
        5_000,
        600,
        RetentionPolicy::PerBucket,
    )
}

fn unpack(bytes: &[u8]) -> Vec<(String, Bytes)> {
    tar::Archive::new(bytes)
        .entries()
        .unwrap()
        .map(|entry| {
            let mut entry = entry.unwrap();
            let path = entry.path().unwrap().to_str().unwrap().to_owned();
            let mut body = Vec::new();
            entry.read_to_end(&mut body).unwrap();
            (path, body)
        })
        .collect()
}

fn pack(files: &[(String, Bytes)]) -> Bytes {
    let mut output = Vec::new();
    for (path, body) in files {
        let mut header = tar::Header::new_ustar();
        header.set_path(path).unwrap();
        header.set_size(body.len() as u64);
        header.set_entry_type(tar::EntryType::Regular);
        header.set_cksum();
        output.extend_from_slice(header.as_bytes());
        output.extend_from_slice(body);
        output.resize(output.len().next_multiple_of(512), 0);
    }
    output.resize(output.len() + 1024, 0);
    output
}

fn encode(value: &Value) -> Bytes {
    let mut value = value.clone();
    value.sort_all_objects();
    let mut bytes = serde_json::to_vec(&value).unwrap();
    bytes.push(b'\n');
    bytes
}

/// Rewrite event rows and re-sign the manifest, so only replay can object.
fn tamper(bytes: &[u8], change: impl FnOnce(&mut Vec<Bytes>)) -> Bytes {
    let mut files = unpack(bytes);
    let mut rows: Vec<Bytes> = files[4]
        .1
        .split_inclusive(|byte| *byte == b'\n')
        .map(<[u8]>::to_vec)
        .collect();
    change(&mut rows);
    files[4].1 = rows.concat();
    let mut manifest: Value = serde_json::from_slice(&files[0].1).unwrap();
    manifest["files"][3]["sha256"] = json!(format!("{:x}", Sha256::digest(&files[4].1)));
    manifest["files"][3]["bytes"] = json!(files[4].1.len().to_string());
    files[0].1 = encode(&manifest);
    pack(&files)
}

/// Keep the row canonical but change what it claims was paid.
fn forge(row: &mut Bytes) {
    let mut round: Value = serde_json::from_slice(row).unwrap();
    round["total"] = json!("123456789");
    *row = encode(&round);
}

fn truncate(row: &mut Bytes) {
    row.truncate(row.len() / 2);
}

fn malform(row: &mut Bytes) {
    *row = b"{\"events\":oops}\n".to_vec();
}

fn add_space(row: &mut Bytes) {
    row.insert(1, b' ');
}

fn oversize(row: &mut Bytes) {
    *row = [vec![b' '; 256 * 1024], b"\n".to_vec()].concat();
}

fn describe(result: io::Result<RunPackage>) -> Result<String, (io::ErrorKind, String)> {
    result
        .map(|package| format!("{package:?}"))
        .map_err(|error| (error.kind(), error.to_string()))
}

fn assert_accepted(label: &str, bytes: &[u8], selected: Option<u32>) -> RunPackage {
    let package = read_run_package(bytes, selected)
        .unwrap_or_else(|error| panic!("{label} {selected:?}: {error}"));
    let expected = format!("{package:?}");
    for pool in pools() {
        let actual = read_run_package_with_pool(bytes, selected, &pool).unwrap();
        assert!(
            format!("{actual:?}") == expected,
            "{label} {selected:?} differs on {} threads",
            pool.threads()
        );
    }
    package
}

fn assert_rejected(label: &str, bytes: &[u8], message: &str) {
    let expected = describe(read_run_package(bytes, None)).unwrap_err();
    assert!(expected.1.contains(message), "{label}: {expected:?}");
    for pool in pools() {
        assert_eq!(
            describe(read_run_package_with_pool(bytes, None, &pool)),
            Err(expected.clone()),
            "{label} on {} threads",
            pool.threads()
        );
    }
}

#[test]
fn every_golden_archive_version_reads_identically() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let mut versions = Vec::new();
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().is_none_or(|extension| extension != "tar") {
            continue;
        }
        let bytes = std::fs::read(&path).unwrap();
        let label = path.display().to_string();
        if path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.starts_with("round-counter-v10"))
        {
            let package = read_round_counter_package(bytes.as_slice(), None)
                .unwrap_or_else(|error| panic!("{label}: {error}"));
            assert_eq!(package.version, 10);
            assert!(package.round.is_none());
            for row in [package.pool.first(), package.pool.last()] {
                let ordinal = row.unwrap().ordinal;
                let selected = read_round_counter_package(bytes.as_slice(), Some(ordinal))
                    .unwrap_or_else(|error| panic!("{label} {ordinal}: {error}"));
                assert!(selected.round.is_some());
            }
            versions.push(package.version);
            continue;
        }
        let package = assert_accepted(&label, &bytes, None);
        assert!(package.round.is_none());
        for row in [package.pool.first(), package.pool.last()] {
            let ordinal = row.unwrap().ordinal;
            let package = assert_accepted(&label, &bytes, Some(ordinal));
            assert!(package.round.is_some());
        }
        versions.push(package.version);
    }
    versions.sort_unstable();
    versions.dedup();
    assert_eq!(versions, [2, 3, 4, 5, 6, 7, 8, 9, 10]);
}

#[test]
fn a_saturated_prefix_spanning_chunks_returns_the_selected_round() {
    let bytes = saturated_archive();
    let package = assert_accepted("saturated", &bytes, None);
    assert_eq!((package.version, package.pool.len()), (8, 600));
    let rows: Vec<Value> = unpack(&bytes)[4]
        .1
        .split_inclusive(|byte| *byte == b'\n')
        .map(|row| serde_json::from_slice(row).unwrap())
        .collect();
    let events: usize = rows
        .iter()
        .map(|row| row["events"].as_array().unwrap().len())
        .sum();
    assert_eq!(package.event_count as usize, events);
    // First and last rows of each chunk.
    for index in [0, 255, 256, 511, 512, 599] {
        let ordinal = package.pool[index].ordinal;
        let selected = assert_accepted("saturated", &bytes, Some(ordinal));
        assert_eq!(selected.round.as_ref(), Some(&rows[index]));
    }
    for pool in pools() {
        let error = read_run_package_with_pool(bytes.as_slice(), Some(u32::MAX), &pool);
        assert_eq!(error.unwrap_err().to_string(), "selected round is absent");
    }
}

#[test]
fn records_filling_the_chunk_byte_budget_verify_identically() {
    // Long free-spin rounds reach the byte budget well before 256 records.
    let mut draft: Value = serde_json::from_str(include_str!(
        "../../../contract/tests/fixtures/free-spins-v5.json"
    ))
    .unwrap();
    draft["freeSpins"]["initialSpins"] = json!(90);
    draft["freeSpins"]["retriggerThreshold"] = json!(15);
    draft["freeSpins"]["multiplierIncrement"] = json!(0);
    let bytes = archive(&draft, 10_000_000_000, 48, 48, RetentionPolicy::GlobalLimit);
    let files = unpack(&bytes);
    let rows = files[4].1.split_inclusive(|byte| *byte == b'\n').count();
    assert!(
        files[4].1.len() > 8 * 1024 * 1024 && rows < 256,
        "{} bytes in {rows} rows",
        files[4].1.len()
    );
    // Every ordinal is retained, so the last row belongs to the last seed.
    let package = assert_accepted("large records", &bytes, Some(47));
    assert_eq!(package.pool.len(), 48);
    assert!(package.round.is_some());
    assert_rejected(
        "forged past the byte budget",
        &tamper(&bytes, |rows| forge(rows.last_mut().unwrap())),
        FORGED,
    );
}

#[test]
fn the_first_bad_row_wins_over_later_rows_in_the_same_chunk() {
    let bytes = saturated_archive();
    type Damage = fn(&mut Bytes);
    // Each kind of damage alone reports its own error.
    let damages: [(&str, Damage, &str); 5] = [
        ("forged", forge, FORGED),
        ("malformed", malform, "expected value"),
        ("spaced", add_space, "noncanonical JSON"),
        ("oversized", oversize, "NDJSON record exceeds bounds"),
        ("truncated", truncate, "missing JSON line terminator"),
    ];
    for (label, damage, message) in damages {
        // A truncated row only stays one row when nothing follows it.
        let cut = move |rows: &mut Vec<Bytes>, index: usize| {
            damage(&mut rows[index]);
            if label == "truncated" {
                rows.truncate(index + 1);
            }
        };
        assert_rejected(label, &tamper(&bytes, |rows| cut(rows, 40)), message);
        for (first, later) in [(3, 40), (39, 40), (257, 300)] {
            assert_rejected(
                &format!("forged {first} before {label} {later}"),
                &tamper(&bytes, |rows| {
                    forge(&mut rows[first]);
                    cut(rows, later);
                }),
                FORGED,
            );
        }
        if label != "truncated" {
            assert_rejected(
                &format!("{label} before forged"),
                &tamper(&bytes, |rows| {
                    damage(&mut rows[3]);
                    forge(&mut rows[40]);
                }),
                message,
            );
        }
    }
}

#[test]
fn missing_extra_and_unsigned_records_are_rejected_identically() {
    let bytes = saturated_archive();
    assert_rejected(
        "missing row",
        &tamper(&bytes, |rows| drop(rows.pop())),
        "missing archive record",
    );
    assert_rejected(
        "forged before a missing row",
        &tamper(&bytes, |rows| {
            rows.pop();
            forge(&mut rows[598]);
        }),
        FORGED,
    );
    assert_rejected(
        "extra row",
        &tamper(&bytes, |rows| rows.push(rows[0].clone())),
        "extra archive records",
    );
    assert_rejected(
        "swapped rows",
        &tamper(&bytes, |rows| rows.swap(10, 11)),
        FORGED,
    );
    let mut files = unpack(&bytes);
    let mut manifest: Value = serde_json::from_slice(&files[0].1).unwrap();
    manifest["files"][3]["sha256"] = json!("0".repeat(64));
    files[0].1 = encode(&manifest);
    assert_rejected("unsigned rows", &pack(&files), "entry digest mismatch");
}

/// Serves the archive up to an offset, then fails like a broken disk.
struct FailsAt<'a> {
    bytes: &'a [u8],
    remaining: usize,
}

impl Read for FailsAt<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        if self.remaining == 0 {
            return Err(io::Error::new(
                io::ErrorKind::ConnectionReset,
                "disk failed",
            ));
        }
        let length = buffer.len().min(self.remaining);
        buffer[..length].copy_from_slice(&self.bytes[..length]);
        self.bytes = &self.bytes[length..];
        self.remaining -= length;
        Ok(length)
    }
}

#[test]
fn a_read_failure_is_reported_only_after_earlier_rows_verify() {
    let intact = saturated_archive();
    let forged = tamper(&intact, |rows| forge(&mut rows[3]));
    for (bytes, expected) in [
        (&intact, (io::ErrorKind::ConnectionReset, "disk failed")),
        (&forged, (io::ErrorKind::InvalidData, FORGED)),
    ] {
        let events = &unpack(bytes)[4].1;
        let start = bytes
            .windows(events.len())
            .position(|window| window == events.as_slice())
            .unwrap();
        let rows: Vec<_> = events.split_inclusive(|byte| *byte == b'\n').collect();
        // Inside row 100, beyond one read buffer past the forged row.
        let offset = start + rows[..100].iter().map(|row| row.len()).sum::<usize>() + 20;
        for pool in pools() {
            let source = FailsAt {
                bytes,
                remaining: offset,
            };
            assert_eq!(
                describe(read_run_package_with_pool(source, None, &pool)),
                Err((expected.0, expected.1.to_owned())),
                "{} threads",
                pool.threads()
            );
        }
    }
}
