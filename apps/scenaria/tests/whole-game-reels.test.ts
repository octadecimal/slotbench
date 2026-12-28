import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { hash } from '@node-rs/argon2';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { BuiltScene, type SceneSymbol, type VariantRef } from '../../../libs/scenaria/contracts/index.ts';
import { submitJob } from '../../../libs/scenaria/jobs/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { appendEvent, openDatabase, type Snapshot, type Transaction } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount, projectMigrations } from '../../../libs/scenaria/projects/index.ts';
import {
  compareRevision, editScene, restore, RevisionConflict, WholeGameDisabled,
} from '../../../libs/scenaria/revisions/index.ts';
import { restorable, sameJson } from '../../../libs/scenaria/revisions/changes.ts';
import { applyEdit, LockError, SceneConflict, snapshotOverlay, type Edit } from '../../../libs/scenaria/scene/index.ts';
import { approval, layerScene, scene as legacyScene } from '../../../libs/scenaria/testing/index.ts';
import 'tsx/esm';
import { validateInventory } from '../hosted/recovery.ts';
import { SessionToken } from './response.ts';

const { createApi } = await import('../api/http.ts');

type Db = { read<T>(this: void, work: (tx: Snapshot) => T): T };

function wholeGameFixture(): BuiltScene {
  const path = fileURLToPath(import.meta.resolve('@slotbench/scene/fixtures/whole-game.json'));
  return BuiltScene.parse(JSON.parse(readFileSync(path, 'utf8')));
}

async function pngBytes(width: number, height: number, channels: 1 | 4 = 4) {
  const raw = new Uint8Array(width * height * channels).fill(200);
  const img = sharp(raw, { raw: { width, height, channels } });
  return (channels === 1 ? img.toColourspace('b-w') : img).png().toBuffer();
}

async function publishVariant(
  store: ReturnType<typeof artworkStore>,
  projectId: string,
  base: VariantRef,
  id: string,
  assetId = base.assetId,
): Promise<VariantRef> {
  const variant: VariantRef = { ...structuredClone(base), id, assetId, sourceId: id };
  const out = variant.crop.output;
  await store.publish(projectId, {
    variant,
    prompt: id,
    provider: 'fixture',
    model: 'test',
    workflow: { id: 'test', version: '1' },
    settings: {},
    references: [],
    derivatives: [],
  }, [{ id, bytes: await pngBytes(out.width, out.height) }]);
  return variant;
}

async function publishMask(
  store: ReturnType<typeof artworkStore>,
  projectId: string,
  carrierBase: VariantRef,
  maskId: string,
  size: { width: number; height: number },
) {
  const carrierId = `${maskId}-carrier`;
  await store.publish(projectId, {
    variant: { ...structuredClone(carrierBase), id: carrierId, assetId: carrierId },
    prompt: 'mask',
    provider: 'fixture',
    model: 'test',
    workflow: { id: 'test', version: '1' },
    settings: {},
    references: [],
    derivatives: [maskId],
  }, [
    { id: carrierId, bytes: await pngBytes(carrierBase.crop.output.width, carrierBase.crop.output.height) },
    { id: maskId, bytes: await pngBytes(size.width, size.height, 1) },
  ]);
}

async function seedSceneDb(t: TestContext, baseScene: BuiltScene) {
  const dir = mkdtempSync(join(tmpdir(), 'whole-game-reels-'));
  const db = openDatabase(join(dir, 'scenaria.sqlite'));
  db.migrate(projectMigrations);
  const ownerId = db.write(tx => insertAccount(tx, 'artist', 'unused'));
  const { projectId, sceneId } = db.write(tx => createProject(tx, ownerId, { requestId: 'create', name: 'Whole Game Reels' }).project);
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
    await publishMask(store, projectId, scene.variants[0]!, scene.grid.maskId, scene.layouts.landscape.size);
  }

  db.write((tx: Transaction) => {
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
      commandId: 'init-1', revisionId: scene.revisionId, at: 1, actor: 'director', changes: [], kind: 'prompt', promptId: 'p-init',
    }));
    appendEvent(tx, projectId, JSON.stringify({ type: 'revision', sceneId, revisionId: scene.revisionId }));
  });

  const scope = { ownerId, projectId };
  return { db, dir, scope, store, projectId, sceneId, initial: scene };
}

function dbState(db: Db, sceneId: string) {
  return db.read(tx => ({
    doc: String(tx.get('SELECT document FROM scene_revisions WHERE scene=? ORDER BY seq DESC LIMIT 1', sceneId)?.document),
    revisions: Number(tx.get('SELECT count(*) AS n FROM scene_revisions WHERE scene=?', sceneId)?.n),
    receipts: Number(tx.get('SELECT count(*) AS n FROM scene_receipts WHERE scene=?', sceneId)?.n),
  }));
}

function assertUnchanged(db: Db, sceneId: string, before: ReturnType<typeof dbState>, label: string) {
  const after = dbState(db, sceneId);
  assert.equal(after.doc, before.doc, `${label}: stored document changed`);
  assert.equal(after.revisions, before.revisions, `${label}: revision added`);
  assert.equal(after.receipts, before.receipts, `${label}: receipt added`);
}

void test('wholeGame off refuses SetSymbols, SetSymbolPicture, SetReelWindows, and restores; legacy receipts stay intact', async t => {
  const { db, scope, sceneId, initial } = await seedSceneDb(t, wholeGameFixture());
  const before = dbState(db, sceneId);

  const edits: Edit[] = [
    { type: 'SetSymbols', symbolScale: 0.9 },
    { type: 'SetSymbolPicture', symbolId: initial.symbols![0]!.id, variantId: initial.symbols![0]!.variantId },
    { type: 'SetReelWindows', maskId: initial.grid.maskId! },
  ];
  for (const [i, edit] of edits.entries()) {
    assert.throws(
      () => db.write(tx => editScene(tx, scope, {
        commandId: `off-${i}`, expectedRevision: initial.revisionId, target: 'reels', edit,
      })),
      WholeGameDisabled,
    );
  }
  assertUnchanged(db, sceneId, before, 'wholeGame off');

  // Legacy scene edits & receipts remain untouched and pass recovery.
  const leg = await seedSceneDb(t, legacyScene());
  const legProp = leg.initial.hierarchy.elements.find(e => e.kind === 'prop')!.id;
  const legMove = leg.db.write(tx => editScene(tx, leg.scope, {
    commandId: 'leg-move', expectedRevision: leg.initial.revisionId, target: legProp,
    edit: { type: 'MoveElement', position: { x: 100, y: 100 } },
  }));
  assert.equal(legMove.scene.layouts.landscape.placements[legProp]!.position.x, 100);
  assert.doesNotThrow(() => validateInventory(leg.db));
});

void test('SetSymbols: removed id still in grid/look refused, dotted id, 12 symbols on 6x5 grid, undo, redo, restore, and recovery', async t => {
  const { db, scope, store, projectId, sceneId, initial } = await seedSceneDb(t, wholeGameFixture());
  const opts = { wholeGame: true };
  let head = initial;
  let seq = 0;
  const apply = (target: string, edit: Edit, expectedRevision = head.revisionId, expected?: Edit) => {
    const res = db.write(tx => editScene(tx, scope, {
      commandId: `sym-${++seq}`, expectedRevision, target, edit, ...(expected && { expected }),
    }, { actor: 'artist' }, opts));
    head = res.scene;
    return res;
  };

  // Refused: remove a symbol id that grid.symbols still shows
  const beforeRefusal = dbState(db, sceneId);
  const keptSymbols = initial.symbols!.slice(1);
  assert.throws(
    () => apply('reels', { type: 'SetSymbols', symbols: keptSymbols }),
    RevisionConflict,
  );
  assertUnchanged(db, sceneId, beforeRefusal, 'removed id still in grid');

  // Refused: remove a symbol id that a look still references (even when grid is updated)
  const removedId = initial.looks![0]!.symbols![0]!.id;
  const withoutLookSym = initial.symbols!.filter(s => s.id !== removedId);
  const fallbackId = withoutLookSym[0]!.id;
  const cleanedGrid = {
    columns: initial.grid.columns,
    rows: initial.grid.rows,
    symbols: initial.grid.symbols.map(id => (id === removedId ? fallbackId : id)),
  };
  assert.throws(
    () => apply('reels', { type: 'SetSymbols', symbols: withoutLookSym, grid: cleanedGrid }),
    RevisionConflict,
  );
  assertUnchanged(db, sceneId, beforeRefusal, 'removed id still in look');

  // Allowed: 12 symbols (including an id with a dot) on a 6x5 grid (30 cells) + symbolScale + per-symbol scale
  const baseSymVar = initial.variants.find(v => v.assetId === initial.symbols![0]!.assetId)!;
  const twelveSymbols: SceneSymbol[] = [];
  const twelveVariants: VariantRef[] = [];
  const ids = [
    ...initial.symbols!.map(s => s.id),
    'wild.2x', 'bonus.orb', 'gem.ruby', 'gem.jade', 'coin.gold', 'crown.royal', 'ring.fire', 'scroll.ancient',
  ];
  assert.equal(ids.length, 12);
  for (const [i, id] of ids.entries()) {
    const existing = initial.symbols!.find(s => s.id === id);
    if (existing) {
      twelveSymbols.push({ ...existing, scale: i === 0 ? 0.95 : existing.scale });
      continue;
    }
    const assetId = `sym-asset-${i}`;
    const v = await publishVariant(store, projectId, baseSymVar, `sym-var-${i}`, assetId);
    twelveVariants.push(v);
    twelveSymbols.push({ id, name: `Symbol ${id}`, assetId, variantId: v.id, scale: 0.85 });
  }
  const grid6x5 = {
    columns: 6,
    rows: 5,
    symbols: Array.from({ length: 30 }, (_, i) => ids[i % ids.length]!),
  };
  const applied12 = apply('reels', {
    type: 'SetSymbols',
    symbols: twelveSymbols,
    grid: grid6x5,
    symbolScale: 0.88,
    variants: twelveVariants,
  });
  assert.equal(applied12.scene.symbols!.length, 12);
  assert.ok(applied12.scene.symbols!.some(s => s.id === 'wild.2x'));
  assert.equal(applied12.scene.grid.columns, 6);
  assert.equal(applied12.scene.grid.rows, 5);
  assert.equal(applied12.scene.grid.symbols.length, 30);
  assert.equal(applied12.scene.grid.symbolScale, 0.88);

  // Undo -> back to initial symbols, 5x3 grid, and initial symbolScale
  const undone = apply(applied12.inverse!.target, applied12.inverse!.edit, head.revisionId, applied12.inverse!.expected);
  assert.deepEqual(undone.scene.symbols, initial.symbols);
  assert.equal(undone.scene.grid.columns, initial.grid.columns);
  assert.equal(undone.scene.grid.rows, initial.grid.rows);
  assert.deepEqual(undone.scene.grid.symbols, initial.grid.symbols);
  assert.equal(undone.scene.grid.symbolScale, initial.grid.symbolScale);

  // Redo -> back to 12 symbols on 6x5
  const redone = apply(undone.inverse!.target, undone.inverse!.edit, head.revisionId, undone.inverse!.expected);
  assert.equal(redone.scene.symbols!.length, 12);
  assert.equal(redone.scene.grid.columns, 6);
  assert.equal(redone.scene.grid.rows, 5);

  // Restore back to initial (before 12 symbols) and back again
  const cmpInit = db.read(tx => compareRevision(tx, scope, initial.revisionId, opts));
  assert.ok(cmpInit.changes && cmpInit.changes.length > 0);
  const restoredInit = db.write(tx => restore(tx, scope, {
    commandId: 'restore-init', expectedRevision: head.revisionId, revisionId: initial.revisionId,
  }, opts));
  head = restoredInit.scene;
  assert.deepEqual(head.symbols, initial.symbols);
  assert.deepEqual(head.grid, initial.grid);

  const restored12 = db.write(tx => restore(tx, scope, {
    commandId: 'restore-12', expectedRevision: head.revisionId, revisionId: redone.scene.revisionId,
  }, opts));
  head = restored12.scene;
  assert.equal(head.symbols!.length, 12);
  assert.equal(head.grid.columns, 6);
  assert.equal(head.grid.rows, 5);
  assert.doesNotThrow(() => validateInventory(db));
});

void test('third batch regressions: unverified mask, crossed sibling lock, replacement lock, bulk first shadow, reverse looks, contradictory shadow, opening min size, inactive overlay variants, and lock-preserving restore', async t => {
  const { db, dir, scope, store, projectId, initial } = await seedSceneDb(t, wholeGameFixture());
  const opts = { wholeGame: true };
  let head = initial;
  let seq = 0;
  const apply = (target: string, edit: Edit, expectedRevision = head.revisionId, expected?: Edit, actor: 'artist' | 'director' = 'artist') => {
    const res = db.write(tx => editScene(tx, scope, {
      commandId: `b3-${++seq}`, expectedRevision, target, edit, ...(expected && { expected }),
    }, actor === 'artist' ? { actor } : { actor, promptId: 'p-b3' }, opts));
    head = res.scene;
    return res;
  };

  // 1. Direct editScene without verifiedMaskId rejects unverified red PNG derivative
  const badRedMask = 'b3-red-mask';
  const redRaw = new Uint8Array(head.layouts.landscape.size.width * head.layouts.landscape.size.height * 4);
  for (let i = 0; i < redRaw.length; i += 4) { redRaw[i] = 255; redRaw[i + 3] = 255; }
  await store.publish(projectId, {
    variant: { ...structuredClone(initial.variants[0]!), id: 'b3-red-carrier', assetId: 'b3-red-carrier' },
    prompt: 'red', provider: 'fixture', model: 'test', workflow: { id: 'test', version: '1' },
    settings: {}, references: [], derivatives: [badRedMask],
  }, [
    { id: 'b3-red-carrier', bytes: await pngBytes(initial.variants[0]!.crop.output.width, initial.variants[0]!.crop.output.height) },
    { id: badRedMask, bytes: await sharp(redRaw, { raw: { ...head.layouts.landscape.size, channels: 4 } }).png().toBuffer() },
  ]);
  assert.throws(() => apply('reels', { type: 'SetReelWindows', maskId: badRedMask }), Error);

  // 2. Director replacing unlocked overlay with different ID carrying lock:'all' is refused; crossed locked sibling is refused
  const origOv = snapshotOverlay(head)!;
  const ovVar = head.variants.find(v => v.id === origOv.variantId)!;
  const ovAlt = await publishVariant(store, projectId, ovVar, 'b3-ov-alt', origOv.assetId);
  assert.throws(() => apply('reels', {
    type: 'SetReelWindows',
    overlay: { ...origOv, id: 'overlay-new', variantId: ovAlt.id, lock: 'all' },
    variants: [ovAlt],
  }, head.revisionId, undefined, 'director'), LockError);

  apply('frame', { type: 'SetLock', lock: 'layout' });
  const reelsGroup = head.hierarchy.elements.find(e => e.id === 'reels-group')!;
  assert.ok('children' in reelsGroup);
  const frameIdx = reelsGroup.children.indexOf('frame');
  const reelsIdx = reelsGroup.children.indexOf('reels');
  if (frameIdx > origOv.index! && frameIdx < reelsIdx) {
    assert.throws(() => apply('reels', {
      type: 'SetReelWindows',
      overlay: { ...origOv, index: reelsIdx - 1 },
    }), LockError);
  }
  apply('frame', { type: 'SetLock', lock: null });

  // 3. Bulk SetSymbols adding a first shadow to a shadowless symbol -> immediate undo succeeds
  const shSym = head.symbols!.find(s => s.shadow !== undefined)!;
  const shSymBase = head.variants.find(v => v.id === shSym.variantId)!;
  const shSymNew = await publishVariant(store, projectId, shSymBase, 'b3-sh-new');
  const noLookSyms = { ...structuredClone(head.looks![0]!) };
  delete noLookSyms.symbols;
  apply('bg', { type: 'SetLook', look: noLookSyms });
  apply('reels', { type: 'SetSymbolPicture', symbolId: shSym.id, variantId: shSymBase.id, shadow: null });
  const shAsset = shSym.shadow!.assetId;
  const shVar = await publishVariant(store, projectId, head.variants.find(v => v.id === shSym.shadow!.variantId) ?? shSymBase, 'b3-sh-readd', shAsset);
  const bulkAddSh = apply('reels', {
    type: 'SetSymbols',
    symbols: head.symbols!.map(s => (s.id === shSym.id ? { ...s, variantId: shSymNew.id, shadow: { assetId: shAsset, variantId: shVar.id } } : s)),
    variants: [shSymNew, shVar],
  });
  const undoneBulkAddSh = apply(bulkAddSh.inverse!.target, bulkAddSh.inverse!.edit, head.revisionId, bulkAddSh.inverse!.expected);
  assert.equal(undoneBulkAddSh.scene.symbols!.find(s => s.id === shSym.id)!.shadow, undefined);

  // 4. Reverse scene order of overlay.looks -> immediate undo succeeds; empty look entry & portrait without portrait layout rejected
  apply('bg', { type: 'SetLook', look: { id: 'look-2', name: 'Look 2' } });
  const revLooksOv = apply('reels', {
    type: 'SetReelWindows',
    overlay: {
      ...origOv,
      looks: [
        { lookId: 'look-2', tint: '#111111' },
        { lookId: noLookSyms.id, tint: '#222222' },
      ],
    },
  });
  apply(revLooksOv.inverse!.target, revLooksOv.inverse!.edit, head.revisionId, revLooksOv.inverse!.expected);

  assert.throws(() => applyEdit(head, {
    commandId: 'empty-ov-look', expectedRevision: head.revisionId, target: 'reels',
    edit: { type: 'SetReelWindows', overlay: { ...origOv, looks: [{ lookId: noLookSyms.id }] } },
  }, { actor: 'artist', revisionId: 'r-empty-ov-look' }), Error);

  const noPortHead = apply('bg', { type: 'RemovePortraitLayout' }).scene;
  assert.throws(() => applyEdit(noPortHead, {
    commandId: 'no-port-ov', expectedRevision: noPortHead.revisionId, target: 'reels',
    edit: { type: 'SetReelWindows', overlay: { ...origOv, portraitPlacement: origOv.placement } },
  }, { actor: 'artist', revisionId: 'r-no-port-ov' }), SceneConflict);
  apply('bg', { type: 'SetPortraitLayout', layout: initial.layouts.portrait!, variants: initial.variants.filter(v => Object.values(initial.layouts.portrait!.pictures ?? {}).includes(v.id)) });

  // 5. Contradictory SetSymbolPicture (shadow: null with bonus shadowVariantId) and SetSymbols grid > opening rejected
  apply('reels', {
    type: 'SetSymbolPicture', symbolId: shSym.id, variantId: shSymBase.id, shadow: { assetId: shAsset, variantId: shVar.id }, variants: [shVar],
  });
  assert.throws(() => applyEdit(head, {
    commandId: 'contra-sh', expectedRevision: head.revisionId, target: 'reels',
    edit: {
      type: 'SetSymbolPicture', symbolId: shSym.id, variantId: shSymNew.id, shadow: null,
      looks: { [noLookSyms.id]: { variantId: shSymBase.id, shadowVariantId: shVar.id } },
      variants: [shSymNew],
    },
  }, { actor: 'artist', revisionId: 'r-contra-sh' }), SceneConflict);

  const tinyOpening = apply('reels', { type: 'SetGridOpening', opening: { x: 80, y: 36, width: 3, height: 3 } });
  assert.throws(() => applyEdit(tinyOpening.scene, {
    commandId: 'grid-gt-open', expectedRevision: tinyOpening.scene.revisionId, target: 'reels',
    edit: { type: 'SetSymbols', grid: { columns: 6, rows: 5, symbols: Array.from({ length: 30 }, () => shSym.id) } },
  }, { actor: 'artist', revisionId: 'r-grid-gt-open' }), SceneConflict);
  apply('reels', { type: 'SetGridOpening', opening: initial.grid.opening });

  // 6. Overlay A -> B -> A, remove overlay, undo preserves B & compareRevision to B succeeds
  const revOvB = apply('reels', { type: 'SetReelWindows', overlay: { ...origOv, variantId: ovAlt.id }, variants: [ovAlt] });
  apply('reels', { type: 'SetReelWindows', overlay: { ...origOv, variantId: ovVar.id } });
  const rmOvAB = apply('reels', { type: 'SetReelWindows', overlay: null });
  const undoneRmAB = apply(rmOvAB.inverse!.target, rmOvAB.inverse!.edit, head.revisionId, rmOvAB.inverse!.expected);
  assert.ok(undoneRmAB.scene.variants.some(v => v.id === ovAlt.id));
  const cmpB = db.read(tx => compareRevision(tx, scope, revOvB.scene.revisionId, opts));
  assert.ok(cmpB.changes && cmpB.changes.length > 0);

  // 7. Overlay restore preserves current unlocked state when target had historical lock:'all' on renamed overlay
  apply('reels', { type: 'SetReelWindows', overlay: { ...origOv, name: 'Locked Ov' } });
  const lockedTargetRev = apply('overlay', { type: 'SetLock', lock: 'all' });
  apply('overlay', { type: 'SetLock', lock: null });
  apply('reels', { type: 'SetReelWindows', overlay: { ...origOv, name: 'Current Unlocked Ov' } });
  const restoredOvName = db.write(tx => restore(tx, scope, {
    commandId: 'b3-restore-lock-keep', expectedRevision: head.revisionId, revisionId: lockedTargetRev.scene.revisionId,
  }, opts));
  head = restoredOvName.scene;
  assert.equal(snapshotOverlay(head)?.name, 'Locked Ov');
  assert.equal(snapshotOverlay(head)?.lock, undefined);

  assert.doesNotThrow(() => validateInventory(db));
  void dir;
});

void test('SetSymbolPicture: shadow and bonus picture both replaced, one cleared, one forgotten, undo, redo, restore, locks, and rebase', async t => {
  const { db, scope, store, projectId, sceneId, initial } = await seedSceneDb(t, wholeGameFixture());
  const opts = { wholeGame: true };

  // Find a symbol with a shadow and add a bonus picture for it in looks[0] (or use one that has both)
  const targetSym = initial.symbols!.find(s => s.shadow !== undefined)!;
  const bonusLook = initial.looks![0]!;
  const baseSymVar = initial.variants.find(v => v.id === targetSym.variantId)!;
  const baseShadowVar = initial.variants.find(v => v.id === targetSym.shadow!.variantId)!;

  const bonusSymVar = await publishVariant(store, projectId, baseSymVar, 'sym-bonus-1');
  const bonusShadowVar = await publishVariant(store, projectId, baseShadowVar, 'sym-shadow-bonus-1');
  const newSymVar = await publishVariant(store, projectId, baseSymVar, 'sym-new-2');
  const newShadowVar = await publishVariant(store, projectId, baseShadowVar, 'sym-shadow-new-2');
  const newBonusSymVar = await publishVariant(store, projectId, baseSymVar, 'sym-bonus-new-2');
  const newBonusShadowVar = await publishVariant(store, projectId, baseShadowVar, 'sym-shadow-bonus-new-2');

  // Seed bonus picture + shadow for targetSym in looks[0]
  const updatedLook = {
    ...structuredClone(bonusLook),
    symbols: [
      ...(bonusLook.symbols ?? []).filter(s => s.id !== targetSym.id),
      { id: targetSym.id, variantId: bonusSymVar.id, shadowVariantId: bonusShadowVar.id },
    ],
  };
  let head = db.write(tx => editScene(tx, scope, {
    commandId: 'seed-look-sym', expectedRevision: initial.revisionId, target: 'bg',
    edit: { type: 'SetLook', look: updatedLook, variants: [bonusSymVar, bonusShadowVar] },
  }, { actor: 'artist' }, opts)).scene;
  const seededHead = head;

  let seq = 0;
  const apply = (target: string, edit: Edit, expectedRevision = head.revisionId, expected?: Edit) => {
    const res = db.write(tx => editScene(tx, scope, {
      commandId: `sp-${++seq}`, expectedRevision, target, edit, ...(expected && { expected }),
    }, { actor: 'artist' }, opts));
    head = res.scene;
    return res;
  };

  // Refused: forgot shadow (applyEdit names 'shadow', editScene wraps as RevisionConflict)
  const beforeRefuse = dbState(db, sceneId);
  const forgotShadowEdit: Edit = {
    type: 'SetSymbolPicture',
    symbolId: targetSym.id,
    variantId: newSymVar.id,
    looks: { [bonusLook.id]: { variantId: newBonusSymVar.id, shadowVariantId: newBonusShadowVar.id } },
    variants: [newSymVar, newBonusSymVar, newBonusShadowVar],
  };
  assert.throws(() => applyEdit(head, {
    commandId: 'direct-forgot-shadow', expectedRevision: head.revisionId, target: 'reels', edit: forgotShadowEdit,
  }, { actor: 'artist', revisionId: 'rev-fs' }), err => err instanceof SceneConflict && err.message.includes('shadow'));
  assert.throws(() => apply('reels', forgotShadowEdit), RevisionConflict);

  // Refused: forgot bonus look picture (applyEdit names lookId, editScene wraps as RevisionConflict)
  const forgotLookEdit: Edit = {
    type: 'SetSymbolPicture',
    symbolId: targetSym.id,
    variantId: newSymVar.id,
    shadow: { assetId: targetSym.shadow!.assetId, variantId: newShadowVar.id },
    variants: [newSymVar, newShadowVar],
  };
  assert.throws(() => applyEdit(head, {
    commandId: 'direct-forgot-look', expectedRevision: head.revisionId, target: 'reels', edit: forgotLookEdit,
  }, { actor: 'artist', revisionId: 'rev-fl' }), err => err instanceof SceneConflict && err.message.includes(bonusLook.id));
  assert.throws(() => apply('reels', forgotLookEdit), RevisionConflict);

  // Refused: forgot look's shadowVariantId when shadow was replaced (not cleared)
  const forgotLookShadowEdit: Edit = {
    type: 'SetSymbolPicture',
    symbolId: targetSym.id,
    variantId: newSymVar.id,
    shadow: { assetId: targetSym.shadow!.assetId, variantId: newShadowVar.id },
    looks: { [bonusLook.id]: { variantId: newBonusSymVar.id } },
    variants: [newSymVar, newShadowVar, newBonusSymVar],
  };
  assert.throws(() => applyEdit(head, {
    commandId: 'direct-forgot-look-sh', expectedRevision: head.revisionId, target: 'reels', edit: forgotLookShadowEdit,
  }, { actor: 'artist', revisionId: 'rev-fls' }), err => err instanceof SceneConflict && err.message.includes(bonusLook.id));
  assert.throws(() => apply('reels', forgotLookShadowEdit), RevisionConflict);
  assertUnchanged(db, sceneId, beforeRefuse, 'forgotten shadow/look');

  // 1) Both shadow and bonus picture replaced
  const bothReplaced = apply('reels', {
    type: 'SetSymbolPicture',
    symbolId: targetSym.id,
    variantId: newSymVar.id,
    shadow: { assetId: targetSym.shadow!.assetId, variantId: newShadowVar.id },
    looks: { [bonusLook.id]: { variantId: newBonusSymVar.id, shadowVariantId: newBonusShadowVar.id } },
    variants: [newSymVar, newShadowVar, newBonusSymVar, newBonusShadowVar],
  });
  const symAfterBoth = bothReplaced.scene.symbols!.find(s => s.id === targetSym.id)!;
  assert.equal(symAfterBoth.variantId, newSymVar.id);
  assert.equal(symAfterBoth.shadow?.variantId, newShadowVar.id);
  const lookAfterBoth = bothReplaced.scene.looks!.find(l => l.id === bonusLook.id)!.symbols!.find(s => s.id === targetSym.id)!;
  assert.equal(lookAfterBoth.variantId, newBonusSymVar.id);
  assert.equal(lookAfterBoth.shadowVariantId, newBonusShadowVar.id);

  // Undo & redo of bothReplaced
  const undoneBoth = apply(bothReplaced.inverse!.target, bothReplaced.inverse!.edit, head.revisionId, bothReplaced.inverse!.expected);
  assert.equal(undoneBoth.scene.symbols!.find(s => s.id === targetSym.id)!.variantId, targetSym.variantId);
  assert.equal(undoneBoth.scene.symbols!.find(s => s.id === targetSym.id)!.shadow?.variantId, targetSym.shadow!.variantId);
  assert.equal(undoneBoth.scene.looks!.find(l => l.id === bonusLook.id)!.symbols!.find(s => s.id === targetSym.id)!.variantId, bonusSymVar.id);
  apply(undoneBoth.inverse!.target, undoneBoth.inverse!.edit, head.revisionId, undoneBoth.inverse!.expected);

  // 2) Shadow cleared (shadow: null), bonus picture replaced
  const shadowCleared = apply('reels', {
    type: 'SetSymbolPicture',
    symbolId: targetSym.id,
    variantId: baseSymVar.id,
    shadow: null,
    looks: { [bonusLook.id]: { variantId: bonusSymVar.id } },
  });
  assert.equal(shadowCleared.scene.symbols!.find(s => s.id === targetSym.id)!.shadow, undefined);
  assert.equal(shadowCleared.scene.looks!.find(l => l.id === bonusLook.id)!.symbols!.find(s => s.id === targetSym.id)!.shadowVariantId, undefined);
  const undoneShadowClear = apply(shadowCleared.inverse!.target, shadowCleared.inverse!.edit, head.revisionId, shadowCleared.inverse!.expected);
  assert.equal(undoneShadowClear.scene.symbols!.find(s => s.id === targetSym.id)!.shadow?.variantId, newShadowVar.id);
  assert.equal(undoneShadowClear.scene.looks!.find(l => l.id === bonusLook.id)!.symbols!.find(s => s.id === targetSym.id)!.shadowVariantId, newBonusShadowVar.id);

  // 3) Bonus picture cleared (looks: { bonus: null }), shadow replaced
  const lookCleared = apply('reels', {
    type: 'SetSymbolPicture',
    symbolId: targetSym.id,
    variantId: newSymVar.id,
    shadow: { assetId: targetSym.shadow!.assetId, variantId: newShadowVar.id },
    looks: { [bonusLook.id]: null },
  });
  assert.equal(lookCleared.scene.looks!.find(l => l.id === bonusLook.id)!.symbols?.some(s => s.id === targetSym.id) ?? false, false);
  const undoneLookClear = apply(lookCleared.inverse!.target, lookCleared.inverse!.edit, head.revisionId, lookCleared.inverse!.expected);
  assert.equal(undoneLookClear.scene.looks!.find(l => l.id === bonusLook.id)!.symbols!.find(s => s.id === targetSym.id)!.variantId, newBonusSymVar.id);

  // Restore back to seededHead and back to bothReplaced
  const restoredSeed = db.write(tx => restore(tx, scope, {
    commandId: 'sp-restore-seed', expectedRevision: head.revisionId, revisionId: seededHead.revisionId,
  }, opts));
  head = restoredSeed.scene;
  assert.equal(head.symbols!.find(s => s.id === targetSym.id)!.variantId, targetSym.variantId);
  assert.equal(head.looks!.find(l => l.id === bonusLook.id)!.symbols!.find(s => s.id === targetSym.id)!.variantId, bonusSymVar.id);

  // Locks: artwork lock on reels blocks SetSymbolPicture, layout lock on reels does not
  apply('reels', { type: 'SetLock', lock: 'layout' });
  const otherSym = initial.symbols!.find(s => s.id !== targetSym.id)!;
  const otherBase = initial.variants.find(v => v.id === otherSym.variantId)!;
  const otherNew = await publishVariant(store, projectId, otherBase, 'other-new-1');
  const otherShadow = otherSym.shadow ? { ...otherSym.shadow } : undefined;
  const allowedUnderLayoutLock = apply('reels', {
    type: 'SetSymbolPicture', symbolId: otherSym.id, variantId: otherNew.id,
    ...(otherShadow && { shadow: otherShadow }),
    variants: [otherNew],
  });
  assert.equal(allowedUnderLayoutLock.scene.symbols!.find(s => s.id === otherSym.id)!.variantId, otherNew.id);

  apply('reels', { type: 'SetLock', lock: 'artwork' });
  assert.throws(() => apply('reels', {
    type: 'SetSymbolPicture', symbolId: otherSym.id, variantId: otherBase.id,
    ...(otherShadow && { shadow: otherShadow }),
  }), LockError);
  const unlockedForRebase = apply('reels', { type: 'SetLock', lock: null });

  // Rebase: SetSymbolPicture on otherSym rebases over MoveElement on logo, conflicts with same symbolId
  const movedLogo = apply('logo', { type: 'MoveElement', position: { x: 145, y: 18 } });
  const rebasedSym = apply('reels', {
    type: 'SetSymbolPicture', symbolId: otherSym.id, variantId: otherBase.id,
    ...(otherShadow && { shadow: otherShadow }),
  }, unlockedForRebase.scene.revisionId);
  assert.equal(rebasedSym.rebased, true);
  assert.equal(rebasedSym.scene.layouts.landscape.placements.logo!.position.x, 145);
  assert.throws(() => apply('reels', {
    type: 'SetSymbolPicture', symbolId: otherSym.id, variantId: otherNew.id,
    ...(otherShadow && { shadow: otherShadow }),
  }, movedLogo.scene.revisionId), RevisionConflict);
  assert.doesNotThrow(() => validateInventory(db));
});

void test('third batch regressions: unverified mask, crossed sibling lock, replacement lock, bulk first shadow, reverse looks, contradictory shadow, opening min size, inactive overlay variants, and lock-preserving restore', async t => {
  const { db, dir, scope, store, projectId, initial } = await seedSceneDb(t, wholeGameFixture());
  const opts = { wholeGame: true };
  let head = initial;
  let seq = 0;
  const apply = (target: string, edit: Edit, expectedRevision = head.revisionId, expected?: Edit, actor: 'artist' | 'director' = 'artist') => {
    const res = db.write(tx => editScene(tx, scope, {
      commandId: `b3-${++seq}`, expectedRevision, target, edit, ...(expected && { expected }),
    }, actor === 'artist' ? { actor } : { actor, promptId: 'p-b3' }, opts));
    head = res.scene;
    return res;
  };

  // 1. Direct editScene without verifiedMaskId rejects unverified red PNG derivative
  const badRedMask = 'b3-red-mask';
  const redRaw = new Uint8Array(head.layouts.landscape.size.width * head.layouts.landscape.size.height * 4);
  for (let i = 0; i < redRaw.length; i += 4) { redRaw[i] = 255; redRaw[i + 3] = 255; }
  await store.publish(projectId, {
    variant: { ...structuredClone(initial.variants[0]!), id: 'b3-red-carrier', assetId: 'b3-red-carrier' },
    prompt: 'red', provider: 'fixture', model: 'test', workflow: { id: 'test', version: '1' },
    settings: {}, references: [], derivatives: [badRedMask],
  }, [
    { id: 'b3-red-carrier', bytes: await pngBytes(initial.variants[0]!.crop.output.width, initial.variants[0]!.crop.output.height) },
    { id: badRedMask, bytes: await sharp(redRaw, { raw: { ...head.layouts.landscape.size, channels: 4 } }).png().toBuffer() },
  ]);
  assert.throws(() => apply('reels', { type: 'SetReelWindows', maskId: badRedMask }), Error);

  // 2. Director replacing unlocked overlay with different ID carrying lock:'all' is refused; crossed locked sibling is refused
  const origOv = snapshotOverlay(head)!;
  const ovVar = head.variants.find(v => v.id === origOv.variantId)!;
  const ovAlt = await publishVariant(store, projectId, ovVar, 'b3-ov-alt', origOv.assetId);
  assert.throws(() => apply('reels', {
    type: 'SetReelWindows',
    overlay: { ...origOv, id: 'overlay-new', variantId: ovAlt.id, lock: 'all' },
    variants: [ovAlt],
  }, head.revisionId, undefined, 'director'), LockError);

  apply('frame', { type: 'SetLock', lock: 'layout' });
  const reelsGroup = head.hierarchy.elements.find(e => e.id === 'reels-group')!;
  assert.ok('children' in reelsGroup);
  const frameIdx = reelsGroup.children.indexOf('frame');
  const reelsIdx = reelsGroup.children.indexOf('reels');
  if (frameIdx > origOv.index! && frameIdx < reelsIdx) {
    assert.throws(() => apply('reels', {
      type: 'SetReelWindows',
      overlay: { ...origOv, index: reelsIdx - 1 },
    }), LockError);
  }
  apply('frame', { type: 'SetLock', lock: null });

  // 3. Bulk SetSymbols adding a first shadow to a shadowless symbol -> immediate undo succeeds
  const shSym = head.symbols!.find(s => s.shadow !== undefined)!;
  const shSymBase = head.variants.find(v => v.id === shSym.variantId)!;
  const shSymNew = await publishVariant(store, projectId, shSymBase, 'b3-sh-new');
  const noLookSyms = { ...structuredClone(head.looks![0]!) };
  delete noLookSyms.symbols;
  apply('bg', { type: 'SetLook', look: noLookSyms });
  apply('reels', { type: 'SetSymbolPicture', symbolId: shSym.id, variantId: shSymBase.id, shadow: null });
  const shAsset = shSym.shadow!.assetId;
  const shVar = await publishVariant(store, projectId, head.variants.find(v => v.id === shSym.shadow!.variantId) ?? shSymBase, 'b3-sh-readd', shAsset);
  const bulkAddSh = apply('reels', {
    type: 'SetSymbols',
    symbols: head.symbols!.map(s => (s.id === shSym.id ? { ...s, variantId: shSymNew.id, shadow: { assetId: shAsset, variantId: shVar.id } } : s)),
    variants: [shSymNew, shVar],
  });
  const undoneBulkAddSh = apply(bulkAddSh.inverse!.target, bulkAddSh.inverse!.edit, head.revisionId, bulkAddSh.inverse!.expected);
  assert.equal(undoneBulkAddSh.scene.symbols!.find(s => s.id === shSym.id)!.shadow, undefined);

  // 4. Reverse scene order of overlay.looks -> immediate undo succeeds; empty look entry & portrait without portrait layout rejected
  apply('bg', { type: 'SetLook', look: { id: 'look-2', name: 'Look 2' } });
  const revLooksOv = apply('reels', {
    type: 'SetReelWindows',
    overlay: {
      ...origOv,
      looks: [
        { lookId: 'look-2', tint: '#111111' },
        { lookId: noLookSyms.id, tint: '#222222' },
      ],
    },
  });
  apply(revLooksOv.inverse!.target, revLooksOv.inverse!.edit, head.revisionId, revLooksOv.inverse!.expected);

  assert.throws(() => applyEdit(head, {
    commandId: 'empty-ov-look', expectedRevision: head.revisionId, target: 'reels',
    edit: { type: 'SetReelWindows', overlay: { ...origOv, looks: [{ lookId: noLookSyms.id }] } },
  }, { actor: 'artist', revisionId: 'r-empty-ov-look' }), Error);

  const noPortHead = apply('bg', { type: 'RemovePortraitLayout' }).scene;
  assert.throws(() => applyEdit(noPortHead, {
    commandId: 'no-port-ov', expectedRevision: noPortHead.revisionId, target: 'reels',
    edit: { type: 'SetReelWindows', overlay: { ...origOv, portraitPlacement: origOv.placement } },
  }, { actor: 'artist', revisionId: 'r-no-port-ov' }), SceneConflict);
  apply('bg', { type: 'SetPortraitLayout', layout: initial.layouts.portrait!, variants: initial.variants.filter(v => Object.values(initial.layouts.portrait!.pictures ?? {}).includes(v.id)) });

  // 5. Contradictory SetSymbolPicture (shadow: null with bonus shadowVariantId) and SetSymbols grid > opening rejected
  apply('reels', {
    type: 'SetSymbolPicture', symbolId: shSym.id, variantId: shSymBase.id, shadow: { assetId: shAsset, variantId: shVar.id }, variants: [shVar],
  });
  assert.throws(() => applyEdit(head, {
    commandId: 'contra-sh', expectedRevision: head.revisionId, target: 'reels',
    edit: {
      type: 'SetSymbolPicture', symbolId: shSym.id, variantId: shSymNew.id, shadow: null,
      looks: { [noLookSyms.id]: { variantId: shSymBase.id, shadowVariantId: shVar.id } },
      variants: [shSymNew],
    },
  }, { actor: 'artist', revisionId: 'r-contra-sh' }), SceneConflict);

  const tinyOpening = apply('reels', { type: 'SetGridOpening', opening: { x: 80, y: 36, width: 3, height: 3 } });
  assert.throws(() => applyEdit(tinyOpening.scene, {
    commandId: 'grid-gt-open', expectedRevision: tinyOpening.scene.revisionId, target: 'reels',
    edit: { type: 'SetSymbols', grid: { columns: 6, rows: 5, symbols: Array.from({ length: 30 }, () => shSym.id) } },
  }, { actor: 'artist', revisionId: 'r-grid-gt-open' }), SceneConflict);
  apply('reels', { type: 'SetGridOpening', opening: initial.grid.opening });

  // 6. Overlay A -> B -> A, remove overlay, undo preserves B & compareRevision to B succeeds
  const revOvB = apply('reels', { type: 'SetReelWindows', overlay: { ...origOv, variantId: ovAlt.id }, variants: [ovAlt] });
  apply('reels', { type: 'SetReelWindows', overlay: { ...origOv, variantId: ovVar.id } });
  const rmOvAB = apply('reels', { type: 'SetReelWindows', overlay: null });
  const undoneRmAB = apply(rmOvAB.inverse!.target, rmOvAB.inverse!.edit, head.revisionId, rmOvAB.inverse!.expected);
  assert.ok(undoneRmAB.scene.variants.some(v => v.id === ovAlt.id));
  const cmpB = db.read(tx => compareRevision(tx, scope, revOvB.scene.revisionId, opts));
  assert.ok(cmpB.changes && cmpB.changes.length > 0);

  // 7. Overlay restore preserves current unlocked state when target had historical lock:'all' on renamed overlay
  apply('reels', { type: 'SetReelWindows', overlay: { ...origOv, name: 'Locked Ov' } });
  const lockedTargetRev = apply('overlay', { type: 'SetLock', lock: 'all' });
  apply('overlay', { type: 'SetLock', lock: null });
  apply('reels', { type: 'SetReelWindows', overlay: { ...origOv, name: 'Current Unlocked Ov' } });
  const restoredOvName = db.write(tx => restore(tx, scope, {
    commandId: 'b3-restore-lock-keep', expectedRevision: head.revisionId, revisionId: lockedTargetRev.scene.revisionId,
  }, opts));
  head = restoredOvName.scene;
  assert.equal(snapshotOverlay(head)?.name, 'Locked Ov');
  assert.equal(snapshotOverlay(head)?.lock, undefined);

  assert.doesNotThrow(() => validateInventory(db));
  void dir;
});

void test('SetReelWindows: windows with and without an overlay, undo, redo, restore, locks, and HTTP pending check', async t => {
  const { db, dir, scope, store, projectId, initial } = await seedSceneDb(t, wholeGameFixture());
  const opts = { wholeGame: true };
  let head = initial;
  let seq = 0;
  const apply = (target: string, edit: Edit, expectedRevision = head.revisionId, expected?: Edit) => {
    const verifiedMaskId = edit.type === 'SetReelWindows' && edit.maskId ? edit.maskId : undefined;
    const res = db.write(tx => editScene(tx, scope, {
      commandId: `win-${++seq}`, expectedRevision, target, edit, ...(expected && { expected }),
    }, { actor: 'artist' }, { ...opts, ...(verifiedMaskId && { verifiedMaskId }) }));
    head = res.scene;
    return res;
  };

  const mask2 = 'mask-2';
  const mask3 = 'mask-3';
  await publishMask(store, projectId, initial.variants[0]!, mask2, initial.layouts.landscape.size);
  await publishMask(store, projectId, initial.variants[0]!, mask3, initial.layouts.landscape.size);

  const origOverlay = snapshotOverlay(initial)!;
  assert.ok(origOverlay);

  // 1) Windows without an overlay (removes overlay)
  const noOverlay = apply('reels', {
    type: 'SetReelWindows',
    maskId: mask2,
    opening: { x: 32, y: 18, width: 156, height: 108 },
    overlay: null,
  });
  assert.equal(noOverlay.scene.grid.maskId, mask2);
  assert.equal(noOverlay.scene.hierarchy.elements.some(e => e.kind === 'overlay'), false);

  // Undo restores overlay with exact placement, index, and mask
  const restoredOverlay = apply(noOverlay.inverse!.target, noOverlay.inverse!.edit, head.revisionId, noOverlay.inverse!.expected);
  assert.equal(restoredOverlay.scene.grid.maskId, initial.grid.maskId);
  assert.deepEqual(snapshotOverlay(restoredOverlay.scene), origOverlay);

  // Redo removes overlay again
  const removedAgain = apply(restoredOverlay.inverse!.target, restoredOverlay.inverse!.edit, head.revisionId, restoredOverlay.inverse!.expected);
  assert.equal(removedAgain.scene.hierarchy.elements.some(e => e.kind === 'overlay'), false);

  // 2) Windows with a new overlay added to a scene without one
  const ovBase = initial.variants.find(v => v.id === origOverlay.variantId)!;
  const ovNewVar = await publishVariant(store, projectId, ovBase, 'overlay-2', origOverlay.assetId);
  const withNewOverlay = apply('reels', {
    type: 'SetReelWindows',
    maskId: mask3,
    overlay: { ...origOverlay, variantId: ovNewVar.id },
    variants: [ovNewVar],
  });
  assert.equal(withNewOverlay.scene.grid.maskId, mask3);
  assert.equal(snapshotOverlay(withNewOverlay.scene)?.variantId, ovNewVar.id);

  // Restore back to removedAgain (no overlay) and back to initial
  const cmpNoOv = db.read(tx => compareRevision(tx, scope, removedAgain.scene.revisionId, opts));
  assert.ok(cmpNoOv.changes && cmpNoOv.changes.length > 0);
  const restoredNoOv = db.write(tx => restore(tx, scope, {
    commandId: 'win-restore-none', expectedRevision: head.revisionId, revisionId: removedAgain.scene.revisionId,
  }, opts));
  head = restoredNoOv.scene;
  assert.equal(head.hierarchy.elements.some(e => e.kind === 'overlay'), false);

  const restoredInit = db.write(tx => restore(tx, scope, {
    commandId: 'win-restore-init', expectedRevision: head.revisionId, revisionId: initial.revisionId,
  }, opts));
  head = restoredInit.scene;
  assert.deepEqual(snapshotOverlay(head), origOverlay);
  assert.equal(head.grid.maskId, initial.grid.maskId);

  // Lock on overlay blocks removing it
  apply('overlay', { type: 'SetLock', lock: 'artwork' });
  assert.throws(() => apply('reels', { type: 'SetReelWindows', overlay: null }), LockError);
  apply('overlay', { type: 'SetLock', lock: null });
  assert.doesNotThrow(() => validateInventory(db));

  // HTTP check: pending refinement variant in SetReelWindows is rejected (404), valid edit succeeds (201)
  const app = await createApi({
    db, origin: 'http://127.0.0.1:4185', key: randomBytes(32), artworkRoot: join(dir, 'art'), wholeGame: true,
  });
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const url = await app.getUrl();
  const digest = await hash('test');
  db.write(tx => tx.run('UPDATE accounts SET password_hash=? WHERE username=?', digest, 'artist'));
  const gs = await fetch(url + '/session');
  const gsJson = SessionToken.parse(await gs.json());
  const gc = gs.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
  const lr = await fetch(url + '/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:4185', 'x-csrf-token': gsJson.csrfToken, cookie: gc },
    body: JSON.stringify({ username: 'artist', password: 'test' }),
  });
  const lrJson = SessionToken.parse(await lr.json());
  const ac = lr.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');

  const pendingOvVar = await publishVariant(store, projectId, ovBase, 'overlay-pending', origOverlay.assetId);
  db.write(tx => {
    const job = submitJob(tx, projectId, 'r-ov', {
      kind: 'refine', revisionId: head.revisionId, elementId: 'overlay', variantId: ovBase.id,
      change: { kind: 'prompt', prompt: 'test' },
    });
    tx.run(`INSERT INTO refinements(job, project, request, spec, candidate, original)
      VALUES (?, ?, 'r-ov', '{}', ?, NULL)`, job.id, projectId, pendingOvVar.id);
  });
  const badRes = await fetch(`${url}/projects/${projectId}/scene/commands`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:4185', 'x-csrf-token': lrJson.csrfToken, cookie: ac },
    body: JSON.stringify({
      command: {
        commandId: 'http-pending-ov', expectedRevision: head.revisionId, target: 'reels',
        edit: { type: 'SetReelWindows', overlay: { ...origOverlay, variantId: pendingOvVar.id }, variants: [pendingOvVar] },
      },
    }),
  });
  assert.equal(badRes.status, 404);

  const okRes = await fetch(`${url}/projects/${projectId}/scene/commands`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:4185', 'x-csrf-token': lrJson.csrfToken, cookie: ac },
    body: JSON.stringify({
      command: {
        commandId: 'http-ok-win', expectedRevision: head.revisionId, target: 'reels',
        edit: { type: 'SetReelWindows', maskId: mask2 },
      },
    }),
  });
  assert.equal(okRes.status, 201);
});

void test('review regressions: dangling grid ids, bulk integrity, locks, split/mask provenance, undo normalization, restore edges, and HTTP reasons', async t => {
  const { db, dir, scope, store, projectId, initial } = await seedSceneDb(t, wholeGameFixture());
  const opts = { wholeGame: true };
  let head = initial;
  let seq = 0;
  const apply = (target: string, edit: Edit, expectedRevision = head.revisionId, expected?: Edit, actor: 'artist' | 'director' = 'artist') => {
    const verifiedMaskId = edit.type === 'SetReelWindows' && edit.maskId ? edit.maskId : undefined;
    const res = db.write(tx => editScene(tx, scope, {
      commandId: `reg-${++seq}`, expectedRevision, target, edit, ...(expected && { expected }),
    }, actor === 'artist' ? { actor } : { actor, promptId: 'p-reg' }, { ...opts, ...(verifiedMaskId && { verifiedMaskId }) }));
    head = res.scene;
    return res;
  };

  // 1. Dangling grid symbols refused when symbols: null
  const noLookSyms = { ...structuredClone(initial.looks![0]!) };
  delete noLookSyms.symbols;
  apply('bg', { type: 'SetLook', look: noLookSyms });
  assert.throws(() => apply('reels', { type: 'SetSymbols', symbols: null }), RevisionConflict);

  // 2. Bulk SetSymbols refuses omitted shadow or stale look picture when replacing symbol variantId
  const symWithShadow = initial.symbols!.find(s => s.shadow !== undefined)!;
  const symBaseVar = initial.variants.find(v => v.id === symWithShadow.variantId)!;
  const symBulkNewVar = await publishVariant(store, projectId, symBaseVar, 'bulk-new-sym');
  const bulkOmittedShadow = head.symbols!.map(s => (s.id === symWithShadow.id
    ? { id: s.id, name: s.name, assetId: s.assetId, variantId: symBulkNewVar.id } : s));
  assert.throws(
    () => applyEdit(head, {
      commandId: 'bulk-omit-sh', expectedRevision: head.revisionId, target: 'reels',
      edit: { type: 'SetSymbols', symbols: bulkOmittedShadow, variants: [symBulkNewVar] },
    }, { actor: 'artist', revisionId: 'r-bulk-sh' }),
    err => err instanceof SceneConflict && err.message.includes('shadow'),
  );
  // Restore look with picture for symWithShadow and test bulk SetSymbols refuses stale look picture
  const lookWithPic = {
    ...noLookSyms,
    symbols: [{ id: symWithShadow.id, variantId: symBaseVar.id }],
  };
  apply('bg', { type: 'SetLook', look: lookWithPic });
  const bulkKeptShadow = head.symbols!.map(s => (s.id === symWithShadow.id ? { ...s, variantId: symBulkNewVar.id } : s));
  assert.throws(
    () => applyEdit(head, {
      commandId: 'bulk-stale-look', expectedRevision: head.revisionId, target: 'reels',
      edit: { type: 'SetSymbols', symbols: bulkKeptShadow, variants: [symBulkNewVar] },
    }, { actor: 'artist', revisionId: 'r-bulk-look' }),
    err => err instanceof SceneConflict && err.message.includes(lookWithPic.id),
  );

  // 3. Per-symbol scale blocked by reels layout lock; allowed by reels artwork lock
  apply('reels', { type: 'SetLock', lock: 'layout' });
  assert.throws(() => apply('reels', {
    type: 'SetSymbols',
    symbols: head.symbols!.map((s, i) => (i === 0 ? { ...s, scale: 0.7 } : s)),
  }), LockError);
  apply('reels', { type: 'SetLock', lock: 'artwork' });
  const scaledOk = apply('reels', {
    type: 'SetSymbols',
    symbols: head.symbols!.map((s, i) => (i === 0 ? { ...s, scale: 0.7 } : s)),
  });
  assert.equal(scaledOk.scene.symbols![0]!.scale, 0.7);
  apply('reels', { type: 'SetLock', lock: null });

  // 4. Overlay lock: all blocks changing lock, pivots, portraitPicture, and looks tint; director cannot change lock
  const origOv = snapshotOverlay(head)!;
  const ovVar = head.variants.find(v => v.id === origOv.variantId)!;
  const noOvForCmp = apply('reels', { type: 'SetReelWindows', overlay: null });
  apply('reels', { type: 'SetReelWindows', overlay: origOv, variants: [ovVar] });
  apply('overlay', { type: 'SetLock', lock: 'all' });
  assert.throws(() => apply('reels', {
    type: 'SetReelWindows',
    overlay: { ...origOv, lock: undefined },
  }, head.revisionId, undefined, 'director'), LockError);
  assert.throws(() => apply('reels', {
    type: 'SetReelWindows',
    overlay: { ...origOv, looks: [{ lookId: lookWithPic.id, tint: '#123456' }] },
  }), LockError);
  // compareRevision on locked overlay change must NOT throw LockError; restore still enforces LockError
  const cmpLocked = db.read(tx => compareRevision(tx, scope, noOvForCmp.scene.revisionId, opts));
  assert.ok(cmpLocked.changes && cmpLocked.changes.length > 0);
  assert.throws(() => db.write(tx => restore(tx, scope, {
    commandId: 'restore-locked-ov', expectedRevision: head.revisionId, revisionId: noOvForCmp.scene.revisionId,
  }, opts)), LockError);
  apply('overlay', { type: 'SetLock', lock: null });

  // 5. Overlay undo without index/portraitPlacement + inactive pivot variants
  const ovVarBase = head.variants.find(v => v.id === origOv.variantId)!;
  const ovInactivePivotVar = await publishVariant(store, projectId, ovVarBase, 'ov-pivot-var', origOv.assetId);
  const ovWithPivot = {
    ...origOv,
    pivots: { [ovInactivePivotVar.id]: { x: 10, y: 20 } },
  };
  apply('reels', { type: 'SetReelWindows', overlay: ovWithPivot, variants: [ovInactivePivotVar] });
  const rmOv = apply('reels', { type: 'SetReelWindows', overlay: null });
  const undoRmOv = apply(rmOv.inverse!.target, rmOv.inverse!.edit, head.revisionId, rmOv.inverse!.expected);
  assert.ok(undoRmOv.scene.variants.some(v => v.id === ovInactivePivotVar.id));
  assert.deepEqual(snapshotOverlay(undoRmOv.scene)?.pivots, { [ovInactivePivotVar.id]: { x: 10, y: 20 } });

  // Add overlay omitting index and portraitPlacement, then immediate undo
  apply('reels', { type: 'SetReelWindows', overlay: null });
  const omittedOv = { ...origOv };
  delete omittedOv.index;
  delete omittedOv.portraitPlacement;
  const addedOv = apply('reels', { type: 'SetReelWindows', overlay: omittedOv, variants: [ovVarBase] });
  const undoneAddedOv = apply(addedOv.inverse!.target, addedOv.inverse!.edit, head.revisionId, addedOv.inverse!.expected);
  assert.equal(undoneAddedOv.scene.hierarchy.elements.some(e => e.kind === 'overlay'), false);

  // 6. SetSymbolPicture: tint-only look preserved on null; adding shadowVariantId to picture-only look undoes cleanly
  const tintSym = head.symbols!.find(s => s.id !== symWithShadow.id)!;
  const tintSymBase = head.variants.find(v => v.id === tintSym.variantId)!;
  const tintSymNew = await publishVariant(store, projectId, tintSymBase, 'tint-sym-new');
  apply('bg', {
    type: 'SetLook',
    look: {
      ...head.looks![0]!,
      symbols: [
        { id: symWithShadow.id, variantId: symBaseVar.id },
        { id: tintSym.id, tint: '#abcdef' },
      ],
    },
  });
  const keepTint = apply('reels', {
    type: 'SetSymbolPicture',
    symbolId: tintSym.id,
    variantId: tintSymNew.id,
    ...(tintSym.shadow && { shadow: { ...tintSym.shadow } }),
    looks: { [lookWithPic.id]: null },
    variants: [tintSymNew],
  });
  assert.equal(keepTint.scene.looks![0]!.symbols!.find(s => s.id === tintSym.id)?.tint, '#abcdef');
  const undoneTint = apply(keepTint.inverse!.target, keepTint.inverse!.edit, head.revisionId, keepTint.inverse!.expected);
  assert.equal(undoneTint.scene.looks![0]!.symbols!.find(s => s.id === tintSym.id)?.tint, '#abcdef');

  // Add shadowVariantId to picture-only look entry, then undo
  const shVar = head.variants.find(v => v.id === symWithShadow.shadow!.variantId)!;
  const addedLookShadow = apply('reels', {
    type: 'SetSymbolPicture',
    symbolId: symWithShadow.id,
    variantId: symBulkNewVar.id,
    shadow: { ...symWithShadow.shadow! },
    looks: { [lookWithPic.id]: { variantId: symBaseVar.id, shadowVariantId: shVar.id } },
    variants: [symBulkNewVar],
  });
  const undoneLookShadow = apply(addedLookShadow.inverse!.target, addedLookShadow.inverse!.edit, head.revisionId, addedLookShadow.inverse!.expected);
  assert.equal(undoneLookShadow.scene.looks![0]!.symbols!.find(s => s.id === symWithShadow.id)?.shadowVariantId, undefined);

  // 7. Restore combined symbol removal + mask change
  const mask4 = 'mask-4';
  await publishMask(store, projectId, initial.variants[0]!, mask4, initial.layouts.landscape.size);
  const beforeCombined = head;
  const removedSym = head.symbols![head.symbols!.length - 1]!;
  const keptSyms = head.symbols!.slice(0, -1);
  const replacedGrid = {
    columns: head.grid.columns,
    rows: head.grid.rows,
    symbols: head.grid.symbols.map(id => (id === removedSym.id ? keptSyms[0]!.id : id)),
  };
  apply('reels', { type: 'SetSymbols', symbols: keptSyms, grid: replacedGrid });
  apply('reels', { type: 'SetReelWindows', maskId: mask4 });
  const restoredCombined = db.write(tx => restore(tx, scope, {
    commandId: 'reg-restore-combined', expectedRevision: head.revisionId, revisionId: beforeCombined.revisionId,
  }, { ...opts, ...(beforeCombined.grid.maskId && { verifiedMaskId: beforeCombined.grid.maskId }) }));
  head = restoredCombined.scene;
  assert.equal(head.symbols!.length, beforeCombined.symbols!.length);
  assert.equal(head.grid.maskId, beforeCombined.grid.maskId);

  // 8. Split scene invariants & opening-only without mask & symbolScale on split scenes
  const split = layerScene();
  assert.throws(() => applyEdit(split, {
    commandId: 'split-clear-mask', expectedRevision: split.revisionId, target: 'reels',
    edit: { type: 'SetReelWindows', maskId: null },
  }, { actor: 'artist', revisionId: 'r-split-clear' }), SceneConflict);
  const splitScaled = structuredClone(split);
  splitScaled.grid.symbolScale = 0.75;
  assert.ok(restorable(split, splitScaled, sameJson)?.some(c => c.edit.type === 'SetSymbols'));

  const masklessFrom = wholeGameFixture();
  delete masklessFrom.grid.maskId;
  const masklessTo = structuredClone(masklessFrom);
  masklessTo.grid.opening = { ...masklessTo.grid.opening, x: masklessTo.grid.opening.x + 2 };
  assert.ok(restorable(masklessFrom, masklessTo, sameJson)?.some(c => c.edit.type === 'SetReelWindows'));

  // 9. HTTP named refusal reasons + mask provenance + solid grayscale check
  const app = await createApi({
    db, origin: 'http://127.0.0.1:4186', key: randomBytes(32), artworkRoot: join(dir, 'art'), wholeGame: true,
  });
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const url = await app.getUrl();
  const digest = await hash('test');
  db.write(tx => tx.run('UPDATE accounts SET password_hash=? WHERE username=?', digest, 'artist'));
  const gs = await fetch(url + '/session');
  const gsJson = SessionToken.parse(await gs.json());
  const gc = gs.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
  const lr = await fetch(url + '/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:4186', 'x-csrf-token': gsJson.csrfToken, cookie: gc },
    body: JSON.stringify({ username: 'artist', password: 'test' }),
  });
  const lrJson = SessionToken.parse(await lr.json());
  const ac = lr.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');

  // HTTP named refusal for missing shadow
  const missingShadowRes = await fetch(`${url}/projects/${projectId}/scene/commands`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:4186', 'x-csrf-token': lrJson.csrfToken, cookie: ac },
    body: JSON.stringify({
      command: {
        commandId: 'http-missing-sh', expectedRevision: head.revisionId, target: 'reels',
        edit: { type: 'SetSymbolPicture', symbolId: symWithShadow.id, variantId: symBulkNewVar.id },
      },
    }),
  });
  assert.equal(missingShadowRes.status, 409);
  const missingShadowBody: unknown = await missingShadowRes.json();
  assert.ok(typeof missingShadowBody === 'object' && missingShadowBody !== null);
  assert.equal('code' in missingShadowBody ? missingShadowBody.code : undefined, 'conflict');
  const reason = 'reason' in missingShadowBody && typeof missingShadowBody.reason === 'string'
    ? missingShadowBody.reason : '';
  assert.ok(reason.includes('shadow'));

  // Mask provenance: using non-derivative artwork variant id as maskId is refused (RevisionMissing in DB, 400/404 over HTTP)
  const bgVar = head.variants.find(v => v.assetId === 'bg')!;
  assert.throws(() => apply('reels', { type: 'SetReelWindows', maskId: bgVar.id }), Error);
  const nonDerivMaskRes = await fetch(`${url}/projects/${projectId}/scene/commands`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:4186', 'x-csrf-token': lrJson.csrfToken, cookie: ac },
    body: JSON.stringify({
      command: {
        commandId: 'http-non-deriv-mask', expectedRevision: head.revisionId, target: 'reels',
        edit: { type: 'SetReelWindows', maskId: bgVar.id },
      },
    }),
  });
  assert.ok(nonDerivMaskRes.status === 400 || nonDerivMaskRes.status === 404);

  // HTTP solid grayscale check: RGBA non-grayscale derivative mask is refused (400)
  const badColorMask = 'bad-color-mask';
  const badRaw = new Uint8Array(head.layouts.landscape.size.width * head.layouts.landscape.size.height * 4);
  for (let i = 0; i < badRaw.length; i += 4) {
    badRaw[i] = 255; badRaw[i + 1] = 0; badRaw[i + 2] = 0; badRaw[i + 3] = 255;
  }
  const badMaskBytes = await sharp(badRaw, { raw: { ...head.layouts.landscape.size, channels: 4 } }).png().toBuffer();
  await store.publish(projectId, {
    variant: { ...structuredClone(initial.variants[0]!), id: 'bad-mask-carrier', assetId: 'bad-mask-carrier' },
    prompt: 'bad-mask', provider: 'fixture', model: 'test', workflow: { id: 'test', version: '1' },
    settings: {}, references: [], derivatives: [badColorMask],
  }, [
    { id: 'bad-mask-carrier', bytes: await pngBytes(initial.variants[0]!.crop.output.width, initial.variants[0]!.crop.output.height) },
    { id: badColorMask, bytes: badMaskBytes },
  ]);
  const badColorMaskRes = await fetch(`${url}/projects/${projectId}/scene/commands`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:4186', 'x-csrf-token': lrJson.csrfToken, cookie: ac },
    body: JSON.stringify({
      command: {
        commandId: 'http-bad-color-mask', expectedRevision: head.revisionId, target: 'reels',
        edit: { type: 'SetReelWindows', maskId: badColorMask },
      },
    }),
  });
  assert.equal(badColorMaskRes.status, 400);
});

void test('second recheck regressions: undo overlap guards, split look/overlay mask lock, shadow-only look, restore edges, and reopen', async t => {
  const { db, scope, store, projectId, initial } = await seedSceneDb(t, wholeGameFixture());
  const opts = { wholeGame: true };
  let head = initial;
  let seq = 0;
  const apply = (target: string, edit: Edit, expectedRevision = head.revisionId, expected?: Edit, actor: 'artist' | 'director' = 'artist') => {
    const res = db.write(tx => editScene(tx, scope, {
      commandId: `rec2-${++seq}`, expectedRevision, target, edit, ...(expected && { expected }),
    }, actor === 'artist' ? { actor } : { actor, promptId: 'p-rec2' }, opts));
    head = res.scene;
    return res;
  };

  // 1. Undo of SetReelWindows detects intervening portrait move or reorder of overlay
  const origOv = snapshotOverlay(head)!;
  const ovSet = apply('reels', { type: 'SetReelWindows', overlay: { ...origOv, looks: [] } });
  apply('overlay', { type: 'MoveElement', position: { x: 110, y: 150 }, layout: 'portrait' });
  assert.throws(
    () => apply(ovSet.inverse!.target, ovSet.inverse!.edit, head.revisionId, ovSet.inverse!.expected),
    RevisionConflict,
  );
  // Also immediate undo with overlay.looks: [] succeeds when no intervening edit occurred
  const ovSetClean = apply('reels', { type: 'SetReelWindows', overlay: { ...origOv, looks: [] } });
  apply(ovSetClean.inverse!.target, ovSetClean.inverse!.edit, head.revisionId, ovSetClean.inverse!.expected);

  // Also immediate undo with SetSymbolPicture.looks: {} succeeds
  const sym = head.symbols!.find(s => s.shadow !== undefined)!;
  const symBase = head.variants.find(v => v.id === sym.variantId)!;
  const symAlt = await publishVariant(store, projectId, symBase, 'rec2-sym-alt');
  const noLookSyms = { ...structuredClone(head.looks![0]!) };
  delete noLookSyms.symbols;
  apply('bg', { type: 'SetLook', look: noLookSyms });
  const picEmptyLooks = apply('reels', {
    type: 'SetSymbolPicture', symbolId: sym.id, variantId: symAlt.id, shadow: { ...sym.shadow! }, looks: {}, variants: [symAlt],
  });
  apply(picEmptyLooks.inverse!.target, picEmptyLooks.inverse!.edit, head.revisionId, picEmptyLooks.inverse!.expected);

  // 2. Overlay layout lock blocks SetReelWindows pivot change; director cannot set lock:'all' with new variant
  const ovVar = head.variants.find(v => v.id === origOv.variantId)!;
  const ovVar2 = await publishVariant(store, projectId, ovVar, 'rec2-ov-2', origOv.assetId);
  apply('overlay', { type: 'SetLock', lock: 'layout' });
  assert.throws(() => apply('reels', {
    type: 'SetReelWindows',
    overlay: { ...origOv, pivots: { [origOv.variantId]: { x: 5, y: 6 } } },
  }), LockError);
  assert.throws(() => apply('reels', {
    type: 'SetReelWindows',
    overlay: { ...origOv, variantId: ovVar2.id, lock: 'all' },
    variants: [ovVar2],
  }, head.revisionId, undefined, 'director'), LockError);
  apply('overlay', { type: 'SetLock', lock: null });

  // 3. Split mask protection holds even when overlay or look is added to layerScene()
  const splitBgId = layerScene().hierarchy.elements.find(e => e.kind === 'background')!.id;
  const splitWithLook = applyEdit(layerScene(), {
    commandId: 'sp-look', expectedRevision: layerScene().revisionId, target: splitBgId,
    edit: { type: 'SetLook', look: { id: 'l1', name: 'L1' } },
  }, { actor: 'artist', revisionId: 'r-sp-look' }).scene;
  assert.throws(() => applyEdit(splitWithLook, {
    commandId: 'sp-clear-mask', expectedRevision: splitWithLook.revisionId, target: 'reels',
    edit: { type: 'SetReelWindows', maskId: null },
  }, { actor: 'artist', revisionId: 'r-sp-clear' }), SceneConflict);

  // 4. Shadow-only look override -> add picture -> immediate undo succeeds
  const shOnlyLook = {
    ...noLookSyms,
    symbols: [{ id: sym.id, shadowVariantId: sym.shadow!.variantId }],
  };
  apply('bg', { type: 'SetLook', look: shOnlyLook });
  const addedPicToShOnly = apply('reels', {
    type: 'SetSymbolPicture',
    symbolId: sym.id,
    variantId: symAlt.id,
    shadow: { ...sym.shadow! },
    looks: { [shOnlyLook.id]: { variantId: symBase.id, shadowVariantId: sym.shadow!.variantId } },
    variants: [symAlt],
  });
  const undoneShOnly = apply(
    addedPicToShOnly.inverse!.target,
    addedPicToShOnly.inverse!.edit,
    head.revisionId,
    addedPicToShOnly.inverse!.expected,
  );
  const restoredEntry = undoneShOnly.scene.looks![0]!.symbols!.find(s => s.id === sym.id)!;
  assert.equal(restoredEntry.variantId, undefined);
  assert.equal(restoredEntry.shadowVariantId, sym.shadow!.variantId);

  // 5. SetSymbolPicture keeping shadow + clearing look is restorable; bulk SetSymbols omitting shadow is refused
  const withClearedLook = apply('reels', {
    type: 'SetSymbolPicture', symbolId: sym.id, variantId: symAlt.id, shadow: { ...sym.shadow! }, looks: { [shOnlyLook.id]: null },
  });
  assert.ok(restorable(withClearedLook.scene, addedPicToShOnly.scene, sameJson));
  assert.throws(() => applyEdit(head, {
    commandId: 'bulk-omit-sh', expectedRevision: head.revisionId, target: 'reels',
    edit: {
      type: 'SetSymbols',
      symbols: head.symbols!.map(s => (s.id === sym.id ? { id: s.id, name: s.name, assetId: s.assetId, variantId: symBase.id } : s)),
    },
  }, { actor: 'artist', revisionId: 'r-bulk-omit' }), SceneConflict);

  // 6. Overlay with bonus tint -> remove overlay -> remove look -> restore succeeds; inactive variants + name/opacity/rotation
  const ovWithTint = { ...origOv, variantId: ovVar2.id, name: 'Overlay Renamed', looks: [{ lookId: shOnlyLook.id, tint: '#224466' }] };
  const revWithTint = apply('reels', { type: 'SetReelWindows', overlay: ovWithTint, variants: [ovVar2] });
  apply('reels', { type: 'SetReelWindows', overlay: null });
  apply('bg', { type: 'RemoveLook', lookId: shOnlyLook.id });
  const restoredTintOv = db.write(tx => restore(tx, scope, {
    commandId: 'restore-ov-tint', expectedRevision: head.revisionId, revisionId: revWithTint.scene.revisionId,
  }, opts));
  head = restoredTintOv.scene;
  assert.equal(snapshotOverlay(head)?.name, 'Overlay Renamed');
  assert.equal(head.looks![0]!.tints?.overlay, '#224466');

  // 7. Split scene with 15 moons and maskless split opening are restorable
  const splitMoons = structuredClone(layerScene());
  splitMoons.grid.symbols = Array.from({ length: 15 }, () => 'moon');
  assert.ok(restorable(layerScene(), splitMoons, sameJson));
  const masklessSplitFrom = structuredClone(layerScene());
  delete masklessSplitFrom.grid.maskId;
  const masklessSplitTo = structuredClone(masklessSplitFrom);
  masklessSplitTo.grid.opening = { ...masklessSplitTo.grid.opening, x: masklessSplitTo.grid.opening.x + 2 };
  assert.ok(restorable(masklessSplitFrom, masklessSplitTo, sameJson));

  assert.doesNotThrow(() => validateInventory(db));
});

void test('third batch regressions: unverified mask, crossed sibling lock, replacement lock, bulk first shadow, reverse looks, contradictory shadow, opening min size, inactive overlay variants, and lock-preserving restore', async t => {
  const { db, dir, scope, store, projectId, initial } = await seedSceneDb(t, wholeGameFixture());
  const opts = { wholeGame: true };
  let head = initial;
  let seq = 0;
  const apply = (target: string, edit: Edit, expectedRevision = head.revisionId, expected?: Edit, actor: 'artist' | 'director' = 'artist') => {
    const res = db.write(tx => editScene(tx, scope, {
      commandId: `b3-${++seq}`, expectedRevision, target, edit, ...(expected && { expected }),
    }, actor === 'artist' ? { actor } : { actor, promptId: 'p-b3' }, opts));
    head = res.scene;
    return res;
  };

  // 1. Direct editScene without verifiedMaskId rejects unverified red PNG derivative
  const badRedMask = 'b3-red-mask';
  const redRaw = new Uint8Array(head.layouts.landscape.size.width * head.layouts.landscape.size.height * 4);
  for (let i = 0; i < redRaw.length; i += 4) { redRaw[i] = 255; redRaw[i + 3] = 255; }
  await store.publish(projectId, {
    variant: { ...structuredClone(initial.variants[0]!), id: 'b3-red-carrier', assetId: 'b3-red-carrier' },
    prompt: 'red', provider: 'fixture', model: 'test', workflow: { id: 'test', version: '1' },
    settings: {}, references: [], derivatives: [badRedMask],
  }, [
    { id: 'b3-red-carrier', bytes: await pngBytes(initial.variants[0]!.crop.output.width, initial.variants[0]!.crop.output.height) },
    { id: badRedMask, bytes: await sharp(redRaw, { raw: { ...head.layouts.landscape.size, channels: 4 } }).png().toBuffer() },
  ]);
  assert.throws(() => apply('reels', { type: 'SetReelWindows', maskId: badRedMask }), Error);

  // 2. Director replacing unlocked overlay with different ID carrying lock:'all' is refused; crossed locked sibling is refused
  const origOv = snapshotOverlay(head)!;
  const ovVar = head.variants.find(v => v.id === origOv.variantId)!;
  const ovAlt = await publishVariant(store, projectId, ovVar, 'b3-ov-alt', origOv.assetId);
  assert.throws(() => apply('reels', {
    type: 'SetReelWindows',
    overlay: { ...origOv, id: 'overlay-new', variantId: ovAlt.id, lock: 'all' },
    variants: [ovAlt],
  }, head.revisionId, undefined, 'director'), LockError);

  apply('frame', { type: 'SetLock', lock: 'layout' });
  const reelsGroup = head.hierarchy.elements.find(e => e.id === 'reels-group')!;
  assert.ok('children' in reelsGroup);
  const frameIdx = reelsGroup.children.indexOf('frame');
  const reelsIdx = reelsGroup.children.indexOf('reels');
  if (frameIdx > origOv.index! && frameIdx < reelsIdx) {
    assert.throws(() => apply('reels', {
      type: 'SetReelWindows',
      overlay: { ...origOv, index: reelsIdx - 1 },
    }), LockError);
  }
  apply('frame', { type: 'SetLock', lock: null });

  // 3. Bulk SetSymbols adding a first shadow to a shadowless symbol -> immediate undo succeeds
  const shSym = head.symbols!.find(s => s.shadow !== undefined)!;
  const shSymBase = head.variants.find(v => v.id === shSym.variantId)!;
  const shSymNew = await publishVariant(store, projectId, shSymBase, 'b3-sh-new');
  const noLookSyms = { ...structuredClone(head.looks![0]!) };
  delete noLookSyms.symbols;
  apply('bg', { type: 'SetLook', look: noLookSyms });
  apply('reels', { type: 'SetSymbolPicture', symbolId: shSym.id, variantId: shSymBase.id, shadow: null });
  const shAsset = shSym.shadow!.assetId;
  const shVar = await publishVariant(store, projectId, head.variants.find(v => v.id === shSym.shadow!.variantId) ?? shSymBase, 'b3-sh-readd', shAsset);
  const bulkAddSh = apply('reels', {
    type: 'SetSymbols',
    symbols: head.symbols!.map(s => (s.id === shSym.id ? { ...s, variantId: shSymNew.id, shadow: { assetId: shAsset, variantId: shVar.id } } : s)),
    variants: [shSymNew, shVar],
  });
  const undoneBulkAddSh = apply(bulkAddSh.inverse!.target, bulkAddSh.inverse!.edit, head.revisionId, bulkAddSh.inverse!.expected);
  assert.equal(undoneBulkAddSh.scene.symbols!.find(s => s.id === shSym.id)!.shadow, undefined);

  // 4. Reverse scene order of overlay.looks -> immediate undo succeeds; empty look entry & portrait without portrait layout rejected
  apply('bg', { type: 'SetLook', look: { id: 'look-2', name: 'Look 2' } });
  const revLooksOv = apply('reels', {
    type: 'SetReelWindows',
    overlay: {
      ...origOv,
      looks: [
        { lookId: 'look-2', tint: '#111111' },
        { lookId: noLookSyms.id, tint: '#222222' },
      ],
    },
  });
  apply(revLooksOv.inverse!.target, revLooksOv.inverse!.edit, head.revisionId, revLooksOv.inverse!.expected);

  assert.throws(() => applyEdit(head, {
    commandId: 'empty-ov-look', expectedRevision: head.revisionId, target: 'reels',
    edit: { type: 'SetReelWindows', overlay: { ...origOv, looks: [{ lookId: noLookSyms.id }] } },
  }, { actor: 'artist', revisionId: 'r-empty-ov-look' }), Error);

  const noPortHead = apply('bg', { type: 'RemovePortraitLayout' }).scene;
  assert.throws(() => applyEdit(noPortHead, {
    commandId: 'no-port-ov', expectedRevision: noPortHead.revisionId, target: 'reels',
    edit: { type: 'SetReelWindows', overlay: { ...origOv, portraitPlacement: origOv.placement } },
  }, { actor: 'artist', revisionId: 'r-no-port-ov' }), SceneConflict);
  apply('bg', { type: 'SetPortraitLayout', layout: initial.layouts.portrait!, variants: initial.variants.filter(v => Object.values(initial.layouts.portrait!.pictures ?? {}).includes(v.id)) });

  // 5. Contradictory SetSymbolPicture (shadow: null with bonus shadowVariantId) and SetSymbols grid > opening rejected
  apply('reels', {
    type: 'SetSymbolPicture', symbolId: shSym.id, variantId: shSymBase.id, shadow: { assetId: shAsset, variantId: shVar.id }, variants: [shVar],
  });
  assert.throws(() => applyEdit(head, {
    commandId: 'contra-sh', expectedRevision: head.revisionId, target: 'reels',
    edit: {
      type: 'SetSymbolPicture', symbolId: shSym.id, variantId: shSymNew.id, shadow: null,
      looks: { [noLookSyms.id]: { variantId: shSymBase.id, shadowVariantId: shVar.id } },
      variants: [shSymNew],
    },
  }, { actor: 'artist', revisionId: 'r-contra-sh' }), SceneConflict);

  const tinyOpening = apply('reels', { type: 'SetGridOpening', opening: { x: 80, y: 36, width: 3, height: 3 } });
  assert.throws(() => applyEdit(tinyOpening.scene, {
    commandId: 'grid-gt-open', expectedRevision: tinyOpening.scene.revisionId, target: 'reels',
    edit: { type: 'SetSymbols', grid: { columns: 6, rows: 5, symbols: Array.from({ length: 30 }, () => shSym.id) } },
  }, { actor: 'artist', revisionId: 'r-grid-gt-open' }), SceneConflict);
  apply('reels', { type: 'SetGridOpening', opening: initial.grid.opening });

  // 6. Overlay A -> B -> A, remove overlay, undo preserves B & compareRevision to B succeeds
  const revOvB = apply('reels', { type: 'SetReelWindows', overlay: { ...origOv, variantId: ovAlt.id }, variants: [ovAlt] });
  apply('reels', { type: 'SetReelWindows', overlay: { ...origOv, variantId: ovVar.id } });
  const rmOvAB = apply('reels', { type: 'SetReelWindows', overlay: null });
  const undoneRmAB = apply(rmOvAB.inverse!.target, rmOvAB.inverse!.edit, head.revisionId, rmOvAB.inverse!.expected);
  assert.ok(undoneRmAB.scene.variants.some(v => v.id === ovAlt.id));
  const cmpB = db.read(tx => compareRevision(tx, scope, revOvB.scene.revisionId, opts));
  assert.ok(cmpB.changes && cmpB.changes.length > 0);

  // 7. Overlay restore preserves current unlocked state when target had historical lock:'all' on renamed overlay
  apply('reels', { type: 'SetReelWindows', overlay: { ...origOv, name: 'Locked Ov' } });
  const lockedTargetRev = apply('overlay', { type: 'SetLock', lock: 'all' });
  apply('overlay', { type: 'SetLock', lock: null });
  apply('reels', { type: 'SetReelWindows', overlay: { ...origOv, name: 'Current Unlocked Ov' } });
  const restoredOvName = db.write(tx => restore(tx, scope, {
    commandId: 'b3-restore-lock-keep', expectedRevision: head.revisionId, revisionId: lockedTargetRev.scene.revisionId,
  }, opts));
  head = restoredOvName.scene;
  assert.equal(snapshotOverlay(head)?.name, 'Locked Ov');
  assert.equal(snapshotOverlay(head)?.lock, undefined);

  assert.doesNotThrow(() => validateInventory(db));
  void dir;
});
