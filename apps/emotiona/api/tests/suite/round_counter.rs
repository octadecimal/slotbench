use crate::common;

use emotiona_api::{Config, RunGate, serve};
use num_bigint::BigUint;
use num_rational::BigRational;
use std::{
    net::SocketAddr,
    sync::{Arc, Mutex, mpsc},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::Semaphore,
};

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{StatusCode, header::CACHE_CONTROL},
};
use common::{PASSWORD, same_origin, sign_in, signed_in, site};
use emotiona_contract::{
    Amount,
    resolution::resolve_lines,
    round::{Rules, play_resolved_round_with_counter},
    stream::Seed,
};
use emotiona_export::read_round_counter_package;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tower::ServiceExt as _;

const ANALYSIS_PATH: &str = "/api/studio/round-counter/analysis";
const RUNS_PATH: &str = "/api/studio/round-counter/runs";
const PACKAGE_PATH: &str = "/api/studio/round-counter/package";
const COUNTER_STATE_PATH: &str = "/api/studio/playtest/counter-state";
const COUNTER_SPIN_PATH: &str = "/api/studio/playtest/counter-spin";
const NATURAL_PATH: &str = "/api/studio/playtest/natural";
const SEEDED_PATH: &str = "/api/studio/seeded-round";
const TEST_FEATURE_PATH: &str = "/api/studio/feature-test";
const FEASIBILITY_PATH: &str = "/api/studio/lines-feasibility";

fn counter_draft() -> Value {
    // 5x3 cyclic strips:
    // Reel 0 has ["M", "M", "A", "B"] -> stop 0 and stop 3 show 2 M's; stop 1 and stop 2 show 1 M.
    // Reels 1..4 have ["A", "B", "A", "B"] -> 0 M's.
    // A pays 10x for 3-of-a-kind on middle row; W is off-strip wild (ownPay: true) with
    // a 2x scatter crossing prize. Max combined award = 12x (12_000_000 micros).
    json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "rc-api-fixture",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "winRules": {
            "between": "sum",
            "stack": "highest",
            "wilds": [{ "symbolId": "W", "excludes": [], "ownPay": true }],
            "multipliers": [],
            "rules": [
                {
                    "id": "lines",
                    "kind": "line",
                    "direction": "left-to-right",
                    "minimum": 3,
                    "priority": 10,
                    "exclusive": false,
                    "overlap": true,
                    "within": "highest-per-path",
                    "symbols": [],
                    "awards": []
                },
                {
                    "id": "crossing-prize",
                    "kind": "scatter",
                    "direction": "left-to-right",
                    "minimum": 1,
                    "priority": 5,
                    "exclusive": false,
                    "overlap": true,
                    "within": "highest",
                    "symbols": ["W"],
                    "awards": [{ "count": 1, "amount": "2000000" }]
                }
            ]
        },
        "gridEffects": {
            "repeat": "none",
            "limit": 0,
            "actions": [],
            "roundCounter": {
                "markerSymbolId": "M",
                "wildSymbolId": "W",
                "threshold": 7
            }
        },
        "modes": [{
            "id": "base",
            "symbols": ["A", "B", "M", "W"],
            "strips": [
                ["M", "M", "A", "B"],
                ["A", "B", "A", "B"],
                ["A", "B", "A", "B"],
                ["A", "B", "A", "B"],
                ["A", "B", "A", "B"]
            ],
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": [{ "symbolId": "A", "count": 3, "amount": ["10"], "quantize": "exact" }]
        }],
        "features": []
    })
}

fn mbbb_counter_draft() -> Value {
    json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "rc-api-mbbb",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "winRules": {
            "between": "sum",
            "stack": "highest",
            "wilds": [{ "symbolId": "W", "excludes": ["A", "B", "M"], "ownPay": true }],
            "multipliers": [],
            "rules": [
                {
                    "id": "lines",
                    "kind": "line",
                    "direction": "left-to-right",
                    "minimum": 3,
                    "priority": 10,
                    "exclusive": false,
                    "overlap": true,
                    "within": "highest-per-path",
                    "symbols": [],
                    "awards": []
                },
                {
                    "id": "crossing-prize",
                    "kind": "scatter",
                    "direction": "left-to-right",
                    "minimum": 1,
                    "priority": 5,
                    "exclusive": false,
                    "overlap": true,
                    "within": "highest",
                    "symbols": ["W"],
                    "awards": [{ "count": 1, "amount": "2000000" }]
                }
            ]
        },
        "gridEffects": {
            "repeat": "none",
            "limit": 0,
            "actions": [],
            "roundCounter": {
                "markerSymbolId": "M",
                "wildSymbolId": "W",
                "threshold": 7
            }
        },
        "modes": [{
            "id": "base",
            "symbols": ["A", "B", "M", "W"],
            "strips": [
                ["M", "B", "B", "B"],
                ["M", "B", "B", "B"],
                ["B"],
                ["B"],
                ["B"]
            ],
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": [{ "symbolId": "A", "count": 3, "amount": ["10"], "quantize": "exact" }]
        }],
        "features": []
    })
}

fn legacy_v8_draft() -> Value {
    json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "legacy-v8-stateless",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "winRules": {
            "between": "sum",
            "stack": "highest",
            "wilds": [],
            "multipliers": [],
            "rules": [
                {
                    "id": "lines",
                    "kind": "line",
                    "direction": "left-to-right",
                    "minimum": 3,
                    "priority": 10,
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
            "actions": []
        },
        "modes": [{
            "id": "base",
            "symbols": ["A", "B"],
            "strips": [
                ["A", "B", "B"],
                ["A", "B", "B"],
                ["A", "B", "B"],
                ["B"],
                ["B"]
            ],
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": [{ "symbolId": "A", "count": 3, "amount": ["5"], "quantize": "exact" }]
        }],
        "features": []
    })
}

fn spin_seed_for_test(session_seed: Seed, spin_index: u32) -> Seed {
    let mut hasher = Sha256::new();
    hasher.update(b"emotiona-playtest-v1\0");
    hasher.update(session_seed);
    hasher.update(spin_index.to_be_bytes());
    let digest = hasher.finalize();
    let mut out = [0_u8; 32];
    out.copy_from_slice(&digest);
    out
}

fn find_spin_indices_for_markers(draft: &Value, session_seed: Seed, wanted: &[u32]) -> Vec<u32> {
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let rules = Rules {
        step_limit: 16,
        cap: Some(Amount(12_000_000)),
    };
    let mut chosen = Vec::with_capacity(wanted.len());
    let mut cursor = 0_u32;
    for &target in wanted {
        loop {
            let derived = spin_seed_for_test(session_seed, cursor);
            let round =
                play_resolved_round_with_counter(&snapshot, derived, rules, Some(0)).unwrap();
            let visible = round.round_counter().unwrap().visible;
            cursor += 1;
            if visible == target {
                chosen.push(cursor - 1);
                break;
            }
            assert!(
                cursor < 500,
                "could not find spin index for {target} markers"
            );
        }
    }
    chosen
}

async fn post_json(router: Router, path: &str, cookie: &str, body: Value) -> (StatusCode, Value) {
    let response = signed_in(router, cookie)
        .oneshot(
            same_origin("POST", path)
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    if status.is_success() {
        assert_eq!(response.headers()[CACHE_CONTROL], "private, no-store");
    }
    let bytes = to_bytes(response.into_body(), 1 << 23).await.unwrap();
    (status, serde_json::from_slice(&bytes).unwrap())
}

async fn post_bytes(
    router: Router,
    path: &str,
    cookie: &str,
    body: Value,
) -> (StatusCode, Vec<u8>) {
    let response = signed_in(router, cookie)
        .oneshot(
            same_origin("POST", path)
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 1 << 24).await.unwrap();
    (status, bytes.to_vec())
}

#[tokio::test]
async fn stateful_playtest_sequence_retries_stake_switching_and_rollback() {
    let site = site();
    let cookie = sign_in(site.router(), common::MEMBER, PASSWORD).await;
    let draft = counter_draft();
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let revision_key = format!("draft-1:{}", snapshot.math_hash());
    let session_seed: Seed = [0x42; 32];
    let session_seed_hex = json!(session_seed);
    let rules = json!({ "stepLimit": 16, "cap": "12000000" });

    // Pick spin indices that show 2, 2, 1, 2, 2 visible markers.
    let indices = find_spin_indices_for_markers(&draft, session_seed, &[2, 2, 1, 2, 2]);
    let expected = [
        (0_u64, 2_u64, 2_u64, false),
        (2, 2, 4, false),
        (4, 1, 5, false),
        (5, 2, 0, true),
        (0, 2, 2, false),
    ];

    // 1. Initial counter state is 0.
    let (status, state0) = post_json(
        site.router(),
        COUNTER_STATE_PATH,
        &cookie,
        json!({
            "revisionKey": revision_key,
            "stakeMicros": "1000000",
            "initialBalanceMicros": 50_000_000
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{state0}");
    assert_eq!(state0["counter"], 0);
    assert_eq!(state0["balanceMicros"], "50000000");

    // 2. Run the 2, 2, 1, 2, 2 sequence from 0.
    let mut running_balance: i64 = 50_000_000;
    let mut last_spin_payload = Value::Null;
    let mut last_spin_response = Value::Null;
    for (step, (&spin_index, &(exp_entry, exp_visible, exp_exit, exp_converted))) in
        indices.iter().zip(expected.iter()).enumerate()
    {
        let payload = json!({
            "roundId": format!("seq-round-{step}"),
            "draft": draft,
            "revisionKey": revision_key,
            "stakeMicros": "1000000",
            "expectedEntryCounter": exp_entry,
            "sessionSeed": session_seed_hex,
            "spinIndex": spin_index,
            "rules": rules,
            "initialBalanceMicros": 50_000_000
        });
        let (status, body) =
            post_json(site.router(), COUNTER_SPIN_PATH, &cookie, payload.clone()).await;
        assert_eq!(status, StatusCode::OK, "step {step}: {body}");
        assert_eq!(body["replayed"], false);
        assert_eq!(body["entryCounter"], exp_entry);
        assert_eq!(body["visibleMarkers"], exp_visible);
        assert_eq!(body["exitCounter"], exp_exit);
        assert_eq!(body["converted"], exp_converted);
        assert_eq!(body["round"]["version"], 2);
        assert_eq!(body["round"]["snapshotId"], snapshot.math_hash());
        assert_eq!(body["round"]["roundCounter"]["entry"], exp_entry);
        assert_eq!(body["round"]["roundCounter"]["exit"], exp_exit);
        assert_eq!(body["debitedRounds"], (step + 1) as u64);

        let payout: i64 = body["payoutMicros"].as_str().unwrap().parse().unwrap();
        running_balance = running_balance - 1_000_000 + payout;
        assert_eq!(body["balanceMicros"], running_balance.to_string());
        if exp_converted {
            assert!(
                payout >= 2_000_000,
                "conversion must pay at least 2x crossing prize"
            );
        }
        last_spin_payload = payload;
        last_spin_response = body;
    }

    // 3. Resume via counter-state: balance after fifth spin is 2.
    let (status, resumed) = post_json(
        site.router(),
        COUNTER_STATE_PATH,
        &cookie,
        json!({
            "revisionKey": revision_key,
            "stakeMicros": "1000000"
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{resumed}");
    assert_eq!(resumed["counter"], 2);
    assert_eq!(resumed["debitedRounds"], 5);
    assert_eq!(resumed["balanceMicros"], running_balance.to_string());

    // 4. Duplicate retry under the original roundId returns identical settlement without extra debit/advance.
    let (status, retry) = post_json(
        site.router(),
        COUNTER_SPIN_PATH,
        &cookie,
        last_spin_payload.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{retry}");
    assert_eq!(retry["replayed"], true);
    assert_eq!(retry["entryCounter"], last_spin_response["entryCounter"]);
    assert_eq!(retry["exitCounter"], last_spin_response["exitCounter"]);
    assert_eq!(retry["payoutMicros"], last_spin_response["payoutMicros"]);
    assert_eq!(retry["balanceMicros"], last_spin_response["balanceMicros"]);
    assert_eq!(retry["debitedRounds"], 5);

    // Same roundId with altered parameters is rejected with 409 round_id_conflict.
    let mut conflicting = last_spin_payload.clone();
    conflicting["spinIndex"] = json!(indices[0] + 99);
    let (status, conflict) =
        post_json(site.router(), COUNTER_SPIN_PATH, &cookie, conflicting).await;
    assert_eq!(status, StatusCode::CONFLICT, "{conflict}");
    assert_eq!(conflict["error"]["code"], "round_id_conflict");

    // 5. Stale entry counter is rejected with 409 stale_counter_state and leaves state intact.
    let (status, stale) = post_json(
        site.router(),
        COUNTER_SPIN_PATH,
        &cookie,
        json!({
            "roundId": "stale-round-1",
            "draft": draft,
            "revisionKey": revision_key,
            "stakeMicros": "1000000",
            "expectedEntryCounter": 0,
            "sessionSeed": session_seed_hex,
            "spinIndex": indices[0],
            "rules": rules
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{stale}");
    assert_eq!(stale["error"]["code"], "stale_counter_state");

    // Mismatched revisionKey is rejected with 409 stale_revision_state.
    let (status, bad_rev) = post_json(
        site.router(),
        COUNTER_SPIN_PATH,
        &cookie,
        json!({
            "roundId": "bad-rev-1",
            "draft": draft,
            "revisionKey": "draft-1:0000000000000000000000000000000000000000000000000000000000000000",
            "stakeMicros": "1000000",
            "expectedEntryCounter": 2,
            "sessionSeed": session_seed_hex,
            "spinIndex": indices[0],
            "rules": rules
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{bad_rev}");
    assert_eq!(bad_rev["error"]["code"], "stale_revision_state");

    // 6. Failed/interrupted request (cap too small) rolls back completely: counter stays 2, debitedRounds stays 5.
    let (status, bad_cap) = post_json(
        site.router(),
        COUNTER_SPIN_PATH,
        &cookie,
        json!({
            "roundId": "rollback-round-1",
            "draft": draft,
            "revisionKey": revision_key,
            "stakeMicros": "1000000",
            "expectedEntryCounter": 2,
            "sessionSeed": session_seed_hex,
            "spinIndex": indices[0],
            "rules": { "stepLimit": 16, "cap": "2000000" }
        }),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{bad_cap}");
    assert_eq!(bad_cap["error"]["code"], "invalid_round_rules");
    let (_, after_rollback) = post_json(
        site.router(),
        COUNTER_STATE_PATH,
        &cookie,
        json!({ "revisionKey": revision_key, "stakeMicros": "1000000" }),
    )
    .await;
    assert_eq!(after_rollback["counter"], 2);
    assert_eq!(after_rollback["debitedRounds"], 5);
    assert_eq!(after_rollback["balanceMicros"], running_balance.to_string());

    // 7. Stake switching isolates counters per normalized stake!
    let (status, stake2_before) = post_json(
        site.router(),
        COUNTER_STATE_PATH,
        &cookie,
        json!({ "revisionKey": revision_key, "stakeMicros": "2000000" }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{stake2_before}");
    assert_eq!(stake2_before["counter"], 0);

    let (status, stake2_spin) = post_json(
        site.router(),
        COUNTER_SPIN_PATH,
        &cookie,
        json!({
            "roundId": "stake2-round-1",
            "draft": draft,
            "revisionKey": revision_key,
            "stakeMicros": "2000000",
            "expectedEntryCounter": 0,
            "sessionSeed": session_seed_hex,
            "spinIndex": indices[0],
            "rules": rules
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{stake2_spin}");
    assert_eq!(stake2_spin["entryCounter"], 0);
    assert_eq!(stake2_spin["exitCounter"], 2);
    assert_eq!(stake2_spin["wagerMicros"], "2000000");

    // Switching back to 1x stake restores its independent counter (still 2).
    let (status, stake1_restored) = post_json(
        site.router(),
        COUNTER_STATE_PATH,
        &cookie,
        json!({ "revisionKey": revision_key, "stakeMicros": "1000000" }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{stake1_restored}");
    assert_eq!(stake1_restored["counter"], 2);
}

#[tokio::test]
async fn stateful_playtest_concurrency_serializes_same_and_distinct_rounds() {
    let site = site();
    let cookie = sign_in(site.router(), common::MEMBER, PASSWORD).await;
    let draft = counter_draft();
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let revision_key = format!("conc:{}", snapshot.math_hash());
    let session_seed: Seed = [0x17; 32];
    let session_seed_hex = json!(session_seed);
    let indices = find_spin_indices_for_markers(&draft, session_seed, &[2, 2]);
    let rules = json!({ "stepLimit": 16, "cap": "12000000" });

    // A. Two concurrent requests with the SAME roundId -> both 200, exactly 1 debit!
    let same_payload = json!({
        "roundId": "concurrent-same-id",
        "draft": draft,
        "revisionKey": revision_key,
        "stakeMicros": "1000000",
        "expectedEntryCounter": 0,
        "sessionSeed": session_seed_hex,
        "spinIndex": indices[0],
        "rules": rules
    });
    let ((s1, b1), (s2, b2)) = tokio::join!(
        post_json(
            site.router(),
            COUNTER_SPIN_PATH,
            &cookie,
            same_payload.clone()
        ),
        post_json(
            site.router(),
            COUNTER_SPIN_PATH,
            &cookie,
            same_payload.clone()
        ),
    );
    assert_eq!(s1, StatusCode::OK, "{b1}");
    assert_eq!(s2, StatusCode::OK, "{b2}");
    assert_ne!(b1["replayed"], b2["replayed"]);
    assert_eq!(b1["exitCounter"], 2);
    assert_eq!(b2["exitCounter"], 2);
    assert_eq!(b1["debitedRounds"], 1);
    assert_eq!(b2["debitedRounds"], 1);

    // B. Two concurrent requests with DISTINCT roundIds at expectedEntryCounter=2 ->
    //    exactly one succeeds (200) and one gets 409 stale_counter_state!
    let p_a = json!({
        "roundId": "concurrent-distinct-a",
        "draft": draft,
        "revisionKey": revision_key,
        "stakeMicros": "1000000",
        "expectedEntryCounter": 2,
        "sessionSeed": session_seed_hex,
        "spinIndex": indices[1],
        "rules": rules
    });
    let p_b = json!({
        "roundId": "concurrent-distinct-b",
        "draft": draft,
        "revisionKey": revision_key,
        "stakeMicros": "1000000",
        "expectedEntryCounter": 2,
        "sessionSeed": session_seed_hex,
        "spinIndex": indices[1],
        "rules": rules
    });
    let ((sa, ba), (sb, bb)) = tokio::join!(
        post_json(site.router(), COUNTER_SPIN_PATH, &cookie, p_a),
        post_json(site.router(), COUNTER_SPIN_PATH, &cookie, p_b),
    );
    let statuses = [sa, sb];
    assert!(
        statuses.contains(&StatusCode::OK),
        "a={sa} {ba}, b={sb} {bb}"
    );
    assert!(
        statuses.contains(&StatusCode::CONFLICT),
        "a={sa} {ba}, b={sb} {bb}"
    );
    let conflict_body = if sa == StatusCode::CONFLICT { ba } else { bb };
    assert_eq!(conflict_body["error"]["code"], "stale_counter_state");

    let (_, final_state) = post_json(
        site.router(),
        COUNTER_STATE_PATH,
        &cookie,
        json!({ "revisionKey": revision_key, "stakeMicros": "1000000" }),
    )
    .await;
    assert_eq!(final_state["counter"], 4);
    assert_eq!(final_state["debitedRounds"], 2);
}

#[tokio::test]
async fn stateless_and_forced_routes_enforce_explicit_state_and_preserve_legacy_games() {
    let site = site();
    let cookie = sign_in(site.router(), common::MEMBER, PASSWORD).await;
    let draft = counter_draft();
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let legacy = legacy_v8_draft();
    let seed: Seed = [0x55; 32];
    let seed_hex = json!(seed);
    let rules = json!({ "stepLimit": 16, "cap": "12000000" });

    // 1. Ordinary stateless playtest/natural rejects counter draft with 422 invalid_round_state.
    let (status, nat) = post_json(
        site.router(),
        NATURAL_PATH,
        &cookie,
        json!({
            "draft": draft,
            "sessionSeed": seed_hex,
            "startIndex": 0,
            "count": 1,
            "rules": rules
        }),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{nat}");
    assert_eq!(nat["error"]["code"], "invalid_round_state");

    // 2. Seeded round without explicit entryCounter rejects counter draft with 422 invalid_round_state.
    let (status, seeded_no_entry) = post_json(
        site.router(),
        SEEDED_PATH,
        &cookie,
        json!({
            "draft": draft,
            "seed": seed_hex,
            "rules": rules
        }),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "{seeded_no_entry}"
    );
    assert_eq!(seeded_no_entry["error"]["code"], "invalid_round_state");

    // 3. Seeded round WITH explicit entryCounter=5 succeeds, returns version 2, binds snapshotId == mathHash.
    let (status, seeded_with_entry) = post_json(
        site.router(),
        SEEDED_PATH,
        &cookie,
        json!({
            "draft": draft,
            "seed": seed_hex,
            "rules": rules,
            "entryCounter": 5
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{seeded_with_entry}");
    assert_eq!(seeded_with_entry["version"], 2);
    assert_eq!(seeded_with_entry["snapshotId"], snapshot.math_hash());
    assert_eq!(seeded_with_entry["roundCounter"]["entry"], 5);

    // 4. Forced composed scenario (test-feature) without entryCounter rejects counter draft!
    let (status, forced_no_entry) = post_json(
        site.router(),
        TEST_FEATURE_PATH,
        &cookie,
        json!({
            "draft": draft,
            "seed": seed_hex,
            "rules": rules
        }),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "{forced_no_entry}"
    );
    assert_eq!(forced_no_entry["error"]["code"], "invalid_round_state");

    // 5. Forced composed scenario WITH explicit entryCounter=5 succeeds and binds revision/counter!
    let (status, forced_with_entry) = post_json(
        site.router(),
        TEST_FEATURE_PATH,
        &cookie,
        json!({
            "draft": draft,
            "seed": seed_hex,
            "rules": rules,
            "entryCounter": 5
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{forced_with_entry}");
    assert_eq!(forced_with_entry["kind"], "forced-composed");
    assert_eq!(forced_with_entry["snapshotId"], snapshot.math_hash());
    assert_eq!(forced_with_entry["roundCounter"]["entry"], 5);

    // 6. Legacy stateless v8 game still works WITHOUT entryCounter on both seeded-round and test-feature,
    //    and rejects an unexpected entryCounter!
    let (status, legacy_seeded) = post_json(
        site.router(),
        SEEDED_PATH,
        &cookie,
        json!({
            "draft": legacy,
            "seed": seed_hex,
            "rules": rules
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{legacy_seeded}");
    assert_eq!(legacy_seeded["version"], 1);
    assert!(legacy_seeded.get("roundCounter").is_none());

    let (status, legacy_forced) = post_json(
        site.router(),
        TEST_FEATURE_PATH,
        &cookie,
        json!({
            "draft": legacy,
            "seed": seed_hex,
            "rules": rules
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{legacy_forced}");
    assert_eq!(legacy_forced["kind"], "forced-composed");
    assert!(legacy_forced.get("roundCounter").is_none());

    let (status, legacy_with_counter) = post_json(
        site.router(),
        SEEDED_PATH,
        &cookie,
        json!({
            "draft": legacy,
            "seed": seed_hex,
            "rules": rules,
            "entryCounter": 0
        }),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "{legacy_with_counter}"
    );
    assert_eq!(legacy_with_counter["error"]["code"], "invalid_round_state");
}

#[tokio::test]
async fn analysis_feasibility_exact_payouts_and_v10_package_endpoints() {
    let site = site();
    let cookie = sign_in(site.router(), common::MEMBER, PASSWORD).await;
    let draft = counter_draft();
    let mbbb = mbbb_counter_draft();

    // 1. Exact analysis endpoint.
    let (status, analysis) = post_json(
        site.router(),
        ANALYSIS_PATH,
        &cookie,
        json!({ "draft": draft }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{analysis}");
    assert_eq!(analysis["threshold"], 7);
    assert_eq!(analysis["stationaryWeights"].as_array().unwrap().len(), 7);
    assert_eq!(analysis["maxCombinedAward"], "12000000");

    // 2. Feasibility endpoint reports roundVersion=2, round-counter support with stationary shares,
    //    and reweighting-disabled blocker.
    let (status, feas) = post_json(
        site.router(),
        FEASIBILITY_PATH,
        &cookie,
        json!({
            "draft": mbbb,
            "plan": {
                "cap": "2000000",
                "hitRate": null,
                "rtp": null,
                "exacts": [
                    { "payout": "0", "probability": { "numerator": "919609", "denominator": "1153984" } },
                    { "payout": "2000000", "probability": { "numerator": "234375", "denominator": "1153984" } }
                ],
                "ranges": []
            }
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{feas}");
    assert_eq!(feas["identity"]["roundVersion"], 2);
    assert_eq!(feas["support"]["method"], "round-counter");
    assert_eq!(feas["support"]["combinations"], "16");
    assert!(feas["roundCounter"].is_object());
    assert!(feas["assessment"]["allocation"].is_null());
    assert_eq!(feas["assessment"]["blockers"].as_array().unwrap().len(), 0);

    // 2b. Attempting to reweight payouts is blocked with reweighting-disabled!
    let (status, reweight) = post_json(
        site.router(),
        FEASIBILITY_PATH,
        &cookie,
        json!({
            "draft": mbbb,
            "plan": {
                "cap": "2000000",
                "hitRate": null,
                "rtp": null,
                "exacts": [
                    { "payout": "0", "probability": { "numerator": "1", "denominator": "2" } },
                    { "payout": "2000000", "probability": { "numerator": "1", "denominator": "2" } }
                ],
                "ranges": []
            }
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{reweight}");
    let blockers = reweight["assessment"]["blockers"].as_array().unwrap();
    assert!(
        blockers.iter().any(|b| b["code"] == "reweighting-disabled"),
        "expected reweighting-disabled blocker, got {blockers:?}"
    );

    // 3. Exact-payouts API path returns exact stationary shares (NOT summed counts / 16)!
    let (status, exact) = post_json(
        site.router(),
        FEASIBILITY_PATH,
        &cookie,
        json!({
            "draft": mbbb,
            "checkExactPayouts": true,
            "plan": {
                "cap": "2000000",
                "hitRate": null,
                "rtp": null,
                "exacts": [
                    { "payout": "2000000", "probability": { "numerator": "234375", "denominator": "1153984" } },
                    { "payout": "5000000", "probability": { "numerator": "1", "denominator": "100" } }
                ],
                "ranges": []
            }
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{exact}");
    let evidence = exact["exactPayoutEvidence"].as_array().unwrap();
    assert_eq!(evidence.len(), 2);
    assert_eq!(evidence[0]["method"], "stationary");
    assert_eq!(evidence[0]["payout"], "2000000");
    assert_eq!(evidence[0]["probability"]["numerator"], "234375");
    assert_eq!(evidence[0]["probability"]["denominator"], "1153984");
    assert_eq!(evidence[1]["method"], "impossible");
    assert_eq!(evidence[1]["payout"], "5000000");

    // 4. Approved v10 generation run -> bound package download releases exact verified bytes
    //    with real runId, resultDigest != mathHash, and packageHash!
    let mbbb_snapshot = resolve_lines(&mbbb.to_string()).unwrap();
    let mbbb_plan = json!({
        "cap": "2000000",
        "hitRate": { "numerator": "234375", "denominator": "1153984" },
        "rtp": { "numerator": "234375", "denominator": "576992" },
        "exacts": [
            { "payout": "0", "probability": { "numerator": "919609", "denominator": "1153984" } }
        ],
        "ranges": [
            {
                "lower": "1",
                "upper": "2000000",
                "probability": { "numerator": "234375", "denominator": "1153984" },
                "mean": { "numerator": "2", "denominator": "1" }
            }
        ]
    });
    let mbbb_rtp = json!({ "numerator": "234375", "denominator": "576992" });
    let mbbb_hit = json!({ "numerator": "234375", "denominator": "1153984" });

    // 4a. Mandatory Targets diversity minimum (distinctSeeds: 1000 on positive range while
    //     only retaining 2 seeds per group) MUST block run creation!
    let mut mbbb_plan_high_div = mbbb_plan.clone();
    mbbb_plan_high_div["ranges"][0]["minima"] = json!({ "distinctSeeds": 1000 });
    let (status, blocked_div) = post_json(
        site.router(),
        RUNS_PATH,
        &cookie,
        json!({
            "draft": mbbb,
            "cap": "2000000",
            "minDistinctSeedsPerGroup": 2,
            "maxSearchPerState": 5000,
            "plan": mbbb_plan_high_div,
            "expectedMathHash": mbbb_snapshot.math_hash(),
            "approvedRtp": mbbb_rtp,
            "approvedHitRate": mbbb_hit,
            "rtpTolerancePpm": 0,
            "hitTolerancePpm": 0
        }),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{blocked_div}");
    assert_eq!(blocked_div["error"]["code"], "round_counter_export_blocked");

    // 4b. Feasible plan creates a persisted approved run with distinct runId and resultDigest != mathHash.
    let (status, run_receipt) = post_json(
        site.router(),
        RUNS_PATH,
        &cookie,
        json!({
            "draft": mbbb,
            "cap": "2000000",
            "minDistinctSeedsPerGroup": 2,
            "maxSearchPerState": 5000,
            "plan": mbbb_plan,
            "expectedMathHash": mbbb_snapshot.math_hash(),
            "approvedRtp": mbbb_rtp,
            "approvedHitRate": mbbb_hit,
            "rtpTolerancePpm": 0,
            "hitTolerancePpm": 0
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{run_receipt}");
    let run_id = run_receipt["runId"].as_str().unwrap().to_owned();
    let result_digest = run_receipt["resultDigest"].as_str().unwrap().to_owned();
    let package_hash = run_receipt["packageHash"].as_str().unwrap().to_owned();
    assert!(
        run_id.starts_with("rcrun-"),
        "expected real runId, got {run_id}"
    );
    assert_ne!(
        result_digest,
        mbbb_snapshot.math_hash(),
        "resultDigest must hash generated pool evidence, not reuse mathHash"
    );

    // 4c. Download with mismatched resultDigest or unknown runId MUST be rejected!
    let (status, bad_res_digest) = post_json(
        site.router(),
        PACKAGE_PATH,
        &cookie,
        json!({
            "runId": run_id,
            "expectedMathHash": mbbb_snapshot.math_hash(),
            "expectedResultDigest": "0".repeat(64),
            "expectedPackageHash": package_hash,
            "cap": "2000000",
            "minDistinctSeedsPerGroup": 2,
            "plan": mbbb_plan
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{bad_res_digest}");
    assert_eq!(bad_res_digest["error"]["code"], "stale_revision_state");

    let (status, missing_run) = post_json(
        site.router(),
        PACKAGE_PATH,
        &cookie,
        json!({
            "runId": "rcrun-00000000000000000000000000000000",
            "expectedMathHash": mbbb_snapshot.math_hash(),
            "expectedResultDigest": result_digest,
            "expectedPackageHash": package_hash,
            "cap": "2000000",
            "minDistinctSeedsPerGroup": 2,
            "plan": mbbb_plan
        }),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{missing_run}");

    // 4d. Download bound to approved runId/resultDigest/packageHash releases the exact verified bytes!
    let (status, tar_bytes) = post_bytes(
        site.router(),
        PACKAGE_PATH,
        &cookie,
        json!({
            "runId": run_id,
            "expectedMathHash": mbbb_snapshot.math_hash(),
            "expectedResultDigest": result_digest,
            "expectedPackageHash": package_hash,
            "cap": "2000000",
            "minDistinctSeedsPerGroup": 2,
            "plan": mbbb_plan
        }),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::OK,
        "unexpected package error: {}",
        String::from_utf8_lossy(&tar_bytes)
    );
    let verified = read_round_counter_package(tar_bytes.as_slice(), None).unwrap();
    assert_eq!(verified.origin.run_id, run_id);
    assert_eq!(verified.origin.result_digest, result_digest);
    assert_eq!(verified.package_hash, package_hash);
    assert_eq!(verified.state_table.states.len(), 7);
    assert!(verified.pool.len() >= 14);

    // 5. v10 run creation blocks when cap < maxCombinedAward (2x cap on 12x fixture),
    //    unbounded/impossible settings, missing plan, or infeasible/reweighting Targets!
    let draft_snapshot = resolve_lines(&draft.to_string()).unwrap();
    let draft_rtp = analysis["stationaryRtp"].clone();
    let draft_hit = analysis["stationaryHitRate"].clone();
    let (status, blocked_cap) = post_json(
        site.router(),
        RUNS_PATH,
        &cookie,
        json!({
            "draft": draft,
            "cap": "2000000",
            "minDistinctSeedsPerGroup": 2,
            "maxSearchPerState": 5000,
            "plan": mbbb_plan,
            "expectedMathHash": draft_snapshot.math_hash(),
            "approvedRtp": draft_rtp,
            "approvedHitRate": draft_hit
        }),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{blocked_cap}");
    assert_eq!(blocked_cap["error"]["code"], "round_counter_export_blocked");

    let (status, blocked_missing_plan) = post_json(
        site.router(),
        RUNS_PATH,
        &cookie,
        json!({
            "draft": mbbb,
            "cap": "2000000",
            "minDistinctSeedsPerGroup": 2,
            "maxSearchPerState": 5000,
            "expectedMathHash": mbbb_snapshot.math_hash(),
            "approvedRtp": mbbb_rtp,
            "approvedHitRate": mbbb_hit
        }),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "{blocked_missing_plan}"
    );

    let (status, blocked_reweight_plan) = post_json(
        site.router(),
        RUNS_PATH,
        &cookie,
        json!({
            "draft": mbbb,
            "cap": "2000000",
            "minDistinctSeedsPerGroup": 2,
            "maxSearchPerState": 5000,
            "plan": {
                "cap": "2000000",
                "hitRate": null,
                "rtp": null,
                "exacts": [
                    { "payout": "0", "probability": { "numerator": "1", "denominator": "2" } },
                    { "payout": "2000000", "probability": { "numerator": "1", "denominator": "2" } }
                ],
                "ranges": []
            },
            "expectedMathHash": mbbb_snapshot.math_hash(),
            "approvedRtp": mbbb_rtp,
            "approvedHitRate": mbbb_hit
        }),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "{blocked_reweight_plan}"
    );
    assert_eq!(
        blocked_reweight_plan["error"]["code"],
        "round_counter_export_blocked"
    );

    let (status, blocked_huge) = post_json(
        site.router(),
        RUNS_PATH,
        &cookie,
        json!({
            "draft": mbbb,
            "cap": "2000000",
            "minDistinctSeedsPerGroup": 1_000_000,
            "maxSearchPerState": 5000,
            "plan": mbbb_plan,
            "expectedMathHash": mbbb_snapshot.math_hash(),
            "approvedRtp": mbbb_rtp,
            "approvedHitRate": mbbb_hit
        }),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{blocked_huge}");
    assert_eq!(
        blocked_huge["error"]["code"],
        "round_counter_export_blocked"
    );

    // 6. v10 run creation enforces approved mathHash and RTP tolerance.
    let (status, bad_hash) = post_json(
        site.router(),
        RUNS_PATH,
        &cookie,
        json!({
            "draft": mbbb,
            "cap": "2000000",
            "minDistinctSeedsPerGroup": 2,
            "maxSearchPerState": 5000,
            "plan": mbbb_plan,
            "expectedMathHash": "0".repeat(64),
            "approvedRtp": mbbb_rtp,
            "approvedHitRate": mbbb_hit
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{bad_hash}");
    assert_eq!(bad_hash["error"]["code"], "stale_revision_state");

    let (status, bad_tol) = post_json(
        site.router(),
        RUNS_PATH,
        &cookie,
        json!({
            "draft": mbbb,
            "cap": "2000000",
            "minDistinctSeedsPerGroup": 2,
            "maxSearchPerState": 5000,
            "plan": mbbb_plan,
            "expectedMathHash": mbbb_snapshot.math_hash(),
            "approvedRtp": { "numerator": "99", "denominator": "100" },
            "approvedHitRate": mbbb_hit,
            "rtpTolerancePpm": 100
        }),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{bad_tol}");
    assert_eq!(bad_tol["error"]["code"], "round_counter_export_blocked");

    // 7. counter-spin rejects explicit maximumReturnPolicy that disagrees with draft.
    let (status, bad_policy) = post_json(
        site.router(),
        COUNTER_SPIN_PATH,
        &cookie,
        json!({
            "roundId": "bad-policy-1",
            "draft": mbbb,
            "revisionKey": format!("pol:{}", mbbb_snapshot.math_hash()),
            "stakeMicros": "1000000",
            "expectedEntryCounter": 0,
            "sessionSeed": vec![1_u8; 32],
            "spinIndex": 0,
            "rules": { "stepLimit": 16, "cap": "2000000" },
            "policy": { "version": 1, "kind": "capped-continuation" }
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{bad_policy}");
    assert_eq!(bad_policy["error"]["code"], "stale_revision_state");
}

#[tokio::test]
async fn optimizer_job_reports_exact_stationary_metrics_for_27_and_over_4096_stops() {
    let site = site();
    let cookie = sign_in(site.router(), common::MEMBER, PASSWORD).await;
    let (stop, shutdown) = tokio::sync::oneshot::channel();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let server = tokio::spawn(emotiona_api::serve(
        listener,
        site.config(),
        async move {
            let _ = shutdown.await;
        },
        std::time::Duration::from_secs(2),
    ));

    let cases: [(&str, &str, Vec<Vec<&str>>, u64); 2] = [
        (
            "20000000000000000000000000000027",
            "rc-opt-27",
            vec![
                vec!["M", "A", "B"],
                vec!["M", "A", "B"],
                vec!["M", "A", "B"],
                vec!["B"],
                vec!["B"],
            ],
            27,
        ),
        (
            "20000000000000000000000000006561",
            "rc-opt-6561",
            vec![
                vec!["M", "A", "B", "A", "B", "A", "B", "A", "B"],
                vec!["M", "A", "B", "A", "B", "A", "B", "A", "B"],
                vec!["M", "A", "B", "A", "B", "A", "B", "A", "B"],
                vec!["M", "A", "B", "A", "B", "A", "B", "A", "B"],
                vec!["B"],
            ],
            6_561,
        ),
    ];

    for (job_id, name, strips, expected_stops) in cases {
        let mut draft = counter_draft();
        draft["id"] = json!(name);
        draft["modes"][0]["strips"] = json!(strips);
        let (status, created) = post_json(
            site.router(),
            "/api/generation/jobs",
            &cookie,
            json!({
                "version": 1,
                "id": job_id,
                "owner": common::MEMBER,
                "ephemeral": true,
                "driver": "lines-optimizer-v2",
                "draft": draft,
                "settings": {
                    "config": {
                        "preset": "custom",
                        "generations": 1,
                        "populationSize": 4,
                        "trainingRounds": 32,
                        "holdoutRounds": 256,
                        "holdoutTopK": 2
                    },
                    "maxSeconds": 30,
                    "sampleSeed": vec![7_u8; 32],
                    "cap": "20000000",
                    "targetRtp": "960000",
                    "priority": { "rtp": 100, "hit": 0, "edits": 0, "diversity": 0 },
                    "awards": [
                        { "symbolId": "A", "count": 3, "min": "5000000", "max": "15000000", "increment": "1000000" }
                    ]
                }
            }),
        )
        .await;
        assert_eq!(status, StatusCode::ACCEPTED, "{name}: {created}");

        // Poll progress until result is ready.
        let mut final_progress = Value::Null;
        for _ in 0..150 {
            let response = signed_in(site.router(), &cookie)
                .oneshot(
                    same_origin("GET", &format!("/api/generation/jobs/{job_id}/progress"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            let bytes = to_bytes(response.into_body(), 1 << 23).await.unwrap();
            final_progress = serde_json::from_slice(&bytes).unwrap();
            if final_progress["state"] == "succeeded" || final_progress["state"] == "failed" {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        assert_eq!(
            final_progress["state"], "succeeded",
            "{name}: {final_progress}"
        );
        assert_eq!(final_progress["method"], "exact", "{name}");
        assert_eq!(final_progress["trainingRounds"], expected_stops, "{name}");
        assert_eq!(
            final_progress["baselineTrainingMetrics"]["rounds"], expected_stops,
            "{name}"
        );
        assert!(
            final_progress["baselineTrainingMetrics"]["exactRtp"]["numerator"].is_string(),
            "{name}: {final_progress}"
        );

        let response = signed_in(site.router(), &cookie)
            .oneshot(
                same_origin("GET", &format!("/api/generation/jobs/{job_id}/result"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = to_bytes(response.into_body(), 1 << 23).await.unwrap();
        let result: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(result["method"], "exact", "{name}");
        assert_eq!(result["trainingRounds"], expected_stops, "{name}");
        assert_eq!(
            result["baselineMetrics"]["rounds"], expected_stops,
            "{name}"
        );
        assert!(result["baselineMetrics"]["exactRtp"]["numerator"].is_string());
        assert!(result["baselineMetrics"]["exactHitRate"]["numerator"].is_string());
    }

    let _ = stop.send(());
    assert!(server.await.unwrap().unwrap());
}

#[tokio::test]
async fn targets_diversity_counts_replay_identities_separately_over_positive_stationary_support() {
    let site = site();
    let cookie = sign_in(site.router(), common::MEMBER, PASSWORD).await;

    // 27-stop hand fixture: reel 0 is [M, M, B], reels 1 & 2 are [B, B, B], reels 3 & 4 are [B].
    // Every stop has visible=2 -> reachable states are {0, 2, 4, 6} (stationary weight 1/4 each).
    // States 1, 3, 5 are UNREACHABLE (stationary weight 0).
    // Entry 6 always converts (6+2=8 >= 7 -> exit 0) and pays 2x (crossing-prize on W).
    // Across all 27 stop tuples, there are ONLY 3 distinct visible grids (the 3 rotations of reel 0)
    // because reels 1 and 2 always show [B, B, B].
    let mut draft = counter_draft();
    draft["id"] = json!("rc-diversity-27");
    draft["modes"][0]["strips"] = json!([
        ["M", "M", "B"],
        ["B", "B", "B"],
        ["B", "B", "B"],
        ["B"],
        ["B"]
    ]);
    draft["modes"][0]["awards"] = json!([]);

    let snapshot = resolve_lines(&draft.to_string()).unwrap();

    // Case A: 5 distinct seeds per group (zero seed prefix) produce 5 distinct stop tuples at entry 6,
    // but AT MOST 3 distinct grids (only 2 for zero prefix). A 4-grid minimum MUST reject!
    let plan_four_grids = json!({
        "cap": "2000000",
        "hitRate": null,
        "rtp": null,
        "exacts": [
            { "payout": "0", "probability": { "numerator": "3", "denominator": "4" } },
            {
                "payout": "2000000",
                "probability": { "numerator": "1", "denominator": "4" },
                "minima": { "grids": 4 }
            }
        ],
        "ranges": []
    });
    let (status, body) = post_json(
        site.router(),
        RUNS_PATH,
        &cookie,
        json!({
            "draft": draft,
            "cap": "2000000",
            "minDistinctSeedsPerGroup": 5,
            "seedPrefix": vec![0_u8; 24],
            "plan": plan_four_grids,
            "expectedMathHash": snapshot.math_hash(),
            "approvedRtp": { "numerator": "1", "denominator": "2" },
            "approvedHitRate": { "numerator": "1", "denominator": "4" },
            "rtpTolerancePpm": 0,
            "hitTolerancePpm": 0,
            "maxSearchPerState": 4096
        }),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "4-grid minimum must reject when 5 stop tuples yield <=3 grids: {body}"
    );
    assert_eq!(
        body["error"]["code"], "round_counter_export_blocked",
        "{body}"
    );

    // Case B: 1 seed per group -> reachable entry 6 has ONLY 1 seed (unreachable entry 5 also has 1 seed
    // paying 2x, but stationary weight = 0!). distinctSeeds: 2 at 2x MUST reject!
    let plan_two_seeds = json!({
        "cap": "2000000",
        "hitRate": null,
        "rtp": null,
        "exacts": [
            { "payout": "0", "probability": { "numerator": "3", "denominator": "4" } },
            {
                "payout": "2000000",
                "probability": { "numerator": "1", "denominator": "4" },
                "minima": { "distinctSeeds": 2 }
            }
        ],
        "ranges": []
    });
    let (status, body) = post_json(
        site.router(),
        RUNS_PATH,
        &cookie,
        json!({
            "draft": draft,
            "cap": "2000000",
            "minDistinctSeedsPerGroup": 1,
            "seedPrefix": vec![0_u8; 24],
            "plan": plan_two_seeds,
            "expectedMathHash": snapshot.math_hash(),
            "approvedRtp": { "numerator": "1", "denominator": "2" },
            "approvedHitRate": { "numerator": "1", "denominator": "4" },
            "rtpTolerancePpm": 0,
            "hitTolerancePpm": 0,
            "maxSearchPerState": 4096
        }),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "distinctSeeds: 2 must not count unreachable entry 5 (stationary weight 0): {body}"
    );
    assert_eq!(
        body["error"]["code"], "round_counter_export_blocked",
        "{body}"
    );

    // Case C: 5 seeds per group at entry 6 produce 2 distinct grids/patterns/experiences, so minima=2 passes.
    let plan_two_grids = json!({
        "cap": "2000000",
        "hitRate": null,
        "rtp": null,
        "exacts": [
            { "payout": "0", "probability": { "numerator": "3", "denominator": "4" } },
            {
                "payout": "2000000",
                "probability": { "numerator": "1", "denominator": "4" },
                "minima": { "distinctSeeds": 5, "grids": 2, "patterns": 2, "experiences": 2 }
            }
        ],
        "ranges": []
    });
    let (status, body) = post_json(
        site.router(),
        RUNS_PATH,
        &cookie,
        json!({
            "draft": draft,
            "cap": "2000000",
            "minDistinctSeedsPerGroup": 5,
            "seedPrefix": vec![0_u8; 24],
            "plan": plan_two_grids,
            "expectedMathHash": snapshot.math_hash(),
            "approvedRtp": { "numerator": "1", "denominator": "2" },
            "approvedHitRate": { "numerator": "1", "denominator": "4" },
            "rtpTolerancePpm": 0,
            "hitTolerancePpm": 0,
            "maxSearchPerState": 4096
        }),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::OK,
        "feasible 2-grid diversity passes: {body}"
    );

    // Case D: Grids vs patterns separation!
    // Strips [M,M,M] / [A,B,B] / [B] / [B] / [B] -> visible=3 on every stop -> states {0, 3, 6}
    // (stationary weight 1/3 each, hitRate 1/3, RTP 2/3).
    // At entry 6, reel 0 ALWAYS converts [M,M,M] -> [W,W,W] so EVERY retained 2x round has the
    // EXACT SAME 1 winning pattern, while reel 1 ([A,B,B]) produces 3 distinct grids!
    // Therefore grids: 2 MUST PASS while patterns: 2 MUST REJECT!
    let mut sep_draft = counter_draft();
    sep_draft["id"] = json!("rc-diversity-grid-vs-pattern");
    sep_draft["modes"][0]["strips"] =
        json!([["M", "M", "M"], ["A", "B", "B"], ["B"], ["B"], ["B"]]);
    sep_draft["modes"][0]["awards"] = json!([]);
    let sep_snapshot = resolve_lines(&sep_draft.to_string()).unwrap();

    let sep_plan_grids_2 = json!({
        "cap": "2000000",
        "hitRate": null,
        "rtp": null,
        "exacts": [
            { "payout": "0", "probability": { "numerator": "2", "denominator": "3" } },
            {
                "payout": "2000000",
                "probability": { "numerator": "1", "denominator": "3" },
                "minima": { "grids": 2, "patterns": 1, "experiences": 2 }
            }
        ],
        "ranges": []
    });
    let (status, body) = post_json(
        site.router(),
        RUNS_PATH,
        &cookie,
        json!({
            "draft": sep_draft,
            "cap": "2000000",
            "minDistinctSeedsPerGroup": 6,
            "seedPrefix": vec![0_u8; 24],
            "plan": sep_plan_grids_2,
            "expectedMathHash": sep_snapshot.math_hash(),
            "approvedRtp": { "numerator": "2", "denominator": "3" },
            "approvedHitRate": { "numerator": "1", "denominator": "3" },
            "rtpTolerancePpm": 0,
            "hitTolerancePpm": 0,
            "maxSearchPerState": 4096
        }),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::OK,
        "2 distinct grids with 1 pattern passes: {body}"
    );

    let mut sep_plan_patterns_2 = sep_plan_grids_2.clone();
    sep_plan_patterns_2["exacts"][1]["minima"] = json!({ "grids": 2, "patterns": 2 });
    let (status, body) = post_json(
        site.router(),
        RUNS_PATH,
        &cookie,
        json!({
            "draft": sep_draft,
            "cap": "2000000",
            "minDistinctSeedsPerGroup": 6,
            "seedPrefix": vec![0_u8; 24],
            "plan": sep_plan_patterns_2,
            "expectedMathHash": sep_snapshot.math_hash(),
            "approvedRtp": { "numerator": "2", "denominator": "3" },
            "approvedHitRate": { "numerator": "1", "denominator": "3" },
            "rtpTolerancePpm": 0,
            "hitTolerancePpm": 0,
            "maxSearchPerState": 4096
        }),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "patterns: 2 must reject when 2+ distinct grids share only 1 winning pattern: {body}"
    );
    assert_eq!(
        body["error"]["code"], "round_counter_export_blocked",
        "{body}"
    );
}

/// A run request for the counter game with `copies` more `B` stops on each of the
/// first three reels, where only one stop combination per `copies + 1` cubed pays
/// the full line. Targets match the exact stationary analysis.
async fn rare_line_run(site: &common::TestSite, cookie: &str, copies: usize) -> Value {
    let mut draft = counter_draft();
    let reel = |symbol: &str| {
        let mut strip = vec!["B".to_owned(); copies + 1];
        strip[0] = symbol.to_owned();
        strip
    };
    draft["modes"][0]["strips"] = json!([reel("M"), reel("M"), reel("A"), ["B"], ["B"]]);
    let (status, analysis) = post_json(
        site.router(),
        ANALYSIS_PATH,
        cookie,
        json!({ "draft": draft }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{analysis}");
    let share = |value: &Value| {
        let part = |key: &str| value[key].as_str().unwrap().parse::<BigUint>().unwrap();
        BigRational::new(part("numerator").into(), part("denominator").into())
    };
    let wire = |value: BigRational| {
        json!({
            "numerator": value.numer().to_string(),
            "denominator": value.denom().to_string()
        })
    };
    let hit = share(&analysis["stationaryHitRate"]);
    let rtp = share(&analysis["stationaryRtp"]);
    let one = BigRational::from_integer(1.into());
    json!({
        "draft": draft,
        "cap": "12000000",
        "minDistinctSeedsPerGroup": 2,
        "seedPrefix": vec![7_u8; 24],
        "plan": {
            "cap": "12000000",
            "hitRate": wire(hit.clone()),
            "rtp": wire(rtp.clone()),
            "exacts": [{ "payout": "0", "probability": wire(one - &hit) }],
            "ranges": [{
                "lower": "1",
                "upper": "12000000",
                "probability": wire(hit.clone()),
                "mean": wire(&rtp / &hit)
            }]
        },
        "expectedMathHash": resolve_lines(&draft.to_string()).unwrap().math_hash(),
        "approvedRtp": wire(rtp),
        "approvedHitRate": wire(hit)
    })
}

#[tokio::test]
async fn an_omitted_search_budget_covers_what_fifty_thousand_attempts_miss() {
    let site = site();
    let cookie = site.sign_in().await;
    let mut body = rare_line_run(&site, &cookie, 49).await;

    body["maxSearchPerState"] = json!(50_000);
    let (status, short) = post_json(site.router(), RUNS_PATH, &cookie, body.clone()).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{short}");
    let message = short["error"]["message"].as_str().unwrap();
    assert!(message.contains("after 50000 attempts"), "{message}");
    assert!(message.ends_with("Nothing was changed."), "{message}");

    body.as_object_mut().unwrap().remove("maxSearchPerState");
    let (status, covered) = post_json(site.router(), RUNS_PATH, &cookie, body).await;
    assert_eq!(status, StatusCode::OK, "{covered}");
}

const CANCEL_PATH: &str = "/api/studio/round-counter/runs/cancel";

fn stored_runs(site: &common::TestSite) -> u32 {
    rusqlite::Connection::open(site.root.path().join("data/accounts.sqlite3"))
        .unwrap()
        .query_row("SELECT COUNT(*) FROM round_counter_runs", [], |row| {
            row.get(0)
        })
        .unwrap()
}

async fn send(address: SocketAddr, path: &str, cookie: &str, body: &str) -> TcpStream {
    let mut client = TcpStream::connect(address).await.unwrap();
    client
        .write_all(
            format!(
                "POST {path} HTTP/1.1\r\nHost: localhost\r\nOrigin: http://localhost\r\n\
                 Cookie: {cookie}\r\nContent-Type: application/json\r\nConnection: close\r\n\
                 Content-Length: {}\r\n\r\n{body}",
                body.len()
            )
            .as_bytes(),
        )
        .await
        .unwrap();
    client
}

async fn answer(mut client: TcpStream) -> String {
    let mut response = String::new();
    tokio::time::timeout(
        Duration::from_secs(30),
        client.read_to_string(&mut response),
    )
    .await
    .expect("no answer")
    .unwrap();
    response
}

/// A served site with one run slot, whose run is held once it has that slot.
struct HeldRun {
    address: SocketAddr,
    run_limit: Arc<Semaphore>,
    release: mpsc::Sender<()>,
    server: tokio::task::JoinHandle<std::io::Result<bool>>,
    client: TcpStream,
}

impl HeldRun {
    async fn start(site: &common::TestSite, cookie: &str, body: &Value) -> Self {
        let (entered, entry) = mpsc::channel();
        let (release, released) = mpsc::channel::<()>();
        let released = Mutex::new(released);
        let run_limit = Arc::new(Semaphore::new(1));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(serve(
            listener,
            Config {
                run_limit: run_limit.clone(),
                run_gate: Some(RunGate::new(move || {
                    let _ = entered.send(());
                    let _ = released
                        .lock()
                        .unwrap()
                        .recv_timeout(Duration::from_secs(30));
                })),
                ..Config::new(site.auth.clone())
            },
            std::future::pending(),
            Duration::ZERO,
        ));
        let client = send(address, RUNS_PATH, cookie, &body.to_string()).await;
        tokio::task::spawn_blocking(move || entry.recv_timeout(Duration::from_secs(10)))
            .await
            .unwrap()
            .expect("the run never reached the gate");
        Self {
            address,
            run_limit,
            release,
            server,
            client,
        }
    }
}

async fn slot_returns(run_limit: &Semaphore) {
    let _slot = tokio::time::timeout(Duration::from_secs(30), run_limit.acquire())
        .await
        .expect("the run never returned its slot")
        .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_run_whose_client_has_gone_stops_and_stores_nothing() {
    let site = site();
    let cookie = site.sign_in().await;
    let body = rare_line_run(&site, &cookie, 7).await;

    // The same request is stored when its client stays.
    for (client_stays, expected) in [(true, 1), (false, 1)] {
        let run = HeldRun::start(&site, &cookie, &body).await;
        let kept = client_stays.then_some(run.client);
        // The run is held at the gate while the server notices a closed socket.
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert!(
            run.run_limit.try_acquire().is_err(),
            "the slot is still held"
        );
        run.release.send(()).unwrap();
        slot_returns(&run.run_limit).await;
        assert_eq!(stored_runs(&site), expected, "client stays: {client_stays}");
        drop(kept);
        run.server.abort();
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_cancel_by_its_owner_stops_a_run_whose_connection_stays_open() {
    let site = site();
    let cookie = site.sign_in().await;
    site.auth.create_member("other", PASSWORD).unwrap();
    let other = sign_in(site.router(), "other", PASSWORD).await;
    let mut body = rare_line_run(&site, &cookie, 7).await;

    for (id, canceller, outcome, status, expected) in [
        ("search-a", &other, "unknown", "200 OK", 1),
        (
            "search-b",
            &cookie,
            "stopped",
            "422 Unprocessable Entity",
            1,
        ),
    ] {
        body["searchId"] = json!(id);
        let run = HeldRun::start(&site, &cookie, &body).await;
        // The only run slot is taken, and cancelling needs none.
        let cancel = send(
            run.address,
            CANCEL_PATH,
            canceller,
            &json!({ "searchId": id }).to_string(),
        )
        .await;
        let cancel = answer(cancel).await;
        let acknowledged = json!({ "outcome": outcome }).to_string();
        assert!(cancel.ends_with(&acknowledged), "{cancel}");
        assert!(
            run.run_limit.try_acquire().is_err(),
            "the slot is still held"
        );
        run.release.send(()).unwrap();
        slot_returns(&run.run_limit).await;
        let response = answer(run.client).await;
        assert!(response.contains(status), "{response}");
        assert_eq!(stored_runs(&site), expected, "{id}");
        run.server.abort();
    }
}

#[tokio::test]
async fn a_search_id_orders_early_late_and_repeated_cancels() {
    let site = site();
    let cookie = site.sign_in().await;
    let router = site.router();
    let mut body = rare_line_run(&site, &cookie, 7).await;
    let cancel = async |id: &str| {
        post_json(
            router.clone(),
            CANCEL_PATH,
            &cookie,
            json!({ "searchId": id }),
        )
        .await
    };
    let mut run = async |id: &str, budget: u32| {
        body["searchId"] = json!(id);
        body["maxSearchPerState"] = json!(budget);
        post_json(router.clone(), RUNS_PATH, &cookie, body.clone()).await
    };
    let stopped = (StatusCode::OK, json!({ "outcome": "stopped" }));
    let saved = (StatusCode::OK, json!({ "outcome": "saved" }));
    let unknown = (StatusCode::OK, json!({ "outcome": "unknown" }));

    // Before its run arrives, no cancel can say what became of it.
    assert_eq!(cancel("early").await, unknown);
    assert_eq!(cancel("early").await, unknown);
    let (status, refused) = run("early", 100_000).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{refused}");
    assert_eq!(
        refused["error"]["message"],
        "Generation was cancelled. Nothing was changed."
    );
    assert_eq!(stored_runs(&site), 0);
    // The refused run is now known.
    assert_eq!(cancel("early").await, stopped);

    // After a run that stored nothing.
    let (status, short) = run("short", 10).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{short}");
    assert_eq!(cancel("short").await, stopped);

    // After a run that was stored.
    let (status, made) = run("late", 100_000).await;
    assert_eq!(status, StatusCode::OK, "{made}");
    assert_eq!(cancel("late").await, saved);
    assert_eq!(cancel("late").await, saved);
    let (status, again) = run("late", 100_000).await;
    assert_eq!(status, StatusCode::CONFLICT, "{again}");
    assert_eq!(stored_runs(&site), 1);
    // A restarted service has no history, so it claims nothing about the run.
    let restarted = post_json(
        site.router(),
        CANCEL_PATH,
        &cookie,
        json!({ "searchId": "late" }),
    )
    .await;
    assert_eq!(restarted, unknown);

    for invalid in ["", "two words", &"x".repeat(65)] {
        assert_eq!(cancel(invalid).await.0, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            run(invalid, 100_000).await.0,
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }
    let unsigned = router
        .clone()
        .oneshot(
            same_origin("POST", CANCEL_PATH)
                .body(Body::from(r#"{"searchId":"late"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unsigned.status(), StatusCode::UNAUTHORIZED);
}
