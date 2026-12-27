import { ConceptDraft, FrozenApproval, JobSnapshot, type ChatMessage, type ConceptState, type JobControl, type JobView,
  type VariantRef } from '../../../../libs/scenaria/contracts/index.ts';
import { proposal } from '../../../../libs/scenaria/concepts/proposal.ts';
import { JobHttpError } from '../../../../libs/scenaria/job-client/index.ts';
import { initializeScene } from '../../../../libs/scenaria/scene/index.ts';
import { SplitMethod, splitMethodText, type MethodStatus } from '../../../../libs/scenaria/splits/saved.ts';
import { assembleSplitScene, layerElement } from '../../../../libs/scenaria/splits/scene.ts';
import { stillCurrent, validated, type Plan } from '../concept/plan.ts';
import type { SceneClient } from '../live/session.ts';
import type { Page } from './player.ts';
import { quayReelArea, quaySize, quaySplit } from './quay-split.ts';
import { chatPage, controlled, createSample, type Sample, type SampleInput } from './sample.ts';

const project = { projectId: 'sample', sceneId: 'sample-scene', name: 'Saffron Quay' };
const { projectId, sceneId } = project;
const conceptId = 'harbor-concept';
/** The way this sample's concept was split. */
const prepared: SplitMethod = 'combined';
const layers = { background: 'quay-background', frame: 'quay-frame', foreground: 'quay-foreground' } as const;
const bare = 'quay-bare', reel = 'quay-reel-area';
/** What the build shows on its way: each stage of that split, with what the ones before it made. */
const stages: readonly Extract<JobView['result'], { kind: 'splitStage' }>[] = [
  { kind: 'splitStage', stage: 'split', pictures: {} },
  { kind: 'splitStage', stage: 'reels', pictures: { bare } },
  { kind: 'splitStage', stage: 'frame', pictures: { bare, reel } },
];

/** What a job shows at each step, how far it is, and how it ends. A paused job goes on from its last step. */
type Run = { steps: readonly Pick<JobView, 'progress' | 'result'>[]; at: number; end: () => void };

/**
 * A project from its prompt to its first scene, for the app's own pages to run on. It exists only in memory: it
 * holds no address, session token or project, and sends nothing. The scene it ends with is a sample of its own.
 */
export function createJourney(pictures: SampleInput['pictures'], { confirm, stepMs = () => 480 }: Parameters<typeof createSample>[1]) {
  const held: SampleInput['pictures'] = new Map([...pictures, ...Object.entries(quaySplit(pictures).pictures)]);
  const files = new Map<string, Promise<Blob>>();
  const stop = new AbortController();
  const listeners = new Set<() => void>();
  const runs = new Map<string, Run>();
  const rows: JobSnapshot['chat']['entries'] = [];
  let jobs: JobView[] = [];
  let draft: ConceptDraft | undefined;
  let approved: { frozen: FrozenApproval; jobId: string } | undefined;
  let sample: Sample | undefined;
  let running: { id: string; timer?: ReturnType<typeof setTimeout> } | undefined;

  function read() {
    const current: ConceptState['current'] = approved
      ? { frozen: approved.frozen, job: jobs.find(job => job.id === approved!.jobId)!, canEdit: false } : null;
    const page: Page = sample ? 'scene' : !jobs.length ? 'home' : approved ? 'build' : draft ? 'review' : 'wait';
    return { page, sample, snapshot: JobSnapshot.parse({ projectId, jobs, chat: chatPage(rows), cursor: rows.length }),
      concepts: { directions: draft ? [draft] : [], current } };
  }
  let state = read();
  function publish() {
    state = read();
    listeners.forEach(listener => listener());
  }
  function update(id: string, changes: Partial<JobView>) {
    jobs = jobs.map(job => job.id === id ? { ...job, ...changes } : job);
    publish();
  }
  function say(jobId: string, message: ChatMessage) {
    const { requestId, attempt } = jobs.find(job => job.id === jobId)!;
    rows.push({ sequence: rows.length + 1, jobId, requestId, attempt, message });
  }

  function work() {
    const next = !running && !stop.signal.aborted && jobs.find(job => job.state === 'queued');
    if (!next) return;
    const run = runs.get(next.id)!;
    const mine: NonNullable<typeof running> = running = { id: next.id };
    const tick = () => {
      const step = run.steps[run.at++];
      if (step) {
        mine.timer = setTimeout(tick, stepMs());
        return update(mine.id, { state: 'running', ...step });
      }
      running = undefined;
      run.end();
      work();
    };
    tick();
  }
  function queue(requestId: string, message: ChatMessage, run: (id: string) => Omit<Run, 'at'>) {
    const id = 'journey-job-' + (jobs.length + 1);
    jobs = [...jobs, { id, requestId, state: 'queued', progress: 0, pauseRequested: false, attempt: 1, warning: null, result: null }];
    runs.set(id, { ...run(id), at: 0 });
    say(id, message);
    publish();
    work();
  }

  /** Ask for a concept. The same request asked again is the same job. */
  function create(prompt: string, requestId: string) {
    if (jobs.some(job => job.requestId === requestId)) return;
    queue(requestId, { kind: 'prompt', prompt }, id => ({
      steps: [0, .25, .5, .75].map(progress => ({ progress, result: null })),
      end() {
        // Only the first concept is prepared.
        if (draft) {
          say(id, { kind: 'summary', text: 'This sample has no result ready for that request. Nothing changed.' });
          return update(id, { state: 'failed' });
        }
        const { uncertain, ...proposed } = proposal(quaySize, true);
        draft = ConceptDraft.parse({ jobId: id, references: [], uncertain,
          plan: { projectId, sceneId, conceptId, source: quaySize, approvalId: 'journey-approval', planRevision: 1, ...proposed } });
        update(id, { state: 'completed', progress: 1, result: { kind: 'concept', conceptId } });
      },
    }));
  }

  /** Ask for a variation, or for the first prompt again when it says nothing new. */
  function explore(text: string) {
    const first = rows.find(({ message }) => message.kind === 'prompt')?.message;
    create(text.trim() || first?.kind !== 'prompt' ? text : first.prompt, crypto.randomUUID());
  }

  /** Keep what the person changed in the plan. Like a project's, it is one revision past the proposal until it is approved. */
  function change(plan: Plan) {
    if (!draft || approved) return;
    draft = { ...draft, plan: { ...plan, approvalId: draft.plan.approvalId, planRevision: 2 } };
    publish();
  }

  function approve(plan: Plan, method?: SplitMethod) {
    if (!draft || approved || method !== prepared || !validated(plan, true) || !stillCurrent(plan, draft.plan)) throw new Error('Stale plan');
    const source = { source: quaySize, output: quaySize, region: { x: 0, y: 0, ...quaySize } };
    const pivot = { x: quaySize.width / 2, y: quaySize.height / 2 };
    const variants = (['background', 'frame', 'foreground'] as const).map((name): VariantRef =>
      ({ id: layers[name], assetId: layerElement(plan, name), sourceId: conceptId, crop: source, pivot,
        ...(name !== 'background' && { maskId: layers[name] + '-cutout' }) }));
    const revisionId = 'journey-scene';
    const result: JobView['result'] = { kind: 'build', revisionId, previews: variants.map(({ id }) => id), split: {
      id: 'quay-split', method, conceptId, createdAt: new Date().toISOString(), layers,
      input: { foreground: layers.foreground, background: 'plate-1', frame: { coverage: 'frame-1', fill: 'frame-1' },
        panelFill: layers.background, reelMask: reel },
    } };
    const frozen = FrozenApproval.parse({ kind: 'build', approval: plan, references: [], method });
    queue(crypto.randomUUID(), { kind: 'action', action: { kind: 'build', approvalId: plan.approvalId } }, id => {
      approved = { frozen, jobId: id };
      return {
        // Two steps each, so that a stage can be read.
        steps: [...stages.flatMap((stage, i) => [0, .5].map(half => ({ progress: .8 * (i + half) / stages.length, result: stage }))),
          { progress: .9, result }],
        end() {
          jobs = jobs.map(job => job.id === id ? { ...job, state: 'completed', progress: 1 } : job);
          const { scene } = initializeScene({ projectId, sceneId, state: 'unbuilt' }, plan, { type: 'InitializeScene', commandId: id,
            approvalId: plan.approvalId, planRevision: plan.planRevision, document: assembleSplitScene(plan, variants, reel) },
          { actor: 'director', revisionId });
          sample = createSample(sampleInput(scene, id), { confirm, stepMs });
          publish();
        },
      };
    });
  }

  function sampleInput(scene: SampleInput['scene'], buildId: string): SampleInput {
    return { name: project.name, scene, conceptId, pictures: held, result: () => undefined,
      jobs: jobs.map(({ state, result, ...job }) => ({ ...job, result: result?.kind === 'candidate' ? null : result,
        // The scene opens with nothing left to do.
        state: state === 'completed' || state === 'failed' ? state : 'cancelled' })),
      chat: rows.map(({ jobId, message }) => ({ jobId, message })),
      history: [{ commandId: buildId, kind: 'prompt', promptId: buildId, changes: [], at: Date.now(), scene }] };
  }

  function control(id: string, action: JobControl) {
    const job = jobs.find(item => item.id === id);
    const next = controlled(job?.state, action);
    // Once its layers are saved, a build only has its scene left to open.
    if (!next || job?.result?.kind === 'build') throw new JobHttpError(409);
    if (running?.id === id) {
      clearTimeout(running.timer);
      running = undefined;
    }
    say(id, { kind: 'action', action });
    update(id, { state: next });
    work();
    return jobs.find(item => item.id === id)!;
  }

  const client: Pick<SceneClient, 'history' | 'control' | 'job'> = {
    history: before => Promise.resolve(chatPage(rows, before)),
    control: (id, action) => new Promise(resolve => resolve(control(id, action))),
    job(id) {
      const job = jobs.find(item => item.id === id);
      return job ? Promise.resolve(job) : Promise.reject(new JobHttpError(409));
    },
  };
  async function draw(id: string) {
    const surface = new OffscreenCanvas(quaySize.width, quaySize.height);
    const rgba = new Uint8ClampedArray(held.get(id)!);
    surface.getContext('2d')!.putImageData(new ImageData(rgba, quaySize.width, quaySize.height), 0, 0);
    return surface.convertToBlob();
  }
  return {
    project, client, create, explore, change, reelArea: quayReelArea,
    approve: (plan: Plan, method?: SplitMethod) => new Promise<void>(resolve => { approve(plan, method); resolve(); }),
    pictures: {
      picture(id: string) {
        const file = files.get(id) ?? draw(id);
        files.set(id, file);
        return file;
      },
      signal: stop.signal,
      // Access to a sample can't be lost.
      expire: () => {},
    },
    splits: { load: () => Promise.resolve(SplitMethod.options.map((method): MethodStatus => method === prepared ? { method, status: 'ready' }
      : { method, status: 'missing', reason: `This sample was prepared with ${splitMethodText[prepared].name} only.` })) },
    state: () => state,
    subscribe(this: void, listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    close() {
      stop.abort();
      clearTimeout(running?.timer);
      sample?.close();
    },
  };
}
export type Journey = ReturnType<typeof createJourney>;
