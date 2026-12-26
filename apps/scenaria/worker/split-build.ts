import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import sharp from 'sharp';
import { Artwork, artworkStore, DamagedFile, UnknownFile } from '../../../libs/scenaria/artwork/index.ts';
import { reservedSplit } from '../../../libs/scenaria/concepts/index.ts';
import { removalWords } from '../../../libs/scenaria/concept-layers/assembly.ts';
import type { Picture } from '../../../libs/scenaria/concept-layers/index.ts';
import {
  BuiltScene, FrozenApproval, OperationInput, SplitAgain, type ApprovedBreakdown, type Element, type OperationResult,
  type Placement, type VariantRef,
} from '../../../libs/scenaria/contracts/index.ts';
import { appendChat, publishResult, readJob, reportIssue } from '../../../libs/scenaria/jobs/index.ts';
import type { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { ProviderError } from '../../../libs/scenaria/provider/index.ts';
import { InvalidLayerArtwork } from '../../../libs/scenaria/provider/layers.ts';
import type { Decision, Job } from '../../../libs/scenaria/queue/index.ts';
import { initialize, openScene } from '../../../libs/scenaria/revisions/index.ts';
import { provisionalSymbols } from '../../../libs/scenaria/scene/index.ts';
import {
  addedLayers, isSplitPlan, pictureFiles, readState, saveSplit, saveState, splitMethodText, SplitProgress, splitStageText, stagePictures, type SavedSplit,
} from '../../../libs/scenaria/splits/index.ts';
import { applyStage, assembleLayers, nextStage, stageCount, startState } from '../../../libs/scenaria/splits/stages.ts';
import { layerSeed, readImage } from './build-art.ts';
import { advance, authorized, publishStep, scope, type Guard } from './build-step.ts';
import { readDirection } from './directions.ts';
import type { JobLayerResolver } from './layer-provider.ts';
import type { Handler } from './runner.ts';

type Database = ReturnType<typeof openDatabase>;
type Store = ReturnType<typeof artworkStore>;

const assembly = { workflow: { id: 'concept-layers', version: 'v1' }, provider: 'local', model: 'none', prompt: '' };

// The first build makes the scene. Splitting it again only saves a result for the artist to compare.
const Task = FrozenApproval.or(SplitAgain);

function canSplit(plan: ApprovedBreakdown) {
  const { source: { width, height }, grid: { opening, columns, rows, symbols } } = plan;
  return isSplitPlan(plan) && width <= 2048 && height <= 2048 && width * height <= 1_572_864
    && width % 16 === 0 && height % 16 === 0
    && opening.width >= columns && opening.height >= rows && symbols.every(id => provisionalSymbols.includes(id));
}

function words({ direction }: SplitProgress) {
  return { ...removalWords(readDirection(direction)), concept: direction };
}

/** The stage a job is at, with everything the model is asked. A retry gets a new seed, and a resumed stage keeps its own. */
function request(job: Job, plan: ApprovedBreakdown, progress: SplitProgress) {
  const { method, stages, pictures, workflows } = progress;
  const next = nextStage(method, words(progress), stages.length, !!pictures?.frame);
  if (!next) return;
  const { kind, stage, prompt, source } = next;
  const workflow = workflows[kind]!;
  const input = { workflow, seed: layerSeed(job, `split-${stages.length}-${stage}`),
    operation: OperationInput.shape.operation.parse({
      kind, sourceId: source === 'bare' ? pictures?.bare ?? plan.conceptId : plan.conceptId, dimensions: plan.source,
      ...(prompt !== undefined && { prompt }),
    }) };
  // Never begin a split that can't finish.
  return { stage, prompt, input: { ...input, later: stages.length ? [] : Object.values(workflows).filter(other => !equal(other, workflow)) } };
}

/** Nothing when a saved picture is missing or damaged. Another try would only read it again. */
async function savedPictures<T>(work: () => Promise<T>) {
  try {
    return await work();
  } catch (error) {
    if (error instanceof DamagedFile || error instanceof UnknownFile) return;
    throw error;
  }
}
const damaged: Decision = { kind: 'blocked', reason: 'invalid_artwork' };

export function splitResolver(db: Database, root: string, guard: Guard): JobLayerResolver {
  const store = artworkStore(db, root);
  return async (job, operation, signal) => {
    const { approval } = Task.parse(job.payload);
    const asked = request(job, approval, SplitProgress.parse(job.checkpoint));
    if (!asked || !equal(operation, asked.input.operation) || !db.read(tx => authorized(tx, job, guard))) {
      throw new ProviderError('failed', 'Stale or mismatched build input');
    }
    const image = await savedPictures(() => readImage(store, job.projectId, operation.sourceId));
    signal.throwIfAborted();
    if (!image || !equal(image.dimensions, approval.source)) throw new InvalidLayerArtwork();
    return { source: image.rgba };
  };
}

/** The model's pictures in the order its workflow saves them, or nothing when they don't fit the stage. */
function modelPictures({ dimensions, rgba, layer }: OperationResult, split: boolean, plan: ApprovedBreakdown): Picture[] | undefined {
  const more = layer?.additionalPictures ?? [];
  if (split ? more.length !== 3 : more.length || !equal(dimensions, plan.source)) return;
  return [rgba, ...more.map(picture => picture.rgba)].map(pixels => ({ ...dimensions, pixels }));
}

/** Drops what a record can't hold, such as an unset field. */
function jsonRecord(value: object) {
  return Artwork.shape.settings.parse(JSON.parse(JSON.stringify(value)));
}

async function before(store: Store, project: string, plan: ApprovedBreakdown, { pictures }: SplitProgress) {
  const { rgba, dimensions } = await readImage(store, project, plan.conceptId);
  const concept = { ...dimensions, pixels: new Uint8Array(rgba) };
  if (!pictures) return { concept, state: startState(concept.pixels, plan.source), files: pictureFiles([[plan.conceptId, concept]]) };
  const saved = await readState(store, project, pictures);
  return { concept, state: saved.state, files: pictureFiles([[plan.conceptId, concept], ...saved.pictures]) };
}

async function stageRecord(store: Store, job: Job, plan: ApprovedBreakdown, progress: SplitProgress, result: OperationResult) {
  const asked = request(job, plan, progress)!;
  const { stage } = asked;
  const pictures = modelPictures(result, stage === 'split', plan);
  if (!pictures) return 'rejected';
  const { concept, state, files } = await before(store, job.projectId, plan, progress);
  const saved = saveState(await applyStage(state, stage, concept.pixels, plan.source, pictures), plan.source, files);
  const { dimensions, layer, workflow, provider, model } = result;
  const { original, additionalPictures = [], processing, seed, settings = {} } = layer!;
  const { width, height } = dimensions;
  const id = randomUUID();
  const raw = additionalPictures.map(({ png }) => ({ id: randomUUID(), bytes: png }));
  const derived = await files.files();
  const insert = await store.stagePublication(job.projectId, {
    variant: { id, assetId: 'split-' + stage, sourceId: id, pivot: { x: width / 2, y: height / 2 },
      crop: { source: dimensions, output: dimensions, region: { x: 0, y: 0, ...dimensions } } },
    workflow, provider, model, prompt: asked.prompt ?? '',
    settings: jsonRecord({ stage, operation: asked.input.operation, processing, seed, settings }),
    references: [...new Set([plan.conceptId, ...files.reused()])],
    derivatives: [...raw, ...derived].map(file => file.id),
  }, [{ id, bytes: original }, ...raw, ...derived]);
  return { insert, progress: { ...progress, stages: [...progress.stages, { stage, artworkId: id }], pictures: saved } };
}

function placement(x = 0, y = 0): Placement {
  return { position: { x, y }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 };
}

const layerNames = { background: 'Background', panel: 'Panel', frame: 'Frame', foreground: 'Foreground' } as const;
type LayerName = keyof typeof layerNames;

/** The layer's element: the approved one, or the one the build adds beside the reels. */
function elementId(plan: ApprovedBreakdown, name: LayerName) {
  return name === 'frame' || name === 'panel' ? addedLayers[name] : plan.elements.find(e => e.kind === name)!.id;
}

/** The three-layer scene. Every layer is a full picture at the concept's size, so they agree at rest. */
export function assembleSplitScene(plan: ApprovedBreakdown, variants: VariantRef[], maskId: string) {
  const { projectId, sceneId, roots, grid, source } = plan;
  const has = (id: string) => variants.some(v => v.assetId === id);
  const placements: Record<string, Placement> = {};
  const bound = (id: string, name: string, kind: LayerName): Element => {
    const variant = variants.find(v => v.assetId === id)!;
    placements[id] = placement(variant.pivot.x, variant.pivot.y);
    return { id, name, kind, assetId: id, variantId: variant.id };
  };
  const elements = plan.elements.flatMap((node): Element[] => {
    if ('region' in node) return node.kind === 'prop' ? [] : [bound(node.id, node.name, node.kind)];
    placements[node.id] = placement();
    if (node.kind === 'group') {
      return [{ ...node, children: [...has(addedLayers.frame) ? [addedLayers.frame] : [], ...node.children,
        ...has(addedLayers.panel) ? [addedLayers.panel] : []] }];
    }
    return [node];
  });
  for (const name of ['frame', 'panel'] as const) {
    if (has(addedLayers[name])) elements.push(bound(addedLayers[name], layerNames[name], name));
  }
  return BuiltScene.parse({ projectId, sceneId, state: 'built', schemaVersion: 1, revisionId: randomUUID(),
    hierarchy: { roots, elements }, variants, grid: { ...grid, maskId },
    layouts: { landscape: { size: source, safeArea: { x: 0, y: 0, ...source }, placements } } });
}

/** Saves the split and each layer. The background's record also keeps every picture the split was given. */
async function saveLayers(store: Store, job: Job, plan: ApprovedBreakdown, progress: SplitProgress) {
  const { concept, state, files } = await before(store, job.projectId, plan, progress);
  const { input, layers } = assembleLayers(state, concept.pixels, plan.source);
  const split: SavedSplit = saveSplit(progress.method, plan.conceptId, input, layers, files);
  const added = await files.files();
  const { source, conceptId } = plan;
  const crop = { source, output: source, region: { x: 0, y: 0, ...source } };
  const pivot = { x: source.width / 2, y: source.height / 2 };
  const names = (['background', 'panel', 'frame', 'foreground'] as const).filter(name => split.layers[name]);
  const own = new Set(names.map(name => split.layers[name]!));
  const inputs = added.filter(file => !own.has(file.id));
  const inserts: Awaited<ReturnType<Store['stagePublication']>>[] = [];
  const variants: VariantRef[] = [];
  for (const name of names) {
    const id = split.layers[name]!;
    const mine = added.filter(file => file.id === id);
    const variant: VariantRef = { id, assetId: elementId(plan, name), sourceId: conceptId, crop, pivot };
    const settings: Artwork['settings'] = { split: split.id, method: split.method, layer: name };
    if (name === 'background') {
      mine.push(...inputs);
      settings.measures = layers.measures;
    } else {
      // The layer's coverage, as every cutout keeps it.
      variant.maskId = randomUUID();
      const alpha = layers[name]!.filter((_, i) => i % 4 === 3);
      mine.push({ id: variant.maskId, bytes: await sharp(alpha, { raw: { ...source, channels: 1 } }).toColourspace('b-w').png().toBuffer() });
    }
    variants.push(variant);
    inserts.push(await store.stagePublication(job.projectId, { ...assembly, variant, settings,
      references: name === 'background' ? [...new Set([conceptId, ...files.reused()])] : [conceptId],
      derivatives: name === 'background' ? inputs.map(file => file.id) : [] }, mine));
  }
  return { split, variants, publish: inserts };
}

const unchanged = 'The scene hasn’t changed.';
const unseparated = (plan: ApprovedBreakdown) => ({ elementId: elementId(plan, 'background'), region: plan.grid.opening,
  text: 'The frame couldn’t be separated, so it stays in the background. The reels still play inside it.' });
const again = 'Try another way to split the picture, or edit the plan. Finished steps are saved.';

/** Splits the concept with the chosen method, for a first scene or again for a finished one. `allowed` is the local app's grant. */
export function splitHandler(db: Database, root: string, guard: Guard, allowed: boolean): Handler {
  const store = artworkStore(db, root);
  const stop = (message?: string): { local(): Promise<Decision> } =>
    ({ local: () => Promise.resolve({ kind: 'blocked', ...(message && { message }) }) });

  async function assemble(job: Job, plan: ApprovedBreakdown, progress: SplitProgress): Promise<Decision> {
    if (!db.read(tx => authorized(tx, job, guard))) return { kind: 'blocked' };
    const saved = await savedPictures(() => saveLayers(store, job, plan, progress));
    if (!saved) return damaged;
    const { split, variants, publish } = saved;
    if (Task.parse(job.payload).kind === 'splitAgain') return advance(progress, 1, (tx, { projectId, id }) => {
      for (const insert of publish) insert(tx);
      publishResult(tx, projectId, id, { kind: 'split', split });
      if (!split.layers.frame) reportIssue(tx, projectId, id, unseparated(plan));
      appendChat(tx, projectId, id, { kind: 'summary',
        text: `The split with ${splitMethodText[split.method].name} is ready. ${unchanged} Compare the splits to use this one.` });
    });
    return advance(progress, 0.9, (tx, { projectId, id }) => {
      for (const insert of publish) insert(tx);
      const { scene } = initialize(tx, scope(tx, projectId), plan, {
        type: 'InitializeScene', commandId: randomUUID(), planRevision: plan.planRevision, approvalId: plan.approvalId,
        document: assembleSplitScene(plan, variants, split.input.reelMask),
      }, id);
      publishResult(tx, projectId, id, { kind: 'build', revisionId: scene.revisionId, previews: variants.map(v => v.id), split });
    });
  }

  function finish(job: Job, plan: ApprovedBreakdown, progress: SplitProgress): Decision {
    const result = db.read(tx => authorized(tx, job, guard) && readJob(tx, job.projectId, job.id).result);
    if (!result || result.kind !== 'build' || !result.split) return { kind: 'blocked' };
    const whole = result.split.layers.frame !== undefined;
    return advance(progress, 1, (tx, { projectId, id }) => {
      if (!whole) reportIssue(tx, projectId, id, unseparated(plan));
      appendChat(tx, projectId, id, { kind: 'summary',
        text: 'Scene ready for editing. Spin the reels and compare the layers with the approved concept.' });
    });
  }

  return {
    input(job) {
      const { approval, method } = Task.parse(job.payload);
      if (!allowed) return stop('Splitting a concept works only in the local app, and this worker isn’t set up for it.');
      const checkpoint = SplitProgress.safeParse(job.checkpoint);
      if (!checkpoint.success || checkpoint.data.method !== method || !canSplit(approval)) return stop();
      const progress = checkpoint.data;
      const { stages } = progress;
      if (job.progress === 0) return { local: () => new Promise(resolve => {
        const first = request(job, approval, progress);
        resolve(stages.length || !first ? { kind: 'blocked' } : advance(progress, 0.01, (tx, { projectId, id }) =>
          publishResult(tx, projectId, id, { kind: 'splitStage', stage: first.stage, pictures: {} })));
      }) };
      if (job.progress >= 0.9) return { local: () => new Promise(resolve => { resolve(finish(job, approval, progress)); }) };
      return request(job, approval, progress)?.input ?? { local: () => assemble(job, approval, progress) };
    },
    async prepare(job, result) {
      const { approval } = Task.parse(job.payload);
      const progress = SplitProgress.parse(job.checkpoint);
      const asked = request(job, approval, progress);
      if (!asked || !db.read(tx => authorized(tx, job, guard))) return { kind: 'blocked' };
      if (!equal(result.layer?.operation, asked.input.operation) || !equal(result.workflow, asked.input.workflow)) return { kind: 'reject' };
      const saved = await savedPictures(() => stageRecord(store, job, approval, progress, result));
      if (!saved) return damaged;
      if (saved === 'rejected') return { kind: 'reject' };
      const next = request(job, approval, saved.progress);
      const done = saved.progress.stages.length / stageCount(progress.method, words(progress));
      return advance(saved.progress, 0.01 + 0.8 * done, (tx, { projectId, id }) => {
        saved.insert(tx);
        if (next) publishResult(tx, projectId, id, { kind: 'splitStage', stage: next.stage,
          pictures: stagePictures(saved.progress, approval.conceptId) });
      });
    },
    canPublish(tx, job) {
      if (!authorized(tx, job, guard)) return false;
      return Task.parse(job.payload).kind === 'splitAgain' || readJob(tx, job.projectId, job.id).result?.kind === 'build'
        || openScene(tx, scope(tx, job.projectId)).scene.state === 'unbuilt';
    },
    publish: publishStep,
    stopped(tx, job, now, reason, message) {
      if (job.state === 'running' ? !authorized(tx, job, guard) : !reservedSplit(tx, job, now)) return;
      const { result } = readJob(tx, job.projectId, job.id);
      const say = (text: string) => { appendChat(tx, job.projectId, job.id, { kind: 'summary', text }); };
      if (result?.kind === 'build') {
        say('Review incomplete. Keep editing, and compare the layers with the approved concept.');
        return;
      }
      const where = result?.kind === 'splitStage' ? ` at “${splitStageText[result.stage]}”` : '';
      const why = message ?? (reason === 'invalid_artwork' ? 'A saved picture is missing or damaged.' : '');
      const lost = reason === 'missing_dependency' || reason === 'unknown_workflow';
      const rebuilding = Task.parse(job.payload).kind === 'splitAgain';
      say(`${rebuilding ? 'Splitting again' : 'Build'} stopped${where}. ` + (why && why + ' ')
        + (rebuilding ? `${lost ? 'Restore it, or choose another way to split the picture.' : 'Try again, or choose another way to split the picture.'} ${unchanged}`
        : lost ? 'Restore it, or choose another way to split the picture. Finished steps are saved.' : again));
      return 'blocked';
    },
  };
}
