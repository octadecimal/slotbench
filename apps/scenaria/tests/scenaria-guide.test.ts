import assert from 'node:assert/strict';
import { mkdtempDisposableSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import 'tsx/esm';
import { conceptGuideSpec, type Graph } from '../../../libs/scenaria/provider/workflows.ts';
import * as stages from '../../../libs/scenaria/splits/stages.ts';
import * as assembly from '../../../libs/scenaria/concept-layers/assembly.ts';
import * as provider from '../../../libs/scenaria/provider/layers.ts';
import * as directions from '../worker/directions.ts';
import { checkedPicture, compareParked, loadParked } from '../tools/scenaria-guide-parked.ts';
import info from './fixtures/comfy-object-info.json' with { type: 'json' };
import { paintSplit, splitScene as scene } from './split-model.ts';
import { trialHost, type Paint, type Painting } from './trial-host.ts';

const { runGuide } = await import('../tools/scenaria-guide.ts');
const conceptSize = { width: conceptGuideSpec.width, height: conceptGuideSpec.height };
const controlNet = 'flux1-dev-controlnet-union-pro-2.0.safetensors';
const keys: Record<string, readonly number[]> = { 'bright green': [0, 255, 0], 'bright magenta': [255, 0, 255], 'bright blue': [0, 80, 255], 'bright yellow': [255, 240, 0] };

type Box = typeof scene.inner;
const within = (x: number, y: number, [left, top, right, bottom]: Box) => x >= left && x < right && y >= top && y < bottom;
const objectAt = (x: number, y: number) => scene.objects.findIndex(({ box }) => within(x, y, box));
const whole = (x: number, y: number) => scene.objects[objectAt(x, y)]?.color ?? scene.framed(x, y);

const textOf = (graph: Graph) => Object.values(graph).filter(node => node.class_type === 'CLIPTextEncode').map(node => String(node.inputs.text)).join('');
const seedOf = (graph: Graph) => Object.values(graph).flatMap(({ inputs }) => inputs.seed ?? inputs.noise_seed ?? [])[0];
const isControlNet = (graph: Graph) => Object.values(graph).some(node => node.class_type === 'ControlNetLoader');

const repaint = ({ size: of, rgba }: Painting, at: (x: number, y: number, given: Uint8Array) => readonly number[] | undefined): Painting => ({
  size: of,
  rgba: paintSplit(of, (x, y) => {
    const i = (Math.floor(y * of.height) * of.width + Math.floor(x * of.width)) * 4;
    const given = rgba.subarray(i, i + 4);
    return [...at(x, y, given) ?? given.subarray(0, 3)];
  }),
});

const perfect: Paint = (graph, input) => {
  const text = textOf(graph);
  if (JSON.stringify(graph).includes('EmptyQwenImageLayeredLatentImage')) {
    const of = { width: 768, height: 448 };
    const piece = (at: (x: number, y: number) => readonly number[] | undefined) => paintSplit(of, (x, y) => [...at(x, y) ?? [0, 0, 0], at(x, y) ? 255 : 12]);
    return [
      paintSplit(of, whole),
      paintSplit(of, scene.scenery),
      piece((x, y) => within(x, y, scene.outer) && !within(x, y, scene.inner) ? scene.rail : undefined),
      piece((x, y) => scene.objects[objectAt(x, y)]?.color),
    ].map(rgba => ({ size: of, rgba }));
  }
  if (!input || isControlNet(graph)) return [{ size: conceptSize, rgba: paintSplit(conceptSize, whole) }];
  const color = /one flat solid (.+?) color/.exec(text)?.[1];
  const side = ['left', 'right'].findIndex(name => text.includes(` on the ${name},`));
  return [repaint(input, (x, y, given) => color ? within(x, y, scene.inner) ? keys[color] : undefined
    : side >= 0 ? objectAt(x, y) === side ? scene.framed(x, y) : undefined
      : text.startsWith('Remove ') ? within(x, y, scene.outer) ? scene.scenery(x, y) : undefined
        : given[3] ? undefined : scene.scenery(x, y))];
};

function installed(withControlNet = true) {
  const nodes = {
    ...structuredClone(info),
    ControlNetLoader: { input: { required: { control_net_name: [withControlNet ? [controlNet] : []] } }, output: ['CONTROL_NET'] },
    Canny: { input: { required: { image: ['IMAGE'], low_threshold: ['FLOAT'], high_threshold: ['FLOAT'] } }, output: ['IMAGE'] },
    ControlNetApplyAdvanced: { input: { required: { positive: ['CONDITIONING'], negative: ['CONDITIONING'], control_net: ['CONTROL_NET'], image: ['IMAGE'], vae: ['VAE'], strength: ['FLOAT'], start_percent: ['FLOAT'], end_percent: ['FLOAT'] } }, output: ['CONDITIONING', 'CONDITIONING'] },
  };

  return nodes;
}

void test('local API submits the fixed guide matrix once across restart, then runs the selected splits and one retry', async t => {
  const out = mkdtempDisposableSync(join(tmpdir(), 'scenaria-guide-'));
  t.after(() => out.remove());
  const games = [
    { id: 'amber', text: 'A flat amber test clearing. A small teal robot on the left, a red cube on the right.' },
    { id: 'pearl', text: 'A flat pearl test courtyard. A small orange cone on the left, a blue cylinder on the right.' },
    { id: 'violet', text: 'A flat violet test room. A small green disk on the left, a gold prism on the right.' },
    { id: 'pond', text: 'A flat blue test pool with small white blocks on both sides.' },
  ].map((game, n) => ({ ...game, pond: n === 3, seeds: [1, 2, 3].map(value => n * 10 + value) }));
  const raw = JSON.stringify({ games, splitSeeds: [111, 112] });
  let fail = false;
  const host = await trialHost(installed(), (graph, input) => {
    if (fail && seedOf(graph) === 111) { fail = false; throw new Error('Synthetic execution failure'); }
    return perfect(graph, input);
  }, {
    checkpoints: ['flux1-dev-fp8.safetensors'], controlnet: [controlNet],
    diffusion_models: ['flux1-dev-kontext_fp8_scaled.safetensors', 'qwen_image_layered_fp8mixed.safetensors'],
    text_encoders: ['qwen_2.5_vl_7b_fp8_scaled.safetensors'], vae: ['qwen_image_layered_vae.safetensors'],
  });
  t.mock.method(globalThis, 'fetch', host.fetch);
  const { checks } = await runGuide(raw, out.path, host.origin, undefined, { check: true });
  assert.ok(checks?.every(check => check.status === 'ready'), JSON.stringify(checks));
  assert.equal(host.state.graphs.length, 0);
  const stop = new Error('Stop the in-process app halfway');
  await assert.rejects(runGuide(raw, out.path, host.origin, undefined, { stop(n) { if (n === 18) throw stop; } }), stop);
  assert.equal(host.state.graphs.length, 18);
  await runGuide(raw, out.path, host.origin);
  const graphSeeds = host.state.graphs.map(seedOf);
  assert.deepEqual(graphSeeds, games.flatMap(game => game.seeds.flatMap(seed => [seed, seed, seed])));
  const guided = host.state.graphs.filter(isControlNet);
  assert.equal(guided.length, 24);
  assert.equal((await readdir(out.path)).filter(name => name.includes('-v')).length, 36);

  const selection = { version: 'v3', games: {
    amber: { selected: 2, rejected: [{ seed: 1, reason: 'Synthetic missing side piece' }] },
    pearl: { selected: 11, rejected: [] }, violet: { selected: 21, rejected: [] },
  }, manual: { 'violet-one-pass': 'Synthetic visual failure' } };
  fail = true;
  await runGuide(raw, out.path, host.origin, selection);
  const after = host.state.graphs.length;
  assert.ok(after > 36);
  assert.equal(fail, false);
  const first = await readFile(join(out.path, 'amber-v3-2-combined-0', 'result.json'), 'utf8');
  assert.ok(first.includes('"state": "blocked"') && first.includes('The image model didn’t return pictures that can be used.'));
  assert.match(await readFile(join(out.path, 'amber-v3-2-combined-1', 'result.json'), 'utf8'), /"seed": 112/);
  assert.ok(host.state.graphs.slice(36).some(graph => seedOf(graph) === 112));
  await runGuide(raw, out.path, host.origin, selection);
  assert.equal(host.state.graphs.length, after);
  const page = await readFile(join(out.path, 'index.html'), 'utf8');
  assert.match(page, /Synthetic missing side piece/);
  assert.match(page, /reassembled\.png/);
  assert.match(page, /Synthetic visual failure/);
  assert.equal((await readdir(out.path)).filter(name => /v3-\d+-(combined|one-pass|step-by-step)-0$/.test(name)).length, 9);
  const offline = process.env.SCENARIA_GUIDE_VERIFY_PARKED === '1' ? await loadParked() : { stages, assembly, provider, directions };
  await compareParked(out.path, offline);
  assert.equal(host.state.graphs.length, after);
  const replayed = await readFile(join(out.path, 'index.html'), 'utf8');
  assert.match(replayed, /Parked stages completed with the saved pictures/);
  await assert.rejects(checkedPicture(join(out.path, 'amber-v3-2'), { file: 'concept.png', sha256: '0'.repeat(64) }), /Checksum mismatch/);
});
