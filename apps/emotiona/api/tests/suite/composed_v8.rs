use crate::common;

use std::{collections::BTreeSet, time::Duration};

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{StatusCode, header::ETAG},
    response::Response,
};
use common::{MEMBER, same_origin, site};
use emotiona_contract::{
    Amount, composed::MAX_STEPS_V8, resolution::resolve_lines, round::play_resolved_round,
};
use emotiona_export::{EventCapability, Kind, read_run_package};
use serde_json::{Value, json};
use tokio::{net::TcpListener, sync::oneshot};
use tower::ServiceExt as _;

async fn call(router: &Router, method: &str, path: &str, value: Value) -> Response {
    router
        .clone()
        .oneshot(
            same_origin(method, path)
                .body(Body::from(value.to_string()))
                .unwrap(),
        )
        .await
        .unwrap()
}

async fn json_reply(response: Response) -> (StatusCode, Value) {
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 8 * 1024 * 1024)
        .await
        .unwrap();
    (status, serde_json::from_slice(&bytes).unwrap())
}

fn hold_spin_v8_draft() -> Value {
    json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "v8-api-hold-spin",
        "modeId": "base",
        "dimensions": { "reels": 4, "rows": 2 },
        "modes": [
            {
                "id": "base",
                "symbols": ["A", "COIN"],
                "independentWeights": [["A", 2], ["COIN", 3]],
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
                "independentWeights": [["A", 3], ["COIN", 7]],
                "awards": [
                    { "symbolId": "A", "count": 3, "amount": ["5"], "quantize": "exact" }
                ],
                "gridEffects": {
                    "repeat": "none",
                    "limit": 0,
                    "actions": [{
                        "id": "lock-coins",
                        "kind": "lock",
                        "scope": "feature",
                        "select": { "kind": "symbol", "id": "COIN" },
                        "values": [["2000000", 1]]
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
    })
}

#[tokio::test]
async fn v8_studio_endpoints_support_mode_scenarios_step_limits_and_playtest() {
    let site = site();
    let router = site.signed_in_router().await;
    let draft = hold_spin_v8_draft();

    // 1. /api/studio/lines-scenario with variable 4x2 dimensions and modeId override
    let grid = json!([
        ["A", "COIN"],
        ["A", "COIN"],
        ["A", "COIN"],
        ["COIN", "COIN"]
    ]);
    let (status, base_scenario) = json_reply(
        call(
            &router,
            "POST",
            "/api/studio/lines-scenario",
            json!({ "draft": draft, "columns": grid }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{base_scenario}");
    assert_eq!(base_scenario["total"], "1000000");

    let (status, feature_scenario) = json_reply(
        call(
            &router,
            "POST",
            "/api/studio/lines-scenario",
            json!({ "draft": draft, "columns": grid, "modeId": "hold-spin" }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{feature_scenario}");
    assert_eq!(feature_scenario["total"], "5000000");

    let (status, unknown_mode) = json_reply(
        call(
            &router,
            "POST",
            "/api/studio/lines-scenario",
            json!({ "draft": draft, "columns": grid, "modeId": "missing-mode" }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{unknown_mode}");
    assert_eq!(unknown_mode["error"]["path"], "/modeId");

    // 2. /api/studio/seeded-round accepts 16_384 steps and rejects 16_385
    let seed = vec![0u8; 32];
    let (status, round) = json_reply(
        call(
            &router,
            "POST",
            "/api/studio/seeded-round",
            json!({
                "draft": draft,
                "seed": seed,
                "rules": { "stepLimit": MAX_STEPS_V8, "cap": null }
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{round}");
    assert_eq!(round["evaluatorVersion"], 8);
    assert_eq!(round["dimensions"], json!({ "reels": 4, "rows": 2 }));
    assert_eq!(round["rules"]["stepLimit"], MAX_STEPS_V8);

    let (status, bad_steps) = json_reply(
        call(
            &router,
            "POST",
            "/api/studio/seeded-round",
            json!({
                "draft": draft,
                "seed": seed,
                "rules": { "stepLimit": MAX_STEPS_V8 + 1, "cap": null }
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{bad_steps}");
    assert_eq!(bad_steps["error"]["code"], "invalid_round_rules");

    // 3. /api/studio/feature-test supports v8 forced Hold & Spin full grid
    let (status, forced) = json_reply(
        call(
            &router,
            "POST",
            "/api/studio/feature-test",
            json!({
                "draft": draft,
                "seed": seed,
                "rules": { "stepLimit": MAX_STEPS_V8, "cap": null },
                "includeExecutionEvidence": true,
                "forceEnterFeatures": ["hold-spin"],
                "forceHoldSpinFullGrid": true
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{forced}");
    assert_eq!(forced["kind"], "forced-composed");
    let events = forced["events"].as_array().unwrap();
    assert!(events.iter().any(|event| {
        event["payload"]["kind"] == "award-applied"
            && event["payload"]["id"]
                .as_str()
                .is_some_and(|id| id.ends_with("-full-grid"))
    }));

    // 4. /api/studio/lines-feasibility works for v8 multi-spin and base-only with 16_384 stepLimit
    let (status, feasibility) = json_reply(
        call(
            &router,
            "POST",
            "/api/studio/lines-feasibility",
            json!({
                "draft": draft,
                "plan": {
                    "cap": "50000000",
                    "exacts": [{ "payout": "0", "probability": { "numerator": "1", "denominator": "1" } }],
                    "ranges": []
                }
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{feasibility}");
    assert_eq!(feasibility["support"]["method"], "seeded");
    assert_eq!(feasibility["identity"]["evaluatorVersion"], 8);

    // 5. /api/studio/playtest/natural supports v8 with 16_384 stepLimit
    let (status, batch) = json_reply(
        call(
            &router,
            "POST",
            "/api/studio/playtest/natural",
            json!({
                "draft": draft,
                "sessionSeed": vec![7u8; 32],
                "startIndex": 0,
                "count": 3,
                "rules": { "stepLimit": MAX_STEPS_V8, "cap": null }
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{batch}");
    assert_eq!(batch["rounds"].as_array().unwrap().len(), 3);
    assert_eq!(batch["rounds"][0]["round"]["evaluatorVersion"], 8);
}

#[tokio::test]
async fn v8_generation_analysis_breakdown_sampling_playtest_and_export_round_trip() {
    let site = site();
    let owner = site.signed_in_router().await;
    let (stop, shutdown) = oneshot::channel();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let server = tokio::spawn(emotiona_api::serve(
        listener,
        site.config(),
        async move {
            let _ = shutdown.await;
        },
        Duration::from_secs(2),
    ));

    let draft = hold_spin_v8_draft();
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let cap = Amount(200_000_000);
    let prefix = [9u8; 24];
    let mut payouts = BTreeSet::new();
    for i in 0..24u64 {
        let mut seed = [0u8; 32];
        seed[..24].copy_from_slice(&prefix);
        seed[24..].copy_from_slice(&i.to_be_bytes());
        if let Ok(round) = play_resolved_round(&snapshot, seed, snapshot.default_rules(Some(cap)))
            && let Some(p) = round.allocation_payout()
        {
            payouts.insert(p);
        }
    }
    let exacts: Vec<Value> = payouts
        .iter()
        .map(|p| {
            json!({
                "payout": p.0.to_string(),
                "probability": { "numerator": "1", "denominator": payouts.len().to_string() }
            })
        })
        .collect();

    let job_id = "00000000000000000000000000000801";
    let (status, submitted) = json_reply(
        call(
            &owner,
            "POST",
            "/api/generation/jobs",
            json!({
                "version": 1,
                "driver": "lines-generation-v1",
                "id": job_id,
                "owner": MEMBER,
                "draft": draft,
                "plan": { "cap": cap.0.to_string(), "exacts": exacts, "ranges": [] },
                "settings": {
                    "seedPrefix": prefix.to_vec(),
                    "seedBudget": 24,
                    "evidenceSeeds": 24,
                    "enumerationLimit": 0,
                    "maxRetained": 24
                }
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{submitted}");

    let job_path = format!("/api/generation/jobs/{job_id}");
    let result_resp = tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            let resp = call(&owner, "GET", &format!("{job_path}/result"), Value::Null).await;
            if resp.status() == StatusCode::OK {
                break resp;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .unwrap();
    let result_digest = result_resp.headers()[ETAG]
        .to_str()
        .unwrap()
        .trim_matches('"')
        .to_owned();
    let input_resp = call(&owner, "GET", &format!("{job_path}/input"), Value::Null).await;
    assert_eq!(input_resp.status(), StatusCode::OK);
    let input_digest = input_resp.headers()[ETAG]
        .to_str()
        .unwrap()
        .trim_matches('"')
        .to_owned();

    // /analysis
    let (status, analysis) =
        json_reply(call(&owner, "GET", &format!("{job_path}/analysis"), Value::Null).await).await;
    assert_eq!(status, StatusCode::OK, "{analysis}");
    assert_eq!(analysis["distribution"]["method"], "unsupported");
    assert_eq!(analysis["distribution"]["evaluatorVersion"], 8);

    // /breakdown
    let (status, breakdown) = json_reply(
        call(
            &owner,
            "POST",
            &format!("{job_path}/breakdown"),
            json!({
                "owner": MEMBER,
                "inputDigest": input_digest,
                "resultDigest": result_digest,
                "payout": null
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{breakdown}");
    let features = breakdown["breakdown"]["features"].as_array().unwrap();
    let hs_feat = features
        .iter()
        .find(|row| row[0] == json!(["base", "hold-spin"]))
        .expect("expected hold-spin feature in breakdown");
    assert_eq!(hs_feat[1]["retriggersPerRound"]["numerator"], "0");

    // /sample (natural + final)
    for source in ["natural", "final"] {
        let (status, sample) = json_reply(
            call(
                &owner,
                "POST",
                &format!("{job_path}/sample"),
                json!({
                    "owner": MEMBER,
                    "inputDigest": input_digest,
                    "resultDigest": result_digest,
                    "source": source,
                    "seed": vec![3u8; 32],
                    "rounds": 4
                }),
            )
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{sample}");
        assert_eq!(sample["draws"].as_array().unwrap().len(), 4);
    }

    // /playtest (natural + final)
    for source in ["natural", "final"] {
        let (status, playtest) = json_reply(
            call(
                &owner,
                "POST",
                &format!("{job_path}/playtest"),
                json!({
                    "owner": MEMBER,
                    "inputDigest": input_digest,
                    "resultDigest": result_digest,
                    "source": source,
                    "sessionSeed": vec![5u8; 32],
                    "startIndex": 0,
                    "count": 2
                }),
            )
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{playtest}");
        assert_eq!(
            playtest["rounds"][0]["round"]["rules"]["stepLimit"],
            MAX_STEPS_V8
        );
    }

    // /package-readiness + /packages export & reopen
    let (status, readiness) = json_reply(
        call(
            &owner,
            "POST",
            &format!("{job_path}/package-readiness"),
            json!({
                "owner": MEMBER,
                "inputDigest": input_digest,
                "resultDigest": result_digest
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{readiness}");
    assert_eq!(readiness["verifiedBlock"], Value::Null);
    assert_eq!(
        readiness["requiredEventCapabilities"],
        json!([
            "feature-transitions",
            "scoped-variables",
            "grid-transformations",
            "locked-coins"
        ])
    );

    let pkg_id = "20000000000000000000000000000801";
    let (status, staged) = json_reply(
        call(
            &owner,
            "POST",
            &format!("{job_path}/packages"),
            json!({
                "owner": MEMBER,
                "id": pkg_id,
                "kind": Kind::Verified,
                "inputDigest": input_digest,
                "resultDigest": result_digest
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{staged}");
    let download = call(
        &owner,
        "GET",
        &format!("{job_path}/packages/{pkg_id}"),
        Value::Null,
    )
    .await;
    assert_eq!(download.status(), StatusCode::OK);
    let tar_bytes = to_bytes(download.into_body(), 4 * 1024 * 1024)
        .await
        .unwrap();
    let verified = read_run_package(tar_bytes.as_ref(), Some(0)).unwrap();
    assert_eq!(
        verified.required_event_capabilities,
        vec![
            EventCapability::FeatureTransitions,
            EventCapability::ScopedVariables,
            EventCapability::GridTransformations,
            EventCapability::LockedCoins,
        ]
    );
    assert!(verified.round.is_some());

    let _ = stop.send(());
    assert!(server.await.unwrap().unwrap());
}

#[tokio::test]
async fn v8_large_draft_above_256kib_saves_in_revisions_and_runs_studio_endpoints() {
    let site = site();
    let router = site.signed_in_router().await;

    // Build a valid v8 draft > 256 KiB and < 1 MiB.
    let strip: Vec<String> = (0..3500)
        .map(|i| {
            if i % 2 == 0 {
                "SYM_ALPHA_001".to_owned()
            } else {
                "SYM_BETA_002".to_owned()
            }
        })
        .collect();
    let strips: Vec<Vec<String>> = (0..5).map(|_| strip.clone()).collect();
    let large_draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "v8-large-api-draft",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "modes": [{
            "id": "base",
            "symbols": ["SYM_ALPHA_001", "SYM_BETA_002"],
            "strips": strips,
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
    let draft_text = large_draft.to_string();
    assert!(draft_text.len() > 256 * 1024);
    assert!(draft_text.len() < 1024 * 1024);

    // Works through /api/studio/seeded-round (> 64 KiB, < 1 MiB + 64 KiB)
    let (status, round) = json_reply(
        call(
            &router,
            "POST",
            "/api/studio/seeded-round",
            json!({
                "draft": large_draft,
                "seed": vec![0u8; 32],
                "rules": { "stepLimit": MAX_STEPS_V8, "cap": null }
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{round}");

    // Works through /api/games saveVersionedDraft (> 256 KiB definition, < 1 MiB)
    let (status, ctx) = json_reply(call(&router, "GET", "/api/games", Value::Null).await).await;
    assert_eq!(status, StatusCode::OK, "{ctx}");
    let context = ctx["context"].as_str().unwrap();

    let (status, created) = json_reply(
        call(
            &router,
            "POST",
            "/api/games",
            json!({
                "version": 1,
                "context": context,
                "operation": {
                    "type": "create",
                    "operationId": "create-large-v8",
                    "title": "Large v8 Game",
                    "visibility": "private"
                }
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{created}");
    let game_id = created["gameId"].as_str().unwrap();

    let (status, saved) = json_reply(
        call(
            &router,
            "POST",
            "/api/games",
            json!({
                "version": 1,
                "context": context,
                "operation": {
                    "type": "saveVersionedDraft",
                    "operationId": "save-large-v8",
                    "gameId": game_id,
                    "expectedDraftVersion": 0,
                    "definition": draft_text
                }
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{saved}");

    let (status, loaded) = json_reply(
        call(
            &router,
            "POST",
            "/api/games",
            json!({
                "version": 1,
                "context": context,
                "operation": {
                    "type": "versionedDraft",
                    "gameId": game_id
                }
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{loaded}");
    assert_eq!(
        loaded["definition"].as_str().unwrap().len(),
        draft_text.len()
    );
}

fn variable_grid_v8_draft(id: &str, reels: usize, rows: usize, layout: Option<Value>) -> Value {
    let strip = vec!["A", "B", "A", "B", "A", "B"];
    let strips: Vec<Vec<&str>> = (0..reels).map(|_| strip.clone()).collect();
    let line_rows: Vec<usize> = vec![0; reels];
    let mut draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": id,
        "modeId": "base",
        "dimensions": { "reels": reels, "rows": rows },
        "winRules": {
            "between": "sum",
            "stack": "highest",
            "wilds": [],
            "multipliers": [],
            "rules": [{
                "id": "paylines",
                "kind": "line",
                "direction": "left-to-right",
                "minimum": 3.min(reels),
                "priority": 10,
                "exclusive": false,
                "overlap": true,
                "within": "highest-per-path",
                "symbols": [],
                "awards": []
            }]
        },
        "features": [],
        "modes": [{
            "id": "base",
            "symbols": ["A", "B"],
            "strips": strips,
            "lines": [{ "id": "top", "rows": line_rows }],
            "awards": [
                { "symbolId": "A", "count": reels, "amount": ["4"], "quantize": "exact" }
            ]
        }]
    });
    if let Some(layout_val) = layout {
        draft["layout"] = layout_val;
    }
    draft
}

#[tokio::test]
async fn v8_non_5x3_and_staggered_layouts_work_across_studio_endpoints() {
    let site = site();
    let router = site.signed_in_router().await;

    // Malformed lines-scenario payload produces a dimension-agnostic error message
    let (status, bad_body) = json_reply(
        call(
            &router,
            "POST",
            "/api/studio/lines-scenario",
            json!({ "unexpected": true }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{bad_body}");
    let message = bad_body["error"]["message"].as_str().unwrap_or("");
    assert!(
        !message.contains("five columns of three"),
        "expected dimension-agnostic error message, got: {message}"
    );

    let cases: Vec<(&str, usize, usize, Option<Value>)> = vec![
        ("grid-3x3", 3, 3, None),
        ("grid-6x4", 6, 4, None),
        ("grid-7x7", 7, 7, None),
        (
            "grid-staggered-34543",
            5,
            5,
            Some(json!({ "heights": [3, 4, 5, 4, 3], "inactive": [[2, 4]] })),
        ),
    ];

    for (id, reels, rows, layout) in cases {
        let draft = variable_grid_v8_draft(id, reels, rows, layout.clone());
        let heights: Vec<usize> = layout
            .as_ref()
            .and_then(|v| v["heights"].as_array())
            .map(|arr| arr.iter().map(|h| h.as_u64().unwrap() as usize).collect())
            .unwrap_or_else(|| vec![rows; reels]);
        let inactive: BTreeSet<(usize, usize)> = layout
            .as_ref()
            .and_then(|v| v["inactive"].as_array())
            .map(|arr| {
                arr.iter()
                    .map(|pair| {
                        (
                            pair[0].as_u64().unwrap() as usize,
                            pair[1].as_u64().unwrap() as usize,
                        )
                    })
                    .collect()
            })
            .unwrap_or_default();

        // Build rectangular reels x rows columns with null in inactive cells and "A" on row 0
        let columns: Vec<Vec<Value>> = (0..reels)
            .map(|reel| {
                (0..rows)
                    .map(|row| {
                        if row < heights[reel] && !inactive.contains(&(reel, row)) {
                            json!(if row == 0 { "A" } else { "B" })
                        } else {
                            Value::Null
                        }
                    })
                    .collect()
            })
            .collect();

        // 1. /api/studio/lines-scenario
        let (status, scenario) = json_reply(
            call(
                &router,
                "POST",
                "/api/studio/lines-scenario",
                json!({ "draft": draft, "columns": columns }),
            )
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{id} scenario: {scenario}");
        assert_eq!(
            scenario["total"], "4000000",
            "{id} expected 4x win on top line"
        );

        if layout.is_some() {
            // Painting an inactive cell must be rejected
            let mut painted_inactive = columns.clone();
            painted_inactive[0][4] = json!("B");
            let (bad_status, bad_res) = json_reply(
                call(
                    &router,
                    "POST",
                    "/api/studio/lines-scenario",
                    json!({ "draft": draft, "columns": painted_inactive }),
                )
                .await,
            )
            .await;
            assert_eq!(
                bad_status,
                StatusCode::UNPROCESSABLE_ENTITY,
                "{id} painted inactive should fail: {bad_res}"
            );
        }

        // 2. /api/studio/seeded-round
        let seed = vec![3u8; 32];
        let (status, round) = json_reply(
            call(
                &router,
                "POST",
                "/api/studio/seeded-round",
                json!({
                    "draft": draft,
                    "seed": seed,
                    "rules": { "stepLimit": MAX_STEPS_V8, "cap": null }
                }),
            )
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{id} seeded-round: {round}");
        assert_eq!(round["evaluatorVersion"], 8);
        assert_eq!(round["dimensions"], json!({ "reels": reels, "rows": rows }));

        // 3. /api/studio/playtest/natural
        let (status, batch) = json_reply(
            call(
                &router,
                "POST",
                "/api/studio/playtest/natural",
                json!({
                    "draft": draft,
                    "sessionSeed": vec![5u8; 32],
                    "startIndex": 0,
                    "count": 2,
                    "rules": { "stepLimit": MAX_STEPS_V8, "cap": null }
                }),
            )
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{id} playtest: {batch}");
        assert_eq!(batch["rounds"].as_array().unwrap().len(), 2);
        assert_eq!(batch["rounds"][0]["round"]["evaluatorVersion"], 8);
        assert_eq!(
            batch["rounds"][0]["round"]["dimensions"],
            json!({ "reels": reels, "rows": rows })
        );

        // 4. /api/studio/lines-feasibility
        let (status, feasibility) = json_reply(
            call(
                &router,
                "POST",
                "/api/studio/lines-feasibility",
                json!({
                    "draft": draft,
                    "plan": {
                        "cap": "50000000",
                        "exacts": [{ "payout": "0", "probability": { "numerator": "1", "denominator": "1" } }],
                        "ranges": []
                    }
                }),
            )
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{id} feasibility: {feasibility}");
        assert_eq!(feasibility["identity"]["evaluatorVersion"], 8);
    }
}

#[tokio::test]
async fn pay_once_and_until_no_win_api_scenario_failure_identities_and_readiness() {
    let site = site();
    let owner = site.signed_in_router().await;

    // 1. Hand-checked 5-reel AAB | AB | AAB | B | A -> 18 units, 9 removed cells (5 A + 4 B), last A survives.
    let hand_draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "pay-once-hand-check-api",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "modes": [{
            "id": "base",
            "symbols": ["A", "B", "C"],
            "independentWeights": [["A", 1], ["B", 1], ["C", 2]],
            "lines": [],
            "awards": [],
            "winRules": {
                "between": "sum",
                "stack": "highest",
                "wilds": [],
                "multipliers": [],
                "rules": [
                    {
                        "id": "pay-a",
                        "kind": "ways",
                        "direction": "left-to-right",
                        "minimum": 3,
                        "priority": 10,
                        "exclusive": false,
                        "overlap": true,
                        "within": "sum",
                        "symbols": ["A"],
                        "awards": [
                            { "count": 3, "amount": "7000000" },
                            { "count": 4, "amount": "5000000" },
                            { "count": 5, "amount": "4000000" }
                        ],
                        "payOnce": true
                    },
                    {
                        "id": "pay-b",
                        "kind": "ways",
                        "direction": "left-to-right",
                        "minimum": 3,
                        "priority": 5,
                        "exclusive": false,
                        "overlap": true,
                        "within": "sum",
                        "symbols": ["B"],
                        "awards": [
                            { "count": 3, "amount": "3000000" },
                            { "count": 4, "amount": "11000000" },
                            { "count": 5, "amount": "20000000" }
                        ],
                        "payOnce": true
                    }
                ]
            },
            "gridEffects": {
                "repeat": "cascade",
                "limit": 32,
                "untilNoWin": true,
                "refill": [["A", 1], ["B", 1], ["C", 3]],
                "actions": []
            }
        }]
    });
    let (status, scenario) = json_reply(
        call(
            &owner,
            "POST",
            "/api/studio/lines-scenario",
            json!({
                "draft": hand_draft,
                "columns": [
                    ["A", "A", "B"],
                    ["A", "B", "C"],
                    ["A", "A", "B"],
                    ["B", "C", "C"],
                    ["A", "C", "C"]
                ]
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "scenario: {scenario}");
    assert_eq!(scenario["total"], "18000000");
    let candidates = scenario["candidates"].as_array().unwrap();
    assert_eq!(candidates.len(), 2);
    assert!(candidates.iter().all(|c| c["disposition"] == "accepted"));
    assert!(candidates.iter().all(|c| c.get("ways").is_none()));
    let mut removed: BTreeSet<(u64, u64)> = BTreeSet::new();
    for c in candidates {
        for pos in c["positions"].as_array().unwrap() {
            removed.insert((pos[0].as_u64().unwrap(), pos[1].as_u64().unwrap()));
        }
    }
    assert_eq!(removed.len(), 9);
    assert!(!removed.contains(&(4, 0)), "last A must survive");

    // 2. Seeded-round and playtest failing middle spin propagate reason, mathHash, seedRef,
    //    sessionRef, and spinIndex cleanly.
    let endless_draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "pay-once-endless-api",
        "modeId": "base",
        "dimensions": { "reels": 3, "rows": 1 },
        "modes": [{
            "id": "base",
            "symbols": ["A", "X"],
            "independentWeights": [["A", 1], ["X", 1]],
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
    let endless_snap = resolve_lines(&endless_draft.to_string()).unwrap();
    let expected_hash = endless_snap.math_hash().to_owned();

    // Find a deterministic seed that triggers GridRepeatLimit on seeded-round.
    let mut failing_seed = [0u8; 32];
    let mut found_seed = false;
    for b in 0..=255u8 {
        let candidate = [b; 32];
        if play_resolved_round(
            &endless_snap,
            candidate,
            endless_snap.default_rules(Some(Amount(50_000_000))),
        )
        .is_err()
        {
            failing_seed = candidate;
            found_seed = true;
            break;
        }
    }
    assert!(found_seed, "expected a seed that hits GridRepeatLimit");

    let (status, seeded_err) = json_reply(
        call(
            &owner,
            "POST",
            "/api/studio/seeded-round",
            json!({
                "draft": endless_draft,
                "seed": failing_seed.to_vec(),
                "rules": { "stepLimit": MAX_STEPS_V8, "cap": "50000000" }
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{seeded_err}");
    assert_eq!(seeded_err["error"]["code"], "grid_repeat_limit");
    assert_eq!(seeded_err["error"]["reason"], "grid_repeat_limit");
    assert_eq!(seeded_err["error"]["mathHash"], expected_hash);
    assert!(seeded_err["error"]["seedRef"].as_str().unwrap().len() == 64);

    // Find a sessionSeed where spin 0 succeeds and spin 1 fails (failing middle spin in a 3-spin batch!).
    let mut middle_session = [0u8; 32];
    let mut found_middle = false;
    let rules = endless_snap.default_rules(Some(Amount(50_000_000)));
    for b in 0..=255u8 {
        let session = [b; 32];
        let derive = |idx: u32| -> [u8; 32] {
            use sha2::{Digest, Sha256};
            Sha256::new()
                .chain_update(b"emotiona-playtest-v1\0")
                .chain_update(session)
                .chain_update(idx.to_be_bytes())
                .finalize()
                .into()
        };
        if play_resolved_round(&endless_snap, derive(0), rules).is_ok()
            && play_resolved_round(&endless_snap, derive(1), rules).is_err()
        {
            middle_session = session;
            found_middle = true;
            break;
        }
    }
    assert!(
        found_middle,
        "expected a sessionSeed with failing middle spin 1"
    );

    let (status, pt_err) = json_reply(
        call(
            &owner,
            "POST",
            "/api/studio/playtest/natural",
            json!({
                "draft": endless_draft,
                "sessionSeed": middle_session.to_vec(),
                "startIndex": 0,
                "count": 3,
                "rules": { "stepLimit": MAX_STEPS_V8, "cap": "50000000" }
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{pt_err}");
    assert_eq!(pt_err["error"]["code"], "grid_repeat_limit");
    assert_eq!(pt_err["error"]["reason"], "grid_repeat_limit");
    assert_eq!(pt_err["error"]["mathHash"], expected_hash);
    assert_eq!(pt_err["error"]["spinIndex"], 1);
    assert!(pt_err["error"]["sessionRef"].as_str().unwrap().len() == 64);
    assert!(pt_err["error"]["seedRef"].as_str().unwrap().len() == 64);

    // 3. Generation job + jobs/playtest failing middle spin + package-readiness Verified block
    //    on full-quota untilNoWin run with unclassified attempts (while Development stays allowed).
    let (tx, rx) = oneshot::channel();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let server = tokio::spawn(emotiona_api::serve(
        listener,
        site.config(),
        async move {
            let _ = rx.await;
        },
        Duration::from_secs(2),
    ));

    let job_id = "00000000000000000000000000001101";
    let (status, submitted) = json_reply(
        call(
            &owner,
            "POST",
            "/api/generation/jobs",
            json!({
                "version": 1,
                "driver": "lines-generation-v1",
                "id": job_id,
                "owner": MEMBER,
                "draft": endless_draft,
                "plan": {
                    "cap": "50000000",
                    "exacts": [{ "payout": "0", "probability": { "numerator": "1", "denominator": "1" } }],
                    "ranges": []
                },
                "settings": {
                    "seedPrefix": vec![3u8; 24],
                    "seedBudget": 32,
                    "evidenceSeeds": 8,
                    "enumerationLimit": 100,
                    "maxRetained": 32
                }
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{submitted}");

    let job_path = format!("/api/generation/jobs/{job_id}");
    let result_resp = tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            let resp = call(&owner, "GET", &format!("{job_path}/result"), Value::Null).await;
            if resp.status() == StatusCode::OK {
                break resp;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .unwrap();
    let result_digest = result_resp.headers()[ETAG]
        .to_str()
        .unwrap()
        .trim_matches('"')
        .to_owned();
    let input_resp = call(&owner, "GET", &format!("{job_path}/input"), Value::Null).await;
    assert_eq!(input_resp.status(), StatusCode::OK);
    let input_digest = input_resp.headers()[ETAG]
        .to_str()
        .unwrap()
        .trim_matches('"')
        .to_owned();

    // Job playtest (natural) failing on middle spin 1 carries full failure identity.
    let (status, job_pt_err) = json_reply(
        call(
            &owner,
            "POST",
            &format!("{job_path}/playtest"),
            json!({
                "owner": MEMBER,
                "inputDigest": input_digest,
                "resultDigest": result_digest,
                "source": "natural",
                "sessionSeed": middle_session.to_vec(),
                "startIndex": 0,
                "count": 3
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{job_pt_err}");
    assert_eq!(job_pt_err["error"]["code"], "sample_unavailable");
    assert_eq!(job_pt_err["error"]["reason"], "grid_repeat_limit");
    assert_eq!(job_pt_err["error"]["mathHash"], expected_hash);
    assert_eq!(job_pt_err["error"]["spinIndex"], 1);
    assert!(job_pt_err["error"]["sessionRef"].as_str().unwrap().len() == 64);
    assert!(job_pt_err["error"]["seedRef"].as_str().unwrap().len() == 64);

    // Readiness blocks Verified export because of unclassified attempts while allowing Development.
    let (status, readiness) = json_reply(
        call(
            &owner,
            "POST",
            &format!("{job_path}/package-readiness"),
            json!({
                "owner": MEMBER,
                "inputDigest": input_digest,
                "resultDigest": result_digest
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{readiness}");
    assert!(
        readiness["verifiedBlock"]
            .as_str()
            .is_some_and(|msg| msg.contains("unclassified")),
        "expected verifiedBlock to mention unclassified attempts: {readiness}"
    );
    assert_eq!(
        readiness["developmentBlock"],
        Value::Null,
        "Development export must remain allowed: {readiness}"
    );

    let _ = tx.send(());
    let _ = server.await;
}

#[tokio::test]
async fn cascade_multipliers_pay_through_studio_endpoints_and_export() {
    let site = site();
    let owner = site.signed_in_router().await;
    let (stop, shutdown) = oneshot::channel();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let server = tokio::spawn(emotiona_api::serve(
        listener,
        site.config(),
        async move {
            let _ = shutdown.await;
        },
        Duration::from_secs(2),
    ));

    // Reel 1 shows A on half the stops. A winning grid refills with A, so the
    // four falls pay 10 x (1, 2, 3, 5, 5) = 160 and a losing grid pays 0.
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "cascade-multipliers-api",
        "modeId": "base",
        "dimensions": { "reels": 3, "rows": 1 },
        "modes": [{
            "id": "base",
            "symbols": ["A", "X"],
            "strips": [["A", "X"], ["A"], ["A"]],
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
                    "awards": [{ "count": 3, "amount": "10000000" }]
                }]
            },
            "gridEffects": {
                "repeat": "cascade",
                "limit": 4,
                "cascadeMultipliers": [1, 2, 3, 5],
                "refill": [["A", 1]],
                "actions": []
            }
        }]
    });
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let rules = snapshot.default_rules(Some(Amount(200_000_000)));
    let winning_seed = (0..=255u8)
        .map(|byte| [byte; 32])
        .find(|&seed| {
            play_resolved_round(&snapshot, seed, rules)
                .is_ok_and(|round| round.allocation_payout() == Some(Amount(160_000_000)))
        })
        .expect("a seed that pays 160x");

    let (status, seeded) = json_reply(
        call(
            &owner,
            "POST",
            "/api/studio/seeded-round",
            json!({
                "draft": draft,
                "seed": winning_seed.to_vec(),
                "rules": { "stepLimit": MAX_STEPS_V8, "cap": "200000000" }
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{seeded}");
    let text = seeded.to_string();
    assert_eq!(text.matches("\"id\":\"cascade-multiplier\"").count(), 5);
    assert!(text.contains("\"total\":\"160000000\""), "{seeded}");

    let job_id = "00000000000000000000000000000802";
    let (status, submitted) = json_reply(
        call(
            &owner,
            "POST",
            "/api/generation/jobs",
            json!({
                "version": 1,
                "driver": "lines-generation-v1",
                "id": job_id,
                "owner": MEMBER,
                "draft": draft,
                "plan": {
                    "cap": "200000000",
                    "exacts": [
                        { "payout": "0", "probability": { "numerator": "1", "denominator": "2" } },
                        { "payout": "160000000", "probability": { "numerator": "1", "denominator": "2" } }
                    ],
                    "ranges": []
                },
                "settings": {
                    "seedPrefix": vec![13u8; 24],
                    "seedBudget": 24,
                    "evidenceSeeds": 24,
                    "enumerationLimit": 0,
                    "maxRetained": 24
                }
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{submitted}");

    let job_path = format!("/api/generation/jobs/{job_id}");
    // The result is served while the search still runs, so wait for both buckets.
    let result = tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            let response = call(&owner, "GET", &format!("{job_path}/result"), Value::Null).await;
            if response.status() == StatusCode::OK {
                let etag = response.headers()[ETAG].clone();
                let (_, body) = json_reply(response).await;
                let filled = body["pool"]["buckets"].as_array().is_some_and(|buckets| {
                    buckets.iter().all(|bucket| bucket["outcomes"] != json!([]))
                });
                let (_, job) = json_reply(call(&owner, "GET", &job_path, Value::Null).await).await;
                if filled && job["state"] == "succeeded" {
                    break etag;
                }
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .unwrap();
    let input = call(&owner, "GET", &format!("{job_path}/input"), Value::Null).await;
    let identity = json!({
        "owner": MEMBER,
        "inputDigest": input.headers()[ETAG].to_str().unwrap().trim_matches('"'),
        "resultDigest": result.to_str().unwrap().trim_matches('"')
    });

    let (status, readiness) = json_reply(
        call(
            &owner,
            "POST",
            &format!("{job_path}/package-readiness"),
            identity.clone(),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{readiness}");
    assert_eq!(readiness["verifiedBlock"], Value::Null);
    assert_eq!(
        readiness["requiredEventCapabilities"],
        json!([
            "scoped-variables",
            "topology-win-rules",
            "grid-transformations"
        ])
    );

    // Analyze attributes the credited amounts, steps included, to the rule.
    let mut review = identity.clone();
    review["payout"] = Value::Null;
    let (status, breakdown) =
        json_reply(call(&owner, "POST", &format!("{job_path}/breakdown"), review).await).await;
    assert_eq!(status, StatusCode::OK, "{breakdown}");
    let eighty = json!({ "numerator": "80", "denominator": "1" });
    assert_eq!(breakdown["breakdown"]["creditedRtp"], eighty);
    let awards = breakdown["breakdown"]["awards"].as_array().unwrap();
    assert_eq!(awards.len(), 1);
    assert_eq!(awards[0][0]["rule"], "pay-a");
    assert_eq!(awards[0][1]["rtp"], eighty);

    let package_id = "20000000000000000000000000000802";
    let mut request = identity;
    request["id"] = json!(package_id);
    request["kind"] = json!(Kind::Verified);
    let (status, staged) =
        json_reply(call(&owner, "POST", &format!("{job_path}/packages"), request).await).await;
    assert_eq!(status, StatusCode::CREATED, "{staged}");
    let download = call(
        &owner,
        "GET",
        &format!("{job_path}/packages/{package_id}"),
        Value::Null,
    )
    .await;
    assert_eq!(download.status(), StatusCode::OK);
    let tar = to_bytes(download.into_body(), 4 * 1024 * 1024)
        .await
        .unwrap();
    let verified = read_run_package(tar.as_ref(), Some(0)).unwrap();
    assert!(verified.round.is_some());

    let _ = stop.send(());
    assert!(server.await.unwrap().unwrap());
}

#[tokio::test]
async fn symbol_conversion_seeded_and_forced_rounds_convert_through_studio_endpoints() {
    let draft: Value = serde_json::from_str(include_str!(
        "../../../../../libs/emotiona/contract/tests/fixtures/symbol-conversion-v8.json"
    ))
    .unwrap();
    let site = site();
    let owner = site.signed_in_router().await;
    let scenario = |extra: Value| {
        let mut body = json!({
            "draft": draft,
            "seed": vec![7_u8; 32],
            "rules": { "stepLimit": MAX_STEPS_V8, "cap": "1000000000" }
        });
        body.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        body
    };
    let (status, forced) = json_reply(
        call(
            &owner,
            "POST",
            "/api/studio/feature-test",
            scenario(json!({ "forceStageCrossing": true })),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{forced}");
    let progress = forced["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|event| event["payload"]["id"] == "conversion-progress")
        .filter_map(|event| event["payload"]["value"]["value"].as_u64())
        .max();
    assert!(progress >= Some(3), "{forced}");

    let (status, rejected) = json_reply(
        call(
            &owner,
            "POST",
            "/api/studio/feature-test",
            scenario(json!({ "forceFinalSpinRetrigger": true })),
        )
        .await,
    )
    .await;
    assert_ne!(status, StatusCode::OK, "{rejected}");
}

#[tokio::test]
async fn reel_shift_seeded_round_contains_both_paid_grids() {
    let draft: Value = serde_json::from_str(include_str!(
        "../../../../../libs/emotiona/contract/tests/fixtures/reel-shift-v8.json"
    ))
    .unwrap();
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let cap = Amount(100_000_000);
    let seed = (0..=255u8)
        .map(|byte| [byte; 32])
        .find(|&seed| {
            play_resolved_round(&snapshot, seed, snapshot.default_rules(Some(cap)))
                .is_ok_and(|round| round.total().0 == 8_000_000)
        })
        .unwrap();
    let site = site();
    let owner = site.signed_in_router().await;
    let (status, seeded) = json_reply(
        call(
            &owner,
            "POST",
            "/api/studio/seeded-round",
            json!({
                "draft": draft,
                "seed": seed,
                "rules": { "stepLimit": MAX_STEPS_V8, "cap": "100000000" }
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{seeded}");
    assert_eq!(seeded["total"], "8000000");
    let events = seeded["events"].as_array().unwrap();
    let kinds: Vec<_> = events
        .iter()
        .filter_map(|event| event["payload"]["kind"].as_str())
        .collect();
    assert_eq!(
        kinds,
        [
            "round-started",
            "spin-started",
            "drawn",
            "drawn",
            "drawn",
            "grid-revealed",
            "win-rules-evaluated",
            "award-applied",
            "grid-transformed",
            "win-rules-evaluated",
            "award-applied",
            "round-completed",
        ]
    );
    assert_eq!(events[8]["payload"]["reelMoves"], json!([[1, 1, 0]]));

    let (status, painted) = json_reply(
        call(
            &owner,
            "POST",
            "/api/studio/lines-scenario",
            json!({
                "draft": draft,
                "modeId": "base",
                "columns": [["A"], ["A"], ["A"]]
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{painted}");
    assert_eq!(painted["total"], "4000000");
}

#[tokio::test]
async fn marker_collect_pays_through_studio_endpoints_and_export() {
    let site = site();
    let owner = site.signed_in_router().await;
    let (stop, shutdown) = oneshot::channel();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let server = tokio::spawn(emotiona_api::serve(
        listener,
        site.config(),
        async move {
            let _ = shutdown.await;
        },
        Duration::from_secs(2),
    ));

    // Reels 4 and 5 each show the marker on half their stops, so the 2x, 3x and
    // 5x coins pay 0, 10 or 20 with a quarter, half and quarter of the rounds.
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "marker-collect-api",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 1 },
        "modes": [{
            "id": "base",
            "symbols": ["M", "P", "Q", "R", "X"],
            "strips": [["P"], ["Q"], ["R"], ["M", "X"], ["M", "X"]],
            "lines": [],
            "awards": [],
            "winRules": {
                "between": "sum",
                "stack": "highest",
                "wilds": [],
                "multipliers": [],
                "rules": [{
                    "id": "pay-x", "kind": "scatter", "direction": "left-to-right",
                    "minimum": 3, "priority": 10, "exclusive": false, "overlap": true,
                    "within": "highest", "symbols": ["X"],
                    "awards": [{ "count": 3, "amount": "1000000" }]
                }]
            },
            "gridEffects": {
                "repeat": "none",
                "limit": 0,
                "actions": [
                    {
                        "id": "coin-p", "kind": "collect",
                        "select": { "kind": "symbol", "id": "P" },
                        "values": [["2000000", 1]], "marker": "M"
                    },
                    {
                        "id": "coin-q", "kind": "collect",
                        "select": { "kind": "symbol", "id": "Q" },
                        "values": [["3000000", 1]], "marker": "M"
                    },
                    {
                        "id": "coin-r", "kind": "collect",
                        "select": { "kind": "symbol", "id": "R" },
                        "values": [["5000000", 1]], "marker": "M"
                    }
                ]
            }
        }]
    });
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let rules = snapshot.default_rules(Some(Amount(200_000_000)));
    let winning_seed = (0..=255u8)
        .map(|byte| [byte; 32])
        .find(|&seed| {
            play_resolved_round(&snapshot, seed, rules)
                .is_ok_and(|round| round.allocation_payout() == Some(Amount(20_000_000)))
        })
        .expect("a seed that pays 20x");

    let (status, seeded) = json_reply(
        call(
            &owner,
            "POST",
            "/api/studio/seeded-round",
            json!({
                "draft": draft,
                "seed": winning_seed.to_vec(),
                "rules": { "stepLimit": MAX_STEPS_V8, "cap": "200000000" }
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{seeded}");
    let text = seeded.to_string();
    assert_eq!(text.matches("\"markerCount\":2").count(), 3, "{seeded}");
    assert!(text.contains("\"total\":\"20000000\""), "{seeded}");

    let job_id = "00000000000000000000000000000812";
    let (status, submitted) = json_reply(
        call(
            &owner,
            "POST",
            "/api/generation/jobs",
            json!({
                "version": 1,
                "driver": "lines-generation-v1",
                "id": job_id,
                "owner": MEMBER,
                "draft": draft,
                "plan": {
                    "cap": "200000000",
                    "exacts": [
                        { "payout": "0", "probability": { "numerator": "1", "denominator": "4" } },
                        { "payout": "10000000", "probability": { "numerator": "1", "denominator": "2" } },
                        { "payout": "20000000", "probability": { "numerator": "1", "denominator": "4" } }
                    ],
                    "ranges": []
                },
                "settings": {
                    "seedPrefix": vec![13u8; 24],
                    "seedBudget": 24,
                    "evidenceSeeds": 24,
                    "enumerationLimit": 0,
                    "maxRetained": 24
                }
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{submitted}");

    let job_path = format!("/api/generation/jobs/{job_id}");
    // The result is served while the search still runs, so wait for both buckets.
    let result = tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            let response = call(&owner, "GET", &format!("{job_path}/result"), Value::Null).await;
            if response.status() == StatusCode::OK {
                let etag = response.headers()[ETAG].clone();
                let (_, body) = json_reply(response).await;
                let filled = body["pool"]["buckets"].as_array().is_some_and(|buckets| {
                    buckets.iter().all(|bucket| bucket["outcomes"] != json!([]))
                });
                let (_, job) = json_reply(call(&owner, "GET", &job_path, Value::Null).await).await;
                if filled && job["state"] == "succeeded" {
                    break etag;
                }
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .unwrap();
    let input = call(&owner, "GET", &format!("{job_path}/input"), Value::Null).await;
    let identity = json!({
        "owner": MEMBER,
        "inputDigest": input.headers()[ETAG].to_str().unwrap().trim_matches('"'),
        "resultDigest": result.to_str().unwrap().trim_matches('"')
    });

    let (status, readiness) = json_reply(
        call(
            &owner,
            "POST",
            &format!("{job_path}/package-readiness"),
            identity.clone(),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{readiness}");
    assert_eq!(readiness["verifiedBlock"], Value::Null);
    assert_eq!(
        readiness["requiredEventCapabilities"],
        json!(["grid-transformations", "scaled-collect"])
    );

    // Analyze attributes the credited amounts, marker count included, to each action.
    let mut review = identity.clone();
    review["payout"] = Value::Null;
    let (status, breakdown) =
        json_reply(call(&owner, "POST", &format!("{job_path}/breakdown"), review).await).await;
    assert_eq!(status, StatusCode::OK, "{breakdown}");
    let ten = json!({ "numerator": "10", "denominator": "1" });
    assert_eq!(breakdown["breakdown"]["creditedRtp"], ten);
    assert_eq!(
        breakdown["breakdown"]["awards"].as_array().unwrap().len(),
        3
    );

    let package_id = "20000000000000000000000000000812";
    let mut request = identity;
    request["id"] = json!(package_id);
    request["kind"] = json!(Kind::Verified);
    let (status, staged) =
        json_reply(call(&owner, "POST", &format!("{job_path}/packages"), request).await).await;
    assert_eq!(status, StatusCode::CREATED, "{staged}");
    let download = call(
        &owner,
        "GET",
        &format!("{job_path}/packages/{package_id}"),
        Value::Null,
    )
    .await;
    assert_eq!(download.status(), StatusCode::OK);
    let tar = to_bytes(download.into_body(), 4 * 1024 * 1024)
        .await
        .unwrap();
    let verified = read_run_package(tar.as_ref(), Some(0)).unwrap();
    assert!(verified.round.is_some());

    let _ = stop.send(());
    assert!(server.await.unwrap().unwrap());
}

#[tokio::test]
async fn symbol_drops_seeded_round_and_painted_grid() {
    let draft: Value = serde_json::from_str(include_str!(
        "../../../../../libs/emotiona/contract/tests/fixtures/symbol-drops-v8.json"
    ))
    .unwrap();
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let cap = Amount(100_000_000);
    let seed = (0..=u16::MAX)
        .map(|index| {
            let mut seed = [0_u8; 32];
            seed[30..].copy_from_slice(&index.to_be_bytes());
            seed
        })
        .find(|&seed| {
            play_resolved_round(&snapshot, seed, snapshot.default_rules(Some(cap)))
                .is_ok_and(|round| round.total().0 == 14_000_000)
        })
        .unwrap();
    let site = site();
    let owner = site.signed_in_router().await;
    let (status, seeded) = json_reply(
        call(
            &owner,
            "POST",
            "/api/studio/seeded-round",
            json!({
                "draft": draft,
                "seed": seed,
                "rules": { "stepLimit": MAX_STEPS_V8, "cap": "100000000" }
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{seeded}");
    assert_eq!(seeded["total"], "14000000");
    let operations: Vec<_> = seeded["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|event| event["payload"]["operation"].as_str())
        .collect();
    assert_eq!(operations, ["symbol-leave", "symbol-fall"].repeat(3));

    // A painted grid has no stops, so it is scored as one board.
    let (status, painted) = json_reply(
        call(
            &owner,
            "POST",
            "/api/studio/lines-scenario",
            json!({
                "draft": draft,
                "modeId": "base",
                "columns": [
                    ["A", "P", "K"], ["A", "P", "C"], ["A", "P", "B"],
                    ["B", "A", "D"], ["D", "C", "K"]
                ]
            }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{painted}");
    assert_eq!(painted["total"], "2000000");
}
