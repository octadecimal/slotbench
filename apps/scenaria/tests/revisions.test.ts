import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { z } from 'zod';
import { BuiltScene } from '../../../libs/scenaria/contracts/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { eventsAfter, openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount, projectMigrations } from '../../../libs/scenaria/projects/index.ts';
import {
  compareRevision, editScene, history, initialize, openScene, restore, RevisionConflict,
  RevisionMissing, snapshot,
} from '../../../libs/scenaria/revisions/index.ts';
import { manualIdleMs } from '../../../libs/scenaria/revisions/changes.ts';
import { EditCommand, LockError, type Edit } from '../../../libs/scenaria/scene/index.ts';
import { seedArtwork } from './revision-fixture.ts';

async function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'revision-'));
  const path = join(dir, 'test.sqlite');
  const db = openDatabase(path);
  db.migrate(projectMigrations);
  const ownerId = db.write(tx => insertAccount(tx, 'artist', 'unused'));
  const { projectId, sceneId } = db.write(tx => createProject(tx, ownerId, {
    requestId: 'create', name: 'Garden',
  }).project);
  db.migrate(appMigrations);
  const other = openDatabase(path);
  other.migrate(appMigrations);
  t.after(() => {
    db.close();
    other.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const scope = { ownerId, projectId };
  const { plan, command, alternate } = await seedArtwork(db, dir, projectId, sceneId);
  const start = () => db.write(tx => initialize(tx, scope, plan, command, 'prompt-1'));
  const read = () => other.read(tx => openScene(tx, scope));
  const save = (commandId: string, expectedRevision: string, edit: Edit, target = 'left') =>
    db.write(tx => editScene(tx, scope, { commandId, expectedRevision, target, edit }));
  return { db, other, scope, path, projectId, start, save, read, alternate, command, plan };
}

const move = { type: 'MoveElement', position: { x: 10, y: 12 } } as const;
const hide = { type: 'SetVisibility', visible: false } as const;

void test('initialization retries match the committed JSON document', async t => {
  const { command, start, read } = await fixture(t);
  command.document.layouts.landscape.placements.left!.position.x = -0;
  const first = start();
  assert.deepEqual(start(), first);
  assert.deepEqual(read(), { scene: first.scene, cursor: 1 });
});

for (const [name, fields] of [
  ['undefined optional field', { edit: move, expected: undefined }],
  ['negative zero', { edit: { type: 'MoveElement', position: { x: -0, y: 1 } } }],
] as const) {
  void test('replaying an edit matches its JSON receipt with ' + name, async t => {
    const { db, scope, start, read } = await fixture(t);
    const input = { commandId: 'move', expectedRevision: start().scene.revisionId, target: 'left', ...fields };
    const apply = () => db.write(tx => editScene(tx, scope, input));
    const first = apply();
    assert.deepEqual(apply(), first);
    assert.deepEqual(db.write(tx => editScene(tx, scope, EditCommand.parse(JSON.parse(JSON.stringify(input))))), first);
    assert.deepEqual(read(), { scene: first.scene, cursor: 2 });
  });
}

void test('a stale manual edit hitting a lock returns the saved scene before offering confirmation', async t => {
  const { start, save, read } = await fixture(t);
  const locked = save('lock', start().scene.revisionId, { type: 'SetLock', lock: 'all' }).scene;
  const saved = save('right', locked.revisionId, move, 'right').scene;
  assert.throws(() => save('late', locked.revisionId, move), (error: unknown) =>
    error instanceof RevisionConflict && error.saved.revisionId === saved.revisionId);
  assert.throws(() => save('reviewed', saved.revisionId, move), (error: unknown) =>
    error instanceof LockError && !!error.confirmation);
  assert.deepEqual(read(), { scene: saved, cursor: 3 });
});

void test('restore preserves current locks and leaves lock changes to explicit artist commands', async t => {
  const { db, scope, start, save, read } = await fixture(t);
  const first = start().scene;
  const moved = save('move', first.revisionId, move, 'right').scene;
  const locked = save('lock', moved.revisionId, { type: 'SetLock', lock: 'all' }).scene;
  const review = db.read(tx => compareRevision(tx, scope, first.revisionId));
  assert.deepEqual(review.changes, [{ target: 'right', edit: {
    type: 'MoveElement', position: first.layouts.landscape.placements.right!.position,
  } }]);
  const restored = db.write(tx => restore(tx, scope, {
    commandId: 'restore', revisionId: first.revisionId, expectedRevision: locked.revisionId,
  })).scene;
  assert.deepEqual(restored, { ...first, hierarchy: locked.hierarchy, revisionId: restored.revisionId });
  assert.throws(() => save('protected', restored.revisionId, hide), LockError);
  const unlocked = save('unlock', restored.revisionId, { type: 'SetLock', lock: null }).scene;
  const again = db.write(tx => restore(tx, scope, {
    commandId: 'again', revisionId: locked.revisionId, expectedRevision: unlocked.revisionId,
  })).scene;
  assert.deepEqual(again, { ...moved, revisionId: again.revisionId });
  assert.deepEqual(read(), { scene: again, cursor: 6 });
});

void test('competing writers serialize on one head and return the winner to the loser', async t => {
  const { path, scope, start, read } = await fixture(t);
  const expectedRevision = start().scene.revisionId;
  const contenders = [10, 20].map(x => {
    const command = { commandId: 'move-' + x, expectedRevision, target: 'left',
      edit: { type: 'MoveElement', position: { x, y: 0 } } };
    const worker = new Worker(new URL('./revision-contender.ts', import.meta.url),
      { workerData: { path, scope, command } });
    return { worker, ready: once(worker, 'message'), exit: once(worker, 'exit') };
  });
  await Promise.all(contenders.map(c => c.ready));
  const results = await Promise.all(contenders.map(async ({ worker, exit }) => {
    const reply = once(worker, 'message');
    worker.postMessage('go');
    const result = z.object({ committed: z.boolean(), scene: BuiltScene }).parse((await reply)[0]);
    assert.deepEqual(await exit, [0]);
    return result;
  }));
  assert.equal(results.filter(r => r.committed).length, 1);
  for (const result of results) assert.deepEqual(read(), { scene: result.scene, cursor: 2 });
});

void test('an event write failure rolls back the new head and frees its command ID for retry', async t => {
  const { db, start, save, read } = await fixture(t);
  const { scene } = start();
  db.write(tx => tx.run(`CREATE TRIGGER fail_event BEFORE INSERT ON event_journal
    BEGIN SELECT RAISE(ABORT,'journal unavailable'); END`));
  assert.throws(() => save('move', scene.revisionId, move), /journal unavailable/);
  assert.deepEqual(read(), { scene, cursor: 1 });
  db.write(tx => tx.run('DROP TRIGGER fail_event'));
  assert.deepEqual(read().scene, scene);
  const retry = save('move', scene.revisionId, move);
  assert.deepEqual(read(), { scene: retry.scene, cursor: 2 });
});

void test('worker rollback, exact replay and a fresh connection recover one ordered scene and event per save', async t => {
  const { db, scope, projectId, path, start, save, read, command, plan } = await fixture(t);
  assert.throws(() => db.write(tx => {
    initialize(tx, scope, plan, command, 'prompt-1');
    assert.equal(read().scene.state, 'unbuilt');
    throw new Error('checkpoint failed');
  }), /checkpoint failed/);
  assert.equal(read().cursor, 0);
  assert.deepEqual(db.read(tx => history(tx, scope)), []);
  const first = start();
  const base = first.scene.revisionId;
  const second = save('move', base, move);
  const last = save('order', second.scene.revisionId, {
    type: 'ReorderElement', siblings: first.scene.hierarchy.roots.toReversed(),
  });
  assert.deepEqual(start(), first);
  assert.deepEqual(save('move', base, move), second);
  assert.throws(() => save('move', base, hide), RevisionConflict);
  const fresh = openDatabase(path);
  try {
    assert.deepEqual(fresh.read(tx => openScene(tx, scope)), { scene: last.scene, cursor: 3 });
    const events = fresh.read(tx => eventsAfter(tx, projectId, 0));
  assert.deepEqual(events.map((e): unknown => JSON.parse(e.payload)), [first, second, last].map(({ scene }) =>
      ({ type: 'revision', revisionId: scene.revisionId, sceneId: scene.sceneId })));
  } finally {
    fresh.close();
  }
});

void test('independent late art survives movement, competing choices and overlapping or unknown bases conflict', async t => {
  const { other, scope, start, save, read, alternate } = await fixture(t);
  const base = start().scene.revisionId;
  save('move', base, move);
  const choose = { type: 'SelectVariant', variantId: alternate.id, variant: alternate } as const;
  const next = other.write(tx => editScene(tx, scope,
    { commandId: 'art', expectedRevision: base, target: 'left', edit: choose },
    { actor: 'director', promptId: 'prompt-2' }));
  assert.deepEqual(next.scene.layouts.landscape.placements.left!.position, move.position);
  for (const edit of [move, { type: 'SelectVariant', variantId: 'left-1' } as const]) {
    assert.throws(() => save('late', base, edit), (e: unknown) =>
      e instanceof RevisionConflict && e.saved.revisionId === next.scene.revisionId);
  }
  assert.throws(() => save('unknown', 'unknown', hide), RevisionConflict);
  assert.equal(read().cursor, 3);
  const independent = save('other', base, hide, 'right');
  assert.equal(independent.scene.layouts.landscape.placements.right!.visible, false);
  assert.equal(independent.scene.variants.at(-1)?.id, alternate.id);
});

void test('validate every variant including inactive bindings, masks, sources and linked effects', async t => {
  const { db, scope, start, command, plan, alternate, save, read } = await fixture(t);
  assert.throws(() => db.write(tx => initialize(tx, scope, { ...plan, conceptId: 'foreign' }, command,
    'prompt-1')), RevisionMissing);
  for (const patch of [{ id: 'foreign' }, { maskId: 'foreign' }, { sourceId: 'foreign' },
    { effects: { ...alternate.effects!, glow: 'foreign' } }, { pivot: { x: 1, y: 1 } }]) {
    const input = structuredClone(command);
    input.document.variants.push({ ...alternate, ...patch });
    assert.throws(() => db.write(tx => initialize(tx, scope, plan, input, 'prompt-1')), RevisionMissing);
  }
  const base = start().scene.revisionId;
  assert.throws(() => save('bad', base, { type: 'SelectVariant', variantId: alternate.id,
    variant: { ...alternate, maskId: 'foreign' } }), RevisionMissing);
  const stranger = { ...scope, ownerId: 'other' };
  assert.throws(() => db.read(tx => history(tx, stranger)), RevisionMissing);
  assert.throws(() => db.read(tx => compareRevision(tx, stranger, base)), RevisionMissing);
  assert.equal(read().cursor, 1);
});

void test('restoring registered pivots, sprite order and effects uses only one new revision', async t => {
  const { db, scope, start, save, alternate, read } = await fixture(t);
  const original = start().scene;
  const pivot = save('pivot', original.revisionId, {
    type: 'SetPivot', variantId: 'left-1', pivot: { x: 3, y: 7 },
  }).scene;
  const selected = save('choose', pivot.revisionId, {
    type: 'SelectVariant', variantId: alternate.id, variant: alternate,
  }).scene;
  const tint = save('effect', selected.revisionId, {
    type: 'AdjustEffect', tint: '#112233', opacity: 0.2,
  }, 'left-shadow').scene;
  const reordered = save('order', tint.revisionId, {
    type: 'ReorderElement', siblings: ['left-shadow', 'left-glow', 'left-art'],
  }, 'left-shadow').scene;
  const restored = db.write(tx => restore(tx, scope, { commandId: 'reset', revisionId: original.revisionId,
    expectedRevision: reordered.revisionId })).scene;
  assert.deepEqual(restored, { ...original, variants: selected.variants, revisionId: restored.revisionId });
  assert.deepEqual(read(), { scene: restored, cursor: 6 });
});

void test('restore an inactive pivot without selecting locked artwork', async t => {
  const { db, scope, start, save, alternate } = await fixture(t);
  const original = start().scene;
  const selected = save('choose', original.revisionId, {
    type: 'SelectVariant', variantId: alternate.id, variant: alternate,
  }).scene;
  const locked = save('lock', selected.revisionId, { type: 'SetLock', lock: 'artwork' }).scene;
  const changed = db.write(tx => editScene(tx, scope, {
    commandId: 'guarded', expectedRevision: locked.revisionId, target: 'left',
    edit: { type: 'SetPivot', variantId: 'left-1', pivot: { x: 4, y: 12 } },
    expected: { type: 'SetPivot', variantId: 'left-1', pivot: null },
  })).scene;
  const restored = db.write(tx => restore(tx, scope, { commandId: 'reset', revisionId: locked.revisionId,
    expectedRevision: changed.revisionId })).scene;
  assert.deepEqual(restored, { ...locked, revisionId: restored.revisionId });
});

void test('group manual saves after idle, keep prompt and named points, restore in both directions', async t => {
  const { db, scope, start, save, read, alternate } = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: 10000 });
  const first = start().scene;
  const a = save('a', first.revisionId, move).scene;
  const b = save('b', a.revisionId, hide).scene;
  const list = () => db.read(tx => history(tx, scope));
  assert.deepEqual(list().map(p => p.kind), ['prompt']);
  t.mock.timers.tick(manualIdleMs);
  assert.deepEqual(list().map(p => p.revisionId), [b.revisionId, first.revisionId]);
  const name = { commandId: 'named', expectedRevision: b.revisionId, name: 'Before' };
  const named = db.write(tx => snapshot(tx, scope, name));
  const c = db.write(tx => editScene(tx, scope, { commandId: 'variant', expectedRevision: b.revisionId,
    target: 'left', edit: { type: 'SelectVariant', variantId: alternate.id, variant: alternate } },
  { actor: 'director', promptId: 'prompt-2' })).scene;
  assert.deepEqual(db.write(tx => snapshot(tx, scope, name)), named);
  assert.deepEqual(list().map(p => p.kind), ['prompt', 'named', 'manual', 'prompt']);
  const review = db.read(tx => compareRevision(tx, scope, first.revisionId));
  assert.deepEqual(review.current, c);
  assert.deepEqual(review.target, first);
  assert.equal(review.changes?.length, 3);
  const request = { commandId: 'restore', expectedRevision: c.revisionId, revisionId: first.revisionId };
  const restored = db.write(tx => restore(tx, scope, request));
  assert.notEqual(restored.scene.revisionId, first.revisionId);
  assert.deepEqual(restored.scene, { ...first, revisionId: restored.scene.revisionId, variants: c.variants });
  const newer = db.write(tx => restore(tx, scope, { commandId: 'recover', expectedRevision: restored.scene.revisionId,
    revisionId: c.revisionId }));
  assert.deepEqual(newer.scene, { ...c, revisionId: newer.scene.revisionId });
  assert.deepEqual(db.write(tx => restore(tx, scope, request)), restored);
  assert.equal(read().cursor, 6);
});

void test('restore cannot overwrite a changed head, bypass a lock or partly restore incompatible structure', async t => {
  const { db, scope, start, save, read } = await fixture(t);
  const base = start().scene.revisionId;
  const a = save('a', base, move);
  const b = save('b', a.scene.revisionId, hide, 'right');
  const locked = save('lock', b.scene.revisionId, { type: 'SetLock', lock: 'all' }, 'right');
  const revert = (expectedRevision: string) => db.write(tx => restore(tx, scope, {
    commandId: 'restore', expectedRevision, revisionId: base,
  }));
  assert.throws(() => revert(b.scene.revisionId), RevisionConflict);
  assert.throws(() => revert(locked.scene.revisionId), LockError);
  assert.deepEqual(read(), { scene: locked.scene, cursor: 4 });
  const unlocked = save('unlock', locked.scene.revisionId, { type: 'SetLock', lock: null }, 'right');
  db.write(tx => tx.run("UPDATE scene_revisions SET document=json_set(document,'$.layouts.landscape.size.width',1280) WHERE id=?", base));
  assert.throws(() => revert(unlocked.scene.revisionId), RevisionConflict);
  assert.deepEqual(read(), { scene: unlocked.scene, cursor: 5 });
});

void test('the receipt identifies a rebase even after intervening edits cancel out and the response is lost', async t => {
  const { start, save } = await fixture(t);
  const base = start().scene.revisionId;
  const hidden = save('hide', base, hide, 'right').scene;
  save('show', hidden.revisionId, { type: 'SetVisibility', visible: true }, 'right');
  const applied = save('move', base, move);
  assert.equal(applied.rebased, true);
  save('later', applied.scene.revisionId, hide, 'right');
  assert.deepEqual(save('move', base, move), applied);
  assert.deepEqual(save('hide', base, hide, 'right').scene, hidden);
  assert.ok(!save('hide', base, hide, 'right').rebased);
});
