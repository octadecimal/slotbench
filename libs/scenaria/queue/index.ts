import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { EventEnvelope, Id, JobState } from '../contracts/index.ts';
import { appendEvent, type Migration, type Snapshot, type Transaction } from '../persistence/src/index.ts';

// Keep the validated job snapshot together. Only scheduling and lookup fields need indexes.
export const queueMigrations: readonly Migration[] = [{
  id: 800,
  sql: `
    CREATE TABLE worker_jobs (
      job TEXT NOT NULL CHECK (json_valid(job)),
      turn INTEGER NOT NULL,
      id TEXT GENERATED ALWAYS AS (job ->> '$.id') NOT NULL UNIQUE,
      project TEXT GENERATED ALWAYS AS (job ->> '$.projectId') NOT NULL,
      request TEXT GENERATED ALWAYS AS (job ->> '$.requestId') NOT NULL,
      state TEXT GENERATED ALWAYS AS (job ->> '$.state') NOT NULL,
      ready_at INTEGER GENERATED ALWAYS AS (job ->> '$.readyAt') NOT NULL,
      UNIQUE (project, request)
    ) STRICT;
    CREATE INDEX worker_turn ON worker_jobs(turn);
    CREATE INDEX worker_ready ON worker_jobs(turn, ready_at) WHERE state IN ('queued', 'waiting');
  `,
}];

const count = z.int().nonnegative();
const BlockReason = z.enum(['unknown_workflow', 'missing_dependency', 'rejected_output', 'detached_output', 'invalid_artwork']);
const Job = z.strictObject({
  id: Id, projectId: Id, requestId: Id, comparisonId: Id.optional(), payload: z.json(),
  state: JobState, progress: z.number().min(0).max(1), checkpoint: z.json(),
  retryContext: z.json().optional(),
  blockedReason: BlockReason.optional(),
  attempt: z.int().positive(), claim: Id.nullable(), pauseRequested: z.boolean(),
  reservedUntil: count.default(0),
  retries: count, stepRetries: count, probes: count, readyAt: count,
});
export type Job = Readonly<z.infer<typeof Job>>;
export type Claim = Job & { claim: string };

function parse(row: ReturnType<Snapshot['get']>) {
  return row && Job.parse(JSON.parse(String(row.job)));
}

export function getJob(tx: Snapshot, project: string, id: string): Job | undefined {
  return parse(tx.get('SELECT job FROM worker_jobs WHERE project = ? AND id = ?', project, id));
}

export function projectJobs(tx: Snapshot, project: string): Job[] {
  return tx.all('SELECT job FROM worker_jobs WHERE project = ? ORDER BY rowid', project)
    .map(row => parse(row)!);
}

function save(tx: Transaction, next: Job, previousState?: Job['state']): Job {
  const job = Job.parse(next);
  const encoded = JSON.stringify(job);
  if (!isDeepStrictEqual(next, JSON.parse(encoded))) throw new Error('Job must round-trip through JSON');
  // BEGIN IMMEDIATE serializes both allocation of the next turn and the state transition.
  tx.run(`INSERT INTO worker_jobs(job, turn)
    VALUES (?, (SELECT COALESCE(MAX(turn), 0) + 1 FROM worker_jobs))
    ON CONFLICT(id) DO UPDATE SET job = excluded.job, turn = excluded.turn`, encoded);
  const { id: jobId, projectId, state, progress } = job;
  // Probe reservations and repeated offline backoff only change internal fields.
  if (state === previousState) return job;
  const event = EventEnvelope.shape.event.parse({ type: 'job', jobId, state, progress });
  appendEvent(tx, projectId, JSON.stringify(event));
  return job;
}

export function jobByRequest(tx: Snapshot, projectId: string, requestId: string) {
  return parse(tx.get(
    'SELECT job FROM worker_jobs WHERE project = ? AND request = ?', projectId, requestId));
}

export function enqueue(tx: Transaction, projectId: string, requestId: string, payload: Job['payload'],
  checkpoint: Job['checkpoint'] = null, comparisonId?: string) {
  const existing = jobByRequest(tx, projectId, requestId);
  if (existing) {
    if (!isDeepStrictEqual(existing.payload, payload)) throw new Error('Request ID reused with different payload');
    return existing;
  }
  return save(tx, {
    id: randomUUID(), projectId, requestId, ...(comparisonId && { comparisonId }), payload, state: 'queued', progress: 0, checkpoint,
    attempt: 1, claim: null, reservedUntil: 0, pauseRequested: false,
    retries: 0, stepRetries: 0, probes: 0, readyAt: 0,
  });
}

export function enqueueCompleted(tx: Transaction, projectId: string, requestId: string, payload: Job['payload'],
  checkpoint: Job['checkpoint'] = null) {
  const existing = jobByRequest(tx, projectId, requestId);
  if (existing) {
    if (!isDeepStrictEqual(existing.payload, payload)) throw new Error('Request ID reused with different payload');
    return existing;
  }
  return save(tx, {
    id: randomUUID(), projectId, requestId, payload, state: 'completed', progress: 1, checkpoint,
    attempt: 1, claim: null, reservedUntil: 0, pauseRequested: false,
    retries: 0, stepRetries: 0, probes: 0, readyAt: 0,
  });
}

export const retryWarning = 'Previous work may still be running. Retrying can run the operation again.';
export type Control =
  | { kind: 'cancel' | 'pause' | 'resume' | 'dismiss' }
  | { kind: 'retry'; attempt: number; acknowledged: boolean };

export class InvalidTransition extends Error {}

export function retryMissingDependency(tx: Transaction, project: string, id: string) {
  const job = getJob(tx, project, id);
  if (job?.state !== 'blocked' || job.blockedReason !== 'missing_dependency') throw new InvalidTransition();
  const next = { ...job, state: 'queued' as const, readyAt: 0 };
  delete next.blockedReason;
  return save(tx, next);
}

export function controlJob(tx: Transaction, project: string, id: string, command: Control) {
  const job = getJob(tx, project, id);
  if (!job) throw new Error('Unknown job');
  const { state } = job;
  switch (command.kind) {
    case 'pause':
      if (state === 'running') return save(tx, { ...job, pauseRequested: true });
      if (state === 'queued' || state === 'waiting') {
        return save(tx, { ...job, state: 'paused', claim: null, reservedUntil: 0 });
      }
      break;
    case 'resume':
      if (state === 'paused') return save(tx, { ...job, state: job.probes ? 'waiting' : 'queued' });
      if (state === 'running' && job.pauseRequested) return save(tx, { ...job, pauseRequested: false });
      break;
    case 'cancel':
      if (['queued', 'waiting', 'running', 'paused'].includes(state)) {
        return save(tx, { ...job, state: 'cancelled', claim: null, reservedUntil: 0, pauseRequested: false });
      }
      break;
    case 'dismiss':
      if (state === 'interrupted') return save(tx, { ...job, state: 'cancelled' });
      break;
    case 'retry':
      if (state === 'interrupted' && command.attempt === job.attempt && command.acknowledged === true) {
        return save(tx, { ...job, state: 'queued', attempt: job.attempt + 1 });
      }
      break;
  }
  throw new InvalidTransition(`Cannot ${command.kind} a ${state} job`);
}

// Only a probe reservation expires. Replacing its token and checking it at
// dispatch both run under BEGIN IMMEDIATE, so at most one worker may start.
export function reserveNext(tx: Transaction, now: number, probeTimeoutMs = 5000, jobId?: string): Claim | undefined {
  const job = parse(jobId
    ? tx.get(`SELECT job FROM worker_jobs
      WHERE id = ? AND state IN ('queued', 'waiting') AND ready_at <= ?
        AND COALESCE(job ->> '$.reservedUntil', 0) <= ?
      LIMIT 1`, jobId, now, now)
    : tx.get(`SELECT job FROM worker_jobs
      WHERE state IN ('queued', 'waiting') AND ready_at <= ?
        AND COALESCE(job ->> '$.reservedUntil', 0) <= ?
      ORDER BY turn LIMIT 1`, now, now));
  if (!job) return;
  const claim = randomUUID();
  // Leave room for four SQLite lock waits after a slow probe.
  const reservedUntil = now + probeTimeoutMs + 10_000;
  return { ...save(tx, { ...job, claim, reservedUntil }, job.state), claim };
}

export function currentClaim(tx: Snapshot, claimed: Claim, now?: number) {
  const job = getJob(tx, claimed.projectId, claimed.id);
  if (!job || job.claim !== claimed.claim || job.attempt !== claimed.attempt) return;
  if (job.state === 'running' || now === undefined || now < job.reservedUntil) return job;
}

// The worker sends the opaque claim as the provider request ID. A reservation
// is insufficient authority to resolve a project's private files.
export function runningClaim(tx: Snapshot, requestId: string): Claim | undefined {
  const job = parse(tx.get(`SELECT job FROM worker_jobs
    WHERE state = 'running' AND job ->> '$.claim' = ?`, requestId));
  if (job?.claim === requestId) return { ...job, claim: requestId };
}

export function releaseReservation(tx: Transaction, reserved: Claim) {
  const job = currentClaim(tx, reserved);
  if (!job || (job.state !== 'queued' && job.state !== 'waiting')) return;
  save(tx, { ...job, claim: null, reservedUntil: 0 }, job.state);
}

export function beginDispatch(tx: Transaction, reserved: Claim, now = Date.now()): Claim | undefined {
  const job = currentClaim(tx, reserved, now);
  if (!job || (job.state !== 'queued' && job.state !== 'waiting')) return;
  return { ...save(tx, { ...job, state: 'running', reservedUntil: 0 }), claim: reserved.claim };
}

// Direct callers that need no probe may reserve and start in one transaction.
export function claimNext(tx: Transaction, now: number): Claim | undefined {
  const job = reserveNext(tx, now);
  return job && beginDispatch(tx, job, now);
}

export type Advance = { kind: 'advance'; progress: number; checkpoint: Job['checkpoint'] };
export type Decision = Advance | { kind: 'reject'; retryContext?: Job['checkpoint'] }
  // `message` tells the artist why, in words fit for Chat.
  | { kind: 'blocked'; reason?: z.infer<typeof BlockReason>; message?: string };
export type Outcome = Decision | { kind: 'offline' | 'interrupted' | 'yield' };
export interface Publisher {
  stopped?(tx: Transaction, job: Job, now: number, reason?: z.infer<typeof BlockReason>, message?: string): 'blocked' | void;
  maxStepRetries?(job: Job): number;
  // Optional work may be skipped after rejection. Its checkpoint still
  // requires normal publication authority and retains the job retry count.
  exhausted?(job: Job): Advance | undefined;
  canPublish(tx: Snapshot, job: Job, step: Advance): boolean;
  publish(tx: Transaction, job: Job, step: Advance): undefined;
}

export function settle(
  tx: Transaction, claimed: Claim, outcome: Outcome,
  publisher: Publisher, now: number,
) {
  const job = currentClaim(tx, claimed, now);
  if (!job) return;
  if (job.state !== 'running' && (outcome.kind === 'advance' || outcome.kind === 'reject')) return;
  const released = { ...job, claim: null, reservedUntil: 0, pauseRequested: false, readyAt: 0, probes: 0 };
  const next = job.pauseRequested ? 'paused' : 'queued';
  const advance = (step: Advance) => {
    if (step.progress < released.progress) throw new Error('Job progress cannot move backwards');
    if (publisher.canPublish(tx, job, step) !== true) return save(tx, { ...released, state: 'blocked' });
    publisher.publish(tx, job, step);
    delete released.retryContext;
    return save(tx, { ...released, state: step.progress === 1 ? 'completed' : next,
      checkpoint: step.checkpoint, progress: step.progress, stepRetries: 0 });
  };
  switch (outcome.kind) {
    case 'yield':
      return save(tx, { ...released, state: next });
    case 'offline': {
      const delay = Math.min(60_000, 1_000 * 2 ** job.probes);
      return save(tx, { ...released, state: job.pauseRequested ? 'paused' : 'waiting',
        probes: job.probes + 1, readyAt: now + delay }, job.state);
    }
    case 'interrupted':
    case 'blocked':
      if (outcome.kind === 'blocked') publisher.stopped?.(tx, job, now, outcome.reason, outcome.message);
      return save(tx, { ...released, state: outcome.kind,
        ...(outcome.kind === 'blocked' && outcome.reason && { blockedReason: outcome.reason }) });
    case 'reject':
      if (outcome.retryContext !== undefined) released.retryContext = outcome.retryContext;
      if (job.stepRetries >= (publisher.maxStepRetries?.(job) ?? 2) || job.retries >= 6) {
        const step = publisher.exhausted?.(job);
        if (step) return advance(step);
        const state = publisher.stopped?.(tx, job, now, 'rejected_output') === 'blocked' ? 'blocked' : 'failed';
        return save(tx, { ...released, state });
      }
      return save(tx, { ...released, state: next, retries: job.retries + 1, stepRetries: job.stepRetries + 1 });
    case 'advance': return advance(outcome);
  }
}
