// Test whether license-compatible models can build a whole game from one concept. Trial code: the app never imports it.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import sharp, { type OverlayOptions } from 'sharp';
import { z } from 'zod';
import { readDirection, sceneryDirection } from '../worker/directions.ts';
import { removalWords } from '../../../libs/scenaria/concept-layers/assembly.ts';
import type { Dimensions, Region } from '../../../libs/scenaria/contracts/index.ts';
import { chooseKeyColor, findReelArea } from '../../../libs/scenaria/provider/reel-area.ts';
import {
  fillWords,
  lookupConceptLayerStage,
  lookupLayer,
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
  'concept-guide-compact',
  'concept-guide-wide',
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
export type StepInputKind =
  | 'guide-compact'
  | 'guide-wide'
  | 'concept'
  | 'emptied-host'
  | 'emptied-bg'
  | 'cut-frame'
  | 'cut-symbols'
  | 'cut-piece'
  | 'top-closeup'
  | 'enlarge-pair';

export const RegionSchema = z.strictObject({
  x: z.int().nonnegative(),
  y: z.int().nonnegative(),
  width: z.int().positive(),
  height: z.int().positive(),
});

export const CaseRegionsSchema = z.strictObject({
  frame: RegionSchema.optional(),
  opening: RegionSchema.optional(),
  left: RegionSchema.optional(),
  right: RegionSchema.optional(),
  fill: RegionSchema.optional(),
  hiddenPart: RegionSchema.optional(),
  logo: RegionSchema.optional(),
});
export type CaseRegions = z.infer<typeof CaseRegionsSchema>;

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
  regions: CaseRegionsSchema.optional(),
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
  requiresHumanReelEdgeUntil2b: z.boolean().optional(),
  requiresReassemblyCheck: z.boolean().optional(),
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
  const stepDescriptions: Record<TrialStep, z.infer<typeof StepUsabilityRule>> = {
    'reel-area': {
      requiresHumanJudgment: false,
      description: 'Key-color edit inside opening accepted by findReelArea with real target change and no OOM.',
    },
    'remove-foreground': {
      requiresHumanJudgment: true,
      requiresReassemblyCheck: true,
      description: 'Both side pieces removed with real target change, composited reassembly <= 3.1/255, no OOM, and human emptied-background verdict.',
    },
    'remove-frame': {
      requiresHumanJudgment: true,
      requiresReassemblyCheck: true,
      description: 'Frame removed with real target change, composited reassembly <= 3.1/255, no OOM, and human emptied-background verdict.',
    },
    'layer-fill': {
      requiresHumanJudgment: true,
      description: 'Masked inpaint inside real hidden-area mask with >=5% target change, no OOM, and human verdict.',
    },
    'concept-guide-compact': {
      requiresHumanJudgment: true,
      requiresHumanReelEdgeUntil2b: true,
      description: 'Starting opening (46%x49% / 9.2% per col): detected window edges <=8px, >=80%x75% open, 4-sided reel edge human-judged until 2b, side pieces counted separately.',
    },
    'concept-guide-wide': {
      requiresHumanJudgment: true,
      requiresHumanReelEdgeUntil2b: true,
      description: 'Larger opening (55%x58%): detected window edges <=8px, >=80%x75% open, 4-sided reel edge human-judged until 2b, side pieces counted separately.',
    },
    'find-cut': {
      requiresHumanJudgment: true,
      description: 'SAM 3.1 finds each piece by words and BiRefNet cuts clean non-empty silhouettes with zeroed transparent RGB, no OOM, and human verdict.',
    },
    'thin-frame': {
      requiresHumanJudgment: true,
      description: 'Thinner frame rails on frozen cut frame with real target change, no OOM, and human verdict.',
    },
    'empty-host': {
      requiresHumanJudgment: true,
      requiresReassemblyCheck: true,
      description: 'Empties behind host and side piece with real target change, composited reassembly <= 3.1/255, no OOM, and human emptied-background verdict.',
    },
    'empty-frame': {
      requiresHumanJudgment: true,
      requiresReassemblyCheck: true,
      description: 'Empties behind frame on frozen emptied-host with real target change, full multi-piece reassembly <= 3.1/255, no OOM, and human emptied-background verdict.',
    },
    'symbols-from-frame': {
      requiresHumanJudgment: true,
      description: 'Removes symbols from frozen cut frame opening with real target change inside opening, no OOM, and human verdict.',
    },
    'hidden-part': {
      requiresHumanJudgment: true,
      description: 'Masked inpaint of hidden feet/edges inside real hidden-part mask with real target change, no OOM, and human verdict.',
    },
    margin: {
      requiresHumanJudgment: true,
      description: 'Masked 1536x864 outpaint around frozen emptied background with real outer-margin change, no OOM, and human seam verdict.',
    },
    'symbol-sheet': {
      requiresHumanJudgment: true,
      description: '1152x768 6-symbol sheet edited from frozen cut symbols with real target change, no OOM, and human verdict.',
    },
    logo: {
      requiresHumanJudgment: true,
      description: 'Logo painted into top close-up with real target change, no OOM, and human verdict (spelling reported, not a pass mark).',
    },
    'bonus-piece': {
      requiresHumanJudgment: true,
      description: 'Bonus relighting of frozen cut piece with real target change inside piece mask, no OOM, and human verdict.',
    },
    'bonus-background': {
      requiresHumanJudgment: true,
      description: 'Bonus mood edit on frozen emptied background with real change, no OOM, and human verdict.',
    },
    'upright-background': {
      requiresHumanJudgment: true,
      description: '896x1536 portrait extension of frozen emptied background with real top/bottom extension change, no OOM, and human verdict.',
    },
    enlarge: {
      requiresHumanJudgment: true,
      description: '4x enlargement of BOTH frozen emptied background and assembled pieces, exact 4x size, no OOM, and human face/detail verdict.',
    },
  };
  const rules: Record<string, z.infer<typeof StepUsabilityRule>> = {};
  for (const step of allStepsList) {
    rules[step] = stepDescriptions[step];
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

export class ComfyQueueBusyError extends Error {
  constructor(running: number, pending: number) {
    super(`ComfyUI queue is busy (${running} running, ${pending} pending). Resume after the queue is empty.`);
    this.name = 'ComfyQueueBusyError';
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
    case 'concept-guide-compact':
      return 'guide-compact';
    case 'concept-guide-wide':
      return 'guide-wide';
    case 'empty-frame':
      return 'emptied-host';
    case 'margin':
    case 'bonus-background':
    case 'upright-background':
      return 'emptied-bg';
    case 'enlarge':
      return 'enlarge-pair';
    case 'thin-frame':
    case 'symbols-from-frame':
    case 'hidden-part':
      return 'cut-frame';
    case 'symbol-sheet':
      return 'cut-symbols';
    case 'bonus-piece':
      return 'cut-piece';
    case 'logo':
      return 'top-closeup';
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

function clampRegion(r: Region, dim: Dimensions): Region {
  const x = Math.max(0, Math.min(dim.width - 1, Math.round(r.x)));
  const y = Math.max(0, Math.min(dim.height - 1, Math.round(r.y)));
  const width = Math.max(1, Math.min(dim.width - x, Math.round(r.width)));
  const height = Math.max(1, Math.min(dim.height - y, Math.round(r.height)));
  return { x, y, width, height };
}

function resolvedRegions(spec: CaseSpec, dim: Dimensions): {
  opening: Region;
  frame: Region;
  left: Region;
  right: Region;
  fill: Region;
  hiddenPart: Region;
  logo: Region;
} {
  const guide = guideRectangles(dim, spec.grid, 'compact');
  const opening = clampRegion(spec.regions?.opening ?? guide.opening, dim);
  const padX = Math.max(8, Math.round(dim.width * 0.025));
  const padY = Math.max(8, Math.round(dim.height * 0.04));
  const defaultFrame: Region = {
    x: Math.max(0, opening.x - padX),
    y: Math.max(0, opening.y - padY),
    width: Math.min(dim.width, opening.x + opening.width + padX) - Math.max(0, opening.x - padX),
    height: Math.min(dim.height, opening.y + opening.height + padY) - Math.max(0, opening.y - padY),
  };
  const frame = clampRegion(spec.regions?.frame ?? defaultFrame, dim);
  const left = clampRegion(spec.regions?.left ?? {
    x: Math.floor(dim.width * 0.03),
    y: Math.floor(dim.height * 0.38),
    width: Math.max(8, Math.floor(dim.width * 0.18)),
    height: Math.max(8, Math.floor(dim.height * 0.56)),
  }, dim);
  const right = clampRegion(spec.regions?.right ?? {
    x: Math.floor(dim.width * 0.79),
    y: Math.floor(dim.height * 0.38),
    width: Math.max(8, Math.floor(dim.width * 0.18)),
    height: Math.max(8, Math.floor(dim.height * 0.56)),
  }, dim);
  const fill = clampRegion(spec.regions?.fill ?? left, dim);
  const hiddenH = Math.max(8, Math.round(frame.height * 0.22));
  const hiddenPart = clampRegion(spec.regions?.hiddenPart ?? {
    x: frame.x,
    y: Math.max(0, frame.y + frame.height - hiddenH),
    width: frame.width,
    height: hiddenH,
  }, dim);
  const logo = clampRegion(spec.regions?.logo ?? {
    x: Math.floor(dim.width * 0.2),
    y: Math.floor(dim.height * 0.03),
    width: Math.max(8, Math.floor(dim.width * 0.6)),
    height: Math.max(8, Math.max(Math.floor(dim.height * 0.16), opening.y - Math.floor(dim.height * 0.05))),
  }, dim);
  return { opening, frame, left, right, fill, hiddenPart, logo };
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

/** Renders the flat-gray grid guide matching Slice 2a and the trial scripts (`#444` ground, `#aaa` frame, `#222` opening, `#707070` cells). */
async function renderGuidePng(imageSize: Dimensions, guide: GuideSpec): Promise<Buffer> {
  const { width, height } = imageSize;
  const framePad = Math.max(8, Math.round(Math.min(width, height) * 0.024));
  const frame: Region = clampRegion({
    x: guide.opening.x - framePad,
    y: guide.opening.y - framePad,
    width: guide.opening.width + framePad * 2,
    height: guide.opening.height + framePad * 2,
  }, imageSize);
  const rectSvg = (r: Region, fillColor: string) =>
    `<rect x="${r.x}" y="${r.y}" width="${r.width}" height="${r.height}" fill="${fillColor}"/>`;
  const cellW = guide.opening.width / guide.columns;
  const cellH = guide.opening.height / guide.rows;
  const cells: string[] = [];
  for (let r = 0; r < guide.rows; r++) {
    for (let c = 0; c < guide.columns; c++) {
      const cx = Math.round(guide.opening.x + c * cellW) + 1;
      const cy = Math.round(guide.opening.y + r * cellH) + 1;
      const cw = Math.max(1, Math.round(cellW) - 2);
      const ch = Math.max(1, Math.round(cellH) - 2);
      cells.push(rectSvg({ x: cx, y: cy, width: cw, height: ch }, '#707070'));
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">`
    + rectSvg({ x: 0, y: 0, width, height }, '#444444')
    + rectSvg(frame, '#aaaaaa')
    + rectSvg(guide.opening, '#222222')
    + cells.join('')
    + '</svg>';
  return sharp(Buffer.from(svg)).png().toBuffer();
}

function buildRegionMask(dim: Dimensions, rects: readonly Region[]): Uint8Array {
  const mask = new Uint8Array(dim.width * dim.height);
  for (const r of rects) {
    const cr = clampRegion(r, dim);
    for (let y = cr.y; y < cr.y + cr.height; y++) {
      const row = y * dim.width;
      for (let x = cr.x; x < cr.x + cr.width; x++) {
        mask[row + x] = 255;
      }
    }
  }
  return mask;
}

function invertBinaryMask(mask: Uint8Array): Uint8Array {
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) out[i] = mask[i]! > 0 ? 0 : 255;
  return out;
}

/** Encodes a binary inpaint mask (255 = area to paint, 0 = keep) into PNG alpha (`0 = paint`, `255 = keep`) for ComfyUI `LoadImage`. */
async function encodeInpaintAlpha(png: Buffer, mask: Uint8Array, dim: Dimensions): Promise<Buffer> {
  const raw = await sharp(png).resize(dim.width, dim.height, { fit: 'fill' }).ensureAlpha().raw().toBuffer();
  const out = Buffer.from(raw);
  for (let i = 0; i < dim.width * dim.height; i++) {
    out[i * 4 + 3] = (mask[i] ?? 0) > 0 ? 0 : 255;
  }
  return sharp(out, { raw: { width: dim.width, height: dim.height, channels: 4 } }).png().toBuffer();
}

/** Computes placement rect of `source` fitted inside `target` (never upscaling past `maxScale`). */
function fittedRect(source: Dimensions, target: Dimensions, allowUpscale = false): Region {
  const scale = allowUpscale
    ? Math.min(target.width / source.width, target.height / source.height)
    : Math.min(target.width / source.width, target.height / source.height, 1);
  const width = Math.max(1, Math.round(source.width * scale));
  const height = Math.max(1, Math.round(source.height * scale));
  return {
    x: Math.floor((target.width - width) / 2),
    y: Math.floor((target.height - height) / 2),
    width,
    height,
  };
}

/** Pads an image onto `target` canvas; when `transparentBorder` is true, outer border has alpha=0 for masked inpaint. */
async function padToCanvas(
  png: Buffer,
  target: Dimensions,
  options: { transparentBorder: boolean; allowUpscale?: boolean },
): Promise<{ png: Buffer; inner: Region; mask: Uint8Array }> {
  const meta = await sharp(png).metadata();
  const source: Dimensions = { width: meta.width ?? target.width, height: meta.height ?? target.height };
  const inner = fittedRect(source, target, options.allowUpscale ?? false);
  const resized = await sharp(png).ensureAlpha().resize(inner.width, inner.height, { fit: 'fill' }).png().toBuffer();
  const background = options.transparentBorder
    ? { r: 128, g: 128, b: 128, alpha: 0 }
    : { r: 207, g: 207, b: 207, alpha: 255 };
  const composed = await sharp({
    create: { width: target.width, height: target.height, channels: 4, background },
  })
    .composite([{ input: resized, left: inner.x, top: inner.y }])
    .png()
    .toBuffer();
  const innerMask = buildRegionMask(target, [inner]);
  return { png: composed, inner, mask: invertBinaryMask(innerMask) };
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

/** Applies a grayscale mask PNG onto a cropped image, zeroes transparent RGB, and returns the cutout + alpha bytes. */
async function applyMaskToCrop(cropPng: Buffer, maskPng: Buffer, size: Dimensions): Promise<{ cutoutPng: Buffer; alpha: Uint8Array }> {
  const cropRaw = await sharp(cropPng).resize(size.width, size.height, { fit: 'fill' }).ensureAlpha().raw().toBuffer();
  const maskRaw = await sharp(maskPng).resize(size.width, size.height, { fit: 'fill' }).extractChannel(0).raw().toBuffer();
  const out = Buffer.from(cropRaw);
  const alpha = new Uint8Array(size.width * size.height);
  for (let i = 0; i < alpha.length; i++) {
    const a = maskRaw[i] ?? 0;
    alpha[i] = a;
    out[i * 4 + 3] = a;
    if (a === 0) {
      out[i * 4] = 0;
      out[i * 4 + 1] = 0;
      out[i * 4 + 2] = 0;
    }
  }
  const cutoutPng = await sharp(out, { raw: { width: size.width, height: size.height, channels: 4 } }).png().toBuffer();
  return { cutoutPng, alpha };
}

function maskBoundingBox(mask: Uint8Array, dim: Dimensions, threshold = 64): Region | null {
  let minX = dim.width;
  let minY = dim.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < dim.height; y++) {
    const row = y * dim.width;
    for (let x = 0; x < dim.width; x++) {
      if ((mask[row + x] ?? 0) >= threshold) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return null;
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/** Builds a widened, feathered hole mask (matching `r49-assemble.mjs`) and composites a reassembled image to compute real reassembly diff. */
async function computeCompositedReassemblyDiff(
  conceptRgba: Uint8Array,
  patches: ReadonlyArray<{ editedRgba: Uint8Array; pieceMask: Uint8Array; growPx: number; pieceRgba?: Uint8Array }>,
  dim: Dimensions,
): Promise<number> {
  const total = dim.width * dim.height;
  const plate = new Uint8Array(conceptRgba);

  for (const patch of patches) {
    const widened = await sharp(Buffer.from(patch.pieceMask), { raw: { width: dim.width, height: dim.height, channels: 1 } })
      .toColourspace('b-w')
      .blur(Math.max(0.5, patch.growPx))
      .linear(6, 0)
      .blur(2)
      .extractChannel(0)
      .raw()
      .toBuffer();
    for (let i = 0; i < total; i++) {
      const w = (widened[i] ?? 0) / 255;
      if (w <= 0) continue;
      const idx = i * 4;
      plate[idx] = Math.round(plate[idx]! * (1 - w) + patch.editedRgba[idx]! * w);
      plate[idx + 1] = Math.round(plate[idx + 1]! * (1 - w) + patch.editedRgba[idx + 1]! * w);
      plate[idx + 2] = Math.round(plate[idx + 2]! * (1 - w) + patch.editedRgba[idx + 2]! * w);
      plate[idx + 3] = 255;
    }
  }

  const rebuilt = new Uint8Array(plate);
  for (const patch of patches) {
    const src = patch.pieceRgba ?? conceptRgba;
    for (let i = 0; i < total; i++) {
      const a = (patch.pieceMask[i] ?? 0) / 255;
      if (a <= 0) continue;
      const idx = i * 4;
      rebuilt[idx] = Math.round(rebuilt[idx]! * (1 - a) + src[idx]! * a);
      rebuilt[idx + 1] = Math.round(rebuilt[idx + 1]! * (1 - a) + src[idx + 1]! * a);
      rebuilt[idx + 2] = Math.round(rebuilt[idx + 2]! * (1 - a) + src[idx + 2]! * a);
      rebuilt[idx + 3] = 255;
    }
  }

  return measureReassemblyDiff(conceptRgba, rebuilt, dim);
}

// ---------------------------------------------------------------- graph builders & requirements derivation

type PreparedJob = {
  graph: Graph;
  outputNode: string;
  upload?: { filename: string; bytes: Buffer } | undefined;
};

/** FLUX.2 klein 4B distilled edit graph matching ComfyUI template `image_flux2_klein_image_edit_4b_distilled.json`. */
function buildKleinEditGraph(prompt: string, seed: number, prefix: string, dimensions: Dimensions): PreparedJob {
  return {
    outputNode: '8',
    graph: {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: 'flux-2-klein-4b.safetensors', weight_dtype: 'default' } },
      '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_3_4b_fp4_flux2.safetensors', type: 'flux2', device: 'default' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: 'flux2-vae.safetensors' } },
      '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: prompt } },
      '5': { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['4', 0] } },
      '9': { class_type: 'LoadImage', inputs: { image: `${prefix}.png` } },
      '10': { class_type: 'VAEEncode', inputs: { pixels: ['9', 0], vae: ['3', 0] } },
      '11': { class_type: 'ReferenceLatent', inputs: { conditioning: ['4', 0], latent: ['10', 0] } },
      '17': { class_type: 'ReferenceLatent', inputs: { conditioning: ['5', 0], latent: ['10', 0] } },
      '12': { class_type: 'EmptyFlux2LatentImage', inputs: { width: dimensions.width, height: dimensions.height, batch_size: 1 } },
      '13': { class_type: 'Flux2Scheduler', inputs: { steps: 4, width: dimensions.width, height: dimensions.height } },
      '14': { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
      '15': { class_type: 'RandomNoise', inputs: { noise_seed: seed } },
      '16': { class_type: 'CFGGuider', inputs: { model: ['1', 0], positive: ['11', 0], negative: ['17', 0], cfg: 1 } },
      '6': {
        class_type: 'SamplerCustomAdvanced',
        inputs: { noise: ['15', 0], guider: ['16', 0], sampler: ['14', 0], sigmas: ['13', 0], latent_image: ['12', 0] },
      },
      '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['3', 0] } },
      '8': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: prefix } },
    },
  };
}

/** Z-Image-Turbo Fun ControlNet guide graph matching ComfyUI template `image_z_image_turbo_fun_union_controlnet.json`. */
function buildZImageGuideGraph(prompt: string, seed: number, prefix: string, dimensions: Dimensions): PreparedJob {
  return {
    outputNode: '8',
    graph: {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: 'z_image_turbo_int8_convrot.safetensors', weight_dtype: 'default' } },
      '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_3_4b_fp4_mixed.safetensors', type: 'lumina2', device: 'default' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: 'ae.safetensors' } },
      '9': { class_type: 'ModelPatchLoader', inputs: { name: 'Z-Image-Turbo-Fun-Controlnet-Union-2.1-2602-8steps.safetensors' } },
      '10': { class_type: 'LoadImage', inputs: { image: `${prefix}.png` } },
      '14': { class_type: 'Canny', inputs: { image: ['10', 0], low_threshold: 0.1, high_threshold: 0.32 } },
      '11': { class_type: 'QwenImageDiffsynthControlnet', inputs: { model: ['1', 0], model_patch: ['9', 0], vae: ['3', 0], image: ['14', 0], strength: 0.65 } },
      '12': { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['11', 0], shift: 3 } },
      '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: prompt } },
      '5': { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['4', 0] } },
      '13': { class_type: 'EmptySD3LatentImage', inputs: { ...dimensions, batch_size: 1 } },
      '6': { class_type: 'KSampler', inputs: { model: ['12', 0], positive: ['4', 0], negative: ['5', 0], latent_image: ['13', 0], seed, steps: 8, cfg: 1, sampler_name: 'res_multistep', scheduler: 'simple', denoise: 1 } },
      '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['3', 0] } },
      '8': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: prefix } },
    },
  };
}

/**
 * Z-Image-Turbo masked inpaint graph using ComfyUI 0.25.0 `ZImageFunControlnet` (`inpaint_image` + `mask`)
 * plus `VAEEncode` + `SetLatentNoiseMask` so pixels outside the mask stay intact.
 */
function buildZImageInpaintGraph(prompt: string, seed: number, prefix: string): PreparedJob {
  return {
    outputNode: '8',
    graph: {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: 'z_image_turbo_int8_convrot.safetensors', weight_dtype: 'default' } },
      '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_3_4b_fp4_mixed.safetensors', type: 'lumina2', device: 'default' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: 'ae.safetensors' } },
      '9': { class_type: 'ModelPatchLoader', inputs: { name: 'Z-Image-Turbo-Fun-Controlnet-Union-2.1-2602-8steps.safetensors' } },
      '10': { class_type: 'LoadImage', inputs: { image: `${prefix}.png` } },
      '11': { class_type: 'ZImageFunControlnet', inputs: { model: ['1', 0], model_patch: ['9', 0], vae: ['3', 0], inpaint_image: ['10', 0], mask: ['10', 1], strength: 0.85 } },
      '12': { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['11', 0], shift: 3 } },
      '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: prompt } },
      '5': { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['4', 0] } },
      '13': { class_type: 'VAEEncode', inputs: { pixels: ['10', 0], vae: ['3', 0] } },
      '14': { class_type: 'SetLatentNoiseMask', inputs: { samples: ['13', 0], mask: ['10', 1] } },
      '6': { class_type: 'KSampler', inputs: { model: ['12', 0], positive: ['4', 0], negative: ['5', 0], latent_image: ['14', 0], seed, steps: 8, cfg: 1, sampler_name: 'res_multistep', scheduler: 'simple', denoise: 1 } },
      '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['3', 0] } },
      '8': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: prefix } },
    },
  };
}

/** Baseline guided concept graph matching `r2-step0-concepts.ts` and Slice 2a (`flux-control/v1` without cutout). */
function buildBaselineConceptGuideGraph(prompt: string, seed: number, prefix: string, dimensions: Dimensions): PreparedJob {
  const entry = lookupLayer({ id: 'flux-control', version: 'v1' })!;
  const graph = structuredClone(entry.graph({ prompt, seed, dimensions, model: entry.model, settings: entry.settings }, prefix));
  graph['8']!.inputs.images = ['7', 0];
  graph['15']!.inputs.strength = 0.45;
  graph['15']!.inputs.end_percent = 0.5;
  delete graph['10'];
  delete graph['11'];
  delete graph['12'];
  return { graph, outputNode: '8' };
}

/** SAM 3.1 open-vocabulary detection graph verified against installed ComfyUI 0.25.0 `nodes_sam3.py`. */
function buildSam3DetectGraph(prompt: string, prefix: string): PreparedJob {
  return {
    outputNode: '8',
    graph: {
      '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'sam3.1_multiplex_fp16.safetensors' } },
      '2': { class_type: 'LoadImage', inputs: { image: `${prefix}.png` } },
      '3': { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: prompt } },
      '4': { class_type: 'SAM3_Detect', inputs: { model: ['1', 0], image: ['2', 0], conditioning: ['3', 0], threshold: 0.5, refine_iterations: 2, individual_masks: false } },
      '5': { class_type: 'MaskToImage', inputs: { mask: ['4', 0] } },
      '8': { class_type: 'SaveImage', inputs: { images: ['5', 0], filename_prefix: prefix } },
    },
  };
}

/** BiRefNet cutout mask graph matching `libs/scenaria/provider/workflows.ts` `biref-cut/v4`. */
function buildBiRefNetMaskGraph(prefix: string): PreparedJob {
  const entry = lookupLayer({ id: 'biref-cut', version: 'v4' })!;
  return {
    graph: entry.graph({ prompt: '', seed: 0, dimensions: defaultDimensions, model: entry.model, settings: entry.settings }, prefix),
    outputNode: '8',
  };
}

function foregroundRemovalPrompts(spec: CaseSpec): Array<{ suffix: string; prompt: string; sides: readonly ('left' | 'right')[] }> {
  const custom = spec.stepPrompts?.['remove-foreground'];
  if (custom) return [{ suffix: '', prompt: custom, sides: ['left', 'right'] }];
  const parsed = readDirection(spec.prompt);
  const left = spec.leftObject ?? parsed.left;
  const right = spec.rightObject ?? parsed.right;
  const words = removalWords({ left, right, finish: parsed.finish });
  if (words.named.length > 0) {
    return words.named.map(entry => ({ suffix: `_${entry.side}`, prompt: entry.prompt, sides: [entry.side] }));
  }
  return [{ suffix: '', prompt: words.objects[0] ?? 'Remove the foreground objects cleanly.', sides: ['left', 'right'] }];
}

function emptyHostPrompts(spec: CaseSpec): Array<{ suffix: string; prompt: string; sides: readonly ('left' | 'right')[] }> {
  const custom = spec.stepPrompts?.['empty-host'];
  if (custom) return [{ suffix: '', prompt: custom, sides: ['left', 'right'] }];
  const parsed = readDirection(spec.prompt);
  const left = spec.leftObject ?? parsed.left ?? 'the left foreground object';
  const right = spec.rightObject ?? parsed.right ?? 'the right foreground object';
  return [
    {
      suffix: '_left',
      sides: ['left'],
      prompt: `Remove ${left} on the left completely, together with its glow and shadow on the ground. Continue the scenery behind it cleanly, adding nothing new. Keep the frame, the right piece, and everything else exactly as they are.`,
    },
    {
      suffix: '_right',
      sides: ['right'],
      prompt: `Remove ${right} on the right completely, together with its glow and shadow on the ground. Continue the scenery behind it cleanly, adding nothing new. Keep the frame and everything else exactly as they are.`,
    },
  ];
}

function conceptGuidePrompt(spec: CaseSpec): string {
  const parsed = readDirection(spec.prompt);
  const left = spec.leftObject ?? parsed.left ?? 'one side piece';
  const right = spec.rightObject ?? parsed.right ?? 'a second side piece';
  const symbolsList = spec.symbols.join(', ');
  const winDesc = spec.windowKind === 'per-cell' ? 'one window for each cell' : 'a wide flat dark board';
  return `${spec.style}. Straight-on landscape slot game illustration. ${spec.prompt} `
    + `Keep all three pieces fully within the picture, each freestanding with a visible gap around it and completely separate. `
    + `Nothing overlaps them or obscures their feet or edges. Place ${left} on the left, the frame in the center, and ${right} on the right. `
    + `The center has ${winDesc} with exactly ${spec.grid.columns} columns and ${spec.grid.rows} rows of straight, evenly spaced cells. `
    + `One distinct centered symbol per cell, repeating ${symbolsList}. Leave clear open scenery above the reels. No logo, text, letters or numbers anywhere.`;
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
      return foregroundRemovalPrompts(spec)[0]!.prompt;
    case 'remove-frame':
      return words.frame;
    case 'layer-fill':
      return fillWords(sceneryDirection('Background', spec.prompt));
    case 'concept-guide-compact':
    case 'concept-guide-wide':
      return conceptGuidePrompt(spec);
    case 'empty-host':
      return emptyHostPrompts(spec)[0]!.prompt;
    case 'empty-frame':
      return words.frame;
    case 'thin-frame':
      return `Make the frame rails and bezels around the ${spec.grid.columns} by ${spec.grid.rows} grid much thinner so each window fills almost its whole cell. Keep the same frame material, style, outer size and position, and keep everything else exactly as it is. No text.`;
    case 'symbols-from-frame':
      return `Remove every symbol from the middle of every cell in the ${spec.grid.columns} by ${spec.grid.rows} grid, leaving each cell flat dark and empty. Keep every rail, bezel, color and light on the frame exactly as it is. Add nothing.`;
    case 'hidden-part':
      return `Complete the hidden feet and lower edges of the piece inside the masked area cleanly in the exact same material, color and lighting. Keep all visible parts unchanged. Add nothing new.`;
    case 'margin':
      return `Extend the emptied background scenery seamlessly into the outer margin border, matching the horizon, textures, colors and lighting. Keep the inner picture unchanged. Add no frames, props, symbols or text.`;
    case 'symbol-sheet':
      return `Replace the six symbols on the sheet, from left to right, top row then bottom row, with: ${symbolsList}. Paint each one large and centered in its place in the exact same ${spec.style}. Keep the plain flat background empty, with no shadows and no text.`;
    case 'logo':
      return `Add the game title reading exactly "${spec.title}" in the empty space above the frame, matching the ${spec.style} and lighting. Bold and centered, without touching the frame below. Keep everything else unchanged.`;
    case 'bonus-piece':
      return `Re-light ${left ?? 'the foreground piece'} for a dramatic bonus round with rich warm accent light and matching shadows, keeping its exact shape, outline, position and style. Add nothing and no text.`;
    case 'bonus-background':
      return `Change this emptied background to a dramatic bonus round mood with richer contrasting lighting and atmosphere. Keep the exact same place, camera, layout and ${spec.style}. Add no frames, props, people, creatures or text.`;
    case 'upright-background':
      return `Extend the scene upward and downward into a tall 896 by 1536 portrait background. Keep the wide strip through the center exactly as it is, and fill the plain gray bands above and below by continuing the sky upward and the ground downward in the same ${spec.style}, colors and lighting. Add no frames, props or text.`;
    case 'find-cut':
      return left ?? 'the foreground piece';
    case 'enlarge':
      return 'upscale';
  }
}

function applyTemplateParameters(
  graph: Graph,
  prompt: string,
  seed: number,
  prefix: string,
  dimensions: Dimensions,
): Graph {
  const out = structuredClone(graph);
  for (const node of Object.values(out)) {
    if (node.class_type === 'LoadImage' && 'image' in node.inputs) {
      node.inputs.image = `${prefix}.png`;
    }
    if (node.class_type === 'CLIPTextEncode' && 'text' in node.inputs && String(node.inputs.text).length > 0) {
      node.inputs.text = prompt;
    }
    if (node.class_type === 'TextEncodeQwenImageEditPlus' && 'prompt' in node.inputs && String(node.inputs.prompt).length > 0) {
      node.inputs.prompt = prompt;
    }
    if (node.class_type === 'KSampler' && 'seed' in node.inputs) {
      node.inputs.seed = seed;
    }
    if (node.class_type === 'RandomNoise' && 'noise_seed' in node.inputs) {
      node.inputs.noise_seed = seed;
    }
    if (node.class_type === 'SaveImage' && 'filename_prefix' in node.inputs) {
      node.inputs.filename_prefix = prefix;
    }
    if (
      (node.class_type === 'EmptySD3LatentImage' || node.class_type === 'EmptyFlux2LatentImage' || node.class_type === 'Flux2Scheduler')
      && typeof node.inputs.width === 'number'
      && typeof node.inputs.height === 'number'
    ) {
      node.inputs.width = dimensions.width;
      node.inputs.height = dimensions.height;
    }
  }
  return out;
}

/** Builds a real ComfyUI graph for `(step, modelSet)`. Fails closed for unconfigured Set 2 templates (no invented pins). */
export function buildStepGraph(
  spec: CaseSpec,
  step: TrialStep,
  modelSet: ModelSet,
  seed: number,
  prefix: string,
  dimensions: Dimensions,
  inputs: TrialInputs,
  keyColorName = 'bright green',
  promptOverride?: string,
): PreparedJob {
  const prompt = promptOverride ?? stepPromptFor(spec, step, keyColorName);
  const custom = inputs.workflowTemplates?.[`${modelSet}:${step}`] ?? inputs.workflowTemplates?.[step];
  if (custom) {
    return { graph: applyTemplateParameters(custom.graph, prompt, seed, prefix, dimensions), outputNode: custom.outputNode };
  }

  if (modelSet === 'set2') {
    throw new MissingModelsError([`Set 2 workflowTemplates/${step} must be explicitly configured (no invented Set 2 model filenames)`]);
  }

  if (step === 'find-cut') {
    // Primary find stage uses SAM 3.1; cutout stage runs BiRefNetRMBG (`buildBiRefNetMaskGraph`) on each detected crop.
    return buildSam3DetectGraph(prompt, prefix);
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

  if (step === 'concept-guide-compact' || step === 'concept-guide-wide') {
    return modelSet === 'baseline'
      ? buildBaselineConceptGuideGraph(prompt, seed, prefix, dimensions)
      : buildZImageGuideGraph(prompt, seed, prefix, dimensions);
  }

  if (step === 'layer-fill' || step === 'hidden-part' || step === 'margin') {
    if (modelSet === 'baseline') {
      const entry = lookupLayer({ id: 'flux-layer-fill', version: 'v1' })!;
      return { graph: entry.graph({ prompt, seed, dimensions, model: entry.model, settings: entry.settings }, prefix), outputNode: '8' };
    }
    return buildZImageInpaintGraph(prompt, seed, prefix);
  }

  // Instruction edits: Baseline = Kontext (`flux-reel-area`, `flux-remove-foreground`, `flux-remove-frame`), Set 1 = FLUX.2 klein 4B
  if (modelSet === 'baseline') {
    if (step === 'remove-foreground' || step === 'empty-host') {
      const stage = lookupConceptLayerStage({ id: 'flux-remove-foreground', version: 'v1' })!;
      return { graph: stage.graph({ prompt, seed, dimensions }, prefix), outputNode: '8' };
    }
    if (step === 'remove-frame' || step === 'empty-frame') {
      const stage = lookupConceptLayerStage({ id: 'flux-remove-frame', version: 'v1' })!;
      return { graph: stage.graph({ prompt, seed, dimensions }, prefix), outputNode: '8' };
    }
    const entry = lookupLayer({ id: 'flux-reel-area', version: 'v1' })!;
    return { graph: entry.graph({ prompt, seed, dimensions, model: entry.model, settings: entry.settings }, prefix), outputNode: '8' };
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

function requirementsForStep(
  spec: CaseSpec,
  step: TrialStep,
  modelSet: ModelSet,
  seed: number,
  inputs: TrialInputs,
): { models: ModelFileReq[]; nodes: string[] } {
  const job = buildStepGraph(spec, step, modelSet, seed, 'preflight', defaultDimensions, inputs);
  const derived = requirementsForGraph(job.graph);
  const models = [...derived.models];
  const nodes = new Set(derived.nodes);

  if (step === 'find-cut') {
    const cutReq = requirementsForGraph(buildBiRefNetMaskGraph('preflight').graph);
    models.push(...cutReq.models);
    for (const n of cutReq.nodes) nodes.add(n);
  }
  const custom = inputs.workflowTemplates?.[`${modelSet}:${step}`] ?? inputs.workflowTemplates?.[step];
  if (custom) {
    models.push(...custom.models);
    for (const n of custom.nodes ?? []) nodes.add(n);
  }
  return { models, nodes: [...nodes] };
}

/** Deterministic SHA-256 identity covering all inputs, criteria, concept file bytes, and all built graphs. */
export async function computeInputHash(inputs: TrialInputs, criteria: PassCriteria = defaultCriteria): Promise<string> {
  const fileHashes: Record<string, string> = {};
  const sampleGraphs: Record<string, Graph> = {};
  const firstSeed = inputs.seeds[0] ?? 0;

  for (const c of inputs.cases) {
    if (c.conceptPicturePath && existsSync(c.conceptPicturePath)) {
      const bytes = await readFile(c.conceptPicturePath);
      fileHashes[c.id] = createHash('sha256').update(bytes).digest('hex');
    }
    const allCaseSteps = [...new Set([...stepsForCase(c, 'part1', inputs), ...stepsForCase(c, 'part2', inputs)])];
    for (const step of allCaseSteps) {
      sampleGraphs[`${c.id}:baseline:${step}`] = buildStepGraph(c, step, 'baseline', firstSeed, 'hash', defaultDimensions, inputs).graph;
      sampleGraphs[`${c.id}:set1:${step}`] = buildStepGraph(c, step, 'set1', firstSeed, 'hash', defaultDimensions, inputs).graph;
      if (inputs.workflowTemplates?.[`set2:${step}`] ?? inputs.workflowTemplates?.[step]) {
        sampleGraphs[`${c.id}:set2:${step}`] = buildStepGraph(c, step, 'set2', firstSeed, 'hash', defaultDimensions, inputs).graph;
      }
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
  const tmp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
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
    sumDiff += (dr + dg + db) / 3;
    if (dr > tolerance || dg > tolerance || db > tolerance) changedPixels++;
  }
  return {
    outsidePixels,
    changedPixels,
    meanAbsDiff: outsidePixels > 0 ? sumDiff / outsidePixels : 0,
  };
}

/** Measures mean absolute RGB difference and changed pixel share INSIDE a binary target mask (`mask[i] !== 0`). */
export function measureInsideMask(
  before: Uint8Array,
  after: Uint8Array,
  mask: Uint8Array,
  dimensions: Dimensions,
  changeThreshold = 18,
): { insidePixels: number; changedPixels: number; changedShare: number; meanAbsDiff: number } {
  const total = dimensions.width * dimensions.height;
  let insidePixels = 0;
  let changedPixels = 0;
  let sumDiff = 0;
  for (let i = 0; i < total; i++) {
    if ((mask[i] ?? 0) === 0) continue;
    insidePixels++;
    const idx = i * 4;
    const delta = (
      Math.abs((before[idx] ?? 0) - (after[idx] ?? 0))
      + Math.abs((before[idx + 1] ?? 0) - (after[idx + 1] ?? 0))
      + Math.abs((before[idx + 2] ?? 0) - (after[idx + 2] ?? 0))
    ) / 3;
    sumDiff += delta;
    if (delta >= changeThreshold) changedPixels++;
  }
  return {
    insidePixels,
    changedPixels,
    changedShare: insidePixels > 0 ? changedPixels / insidePixels : 0,
    meanAbsDiff: insidePixels > 0 ? sumDiff / insidePixels : 0,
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

function lumaAt(rgba: Uint8Array, width: number, height: number, x: number, y: number): number {
  const cx = Math.max(0, Math.min(width - 1, Math.round(x)));
  const cy = Math.max(0, Math.min(height - 1, Math.round(y)));
  const idx = (cy * width + cx) * 4;
  return 0.299 * (rgba[idx] ?? 0) + 0.587 * (rgba[idx + 1] ?? 0) + 0.114 * (rgba[idx + 2] ?? 0);
}

/** Finds the strongest coherent signed luminance edge within `[-searchPx, +searchPx]` along a horizontal or vertical line. */
function findCoherentEdge(
  rgba: Uint8Array,
  dim: Dimensions,
  orientation: 'horizontal' | 'vertical',
  basePos: number,
  spanStart: number,
  spanEnd: number,
  inwardDir: -1 | 1,
  searchPx: number,
  minContrast: number,
): { pos: number; strength: number; coherence: number } {
  const spanLen = Math.max(1, spanEnd - spanStart);
  const step = Math.max(1, Math.floor(spanLen / 24));
  let best = { pos: basePos, strength: 0, coherence: 0 };

  for (let d = -searchPx; d <= searchPx; d++) {
    const pos = basePos + d;
    if (orientation === 'horizontal' && (pos < 3 || pos >= dim.height - 3)) continue;
    if (orientation === 'vertical' && (pos < 3 || pos >= dim.width - 3)) continue;

    const signedDiffs: number[] = [];
    for (let s = spanStart; s < spanEnd; s += step) {
      const out1 = orientation === 'horizontal'
        ? lumaAt(rgba, dim.width, dim.height, s, pos - inwardDir)
        : lumaAt(rgba, dim.width, dim.height, pos - inwardDir, s);
      const in1 = orientation === 'horizontal'
        ? lumaAt(rgba, dim.width, dim.height, s, pos)
        : lumaAt(rgba, dim.width, dim.height, pos, s);
      const out2 = orientation === 'horizontal'
        ? lumaAt(rgba, dim.width, dim.height, s, pos - inwardDir * 2)
        : lumaAt(rgba, dim.width, dim.height, pos - inwardDir * 2, s);
      const in2 = orientation === 'horizontal'
        ? lumaAt(rgba, dim.width, dim.height, s, pos + inwardDir)
        : lumaAt(rgba, dim.width, dim.height, pos + inwardDir, s);
      signedDiffs.push(0.5 * (out1 - in1) + 0.5 * (out2 - in2));
    }
    if (signedDiffs.length === 0) continue;
    const meanSigned = signedDiffs.reduce((a, b) => a + b, 0) / signedDiffs.length;
    const absMean = Math.abs(meanSigned);
    const sign = meanSigned >= 0 ? 1 : -1;
    const coherentCount = signedDiffs.filter(v => v * sign >= minContrast * 0.6).length;
    const coherence = coherentCount / signedDiffs.length;
    const effective = coherence >= 0.65 ? absMean : 0;
    if (effective > best.strength) {
      best = { pos, strength: effective, coherence };
    }
  }
  return best;
}

/**
 * Classifies whether a generated concept has a clear coherent edge on all four sides within `tolerancePx`
 * of `guideOpening`. Accepts panels containing symbols inside cells while rejecting random noise and open sides.
 */
export function classifyGuideReelEdge(
  rgba: Uint8Array,
  dimensions: Dimensions,
  guideOpening: Region,
  tolerancePx = 8,
  minContrast = 18,
): { bounded: boolean; missingSides: ReelSide[]; edgeStrengths: Record<ReelSide, number> } {
  const insetX = Math.min(tolerancePx + 2, Math.floor(guideOpening.width / 6));
  const insetY = Math.min(tolerancePx + 2, Math.floor(guideOpening.height / 6));

  const top = findCoherentEdge(rgba, dimensions, 'horizontal', guideOpening.y, guideOpening.x + insetX, guideOpening.x + guideOpening.width - insetX, 1, tolerancePx, minContrast);
  const bottom = findCoherentEdge(rgba, dimensions, 'horizontal', guideOpening.y + guideOpening.height - 1, guideOpening.x + insetX, guideOpening.x + guideOpening.width - insetX, -1, tolerancePx, minContrast);
  const left = findCoherentEdge(rgba, dimensions, 'vertical', guideOpening.x, guideOpening.y + insetY, guideOpening.y + guideOpening.height - insetY, 1, tolerancePx, minContrast);
  const right = findCoherentEdge(rgba, dimensions, 'vertical', guideOpening.x + guideOpening.width - 1, guideOpening.y + insetY, guideOpening.y + guideOpening.height - insetY, -1, tolerancePx, minContrast);

  const edgeStrengths: Record<ReelSide, number> = {
    top: top.strength,
    right: right.strength,
    bottom: bottom.strength,
    left: left.strength,
  };
  const missingSides = (['top', 'right', 'bottom', 'left'] as const).filter(side => edgeStrengths[side] < minContrast);
  return { bounded: missingSides.length === 0, missingSides, edgeStrengths };
}

/**
 * Detects the actual opening and per-cell windows from generated concept pixels (searching up to ±32px around the guide),
 * so shifted openings, missing bounds, or undersized openings are caught instead of passing the guide back to itself.
 */
export function detectConceptGuideLayout(
  rgba: Uint8Array,
  dimensions: Dimensions,
  guide: GuideSpec,
  minContrast = 18,
): { opening: Region; windows: Region[]; detectedAllSides: boolean } {
  const searchPx = Math.max(24, Math.min(48, Math.round(Math.min(dimensions.width, dimensions.height) * 0.16)));
  const insetX = Math.min(10, Math.floor(guide.opening.width / 6));
  const insetY = Math.min(10, Math.floor(guide.opening.height / 6));

  const top = findCoherentEdge(rgba, dimensions, 'horizontal', guide.opening.y, guide.opening.x + insetX, guide.opening.x + guide.opening.width - insetX, 1, searchPx, minContrast);
  const bottom = findCoherentEdge(rgba, dimensions, 'horizontal', guide.opening.y + guide.opening.height - 1, guide.opening.x + insetX, guide.opening.x + guide.opening.width - insetX, -1, searchPx, minContrast);
  const left = findCoherentEdge(rgba, dimensions, 'vertical', guide.opening.x, guide.opening.y + insetY, guide.opening.y + guide.opening.height - insetY, 1, searchPx, minContrast);
  const right = findCoherentEdge(rgba, dimensions, 'vertical', guide.opening.x + guide.opening.width - 1, guide.opening.y + insetY, guide.opening.y + guide.opening.height - insetY, -1, searchPx, minContrast);

  const detectedAllSides = top.strength >= minContrast && bottom.strength >= minContrast && left.strength >= minContrast && right.strength >= minContrast;
  const openingW = right.pos - left.pos + 1;
  const openingH = bottom.pos - top.pos + 1;
  if (!detectedAllSides || openingW < guide.columns * 8 || openingH < guide.rows * 8) {
    return {
      opening: { x: Math.max(0, left.pos), y: Math.max(0, top.pos), width: Math.max(0, openingW), height: Math.max(0, openingH) },
      windows: [],
      detectedAllSides: false,
    };
  }

  const opening: Region = { x: left.pos, y: top.pos, width: openingW, height: openingH };
  const cellW = opening.width / guide.columns;
  const cellH = opening.height / guide.rows;

  // Estimate frame vs dark opening luminance to detect thick intruding per-cell bezels
  const frameSamples = [
    lumaAt(rgba, dimensions.width, dimensions.height, opening.x + opening.width / 2, Math.max(0, opening.y - 4)),
    lumaAt(rgba, dimensions.width, dimensions.height, Math.max(0, opening.x - 4), opening.y + opening.height / 2),
  ];
  const frameLuma = (frameSamples[0]! + frameSamples[1]!) / 2;
  const openEdgeLuma = lumaAt(rgba, dimensions.width, dimensions.height, opening.x + 2, opening.y + 2);
  const bezelThreshold = Math.abs(frameLuma - openEdgeLuma) >= minContrast ? (frameLuma + openEdgeLuma) / 2 : null;
  const isBezel = (x: number, y: number) => {
    if (bezelThreshold === null) return false;
    const v = lumaAt(rgba, dimensions.width, dimensions.height, x, y);
    return frameLuma > openEdgeLuma ? v > bezelThreshold : v < bezelThreshold;
  };

  const windows: Region[] = [];
  for (let r = 0; r < guide.rows; r++) {
    for (let c = 0; c < guide.columns; c++) {
      const cx0 = Math.round(opening.x + c * cellW);
      const cy0 = Math.round(opening.y + r * cellH);
      const cw = Math.max(1, Math.round(cellW));
      const ch = Math.max(1, Math.round(cellH));
      const maxInsetX = Math.floor(cw * 0.4);
      const maxInsetY = Math.floor(ch * 0.4);
      const midY = cy0 + Math.floor(ch / 2);
      const midX = cx0 + Math.floor(cw / 2);

      let insetL = 0;
      while (insetL < maxInsetX && isBezel(cx0 + insetL, midY)) insetL++;
      let insetR = 0;
      while (insetR < maxInsetX && isBezel(cx0 + cw - 1 - insetR, midY)) insetR++;
      let insetT = 0;
      while (insetT < maxInsetY && isBezel(midX, cy0 + insetT)) insetT++;
      let insetB = 0;
      while (insetB < maxInsetY && isBezel(midX, cy0 + ch - 1 - insetB)) insetB++;

      if (insetL > 0 || insetR > 0 || insetT > 0 || insetB > 0) {
        windows.push({
          x: cx0 + insetL,
          y: cy0 + insetT,
          width: Math.max(1, cw - insetL - insetR),
          height: Math.max(1, ch - insetT - insetB),
        });
      } else {
        const winW = Math.round(cellW * 0.82);
        const winH = Math.round(cellH * 0.77);
        windows.push({
          x: Math.round(opening.x + c * cellW + (cellW - winW) / 2),
          y: Math.round(opening.y + r * cellH + (cellH - winH) / 2),
          width: winW,
          height: winH,
        });
      }
    }
  }
  return { opening, windows, detectedAllSides: true };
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

// ---------------------------------------------------------------- ComfyUI execution & queue checks

const HistoryEntry = z.object({
  status: z.object({
    status_str: z.string(),
    messages: z.array(z.tuple([z.string(), z.record(z.string(), z.unknown())])).optional(),
  }),
  outputs: z.record(z.string(), z.object({ images: z.array(z.record(z.string(), z.string())) })),
});

const QueueSchema = z.object({
  queue_running: z.array(z.unknown()),
  queue_pending: z.array(z.unknown()),
});

async function assertQueueEmpty(origin: string, signal: AbortSignal): Promise<void> {
  const res = await fetch(new URL('/queue', origin), { signal });
  if (!res.ok) throw new Error(`ComfyUI /queue failed: ${res.status}`);
  const queue = QueueSchema.parse(await res.json());
  if (queue.queue_running.length > 0 || queue.queue_pending.length > 0) {
    throw new ComfyQueueBusyError(queue.queue_running.length, queue.queue_pending.length);
  }
}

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

  await assertQueueEmpty(origin, combined);

  if (job.upload) {
    const body = new FormData();
    body.set('image', new Blob([new Uint8Array(job.upload.bytes)], { type: 'image/png' }), job.upload.filename);
    const up = await fetch(new URL('/upload/image', origin), { method: 'POST', body, signal: combined });
    if (!up.ok) throw new Error(`ComfyUI /upload/image failed: ${up.status}`);
  }

  await assertQueueEmpty(origin, combined);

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
  targetChangeMean: z.number().nullable(),
  targetChangedShare: z.number().nullable(),
  outsideMaskMeanDiff: z.number().nullable(),
  reassemblyDiff: z.number().nullable(),
  reelAreaAccepted: z.boolean().nullable(),
  reelEdgeBounded: z.boolean().nullable(),
  guideUsable: z.boolean().nullable(),
  guideMaxEdgeErrorPx: z.number().nullable(),
  guideOpeningWidthShare: z.number().nullable(),
  guideOpeningHeightShare: z.number().nullable(),
  guideMinOpenWidthShare: z.number().nullable(),
  guideMinOpenHeightShare: z.number().nullable(),
  usable: z.boolean(),
});

const TryRecordSchema = z.object({
  part: z.enum(['part1', 'part2']),
  modelSet: ModelSet,
  caseId: z.string(),
  step: z.union([Part1Step, Part2Step]),
  seed: z.number(),
  status: z.enum(['completed', 'failed', 'missing_input']),
  oom: z.boolean(),
  seconds: z.number().nullable(),
  sampledPeakMemoryMb: z.number().nullable(),
  pictures: z.number(),
  metrics: TryMetricsSchema.nullable(),
  error: z.string().optional(),
});
export type TryRecord = z.infer<typeof TryRecordSchema>;

export type GateStatus = 'passed' | 'failed' | 'pending_judgment' | 'incomplete' | 'not_run';

export type StepGateSummary = {
  step: TrialStep;
  baselineUsable: number;
  set1Usable: number;
  set2Usable: number | null;
  status: GateStatus;
  proposedSet: ModelSet | 'none';
};

export type OpeningComparisonSummary = {
  compactWholeSideCount: number;
  compactJudgedCount: number;
  wideWholeSideCount: number;
  wideJudgedCount: number;
  wideMatchesCompact: boolean | null;
};

export type ReelEdgeAccuracySummary = {
  totalJudged: number;
  agreed: number;
  disagreed: number;
};

export type PartGateReport = {
  part: TrialPart;
  status: GateStatus;
  results: TryRecord[];
  stepGates: StepGateSummary[];
  set2TriggeredSteps: TrialStep[];
  openingComparison?: OpeningComparisonSummary | undefined;
  reelEdgeCheckAccuracy?: ReelEdgeAccuracySummary | undefined;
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
  status: z.enum(['passed', 'failed', 'pending_judgment', 'incomplete', 'not_run']),
  proposedSet: z.union([ModelSet, z.literal('none')]),
});

const OpeningComparisonSchema = z.object({
  compactWholeSideCount: z.number(),
  compactJudgedCount: z.number(),
  wideWholeSideCount: z.number(),
  wideJudgedCount: z.number(),
  wideMatchesCompact: z.boolean().nullable(),
});

const ReelEdgeAccuracySchema = z.object({
  totalJudged: z.number(),
  agreed: z.number(),
  disagreed: z.number(),
});

const PartGateReportSchema = z.object({
  part: z.enum(['part1', 'part2']),
  status: z.enum(['passed', 'failed', 'pending_judgment', 'incomplete', 'not_run']),
  results: z.array(TryRecordSchema),
  stepGates: z.array(StepGateSummarySchema),
  set2TriggeredSteps: z.array(z.union([Part1Step, Part2Step])),
  openingComparison: OpeningComparisonSchema.optional(),
  reelEdgeCheckAccuracy: ReelEdgeAccuracySchema.optional(),
});

function evaluateStepGates(
  part: TrialPart,
  results: readonly TryRecord[],
  inputs: TrialInputs,
  criteria: PassCriteria,
  judgments: readonly HumanJudgment[],
): Omit<PartGateReport, 'part' | 'results'> {
  const steps = part === 'part1' ? (inputs.part1Steps ?? [...part1Steps]) : (inputs.part2Steps ?? [...part2Steps]);
  const stepGates: StepGateSummary[] = [];
  const set2TriggeredSteps: TrialStep[] = [];

  const findJudgment = (rec: TryRecord) =>
    judgments.find(x => x.caseId === rec.caseId && x.step === rec.step && x.modelSet === rec.modelSet && x.seed === rec.seed);

  const isTryPendingHuman = (rec: TryRecord): boolean => {
    if (rec.status !== 'completed' || rec.oom || !rec.metrics?.usable) return false;
    const rule = criteria.stepRules[rec.step];
    if (!rule?.requiresHumanJudgment) return false;
    const j = findJudgment(rec);
    if (!j || j.overallUsable === null) return true;
    if (rule.requiresHumanReelEdgeUntil2b && (j.humanReelEdgeBounded === undefined || j.humanReelEdgeBounded === null)) {
      return true;
    }
    return false;
  };

  const isTryUsable = (rec: TryRecord): boolean => {
    if (rec.status !== 'completed' || rec.oom || !rec.metrics?.usable) return false;
    const rule = criteria.stepRules[rec.step];
    const j = findJudgment(rec);
    if (rule?.requiresHumanJudgment) {
      if (!j || j.overallUsable !== true) return false;
      if (rule.requiresHumanReelEdgeUntil2b && j.humanReelEdgeBounded !== true) return false;
      if (j.emptiedBackgroundUsable === false || j.marginSeamsClean === false || j.piecesStandClear === false || j.facesClearAfterEnlarge === false) {
        return false;
      }
      return true;
    }
    return j?.overallUsable !== false;
  };

  for (const step of steps) {
    const applicableCases = inputs.cases.filter(c => stepsForCase(c, part, inputs).includes(step));
    const expectedTriesPerCase = inputs.seeds.length;

    const assessSet = (set: ModelSet) => {
      let total = 0;
      let allCasesHaveOne = applicableCases.length > 0;
      let anyOom = false;
      let pendingJudgment = false;
      let missingData = applicableCases.length === 0;
      let hasAnyRecord = false;

      for (const c of applicableCases) {
        const recs = results.filter(r => r.modelSet === set && r.caseId === c.id && r.step === step);
        if (recs.length > 0) hasAnyRecord = true;
        if (recs.length < expectedTriesPerCase || recs.some(r => r.status === 'missing_input')) {
          missingData = true;
        }
        if (recs.some(r => r.oom)) anyOom = true;
        for (const r of recs) {
          if (isTryPendingHuman(r)) pendingJudgment = true;
        }
        const usable = recs.filter(isTryUsable).length;
        if (usable < criteria.minUsableTriesPerCase) allCasesHaveOne = false;
        total += usable;
      }
      return { total, allCasesHaveOne, anyOom, hasAnyRecord, pendingJudgment, missingData };
    };

    const base = assessSet('baseline');
    const s1 = assessSet('set1');
    const s2 = assessSet('set2');

    const baseReady = !base.missingData && !base.pendingJudgment;
    const passesSet = (s: ReturnType<typeof assessSet>) =>
      baseReady && !s.missingData && !s.pendingJudgment && !s.anyOom && s.allCasesHaveOne
      && s.total >= base.total - criteria.maxUsableDropVsBaseline;

    let stepStatus: GateStatus;
    let proposedSet: ModelSet | 'none' = 'none';

    if (passesSet(s1)) {
      stepStatus = 'passed';
      proposedSet = 'set1';
    } else if (passesSet(s2)) {
      stepStatus = 'passed';
      proposedSet = 'set2';
    } else if (base.missingData || s1.missingData) {
      stepStatus = !base.hasAnyRecord && !s1.hasAnyRecord ? 'not_run' : 'incomplete';
    } else if (base.pendingJudgment || s1.pendingJudgment || (s2.hasAnyRecord && s2.pendingJudgment)) {
      stepStatus = 'pending_judgment';
    } else {
      stepStatus = 'failed';
    }

    // Strict Set 2 eligibility: ONLY when baseline and Set 1 are complete and fully judged (no missing data, no pending, no infra/cancel) AND Set 1 genuinely failed!
    const set1EligibleForSet2 = baseReady && !s1.missingData && !s1.pendingJudgment && !passesSet(s1);
    if (set1EligibleForSet2 && !passesSet(s2)) {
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

  let openingComparison: OpeningComparisonSummary | undefined;
  let reelEdgeCheckAccuracy: ReelEdgeAccuracySummary | undefined;

  if (part === 'part2') {
    const compactJ = judgments.filter(j => j.step === 'concept-guide-compact' && typeof j.bothSidePiecesWholeAndClear === 'boolean');
    const wideJ = judgments.filter(j => j.step === 'concept-guide-wide' && typeof j.bothSidePiecesWholeAndClear === 'boolean');
    const compactWholeSideCount = compactJ.filter(j => j.bothSidePiecesWholeAndClear === true).length;
    const wideWholeSideCount = wideJ.filter(j => j.bothSidePiecesWholeAndClear === true).length;
    openingComparison = {
      compactWholeSideCount,
      compactJudgedCount: compactJ.length,
      wideWholeSideCount,
      wideJudgedCount: wideJ.length,
      wideMatchesCompact: compactJ.length > 0 && wideJ.length > 0 ? wideWholeSideCount >= compactWholeSideCount : null,
    };

    let totalJudged = 0;
    let agreed = 0;
    let disagreed = 0;
    for (const r of results) {
      if (r.step !== 'concept-guide-compact' && r.step !== 'concept-guide-wide') continue;
      if (r.metrics?.reelEdgeBounded === null || r.metrics?.reelEdgeBounded === undefined) continue;
      const j = findJudgment(r);
      if (typeof j?.humanReelEdgeBounded !== 'boolean') continue;
      totalJudged++;
      if (r.metrics.reelEdgeBounded === j.humanReelEdgeBounded) agreed++;
      else disagreed++;
    }
    reelEdgeCheckAccuracy = { totalJudged, agreed, disagreed };
  }

  const overall: GateStatus = stepGates.length === 0 || stepGates.every(g => g.status === 'not_run')
    ? 'not_run'
    : stepGates.every(g => g.status === 'passed')
      ? 'passed'
      : stepGates.some(g => g.status === 'failed')
        ? 'failed'
        : stepGates.some(g => g.status === 'incomplete')
          ? 'incomplete'
          : 'pending_judgment';

  return {
    status: overall,
    stepGates,
    set2TriggeredSteps,
    ...(openingComparison && { openingComparison }),
    ...(reelEdgeCheckAccuracy && { reelEdgeCheckAccuracy }),
  };
}

// ---------------------------------------------------------------- frozen shared inputs & execution

function frozenDir(outDir: string, caseId: string, seed: number): string {
  return join(outDir, 'frozen-inputs', caseId, String(seed));
}

async function resolveConceptBuffer(
  outDir: string,
  spec: CaseSpec,
  seed: number,
  conceptUploads: ReadonlyMap<string, Buffer>,
): Promise<Buffer> {
  const uploaded = conceptUploads.get(spec.id);
  if (uploaded) return uploaded;
  const frozen = join(frozenDir(outDir, spec.id, seed), 'concept.png');
  if (existsSync(frozen)) return readFile(frozen);
  throw new MissingStepInputError(spec.id, 'reel-area', 'concept');
}

async function ensureFrozenConcepts(
  origin: string,
  outDir: string,
  inputs: TrialInputs,
  conceptUploads: ReadonlyMap<string, Buffer>,
): Promise<void> {
  for (const spec of inputs.cases) {
    if (conceptUploads.has(spec.id)) continue;
    const reqs = requirementsForStep(spec, 'concept-guide-compact', 'baseline', inputs.seeds[0] ?? 0, inputs);
    await checkComfyRequirements(origin, reqs.models, reqs.nodes);
    for (const seed of inputs.seeds) {
      const target = join(frozenDir(outDir, spec.id, seed), 'concept.png');
      if (existsSync(target)) continue;
      await mkdir(dirname(target), { recursive: true });
      const guide = guideRectangles(defaultDimensions, spec.grid, 'compact');
      const guidePng = await renderGuidePng(defaultDimensions, guide);
      const prefix = `wg_freeze_${spec.id}_${seed}`;
      const job = buildStepGraph(spec, 'concept-guide-compact', 'baseline', seed, prefix, defaultDimensions, inputs);
      job.upload = { filename: `${prefix}.png`, bytes: guidePng };
      const res = await executeComfyJob(origin, job, prefix, join(dirname(target), `${seed}.pending.json`));
      if (!res.pngs[0]) throw new Error(`Failed to freeze concept for ${spec.id} seed ${seed}`);
      await writeFileAtomic(target, res.pngs[0]);
    }
  }
}

async function buildFrozenSymbolSheet(conceptPng: Buffer, opening: Region, grid: { columns: number; rows: number }): Promise<Buffer> {
  const sheetW = 1152;
  const sheetH = 768;
  const cellW = Math.max(1, Math.floor(opening.width / grid.columns));
  const cellH = Math.max(1, Math.floor(opening.height / grid.rows));
  const composites: OverlayOptions[] = [];
  for (let i = 0; i < 6; i++) {
    const col = i % grid.columns;
    const row = Math.floor(i / grid.columns) % grid.rows;
    const left = Math.max(0, Math.round(opening.x + col * cellW));
    const top = Math.max(0, Math.round(opening.y + row * cellH));
    const crop = await sharp(conceptPng)
      .extract({ left, top, width: Math.max(1, cellW), height: Math.max(1, cellH) })
      .resize(250, 250, { fit: 'inside' })
      .png()
      .toBuffer();
    const meta = await sharp(crop).metadata();
    const cw = meta.width ?? 250;
    const ch = meta.height ?? 250;
    const slotCol = i % 3;
    const slotRow = Math.floor(i / 3);
    composites.push({
      input: crop,
      left: Math.max(0, Math.round((slotCol + 0.5) * (sheetW / 3) - cw / 2)),
      top: Math.max(0, Math.round((slotRow + 0.5) * (sheetH / 2) - ch / 2)),
    });
  }
  return sharp({ create: { width: sheetW, height: sheetH, channels: 4, background: { r: 138, g: 140, b: 150, alpha: 255 } } })
    .composite(composites)
    .png()
    .toBuffer();
}

async function runFindCutTry(
  origin: string,
  outDir: string,
  tryDir: string,
  part: TrialPart,
  modelSet: ModelSet,
  spec: CaseSpec,
  seed: number,
  conceptBuf: Buffer,
  inputs: TrialInputs,
): Promise<TryRecord> {
  const conceptMeta = await sharp(conceptBuf).metadata();
  const dim: Dimensions = { width: conceptMeta.width ?? defaultDimensions.width, height: conceptMeta.height ?? defaultDimensions.height };
  const regs = resolvedRegions(spec, dim);
  const parsed = readDirection(spec.prompt);
  const pieces: Array<{ name: 'left' | 'right' | 'frame'; prompt: string; fallback: Region }> = [
    { name: 'left', prompt: spec.leftObject ?? parsed.left ?? 'left foreground object', fallback: regs.left },
    { name: 'right', prompt: spec.rightObject ?? parsed.right ?? 'right foreground object', fallback: regs.right },
    { name: 'frame', prompt: 'the reel frame', fallback: regs.frame },
  ];

  let totalSeconds = 0;
  let hasSeconds = false;
  let maxMem: number | null = null;
  let oom = false;
  let nonEmptyCuts = 0;
  const fDir = frozenDir(outDir, spec.id, seed);
  if (modelSet === 'baseline') await mkdir(fDir, { recursive: true });

  const assembledOverlays: OverlayOptions[] = [];

  for (const piece of pieces) {
    // Stage 1: Find piece by words with SAM 3.1
    const findPrefix = `wg_${part}_${modelSet}_${spec.id}_find-cut_${seed}_find_${piece.name}`;
    const findJob = buildStepGraph(spec, 'find-cut', modelSet, seed, findPrefix, dim, inputs, 'bright green', piece.prompt);
    findJob.upload = { filename: `${findPrefix}.png`, bytes: conceptBuf };
    const findRes = await executeComfyJob(origin, findJob, findPrefix, join(tryDir, `${seed}.find-${piece.name}.pending.json`));
    if (findRes.seconds !== null) { totalSeconds += findRes.seconds; hasSeconds = true; }
    if (findRes.sampledPeakMemoryMb !== null) maxMem = maxMem === null ? findRes.sampledPeakMemoryMb : Math.max(maxMem, findRes.sampledPeakMemoryMb);
    if (findRes.executionError) {
      return {
        part, modelSet, caseId: spec.id, step: 'find-cut', seed, status: 'failed', oom: findRes.oom,
        seconds: hasSeconds ? totalSeconds : null, sampledPeakMemoryMb: maxMem, pictures: 0, metrics: null, error: findRes.executionError,
      };
    }

    const firstFind = findRes.pngs[0];
    if (!firstFind) throw new Error(`Missing SAM3 mask output for ${findPrefix}`);
    const samMaskRaw = await sharp(firstFind).resize(dim.width, dim.height, { fit: 'fill' }).extractChannel(0).raw().toBuffer();
    const detectedBox = maskBoundingBox(new Uint8Array(samMaskRaw), dim, 64);
    const region = clampRegion(spec.regions?.[piece.name] ?? detectedBox ?? piece.fallback, dim);

    // Stage 2: Cut piece from crop with BiRefNetRMBG and zero transparent RGB
    const cropBuf = await sharp(conceptBuf).extract({ left: region.x, top: region.y, width: region.width, height: region.height }).png().toBuffer();
    const cutPrefix = `wg_${part}_${modelSet}_${spec.id}_find-cut_${seed}_cut_${piece.name}`;
    const cutJob = buildBiRefNetMaskGraph(cutPrefix);
    cutJob.upload = { filename: `${cutPrefix}.png`, bytes: cropBuf };
    const cutRes = await executeComfyJob(origin, cutJob, cutPrefix, join(tryDir, `${seed}.cut-${piece.name}.pending.json`));
    if (cutRes.seconds !== null) { totalSeconds += cutRes.seconds; hasSeconds = true; }
    if (cutRes.sampledPeakMemoryMb !== null) maxMem = maxMem === null ? cutRes.sampledPeakMemoryMb : Math.max(maxMem, cutRes.sampledPeakMemoryMb);
    if (cutRes.executionError) {
      oom = oom || cutRes.oom;
      return {
        part, modelSet, caseId: spec.id, step: 'find-cut', seed, status: 'failed', oom,
        seconds: hasSeconds ? totalSeconds : null, sampledPeakMemoryMb: maxMem, pictures: 0, metrics: null, error: cutRes.executionError,
      };
    }

    const { cutoutPng, alpha } = await applyMaskToCrop(cropBuf, cutRes.pngs[0]!, { width: region.width, height: region.height });
    const zeroedCut = await zeroTransparentRgb(cutoutPng);
    if (alpha.some(v => v >= 128)) nonEmptyCuts++;

    // Full-canvas piece & alpha mask
    const fullPiece = await sharp({ create: { width: dim.width, height: dim.height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: zeroedCut, left: region.x, top: region.y }])
      .png()
      .toBuffer();
    const fullMaskBuf = Buffer.alloc(dim.width * dim.height, 0);
    for (let y = 0; y < region.height; y++) {
      for (let x = 0; x < region.width; x++) {
        fullMaskBuf[(region.y + y) * dim.width + (region.x + x)] = alpha[y * region.width + x]!;
      }
    }
    const fullMaskPng = await sharp(fullMaskBuf, { raw: { width: dim.width, height: dim.height, channels: 1 } }).png().toBuffer();

    await writeFileAtomic(join(tryDir, `${seed}-cut-${piece.name}.png`), fullPiece);
    await writeFileAtomic(join(tryDir, `${seed}-mask-${piece.name}.png`), fullMaskPng);
    assembledOverlays.push({ input: fullPiece, left: 0, top: 0 });

    if (modelSet === 'baseline') {
      await writeFileAtomic(join(fDir, `cut-${piece.name}.png`), fullPiece);
      await writeFileAtomic(join(fDir, `mask-${piece.name}.png`), fullMaskPng);
    }
  }

  // Save composite preview of all cut pieces as `${seed}-0.png` (and freeze for enlarge + symbol-sheet when baseline)
  const compositePieces = await sharp({ create: { width: dim.width, height: dim.height, channels: 4, background: { r: 24, g: 24, b: 28, alpha: 255 } } })
    .composite(assembledOverlays)
    .png()
    .toBuffer();
  await writeFileAtomic(join(tryDir, `${seed}-0.png`), compositePieces);

  if (modelSet === 'baseline') {
    await writeFileAtomic(join(fDir, 'pieces-composite.png'), compositePieces);
    if (!spec.isPond) {
      const sheet = await buildFrozenSymbolSheet(conceptBuf, regs.opening, spec.grid);
      await writeFileAtomic(join(fDir, 'cut-symbols-sheet.png'), sheet);
    }
  }

  const usable = nonEmptyCuts === pieces.length && !oom;
  return {
    part,
    modelSet,
    caseId: spec.id,
    step: 'find-cut',
    seed,
    status: 'completed',
    oom,
    seconds: hasSeconds ? totalSeconds : null,
    sampledPeakMemoryMb: maxMem,
    pictures: 1,
    metrics: {
      width: dim.width,
      height: dim.height,
      blankOrUniform: nonEmptyCuts === 0,
      targetChangeMean: null,
      targetChangedShare: null,
      outsideMaskMeanDiff: null,
      reassemblyDiff: null,
      reelAreaAccepted: null,
      reelEdgeBounded: null,
      guideUsable: null,
      guideMaxEdgeErrorPx: null,
      guideOpeningWidthShare: null,
      guideOpeningHeightShare: null,
      guideMinOpenWidthShare: null,
      guideMinOpenHeightShare: null,
      usable,
    },
  };
}

async function runEnlargeTry(
  origin: string,
  outDir: string,
  tryDir: string,
  part: TrialPart,
  modelSet: ModelSet,
  spec: CaseSpec,
  seed: number,
  inputs: TrialInputs,
): Promise<TryRecord> {
  const fDir = frozenDir(outDir, spec.id, seed);
  const bgPath = join(fDir, 'emptied-bg.png');
  const piecesPath = join(fDir, 'pieces-composite.png');
  if (!existsSync(bgPath) || !existsSync(piecesPath)) {
    return {
      part, modelSet, caseId: spec.id, step: 'enlarge', seed, status: 'missing_input', oom: false,
      seconds: null, sampledPeakMemoryMb: null, pictures: 0, metrics: null,
      error: `Missing frozen enlarge inputs (${!existsSync(bgPath) ? 'emptied-bg.png' : 'pieces-composite.png'}) for ${spec.id} seed ${seed}`,
    };
  }

  const targets: Array<{ suffix: string; bytes: Buffer }> = [
    { suffix: 'bg', bytes: await readFile(bgPath) },
    { suffix: 'pieces', bytes: await readFile(piecesPath) },
  ];

  let totalSeconds = 0;
  let hasSeconds = false;
  let maxMem: number | null = null;
  let allSizedOk = true;
  let anyBlank = false;
  let outDim: Dimensions = { width: 0, height: 0 };

  for (let i = 0; i < targets.length; i++) {
    const target = targets[i]!;
    const meta = await sharp(target.bytes).metadata();
    const inDim: Dimensions = { width: meta.width ?? defaultDimensions.width, height: meta.height ?? defaultDimensions.height };
    const expected = expectedOutputSize('enlarge', inDim);
    const prefix = `wg_${part}_${modelSet}_${spec.id}_enlarge_${seed}_${target.suffix}`;
    const job = buildStepGraph(spec, 'enlarge', modelSet, seed, prefix, expected, inputs);
    job.upload = { filename: `${prefix}.png`, bytes: target.bytes };
    const res = await executeComfyJob(origin, job, prefix, join(tryDir, `${seed}.${target.suffix}.pending.json`));
    if (res.seconds !== null) { totalSeconds += res.seconds; hasSeconds = true; }
    if (res.sampledPeakMemoryMb !== null) maxMem = maxMem === null ? res.sampledPeakMemoryMb : Math.max(maxMem, res.sampledPeakMemoryMb);
    if (res.executionError) {
      return {
        part, modelSet, caseId: spec.id, step: 'enlarge', seed, status: 'failed', oom: res.oom,
        seconds: hasSeconds ? totalSeconds : null, sampledPeakMemoryMb: maxMem, pictures: i, metrics: null, error: res.executionError,
      };
    }
    const png = res.pngs[0]!;
    await writeFileAtomic(join(tryDir, `${seed}-${i}.png`), png);
    const decoded = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const dDim = { width: decoded.info.width, height: decoded.info.height };
    if (i === 0) outDim = dDim;
    if (dDim.width !== expected.width || dDim.height !== expected.height) allSizedOk = false;
    if (isBlankOrUniform(new Uint8Array(decoded.data))) anyBlank = true;
  }

  return {
    part,
    modelSet,
    caseId: spec.id,
    step: 'enlarge',
    seed,
    status: 'completed',
    oom: false,
    seconds: hasSeconds ? totalSeconds : null,
    sampledPeakMemoryMb: maxMem,
    pictures: 2,
    metrics: {
      width: outDim.width,
      height: outDim.height,
      blankOrUniform: anyBlank,
      targetChangeMean: null,
      targetChangedShare: null,
      outsideMaskMeanDiff: null,
      reassemblyDiff: null,
      reelAreaAccepted: null,
      reelEdgeBounded: null,
      guideUsable: null,
      guideMaxEdgeErrorPx: null,
      guideOpeningWidthShare: null,
      guideOpeningHeightShare: null,
      guideMinOpenWidthShare: null,
      guideMinOpenHeightShare: null,
      usable: allSizedOk && !anyBlank,
    },
  };
}

async function resolveFrozenStepInput(
  outDir: string,
  spec: CaseSpec,
  step: TrialStep,
  seed: number,
  conceptUploads: ReadonlyMap<string, Buffer>,
): Promise<Buffer | undefined> {
  const kind = stepInputKind(step);
  if (kind === 'guide-compact' || kind === 'guide-wide') return undefined;
  if (kind === 'concept') return resolveConceptBuffer(outDir, spec, seed, conceptUploads);

  const fDir = frozenDir(outDir, spec.id, seed);
  if (kind === 'emptied-host') {
    const p = join(fDir, 'emptied-host.png');
    if (existsSync(p)) return readFile(p);
    throw new MissingStepInputError(spec.id, step, kind);
  }
  if (kind === 'emptied-bg') {
    const p = join(fDir, 'emptied-bg.png');
    if (existsSync(p)) return readFile(p);
    throw new MissingStepInputError(spec.id, step, kind);
  }
  if (kind === 'cut-frame') {
    const p = join(fDir, 'cut-frame.png');
    if (existsSync(p)) return readFile(p);
    throw new MissingStepInputError(spec.id, step, kind);
  }
  if (kind === 'cut-piece') {
    const p = join(fDir, 'cut-left.png');
    if (existsSync(p)) return readFile(p);
    throw new MissingStepInputError(spec.id, step, kind);
  }
  if (kind === 'cut-symbols') {
    const p = join(fDir, 'cut-symbols-sheet.png');
    if (existsSync(p)) return readFile(p);
    throw new MissingStepInputError(spec.id, step, kind);
  }
  if (kind === 'top-closeup') {
    const concept = await resolveConceptBuffer(outDir, spec, seed, conceptUploads);
    const meta = await sharp(concept).metadata();
    const w = meta.width ?? defaultDimensions.width;
    const h = meta.height ?? defaultDimensions.height;
    return sharp(concept)
      .extract({ left: 0, top: 0, width: w, height: Math.max(16, Math.round(h * 0.5)) })
      .resize(w, h, { fit: 'fill' })
      .png()
      .toBuffer();
  }
  return undefined;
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
  criteria: PassCriteria,
  conceptUploads: ReadonlyMap<string, Buffer>,
): Promise<TryRecord> {
  const tryDir = join(outDir, 'tries', part, modelSet, spec.id, step);
  const recordPath = join(tryDir, `${seed}.json`);
  if (existsSync(recordPath)) {
    try {
      const parsed = TryRecordSchema.safeParse(JSON.parse(await readFile(recordPath, 'utf8')));
      if (parsed.success && parsed.data.status !== 'missing_input') {
        const pngsPresent = Array.from({ length: parsed.data.pictures }, (_, i) => existsSync(join(tryDir, `${seed}-${i}.png`))).every(Boolean);
        if (pngsPresent) return parsed.data;
      }
    } catch {
      // Truncated/corrupt record: re-run cleanly
    }
  }

  await mkdir(tryDir, { recursive: true });

  if (step === 'find-cut') {
    const conceptBuf = await resolveConceptBuffer(outDir, spec, seed, conceptUploads);
    const rec = await runFindCutTry(origin, outDir, tryDir, part, modelSet, spec, seed, conceptBuf, inputs);
    await writeFileAtomic(recordPath, JSON.stringify(rec, null, 2));
    return rec;
  }

  if (step === 'enlarge') {
    const rec = await runEnlargeTry(origin, outDir, tryDir, part, modelSet, spec, seed, inputs);
    await writeFileAtomic(recordPath, JSON.stringify(rec, null, 2));
    return rec;
  }

  let rawInput: Buffer | undefined;
  try {
    rawInput = await resolveFrozenStepInput(outDir, spec, step, seed, conceptUploads);
  } catch (err) {
    if (err instanceof MissingStepInputError && stepInputKind(step) !== 'concept') {
      const missingRec: TryRecord = {
        part, modelSet, caseId: spec.id, step, seed, status: 'missing_input', oom: false,
        seconds: null, sampledPeakMemoryMb: null, pictures: 0, metrics: null, error: err.message,
      };
      await writeFileAtomic(recordPath, JSON.stringify(missingRec, null, 2));
      return missingRec;
    }
    throw err;
  }

  const inputMeta = rawInput ? await sharp(rawInput).metadata() : undefined;
  const inputDim: Dimensions = {
    width: inputMeta?.width ?? defaultDimensions.width,
    height: inputMeta?.height ?? defaultDimensions.height,
  };
  const targetDim = expectedOutputSize(step, inputDim);
  const regs = resolvedRegions(spec, inputDim);
  const fDir = frozenDir(outDir, spec.id, seed);

  // Multi-prompt sequential execution for remove-foreground / empty-host when both left & right pieces exist
  if ((step === 'remove-foreground' || step === 'empty-host') && rawInput) {
    const subPrompts = step === 'remove-foreground' ? foregroundRemovalPrompts(spec) : emptyHostPrompts(spec);
    let currentBuf = rawInput;
    let totalSeconds = 0;
    let hasSeconds = false;
    let maxMem: number | null = null;

    for (const sub of subPrompts) {
      const prefix = `wg_${part}_${modelSet}_${spec.id}_${step}_${seed}${sub.suffix}`;
      const job = buildStepGraph(spec, step, modelSet, seed, prefix, targetDim, inputs, 'bright green', sub.prompt);
      job.upload = { filename: `${prefix}.png`, bytes: currentBuf };
      const res = await executeComfyJob(origin, job, prefix, join(tryDir, `${seed}${sub.suffix}.pending.json`));
      if (res.seconds !== null) { totalSeconds += res.seconds; hasSeconds = true; }
      if (res.sampledPeakMemoryMb !== null) maxMem = maxMem === null ? res.sampledPeakMemoryMb : Math.max(maxMem, res.sampledPeakMemoryMb);
      if (res.executionError) {
        const failRec: TryRecord = {
          part, modelSet, caseId: spec.id, step, seed, status: 'failed', oom: res.oom,
          seconds: hasSeconds ? totalSeconds : null, sampledPeakMemoryMb: maxMem, pictures: 0, metrics: null, error: res.executionError,
        };
        await writeFileAtomic(recordPath, JSON.stringify(failRec, null, 2));
        return failRec;
      }
      currentBuf = res.pngs[0]!;
    }

    await writeFileAtomic(join(tryDir, `${seed}-0.png`), currentBuf);
    if (step === 'empty-host' && modelSet === 'baseline') {
      await mkdir(fDir, { recursive: true });
      await writeFileAtomic(join(fDir, 'emptied-host.png'), currentBuf);
    }

    const inRgba = new Uint8Array(await sharp(rawInput).ensureAlpha().raw().toBuffer());
    const outDecoded = await sharp(currentBuf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const outRgba = new Uint8Array(outDecoded.data);
    const outDim: Dimensions = { width: outDecoded.info.width, height: outDecoded.info.height };
    const blank = isBlankOrUniform(outRgba);

    // Use real cutout masks from find-cut if available, otherwise the case's real left/right regions
    const maskLeftPath = join(fDir, 'mask-left.png');
    const maskRightPath = join(fDir, 'mask-right.png');
    let targetMask = buildRegionMask(inputDim, [regs.left, regs.right]);
    if (existsSync(maskLeftPath) && existsSync(maskRightPath)) {
      const ml = await sharp(maskLeftPath).resize(inputDim.width, inputDim.height, { fit: 'fill' }).extractChannel(0).raw().toBuffer();
      const mr = await sharp(maskRightPath).resize(inputDim.width, inputDim.height, { fit: 'fill' }).extractChannel(0).raw().toBuffer();
      targetMask = new Uint8Array(inputDim.width * inputDim.height);
      for (let i = 0; i < targetMask.length; i++) targetMask[i] = Math.max(ml[i] ?? 0, mr[i] ?? 0);
    }

    const sizeMatches = outDim.width === targetDim.width && outDim.height === targetDim.height;
    let targetChangeMean: number | null = null;
    let targetChangedShare: number | null = null;
    let outsideMaskMeanDiff: number | null = null;
    let reassemblyDiff: number | null = null;

    if (sizeMatches) {
      const inside = measureInsideMask(inRgba, outRgba, targetMask, outDim);
      targetChangeMean = inside.meanAbsDiff;
      targetChangedShare = inside.changedShare;
      outsideMaskMeanDiff = measureOutsideMask(inRgba, outRgba, targetMask, outDim).meanAbsDiff;
      reassemblyDiff = await computeCompositedReassemblyDiff(inRgba, [{ editedRgba: outRgba, pieceMask: targetMask, growPx: 7 }], outDim);
    }

    const targetChangedOk = targetChangeMean !== null && targetChangedShare !== null && targetChangeMean >= 3 && targetChangedShare >= 0.035;
    const reassemblyOk = reassemblyDiff !== null && reassemblyDiff <= criteria.maxReassembledDiff;
    const usable = !blank && sizeMatches && targetChangedOk && reassemblyOk;

    const record: TryRecord = {
      part, modelSet, caseId: spec.id, step, seed, status: 'completed', oom: false,
      seconds: hasSeconds ? totalSeconds : null, sampledPeakMemoryMb: maxMem, pictures: 1,
      metrics: {
        width: outDim.width, height: outDim.height, blankOrUniform: blank,
        targetChangeMean, targetChangedShare, outsideMaskMeanDiff, reassemblyDiff,
        reelAreaAccepted: null, reelEdgeBounded: null, guideUsable: null, guideMaxEdgeErrorPx: null,
        guideOpeningWidthShare: null, guideOpeningHeightShare: null, guideMinOpenWidthShare: null, guideMinOpenHeightShare: null,
        usable,
      },
    };
    await writeFileAtomic(recordPath, JSON.stringify(record, null, 2));
    return record;
  }

  // Prepare step-specific upload buffer, reference image for pixel comparison, and real binary target mask
  let uploadBuf: Buffer | undefined = rawInput;
  let compareBeforeBuf: Buffer | undefined = rawInput;
  let targetMask: Uint8Array | undefined;
  let keyColorName = 'bright green';

  if (step === 'concept-guide-compact' || step === 'concept-guide-wide') {
    const kind = step === 'concept-guide-wide' ? 'wide' : 'compact';
    const guide = guideRectangles(targetDim, spec.grid, kind, criteria);
    uploadBuf = await renderGuidePng(targetDim, guide);
    compareBeforeBuf = undefined;
  } else if (step === 'reel-area' && rawInput) {
    const rawRgba = new Uint8Array(await sharp(rawInput).ensureAlpha().raw().toBuffer());
    keyColorName = chooseKeyColor(rawRgba).name;
    targetMask = buildRegionMask(inputDim, [regs.opening]);
  } else if (step === 'remove-frame' && rawInput) {
    targetMask = buildRegionMask(inputDim, [regs.frame]);
  } else if (step === 'empty-frame' && rawInput) {
    const maskFramePath = join(fDir, 'mask-frame.png');
    if (existsSync(maskFramePath)) {
      const mf = await sharp(maskFramePath).resize(inputDim.width, inputDim.height, { fit: 'fill' }).extractChannel(0).raw().toBuffer();
      targetMask = new Uint8Array(mf);
    } else {
      targetMask = buildRegionMask(inputDim, [regs.frame]);
    }
  } else if (step === 'layer-fill' && rawInput) {
    targetMask = buildRegionMask(inputDim, [regs.fill]);
    uploadBuf = await encodeInpaintAlpha(rawInput, targetMask, inputDim);
  } else if (step === 'hidden-part' && rawInput) {
    targetMask = buildRegionMask(inputDim, [regs.hiddenPart]);
    uploadBuf = await encodeInpaintAlpha(rawInput, targetMask, inputDim);
  } else if (step === 'margin' && rawInput) {
    const padded = await padToCanvas(rawInput, targetDim, { transparentBorder: true, allowUpscale: false });
    uploadBuf = padded.png;
    compareBeforeBuf = padded.png;
    targetMask = padded.mask;
  } else if (step === 'upright-background' && rawInput) {
    const padded = await padToCanvas(rawInput, targetDim, { transparentBorder: false, allowUpscale: true });
    uploadBuf = padded.png;
    compareBeforeBuf = padded.png;
    targetMask = padded.mask;
  } else if (step === 'thin-frame' && rawInput) {
    targetMask = buildRegionMask(inputDim, [regs.frame]);
    uploadBuf = await zeroTransparentRgb(rawInput);
    compareBeforeBuf = uploadBuf;
  } else if (step === 'symbols-from-frame' && rawInput) {
    targetMask = buildRegionMask(inputDim, [regs.opening]);
    uploadBuf = await zeroTransparentRgb(rawInput);
    compareBeforeBuf = uploadBuf;
  } else if (step === 'bonus-piece' && rawInput) {
    uploadBuf = await zeroTransparentRgb(rawInput);
    compareBeforeBuf = uploadBuf;
    const raw = await sharp(uploadBuf).ensureAlpha().raw().toBuffer();
    targetMask = new Uint8Array(inputDim.width * inputDim.height);
    for (let i = 0; i < targetMask.length; i++) targetMask[i] = (raw[i * 4 + 3] ?? 0) >= 64 ? 255 : 0;
  } else if (step === 'logo' && rawInput) {
    targetMask = buildRegionMask(inputDim, [regs.logo]);
  } else if (step === 'symbol-sheet' && rawInput) {
    targetMask = new Uint8Array(targetDim.width * targetDim.height).fill(255);
  } else if (step === 'bonus-background' && rawInput) {
    targetMask = new Uint8Array(inputDim.width * inputDim.height).fill(255);
  }

  const prefix = `wg_${part}_${modelSet}_${spec.id}_${step}_${seed}`;
  const job = buildStepGraph(spec, step, modelSet, seed, prefix, targetDim, inputs, keyColorName);
  if (uploadBuf) job.upload = { filename: `${prefix}.png`, bytes: uploadBuf };

  const pendingPath = join(tryDir, `${seed}.pending.json`);
  const res = await executeComfyJob(origin, job, prefix, pendingPath);

  let record: TryRecord;
  if (res.executionError) {
    record = {
      part, modelSet, caseId: spec.id, step, seed, status: 'failed', oom: res.oom,
      seconds: res.seconds, sampledPeakMemoryMb: res.sampledPeakMemoryMb, pictures: 0, metrics: null, error: res.executionError,
    };
  } else {
    for (let i = 0; i < res.pngs.length; i++) {
      await writeFileAtomic(join(tryDir, `${seed}-${i}.png`), res.pngs[i]!);
    }
    const firstPng = res.pngs[0]!;
    if (step === 'empty-frame' && modelSet === 'baseline') {
      await mkdir(fDir, { recursive: true });
      await writeFileAtomic(join(fDir, 'emptied-bg.png'), firstPng);
    }

    const first = await sharp(firstPng).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const outRgba = new Uint8Array(first.data);
    const outDim: Dimensions = { width: first.info.width, height: first.info.height };
    const blank = isBlankOrUniform(outRgba);

    let targetChangeMean: number | null = null;
    let targetChangedShare: number | null = null;
    let outsideMaskMeanDiff: number | null = null;
    let reassemblyDiff: number | null = null;
    let reelAreaAccepted: boolean | null = null;
    let reelEdgeBounded: boolean | null = null;
    let guideUsable: boolean | null = null;
    let guideMaxEdgeErrorPx: number | null = null;
    let guideOpeningWidthShare: number | null = null;
    let guideOpeningHeightShare: number | null = null;
    let guideMinOpenWidthShare: number | null = null;
    let guideMinOpenHeightShare: number | null = null;

    const sizeMatches = outDim.width === targetDim.width && outDim.height === targetDim.height;

    if (compareBeforeBuf && targetMask && sizeMatches) {
      const beforeRaw = new Uint8Array(await sharp(compareBeforeBuf).resize(outDim.width, outDim.height, { fit: 'fill' }).ensureAlpha().raw().toBuffer());
      const inside = measureInsideMask(beforeRaw, outRgba, targetMask, outDim);
      targetChangeMean = inside.meanAbsDiff;
      targetChangedShare = inside.changedShare;
      const outside = measureOutsideMask(beforeRaw, outRgba, targetMask, outDim);
      outsideMaskMeanDiff = outside.outsidePixels > 0 ? outside.meanAbsDiff : null;

      if (step === 'reel-area') {
        const key = chooseKeyColor(beforeRaw);
        const found = findReelArea(beforeRaw, outRgba, outDim, key);
        reelAreaAccepted = !found.refusal;
        if (found.mask) {
          outsideMaskMeanDiff = measureOutsideMask(beforeRaw, outRgba, found.mask, outDim).meanAbsDiff;
        }
      }

      if (step === 'remove-frame') {
        reassemblyDiff = await computeCompositedReassemblyDiff(beforeRaw, [{ editedRgba: outRgba, pieceMask: targetMask, growPx: 5 }], outDim);
      }

      if (step === 'empty-frame') {
        const conceptBuf = await resolveConceptBuffer(outDir, spec, seed, conceptUploads);
        const conceptRgba = new Uint8Array(await sharp(conceptBuf).resize(outDim.width, outDim.height, { fit: 'fill' }).ensureAlpha().raw().toBuffer());
        const hostEditedPath = join(fDir, 'emptied-host.png');
        const maskLeftPath = join(fDir, 'mask-left.png');
        const maskRightPath = join(fDir, 'mask-right.png');
        const patches: Array<{ editedRgba: Uint8Array; pieceMask: Uint8Array; growPx: number }> = [
          { editedRgba: outRgba, pieceMask: targetMask, growPx: 5 },
        ];
        if (existsSync(hostEditedPath)) {
          const hostRgba = new Uint8Array(await sharp(hostEditedPath).resize(outDim.width, outDim.height, { fit: 'fill' }).ensureAlpha().raw().toBuffer());
          const leftMask = existsSync(maskLeftPath)
            ? new Uint8Array(await sharp(maskLeftPath).resize(outDim.width, outDim.height, { fit: 'fill' }).extractChannel(0).raw().toBuffer())
            : buildRegionMask(outDim, [regs.left]);
          const rightMask = existsSync(maskRightPath)
            ? new Uint8Array(await sharp(maskRightPath).resize(outDim.width, outDim.height, { fit: 'fill' }).extractChannel(0).raw().toBuffer())
            : buildRegionMask(outDim, [regs.right]);
          patches.push({ editedRgba: hostRgba, pieceMask: leftMask, growPx: 7 });
          patches.push({ editedRgba: hostRgba, pieceMask: rightMask, growPx: 7 });
        }
        reassemblyDiff = await computeCompositedReassemblyDiff(conceptRgba, patches, outDim);
      }
    }

    if (step === 'concept-guide-compact' || step === 'concept-guide-wide') {
      const openingKind = step === 'concept-guide-wide' ? 'wide' : 'compact';
      const guide = guideRectangles(outDim, spec.grid, openingKind, criteria);
      reelEdgeBounded = classifyGuideReelEdge(outRgba, outDim, guide.opening, criteria.maxWindowEdgeErrorPx).bounded;
      const detected = detectConceptGuideLayout(outRgba, outDim, guide);
      const guideRes = measureGuideAndReels(guide, detected.windows, detected.opening, outDim, criteria, openingKind);
      guideUsable = guideRes.usable;
      guideMaxEdgeErrorPx = Number.isFinite(guideRes.maxEdgeErrorPx) ? guideRes.maxEdgeErrorPx : null;
      guideOpeningWidthShare = guideRes.openingWidthShare;
      guideOpeningHeightShare = guideRes.openingHeightShare;
      guideMinOpenWidthShare = guideRes.minOpenWidthShare;
      guideMinOpenHeightShare = guideRes.minOpenHeightShare;
    }

    const minTargetShare = step === 'layer-fill' ? 0.05 : 0.035;
    const changedOk = compareBeforeBuf === undefined
      || (targetChangeMean !== null && targetChangedShare !== null && targetChangeMean >= 3 && targetChangedShare >= minTargetShare);
    const reelOk = step !== 'reel-area' || reelAreaAccepted === true;
    const guideOk = (step !== 'concept-guide-compact' && step !== 'concept-guide-wide') || guideUsable === true;
    const reassemblyOk = reassemblyDiff === null || reassemblyDiff <= criteria.maxReassembledDiff;

    const usable = !blank && !res.oom && sizeMatches && changedOk && reelOk && guideOk && reassemblyOk;
    record = {
      part, modelSet, caseId: spec.id, step, seed, status: 'completed', oom: res.oom,
      seconds: res.seconds, sampledPeakMemoryMb: res.sampledPeakMemoryMb, pictures: res.pngs.length,
      metrics: {
        width: outDim.width, height: outDim.height, blankOrUniform: blank,
        targetChangeMean, targetChangedShare, outsideMaskMeanDiff, reassemblyDiff,
        reelAreaAccepted, reelEdgeBounded, guideUsable, guideMaxEdgeErrorPx,
        guideOpeningWidthShare, guideOpeningHeightShare, guideMinOpenWidthShare, guideMinOpenHeightShare,
        usable,
      },
    };
  }
  await writeFileAtomic(recordPath, JSON.stringify(record, null, 2));
  return record;
}

async function preflightPartSets(
  origin: string,
  part: TrialPart,
  sets: readonly ModelSet[],
  inputs: TrialInputs,
  onlySteps?: ReadonlySet<TrialStep>,
): Promise<void> {
  const reqModels: ModelFileReq[] = [];
  const reqNodes = new Set<string>();
  const seed0 = inputs.seeds[0] ?? 0;

  for (const modelSet of sets) {
    for (const spec of inputs.cases) {
      const steps = stepsForCase(spec, part, inputs).filter(s => !onlySteps || onlySteps.has(s));
      for (const s of steps) {
        const req = requirementsForStep(spec, s, modelSet, seed0, inputs);
        reqModels.push(...req.models);
        for (const n of req.nodes) reqNodes.add(n);
      }
    }
  }
  if (reqModels.length > 0 || reqNodes.size > 0) {
    await checkComfyRequirements(origin, reqModels, [...reqNodes]);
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

  // Preflight ALL requested sets before queueing a single prompt on ComfyUI!
  await preflightPartSets(origin, part, sets, inputs, onlySteps);

  for (const modelSet of sets) {
    for (const spec of inputs.cases) {
      const steps = stepsForCase(spec, part, inputs).filter(s => !onlySteps || onlySteps.has(s));
      for (const step of steps) {
        for (const seed of inputs.seeds) {
          const rec = await runSingleTry(origin, outDir, part, modelSet, spec, step, seed, inputs, criteria, conceptUploads);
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

  // Write criteria.json ONLY after manifest identity verified (never corrupt recorded criteria on mismatch!)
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
    if (part !== 'page' && part !== 'set2') {
      await turn?.hold();
      await ensureFrozenConcepts(comfyOrigin, outDir, inputs, conceptUploads);
    }

    if (part === 'part1' || part === 'all') {
      part1 = await runPartSets(comfyOrigin, outDir, 'part1', ['baseline', 'set1'], inputs, criteria, judgments, conceptUploads);
    }
    if (part === 'part2' || part === 'all') {
      part2 = await runPartSets(comfyOrigin, outDir, 'part2', ['baseline', 'set1'], inputs, criteria, judgments, conceptUploads);
    }
    if (part === 'set2') {
      await turn?.hold();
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
        await writeFileAtomic(join(outDir, 'part1.json'), JSON.stringify(part1, null, 2));
      }
      if (part2.status !== 'not_run') {
        const re2 = evaluateStepGates('part2', part2.results, inputs, criteria, judgments);
        part2 = { part: 'part2', ...re2, results: part2.results };
        await writeFileAtomic(join(outDir, 'part2.json'), JSON.stringify(part2, null, 2));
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

async function embedThumbs(outDir: string, rec?: TryRecord): Promise<string> {
  if (!rec || rec.pictures < 1) return '<em>-</em>';
  const parts: string[] = [];
  for (let i = 0; i < rec.pictures; i++) {
    const imgPath = join(outDir, 'tries', rec.part, rec.modelSet, rec.caseId, rec.step, `${rec.seed}-${i}.png`);
    if (!existsSync(imgPath)) {
      parts.push('<em>missing</em>');
      continue;
    }
    const thumb = await sharp(imgPath).resize({ width: 180, height: 110, fit: 'inside' }).jpeg({ quality: 72 }).toBuffer();
    parts.push(`<img src="data:image/jpeg;base64,${thumb.toString('base64')}" alt="${escapeHtml(`${rec.caseId} ${rec.step} ${rec.modelSet} #${i}`)}" />`);
  }
  return parts.join(' ');
}

function formatNum(v: number | null | undefined, digits = 2): string {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : '-';
}

/** Generates a single self-contained private HTML comparison page in `outDir` with embedded thumbnails, metrics, opening comparison, and gates. */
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

    const openingHtml = gate.openingComparison
      ? `<p><strong>Paired openings (#785) whole-side counts:</strong> compact (46%x49%) = ${gate.openingComparison.compactWholeSideCount}/${gate.openingComparison.compactJudgedCount}, wide (55%x58%) = ${gate.openingComparison.wideWholeSideCount}/${gate.openingComparison.wideJudgedCount}, wide as good as compact = ${escapeHtml(String(gate.openingComparison.wideMatchesCompact ?? 'pending'))}</p>`
      : '';

    const edgeAccHtml = gate.reelEdgeCheckAccuracy
      ? `<p><strong>Reel-edge check vs human (for Slice 2b):</strong> ${gate.reelEdgeCheckAccuracy.agreed}/${gate.reelEdgeCheckAccuracy.totalJudged} agreed (${gate.reelEdgeCheckAccuracy.disagreed} disagreed)</p>`
      : '';

    const groups = new Map<string, Partial<Record<ModelSet, TryRecord>>>();
    for (const r of gate.results) {
      const k = `${r.caseId}:${r.step}:${r.seed}`;
      const g = groups.get(k) ?? {};
      g[r.modelSet] = r;
      groups.set(k, g);
    }

    const sideBySideRows = (await Promise.all([...groups.entries()].map(async ([key, g]) => {
      const [caseId, step, seedStr] = key.split(':');
      const [tBase, t1, t2] = await Promise.all([embedThumbs(outDir, g.baseline), embedThumbs(outDir, g.set1), embedThumbs(outDir, g.set2)]);
      const jBase = judgments.find(x => x.caseId === caseId && x.step === step && x.modelSet === 'baseline' && String(x.seed) === seedStr);
      const j1 = judgments.find(x => x.caseId === caseId && x.step === step && x.modelSet === 'set1' && String(x.seed) === seedStr);
      const m = g.set1?.metrics;
      const metricsStr = m
        ? `usable=${String(m.usable)}, targetDiff=${formatNum(m.targetChangeMean)}, outsideDiff=${formatNum(m.outsideMaskMeanDiff)}, reassembly=${formatNum(m.reassemblyDiff)}, reelArea=${String(m.reelAreaAccepted ?? '-')}, reelEdge=${String(m.reelEdgeBounded ?? '-')}, guideErr=${formatNum(m.guideMaxEdgeErrorPx, 1)}px, open=${formatNum(m.guideOpeningWidthShare)}x${formatNum(m.guideOpeningHeightShare)}, sec=${formatNum(g.set1?.seconds, 1)}, mem=${g.set1?.sampledPeakMemoryMb ?? '-'}MB`
        : g.set1?.error ?? '-';
      const verdictStr = [
        jBase ? `base:usable=${String(jBase.overallUsable)},edge=${String(jBase.humanReelEdgeBounded ?? '-')},sides=${String(jBase.bothSidePiecesWholeAndClear ?? '-')}` : 'base:pending',
        j1 ? `set1:usable=${String(j1.overallUsable)},edge=${String(j1.humanReelEdgeBounded ?? '-')},sides=${String(j1.bothSidePiecesWholeAndClear ?? '-')}${j1.logoSpellingNote && j1.logoSpellingNote !== 'n/a' ? `,logo=${j1.logoSpellingNote}` : ''}` : 'set1:pending',
      ].join(' | ');
      return `<tr>
        <td>${escapeHtml(caseTitles.get(caseId ?? '') ?? caseId ?? '')}</td>
        <td>${escapeHtml(step ?? '')}</td>
        <td>${escapeHtml(seedStr ?? '')}</td>
        <td>${tBase}</td>
        <td>${t1}</td>
        <td>${t2}</td>
        <td>${escapeHtml(metricsStr)}</td>
        <td>${escapeHtml(verdictStr)}</td>
      </tr>`;
    }))).join('\n');

    return `<section>
      <h2>${escapeHtml(title)} (Status: ${escapeHtml(gate.status)})</h2>
      <p>Set 2 triggered steps: ${escapeHtml(gate.set2TriggeredSteps.join(', ') || 'none')}</p>
      ${openingHtml}
      ${edgeAccHtml}
      <table>
        <thead><tr><th>Step</th><th>Baseline Usable</th><th>Set 1 Usable</th><th>Set 2 Usable</th><th>Gate</th><th>Proposed Set</th></tr></thead>
        <tbody>${gateRows}</tbody>
      </table>
      <table>
        <thead><tr><th>Case</th><th>Step</th><th>Seed</th><th>Baseline</th><th>Set 1</th><th>Set 2</th><th>Measures (Set 1)</th><th>Human Verdicts</th></tr></thead>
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
    img { max-width: 180px; max-height: 110px; display: inline-block; margin: 2px; border: 1px solid #444; }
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
    if (part === 'part1' || part === 'all') await preflightPartSets(values.comfy!, 'part1', ['baseline', 'set1'], inputs);
    if (part === 'part2' || part === 'all') await preflightPartSets(values.comfy!, 'part2', ['baseline', 'set1'], inputs);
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
