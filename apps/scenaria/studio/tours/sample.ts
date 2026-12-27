import { BuiltScene, ChatPage, JobControl, JobSnapshot, SubmitRefinement, type ChatMessage, type JobPayload, type JobView,
  type Point, type VariantRef, type Workflow } from '../../../../libs/scenaria/contracts/index.ts';
import { JobHttpError } from '../../../../libs/scenaria/job-client/index.ts';
import { outlineWorkflow, planRefinementRoute } from '../../../../libs/scenaria/refinements/routing.ts';
import { historyEntries, restorable, restoreScene, sameJson } from '../../../../libs/scenaria/revisions/changes.ts';
import { SnapshotName } from '../../../../libs/scenaria/revisions/snapshot.ts';
import { applyEdit, LockError, SceneConflict, type EditCommand } from '../../../../libs/scenaria/scene/index.ts';
import type { SavedDrawing } from '../live/drawings.ts';
import type { Candidate } from '../live/inspection.tsx';
import type { DocumentSession, SceneClient } from '../live/session.ts';
import { SceneController } from '../scene/controller.ts';
import { changedScene, lockedRestore, Rejected, type Entry } from '../scene/revisions.ts';

type ChatEntry = JobSnapshot['chat']['entries'][number];
type Change = Extract<JobPayload, { kind: 'refine' }>['change'];

/** What a request asks for: the prop, the change, and the artwork it had when it was asked. */
export type SampleRequest = { elementId: string; change: Change; original: VariantRef };
/**
 * A finished prop as RGBA. It keeps the original's crop and pivot unless it says otherwise. `source` is the
 * whole source picture with the new prop in it, for a tour whose result can be drawn on again.
 */
export type SampleResult = { picture: Uint8Array; source?: Uint8Array; crop?: VariantRef['crop']; pivot?: Point };

type Finished = Omit<JobView, 'state' | 'result'> & { state: 'completed' | 'failed' | 'cancelled' };
/**
 * A job the tour starts with. It has already finished: the sample holds no request to resume. A finished
 * prop brings its request and artwork, and the sample names the result, as it does for its own jobs.
 */
export type SampleJob = Finished & { result: Exclude<JobView['result'], { kind: 'candidate' }>; made?: never }
  | Finished & { state: 'completed'; result?: never; made: { request: SampleRequest; result: SampleResult } };

/** A commit made before the tour starts, with the scene it left. */
export type SamplePoint = Omit<Entry, 'revisionId'> & { scene: BuiltScene };

/** What one tour brings to the sample. The sample copies it and never changes it. */
export type SampleInput = {
  name: string; scene: BuiltScene; conceptId: string;
  // Decoded RGBA, by picture. Samples share these bytes.
  pictures: ReadonlyMap<string, Uint8Array>;
  jobs: readonly SampleJob[];
  // Prompts, updates and issues, oldest first.
  chat: readonly { jobId: string; message: ChatMessage }[];
  // Oldest first. Without it, History holds only the build of the scene.
  history?: readonly SamplePoint[];
  // It also gets every picture the sample holds by then, with those of earlier results.
  // Nothing means this tour has no result for that request. The job then ends without one.
  result: (request: SampleRequest, pictures: ReadonlyMap<string, Uint8Array>) => SampleResult | undefined | Promise<SampleResult | undefined>;
};

/** The newest 50 entries before a cursor, oldest first, as the server pages Chat. */
export function chatPage(rows: readonly ChatEntry[], before = Number.MAX_SAFE_INTEGER) {
  const window = rows.filter(entry => entry.sequence < before).slice(-51);
  const entries = window.slice(-50);
  return ChatPage.parse({ entries, before: window.length > 50 ? entries[0]!.sequence : null });
}

/** The state a control leaves a job in, or nothing when it comes too late. */
export function controlled(state: JobView['state'] | undefined, { kind }: JobControl) {
  const active = state === 'queued' || state === 'running';
  return kind === 'cancel' && (active || state === 'paused') ? 'cancelled'
    : kind === 'pause' && active ? 'paused' : kind === 'resume' && state === 'paused' ? 'queued' : undefined;
}

const steps = 5;
const refused = (error: unknown) => error instanceof SceneConflict || error instanceof LockError;

/**
 * A project that exists only in memory, for the real editor to run on. It can't
 * reach a project: it holds no address, file path, session token or event stream.
 */
export function createSample(input: SampleInput, { confirm, stepMs = () => 480 }: {
  // Read before each step of a job, so a tour can hurry through one.
  confirm: (question: string) => boolean; stepMs?: () => number;
}) {
  const ownerId = 'sample';
  const stop = new AbortController();
  const listeners = new Set<() => void>();
  const pictures = new Map(input.pictures);
  const drawings = new Map<string, SavedDrawing>();
  const requests = new Map<string, SampleRequest>();
  // Which element each request to rebuild a flagged one was about. No tour has a result for those.
  const rebuilds = new Map<string, string>();
  const candidates = new Map<string, Omit<Candidate, 'current' | 'currentRevision' | 'superseded' | 'pivot'>>();
  let scene = structuredClone(input.scene);
  let revisions = 0;
  const nextRevision = () => 'sample-' + ++revisions;
  // Every commit, oldest first, and the scene each revision holds.
  const points: Entry[] = [];
  const scenes = new Map<string, BuiltScene>();
  const past = input.history ?? [{ commandId: 'build', kind: 'prompt' as const, promptId: 'build', changes: [],
    at: Date.now() - 86_400_000, scene: input.scene }];
  for (const { scene: then, ...point } of past) {
    scenes.set(then.revisionId, BuiltScene.parse(then));
    points.push({ ...point, revisionId: then.revisionId });
  }
  scenes.set(scene.revisionId, scene);
  function record(point: Pick<Entry, 'commandId' | 'kind' | 'changes' | 'name'>) {
    scenes.set(scene.revisionId, scene);
    points.push({ ...point, revisionId: scene.revisionId, at: Date.now() });
  }
  // The one job being worked on. A new object for each run, so a late result can't finish another run.
  let running: { id: string; timer?: ReturnType<typeof setTimeout> } | undefined;

  let jobs = input.jobs.map(({ made, result, ...job }): JobView =>
    ({ ...job, result: made ? hold(job.id, made.request, made.result) : result }));
  const rows: ChatEntry[] = [];
  function say(jobId: string, message: ChatMessage) {
    const job = jobs.find(item => item.id === jobId)!;
    rows.push({ sequence: rows.length + 1, jobId, requestId: job.requestId, attempt: job.attempt, message });
  }
  for (const { jobId, message } of input.chat) say(jobId, message);
  const read = () => JobSnapshot.parse({ projectId: scene.projectId, jobs, chat: chatPage(rows), cursor: rows.length });
  let snapshot = read();
  function publish() {
    snapshot = read();
    listeners.forEach(listener => listener());
  }
  function update(id: string, changes: Partial<JobView>) {
    jobs = jobs.map(job => job.id === id ? { ...job, ...changes } : job);
    publish();
  }

  // The sample's shadows and glows are part of its art, so these pictures are empty.
  function addEffects({ crop: { output }, effects }: VariantRef) {
    for (const id of Object.values(effects ?? {})) {
      if (!pictures.has(id)) pictures.set(id, new Uint8Array(output.width * output.height * 4));
    }
  }
  scene.variants.forEach(addEffects);

  function prop(id: string) {
    const element = scene.hierarchy.elements.find(node => node.id === id);
    const variant = element?.kind === 'prop' && scene.variants.find(item => item.id === element.variantId);
    return element?.kind === 'prop' && variant ? { element, variant } : undefined;
  }

  /** Hold a finished prop, so that it can be opened, compared and applied. */
  function hold(jobId: string, request: SampleRequest, { picture, source, ...changes }: SampleResult): JobView['result'] {
    const { elementId, change, original } = request;
    const { name } = prop(elementId)!.element;
    const id = jobId + '-result';
    const { crop = original.crop, pivot = original.pivot } = changes;
    const variant: VariantRef = { ...original, id, crop, pivot, maskId: id + '-mask',
      effects: { shadow: id + '-shadow', glow: id + '-glow' }, ...(source && { sourceId: id + '-source' }) };
    if (source) pictures.set(variant.sourceId, source);
    pictures.set(id, picture);
    addEffects(variant);
    const workflow: Workflow | undefined = change.kind === 'shape' ? outlineWorkflow
      : change.kind === 'prompt' ? planRefinementRoute(change.prompt, name, original, true).workflow : undefined;
    requests.set(jobId, request);
    candidates.set(id, { jobId, elementId, variantId: original.id, artwork: { variant, ...(workflow && { workflow }),
      ...(change.kind !== 'mask' && { settings: { operation: { prompt: change.prompt,
        ...(change.kind === 'shape' && { drawing: change.drawing }) } } }) } });
    return { kind: 'candidate', elementId, variantId: id };
  }

  function work() {
    const next = !running && !stop.signal.aborted && jobs.find(job => job.state === 'queued');
    if (!next) return;
    const run: NonNullable<typeof running> = running = { id: next.id };
    let step = Math.round(next.progress * steps);
    update(next.id, { state: 'running' });
    const tick = () => {
      if (++step >= steps) return void finish(run);
      run.timer = setTimeout(tick, stepMs());
      update(run.id, { progress: step / steps });
    };
    run.timer = setTimeout(tick, stepMs());
  }
  function halt() {
    clearTimeout(running?.timer);
    running = undefined;
  }
  async function finish(run: NonNullable<typeof running>) {
    const request = requests.get(run.id);
    let result: SampleResult | undefined;
    try { result = request && await input.result(request, pictures); } catch (error) { console.error('Sample result failed', error); }
    if (running !== run || stop.signal.aborted) return;
    const elementId = request?.elementId ?? rebuilds.get(run.id);
    const { name } = scene.hierarchy.elements.find(element => element.id === elementId)!;
    running = undefined;
    if (request && result) {
      const held = hold(run.id, request, result);
      say(run.id, { kind: 'summary', text: name + ' variant is ready.' });
      update(run.id, { state: 'completed', progress: 1, result: held });
    } else {
      say(run.id, { kind: 'summary', text: 'This sample has no result ready for that request on ' + name + '. Nothing changed.' });
      update(run.id, { state: 'failed' });
    }
    work();
  }

  /** Add a job for a request, unless the same one already did. */
  function queue(requestId: string, begin: (id: string) => ChatMessage) {
    const repeated = jobs.find(job => job.requestId === requestId);
    if (repeated) return repeated;
    const id = 'sample-job-' + (requests.size + rebuilds.size + 1);
    const message = begin(id);
    jobs = [...jobs, { id, requestId, state: 'queued', progress: 0, pauseRequested: false, attempt: 1, warning: null, result: null }];
    say(id, message);
    publish();
    work();
    return jobs.find(job => job.id === id)!;
  }
  function submit(command: object) {
    const { requestId, payload } = SubmitRefinement.parse(command);
    const { elementId, change, revisionId, variantId } = payload;
    return queue(requestId, id => {
      const original = prop(elementId)?.variant;
      if (!original || original.id !== variantId || scene.revisionId !== revisionId) throw new JobHttpError(409);
      requests.set(id, { elementId, change, original });
      return change.kind === 'mask' ? { kind: 'action', action: { kind: 'refine', elementId, revisionId, variantId } }
        : { kind: 'prompt', prompt: change.prompt, elementId };
    });
  }
  function control(id: string, action: JobControl) {
    const next = controlled(jobs.find(job => job.id === id)?.state, action);
    if (!next) throw new JobHttpError(409);
    if (running?.id === id) halt();
    say(id, { kind: 'action', action });
    update(id, { state: next });
    work();
    return jobs.find(job => job.id === id)!;
  }

  function edit(command: EditCommand, confirmation?: string) {
    const receipt = applyEdit(scene, command, { actor: 'artist', revisionId: nextRevision(), confirmation });
    scene = receipt.scene;
    record({ commandId: command.commandId, kind: 'manual', changes: [{ target: command.target, edit: command.edit }] });
    return receipt;
  }
  function revision(id: string) {
    const found = scenes.get(id);
    if (!found) throw new Rejected('The sample has no such revision.');
    return found;
  }
  function restore({ commandId, expectedRevision, revisionId }: { commandId: string; expectedRevision: string; revisionId: string }) {
    if (expectedRevision !== scene.revisionId) throw changedScene(scene);
    try {
      const restored = restoreScene(scene, revision(revisionId), sameJson, commandId, nextRevision);
      scene = restored.scene;
      record({ commandId, kind: 'restore', changes: restored.changes });
      return scene;
    } catch (error) {
      if (!refused(error)) throw error;
      throw error instanceof LockError ? new Rejected(lockedRestore) : changedScene(scene);
    }
  }
  // Model an in-process reply with the same synchronous work and promise settlement.
  function reply<T>(work: () => T): Promise<T> {
    return new Promise(resolve => resolve(work()));
  }
  const session: DocumentSession['session'] = {
    ownerId, current: () => ownerId,
    // Nothing else edits a sample, so no change arrives from elsewhere.
    subscribe: () => () => {},
    api: {
      open: () => Promise.resolve(scene),
      list: () => reply(() => historyEntries(points, Date.now())),
      compare: id => reply(() => {
        const target = revision(id);
        return { current: scene, target, changes: restorable(scene, target, sameJson) };
      }),
      save: write => reply(() => {
        if (write.path === '/restore') return restore(write.body);
        if (write.path === '/history') {
          const { commandId, expectedRevision, name } = write.body;
          if (expectedRevision !== scene.revisionId) throw changedScene(scene);
          record({ commandId, kind: 'named', name: SnapshotName.parse(name), changes: [] });
          return;
        }
        const { command, confirmation } = write.body;
        try { return edit(command, confirmation).scene; } catch (error) {
          if (!refused(error)) throw error;
          throw changedScene(scene);
        }
      }),
    },
  };
  function select({ jobId, elementId, variantId, currentRevision, pivot, artwork: { variant } }: Candidate, allowOverride: boolean) {
    const requestId = crypto.randomUUID();
    const added = !scene.variants.some(item => item.id === variant.id);
    const command: EditCommand = { commandId: requestId, expectedRevision: currentRevision, target: elementId,
      expected: { type: 'SelectVariant', variantId },
      edit: { type: 'SelectVariant', variantId: variant.id, ...(added && { variant }), initialPivot: pivot } };
    let receipt: ReturnType<typeof edit>;
    try { receipt = edit(command); } catch (error) {
      if (!refused(error)) throw error;
      if (!allowOverride || !(error instanceof LockError) || !error.confirmation
        || !confirm('Override protection for this replacement only? The lock will stay on.')) {
        throw new Rejected('Replacement not applied. Check locks and compare the latest artwork.');
      }
      receipt = edit(command, error.confirmation);
    }
    say(jobId, { kind: 'action', action: { kind: 'select', requestId, revisionId: currentRevision, elementId, variantId,
      candidateId: variant.id } });
    publish();
    return receipt;
  }
  function held(id: string) {
    if (!pictures.has(id)) throw new Error('The sample has no picture named ' + id);
  }
  const document: DocumentSession = {
    session,
    artwork: () => pictures,
    image: id => reply(() => held(id)),
    variant: ({ id, effects }) => reply(() => [id, ...Object.values(effects ?? {})].forEach(held)),
    async picture(id) {
      held(id);
      const { width, height } = [...scene.variants, ...Array.from(candidates.values(), item => item.artwork.variant)]
        .find(variant => variant.id === id)!.crop.output;
      return createImageBitmap(new ImageData(new Uint8ClampedArray(pictures.get(id)!), width, height));
    },
    read: (suffix, schema) => reply(() => {
      const item = candidates.get(suffix.replace('/candidates/', ''));
      const live = item && prop(item.elementId);
      if (!live) throw new Rejected('This result is unavailable. Compare the latest artwork.');
      const { artwork: { variant }, variantId } = item;
      const { variantId: current, pivots } = live.element;
      // A pivot the artist set still fits a result with the same crop.
      const kept = variant.crop === requests.get(item.jobId)!.original.crop ? pivots?.[variantId] : undefined;
      return schema.parse({ ...item, current, currentRevision: scene.revisionId,
        superseded: current !== variantId && current !== variant.id,
        pivot: pivots?.[variant.id] ?? kept ?? variant.pivot });
    }),
    send: (suffix, command) => reply(() => {
      if (suffix === '/refinements') return submit(command);
      // The editor can also ask to rebuild a flagged element.
      const action = JobControl.parse(command);
      if (action.kind !== 'retryElement') throw new JobHttpError(409);
      return queue(action.requestId, id => {
        rebuilds.set(id, action.elementId);
        return { kind: 'action', action };
      });
    }),
    apply: (item, allowOverride = true) => () => reply(() => {
      const { inverse } = select(item, allowOverride);
      return { scene, inverse };
    }),
    drawings: {
      saved: elementId => drawings.get(elementId),
      keep(elementId, drawing) {
        if (drawing) drawings.set(elementId, drawing);
        else drawings.delete(elementId);
        return true;
      },
    },
  };
  const client: SceneClient = {
    history: before => reply(() => chatPage(rows, before)),
    control: (id, action) => reply(() => control(id, action)),
    job: id => reply(() => {
      const job = jobs.find(item => item.id === id);
      if (!job) throw new Rejected('The sample has no such job.');
      return job;
    }),
    // Comparing two methods belongs to a local trial, which a sample doesn't offer.
    comparisonReadiness: () => Promise.resolve({ enabled: false, eligible: [], limit: '' }),
    compare: () => Promise.reject(new JobHttpError(409)),
  };
  return {
    client, document, signal: stop.signal, conceptId: input.conceptId,
    project: { projectId: scene.projectId, sceneId: scene.sceneId, name: input.name },
    // A sample always behaves like the local app.
    account: { account: { id: ownerId, username: 'Sample' }, localMaterialRouting: true as const },
    controller: new SceneController(scene, session, confirm),
    snapshot: () => snapshot,
    subscribe(this: void, listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    close() {
      stop.abort();
      halt();
    },
  };
}
export type Sample = ReturnType<typeof createSample>;
