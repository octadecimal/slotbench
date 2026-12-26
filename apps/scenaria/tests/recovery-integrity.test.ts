import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { backupPoint, restorePoint, type PrivateStore } from '../hosted/recovery.ts';
import { recoveryFailure } from '../hosted/r2.ts';
import { ArtworkDigestMismatch, MissingArtworkFile } from '../../../libs/scenaria/artwork/index.ts';
import { publishResult } from '../../../libs/scenaria/jobs/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { enqueue } from '../../../libs/scenaria/queue/index.ts';
import { initialize } from '../../../libs/scenaria/revisions/index.ts';
import { seedArtwork } from './revision-fixture.ts';

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'scenaria-references-'));
  const db = openDatabase(join(root, 'scenaria.sqlite'));
  t.after(async () => {
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  db.migrate(appMigrations);
  async function create(name: string) {
    const ownerId = db.write(tx => insertAccount(tx, name, 'unused'));
    const { projectId, sceneId } = db.write(tx => createProject(tx, ownerId, { requestId: 'create', name }).project);
    const { plan, command } = await seedArtwork(db, root, projectId, sceneId);
    const { scene } = db.write(tx => initialize(tx, { ownerId, projectId }, plan, command, 'prompt'));
    return { projectId, revisionId: scene.revisionId, plan };
  }
  const { projectId, revisionId } = await create('artist');
  const job = db.write(tx => enqueue(tx, projectId, 'build', {}));
  const objects = new Map<string, Buffer>();
  const store: PrivateStore = {
    async put(key, file) { objects.set(key, await readFile(file)); },
    async get(key, file) { await writeFile(file, objects.get(key)!); },
  };
  function result(revision = revisionId, id = job.id, project = projectId) {
    db.write(tx => tx.run('INSERT INTO job_results(project,job,result) VALUES(?,?,?)', project, id,
      JSON.stringify({ kind: 'build', revisionId: revision, previews: [] })));
  }
  return { db, create, projectId, revisionId, job, result, backup: () => backupPoint(root, store),
    objects, root, store };
}

for (const link of ['missing', 'another owner’s']) {
  for (const kind of ['build result', 'refine payload']) {
    test(`backup rejects a ${kind} pointing to ${link} revision`, async t => {
      const f = await fixture(t);
      const revisionId = link === 'missing' ? randomUUID() : (await f.create('other')).revisionId;
      if (kind === 'build result') f.result(revisionId);
      else f.db.write(tx => enqueue(tx, f.projectId, 'refine', {
        kind: 'refine', revisionId, elementId: 'left', variantId: 'left-1',
        change: { kind: 'prompt', prompt: 'synthetic' },
      }));
      await assert.rejects(f.backup(), /revision/i);
      assert.equal(f.objects.size, 0);
    });
  }
}

test('backup rejects a job result without its job', async t => {
  const f = await fixture(t);
  f.result(f.revisionId, randomUUID());
  await assert.rejects(f.backup(), /job/i);
});

test('backup rejects a result for another project’s job even when the revision is local', async t => {
  const f = await fixture(t);
  const other = await f.create('other');
  f.result(other.revisionId, f.job.id, other.projectId);
  await assert.rejects(f.backup(), /job/i);
});

test('backup rejects a job without its project', async t => {
  const f = await fixture(t);
  f.db.write(tx => enqueue(tx, randomUUID(), 'orphan', {}));
  await assert.rejects(f.backup(), /project/i);
});

test('backup rejects an artwork file without its project even when the bytes are intact', async t => {
  const f = await fixture(t);
  // Keep the physical file and its hash but detach the unused alternate from the catalog.
  f.db.write(tx => {
    tx.run("DELETE FROM artwork_variants WHERE id='left-2'");
    tx.run("UPDATE artwork_files SET project=? WHERE id='left-2'", randomUUID());
  });
  await assert.rejects(f.backup(), /project/i);
});

test('a malformed refinement cannot bypass validation as opaque local work', async t => {
  const f = await fixture(t);
  f.db.write(tx => enqueue(tx, f.projectId, 'refine', { kind: 'refine', variantId: 'left-1' }));
  await assert.rejects(f.backup(), /payload/i);
});

test('backup rejects an approval belonging to another project', async t => {
  const f = await fixture(t);
  const other = await f.create('other');
  f.db.write(tx => enqueue(tx, f.projectId, 'foreign', { kind: 'build', approval: other.plan, references: [] }));
  await assert.rejects(f.backup(), /approval/i);
});

test('backup rejects a retry without a source job', async t => {
  const f = await fixture(t);
  f.db.write(tx => enqueue(tx, f.projectId, 'retry', {
    kind: 'retryElement', jobId: randomUUID(), elementId: 'left', issueId: 'test',
  }));
  await assert.rejects(f.backup(), /source job/i);
});

test('restore rechecks project references even for a point with matching hashes', async t => {
  const f = await fixture(t);
  f.db.write(tx => publishResult(tx, f.projectId, f.job.id, { kind: 'build', revisionId: f.revisionId, previews: [] }));
  f.db.write(tx => enqueue(tx, f.projectId, 'refine', {
    kind: 'refine', revisionId: f.revisionId, elementId: 'left', variantId: 'left-1',
    change: { kind: 'prompt', prompt: 'synthetic' },
  }));
  const point = await f.backup();
  const dbKey = point + '/scenaria.sqlite';
  const marker = point + '/point.json';
  const path = join(f.root, 'damaged.sqlite');
  await f.store.get(dbKey, path);
  const damaged = openDatabase(path);
  try {
    damaged.write(tx => tx.run('UPDATE job_results SET job=?', randomUUID()));
  } finally { damaged.close(); }
  await f.store.put(dbKey, path);
  const metadata = JSON.parse(f.objects.get(marker)!.toString());
  metadata.sha256 = createHash('sha256').update(f.objects.get(dbKey)!).digest('hex');
  f.objects.set(marker, Buffer.from(JSON.stringify(metadata)));
  const target = join(f.root, 'restore');
  await mkdir(target);
  await assert.rejects(restorePoint(point, target, f.store), /no job/i);
  assert.deepEqual(await readdir(target), []);
});

test('recovery diagnostics discard object IDs, paths and underlying provider errors', () => {
  const secret = 'private-object-id';
  const missing = recoveryFailure(new MissingArtworkFile(secret));
  const damaged = recoveryFailure(new ArtworkDigestMismatch(secret));
  const unexpected = recoveryFailure(Object.assign(new Error(secret), { stderr: secret, cause: secret }));
  assert.match(missing, /Missing artwork/);
  assert.match(damaged, /digest mismatch/);
  for (const message of [missing, damaged, unexpected]) assert.ok(!message.includes(secret));
});

test('CLI distinguishes invalid configuration and occupied restore target without exposing input', async t => {
  const target = await mkdtemp(join(tmpdir(), 'scenaria-private-'));
  t.after(() => rm(target, { recursive: true, force: true }));
  await writeFile(join(target, 'occupied'), 'fixture');
  const cli = (env: NodeJS.ProcessEnv) => spawnSync(process.execPath,
    ['hosted/r2.ts', 'restore', target, randomUUID()], { encoding: 'utf8', env });
  const missing = cli({});
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /private R2 configuration/i);
  const occupied = cli({ R2_ACCOUNT: 'a'.repeat(32), R2_BUCKET: 'private-test', R2_PRIVATE: 'yes',
    R2_ACCESS_KEY: 'sensitive-key', R2_SECRET_KEY: 'sensitive-secret' });
  assert.equal(occupied.status, 1);
  assert.match(occupied.stderr, /empty private directory/);
  assert.doesNotMatch(occupied.stderr, /sensitive|private-test|\.ts:|at file:/);
  assert.ok(!occupied.stderr.includes(target));
});
