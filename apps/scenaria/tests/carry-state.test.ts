import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmod, copyFile, cp, link, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { carryState } from '../hosted/carry-state.ts';
import { runTurn } from '../worker/runner.ts';
import { artworkStore, getArtwork } from '../../../libs/scenaria/artwork/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { controlJob, enqueue, getJob, InvalidTransition, reserveNext } from '../../../libs/scenaria/queue/index.ts';
import { history, openRevision } from '../../../libs/scenaria/revisions/index.ts';

const fixtureRoot = resolve('tests/fixtures/old-state');
const fixtureState = join(fixtureRoot, 'state');

interface FixtureManifest {
  projectId: string;
  ownerId: string;
  sceneId: string;
  maskIds: string[];
  historyRevisions: string[];
  walOnlyRevision: string;
  walOnlyJobId: string;
  walOnlyJobRequestId: string;
  jobs: Record<string, { id: string; requestId: string; before: string; after: string }>;
  migrations: number[];
  tables: Record<string, number>;
  artworkDigests: Record<string, string>;
}

async function readManifest(): Promise<FixtureManifest> {
  return JSON.parse(await readFile(join(fixtureRoot, 'manifest.json'), 'utf8')) as FixtureManifest;
}

interface TreeEntry {
  readonly path: string;
  readonly kind: 'dir' | 'file' | 'symlink' | 'other';
  readonly sha256?: string;
  readonly mode: number;
  readonly uid: number;
  readonly gid: number;
}

async function snapshotTree(root: string, base = root): Promise<TreeEntry[]> {
  const out: TreeEntry[] = [];
  const entries = (await readdir(root)).toSorted();
  for (const name of entries) {
    const full = join(root, name);
    const stat = await lstat(full);
    const rel = relative(base, full).replaceAll('\\', '/');
    if (stat.isSymbolicLink()) {
      out.push({ path: rel, kind: 'symlink', mode: stat.mode, uid: stat.uid, gid: stat.gid });
    } else if (stat.isDirectory()) {
      out.push({ path: rel, kind: 'dir', mode: stat.mode, uid: stat.uid, gid: stat.gid });
      out.push(...await snapshotTree(full, base));
    } else if (stat.isFile()) {
      const sha256 = createHash('sha256').update(await readFile(full)).digest('hex');
      out.push({ path: rel, kind: 'file', sha256, mode: stat.mode, uid: stat.uid, gid: stat.gid });
    } else {
      out.push({ path: rel, kind: 'other', mode: stat.mode, uid: stat.uid, gid: stat.gid });
    }
  }
  return out;
}

async function makeTempDir(t: TestContext, prefix = 'scenaria-carry-test-') {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function copyFixtureState(dir: string) {
  const src = join(dir, 'source');
  await cp(fixtureState, src, { recursive: true });
  return src;
}

async function assertNoUsableTarget(target: string) {
  const entries = await readdir(target);
  assert.ok(!entries.includes('scenaria.sqlite'), 'target must not contain scenaria.sqlite');
  assert.ok(!entries.includes('art'), 'target must not contain art/');
  assert.ok(!entries.includes('jobs.disabled'), 'target must not contain jobs.disabled');
}

test('checked-in old-layout fixture keeps WAL-only committed work strictly in scenerra.sqlite-wal', async t => {
  const manifest = await readManifest();
  const work = await makeTempDir(t);
  const solo = join(work, 'scenerra.sqlite');
  await copyFile(join(fixtureState, 'scenerra.sqlite'), solo);
  const db = new DatabaseSync(solo);
  try {
    assert.equal(db.prepare('SELECT 1 FROM scene_revisions WHERE id = ?').get(manifest.walOnlyRevision), undefined);
    assert.equal(db.prepare('SELECT 1 FROM worker_jobs WHERE id = ?').get(manifest.walOnlyJobId), undefined);
  } finally {
    db.close();
  }
});

test('carryState carries old fixture with WAL-only data, artwork, masks, history and all job states', async t => {
  const manifest = await readManifest();
  const work = await makeTempDir(t);
  const source = await copyFixtureState(work);
  const target = join(work, 'target');
  await mkdir(target);

  const beforeSource = await snapshotTree(source);
  const report = await carryState(source, target);

  // Source must remain byte-, mode-, and ownership-identical.
  assert.deepEqual(await snapshotTree(source), beforeSource);

  // Target contains only the published new layout with jobs.disabled and no sidecars.
  const targetEntries = (await readdir(target)).toSorted();
  assert.deepEqual(targetEntries, ['art', 'jobs.disabled', 'scenaria.sqlite']);

  // Pre-job-handling comparison matched the fixture manifest.
  assert.equal(report.database, 'scenaria.sqlite');
  assert.deepEqual(report.migrations, manifest.migrations);
  assert.deepEqual(
    Object.fromEntries(report.tables.map(row => [row.table, row.rows])),
    manifest.tables,
  );
  assert.equal(report.artworkFiles, Object.keys(manifest.artworkDigests).length);
  assert.deepEqual(report.artworkDigests, manifest.artworkDigests);

  // Every changed job is reported; unchanged states are not listed.
  const expectedChanged = Object.values(manifest.jobs)
    .filter(job => job.before !== job.after)
    .map(job => ({
      projectId: manifest.projectId,
      jobId: job.id,
      requestId: job.requestId,
      from: job.before,
      to: job.after,
    }))
    .toSorted((a, b) => a.jobId.localeCompare(b.jobId));
  assert.deepEqual(
    report.jobsChanged.toSorted((a, b) => a.jobId.localeCompare(b.jobId)),
    expectedChanged,
  );

  // Inspect the published database, history, masks, artwork, and job transitions.
  const db = openDatabase(join(target, 'scenaria.sqlite'));
  try {
    const scope = { ownerId: manifest.ownerId, projectId: manifest.projectId };
    assert.equal(db.read(tx => tx.get('PRAGMA integrity_check'))?.integrity_check, 'ok');
    assert.deepEqual(db.read(tx => tx.all('PRAGMA foreign_key_check')), []);

    // WAL-only revision and complete history are present.
    const walRev = db.read(tx => openRevision(tx, scope, manifest.walOnlyRevision));
    assert.equal(walRev.revisionId, manifest.walOnlyRevision);
    const points = db.read(tx => history(tx, scope));
    assert.ok(points.length >= 4);
    for (const revId of manifest.historyRevisions) {
      assert.equal(db.read(tx => openRevision(tx, scope, revId)).revisionId, revId);
    }

    // All artwork files and masks decode cleanly with matching digests.
    const art = artworkStore(db, join(target, 'art'));
    for (const maskId of manifest.maskIds) {
      const file = await art.read(manifest.projectId, maskId);
      assert.ok(file.bytes.length > 0);
    }
    const allArtRows = db.read(tx => tx.all('SELECT project, id, batch, slot, sha256 FROM artwork_files'));
    assert.equal(allArtRows.length, Object.keys(manifest.artworkDigests).length);
    for (const row of allArtRows) {
      const file = await art.read(String(row.project), String(row.id));
      const key = `${row.batch}/${row.slot}`;
      assert.equal(createHash('sha256').update(file.bytes).digest('hex'), manifest.artworkDigests[key]);
    }
    const leftVariant = db.read(tx => getArtwork(tx, manifest.projectId, 'left-1'));
    assert.equal(leftVariant.variant.maskId, manifest.maskIds[0]);

    // Every job state matches post-handling expectations.
    for (const jobInfo of Object.values(manifest.jobs)) {
      const actual = db.read(tx => getJob(tx, manifest.projectId, jobInfo.id));
      assert.ok(actual, `missing job ${jobInfo.requestId}`);
      assert.equal(actual.state, jobInfo.after, `unexpected state for ${jobInfo.requestId}`);
    }

    // Worker claims nothing after carryState.
    assert.equal(db.write(tx => reserveNext(tx, Date.now() + 3600_000)), undefined);
    const ran = await runTurn(db, undefined, {
      input: () => { throw new Error('worker must not claim any job'); },
      prepare: async () => { throw new Error('worker must not run any job'); },
      canPublish: () => false,
      publish: () => undefined,
    }, { now: () => Date.now() + 3600_000 });
    assert.equal(ran, false);

    // Interrupted job refuses unacknowledged retry and requires explicit acknowledgement.
    const interrupted = manifest.jobs.running!;
    assert.throws(
      () => db.write(tx => controlJob(tx, manifest.projectId, interrupted.id, {
        kind: 'retry', attempt: 1, acknowledged: false,
      })),
      InvalidTransition,
    );
    const retried = db.write(tx => controlJob(tx, manifest.projectId, interrupted.id, {
      kind: 'retry', attempt: 1, acknowledged: true,
    }));
    assert.equal(retried.state, 'queued');
    assert.equal(retried.attempt, 2);

    // Paused jobs stay paused until explicitly resumed.
    const pausedFromQueued = manifest.jobs.queued!;
    const pausedFromWaiting = manifest.jobs.waiting!;
    assert.equal(db.read(tx => getJob(tx, manifest.projectId, pausedFromQueued.id))?.state, 'paused');
    assert.equal(db.read(tx => getJob(tx, manifest.projectId, pausedFromWaiting.id))?.state, 'paused');
    const resumedQueued = db.write(tx => controlJob(tx, manifest.projectId, pausedFromQueued.id, { kind: 'resume' }));
    assert.equal(resumedQueued.state, 'queued');
    const resumedWaiting = db.write(tx => controlJob(tx, manifest.projectId, pausedFromWaiting.id, { kind: 'resume' }));
    assert.equal(resumedWaiting.state, 'waiting');
  } finally {
    db.close();
  }
});

test('CLI carries fixture, reports every changed job, and rejects invalid arguments cleanly', async t => {
  const manifest = await readManifest();
  const work = await makeTempDir(t);
  const source = await copyFixtureState(work);
  const target = join(work, 'target');
  await mkdir(target);

  const ok = spawnSync(process.execPath, ['hosted/carry-state.ts', source, target], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  for (const job of Object.values(manifest.jobs).filter(j => j.before !== j.after)) {
    assert.ok(ok.stdout.includes(job.id), `stdout must report changed job ${job.id}`);
    assert.ok(ok.stdout.includes(`${job.before} -> ${job.after}`), `stdout must report ${job.before} -> ${job.after}`);
  }
  assert.ok((await readdir(target)).includes('jobs.disabled'));
  assert.ok((await readdir(target)).includes('scenaria.sqlite'));

  const badArgs = spawnSync(process.execPath, ['hosted/carry-state.ts', source], { encoding: 'utf8' });
  assert.equal(badArgs.status, 1);
  assert.doesNotMatch(badArgs.stderr, /\.ts:|at file:/);
  assert.ok(!badArgs.stderr.includes(source));
});

test('carryState handles WAL+SHM, rollback journal, and existing jobs.disabled', async t => {
  const manifest = await readManifest();
  const work = await makeTempDir(t);

  // 1. WAL + SHM + existing jobs.disabled
  const walShmSource = await copyFixtureState(join(work, 'case1'));
  await writeFile(join(walShmSource, 'jobs.disabled'), 'preexisting\n');
  // Open a temporary copy just to synthesize a matching -shm alongside -wal, or open walShmSource?
  // Never mutate fixture; create a live open DB in walShmSource2 with -wal and -shm.
  const walShmTarget = join(work, 'case1-target');
  await mkdir(walShmTarget);
  const walOpen = openDatabase(join(walShmSource, 'scenerra.sqlite'));
  const walSnap = join(work, 'case1-snap');
  await mkdir(walSnap);
  try {
    await copyFile(join(walShmSource, 'scenerra.sqlite'), join(walSnap, 'scenerra.sqlite'));
    await copyFile(join(walShmSource, 'scenerra.sqlite-wal'), join(walSnap, 'scenerra.sqlite-wal'));
    await copyFile(join(walShmSource, 'scenerra.sqlite-shm'), join(walSnap, 'scenerra.sqlite-shm'));
    await cp(join(walShmSource, 'art'), join(walSnap, 'art'), { recursive: true });
    await writeFile(join(walSnap, 'jobs.disabled'), 'preexisting\n');
  } finally {
    walOpen.close();
  }
  const beforeSnap = await snapshotTree(walSnap);
  const walReport = await carryState(walSnap, walShmTarget);
  assert.deepEqual(await snapshotTree(walSnap), beforeSnap);
  assert.equal(walReport.artworkFiles, Object.keys(manifest.artworkDigests).length);
  assert.ok((await readdir(walShmTarget)).includes('jobs.disabled'));

  // 2. Rollback journal (DELETE journal mode with hot -journal file)
  const journalSource = await copyFixtureState(join(work, 'case2'));
  // Convert copied DB to DELETE journal mode, commit cleanly, then attach an uncommitted hot rollback journal.
  const jDb = new DatabaseSync(join(journalSource, 'scenerra.sqlite'));
  try {
    jDb.exec('PRAGMA journal_mode = DELETE');
  } finally {
    jDb.close();
  }
  await rm(join(journalSource, 'scenerra.sqlite-wal'), { force: true });
  await rm(join(journalSource, 'scenerra.sqlite-shm'), { force: true });
  // Start a transaction in DELETE mode, capture the DB + hot -journal while open so rollback recovery runs on stage!
  const jLive = new DatabaseSync(join(journalSource, 'scenerra.sqlite'));
  const journalSnap = join(work, 'case2-snap');
  await mkdir(journalSnap);
  try {
    jLive.exec('BEGIN IMMEDIATE');
    jLive.prepare("UPDATE projects SET name = 'Uncommitted Rollback'").run();
    await copyFile(join(journalSource, 'scenerra.sqlite'), join(journalSnap, 'scenerra.sqlite'));
    await copyFile(join(journalSource, 'scenerra.sqlite-journal'), join(journalSnap, 'scenerra.sqlite-journal'));
    await cp(join(journalSource, 'art'), join(journalSnap, 'art'), { recursive: true });
    jLive.exec('ROLLBACK');
  } finally {
    jLive.close();
  }
  const beforeJournalSnap = await snapshotTree(journalSnap);
  const journalTarget = join(work, 'case2-target');
  await mkdir(journalTarget);
  await carryState(journalSnap, journalTarget);
  assert.deepEqual(await snapshotTree(journalSnap), beforeJournalSnap);
  const carriedJournalDb = openDatabase(join(journalTarget, 'scenaria.sqlite'));
  try {
    const project = carriedJournalDb.read(tx => tx.get('SELECT name FROM projects WHERE id = ?', manifest.projectId));
    assert.equal(project?.name, 'Old Layout Garden');
  } finally {
    carriedJournalDb.close();
  }
});

test('carryState refuses non-empty target, invalid paths, missing DB, both names, links, and special files', async t => {
  const work = await makeTempDir(t);

  await t.test('non-empty target (visible and hidden file)', async () => {
    for (const fileName of ['existing.txt', '.hidden']) {
      const dir = join(work, 'non-empty-' + fileName.replace('.', 'dot'));
      const source = await copyFixtureState(dir);
      const target = join(dir, 'target');
      await mkdir(target);
      await writeFile(join(target, fileName), 'data');
      const beforeSource = await snapshotTree(source);
      await assert.rejects(carryState(source, target), /empty/i);
      assert.deepEqual(await snapshotTree(source), beforeSource);
      assert.deepEqual(await readdir(target), [fileName]);
    }
  });

  await t.test('missing source or non-directory source', async () => {
    const dir = join(work, 'bad-source');
    await mkdir(dir, { recursive: true });
    const missing = join(dir, 'no-such-source');
    const fileSource = join(dir, 'file-source');
    await writeFile(fileSource, 'not a dir');
    const target = join(dir, 'target');
    await mkdir(target);
    await assert.rejects(carryState(missing, target), /source/i);
    await assert.rejects(carryState(fileSource, target), /directory/i);
    assert.deepEqual(await readdir(target), []);
  });

  await t.test('missing target or non-directory target', async () => {
    const dir = join(work, 'bad-target');
    const source = await copyFixtureState(dir);
    const missing = join(dir, 'does-not-exist');
    const fileTarget = join(dir, 'file-target');
    await writeFile(fileTarget, 'not a dir');
    const beforeSource = await snapshotTree(source);
    await assert.rejects(carryState(source, missing));
    await assert.rejects(carryState(source, fileTarget), /directory/i);
    assert.deepEqual(await snapshotTree(source), beforeSource);
  });

  await t.test('same or overlapping source and target', async () => {
    const dir = join(work, 'overlap');
    const source = await copyFixtureState(dir);
    const nested = join(source, 'empty-child');
    await mkdir(nested);
    const beforeSource = await snapshotTree(source);
    await assert.rejects(carryState(source, source), /overlap/i);
    await assert.rejects(carryState(source, nested), /overlap/i);
    assert.deepEqual(await snapshotTree(source), beforeSource);
  });

  await t.test('missing scenerra.sqlite', async () => {
    const dir = join(work, 'missing-db');
    const source = await copyFixtureState(dir);
    await rm(join(source, 'scenerra.sqlite'));
    const target = join(dir, 'target');
    await mkdir(target);
    const beforeSource = await snapshotTree(source);
    await assert.rejects(carryState(source, target), /scenerra\.sqlite/i);
    assert.deepEqual(await snapshotTree(source), beforeSource);
    assert.deepEqual(await readdir(target), []);
  });

  await t.test('source with both old and new database names (main or sidecar)', async () => {
    for (const conflict of ['scenaria.sqlite', 'scenaria.sqlite-wal', 'scenaria.sqlite-shm', 'scenaria.sqlite-journal']) {
      const dir = join(work, 'both-' + conflict);
      const source = await copyFixtureState(dir);
      await writeFile(join(source, conflict), 'conflict');
      const target = join(dir, 'target');
      await mkdir(target);
      const beforeSource = await snapshotTree(source);
      await assert.rejects(carryState(source, target), /both/i);
      assert.deepEqual(await snapshotTree(source), beforeSource);
      assert.deepEqual(await readdir(target), []);
    }
  });

  await t.test('symlink source, symlink target, symlink DB, symlink art, and symlink inside art', async () => {
    const dir = join(work, 'symlinks');
    const source = await copyFixtureState(dir);
    const emptyTarget = join(dir, 'empty-target');
    await mkdir(emptyTarget);
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';

    const linkedSource = join(dir, 'source-link');
    await symlink(source, linkedSource, linkType);
    const linkedTarget = join(dir, 'target-link');
    await symlink(emptyTarget, linkedTarget, linkType);

    const beforeSource = await snapshotTree(source);
    await assert.rejects(carryState(linkedSource, emptyTarget), /link/i);
    await assert.rejects(carryState(source, linkedTarget), /link/i);
    assert.deepEqual(await snapshotTree(source), beforeSource);
    assert.deepEqual(await readdir(emptyTarget), []);

    // Symlink directory inside source (art/extra-link)
    const dirWithArtLink = await copyFixtureState(join(dir, 'art-link'));
    const outsideDir = join(dir, 'outside-dir');
    await mkdir(outsideDir);
    await symlink(outsideDir, join(dirWithArtLink, 'art', 'linked-batch'), linkType);
    const target2 = join(dir, 'target2');
    await mkdir(target2);
    await assert.rejects(carryState(dirWithArtLink, target2), /link/i);
    assert.deepEqual(await readdir(target2), []);

    // Symlink at top level of source
    const dirWithTopLink = await copyFixtureState(join(dir, 'top-link'));
    await symlink(outsideDir, join(dirWithTopLink, 'extra-link'), linkType);
    const target3 = join(dir, 'target3');
    await mkdir(target3);
    await assert.rejects(carryState(dirWithTopLink, target3), /link/i);
    assert.deepEqual(await readdir(target3), []);
  });

  await t.test('hard link inside source is refused', async () => {
    const dir = join(work, 'hardlink');
    const source = await copyFixtureState(dir);
    const outside = join(dir, 'outside.sqlite');
    await link(join(source, 'scenerra.sqlite'), outside);
    const target = join(dir, 'target');
    await mkdir(target);
    const beforeSource = await snapshotTree(source);
    await assert.rejects(carryState(source, target), /link/i);
    assert.deepEqual(await snapshotTree(source), beforeSource);
    assert.deepEqual(await readdir(target), []);
  });

  await t.test('unknown top-level source entries are refused and named in the error', async () => {
    for (const [label, name, isDir] of [
      ['file', 'stray-notes.txt', false],
      ['dir', 'unexpected-dir', true],
    ] as const) {
      const dir = join(work, 'unknown-' + label);
      const source = await copyFixtureState(dir);
      const extra = join(source, name);
      if (isDir) await mkdir(extra);
      else await writeFile(extra, 'unexpected');
      const target = join(dir, 'target');
      await mkdir(target);
      const beforeSource = await snapshotTree(source);
      await assert.rejects(carryState(source, target), new RegExp(name.replace('.', '\\.')));
      assert.deepEqual(await snapshotTree(source), beforeSource);
      assert.deepEqual(await readdir(target), []);
    }
  });

  if (process.platform !== 'win32') {
    await t.test('special file (FIFO) inside source is refused on Linux', async () => {
      const dir = join(work, 'fifo');
      const source = await copyFixtureState(dir);
      execFileSync('mkfifo', [join(source, 'art', 'pipe')]);
      const target = join(dir, 'target');
      await mkdir(target);
      const beforeSource = await snapshotTree(source);
      await assert.rejects(carryState(source, target), /link|special/i);
      assert.deepEqual(await snapshotTree(source), beforeSource);
      assert.deepEqual(await readdir(target), []);
    });
  }
});

test('carryState rejects corrupt database, foreign-key violation, missing artwork, and corrupted artwork', async t => {
  const manifest = await readManifest();
  const work = await makeTempDir(t);

  await t.test('corrupt database bytes', async () => {
    const dir = join(work, 'corrupt-db');
    const source = await copyFixtureState(dir);
    await writeFile(join(source, 'scenerra.sqlite'), 'not a valid sqlite database');
    await rm(join(source, 'scenerra.sqlite-wal'), { force: true });
    const target = join(dir, 'target');
    await mkdir(target);
    const beforeSource = await snapshotTree(source);
    await assert.rejects(carryState(source, target), /database|integrity|sqlite/i);
    assert.deepEqual(await snapshotTree(source), beforeSource);
    assert.deepEqual(await readdir(target), []);
  });

  await t.test('foreign-key violation in database', async () => {
    const dir = join(work, 'fk-violation');
    const source = await copyFixtureState(dir);
    const raw = new DatabaseSync(join(source, 'scenerra.sqlite'), { enableForeignKeyConstraints: false });
    try {
      raw.exec("INSERT INTO scenes(id, project_id) VALUES('orphan-scene', 'missing-project')");
    } finally {
      raw.close();
    }
    const target = join(dir, 'target');
    await mkdir(target);
    const beforeSource = await snapshotTree(source);
    await assert.rejects(carryState(source, target), /foreign/i);
    assert.deepEqual(await snapshotTree(source), beforeSource);
    assert.deepEqual(await readdir(target), []);
  });

  await t.test('missing artwork file', async () => {
    const dir = join(work, 'missing-art');
    const source = await copyFixtureState(dir);
    const firstArt = Object.keys(manifest.artworkDigests)[0]!;
    await rm(join(source, 'art', firstArt));
    const target = join(dir, 'target');
    await mkdir(target);
    const beforeSource = await snapshotTree(source);
    await assert.rejects(carryState(source, target), /missing artwork/i);
    assert.deepEqual(await snapshotTree(source), beforeSource);
    assert.deepEqual(await readdir(target), []);
  });

  await t.test('corrupted artwork file (digest mismatch)', async () => {
    const dir = join(work, 'corrupt-art');
    const source = await copyFixtureState(dir);
    const firstArt = Object.keys(manifest.artworkDigests)[0]!;
    await writeFile(join(source, 'art', firstArt), Buffer.from('corrupted-png-bytes'));
    const target = join(dir, 'target');
    await mkdir(target);
    const beforeSource = await snapshotTree(source);
    await assert.rejects(carryState(source, target), /digest/i);
    assert.deepEqual(await snapshotTree(source), beforeSource);
    assert.deepEqual(await readdir(target), []);
  });
});

test('interruption before publish leaves source intact and no usable-looking target', async t => {
  const work = await makeTempDir(t);

  await t.test('error thrown before publish cleans up staging completely', async () => {
    const dir = join(work, 'interrupt-throw');
    const source = await copyFixtureState(dir);
    const target = join(dir, 'target');
    await mkdir(target);
    const beforeSource = await snapshotTree(source);
    await assert.rejects(
      carryState(source, target, {
        beforePublish() {
          throw new Error('simulated interruption before publish');
        },
      }),
      /simulated interruption/,
    );
    assert.deepEqual(await snapshotTree(source), beforeSource);
    assert.deepEqual(await readdir(target), []);
  });

  await t.test('abrupt process crash before publish leaves no usable target and refuses reuse', async () => {
    const dir = join(work, 'interrupt-crash');
    const source = await copyFixtureState(dir);
    const target = join(dir, 'target');
    await mkdir(target);
    const beforeSource = await snapshotTree(source);

    const moduleUrl = pathToFileURL(resolve('hosted/carry-state.ts')).href;
    const script = `
      import { carryState } from ${JSON.stringify(moduleUrl)};
      await carryState(process.argv[1], process.argv[2], {
        beforePublish() { process.exit(137); }
      });
    `;
    const crashed = spawnSync(process.execPath, ['--input-type=module', '--eval', script, source, target], {
      encoding: 'utf8',
    });
    assert.equal(crashed.status, 137);
    assert.deepEqual(await snapshotTree(source), beforeSource);
    await assertNoUsableTarget(target);
    // Because staging remnants exist in target, reusing target without cleanup is refused.
    await assert.rejects(carryState(source, target), /empty/i);
  });

  await t.test('writes jobs.disabled before scenaria.sqlite appears when artwork rename fails', async () => {
    const dir = join(work, 'marker-before-db');
    const source = await copyFixtureState(dir);
    const target = join(dir, 'target');
    await mkdir(target);
    const beforeSource = await snapshotTree(source);

    await assert.rejects(
      carryState(source, target, {
        async beforePublish() {
          await mkdir(join(target, 'art'));
          await writeFile(join(target, 'art', 'blocker'), 'occupied');
        },
      }),
    );

    assert.deepEqual(await snapshotTree(source), beforeSource);
    const entries = await readdir(target);
    assert.ok(entries.includes('jobs.disabled'), 'jobs.disabled must exist before scenaria.sqlite rename');
    assert.ok(!entries.includes('scenaria.sqlite'), 'scenaria.sqlite must not appear when artwork publish fails');
  });

  await t.test('refuses to publish when a late commit changes source before publish', async () => {
    const manifest = await readManifest();
    const dir = join(work, 'late-commit');
    const source = await copyFixtureState(dir);
    const target = join(dir, 'target');
    await mkdir(target);

    await assert.rejects(
      carryState(source, target, {
        beforePublish() {
          const live = openDatabase(join(source, 'scenerra.sqlite'));
          try {
            live.write(tx => enqueue(tx, manifest.projectId, 'late-commit-job', { step: 'late' }));
          } finally {
            live.close();
          }
        },
      }),
      /source.*changed/i,
    );
    assert.deepEqual(await readdir(target), []);
  });

  await t.test('refuses a torn copy when source checkpoints between reading main DB and WAL', async () => {
    const dir = join(work, 'torn-copy');
    const source = join(dir, 'source');
    const target = join(dir, 'target');
    await mkdir(source, { recursive: true });
    await mkdir(target);

    const dbPath = join(source, 'scenerra.sqlite');
    const db = openDatabase(dbPath);
    const raw = new DatabaseSync(dbPath);
    try {
      db.migrate(appMigrations);
      const owner = db.write(tx => insertAccount(tx, 'torn-artist', 'unused'));
      const projectId = db.write(tx => createProject(tx, owner, {
        requestId: 'create-torn', name: 'Torn Test',
      }).project.projectId);
      raw.exec('PRAGMA wal_autocheckpoint = 0');
      raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      // Commit WAL-only work while holding connections open so -wal is non-empty.
      db.write(tx => enqueue(tx, projectId, 'wal-before-checkpoint', { step: 'wal' }));

      await assert.rejects(
        carryState(source, target, {
          afterStageFile(name: string) {
            if (name === 'scenerra.sqlite') {
              raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
            }
          },
        }),
        /source.*changed/i,
      );
      assert.deepEqual(await readdir(target), []);
    } finally {
      raw.close();
      db.close();
    }
  });

  if (process.platform !== 'win32') {
    await t.test('preserves source file modes and writes private target permissions on Linux', async () => {
      const dir = join(work, 'modes');
      const source = await copyFixtureState(dir);
      await chmod(join(source, 'scenerra.sqlite'), 0o640);
      const target = join(dir, 'target');
      await mkdir(target, { mode: 0o700 });
      const beforeSource = await snapshotTree(source);
      await carryState(source, target);
      assert.deepEqual(await snapshotTree(source), beforeSource);
      const dbStat = await lstat(join(target, 'scenaria.sqlite'));
      assert.equal(dbStat.mode & 0o077, 0);
      const markerStat = await lstat(join(target, 'jobs.disabled'));
      assert.equal(markerStat.mode & 0o077, 0);
    });
  }
});

test('carryState translates an older schema without running new migrations', async t => {
  const work = await makeTempDir(t);
  const source = join(work, 'source');
  const target = join(work, 'target');
  await mkdir(source);
  await mkdir(target);

  const olderMigrations = appMigrations.filter(m => m.id < 1900);
  let projectId: string;
  let queuedId: string;
  const db = openDatabase(join(source, 'scenerra.sqlite'));
  try {
    db.migrate(olderMigrations);
    const owner = db.write(tx => insertAccount(tx, 'legacy-artist', 'unused'));
    projectId = db.write(tx => createProject(tx, owner, { requestId: 'create', name: 'Older Point' }).project.projectId);
    queuedId = db.write(tx => enqueue(tx, projectId, 'older-queued', { step: 'old' }).id);
  } finally {
    db.close();
  }

  const beforeSource = await snapshotTree(source);
  const report = await carryState(source, target);
  assert.deepEqual(await snapshotTree(source), beforeSource);
  assert.deepEqual(report.migrations, olderMigrations.map(m => m.id));
  assert.equal(report.jobsChanged.length, 1);
  assert.equal(report.jobsChanged[0]?.jobId, queuedId);
  assert.equal(report.jobsChanged[0]?.from, 'queued');
  assert.equal(report.jobsChanged[0]?.to, 'paused');

  const carried = openDatabase(join(target, 'scenaria.sqlite'));
  try {
    const applied = carried.read(tx => tx.all('SELECT id FROM schema_migrations ORDER BY id').map(r => Number(r.id)));
    assert.deepEqual(applied, olderMigrations.map(m => m.id));
    assert.equal(carried.read(tx => getJob(tx, projectId, queuedId))?.state, 'paused');
    assert.equal(carried.write(tx => reserveNext(tx, Date.now() + 3600_000)), undefined);
  } finally {
    carried.close();
  }
});

test('carryState and CLI report both referenced and copied artwork counts when unreferenced files exist', async t => {
  const manifest = await readManifest();
  const work = await makeTempDir(t);
  const source = await copyFixtureState(work);
  await mkdir(join(source, 'art', 'quarantine-extra'), { recursive: true });
  await writeFile(join(source, 'art', 'quarantine-extra', '0'), Buffer.from('unreferenced-bytes'));

  const target1 = join(work, 'target1');
  await mkdir(target1);
  const report = await carryState(source, target1);
  const expectedReferenced = Object.keys(manifest.artworkDigests).length;
  assert.equal(report.artworkFiles, expectedReferenced);
  assert.equal(report.artworkFilesCopied, expectedReferenced + 1);

  const target2 = join(work, 'target2');
  await mkdir(target2);
  const cli = spawnSync(process.execPath, ['hosted/carry-state.ts', source, target2], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.ok(cli.stdout.includes(`Artwork files referenced: ${expectedReferenced}`), cli.stdout);
  assert.ok(cli.stdout.includes(`Artwork files copied: ${expectedReferenced + 1}`), cli.stdout);
});

test('carryState works on a minimal database with a read-only source directory', async t => {
  const work = await makeTempDir(t);
  const source = await copyFixtureState(work);
  const target = join(work, 'target');
  await mkdir(target);
  // Make sure source is never opened read-write even if its DB is read-only.
  if (process.platform !== 'win32') {
    await chmod(join(source, 'scenerra.sqlite'), 0o444);
    await chmod(join(source, 'scenerra.sqlite-wal'), 0o444);
    await chmod(source, 0o555);
  }
  try {
    const beforeSource = await snapshotTree(source);
    const report = await carryState(source, target);
    assert.deepEqual(await snapshotTree(source), beforeSource);
    assert.equal(report.database, 'scenaria.sqlite');
  } finally {
    if (process.platform !== 'win32') {
      await chmod(source, 0o755);
      await chmod(join(source, 'scenerra.sqlite'), 0o644);
      await chmod(join(source, 'scenerra.sqlite-wal'), 0o644);
    }
  }
});
