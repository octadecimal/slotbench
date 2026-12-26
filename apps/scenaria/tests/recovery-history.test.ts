import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { ZodError } from 'zod';
import { backupPoint, RecoveryError, restorePoint, type PrivateStore } from '../hosted/recovery.ts';
import { recoveryFailure } from '../hosted/r2.ts';
import { concepts, confirm, editPlan, publishDirection, saveDraft, startConcept, submitConcept } from '../../../libs/scenaria/concepts/index.ts';
import { changeJob, publishResult, reportIssue, submitJob } from '../../../libs/scenaria/jobs/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { openDatabase, type Transaction } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { selectLayerWorkflow } from '../../../libs/scenaria/provider/workflows.ts';
import { claimNext, enqueue, getJob, InvalidTransition, settle } from '../../../libs/scenaria/queue/index.ts';
import { freezeRetry, requestRefinement } from '../../../libs/scenaria/refinements/index.ts';
import { editScene, history, initialize, restore, RevisionMissing, snapshot } from '../../../libs/scenaria/revisions/index.ts';
import { LockError, type Edit } from '../../../libs/scenaria/scene/index.ts';
import { seedArtwork } from './revision-fixture.ts';

function memoryStore(objects = new Map<string, Buffer>()): PrivateStore {
  return {
    async put(key, file) { objects.set(key, await readFile(file)); },
    async get(key, file) { await writeFile(file, objects.get(key)!); },
  };
}

async function roundTrip(root: string, store = memoryStore()) {
  const id = await backupPoint(root, store);
  const target = join(root, 'restored');
  await mkdir(target);
  await restorePoint(id, target, store);
  return { id, restored: openDatabase(join(target, 'scenaria.sqlite')) };
}

function completeNext(tx: Transaction, id: string) {
  const claim = claimNext(tx, Date.now())!;
  assert.equal(claim.id, id);
  assert.equal(settle(tx, claim, { kind: 'advance', progress: 1, checkpoint: null }, {
    canPublish: () => true, publish: () => undefined,
  }, Date.now())?.state, 'completed');
}

async function seed(root: string, path: string, initialBuild: boolean | null) {
  const db = openDatabase(path);
  try {
    db.migrate(appMigrations);
    const ownerId = db.write(tx => insertAccount(tx, 'artist', 'unused'));
    const other = db.write(tx => insertAccount(tx, 'other', 'unused'));
    const foreign = db.write(tx => createProject(tx, other, { name: 'Other', requestId: 'other' }).project);
    const art = await seedArtwork(db, root, foreign.projectId, foreign.sceneId);
    const foreignRevision = db.write(tx => initialize(tx, { ownerId: other, projectId: foreign.projectId },
      art.plan, art.command, 'other')).scene.revisionId;
    const foreignJob = db.write(tx => enqueue(tx, foreign.projectId, 'test', {})).id;
    const { project, job } = db.write(tx => startConcept(tx, ownerId, { requestId: 'start',
      payload: { kind: 'concept', prompt: 'Garden', dimensions: art.plan.source, references: [] } }));
    const { projectId, sceneId } = project;
    const scope = { ownerId, projectId };
    const { plan, command } = await seedArtwork(db, root, projectId, sceneId, 'left-2', undefined, record => {
      if (record.variant.id !== 'left-1') return;
      const { sourceId, crop } = record.variant;
      record.workflow = selectLayerWorkflow('extract');
      record.settings.operation = { kind: 'extract', sourceId, dimensions: crop.source, region: crop.region };
    });
    const conceptId = 'plate-1';
    const draft = { plan: { ...plan, conceptId }, jobId: job.id, references: ['painting'], uncertain: [] };
    db.write(tx => {
      completeNext(tx, foreignJob);
      publishDirection(tx, draft);
      completeNext(tx, job.id);
      if (initialBuild === null) return;
      const first = confirm(tx, project, {
        requestId: 'initial', conceptId, planRevision: 1, source: plan.source,
      }, initialBuild);
      if (first.job) changeJob(tx, projectId, first.job.id, { kind: 'cancel' });
      editPlan(tx, project, plan.approvalId);
    });
    const replacement = { requestId: 'replacement', conceptId, planRevision: 2, source: plan.source };
    return { db, project, scope, command, foreign, other, foreignJob, foreignRevision, replacement };
  } catch (error) { db.close(); throw error; }
}

for (const reconfirm of [false, true]) {
  test(`recover an unsubmitted approval after editing${reconfirm ? ' and reconfirming' : ''}`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'scenaria-approval-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const { db, project, replacement } = await seed(root, join(root, 'scenaria.sqlite'), false);
    try {
      if (reconfirm) db.write(tx => confirm(tx, project, replacement, true));
    } finally { db.close(); }
    const { restored } = await roundTrip(root);
    try {
      const { directions, current } = restored.read(tx => concepts(tx, project.projectId));
      assert.equal(directions[0]?.plan.planRevision, 2);
      assert.equal(restored.read(tx => tx.get(
        "SELECT job FROM concept_approvals WHERE request='initial' AND superseded=1"))?.job, null);
      if (reconfirm) {
        assert.deepEqual(current?.frozen.approval, directions[0]?.plan);
        assert.equal(current?.job?.state, 'paused');
      } else assert.equal(current, null);
    } finally { restored.close(); }
  });
}

test('a superseded unsubmitted approval needs a newer draft with a different approval ID', async t => {
  const root = await mkdtemp(join(tmpdir(), 'scenaria-superseded-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { db, project, replacement } = await seed(root, join(root, 'scenaria.sqlite'), false);
  try {
    const draft = db.read(tx => concepts(tx, project.projectId)).directions[0]!;
    const setPlan = (plan: typeof draft.plan) => db.write(tx => tx.run('UPDATE concept_drafts SET draft=?',
      JSON.stringify({ ...draft, plan })));
    setPlan({ ...draft.plan, planRevision: 1 });
    await assert.rejects(backupPoint(root, memoryStore()), /approval history/);
    setPlan(draft.plan);
    db.write(tx => confirm(tx, project, replacement, false));
    db.write(tx => tx.run('UPDATE concept_approvals SET superseded=1'));
    await assert.rejects(backupPoint(root, memoryStore()), /approval history/);
    setPlan({ ...draft.plan, planRevision: 3 });
    await assert.rejects(backupPoint(root, memoryStore()), /approval history/);
  } finally { db.close(); }
});

for (const kind of ['retryElement', 'refine'] as const) {
  test(`${kind} respects reserved approval IDs and replays existing collisions after recovery`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'scenaria-reserved-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const { db, scope, project, replacement, command } = await seed(root, join(root, 'scenaria.sqlite'), false);
    const { projectId } = project;
    const requestId = 'initial';
    let original: string;
    let submit: (tx: Transaction) => { id: string };
    try {
      const { frozen, job } = db.write(tx => confirm(tx, project, replacement, true));
      assert.ok(job);
      const { approval } = frozen;
      const { revisionId, issueId } = db.write(tx => {
        const { scene } = initialize(tx, scope, approval, { ...command, approvalId: approval.approvalId,
          planRevision: approval.planRevision }, 'prompt');
        const revisionId = scene.revisionId;
        publishResult(tx, projectId, job.id, { kind: 'build', revisionId, previews: ['left-1'] });
        const issueId = reportIssue(tx, projectId, job.id, { elementId: 'left', text: 'Edge' });
        completeNext(tx, job.id);
        return { revisionId, issueId };
      });
      submit = tx => {
        if (kind === 'refine') return requestRefinement(tx, scope, { requestId, payload: { kind, revisionId, elementId: 'left',
          variantId: 'left-1', change: { kind: 'prompt', prompt: 'Paint blue' } } });
        const retry = { kind, elementId: 'left', issueId };
        const created = changeJob(tx, projectId, job.id, { ...retry, requestId });
        freezeRetry(tx, scope, created.id, { ...retry, jobId: job.id });
        return created;
      };
      await t.test('reject a new submission', () => {
        assert.throws(() => db.write(submit), InvalidTransition);
      });
      // Reproduce a pre-guard collision without changing the job or its journal.
      original = db.write(tx => {
        tx.run("UPDATE concept_approvals SET request='temporary' WHERE superseded=1");
        const job = submit(tx);
        tx.run('UPDATE concept_approvals SET request=? WHERE superseded=1', requestId);
        return job.id;
      });
      assert.equal(db.write(submit).id, original);
    } finally { db.close(); }
    const { restored } = await roundTrip(root);
    try {
      assert.equal(restored.write(submit).id, original);
      assert.equal(restored.read(tx => getJob(tx, projectId, original))?.state, 'paused');
    } finally { restored.close(); }
  });
}

test('recover a completed concept job from before concept requests were recorded', async t => {
  const root = await mkdtemp(join(tmpdir(), 'scenaria-legacy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const db = openDatabase(join(root, 'scenaria.sqlite'));
  let projectId: string;
  let jobId: string;
  try {
    db.migrate(appMigrations.filter(m => m.id < 1400));
    const owner = db.write(tx => insertAccount(tx, 'artist', 'unused'));
    projectId = db.write(tx => createProject(tx, owner, { name: 'Garden', requestId: 'create' }).project.projectId);
    jobId = db.write(tx => submitJob(tx, projectId, 'start', {
      kind: 'concept', prompt: 'Garden', dimensions: { width: 320, height: 180 }, references: [],
    }).id);
    db.write(tx => completeNext(tx, jobId));
  } finally { db.close(); }
  const { restored } = await roundTrip(root);
  try {
    assert.equal(restored.read(tx => getJob(tx, projectId, jobId))?.state, 'completed');
  } finally { restored.close(); }
});

function removeOpening(tx: Transaction, request: string) {
  const row = tx.get(`DELETE FROM project_chat WHERE rowid=(
    SELECT rowid FROM project_chat WHERE entry->>'$.requestId'=? ORDER BY sequence LIMIT 1)
    RETURNING project,sequence`, request)!;
  return tx.run('DELETE FROM event_journal WHERE project=? AND sequence=?', String(row.project), Number(row.sequence));
}

test('recovery reads partial edits and nested sibling order from the original parent', async t => {
  const root = await mkdtemp(join(tmpdir(), 'scenaria-undo-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { db, foreign, other, foreignRevision } = await seed(root, join(root, 'scenaria.sqlite'), null);
  const scope = { ownerId: other, projectId: foreign.projectId };
  let expectedRevision = foreignRevision;
  let beforeRestore: string;
  const vertical = { commandId: 'vertical', target: 'left', expectedRevision: foreignRevision,
    edit: { type: 'ResizeElement' as const, scaleY: 2 } };
  const save = (commandId: string, target: string, edit: Edit) => {
    expectedRevision = db.write(tx => editScene(tx, scope, { commandId, target, edit, expectedRevision })).scene.revisionId;
  };
  try {
    save('wide', 'left', { type: 'ResizeElement', scaleX: 2 });
    save('wider', 'left', { type: 'ResizeElement', scaleX: 3 });
    // Both intervening resizes are independent of this axis. The later
    // scaleY change and restore must not be considered on recovery.
    const applied = db.write(tx => editScene(tx, scope, vertical));
    assert.equal(applied.rebased, true);
    expectedRevision = applied.scene.revisionId;
    save('taller', 'left', { type: 'ResizeElement', scaleY: 3 });
    save('tint', 'left-glow', { type: 'AdjustEffect', tint: '#ffeedd' });
    save('fade', 'left-glow', { type: 'AdjustEffect', opacity: 0 });
    save('reorder', 'left-glow', { type: 'ReorderElement', siblings: ['left-glow', 'left-art', 'left-shadow'] });
    save('hide', 'right', { type: 'SetVisibility', visible: false });
    save('lock', 'right', { type: 'SetLock', lock: 'layout' });
    const show = { commandId: 'show', expectedRevision, target: 'right',
      edit: { type: 'SetVisibility' as const, visible: true } };
    let confirmation: string | undefined;
    assert.throws(() => db.write(tx => editScene(tx, scope, show)), (error: unknown) => {
      if (error instanceof LockError) confirmation = error.confirmation;
      return !!confirmation;
    });
    expectedRevision = db.write(tx => editScene(tx, scope, show, { actor: 'artist', confirmation })).scene.revisionId;
    save('unlock', 'right', { type: 'SetLock', lock: null });
    beforeRestore = expectedRevision;
    expectedRevision = db.write(tx => restore(tx, scope, {
      commandId: 'restore', expectedRevision, revisionId: beforeRestore,
    })).scene.revisionId;
    save('after', 'right', { type: 'SetVisibility', visible: false });
  } finally { db.close(); }
  const objects = new Map<string, Buffer>();
  const { id, restored } = await roundTrip(root, memoryStore(objects));
  try {
    assert.equal(restored.write(tx => editScene(tx, scope, vertical)).rebased, true);
  } finally { restored.close(); }
  await checkDamage(t, root, objects, id, {
    'rebase across an overlapping resize': tx => tx.run(
      "UPDATE scene_receipts SET request=json_set(request,'$.command.expectedRevision',?) WHERE command='wider'", foreignRevision),
    'rebase across a restore with no visible changes': tx => tx.run(
      "UPDATE scene_receipts SET request=json_set(request,'$.command.expectedRevision',?) WHERE command='after'", beforeRestore),
    'original instead of immediate parent scale': tx => tx.run(
      "UPDATE scene_receipts SET inverse=json_set(inverse,'$.edit.scaleX',1) WHERE command='wider'"),
    'unexpected second axis': tx => tx.run(
      "UPDATE scene_receipts SET inverse=json_set(inverse,'$.edit.scaleY',1) WHERE command='wide'"),
  });
});

test('recover a disabled approval submitted later without changing the saved revision', async t => {
  const root = await mkdtemp(join(tmpdir(), 'scenaria-delayed-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { db, project, replacement } = await seed(root, join(root, 'scenaria.sqlite'), false);
  let build: string;
  try {
    const disabled = db.write(tx => confirm(tx, project, replacement, false));
    assert.equal(disabled.job, null);
    const submitted = db.write(tx => confirm(tx, project, { ...replacement, requestId: 'later' }, true));
    assert.deepEqual(submitted.frozen, disabled.frozen);
    build = submitted.job!.id;
  } finally { db.close(); }
  const { restored } = await roundTrip(root);
  try {
    const current = restored.read(tx => concepts(tx, project.projectId)).current!;
    assert.equal(current.job?.id, build);
    assert.equal(current.job?.state, 'paused');
    assert.equal(current.frozen.approval.planRevision, 2);
  } finally { restored.close(); }
});

test('a contiguous journal must still reflect the current job, result and edited draft', async t => {
  const root = await mkdtemp(join(tmpdir(), 'scenaria-tail-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { db, project, foreign, foreignJob, foreignRevision } = await seed(root, join(root, 'scenaria.sqlite'), null);
  const { projectId } = project;
  // Initial publication emits a result, but no concept event until the first change.
  const draft = db.read(tx => concepts(tx, projectId)).directions[0]!;
  const approval = { requestId: 'final', conceptId: draft.plan.conceptId, planRevision: 1, source: draft.plan.source };
  db.close();
  const objects = new Map<string, Buffer>();
  const { id, restored } = await roundTrip(root, memoryStore(objects));
  restored.close();
  function dropLast(tx: Transaction, project: string, type: string) {
    return tx.run(`DELETE FROM event_journal WHERE project=? AND payload->>'$.type'=?
      AND sequence=(SELECT MAX(sequence) FROM event_journal WHERE project=?)`, project, type, project);
  }
  await checkDamage(t, root, objects, id, {
    'missing completion': tx => dropLast(tx, projectId, 'job'),
    'completed job with stale progress': tx => tx.run(`UPDATE event_journal SET payload=json_set(payload,'$.progress',0)
      WHERE project=? AND sequence=(SELECT MAX(sequence) FROM event_journal WHERE project=?)`, projectId, projectId),
    'missing disabled approval': tx => {
      confirm(tx, project, approval, false);
      return dropLast(tx, projectId, 'concept');
    },
    'missing approval after a save': tx => {
      const { plan } = saveDraft(tx, project, draft);
      confirm(tx, project, { ...approval, planRevision: plan.planRevision }, false);
      return dropLast(tx, projectId, 'concept');
    },
    'missing submitted approval': tx => {
      confirm(tx, project, approval, true);
      return dropLast(tx, projectId, 'concept');
    },
    'disabled approval cannot replace submission event': tx => {
      confirm(tx, project, approval, false);
      confirm(tx, project, approval, true);
      return dropLast(tx, projectId, 'concept');
    },
    'lost superseded approval with intact sequence numbers': tx => {
      confirm(tx, project, approval, false);
      editPlan(tx, project, draft.plan.approvalId);
      return tx.run(`UPDATE event_journal SET payload=json_set(payload,'$.planRevision',2)
        WHERE project=? AND payload->>'$.type'='concept' AND payload->>'$.planRevision'=1`, projectId);
    },
    'missing opaque job completion': tx => dropLast(tx, foreign.projectId, 'job'),
    'missing first draft change': tx => {
      saveDraft(tx, project, draft);
      return dropLast(tx, projectId, 'concept');
    },
    'missing subsequent draft change': tx => {
      saveDraft(tx, project, saveDraft(tx, project, draft));
      return dropLast(tx, projectId, 'concept');
    },
    'missing result event': tx => {
      publishResult(tx, foreign.projectId, foreignJob, { kind: 'build', revisionId: foreignRevision, previews: [] });
      return dropLast(tx, foreign.projectId, 'result');
    },
    'stale preview event': tx => {
      publishResult(tx, foreign.projectId, foreignJob, { kind: 'buildPreview', previews: ['left-1'] });
      publishResult(tx, foreign.projectId, foreignJob, { kind: 'build', revisionId: foreignRevision, previews: [] });
      return dropLast(tx, foreign.projectId, 'result');
    },
  });
});

test('recovery checks history, event, retry and concept ownership on both paths', async t => {
  const root = await mkdtemp(join(tmpdir(), 'scenaria-history-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'scenaria.sqlite');
  const { db, project, scope, command, foreign, other, foreignJob, foreignRevision, replacement } = await seed(root, path, true);
  const { projectId } = project;
  const objects = new Map<string, Buffer>();
  const store = memoryStore(objects);
  let build: string;
  let revision: string;
  const move = (expectedRevision: string) => ({ commandId: 'manual', target: 'left', expectedRevision,
    edit: { type: 'MoveElement' as const, position: { x: 10, y: 12 } } });
  let applied: ReturnType<typeof editScene>;
  try {
    // An approval awaiting a handler has no build job. Superseded approvals
    // retain their old plan and job even when the current draft changes.
    db.write(tx => confirm(tx, project, replacement, false));
    await backupPoint(root, store);
    const approved = db.write(tx => confirm(tx, project, replacement, true));
    build = approved.job!.id;
    const plan = approved.frozen.approval;
    revision = db.write(tx => initialize(tx, scope, plan, { ...command, approvalId: plan.approvalId,
      planRevision: plan.planRevision }, 'prompt')).scene.revisionId;
    applied = db.write(tx => {
      snapshot(tx, scope, { commandId: 'named', name: 'Saved', expectedRevision: revision });
      editScene(tx, scope, { commandId: 'directed', target: 'right', expectedRevision: revision,
        edit: { type: 'SetVisibility', visible: false } }, { actor: 'director', promptId: 'hide' });
      const rebased = editScene(tx, scope, move(revision));
      assert.equal(rebased.rebased, true);
      const current = restore(tx, scope, { commandId: 'restore', revisionId: revision, expectedRevision: rebased.scene.revisionId });
      publishResult(tx, projectId, build, { kind: 'buildPreview', previews: ['plate-1'] });
      publishResult(tx, projectId, build, { kind: 'build', revisionId: revision, previews: ['left-1'] });
      const issueId = reportIssue(tx, projectId, build, { elementId: 'left', text: 'Edge' });
      reportIssue(tx, projectId, build, { elementId: 'right', text: 'Other' });
      changeJob(tx, projectId, build, { kind: 'cancel' });
      const retry = (requestId: string) =>
        changeJob(tx, projectId, build, { kind: 'retryElement', elementId: 'left', issueId, requestId });
      changeJob(tx, projectId, retry('cancelled').id, { kind: 'cancel' });
      completeNext(tx, retry('completed').id);
      retry('latest');
      // The last opening in each journal leaves no gap if both copies disappear.
      requestRefinement(tx, scope, { requestId: 'redesign', payload: { kind: 'refine',
        revisionId: current.scene.revisionId, elementId: 'left', variantId: 'left-1',
        change: { kind: 'prompt', prompt: 'Paint blue' } } });
      submitConcept(tx, foreign.projectId, { requestId: 'another', payload: {
        kind: 'concept', prompt: 'Forest', dimensions: plan.source, references: [],
      } });
      // Scheduling order can change independently of creation order.
      tx.run("UPDATE worker_jobs SET turn=(SELECT MAX(turn)+1 FROM worker_jobs) WHERE request='cancelled'");
      return rebased;
    });
  } finally { db.close(); }
  const { id, restored } = await roundTrip(root, store);
  try {
    assert.deepEqual(restored.read(tx => history(tx, scope)).map(p => p.kind),
      ['restore', 'manual', 'prompt', 'named', 'prompt']);
    assert.deepEqual(restored.write(tx => editScene(tx, scope, move(revision))), applied);
  } finally { restored.close(); }

  const cases: Record<string, (tx: Transaction) => { changes: number | bigint }> = {
    'restore based on itself': tx => tx.run("UPDATE scene_receipts SET request=json_set(request,'$.expectedRevision',revision) WHERE command='restore'"),
    'restore based on an older ancestor': tx => tx.run("UPDATE scene_receipts SET request=json_set(request,'$.expectedRevision',?) WHERE command='restore'", revision),
    'edit based on itself': tx => tx.run("UPDATE scene_receipts SET request=json_set(request,'$.command.expectedRevision',revision) WHERE command='manual'"),
    'edit based on a future revision': tx => tx.run(`UPDATE scene_receipts SET request=json_set(request,'$.command.expectedRevision',
      (SELECT revision FROM scene_receipts WHERE command='restore')) WHERE command='directed'`),
    'confirmation attached to a rebased edit': tx => tx.run("UPDATE scene_receipts SET request=json_set(request,'$.confirmation','stale') WHERE command='manual'"),
    'wrong prior position': tx => tx.run("UPDATE scene_receipts SET inverse=json_set(inverse,'$.edit.position.x',999) WHERE command='manual'"),
    'lost final result row': tx => tx.run('DELETE FROM job_results WHERE job=?', build),
    'missing manual inverse': tx => tx.run("UPDATE scene_receipts SET inverse=NULL WHERE command='manual'"),
    'invalid manual inverse': tx => tx.run("UPDATE scene_receipts SET inverse='{}' WHERE command='manual'"),
    'wrong inverse target': tx => tx.run("UPDATE scene_receipts SET inverse=json_set(inverse,'$.target','right') WHERE command='manual'"),
    'unexpected director inverse': tx => tx.run("UPDATE scene_receipts SET inverse=(SELECT inverse FROM scene_receipts WHERE command='manual') WHERE command='directed'"),
    'invalid edit request': tx => tx.run("UPDATE scene_receipts SET request='{}' WHERE command='manual'"),
    'invalid initialization request': tx => tx.run("UPDATE scene_receipts SET request='{}' WHERE command='build'"),
    'wrong edit command': tx => tx.run("UPDATE scene_receipts SET request=json_set(request,'$.command.commandId','other') WHERE command='directed'"),
    'wrong snapshot command': tx => tx.run("UPDATE scene_receipts SET request=json_set(request,'$.commandId','other') WHERE command='named'"),
    'wrong restore source': tx => tx.run("UPDATE scene_receipts SET request=json_set(request,'$.revisionId',?) WHERE command='restore'", foreignRevision),
    'missing first event': tx => tx.run('DELETE FROM event_journal WHERE project=? AND sequence=1', projectId),
    'missing revision events': tx => tx.run("DELETE FROM event_journal WHERE payload->>'$.type'='revision'"),
    'missing concept opening': tx => removeOpening(tx, 'start'),
    'missing final concept opening': tx => removeOpening(tx, 'another'),
    'missing build opening': tx => removeOpening(tx, 'replacement'),
    'missing refinement opening': tx => removeOpening(tx, 'redesign'),
    'missing unretried report': tx => {
      const row = tx.get("DELETE FROM project_chat WHERE issue IS NOT NULL AND entry->>'$.message.elementId'='right' RETURNING sequence")!;
      return tx.run('DELETE FROM event_journal WHERE project=? AND sequence=?', projectId, Number(row.sequence));
    },
    'current approval marked superseded': tx => tx.run('UPDATE concept_approvals SET superseded=1 WHERE superseded=0'),
    'no receipts': tx => tx.run('DELETE FROM scene_receipts'),
    'missing restore receipt': tx => tx.run("DELETE FROM scene_receipts WHERE command='restore'"),
    'only a named snapshot remains': tx => tx.run("DELETE FROM scene_receipts WHERE command='build' AND scene=?", project.sceneId),
    'duplicate creation receipt': tx => tx.run("UPDATE scene_receipts SET point=json_set(point,'$.kind','manual') WHERE command='named'"),
    'malformed point': tx => tx.run("UPDATE scene_receipts SET point='{}' WHERE command='named'"),
    'foreign history target': tx => tx.run("UPDATE scene_receipts SET point=json_set(point,'$.revisionId',?) WHERE command='named'", foreignRevision),
    'missing history target': tx => tx.run("UPDATE scene_receipts SET point=json_set(point,'$.revisionId','gone') WHERE command='named'"),
    'foreign restore source': tx => tx.run("UPDATE scene_receipts SET point=json_set(point,'$.restoredFrom',?) WHERE command='restore'", foreignRevision),
    'missing restore source': tx => tx.run("UPDATE scene_receipts SET point=json_set(point,'$.restoredFrom','gone') WHERE command='restore'"),
    'wrong receipt owner': tx => tx.run("UPDATE scene_receipts SET account=? WHERE command='named'", other),
    'foreign retry job': tx => tx.run('UPDATE issue_retries SET job=?', foreignJob),
    'orphan retry': tx => tx.run('UPDATE issue_retries SET job=?', randomUUID()),
    'wrong local retry job': tx => tx.run('UPDATE issue_retries SET job=?', build),
    'missing retry pointer': tx => tx.run('DELETE FROM issue_retries'),
    'stale cancelled retry': tx => tx.run("UPDATE issue_retries SET job=(SELECT id FROM worker_jobs WHERE request='cancelled')"),
    'stale completed retry': tx => tx.run("UPDATE issue_retries SET job=(SELECT id FROM worker_jobs WHERE request='completed')"),
    'missing old retry opening': tx => removeOpening(tx, 'cancelled'),
    'missing latest retry opening': tx => removeOpening(tx, 'latest'),
    'foreign chat job': tx => tx.run("UPDATE project_chat SET entry=json_set(entry,'$.jobId',?) WHERE issue IS NOT NULL", foreignJob),
    'missing chat job': tx => tx.run("UPDATE project_chat SET entry=json_set(entry,'$.jobId','gone') WHERE issue IS NOT NULL"),
    'missing chat row': tx => tx.run("DELETE FROM project_chat WHERE entry->>'$.message.kind'='prompt'"),
    'missing event project': tx => tx.run("INSERT INTO event_journal VALUES('gone',1,?)",
      JSON.stringify({ type: 'job', jobId: build, state: 'queued', progress: 0 })),
    'foreign event job': tx => tx.run("UPDATE event_journal SET payload=json_set(payload,'$.jobId',?) WHERE project=? AND payload->>'$.type'='job'", foreignJob, projectId),
    'foreign chat event job': tx => tx.run("UPDATE event_journal SET payload=json_set(payload,'$.jobId',?) WHERE payload->>'$.type'='chat'", foreignJob),
    'foreign event scene': tx => tx.run("UPDATE event_journal SET payload=json_set(payload,'$.sceneId',?) WHERE project=? AND payload->>'$.type'='revision'", foreign.sceneId, projectId),
    'foreign revision event': tx => tx.run("UPDATE event_journal SET payload=json_set(payload,'$.revisionId',?) WHERE project=? AND payload->>'$.type'='revision'", foreignRevision, projectId),
    'foreign result event': tx => tx.run("UPDATE event_journal SET payload=json_set(payload,'$.result.revisionId',?) WHERE payload->>'$.result.kind'='build'", foreignRevision),
    'missing event preview': tx => tx.run("UPDATE event_journal SET payload=json_set(payload,'$.result.previews[0]','gone') WHERE payload->>'$.result.kind'='build'"),
    'missing intermediate preview': tx => tx.run("UPDATE event_journal SET payload=json_set(payload,'$.result.previews[0]','gone') WHERE payload->>'$.result.kind'='buildPreview'"),
    'missing concept event': tx => tx.run("UPDATE event_journal SET payload=json_set(payload,'$.conceptId','gone') WHERE payload->>'$.type'='concept'"),
    'foreign concept request': tx => tx.run('UPDATE concept_requests SET initial_project=? WHERE initial_project IS NOT NULL', foreign.projectId),
    'foreign draft job': tx => tx.run("UPDATE concept_drafts SET draft=json_set(draft,'$.jobId',?)", foreignJob),
    'unknown draft job': tx => tx.run("UPDATE concept_drafts SET draft=json_set(draft,'$.jobId','gone')"),
    'foreign draft scene': tx => tx.run("UPDATE concept_drafts SET draft=json_set(draft,'$.plan.sceneId',?)", foreign.sceneId),
    'missing draft reference': tx => tx.run("UPDATE concept_drafts SET draft=json_set(draft,'$.references[0]','gone')"),
    'foreign approval job': tx => tx.run('UPDATE concept_approvals SET job=? WHERE superseded=0', foreignJob),
    'missing approval job link': tx => tx.run('UPDATE concept_approvals SET job=NULL WHERE superseded=0'),
    'lost superseded job link': tx => tx.run('UPDATE concept_approvals SET job=NULL WHERE superseded=1'),
    'mismatched active draft': tx => tx.run("UPDATE concept_drafts SET draft=json_set(draft,'$.plan.planRevision',5)"),
    'foreign frozen project': tx => tx.run("UPDATE concept_approvals SET frozen=json_set(frozen,'$.approval.projectId',?) WHERE superseded=1", foreign.projectId),
    'missing frozen reference': tx => tx.run("UPDATE concept_approvals SET frozen=json_set(frozen,'$.references[0]','gone') WHERE superseded=0"),
    'changed approval payload': tx => tx.run("UPDATE concept_approvals SET frozen=json_set(frozen,'$.approval.planRevision',9) WHERE superseded=0"),
  };
  await checkDamage(t, root, objects, id, cases);
  await t.test('migration mismatch has a fixed redacted diagnostic', async () => {
    const copy = openDatabase(path);
    try { copy.write(tx => tx.run("UPDATE schema_migrations SET sql='private input' WHERE id=1400")); }
    finally { copy.close(); }
    await assert.rejects(backupPoint(root, store), error => {
      assert.match(recoveryFailure(error), /migration history/i);
      assert.doesNotMatch(recoveryFailure(error), /private input/);
      return true;
    });
  });
});

async function checkDamage(t: TestContext, root: string, objects: Map<string, Buffer>, id: string,
  cases: Record<string, (tx: Transaction) => { changes: number | bigint }>) {
  const path = join(root, 'scenaria.sqlite');
  const store = memoryStore(objects);
  const dbKey = id + '/scenaria.sqlite';
  const marker = id + '/point.json';
  const original = objects.get(dbKey)!;
  const empty = join(root, 'empty');
  await mkdir(empty);
  for (const [name, damage] of Object.entries(cases)) {
    await t.test(name, async () => {
      await writeFile(path, original);
      const copy = openDatabase(path);
      try { assert.ok(copy.write(damage).changes); } finally { copy.close(); }
      // Recompute the digest to exercise semantic validation on restore.
      const bytes = await readFile(path);
      objects.set(dbKey, bytes);
      const metadata = JSON.parse(objects.get(marker)!.toString());
      metadata.sha256 = createHash('sha256').update(bytes).digest('hex');
      objects.set(marker, Buffer.from(JSON.stringify(metadata)));
      const before = objects.size;
      const invalid = (error: unknown) =>
        error instanceof RecoveryError || error instanceof RevisionMissing || error instanceof ZodError;
      await assert.rejects(backupPoint(root, store), invalid);
      assert.equal(objects.size, before);
      await assert.rejects(restorePoint(id, empty, store), invalid);
      assert.deepEqual(await readdir(empty), []);
    });
  }
  await writeFile(path, original);
}
