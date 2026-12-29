import { isDeepStrictEqual } from 'node:util';
import { findArtwork, hasFile } from '../../../libs/scenaria/artwork/index.ts';
import { conceptWorkflow } from '../../../libs/scenaria/concepts/index.ts';
import { ConceptDraft } from '../../../libs/scenaria/contracts/concepts.ts';
import { ConceptRequest, FrozenApproval, JobPayload, JobResult, ProjectEvent } from '../../../libs/scenaria/contracts/jobs.ts';
import type { PickChoice } from '../../../libs/scenaria/contracts/tries.ts';
import {
  MissingReference, requestMessage, savedRepairs, savedSplits, validateTriesResult,
} from '../../../libs/scenaria/jobs/index.ts';
import type { Snapshot } from '../../../libs/scenaria/persistence/src/index.ts';
import { isEdgeLayer, isFillLayer, shownLayers, splitFiles } from '../../../libs/scenaria/splits/saved.ts';
import { getJob, InvalidTransition, jobByRequest, type Job } from '../../../libs/scenaria/queue/index.ts';

// Only fixed operator-facing messages belong here. Never include object keys,
// IDs, paths, validation input or subprocess output.
export class RecoveryError extends Error {}

type Index = ReadonlyMap<string, string>;

export function validateResult(tx: Snapshot, project: string, result: JobResult, revisions: Index, job?: Job) {
  if (result.kind === 'build' && revisions.get(result.revisionId) !== project) {
    throw new RecoveryError('Build result revision missing from job project');
  }
  if (result.kind === 'tries') {
    if (!job) throw new RecoveryError('Tries result missing job context');
    try {
      validateTriesResult(tx, project, job.id, result);
    } catch (error) {
      if (error instanceof MissingReference || error instanceof InvalidTransition) {
        throw new RecoveryError('Invalid tries result');
      }
      throw error;
    }
    return;
  }
  const links = result.kind === 'concept' ? [result.conceptId, result.thumbnailId]
    : result.kind === 'candidate' ? [result.variantId] : result.kind === 'splitStage' ? Object.values(result.pictures)
    : result.kind === 'split' ? splitFiles(result.split) : result.kind === 'repair' ? splitFiles(result.repaired)
    : result.kind === 'build' && result.split ? [...result.previews, ...splitFiles(result.split)] : result.previews;
  // Every finished split can be shown later, so each layer needs its record too.
  const split = result.kind === 'repair' ? result.repaired : 'split' in result ? result.split : undefined;
  const layers = split ? Object.values(split.layers) : [];
  if (links.some(id => id && !hasFile(tx, project, id)) || layers.some(id => !findArtwork(tx, project, id))) {
    throw new RecoveryError('Missing job output');
  }
}

/** A corrected split belongs to the split that the marked revision shows, and keeps its concept and method. */
export function validateRepair(tx: Snapshot, { projectId, payload }: Job, result: Extract<JobResult, { kind: 'repair' }>) {
  const asked = JobPayload.parse(payload);
  const splits = savedSplits(tx, projectId), repairs = savedRepairs(tx, projectId), split = splits.find(({ id }) => id === result.of);
  const row = asked.kind === 'repairSplit' ? tx.get(`SELECT document ->> '$.grid.maskId' AS mask FROM scene_revisions WHERE id=?`, asked.revisionId) : undefined;
  const askedFill = asked.kind === 'repairSplit' && 'fill' in asked ? asked.fill : undefined;
  if (!split || !row || asked.kind !== 'repairSplit' || asked.layer !== result.layer || askedFill !== result.fill
    || shownLayers(String(row.mask), splits, repairs)?.of !== split.id
    // The mask's ID tells which layers a scene shows, so no other split or correction can have it.
    || [...splits, ...repairs.map(({ repaired }) => repaired)].filter(({ input }) => input.reelMask === result.repaired.input.reelMask).length !== 1
    || ((result.layer === 'frame' || result.layer === 'panel') && !split.layers[result.layer])
    || !(result.fill ? isFillLayer(result.layer) : isEdgeLayer(result.layer))
    || (['frame', 'panel'] as const).some(name => !result.repaired.layers[name] !== !split.layers[name])
    || result.repaired.conceptId !== split.conceptId || result.repaired.method !== split.method) {
    throw new RecoveryError('Corrected split does not match its job');
  }
  // Only the layers' records name the picture that the model painted for a fill.
  const [named, ...others] = Object.values(result.repaired.layers).map(id => findArtwork(tx, projectId, id)?.settings.fill);
  if (others.some(other => other !== named)
    || (result.fill ? typeof named !== 'string' || findArtwork(tx, projectId, named)?.variant.assetId !== 'split-fill' : named !== undefined)) {
    throw new RecoveryError('Filled split does not match its picture');
  }
}

export function validateJournal(tx: Snapshot, projects: Index, revisions: Index) {
  const missingRevisions = new Set(revisions.keys());
  const cursors = new Map<string, number>();
  // Keep small job fields available for the whole scan. Only Chat needs the
  // full job payload, which can be large and shared by many state events.
  const jobs = new Map(tx.all(`SELECT j.project,j.id,j.state,j.job -> '$.progress' AS progress,r.result
    FROM worker_jobs j LEFT JOIN job_results r ON r.project=j.project AND r.job=j.id`)
    .map(row => [String(row.id), row]));
  const states = new Map<string, { state: string; progress: number }>();
  const results = new Map<string, JobResult>();
  // Initial publication writes a result at revision one. Only subsequent
  // draft changes and approvals write concept events.
  const drafts = new Map(tx.all(`SELECT project,concept,draft ->> '$.plan.planRevision' AS revision
    FROM concept_drafts`).map(row => [`${String(row.project)}:${String(row.concept)}`, { revision: Number(row.revision), latest: 1 }]));
  const approvals = new Map<string, string | null>();
  for (const row of tx.all(`SELECT project,concept,job,frozen ->> '$.approval.planRevision' AS revision
    FROM concept_approvals`)) {
    const key = `${String(row.project)}:${String(row.concept)}:${String(row.revision)}`;
    if (approvals.has(key)) throw new RecoveryError('Multiple approvals for the same draft revision');
    approvals.set(key, row.job === null ? null : String(row.job));
  }
  // A missing last event leaves no sequence gap. Require openings for recorded
  // submissions, but allow legacy queue entries created without Chat.
  const unopened = new Set(tx.all(`
    SELECT job FROM concept_requests
    UNION ALL SELECT job FROM concept_approvals WHERE job IS NOT NULL
    UNION ALL SELECT job FROM refinements
    UNION ALL SELECT id FROM worker_jobs WHERE job ->> '$.payload.kind' IN ('retryElement','splitAgain','repairSplit','step')
  `).map(row => String(row.job)));
  const latest = new Map<string, string>();
  const stepPicks = new Map<string, { requestId: string; choice: PickChoice } | null>();
  const publishedPicks = new Map<string, PickChoice>();
  const chatPicks = new Map<string, PickChoice>();
  const publishedPickOrder = new Map<string, { requestId: string; choice: PickChoice }[]>();
  const chatPickOrder = new Map<string, { requestId: string; choice: PickChoice }[]>();
  // project_chat references (project, sequence). Compare its original entry with
  // the typed event so neither copy can silently redirect a retry or selection.
  for (const row of tx.all(`SELECT e.project,e.sequence,e.payload,c.entry FROM event_journal e
    LEFT JOIN project_chat c ON c.project=e.project AND c.sequence=e.sequence
    ORDER BY e.project,e.sequence`)) {
    const project = String(row.project);
    if (!projects.has(project)) throw new RecoveryError('Event has no owning project');
    const payload: unknown = JSON.parse(String(row.payload));
    const { event, sequence } = ProjectEvent.parse({ projectId: project, sequence: row.sequence, event: payload });
    if (sequence !== (cursors.get(project) ?? 0) + 1) throw new RecoveryError('Gap in project journal');
    cursors.set(project, sequence);
    if ((event.type === 'chat') !== (row.entry !== null)) throw new RecoveryError('Missing or misplaced chat record');
    if (event.type === 'revision') {
      if (event.sceneId !== projects.get(project) || revisions.get(event.revisionId) !== project) {
        throw new RecoveryError('Revision event outside its scene');
      }
      missingRevisions.delete(event.revisionId);
    } else if (event.type === 'concept') {
      const key = `${project}:${event.conceptId}`;
      const draft = drafts.get(key);
      if (!draft || event.planRevision > draft.revision) {
        throw new RecoveryError('Concept event has no matching draft');
      }
      // A save advances the revision. Confirmation repeats it. A disabled
      // approval can be submitted later, so only a repeat after the build's
      // opening Chat entry counts as evidence of submission.
      if (draft.latest === event.planRevision) {
        const approval = `${key}:${event.planRevision}`;
        const job = approvals.get(approval);
        if (job === null || (job !== undefined && !unopened.has(job))) approvals.delete(approval);
      }
      draft.latest = event.planRevision;
    } else {
      if (jobs.get(event.jobId)?.project !== project) throw new RecoveryError('Event has no job in its project');
      if (event.type === 'job') states.set(event.jobId, event);
      if (event.type === 'result') {
        validateResult(tx, project, event.result, revisions, getJob(tx, project, event.jobId));
        results.set(event.jobId, event.result);
        if (event.result.kind === 'tries') {
          if (event.result.pick) {
            const pickKey = `${event.jobId}:${event.result.pick.requestId}`;
            if (publishedPicks.has(pickKey)) {
              throw new RecoveryError('Duplicate pick request ID');
            }
            const priorPick = stepPicks.get(event.jobId) ?? null;
            if (!isDeepStrictEqual(event.result.pick.replaces, priorPick?.choice ?? null)) {
              throw new RecoveryError('Pick replacement does not match prior pick');
            }
            if (event.result.pick.replaces === null) {
              if (event.result.pick.replacesRequestId !== undefined) {
                throw new RecoveryError('Initial pick must not set replacesRequestId');
              }
            } else if (event.result.pick.replacesRequestId !== undefined) {
              if (!priorPick || event.result.pick.replacesRequestId !== priorPick.requestId) {
                throw new RecoveryError('Pick replacement request ID does not match prior pick');
              }
            }
            stepPicks.set(event.jobId, { requestId: event.result.pick.requestId, choice: event.result.pick.choice });
            publishedPicks.set(pickKey, event.result.pick.choice);
            const list = publishedPickOrder.get(event.jobId) ?? [];
            list.push({ requestId: event.result.pick.requestId, choice: event.result.pick.choice });
            publishedPickOrder.set(event.jobId, list);
          } else if (stepPicks.has(event.jobId)) {
            throw new RecoveryError('Published pick erased by later result');
          }
        }
      }
      if (event.type !== 'chat') continue;
      const job = getJob(tx, project, event.jobId)!;
      const entry = { ...event };
      Reflect.deleteProperty(entry, 'type');
      if (entry.comparisonId !== job.comparisonId || entry.requestId !== job.requestId || entry.attempt > job.attempt
        || !isDeepStrictEqual(JSON.parse(String(row.entry)), entry)) {
        throw new RecoveryError('Chat record does not match its job and event');
      }
      if ((entry.message.kind === 'comparisonIssue' && !job.comparisonId)
        || (entry.message.kind === 'issue' && job.comparisonId)) throw new RecoveryError('Invalid issue type');
      const opening = unopened.delete(job.id);
      if (opening && (entry.attempt !== 1
        || !isDeepStrictEqual(entry.message, requestMessage(JobPayload.parse(job.payload), job.requestId)))) {
        throw new RecoveryError('Invalid opening chat record');
      }
      if (event.message.kind !== 'action') continue;
      const action = event.message.action;
      if ((action.kind === 'refine' || action.kind === 'select')
        && (revisions.get(action.revisionId) !== project || !hasFile(tx, project, action.variantId)
          || (action.kind === 'select' && !hasFile(tx, project, action.candidateId)))) {
        throw new RecoveryError('Chat artwork action outside its project');
      }
      if (action.kind === 'build' && !opening) {
        const payload = JobPayload.parse(job.payload);
        if (payload.kind !== 'build' || payload.approval.approvalId !== action.approvalId) {
          throw new RecoveryError('Chat action does not match its job');
        }
      }
      if (action.kind === 'repairSplit' && revisions.get(action.revisionId) !== project) {
        throw new RecoveryError('Chat artwork action outside its project');
      }
      if (action.kind === 'step') {
        const payload = JobPayload.parse(job.payload);
        if (!opening || payload.kind !== 'step' || payload.step !== action.step || payload.firstJobId !== action.firstJobId) {
          throw new RecoveryError('Chat action does not match its job');
        }
      }
      if ((action.kind === 'splitAgain' || action.kind === 'repairSplit') && !opening) {
        throw new RecoveryError('Chat action does not match its job');
      }
      if (action.kind === 'pickTry') {
        const first = getJob(tx, project, action.firstJobId);
        const firstPayload = first && JobPayload.safeParse(first.payload).data;
        if (!first || event.jobId !== action.firstJobId || firstPayload?.kind !== 'step' || firstPayload.firstJobId !== undefined) {
          throw new RecoveryError('Chat pick action missing first step job');
        }
        if (action.choice.kind === 'try') {
          const { jobId: choiceJobId, variantId } = action.choice;
          const choiceJob = getJob(tx, project, choiceJobId);
          const choicePayload = choiceJob && JobPayload.safeParse(choiceJob.payload).data;
          const row = choiceJob ? tx.get('SELECT result FROM job_results WHERE project=? AND job=?', project, choiceJob.id) : undefined;
          const choiceResult = row ? JobResult.parse(JSON.parse(String(row.result))) : undefined;
          if (!choiceJob || choicePayload?.kind !== 'step'
            || (choicePayload.firstJobId ?? choiceJob.id) !== action.firstJobId
            || !hasFile(tx, project, variantId) || !findArtwork(tx, project, variantId)
            || !choiceResult || choiceResult.kind !== 'tries'
            || !choiceResult.tries.some(t => t.status === 'ready' && t.variantId === variantId)) {
            throw new RecoveryError('Chat artwork action outside its project');
          }
        }
        const chatKey = `${action.firstJobId}:${action.requestId}`;
        if (chatPicks.has(chatKey)) {
          throw new RecoveryError('Duplicate chat pick request ID');
        }
        chatPicks.set(chatKey, action.choice);
        const list = chatPickOrder.get(action.firstJobId) ?? [];
        list.push({ requestId: action.requestId, choice: action.choice });
        chatPickOrder.set(action.firstJobId, list);
      }
      if (action.kind === 'retryElement') {
        if (!opening) throw new RecoveryError('Invalid retry opening');
        // The journal records creation order. Queue turns change on every transition.
        latest.set(`${project}:${action.issueId}`, job.id);
      }
    }
  }
  if (missingRevisions.size) throw new RecoveryError('Missing revision event');
  if (unopened.size) throw new RecoveryError('Job missing opening chat record');
  if (approvals.size) throw new RecoveryError('Missing approval event');
  for (const draft of drafts.values()) {
    if (draft.latest !== draft.revision) throw new RecoveryError('Draft differs from latest concept event');
  }
  // Queue reservations can change without an event, but state transitions
  // (including pauses and interruptions on restore) and publications cannot.
  for (const [id, row] of jobs) {
    const latestState = states.get(id);
    if (!latestState || latestState.state !== row.state || latestState.progress !== Number(row.progress)) {
      throw new RecoveryError('Job differs from latest state event');
    }
    const result: unknown = row.result === null ? undefined : JSON.parse(String(row.result));
    if (!isDeepStrictEqual(results.get(id), result)) throw new RecoveryError('Job differs from latest result event');
  }
  for (const row of tx.all('SELECT project,issue,job FROM issue_retries')) {
    const key = `${String(row.project)}:${String(row.issue)}`;
    if (latest.get(key) !== row.job) throw new RecoveryError('Issue retry does not match latest job');
    latest.delete(key);
  }
  if (latest.size) throw new RecoveryError('Missing issue retry pointer');
  for (const [key, choice] of chatPicks) {
    if (!isDeepStrictEqual(publishedPicks.get(key), choice)) {
      throw new RecoveryError('Chat pick action does not match published pick');
    }
  }
  for (const [key, choice] of publishedPicks) {
    if (!isDeepStrictEqual(chatPicks.get(key), choice)) {
      throw new RecoveryError('Published pick missing matching chat action');
    }
  }
  for (const jobId of new Set([...publishedPickOrder.keys(), ...chatPickOrder.keys()])) {
    if (!isDeepStrictEqual(publishedPickOrder.get(jobId) ?? [], chatPickOrder.get(jobId) ?? [])) {
      throw new RecoveryError('Pick history order disagrees with chat actions');
    }
  }
}

export function validateConcepts(tx: Snapshot, projects: Index) {
  // Jobs from before migration 1400 can exist without a concept_requests row.
  for (const row of tx.all(`SELECT c.job,c.initial_project,j.project FROM concept_requests c
    JOIN worker_jobs j ON j.id=c.job`)) {
    const job = getJob(tx, String(row.project), String(row.job));
    if (!job || (row.initial_project !== null && row.initial_project !== job.projectId)
      || !ConceptRequest.safeParse(job.payload).success) {
      throw new RecoveryError('Concept request does not match its project and job');
    }
    conceptWorkflow(tx, job.id);
  }
  for (const row of tx.all('SELECT project,concept,draft FROM concept_drafts')) {
    const project = String(row.project);
    const { jobId, plan, references } = ConceptDraft.parse(JSON.parse(String(row.draft)));
    const job = getJob(tx, project, jobId);
    if (plan.projectId !== project || plan.sceneId !== projects.get(project) || plan.conceptId !== row.concept
      || !job || !ConceptRequest.safeParse(job.payload).success
      || !tx.get(`SELECT 1 FROM job_results WHERE project=? AND job=?
        AND result ->> '$.conceptId'=?`, project, jobId, plan.conceptId)
      || references.some(id => !hasFile(tx, project, id))) {
      throw new RecoveryError('Concept draft does not match its project, job or artwork');
    }
  }
  for (const row of tx.all(`SELECT a.*,d.draft FROM concept_approvals a
    JOIN concept_drafts d ON d.project=a.project AND d.concept=a.concept`)) {
    const project = String(row.project);
    const frozen = FrozenApproval.parse(JSON.parse(String(row.frozen)));
    const { approval, references } = frozen;
    const requested = jobByRequest(tx, project, String(row.request));
    // Before request IDs were reserved for all job types, a later retry or
    // refinement could reuse an unsubmitted approval's ID. Never disregard
    // an actual build, a recorded job link or a current approval.
    const kind = requested && JobPayload.safeParse(requested.payload).data?.kind;
    const legacyReuse = row.superseded === 1 && row.job === null && (kind === 'retryElement' || kind === 'refine');
    const job = legacyReuse ? undefined : requested;
    if (approval.projectId !== project || approval.sceneId !== projects.get(project)
      || approval.conceptId !== row.concept || approval.approvalId !== row.id
      || references.some(id => !hasFile(tx, project, id))
      || (job?.id ?? null) !== row.job || (job && !isDeepStrictEqual(job.payload, frozen))) {
      throw new RecoveryError('Frozen approval does not match its project, job or artwork');
    }
    // A plan can be edited before its build is submitted. Superseded approvals
    // keep the original frozen input even if they never had a job.
    const draft = ConceptDraft.parse(JSON.parse(String(row.draft)));
    if (row.superseded === 0) {
      if (!isDeepStrictEqual(draft.plan, approval) || !isDeepStrictEqual(draft.references, references)) {
        throw new RecoveryError('Current approval differs from concept draft');
      }
    } else if (row.superseded !== 1 || draft.plan.approvalId === approval.approvalId
      || draft.plan.planRevision <= approval.planRevision) {
      throw new RecoveryError('Inconsistent concept approval history');
    }
  }
}
