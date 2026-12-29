import { z } from 'zod';
import { contains, Dimensions, Id, Region, SymbolId } from '@slotbench/scene';
import { OperationInput, SymbolLook, validOperation, Workflow } from './operations.ts';

const nonEmptyText = z.string().trim().min(1).max(8192);
const stepName = z.string().trim().min(1).max(128);

export const GamePlanSymbol = z.strictObject({
  id: SymbolId,
  name: nonEmptyText,
});
export type GamePlanSymbol = z.infer<typeof GamePlanSymbol>;

export const GameIdea = z.string().max(2000).refine(value => value.trim().length > 0, 'Enter an idea');

export const GamePlan = z.strictObject({
  placeAndMood: nonEmptyText,
  artStyle: nonEmptyText.optional(),
  colors: nonEmptyText.optional(),
  title: nonEmptyText,
  host: nonEmptyText.optional(),
  sidePiece: nonEmptyText.optional(),
  frame: nonEmptyText.optional(),
  grid: z.strictObject({
    columns: z.int().min(1).max(12),
    rows: z.int().min(1).max(12),
  }),
  windows: z.enum(['single', 'cells', 'columns']),
  bonusLook: z.boolean(),
  symbols: z.array(GamePlanSymbol).min(1).max(64),
  conceptSymbols: z.array(SymbolId).min(1).max(6).optional(),
  idea: GameIdea.optional(),
}).refine(
  ({ symbols }) => new Set(symbols.map(s => s.id)).size === symbols.length,
  'Symbol ids must be unique',
).refine(
  ({ symbols, conceptSymbols }) => {
    if (!conceptSymbols) return true;
    if (new Set(conceptSymbols).size !== conceptSymbols.length) return false;
    const known = new Set(symbols.map(s => s.id));
    return conceptSymbols.every(id => known.has(id));
  },
  'Concept symbols must be unique ids from symbols',
);
export type GamePlan = z.infer<typeof GamePlan>;

export const StepArea = z.strictObject({
  id: Id,
  name: nonEmptyText,
  kind: z.string().trim().min(1).max(64).optional(),
  region: Region,
});
export type StepArea = z.infer<typeof StepArea>;

export const StepJob = z.strictObject({
  kind: z.literal('step'),
  step: stepName,
  firstJobId: Id.optional(),
  workflow: Workflow,
  operation: OperationInput.shape.operation,
  count: z.union([z.literal(1), z.literal(3)]).default(3),
  plan: GamePlan.optional(),
  areas: z.array(StepArea).min(1).optional(),
  look: SymbolLook.optional(),
  settingsVersion: z.string().min(1).optional(),
}).refine(({ operation }) => validOperation(operation), 'Operation lies outside the source')
  .refine(({ operation, areas }) => !areas || !('dimensions' in operation)
    || areas.every(area => contains(operation.dimensions, area.region)),
  'Area lies outside the source')
  .refine(({ step, workflow, operation, count, plan, look, settingsVersion }) => {
    if (operation.kind === 'symbolSheet' || operation.kind === 'enlargeBoard') {
      if (!plan) return false;
      const expectedIds = plan.conceptSymbols ?? plan.symbols.slice(0, 6).map(s => s.id);
      if (expectedIds.length !== 6 || new Set(expectedIds).size !== 6) return false;
      const byId = new Map(plan.symbols.map(s => [s.id, s.name]));
      const expectedNames = expectedIds.map(id => byId.get(id)).filter((n): n is string => n !== undefined);
      if (expectedNames.length !== 6 || new Set(expectedNames.map(n => n.trim().toLowerCase())).size !== 6) return false;

      if (operation.kind === 'symbolSheet') {
        return workflow.id === 'flux-symbol-sheet' && workflow.version === 'v1'
          && count === 3
          && operation.outputDimensions.width === 1152
          && operation.outputDimensions.height === 672
          && operation.symbolNames.length === 6
          && operation.symbolNames.every((name, idx) => name === expectedNames[idx]);
      }
      return workflow.id === 'ultrasharp-board' && workflow.version === 'v1'
        && count === 1
        && operation.grid.columns === plan.grid.columns
        && operation.grid.rows === plan.grid.rows;
    }
    if (operation.kind === 'concept') {
      const { width, height } = operation.dimensions;
      const withinBounds = workflow.id === 'flux-concept'
        && count === 3
        && width <= 2048 && height <= 2048 && width * height <= 1_572_864;
      const isNamedConcept = step === 'symbol-concept' || look !== undefined || settingsVersion !== undefined;
      return isNamedConcept
        ? withinBounds && width % 16 === 0 && height % 16 === 0
        : withinBounds;
    }
    return count === 3;
  }, 'Invalid workflow, count, dimensions, or plan binding for step operation');
export type StepJob = z.infer<typeof StepJob>;

export const PlaceDiagnostic = z.strictObject({
  index: z.int().nonnegative(),
  row: z.int().nonnegative(),
  column: z.int().nonnegative(),
  status: z.enum(['usable', 'empty', 'multipart', 'tile']),
});
export type PlaceDiagnostic = z.infer<typeof PlaceDiagnostic>;

export const TryMeasures = z.strictObject({
  outsideChange: z.number().min(0).optional(),
  hardlyChanged: z.boolean().optional(),
  gridDistance: z.number().min(0).optional(),
  openingSize: Dimensions.optional(),
  windowOpenShare: z.strictObject({
    width: z.number().min(0).max(1),
    height: z.number().min(0).max(1),
  }).optional(),
  symbolCount: z.int().nonnegative().optional(),
  usablePlaces: z.int().nonnegative().optional(),
  settingsVersion: z.string().min(1).optional(),
  limitsReached: z.array(z.string().min(1)).optional(),
  places: z.array(PlaceDiagnostic).optional(),
});
export type TryMeasures = z.infer<typeof TryMeasures>;

export const TryEntry = z.discriminatedUnion('status', [
  z.strictObject({
    index: z.int().min(1),
    status: z.literal('ready'),
    variantId: Id,
    seed: z.int().nonnegative(),
    measures: TryMeasures,
    remadeReason: z.string().trim().min(1).optional(),
  }),
  z.strictObject({
    index: z.int().min(1),
    status: z.literal('failed'),
    seed: z.int().nonnegative(),
    reason: z.string().trim().min(1),
    variantId: Id.optional(),
    remadeReason: z.string().trim().min(1).optional(),
    places: z.array(PlaceDiagnostic).optional(),
  }),
]);
export type TryEntry = z.infer<typeof TryEntry>;

export const SymbolPickArtifact = z.strictObject({
  jobId: Id,
  variantId: Id,
  pieceIndex: z.int().nonnegative(),
  finishedId: Id,
  shadowId: Id,
});
export type SymbolPickArtifact = z.infer<typeof SymbolPickArtifact>;

export const PickChoice = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('try'),
    jobId: Id,
    variantId: Id,
    symbols: z.record(SymbolId, SymbolPickArtifact).optional(),
  }),
  z.strictObject({ kind: z.literal('keep') }),
]);
export type PickChoice = z.infer<typeof PickChoice>;

export const TryPick = z.strictObject({
  requestId: Id.max(128),
  choice: PickChoice,
  replaces: PickChoice.nullable(),
  replacesRequestId: Id.max(128).optional(),
  pickedAt: z.iso.datetime(),
});
export type TryPick = z.infer<typeof TryPick>;

export const PickTryInput = z.strictObject({
  requestId: Id.max(128),
  choice: PickChoice,
  replaces: PickChoice.nullable(),
  replacesRequestId: Id.max(128).nullable().optional(),
});
export type PickTryInput = z.infer<typeof PickTryInput>;

export const MoreTriesInput = z.strictObject({
  requestId: Id.max(128),
});
export type MoreTriesInput = z.infer<typeof MoreTriesInput>;

export const TriesResult = z.strictObject({
  kind: z.literal('tries'),
  step: stepName,
  firstJobId: Id,
  tries: z.array(TryEntry),
  pick: TryPick.optional(),
});
export type TriesResult = z.infer<typeof TriesResult>;

export const PieceEffectSource = z.strictObject({
  elementId: Id,
  variantId: Id,
  stepJobId: Id.optional(),
});
export type PieceEffectSource = z.infer<typeof PieceEffectSource>;

export const PieceSource = z.strictObject({
  elementId: Id,
  variantId: Id,
  stepJobId: Id,
  shadow: PieceEffectSource.optional(),
  light: PieceEffectSource.optional(),
});
export type PieceSource = z.infer<typeof PieceSource>;

export class WholeGameDisabled extends Error {}
