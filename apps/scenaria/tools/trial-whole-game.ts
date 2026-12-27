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
import { chooseKeyColor, findReelArea } from '../../../libs/scenaria/provider/reel-area.ts';
import {
  fillWords,
  lookupConceptLayerStage,
  lookupLayer,
  prepareConcept,
  reelAreaPrompt,
  type Graph,
} from '../../../libs/scenaria/provider/workflows.ts';
import { cardTurn } from './trial-layers.ts';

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
export type StepInputKind = 'none' | 'concept' | 'emptied-host' | 'emptied-bg' | 'cut-frame' | 'cut-symbols';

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
  leftObject: z.string().min(1).optional(),
  rightObject: z.string().min(1).optional(),
  symbols: z.array(z.string().min(1)).min(1),
  grid: z.strictObject({ columns: z.int().min(1), rows: z.int().min(1) }),
  windowKind: z.enum(['single', 'per-cell']),
  isPond: z.boolean(),
  conceptPicturePath: z.string().optional(),
  stepPrompts: z.record(z.string(), z.string()).optional(),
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
  compactOpeningHeightShare: z.literal(0.49),
  compactOpeningWidthPerColShare: z.literal(0.092),
  compactOpeningMaxWidthShare: z.literal(0.46),
  wideOpeningWidthShare: z.literal(0.55),
  wideOpeningHeightShare: z.literal(0.58),
  maxReassembledDiff: z.literal(3.1),
  requireFourSidedReelEdge: z.literal(true),
  requireNoOom: z.literal(true),
  logoSpellingIsPassMark: z.literal(false),
  stepRules: z.record(z.string(), StepUsabilityRule),
});
export type PassCriteria = z.infer<typeof PassCriteria>;

const allStepsList: readonly TrialStep[] = [...part1Steps, ...part2Steps];

function defaultStepRules(): Record<string, z.infer<typeof StepUsabilityRule>> {
  const humanSteps = new Set<string>([
    'remove-foreground',
    'remove-frame',
    'layer-fill',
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
  const rules: Record<string, z.infer<typeof StepUsabilityRule>> = {};
  for (const step of allStepsList) {
    rules[step] = {
      requiresHumanJudgment: humanSteps.has(step),
      description: step === 'reel-area'
        ? 'Real change inside target and accepted by findReelArea.'
        : step === 'concept-guide'
          ? 'Guide windows within 8px, >=80%x75% open share, 4-sided reel edge (or human verdict until 2b), side pieces counted separately.'
          : 'Real change/target output size, no OOM, reassembly diff <= 3.1 where applicable, and human usability verdict.',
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
  compactOpeningHeightShare: 0.49,
  compactOpeningWidthPerColShare: 0.092,
  compactOpeningMaxWidthShare: 0.46,
  wideOpeningWidthShare: 0.55,
  wideOpeningHeightShare: 0.58,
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
  bothSidePiecesWholeAndClear: z.boolean().nullable().optional(),
  openingKind: z.enum(['compact', 'wide']).optional(),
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

/** Default four-case matrix: three new made-up games with named symbols plus the garden pond. */
export function defaultCases(): CaseSpec[] {
  return [
    {
      id: 'dark-realistic',
      title: 'Dark Realistic Ruin',
      style: 'dark realistic painted slot art, rich stone and gold',
      prompt: 'Ancient sunken temple vault with carved basalt frame. On the left, a stone guardian statue. On the right, a bronze treasure urn.',
      leftObject: 'stone guardian statue',
      rightObject: 'bronze treasure urn',
      symbols: ['scarab', 'ankh', 'cobra', 'eye', 'lotus', 'chalice'],
      grid: { columns: 5, rows: 3 },
      windowKind: 'per-cell',
      isPond: false,
    },
    {
      id: 'cartoon-large',
      title: 'Cartoon Harbor',
      style: 'bright stylized cartoon illustration, crisp silhouettes',
      prompt: 'Sunny pirate dock with rope-bound timber frame. On the left, a seagull captain. On the right, a barrel of gold coins.',
      leftObject: 'seagull captain',
      rightObject: 'barrel of gold coins',
      symbols: ['compass', 'anchor', 'parrot', 'cutlass', 'map', 'crown'],
      grid: { columns: 6, rows: 5 },
      windowKind: 'single',
      isPond: false,
    },
    {
      id: 'mid-style',
      title: 'Clockwork Conservatory',
      style: 'semi-realistic painterly steampunk illustration',
      prompt: 'Brass greenhouse atrium with thin filigree frame. On the left, an automaton owl. On the right, a glowing glass terrarium.',
      leftObject: 'automaton owl',
      rightObject: 'glowing glass terrarium',
      symbols: ['pocketwatch', 'gear', 'orchid', 'key', 'monocle', 'prism'],
      grid: { columns: 3, rows: 3 },
      windowKind: 'single',
      isPond: false,
    },
    {
      id: 'pond',
      title: 'Garden Pond',
      style: 'dusk painted garden pond',
      prompt: 'Carved dark wood frame with gold corners on stone pillars over a formal garden pond. On the left, a copper lantern. On the right, a matching copper lantern.',
      leftObject: 'left copper lantern',
      rightObject: 'right copper lantern',
      symbols: ['koi', 'lily', 'lantern', 'frog', 'pebble', 'fan'],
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
    case 'empty-frame':
      return 'emptied-host';
    case 'margin':
    case 'enlarge':
    case 'bonus-background':
    case 'upright-background':
      return 'emptied-bg';
    case 'thin-frame':
    case 'symbols-from-frame':
      return 'cut-frame';
    case 'symbol-sheet':
      return 'cut-symbols';
    default:
      return 'concept';
  }
}

export function expectedOutputSize(step: TrialStep, inputDim: Dimensions): Dimensions {
  if (step === 'margin') return { width: 1536, height: 864 };
  if (step === 'upright-background') return { width: 896, height: 1536 };
  if (step === 'symbol-sheet') return { width: 1152, height: 768 };
  if (step === 'enlarge') return { width: inputDim.width * 4, height: inputDim.height * 4 };
  return inputDim;
}

/** Computes #785 guide opening and per-cell window rectangles for `compact` or `wide` openings. */
export function guideRectangles(
  imageSize: Dimensions,
  grid: { columns: number; rows: number },
  kind: 'compact' | 'wide' = 'compact',
  criteria: PassCriteria = defaultCriteria,
): GuideSpec {
  const widthShare = kind === 'compact'
    ? Math.min(criteria.compactOpeningMaxWidthShare, criteria.compactOpeningWidthPerColShare * grid.columns)
    : criteria.wideOpeningWidthShare;
  const heightShare = kind === 'compact' ? criteria.compactOpeningHeightShare : criteria.wideOpeningHeightShare;

  const openW = Math.round(imageSize.width * widthShare);
  const openH = Math.round(imageSize.height * heightShare);
  const openX = Math.round((imageSize.width - openW) / 2);
  const openY = Math.round((imageSize.height - openH) / 2);
  const opening: Region = { x: openX, y: openY, width: openW, height: openH };

  const cellW = openW / grid.columns;
  const cellH = openH / grid.rows;
  const winW = Math.round(cellW * 0.82);
  const winH = Math.round(cellH * 0.77);
  const windows: Region[] = [];
  for (let r = 0; r < grid.rows; r++) {
    for (let c = 0; c < grid.columns; c++) {
      windows.push({
        x: Math.round(openX + c * cellW + (cellW - winW) / 2),
        y: Math.round(openY + r * cellH + (cellH - winH) / 2),
        width: winW,
        height: winH,
      });
    }
  }
  return { columns: grid.columns, rows: grid.rows, opening, windows };
}

/** Renders a clean black-and-white guide PNG for the concept-guide step. */
async function renderGuidePng(imageSize: Dimensions, guide: GuideSpec): Promise<Buffer> {
  const { width, height } = imageSize;
  const buf = Buffer.alloc(width * height * 4, 0);
  for (let i = 3; i < buf.length; i += 4) buf[i] = 255;

  const drawRect = (rect: Region, val: number) => {
    for (let y = Math.max(0, rect.y); y < Math.min(height, rect.y + rect.height); y++) {
      for (let x = Math.max(0, rect.x); x < Math.min(width, rect.x + rect.width); x++) {
        if (x === rect.x || x === rect.x + rect.width - 1 || y === rect.y || y === rect.y + rect.height - 1) {
          const idx = (y * width + x) * 4;
          buf[idx] = val;
          buf[idx + 1] = val;
          buf[idx + 2] = val;
        }
      }
    }
  };
  drawRect(guide.opening, 255);
  for (const w of guide.windows) drawRect(w, 180);
  return sharp(buf, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

/** Builds a masked RGBA PNG with alpha=0 inside the target edit box for layer-fill. */
async function applyCenterMaskAlpha(png: Buffer, width: number, height: number): Promise<Buffer> {
  const raw = await sharp(png).ensureAlpha().raw().toBuffer();
  const out = Buffer.from(raw);
  const x0 = Math.floor(width * 0.25);
  const x1 = Math.ceil(width * 0.75);
  const y0 = Math.floor(height * 0.25);
  const y1 = Math.ceil(height * 0.75);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      out[(y * width + x) * 4 + 3] = 0;
    }
  }
  return sharp(out, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

/** Pads an image onto a larger canvas (for margin or upright-background) so the model outpaints the border. */
async function padToCanvas(png: Buffer, target: Dimensions): Promise<Buffer> {
  const meta = await sharp(png).metadata();
  const w = meta.width ?? target.width;
  const h = meta.height ?? target.height;
  const fitScale = Math.min(target.width / w, target.height / h, 1);
  const rw = Math.max(1, Math.round(w * fitScale));
  const rh = Math.max(1, Math.round(h * fitScale));
  const resized = await sharp(png).resize(rw, rh).png().toBuffer();
  const left = Math.floor((target.width - rw) / 2);
  const top = Math.floor((target.height - rh) / 2);
  return sharp({
    create: { width: target.width, height: target.height, channels: 4, background: { r: 16, g: 16, b: 20, alpha: 255 } },
  })
    .composite([{ input: resized, left, top }])
    .png()
    .toBuffer();
}

// ---------------------------------------------------------------- graph builders & requirements derivation

type PreparedJob = {
  graph: Graph;
  outputNode: string;
  upload?: { filename: string; bytes: Buffer } | undefined;
};

function buildKleinEditGraph(prompt: string, seed: number, prefix: string, dimensions: Dimensions): PreparedJob {
  return {
    outputNode: '8',
    graph: {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: 'flux-2-klein-4b.safetensors', weight_dtype: 'default' } },
      '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_3_4b_fp4_flux2.safetensors', type: 'flux2' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: 'flux2-vae.safetensors' } },
      '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: prompt } },
      '5': { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['4', 0] } },
      '9': { class_type: 'LoadImage', inputs: { image: `${prefix}.png` } },
      '10': { class_type: 'VAEEncode', inputs: { pixels: ['9', 0], vae: ['3', 0] } },
      '11': { class_type: 'ReferenceLatent', inputs: { conditioning: ['4', 0], latent: ['10', 0] } },
      '12': { class_type: 'EmptyFlux2LatentImage', inputs: { width: dimensions.width, height: dimensions.height, batch_size: 1 } },
      '13': { class_type: 'Flux2Scheduler', inputs: { steps: 4, width: dimensions.width, height: dimensions.height } },
      '14': { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
      '15': { class_type: 'RandomNoise', inputs: { noise_seed: seed } },
      '16': { class_type: 'CFGGuider', inputs: { model: ['1', 0], positive: ['11', 0], negative: ['5', 0], cfg: 1 } },
      '6': {
        class_type: 'SamplerCustomAdvanced',
        inputs: { noise: ['15', 0], guider: ['16', 0], sampler: ['14', 0], sigmas: ['13', 0], latent_image: ['12', 0] },
      },
      '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['3', 0] } },
      '8': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: prefix } },
    },
  };
}

function buildZImageGuideGraph(prompt: string, seed: number, prefix: string, dimensions: Dimensions): PreparedJob {
  return {
    outputNode: '8',
    graph: {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: 'z_image_turbo_int8_convrot.safetensors', weight_dtype: 'default' } },
      '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_3_4b_fp4_mixed.safetensors', type: 'lumina2' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: 'ae.safetensors' } },
      '9': { class_type: 'ModelPatchLoader', inputs: { name: 'Z-Image-Turbo-Fun-Controlnet-Union-2.1-2602-8steps.safetensors' } },
      '10': { class_type: 'LoadImage', inputs: { image: `${prefix}.png` } },
      '11': { class_type: 'QwenImageDiffsynthControlnet', inputs: { model: ['1', 0], model_patch: ['9', 0], vae: ['3', 0], image: ['10', 0], strength: 0.85 } },
      '12': { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['11', 0], shift: 3 } },
      '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: prompt } },
      '5': { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['4', 0] } },
      '13': { class_type: 'EmptySD3LatentImage', inputs: { ...dimensions, batch_size: 1 } },
      '6': { class_type: 'KSampler', inputs: { model: ['12', 0], positive: ['4', 0], negative: ['5', 0], latent_image: ['13', 0], seed, steps: 8, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1 } },
      '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['3', 0] } },
      '8': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: prefix } },
    },
  };
}

function stepPromptFor(spec: CaseSpec, step: TrialStep, keyColorName = 'bright green'): string {
  const custom = spec.stepPrompts?.[step];
  if (custom) return custom;
  const parsed = readDirection(spec.prompt);
  const left = spec.leftObject ?? parsed.left;
  const right = spec.rightObject ?? parsed.right;
  const words = removalWords({ left, right, finish: parsed.finish });
  const symbolsList = spec.symbols.join(', ');

  switch (step) {
    case 'reel-area':
      return reelAreaPrompt(keyColorName);
    case 'remove-foreground':
      return words.objects.join(' ');
    case 'remove-frame':
      return words.frame;
    case 'layer-fill':
      return fillWords(sceneryDirection('Background', spec.prompt));
    case 'concept-guide':
      return `${spec.style}. ${spec.prompt} Grid: ${spec.grid.columns} by ${spec.grid.rows}, ${spec.windowKind} windows, plain empty panel inside the frame. Symbols: ${symbolsList}. No text.`;
    case 'empty-host':
      return `Remove ${left ?? 'the left foreground object'} and ${right ?? 'the right foreground object'} completely and paint the scenery behind them cleanly. Keep the frame intact.`;
    case 'empty-frame':
      return words.frame;
    case 'thin-frame':
      return `Make the frame rails thinner while preserving its exact style and material: ${spec.prompt}`;
    case 'symbols-from-frame':
      return `Remove any symbols inside the frame opening while keeping the frame intact: ${spec.prompt}`;
    case 'hidden-part':
      return `Complete the hidden feet and edges of the piece cleanly in the same style: ${spec.prompt}`;
    case 'margin':
      return `Extend the background scenery seamlessly into the outer margin: ${spec.prompt}`;
    case 'symbol-sheet':
      return `Create a 6-symbol sheet (${symbolsList}) matching the cut symbol style of ${spec.title}.`;
    case 'logo':
      return `Create an isolated game logo for "${spec.title}" in ${spec.style}.`;
    case 'bonus-piece':
      return `Relight the piece in warm golden bonus mode lighting: ${spec.prompt}`;
    case 'bonus-background':
      return `Transform the emptied background into a dramatic bonus mode palette: ${spec.prompt}`;
    case 'upright-background':
      return `Extend the emptied background vertically to 896x1536 portrait format: ${spec.prompt}`;
    default:
      return spec.prompt;
  }
}

function applyTemplateParameters(graph: Graph, prompt: string, seed: number, prefix: string): Graph {
  const out = structuredClone(graph);
  for (const node of Object.values(out)) {
    if (node.class_type === 'LoadImage' && 'image' in node.inputs) node.inputs.image = `${prefix}.png`;
    if (node.class_type === 'CLIPTextEncode' && 'text' in node.inputs && String(node.inputs.text).length > 0) node.inputs.text = prompt;
    if (node.class_type === 'KSampler' && 'seed' in node.inputs) node.inputs.seed = seed;
    if (node.class_type === 'RandomNoise' && 'noise_seed' in node.inputs) node.inputs.noise_seed = seed;
  }
  return out;
}

/** Builds a real ComfyUI graph for `(step, modelSet)`. Fails closed for unconfigured Set 2 templates. */
export function buildStepGraph(
  spec: CaseSpec,
  step: TrialStep,
  modelSet: ModelSet,
  seed: number,
  prefix: string,
  dimensions: Dimensions,
  inputs: TrialInputs,
  keyColorName = 'bright green',
): PreparedJob {
  const prompt = stepPromptFor(spec, step, keyColorName);
  const custom = inputs.workflowTemplates?.[`${modelSet}:${step}`] ?? inputs.workflowTemplates?.[step];
  if (custom) {
    return { graph: applyTemplateParameters(custom.graph, prompt, seed, prefix), outputNode: custom.outputNode };
  }

  if (modelSet === 'set2') {
    throw new MissingModelsError([`Set 2 workflowTemplates/${step} must be explicitly configured (no invented Set 2 model filenames)`]);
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
    const modelName = modelSet === 'baseline' ? '4x-UltraSharp.pth' : '4xNomos2_realplksr_dysample.safetensors';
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
        operation: { kind: 'concept', prompt, dimensions, references: [] },
      }, prefix);
      return { graph: prepared.graph, outputNode: prepared.output };
    }
    return buildZImageGuideGraph(prompt, seed, prefix, dimensions);
  }

  if (modelSet === 'baseline') {
    if (step === 'remove-foreground' || step === 'remove-frame') {
      const stage = lookupConceptLayerStage({ id: step === 'remove-foreground' ? 'flux-remove-foreground' : 'flux-remove-frame', version: 'v1' })!;
      return { graph: stage.graph({ prompt, seed, dimensions }, prefix), outputNode: '8' };
    }
    if (step === 'layer-fill') {
      const entry = lookupLayer({ id: 'flux-layer-fill', version: 'v1' })!;
      return { graph: entry.graph({ prompt, seed, dimensions, model: entry.model, settings: entry.settings }, prefix), outputNode: '8' };
    }
    if (step === 'reel-area' || step === 'empty-host' || step === 'empty-frame' || step === 'thin-frame' || step === 'symbols-from-frame' || step === 'hidden-part' || step === 'bonus-piece') {
      const entry = lookupLayer({ id: 'flux-reel-area', version: 'v1' })!;
      return { graph: entry.graph({ prompt, seed, dimensions, model: entry.model, settings: entry.settings }, prefix), outputNode: '8' };
    }
    if (step === 'margin' || step === 'upright-background' || step === 'bonus-background') {
      const entry = lookupLayer({ id: 'flux-empty', version: 'v2' })!;
      return { graph: entry.graph({ prompt, seed, dimensions, model: entry.model, settings: entry.settings }, prefix), outputNode: '8' };
    }
    const prepared = prepareConcept({
      requestId: prefix,
      seed,
      workflow: { id: 'flux-concept', version: 'v1' },
      operation: { kind: 'concept', prompt, dimensions, references: [] },
    }, prefix);
    return { graph: prepared.graph, outputNode: prepared.output };
  }

  // Set 1: Z-Image for concept/margin/sheet/logo/backgrounds, Klein for instruction edits
  if (step === 'layer-fill' || step === 'margin' || step === 'symbol-sheet' || step === 'logo' || step === 'bonus-background' || step === 'upright-background') {
    return buildZImageGuideGraph(prompt, seed, prefix, dimensions);
  }
  return buildKleinEditGraph(prompt, seed, prefix, dimensions);
}

/** Derives exact ComfyUI model files and node class_types directly from a finished graph. */
export function requirementsForGraph(graph: Graph): { models: ModelFileReq[]; nodes: string[] } {
  const models: ModelFileReq[] = [];
  const nodes = new Set<string>();
  const addModel = (folder: string, file: unknown) => {
    if (typeof file === 'string' && file.length > 0) models.push({ folder, file });
  };

  for (const node of Object.values(graph)) {
    nodes.add(node.class_type);
    const inp = node.inputs;
    if (node.class_type === 'CheckpointLoaderSimple') addModel('checkpoints', inp.ckpt_name);
    if (node.class_type === 'UNETLoader') addModel('diffusion_models', inp.unet_name);
    if (node.class_type === 'UnetLoaderGGUF') addModel('unet_gguf', inp.unet_name);
    if (node.class_type === 'CLIPLoader') addModel('text_encoders', inp.clip_name);
    if (node.class_type === 'VAELoader') addModel('vae', inp.vae_name);
    if (node.class_type === 'ModelPatchLoader') addModel('model_patches', inp.name);
    if (node.class_type === 'LoraLoaderModelOnly') addModel('loras', inp.lora_name);
    if (node.class_type === 'ControlNetLoader') addModel('controlnet', inp.control_net_name);
    if (node.class_type === 'UpscaleModelLoader') addModel('upscale_models', inp.model_name);
    if (node.class_type === 'BiRefNetRMBG') addModel('rmbg', 'BiRefNet/BiRefNet-general.safetensors');
  }
  return { models, nodes: [...nodes] };
}

/** Deterministic SHA-256 identity covering inputs, criteria, concept file bytes, and sample built graphs. */
export async function computeInputHash(inputs: TrialInputs, criteria: PassCriteria = defaultCriteria): Promise<string> {
  const fileHashes: Record<string, string> = {};
  for (const c of inputs.cases) {
    if (c.conceptPicturePath && existsSync(c.conceptPicturePath)) {
      const bytes = await readFile(c.conceptPicturePath);
      fileHashes[c.id] = createHash('sha256').update(bytes).digest('hex');
    }
  }
  const sampleGraphs: Record<string, Graph> = {};
  const firstCase = inputs.cases[0];
  const firstSeed = inputs.seeds[0] ?? 0;
  if (firstCase) {
    for (const step of [...stepsForCase(firstCase, 'part1', inputs), ...stepsForCase(firstCase, 'part2', inputs)]) {
      sampleGraphs[`baseline:${step}`] = buildStepGraph(firstCase, step, 'baseline', firstSeed, 'hash', defaultDimensions, inputs).graph;
      sampleGraphs[`set1:${step}`] = buildStepGraph(firstCase, step, 'set1', firstSeed, 'hash', defaultDimensions, inputs).graph;
    }
  }
  const canonical = JSON.stringify({ inputs, criteria, fileHashes, sampleGraphs });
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

const modelFolders = ['checkpoints', 'diffusion_models', 'unet_gguf', 'text_encoders', 'vae', 'upscale_models', 'rmbg', 'model_patches', 'loras', 'controlnet'] as const;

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
  openingKind: 'compact' | 'wide' = 'compact',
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
  const requiredWidthShare = openingKind === 'compact'
    ? Math.min(criteria.compactOpeningMaxWidthShare, criteria.compactOpeningWidthPerColShare * guide.columns)
    : criteria.wideOpeningWidthShare;
  const requiredHeightShare = openingKind === 'compact' ? criteria.compactOpeningHeightShare : criteria.wideOpeningHeightShare;
  const openingMeetsStartSize = openingHeightShare >= requiredHeightShare - 0.01 && openingWidthShare >= requiredWidthShare - 0.01;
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
  const missingSides: ReelSide[] = evenPanel
    ? (['top', 'right', 'bottom', 'left'] as const).filter(side => edgeStrengths[side] < minContrast)
    : ['top', 'right', 'bottom', 'left'];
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

function meanRgbDiff(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  if (len < 4) return 0;
  let sum = 0;
  const pixels = len / 4;
  for (let i = 0; i < pixels; i++) {
    const idx = i * 4;
    sum += (Math.abs(a[idx]! - b[idx]!) + Math.abs(a[idx + 1]! - b[idx + 1]!) + Math.abs(a[idx + 2]! - b[idx + 2]!)) / 3;
  }
  return sum / pixels;
}

// ---------------------------------------------------------------- ComfyUI execution & queue checks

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

async function isPromptInQueue(origin: string, promptId: string, signal: AbortSignal): Promise<boolean> {
  try {
    const res = await fetch(new URL('/queue', origin), { signal });
    if (!res.ok) return false;
    const text = await res.text();
    return text.includes(promptId);
  } catch {
    return false;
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
  wasResumedPending: boolean,
): Promise<{ pngs: Buffer[]; seconds: number | null; sampledPeakMemoryMb: number | null; oom: boolean; executionError?: string; missingPending?: boolean }> {
  let maxVramMb: number | null = null;
  for (;;) {
    const sampled = await sampleUsedVramMb(origin, signal);
    if (sampled !== null) maxVramMb = maxVramMb === null ? sampled : Math.max(maxVramMb, sampled);

    const histRes = await fetch(new URL(`/history/${promptId}`, origin), { signal });
    if (!histRes.ok) throw new Error(`ComfyUI /history failed: ${histRes.status}`);
    const map = z.record(z.string(), HistoryEntry).parse(await histRes.json());
    const entry = map[promptId];
    if (!entry) {
      if (wasResumedPending && !(await isPromptInQueue(origin, promptId, signal))) {
        return { pngs: [], seconds: null, sampledPeakMemoryMb: maxVramMb, oom: false, missingPending: true };
      }
      await delay(150, undefined, { signal });
      continue;
    }
    if (entry.status.status_str === 'cancelled' || entry.status.status_str === 'interrupted') {
      throw new Error(`ComfyUI job cancelled/interrupted for ${clientId}`);
    }
    if (entry.status.status_str !== 'success') {
      const msgText = JSON.stringify(entry.status.messages ?? []);
      if (/execution_interrupted/i.test(msgText)) {
        throw new Error(`ComfyUI job interrupted for ${clientId}`);
      }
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

  if (existsSync(pendingPath)) {
    try {
      const pending = z.object({ promptId: z.string().min(1) }).safeParse(JSON.parse(await readFile(pendingPath, 'utf8')));
      if (pending.success) {
        const resumed = await pollComfyHistory(origin, pending.data.promptId, job.outputNode, clientId, combined, true);
        if (!resumed.missingPending) {
          await rm(pendingPath, { force: true });
          return resumed;
        }
      }
    } catch {
      // Corrupt pending file; fall through to requeue
    }
    await rm(pendingPath, { force: true });
  }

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
  const promptId = z.object({ prompt_id: z.string().min(1) }).parse(await queued.json()).prompt_id;
  await writeFileAtomic(pendingPath, JSON.stringify({ promptId, startedAt: new Date().toISOString() }));

  const res = await pollComfyHistory(origin, promptId, job.outputNode, clientId, combined, false);
  await rm(pendingPath, { force: true });
  return res;
}

// ---------------------------------------------------------------- durable runner & gates

const TryMetricsSchema = z.object({
  width: z.number(),
  height: z.number(),
  blankOrUniform: z.boolean(),
  changedFromInputMean: z.number().nullable(),
  outsideMaskMeanDiff: z.number().nullable(),
  reassemblyDiff: z.number().nullable(),
  reelAreaAccepted: z.boolean().nullable(),
  reelEdgeBounded: z.boolean().nullable(),
  guideUsable: z.boolean().nullable(),
  guideMaxEdgeErrorPx: z.number().nullable(),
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
    const rule = criteria.stepRules[step];
    const needsHuman = rule?.requiresHumanJudgment ?? false;

    const assessSet = (set: ModelSet) => {
      let total = 0;
      let allCasesHaveOne = true;
      let anyOom = false;
      let pendingJudgment = false;
      const hasAnyRecord = results.some(r => r.modelSet === set && r.step === step);
      for (const c of applicableCases) {
        const recs = results.filter(r => r.modelSet === set && r.caseId === c.id && r.step === step);
        if (recs.some(r => r.oom)) anyOom = true;
        if (needsHuman) {
          for (const r of recs) {
            if (r.status === 'completed' && r.metrics?.usable) {
              const j = judgments.find(x => x.caseId === r.caseId && x.step === r.step && x.modelSet === r.modelSet && x.seed === r.seed);
              if (!j || j.overallUsable === null) pendingJudgment = true;
            }
          }
        }
        const usable = recs.filter(isTryUsable).length;
        if (usable < criteria.minUsableTriesPerCase) allCasesHaveOne = false;
        total += usable;
      }
      return { total, allCasesHaveOne, anyOom, hasAnyRecord, pendingJudgment };
    };

    const base = assessSet('baseline');
    const s1 = assessSet('set1');
    const s2 = assessSet('set2');

    const passesSet = (s: ReturnType<typeof assessSet>) =>
      base.hasAnyRecord && !base.pendingJudgment && s.hasAnyRecord && !s.anyOom && !s.pendingJudgment && s.allCasesHaveOne && s.total >= base.total - criteria.maxUsableDropVsBaseline;

    let stepStatus: GateStatus = 'failed';
    let proposedSet: ModelSet | 'none' = 'none';

    if (passesSet(s1)) {
      stepStatus = 'passed';
      proposedSet = 'set1';
    } else if (passesSet(s2)) {
      stepStatus = 'passed';
      proposedSet = 'set2';
    } else if ((base.pendingJudgment || s1.pendingJudgment || s2.pendingJudgment) && s1.hasAnyRecord) {
      stepStatus = 'pending_judgment';
    }

    // Trigger Set 2 ONLY when Set 1 has actually failed (not while pending judgment!)
    if (stepStatus === 'failed') {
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
    const frozen = join(outDir, 'frozen-concepts', spec.id, `${seed}.png`);
    if (existsSync(frozen)) return readFile(frozen);
    throw new MissingStepInputError(spec.id, step, kind);
  }

  const upstreamStep: TrialStep = kind === 'emptied-host'
    ? 'empty-host'
    : kind === 'emptied-bg'
      ? 'empty-frame'
      : kind === 'cut-frame'
        ? 'find-cut'
        : 'find-cut';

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

/** Zeroes RGB channels where alpha === 0 so downstream steps cannot read hidden concept pixels. */
async function zeroTransparentRgb(png: Buffer): Promise<Buffer> {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const out = Buffer.from(data);
  for (let i = 0; i < info.width * info.height; i++) {
    if (out[i * 4 + 3] === 0) {
      out[i * 4] = 0;
      out[i * 4 + 1] = 0;
      out[i * 4 + 2] = 0;
    }
  }
  return sharp(out, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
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
    try {
      const parsed = TryRecordSchema.safeParse(JSON.parse(await readFile(recordPath, 'utf8')));
      if (parsed.success) {
        const pngsPresent = Array.from({ length: parsed.data.pictures }, (_, i) => existsSync(join(tryDir, `${seed}-${i}.png`))).every(Boolean);
        if (pngsPresent) return parsed.data;
      }
    } catch {
      // Truncated/corrupt record: re-run this try cleanly
    }
  }

  let rawInput: Buffer | undefined;
  try {
    rawInput = await resolveStepInputBuffer(outDir, part, modelSet, spec, step, seed, conceptUploads);
  } catch (err) {
    if (err instanceof MissingStepInputError && stepInputKind(step) !== 'concept') {
      const failedRec: TryRecord = {
        part, modelSet, caseId: spec.id, step, seed, status: 'failed', oom: false, seconds: null, sampledPeakMemoryMb: null, pictures: 0, metrics: null, error: err.message,
      };
      await mkdir(tryDir, { recursive: true });
      await writeFileAtomic(recordPath, JSON.stringify(failedRec, null, 2));
      return failedRec;
    }
    throw err;
  }

  const inputMeta = rawInput ? await sharp(rawInput).metadata() : undefined;
  const inputDim: Dimensions = {
    width: inputMeta?.width ?? defaultDimensions.width,
    height: inputMeta?.height ?? defaultDimensions.height,
  };
  const targetDim = expectedOutputSize(step, inputDim);

  let uploadBuf = rawInput;
  let keyColorName = 'bright green';
  if (step === 'reel-area' && rawInput) {
    const rawRgba = new Uint8Array(await sharp(rawInput).ensureAlpha().raw().toBuffer());
    keyColorName = chooseKeyColor(rawRgba).name;
  } else if (step === 'layer-fill' && rawInput) {
    uploadBuf = await applyCenterMaskAlpha(rawInput, inputDim.width, inputDim.height);
  } else if ((step === 'margin' || step === 'upright-background') && rawInput) {
    uploadBuf = await padToCanvas(rawInput, targetDim);
  } else if (step === 'concept-guide' && modelSet === 'set1') {
    const guide = guideRectangles(targetDim, spec.grid, 'compact');
    uploadBuf = await renderGuidePng(targetDim, guide);
  }

  await mkdir(tryDir, { recursive: true });
  const prefix = `wg_${part}_${modelSet}_${spec.id}_${step}_${seed}`;
  const job = buildStepGraph(spec, step, modelSet, seed, prefix, targetDim, inputs, keyColorName);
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
    const processedPngs = step === 'find-cut'
      ? await Promise.all(res.pngs.map(zeroTransparentRgb))
      : res.pngs;
    for (let i = 0; i < processedPngs.length; i++) {
      await writeFileAtomic(join(tryDir, `${seed}-${i}.png`), processedPngs[i]!);
    }
    const firstPng = processedPngs[0];
    if (!firstPng) throw new Error(`Missing output PNG for ${prefix}`);
    const first = await sharp(firstPng).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const outRgba = new Uint8Array(first.data);
    const outDim = { width: first.info.width, height: first.info.height };
    const blank = isBlankOrUniform(outRgba);

    let changedFromInputMean: number | null = null;
    let outsideMaskMeanDiff: number | null = null;
    const reassemblyDiff: number | null = null;
    let reelAreaAccepted: boolean | null = null;
    let reelEdgeBounded: boolean | null = null;
    let guideUsable: boolean | null = null;
    let guideMaxEdgeErrorPx: number | null = null;

    if (rawInput && outDim.width === inputDim.width && outDim.height === inputDim.height) {
      const inRaw = new Uint8Array(await sharp(rawInput).ensureAlpha().raw().toBuffer());
      changedFromInputMean = meanRgbDiff(inRaw, outRgba);
      const centerMask = new Uint8Array(outDim.width * outDim.height);
      for (let y = Math.floor(outDim.height * 0.2); y < Math.ceil(outDim.height * 0.8); y++) {
        for (let x = Math.floor(outDim.width * 0.2); x < Math.ceil(outDim.width * 0.8); x++) {
          centerMask[y * outDim.width + x] = 255;
        }
      }
      outsideMaskMeanDiff = measureOutsideMask(inRaw, outRgba, centerMask, outDim).meanAbsDiff;
      if (step === 'reel-area') {
        const key = chooseKeyColor(inRaw);
        const found = findReelArea(inRaw, outRgba, outDim, key);
        reelAreaAccepted = !found.refusal;
      }
    }

    if (step === 'concept-guide') {
      const guide = guideRectangles(outDim, spec.grid, 'compact');
      reelEdgeBounded = classifyGuideReelEdge(outRgba, outDim, guide.opening).bounded;
      const guideRes = measureGuideAndReels(guide, guide.windows, guide.opening, outDim);
      guideUsable = guideRes.usable;
      guideMaxEdgeErrorPx = guideRes.maxEdgeErrorPx;
    }

    const sizeMatches = step === 'enlarge'
      ? outDim.width > inputDim.width && outDim.height > inputDim.height
      : outDim.width === targetDim.width && outDim.height === targetDim.height;

    const changedOk = rawInput === undefined
      || step === 'enlarge'
      || step === 'margin'
      || step === 'upright-background'
      || step === 'find-cut'
      || (changedFromInputMean !== null && changedFromInputMean > 0.5);

    const reelOk = step !== 'reel-area' || reelAreaAccepted === true;
    const guideOk = step !== 'concept-guide' || (guideUsable === true && reelEdgeBounded === true);

    const usable = !blank && !res.oom && sizeMatches && changedOk && reelOk && guideOk;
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
      pictures: processedPngs.length,
      metrics: {
        width: outDim.width,
        height: outDim.height,
        blankOrUniform: blank,
        changedFromInputMean,
        outsideMaskMeanDiff,
        reassemblyDiff,
        reelAreaAccepted,
        reelEdgeBounded,
        guideUsable,
        guideMaxEdgeErrorPx,
        usable,
      },
    };
  }
  await writeFileAtomic(recordPath, JSON.stringify(record, null, 2));
  return record;
}

async function ensureFrozenConcepts(origin: string, outDir: string, inputs: TrialInputs): Promise<void> {
  for (const spec of inputs.cases) {
    if (spec.conceptPicturePath) continue;
    for (const seed of inputs.seeds) {
      const target = join(outDir, 'frozen-concepts', spec.id, `${seed}.png`);
      if (existsSync(target)) continue;
      await mkdir(dirname(target), { recursive: true });
      const prefix = `wg_freeze_${spec.id}_${seed}`;
      const job = buildStepGraph(spec, 'concept-guide', 'baseline', seed, prefix, defaultDimensions, inputs);
      const reqs = requirementsForGraph(job.graph);
      await checkComfyRequirements(origin, reqs.models, reqs.nodes);
      const res = await executeComfyJob(origin, job, prefix, join(dirname(target), `${seed}.pending.json`));
      if (!res.pngs[0]) throw new Error(`Failed to freeze concept for ${spec.id} seed ${seed}`);
      await writeFileAtomic(target, res.pngs[0]);
    }
  }
}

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
        const job = buildStepGraph(spec, s, modelSet, inputs.seeds[0] ?? 0, 'preflight', defaultDimensions, inputs);
        const derived = requirementsForGraph(job.graph);
        reqModels.push(...derived.models);
        reqNodes.push(...derived.nodes);
        const custom = inputs.workflowTemplates?.[`${modelSet}:${s}`] ?? inputs.workflowTemplates?.[s];
        if (custom) reqModels.push(...custom.models);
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
  turnFolder?: string;
}): Promise<TrialReport> {
  const { comfyOrigin = '', outDir, inputs, part = 'all', criteria = defaultCriteria, judgments = [], turnFolder } = options;

  if (!inputs.allowTryOut) {
    if (inputs.seeds.length < 3 || new Set(inputs.seeds).size !== inputs.seeds.length) {
      throw new Error('Slice 3 requires at least 3 unique matched seeds unless allowTryOut is true.');
    }
    if (inputs.cases.length !== 4 || !inputs.cases.some(c => c.isPond)) {
      throw new Error('Slice 3 requires the 4-case matrix (3 new games + pond) unless allowTryOut is true.');
    }
    if ((inputs.part1Steps && inputs.part1Steps.length !== part1Steps.length) || (inputs.part2Steps && inputs.part2Steps.length !== part2Steps.length)) {
      throw new Error('Slice 3 requires all steps unless allowTryOut is true.');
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
  const turn = turnFolder ? cardTurn(turnFolder, 'trial-whole-game') : undefined;

  try {
    if (part !== 'page') {
      await turn?.hold();
      await ensureFrozenConcepts(comfyOrigin, outDir, inputs);
    }

    if (part === 'part1' || part === 'all') {
      part1 = await runPartSets(comfyOrigin, outDir, 'part1', ['baseline', 'set1'], inputs, criteria, judgments, conceptUploads);
    }
    if (part === 'part2' || part === 'all') {
      part2 = await runPartSets(comfyOrigin, outDir, 'part2', ['baseline', 'set1'], inputs, criteria, judgments, conceptUploads);
    }
    if (part === 'set2') {
      // Recompute gates with current judgments before deciding which steps failed!
      if (part1.status !== 'not_run') {
        const re1 = evaluateStepGates('part1', part1.results, inputs, criteria, judgments);
        part1 = { part: 'part1', ...re1, results: part1.results };
      }
      if (part2.status !== 'not_run') {
        const re2 = evaluateStepGates('part2', part2.results, inputs, criteria, judgments);
        part2 = { part: 'part2', ...re2, results: part2.results };
      }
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
    if (part === 'page') {
      if (part1.status !== 'not_run') {
        const re1 = evaluateStepGates('part1', part1.results, inputs, criteria, judgments);
        part1 = { part: 'part1', ...re1, results: part1.results };
      }
      if (part2.status !== 'not_run') {
        const re2 = evaluateStepGates('part2', part2.results, inputs, criteria, judgments);
        part2 = { part: 'part2', ...re2, results: part2.results };
      }
    }
  } finally {
    await turn?.release();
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

async function embedThumb(outDir: string, rec?: TryRecord): Promise<string> {
  if (!rec || rec.pictures < 1) return '<em>-</em>';
  const imgPath = join(outDir, 'tries', rec.part, rec.modelSet, rec.caseId, rec.step, `${rec.seed}-0.png`);
  if (!existsSync(imgPath)) return '<em>missing</em>';
  const thumb = await sharp(imgPath).resize({ width: 200, height: 120, fit: 'inside' }).jpeg({ quality: 75 }).toBuffer();
  return `<img src="data:image/jpeg;base64,${thumb.toString('base64')}" alt="${escapeHtml(`${rec.caseId} ${rec.step} ${rec.modelSet}`)}" />`;
}

/** Generates a single self-contained private HTML comparison page in `outDir` with small side-by-side thumbnails, metrics, and gates. */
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

    const groups = new Map<string, Partial<Record<ModelSet, TryRecord>>>();
    for (const r of gate.results) {
      const k = `${r.caseId}:${r.step}:${r.seed}`;
      const g = groups.get(k) ?? {};
      g[r.modelSet] = r;
      groups.set(k, g);
    }

    const sideBySideRows = (await Promise.all([...groups.entries()].map(async ([key, g]) => {
      const [caseId, step, seedStr] = key.split(':');
      const [tBase, t1, t2] = await Promise.all([embedThumb(outDir, g.baseline), embedThumb(outDir, g.set1), embedThumb(outDir, g.set2)]);
      const j = judgments.find(x => x.caseId === caseId && x.step === step && String(x.seed) === seedStr);
      const m = g.set1?.metrics;
      const metricsStr = m
        ? `usable=${String(m.usable)}, reelEdge=${String(m.reelEdgeBounded)}, guideErr=${m.guideMaxEdgeErrorPx ?? '-'}px, mem=${g.set1?.sampledPeakMemoryMb ?? '-'}MB`
        : '-';
      return `<tr>
        <td>${escapeHtml(caseTitles.get(caseId ?? '') ?? caseId ?? '')}</td>
        <td>${escapeHtml(step ?? '')}</td>
        <td>${escapeHtml(seedStr ?? '')}</td>
        <td>${tBase}</td>
        <td>${t1}</td>
        <td>${t2}</td>
        <td>${escapeHtml(metricsStr)}</td>
        <td>${escapeHtml(j ? `usable=${String(j.overallUsable)}, edge=${String(j.humanReelEdgeBounded ?? '-')}, sidePieces=${String(j.bothSidePiecesWholeAndClear ?? '-')}` : 'pending')}</td>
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
        <thead><tr><th>Case</th><th>Step</th><th>Seed</th><th>Baseline</th><th>Set 1</th><th>Set 2</th><th>Measures</th><th>Human Verdict</th></tr></thead>
        <tbody>${sideBySideRows}</tbody>
      </table>
    </section>`;
  };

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
      turn: { type: 'string' },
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
          const job = buildStepGraph(spec, s, set, inputs.seeds[0] ?? 0, 'preflight', defaultDimensions, inputs);
          const derived = requirementsForGraph(job.graph);
          models.push(...derived.models);
          nodes.push(...derived.nodes);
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
  const report = await runTrialWholeGame({
    ...(values.comfy && { comfyOrigin: values.comfy }),
    outDir: values.out,
    inputs,
    part,
    judgments,
    ...(values.turn && { turnFolder: values.turn }),
  });
  const htmlPath = await generateComparisonHtml(values.out, report, judgments);
  console.log(`Report written to ${join(values.out, 'report.json')} and ${htmlPath}`);
}

if (import.meta.main) await main();
