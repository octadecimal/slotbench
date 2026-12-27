// Reproduce the public examples from layer-proof.md. No project or user inputs.
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { OperationInput, type LayerEvidence, type Region, type Workflow } from '../contracts/index.ts';
import { createComfyProvider, selectConceptWorkflow, selectLayerWorkflow, selectRepairWorkflow } from './index.ts';
import { prepareLayer, type LayerResolver } from './layers.ts';
import { prepareConcept } from './workflows.ts';
import { recordSmoke } from './smoke-record.ts';

const [mode, ...extra] = process.argv.slice(2);
const live = mode === '--live';
const origin = process.env.SCENARIA_COMFY_ORIGIN ?? '';
if ((!live && mode !== '--dry-run') || extra.length
  || (live && (process.env.CI || !origin || !['127.0.0.1', '[::1]', 'localhost'].includes(new URL(origin).hostname)))) {
  throw Error('Use --dry-run or opt into an explicit local smoke with --live and SCENARIA_COMFY_ORIGIN outside CI');
}

const dimensions = { width: 960, height: 544 };
const instructions = 'Front view, large empty white rectangular picture frame standing upright in the middle ' +
  'between the objects, landscape visible through it. Wide composition, no lettering.';
const framePrompt = 'One complete rectangular brass picture frame with intricate engraved ornament, straight sides, ' +
  'front view with empty open center.';
const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const keep = (radius: number, x: number, y: number, u: number, v: number) =>
  ({ mode: 'keep', radius, points: [{ x, y }, { x: u, y: v }] } as const);
const themes = [
  {
    id: 'harbor', seed: 718203,
    prompt: 'Flat screen print in turquoise and navy of an arctic harbor, distant snowy mountains across a calm sea, ' +
      'sunlit pale boardwalk planks across the foreground. One bright red kettle on the far left and one yellow ' +
      'rubber duck on the far right standing on the boards.',
    plate: 'An empty pale wooden boardwalk, straight weathered floorboards receding in perspective, calm turquoise ' +
      'sea, distant snowy mountains, cyan sky, bright sunlight, minimalist screen print landscape, completely empty deck.',
    prop: 'One ornate golden enamel kettle with a curved spout, red floral pattern, side view on simple teal backdrop.',
    left: box(112, 340, 198, 143), right: box(675, 378, 125, 110), frame: box(300, 101, 370, 371), opening: box(335, 143, 292, 285),
    broad: [box(0, 349, 312, 134), box(303, 108, 359, 360), box(651, 385, 145, 96)],
    tight: [box(127, 354, 180, 116), box(0, 457, 240, 21), box(309, 111, 348, 34), box(308, 140, 30, 295),
      box(623, 140, 35, 295), box(306, 425, 354, 39), box(692, 389, 88, 82), box(660, 457, 111, 16)],
    marks: [keep(11, 356, 443, 611, 443), keep(3, 364, 432, 610, 432)],
  },
  {
    id: 'desert', seed: 718204,
    prompt: 'Photorealistic cinematic desert mesa at sunset, sandstone cliffs in the distance, smooth ochre tiled plaza ' +
      'in the foreground. One turquoise ceramic vase at far left and one dark green cactus in a blue pot at far right on the tiles.',
    plate: 'Empty smooth sandstone tiled patio at sunset, straight grout lines, distant red mesas and sunlit desert, ' +
      'photorealistic warm cinematic landscape, completely empty plaza.',
    prop: 'A single rounded cobalt blue porcelain vase with delicate gold leaf inlay, sunset light, terracotta ground.',
    left: box(59, 273, 171, 170), right: box(786, 170, 136, 293), frame: box(326, 101, 317, 332), opening: box(366, 142, 232, 248),
    broad: [box(0, 284, 218, 163), box(330, 105, 309, 340), box(640, 180, 282, 285)],
    tight: [box(75, 291, 136, 138), box(0, 414, 168, 29), box(339, 114, 290, 32), box(338, 141, 32, 253),
      box(594, 140, 34, 257), box(337, 386, 294, 42), box(804, 188, 100, 255), box(691, 433, 193, 22)],
    marks: [keep(10, 614, 246, 614, 403), keep(10, 478, 402, 614, 402), keep(3, 601, 242, 601, 400), keep(3, 478, 393, 614, 393)],
  },
];

const directory = live ? await mkdtemp(join(tmpdir(), 'scenaria-layers-')) : undefined;
if (directory) console.log('Private proof output', directory);
const { signal } = new AbortController();
type Assets = Awaited<ReturnType<LayerResolver>>;
async function run(requestId: string, workflow: Workflow, operation: unknown, seed?: number, assets?: Assets) {
  const input = OperationInput.parse({ requestId, workflow, operation, seed });
  const resolve = () => assets ? Promise.resolve(assets) : Promise.reject(new Error('Missing layer assets'));
  if (!directory) {
    console.log(requestId, workflow.id + '/' + workflow.version, JSON.stringify(input));
    if (input.operation.kind === 'concept') {
      prepareConcept(input, 'dry');
      return { rgba: new Uint8Array(dimensions.width * dimensions.height * 4).fill(255), variant: undefined };
    }
    const job = await prepareLayer(input, 'dry', resolve, signal);
    const { result, variant } = await job.finish(new Uint8Array(job.size.width * job.size.height * 4).fill(255));
    return { rgba: result.rgba, variant };
  }
  return recordSmoke(directory, input, async () => {
    const provider = createComfyProvider(origin, { resolve, timeoutMs: 900_000 });
    assert.equal(await provider.probe(workflow), 'ready');
    const status = await fetch(new URL('/prompt', origin), { redirect: 'error', signal: AbortSignal.timeout(5000) });
    assert.ok(status.ok);
    const queueStatus = z.object({ exec_info: z.object({ queue_remaining: z.number() }) });
    assert.equal(queueStatus.parse(await status.json()).exec_info.queue_remaining, 0, 'ComfyUI is busy');
    console.log('Submitting once', requestId, workflow);
    return provider.run(input, signal);
  });
}

for (const theme of themes) {
  const { id, seed, left, right, frame, opening } = theme;
  const { rgba: source } = await run(id, selectConceptWorkflow({ id: 'flux-concept', version: 'v1' }), {
    kind: 'concept', prompt: theme.prompt, instructions, references: [], dimensions,
  }, seed);
  const base = { dimensions, sourceId: id };
  for (const strategy of ['broad', 'tight', 'empty'] as const) {
    await run(id + '-' + strategy, selectLayerWorkflow(strategy === 'empty' ? 'inpaint' : 'reconstruct'), {
      ...base, kind: 'inpaint', prompt: theme.plate, regions: strategy === 'tight' ? theme.tight : theme.broad,
    }, seed + 2, { source });
  }
  const extract = (name: string, region: Region) => run(id + '-' + name, selectLayerWorkflow('extract'),
    { ...base, kind: 'extract', region }, undefined, region === frame ? { source, opening } : { source });
  const first = await extract('left', left);
  await extract('right', right);
  const border = await extract('frame', frame);
  async function correct(name: string, previous: Pick<LayerEvidence, 'variant'>, original: Uint8Array, marks: unknown) {
    const variant = previous.variant;
    assert.ok(variant);
    const maskId = name + '-mask';
    const sourceId = original === source ? id : id + '-regenerated';
    const prior = { maskId, sourceId, region: variant.crop.region, alpha: variant.alpha };
    return run(id + '-' + name, selectLayerWorkflow('refine'), { dimensions, sourceId, kind: 'refine', maskId, marks },
      undefined, { source: original, prior, ...(previous === first ? {} : { opening }) });
  }
  await correct('polarity', first, source, [
    keep(2, left.x + 2, left.y + 10, left.x + 6, left.y + 10),
    { mode: 'remove', radius: 3, points: [{ x: left.x + 95, y: left.y + 76 }] },
  ]);
  await correct('corrected', border, source, theme.marks);
  assert.ok(first.variant);
  await run(id + '-variant', selectLayerWorkflow('regenerate'), { ...base, kind: 'regenerate', region: left, prompt: theme.prop },
    seed + 4, { source, prior: { maskId: id + '-left-mask', sourceId: id, region: left, alpha: first.variant.alpha } });
  const replacement = await run(id + '-frame-variant', selectRepairWorkflow(),
    { ...base, kind: 'regenerate', region: frame, prompt: framePrompt }, seed + 6, { source, opening });
  if (id === 'harbor') {
    const unmasked = replacement.variant?.unmasked;
    assert.ok(unmasked);
    const revised = new Uint8Array(source);
    const stride = frame.width * 4;
    for (let y = 0; y < frame.height; y++) {
      revised.set(unmasked.subarray(y * stride, (y + 1) * stride), ((frame.y + y) * dimensions.width + frame.x) * 4);
    }
    await correct('variant-corrected', replacement, revised, theme.marks);
  }
}
