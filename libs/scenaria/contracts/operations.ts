import { z } from 'zod';
import { contains, CropTransform, Dimensions, Id, Point, Region } from './geometry.ts';

export const JobState = z.enum([
  'queued', 'waiting', 'running', 'paused', 'interrupted', 'blocked', 'failed', 'cancelled', 'completed',
]);
export type JobState = z.infer<typeof JobState>;

export const EventEnvelope = z.strictObject({
  projectId: Id,
  sequence: z.int().positive(),
  event: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('job'), jobId: Id, state: JobState, progress: z.number().min(0).max(1) }),
    z.strictObject({ type: z.literal('revision'), sceneId: Id, revisionId: Id }),
  ]),
});
export type EventEnvelope = z.infer<typeof EventEnvelope>;

const prompt = z.string().regex(/\S/);
// JSON serializes -0 as 0. Correlate against the same value on the wire.
const seed = z.int().nonnegative().transform(value => value === 0 ? 0 : value);
const source = { sourceId: Id, dimensions: Dimensions };
const mark = z.strictObject({
  mode: z.enum(['keep', 'remove']),
  radius: z.number().positive(),
  points: z.array(Point).min(1),
});

// A drawn shape change. All coordinates are pixels of the prop's source picture.
// Strokes are already simplified, so a few hundred points draw a long one.
const stroke = { size: z.int().min(3).max(30), points: z.array(Point).min(1).max(512) };
export const ShapeOp = z.discriminatedUnion('tool', [
  z.strictObject({ tool: z.literal('brush'), color: z.string().regex(/^#[0-9a-f]{6}$/), ...stroke }),
  z.strictObject({ tool: z.literal('erase'), ...stroke }),
  // The part keeps its center and grows to `width`. It never narrows.
  z.strictObject({ tool: z.literal('stretch'), box: Region, width: z.int().positive() }),
]);
export type ShapeOp = z.infer<typeof ShapeOp>;

/** Where a stretched part starts after it has grown around its center. */
export function stretchLeft(box: Region, width: number) {
  return box.x - Math.floor((width - box.width) / 2);
}

/** The pixel work one drawing may ask of the browser and the worker. */
export const drawingBudget = 16_000_000;

/**
 * About how many pixels a change visits when it is drawn. A stroke is curved
 * in steps of 2.5 pixels, and each step covers a square around the brush.
 */
export function opWork(op: ShapeOp) {
  if (op.tool === 'stretch') return op.width * op.box.height;
  const { points, size } = op;
  let work = (size + 8) ** 2;
  for (let i = 1; i < points.length; i++) {
    const dx = Math.abs(points[i]!.x - points[i - 1]!.x), dy = Math.abs(points[i]!.y - points[i - 1]!.y);
    // Two points are joined by one straight run. More are curved.
    work += points.length < 3 ? (dx + size + 8) * (dy + size + 8)
      : Math.max(2, Math.ceil(Math.hypot(dx, dy) / 2.5)) * (size + 8) ** 2;
  }
  return work;
}

export function drawingWork(ops: readonly ShapeOp[]) {
  let work = 0;
  for (const op of ops) work += opWork(op);
  return work;
}

export const ShapeDrawing = z.strictObject({ room: Region, ops: z.array(ShapeOp).min(1).max(64) })
  .refine(({ room, ops }) => {
    const right = room.x + room.width, bottom = room.y + room.height;
    return ops.reduce((count, op) => count + ('points' in op ? op.points.length : 0), 0) <= 4096
      && drawingWork(ops) <= drawingBudget
      && ops.every(op => {
        if (op.tool !== 'stretch') {
          return op.points.every(({ x, y }) => x >= room.x && x <= right && y >= room.y && y <= bottom);
        }
        const { box, width } = op;
        const left = stretchLeft(box, width);
        return box.width >= 4 && box.height >= 4 && width >= box.width
          && box.x >= room.x && box.y >= room.y && box.x + box.width <= right && box.y + box.height <= bottom
          && left >= room.x && left + width <= right;
      });
  }, 'Drawing lies outside its room');
export type ShapeDrawing = z.infer<typeof ShapeDrawing>;

export const Workflow = z.strictObject({ id: Id, version: Id });
export type Workflow = z.infer<typeof Workflow>;

const lookText = z.string().trim().min(1, 'Required').max(240);
export const SymbolLook = z.strictObject({
  style: lookText,
  line: lookText.refine(
    value => value.toLowerCase() !== 'none',
    'Line must be a descriptive phrase (for example "no outline around any symbol"), not bare "none"',
  ),
  form: lookText,
  material: lookText,
  light: lookText,
});
export type SymbolLook = z.infer<typeof SymbolLook>;

export const DEFAULT_SYMBOL_BOARD_OPENING = Object.freeze({
  x: 312, y: 166, width: 528, height: 328,
} as const);

export function regionContains(outer: Region, inner: Region): boolean {
  return inner.x >= outer.x
    && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width
    && inner.y + inner.height <= outer.y + outer.height;
}

export function formatSymbolSheetPrompt(input: {
  symbolNames: readonly string[];
  look: SymbolLook;
  boardState: 'with_symbols' | 'empty_reels';
  hasFigure?: boolean;
}): string {
  if (input.symbolNames.length !== 6) {
    throw new RangeError('Expected exactly 6 symbol names for a symbol sheet');
  }
  const look = SymbolLook.parse(input.look);
  const hasFigure = input.hasFigure ?? true;
  const follow = input.boardState === 'with_symbols'
    ? (hasFigure ? 'the symbols and the character' : 'the symbols and the frame')
    : (hasFigure ? 'the character' : 'the frame');

  return `A sheet of six large game symbols in two rows of three on a plain flat dark ground, evenly spaced and not touching: ${input.symbolNames.join(', ')}. `
    + `Draw them in exactly the same ${look.style} as ${follow} in this picture: ${look.form}, ${look.material}, ${look.light}, and ${look.line}. `
    + 'Each symbol is large and complete. No frame, no board, no scenery, no text.';
}

const ConceptLayerOperation = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('removeForeground'), ...source, prompt }),
  z.strictObject({ kind: z.literal('removeFrame'), ...source, prompt }),
  z.strictObject({ kind: z.literal('splitImage'), ...source, prompt }),
]);
export type ConceptLayerOperation = z.infer<typeof ConceptLayerOperation>;

export function isConceptLayerOperation<T extends { kind: string }>(operation: T): operation is T & ConceptLayerOperation {
  return operation.kind === 'removeForeground' || operation.kind === 'removeFrame' || operation.kind === 'splitImage';
}

export const InpaintOperation = z.strictObject({ kind: z.literal('inpaint'), ...source, regions: z.array(Region).min(1), prompt });

const Operation = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('concept'), prompt, dimensions: Dimensions,
    instructions: z.string().optional(), references: z.array(Id),
  }),
  z.strictObject({ kind: z.literal('extract'), ...source, region: Region }),
  // The source is a picture with its foreground removed. The result is the reel mask, as gray.
  z.strictObject({ kind: z.literal('reelArea'), ...source }),
  ...ConceptLayerOperation.options,
  InpaintOperation,
  z.strictObject({ kind: z.literal('refine'), ...source, maskId: Id, marks: z.array(mark).min(1) }),
  z.strictObject({ kind: z.literal('regenerate'), ...source, region: Region, prompt,
    drawing: ShapeDrawing.exactOptional() }),
  z.strictObject({
    kind: z.literal('symbolSheet'),
    ...source,
    referenceRegion: Region.optional(),
    boardOpening: Region.optional(),
    outputDimensions: Dimensions,
    promptVersion: z.string().trim().min(1).regex(/^v\d+(-historical)?$/).default('v1'),
    prompt,
    look: SymbolLook,
    symbolNames: z.array(z.string().trim().min(1).max(240)).length(6),
    boardState: z.enum(['with_symbols', 'empty_reels']),
    hasFigure: z.boolean().default(true),
  }),
  z.strictObject({
    kind: z.literal('enlargeBoard'),
    ...source,
    region: Region,
    outputDimensions: Dimensions,
    grid: z.strictObject({ columns: z.int().min(1).max(12), rows: z.int().min(1).max(12) }),
    finishMode: z.enum(['matched', 'none']).default('matched'),
  }),
]);

export function isSymbolStageOperation<T extends { kind: string }>(
  operation: T,
): operation is T & { kind: 'symbolSheet' | 'enlargeBoard' } {
  return operation.kind === 'symbolSheet' || operation.kind === 'enlargeBoard';
}

export function validOperation(operation: z.infer<typeof Operation>): boolean {
  const { dimensions } = operation;
  switch (operation.kind) {
    case 'concept':
    case 'reelArea':
    case 'removeForeground':
    case 'removeFrame':
    case 'splitImage': return true;
    case 'extract': return contains(dimensions, operation.region);
    // A drawing's room is the region that is painted again.
    case 'regenerate': return contains(dimensions, operation.region) && (!operation.drawing
      || (['x', 'y', 'width', 'height'] as const).every(key => operation.drawing!.room[key] === operation.region[key]));
    case 'inpaint': return operation.regions.every(region => contains(dimensions, region));
    case 'refine': return operation.marks.every(stroke => stroke.points.every(({ x, y }) =>
      x >= 0 && x < dimensions.width && y >= 0 && y < dimensions.height));
    case 'symbolSheet':
      return dimensions.width <= 2048
        && dimensions.height <= 2048
        && dimensions.width * dimensions.height <= 1_572_864
        && dimensions.width % 16 === 0
        && dimensions.height % 16 === 0
        && (operation.boardState === 'with_symbols' || operation.referenceRegion === undefined)
        && (!operation.referenceRegion || contains(dimensions, operation.referenceRegion))
        && (!operation.boardOpening || contains(dimensions, operation.boardOpening))
        && (!operation.referenceRegion || regionContains(operation.referenceRegion, operation.boardOpening ?? DEFAULT_SYMBOL_BOARD_OPENING))
        && new Set(operation.symbolNames.map(n => n.trim().toLowerCase())).size === 6
        && (operation.promptVersion !== 'v1' || operation.prompt === formatSymbolSheetPrompt(operation))
        && operation.outputDimensions.width <= 2048
        && operation.outputDimensions.height <= 2048
        && operation.outputDimensions.width * operation.outputDimensions.height <= 1_572_864
        && operation.outputDimensions.width % 16 === 0
        && operation.outputDimensions.height % 16 === 0;
    case 'enlargeBoard':
      return dimensions.width <= 2048
        && dimensions.height <= 2048
        && dimensions.width * dimensions.height <= 1_572_864
        && dimensions.width % 16 === 0
        && dimensions.height % 16 === 0
        && contains(dimensions, operation.region)
        && operation.outputDimensions.width === operation.region.width * 4
        && operation.outputDimensions.height === operation.region.height * 4
        && operation.outputDimensions.width <= 3072
        && operation.outputDimensions.height <= 2048;
  }
}

export const OperationInput = z.strictObject({
  requestId: Id,
  workflow: Workflow,
  seed: seed.optional(),
  operation: Operation,
}).refine(({ operation, seed }) => !isConceptLayerOperation(operation) || seed !== undefined,
  { path: ['seed'], message: 'Provide a seed for the concept layer stage' })
  .refine(({ operation }) => validOperation(operation), 'Operation lies outside the source')
  .refine(({ operation }) => operation.kind !== 'symbolSheet' || /^v\d+$/.test(operation.promptVersion),
    'Unsupported prompt version for executable operation');
export type OperationInput = z.infer<typeof OperationInput>;

const identity = {
  requestId: Id,
  dimensions: Dimensions,
  workflow: Workflow,
  provider: Id,
  model: z.string().min(1),
};

export const GenerationProvenance = z.strictObject({
  ...identity,
  seed,
  prompt,
  instructions: z.string().optional(),
  references: z.array(Id),
  settings: z.record(z.string().min(1), z.json()),
});
export type GenerationProvenance = z.infer<typeof GenerationProvenance>;

// Provider-native PNG may be a coverage map or a larger sampling raster.
// It is distinct from the concept PNG, whose dimensions match the result.
const bytes = z.instanceof(Uint8Array);
export const LayerEvidence = z.strictObject({
  operation: OperationInput.shape.operation.refine(operation => operation.kind !== 'concept'),
  original: bytes,
  unmasked: bytes.optional(),
  // The layered model saves the composite first, followed by three layers back to front.
  additionalPictures: z.tuple([
    z.strictObject({ png: bytes, rgba: bytes }),
    z.strictObject({ png: bytes, rgba: bytes }),
    z.strictObject({ png: bytes, rgba: bytes }),
  ]).optional(),
  processing: Id,
  seed: seed.optional(),
  settings: z.record(z.string().min(1), z.json()).optional(),
  render: Dimensions.optional(),
  segmenter: Id.optional(),
  opening: Region.optional(),
  lighting: Id.optional(),
  lightingClearance: z.enum(['tight', 'clear']).optional(),
  variant: z.strictObject({
    crop: CropTransform,
    unmasked: bytes,
    alpha: bytes,
    effects: z.strictObject({ shadow: bytes, glow: bytes }).optional(),
  }).optional(),
});
export type LayerEvidence = z.infer<typeof LayerEvidence>;

// Validate the header at the shared boundary. The provider decodes the full PNG.
const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
function pngAtSize(png: Uint8Array, dimensions: Dimensions) {
  if (png.byteLength < 33 || !pngSignature.every((byte, i) => png[i] === byte)) return false;
  const header = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return header.getUint32(12) === 0x49484452 // IHDR
    && header.getUint32(16) === dimensions.width && header.getUint32(20) === dimensions.height;
}

export const OperationResult = z.strictObject({
  ...identity,
  rgba: z.instanceof(Uint8Array),
  layer: LayerEvidence.optional(),
  provenance: GenerationProvenance.optional(),
  png: z.instanceof(Uint8Array).optional(),
}).refine(({ rgba, dimensions }) => rgba.length === dimensions.width * dimensions.height * 4,
  'Expected four bytes per pixel')
  .refine(({ layer, dimensions, rgba, png }) => {
    if (!layer) return true;
    if (png || layer.original.length === 0) return false;
    const { operation, variant, opening, additionalPictures } = layer;
    const source = operation.dimensions;
    if ('prompt' in operation && (layer.seed === undefined || !layer.settings)) return false;
    if (isConceptLayerOperation(operation)) {
      if (variant || opening || !pngAtSize(layer.original, dimensions)) return false;
      if (operation.kind === 'splitImage') {
        return additionalPictures?.every(picture => picture.rgba.length === rgba.length && pngAtSize(picture.png, dimensions)) ?? false;
      }
      return !additionalPictures && source.width === dimensions.width && source.height === dimensions.height;
    }
    if (operation.kind === 'symbolSheet' || operation.kind === 'enlargeBoard') {
      return !variant && !opening && !additionalPictures
        && pngAtSize(layer.original, dimensions)
        && (!layer.unmasked || pngAtSize(layer.unmasked, dimensions))
        && operation.outputDimensions.width === dimensions.width
        && operation.outputDimensions.height === dimensions.height;
    }
    if (additionalPictures) return false;
    // A whole-picture mask: no crop, no sprites.
    if (operation.kind === 'reelArea') {
      return !variant && !opening && layer.seed !== undefined && !!layer.settings
        && source.width === dimensions.width && source.height === dimensions.height;
    }
    if (operation.kind === 'inpaint') {
      return !variant && !opening && source.width === dimensions.width && source.height === dimensions.height;
    }
    if (!variant) return false;
    const { crop, effects } = variant;
    if ('region' in operation && (operation.region.x !== crop.region.x || operation.region.y !== crop.region.y
      || operation.region.width !== crop.region.width || operation.region.height !== crop.region.height)) return false;
    return crop.source.width === source.width && crop.source.height === source.height
      && crop.output.width === dimensions.width && crop.output.height === dimensions.height
      && variant.unmasked.length === rgba.length && variant.alpha.length * 4 === rgba.length
      && (opening ? !effects && layer.lighting === undefined && layer.lightingClearance === undefined
        && opening.x >= crop.region.x && opening.y >= crop.region.y
        && contains(crop.region, { ...opening, x: opening.x - crop.region.x, y: opening.y - crop.region.y })
        : !!layer.lighting && layer.lightingClearance !== undefined
          && effects?.shadow.length === rgba.length && effects.glow.length === rgba.length);
  }, 'Layer evidence mismatch')
  .refine(({ png, provenance, requestId, dimensions, workflow, provider, model }) => {
    if (!png || !provenance) return !png && !provenance;
    return pngAtSize(png, dimensions)
      && provenance.requestId === requestId && provenance.provider === provider && provenance.model === model
      && provenance.workflow.id === workflow.id && provenance.workflow.version === workflow.version
      && provenance.dimensions.width === dimensions.width && provenance.dimensions.height === dimensions.height;
  }, 'Operation evidence mismatch');
export type OperationResult = z.infer<typeof OperationResult>;

export type ProbeResult = 'ready' | 'offline' | 'unknown_workflow' | 'missing_dependency';
export interface WorkflowDependencies {
  status: ProbeResult;
  missingFiles: readonly string[];
}

export const OperationSteps = z.strictObject({ step: z.int().nonnegative(), total: z.int().positive() })
  .refine(({ step, total }) => step <= total);
export type OperationSteps = z.infer<typeof OperationSteps>;
export type ReportOperationSteps = (steps: OperationSteps | null) => void;

export interface ImageOperations {
  probe?(workflow: Workflow, signal?: AbortSignal): Promise<ProbeResult>;
  dependencies?(workflow: Workflow, signal?: AbortSignal): Promise<WorkflowDependencies>;
  available(this: void, workflow: Workflow): Promise<boolean>;
  run(this: void, input: OperationInput, signal: AbortSignal, report?: ReportOperationSteps): Promise<OperationResult>;
}
