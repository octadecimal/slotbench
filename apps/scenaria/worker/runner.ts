import { setTimeout as delay } from 'node:timers/promises';
import { withStagedArtwork } from '../../../libs/scenaria/artwork/index.ts';
import { isConceptLayerOperation, isSymbolStageOperation, OperationInput, StepJob, type ImageOperations, type OperationResult, type ReportOperationSteps, type Workflow } from '../../../libs/scenaria/contracts/index.ts';
import { writeLiveSteps } from '../../../libs/scenaria/jobs/progress.ts';
import type { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import {
  beginDispatch, controlJob, currentClaim, releaseReservation, reserveNext, settle,
  type Claim, type Decision, type Job, type Outcome, type Publisher,
} from '../../../libs/scenaria/queue/index.ts';
import { parseRetrySetRequestId } from '../../../libs/scenaria/tries/steps.ts';
import { runOperation } from './index.ts';
import { InvalidLayerArtwork, ReelAreaRefused } from '../../../libs/scenaria/provider/layers.ts';
import { isFillWorkflow } from '../../../libs/scenaria/provider/workflows.ts';
import { missingNames, missingSentence } from '../../../libs/scenaria/splits/models.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';

type Database = ReturnType<typeof openDatabase>;
type Provider = ImageOperations;
type LocalStep = { local(): Promise<Decision> };
export interface Handler extends Publisher {
  // `later` holds the workflows of the steps after this one, when none may start without them all.
  input(job: Job): (Omit<OperationInput, 'requestId'> & { later?: Workflow[] }) | LocalStep;
  prepare(job: Job, result: OperationResult): Promise<Decision>;
  /** Another way to go on when the picture has no reel area. Without one the job stops. */
  refused?(job: Job): Decision | undefined;
}
interface Options {
  now?: () => number;
  timeoutMs?: number;
  probeTimeoutMs?: number;
  pollMs?: number;
  jobId?: string;
}

function isBusy(error: unknown) {
  return error instanceof Error && 'errcode' in error
    && typeof error.errcode === 'number' && (error.errcode & 0xff) === 5;
}

type RetryPolicy =
  | { kind: 'poll'; signal: AbortSignal }
  | { kind: 'reserve'; signal: AbortSignal }
  | { kind: 'settle'; stillOwned: () => boolean };

// A cancellation poll is a pure SELECT and may restart in a fresh snapshot.
// A write callback or a failed commit must never be replayed.
async function transaction<Tx, T>(
  open: <R>(work: (tx: Tx) => R) => R, work: (tx: Tx) => T,
  policy?: RetryPolicy,
): Promise<T | undefined> {
  let wait = 10;
  for (let attempt = 0; ; attempt++) {
    if (policy?.kind === 'reserve' && policy.signal.aborted) return;
    let entered = false;
    try {
      return open(tx => {
        entered = true;
        return work(tx);
      });
    } catch (error) {
      if (!isBusy(error) || (entered && policy?.kind !== 'poll')) throw error;
      if (policy?.kind === 'settle') {
        if (!policy.stillOwned()) return;
      } else if (attempt >= 3) {
        if (policy?.kind === 'reserve') return;
        throw error;
      }
      await delay(wait, undefined, policy?.kind === 'poll' ? { signal: policy.signal } : {});
      wait = Math.min(wait * 2, 250);
    }
  }
}

// A provider may ignore abort or never reply. Only the winner returns to the
// commit path. Observe cancellation from a separate API connection during I/O.
async function bounded<T>(
  db: Database, job: Claim, timeout: number, work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const { signal } = controller;
  const timer = setTimeout(() => controller.abort(), timeout);
  const polling = new AbortController();
  const pollClaim = () => { void checkClaim(); };
  let poll = setTimeout(pollClaim, 250);
  async function checkClaim() {
    try {
      const active = await transaction(db.read, tx => currentClaim(tx, job),
        { kind: 'poll', signal: polling.signal });
      if (!active) controller.abort();
    } catch (error) {
      // A busy snapshot says nothing about ownership. The operation deadline
      // still applies and publication always checks the claim in a write.
      if (!polling.signal.aborted && !isBusy(error)) controller.abort(error);
    }
    if (!signal.aborted && !polling.signal.aborted) poll = setTimeout(pollClaim, 250);
  }
  try {
    const aborted = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => {
        const reason: unknown = signal.reason;
        reject(reason instanceof Error ? reason : new Error('Worker operation aborted', { cause: reason }));
      }, { once: true });
    });
    return await Promise.race([work(signal), aborted]);
  } finally {
    clearTimeout(timer);
    clearTimeout(poll);
    polling.abort();
  }
}

/** Stops the job. A stage of a split or a missing concept dependency also names the model. */
async function missing(provider: Provider, { operation }: OperationInput, workflow: Workflow,
  reason: 'unknown_workflow' | 'missing_dependency'): Promise<Decision> {
  if ((operation.kind === 'concept' && reason !== 'missing_dependency')
    || (!isConceptLayerOperation(operation) && !isSymbolStageOperation(operation)
      && operation.kind !== 'reelArea' && operation.kind !== 'concept' && !isFillWorkflow(workflow))) {
    return { kind: 'blocked', reason };
  }
  const found = await provider.dependencies?.(workflow).catch(() => undefined);
  return { kind: 'blocked', reason, message: missingSentence(missingNames(workflow, found?.missingFiles ?? [])) };
}

async function perform(
  db: Database, reserved: Claim, provider: Provider | undefined, handler: Handler, options: Options,
  start: () => Promise<Claim | undefined>,
): Promise<Outcome> {
  const step = handler.input(reserved);
  if ('local' in step) {
    if (!await start()) return { kind: 'yield' };
    return step.local();
  }
  if (!provider) return { kind: 'offline' };
  const { later = [], ...request } = step;
  const input = OperationInput.parse({ ...request, requestId: reserved.claim });
  try {
    const statuses = await bounded(db, reserved, options.probeTimeoutMs ?? 5000, signal =>
      Promise.all([input.workflow, ...later].map(async workflow => ({ workflow, status: provider.probe
        ? await provider.probe(workflow, signal) : await provider.available(workflow) ? 'ready' : 'offline' }))));
    for (const { workflow, status } of statuses) {
      if (status !== 'ready' && status !== 'offline') return await missing(provider, input, workflow, status);
    }
    if (statuses.some(({ status }) => status === 'offline')) return { kind: 'offline' };
  } catch {
    return { kind: 'offline' };
  }
  const job = await start();
  if (!job) return { kind: 'yield' };

  // Distinguish a returned result rejected by the shared boundary from a
  // transport error. Only an explicit provider guarantee permits redispatch.
  let received = false;
  let result: OperationResult;
  try {
    result = await bounded(db, job, options.timeoutMs ?? 30 * 60_000, signal =>
      runOperation({
        available: workflow => provider.available(workflow),
        async run(request, abort) {
          let reporting = true;
          const report: ReportOperationSteps = steps => {
            if (!reporting || signal.aborted) return;
            try {
              db.write(tx => writeLiveSteps(tx, job, steps));
            } catch (error) {
              if (!isBusy(error)) console.warn('Could not record live job progress');
            }
          };
          try {
            const response = await provider.run(request, abort, request.operation.kind === 'concept' ? report : undefined);
            received = true;
            return response;
          } finally {
            reporting = false;
          }
        },
      }, input, signal));
  } catch (error) {
    if (received) return { kind: 'reject' };
    if (error instanceof InvalidLayerArtwork) return { kind: 'blocked', reason: 'invalid_artwork' };
    // Another seed hardly ever finds a reel area where this one didn't.
    if (error instanceof ReelAreaRefused) return handler.refused?.(job) ?? { kind: 'blocked', message: error.message };
    if (error && typeof error === 'object' && 'kind' in error) {
      if (error.kind === 'missing_dependency') return missing(provider, input, input.workflow, 'missing_dependency');
      if (error.kind === 'unavailable') return { kind: 'offline' };
      if (error.kind === 'failed') return { kind: 'reject' };
    }
    return { kind: 'interrupted' };
  }
  return handler.prepare(job, result);
}

export async function runTurn(
  db: Database, provider: Provider | undefined, handler: Handler, options: Options & { signal?: AbortSignal } = {},
) {
  return withStagedArtwork(() => dispatchTurn(db, provider, handler, options));
}

async function dispatchTurn(
  db: Database, provider: Provider | undefined, handler: Handler, options: Options & { signal?: AbortSignal },
) {
  const now = options.now ?? Date.now;
  const job = await transaction(db.write, tx => reserveNext(tx, now(), options.probeTimeoutMs, options.jobId),
    options.signal && { kind: 'reserve', signal: options.signal });
  if (!job) return false;
  let started = false;
  const start = async () => {
    const running = await transaction(db.write, tx => beginDispatch(tx, job, now()));
    started = !!running;
    return running;
  };
  // Keep the outcome in memory while waiting for a writer. A fresh snapshot
  // lets cancellation end the wait, but only settle can authorize publication.
  const commit = (outcome: Outcome) => transaction(db.write, tx => {
    const settled = settle(tx, job, outcome, handler, now());
    if (settled && (settled.state === 'queued' || settled.state === 'paused')
      && settled.progress > 0 && settled.progress < 1
      && parseRetrySetRequestId(settled.requestId)) {
      const parsedPayload = StepJob.safeParse(settled.payload).data;
      if (parsedPayload?.operation.kind === 'symbolSheet' && parsedPayload.firstJobId !== undefined) {
        return controlJob(tx, settled.projectId, settled.id, { kind: 'cancel' });
      }
    }
    return settled;
  }, {
    kind: 'settle',
    stillOwned() {
      try {
        return !!db.read(tx => currentClaim(tx, job, now()));
      } catch (error) {
        if (!isBusy(error)) throw error;
        return true;
      }
    },
  });
  try {
    const outcome = await perform(db, job, provider, handler, options, start);
    await commit(outcome);
  } catch (error) {
    if (!started && isBusy(error)) {
      // No provider or local step started. If cleanup is also busy, the
      // reservation will expire without changing progress or the retry budget.
      try {
        await transaction(db.write, tx => releaseReservation(tx, job));
      } catch (cleanupError) {
        if (!isBusy(cleanupError)) throw cleanupError;
      }
      return false;
    }
    // Unexpected handler or publication failures roll back all writes. Never
    // silently rerun a step whose provider may already have done the work.
    await commit({ kind: 'interrupted' });
    throw error;
  }
  return true;
}

async function waitForWork(ms: number, signal: AbortSignal) {
  try {
    await delay(ms, undefined, { signal });
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}

// Graceful shutdown finishes the current step. No API or browser connection
// participates in dispatch, backoff, or publication.
export async function runWorker(
  db: Database, provider: Provider | undefined, handler: Handler, signal: AbortSignal, options: Options = {},
) {
  // Even an up-to-date schema needs a writer. Migration rolls back as a
  // unit and has no job callbacks, so a busy attempt can safely restart.
  let wait = 10;
  while (!signal.aborted) {
    try {
      db.migrate(appMigrations);
      break;
    } catch (error) {
      if (!isBusy(error)) throw error;
    }
    await waitForWork(wait, signal);
    wait = Math.min(wait * 2, 250);
  }
  while (!signal.aborted) {
    if (!await runTurn(db, provider, handler, { ...options, signal })) {
      await waitForWork(options.pollMs ?? 250, signal);
    }
  }
}
