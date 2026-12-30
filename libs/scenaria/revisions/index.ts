import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { getArtwork } from '../artwork/index.ts';
import {
  ApprovedBreakdown, BuiltScene, EventEnvelope, Id, JobPayload, JobResult, WholeGameDisabled, type SceneDocument,
} from '../contracts/index.ts';
import { savedRepairs, savedSplits } from '../jobs/index.ts';
import { appendEvent, latestSequence, type Snapshot, type Transaction } from '../persistence/src/index.ts';
import { ownedProject, type Project } from '../projects/index.ts';
import { getJob } from '../queue/index.ts';
import {
  applyEdit, commandProjection, Edit, EditCommand, editVariantIds, Expected, initializeFromPieces as applyInitializeFromPieces,
  InitializeFromPieces, initializeScene, InitializeScene, isWholeGameEdit, lastShown, LockError, SceneConflict,
  inverseFor, type CommandContext, type FinishedSplits,
} from '../scene/index.ts';
import { shownLayers, type SavedSplit } from '../splits/saved.ts';
import { checkLightRestore, historyEntries, independent, restorable, restoreScene, structuralLight } from './changes.ts';
import { SnapshotName } from './snapshot.ts';

export const SnapshotCommand = z.strictObject({
  commandId: Id, expectedRevision: Id, name: SnapshotName,
});
export const RestoreCommand = z.strictObject({ commandId: Id, expectedRevision: Id, revisionId: Id });

const point = z.strictObject({
  commandId: Id, revisionId: Id, at: z.int(), actor: z.enum(['artist', 'director']),
  changes: z.array(z.strictObject({ target: Id, edit: Edit, expected: Expected.optional() })),
  kind: z.enum(['manual', 'prompt', 'named', 'restore']),
  promptId: Id.optional(), name: z.string().optional(), restoredFrom: Id.optional(),
});
type Point = z.infer<typeof point>;
type Scope = { ownerId: string; projectId: string };
type Authority = { actor: 'artist'; confirmation?: string | undefined } | { actor: 'director'; promptId: string };
type Result = { scene: BuiltScene; inverse?: ReturnType<typeof applyEdit>['inverse']; rebased?: true };

export class RevisionMissing extends Error {}
export { WholeGameDisabled };
export class RevisionConflict extends Error {
  readonly saved: BuiltScene;
  readonly reason: string | undefined;
  constructor(saved: BuiltScene, reason?: string) {
    super(reason ?? 'Scene conflict');
    this.saved = saved;
    this.reason = reason;
  }
}

function owned(tx: Snapshot, scope: Scope) {
  const project = ownedProject(tx, scope.ownerId, scope.projectId);
  if (!project) throw new RevisionMissing();
  return project;
}

function validateArtwork(tx: Snapshot, project: Project, scene: BuiltScene) {
  if (scene.projectId !== project.projectId || scene.sceneId !== project.sceneId) throw new RevisionMissing();
  const ids = scene.variants.map(variant => variant.id);
  const known = tx.get(`SELECT count(*) AS n FROM artwork_variants
    WHERE project=? AND id IN (SELECT value FROM json_each(?))`, project.projectId, JSON.stringify(ids));
  if (known?.n !== ids.length) throw new RevisionMissing();
  const files = new Set<string>();
  for (const variant of scene.variants) {
    // Publication already checked every file in this immutable record. Require
    // an exact match, including the source, crop, mask, effects and pivot.
    const record = getArtwork(tx, project.projectId, variant.id);
    if (!isDeepStrictEqual(record.variant, variant)) throw new RevisionMissing();
    for (const id of [variant.id, variant.sourceId, variant.maskId, variant.effects?.glow,
      variant.effects?.shadow, ...record.derivatives, ...record.references]) if (id) files.add(id);
  }
  const missing = tx.get(`SELECT 1 FROM json_each(?) link WHERE NOT EXISTS
    (SELECT 1 FROM artwork_files WHERE project=? AND id=link.value) LIMIT 1`,
  JSON.stringify([...files]), project.projectId);
  if (missing) throw new RevisionMissing();
  const { maskId } = scene.grid;
  const { width, height } = scene.layouts.landscape.size;
  if (maskId) {
    if (!tx.get("SELECT 1 FROM artwork_files WHERE project=? AND id=? AND width=? AND height=? AND format='png'",
      project.projectId, maskId, width, height)) throw new RevisionMissing();
    const isDerivative = tx.get(`SELECT 1 FROM artwork_variants v, json_each(v.record, '$.derivatives') d
      WHERE v.project=? AND d.value=? LIMIT 1`, project.projectId, maskId);
    const isReelMaskAsset = tx.get(`SELECT 1 FROM artwork_variants
      WHERE project=? AND id=? AND json_extract(record, '$.variant.assetId')='reel-mask' LIMIT 1`,
    project.projectId, maskId);
    if (!isDerivative && !isReelMaskAsset) throw new RevisionMissing();
  }
  return scene;
}

/**
 * The layers of two splits never mix, so a swap has to show exactly one finished split of this project, or one
 * of its corrections. A correction is applied only from its own split. Undo, Redo and History can also bring
 * back one that the scene has shown. `before` is the last revision before this change.
 */
function validateSwaps(tx: Snapshot, project: string, scene: string, { changes, kind }: Pick<Point, 'changes' | 'kind'>, request: unknown,
  before: number) {
  const swaps = changes.flatMap(({ edit }) => edit.type === 'SwapSplit' ? [edit] : []);
  if (!swaps.length) return;
  const splits = savedSplits(tx, project), repairs = savedRepairs(tx, project);
  const key = (mask: string, ids: (string | undefined)[]) => JSON.stringify([mask, ...ids.map(id => id ?? null)]);
  const known = new Set([...splits, ...repairs.map(({ repaired }) => repaired)].map(({ input: { reelMask }, layers: { background, panel, frame, foreground } }) =>
    key(reelMask, [background, panel, frame, foreground])));
  for (const { maskId, layers: { background, panel, frame, foreground } } of swaps) {
    if (!known.has(key(maskId, [background.id, panel?.variant.id, frame?.variant.id, foreground.id]))) throw new RevisionMissing();
    const repair = repairs.find(({ repaired }) => repaired.input.reelMask === maskId);
    if (!repair) continue;
    const back = kind === 'restore' || editRequest.parse(request).command.expected !== undefined;
    const mask = "document ->> '$.grid.maskId'";
    const row = back ? tx.get(`SELECT 1 FROM scene_revisions WHERE scene=? AND seq<=? AND ${mask}=? LIMIT 1`, scene, before, maskId)
      : tx.get(`SELECT ${mask} AS mask FROM scene_revisions WHERE scene=? AND seq=?`, scene, before);
    if (!row || (!back && shownLayers(String(row.mask), splits, repairs)?.of !== repair.of)) throw new RevisionMissing();
  }
}

function load(tx: Snapshot, project: Project, revisionId?: string) {
  const row = revisionId === undefined
    ? tx.get('SELECT document FROM scene_revisions WHERE scene=? ORDER BY seq DESC LIMIT 1', project.sceneId)
    : tx.get('SELECT document FROM scene_revisions WHERE scene=? AND id=?', project.sceneId, revisionId);
  if (!row) throw new RevisionMissing();
  return validateArtwork(tx, project, BuiltScene.parse(JSON.parse(String(row.document))));
}

function hasScene(tx: Snapshot, project: Project) {
  return !!tx.get('SELECT 1 FROM scene_revisions WHERE scene=? LIMIT 1', project.sceneId);
}

export function openScene(tx: Snapshot, scope: Scope) {
  const project = owned(tx, scope);
  const { projectId, sceneId } = project;
  const scene: SceneDocument = hasScene(tx, project) ? load(tx, project) : { projectId, sceneId, state: 'unbuilt' };
  return { scene, cursor: latestSequence(tx, projectId) };
}

function parsePoint(raw: unknown) {
  return point.parse(JSON.parse(String(raw)));
}

const initialization = z.strictObject({ approval: ApprovedBreakdown, command: InitializeScene, promptId: Id });
const piecesInitialization = z.strictObject({ command: InitializeFromPieces, promptId: Id });
const editRequest = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('manual'), actor: z.literal('artist'), command: EditCommand,
    confirmation: z.string().optional() }),
  z.strictObject({ kind: z.literal('prompt'), actor: z.literal('director'), command: EditCommand, promptId: Id }),
]);
const undo = z.strictObject({ target: Id, edit: Edit, expected: Expected });

function parentRevision(tx: Snapshot, scene: string, revision: string) {
  const row = tx.get(`SELECT id,seq FROM scene_revisions WHERE scene=? AND seq <
    (SELECT seq FROM scene_revisions WHERE id=?) ORDER BY seq DESC LIMIT 1`, scene, revision);
  return row && { id: String(row.id), seq: Number(row.seq) };
}

type ReceiptWindow = { bases: ReadonlyMap<string, number>; before: number };

// Use the stored command, including its original base on a rebase. Replaying
function stripCarrierAncestors(parts: Record<string, string>) {
  return Object.fromEntries(Object.entries(parts).filter(([name]) => !name.startsWith('carrier ancestor ')));
}

function isLegacyReparentParts(
  prior: z.infer<typeof Expected> | undefined,
  computed: z.infer<typeof Expected> | undefined,
) {
  if (prior?.type !== 'SceneParts' || computed?.type !== 'SceneParts') return false;
  return isDeepStrictEqual(prior.parts, stripCarrierAncestors(computed.parts));
}

function isLegacyReparentReceipt(
  prior: z.infer<typeof undo>,
  computed: ReturnType<ReturnType<typeof inverseFor>['finish']>,
  command: EditCommand,
) {
  if (command.edit.type !== 'SetSceneLight' || command.edit.lightKind !== 'lamp' || command.edit.carrier !== undefined) {
    return false;
  }
  if (prior.target !== computed.target || !isDeepStrictEqual(prior.edit, computed.edit)) return false;
  return isLegacyReparentParts(prior.expected, computed.expected);
}

// Recovering a receipt verifies the exact stored command and inverse against the recorded revisions,
// against today's scene or lock policy could reject a valid historical edit.
function validateReplay(tx: Snapshot, entry: Point, request: unknown, inverse: unknown, project: string, scene: string,
  window: ReceiptWindow) {
  if (entry.kind !== 'manual' && inverse !== null) throw new RevisionMissing();
  if (entry.kind === 'named') {
    const saved = SnapshotCommand.parse(request);
    if (entry.actor !== 'artist' || saved.commandId !== entry.commandId || saved.name !== entry.name
      || saved.expectedRevision !== entry.revisionId) throw new RevisionMissing();
    return;
  }
  if (entry.kind === 'restore') {
    const saved = RestoreCommand.parse(request);
    if (entry.actor !== 'artist' || saved.commandId !== entry.commandId || saved.revisionId !== entry.restoredFrom
      || saved.expectedRevision !== parentRevision(tx, scene, entry.revisionId)?.id) throw new RevisionMissing();
    return;
  }
  if (entry.kind === 'prompt' && !entry.changes.length) {
    const piecesInit = piecesInitialization.safeParse(request);
    if (piecesInit.success) {
      const { command, promptId } = piecesInit.data;
      if (entry.actor !== 'director' || promptId !== entry.promptId || command.commandId !== entry.commandId
        || command.document.projectId !== project || command.document.sceneId !== scene) throw new RevisionMissing();
      const revRow = tx.get('SELECT document FROM scene_revisions WHERE scene=? AND id=?', scene, entry.revisionId);
      if (!revRow) throw new RevisionMissing();
      const savedDoc = BuiltScene.parse(JSON.parse(String(revRow.document)));
      if (!isDeepStrictEqual(savedDoc, { ...command.document, revisionId: entry.revisionId })) {
        throw new RevisionMissing();
      }
      return;
    }
    const { command, approval, promptId } = initialization.parse(request);
    if (entry.actor !== 'director' || promptId !== entry.promptId || command.commandId !== entry.commandId
      || command.approvalId !== approval.approvalId || command.planRevision !== approval.planRevision
      || approval.projectId !== project || approval.sceneId !== scene
      || command.document.projectId !== project || command.document.sceneId !== scene) throw new RevisionMissing();
    return;
  }
  const saved = editRequest.parse(request);
  const { commandId, expectedRevision, target, edit } = saved.command;
  const parent = parentRevision(tx, scene, entry.revisionId);
  if (!parent) throw new RevisionMissing();
  // A confirmation is bound to the reviewed head. Only unconfirmed edits
  // can have been submitted against an earlier revision of this scene.
  const rebased = expectedRevision !== parent.id;
  if (rebased) {
    if (saved.kind === 'manual' && saved.confirmation !== undefined) throw new RevisionMissing();
    if (!tx.get('SELECT 1 FROM scene_revisions WHERE scene=? AND id=? AND seq<?',
      scene, expectedRevision, parent.seq)) throw new RevisionMissing();
  }
  if (saved.kind !== entry.kind || saved.actor !== entry.actor || commandId !== entry.commandId
    || (saved.kind === 'prompt' && saved.promptId !== entry.promptId)
    || !isDeepStrictEqual(entry.changes, [{ target, edit }])) throw new RevisionMissing();
  if (!rebased && saved.kind !== 'manual') return;
  const row = tx.get('SELECT document FROM scene_revisions WHERE id=?', parent.id);
  if (!row) throw new RevisionMissing();
  const before = BuiltScene.parse(JSON.parse(String(row.document)));
  if (rebased && !canRebase(tx, before, saved.command, window)) throw new RevisionMissing();
  if (saved.kind === 'manual') {
    const prior = undo.parse(JSON.parse(String(inverse)));
    const next = tx.get('SELECT document FROM scene_revisions WHERE id=?', entry.revisionId);
    if (!next) throw new RevisionMissing();
    const after = BuiltScene.parse(JSON.parse(String(next.document)));
    // Recovery reconstructs the receipt without running today's write or lock policy.
    try {
      let computed: ReturnType<ReturnType<typeof inverseFor>['finish']>;
      try {
        computed = inverseFor(before, saved.command).finish(after);
      } catch (error) {
        if (!(error instanceof SceneConflict)
          || saved.command.edit.type !== 'SetSceneLight'
          || saved.command.edit.lightKind !== 'lamp'
          || saved.command.edit.carrier !== undefined
          || !isLegacyReparentParts(saved.command.expected, commandProjection(before, saved.command))) {
          throw error;
        }
        const withoutExpected = { ...saved.command };
        delete withoutExpected.expected;
        computed = inverseFor(before, withoutExpected).finish(after);
      }
      if (!isDeepStrictEqual(prior, computed) && !isLegacyReparentReceipt(prior, computed, saved.command)) {
        throw new RevisionMissing();
      }
    } catch (error) {
      if (error instanceof SceneConflict) throw new RevisionMissing();
      throw error;
    }
  }
}

// Recovery must inspect every receipt, including manual edits hidden or
// grouped by history(). The composite foreign key only covers the column.
export function validateHistory(tx: Snapshot, revisionProjects: ReadonlyMap<string, string>) {
  const missing = new Set(revisionProjects.keys());
  // Record creation receipts once. A named snapshot must not move a base
  // forward, and a long history must not be rescanned to find each base.
  const bases = new Map<string, number>();
  for (const row of tx.all(`SELECT r.seq,r.point,r.revision,r.command,r.account,r.request,r.inverse,r.scene,p.id,p.owner_id
    FROM scene_receipts r JOIN scenes s ON s.id=r.scene JOIN projects p ON p.id=s.project_id ORDER BY r.seq`)) {
    const entry = parsePoint(row.point);
    if (entry.commandId !== row.command || entry.revisionId !== row.revision || row.account !== row.owner_id
      || revisionProjects.get(entry.revisionId) !== row.id
      || (entry.kind === 'restore') !== (entry.restoredFrom !== undefined)
      || (entry.restoredFrom && revisionProjects.get(entry.restoredFrom) !== row.id)) {
      throw new RevisionMissing();
    }
    // Each commit creates one revision and one receipt. Named snapshots only
    // refer to an existing revision and cannot replace its original receipt.
    if (entry.kind !== 'named' && !missing.delete(entry.revisionId)) throw new RevisionMissing();
    const request: unknown = JSON.parse(String(row.request));
    validateSwaps(tx, String(row.id), String(row.scene), entry, request, parentRevision(tx, String(row.scene), entry.revisionId)?.seq ?? 0);
    validateReplay(tx, entry, request, row.inverse, String(row.id), String(row.scene),
      { bases, before: Number(row.seq) });
    if (entry.kind !== 'named') bases.set(entry.revisionId, Number(row.seq));
  }
  if (missing.size) throw new RevisionMissing();
}

// The request includes trusted attribution. Compare before checking the head:
// a retry after a lost response still gets its original revision and inverse.
function replay(tx: Snapshot, project: Project, scope: Scope, commandId: string, request: unknown) {
  const row = tx.get('SELECT * FROM scene_receipts WHERE scene=? AND command=?', project.sceneId, commandId);
  if (!row) return;
  if (scope.ownerId !== row.account || !isDeepStrictEqual(JSON.parse(String(row.request)), request)) {
    throw new RevisionConflict(load(tx, project));
  }
  const result: Result = { scene: load(tx, project, String(row.revision)) };
  if (row.inverse) {
    result.inverse = EditCommand.pick({ target: true, edit: true, expected: true }).required()
      .parse(JSON.parse(String(row.inverse)));
  }
  return { result, entry: parsePoint(row.point) };
}

function receipt(tx: Transaction, project: Project, scope: Scope, request: unknown, entry: Point,
  inverse?: Result['inverse']) {
  tx.run(`INSERT INTO scene_receipts(scene, command, revision, account, request, point, inverse)
    VALUES (?, ?, ?, ?, ?, ?, ?)`, project.sceneId, entry.commandId, entry.revisionId, scope.ownerId,
  JSON.stringify(request), JSON.stringify(point.parse(entry)), inverse ? JSON.stringify(inverse) : null);
}

function commit(tx: Transaction, project: Project, scope: Scope, request: unknown, result: Result,
  details: Omit<Point, 'revisionId' | 'at'>) {
  const { scene, inverse } = result;
  const { projectId, sceneId, revisionId } = validateArtwork(tx, project, scene);
  const last = tx.get('SELECT max(seq) AS seq FROM scene_revisions WHERE scene=?', sceneId);
  validateSwaps(tx, projectId, sceneId, details, request, Number(last?.seq ?? 0));
  tx.run('INSERT INTO scene_revisions(scene,id,document) VALUES (?,?,?)', sceneId, revisionId, JSON.stringify(scene));
  receipt(tx, project, scope, request, { ...details, revisionId, at: Date.now() }, inverse);
  const event = EventEnvelope.shape.event.parse({ type: 'revision', sceneId, revisionId });
  appendEvent(tx, projectId, JSON.stringify(event));
  return result;
}

// Worker only. The caller reads the current approval and verifies the job
// claim in this same transaction. Neither actor nor approval comes from HTTP.
export function initialize(tx: Transaction, scope: Scope, approval: ApprovedBreakdown,
  input: InitializeScene, promptId: string, options?: { verifiedMaskId?: string }) {
  const project = owned(tx, scope);
  const { projectId, sceneId } = project;
  const initialization = z.object({ approval: ApprovedBreakdown, command: InitializeScene, promptId: Id });
  // Apply and compare the same JSON values that a receipt can store.
  const request = initialization.parse(JSON.parse(JSON.stringify({
    approval: ApprovedBreakdown.parse(approval), command: InitializeScene.parse(input), promptId: Id.parse(promptId),
  })));
  const { command } = request;
  const prior = replay(tx, project, scope, command.commandId, request);
  if (prior) return prior.result;
  rejectNewLight(command.document);
  if (hasScene(tx, project)) throw new RevisionConflict(load(tx, project));
  const { conceptId, source } = request.approval;
  if (!tx.get('SELECT 1 FROM artwork_files WHERE project=? AND id=? AND width=? AND height=?',
    projectId, conceptId, source.width, source.height)) throw new RevisionMissing();
  validateMaskWrite(tx, projectId, undefined, command.document.grid.maskId, options?.verifiedMaskId);
  const { scene, commandId, actor } = initializeScene({ state: 'unbuilt', projectId, sceneId },
    request.approval, command, { actor: 'director', revisionId: randomUUID() });
  return commit(tx, project, scope, request, { scene }, { actor, commandId, kind: 'prompt', promptId, changes: [] });
}

export function validatePiecesProvenance(tx: Snapshot, projectId: string, command: InitializeFromPieces) {
  const conceptJob = getJob(tx, projectId, command.conceptJobId);
  const conceptPayload = conceptJob && JobPayload.safeParse(conceptJob.payload).data;
  if (!conceptJob || conceptPayload?.kind !== 'step' || conceptPayload.step !== 'concept'
    || conceptPayload.firstJobId !== undefined || !conceptPayload.plan
    || !isDeepStrictEqual(conceptPayload.plan, command.plan)) {
    throw new RevisionMissing();
  }
  const conceptRow = tx.get('SELECT result FROM job_results WHERE project=? AND job=?', projectId, command.conceptJobId);
  const conceptResult = conceptRow ? JobResult.parse(JSON.parse(String(conceptRow.result))) : undefined;
  if (!conceptResult || conceptResult.kind !== 'tries'
    || (!conceptResult.tries.some(t => t.status === 'ready') && conceptResult.pick?.choice.kind !== 'try')) {
    throw new RevisionMissing();
  }
  const elements = new Map(command.document.hierarchy.elements.map(e => [e.id, e]));
  const checkStepOutput = (stepJobId: string, variantId: string) => {
    const stepJob = getJob(tx, projectId, stepJobId);
    const stepPayload = stepJob && JobPayload.safeParse(stepJob.payload).data;
    if (!stepJob || stepPayload?.kind !== 'step') throw new RevisionMissing();
    const row = tx.get('SELECT result FROM job_results WHERE project=? AND job=?', projectId, stepJobId);
    const stepResult = row ? JobResult.parse(JSON.parse(String(row.result))) : undefined;
    if (!stepResult || stepResult.kind !== 'tries'
      || !stepResult.tries.some(t => t.status === 'ready' && t.variantId === variantId)) {
      throw new RevisionMissing();
    }
  };
  for (const piece of command.pieces) {
    const element = elements.get(piece.elementId);
    if (!element || !('variantId' in element) || element.variantId !== piece.variantId) {
      throw new RevisionMissing();
    }
    checkStepOutput(piece.stepJobId, piece.variantId);
    const checkEffect = (effect: typeof piece.shadow, expectedKind: 'shadow' | 'glow') => {
      if (!effect) return;
      const target = elements.get(effect.elementId);
      const isChild = 'children' in element && element.children.includes(effect.elementId);
      const casts = target !== undefined && 'castBy' in target && target.castBy === piece.elementId;
      if (!target || target.kind !== expectedKind || !('variantId' in target) || target.variantId !== effect.variantId
        || (!isChild && !casts)) {
        throw new RevisionMissing();
      }
      if (effect.stepJobId) checkStepOutput(effect.stepJobId, effect.variantId);
    };
    checkEffect(piece.shadow, 'shadow');
    checkEffect(piece.light, 'glow');
  }
}

export function initializeFromPieces(tx: Transaction, scope: Scope, input: InitializeFromPieces,
  promptId: string, options?: { wholeGame?: boolean; verifiedMaskId?: string }) {
  const project = owned(tx, scope);
  const { projectId, sceneId } = project;
  const request = piecesInitialization.parse(JSON.parse(JSON.stringify({
    command: InitializeFromPieces.parse(input), promptId: Id.parse(promptId),
  })));
  const { command } = request;
  const prior = replay(tx, project, scope, command.commandId, request);
  if (prior) return prior.result;
  if (!options?.wholeGame) throw new WholeGameDisabled('wholeGame is disabled');
  rejectNewLight(command.document);
  if (hasScene(tx, project)) throw new RevisionConflict(load(tx, project));
  validateMaskWrite(tx, projectId, undefined, command.document.grid.maskId, options?.verifiedMaskId);
  validatePiecesProvenance(tx, projectId, command);
  const { scene, commandId, actor } = applyInitializeFromPieces({ state: 'unbuilt', projectId, sceneId },
    command, { actor: 'director', revisionId: randomUUID() });
  return commit(tx, project, scope, request, { scene }, { actor, commandId, kind: 'prompt', promptId, changes: [] });
}

function canRebase(tx: Snapshot, saved: BuiltScene, command: EditCommand, window?: ReceiptWindow) {
  const base = window ? window.bases.get(command.expectedRevision)
    : tx.get('SELECT seq FROM scene_receipts WHERE scene=? AND revision=? ORDER BY seq LIMIT 1',
      saved.sceneId, command.expectedRevision)?.seq;
  if (base === undefined) return false;
  const readBase = (id: string | undefined) => {
    const row = id && tx.get('SELECT document FROM scene_revisions WHERE scene=? AND id=?', saved.sceneId, id);
    return row ? BuiltScene.parse(JSON.parse(String(row.document))) : undefined;
  };
  const reviewed = command.edit.type === 'SetSceneLight' ? readBase(command.expectedRevision) : undefined;
  if (command.edit.type === 'SetSceneLight' && !reviewed) return false;
  // Live edits check through the head. Recovery stops before this command,
  // so neither the edit itself nor later changes can invalidate its rebase.
  const later = window
    ? tx.all('SELECT point FROM scene_receipts WHERE scene=? AND seq>? AND seq<?', saved.sceneId, base, window.before)
    : tx.all('SELECT point FROM scene_receipts WHERE scene=? AND seq>?', saved.sceneId, base);
  return later.every(row => {
    const entry = parsePoint(row.point);
    return entry.kind !== 'restore' && entry.changes.every(change => {
      if (change.edit.type === 'SetSceneLight') {
        const previous = readBase(parentRevision(tx, saved.sceneId, entry.revisionId)?.id);
        if (!previous || (reviewed && structuralLight(reviewed, command)) || !independent(previous, command, change)) return false;
      }
      return independent(saved, command, change);
    });
  });
}

function checked<T>(saved: BuiltScene, apply: () => T, reviewedRevision = saved.revisionId) {
  try {
    return apply();
  } catch (error) {
    // Confirmation must describe a head the artist has actually reviewed.
    if (error instanceof SceneConflict) {
      throw new RevisionConflict(saved, error.message);
    }
    if (error instanceof LockError && error.confirmation && reviewedRevision !== saved.revisionId) {
      throw new RevisionConflict(saved);
    }
    throw error;
  }
}

function validateMaskWrite(tx: Snapshot, projectId: string,
  previousMaskId: string | undefined, nextMaskId: string | undefined, verifiedMaskId?: string) {
  if (!nextMaskId || nextMaskId === previousMaskId) return;
  if (nextMaskId === verifiedMaskId) return;
  if (savedSplits(tx, projectId).some(s => s.input.reelMask === nextMaskId)) return;
  if (savedRepairs(tx, projectId).some(r => r.repaired.input.reelMask === nextMaskId)) return;
  throw new RevisionMissing();
}

function validatePieceArtwork(tx: Snapshot, project: Project, edit: Edit) {
  if ((edit.type !== 'SetPiecePictures' && edit.type !== 'SetProp' && edit.type !== 'SetPieceEffects') || !edit.variants?.length) return;
  const refs = new Set(editVariantIds(edit));
  for (const variant of edit.variants) {
    const referenced = refs.has(variant.id);
    if (referenced && !tx.get('SELECT 1 FROM refinements WHERE project=? AND candidate=?', project.projectId, variant.id)) {
      continue;
    }
    // Only the refinement's Apply path may introduce an unpublished candidate.
    // Unselected companion records may return when brought back from history.
    if (!tx.get(
      `SELECT 1 FROM scene_revisions sr, json_each(sr.document, '$.variants') v
       WHERE sr.scene=? AND v.value ->> '$.id'=? LIMIT 1`, project.sceneId, variant.id,
    )) throw new RevisionMissing();
  }
}

type RevisionOptions = {
  wholeGame?: boolean; sceneLighting?: boolean; verifiedMaskId?: string;
  verifiedFrameFeet?: CommandContext['verifiedFrameFeet'];
};

export function editScene(tx: Transaction, scope: Scope, input: EditCommand,
  authority: Authority = { actor: 'artist' }, options?: RevisionOptions) {
  const project = owned(tx, scope);
  const command = EditCommand.parse(JSON.parse(JSON.stringify(EditCommand.parse(input))));
  const { commandId, target, edit } = command;
  const { actor } = authority;
  const attribution = authority.actor === 'artist'
    ? { actor: authority.actor, kind: 'manual' as const }
    : { actor: authority.actor, kind: 'prompt' as const, promptId: Id.parse(authority.promptId) };
  const confirmation = authority.actor === 'artist' ? authority.confirmation : undefined;
  const request = { ...attribution, command, ...(confirmation === undefined ? {} : { confirmation }) };
  const lighting = options?.wholeGame && options.sceneLighting;
  if (!lighting && (edit.type === 'SetSceneLight' || edit.type === 'SetLightShadows' || edit.type === 'SetSceneGround' || edit.type === 'SetSceneNight')) {
    throw new WholeGameDisabled('Scene lighting requires an isolated wholeGame preview');
  }
  const prior = replay(tx, project, scope, commandId, request);
  if (prior) {
    // The original parent, not today's head, determines whether the server
    // rebased this command. A lost receipt must report the same decision.
    const parent = parentRevision(tx, project.sceneId, prior.result.scene.revisionId);
    if (parent?.id !== command.expectedRevision) prior.result.rebased = true;
    return prior.result;
  }
  if (!options?.wholeGame && (isWholeGameEdit(command.edit) || command.expected?.type === 'SceneParts')) {
    throw new WholeGameDisabled('wholeGame is disabled');
  }
  const saved = load(tx, project);
  if (!options?.wholeGame && affectsLight(saved, target, edit)) {
    throw new WholeGameDisabled('wholeGame is disabled for scene light edits');
  }
  if (!lighting && affectsLight(saved, target, edit)) {
    throw new WholeGameDisabled('Scene lighting requires an isolated wholeGame preview');
  }
  if (edit.type === 'SetProp' && edit.nodes?.some(n => n.element.kind === 'light' || (n.element.kind === 'prop' && n.element.lit))
    || edit.type === 'SetLightShadows' && command.expected !== undefined && edit.pieces.some(p => p.feet)) {
    const known = tx.all("SELECT inverse FROM scene_receipts WHERE scene=? AND json_extract(inverse, '$.target')=?",
      saved.sceneId, target).some(row => {
      const inverse = undo.parse(JSON.parse(String(row.inverse)));
      return isDeepStrictEqual(inverse, { target, edit, expected: command.expected });
    });
    if (!known) throw new WholeGameDisabled('Expected a saved lighting inverse for ' + target);
  }
  const rebased = saved.revisionId !== command.expectedRevision;
  if (rebased && (confirmation !== undefined || !canRebase(tx, saved, command))) {
    throw new RevisionConflict(saved);
  }
  const { scene, inverse } = checked(saved, () => applyEdit(saved, { ...command, expectedRevision: saved.revisionId },
    { actor, revisionId: randomUUID(), confirmation,
      ...(options?.verifiedFrameFeet !== undefined && { verifiedFrameFeet: options.verifiedFrameFeet }),
    }), command.expectedRevision);
  validatePieceArtwork(tx, project, edit);
  validateMaskWrite(tx, project.projectId, saved.grid.maskId, scene.grid.maskId, options?.verifiedMaskId);
  return commit(tx, project, scope, request, { scene, ...(actor === 'artist' && { inverse }), ...(rebased && { rebased }) },
    { ...attribution, commandId, changes: [{ target, edit }] });
}

export function snapshot(tx: Transaction, scope: Scope, input: z.infer<typeof SnapshotCommand>) {
  const project = owned(tx, scope);
  const request = SnapshotCommand.parse(input);
  const { commandId, expectedRevision, name } = request;
  const prior = replay(tx, project, scope, commandId, request);
  if (prior) return prior.entry;
  const saved = load(tx, project);
  if (saved.revisionId !== expectedRevision) throw new RevisionConflict(saved);
  const entry: Point = { kind: 'named', commandId, revisionId: expectedRevision, name,
    actor: 'artist', at: Date.now(), changes: [] };
  receipt(tx, project, scope, request, entry);
  return entry;
}

// Derive idle boundaries from durable timestamps, including across restarts.
export function history(tx: Snapshot, scope: Scope) {
  const { sceneId } = owned(tx, scope);
  const rows = tx.all('SELECT point FROM scene_receipts WHERE scene=? ORDER BY seq', sceneId);
  return historyEntries(rows.map(row => parsePoint(row.point)), Date.now());
}

/** Every finished split and its corrections, and how it last showed the layers that not every split has. */
export function finishedSplits(tx: Snapshot, scope: Scope): FinishedSplits {
  const project = owned(tx, scope);
  const variant = (id: string) => getArtwork(tx, project.projectId, id).variant;
  const last = (kind: 'frame' | 'panel') => {
    const row = tx.get(`SELECT document FROM scene_revisions WHERE scene=? AND EXISTS (SELECT 1 FROM
      json_each(document,'$.hierarchy.elements') e WHERE e.value ->> '$.kind'=?) ORDER BY seq DESC LIMIT 1`, project.sceneId, kind);
    return row && lastShown(BuiltScene.parse(JSON.parse(String(row.document))), kind);
  };
  const frame = last('frame'), panel = last('panel');
  const offer = ({ id, method, createdAt, input, layers }: SavedSplit) => ({ id, method, createdAt, maskId: input.reelMask,
    layers: { background: variant(layers.background), ...layers.panel && { panel: variant(layers.panel) },
      ...layers.frame && { frame: variant(layers.frame) }, foreground: variant(layers.foreground) } });
  return {
    splits: savedSplits(tx, project.projectId).map(offer),
    repairs: savedRepairs(tx, project.projectId).map(({ repaired, ...kind }) => ({ ...offer(repaired), ...kind })),
    last: { ...frame && { frame }, ...panel && { panel } },
  };
}

// Recovery also checks archived catalogs that cannot be applied to today's head.
export function openRevision(tx: Snapshot, scope: Scope, revisionId: string) {
  return load(tx, owned(tx, scope), Id.parse(revisionId));
}

function rejectNewLight(scene: BuiltScene) {
  const lights = scene.hierarchy.elements.filter(e => e.kind === 'light');
  if (lights.length) throw new WholeGameDisabled(`Cannot initialize scene light ${lights.map(e => e.id).join(', ')}`);
  if (scene.hierarchy.elements.some(e => (e.kind === 'prop' || e.kind === 'frame') && e.lit)) {
    throw new WholeGameDisabled('Cannot initialize a lit piece');
  }
  if (scene.layouts.landscape.ground || scene.layouts.portrait?.ground) throw new WholeGameDisabled('Cannot initialize ground');
  if (scene.night !== undefined) throw new WholeGameDisabled('Cannot initialize night');
}

function affectsLight(scene: BuiltScene, target: string, edit: Edit) {
  if (edit.type === 'SetSceneNight') return true;
  const elements = scene.hierarchy.elements;
  if (edit.type === 'SetLook' || edit.type === 'RemoveLook') {
    const next = edit.type === 'SetLook' ? edit.look : undefined;
    const previous = scene.looks?.find(l => l.id === (edit.type === 'SetLook' ? edit.look.id : edit.lookId));
    return !isDeepStrictEqual(previous?.light, next?.light) || !isDeepStrictEqual(previous?.sun, next?.sun);
  }
  if (edit.type === 'SetProp' && (edit.nodes
    ? edit.nodes.some(n => n.element.kind === 'light' || n.element.kind === 'prop' && n.element.lit)
    : elements.some(e => e.id === target && e.kind === 'prop' && e.lit))) {
    return true;
  }
  const parent = (id: string) => elements.find(e => 'children' in e && e.children.includes(id));
  return elements.some(light => {
    if (light.kind !== 'light') return false;
    if (light.id === target) return true;
    if (edit.type === 'SetPortraitLayout' || edit.type === 'RemovePortraitLayout') {
      return !isDeepStrictEqual(scene.layouts.portrait?.placements[light.id],
        edit.type === 'SetPortraitLayout' ? edit.layout.placements[light.id] : undefined);
    }
    if (edit.type === 'ReorderElement') return edit.siblings.includes(light.id);
    if (edit.type !== 'MoveElement' && edit.type !== 'ResizeElement' && edit.type !== 'SetVisibility'
      && edit.type !== 'SetLock' && edit.type !== 'SetProp' && edit.type !== 'AdjustEffect') return false;
    for (let node = parent(light.id); node; node = parent(node.id)) {
      if (node.id === target) return true;
    }
    return false;
  });
}

function hasWholeGameParts(scene: BuiltScene) {
  return Boolean(
    scene.layouts.portrait
    || scene.layouts.landscape.ground
    || scene.night !== undefined
    || scene.looks?.length
    || scene.symbols !== undefined
    || scene.grid.symbolScale !== undefined
    || scene.hierarchy.elements.some(e => {
      if (e.kind === 'light' || e.kind === 'overlay' || ((e.kind === 'shadow' || e.kind === 'glow') && 'variantId' in e)) return true;
      if (e.kind === 'frame') return Boolean(e.lit);
      if (e.kind !== 'prop') return false;
      const plain = scene.hierarchy.elements.filter(child => e.children.includes(child.id) && !('variantId' in child));
      return e.lit || !plain.some(child => child.kind === 'shadow') || !plain.some(child => child.kind === 'glow');
    }),
  );
}

export function compareRevision(tx: Snapshot, scope: Scope, revisionId: string, options?: RevisionOptions) {
  const project = owned(tx, scope);
  const current = load(tx, project);
  const target = load(tx, project, Id.parse(revisionId));
  if (!options?.wholeGame && (hasWholeGameParts(current) || hasWholeGameParts(target))) {
    return { current, target, changes: null };
  }
  const lighting = Boolean(options?.wholeGame && options.sceneLighting);
  const changes = restorable(current, target, isDeepStrictEqual, options?.wholeGame === true, lighting);
  // Both documents are valid for viewing, even when they can't be restored.
  return {
    current,
    target,
    changes: changes?.some(c => (!options?.wholeGame && isWholeGameEdit(c.edit))
      || (!lighting && affectsLight(current, c.target, c.edit))) ? null : changes,
  };
}

export function restore(tx: Transaction, scope: Scope, input: z.infer<typeof RestoreCommand>,
  options?: RevisionOptions) {
  const project = owned(tx, scope);
  const request = RestoreCommand.parse(input);
  const { commandId, expectedRevision, revisionId } = request;
  const prior = replay(tx, project, scope, commandId, request);
  if (prior) {
    const lighting = Boolean(options?.wholeGame && options.sceneLighting);
    const baseRevId = parentRevision(tx, project.sceneId, prior.result.scene.revisionId)?.id ?? expectedRevision;
    const base = load(tx, project, baseRevId);
    const restored = prior.result.scene;
    if (!lighting) checked(base, () => checkLightRestore(base, restored, isDeepStrictEqual));
    if (!options?.wholeGame && (hasWholeGameParts(base) || hasWholeGameParts(restored))) {
      throw new WholeGameDisabled('wholeGame is disabled');
    }
    return prior.result;
  }
  const current = load(tx, project);
  if (current.revisionId !== expectedRevision) throw new RevisionConflict(current);
  const target = load(tx, project, revisionId);
  const lighting = Boolean(options?.wholeGame && options.sceneLighting);
  if (!lighting) checked(current, () => checkLightRestore(current, target, isDeepStrictEqual));
  if (!options?.wholeGame && (hasWholeGameParts(current) || hasWholeGameParts(target))) {
    throw new WholeGameDisabled('wholeGame is disabled');
  }
  const { scene, changes } = checked(current, () => {
    const result = restoreScene(current, target, isDeepStrictEqual, commandId, randomUUID, options?.wholeGame === true, lighting);
    if (!lighting && result.changes.some(({ target: id, edit }) => affectsLight(current, id, edit))) {
      throw new WholeGameDisabled('Scene lighting requires an isolated wholeGame preview');
    }
    if (!options?.wholeGame && result.changes.some(c => isWholeGameEdit(c.edit))) {
      throw new WholeGameDisabled('wholeGame is disabled');
    }
    return result;
  });
  validateMaskWrite(tx, project.projectId, current.grid.maskId, scene.grid.maskId, options?.verifiedMaskId);
  return commit(tx, project, scope, request, { scene },
    { actor: 'artist', commandId, kind: 'restore', restoredFrom: revisionId, changes });
}
