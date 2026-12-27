// Test whether license-compatible models can build a whole game from one concept. Trial code: the app never imports it.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { z } from 'zod';
import type { Dimensions, Region } from '../../../libs/scenaria/contracts/index.ts';
import type { Graph } from '../../../libs/scenaria/provider/workflows.ts';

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
});
export type TrialInputs = z.infer<typeof TrialInputs>;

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
});
export type PassCriteria = z.infer<typeof PassCriteria>;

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
});

export const HumanJudgment = z.strictObject({
  caseId: z.string().min(1),
  step: z.string().min(1),
  modelSet: ModelSet,
  seed: z.int().nonnegative(),
  emptiedBackgroundUsable: z.boolean().nullable(),
  marginSeamsClean: z.boolean().nullable(),
  piecesStandClear: z.boolean().nullable(),
  facesClearAfterEnlarge: z.boolean().nullable(),
  logoSpellingNote: z.string(),
  notes: z.string(),
});
export type HumanJudgment = z.infer<typeof HumanJudgment>;

export class MissingModelsError extends Error {
  readonly missing: string[];

  constructor(missing: string[]) {
    super(`Missing ComfyUI model(s) (no downloads allowed): ${missing.join(', ')}`);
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

/** Model filenames required for each step and model set. */
export function modelsForStep(step: TrialStep, modelSet: ModelSet): string[] {
  if (modelSet === 'baseline') {
    if (step === 'enlarge') return ['4x-UltraSharp.pth'];
    if (step === 'find-cut') return ['BiRefNet/BiRefNet-general.safetensors', 'sam3.1.pt'];
    if (step === 'reel-area' || step === 'remove-foreground' || step === 'remove-frame' || step === 'thin-frame' || step === 'symbols-from-frame') {
      return ['flux1-dev-kontext_fp8_scaled.safetensors', 'flux1-dev-fp8.safetensors'];
    }
    return ['flux1-dev-fp8.safetensors'];
  }
  if (modelSet === 'set1') {
    if (step === 'enlarge') return ['4xNomos2_realplksr_dysample.pth'];
    if (step === 'find-cut') return ['BiRefNet/BiRefNet-general.safetensors', 'sam3.1.pt'];
    if (step === 'concept-guide' || step === 'margin' || step === 'symbol-sheet' || step === 'logo' || step === 'bonus-background' || step === 'upright-background') {
      return ['z-image-turbo-fp8.safetensors', 'z-image-turbo-fun-controlnet.safetensors', 'qwen_2.5_vl_7b_fp8_scaled.safetensors', 'qwen_image_vae.safetensors'];
    }
    return ['flux2-klein-4b.safetensors', 't5xxl_fp8_e4m3fn.safetensors', 'ae.safetensors'];
  }
  // Set 2 (conditional fallback only)
  if (step === 'enlarge') return ['4xNomos8kHAT-L_otf.pth'];
  if (step === 'find-cut') return ['BiRefNet/BiRefNet-general.safetensors', 'sam3.1.pt'];
  if (step === 'concept-guide' || step === 'margin' || step === 'symbol-sheet' || step === 'logo' || step === 'bonus-background' || step === 'upright-background') {
    return ['qwen-image-2512-gguf.gguf', 'qwen_2.5_vl_7b_fp8_scaled.safetensors', 'qwen_image_vae.safetensors'];
  }
  return ['qwen-image-edit-2511-gguf.gguf', 'qwen-image-edit-2511-lightning-4step.safetensors', 'qwen_2.5_vl_7b_fp8_scaled.safetensors', 'qwen_image_vae.safetensors'];
}

/** Deterministic SHA-256 identity of the trial inputs and pass criteria. */
export function computeInputHash(inputs: TrialInputs, criteria: PassCriteria = defaultCriteria): string {
  const canonical = JSON.stringify({ inputs, criteria });
  return createHash('sha256').update(canonical).digest('hex');
}

/** Records the pass criteria to `criteria.json` before any run begins. */
export async function recordCriteria(outDir: string, criteria: PassCriteria = defaultCriteria): Promise<string> {
  await mkdir(outDir, { recursive: true });
  const target = join(outDir, 'criteria.json');
  await writeFile(target, JSON.stringify(criteria, null, 2));
  return target;
}

const modelFolders = ['checkpoints', 'diffusion_models', 'text_encoders', 'vae', 'upscale_models', 'rmbg', 'sams'] as const;

/** Queries ComfyUI's `/models/*` endpoints and fails with `MissingModelsError` if any required model is absent. Never downloads. */
export async function checkComfyModels(origin: string, requiredModels: readonly string[], signal?: AbortSignal): Promise<void> {
  const unique = [...new Set(requiredModels)];
  if (unique.length === 0) return;

  const available = new Set<string>();
  const timeout = AbortSignal.timeout(10_000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

  for (const folder of modelFolders) {
    const res = await fetch(new URL(`/models/${folder}`, origin), { signal: combined });
    if (!res.ok) continue;
    const list = z.array(z.string()).safeParse(await res.json());
    if (list.success) {
      for (const item of list.data) available.add(item.replaceAll('\\', '/'));
    }
  }

  const missing = unique.filter(model => !available.has(model));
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
  cells: readonly Region[];
};

/** Evaluates guide edge error, opening start size, and window open shares against Slice 3 criteria. */
export function measureGuideAndReels(
  guide: GuideSpec,
  detectedWindows: readonly Region[],
  opening: Region,
  imageSize: Dimensions,
  criteria: PassCriteria = defaultCriteria,
) {
  let maxEdgeErrorPx = 0;
  let minOpenWidthShare = 1;
  let minOpenHeightShare = 1;

  const count = Math.min(guide.cells.length, detectedWindows.length);
  for (let i = 0; i < count; i++) {
    const cell = guide.cells[i]!;
    const win = detectedWindows[i]!;
    const leftErr = Math.abs(win.x - cell.x);
    const topErr = Math.abs(win.y - cell.y);
    const rightErr = Math.abs((win.x + win.width) - (cell.x + cell.width));
    const bottomErr = Math.abs((win.y + win.height) - (cell.y + cell.height));
    maxEdgeErrorPx = Math.max(maxEdgeErrorPx, leftErr, topErr, rightErr, bottomErr);
    minOpenWidthShare = Math.min(minOpenWidthShare, cell.width > 0 ? win.width / cell.width : 0);
    minOpenHeightShare = Math.min(minOpenHeightShare, cell.height > 0 ? win.height / cell.height : 0);
  }
  if (count === 0) {
    minOpenWidthShare = 0;
    minOpenHeightShare = 0;
  }

  const openingWidthShare = imageSize.width > 0 ? opening.width / imageSize.width : 0;
  const openingHeightShare = imageSize.height > 0 ? opening.height / imageSize.height : 0;
  const requiredWidthShare = Math.min(criteria.maxOpeningWidthShare, criteria.minOpeningWidthPerColShare * guide.columns);
  const openingMeetsStartSize = openingHeightShare >= criteria.minOpeningHeightShare && openingWidthShare >= requiredWidthShare;
  const windowsMeetsOpenShare = minOpenWidthShare >= criteria.minWindowOpenWidthShare && minOpenHeightShare >= criteria.minWindowOpenHeightShare;
  const edgesWithinLimit = maxEdgeErrorPx <= criteria.maxWindowEdgeErrorPx;

  return {
    maxEdgeErrorPx,
    openingWidthShare,
    openingHeightShare,
    minOpenWidthShare,
    minOpenHeightShare,
    openingMeetsStartSize,
    windowsMeetsOpenShare,
    edgesWithinLimit,
    usable: openingMeetsStartSize && windowsMeetsOpenShare && edgesWithinLimit,
  };
}

export type ReelSide = 'top' | 'right' | 'bottom' | 'left';

/**
 * Classifies whether a generated concept has a clear edge on all four sides around `guideOpening`
 * by comparing luminance contrast just inside vs just outside each guide edge.
 */
export function classifyGuideReelEdge(
  rgba: Uint8Array,
  dimensions: Dimensions,
  guideOpening: Region,
  minContrast = 18,
): { bounded: boolean; missingSides: ReelSide[]; edgeStrengths: Record<ReelSide, number> } {
  const { width, height } = dimensions;
  const luma = (x: number, y: number) => {
    const cx = Math.max(0, Math.min(width - 1, Math.round(x)));
    const cy = Math.max(0, Math.min(height - 1, Math.round(y)));
    const idx = (cy * width + cx) * 4;
    return 0.299 * (rgba[idx] ?? 0) + 0.587 * (rgba[idx + 1] ?? 0) + 0.114 * (rgba[idx + 2] ?? 0);
  };

  const sampleHorizontal = (yIn: number, yOut: number) => {
    const step = Math.max(1, Math.floor(guideOpening.width / 12));
    let total = 0;
    let count = 0;
    for (let x = guideOpening.x + 2; x < guideOpening.x + guideOpening.width - 2; x += step) {
      total += Math.abs(luma(x, yIn) - luma(x, yOut));
      count++;
    }
    return count > 0 ? total / count : 0;
  };

  const sampleVertical = (xIn: number, xOut: number) => {
    const step = Math.max(1, Math.floor(guideOpening.height / 12));
    let total = 0;
    let count = 0;
    for (let y = guideOpening.y + 2; y < guideOpening.y + guideOpening.height - 2; y += step) {
      total += Math.abs(luma(xIn, y) - luma(xOut, y));
      count++;
    }
    return count > 0 ? total / count : 0;
  };

  const pad = 4;
  const edgeStrengths: Record<ReelSide, number> = {
    top: sampleHorizontal(guideOpening.y + pad, guideOpening.y - pad),
    right: sampleVertical(guideOpening.x + guideOpening.width - pad, guideOpening.x + guideOpening.width + pad),
    bottom: sampleHorizontal(guideOpening.y + guideOpening.height - pad, guideOpening.y + guideOpening.height + pad),
    left: sampleVertical(guideOpening.x + pad, guideOpening.x - pad),
  };

  const missingSides = (['top', 'right', 'bottom', 'left'] as const).filter(side => edgeStrengths[side] < minContrast);
  return { bounded: missingSides.length === 0, missingSides, edgeStrengths };
}

// ---------------------------------------------------------------- ComfyUI host integration

type PreparedJob = {
  graph: Graph;
  outputNode: string;
  upload?: { filename: string; bytes: Buffer } | undefined;
};

function buildTrialGraph(
  spec: CaseSpec,
  step: TrialStep,
  modelSet: ModelSet,
  seed: number,
  prefix: string,
  hasUpload: boolean,
): PreparedJob {
  const models = modelsForStep(step, modelSet);
  const graph: Graph = {
    '1': { class_type: 'ModelLoader', inputs: { model_name: models[0] ?? 'unknown', all_models: models } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: `${spec.prompt} (${step}, ${spec.style})` } },
    '3': { class_type: 'KSampler', inputs: { model: ['1', 0], positive: ['2', 0], seed } },
    '8': { class_type: 'SaveImage', inputs: { images: ['3', 0], filename_prefix: prefix } },
  };
  if (hasUpload) {
    graph['9'] = { class_type: 'LoadImage', inputs: { image: `${prefix}.png` } };
  }
  return { graph, outputNode: '8' };
}

const HistoryEntry = z.object({
  status: z.object({
    status_str: z.string(),
    messages: z.array(z.tuple([z.string(), z.record(z.string(), z.unknown())])).optional(),
  }),
  outputs: z.record(z.string(), z.object({ images: z.array(z.record(z.string(), z.string())) })),
});

async function readPeakMemoryMb(origin: string, signal: AbortSignal): Promise<number | null> {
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

/** Strips any ComfyUI workflow or EXIF metadata from a PNG buffer before saving. */
async function stripPngMetadata(bytes: Buffer): Promise<Buffer> {
  return sharp(bytes).png().toBuffer();
}

async function executeComfyJob(
  origin: string,
  job: PreparedJob,
  clientId: string,
  signal?: AbortSignal,
): Promise<{ pngs: Buffer[]; seconds: number | null; peakMemoryMb: number | null }> {
  const timeout = AbortSignal.timeout(900_000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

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
  const { prompt_id: promptId } = z.object({ prompt_id: z.string().min(1) }).parse(await queued.json());

  for (;;) {
    const histRes = await fetch(new URL(`/history/${promptId}`, origin), { signal: combined });
    if (!histRes.ok) throw new Error(`ComfyUI /history failed: ${histRes.status}`);
    const map = z.record(z.string(), HistoryEntry).parse(await histRes.json());
    const entry = map[promptId];
    if (!entry) {
      await delay(200, undefined, { signal: combined });
      continue;
    }
    if (entry.status.status_str !== 'success') {
      throw new Error(`ComfyUI job failed for ${clientId}: ${entry.status.status_str}`);
    }
    const images = entry.outputs[job.outputNode]?.images ?? [];
    if (images.length === 0) throw new Error(`ComfyUI returned no images for ${clientId}`);
    const at = (name: string) => entry.status.messages?.find(([evt]) => evt === name)?.[1].timestamp;
    const start = at('execution_start');
    const end = at('execution_success');
    const seconds = typeof start === 'number' && typeof end === 'number' ? (end - start) / 1000 : null;
    const pngs = await Promise.all(images.map(async img => {
      const view = await fetch(new URL(`/view?${new URLSearchParams(img).toString()}`, origin), { signal: combined });
      if (!view.ok) throw new Error(`ComfyUI /view failed: ${view.status}`);
      return stripPngMetadata(Buffer.from(await view.arrayBuffer()));
    }));
    const peakMemoryMb = await readPeakMemoryMb(origin, combined);
    return { pngs, seconds, peakMemoryMb };
  }
}

// ---------------------------------------------------------------- durable runner & gates

const TryRecordSchema = z.object({
  part: z.enum(['part1', 'part2']),
  modelSet: ModelSet,
  caseId: z.string(),
  step: z.union([Part1Step, Part2Step]),
  seed: z.number(),
  status: z.enum(['completed', 'failed']),
  seconds: z.number().nullable(),
  peakMemoryMb: z.number().nullable(),
  pictures: z.number(),
  error: z.string().optional(),
});
export type TryRecord = z.infer<typeof TryRecordSchema>;

export type PartGateReport = {
  part: TrialPart;
  results: TryRecord[];
  set2TriggeredSteps: TrialStep[];
  gateStatus: 'passed' | 'failed';
};

export type TrialReport = {
  inputHash: string;
  criteria: PassCriteria;
  part1: PartGateReport;
  part2: PartGateReport;
};

async function runSingleTry(
  origin: string,
  outDir: string,
  part: TrialPart,
  modelSet: ModelSet,
  spec: CaseSpec,
  step: TrialStep,
  seed: number,
  conceptUpload?: Buffer,
): Promise<TryRecord> {
  const tryDir = join(outDir, 'tries', part, modelSet, spec.id, step);
  const recordPath = join(tryDir, `${seed}.json`);
  if (existsSync(recordPath)) {
    return TryRecordSchema.parse(JSON.parse(await readFile(recordPath, 'utf8')));
  }

  await mkdir(tryDir, { recursive: true });
  const prefix = `wg_${part}_${modelSet}_${spec.id}_${step}_${seed}`;
  const job = buildTrialGraph(spec, step, modelSet, seed, prefix, Boolean(conceptUpload));
  if (conceptUpload) job.upload = { filename: `${prefix}.png`, bytes: conceptUpload };

  let record: TryRecord;
  try {
    const res = await executeComfyJob(origin, job, prefix);
    for (let i = 0; i < res.pngs.length; i++) {
      await writeFile(join(tryDir, `${seed}-${i}.png`), res.pngs[i]!);
    }
    record = {
      part,
      modelSet,
      caseId: spec.id,
      step,
      seed,
      status: 'completed',
      seconds: res.seconds,
      peakMemoryMb: res.peakMemoryMb,
      pictures: res.pngs.length,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Transient transport/500 errors stop the run so it can resume cleanly without marking the try permanently failed.
    if (/failed: 5\d\d|ECONNREFUSED|fetch failed/i.test(msg)) throw err;
    record = {
      part,
      modelSet,
      caseId: spec.id,
      step,
      seed,
      status: 'failed',
      seconds: null,
      peakMemoryMb: null,
      pictures: 0,
      error: msg,
    };
  }
  await writeFile(recordPath, JSON.stringify(record, null, 2));
  return record;
}

async function runPart(
  origin: string,
  outDir: string,
  part: TrialPart,
  inputs: TrialInputs,
  conceptUploads: ReadonlyMap<string, Buffer>,
): Promise<PartGateReport> {
  const results: TryRecord[] = [];
  const failedSet1Steps = new Set<TrialStep>();

  // Baseline and Set 1 run on matched seeds and cases.
  for (const modelSet of ['baseline', 'set1'] as const) {
    for (const spec of inputs.cases) {
      const steps = stepsForCase(spec, part, inputs);
      const required = steps.flatMap(step => modelsForStep(step, modelSet));
      await checkComfyModels(origin, required);

      for (const step of steps) {
        for (const seed of inputs.seeds) {
          const rec = await runSingleTry(origin, outDir, part, modelSet, spec, step, seed, conceptUploads.get(spec.id));
          results.push(rec);
          if (modelSet === 'set1' && rec.status === 'failed') {
            failedSet1Steps.add(step);
          }
        }
      }
    }
  }

  // Conditional Set 2 runs ONLY for steps where Set 1 failed.
  const set2TriggeredSteps = [...failedSet1Steps];
  if (set2TriggeredSteps.length > 0) {
    for (const spec of inputs.cases) {
      const steps = stepsForCase(spec, part, inputs).filter(s => failedSet1Steps.has(s));
      if (steps.length === 0) continue;
      await checkComfyModels(origin, steps.flatMap(step => modelsForStep(step, 'set2')));
      for (const step of steps) {
        for (const seed of inputs.seeds) {
          const rec = await runSingleTry(origin, outDir, part, 'set2', spec, step, seed, conceptUploads.get(spec.id));
          results.push(rec);
        }
      }
    }
  }

  const allSet1Or2Passed = inputs.cases.every(spec =>
    stepsForCase(spec, part, inputs).every(step => {
      const set1Tries = results.filter(r => r.modelSet === 'set1' && r.caseId === spec.id && r.step === step && r.status === 'completed');
      const set2Tries = results.filter(r => r.modelSet === 'set2' && r.caseId === spec.id && r.step === step && r.status === 'completed');
      return set1Tries.length >= 1 || set2Tries.length >= 1;
    }),
  );

  return { part, results, set2TriggeredSteps, gateStatus: allSet1Or2Passed ? 'passed' : 'failed' };
}

/** Runs the whole-game model trial (Part 1, Part 2, or both) against ComfyUI with durable resumability. */
export async function runTrialWholeGame(options: {
  comfyOrigin: string;
  outDir: string;
  inputs: TrialInputs;
  part?: 'part1' | 'part2' | 'all';
  criteria?: PassCriteria;
}): Promise<TrialReport> {
  const { comfyOrigin, outDir, inputs, part = 'all', criteria = defaultCriteria } = options;
  await recordCriteria(outDir, criteria);

  const inputHash = computeInputHash(inputs, criteria);
  const manifestPath = join(outDir, 'manifest.json');
  if (existsSync(manifestPath)) {
    const existing = z.object({ inputHash: z.string() }).parse(JSON.parse(await readFile(manifestPath, 'utf8')));
    if (existing.inputHash !== inputHash) {
      throw new InputMismatchError(existing.inputHash, inputHash);
    }
  } else {
    await writeFile(manifestPath, JSON.stringify({ inputHash, createdAt: new Date().toISOString() }, null, 2));
  }

  const conceptUploads = new Map<string, Buffer>();
  for (const spec of inputs.cases) {
    if (spec.conceptPicturePath) {
      conceptUploads.set(spec.id, await readFile(spec.conceptPicturePath));
    }
  }

  const emptyGate = (p: TrialPart): PartGateReport => ({ part: p, results: [], set2TriggeredSteps: [], gateStatus: 'passed' });
  const part1 = part === 'part2' ? emptyGate('part1') : await runPart(comfyOrigin, outDir, 'part1', inputs, conceptUploads);
  const part2 = part === 'part1' ? emptyGate('part2') : await runPart(comfyOrigin, outDir, 'part2', inputs, conceptUploads);

  const report: TrialReport = { inputHash, criteria, part1, part2 };
  await writeFile(join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  return report;
}

// ---------------------------------------------------------------- human judgments & private comparison page

export async function saveHumanJudgments(outDir: string, judgments: readonly HumanJudgment[]): Promise<string> {
  await mkdir(outDir, { recursive: true });
  const parsed = z.array(HumanJudgment).parse(judgments);
  const target = join(outDir, 'judgments.json');
  await writeFile(target, JSON.stringify(parsed, null, 2));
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

/** Generates a single private HTML comparison page in `outDir` (never committed to Git). */
export async function generateComparisonHtml(
  outDir: string,
  report: TrialReport,
  judgments: readonly HumanJudgment[] = [],
): Promise<string> {
  await mkdir(outDir, { recursive: true });
  const caseTitles = new Map(defaultCases().map(c => [c.id, c.title]));

  const renderGate = (title: string, gate: PartGateReport) => {
    const rows = gate.results.map(r => `<tr>
      <td>${escapeHtml(caseTitles.get(r.caseId) ?? r.caseId)}</td>
      <td>${escapeHtml(r.step)}</td>
      <td>${escapeHtml(r.modelSet)}</td>
      <td>${r.seed}</td>
      <td>${escapeHtml(r.status)}</td>
      <td>${r.seconds ?? '-'}</td>
      <td>${r.peakMemoryMb ?? '-'}</td>
    </tr>`).join('\n');
    return `<section>
      <h2>${escapeHtml(title)} (Gate: ${escapeHtml(gate.gateStatus)})</h2>
      <p>Conditional Set 2 triggered steps: ${escapeHtml(gate.set2TriggeredSteps.join(', ') || 'none')}</p>
      <table>
        <thead><tr><th>Case</th><th>Step</th><th>Set</th><th>Seed</th><th>Status</th><th>Seconds</th><th>Peak MB</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </section>`;
  };

  const judgmentRows = judgments.map(j => `<tr>
    <td>${escapeHtml(j.caseId)}</td>
    <td>${escapeHtml(j.step)}</td>
    <td>${escapeHtml(j.modelSet)}</td>
    <td>${j.seed}</td>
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
    th, td { border: 1px solid #33333d; padding: 6px 10px; text-align: left; font-size: 13px; }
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
  ${renderGate('Part 1: Slice 12 Split Edits', report.part1)}
  ${renderGate('Part 2: Whole-Game Steps (4-Case Matrix with Pond Exceptions)', report.part2)}
  <section>
    <h2>Independent Human Judgments</h2>
    <table>
      <thead><tr><th>Case</th><th>Step</th><th>Set</th><th>Seed</th><th>Emptied BG</th><th>Margin Seams</th><th>Pieces Clear</th><th>Faces</th><th>Logo Spelling</th><th>Notes</th></tr></thead>
      <tbody>${judgmentRows}</tbody>
    </table>
  </section>
</body>
</html>`;

  const target = join(outDir, 'comparison.html');
  await writeFile(target, html, 'utf8');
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
  if (!values.comfy || !/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(values.comfy) || !values.inputs || !values.out) {
    throw new Error('Supply --comfy http://127.0.0.1:PORT, --inputs FILE, and --out DIRECTORY.');
  }
  const part = z.enum(['part1', 'part2', 'all']).parse(values.part);
  const inputsDir = dirname(resolve(values.inputs));
  const rawInputs = TrialInputs.parse(JSON.parse(await readFile(values.inputs, 'utf8')));
  const inputs: TrialInputs = {
    ...rawInputs,
    cases: rawInputs.cases.map(c => (c.conceptPicturePath ? { ...c, conceptPicturePath: resolve(inputsDir, c.conceptPicturePath) } : c)),
  };

  if (values['check-only']) {
    const models = inputs.cases.flatMap(spec => [
      ...stepsForCase(spec, 'part1', inputs).flatMap(s => [...modelsForStep(s, 'baseline'), ...modelsForStep(s, 'set1')]),
      ...stepsForCase(spec, 'part2', inputs).flatMap(s => [...modelsForStep(s, 'baseline'), ...modelsForStep(s, 'set1')]),
    ]);
    await checkComfyModels(values.comfy, models);
    console.log('All baseline and set1 models are present on ComfyUI.');
    return;
  }

  const report = await runTrialWholeGame({ comfyOrigin: values.comfy, outDir: values.out, inputs, part });
  const judgments = values.judgments
    ? z.array(HumanJudgment).parse(JSON.parse(await readFile(values.judgments, 'utf8')))
    : [];
  const htmlPath = await generateComparisonHtml(values.out, report, judgments);
  console.log(`Report written to ${join(values.out, 'report.json')} and ${htmlPath}`);
}

if (import.meta.main) await main();
