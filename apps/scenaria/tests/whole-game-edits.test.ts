import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { BuiltScene as FrozenBuiltScene } from '../../../libs/shared/scene/test-support/frozen-schema.ts';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { splitAgain, SplitRefused } from '../../../libs/scenaria/concepts/index.ts';
import { BuiltScene } from '../../../libs/scenaria/contracts/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { openDatabase, type Snapshot, type Transaction } from '../../../libs/scenaria/persistence/src/index.ts';
type Db = { read<T>(this: void, work: (tx: Snapshot) => T): T };
import { createProject, insertAccount, projectMigrations } from '../../../libs/scenaria/projects/index.ts';
import { comparisonReadiness, requestComparison } from '../../../libs/scenaria/refinements/comparisons.ts';
import { requestRefinement } from '../../../libs/scenaria/refinements/index.ts';
import { compareRevision, editScene, finishedSplits, openScene, restore, RevisionConflict, snapshot } from '../../../libs/scenaria/revisions/index.ts';
import { showSplit, shownSplit, type Edit } from '../../../libs/scenaria/scene/index.ts';
import { splitSetup } from './split-setup.ts';

function wholeGameFixture(): BuiltScene {
  const path = fileURLToPath(import.meta.resolve('@slotbench/scene/fixtures/whole-game.json'));
  return BuiltScene.parse(JSON.parse(readFileSync(path, 'utf8')));
}

async function pngBytes(width: number, height: number, channels: 1 | 4 = 4) {
  const raw = new Uint8Array(width * height * channels).fill(200);
  const img = sharp(raw, { raw: { width, height, channels } });
  return (channels === 1 ? img.toColourspace('b-w') : img).png().toBuffer();
}

async function seedWholeGameDb(t: TestContext, mutate?: (scene: BuiltScene) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'whole-game-edits-'));
  const db = openDatabase(join(dir, 'scenaria.sqlite'));
  db.migrate(projectMigrations);
  const ownerId = db.write(tx => insertAccount(tx, 'artist', 'unused'));
  const { projectId, sceneId } = db.write(tx => createProject(tx, ownerId, { requestId: 'create', name: 'Whole Game' }).project);
  db.migrate(appMigrations);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const scene = wholeGameFixture();
  scene.projectId = projectId;
  scene.sceneId = sceneId;
  mutate?.(scene);

  const store = artworkStore(db, join(dir, 'art'));
  const extraFiles = new Map<string, { width: number; height: number }>();
  for (const variant of scene.variants) {
    const files: { id: string; bytes: Buffer }[] = [];
    const out = variant.crop.output;
    const src = variant.crop.source;
    if (!extraFiles.has(variant.id)) {
      extraFiles.set(variant.id, out);
      files.push({ id: variant.id, bytes: await pngBytes(out.width, out.height) });
    }
    if (variant.sourceId !== variant.id && !extraFiles.has(variant.sourceId)) {
      extraFiles.set(variant.sourceId, src);
      files.push({ id: variant.sourceId, bytes: await pngBytes(src.width, src.height) });
    }
    if (variant.maskId && !extraFiles.has(variant.maskId)) {
      extraFiles.set(variant.maskId, out);
      files.push({ id: variant.maskId, bytes: await pngBytes(out.width, out.height, 1) });
    }
    if (variant.effects) {
      for (const eid of [variant.effects.shadow, variant.effects.glow]) {
        if (!extraFiles.has(eid)) {
          extraFiles.set(eid, out);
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
      variant: {
        ...scene.variants[0]!,
        id: 'mask-carrier',
        assetId: 'mask-carrier',
      },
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

  db.write((tx: Transaction) => {
    tx.run('INSERT INTO scene_revisions(scene, id, document) VALUES (?, ?, ?)',
      sceneId, scene.revisionId, JSON.stringify(scene));
  });

  const scope = { ownerId, projectId };
  return { db, dir, scope, store, project: { projectId, sceneId }, initial: scene };
}

function dbState(db: Db, projectId: string, sceneId: string) {
  return db.read(tx => ({
    doc: String(tx.get('SELECT document FROM scene_revisions WHERE scene=? ORDER BY seq DESC LIMIT 1', sceneId)?.document),
    revisions: Number(tx.get('SELECT count(*) AS n FROM scene_revisions WHERE scene=?', sceneId)?.n),
    jobs: Number(tx.get('SELECT count(*) AS n FROM worker_jobs WHERE project=?', projectId)?.n),
  }));
}

function assertUnchanged(db: Db, projectId: string, sceneId: string, before: ReturnType<typeof dbState>, label: string) {
  const after = dbState(db, projectId, sceneId);
  assert.equal(after.doc, before.doc, `${label}: stored document changed`);
  assert.equal(after.revisions, before.revisions, `${label}: revision added`);
  assert.equal(after.jobs, before.jobs, `${label}: job queued`);
}

function expectNewPartsKept(before: BuiltScene, after: BuiltScene) {
  assert.deepEqual(after.layouts.portrait, before.layouts.portrait);
  assert.deepEqual(after.grid.symbolScale, before.grid.symbolScale);
  assert.deepEqual(after.symbols, before.symbols);
  assert.deepEqual(after.looks, before.looks);
  assert.deepEqual(after.animation, before.animation);
  assert.deepEqual(
    after.hierarchy.elements.filter(e => e.kind === 'overlay' || ('variantId' in e && (e.kind === 'shadow' || e.kind === 'glow'))),
    before.hierarchy.elements.filter(e => e.kind === 'overlay' || ('variantId' in e && (e.kind === 'shadow' || e.kind === 'glow'))),
  );
}

void test('Row 1: landscape edits, undo, redo, rebase, and snapshot keep every new part; overlay behind reels is refused', async t => {
  const { db, scope, project, initial } = await seedWholeGameDb(t);
  let head = initial;
  let seq = 0;
  const apply = (target: string, edit: Edit, expectedRevision = head.revisionId, expected?: Edit) => {
    const res = db.write(tx => editScene(tx, scope, {
      commandId: 'cmd-' + ++seq, expectedRevision, target, edit, ...(expected && { expected }),
    }));
    head = res.scene;
    return res;
  };

  // Move, resize, visibility, lock, grid opening
  const moved = apply('logo', { type: 'MoveElement', position: { x: 150, y: 20 } });
  assert.equal(moved.scene.layouts.landscape.placements.logo!.position.x, 150);
  expectNewPartsKept(initial, moved.scene);

  const resized = apply('host', { type: 'ResizeElement', scaleX: 1.2 });
  assert.equal(resized.scene.layouts.landscape.placements.host!.scaleX, 1.2);

  // Rebase MoveElement on spin over earlier unrelated edit (resized)
  const rebased = apply('spin', { type: 'MoveElement', position: { x: 240, y: 130 } }, moved.scene.revisionId);
  assert.equal(rebased.rebased, true);

  // Valid reorder keeping overlay before reels (before locking frame)
  const reordered = apply('frame', { type: 'ReorderElement', siblings: ['overlay', 'frame', 'reels', 'frame-shadow'] });
  const reelsGroup = reordered.scene.hierarchy.elements.find(e => e.id === 'reels-group');
  assert.ok(reelsGroup && 'children' in reelsGroup);
  assert.deepEqual(reelsGroup.children, ['overlay', 'frame', 'reels', 'frame-shadow']);

  apply('overlay', { type: 'SetVisibility', visible: false });
  apply('frame', { type: 'SetLock', lock: 'layout' });
  apply('reels', { type: 'SetGridOpening', opening: { x: 40, y: 20, width: 140, height: 100 } });
  apply('frame-shadow', { type: 'AdjustEffect', opacity: 0.5, tint: '#203040' });
  apply('overlay', { type: 'SetPivot', variantId: 'overlay-1', pivot: { x: 12, y: 14 } });

  // Undo and redo of MoveElement keep all new parts
  const undone = apply('logo', moved.inverse!.edit, head.revisionId, moved.inverse!.expected);
  assert.equal(undone.scene.layouts.landscape.placements.logo!.position.x, initial.layouts.landscape.placements.logo!.position.x);
  const redone = apply('logo', undone.inverse!.edit, head.revisionId, undone.inverse!.expected);
  assert.equal(redone.scene.layouts.landscape.placements.logo!.position.x, 150);

  // Named snapshot
  const snap = db.write(tx => snapshot(tx, scope, { commandId: 'snap-1', expectedRevision: head.revisionId, name: 'v1' }));
  assert.equal(snap.name, 'v1');

  // Unlock frame before restoring earlier ReorderElement
  apply('frame', { type: 'SetLock', lock: null });

  // Restore back to initial (only landscape edits changed) and compare every new part
  const cmpInit = db.read(tx => compareRevision(tx, scope, initial.revisionId));
  assert.ok(cmpInit.changes !== null && cmpInit.changes.length > 0);
  const restoredInit = db.write(tx => restore(tx, scope, {
    commandId: 'restore-init', expectedRevision: head.revisionId, revisionId: initial.revisionId,
  }));
  head = restoredInit.scene;
  expectNewPartsKept(initial, head);

  // Refused: ReorderElement putting overlay behind reels
  const beforeRefusal = dbState(db, project.projectId, project.sceneId);
  assert.throws(
    () => db.write(tx => editScene(tx, scope, {
      commandId: 'bad-order', expectedRevision: head.revisionId, target: 'overlay',
      edit: { type: 'ReorderElement', siblings: ['frame', 'reels', 'overlay', 'frame-shadow'] },
    })),
    RevisionConflict,
  );
  assertUnchanged(db, project.projectId, project.sceneId, beforeRefusal, 'overlay behind reels');
});

void test('Row 2: changing a piece picture is refused for portrait/look pictures, own-picture shadow/glow child or castBy, and overlay/shadow/glow', async t => {
  // Maskless scene so background/frame/overlay/shadow/glow aren't blocked just by maskId
  const { db, scope, project, initial } = await seedWholeGameDb(t, scene => {
    delete scene.grid.maskId;
    // Add an extra candidate variant for logo, spin, host, frame, bg, overlay, frame-shadow
    for (const [elId, baseId] of [
      ['logo', 'logo-1'],
      ['spin', 'spin-1'],
      ['host', 'host-1'],
      ['frame', 'frame-1'],
      ['bg', 'bg-land-1'],
      ['overlay', 'overlay-1'],
      ['frame-shadow', 'frame-shadow-1'],
    ] as const) {
      const base = scene.variants.find(v => v.id === baseId)!;
      scene.variants.push({ ...base, id: `${elId}-alt` });
    }
    // Also add portraitPictures entry in look for spin-like test? Keep spin clean, add a prop with portraitPictures look
    scene.looks![0]!.portraitPictures = { frame: 'frame-1' };
  });

  // seedWholeGameDb already published every variant in initial.variants (including *-alt)

  // Allowed: logo has no portrait picture, no look picture, no own-picture shadow/glow
  const selected = db.write(tx => editScene(tx, scope, {
    commandId: 'select-logo', expectedRevision: initial.revisionId, target: 'logo',
    edit: { type: 'SelectVariant', variantId: 'logo-alt' },
  }));
  const variantIdOf = (s: BuiltScene, id: string) => {
    const el = s.hierarchy.elements.find(e => e.id === id);
    assert.ok(el && 'variantId' in el);
    return el.variantId;
  };
  assert.equal(variantIdOf(selected.scene, 'logo'), 'logo-alt');

  // Undo and redo of SelectVariant on logo work
  const undone = db.write(tx => editScene(tx, scope, {
    commandId: 'undo-logo', expectedRevision: selected.scene.revisionId, ...selected.inverse!,
  }));
  const redone = db.write(tx => editScene(tx, scope, {
    commandId: 'redo-logo', expectedRevision: undone.scene.revisionId, ...undone.inverse!,
  }));
  const headRev = redone.scene.revisionId;

  // comparisonReadiness must only offer spin (logo has no maskId/effects, host has own-picture shadow child)
  const ready = db.read(tx => comparisonReadiness(tx, scope, 'material'));
  assert.deepEqual(ready.eligible.map(e => e.elementId), ['spin']);

  // Refused targets:
  // - bg: has portrait picture AND look picture
  // - host: owns host-shadow (own-picture shadow child)
  // - frame: owns frame-shadow via castBy AND has look portraitPictures entry
  // - overlay: always refused
  // - host-shadow / frame-shadow: always refused
  const refusedCases: Array<[string, string, string]> = [
    ['bg (portrait + look picture)', 'bg', 'bg-alt'],
    ['host (own-picture shadow child)', 'host', 'host-alt'],
    ['frame (castBy shadow + look portraitPictures)', 'frame', 'frame-alt'],
    ['overlay (always refused)', 'overlay', 'overlay-alt'],
    ['frame-shadow (always refused)', 'frame-shadow', 'frame-shadow-alt'],
  ];

  for (const [label, target, variantId] of refusedCases) {
    const before = dbState(db, project.projectId, project.sceneId);
    assert.throws(
      () => db.write(tx => editScene(tx, scope, {
        commandId: 'refuse-' + target, expectedRevision: headRev, target,
        edit: { type: 'SelectVariant', variantId },
      })),
      RevisionConflict,
      `SelectVariant refused for ${label}`,
    );
    assert.throws(
      () => db.write(tx => requestRefinement(tx, scope, {
        requestId: 'refine-' + target,
        payload: {
          kind: 'refine', revisionId: headRev, elementId: target,
          variantId: variantIdOf(redone.scene, target),
          change: { kind: 'prompt', prompt: 'make it gold' },
        },
      })),
      Error,
      `requestRefinement refused for ${label}`,
    );
    assertUnchanged(db, project.projectId, project.sceneId, before, label);
  }

  // Also check requestComparison refused for host (prop with own-picture shadow child)
  const beforeComp = dbState(db, project.projectId, project.sceneId);
  assert.throws(
    () => db.write(tx => requestComparison(tx, scope, {
      actionId: 'cmp-host', revisionId: headRev, elementId: 'host', variantId: 'host-1',
      prompt: 'make it gold', intent: 'material',
    }, 'material')),
    Error,
  );
  assertUnchanged(db, project.projectId, project.sceneId, beforeComp, 'requestComparison on host');

  // Also check undo of SelectVariant goes through the shared check: if a scene later has a portrait picture for logo, undoing SelectVariant is refused
  const withPortraitLogo = await seedWholeGameDb(t, scene => {
    delete scene.grid.maskId;
    const base = scene.variants.find(v => v.id === 'logo-1')!;
    scene.variants.push({ ...base, id: 'logo-alt' });
    const logoEl = scene.hierarchy.elements.find(e => e.id === 'logo');
    if (logoEl && 'variantId' in logoEl) logoEl.variantId = 'logo-alt';
    scene.layouts.portrait!.pictures!['logo'] = 'logo-1';
  });
  const beforeUndo = dbState(withPortraitLogo.db, withPortraitLogo.project.projectId, withPortraitLogo.project.sceneId);
  assert.throws(
    () => withPortraitLogo.db.write(tx => editScene(tx, withPortraitLogo.scope, {
      commandId: 'undo-blocked', expectedRevision: withPortraitLogo.initial.revisionId,
      target: 'logo', edit: { type: 'SelectVariant', variantId: 'logo-1' },
      expected: { type: 'SelectVariant', variantId: 'logo-alt' },
    })),
    RevisionConflict,
  );
  assertUnchanged(withPortraitLogo.db, withPortraitLogo.project.projectId, withPortraitLogo.project.sceneId, beforeUndo, 'undo SelectVariant blocked');

  // Also check a prop with an own-picture glow via castBy
  const withCastByProp = await seedWholeGameDb(t, scene => {
    delete scene.grid.maskId;
    const base = scene.variants.find(v => v.id === 'logo-1')!;
    scene.variants.push({ ...base, id: 'logo-alt' });
    const shBase = scene.variants.find(v => v.id === 'frame-shadow-1')!;
    scene.variants.push({ ...shBase, id: 'logo-glow-1', assetId: 'logo-glow' });
    scene.hierarchy.roots.push('logo-glow');
    scene.hierarchy.elements.push({
      id: 'logo-glow', name: 'Logo glow', kind: 'glow', tint: '#ffffff',
      assetId: 'logo-glow', variantId: 'logo-glow-1', castBy: 'logo',
    });
    scene.layouts.landscape.placements['logo-glow'] = structuredClone(scene.layouts.landscape.placements['logo']!);
    scene.layouts.portrait!.placements['logo-glow'] = structuredClone(scene.layouts.portrait!.placements['logo']!);
  });
  const beforeCastProp = dbState(withCastByProp.db, withCastByProp.project.projectId, withCastByProp.project.sceneId);
  assert.equal(withCastByProp.db.read(tx => comparisonReadiness(tx, withCastByProp.scope, 'material')).eligible.some(e => e.elementId === 'logo'), false);
  assert.throws(
    () => withCastByProp.db.write(tx => editScene(tx, withCastByProp.scope, {
      commandId: 'refuse-logo-castby', expectedRevision: withCastByProp.initial.revisionId, target: 'logo',
      edit: { type: 'SelectVariant', variantId: 'logo-alt' },
    })),
    RevisionConflict,
  );
  assert.throws(
    () => withCastByProp.db.write(tx => requestRefinement(tx, withCastByProp.scope, {
      requestId: 'refine-logo-castby',
      payload: { kind: 'refine', revisionId: withCastByProp.initial.revisionId, elementId: 'logo', variantId: 'logo-1', change: { kind: 'prompt', prompt: 'gold' } },
    })),
    Error,
  );
  assertUnchanged(withCastByProp.db, withCastByProp.project.projectId, withCastByProp.project.sceneId, beforeCastProp, 'prop with castBy glow');

  // Verify frozen schema refuses whole-game.json
  assert.equal(FrozenBuiltScene.safeParse(wholeGameFixture()).success, false);
});

void test('Row 3: SwapSplit and splitAgain keep symbols and animation, and refuse portrait, look, overlay, own-picture shadow/glow, and prop', async t => {
  const f = await splitSetup(t);
  await f.until(() => f.job().state === 'completed');
  const scope = { ownerId: f.ownerId, projectId: f.projectId };

  // Run splitAgain once to get a second finished split
  const secondJob = f.db.write(tx => splitAgain(tx, f.project, { requestId: 'again-1', method: 'combined' }, true));
  for (let i = 0; i < 24 && ['queued', 'waiting', 'running'].includes(String(f.db.read(tx => tx.get('SELECT state FROM worker_jobs WHERE id=?', secondJob.id))?.state)); i++) {
    assert.ok(await f.turn());
  }

  // Add 4 symbols (with their variants) and an animation to the current scene
  const wg = wholeGameFixture();
  const symbolVariants = wg.variants.filter(v => wg.symbols!.some(s => s.variantId === v.id || s.shadow?.variantId === v.id));
  const store = f.store;
  for (const v of symbolVariants) {
    const files: { id: string; bytes: Buffer }[] = [{ id: v.id, bytes: await pngBytes(v.crop.output.width, v.crop.output.height) }];
    if (v.sourceId !== v.id && !f.db.read(tx => tx.get('SELECT 1 FROM artwork_files WHERE project=? AND id=?', f.projectId, v.sourceId))) {
      files.push({ id: v.sourceId, bytes: await pngBytes(v.crop.source.width, v.crop.source.height) });
    }
    await store.publish(f.projectId, {
      variant: v,
      prompt: 'symbol',
      provider: 'fixture',
      model: 'test',
      workflow: { id: 'test', version: '1' },
      settings: {},
      references: [],
      derivatives: [],
    }, files);
  }

  const baseScene = f.db.read(tx => openScene(tx, scope)).scene;
  assert.equal(baseScene.state, 'built');
  const withSymbolsAndAnim: BuiltScene = {
    ...baseScene,
    revisionId: 'with-sym-anim',
    variants: [...baseScene.variants, ...symbolVariants],
    symbols: wg.symbols,
    animation: wg.animation,
  };
  f.db.write(tx => {
    tx.run('INSERT INTO scene_revisions(scene, id, document) VALUES (?, ?, ?)',
      f.project.sceneId, withSymbolsAndAnim.revisionId, JSON.stringify(withSymbolsAndAnim));
  });

  // splitAgain succeeds on scene with symbols + animation and completes its worker job
  const thirdJob = f.db.write(tx => splitAgain(tx, f.project, { requestId: 'again-2', method: 'one-pass' }, true));
  assert.ok(thirdJob.id);
  for (let i = 0; i < 24 && ['queued', 'waiting', 'running'].includes(String(f.db.read(tx => tx.get('SELECT state FROM worker_jobs WHERE id=?', thirdJob.id))?.state)); i++) {
    assert.ok(await f.turn());
  }
  assert.equal(f.db.read(tx => tx.get('SELECT state FROM worker_jobs WHERE id=?', thirdJob.id))?.state, 'completed');
  assert.deepEqual(f.db.read(tx => openScene(tx, scope)).scene, withSymbolsAndAnim);

  // Swap splits back and forth using showSplit / editScene
  const { splits } = f.db.read(tx => finishedSplits(tx, scope));
  assert.ok(splits.length >= 2);
  const split2 = splits[1]!;
  const swapEdit: Edit = {
    type: 'SwapSplit',
    maskId: split2.maskId,
    layers: {
      background: split2.layers.background,
      ...(split2.layers.panel && { panel: { variant: split2.layers.panel } }),
      ...(split2.layers.frame && { frame: { variant: split2.layers.frame } }),
      foreground: split2.layers.foreground,
    },
  };
  const swapped = f.db.write(tx => editScene(tx, scope, {
    commandId: 'swap-1', expectedRevision: withSymbolsAndAnim.revisionId, target: 'reels', edit: swapEdit,
  }));
  assert.deepEqual(swapped.scene.symbols, wg.symbols);
  assert.deepEqual(swapped.scene.animation, wg.animation);
  for (const sv of symbolVariants) {
    assert.ok(swapped.scene.variants.some(v => v.id === sv.id), `kept symbol variant ${sv.id}`);
  }

  // Swap back via undo
  const swappedBack = f.db.write(tx => editScene(tx, scope, {
    commandId: 'swap-back', expectedRevision: swapped.scene.revisionId, ...swapped.inverse!,
  }));
  assert.deepEqual(swappedBack.scene.symbols, wg.symbols);
  assert.deepEqual(swappedBack.scene.animation, wg.animation);

  // Refusals for SwapSplit and splitAgain: portrait, look, overlay, own-picture shadow/glow, prop
  const refusalVariants: Array<[string, (s: BuiltScene) => BuiltScene]> = [
    ['portrait layout', s => ({
      ...s,
      layouts: { ...s.layouts, portrait: structuredClone(s.layouts.landscape) },
    })],
    ['look', s => ({
      ...s,
      looks: [{ id: 'bonus', name: 'Bonus', tints: { [s.hierarchy.elements.find(e => e.kind === 'background')!.id]: '#ff0000' } }],
    })],
    ['overlay', s => {
      const next = structuredClone(s);
      const group = next.hierarchy.elements.find(e => e.kind === 'group')!;
      if (group.kind === 'group') group.children.unshift('ov');
      const v0 = next.variants[0]!;
      next.hierarchy.elements.push({ id: 'ov', name: 'Overlay', kind: 'overlay', assetId: v0.assetId, variantId: v0.id });
      next.layouts.landscape.placements['ov'] = structuredClone(next.layouts.landscape.placements['reels']!);
      return next;
    }],
    ['own-picture shadow', s => {
      const next = structuredClone(s);
      const group = next.hierarchy.elements.find(e => e.kind === 'group')!;
      if (group.kind === 'group') group.children.push('sh');
      const v0 = next.variants[0]!;
      next.hierarchy.elements.push({ id: 'sh', name: 'Shadow', kind: 'shadow', tint: '#000000', assetId: v0.assetId, variantId: v0.id });
      next.layouts.landscape.placements['sh'] = structuredClone(next.layouts.landscape.placements['reels']!);
      return next;
    }],
    ['own-picture glow', s => {
      const next = structuredClone(s);
      const group = next.hierarchy.elements.find(e => e.kind === 'group')!;
      if (group.kind === 'group') group.children.push('gl');
      const v0 = next.variants[0]!;
      next.hierarchy.elements.push({ id: 'gl', name: 'Glow', kind: 'glow', tint: '#ffffff', assetId: v0.assetId, variantId: v0.id });
      next.layouts.landscape.placements['gl'] = structuredClone(next.layouts.landscape.placements['reels']!);
      return next;
    }],
    ['prop', s => {
      const next = structuredClone(s);
      const v0 = next.variants[0]!;
      next.hierarchy.roots.push('p1');
      next.hierarchy.elements.push(
        { id: 'p1', name: 'Prop', kind: 'prop', assetId: v0.assetId, variantId: v0.id, children: ['p1-art'] },
        { id: 'p1-art', name: 'Prop art', kind: 'artwork' },
      );
      next.layouts.landscape.placements['p1'] = structuredClone(next.layouts.landscape.placements['reels']!);
      next.layouts.landscape.placements['p1-art'] = structuredClone(next.layouts.landscape.placements['reels']!);
      return next;
    }],
  ];

  for (const [label, mutate] of refusalVariants) {
    const mutated = mutate(structuredClone(withSymbolsAndAnim));
    mutated.revisionId = 'rev-' + label.replace(/\s+/g, '-');
    f.db.write(tx => {
      tx.run('INSERT INTO scene_revisions(scene, id, document) VALUES (?, ?, ?)',
        f.project.sceneId, mutated.revisionId, JSON.stringify(mutated));
    });
    assert.equal(shownSplit(mutated, {}), undefined, `shownSplit returns undefined for ${label}`);
    assert.equal(showSplit(structuredClone(mutated), swapEdit), undefined, `showSplit returns undefined for ${label}`);

    const before = dbState(f.db, f.projectId, f.project.sceneId);
    assert.throws(
      () => f.db.write(tx => splitAgain(tx, f.project, { requestId: 'refuse-' + label, method: 'combined' }, true)),
      SplitRefused,
      `splitAgain refused for ${label}`,
    );
    assert.throws(
      () => f.db.write(tx => editScene(tx, scope, {
        commandId: 'refuse-swap-' + label.replace(/\s+/g, '-'), expectedRevision: mutated.revisionId, target: 'reels', edit: swapEdit,
      })),
      RevisionConflict,
      `SwapSplit refused for ${label}`,
    );
    assertUnchanged(f.db, f.projectId, f.project.sceneId, before, `split refusal for ${label}`);
  }

  // Repeating an already-submitted splitAgain requestId still returns the same job even after the scene gains portrait/overlay
  const replayed = f.db.write(tx => splitAgain(tx, f.project, { requestId: 'again-2', method: 'one-pass' }, true));
  assert.equal(replayed.id, thirdJob.id);
});
