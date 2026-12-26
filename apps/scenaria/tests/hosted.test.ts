import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { runTurn } from '../worker/runner.ts';
import { artworkStore, getArtwork } from '../../../libs/scenaria/artwork/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { publishResult, readJob } from '../../../libs/scenaria/jobs/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { claimNext, enqueue, getJob, reserveNext, settle } from '../../../libs/scenaria/queue/index.ts';
import { compareRevision, openRevision, openScene, restore, RevisionConflict, RevisionMissing } from '../../../libs/scenaria/revisions/index.ts';
import { backupPoint, restorePoint } from '../hosted/recovery.ts';
import { archivedBuild, seedArtwork } from './revision-fixture.ts';

test('rehearse a consistent private point, including the file used only by an older revision', async t => {
  const root = await mkdtemp(join(tmpdir(), 'scenaria-recovery-'));
  const path = join(root, 'scenaria.sqlite');
  const db = openDatabase(path);
  const worker = openDatabase(path);
  t.after(async () => {
    worker.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  db.migrate(appMigrations);
  worker.migrate(appMigrations);
  const ownerId = db.write(tx => insertAccount(tx, 'artist', 'unused'));
  const stranger = db.write(tx => insertAccount(tx, 'other', 'unused'));
  const { projectId, sceneId } = db.write(tx => createProject(tx, ownerId, {
    requestId: 'create', name: 'Garden',
  }).project);
  const scope = { ownerId, projectId };
  const { plan, command } = await seedArtwork(db, root, projectId, sceneId);
  const art = artworkStore(db, join(root, 'art'));
  const original = db.read(tx => getArtwork(tx, projectId, 'left-1'));
  const alternate = { ...original.variant, id: 'archived' };
  const originalBytes = (await art.read(projectId, original.variant.id)).bytes;
  const oldBytes = await sharp(originalBytes).negate({ alpha: false }).png().toBuffer();
  assert.notDeepEqual(oldBytes, originalBytes);
  await art.publish(projectId, { ...original, variant: alternate }, [{ id: alternate.id, bytes: oldBytes }]);
  const { archived, start } = archivedBuild(ownerId, { plan, command, alternate });
  const build = db.write(tx => enqueue(tx, projectId, 'build', { kind: 'build', approval: plan, references: [] }));
  await runTurn(worker, undefined, {
    input: () => ({ local: async () => ({ kind: 'advance', progress: 1, checkpoint: {} }) }),
    async prepare() { throw new Error('unexpected provider'); },
    canPublish: () => true,
    publish(tx) {
      const { scene } = start(tx);
      publishResult(tx, projectId, build.id, { kind: 'build', revisionId: scene.revisionId, previews: ['left-1'] });
    },
  });
  const current = db.read(tx => openScene(tx, scope)).scene;
  assert.equal(current.state, 'built');
  assert.ok(!current.variants.some(v => v.id === alternate.id));
  const expectedRevision = current.revisionId;
  function checkComparison(database: typeof db) {
    const before = database.read(tx => openScene(tx, scope));
    assert.throws(() => database.read(tx => compareRevision(tx, { ownerId: stranger, projectId }, 'older')), RevisionMissing);
    assert.deepEqual(database.read(tx => compareRevision(tx, scope, 'older')), { current, target: archived, changes: null });
    assert.throws(() => database.write(tx => restore(tx, scope, {
      commandId: 'unsupported', expectedRevision, revisionId: 'older',
    })), RevisionConflict);
    assert.deepEqual(database.read(tx => openScene(tx, scope)), before);
  }
  checkComparison(db);
  const active = db.write(tx => enqueue(tx, projectId, 'active', {}));
  const pending = db.write(tx => enqueue(tx, projectId, 'pending', {}));
  worker.write(tx => {
    for (const progress of [1 / 3, 0.625]) {
      const claim = claimNext(tx, Date.now())!;
      settle(tx, claim, { kind: 'advance', progress, checkpoint: {} }, {
        canPublish: () => true, publish: () => undefined,
      }, Date.now());
    }
    assert.equal(claimNext(tx, Date.now())?.id, active.id);
  });
  const old = db.read(tx => tx.get("SELECT batch, slot FROM artwork_files WHERE id='archived'"))!;
  const oldPath = join(String(old.batch), String(old.slot));
  const objects = new Map<string, Buffer>();
  let late = '';
  const store = {
    async put(key: string, file: string) {
      if (!late) late = db.write(tx => enqueue(tx, projectId, 'later', {})).id;
      assert.ok(!objects.has(key));
      objects.set(key, await readFile(file));
    },
    async get(key: string, file: string) {
      const bytes = objects.get(key);
      if (!bytes) throw new Error('missing object');
      await writeFile(file, bytes, { flag: 'wx' });
    },
  };
  const point = await backupPoint(root, store);
  const target = join(root, 'restored');
  await mkdir(target);
  await restorePoint(point, target, store);
  assert.equal(await readFile(join(target, 'jobs.disabled'), 'utf8'), point);
  await assert.rejects(restorePoint(point, target, store), /empty/);
  const restored = openDatabase(join(target, 'scenaria.sqlite'));
  try {
    restored.migrate(appMigrations);
    checkComparison(restored);
    assert.deepEqual(restored.read(tx => openScene(tx, scope)).scene, current);
    assert.deepEqual(restored.read(tx => openRevision(tx, scope, 'older')), archived);
    assert.deepEqual(restored.read(tx => readJob(tx, projectId, build.id)).result,
      { kind: 'build', revisionId: current.revisionId, previews: ['left-1'] });
    assert.throws(() => restored.read(tx => openRevision(tx, { ownerId: stranger, projectId }, 'older')), RevisionMissing);
    assert.throws(() => restored.read(tx => openScene(tx, { ownerId: stranger, projectId })), RevisionMissing);
    assert.equal(restored.read(tx => getJob(tx, projectId, late)), undefined);
    assert.equal(restored.read(tx => getJob(tx, projectId, pending.id))?.state, 'paused');
    assert.equal(restored.read(tx => getJob(tx, projectId, active.id))?.state, 'interrupted');
    assert.equal(restored.read(tx => getJob(tx, projectId, pending.id))?.progress, 0.625);
    assert.equal(restored.read(tx => getJob(tx, projectId, active.id))?.progress, 1 / 3);
    assert.equal(restored.write(tx => reserveNext(tx, Date.now())), undefined);
    for (const id of ['left-1', 'archived']) {
      const { variant } = restored.read(tx => getArtwork(tx, projectId, id));
      const file = await artworkStore(restored, join(target, 'art')).read(projectId, id);
      assert.deepEqual(file.bytes, id === 'archived' ? oldBytes : originalBytes);
      const { info } = await sharp(file.bytes).raw().toBuffer({ resolveWithObject: true });
      assert.equal(info.width, variant.crop.output.width);
    }
  } finally { restored.close(); }
  const key = [...objects.keys()].find(k => k.endsWith(oldPath.replaceAll('\\', '/')))!;
  assert.ok(objects.delete(key));
  const broken = join(root, 'broken');
  await mkdir(broken);
  await assert.rejects(restorePoint(point, broken, store), /missing object/);
  const damaged = { ...store, async get(k: string, file: string) {
    await store.get(k, file);
    if (k.endsWith('.sqlite')) await writeFile(file, 'swapped');
  } };
  await assert.rejects(restorePoint(point, broken, damaged), /Database digest/);
  const source = join(root, 'art', oldPath);
  await copyFile(source, join(root, 'saved'));
  await rm(source);
  await assert.rejects(backupPoint(root, store), /Missing artwork/);
  await copyFile(join(root, 'saved'), source);
  const corrupt = { ...store, async get(k: string, file: string) {
    await store.get(k, file);
    if (k.endsWith(oldPath.replaceAll('\\', '/'))) await writeFile(file, 'corrupted');
  } };
  await assert.rejects(backupPoint(root, corrupt), /digest/);
  assert.equal([...objects.keys()].filter(k => k.endsWith('point.json')).length, 1);
  // Pausing queued work and interrupting a dispatch during restore must
  // produce a consistent journal for the next recovery point.
  await backupPoint(target, store);
});

test('restore refuses an old-format point without partial output', async t => {
  const root = await mkdtemp(join(tmpdir(), 'scenaria-recovery-old-'));
  const source = join(root, 'source.sqlite');
  const db = openDatabase(source);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  try {
    db.migrate(appMigrations);
  } finally {
    db.close();
  }
  const id = randomUUID();
  const bytes = await readFile(source);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const objects = new Map<string, Buffer>([
    [`${id}/scenerra.sqlite`, bytes],
    [`${id}/point.json`, Buffer.from(JSON.stringify({
      version: 1, id, captured: new Date().toISOString(), sha256, files: 0,
    }))],
  ]);
  const store = {
    async put(key: string, file: string) { objects.set(key, await readFile(file)); },
    async get(key: string, file: string) {
      const data = objects.get(key);
      if (!data) throw new Error(`missing object: ${key}`);
      await writeFile(file, data, { flag: 'wx' });
    },
  };
  const target = join(root, 'restored');
  await mkdir(target);
  await assert.rejects(restorePoint(id, target, store), /missing object: .*\/scenaria\.sqlite/);
  assert.deepEqual(await readdir(target), []);
});
