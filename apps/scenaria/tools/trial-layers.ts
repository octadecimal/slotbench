// Compare ways to split a concept into layers with today's Build Scene. Trial code: the app never imports it.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { z } from 'zod';
import { assemble, inspectFrame, layerSeed, subjects } from '../worker/build-art.ts';
import { frameDirection, propDirection, readDirection, sceneryDirection } from '../worker/directions.ts';
import { assignLayers, removalWords, type Split } from '../../../libs/scenaria/concept-layers/assembly.ts';
import type { Layers, Picture } from '../../../libs/scenaria/concept-layers/index.ts';
import { ApprovedBreakdown, type Dimensions, type Grid, type Region, type VariantRef } from '../../../libs/scenaria/contracts/index.ts';
import { prepareLayer, ReelAreaRefused } from '../../../libs/scenaria/provider/layers.ts';
import { lookupLayer, prepareConcept, type Graph } from '../../../libs/scenaria/provider/workflows.ts';
import { checkReels, composite, drawScene, gridSprites, provisionalSymbols, type Sprite } from '../../../libs/scenaria/scene/index.ts';
import { fitGrid } from '../../../libs/scenaria/scene/fit-grid.ts';
import { applyStage, assembleLayers, fitConcept, planStages, splitState, stagesLeft, startState, withoutReels } from '../../../libs/scenaria/splits/stages.ts';
import { checkProp } from './trial-props.ts';
import { prepareRequest, render } from './trial-requests.ts';

export const Arm = z.enum(['today', 'staged', 'model', 'mix']);
export type Arm = z.infer<typeof Arm>;
export const conceptSize: Readonly<Dimensions> = Object.freeze({ width: 1152, height: 672 });

// ---------------------------------------------------------------- the app's own plan

/** The words the app adds to every concept request. */
export const conceptInstructions = 'Landscape game painting, straight-on view. Center a large ornate rectangular frame '
  + 'around a 5 by 3 reel opening. Put one distinct foreground object at each lower side. No text.';
/** The same without its frame sentence, for the one concept that must come out without a frame. */
export const framelessInstructions = conceptInstructions.replace(/ Center a [^.]+\./, '');

/** The breakdown the app proposes for a new concept, with no correction. */
export function appPlan(source: Dimensions): ApprovedBreakdown {
  const { width, height } = source;
  const region = (left: number, top: number, right: number, bottom: number): Region => {
    const x = Math.floor(left * width), y = Math.floor(top * height);
    return { x, y, width: Math.ceil(right * width) - x, height: Math.ceil(bottom * height) - y };
  };
  return ApprovedBreakdown.parse({
    projectId: 'trial', sceneId: 'trial', conceptId: 'concept', approvalId: 'trial', planRevision: 1, source,
    grid: { opening: region(.21, .2, .79, .8), columns: 5, rows: 3,
      symbols: Array.from({ length: 15 }, (_, i) => provisionalSymbols[i % provisionalSymbols.length]!) },
    roots: ['left', 'right', 'frame', 'reels', 'plate'],
    elements: [
      { id: 'left', name: 'Left subject', kind: 'prop', region: region(0, .4, .2, 1) },
      { id: 'right', name: 'Right subject', kind: 'prop', region: region(.8, .4, 1, 1) },
      { id: 'frame', name: 'Reel frame', kind: 'frame', region: region(.14, .1, .86, .9) },
      { id: 'reels', name: 'Runtime reels', kind: 'reels' },
      { id: 'plate', name: 'Background', kind: 'background', region: { x: 0, y: 0, ...source } },
    ],
  });
}

type Rgba = Uint8Array;

const picture = (size: Dimensions, pixels: Uint8Array): Picture => ({ ...size, pixels });

function layerSprite(name: string, kind: 'background' | 'frame' | 'artwork', size: Dimensions, x = 0): Sprite {
  return { elementId: name, kind, imageId: name, size, opacity: 1, tint: '#ffffff', transform: { a: 1, b: 0, c: 0, d: 1, tx: x, ty: 0 } };
}

export type View = {
  /** Cells the reels have moved down. */
  offset?: number;
  hide?: readonly ('background' | 'reels' | 'foreground')[];
  /** Pixels to the right. */
  foreground?: number;
  reels?: number;
};

export type Screen = {
  size: Dimensions;
  grid: Grid;
  /** Where the symbols may show. */
  mask: Uint8Array;
  frameSeparated: boolean;
  draw(view?: View): Rgba;
  /** Full pictures back to front, with the symbols between Panel and Frame. */
  layers: { background: Rgba; panel?: Rgba; frame?: Rgba; foreground: Rgba };
};

/** Draw Slice 3's layers with Slice 2a's reels, in the order the three-layer scene has. */
export function layersScreen(layers: Layers, mask: Uint8Array, placement: Grid): Screen {
  const { size, background, panel, frame, foreground } = layers;
  const grid: Grid = { ...placement, maskId: 'reel-mask' };
  const gray = new Uint8Array(mask.length * 4).fill(255);
  mask.forEach((value, i) => gray.fill(value, i * 4, i * 4 + 3));
  const images = new Map([['background', background], ['foreground', foreground], ['reel-mask', gray],
    ...(panel ? [['panel', panel] as const] : []), ...(frame ? [['frame', frame] as const] : [])]);
  return { size, grid, mask, frameSeparated: !!frame, layers: { background, ...(panel && { panel }), ...(frame && { frame }), foreground },
    draw({ offset = 0, hide = [], foreground: shift = 0, reels = 0 } = {}) {
      const sprites: Sprite[] = [];
      if (!hide.includes('background')) sprites.push(layerSprite('background', 'background', size));
      if (!hide.includes('reels')) {
        if (panel) sprites.push(layerSprite('panel', 'artwork', size, reels));
        sprites.push(...gridSprites(grid, size, 'reels', offset, { a: 1, b: 0, c: 0, d: 1, tx: reels, ty: 0 }));
        if (frame) sprites.push(layerSprite('frame', 'frame', size, reels));
      }
      if (!hide.includes('foreground')) sprites.push(layerSprite('foreground', 'artwork', size, shift));
      return composite(size, sprites, images);
    } };
}

/** Draw a split with the trial's fitted placement. */
export function assembleSplit(concept: Rgba, size: Dimensions, split: Split, bare: Rgba, reel: Uint8Array) {
  const { layers } = assembleLayers({ split, bare, reel }, concept, size);
  return { layers, screen: layersScreen(layers, reel, fitGrid(reel, size, appPlan(size).grid)) };
}

// ---------------------------------------------------------------- the layer-splitting model

export const splitter = Object.freeze({
  size: Object.freeze({ width: 768, height: 448 }), layers: 3, steps: 20, cfg: 2.5, shift: 1,
  unet: 'qwen_image_layered_fp8mixed.safetensors', clip: 'qwen_2.5_vl_7b_fp8_scaled.safetensors', vae: 'qwen_image_layered_vae.safetensors',
});

/** ComfyUI's own template for the model, with built-in nodes. It returns the picture, a background, then the layers back to front. */
export function splitterGraph(text: string, seed: number, prefix: string): Graph {
  const { size, layers, steps, cfg, shift, unet, clip, vae } = splitter;
  return {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: unet, weight_dtype: 'default' } },
    '2': { class_type: 'CLIPLoader', inputs: { clip_name: clip, type: 'qwen_image', device: 'default' } },
    '3': { class_type: 'VAELoader', inputs: { vae_name: vae } },
    '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text } },
    '5': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: '' } },
    '9': { class_type: 'LoadImage', inputs: { image: prefix + '.png' } },
    '10': { class_type: 'VAEEncode', inputs: { pixels: ['9', 0], vae: ['3', 0] } },
    '11': { class_type: 'ReferenceLatent', inputs: { conditioning: ['4', 0], latent: ['10', 0] } },
    '12': { class_type: 'ReferenceLatent', inputs: { conditioning: ['5', 0], latent: ['10', 0] } },
    '13': { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift } },
    '14': { class_type: 'EmptyQwenImageLayeredLatentImage', inputs: { ...size, layers, batch_size: 1 } },
    '6': { class_type: 'KSampler', inputs: { model: ['13', 0], positive: ['11', 0], negative: ['12', 0], latent_image: ['14', 0],
      seed, steps, cfg, sampler_name: 'euler', scheduler: 'simple', denoise: 1 } },
    '15': { class_type: 'LatentCutToBatch', inputs: { samples: ['6', 0], dim: 't', slice_size: 1 } },
    '7': { class_type: 'VAEDecode', inputs: { samples: ['15', 0], vae: ['3', 0] } },
    '8': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: prefix } },
  };
}

// ---------------------------------------------------------------- today's Build Scene

type Prepared = { graph: Graph; output: string; upload?: { image: string; bytes: Buffer } | undefined };
type Made = { pictures: Rgba[]; seconds: number | undefined };
/** Runs one prepared job, or gives back what it returned before. Throws `JobFailed` when ComfyUI could not finish it. */
export type RunJob = (name: string, prepare: (prefix: string) => Promise<Prepared> | Prepared) => Promise<Made>;
export class JobFailed extends Error {}

const never = new AbortController().signal;

/** Draws a scene the app assembled, exactly as its worker does. */
export function builtScreen(scene: ReturnType<typeof assemble>, images: ReadonlyMap<string, Rgba>): Screen {
  const { grid, layouts: { landscape } } = scene;
  const { size } = landscape, { opening } = grid;
  const mask = new Uint8Array(size.width * size.height);
  for (let y = opening.y; y < opening.y + opening.height; y++) mask.fill(255, y * size.width + opening.x, y * size.width + opening.x + opening.width);
  const role = (kind: Sprite['kind']) => kind === 'background' ? 'background' : kind === 'reels' || kind === 'frame' ? 'reels' : 'foreground';
  const { sprites } = drawScene(scene);
  const flat = (test: (sprite: Sprite) => boolean) => composite(size, sprites.filter(test), images);
  return { size, grid, mask, frameSeparated: true,
    layers: { background: flat(s => s.kind === 'background'), frame: flat(s => s.kind === 'frame'), foreground: flat(s => role(s.kind) === 'foreground') },
    draw({ offset = 0, hide = [], foreground = 0, reels = 0 } = {}) {
      const moved = structuredClone(scene);
      for (const element of moved.hierarchy.elements) {
        const by = element.kind === 'prop' ? foreground : element.kind === 'frame' || element.kind === 'reels' ? reels : 0;
        moved.layouts.landscape.placements[element.id]!.position.x += by;
      }
      return composite(size, drawScene(moved, offset).sprites.filter(({ kind }) => !hide.includes(role(kind))), images);
    } };
}

export type Attempt = { layer: string; seconds: number | undefined; rejected?: string };

/**
 * Today's Build Scene on the plan the app proposes: its own requests, workflows,
 * cutouts, checks and retries. A layer gets two retries and the build six.
 */
export async function buildToday(run: RunJob, text: string, seed: number | string, concept: Rgba) {
  const source = { ...conceptSize }, plan = appPlan(source), { opening } = plan.grid;
  const attempts: Attempt[] = [], variants: VariantRef[] = [], images = new Map<string, Rgba>();
  const layers = subjects(plan);
  let retries = 0;
  for (const subject of layers) {
    const { id, name, kind, region } = subject;
    for (let step = 0; ; step++) {
      const own = layerSeed({ id: String(seed), stepRetries: step }, id);
      let seconds: number | undefined;
      let rejected: string | undefined;
      try {
        const variant = { id: `${id}-art`, assetId: id, sourceId: 'concept', crop: { source, region, output: { width: region.width, height: region.height } } };
        if (kind === 'background') {
          let job: Awaited<ReturnType<typeof prepareLayer>>;
          const made = await run(`${id}-${step}`, async prefix => job = await prepareLayer({ requestId: 'trial', seed: own, workflow: { id: 'flux-scenery', version: 'v1' },
            operation: { kind: 'inpaint', sourceId: 'concept', dimensions: source, regions: layers.slice(1).map(layer => layer.region), prompt: sceneryDirection(name, text) } },
          prefix, () => Promise.resolve({ source: concept, opening }), never));
          seconds = made.seconds;
          const { result } = await job!.finish(made.pictures[0]!);
          images.set(variant.id, result.rgba);
          variants.push({ ...variant, sourceId: variant.id, pivot: { x: source.width / 2, y: source.height / 2 } });
        } else {
          const prompt = kind === 'frame' ? frameDirection(name, region, opening, text) : propDirection(subject, text, subject === layers[2]);
          let job: Awaited<ReturnType<typeof prepareRequest>>;
          const made = await run(`${id}-${step}`, async prefix => job = await prepareRequest({ name: id, kind: kind === 'frame' ? kind : 'prop', workflow: 'flux-artwork', prompt, seed: own, longSide: 768, region,
            ...(kind === 'frame' && { opening }) }, prefix));
          seconds = made.seconds;
          const done = await job!.finish(made.pictures[0]!);
          images.set(variant.id, done.rgba);
          if (kind === 'frame') {
            const advice = inspectFrame({ crop: variant.crop, grid: plan.grid, frame: { rgba: done.rgba, dimensions: done.dimensions, workflow: job!.workflow } });
            if (!advice) throw new Error('The build\'s layer check rejected the frame');
            variants.push({ ...variant, pivot: advice.pivot });
          } else {
            const check = checkProp(source, opening, region, done);
            if (!check.accepted) throw new Error(check.rejected);
            const effects = { shadow: `${id}-shadow`, glow: `${id}-glow` };
            images.set(effects.shadow, done.effects!.shadow);
            images.set(effects.glow, done.effects!.glow);
            variants.push({ ...variant, pivot: check.pivot, effects });
          }
        }
      } catch (error) {
        if (!(error instanceof Error) || error instanceof Unfinished) throw error;
        rejected = error.message;
      }
      attempts.push({ layer: id, seconds, ...(rejected !== undefined && { rejected }) });
      if (rejected === undefined) break;
      if (step >= 2 || retries >= 6) return { attempts, stopped: `The build stopped at the ${kind}: ${rejected}` };
      retries++;
    }
  }
  return { attempts, screen: builtScreen(assemble(plan, variants), images) };
}

/** Something outside the comparison went wrong, such as a lost connection. The run stops here and can go on later. */
export class Unfinished extends Error {}

// ---------------------------------------------------------------- the candidates

const kontext = { id: 'flux-reel-area', version: 'v1' };

/** One Kontext edit of a whole picture, with the settings of the app's key-color edit. */
export async function prepareEdit(source: Rgba, size: Dimensions, prompt: string, seed: number, prefix: string): Promise<Prepared> {
  const entry = lookupLayer(kontext)!;
  return { graph: entry.graph({ seed, dimensions: size, model: entry.model, settings: entry.settings, prompt }, prefix), output: '8',
    upload: { image: prefix + '.png', bytes: await sharp(source, { raw: { ...size, channels: 4 } }).png().toBuffer() } };
}

/** The app's key-color edit and check. Returns the reel mask, also as the gray picture the app saves, or its refusal. */
export async function findReels(run: RunJob, name: string, bare: Rgba, size: Dimensions, seed: number) {
  let job: Awaited<ReturnType<typeof prepareLayer>>;
  const made = await run(name, async prefix => job = await prepareLayer({ requestId: 'trial', seed, workflow: kontext,
        operation: { kind: 'reelArea', sourceId: 'concept', dimensions: size } }, prefix, () => Promise.resolve({ source: bare }), never));
  try {
    const { rgba } = (await job!.finish(made.pictures[0]!)).result;
    return { rgba, mask: rgba.filter((_, i) => i % 4 === 0) };
  } catch (error) {
    if (error instanceof ReelAreaRefused) return { refused: error.message, refusal: error.refusal };
    throw error;
  }
}

export type Candidate = {
  refused?: string; refusal?: string;
  screen?: Screen; layers?: Layers; bare?: Rgba;
  /** What the layer rule found, for the two arms that use the layer-splitting model. */
  rule?: string;
};

export async function splitByModel(run: RunJob, text: string, seed: number, concept: Rgba, from: Dimensions = conceptSize) {
  const { size } = splitter;
  const source = await fitConcept(concept, from, size);
  const made = await run('model-split', async prefix => ({ graph: splitterGraph(text, seed, prefix), output: '8',
    upload: { image: prefix + '.png', bytes: await sharp(source, { raw: { ...size, channels: 4 } }).removeAlpha().png().toBuffer() } }));
  return assignLayers(made.pictures, size, source);
}

const methods = { staged: 'step-by-step', model: 'one-pass', mix: 'combined' } as const;

/** Runs one candidate on one concept with the app's own stages. Every step gets one try. */
export async function runCandidate(arm: Exclude<Arm, 'today'>, run: RunJob, text: string, seed: number, concept: Rgba,
  { size = conceptSize, draw = true }: { size?: Dimensions; draw?: boolean } = {}): Promise<Candidate> {
  let planned = planStages(methods[arm], { ...removalWords(readDirection(text)), concept: text });
  let state = startState(concept, size), rule: string | undefined, removals = 0;
  for (let next = planned[0]; next; next = planned[0]) {
    const { bare } = state;
    if (next.stage === 'split') {
      const assigned = await splitByModel(run, text, seed, concept, size);
      rule = assigned.found ?? 'none';
      state = splitState(assigned.split, concept, size);
    } else if (next.stage === 'reels') {
      // The model and the mix ask the same question of the same picture, so they share the answer until the mix takes something off.
      const earlier = next.source === 'before' && state.before;
      const found = await findReels(run, `${arm === 'mix' && (earlier || !removals) ? 'model' : arm}-reels`, earlier || bare, size, seed);
      const again = found.rgba ? undefined : withoutReels(planned, state.before !== undefined);
      if (again) {
        planned = again;
        continue;
      }
      if (!found.rgba || (!draw && (state.split.frame || arm === 'model'))) return { ...(found.rgba ? {} : found), bare, ...(rule && { rule }) };
      state = await applyStage(state, next.stage, concept, size, [picture(size, found.rgba)]);
    } else {
      const name = next.stage === 'frame' ? `${arm}-frame` : `${arm}-object-${next.side ?? removals}`;
      if (next.stage === 'objects') removals++;
      const { pictures } = await run(name, prefix => prepareEdit(next.source === 'concept' ? concept : bare, size, next.prompt!, seed, prefix));
      if (!draw && next.stage === 'frame') return { bare };
      state = await applyStage(state, next.stage, concept, size, [picture(size, pictures[0]!)]);
    }
    planned = stagesLeft(planned, state);
  }
  return { ...assembleSplit(concept, size, state.split, state.bare, state.reel!), bare: state.bare, ...(rule && { rule }) };
}

// ---------------------------------------------------------------- runs

const Name = z.string().regex(/^[a-z0-9-]+$/);
export const Inputs = z.strictObject({
  seeds: z.array(z.int().nonnegative()).min(1),
  concepts: z.array(z.strictObject({ name: Name, seed: z.int().nonnegative(), text: z.string().min(1),
    /** Generated without the app's frame sentence. */
    frameless: z.boolean().optional(),
    /** A picture made before, for a try-out. */
    picture: z.string().optional() })).min(1),
});
type Inputs = z.infer<typeof Inputs>;

const Saved = z.object({ seconds: z.number().optional(), pictures: z.int(), failed: z.string().optional() });

/** Takes the card's turn by making a folder, and lets others in once it has held it for `minutes`. */
export function cardTurn(folder: string, owner: string, minutes = 25) {
  let since = 0;
  const mine = async () => (await readFile(join(folder, 'owner.txt'), 'utf8').catch(() => '')).startsWith(owner + '\n');
  const release = async () => {
    if (since && await mine()) await rm(folder, { recursive: true });
    since = 0;
  };
  return { release, async hold() {
    if (since && Date.now() - since < minutes * 60_000) return;
    if (since) {
      await release();
      await delay(20_000);
    }
    // A run that was cut off leaves its own turn behind.
    while (!await mkdir(folder).then(() => true, (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
      return mine();
    })) await delay(5000);
    since = Date.now();
    await writeFile(join(folder, 'owner.txt'), `${owner}\nstarted ${new Date(since).toISOString()}\n`);
  } };
}

const png = (rgba: Uint8Array, size: Dimensions, channels: 1 | 4 = 4) => sharp(rgba, { raw: { ...size, channels } }).png().toBuffer();
const decode = async (bytes: Uint8Array) => new Uint8Array(await sharp(bytes).toColourspace('srgb').ensureAlpha().raw().toBuffer());

/**
 * Keeps every job's pictures in `folder`. A finished or failed job is never run
 * again, so an interrupted run goes on where it stopped. `ask` is absent when
 * every job must already be there.
 */
export function savedJobs(folder: string, ask?: (job: Prepared, client: string) => Promise<{ pngs: Buffer[]; seconds: number | undefined }>,
  report: (line: string) => Promise<void> = async () => {}): RunJob {
  return async (name, prepare) => {
    const base = join(folder, name);
    const prefix = 'scenaria_layers_' + createHash('sha256').update(base).digest('hex').slice(0, 24);
    // Prepared again on every read, because the app's finishing step comes with it.
    const job = await prepare(prefix);
    if (!existsSync(base + '.json')) {
      if (!ask) throw new Unfinished('Missing ' + name);
      await mkdir(dirname(base), { recursive: true });
      const started = new Date();
      let record: object;
      try {
        const { pngs, seconds } = await ask(job, prefix);
        for (const [i, bytes] of pngs.entries()) await writeFile(`${base}-${i}.png`, bytes);
        record = { seconds, pictures: pngs.length };
      } catch (error) {
        // Only ComfyUI's own answer is a result. Anything else stops the run.
        const failed = error instanceof Error ? error.message : String(error);
        if (!failed.startsWith('ComfyUI could not finish')) throw new Unfinished(failed, { cause: error });
        record = { pictures: 0, failed };
      }
      await writeFile(base + '.json', JSON.stringify({ started: started.toISOString(), waited: (Date.now() - started.getTime()) / 1000, ...record, graph: job.graph }, null, 1));
      await report(`${name} ${JSON.stringify(record)}`);
    }
    const { seconds, pictures, failed } = Saved.parse(JSON.parse(await readFile(base + '.json', 'utf8')));
    if (failed) throw new JobFailed(failed);
    return { seconds, pictures: await Promise.all(Array.from({ length: pictures }, async (_, i) => decode(await readFile(`${base}-${i}.png`)))) };
  };
}

/** The pictures the markers and the sheet see. Each arm gets the same ones. */
export function views(screen: Screen) {
  const { width } = screen.size, foreground = Math.round(width * .01), reels = Math.round(width * .005);
  return {
    rest: screen.draw(), spin: screen.draw({ offset: .5 }), bare: screen.draw({ hide: ['foreground'] }),
    shifted: screen.draw({ foreground: Math.round(width * .06) }), drift: screen.draw({ foreground, reels }),
    scenery: screen.draw({ hide: ['foreground', 'reels'] }), objects: screen.draw({ hide: ['background', 'reels'] }),
  };
}

async function main() {
  const { values } = parseArgs({ options: { comfy: { type: 'string' }, inputs: { type: 'string' }, out: { type: 'string' }, phase: { type: 'string' },
    turn: { type: 'string' }, owner: { type: 'string', default: 'trial-layers' }, only: { type: 'string' }, arms: { type: 'string', default: Arm.options.join() } } });
  const phase = z.enum(['paint', 'split', 'edit', 'screens']).safeParse(values.phase);
  if (!values.inputs || !values.out || !phase.success || (phase.data !== 'screens' && !/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(values.comfy ?? ''))) {
    throw new Error('Supply --inputs FILE, --out DIRECTORY, --phase paint|split|edit|screens and, except for screens, --comfy http://127.0.0.1:PORT.');
  }
  const out = values.out, comfy = values.comfy ?? '';
  const arms = values.arms.split(',').map(arm => Arm.parse(arm));
  const inputs: Inputs = Inputs.parse(JSON.parse(await readFile(values.inputs, 'utf8')));
  const wanted = inputs.concepts.filter(({ name }) => !values.only || values.only.split(',').includes(name));
  await mkdir(out, { recursive: true });
  const say = async (line: string) => {
    console.log(line);
    await appendFile(join(out, 'progress.log'), new Date().toISOString() + ' ' + line + '\n');
  };
  const turn = values.turn ? cardTurn(values.turn, values.owner) : undefined;
  const ask = phase.data === 'screens' ? undefined : async (job: Prepared, client: string) => {
    await turn?.hold();
    return render(comfy, { ...job, upload: job.upload }, client);
  };
  const conceptOf = async ({ name, seed, text, frameless, picture: file }: Inputs['concepts'][number]) => {
    if (file) return decode(await readFile(join(dirname(values.inputs!), file)));
    const { pictures } = await savedJobs(join(out, name), ask, line => say(name + ' ' + line))('concept', prefix => prepareConcept({ requestId: 'trial', seed,
      workflow: { id: 'flux-concept', version: 'v1' }, operation: { kind: 'concept', prompt: text, dimensions: { ...conceptSize }, references: [],
        instructions: frameless ? framelessInstructions : conceptInstructions } }, prefix));
    return pictures[0]!;
  };
  try {
    if (phase.data === 'paint') for (const concept of wanted) await conceptOf(concept);
    for (const seed of inputs.seeds) for (const concept of wanted) {
      const rgba = await conceptOf(concept), place = `${concept.name}/${seed}`;
      const run = savedJobs(join(out, place), ask, line => say(place + ' ' + line));
      if (phase.data === 'split') {
        if (arms.some(arm => arm === 'model' || arm === 'mix')) await splitByModel(run, concept.text, seed, rgba).catch(failure);
        continue;
      }
      for (const arm of arms) {
        if (phase.data !== 'screens' && (arm === 'today') !== (phase.data === 'paint')) continue;
        const used: string[] = [];
        const noting: RunJob = (name, prepare) => {
          used.push(name);
          return run(name, prepare);
        };
        let outcome: Candidate & Partial<Awaited<ReturnType<typeof buildToday>>> & { failed?: string };
        try {
          outcome = arm === 'today' ? await buildToday(noting, concept.text, seed, rgba) : await runCandidate(arm, noting, concept.text, seed, rgba, { draw: phase.data === 'screens' });
        } catch (error) {
          outcome = { failed: failure(error) };
        }
        if (phase.data === 'screens') await saveScreen(join(out, place, 'screens', arm), outcome, used, join(out, place));
      }
    }
  } finally {
    await turn?.release();
  }
}

/** What ComfyUI could not finish is a result. Anything else stops the run. */
function failure(error: unknown) {
  if (error instanceof JobFailed) return error.message;
  throw error;
}

async function saveScreen(folder: string, outcome: Candidate & Partial<Awaited<ReturnType<typeof buildToday>>> & { failed?: string }, used: string[], jobs: string) {
  await mkdir(folder, { recursive: true });
  const { screen, layers, bare, ...rest } = outcome;
  const seconds = Object.fromEntries(await Promise.all(used.map(async name => [
    name, Saved.parse(JSON.parse(await readFile(join(jobs, name + '.json'), 'utf8'))).seconds ?? null,
  ] as const)));
  const record: Record<string, unknown> = { ...rest, seconds };
  if (bare) await writeFile(join(folder, 'bare.png'), await png(bare, conceptSize));
  if (screen) {
    const { size, grid, mask } = screen, checkAt = (placement: Grid, offset: number) => checkReels({ grid: placement, size, mask, offset });
    Object.assign(record, { grid, frameSeparated: screen.frameSeparated, panel: !!screen.layers.panel, measures: layers?.measures,
      reels: { rest: checkAt(grid, 0), spin: checkAt(grid, .5) }, appPlacementFits: checkAt({ ...appPlan(size).grid }, 0).fits });
    for (const [name, rgba] of Object.entries(screen.layers)) await writeFile(join(folder, `layer-${name}.png`), await png(rgba, size));
    await writeFile(join(folder, 'layer-mask.png'), await png(mask, size, 1));
    for (const [name, rgba] of Object.entries(views(screen))) await writeFile(join(folder, `view-${name}.png`), await png(rgba, size));
  }
  await writeFile(join(folder, 'result.json'), JSON.stringify(record, null, 1));
}

if (import.meta.main) await main();
