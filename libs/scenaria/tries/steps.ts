import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { findArtwork } from '../artwork/index.ts';
import {
  defaultSymbolSettings, formatSymbolSheetPrompt, GamePlan, Id, JobPayload, JobResult, MoreTriesInput, PickTryInput,
  ProjectEvent, Region, StepJob, SYMBOL_SETTINGS_VERSION, SymbolLook, TriesResult, WholeGameDisabled,
  type Dimensions, type JobState, type StepArea, TryEntry, type TryPick,
} from '../contracts/index.ts';
import {
  appendChat, MissingReference, publishResult, readJob, submitJob,
} from '../jobs/index.ts';
import type { Snapshot, Transaction } from '../persistence/src/index.ts';
import { getJob, InvalidTransition, jobByRequest, retryWarning } from '../queue/index.ts';
import { firstStepJobId } from './index.ts';

const TERMINAL_STATES = new Set<JobState>(['completed', 'cancelled', 'blocked', 'failed']);

export class OutdatedStepVersionError extends InvalidTransition {}

const StoredPieceSchema = z.object({
  index: z.number().int().nonnegative(),
  rawId: z.string(),
  finishedId: z.string(),
  shadowId: z.string(),
  region: Region,
  touchesEdge: z.boolean().optional(),
});

const StoredSettingsSchema = z.object({
  pieces: z.array(StoredPieceSchema).optional(),
  look: SymbolLook.optional(),
  symbolNames: z.array(z.string()).optional(),
  countStatus: z.string().optional(),
  warning: z.string().optional(),
});
export interface StepTryPiece {
  index: number;
  rawId: string;
  finishedId: string;
  shadowId: string;
  dimensions: Dimensions;
  region: Region;
  touchesEdge?: boolean;
}

export interface StepTryDetails {
  pieces?: StepTryPiece[];
  look?: SymbolLook;
  symbolNames?: string[];
  countStatus?: string;
  warning?: string;
}

export interface StepJobSummary {
  id: string;
  requestId: string;
  state: JobState;
  progress: number;
  attempt: number;
  pauseRequested: boolean;
  warning: string | null;
  tries: TryEntry[];
  details?: Record<string, StepTryDetails>;
}

export interface StepSummary {
  firstJobId: string;
  step: string;
  pick: TryPick | null;
  plan?: GamePlan;
  look?: SymbolLook;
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
        ...(payload.look !== undefined && { look: payload.look }),
        ...(payload.areas !== undefined && { areas: payload.areas }),
        jobs: [],
      };
      byFirst.set(firstJobId, summary);
    }
    const tries = triesResult?.tries ?? [];
    const details: Record<string, StepTryDetails> = {};
    for (const entry of tries) {
      if (entry.status !== 'ready') continue;
      const art = findArtwork(tx, project, entry.variantId);
      const parsedSettings = StoredSettingsSchema.safeParse(art?.settings).data;
      if (!parsedSettings) continue;
      const pieces: StepTryPiece[] | undefined = parsedSettings.pieces?.map(p => {
        const finishedArt = findArtwork(tx, project, p.finishedId);
        const fileRow = finishedArt
          ? undefined
          : tx.get('SELECT width, height FROM artwork_files WHERE project = ? AND id = ? LIMIT 1', project, p.finishedId) as { width?: number; height?: number } | undefined;
        const dimensions = finishedArt?.variant.crop.output
          ?? (typeof fileRow?.width === 'number' && typeof fileRow?.height === 'number'
            ? { width: fileRow.width, height: fileRow.height }
            : { width: p.region.width, height: p.region.height });
        return {
          index: p.index,
          rawId: p.rawId,
          finishedId: p.finishedId,
          shadowId: p.shadowId,
          dimensions,
          region: p.region,
          ...(p.touchesEdge !== undefined && { touchesEdge: p.touchesEdge }),
        };
      });
      if (pieces || parsedSettings.look || parsedSettings.symbolNames || parsedSettings.countStatus || parsedSettings.warning) {
        details[entry.variantId] = {
          ...(pieces && { pieces }),
          ...(parsedSettings.look && { look: parsedSettings.look }),
          ...(parsedSettings.symbolNames && { symbolNames: parsedSettings.symbolNames }),
          ...(parsedSettings.countStatus && { countStatus: parsedSettings.countStatus }),
          ...(parsedSettings.warning && { warning: parsedSettings.warning }),
        };
      }
    }
    summary.jobs.push({
      id: job.id,
      requestId: job.requestId,
      state: job.state,
      progress: job.progress,
      attempt: job.attempt,
      pauseRequested: job.pauseRequested,
      warning: job.state === 'interrupted' ? retryWarning : null,
      tries,
      ...(Object.keys(details).length > 0 && { details }),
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

export const RETRY_SET_PREFIX = 'retrySet__';

export function parseRetrySetRequestId(
  requestId: string,
): { targetJobId: string; tryIndex: number; clientRequestId: string } | undefined {
  if (!requestId.startsWith(RETRY_SET_PREFIX)) return undefined;
  const parts = requestId.slice(RETRY_SET_PREFIX.length).split('__');
  if (parts.length !== 3) return undefined;
  const [targetJobId, rawIndex, clientRequestId] = parts;
  const tryIndex = Number(rawIndex);
  if (!targetJobId || !clientRequestId || !Id.safeParse(targetJobId).success
    || !Number.isInteger(tryIndex) || tryIndex < 1 || tryIndex > 3 || !Id.safeParse(clientRequestId).success) {
    return undefined;
  }
  return { targetJobId, tryIndex, clientRequestId };
}

export const RetryFailedSetInput = z.strictObject({
  requestId: Id.max(64).refine(v => !v.includes('__'), 'Invalid requestId'),
  tryIndex: z.int().min(1).max(3),
});
export type RetryFailedSetInput = z.infer<typeof RetryFailedSetInput>;

export function requestMoreTries(
  tx: Transaction,
  project: string,
  jobId: string,
  input: MoreTriesInput,
  options?: { wholeGame?: boolean },
) {
  if (!options?.wholeGame) throw new WholeGameDisabled('wholeGame is disabled');
  const parsed = MoreTriesInput.parse(input);
  if (parsed.requestId.startsWith(RETRY_SET_PREFIX)) {
    throw new InvalidTransition('Reserved requestId prefix');
  }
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

export function retryFailedSet(
  tx: Transaction,
  project: string,
  jobId: string,
  input: RetryFailedSetInput,
  options?: { wholeGame?: boolean },
) {
  if (!options?.wholeGame) throw new WholeGameDisabled('wholeGame is disabled');
  const parsed = RetryFailedSetInput.parse(input);
  if (parsed.requestId.startsWith(RETRY_SET_PREFIX)) {
    throw new InvalidTransition('Reserved requestId prefix');
  }
  const targetJob = getJob(tx, project, jobId);
  if (!targetJob) throw new MissingReference();
  const targetPayload = JobPayload.safeParse(targetJob.payload).data;
  if (!targetPayload || targetPayload.kind !== 'step' || targetPayload.operation.kind !== 'symbolSheet') {
    throw new InvalidTransition('Target job is not a symbol sheet step');
  }
  const { firstJob, firstPayload } = resolveStep(tx, project, jobId);
  if (firstPayload.operation.kind === 'symbolSheet'
    && firstPayload.operation.promptVersion !== defaultSymbolSettings.version) {
    throw new OutdatedStepVersionError('This symbol step uses an older prompt version and cannot retry a set. Please start it again.');
  }

  const targetTries = targetJob.checkpoint !== null
    ? (z.object({ tries: z.array(TryEntry) }).safeParse(targetJob.checkpoint).data?.tries ?? [])
    : [];
  const entry = targetTries.find(t => t.index === parsed.tryIndex);
  const maxSlots = parseRetrySetRequestId(targetJob.requestId) ? 1 : targetPayload.count;
  const failedSlot = entry?.status === 'failed'
    || (!entry && (targetJob.state === 'failed' || targetJob.state === 'blocked') && parsed.tryIndex <= maxSlots);
  if (!failedSlot) {
    throw new InvalidTransition('Target set is not failed');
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

  const namespacedRequestId = `${RETRY_SET_PREFIX}${targetJob.id}__${parsed.tryIndex}__${parsed.requestId}`;
  const prior = jobByRequest(tx, project, namespacedRequestId);
  if (prior) {
    if (prior.comparisonId !== undefined || !isDeepStrictEqual(prior.payload, nextPayload)) {
      throw new InvalidTransition('Request ID reused with different payload');
    }
    return readJob(tx, project, prior.id);
  }

  for (const stepJob of stepJobs(tx, project, firstJob.id)) {
    const target = parseRetrySetRequestId(stepJob.requestId);
    if (!target || target.targetJobId !== targetJob.id || target.tryIndex !== parsed.tryIndex) continue;
    if (!TERMINAL_STATES.has(stepJob.state)) {
      throw new InvalidTransition('Set retry is already in progress');
    }
    const stepTries = stepJob.checkpoint !== null
      ? (z.object({ tries: z.array(TryEntry) }).safeParse(stepJob.checkpoint).data?.tries ?? [])
      : [];
    if (stepTries.length > 0 || stepJob.state === 'blocked' || stepJob.state === 'failed') {
      throw new InvalidTransition('Target set has already been superseded');
    }
  }

  ensureStepSettled(tx, project, firstJob.id);
  return submitJob(tx, project, namespacedRequestId, nextPayload, null, undefined, options);
}

export const StartSymbolSheetInput = z.strictObject({
  requestId: Id.max(128),
  sourceId: Id,
  plan: GamePlan,
  look: SymbolLook,
  boardState: z.enum(['with_symbols', 'empty_reels']).default('empty_reels'),
  hasFigure: z.boolean().default(true),
  boardOpening: Region.optional(),
});
export type StartSymbolSheetInput = z.infer<typeof StartSymbolSheetInput>;

export function startSymbolSheetStep(
  tx: Transaction,
  project: string,
  input: StartSymbolSheetInput,
  options?: { wholeGame?: boolean },
) {
  if (!options?.wholeGame) throw new WholeGameDisabled('wholeGame is disabled');
  const parsed = StartSymbolSheetInput.parse(input);
  if (parsed.requestId.startsWith(RETRY_SET_PREFIX)) {
    throw new InvalidTransition('Reserved requestId prefix');
  }
  const srcArt = findArtwork(tx, project, parsed.sourceId);
  if (!srcArt) throw new MissingReference();
  if (srcArt.workflow.id !== 'flux-concept') {
    throw new InvalidTransition('Source artwork is not an eligible concept');
  }
  const expectedIds = parsed.plan.conceptSymbols ?? parsed.plan.symbols.slice(0, 6).map(s => s.id);
  const byId = new Map(parsed.plan.symbols.map(s => [s.id, s]));
  const expectedSyms = expectedIds.map(id => byId.get(id)).filter((s): s is NonNullable<typeof s> => s !== undefined);
  if (expectedSyms.length !== 6) {
    throw new InvalidTransition('Expected 6 symbols');
  }
  const symbolNames = expectedSyms.map(s => s.name);
  const symbolShapes = expectedSyms.map(s => s.shape ?? null);
  const hasAnyShape = symbolShapes.some(s => s !== null);
  const prompt = formatSymbolSheetPrompt({
    symbolNames,
    ...(hasAnyShape && { symbolShapes }),
    look: parsed.look,
    boardState: parsed.boardState,
    hasFigure: parsed.hasFigure,
  });
  const payload = StepJob.parse({
    kind: 'step',
    step: 'symbol-sheet',
    workflow: { id: 'flux-symbol-sheet', version: 'v1' },
    count: 3,
    plan: parsed.plan,
    look: parsed.look,
    settingsVersion: SYMBOL_SETTINGS_VERSION,
    operation: {
      kind: 'symbolSheet',
      sourceId: parsed.sourceId,
      dimensions: srcArt.variant.crop.output,
      outputDimensions: { width: 1152, height: 672 },
      promptVersion: SYMBOL_SETTINGS_VERSION,
      prompt,
      look: parsed.look,
      boardState: parsed.boardState,
      hasFigure: parsed.hasFigure,
      symbolNames,
      ...(hasAnyShape && { symbolShapes }),
      ...(parsed.boardOpening && { boardOpening: parsed.boardOpening }),
    },
  });
  const prior = jobByRequest(tx, project, parsed.requestId);
  if (prior) {
    if (prior.comparisonId !== undefined || !isDeepStrictEqual(prior.payload, payload)) {
      throw new InvalidTransition('Request ID reused with different payload');
    }
    return readJob(tx, project, prior.id);
  }
  return submitJob(tx, project, parsed.requestId, payload, null, undefined, options);
}
