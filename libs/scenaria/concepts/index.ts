import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { z } from 'zod';
import { getArtwork, hasFile } from '../artwork/index.ts';
import {
  BuiltScene, ConceptDraft, frameOpeningFits, frameRailClearanceMessage, FrozenApproval, SplitAgain, Workflow,
  type ConceptApproval, type ConceptState, type ConfirmPlan, type SubmitJob, type SubmitSplit,
} from '../contracts/index.ts';
import { MissingReference, publishResult, readJob, submitJob } from '../jobs/index.ts';
import { appendEvent, type Migration, type Snapshot, type Transaction } from '../persistence/src/index.ts';
import { createProject, type Project } from '../projects/index.ts';
import { selectConceptWorkflow } from '../provider/workflows.ts';
import { shownSplit } from '../scene/index.ts';
import { isSplitPlan, startProgress } from '../splits/index.ts';
import { currentClaim, InvalidTransition, jobByRequest, projectJobs, type Job } from '../queue/index.ts';

export const conceptMigrations: readonly Migration[] = [{
  id: 1400,
  sql: `
    CREATE TABLE concept_requests (
      job TEXT PRIMARY KEY REFERENCES worker_jobs(id), workflow TEXT NOT NULL CHECK(json_valid(workflow)),
      initial_project TEXT UNIQUE REFERENCES projects(id)
    ) STRICT;
    CREATE TABLE concept_drafts (
      project TEXT NOT NULL, concept TEXT NOT NULL, draft TEXT NOT NULL CHECK(json_valid(draft)),
      PRIMARY KEY(project, concept), FOREIGN KEY(project, concept) REFERENCES artwork_variants(project, id)
    ) STRICT;
    CREATE TABLE concept_approvals (
      id TEXT PRIMARY KEY, project TEXT NOT NULL, concept TEXT NOT NULL,
      request TEXT NOT NULL, frozen TEXT NOT NULL CHECK(json_valid(frozen)),
      job TEXT UNIQUE REFERENCES worker_jobs(id), superseded INTEGER NOT NULL DEFAULT 0,
      UNIQUE(project, request), FOREIGN KEY(project, concept) REFERENCES concept_drafts(project, concept)
    ) STRICT;
    CREATE UNIQUE INDEX current_approval ON concept_approvals(project) WHERE superseded = 0;
  `,
}];

export function submitConcept(tx: Transaction, project: string, input: z.infer<typeof SubmitJob>, initial = false, guided = true) {
  const { requestId, payload } = input;
  if (tx.get('SELECT 1 FROM concept_approvals WHERE project = ? AND request = ?', project, requestId)) {
    throw new InvalidTransition();
  }
  const prior = jobByRequest(tx, project, requestId);
  const job = submitJob(tx, project, requestId, payload);
  if (!prior) tx.run('INSERT INTO concept_requests VALUES (?, ?, ?)',
    job.id, JSON.stringify(guided ? selectConceptWorkflow() : { id: 'flux-concept', version: 'v1' }), initial ? project : null);
  return job;
}

export function conceptWorkflow(tx: Snapshot, jobId: string) {
  const row = tx.get('SELECT workflow FROM concept_requests WHERE job = ?', jobId);
  // Concept jobs predating migration 1400 used v1.
  return selectConceptWorkflow(row ? Workflow.parse(JSON.parse(String(row.workflow))) :
    { id: 'flux-concept', version: 'v1' });
}

export function startConcept(tx: Transaction, owner: string, input: z.infer<typeof SubmitJob>, guided = true) {
  const { requestId, payload } = input;
  const name = payload.prompt.toWellFormed().replace(/[\s\p{Cc}]+/gu, ' ').trim()
    .slice(0, 160).replace(/[\uD800-\uDBFF]$/, '').trim();
  const { project, created } = createProject(tx, owner, { name: name || 'New project', requestId });
  const { projectId } = project;
  if (!created && !tx.get('SELECT 1 FROM concept_requests WHERE initial_project = ?', projectId)) {
    throw new InvalidTransition();
  }
  return { project, job: submitConcept(tx, projectId, input, created, guided) };
}

export function publishDirection(tx: Transaction, draft: ConceptDraft) {
  const { plan: { projectId, conceptId }, jobId } = draft;
  tx.run('INSERT INTO concept_drafts VALUES (?, ?, ?)', projectId, conceptId, JSON.stringify(draft));
  publishResult(tx, projectId, jobId, { kind: 'concept', conceptId });
}

function direction(tx: Snapshot, project: string, concept: string) {
  const row = tx.get('SELECT draft FROM concept_drafts WHERE project = ? AND concept = ?', project, concept);
  if (!row) throw new MissingReference();
  return ConceptDraft.parse(JSON.parse(String(row.draft)));
}

function built(tx: Snapshot, scene: string) {
  return !!tx.get('SELECT 1 FROM scene_revisions WHERE scene = ? LIMIT 1', scene);
}

function active(tx: Snapshot, project: string) {
  const row = tx.get('SELECT * FROM concept_approvals WHERE project = ? AND superseded = 0', project);
  if (!row) return null;
  return { frozen: FrozenApproval.parse(JSON.parse(String(row.frozen))),
    request: String(row.request), jobId: row.job ? String(row.job) : null };
}

function approvalView(tx: Snapshot, project: string): ConceptApproval | null {
  const row = active(tx, project);
  if (!row) return null;
  const job = row.jobId ? readJob(tx, project, row.jobId) : null;
  const canEdit = (!job || job.state === 'blocked' || job.state === 'cancelled' || job.state === 'failed')
    && !built(tx, row.frozen.approval.sceneId);
  return { frozen: row.frozen, job, canEdit };
}

function matchingApproval(tx: Snapshot, job: Job, current: Job): FrozenApproval | undefined {
  const row = active(tx, job.projectId);
  if (row?.jobId === job.id && row.frozen.approval.projectId === job.projectId
    && isDeepStrictEqual(row.frozen, current.payload)
    && isDeepStrictEqual(row.frozen, job.payload)) return row.frozen;
}

function runningJob(tx: Snapshot, job: Job) {
  if (!job.claim || job.state !== 'running') return;
  const running = currentClaim(tx, { ...job, claim: job.claim });
  if (running?.state === 'running') return running;
}

// Use inside settle, in the same transaction as initialization or later publication.
export function currentApproval(tx: Snapshot, job: Job): FrozenApproval | undefined {
  const running = runningJob(tx, job);
  if (running) return matchingApproval(tx, job, running);
}

// A blocked preflight may explain the stop in Chat. It cannot publish artwork.
export function reservedApproval(tx: Snapshot, job: Job, now: number): FrozenApproval | undefined {
  const reserved = reservedJob(tx, job, now);
  if (reserved) return matchingApproval(tx, job, reserved);
}

function reservedJob(tx: Snapshot, job: Job, now: number) {
  if (!job.claim || (job.state !== 'queued' && job.state !== 'waiting')) return;
  const reserved = currentClaim(tx, { ...job, claim: job.claim }, now);
  if (reserved?.state === job.state && reserved.reservedUntil === job.reservedUntil && now < reserved.reservedUntil) return reserved;
}

function matchingSplit(tx: Snapshot, job: Job, current: Job | undefined): FrozenApproval | SplitAgain | undefined {
  if (!current) return;
  const again = SplitAgain.safeParse(current.payload).data;
  if (!again) return matchingApproval(tx, job, current);
  const approved = active(tx, job.projectId)?.frozen.approval;
  if (approved && approved.projectId === job.projectId && isDeepStrictEqual(approved, again.approval) && built(tx, approved.sceneId)
    && isDeepStrictEqual(again, job.payload)) return again;
}

/** What a running split works from: the approval of a first build, or a finished scene's own concept to split again. */
export function currentSplit(tx: Snapshot, job: Job) { return matchingSplit(tx, job, runningJob(tx, job)); }
/** The same before it starts, only to say in Chat why it can't. */
export function reservedSplit(tx: Snapshot, job: Job, now: number) { return matchingSplit(tx, job, reservedJob(tx, job, now)); }

export function concepts(tx: Snapshot, project: string): ConceptState {
  const directions = tx.all(`SELECT draft FROM concept_drafts d
    JOIN worker_jobs j ON j.id = d.draft ->> '$.jobId'
    WHERE d.project = ? ORDER BY j.rowid`, project)
    .map(row => ConceptDraft.parse(JSON.parse(String(row.draft))));
  return { directions, current: approvalView(tx, project) };
}

function changed(tx: Transaction, { projectId, conceptId, planRevision }: ConceptDraft['plan']) {
  appendEvent(tx, projectId, JSON.stringify({ type: 'concept', conceptId, planRevision }));
}

function replace(tx: Transaction, draft: ConceptDraft) {
  const plan = { ...draft.plan, planRevision: draft.plan.planRevision + 1 };
  const next = { ...draft, plan };
  tx.run('UPDATE concept_drafts SET draft = ? WHERE project = ? AND concept = ?',
    JSON.stringify(next), plan.projectId, plan.conceptId);
  changed(tx, plan);
  return next;
}

export function saveDraft(tx: Transaction, project: Project, draft: ConceptDraft) {
  const { projectId, sceneId } = project;
  const { plan } = draft;
  const prior = direction(tx, projectId, plan.conceptId);
  if (plan.projectId !== projectId || plan.sceneId !== sceneId || draft.jobId !== prior.jobId
    || draft.references.some(id => !hasFile(tx, projectId, id))) throw new MissingReference();
  if (active(tx, projectId) || built(tx, sceneId) || plan.approvalId !== prior.plan.approvalId
    || !isDeepStrictEqual(plan.source, prior.plan.source)) throw new InvalidTransition();
  // A lost save reply can be replayed only if every reviewed field still matches.
  if (plan.planRevision + 1 === prior.plan.planRevision
    && isDeepStrictEqual({ ...draft, plan: { ...plan, planRevision: plan.planRevision + 1 } }, prior)) return prior;
  if (plan.planRevision !== prior.plan.planRevision) throw new InvalidTransition();
  return replace(tx, draft);
}

export class NoFrameRailSpace extends Error {
  constructor() { super(frameRailClearanceMessage); }
}

/** The approval names a method that this app can't use, or none where the plan needs one. */
export class SplitRefused extends Error {}

/** `splits` grants concept splitting. Without it a build paints each layer from words. */
export function confirm(tx: Transaction, project: Project, command: z.infer<typeof ConfirmPlan>, enabled: boolean, splits = false) {
  const { projectId, sceneId } = project;
  const { conceptId, planRevision, requestId, source, method } = command;
  const { plan, references } = direction(tx, projectId, conceptId);
  if (plan.planRevision !== planRevision || !isDeepStrictEqual(source, plan.source)) throw new InvalidTransition();
  const current = active(tx, projectId);
  const prior = jobByRequest(tx, projectId, requestId);
  if (prior && prior.id !== current?.jobId) throw new InvalidTransition();
  // An approval reserves its request even if no build job was ever submitted.
  const reserved = tx.get('SELECT id FROM concept_approvals WHERE project = ? AND request = ?', projectId, requestId);
  if (reserved && reserved.id !== current?.frozen.approval.approvalId) throw new InvalidTransition();
  if (method && !splits) throw new SplitRefused('This app can’t split a concept into layers.');
  // Choosing another method goes through Edit plan. An answer must never name one that wasn't asked for.
  if (current && current.frozen.method !== method) throw new InvalidTransition();
  if (splits && !method) {
    throw new SplitRefused(isSplitPlan(plan)
      ? 'Choose how to split the picture.'
      : current
        ? 'This plan has separate props, so it can’t be built here. Choose Edit plan first, then Explore variations to get a concept that splits.'
        : 'This plan has separate props, so it can’t be built here. Explore variations to get a concept that splits.');
  }
  if (current) {
    if (current.frozen.approval.approvalId !== plan.approvalId) throw new InvalidTransition();
    if (current.jobId || !enabled) return approvalView(tx, projectId)!;
  }
  if (built(tx, sceneId)) throw new InvalidTransition();
  if (!!method !== isSplitPlan(plan)) {
    throw new SplitRefused(method ? 'This plan has separate props, so it can’t be split.' : 'Choose how to split the picture.');
  }
  const frozen = current?.frozen ?? FrozenApproval.parse({ kind: 'build', approval: plan, references, ...(method && { method }) });
  if (enabled && !frameOpeningFits(frozen.approval, 1)) throw new NoFrameRailSpace();
  const request = current?.request ?? requestId;
  if (!current) {
    tx.run('INSERT INTO concept_approvals(id, project, concept, request, frozen) VALUES (?, ?, ?, ?, ?)',
      plan.approvalId, projectId, conceptId, request, JSON.stringify(frozen));
  }
  if (enabled) {
    // The approved concept's artwork record supplies immutable art direction.
    const { prompt: artDirection } = getArtwork(tx, projectId, frozen.approval.conceptId);
    const job = submitJob(tx, projectId, request, frozen, method ? startProgress(method, artDirection) : { artDirection, workflows: {
      inpaint: { id: 'flux-scenery', version: 'v1' }, regenerate: { id: 'flux-artwork', version: 'v2' },
    }, previews: [], issues: [] });
    tx.run('UPDATE concept_approvals SET job = ? WHERE id = ?', job.id, plan.approvalId);
  }
  changed(tx, plan);
  return approvalView(tx, projectId)!;
}

const ended = ['completed', 'failed', 'blocked', 'cancelled'];

/** Queues another split of a finished scene's concept. One runs at a time, and the scene stays as it is. */
export function splitAgain(tx: Transaction, { projectId, sceneId }: Project, { requestId, method }: z.infer<typeof SubmitSplit>, splits: boolean) {
  if (!splits) throw new SplitRefused('This app can’t split a concept into layers.');
  const frozen = active(tx, projectId)?.frozen;
  if (!frozen?.method || !built(tx, sceneId)) {
    throw new SplitRefused('This scene wasn’t made by splitting its concept. A new project can use the new build.');
  }
  if (!jobByRequest(tx, projectId, requestId)) {
    const row = tx.get('SELECT document FROM scene_revisions WHERE scene = ? ORDER BY seq DESC LIMIT 1', sceneId);
    if (row && !shownSplit(BuiltScene.parse(JSON.parse(String(row.document))), {})) {
      throw new SplitRefused('This scene has parts made for the layers on screen, so its concept can’t be split again.');
    }
    if (projectJobs(tx, projectId).some(job =>
      SplitAgain.safeParse(job.payload).success && !ended.includes(job.state))) throw new InvalidTransition();
  }
  const { approval } = frozen;
  const { prompt } = getArtwork(tx, projectId, approval.conceptId);
  return submitJob(tx, projectId, requestId, { kind: 'splitAgain', approval, method }, startProgress(method, prompt));
}

export function editPlan(tx: Transaction, project: Project, approvalId: string) {
  const current = approvalView(tx, project.projectId);
  if (!current?.canEdit || current.frozen.approval.approvalId !== approvalId) throw new InvalidTransition();
  const { approval, references } = current.frozen;
  const draft = direction(tx, project.projectId, approval.conceptId);
  tx.run('UPDATE concept_approvals SET superseded = 1 WHERE id = ?', approvalId);
  return replace(tx, { ...draft, plan: { ...approval, approvalId: randomUUID() }, references });
}
