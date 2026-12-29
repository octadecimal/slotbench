// What a build saves about a split. Browser and server both read it.
import { z } from 'zod';
import { Id } from '../contracts/geometry.ts';
import type { ApprovedBreakdown } from '../contracts/scene.ts';

export const SplitMethod = z.enum(['combined', 'one-pass', 'step-by-step']);
export type SplitMethod = z.infer<typeof SplitMethod>;

export const splitMethodText: Readonly<Record<SplitMethod, { name: string; description: string }>> = {
  combined: { name: 'Combined',
    description: 'Splits the whole picture at once, then takes off what was left behind.' },
  'one-pass': { name: 'One pass',
    description: 'Splits the whole picture at once. Edges are cleanest when a layer moves, but the frame often stays in the background.' },
  'step-by-step': { name: 'Step by step',
    description: 'Takes off the objects one at a time, then the frame. Best at clearing objects away, but edges look rougher when a layer moves.' },
};

/** Whether a method's models are there. It is read each time the choice opens, and never saved. */
export const MethodStatus = z.discriminatedUnion('status', [
  // Unknown when ComfyUI doesn't answer. The build then waits for it.
  z.strictObject({ method: SplitMethod, status: z.enum(['ready', 'unknown']) }),
  z.strictObject({ method: SplitMethod, status: z.literal('missing'), reason: z.string() }),
]);
export type MethodStatus = z.infer<typeof MethodStatus>;
export const MethodStatuses = z.strictObject({ methods: z.array(MethodStatus), checked: z.boolean().exactOptional() });

/** The steps of a split that a model works on. Taking off the objects can take two. */
export const SplitStage = z.enum(['split', 'objects', 'reels', 'frame']);
export type SplitStage = z.infer<typeof SplitStage>;

export const splitStageText: Readonly<Record<SplitStage, string>> = {
  split: 'Splitting the picture', objects: 'Taking off the objects',
  reels: 'Finding the reel area', frame: 'Taking off the frame',
};

/** What the finished stages of a running split have made so far, for the artist to look at. */
export const StagePictures = z.strictObject({ bare: Id.exactOptional(), reel: Id.exactOptional() });
export type StagePictures = z.infer<typeof StagePictures>;

export function stagePreviews({ bare, reel }: StagePictures) {
  return [...bare ? [{ id: bare, name: 'Without the objects' }] : [], ...reel ? [{ id: reel, name: 'Reel area' }] : []];
}

/**
 * One finished split. `input` names the saved pictures that `splitLayers` was
 * given with the concept, and `layers` the pictures it returned.
 */
export const SavedSplit = z.strictObject({
  id: Id, method: SplitMethod, conceptId: Id, createdAt: z.iso.datetime(),
  input: z.strictObject({
    foreground: Id, background: Id, frame: z.strictObject({ coverage: Id, fill: Id }).exactOptional(),
    panel: Id.exactOptional(), panelFill: Id, reelMask: Id,
  }),
  layers: z.strictObject({ background: Id, panel: Id.exactOptional(), frame: Id.exactOptional(), foreground: Id }),
}).refine(({ input, layers }) => !!input.frame === !!layers.frame && !!input.panel === !!layers.panel,
  'Expected a picture for each layer the split was given');
export type SavedSplit = z.infer<typeof SavedSplit>;

/** What the artist can correct in a split. For the reels it is the edge of the reel mask. */
export const RepairLayer = z.enum(['foreground', 'frame', 'reels', 'panel', 'background']);
export type RepairLayer = z.infer<typeof RepairLayer>;
export const repairLayerText: Readonly<Record<RepairLayer, string>> = {
  foreground: 'Foreground', frame: 'Frame', reels: 'reel area', panel: 'Panel', background: 'Background',
};
/** The layers whose edge can be corrected, and those whose hidden areas can be painted again. */
export const edgeLayers = ['foreground', 'frame', 'reels'] as const satisfies readonly RepairLayer[];
export const fillLayers = ['background', 'panel', 'frame'] as const satisfies readonly RepairLayer[];
export type EdgeLayer = typeof edgeLayers[number];
export type FillLayer = typeof fillLayers[number];
export const isFillLayer = (layer: RepairLayer | undefined): layer is FillLayer => fillLayers.some(name => name === layer);
export const isEdgeLayer = (layer: RepairLayer | undefined): layer is EdgeLayer => edgeLayers.some(name => name === layer);

/** What was asked of a layer: a hidden area painted again, or else a new edge. */
export const repairKind = { layer: RepairLayer, fill: z.literal(true).exactOptional() };
export function repairName({ layer, fill, tighter }: { layer: RepairLayer; fill?: true; tighter?: true }) {
  if (tighter) return 'tighter edge of the reel area';
  return fill ? `Local fill of the ${repairLayerText[layer]}` : `new edge of the ${repairLayerText[layer]}`;
}

/**
 * A split whose layers were made again after a correction or a fill. It has the form of a split, but it belongs
 * to the split `of` that it corrects and is never listed as one. Its reel mask is always a file of its
 * own, so the mask still tells which layers a scene shows.
 */
export const SplitRepair = z.strictObject({ of: Id, ...repairKind, repaired: SavedSplit });
export type SplitRepair = z.infer<typeof SplitRepair>;

/** The split that a scene with this reel mask belongs to, and the layers it shows: that split's own or corrected ones. */
export function shownLayers(maskId: string | undefined, splits: readonly SavedSplit[], repairs: readonly SplitRepair[]) {
  const shows = ({ input }: SavedSplit) => input.reelMask === maskId;
  const split = splits.find(shows), repair = repairs.find(({ repaired }) => shows(repaired));
  return split ? { of: split.id, shown: split } : repair && { of: repair.of, shown: repair.repaired };
}

/** Every picture a saved split needs. */
export function splitFiles({ conceptId, input: { frame, ...input }, layers }: SavedSplit) {
  return [...new Set([conceptId, ...Object.values(input), ...Object.values(frame ?? {}), ...Object.values(layers)])];
}

/** The build names the two layers it adds beside the reels. */
export const addedLayers = { frame: 'frame', panel: 'panel' } as const;

/** Whether a plan has only the three layers of a split: Foreground, Reels and Background. */
export function isSplitPlan({ roots, elements, source }: ApprovedBreakdown) {
  const [front, middle, back] = roots.map(id => elements.find(e => e.id === id));
  const whole = [front, back].every(e => e && 'region' in e && e.region.x === 0 && e.region.y === 0
    && e.region.width === source.width && e.region.height === source.height);
  return roots.length === 3 && elements.length === 4 && whole
    && front?.kind === 'foreground' && back?.kind === 'background' && middle?.kind === 'group'
    && middle.children.length === 1 && elements.find(e => e.id === middle.children[0])?.kind === 'reels'
    && !elements.some(e => e.id === addedLayers.frame || e.id === addedLayers.panel);
}
