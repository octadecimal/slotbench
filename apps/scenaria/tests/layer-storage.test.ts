import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import sharp from 'sharp';
import { renderBuild } from '../worker/build.ts';
import { validateInventory } from '../hosted/recovery.ts';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { MissingReference } from '../../../libs/scenaria/jobs/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { requestRefinement } from '../../../libs/scenaria/refinements/index.ts';
import { editScene, initialize, openScene } from '../../../libs/scenaria/revisions/index.ts';
import type { Edit } from '../../../libs/scenaria/scene/index.ts';
import { layerApproval, layerImages, layerMaskId, layerPicture, layerScene } from '../../../libs/scenaria/testing/index.ts';

/** Save the synthetic three-layer scene the way a build does. */
async function saved(t: TestContext, parts?: Parameters<typeof layerScene>[0]) {
  const dir = mkdtempSync(join(tmpdir(), 'layers-'));
  const db = openDatabase(join(dir, 'test.sqlite'));
  db.migrate(appMigrations);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const ownerId = db.write(tx => insertAccount(tx, 'artist', 'unused'));
  const { projectId, sceneId } = db.write(tx => createProject(tx, ownerId, { requestId: 'create', name: 'Layers' }).project);
  const document = { ...layerScene(parts), projectId, sceneId };
  const images = layerImages();
  const { size } = document.layouts.landscape;
  const png = (id: string, gray = false) => {
    const bytes = images.get(id)!;
    return gray ? sharp(bytes.filter((_, i) => i % 4 === 0), { raw: { ...size, channels: 1 } }).toColourspace('b-w').png().toBuffer()
      : sharp(bytes, { raw: { ...size, channels: 4 } }).png().toBuffer();
  };
  const store = artworkStore(db, join(dir, 'art'));
  // The background comes first, with the concept and the reel mask.
  for (const variant of [...document.variants].reverse()) {
    const background = !variant.maskId;
    await store.publish(projectId, { variant, prompt: 'layers', provider: 'fixture', model: 'test', workflow: { id: 'test', version: '1' },
      settings: {}, references: [], derivatives: background ? [layerMaskId] : [] },
    [{ id: variant.id, bytes: await png(variant.id) },
      ...variant.maskId ? [{ id: variant.maskId, bytes: await png(variant.maskId, true) }] : [],
      ...background ? [{ id: variant.sourceId, bytes: await png(variant.id) }, { id: layerMaskId, bytes: await png(layerMaskId, true) }] : []]);
  }
  const scope = { ownerId, projectId };
  const plan = { ...layerApproval, projectId, sceneId };
  const { scene } = db.write(tx => initialize(tx, scope, plan, { type: 'InitializeScene', commandId: 'build',
    approvalId: plan.approvalId, planRevision: plan.planRevision, document }, 'prompt', { verifiedMaskId: layerMaskId }));
  let last = scene;
  const edit = (target: string, change: Edit) => {
    last = db.write(tx => editScene(tx, scope, { commandId: 'edit-' + last.revisionId, expectedRevision: last.revisionId,
      target, edit: change })).scene;
    return last;
  };
  return { db, store, scope, scene, edit };
}

async function assertPicture(actual: Promise<{ rgba: Uint8Array }>, expected: Uint8Array) {
  const { rgba } = await actual;
  let most = 0;
  for (let i = 0; i < expected.length; i++) most = Math.max(most, Math.abs(rgba[i]! - expected[i]!));
  assert.ok(most <= 1, `differs by ${most} levels`);
}

void test('a saved three-layer scene draws its known picture, takes edits and passes recovery checks', async t => {
  const { db, store, scope, scene, edit } = await saved(t);
  await assertPicture(renderBuild(store, scene), layerPicture());
  await assertPicture(renderBuild(store, scene, 0.5), layerPicture({ offset: 0.5 }));

  await assertPicture(renderBuild(store, edit('foreground', { type: 'SetVisibility', visible: false })), layerPicture({ hidden: ['foreground'] }));
  const moved = edit('machine', { type: 'MoveElement', position: { x: 12, y: -6 } });
  await assertPicture(renderBuild(store, moved), layerPicture({ hidden: ['foreground'], reels: { x: 12, y: -6, scale: 1 } }));
  assert.deepEqual(db.read(tx => openScene(tx, scope)).scene, moved);
  validateInventory(db);
});

void test('a saved scene whose concept could not be separated draws without a Frame and Panel', async t => {
  const { db, store, scope, scene } = await saved(t, { frame: false, panel: false });
  await assertPicture(renderBuild(store, scene), layerPicture({ hidden: ['frame', 'panel'] }));
  assert.deepEqual(db.read(tx => openScene(tx, scope)).scene, scene);
  validateInventory(db);
});

void test('a Foreground and a Panel cannot be refined alone', async t => {
  const { db, scope, scene } = await saved(t);
  for (const elementId of ['foreground', 'panel']) {
    assert.throws(() => db.write(tx => requestRefinement(tx, scope, { requestId: elementId, payload: { kind: 'refine',
      elementId, variantId: elementId + '-1', revisionId: scene.revisionId, change: { kind: 'prompt', prompt: 'Weathered blue metal' } } })),
    MissingReference, elementId);
  }
});
