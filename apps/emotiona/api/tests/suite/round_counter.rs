use crate::common;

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

    // 4. v10 package export produces verifiable archive bytes.
    let (status, tar_bytes) = post_bytes(
        site.router(),
        PACKAGE_PATH,
        &cookie,
        json!({
            "draft": draft,
            "cap": "12000000",
            "minDistinctSeedsPerGroup": 2,
            "maxSearchPerState": 5000
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let verified = read_round_counter_package(tar_bytes.as_slice(), None).unwrap();
    assert_eq!(verified.state_table.states.len(), 7);
    assert!(verified.pool.len() >= 14);

    // 5. v10 package export blocks when cap < maxCombinedAward or unbounded/impossible settings!
    let (status, blocked_cap) = post_json(
        site.router(),
        PACKAGE_PATH,
        &cookie,
        json!({
            "draft": draft,
            "cap": "2000000",
            "minDistinctSeedsPerGroup": 2,
            "maxSearchPerState": 5000
        }),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{blocked_cap}");
    assert_eq!(blocked_cap["error"]["code"], "round_counter_export_blocked");

    let (status, blocked_huge) = post_json(
        site.router(),
        PACKAGE_PATH,
        &cookie,
        json!({
            "draft": draft,
            "cap": "12000000",
            "minDistinctSeedsPerGroup": 1_000_000,
            "maxSearchPerState": 5000
        }),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{blocked_huge}");
    assert_eq!(
        blocked_huge["error"]["code"],
        "round_counter_export_blocked"
    );
}
