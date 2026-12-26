import {
  BuiltScene, ComparisonReceipt, JobSnapshot, type ChatMessage, type Element, type JobView, type VariantRef,
} from '../../../libs/scenaria/contracts/index.ts';
import type { Candidate } from '../studio/live/inspection.tsx';
import { chatPage as workbenchPage } from '../studio/tours/sample.ts';
import { harborScene } from '../studio/tours/saffron-quay.ts';

export { workbenchPage };

type ChatEntry = JobSnapshot['chat']['entries'][number];
type Prop = Extract<Element, { kind: 'prop' }>;

export const moodier = 'Make the sky moodier and keep the lanterns as the warmest thing in the scene.';
export const oxblood = 'Give the left lantern oxblood paper with a gold wave band around the middle.';
export const tightCrop = 'Tight crop. Inspect the shadow and glow at the edges.';

const filler = [
  'Placement saved for Left lantern.', 'Pause requested', 'Resume requested', 'Snapshot saved before the lantern pass.',
  'Brass frame cutout refined.', 'Cancellation requested', 'Stone urn shadow variant kept as saved.', 'Retry requested',
  'Interruption dismissed', 'Placement saved for Stone urn.', 'Refinement requested', 'Right lantern variant is ready.',
  'Candidate selected', 'Snapshot saved before the sign pass.', 'Reels locked.', 'Placement saved for Title sign.',
];

export function workbenchStory() {
  const document = harborScene();
  const jobs: JobView[] = [];
  const comparisons: ComparisonReceipt[] = [];
  const candidates = new Map<string, Candidate>();
  const rows: ChatEntry[] = [];
  const append = (job: Pick<JobView, 'id' | 'requestId' | 'attempt' | 'comparisonId'>, message: ChatMessage) =>
    rows.push({ sequence: rows.length + 1, jobId: job.id, requestId: job.requestId,
      attempt: job.attempt, ...(job.comparisonId && { comparisonId: job.comparisonId }), message });
  const completed = (id: string, result: JobView['result']): JobView => {
    const job: JobView = { id, requestId: id, result, state: 'completed', attempt: 1, pauseRequested: false, progress: 1, warning: null };
    jobs.push(job);
    return job;
  };
  const summary = (job: JobView, text: string) => append(job, { kind: 'summary', text });

  function makeCandidate(elementId: string, variantId: string): VariantRef {
    const original = document.variants.find(variant => variant.id === elementId + '-1')!;
    return { ...original, id: variantId, sourceId: variantId + '-source', maskId: variantId + '-mask',
      effects: { shadow: variantId + '-shadow', glow: variantId + '-glow' } };
  }

  function compare(elementId: string, prompt: string, intent: 'appearance' | 'material', blocked = false) {
    const actionId = 'comparison-' + (comparisons.length + 1);
    const request = { actionId, elementId, prompt, intent, revisionId: document.revisionId, variantId: elementId + '-1' };
    const workflows = intent === 'appearance' ? ['flux-control', 'flux-kontext'] : ['flux-control'];
    const members = workflows.map(id => ({
      jobId: actionId + '-' + id, requestId: intent === 'material' ? actionId : actionId + '-' + id, workflow: { id, version: 'v1' },
    }));
    comparisons.push(ComparisonReceipt.parse({ request, members }));
    const comparisonJobs = members.map(({ jobId, requestId }, index) => {
      const variantId = jobId + '-result';
      const isBlocked = blocked && index === 1;
      const job = completed(jobId, isBlocked ? null : { kind: 'candidate', elementId, variantId });
      Object.assign(job, { requestId, comparisonId: actionId, ...(isBlocked && { state: 'blocked', progress: 0 }) });
      append(job, { kind: 'prompt', prompt, elementId });
      return job;
    });
    const element = document.hierarchy.elements.find((element): element is Prop => element.id === elementId && element.kind === 'prop')!;
    for (const [index, job] of comparisonJobs.entries()) {
      const name = index === 0 ? 'Structure Control' : 'Kontext';
      if (job.result?.kind !== 'candidate') {
        summary(job, name + ' is blocked for ' + element.name + '.');
        continue;
      }
      const { variantId } = job.result;
      const warn = elementId === 'left' && index === 1;
      summary(job, name + ' finished for ' + element.name + (warn ? ' with one warning.' : '.'));
      if (warn) append(job, { kind: 'comparisonIssue', issueId: 'tight-crop', elementId, text: tightCrop });
      if (elementId === 'urn') {
        element.variantId = variantId;
        document.variants.push(makeCandidate(elementId, variantId));
      }
    }
    return comparisonJobs[0]!;
  }

  const concept = completed('concept-1', { kind: 'concept', conceptId: 'painting-initial' });
  append(concept, { kind: 'prompt',
    prompt: 'A harbor shrine at dusk for a 5 × 3 slot. Paper lanterns on both sides of a brass reel frame, a stone urn on the quay, warm light against a teal sea.' });
  summary(concept, 'Concept 1 is ready to review.');
  const revision = completed('concept-2', { kind: 'concept', conceptId: 'painting' });
  append(revision, { kind: 'prompt', prompt: moodier });
  summary(revision, 'Concept revised. The sky is deeper and the lantern glow is unchanged.');
  summary(revision, 'Build plan: background, frame, reels and four props.');
  const build = completed('build', { kind: 'build', revisionId: document.revisionId, previews: [] });
  append(build, { kind: 'action', action: { kind: 'build', approvalId: 'draft-1' } });
  for (const update of ['Background generated.', 'Brass frame extracted.', 'Reels placed, 5 × 3.',
    'Left lantern extracted.', 'Right lantern extracted.']) summary(build, update);
  append(build, { kind: 'issue', issueId: 'tassel', elementId: 'right', text: 'Soft edge on the tassel' });
  append(build, { kind: 'action', action: { kind: 'retryElement', requestId: 'tassel-retry', issueId: 'tassel', elementId: 'right' } });
  summary(build, 'Right lantern rebuilt with a clean tassel edge.');
  summary(build, 'Stone urn extracted.');
  summary(build, 'Title sign extracted.');
  append(build, { kind: 'action', action: { kind: 'pause' } });
  append(build, { kind: 'action', action: { kind: 'resume' } });
  summary(build, 'Build complete. Seven elements are ready to edit.');

  const target = { elementId: 'urn', variantId: 'urn-1', revisionId: document.revisionId };
  const soften = completed('soften-urn', { kind: 'candidate', elementId: 'urn', variantId: 'urn-shadow-variant' });
  document.variants.push(makeCandidate('urn', 'urn-shadow-variant'));
  append(soften, { kind: 'prompt', elementId: 'urn', prompt: 'Soften the contact shadow under the urn.' });
  append(soften, { kind: 'action', action: { kind: 'refine', ...target } });
  summary(soften, 'Stone urn variant is ready.');
  append(soften, { kind: 'action', action: { kind: 'select', ...target, requestId: 'select-shadow', candidateId: 'urn-shadow-variant' } });

  // The reference's routine copy is retained as summaries where there is no matching typed job action.
  const signReview = completed('sign-review', null);
  let fillerIndex = 0;
  function fill(count: number) {
    for (let i = 0; i < count; i++) {
      const text = filler[fillerIndex++ % filler.length]!;
      if (text === 'Refinement requested') {
        append(signReview, { kind: 'action', action: {
          kind: 'refine', elementId: 'sign', variantId: 'sign-1', revisionId: document.revisionId,
        } });
      } else {
        summary(soften, text);
      }
    }
  }
  compare('left', oxblood, 'appearance');
  fill(6);
  const urn = compare('urn', 'Give the urn a weathered bronze finish with patches of green patina.', 'material');
  append(urn, { kind: 'action', action: { kind: 'select', ...target, requestId: 'select-bronze', candidateId: 'comparison-2-flux-control-result' } });
  summary(urn, 'Stone urn now uses the Structure Control result. Original stays saved.');
  fill(7);
  compare('right', 'Paint the right lantern in indigo paper with a jade tassel.', 'appearance', true);
  fill(6);
  append(signReview, { kind: 'issue', issueId: 'lettering', elementId: 'sign', text: 'Lettering clipped at the right edge' });
  summary(signReview, 'Retry requested');
  summary(signReview, 'Interruption dismissed');
  compare('sign', 'Turn the title sign into red lacquered wood with brass lettering.', 'appearance');
  fill(8);

  document.revisionId = 'v2';
  const originalByAction = new Map(comparisons.map(({ request }) => [request.actionId, request.variantId]));
  for (const job of jobs) {
    if (job.state !== 'completed' || job.result?.kind !== 'candidate') continue;
    const { elementId, variantId: resultId } = job.result;
    const element = document.hierarchy.elements.find((item): item is Prop => item.id === elementId && item.kind === 'prop')!;
    const variantId = job.comparisonId ? originalByAction.get(job.comparisonId)! : target.variantId;
    const current = element.variantId;
    const variant = makeCandidate(elementId, resultId);
    candidates.set(resultId, {
      jobId: job.id, elementId, variantId, current, currentRevision: document.revisionId,
      superseded: current !== variantId && current !== resultId, pivot: variant.pivot, artwork: { variant },
    });
  }
  const chat = workbenchPage(rows);
  return {
    scene: BuiltScene.parse(document), candidates, rows,
    history: (before: number) => workbenchPage(rows, before),
    snapshot: JobSnapshot.parse({
      projectId: document.projectId, jobs, comparisons, chat, cursor: rows.length,
      comparisonIssues: rows.filter(entry => entry.message.kind === 'comparisonIssue'),
    }),
  };
}
