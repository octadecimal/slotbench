import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { z } from 'zod';
import { Artwork, artworkStore, getArtwork } from '../../../libs/scenaria/artwork/index.ts';
import { splitLayers, type Layers, type LayersInput } from '../../../libs/scenaria/concept-layers/index.ts';
import { InpaintOperation, RepairSplit, Workflow, type OperationResult } from '../../../libs/scenaria/contracts/index.ts';
import { appendChat, publishResult, savedSplits } from '../../../libs/scenaria/jobs/index.ts';
import type { openDatabase, Snapshot } from '../../../libs/scenaria/persistence/src/index.ts';
import { ProviderError } from '../../../libs/scenaria/provider/index.ts';
import { InvalidLayerArtwork } from '../../../libs/scenaria/provider/layers.ts';
import { selectFillWorkflow } from '../../../libs/scenaria/provider/workflows.ts';
import { currentClaim, type Decision, type Job } from '../../../libs/scenaria/queue/index.ts';
import { checkReels } from '../../../libs/scenaria/scene/index.ts';
import { isEdgeLayer, isFillLayer, pictureFiles, readSplit, repairLayerText, repairName, saveSplit } from '../../../libs/scenaria/splits/index.ts';
import { fillLayer, fillRequest } from '../../../libs/scenaria/splits/fill.ts';
import { repairInput } from '../../../libs/scenaria/splits/repair.ts';
import { reelAreaFault } from '../../../libs/scenaria/splits/reel-area.ts';
import { markedLayers, nothingHidden } from '../../../libs/scenaria/splits/repair-request.ts';
import { layerSeed } from './build-art.ts';
import { advance, publishStep, scope } from './build-step.ts';
import { fillDirection } from './directions.ts';
import type { JobLayerResolver } from './layer-provider.ts';
import type { Handler } from './runner.ts';
import { layerRecords, savedPictures } from './split-layers.ts';

type Database = ReturnType<typeof openDatabase>;

/** What a fill asks of the image model, kept so that a later version never changes a waiting job. */
const FillStep = z.strictObject({ workflow: Workflow, operation: InpaintOperation });

/** A result that changes less of the marked area than this isn't worth comparing. */
const unchanged = .05;

const isActive = (tx: Snapshot, job: Job) => !!job.claim && !!currentClaim(tx, { ...job, claim: job.claim });

/** The layers that the marked scene shows, with what `splitLayers` was given for them. */
async function marked(db: Database, store: ReturnType<typeof artworkStore>, { projectId, payload }: Job) {
  const asked = RepairSplit.parse(payload);
  const found = db.read(tx => markedLayers(tx, scope(tx, projectId), asked));
  const saved = await savedPictures(async () => {
    // A fill's records name the shown layers too, so a lost one stops the job before the model is asked.
    if (asked.fill) await Promise.all(Object.values(found.shown.layers).map(id => store.read(projectId, id)));
    return readSplit(store, projectId, found.shown);
  });
  return saved && { ...found, asked, saved };
}

/** The picture that a fill paints on: the marked layer with all that is behind it. */
export function fillResolver(db: Database, root: string): JobLayerResolver {
  const store = artworkStore(db, root);
  return async (job, operation, signal) => {
    if (!equal(operation, FillStep.parse(job.checkpoint).operation) || !db.read(tx => isActive(tx, job))) {
      throw new ProviderError('failed', 'Stale or mismatched fill input');
    }
    const found = await marked(db, store, job);
    signal.throwIfAborted();
    const request = found && isFillLayer(found.asked.layer) && fillRequest(found.saved.input, found.asked.layer, found.asked.marks);
    if (!request) throw new InvalidLayerArtwork();
    return { source: request.source };
  };
}

/**
 * Corrects the edge of a finished split's layer from the artist's marks, which needs no image model, or fills a
 * hidden area of it. `allowed` is the local app's grant for a fill.
 */
export function repairHandler(db: Database, root: string, allowed: boolean): Handler {
  const store = artworkStore(db, root);

  async function repair(job: Job): Promise<Decision> {
    const { projectId } = job, found = await marked(db, store, job);
    if (!found) return { kind: 'blocked', reason: 'invalid_artwork' };
    const { of, shown, scene, saved, asked: { layer, marks } } = found;
    if (!isEdgeLayer(layer)) return { kind: 'blocked' };
    const input = repairInput(saved.input, layer, marks);
    if (!input) return { kind: 'blocked', message: 'The marks don’t change this edge.' };
    const { grid, layouts: { landscape: { size } } } = scene;
    let fits = true;
    if (layer === 'reels') {
      const mask = input.reelMask.pixels;
      if (!mask.some(value => value >= 128)) return { kind: 'blocked', message: 'The marks leave no reel area.' };
      // Measured from the split itself, or one correction after another could take the reel area out of the frame.
      const split = db.read(tx => savedSplits(tx, projectId)).find(({ id }) => id === of)!;
      const first = shown.id === split.id ? saved : await savedPictures(() => readSplit(store, projectId, split));
      if (!first) return { kind: 'blocked', reason: 'invalid_artwork' };
      const fault = reelAreaFault(first.input, input);
      if (fault) return { kind: 'blocked', message: fault };
      const rest = checkReels({ grid, size, mask }), middle = checkReels({ grid, size, mask, offset: .5 });
      if (!rest.passes || !middle.passes) return { kind: 'blocked', message: 'The reel area wouldn’t cut the symbols cleanly there.' };
      fits = rest.fits;
    }
    return save(job, found, { input, layers: splitLayers(input) }, fits ? '' : ' The grid won’t fit this reel area, so choose Fit grid after you apply it.');
  }

  /** Saves the layers made again as a candidate, with the model's own picture when there is one. */
  async function save({ projectId }: Job, { of, shown, saved, asked }: NonNullable<Awaited<ReturnType<typeof marked>>>,
    { input, layers }: { input: LayersInput; layers: Layers }, note: string,
    model?: { id: string; insert: Awaited<ReturnType<typeof store.stagePublication>> }): Promise<Decision> {
    const { layer, fill } = asked;
    const files = pictureFiles(saved.pictures);
    // A mask of its own, also when its pixels are the same, tells a scene with these layers from any other.
    const { reelMask } = input;
    const repaired = saveSplit(shown.method, shown.conceptId, { ...input, reelMask: { ...reelMask, pixels: reelMask.pixels.slice() } }, layers, files);
    const records = await savedPictures(() => layerRecords(store, projectId, repaired, layers, files,
      name => db.read(tx => getArtwork(tx, projectId, shown.layers[name]!).variant.assetId), { repairs: of, ...model && { fill: model.id } }));
    if (!records) return { kind: 'blocked', reason: 'invalid_artwork' };
    return advance(null, 1, (tx, { projectId, id }) => {
      model?.insert(tx);
      for (const insert of records.publish) insert(tx);
      publishResult(tx, projectId, id, { kind: 'repair', of, layer, ...fill && { fill }, repaired });
      appendChat(tx, projectId, id, { kind: 'summary', text: `The ${repairName(asked)} is ready. The scene hasn’t changed. `
        + `Select ${layer === 'reels' ? 'Runtime reels' : `the ${repairLayerText[layer]}`} and compare the candidate to use it.${note}` });
    });
  }

  async function startFill(job: Job): Promise<Decision> {
    const found = await marked(db, store, job);
    if (!found) return { kind: 'blocked', reason: 'invalid_artwork' };
    const { shown, scene, saved, asked: { layer, marks } } = found;
    const request = isFillLayer(layer) && fillRequest(saved.input, layer, marks);
    if (!isFillLayer(layer) || !request) return { kind: 'blocked', message: nothingHidden };
    const framed = !!shown.layers.frame, { prompt } = db.read(tx => getArtwork(tx, job.projectId, shown.conceptId));
    const step: z.infer<typeof FillStep> = { workflow: selectFillWorkflow(layer === 'frame'), operation: {
      kind: 'inpaint', sourceId: shown.layers[layer]!, dimensions: scene.layouts.landscape.size, regions: request.regions,
      prompt: fillDirection(layer, framed, prompt) } };
    return advance(step, .1);
  }

  async function finishFill(job: Job, result: OperationResult): Promise<Decision> {
    const { workflow, operation } = FillStep.parse(job.checkpoint), { layer: made, dimensions, rgba, provider, model } = result;
    if (!db.read(tx => isActive(tx, job))) return { kind: 'blocked' };
    if (!made || !equal(made.operation, operation) || !equal(result.workflow, workflow) || !equal(dimensions, operation.dimensions)) return { kind: 'reject' };
    const found = await marked(db, store, job);
    if (!found) return { kind: 'blocked', reason: 'invalid_artwork' };
    const { shown, saved, asked: { layer, marks } } = found;
    if (!isFillLayer(layer)) return { kind: 'blocked' };
    const { regions, prompt } = operation, { original, processing, seed, settings = {} } = made, id = randomUUID();
    const filled = fillLayer(saved.input, layer, marks, rgba);
    if (!filled || filled.share < unchanged) return { kind: 'blocked', message: 'The image model left the marked area nearly as it was. Try again for another result, or mark a different area.' };
    const insert = await savedPictures(() => store.stagePublication(job.projectId, {
      variant: { id, assetId: 'split-fill', sourceId: id, pivot: { x: dimensions.width / 2, y: dimensions.height / 2 },
        crop: { source: dimensions, output: dimensions, region: { x: 0, y: 0, ...dimensions } } },
      workflow, provider, model, prompt, settings: Artwork.shape.settings.parse(JSON.parse(JSON.stringify({ layer, regions, processing, seed, settings }))),
      references: [...new Set([shown.conceptId, ...Object.values(shown.layers)])], derivatives: [],
    }, [{ id, bytes: original }]));
    if (!insert) return { kind: 'blocked', reason: 'invalid_artwork' };
    return save(job, found, filled, filled.smooth ? ' A part of the filled area is unusually smooth, so compare it with the scenery around it.' : '', { id, insert });
  }

  return {
    input(job) {
      if (!RepairSplit.parse(job.payload).fill) return { local: () => repair(job) };
      if (!allowed) return { local: () => Promise.resolve({ kind: 'blocked', message: 'Local fill of a split works only in the local app, and this worker isn’t set up for it.' }) };
      const step = FillStep.safeParse(job.checkpoint);
      return step.success ? { ...step.data, seed: layerSeed(job, 'split-fill') } : { local: () => startFill(job) };
    },
    prepare: finishFill,
    canPublish: isActive,
    publish: publishStep,
    stopped(tx, job, _now, reason, message) {
      if (!isActive(tx, job)) return;
      const why = message ?? (reason === 'invalid_artwork' ? 'A saved picture is missing or damaged.'
        : reason === 'rejected_output' ? 'The image model didn’t return a picture that can be used. Try again.'
        : reason ? 'ComfyUI is missing a model or node that Local fill needs.' : '');
      appendChat(tx, job.projectId, job.id, { kind: 'summary',
        text: `The ${repairName(RepairSplit.parse(job.payload))} stopped. ${why && why + ' '}The scene hasn’t changed.` });
      return 'blocked';
    },
  };
}
