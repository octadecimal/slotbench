use std::{
    env, fs,
    path::Path,
    process::{Command, Stdio},
    sync::{
        Arc,
        atomic::{AtomicI64, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant, UNIX_EPOCH},
};

use emotiona_contract::compute::ComputePool;
use serde_json::{Value, json};
use tokio::sync::{Semaphore, oneshot};

use crate::{Auth, Clock};

mod kept_seeds;
mod link_runs;

use super::{
    Error, Result, generation,
    input::Submission,
    retention::RETENTION_SECONDS,
    store::{self, write},
    worker::{self, LEASE_SECONDS, Lease, evaluate, publish, run},
};

const START: i64 = 1_800_000_000;
const RECOVERY_BUFFER: &str = "EMOTIONA_GENERATION_TEST_DATA";
const RECOVERY_STUB: &str = "EMOTIONA_GENERATION_TEST_STUB";

fn open(dir: &Path, now: impl Fn() -> i64 + Send + Sync + 'static) -> Auth {
    Auth::open(dir).unwrap().with_clock(Clock::new(move || {
        UNIX_EPOCH + Duration::from_secs(now().try_into().unwrap())
    }))
}

struct Store {
    dir: tempfile::TempDir,
    clock: Arc<AtomicI64>,
    auth: Auth,
}

impl Store {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let clock = Arc::new(AtomicI64::new(START));
        let time = clock.clone();
        let auth = open(dir.path(), move || time.load(Ordering::SeqCst));
        auth.create_member("a", "test").unwrap();
        Self { dir, clock, auth }
    }

    fn reopen(&self) -> Auth {
        let time = self.clock.clone();
        open(self.dir.path(), move || time.load(Ordering::SeqCst))
    }

    fn advance(&self, seconds: i64) {
        self.clock.fetch_add(seconds, Ordering::SeqCst);
    }

    fn owner(&self, name: &str) -> i64 {
        self.auth
            .db()
            .query_row(
                "SELECT id FROM accounts WHERE username = ?1",
                [name],
                |row| row.get(0),
            )
            .unwrap()
    }
}

fn id(n: usize) -> String {
    format!("{n:032x}")
}

fn input(seeds: u32, symbol: &str, stops: usize) -> Value {
    let strip = vec![symbol; stops];
    json!({
        "version": 1,
        "owner": "a",
        "id": id(1),
        "draft": {
            "version": 1, "evaluatorVersion": 1, "streamVersion": 1,
            "id": "demo", "modeId": "base",
            "modes": [{
                "id": "base", "symbols": [symbol],
                "strips": [strip, strip, strip, strip, strip],
                "lines": [{"id": "middle", "rows": [1,1,1,1,1]}],
                "awards": [{"symbolId": symbol, "count": 5, "amount": ["2"], "quantize": "exact"}]
            }]
        },
        "settings": {"firstSeed": 8, "seedCount": seeds, "retainModulo": 4}
    })
}

fn submit(auth: &Auth, owner: i64, job: usize, input: &Value) -> Result<store::Job> {
    let submission: Submission = serde_json::from_str(&input.to_string())?;
    let prepared = submission.prepare()?;
    write(auth, |tx, now| {
        store::insert(tx, owner, &id(job), prepared, now)
    })
}

fn claim(auth: &Auth) -> Result<Option<Lease>> {
    worker::claim(auth, true, || true)
}

fn tick(auth: &Auth) -> Result<()> {
    worker::tick(auth, true, || true)
}

fn checkpoint(auth: &Auth, owner: i64, job: usize) -> (u32, Vec<u8>, String, Option<String>) {
    auth.db().query_row(
        "SELECT cursor, retained, state, failure FROM generation_jobs WHERE owner = ?1 AND id = ?2",
        (owner, id(job)),
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
    ).unwrap()
}

fn result(auth: &Auth, owner: i64, job: usize) -> Vec<u8> {
    auth.db().query_row(
        "SELECT bytes FROM generation_artifacts WHERE owner = ?1 AND job_id = ?2 AND kind = 'result'",
        (owner, id(job)), |row| row.get(0),
    ).unwrap()
}

fn real(
    auth: &Auth,
    account: &crate::auth::CurrentAccount,
    job: usize,
    seeds: u32,
) -> Result<store::Job> {
    let draft = serde_json::value::to_raw_value(&input(1, "A", 1)["draft"])?;
    let plan = serde_json::from_value(json!({
        "cap":"5000000",
        "exacts":[{"payout":"2000000", "probability":{"numerator":"1","denominator":"1"}}],
        "ranges":[]
    }))?;
    let settings = emotiona_contract::generation::Settings {
        seed_prefix: [0; 24],
        seed_budget: seeds,
        evidence_seeds: 0,
        enumeration_limit: 1,
        max_retained: seeds,
        retention_policy: Default::default(),
    };
    let prepared = generation::prepare(Some(&draft), None, plan, settings, None)?;
    store::enqueue_run(auth, account, &id(job), prepared, None)
}

fn account(auth: &Auth) -> crate::auth::CurrentAccount {
    let session = auth.sign_in("a", "test", "127.0.0.1").unwrap();
    auth.authenticate(&session.token).unwrap().unwrap()
}

fn sweep_fixture() -> (Box<serde_json::value::RawValue>, Value) {
    let draft = serde_json::value::to_raw_value(&input(1, "A", 1)["draft"]).unwrap();
    let resolved = emotiona_contract::resolution::resolve_lines(draft.get()).unwrap();
    (
        draft,
        json!({
            "studyId": id(42),
            "sourceMathHash": resolved.math_hash(),
            "parameterKind": "paytable-award",
            "parameterKey": "paytable:A:5",
            "parameterLabel": "Ace · 5 matches",
            "modeId": "base",
            "point": 1,
            "pointCount": 3,
            "centerPoint": 1,
            "valueLabel": "2×"
        }),
    )
}

fn prepare_sweep(
    draft: Option<&serde_json::value::RawValue>,
    revision: Option<(generation::Revision, String, Option<String>)>,
    sweep: Option<Value>,
) -> Result<generation::PreparedRun> {
    generation::prepare(
        draft,
        revision,
        serde_json::from_value(json!({
            "cap": "5000000",
            "exacts": [{"payout": "2000000", "probability": {"numerator": "1", "denominator": "1"}}],
            "ranges": []
        }))?,
        emotiona_contract::generation::Settings {
            seed_prefix: [0; 24],
            seed_budget: 64,
            evidence_seeds: 0,
            enumeration_limit: 1,
            max_retained: 64,
            retention_policy: Default::default(),
        },
        sweep.map(serde_json::from_value).transpose()?,
    )
}

#[test]
fn sweep_accepts_generalized_parameter_kinds_modes_and_utf8_labels() {
    let (draft, base_sweep) = sweep_fixture();
    let cases = [
        (
            "paytable-award",
            "paytable:cherry:4",
            "Cherry · 4 matches",
            "base",
            0,
            5,
            0,
            "0.5×",
            true,
        ),
        (
            "win-rule-award",
            "win-rule:scatter-1:3",
            "Scatter (scatter-1) · 3 matches",
            "free-spins",
            2,
            5,
            2,
            "10×",
            true,
        ),
        (
            "cell-weight",
            "cell-weight:wild",
            "Wild · cell weight",
            "free-spins",
            4,
            5,
            2,
            "12",
            false,
        ),
        (
            "reel-stop-count",
            "reel-stop:0:cherry",
            "Reel 1 · Cherry stops",
            "base",
            1,
            7,
            3,
            "4 stops",
            false,
        ),
        (
            "free-spins",
            "free-spins:multiplierIncrement",
            "Free Spins · Multiplier increment",
            "game",
            0,
            9,
            0,
            "+0×",
            true,
        ),
        (
            "hold-spin",
            "hold-spin:fullGridBonus",
            "Hold & Spin · Full-grid bonus",
            "game",
            1,
            2,
            0,
            "100×",
            false,
        ),
        (
            "grid-effects",
            "grid-effects:refill:gem",
            "Grid refill · Gem — ★ weight",
            "hold-spin",
            9,
            10,
            4,
            "−5%",
            false,
        ),
    ];
    for (
        parameter_kind,
        parameter_key,
        parameter_label,
        mode_id,
        point,
        point_count,
        center_point,
        value_label,
        is_center,
    ) in cases
    {
        let mut sweep = base_sweep.clone();
        sweep["parameterKind"] = json!(parameter_kind);
        sweep["parameterKey"] = json!(parameter_key);
        sweep["parameterLabel"] = json!(parameter_label);
        sweep["modeId"] = json!(mode_id);
        sweep["point"] = json!(point);
        sweep["pointCount"] = json!(point_count);
        sweep["centerPoint"] = json!(center_point);
        sweep["valueLabel"] = json!(value_label);
        if !is_center {
            sweep["sourceMathHash"] = json!("0".repeat(64));
        }
        assert!(
            prepare_sweep(Some(&draft), None, Some(sweep)).is_ok(),
            "expected valid sweep for {parameter_kind}"
        );
    }
}

#[test]
fn sweep_rejects_invalid_point_identity_and_revision_submissions() {
    let (draft, sweep) = sweep_fixture();
    let over_160_chars = "a".repeat(161);
    let over_512_bytes_under_160_chars = "🍒".repeat(129); // 129 chars <= 160, 516 bytes > 512
    let over_64_chars = "v".repeat(65);
    let over_192_bytes_under_64_chars = "🍒".repeat(49); // 49 chars <= 64, 196 bytes > 192
    for (label, field, wrong) in [
        ("invalid studyId", "studyId", json!("invalid")),
        (
            "short sourceMathHash",
            "sourceMathHash",
            json!("a".repeat(63)),
        ),
        (
            "uppercase sourceMathHash",
            "sourceMathHash",
            json!("A".repeat(64)),
        ),
        (
            "mismatched center sourceMathHash",
            "sourceMathHash",
            json!("0".repeat(64)),
        ),
        ("empty parameterKey", "parameterKey", json!("")),
        (
            "too long parameterKey",
            "parameterKey",
            json!("k".repeat(129)),
        ),
        (
            "invalid char in parameterKey",
            "parameterKey",
            json!("bad key"),
        ),
        ("empty parameterLabel", "parameterLabel", json!("")),
        (
            "untrimmed parameterLabel",
            "parameterLabel",
            json!(" Ace · 5 matches"),
        ),
        (
            "control char in parameterLabel",
            "parameterLabel",
            json!("Ace\n5"),
        ),
        (
            "parameterLabel > 160 chars",
            "parameterLabel",
            json!(over_160_chars),
        ),
        (
            "parameterLabel > 512 bytes",
            "parameterLabel",
            json!(over_512_bytes_under_160_chars),
        ),
        ("empty modeId", "modeId", json!("")),
        ("too long modeId", "modeId", json!("m".repeat(65))),
        ("invalid char in modeId", "modeId", json!("base/mode")),
        ("point == pointCount", "point", json!(3)),
        ("pointCount < 2", "pointCount", json!(1)),
        ("pointCount > 10", "pointCount", json!(11)),
        ("centerPoint == pointCount", "centerPoint", json!(3)),
        ("empty valueLabel", "valueLabel", json!("")),
        ("untrimmed valueLabel", "valueLabel", json!("2× ")),
        ("control char in valueLabel", "valueLabel", json!("2\t×")),
        ("valueLabel > 64 chars", "valueLabel", json!(over_64_chars)),
        (
            "valueLabel > 192 bytes",
            "valueLabel",
            json!(over_192_bytes_under_64_chars),
        ),
    ] {
        let mut invalid = sweep.clone();
        invalid[field] = wrong;
        assert!(
            matches!(
                prepare_sweep(Some(&draft), None, Some(invalid)),
                Err(Error::Invalid)
            ),
            "{label}"
        );
    }
    // Unknown parameterKind and legacy unknown fields must fail deserialization.
    let mut bad_kind = sweep.clone();
    bad_kind["parameterKind"] = json!("unknown-kind");
    assert!(serde_json::from_value::<generation::Sweep>(bad_kind).is_err());

    let mut legacy_field = sweep.clone();
    legacy_field["symbolId"] = json!("A");
    assert!(serde_json::from_value::<generation::Sweep>(legacy_field).is_err());

    let resolved = emotiona_contract::resolution::resolve_lines(draft.get()).unwrap();
    let revision = generation::Revision {
        game_id: id(1),
        revision_id: id(2),
        math_hash: resolved.math_hash().into(),
    };
    let canonical = String::from_utf8(resolved.canonical_math().to_vec()).unwrap();
    assert!(matches!(
        prepare_sweep(None, Some((revision, canonical, None)), Some(sweep)),
        Err(Error::Invalid)
    ));
}

#[test]
fn sweep_keeps_legacy_input_bytes_and_checks_metadata_on_retry() {
    let fixtures = Store::new();
    let auth = &fixtures.auth;
    let account = account(auth);
    let (draft, sweep) = sweep_fixture();
    let prepared = prepare_sweep(Some(&draft), None, Some(sweep.clone())).unwrap();
    let plain = prepare_sweep(Some(&draft), None, None).unwrap();
    assert_eq!(prepared.job.bytes, plain.job.bytes);
    let job = store::enqueue_run(auth, &account, &id(1), prepared, None).unwrap();
    let retry = prepare_sweep(Some(&draft), None, Some(sweep.clone())).unwrap();
    assert_eq!(
        store::enqueue_run(auth, &account, &id(1), retry, None)
            .unwrap()
            .input_digest,
        job.input_digest
    );
    assert!(matches!(
        store::enqueue_run(auth, &account, &id(1), plain, None),
        Err(Error::Conflict)
    ));
    let mut other = sweep;
    other["point"] = json!(0);
    other["sourceMathHash"] = json!("0".repeat(64));
    let changed = prepare_sweep(Some(&draft), None, Some(other)).unwrap();
    assert!(matches!(
        store::enqueue_run(auth, &account, &id(1), changed, None),
        Err(Error::Conflict)
    ));
}

#[test]
fn sweep_migrates_the_old_view_and_archives_cancelled_provenance_without_copying_it_to_follows() {
    let fixtures = Store::new();
    let account = account(&fixtures.auth);
    real(&fixtures.auth, &account, 1, 1).unwrap();
    let legacy_view = include_str!("legacy-history-view.test.sql");
    let db = fixtures.auth.db();
    db.execute_batch("DROP VIEW generation_live_history; DROP TABLE generation_sweep_points;")
        .unwrap();
    db.execute_batch(legacy_view).unwrap();
    drop(db);

    let auth = fixtures.reopen();
    let (draft, mut sweep) = sweep_fixture();
    sweep["point"] = json!(0);
    // Noncenter jobs carry a client-reported source, which may differ from the job math.
    sweep["sourceMathHash"] = json!("0".repeat(64));
    sweep["payoutOnly"] = json!(true);
    let prepared = prepare_sweep(Some(&draft), None, Some(sweep.clone())).unwrap();
    let source = store::enqueue_run(&auth, &account, &id(2), prepared, None).unwrap();
    store::cancel(&auth, &account, &id(2), false).unwrap();
    let evidence = store::evidence(&auth, &account, &id(2)).unwrap();
    let _ = source;
    let follow = generation::follow(
        &evidence,
        generation::Action::Retry,
        None,
        &ComputePool::single_threaded(),
    )
    .unwrap();
    store::enqueue_run(&auth, &account, &id(3), follow, Some(&evidence)).unwrap();
    let history = |auth: &Auth, account: &crate::auth::CurrentAccount, job| {
        let value = serde_json::to_value(super::history::list(auth, account).unwrap()).unwrap();
        value["runs"]
            .as_array()
            .unwrap()
            .iter()
            .find(|run| run["id"] == id(job))
            .unwrap()
            .clone()
    };
    assert_eq!(history(&auth, &account, 2)["provenance"]["sweep"], sweep);
    assert_eq!(
        history(&auth, &account, 3)["provenance"]["sourceJob"],
        id(2)
    );
    assert!(history(&auth, &account, 3)["provenance"]["sweep"].is_null());
    assert!(history(&auth, &account, 1)["provenance"]["sweep"].is_null());

    // The previous binary installs its view only if absent. The upgraded view
    // stays available to that binary's existing archive trigger.
    auth.db().execute_batch(legacy_view).unwrap();
    fixtures.advance(RETENTION_SECONDS + 1);
    write(&auth, |tx, now| Ok(super::retention::expire(tx, now)?)).unwrap();
    let upgraded = fixtures.reopen();
    let reopened_account = self::account(&upgraded);
    let archived = history(&upgraded, &reopened_account, 2);
    assert_eq!(archived["state"], "cancelled");
    assert_eq!(archived["available"], false);
    assert_eq!(archived["provenance"]["sweep"], sweep);
    assert!(archived["inputDigest"].is_null());
    let live_metadata: i64 = upgraded
        .db()
        .query_row(
            "SELECT count(*) FROM generation_sweep_points WHERE job_id = ?1",
            [id(2)],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(live_metadata, 0);
}

#[test]
#[ignore = "entry point for the crash-recovery test subprocess"]
fn worker_process_entry() {
    let data = env::var_os(RECOVERY_BUFFER).unwrap();
    let data = Path::new(&data);
    let auth = open(data, || START);
    let allow_stub = env::var(RECOVERY_STUB).as_deref() == Ok("1");
    worker::tick(&auth, allow_stub, || true).unwrap();
    let lost = worker::claim(&auth, allow_stub, || true).unwrap().unwrap();
    assert_eq!(lost.cursor, 64);
    fs::write(data.join("checkpoint-saved"), []).unwrap();
    loop {
        thread::park();
    }
}

#[test]
fn hard_kill_recovers_exact_stream_position_and_result() {
    let store = Store::new();
    let owner = store.owner("a");
    let draft = input(130, "A", 1);
    submit(&store.auth, owner, 1, &draft).unwrap();
    kill_after_checkpoint(&store, true);

    let reopened = store.reopen();
    assert_eq!(checkpoint(&reopened, owner, 1).0, 64);
    assert!(claim(&reopened).unwrap().is_none());
    store.advance(LEASE_SECONDS);
    tick(&reopened).unwrap();
    assert_eq!(checkpoint(&reopened, owner, 1).0, 128);
    tick(&reopened).unwrap();

    submit(&reopened, owner, 2, &draft).unwrap();
    for _ in 0..3 {
        tick(&reopened).unwrap();
    }
    let resumed = result(&reopened, owner, 1);
    assert_eq!(resumed, result(&reopened, owner, 2));
    let evidence: Value = serde_json::from_slice(&resumed).unwrap();
    assert_eq!(evidence["cursor"], 130);
    let expected: Vec<_> = (2..=34).map(|index| index * 4).collect();
    assert_eq!(evidence["retainedIds"], json!(expected));
}

fn kill_after_checkpoint(store: &Store, allow_stub: bool) {
    let mut child = Command::new(env::current_exe().unwrap())
        .args(["--ignored", "--exact", "jobs::tests::worker_process_entry"])
        .env(RECOVERY_BUFFER, store.dir.path())
        .env(RECOVERY_STUB, if allow_stub { "1" } else { "0" })
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    let ready = loop {
        if store.dir.path().join("checkpoint-saved").exists() {
            break true;
        }
        if child.try_wait().unwrap().is_some() || Instant::now() >= deadline {
            break false;
        }
        thread::sleep(Duration::from_millis(10));
    };
    if child.try_wait().unwrap().is_none() {
        child.kill().unwrap();
    }
    assert!(!child.wait().unwrap().success());
    assert!(
        ready,
        "worker never committed the checkpoint and acquired the lost lease"
    );
}

#[test]
fn production_recovers_weighted_evidence_byte_for_byte_after_a_hard_kill() {
    let store = Store::new();
    let owner = store.owner("a");
    let account = account(&store.auth);
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../../../libs/emotiona/contract/tests/fixtures/independent-lines.json"
    ))
    .unwrap();
    let draft = serde_json::value::to_raw_value(&fixture["authoring"]).unwrap();
    let submit = |auth: &Auth, job| {
        let plan = serde_json::from_value(json!({
            "cap":"2000000", "ranges":[],
            "exacts":[
                {"payout":"0", "probability":{"numerator":"1", "denominator":"9"}},
                {"payout":"1000000", "probability":{"numerator":"4", "denominator":"9"}},
                {"payout":"2000000", "probability":{"numerator":"4", "denominator":"9"}}
            ]
        }))
        .unwrap();
        let settings = emotiona_contract::generation::Settings {
            seed_prefix: [0; 24],
            seed_budget: 130,
            evidence_seeds: 0,
            enumeration_limit: 100,
            max_retained: 130,
            retention_policy: Default::default(),
        };
        let prepared = generation::prepare(Some(&draft), None, plan, settings, None).unwrap();
        store::enqueue_run(auth, &account, &id(job), prepared, None).unwrap()
    };
    assert_eq!(submit(&store.auth, 1).snapshot_hash, fixture["mathHash"]);
    kill_after_checkpoint(&store, false);
    let auth = store.reopen();
    assert_eq!(checkpoint(&auth, owner, 1).0, 64);
    assert!(worker::claim(&auth, false, || true).unwrap().is_none());
    store.advance(LEASE_SECONDS);
    worker::tick(&auth, false, || true).unwrap();
    worker::tick(&auth, false, || true).unwrap();
    let resumed = result(&auth, owner, 1);
    assert_eq!(report(&auth, owner, 1)["pool"]["searched"], 130);
    submit(&auth, 2);
    for _ in 0..3 {
        worker::tick(&auth, false, || true).unwrap();
    }
    assert_eq!(resumed, result(&auth, owner, 2));
    let evidence = store::evidence(&auth, &account, &id(1)).unwrap();
    let cache = worker::Checkpoints::default();
    let trace = cache.evidence(&auth, &account, evidence, Some(0)).unwrap();
    let round: Value = serde_json::from_slice(&trace).unwrap();
    assert_eq!(
        round["events"][17]["payload"]["columns"],
        fixture["zeroSeedColumns"]
    );
    assert_eq!(
        cache
            .evidence(
                &auth,
                &account,
                store::evidence(&auth, &account, &id(2)).unwrap(),
                Some(0),
            )
            .unwrap(),
        trace
    );
}

#[test]
fn alternating_generation_owners_keep_their_checkpoints_warm() {
    let store = Store::new();
    let auth = &store.auth;
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../../../libs/emotiona/contract/tests/fixtures/independent-lines.json"
    ))
    .unwrap();
    let draft = serde_json::value::to_raw_value(&fixture["authoring"]).unwrap();
    let plan = json!({
        "cap": "2000000",
        "ranges": [],
        "exacts": [{"payout": "0", "probability": {"numerator": "1", "denominator": "1"}}]
    });
    let jobs: Vec<_> = ["a", "b", "c", "d"]
        .into_iter()
        .enumerate()
        .map(|(index, name)| {
            if index > 0 {
                auth.create_member(name, "test").unwrap();
            }
            let session = auth.sign_in(name, "test", "127.0.0.1").unwrap();
            let account = auth.authenticate(&session.token).unwrap().unwrap();
            let settings = emotiona_contract::generation::Settings {
                seed_prefix: [0; 24],
                seed_budget: if index == 0 { 64 } else { 4096 },
                evidence_seeds: 0,
                enumeration_limit: 100,
                max_retained: if index == 0 { 64 } else { 1024 },
                retention_policy: Default::default(),
            };
            let prepared = generation::prepare(
                Some(&draft),
                None,
                serde_json::from_value(plan.clone()).unwrap(),
                settings,
                None,
            )
            .unwrap();
            let job = id(index + 1);
            store::enqueue_run(auth, &account, &job, prepared, None).unwrap();
            (account, job)
        })
        .collect();
    let cache = worker::Checkpoints::default();
    for round in 1..=64 {
        let batches = if round == 1 { 4 } else { 3 };
        for _ in 0..batches {
            worker::tick_with_cache(auth, false, &cache, || true).unwrap();
            store.advance(1);
        }
        for (account, job) in &jobs[1..] {
            let evidence = store::evidence(auth, account, job).unwrap();
            assert_eq!(evidence.job.cursor, round * 64);
            assert!(
                cache.is_warm(&evidence.checkpoint_digest),
                "owner {} would cold-replay {} previously scanned seeds",
                account.account_id,
                evidence.job.cursor
            );
        }
    }
    let (account, job) = &jobs[0];
    let finished = store::evidence(auth, account, job).unwrap();
    assert_eq!(finished.job.cursor, 64);
    assert!(cache.is_warm(&finished.checkpoint_digest));
}

#[test]
fn delayed_evidence_read_serves_its_cursor_without_rewarming_a_predecessor() {
    let store = Store::new();
    let auth = &store.auth;
    let account = account(auth);
    let job = id(1);
    real(auth, &account, 1, 130).unwrap();
    let cache = worker::Checkpoints::default();
    worker::tick_with_cache(auth, false, &cache, || true).unwrap();

    thread::scope(|scope| {
        let (snapshot_tx, snapshot_rx) = mpsc::channel();
        let (published_tx, published_rx) = mpsc::channel();
        let cache = &cache;
        let store = &store;
        let account = &account;
        let job = &job;
        let read = scope.spawn(move || {
            let auth = store.reopen();
            let evidence = store::evidence(&auth, account, job).unwrap();
            snapshot_tx
                .send(evidence.checkpoint_digest.clone())
                .unwrap();
            published_rx.recv().unwrap();
            cache.evidence(&auth, account, evidence, None).unwrap()
        });
        let predecessor = snapshot_rx.recv().unwrap();
        assert!(cache.is_warm(&predecessor));
        worker::tick_with_cache(auth, false, cache, || true).unwrap();
        published_tx.send(()).unwrap();

        let old: Value = serde_json::from_slice(&read.join().unwrap()).unwrap();
        assert_eq!(old["pool"]["searched"], 64);
        assert!(!cache.is_warm(&predecessor));
        let evidence = store::evidence(auth, account, job).unwrap();
        assert!(cache.is_warm(&evidence.checkpoint_digest));
        let current: Value =
            serde_json::from_slice(&cache.evidence(auth, account, evidence, None).unwrap())
                .unwrap();
        assert_eq!(current["pool"]["searched"], 128);
    });
}

#[test]
fn stale_and_failed_publishers_leave_the_committed_checkpoint_warm() {
    let store = Store::new();
    let auth = &store.auth;
    let account = account(auth);
    let job = id(1);
    real(auth, &account, 1, 130).unwrap();
    let cache = worker::Checkpoints::default();
    let lost = worker::claim(auth, false, || true).unwrap().unwrap();
    let (stale_progress, stale_verified) = worker::evaluate_cached(&lost, &cache);
    let stale_digest = stale_verified.as_ref().unwrap().0.clone();

    store.advance(LEASE_SECONDS);
    for _ in 0..2 {
        worker::tick_with_cache(auth, false, &cache, || true).unwrap();
    }
    let evidence = store::evidence(auth, &account, &job).unwrap();
    assert_eq!(evidence.job.cursor, 128);
    let current = evidence.checkpoint_digest;
    assert!(!worker::publish_cached(auth, &lost, &cache, stale_progress, stale_verified).unwrap());
    assert!(!cache.is_warm(&stale_digest));
    assert!(cache.is_warm(&current));

    auth.db()
        .execute_batch(
            "CREATE TEMP TRIGGER reject_result BEFORE INSERT ON generation_artifacts
             WHEN NEW.kind = 'result' BEGIN SELECT RAISE(ABORT, 'test disk failure'); END;",
        )
        .unwrap();
    let lease = worker::claim(auth, false, || true).unwrap().unwrap();
    let (progress, verified) = worker::evaluate_cached(&lease, &cache);
    let rejected_digest = verified.as_ref().unwrap().0.clone();
    assert!(matches!(
        worker::publish_cached(auth, &lease, &cache, progress, verified),
        Err(Error::Storage(_))
    ));
    assert!(!cache.is_warm(&rejected_digest));
    assert!(cache.is_warm(&current));
    assert_eq!(
        store::evidence(auth, &account, &job)
            .unwrap()
            .checkpoint_digest,
        current
    );
}

#[test]
fn real_pause_and_cancel_fence_concurrent_writes_and_retry_keeps_evidence() {
    let store = Store::new();
    let auth = &store.auth;
    let owner = store.owner("a");
    let account = account(auth);
    real(auth, &account, 1, 130).unwrap();
    worker::tick(auth, false, || true).unwrap();
    let before = checkpoint(auth, owner, 1);
    let other = store.reopen();
    let lease = worker::claim(&other, false, || true).unwrap().unwrap();
    assert_eq!(
        store::pause(auth, &account, &id(1), true).unwrap().state,
        "paused"
    );
    assert!(worker::claim(&other, false, || true).unwrap().is_none());
    assert!(!publish(&other, &lease, evaluate(&lease)).unwrap());
    assert_eq!(
        store::pause(auth, &account, &id(1), false).unwrap().state,
        "queued"
    );
    let lease = worker::claim(&other, false, || true).unwrap().unwrap();
    let cancelled = store::cancel(auth, &account, &id(1), false).unwrap();
    assert_eq!(
        (cancelled.state.as_str(), cancelled.cursor),
        ("cancelled", 64)
    );
    assert!(!publish(&other, &lease, evaluate(&lease)).unwrap());
    let evidence = store::evidence(auth, &account, &id(1)).unwrap();
    assert_eq!(evidence.checkpoint, before.1);
    let prepared = generation::follow(
        &evidence,
        generation::Action::Retry,
        None,
        &ComputePool::single_threaded(),
    )
    .unwrap();
    let retried = store::enqueue_run(auth, &account, &id(2), prepared, Some(&evidence)).unwrap();
    assert_eq!(retried.cursor, 64);
    worker::tick(&other, false, || true).unwrap();
    worker::tick(&other, false, || true).unwrap();
    let generated = report(auth, owner, 2);
    let outcomes = generated["pool"]["buckets"][0]["outcomes"]
        .as_array()
        .unwrap();
    let ordinals: Vec<_> = outcomes
        .iter()
        .map(|outcome| outcome["ordinal"].as_u64().unwrap())
        .collect();
    assert_eq!(ordinals, (0..130).collect::<Vec<_>>());
}

#[test]
fn repeated_live_pauses_preserve_crash_allowance_and_debit_work() {
    let store = Store::new();
    let auth = &store.auth;
    let owner = store.owner("a");
    let account = account(auth);
    let other = store.reopen();
    real(auth, &account, 1, 65).unwrap();
    for _ in 0..2 {
        store::pause(auth, &account, &id(1), true).unwrap();
    }
    assert!(worker::claim(&other, false, || true).unwrap().is_none());
    store::pause(auth, &account, &id(1), false).unwrap();
    worker::tick(&other, false, || true).unwrap();
    let before = checkpoint(auth, owner, 1);
    assert_eq!(before.0, 64);
    let mut revoked = None;
    for _ in 0..7 {
        let lease = worker::claim(&other, false, || true).unwrap().unwrap();
        if let Some(previous) = revoked {
            assert!(!publish(&other, &previous, evaluate(&previous)).unwrap());
        }
        assert_eq!(lease.cursor, 64);
        for _ in 0..2 {
            store::pause(auth, &account, &id(1), true).unwrap();
            assert!(!publish(&other, &lease, evaluate(&lease)).unwrap());
        }
        store::pause(auth, &account, &id(1), false).unwrap();
        assert!(!publish(&other, &lease, evaluate(&lease)).unwrap());
        assert_eq!(checkpoint(auth, owner, 1).1, before.1);
        revoked = Some(lease);
    }
    worker::tick(&other, false, || true).unwrap();
    assert_eq!(checkpoint(auth, owner, 1).2, "succeeded");
    let usage = write(auth, |tx, now| Ok(store::work_usage(tx, owner, now)?)).unwrap();
    assert_eq!(usage, (9, 9));
    real(auth, &account, 2, 65).unwrap();
    for _ in 0..2 {
        worker::tick(&other, false, || true).unwrap();
    }
    assert_eq!(result(auth, owner, 1), result(auth, owner, 2));
}

#[test]
fn pausing_an_expired_lease_still_consumes_crash_allowance() {
    let store = Store::new();
    let auth = &store.auth;
    let owner = store.owner("a");
    let account = account(auth);
    let other = store.reopen();
    real(auth, &account, 1, 1).unwrap();
    for _ in 0..5 {
        let lease = worker::claim(&other, false, || true).unwrap().unwrap();
        store.advance(LEASE_SECONDS);
        for _ in 0..2 {
            store::pause(auth, &account, &id(1), true).unwrap();
        }
        store::pause(auth, &account, &id(1), false).unwrap();
        assert!(!publish(&other, &lease, evaluate(&lease)).unwrap());
    }
    assert!(worker::claim(&other, false, || true).unwrap().is_none());
    assert_eq!(checkpoint(auth, owner, 1).3.as_deref(), Some("work_limit"));
}

#[test]
fn reused_stub_queue_preserves_rows_and_production_capacity() {
    let store = Store::new();
    let owner = store.owner("a");
    let draft = input(70, "A", 1);
    for job in 1..=4 {
        submit(&store.auth, owner, job, &draft).unwrap();
    }
    let lost = claim(&store.auth).unwrap().unwrap();
    let auth = store.reopen();
    let account = account(&auth);
    assert!(matches!(
        store::get(&auth, &account, &id(1), false),
        Err(Error::Missing)
    ));
    real(&auth, &account, 5, 1).unwrap();
    store.advance(LEASE_SECONDS);
    worker::tick(&auth, false, || true).unwrap();
    assert_eq!(checkpoint(&auth, owner, 5).2, "succeeded");
    assert!(!publish(&auth, &lost, evaluate(&lost)).unwrap());
    assert!(worker::claim(&auth, false, || true).unwrap().is_none());
    for job in 1..=4 {
        assert_eq!(checkpoint(&auth, owner, job).0, 0);
        assert!(store::artifact(&auth, &account, &id(job), "input", true).is_ok());
    }
    assert!(matches!(
        submit(&auth, owner, 6, &draft),
        Err(Error::Limit("queue"))
    ));
}

#[test]
#[ignore = "release-mode timing probe for wide generation recovery and inspection"]
fn wide_generation_recovery_timing() {
    let mut draft = input(1, "A", 1)["draft"].clone();
    draft["modes"][0]["symbols"] = json!(["A", "B"]);
    let fixed = vec!["A"; 10];
    draft["modes"][0]["strips"] = json!([
        ["A", "A", "A", "A", "A", "B", "B", "B", "B", "B"],
        fixed,
        fixed,
        fixed,
        ["A"],
    ]);
    let lines: Vec<_> = (0..243)
        .map(|index| {
            let rows: Vec<_> = (0..5).map(|place| index / 3_u32.pow(place) % 3).collect();
            json!({"id": format!("path-{index:03}"), "rows": rows})
        })
        .collect();
    draft["modes"][0]["lines"] = json!(lines);
    let draft = serde_json::value::to_raw_value(&draft).unwrap();
    let plan = serde_json::from_value(json!({
        "cap":"500000000",
        "exacts":[{"payout":"486000000", "probability":{"numerator":"1","denominator":"1"}}],
        "ranges":[]
    }))
    .unwrap();
    let settings = emotiona_contract::generation::Settings {
        seed_prefix: [0; 24],
        seed_budget: 4096,
        evidence_seeds: 0,
        enumeration_limit: 10000,
        max_retained: 3000,
        retention_policy: Default::default(),
    };
    let prepared = generation::prepare(Some(&draft), None, plan, settings, None).unwrap();
    let bytes = &prepared.job.bytes;
    let hash = &prepared.job.snapshot_hash;
    let pool = ComputePool::single_threaded();
    let mut checkpoint = prepared.checkpoint;
    let mut warm = None;
    for cursor in (0..4032).step_by(64) {
        let (progress, verified) =
            generation::evaluate(bytes, hash, 4096, cursor, &checkpoint, warm, &pool).unwrap();
        assert_eq!(progress.cursor, cursor + 64);
        checkpoint = progress.ids;
        warm = Some(verified);
    }
    let started = Instant::now();
    let (cold, _) =
        generation::evaluate(bytes, hash, 4096, 4032, &checkpoint, None, &pool).unwrap();
    let cold_time = started.elapsed();
    let (completed, _) =
        generation::evaluate(bytes, hash, 4096, 4032, &checkpoint, warm.clone(), &pool).unwrap();
    assert_eq!(cold.result, completed.result);
    let started = Instant::now();
    let restored =
        generation::VerifiedProgress::restore_with_pool(bytes, hash, 4032, &checkpoint, &pool)
            .unwrap();
    let progress = restored.progress().unwrap();
    let cold_progress = started.elapsed();
    let warm = warm.unwrap();
    let started = Instant::now();
    let warm_progress = warm.progress().unwrap();
    let warm_progress_time = started.elapsed();
    assert_eq!(progress, warm_progress);
    let progress: Value = serde_json::from_slice(&progress).unwrap();
    let retained = progress["pool"]["buckets"][0]["outcomes"]
        .as_array()
        .unwrap();
    let ordinal = retained[0]["ordinal"].as_u64().unwrap() as u32;
    let started = Instant::now();
    let cold_trace =
        generation::VerifiedProgress::restore_with_pool(bytes, hash, 4032, &checkpoint, &pool)
            .unwrap()
            .trace(ordinal)
            .unwrap();
    let cold_trace_time = started.elapsed();
    let started = Instant::now();
    let warm_trace = warm.trace(ordinal).unwrap();
    let warm_trace_time = started.elapsed();
    assert_eq!(cold_trace, warm_trace);
    eprintln!(
        "243 lines, 10,000 stop combinations, cursor 4032, {} retained: cold batch={cold_time:?}, progress cold/warm={cold_progress:?}/{warm_progress_time:?}, trace cold/warm={cold_trace_time:?}/{warm_trace_time:?}, lease={LEASE_SECONDS}s",
        retained.len()
    );
}

fn real_per_bucket(
    auth: &Auth,
    account: &crate::auth::CurrentAccount,
    job: usize,
    seeds: u32,
    max_retained: u32,
) -> Result<store::Job> {
    let draft = serde_json::value::to_raw_value(&input(1, "A", 1)["draft"])?;
    let plan = serde_json::from_value(json!({
        "cap":"5000000",
        "exacts":[{"payout":"2000000", "probability":{"numerator":"1","denominator":"1"}}],
        "ranges":[]
    }))?;
    let settings = emotiona_contract::generation::Settings {
        seed_prefix: [0; 24],
        seed_budget: seeds,
        evidence_seeds: 0,
        enumeration_limit: 1,
        max_retained,
        retention_policy: emotiona_contract::generation::RetentionPolicy::PerBucket,
    };
    let prepared = generation::prepare(Some(&draft), None, plan, settings, None)?;
    store::enqueue_run(auth, account, &id(job), prepared, None)
}

#[test]
fn real_quota_refuses_growth_and_reclaims_only_expired_evidence() {
    let store = Store::new();
    let auth = &store.auth;
    let account = account(auth);
    for job in 1..=10 {
        real_per_bucket(auth, &account, job, 10_000, 9_999).unwrap();
        store::cancel(auth, &account, &id(job), false).unwrap();
    }
    let evidence = store::evidence(auth, &account, &id(10)).unwrap();
    let prepared = generation::follow(
        &evidence,
        generation::Action::Extend {
            seed_budget: 10_000,
            max_retained: Some(10_000),
        },
        None,
        &ComputePool::single_threaded(),
    )
    .unwrap();
    assert!(matches!(
        store::enqueue_run(auth, &account, &id(11), prepared, Some(&evidence)),
        Err(Error::Limit("storage_bytes"))
    ));
    assert_eq!(
        store::evidence(auth, &account, &id(10)).unwrap().checkpoint,
        evidence.checkpoint
    );
    store.advance(RETENTION_SECONDS);
    worker::tick(auth, false, || true).unwrap();
    let account = self::account(auth);
    real_per_bucket(auth, &account, 11, 10_000, 10_000).unwrap();
    assert!(matches!(
        store::evidence(auth, &account, &id(1)),
        Err(Error::Missing)
    ));
    assert!(matches!(real(auth, &account, 1, 1), Err(Error::Conflict)));
}

#[test]
fn production_worker_skips_legacy_stub_even_when_claiming_older_work() {
    let store = Store::new();
    let owner = store.owner("a");
    submit(&store.auth, owner, 1, &input(70, "A", 1)).unwrap();
    let lease = claim(&store.auth).unwrap().unwrap();
    assert!(publish(&store.auth, &lease, evaluate(&lease)).unwrap());
    let lost = claim(&store.auth).unwrap().unwrap();
    assert_eq!(lost.cursor, 64);
    store.advance(LEASE_SECONDS);
    let auth = store.reopen();
    submit(&auth, owner, 2, &optimizer_input(16, 2, 4)).unwrap();
    worker::tick(&auth, false, || true).unwrap();
    assert_eq!(checkpoint(&auth, owner, 1).0, 64);
    assert_eq!(report(&auth, owner, 2)["stopReason"], "space-exhausted");
    assert!(worker::claim(&auth, false, || true).unwrap().is_none());
}

#[test]
fn reclassifying_completed_positions_can_retain_a_previously_unweighted_seed() {
    let store = Store::new();
    let auth = &store.auth;
    let owner = store.owner("a");
    let account = account(auth);
    // The shared reference round at ordinal zero credits 7× after the cap.
    let draft: Box<serde_json::value::RawValue> = serde_json::from_str(include_str!(
        "../../../../../libs/emotiona/contract/tests/fixtures/seeded-lines-v1.json"
    ))
    .unwrap();
    let plan = |payout: &str| {
        serde_json::from_value(json!({
            "cap":"7000000",
            "exacts":[{"payout":payout,"probability":{"numerator":"1","denominator":"1"}}],
            "ranges":[]
        }))
        .unwrap()
    };
    let settings = emotiona_contract::generation::Settings {
        seed_prefix: [0; 24],
        seed_budget: 1,
        evidence_seeds: 0,
        enumeration_limit: 72,
        max_retained: 1,
        retention_policy: Default::default(),
    };
    let prepared = generation::prepare(Some(&draft), None, plan("0"), settings, None).unwrap();
    let source = store::enqueue_run(auth, &account, &id(1), prepared, None).unwrap();
    worker::tick(auth, false, || true).unwrap();
    assert_eq!(
        report(auth, owner, 1)["pool"]["buckets"][0]["outcomes"],
        json!([])
    );
    let evidence = store::evidence(auth, &account, &id(1)).unwrap();
    let prepared = generation::follow(
        &evidence,
        generation::Action::Reclassify {
            plan: plan("7000000"),
            math_hash: source.snapshot_hash.clone(),
        },
        None,
        &ComputePool::single_threaded(),
    )
    .unwrap();
    let reclassified =
        store::enqueue_run(auth, &account, &id(2), prepared, Some(&evidence)).unwrap();
    assert_eq!(
        (reclassified.state.as_str(), reclassified.cursor),
        ("succeeded", 1)
    );
    assert_eq!(
        report(auth, owner, 2)["pool"]["buckets"][0]["outcomes"][0]["payout"],
        "7000000"
    );
}

#[test]
fn reclassifying_keeps_the_probe_evidence_of_an_until_no_win_run() {
    use emotiona_contract::generation::RetentionPolicy;

    // With prefix [4; 24], seed 0 rolls A X A and seed 7 rolls A A A, which
    // never stops winning on an all-A refill.
    let draft = |until_no_win: bool| {
        serde_json::value::to_raw_value(&json!({
            "version": 1, "evaluatorVersion": 8, "streamVersion": 1,
            "id": "pay-once-probe-check", "modeId": "base",
            "dimensions": { "reels": 3, "rows": 1 },
            "modes": [{
                "id": "base", "symbols": ["A", "X"],
                "independentWeights": [["A", 1], ["X", 1]],
                "lines": [], "awards": [],
                "winRules": {
                    "between": "sum", "stack": "highest", "wilds": [], "multipliers": [],
                    "rules": [{
                        "id": "pay-a", "kind": "ways", "direction": "left-to-right",
                        "minimum": 3, "priority": 10, "exclusive": false, "overlap": true,
                        "within": "sum", "symbols": ["A"],
                        "awards": [{ "count": 3, "amount": "1000000" }], "payOnce": true
                    }]
                },
                "gridEffects": {
                    "repeat": "cascade", "limit": if until_no_win { 32 } else { 8 }, "untilNoWin": until_no_win,
                    "refill": [["A", 1]], "actions": []
                }
            }]
        }))
        .unwrap()
    };
    let plan = || {
        serde_json::from_value(json!({
            "cap": "50000000",
            "exacts": [{ "payout": "0", "probability": { "numerator": "1", "denominator": "1" } }],
            "ranges": []
        }))
        .unwrap()
    };
    let pool = ComputePool::single_threaded();
    for (until_no_win, retention_policy) in [
        (true, RetentionPolicy::PerBucket),
        (true, RetentionPolicy::GlobalLimit),
        (false, RetentionPolicy::PerBucket),
        (false, RetentionPolicy::GlobalLimit),
    ] {
        let case = format!("untilNoWin {until_no_win}, {retention_policy:?}");
        let per_bucket = retention_policy == RetentionPolicy::PerBucket;
        let store = Store::new();
        let auth = &store.auth;
        let owner = store.owner("a");
        let account = account(auth);
        let settings = emotiona_contract::generation::Settings {
            seed_prefix: [4; 24],
            seed_budget: 8,
            evidence_seeds: 8,
            enumeration_limit: 100,
            max_retained: if per_bucket { 1 } else { 8 },
            retention_policy,
        };
        let prepared =
            generation::prepare(Some(&draft(until_no_win)), None, plan(), settings, None).unwrap();
        let source = store::enqueue_run(auth, &account, &id(1), prepared, None).unwrap();
        // A per-bucket run saturates on its first seed. The global run is
        // stopped before it searches anything.
        if per_bucket {
            worker::tick(auth, false, || true).unwrap();
        } else {
            store::cancel(auth, &account, &id(1), false).unwrap();
        }
        let searched = u32::from(per_bucket);
        assert_eq!(checkpoint(auth, owner, 1).0, searched, "{case}");

        let evidence = store::evidence(auth, &account, &id(1)).unwrap();
        let prepared = generation::follow(
            &evidence,
            generation::Action::Reclassify {
                plan: plan(),
                math_hash: source.snapshot_hash.clone(),
            },
            None,
            &pool,
        )
        .unwrap();
        store::enqueue_run(auth, &account, &id(2), prepared, Some(&evidence)).unwrap();
        worker::tick(auth, false, || true).unwrap();
        assert_eq!(checkpoint(auth, owner, 2).2, "succeeded", "{case}");

        // Reopen the stored run and ask the export boundary.
        let evidence = store::evidence(auth, &account, &id(2)).unwrap();
        let reopened = generation::VerifiedProgress::restore_with_pool(
            &evidence.input,
            &evidence.job.snapshot_hash,
            evidence.job.cursor,
            &evidence.checkpoint,
            &pool,
        )
        .unwrap();
        let readiness = reopened.package_readiness(&pool).unwrap();
        assert_eq!(readiness["developmentBlock"], Value::Null, "{case}");
        let origin = emotiona_export::Origin {
            run_id: id(2),
            revision_id: None,
            input_digest: "a".repeat(64),
            result_digest: "b".repeat(64),
        };
        let export = reopened.stage_package(
            emotiona_export::Kind::Verified,
            origin,
            Default::default(),
            None,
            32 << 20,
        );
        if until_no_win {
            let block = readiness["verifiedBlock"].as_str().unwrap_or_default();
            assert!(block.contains("unclassified"), "{case}: {readiness}");
            assert!(
                matches!(&export, Err(Error::ExportBlocked(why)) if why.contains("unclassified")),
                "{case}"
            );
        } else {
            assert_eq!(readiness["verifiedBlock"], Value::Null, "{case}");
            assert!(export.is_ok(), "{case}");
        }
        let kept_evidence = if until_no_win { 8 } else { searched };
        assert_eq!(
            report(auth, owner, 2)["settings"]["evidenceSeeds"],
            kept_evidence,
            "{case}"
        );
    }
}

#[tokio::test]
async fn idle_poll_keeps_the_only_run_slot_free_and_reclaims_expired_jobs() {
    let store = Store::new();
    let owner = store.owner("a");
    submit(&store.auth, owner, 1, &input(1, "A", 1)).unwrap();
    tick(&store.auth).unwrap();
    store.advance(RETENTION_SECONDS);

    let limit = Arc::new(Semaphore::new(1));
    let slots = limit.clone();
    let time = store.clock.clone();
    let (send, receive) = oneshot::channel();
    let first_poll = std::sync::Mutex::new(Some(send));
    let auth = store.auth.clone().with_clock(Clock::new(move || {
        if let Some(send) = first_poll.lock().unwrap().take() {
            let _ = send.send(slots.available_permits());
        }
        UNIX_EPOCH + Duration::from_secs(time.load(Ordering::SeqCst).try_into().unwrap())
    }));
    let task = tokio::spawn(run(auth, limit, true, Arc::default()));
    let free_slots = tokio::time::timeout(Duration::from_secs(5), receive)
        .await
        .unwrap()
        .unwrap();
    // The first poll samples time inside its database transaction, so querying
    // through the same connection waits for that poll to commit cleanup.
    let jobs: i64 = store
        .auth
        .db()
        .query_row("SELECT count(*) FROM generation_jobs", [], |row| row.get(0))
        .unwrap();
    task.abort();
    let _ = task.await;

    assert_eq!(jobs, 0);
    assert_eq!(free_slots, 1, "an idle poll occupied the only run slot");
}

#[tokio::test]
async fn contended_worker_cleans_up_and_queues_for_the_next_run_slot() {
    let store = Store::new();
    let owner = store.owner("a");
    let draft = input(1, "A", 1);
    submit(&store.auth, owner, 1, &draft).unwrap();
    tick(&store.auth).unwrap();
    submit(&store.auth, owner, 2, &draft).unwrap();
    store.advance(RETENTION_SECONDS);

    let limit = Arc::new(Semaphore::new(1));
    let held = limit.try_acquire().unwrap();
    let time = store.clock.clone();
    let (send, receive) = oneshot::channel();
    let second_poll = std::sync::Mutex::new(Some(send));
    let polls = AtomicI64::new(0);
    let auth = store.auth.clone().with_clock(Clock::new(move || {
        if polls.fetch_add(1, Ordering::SeqCst) == 1 {
            let _ = second_poll.lock().unwrap().take().unwrap().send(());
        }
        UNIX_EPOCH + Duration::from_secs(time.load(Ordering::SeqCst).try_into().unwrap())
    }));
    let task = tokio::spawn(run(auth, limit.clone(), true, Arc::default()));
    tokio::time::timeout(Duration::from_secs(5), receive)
        .await
        .unwrap()
        .unwrap();
    let jobs: i64 = store
        .auth
        .db()
        .query_row("SELECT count(*) FROM generation_jobs", [], |row| row.get(0))
        .unwrap();
    assert_eq!(jobs, 1);
    assert_eq!(checkpoint(&store.auth, owner, 2).2, "queued");

    drop(held);
    assert!(
        limit.try_acquire().is_err(),
        "a new request skipped the waiting worker"
    );
    let _slot = tokio::time::timeout(Duration::from_secs(5), limit.acquire())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(checkpoint(&store.auth, owner, 2).2, "succeeded");
    task.abort();
    let _ = task.await;
}

#[test]
fn password_reset_preserves_an_active_batch() {
    let store = Store::new();
    let owner = store.owner("a");
    submit(&store.auth, owner, 1, &input(1, "A", 1)).unwrap();
    let lease = claim(&store.auth).unwrap().unwrap();

    store.auth.reset_password("a", "test").unwrap();

    assert!(publish(&store.auth, &lease, evaluate(&lease)).unwrap());
    assert_eq!(checkpoint(&store.auth, owner, 1).2, "succeeded");
}

#[test]
fn cancelling_a_claimed_job_frees_queue_capacity_but_fences_its_batch() {
    let store = Store::new();
    let auth = &store.auth;
    let owner = store.owner("a");
    let session = auth.sign_in("a", "test", "127.0.0.1").unwrap();
    let account = auth.authenticate(&session.token).unwrap().unwrap();
    let draft = input(1, "A", 1);
    for job in 1..=4 {
        submit(auth, owner, job, &draft).unwrap();
    }
    let limit = Semaphore::new(1);
    let mut permit = None;
    let lease = worker::claim(auth, true, || {
        permit = limit.try_acquire().ok();
        permit.is_some()
    })
    .unwrap()
    .unwrap();

    let cancelled = store::cancel(auth, &account, &lease.id, true).unwrap();
    assert_eq!(
        (cancelled.state.as_str(), cancelled.cursor),
        ("cancelled", 0)
    );
    submit(auth, owner, 5, &draft).unwrap();
    assert!(!publish(auth, &lease, evaluate(&lease)).unwrap());
    assert!(
        worker::claim(auth, true, || limit.try_acquire().is_ok())
            .unwrap()
            .is_none()
    );
    let (owner_batches, _) = write(auth, |tx, now| Ok(store::work_usage(tx, owner, now)?)).unwrap();
    assert_eq!(owner_batches, 1);

    drop(permit);
    assert_eq!(limit.available_permits(), 1);
    tick(auth).unwrap();
    assert_eq!(checkpoint(auth, owner, 2).2, "succeeded");
}

#[test]
fn expired_writer_is_fenced_before_and_after_reclaim() {
    let store = Store::new();
    let owner = store.owner("a");
    submit(&store.auth, owner, 1, &input(70, "A", 1)).unwrap();
    let first = claim(&store.auth).unwrap().unwrap();
    let other = store.reopen();
    store.advance(LEASE_SECONDS);
    assert!(!publish(&store.auth, &first, evaluate(&first)).unwrap());
    let second = claim(&other).unwrap().unwrap();
    assert_eq!(second.cursor, 0);
    assert!(publish(&other, &second, evaluate(&second)).unwrap());
    assert!(!publish(&store.auth, &first, evaluate(&first)).unwrap());
    assert_eq!(checkpoint(&other, owner, 1).0, 64);
}

fn optimizer_input(iterations: u32, stops: usize, max_award: u32) -> Value {
    let mut draft = input(1, "A", stops);
    let mode = &mut draft["draft"]["modes"][0];
    mode["symbols"] = json!(["A", "B"]);
    mode["strips"][0][0] = json!("B");
    draft["driver"] = json!("lines-optimizer-v1");
    draft["draft"]["targetHash"] = json!("a".repeat(64));
    draft["settings"] = json!({
        "iterations": iterations, "samples": 32, "sampleSeed": vec![7; 32],
        "cap": "5000000", "targetRtp": "1500000",
        "awards": [{
            "symbolId": "A", "count": 5, "min": "1000000",
            "max": (u64::from(max_award) * 1_000_000).to_string(), "increment": "1000000"
        }]
    });
    draft
}

fn report(auth: &Auth, owner: i64, job: usize) -> Value {
    serde_json::from_slice(&result(auth, owner, job)).unwrap()
}

#[test]
fn optimizer_matches_hand_enumerated_payouts_and_filters_constraints() {
    let store = Store::new();
    let auth = &store.auth;
    let owner = store.owner("a");
    let mut draft = optimizer_input(16, 2, 4);
    // Exactly half of the 32 stop tuples show A on all reels. A 3x award
    // gives 48 total wager units, for 1.5x mean and a 50% hit rate.
    let admitted = submit(auth, owner, 1, &draft).unwrap();
    tick(auth).unwrap();
    let output = report(auth, owner, 1);
    assert_eq!(output["method"], "exact");
    assert_eq!(output["snapshotHash"], admitted.snapshot_hash);
    assert_eq!(output["targetHash"], "a".repeat(64));
    assert_eq!(output["stopReason"], "space-exhausted");
    assert_eq!(output["baselineMetrics"]["totalUnits"], "32000000");
    let best = &output["ranked"][0];
    assert_eq!(best["edits"]["awards"][0]["amount"], "3000000");
    assert_eq!(best["metrics"]["totalUnits"], "48000000");
    assert_eq!(best["metrics"]["rounds"], 32);
    assert_eq!(best["metrics"]["hits"], 16);
    assert_ne!(best["snapshotHash"], admitted.snapshot_hash);
    let unconstrained_fit = best["snapshotHash"].clone();
    let equal_gap = &output["ranked"].as_array().unwrap()[1..3];
    assert!(equal_gap[0]["snapshotHash"].as_str() < equal_gap[1]["snapshotHash"].as_str());
    assert_eq!(
        output["convergence"][1]["snapshotHash"],
        best["snapshotHash"]
    );

    draft["settings"]["constraints"] = json!({"maxRtp":"1000000","requiredPayouts":["2000000"]});
    submit(auth, owner, 2, &draft).unwrap();
    tick(auth).unwrap();
    let output = report(auth, owner, 2);
    let feasible = output["ranked"].as_array().unwrap();
    // The best unconstrained fit is over the hard cap and cannot be ranked.
    assert!(
        !feasible
            .iter()
            .any(|candidate| candidate["snapshotHash"] == unconstrained_fit)
    );
    assert_eq!(feasible.len(), 1);
    assert_eq!(feasible[0]["snapshotHash"], admitted.snapshot_hash);
    assert_eq!(output["rejections"]["rtp-bounds"], 2);
    assert_eq!(output["rejections"]["required-payout-missing"], 1);
}

#[test]
fn optimizer_reopens_comparable_samples_and_preserves_partial_evidence_on_timeout() {
    let store = Store::new();
    let owner = store.owner("a");
    let draft = optimizer_input(80, 5, 100);
    submit(&store.auth, owner, 1, &draft).unwrap();
    tick(&store.auth).unwrap();
    assert_eq!(checkpoint(&store.auth, owner, 1).0, 64);
    let auth = store.reopen();
    tick(&auth).unwrap();
    let first = result(&auth, owner, 1);
    submit(&auth, owner, 2, &draft).unwrap();
    tick(&auth).unwrap();
    tick(&auth).unwrap();
    assert_eq!(result(&auth, owner, 2), first);
    let output = report(&auth, owner, 2);
    assert_eq!(output["stopReason"], "iteration-limit");
    assert_eq!(output["method"], "sampled");
    assert_eq!(output["roundsPerCandidate"], 32);
    assert!(
        output["ranked"]
            .as_array()
            .unwrap()
            .iter()
            .all(|candidate| { candidate["metrics"]["hits"] == output["baselineMetrics"]["hits"] })
    );

    let mut timed = draft;
    timed["settings"]["maxSeconds"] = json!(5);
    submit(&auth, owner, 3, &timed).unwrap();
    tick(&auth).unwrap();
    store.advance(5);
    tick(&auth).unwrap();
    let (cursor, _, state, failure) = checkpoint(&auth, owner, 3);
    assert_eq!(cursor, 64);
    assert_eq!(state, "failed");
    assert_eq!(failure.as_deref(), Some("time_limit"));
    let partial = report(&auth, owner, 3);
    assert_eq!(partial["stopReason"], "time-limit");
    assert_eq!(partial["ranked"].as_array().unwrap().len(), 64);
    assert_eq!(partial["baselineMetrics"], output["baselineMetrics"]);
}

#[test]
fn optimizer_all_locked_is_a_no_op_and_cancel_fences_publication() {
    let store = Store::new();
    let auth = &store.auth;
    let owner = store.owner("a");
    let mut draft = optimizer_input(16, 2, 4);
    draft["settings"]["awards"] = json!([]);
    draft["settings"]["counts"] = json!([
        {"reel":0,"symbolId":"A","min":0,"max":2},
        {"reel":0,"symbolId":"B","min":0,"max":2}
    ]);
    draft["settings"]["countLocks"] = json!([{"reel":0,"symbolId":"B","count":1}]);
    let admitted = submit(auth, owner, 1, &draft).unwrap();
    tick(auth).unwrap();
    let output = report(auth, owner, 1);
    assert_eq!(output["stopReason"], "no-adjustable-parameters");
    assert_eq!(output["ranked"].as_array().unwrap().len(), 1);
    assert_eq!(output["ranked"][0]["snapshotHash"], admitted.snapshot_hash);
    assert_eq!(
        output["ranked"][0]["edits"],
        json!({"awards":[],"counts":[]})
    );

    let draft = optimizer_input(80, 5, 100);
    submit(auth, owner, 2, &draft).unwrap();
    tick(auth).unwrap();
    let lease = claim(auth).unwrap().unwrap();
    let progress = evaluate(&lease).unwrap();
    let session = auth.sign_in("a", "test", "127.0.0.1").unwrap();
    let account = auth.authenticate(&session.token).unwrap().unwrap();
    let cancelled = store::cancel(auth, &account, &lease.id, true).unwrap();
    assert_eq!(cancelled.state, "cancelled");
    assert_eq!(cancelled.cursor, 64);
    assert!(!publish(auth, &lease, Some(progress)).unwrap());
    assert!(matches!(
        store::artifact(auth, &account, &lease.id, "result", true),
        Err(Error::Missing)
    ));
}

#[test]
fn result_registration_failure_rolls_back_final_cursor_and_evidence() {
    let store = Store::new();
    let owner = store.owner("a");
    submit(&store.auth, owner, 1, &input(70, "A", 1)).unwrap();
    tick(&store.auth).unwrap();
    let before = checkpoint(&store.auth, owner, 1);
    store
        .auth
        .db()
        .execute_batch(
            "CREATE TEMP TRIGGER reject_result BEFORE INSERT ON generation_artifacts
         WHEN NEW.kind = 'result' BEGIN SELECT RAISE(ABORT, 'test disk failure'); END;",
        )
        .unwrap();
    assert!(matches!(tick(&store.auth), Err(Error::Storage(_))));
    assert_eq!(checkpoint(&store.auth, owner, 1), before);
    store.advance(LEASE_SECONDS);
    let reopened = store.reopen();
    tick(&reopened).unwrap();
    assert_eq!(checkpoint(&reopened, owner, 1).2, "succeeded");
    assert!(!result(&reopened, owner, 1).is_empty());
}

#[test]
fn corrupted_inputs_and_disabled_accounts_cannot_publish() {
    let store = Store::new();
    store.auth.create_member("b", "test").unwrap();
    let a = store.owner("a");
    let b = store.owner("b");
    let draft = input(130, "A", 1);
    submit(&store.auth, a, 1, &draft).unwrap();
    submit(&store.auth, b, 1, &draft).unwrap();
    tick(&store.auth).unwrap();
    let lease = claim(&store.auth).unwrap().unwrap();
    assert_eq!(lease.owner, b);
    store.auth.set_disabled("b", true).unwrap();
    store
        .auth
        .db()
        .execute(
            "UPDATE generation_artifacts SET bytes = X'7B7D' WHERE owner = ?1 AND kind = 'input'",
            [a],
        )
        .unwrap();
    let reopened = store.reopen();
    assert!(!publish(&reopened, &lease, evaluate(&lease)).unwrap());
    assert_eq!(
        checkpoint(&reopened, b, 1).3.as_deref(),
        Some("owner_disabled")
    );
    tick(&reopened).unwrap();
    let (cursor, _, state, failure) = checkpoint(&reopened, a, 1);
    assert_eq!(
        (cursor, state.as_str(), failure.as_deref()),
        (64, "failed", Some("invalid_checkpoint"))
    );
}

#[test]
fn limits_concurrent_leases_per_account_and_across_connections() {
    let store = Store::new();
    for name in ["b", "c"] {
        store.auth.create_member(name, "test").unwrap();
    }
    let a = store.owner("a");
    let b = store.owner("b");
    let c = store.owner("c");
    let draft = input(1, "A", 1);
    for n in 1..=4 {
        submit(&store.auth, a, n, &draft).unwrap();
    }
    assert!(matches!(
        submit(&store.auth, a, 5, &draft),
        Err(Error::Limit("queue"))
    ));
    submit(&store.auth, b, 1, &draft).unwrap();
    submit(&store.auth, c, 1, &draft).unwrap();
    let reopened = store.reopen();
    let first = claim(&store.auth).unwrap().unwrap();
    let second = claim(&reopened).unwrap().unwrap();
    assert_eq!((first.owner, second.owner), (a, b));
    assert!(claim(&store.auth).unwrap().is_none());
    assert!(publish(&reopened, &second, evaluate(&second)).unwrap());
    assert_eq!(claim(&store.auth).unwrap().unwrap().owner, c);
}

#[test]
fn interrupted_batches_debit_persisted_budget_and_end_without_progress() {
    let store = Store::new();
    let a = store.owner("a");
    submit(&store.auth, a, 1, &input(1, "A", 1)).unwrap();
    for _ in 0..5 {
        let reopened = store.reopen();
        assert_eq!(claim(&reopened).unwrap().unwrap().cursor, 0);
        store.advance(LEASE_SECONDS);
    }
    assert!(claim(&store.reopen()).unwrap().is_none());
    assert_eq!(
        checkpoint(&store.auth, a, 1).3.as_deref(),
        Some("work_limit")
    );
}

#[test]
fn owner_work_budget_refuses_admission_until_next_minute() {
    let store = Store::new();
    let owner = store.owner("a");
    for job in 1..=4 {
        submit(&store.auth, owner, job, &input(4096, "A", 1)).unwrap();
        for _ in 0..64 {
            tick(&store.auth).unwrap();
        }
        assert_eq!(checkpoint(&store.auth, owner, job).2, "succeeded");
    }
    let reopened = store.reopen();
    let short = input(1, "A", 1);
    assert!(matches!(
        submit(&reopened, owner, 5, &short),
        Err(Error::Limit("worker_budget"))
    ));
    store.advance(60);
    submit(&reopened, owner, 5, &short).unwrap();
    tick(&reopened).unwrap();
    assert_eq!(checkpoint(&reopened, owner, 5).2, "succeeded");
}

#[test]
fn byte_quota_recovers_at_expiry_but_preserves_leased_input() {
    let store = Store::new();
    let owner = store.owner("a");
    let other_name = "b";
    store.auth.create_member(other_name, "test").unwrap();
    let b = store.owner(other_name);
    let draft = input(1, &"A".repeat(64), 700);
    submit(&store.auth, owner, 1, &draft).unwrap();
    tick(&store.auth).unwrap();
    store
        .auth
        .db()
        .execute(
            "UPDATE generation_jobs SET reserved_bytes = ?1 WHERE owner = ?2 AND id = ?3",
            (super::retention::OWNER_BYTES - 100_000, owner, id(1)),
        )
        .unwrap();
    assert!(matches!(
        submit(&store.auth, owner, 2, &draft),
        Err(Error::Limit("storage_bytes"))
    ));
    store.advance(RETENTION_SECONDS - 1);
    submit(&store.auth, b, 1, &draft).unwrap();
    let lease = claim(&store.auth).unwrap().unwrap();
    assert_eq!(lease.owner, b);
    store.advance(1);
    submit(&store.auth, owner, 2, &draft).unwrap();
    let (a_rows, b_rows): (i64, i64) = store
        .auth
        .db()
        .query_row(
            "SELECT count(*) FILTER (WHERE owner = ?1), count(*) FILTER (WHERE owner = ?2)
         FROM generation_artifacts",
            (owner, b),
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!((a_rows, b_rows), (1, 1));
    assert!(publish(&store.auth, &lease, evaluate(&lease)).unwrap());
}

#[test]
fn history_replay_survives_cleanup_and_then_keeps_summary_only() {
    let fixtures = Store::new();
    let auth = &fixtures.auth;
    let account = account(auth);
    let other = fixtures.reopen();
    real(auth, &account, 1, 1).unwrap();
    real(auth, &account, 2, 1).unwrap();
    real(auth, &account, 3, 1).unwrap();
    worker::tick(auth, false, || true).unwrap();
    worker::tick(auth, false, || true).unwrap();
    worker::tick(auth, false, || true).unwrap();
    let game = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
    auth.db()
        .execute(
            "UPDATE generation_jobs SET game_id = ?1 WHERE owner = ?2 AND id = ?3",
            (game, account.account_id, id(1)),
        )
        .unwrap();
    super::history::bookmark(auth, &account, &id(2), true).unwrap();
    fixtures.advance(RETENTION_SECONDS - 1);
    let account = self::account(auth);

    let checkpoints = worker::Checkpoints::default();
    let replay = store::with_replay_lease(auth, &account, &id(1), |evidence| {
        fixtures.advance(1);
        let elapsed = serde_json::to_value(super::history::list(&other, &account)?).unwrap();
        assert_eq!(elapsed["runs"][2]["gameId"], game);
        assert_eq!(elapsed["runs"][2]["available"], false);
        assert_eq!(elapsed["runs"][2]["inputDigest"], Value::Null);
        assert_eq!(elapsed["runs"][2]["resultDigest"], Value::Null);
        assert!(elapsed["runs"][2]["bytes"].as_i64().unwrap() > 0);
        assert_eq!(elapsed["runs"][1]["available"], true);
        assert_eq!(elapsed["runs"][1]["bookmarked"], true);
        assert!(elapsed["runs"][1]["resultDigest"].is_string());
        worker::tick(&other, false, || true)?;
        let retained: i64 = other.db().query_row(
            "SELECT count(*) FROM generation_artifacts WHERE owner = ?1 AND job_id = ?2",
            (account.account_id, id(1)),
            |row| row.get(0),
        )?;
        assert_eq!(retained, 2);
        assert!(matches!(
            store::evidence(&other, &account, &id(1)),
            Err(Error::Missing)
        ));
        checkpoints.evidence(auth, &account, evidence, Some(0))
    })
    .unwrap();
    let trace: Value = serde_json::from_slice(&replay).unwrap();
    assert!(trace.is_object());
    let history = serde_json::to_value(super::history::list(&other, &account).unwrap()).unwrap();
    assert_eq!(
        history["runs"][0]["createdAt"],
        history["runs"][2]["createdAt"]
    );
    assert_eq!(history["runs"][0]["id"], id(3));
    assert_eq!(history["runs"][0]["available"], false);
    assert_eq!(history["runs"][1]["id"], id(2));
    assert_eq!(history["runs"][1]["available"], true);
    assert_eq!(history["retentionSeconds"], RETENTION_SECONDS);
    let surviving_reservation: i64 = other
        .db()
        .query_row(
            "SELECT reserved_bytes FROM generation_jobs WHERE owner = ?1 AND id = ?2",
            (account.account_id, id(2)),
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(history["reservedBytes"], surviving_reservation);
    assert_eq!(history["ownerQuotaBytes"], super::retention::OWNER_BYTES);
    assert_eq!(
        history["installationQuotaBytes"],
        super::retention::TOTAL_BYTES
    );
    assert_eq!(history["measuredBytes"], history["runs"][1]["bytes"]);
    let archived = &history["runs"][2];
    assert_eq!(archived["id"], id(1));
    assert_eq!(archived["gameId"], game);
    assert_eq!(history["runs"][0].get("gameId"), Some(&Value::Null));
    assert_eq!(archived["available"], false);
    assert_eq!(archived["cursor"], 1);
    assert_eq!(archived["bytes"], 0);
    assert_eq!(archived["resultDigest"], Value::Null);
    assert!(archived["provenance"]["planHash"].is_string());
    assert!(matches!(
        store::artifact(&other, &account, &id(1), "result", false),
        Err(Error::Missing)
    ));
    assert!(store::artifact(&other, &account, &id(2), "result", false).is_ok());
    super::history::bookmark(&other, &account, &id(2), false).unwrap();
    assert!(matches!(
        store::artifact(&other, &account, &id(2), "result", false),
        Err(Error::Missing)
    ));
}

#[test]
fn idle_expiry_respects_download_leases_and_reclaims_shared_quota() {
    use super::retention::{
        OWNER_BYTES, QuotaScope, acquire_reservation_lease, release_reservation,
        release_reservation_lease, reserve, reserved,
    };
    let fixtures = Store::new();
    let auth = &fixtures.auth;
    let owner = fixtures.owner("a");
    let account = account(auth);
    let reaper = fixtures.reopen();
    auth.db()
        .execute_batch(
            "CREATE TABLE staged_test_package (
            owner INTEGER NOT NULL, key TEXT NOT NULL, bytes BLOB NOT NULL,
            PRIMARY KEY (owner, key),
            FOREIGN KEY (owner, key) REFERENCES artifact_reservations(owner, key) ON DELETE CASCADE
         ) STRICT;",
        )
        .unwrap();
    write(auth, |tx, now| {
        reserve(tx, owner, "package", OWNER_BYTES, now + 1, now)?;
        tx.execute(
            "INSERT INTO staged_test_package VALUES (?1, 'package', X'0012')",
            [owner],
        )?;
        acquire_reservation_lease(tx, owner, "package", "first", now + 3, now)?;
        acquire_reservation_lease(tx, owner, "package", "second", now + 4, now)?;
        release_reservation(tx, owner, "package")?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        real(auth, &account, 1, 1),
        Err(Error::Limit("storage_bytes"))
    ));
    fixtures.advance(1);
    let connection = auth.db();
    assert!(!super::history::has_expired_reservations(&connection, START + 1).unwrap());
    drop(connection);
    worker::tick(&reaper, false, || true).unwrap();
    write(auth, |tx, now| {
        assert!(matches!(
            acquire_reservation_lease(tx, owner, "package", "late", now + 2, now),
            Err(Error::Missing)
        ));
        release_reservation_lease(tx, owner, "package", "first")?;
        assert_eq!(reserved(tx, owner, QuotaScope::Real)?.0, OWNER_BYTES);
        assert_eq!(
            tx.query_row("SELECT count(*) FROM staged_test_package", [], |row| row
                .get::<_, i64>(0))?,
            1
        );
        Ok(())
    })
    .unwrap();
    fixtures.advance(3);
    worker::tick(&reaper, false, || true).unwrap();
    assert_eq!(
        auth.db()
            .query_row("SELECT count(*) FROM staged_test_package", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
    real(auth, &account, 1, 1).unwrap();
}

#[test]
fn revoked_replay_session_releases_lease_without_returning_evidence() {
    let fixtures = Store::new();
    let auth = &fixtures.auth;
    let account = account(auth);
    real(auth, &account, 1, 1).unwrap();
    worker::tick(auth, false, || true).unwrap();
    let independent = fixtures.reopen();

    let replay = store::with_replay_lease(auth, &account, &id(1), |_| {
        independent.db().execute(
            "DELETE FROM sessions WHERE account_id = ?1",
            [account.account_id],
        )?;
        Ok(())
    });
    assert!(matches!(replay, Err(Error::Unauthenticated)));
    let remaining: i64 = independent
        .db()
        .query_row("SELECT count(*) FROM generation_read_leases", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(remaining, 0);
}

#[test]
fn analysis_artifacts_require_the_same_terminal_lifetime_and_active_owner() {
    let fixtures = Store::new();
    let auth = &fixtures.auth;
    let owner = account(auth);
    auth.create_member("other", "test").unwrap();
    real(auth, &owner, 1, 1).unwrap();
    tick(auth).unwrap();
    let job = id(1);
    let (input_digest, _) = store::artifact(auth, &owner, &job, "input", false).unwrap();
    let (result_digest, _) = store::artifact(auth, &owner, &job, "result", false).unwrap();
    let confirm = |owner: &crate::auth::CurrentAccount, input: &str, result: &str| {
        store::confirm_analysis_artifacts(auth, owner, &job, input, result)
    };
    confirm(&owner, &input_digest, &result_digest).unwrap();
    let session = auth.sign_in("other", "test", "127.0.0.1").unwrap();
    let other = auth.authenticate(&session.token).unwrap().unwrap();
    assert!(matches!(
        confirm(&other, &input_digest, &result_digest),
        Err(Error::Missing)
    ));
    assert!(matches!(
        confirm(&owner, &result_digest, &input_digest),
        Err(Error::Missing)
    ));
    auth.db()
        .execute(
            "UPDATE generation_artifacts SET expires_at = expires_at + 1
         WHERE job_id = ?1 AND kind = 'result'",
            [&job],
        )
        .unwrap();
    assert!(matches!(
        confirm(&owner, &input_digest, &result_digest),
        Err(Error::Missing)
    ));
    auth.db()
        .execute(
            "UPDATE generation_artifacts SET expires_at = expires_at - 1
         WHERE job_id = ?1 AND kind = 'result'",
            [&job],
        )
        .unwrap();
    auth.revoke_sessions("a").unwrap();
    assert!(matches!(
        confirm(&owner, &input_digest, &result_digest),
        Err(Error::Unauthenticated)
    ));
    fixtures.advance(RETENTION_SECONDS);
    assert!(matches!(
        confirm(&account(auth), &input_digest, &result_digest),
        Err(Error::Missing)
    ));
}

#[test]
fn analysis_artifacts_follow_bookmarked_run_visibility_after_expiry() {
    let fixtures = Store::new();
    let auth = &fixtures.auth;
    let owner = account(auth);
    let job = id(1);
    real(auth, &owner, 1, 1).unwrap();
    tick(auth).unwrap();
    let (input, _) = store::artifact(auth, &owner, &job, "input", false).unwrap();
    let (result, _) = store::artifact(auth, &owner, &job, "result", false).unwrap();
    super::history::bookmark(auth, &owner, &job, true).unwrap();

    fixtures.advance(RETENTION_SECONDS);
    let owner = account(auth);
    assert!(store::evidence(auth, &owner, &job).is_ok());
    assert!(store::artifact(auth, &owner, &job, "result", false).is_ok());
    store::confirm_analysis_artifacts(auth, &owner, &job, &input, &result).unwrap();

    super::history::bookmark(auth, &owner, &job, false).unwrap();
    assert!(matches!(
        store::confirm_analysis_artifacts(auth, &owner, &job, &input, &result),
        Err(Error::Missing)
    ));
}

#[test]
fn migrates_legacy_4096_generation_jobs_table_preserving_rows_indexes_and_foreign_keys() {
    for with_driver in [true, false] {
        let store = Store::new();
        let owner = store.owner("a");
        let account = account(&store.auth);
        let legacy_job = id(1);
        let running_job = id(2);
        real(&store.auth, &account, 1, 64).unwrap();
        worker::tick(&store.auth, false, || true).unwrap();
        super::history::bookmark(&store.auth, &account, &legacy_job, true).unwrap();
        real(&store.auth, &account, 2, 128).unwrap();

        let (draft, sweep) = sweep_fixture();
        let prepared = prepare_sweep(Some(&draft), None, Some(sweep)).unwrap();
        let sweep_job = id(3);
        store::enqueue_run(&store.auth, &account, &sweep_job, prepared, None).unwrap();

        // Replace generation_jobs with the pre-Slice-2 4,096-capped schema while
        // preserving every child row in artifacts, runs, bookmarks, leases, and sweeps.
        {
            let db = store.auth.db();
            let driver_col = if with_driver { ", driver TEXT" } else { "" };
            let copy_cols = if with_driver {
                "owner, id, state, input_digest, snapshot_hash, seed_count, cursor, retained, \
                 checkpoint_digest, reserved_bytes, batches, lease_epoch, lease_until, \
                 created_at, last_claim, expires_at, failure, driver"
            } else {
                "owner, id, state, input_digest, snapshot_hash, seed_count, cursor, retained, \
                 checkpoint_digest, reserved_bytes, batches, lease_epoch, lease_until, \
                 created_at, last_claim, expires_at, failure"
            };
            db.execute_batch("PRAGMA foreign_keys = OFF;").unwrap();
            db.execute_batch(&format!(
                "BEGIN IMMEDIATE;
                 DROP TRIGGER IF EXISTS archive_generation_history;
                 DROP VIEW IF EXISTS generation_live_history;
                 CREATE TABLE generation_jobs_legacy (
                     owner INTEGER NOT NULL REFERENCES accounts(id),
                     id TEXT NOT NULL,
                     state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'succeeded', 'cancelled', 'failed')),
                     input_digest TEXT NOT NULL,
                     snapshot_hash TEXT NOT NULL,
                     seed_count INTEGER NOT NULL CHECK (seed_count BETWEEN 1 AND 4096),
                     cursor INTEGER NOT NULL CHECK (cursor BETWEEN 0 AND seed_count),
                     retained BLOB NOT NULL,
                     checkpoint_digest TEXT NOT NULL,
                     reserved_bytes INTEGER NOT NULL CHECK (reserved_bytes > 0),
                     batches INTEGER NOT NULL DEFAULT 0,
                     lease_epoch INTEGER NOT NULL DEFAULT 0,
                     lease_until INTEGER,
                     created_at INTEGER NOT NULL,
                     last_claim INTEGER,
                     expires_at INTEGER,
                     failure TEXT{driver_col},
                     PRIMARY KEY (owner, id),
                     CHECK (lease_until IS NULL OR state = 'running'),
                     CHECK ((expires_at IS NULL) = (state IN ('queued', 'running'))),
                     CHECK ((failure IS NOT NULL) = (state = 'failed')),
                     CHECK (state <> 'succeeded' OR cursor = seed_count)
                 ) STRICT;
                 INSERT INTO generation_jobs_legacy ({copy_cols})
                 SELECT {copy_cols} FROM generation_jobs;
                 DROP TABLE generation_jobs;
                 ALTER TABLE generation_jobs_legacy RENAME TO generation_jobs;
                 COMMIT;"
            ))
            .unwrap();
            db.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
            db.execute_batch(include_str!("history.sql")).unwrap();
            // Confirm the legacy constraint actively blocks >4,096 seeds before migration.
            let rejected = db.execute(
                "INSERT INTO generation_jobs (owner, id, state, input_digest, snapshot_hash,
                    seed_count, cursor, retained, checkpoint_digest, reserved_bytes, created_at)
                 VALUES (?1, ?2, 'queued', 'in', 'snap', 4097, 0, X'5B5D', 'chk', 1024, ?3)",
                (owner, id(99), START),
            );
            assert!(rejected.is_err(), "legacy table must reject 4097 seeds");
        }

        // Reopen triggers the table rebuild migration.
        let migrated = store.reopen();
        {
            let db = migrated.db();
            let fk_enabled: i64 = db
                .query_row("PRAGMA foreign_keys", [], |row| row.get(0))
                .unwrap();
            assert_eq!(fk_enabled, 1, "foreign_keys must be re-enabled");
            let fk_violations: i64 = db
                .query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |row| {
                    row.get(0)
                })
                .unwrap();
            assert_eq!(fk_violations, 0);

            // Every pre-existing row, driver, index, view, trigger, and FK survived.
            let job_count: i64 = db
                .query_row("SELECT count(*) FROM generation_jobs", [], |row| row.get(0))
                .unwrap();
            assert_eq!(job_count, 3);
            let drivers: Vec<String> = {
                let mut stmt = db
                    .prepare("SELECT driver FROM generation_jobs ORDER BY id")
                    .unwrap();
                stmt.query_map([], |row| row.get(0))
                    .unwrap()
                    .collect::<rusqlite::Result<_>>()
                    .unwrap()
            };
            assert_eq!(drivers, vec![generation::DRIVER; 3]);
            let has_index: bool = db
                .query_row(
                    "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'generation_runs_compatibility')",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert!(has_index);
            for child in [
                "generation_artifacts",
                "generation_runs",
                "generation_bookmarks",
                "generation_read_leases",
            ] {
                let target: String = db
                    .query_row(
                        &format!("SELECT \"table\" FROM pragma_foreign_key_list('{child}')"),
                        [],
                        |row| row.get(0),
                    )
                    .unwrap();
                assert_eq!(target, "generation_jobs", "FK target drifted for {child}");
            }

            // New constraints: up to 500,000 seeds and early-saturated succeeded for lines-generation-v1.
            db.execute(
                "INSERT INTO generation_jobs (owner, id, state, input_digest, snapshot_hash,
                    seed_count, cursor, retained, checkpoint_digest, reserved_bytes, created_at,
                    expires_at, driver)
                 VALUES (?1, ?2, 'succeeded', 'in', 'snap', 500000, 123, X'5B5D', 'chk', 1024, ?3, ?4, ?5)",
                (owner, id(50), START, START + RETENTION_SECONDS, generation::DRIVER),
            )
            .unwrap();
            assert!(
                db.execute(
                    "INSERT INTO generation_jobs (owner, id, state, input_digest, snapshot_hash,
                        seed_count, cursor, retained, checkpoint_digest, reserved_bytes, created_at, driver)
                     VALUES (?1, ?2, 'queued', 'in', 'snap', 500001, 0, X'5B5D', 'chk', 1024, ?3, ?4)",
                    (owner, id(51), START, generation::DRIVER),
                )
                .is_err(),
                "must reject seed_count > 500000"
            );
            assert!(
                db.execute(
                    "INSERT INTO generation_jobs (owner, id, state, input_digest, snapshot_hash,
                        seed_count, cursor, retained, checkpoint_digest, reserved_bytes, created_at,
                        expires_at, driver)
                     VALUES (?1, ?2, 'succeeded', 'in', 'snap', 10, 1, X'5B5D', 'chk', 1024, ?3, ?4, 'seed-stub-v1')",
                    (owner, id(52), START, START + RETENTION_SECONDS),
                )
                .is_err(),
                "stub driver must still require cursor = seed_count to succeed"
            );
            db.execute(
                "DELETE FROM generation_jobs WHERE owner = ?1 AND id = ?2",
                (owner, id(50)),
            )
            .unwrap();
        }

        // Legacy in-flight and completed runs continue working cleanly after migration.
        let reopened_account = self::account(&migrated);
        assert!(
            store::artifact(&migrated, &reopened_account, &legacy_job, "result", false).is_ok()
        );
        worker::tick(&migrated, false, || true).unwrap();
        assert_eq!(checkpoint(&migrated, owner, 2).0, 64);

        // Deleting a completed job still cascades children and triggers history archival.
        super::history::bookmark(&migrated, &reopened_account, &legacy_job, false).unwrap();
        migrated
            .db()
            .execute(
                "DELETE FROM generation_jobs WHERE owner = ?1 AND id = ?2",
                (owner, &legacy_job),
            )
            .unwrap();
        let (left_artifacts, archived_rows): (i64, i64) = migrated
            .db()
            .query_row(
                "SELECT (SELECT count(*) FROM generation_artifacts WHERE job_id = ?1),
                        (SELECT count(*) FROM generation_expired_history WHERE id = ?1)",
                [&legacy_job],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!((left_artifacts, archived_rows), (0, 1));

        // Second reopen is idempotent.
        let again = store.reopen();
        let remaining: i64 = again
            .db()
            .query_row("SELECT count(*) FROM generation_jobs", [], |row| row.get(0))
            .unwrap();
        assert_eq!(remaining, 2);
        assert_eq!(
            again
                .db()
                .query_row(
                    "SELECT count(*) FROM generation_runs WHERE job_id = ?1",
                    [&running_job],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
            1
        );
    }
}

#[test]
fn per_bucket_runs_use_4096_batches_early_saturate_and_warm_cache_holds_eight_entries() {
    assert_eq!(LEASE_SECONDS, 30);
    let store = Store::new();
    let auth = &store.auth;
    let owner = store.owner("a");
    let account = account(auth);

    // 10,000-seed PerBucket job with max_retained = 5,000 on an always-2x game:
    // batch 1 advances cursor 0 -> 4096, batch 2 saturates early at cursor = 5,000.
    real_per_bucket(auth, &account, 1, 10_000, 5_000).unwrap();
    let cache = worker::Checkpoints::default();
    worker::tick_with_cache(auth, false, &cache, || true).unwrap();
    let (cursor, _, state, failure) = checkpoint(auth, owner, 1);
    assert_eq!((cursor, state.as_str(), failure), (4096, "running", None));

    // Mid-search /progress is slim (omits bucket.outcomes) while exposing cap, diversity, and recentSeeds.
    let evidence = store::evidence(auth, &account, &id(1)).unwrap();
    let mid: Value =
        serde_json::from_slice(&cache.evidence(auth, &account, evidence, None).unwrap()).unwrap();
    assert_eq!(mid["pool"]["searched"], 4096);
    assert_eq!(mid["pool"]["seedBudget"], 10_000);
    assert!(mid["pool"].get("saturated").is_none());
    let mid_recent = mid["pool"]["recentSeeds"].as_array().unwrap();
    assert_eq!(mid_recent.len(), 48);
    assert_eq!(mid_recent.first().unwrap()["ordinal"], 4048);
    assert_eq!(mid_recent.last().unwrap()["ordinal"], 4095);
    assert_eq!(mid_recent.last().unwrap()["reason"], "kept");
    assert!(cache.rounds_per_second(&id(1)).is_some_and(|rate| rate > 0));
    let bucket = &mid["pool"]["buckets"][0];
    assert_eq!(bucket["retentionCap"], 5_000);
    assert_eq!(bucket["diversity"]["distinctSeeds"], 4096);
    assert!(bucket.get("outcomes").is_none());
    assert!(bucket.get("patternSharePerSeed").is_none());
    assert!(bucket.get("seedShares").is_none());

    // Batch 2 hits cap 5,000 and stops early as succeeded with cursor = 5,000 < 10,000.
    worker::tick_with_cache(auth, false, &cache, || true).unwrap();
    let (cursor, _, state, failure) = checkpoint(auth, owner, 1);
    assert_eq!(
        (cursor, state.as_str(), failure),
        (5_000, "succeeded", None)
    );
    let full = report(auth, owner, 1);
    assert_eq!(full["pool"]["searched"], 5_000);
    assert_eq!(full["pool"]["saturated"], true);
    let full_recent = full["pool"]["recentSeeds"].as_array().unwrap();
    assert_eq!(full_recent.len(), 48);
    assert_eq!(full_recent.first().unwrap()["ordinal"], 4952);
    assert_eq!(full_recent.last().unwrap()["ordinal"], 4999);
    assert!(cache.rounds_per_second(&id(1)).is_some_and(|rate| rate > 0));
    assert_eq!(full["pool"]["buckets"][0]["saturated"], true);
    assert_eq!(
        full["pool"]["buckets"][0]["outcomes"]
            .as_array()
            .unwrap()
            .len(),
        5_000
    );

    // Retry on an already-saturated job is rejected with Conflict.
    let evidence = store::evidence(auth, &account, &id(1)).unwrap();
    assert!(matches!(
        generation::follow(
            &evidence,
            generation::Action::Retry,
            None,
            &ComputePool::single_threaded()
        ),
        Err(Error::Conflict)
    ));

    // PerBucket work_limit uses GENERATION_BATCH (4096): a 4096-seed job allows 1 + 4 = 5 leases.
    real_per_bucket(auth, &account, 2, 4096, 4096).unwrap();
    for _ in 0..5 {
        let lease = worker::claim(auth, false, || true).unwrap().unwrap();
        assert_eq!(lease.id, id(2));
        store.advance(LEASE_SECONDS);
    }
    assert!(worker::claim(auth, false, || true).unwrap().is_none());
    assert_eq!(checkpoint(auth, owner, 2).3.as_deref(), Some("work_limit"));

    // WARM_CHECKPOINTS holds 8 distinct entries; a 9th evicts the least recently used.
    let warm_cache = worker::Checkpoints::default();
    let mut digests = Vec::new();
    for index in 1..=9 {
        let name = format!("warm{index}");
        auth.create_member(&name, "test").unwrap();
        let session = auth.sign_in(&name, "test", "127.0.0.1").unwrap();
        let member = auth.authenticate(&session.token).unwrap().unwrap();
        real_per_bucket(auth, &member, 100 + index, 10, 10).unwrap();
        worker::tick_with_cache(auth, false, &warm_cache, || true).unwrap();
        let ev = store::evidence(auth, &member, &id(100 + index)).unwrap();
        digests.push(ev.checkpoint_digest);
    }
    assert!(
        !warm_cache.is_warm(&digests[0]),
        "9th entry must evict oldest"
    );
    for digest in &digests[1..] {
        assert!(warm_cache.is_warm(digest), "all 8 recent entries stay warm");
    }
}

#[test]
fn policy_keyed_limits_and_corrupted_input_work_limit_query_are_enforced() {
    let store = Store::new();
    let auth = &store.auth;
    let owner = store.owner("a");
    let account = account(auth);
    let draft = serde_json::value::to_raw_value(&input(1, "A", 1)["draft"]).unwrap();
    let plan_json = json!({
        "cap":"5000000",
        "exacts":[{"payout":"2000000", "probability":{"numerator":"1","denominator":"1"}}],
        "ranges":[]
    });
    let try_prepare = |policy, seed_budget, max_retained| {
        generation::prepare(
            Some(&draft),
            None,
            serde_json::from_value(plan_json.clone()).unwrap(),
            emotiona_contract::generation::Settings {
                seed_prefix: [0; 24],
                seed_budget,
                evidence_seeds: 0,
                enumeration_limit: 1,
                max_retained,
                retention_policy: policy,
            },
            None,
        )
    };
    use emotiona_contract::generation::RetentionPolicy;
    // GlobalLimit keeps main's exact limits (seed_budget <= 4,096, 0 < max_retained <= seed_budget).
    assert!(try_prepare(RetentionPolicy::GlobalLimit, 4096, 3000).is_ok());
    assert!(try_prepare(RetentionPolicy::GlobalLimit, 4096, 4096).is_ok());
    assert!(matches!(
        try_prepare(RetentionPolicy::GlobalLimit, 4097, 2048),
        Err(Error::Invalid)
    ));
    // Reopening and advancing a stored GlobalLimit input with 4096/3000 succeeds without Corrupt.
    let stored_legacy = try_prepare(RetentionPolicy::GlobalLimit, 4096, 3000).unwrap();
    store::enqueue_run(auth, &account, &id(90), stored_legacy, None).unwrap();
    let reopened = store.reopen();
    let reopened_account = self::account(&reopened);
    worker::tick(&reopened, false, || true).unwrap();
    assert_eq!(checkpoint(&reopened, owner, 90).0, 64);
    let legacy_ev = store::evidence(&reopened, &reopened_account, &id(90)).unwrap();
    let legacy_prog: Value = serde_json::from_slice(
        &worker::Checkpoints::default()
            .evidence(&reopened, &reopened_account, legacy_ev, None)
            .unwrap(),
    )
    .unwrap();
    assert_eq!(
        legacy_prog["pool"]["buckets"][0]["outcomes"]
            .as_array()
            .unwrap()
            .len(),
        64
    );
    store::cancel(&reopened, &reopened_account, &id(90), false).unwrap();

    // PerBucket lifts to 500,000 / 10,000.
    assert!(try_prepare(RetentionPolicy::PerBucket, 500_000, 10_000).is_ok());
    assert!(matches!(
        try_prepare(RetentionPolicy::PerBucket, 500_001, 10_000),
        Err(Error::Invalid)
    ));
    assert!(matches!(
        try_prepare(RetentionPolicy::PerBucket, 500_000, 10_001),
        Err(Error::Invalid)
    ));
    // PerBucket rejects max_retained below positive-bucket floors.
    let floor_plan: emotiona_contract::feasibility::PlanInput = serde_json::from_value(json!({
        "cap":"5000000",
        "exacts":[{"payout":"2000000", "probability":{"numerator":"1","denominator":"1"}, "minima":{"distinctSeeds":5}}],
        "ranges":[]
    }))
    .unwrap();
    assert!(matches!(
        generation::prepare(
            Some(&draft),
            None,
            floor_plan,
            emotiona_contract::generation::Settings {
                seed_prefix: [0; 24],
                seed_budget: 100,
                evidence_seeds: 0,
                enumeration_limit: 1,
                max_retained: 4,
                retention_policy: RetentionPolicy::PerBucket,
            },
            None,
        ),
        Err(Error::Invalid)
    ));

    // Malformed (non-JSON) input bytes on a real job must not crash claim's json_extract.
    real_per_bucket(auth, &account, 1, 10, 10).unwrap();
    auth.db()
        .execute(
            "UPDATE generation_artifacts SET bytes = X'6E6F74206A736F6E' WHERE owner = ?1 AND job_id = ?2 AND kind = 'input'",
            (owner, id(1)),
        )
        .unwrap();
    worker::tick(auth, false, || true).unwrap();
    assert_eq!(
        checkpoint(auth, owner, 1).3.as_deref(),
        Some("invalid_checkpoint")
    );
}

#[test]
fn saturated_shortfall_fails_with_retained_outcomes_and_extends_to_succeed() {
    use emotiona_contract::generation::RetentionPolicy;

    let store = Store::new();
    let auth = &store.auth;
    let owner = store.owner("a");
    let account = account(auth);

    // Two distinct winning lines both pay 2x. Reel 0 shows A on the middle line
    // for most stops and on the top line for one stop, so the earliest 2 matches
    // share one pattern while a larger cap captures both patterns.
    let draft = serde_json::value::to_raw_value(&json!({
        "version": 1, "evaluatorVersion": 1, "streamVersion": 1,
        "id": "two-patterns", "modeId": "base",
        "modes": [{
            "id": "base", "symbols": ["A", "B"],
            "strips": [
                ["B", "A", "B", "A", "B", "A", "B", "A", "B", "A", "B", "A", "B", "B", "B", "B"],
                ["A"], ["A"], ["A"], ["A"]
            ],
            "lines": [
                {"id": "top", "rows": [0, 0, 0, 0, 0]},
                {"id": "middle", "rows": [1, 1, 1, 1, 1]}
            ],
            "awards": [{"symbolId": "A", "count": 5, "amount": ["2"], "quantize": "exact"}]
        }]
    }))
    .unwrap();
    let plan: emotiona_contract::feasibility::PlanInput = serde_json::from_value(json!({
        "cap": "4000000",
        "exacts": [
            {"payout": "2000000", "probability": {"numerator": "1", "denominator": "1"}, "minima": {"patterns": 2}}
        ],
        "ranges": []
    }))
    .unwrap();
    // Pick a seed_prefix whose first 2 matching ordinals for 2x share the same pattern.
    let resolved = emotiona_contract::resolution::resolve_lines(draft.get()).unwrap();
    let prefix = (0u8..=255)
        .find(|&p| {
            let settings = emotiona_contract::generation::Settings {
                seed_prefix: [p; 24],
                seed_budget: 200,
                evidence_seeds: 0,
                enumeration_limit: 16,
                max_retained: 2,
                retention_policy: RetentionPolicy::PerBucket,
            };
            let run =
                emotiona_contract::generation::Generation::prepare(&resolved, &plan, settings)
                    .unwrap();
            let mut disc = run.start();
            run.scan(&mut disc, 0..200).unwrap();
            let pool = run.build_pool(&disc).unwrap();
            disc.is_saturated() && disc.searched() < 200 && !pool.shortfalls().is_empty()
        })
        .expect("expected a deterministic prefix where the first 2 matches share a pattern");

    let settings = emotiona_contract::generation::Settings {
        seed_prefix: [prefix; 24],
        seed_budget: 200,
        evidence_seeds: 0,
        enumeration_limit: 16,
        max_retained: 2,
        retention_policy: RetentionPolicy::PerBucket,
    };
    let prepared = generation::prepare(Some(&draft), None, plan, settings, None).unwrap();
    store::enqueue_run(auth, &account, &id(1), prepared, None).unwrap();
    worker::tick(auth, false, || true).unwrap();

    let (cursor, _, state, failure) = checkpoint(auth, owner, 1);
    assert!(
        cursor > 0 && cursor < 200,
        "expected early saturation, cursor={cursor}"
    );
    assert_eq!(state, "failed");
    assert_eq!(failure.as_deref(), Some("retained_outcomes"));
    let first_report = report(auth, owner, 1);
    assert_eq!(first_report["pool"]["saturated"], true);
    assert!(
        !first_report["pool"]["shortfalls"]
            .as_array()
            .unwrap()
            .is_empty()
    );

    // Extending with a larger max_retained rescans via the durable queue and completes.
    let evidence = store::evidence(auth, &account, &id(1)).unwrap();
    let extended = generation::follow(
        &evidence,
        generation::Action::Extend {
            seed_budget: 200,
            max_retained: Some(32),
        },
        None,
        &ComputePool::single_threaded(),
    )
    .unwrap();
    assert_eq!(extended.cursor, 0);
    assert!(extended.finished.is_none());
    store::enqueue_run(auth, &account, &id(2), extended, Some(&evidence)).unwrap();
    worker::tick(auth, false, || true).unwrap();
    let (ext_cursor, _, ext_state, ext_failure) = checkpoint(auth, owner, 2);
    assert!(ext_cursor > cursor && ext_cursor < 200);
    assert_eq!((ext_state.as_str(), ext_failure), ("succeeded", None));
    assert_eq!(report(auth, owner, 2)["pool"]["shortfalls"], json!([]));
}

#[test]
fn per_bucket_rescan_for_extend_and_reclassify_queues_in_batches_and_shares_worker_fairly() {
    let store = Store::new();
    let auth = &store.auth;
    let owner_a = store.owner("a");
    let account_a = account(auth);
    auth.create_member("b", "test").unwrap();
    let owner_b = store.owner("b");
    let session_b = auth.sign_in("b", "test", "127.0.0.1").unwrap();
    let account_b = auth.authenticate(&session_b.token).unwrap().unwrap();

    // Owner A runs a >1-batch PerBucket job (cursor = 5,000 > GENERATION_BATCH = 4,096).
    real_per_bucket(auth, &account_a, 1, 10_000, 5_000).unwrap();
    worker::tick(auth, false, || true).unwrap();
    worker::tick(auth, false, || true).unwrap();
    assert_eq!(checkpoint(auth, owner_a, 1).0, 5_000);
    assert_eq!(checkpoint(auth, owner_a, 1).2, "succeeded");
    let usage_before = write(auth, |tx, now| Ok(store::work_usage(tx, owner_a, now)?))
        .unwrap()
        .0;
    assert_eq!(usage_before, 2);

    // 1) Cap-changing Extend re-enters the durable queue at cursor 0 with 0 synchronous scans.
    let ev1 = store::evidence(auth, &account_a, &id(1)).unwrap();
    let ext = generation::follow(
        &ev1,
        generation::Action::Extend {
            seed_budget: 10_000,
            max_retained: Some(9_000),
        },
        None,
        &ComputePool::single_threaded(),
    )
    .unwrap();
    assert_eq!(ext.cursor, 0);
    assert!(ext.finished.is_none());
    let ext_job = store::enqueue_run(auth, &account_a, &id(2), ext, Some(&ev1)).unwrap();
    assert_eq!((ext_job.state.as_str(), ext_job.cursor), ("queued", 0));

    // Owner B queues a job while Owner A's rescan is queued.
    real_per_bucket(auth, &account_b, 10, 100, 100).unwrap();

    // Tick 1 advances Owner A's rescan by one GENERATION_BATCH (0 -> 4096) and debits +1 batch.
    worker::tick(auth, false, || true).unwrap();
    assert_eq!(checkpoint(auth, owner_a, 2).0, 4096);
    assert_eq!(
        write(auth, |tx, now| Ok(store::work_usage(tx, owner_a, now)?))
            .unwrap()
            .0,
        usage_before + 1
    );

    // Tick 2 claims Owner B's queued job while Owner A's rescan is still in progress.
    worker::tick(auth, false, || true).unwrap();
    assert_eq!(checkpoint(auth, owner_b, 10).2, "succeeded");

    // Reopen across restart and finish Owner A's rescan (+2 more batches: 4096->8192->9000).
    let reopened = store.reopen();
    worker::tick(&reopened, false, || true).unwrap();
    assert_eq!(checkpoint(&reopened, owner_a, 2).0, 8192);
    worker::tick(&reopened, false, || true).unwrap();
    assert_eq!(checkpoint(&reopened, owner_a, 2).0, 9_000);
    assert_eq!(checkpoint(&reopened, owner_a, 2).2, "succeeded");
    let usage_after_ext = write(&reopened, |tx, now| {
        Ok(store::work_usage(tx, owner_a, now)?)
    })
    .unwrap()
    .0;
    assert_eq!(usage_after_ext, usage_before + 3);

    // 2) Reclassify on a >1-batch PerBucket job also queues from 0 and shares the worker.
    let reopened_a = self::account(&reopened);
    let reopened_b = {
        let s = reopened.sign_in("b", "test", "127.0.0.1").unwrap();
        reopened.authenticate(&s.token).unwrap().unwrap()
    };
    let ev2 = store::evidence(&reopened, &reopened_a, &id(2)).unwrap();
    let new_plan: emotiona_contract::feasibility::PlanInput = serde_json::from_value(json!({
        "cap": "5000000",
        "exacts": [{"payout": "2000000", "probability": {"numerator": "1", "denominator": "1"}}],
        "ranges": []
    }))
    .unwrap();
    let reclass = generation::follow(
        &ev2,
        generation::Action::Reclassify {
            plan: new_plan,
            math_hash: ev2.job.snapshot_hash.clone(),
        },
        None,
        &ComputePool::single_threaded(),
    )
    .unwrap();
    assert_eq!(reclass.cursor, 0);
    assert!(reclass.finished.is_none());
    store::enqueue_run(&reopened, &reopened_a, &id(3), reclass, Some(&ev2)).unwrap();
    real_per_bucket(&reopened, &reopened_b, 11, 100, 100).unwrap();

    // Tick 1: Owner A's reclassify runs 0 -> 4096 (+1 batch).
    worker::tick(&reopened, false, || true).unwrap();
    assert_eq!(checkpoint(&reopened, owner_a, 3).0, 4096);
    // Tick 2: Owner B's queued job runs while Owner A's reclassify waits for its next turn.
    worker::tick(&reopened, false, || true).unwrap();
    assert_eq!(checkpoint(&reopened, owner_b, 11).2, "succeeded");
    // Ticks 3 & 4: Owner A's reclassify finishes 4096 -> 8192 -> 9000.
    worker::tick(&reopened, false, || true).unwrap();
    worker::tick(&reopened, false, || true).unwrap();
    assert_eq!(checkpoint(&reopened, owner_a, 3).0, 9_000);
    assert_eq!(checkpoint(&reopened, owner_a, 3).2, "succeeded");
    assert_eq!(
        write(&reopened, |tx, now| Ok(store::work_usage(
            tx, owner_a, now
        )?))
        .unwrap()
        .0,
        usage_after_ext + 3
    );
}

async fn api_call(
    router: &axum::Router,
    cookie: &str,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> (u16, Value) {
    use axum::{
        body::Body,
        http::{
            Request,
            header::{CONTENT_TYPE, COOKIE, HOST, ORIGIN},
        },
    };
    use tower::ServiceExt as _;

    let mut builder = Request::builder()
        .method(method)
        .uri(path)
        .header(HOST, "127.0.0.1:4173")
        .header(COOKIE, cookie)
        .header(ORIGIN, "http://127.0.0.1:4173");
    let request_body = if let Some(body) = body {
        builder = builder.header(CONTENT_TYPE, "application/json");
        Body::from(body.to_string())
    } else {
        Body::empty()
    };
    let response = router
        .clone()
        .oneshot(builder.body(request_body).unwrap())
        .await
        .unwrap();
    let status = response.status().as_u16();
    let bytes = axum::body::to_bytes(response.into_body(), 1 << 20)
        .await
        .unwrap();
    let json = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap()
    };
    (status, json)
}

fn generation_submission(job_id: &str, ephemeral: Option<bool>) -> Value {
    let mut payload = json!({
        "version": 1,
        "driver": "lines-generation-v1",
        "owner": "a",
        "id": job_id,
        "draft": input(1, "A", 1)["draft"],
        "plan": {
            "cap": "5000000",
            "exacts": [{"payout": "2000000", "probability": {"numerator": "1", "denominator": "1"}}],
            "ranges": []
        },
        "settings": {
            "seedPrefix": [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
            "seedBudget": 4,
            "evidenceSeeds": 0,
            "enumerationLimit": 1,
            "maxRetained": 4
        }
    });
    if let Some(flag) = ephemeral {
        payload["ephemeral"] = json!(flag);
    }
    payload
}

fn optimizer_submission(job_id: &str, ephemeral: Option<bool>) -> Value {
    let mut payload = optimizer_input(16, 2, 4);
    payload["id"] = json!(job_id);
    if let Some(flag) = ephemeral {
        payload["ephemeral"] = json!(flag);
    }
    payload
}

#[test]
fn ephemeral_column_migration_adds_default_zero_and_is_idempotent() {
    let store = Store::new();
    let account = account(&store.auth);
    real(&store.auth, &account, 1, 4).unwrap();
    worker::tick(&store.auth, false, || true).unwrap();

    // Recreate generation_jobs with the post-Slice-2 schema minus the ephemeral column
    // so migration runs the ALTER TABLE path without needing a table rebuild.
    {
        let db = store.auth.db();
        let copy_cols = "owner, id, state, input_digest, snapshot_hash, seed_count, cursor, \
            retained, checkpoint_digest, reserved_bytes, batches, lease_epoch, lease_until, \
            created_at, last_claim, expires_at, failure, driver";
        db.execute_batch("PRAGMA foreign_keys = OFF;").unwrap();
        db.execute_batch(&format!(
            "BEGIN IMMEDIATE;
             DROP TRIGGER IF EXISTS archive_generation_history;
             DROP VIEW IF EXISTS generation_live_history;
             CREATE TABLE generation_jobs_pre_ephemeral (
                 owner INTEGER NOT NULL REFERENCES accounts(id),
                 id TEXT NOT NULL,
                 state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'succeeded', 'cancelled', 'failed')),
                 input_digest TEXT NOT NULL,
                 snapshot_hash TEXT NOT NULL,
                 seed_count INTEGER NOT NULL CHECK (seed_count BETWEEN 1 AND 500000),
                 cursor INTEGER NOT NULL CHECK (cursor BETWEEN 0 AND seed_count),
                 retained BLOB NOT NULL,
                 checkpoint_digest TEXT NOT NULL,
                 reserved_bytes INTEGER NOT NULL CHECK (reserved_bytes > 0),
                 batches INTEGER NOT NULL DEFAULT 0,
                 lease_epoch INTEGER NOT NULL DEFAULT 0,
                 lease_until INTEGER,
                 created_at INTEGER NOT NULL,
                 last_claim INTEGER,
                 expires_at INTEGER,
                 failure TEXT,
                 driver TEXT,
                 PRIMARY KEY (owner, id),
                 CHECK (lease_until IS NULL OR state = 'running'),
                 CHECK ((expires_at IS NULL) = (state IN ('queued', 'running'))),
                 CHECK ((failure IS NOT NULL) = (state = 'failed')),
                 CHECK (state <> 'succeeded' OR cursor = seed_count OR (driver = 'lines-generation-v1' AND cursor > 0))
             ) STRICT;
             INSERT INTO generation_jobs_pre_ephemeral ({copy_cols})
             SELECT {copy_cols} FROM generation_jobs;
             DROP TABLE generation_jobs;
             ALTER TABLE generation_jobs_pre_ephemeral RENAME TO generation_jobs;
             COMMIT;"
        ))
        .unwrap();
        db.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        let has_ephemeral: bool = db
            .query_row(
                "SELECT EXISTS (SELECT 1 FROM pragma_table_info('generation_jobs') WHERE name = 'ephemeral')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!has_ephemeral);
    }

    let migrated = store.reopen();
    {
        let mut db = migrated.db();
        // Second migration call must be a clean no-op.
        super::retention::migrate(&mut db).unwrap();
        let ephemeral: i64 = db
            .query_row(
                "SELECT ephemeral FROM generation_jobs WHERE id = ?1",
                [id(1)],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(ephemeral, 0);
        // CHECK (ephemeral IN (0, 1)) must be enforced.
        let invalid = db.execute(
            "UPDATE generation_jobs SET ephemeral = 2 WHERE id = ?1",
            [id(1)],
        );
        assert!(invalid.is_err());
    }
    let reopened_account = self::account(&migrated);
    let hist =
        serde_json::to_value(super::history::list(&migrated, &reopened_account).unwrap()).unwrap();
    assert_eq!(hist["runs"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn ephemeral_generation_lifecycle_excludes_history_allows_trace_and_readiness_and_expires_in_10m()
 {
    use super::retention::EPHEMERAL_RETENTION_SECONDS;

    let store = Store::new();
    let auth = &store.auth;
    let owner = store.owner("a");
    let session = auth.sign_in("a", "test", "127.0.0.1").unwrap();
    let cookie = format!("__Host-emotiona_session={}", session.token);
    let router = crate::try_app(crate::Config::new(auth.clone())).unwrap();

    let job_id = id(1);
    let (status, created) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(generation_submission(&job_id, Some(true))),
    )
    .await;
    assert_eq!(status, 202, "{created}");
    assert_eq!(created["state"], "queued");

    // Idempotent retry with matching ephemeral=true succeeds; mismatched ephemeral=false conflicts.
    let (status, retry) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(generation_submission(&job_id, Some(true))),
    )
    .await;
    assert_eq!(status, 202);
    assert_eq!(retry["inputDigest"], created["inputDigest"]);
    let (status, _) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(generation_submission(&job_id, Some(false))),
    )
    .await;
    assert_eq!(status, 409);

    // Run worker to completion.
    worker::tick(auth, false, || true).unwrap();
    let (status, done) = api_call(
        &router,
        &cookie,
        "GET",
        &format!("/api/generation/jobs/{job_id}"),
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(done["state"], "succeeded");
    assert_eq!(done["expiresAt"], START + EPHEMERAL_RETENTION_SECONDS);
    let artifact_expiries: Vec<i64> = {
        let db = auth.db();
        let mut stmt = db
            .prepare("SELECT expires_at FROM generation_artifacts WHERE owner = ?1 AND job_id = ?2")
            .unwrap();
        stmt.query_map((owner, &job_id), |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    };
    assert_eq!(
        artifact_expiries,
        vec![
            START + EPHEMERAL_RETENTION_SECONDS,
            START + EPHEMERAL_RETENTION_SECONDS
        ]
    );

    // /api/generation/history reports zero trace of ephemeral runs.
    let (status, hist) = api_call(&router, &cookie, "GET", "/api/generation/history", None).await;
    assert_eq!(status, 200);
    assert_eq!(hist["runs"], json!([]));
    assert_eq!(hist["measuredBytes"], 0);
    assert_eq!(hist["reservedBytes"], 0);

    // Bookmarking an ephemeral run fails with 404.
    let (status, _) = api_call(
        &router,
        &cookie,
        "POST",
        &format!("/api/generation/history/{job_id}/bookmark"),
        Some(json!({"owner": "a", "keep": true})),
    )
    .await;
    assert_eq!(status, 404);

    // /trace/{ordinal} succeeds via acquire_run_lease on a live ephemeral run.
    let (status, trace) = api_call(
        &router,
        &cookie,
        "GET",
        &format!("/api/generation/jobs/{job_id}/trace/0"),
        None,
    )
    .await;
    assert_eq!(status, 200, "{trace}");

    // /package-readiness succeeds on a live ephemeral run.
    let account = auth.authenticate(&session.token).unwrap().unwrap();
    let input_hash = store::artifact(auth, &account, &job_id, "input", false)
        .unwrap()
        .0;
    let result_hash = store::artifact(auth, &account, &job_id, "result", false)
        .unwrap()
        .0;
    let (status, readiness) = api_call(
        &router,
        &cookie,
        "POST",
        &format!("/api/generation/jobs/{job_id}/package-readiness"),
        Some(json!({
            "owner": "a",
            "inputDigest": input_hash,
            "resultDigest": result_hash
        })),
    )
    .await;
    assert_eq!(status, 200, "{readiness}");
    assert_eq!(readiness["coverageComplete"], true);

    // Extending an ephemeral run inherits ephemeral=1 and stays excluded from history.
    let ext_id = id(2);
    let (status, ext_job) = api_call(
        &router,
        &cookie,
        "POST",
        &format!("/api/generation/jobs/{job_id}/extend"),
        Some(json!({"owner": "a", "id": ext_id, "seedBudget": 8, "maxRetained": 8})),
    )
    .await;
    assert_eq!(status, 202, "{ext_job}");
    worker::tick(auth, false, || true).unwrap();
    let (status, ext_done) = api_call(
        &router,
        &cookie,
        "GET",
        &format!("/api/generation/jobs/{ext_id}"),
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(ext_done["state"], "succeeded");
    assert_eq!(ext_done["expiresAt"], START + EPHEMERAL_RETENTION_SECONDS);

    // Compatible isolates ephemeral vs non-ephemeral runs.
    let real_id = id(3);
    let (status, _) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(generation_submission(&real_id, None)),
    )
    .await;
    assert_eq!(status, 202);
    worker::tick(auth, false, || true).unwrap();
    let (status, real_compat) = api_call(
        &router,
        &cookie,
        "GET",
        &format!("/api/generation/jobs/{real_id}/compatible"),
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(real_compat, json!([]));
    let (status, eph_compat) = api_call(
        &router,
        &cookie,
        "GET",
        &format!("/api/generation/jobs/{job_id}/compatible"),
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(eph_compat.as_array().unwrap().len(), 1);
    assert_eq!(eph_compat[0]["id"], ext_id);

    // Advance past 600s, expire, and verify ephemeral jobs are deleted without archiving.
    store.advance(EPHEMERAL_RETENTION_SECONDS + 1);
    worker::tick(auth, false, || true).unwrap();
    let remaining_ephemeral: i64 = auth
        .db()
        .query_row(
            "SELECT count(*) FROM generation_jobs WHERE owner = ?1 AND ephemeral = 1",
            [owner],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(remaining_ephemeral, 0);
    let archived: i64 = auth
        .db()
        .query_row(
            "SELECT count(*) FROM generation_expired_history WHERE owner = ?1",
            [owner],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(archived, 0);
    let (status, hist) = api_call(&router, &cookie, "GET", "/api/generation/history", None).await;
    assert_eq!(status, 200);
    let run_ids: Vec<&str> = hist["runs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["id"].as_str().unwrap())
        .collect();
    assert_eq!(run_ids, vec![real_id.as_str()]);
}

#[tokio::test]
async fn ephemeral_cancel_works_for_queued_running_and_paused_with_10m_expiry() {
    use super::retention::EPHEMERAL_RETENTION_SECONDS;

    let store = Store::new();
    let auth = &store.auth;
    let owner = store.owner("a");
    let session = auth.sign_in("a", "test", "127.0.0.1").unwrap();
    let cookie = format!("__Host-emotiona_session={}", session.token);
    let router = crate::try_app(crate::Config::new(auth.clone())).unwrap();

    // 1) Queued ephemeral job.
    let queued_id = id(10);
    let (status, _) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(generation_submission(&queued_id, Some(true))),
    )
    .await;
    assert_eq!(status, 202);
    let (status, cancelled) = api_call(
        &router,
        &cookie,
        "POST",
        &format!("/api/generation/jobs/{queued_id}/cancel"),
        Some(json!({"owner": "a"})),
    )
    .await;
    assert_eq!(status, 200, "{cancelled}");
    assert_eq!(cancelled["state"], "cancelled");
    assert_eq!(cancelled["expiresAt"], START + EPHEMERAL_RETENTION_SECONDS);

    // 2) Running ephemeral job.
    let running_id = id(11);
    let (status, _) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(generation_submission(&running_id, Some(true))),
    )
    .await;
    assert_eq!(status, 202);
    let lease = worker::claim(auth, false, || true).unwrap();
    assert!(lease.is_some());
    let (status, cancelled) = api_call(
        &router,
        &cookie,
        "POST",
        &format!("/api/generation/jobs/{running_id}/cancel"),
        Some(json!({"owner": "a"})),
    )
    .await;
    assert_eq!(status, 200, "{cancelled}");
    assert_eq!(cancelled["state"], "cancelled");
    assert_eq!(cancelled["expiresAt"], START + EPHEMERAL_RETENTION_SECONDS);

    // 3) Paused ephemeral job.
    let paused_id = id(12);
    let (status, _) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(generation_submission(&paused_id, Some(true))),
    )
    .await;
    assert_eq!(status, 202);
    let (status, paused) = api_call(
        &router,
        &cookie,
        "POST",
        &format!("/api/generation/jobs/{paused_id}/pause"),
        Some(json!({"owner": "a"})),
    )
    .await;
    assert_eq!(status, 200, "{paused}");
    assert_eq!(paused["state"], "paused");
    let (status, cancelled) = api_call(
        &router,
        &cookie,
        "POST",
        &format!("/api/generation/jobs/{paused_id}/cancel"),
        Some(json!({"owner": "a"})),
    )
    .await;
    assert_eq!(status, 200, "{cancelled}");
    assert_eq!(cancelled["state"], "cancelled");
    assert_eq!(cancelled["expiresAt"], START + EPHEMERAL_RETENTION_SECONDS);

    store.advance(EPHEMERAL_RETENTION_SECONDS + 1);
    worker::tick(auth, false, || true).unwrap();
    let (jobs_left, archived): (i64, i64) = auth
        .db()
        .query_row(
            "SELECT (SELECT count(*) FROM generation_jobs WHERE owner = ?1),
                    (SELECT count(*) FROM generation_expired_history WHERE owner = ?1)",
            [owner],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!((jobs_left, archived), (0, 0));
}

#[tokio::test]
async fn ephemeral_optimizer_job_completes_with_10m_ttl_and_zero_history_footprint() {
    use super::retention::EPHEMERAL_RETENTION_SECONDS;

    let store = Store::new();
    let auth = &store.auth;
    let owner = store.owner("a");
    let session = auth.sign_in("a", "test", "127.0.0.1").unwrap();
    let cookie = format!("__Host-emotiona_session={}", session.token);
    let router = crate::try_app(crate::Config::new(auth.clone())).unwrap();

    let job_id = id(20);
    let (status, created) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(optimizer_submission(&job_id, Some(true))),
    )
    .await;
    assert_eq!(status, 202, "{created}");
    assert_eq!(created["state"], "queued");

    // Idempotent retry checks ephemeral flag too.
    let (status, _) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(optimizer_submission(&job_id, Some(false))),
    )
    .await;
    assert_eq!(status, 409);

    worker::tick(auth, false, || true).unwrap();
    let (status, done) = api_call(
        &router,
        &cookie,
        "GET",
        &format!("/api/generation/jobs/{job_id}"),
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(done["state"], "succeeded");
    assert_eq!(done["expiresAt"], START + EPHEMERAL_RETENTION_SECONDS);

    let (status, result_json) = api_call(
        &router,
        &cookie,
        "GET",
        &format!("/api/generation/jobs/{job_id}/result"),
        None,
    )
    .await;
    assert_eq!(status, 200, "{result_json}");
    assert_eq!(result_json["driver"], "lines-optimizer-v1");

    let (status, hist) = api_call(&router, &cookie, "GET", "/api/generation/history", None).await;
    assert_eq!(status, 200);
    assert_eq!(hist["runs"], json!([]));
    assert_eq!(hist["measuredBytes"], 0);
    assert_eq!(hist["reservedBytes"], 0);

    store.advance(EPHEMERAL_RETENTION_SECONDS + 1);
    worker::tick(auth, false, || true).unwrap();
    let remaining: i64 = auth
        .db()
        .query_row(
            "SELECT count(*) FROM generation_jobs WHERE owner = ?1",
            [owner],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(remaining, 0);
}

#[tokio::test]
async fn ephemeral_quotas_are_isolated_from_real_quotas_and_bounded() {
    let store = Store::new();
    let auth = &store.auth;
    let owner = store.owner("a");
    let session = auth.sign_in("a", "test", "127.0.0.1").unwrap();
    let cookie = format!("__Host-emotiona_session={}", session.token);
    let router = crate::try_app(crate::Config::new(auth.clone())).unwrap();

    // 1) Fill normal OWNER_QUEUED = 4.
    for i in 1..=4 {
        let (status, body) = api_call(
            &router,
            &cookie,
            "POST",
            "/api/generation/jobs",
            Some(generation_submission(&id(i), None)),
        )
        .await;
        assert_eq!(status, 202, "real queued {i}: {body}");
    }
    let (status, err) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(generation_submission(&id(5), None)),
    )
    .await;
    assert_eq!(status, 429, "{err}");
    assert_eq!(err["error"]["code"], "job_capacity");

    // Ephemeral jobs still succeed up to EPHEMERAL_OWNER_QUEUED = 2 even when normal queue is full.
    for i in 101..=102 {
        let (status, body) = api_call(
            &router,
            &cookie,
            "POST",
            "/api/generation/jobs",
            Some(generation_submission(&id(i), Some(true))),
        )
        .await;
        assert_eq!(status, 202, "ephemeral queued {i}: {body}");
    }
    let (status, err) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(generation_submission(&id(103), Some(true))),
    )
    .await;
    assert_eq!(status, 429, "{err}");
    assert_eq!(err["error"]["code"], "job_capacity");

    // Cancelling one real job lets a real job enqueue even while ephemeral queue is full.
    let (status, _) = api_call(
        &router,
        &cookie,
        "POST",
        &format!("/api/generation/jobs/{}/cancel", id(1)),
        Some(json!({"owner": "a"})),
    )
    .await;
    assert_eq!(status, 200);
    let (status, body) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(generation_submission(&id(6), None)),
    )
    .await;
    assert_eq!(status, 202, "{body}");

    // Cancel all currently queued jobs so we can test row limits cleanly.
    for i in [2, 3, 4, 6, 101, 102] {
        let (status, _) = api_call(
            &router,
            &cookie,
            "POST",
            &format!("/api/generation/jobs/{}/cancel", id(i)),
            Some(json!({"owner": "a"})),
        )
        .await;
        assert_eq!(status, 200);
    }

    // 2) Fill ephemeral OWNER_ROWS = 16 (we already have 2 cancelled ephemeral rows: 101, 102).
    let account = auth.authenticate(&session.token).unwrap().unwrap();
    for i in 103..=116 {
        let draft = serde_json::value::to_raw_value(&input(1, "A", 1)["draft"]).unwrap();
        let plan = serde_json::from_value(json!({
            "cap":"5000000",
            "exacts":[{"payout":"2000000", "probability":{"numerator":"1","denominator":"1"}}],
            "ranges":[]
        }))
        .unwrap();
        let settings = emotiona_contract::generation::Settings {
            seed_prefix: [0; 24],
            seed_budget: 4,
            evidence_seeds: 0,
            enumeration_limit: 1,
            max_retained: 4,
            retention_policy: Default::default(),
        };
        let mut prepared = generation::prepare(Some(&draft), None, plan, settings, None).unwrap();
        prepared.job.ephemeral = true;
        store::enqueue_run(auth, &account, &id(i), prepared, None).unwrap();
        store::cancel(auth, &account, &id(i), false).unwrap();
    }
    // 17th ephemeral row is rejected with 429 job_capacity (retained_jobs).
    let (status, err) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(generation_submission(&id(117), Some(true))),
    )
    .await;
    assert_eq!(status, 429, "{err}");
    assert_eq!(err["error"]["code"], "job_capacity");

    // Real jobs still enqueue and can fill up to OWNER_ROWS = 64 despite ephemeral rows being full!
    // We currently have 5 real rows (1, 2, 3, 4, 6). Add 59 more to reach 64.
    for i in 7..=65 {
        real(auth, &account, i, 1).unwrap();
        store::cancel(auth, &account, &id(i), false).unwrap();
    }
    assert!(matches!(
        real(auth, &account, 66, 1),
        Err(Error::Limit("retained_jobs"))
    ));

    // 3) Ephemeral byte quota isolation: fill real byte quota completely via artifact_reservations
    // and clear ephemeral rows; ephemeral job still succeeds, and exceeding EPHEMERAL_OWNER_BYTES fails.
    auth.db()
        .execute(
            "DELETE FROM generation_jobs WHERE owner = ?1 AND ephemeral = 1",
            [owner],
        )
        .unwrap();
    write(auth, |tx, now| {
        let (used, _) = super::retention::reserved(tx, owner, super::retention::QuotaScope::Real)?;
        super::retention::reserve(
            tx,
            owner,
            "fill-real-bytes",
            super::retention::OWNER_BYTES - used,
            now + 60,
            now,
        )
    })
    .unwrap();
    // Real quota is full, yet an ephemeral job succeeds because it uses the separate ephemeral cap.
    let (status, body) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(generation_submission(&id(200), Some(true))),
    )
    .await;
    assert_eq!(status, 202, "{body}");
    // Bumping the ephemeral row's reserved_bytes to EPHEMERAL_OWNER_BYTES blocks the next ephemeral job.
    auth.db()
        .execute(
            "UPDATE generation_jobs SET reserved_bytes = ?1 WHERE owner = ?2 AND id = ?3",
            (super::retention::EPHEMERAL_OWNER_BYTES, owner, id(200)),
        )
        .unwrap();
    let (status, err) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(generation_submission(&id(201), Some(true))),
    )
    .await;
    assert_eq!(status, 429, "{err}");
    assert_eq!(err["error"]["code"], "job_capacity");
}

#[tokio::test]
async fn stub_driver_rejects_ephemeral_flag_with_400() {
    let store = Store::new();
    let auth = &store.auth;
    let session = auth.sign_in("a", "test", "127.0.0.1").unwrap();
    let cookie = format!("__Host-emotiona_session={}", session.token);

    for stub_enabled in [true, false] {
        let mut config = crate::Config::new(auth.clone());
        config.generation_stub = stub_enabled;
        let router = crate::try_app(config).unwrap();

        let mut explicit_stub = input(4, "A", 1);
        explicit_stub["driver"] = json!("seed-stub-v1");
        explicit_stub["ephemeral"] = json!(true);
        let (status, body) = api_call(
            &router,
            &cookie,
            "POST",
            "/api/generation/jobs",
            Some(explicit_stub),
        )
        .await;
        assert_eq!(status, 400, "stub_enabled={stub_enabled}: {body}");
        assert_eq!(body["error"]["code"], "invalid_job_input");

        let mut implicit_stub = input(4, "A", 1);
        implicit_stub["ephemeral"] = json!(true);
        let (status, body) = api_call(
            &router,
            &cookie,
            "POST",
            "/api/generation/jobs",
            Some(implicit_stub),
        )
        .await;
        assert_eq!(status, 400, "stub_enabled={stub_enabled}: {body}");
        assert_eq!(body["error"]["code"], "invalid_job_input");
    }
}

#[tokio::test]
async fn lines_optimizer_v2_streams_permit_free_progress_and_completes_without_work_limit() {
    let store = Store::new();
    let auth = &store.auth;
    auth.create_member("b", "test").unwrap();
    let session_a = auth.sign_in("a", "test", "127.0.0.1").unwrap();
    let cookie_a = format!("__Host-emotiona_session={}", session_a.token);
    let session_b = auth.sign_in("b", "test", "127.0.0.1").unwrap();
    let cookie_b = format!("__Host-emotiona_session={}", session_b.token);

    let checkpoints = std::sync::Arc::new(super::Checkpoints::default());
    let run_limit = std::sync::Arc::new(tokio::sync::Semaphore::new(1));
    let mut config = crate::Config::new(auth.clone());
    config.run_limit = run_limit.clone();
    let router = crate::app_with_checkpoints(config, checkpoints.clone()).unwrap();

    let draft: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../../libs/emotiona/contract/tests/fixtures/orchard-free-spins.json"
    ))
    .unwrap();
    let job_id = id(901);
    let submission = json!({
        "version": 1,
        "driver": "lines-optimizer-v2",
        "id": job_id,
        "owner": "a",
        "ephemeral": true,
        "draft": draft,
        "settings": {
            "config": {
                "preset": "custom",
                "generations": 5,
                "populationSize": 6,
                "trainingRounds": 64,
                "holdoutRounds": 256,
                "holdoutTopK": 3
            },
            "maxSeconds": 60,
            "sampleSeed": vec![7u8; 32],
            "cap": "10000000",
            "targetRtp": "960000",
            "targetHitPpm": 350000,
            "priority": { "rtp": 85, "hit": 25, "edits": 10, "diversity": 10 },
            "awards": [
                { "symbolId": "cherry", "count": 3, "min": "500000", "max": "1500000", "increment": "500000" },
                { "symbolId": "seven", "count": 5, "min": "2000000", "max": "6000000", "increment": "500000" }
            ],
            "featureWeights": {
                "baseline": [
                    ["bell", 40], ["cherry", 16], ["diamond", 16],
                    ["lemon", 12], ["seven", 12], ["star", 4]
                ],
                "bounds": [
                    { "symbolId": "bell", "min": 4, "max": 60 },
                    { "symbolId": "star", "min": 1, "max": 12 }
                ]
            }
        }
    });

    let (status, created) = api_call(
        &router,
        &cookie_a,
        "POST",
        "/api/generation/jobs",
        Some(submission),
    )
    .await;
    assert_eq!(status, 202, "{created}");
    // 5 evolved gens + Gen 0 + 1 holdout step = 7 steps.
    assert_eq!(created["seedCount"], 7);
    assert_eq!(created["cursor"], 0);
    assert_eq!(created["state"], "queued");

    // Exhaust ALL `run_limit` permits and verify `/progress` STILL succeeds (permit-free!).
    let _held_permit = run_limit.clone().acquire_owned().await.unwrap();
    let (status, queued_progress) = api_call(
        &router,
        &cookie_a,
        "GET",
        &format!("/api/generation/jobs/{job_id}/progress?since=0"),
        None,
    )
    .await;
    assert_eq!(
        status, 200,
        "permit-free progress failed: {queued_progress}"
    );
    assert_eq!(queued_progress["driver"], "lines-optimizer-v2");
    assert_eq!(queued_progress["phase"], "queued");
    assert_eq!(queued_progress["generations"].as_array().unwrap().len(), 0);

    // Owner isolation: user `b` cannot read `a`'s optimizer v2 progress.
    let (status, _) = api_call(
        &router,
        &cookie_b,
        "GET",
        &format!("/api/generation/jobs/{job_id}/progress?since=0"),
        None,
    )
    .await;
    assert_eq!(status, 404);

    // Tick 1: advances cursor by OPTIMIZER_V2_BATCH (2) -> Gen 0 and Gen 1.
    worker::tick_with_cache(auth, false, &checkpoints, || true).unwrap();
    let (status, p1) = api_call(
        &router,
        &cookie_a,
        "GET",
        &format!("/api/generation/jobs/{job_id}/progress?since=0"),
        None,
    )
    .await;
    assert_eq!(status, 200, "{p1}");
    assert_eq!(p1["cursor"], 2);
    assert_eq!(p1["phase"], "evolving");
    assert_eq!(p1["generations"].as_array().unwrap().len(), 2);
    assert!(p1["evalsPerSecond"].as_u64().unwrap_or(0) >= 1);

    // Status endpoint also exposes `evalsPerSecond` (and not `roundsPerSecond`).
    let (status, job_status) = api_call(
        &router,
        &cookie_a,
        "GET",
        &format!("/api/generation/jobs/{job_id}"),
        None,
    )
    .await;
    assert_eq!(status, 200, "{job_status}");
    assert!(job_status["evalsPerSecond"].as_u64().unwrap_or(0) >= 1);
    assert!(job_status.get("roundsPerSecond").is_none());

    // Incremental `?since=2` returns only generations >= 2.
    worker::tick_with_cache(auth, false, &checkpoints, || true).unwrap();
    let (status, p2) = api_call(
        &router,
        &cookie_a,
        "GET",
        &format!("/api/generation/jobs/{job_id}/progress?since=2"),
        None,
    )
    .await;
    assert_eq!(status, 200, "{p2}");
    assert_eq!(p2["cursor"], 4);
    let gens = p2["generations"].as_array().unwrap();
    assert_eq!(gens.len(), 2);
    assert_eq!(gens[0]["generation"], 2);
    assert_eq!(gens[1]["generation"], 3);

    // Tick 3: cursor 4 -> 6 (Gen 4, Gen 5 -> ready for holdout!).
    worker::tick_with_cache(auth, false, &checkpoints, || true).unwrap();
    let (status, p3) = api_call(
        &router,
        &cookie_a,
        "GET",
        &format!("/api/generation/jobs/{job_id}/progress?since=4"),
        None,
    )
    .await;
    assert_eq!(status, 200, "{p3}");
    assert_eq!(p3["cursor"], 6);
    assert_eq!(p3["phase"], "holdout");

    // Tick 4: runs holdout verification and finishes (cursor == 7, no work_limit failure!).
    worker::tick_with_cache(auth, false, &checkpoints, || true).unwrap();
    let (status, final_job) = api_call(
        &router,
        &cookie_a,
        "GET",
        &format!("/api/generation/jobs/{job_id}"),
        None,
    )
    .await;
    assert_eq!(status, 200, "{final_job}");
    assert_eq!(final_job["state"], "succeeded");
    assert_eq!(final_job["cursor"], 7);

    let (status, report_json) = api_call(
        &router,
        &cookie_a,
        "GET",
        &format!("/api/generation/jobs/{job_id}/result"),
        None,
    )
    .await;
    assert_eq!(status, 200, "{report_json}");
    let report: emotiona_contract::optimization::GeneticReport =
        serde_json::from_value(report_json).unwrap();
    assert!(report.holdout_verified);
    assert_eq!(report.generations.len(), 6);
    assert!(!report.ranked.is_empty());
}

#[tokio::test]
async fn lines_optimizer_v2_enforces_cancellation_fencing_and_digest_integrity() {
    let store = Store::new();
    let auth = &store.auth;
    let session = auth.sign_in("a", "test", "127.0.0.1").unwrap();
    let cookie = format!("__Host-emotiona_session={}", session.token);
    let router = crate::try_app(crate::Config::new(auth.clone())).unwrap();

    let draft: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../../libs/emotiona/contract/tests/fixtures/orchard-free-spins.json"
    ))
    .unwrap();
    let job_id = id(902);
    let submission = json!({
        "version": 1,
        "driver": "lines-optimizer-v2",
        "id": job_id,
        "owner": "a",
        "ephemeral": true,
        "draft": draft,
        "settings": {
            "config": {
                "preset": "custom",
                "generations": 2,
                "populationSize": 4,
                "trainingRounds": 32,
                "holdoutRounds": 256,
                "holdoutTopK": 2
            },
            "sampleSeed": vec![11u8; 32],
            "cap": "10000000",
            "targetRtp": "960000",
            "targetHitPpm": 350000,
            "awards": [
                { "symbolId": "cherry", "count": 3, "min": "500000", "max": "1500000", "increment": "500000" }
            ]
        }
    });
    let (status, _) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(submission),
    )
    .await;
    assert_eq!(status, 202);

    // Claim a lease, cancel the job mid-flight, then attempt to publish -> fenced!
    let lease = worker::claim(auth, false, || true).unwrap().unwrap();
    let (status, cancelled) = api_call(
        &router,
        &cookie,
        "POST",
        &format!("/api/generation/jobs/{job_id}/cancel"),
        Some(json!({ "owner": "a" })),
    )
    .await;
    assert_eq!(status, 200, "{cancelled}");
    assert_eq!(cancelled["state"], "cancelled");

    let progress = worker::evaluate(&lease);
    assert!(progress.is_some());
    assert!(!worker::publish(auth, &lease, progress).unwrap());
    let (status, _) = api_call(
        &router,
        &cookie,
        "GET",
        &format!("/api/generation/jobs/{job_id}/result"),
        None,
    )
    .await;
    assert_eq!(status, 404);
}

#[tokio::test]
async fn optimizer_v2_extended_real_game_genes_and_policy_run_through_worker_and_progress() {
    let store = Store::new();
    let auth = &store.auth;
    let session = auth.sign_in("a", "test", "127.0.0.1").unwrap();
    let cookie = format!("__Host-emotiona_session={}", session.token);
    let checkpoints = std::sync::Arc::new(super::Checkpoints::default());
    let router =
        crate::app_with_checkpoints(crate::Config::new(auth.clone()), checkpoints.clone()).unwrap();

    let mut draft: serde_json::Value = serde_json::from_str::<serde_json::Value>(include_str!(
        "../../../../../libs/emotiona/contract/tests/fixtures/grid-effects-v7-identity.json"
    ))
    .unwrap()["draft"]
        .clone();
    draft["gridEffects"]["limit"] = json!(8);
    draft["winRules"]["rules"][0]["minimum"] = json!(8);
    draft["winRules"]["rules"][0]["awards"] = json!([{ "count": 8, "amount": "1000000" }]);
    draft["maximumReturnPolicy"] = json!({"version": 1, "kind": "pool-exclusion"});

    let job_id = id(903);
    let submission = json!({
        "version": 1,
        "driver": "lines-optimizer-v2",
        "id": job_id,
        "owner": "a",
        "ephemeral": true,
        "draft": draft,
        "settings": {
            "config": {
                "preset": "custom",
                "generations": 2,
                "populationSize": 4,
                "trainingRounds": 32,
                "holdoutRounds": 256,
                "holdoutTopK": 2
            },
            "sampleSeed": vec![21u8; 32],
            "cap": "20000000",
            "targetRtp": "960000",
            "ruleAwards": [
                { "ruleId": "a-pay", "count": 8, "min": "500000", "max": "3000000", "increment": "500000" }
            ],
            "gridRefillWeights": {
                "baseline": [["a", 2], ["star", 6]],
                "bounds": [
                    { "symbolId": "a", "min": 1, "max": 8 },
                    { "symbolId": "star", "min": 1, "max": 12 }
                ]
            },
            "gridCollectWeights": [{
                "actionId": "coin",
                "baseline": [["3000000", 2], ["5000000", 6]],
                "bounds": [
                    { "amount": "3000000", "min": 1, "max": 8 },
                    { "amount": "5000000", "min": 1, "max": 8 }
                ]
            }]
        }
    });

    let (status, created) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(submission),
    )
    .await;
    assert_eq!(status, 202, "{created}");
    assert_eq!(created["seedCount"], 4);

    // Run worker ticks to completion across checkpoint boundaries.
    for _ in 0..4 {
        worker::tick_with_cache(auth, false, &checkpoints, || true).unwrap();
    }

    let (status, progress) = api_call(
        &router,
        &cookie,
        "GET",
        &format!("/api/generation/jobs/{job_id}/progress?since=0"),
        None,
    )
    .await;
    assert_eq!(status, 200, "{progress}");
    assert_eq!(progress["phase"], "complete");
    assert_eq!(progress["generations"].as_array().unwrap().len(), 3);

    let (status, result) = api_call(
        &router,
        &cookie,
        "GET",
        &format!("/api/generation/jobs/{job_id}/result"),
        None,
    )
    .await;
    assert_eq!(status, 200, "{result}");
    assert_eq!(result["maximumReturnPolicy"]["kind"], "pool-exclusion");
    assert_eq!(result["support"]["ruleAwards"], true);
    assert_eq!(result["support"]["gridRefillWeights"], true);
    assert_eq!(result["support"]["gridCollectWeights"], true);
    assert_eq!(result["holdoutVerified"], true);
    assert!(!result["ranked"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn optimizer_v2_preserves_pre_slice2_input_bytes_and_rejects_oversized_ephemeral_up_front() {
    // H1: A frozen InputV2 serialized BEFORE Slice 2 (omitting ruleAwards, ruleAwardTies,
    // ruleAwardOrder, gridCollectWeights) must still re-serialize identically and advance in evaluate_v2.
    let draft: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../../libs/emotiona/contract/tests/fixtures/orchard-free-spins.json"
    ))
    .unwrap();
    let draft_raw = serde_json::value::to_raw_value(&draft).unwrap();
    let settings_val = json!({
        "config": {
            "preset": "custom",
            "generations": 2,
            "populationSize": 4,
            "trainingRounds": 32,
            "holdoutRounds": 256,
            "holdoutTopK": 2
        },
        "sampleSeed": vec![5u8; 32],
        "cap": "10000000",
        "targetRtp": "960000",
        "awards": [
            { "symbolId": "cherry", "count": 3, "min": "500000", "max": "1500000", "increment": "500000" }
        ]
    });
    let settings_raw = serde_json::value::to_raw_value(&settings_val).unwrap();
    let prepared = super::optimizer::prepare_v2(&draft_raw, &settings_raw, true).unwrap();
    let prepared_json: serde_json::Value = serde_json::from_slice(&prepared.bytes).unwrap();
    let settings_obj = prepared_json["settings"].as_object().unwrap();
    assert!(!settings_obj.contains_key("ruleAwards"));
    assert!(!settings_obj.contains_key("ruleAwardTies"));
    assert!(!settings_obj.contains_key("ruleAwardOrder"));
    assert!(!settings_obj.contains_key("gridCollectWeights"));

    let evaluated = super::optimizer::evaluate_v2(
        &prepared.bytes,
        &prepared.snapshot_hash,
        prepared.seed_count,
        0,
        b"[]",
        0,
        false,
        false,
        &ComputePool::single_threaded(),
    );
    assert!(
        evaluated.is_some(),
        "pre-Slice-2 InputV2 bytes must evaluate without invalid_checkpoint"
    );

    // M2: An oversized 64×64 high-dimensional ephemeral submission is rejected up front with
    // `storage_bytes` instead of running 65 steps and failing on step 66/66.
    let symbols: Vec<String> = (0..24)
        .map(|i| format!("sym_{i:02}_padding_name"))
        .collect();
    let strip: Vec<String> = symbols.clone();
    let awards_def: Vec<serde_json::Value> = symbols
        .iter()
        .flat_map(|sym| {
            [3_usize, 4, 5].into_iter().map(move |count| {
                json!({
                    "symbolId": sym,
                    "count": count,
                    "amount": [format!("{count}")],
                    "quantize": "exact"
                })
            })
        })
        .collect();
    let big_draft = json!({
        "version": 1,
        "evaluatorVersion": 1,
        "streamVersion": 1,
        "id": "big-storage-check",
        "modeId": "base",
        "modes": [{
            "id": "base",
            "symbols": symbols,
            "strips": [strip, strip, strip, strip, strip],
            "lines": [{"id": "middle", "rows": [1, 1, 1, 1, 1]}],
            "awards": awards_def
        }]
    });
    let big_award_bounds: Vec<serde_json::Value> = symbols
        .iter()
        .flat_map(|sym| {
            [3_usize, 4, 5].into_iter().map(move |count| {
                json!({
                    "symbolId": sym,
                    "count": count,
                    "min": "1000000",
                    "max": "10000000",
                    "increment": "1000000"
                })
            })
        })
        .collect();
    let big_counts: Vec<serde_json::Value> = (0..5)
        .flat_map(|reel| {
            symbols.iter().map(move |sym| {
                json!({
                    "reel": reel,
                    "symbolId": sym,
                    "min": 0,
                    "max": 4
                })
            })
        })
        .collect();
    let big_settings = json!({
        "config": {
            "preset": "custom",
            "generations": 64,
            "populationSize": 64,
            "trainingRounds": 32,
            "holdoutRounds": 256,
            "holdoutTopK": 16
        },
        "sampleSeed": vec![9u8; 32],
        "cap": "50000000",
        "targetRtp": "960000",
        "awards": big_award_bounds,
        "counts": big_counts
    });
    let big_draft_raw = serde_json::value::to_raw_value(&big_draft).unwrap();
    let big_settings_raw = serde_json::value::to_raw_value(&big_settings).unwrap();
    let ephemeral_err = super::optimizer::prepare_v2(&big_draft_raw, &big_settings_raw, true);
    assert!(
        matches!(ephemeral_err, Err(super::Error::Limit("storage_bytes"))),
        "expected upfront storage_bytes rejection for oversized 64×64 ephemeral job"
    );
    // The same 192-gene 64×64 job fits comfortably inside the 12 MiB durable cap!
    let durable_ok = super::optimizer::prepare_v2(&big_draft_raw, &big_settings_raw, false);
    assert!(
        durable_ok.is_ok(),
        "expected durable 64×64 192-gene job to fit 12 MiB reservation"
    );

    // Timeout reservation regression: a 16×16 job with 64-byte symbol IDs and `maxSeconds`
    // that fills the archive and times out BEFORE holdout (emitting the full archive in
    // `result`) must stay strictly within its `prepare_v2` reservation.
    let long_syms: Vec<String> = (0..12)
        .map(|i| format!("sym_{i:02}_{}", "x".repeat(56)))
        .collect();
    assert!(long_syms.iter().all(|s| s.len() == 63));
    let long_strip: Vec<String> = long_syms.clone();
    let long_awards_def: Vec<serde_json::Value> = long_syms
        .iter()
        .flat_map(|sym| {
            [3_usize, 4, 5].into_iter().map(move |count| {
                json!({
                    "symbolId": sym,
                    "count": count,
                    "amount": [format!("{count}")],
                    "quantize": "exact"
                })
            })
        })
        .collect();
    let long_draft = json!({
        "version": 1,
        "evaluatorVersion": 1,
        "streamVersion": 1,
        "id": "long-id-timeout-check",
        "modeId": "base",
        "modes": [{
            "id": "base",
            "symbols": long_syms,
            "strips": [long_strip, long_strip, long_strip, long_strip, long_strip],
            "lines": [{"id": "middle", "rows": [1, 1, 1, 1, 1]}],
            "awards": long_awards_def
        }]
    });
    let long_award_bounds: Vec<serde_json::Value> = long_syms
        .iter()
        .flat_map(|sym| {
            [3_usize, 4, 5].into_iter().map(move |count| {
                json!({
                    "symbolId": sym,
                    "count": count,
                    "min": "1000000",
                    "max": "10000000",
                    "increment": "1000000"
                })
            })
        })
        .collect();
    let long_settings = json!({
        "config": {
            "preset": "custom",
            "generations": 16,
            "populationSize": 16,
            "trainingRounds": 32,
            "holdoutRounds": 256,
            "holdoutTopK": 8
        },
        "maxSeconds": 120,
        "sampleSeed": vec![17u8; 32],
        "cap": "50000000",
        "targetRtp": "960000",
        "awards": long_award_bounds
    });
    let long_draft_raw = serde_json::value::to_raw_value(&long_draft).unwrap();
    let long_settings_raw = serde_json::value::to_raw_value(&long_settings).unwrap();
    let long_prepared = super::optimizer::prepare_v2(&long_draft_raw, &long_settings_raw, true)
        .expect("16×16 long-ID job fits ephemeral reservation");

    let mut cursor = 0;
    let mut checkpoint = b"[]".to_vec();
    // Run up to the last generation before holdout (16 generations = 17 steps; stop at step 16)
    while cursor < 16 {
        let (prog, _) = super::optimizer::evaluate_v2(
            &long_prepared.bytes,
            &long_prepared.snapshot_hash,
            long_prepared.seed_count,
            cursor,
            &checkpoint,
            0,
            false,
            false,
            &ComputePool::single_threaded(),
        )
        .expect("step evaluates");
        cursor = prog.cursor;
        checkpoint = prog.ids;
    }
    // Trigger timeout right before holdout (`elapsed_seconds >= maxSeconds = 120`)!
    let (timed_out_prog, _) = super::optimizer::evaluate_v2(
        &long_prepared.bytes,
        &long_prepared.snapshot_hash,
        long_prepared.seed_count,
        cursor,
        &checkpoint,
        120,
        false,
        false,
        &ComputePool::single_threaded(),
    )
    .expect("timeout produces report");
    assert_eq!(timed_out_prog.failure, Some("time_limit"));
    let result_bytes = timed_out_prog
        .result
        .expect("timeout emits terminal report");
    let used = long_prepared.bytes.len() + timed_out_prog.ids.len() + result_bytes.len();
    assert!(
        used <= long_prepared.reservation,
        "timed-out report ({used} bytes) exceeded reservation ({} bytes)",
        long_prepared.reservation
    );
}

#[tokio::test]
async fn optimizer_v2_until_target_stop_endpoint_heartbeat_and_safety_cap() {
    let store = Store::new();
    let auth = &store.auth;
    let session = auth.sign_in("a", "test", "127.0.0.1").unwrap();
    let cookie = format!("__Host-emotiona_session={}", session.token);
    let checkpoints = std::sync::Arc::new(super::Checkpoints::default());
    let router =
        crate::app_with_checkpoints(crate::Config::new(auth.clone()), checkpoints.clone()).unwrap();

    let draft: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../../libs/emotiona/contract/tests/fixtures/orchard-free-spins.json"
    ))
    .unwrap();
    let make_submission = |job_id: &str, max_seconds: u32, generations: u32| {
        json!({
            "version": 1,
            "driver": "lines-optimizer-v2",
            "id": job_id,
            "owner": "a",
            "ephemeral": true,
            "draft": draft,
            "settings": {
                "config": {
                    "preset": "until-target",
                    "generations": generations,
                    "populationSize": 4,
                    "trainingRounds": 32,
                    "holdoutRounds": 256,
                    "holdoutTopK": 2,
                    "targetStop": {
                        "rtpTolerancePpm": 100,
                        "hitTolerancePpm": 500,
                        "confirmRounds": 32000
                    }
                },
                "maxSeconds": max_seconds,
                "sampleSeed": vec![33u8; 32],
                "cap": "20000000",
                "targetRtp": "10000",
                "targetHitPpm": 950000,
                "awards": [
                    { "symbolId": "cherry", "count": 3, "min": "100000", "max": "2000000", "increment": "100000" }
                ]
            }
        })
    };

    // 1. User graceful `POST /stop` -> runs holdout & succeeds with stopReason = "user-stopped".
    let stop_id = id(910);
    let (status, _) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(make_submission(&stop_id, 600, 120)),
    )
    .await;
    assert_eq!(status, 202);
    worker::tick_with_cache(auth, false, &checkpoints, || true).unwrap();

    let (status, prog) = api_call(
        &router,
        &cookie,
        "GET",
        &format!("/api/generation/jobs/{stop_id}/progress?since=0"),
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(prog["untilTarget"], true);
    assert_eq!(prog["targetStop"]["rtpTolerancePpm"], 100);
    assert_eq!(prog["state"], "running");

    let (status, stopped_job) = api_call(
        &router,
        &cookie,
        "POST",
        &format!("/api/generation/jobs/{stop_id}/stop"),
        Some(json!({ "owner": "a" })),
    )
    .await;
    assert_eq!(status, 200, "{stopped_job}");

    worker::tick_with_cache(auth, false, &checkpoints, || true).unwrap();
    let (status, result) = api_call(
        &router,
        &cookie,
        "GET",
        &format!("/api/generation/jobs/{stop_id}/result"),
        None,
    )
    .await;
    assert_eq!(status, 200, "{result}");
    assert_eq!(result["stopReason"], "user-stopped");
    assert_eq!(result["holdoutVerified"], true);
    assert!(!result["ranked"].as_array().unwrap().is_empty());

    // 2. Client-polling heartbeat: polling `/progress` refreshes heartbeat; 61s without polling
    //    gracefully finalizes via holdout with stopReason = "user-stopped".
    let hb_id = id(911);
    let (status, _) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(make_submission(&hb_id, 600, 120)),
    )
    .await;
    assert_eq!(status, 202);
    store.advance(40);
    let (status, _) = api_call(
        &router,
        &cookie,
        "GET",
        &format!("/api/generation/jobs/{hb_id}/progress?since=0"),
        None,
    )
    .await;
    assert_eq!(status, 200);
    store.advance(30); // 70s since creation, but only 30s since last poll -> still running!
    worker::tick_with_cache(auth, false, &checkpoints, || true).unwrap();
    let (status, mid) = api_call(
        &router,
        &cookie,
        "GET",
        &format!("/api/generation/jobs/{hb_id}"),
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(mid["state"], "running");

    // Advance 61s with NO polls -> heartbeat expires and gracefully finishes via holdout!
    store.advance(61);
    worker::tick_with_cache(auth, false, &checkpoints, || true).unwrap();
    let (status, hb_result) = api_call(
        &router,
        &cookie,
        "GET",
        &format!("/api/generation/jobs/{hb_id}/result"),
        None,
    )
    .await;
    assert_eq!(status, 200, "{hb_result}");
    assert_eq!(hb_result["stopReason"], "user-stopped");
    assert_eq!(hb_result["holdoutVerified"], true);

    // 3. Soft wall-clock safety cap (`maxSeconds`) finishes via holdout with stopReason = "safety-limit"
    //    and state = "succeeded" (never failed: time_limit).
    let cap_id = id(912);
    let (status, _) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(make_submission(&cap_id, 90, 500)),
    )
    .await;
    assert_eq!(status, 202);
    store.advance(50);
    let (status, _) = api_call(
        &router,
        &cookie,
        "GET",
        &format!("/api/generation/jobs/{cap_id}/progress?since=0"),
        None,
    )
    .await;
    assert_eq!(status, 200);
    store.advance(45); // 95s elapsed (>= 90s cap), only 45s since poll -> safety-limit!
    worker::tick_with_cache(auth, false, &checkpoints, || true).unwrap();
    let (status, cap_job) = api_call(
        &router,
        &cookie,
        "GET",
        &format!("/api/generation/jobs/{cap_id}"),
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(cap_job["state"], "succeeded");
    assert!(cap_job["failure"].is_null());
    let (status, cap_result) = api_call(
        &router,
        &cookie,
        "GET",
        &format!("/api/generation/jobs/{cap_id}/result"),
        None,
    )
    .await;
    assert_eq!(status, 200, "{cap_result}");
    assert_eq!(cap_result["stopReason"], "safety-limit");
    assert_eq!(cap_result["holdoutVerified"], true);
}

#[test]
fn upgrades_legacy_archive_trigger_and_purged_reclaim_preserves_256_other_expired_summaries() {
    let store = Store::new();
    let owner = store.owner("a");
    let victim_game = "11111111-1111-4111-8111-111111111111";
    let other_game = "22222222-2222-4222-8222-222222222222";

    // Simulate a pre-migration database:
    // - generation_jobs without game_id / purged
    // - generation_expired_history without game_id
    // - old archive_generation_history trigger without WHEN old.purged = 0
    {
        let db = store.auth.db();
        db.execute_batch("PRAGMA foreign_keys = OFF;").unwrap();
        db.execute_batch(
            "BEGIN IMMEDIATE;
             DROP TRIGGER IF EXISTS archive_generation_history;
             DROP VIEW IF EXISTS generation_live_history;
             DROP TABLE IF EXISTS generation_expired_history;
             DROP TABLE IF EXISTS generation_jobs;
             CREATE TABLE generation_jobs (
                 owner INTEGER NOT NULL REFERENCES accounts(id),
                 id TEXT NOT NULL,
                 state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'succeeded', 'cancelled', 'failed')),
                 input_digest TEXT NOT NULL,
                 snapshot_hash TEXT NOT NULL,
                 seed_count INTEGER NOT NULL CHECK (seed_count BETWEEN 1 AND 500000),
                 cursor INTEGER NOT NULL CHECK (cursor BETWEEN 0 AND seed_count),
                 retained BLOB NOT NULL,
                 checkpoint_digest TEXT NOT NULL,
                 reserved_bytes INTEGER NOT NULL CHECK (reserved_bytes > 0),
                 batches INTEGER NOT NULL DEFAULT 0,
                 lease_epoch INTEGER NOT NULL DEFAULT 0,
                 lease_until INTEGER,
                 created_at INTEGER NOT NULL,
                 last_claim INTEGER,
                 expires_at INTEGER,
                 failure TEXT,
                 driver TEXT,
                 ephemeral INTEGER NOT NULL DEFAULT 0 CHECK (ephemeral IN (0, 1)),
                 stop_requested INTEGER NOT NULL DEFAULT 0 CHECK (stop_requested IN (0, 1)),
                 PRIMARY KEY (owner, id),
                 CHECK (lease_until IS NULL OR state = 'running'),
                 CHECK ((expires_at IS NULL) = (state IN ('queued', 'running'))),
                 CHECK ((failure IS NOT NULL) = (state = 'failed')),
                 CHECK (state <> 'succeeded' OR cursor = seed_count OR (driver IN ('lines-generation-v1', 'lines-optimizer-v2') AND cursor > 0))
             ) STRICT;
             CREATE TABLE generation_expired_history (
                 owner INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                 id TEXT NOT NULL,
                 created_at INTEGER NOT NULL,
                 expires_at INTEGER NOT NULL,
                 state TEXT NOT NULL,
                 snapshot_hash TEXT NOT NULL,
                 seed_count INTEGER NOT NULL,
                 cursor INTEGER NOT NULL,
                 failure TEXT,
                 provenance TEXT,
                 PRIMARY KEY (owner, id)
             ) STRICT;
             CREATE VIEW generation_live_history AS
             SELECT j.owner, j.id, j.created_at, j.expires_at,
                    CASE WHEN r.paused = 1 AND j.expires_at IS NULL THEN 'paused' ELSE j.state END AS state,
                    j.snapshot_hash, j.seed_count, j.cursor, j.failure,
                    NULL AS provenance,
                    i.digest AS artifact_input_digest, o.digest AS result_digest,
                    i.size + coalesce(o.size, 0) + length(j.retained) AS bytes,
                    b.job_id IS NOT NULL AS bookmarked
             FROM generation_runs r
             JOIN generation_jobs j ON j.owner = r.owner AND j.id = r.job_id
             JOIN generation_artifacts i ON i.owner = j.owner AND i.job_id = j.id AND i.kind = 'input'
             LEFT JOIN generation_artifacts o ON o.owner = j.owner AND o.job_id = j.id AND o.kind = 'result'
             LEFT JOIN generation_bookmarks b ON b.owner = j.owner AND b.job_id = j.id
             WHERE j.ephemeral = 0;
             CREATE TRIGGER archive_generation_history
             BEFORE DELETE ON generation_jobs
             BEGIN
                 INSERT INTO generation_expired_history
                 SELECT owner, id, created_at, expires_at, state, snapshot_hash, seed_count, cursor, failure, provenance
                 FROM generation_live_history WHERE owner = old.owner AND id = old.id AND expires_at IS NOT NULL;
             END;
             COMMIT;",
        )
        .unwrap();
        db.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
    }

    // Reopen upgrades the DB and replaces archive_generation_history with WHEN old.purged = 0.
    let migrated = store.reopen();
    {
        let mut db = migrated.db();
        super::retention::migrate(&mut db).unwrap();
        let trigger_sql: String = db
            .query_row(
                "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'archive_generation_history'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(
            trigger_sql.contains("old.purged = 0"),
            "upgraded trigger must guard on old.purged = 0: {trigger_sql}"
        );
    }

    let account = self::account(&migrated);
    // Insert victim_game and other_game directly into workspace_games.
    {
        let db = migrated.db();
        for (gid, title) in [(victim_game, "Victim"), (other_game, "Other")] {
            db.execute(
                "INSERT INTO workspace_games (id, owner_id, title, visibility, created_at, saved_at)
                 VALUES (?1, ?2, ?3, 'private', ?4, ?4)",
                (gid, owner, title, START),
            )
            .unwrap();
            db.execute(
                "INSERT INTO workspace_working (game_id, active_model, view) VALUES (?1, 'solar-ridge', 'targets')",
                [gid],
            )
            .unwrap();
        }
        // Fill 256 expired history rows for other_game so any ghost insert would evict one!
        for idx in 1..=256i64 {
            db.execute(
                "INSERT INTO generation_expired_history
                 (owner, id, created_at, expires_at, state, snapshot_hash, seed_count, cursor, failure, provenance, game_id)
                 VALUES (?1, ?2, ?3, ?4, 'succeeded', 'snap', 64, 64, NULL, '{}', ?5)",
                (owner, id(1000 + idx as usize), START + idx, START + idx + 100, other_game),
            )
            .unwrap();
        }
        // Also insert 2 pre-expired summaries for victim_game: one via game_id, one via legacy $.revision.gameId.
        db.execute(
            "INSERT INTO generation_expired_history
             (owner, id, created_at, expires_at, state, snapshot_hash, seed_count, cursor, failure, provenance, game_id)
             VALUES (?1, ?2, ?3, ?4, 'succeeded', 'snap', 64, 64, NULL, '{}', ?5)",
            (owner, id(2001), START + 500, START + 600, victim_game),
        )
        .unwrap();
        db.execute(
            "INSERT INTO generation_expired_history
             (owner, id, created_at, expires_at, state, snapshot_hash, seed_count, cursor, failure, provenance, game_id)
             VALUES (?1, ?2, ?3, ?4, 'succeeded', 'snap', 64, 64, NULL, ?5, NULL)",
            (
                owner,
                id(2002),
                START + 501,
                START + 601,
                json!({"revision": {"gameId": victim_game, "revisionId": "33333333-3333-4333-8333-333333333333"}}).to_string(),
            ),
        )
        .unwrap();
        // Keep other_game at 256 by re-checking (trim trigger evicted 2 oldest above, so restore them to test exact 256 preservation).
        db.execute(
            "DELETE FROM generation_expired_history WHERE owner = ?1 AND id IN (?2, ?3)",
            (owner, id(2001), id(2002)),
        )
        .unwrap();
        // Rebuild exact 254 other + 2 victim = 256 rows so nothing is evicted during setup, then add 2 more other after victim deletion check?
        // Actually: put 254 other_game rows + 2 victim_game rows -> after deleting 2 victim rows and 0 ghosts, all 254 other_game rows stay!
        // Even better: test with 256 other_game rows separately after verifying the 2 pre-expired victim rows are deleted.
        db.execute(
            "DELETE FROM generation_expired_history WHERE owner = ?1",
            [owner],
        )
        .unwrap();
        for idx in 1..=254i64 {
            db.execute(
                "INSERT INTO generation_expired_history
                 (owner, id, created_at, expires_at, state, snapshot_hash, seed_count, cursor, failure, provenance, game_id)
                 VALUES (?1, ?2, ?3, ?4, 'succeeded', 'snap', 64, 64, NULL, '{}', ?5)",
                (owner, id(1000 + idx as usize), START + idx, START + idx + 100, other_game),
            )
            .unwrap();
        }
        db.execute(
            "INSERT INTO generation_expired_history
             (owner, id, created_at, expires_at, state, snapshot_hash, seed_count, cursor, failure, provenance, game_id)
             VALUES (?1, ?2, ?3, ?4, 'succeeded', 'snap', 64, 64, NULL, '{}', ?5)",
            (owner, id(2001), START + 500, START + 600, victim_game),
        )
        .unwrap();
        db.execute(
            "INSERT INTO generation_expired_history
             (owner, id, created_at, expires_at, state, snapshot_hash, seed_count, cursor, failure, provenance, game_id)
             VALUES (?1, ?2, ?3, ?4, 'succeeded', 'snap', 64, 64, NULL, ?5, NULL)",
            (
                owner,
                id(2002),
                START + 501,
                START + 601,
                json!({"revision": {"gameId": victim_game, "revisionId": "33333333-3333-4333-8333-333333333333"}}).to_string(),
            ),
        )
        .unwrap();
    }

    // Create 4 live jobs for victim_game:
    // - job 1: succeeded + bookmarked + released export WITHOUT lease
    // - job 2: succeeded + active generation_read_leases (deferred job) + released export WITH active artifact_reservation_leases (deferred export)
    // - job 3: running (claimed by worker) -> must be cancelled & worker publish fenced
    // - job 4: legacy revision job with game_id = NULL and $.revision.gameId in input artifact
    // And 1 unrelated job 5 for other_game -> must remain completely untouched.
    let draft = serde_json::value::to_raw_value(&input(1, "A", 1)["draft"]).unwrap();
    let enqueue_for = |job_num: usize, gid: Option<&str>| {
        let prepared = prepare_sweep(Some(&draft), None, None).unwrap();
        store::enqueue_run_for_game(&migrated, &account, &id(job_num), prepared, None, gid).unwrap()
    };

    enqueue_for(1, Some(victim_game));
    worker::tick(&migrated, false, || true).unwrap();
    super::history::bookmark(&migrated, &account, &id(1), true).unwrap();

    enqueue_for(2, Some(victim_game));
    worker::tick(&migrated, false, || true).unwrap();

    enqueue_for(3, Some(victim_game));
    let running_lease = worker::claim(&migrated, false, || true).unwrap().unwrap();
    assert_eq!(running_lease.id, id(3));

    // Job 4: legacy revision job with game_id = NULL, matched only via input artifact $.revision.gameId.
    enqueue_for(4, None);
    worker::tick(&migrated, false, || true).unwrap();
    {
        let db = migrated.db();
        let old_input: Vec<u8> = db
            .query_row(
                "SELECT bytes FROM generation_artifacts WHERE owner = ?1 AND job_id = ?2 AND kind = 'input'",
                (owner, id(4)),
                |row| row.get(0),
            )
            .unwrap();
        let mut parsed: Value = serde_json::from_slice(&old_input).unwrap();
        parsed["revision"] =
            json!({"gameId": victim_game, "revisionId": "33333333-3333-4333-8333-333333333333"});
        db.execute(
            "UPDATE generation_artifacts SET bytes = ?3 WHERE owner = ?1 AND job_id = ?2 AND kind = 'input'",
            (owner, id(4), serde_json::to_vec(&parsed).unwrap()),
        )
        .unwrap();
    }

    // Job 5 belongs to other_game.
    enqueue_for(5, Some(other_game));
    worker::tick(&migrated, false, || true).unwrap();

    // Attach active read lease to job 2 and create two released export packages (one unleased, one leased).
    write(&migrated, |tx, now| {
        super::retention::acquire_run_lease(tx, owner, &id(2), "read-lease-1", now + 600, now)?;
        super::retention::reserve(tx, owner, "exp-free", 4096, now + 600, now)?;
        tx.execute(
            "INSERT INTO export_packages (owner, id, run, reservation_key, kind, input_digest, result_digest, state, bytes, sha256, binding)
             VALUES (?1, 'pkg-1', ?2, 'exp-free', 'development', 'in', 'out', 'released', X'0102', 'sha', 'bind')",
            (owner, id(1)),
        )?;
        super::retention::reserve(tx, owner, "exp-leased", 8192, now + 600, now)?;
        tx.execute(
            "INSERT INTO export_packages (owner, id, run, reservation_key, kind, input_digest, result_digest, state, bytes, sha256, binding)
             VALUES (?1, 'pkg-2', ?2, 'exp-leased', 'development', 'in', 'out', 'released', X'0304', 'sha', 'bind')",
            (owner, id(2)),
        )?;
        super::retention::acquire_reservation_lease(
            tx,
            owner,
            "exp-leased",
            "dl-lease-1",
            now + 600,
            now,
        )?;
        Ok(())
    })
    .unwrap();

    let summary = write(&migrated, |tx, now| {
        Ok(super::retention::reclaim_for_game(
            tx,
            owner,
            victim_game,
            now,
        )?)
    })
    .unwrap();
    assert_eq!(
        summary,
        super::retention::ReclaimSummary {
            reclaimed_jobs: 3,    // jobs 1, 3, 4
            deferred_jobs: 1,     // job 2 (active read lease)
            reclaimed_exports: 1, // exp-free
            deferred_exports: 1,  // exp-leased (active reservation lease)
        }
    );

    // Worker holding the stale lease on job 3 cannot publish after deletion.
    let stale_progress = worker::evaluate(&running_lease);
    assert!(!worker::publish(&migrated, &running_lease, stale_progress).unwrap());

    // Pre-expired rows for victim_game are gone, ZERO ghost rows were inserted, and all 254 other_game summaries remain.
    {
        let db = migrated.db();
        let victim_expired: i64 = db
            .query_row(
                "SELECT count(*) FROM generation_expired_history WHERE owner = ?1 AND (game_id = ?2 OR id IN (?3, ?4, ?5, ?6, ?7, ?8))",
                rusqlite::params![owner, victim_game, id(1), id(2), id(3), id(4), id(2001), id(2002)],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(victim_expired, 0);
        let other_expired: i64 = db
            .query_row(
                "SELECT count(*) FROM generation_expired_history WHERE owner = ?1 AND game_id = ?2",
                (owner, other_game),
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(other_expired, 254);

        // Top up other_game to exactly 256 expired summaries before releasing deferred leases.
        for idx in 255..=256i64 {
            db.execute(
                "INSERT INTO generation_expired_history
                 (owner, id, created_at, expires_at, state, snapshot_hash, seed_count, cursor, failure, provenance, game_id)
                 VALUES (?1, ?2, ?3, ?4, 'succeeded', 'snap', 64, 64, NULL, '{}', ?5)",
                (owner, id(1000 + idx as usize), START + idx, START + idx + 100, other_game),
            )
            .unwrap();
        }
        // Deferred export is already revoked with bytes cleared.
        let (exp_state, exp_bytes): (String, Option<Vec<u8>>) = db
            .query_row(
                "SELECT state, bytes FROM export_packages WHERE owner = ?1 AND reservation_key = 'exp-leased'",
                [owner],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(exp_state, "revoked");
        assert!(exp_bytes.is_none());
        // Other game's job 5 is completely intact.
        let job5_exists: bool = db
            .query_row(
                "SELECT EXISTS (SELECT 1 FROM generation_jobs WHERE owner = ?1 AND id = ?2)",
                (owner, id(5)),
                |row| row.get(0),
            )
            .unwrap();
        assert!(job5_exists);
    }

    // Release deferred leases and run expire: deferred job & export are now physically removed,
    // and NONE of the 256 other_game expired summaries are evicted (purged = 1 prevented archiving).
    write(&migrated, |tx, now| {
        super::retention::release_run_lease(tx, owner, &id(2), "read-lease-1")?;
        super::retention::release_reservation_lease(tx, owner, "exp-leased", "dl-lease-1")?;
        super::retention::expire(tx, now)?;
        Ok(())
    })
    .unwrap();
    {
        let db = migrated.db();
        let remaining_victim: i64 = db
            .query_row(
                "SELECT count(*) FROM generation_jobs WHERE owner = ?1 AND id = ?2",
                (owner, id(2)),
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(remaining_victim, 0);
        let remaining_export: i64 = db
            .query_row(
                "SELECT count(*) FROM artifact_reservations WHERE owner = ?1 AND key = 'exp-leased'",
                [owner],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(remaining_export, 0);
        let other_expired: i64 = db
            .query_row(
                "SELECT count(*) FROM generation_expired_history WHERE owner = ?1 AND game_id = ?2",
                (owner, other_game),
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            other_expired, 256,
            "purged deferred job must not evict other game's 256 summaries"
        );
    }
}

#[tokio::test]
async fn job_submissions_and_followups_enforce_game_id_ownership_and_archived_guard() {
    let store = Store::new();
    let auth = &store.auth;
    auth.create_member("other", "test").unwrap();
    let owner_id = store.owner("a");
    let other_id = store.owner("other");
    let session = auth.sign_in("a", "test", "127.0.0.1").unwrap();
    let cookie = format!("__Host-emotiona_session={}", session.token);
    let checkpoints = std::sync::Arc::new(super::Checkpoints::default());
    let router =
        crate::app_with_checkpoints(crate::Config::new(auth.clone()), checkpoints.clone()).unwrap();

    // Create owned game + another member's game + named revision on owned game.
    let owned_game = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    let foreign_game = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    let unknown_game = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    let revision_id = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    let draft_json = input(1, "A", 1)["draft"].clone();
    let resolved = emotiona_contract::resolution::resolve_lines(&draft_json.to_string()).unwrap();
    let canonical = std::str::from_utf8(resolved.canonical_math())
        .unwrap()
        .to_owned();
    let math_hash = resolved.math_hash().to_owned();
    {
        let db = auth.db();
        for (gid, uid, title) in [
            (owned_game, owner_id, "Owned"),
            (foreign_game, other_id, "Foreign"),
        ] {
            db.execute(
                "INSERT INTO workspace_games (id, owner_id, title, visibility, created_at, saved_at)
                 VALUES (?1, ?2, ?3, 'private', ?4, ?4)",
                (gid, uid, title, START),
            )
            .unwrap();
            db.execute(
                "INSERT INTO workspace_working (game_id, active_model, view) VALUES (?1, 'solar-ridge', 'targets')",
                [gid],
            )
            .unwrap();
        }
        db.execute(
            "INSERT INTO workspace_revision_math (game_id, hash, canonical) VALUES (?1, ?2, ?3)",
            (owned_game, &math_hash, &canonical),
        )
        .unwrap();
        db.execute(
            "INSERT INTO workspace_revision_definitions (game_id, hash, definition) VALUES (?1, 'def', ?2)",
            (owned_game, draft_json.to_string()),
        )
        .unwrap();
        db.execute(
            "INSERT INTO workspace_named_revisions
             (game_id, id, ordinal, parent_id, name, draft_version, created_at, definition_hash, math_hash, dependencies)
             VALUES (?1, ?2, 1, NULL, 'Rev 1', 1, ?3, 'def', ?4, '{}')",
            (owned_game, revision_id, START, &math_hash),
        )
        .unwrap();
    }

    let plan = json!({
        "cap": "5000000",
        "exacts": [{"payout": "2000000", "probability": {"numerator": "1", "denominator": "1"}}],
        "ranges": []
    });
    let gen_settings = json!({
        "seedPrefix": vec![0u8; 24],
        "seedBudget": 64,
        "evidenceSeeds": 0,
        "enumerationLimit": 1,
        "maxRetained": 64
    });

    // Missing or foreign gameId returns 404.
    for bad_game in [unknown_game, foreign_game] {
        let (status, _) = api_call(
            &router,
            &cookie,
            "POST",
            "/api/generation/jobs",
            Some(json!({
                "version": 1,
                "driver": "lines-generation-v1",
                "id": id(701),
                "owner": "a",
                "gameId": bad_game,
                "draft": draft_json,
                "plan": plan,
                "settings": gen_settings
            })),
        )
        .await;
        assert_eq!(status, 404, "bad gameId {bad_game} must return 404");
    }

    // Active owned game accepts draft generation job, records game_id, and completes.
    let draft_job = id(702);
    let (status, _) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(json!({
            "version": 1,
            "driver": "lines-generation-v1",
            "id": draft_job,
            "owner": "a",
            "gameId": owned_game,
            "draft": draft_json,
            "plan": plan,
            "settings": gen_settings
        })),
    )
    .await;
    assert_eq!(status, 202);
    worker::tick_with_cache(auth, false, &checkpoints, || true).unwrap();

    // Active owned game accepts an in-flight job (leave it queued until after archiving).
    let inflight_job = id(703);
    let (status, _) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(json!({
            "version": 1,
            "driver": "lines-generation-v1",
            "id": inflight_job,
            "owner": "a",
            "gameId": owned_game,
            "draft": draft_json,
            "plan": plan,
            "settings": gen_settings
        })),
    )
    .await;
    assert_eq!(status, 202);

    // Follow-up extend on active owned game inherits game_id.
    let followup_active = id(704);
    let (status, _) = api_call(
        &router,
        &cookie,
        "POST",
        &format!("/api/generation/jobs/{draft_job}/extend"),
        Some(json!({
            "owner": "a",
            "id": followup_active,
            "seedBudget": 128
        })),
    )
    .await;
    assert_eq!(status, 202);
    {
        let db = auth.db();
        let inherited: Option<String> = db
            .query_row(
                "SELECT game_id FROM generation_jobs WHERE owner = ?1 AND id = ?2",
                (owner_id, &followup_active),
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(inherited.as_deref(), Some(owned_game));
    }

    // Named-revision job populates game_id from revision.game_id.
    let rev_job = id(705);
    let (status, _) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(json!({
            "version": 1,
            "driver": "lines-generation-v1",
            "id": rev_job,
            "owner": "a",
            "revision": {
                "gameId": owned_game,
                "revisionId": revision_id,
                "mathHash": math_hash
            },
            "plan": plan,
            "settings": gen_settings
        })),
    )
    .await;
    assert_eq!(status, 202);
    {
        let db = auth.db();
        let stored_gid: Option<String> = db
            .query_row(
                "SELECT game_id FROM generation_jobs WHERE owner = ?1 AND id = ?2",
                (owner_id, &rev_job),
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stored_gid.as_deref(), Some(owned_game));
    }
    // Identical math under another owner's game ID and the very same run ID.
    let other_session = auth.sign_in("other", "test", "127.0.0.1").unwrap();
    let other_cookie = format!("__Host-emotiona_session={}", other_session.token);
    let (status, _) = api_call(
        &router,
        &other_cookie,
        "POST",
        "/api/generation/jobs",
        Some(json!({
            "version": 1,
            "driver": "lines-generation-v1",
            "id": draft_job,
            "owner": "other",
            "gameId": foreign_game,
            "draft": draft_json,
            "plan": plan,
            "settings": gen_settings
        })),
    )
    .await;
    assert_eq!(status, 202);

    // Conflicting creation evidence still fails before enqueue.
    let (status, _) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(json!({
            "version": 1,
            "driver": "lines-generation-v1",
            "id": id(711),
            "owner": "a",
            "gameId": foreign_game,
            "revision": {
                "gameId": owned_game,
                "revisionId": revision_id,
                "mathHash": math_hash
            },
            "plan": plan,
            "settings": gen_settings
        })),
    )
    .await;
    assert_eq!(status, 400);

    let history_path = "/api/generation/history";
    let (status, _) = api_call(&router, "", "GET", history_path, None).await;
    assert_eq!(status, 401);
    let (status, other_history) = api_call(&router, &other_cookie, "GET", history_path, None).await;
    assert_eq!(status, 200);
    let other_rows = other_history["runs"].as_array().unwrap();
    assert_eq!(other_rows.len(), 1);
    assert_eq!(other_rows[0]["id"], draft_job);
    assert_eq!(other_rows[0]["gameId"], foreign_game);
    assert_eq!(other_rows[0]["resultDigest"], Value::Null);

    let (status, owner_history) = api_call(&router, &cookie, "GET", history_path, None).await;
    assert_eq!(status, 200);
    let owner_rows = owner_history["runs"].as_array().unwrap();
    assert_eq!(owner_rows.len(), 4);
    assert!(owner_rows.iter().all(|row| row["gameId"] == owned_game));
    let named = owner_rows.iter().find(|row| row["id"] == rev_job).unwrap();
    assert_eq!(named["provenance"]["revision"]["revisionId"], revision_id);
    let source_derived = owner_rows
        .iter()
        .find(|row| row["id"] == followup_active)
        .unwrap();
    assert_eq!(source_derived["provenance"]["sourceJob"], draft_job);

    {
        let db = auth.db();
        db.execute(
            "UPDATE workspace_games SET archived_at = ?2 WHERE id = ?1",
            (owned_game, START + 10),
        )
        .unwrap();
    }

    // 1. New draft generation targeting archived gameId -> 409 game_archived.
    let (status, body) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(json!({
            "version": 1,
            "driver": "lines-generation-v1",
            "id": id(706),
            "owner": "a",
            "gameId": owned_game,
            "draft": draft_json,
            "plan": plan,
            "settings": gen_settings
        })),
    )
    .await;
    assert_eq!(status, 409, "{body}");
    assert_eq!(body["error"]["code"], "game_archived");

    // 2. New optimizer job targeting archived gameId -> 409 game_archived.
    let opt_draft: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../../libs/emotiona/contract/tests/fixtures/orchard-free-spins.json"
    ))
    .unwrap();
    let (status, body) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(json!({
            "version": 1,
            "driver": "lines-optimizer-v2",
            "id": id(707),
            "owner": "a",
            "gameId": owned_game,
            "draft": opt_draft,
            "settings": {
                "config": {
                    "preset": "custom",
                    "generations": 2,
                    "populationSize": 4,
                    "trainingRounds": 32,
                    "holdoutRounds": 256,
                    "holdoutTopK": 2
                },
                "sampleSeed": vec![5u8; 32],
                "cap": "10000000",
                "targetRtp": "960000",
                "awards": [
                    { "symbolId": "cherry", "count": 3, "min": "500000", "max": "1500000", "increment": "500000" }
                ]
            }
        })),
    )
    .await;
    assert_eq!(status, 409, "{body}");
    assert_eq!(body["error"]["code"], "game_archived");

    // 3. New named-revision job targeting archived game -> 409 game_archived.
    let (status, body) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(json!({
            "version": 1,
            "driver": "lines-generation-v1",
            "id": id(708),
            "owner": "a",
            "revision": {
                "gameId": owned_game,
                "revisionId": revision_id,
                "mathHash": math_hash
            },
            "plan": plan,
            "settings": gen_settings
        })),
    )
    .await;
    assert_eq!(status, 409, "{body}");
    assert_eq!(body["error"]["code"], "game_archived");

    // 4. Follow-up extend targeting a completed source job belonging to archived game -> 409 game_archived.
    let (status, body) = api_call(
        &router,
        &cookie,
        "POST",
        &format!("/api/generation/jobs/{draft_job}/extend"),
        Some(json!({
            "owner": "a",
            "id": id(709),
            "seedBudget": 128
        })),
    )
    .await;
    assert_eq!(status, 409, "{body}");
    assert_eq!(body["error"]["code"], "game_archived");

    // 5. In-flight jobs submitted before archiving continue undisturbed and complete!
    for _ in 0..8 {
        worker::tick_with_cache(auth, false, &checkpoints, || true).unwrap();
    }
    let (status, done) = api_call(
        &router,
        &cookie,
        "GET",
        &format!("/api/generation/jobs/{inflight_job}"),
        None,
    )
    .await;
    assert_eq!(status, 200, "{done}");
    assert_eq!(done["state"], "succeeded");

    // 6. Legacy fallback: if rev_job had game_id = NULL, follow-up still resolves $.revision.gameId and blocks with 409 game_archived.
    {
        let db = auth.db();
        db.execute(
            "UPDATE generation_jobs SET game_id = NULL WHERE owner = ?1 AND id = ?2",
            (owner_id, &rev_job),
        )
        .unwrap();
    }
    let (status, body) = api_call(
        &router,
        &cookie,
        "POST",
        &format!("/api/generation/jobs/{rev_job}/extend"),
        Some(json!({
            "owner": "a",
            "id": id(710),
            "seedBudget": 128
        })),
    )
    .await;
    assert_eq!(status, 409, "{body}");
    assert_eq!(body["error"]["code"], "game_archived");

    // 7. Idempotent retries after archiving: re-POSTing jobs accepted before archiving returns 202.
    let (status, retried_draft) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(json!({
            "version": 1,
            "driver": "lines-generation-v1",
            "id": draft_job,
            "owner": "a",
            "gameId": owned_game,
            "draft": draft_json,
            "plan": plan,
            "settings": gen_settings
        })),
    )
    .await;
    assert_eq!(status, 202, "{retried_draft}");
    assert_eq!(retried_draft["id"], draft_job);

    let (status, retried_followup) = api_call(
        &router,
        &cookie,
        "POST",
        &format!("/api/generation/jobs/{draft_job}/extend"),
        Some(json!({
            "owner": "a",
            "id": followup_active,
            "seedBudget": 128
        })),
    )
    .await;
    assert_eq!(status, 202, "{retried_followup}");
    assert_eq!(retried_followup["id"], followup_active);

    // Pre-migration follow-up and revision rows (game_id = NULL) also match idempotently on retry.
    {
        let db = auth.db();
        db.execute(
            "UPDATE generation_jobs SET game_id = NULL WHERE owner = ?1 AND id = ?2",
            (owner_id, &followup_active),
        )
        .unwrap();
    }
    let (status, pre_mig_followup) = api_call(
        &router,
        &cookie,
        "POST",
        &format!("/api/generation/jobs/{draft_job}/extend"),
        Some(json!({
            "owner": "a",
            "id": followup_active,
            "seedBudget": 128
        })),
    )
    .await;
    assert_eq!(status, 202, "{pre_mig_followup}");
    assert_eq!(pre_mig_followup["id"], followup_active);

    let (status, pre_mig_rev) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(json!({
            "version": 1,
            "driver": "lines-generation-v1",
            "id": rev_job,
            "owner": "a",
            "revision": {
                "gameId": owned_game,
                "revisionId": revision_id,
                "mathHash": math_hash
            },
            "plan": plan,
            "settings": gen_settings
        })),
    )
    .await;
    assert_eq!(status, 202, "{pre_mig_rev}");
    assert_eq!(pre_mig_rev["id"], rev_job);

    // A resent request that names no game returns its job, which a first save can have linked
    // since. Naming a different game is still a conflict.
    let mut resent = json!({
        "version": 1,
        "driver": "lines-generation-v1",
        "id": draft_job,
        "owner": "a",
        "draft": draft_json,
        "plan": plan,
        "settings": gen_settings
    });
    let (status, unnamed) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(resent.clone()),
    )
    .await;
    assert_eq!(status, 202, "{unnamed}");
    assert_eq!(unnamed["id"], draft_job);
    resent["gameId"] = json!(unknown_game);
    let (status, mismatch_body) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(resent),
    )
    .await;
    assert_eq!(status, 409, "{mismatch_body}");
    assert_eq!(mismatch_body["error"]["code"], "job_conflict");

    // Optimizer job accepted before archiving also returns 202 on idempotent retry after archiving.
    {
        let db = auth.db();
        db.execute(
            "UPDATE workspace_games SET archived_at = NULL WHERE id = ?1",
            [owned_game],
        )
        .unwrap();
    }
    // The archived-game check above left the old revision-only row in place.
    // After restoring its game, a continuation inherits the server-side fallback.
    let legacy_followup = id(712);
    let (status, result) = api_call(
        &router,
        &cookie,
        "POST",
        &format!("/api/generation/jobs/{rev_job}/extend"),
        Some(json!({"owner": "a", "id": legacy_followup, "seedBudget": 128})),
    )
    .await;
    assert_eq!(status, 202, "{result}");
    let (status, owner_history) = api_call(&router, &cookie, "GET", history_path, None).await;
    assert_eq!(status, 200);
    let owner_rows = owner_history["runs"].as_array().unwrap();
    let legacy = owner_rows.iter().find(|row| row["id"] == rev_job).unwrap();
    assert_eq!(legacy.get("gameId"), Some(&Value::Null));
    assert_eq!(legacy["provenance"]["revision"]["gameId"], owned_game);
    let inherited = owner_rows
        .iter()
        .find(|row| row["id"] == legacy_followup)
        .unwrap();
    assert_eq!(inherited["gameId"], owned_game);
    assert_eq!(inherited["provenance"]["sourceJob"], rev_job);

    let opt_job = id(711);
    let opt_req = json!({
        "version": 1,
        "driver": "lines-optimizer-v2",
        "id": opt_job,
        "owner": "a",
        "gameId": owned_game,
        "draft": opt_draft,
        "settings": {
            "config": {
                "preset": "custom",
                "generations": 2,
                "populationSize": 4,
                "trainingRounds": 32,
                "holdoutRounds": 256,
                "holdoutTopK": 2
            },
            "sampleSeed": vec![5u8; 32],
            "cap": "10000000",
            "targetRtp": "960000",
            "awards": [
                { "symbolId": "cherry", "count": 3, "min": "500000", "max": "1500000", "increment": "500000" }
            ]
        }
    });
    let (status, _) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(opt_req.clone()),
    )
    .await;
    assert_eq!(status, 202);
    {
        let db = auth.db();
        db.execute(
            "UPDATE workspace_games SET archived_at = ?2 WHERE id = ?1",
            (owned_game, START + 20),
        )
        .unwrap();
    }
    let (status, retried_opt) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(opt_req),
    )
    .await;
    assert_eq!(status, 202, "{retried_opt}");
    assert_eq!(retried_opt["id"], opt_job);
}

#[tokio::test]
async fn lines_optimizer_v2_runs_v8_composed_job_and_rejects_stale_v1_checkpoint() {
    let store = Store::new();
    let auth = &store.auth;
    let session = auth.sign_in("a", "test", "127.0.0.1").unwrap();
    let cookie = format!("__Host-emotiona_session={}", session.token);

    let checkpoints = std::sync::Arc::new(super::Checkpoints::default());
    let router =
        crate::app_with_checkpoints(crate::Config::new(auth.clone()), checkpoints.clone()).unwrap();

    let v8_draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "api-v8-pocket-fs",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "winRules": {
            "between": "sum",
            "stack": "highest",
            "rules": [{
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
            }],
            "wilds": [],
            "multipliers": []
        },
        "modes": [
            {
                "id": "base",
                "symbols": ["A", "B", "S"],
                "independentWeights": [["A", 2], ["B", 4], ["S", 2]],
                "lines": [{ "id": "middle", "rows": [1, 1, 1, 1, 1] }],
                "awards": [
                    { "symbolId": "A", "count": 3, "amount": ["2"], "quantize": "exact" },
                    { "symbolId": "A", "count": 5, "amount": ["8"], "quantize": "exact" },
                    { "symbolId": "B", "count": 3, "amount": ["1"], "quantize": "exact" }
                ]
            },
            {
                "id": "free-spins",
                "parent": "base",
                "independentWeights": [["A", 4], ["B", 2], ["S", 2]]
            }
        ],
        "features": [{
            "modeId": "free-spins",
            "priority": 10,
            "trigger": {
                "symbolId": "S",
                "from": ["base"],
                "entryThreshold": 4,
                "timing": "initial"
            },
            "behavior": {
                "kind": "additive",
                "initialSpins": 5,
                "retriggerThreshold": 5,
                "retriggerSpins": 3,
                "multiplier": {
                    "initial": 2,
                    "increment": 1,
                    "stepOn": "spin",
                    "resetPerSpin": false,
                    "multiplyCoins": false
                }
            }
        }]
    });

    let job_id = id(988);
    let submission = json!({
        "version": 1,
        "driver": "lines-optimizer-v2",
        "id": job_id,
        "owner": "a",
        "ephemeral": true,
        "draft": v8_draft,
        "settings": {
            "config": {
                "preset": "custom",
                "generations": 2,
                "populationSize": 4,
                "trainingRounds": 32,
                "holdoutRounds": 256,
                "holdoutTopK": 2
            },
            "maxSeconds": 60,
            "sampleSeed": vec![9u8; 32],
            "cap": "20000000",
            "targetRtp": "960000",
            "targetHitPpm": 300000,
            "priority": { "rtp": 85, "hit": 25, "edits": 10, "diversity": 10 },
            "awards": [
                { "symbolId": "A", "count": 3, "min": "1000000", "max": "4000000", "increment": "500000" }
            ],
            "featureWeights": {
                "baseline": [["A", 4], ["B", 2], ["S", 2]],
                "bounds": [{ "symbolId": "A", "min": 1, "max": 8 }]
            },
            "freeSpinsRules": {
                "initialSpins": { "min": 3, "max": 8 }
            },
            "inheritedFromBase": {
                "free-spins": {
                    "source": false,
                    "awards": true,
                    "lines": true,
                    "winRules": true,
                    "gridEffects": true
                }
            }
        }
    });

    let (status, created) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(submission),
    )
    .await;
    assert_eq!(status, 202, "{created}");
    assert_eq!(created["seedCount"], 4);

    // Tick 1: advances Gen 0 + Gen 1 (writes CHECKPOINT_VERSION = 2).
    worker::tick_with_cache(auth, false, &checkpoints, || true).unwrap();
    let (status, prog) = api_call(
        &router,
        &cookie,
        "GET",
        &format!("/api/generation/jobs/{job_id}/progress?since=0"),
        None,
    )
    .await;
    assert_eq!(status, 200, "{prog}");
    assert_eq!(prog["cursor"], 2);
    assert_eq!(prog["phase"], "evolving");

    // Tick 2: completes Gen 2 + holdout verification.
    worker::tick_with_cache(auth, false, &checkpoints, || true).unwrap();
    let (status, result) = api_call(
        &router,
        &cookie,
        "GET",
        &format!("/api/generation/jobs/{job_id}/result"),
        None,
    )
    .await;
    assert_eq!(status, 200, "{result}");
    assert_eq!(result["driver"], "lines-optimizer-v2");
    assert_eq!(result["holdoutVerified"], true);
    assert_eq!(result["support"]["baseWeights"], true);
    assert_eq!(result["support"]["featureWeights"], true);
    assert_eq!(result["support"]["freeSpinsRules"], true);
    assert!(!result["ranked"].as_array().unwrap().is_empty());

    // Downgrading the persisted checkpoint version to stale v1 or v2 must fail cleanly with
    // HTTP 409 (`incompatible_checkpoint`) rather than HTTP 500.
    let (input_digest, cursor, raw_checkpoint): (String, u32, Vec<u8>) = auth
        .db()
        .query_row(
            "SELECT input_digest, cursor, retained FROM generation_jobs WHERE id = ?1",
            [&job_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    let mut stale: serde_json::Value = serde_json::from_slice(&raw_checkpoint).unwrap();
    assert_eq!(
        stale["version"],
        json!(emotiona_contract::optimization::CHECKPOINT_VERSION)
    );
    for legacy_version in [1u8, 2u8, 3u8] {
        stale["version"] = json!(legacy_version);
        let stale_bytes = serde_json::to_vec(&stale).unwrap();
        let stale_digest = super::input::checkpoint_digest(&input_digest, cursor, &stale_bytes);
        auth.db()
            .execute(
                "UPDATE generation_jobs SET retained = ?2, checkpoint_digest = ?3 WHERE id = ?1",
                (&job_id, &stale_bytes, &stale_digest),
            )
            .unwrap();
        let (stale_status, stale_body) = api_call(
            &router,
            &cookie,
            "GET",
            &format!("/api/generation/jobs/{job_id}/progress?since=0"),
            None,
        )
        .await;
        assert_eq!(stale_status, 409, "v{legacy_version}: {stale_body}");
        assert_eq!(
            stale_body["error"]["code"], "incompatible_checkpoint",
            "v{legacy_version}: {stale_body}"
        );
    }
}

#[tokio::test]
async fn lines_optimizer_v2_evolves_v8_per_mode_hold_spin_and_overridden_free_spins() {
    let store = Store::new();
    let auth = &store.auth;
    let session = auth.sign_in("a", "test", "127.0.0.1").unwrap();
    let cookie = format!("__Host-emotiona_session={}", session.token);

    let checkpoints = std::sync::Arc::new(super::Checkpoints::default());
    let router =
        crate::app_with_checkpoints(crate::Config::new(auth.clone()), checkpoints.clone()).unwrap();

    let v8_draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "api-v8-per-mode-hs-fs",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "winRules": {
            "between": "sum",
            "stack": "highest",
            "rules": [{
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
            }],
            "wilds": [],
            "multipliers": []
        },
        "modes": [
            {
                "id": "base",
                "symbols": ["A", "B", "S", "C"],
                "independentWeights": [["A", 2], ["B", 4], ["S", 2], ["C", 2]],
                "lines": [{ "id": "middle", "rows": [1, 1, 1, 1, 1] }],
                "awards": [
                    { "symbolId": "A", "count": 3, "amount": ["2"], "quantize": "exact" },
                    { "symbolId": "B", "count": 3, "amount": ["1"], "quantize": "exact" }
                ]
            },
            {
                "id": "free-spins",
                "parent": "base",
                "awards": [
                    { "symbolId": "A", "count": 3, "amount": ["4"], "quantize": "exact" },
                    { "symbolId": "B", "count": 3, "amount": ["2"], "quantize": "exact" }
                ]
            },
            {
                "id": "hold-spin",
                "parent": "base",
                "independentWeights": [["A", 2], ["B", 6], ["S", 1], ["C", 2]],
                "awards": [],
                "gridEffects": {
                    "repeat": "none",
                    "limit": 0,
                    "actions": [{
                        "id": "lock-coins",
                        "kind": "lock",
                        "select": { "kind": "symbol", "id": "C" },
                        "values": [["1000000", 6], ["3000000", 3], ["8000000", 1]],
                        "scope": "feature"
                    }]
                }
            }
        ],
        "features": [
            {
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
                    "initialSpins": 5,
                    "retriggerThreshold": 4,
                    "retriggerSpins": 3,
                    "multiplier": {
                        "initial": 1,
                        "increment": 0,
                        "stepOn": "spin",
                        "resetPerSpin": false,
                        "multiplyCoins": false
                    }
                }
            },
            {
                "modeId": "hold-spin",
                "priority": 20,
                "trigger": {
                    "symbolId": "C",
                    "from": ["base"],
                    "entryThreshold": 3,
                    "timing": "initial"
                },
                "behavior": {
                    "kind": "reset",
                    "initialSpins": 3,
                    "fullGridBonus": "10000000",
                    "carryTriggerHolds": true,
                    "multiplier": {
                        "initial": 1,
                        "increment": 0,
                        "stepOn": "spin",
                        "resetPerSpin": false,
                        "multiplyCoins": false
                    }
                }
            }
        ]
    });

    let job_id = id(989);
    let submission = json!({
        "version": 1,
        "driver": "lines-optimizer-v2",
        "id": job_id,
        "owner": "a",
        "ephemeral": true,
        "draft": v8_draft,
        "settings": {
            "config": {
                "preset": "custom",
                "generations": 2,
                "populationSize": 4,
                "trainingRounds": 32,
                "holdoutRounds": 256,
                "holdoutTopK": 2
            },
            "maxSeconds": 60,
            "sampleSeed": vec![11u8; 32],
            "cap": "50000000",
            "targetRtp": "960000",
            "targetHitPpm": 300000,
            "priority": { "rtp": 85, "hit": 25, "edits": 10, "diversity": 10 },
            "modeGenes": {
                "free-spins": {
                    "awards": [
                        { "symbolId": "A", "count": 3, "min": "2000000", "max": "8000000", "increment": "500000" }
                    ],
                    "freeSpinsRules": {
                        "initialSpins": { "min": 3, "max": 8 }
                    }
                },
                "hold-spin": {
                    "gridCoinWeights": [{
                        "actionId": "lock-coins",
                        "baseline": [["1000000", 6], ["3000000", 3], ["8000000", 1]],
                        "bounds": [
                            { "amount": "1000000", "min": 2, "max": 10 },
                            { "amount": "3000000", "min": 1, "max": 6 },
                            { "amount": "8000000", "min": 1, "max": 4 }
                        ]
                    }],
                    "holdSpinRules": {
                        "initialSpins": { "min": 2, "max": 5 },
                        "fullGridBonus": { "min": "5000000", "max": "25000000", "increment": "5000000" }
                    }
                }
            },
            "inheritedFromBase": {
                "free-spins": {
                    "source": true,
                    "awards": false,
                    "lines": true,
                    "winRules": true,
                    "gridEffects": true
                },
                "hold-spin": {
                    "source": false,
                    "awards": false,
                    "lines": true,
                    "winRules": true,
                    "gridEffects": false
                }
            }
        }
    });

    let (status, created) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(submission),
    )
    .await;
    assert_eq!(status, 202, "{created}");

    worker::tick_with_cache(auth, false, &checkpoints, || true).unwrap();
    worker::tick_with_cache(auth, false, &checkpoints, || true).unwrap();

    let (status, result) = api_call(
        &router,
        &cookie,
        "GET",
        &format!("/api/generation/jobs/{job_id}/result"),
        None,
    )
    .await;
    assert_eq!(status, 200, "{result}");
    assert_eq!(result["holdoutVerified"], true);
    assert_eq!(result["support"]["modes"]["free-spins"]["awards"], true);
    assert_eq!(
        result["support"]["modes"]["free-spins"]["freeSpinsRules"],
        true
    );
    assert_eq!(
        result["support"]["modes"]["hold-spin"]["gridCoinWeights"],
        true
    );
    assert_eq!(
        result["support"]["modes"]["hold-spin"]["holdSpinRules"],
        true
    );
    let ranked = result["ranked"].as_array().unwrap();
    assert!(!ranked.is_empty());
    assert!(
        ranked[0]["snapshotHash"]
            .as_str()
            .is_some_and(|h| !h.is_empty())
    );
}

#[tokio::test]
async fn lines_generation_serves_warm_progress_without_worker_slot_and_gates_cold_misses() {
    let store = Store::new();
    let auth = &store.auth;
    auth.create_member("b", "test").unwrap();
    let session_a = auth.sign_in("a", "test", "127.0.0.1").unwrap();
    let cookie_a = format!("__Host-emotiona_session={}", session_a.token);
    let session_b = auth.sign_in("b", "test", "127.0.0.1").unwrap();
    let cookie_b = format!("__Host-emotiona_session={}", session_b.token);

    let checkpoints = std::sync::Arc::new(super::Checkpoints::default());
    let run_limit = std::sync::Arc::new(tokio::sync::Semaphore::new(1));
    let mut config = crate::Config::new(auth.clone());
    config.run_limit = run_limit.clone();
    let router = crate::app_with_checkpoints(config, checkpoints.clone()).unwrap();

    let job_id = id(951);
    let submission = json!({
        "version": 1,
        "driver": "lines-generation-v1",
        "id": job_id,
        "owner": "a",
        "draft": input(1, "A", 1)["draft"],
        "plan": {
            "cap": "5000000",
            "exacts": [{"payout": "2000000", "probability": {"numerator": "1", "denominator": "1"}}],
            "ranges": []
        },
        "settings": {
            "seedPrefix": vec![0u8; 24],
            "seedBudget": 10_000,
            "evidenceSeeds": 0,
            "enumerationLimit": 1,
            "maxRetained": 5_000,
            "retentionPolicy": "per-bucket"
        }
    });

    let (status, created) = api_call(
        &router,
        &cookie_a,
        "POST",
        "/api/generation/jobs",
        Some(submission),
    )
    .await;
    assert_eq!(status, 202, "{created}");
    assert_eq!(created["cursor"], 0);

    // Exhaust the sole `run_limit` permit to simulate a busy 1-slot worker.
    let held_permit = run_limit.clone().acquire_owned().await.unwrap();

    // Queued cursor=0 `/progress` is seeded at enqueue and serves permit-free.
    let (status, p0) = api_call(
        &router,
        &cookie_a,
        "GET",
        &format!("/api/generation/jobs/{job_id}/progress"),
        None,
    )
    .await;
    assert_eq!(status, 200, "queued warm progress failed: {p0}");
    assert_eq!(p0["pool"]["searched"], 0);
    assert_eq!(p0["pool"]["buckets"][0]["diversity"]["distinctSeeds"], 0);

    // Owner isolation still holds on the permit-free warm path.
    let (status, _) = api_call(
        &router,
        &cookie_b,
        "GET",
        &format!("/api/generation/jobs/{job_id}/progress"),
        None,
    )
    .await;
    assert_eq!(status, 404);

    // Batch 1 advances cursor 0 -> 4096 and publishes warm progress bytes.
    worker::tick_with_cache(auth, false, &checkpoints, || true).unwrap();
    let (status, p1) = api_call(
        &router,
        &cookie_a,
        "GET",
        &format!("/api/generation/jobs/{job_id}/progress"),
        None,
    )
    .await;
    assert_eq!(status, 200, "mid-run warm progress failed: {p1}");
    assert_eq!(p1["pool"]["searched"], 4096);
    assert_eq!(p1["pool"]["buckets"][0]["diversity"]["distinctSeeds"], 4096);
    assert_eq!(p1["pool"]["recentSeeds"].as_array().unwrap().len(), 48);

    // Batch 2 saturates early at 5000 and stays warm for permit-free `/progress`.
    worker::tick_with_cache(auth, false, &checkpoints, || true).unwrap();
    let (status, p2) = api_call(
        &router,
        &cookie_a,
        "GET",
        &format!("/api/generation/jobs/{job_id}/progress"),
        None,
    )
    .await;
    assert_eq!(status, 200, "terminal warm progress failed: {p2}");
    assert_eq!(p2["pool"]["searched"], 5_000);
    assert_eq!(p2["pool"]["saturated"], true);

    // A cold cache (e.g., after restart) still gates `0..cursor` replay behind `run_limit`.
    let cold_checkpoints = std::sync::Arc::new(super::Checkpoints::default());
    let mut cold_config = crate::Config::new(auth.clone());
    cold_config.run_limit = run_limit.clone();
    let cold_router = crate::app_with_checkpoints(cold_config, cold_checkpoints).unwrap();
    let (status, cold_busy) = api_call(
        &cold_router,
        &cookie_a,
        "GET",
        &format!("/api/generation/jobs/{job_id}/progress"),
        None,
    )
    .await;
    assert_eq!(status, 429, "cold miss should require a slot: {cold_busy}");
    assert_eq!(cold_busy["error"]["path"], "worker_slots");

    // Releasing the slot lets the cold miss restore and warm the progress cache.
    drop(held_permit);
    let (status, warmed) = api_call(
        &cold_router,
        &cookie_a,
        "GET",
        &format!("/api/generation/jobs/{job_id}/progress"),
        None,
    )
    .await;
    assert_eq!(status, 200, "cold restore failed: {warmed}");
    assert_eq!(warmed["pool"]["searched"], 5_000);

    // Subsequent reads on the now-warm checkpoint succeed permit-free again.
    let _held_again = run_limit.clone().acquire_owned().await.unwrap();
    let (status, cached_again) = api_call(
        &cold_router,
        &cookie_a,
        "GET",
        &format!("/api/generation/jobs/{job_id}/progress"),
        None,
    )
    .await;
    assert_eq!(
        status, 200,
        "re-warmed progress should be permit-free: {cached_again}"
    );
    assert_eq!(cached_again["pool"]["searched"], 5_000);
}

#[tokio::test]
async fn lines_optimizer_v2_evolves_v8_buy_bonus_wager_cost_and_checkpoint_v4() {
    let store = Store::new();
    let auth = &store.auth;
    let session = auth.sign_in("a", "test", "127.0.0.1").unwrap();
    let cookie = format!("__Host-emotiona_session={}", session.token);

    let checkpoints = std::sync::Arc::new(super::Checkpoints::default());
    let router =
        crate::app_with_checkpoints(crate::Config::new(auth.clone()), checkpoints.clone()).unwrap();

    let buy_draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "api-v8-buy-bonus-wager-cost",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "wagerMode": {
            "kind": "buy-bonus",
            "id": "buy-free-spins",
            "cost": "100000000",
            "featureModeId": "free-spins"
        },
        "winRules": {
            "between": "sum",
            "stack": "highest",
            "rules": [{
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
            }],
            "wilds": [],
            "multipliers": []
        },
        "modes": [
            {
                "id": "base",
                "symbols": ["A", "B", "S"],
                "independentWeights": [["A", 4], ["B", 4], ["S", 2]],
                "lines": [
                    { "id": "top", "rows": [0, 0, 0, 0, 0] },
                    { "id": "mid", "rows": [1, 1, 1, 1, 1] },
                    { "id": "bot", "rows": [2, 2, 2, 2, 2] }
                ],
                "awards": [
                    { "symbolId": "A", "count": 3, "amount": ["2"], "quantize": "exact" },
                    { "symbolId": "B", "count": 3, "amount": ["1"], "quantize": "exact" }
                ]
            },
            {
                "id": "free-spins",
                "parent": "base",
                "independentWeights": [["A", 6], ["B", 3], ["S", 1]],
                "awards": [
                    { "symbolId": "A", "count": 3, "amount": ["8"], "quantize": "exact" },
                    { "symbolId": "B", "count": 3, "amount": ["3"], "quantize": "exact" }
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
                "initialSpins": 6,
                "retriggerThreshold": 3,
                "retriggerSpins": 2,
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

    let job_id = id(990);
    let submission = json!({
        "version": 1,
        "id": job_id,
        "owner": "a",
        "ephemeral": true,
        "driver": "lines-optimizer-v2",
        "draft": buy_draft,
        "settings": {
            "config": {
                "preset": "custom",
                "generations": 2,
                "populationSize": 6,
                "trainingRounds": 32,
                "holdoutRounds": 256,
                "holdoutTopK": 3
            },
            "maxSeconds": 30,
            "sampleSeed": vec![7u8; 32],
            "cap": "500000000",
            "targetRtp": "960000",
            "priority": { "rtp": 100, "hit": 0, "edits": 0, "diversity": 0 },
            "wagerCost": {
                "min": "20000000",
                "max": "200000000",
                "increment": "5000000"
            }
        }
    });

    let (status, created) = api_call(
        &router,
        &cookie,
        "POST",
        "/api/generation/jobs",
        Some(submission),
    )
    .await;
    assert_eq!(status, 202, "{created}");
    assert_eq!(created["seedCount"], 4);

    worker::tick_with_cache(auth, false, &checkpoints, || true).unwrap();
    let (status, prog) = api_call(
        &router,
        &cookie,
        "GET",
        &format!("/api/generation/jobs/{job_id}/progress?since=0"),
        None,
    )
    .await;
    assert_eq!(status, 200, "{prog}");
    assert_eq!(prog["cursor"], 2);
    assert_eq!(prog["baselineTrainingMetrics"]["wager"], json!("100000000"));

    worker::tick_with_cache(auth, false, &checkpoints, || true).unwrap();
    let (status, result) = api_call(
        &router,
        &cookie,
        "GET",
        &format!("/api/generation/jobs/{job_id}/result"),
        None,
    )
    .await;
    assert_eq!(status, 200, "{result}");
    assert_eq!(result["holdoutVerified"], true);
    assert_eq!(result["support"]["wagerCost"], true);
    assert_eq!(result["support"]["awards"], false);
    assert_eq!(result["support"]["baseWeights"], false);
    let ranked = result["ranked"].as_array().unwrap();
    assert!(!ranked.is_empty());
    assert!(ranked.iter().any(|c| c["edits"].get("wagerCost").is_some()));
    assert!(ranked[0]["holdoutMetrics"]["wager"].is_string());

    // Confirm persisted checkpoint version is CHECKPOINT_VERSION (4).
    let raw_checkpoint: Vec<u8> = auth
        .db()
        .query_row(
            "SELECT retained FROM generation_jobs WHERE id = ?1",
            [job_id],
            |row| row.get(0),
        )
        .unwrap();
    let cp: serde_json::Value = serde_json::from_slice(&raw_checkpoint).unwrap();
    assert_eq!(
        cp["version"],
        json!(emotiona_contract::optimization::CHECKPOINT_VERSION)
    );
}

#[test]
fn job_playtest_overflow_of_successful_spins_is_not_a_ledger_failure() {
    let store = Store::new();
    let auth = &store.auth;
    store.owner("a");
    let account = account(auth);
    let job_id = id(1);
    real(auth, &account, 1, 4).unwrap();
    worker::tick(auth, false, || true).unwrap();
    let digest_of = |kind| {
        store::artifact(auth, &account, &job_id, kind, false)
            .unwrap()
            .0
    };
    let (input_digest, result_digest) = (digest_of("input"), digest_of("result"));
    let state = crate::AppState {
        auth: auth.clone(),
        release: "test".into(),
        run_limit: Arc::new(Semaphore::new(1)),
        run_gate: None,
        generation_stub: false,
        generation_checkpoints: Arc::default(),
        searches: Default::default(),
    };
    for source in ["natural", "final"] {
        let play = |count: u32, budget: usize| {
            let input = serde_json::from_value(json!({
                "owner": "a",
                "inputDigest": input_digest,
                "resultDigest": result_digest,
                "source": source,
                "sessionSeed": vec![7u8; 32],
                "startIndex": 0,
                "count": count
            }))
            .unwrap();
            super::playtest::execute_job_playtest(&state, &account, &job_id, input, budget)
        };
        let one = play(1, 8 << 20).unwrap().len();
        match play(3, one) {
            Err(Error::SampleUnavailable(message)) => {
                assert!(message.contains("batch exceeds"), "{source}: {message}");
            }
            other => panic!("{source}: {:?}", other.map(|bytes| bytes.len())),
        }
        match play(1, 16) {
            Err(Error::RoundFailed { detail, .. }) => {
                assert_eq!(detail.reason, "round_ledger_limit", "{source}");
            }
            other => panic!("{source}: {:?}", other.map(|bytes| bytes.len())),
        }
    }
}
