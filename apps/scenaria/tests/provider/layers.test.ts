import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTurn, type Handler } from '../../worker/runner.ts';
import { openDatabase } from '../../../../libs/scenaria/persistence/src/index.ts';
import { enqueue, getJob, queueMigrations } from '../../../../libs/scenaria/queue/index.ts';
import sharp from 'sharp';
import { OperationResult } from '../../../../libs/scenaria/contracts/index.ts';
import { assessFrame } from '../../../../libs/scenaria/assessment/index.ts';
import { createComfyProvider, ProviderError, selectLayerWorkflow } from '../../../../libs/scenaria/provider/index.ts';
import { runOperation } from '../../worker/index.ts';
import { endpoint } from '../../../../libs/scenaria/provider/tests/endpoint.ts';
import { lightingClearance } from '../../../../libs/scenaria/provider/masks.ts';

const dimensions = { width: 64, height: 32 };
const source = new Uint8Array(64 * 32 * 4).fill(255);
const model = 'flux1-dev-fp8.safetensors';
const region = { x: 10, y: 8, width: 20, height: 20 };
const common = { dimensions, sourceId: 'art' };
const signal = new AbortController().signal;
const plate = {
  requestId: 'plate', seed: 73, workflow: selectLayerWorkflow('reconstruct'),
  operation: { kind: 'inpaint' as const, ...common, prompt: 'Empty lake', regions: [
    region, { x: 28, y: 8, width: 10, height: 8 }, { x: 63, y: 31, width: 1, height: 1 },
  ] },
};
const black = await sharp({ create: { ...dimensions, channels: 3, background: '#000' } }).png().toBuffer();

test('retired layer versions are unavailable without probing or dispatching', async t => {
  const { origin, requests } = await endpoint(t, black, model);
  const provider = createComfyProvider(origin, { resolve: async () => ({ source }) });
  for (const [id, version] of [
    ['flux-plate', 'v5'], ['flux-empty', 'v1'], ['biref-cut', 'v3'], ['guided-mask', 'v1'],
    ['flux-variant', 'v3'], ['flux-artwork', 'v1'],
  ] as const) {
    assert.equal(await provider.probe({ id, version }), 'unknown_workflow', id + '/' + version);
  }
  await assert.rejects(provider.run({ ...plate, workflow: { id: 'flux-plate', version: 'v5' } }, signal),
    { kind: 'unavailable', message: 'Recorded layer workflow unavailable' });
  assert.deepEqual(requests, []);
});

test('reconstructs the exact union, preserving unmasked pixels and the original reference', async t => {
  const { origin, submitted, uploads } = await endpoint(t, black, model);
  const reference = source.slice();
  reference[(8 * 64 + 10) * 4] = 0;
  const provider = createComfyProvider(origin, { resolve: async () => ({ source: reference }) });
  assert.equal(await provider.available(plate.workflow), true);
  const { result, provenance } = await provider.runLayer(plate, signal);
  const inMask = (x: number, y: number) => plate.operation.regions.some(r =>
    x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height);
  for (let i = 0; i < 64 * 32; i++) {
    if (!inMask(i % 64, Math.floor(i / 64))) {
      assert.deepEqual(result.rgba.subarray(i * 4, i * 4 + 4), reference.subarray(i * 4, i * 4 + 4));
    }
  }
  assert.equal(reference[(8 * 64 + 10) * 4], 0);
  assert.deepEqual(provenance.operation, plate.operation);
  assert.equal(provenance.seed, 73);
  assert.equal(provenance.processing, 'plate-v8');
  assert.equal(uploads.length, 1);
  const { prompt } = await submitted;
  assert.match(String(prompt['2']!.inputs.text), /Continuous empty background scenery.*Empty lake/);
  assert.equal(prompt['10']!.class_type, 'SetLatentNoiseMask');
  const upload = await sharp(await uploads[0]!.arrayBuffer()).raw().toBuffer();
  assert.equal(upload[(8 * 64 + 10) * 4], 255);
  for (let i = 0; i < 64 * 32; i++) {
    assert.equal(upload[i * 4 + 3], inMask(i % 64, Math.floor(i / 64)) ? 0 : 255);
  }
});

test('explicit alternative conditions the whole plate on a cleared reference', async t => {
  const { origin, submitted, uploads } = await endpoint(t, black, model);
  const input = { ...plate, workflow: selectLayerWorkflow('inpaint') };
  const art = source.slice();
  art[8 * 64 * 4 + 40] = 0;
  const provider = createComfyProvider(origin, { resolve: async () => ({ source: art }) });
  const { result } = await provider.runLayer(input, signal);
  assert.equal(result.rgba[0], 0);
  assert.equal(result.layer?.processing, 'plate-v4');
  assert.equal((await submitted).prompt['5']!.class_type, 'VAEEncode');
  const upload = await sharp(await uploads[0]!.arrayBuffer()).ensureAlpha().raw().toBuffer();
  assert.ok(upload.every(v => v === 255));
});

test('Local fill requires masked sampling and keeps the original PNG separate from the registered result', async t => {
  const { origin, requests, submitted, fake } = await endpoint(t, black, model);
  const provider = createComfyProvider(origin, { resolve: async () => ({ source }) });
  const workflow = selectLayerWorkflow('reconstruct');
  fake.missing = 'SetLatentNoiseMask';
  assert.equal(await provider.probe(workflow), 'missing_dependency');
  assert.equal(await provider.probe(selectLayerWorkflow('inpaint')), 'ready');
  assert.ok(requests.every(r => r.pathname !== '/prompt'));
  fake.missing = '';
  const result = await provider.run({ ...plate, workflow }, signal);
  assert.equal((await submitted).prompt['10']!.class_type, 'SetLatentNoiseMask');
  assert.equal(result.layer?.processing, 'plate-v8');
  assert.ok(Buffer.from(result.layer!.original).equals(black));
  assert.equal(result.rgba[0], 255);
  assert.equal(requests.filter(r => r.pathname === '/prompt').length, 1);
});

test('rejects misdirected upload acknowledgements before submission', async t => {
  const { origin, requests, fake } = await endpoint(t, black, model);
  fake.badUpload = true;
  const provider = createComfyProvider(origin, { resolve: async () => ({ source }) });
  await assert.rejects(provider.run(plate, signal), { kind: 'failed' });
  assert.equal(requests.some(r => r.pathname === '/prompt'), false);
});

const extract = {
  requestId: 'cut', workflow: selectLayerWorkflow('extract'),
  operation: { kind: 'extract' as const, ...common, region },
};

test('probes installed weights, rejects mismatches and only upgrades by explicit choice', async t => {
  const { origin, fake, requests } = await endpoint(t, black, model);
  const provider = createComfyProvider(origin, { resolve: async () => ({ source }) });
  assert.equal(await provider.available(extract.workflow), true);
  fake.weights = false;
  assert.equal(await provider.available(extract.workflow), false);
  const old = { ...extract.workflow, version: 'v0' };
  assert.deepEqual(selectLayerWorkflow('extract', old), old);
  assert.equal(await provider.available(old), false);
  assert.deepEqual(selectLayerWorkflow('extract', old, 'latest'), { id: 'biref-cut', version: 'v4' });
  assert.throws(() => selectLayerWorkflow('regenerate', old, 'latest'));
  assert.throws(() => selectLayerWorkflow('extract', null as never, 'latest'), { kind: 'failed' });
  assert.throws(() => selectLayerWorkflow('extract', old, 'automatic' as never), { kind: 'failed' });
  await assert.rejects(provider.run({ ...extract, workflow: plate.workflow }, signal), { kind: 'failed' });
  await assert.rejects(provider.run({ ...extract, workflow: old }, signal), { kind: 'unavailable' });
  await assert.rejects(provider.runWithProvenance({ ...plate, operation: {
    kind: 'concept', prompt: 'x', references: [], dimensions,
  } }, signal), { kind: 'failed' });
  assert.ok(requests.every(r => !['/prompt', '/upload/image'].includes(r.pathname)));
});

const cropSize = { width: 20, height: 20 };
const mask = new Uint8Array(400);
for (let y = 3; y < 16; y++) mask.fill(255, y * 20 + 5, y * 20 + 15);
mask[9 * 20 + 9] = 0;
mask[10 * 20 + 6] = 77;
const matte = await sharp(mask, { raw: { ...cropSize, channels: 1 } }).png().toBuffer();

test('retains unmasked RGB, holes and registered effects at the crop edges', async t => {
  const { origin, uploads } = await endpoint(t, matte, model);
  const art = source.slice();
  art[(8 * 64 + 10) * 4] = 27;
  const provider = createComfyProvider(origin, { resolve: async () => ({ source: art }) });
  const job = await provider.runLayer(extract, signal);
  assert.ok(job.variant);
  assert.equal(job.provenance.processing, 'cutout-v6');
  assert.equal(job.result.layer?.lighting, 'silhouette-v1');
  const { crop, alpha, effects, unmasked } = job.variant;
  assert.deepEqual(crop, { source: dimensions, region, output: cropSize });
  assert.equal(uploads.length, 1);
  assert.deepEqual([...alpha], [...mask]);
  assert.deepEqual(Array.from(unmasked.subarray(0, 4)), [27, 255, 255, 255]);
  assert.equal(job.result.rgba[3], 0);
  assert.ok(effects);
  const at = (a: Uint8Array, x: number, y: number) => a[(y * 20 + x) * 4 + 3]!;
  assert.equal(effects.glow.length, 1600);
  assert.equal(effects.shadow.length, 1600);
  assert.equal(at(effects.glow, 10, 10), 0);
  assert.ok(at(effects.glow, 4, 10) > at(effects.glow, 0, 10));
  assert.ok(at(effects.shadow, 10, 16) > at(effects.shadow, 10, 3));
  assert.ok(at(effects.shadow, 10, 16) < 255);
});

test('punches a source-space opening and rejects a frame cropped through it', async t => {
  const { origin, requests } = await endpoint(t, matte, model);
  const opening = { x: 16, y: 12, width: 6, height: 6 };
  const provider = createComfyProvider(origin, { resolve: async () => ({ source, opening }) });
  const { variant, result } = await provider.runLayer(extract, signal);
  assert.ok(variant);
  assert.equal(variant.effects, undefined);
  assert.equal(variant.alpha[4 * 20 + 6], 0);
  assert.equal(variant.alpha[4 * 20 + 5], 255);
  const grid = { opening, columns: 1, rows: 1, symbols: ['bell'] };
  const frame = { crop: variant.crop, frame: result, grid };
  assert.deepEqual(assessFrame(frame).findings, []);
  result.rgba[(4 * 20 + 6) * 4 + 3] = 1;
  assert.equal(assessFrame(frame).findings[0]?.category, 'blocked-cell');
  opening.x = 9;
  await assert.rejects(provider.runLayer(extract, signal), { kind: 'failed' });
  assert.equal(requests.filter(r => r.pathname === '/prompt').length, 1);
});

test('expands only for Keep, handles continuous strokes and applies last mark at overlap', async t => {
  const size = { width: 30, height: 20 };
  const png = await sharp({ create: { ...size, channels: 3, background: '#000' } }).png().toBuffer();
  const { origin, uploads, submitted } = await endpoint(t, png, model);
  const prior = { maskId: 'old', sourceId: 'art', region, alpha: mask };
  const provider = createComfyProvider(origin, { resolve: async () => ({ source, prior }) });
  const input = { ...extract, workflow: selectLayerWorkflow('refine'),
    operation: { ...common, kind: 'refine', maskId: 'old', marks: [
      { mode: 'keep', radius: 2, points: [{ x: 1, y: 14 }, { x: 18, y: 14 }] },
      { mode: 'remove', radius: 1, points: [{ x: 16, y: 14 }, { x: 63, y: 14 }] },
    ] } };
  const { variant } = await provider.runLayer(input, signal);
  assert.ok(variant);
  assert.deepEqual(variant.crop.region, { ...region, x: 0, width: 30 });
  const packed = await sharp(await uploads[0]!.arrayBuffer()).removeAlpha().raw().toBuffer();
  const rgb = (x: number, y: number) => [...packed.subarray((y * 30 + x) * 3, (y * 30 + x) * 3 + 3)];
  assert.deepEqual(rgb(9, 6), [0, 255, 0]);
  assert.deepEqual(rgb(16, 6), [255, 0, 255]);
  assert.deepEqual(rgb(16, 10), [77, 0, 0]);
  const graph = (await submitted).prompt;
  assert.equal(graph['5']!.inputs.operation, 'add');
  assert.equal(graph['6']!.inputs.operation, 'subtract');
  await assert.rejects(provider.runLayer({ ...input, operation: { ...input.operation, maskId: 'wrong' } }, signal),
    { kind: 'failed' });
  prior.sourceId = 'other';
  await assert.rejects(provider.runLayer(input, signal), { kind: 'failed' });
});

test('regeneration uses the reference, prompt and seed and returns registered sprites', async t => {
  const png = await sharp({ create: { width: 512, height: 512, channels: 4, background: '#11885580' } }).png().toBuffer();
  const { origin, submitted } = await endpoint(t, png, model);
  const provider = createComfyProvider(origin, { resolve: async () => ({ source }) });
  const { variant, result } = await provider.runLayer({ ...extract, workflow: { id: 'flux-variant', version: 'v1' },
    seed: 42, operation: { ...common, region, kind: 'regenerate', prompt: 'gold rim' } }, signal);
  const { prompt } = await submitted;
  assert.equal(prompt['2']!.inputs.text, 'gold rim');
  assert.equal(prompt['6']!.inputs.seed, 42);
  assert.equal(prompt['5']!.class_type, 'VAEEncode');
  assert.ok(variant?.effects);
  assert.equal(variant.alpha[0], 128);
  assert.equal(result.rgba[3], 128);
  assert.equal(variant.effects.glow.length, result.rgba.length);
  assert.deepEqual(Array.from(variant.unmasked.subarray(0, 4)), [17, 136, 85, 255]);
  assert.deepEqual(result.dimensions, cropSize);
});

test('never sends a crop to a segmenter without local weights', async t => {
  const { origin, requests, fake } = await endpoint(t, matte, model);
  fake.weights = false;
  const provider = createComfyProvider(origin, { resolve: async () => ({ source }) });
  await assert.rejects(provider.runLayer(extract, signal), { kind: 'missing_dependency' });
  assert.ok(requests.every(r => r.pathname !== '/upload/image' && r.pathname !== '/prompt'));
});

test('invalid source, crop and mask bounds fail without uploading', async t => {
  const { origin, requests } = await endpoint(t, matte, model);
  const provider = createComfyProvider(origin, { resolve: async () => ({ source: source.subarray(4) }) });
  for (const operation of [extract.operation,
    { ...extract.operation, region: { ...region, x: 45 } },
    { ...extract.operation, path: 'foreign' }]) {
    await assert.rejects(provider.runLayer({ ...extract, operation }, signal), { kind: 'failed' });
  }
  assert.equal(requests.length, 0);
});

test('large LoadImage menus do not conceal capabilities', async t => {
  const { provider, fake } = await endpoint(t, matte, model);
  fake.fileCount = 12_000;
  assert.equal(await provider.probe(extract.workflow), 'ready');
  fake.missing = 'LoadImage';
  assert.equal(await provider.probe(extract.workflow), 'missing_dependency');
});

test('classifies pre-dispatch errors without implying an active prompt', async t => {
  for (const [uploadStatus, dropUpload, kind] of [[413, false, 'failed'], [500, false, 'unavailable'],
    [200, true, 'unavailable']] as const) {
    const { origin, requests, fake } = await endpoint(t, matte, model);
    Object.assign(fake, { uploadStatus, dropUpload });
    const provider = createComfyProvider(origin, { resolve: async () => ({ source }) });
    await assert.rejects(provider.runLayer(extract, signal), { kind });
    assert.equal(requests.some(r => r.pathname === '/prompt'), false);
  }
});

test('unexpected resolver failures wait without leaking details or dispatching', async t => {
  const { origin, requests } = await endpoint(t, matte, model);
  const provider = createComfyProvider(origin, { resolve: async () => { throw Error('private details'); } });
  await assert.rejects(provider.runLayer(extract, signal), { kind: 'unavailable', message: 'Layer source unavailable' });
  const invalid = createComfyProvider(origin, { resolve: async () => { throw new ProviderError('failed', 'Invalid file'); } });
  await assert.rejects(invalid.runLayer(extract, signal), { kind: 'failed' });
  await assert.rejects(createComfyProvider(origin).runLayer(extract, signal), { kind: 'failed' });
  assert.equal(requests.length, 0);
});

test('the worker retains variant evidence and a frame remains open after regeneration', async t => {
  const png = await sharp({ create: { width: 512, height: 512, channels: 4, background: '#118855ff' } }).png().toBuffer();
  for (const frame of [true, false]) {
    const { origin } = await endpoint(t, png, model);
    const opening = { x: 14, y: 12, width: 10, height: 10 };
    const provider = createComfyProvider(origin, { resolve: async () => frame ? { source, opening } : { source } });
    const input = { ...extract, workflow: { id: 'flux-variant', version: 'v2' },
      operation: { ...common, region, kind: 'regenerate', prompt: 'ornament' } };
    const rendered = await runOperation(provider, input, signal);
    const { layer, rgba } = rendered;
    assert.ok(layer?.variant);
    assert.ok(Number.isSafeInteger(layer.seed));
    assert.equal(layer.original.length, png.length);
    for (const invalid of [{ seed: undefined }, { variant: { ...layer.variant, alpha: new Uint8Array(1) } },
      { variant: { ...layer.variant, crop: { ...layer.variant.crop, region: { ...region, x: 2 } } } }]) {
      assert.equal(OperationResult.safeParse({ ...rendered, layer: { ...layer, ...invalid } }).success, false);
    }
    assert.deepEqual(layer.operation, input.operation);
    assert.equal(layer.processing, 'cutout-v4');
    assert.equal(layer.variant.unmasked.length, rgba.length);
    assert.deepEqual(layer.variant.crop.region, region);
    assert.equal(rgba[(4 * 20 + 4) * 4 + 3], frame ? 0 : 255);
    assert.equal(rgba[3], 255);
    assert.equal(Boolean(layer.variant.effects), !frame);
    assert.equal(layer.lighting, frame ? undefined : 'silhouette-v1');
    assert.equal(layer.lightingClearance, frame ? undefined : 'tight');
    const invalid = frame ? { opening: { ...opening, x: 25 } } : { variant: { ...layer.variant, effects: undefined } };
    assert.equal(OperationResult.safeParse({ ...rendered, layer: { ...layer, ...invalid } }).success, false);
    for (const patch of frame
      ? [{ lighting: 'silhouette-v1' }, { lightingClearance: 'clear' as const }]
      : [{ lighting: undefined }, { lightingClearance: undefined }]) {
      const malformed = { ...provider, run: async () => ({ ...rendered, layer: { ...layer, ...patch } }) };
      await assert.rejects(runOperation(malformed, input, signal), /Layer evidence mismatch/);
    }
    if (!frame) assert.equal(layer.variant.effects?.shadow.length, rgba.length);
  }
});

test('transient source failures wait without spending retries while invalid configuration terminates', async t => {
  for (const mode of ['busy', 'missing', 'mismatch', 'concept'] as const) {
    const { origin, requests } = await endpoint(t, matte, model);
    const provider = createComfyProvider(origin, mode === 'missing' ? {} : {
      resolve: async () => { throw Object.assign(Error('database is locked'), { errcode: 5 }); },
    });
    const root = mkdtempDisposableSync(join(tmpdir(), 'scenaria-layers-'));
    const db = openDatabase(join(root.path, 'queue.sqlite'));
    t.after(() => { db.close(); root.remove(); });
    db.migrate(queueMigrations);
    const job = db.write(tx => enqueue(tx, 'project', 'layers', {}));
    const handler: Handler = {
      input: () => ({
        workflow: mode === 'mismatch' || mode === 'concept' ? plate.workflow : extract.workflow,
        operation: mode === 'concept'
          ? { kind: 'concept', prompt: 'lake', dimensions, references: [] } : extract.operation,
      }),
      async prepare() { throw Error('Unexpected result'); },
      canPublish: () => false,
      publish() { throw Error('Unexpected publication'); },
    };
    for (let turn = 0; turn < 4; turn++) {
      await runTurn(db, provider, handler, { now: () => turn * 1_000_000 });
    }
    const saved = db.read(tx => getJob(tx, 'project', job.id))!;
    assert.equal(saved.state, mode === 'busy' ? 'waiting' : 'failed', mode);
    if (mode === 'busy') assert.equal(saved.retries, 0);
    assert.ok(requests.every(r => r.pathname !== '/upload/image' && r.pathname !== '/prompt'));
  }
});

test('a completed graph is submitted only once when local processing or evidence validation fails', async t => {
  for (const phase of ['processing', 'evidence']) {
    const { origin, requests } = await endpoint(t, matte, model);
    const provider = createComfyProvider(origin, { resolve: async () => ({ source }) });
    const fail = () => { throw Error('local failure'); };
    const mock = phase === 'processing'
      ? t.mock.method(sharp.prototype, 'blur', fail)
      : t.mock.method(OperationResult, 'safeParse', fail);
    try {
      await assert.rejects(provider.runLayer(extract, signal), { kind: 'failed' });
      assert.equal(requests.filter(r => r.pathname === '/prompt').length, 1);
    } finally {
      mock.mock.restore();
    }
  }
});

test('lighting clearance distinguishes padded and bottom-clipped props without changing their crop', async t => {
  for (const y of [9, 19]) {
    const pixels = new Uint8Array(400);
    pixels[0] = 1;
    pixels[y * 20 + 10] = 255;
    const png = await sharp(pixels, { raw: { ...cropSize, channels: 1 } }).png().toBuffer();
    const { origin } = await endpoint(t, png, model);
    const provider = createComfyProvider(origin, { resolve: async () => ({ source }) });
    const { layer, rgba } = await provider.run(extract, signal);
    assert.equal(layer?.lightingClearance, y === 9 ? 'clear' : 'tight');
    assert.equal(layer?.variant?.alpha[0], 1);
    assert.equal(rgba[3], 1);
    assert.deepEqual(layer?.variant?.crop.region, region);
    assert.equal(layer?.lighting, 'silhouette-v1');
  }
});

test('lighting clearance checks eight blur radii at all four crop edges', () => {
  const size = { width: 100, height: 80 }; // radius 2, margin 16
  const alpha = new Uint8Array(size.width * size.height);
  for (const d of [15, 16]) {
    for (const [x, y] of [[d, 40], [99 - d, 40], [50, d], [50, 79 - d]] as const) {
      alpha.fill(0);
      alpha[y * size.width + x] = 255;
      assert.equal(lightingClearance(alpha, size), d === 15 ? 'tight' : 'clear', String([x, y]));
    }
  }
});

test('negligible mask noise is ignored only for the clearance warning', () => {
  const size = { width: 40, height: 40 };
  const alpha = new Uint8Array(size.width * size.height);
  alpha[20 * size.width + 20] = 255;
  for (const coverage of [1, 7, 8]) {
    alpha[0] = coverage;
    assert.equal(lightingClearance(alpha, size), coverage < 8 ? 'clear' : 'tight');
    assert.equal(alpha[0], coverage);
  }
});

test('strokes sample pixel centers', async t => {
  const { origin, uploads } = await endpoint(t, matte, model);
  const prior = { maskId: 'old', sourceId: 'art', region, alpha: mask };
  const provider = createComfyProvider(origin, { resolve: async () => ({ source, prior }) });
  await provider.runLayer({ ...extract, workflow: selectLayerWorkflow('refine'),
    operation: { ...common, kind: 'refine', maskId: 'old', marks: [
      { mode: 'keep', radius: 0.4, points: [{ x: 10.5, y: 10.5 }] },
      { mode: 'remove', radius: 3, points: [{ x: 20.5, y: 20.5 }] },
    ] } }, signal);
  const data = await sharp(await uploads[0]!.arrayBuffer()).removeAlpha().raw().toBuffer();
  const at = (x: number, y: number, channel: number) => data[((y - 8) * 20 + x - 10) * 3 + channel];
  assert.equal(at(10, 10, 1), 255);
  assert.equal(at(17, 20, 2), 255);
  assert.equal(at(23, 20, 2), 255);
  assert.equal(at(24, 20, 2), 0);
});
