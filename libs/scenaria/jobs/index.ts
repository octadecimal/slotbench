import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { hasFile, findArtwork } from '../artwork/index.ts';
import { BuiltScene } from '../contracts/scene.ts';
import {
  ChatEntry, ChatMessage, ChatPage, JobPayload, JobResult, JobSnapshot, JobView, ProjectEvent,
  type JobControl,
} from '../contracts/jobs.ts';
import { WholeGameDisabled, type PickChoice, type StepJob, type TriesResult } from '../contracts/tries.ts';
import {
  appendEvent, latestSequence, type Migration, type Snapshot, type Transaction,
} from '../persistence/src/index.ts';
import { isDesignProcessing } from '../provider/design.ts';
import { localConceptWorkflowDefault, lookupLayer } from '../provider/workflows.ts';
import { splitFiles, type SavedSplit, type SplitRepair } from '../splits/saved.ts';
import { defaultSymbolSettings, validExecutableSymbolSheet } from '../contracts/symbol-settings.ts';
import { trySeed } from '../tries/index.ts';
import {
  controlJob, enqueue, getJob, InvalidTransition, jobByRequest, projectJobs, retryWarning, type Job,
} from '../queue/index.ts';

export const jobMigrations: readonly Migration[] = [{
  id: 1300,
  sql: `
    CREATE TABLE project_chat (
      project TEXT NOT NULL, sequence INTEGER NOT NULL, entry TEXT NOT NULL,
      issue TEXT GENERATED ALWAYS AS (entry ->> '$.message.issueId'),
      PRIMARY KEY (project, sequence), UNIQUE (project, issue),
      FOREIGN KEY (project, sequence) REFERENCES event_journal(project, sequence)
    ) STRICT;
    CREATE TABLE job_results (
      project TEXT NOT NULL, job TEXT NOT NULL, result TEXT NOT NULL,
      PRIMARY KEY (project, job)
    ) STRICT;
    CREATE TABLE issue_retries (
      project TEXT NOT NULL, issue TEXT NOT NULL, job TEXT NOT NULL,
      PRIMARY KEY (project, issue),
      FOREIGN KEY (project, issue) REFERENCES project_chat(project, issue)
    ) STRICT;
  `,
}];

export class MissingReference extends Error {}

function requireJob(tx: Snapshot, project: string, id: string) {
  const job = getJob(tx, project, id);
  if (!job) throw new MissingReference();
  return job;
}

// Each issueId identifies one published report, even if the same flaw persists.
// Use reportIssue for fresh IDs. A retry's input ID only locates its source report.
export function appendChat(tx: Transaction, project: string, jobId: string, input: ChatMessage) {
  const { requestId, attempt, comparisonId } = requireJob(tx, project, jobId);
  // Comparison issues are inspectable, but never offer a single-member rerun.
  const message = ChatMessage.parse(comparisonId && input.kind === 'issue'
    ? { ...input, kind: 'comparisonIssue' } : input);
  if (message.kind === 'action' && message.action.kind === 'pickTry') {
    const prior = tx.get(`SELECT entry FROM project_chat WHERE project = ?
      AND entry ->> '$.jobId' = ?
      AND entry ->> '$.message.kind' = 'action'
      AND entry ->> '$.message.action.kind' = 'pickTry'
      AND entry ->> '$.message.action.requestId' = ? LIMIT 1`,
    project, jobId, message.action.requestId);
    if (prior) {
      const priorEntry = ChatEntry.omit({ sequence: true }).parse(JSON.parse(String(prior.entry)));
      if (!isDeepStrictEqual(priorEntry.message, message)) throw new InvalidTransition();
      return;
    }
  }
  const entry = { jobId, requestId, comparisonId, attempt, message };
  const sequence = appendEvent(tx, project, JSON.stringify({ type: 'chat', ...entry }));
  tx.run('INSERT INTO project_chat(project, sequence, entry) VALUES (?, ?, ?)',
    project, sequence, JSON.stringify(entry));
}

type IssueDetails = Omit<Extract<ChatMessage, { kind: 'issue' }>, 'kind' | 'issueId'>;

export function reportIssue(tx: Transaction, project: string, jobId: string, details: IssueDetails) {
  const issueId = randomUUID();
  appendChat(tx, project, jobId, { ...details, kind: 'issue', issueId });
  return issueId;
}

export function chatHistory(tx: Snapshot, project: string, before = Number.MAX_SAFE_INTEGER, limit = 50) {
  const rows = tx.all(`SELECT sequence, entry FROM project_chat
    WHERE project = ? AND sequence < ? ORDER BY sequence DESC LIMIT ?`, project, before, limit + 1);
  const entries = rows.slice(0, limit).reverse().map(journalEntry);
  return ChatPage.parse({ entries, before: rows.length > limit ? entries[0]!.sequence : null });
}

function journalEntry(row: NonNullable<ReturnType<Snapshot['get']>>) {
  const entry: unknown = JSON.parse(String(row.entry));
  return { sequence: row.sequence, ...(typeof entry === 'object' && entry) };
}

function checkFiles(tx: Snapshot, project: string, ids: string[]) {
  if (ids.some(id => !hasFile(tx, project, id))) throw new MissingReference();
}

function projectRevision(tx: Snapshot, project: string, revision: string) {
  const row = tx.get(`SELECT document FROM scene_revisions r JOIN scenes s ON r.scene = s.id
    WHERE s.project_id = ? AND r.id = ?`, project, revision);
  if (!row) throw new MissingReference();
  return BuiltScene.parse(JSON.parse(String(row.document)));
}

function validatePickChoice(
  tx: Snapshot, project: string, firstJobId: string, firstPayload: StepJob, choice: PickChoice, currentJobId: string, currentResult: TriesResult,
) {
  const isSixSymbolStep = firstPayload.operation.kind === 'symbolSheet' || firstPayload.operation.kind === 'enlargeBoard';
  if (choice.kind === 'keep') {
    if (isSixSymbolStep) throw new InvalidTransition();
    return;
  }
  const choiceJob = requireJob(tx, project, choice.jobId);
  const choicePayload = JobPayload.parse(choiceJob.payload);
  if (choicePayload.kind !== 'step' || (choicePayload.firstJobId ?? choiceJob.id) !== firstJobId) {
    throw new InvalidTransition();
  }
  checkFiles(tx, project, [choice.variantId]);
  if (!findArtwork(tx, project, choice.variantId)) throw new MissingReference();
  const choiceResult = choiceJob.id === currentJobId
    ? currentResult
    : (() => {
      const row = tx.get('SELECT result FROM job_results WHERE project = ? AND job = ?', project, choiceJob.id);
      return row ? JobResult.parse(JSON.parse(String(row.result))) : undefined;
    })();
  if (!choiceResult || choiceResult.kind !== 'tries'
    || !choiceResult.tries.some(t => t.status === 'ready' && t.variantId === choice.variantId)) {
    throw new InvalidTransition();
  }
  if (isSixSymbolStep || choice.symbols !== undefined) {
    if (!choice.symbols) throw new InvalidTransition();
    const entries = Object.entries(choice.symbols);
    if (entries.length !== 6) throw new InvalidTransition();
    if (firstPayload.plan) {
      const expected = firstPayload.plan.conceptSymbols ?? firstPayload.plan.symbols.slice(0, 6).map(s => s.id);
      if (expected.length !== 6 || new Set(expected).size !== 6) throw new InvalidTransition();
      const expectedSet = new Set(expected);
      if (!entries.every(([id]) => expectedSet.has(id))) throw new InvalidTransition();
    }
    const usedPieces = new Set<string>();
    for (const [, sym] of entries) {
      const key = `${sym.variantId}:${sym.pieceIndex}`;
      if (usedPieces.has(key)) throw new InvalidTransition();
      usedPieces.add(key);
      const symJob = requireJob(tx, project, sym.jobId);
      const symPayload = JobPayload.parse(symJob.payload);
      if (symPayload.kind !== 'step' || (symPayload.firstJobId ?? symJob.id) !== firstJobId) {
        throw new InvalidTransition();
      }
      const symResult = symJob.id === currentJobId
        ? currentResult
        : (() => {
          const row = tx.get('SELECT result FROM job_results WHERE project = ? AND job = ?', project, symJob.id);
          return row ? JobResult.parse(JSON.parse(String(row.result))) : undefined;
        })();
      if (!symResult || symResult.kind !== 'tries'
        || !symResult.tries.some(t => t.status === 'ready' && t.variantId === sym.variantId)) {
        throw new InvalidTransition();
      }
      checkFiles(tx, project, [sym.variantId, sym.finishedId, sym.shadowId]);
      const symArt = findArtwork(tx, project, sym.variantId);
      if (!symArt) throw new MissingReference();
      const pieces = Array.isArray(symArt.settings.pieces) ? symArt.settings.pieces : [];
      const matched = pieces.find(
        (p): p is { index: number; finishedId: string; shadowId: string } =>
          typeof p === 'object' && p !== null && !Array.isArray(p)
          && p.index === sym.pieceIndex && p.finishedId === sym.finishedId && p.shadowId === sym.shadowId,
      );
      if (!matched) throw new InvalidTransition();
    }
  }
}

export function validateTriesResult(tx: Snapshot, project: string, jobId: string, result: TriesResult) {
  const owner = requireJob(tx, project, jobId);
  const ownerPayload = JobPayload.parse(owner.payload);
  if (ownerPayload.kind !== 'step' || ownerPayload.step !== result.step
    || (ownerPayload.firstJobId ?? owner.id) !== result.firstJobId) {
    throw new InvalidTransition();
  }
  const first = requireJob(tx, project, result.firstJobId);
  const firstPayload = JobPayload.parse(first.payload);
  if (firstPayload.kind !== 'step' || firstPayload.step !== result.step || firstPayload.firstJobId !== undefined) {
    throw new MissingReference();
  }
  if (result.pick && result.firstJobId !== jobId) {
    throw new InvalidTransition();
  }
  const readyEntries = result.tries.filter((t): t is Extract<typeof t, { status: 'ready' }> => t.status === 'ready');
  checkFiles(tx, project, readyEntries.map(t => t.variantId));
  for (const entry of readyEntries) {
    const art = findArtwork(tx, project, entry.variantId);
    if (!art) throw new MissingReference();
    if (entry.seed !== trySeed(jobId, entry.index)
      || !isDeepStrictEqual(art.workflow, ownerPayload.workflow)
      || art.settings.step !== ownerPayload.step
      || art.settings.tryIndex !== entry.index
      || art.settings.seed !== entry.seed) {
      throw new InvalidTransition();
    }
  }
  const failedWithArt = result.tries.filter((t): t is Extract<typeof t, { status: 'failed' }> & { variantId: string } =>
    t.status === 'failed' && t.variantId !== undefined);
  checkFiles(tx, project, failedWithArt.map(t => t.variantId));
  for (const entry of failedWithArt) {
    const art = findArtwork(tx, project, entry.variantId);
    if (!art) throw new MissingReference();
    if (entry.seed !== trySeed(jobId, entry.index)
      || !isDeepStrictEqual(art.workflow, ownerPayload.workflow)
      || art.settings.step !== ownerPayload.step
      || art.settings.tryIndex !== entry.index
      || art.settings.seed !== entry.seed) {
      throw new InvalidTransition();
    }
  }
  if (result.pick) {
    validatePickChoice(tx, project, result.firstJobId, firstPayload, result.pick.choice, jobId, result);
    if (result.pick.replaces) {
      validatePickChoice(tx, project, result.firstJobId, firstPayload, result.pick.replaces, jobId, result);
    }
  }
}

// Call in the worker's guarded publication transaction. A staged build may update previews.
export function publishResult(tx: Transaction, project: string, jobId: string, input: JobResult) {
  requireJob(tx, project, jobId);
  const result = JobResult.parse(input);
  switch (result.kind) {
    case 'concept':
      checkFiles(tx, project, [result.conceptId, ...result.thumbnailId ? [result.thumbnailId] : []]);
      break;
    case 'buildPreview': checkFiles(tx, project, result.previews); break;
    case 'splitStage': checkFiles(tx, project, Object.values(result.pictures)); break;
    case 'build':
      projectRevision(tx, project, result.revisionId);
      checkFiles(tx, project, [...result.previews, ...result.split ? splitFiles(result.split) : []]);
      break;
    case 'split': checkFiles(tx, project, splitFiles(result.split)); break;
    case 'repair': checkFiles(tx, project, splitFiles(result.repaired)); break;
    case 'candidate': checkFiles(tx, project, [result.variantId]); break;
    case 'tries': {
      validateTriesResult(tx, project, jobId, result);
      const priorRow = tx.get('SELECT result FROM job_results WHERE project = ? AND job = ?', project, jobId);
      const priorResult = priorRow ? JobResult.parse(JSON.parse(String(priorRow.result))) : undefined;
      if (result.pick) {
        const historical = tx.get(`SELECT payload FROM event_journal WHERE project = ?
          AND payload ->> '$.type' = 'result'
          AND payload ->> '$.jobId' = ?
          AND payload ->> '$.result.kind' = 'tries'
          AND payload ->> '$.result.pick.requestId' = ? LIMIT 1`,
        project, jobId, result.pick.requestId);
        if (historical) {
          const histEvent = ProjectEvent.shape.event.parse(JSON.parse(String(historical.payload)));
          if (histEvent.type !== 'result' || histEvent.result.kind !== 'tries' || !histEvent.result.pick
            || !isDeepStrictEqual(histEvent.result.pick.choice, result.pick.choice)
            || !isDeepStrictEqual(histEvent.result.pick.replaces, result.pick.replaces)
            || histEvent.result.pick.replacesRequestId !== result.pick.replacesRequestId) {
            throw new InvalidTransition();
          }
          return;
        }
        const priorPick = priorResult?.kind === 'tries' ? priorResult.pick : undefined;
        if (priorPick) {
          if (!isDeepStrictEqual(result.pick.replaces, priorPick.choice)
            || result.pick.replacesRequestId !== priorPick.requestId) {
            throw new InvalidTransition();
          }
        } else if (result.pick.replaces !== null || result.pick.replacesRequestId !== undefined) {
          throw new InvalidTransition();
        }
      } else if (priorResult?.kind === 'tries' && priorResult.pick) {
        throw new InvalidTransition();
      }
      break;
    }
  }
  tx.run(`INSERT INTO job_results(project, job, result) VALUES (?, ?, ?)
    ON CONFLICT(project, job) DO UPDATE SET result = excluded.result`, project, jobId, JSON.stringify(result));
  appendEvent(tx, project, JSON.stringify({ type: 'result', jobId, result }));
}

function view(tx: Snapshot, job: Job) {
  const { projectId, id, requestId, state, progress, attempt, pauseRequested } = job;
  const row = tx.get('SELECT result FROM job_results WHERE project = ? AND job = ?', projectId, id);
  const result: unknown = row ? JSON.parse(String(row.result)) : null;
  const payload = JobPayload.safeParse(job.payload).data;
  const refinement = !job.comparisonId && (payload?.kind === 'refine' || payload?.kind === 'retryElement');
  return JobView.parse({ id, requestId, ...(job.comparisonId && { comparisonId: job.comparisonId }), state, progress, attempt, pauseRequested,
    ...(refinement && { refinementElementId: payload.elementId }),
    warning: state === 'interrupted' ? retryWarning : null, result });
}

export function readJob(tx: Snapshot, project: string, jobId: string) {
  return view(tx, requireJob(tx, project, jobId));
}

/** Every finished split of a project, oldest first: the build's, then each one made again. */
export function savedSplits(tx: Snapshot, project: string): SavedSplit[] {
  return tx.all(`SELECT r.result FROM job_results r JOIN worker_jobs j ON j.project=r.project AND j.id=r.job
    WHERE r.project=? AND r.result ->> '$.split.id' IS NOT NULL ORDER BY r.result ->> '$.split.createdAt', j.rowid`, project).flatMap(row => {
    const result = JobResult.parse(JSON.parse(String(row.result)));
    return 'split' in result && result.split ? [result.split] : [];
  });
}

/** Every corrected split of a project, oldest first. */
export function savedRepairs(tx: Snapshot, project: string): SplitRepair[] {
  return tx.all(`SELECT result FROM job_results WHERE project=? AND result ->> '$.kind'='repair'
    ORDER BY result ->> '$.repaired.createdAt', rowid`, project).flatMap(row => {
    const result = JobResult.parse(JSON.parse(String(row.result)));
    return result.kind === 'repair' ? [{ of: result.of, layer: result.layer, ...result.fill && { fill: result.fill }, repaired: result.repaired }] : [];
  });
}

export function snapshot(tx: Snapshot, projectId: string) {
  const comparisons = tx.all('SELECT receipt FROM comparison_groups WHERE project=? ORDER BY rowid', projectId)
    .map((row): unknown => JSON.parse(String(row.receipt)));
  // Method cards persist beyond the current Chat page.
  const comparisonIssues = comparisons.length ? tx.all(`SELECT sequence, entry FROM project_chat
    WHERE project=? AND issue IS NOT NULL AND entry ->> '$.message.kind'='comparisonIssue'
    ORDER BY sequence`, projectId).map(journalEntry) : [];
  return JobSnapshot.parse({
    ...(comparisons.length && { comparisons }),
    ...(comparisonIssues.length && { comparisonIssues }),
    projectId, jobs: projectJobs(tx, projectId).map(job => view(tx, job)),
    chat: chatHistory(tx, projectId), cursor: latestSequence(tx, projectId),
  });
}

export function requestMessage(input: JobPayload, requestId: string): ChatMessage {
  switch (input.kind) {
    case 'concept': return { kind: 'prompt', prompt: input.prompt };
    case 'build': return { kind: 'action', action: { kind: 'build', approvalId: input.approval.approvalId } };
    case 'splitAgain': return { kind: 'action', action: { kind: 'splitAgain', method: input.method } };
    case 'repairSplit': return { kind: 'action', action: { kind: 'repairSplit', revisionId: input.revisionId, layer: input.layer, ...input.fill && { fill: input.fill } } };
    case 'refine': {
      const { change, ...target } = input;
      return change.kind === 'prompt'
        ? { kind: 'prompt', prompt: change.prompt, elementId: input.elementId }
        : { kind: 'action', action: target };
    }
    case 'retryElement': return { kind: 'action', action: {
      kind: 'retryElement', requestId, issueId: input.issueId, elementId: input.elementId,
    } };
    case 'step': return { kind: 'action', action: {
      kind: 'step', step: input.step, ...(input.firstJobId && { firstJobId: input.firstJobId }),
    } };
  }
}

// Domain handlers validate their own current scene/draft before submitting a frozen input.
export function submitJob(tx: Transaction, project: string, requestId: string, input: JobPayload,
  checkpoint: Job['checkpoint'] = null, comparisonId?: string, options?: { wholeGame?: boolean }) {
  const payload = JobPayload.parse(input);
  if (payload.kind === 'step' && !options?.wholeGame) {
    throw new WholeGameDisabled('wholeGame is disabled');
  }
  if (payload.kind === 'step' && checkpoint !== null) {
    throw new InvalidTransition();
  }
  const prior = jobByRequest(tx, project, requestId);
  if (prior) {
    if (prior.comparisonId !== comparisonId || !isDeepStrictEqual(prior.payload, payload)) throw new InvalidTransition();
    return view(tx, prior);
  }
  // Older retries and refinements could share a never-submitted approval's
  // request ID. Replay them above, but do not create new collisions.
  if (['retryElement', 'refine', 'splitAgain', 'repairSplit', 'step'].includes(payload.kind) && tx.get(
    'SELECT 1 FROM concept_approvals WHERE project=? AND request=?', project, requestId,
  )) throw new InvalidTransition();
  switch (payload.kind) {
    case 'concept': checkFiles(tx, project, payload.references); break;
    case 'repairSplit': projectRevision(tx, project, payload.revisionId); break;
    case 'refine': {
      const scene = projectRevision(tx, project, payload.revisionId);
      const element = scene.hierarchy.elements.find(item => item.id === payload.elementId);
      if (!element || !('variantId' in element) || element.variantId !== payload.variantId) {
        throw new MissingReference();
      }
      checkFiles(tx, project, [payload.variantId]);
      break;
    }
    case 'build':
    case 'splitAgain':
      if (payload.approval.projectId !== project || !tx.get(
        'SELECT 1 FROM scenes WHERE project_id = ? AND id = ?', project, payload.approval.sceneId,
      )) throw new MissingReference();
      checkFiles(tx, project, [payload.approval.conceptId, ...payload.kind === 'build' ? payload.references : []]);
      break;
    case 'retryElement': {
      const source = requireJob(tx, project, payload.jobId);
      if (source.comparisonId) throw new InvalidTransition();
      const flag = tx.get(`SELECT entry FROM project_chat WHERE project = ? AND issue = ?
        AND entry ->> '$.jobId' = ? AND entry ->> '$.message.elementId' = ?`,
      project, payload.issueId, payload.jobId, payload.elementId);
      if (!flag) throw new MissingReference();
      const terminal = ['completed', 'failed', 'blocked', 'cancelled'];
      const result = view(tx, source).result;
      if (!terminal.includes(source.state) || !result || ['buildPreview', 'splitStage', 'split', 'repair'].includes(result.kind)) {
        throw new InvalidTransition();
      }
      // BEGIN IMMEDIATE keeps this check and enqueue together. Interrupted
      // retries still block every report for the same source and element.
      const conflict = tx.get(`SELECT 1 FROM issue_retries r
        JOIN worker_jobs w ON w.project = r.project AND w.id = r.job
        WHERE r.project = ? AND w.job ->> '$.payload.jobId' = ?
          AND w.job ->> '$.payload.elementId' = ?
          AND w.state NOT IN (?, ?, ?, ?) LIMIT 1`,
      project, payload.jobId, payload.elementId, ...terminal);
      if (conflict) throw new InvalidTransition();
      break;
    }
    case 'step': {
      if (payload.step === 'concept' && payload.firstJobId === undefined && payload.plan === undefined) {
        throw new InvalidTransition();
      }
      if (payload.operation.kind === 'concept'
        && (payload.step === 'symbol-concept' || payload.look !== undefined || payload.settingsVersion !== undefined)) {
        if (!payload.plan || !payload.look || payload.settingsVersion !== defaultSymbolSettings.version
          || !isDeepStrictEqual(payload.workflow, localConceptWorkflowDefault)
          || payload.operation.instructions !== undefined
          || payload.operation.prompt !== defaultSymbolSettings.conceptInstructions(payload.plan, payload.look)) {
          throw new InvalidTransition();
        }
      }
      if (payload.operation.kind === 'symbolSheet' && !validExecutableSymbolSheet(payload.operation, defaultSymbolSettings)) {
        throw new InvalidTransition();
      }
      if (payload.firstJobId) {
        const first = requireJob(tx, project, payload.firstJobId);
        const firstPayload = JobPayload.parse(first.payload);
        if (firstPayload.kind !== 'step' || firstPayload.step !== payload.step || firstPayload.firstJobId !== undefined
          || firstPayload.operation.kind === 'enlargeBoard'
          || payload.operation.kind === 'enlargeBoard'
          || !isDeepStrictEqual(payload.workflow, firstPayload.workflow)
          || !isDeepStrictEqual(payload.operation, firstPayload.operation)
          || (payload.plan !== undefined && !isDeepStrictEqual(payload.plan, firstPayload.plan))
          || (payload.areas !== undefined && !isDeepStrictEqual(payload.areas, firstPayload.areas))
          || !isDeepStrictEqual(payload.look, firstPayload.look)
          || payload.settingsVersion !== firstPayload.settingsVersion) {
          throw new InvalidTransition();
        }
        const active = tx.get(
          `SELECT 1 FROM worker_jobs WHERE project = ? AND job ->> '$.payload.kind' = 'step'
            AND COALESCE(job ->> '$.payload.firstJobId', id) = ?
            AND state NOT IN ('completed', 'failed', 'blocked', 'cancelled') LIMIT 1`,
          project, payload.firstJobId,
        );
        if (active) throw new InvalidTransition();
      }
      const { operation } = payload;
      const files = [
        ...('sourceId' in operation ? [operation.sourceId] : []),
        ...('maskId' in operation ? [operation.maskId] : []),
        ...('references' in operation ? operation.references : []),
      ];
      checkFiles(tx, project, files);
      if (operation.kind === 'symbolSheet' || operation.kind === 'enlargeBoard') {
        const art = findArtwork(tx, project, operation.sourceId);
        if (!art || art.workflow.id !== 'flux-concept'
          || !isDeepStrictEqual(art.variant.crop.output, operation.dimensions)) {
          throw new InvalidTransition();
        }
      }
      const layerEntry = lookupLayer(payload.workflow);
      if (operation.kind === 'regenerate' && layerEntry && isDesignProcessing(layerEntry.processing)) {
        if (!findArtwork(tx, project, operation.sourceId)?.variant.maskId) {
          throw new InvalidTransition();
        }
      }
      break;
    }
  }
  const job = enqueue(tx, project, requestId, z.json().parse(payload), checkpoint, comparisonId);
  if (payload.kind === 'retryElement') {
    // Only the pointer changes. Old request IDs still resolve to their original jobs.
    tx.run(`INSERT INTO issue_retries(project, issue, job) VALUES (?, ?, ?)
      ON CONFLICT(project, issue) DO UPDATE SET job = excluded.job`, project, payload.issueId, job.id);
  }
  appendChat(tx, project, job.id, requestMessage(payload, requestId));
  return view(tx, job);
}

export function changeJob(tx: Transaction, project: string, id: string, action: JobControl) {
  const job = requireJob(tx, project, id);
  if (action.kind === 'retryElement') {
    const { requestId, ...retry } = action;
    return submitJob(tx, project, requestId, { ...retry, jobId: id });
  }
  if (action.kind === 'dismiss' && action.attempt !== job.attempt) throw new InvalidTransition();
  if (action.kind === 'pause' && (job.pauseRequested || job.state === 'paused')) return view(tx, job);
  if (action.kind === 'cancel' && job.state === 'cancelled') return view(tx, job);
  const updated = controlJob(tx, project, id, action);
  appendChat(tx, project, id, { kind: 'action', action });
  return view(tx, updated);
}

// Bound each poll and release the read snapshot before writing to the network.
export function replay(tx: Snapshot, projectId: string, cursor: number) {
  if (cursor > latestSequence(tx, projectId)) return null;
  const rows = tx.all(`SELECT sequence, payload FROM event_journal
    WHERE project = ? AND sequence > ? ORDER BY sequence LIMIT 64`, projectId, cursor);
  return rows.map(row => {
    const event: unknown = JSON.parse(String(row.payload));
    return ProjectEvent.parse({ projectId, sequence: row.sequence, event });
  });
}
