import { isDeepStrictEqual } from 'node:util';
import {
  defaultSymbolSettings, JobPayload, JobResult, MoreTriesInput, PickTryInput, ProjectEvent, StepJob, TriesResult,
  WholeGameDisabled, type GamePlan, type JobState, type StepArea, type TryEntry, type TryPick,
} from '../contracts/index.ts';
import {
  appendChat, MissingReference, publishResult, readJob, submitJob,
} from '../jobs/index.ts';
import type { Snapshot, Transaction } from '../persistence/src/index.ts';
import { getJob, InvalidTransition, jobByRequest, retryWarning } from '../queue/index.ts';
import { firstStepJobId } from './index.ts';

const TERMINAL_STATES = new Set<JobState>(['completed', 'cancelled', 'blocked', 'failed']);

export class OutdatedStepVersionError extends InvalidTransition {}

export interface StepJobSummary {
  id: string;
  requestId: string;
  state: JobState;
  progress: number;
  attempt: number;
  pauseRequested: boolean;
  warning: string | null;
  tries: TryEntry[];
}

export interface StepSummary {
  firstJobId: string;
  step: string;
  pick: TryPick | null;
  plan?: GamePlan;
  areas?: StepArea[];
  jobs: StepJobSummary[];
}

function resolveStep(tx: Snapshot, project: string, jobId: string) {
  const job = getJob(tx, project, jobId);
  if (!job) throw new MissingReference();
  const payload = JobPayload.safeParse(job.payload).data;
  if (!payload || payload.kind !== 'step') {
    throw new InvalidTransition('Job is not a step');
  }
  const firstJobId = firstStepJobId(job, payload);
  const firstJob = firstJobId === job.id ? job : getJob(tx, project, firstJobId);
  if (!firstJob) throw new MissingReference();
  const firstPayload = JobPayload.safeParse(firstJob.payload).data;
  if (!firstPayload || firstPayload.kind !== 'step' || firstPayload.firstJobId !== undefined) {
    throw new InvalidTransition('Invalid first step job');
  }
  return { firstJob, firstPayload };
}

function stepJobs(tx: Snapshot, project: string, firstJobId: string) {
  const rows = tx.all(
    `SELECT id FROM worker_jobs
     WHERE project = ? AND job ->> '$.payload.kind' = 'step'
       AND COALESCE(job ->> '$.payload.firstJobId', id) = ?
     ORDER BY rowid`,
    project, firstJobId,
  );
  return rows.map(row => getJob(tx, project, String(row.id))!);
}

function ensureStepSettled(tx: Snapshot, project: string, firstJobId: string) {
  for (const job of stepJobs(tx, project, firstJobId)) {
    if (!TERMINAL_STATES.has(job.state)) {
      throw new InvalidTransition('Step still has an active job');
    }
  }
}

export function listSteps(
  tx: Snapshot,
  project: string,
  options?: { wholeGame?: boolean },
): { projectId: string; steps: StepSummary[] } {
  if (!options?.wholeGame) throw new WholeGameDisabled('wholeGame is disabled');
  const rows = tx.all(
    `SELECT j.id, r.result FROM worker_jobs j
     LEFT JOIN job_results r ON r.project = j.project AND r.job = j.id
     WHERE j.project = ? AND j.job ->> '$.payload.kind' = 'step'
     ORDER BY j.rowid`,
    project,
  );
  const byFirst = new Map<string, StepSummary>();
  for (const row of rows) {
    const job = getJob(tx, project, String(row.id));
    if (!job) continue;
    const payload = StepJob.parse(job.payload);
    const firstJobId = firstStepJobId(job, payload);
    const parsedResult = row.result ? JobResult.parse(JSON.parse(String(row.result))) : undefined;
    const triesResult = parsedResult?.kind === 'tries' ? parsedResult : undefined;
    let summary = byFirst.get(firstJobId);
    if (!summary) {
      summary = {
        firstJobId,
        step: payload.step,
        pick: triesResult?.pick ?? null,
        ...(payload.plan !== undefined && { plan: payload.plan }),
        ...(payload.areas !== undefined && { areas: payload.areas }),
        jobs: [],
      };
      byFirst.set(firstJobId, summary);
    }
    summary.jobs.push({
      id: job.id,
      requestId: job.requestId,
      state: job.state,
      progress: job.progress,
      attempt: job.attempt,
      pauseRequested: job.pauseRequested,
      warning: job.state === 'interrupted' ? retryWarning : null,
      tries: triesResult?.tries ?? [],
    });
  }
  return { projectId: project, steps: [...byFirst.values()] };
}

export function pickStepTry(
  tx: Transaction,
  project: string,
  jobId: string,
  input: PickTryInput,
  options?: { wholeGame?: boolean },
) {
  if (!options?.wholeGame) throw new WholeGameDisabled('wholeGame is disabled');
  const parsed = PickTryInput.parse(input);
  const { firstJob, firstPayload } = resolveStep(tx, project, jobId);

  if (parsed.replaces === null && parsed.replacesRequestId !== undefined && parsed.replacesRequestId !== null) {
    throw new InvalidTransition('Initial pick cannot specify replacesRequestId');
  }
  const replacesRequestId = parsed.replaces === null ? undefined : parsed.replacesRequestId ?? undefined;

  const historical = tx.get(
    `SELECT payload FROM event_journal WHERE project = ?
      AND payload ->> '$.type' = 'result'
      AND payload ->> '$.jobId' = ?
      AND payload ->> '$.result.kind' = 'tries'
      AND payload ->> '$.result.pick.requestId' = ? LIMIT 1`,
    project, firstJob.id, parsed.requestId,
  );
  if (historical) {
    const histEvent = ProjectEvent.shape.event.parse(JSON.parse(String(historical.payload)));
    if (histEvent.type !== 'result' || histEvent.result.kind !== 'tries' || !histEvent.result.pick
      || !isDeepStrictEqual(histEvent.result.pick.choice, parsed.choice)
      || !isDeepStrictEqual(histEvent.result.pick.replaces, parsed.replaces)
      || histEvent.result.pick.replacesRequestId !== replacesRequestId) {
      throw new InvalidTransition('Pick request ID reused with different payload');
    }
    return readJob(tx, project, firstJob.id);
  }

  ensureStepSettled(tx, project, firstJob.id);

  const row = tx.get('SELECT result FROM job_results WHERE project = ? AND job = ?', project, firstJob.id);
  const priorResult = row ? JobResult.parse(JSON.parse(String(row.result))) : undefined;
  if (priorResult && priorResult.kind !== 'tries') {
    throw new InvalidTransition('First job result is not tries');
  }
  if (priorResult?.pick && parsed.replaces === null) {
    if (isDeepStrictEqual(priorResult.pick.choice, parsed.choice)) {
      return readJob(tx, project, firstJob.id);
    }
    throw new InvalidTransition('Step already has a conflicting pick');
  }
  const baseResult: TriesResult = priorResult ?? {
    kind: 'tries',
    step: firstPayload.step,
    firstJobId: firstJob.id,
    tries: [],
  };

  publishResult(tx, project, firstJob.id, {
    ...baseResult,
    pick: {
      requestId: parsed.requestId,
      choice: parsed.choice,
      replaces: parsed.replaces,
      ...(replacesRequestId !== undefined && { replacesRequestId }),
      pickedAt: new Date().toISOString(),
    },
  });
  appendChat(tx, project, firstJob.id, {
    kind: 'action',
    action: {
      kind: 'pickTry',
      requestId: parsed.requestId,
      firstJobId: firstJob.id,
      choice: parsed.choice,
    },
  });
  return readJob(tx, project, firstJob.id);
}

export function requestMoreTries(
  tx: Transaction,
  project: string,
  jobId: string,
  input: MoreTriesInput,
  options?: { wholeGame?: boolean },
) {
  if (!options?.wholeGame) throw new WholeGameDisabled('wholeGame is disabled');
  const parsed = MoreTriesInput.parse(input);
  const { firstJob, firstPayload } = resolveStep(tx, project, jobId);
  if (firstPayload.operation.kind === 'enlargeBoard') {
    throw new InvalidTransition('Deterministic single-try step cannot request more tries');
  }
  const isOldSymbolSheet = firstPayload.operation.kind === 'symbolSheet'
    && firstPayload.operation.promptVersion !== defaultSymbolSettings.version;
  const isOldNamedConcept = firstPayload.operation.kind === 'concept'
    && (firstPayload.step === 'symbol-concept' || firstPayload.look !== undefined || firstPayload.settingsVersion !== undefined)
    && firstPayload.settingsVersion !== defaultSymbolSettings.version;
  if (isOldSymbolSheet || isOldNamedConcept) {
    throw new OutdatedStepVersionError('This symbol step uses an older prompt version and cannot request more tries. Please start it again.');
  }

  const nextPayload: StepJob = {
    kind: 'step',
    step: firstPayload.step,
    firstJobId: firstJob.id,
    workflow: firstPayload.workflow,
    operation: firstPayload.operation,
    count: 3,
    ...(firstPayload.plan !== undefined && { plan: firstPayload.plan }),
    ...(firstPayload.areas !== undefined && { areas: firstPayload.areas }),
    ...(firstPayload.look !== undefined && { look: firstPayload.look }),
    ...(firstPayload.settingsVersion !== undefined && { settingsVersion: firstPayload.settingsVersion }),
  };

  const prior = jobByRequest(tx, project, parsed.requestId);
  if (prior) {
    if (prior.comparisonId !== undefined || !isDeepStrictEqual(prior.payload, nextPayload)) {
      throw new InvalidTransition('Request ID reused with different payload');
    }
    return readJob(tx, project, prior.id);
  }

  ensureStepSettled(tx, project, firstJob.id);
  return submitJob(tx, project, parsed.requestId, nextPayload, null, undefined, options);
}
