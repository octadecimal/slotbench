import assert from 'node:assert/strict';
import { mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { cp, mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { z } from 'zod';
import 'tsx/esm';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { conceptGuideSpec, type Graph } from '../../../libs/scenaria/provider/workflows.ts';
import { claimNext } from '../../../libs/scenaria/queue/index.ts';
import * as stages from '../../../libs/scenaria/splits/stages.ts';
import * as assembly from '../../../libs/scenaria/concept-layers/assembly.ts';
import * as provider from '../../../libs/scenaria/provider/layers.ts';
import * as directions from '../worker/directions.ts';
import { checkedPicture, compareParked, loadParked } from '../tools/scenaria-guide-parked.ts';
import { writeGuidePage } from '../tools/scenaria-guide-report.ts';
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
const conceptPicture = { size: conceptSize, rgba: paintSplit(conceptSize, whole) };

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
  if (!input || isControlNet(graph)) return [conceptPicture];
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

void test('the guide report shows a resumed job after its second dependency block', async t => {
  const out = mkdtempDisposableSync(join(tmpdir(), 'scenaria-guide-report-'));
  t.after(() => out.remove());
  const id = 'amber-v3-1';
  const folder = join(out.path, id);
  await mkdir(folder);
  await writeFile(join(folder, 'result.json'), JSON.stringify({
    id, game: 'amber', version: 'v3', seed: 1, missing: true,
    job: { id: 'job-1', requestId: id, state: 'blocked', progress: 0, pauseRequested: false, attempt: 1, warning: null, result: null },
    recovered: { through: 10, reason: 'missing_dependency' },
    priorBlockMessages: ['First dependency block'], messages: ['Second dependency block'],
  }));
  const checkpoint = join(folder, 'dependency-recovery.json');
  const report = join(out.path, 'index.html');
  await writeFile(checkpoint, JSON.stringify({ through: 10, reason: 'missing_dependency' }));
  await writeGuidePage(out.path);
  assert.match(await readFile(report, 'utf8'), /seed 1 · blocked/);

  await writeFile(checkpoint, JSON.stringify({ through: 20, reason: 'missing_dependency' }));
  await writeGuidePage(out.path);
  const html = await readFile(report, 'utf8');
  assert.match(html, /seed 1 · Resumed, result pending/);
  assert.doesNotMatch(html, /seed 1 · blocked/);
  assert.match(html, /<details>[^]*First dependency block[^]*Second dependency block[^]*<\/details>/);
});

void test('local API submits the fixed guide matrix once across restart, then runs the selected splits and one retry', async t => {
  const out = mkdtempDisposableSync(join(tmpdir(), 'scenaria-guide-'));
  t.after(() => out.remove());
  const stopFile = join(out.path, 'STOP');
  const games = [
    { id: 'amber', text: 'A flat amber test clearing. A small teal robot on the left, a red cube on the right.' },
    { id: 'pearl', text: 'A flat pearl test courtyard. A small orange cone on the left, a blue cylinder on the right.' },
    { id: 'violet', text: 'A flat violet test room. A small green disk on the left, a gold prism on the right.' },
    { id: 'pond', text: 'A flat blue test pool with small white blocks on both sides.' },
  ].map((game, n) => ({ ...game, pond: n === 3, seeds: [1, 2, 3].map(value => n * 10 + value) }));
  const raw = JSON.stringify({ games, splitSeeds: [111, 112] });
  let fail = false;
  const inventory = {
    checkpoints: ['flux1-dev-fp8.safetensors'], controlnet: [controlNet],
    diffusion_models: ['flux1-dev-kontext_fp8_scaled.safetensors', 'qwen_image_layered_fp8mixed.safetensors'],
    text_encoders: ['qwen_2.5_vl_7b_fp8_scaled.safetensors'], vae: ['qwen_image_layered_vae.safetensors'],
  };
  let stopAfterPicture = 19;
  const host = await trialHost(installed(), (graph, input) => {
    if (fail && seedOf(graph) === 111) { fail = false; throw new Error('Synthetic execution failure'); }
    if (host.state.graphs.length === stopAfterPicture) writeFileSync(stopFile, '');
    return perfect(graph, input);
  }, inventory);
  const graphCount = () => host.state.graphs.length;
  let loseReply = false;
  let offlineOnce = false;
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, init?: RequestInit) => {
    if (offlineOnce) {
      offlineOnce = false;
      throw new Error('Synthetic pre-dispatch outage');
    }
    const response = await host.fetch(url, init);
    if (loseReply && new URL(url instanceof Request ? url.url : url).pathname === '/prompt') {
      loseReply = false;
      throw new Error('Synthetic lost dispatch reply');
    }
    return response;
  });
  const { checks } = await runGuide(raw, out.path, host.origin, undefined, { check: true });
  assert.ok(checks?.every(check => check.status === 'ready'), JSON.stringify(checks));
  const missingOutput = join(out.path, 'missing-extension');
  await assert.rejects(runGuide(raw, missingOutput, host.origin, undefined, { extendV5: true }), /existing completed comparison/);
  await assert.rejects(readdir(missingOutput), { code: 'ENOENT' });
  await assert.rejects(runGuide(raw, out.path, host.origin, undefined, { extendV5: true }), /existing completed comparison/);
  assert.deepEqual(await readdir(out.path), []);
  await assert.rejects(runGuide(raw, out.path, host.origin, { version: 'v5', games: {} }, { extendV5: true }),
    new Error('Extend the concept comparison before supplying a split selection'));
  assert.equal(host.state.graphs.length, 0);
  const stop = new Error('Stop the in-process app halfway');
  inventory.controlnet = [];
  const v5Check = await runGuide(raw, out.path, host.origin, undefined, { check: true, extendV5: true });
  assert.equal(v5Check.checks?.length, 1);
  assert.deepEqual(v5Check.checks?.[0]?.workflow, { id: 'flux-concept', version: 'v5' });
  assert.equal(v5Check.checks?.[0]?.status, 'missing_dependency');
  assert.deepEqual(v5Check.checks?.[0]?.missingFiles, [controlNet]);
  assert.equal(host.state.graphs.length, 0);
  assert.deepEqual(await readdir(out.path), []);
  offlineOnce = true;
  await assert.rejects(runGuide(raw, out.path, host.origin), /concept dependency is missing.*amber-v3-1/);
  assert.match(await readFile(join(out.path, 'index.html'), 'utf8'), /controlnet-union/);
  assert.equal(host.state.graphs.length, 1);
  await assert.rejects(runGuide(raw, out.path, host.origin, undefined, { extendV5: true }), /Complete all 36 baseline concepts/);
  assert.equal(host.state.graphs.length, 1);
  inventory.controlnet = [controlNet];
  loseReply = true;
  await assert.rejects(runGuide(raw, out.path, host.origin), /recovery for amber-v3-1 at attempt 1/);
  await assert.rejects(runGuide(raw, out.path, host.origin), /recovery for amber-v3-1 at attempt 1/);
  assert.equal(host.state.graphs.length, 2);
  assert.equal((await runGuide(raw, out.path, host.origin, undefined, {
    recovery: { requestId: 'amber-v3-1', attempt: 1 },
  })).stopped, true);
  assert.equal(host.state.graphs.length, 19);
  const saved = (await readdir(out.path)).filter(name => name.includes('-v'));
  assert.equal(saved.length, 18);
  await readFile(join(out.path, 'pearl-v4-13', 'result.json'));
  assert.equal((await runGuide(raw, out.path, host.origin)).stopped, true);
  assert.equal(host.state.graphs.length, 19);
  await unlink(stopFile);
  await runGuide(raw, out.path, host.origin);
  const graphs = host.state.graphs.filter((_, i) => i !== 1);
  const graphSeeds = graphs.map(seedOf);
  assert.deepEqual(graphSeeds, games.flatMap(game => game.seeds.flatMap(seed => [seed, seed, seed])));
  const guided = graphs.filter(isControlNet);
  assert.equal(guided.length, 24);
  assert.equal((await readdir(out.path)).filter(name => name.includes('-v')).length, 36);

  const selection = { version: 'v3', games: {
    amber: { selected: 2, rejected: [{ seed: 1, reason: 'Synthetic missing side piece' }] },
    pearl: { selected: 11, rejected: [] }, violet: { selected: 21, rejected: [] },
  }, manual: {
    'amber-one-pass': { reason: 'Synthetic split layer failure', stage: 'split' },
    'violet-one-pass': 'Synthetic visual failure',
  } };
  inventory.controlnet = [];
  const splitCheck = await runGuide(raw, out.path, host.origin, selection, { check: true });
  assert.ok(splitCheck.checks?.every(check => check.status === 'ready' && check.workflow.id !== 'flux-concept'));
  const diffusion = inventory.diffusion_models;
  await assert.rejects(runGuide(raw, out.path, host.origin, selection, {
    afterTurn() { inventory.diffusion_models = []; },
  }), /split dependency is missing.*amber-v3-2-combined-0/);
  assert.equal(host.state.graphs.length, 37);
  inventory.diffusion_models = [];
  const missing = await runGuide(raw, out.path, host.origin, selection, { check: true });
  assert.ok(missing.checks?.some(item => item.status === 'missing_dependency'));
  inventory.diffusion_models = diffusion;
  fail = true;
  stopAfterPicture = 39;
  assert.equal((await runGuide(raw, out.path, host.origin, selection)).stopped, true);
  assert.equal(host.state.graphs.length, 39);
  await readFile(join(out.path, 'amber-v3-2-combined-1', 'stage-00', 'evidence.json'));
  await unlink(stopFile);
  await assert.rejects(runGuide(raw, out.path, host.origin, selection, { stop(n) { if (n === 4) throw stop; } }), stop);
  let recovery: { requestId: string; attempt: number } | undefined;
  await assert.rejects(runGuide(raw, out.path, host.origin, selection, { afterTurn() {
    const db = openDatabase(join(out.path, 'scenaria.sqlite'));
    try {
      const claim = db.write(tx => claimNext(tx, Date.now()));
      if (!claim) return;
      recovery = { requestId: claim.requestId, attempt: claim.attempt };
      throw stop;
    } finally { db.close(); }
  } }), stop);
  assert.ok(recovery);
  const beforeRecovery = host.state.graphs.length;
  await assert.rejects(runGuide(raw, out.path, host.origin, selection), /Scenaria needs recovery/);
  assert.equal(host.state.graphs.length, beforeRecovery);
  await runGuide(raw, out.path, host.origin, selection, { recovery });
  const after = graphCount();
  assert.ok(after > 36);
  assert.equal(fail, false);
  const first = await readFile(join(out.path, 'amber-v3-2-combined-0', 'result.json'), 'utf8');
  assert.ok(first.includes('"state": "blocked"') && first.includes('The image model didn’t return pictures that can be used.'));
  const resumed = join(out.path, 'amber-v3-2-combined-1');
  assert.match(await readFile(join(resumed, 'result.json'), 'utf8'), /"seed": 112/);
  const modelStages = await Promise.all((await readdir(resumed)).filter(name => /^stage-\d+$/.test(name))
    .map(async name => readFile(join(resumed, name, 'evidence.json'), 'utf8')));
  assert.equal(modelStages.filter(contents => contents.includes('"kind": "splitImage"')).length, 1);
  assert.ok(host.state.graphs.slice(36).some(graph => seedOf(graph) === 112));
  const updated = { ...selection, manual: { ...selection.manual, 'violet-one-pass': 'Updated synthetic visual failure' } };
  await runGuide(raw, out.path, host.origin, updated);
  assert.equal(host.state.graphs.length, after);
  const page = await readFile(join(out.path, 'index.html'), 'utf8');
  assert.match(page, /Synthetic missing side piece/);
  assert.match(page, /reassembled\.png/);
  assert.equal(page.match(/Manual failure · Updated synthetic visual failure/g)?.length, 1);
  assert.ok(!page.includes('Manual failure · Synthetic visual failure'));
  const recoveredSplit = z.object({ recovered: z.unknown(), job: z.object({ attempt: z.number() }),
    messages: z.array(z.string()), priorBlockMessages: z.array(z.string()) }).parse(JSON.parse(first));
  assert.ok(recoveredSplit.recovered);
  assert.equal(recoveredSplit.job.attempt, 1);
  assert.ok(recoveredSplit.priorBlockMessages.some(message => message.includes('Needs ')));
  assert.ok(!recoveredSplit.messages.some(message => message.includes('Needs ')));
  assert.match(page, /Shared failure at split · seed 111 · combined, one-pass/);
  assert.equal((await readdir(out.path)).filter(name => /v3-\d+-(combined|one-pass|step-by-step)-0$/.test(name)).length, 9);
  const realParked = process.env.SCENARIA_GUIDE_VERIFY_PARKED === '1';
  let change: 'stage' | 'source' | 'fallback' | undefined;
  let fallbacks = 0;
  const synthetic = {
    assembly, directions,
    stages: { ...stages,
      planStages(method: Parameters<typeof stages.planStages>[0], words: Parameters<typeof stages.planStages>[1]) {
        change = method === 'one-pass' && words.concept.includes('amber') ? 'source'
          : method === 'combined' && words.concept.includes('violet') ? 'fallback'
            : method === 'step-by-step' && words.concept.includes('pearl') ? undefined : 'stage';
        const plan = stages.planStages(method, words);
        return change === 'stage' ? plan.slice(1) : plan;
      },
      async applyStage(...args: Parameters<typeof stages.applyStage>) {
        const result = await stages.applyStage(...args);
        if (change === 'source') {
          const bare = result.bare.slice();
          bare[0] = (bare[0]! + 1) % 256;
          return { ...result, bare };
        }
        return change === 'fallback' ? { ...result, before: result.bare } : result;
      },
      withoutReels(...args: Parameters<typeof stages.withoutReels>) {
        const fallback = stages.withoutReels(...args);
        if (fallback) fallbacks++;
        return fallback;
      },
    },
    provider: { ...provider,
      async prepareLayer(...args: Parameters<typeof provider.prepareLayer>) {
        const prepared = await provider.prepareLayer(...args);
        return change === 'fallback' ? { ...prepared, finish: (painted: Uint8Array) => {
          throw new provider.ReelAreaRefused('missing', 'Synthetic refused reel area', painted);
        } } : prepared;
      },
    },
  };
  await using parked = realParked ? await loadParked() : undefined;
  const offline = parked ?? synthetic;
  const duplicate = join(out.path, 'pearl-v3-11-step-by-step-0');
  await cp(join(duplicate, 'stage-00'), join(duplicate, 'stage-99'), { recursive: true });
  const partial = join(out.path, 'pond-v3-31-one-pass-0');
  await mkdir(partial);
  await compareParked(out.path, offline);
  assert.equal(host.state.graphs.length, after);
  const replayed = await readFile(join(out.path, 'index.html'), 'utf8');
  assert.match(replayed, /Parked stages completed with the saved pictures/);
  assert.match(await readFile(join(partial, 'parked.json'), 'utf8'), /Split job record missing/);
  if (!realParked) {
    assert.match(await readFile(join(duplicate, 'parked.json'), 'utf8'), /Parked stages completed/);
    assert.match(replayed, /Parked cutting needs a different stage/);
    assert.match(replayed, /The model input changed under parked cutting/);
    assert.ok(fallbacks > 0);
  }
  await assert.rejects(checkedPicture(join(out.path, 'amber-v3-2'), { file: 'concept.png', sha256: '0'.repeat(64) }), /Checksum mismatch/);
  const prior = ['manifest.sha256', 'amber-v3-2/result.json', 'amber-v3-2/stage-00/evidence.json',
    'amber-v3-2/stage-00/0.png', 'amber-v3-2/concept.png'];
  const baseline = await Promise.all(prior.map(file => readFile(join(out.path, file))));
  inventory.controlnet = [controlNet];
  stopAfterPicture = after + 1;
  assert.equal((await runGuide(raw, out.path, host.origin, undefined, { extendV5: true })).stopped, true);
  assert.equal(host.state.graphs.length, after + 1);
  await unlink(stopFile);
  await runGuide(raw, out.path, host.origin, undefined, { extendV5: true });
  await runGuide(raw, out.path, host.origin, undefined, { extendV5: true });
  const added = host.state.graphs.slice(after);
  assert.deepEqual(added.map(seedOf), games.flatMap(game => game.seeds));
  assert.ok(added.every(isControlNet));
  assert.deepEqual(await Promise.all(prior.map(file => readFile(join(out.path, file)))), baseline);
  assert.match(await readFile(join(out.path, 'index.html'), 'utf8'), /<th>v1<\/th><th>v3<\/th><th>v4<\/th><th>v5<\/th>/);
  const noEligible = Object.fromEntries(games.filter(game => !game.pond).map(game => [game.id,
    { selected: null, rejected: game.seeds.map(seed => ({ seed, reason: 'Synthetic unselected concept' })) }]));
  await runGuide(raw, out.path, host.origin, { version: 'v5', games: noEligible });
  assert.equal(host.state.graphs.length, after + 12);
});
