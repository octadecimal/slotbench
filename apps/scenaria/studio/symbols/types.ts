import { z } from 'zod';
import {
  JobState, JobView, Region, SymbolLook, TryEntry, TryPick,
  type BuiltScene, type Dimensions, type GamePlan, type SceneSymbol, type VariantRef,
} from '../../../../libs/scenaria/contracts/index.ts';
import { request } from '../home/http.ts';

export const OUTLINE_OPTIONS = ['None', 'Thin and dark', 'Bold and dark', 'Colored'] as const;
export const FORM_OPTIONS = ['Flat', 'A little rounded', 'Round and full'] as const;

export function outlineOptionToLookLine(option: string): string {
  return option === 'None' ? 'no outline around any symbol' : option;
}

export function lookLineToOutlineOption(line: string): (typeof OUTLINE_OPTIONS)[number] {
  const lower = line.toLowerCase();
  if (lower.includes('no outline') || lower === 'none') return 'None';
  if (lower.includes('thin')) return 'Thin and dark';
  if (lower.includes('color')) return 'Colored';
  return 'Bold and dark';
}

export const StepTryPieceSchema = z.strictObject({
  index: z.int().nonnegative(),
  rawId: z.string(),
  finishedId: z.string(),
  shadowId: z.string(),
  dimensions: z.strictObject({ width: z.int().positive(), height: z.int().positive() }),
  region: Region,
  touchesEdge: z.boolean().optional(),
});
export type StepTryPiece = z.infer<typeof StepTryPieceSchema>;

export const StepTryDetailsSchema = z.strictObject({
  pieces: z.array(StepTryPieceSchema).optional(),
  look: SymbolLook.optional(),
  symbolNames: z.array(z.string()).optional(),
  countStatus: z.string().optional(),
  warning: z.string().optional(),
});

export const StepSummarySchema = z.strictObject({
  firstJobId: z.string(),
  step: z.string(),
  pick: TryPick.nullable(),
  plan: z.unknown().optional(),
  look: SymbolLook.optional(),
  areas: z.unknown().optional(),
  jobs: z.array(z.strictObject({
    id: z.string(),
    requestId: z.string(),
    state: JobState,
    progress: z.number(),
    attempt: z.int(),
    pauseRequested: z.boolean(),
    warning: z.string().nullable(),
    tries: z.array(TryEntry),
    details: z.record(z.string(), StepTryDetailsSchema).optional(),
  })),
});
export type StepSummaryView = z.infer<typeof StepSummarySchema>;

export const StepsListSchema = z.strictObject({
  projectId: z.string(),
  steps: z.array(StepSummarySchema),
});

export const PlanStatusSchema = z.strictObject({
  subscription: z.strictObject({ enabled: z.boolean(), installed: z.boolean(), model: z.string() }),
  openrouter: z.strictObject({ hasKey: z.boolean(), model: z.string(), estimatedCostUsd: z.number() }),
});
export type PlanStatus = z.infer<typeof PlanStatusSchema>;

export const SymbolPlanReplySchema = z.strictObject({
  mode: z.enum(['look', 'suggest', 'check']),
  usedImage: z.boolean(),
  look: z.strictObject({
    style: z.string(),
    line: z.enum(OUTLINE_OPTIONS),
    form: z.enum(FORM_OPTIONS),
    material: z.string(),
    light: z.string(),
  }).optional(),
  symbols: z.array(z.strictObject({
    id: z.string(),
    name: z.string(),
    shape: z.string().optional(),
  })).optional(),
  notes: z.array(z.strictObject({
    id: z.string(),
    why: z.string().optional(),
    better: z.string().optional(),
    proposedShape: z.string().optional(),
  })).optional(),
});
export type SymbolPlanReplyView = z.infer<typeof SymbolPlanReplySchema>;

export async function readJson<T>(path: string, schema: z.ZodType<T>, signal: AbortSignal, csrf?: string, body?: unknown): Promise<T> {
  const res = await request(path, signal, csrf, body);
  return schema.parse(await res.json());
}

export async function fetchPlanStatus(signal: AbortSignal): Promise<PlanStatus> {
  return readJson('/plan-idea', PlanStatusSchema, signal);
}

export async function postSymbolPlan(
  projectId: string,
  csrf: string,
  body: unknown,
  signal: AbortSignal,
): Promise<SymbolPlanReplyView> {
  return readJson(`/projects/${projectId}/symbols/plan`, SymbolPlanReplySchema, signal, csrf, body);
}

export async function fetchSteps(projectId: string, signal: AbortSignal): Promise<StepSummaryView[]> {
  const data = await readJson(`/projects/${projectId}/tries`, StepsListSchema, signal);
  return data.steps;
}

export async function startSymbolSheetJob(
  projectId: string,
  csrf: string,
  body: {
    requestId: string;
    sourceId: string;
    plan: GamePlan;
    look: SymbolLook;
    boardState: 'empty_reels' | 'with_symbols';
    hasFigure: boolean;
    boardOpening?: Region;
  },
  signal: AbortSignal,
) {
  return readJson(`/projects/${projectId}/tries/symbol-sheet`, JobView, signal, csrf, body);
}

export async function requestMoreSheetTries(
  projectId: string,
  jobId: string,
  csrf: string,
  requestId: string,
  signal: AbortSignal,
) {
  return readJson(`/projects/${projectId}/tries/${jobId}/more`, JobView, signal, csrf, { requestId });
}

export async function retryFailedSetTry(
  projectId: string,
  jobId: string,
  csrf: string,
  body: { requestId: string; tryIndex: number },
  signal: AbortSignal,
) {
  return readJson(`/projects/${projectId}/tries/${jobId}/retry-set`, JobView, signal, csrf, body);
}

export function parseRetrySetTarget(requestId: string): { targetJobId: string; tryIndex: number } | undefined {
  if (!requestId.startsWith('retrySet__')) return undefined;
  const parts = requestId.slice('retrySet__'.length).split('__');
  if (parts.length !== 3) return undefined;
  const tryIndex = Number(parts[1]);
  if (!parts[0] || !Number.isInteger(tryIndex) || tryIndex < 1 || tryIndex > 3) return undefined;
  return { targetJobId: parts[0], tryIndex };
}

export async function pickStepSymbolTry(
  projectId: string,
  firstJobId: string,
  csrf: string,
  body: {
    requestId: string;
    choice: { kind: 'try'; jobId: string; variantId: string; symbols?: Record<string, { jobId: string; variantId: string; pieceIndex: number; finishedId: string; shadowId: string }> };
    replaces: null | { kind: 'try'; jobId: string; variantId: string };
    replacesRequestId?: string;
  },
  signal: AbortSignal,
) {
  return readJson(`/projects/${projectId}/tries/${firstJobId}/pick`, JobView, signal, csrf, body);
}

export interface SetSymbolCandidate {
  symbolId: string;
  name: string;
  jobId: string;
  variantId: string;
  pieceIndex: number;
  finishedId: string;
  shadowId: string;
  dimensions: Dimensions;
}

export function buildVariantsForCandidates(
  candidates: readonly SetSymbolCandidate[],
): VariantRef[] {
  const variants: VariantRef[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    if (!seen.has(c.finishedId)) {
      seen.add(c.finishedId);
      variants.push({
        id: c.finishedId,
        assetId: c.finishedId,
        sourceId: c.finishedId,
        pivot: { x: c.dimensions.width / 2, y: c.dimensions.height / 2 },
        crop: { source: c.dimensions, output: c.dimensions, region: { x: 0, y: 0, ...c.dimensions } },
      });
    }
    if (!seen.has(c.shadowId)) {
      seen.add(c.shadowId);
      variants.push({
        id: c.shadowId,
        assetId: c.shadowId,
        sourceId: c.shadowId,
        pivot: { x: c.dimensions.width / 2, y: c.dimensions.height / 2 },
        crop: { source: c.dimensions, output: c.dimensions, region: { x: 0, y: 0, ...c.dimensions } },
      });
    }
  }
  return variants;
}

export function buildSceneSymbolsAndGrid(
  scene: BuiltScene,
  orderedIds: readonly string[],
  picks: ReadonlyMap<string, SetSymbolCandidate>,
): { symbols: SceneSymbol[]; gridSymbols: string[]; variants: VariantRef[] } {
  const existingById = new Map((scene.symbols ?? []).map(s => [s.id, s]));
  const pickedList = [...picks.values()];
  const symbols: SceneSymbol[] = [];
  const activeIds: string[] = [];

  for (const id of orderedIds) {
    const picked = picks.get(id);
    if (picked) {
      // The material is about what the symbol shows, which a new picture of it keeps.
      const material = existingById.get(id)?.material;
      symbols.push({
        ...(material && { material }),
        id: picked.symbolId,
        name: picked.name,
        assetId: picked.finishedId,
        variantId: picked.finishedId,
        shadow: { assetId: picked.shadowId, variantId: picked.shadowId },
      });
      activeIds.push(picked.symbolId);
    } else {
      const existing = existingById.get(id);
      if (existing) {
        symbols.push(existing);
        activeIds.push(existing.id);
      }
    }
  }

  const BUILTIN_STANDINS = new Set(['sun', 'moon', 'star']);
  const symbolIdSet = new Set(symbols.map(s => s.id));
  const fallbackPool = activeIds.length > 0 ? activeIds : scene.grid.symbols;
  const totalCells = scene.grid.columns * scene.grid.rows;
  const gridSymbols = Array.from({ length: totalCells }, (_, i) => {
    const current = scene.grid.symbols[i];
    if (current && symbolIdSet.has(current)) return current;
    const slotId = orderedIds.length > 0 ? orderedIds[i % orderedIds.length] : undefined;
    if (slotId && symbolIdSet.has(slotId)) return slotId;
    if (current && BUILTIN_STANDINS.has(current)) return current;
    return fallbackPool[i % fallbackPool.length] ?? 'sun';
  });

  return {
    symbols,
    gridSymbols,
    variants: buildVariantsForCandidates(pickedList),
  };
}

export function applyPreviewSymbols(
  scene: BuiltScene,
  orderedIds: readonly string[],
  picks: ReadonlyMap<string, SetSymbolCandidate>,
): BuiltScene {
  if (picks.size === 0) return scene;
  const { symbols, gridSymbols, variants } = buildSceneSymbolsAndGrid(scene, orderedIds, picks);
  const oldSymbolAssets = new Set(
    (scene.symbols ?? []).flatMap(s => [s.assetId, ...(s.shadow ? [s.shadow.assetId] : [])]),
  );
  const newSymbolAssets = new Set(
    symbols.flatMap(s => [s.assetId, ...(s.shadow ? [s.shadow.assetId] : [])]),
  );
  const keptVariants = scene.variants.filter(
    v => !oldSymbolAssets.has(v.assetId) || newSymbolAssets.has(v.assetId),
  );
  const keptIds = new Set(keptVariants.map(v => v.id));
  return {
    ...scene,
    variants: [...keptVariants, ...variants.filter(v => !keptIds.has(v.id))],
    symbols,
    grid: { ...scene.grid, symbols: gridSymbols },
  };
}
