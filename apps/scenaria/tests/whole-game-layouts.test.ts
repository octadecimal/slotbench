import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { z } from 'zod';
import { hash } from '@node-rs/argon2';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { BuiltScene, EventEnvelope, type VariantRef } from '../../../libs/scenaria/contracts/index.ts';
import { submitJob } from '../../../libs/scenaria/jobs/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { appendEvent, openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount, projectMigrations } from '../../../libs/scenaria/projects/index.ts';
import {
  compareRevision, editScene, restore, RevisionConflict, WholeGameDisabled,
} from '../../../libs/scenaria/revisions/index.ts';
import { applyEdit, LockError, type EditCommand } from '../../../libs/scenaria/scene/index.ts';
import { tieSceneLight } from '../../../libs/scenaria/scene/lights.ts';
import { approval, scene as legacyScene } from '../../../libs/scenaria/testing/index.ts';
import 'tsx/esm';
import { validateInventory } from '../hosted/recovery.ts';
import { SessionToken } from './response.ts';
import { displayedVariantForInspector, settledSuggestedTarget } from '../studio/scene/layout-suggestions.ts';

const { createApi } = await import('../api/http.ts');

function wholeGameFixture(): BuiltScene {
  const path = fileURLToPath(import.meta.resolve('@slotbench/scene/fixtures/whole-game.json'));
  return BuiltScene.parse(JSON.parse(readFileSync(path, 'utf8')));
}

async function pngBytes(width: number, height: number, channels: 1 | 4 = 4) {
  const raw = new Uint8Array(width * height * channels).fill(200);
  const img = sharp(raw, { raw: { width, height, channels } });
  return (channels === 1 ? img.toColourspace('b-w') : img).png().toBuffer();
}

async function seedSceneDb(t: TestContext, baseScene: BuiltScene) {
  const dir = mkdtempSync(join(tmpdir(), 'whole-game-layouts-'));
  const db = openDatabase(join(dir, 'scenaria.sqlite'));
  db.migrate(projectMigrations);
  const ownerId = db.write(tx => insertAccount(tx, 'artist', 'unused'));
  const { projectId, sceneId } = db.write(tx => createProject(tx, ownerId, { requestId: 'create', name: 'Whole Game' }).project);
  db.migrate(appMigrations);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const scene = structuredClone(baseScene);
  scene.projectId = projectId;
  scene.sceneId = sceneId;

  const store = artworkStore(db, join(dir, 'art'));
  const seenFiles = new Map<string, { width: number; height: number }>();
  for (const variant of scene.variants) {
    const files: { id: string; bytes: Buffer }[] = [];
    const out = variant.crop.output;
    const src = variant.crop.source;
    if (!seenFiles.has(variant.id)) {
      seenFiles.set(variant.id, out);
      files.push({ id: variant.id, bytes: await pngBytes(out.width, out.height) });
    }
    if (variant.sourceId !== variant.id && !seenFiles.has(variant.sourceId)) {
      seenFiles.set(variant.sourceId, src);
      files.push({ id: variant.sourceId, bytes: await pngBytes(src.width, src.height) });
    }
    if (variant.maskId && !seenFiles.has(variant.maskId)) {
      seenFiles.set(variant.maskId, out);
      files.push({ id: variant.maskId, bytes: await pngBytes(out.width, out.height, 1) });
    }
    if (variant.effects) {
      for (const eid of [variant.effects.shadow, variant.effects.glow]) {
        if (!seenFiles.has(eid)) {
          seenFiles.set(eid, out);
          files.push({ id: eid, bytes: await pngBytes(out.width, out.height) });
        }
      }
    }
    await store.publish(projectId, {
      variant,
      prompt: 'whole game',
      provider: 'fixture',
      model: 'test',
      workflow: { id: 'test', version: '1' },
      settings: {},
      references: [],
      derivatives: [],
    }, files);
  }
  if (scene.grid.maskId) {
    const { width, height } = scene.layouts.landscape.size;
    await store.publish(projectId, {
      variant: { ...scene.variants[0]!, id: 'mask-carrier', assetId: 'mask-carrier' },
      prompt: 'mask',
      provider: 'fixture',
      model: 'test',
      workflow: { id: 'test', version: '1' },
      settings: {},
      references: [],
      derivatives: [scene.grid.maskId],
    }, [
      { id: 'mask-carrier', bytes: await pngBytes(scene.variants[0]!.crop.output.width, scene.variants[0]!.crop.output.height) },
      { id: scene.grid.maskId, bytes: await pngBytes(width, height, 1) },
    ]);
  }

  db.write(tx => {
    tx.run('INSERT INTO scene_revisions(scene, id, document) VALUES (?, ?, ?)',
      sceneId, scene.revisionId, JSON.stringify(scene));
    tx.run(`INSERT INTO scene_receipts(scene, command, revision, account, request, point, inverse)
      VALUES (?, ?, ?, ?, ?, ?, NULL)`,
    sceneId, 'init-1', scene.revisionId, ownerId,
    JSON.stringify({
      approval: { ...approval, projectId, sceneId, conceptId: scene.variants[0]!.sourceId },
      command: { type: 'InitializeScene', commandId: 'init-1', approvalId: approval.approvalId, planRevision: 1, document: scene },
      promptId: 'p-init',
    }),
    JSON.stringify({
      commandId: 'init-1', revisionId: scene.revisionId, at: 1000, actor: 'director',
      changes: [], kind: 'prompt', promptId: 'p-init',
    }));
    appendEvent(tx, projectId, JSON.stringify(EventEnvelope.shape.event.parse({
      type: 'revision', sceneId, revisionId: scene.revisionId,
    })));
  });

  return { dir, db, store, ownerId, projectId, sceneId, scope: { ownerId, projectId }, scene };
}

async function publishVariant(
  store: ReturnType<typeof artworkStore>,
  projectId: string,
  base: VariantRef,
  id: string,
) {
  const variant: VariantRef = { ...structuredClone(base), id, sourceId: id };
  delete variant.maskId;
  delete variant.effects;
  const { width, height } = variant.crop.output;
  await store.publish(projectId, {
    variant,
    prompt: 'variant ' + id,
    provider: 'fixture',
    model: 'test',
    workflow: { id: 'test', version: '1' },
    settings: {},
    references: [],
    derivatives: [],
  }, [{ id, bytes: await pngBytes(width, height) }]);
  return variant;
}

void test('legacy edit receipts without layout are stored and undone byte-for-byte', async t => {
  const { db, scope, scene } = await seedSceneDb(t, legacyScene());
  const moved = db.write(tx => editScene(tx, scope, {
    commandId: 'legacy-move',
    expectedRevision: scene.revisionId,
    target: 'frame',
    edit: { type: 'MoveElement', position: { x: 12, y: 34 } },
  }));
  assert.equal('layout' in moved.inverse!.edit, false);
  const receipt = db.read(tx => tx.get('SELECT request, point, inverse FROM scene_receipts WHERE command=?', 'legacy-move'))!;
  assert.equal(String(receipt.request).includes('"layout"'), false);
  assert.equal(String(receipt.point).includes('"layout"'), false);
  assert.equal(String(receipt.inverse).includes('"layout"'), false);

  const undone = db.write(tx => editScene(tx, scope, {
    commandId: 'legacy-undo',
    expectedRevision: moved.scene.revisionId,
    ...moved.inverse!,
  }));
  assert.deepEqual(undone.scene.layouts, { ...scene.layouts });
  assert.doesNotThrow(() => validateInventory(db));
});

void test('wholeGame off by default refuses new layout edits, portrait/look edits, and restores', async t => {
  const wg = wholeGameFixture();
  const { db, scope, scene } = await seedSceneDb(t, wg);
  const bgId = scene.hierarchy.elements.find(e => e.kind === 'background')!.id;

  // By default wholeGame is false
  for (const edit of [
    { target: 'frame', edit: { type: 'MoveElement', position: { x: 10, y: 20 }, layout: 'portrait' } },
    { target: 'frame', edit: { type: 'MoveElement', position: { x: 10, y: 20 }, layout: 'landscape' } },
    { target: 'frame', edit: { type: 'ResizeElement', scaleX: 1.2, layout: 'portrait' } },
    { target: 'frame', edit: { type: 'SetVisibility', visible: false, layout: 'portrait' } },
    { target: bgId, edit: { type: 'RemovePortraitLayout' } },
    { target: bgId, edit: { type: 'SetPortraitLayout', layout: scene.layouts.portrait! } },
    { target: bgId, edit: { type: 'RemoveLook', lookId: scene.looks![0]!.id } },
    { target: bgId, edit: { type: 'SetLook', look: scene.looks![0]! } },
  ] as const) {
    assert.throws(() => db.write(tx => editScene(tx, scope, {
      commandId: randomUUID(), expectedRevision: scene.revisionId, target: edit.target, edit: edit.edit,
    })), WholeGameDisabled);
  }

  // Create a revision with wholeGame: true, then try to restore it with wholeGame: false
  const movedPortrait = db.write(tx => editScene(tx, scope, {
    commandId: 'wg-move-portrait',
    expectedRevision: scene.revisionId,
    target: 'frame',
    edit: { type: 'MoveElement', position: { x: 55, y: 66 }, layout: 'portrait' },
  }, { actor: 'artist' }, { wholeGame: true }));

  // Replaying an already-saved edit returns its receipt even when wholeGame is off
  const replayed = db.write(tx => editScene(tx, scope, {
    commandId: 'wg-move-portrait',
    expectedRevision: scene.revisionId,
    target: 'frame',
    edit: { type: 'MoveElement', position: { x: 55, y: 66 }, layout: 'portrait' },
  }));
  assert.equal(replayed.scene.revisionId, movedPortrait.scene.revisionId);

  assert.throws(() => db.write(tx => restore(tx, scope, {
    commandId: 'restore-off',
    expectedRevision: movedPortrait.scene.revisionId,
    revisionId: scene.revisionId,
  })), WholeGameDisabled);
});

void test('AdjustEffect rejects tint combined with layout', () => {
  const doc = legacyScene();
  const invalid: EditCommand['edit'] = Object.assign(
    { type: 'AdjustEffect' as const, tint: '#112233' },
    { layout: 'landscape' as const },
  );
  assert.throws(() => applyEdit(doc, {
    commandId: 'bad-tint-layout',
    expectedRevision: doc.revisionId,
    target: 'left-glow',
    edit: invalid,
  }, { actor: 'artist', revisionId: 'v2' }));
});

void test('optional layout edits: apply, undo, redo, rebase across layouts, layout-specific conflicts, and locks', async t => {
  const wg = wholeGameFixture();
  const { db, scope, scene } = await seedSceneDb(t, wg);
  const propId = scene.hierarchy.elements.find(e => e.kind === 'prop')!.id;
  const shadowId = scene.hierarchy.elements.find(e => e.kind === 'shadow')!.id;
  const opts = { wholeGame: true } as const;

  // Move, Resize, SetVisibility, AdjustEffect (opacity) on portrait
  const m1 = db.write(tx => editScene(tx, scope, {
    commandId: 'p-move', expectedRevision: scene.revisionId, target: propId,
    edit: { type: 'MoveElement', position: { x: 111, y: 222 }, layout: 'portrait' },
  }, { actor: 'artist' }, opts));
  assert.deepEqual(m1.scene.layouts.portrait!.placements[propId]!.position, { x: 111, y: 222 });
  assert.deepEqual(m1.scene.layouts.landscape.placements[propId]!.position, scene.layouts.landscape.placements[propId]!.position);

  // Rebase landscape MoveElement on SAME target across portrait MoveElement!
  const m2 = db.write(tx => editScene(tx, scope, {
    commandId: 'l-move-rebased', expectedRevision: scene.revisionId, target: propId,
    edit: { type: 'MoveElement', position: { x: 333, y: 444 } },
  }, { actor: 'artist' }, opts));
  assert.equal(m2.rebased, true);
  assert.deepEqual(m2.scene.layouts.portrait!.placements[propId]!.position, { x: 111, y: 222 });
  assert.deepEqual(m2.scene.layouts.landscape.placements[propId]!.position, { x: 333, y: 444 });

  // Same-layout conflict: another portrait MoveElement against stale expectedRevision conflicts
  assert.throws(() => db.write(tx => editScene(tx, scope, {
    commandId: 'p-move-conflict', expectedRevision: scene.revisionId, target: propId,
    edit: { type: 'MoveElement', position: { x: 555, y: 666 }, layout: 'portrait' },
  }, { actor: 'artist' }, opts)), RevisionConflict);

  assert.throws(() => db.write(tx => editScene(tx, scope, {
    commandId: 'p-resize-conflict', expectedRevision: scene.revisionId, target: propId,
    edit: { type: 'ResizeElement', scaleX: 1.1, layout: 'portrait' },
  }, { actor: 'artist' }, opts)), RevisionConflict);

  // Resize, SetVisibility, AdjustEffect (opacity) on portrait + undo + redo
  const r1 = db.write(tx => editScene(tx, scope, {
    commandId: 'p-resize', expectedRevision: m2.scene.revisionId, target: propId,
    edit: { type: 'ResizeElement', scaleX: 1.5, layout: 'portrait' },
  }, { actor: 'artist' }, opts));
  const v1 = db.write(tx => editScene(tx, scope, {
    commandId: 'p-vis', expectedRevision: r1.scene.revisionId, target: propId,
    edit: { type: 'SetVisibility', visible: false, layout: 'portrait' },
  }, { actor: 'artist' }, opts));
  const o1 = db.write(tx => editScene(tx, scope, {
    commandId: 'p-opac', expectedRevision: v1.scene.revisionId, target: shadowId,
    edit: { type: 'AdjustEffect', opacity: 0.25, layout: 'portrait' },
  }, { actor: 'artist' }, opts));
  assert.equal(o1.scene.layouts.portrait!.placements[shadowId]!.opacity, 0.25);

  const undoO1 = db.write(tx => editScene(tx, scope, {
    commandId: 'undo-p-opac', expectedRevision: o1.scene.revisionId, ...o1.inverse!,
  }, { actor: 'artist' }, opts));
  assert.equal(undoO1.scene.layouts.portrait!.placements[shadowId]!.opacity, scene.layouts.portrait!.placements[shadowId]!.opacity);

  const redoO1 = db.write(tx => editScene(tx, scope, {
    commandId: 'redo-p-opac', expectedRevision: undoO1.scene.revisionId, ...undoO1.inverse!,
  }, { actor: 'artist' }, opts));
  assert.equal(redoO1.scene.layouts.portrait!.placements[shadowId]!.opacity, 0.25);

  // Lock on prop refuses edits in BOTH layouts
  const locked = db.write(tx => editScene(tx, scope, {
    commandId: 'lock-prop', expectedRevision: redoO1.scene.revisionId, target: propId,
    edit: { type: 'SetLock', lock: 'layout' },
  }, { actor: 'artist' }, opts));
  for (const layout of ['landscape', 'portrait'] as const) {
    assert.throws(() => db.write(tx => editScene(tx, scope, {
      commandId: 'blocked-' + layout, expectedRevision: locked.scene.revisionId, target: propId,
      edit: { type: 'MoveElement', position: { x: 1, y: 2 }, layout },
    }, { actor: 'artist' }, opts)), LockError);
  }

  assert.doesNotThrow(() => validateInventory(db));
});

void test('portrait layout add/change/remove with pictures: apply, undo, redo, rebase, restore, recovery', async t => {
  const wg = wholeGameFixture();
  const baseWithoutPortrait = structuredClone(wg);
  delete baseWithoutPortrait.layouts.portrait;
  for (const look of baseWithoutPortrait.looks ?? []) delete look.portraitPictures;
  const { db, store, projectId, scope, scene } = await seedSceneDb(t, baseWithoutPortrait);
  const bgId = scene.hierarchy.elements.find(e => e.kind === 'background')!.id;
  const propId = scene.hierarchy.elements.find(e => e.kind === 'prop')!.id;
  const opts = { wholeGame: true } as const;

  // Refuses MoveElement on portrait when scene has no portrait layout
  assert.throws(() => db.write(tx => editScene(tx, scope, {
    commandId: 'no-portrait', expectedRevision: scene.revisionId, target: propId,
    edit: { type: 'MoveElement', position: { x: 1, y: 2 }, layout: 'portrait' },
  }, { actor: 'artist' }, opts)), RevisionConflict);

  assert.throws(() => db.write(tx => editScene(tx, scope, {
    commandId: 'orphan-look', expectedRevision: scene.revisionId, target: bgId,
    edit: { type: 'SetLook', look: wg.looks![0]! },
  }, { actor: 'artist' }, opts)), /bonus.*portrait/i);

  // Publish a new variant for portrait picture
  const propElement = scene.hierarchy.elements.find(e => e.id === propId)!;
  assert.ok('assetId' in propElement);
  const basePropVar = scene.variants.find(v => v.assetId === propElement.assetId)!;
  const portraitPropVar = await publishVariant(store, projectId, basePropVar, 'portrait-prop-var');
  const portraitLayout = structuredClone(wg.layouts.portrait!);
  portraitLayout.pictures = { ...portraitLayout.pictures, [propId]: portraitPropVar.id };

  // Landscape move happens concurrently before SetPortraitLayout -> SetPortraitLayout rebases cleanly
  const lMove = db.write(tx => editScene(tx, scope, {
    commandId: 'l-move-before-portrait', expectedRevision: scene.revisionId, target: propId,
    edit: { type: 'MoveElement', position: { x: 77, y: 88 } },
  }, { actor: 'artist' }, opts));

  const added = db.write(tx => editScene(tx, scope, {
    commandId: 'add-portrait', expectedRevision: scene.revisionId, target: bgId,
    edit: { type: 'SetPortraitLayout', layout: portraitLayout, variants: [portraitPropVar] },
  }, { actor: 'artist' }, opts));
  assert.equal(added.rebased, true);
  assert.deepEqual(added.scene.layouts.portrait, portraitLayout);
  assert.deepEqual(added.scene.layouts.landscape.placements[propId]!.position, { x: 77, y: 88 });

  // Undo removes portrait layout
  const undoneAdd = db.write(tx => editScene(tx, scope, {
    commandId: 'undo-add-portrait', expectedRevision: added.scene.revisionId, ...added.inverse!,
  }, { actor: 'artist' }, opts));
  assert.equal(undoneAdd.scene.layouts.portrait, undefined);

  // Redo brings portrait layout back with all placements and pictures
  const redoneAdd = db.write(tx => editScene(tx, scope, {
    commandId: 'redo-add-portrait', expectedRevision: undoneAdd.scene.revisionId, ...undoneAdd.inverse!,
  }, { actor: 'artist' }, opts));
  assert.deepEqual(redoneAdd.scene.layouts.portrait, portraitLayout);

  // Remove portrait layout and undo brings back every place and picture
  const removed = db.write(tx => editScene(tx, scope, {
    commandId: 'remove-portrait', expectedRevision: redoneAdd.scene.revisionId, target: bgId,
    edit: { type: 'RemovePortraitLayout' },
  }, { actor: 'artist' }, opts));
  assert.equal(removed.scene.layouts.portrait, undefined);

  const undoneRemove = db.write(tx => editScene(tx, scope, {
    commandId: 'undo-remove-portrait', expectedRevision: removed.scene.revisionId, ...removed.inverse!,
  }, { actor: 'artist' }, opts));
  assert.deepEqual(undoneRemove.scene.layouts.portrait, portraitLayout);

  // Restore back to revision without portrait, then restore back to revision with portrait
  const restoredOff = db.write(tx => restore(tx, scope, {
    commandId: 'restore-no-portrait', expectedRevision: undoneRemove.scene.revisionId, revisionId: lMove.scene.revisionId,
  }, opts));
  assert.equal(restoredOff.scene.layouts.portrait, undefined);

  const restoredOn = db.write(tx => restore(tx, scope, {
    commandId: 'restore-with-portrait', expectedRevision: restoredOff.scene.revisionId, revisionId: undoneRemove.scene.revisionId,
  }, opts));
  assert.deepEqual(restoredOn.scene.layouts.portrait, portraitLayout);

  assert.doesNotThrow(() => validateInventory(db));
});

void test('look add/change/remove with pictures: apply, undo, redo, rebase, restore, locks, recovery', async t => {
  const wg = wholeGameFixture();
  const baseWithoutLooks = structuredClone(wg);
  delete baseWithoutLooks.looks;
  const { db, store, projectId, scope, scene } = await seedSceneDb(t, baseWithoutLooks);
  const bgId = scene.hierarchy.elements.find(e => e.kind === 'background')!.id;
  const propId = scene.hierarchy.elements.find(e => e.kind === 'prop')!.id;
  const opts = { wholeGame: true } as const;

  const propElement = scene.hierarchy.elements.find(e => e.id === propId)!;
  assert.ok('assetId' in propElement);
  const basePropVar = scene.variants.find(v => v.assetId === propElement.assetId)!;
  const lookPropVar = await publishVariant(store, projectId, basePropVar, 'look-prop-var');
  const look1 = {
    id: 'bonus',
    name: 'Bonus',
    pictures: { [propId]: lookPropVar.id },
    tints: { [bgId]: '#223344' },
  };
  const look2 = {
    id: 'super',
    name: 'Super',
    tints: { [bgId]: '#443322' },
  };

  // Add look1 (without explicit index) -> undo -> redo
  const added = db.write(tx => editScene(tx, scope, {
    commandId: 'add-look-1', expectedRevision: scene.revisionId, target: bgId,
    edit: { type: 'SetLook', look: look1, variants: [lookPropVar] },
  }, { actor: 'artist' }, opts));
  assert.deepEqual(added.scene.looks, [look1]);

  const undoneAdd = db.write(tx => editScene(tx, scope, {
    commandId: 'undo-add-look-1', expectedRevision: added.scene.revisionId, ...added.inverse!,
  }, { actor: 'artist' }, opts));
  assert.equal(undoneAdd.scene.looks, undefined);

  const redoneAdd = db.write(tx => editScene(tx, scope, {
    commandId: 'redo-add-look-1', expectedRevision: undoneAdd.scene.revisionId, ...undoneAdd.inverse!,
  }, { actor: 'artist' }, opts));
  assert.deepEqual(redoneAdd.scene.looks, [look1]);

  // Add look2 concurrently against redoneAdd.scene.revisionId -> rebases cleanly
  const added2 = db.write(tx => editScene(tx, scope, {
    commandId: 'add-look-2', expectedRevision: added.scene.revisionId, target: bgId,
    edit: { type: 'SetLook', look: look2 },
  }, { actor: 'artist' }, opts));
  assert.equal(added2.rebased, true);
  assert.deepEqual(added2.scene.looks, [look1, look2]);

  // Change look1
  const updatedLook1 = { ...look1, name: 'Bonus Updated', tints: { [bgId]: '#111111' } };
  const changed = db.write(tx => editScene(tx, scope, {
    commandId: 'change-look-1', expectedRevision: added2.scene.revisionId, target: bgId,
    edit: { type: 'SetLook', look: updatedLook1 },
  }, { actor: 'artist' }, opts));
  assert.deepEqual(changed.scene.looks?.[0], updatedLook1);

  // Undo change-look-1
  const undoneChange = db.write(tx => editScene(tx, scope, {
    commandId: 'undo-change-look-1', expectedRevision: changed.scene.revisionId, ...changed.inverse!,
  }, { actor: 'artist' }, opts));
  assert.deepEqual(undoneChange.scene.looks?.[0], look1);

  // Remove look1, then undo
  const removed = db.write(tx => editScene(tx, scope, {
    commandId: 'remove-look-1', expectedRevision: undoneChange.scene.revisionId, target: bgId,
    edit: { type: 'RemoveLook', lookId: 'bonus' },
  }, { actor: 'artist' }, opts));
  assert.deepEqual(removed.scene.looks, [look2]);

  const undoneRemove = db.write(tx => editScene(tx, scope, {
    commandId: 'undo-remove-look-1', expectedRevision: removed.scene.revisionId, ...removed.inverse!,
  }, { actor: 'artist' }, opts));
  assert.deepEqual(undoneRemove.scene.looks, [look1, look2]);

  // Restore original [look1, look2] after undo
  const restoredOrder = db.write(tx => restore(tx, scope, {
    commandId: 'restore-order-after-remove', expectedRevision: undoneRemove.scene.revisionId, revisionId: added2.scene.revisionId,
  }, opts));
  assert.deepEqual(restoredOrder.scene.looks, [look1, look2]);

  // Lock artwork on propId blocks SetLook changing propId's look picture
  const locked = db.write(tx => editScene(tx, scope, {
    commandId: 'lock-art', expectedRevision: restoredOrder.scene.revisionId, target: propId,
    edit: { type: 'SetLock', lock: 'artwork' },
  }, { actor: 'artist' }, opts));
  assert.throws(() => db.write(tx => editScene(tx, scope, {
    commandId: 'blocked-look', expectedRevision: locked.scene.revisionId, target: bgId,
    edit: { type: 'SetLook', look: { id: 'bonus', name: 'Bonus', tints: { [bgId]: '#223344' } } },
  }, { actor: 'artist' }, opts)), LockError);

  // Restore to initial (no looks) fails with LockError while propId is locked, succeeds after unlock
  assert.throws(() => db.write(tx => restore(tx, scope, {
    commandId: 'restore-locked', expectedRevision: locked.scene.revisionId, revisionId: scene.revisionId,
  }, opts)), LockError);

  const unlocked = db.write(tx => editScene(tx, scope, {
    commandId: 'unlock-art', expectedRevision: locked.scene.revisionId, target: propId,
    edit: { type: 'SetLock', lock: null },
  }, { actor: 'artist' }, opts));

  const restored = db.write(tx => restore(tx, scope, {
    commandId: 'restore-no-looks', expectedRevision: unlocked.scene.revisionId, revisionId: scene.revisionId,
  }, opts));
  assert.equal(restored.scene.looks, undefined);

  assert.doesNotThrow(() => validateInventory(db));
});

void test('packaged API and hosted API refuse startup when SCENARIA_WHOLE_GAME=1 is set', async t => {
  const root = mkdtempSync(join(tmpdir(), 'scenaria-wg-settings-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^SCEN(ERRA|ARIA)_/i.test(name)));
  const env = {
    ...inherited,
    PORT: '0',
    SCENARIA_ORIGIN: 'https://fixture.example',
    SCENARIA_SESSION_KEY: randomBytes(32).toString('hex'),
    SCENARIA_DATABASE: join(root, 'app.sqlite'),
    SCENARIA_WHOLE_GAME: '1',
  };

  for (const entry of ['api/server.ts', 'hosted/dev/server.ts']) {
    const child = spawn(process.execPath, ['--import', 'tsx', entry], {
      env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
    });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    const code: unknown = (await once(child, 'close'))[0];
    assert.equal(code, 1, `${entry} should refuse startup with SCENARIA_WHOLE_GAME=1: ${stderr}`);
    assert.match(stderr, /SCENARIA_WHOLE_GAME/);
  }
});

void test('createApi refuses privateDev with wholeGame and enforces wholeGame on HTTP commands and restore', async t => {
  const wg = wholeGameFixture();
  const { db, dir, scene } = await seedSceneDb(t, wg);
  const password = 'test';
  const digest = await hash(password);
  db.write(tx => tx.run('UPDATE accounts SET password_hash=? WHERE username=?', digest, 'artist'));

  const key = randomBytes(32);
  const origin = 'https://fixture.example';
  await assert.rejects(() => createApi({
    db, origin, key, artworkRoot: join(dir, 'art'), privateDevRoot: dir, wholeGame: true,
  }), /SCENARIA_WHOLE_GAME|wholeGame|hosted/i);

  const appOff = await createApi({ db, origin, key, artworkRoot: join(dir, 'art') });
  t.after(() => appOff.close());
  await appOff.listen(0, '127.0.0.1');
  const baseUrl = await appOff.getUrl();

  const sessionRes = await fetch(baseUrl + '/session');
  const sessionJson = SessionToken.parse(await sessionRes.json());
  const cookie = sessionRes.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
  const loginRes = await fetch(baseUrl + '/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, 'x-csrf-token': sessionJson.csrfToken, cookie },
    body: JSON.stringify({ username: 'artist', password }),
  });
  assert.equal(loginRes.status, 200);
  const loginJson = SessionToken.parse(await loginRes.json());
  const authCookie = loginRes.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');

  const cmdRes = await fetch(`${baseUrl}/projects/${scene.projectId}/scene/commands`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, 'x-csrf-token': loginJson.csrfToken, cookie: authCookie },
    body: JSON.stringify({
      command: {
        commandId: 'http-wg-off',
        expectedRevision: scene.revisionId,
        target: 'frame',
        edit: { type: 'MoveElement', position: { x: 1, y: 2 }, layout: 'portrait' },
      },
    }),
  });
  assert.equal(cmdRes.status, 403);
});

void test('local launcher starts with persistent DB, wholeGame on by default, explicit off, and hosted off', async t => {
  const { startLocalScenaria } = await import('../tools/local.ts');
  const root = mkdtempSync(join(tmpdir(), 'scenaria-local-launcher-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'local.sqlite');
  const harnessDir = join(root, 'harness');
  mkdirSync(harnessDir, { recursive: true });
  writeFileSync(join(harnessDir, 'index.html'), '<!doctype html><title>Scenaria</title>');

  await assert.rejects(
    () => startLocalScenaria({ dbPath, harnessDir: join(root, 'missing'), comfyOrigin: 'http://127.0.0.1:1', port: 0 }),
    /Missing built editor/,
  );

  const first = await startLocalScenaria({ dbPath, harnessDir, comfyOrigin: 'http://127.0.0.1:1', port: 0 });
  try {
    assert.equal(first.wholeGame, true);
    assert.equal(first.splitConcepts, true);
    const digest = await hash('test');
    const ownerId = first.db.write(tx => insertAccount(tx, 'artist', digest));
    const { projectId } = first.db.write(tx => createProject(tx, ownerId, { requestId: 'p1', name: 'Persistent' }).project);
    const homeRes = await fetch(first.url);
    assert.equal(homeRes.status, 200);
    const sesRes = await fetch(first.url + 'session');
    const sesJson = z.object({
      wholeGame: z.boolean().optional(),
      splitMethods: z.boolean().optional(),
      localMaterialRouting: z.boolean().optional(),
    }).parse(await sesRes.json());
    assert.equal(sesJson.wholeGame, true);
    assert.equal(sesJson.splitMethods, true);
    assert.equal(sesJson.localMaterialRouting, true);
    await first.close();

    const second = await startLocalScenaria({
      dbPath, harnessDir, comfyOrigin: 'http://127.0.0.1:1', port: 0, wholeGame: false, splitConcepts: false,
    });
    try {
      assert.equal(second.wholeGame, false);
      assert.equal(second.splitConcepts, false);
      const ses2 = z.object({
        wholeGame: z.boolean().optional(),
        splitMethods: z.boolean().optional(),
      }).parse(await (await fetch(second.url + 'session')).json());
      assert.equal(ses2.wholeGame, undefined);
      assert.equal(ses2.splitMethods, undefined);
      const found = second.db.read(tx => tx.get('SELECT name FROM projects WHERE id=?', projectId));
      assert.equal(found?.name, 'Persistent');
    } finally {
      await second.close();
    }
  } finally {
    await first.close();
  }
});

void test('review findings: subtree locks, safeArea lock, reels symbol lock, bg lock isolation, portrait rotation/opacity restore, look+SelectVariant restore, and pending candidate check', async t => {
  const wg = wholeGameFixture();
  const { db, store, projectId, scope, scene } = await seedSceneDb(t, wg);
  const bgId = scene.hierarchy.elements.find(e => e.kind === 'background')!.id;
  const reelsId = scene.hierarchy.elements.find(e => e.kind === 'reels')!.id;
  const propId = scene.hierarchy.elements.find(e => e.kind === 'prop')!.id;
  const opts = { wholeGame: true } as const;

  // Finding 1: locked child (frame) blocks SetPortraitLayout moving parent group & safeArea shift
  const lockedFrame = db.write(tx => editScene(tx, scope, {
    commandId: 'f1-lock-frame', expectedRevision: scene.revisionId, target: 'frame',
    edit: { type: 'SetLock', lock: 'layout' },
  }, { actor: 'artist' }, opts));
  const movedGroupLayout = structuredClone(lockedFrame.scene.layouts.portrait!);
  movedGroupLayout.placements['reels-group']!.position.x += 20;
  assert.throws(() => db.write(tx => editScene(tx, scope, {
    commandId: 'f1-move-group', expectedRevision: lockedFrame.scene.revisionId, target: bgId,
    edit: { type: 'SetPortraitLayout', layout: movedGroupLayout },
  }, { actor: 'artist' }, opts)), LockError);

  const shiftedSafeArea = structuredClone(lockedFrame.scene.layouts.portrait!);
  shiftedSafeArea.safeArea.x += 10;
  assert.throws(() => db.write(tx => editScene(tx, scope, {
    commandId: 'f1-safe-area', expectedRevision: lockedFrame.scene.revisionId, target: bgId,
    edit: { type: 'SetPortraitLayout', layout: shiftedSafeArea },
  }, { actor: 'artist' }, opts)), LockError);

  const unlockedFrame = db.write(tx => editScene(tx, scope, {
    commandId: 'f1-unlock', expectedRevision: lockedFrame.scene.revisionId, target: 'frame',
    edit: { type: 'SetLock', lock: null },
  }, { actor: 'artist' }, opts));

  // Finding 9: locked background does not block changing frame tint in look or moving logo in portrait
  const lockedBg = db.write(tx => editScene(tx, scope, {
    commandId: 'f9-lock-bg', expectedRevision: unlockedFrame.scene.revisionId, target: bgId,
    edit: { type: 'SetLock', lock: 'all' },
  }, { actor: 'artist' }, opts));
  const logoLayout = structuredClone(lockedBg.scene.layouts.portrait!);
  logoLayout.placements[propId]!.position.x += 15;
  const movedLogo = db.write(tx => editScene(tx, scope, {
    commandId: 'f9-move-logo', expectedRevision: lockedBg.scene.revisionId, target: bgId,
    edit: { type: 'SetPortraitLayout', layout: logoLayout },
  }, { actor: 'artist' }, opts));
  const frameLook = { ...lockedBg.scene.looks![0]!, tints: { ...lockedBg.scene.looks![0]!.tints, frame: '#112233' } };
  const tintedFrame = db.write(tx => editScene(tx, scope, {
    commandId: 'f9-frame-tint', expectedRevision: movedLogo.scene.revisionId, target: bgId,
    edit: { type: 'SetLook', look: frameLook },
  }, { actor: 'artist' }, opts));
  const unlockedBg = db.write(tx => editScene(tx, scope, {
    commandId: 'f9-unlock-bg', expectedRevision: tintedFrame.scene.revisionId, target: bgId,
    edit: { type: 'SetLock', lock: null },
  }, { actor: 'artist' }, opts));

  // Finding 5: lock on reels protects look.symbols
  const lockedReels = db.write(tx => editScene(tx, scope, {
    commandId: 'f5-lock-reels', expectedRevision: unlockedBg.scene.revisionId, target: reelsId,
    edit: { type: 'SetLock', lock: 'artwork' },
  }, { actor: 'artist' }, opts));
  const symLook = structuredClone(lockedReels.scene.looks![0]!);
  symLook.symbols = [{ id: lockedReels.scene.symbols![0]!.id, tint: '#445566' }];
  assert.throws(() => db.write(tx => editScene(tx, scope, {
    commandId: 'f5-sym-look', expectedRevision: lockedReels.scene.revisionId, target: bgId,
    edit: { type: 'SetLook', look: symLook },
  }, { actor: 'artist' }, opts)), LockError);
  const unlockedReels = db.write(tx => editScene(tx, scope, {
    commandId: 'f5-unlock-reels', expectedRevision: lockedReels.scene.revisionId, target: reelsId,
    edit: { type: 'SetLock', lock: null },
  }, { actor: 'artist' }, opts));

  // Finding 7: SetPortraitLayout with rotation and prop opacity is restorable
  const rotLayout = structuredClone(unlockedReels.scene.layouts.portrait!);
  rotLayout.placements[propId]!.rotation = 0.5;
  rotLayout.placements[propId]!.opacity = 0.6;
  const withRot = db.write(tx => editScene(tx, scope, {
    commandId: 'f7-rot', expectedRevision: unlockedReels.scene.revisionId, target: bgId,
    edit: { type: 'SetPortraitLayout', layout: rotLayout },
  }, { actor: 'artist' }, opts));
  const restoredRot = db.write(tx => restore(tx, scope, {
    commandId: 'f7-restore', expectedRevision: withRot.scene.revisionId, revisionId: unlockedReels.scene.revisionId,
  }, opts));
  assert.equal(restoredRot.scene.layouts.portrait!.placements[propId]!.rotation, unlockedReels.scene.layouts.portrait!.placements[propId]!.rotation);

  // Finding 2: look with picture for logo -> remove look -> SelectVariant on logo -> compare & restore back succeeds
  const propEl = restoredRot.scene.hierarchy.elements.find(e => e.id === propId)!;
  assert.ok('assetId' in propEl);
  const basePropVar = restoredRot.scene.variants.find(v => v.assetId === propEl.assetId)!;
  const lookVar = await publishVariant(store, projectId, basePropVar, 'f2-look-var');
  const landVar = await publishVariant(store, projectId, basePropVar, 'f2-land-var');
  const vLook = db.write(tx => editScene(tx, scope, {
    commandId: 'f2-add-look', expectedRevision: restoredRot.scene.revisionId, target: bgId,
    edit: { type: 'SetLook', look: { id: 'f2', name: 'F2', pictures: { [propId]: lookVar.id } }, variants: [lookVar] },
  }, { actor: 'artist' }, opts));
  const vNoLook = db.write(tx => editScene(tx, scope, {
    commandId: 'f2-rm-look', expectedRevision: vLook.scene.revisionId, target: bgId,
    edit: { type: 'RemoveLook', lookId: 'f2' },
  }, { actor: 'artist' }, opts));
  const vSwitched = db.write(tx => editScene(tx, scope, {
    commandId: 'f2-select', expectedRevision: vNoLook.scene.revisionId, target: propId,
    edit: { type: 'SelectVariant', variantId: landVar.id, variant: landVar },
  }, { actor: 'artist' }, opts));
  const cmp = db.read(tx => compareRevision(tx, scope, vLook.scene.revisionId, opts));
  assert.ok(cmp.changes && cmp.changes.length > 0);
  const restoredVLook = db.write(tx => restore(tx, scope, {
    commandId: 'f2-restore', expectedRevision: vSwitched.scene.revisionId, revisionId: vLook.scene.revisionId,
  }, opts));
  assert.equal(restoredVLook.scene.looks?.find(l => l.id === 'f2')?.pictures?.[propId], lookVar.id);
  assert.doesNotThrow(() => validateInventory(db));

  // Finding 8: pending candidate rejected in SetLook.variants over HTTP
  const appOn = await createApi({
    db, origin: 'http://127.0.0.1:4180', key: randomBytes(32), artworkRoot: join(tmpdir(), 'unused'), wholeGame: true,
  });
  t.after(() => appOn.close());
  await appOn.listen(0, '127.0.0.1');
  const urlOn = await appOn.getUrl();
  const digest = await hash('test');
  db.write(tx => tx.run('UPDATE accounts SET password_hash=? WHERE username=?', digest, 'artist'));
  const pendingVar = await publishVariant(store, projectId, basePropVar, 'f8-pending');
  db.write(tx => {
    const job = submitJob(tx, projectId, 'r1', {
      kind: 'refine', revisionId: restoredVLook.scene.revisionId, elementId: propId, variantId: basePropVar.id,
      change: { kind: 'prompt', prompt: 'test' },
    });
    tx.run(`INSERT INTO refinements(job, project, request, spec, candidate, original)
      VALUES (?, ?, 'r1', '{}', ?, NULL)`, job.id, projectId, pendingVar.id);
  });
  const gs = await fetch(urlOn + '/session');
  const gsJson = SessionToken.parse(await gs.json());
  const gc = gs.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
  const lr = await fetch(urlOn + '/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:4180', 'x-csrf-token': gsJson.csrfToken, cookie: gc },
    body: JSON.stringify({ username: 'artist', password: 'test' }),
  });
  const lrJson = SessionToken.parse(await lr.json());
  const ac = lr.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
  const badPending = await fetch(`${urlOn}/projects/${projectId}/scene/commands`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:4180', 'x-csrf-token': lrJson.csrfToken, cookie: ac },
    body: JSON.stringify({
      command: {
        commandId: 'f8-http', expectedRevision: restoredVLook.scene.revisionId, target: bgId,
        edit: { type: 'SetLook', look: { id: 'f8', name: 'F8', pictures: { [propId]: pendingVar.id } }, variants: [pendingVar] },
      },
    }),
  });
  assert.equal(badPending.status, 404);

  // Issue 3: locked artwork child (logo-art) blocks SetLook and SetPortraitLayout changing logo picture
  const logoArtId = `${propId}-art`;
  const lockedChild = db.write(tx => editScene(tx, scope, {
    commandId: 'i3-lock-art', expectedRevision: restoredVLook.scene.revisionId, target: logoArtId,
    edit: { type: 'SetLock', lock: 'artwork' },
  }, { actor: 'artist' }, opts));
  assert.throws(() => db.write(tx => editScene(tx, scope, {
    commandId: 'i3-look-pic', expectedRevision: lockedChild.scene.revisionId, target: bgId,
    edit: { type: 'SetLook', look: { id: 'i3', name: 'I3', pictures: { [propId]: landVar.id } } },
  }, { actor: 'artist' }, opts)), LockError);
  const i3Portrait = structuredClone(lockedChild.scene.layouts.portrait!);
  i3Portrait.pictures = { ...i3Portrait.pictures, [propId]: landVar.id };
  assert.throws(() => db.write(tx => editScene(tx, scope, {
    commandId: 'i3-port-pic', expectedRevision: lockedChild.scene.revisionId, target: bgId,
    edit: { type: 'SetPortraitLayout', layout: i3Portrait },
  }, { actor: 'artist' }, opts)), LockError);
  const unlockedChild = db.write(tx => editScene(tx, scope, {
    commandId: 'i3-unlock-art', expectedRevision: lockedChild.scene.revisionId, target: logoArtId,
    edit: { type: 'SetLock', lock: null },
  }, { actor: 'artist' }, opts));

  // Issue 4: already-applied refinement variant can be undone via RemoveLook inverse (HTTP 201)
  const appliedVar = await publishVariant(store, projectId, basePropVar, 'i4-applied');
  const withApplied = db.write(tx => editScene(tx, scope, {
    commandId: 'i4-add-look', expectedRevision: unlockedChild.scene.revisionId, target: bgId,
    edit: { type: 'SetLook', look: { id: 'i4', name: 'I4', pictures: { [propId]: appliedVar.id } }, variants: [appliedVar] },
  }, { actor: 'artist' }, opts));
  db.write(tx => {
    const job = submitJob(tx, projectId, 'i4-r', {
      kind: 'refine', revisionId: withApplied.scene.revisionId, elementId: propId, variantId: basePropVar.id,
      change: { kind: 'prompt', prompt: 'test' },
    });
    tx.run(`INSERT INTO refinements(job, project, request, spec, candidate, original)
      VALUES (?, ?, 'i4-r', '{}', ?, NULL)`, job.id, projectId, appliedVar.id);
  });
  const removedApplied = db.write(tx => editScene(tx, scope, {
    commandId: 'i4-rm-look', expectedRevision: withApplied.scene.revisionId, target: bgId,
    edit: { type: 'RemoveLook', lookId: 'i4' },
  }, { actor: 'artist' }, opts));
  const undoAppliedRes = await fetch(`${urlOn}/projects/${projectId}/scene/commands`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:4180', 'x-csrf-token': lrJson.csrfToken, cookie: ac },
    body: JSON.stringify({
      command: { commandId: 'i4-undo-rm', expectedRevision: removedApplied.scene.revisionId, ...removedApplied.inverse! },
    }),
  });
  assert.equal(undoAppliedRes.status, 201);

  // Issue 2: compareRevision + restore away from look/portrait picture to a different base variant
  const cmpBack = db.read(tx => compareRevision(tx, scope, restoredRot.scene.revisionId, opts));
  assert.ok(cmpBack.changes && cmpBack.changes.length > 0);
  const headNow = db.read(tx => tx.get('SELECT id FROM scene_revisions WHERE scene=? ORDER BY seq DESC LIMIT 1', scene.sceneId)!);
  const restoredBack = db.write(tx => restore(tx, scope, {
    commandId: 'i2-restore-back', expectedRevision: String(headNow.id), revisionId: restoredRot.scene.revisionId,
  }, opts));
  assert.equal(restoredBack.scene.looks?.some(l => l.id === 'i4'), false);

  // Independently locked own-picture shadow (host-shadow) does not block parent tint/picture edits or restores,
  // while locked plain shadow blocks parent picture change (not tint), and locked artwork child blocks both.
  const hostEl = restoredBack.scene.hierarchy.elements.find(e => e.id === 'host')!;
  assert.ok('assetId' in hostEl);
  const hostVar = await publishVariant(store, projectId, restoredBack.scene.variants.find(v => v.assetId === hostEl.assetId)!, 'host-alt');
  const lockedHostSh = db.write(tx => editScene(tx, scope, {
    commandId: 'sh-lock', expectedRevision: restoredBack.scene.revisionId, target: 'host-shadow',
    edit: { type: 'SetLock', lock: 'artwork' },
  }, { actor: 'artist' }, opts));
  const hostTinted = db.write(tx => editScene(tx, scope, {
    commandId: 'sh-host-tint', expectedRevision: lockedHostSh.scene.revisionId, target: bgId,
    edit: { type: 'SetLook', look: { ...lockedHostSh.scene.looks![0]!, tints: { ...lockedHostSh.scene.looks![0]!.tints, host: '#123456' } } },
  }, { actor: 'artist' }, opts));
  const hostPortrait = structuredClone(hostTinted.scene.layouts.portrait!);
  hostPortrait.pictures = { ...hostPortrait.pictures, host: hostVar.id };
  const hostPortEdited = db.write(tx => editScene(tx, scope, {
    commandId: 'sh-host-port', expectedRevision: hostTinted.scene.revisionId, target: bgId,
    edit: { type: 'SetPortraitLayout', layout: hostPortrait, variants: [hostVar] },
  }, { actor: 'artist' }, opts));
  const hostRestored = db.write(tx => restore(tx, scope, {
    commandId: 'sh-host-restore', expectedRevision: hostPortEdited.scene.revisionId, revisionId: lockedHostSh.scene.revisionId,
  }, opts));
  assert.equal(hostRestored.scene.looks![0]!.tints?.host, lockedHostSh.scene.looks![0]!.tints?.host);

  // Plain shadow (spin-shadow) locked: parent (spin) tint edit succeeds, parent picture change throws LockError
  const lockedPlainSh = db.write(tx => editScene(tx, scope, {
    commandId: 'plain-sh-lock', expectedRevision: hostRestored.scene.revisionId, target: 'spin-shadow',
    edit: { type: 'SetLock', lock: 'artwork' },
  }, { actor: 'artist' }, opts));
  const spinTinted = db.write(tx => editScene(tx, scope, {
    commandId: 'plain-sh-tint', expectedRevision: lockedPlainSh.scene.revisionId, target: bgId,
    edit: { type: 'SetLook', look: { ...lockedPlainSh.scene.looks![0]!, tints: { ...lockedPlainSh.scene.looks![0]!.tints, spin: '#654321' } } },
  }, { actor: 'artist' }, opts));
  const spinEl = spinTinted.scene.hierarchy.elements.find(e => e.id === 'spin')!;
  assert.ok('assetId' in spinEl);
  const spinVar = spinTinted.scene.variants.find(v => v.assetId === spinEl.assetId)!;
  assert.throws(() => db.write(tx => editScene(tx, scope, {
    commandId: 'plain-sh-pic-blocked', expectedRevision: spinTinted.scene.revisionId, target: bgId,
    edit: { type: 'SetLook', look: { ...spinTinted.scene.looks![0]!, pictures: { ...spinTinted.scene.looks![0]!.pictures, spin: spinVar.id } } },
  }, { actor: 'artist' }, opts)), LockError);
});

void test('displayedVariantForInspector resolves Portrait picture and disables pivot edit when it differs from base', () => {
  const base = wholeGameFixture();
  const bgEl = base.hierarchy.elements.find(e => e.kind === 'background')!;
  assert.ok('variantId' in bgEl);
  const baseVar = base.variants.find(v => v.id === bgEl.variantId)!;
  const portVar: VariantRef = {
    ...structuredClone(baseVar),
    id: 'bg-portrait-var',
    pivot: { x: 100, y: 200 },
  };
  const withPortraitPic = BuiltScene.parse({
    ...base,
    variants: [...base.variants, portVar],
    layouts: {
      ...base.layouts,
      portrait: {
        ...base.layouts.portrait!,
        pictures: { [bgEl.id]: portVar.id },
      },
    },
  });

  const land = displayedVariantForInspector(withPortraitPic, bgEl, 'landscape');
  assert.equal(land.variant?.id, baseVar.id);
  assert.equal(land.pivotDiffers, false);

  const port = displayedVariantForInspector(withPortraitPic, bgEl, 'portrait');
  assert.equal(port.variant?.id, portVar.id);
  assert.deepEqual(port.pivot, { x: 100, y: 200 });
  assert.equal(port.pivotDiffers, true);
});

void test('settledSuggestedTarget settles standalone lamp and carrier drags emitted via SetSceneLight', () => {
  const base = wholeGameFixture();
  const withLamp = applyEdit(base, {
    commandId: 'add-lamp',
    expectedRevision: base.revisionId,
    target: 'lamp',
    edit: {
      type: 'SetSceneLight',
      lightKind: 'lamp',
      light: {
        element: { kind: 'light', id: 'lamp', name: 'Lamp', tint: '#ffb254', reach: 100, height: 20 },
        landscape: { position: { x: 50, y: 50 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
        portrait: { position: { x: 60, y: 60 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
      },
    },
  }, { actor: 'artist', revisionId: 'rev-lamp' }).scene;

  // Standalone lamp move in Portrait settles 'lamp'.
  const standaloneDrag = {
    target: 'lamp',
    edit: {
      type: 'SetSceneLight' as const,
      lightKind: 'lamp' as const,
      light: {
        element: { kind: 'light' as const, id: 'lamp', name: 'Lamp', tint: '#ffb254', reach: 100, height: 20 },
        landscape: { position: { x: 50, y: 50 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
        portrait: { position: { x: 80, y: 90 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
      },
    },
  };
  assert.equal(settledSuggestedTarget(withLamp, 'portrait', standaloneDrag), 'lamp');

  // Height-only ring drag (same position) does not falsely settle 'lamp'.
  const heightOnlyDrag = {
    target: 'lamp',
    edit: {
      type: 'SetSceneLight' as const,
      lightKind: 'lamp' as const,
      light: {
        element: { kind: 'light' as const, id: 'lamp', name: 'Lamp', tint: '#ffb254', reach: 100, height: 35 },
        landscape: { position: { x: 50, y: 50 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
        portrait: { position: { x: 60, y: 60 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
      },
    },
  };
  assert.equal(settledSuggestedTarget(withLamp, 'portrait', heightOnlyDrag), undefined);

  // Carrier drag (actual carrier position change) settles the carrier prop ID.
  const carrierDrag = {
    target: 'lamp',
    edit: {
      type: 'SetSceneLight' as const,
      lightKind: 'lamp' as const,
      light: {
        element: { kind: 'light' as const, id: 'lamp', name: 'Lamp', tint: '#ffb254', reach: 100, height: 25 },
        landscape: { position: { x: 50, y: 50 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
        portrait: { position: { x: 60, y: 60 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
      },
      carrier: { id: 'host', position: { x: 200, y: 300 }, layout: 'portrait' as const },
    },
  };
  assert.equal(settledSuggestedTarget(withLamp, 'portrait', carrierDrag), 'host');

  // Tying a standalone lamp (picture shadows: parent changes, local coordinates recalculated) does NOT clear Suggested.
  const tiePictureShadow = {
    target: 'lamp',
    edit: {
      type: 'SetSceneLight' as const,
      lightKind: 'lamp' as const,
      light: {
        element: { kind: 'light' as const, id: 'lamp', name: 'Lamp', tint: '#ffb254', reach: 100, height: 20 },
        parent: 'host',
        landscape: { position: { x: -10, y: -20 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
        portrait: { position: { x: -5, y: -15 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
      },
    },
  };
  assert.equal(settledSuggestedTarget(withLamp, 'portrait', tiePictureShadow), undefined);

  // Tying a standalone lamp (light-generated shadows: carrier passed with unchanged position) does NOT clear Suggested.
  const hostPos = withLamp.layouts.portrait!.placements.host!.position;
  const tieGeneratedShadow = {
    target: 'lamp',
    edit: {
      type: 'SetSceneLight' as const,
      lightKind: 'lamp' as const,
      light: {
        element: { kind: 'light' as const, id: 'lamp', name: 'Lamp', tint: '#ffb254', reach: 100, height: 20 },
        parent: 'host',
        landscape: { position: { x: -10, y: -20 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
        portrait: { position: { x: -5, y: -15 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
      },
      carrier: { id: 'host', position: { ...hostPos }, layout: 'portrait' as const },
    },
  };
  assert.equal(settledSuggestedTarget(withLamp, 'portrait', tieGeneratedShadow), undefined);

  // Untying a tied lamp does NOT clear Suggested on lamp or carrier.
  const realTie = tieSceneLight(withLamp, 'lamp', 'host');
  assert.equal(realTie.ok, true);
  if (!realTie.ok) return;
  const tiedLampScene = applyEdit(withLamp, {
    commandId: 'tie-lamp',
    expectedRevision: withLamp.revisionId,
    target: 'lamp',
    edit: realTie.edit,
  }, { actor: 'artist', revisionId: 'rev-tied' }).scene;
  const realUntie = tieSceneLight(tiedLampScene, 'lamp', undefined);
  assert.equal(realUntie.ok, true);
  if (!realUntie.ok) return;
  assert.equal(settledSuggestedTarget(tiedLampScene, 'portrait', { target: 'lamp', edit: realUntie.edit }), undefined);
});
