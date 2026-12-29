import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { Artwork, artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { reservedSplit } from '../../../libs/scenaria/concepts/index.ts';
import { removalWords } from '../../../libs/scenaria/concept-layers/assembly.ts';
import { scale, type Picture } from '../../../libs/scenaria/concept-layers/index.ts';
import {
  FrozenApproval, OperationInput, SplitAgain, type ApprovedBreakdown, type OperationResult,
} from '../../../libs/scenaria/contracts/index.ts';
import { appendChat, publishResult, readJob, reportIssue } from '../../../libs/scenaria/jobs/index.ts';
import type { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { ProviderError } from '../../../libs/scenaria/provider/index.ts';
import { InvalidLayerArtwork } from '../../../libs/scenaria/provider/layers.ts';
import type { Decision, Job } from '../../../libs/scenaria/queue/index.ts';
import { editScene, initialize, openScene } from '../../../libs/scenaria/revisions/index.ts';
import { assessReelEdge, edgeWarningText } from '../../../libs/scenaria/reel-art/index.ts';
import { checkGridFit, provisionalSymbols } from '../../../libs/scenaria/scene/index.ts';
import {
  isSplitPlan, pictureFiles, readSplit, readState, saveSplit, saveState, splitMethodText, SplitProgress, splitStageText, stagePictures, type SavedSplit,
} from '../../../libs/scenaria/splits/index.ts';
import { assembleSplitScene, layerElement } from '../../../libs/scenaria/splits/scene.ts';
import { applyStage, assembleLayers, planStages, stagesLeft, startState, withoutReels } from '../../../libs/scenaria/splits/stages.ts';
import { layerSeed, readImage } from './build-art.ts';
import { advance, authorized, publishStep, scope, type Guard } from './build-step.ts';
import { readDirection } from './directions.ts';
import type { JobLayerResolver } from './layer-provider.ts';
import type { Handler } from './runner.ts';
import { layerRecords, savedPictures } from './split-layers.ts';

type Database = ReturnType<typeof openDatabase>;
type Store = ReturnType<typeof artworkStore>;

// The first build makes the scene. Splitting it again only saves a result for the artist to compare.
const Task = FrozenApproval.or(SplitAgain);

function canSplit(plan: ApprovedBreakdown) {
  const { source: { width, height }, grid: { opening, columns, rows, symbols } } = plan;
  return isSplitPlan(plan) && width <= 2048 && height <= 2048 && width * height <= 1_572_864
    && width % 16 === 0 && height % 16 === 0
    && opening.width >= columns && opening.height >= rows && symbols.every(id => provisionalSymbols.includes(id));
}

/**
 * The stages still to do. A build that began before they were saved goes on with the
 * words and stages it had then, so it takes nothing off that it didn't plan to.
 */
function stagesToDo({ method, direction, stages, pictures, planned }: SplitProgress) {
  if (planned) return planned;
  const words = { ...removalWords(readDirection(direction, false)), named: [], concept: direction };
  return planStages(method, words).slice(stages.length).filter(({ stage }) => stage !== 'frame' || !pictures?.frame);
}

/** The stage a job is at, with everything the model is asked. A retry gets a new seed, and a resumed stage keeps its own. */
function request(job: Job, plan: ApprovedBreakdown, progress: SplitProgress) {
  const { stages, pictures, workflows } = progress;
  const [next] = stagesToDo(progress);
  if (!next) return;
  const { kind, stage, side, prompt, source } = next;
  const workflow = workflows[kind]!;
  const sourceId = (source !== 'concept' && pictures?.[source]) || plan.conceptId;
  const input = { workflow, seed: layerSeed(job, `split-${stages.length}-${stage}`),
    operation: OperationInput.shape.operation.parse({
      kind, sourceId, dimensions: plan.source,
      ...(prompt !== undefined && { prompt }),
    }) };
  // Never begin a split that can't finish.
  return { stage, ...(side && { side }), prompt, sourceId, input: { ...input, later: stages.length ? [] : Object.values(workflows).filter(other => !equal(other, workflow)) } };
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
  const after = await applyStage(state, asked, concept.pixels, plan.source, pictures, !progress.planned);
  const saved = saveState(after, plan.source, files);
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
    references: [...new Set([plan.conceptId, asked.sourceId, ...files.reused()])],
    derivatives: [...raw, ...derived].map(file => file.id),
  }, [{ id, bytes: original }, ...raw, ...derived]);
  return { insert, progress: { ...progress, stages: [...progress.stages, { stage, artworkId: id }], pictures: saved,
    ...(progress.planned && { planned: stagesLeft(progress.planned, after) }) } };
}

/** Saves the split and each layer. */
async function saveLayers(store: Store, job: Job, plan: ApprovedBreakdown, progress: SplitProgress) {
  const { concept, state, files } = await before(store, job.projectId, plan, progress);
  const { input, layers } = assembleLayers(state, concept.pixels, plan.source);
  const split: SavedSplit = saveSplit(progress.method, plan.conceptId, input, layers, files);
  return { split, bare: state.bare, mask: input.reelMask.pixels, ...await layerRecords(store, job.projectId, split, layers, files, name => layerElement(plan, name)) };
}

const unchanged = 'The scene hasn’t changed.';
const unseparated = (plan: ApprovedBreakdown) => ({ elementId: layerElement(plan, 'background'), region: plan.grid.opening,
  text: 'The frame couldn’t be separated, so it stays in the background. The reels still play inside it.' });
const again = 'Try another way to split the picture, or edit the plan. Finished steps are saved.';

/** Splits the concept with the chosen method, for a first scene or again for a finished one. `allowed` is the worker's split grant. */
export function splitHandler(db: Database, root: string, guard: Guard, allowed: boolean): Handler {
  const store = artworkStore(db, root);
  const stop = (message?: string): { local(): Promise<Decision> } =>
    ({ local: () => Promise.resolve({ kind: 'blocked', ...(message && { message }) }) });

  async function assemble(job: Job, plan: ApprovedBreakdown, progress: SplitProgress): Promise<Decision> {
    if (!db.read(tx => authorized(tx, job, guard))) return { kind: 'blocked' };
    const saved = await savedPictures(() => saveLayers(store, job, plan, progress));
    if (!saved) return damaged;
    const { split, bare, mask, variants, publish } = saved;
    if (Task.parse(job.payload).kind === 'splitAgain') {
      const edgeWarning = edgeWarningText(assessReelEdge(bare, mask, plan.source, plan.grid.columns), true);
      return advance(progress, 1, (tx, { projectId, id }) => {
        for (const insert of publish) insert(tx);
        publishResult(tx, projectId, id, { kind: 'split', split });
        if (!split.layers.frame) reportIssue(tx, projectId, id, unseparated(plan));
        appendChat(tx, projectId, id, { kind: 'summary',
          text: `The split with ${splitMethodText[split.method].name} is ready. ${unchanged} Compare the splits to use this one.` });
        if (edgeWarning) appendChat(tx, projectId, id, { kind: 'summary', text: edgeWarning });
      });
    }
    const fit = checkGridFit(plan.grid, plan.source, mask);
    const fittedOpening = fit.kind === 'misfit' && fit.opening ? fit.opening : undefined;
    const reelsId = plan.elements.find(e => e.kind === 'reels')?.id;
    return advance(progress, 0.9, (tx, { projectId, id }) => {
      for (const insert of publish) insert(tx);
      // checkGridFit consumed exactly one coverage byte per pixel. These
      // files and the build result are published in this same transaction.
      const { scene: initial } = initialize(tx, scope(tx, projectId), plan, {
        type: 'InitializeScene', commandId: randomUUID(), planRevision: plan.planRevision, approvalId: plan.approvalId,
        document: assembleSplitScene(plan, variants, split.input.reelMask),
      }, id, { verifiedMaskId: split.input.reelMask });
      const { scene } = fittedOpening && reelsId
        ? editScene(tx, scope(tx, projectId), {
            commandId: randomUUID(), expectedRevision: initial.revisionId,
            target: reelsId, edit: { type: 'SetGridOpening', opening: fittedOpening },
          }, { actor: 'director', promptId: id })
        : { scene: initial };
      publishResult(tx, projectId, id, { kind: 'build', revisionId: scene.revisionId, previews: variants.map(v => v.id), split });
    });
  }

  async function finish(job: Job, plan: ApprovedBreakdown, progress: SplitProgress): Promise<Decision> {
    const result = db.read(tx => authorized(tx, job, guard) && readJob(tx, job.projectId, job.id).result);
    if (!result || result.kind !== 'build' || !result.split) return { kind: 'blocked' };
    const saved = await savedPictures(() => readSplit(store, job.projectId, result.split!));
    if (!saved) return damaged;
    const { state: { bare } } = await before(store, job.projectId, plan, progress);
    const edgeWarning = edgeWarningText(assessReelEdge(bare, scale(saved.input.reelMask, plan.source, 1), plan.source, plan.grid.columns), false);
    const whole = result.split.layers.frame !== undefined;
    return advance(progress, 1, (tx, { projectId, id }) => {
      if (!whole) reportIssue(tx, projectId, id, unseparated(plan));
      appendChat(tx, projectId, id, { kind: 'summary',
        text: 'Scene ready for editing. Spin the reels and compare the layers with the approved concept.' });
      if (edgeWarning) appendChat(tx, projectId, id, { kind: 'summary', text: edgeWarning });
    });
  }

  return {
    input(job) {
      const { approval, method } = Task.parse(job.payload);
      if (!allowed) return stop('Splitting a concept isn’t enabled on this worker.');
      const checkpoint = SplitProgress.safeParse(job.checkpoint);
      if (!checkpoint.success || checkpoint.data.method !== method || !canSplit(approval)) return stop();
      const progress = checkpoint.data;
      const { stages } = progress;
      if (job.progress === 0) return { local: () => new Promise(resolve => {
        const { direction } = progress;
        const started = progress.planned ? { ...progress,
          planned: planStages(method, { ...removalWords(readDirection(direction)), concept: direction }) } : progress;
        const first = request(job, approval, started);
        resolve(stages.length || !first ? { kind: 'blocked' } : advance(started, 0.01, (tx, { projectId, id }) =>
          publishResult(tx, projectId, id, { kind: 'splitStage', stage: first.stage, pictures: {} })));
      }) };
      if (job.progress >= 0.9) return { local: () => finish(job, approval, progress) };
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
      const { length } = saved.progress.stages, done = length / (length + stagesToDo(saved.progress).length);
      return advance(saved.progress, 0.01 + 0.8 * done, (tx, { projectId, id }) => {
        saved.insert(tx);
        if (next) publishResult(tx, projectId, id, { kind: 'splitStage', stage: next.stage,
          pictures: stagePictures(saved.progress, approval.conceptId) });
      });
    },
    refused(job) {
      const progress = SplitProgress.parse(job.checkpoint);
      const planned = withoutReels(progress.planned ?? [], progress.pictures?.before !== undefined);
      return planned && advance({ ...progress, planned }, job.progress);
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
      const why = message ?? (reason === 'invalid_artwork' ? 'A saved picture is missing or damaged.'
        : reason === 'rejected_output' ? 'The image model didn’t return pictures that can be used.' : '');
      const lost = reason === 'missing_dependency' || reason === 'unknown_workflow';
      const rebuilding = Task.parse(job.payload).kind === 'splitAgain';
      say(`${rebuilding ? 'Splitting again' : 'Build'} stopped${where}. ` + (why && why + ' ')
        + (rebuilding ? `${lost ? 'Restore it, or choose another way to split the picture.' : 'Try again, or choose another way to split the picture.'} ${unchanged}`
        : lost ? 'Restore it, or choose another way to split the picture. Finished steps are saved.' : again));
      return 'blocked';
    },
  };
}
