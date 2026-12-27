// Saves the pictures of a split, and reads them back exactly.
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { z } from 'zod';
import type { artworkStore } from '../artwork/index.ts';
import { Id, Workflow, type Dimensions } from '../contracts/index.ts';
import type { Layers, LayersInput, Picture } from '../concept-layers/index.ts';
import { selectLayerWorkflow } from '../provider/workflows.ts';
import { SplitMethod, SplitStage, type SavedSplit, type StagePictures } from './saved.ts';
import type { SplitState } from './stages.ts';

export * from './saved.ts';

type Store = Pick<ReturnType<typeof artworkStore>, 'read'>;

/** The pictures of a `SplitState`, by the ID of their saved file. */
const StatePictures = z.strictObject({
  bare: Id, gone: Id.exactOptional(), before: Id.exactOptional(), taken: Id.exactOptional(), foreground: Id, background: Id,
  frame: z.strictObject({ coverage: Id, fill: Id }).exactOptional(), carriesPanel: z.boolean().exactOptional(), reel: Id.exactOptional(),
});
type StatePictures = z.infer<typeof StatePictures>;

const StageKind = z.enum(['splitImage', 'removeForeground', 'reelArea', 'removeFrame']);
type StageKind = z.infer<typeof StageKind>;

/** One stage and everything the model is asked. */
export const StageRequest = z.strictObject({
  stage: SplitStage, kind: StageKind,
  /** The picture the model gets. */
  source: z.enum(['concept', 'bare', 'before']),
  prompt: z.string().exactOptional(),
  /** Where Combined takes an object off, unless the split already did. */
  side: z.enum(['left', 'right']).exactOptional(),
});
export type StageRequest = z.infer<typeof StageRequest>;

/** The kinds of stage that a method can need. */
const methodKinds: Readonly<Record<SplitMethod, readonly StageKind[]>> = {
  combined: ['splitImage', 'removeForeground', 'reelArea', 'removeFrame'],
  'one-pass': ['splitImage', 'reelArea'],
  'step-by-step': ['removeForeground', 'reelArea', 'removeFrame'],
};

/** The worker's checkpoint of a split build. */
export const SplitProgress = z.strictObject({
  method: SplitMethod,
  /** The concept's own text. */
  direction: z.string(),
  // Pinned at confirmation, so a later version never changes a waiting build.
  workflows: z.partialRecord(StageKind, Workflow),
  stages: z.array(z.strictObject({ stage: SplitStage, artworkId: Id })).max(5),
  /**
   * The stages still to do, with their words, so that a later version never reads them
   * another way. Empty until the first turn. A build that began before stages were saved has none.
   */
  planned: z.array(StageRequest).max(5).exactOptional(),
  pictures: StatePictures.exactOptional(),
}).refine(({ method, workflows, planned }) => methodKinds[method]
  .every(kind => workflows[kind] ?? (!planned && method === 'combined' && kind === 'removeForeground')), 'Expected a workflow for each stage of the method')
  .refine(({ method, planned = [] }) => planned.every(({ kind }) => methodKinds[method].includes(kind)), 'Expected only stages of the method')
  .refine(({ stages, pictures }) => !!pictures === stages.length > 0 && !!pictures?.reel === stages.some(({ stage }) => stage === 'reels'),
    'Expected the pictures of the finished stages');
export type SplitProgress = z.infer<typeof SplitProgress>;

export function startProgress(method: SplitMethod, direction: string): SplitProgress {
  return { method, direction, workflows: splitWorkflows(method), stages: [], planned: [] };
}

export function splitWorkflows(method: SplitMethod): SplitProgress['workflows'] {
  return Object.fromEntries(methodKinds[method].map(kind => [kind, selectLayerWorkflow(kind)]));
}

/** The saved pictures worth a look while a build waits for its next stage. */
export function stagePictures({ pictures }: SplitProgress, conceptId: string): StagePictures {
  if (!pictures) return {};
  const { bare, reel } = pictures;
  return { ...(bare !== conceptId && { bare }), ...(reel && { reel }) };
}

/** The pixels of a saved picture: one channel for coverage, four for color. */
export async function readPicture(store: Store, project: string, id: string): Promise<Picture> {
  const { width, height, bytes } = await store.read(project, id);
  const image = sharp(bytes);
  const { channels } = await image.metadata();
  const pixels = channels === 1 ? image.toColourspace('b-w') : image.toColourspace('srgb').ensureAlpha();
  return { width, height, pixels: new Uint8Array(await pixels.raw().toBuffer()) };
}

/**
 * Gives each picture one file. A picture that is already saved, or that two
 * places share, keeps its ID, so nothing is written twice.
 */
export function pictureFiles(saved: Iterable<readonly [string, Picture]> = []) {
  const ids = new Map([...saved].map(([id, { pixels }]) => [pixels, id]));
  const reused = new Set<string>();
  const added: { id: string; bytes: Promise<Buffer> }[] = [];
  return {
    save({ width, height, pixels }: Picture) {
      const known = ids.get(pixels);
      if (known) {
        reused.add(known);
        return known;
      }
      const id = randomUUID();
      const channels = pixels.length === width * height ? 1 : 4;
      const image = sharp(pixels, { raw: { width, height, channels } });
      added.push({ id, bytes: (channels === 1 ? image.toColourspace('b-w') : image).png().toBuffer() });
      ids.set(pixels, id);
      return id;
    },
    async files() {
      return Promise.all(added.map(async ({ id, bytes }) => ({ id, bytes: new Uint8Array(await bytes) })));
    },
    /** Saved pictures used again. Artwork records name them as references. */
    reused: () => [...reused].filter(id => !added.some(file => file.id === id)),
  };
}
type PictureFiles = ReturnType<typeof pictureFiles>;

export function saveState({ bare, gone, before, taken, split, reel }: SplitState, size: Dimensions, files: PictureFiles): StatePictures {
  const whole = (pixels: Uint8Array) => files.save({ ...size, pixels });
  return {
    bare: whole(bare), ...(gone && { gone: whole(gone) }), ...(before && { before: whole(before) }), ...(taken && { taken: whole(taken) }),
    foreground: files.save(split.foreground), background: files.save(split.background),
    ...(split.frame && { frame: { coverage: files.save(split.frame.coverage), fill: files.save(split.frame.fill) } }),
    ...(split.carriesPanel !== undefined && { carriesPanel: split.carriesPanel }), ...(reel && { reel: whole(reel) }),
  };
}

/** The state again, with the pictures it was read from by ID. */
export async function readState(store: Store, project: string, saved: StatePictures) {
  const pictures = new Map<string, Picture>();
  for (const id of [saved.bare, saved.gone, saved.before, saved.taken, saved.foreground, saved.background, saved.frame?.coverage, saved.frame?.fill, saved.reel]) {
    if (id && !pictures.has(id)) pictures.set(id, await readPicture(store, project, id));
  }
  const at = (id: string) => pictures.get(id)!;
  const state: SplitState = {
    bare: at(saved.bare).pixels, ...(saved.gone && { gone: at(saved.gone).pixels }),
    ...(saved.before && { before: at(saved.before).pixels }), ...(saved.taken && { taken: at(saved.taken).pixels }), ...(saved.reel && { reel: at(saved.reel).pixels }),
    split: { foreground: at(saved.foreground), background: at(saved.background), carriesPanel: saved.carriesPanel,
      ...(saved.frame && { frame: { coverage: at(saved.frame.coverage), fill: at(saved.frame.fill) } }) },
  };
  return { state, pictures };
}

export function saveSplit(method: SplitMethod, conceptId: string, input: LayersInput, layers: Layers, files: PictureFiles): SavedSplit {
  const whole = (pixels: Uint8Array) => files.save({ ...layers.size, pixels });
  if (!input.panelFill) throw new RangeError('Expected the fill behind the symbols');
  return {
    id: randomUUID(), method, conceptId, createdAt: new Date().toISOString(),
    input: {
      foreground: files.save(input.foreground), background: files.save(input.background),
      ...(input.frame && { frame: { coverage: files.save(input.frame.coverage), fill: files.save(input.frame.fill) } }),
      ...(input.panel && { panel: files.save(input.panel) }), panelFill: files.save(input.panelFill), reelMask: files.save(input.reelMask),
    },
    layers: { background: whole(layers.background), ...(layers.panel && { panel: whole(layers.panel) }),
      ...(layers.frame && { frame: whole(layers.frame) }), foreground: whole(layers.foreground) },
  };
}

/** Exactly what `splitLayers` was given for a saved split, with the pictures it was read from by ID. */
export async function readSplit(store: Store, project: string, { conceptId, input }: SavedSplit) {
  const pictures = new Map<string, Picture>();
  const read = async (id: string) => {
    const picture = pictures.get(id) ?? await readPicture(store, project, id);
    pictures.set(id, picture);
    return picture;
  };
  const given: LayersInput = {
    concept: await read(conceptId), foreground: await read(input.foreground), background: await read(input.background),
    ...(input.frame && { frame: { coverage: await read(input.frame.coverage), fill: await read(input.frame.fill) } }),
    ...(input.panel && { panel: await read(input.panel) }), panelFill: await read(input.panelFill), reelMask: await read(input.reelMask),
  };
  return { input: given, pictures };
}
