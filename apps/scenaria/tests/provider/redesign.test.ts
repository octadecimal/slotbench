import assert from 'node:assert/strict';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import sharp from 'sharp';
import { runTurn, type Handler } from '../../worker/runner.ts';
import { openDatabase } from '../../../../libs/scenaria/persistence/src/index.ts';
import { enqueue, getJob, queueMigrations } from '../../../../libs/scenaria/queue/index.ts';
import { designPrompt, matchesDesign } from '../../../../libs/scenaria/provider/design.ts';
import { createComfyProvider, selectLayerWorkflow, selectRepairWorkflow } from '../../../../libs/scenaria/provider/index.ts';
import { endpoint } from '../../../../libs/scenaria/provider/tests/endpoint.ts';

const checkpoint = 'flux1-dev-fp8.safetensors';
const controlNet = 'flux1-dev-controlnet-union-pro-2.0.safetensors';
const unet = 'flux1-dev-kontext_fp8_scaled.safetensors';
const control = { id: 'flux-control', version: 'v1' };
const kontext = { id: 'flux-kontext', version: 'v1' };
const dimensions = { width: 80, height: 64 };
const region = { x: 5, y: 4, width: 64, height: 37 };
const render = { width: 768, height: 448 };
const prompt = 'Paint a checkered pattern.';
const operation = { kind: 'regenerate', sourceId: 'tile', dimensions, region, prompt } as const;
const source = Buffer.alloc(dimensions.width * dimensions.height * 4, 255);
const prior = { sourceId: 'tile', region, maskId: 'coverage', alpha: Buffer.alloc(region.width * region.height) };
for (let y = 8; y < 28; y++) prior.alpha.fill(255, y * region.width + 8, y * region.width + 56);
const resolve = async () => ({ source, prior });
const signal = new AbortController().signal;
const pixels = Buffer.alloc(render.width * render.height * 4, Buffer.of(8, 40, 150, 0));
for (let y = 96; y < 336; y++) pixels.fill(Buffer.of(0, 0, 255, 255),
  4 * (y * render.width + 96), 4 * (y * render.width + 672));
const png = await sharp(pixels, { raw: { ...render, channels: 4 } }).png().toBuffer();

test('redesign families require explicit selection and upgrade independently', async t => {
  const { provider, requests } = await endpoint(t, png, checkpoint);
  for (const workflow of [control, kontext]) {
    const old = { ...workflow, version: 'v0' };
    assert.deepEqual(selectLayerWorkflow('regenerate', old), old);
    assert.deepEqual(selectLayerWorkflow('regenerate', old, 'latest'), workflow);
    assert.throws(() => selectLayerWorkflow('extract', workflow), { kind: 'failed' });
    assert.equal(await provider.probe(workflow), 'unknown_workflow');
  }
  assert.deepEqual(requests, []);
  assert.deepEqual(selectLayerWorkflow('regenerate'), { id: 'flux-variant', version: 'v4' });
  assert.deepEqual(selectRepairWorkflow(), { id: 'flux-variant', version: 'v1' });
  assert.deepEqual(selectLayerWorkflow('regenerate', { id: 'flux-artwork', version: 'v1' }, 'latest'),
    { id: 'flux-artwork', version: 'v2' });
});

for (const workflow of [control, kontext]) {
  const edges = workflow === control;
  test(workflow.id + ' sends the registered guide and retains family-specific evidence and RGB', async t => {
    const { origin, uploads, submitted, fake } = await endpoint(t, png, checkpoint);
    // Neither method requires the other method's files.
    fake.files.delete(edges ? 'diffusion_models' : 'controlnet');
    const provider = createComfyProvider(origin, { resolve, localRedesign: true });
    const input = { workflow, operation, requestId: 'sample', seed: 42 };
    const { result, provenance } = await provider.runLayer(input, signal);
    const { prompt: graph } = await submitted;
    const guide = await sharp(await uploads[0]!.arrayBuffer()).raw().toBuffer({ resolveWithObject: true });
    assert.equal(guide.info.width, render.width);
    assert.equal(guide.info.height, render.height);
    assert.deepEqual([...guide.data.subarray(0, 4)], [64, 64, 64, 255]);
    assert.equal(guide.data[(224 * 768 + 384) * 4], 255);
    const node = (class_type: string, inputs: object) => ({ class_type, inputs });
    assert.deepEqual(graph['1'], node('CheckpointLoaderSimple', { ckpt_name: checkpoint }));
    assert.deepEqual(graph['2'], node('CLIPTextEncode', { text: designPrompt(prompt), clip: ['1', 1] }));
    assert.deepEqual(graph['3'], node('FluxGuidance', { conditioning: ['2', 0], guidance: edges ? 4 : 2.5 }));
    assert.deepEqual(graph['4'], node('CLIPTextEncode', { text: '', clip: ['1', 1] }));
    assert.deepEqual(graph['5'], node('EmptySD3LatentImage', { ...render, batch_size: 1 }));
    assert.deepEqual(graph['6'], node('KSampler', {
      model: [edges ? '1' : '13', 0], latent_image: ['5', 0], positive: ['15', 0],
      negative: edges ? ['15', 1] : ['4', 0], seed: 42, steps: 20, cfg: 1,
      sampler_name: 'euler', scheduler: 'simple', denoise: 1,
    }));
    assert.deepEqual(graph['7'], node('VAEDecode', { samples: ['6', 0], vae: ['1', 2] }));
    assert.deepEqual(graph['9'], node('LoadImage', { image: uploads[0]!.name }));
    assert.equal(graph['10']!.class_type, 'BiRefNetRMBG');
    assert.deepEqual(graph['12'], node('JoinImageWithAlpha', { image: ['7', 0], alpha: ['11', 0] }));
    if (edges) {
      assert.deepEqual(graph['13'], node('ControlNetLoader', { control_net_name: controlNet }));
      assert.deepEqual(graph['14'], node('Canny', { image: ['9', 0], low_threshold: 0.1, high_threshold: 0.3 }));
      assert.deepEqual(graph['15'], node('ControlNetApplyAdvanced', {
        positive: ['3', 0], negative: ['4', 0], control_net: ['13', 0], image: ['14', 0],
        vae: ['1', 2], strength: 0.7, start_percent: 0, end_percent: 0.8,
      }));
    } else {
      assert.deepEqual(graph['13'], node('UNETLoader', { unet_name: unet, weight_dtype: 'default' }));
      assert.deepEqual(graph['14'], node('VAEEncode', { pixels: ['9', 0], vae: ['1', 2] }));
      assert.deepEqual(graph['15'], node('ReferenceLatent', { conditioning: ['3', 0], latent: ['14', 0] }));
    }
    const evidence = result.layer!;
    assert.deepEqual(evidence.render, render);
    assert.deepEqual(result.dimensions, { width: 64, height: 37 });
    assert.equal(result.model, edges ? checkpoint : unet);
    assert.equal(evidence.settings!.checkpoint, checkpoint);
    assert.equal(evidence.settings![edges ? 'controlNet' : 'unet'], edges ? controlNet : unet);
    assert.deepEqual(Array.from(evidence.variant!.unmasked.subarray(0, 4)), [8, 40, 150, 255]);
    assert.equal(evidence.variant!.alpha[0], 0);
    assert.ok(evidence.variant!.effects);
    for (const record of [provenance, evidence]) assert.ok(matchesDesign(record, workflow, prompt, prior.maskId));
    assert.equal(matchesDesign(evidence, workflow, prompt, 'other'), false);
    assert.equal(matchesDesign(evidence, edges ? kontext : control, prompt, prior.maskId), false);
    for (const change of [{ render: dimensions }, { segmenter: 'other' }, { processing: 'design-v2' }, { model: 'other' }]) {
      assert.equal(matchesDesign({ ...provenance, ...change }, workflow, prompt, prior.maskId), false);
    }
    for (const key of ['checkpoint', 'guidance', 'denoise', edges ? 'controlNet' : 'unet', edges ? 'strength' : 'weightDtype']) {
      const stale = { ...evidence, settings: { ...evidence.settings, [key]: 'other' } };
      assert.equal(matchesDesign(stale, workflow, prompt, prior.maskId), false, key);
    }
  });

  test(workflow.id + ' rejects mismatched output dimensions', async t => {
    const wrong = await sharp(png).resize(768, 432).png().toBuffer();
    const { origin } = await endpoint(t, wrong, checkpoint);
    const provider = createComfyProvider(origin, { resolve, localRedesign: true });
    await assert.rejects(provider.runLayer({ workflow, operation, requestId: 'sample' }, signal),
      { kind: 'failed', message: 'Unexpected workflow format or dimensions' });
  });
}

type Fake = Awaited<ReturnType<typeof endpoint>>['fake'];
async function queued(t: TestContext, workflow: typeof control, beforeRecheck?: (fake: Fake) => void) {
  const { origin, fake, requests, uploads } = await endpoint(t, png, checkpoint);
  const provider = createComfyProvider(origin, { localRedesign: true, resolve: async () => {
    beforeRecheck?.(fake);
    return resolve();
  } });
  const root = mkdtempDisposableSync(join(tmpdir(), 'redesign-'));
  const db = openDatabase(join(root.path, 'queue.sqlite'));
  t.after(() => { db.close(); root.remove(); });
  db.migrate(queueMigrations);
  const job = db.write(tx => enqueue(tx, 'project', 'redesign', {}));
  const handler: Handler = {
    input: () => ({ workflow, operation, seed: 42 }),
    async prepare() { return { kind: 'advance', progress: 1, checkpoint: {} }; },
    canPublish: () => true, publish: () => undefined,
  };
  const read = () => db.read(tx => getJob(tx, 'project', job.id))!;
  const turn = () => {
    const now = read().readyAt;
    return runTurn(db, provider, handler, { now: () => now });
  };
  return { fake, uploads, read, turn, submissions: () => requests.filter(r => r.pathname === '/prompt').length };
}

const missing: [typeof control, (fake: Fake) => void][] = [
  [control, f => { f.missing = 'Canny'; }],
  [control, f => { f.menus.control_net_name = []; }],
  [control, f => { f.files.set('controlnet', []); }],
  [control, f => { f.notFound = '/object_info/ControlNetApplyAdvanced'; }],
  [control, f => { f.weights = false; }],
  [kontext, f => { f.models = []; }],
  [kontext, f => { f.files.set('checkpoints', []); }],
  [kontext, f => { f.menus.unet_name = []; }],
  [kontext, f => { f.menus.weight_dtype = []; }],
  [kontext, f => { f.notFound = '/models/diffusion_models'; }],
  [kontext, f => { f.missing = 'ReferenceLatent'; }],
];
for (const recheck of [false, true]) {
  test('missing nodes, menus and files block without uploading during ' + (recheck ? 'recheck' : 'probe'), async t => {
    for (const [workflow, remove] of missing) {
      const queue = await queued(t, workflow, recheck ? remove : undefined);
      if (!recheck) remove(queue.fake);
      await queue.turn();
      assert.equal(queue.read().state, 'blocked');
      assert.equal(queue.read().blockedReason, 'missing_dependency');
      assert.equal(queue.uploads.length, 0);
      assert.equal(queue.submissions(), 0);
    }
  });
}

test('transient recheck failure waits and recovers without spending a retry', async t => {
  let offline = true;
  const queue = await queued(t, kontext, f => { if (offline) f.probeStatus = 503; });
  await queue.turn();
  assert.equal(queue.read().state, 'waiting');
  assert.equal(queue.uploads.length, 0);
  assert.equal(queue.submissions(), 0);
  offline = false;
  queue.fake.probeStatus = 200;
  await queue.turn();
  assert.equal(queue.read().state, 'completed');
  assert.equal(queue.read().retries, 0);
  assert.equal(queue.submissions(), 1);
});

test('a lost submission reply stays interrupted', async t => {
  const queue = await queued(t, control);
  queue.fake.drop = true;
  await queue.turn();
  assert.equal(queue.read().state, 'interrupted');
  assert.equal(await queue.turn(), false);
  assert.equal(queue.submissions(), 1);
});
