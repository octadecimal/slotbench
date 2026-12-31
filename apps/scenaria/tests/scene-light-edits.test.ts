import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { prepareSceneDrawing, drawScene, isLamp } from '@slotbench/scene';
import { BuiltScene } from '../../../libs/scenaria/contracts/index.ts';
import { checkLightRestore, independent, restorable, restoreScene, sameJson, type Change } from '../../../libs/scenaria/revisions/changes.ts';
import { applyEdit, EditCommand, LockError, type Edit } from '../../../libs/scenaria/scene/index.ts';
import { flameOnProp, readSceneLight, tieSceneLight } from '../../../libs/scenaria/scene/lights.ts';
import { SceneController } from '../studio/scene/controller.ts';
import { changedScene } from '../studio/scene/revisions.ts';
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

void test('tying and untying preserve the picture across layouts, looks, groups and uneven transforms', () => {
  const base = fixture();
  // Add a second prop inside a group with rotation, uneven scale, differing layout scale, and 0.5 opacity.
  const host = base.hierarchy.elements.find(e => e.id === 'host');
  assert.ok(host?.kind === 'prop');
  const hostArt = base.hierarchy.elements.find(e => e.id === host.children[0]);
  assert.ok(hostArt?.kind === 'artwork');
  const lanternArt = { ...hostArt, id: 'lantern-art', name: 'Lantern art' };
  const second = { ...host, id: 'lantern-prop', name: 'Lantern prop', children: ['lantern-art'] };
  const group = { kind: 'group' as const, id: 'prop-group', name: 'Prop group', children: ['lantern-prop'] };
  base.hierarchy.elements.push(lanternArt, second, group);
  base.hierarchy.roots.push('prop-group');
  base.layouts.landscape.placements['lantern-art'] = structuredClone(base.layouts.landscape.placements[hostArt.id]!);
  base.layouts.portrait!.placements['lantern-art'] = structuredClone(base.layouts.portrait!.placements[hostArt.id]!);
  base.layouts.landscape.placements['prop-group'] = {
    position: { x: 10, y: 12 }, rotation: 0.25, scaleX: 1.2, scaleY: 1.2, opacity: 0.8, visible: true,
  };
  base.layouts.landscape.placements['lantern-prop'] = {
    position: { x: 4, y: -3 }, rotation: 0.4, scaleX: 1.5, scaleY: 0.75, opacity: 0.5, visible: true,
  };
  base.layouts.portrait!.placements['prop-group'] = {
    position: { x: 6, y: 8 }, rotation: -0.2, scaleX: 0.8, scaleY: 0.8, opacity: 0.8, visible: true,
  };
  base.layouts.portrait!.placements['lantern-prop'] = {
    position: { x: -2, y: 5 }, rotation: 0.3, scaleX: 0.9, scaleY: 1.4, opacity: 0.5, visible: true,
  };
  const withLamp = apply(base, 'lamp', {
    type: 'SetSceneLight', lightKind: 'lamp', light: {
      element: { kind: 'light', id: 'lamp', name: 'Lamp', tint: '#ffb254', reach: 100, height: 10 },
      landscape: { position: { x: 30, y: 40 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 0.3 },
      portrait: { position: { x: 20, y: 30 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 0.3 },
    },
  }).scene;
  const withLook = apply(withLamp, 'bg', {
    type: 'SetLook', look: { ...base.looks![0]!, light: { strength: 0.2, tint: '#aaccff' } },
  }).scene;
  const withLit = apply(withLook, 'host', { type: 'SetLightShadows', pieces: [{ id: 'host', amount: 0.5 }] }).scene;

  const expectSamePicture = (a: BuiltScene, b: BuiltScene) => {
    const close = (x: number, y: number, label: string) =>
      assert.ok(Math.abs(x - y) < 1e-6, `${label}: ${x} !== ${y}`);
    for (const options of [
      { layout: 'landscape' as const },
      { layout: 'portrait' as const },
      { layout: 'landscape' as const, look: withLook.looks![0]!.id },
      { layout: 'portrait' as const, look: withLook.looks![0]!.id },
    ]) {
      const da = drawScene(a, 0, options);
      const db = drawScene(b, 0, options);
      assert.equal(da.sprites.length, db.sprites.length);
      for (let i = 0; i < da.sprites.length; i++) {
        const sa = da.sprites[i]!, sb = db.sprites[i]!;
        assert.equal(sa.kind, sb.kind);
        assert.equal(sa.elementId, sb.elementId);
        assert.equal(sa.tint, sb.tint);
        close(sa.opacity, sb.opacity, `opacity[${i}]`);
        close(sa.transform.a, sb.transform.a, `a[${i}]`);
        close(sa.transform.b, sb.transform.b, `b[${i}]`);
        close(sa.transform.c, sb.transform.c, `c[${i}]`);
        close(sa.transform.d, sb.transform.d, `d[${i}]`);
        close(sa.transform.tx, sb.transform.tx, `tx[${i}]`);
        close(sa.transform.ty, sb.transform.ty, `ty[${i}]`);
      }
    }
  };

  // Tie to grouped, rotated, unevenly scaled, half-transparent piece.
  const tieProp = tieSceneLight(withLit, 'lamp', 'lantern-prop');
  assert.equal(tieProp.ok, true);
  if (!tieProp.ok) return;
  const tied = apply(withLit, 'lamp', tieProp.edit);
  assert.equal(readSceneLight(tied.scene, 'lamp')?.parent, 'lantern-prop');
  expectSamePicture(withLit, tied.scene);

  // Tie from lantern-prop to another piece (host) which is currently lit.
  const tieHost = tieSceneLight(tied.scene, 'lamp', 'host');
  assert.equal(tieHost.ok, true);
  if (!tieHost.ok) return;
  const retied = apply(tied.scene, 'lamp', tieHost.edit);
  assert.equal(readSceneLight(retied.scene, 'lamp')?.parent, 'host');
  const retiedHost = retied.scene.hierarchy.elements.find(e => e.id === 'host');
  assert.ok(retiedHost?.kind === 'prop' && !retiedHost.lit);

  // Undo brings host's lit shadow back and re-ties lamp to lantern-prop.
  const undoneHost = applyEdit(retied.scene, { ...retied.inverse, commandId: 'undo-host', expectedRevision: retied.scene.revisionId },
    { actor: 'artist', revisionId: 'undone-host' });
  const hostAfterUndo = undoneHost.scene.hierarchy.elements.find(e => e.id === 'host');
  assert.ok(hostAfterUndo?.kind === 'prop' && hostAfterUndo.lit?.amount === 0.5);
  assert.equal(readSceneLight(undoneHost.scene, 'lamp')?.parent, 'lantern-prop');
  expectSamePicture(tied.scene, undoneHost.scene);

  // Redo re-applies tie to host and clears lit.
  const redoneHost = applyEdit(undoneHost.scene, { ...undoneHost.inverse, commandId: 'redo-host', expectedRevision: undoneHost.scene.revisionId },
    { actor: 'artist', revisionId: 'redone-host' });
  assert.equal(readSceneLight(redoneHost.scene, 'lamp')?.parent, 'host');

  // Untie from lantern-prop leaves picture unchanged.
  const untie = tieSceneLight(tied.scene, 'lamp', undefined);
  assert.equal(untie.ok, true);
  if (!untie.ok) return;
  const untied = apply(tied.scene, 'lamp', untie.edit);
  assert.equal(readSceneLight(untied.scene, 'lamp')?.parent, undefined);
  expectSamePicture(tied.scene, untied.scene);

  // Undo untie restores tie.
  const reTied = applyEdit(untied.scene, { ...untied.inverse, commandId: 'undo-untie', expectedRevision: untied.scene.revisionId },
    { actor: 'artist', revisionId: 're-tied' });
  assert.equal(readSceneLight(reTied.scene, 'lamp')?.parent, 'lantern-prop');
  expectSamePicture(tied.scene, reTied.scene);
});

void test('tying refuses opaque-stronger lamp, hidden portrait, mismatched look opacity, locks, and concurrent move', () => {
  const base = fixture();
  const withSun = apply(base, 'sun', sun).scene;
  const withLamp = apply(withSun, 'lamp', lamp('lamp')).scene; // opacity 0.6

  // Sun has no tie/untie.
  assert.equal(tieSceneLight(withLamp, 'sun', 'host').ok, false);

  // Piece more transparent than lamp (0.4 < 0.6) is refused.
  const dimHost = structuredClone(withLamp);
  dimHost.layouts.landscape.placements.host!.opacity = 0.4;
  const tooDim = tieSceneLight(dimHost, 'lamp', 'host');
  assert.equal(tooDim.ok, false);
  if (!tooDim.ok) assert.match(tooDim.reason, /transparent|strength/i);

  // Piece hidden in portrait while lamp shows is refused.
  const hiddenPortrait = apply(withLamp, 'host', { type: 'SetVisibility', layout: 'portrait', visible: false }).scene;
  const hiddenRes = tieSceneLight(hiddenPortrait, 'lamp', 'host');
  assert.equal(hiddenRes.ok, false);
  if (!hiddenRes.ok) assert.match(hiddenRes.reason, /hidden|portrait/i);

  // Piece whose opacity differs between layouts while a look sets lamp strength > 0 is refused (both tying and untying).
  const withLook = apply(withLamp, 'bg', {
    type: 'SetLook', look: { ...withLamp.looks![0]!, light: { strength: 0.2 } },
  }).scene;
  const diffPortrait = structuredClone(withLook);
  diffPortrait.layouts.portrait!.placements.host!.opacity = 0.8;
  const mismatchTie = tieSceneLight(diffPortrait, 'lamp', 'host');
  assert.equal(mismatchTie.ok, false);
  if (!mismatchTie.ok) assert.match(mismatchTie.reason, /look/i);

  // Changing look strength on SetSceneLight without changing parent is refused.
  const currentLamp = readSceneLight(withLook, 'lamp')!;
  assert.throws(() => apply(withLook, 'lamp', {
    type: 'SetSceneLight', lightKind: 'lamp',
    light: { ...currentLamp, looks: [{ id: withLook.looks![0]!.id, light: { strength: 0.5 } }] },
  }), /Use SetLook/);

  // Locks: layout lock on lamp, new piece, or group stops tying; artwork lock on non-lit piece does NOT stop tying.
  const artworkLocked = apply(withLamp, 'host', { type: 'SetLock', lock: 'artwork' }).scene;
  const okTie = tieSceneLight(artworkLocked, 'lamp', 'host');
  assert.equal(okTie.ok, true);
  if (okTie.ok) {
    assert.doesNotThrow(() => apply(artworkLocked, 'lamp', okTie.edit));
    // Artwork lock on a lit piece DOES stop tying because shadow choice changes.
    const litArtworkLocked = apply(apply(withLamp, 'host', { type: 'SetLightShadows', pieces: [{ id: 'host', amount: 1 }] }).scene,
      'host', { type: 'SetLock', lock: 'artwork' }).scene;
    const litTie = tieSceneLight(litArtworkLocked, 'lamp', 'host');
    assert.equal(litTie.ok, true);
    if (litTie.ok) assert.throws(() => apply(litArtworkLocked, 'lamp', litTie.edit), LockError);
  }
  const layoutLocked = apply(withLamp, 'host', { type: 'SetLock', lock: 'layout' }).scene;
  const layoutTie = tieSceneLight(layoutLocked, 'lamp', 'host');
  assert.equal(layoutTie.ok, true);
  if (layoutTie.ok) assert.throws(() => apply(layoutLocked, 'lamp', layoutTie.edit), LockError);

  const lampLocked = apply(withLamp, 'lamp', { type: 'SetLock', lock: 'layout' }).scene;
  if (okTie.ok) assert.throws(() => apply(lampLocked, 'lamp', okTie.edit), LockError);

  // Two tabs: one ties while the other moves the piece.
  if (okTie.ok) {
    const tieChange: Change = { target: 'lamp', edit: okTie.edit };
    const moveChange: Change = { target: 'host', edit: { type: 'MoveElement', position: { x: 40, y: 50 } } };
    assert.equal(independent(withLamp, tieChange, moveChange), false);
    const tied = apply(withLamp, 'lamp', okTie.edit).scene;
    assert.throws(() => applyEdit(tied, { ...moveChange, commandId: 'stale-move', expectedRevision: withLamp.revisionId },
      { actor: 'artist', revisionId: 'stale-move-rev' }), /Expected a current base/);
  }
});

void test('reparenting validation, unrelated carrier, ancestor undo, and layout-opacity mismatch are guarded', () => {
  const base = fixture();
  const host = base.hierarchy.elements.find(e => e.id === 'host');
  assert.ok(host?.kind === 'prop');
  const hostArt = base.hierarchy.elements.find(e => e.id === host.children[0]);
  assert.ok(hostArt?.kind === 'artwork');
  const lanternArt = { ...hostArt, id: 'lantern-art', name: 'Lantern art' };
  const second = { ...host, id: 'lantern-prop', name: 'Lantern prop', children: ['lantern-art'] };
  const group = { kind: 'group' as const, id: 'prop-group', name: 'Prop group', children: ['lantern-prop'] };
  base.hierarchy.elements.push(lanternArt, second, group);
  base.hierarchy.roots.push('prop-group');
  base.layouts.landscape.placements['prop-group'] = {
    position: { x: 10, y: 12 }, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1, visible: true,
  };
  base.layouts.landscape.placements['lantern-prop'] = {
    position: { x: 4, y: -3 }, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1, visible: true,
  };
  base.layouts.landscape.placements['lantern-art'] = structuredClone(base.layouts.landscape.placements[hostArt.id]!);
  base.layouts.portrait!.placements['prop-group'] = {
    position: { x: 6, y: 8 }, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1, visible: true,
  };
  base.layouts.portrait!.placements['lantern-prop'] = {
    position: { x: -2, y: 5 }, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1, visible: true,
  };
  base.layouts.portrait!.placements['lantern-art'] = structuredClone(base.layouts.portrait!.placements[hostArt.id]!);

  const withLamp = apply(base, 'lamp', lamp('lamp')).scene;
  const withLook = apply(withLamp, 'bg', {
    type: 'SetLook', look: { ...withLamp.looks![0]!, light: { strength: 0.3 } },
  }).scene;

  // Finding 1: raw SetSceneLight reparenting with hidden portrait prop, wrong look strength (0.99), or stale placement is refused.
  const hiddenPort = apply(withLook, 'host', { type: 'SetVisibility', layout: 'portrait', visible: false }).scene;
  const currentLamp = readSceneLight(hiddenPort, 'lamp')!;
  assert.throws(() => apply(hiddenPort, 'lamp', {
    type: 'SetSceneLight', lightKind: 'lamp',
    light: { ...currentLamp, parent: 'host', looks: [{ id: withLook.looks![0]!.id, light: { strength: 0.99 } }] },
  }), /hidden in portrait/i);

  const validTie = tieSceneLight(withLook, 'lamp', 'host');
  assert.equal(validTie.ok, true);
  if (!validTie.ok) return;
  assert.throws(() => apply(withLook, 'lamp', {
    type: 'SetSceneLight', lightKind: 'lamp',
    light: {
      ...validTie.edit.light!,
      looks: [{ id: withLook.looks![0]!.id, light: { strength: 0.99 } }],
    },
  }), /current scene|look/i);

  // Stale tie reapplied after prop moved is refused.
  const movedHost = apply(withLook, 'host', { type: 'MoveElement', position: { x: 50, y: 50 } }).scene;
  assert.throws(() => apply(movedHost, 'lamp', validTie.edit), /current scene/i);

  // Finding 2: unrelated carrier on standalone lamp command is refused and does not clear Host's shadow.
  const withLitHost = apply(withLook, 'host', { type: 'SetLightShadows', pieces: [{ id: 'host', amount: 0.5 }] }).scene;
  assert.throws(() => apply(withLitHost, 'lamp', {
    type: 'SetSceneLight', lightKind: 'lamp',
    light: readSceneLight(withLitHost, 'lamp'),
    carrier: { id: 'host', amount: null },
  }), /tying or untying/i);
  const hostStillLit = withLitHost.hierarchy.elements.find(e => e.id === 'host');
  assert.ok(hostStillLit?.kind === 'prop' && hostStillLit.lit?.amount === 0.5);

  // Finding 3: moving the carrier's ancestor group after tying blocks the tie inverse.
  const tieToGrouped = tieSceneLight(withLook, 'lamp', 'lantern-prop');
  assert.equal(tieToGrouped.ok, true);
  if (!tieToGrouped.ok) return;
  const tied = apply(withLook, 'lamp', tieToGrouped.edit);
  const movedGroup = apply(tied.scene, 'prop-group', { type: 'MoveElement', position: { x: 50, y: 50 } }).scene;
  assert.throws(() => applyEdit(movedGroup, { ...tied.inverse, commandId: 'undo-after-group-move', expectedRevision: movedGroup.revisionId },
    { actor: 'artist', revisionId: 'undone-fail' }), /Expected|changed|carrier/i);

  // Finding 4: retie between two props that both have landscape 0.8 and portrait 0.7 with positive look strength is refused.
  const diffBoth = structuredClone(withLook);
  diffBoth.layouts.landscape.placements.host!.opacity = 0.8;
  diffBoth.layouts.portrait!.placements.host!.opacity = 0.7;
  diffBoth.layouts.landscape.placements['lantern-prop']!.opacity = 0.8;
  diffBoth.layouts.portrait!.placements['lantern-prop']!.opacity = 0.7;
  const tieFirst = tieSceneLight(diffBoth, 'lamp', 'host');
  assert.equal(tieFirst.ok, false);
  // Even if already tied to host, retie to lantern-prop with same 0.8/0.7 mismatch is refused.
  const alreadyTied = apply(withLook, 'lamp', validTie.edit).scene;
  alreadyTied.layouts.landscape.placements.host!.opacity = 0.8;
  alreadyTied.layouts.portrait!.placements.host!.opacity = 0.7;
  alreadyTied.layouts.landscape.placements['lantern-prop']!.opacity = 0.8;
  alreadyTied.layouts.portrait!.placements['lantern-prop']!.opacity = 0.7;
  const retieMismatch = tieSceneLight(alreadyTied, 'lamp', 'lantern-prop');
  assert.equal(retieMismatch.ok, false);
  if (!retieMismatch.ok) assert.match(retieMismatch.reason, /opacity|look/i);
});

void test('restore across tie, hidden-carrier/uneven-lamp undo, and stale lamp-definition tie guard', () => {
  const base = fixture();
  const withLamp = apply(base, 'lamp', lamp('lamp')).scene;

  // 1a. Tie to Host, move Host, then restore standalone revision.
  const tieHost = tieSceneLight(withLamp, 'lamp', 'host');
  assert.equal(tieHost.ok, true);
  if (!tieHost.ok) return;
  const tied = apply(withLamp, 'lamp', tieHost.edit).scene;
  const movedHost = apply(tied, 'host', { type: 'MoveElement', position: { x: 60, y: 70 } }).scene;
  assert.equal(restorable(movedHost, withLamp, sameJson, true), null);
  let step = 0;
  const restoredMoved = restoreScene(movedHost, withLamp, sameJson, 'restore', () => 'r1-' + ++step, true, true);
  assert.ok(sameJson(restoredMoved.scene, { ...withLamp, revisionId: restoredMoved.scene.revisionId }));

  // 1b. Carrier with opacity 0.8 and look strength 0.3, tie to Host, then restore standalone revision.
  const withLook = apply(withLamp, 'bg', {
    type: 'SetLook', look: { ...withLamp.looks![0]!, light: { strength: 0.3 } },
  }).scene;
  const dimHost = structuredClone(withLook);
  dimHost.layouts.landscape.placements.host!.opacity = 0.8;
  dimHost.layouts.portrait!.placements.host!.opacity = 0.8;
  const tieDim = tieSceneLight(dimHost, 'lamp', 'host');
  assert.equal(tieDim.ok, true);
  if (!tieDim.ok) return;
  const tiedDim = apply(dimHost, 'lamp', tieDim.edit).scene;
  assert.equal(restorable(tiedDim, dimHost, sameJson, true), null);
  const restoredDim = restoreScene(tiedDim, dimHost, sameJson, 'restore', () => 'r2-' + ++step, true, true);
  assert.ok(sameJson(restoredDim.scene, { ...dimHost, revisionId: restoredDim.scene.revisionId }));

  // 2a. Tie, hide Host, untie, then undo untie succeeds.
  const hiddenHost = apply(tied, 'host', { type: 'SetVisibility', layout: 'landscape', visible: false }).scene;
  const untieHidden = tieSceneLight(hiddenHost, 'lamp', undefined);
  assert.equal(untieHidden.ok, true);
  if (!untieHidden.ok) return;
  const untied = apply(hiddenHost, 'lamp', untieHidden.edit);
  const undoneUntie = applyEdit(untied.scene, { ...untied.inverse, commandId: 'undo-hidden-untie', expectedRevision: untied.scene.revisionId },
    { actor: 'artist', revisionId: 'undone-hidden-untie' });
  assert.equal(readSceneLight(undoneUntie.scene, 'lamp')?.parent, 'host');

  // 2b. Unevenly scaled standalone lamp: tie then immediate undo retains original scaleX/scaleY/rotation.
  const uneven = structuredClone(withLamp);
  uneven.layouts.landscape.placements.lamp = {
    position: { x: 15, y: 25 }, rotation: 0.3, scaleX: 2, scaleY: 1, opacity: 0.6, visible: true,
  };
  const tieUneven = tieSceneLight(uneven, 'lamp', 'host');
  assert.equal(tieUneven.ok, true);
  if (!tieUneven.ok) return;
  const tiedUneven = apply(uneven, 'lamp', tieUneven.edit);
  const undoneUneven = applyEdit(tiedUneven.scene, { ...tiedUneven.inverse, commandId: 'undo-uneven', expectedRevision: tiedUneven.scene.revisionId },
    { actor: 'artist', revisionId: 'undone-uneven' });
  assert.deepEqual(undoneUneven.scene.layouts.landscape.placements.lamp, uneven.layouts.landscape.placements.lamp);

  // 3. Prepare tie at reach 100, change reach to 210, submit old tie against current revision -> refused.
  const lamp210 = { ...readSceneLight(withLamp, 'lamp')!, element: { ...readSceneLight(withLamp, 'lamp')!.element, reach: 210 } };
  const changedReach = apply(withLamp, 'lamp', { type: 'SetSceneLight', lightKind: 'lamp', light: lamp210 }).scene;
  assert.throws(() => apply(changedReach, 'lamp', tieHost.edit), /current scene/i);
});

void test('stale tie replay via SceneController, uneven/deleted-host restores, zero-opacity undo, and forged same-parent inverse', async () => {
  const base = fixture();
  const withLamp = apply(base, 'lamp', lamp('lamp')).scene;
  const tieHost = tieSceneLight(withLamp, 'lamp', 'host');
  assert.equal(tieHost.ok, true);
  if (!tieHost.ok) return;

  // 1a. SceneController: Tab 1 prepares tie at reach 100; Tab 2 ties to host and sets reach 210 -> Reapply selected rejects.
  const tiedByOther = apply(withLamp, 'lamp', tieHost.edit).scene;
  const tiedLight = readSceneLight(tiedByOther, 'lamp')!;
  assert.ok(isLamp(tiedLight.element));
  const reach210ByOther = apply(tiedByOther, 'lamp', {
    type: 'SetSceneLight', lightKind: 'lamp',
    light: { ...tiedLight, element: { ...tiedLight.element, reach: 210 } },
  }).scene;
  const makeController = (conflictScene: BuiltScene) => {
    let first = true;
    const ctrl = new SceneController(withLamp, {
      ownerId: 'artist',
      current: () => 'artist',
      subscribe: () => () => undefined,
      api: {
        open: () => Promise.resolve(withLamp),
        list: () => Promise.resolve([]),
        compare: () => Promise.reject(new Error('unused')),
        save: () => {
          if (first) {
            first = false;
            return Promise.reject(changedScene(conflictScene));
          }
          return Promise.resolve(conflictScene);
        },
      },
    }, () => true);
    return ctrl;
  };
  const ctrlSameParent = makeController(reach210ByOther);
  ctrlSameParent.connect();
  await new Promise(r => setTimeout(r, 20));
  ctrlSameParent.edit({ target: 'lamp', edit: tieHost.edit });
  await new Promise(r => setTimeout(r, 20));
  assert.ok(ctrlSameParent.conflict);
  ctrlSameParent.resolve(new Set([0]));
  assert.ok(ctrlSameParent.conflict, 'stale tie must not be reapplied when other tab changed reach');
  const conflictLamp = readSceneLight(ctrlSameParent.conflict, 'lamp')?.element;
  assert.ok(conflictLamp && isLamp(conflictLamp) && conflictLamp.reach === 210);

  // 1b. SceneController: Tab 2 removed the lamp -> Reapply selected must not resurrect it.
  const removedByOther = apply(withLamp, 'lamp', { type: 'SetSceneLight', lightKind: 'lamp', light: null }).scene;
  const ctrlRemoved = makeController(removedByOther);
  ctrlRemoved.connect();
  await new Promise(r => setTimeout(r, 20));
  ctrlRemoved.edit({ target: 'lamp', edit: tieHost.edit });
  await new Promise(r => setTimeout(r, 20));
  assert.ok(ctrlRemoved.conflict);
  ctrlRemoved.resolve(new Set([0]));
  assert.ok(ctrlRemoved.conflict, 'stale tie must not resurrect a removed lamp');
  assert.equal(readSceneLight(ctrlRemoved.conflict, 'lamp'), null);

  // 1c. Queued logo move + tie at reach 100: logo move rebases, then stale tie must not overwrite reach 210 or resurrect removed lamp.
  const makeRebaseController = (rebasedLogoScene: BuiltScene, conflictAfterRebase: BuiltScene) => {
    let calls = 0;
    return new SceneController(withLamp, {
      ownerId: 'artist',
      current: () => 'artist',
      subscribe: () => () => undefined,
      api: {
        open: () => Promise.resolve(withLamp),
        list: () => Promise.resolve([]),
        compare: () => Promise.reject(new Error('unused')),
        save: () => {
          calls++;
          if (calls === 1) return Promise.resolve(rebasedLogoScene);
          return Promise.reject(changedScene(conflictAfterRebase));
        },
      },
    }, () => true);
  };
  const logoMove: Edit = { type: 'MoveElement', position: { x: 12, y: 14 } };
  const afterLogoOnReach210 = apply(reach210ByOther, 'logo', logoMove).scene;
  const ctrlRebaseReach = makeRebaseController(afterLogoOnReach210, afterLogoOnReach210);
  ctrlRebaseReach.connect();
  await new Promise(r => setTimeout(r, 20));
  ctrlRebaseReach.edit({ target: 'logo', edit: logoMove });
  ctrlRebaseReach.edit({ target: 'lamp', edit: tieHost.edit });
  await new Promise(r => setTimeout(r, 30));
  assert.ok(ctrlRebaseReach.conflict);
  ctrlRebaseReach.resolve(new Set([0]));
  assert.ok(ctrlRebaseReach.conflict, 'rebased stale tie must not overwrite reach 210');
  const rebasedConflictLamp = readSceneLight(ctrlRebaseReach.conflict, 'lamp')?.element;
  assert.ok(rebasedConflictLamp && isLamp(rebasedConflictLamp) && rebasedConflictLamp.reach === 210);

  const afterLogoOnRemoved = apply(removedByOther, 'logo', logoMove).scene;
  const ctrlRebaseRemoved = makeRebaseController(afterLogoOnRemoved, afterLogoOnRemoved);
  ctrlRebaseRemoved.connect();
  await new Promise(r => setTimeout(r, 20));
  ctrlRebaseRemoved.edit({ target: 'logo', edit: logoMove });
  ctrlRebaseRemoved.edit({ target: 'lamp', edit: tieHost.edit });
  await new Promise(r => setTimeout(r, 30));
  assert.ok(ctrlRebaseRemoved.conflict);
  ctrlRebaseRemoved.resolve(new Set([0]));
  assert.ok(ctrlRebaseRemoved.conflict, 'rebased stale tie must not resurrect a removed lamp');
  assert.equal(readSceneLight(ctrlRebaseRemoved.conflict, 'lamp'), null);

  // 1d. Valid queued tie followed by a reach edit when both are selected after conflict succeeds cleanly.
  let serverScene = withLamp;
  let firstChained = true;
  const ctrlChained = new SceneController(withLamp, {
    ownerId: 'artist',
    current: () => 'artist',
    subscribe: () => () => undefined,
    api: {
      open: () => Promise.resolve(serverScene),
      list: () => Promise.resolve([]),
      compare: () => Promise.reject(new Error('unused')),
      save: write => {
        if (firstChained) {
          firstChained = false;
          serverScene = apply(withLamp, 'logo', logoMove).scene;
          return Promise.reject(changedScene(serverScene));
        }
        if (write.path === '/commands') {
          const applied = applyEdit(serverScene, write.body.command, {
            actor: 'artist',
            revisionId: serverScene.revisionId + '-s',
            ...(write.body.confirmation !== undefined && { confirmation: write.body.confirmation }),
          });
          serverScene = applied.scene;
          write.onInverse?.(applied.inverse);
        }
        return Promise.resolve(serverScene);
      },
    },
  }, () => true);
  ctrlChained.connect();
  await new Promise(r => setTimeout(r, 20));
  ctrlChained.edit({ target: 'lamp', edit: tieHost.edit });
  const chainedLamp = readSceneLight(ctrlChained.scene, 'lamp')!;
  assert.ok(isLamp(chainedLamp.element));
  ctrlChained.edit({
    target: 'lamp',
    edit: { type: 'SetSceneLight', lightKind: 'lamp', light: { ...chainedLamp, element: { ...chainedLamp.element, reach: 210 } } },
  });
  await new Promise(r => setTimeout(r, 20));
  assert.ok(ctrlChained.conflict);
  ctrlChained.resolve(new Set([0, 1]));
  await new Promise(r => setTimeout(r, 40));
  assert.equal(ctrlChained.conflict, undefined);
  const resolvedChained = readSceneLight(ctrlChained.scene, 'lamp');
  assert.ok(resolvedChained && resolvedChained.parent === 'host' && isLamp(resolvedChained.element) && resolvedChained.element.reach === 210);

  // 2a. Tie standalone lamp with rotation 0.3 and scale 2x1, then restore preceding revision.
  const rotatedStandalone = structuredClone(withLamp);
  rotatedStandalone.layouts.landscape.placements.lamp = {
    position: { x: 15, y: 25 }, rotation: 0.3, scaleX: 2, scaleY: 1, opacity: 0.6, visible: true,
  };
  const tieRotated = tieSceneLight(rotatedStandalone, 'lamp', 'host');
  assert.equal(tieRotated.ok, true);
  if (!tieRotated.ok) return;
  const tiedRotated = apply(rotatedStandalone, 'lamp', tieRotated.edit).scene;
  assert.equal(restorable(tiedRotated, rotatedStandalone, sameJson, true), null);
  let step = 0;
  const restoredRotated = restoreScene(tiedRotated, rotatedStandalone, sameJson, 'restore', () => 'rot-' + ++step, true, true);
  assert.ok(sameJson(restoredRotated.scene, { ...rotatedStandalone, revisionId: restoredRotated.scene.revisionId }));

  // 2b. Untie a lamp, delete its former host, and restore the tied revision.
  const tiedScene = apply(withLamp, 'lamp', tieHost.edit).scene;
  const untieFromHost = tieSceneLight(tiedScene, 'lamp', undefined);
  assert.equal(untieFromHost.ok, true);
  if (!untieFromHost.ok) return;
  const untiedScene = apply(tiedScene, 'lamp', untieFromHost.edit).scene;
  const deletedHost = apply(untiedScene, 'host', { type: 'SetProp', nodes: null }).scene;
  assert.equal(restorable(deletedHost, tiedScene, sameJson, true), null);
  const restoredTied = restoreScene(deletedHost, tiedScene, sameJson, 'restore', () => 'del-' + ++step, true, true);
  const byId = <T extends { id: string }>(items: readonly T[]) => items.toSorted((a, b) => a.id.localeCompare(b.id));
  const normalize = (s: BuiltScene) => ({
    ...s,
    revisionId: tiedScene.revisionId,
    hierarchy: { ...s.hierarchy, elements: byId(s.hierarchy.elements) },
    variants: byId(s.variants),
  });
  assert.deepEqual(normalize(restoredTied.scene), normalize(tiedScene));

  // 3. Zero-opacity host in both layouts with look strength 0.3 -> untie -> immediate undo succeeds.
  const tiedZeroBase = apply(withLamp, 'lamp', tieHost.edit).scene;
  const withLook = apply(tiedZeroBase, 'bg', {
    type: 'SetLook', look: { ...tiedZeroBase.looks![0]!, light: { strength: 0.3 } },
  }).scene;
  const tiedZero = structuredClone(withLook);
  tiedZero.layouts.landscape.placements.host!.opacity = 0;
  tiedZero.layouts.portrait!.placements.host!.opacity = 0;
  const untieZero = tieSceneLight(tiedZero, 'lamp', undefined);
  assert.equal(untieZero.ok, true);
  if (!untieZero.ok) return;
  const untiedZero = apply(tiedZero, 'lamp', untieZero.edit);
  const undoneZero = applyEdit(untiedZero.scene, { ...untiedZero.inverse, commandId: 'undo-zero', expectedRevision: untiedZero.scene.revisionId },
    { actor: 'artist', revisionId: 'undone-zero' });
  assert.equal(readSceneLight(undoneZero.scene, 'lamp')?.parent, 'host');
  assert.equal(undoneZero.scene.looks![0]!.light?.strength, 0.3);

  // 4. Forged same-parent inverse changing look strength from 0.3 to 0.99 with valid expected is refused.
  const withLookStandalone = apply(withLamp, 'bg', {
    type: 'SetLook', look: { ...withLamp.looks![0]!, light: { strength: 0.3 } },
  }).scene;
  const lookLamp = readSceneLight(withLookStandalone, 'lamp')!;
  assert.ok(isLamp(lookLamp.element));
  const reachEdit = apply(withLookStandalone, 'lamp', {
    type: 'SetSceneLight', lightKind: 'lamp',
    light: { ...lookLamp, element: { ...lookLamp.element, reach: 210 } },
  });
  const forgedInverse = structuredClone(reachEdit.inverse);
  if (forgedInverse.edit.type === 'SetSceneLight' && forgedInverse.edit.light?.looks?.[0]?.light) {
    forgedInverse.edit.light.looks[0].light.strength = 0.99;
  }
  assert.throws(() => applyEdit(reachEdit.scene, { ...forgedInverse, commandId: 'forged-same-parent', expectedRevision: reachEdit.scene.revisionId },
    { actor: 'artist', revisionId: 'forged-rev' }), /Use SetLook/);
});

void test('atomic carrier move updates piece position and lamp height in one edit with undo, redo and locks', () => {
  const before = fixture();
  const withLamp = apply(before, 'lamp', lamp('lamp', 'host')).scene;
  const saved = readSceneLight(withLamp, 'lamp')!;
  const lampEl = saved.element;
  assert.ok(isLamp(lampEl));
  const oldPos = withLamp.layouts.landscape.placements.host!.position;
  const nextPos = { x: oldPos.x + 12, y: oldPos.y - 18 };
  const nextHeight = lampEl.height + 18;

  const moved = apply(withLamp, 'lamp', {
    type: 'SetSceneLight',
    lightKind: 'lamp',
    light: { ...saved, element: { ...lampEl, height: nextHeight } },
    carrier: { id: 'host', position: nextPos },
  });

  assert.deepEqual(moved.scene.layouts.landscape.placements.host!.position, nextPos);
  assert.equal(moved.scene.hierarchy.elements.find(isLamp)!.height, nextHeight);

  const undone = applyEdit(moved.scene, { ...moved.inverse, commandId: 'undo-move', expectedRevision: moved.scene.revisionId },
    { actor: 'artist', revisionId: 'undone-move' });
  assert.deepEqual(undone.scene.layouts.landscape.placements.host!.position, oldPos);
  assert.equal(undone.scene.hierarchy.elements.find(isLamp)!.height, lampEl.height);

  const redone = applyEdit(undone.scene, { ...undone.inverse, commandId: 'redo-move', expectedRevision: undone.scene.revisionId },
    { actor: 'artist', revisionId: 'redone-move' });
  assert.deepEqual(redone.scene.layouts.landscape.placements.host!.position, nextPos);
  assert.equal(redone.scene.hierarchy.elements.find(isLamp)!.height, nextHeight);

  // Carrier layout lock blocks atomic carrier move without confirmation.
  const lockedHost = apply(withLamp, 'host', { type: 'SetLock', lock: 'layout' }).scene;
  assert.throws(() => apply(lockedHost, 'lamp', {
    type: 'SetSceneLight',
    lightKind: 'lamp',
    light: { ...readSceneLight(lockedHost, 'lamp')!, element: { ...lampEl, height: nextHeight } },
    carrier: { id: 'host', position: nextPos },
  }), LockError);

  // Lamp artwork lock blocks height change in atomic carrier move without confirmation.
  const lockedLamp = apply(withLamp, 'lamp', { type: 'SetLock', lock: 'artwork' }).scene;
  assert.throws(() => apply(lockedLamp, 'lamp', {
    type: 'SetSceneLight',
    lightKind: 'lamp',
    light: { ...readSceneLight(lockedLamp, 'lamp')!, element: { ...lampEl, height: nextHeight } },
    carrier: { id: 'host', position: nextPos },
  }), LockError);

  // Descendant layout locks (lamp or sibling artwork) block atomic carrier move without confirmation.
  for (const descendant of ['lamp', 'host-art']) {
    const lockedChild = apply(withLamp, descendant, { type: 'SetLock', lock: 'layout' }).scene;
    assert.throws(() => apply(lockedChild, 'lamp', {
      type: 'SetSceneLight',
      lightKind: 'lamp',
      light: { ...readSceneLight(lockedChild, 'lamp')!, element: { ...lampEl, height: nextHeight } },
      carrier: { id: 'host', position: nextPos },
    }), LockError, `descendant layout lock on ${descendant} should block carrier move`);
  }
});

void test('SetSceneNight edits, undoes, redoes, respects background artwork lock, and restores', () => {
  const before = fixture();
  const night = { amount: 0.8, tint: '#263666', reels: 0.5 };
  const darkened = apply(before, 'bg', { type: 'SetSceneNight', night });
  assert.deepEqual(darkened.scene.night, night);

  const undone = applyEdit(darkened.scene, { ...darkened.inverse, commandId: 'undo-night', expectedRevision: darkened.scene.revisionId },
    { actor: 'artist', revisionId: 'undone-night' });
  assert.equal(undone.scene.night, undefined);

  const redone = applyEdit(undone.scene, { ...undone.inverse, commandId: 'redo-night', expectedRevision: undone.scene.revisionId },
    { actor: 'artist', revisionId: 'redone-night' });
  assert.deepEqual(redone.scene.night, night);

  const backToDay = apply(redone.scene, 'bg', { type: 'SetSceneNight', night: null });
  assert.equal(backToDay.scene.night, undefined);

  // Background layout lock allows night; artwork or all lock blocks night.
  const layoutLocked = apply(before, 'bg', { type: 'SetLock', lock: 'layout' }).scene;
  assert.doesNotThrow(() => apply(layoutLocked, 'bg', { type: 'SetSceneNight', night }));
  for (const lock of ['artwork', 'all'] as const) {
    const locked = apply(before, 'bg', { type: 'SetLock', lock }).scene;
    assert.throws(() => apply(locked, 'bg', { type: 'SetSceneNight', night }), LockError);
  }

  // Restore with lighting off refuses night; with lighting on restores it.
  assert.throws(() => checkLightRestore(before, darkened.scene, sameJson), /night/i);
  const restored = restoreScene(before, darkened.scene, sameJson, 'restore-night', () => 'rev-restored', true, true);
  assert.deepEqual(restored.scene.night, night);
});

void test('flameOnProp evaluates the requested layout rather than defaulting to landscape', () => {
  const base = fixture();
  const host = base.hierarchy.elements.find(e => e.id === 'host');
  assert.ok(host?.kind === 'prop');
  const hostArt = base.hierarchy.elements.find(e => e.id === host.children[0]);
  assert.ok(hostArt?.kind === 'artwork');
  base.hierarchy.elements.push(
    { ...hostArt, id: 'lantern-art', name: 'Lantern art' },
    { ...host, id: 'lantern-prop', name: 'Lantern prop', children: ['lantern-art'] },
  );
  base.hierarchy.roots.push('lantern-prop');
  base.layouts.landscape.placements['lantern-art'] = structuredClone(base.layouts.landscape.placements[hostArt.id]!);
  base.layouts.portrait!.placements['lantern-art'] = structuredClone(base.layouts.portrait!.placements[hostArt.id]!);
  base.layouts.landscape.placements['lantern-prop'] = { position: { x: 40, y: 40 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 };
  base.layouts.landscape.placements['host'] = { position: { x: 260, y: 140 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 };
  base.layouts.portrait!.placements['lantern-prop'] = { position: { x: 900, y: 1800 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 };
  base.layouts.portrait!.placements['host'] = { position: { x: 120, y: 120 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 };
  const withPortrait = apply(base, 'lamp', {
    type: 'SetSceneLight',
    lightKind: 'lamp',
    light: {
      element: { kind: 'light', id: 'lamp', name: 'Lamp', tint: '#ffb254', reach: 100, height: 10 },
      landscape: { position: { x: 40, y: 40 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 0.3 },
      portrait: { position: { x: 120, y: 120 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 0.3 },
    },
  }).scene;
  const images = new Map<string, Uint8Array>();
  for (const sp of drawScene(withPortrait, 0, { lighting: false }).sprites) {
    if (sp.imageId) images.set(sp.imageId, new Uint8Array(sp.size.width * sp.size.height * 4).fill(255));
  }
  assert.equal(flameOnProp(withPortrait, 'lamp', images, 'landscape'), 'lantern-prop');
  assert.equal(flameOnProp(withPortrait, 'lamp', images, 'portrait'), 'host');
});
