import { currentApproval, currentSplit } from '../../../libs/scenaria/concepts/index.ts';
import { JobPayload, type ImageOperations } from '../../../libs/scenaria/contracts/index.ts';
import type { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createComfyProvider, type CaptureOperation } from '../../../libs/scenaria/provider/index.ts';
import type { Job } from '../../../libs/scenaria/queue/index.ts';
import { buildHandler, buildResolver } from './build.ts';
import { conceptHandler } from './concepts.ts';
import { layerProvider, type JobLayerResolver } from './layer-provider.ts';
import { splitHandler, splitResolver } from './split-build.ts';
import { fillResolver, repairHandler } from './split-repair.ts';
import { refinementHandler, refinementResolver } from './refinements.ts';
import { stepResolver, triesHandler } from './tries.ts';
import type { Handler } from './runner.ts';

type Database = ReturnType<typeof openDatabase>;

type LocalTrial = {
  seed: (requestId: string) => number | undefined;
  capture: CaptureOperation;
};

export function creativeWorker(db: Database, root: string, {
  localRedesign = false, localComparison = false, localControl = false, localMaterialRouting = false,
  // Splitting a concept into layers is an explicit opt-in. The material trial turns it off, because it needs separate props.
  splitConcepts = false,
  localTighterEdge = false,
  wholeGame = false,
  localTrial,
}: { localRedesign?: boolean; localComparison?: boolean; localControl?: boolean; localMaterialRouting?: boolean;
  splitConcepts?: boolean; localTighterEdge?: boolean; wholeGame?: boolean; localTrial?: LocalTrial } = {}) {
  const trial = localControl ? 'material' : localComparison ? 'appearance' : undefined;
  if ([localRedesign, localComparison, localControl].filter(Boolean).length > 1) throw new Error('Use only one local design mode');
  const splits = splitConcepts && !localControl;
  const concept = conceptHandler(db, root, splits);
  const build = buildHandler(db, root, currentApproval, splits);
  const split = splitHandler(db, root, currentSplit, splits);
  const repair = repairHandler(db, root, splits, localTighterEdge);
  const refine = refinementHandler(db, root, localRedesign, trial, localMaterialRouting);
  const tries = triesHandler(db, root, wholeGame);
  const resolveBuild = buildResolver(db, root, currentApproval);
  const resolveSplit = splitResolver(db, root, currentSplit);
  const resolveFill = fillResolver(db, root);
  const resolveRefinement = refinementResolver(db, root);
  const resolveStep = stepResolver(db, root, wholeGame);

  function handlerFor(job: Job) {
    if (job.comparisonId) return refine;
    const payload = JobPayload.parse(job.payload);
    switch (payload.kind) {
      case 'concept': return concept;
      case 'build': return payload.method ? split : build;
      case 'splitAgain': return split;
      case 'repairSplit': return repair;
      case 'refine':
      case 'retryElement': return refine;
      case 'step': return tries;
    }
  }

  const handler: Handler = {
    input(job) {
      const input = handlerFor(job).input(job);
      const seed = localTrial?.seed(job.requestId);
      return seed === undefined || 'local' in input ? input : { ...input, seed };
    },
    prepare: (job, result) => handlerFor(job).prepare(job, result),
    refused: job => handlerFor(job).refused?.(job),
    maxStepRetries: job => localTrial?.seed(job.requestId) === undefined ? handlerFor(job).maxStepRetries?.(job) ?? 2 : 0,
    canPublish: (tx, job, step) => handlerFor(job).canPublish(tx, job, step),
    publish: (tx, job, step) => handlerFor(job).publish(tx, job, step),
    stopped: (tx, job, now, reason, message) => handlerFor(job).stopped?.(tx, job, now, reason, message),
    exhausted: job => handlerFor(job).exhausted?.(job),
  };
  const resolve: JobLayerResolver = (job, operation, signal) => {
    const payload = JobPayload.parse(job.payload);
    const resolver = payload.kind === 'splitAgain' || (payload.kind === 'build' && payload.method) ? resolveSplit
      : payload.kind === 'build' ? resolveBuild
      : payload.kind === 'repairSplit' ? resolveFill
      : payload.kind === 'step' ? resolveStep
      : resolveRefinement;
    return resolver(job, operation, signal);
  };

  return {
    wholeGame,
    handler, resolve,
    provider(this: void, endpoint: string): ImageOperations & Pick<ReturnType<typeof createComfyProvider>, 'probe' | 'dependencies'> {
      if (((trial || localMaterialRouting || localTrial) && new URL(endpoint).hostname !== '127.0.0.1') ||
        (localControl && (!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(endpoint) || !new URL(endpoint).port))) {
        throw new Error('Comparisons require a loopback provider');
      }
      const redesignAccess = localRedesign || !!trial ? true : localMaterialRouting ? 'control' : false;
      // `splitConcepts` grants the concept-layer workflows (and works on the hosted tailnet endpoint).
      // The test harnesses' grants don't, and the packaged worker sets neither by default.
      const concept = createComfyProvider(endpoint,
        { localRedesign: redesignAccess, localConceptLayers: splits, wholeGame, ...(localTrial && { capture: localTrial.capture }) });
      const layers = layerProvider(db, endpoint, resolve, redesignAccess, splits, localTrial?.capture, wholeGame);
      return {
        available: concept.available,
        probe: concept.probe,
        dependencies: concept.dependencies,
        run: (input, signal, report) => input.operation.kind === 'concept'
          ? concept.run(input, signal, report)
          : layers.run(input, signal, report),
      };
    },
  };
}
