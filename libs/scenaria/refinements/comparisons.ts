import { randomInt, randomUUID } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { findArtwork, hasFile } from '../artwork/index.ts';
import { ComparisonReceipt, SubmitComparison, type BuiltScene } from '../contracts/index.ts';
import { MissingReference, requestMessage, submitJob } from '../jobs/index.ts';
import type { Snapshot, Transaction } from '../persistence/src/index.ts';
import { getJob, InvalidTransition } from '../queue/index.ts';
import { openRevision, openScene, RevisionConflict } from '../revisions/index.ts';
import { canChangePicture } from '../scene/index.ts';
import { freeze, frozen, refinementInputs, validateFrozenInputs } from './index.ts';

export type Trial = SubmitComparison['intent'] | undefined;
type Scope = { ownerId: string; projectId: string };
const limit = 'Prop appearance only. Figures and structural edits are unsupported.';

function eligible(tx: Snapshot, scene: BuiltScene, elementId: string, variantId: string) {
  const element = scene.hierarchy.elements.find(e => e.id === elementId);
  const variant = scene.variants.find(v => v.id === variantId);
  return element?.kind === 'prop' && element.variantId === variantId && canChangePicture(scene, elementId)
    && !!variant?.maskId && !!variant.effects
    && equal(findArtwork(tx, scene.projectId, variantId)?.variant, variant)
    && [variantId, variant.sourceId, variant.maskId, variant.effects.shadow, variant.effects.glow]
      .every(id => hasFile(tx, scene.projectId, id));
}

export function comparisonReadiness(tx: Snapshot, scope: Scope, intent: Trial) {
  const { scene } = openScene(tx, scope);
  const targets = intent && scene.state === 'built' ? scene.hierarchy.elements.flatMap(e =>
    e.kind === 'prop' && eligible(tx, scene, e.id, e.variantId)
      ? [{ revisionId: scene.revisionId, elementId: e.id, variantId: e.variantId }] : []) : [];
  return { enabled: !!intent, ...(intent && { intent }), eligible: targets, limit };
}

function submission({ revisionId, elementId, variantId, prompt }: SubmitComparison, requestId: string) {
  return { requestId, payload: { kind: 'refine', revisionId, elementId, variantId,
    change: { kind: 'prompt', prompt } } } as const;
}

// Reconstruct every member from the historical revision. Current selection and
// the process's current trial settings are never evidence of the original action.
export function validateComparison(tx: Snapshot, project: string, action: string) {
  const row = tx.get(`SELECT receipt, seed, owner_id FROM comparison_groups JOIN projects ON id=project
    WHERE project=? AND action=?`, project, action);
  if (!row) throw new MissingReference();
  const receipt = ComparisonReceipt.parse(JSON.parse(String(row.receipt)));
  const { request, members } = receipt;
  const scene = openRevision(tx, { projectId: project, ownerId: String(row.owner_id) }, request.revisionId);
  if (request.actionId !== action || !eligible(tx, scene, request.elementId, request.variantId)
    || tx.get(`SELECT count(*) AS n FROM worker_jobs WHERE project=? AND job ->> '$.comparisonId'=?`,
      project, action)?.n !== members.length) throw new MissingReference();
  let lastOpening = 0;
  for (const { jobId, requestId, workflow } of members) {
    const job = getJob(tx, project, jobId);
    const spec = frozen(tx, project, jobId);
    const expected = submission(request, requestId);
    if (!job || job.comparisonId !== action || job.requestId !== requestId || !equal(job.payload, expected.payload)
      || !equal(workflow, spec.workflow) || spec.designRun?.seed !== row.seed) throw new MissingReference();
    const saved = tx.get('SELECT request FROM refinements WHERE project=? AND job=?', project, jobId);
    if (!saved || !equal(JSON.parse(String(saved.request)), expected)) throw new MissingReference();
    validateFrozenInputs(tx, job, spec);
    const prompts = tx.all(`SELECT sequence, entry, payload FROM project_chat c JOIN event_journal e USING(project,sequence)
      WHERE project=? AND entry ->> '$.jobId'=? AND entry ->> '$.message.kind'='prompt'`, project, jobId);
    const opening = { jobId, requestId, comparisonId: action, attempt: 1,
      message: requestMessage(expected.payload, requestId) };
    if (prompts.length !== 1 || Number(prompts[0]!.sequence) <= lastOpening
      || !equal(JSON.parse(String(prompts[0]!.entry)), opening)
      || !equal(JSON.parse(String(prompts[0]!.payload)), { type: 'chat', ...opening })) throw new MissingReference();
    lastOpening = Number(prompts[0]!.sequence);
  }
  return receipt;
}

export function authorizeComparison(tx: Snapshot, project: string, action: string, intent: Trial) {
  if (!intent || validateComparison(tx, project, action).request.intent !== intent) throw new InvalidTransition();
}

export function requestComparison(tx: Transaction, scope: Scope, raw: unknown, intent: Trial) {
  if (!intent) throw new InvalidTransition();
  const { projectId } = scope;
  const { actionId } = SubmitComparison.pick({ actionId: true }).strip().parse(raw);
  if (tx.get('SELECT 1 FROM comparison_groups WHERE project=? AND action=?', projectId, actionId)) {
    const saved = validateComparison(tx, projectId, actionId);
    if (saved.request.intent !== intent || !equal(raw, saved.request)) throw new InvalidTransition();
    return saved;
  }
  // Losing the receipt must not turn a replay into new jobs.
  if (tx.get("SELECT 1 FROM worker_jobs WHERE project=? AND job ->> '$.comparisonId'=?", projectId, actionId)) {
    throw new InvalidTransition();
  }
  const request = SubmitComparison.parse(raw);
  if (request.intent !== intent) throw new InvalidTransition();
  const { scene } = openScene(tx, scope);
  if (scene.state !== 'built') throw new MissingReference();
  if (scene.revisionId !== request.revisionId) throw new RevisionConflict(scene);
  if (!eligible(tx, scene, request.elementId, request.variantId)) throw new MissingReference();
  // Identical replay is safe above. A new material action must wait for settlement.
  const single = intent === 'material';
  if (single && tx.get(`SELECT 1 FROM worker_jobs WHERE project=? AND job ->> '$.comparisonId' IS NOT NULL
    AND job ->> '$.payload.elementId'=? AND state NOT IN ('completed','failed','cancelled','blocked')`,
  projectId, request.elementId)) throw new InvalidTransition();
  const seed = randomInt(2 ** 32);
  const families = single ? ['flux-control'] as const : ['flux-control', 'flux-kontext'] as const;
  const members = families.map(family => {
    const input = submission(request, single ? actionId : randomUUID());
    const job = submitJob(tx, projectId, input.requestId, input.payload, null, actionId);
    const workflow = { id: family, version: 'v1' };
    const spec = refinementInputs(tx, scene, input, workflow);
    freeze(tx, projectId, job.id, input, { ...spec, workflow }, { family, seed: () => seed }, actionId);
    return { jobId: job.id, requestId: job.requestId, workflow };
  });
  const receipt = ComparisonReceipt.parse({ request, members });
  tx.run('INSERT INTO comparison_groups(project,action,receipt,seed) VALUES(?,?,?,?)',
    projectId, actionId, JSON.stringify(receipt), seed);
  return receipt;
}
