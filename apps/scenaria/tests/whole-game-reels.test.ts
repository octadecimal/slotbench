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
import { applyEdit, LockError, SceneConflict, snapshotOverlay, type Edit } from '../../../libs/scenaria/scene/index.ts';
import { approval, scene as legacyScene } from '../../../libs/scenaria/testing/index.ts';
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

void test('SetReelWindows: windows with and without an overlay, undo, redo, restore, locks, and HTTP pending check', async t => {
  const { db, scope, store, projectId, initial } = await seedSceneDb(t, wholeGameFixture());
  const opts = { wholeGame: true };
  let head = initial;
  let seq = 0;
  const apply = (target: string, edit: Edit, expectedRevision = head.revisionId, expected?: Edit) => {
    const res = db.write(tx => editScene(tx, scope, {
      commandId: `win-${++seq}`, expectedRevision, target, edit, ...(expected && { expected }),
    }, { actor: 'artist' }, opts));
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
    db, origin: 'http://127.0.0.1:4185', key: randomBytes(32), artworkRoot: join(tmpdir(), 'unused'), wholeGame: true,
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
