import assert from 'node:assert/strict';
import test from 'node:test';
import { BuiltScene } from '../../../libs/scenaria/contracts/index.ts';
import { approval, scene, unbuilt } from '../../../libs/scenaria/testing/index.ts';
import {
  applyEdit, initializeScene, LockError, SceneConflict, type Edit, type EditCommand,
} from '../../../libs/scenaria/scene/index.ts';

test('round trips instance locks and pivot adjustments only for variants of that asset', () => {
  const document = scene();
  const left = document.hierarchy.elements.find(e => e.id === 'left')!;
  const pivot = { x: 8, y: 62 };
  Object.assign(left, { lock: 'layout', pivots: { 'left-1': pivot } });
  assert.deepEqual(BuiltScene.parse(document), document);
  Object.assign(left, { pivots: { 'right-1': pivot } });
  assert.equal(BuiltScene.safeParse(document).success, false);
});
const artist = { actor: 'artist', revisionId: 'v2' } as const;
const director = { actor: 'director', revisionId: 'v3' } as const;
const move = { type: 'MoveElement', position: { x: 100, y: 99 } } as const;
function command(target: string, edit: Edit, expectedRevision = 'v1'): EditCommand {
  return { commandId: 'c1', expectedRevision, target, edit };
}

test('initialization binds a validated tree to the current approval and unbuilt identity once', () => {
  const document = scene();
  const init = { type: 'InitializeScene', commandId: 'build', approvalId: approval.approvalId,
    planRevision: 1, document } as const;
  const result = initializeScene(unbuilt, approval, init, director);
  assert.deepEqual(result.scene, { ...document, revisionId: 'v3' });
  assert.equal(result.actor, 'director');
  assert.equal(result.commandId, 'build');
  assert.throws(() => initializeScene(result.scene, approval, init, director));
  assert.throws(() => initializeScene({ ...unbuilt, projectId: 'other' }, approval, init, director));
  assert.throws(() => initializeScene(unbuilt, { ...approval, approvalId: 'new' }, init, director));
  assert.throws(() => initializeScene(unbuilt, { ...approval, planRevision: 2 }, init, director));
  const missingSymbol = scene();
  missingSymbol.grid.symbols[0] = 'unavailable';
  assert.throws(() => initializeScene(unbuilt, { ...approval, grid: missingSymbol.grid },
    { ...init, document: missingSymbol }, director));
  for (const mutate of [
    (d: BuiltScene) => d.hierarchy.roots.reverse(),
    (d: BuiltScene) => d.grid.symbols.reverse(),
    (d: BuiltScene) => { delete d.variants[0]!.effects; },
    (d: BuiltScene) => { d.variants[0]!.assetId = 'wrong'; },
  ]) {
    const invalid = scene();
    mutate(invalid);
    assert.throws(() => initializeScene(unbuilt, approval, { ...init, document: invalid }, director));
  }
});

test('manual undo and redo preserve automatic artwork and reject overlapping edits', () => {
  const original = scene();
  const moved = applyEdit(original, command('frame', move), artist);
  assert.deepEqual(original, scene());
  assert.equal(moved.actor, 'artist');
  const variant = { ...original.variants[0]!, id: 'new-art' };
  const changed = applyEdit(moved.scene, command('left', {
    type: 'SelectVariant', variantId: variant.id, variant,
  }, 'v2'), director);
  const undo = { ...moved.inverse, expectedRevision: 'v3', commandId: 'undo' };
  const undone = applyEdit(changed.scene, undo, { ...artist, revisionId: 'v4' });
  assert.deepEqual(undone.scene.layouts, original.layouts);
  const redone = applyEdit(undone.scene, {
    ...undone.inverse, expectedRevision: 'v4', commandId: 'redo',
  }, { ...artist, revisionId: 'v5' });
  assert.deepEqual(redone.scene, { ...changed.scene, revisionId: 'v5' });
  const other = applyEdit(moved.scene, command('frame', {
    ...move, position: { x: 0, y: 10 },
  }, 'v2'), director);
  assert.throws(() => applyEdit(other.scene, undo, artist), SceneConflict);
  assert.throws(() => applyEdit(changed.scene, command('left', move), artist), SceneConflict);
});

test('order is a sibling permutation, never an implicit reparent', () => {
  const doc = scene(true);
  const order = { type: 'ReorderElement', siblings: ['right', 'left'] } as const;
  const reordered = applyEdit(doc, command('left', { ...order, siblings: [...order.siblings] }), artist);
  assert.deepEqual(reordered.scene.hierarchy.elements.find(e => e.kind === 'group')!.children, order.siblings);
  for (const siblings of [['frame', 'left'], ['pair', 'left'], ['right', 'right'], ['left']]) {
    assert.throws(() => applyEdit(doc, command('left', { ...order, siblings }), artist));
  }
});

test('ancestor override confirms exactly one manual command and retains each lock', () => {
  const doc = scene(true);
  const locked = applyEdit(doc, command('pair', { type: 'SetLock', lock: 'layout' }), artist).scene;
  const nudge = command('left-glow', move, 'v2');
  const manual = { ...artist, revisionId: 'v3' };
  let confirmation: string | undefined;
  assert.throws(() => applyEdit(locked, nudge, manual), (e: unknown) => {
    assert.ok(e instanceof LockError);
    confirmation = e.confirmation;
    return true;
  });
  assert.ok(confirmation);
  const confirmed = { ...manual, confirmation };
  assert.throws(() => applyEdit(locked, { ...nudge, target: 'right-glow' }, confirmed), LockError);
  assert.throws(() => applyEdit(locked, { ...nudge, commandId: 'other' }, confirmed), LockError);
  assert.throws(() => applyEdit(locked, nudge, { ...director, confirmation }), LockError);
  const moved = applyEdit(locked, nudge, confirmed).scene;
  assert.equal(moved.hierarchy.elements.find(e => e.id === 'pair')!.lock, 'layout');
  assert.throws(() => applyEdit(moved, nudge, { ...confirmed, revisionId: 'v4' }), SceneConflict);
  assert.throws(() => applyEdit(moved, { ...nudge, expectedRevision: 'v3' }, {
    ...confirmed, revisionId: 'v4',
  }), LockError);
  assert.throws(() => applyEdit(locked, command('pair', { type: 'SetLock', lock: null }, 'v2'), director));
});

test('artwork and layout locks distinguish tint and placement, including mixed adjustments', () => {
  const doc = scene();
  const prop = doc.hierarchy.elements.find(e => e.id === 'left')!;
  const tint = { type: 'AdjustEffect', tint: '#336699' } as const;
  const resize = { type: 'ResizeElement', scaleX: 2, scaleY: 3 } as const;
  for (const lock of ['artwork', 'layout', 'all'] as const) {
    prop.lock = lock;
    const recolor = () => applyEdit(doc, command('left-glow', tint), director);
    const scale = () => applyEdit(doc, command('left', resize), director);
    if (lock === 'layout') assert.doesNotThrow(recolor);
    else assert.throws(recolor, LockError);
    if (lock === 'artwork') assert.doesNotThrow(scale);
    else assert.throws(scale, LockError);
    assert.throws(() => applyEdit(doc, command('left-glow', { ...tint, opacity: 0.2 }), director), LockError);
  }
});

test('effect inverses touch only the edited fields on the same sprite', () => {
  const doc = scene();
  const adjusted = applyEdit(doc, command('right-shadow', { type: 'AdjustEffect', opacity: 0.1 }), artist);
  const colored = applyEdit(adjusted.scene, command('right-shadow', {
    type: 'AdjustEffect', tint: '#123456',
  }, 'v2'), director);
  const undone = applyEdit(colored.scene, {
    ...adjusted.inverse, expectedRevision: 'v3', commandId: 'undo',
  }, artist);
  assert.deepEqual(undone.scene.layouts, doc.layouts);
  assert.deepEqual(undone.scene.hierarchy, colored.scene.hierarchy);
  assert.throws(() => applyEdit(doc, command('frame', { type: 'AdjustEffect', opacity: 0.5 }), artist));
  assert.throws(() => applyEdit(doc, command('left', { type: 'SelectVariant', variantId: 'right-1' }), artist));
});
test('single-axis resize undo preserves later changes on the other axis', () => {
  const stretched = applyEdit(scene(), command('left', { type: 'ResizeElement', scaleX: 2 }), artist);
  const taller = applyEdit(stretched.scene, command('left', { type: 'ResizeElement', scaleY: 3 }, 'v2'), director);
  const restored = applyEdit(taller.scene, { ...stretched.inverse, expectedRevision: 'v3', commandId: 'undo' },
    { ...artist, revisionId: 'v4' });
  const left = restored.scene.layouts.landscape.placements.left!;
  assert.equal(left.scaleX, 1);
  assert.equal(left.scaleY, 3);
  assert.throws(() => applyEdit(scene(), command('left', { type: 'ResizeElement' }), artist));
});

test('a selected variant cannot bypass a locked child or replace an existing variant record', () => {
  const document = scene();
  const variant = { ...document.variants[0]!, id: 'other' };
  const select = command('left', { type: 'SelectVariant', variantId: variant.id, variant });
  const sprite = document.hierarchy.elements.find(e => e.id === 'left-shadow')!;
  sprite.lock = 'artwork';
  assert.throws(() => applyEdit(document, select, director), LockError);
  delete sprite.lock;
  const selected = applyEdit(document, select, director);
  assert.throws(() => applyEdit(selected.scene, { ...select, expectedRevision: 'v3' }, artist), SceneConflict);
});

test('parent placement and visibility protect nested layout locks, including effect children', () => {
  const doc = scene(true);
  const shadow = doc.hierarchy.elements.find(e => e.id === 'left-shadow')!;
  const edits = [
    command('pair', move),
    command('pair', { type: 'ResizeElement', scaleY: 2 }),
    command('pair', { type: 'SetVisibility', visible: false }),
    command('left', { type: 'SetPivot', variantId: 'left-1', pivot: { x: 10, y: 10 } }),
    command('frame', { type: 'ReorderElement', siblings: ['frame', 'pair', 'reels', 'plate'] }),
  ];
  for (const edit of edits) {
    shadow.lock = 'artwork';
    assert.doesNotThrow(() => applyEdit(doc, edit, director));
    for (const lock of ['layout', 'all'] as const) {
      shadow.lock = lock;
      assert.throws(() => applyEdit(doc, edit, director), LockError);
      assert.throws(() => applyEdit(doc, edit, artist), (error: unknown) => {
        assert.ok(error instanceof LockError && error.confirmation);
        const result = applyEdit(doc, edit, { ...artist, confirmation: error.confirmation });
        assert.equal(result.scene.hierarchy.elements.find(e => e.id === shadow.id)!.lock, lock);
        return true;
      });
    }
  }
});

test('order protects an unmoved middle sibling when others cross it, but allows unrelated permutations', () => {
  const doc = scene();
  doc.hierarchy.elements.find(e => e.id === 'frame')!.lock = 'layout';
  const reorder = (siblings: string[]) => applyEdit(doc, command('left', { type: 'ReorderElement', siblings }), director);
  assert.throws(() => reorder(['plate', 'right', 'frame', 'reels', 'left']), LockError);
  assert.doesNotThrow(() => reorder(['right', 'left', 'frame', 'plate', 'reels']));
});

test('invalid or conflicting commands fail before proposing any lock override', () => {
  const doc = scene();
  doc.hierarchy.elements.find(e => e.id === 'left')!.lock = 'all';
  const invalid = [
    command('left', { type: 'ReorderElement', siblings: ['missing'] }),
    command('left', { type: 'AdjustEffect', opacity: 1 }),
    command('left', { type: 'SelectVariant', variantId: 'right-1' }),
    { ...command('left', move), expected: move },
  ];
  for (const edit of invalid) assert.throws(() => applyEdit(doc, edit, artist), SceneConflict);
});

test('missing, foreign and incomplete variant bindings are scene conflicts', () => {
  const doc = scene();
  const variant = { ...doc.variants[0]!, id: 'bad' };
  delete variant.effects;
  for (const selection of [{ variantId: 'absent' }, { variantId: 'right-1' }, { variantId: variant.id, variant }]) {
    assert.throws(() => applyEdit(doc, command('left', { type: 'SelectVariant', ...selection }), artist), SceneConflict);
  }
});

test('guarded pivot undo and redo edit the original variant without selecting it again', () => {
  const doc = scene();
  const pivot = { x: 3, y: 8 };
  const adjust = command('left', { type: 'SetPivot', variantId: 'left-1', pivot });
  const moved = applyEdit(doc, adjust, artist);
  const variant = { ...doc.variants[0]!, id: 'new' };
  const switched = applyEdit(moved.scene, command('left', {
    type: 'SelectVariant', variantId: variant.id, variant,
  }, 'v2'), director);
  const undo = { ...moved.inverse, commandId: 'undo', expectedRevision: 'v3' };
  const undone = applyEdit(switched.scene, undo, { ...artist, revisionId: 'v4' });
  const prop = undone.scene.hierarchy.elements.find(e => e.kind === 'prop' && e.id === 'left');
  assert.ok(prop && 'variantId' in prop);
  assert.equal(prop.variantId, 'new');
  assert.equal(prop.pivots, undefined);
  const redone = applyEdit(undone.scene, { ...undone.inverse, commandId: 'redo', expectedRevision: 'v4' },
    { ...artist, revisionId: 'v5' });
  assert.deepEqual(redone.scene.hierarchy, switched.scene.hierarchy);
  assert.throws(() => applyEdit(switched.scene, { ...adjust, expectedRevision: 'v3' }, artist), SceneConflict);
  const old = switched.scene.hierarchy.elements.find(e => e.id === 'left')!;
  Object.assign(old, { pivots: { 'left-1': { x: 4, y: 7 } } });
  assert.throws(() => applyEdit(switched.scene, undo, artist), SceneConflict);
});
