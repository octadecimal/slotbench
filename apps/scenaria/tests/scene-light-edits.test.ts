import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { prepareSceneDrawing, drawScene } from '@slotbench/scene';
import { BuiltScene } from '../../../libs/scenaria/contracts/index.ts';
import { independent, restorable, restoreScene, sameJson, type Change } from '../../../libs/scenaria/revisions/changes.ts';
import { applyEdit, EditCommand, LockError, type Edit } from '../../../libs/scenaria/scene/index.ts';
import { readSceneLight } from '../../../libs/scenaria/scene/lights.ts';
import { syntheticScene, withDaylight } from '../tools/scene-light/synthetic.ts';

function fixture() {
  const fixture = new URL(import.meta.resolve('@slotbench/scene/fixtures/whole-game.json'));
  return BuiltScene.parse(JSON.parse(readFileSync(fixture, 'utf8')));
}

function apply(scene: BuiltScene, target: string, edit: Edit, expected?: EditCommand['expected']) {
  const revisionId = scene.revisionId + '-next';
  return applyEdit(scene, { target, edit, expected, expectedRevision: scene.revisionId, commandId: revisionId },
    { actor: 'artist', revisionId });
}

const pose = { position: { x: 3, y: 4 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 0.6 };
function lamp(id = 'lamp', parent?: string): Edit {
  return { type: 'SetSceneLight', lightKind: 'lamp', light: {
    element: { kind: 'light', id, name: 'Lamp', tint: '#ffb254', reach: 100, height: 10 },
    ...(parent && { parent }), landscape: pose, portrait: pose,
  } };
}
const sun: Edit = { type: 'SetSceneLight', lightKind: 'sun', light: {
  element: { kind: 'light', id: 'sun', name: 'Sun', sun: { direction: 45, rise: 45 } },
  landscape: pose, portrait: pose,
} };

void test('a lamp follows its prop, is removed in one undo and returns on redo', () => {
  const before = fixture();
  const command = EditCommand.safeParse({
    target: 'lamp', commandId: 'add-lamp', expectedRevision: before.revisionId,
    edit: {
      type: 'SetSceneLight', lightKind: 'lamp',
      light: {
        element: { kind: 'light', id: 'lamp', name: 'Lamp', tint: '#ffb254', reach: 100, height: 10 },
        parent: 'host', landscape: { position: { x: 3, y: 4 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 0.6 },
        portrait: { position: { x: 5, y: 6 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 0.6 },
      },
    },
  });
  assert.ok(command.success, 'the editor accepts a lamp attached to a prop');
  const added = applyEdit(before, command.data, { actor: 'artist', revisionId: 'added' });
  const host = added.scene.hierarchy.elements.find(e => e.id === 'host');
  assert.ok(host?.kind === 'prop' && host.children.includes('lamp'));
  assert.equal(added.scene.layouts.portrait?.placements.lamp?.position.x, 5);
  const removed = applyEdit(added.scene, { ...added.inverse, commandId: 'undo', expectedRevision: 'added' },
    { actor: 'artist', revisionId: before.revisionId });
  assert.deepEqual(removed.scene, before);
  const redone = applyEdit(removed.scene, { ...removed.inverse, commandId: 'redo', expectedRevision: removed.scene.revisionId },
    { actor: 'artist', revisionId: 'added' });
  assert.deepEqual(redone.scene, added.scene);
});

void test('light restore handles kinds, ground, shadow choices and look strengths in both layouts', () => {
  const before = fixture();
  let after = apply(before, 'lamp', lamp('lamp', 'host')).scene;
  after = apply(after, 'sun', sun).scene;
  after = apply(after, 'bg', { type: 'SetSceneGround', layout: 'landscape', ground: { top: 24, depth: 0.4 } }).scene;
  after = apply(after, 'bg', { type: 'SetSceneGround', layout: 'portrait', ground: { top: 26, depth: 0.2 } }).scene;
  after = apply(after, 'bg', { type: 'SetLook', look: { ...after.looks![0]!, light: { strength: 0.1 }, sun: { strength: 0.3 } } }).scene;
  after = apply(after, 'logo', { type: 'SetLightShadows', pieces: [{ id: 'logo', amount: 0 }] }).scene;
  assert.equal(restorable(before, after, sameJson, true), null);
  let count = 0;
  for (const [from, to] of [[before, after], [after, before]] as const) {
    const restored = restoreScene(from, to, sameJson, 'restore', () => 'restored-' + ++count, true, true);
    assert.ok(sameJson(restored.scene, { ...to, revisionId: restored.scene.revisionId }));
  }
});

void test('light kinds, carriers, looks and locks are guarded independently', () => {
  const before = fixture();
  const withLamp = apply(before, 'lamp', lamp('lamp', 'host')).scene;
  const both = apply(withLamp, 'sun', sun).scene;
  assert.throws(() => apply(both, 'other-lamp', lamp('other-lamp')), /already has a lamp: Lamp/);
  assert.throws(() => apply(both, 'other-sun', sun), /already has a sun: Sun/);
  assert.throws(() => apply(both, 'host', { type: 'SetLightShadows', pieces: [{ id: 'host', amount: 1 }] }), /carries a lamp: Host/);
  const look = { ...both.looks![0]!, light: { strength: 0.2 }, sun: { strength: 0.4 } };
  const dim = apply(both, 'bg', { type: 'SetLook', look }).scene;
  const locked = apply(dim, 'host', { type: 'SetLock', lock: 'layout' }).scene;
  assert.throws(() => apply(locked, 'bg', { type: 'SetLook', look: { ...look, light: { strength: 0.6 } } }), LockError);
  assert.doesNotThrow(() => apply(locked, 'bg', { type: 'SetLook', look: { ...look, light: { ...look.light, tint: '#ffffff' } } }));
  const tweak = readSceneLight(locked, 'lamp')!;
  assert.equal(independent(locked,
    { target: 'host', edit: { type: 'MoveElement', position: { x: 25, y: 26 } } },
    { target: 'lamp', edit: { type: 'SetSceneLight', lightKind: 'lamp', light: tweak } }), false);
  const removed = apply(dim, 'host', { type: 'SetProp', nodes: null });
  assert.equal(removed.scene.looks![0]!.light, undefined);
  assert.deepEqual(removed.scene.looks![0]!.sun, look.sun);
  const replaced = apply(removed.scene, 'other-lamp', lamp('other-lamp')).scene;
  assert.throws(() => apply(replaced, removed.inverse.target, removed.inverse.edit, removed.inverse.expected), /lamp in the scene/);
});

void test('generated light amounts undo exactly or refuse later changes to the saved part', () => {
  const base = apply(fixture(), 'sun', sun).scene;
  let seed = 2519;
  for (let i = 0; i < 24; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const amount = seed / 2 ** 32;
    const edit: Edit = { type: 'SetLightShadows', pieces: [{ id: 'logo', amount }, { id: 'host', amount: 1 - amount }] };
    const changed = apply(base, 'logo', edit);
    const beforeUndo = seed % 2 === 0 ? apply(changed.scene, 'bg', { type: 'SetSceneGround', layout: 'landscape',
      ground: { top: 15, depth: 0.3 } }).scene
      : apply(changed.scene, 'host', { type: 'SetLock', lock: 'artwork' }).scene;
    const undo = () => apply(beforeUndo, changed.inverse.target, changed.inverse.edit, changed.inverse.expected);
    if (seed % 2 !== 0) assert.throws(undo, /lock on host/);
    else {
      const result = undo();
      const redo = apply(result.scene, result.inverse.target, result.inverse.edit, result.inverse.expected);
      assert.ok(sameJson(redo.scene, { ...beforeUndo, revisionId: redo.scene.revisionId }));
      assert.deepEqual(result.scene.layouts.landscape.ground, beforeUndo.layouts.landscape.ground);
    }
  }
});

void test('generated lamp, sun and ground edits undo, redo and restore around unrelated motion', () => {
  const base = apply(fixture(), 'sun', sun).scene;
  const initialSun = readSceneLight(base, 'sun')!;
  assert.ok('sun' in initialSun.element);
  let seed = 11419;
  for (let i = 0; i < 12; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const value = seed / 2 ** 32;
    const edit: Change = i % 3 === 0 ? { target: 'lamp', edit: lamp('lamp', 'host') } :
      i % 3 === 1 ? { target: 'sun', edit: { type: 'SetSceneLight', lightKind: 'sun', light: {
        ...initialSun, element: { ...initialSun.element, sun: { direction: seed % 360, rise: 15 + value * 65 } },
      } } } :
        { target: 'bg', edit: { type: 'SetSceneGround', layout: i % 2 ? 'portrait' : 'landscape',
          ground: { top: 50 * value, depth: 0.1 + value * 0.9 } } };
    const move: Change = { target: 'logo', edit: { type: 'MoveElement', position: { x: seed % 80, y: seed % 90 } } };
    const changed = apply(base, edit.target, edit.edit);
    const moved = apply(changed.scene, move.target, move.edit).scene;
    assert.equal(independent(changed.scene, edit, move), true);
    const undone = apply(moved, changed.inverse.target, changed.inverse.edit, changed.inverse.expected);
    const redone = apply(undone.scene, undone.inverse.target, undone.inverse.edit, undone.inverse.expected);
    assert.ok(sameJson(redone.scene, { ...moved, revisionId: redone.scene.revisionId }));
    let step = 0;
    const restored = restoreScene(undone.scene, moved, sameJson, 'restore', () => 'generated-restore-' + ++step, true, true);
    assert.ok(sameJson(restored.scene, { ...moved, revisionId: restored.scene.revisionId }));
  }
});

void test('the prepared ground preview agrees with the saved scene and leaves the source intact', () => {
  const base = apply(fixture(), 'sun', sun).scene;
  const ground = { top: 28, depth: 0.42 };
  const current = apply(base, 'bg', { type: 'SetSceneGround', layout: 'landscape', ground }).scene;
  const draw = prepareSceneDrawing(base);
  const preview = draw(0, { ground, sun: { direction: 45, rise: 45 } });
  assert.deepEqual(preview.sprites, drawScene(current).sprites);
  assert.equal(base.layouts.landscape.ground, undefined);
  assert.throws(() => draw(0, { ground: { top: -1, depth: 0.3 } }), /preview ground/);
});

void test('restoring a shorter portrait lowers its ground before resizing', () => {
  const from = fixture();
  const portrait = from.layouts.portrait!;
  portrait.ground = { top: portrait.size.height, depth: 0.3 };
  const target = structuredClone(from);
  const shorter = target.layouts.portrait!;
  shorter.size.height--;
  shorter.safeArea.height = shorter.size.height - shorter.safeArea.y;
  shorter.ground = { top: 0, depth: 0.3 };
  let step = 0;
  const restored = restoreScene(from, target, sameJson, 'restore', () => 'shorter-' + ++step, true, true);
  assert.deepEqual(restored.scene.layouts.portrait, shorter);
});

void test('restoring a valid shared-format scene keeps a sun in its group', () => {
  const from = fixture();
  const target = apply(from, 'sun', sun).scene;
  const group = target.hierarchy.elements.find(e => e.id === 'reels-group');
  assert.ok(group?.kind === 'group');
  target.hierarchy.roots = target.hierarchy.roots.filter(id => id !== 'sun');
  group.children.push('sun');
  let step = 0;
  const restored = restoreScene(from, BuiltScene.parse(target), sameJson, 'restore', () => 'grouped-' + ++step, true, true);
  assert.ok(sameJson(restored.scene, { ...target, revisionId: restored.scene.revisionId }));
});

void test('sun shadow crossfade keeps full coverage within rounding and soft edges within seven levels', () => {
  const draw = prepareSceneDrawing(withDaylight(syntheticScene()));
  const shadows = (direction: number) => draw(0, { sun: { direction, rise: 45 }, ground: { top: 0, depth: 0.3 } })
    .sprites.filter(sprite => sprite.kind === 'lightEffect' && sprite.elementId === 'gate');
  const single = shadows(90);
  const paired = shadows(0);
  assert.equal(single.length, 1);
  assert.equal(paired.length, 2);
  for (const channel of [1, 3, 5]) {
    const tint = (color: string | undefined) => parseInt(color!.slice(channel, channel + 2), 16) / 255;
    for (const coverage of [0.25, 0.5, 0.75, 1]) {
      const overWhite = (sprites: typeof paired) => sprites.reduce(
        (light, sprite) => light * (1 - coverage * sprite.opacity * (1 - tint(sprite.tint))), 255);
      const diff = Math.abs(Math.round(overWhite(paired)) - Math.round(overWhite(single)));
      assert.ok(diff <= (coverage === 1 ? 1 : 7), `channel ${channel}, coverage ${coverage}, difference ${diff}`);
    }
  }
});
