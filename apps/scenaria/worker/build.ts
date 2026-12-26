import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { z } from 'zod';
import { artworkStore, getArtwork } from '../../../libs/scenaria/artwork/index.ts';
import { reservedApproval } from '../../../libs/scenaria/concepts/index.ts';
import { buildDependencyUnavailable, frameOpeningFits, FrozenApproval, Id, Region, type ApprovedBreakdown, type OperationInput } from '../../../libs/scenaria/contracts/index.ts';
import { appendChat, publishResult, readJob, reportIssue } from '../../../libs/scenaria/jobs/index.ts';
import type { openDatabase, Snapshot, Transaction } from '../../../libs/scenaria/persistence/src/index.ts';
import { ProviderError } from '../../../libs/scenaria/provider/index.ts';
import { currentClaim, type Advance, type Job } from '../../../libs/scenaria/queue/index.ts';
import { initialize, openRevision, openScene } from '../../../libs/scenaria/revisions/index.ts';
import { provisionalSymbols } from '../../../libs/scenaria/scene/index.ts';
import {
  assemble, assessLayer, layerSeed, readImage, renderBuild, stageLayer, subjects, type Issue,
} from './build-art.ts';
import { frameDirection, propDirection, sceneryDirection } from './directions.ts';
import type { JobLayerResolver } from './layer-provider.ts';
import type { Handler } from './runner.ts';

export { renderBuild };
type Database = ReturnType<typeof openDatabase>;
type Guard = (tx: Snapshot, job: Job) => z.infer<typeof FrozenApproval> | undefined;
const State = z.strictObject({
  artDirection: z.string(),
  workflows: z.strictObject({
    inpaint: z.strictObject({ id: z.literal('flux-scenery'), version: z.literal('v1') }),
    regenerate: z.strictObject({ id: z.literal('flux-artwork'), version: z.literal('v2') }),
  }),
  previews: z.array(Id).max(65),
  issues: z.array(z.strictObject({ elementId: Id, region: Region, text: z.string() })),
});
type State = z.infer<typeof State>;

function scope(tx: Snapshot, projectId: string) {
  const row = tx.get('SELECT owner_id FROM projects WHERE id = ?', projectId);
  return { projectId, ownerId: Id.parse(row?.owner_id) };
}

function authorized(tx: Snapshot, job: Job, guard: Guard) {
  const active = job.claim && currentClaim(tx, { ...job, claim: job.claim });
  if (!active || active.state !== 'running') return false;
  const current = guard(tx, active);
  return current && current.approval.projectId === job.projectId && equal(current, job.payload);
}

function validGeometry(plan: ApprovedBreakdown) {
  const { source, grid: { opening, symbols, rows, columns } } = plan;
  const layers = subjects(plan);
  const stack = [...plan.roots];
  const order: string[] = [];
  const byId = new Map(plan.elements.map(e => [e.id, e]));
  while (stack.length) {
    const node = byId.get(stack.pop()!)!;
    if (node.kind === 'group') stack.push(...node.children);
    else order.push(node.kind);
  }
  // This method paints a frame and props from words. It can't make a Foreground.
  return layers.some(e => e.kind === 'frame') && !layers.some(e => e.kind === 'foreground')
    && layers.length >= 4 && layers.length <= 65 && order[0] === 'background'
    && equal(layers[0]!.region, { ...source, x: 0, y: 0 })
    && source.width <= 2048 && source.height <= 2048 && source.width * source.height <= 1_572_864
    && source.width % 16 === 0 && source.height % 16 === 0
    && frameOpeningFits(plan, 1)
    && opening.width >= columns && opening.height >= rows && symbols.every(id => provisionalSymbols.includes(id));
}

function request(job: Job, plan: ApprovedBreakdown, state: State) {
  const layers = subjects(plan);
  const subject = layers[state.previews.length]!;
  const source = { sourceId: plan.conceptId, dimensions: plan.source };
  const { region, name, kind } = subject;
  const prompt = (kind === 'background' ? sceneryDirection(name, state.artDirection)
    : kind === 'frame' ? frameDirection(name, region, plan.grid.opening, state.artDirection)
      : propDirection(subject, state.artDirection, subject === layers.find(layer => layer.kind === 'prop'))
  ).slice(0, 8192).toWellFormed();
  const operation: OperationInput['operation'] = kind === 'background'
    ? { kind: 'inpaint', ...source, regions: layers.slice(1).map(e => e.region), prompt }
    : { kind: 'regenerate', ...source, region, prompt };
  return { subject, input: { operation, workflow: state.workflows[operation.kind], seed: layerSeed(job, subject.id) } };
}

export function buildResolver(db: Database, root: string, guard: Guard): JobLayerResolver {
  const store = artworkStore(db, root);
  return async (job, operation, signal) => {
    const { approval } = FrozenApproval.parse(job.payload);
    const { subject, input } = request(job, approval, State.parse(job.checkpoint));
    if (!equal(operation, input.operation) || !db.read(tx => authorized(tx, job, guard))) {
      throw new ProviderError('failed', 'Stale or mismatched build input');
    }
    const image = await readImage(store, job.projectId, approval.conceptId);
    signal.throwIfAborted();
    if (!equal(image.dimensions, approval.source)) throw new ProviderError('failed', 'Wrong source dimensions');
    return { source: image.rgba, ...(subject.kind !== 'prop' && { opening: approval.grid.opening }) };
  };
}

function report(tx: Transaction, job: Job, issues: Issue[], summary: string) {
  for (const { elementId, region, text } of issues) reportIssue(tx, job.projectId, job.id, { elementId, region, text });
  appendChat(tx, job.projectId, job.id, { kind: 'summary', text: summary });
}

// Only the JSON checkpoint survives settlement. Keep staged files bound to
// the decision across a busy writer retry, even if a router recreates handlers.
const publication = Symbol('build publication');
type BuildStep = Advance & { [publication]?: (tx: Transaction, job: Job) => void };

function advance(state: State, progress: number, write?: (tx: Transaction, job: Job) => void): BuildStep {
  return { kind: 'advance', progress, checkpoint: state, ...(write && { [publication]: write }) };
}

export function buildHandler(db: Database, root: string, guard: Guard): Handler {
  const store = artworkStore(db, root);
  function finish(tx: Transaction, job: Job, state: State) {
    const names = FrozenApproval.parse(job.payload).approval.elements
      .filter(e => state.issues.some(issue => issue.elementId === e.id)).map(e => e.name).join(', ');
    report(tx, job, state.issues, ('Scene ready for editing. Inspect the new background.'
      + ' Compare the assembly with the approved concept.'
      + (names ? ` Inspect flagged areas on ${names} before refining or retrying.` : '')).slice(0, 8192));
  }
  return {
    input(job) {
      const { approval } = FrozenApproval.parse(job.payload);
      const checkpoint = State.safeParse(job.checkpoint);
      if (!checkpoint.success) return { local: async () => ({ kind: 'blocked' }) };
      const state = checkpoint.data;
      const count = subjects(approval).length;
      if (job.progress === 0) return { local: async () => {
        if (!validGeometry(approval) || state.previews.length) return { kind: 'blocked' };
        return advance(state, 0.01);
      } };
      if (state.previews.length > count) return { local: async () => ({ kind: 'blocked' }) };
      if (state.previews.length < count) {
        return request(job, approval, state).input;
      }
      return { local: async () => {
        const scene = db.read(tx => {
          const result = readJob(tx, job.projectId, job.id).result;
          if (!authorized(tx, job, guard) || result?.kind !== 'build') return;
          return openRevision(tx, scope(tx, job.projectId), result.revisionId);
        });
        if (!scene) return { kind: 'blocked' };
        return advance(state, 1, (tx, active) => finish(tx, active, state));
      } };
    },
    async prepare(job, result) {
      const { approval } = FrozenApproval.parse(job.payload);
      const state = State.parse(job.checkpoint);
      const { input, subject } = request(job, approval, state);
      if (!db.read(tx => authorized(tx, job, guard))) return { kind: 'blocked' };
      if (!equal(result.layer?.operation, input.operation) || !equal(result.workflow, input.workflow)) {
        return { kind: 'reject' };
      }
      const assessment = assessLayer(approval, subject, result);
      if (!assessment) return { kind: 'reject' };
      state.issues.push(...assessment.issues);
      const { insert, variant } = await stageLayer(store, approval, subject, result, assessment.pivot);
      state.previews.push(variant.id);
      const count = subjects(approval).length;
      return advance(state, 0.8 * state.previews.length / count, (tx, active) => {
        insert(tx);
        const { projectId, id } = active;
        const previews = state.previews;
        if (previews.length < count) {
          publishResult(tx, projectId, id, { kind: 'buildPreview', previews });
          return;
        }
        const variants = previews.map(file => getArtwork(tx, projectId, file).variant);
        const { scene } = initialize(tx, scope(tx, projectId), approval, {
          type: 'InitializeScene', commandId: randomUUID(), planRevision: approval.planRevision,
          approvalId: approval.approvalId, document: assemble(approval, variants),
        }, id);
        publishResult(tx, projectId, id, { kind: 'build', revisionId: scene.revisionId, previews });
      });
    },
    canPublish(tx, job) {
      if (!authorized(tx, job, guard)) return false;
      const built = readJob(tx, job.projectId, job.id).result?.kind === 'build';
      return built || openScene(tx, scope(tx, job.projectId)).scene.state === 'unbuilt';
    },
    publish(tx, job, step: BuildStep) {
      step[publication]?.(tx, job);
    },
    stopped(tx, job, now, reason) {
      const running = job.state === 'running';
      if (running ? !authorized(tx, job, guard) : !reservedApproval(tx, job, now)) return;
      const built = readJob(tx, job.projectId, job.id).result?.kind === 'build';
      const issues = built ? State.safeParse(job.checkpoint).data?.issues ?? [] : [];
      if (!running || reason === 'missing_dependency') {
        report(tx, job, issues, buildDependencyUnavailable + (built
          ? ' Review stopped. Keep editing and compare flagged regions.' : ' Build stopped. Completed previews are saved.'));
        return;
      }
      if (built) {
        report(tx, job, issues, 'Review incomplete. Keep editing and compare flagged regions.');
      } else {
        report(tx, job, [], 'Build stopped. Inspect the region and opening, then confirm a corrected plan. Completed previews are saved.');
        return 'blocked';
      }
    },
  };
}
