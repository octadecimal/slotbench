// The jobs of Slice 3 of the whole-game plan: the four edits of today's splits, with today's models and then with
// set 1. The words, pictures and masks come from the app's own functions. No edit names a grid.
import sharp from 'sharp';
import { z } from 'zod';
import { fillDirection, readDirection } from '../worker/directions.ts';
import { unchanged } from '../worker/split-repair.ts';
import { removalWords } from '../../../libs/scenaria/concept-layers/assembly.ts';
import type { Layers, Picture } from '../../../libs/scenaria/concept-layers/index.ts';
import { contains, Region, type Dimensions } from '../../../libs/scenaria/contracts/index.ts';
import { prepareLayer, ReelAreaRefused } from '../../../libs/scenaria/provider/layers.ts';
import { chooseKeyColor, measureReelArea, reelAreaLimits as limits } from '../../../libs/scenaria/provider/reel-area.ts';
import { lookupConceptLayerStage, selectFillWorkflow, selectLayerWorkflow, type Graph } from '../../../libs/scenaria/provider/workflows.ts';
import { composite } from '../../../libs/scenaria/scene/index.ts';
import { fillLayer, fillRequest } from '../../../libs/scenaria/splits/fill.ts';
import { applyStage, assembleLayers, planStages, startState, type SplitState } from '../../../libs/scenaria/splits/stages.ts';
import { Job, readListed, sha256, Skipped, type JobList, type Outcome, type Prepared, type Shown } from './trial-jobs.ts';
import { layerSprite, type RunJob } from './trial-layers.ts';

const Listed = z.strictObject({ file: z.string(), sha256: z.string().regex(/^[0-9a-fA-F]{64}$/) });
const Inputs = z.strictObject({
  /** What counts as usable, written down before the first run. */
  criteria: Listed,
  seeds: z.array(z.int().nonnegative()).min(1),
  cases: z.array(z.strictObject({ name: z.string(), about: z.string(), /** The concept's own text. */ text: z.string().min(1), picture: Listed, regions: Listed })).min(1),
});
/** The opening is where a person marked it on the finished picture. */
const Regions = z.object({ opening: Region }).or(z.object({ grid: Region }).transform(({ grid }) => ({ opening: grid })));

// ---------------------------------------------------------------- set 1

type Asked = { prompt: string; seed: number; size: Dimensions };
export const setOne = Object.freeze({
  edit: { unet: 'flux-2-klein-4b.safetensors', clip: 'qwen_3_4b_fp4_flux2.safetensors', vae: 'flux2-vae.safetensors' },
  fill: { unet: 'z_image_turbo_int8_convrot.safetensors', clip: 'qwen_3_4b_fp4_mixed.safetensors', vae: 'ae.safetensors',
    patch: 'Z-Image-Turbo-Fun-Controlnet-Union-2.1-2602-8steps.safetensors' },
});

/** The nodes that both graphs share. Node 6 samples. */
const shared = ({ unet, clip, vae }: typeof setOne.edit, type: string, { prompt }: Asked, prefix: string): Graph => ({
  '1': { class_type: 'UNETLoader', inputs: { unet_name: unet, weight_dtype: 'default' } },
  '2': { class_type: 'CLIPLoader', inputs: { clip_name: clip, type, device: 'default' } },
  '3': { class_type: 'VAELoader', inputs: { vae_name: vae } },
  '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: prompt } },
  '5': { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['4', 0] } },
  '9': { class_type: 'LoadImage', inputs: { image: prefix + '.png' } },
  '10': { class_type: 'VAEEncode', inputs: { pixels: ['9', 0], vae: ['3', 0] } },
  '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['3', 0] } },
  '8': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: prefix } },
});

/** ComfyUI's template for an edit with Klein 4B distilled, at the picture's own size. */
const editGraph = (asked: Asked, prefix: string): Graph => ({
  ...shared(setOne.edit, 'flux2', asked, prefix),
  '11': { class_type: 'ReferenceLatent', inputs: { conditioning: ['4', 0], latent: ['10', 0] } },
  '12': { class_type: 'ReferenceLatent', inputs: { conditioning: ['5', 0], latent: ['10', 0] } },
  '13': { class_type: 'EmptyFlux2LatentImage', inputs: { ...asked.size, batch_size: 1 } },
  '14': { class_type: 'Flux2Scheduler', inputs: { steps: 4, ...asked.size } },
  '15': { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
  '16': { class_type: 'RandomNoise', inputs: { noise_seed: asked.seed } },
  '17': { class_type: 'CFGGuider', inputs: { model: ['1', 0], positive: ['11', 0], negative: ['12', 0], cfg: 1 } },
  '6': { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['16', 0], guider: ['17', 0], sampler: ['15', 0], sigmas: ['14', 0], latent_image: ['13', 0] } },
});

/** Z-Image Turbo with its guide model's own inputs for painting inside a mask, which is the clear part of the picture. */
const fillGraph = (asked: Asked, prefix: string): Graph => ({
  ...shared(setOne.fill, 'lumina2', asked, prefix),
  '11': { class_type: 'ModelPatchLoader', inputs: { name: setOne.fill.patch } },
  '12': { class_type: 'ZImageFunControlnet', inputs: { model: ['1', 0], model_patch: ['11', 0], vae: ['3', 0], inpaint_image: ['9', 0], mask: ['9', 1], strength: 1 } },
  '13': { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['12', 0], shift: 3 } },
  '14': { class_type: 'SetLatentNoiseMask', inputs: { samples: ['10', 0], mask: ['9', 1] } },
  '6': { class_type: 'KSampler', inputs: { model: ['13', 0], positive: ['4', 0], negative: ['5', 0], latent_image: ['14', 0],
    seed: asked.seed, steps: 8, cfg: 1, sampler_name: 'res_multistep', scheduler: 'simple', denoise: 1 } },
});

// ---------------------------------------------------------------- the app's requests

type Version = 'today' | 'set-1';

/** The app's request as it is, or with the same picture, words and seed for set 1. */
function withModels<T extends Prepared>(version: Version, job: T, graph: typeof editGraph, seed: number, size: Dimensions, prefix: string): T {
  return version === 'today' ? job : { ...job, graph: graph({ prompt: z.string().parse(job.graph['2']?.inputs.text), seed, size }, prefix) };
}

async function removal(version: Version, kind: 'removeForeground' | 'removeFrame', source: Uint8Array, size: Dimensions, prompt: string, seed: number, prefix: string) {
  const bytes = await sharp(source, { raw: { ...size, channels: 4 } }).png().toBuffer();
  const graph = lookupConceptLayerStage(selectLayerWorkflow(kind))!.graph({ prompt, seed, dimensions: size }, prefix);
  return withModels(version, { graph, output: '8', upload: { image: prefix + '.png', bytes } }, editGraph, seed, size, prefix);
}

type Operation = { kind: 'reelArea' } | { kind: 'inpaint'; regions: Region[]; prompt: string };
async function layer(version: Version, operation: Operation, source: Uint8Array, size: Dimensions, seed: number, prefix: string) {
  const reels = operation.kind === 'reelArea';
  const job = await prepareLayer({ requestId: 'trial', seed, workflow: reels ? selectLayerWorkflow('reelArea') : selectFillWorkflow(false),
    operation: { ...operation, sourceId: 'source', dimensions: size } }, prefix, () => Promise.resolve({ source }), new AbortController().signal);
  return withModels(version, job, reels ? editGraph : fillGraph, seed, size, prefix);
}

// ---------------------------------------------------------------- measures

const outside = 'Change outside the mask, of 255', reassembled = 'Pieces put back against the concept, of 255';
const share = `Marked area that changed, in percent. The app refuses less than ${unchanged * 100}`;

/** The mean difference of two pictures over the pixels that count, or null when none does. */
export function difference(a: Uint8Array, b: Uint8Array, counts: (pixel: number) => boolean = () => true) {
  let sum = 0, count = 0;
  for (let i = 0; i < a.length; i++) if (i % 4 < 3 && counts(i >> 2)) { sum += Math.abs(a[i]! - b[i]!); count++; }
  return count ? sum / count : null;
}

/** The layers over each other, without symbols. */
function putBack(layers: Layers) {
  const names = (['background', 'panel', 'frame', 'foreground'] as const).filter(name => layers[name]);
  return composite(layers.size, names.map(name => layerSprite(name, 'artwork', layers.size)), new Map(names.map(name => [name, layers[name]!])));
}

/** A mask of one byte a pixel, which is 255 inside the rectangles. */
function maskOf(regions: readonly Region[], size: Dimensions) {
  const mask = new Uint8Array(size.width * size.height);
  for (const { x, y, width, height } of regions) for (let row = y; row < y + height; row++) mask.fill(255, row * size.width + x, row * size.width + x + width);
  return mask;
}

// ---------------------------------------------------------------- the list

type Case = { name: string; text: string; concept: Uint8Array; size: Dimensions; opening: Region };

function jobsOf({ name: game, text, concept, size, opening }: Case, seed: number) {
  const planned = planStages('step-by-step', { ...removalWords(readDirection(text)), concept: text });
  if (planned.some(({ prompt }) => /\d+ ?(?:by|x|×) ?\d+/i.test(prompt ?? ''))) throw new Error(`The words for ${game} name a grid`);
  const whole = (pixels: Uint8Array): Picture => ({ ...size, pixels });
  const shown = (label: string, pixels: Uint8Array): Shown => ({ label, size, pixels });
  const marks = [{ mode: 'keep' as const, radius: size.width + size.height, points: [{ x: size.width / 2, y: size.height / 2 }] }];
  const ask = async (run: RunJob, step: string, prepare: Parameters<RunJob>[1]) => (await run(step, prepare)).pictures[0]!;
  /** The background alone and under every other piece, as the app puts them together. A refused one never gets into a scene. */
  const together = (layers: Layers, refused = false) => [shown(`Background the app ${refused ? 'refuses' : 'keeps'}`, layers.background), shown(refused ? 'Pieces on the refused background' : 'Pieces put back', putBack(layers))];
  const layersOf = (state: SplitState) => assembleLayers({ ...state, reel: state.reel ?? new Uint8Array(size.width * size.height) }, concept, size);

  const objects = (version: Version) => new Job({ role: 'objects', version, game, seed }, [], async (run): Promise<Outcome<SplitState>> => {
    let state = startState(concept, size), most: number | null = null;
    for (const [i, request] of planned.filter(({ stage }) => stage === 'objects').entries()) {
      const { bare } = state, raw = await ask(run, 'object-' + (i + 1), prefix => removal(version, 'removeForeground', bare, size, request.prompt!, seed, prefix));
      state = await applyStage(state, request, concept, size, [whole(raw)]);
      const change = difference(raw, bare, pixel => !state.gone![pixel]);
      if (change !== null) most = Math.max(most ?? 0, change);
    }
    const { layers } = layersOf(state);
    return { made: state, numbers: { [outside]: most, [reassembled]: difference(putBack(layers), concept) }, notes: [],
      pictures: [...together(layers), shown('Mask of what was removed', state.split.foreground.pixels)] };
  });
  // Both sets get what today's models made of the step before, so they are compared on the same picture.
  const cleaned = objects('today');

  const reels = (version: Version) => new Job({ role: 'reels', version, game, seed }, [cleaned], async (run, given): Promise<Outcome<undefined>> => {
    const { bare } = await given(cleaned);
    let job: Awaited<ReturnType<typeof layer>>;
    const raw = await ask(run, 'reels', async prefix => job = await layer(version, { kind: 'reelArea' }, bare, size, seed, prefix));
    try {
      const mask = (await job!.finish(raw)).result.rgba.filter((_, i) => i % 4 === 0);
      return { made: undefined, numbers: { [outside]: difference(raw, bare, pixel => !mask[pixel]), [reassembled]: null },
        notes: ['The app accepts this area.'], pictures: [shown('Reel area the app keeps', mask)] };
    } catch (error) {
      if (!(error instanceof ReelAreaRefused)) throw error;
      const found = measureReelArea(bare, raw, size, chooseKeyColor(bare));
      const onlyHeight = error.refusal === 'offCenter' && found.offsetX <= limits.maxOffsetX && found.boxFill >= limits.minBoxFill
        && !found.rings.some(ring => ring > limits.maxRingChange) && Math.min(...Object.values(found.edges)) >= limits.minOwnEdge;
      return { made: undefined, numbers: { [outside]: null, [reassembled]: null },
        notes: ['The app refuses this area. ' + error.message, ...(onlyHeight ? ['It refuses it only for how high it lies. The area meets every other limit.'] : [])],
        pictures: [shown('Area the app refuses', found.filled.map(value => value * 255))] };
    }
  });

  const frame = (version: Version) => new Job({ role: 'frame', version, game, seed }, [cleaned], async (run, given): Promise<Outcome<SplitState>> => {
    const before = await given(cleaned), { prompt } = planned.find(({ stage }) => stage === 'frame')!;
    const raw = await ask(run, 'frame', prefix => removal(version, 'removeFrame', before.bare, size, prompt!, seed, prefix));
    // The marked opening stands for the reel area, so a refused one doesn't cost this step.
    const state = await applyStage({ ...before, reel: maskOf([opening], size) }, { stage: 'frame' }, concept, size, [whole(raw)]);
    const cover = state.split.frame?.coverage.pixels, { layers } = layersOf(state);
    return { made: state, numbers: { [outside]: cover ? difference(raw, before.bare, pixel => !cover[pixel]) : null,
      [reassembled]: cover ? difference(putBack(layers), concept) : null },
    notes: cover ? [] : ['The app can’t tell a frame around the reels from this edit, so the background keeps the frame.'],
    pictures: [...together(layers), ...(cover ? [shown('Mask of the frame', cover)] : [])] };
  });
  const emptied = frame('today');

  const fill = (version: Version) => new Job({ role: 'fill', version, game, seed }, [emptied], async (run, given): Promise<Outcome<undefined>> => {
    const state = await given(emptied), { input } = layersOf(state);
    // One stroke over the whole picture. The app paints only what the other layers hide of the background.
    const request = fillRequest(input, 'background', marks);
    if (!request) throw new Skipped('Nothing hides the background, because no piece was taken off it.');
    const raw = await ask(run, 'fill', prefix => layer(version, { kind: 'inpaint', regions: request.regions,
      prompt: fillDirection('background', !!state.split.frame, text) }, request.source, size, seed, prefix));
    const filled = fillLayer(input, 'background', marks, raw)!, painted = maskOf(request.regions, size), refused = filled.share < unchanged;
    return { made: undefined, numbers: { [outside]: difference(raw, request.source, pixel => !painted[pixel]),
      [reassembled]: difference(putBack(filled.layers), concept), [share]: filled.share * 100 },
    notes: [...(refused ? ['The app refuses this fill, because it left the marked area nearly as it was.'] : []), ...(filled.smooth ? ['The app finds a part of the filled area unusually smooth.'] : [])],
    pictures: [...together(filled.layers, refused), shown('Where to paint', painted)] };
  });
  return { today: [cleaned, reels('today'), emptied, fill('today')], 'set-1': [objects('set-1'), reels('set-1'), frame('set-1'), fill('set-1')] };
}

export async function splitEdits(file: string, raw: string): Promise<JobList> {
  const { criteria, seeds, cases } = Inputs.parse(JSON.parse(raw)), size = { width: 64, height: 64 }, blank = new Uint8Array(size.width * size.height * 4).fill(255);
  // Two jobs with one name would share a folder.
  for (const names of [seeds, cases.map(({ name }) => name)]) if (new Set<unknown>(names).size < names.length) throw new Error('The inputs name a case or a seed twice: ' + names.join(', '));
  const read = await Promise.all(cases.map(async ({ picture, regions, ...rest }) => {
    const bytes = await readListed(file, picture, 'the concept of ' + rest.name);
    const { opening } = Regions.parse(JSON.parse((await readListed(file, regions, 'the opening of ' + rest.name)).toString('utf8')));
    const { data, info } = await sharp(bytes).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    if (!contains(info, opening)) throw new Error(`The opening of ${rest.name} lies outside its concept`);
    return { ...rest, bytes, concept: new Uint8Array(data), size: { width: info.width, height: info.height }, opening };
  }));
  const tries = read.flatMap(one => seeds.map(seed => jobsOf(one, seed)));
  return {
    name: 'split-edits', title: 'Can models that may be used do the four edits of a split?', inputs: sha256(raw),
    criteria: (await readListed(file, criteria, 'what counts as usable')).toString('utf8'),
    games: read.map(({ name, about, bytes }) => ({ name, about, concept: bytes })),
    probes: await Promise.all((['today', 'set-1'] as const).flatMap(version => [
      removal(version, 'removeForeground', blank, size, 'x', 1, 'x'), removal(version, 'removeFrame', blank, size, 'x', 1, 'x'), layer(version, { kind: 'reelArea' }, blank, size, 1, 'x'),
      layer(version, { kind: 'inpaint', regions: [{ x: 16, y: 16, width: 16, height: 16 }], prompt: 'x' }, blank, size, 1, 'x'),
    ].map(async (job, edit) => ({ label: `${version} edit ${edit + 1}`, graph: (await job).graph })))),
    // Edit by edit, so that ComfyUI loads each model as seldom as possible.
    jobs: (['today', 'set-1'] as const).flatMap(version => [0, 1, 2, 3].flatMap(edit => tries.map(one => one[version][edit]!))),
  };
}
