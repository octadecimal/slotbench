import { randomInt } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { z } from 'zod';
import { findArtwork, getArtwork, type Artwork } from '../artwork/index.ts';
import {
  Grid, Id, OperationInput, Point, Region, SubmitRefinement, VariantRef, Workflow,
  RetryElement, type ApplyCandidate, type BuiltScene,
} from '../contracts/index.ts';
import { appendChat, MissingReference, readJob, submitJob } from '../jobs/index.ts';
import type { Snapshot, Transaction } from '../persistence/src/index.ts';
import { withinBrushBudget } from '../provider/masks.ts';
import { isDesignProcessing, matchesDesign, matchesRetiredTrial } from '../provider/design.ts';
import { isTrialDesign, lookupLayer, outlineId, selectLayerWorkflow, selectRepairWorkflow } from '../provider/workflows.ts';
import { getJob, InvalidTransition, type Job } from '../queue/index.ts';
import { editScene, openRevision, openScene, RevisionConflict } from '../revisions/index.ts';
import { EditCommand } from '../scene/index.ts';
import { ColorEdit, colorTarget, colorWorkflow } from './color.ts';
import { classifyRefinement, outlineWorkflow, planRefinementRoute } from './routing.ts';
import { shapeRoom } from '../shapes/index.ts';

type Scope = { ownerId: string; projectId: string };
type Request = z.infer<typeof SubmitRefinement>;
type Retry = z.infer<typeof RetryElement>;
// Server-side test harness only. Neither the selector nor the seed is a command field.
export type LocalDesign = { family: 'flux-variant' | 'flux-control' | 'flux-kontext'; seed(job: string): number };
const Spec = z.strictObject({
  comparisonId: Id.optional(),
  revisionId: Id, elementId: Id, role: z.enum(['prop', 'frame', 'background']),
  parent: VariantRef, prior: VariantRef.optional(), maskInput: VariantRef.optional(), manual: Point.optional(), grid: Grid,
  workflow: Workflow, operation: OperationInput.shape.operation, color: ColorEdit.optional(),
  sourceBounds: Region.optional(),
  designInput: VariantRef.optional(),
  designRun: z.strictObject({ model: z.string(), processing: Id, seed: z.int().nonnegative() }).optional(),
  // Set only when a material prompt was routed by default. Restored jobs without it never gain that grant.
  routed: z.literal(true).optional(),
});
export type Spec = z.infer<typeof Spec>;

function target(scene: BuiltScene, id: string) {
  const element = scene.hierarchy.elements.find(e => e.id === id);
  if (!element || !('variantId' in element)) throw new MissingReference();
  return element;
}

function registration(scene: BuiltScene, elementId: string) {
  const { variantId, kind, pivots } = target(scene, elementId);
  // A split concept's layers have to agree at rest. No single one can be repainted alone.
  // The reel mask marks such a scene, whose background and frame look like any other.
  if ((scene.grid.maskId && kind !== 'prop') || kind === 'foreground' || kind === 'panel'
    || kind === 'overlay' || kind === 'shadow' || kind === 'glow') throw new MissingReference();
  const parent = scene.variants.find(v => v.id === variantId)!;
  const manual = pivots && Object.hasOwn(pivots, variantId) ? pivots[variantId] : undefined;
  return { elementId, revisionId: scene.revisionId, grid: scene.grid, role: kind, parent, manual };
}

function linkedArtwork(tx: Snapshot, project: string, id: string) {
  const record = findArtwork(tx, project, id);
  if (!record || record.variant.id !== id) throw new MissingReference();
  return record;
}

function sourceBounds(record: Artwork) {
  if (record.settings.sourceBounds !== undefined) return Region.parse(record.settings.sourceBounds);
  if (record.workflow.id === 'flux-artwork') return record.variant.crop.region;
}

// A 1900 retry could name the live selection in both inputVariantId and
// references. Its saved issue identifies the actual extraction or design.
function publishedInput(tx: Snapshot, project: string, record: Artwork, operation: Spec['operation']) {
  const row = tx.get(`SELECT r.job, r.request, w.refinement_version AS version, r.spec ->> '$.prior.id' AS prior
    FROM refinements r JOIN worker_jobs w ON w.project=r.project AND w.id=r.job
    WHERE r.project=? AND r.candidate=?`, project, record.variant.id);
  const job = row && getJob(tx, project, String(row.job));
  if (!row || !job || job.state !== 'completed') throw new MissingReference();
  const result = readJob(tx, project, job.id).result;
  if (result?.kind !== 'candidate' || result.variantId !== record.variant.id) throw new MissingReference();
  const request: unknown = JSON.parse(String(row.request));
  const retry = RetryElement.safeParse(request);
  if (retry.success) {
    const { issueId, jobId, elementId } = retry.data;
    if (!equal(job.payload, retry.data) || elementId !== result.elementId
      || (row.prior === null && row.version !== 1900)
      || !tx.get(`SELECT 1 FROM project_chat WHERE project=? AND issue=?
        AND entry ->> '$.jobId'=? AND entry ->> '$.message.elementId'=?`, project, issueId, jobId, elementId)) {
      throw new MissingReference();
    }
  } else {
    const direct = SubmitRefinement.safeParse(request);
    if (operation.kind !== 'regenerate' || !direct.success || direct.data.requestId !== job.requestId
      || !equal(job.payload, direct.data.payload) || direct.data.payload.elementId !== result.elementId
      || direct.data.payload.variantId !== record.settings.inputVariantId) throw new MissingReference();
  }
  const spec = publicationInputs(tx, job);
  const input = record.settings.inputVariantId;
  const legacy = retry.success && row.version === 1900 && row.prior === null && input === spec.parent.id;
  const source = spec.prior ?? spec.parent;
  if (retry.success !== !!spec.prior || result.elementId !== spec.elementId || !equal(spec.workflow, record.workflow)
    || !equal(spec.operation, operation) || (!legacy && input !== source.id)
    || record.settings.maskVariantId !== undefined || record.settings.reportedVariantId !== undefined) {
    throw new MissingReference();
  }
  return source.id;
}

// Follow only operations that preserve full-source coordinates. A generated
// design starts a fresh registration, even if its reference has the same crop.
export function toneSource(tx: Snapshot, project: string, input: Artwork) {
  const seen = new Set<string>();
  let record = input;
  let expected: string | undefined;
  for (;;) {
    const { variant, settings } = record;
    if (seen.has(variant.id)) throw new MissingReference();
    seen.add(variant.id);
    const color = record.workflow.id === colorWorkflow.id && settings.color
      ? ColorEdit.parse(settings.color) : undefined;
    const previous = color?.variantId ?? settings.maskVariantId ?? settings.inputVariantId;
    if (previous === undefined && settings.originalId !== undefined) throw new MissingReference();
    // Build artwork has no refinement input. Its source is already the
    // registered image, as is a later independently generated replacement.
    const operation = previous === undefined ? undefined : OperationInput.shape.operation.parse(settings.operation);
    if (!operation || (!color && operation.kind === 'regenerate')) {
      if (expected && expected !== variant.sourceId) throw new MissingReference();
      return variant.sourceId;
    }
    const parentId = operation.kind === 'extract' ? publishedInput(tx, project, record, operation) : Id.parse(previous);
    const parent = getArtwork(tx, project, parentId);
    if (parent.variant.assetId !== variant.assetId || !equal(parent.variant.crop.source, variant.crop.source)
      || operation.kind === 'concept' || operation.sourceId !== parent.variant.sourceId) throw new MissingReference();
    if (color) {
      if (operation.kind !== 'regenerate' || (expected && expected !== color.toneSourceId)) throw new MissingReference();
      expected = color.toneSourceId;
    } else if ((operation.kind !== 'refine' && operation.kind !== 'extract')
      || variant.sourceId !== parent.variant.sourceId) throw new MissingReference();
    record = parent;
  }
}

function sourcePoint(variant: VariantRef, pivot = variant.pivot) {
  const { region, output } = variant.crop;
  return { x: region.x + pivot.x * region.width / output.width,
    y: region.y + pivot.y * region.height / output.height };
}

function mappedPivot({ parent, manual, role }: ReturnType<typeof registration>, variant: VariantRef,
  operation: Spec['operation'], registeredProp: boolean) {
  if (operation.kind === 'regenerate' && !registeredProp) return;
  // Built plates are their own sources. Replacement plates use the concept,
  // but both are registered to the same full frame. A 1900 plate may have
  // the submission pivot baked in. After reset, map the live default too.
  if (role === 'prop' && !registeredProp) return;
  if (role === 'frame' && parent.sourceId !== variant.sourceId) return;
  // A saved prop may predate the current contact rule. Keep the same
  // source pixels in place even if the new crop infers a different foot.
  const plate = role === 'background' && !equal(parent.pivot, variant.pivot);
  const pivot = manual ?? (registeredProp || plate ? parent.pivot : undefined);
  if (!pivot) return;
  const { crop } = variant;
  const { x, y } = sourcePoint(parent, pivot);
  const mapped = { x: (x - crop.region.x) * crop.output.width / crop.region.width,
    y: (y - crop.region.y) * crop.output.height / crop.region.height };
  if (!manual && equal(mapped, variant.pivot)) return;
  return mapped;
}

export function brushFits(spec: Spec) {
  const entry = lookupLayer(spec.workflow);
  if (spec.operation.kind !== 'refine' || !entry || !('lighting' in entry)) return true;
  const input = spec.maskInput ?? spec.prior ?? spec.parent;
  return withinBrushBudget(spec.operation, input.crop.region, entry.processing, spec.sourceBounds);
}

// The saved request is the receipt. Even identical work submitted separately
// must never dismiss a blocked job without its explicit upgrade link.
export function upgradedBy(tx: Snapshot, project: string, blocked: string, before = Number.MAX_SAFE_INTEGER) {
  const row = tx.get(`SELECT r.job FROM refinements r
    JOIN worker_jobs w ON w.project=r.project AND w.id=r.job
    WHERE r.project=? AND r.request ->> '$.upgradeOf'=? AND w.rowid < ?
      AND w.state NOT IN ('failed', 'cancelled', 'blocked')
    ORDER BY w.rowid LIMIT 1`, project, blocked, before);
  return row ? String(row.job) : null;
}

export function sameUpgradeInputs(original: Spec, next: Spec) {
  return original.elementId === next.elementId && equal(original.operation, next.operation)
    && original.workflow.id === next.workflow.id && original.workflow.version !== next.workflow.version
    && (!isTrialDesign(original.workflow.id)
      || (equal(original.designInput, next.designInput) && equal(original.prior, next.prior)));
}

export function rejectComparisonSource(tx: Snapshot, project: string, id: string) {
  if (getJob(tx, project, id)?.comparisonId) throw new InvalidTransition();
}

export function validateUpgrade(tx: Snapshot, project: string, job: string, request: Request | Retry, spec: Spec) {
  if (!request.upgradeOf) return;
  rejectComparisonSource(tx, project, request.upgradeOf);
  const prior = tx.get(`SELECT r.request, r.spec, replacement.rowid AS position FROM refinements r
    JOIN worker_jobs source ON source.id=r.job AND source.project=r.project
    JOIN worker_jobs replacement ON replacement.project=r.project AND replacement.id=?
    WHERE r.project=? AND r.job=? AND source.state='blocked' AND source.rowid < replacement.rowid`,
  job, project, request.upgradeOf);
  if (!prior || request.workflow !== 'latest') throw new InvalidTransition();
  const original = Spec.parse(JSON.parse(String(prior.spec)));
  const retry = RetryElement.safeParse(JSON.parse(String(prior.request)));
  const matches = 'payload' in request ? !retry.success
    : retry.success && retry.data.jobId === request.jobId && retry.data.issueId === request.issueId
      && retry.data.strategy === request.strategy;
  // During recovery a later attempt must not invalidate an earlier failed one.
  // Check only predecessors, in the same order as transactional submission.
  const replacement = upgradedBy(tx, project, request.upgradeOf, Number(prior.position));
  if (!matches || !sameUpgradeInputs(original, spec) || replacement) throw new InvalidTransition();
}

// A repeat uses the selected prop that conditioned the original generation.
// Its output mask belongs to a different full source. Frames and historical
// repairs without a matching reference retain the unmasked graph.
export function bindDesign(tx: Snapshot, project: string, spec: Spec): Spec {
  const { operation, workflow, parent, prior } = spec;
  if (!isDesignProcessing(lookupLayer(workflow)?.processing)) {
    if (isTrialDesign(workflow.id)) throw new MissingReference();
    return spec;
  }
  if (operation.kind !== 'regenerate') throw new MissingReference();
  function unmasked() {
    if (workflow.id !== 'flux-variant') throw new MissingReference();
    return { ...spec, workflow: { id: workflow.id, version: 'v2' } };
  }
  if (spec.role !== 'prop') return unmasked();
  // A drawn shape change paints the prop's room, which holds its crop.
  const drawn = workflow.id === outlineId;
  if (drawn !== !!operation.drawing) throw new MissingReference();
  const registered = (variant: VariantRef) => variant.sourceId === operation.sourceId
    && equal(variant.crop.source, operation.dimensions)
    && (drawn ? holds(operation.region, variant.crop.region) : equal(variant.crop.region, operation.region));
  // retryInputs verified this archived reference against its publication.
  // Do not follow an unregistered graph as a legacy unmasked repair.
  if (prior && isTrialDesign(workflow.id) && spec.designInput) {
    if (!spec.designInput.maskId || spec.designInput.assetId !== parent.assetId
      || !registered(spec.designInput)) throw new MissingReference();
    return spec;
  }
  let input = prior ?? parent;
  const seen = new Set<string>();
  for (;;) {
    if (seen.has(input.id) || input.assetId !== parent.assetId) throw new MissingReference();
    seen.add(input.id);
    if (input.maskId && registered(input)) return { ...spec, designInput: input };
    // Older repeats recorded the previous output, not the original mask.
    // Walk only the same generation. Build repairs may lack an input link.
    if (!prior || input.sourceId === operation.sourceId) return unmasked();
    const record = linkedArtwork(tx, project, input.id);
    if (record.workflow.id !== workflow.id || !equal(record.settings.operation, operation)) return unmasked();
    const masked = isDesignProcessing(lookupLayer(record.workflow)?.processing);
    if (!masked && record.settings.inputVariantId === undefined) return unmasked();
    const id = Id.safeParse(masked ? record.settings.designVariantId : record.settings.inputVariantId);
    if (!id.success || !record.references.includes(id.data)) throw new MissingReference();
    const variantId = masked ? id.data : publishedInput(tx, project, record, operation);
    input = linkedArtwork(tx, project, variantId).variant;
    if (masked && (!input.maskId || !registered(input)
      || !record.references.includes(input.maskId) || !record.references.includes(input.sourceId)
      || !matchesDesign({ ...record.settings, model: record.model }, record.workflow, operation.prompt, input.maskId))) {
      throw new MissingReference();
    }
  }
}

function holds(room: Region, crop: Region) {
  return crop.x >= room.x && crop.y >= room.y && crop.x + crop.width <= room.x + room.width
    && crop.y + crop.height <= room.y + room.height;
}

// Structure Control runs for default routes only on the local worker (D41, D55).
function routedFamily(id: string) {
  return id === 'flux-control' || id === outlineId;
}

function requireDesignAccess({ workflow, routed }: Pick<Spec, 'workflow' | 'routed'>,
  local?: LocalDesign, defaultMaterialRouting = false) {
  if (!isTrialDesign(workflow.id)) return;
  if (local) return;
  if (defaultMaterialRouting && routed && routedFamily(workflow.id)) return;
  throw new InvalidTransition();
}

export function checkDesignAccess(tx: Snapshot, project: string, job: string, local?: LocalDesign,
  defaultMaterialRouting = false) {
  if (tx.get('SELECT 1 FROM refinements WHERE project=? AND job=?', project, job)) {
    requireDesignAccess(frozen(tx, project, job), local, defaultMaterialRouting);
  }
}

// The registered version determines the model and processing. Recovery uses
// the saved seed, never the current harness or its next planned run.
function designRun(workflow: Workflow, seed: number) {
  const entry = lookupLayer(workflow);
  if (!entry || !isDesignProcessing(entry.processing)) throw new MissingReference();
  return { model: entry.model, processing: entry.processing, seed };
}

// Reconstruct the inputs from the immutable request and revision, including
// the original design reference on issue retries. A queue row cannot swap
// in a different mask, method or prompt just before the readiness probe.
export function validateFrozenInputs(tx: Snapshot, job: Job, spec: Spec, row = tx.get(
  `SELECT p.owner_id, r.request, w.refinement_version AS version
    FROM refinements r JOIN projects p ON p.id=r.project
    JOIN worker_jobs w ON w.project=r.project AND w.id=r.job WHERE r.project=? AND r.job=?`, job.projectId, job.id)) {
  if (!row) throw new MissingReference();
  const { projectId, payload } = job;
  const scope = { ownerId: String(row.owner_id), projectId };
  const scene = openRevision(tx, scope, spec.revisionId);
  const raw: unknown = JSON.parse(String(row.request));
  const request = SubmitRefinement.or(RetryElement).parse(raw);
  validateUpgrade(tx, projectId, job.id, request, spec);
  if ('payload' in request ? request.requestId !== job.requestId || !equal(request.payload, payload)
    : !equal(request, payload)) throw new MissingReference();
  const expected = 'payload' in request ? refinementInputs(tx, scene, request, spec.workflow)
    : retryInputs(tx, scope, request, scene);
  if (!expected || spec.workflow.id !== expected.workflow.id) throw new MissingReference();
  // The default version may have advanced since submission. A saved
  // workflow of the same kind stays pinned unless explicitly upgraded.
  const source = getArtwork(tx, projectId, (expected.prior ?? expected.parent).id);
  // Direct designs can either inherit the previous graph (old writer)
  // or start a registered design. Unupgraded retries still inherit.
  const freshDesign = 'payload' in request && expected.operation.kind === 'regenerate'
    && isDesignProcessing(lookupLayer(spec.workflow)?.processing);
  const inherited = !freshDesign && !request.workflow && source.workflow.id === spec.workflow.id;
  if (inherited ? !equal(source.workflow, spec.workflow)
    : spec.color ? !equal(spec.workflow, colorWorkflow) : !lookupLayer(spec.workflow)) throw new MissingReference();
  const inputId = (expected.prior ?? expected.parent).id;
  const maskInputId = expected.maskInput?.id;
  expected.workflow = spec.workflow;
  if (row.version === 1900) {
    // Original retry records used prior only for the input mask.
    expected.prior = expected.maskInput;
    delete expected.maskInput;
  }
  const bound = bindDesign(tx, projectId, expected);
  if (isTrialDesign(spec.workflow.id) && !spec.designRun) throw new MissingReference();
  if (spec.designRun) {
    if (!bound.designInput) throw new MissingReference();
    bound.designRun = designRun(bound.workflow, spec.designRun.seed);
  }
  if (spec.routed) {
    // The grant must come from the source job or from a direct material or shape request.
    const { operation } = expected;
    const direct = 'payload' in request && !request.upgradeOf && operation.kind === 'regenerate'
      && classifyRefinement(operation.prompt, target(scene, spec.elementId).name).kind
        === (spec.workflow.id === outlineId ? 'shape' : 'material');
    if (job.comparisonId || !routedFamily(spec.workflow.id) || !(expected.routed || direct)) {
      throw new MissingReference();
    }
    bound.routed = true;
  }
  if (job.comparisonId) bound.comparisonId = job.comparisonId;
  if (!equal(spec, JSON.parse(JSON.stringify(bound)))) throw new MissingReference();
  return { inputId, maskInputId };
}

export function matchesDesignResult(spec: Spec, model: string, evidence: Record<string, unknown>) {
  const { designInput, designRun: run, operation, workflow } = spec;
  return !!designInput?.maskId && operation.kind === 'regenerate'
    && (!isTrialDesign(workflow.id) || !!run)
    && (!run || (run.model === model && run.processing === evidence.processing && run.seed === evidence.seed))
    && matchesDesign({ ...evidence, model }, workflow, operation.prompt, designInput.maskId);
}

export function freeze(tx: Transaction, project: string, job: string, request: Request | Retry, inputs: Spec,
  local?: LocalDesign, comparisonId?: string, defaultMaterialRouting = false) {
  requireDesignAccess(inputs, local, defaultMaterialRouting);
  const spec = bindDesign(tx, project, inputs);
  if (comparisonId) spec.comparisonId = comparisonId;
  validateUpgrade(tx, project, job, request, spec);
  OperationInput.parse({ requestId: job, workflow: spec.workflow, operation: spec.operation });
  z.literal(true).parse(brushFits(spec));
  if (spec.designInput && (local || (defaultMaterialRouting && spec.routed))) {
    spec.designRun = designRun(spec.workflow, local ? local.seed(job) : randomInt(2 ** 32));
  }
  tx.run('INSERT INTO refinements(project, job, request, spec) VALUES (?, ?, ?, ?)',
    project, job, JSON.stringify(request), JSON.stringify(Spec.parse(spec)));
}

export function frozen(tx: Snapshot, project: string, job: string) {
  const row = tx.get('SELECT spec FROM refinements WHERE project=? AND job=?', project, job);
  if (!row) throw new MissingReference();
  return Spec.parse(JSON.parse(String(row.spec)));
}

function workflow(kind: Parameters<typeof selectLayerWorkflow>[0], record: Artwork, choice?: 'latest') {
  const latest = selectLayerWorkflow(kind);
  return selectLayerWorkflow(kind, record.workflow.id === latest.id ? record.workflow : undefined, choice);
}

export function requestRefinement(tx: Transaction, scope: Scope, request: Request, local?: LocalDesign,
  defaultMaterialRouting = false) {
  const { projectId } = scope;
  const { payload, requestId } = request;
  if (request.upgradeOf) rejectComparisonSource(tx, projectId, request.upgradeOf);
  const job = submitJob(tx, projectId, requestId, payload);
  if (job.comparisonId) throw new InvalidTransition();
  const prior = tx.get('SELECT request FROM refinements WHERE project=? AND job=?', projectId, job.id);
  if (prior) {
    requireDesignAccess(frozen(tx, projectId, job.id), local, defaultMaterialRouting);
    if (!equal(JSON.parse(String(prior.request)), request)) throw new InvalidTransition();
    return job;
  }
  const { scene } = openScene(tx, scope);
  if (scene.state !== 'built') throw new MissingReference();
  freeze(tx, projectId, job.id, request,
    refinementInputs(tx, scene, request, undefined, local, defaultMaterialRouting),
    local, undefined, defaultMaterialRouting);
  return job;
}

export function refinementInputs(tx: Snapshot, scene: BuiltScene, request: Request, recorded?: Workflow,
  local?: LocalDesign, defaultMaterialRouting = false): Spec {
  const { payload } = request;
  const { change, elementId } = payload;
  if (scene.revisionId !== payload.revisionId) throw new RevisionConflict(scene);
  const base = registration(scene, elementId);
  const { id, sourceId, maskId, crop } = base.parent;
  if (base.role !== 'prop' || id !== payload.variantId || (change.kind === 'mask'
    && (sourceId !== request.sourceId || !maskId || maskId !== request.maskId))) throw new MissingReference();
  const record = getArtwork(tx, scene.projectId, id);
  const bounds = sourceBounds(record);
  const registrationBounds = bounds ? { sourceBounds: bounds } : {};
  // Restore and explicit upgrades both stay in the original workflow family.
  const source = { sourceId, dimensions: crop.source };
  const upgraded = request.upgradeOf ? tx.get(
    "SELECT spec ->> '$.workflow.id' AS family FROM refinements WHERE project=? AND job=?",
    scene.projectId, request.upgradeOf)?.family : undefined;
  if (request.upgradeOf && typeof upgraded !== 'string') throw new InvalidTransition();
  if (change.kind === 'shape') {
    // The drawing names its own method. It runs only for a request that routes
    // to it, in the room this revision gives the prop.
    const { drawing, prompt } = change;
    const room = shapeRoom(scene, elementId)?.room;
    if ((request.upgradeOf && upgraded !== outlineId) || (recorded && recorded.id !== outlineId)
      || !room || !equal(room, drawing.room)
      || planRefinementRoute(prompt, target(scene, elementId).name, base.parent, true, true).kind !== 'shape') {
      throw new InvalidTransition();
    }
    const routed = request.upgradeOf ? frozen(tx, scene.projectId, request.upgradeOf).routed
      : defaultMaterialRouting || undefined;
    // Later Keep strokes may reveal paint anywhere in the room.
    return { ...base, sourceBounds: room, operation: { kind: 'regenerate', ...source, region: room, prompt, drawing },
      workflow: selectLayerWorkflow('regenerate', outlineWorkflow, 'latest'), ...(routed && { routed }) };
  }
  const operation = change.kind === 'mask'
    ? { kind: 'refine' as const, ...source, maskId: maskId!, marks: change.marks }
    : { kind: 'regenerate' as const, ...source, region: crop.region, prompt: change.prompt };
  const family = request.upgradeOf ? upgraded : recorded?.id ?? local?.family;
  // A drawing is the only way into the redrawn outline.
  if (family === outlineId) throw new InvalidTransition();
  if (operation.kind === 'regenerate' && (isTrialDesign(family) || (local && family === 'flux-variant'))) {
    const workflow = selectLayerWorkflow('regenerate', { id: family, version: 'v1' }, 'latest');
    // An explicit upgrade keeps the source job's grant.
    const routed = request.upgradeOf ? frozen(tx, scene.projectId, request.upgradeOf).routed : undefined;
    return { ...base, ...registrationBounds, operation, workflow, ...(routed && { routed }) };
  }
  if (operation.kind === 'regenerate' && (!family || family === colorWorkflow.id) && maskId && base.parent.effects
    && crop.region.width === crop.output.width && crop.region.height === crop.output.height) {
    const hex = colorTarget(operation.prompt, target(scene, elementId).name);
    const selected = record.workflow.id === colorWorkflow.id && !request.workflow ? record.workflow : colorWorkflow;
    if (hex) return { ...base, ...registrationBounds, operation, workflow: selected,
      color: { variantId: id, hex, toneSourceId: toneSource(tx, scene.projectId, record) } };
  }
  if (operation.kind === 'regenerate' && !family && defaultMaterialRouting) {
    const route = planRefinementRoute(operation.prompt, target(scene, elementId).name, base.parent, true);
    if (route.kind === 'material') {
      const selected = selectLayerWorkflow('regenerate', route.workflow, 'latest');
      return { ...base, ...registrationBounds, operation, workflow: selected, routed: true };
    }
  }
  // A new prompt describes a new design, even on an older generated prop.
  // Existing request IDs replay above and issue retries use retryInputs.
  const selected = operation.kind === 'regenerate' && maskId
    ? selectLayerWorkflow(operation.kind) : workflow(operation.kind, record, request.workflow);
  return { ...base, ...registrationBounds, operation, workflow: selected };
}

// Called in the same transaction as the authenticated issue retry. An old
// report always points at its saved artwork, even if the live scene moved on.
export function freezeRetry(tx: Transaction, scope: Scope, job: string, request: Retry, local?: LocalDesign,
  defaultMaterialRouting = false) {
  const { projectId } = scope;
  if (tx.get('SELECT 1 FROM refinements WHERE project=? AND job=?', projectId, job)) {
    requireDesignAccess(frozen(tx, projectId, job), local, defaultMaterialRouting);
    return;
  }
  const spec = retryInputs(tx, scope, request);
  if (spec) freeze(tx, projectId, job, request, spec, local, undefined, defaultMaterialRouting);
  else if (request.upgradeOf) throw new InvalidTransition();
}

function reportedArtwork(tx: Snapshot, scope: Scope, request: Retry) {
  const { projectId } = scope;
  const result = readJob(tx, projectId, request.jobId).result;
  if (result?.kind !== 'build' && result?.kind !== 'candidate') return;
  if (result.kind === 'candidate' && result.elementId !== request.elementId) throw new MissingReference();
  const id = result.kind === 'build'
    ? target(openRevision(tx, scope, result.revisionId), request.elementId).variantId : result.variantId;
  return linkedArtwork(tx, projectId, id);
}

// A pending 1900 retry had no report variant in its spec. Recover it from
// the immutable report without changing the saved operation or workflow.
export function publicationInputs(tx: Snapshot, job: Job) {
  const { projectId } = job;
  const spec = frozen(tx, projectId, job.id);
  // A 1900 API cannot map between a built plate and the concept source.
  // Capture its submission-time fallback before supplying the missing report.
  const legacyPlatePivot = spec.role === 'background' && !spec.prior ? spec.manual : undefined;
  const retry = RetryElement.safeParse(job.payload);
  if (retry.success && (!spec.prior || (spec.operation.kind === 'refine' && !spec.maskInput))) {
    const owner = tx.get('SELECT owner_id FROM projects WHERE id=?', projectId);
    const report = reportedArtwork(tx, { projectId, ownerId: String(owner?.owner_id) }, retry.data);
    if (!report) throw new MissingReference();
    spec.maskInput = spec.prior;
    spec.prior = report.variant;
  }
  // Regeneration creates a new full-size source for later extraction.
  // Judge every frame against the concept saved at initialization, even
  // when the reported variant and its source have both changed.
  const frameConceptId = spec.role === 'frame' ? Id.parse(tx.get(`
    SELECT r.request ->> '$.approval.conceptId' AS concept
    FROM scene_receipts r JOIN scenes s ON s.id=r.scene
    WHERE s.project_id=? ORDER BY r.seq LIMIT 1`, projectId)?.concept) : undefined;
  return { ...spec, legacyPlatePivot, frameConceptId };
}

function retiredReference(tx: Snapshot, project: string, record: Artwork, spec: Spec) {
  const { designInput: input, designRun: run, operation, workflow } = spec;
  const { settings, references } = record;
  const originalId: unknown = settings.originalId;
  if (!run || !input?.maskId || operation.kind !== 'regenerate' || spec.role !== 'prop'
    || (!spec.prior && !equal(input, spec.parent))
    || !equal(linkedArtwork(tx, project, input.id).variant, input)
    || input.sourceId !== operation.sourceId
    // A drawn shape change paints the prop's room, which holds its crop.
    || !(operation.drawing ? holds(operation.region, input.crop.region) : equal(input.crop.region, operation.region))
    || !equal(input.crop.source, operation.dimensions)
    || !equal(record.variant.crop.region, operation.region) || !equal(record.variant.crop.source, operation.dimensions)
    || !record.derivatives.includes(String(originalId))
    || !references.includes(publishedInput(tx, project, record, operation))
    || !references.includes(input.id) || !references.includes(input.maskId) || !references.includes(input.sourceId)
    || record.prompt !== operation.prompt || record.model !== run.model || settings.seed !== run.seed
    || !matchesRetiredTrial(settings, workflow.id, run.processing, run.model, operation.prompt, input.maskId)) {
    throw new MissingReference();
  }
  return input;
}

export function retryInputs(tx: Snapshot, scope: Scope, request: Retry, revision?: BuiltScene): Spec | undefined {
  const { projectId } = scope;
  rejectComparisonSource(tx, projectId, request.jobId);
  const record = reportedArtwork(tx, scope, request);
  if (!record) return;
  const bounds = sourceBounds(record);
  const registrationBounds = bounds ? { sourceBounds: bounds } : {};
  const scene = revision ?? openScene(tx, scope).scene;
  if (scene.state !== 'built') throw new MissingReference();
  const base = registration(scene, request.elementId);
  if (record.variant.assetId !== base.parent.assetId) throw new MissingReference();
  const saved = OperationInput.shape.operation.parse(record.settings.operation);
  const { strategy, workflow: choice } = request;
  let routed: true | undefined;
  if (isTrialDesign(record.workflow.id)) {
    const spec = frozen(tx, projectId, request.jobId);
    routed = spec.routed;
    if (!equal(record.workflow, spec.workflow) || !equal(saved, spec.operation)
      || spec.designInput?.id !== record.settings.designVariantId) throw new MissingReference();
    if (!lookupLayer(record.workflow)) {
      if (choice !== 'latest' || (strategy && strategy !== 'regenerate')) throw new MissingReference();
      const designInput = retiredReference(tx, projectId, record, spec);
      return { ...base, ...registrationBounds, prior: record.variant, operation: saved, designInput,
        ...(routed && { routed }), workflow: selectLayerWorkflow('regenerate', record.workflow, choice) };
    }
    if (!matchesDesignResult(spec, record.model, record.settings)) throw new MissingReference();
  }
  if (saved.kind === 'concept') throw new MissingReference();
  let operation = saved;
  const local = record.workflow.id === colorWorkflow.id;
  if (local && !strategy) {
    if (saved.kind !== 'regenerate' || base.role !== 'prop') throw new InvalidTransition();
    const color = ColorEdit.parse(record.settings.color);
    if (color.toneSourceId !== toneSource(tx, projectId, record)) throw new MissingReference();
    return { ...base, ...registrationBounds, prior: record.variant, operation, workflow: choice ? colorWorkflow : record.workflow, color };
  }
  let selected = selectLayerWorkflow(saved.kind, local ? undefined : record.workflow, choice);
  if (base.role === 'background') {
    if (saved.kind !== 'inpaint' || (strategy && strategy !== 'inpaint' && strategy !== 'reconstruct')) {
      throw new InvalidTransition();
    }
    if (strategy && selectLayerWorkflow(strategy).id !== selected.id) selected = selectLayerWorkflow(strategy);
  } else if (strategy && (local || saved.kind !== strategy)) {
    if (strategy !== 'extract' && strategy !== 'regenerate') throw new InvalidTransition();
    const { sourceId, crop } = record.variant;
    const source = { sourceId, dimensions: crop.source, region: crop.region };
    const prompt = base.role === 'frame'
      ? 'Recreate the reference frame with complete rails around the clear reel opening. Preserve its placement, size and style. No symbols.'
      : record.prompt || 'Redesign this prop using the reference';
    operation = strategy === 'extract' ? { kind: strategy, ...source } : { kind: strategy, ...source, prompt };
    selected = strategy === 'regenerate' ? selectRepairWorkflow(choice) : workflow(strategy, record, choice);
  }
  // A repeat uses the original mask input. Earlier split-lineage records
  // named it maskVariantId. Both the 1900 writer and current writer read
  // inputVariantId when that field is absent.
  const maskInput = operation.kind === 'refine'
    ? getArtwork(tx, projectId, Id.parse(record.settings.maskVariantId ?? record.settings.inputVariantId)).variant
    : undefined;
  return { ...base, ...registrationBounds, prior: record.variant, maskInput, workflow: selected, operation,
    ...(routed && routedFamily(selected.id) && { routed }) };
}

// Restore retains registered variants but restores earlier pivot choices.
// Follow the restored history when distinguishing an artist adjustment
// from an automatic mapping, even if the two coordinates happen to match.
function pivotHistory(tx: Snapshot, scene: BuiltScene, elementId: string, revisionId: string) {
  let through = Number.MAX_SAFE_INTEGER;
  const changes = [];
  for (const row of tx.all(`SELECT v.seq, origin.seq AS restored, r.inverse, r.request -> '$.command' AS command,
      f.spec ->> '$.operation.kind'='regenerate' AND json_type(f.spec,'$.color') IS NULL AS design
    FROM scene_receipts r JOIN scene_revisions v ON v.id=r.revision
    LEFT JOIN scene_revisions origin ON origin.id=r.point ->> '$.restoredFrom' AND origin.scene=r.scene
    LEFT JOIN refinements f ON f.project=? AND f.candidate=r.request ->> '$.command.edit.variantId'
    WHERE r.scene=? AND v.seq <= (SELECT seq FROM scene_revisions WHERE id=?) AND
      (r.point ->> '$.kind'='restore' OR (r.request ->> '$.command.target'=? AND
       (r.request ->> '$.command.edit.type'='SetPivot' OR json_type(r.request,'$.command.edit.initialPivot') IS NOT NULL)))
    ORDER BY v.seq DESC`, scene.projectId, scene.sceneId, revisionId, elementId)) {
    if (Number(row.seq) > through) continue;
    if (row.restored !== null) {
      through = Number(row.restored);
      continue;
    }
    changes.push(row);
  }
  const variants = new Map(scene.variants.map(v => [v.id, v]));
  const history = new Map<string, { anchor: Point | undefined; inverses: unknown[] }>();
  const artist = (id: string) => !!history.get(id)?.inverses.length;
  const anchor = (id: string) => artist(id) ? undefined : history.get(id)?.anchor;
  for (const row of changes.reverse()) {
    const { target, edit, expected } = EditCommand.parse(JSON.parse(String(row.command)));
    if (edit.type === 'SetPivot') {
      // Only an exact guarded inverse cancels an adjustment. An unguarded
      // reset is an artist choice, even if it restores the original value.
      const state = history.get(edit.variantId) ?? { anchor: undefined, inverses: [] };
      const { inverses } = state;
      if (expected && equal(inverses.at(-1), { target, edit, expected })) inverses.pop();
      else inverses.push(row.inverse && JSON.parse(String(row.inverse)));
      history.set(edit.variantId, state);
    } else if (edit.type === 'SelectVariant') {
      // A registered correction or color copies the previous anchor in
      // source space. An artist adjustment starts a new baseline at the
      // measured foot. Generated artwork starts its own coordinate system.
      let point;
      if (edit.initialPivot && expected?.type === 'SelectVariant') {
        point = row.design ? sourcePoint(variants.get(edit.variantId)!, edit.initialPivot)
          : anchor(expected.variantId) ?? sourcePoint(variants.get(expected.variantId)!);
      }
      history.set(edit.variantId, { anchor: point, inverses: [] });
    }
  }
  return { artist, anchor };
}

// A correction can reveal a lower foot while its source pixels stay fixed.
// Carry the automatic anchor offset in source units. The replacement has
// its own silhouette, so neither crop origin is part of this displacement.
function designPivot(parent: VariantRef, variant: VariantRef, anchor?: Point) {
  const foot = sourcePoint(parent);
  if (!anchor || equal(anchor, foot)) return;
  const { output, region } = variant.crop;
  return { x: variant.pivot.x + (anchor.x - foot.x) * output.width / region.width,
    y: variant.pivot.y + (anchor.y - foot.y) * output.height / region.height };
}

function registrationEdit(tx: Snapshot, scene: BuiltScene, spec: Spec, artwork: Artwork) {
  const { elementId, operation, color } = spec;
  const { variant } = artwork;
  const live = registration(scene, elementId);
  const registeredProp = live.role === 'prop' && variant.assetId === live.parent.assetId
    && (!!color || operation.kind === 'refine' || operation.kind === 'extract')
    && toneSource(tx, scene.projectId, artwork) === toneSource(tx, scene.projectId,
      getArtwork(tx, scene.projectId, live.parent.id));
  const design = live.role === 'prop' && operation.kind === 'regenerate' && !color;
  const retained = scene.variants.some(v => v.id === variant.id);
  // A late design still needs its submission anchor for comparison. An
  // already registered alternative has its own saved pivot in this scene.
  const late = design && live.parent.id !== spec.parent.id;
  if (late && retained) return {};
  const history = design ? pivotHistory(tx, scene, elementId, late ? spec.revisionId : scene.revisionId) : undefined;
  const mapped = history ? designPivot(spec.parent, variant, history.anchor(spec.parent.id))
    : mappedPivot(live, variant, operation, registeredProp);
  if (!retained) return { variant, initialPivot: mapped };
  const pivots = target(scene, elementId).pivots;
  const existing = pivots && Object.hasOwn(pivots, variant.id) ? pivots[variant.id] : undefined;
  // Record a fresh source mapping even at the same coordinates. The parent
  // may now have an artist-set pivot where it previously had an automatic one.
  if (equal(existing, mapped) && !(registeredProp && mapped)) return {};
  if ((history ?? pivotHistory(tx, scene, elementId, scene.revisionId)).artist(variant.id)) return {};
  return { initialPivot: mapped ?? null };
}

function comparison(tx: Snapshot, scope: Scope, id: string) {
  const { projectId } = scope;
  const row = tx.get('SELECT job FROM refinements WHERE project=? AND candidate=?', projectId, id);
  if (!row) throw new MissingReference();
  const jobId = String(row.job);
  const spec = frozen(tx, projectId, jobId);
  const { elementId, revisionId, parent } = spec;
  const { scene } = openScene(tx, scope);
  if (scene.state !== 'built') throw new MissingReference();
  const { variantId: current, pivots } = target(scene, elementId);
  const artwork = getArtwork(tx, projectId, id);
  const edit = registrationEdit(tx, scene, spec, artwork);
  const pivot = edit.initialPivot === undefined && pivots && Object.hasOwn(pivots, id)
    ? pivots[id]! : edit.initialPivot ?? artwork.variant.pivot;
  const item = { jobId, elementId, revisionId, variantId: parent.id, current, currentRevision: scene.revisionId,
    superseded: current !== parent.id && current !== id, pivot, artwork };
  return { item, edit, scene };
}

export function candidate(tx: Snapshot, scope: Scope, id: string) {
  return comparison(tx, scope, id).item;
}

export function applyCandidate(tx: Transaction, scope: Scope, input: z.infer<typeof ApplyCandidate>) {
  const { confirmation, ...selection } = input;
  const { requestId, elementId, candidateId, revisionId, variantId } = selection;
  const { item, edit, scene } = comparison(tx, scope, candidateId);
  if (item.elementId !== elementId) throw new MissingReference();
  const repeated = tx.get(`SELECT r.request FROM scene_receipts r JOIN scenes s ON r.scene=s.id
    WHERE s.project_id=? AND r.command=?`, scope.projectId, requestId);
  if (repeated) {
    // Older versions may have calculated a different registration. Check
    // the public request, then let editScene verify the exact stored receipt,
    // including actor, confirmation and ownership, before returning it.
    const request: unknown = JSON.parse(String(repeated.request));
    const saved = EditCommand.safeParse(
      request && typeof request === 'object' && 'command' in request ? request.command : undefined,
    ).data;
    if (!saved || saved.commandId !== requestId || saved.target !== elementId || saved.expectedRevision !== revisionId
      || saved.edit.type !== 'SelectVariant' || saved.edit.variantId !== candidateId
      || !equal(saved.expected, { type: 'SelectVariant', variantId })
      || !tx.get(`SELECT 1 FROM project_chat WHERE project=? AND entry ->> '$.jobId'=?
        AND entry ->> '$.message.action.kind'='select' AND entry ->> '$.message.action.requestId'=?`,
      scope.projectId, item.jobId, requestId)) throw new RevisionConflict(scene);
    return editScene(tx, scope, saved, { actor: 'artist', confirmation });
  }
  if (item.currentRevision !== revisionId || item.current !== variantId || item.variantId !== variantId) {
    throw new RevisionConflict(scene);
  }
  const result = editScene(tx, scope, {
    commandId: requestId, expectedRevision: revisionId, target: elementId,
    expected: { type: 'SelectVariant', variantId },
    edit: { type: 'SelectVariant', variantId: candidateId, ...edit },
  }, { actor: 'artist', confirmation });
  appendChat(tx, scope.projectId, item.jobId, {
    kind: 'action', action: { kind: 'select', ...selection },
  });
  return result;
}
