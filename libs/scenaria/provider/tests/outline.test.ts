import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import type { ShapeDrawing, ShapeOp } from '../../contracts/index.ts';
import { matchesDesign } from '../design.ts';
import { createComfyProvider, selectLayerWorkflow } from '../index.ts';
import { prepareLayer } from '../layers.ts';
import { endpoint } from './endpoint.ts';

const checkpoint = 'flux1-dev-fp8.safetensors';
const controlNet = 'flux1-dev-controlnet-union-pro-2.0.safetensors';
const workflow = { id: 'flux-outline', version: 'v1' };
const dimensions = { width: 200, height: 160 };
const room = { x: 20, y: 10, width: 128, height: 96 };
const crop = { x: 52, y: 42, width: 64, height: 48 };
const render = { width: 768, height: 576 };
const prompt = 'Widen the base.';
const stretch: ShapeOp & { tool: 'stretch' } = { tool: 'stretch', box: { x: 52, y: 74, width: 64, height: 16 }, width: 96 };
const leaf: ShapeOp = { tool: 'brush', color: '#208040', size: 8, points: [{ x: 84, y: 42 }, { x: 96, y: 26 }] };
const request = (drawing?: ShapeDrawing) => ({
  kind: 'regenerate', sourceId: 'tile', dimensions, region: room, prompt, ...(drawing && { drawing }),
}) as const;

// A red prop on white, with room on every side.
const source = Buffer.alloc(dimensions.width * dimensions.height * 4, 255);
for (let y = crop.y; y < crop.y + crop.height; y++) {
  source.fill(Buffer.of(200, 30, 30, 255), 4 * (y * dimensions.width + crop.x), 4 * (y * dimensions.width + crop.x + crop.width));
}
const prior = { sourceId: 'tile', region: crop, maskId: 'coverage', alpha: Buffer.alloc(crop.width * crop.height, 255) };
const resolve = async () => ({ source, prior: { ...prior, alpha: Uint8Array.from(prior.alpha) } });
const signal = new AbortController().signal;
const pixels = Buffer.alloc(render.width * render.height * 4, Buffer.of(8, 40, 150, 0));
for (let y = 96; y < 480; y++) pixels.fill(Buffer.of(0, 0, 255, 255), 4 * (y * render.width + 96), 4 * (y * render.width + 672));
const png = await sharp(pixels, { raw: { ...render, channels: 4 } }).png().toBuffer();

test('the redrawn outline is its own family and never a default', async t => {
  const { provider, requests, origin } = await endpoint(t, png, checkpoint);
  assert.deepEqual(selectLayerWorkflow('regenerate', workflow), workflow);
  assert.deepEqual(selectLayerWorkflow('regenerate', workflow, 'latest'), workflow);
  assert.deepEqual(selectLayerWorkflow('regenerate'), { id: 'flux-variant', version: 'v4' });
  assert.throws(() => selectLayerWorkflow('refine', workflow), { kind: 'failed' });
  // Without the local grant the family stays unknown, and nothing is asked of the endpoint.
  assert.equal(await provider.probe(workflow), 'unknown_workflow');
  assert.deepEqual(requests, []);
  assert.equal(await createComfyProvider(origin, { resolve, localRedesign: true }).probe(workflow), 'ready');
});

for (const [name, ops, denoise] of [['a stretch', [stretch], 0.74], ['a brush stroke', [stretch, leaf], 0.8]] as [string, ShapeOp[], number][]) {
  test(name + ' paints from the altered picture at its tested denoise', async t => {
    const { origin, uploads, submitted } = await endpoint(t, png, checkpoint);
    const provider = createComfyProvider(origin, { resolve, localRedesign: true });
    const drawing = { room, ops: [...ops] };
    const { result, provenance } = await provider.runLayer(
      { workflow, operation: request(drawing), requestId: 'sample', seed: 42 }, signal);
    const { prompt: graph } = await submitted;
    const node = (class_type: string, inputs: object) => ({ class_type, inputs });
    // The picture is the starting point, the edge source and, with its mask, the reference.
    assert.deepEqual(graph['5'], node('VAEEncode', { pixels: ['9', 0], vae: ['1', 2] }));
    assert.deepEqual(graph['9'], node('LoadImage', { image: uploads[0]!.name }));
    assert.deepEqual(graph['13'], node('ControlNetLoader', { control_net_name: controlNet }));
    assert.deepEqual(graph['14'], node('Canny', { image: ['9', 0], low_threshold: 0.1, high_threshold: 0.3 }));
    assert.equal(graph['6']!.inputs.denoise, denoise);
    assert.deepEqual(graph['6']!.inputs.latent_image, ['5', 0]);
    assert.equal(graph['6']!.inputs.seed, 42);

    const guide = await sharp(await uploads[0]!.arrayBuffer()).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([guide.info.width, guide.info.height], [render.width, render.height]);
    const at = (x: number, y: number) => {
      const i = 4 * (Math.round((y - room.y + 0.5) * 6) * render.width + Math.round((x - room.x + 0.5) * 6));
      return [...guide.data.subarray(i, i + 3)];
    };
    const red = ([r, g, b]: number[]) => r! > 150 && g! < 90 && b! < 90;
    // The stretched base reaches past the old outline; the body above it stays where it was.
    assert.ok(red(at(42, 82)), 'stretched base');
    assert.ok(red(at(126, 82)), 'stretched base');
    assert.ok(!red(at(42, 60)), 'unchanged body');
    assert.ok(red(at(60, 60)), 'unchanged body');
    const green = at(93, 30);
    assert.equal(green[1]! > green[0]! && green[1]! > green[2]!, ops.length > 1, 'brushed leaf');

    const evidence = result.layer!;
    assert.deepEqual(evidence.render, render);
    assert.deepEqual(result.dimensions, { width: room.width, height: room.height });
    assert.equal(evidence.settings!.denoise, denoise);
    assert.equal(evidence.settings!.controlNet, controlNet);
    for (const record of [provenance, evidence]) assert.ok(matchesDesign(record, workflow, prompt, prior.maskId));
    assert.equal(matchesDesign(evidence, { id: 'flux-control', version: 'v1' }, prompt, prior.maskId), false);
    assert.equal(matchesDesign({ ...evidence, settings: { ...evidence.settings, denoise: denoise === 0.8 ? 0.74 : 0.8 } },
      workflow, prompt, prior.maskId), false);
    const { drawing: _, ...plain } = (provenance as { operation: Record<string, unknown> }).operation;
    assert.equal(matchesDesign({ ...provenance, operation: plain }, workflow, prompt, prior.maskId), false);
  });
}

test('a drawing belongs to the redrawn outline and to its room', async t => {
  const { origin, uploads } = await endpoint(t, png, checkpoint);
  const provider = createComfyProvider(origin, { resolve, localRedesign: true });
  const run = (id: string, operation: object) => provider.runLayer(
    { workflow: { id, version: 'v1' }, operation, requestId: 'sample' } as never, signal);
  await assert.rejects(run('flux-outline', request()), { kind: 'failed' });
  await assert.rejects(run('flux-control', request({ room, ops: [stretch] })), { kind: 'failed' });
  // The prop must have room inside the picture it is painted in.
  const tight = { x: 44, y: 34, width: 80, height: 64 };
  await assert.rejects(run('flux-outline', { ...request({ room: tight, ops: [{ ...stretch, width: 70 }] }), region: tight }),
    { kind: 'failed', message: 'The prop has no room for a shape change' });
  const points = Array.from({ length: 24 }, (_, i) => ({ x: 54 + (i % 6) * 12, y: 46 + Math.floor(i / 6) * 13 }));
  const erase: ShapeOp = { tool: 'erase', size: 30, points };
  await assert.rejects(run('flux-outline', request({ room, ops: [erase] })),
    { kind: 'failed', message: 'The drawing erased the prop' });
  assert.equal(uploads.length, 0);
});

// Resizing an opaque picture can round its alpha to 254 at these sizes. The result's
// hidden pixels must stay fully opaque, or the worker rejects a good painting.
for (const [width, height] of [[193, 165], [165, 193], [151, 214], [214, 151], [193, 207], [207, 193], [128, 96]] as const) {
  test(`a painted ${width} by ${height} room keeps every hidden pixel opaque`, async () => {
    const size = { width: width + 40, height: height + 40 };
    const area = { x: 20, y: 20, width, height };
    const prop = { x: 50, y: 50, width: width - 60, height: height - 60 };
    const picture = Buffer.alloc(size.width * size.height * 4, 255);
    for (let y = prop.y; y < prop.y + prop.height; y++) {
      picture.fill(Buffer.of(200, 30, 30, 255), 4 * (y * size.width + prop.x), 4 * (y * size.width + prop.x + prop.width));
    }
    const widen: ShapeOp = { tool: 'stretch', box: { ...prop, y: prop.y + prop.height - 16, height: 16 }, width: prop.width + 20 };
    const job = await prepareLayer({ workflow, requestId: 'sample', seed: 42, operation: {
      kind: 'regenerate', sourceId: 'tile', dimensions: size, region: area, prompt, drawing: { room: area, ops: [widen] } } },
    'proof', async () => ({ source: picture,
      prior: { sourceId: 'tile', region: prop, maskId: 'coverage', alpha: new Uint8Array(prop.width * prop.height).fill(255) } }), signal);
    const decoded = Buffer.alloc(job.size.width * job.size.height * 4, Buffer.of(8, 40, 150, 0));
    for (let y = Math.round(job.size.height / 4); y < job.size.height; y++) {
      decoded.fill(Buffer.of(200, 30, 30, 255), 4 * (y * job.size.width + Math.round(job.size.width / 4)),
        4 * (y * job.size.width + Math.round(job.size.width * 3 / 4)));
    }
    const { variant } = await job.finish(new Uint8Array(decoded));
    assert.ok(variant);
    assert.equal(variant.unmasked.length, width * height * 4);
    assert.equal(variant.unmasked.filter((value, i) => i % 4 === 3 && value !== 255).length, 0);
  });
}
