// Test whether license-compatible models can build a whole game from one concept. Trial code: the app never imports it.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { z } from 'zod';
import { readDirection, sceneryDirection } from '../worker/directions.ts';
import { removalWords } from '../../../libs/scenaria/concept-layers/assembly.ts';
import type { Dimensions, Region } from '../../../libs/scenaria/contracts/index.ts';
import {
  fillWords,
  lookupConceptLayerStage,
  lookupLayer,
  prepareConcept,
  reelAreaPrompt,
  type Graph,
} from '../../../libs/scenaria/provider/workflows.ts';

export const ModelSet = z.enum(['baseline', 'set1', 'set2']);
export type ModelSet = z.infer<typeof ModelSet>;

export const Part1Step = z.enum(['reel-area', 'remove-foreground', 'remove-frame', 'layer-fill']);
export type Part1Step = z.infer<typeof Part1Step>;
export const part1Steps = Part1Step.options;

export const Part2Step = z.enum([
  'concept-guide',
  'find-cut',
  'thin-frame',
  'empty-host',
  'empty-frame',
  'symbols-from-frame',
  'hidden-part',
  'margin',
  'symbol-sheet',
  'logo',
  'bonus-piece',
  'bonus-background',
  'upright-background',
  'enlarge',
]);
export type Part2Step = z.infer<typeof Part2Step>;
export const part2Steps = Part2Step.options;

/** The pond concept has no grid, no symbols and no bottom reel edge, so it runs only this subset in Part 2. */
export const pondAllowedPart2Steps: readonly Part2Step[] = Object.freeze([
  'find-cut',
  'empty-host',
  'empty-frame',
  'hidden-part',
  'margin',
  'enlarge',
]);

export type TrialStep = Part1Step | Part2Step;
export type TrialPart = 'part1' | 'part2';
export type StepInputKind = 'none' | 'concept' | 'cut-frame' | 'emptied-bg' | 'cut-symbols';

export const ModelFileReq = z.strictObject({
  folder: z.string().min(1),
  file: z.string().min(1),
});
export type ModelFileReq = z.infer<typeof ModelFileReq>;

export const WorkflowTemplate = z.strictObject({
  graph: z.record(z.string(), z.object({ class_type: z.string(), inputs: z.record(z.string(), z.unknown()) })),
  outputNode: z.string().min(1),
  models: z.array(ModelFileReq),
  nodes: z.array(z.string()).optional(),
});
export type WorkflowTemplate = z.infer<typeof WorkflowTemplate>;

export const CaseSpec = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string().min(1),
  style: z.string().min(1),
  prompt: z.string().min(1),
  grid: z.strictObject({ columns: z.int().min(1), rows: z.int().min(1) }),
  windowKind: z.enum(['single', 'per-cell']),
  isPond: z.boolean(),
  conceptPicturePath: z.string().optional(),
});
export type CaseSpec = z.infer<typeof CaseSpec>;

export const TrialInputs = z.strictObject({
  seeds: z.array(z.int().nonnegative()).min(1),
  cases: z.array(CaseSpec).min(1),
  part1Steps: z.array(Part1Step).optional(),
  part2Steps: z.array(Part2Step).optional(),
  allowTryOut: z.boolean().optional(),
  workflowTemplates: z.record(z.string(), WorkflowTemplate).optional(),
});
export type TrialInputs = z.infer<typeof TrialInputs>;

export const StepUsabilityRule = z.strictObject({
  requiresHumanJudgment: z.boolean(),
  description: z.string().min(1),
});

export const PassCriteria = z.strictObject({
  minUsableTriesPerCase: z.literal(1),
  maxUsableDropVsBaseline: z.literal(1),
  maxWindowEdgeErrorPx: z.literal(8),
  minWindowOpenWidthShare: z.literal(0.8),
  minWindowOpenHeightShare: z.literal(0.75),
  minOpeningHeightShare: z.literal(0.58),
  minOpeningWidthPerColShare: z.literal(0.11),
  maxOpeningWidthShare: z.literal(0.55),
  maxReassembledDiff: z.literal(3.1),
  requireFourSidedReelEdge: z.literal(true),
  requireNoOom: z.literal(true),
  logoSpellingIsPassMark: z.literal(false),
  stepRules: z.record(z.string(), StepUsabilityRule),
});
export type PassCriteria = z.infer<typeof PassCriteria>;

const allStepsList: readonly TrialStep[] = [...part1Steps, ...part2Steps];

function defaultStepRules(): Record<string, z.infer<typeof StepUsabilityRule>> {
  const rules: Record<string, z.infer<typeof StepUsabilityRule>> = {};
  for (const step of allStepsList) {
    const humanSteps = new Set<string>(['empty-host', 'empty-frame', 'margin', 'enlarge', 'find-cut', 'hidden-part', 'thin-frame', 'symbols-from-frame', 'symbol-sheet', 'logo', 'bonus-piece', 'bonus-background', 'upright-background']);
    rules[step] = {
      requiresHumanJudgment: humanSteps.has(step),
      description: step === 'concept-guide'
        ? 'Every window edge within 8px of guide, >=80%x75% open share, >=58% height & >=11%/col (cap 55%) opening, 4-sided reel edge, non-blank.'
        : 'Non-blank output matching expected dimensions, no OOM, reassembly diff <= 3.1 where applicable, and human usability verdict where required.',
    };
  }
  return rules;
}

export const defaultCriteria: PassCriteria = Object.freeze({
  minUsableTriesPerCase: 1,
  maxUsableDropVsBaseline: 1,
  maxWindowEdgeErrorPx: 8,
  minWindowOpenWidthShare: 0.8,
  minWindowOpenHeightShare: 0.75,
  minOpeningHeightShare: 0.58,
  minOpeningWidthPerColShare: 0.11,
  maxOpeningWidthShare: 0.55,
  maxReassembledDiff: 3.1,
  requireFourSidedReelEdge: true,
  requireNoOom: true,
  logoSpellingIsPassMark: false,
  stepRules: defaultStepRules(),
});

export const HumanJudgment = z.strictObject({
  caseId: z.string().min(1),
  step: z.string().min(1),
  modelSet: ModelSet,
  seed: z.int().nonnegative(),
  overallUsable: z.boolean().nullable(),
  emptiedBackgroundUsable: z.boolean().nullable(),
  marginSeamsClean: z.boolean().nullable(),
  piecesStandClear: z.boolean().nullable(),
  facesClearAfterEnlarge: z.boolean().nullable(),
  humanReelEdgeBounded: z.boolean().nullable().optional(),
  logoSpellingNote: z.string(),
  notes: z.string(),
});
export type HumanJudgment = z.infer<typeof HumanJudgment>;

export class MissingModelsError extends Error {
  readonly missing: string[];

  constructor(missing: string[]) {
    super(`Missing ComfyUI model(s) or node(s) (no downloads allowed): ${missing.join(', ')}`);
    this.name = 'MissingModelsError';
    this.missing = missing;
  }
}

export class InputMismatchError extends Error {
  constructor(expected: string, actual: string) {
    super(`Input identity mismatch in output directory: expected ${expected}, got ${actual}`);
    this.name = 'InputMismatchError';
  }
}

export class MissingStepInputError extends Error {
  constructor(caseId: string, step: TrialStep, inputKind: StepInputKind) {
    super(`Missing required input (${inputKind}) for case "${caseId}" at step "${step}"`);
    this.name = 'MissingStepInputError';
  }
}

export const defaultDimensions: Readonly<Dimensions> = Object.freeze({ width: 1152, height: 672 });

/** Default four-case matrix: three new made-up games plus the garden pond. */
export function defaultCases(): CaseSpec[] {
  return [
    {
      id: 'dark-realistic',
      title: 'Dark Realistic Ruin',
      style: 'dark realistic painted slot art, rich stone and gold',
      prompt: 'Ancient sunken temple vault with carved basalt frame, glowing torches, guardian statue on the left and treasure urn on the right.',
      grid: { columns: 5, rows: 3 },
      windowKind: 'per-cell',
      isPond: false,
    },
    {
      id: 'cartoon-large',
      title: 'Cartoon Harbor',
      style: 'bright stylized cartoon illustration, crisp silhouettes',
      prompt: 'Sunny pirate dock with rope-bound timber frame, seagull captain on the left and barrel of coins on the right.',
      grid: { columns: 6, rows: 5 },
      windowKind: 'single',
      isPond: false,
    },
    {
      id: 'mid-style',
      title: 'Clockwork Conservatory',
      style: 'semi-realistic painterly steampunk illustration',
      prompt: 'Brass greenhouse atrium with thin filigree frame, automaton owl on the left and glowing terrarium on the right.',
      grid: { columns: 3, rows: 3 },
      windowKind: 'single',
      isPond: false,
    },
    {
      id: 'pond',
      title: 'Garden Pond',
      style: 'dusk painted garden pond',
      prompt: 'Carved dark wood frame with gold corners on stone pillars over a formal garden pond with two copper lanterns.',
      grid: { columns: 5, rows: 3 },
      windowKind: 'single',
      isPond: true,
    },
  ];
}

/** Returns the steps applicable to a case in the given part, enforcing pond exceptions. */
export function stepsForCase(spec: CaseSpec, part: TrialPart, inputs?: TrialInputs): TrialStep[] {
  if (part === 'part1') {
    return [...(inputs?.part1Steps ?? part1Steps)];
  }
  const requested = inputs?.part2Steps ?? [...part2Steps];
  if (!spec.isPond) return requested;
  const allowed = new Set<string>(pondAllowedPart2Steps);
  return requested.filter(step => allowed.has(step));
}

export function stepInputKind(step: TrialStep): StepInputKind {
  switch (step) {
    case 'concept-guide':
      return 'none';
    case 'thin-frame':
    case 'symbols-from-frame':
      return 'cut-frame';
    case 'margin':
    case 'enlarge':
      return 'emptied-bg';
    case 'symbol-sheet':
      return 'cut-symbols';
    default:
      return 'concept';
  }
}

type StepModelProfile = {
  models: ModelFileReq[];
  nodes: string[];
};

const fluxDevModel: ModelFileReq = { folder: 'checkpoints', file: 'flux1-dev-fp8.safetensors' };
const kontextModel: ModelFileReq = { folder: 'diffusion_models', file: 'flux1-dev-kontext_fp8_scaled.safetensors' };
const samModel: ModelFileReq = { folder: 'checkpoints', file: 'sam3.1_multiplex_fp16.safetensors' };
const birefModel: ModelFileReq = { folder: 'rmbg', file: 'BiRefNet/BiRefNet-general.safetensors' };

const kleinModels: ModelFileReq[] = [
  { folder: 'diffusion_models', file: 'flux-2-klein-4b.safetensors' },
  { folder: 'text_encoders', file: 'qwen_3_4b_fp4_flux2.safetensors' },
  { folder: 'vae', file: 'flux2-vae.safetensors' },
];

const zImageModels: ModelFileReq[] = [
  { folder: 'diffusion_models', file: 'z_image_turbo_int8_convrot.safetensors' },
  { folder: 'model_patches', file: 'Z-Image-Turbo-Fun-Controlnet-Union-2.1-2602-8steps.safetensors' },
  { folder: 'text_encoders', file: 'qwen_3_4b_fp4_mixed.safetensors' },
  { folder: 'vae', file: 'ae.safetensors' },
];

const qwen2512Models: ModelFileReq[] = [
  { folder: 'diffusion_models', file: 'qwen-image-2512-gguf.gguf' },
  { folder: 'controlnet', file: 'qwen-image-2512-controlnet.safetensors' },
  { folder: 'text_encoders', file: 'qwen_2.5_vl_7b_fp8_scaled.safetensors' },
  { folder: 'vae', file: 'qwen_image_vae.safetensors' },
];

const qwenEditModels: ModelFileReq[] = [
  { folder: 'diffusion_models', file: 'qwen-image-edit-2511-gguf.gguf' },
  { folder: 'loras', file: 'qwen-image-edit-2511-lightning-4step.safetensors' },
  { folder: 'text_encoders', file: 'qwen_2.5_vl_7b_fp8_scaled.safetensors' },
  { folder: 'vae', file: 'qwen_image_vae.safetensors' },
];

/** Exact folder, filename, and ComfyUI node requirements for each step and model set. */
export function requirementsForStep(step: TrialStep, modelSet: ModelSet): StepModelProfile {
  if (step === 'find-cut') {
    return { models: [samModel, birefModel], nodes: ['CheckpointLoaderSimple', 'LoadImage', 'BiRefNetRMBG', 'SaveImage'] };
  }
  if (step === 'enlarge') {
    const file = modelSet === 'baseline'
      ? '4x-UltraSharp.pth'
      : modelSet === 'set1'
        ? '4xNomos2_realplksr_dysample.safetensors'
        : '4xNomos8kHAT-L_otf.pth';
    return {
      models: [{ folder: 'upscale_models', file }],
      nodes: ['LoadImage', 'UpscaleModelLoader', 'ImageUpscaleWithModel', 'SaveImage'],
    };
  }
  if (modelSet === 'baseline') {
    if (step === 'reel-area' || step === 'remove-foreground' || step === 'remove-frame' || step === 'thin-frame' || step === 'symbols-from-frame') {
      return {
        models: [fluxDevModel, kontextModel],
        nodes: ['CheckpointLoaderSimple', 'UNETLoader', 'CLIPTextEncode', 'FluxGuidance', 'LoadImage', 'VAEEncode', 'ReferenceLatent', 'KSampler', 'VAEDecode', 'SaveImage'],
      };
    }
    if (step === 'layer-fill') {
      return {
        models: [fluxDevModel, kontextModel],
        nodes: ['CheckpointLoaderSimple', 'UNETLoader', 'CLIPTextEncode', 'FluxGuidance', 'LoadImage', 'VAEEncode', 'SetLatentNoiseMask', 'ReferenceLatent', 'KSampler', 'VAEDecode', 'SaveImage'],
      };
    }
    return {
      models: [fluxDevModel],
      nodes: ['CheckpointLoaderSimple', 'CLIPTextEncode', 'FluxGuidance', 'EmptySD3LatentImage', 'KSampler', 'VAEDecode', 'SaveImage'],
    };
  }

  const isMaskOrGen = step === 'concept-guide' || step === 'layer-fill' || step === 'margin' || step === 'symbol-sheet'
    || step === 'logo' || step === 'bonus-background' || step === 'upright-background';

  if (modelSet === 'set1') {
    if (isMaskOrGen) {
      return {
        models: zImageModels,
        nodes: ['UNETLoader', 'CLIPLoader', 'VAELoader', 'ModelPatchLoader', 'CLIPTextEncode', 'KSampler', 'VAEDecode', 'SaveImage'],
      };
    }
    return {
      models: kleinModels,
      nodes: ['UNETLoader', 'CLIPLoader', 'VAELoader', 'CLIPTextEncode', 'LoadImage', 'VAEEncode', 'ReferenceLatent', 'KSampler', 'VAEDecode', 'SaveImage'],
    };
  }

  // Set 2
  if (isMaskOrGen) {
    return {
      models: qwen2512Models,
      nodes: ['UnetLoaderGGUF', 'CLIPLoader', 'VAELoader', 'ControlNetLoader', 'ControlNetApplyAdvanced', 'CLIPTextEncode', 'KSampler', 'VAEDecode', 'SaveImage'],
    };
  }
  return {
    models: qwenEditModels,
    nodes: ['UnetLoaderGGUF', 'CLIPLoader', 'VAELoader', 'LoraLoaderModelOnly', 'CLIPTextEncode', 'LoadImage', 'VAEEncode', 'ReferenceLatent', 'KSampler', 'VAEDecode', 'SaveImage'],
  };
}

/** Deterministic SHA-256 identity covering inputs, criteria, concept file bytes, and step profiles. */
export async function computeInputHash(inputs: TrialInputs, criteria: PassCriteria = defaultCriteria): Promise<string> {
  const fileHashes: Record<string, string> = {};
  for (const c of inputs.cases) {
    if (c.conceptPicturePath && existsSync(c.conceptPicturePath)) {
      const bytes = await readFile(c.conceptPicturePath);
      fileHashes[c.id] = createHash('sha256').update(bytes).digest('hex');
    }
  }
  const canonical = JSON.stringify({ inputs, criteria, fileHashes });
  return createHash('sha256').update(canonical).digest('hex');
}

/** Records the pass criteria to `criteria.json` before any run begins. */
export async function recordCriteria(outDir: string, criteria: PassCriteria = defaultCriteria): Promise<string> {
  await mkdir(outDir, { recursive: true });
  const target = join(outDir, 'criteria.json');
  await writeFileAtomic(target, JSON.stringify(criteria, null, 2));
  return target;
}

async function writeFileAtomic(target: string, content: string | Buffer): Promise<void> {
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, content);
  await rename(tmp, target);
}

const modelFolders = ['checkpoints', 'diffusion_models', 'text_encoders', 'vae', 'upscale_models', 'rmbg', 'model_patches', 'loras', 'controlnet'] as const;

/** Queries ComfyUI's `/models/*` and `/object_info/*` endpoints and fails closed with `MissingModelsError` without downloading. */
export async function checkComfyRequirements(
  origin: string,
  requiredModels: readonly ModelFileReq[],
  requiredNodes: readonly string[],
  signal?: AbortSignal,
): Promise<void> {
  const timeout = AbortSignal.timeout(10_000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const missing: string[] = [];

  const availableByFolder = new Map<string, Set<string>>();
  for (const folder of modelFolders) {
    const res = await fetch(new URL(`/models/${folder}`, origin), { signal: combined });
    if (!res.ok) continue;
    const list = z.array(z.string()).safeParse(await res.json());
    if (list.success) {
      availableByFolder.set(folder, new Set(list.data.map(item => item.replaceAll('\\', '/'))));
    }
  }

  for (const req of requiredModels) {
    const set = availableByFolder.get(req.folder);
    if (!set || !set.has(req.file)) {
      const qualified = `${req.folder}/${req.file}`;
      if (!missing.includes(qualified)) missing.push(qualified);
    }
  }

  for (const node of new Set(requiredNodes)) {
    const res = await fetch(new URL(`/object_info/${encodeURIComponent(node)}`, origin), { signal: combined });
    if (!res.ok) {
      missing.push(`node:${node}`);
      continue;
    }
    const obj = z.record(z.string(), z.unknown()).safeParse(await res.json());
    if (!obj.success || !obj.data[node]) {
      missing.push(`node:${node}`);
    }
  }

  if (missing.length > 0) {
    throw new MissingModelsError(missing);
  }
}

// ---------------------------------------------------------------- pure synthetic & real metrics

/** Measures mean absolute RGB difference (0..255) and changed pixel count outside a binary mask (`mask[i] === 0`). */
export function measureOutsideMask(
  before: Uint8Array,
  after: Uint8Array,
  mask: Uint8Array,
  dimensions: Dimensions,
  tolerance = 0,
): { outsidePixels: number; changedPixels: number; meanAbsDiff: number } {
  const total = dimensions.width * dimensions.height;
  let outsidePixels = 0;
  let changedPixels = 0;
  let sumDiff = 0;
  for (let i = 0; i < total; i++) {
    if ((mask[i] ?? 0) !== 0) continue;
    outsidePixels++;
    const idx = i * 4;
    const dr = Math.abs((before[idx] ?? 0) - (after[idx] ?? 0));
    const dg = Math.abs((before[idx + 1] ?? 0) - (after[idx + 1] ?? 0));
    const db = Math.abs((before[idx + 2] ?? 0) - (after[idx + 2] ?? 0));
    const pixelMean = (dr + dg + db) / 3;
    sumDiff += pixelMean;
    if (dr > tolerance || dg > tolerance || db > tolerance) changedPixels++;
  }
  return {
    outsidePixels,
    changedPixels,
    meanAbsDiff: outsidePixels > 0 ? sumDiff / outsidePixels : 0,
  };
}

/** Measures mean absolute RGB difference (0..255) between the concept and the reassembled scene. */
export function measureReassemblyDiff(concept: Uint8Array, reassembled: Uint8Array, dimensions: Dimensions): number {
  const total = dimensions.width * dimensions.height;
  if (total === 0) return 0;
  let sum = 0;
  for (let i = 0; i < total; i++) {
    const idx = i * 4;
    sum += (
      Math.abs((concept[idx] ?? 0) - (reassembled[idx] ?? 0))
      + Math.abs((concept[idx + 1] ?? 0) - (reassembled[idx + 1] ?? 0))
      + Math.abs((concept[idx + 2] ?? 0) - (reassembled[idx + 2] ?? 0))
    ) / 3;
  }
  return sum / total;
}

export type GuideSpec = {
  columns: number;
  rows: number;
  opening: Region;
  windows: readonly Region[];
};

/** Evaluates guide window edge error, full window count, opening start size, and window open shares against Slice 3 criteria. */
export function measureGuideAndReels(
  guide: GuideSpec,
  detectedWindows: readonly Region[],
  opening: Region,
  imageSize: Dimensions,
  criteria: PassCriteria = defaultCriteria,
) {
  const hasFullWindowCount = detectedWindows.length === guide.windows.length && guide.windows.length > 0;
  let maxEdgeErrorPx = 0;
  let minOpenWidthShare = 1;
  let minOpenHeightShare = 1;

  const cellW = guide.columns > 0 ? guide.opening.width / guide.columns : 0;
  const cellH = guide.rows > 0 ? guide.opening.height / guide.rows : 0;

  if (!hasFullWindowCount) {
    maxEdgeErrorPx = Number.POSITIVE_INFINITY;
    minOpenWidthShare = 0;
    minOpenHeightShare = 0;
  } else {
    for (let i = 0; i < guide.windows.length; i++) {
      const target = guide.windows[i]!;
      const win = detectedWindows[i]!;
      const leftErr = Math.abs(win.x - target.x);
      const topErr = Math.abs(win.y - target.y);
      const rightErr = Math.abs((win.x + win.width) - (target.x + target.width));
      const bottomErr = Math.abs((win.y + win.height) - (target.y + target.height));
      maxEdgeErrorPx = Math.max(maxEdgeErrorPx, leftErr, topErr, rightErr, bottomErr);
      minOpenWidthShare = Math.min(minOpenWidthShare, cellW > 0 ? win.width / cellW : 0);
      minOpenHeightShare = Math.min(minOpenHeightShare, cellH > 0 ? win.height / cellH : 0);
    }
  }

  const openingWidthShare = imageSize.width > 0 ? opening.width / imageSize.width : 0;
  const openingHeightShare = imageSize.height > 0 ? opening.height / imageSize.height : 0;
  const requiredWidthShare = Math.min(criteria.maxOpeningWidthShare, criteria.minOpeningWidthPerColShare * guide.columns);
  const openingMeetsStartSize = openingHeightShare >= criteria.minOpeningHeightShare && openingWidthShare >= requiredWidthShare;
  const windowsMeetsOpenShare = minOpenWidthShare >= criteria.minWindowOpenWidthShare && minOpenHeightShare >= criteria.minWindowOpenHeightShare;
  const edgesWithinLimit = maxEdgeErrorPx <= criteria.maxWindowEdgeErrorPx;

  return {
    hasFullWindowCount,
    maxEdgeErrorPx,
    openingWidthShare,
    openingHeightShare,
    minOpenWidthShare,
    minOpenHeightShare,
    openingMeetsStartSize,
    windowsMeetsOpenShare,
    edgesWithinLimit,
    usable: hasFullWindowCount && openingMeetsStartSize && windowsMeetsOpenShare && edgesWithinLimit,
  };
}

export type ReelSide = 'top' | 'right' | 'bottom' | 'left';

/**
 * Classifies whether a generated concept has a clear edge on all four sides within the 8px guide tolerance band
 * and an even interior panel (rejecting high-frequency noise).
 */
export function classifyGuideReelEdge(
  rgba: Uint8Array,
  dimensions: Dimensions,
  guideOpening: Region,
  tolerancePx = 8,
  minContrast = 18,
  maxInteriorStdDev = 28,
): { bounded: boolean; missingSides: ReelSide[]; edgeStrengths: Record<ReelSide, number>; interiorStdDev: number } {
  const { width, height } = dimensions;
  const luma = (x: number, y: number) => {
    const cx = Math.max(0, Math.min(width - 1, Math.round(x)));
    const cy = Math.max(0, Math.min(height - 1, Math.round(y)));
    const idx = (cy * width + cx) * 4;
    return 0.299 * (rgba[idx] ?? 0) + 0.587 * (rgba[idx + 1] ?? 0) + 0.114 * (rgba[idx + 2] ?? 0);
  };

  // Measure interior panel evenness inside inset opening
  const insetX = Math.min(tolerancePx + 4, Math.floor(guideOpening.width / 4));
  const insetY = Math.min(tolerancePx + 4, Math.floor(guideOpening.height / 4));
  const samples: number[] = [];
  for (let y = guideOpening.y + insetY; y < guideOpening.y + guideOpening.height - insetY; y += 2) {
    for (let x = guideOpening.x + insetX; x < guideOpening.x + guideOpening.width - insetX; x += 2) {
      samples.push(luma(x, y));
    }
  }
  const mean = samples.length > 0 ? samples.reduce((a, b) => a + b, 0) / samples.length : 0;
  const variance = samples.length > 0 ? samples.reduce((a, v) => a + (v - mean) ** 2, 0) / samples.length : 0;
  const interiorStdDev = Math.sqrt(variance);

  const sampleBandHorizontal = (baseY: number, dir: -1 | 1) => {
    let best = 0;
    const stepX = Math.max(1, Math.floor(guideOpening.width / 12));
    for (let d = -tolerancePx; d <= tolerancePx; d += 2) {
      const y = baseY + d;
      let total = 0;
      let count = 0;
      for (let x = guideOpening.x + insetX; x < guideOpening.x + guideOpening.width - insetX; x += stepX) {
        total += Math.abs(luma(x, y + dir * 3) - luma(x, y - dir * 3));
        count++;
      }
      if (count > 0) best = Math.max(best, total / count);
    }
    return best;
  };

  const sampleBandVertical = (baseX: number, dir: -1 | 1) => {
    let best = 0;
    const stepY = Math.max(1, Math.floor(guideOpening.height / 12));
    for (let d = -tolerancePx; d <= tolerancePx; d += 2) {
      const x = baseX + d;
      let total = 0;
      let count = 0;
      for (let y = guideOpening.y + insetY; y < guideOpening.y + guideOpening.height - insetY; y += stepY) {
        total += Math.abs(luma(x + dir * 3, y) - luma(x - dir * 3, y));
        count++;
      }
      if (count > 0) best = Math.max(best, total / count);
    }
    return best;
  };

  const edgeStrengths: Record<ReelSide, number> = {
    top: sampleBandHorizontal(guideOpening.y, 1),
    right: sampleBandVertical(guideOpening.x + guideOpening.width, -1),
    bottom: sampleBandHorizontal(guideOpening.y + guideOpening.height, -1),
    left: sampleBandVertical(guideOpening.x, 1),
  };

  const evenPanel = interiorStdDev <= maxInteriorStdDev;
  const missingSides = evenPanel
    ? (['top', 'right', 'bottom', 'left'] as const).filter(side => edgeStrengths[side] < minContrast)
    : (['top', 'right', 'bottom', 'left'] as const);
  return { bounded: evenPanel && missingSides.length === 0, missingSides, edgeStrengths, interiorStdDev };
}

function isBlankOrUniform(rgba: Uint8Array): boolean {
  if (rgba.length < 4) return true;
  const r0 = rgba[0]!;
  const g0 = rgba[1]!;
  const b0 = rgba[2]!;
  for (let i = 4; i < rgba.length; i += 4) {
    if (Math.abs(rgba[i]! - r0) > 2 || Math.abs(rgba[i + 1]! - g0) > 2 || Math.abs(rgba[i + 2]! - b0) > 2) {
      return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------- ComfyUI real graph builder & runner

type PreparedJob = {
  graph: Graph;
  outputNode: string;
  upload?: { filename: string; bytes: Buffer } | undefined;
};

function buildEditGraph(
  modelSet: ModelSet,
  prompt: string,
  seed: number,
  prefix: string,
  dimensions: Dimensions,
): PreparedJob {
  if (modelSet === 'baseline') {
    const entry = lookupLayer({ id: 'flux-reel-area', version: 'v1' })!;
    return {
      graph: entry.graph({ prompt, seed, dimensions, model: entry.model, settings: entry.settings }, prefix),
      outputNode: '8',
    };
  }
  if (modelSet === 'set1') {
    return {
      outputNode: '8',
      graph: {
        '1': { class_type: 'UNETLoader', inputs: { unet_name: 'flux-2-klein-4b.safetensors', weight_dtype: 'default' } },
        '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_3_4b_fp4_flux2.safetensors', type: 'flux2' } },
        '3': { class_type: 'VAELoader', inputs: { vae_name: 'flux2-vae.safetensors' } },
        '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: prompt } },
        '5': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: '' } },
        '9': { class_type: 'LoadImage', inputs: { image: `${prefix}.png` } },
        '10': { class_type: 'VAEEncode', inputs: { pixels: ['9', 0], vae: ['3', 0] } },
        '11': { class_type: 'ReferenceLatent', inputs: { conditioning: ['4', 0], latent: ['10', 0] } },
        '12': { class_type: 'ReferenceLatent', inputs: { conditioning: ['5', 0], latent: ['10', 0] } },
        '6': { class_type: 'KSampler', inputs: { model: ['1', 0], positive: ['11', 0], negative: ['12', 0], latent_image: ['10', 0], seed, steps: 4, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1 } },
        '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['3', 0] } },
        '8': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: prefix } },
      },
    };
  }
  return {
    outputNode: '8',
    graph: {
      '1': { class_type: 'UnetLoaderGGUF', inputs: { unet_name: 'qwen-image-edit-2511-gguf.gguf' } },
      '13': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: 'qwen-image-edit-2511-lightning-4step.safetensors', strength_model: 1 } },
      '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_2.5_vl_7b_fp8_scaled.safetensors', type: 'qwen_image' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: 'qwen_image_vae.safetensors' } },
      '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: prompt } },
      '5': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: '' } },
      '9': { class_type: 'LoadImage', inputs: { image: `${prefix}.png` } },
      '10': { class_type: 'VAEEncode', inputs: { pixels: ['9', 0], vae: ['3', 0] } },
      '11': { class_type: 'ReferenceLatent', inputs: { conditioning: ['4', 0], latent: ['10', 0] } },
      '12': { class_type: 'ReferenceLatent', inputs: { conditioning: ['5', 0], latent: ['10', 0] } },
      '6': { class_type: 'KSampler', inputs: { model: ['13', 0], positive: ['11', 0], negative: ['12', 0], latent_image: ['10', 0], seed, steps: 4, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1 } },
      '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['3', 0] } },
      '8': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: prefix } },
    },
  };
}

function buildStepGraph(
  spec: CaseSpec,
  step: TrialStep,
  modelSet: ModelSet,
  seed: number,
  prefix: string,
  dimensions: Dimensions,
  inputs: TrialInputs,
): PreparedJob {
  const custom = inputs.workflowTemplates?.[`${modelSet}:${step}`] ?? inputs.workflowTemplates?.[step];
  if (custom) {
    return { graph: structuredClone(custom.graph), outputNode: custom.outputNode };
  }

  if (step === 'find-cut') {
    return {
      outputNode: '8',
      graph: {
        '1': { class_type: 'LoadImage', inputs: { image: `${prefix}.png` } },
        '2': { class_type: 'BiRefNetRMBG', inputs: { image: ['1', 0], model: 'BiRefNet-general' } },
        '3': { class_type: 'InvertMask', inputs: { mask: ['2', 1] } },
        '4': { class_type: 'JoinImageWithAlpha', inputs: { image: ['1', 0], alpha: ['3', 0] } },
        '8': { class_type: 'SaveImage', inputs: { images: ['4', 0], filename_prefix: prefix } },
      },
    };
  }

  if (step === 'enlarge') {
    const modelName = modelSet === 'baseline'
      ? '4x-UltraSharp.pth'
      : modelSet === 'set1'
        ? '4xNomos2_realplksr_dysample.safetensors'
        : '4xNomos8kHAT-L_otf.pth';
    return {
      outputNode: '8',
      graph: {
        '1': { class_type: 'LoadImage', inputs: { image: `${prefix}.png` } },
        '2': { class_type: 'UpscaleModelLoader', inputs: { model_name: modelName } },
        '3': { class_type: 'ImageUpscaleWithModel', inputs: { upscale_model: ['2', 0], image: ['1', 0] } },
        '8': { class_type: 'SaveImage', inputs: { images: ['3', 0], filename_prefix: prefix } },
      },
    };
  }

  if (step === 'concept-guide') {
    if (modelSet === 'baseline') {
      const prepared = prepareConcept({
        requestId: prefix,
        seed,
        workflow: { id: 'flux-concept', version: 'v1' },
        operation: { kind: 'concept', prompt: spec.prompt, dimensions, references: [] },
      }, prefix);
      return { graph: prepared.graph, outputNode: prepared.output };
    }
    if (modelSet === 'set1') {
      return {
        outputNode: '8',
        graph: {
          '1': { class_type: 'UNETLoader', inputs: { unet_name: 'z_image_turbo_int8_convrot.safetensors', weight_dtype: 'default' } },
          '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_3_4b_fp4_mixed.safetensors', type: 'lumina2' } },
          '3': { class_type: 'VAELoader', inputs: { vae_name: 'ae.safetensors' } },
          '9': { class_type: 'ModelPatchLoader', inputs: { name: 'Z-Image-Turbo-Fun-Controlnet-Union-2.1-2602-8steps.safetensors' } },
          '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: spec.prompt } },
          '5': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: '' } },
          '10': { class_type: 'EmptySD3LatentImage', inputs: { ...dimensions, batch_size: 1 } },
          '6': { class_type: 'KSampler', inputs: { model: ['1', 0], positive: ['4', 0], negative: ['5', 0], latent_image: ['10', 0], seed, steps: 9, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1 } },
          '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['3', 0] } },
          '8': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: prefix } },
        },
      };
    }
    return {
      outputNode: '8',
      graph: {
        '1': { class_type: 'UnetLoaderGGUF', inputs: { unet_name: 'qwen-image-2512-gguf.gguf' } },
        '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_2.5_vl_7b_fp8_scaled.safetensors', type: 'qwen_image' } },
        '3': { class_type: 'VAELoader', inputs: { vae_name: 'qwen_image_vae.safetensors' } },
        '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: spec.prompt } },
        '5': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: '' } },
        '10': { class_type: 'EmptySD3LatentImage', inputs: { ...dimensions, batch_size: 1 } },
        '6': { class_type: 'KSampler', inputs: { model: ['1', 0], positive: ['4', 0], negative: ['5', 0], latent_image: ['10', 0], seed, steps: 20, cfg: 2.5, sampler_name: 'euler', scheduler: 'simple', denoise: 1 } },
        '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['3', 0] } },
        '8': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: prefix } },
      },
    };
  }

  const words = removalWords(readDirection(spec.prompt));
  let prompt = spec.prompt;
  if (step === 'reel-area') prompt = reelAreaPrompt('bright green');
  else if (step === 'remove-foreground') prompt = words.objects[0] ?? 'Remove foreground objects.';
  else if (step === 'remove-frame') prompt = words.frame;
  else if (step === 'layer-fill' || step === 'empty-host' || step === 'empty-frame') prompt = fillWords(sceneryDirection('Background', spec.prompt));
  else if (step === 'thin-frame') prompt = `Make the rails of the frame thinner while keeping its style: ${spec.prompt}`;
  else if (step === 'symbols-from-frame') prompt = `Remove all symbols inside the frame and keep the empty frame: ${spec.prompt}`;
  else if (step === 'hidden-part') prompt = `Complete the hidden parts of the piece cleanly: ${spec.prompt}`;
  else if (step === 'margin') prompt = `Extend the background scenery seamlessly past the edges: ${spec.prompt}`;
  else if (step === 'symbol-sheet') prompt = `Create a 6-symbol sheet matching the frame style: ${spec.prompt}`;
  else if (step === 'logo') prompt = `Game title logo matching the style: ${spec.title}`;
  else if (step === 'bonus-piece') prompt = `Relight the piece in warm bonus mode lighting: ${spec.prompt}`;
  else if (step === 'bonus-background') prompt = `Bonus mode version of the background: ${spec.prompt}`;
  else if (step === 'upright-background') prompt = `Portrait 896x1536 upright version of the background: ${spec.prompt}`;

  if (modelSet === 'baseline' && (step === 'remove-foreground' || step === 'remove-frame')) {
    const stageId = step === 'remove-foreground' ? 'flux-remove-foreground' : 'flux-remove-frame';
    const stage = lookupConceptLayerStage({ id: stageId, version: 'v1' })!;
    return { graph: stage.graph({ prompt, seed, dimensions }, prefix), outputNode: '8' };
  }
  if (modelSet === 'baseline' && step === 'layer-fill') {
    const entry = lookupLayer({ id: 'flux-layer-fill', version: 'v1' })!;
    return { graph: entry.graph({ prompt, seed, dimensions, model: entry.model, settings: entry.settings }, prefix), outputNode: '8' };
  }

  return buildEditGraph(modelSet, prompt, seed, prefix, dimensions);
}

const HistoryEntry = z.object({
  status: z.object({
    status_str: z.string(),
    messages: z.array(z.tuple([z.string(), z.record(z.string(), z.unknown())])).optional(),
  }),
  outputs: z.record(z.string(), z.object({ images: z.array(z.record(z.string(), z.string())) })),
});

async function sampleUsedVramMb(origin: string, signal: AbortSignal): Promise<number | null> {
  try {
    const res = await fetch(new URL('/system_stats', origin), { signal });
    if (!res.ok) return null;
    const stats = z.object({
      devices: z.array(z.object({ vram_total: z.number(), vram_free: z.number() })).optional(),
    }).safeParse(await res.json());
    const dev = stats.data?.devices?.[0];
    if (!dev) return null;
    return Math.round((dev.vram_total - dev.vram_free) / (1024 * 1024));
  } catch {
    return null;
  }
}

async function stripPngMetadata(bytes: Buffer): Promise<Buffer> {
  return sharp(bytes).png().toBuffer();
}

async function pollComfyHistory(
  origin: string,
  promptId: string,
  outputNode: string,
  clientId: string,
  signal: AbortSignal,
): Promise<{ pngs: Buffer[]; seconds: number | null; sampledPeakMemoryMb: number | null; oom: boolean; executionError?: string }> {
  let maxVramMb: number | null = null;
  for (;;) {
    const sampled = await sampleUsedVramMb(origin, signal);
    if (sampled !== null) maxVramMb = maxVramMb === null ? sampled : Math.max(maxVramMb, sampled);

    const histRes = await fetch(new URL(`/history/${promptId}`, origin), { signal });
    if (!histRes.ok) throw new Error(`ComfyUI /history failed: ${histRes.status}`);
    const map = z.record(z.string(), HistoryEntry).parse(await histRes.json());
    const entry = map[promptId];
    if (!entry) {
      await delay(150, undefined, { signal });
      continue;
    }
    if (entry.status.status_str !== 'success') {
      const msgText = JSON.stringify(entry.status.messages ?? []);
      const oom = /out of memory|oom/i.test(msgText);
      return {
        pngs: [],
        seconds: null,
        sampledPeakMemoryMb: maxVramMb,
        oom,
        executionError: `ComfyUI execution failed for ${clientId}: ${msgText}`,
      };
    }
    const images = entry.outputs[outputNode]?.images ?? [];
    if (images.length === 0) throw new Error(`ComfyUI returned no images for ${clientId}`);
    const at = (name: string) => entry.status.messages?.find(([evt]) => evt === name)?.[1].timestamp;
    const start = at('execution_start');
    const end = at('execution_success');
    const seconds = typeof start === 'number' && typeof end === 'number' ? (end - start) / 1000 : null;
    const pngs = await Promise.all(images.map(async img => {
      const view = await fetch(new URL(`/view?${new URLSearchParams(img).toString()}`, origin), { signal });
      if (!view.ok) throw new Error(`ComfyUI /view failed: ${view.status}`);
      return stripPngMetadata(Buffer.from(await view.arrayBuffer()));
    }));
    const endSample = await sampleUsedVramMb(origin, signal);
    if (endSample !== null) maxVramMb = maxVramMb === null ? endSample : Math.max(maxVramMb, endSample);
    return { pngs, seconds, sampledPeakMemoryMb: maxVramMb, oom: false };
  }
}

async function executeComfyJob(
  origin: string,
  job: PreparedJob,
  clientId: string,
  pendingPath: string,
  signal?: AbortSignal,
): Promise<{ pngs: Buffer[]; seconds: number | null; sampledPeakMemoryMb: number | null; oom: boolean; executionError?: string }> {
  const timeout = AbortSignal.timeout(900_000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let promptId: string | undefined;
  if (existsSync(pendingPath)) {
    const pending = z.object({ promptId: z.string().min(1) }).safeParse(JSON.parse(await readFile(pendingPath, 'utf8')));
    if (pending.success) promptId = pending.data.promptId;
  }

  if (!promptId) {
    if (job.upload) {
      const body = new FormData();
      body.set('image', new Blob([new Uint8Array(job.upload.bytes)], { type: 'image/png' }), job.upload.filename);
      const up = await fetch(new URL('/upload/image', origin), { method: 'POST', body, signal: combined });
      if (!up.ok) throw new Error(`ComfyUI /upload/image failed: ${up.status}`);
    }

    const queued = await fetch(new URL('/prompt', origin), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: clientId, prompt: job.graph }),
      signal: combined,
    });
    if (!queued.ok) throw new Error(`ComfyUI /prompt failed: ${queued.status} ${await queued.text()}`);
    promptId = z.object({ prompt_id: z.string().min(1) }).parse(await queued.json()).prompt_id;
    await writeFileAtomic(pendingPath, JSON.stringify({ promptId, startedAt: new Date().toISOString() }));
  }

  const res = await pollComfyHistory(origin, promptId, job.outputNode, clientId, combined);
  await rm(pendingPath, { force: true });
  return res;
}

// ---------------------------------------------------------------- durable runner & gates

const TryMetricsSchema = z.object({
  width: z.number(),
  height: z.number(),
  blankOrUniform: z.boolean(),
  outsideMaskMeanDiff: z.number().nullable(),
  reassemblyDiff: z.number().nullable(),
  reelEdgeBounded: z.boolean().nullable(),
  usable: z.boolean(),
});

const TryRecordSchema = z.object({
  part: z.enum(['part1', 'part2']),
  modelSet: ModelSet,
  caseId: z.string(),
  step: z.union([Part1Step, Part2Step]),
  seed: z.number(),
  status: z.enum(['completed', 'failed']),
  oom: z.boolean(),
  seconds: z.number().nullable(),
  sampledPeakMemoryMb: z.number().nullable(),
  pictures: z.number(),
  metrics: TryMetricsSchema.nullable(),
  error: z.string().optional(),
});
export type TryRecord = z.infer<typeof TryRecordSchema>;

export type GateStatus = 'passed' | 'failed' | 'pending_judgment' | 'not_run';

export type StepGateSummary = {
  step: TrialStep;
  baselineUsable: number;
  set1Usable: number;
  set2Usable: number | null;
  status: GateStatus;
  proposedSet: ModelSet | 'none';
};

export type PartGateReport = {
  part: TrialPart;
  status: GateStatus;
  results: TryRecord[];
  stepGates: StepGateSummary[];
  set2TriggeredSteps: TrialStep[];
};

export type TrialReport = {
  inputHash: string;
  criteria: PassCriteria;
  part1: PartGateReport;
  part2: PartGateReport;
  set2MissingModels?: string[];
};

function evaluateStepGates(
  part: TrialPart,
  results: readonly TryRecord[],
  inputs: TrialInputs,
  criteria: PassCriteria,
  judgments: readonly HumanJudgment[],
): { status: GateStatus; stepGates: StepGateSummary[]; set2TriggeredSteps: TrialStep[] } {
  const steps = part === 'part1' ? (inputs.part1Steps ?? [...part1Steps]) : (inputs.part2Steps ?? [...part2Steps]);
  const stepGates: StepGateSummary[] = [];
  const set2TriggeredSteps: TrialStep[] = [];

  const isTryUsable = (rec: TryRecord): boolean => {
    if (rec.status !== 'completed' || rec.oom || !rec.metrics?.usable) return false;
    const rule = criteria.stepRules[rec.step];
    if (!rule?.requiresHumanJudgment) return true;
    const j = judgments.find(x => x.caseId === rec.caseId && x.step === rec.step && x.modelSet === rec.modelSet && x.seed === rec.seed);
    return j?.overallUsable === true;
  };

  for (const step of steps) {
    const applicableCases = inputs.cases.filter(c => stepsForCase(c, part, inputs).includes(step));
    const countUsableForSet = (set: ModelSet) => {
      let total = 0;
      let allCasesHaveOne = true;
      let anyOom = false;
      for (const c of applicableCases) {
        const recs = results.filter(r => r.modelSet === set && r.caseId === c.id && r.step === step);
        if (recs.some(r => r.oom)) anyOom = true;
        const usable = recs.filter(isTryUsable).length;
        if (usable < criteria.minUsableTriesPerCase) allCasesHaveOne = false;
        total += usable;
      }
      return { total, allCasesHaveOne, anyOom, hasAnyRecord: results.some(r => r.modelSet === set && r.step === step) };
    };

    const base = countUsableForSet('baseline');
    const s1 = countUsableForSet('set1');
    const s2 = countUsableForSet('set2');
    const rule = criteria.stepRules[step];
    const needsHuman = rule?.requiresHumanJudgment ?? false;

    const passesSet = (s: ReturnType<typeof countUsableForSet>) =>
      s.hasAnyRecord && !s.anyOom && s.allCasesHaveOne && s.total >= base.total - criteria.maxUsableDropVsBaseline;

    let stepStatus: GateStatus = 'failed';
    let proposedSet: ModelSet | 'none' = 'none';

    if (passesSet(s1)) {
      stepStatus = 'passed';
      proposedSet = 'set1';
    } else if (passesSet(s2)) {
      stepStatus = 'passed';
      proposedSet = 'set2';
    } else if (needsHuman && results.some(r => r.step === step && r.modelSet === 'set1' && r.status === 'completed' && r.metrics?.usable)) {
      const missingJudgments = results.some(r => r.step === step && r.status === 'completed'
        && !judgments.some(j => j.caseId === r.caseId && j.step === r.step && j.modelSet === r.modelSet && j.seed === r.seed && j.overallUsable !== null));
      stepStatus = missingJudgments ? 'pending_judgment' : 'failed';
    }

    if (stepStatus === 'failed' || (s1.hasAnyRecord && !passesSet(s1) && stepStatus !== 'passed')) {
      set2TriggeredSteps.push(step);
    }

    stepGates.push({
      step,
      baselineUsable: base.total,
      set1Usable: s1.total,
      set2Usable: s2.hasAnyRecord ? s2.total : null,
      status: stepStatus,
      proposedSet,
    });
  }

  const overall: GateStatus = stepGates.length === 0
    ? 'not_run'
    : stepGates.every(g => g.status === 'passed')
      ? 'passed'
      : stepGates.some(g => g.status === 'failed')
        ? 'failed'
        : 'pending_judgment';

  return { status: overall, stepGates, set2TriggeredSteps };
}

async function resolveStepInputBuffer(
  outDir: string,
  part: TrialPart,
  modelSet: ModelSet,
  spec: CaseSpec,
  step: TrialStep,
  seed: number,
  conceptUploads: ReadonlyMap<string, Buffer>,
): Promise<Buffer | undefined> {
  const kind = stepInputKind(step);
  if (kind === 'none') return undefined;

  if (kind === 'concept') {
    const buf = conceptUploads.get(spec.id);
    if (buf) return buf;
    // Allow frozen Part 2 concept-guide output for the same case & seed to feed downstream steps
    const guidePng = join(outDir, 'tries', 'part2', 'baseline', spec.id, 'concept-guide', `${seed}-0.png`);
    if (existsSync(guidePng)) return readFile(guidePng);
    throw new MissingStepInputError(spec.id, step, kind);
  }

  const upstreamStep: TrialStep = kind === 'cut-frame'
    ? 'find-cut'
    : kind === 'emptied-bg'
      ? 'empty-frame'
      : 'symbols-from-frame';

  const candidates = [
    join(outDir, 'tries', part, modelSet, spec.id, upstreamStep, `${seed}-0.png`),
    join(outDir, 'tries', 'part2', modelSet, spec.id, upstreamStep, `${seed}-0.png`),
    join(outDir, 'tries', 'part2', 'baseline', spec.id, upstreamStep, `${seed}-0.png`),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return readFile(candidate);
  }
  throw new MissingStepInputError(spec.id, step, kind);
}

async function runSingleTry(
  origin: string,
  outDir: string,
  part: TrialPart,
  modelSet: ModelSet,
  spec: CaseSpec,
  step: TrialStep,
  seed: number,
  inputs: TrialInputs,
  conceptUploads: ReadonlyMap<string, Buffer>,
): Promise<TryRecord> {
  const tryDir = join(outDir, 'tries', part, modelSet, spec.id, step);
  const recordPath = join(tryDir, `${seed}.json`);
  if (existsSync(recordPath)) {
    const parsed = TryRecordSchema.safeParse(JSON.parse(await readFile(recordPath, 'utf8')));
    if (parsed.success) {
      const pngsPresent = Array.from({ length: parsed.data.pictures }, (_, i) => existsSync(join(tryDir, `${seed}-${i}.png`))).every(Boolean);
      if (pngsPresent) return parsed.data;
    }
  }

  const uploadBuf = await resolveStepInputBuffer(outDir, part, modelSet, spec, step, seed, conceptUploads);
  const inputDim = uploadBuf
    ? await sharp(uploadBuf).metadata().then(m => ({ width: m.width ?? defaultDimensions.width, height: m.height ?? defaultDimensions.height }))
    : defaultDimensions;

  await mkdir(tryDir, { recursive: true });
  const prefix = `wg_${part}_${modelSet}_${spec.id}_${step}_${seed}`;
  const job = buildStepGraph(spec, step, modelSet, seed, prefix, inputDim, inputs);
  if (uploadBuf) job.upload = { filename: `${prefix}.png`, bytes: uploadBuf };

  const pendingPath = join(tryDir, `${seed}.pending.json`);
  const res = await executeComfyJob(origin, job, prefix, pendingPath);

  let record: TryRecord;
  if (res.executionError) {
    record = {
      part,
      modelSet,
      caseId: spec.id,
      step,
      seed,
      status: 'failed',
      oom: res.oom,
      seconds: res.seconds,
      sampledPeakMemoryMb: res.sampledPeakMemoryMb,
      pictures: 0,
      metrics: null,
      error: res.executionError,
    };
  } else {
    for (let i = 0; i < res.pngs.length; i++) {
      await writeFileAtomic(join(tryDir, `${seed}-${i}.png`), res.pngs[i]!);
    }
    const firstPng = res.pngs[0];
    if (!firstPng) throw new Error(`Missing output PNG for ${prefix}`);
    const first = await sharp(firstPng).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const outRgba = new Uint8Array(first.data);
    const outDim = { width: first.info.width, height: first.info.height };
    const blank = isBlankOrUniform(outRgba);

    let outsideMaskMeanDiff: number | null = null;
    let reassemblyDiff: number | null = null;
    let reelEdgeBounded: boolean | null = null;
    if (uploadBuf && outDim.width === inputDim.width && outDim.height === inputDim.height) {
      const inRaw = new Uint8Array(await sharp(uploadBuf).ensureAlpha().raw().toBuffer());
      const emptyMask = new Uint8Array(outDim.width * outDim.height);
      outsideMaskMeanDiff = measureOutsideMask(inRaw, outRgba, emptyMask, outDim).meanAbsDiff;
      reassemblyDiff = measureReassemblyDiff(inRaw, outRgba, outDim);
    }
    if (step === 'concept-guide') {
      const opening: Region = {
        x: Math.round(outDim.width * 0.21),
        y: Math.round(outDim.height * 0.2),
        width: Math.round(outDim.width * 0.58),
        height: Math.round(outDim.height * 0.6),
      };
      reelEdgeBounded = classifyGuideReelEdge(outRgba, outDim, opening).bounded;
    }

    const usable = !blank && !res.oom && (step === 'enlarge' || !uploadBuf || (outDim.width === inputDim.width && outDim.height === inputDim.height));
    record = {
      part,
      modelSet,
      caseId: spec.id,
      step,
      seed,
      status: 'completed',
      oom: res.oom,
      seconds: res.seconds,
      sampledPeakMemoryMb: res.sampledPeakMemoryMb,
      pictures: res.pngs.length,
      metrics: {
        width: outDim.width,
        height: outDim.height,
        blankOrUniform: blank,
        outsideMaskMeanDiff,
        reassemblyDiff,
        reelEdgeBounded,
        usable,
      },
    };
  }
  await writeFileAtomic(recordPath, JSON.stringify(record, null, 2));
  return record;
}

const StepGateSummarySchema = z.object({
  step: z.union([Part1Step, Part2Step]),
  baselineUsable: z.number(),
  set1Usable: z.number(),
  set2Usable: z.number().nullable(),
  status: z.enum(['passed', 'failed', 'pending_judgment', 'not_run']),
  proposedSet: z.union([ModelSet, z.literal('none')]),
});

const PartGateReportSchema = z.object({
  part: z.enum(['part1', 'part2']),
  status: z.enum(['passed', 'failed', 'pending_judgment', 'not_run']),
  results: z.array(TryRecordSchema),
  stepGates: z.array(StepGateSummarySchema),
  set2TriggeredSteps: z.array(z.union([Part1Step, Part2Step])),
});

async function runPartSets(
  origin: string,
  outDir: string,
  part: TrialPart,
  sets: readonly ModelSet[],
  inputs: TrialInputs,
  criteria: PassCriteria,
  judgments: readonly HumanJudgment[],
  conceptUploads: ReadonlyMap<string, Buffer>,
  onlySteps?: ReadonlySet<TrialStep>,
): Promise<PartGateReport> {
  const partFile = join(outDir, `${part}.json`);
  const existing: TryRecord[] = existsSync(partFile)
    ? PartGateReportSchema.parse(JSON.parse(await readFile(partFile, 'utf8'))).results
    : [];

  const resultsMap = new Map<string, TryRecord>();
  for (const r of existing) {
    resultsMap.set(`${r.modelSet}:${r.caseId}:${r.step}:${r.seed}`, r);
  }

  for (const modelSet of sets) {
    for (const spec of inputs.cases) {
      const steps = stepsForCase(spec, part, inputs).filter(s => !onlySteps || onlySteps.has(s));
      if (steps.length === 0) continue;
      const reqModels: ModelFileReq[] = [];
      const reqNodes: string[] = [];
      for (const s of steps) {
        const custom = inputs.workflowTemplates?.[`${modelSet}:${s}`] ?? inputs.workflowTemplates?.[s];
        if (custom) {
          reqModels.push(...custom.models);
          reqNodes.push(...(custom.nodes ?? Object.values(custom.graph).map(n => n.class_type)));
        } else {
          const prof = requirementsForStep(s, modelSet);
          reqModels.push(...prof.models);
          reqNodes.push(...prof.nodes);
        }
      }
      await checkComfyRequirements(origin, reqModels, reqNodes);

      for (const step of steps) {
        for (const seed of inputs.seeds) {
          const rec = await runSingleTry(origin, outDir, part, modelSet, spec, step, seed, inputs, conceptUploads);
          resultsMap.set(`${rec.modelSet}:${rec.caseId}:${rec.step}:${rec.seed}`, rec);
        }
      }
    }
  }

  const results = [...resultsMap.values()];
  const evalGate = evaluateStepGates(part, results, inputs, criteria, judgments);
  const report: PartGateReport = { part, ...evalGate, results };
  await writeFileAtomic(partFile, JSON.stringify(report, null, 2));
  return report;
}

function emptyGate(part: TrialPart): PartGateReport {
  return { part, status: 'not_run', results: [], stepGates: [], set2TriggeredSteps: [] };
}

/** Runs the whole-game model trial (`part1`, `part2`, `set2`, `all`, or offline `page`) with durable resumability. */
export async function runTrialWholeGame(options: {
  comfyOrigin?: string;
  outDir: string;
  inputs: TrialInputs;
  part?: 'part1' | 'part2' | 'set2' | 'all' | 'page';
  criteria?: PassCriteria;
  judgments?: readonly HumanJudgment[];
}): Promise<TrialReport> {
  const { comfyOrigin = '', outDir, inputs, part = 'all', criteria = defaultCriteria, judgments = [] } = options;

  if (!inputs.allowTryOut) {
    if (inputs.seeds.length < 3) throw new Error('Slice 3 requires at least 3 matched seeds unless allowTryOut is true.');
    if (inputs.cases.length !== 4 || !inputs.cases.some(c => c.isPond)) {
      throw new Error('Slice 3 requires the 4-case matrix (3 new games + pond) unless allowTryOut is true.');
    }
  }

  const inputHash = await computeInputHash(inputs, criteria);
  await mkdir(outDir, { recursive: true });
  const manifestPath = join(outDir, 'manifest.json');
  if (existsSync(manifestPath)) {
    const existing = z.object({ inputHash: z.string() }).parse(JSON.parse(await readFile(manifestPath, 'utf8')));
    if (existing.inputHash !== inputHash) {
      throw new InputMismatchError(existing.inputHash, inputHash);
    }
  } else {
    await writeFileAtomic(manifestPath, JSON.stringify({ inputHash, createdAt: new Date().toISOString() }, null, 2));
  }

  await recordCriteria(outDir, criteria);

  const conceptUploads = new Map<string, Buffer>();
  for (const spec of inputs.cases) {
    if (spec.conceptPicturePath) {
      conceptUploads.set(spec.id, await readFile(spec.conceptPicturePath));
    }
  }

  const loadPart = async (p: TrialPart): Promise<PartGateReport> => {
    const file = join(outDir, `${p}.json`);
    if (!existsSync(file)) return emptyGate(p);
    return PartGateReportSchema.parse(JSON.parse(await readFile(file, 'utf8')));
  };

  let part1 = await loadPart('part1');
  let part2 = await loadPart('part2');
  const set2MissingModels: string[] = [];

  if (part === 'part1' || part === 'all') {
    part1 = await runPartSets(comfyOrigin, outDir, 'part1', ['baseline', 'set1'], inputs, criteria, judgments, conceptUploads);
  }
  if (part === 'part2' || part === 'all') {
    part2 = await runPartSets(comfyOrigin, outDir, 'part2', ['baseline', 'set1'], inputs, criteria, judgments, conceptUploads);
  }
  if (part === 'set2') {
    try {
      if (part1.set2TriggeredSteps.length > 0) {
        part1 = await runPartSets(comfyOrigin, outDir, 'part1', ['set2'], inputs, criteria, judgments, conceptUploads, new Set(part1.set2TriggeredSteps));
      }
      if (part2.set2TriggeredSteps.length > 0) {
        part2 = await runPartSets(comfyOrigin, outDir, 'part2', ['set2'], inputs, criteria, judgments, conceptUploads, new Set(part2.set2TriggeredSteps));
      }
    } catch (err) {
      if (err instanceof MissingModelsError) {
        set2MissingModels.push(...err.missing);
        const partialReport: TrialReport = { inputHash, criteria, part1, part2, set2MissingModels };
        await writeFileAtomic(join(outDir, 'report.json'), JSON.stringify(partialReport, null, 2));
      }
      throw err;
    }
  }

  const report: TrialReport = {
    inputHash,
    criteria,
    part1,
    part2,
    ...(set2MissingModels.length > 0 && { set2MissingModels }),
  };
  await writeFileAtomic(join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  return report;
}

// ---------------------------------------------------------------- human judgments & private comparison page

export async function saveHumanJudgments(outDir: string, judgments: readonly HumanJudgment[]): Promise<string> {
  await mkdir(outDir, { recursive: true });
  const parsed = z.array(HumanJudgment).parse(judgments);
  const target = join(outDir, 'judgments.json');
  await writeFileAtomic(target, JSON.stringify(parsed, null, 2));
  return target;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

async function embedThumb(outDir: string, rec: TryRecord): Promise<string> {
  if (rec.pictures < 1) return '<em>no image</em>';
  const imgPath = join(outDir, 'tries', rec.part, rec.modelSet, rec.caseId, rec.step, `${rec.seed}-0.png`);
  if (!existsSync(imgPath)) return '<em>missing</em>';
  const b64 = (await readFile(imgPath)).toString('base64');
  return `<img src="data:image/png;base64,${b64}" alt="${escapeHtml(`${rec.caseId} ${rec.step} ${rec.modelSet}`)}" style="max-width:160px;max-height:110px;border-radius:4px;" />`;
}

/** Generates a single self-contained private HTML comparison page in `outDir` with embedded pictures, metrics, and gates. */
export async function generateComparisonHtml(
  outDir: string,
  report: TrialReport,
  judgments: readonly HumanJudgment[] = [],
): Promise<string> {
  await mkdir(outDir, { recursive: true });
  const caseTitles = new Map(defaultCases().map(c => [c.id, c.title]));

  const renderGate = async (title: string, gate: PartGateReport) => {
    if (gate.status === 'not_run') {
      return `<section><h2>${escapeHtml(title)} (not run)</h2></section>`;
    }
    const gateRows = gate.stepGates.map(g => `<tr>
      <td>${escapeHtml(g.step)}</td>
      <td>${g.baselineUsable}</td>
      <td>${g.set1Usable}</td>
      <td>${g.set2Usable ?? '-'}</td>
      <td><strong>${escapeHtml(g.status)}</strong></td>
      <td>${escapeHtml(g.proposedSet)}</td>
    </tr>`).join('\n');

    const tryRows = (await Promise.all(gate.results.map(async r => {
      const thumb = await embedThumb(outDir, r);
      const m = r.metrics;
      return `<tr>
        <td>${escapeHtml(caseTitles.get(r.caseId) ?? r.caseId)}</td>
        <td>${escapeHtml(r.step)}</td>
        <td>${escapeHtml(r.modelSet)}</td>
        <td>${r.seed}</td>
        <td>${escapeHtml(r.status)}${r.oom ? ' (OOM)' : ''}</td>
        <td>${r.seconds ?? '-'}</td>
        <td>${r.sampledPeakMemoryMb ?? '-'}</td>
        <td>${m ? `${m.width}x${m.height}, usable=${String(m.usable)}, diff=${m.reassemblyDiff?.toFixed(2) ?? '-'}` : '-'}</td>
        <td>${thumb}</td>
      </tr>`;
    }))).join('\n');

    return `<section>
      <h2>${escapeHtml(title)} (Status: ${escapeHtml(gate.status)})</h2>
      <p>Set 2 triggered steps: ${escapeHtml(gate.set2TriggeredSteps.join(', ') || 'none')}</p>
      <table>
        <thead><tr><th>Step</th><th>Baseline Usable</th><th>Set 1 Usable</th><th>Set 2 Usable</th><th>Gate</th><th>Proposed Set</th></tr></thead>
        <tbody>${gateRows}</tbody>
      </table>
      <table>
        <thead><tr><th>Case</th><th>Step</th><th>Set</th><th>Seed</th><th>Status</th><th>Sec</th><th>Sampled VRAM MB</th><th>Metrics</th><th>Preview</th></tr></thead>
        <tbody>${tryRows}</tbody>
      </table>
    </section>`;
  };

  const judgmentRows = judgments.map(j => `<tr>
    <td>${escapeHtml(j.caseId)}</td>
    <td>${escapeHtml(j.step)}</td>
    <td>${escapeHtml(j.modelSet)}</td>
    <td>${j.seed}</td>
    <td>${String(j.overallUsable)}</td>
    <td>${String(j.emptiedBackgroundUsable)}</td>
    <td>${String(j.marginSeamsClean)}</td>
    <td>${String(j.piecesStandClear)}</td>
    <td>${String(j.facesClearAfterEnlarge)}</td>
    <td>${escapeHtml(j.logoSpellingNote)}</td>
    <td>${escapeHtml(j.notes)}</td>
  </tr>`).join('\n');

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Scenaria Whole-Game Model Trial</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 24px; background: #141418; color: #f1f1f4; }
    table { border-collapse: collapse; width: 100%; margin: 12px 0 24px; }
    th, td { border: 1px solid #33333d; padding: 6px 10px; text-align: left; font-size: 13px; vertical-align: middle; }
    th { background: #1e1e26; }
  </style>
</head>
<body>
  <h1>Scenaria Whole-Game Model Trial</h1>
  <p>Input identity: <code>${escapeHtml(report.inputHash)}</code></p>
  <section>
    <h2>Recorded Criteria</h2>
    <pre>${escapeHtml(JSON.stringify(report.criteria, null, 2))}</pre>
  </section>
  ${await renderGate('Part 1: Slice 12 Split Edits', report.part1)}
  ${await renderGate('Part 2: Whole-Game Steps (4-Case Matrix with Pond Exceptions)', report.part2)}
  <section>
    <h2>Independent Human Judgments</h2>
    <table>
      <thead><tr><th>Case</th><th>Step</th><th>Set</th><th>Seed</th><th>Usable</th><th>Emptied BG</th><th>Margin Seams</th><th>Pieces Clear</th><th>Faces</th><th>Logo Spelling</th><th>Notes</th></tr></thead>
      <tbody>${judgmentRows}</tbody>
    </table>
  </section>
</body>
</html>`;

  const target = join(outDir, 'comparison.html');
  await writeFileAtomic(target, html);
  return target;
}

// ---------------------------------------------------------------- CLI

async function main() {
  const { values } = parseArgs({
    options: {
      comfy: { type: 'string' },
      inputs: { type: 'string' },
      out: { type: 'string' },
      part: { type: 'string', default: 'all' },
      judgments: { type: 'string' },
      'check-only': { type: 'boolean', default: false },
    },
  });
  const part = z.enum(['part1', 'part2', 'set2', 'all', 'page']).parse(values.part);
  if (!values.inputs || !values.out || (part !== 'page' && (!values.comfy || !/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(values.comfy)))) {
    throw new Error('Supply --inputs FILE, --out DIRECTORY, --part part1|part2|set2|all|page, and (except for page) --comfy http://127.0.0.1:PORT.');
  }
  const inputsDir = dirname(resolve(values.inputs));
  const rawInputs = TrialInputs.parse(JSON.parse(await readFile(values.inputs, 'utf8')));
  const inputs: TrialInputs = {
    ...rawInputs,
    cases: rawInputs.cases.map(c => (c.conceptPicturePath ? { ...c, conceptPicturePath: resolve(inputsDir, c.conceptPicturePath) } : c)),
  };

  if (values['check-only']) {
    const models: ModelFileReq[] = [];
    const nodes: string[] = [];
    for (const spec of inputs.cases) {
      for (const s of [...stepsForCase(spec, 'part1', inputs), ...stepsForCase(spec, 'part2', inputs)]) {
        for (const set of ['baseline', 'set1'] as const) {
          const prof = requirementsForStep(s, set);
          models.push(...prof.models);
          nodes.push(...prof.nodes);
        }
      }
    }
    await checkComfyRequirements(values.comfy!, models, nodes);
    console.log('All baseline and set1 models and nodes are present on ComfyUI.');
    return;
  }

  const judgments = values.judgments
    ? z.array(HumanJudgment).parse(JSON.parse(await readFile(values.judgments, 'utf8')))
    : [];
  const report = await runTrialWholeGame({ ...(values.comfy && { comfyOrigin: values.comfy }), outDir: values.out, inputs, part, judgments });
  const htmlPath = await generateComparisonHtml(values.out, report, judgments);
  console.log(`Report written to ${join(values.out, 'report.json')} and ${htmlPath}`);
}

if (import.meta.main) await main();
