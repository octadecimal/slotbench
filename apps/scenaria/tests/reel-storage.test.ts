import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import sharp from 'sharp';
import { ZodError } from 'zod';
import { renderBuild } from '../worker/build.ts';
import { backupPoint, restorePoint, validateInventory, type PrivateStore } from '../hosted/recovery.ts';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount, projectMigrations } from '../../../libs/scenaria/projects/index.ts';
import { frozen, requestRefinement } from '../../../libs/scenaria/refinements/index.ts';
import { verifiedReelMask } from '../../../libs/scenaria/revisions/mask.ts';
import { editScene, initialize, openScene, restore, RevisionConflict, RevisionMissing } from '../../../libs/scenaria/revisions/index.ts';
import { restoreScene, sameJson } from '../../../libs/scenaria/revisions/changes.ts';
import { composite, drawScene, EditCommand, LockError, ReelMaskError, SceneConflict, type Edit } from '../../../libs/scenaria/scene/index.ts';
import { layerScene, syntheticImages } from '../../../libs/scenaria/testing/index.ts';
import { badMasks, readBack } from './slot-fixture.ts';
import { seedArtwork } from './revision-fixture.ts';

const size = { width: 320, height: 180 };
/** An arch over the opening, with a two-step soft edge. */
const arch = Uint8Array.from({ length: size.width * size.height }, (_, i) => {
  const x = i % size.width - 160;
  const y = Math.floor(i / size.width);
  const edge = y - (10 + x * x / 400);
  return Math.abs(x) > 104 || y >= 156 || edge < 0 ? 0 : edge < 1 ? 128 : 255;
});

async function fixture(t: TestContext, maskSize = size, picture?: Buffer) {
  const dir = mkdtempSync(join(tmpdir(), 'reel-mask-'));
  const db = openDatabase(join(dir, 'scenaria.sqlite'));
  db.migrate(projectMigrations);
  const ownerId = db.write(tx => insertAccount(tx, 'artist', 'unused'));
  const { projectId, sceneId } = db.write(tx => createProject(tx, ownerId, { requestId: 'create', name: 'Garden' }).project);
  db.migrate(appMigrations);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { plan, command, alternate } = await seedArtwork(db, dir, projectId, sceneId);
  const store = artworkStore(db, join(dir, 'art'));
  // A mask is saved as one gray channel, beside the artwork that brought it.
  const bytes = picture ?? await sharp(arch, { raw: { ...size, channels: 1 } }).resize(maskSize).toColourspace('b-w').png().toBuffer();
  const id = 'left-with-mask';
  await store.publish(projectId, { variant: { ...alternate, id }, prompt: 'garden', provider: 'fixture', model: 'test',
    workflow: { id: 'test', version: '1' }, settings: {}, references: [], derivatives: ['reel-mask'] },
  [{ id, bytes: await sharp(syntheticImages().get('left-1'), { raw: { width: 40, height: 80, channels: 4 } }).png().toBuffer() },
    { id: 'reel-mask', bytes }]);
  const scope = { ownerId, projectId };
  const verifiedMaskId = await verifiedReelMask(store, projectId, 'reel-mask');
  const start = (maskId?: string) => {
    if (maskId !== undefined) command.document.grid.maskId = maskId;
    return db.write(tx => initialize(tx, scope, plan, command, 'prompt', verifiedMaskId ? { verifiedMaskId } : {})).scene;
  };
  return { db, dir, scope, store, start, alternate, document: command.document };
}

const fittedOpening = { x: 66, y: 30, width: 188, height: 126 };
const fitEdit = { type: 'SetGridOpening', opening: fittedOpening } satisfies Edit;

void test('the server rejects invalid or incompatible grid edits', async t => {
  const { db, scope, start } = await fixture(t);
  const first = start('reel-mask');
  const command = { commandId: 'invalid-grid', expectedRevision: first.revisionId, target: 'reels', edit: fitEdit };
  const attempt = (input: EditCommand) => db.write(tx => editScene(tx, scope, input));
  for (const [name, input] of Object.entries({
    'other target': { ...command, target: 'left' },
    'mismatched expected opening': { ...command, expected: fitEdit },
    'out of bounds': { ...command, edit: { ...fitEdit, opening: { ...fittedOpening, x: size.width } } },
    'fewer pixels than columns': { ...command, edit: { ...fitEdit, opening: { ...fittedOpening, width: 1 } } },
    'fewer pixels than rows': { ...command, edit: { ...fitEdit, opening: { ...fittedOpening, height: 1 } } },
  })) assert.throws(() => attempt(input), RevisionConflict, name);
  for (const opening of [{ ...fittedOpening, x: 66.5 }, { ...fittedOpening, extra: true }]) {
    assert.throws(() => attempt({ ...command, edit: { ...fitEdit, opening } }), ZodError);
  }
  const maskless = await fixture(t);
  const { revisionId } = maskless.start();
  assert.throws(() => maskless.db.write(tx => editScene(tx, maskless.scope, { ...command, expectedRevision: revisionId })), RevisionConflict);
  assert.deepEqual(db.read(tx => openScene(tx, scope)).scene, first);
});

void test('history restores grid and layer edits in both directions and honors locks and grid identity', () => {
  const before = layerScene();
  const after = structuredClone(before);
  after.grid.opening = { ...after.grid.opening, x: after.grid.opening.x + 1, width: after.grid.opening.width - 1 };
  after.layouts.landscape.placements.foreground!.visible = false;
  const apply = (from: typeof before, to: typeof before) => restoreScene(from, to, sameJson, 'restore', randomUUID);
  for (const [from, to] of [[before, after], [after, before]] as const) {
    const { scene, changes } = apply(from, to);
    assert.deepEqual(changes.map(change => change.edit.type), ['SetGridOpening', 'SetVisibility']);
    assert.deepEqual(scene, { ...to, revisionId: scene.revisionId });
  }
  // Another mask is another split, so restoring it starts with the swap. The server checks that the split is a saved one.
  const other = structuredClone(after);
  other.grid.maskId = 'other-mask';
  const swapped = apply(before, other);
  assert.deepEqual(swapped.changes.map(change => change.edit.type), ['SwapSplit', 'SetGridOpening', 'SetVisibility']);
  // The list of variants has no order of its own.
  const listed = (scene: typeof before) => ({ ...scene, revisionId: '', variants: scene.variants.toSorted((a, b) => a.id.localeCompare(b.id)) });
  assert.deepEqual(listed(swapped.scene), listed(other));
  for (const change of ['mask only before', 'symbols'] as const) {
    const from = structuredClone(before);
    const to = structuredClone(after);
    if (change === 'mask only before') delete to.grid.maskId;
    if (change === 'symbols') to.grid.symbols[0] = 'other-symbol';
    assert.throws(() => apply(from, to), SceneConflict, change);
  }
  {
    const from = structuredClone(before);
    const to = structuredClone(after);
    delete from.grid.maskId;
    delete to.grid.maskId;
    const maskless = apply(from, to);
    assert.deepEqual(maskless.changes.map(c => c.edit.type), ['SetReelWindows', 'SetVisibility']);
  }
  for (const id of ['reels', 'machine']) {
    const locked = structuredClone(before);
    locked.hierarchy.elements.find(element => element.id === id)!.lock = 'layout';
    assert.throws(() => apply(locked, after), LockError, id);
  }
});

void test('a grid edit rebases over a layer edit, conflicts with another grid edit, and verifies its receipt', async t => {
  const { db, scope, start } = await fixture(t);
  const first = start('reel-mask');
  const command = { commandId: 'fit-grid', expectedRevision: first.revisionId, target: 'reels', edit: fitEdit };
  const apply = (input: EditCommand) => db.write(tx => editScene(tx, scope, input));
  apply({ ...command, commandId: 'hide-left', target: 'left', edit: { type: 'SetVisibility', visible: false } });
  const result = apply(command);
  assert.equal(result.rebased, true);
  assert.equal(result.scene.layouts.landscape.placements.left?.visible, false);
  assert.deepEqual(result.scene.grid.opening, fittedOpening);
  assert.throws(() => apply({ ...command, commandId: 'competing-fit',
    edit: { ...fitEdit, opening: { ...fittedOpening, x: 67 } } }), RevisionConflict);
  validateInventory(db);
  db.write(tx => tx.run("UPDATE scene_receipts SET inverse=json_set(inverse,'$.expected.opening.x',67) WHERE command='fit-grid'"));
  assert.throws(() => validateInventory(db), RevisionMissing);
});

void test('a grid placement and its undo survive backup, replay, and history restore', async t => {
  const { db, dir, scope, start } = await fixture(t);
  const first = start('reel-mask');
  const opening = { x: 66, y: 30, width: 188, height: 126 };
  const apply = EditCommand.parse({ commandId: 'fit-grid', expectedRevision: first.revisionId,
    target: 'reels', edit: { type: 'SetGridOpening', opening } });
  const fitted = db.write(tx => editScene(tx, scope, apply));
  assert.deepEqual(fitted.scene.grid, { ...first.grid, opening });
  assert.ok(fitted.inverse);
  const inverse = fitted.inverse;
  const undo = db.write(tx => editScene(tx, scope, { ...inverse, commandId: 'undo-fit',
    expectedRevision: fitted.scene.revisionId }));
  assert.deepEqual(undo.scene.grid, first.grid);

  const files = new Map<string, Buffer>();
  const backup: PrivateStore = {
    async put(key, file) { files.set(key, await readFile(file)); },
    async get(key, file) { await writeFile(file, files.get(key)!); },
  };
  const id = await backupPoint(dir, backup);
  const target = join(dir, 'restored');
  mkdirSync(target);
  await restorePoint(id, target, backup);
  const recovered = openDatabase(join(target, 'scenaria.sqlite'));
  try {
    const reopened = recovered.read(tx => openScene(tx, scope)).scene;
    assert.equal(reopened.state, 'built');
    assert.deepEqual(reopened.grid, first.grid);
    assert.deepEqual(recovered.write(tx => editScene(tx, scope, apply)), fitted);
    const restored = recovered.write(tx => restore(tx, scope, { commandId: 'restore-fit',
      expectedRevision: undo.scene.revisionId, revisionId: fitted.scene.revisionId }));
    assert.deepEqual(restored.scene.grid, fitted.scene.grid);
    validateInventory(recovered);
  } finally { recovered.close(); }
});

void test('a saved reel mask cuts the reels the worker draws, and survives edits and recovery checks', async t => {
  const { db, scope, store, start } = await fixture(t);
  const first = start('reel-mask');
  const images = new Map([...syntheticImages(), ['reel-mask', readBack(arch)]]);
  for (const offset of [0, 0.5]) {
    const { rgba } = await renderBuild(store, first, offset);
    assert.ok(Buffer.from(rgba).equals(composite(size, drawScene(first, offset).sprites, images)));
  }
  const { scene } = db.write(tx => editScene(tx, scope, { commandId: 'move', expectedRevision: first.revisionId,
    target: 'left', edit: { type: 'MoveElement', position: { x: 30, y: 164 } } }));
  assert.deepEqual(scene.grid, first.grid);
  assert.deepEqual(db.read(tx => openScene(tx, scope)).scene, scene);
  validateInventory(db);
});

void test('a prop in a scene with a reel mask can still be refined', async t => {
  const { db, scope, start } = await fixture(t);
  const { revisionId } = start('reel-mask');
  const { id } = db.write(tx => requestRefinement(tx, scope, { requestId: 'blue', payload: { kind: 'refine',
    elementId: 'left', variantId: 'left-1', revisionId, change: { kind: 'prompt', prompt: 'Weathered blue metal' } } }));
  assert.equal(db.read(tx => frozen(tx, scope.projectId, id)).grid.maskId, 'reel-mask');
});

void test('a scene cannot name a missing reel mask or one of another size', async t => {
  const missing = await fixture(t);
  assert.throws(() => missing.start('absent'), RevisionMissing);
  const small = await fixture(t, { width: 160, height: 90 });
  assert.throws(() => small.start('reel-mask'), RevisionMissing);
});

void test('a scene cannot use the reel mask of another project', async t => {
  const { db, scope, store, start, alternate } = await fixture(t);
  const other = db.write(tx => createProject(tx, scope.ownerId, { requestId: 'other', name: 'Other' }).project);
  const png = (channels: 1 | 4, width: number, height: number) =>
    sharp(new Uint8Array(width * height * channels).fill(255), { raw: { width, height, channels } }).png().toBuffer();
  await store.publish(other.projectId, { variant: { ...alternate, id: 'theirs', sourceId: 'their-source', maskId: 'their-cutout',
    effects: { shadow: 'their-shadow', glow: 'their-glow' } }, prompt: 'garden', provider: 'fixture', model: 'test',
  workflow: { id: 'test', version: '1' }, settings: {}, references: [], derivatives: ['their-mask'] },
  [...await Promise.all(['theirs', 'their-cutout', 'their-shadow', 'their-glow'].map(async id => ({ id, bytes: await png(4, 40, 80) }))),
    { id: 'their-source', bytes: await png(4, 320, 180) }, { id: 'their-mask', bytes: await png(1, 320, 180) }]);
  assert.throws(() => start('their-mask'), RevisionMissing);
});

void test('the worker refuses a reel mask that is not a solid gray picture', async t => {
  for (const [name, picture] of Object.entries(await badMasks(size))) {
    const { store, start, document } = await fixture(t, size, picture);
    assert.throws(() => start('reel-mask'), RevisionMissing, name);
    await assert.rejects(renderBuild(store, document), ReelMaskError, name);
  }
});
