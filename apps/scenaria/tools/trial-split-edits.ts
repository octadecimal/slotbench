// Compare allowed models against today's baseline on the four Part 1 split edits.
// Trial code only: the app never imports this file.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { z } from 'zod';
import { removalWords } from '../../../libs/scenaria/concept-layers/assembly.ts';
import { Region, type Dimensions } from '../../../libs/scenaria/contracts/index.ts';
import { prepareLayer } from '../../../libs/scenaria/provider/layers.ts';
import { lightingGuide } from '../../../libs/scenaria/provider/lighting-plate.ts';
import {
  chooseKeyColor,
  findReelArea,
  measureReelArea,
  reelAreaLimits,
  type KeyColor,
  type ReelAreaRefusal,
} from '../../../libs/scenaria/provider/reel-area.ts';
import {
  fillWords,
  lookupConceptLayerStage,
  lookupLayer,
  prepareConcept,
  reelAreaPrompt,
  type Graph,
} from '../../../libs/scenaria/provider/workflows.ts';
import { fillRegions } from '../../../libs/scenaria/splits/fill-area.ts';
import { applyStage, startState } from '../../../libs/scenaria/splits/stages.ts';
import { readDirection, sceneryDirection } from '../worker/directions.ts';
import { cardTurn, conceptInstructions, conceptSize } from './trial-layers.ts';

// ---------------------------------------------------------------- constants & schemas

export const PART1_STEPS = ['remove-foreground', 'reel-area', 'remove-frame', 'layer-fill'] as const;
export type Part1Step = typeof PART1_STEPS[number];

export const MODEL_SETS = ['baseline', 'set1', 'set2'] as const;
export type ModelSet = typeof MODEL_SETS[number];

export const SET1_MODELS = Object.freeze({
  editUnet: 'flux-2-klein-4b.safetensors',
  editClip: 'qwen_3_4b_fp4_flux2.safetensors',
  editVae: 'flux2-vae.safetensors',
  fillUnet: 'z_image_turbo_int8_convrot.safetensors',
  fillClip: 'qwen_3_4b_fp4_mixed.safetensors',
  fillVae: 'ae.safetensors',
  fillControlPatch: 'Z-Image-Turbo-Fun-Controlnet-Union-2.1-2602-8steps.safetensors',
});

const REASSEMBLY_MAX_DIFF = 3.1;
const POND_EDGE_TOLERANCE_PX = 8;
const POND_POSITION_LIMIT_REASON = "refused by the app's position limit";
const NEVER_ABORT = new AbortController().signal;

const GraphNodeSchema = z.object({
  class_type: z.string().min(1),
  inputs: z.record(z.string(), z.unknown()),
});
const GraphSchema = z.record(z.string(), GraphNodeSchema);

export const CaseRegionsSchema = z.strictObject({
  frame: Region.optional(),
  opening: Region.optional(),
  left: Region.optional(),
  right: Region.optional(),
});

export const SplitEditCaseSchema = z.strictObject({
  name: z.string().regex(/^[a-z0-9-]+$/),
  text: z.string().min(1).max(4096),
  grid: z.strictObject({
    columns: z.int().min(1).max(12),
    rows: z.int().min(1).max(10),
  }),
  isPond: z.boolean().optional(),
  conceptSeed: z.int().nonnegative().optional(),
  conceptPicturePath: z.string().min(1).optional(),
  conceptSha256: z.string().regex(/^[a-fA-F0-9]{64}$/).optional(),
  regions: CaseRegionsSchema.optional(),
});
export type SplitEditCase = z.infer<typeof SplitEditCaseSchema>;

export const SplitEditInputsSchema = z.strictObject({
  seeds: z.array(z.int().nonnegative()).min(1),
  cases: z.array(SplitEditCaseSchema).min(1),
  workflowTemplates: z.record(z.string(), GraphSchema).optional(),
});
export type SplitEditInputs = z.infer<typeof SplitEditInputsSchema>;

export const TryJudgmentSchema = z.strictObject({
  overallUsable: z.boolean().nullable().optional(),
  emptiedBackgroundUsable: z.boolean().nullable().optional(),
  notes: z.string().optional(),
});
export const HumanJudgmentsSchema = z.record(z.string(), TryJudgmentSchema);
export type HumanJudgments = z.infer<typeof HumanJudgmentsSchema>;

const TryRecordSchema = z.object({
  caseName: z.string(),
  modelSet: z.enum(MODEL_SETS),
  step: z.enum(PART1_STEPS),
  seed: z.int().nonnegative(),
  inputImageRel: z.string(),
  outputImageRel: z.string().nullable(),
  seconds: z.number().nullable(),
  oom: z.boolean(),
  oomMessage: z.string().nullable(),
  reelStatus: z.enum(['accepted', 'position_limit_refused', 'failed']).nullable(),
  reelRefusal: z.string().nullable(),
  reelReason: z.string().nullable(),
  outsideMaskMeanDiff: z.number().nullable(),
  insideMaskMeanDiff: z.number().nullable(),
  reassemblyDiff: z.number().nullable(),
  changedShare: z.number().nullable(),
  medianWholeImageDiff: z.number().nullable(),
  automatedFailure: z.string().nullable(),
});
type TryRecord = z.infer<typeof TryRecordSchema>;

const ManifestSchema = z.object({
  baseHash: z.string(),
  setHashes: z.record(z.string(), z.string()),
});

const PendingSchema = z.object({
  promptId: z.string().min(1),
  outputNode: z.string().min(1),
  clientId: z.string().min(1),
});

// ---------------------------------------------------------------- errors

export class MissingModelsError extends Error {
  readonly missing: readonly string[];

  constructor(missing: readonly string[]) {
    super(`Missing ComfyUI nodes or models (no downloads performed): ${missing.join('; ')}`);
    this.name = 'MissingModelsError';
    this.missing = [...missing];
  }
}

export class PreflightError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PreflightError';
  }
}

export class InputMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InputMismatchError';
  }
}

export class InterruptedError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'InterruptedError';
  }
}

// ---------------------------------------------------------------- pure image & scoring helpers

function sha256(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

async function decodePngRgba(bytes: Uint8Array): Promise<{ rgba: Uint8Array; size: Dimensions }> {
  const { data, info } = await sharp(bytes)
    .toColourspace('srgb')
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { rgba: new Uint8Array(data), size: { width: info.width, height: info.height } };
}

function encodePngRgba(rgba: Uint8Array, size: Dimensions): Promise<Buffer> {
  return sharp(rgba, { raw: { ...size, channels: 4 } }).png().toBuffer();
}

function encodePngMask(mask: Uint8Array, size: Dimensions): Promise<Buffer> {
  const scaled = Uint8Array.from(mask, v => (v ? 255 : 0));
  return sharp(scaled, { raw: { ...size, channels: 1 } }).png().toBuffer();
}

async function decodePngMask(bytes: Uint8Array): Promise<Uint8Array> {
  const { data } = await sharp(bytes)
    .toColourspace('b-w')
    .extractChannel(0)
    .raw()
    .toBuffer({ resolveWithObject: true });
  return Uint8Array.from(data, v => (v >= 128 ? 1 : 0));
}

function maskFromRegions(regions: readonly Region[], size: Dimensions): Uint8Array {
  const mask = new Uint8Array(size.width * size.height);
  for (const r of regions) {
    const x0 = Math.max(0, r.x);
    const y0 = Math.max(0, r.y);
    const x1 = Math.min(size.width, r.x + r.width);
    const y1 = Math.min(size.height, r.y + r.height);
    for (let y = y0; y < y1; y++) {
      mask.fill(1, y * size.width + x0, y * size.width + x1);
    }
  }
  return mask;
}

/** Starting guide opening for a grid per the plan: 9.2% width per column (capped at 46%), 49% height, centered. */
export function openingRectForGrid(columns: number, _rows: number, size: Dimensions = conceptSize): Region {
  const widthShare = Math.min(0.46, columns * 0.092);
  const heightShare = 0.49;
  const width = Math.round(size.width * widthShare);
  const height = Math.round(size.height * heightShare);
  const x = Math.round((size.width - width) / 2);
  const y = Math.round((size.height - height) / 2);
  return { x, y, width, height };
}

/**
 * Preflight each non-pond new case with a synthetic perfect paint of its closed guide opening
 * through the app's real `findReelArea`. Rejects any case that cannot pass (e.g. 3 columns = 27.6% < 35%).
 * Skipped for the pond per planner ruling point 5.
 */
export function preflightNewCaseOpenings(cases: readonly SplitEditCase[], size: Dimensions = conceptSize): void {
  const paintRect = (buf: Uint8Array, rect: Region, r: number, g: number, b: number) => {
    const x0 = Math.max(0, rect.x);
    const y0 = Math.max(0, rect.y);
    const x1 = Math.min(size.width, rect.x + rect.width);
    const y1 = Math.min(size.height, rect.y + rect.height);
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * size.width + x) * 4;
        buf[i] = r;
        buf[i + 1] = g;
        buf[i + 2] = b;
        buf[i + 3] = 255;
      }
    }
  };
  for (const c of cases) {
    if (c.isPond) continue;
    const opening = c.regions?.opening ?? openingRectForGrid(c.grid.columns, c.grid.rows, size);
    const source = new Uint8Array(size.width * size.height * 4);
    for (let i = 0; i < source.length; i += 4) {
      source[i] = 44;
      source[i + 1] = 50;
      source[i + 2] = 64;
      source[i + 3] = 255;
    }
    const pad = 28;
    paintRect(
      source,
      { x: Math.max(0, opening.x - pad), y: Math.max(0, opening.y - pad), width: opening.width + pad * 2, height: opening.height + pad * 2 },
      180,
      146,
      96,
    );
    paintRect(source, opening, 24, 28, 36);
    const key = chooseKeyColor(source);
    const painted = new Uint8Array(source);
    const keyRgb: Record<KeyColor['name'], readonly [number, number, number]> = {
      'bright green': [20, 235, 30],
      'bright magenta': [235, 20, 225],
      'bright blue': [20, 90, 240],
      'bright yellow': [240, 225, 20],
    };
    const [kr, kg, kb] = keyRgb[key.name];
    paintRect(painted, opening, kr, kg, kb);
    const check = findReelArea(source, painted, size, key);
    if (!check.mask) {
      throw new PreflightError(
        `New case "${c.name}" (${c.grid.columns}x${c.grid.rows}) failed closed-opening reel-area preflight: ${check.refusal} (${check.message})`,
      );
    }
  }
}

export type ReelAreaOutcome =
  | { status: 'accepted'; mask: Uint8Array; refusal: null; reason: null }
  | { status: 'position_limit_refused'; mask: null; refusal: ReelAreaRefusal; reason: string }
  | { status: 'failed'; mask: null; refusal: ReelAreaRefusal; reason: string };

/**
 * Classifies a `reel-area` try using the app's unchanged `findReelArea`, plus Planner Ruling points 2–3
 * for the pond when `findReelArea` refuses strictly because of vertical offset (`offCenter`).
 */
export function classifyReelAreaOutcome(
  source: Uint8Array,
  painted: Uint8Array,
  size: Dimensions,
  key: KeyColor,
  options?: { isPond?: boolean | undefined; recordedOpening?: Region | undefined },
): ReelAreaOutcome {
  const area = findReelArea(source, painted, size, key);
  if (area.mask) {
    return { status: 'accepted', mask: area.mask, refusal: null, reason: null };
  }
  if (options?.isPond && options.recordedOpening && area.refusal === 'offCenter') {
    const found = measureReelArea(source, painted, size, key);
    const limits = reelAreaLimits;
    const onlyVerticalOffset =
      found.area > 0 &&
      found.painted >= limits.minPainted &&
      found.second < limits.maxSecondArea &&
      found.margin >= limits.ringTo &&
      found.area >= limits.minArea &&
      found.width >= limits.minWidth &&
      found.height >= limits.minHeight &&
      found.offsetX <= limits.maxOffsetX &&
      found.offsetY > limits.maxOffsetY &&
      found.boxFill >= limits.minBoxFill &&
      !found.rings.some(share => share > limits.maxRingChange) &&
      Math.min(found.edges.top, found.edges.left, found.edges.right) >= limits.minOwnEdge;

    if (onlyVerticalOffset) {
      let left = size.width;
      let top = size.height;
      let right = -1;
      for (let p = 0; p < found.filled.length; p++) {
        if (!found.filled[p]) continue;
        const x = p % size.width;
        const y = (p - x) / size.width;
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
      }
      const recorded = options.recordedOpening;
      const recordedRight = recorded.x + recorded.width - 1;
      const edgesWithinTolerance =
        right >= 0 &&
        Math.abs(top - recorded.y) <= POND_EDGE_TOLERANCE_PX &&
        Math.abs(left - recorded.x) <= POND_EDGE_TOLERANCE_PX &&
        Math.abs(right - recordedRight) <= POND_EDGE_TOLERANCE_PX;

      if (edgesWithinTolerance) {
        return {
          status: 'position_limit_refused',
          mask: null,
          refusal: area.refusal,
          reason: POND_POSITION_LIMIT_REASON,
        };
      }
    }
  }
  return { status: 'failed', mask: null, refusal: area.refusal, reason: area.message };
}

export type EditMeasures = {
  outsideMaskMeanDiff: number | null;
  insideMaskMeanDiff: number | null;
  reassemblyDiff: number | null;
  changedShare: number;
  medianWholeImageDiff: number;
  automatedFailure: string | null;
};

/**
 * Honest automated measurements for a non-reel split edit.
 * Never guesses fake percentage boxes when `targetMask` is absent (omits as `null`).
 * Always flags unchanged edits and global noise/corruption explicitly.
 */
export function measureEditResult(options: {
  step: Exclude<Part1Step, 'reel-area'>;
  inputRgba: Uint8Array;
  rawOutputRgba: Uint8Array;
  size: Dimensions;
  targetMask?: Uint8Array | undefined;
  conceptRgba?: Uint8Array | undefined;
}): EditMeasures {
  const { inputRgba, rawOutputRgba, size, targetMask, conceptRgba } = options;
  const pixels = size.width * size.height;
  const pixelDiffs = new Float32Array(pixels);
  let changedPixels = 0;

  let insideSum = 0;
  let insideCount = 0;
  let outsideSum = 0;
  let outsideCount = 0;
  let reassemblySum = 0;

  const truth = conceptRgba ?? inputRgba;

  for (let p = 0, i = 0; p < pixels; p++, i += 4) {
    const dr = Math.abs(rawOutputRgba[i]! - inputRgba[i]!);
    const dg = Math.abs(rawOutputRgba[i + 1]! - inputRgba[i + 1]!);
    const db = Math.abs(rawOutputRgba[i + 2]! - inputRgba[i + 2]!);
    const mean = (dr + dg + db) / 3;
    pixelDiffs[p] = mean;
    if (Math.max(dr, dg, db) >= 15) changedPixels++;

    if (targetMask) {
      if (targetMask[p]) {
        insideSum += mean;
        insideCount++;
        // Reassembly puts the cut concept pixels back inside the target mask over the raw edit.
        // Inside targetMask, composited pixel equals truth -> diff 0.
      } else {
        outsideSum += mean;
        outsideCount++;
        // Outside targetMask, raw edit shows through directly against truth.
        const tr = Math.abs(rawOutputRgba[i]! - truth[i]!);
        const tg = Math.abs(rawOutputRgba[i + 1]! - truth[i + 1]!);
        const tb = Math.abs(rawOutputRgba[i + 2]! - truth[i + 2]!);
        reassemblySum += (tr + tg + tb) / 3;
      }
    }
  }

  const sorted = pixelDiffs.slice().sort();
  const medianWholeImageDiff = sorted[Math.floor(pixels * 0.5)] ?? 0;
  const changedShare = pixels > 0 ? changedPixels / pixels : 0;

  const outsideMaskMeanDiff = targetMask && outsideCount > 0 ? outsideSum / outsideCount : null;
  const insideMaskMeanDiff = targetMask && insideCount > 0 ? insideSum / insideCount : null;
  const reassemblyDiff = targetMask && pixels > 0 ? reassemblySum / pixels : null;

  let automatedFailure: string | null = null;
  if (changedShare < 0.002 || (insideMaskMeanDiff !== null && insideMaskMeanDiff < 2.0)) {
    automatedFailure = 'Unchanged edit: output barely differed from input';
  } else if (medianWholeImageDiff > 15 || changedShare > 0.85) {
    automatedFailure = `Global corruption or noise: median diff ${medianWholeImageDiff.toFixed(1)}/255, changed ${(changedShare * 100).toFixed(1)}%`;
  } else if (reassemblyDiff !== null && reassemblyDiff > REASSEMBLY_MAX_DIFF) {
    automatedFailure = `Reconstruction error ${reassemblyDiff.toFixed(2)}/255 exceeds ${REASSEMBLY_MAX_DIFF}/255`;
  } else if (outsideMaskMeanDiff !== null && outsideMaskMeanDiff > 12) {
    automatedFailure = `Excessive change outside target mask: ${outsideMaskMeanDiff.toFixed(2)}/255`;
  }

  return {
    outsideMaskMeanDiff,
    insideMaskMeanDiff,
    reassemblyDiff,
    changedShare,
    medianWholeImageDiff,
    automatedFailure,
  };
}

// ---------------------------------------------------------------- workflow graphs

function set1EditGraph(prompt: string, seed: number, size: Dimensions, prefix: string): Graph {
  return {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: SET1_MODELS.editUnet, weight_dtype: 'default' } },
    '2': { class_type: 'CLIPLoader', inputs: { clip_name: SET1_MODELS.editClip, type: 'flux2', device: 'default' } },
    '3': { class_type: 'VAELoader', inputs: { vae_name: SET1_MODELS.editVae } },
    '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: prompt } },
    '5': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: '' } },
    '9': { class_type: 'LoadImage', inputs: { image: `${prefix}.png` } },
    '10': { class_type: 'VAEEncode', inputs: { pixels: ['9', 0], vae: ['3', 0] } },
    '11': { class_type: 'ReferenceLatent', inputs: { conditioning: ['4', 0], latent: ['10', 0] } },
    '12': { class_type: 'ReferenceLatent', inputs: { conditioning: ['5', 0], latent: ['10', 0] } },
    '13': { class_type: 'EmptyFlux2LatentImage', inputs: { width: size.width, height: size.height, batch_size: 1 } },
    '14': { class_type: 'Flux2Scheduler', inputs: { steps: 4, width: size.width, height: size.height } },
    '15': { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
    '16': { class_type: 'RandomNoise', inputs: { noise_seed: seed } },
    '17': { class_type: 'CFGGuider', inputs: { model: ['1', 0], positive: ['11', 0], negative: ['12', 0], cfg: 1 } },
    '18': {
      class_type: 'SamplerCustomAdvanced',
      inputs: { noise: ['16', 0], guider: ['17', 0], sampler: ['15', 0], sigmas: ['14', 0], latent_image: ['13', 0] },
    },
    '7': { class_type: 'VAEDecode', inputs: { samples: ['18', 0], vae: ['3', 0] } },
    '8': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: prefix } },
  };
}

function set1LayerFillGraph(prompt: string, seed: number, prefix: string): Graph {
  return {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: SET1_MODELS.fillUnet, weight_dtype: 'default' } },
    '2': { class_type: 'CLIPLoader', inputs: { clip_name: SET1_MODELS.fillClip, type: 'lumina2', device: 'default' } },
    '3': { class_type: 'VAELoader', inputs: { vae_name: SET1_MODELS.fillVae } },
    '11': { class_type: 'ModelPatchLoader', inputs: { name: SET1_MODELS.fillControlPatch } },
    '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: prompt } },
    '5': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: '' } },
    '9': { class_type: 'LoadImage', inputs: { image: `${prefix}.png` } },
    '12': {
      class_type: 'ZImageFunControlnet',
      inputs: { model: ['1', 0], model_patch: ['11', 0], vae: ['3', 0], inpaint_image: ['9', 0], mask: ['9', 1], strength: 0.85 },
    },
    '13': { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['12', 0], shift: 3 } },
    '10': { class_type: 'VAEEncode', inputs: { pixels: ['9', 0], vae: ['3', 0] } },
    '14': { class_type: 'SetLatentNoiseMask', inputs: { samples: ['10', 0], mask: ['9', 1] } },
    '6': {
      class_type: 'KSampler',
      inputs: {
        model: ['13', 0],
        positive: ['4', 0],
        negative: ['5', 0],
        latent_image: ['14', 0],
        seed,
        steps: 8,
        cfg: 1,
        sampler_name: 'res_multistep',
        scheduler: 'simple',
        denoise: 1,
      },
    },
    '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['3', 0] } },
    '8': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: prefix } },
  };
}

function findNegativeTextNodes(graph: Graph): Set<string> {
  const negative = new Set<string>();
  const queue: string[] = [];
  for (const node of Object.values(graph)) {
    const negLink = node.inputs.negative;
    if (Array.isArray(negLink) && typeof negLink[0] === 'string') queue.push(negLink[0]);
  }
  const visited = new Set<string>();
  while (queue.length > 0) {
    const id = queue.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const node = graph[id];
    if (!node) continue;
    if (node.class_type === 'CLIPTextEncode') {
      negative.add(id);
      continue;
    }
    const cond = node.inputs.conditioning;
    if (Array.isArray(cond) && typeof cond[0] === 'string') queue.push(cond[0]);
  }
  return negative;
}

function instantiateTemplate(template: Graph, prompt: string, seed: number, prefix: string): { graph: Graph; outputNode: string } {
  const graph = structuredClone(template);
  const negativeIds = findNegativeTextNodes(graph);
  let outputNode = '8';
  for (const [id, node] of Object.entries(graph)) {
    if (node.class_type === 'CLIPTextEncode' && !negativeIds.has(id)) {
      node.inputs.text = prompt;
    } else if (node.class_type === 'KSampler' && 'seed' in node.inputs) {
      node.inputs.seed = seed;
    } else if (node.class_type === 'RandomNoise' && 'noise_seed' in node.inputs) {
      node.inputs.noise_seed = seed;
    } else if (node.class_type === 'LoadImage') {
      node.inputs.image = `${prefix}.png`;
    } else if (node.class_type === 'SaveImage') {
      node.inputs.filename_prefix = prefix;
      outputNode = id;
    }
  }
  return { graph, outputNode };
}

function buildStepGraph(
  modelSet: ModelSet,
  step: Part1Step,
  prompt: string,
  seed: number,
  size: Dimensions,
  prefix: string,
  templates?: Record<string, Graph>,
): { graph: Graph; outputNode: string } {
  // Strictly scoped key `${modelSet}:${step}` so bare step names never override baseline/set1.
  const scopedTemplate = templates?.[`${modelSet}:${step}`];
  if (scopedTemplate) {
    return instantiateTemplate(scopedTemplate, prompt, seed, prefix);
  }
  if (modelSet === 'set2') {
    throw new MissingModelsError([`set2:${step} workflow template (Set 2 filenames are never invented)`]);
  }
  if (modelSet === 'baseline') {
    if (step === 'remove-foreground') {
      const stage = lookupConceptLayerStage({ id: 'flux-remove-foreground', version: 'v1' });
      if (!stage) throw new PreflightError('Missing flux-remove-foreground/v1 workflow');
      return { graph: stage.graph({ prompt, seed, dimensions: size }, prefix), outputNode: '8' };
    }
    if (step === 'remove-frame') {
      const stage = lookupConceptLayerStage({ id: 'flux-remove-frame', version: 'v1' });
      if (!stage) throw new PreflightError('Missing flux-remove-frame/v1 workflow');
      return { graph: stage.graph({ prompt, seed, dimensions: size }, prefix), outputNode: '8' };
    }
    if (step === 'reel-area') {
      const entry = lookupLayer({ id: 'flux-reel-area', version: 'v1' });
      if (!entry) throw new PreflightError('Missing flux-reel-area/v1 workflow');
      return { graph: entry.graph({ seed, dimensions: size, model: entry.model, settings: entry.settings, prompt }, prefix), outputNode: '8' };
    }
    const entry = lookupLayer({ id: 'flux-layer-fill', version: 'v1' });
    if (!entry) throw new PreflightError('Missing flux-layer-fill/v1 workflow');
    return { graph: entry.graph({ seed, dimensions: size, model: entry.model, settings: entry.settings, prompt }, prefix), outputNode: '8' };
  }
  // Set 1
  if (step === 'layer-fill') {
    return { graph: set1LayerFillGraph(prompt, seed, prefix), outputNode: '8' };
  }
  return { graph: set1EditGraph(prompt, seed, size, prefix), outputNode: '8' };
}

// ---------------------------------------------------------------- ComfyUI client & preflight

const ObjectInfoSchema = z.record(
  z.string(),
  z.object({
    input: z
      .object({
        required: z.record(z.string(), z.array(z.unknown())).optional(),
        optional: z.record(z.string(), z.array(z.unknown())).optional(),
      })
      .optional(),
  }),
);

const QueueResponseSchema = z.object({
  queue_running: z.array(z.unknown()).default([]),
  queue_pending: z.array(z.unknown()).default([]),
});

const UploadResponseSchema = z.object({
  name: z.string().min(1),
  subfolder: z.string().optional(),
});

const HistoryEntrySchema = z.object({
  status: z.object({
    status_str: z.string(),
    messages: z.array(z.tuple([z.string(), z.record(z.string(), z.unknown())])).optional(),
  }),
  outputs: z.record(z.string(), z.object({ images: z.array(z.record(z.string(), z.string())) })),
});

const OOM_PATTERN = /outofmemoryerror|cuda out of memory|allocation on device|cudnn.*out of memory|hip out of memory/i;

function isOomMessage(exceptionType: string, exceptionMessage: string): boolean {
  return OOM_PATTERN.test(exceptionType) || OOM_PATTERN.test(exceptionMessage);
}

async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(60_000) });
  } catch (error) {
    throw new InterruptedError(`ComfyUI request failed (${url}): ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new InterruptedError(`ComfyUI HTTP ${response.status} on ${url}: ${body.slice(0, 300)}`);
  }
  return response.json();
}

export async function preflightComfyModels(
  comfyUrl: string,
  inputs: SplitEditInputs,
  options: { sets: readonly ModelSet[]; steps?: readonly Part1Step[] | undefined },
): Promise<{ checkedNodes: string[]; checkedModels: string[] }> {
  const steps = options.steps ?? PART1_STEPS;
  const rawInfo = await fetchJson(new URL('/object_info', comfyUrl).toString());
  const objectInfo = ObjectInfoSchema.parse(rawInfo);

  const missing: string[] = [];
  const checkedNodes = new Set<string>();
  const checkedModels = new Set<string>();

  const probeGraphs: { label: string; graph: Graph }[] = [];
  const needsConceptFreeze = inputs.cases.some(c => !c.isPond && !c.conceptPicturePath);
  if (needsConceptFreeze) {
    const conceptJob = prepareConcept(
      {
        requestId: 'preflight',
        seed: 1,
        workflow: { id: 'flux-concept', version: 'v1' },
        operation: { kind: 'concept', prompt: 'preflight', dimensions: conceptSize, references: [], instructions: conceptInstructions },
      },
      'preflight_concept',
    );
    probeGraphs.push({ label: 'concept-freeze', graph: conceptJob.graph });
  }

  for (const modelSet of options.sets) {
    for (const step of steps) {
      try {
        const { graph } = buildStepGraph(modelSet, step, 'preflight', 1, conceptSize, 'preflight', inputs.workflowTemplates);
        probeGraphs.push({ label: `${modelSet}:${step}`, graph });
      } catch (error) {
        if (error instanceof MissingModelsError) {
          missing.push(...error.missing);
        } else {
          throw error;
        }
      }
    }
  }

  for (const { label, graph } of probeGraphs) {
    for (const node of Object.values(graph)) {
      const spec = objectInfo[node.class_type];
      if (!spec) {
        missing.push(`${label}: node ${node.class_type}`);
        continue;
      }
      checkedNodes.add(node.class_type);
      const required = spec.input?.required ?? {};
      for (const [key, def] of Object.entries(required)) {
        const allowed = def[0];
        const value = node.inputs[key];
        if (Array.isArray(allowed) && typeof value === 'string') {
          if (!allowed.includes(value)) {
            missing.push(`${label}: ${node.class_type}.${key}=${value}`);
          } else if (['ckpt_name', 'unet_name', 'clip_name', 'vae_name', 'name'].includes(key)) {
            checkedModels.add(value);
          }
        }
      }
    }
  }

  if (missing.length > 0) {
    throw new MissingModelsError([...new Set(missing)]);
  }
  return { checkedNodes: [...checkedNodes], checkedModels: [...checkedModels] };
}

async function ensureQueueIdle(comfyUrl: string): Promise<void> {
  const queue = QueueResponseSchema.parse(await fetchJson(new URL('/queue', comfyUrl).toString()));
  if (queue.queue_running.length > 0 || queue.queue_pending.length > 0) {
    throw new InterruptedError(
      `ComfyUI queue is busy (running=${queue.queue_running.length}, pending=${queue.queue_pending.length}); stopping cleanly`,
    );
  }
}

async function promptStillInQueue(comfyUrl: string, promptId: string): Promise<boolean> {
  const queue = QueueResponseSchema.parse(await fetchJson(new URL('/queue', comfyUrl).toString()));
  const hasId = (items: readonly unknown[]) => items.some(item => JSON.stringify(item).includes(promptId));
  return hasId(queue.queue_running) || hasId(queue.queue_pending);
}

async function uploadImageToComfy(comfyUrl: string, bytes: Uint8Array, prefix: string): Promise<string> {
  const filename = `${prefix}_${sha256(bytes).slice(0, 12)}.png`;
  const form = new FormData();
  form.set('image', new Blob([new Uint8Array(bytes)], { type: 'image/png' }), filename);
  const raw = await fetchJson(new URL('/upload/image', comfyUrl).toString(), { method: 'POST', body: form });
  const parsed = UploadResponseSchema.parse(raw);
  return parsed.subfolder ? `${parsed.subfolder}/${parsed.name}` : parsed.name;
}

function bindUploadedImage(graph: Graph, uploadedImageName: string): Graph {
  const bound = structuredClone(graph);
  for (const node of Object.values(bound)) {
    if (node.class_type === 'LoadImage') {
      node.inputs.image = uploadedImageName;
    }
  }
  return bound;
}

type ComfyRunResult =
  | { kind: 'ok'; png: Buffer; seconds: number | null }
  | { kind: 'oom'; message: string };

/**
 * Submits or safely resumes one ComfyUI job.
 * Never deletes `.pending.json` on transient HTTP 5xx or network failures, preventing double-painting on resume.
 */
async function executeComfyJob(options: {
  comfyUrl: string;
  pendingPath: string;
  clientId: string;
  graph: Graph;
  outputNode: string;
  uploadBytes?: Uint8Array | undefined;
  holdTurn?: (() => Promise<void>) | undefined;
}): Promise<ComfyRunResult> {
  const { comfyUrl, pendingPath, clientId, graph, outputNode, uploadBytes, holdTurn } = options;
  await holdTurn?.();

  let promptId: string | undefined;
  let activeOutputNode = outputNode;

  if (existsSync(pendingPath)) {
    const pending = PendingSchema.parse(JSON.parse(await readFile(pendingPath, 'utf8')));
    const historyMap = z.record(z.string(), HistoryEntrySchema).parse(
      await fetchJson(new URL(`/history/${pending.promptId}`, comfyUrl).toString()),
    );
    if (historyMap[pending.promptId]) {
      promptId = pending.promptId;
      activeOutputNode = pending.outputNode;
    } else if (await promptStillInQueue(comfyUrl, pending.promptId)) {
      promptId = pending.promptId;
      activeOutputNode = pending.outputNode;
    } else {
      // Confirmed absent from both 200 /history and /queue -> safe to clear stale pending marker.
      await rm(pendingPath, { force: true });
    }
  }

  if (!promptId) {
    await ensureQueueIdle(comfyUrl);
    let finalGraph = graph;
    if (uploadBytes) {
      const returnedName = await uploadImageToComfy(comfyUrl, uploadBytes, clientId);
      finalGraph = bindUploadedImage(graph, returnedName);
    }
    const queued = z.object({ prompt_id: z.string().min(1) }).parse(
      await fetchJson(new URL('/prompt', comfyUrl).toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: clientId, prompt: finalGraph }),
      }),
    );
    promptId = queued.prompt_id;
    await mkdir(dirname(pendingPath), { recursive: true });
    await writeFile(pendingPath, JSON.stringify({ promptId, outputNode: activeOutputNode, clientId }, null, 2));
  }

  for (;;) {
    // Transient 5xx/network error throws InterruptedError WITHOUT deleting pendingPath!
    const historyMap = z.record(z.string(), HistoryEntrySchema).parse(
      await fetchJson(new URL(`/history/${promptId}`, comfyUrl).toString()),
    );
    const entry = historyMap[promptId];
    if (!entry) {
      await delay(200);
      continue;
    }
    if (entry.status.status_str !== 'success') {
      const errMsg = entry.status.messages?.find(([name]) => name === 'execution_error')?.[1];
      const excType = typeof errMsg?.exception_type === 'string' ? errMsg.exception_type : '';
      const excMessage = typeof errMsg?.exception_message === 'string' ? errMsg.exception_message : entry.status.status_str;
      await rm(pendingPath, { force: true });
      if (isOomMessage(excType, excMessage)) {
        return { kind: 'oom', message: `${excType ? `${excType}: ` : ''}${excMessage}` };
      }
      throw new InterruptedError(`ComfyUI job ${clientId} failed without OOM (${excType || 'error'}): ${excMessage}`);
    }
    const imageMeta = entry.outputs[activeOutputNode]?.images[0];
    if (!imageMeta) {
      await rm(pendingPath, { force: true });
      throw new InterruptedError(`ComfyUI job ${clientId} produced no image at node ${activeOutputNode}`);
    }
    const viewUrl = new URL('/view?' + new URLSearchParams(imageMeta).toString(), comfyUrl).toString();
    let imgRes: Response;
    try {
      imgRes = await fetch(viewUrl, { redirect: 'error', signal: AbortSignal.timeout(60_000) });
    } catch (error) {
      throw new InterruptedError(`Failed fetching ComfyUI output ${viewUrl}`, { cause: error });
    }
    if (!imgRes.ok) {
      throw new InterruptedError(`ComfyUI /view returned ${imgRes.status}`);
    }
    const png = Buffer.from(await imgRes.arrayBuffer());
    const at = (event: string) => entry.status.messages?.find(([name]) => name === event)?.[1].timestamp;
    const start = at('execution_start');
    const end = at('execution_success');
    const seconds = typeof start === 'number' && typeof end === 'number' ? (end - start) / 1000 : null;
    await rm(pendingPath, { force: true });
    return { kind: 'ok', png, seconds };
  }
}

// ---------------------------------------------------------------- manifest & frozen inputs

function computeBaseHash(inputs: SplitEditInputs, conceptHashes: Record<string, string>): string {
  const payload = {
    seeds: inputs.seeds,
    cases: inputs.cases.map(c => ({
      name: c.name,
      text: c.text,
      grid: c.grid,
      isPond: Boolean(c.isPond),
      regions: c.regions ?? null,
      conceptSha256: conceptHashes[c.name] ?? null,
    })),
  };
  return sha256(JSON.stringify(payload));
}

function computeSetHash(modelSet: ModelSet, inputs: SplitEditInputs): string {
  const scopedEntries = Object.entries(inputs.workflowTemplates ?? {})
    .filter(([key]) => key.startsWith(`${modelSet}:`))
    .sort(([a], [b]) => a.localeCompare(b));
  return sha256(JSON.stringify({ modelSet, set1Models: modelSet === 'set1' ? SET1_MODELS : null, scopedEntries }));
}

async function verifyOrWriteManifest(
  outDir: string,
  inputs: SplitEditInputs,
  sets: readonly ModelSet[],
  conceptHashes: Record<string, string>,
): Promise<void> {
  const manifestPath = join(outDir, 'manifest.json');
  const baseHash = computeBaseHash(inputs, conceptHashes);
  const currentSetHashes: Record<string, string> = {};
  for (const s of sets) currentSetHashes[s] = computeSetHash(s, inputs);

  if (!existsSync(manifestPath)) {
    await writeFile(manifestPath, JSON.stringify({ baseHash, setHashes: currentSetHashes }, null, 2));
    return;
  }
  const existing = ManifestSchema.parse(JSON.parse(await readFile(manifestPath, 'utf8')));
  if (existing.baseHash !== baseHash) {
    throw new InputMismatchError('Trial inputs (cases, seeds, or concept bytes) do not match existing outDir manifest');
  }
  const mergedSetHashes = { ...existing.setHashes };
  for (const s of sets) {
    const nextHash = currentSetHashes[s]!;
    if (mergedSetHashes[s] && mergedSetHashes[s] !== nextHash) {
      throw new InputMismatchError(`Workflow template config for "${s}" changed since existing outDir manifest`);
    }
    mergedSetHashes[s] = nextHash;
  }
  await writeFile(manifestPath, JSON.stringify({ baseHash, setHashes: mergedSetHashes }, null, 2));
}

async function verifyPondAndConceptSources(cases: readonly SplitEditCase[], baseDir?: string): Promise<Record<string, Buffer>> {
  const loaded: Record<string, Buffer> = {};
  for (const c of cases) {
    if (c.isPond) {
      if (!c.conceptPicturePath) {
        throw new PreflightError(`Pond case "${c.name}" requires conceptPicturePath (never paint a new pond)`);
      }
      if (!c.conceptSha256) {
        throw new PreflightError(`Pond case "${c.name}" requires conceptSha256 verification`);
      }
    }
    if (c.conceptPicturePath) {
      const absPath = baseDir ? resolve(baseDir, c.conceptPicturePath) : resolve(c.conceptPicturePath);
      if (!existsSync(absPath)) {
        throw new PreflightError(`Concept picture for "${c.name}" not found at ${absPath}`);
      }
      const bytes = await readFile(absPath);
      const actualHash = sha256(bytes);
      if (c.conceptSha256 && actualHash.toLowerCase() !== c.conceptSha256.toLowerCase()) {
        throw new PreflightError(
          `SHA-256 mismatch for "${c.name}" at ${absPath}: expected ${c.conceptSha256}, got ${actualHash}`,
        );
      }
      loaded[c.name] = bytes;
    }
  }
  return loaded;
}

// ---------------------------------------------------------------- trial runner

export type SplitEditsSummary = {
  executedTries: number;
  skippedTries: number;
  outDir: string;
};

export async function runSplitEditsTrial(options: {
  comfyUrl: string;
  inputs: SplitEditInputs;
  outDir: string;
  sets: readonly ModelSet[];
  steps?: readonly Part1Step[] | undefined;
  onlyCases?: readonly string[] | undefined;
  checkOnly?: boolean | undefined;
  judgmentsPath?: string | undefined;
  turnDir?: string | undefined;
  owner?: string | undefined;
  inputsBaseDir?: string | undefined;
}): Promise<SplitEditsSummary> {
  const inputs = SplitEditInputsSchema.parse(options.inputs);
  const steps = options.steps ?? PART1_STEPS;
  const selectedCases = options.onlyCases?.length
    ? inputs.cases.filter(c => options.onlyCases!.includes(c.name))
    : inputs.cases;

  // 1. Offline preflight BEFORE touching ComfyUI.
  preflightNewCaseOpenings(selectedCases, conceptSize);
  const preloadedConcepts = await verifyPondAndConceptSources(selectedCases, options.inputsBaseDir);

  // 2. ComfyUI preflight BEFORE queueing ANY job (0 prompts queued on missing model/node).
  await preflightComfyModels(options.comfyUrl, inputs, { sets: options.sets, steps });
  if (options.checkOnly) {
    return { executedTries: 0, skippedTries: 0, outDir: options.outDir };
  }

  await mkdir(options.outDir, { recursive: true });
  const turn = options.turnDir ? cardTurn(options.turnDir, options.owner ?? 'trial-split-edits') : undefined;
  const holdTurn = turn ? () => turn.hold() : undefined;

  let executedTries = 0;
  let skippedTries = 0;

  try {
    // 3. Freeze concept picture per case and verify/write per-set manifest hashes.
    const conceptHashes: Record<string, string> = {};
    const frozenConcepts = new Map<string, { png: Buffer; rgba: Uint8Array; size: Dimensions }>();

    for (const c of selectedCases) {
      const frozenDir = join(options.outDir, c.name, 'frozen');
      await mkdir(frozenDir, { recursive: true });
      const frozenConceptPath = join(frozenDir, 'concept.png');

      let conceptPng: Buffer;
      if (preloadedConcepts[c.name]) {
        conceptPng = preloadedConcepts[c.name]!;
        if (!existsSync(frozenConceptPath)) await writeFile(frozenConceptPath, conceptPng);
      } else if (existsSync(frozenConceptPath)) {
        conceptPng = await readFile(frozenConceptPath);
      } else {
        const seed = c.conceptSeed ?? inputs.seeds[0]!;
        const clientId = `part1_${c.name}_concept_freeze`;
        const conceptJob = prepareConcept(
          {
            requestId: clientId,
            seed,
            workflow: { id: 'flux-concept', version: 'v1' },
            operation: { kind: 'concept', prompt: c.text, dimensions: conceptSize, references: [], instructions: conceptInstructions },
          },
          clientId,
        );
        const result = await executeComfyJob({
          comfyUrl: options.comfyUrl,
          pendingPath: join(frozenDir, 'concept.pending.json'),
          clientId,
          graph: conceptJob.graph,
          outputNode: conceptJob.output,
          holdTurn,
        });
        if (result.kind === 'oom') {
          throw new InterruptedError(`Concept freeze OOM for ${c.name}: ${result.message}`);
        }
        conceptPng = result.png;
        await writeFile(frozenConceptPath, conceptPng);
      }
      conceptHashes[c.name] = sha256(conceptPng);
      const decoded = await decodePngRgba(conceptPng);
      frozenConcepts.set(c.name, { png: conceptPng, ...decoded });
    }

    await verifyOrWriteManifest(options.outDir, inputs, options.sets, conceptHashes);

    // Run baseline first when present so frozen bare + layer-fill guide are generated from baseline seed 0.
    const orderedSets: ModelSet[] = [
      ...options.sets.filter(s => s === 'baseline'),
      ...options.sets.filter(s => s !== 'baseline'),
    ];

    for (const c of selectedCases) {
      const frozenDir = join(options.outDir, c.name, 'frozen');
      const concept = frozenConcepts.get(c.name)!;
      const words = removalWords(readDirection(c.text));

      const getFrozenBare = async (): Promise<{ png: Buffer; rgba: Uint8Array; rel: string }> => {
        const barePath = join(frozenDir, 'part1-bare.png');
        if (existsSync(barePath)) {
          const png = await readFile(barePath);
          const { rgba } = await decodePngRgba(png);
          return { png, rgba, rel: relative(options.outDir, barePath).replace(/\\/g, '/') };
        }
        return { png: concept.png, rgba: concept.rgba, rel: relative(options.outDir, join(frozenDir, 'concept.png')).replace(/\\/g, '/') };
      };

      const getFrozenLayerFillGuide = async (): Promise<{ guidePng: Buffer; guideRgba: Uint8Array; mask: Uint8Array; rel: string }> => {
        const guidePath = join(frozenDir, 'part1-layer-fill-guide.png');
        const maskPath = join(frozenDir, 'part1-layer-fill-mask.png');
        if (existsSync(guidePath) && existsSync(maskPath)) {
          const guidePng = await readFile(guidePath);
          const { rgba: guideRgba } = await decodePngRgba(guidePng);
          const mask = await decodePngMask(await readFile(maskPath));
          return { guidePng, guideRgba, mask, rel: relative(options.outDir, guidePath).replace(/\\/g, '/') };
        }
        // Build real hidden-area mask from frozen foreground mask (preferred) or explicit left/right regions.
        let hiddenMask: Uint8Array | undefined;
        const fgMaskPath = join(frozenDir, 'part1-foreground-mask.png');
        if (existsSync(fgMaskPath)) {
          const decodedMask = await decodePngMask(await readFile(fgMaskPath));
          if (decodedMask.includes(1)) hiddenMask = decodedMask;
        }
        if (!hiddenMask) {
          const explicit = [c.regions?.left, c.regions?.right].filter((r): r is Region => r !== undefined);
          if (explicit.length === 0) {
            throw new PreflightError(`Case "${c.name}" has neither frozen foreground mask nor explicit left/right regions for layer-fill`);
          }
          hiddenMask = maskFromRegions(explicit, concept.size);
        }
        const regions = fillRegions(hiddenMask, concept.size);
        // Use the app's exact `lightingGuide` (same pre-filled guide + alpha=0 mask used by `flux-layer-fill/v1`).
        const { guide } = lightingGuide(concept.rgba, concept.size, regions);
        const guidePng = await encodePngRgba(guide, concept.size);
        const mask = Uint8Array.from({ length: concept.size.width * concept.size.height }, (_, p) => (guide[p * 4 + 3] === 0 ? 1 : 0));
        await writeFile(guidePath, guidePng);
        await writeFile(maskPath, await encodePngMask(mask, concept.size));
        return { guidePng, guideRgba: guide, mask, rel: relative(options.outDir, guidePath).replace(/\\/g, '/') };
      };

      for (const modelSet of orderedSets) {
        for (const step of steps) {
          const stepDir = join(options.outDir, c.name, modelSet, step);
          await mkdir(stepDir, { recursive: true });

          for (const [seedIndex, seed] of inputs.seeds.entries()) {
            const recordPath = join(stepDir, `${seed}.json`);
            if (existsSync(recordPath)) {
              skippedTries++;
              continue;
            }

            const baseClient = `part1_${c.name}_${modelSet}_${step}_${seed}`;
            const conceptRel = relative(options.outDir, join(frozenDir, 'concept.png')).replace(/\\/g, '/');

            if (step === 'remove-foreground') {
              let state = startState(concept.rgba, concept.size);
              let totalSeconds = 0;
              let haveSeconds = true;
              let oomMessage: string | null = null;
              const explicitRegions = [c.regions?.left, c.regions?.right].filter((r): r is Region => r !== undefined);
              const targetMask = explicitRegions.length > 0 ? maskFromRegions(explicitRegions, concept.size) : undefined;
              const rawSteps: { inputRgba: Uint8Array; rawOutputRgba: Uint8Array }[] = [];

              for (const [objIdx, objPrompt] of words.objects.entries()) {
                const subClient = `${baseClient}_obj${objIdx}`;
                const stepInputRgba = state.bare;
                const uploadPng = await encodePngRgba(stepInputRgba, concept.size);
                const { graph, outputNode } = buildStepGraph(
                  modelSet,
                  step,
                  objPrompt,
                  seed + objIdx,
                  concept.size,
                  subClient,
                  inputs.workflowTemplates,
                );
                const result = await executeComfyJob({
                  comfyUrl: options.comfyUrl,
                  pendingPath: join(stepDir, `${seed}_obj${objIdx}.pending.json`),
                  clientId: subClient,
                  graph,
                  outputNode,
                  uploadBytes: uploadPng,
                  holdTurn,
                });
                if (result.kind === 'oom') {
                  oomMessage = result.message;
                  break;
                }
                if (result.seconds === null) haveSeconds = false;
                else totalSeconds += result.seconds;
                const decoded = await decodePngRgba(result.png);
                rawSteps.push({ inputRgba: stepInputRgba, rawOutputRgba: decoded.rgba });
                state = await applyStage(state, { stage: 'objects' }, concept.rgba, concept.size, [{ ...concept.size, pixels: decoded.rgba }]);
              }

              if (oomMessage !== null) {
                const rec: TryRecord = {
                  caseName: c.name, modelSet, step, seed, inputImageRel: conceptRel, outputImageRel: null,
                  seconds: null, oom: true, oomMessage, reelStatus: null, reelRefusal: null, reelReason: null,
                  outsideMaskMeanDiff: null, insideMaskMeanDiff: null, reassemblyDiff: null,
                  changedShare: null, medianWholeImageDiff: null, automatedFailure: `Out of memory: ${oomMessage}`,
                };
                await writeFile(recordPath, JSON.stringify(rec, null, 2));
                executedTries++;
                continue;
              }

              // Freeze baseline seed 0 bare + real foreground mask for subsequent steps.
              if (modelSet === 'baseline' && seedIndex === 0) {
                const barePath = join(frozenDir, 'part1-bare.png');
                const fgMaskPath = join(frozenDir, 'part1-foreground-mask.png');
                if (!existsSync(barePath)) await writeFile(barePath, await encodePngRgba(state.bare, concept.size));
                if (!existsSync(fgMaskPath) && state.gone) await writeFile(fgMaskPath, await encodePngMask(state.gone, concept.size));
              }

              const outPng = await encodePngRgba(state.bare, concept.size);
              const outPath = join(stepDir, `${seed}.png`);
              await writeFile(outPath, outPng);

              // Measure EVERY raw sequential edit output before `applyStage` masking so outside-mask drift/noise never hides.
              const stepMeasures = rawSteps.map(({ inputRgba, rawOutputRgba }) =>
                measureEditResult({
                  step,
                  inputRgba,
                  rawOutputRgba,
                  size: concept.size,
                  targetMask,
                  conceptRgba: inputRgba,
                }),
              );
              const finalMeasures = measureEditResult({
                step,
                inputRgba: concept.rgba,
                rawOutputRgba: state.bare,
                size: concept.size,
                targetMask,
                conceptRgba: concept.rgba,
              });
              const maxNullable = (vals: (number | null)[]) => {
                const nums = vals.filter((v): v is number => v !== null);
                return nums.length > 0 ? Math.max(...nums) : null;
              };
              const measures: EditMeasures = {
                outsideMaskMeanDiff: maxNullable(stepMeasures.map(m => m.outsideMaskMeanDiff)),
                insideMaskMeanDiff: finalMeasures.insideMaskMeanDiff,
                reassemblyDiff: maxNullable(stepMeasures.map(m => m.reassemblyDiff)),
                changedShare: Math.max(finalMeasures.changedShare, ...stepMeasures.map(m => m.changedShare)),
                medianWholeImageDiff: Math.max(finalMeasures.medianWholeImageDiff, ...stepMeasures.map(m => m.medianWholeImageDiff)),
                automatedFailure:
                  stepMeasures.map(m => m.automatedFailure).find((f): f is string => f !== null) ??
                  finalMeasures.automatedFailure,
              };

              const rec: TryRecord = {
                caseName: c.name, modelSet, step, seed, inputImageRel: conceptRel,
                outputImageRel: relative(options.outDir, outPath).replace(/\\/g, '/'),
                seconds: haveSeconds ? totalSeconds : null, oom: false, oomMessage: null,
                reelStatus: null, reelRefusal: null, reelReason: null,
                ...measures,
              };
              await writeFile(recordPath, JSON.stringify(rec, null, 2));
              executedTries++;
              continue;
            }

            if (step === 'reel-area') {
              const bare = await getFrozenBare();
              const key = chooseKeyColor(bare.rgba);
              const prompt = reelAreaPrompt(key.name);
              let graph: Graph;
              let outputNode: string;
              let uploadBytes: Uint8Array;

              if (modelSet === 'baseline' && !inputs.workflowTemplates?.[`${modelSet}:${step}`]) {
                // Reuse the app's exact `prepareLayer` for baseline `flux-reel-area/v1`.
                const prepared = await prepareLayer(
                  {
                    requestId: baseClient,
                    seed,
                    workflow: { id: 'flux-reel-area', version: 'v1' },
                    operation: { kind: 'reelArea', sourceId: c.name, dimensions: concept.size },
                  },
                  baseClient,
                  () => Promise.resolve({ source: bare.rgba }),
                  NEVER_ABORT,
                );
                graph = prepared.graph;
                outputNode = prepared.output;
                uploadBytes = prepared.upload?.bytes ?? bare.png;
              } else {
                const built = buildStepGraph(modelSet, step, prompt, seed, concept.size, baseClient, inputs.workflowTemplates);
                graph = built.graph;
                outputNode = built.outputNode;
                uploadBytes = bare.png;
              }

              const result = await executeComfyJob({
                comfyUrl: options.comfyUrl,
                pendingPath: join(stepDir, `${seed}.pending.json`),
                clientId: baseClient,
                graph,
                outputNode,
                uploadBytes,
                holdTurn,
              });
              if (result.kind === 'oom') {
                const rec: TryRecord = {
                  caseName: c.name, modelSet, step, seed, inputImageRel: bare.rel, outputImageRel: null,
                  seconds: null, oom: true, oomMessage: result.message, reelStatus: null, reelRefusal: null, reelReason: null,
                  outsideMaskMeanDiff: null, insideMaskMeanDiff: null, reassemblyDiff: null,
                  changedShare: null, medianWholeImageDiff: null, automatedFailure: `Out of memory: ${result.message}`,
                };
                await writeFile(recordPath, JSON.stringify(rec, null, 2));
                executedTries++;
                continue;
              }

              const outPath = join(stepDir, `${seed}.png`);
              await writeFile(outPath, result.png);
              const decoded = await decodePngRgba(result.png);
              const outcome = classifyReelAreaOutcome(bare.rgba, decoded.rgba, concept.size, key, {
                isPond: c.isPond,
                recordedOpening: c.regions?.opening,
              });

              const rec: TryRecord = {
                caseName: c.name, modelSet, step, seed, inputImageRel: bare.rel,
                outputImageRel: relative(options.outDir, outPath).replace(/\\/g, '/'),
                seconds: result.seconds, oom: false, oomMessage: null,
                reelStatus: outcome.status, reelRefusal: outcome.refusal, reelReason: outcome.reason,
                outsideMaskMeanDiff: null, insideMaskMeanDiff: null, reassemblyDiff: null,
                changedShare: null, medianWholeImageDiff: null,
                automatedFailure: outcome.status === 'failed' ? outcome.reason : null,
              };
              await writeFile(recordPath, JSON.stringify(rec, null, 2));
              executedTries++;
              continue;
            }

            if (step === 'remove-frame') {
              const bare = await getFrozenBare();
              const { graph, outputNode } = buildStepGraph(
                modelSet,
                step,
                words.frame,
                seed,
                concept.size,
                baseClient,
                inputs.workflowTemplates,
              );
              const result = await executeComfyJob({
                comfyUrl: options.comfyUrl,
                pendingPath: join(stepDir, `${seed}.pending.json`),
                clientId: baseClient,
                graph,
                outputNode,
                uploadBytes: bare.png,
                holdTurn,
              });
              if (result.kind === 'oom') {
                const rec: TryRecord = {
                  caseName: c.name, modelSet, step, seed, inputImageRel: bare.rel, outputImageRel: null,
                  seconds: null, oom: true, oomMessage: result.message, reelStatus: null, reelRefusal: null, reelReason: null,
                  outsideMaskMeanDiff: null, insideMaskMeanDiff: null, reassemblyDiff: null,
                  changedShare: null, medianWholeImageDiff: null, automatedFailure: `Out of memory: ${result.message}`,
                };
                await writeFile(recordPath, JSON.stringify(rec, null, 2));
                executedTries++;
                continue;
              }

              const outPath = join(stepDir, `${seed}.png`);
              await writeFile(outPath, result.png);
              const decoded = await decodePngRgba(result.png);
              const targetMask = c.regions?.frame ? maskFromRegions([c.regions.frame], concept.size) : undefined;
              const measures = measureEditResult({
                step,
                inputRgba: bare.rgba,
                rawOutputRgba: decoded.rgba,
                size: concept.size,
                targetMask,
                conceptRgba: bare.rgba,
              });

              const rec: TryRecord = {
                caseName: c.name, modelSet, step, seed, inputImageRel: bare.rel,
                outputImageRel: relative(options.outDir, outPath).replace(/\\/g, '/'),
                seconds: result.seconds, oom: false, oomMessage: null,
                reelStatus: null, reelRefusal: null, reelReason: null,
                ...measures,
              };
              await writeFile(recordPath, JSON.stringify(rec, null, 2));
              executedTries++;
              continue;
            }

            // layer-fill: every model set receives the EXACT same frozen `lightingGuide` PNG (with real alpha=0 mask).
            const guide = await getFrozenLayerFillGuide();
            const fillPrompt = fillWords(sceneryDirection('Background', c.text));
            const { graph, outputNode } = buildStepGraph(
              modelSet,
              step,
              fillPrompt,
              seed,
              concept.size,
              baseClient,
              inputs.workflowTemplates,
            );
            const result = await executeComfyJob({
              comfyUrl: options.comfyUrl,
              pendingPath: join(stepDir, `${seed}.pending.json`),
              clientId: baseClient,
              graph,
              outputNode,
              uploadBytes: guide.guidePng,
              holdTurn,
            });
            if (result.kind === 'oom') {
              const rec: TryRecord = {
                caseName: c.name, modelSet, step, seed, inputImageRel: guide.rel, outputImageRel: null,
                seconds: null, oom: true, oomMessage: result.message, reelStatus: null, reelRefusal: null, reelReason: null,
                outsideMaskMeanDiff: null, insideMaskMeanDiff: null, reassemblyDiff: null,
                changedShare: null, medianWholeImageDiff: null, automatedFailure: `Out of memory: ${result.message}`,
              };
              await writeFile(recordPath, JSON.stringify(rec, null, 2));
              executedTries++;
              continue;
            }

            const outPath = join(stepDir, `${seed}.png`);
            await writeFile(outPath, result.png);
            const decoded = await decodePngRgba(result.png);
            const measures = measureEditResult({
              step: 'layer-fill',
              inputRgba: concept.rgba,
              rawOutputRgba: decoded.rgba,
              size: concept.size,
              targetMask: guide.mask,
              conceptRgba: concept.rgba,
            });

            const rec: TryRecord = {
              caseName: c.name, modelSet, step, seed, inputImageRel: guide.rel,
              outputImageRel: relative(options.outDir, outPath).replace(/\\/g, '/'),
              seconds: result.seconds, oom: false, oomMessage: null,
              reelStatus: null, reelRefusal: null, reelReason: null,
              ...measures,
            };
            await writeFile(recordPath, JSON.stringify(rec, null, 2));
            executedTries++;
          }
        }
      }
    }
  } finally {
    await turn?.release();
  }

  return { executedTries, skippedTries, outDir: options.outDir };
}

// ---------------------------------------------------------------- evaluation & gate logic

export type TryVerdict = 'usable' | 'failed' | 'oom' | 'position_limit_refused' | 'pending_judgment' | 'missing';

export type EvaluatedTry = {
  record: TryRecord | null;
  verdict: TryVerdict;
  reason: string;
};

export type StepGateResult = {
  status: 'pass' | 'fail' | 'pending' | 'incomplete';
  reason: string;
  pondDecisionNeeded: boolean;
  excludedPositionLimitTries: { baseline: number; candidate: number };
  comparedUsable: { baseline: number; candidate: number };
};

export type SplitEditsReport = {
  inputs: SplitEditInputs;
  tries: Record<string, EvaluatedTry>;
  steps: Record<Part1Step, { set1: StepGateResult; set2: StepGateResult }>;
  set2NeededSteps: Part1Step[];
};

function evaluateSingleTry(record: TryRecord | null, judgment?: z.infer<typeof TryJudgmentSchema>): EvaluatedTry {
  if (!record) return { record: null, verdict: 'missing', reason: 'Not yet run' };
  if (record.oom) return { record, verdict: 'oom', reason: record.oomMessage ?? 'Out of memory' };

  if (record.step === 'reel-area') {
    if (record.reelStatus === 'accepted') return { record, verdict: 'usable', reason: 'Accepted by findReelArea' };
    if (record.reelStatus === 'position_limit_refused') {
      return { record, verdict: 'position_limit_refused', reason: record.reelReason ?? POND_POSITION_LIMIT_REASON };
    }
    return { record, verdict: 'failed', reason: record.reelReason ?? 'Refused by findReelArea' };
  }

  if (record.automatedFailure) {
    return { record, verdict: 'failed', reason: record.automatedFailure };
  }

  const needsEmptied = record.step === 'remove-foreground' || record.step === 'remove-frame';
  const overall = judgment?.overallUsable;
  const emptied = judgment?.emptiedBackgroundUsable;

  if (overall === false || (needsEmptied && emptied === false)) {
    return { record, verdict: 'failed', reason: judgment?.notes || 'Rejected in human picture review' };
  }
  if (overall !== true || (needsEmptied && emptied !== true)) {
    return { record, verdict: 'pending_judgment', reason: 'Awaiting human picture judgment' };
  }
  return { record, verdict: 'usable', reason: 'Passed automated checks and human picture review' };
}

function evaluateStepGate(
  step: Part1Step,
  candidateSet: 'set1' | 'set2',
  inputs: SplitEditInputs,
  tries: Record<string, EvaluatedTry>,
): StepGateResult {
  const key = (caseName: string, set: ModelSet, seed: number) => `${caseName}/${set}/${step}/${seed}`;
  let excludedBaseline = 0;
  let excludedCandidate = 0;
  let pondDecisionNeeded = false;

  for (const c of inputs.cases) {
    for (const seed of inputs.seeds) {
      const b = tries[key(c.name, 'baseline', seed)]!;
      const cand = tries[key(c.name, candidateSet, seed)]!;
      if (cand.verdict === 'oom') {
        return {
          status: 'fail',
          reason: `Out of memory in ${c.name} seed ${seed}: ${cand.reason}`,
          pondDecisionNeeded: false,
          excludedPositionLimitTries: { baseline: excludedBaseline, candidate: excludedCandidate },
          comparedUsable: { baseline: 0, candidate: 0 },
        };
      }
      if (b.verdict === 'missing' || cand.verdict === 'missing') {
        return {
          status: 'incomplete',
          reason: `Missing tries for ${c.name} seed ${seed}`,
          pondDecisionNeeded: false,
          excludedPositionLimitTries: { baseline: excludedBaseline, candidate: excludedCandidate },
          comparedUsable: { baseline: 0, candidate: 0 },
        };
      }
      if (b.verdict === 'pending_judgment' || cand.verdict === 'pending_judgment') {
        return {
          status: 'pending',
          reason: `Awaiting human picture judgment (${c.name} seed ${seed})`,
          pondDecisionNeeded: false,
          excludedPositionLimitTries: { baseline: excludedBaseline, candidate: excludedCandidate },
          comparedUsable: { baseline: 0, candidate: 0 },
        };
      }
    }
  }

  let baselineUsableTotal = 0;
  let candidateUsableTotal = 0;
  const failedCases: string[] = [];

  for (const c of inputs.cases) {
    const bTries = inputs.seeds.map(seed => tries[key(c.name, 'baseline', seed)]!);
    const cTries = inputs.seeds.map(seed => tries[key(c.name, candidateSet, seed)]!);

    const bPosLimit = bTries.filter(t => t.verdict === 'position_limit_refused').length;
    const cPosLimit = cTries.filter(t => t.verdict === 'position_limit_refused').length;
    const bUsable = bTries.filter(t => t.verdict === 'usable').length;
    const cUsable = cTries.filter(t => t.verdict === 'usable').length;

    excludedBaseline += bPosLimit;
    excludedCandidate += cPosLimit;

    // Planner Ruling point 4: pond reel-area with 0 accepted tries and >= 1 position-limit refusal
    // is "needs a decision" and excluded from Set 2 triggering; comparisons count only non-position-limit tries.
    if (step === 'reel-area' && c.isPond && ((bUsable === 0 && bPosLimit > 0) || (cUsable === 0 && cPosLimit > 0))) {
      pondDecisionNeeded = true;
      continue;
    }

    baselineUsableTotal += bUsable;
    candidateUsableTotal += cUsable;
    if (cUsable < 1) {
      failedCases.push(c.name);
    }
  }

  if (failedCases.length > 0) {
    return {
      status: 'fail',
      reason: `Zero usable tries in: ${failedCases.join(', ')}`,
      pondDecisionNeeded,
      excludedPositionLimitTries: { baseline: excludedBaseline, candidate: excludedCandidate },
      comparedUsable: { baseline: baselineUsableTotal, candidate: candidateUsableTotal },
    };
  }
  if (candidateUsableTotal < baselineUsableTotal - 1) {
    return {
      status: 'fail',
      reason: `Aggregate usable ${candidateUsableTotal} is more than 1 behind baseline ${baselineUsableTotal}`,
      pondDecisionNeeded,
      excludedPositionLimitTries: { baseline: excludedBaseline, candidate: excludedCandidate },
      comparedUsable: { baseline: baselineUsableTotal, candidate: candidateUsableTotal },
    };
  }
  return {
    status: 'pass',
    reason: pondDecisionNeeded
      ? `Passed on non-pond cases (${candidateUsableTotal} vs baseline ${baselineUsableTotal}); pond reel-area needs a decision`
      : `Passed (${candidateUsableTotal} vs baseline ${baselineUsableTotal})`,
    pondDecisionNeeded,
    excludedPositionLimitTries: { baseline: excludedBaseline, candidate: excludedCandidate },
    comparedUsable: { baseline: baselineUsableTotal, candidate: candidateUsableTotal },
  };
}

export async function evaluateSplitEdits(
  outDir: string,
  inputs: SplitEditInputs,
  judgments?: HumanJudgments,
): Promise<SplitEditsReport> {
  const parsedInputs = SplitEditInputsSchema.parse(inputs);
  let resolvedJudgments = judgments;
  if (!resolvedJudgments) {
    const defaultJudgmentsPath = join(outDir, 'judgments.json');
    if (existsSync(defaultJudgmentsPath)) {
      resolvedJudgments = HumanJudgmentsSchema.parse(JSON.parse(await readFile(defaultJudgmentsPath, 'utf8')));
    }
  }

  const tries: Record<string, EvaluatedTry> = {};
  for (const c of parsedInputs.cases) {
    for (const modelSet of MODEL_SETS) {
      for (const step of PART1_STEPS) {
        for (const seed of parsedInputs.seeds) {
          const id = `${c.name}/${modelSet}/${step}/${seed}`;
          const recPath = join(outDir, c.name, modelSet, step, `${seed}.json`);
          const rec = existsSync(recPath)
            ? TryRecordSchema.parse(JSON.parse(await readFile(recPath, 'utf8')))
            : null;
          tries[id] = evaluateSingleTry(rec, resolvedJudgments?.[id]);
        }
      }
    }
  }

  const steps = {
    'remove-foreground': {
      set1: evaluateStepGate('remove-foreground', 'set1', parsedInputs, tries),
      set2: evaluateStepGate('remove-foreground', 'set2', parsedInputs, tries),
    },
    'reel-area': {
      set1: evaluateStepGate('reel-area', 'set1', parsedInputs, tries),
      set2: evaluateStepGate('reel-area', 'set2', parsedInputs, tries),
    },
    'remove-frame': {
      set1: evaluateStepGate('remove-frame', 'set1', parsedInputs, tries),
      set2: evaluateStepGate('remove-frame', 'set2', parsedInputs, tries),
    },
    'layer-fill': {
      set1: evaluateStepGate('layer-fill', 'set1', parsedInputs, tries),
      set2: evaluateStepGate('layer-fill', 'set2', parsedInputs, tries),
    },
  };

  // Set 2 is downloaded ONLY for steps where Set 1 definitively failed (never pending, incomplete, or pond needs-a-decision).
  const set2NeededSteps = PART1_STEPS.filter(step => steps[step].set1.status === 'fail');
  return { inputs: parsedInputs, tries, steps, set2NeededSteps };
}

// ---------------------------------------------------------------- plain comparison HTML page

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function fmtNum(value: number | null | undefined, suffix = ''): string {
  return value === null || value === undefined ? 'not measured' : `${value.toFixed(2)}${suffix}`;
}

async function thumbDataUri(outDir: string, relPath: string | null | undefined): Promise<string | null> {
  if (!relPath) return null;
  const abs = join(outDir, relPath);
  if (!existsSync(abs)) return null;
  const jpg = await sharp(abs).resize({ width: 320, withoutEnlargement: true }).jpeg({ quality: 78 }).toBuffer();
  return `data:image/jpeg;base64,${jpg.toString('base64')}`;
}

export async function renderComparisonPage(outDir: string, report: SplitEditsReport): Promise<string> {
  const thumbCache = new Map<string, string | null>();
  const getThumb = async (rel: string | null | undefined) => {
    if (!rel) return null;
    if (!thumbCache.has(rel)) thumbCache.set(rel, await thumbDataUri(outDir, rel));
    return thumbCache.get(rel) ?? null;
  };

  const summaryRows = PART1_STEPS.map(step => {
    const s1 = report.steps[step].set1;
    const s2 = report.steps[step].set2;
    const excludedNote =
      s1.excludedPositionLimitTries.baseline > 0 || s1.excludedPositionLimitTries.candidate > 0
        ? ` (excluded position-limit tries: baseline ${s1.excludedPositionLimitTries.baseline}, set1 ${s1.excludedPositionLimitTries.candidate})`
        : '';
    return `<tr>
      <td><strong>${escapeHtml(step)}</strong></td>
      <td><span class="badge ${s1.status}">${escapeHtml(s1.status)}</span> ${escapeHtml(s1.reason)}${escapeHtml(excludedNote)}</td>
      <td><span class="badge ${s2.status}">${escapeHtml(s2.status)}</span> ${escapeHtml(s2.reason)}</td>
      <td>${s1.pondDecisionNeeded ? '<strong>Pond: needs a decision</strong>' : '—'}</td>
    </tr>`;
  }).join('\n');

  const sections: string[] = [];
  for (const c of report.inputs.cases) {
    const conceptRel = `${c.name}/frozen/concept.png`;
    const conceptThumb = await getThumb(conceptRel);
    const stepBlocks: string[] = [];

    for (const step of PART1_STEPS) {
      const rows: string[] = [];
      for (const seed of report.inputs.seeds) {
        const baselineEval = report.tries[`${c.name}/baseline/${step}/${seed}`]!;
        const set1Eval = report.tries[`${c.name}/set1/${step}/${seed}`]!;
        const set2Eval = report.tries[`${c.name}/set2/${step}/${seed}`]!;
        const inputRel = baselineEval.record?.inputImageRel ?? set1Eval.record?.inputImageRel ?? conceptRel;
        const inputThumb = await getThumb(inputRel);

        const renderCell = async (label: string, ev: EvaluatedTry) => {
          const rec = ev.record;
          const imgRel = rec?.outputImageRel ?? null;
          const thumb = await getThumb(imgRel);
          const imgHtml = thumb && imgRel
            ? `<a href="${escapeHtml(imgRel)}"><img src="${thumb}" alt="${escapeHtml(label)}"></a>`
            : `<div class="empty">${escapeHtml(ev.verdict)}</div>`;
          const metricsHtml = rec
            ? `<dl class="metrics">
                <dt>Seconds</dt><dd>${fmtNum(rec.seconds, 's')}</dd>
                <dt>Reassembly</dt><dd>${fmtNum(rec.reassemblyDiff, '/255')}</dd>
                <dt>Outside diff</dt><dd>${fmtNum(rec.outsideMaskMeanDiff, '/255')}</dd>
                <dt>Inside diff</dt><dd>${fmtNum(rec.insideMaskMeanDiff, '/255')}</dd>
                <dt>Changed</dt><dd>${rec.changedShare === null ? 'not measured' : `${(rec.changedShare * 100).toFixed(1)}%`}</dd>
                <dt>Reel check</dt><dd>${escapeHtml(rec.reelStatus ?? 'not measured')}</dd>
              </dl>`
            : '<p class="muted">Not run (not measured)</p>';
          return `<td class="cell">
            <div class="verdict"><span class="badge ${ev.verdict}">${escapeHtml(ev.verdict)}</span></div>
            ${imgHtml}
            <p class="reason">${escapeHtml(ev.reason)}</p>
            ${metricsHtml}
          </td>`;
        };

        const inputHtml = inputThumb
          ? `<a href="${escapeHtml(inputRel)}"><img src="${inputThumb}" alt="Input"></a>`
          : '<div class="empty">missing</div>';

        rows.push(`<tr>
          <td class="cell"><strong>Seed ${seed}</strong><br>${inputHtml}<div class="muted">${escapeHtml(inputRel)}</div></td>
          ${await renderCell('Baseline', baselineEval)}
          ${await renderCell('Set 1', set1Eval)}
          ${await renderCell('Set 2', set2Eval)}
        </tr>`);
      }

      const pondBanner =
        step === 'reel-area' && c.isPond && report.steps['reel-area'].set1.pondDecisionNeeded
          ? '<p class="notice"><strong>Pond reel-area: needs a decision.</strong> No accepted try and at least one try refused only by the app\'s vertical position limit. Set 2 is not downloaded for this.</p>'
          : '';

      stepBlocks.push(`<section class="step">
        <h3>${escapeHtml(c.name)} — ${escapeHtml(step)}</h3>
        ${pondBanner}
        <table>
          <thead><tr><th>Input / Concept</th><th>Baseline</th><th>Set 1</th><th>Set 2</th></tr></thead>
          <tbody>${rows.join('\n')}</tbody>
        </table>
      </section>`);
    }

    sections.push(`<section class="case">
      <h2>Case: ${escapeHtml(c.name)} (${c.grid.columns}×${c.grid.rows}${c.isPond ? ', pond' : ''})</h2>
      ${conceptThumb ? `<p>Concept: <a href="${escapeHtml(conceptRel)}"><img class="mini" src="${conceptThumb}" alt="Concept"></a></p>` : ''}
      ${stepBlocks.join('\n')}
    </section>`);
  }

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Scenaria Part 1 Split Edits Comparison</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 20px; background: #14161a; color: #e8ecf1; }
  h1, h2, h3 { margin: 16px 0 8px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 20px; }
  th, td { border: 1px solid #2c313a; padding: 8px; vertical-align: top; text-align: left; }
  th { background: #1e222a; }
  img { max-width: 300px; height: auto; display: block; border: 1px solid #39404d; }
  img.mini { max-width: 220px; }
  .badge { display: inline-block; padding: 2px 6px; border-radius: 4px; font-size: 12px; font-weight: 600; }
  .usable, .pass { background: #1f5132; color: #b7f5ce; }
  .failed, .fail, .oom { background: #5c1f24; color: #ffc2c7; }
  .pending_judgment, .pending, .position_limit_refused { background: #5c4714; color: #ffe7a8; }
  .missing, .incomplete { background: #2d323c; color: #b3bac6; }
  .notice { background: #3b2f10; border: 1px solid #8a6c1e; padding: 10px; border-radius: 6px; }
  .metrics { display: grid; grid-template-columns: auto 1fr; gap: 2px 8px; font-size: 12px; margin: 6px 0 0; }
  .metrics dt { color: #9aa4b2; }
  .metrics dd { margin: 0; }
  .reason { font-size: 12px; color: #c7d0dc; margin: 6px 0; }
  .muted { font-size: 12px; color: #8c96a4; }
  .empty { width: 200px; height: 112px; display: flex; align-items: center; justify-content: center; background: #1c2028; color: #8c96a4; }
  a { color: #82b4ff; }
</style>
</head>
<body>
  <h1>Scenaria Slice 3 — Part 1 Split Edits Comparison</h1>
  <p>Set 2 needed steps: <strong>${report.set2NeededSteps.length ? escapeHtml(report.set2NeededSteps.join(', ')) : 'none'}</strong></p>
  <table>
    <thead><tr><th>Step</th><th>Set 1 vs Baseline</th><th>Set 2 vs Baseline</th><th>Pond Note</th></tr></thead>
    <tbody>${summaryRows}</tbody>
  </table>
  ${sections.join('\n')}
</body>
</html>`;

  const outPath = join(outDir, 'comparison.html');
  await mkdir(outDir, { recursive: true });
  await writeFile(outPath, html, 'utf8');
  return outPath;
}

// ---------------------------------------------------------------- CLI

export async function runCli(argv: readonly string[]): Promise<void> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      comfy: { type: 'string' },
      inputs: { type: 'string' },
      out: { type: 'string' },
      part: { type: 'string', default: 'run' },
      sets: { type: 'string' },
      steps: { type: 'string' },
      only: { type: 'string' },
      'check-only': { type: 'boolean', default: false },
      judgments: { type: 'string' },
      turn: { type: 'string' },
      owner: { type: 'string', default: 'trial-split-edits' },
    },
  });

  if (!values.inputs || !values.out) {
    throw new Error('Supply --inputs FILE and --out DIRECTORY.');
  }
  const inputsPath = resolve(values.inputs);
  const outDir = resolve(values.out);
  const inputs = SplitEditInputsSchema.parse(JSON.parse(await readFile(inputsPath, 'utf8')));
  const part = z.enum(['check', 'run', 'set1', 'set2', 'page']).parse(values.part);

  if (part === 'page') {
    const judgments = values.judgments
      ? HumanJudgmentsSchema.parse(JSON.parse(await readFile(resolve(values.judgments), 'utf8')))
      : undefined;
    const report = await evaluateSplitEdits(outDir, inputs, judgments);
    const pagePath = await renderComparisonPage(outDir, report);
    console.log(`Rendered comparison page: ${pagePath}`);
    return;
  }

  if (!values.comfy || !/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(values.comfy)) {
    throw new Error('Supply --comfy http://127.0.0.1:PORT for check/run/set1/set2.');
  }

  const defaultSets: ModelSet[] =
    part === 'set2' ? ['set2'] : part === 'set1' ? ['set1'] : ['baseline', 'set1'];
  const sets: ModelSet[] = values.sets
    ? values.sets.split(',').map(s => z.enum(MODEL_SETS).parse(s.trim()))
    : defaultSets;
  const steps: Part1Step[] | undefined = values.steps
    ? values.steps.split(',').map(s => z.enum(PART1_STEPS).parse(s.trim()))
    : undefined;
  const onlyCases = values.only ? values.only.split(',').map(s => s.trim()).filter(Boolean) : undefined;
  const checkOnly = Boolean(values['check-only']) || part === 'check';

  const summary = await runSplitEditsTrial({
    comfyUrl: values.comfy,
    inputs,
    outDir,
    sets,
    steps,
    onlyCases,
    checkOnly,
    turnDir: values.turn,
    owner: values.owner,
    inputsBaseDir: dirname(inputsPath),
  });

  if (checkOnly) {
    console.log(`Preflight OK for sets=${sets.join(',')}, steps=${(steps ?? PART1_STEPS).join(',')}`);
    return;
  }

  const judgments = values.judgments
    ? HumanJudgmentsSchema.parse(JSON.parse(await readFile(resolve(values.judgments), 'utf8')))
    : undefined;
  const report = await evaluateSplitEdits(outDir, inputs, judgments);
  const pagePath = await renderComparisonPage(outDir, report);
  console.log(
    `Part 1 finished: executed=${summary.executedTries} skipped=${summary.skippedTries} set2Needed=${report.set2NeededSteps.join(',') || 'none'} page=${pagePath}`,
  );
}

if (import.meta.main) {
  await runCli(process.argv.slice(2));
}
