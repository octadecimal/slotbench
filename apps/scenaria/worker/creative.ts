import { currentApproval } from '../../../libs/scenaria/concepts/index.ts';
import { JobPayload, type ImageOperations } from '../../../libs/scenaria/contracts/index.ts';
import type { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createComfyProvider } from '../../../libs/scenaria/provider/index.ts';
import type { Job } from '../../../libs/scenaria/queue/index.ts';
import { buildHandler, buildResolver } from './build.ts';
import { conceptHandler } from './concepts.ts';
import { layerProvider, type JobLayerResolver } from './layer-provider.ts';
import { refinementHandler, refinementResolver } from './refinements.ts';
import type { Handler } from './runner.ts';

type Database = ReturnType<typeof openDatabase>;

export function creativeWorker(db: Database, root: string, {
  localRedesign = false, localComparison = false, localControl = false, localMaterialRouting = false,
} = {}) {
  const trial = localControl ? 'material' : localComparison ? 'appearance' : undefined;
  if ([localRedesign, localComparison, localControl].filter(Boolean).length > 1) throw new Error('Use only one local design mode');
  const concept = conceptHandler(db, root);
  const build = buildHandler(db, root, currentApproval);
  const refine = refinementHandler(db, root, localRedesign, trial, localMaterialRouting);
  const resolveBuild = buildResolver(db, root, currentApproval);
  const resolveRefinement = refinementResolver(db, root);

  function handlerFor(job: Job) {
    if (job.comparisonId) return refine;
    switch (JobPayload.parse(job.payload).kind) {
      case 'concept': return concept;
      case 'build': return build;
      case 'refine':
      case 'retryElement': return refine;
    }
  }

  const handler: Handler = {
    input: job => handlerFor(job).input(job),
    prepare: (job, result) => handlerFor(job).prepare(job, result),
    canPublish: (tx, job, step) => handlerFor(job).canPublish(tx, job, step),
    publish: (tx, job, step) => handlerFor(job).publish(tx, job, step),
    stopped: (tx, job, now, reason) => handlerFor(job).stopped?.(tx, job, now, reason),
    exhausted: job => handlerFor(job).exhausted?.(job),
  };
  const resolve: JobLayerResolver = (job, operation, signal) =>
    (JobPayload.parse(job.payload).kind === 'build' ? resolveBuild : resolveRefinement)(job, operation, signal);

  return {
    handler, resolve,
    provider(endpoint: string): ImageOperations & Pick<ReturnType<typeof createComfyProvider>, 'probe'> {
      if (((trial || localMaterialRouting) && new URL(endpoint).hostname !== '127.0.0.1') ||
        (localControl && (!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(endpoint) || !new URL(endpoint).port))) {
        throw new Error('Comparisons require a loopback provider');
      }
      const redesignAccess = localRedesign || !!trial ? true : localMaterialRouting ? 'control' : false;
      // The local app's flag, which requires a loopback provider, also grants the concept-layer workflows.
      // The test harnesses' grants don't, and the packaged worker sets neither.
      const concept = createComfyProvider(endpoint,
        { localRedesign: redesignAccess, localConceptLayers: localMaterialRouting });
      const layers = layerProvider(db, endpoint, resolve, redesignAccess, localMaterialRouting);
      return {
        available: concept.available,
        probe: concept.probe,
        run: (input, signal, report) => input.operation.kind === 'concept'
          ? concept.run(input, signal, report)
          : layers.run(input, signal),
      };
    },
  };
}
