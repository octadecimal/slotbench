import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import sharp from 'sharp';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { BuiltScene, GamePlan, StepJob } from '../../../libs/scenaria/contracts/index.ts';
import { publishResult, submitJob } from '../../../libs/scenaria/jobs/index.ts';
import { writeLiveSteps } from '../../../libs/scenaria/jobs/progress.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { claimNext, enqueue, settle } from '../../../libs/scenaria/queue/index.ts';
import { requestComparison } from '../../../libs/scenaria/refinements/comparisons.ts';
import { requestRefinement } from '../../../libs/scenaria/refinements/index.ts';
import { initialize, initializeFromPieces, RevisionMissing } from '../../../libs/scenaria/revisions/index.ts';
import { exportScene } from '../../../libs/scenaria/scene/export.ts';
import { trySeed } from '../../../libs/scenaria/tries/index.ts';
import { RecoveryError } from '../hosted/links.ts';
import { validateRefinements } from '../hosted/refinements.ts';
import { refinementHandler } from '../worker/refinements.ts';
import { runTurn } from '../worker/runner.ts';
import { seedArtwork } from './revision-fixture.ts';

function openTempDb(t: TestContext, prefix: string, filename = 'db.sqlite') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const dbPath = join(dir, filename);
  const db = openDatabase(dbPath);
  let closed = false;
  const close = () => {
    if (!closed) {
      closed = true;
      db.close();
    }
  };
  t.after(() => {
    close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, dbPath, db, close };
}

void test('migrations 1901-1904 backfill refinement versions, stamp legacy triggers, and clear live_steps on state or claim changes', t => {
  const { db } = openTempDb(t, 'scenaria-mig-', 'mig.sqlite');

  // Stop at 1900 (refinements table exists, no refinement_version or live_steps yet).
  db.migrate(appMigrations.filter(m => m.id <= 1900));
  const ownerId = db.write(tx => insertAccount(tx, 'artist', 'hash'));
  const { projectId } = db.write(tx => createProject(tx, ownerId, { name: 'Mig', requestId: 'p1' }).project);
  const plainJob = db.write(tx => enqueue(tx, projectId, 'plain', { kind: 'concept', prompt: 'x', dimensions: { width: 64, height: 64 }, references: [] }));
  const oldRefJob = db.write(tx => {
    const j = enqueue(tx, projectId, 'old-ref', { kind: 'refine', revisionId: 'r1', elementId: 'left', variantId: 'left-1', change: { kind: 'prompt', prompt: 'x' } });
    tx.run('INSERT INTO refinements(job, project, request, spec) VALUES (?, ?, ?, ?)', j.id, projectId, '{}', '{}');
    return j;
  });

  // Apply 1901 -> 1904 on top of populated 1900 DB.
  db.migrate(appMigrations);
  assert.equal(db.read(tx => tx.get('SELECT refinement_version AS v FROM worker_jobs WHERE id=?', plainJob.id))?.v, 0);
  assert.equal(db.read(tx => tx.get('SELECT refinement_version AS v FROM worker_jobs WHERE id=?', oldRefJob.id))?.v, 1900);
  assert.throws(() => db.write(tx => tx.run('UPDATE worker_jobs SET refinement_version=999 WHERE id=?', plainJob.id)));

  // Migration 1902 trigger distinguishes legacy retryElement (missing prior.id) from full 1901 specs.
  const legacyRetry = db.write(tx => {
    const j = enqueue(tx, projectId, 'legacy-retry', { kind: 'retryElement', jobId: oldRefJob.id, elementId: 'left', issueId: 'iss-1' });
    tx.run('INSERT INTO refinements(job, project, request, spec) VALUES (?, ?, ?, ?)',
      j.id, projectId, '{}', JSON.stringify({ operation: { kind: 'extract' } }));
    return j;
  });
  const legacyRefineRetry = db.write(tx => {
    const j = enqueue(tx, projectId, 'legacy-refine-retry', { kind: 'retryElement', jobId: oldRefJob.id, elementId: 'left', issueId: 'iss-2' });
    tx.run('INSERT INTO refinements(job, project, request, spec) VALUES (?, ?, ?, ?)',
      j.id, projectId, '{}', JSON.stringify({ prior: { id: 'v1' }, operation: { kind: 'refine' } }));
    return j;
  });
  const fullRetry = db.write(tx => {
    const j = enqueue(tx, projectId, 'full-retry', { kind: 'retryElement', jobId: oldRefJob.id, elementId: 'left', issueId: 'iss-3' });
    tx.run('INSERT INTO refinements(job, project, request, spec) VALUES (?, ?, ?, ?)',
      j.id, projectId, '{}', JSON.stringify({ prior: { id: 'v1' }, maskInput: { id: 'v1' }, operation: { kind: 'refine' } }));
    return j;
  });
  assert.equal(db.read(tx => tx.get('SELECT refinement_version AS v FROM worker_jobs WHERE id=?', legacyRetry.id))?.v, 1900);
  assert.equal(db.read(tx => tx.get('SELECT refinement_version AS v FROM worker_jobs WHERE id=?', legacyRefineRetry.id))?.v, 1900);
  assert.equal(db.read(tx => tx.get('SELECT refinement_version AS v FROM worker_jobs WHERE id=?', fullRetry.id))?.v, 1901);

  // Migration 1903 enforces non-negative seed on comparison_groups.
  assert.throws(() => db.write(tx => tx.run(
    'INSERT INTO comparison_groups(project, action, receipt, seed) VALUES (?, ?, ?, ?)',
    projectId, 'act-1', '{}', -1,
  )));

  // Migration 1904 trigger clears live_steps on claim rotation (while running) and on state exit (with same claim), and rejects invalid JSON.
  const liveJob = db.write(tx => {
    const c = claimNext(tx, Date.now())!;
    writeLiveSteps(tx, c, { step: 3, total: 10 });
    return c;
  });
  assert.ok(db.read(tx => tx.get('SELECT live_steps AS s FROM worker_jobs WHERE id=?', liveJob.id))?.s);
  db.write(tx => tx.run("UPDATE worker_jobs SET job = json_set(job, '$.claim', 'rotated-claim') WHERE id=?", liveJob.id));
  assert.equal(db.read(tx => tx.get('SELECT live_steps AS s FROM worker_jobs WHERE id=?', liveJob.id))?.s, null);
  db.write(tx => tx.run("UPDATE worker_jobs SET live_steps = ? WHERE id=?", JSON.stringify({ step: 4, total: 10 }), liveJob.id));
  assert.ok(db.read(tx => tx.get('SELECT live_steps AS s FROM worker_jobs WHERE id=?', liveJob.id))?.s);
  db.write(tx => tx.run("UPDATE worker_jobs SET job = json_set(job, '$.state', 'paused') WHERE id=?", liveJob.id));
  assert.equal(db.read(tx => tx.get('SELECT live_steps AS s FROM worker_jobs WHERE id=?', liveJob.id))?.s, null);
  assert.throws(() => db.write(tx => tx.run("UPDATE worker_jobs SET live_steps='not-json' WHERE id=?", liveJob.id)));
});

void test('validateRefinements accepts valid completed color refinement and rejects orphaned groups, invalid states, and tampered lineage', async t => {
  const { dir, dbPath, db, close } = openTempDb(t, 'scenaria-valref-');
  db.migrate(appMigrations);

  const ownerId = db.write(tx => insertAccount(tx, 'artist', 'hash'));
  const { projectId, sceneId } = db.write(tx => createProject(tx, ownerId, { name: 'Garden', requestId: 'p1' }).project);
  const scope = { ownerId, projectId };
  const { plan, command } = await seedArtwork(db, dir, projectId, sceneId);
  const built = db.write(tx => initialize(tx, scope, plan, command, 'build')).scene;

  const job = db.write(tx => requestRefinement(tx, scope, {
    requestId: 'recolor-1',
    payload: { kind: 'refine', revisionId: built.revisionId, elementId: 'left', variantId: 'left-1', change: { kind: 'prompt', prompt: 'Recolor it cobalt blue' } },
  }));
  const handler = refinementHandler(db, join(dir, 'art'));
  assert.equal(await runTurn(db, undefined, handler), true);

  // Also seed a valid comparison group so member-count and retryElement guards can be tampered independently.
  const comparison = db.write(tx => requestComparison(tx, scope, {
    actionId: 'cmp-valid', revisionId: built.revisionId, elementId: 'left', variantId: 'left-1',
    prompt: 'Polished brass finish', intent: 'material',
  }, 'material'));
  const cmpMemberId = comparison.members[0].jobId;

  // Baseline valid completed refinement + valid comparison passes validateRefinements.
  assert.doesNotThrow(() => db.read(tx => validateRefinements(tx)));
  // Close cleanly so SQLite checkpoints WAL into dbPath before byte-copying per tamper case.
  close();

  const withTamper = (tamper: (tx: Parameters<Parameters<typeof db.write>[0]>[0]) => void) => {
    const copyPath = join(dir, 'copy-' + randomUUID() + '.sqlite');
    copyFileSync(dbPath, copyPath);
    const backup = openDatabase(copyPath);
    try {
      backup.write(tamper);
      assert.throws(() => backup.read(tx => validateRefinements(tx)), RecoveryError);
    } finally {
      backup.close();
    }
  };

  // 1. Valid comparison_groups receipt whose member lost its backlink, or with an extra unrecorded backlink (member count mismatch).
  withTamper(tx => tx.run("UPDATE worker_jobs SET job = json_remove(job, '$.comparisonId') WHERE id=?", cmpMemberId));
  withTamper(tx => {
    const stray = enqueue(tx, projectId, 'stray-cmp', { kind: 'concept', prompt: 'x', dimensions: { width: 32, height: 32 }, references: [] });
    tx.run("UPDATE worker_jobs SET job = json_set(job, '$.comparisonId', 'cmp-valid') WHERE id=?", stray.id);
  });
  // 2. Completed refinement whose checkpoint.candidate diverges from result.variantId.
  withTamper(tx => tx.run("UPDATE worker_jobs SET job = json_set(job, '$.checkpoint.candidate', 'wrong') WHERE id=?", job.id));
  // 3. Non-completed refinement job that still has candidate/result populated.
  withTamper(tx => tx.run("UPDATE worker_jobs SET job = json_set(job, '$.state', 'queued') WHERE id=?", job.id));
  // 4. Tampered artwork_variants inputVariantId breaks lineage check.
  withTamper(tx => {
    const cand = String(tx.get('SELECT candidate FROM refinements WHERE job=?', job.id)!.candidate);
    tx.run("UPDATE artwork_variants SET record = json_set(record, '$.settings.inputVariantId', 'tampered') WHERE project=? AND id=?", projectId, cand);
  });
  // 5. Missing refinements row while refinement_version is non-zero.
  withTamper(tx => tx.run('DELETE FROM refinements WHERE job=?', job.id));
  // 6. retryElement whose source job belongs to a valid comparison group.
  withTamper(tx => enqueue(tx, projectId, 'bad-retry', { kind: 'retryElement', jobId: cmpMemberId, elementId: 'left', issueId: 'iss' }));
});

void test('exportScene refuses overlapping dbPath, unbuilt scenes, and cross-owner projects', async t => {
  const { dir, dbPath: realDbPath, db } = openTempDb(t, 'scenaria-exp-guards-', 'scenaria.sqlite');
  const gameDir = join(dir, 'game');
  const artDir = join(dir, 'art');
  mkdirSync(gameDir, { recursive: true });
  mkdirSync(artDir, { recursive: true });

  db.migrate(appMigrations);
  const ownerId = db.write(tx => insertAccount(tx, 'artist', 'hash'));
  const strangerId = db.write(tx => insertAccount(tx, 'stranger', 'hash'));
  const project = db.write(tx => createProject(tx, ownerId, { name: 'Unbuilt', requestId: 'u1' }).project);
  const scope = { ownerId, projectId: project.projectId };

  // Overlap checks must run through exportScene itself, before reading the scene.
  await assert.rejects(exportScene({
    db, dbPath: join(gameDir, 'scenaria.sqlite'), artworkRoot: artDir, scope, gameDir,
  }), /overlaps the database/i);
  await assert.rejects(exportScene({
    db, dbPath: join(artDir, 'nested.sqlite'), artworkRoot: artDir, scope, gameDir: join(dir, 'other-game'),
  }), /overlaps the artwork/i);

  await assert.rejects(exportScene({
    db, dbPath: realDbPath, artworkRoot: artDir, scope, gameDir,
  }), /not built/i);

  const { plan, command } = await seedArtwork(db, dir, project.projectId, project.sceneId);
  db.write(tx => initialize(tx, scope, plan, command, 'build'));
  await assert.rejects(exportScene({
    db, dbPath: realDbPath, artworkRoot: artDir, scope: { ownerId: strangerId, projectId: project.projectId }, gameDir,
  }), RevisionMissing);
});

void test('initializeFromPieces enforces concept plan match, step output provenance, and effect ownership', async t => {
  const { dir, db } = openTempDb(t, 'scenaria-pieces-', 'pieces.sqlite');
  const artRoot = join(dir, 'art');
  db.migrate(appMigrations);

  const ownerId = db.write(tx => insertAccount(tx, 'artist', 'hash'));
  const { projectId, sceneId } = db.write(tx => createProject(tx, ownerId, { name: 'Pieces', requestId: 'p1' }).project);
  const scope = { ownerId, projectId };
  const plan = GamePlan.parse({
    placeAndMood: 'Harbor', title: 'Harbor', grid: { columns: 5, rows: 3 }, windows: 'columns', bonusLook: false,
    symbols: [{ id: 's1', name: 'Anchor' }],
  });

  const conceptStep = StepJob.parse({
    kind: 'step', step: 'concept', workflow: { id: 'flux-concept', version: 'v2' },
    operation: { kind: 'concept', prompt: 'Harbor', dimensions: { width: 32, height: 32 }, references: [] },
    plan,
  });
  const bgStep = StepJob.parse({
    kind: 'step', step: 'background', workflow: { id: 'flux-concept', version: 'v2' },
    operation: { kind: 'concept', prompt: 'Harbor bg', dimensions: { width: 32, height: 32 }, references: [] },
  });
  const conceptJob = db.write(tx => submitJob(tx, projectId, 'step-c1', conceptStep, null, undefined, { wholeGame: true }));
  const bgJob = db.write(tx => submitJob(tx, projectId, 'step-bg1', bgStep, null, undefined, { wholeGame: true }));
  const conceptArtId = randomUUID();
  const bgId = randomUUID();
  const otherId = randomUUID();
  const png = await sharp({ create: { width: 32, height: 32, channels: 4, background: { r: 20, g: 40, b: 60, alpha: 1 } } }).png().toBuffer();
  const store = artworkStore(db, artRoot);
  for (const [id, step, jobId] of [
    [conceptArtId, 'concept', conceptJob.id],
    [bgId, 'background', bgJob.id],
    [otherId, 'background', bgJob.id],
  ] as const) {
    await store.publish(projectId, {
      variant: { id, assetId: id, sourceId: id, pivot: { x: 16, y: 16 }, crop: { source: { width: 32, height: 32 }, region: { x: 0, y: 0, width: 32, height: 32 }, output: { width: 32, height: 32 } } },
      prompt: 'Harbor', provider: 'test', model: 'test', workflow: { id: 'flux-concept', version: 'v2' },
      references: [], derivatives: [], settings: { step, tryIndex: 1, seed: trySeed(jobId, 1) },
    }, [{ id, bytes: png }]);
  }

  const settleTry = (jobId: string, step: 'concept' | 'background', variantId: string) => {
    db.write(tx => {
      // Claim and settle the matching job; requeue if conceptJob is claimed first.
      const first = claimNext(tx, Date.now())!;
      const target = first.id === jobId ? first : claimNext(tx, Date.now())!;
      assert.equal(target.id, jobId);
      settle(tx, target, { kind: 'advance', progress: 1, checkpoint: { tries: [{ index: 1, status: 'ready', variantId, seed: trySeed(jobId, 1), measures: {} }] } }, {
        canPublish: () => true,
        publish: ptx => {
          publishResult(ptx, projectId, jobId, {
            kind: 'tries', step, firstJobId: jobId,
            tries: [{ index: 1, status: 'ready', variantId, seed: trySeed(jobId, 1), measures: {} }],
          });
          return undefined;
        },
      }, Date.now());
      if (first.id !== jobId) {
        tx.run("UPDATE worker_jobs SET job = json_set(job, '$.state', 'queued') WHERE id=?", first.id);
      }
    });
  };

  const makeDoc = (variantId: string, withUnownedShadow = false) => BuiltScene.parse({
    schemaVersion: 1, state: 'built', projectId, sceneId, revisionId: 'rev-1',
    layouts: {
      landscape: {
        size: { width: 32, height: 32 }, safeArea: { x: 0, y: 0, width: 32, height: 32 },
        placements: {
          bg: { position: { x: 16, y: 16 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true },
          reels: { position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true },
          ...(withUnownedShadow ? { sh: { position: { x: 16, y: 16 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true } } : {}),
        },
      },
    },
    grid: { columns: 5, rows: 3, opening: { x: 4, y: 4, width: 20, height: 18 }, symbols: Array<string>(15).fill('sun') },
    hierarchy: {
      roots: withUnownedShadow ? ['bg', 'sh', 'reels'] : ['bg', 'reels'],
      elements: [
        { kind: 'background', id: 'bg', name: 'BG', assetId: variantId, variantId },
        ...(withUnownedShadow ? [{ kind: 'shadow' as const, id: 'sh', name: 'Shadow', assetId: variantId, variantId, tint: '#000000' }] : []),
        { kind: 'reels', id: 'reels', name: 'Reels' },
      ],
    },
    variants: [{ id: variantId, assetId: variantId, sourceId: variantId, pivot: { x: 16, y: 16 }, crop: { source: { width: 32, height: 32 }, region: { x: 0, y: 0, width: 32, height: 32 }, output: { width: 32, height: 32 } } }],
  });

  // Publish ready try for the piece's step job while conceptJob is still unready.
  settleTry(bgJob.id, 'background', bgId);

  // 1. Even with a ready piece step job, an unready concept job is rejected.
  assert.throws(() => db.write(tx => initializeFromPieces(tx, scope, {
    type: 'InitializeFromPieces', commandId: 'init-1', conceptJobId: conceptJob.id, plan,
    pieces: [{ elementId: 'bg', variantId: bgId, stepJobId: bgJob.id }], document: makeDoc(bgId),
  }, 'prompt-1', { wholeGame: true })), RevisionMissing);

  // Now publish ready try for conceptJob.
  settleTry(conceptJob.id, 'concept', conceptArtId);

  // 2. Tampered plan is rejected.
  assert.throws(() => db.write(tx => initializeFromPieces(tx, scope, {
    type: 'InitializeFromPieces', commandId: 'init-2', conceptJobId: conceptJob.id,
    plan: { ...plan, title: 'Tampered' },
    pieces: [{ elementId: 'bg', variantId: bgId, stepJobId: bgJob.id }], document: makeDoc(bgId),
  }, 'prompt-1', { wholeGame: true })), RevisionMissing);

  // 3. Variant not produced by stepJobId is rejected.
  assert.throws(() => db.write(tx => initializeFromPieces(tx, scope, {
    type: 'InitializeFromPieces', commandId: 'init-3', conceptJobId: conceptJob.id, plan,
    pieces: [{ elementId: 'bg', variantId: otherId, stepJobId: bgJob.id }], document: makeDoc(otherId),
  }, 'prompt-1', { wholeGame: true })), RevisionMissing);

  // 4. Effect not owned (neither child nor castBy) by the piece is rejected.
  assert.throws(() => db.write(tx => initializeFromPieces(tx, scope, {
    type: 'InitializeFromPieces', commandId: 'init-4', conceptJobId: conceptJob.id, plan,
    pieces: [{ elementId: 'bg', variantId: bgId, stepJobId: bgJob.id, shadow: { elementId: 'sh', variantId: bgId } }],
    document: makeDoc(bgId, true),
  }, 'prompt-1', { wholeGame: true })), RevisionMissing);

  // 5. Valid provenance initializes the scene cleanly.
  const created = db.write(tx => initializeFromPieces(tx, scope, {
    type: 'InitializeFromPieces', commandId: 'init-ok', conceptJobId: conceptJob.id, plan,
    pieces: [{ elementId: 'bg', variantId: bgId, stepJobId: bgJob.id }], document: makeDoc(bgId),
  }, 'prompt-1', { wholeGame: true }));
  assert.equal(created.scene.state, 'built');
});
