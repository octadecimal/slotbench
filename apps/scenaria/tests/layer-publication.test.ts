import assert from 'node:assert/strict';
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import sharp from 'sharp';
import { artworkStore, getArtwork, hasFile } from '../../../libs/scenaria/artwork/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { endpoint } from '../../../libs/scenaria/provider/tests/endpoint.ts';
import { beginDispatch, controlJob, enqueue, reserveNext, settle } from '../../../libs/scenaria/queue/index.ts';
import { layerProvider } from '../worker/layer-provider.ts';

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'layer-'));
  const db = openDatabase(join(dir, 'db.sqlite'));
  t.after(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });
  db.migrate(appMigrations);
  db.write(tx => enqueue(tx, 'project', 'request', { kind: 'build' }));
  const reserved = db.write(tx => reserveNext(tx, Date.now()))!;
  return { db, dir, reserved, store: artworkStore(db, dir) };
}

const dimensions = { width: 32, height: 16 };
const region = { x: 0, y: 0, ...dimensions };
const png = await sharp({ create: { ...dimensions, channels: 4, background: 'white' } }).png().toBuffer();
const workflow = { id: 'biref-cut', version: 'v4' };

test('only the running claim resolves the source, even across cancellation during a read', async t => {
  const { db, reserved } = await fixture(t);
  const { origin, uploads } = await endpoint(t, png, 'flux1-dev-fp8.safetensors');
  let calls = 0;
  const provider = layerProvider(db, origin, async job => {
    calls++;
    assert.equal(job.state, 'running');
    assert.equal(job.claim, reserved.claim);
    assert.equal(job.projectId, 'project');
    db.write(tx => controlJob(tx, job.projectId, job.id, { kind: 'cancel' }));
    return { source: new Uint8Array(32 * 16 * 4).fill(255) };
  });
  const run = (requestId: string) => provider.run({ requestId, workflow,
    operation: { kind: 'extract', dimensions, region, sourceId: 'original' } }, new AbortController().signal);
  await assert.rejects(run(reserved.claim));
  db.write(tx => beginDispatch(tx, reserved));
  await assert.rejects(run('other'));
  assert.equal(calls, 0);
  await assert.rejects(run(reserved.claim));
  await assert.rejects(run(reserved.claim));
  assert.equal(calls, 1);
  assert.equal(uploads.length, 0);
});

test('a staged variant can use a committed original and roll back independently', async t => {
  const { db, reserved, store } = await fixture(t);
  const record = {
    variant: { id: 'original', sourceId: 'original', assetId: 'painting',
      crop: { source: dimensions, region, output: dimensions }, pivot: { x: 16, y: 8 } },
    provider: 'test', model: 'test', workflow, prompt: 'garden', references: [], derivatives: [], settings: {},
  };
  const original = await store.stagePublication('project', record, [{ id: 'original', bytes: png }]);
  assert.equal(db.read(tx => hasFile(tx, 'project', 'original')), false);
  db.write(original);
  const cutout = await store.stagePublication('project', {
    ...record, variant: { ...record.variant, id: 'cutout', maskId: 'mask' },
  }, [{ id: 'cutout', bytes: png }, { id: 'mask', bytes: png }]);
  const job = db.write(tx => beginDispatch(tx, reserved))!;
  const step = { kind: 'advance' as const, progress: 1, checkpoint: 'cutout' };
  assert.throws(() => db.write(tx => settle(tx, job, step, {
    canPublish: () => true,
    publish(tx) {
      cutout(tx);
      assert.equal(getArtwork(tx, 'project', 'cutout').variant.maskId, 'mask');
      throw new Error('rollback');
    },
  }, Date.now())), /rollback/);
  db.write(tx => controlJob(tx, job.projectId, job.id, { kind: 'cancel' }));
  db.write(tx => settle(tx, job, step, {
    canPublish: () => true, publish(tx) { cutout(tx); },
  }, Date.now()));
  assert.equal(db.read(tx => hasFile(tx, 'project', 'mask')), false);
  assert.equal(await store.quarantineOrphans(), 1);
  assert.deepEqual((await store.read('project', 'original')).bytes, png);
});
test('an active dispatch extracts a registered layer through the scoped provider', async t => {
  const { db, reserved } = await fixture(t);
  const { origin, uploads } = await endpoint(t, png, 'flux1-dev-fp8.safetensors');
  const job = db.write(tx => beginDispatch(tx, reserved))!;
  const provider = layerProvider(db, origin, async (current, operation) => {
    assert.deepEqual(current, job);
    assert.equal(operation.sourceId, 'original');
    return { source: new Uint8Array(32 * 16 * 4).fill(255) };
  });
  const result = await provider.run({ requestId: job.claim, workflow,
    operation: { kind: 'extract', dimensions, region, sourceId: 'original' } }, new AbortController().signal);
  assert.equal(uploads.length, 1);
  assert.equal(result.layer?.variant?.alpha.length, 32 * 16);
});
test('unknown, lost and damaged inputs fail before upload while busy reads wait', async t => {
  const { db, dir, store, reserved } = await fixture(t);
  const job = db.write(tx => beginDispatch(tx, reserved))!;
  const { origin, uploads } = await endpoint(t, png, 'flux1-dev-fp8.safetensors');
  let busy = true;
  const provider = layerProvider(db, origin, async current => {
    if (busy) throw Object.assign(new Error('busy'), { errcode: 5 });
    await store.read(current.projectId, 'original');
    return { source: new Uint8Array(32 * 16 * 4).fill(255) };
  });
  const run = () => provider.run({ requestId: job.claim, workflow,
    operation: { kind: 'extract', dimensions, region, sourceId: 'original' } }, new AbortController().signal);
  await assert.rejects(run(), { kind: 'unavailable' });
  busy = false;
  await assert.rejects(run(), { kind: 'failed' });
  await store.publish('project', {
    variant: { id: 'original', sourceId: 'original', assetId: 'painting',
      crop: { source: dimensions, region, output: dimensions }, pivot: { x: 16, y: 8 } },
    provider: 'test', model: 'test', workflow, prompt: 'garden', references: [], derivatives: [], settings: {},
  }, [{ id: 'original', bytes: png }]);
  const row = db.read(tx => tx.get('SELECT batch, slot FROM artwork_files'))!;
  const path = join(dir, String(row.batch), String(row.slot));
  await writeFile(path, 'corrupted');
  await assert.rejects(run(), { kind: 'failed' });
  await unlink(path);
  await assert.rejects(run(), { kind: 'failed' });
  assert.equal(uploads.length, 0);
});
