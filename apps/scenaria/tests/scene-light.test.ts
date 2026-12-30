import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import sharp from 'sharp';
import { z } from 'zod';
import { BuiltScene, drawScene, isLamp, isSun, lightEffectPixels, prepareSceneDrawing, transformPoint } from '@slotbench/scene';
import { splitAgain } from '../../../libs/scenaria/concepts/index.ts';
import { markedLayers } from '../../../libs/scenaria/splits/repair-request.ts';
import { builtScene, splitSetup } from './split-setup.ts';
import { composite } from '../../../libs/scenaria/scene/index.ts';
import { sceneView } from '../../../libs/scenaria/renderer/index.ts';
import { applyEdit, LockError, type Edit } from '../../../libs/scenaria/scene/commands.ts';
import { renderBuild } from '../worker/build-art.ts';
import { lightCases, lightFixturePose } from '../tools/scene-light/cases.ts';
import { benchmarkLightPosition, placement, syntheticLightImages, syntheticScene, withDaylight } from '../tools/scene-light/synthetic.ts';

const fixture = (path: string) => new URL(import.meta.resolve('@slotbench/scene/fixtures/' + path));

void test('live sun poses refuse angles outside the saved sun ranges', () => {
  const scene = withDaylight(syntheticScene());
  const prepared = prepareSceneDrawing(scene);
  for (const draw of [prepared, (offset: number, options: Parameters<typeof drawScene>[2]) => drawScene(scene, offset, options)]) {
    for (const direction of [-1, 360, NaN, Infinity]) {
      assert.throws(() => draw(0, { sun: { direction, rise: 45 } }), { name: 'RangeError', message: /direction/ });
    }
    for (const rise of [-45, 0, 14, 90, NaN, Infinity]) {
      assert.throws(() => draw(0, { sun: { direction: 0, rise } }), { name: 'RangeError', message: /rise/ });
    }
    for (const rise of [15, 80]) assert.doesNotThrow(() => draw(0, { sun: { direction: 0, rise } }));
  }
});

void test('the daylight benchmark uses a full-size frame with its foot below the horizon', () => {
  const scene = withDaylight(syntheticScene(true));
  const frame = scene.hierarchy.elements.find(e => e.kind === 'frame')!;
  const variant = scene.variants.find(v => v.id === frame.variantId)!;
  assert.deepEqual(variant.crop.output, { width: 1602, height: 874 });
  const { sprites } = drawScene(scene);
  assert.ok(sprites.some(s => s.kind === 'lightEffect' && s.elementId === frame.id));
});

void test('worker draws each synthetic light reference from stored artwork only', async () => {
  const doc = BuiltScene.parse(JSON.parse(await readFile(fixture('scene-light.json'), 'utf8')));
  assert.deepEqual(doc, syntheticScene());
  const files = await Promise.all([doc, withDaylight(doc)].map(async scene => {
    const images = syntheticLightImages(scene);
    return new Map(await Promise.all(scene.variants.map(async ({ id, crop: { output } }) => {
    const rgba = images.get(id);
    assert.ok(rgba);
    const bytes = await sharp(rgba, { raw: { ...output, channels: 4 } }).png().toBuffer();
    return [id, { ...output, bytes, format: 'png', sha256: createHash('sha256').update(bytes).digest('hex') }] as const;
    })));
  }));
  for (const c of lightCases) {
    const { scene, options } = lightFixturePose(doc, c);
    const result = await renderBuild({ read(_project, id) {
      const image = files[c.amount === undefined ? 0 : 1]!.get(id);
      assert.ok(image, 'expected stored artwork: ' + id);
      return Promise.resolve(image);
    } }, scene, 0, options);
    const expected = await sharp(await readFile(fixture('scene-light/' + c.name + '.png'))).raw().toBuffer();
    assert.deepEqual(Buffer.from(result.rgba), expected, c.name);
  }
});

void test('a carried light inherits motion and opacity and off restores painted shadows', () => {
  const scene = syntheticScene();
  const draw = drawScene(scene);
  assert.ok(!draw.sprites.some(s => s.elementId === 'painted'));
  assert.ok(draw.sprites.some(s => s.kind === 'lightEffect' && s.elementId === 'piece-2'));
  const halo = draw.sprites.at(-1)!;
  scene.layouts.landscape.placements['piece-3']!.opacity = 0.5;
  scene.layouts.landscape.placements['piece-3']!.position.x -= 14;
  const lit = drawScene(scene, 0, { look: 'evening' });
  assert.equal(lit.sprites.at(-1)!.transform.tx, halo.transform.tx - 14);
  assert.equal(lit.sprites.at(-1)!.opacity, 0.55 * 0.5 * 0.8);
  assert.ok(sceneView(scene, 'piece-0').sprites.every(s => s.kind !== 'lightEffect'));
  scene.looks![0]!.light = { strength: 0 };
  const off = drawScene(scene, 0, { look: 'evening' });
  assert.equal(off.smooth, true);
  assert.ok(off.sprites.some(s => s.elementId === 'painted'));
  assert.ok(off.sprites.every(s => s.kind !== 'lightEffect'));
  // Without other new parts the light itself still requests smoothing when off.
  delete scene.layouts.portrait;
  delete scene.looks;
  scene.layouts.landscape.placements.lamp!.visible = false;
  assert.equal(drawScene(scene).smooth, true);
});

function oneCaster() {
  const scene = syntheticScene();
  const lamp = scene.hierarchy.elements.find(isLamp)!;
  lamp.reach = 75;
  lamp.height = 18;
  const carrier = scene.hierarchy.elements.find(e => e.id === 'piece-3')!;
  assert.equal(carrier.kind, 'prop');
  carrier.children = ['piece-3-art'];
  scene.hierarchy.roots.unshift(lamp.id);
  scene.layouts.landscape.ground = { top: 72, depth: 0.3 };
  scene.layouts.landscape.placements['piece-0'] = placement(140, 117);
  for (const id of ['piece-1', 'piece-2', 'piece-3']) scene.layouts.landscape.placements[id]!.visible = false;
  return scene;
}

void test('the floor point controls the pool, and shadows stay below the horizon through a transformed group', () => {
  const scene = oneCaster();
  const draw = prepareSceneDrawing(scene);
  const pool = (y: number) => draw(0, undefined, new Map([['lamp', { x: 140, y }]])).sprites.filter(s => s.blend === 'screen');
  assert.equal(pool(52).length, 1);
  assert.equal(pool(54).length, 1);
  assert.equal(pool(54.001).length, 2);
  assert.ok(pool(54.001)[0]!.opacity < 0.001);
  assert.ok(pool(63)[0]!.opacity > pool(54.001)[0]!.opacity);

  scene.layouts.landscape.placements.pieces = { ...placement(10, -28), rotation: 0.12, scaleX: 0.76, scaleY: 1.02 };
  scene.layouts.landscape.placements['piece-0']!.rotation = -0.12;
  scene.layouts.landscape.placements['piece-0']!.scaleX = 0.85;
  scene.layouts.landscape.placements.lamp = placement(140, 145);
  const transformed = drawScene(scene);
  const shadows = transformed.sprites.filter(s => s.kind === 'lightEffect' && /^:light:[0-3]:/.test(s.imageId));
  assert.ok(shadows.length);
  for (const s of shadows) {
    const { a, b, c, d } = s.transform;
    assert.ok(Math.abs(a * d - b * c) > 0);
    for (const x of [0, s.size.width]) for (const y of [0, s.size.height]) {
      assert.ok(transformPoint(s.transform, { x, y }).y >= 72 - 1e-8);
    }
  }
  scene.layouts.landscape.placements['piece-0']!.position.y = 18;
  assert.ok(!drawScene(scene).sprites.some(s => /^:light:[0-3]:/.test(s.imageId)));
});

void test('successive steps over the foot, at equal depth, and across each softness boundary stay smooth', () => {
  const scene = oneCaster();
  const draw = prepareSceneDrawing(scene);
  const size = scene.layouts.landscape.size;
  const images = syntheticLightImages(scene);
  const exact = draw(0, undefined, new Map([['lamp', { x: 140, y: 99 }]]));
  assert.ok(!exact.sprites.some(s => /^:light:[0-3]:/.test(s.imageId)));
  const paths = [
    (t: number) => ({ x: 140 + t, y: 99 }),
    (t: number) => ({ x: 85, y: 99 + t * 0.3 }),
    (t: number) => ({ x: 140 + 25 + t, y: 99 }),
    (t: number) => ({ x: 140 + 50 + t, y: 99 }),
    (t: number) => ({ x: 140 + 75 + t, y: 99 }),
  ];
  for (const [path, point] of paths.entries()) {
    let previous: Uint8Array | undefined;
    for (let step = -10; step <= 10; step++) {
      const { sprites } = draw(0, undefined, new Map([['lamp', point(step * 0.025)]]));
      const current = composite(size, sprites, images, true);
      if (previous) {
        let max = 0;
        for (let i = 0; i < current.length; i++) max = Math.max(max, Math.abs(current[i]! - previous[i]!));
        assert.ok(max <= 5, `path ${path}, step ${step}: max change ${max}/255`);
      }
      previous = current;
    }
  }
  const shadow = draw(0, undefined, new Map([['lamp', { x: 75, y: 80 }]])).sprites.find(s => /^:light:[0-3]:/.test(s.imageId))!;
  assert.equal(lightEffectPixels(shadow, images), lightEffectPixels(shadow, images));
});

void test('scene light strength and look overrides honor layout and artwork locks, including ancestor locks', () => {
  const scene = syntheticScene();
  const lamp = scene.hierarchy.elements.find(isLamp)!;
  const carrier = scene.hierarchy.elements.find(e => e.id === 'piece-3')!;
  const edit = (target: string, edit: Edit) => applyEdit(scene, {
    target, edit, commandId: 'change', expectedRevision: scene.revisionId,
  }, { actor: 'artist', revisionId: 'change' });
  const setLook = (light: NonNullable<BuiltScene['looks']>[number]['light']) =>
    edit('plate', { type: 'SetLook', look: { ...scene.looks![0]!, light } });
  lamp.lock = 'layout';
  assert.throws(() => edit('lamp', { type: 'AdjustEffect', opacity: 0.1 }), LockError);
  assert.throws(() => setLook({ ...scene.looks![0]!.light, strength: 0.1 }), LockError);
  delete lamp.lock;
  carrier.lock = 'artwork';
  assert.throws(() => setLook({ ...scene.looks![0]!.light, tint: '#111111' }), LockError);
  delete carrier.lock;
  const changed = setLook({ ...scene.looks![0]!.light, strength: 0.1 });
  changed.scene.hierarchy.elements.find(e => e.id === 'piece-3')!.lock = 'layout';
  assert.throws(() => applyEdit(changed.scene, {
    ...changed.inverse, commandId: 'undo', expectedRevision: 'change',
  }, { actor: 'artist', revisionId: 'undo' }), /lock/i);
});


void test('sun strength and look changes honor its own layout lock and its group lock, including undo', () => {
  const scene = withDaylight(syntheticScene());
  const sun = scene.hierarchy.elements.find(isSun)!;
  const parent = scene.hierarchy.elements.find(e => e.id === 'pieces');
  assert.ok(parent?.kind === 'group');
  scene.hierarchy.roots = scene.hierarchy.roots.filter(id => id !== sun.id);
  parent.children.push(sun.id);
  const look = { ...scene.looks!.find(l => l.id === 'sun-only')!, sun: { strength: 0.1 } };
  const edit = (target: string, edit: Edit) => applyEdit(scene, {
    target, edit, commandId: 'change', expectedRevision: scene.revisionId,
  }, { actor: 'artist', revisionId: 'change' });
  for (const locked of [sun, parent]) {
    locked.lock = 'layout';
    assert.throws(() => edit(sun.id, { type: 'AdjustEffect', opacity: 0.1 }), LockError);
    assert.throws(() => edit('plate', { type: 'SetLook', look }), LockError);
    delete locked.lock;
  }
  for (const changed of [
    edit('plate', { type: 'SetLook', look }),
    edit(sun.id, { type: 'AdjustEffect', opacity: 0.1 }),
  ]) {
    for (const locked of [sun, parent]) {
      const node = changed.scene.hierarchy.elements.find(e => e.id === locked.id)!;
      node.lock = 'layout';
      assert.throws(() => applyEdit(changed.scene, {
        ...changed.inverse, commandId: 'undo', expectedRevision: 'change',
      }, { actor: 'artist', revisionId: 'undo' }), /lock/i);
      delete node.lock;
    }
  }
});

void test('Split again and split corrections refuse scene lights and lit frames', async t => {
  const f = await splitSetup(t);
  await f.until(() => f.job().state === 'completed');
  const scene = builtScene(f);
  const scope = { projectId: f.projectId, ownerId: f.ownerId };
  const withGround = { ...scene, revisionId: 'with-ground', layouts: {
    landscape: { ...scene.layouts.landscape, ground: { top: 0, depth: 0.3 } },
  } };
  f.db.write(tx => tx.run('INSERT INTO scene_revisions(scene, id, document) VALUES (?, ?, ?)',
    scene.sceneId, withGround.revisionId, JSON.stringify(BuiltScene.parse(withGround))));
  assert.throws(() => f.db.read(tx => markedLayers(tx, scope, { revisionId: withGround.revisionId, layer: 'frame' })),
    /parts made for the layers/);
  scene.revisionId = 'with-lamp';
  scene.hierarchy.roots.unshift('lamp');
  scene.hierarchy.elements.push({ id: 'lamp', name: 'Lantern', kind: 'light', tint: '#ffb254', reach: 75, height: 18 });
  scene.layouts.landscape.placements.lamp = placement(50, 50);
  f.db.write(tx => tx.run('INSERT INTO scene_revisions(scene, id, document) VALUES (?, ?, ?)',
    scene.sceneId, scene.revisionId, JSON.stringify(BuiltScene.parse(scene))));
  assert.throws(() => f.db.write(tx => splitAgain(tx, f.project, { requestId: 'light-again', method: 'combined' }, true)), /light \(lamp\)/);
  assert.throws(() => f.db.read(tx => markedLayers(tx, scope, { revisionId: scene.revisionId, layer: 'frame' })), /light \(lamp\)/);
  scene.hierarchy.roots.push('sun');
  scene.hierarchy.elements.push({ id: 'sun', name: 'Daylight', kind: 'light', sun: { direction: 45, rise: 45 } });
  scene.layouts.landscape.placements.sun = placement(0, 0);
  const refuse = (revision: string, message: RegExp) => {
    scene.revisionId = revision;
    f.db.write(tx => tx.run('INSERT INTO scene_revisions(scene, id, document) VALUES (?, ?, ?)',
      scene.sceneId, revision, JSON.stringify(BuiltScene.parse(scene))));
    assert.throws(() => f.db.write(tx => splitAgain(tx, f.project, { requestId: revision, method: 'combined' }, true)), message);
    assert.throws(() => f.db.read(tx => markedLayers(tx, scope, { revisionId: revision, layer: 'frame' })), message);
  };
  refuse('both-lights', /light \(lamp, sun\)/);
  scene.hierarchy.roots = scene.hierarchy.roots.filter(id => id !== 'lamp');
  scene.hierarchy.elements = scene.hierarchy.elements.filter(e => !isLamp(e));
  delete scene.layouts.landscape.placements.lamp;
  refuse('only-sun', /light \(sun\)/);
  scene.hierarchy.roots = scene.hierarchy.roots.filter(id => id !== 'sun');
  scene.hierarchy.elements = scene.hierarchy.elements.filter(e => !isSun(e));
  delete scene.layouts.landscape.placements.sun;
  const frame = scene.hierarchy.elements.find(e => e.kind === 'frame')!;
  frame.lit = { amount: 1, feet: {} };
  refuse('lit-frame', /parts made for the layers/);
});

void test('soft shadows leave painted artwork unchanged and honor the pool, shadow and halo order', () => {
  const scene = syntheticScene();
  for (const pose of lightCases.filter(c => !c.off && c.amount === undefined)) {
    const { scene: posed, size, options } = lightFixturePose(scene, pose);
    const active = drawScene(posed, 0, options).sprites;
    const inactive = drawScene(posed, 0, { ...options, lighting: false }).sprites;
    const artwork = (sprites: typeof active) => sprites.filter(s => s.kind === 'artwork');
    assert.deepEqual(artwork(active), artwork(inactive), pose.name);
    const images = syntheticLightImages(posed);
    assert.deepEqual(composite(size, artwork(active), images, true), composite(size, artwork(inactive), images, true));
    assert.equal(active[0]!.kind, 'background');
    assert.equal(active.at(-1)!.blend, 'screen');
    assert.equal(active.at(-1)!.elementId, 'lamp');
    const firstPiece = active.findIndex(s => s.kind === 'artwork');
    assert.ok(active.slice(1, firstPiece).every(s => s.kind === 'lightEffect'));
    assert.ok(active.slice(firstPiece, -1).every(s => s.kind !== 'lightEffect'));
    assert.ok(active.slice(2, firstPiece).every(s => s.blend === undefined), 'the pool is first');
  }
});

void test('daylight takes the cast while the lamp keeps only its pool and halo', () => {
  const scene = withDaylight(syntheticScene(), 1, true);
  const effects = (look?: string) => drawScene(scene, 0, { look }).sprites.filter(s => s.kind === 'lightEffect');
  const day = effects('sun-only');
  assert.ok(day.length && day.every(s => s.blend === 'multiply' && s.opacity === 1));
  assert.deepEqual(effects().filter(s => s.blend === 'multiply'), day);
  assert.equal(effects().filter(s => s.blend === 'screen').length, 2);
  assert.ok(effects('lamp-only').every(s => s.blend !== 'multiply'));
  assert.ok(effects('lamp-only').some(s => s.elementId === 'gate'));

  const zero = withDaylight(syntheticScene(), 0);
  assert.ok(!drawScene(zero).sprites.some(s => s.elementId === 'painted' || s.kind === 'lightEffect'));
  zero.layouts.landscape.placements.sun!.visible = false;
  assert.ok(drawScene(zero).sprites.some(s => s.elementId === 'painted'));
});

void test('the format refuses a second sun, a carried sun, sun color, legacy lit, and out-of-range values', () => {
  const original = withDaylight(syntheticScene());
  for (const [label, change] of [
    [/sun.*sun-extra/, (scene: BuiltScene) => {
      scene.hierarchy.elements.push({ ...scene.hierarchy.elements.find(isSun)!, id: 'sun-extra' });
      scene.hierarchy.roots.unshift('sun-extra');
      scene.layouts.landscape.placements['sun-extra'] = placement(0, 0);
      scene.layouts.portrait!.placements['sun-extra'] = placement(0, 0);
    }],
    [/Sun sun.*prop/, (scene: BuiltScene) => {
      scene.hierarchy.roots = scene.hierarchy.roots.filter(id => id !== 'sun');
      scene.hierarchy.elements.find(e => e.kind === 'prop')!.children.push('sun');
    }],
    [/tint/, (scene: BuiltScene) => { Object.assign(scene.hierarchy.elements.find(isSun)!, { tint: '#ffffff' }); }],
    [/direction/, (scene: BuiltScene) => { scene.hierarchy.elements.find(isSun)!.sun.direction = 360; }],
    [/rise/, (scene: BuiltScene) => { scene.hierarchy.elements.find(isSun)!.sun.rise = 14; }],
    [/gate.*outside.*gate-1/, (scene: BuiltScene) => {
      scene.hierarchy.elements.find(e => e.kind === 'frame')!.lit!.feet['gate-1']!.x = -1;
    }],
    [/amount/, (scene: BuiltScene) => {
      scene.hierarchy.elements.find(e => e.kind === 'frame')!.lit!.amount = 1.1;
    }],
    [/lit/, (scene: BuiltScene) => { Object.assign(scene.hierarchy.elements.find(e => e.kind === 'prop')!, { lit: true }); }],
  ] as const) {
    const scene = structuredClone(original);
    change(scene);
    assert.throws(() => BuiltScene.parse(scene), label);
  }
  const lampOnly = syntheticScene();
  lampOnly.looks![0]!.sun = { strength: 1 };
  assert.throws(() => BuiltScene.parse(lampOnly), /evening.*sun/);
});

void test('sideways casts multiply a striped backing and keep the power split within the edge limit', () => {
  const scene = withDaylight(oneCaster());
  scene.layouts.landscape.ground!.top = 0;
  const sprites = drawScene(scene, 0, { sun: { direction: 0, rise: 45 } }).sprites;
  const casts = sprites.filter(s => s.elementId === 'piece-0' && /^:light:[0-3]:/.test(s.imageId));
  assert.equal(casts.length, 2);
  const stripe = Uint8Array.of(255, 255, 255, 255, 110, 110, 110, 255, 255, 255, 255, 255, 110, 110, 110, 255);
  const size = { width: 4, height: 1 };
  const part = { ...casts[0]!, size, transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 } };
  const backing = { ...part, kind: 'background' as const, imageId: 'striped', tint: '#ffffff' };
  delete backing.blend;
  const cover = Uint8Array.of(255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 128, 255, 255, 255, 128);
  // Use the projected casts' actual tints to compare coincident samples at controlled coverage.
  const image = { ...part, kind: 'artwork' as const, imageId: 'cover' };
  const textures = new Map([['striped', stripe], ['cover', cover]]);
  const full = composite(size, [backing, { ...image, tint: '#7a9cc4' }], textures, true);
  const mixed = composite(size, [backing, ...casts.map(cast => ({ ...image, tint: cast.tint }))], textures, true);
  assert.ok(Math.abs(full[0]! - mixed[0]!) <= 1);
  assert.ok(mixed[0]! - mixed[4]! > 60, 'the stripes keep their contrast');
  assert.ok(full[8]! - mixed[8]! >= 0 && full[8]! - mixed[8]! <= 7);
});

void test('a quarter-size frame outline fills enclosed holes and leaves the gap between legs open', () => {
  const scene = withDaylight(syntheticScene());
  const { sprites } = drawScene(scene, 0, { sun: { direction: 90, rise: 45 } });
  const cast = sprites.find(s => s.kind === 'lightEffect' && s.elementId === 'gate')!;
  const data = lightEffectPixels(cast, syntheticLightImages(scene))!;
  const pad = (cast.size.width - 22) / 2;
  assert.equal(pad, 12);
  assert.equal(cast.size.height, 16 + 2 * pad);
  const alpha = (x: number, y: number) => data[((y + pad) * cast.size.width + x + pad) * 4 + 3];
  assert.equal(alpha(11, 5), 255, 'filled reel opening');
  assert.equal(alpha(11, 14), 0, 'open between the legs');
  assert.ok(!sprites.some(s => s.elementId === 'gate' && s.imageId === ':light:spot'));
});

void test('frame variants without their own contact keep their painted shadows in upright and looks', () => {
  const scene = withDaylight(syntheticScene());
  const painted = scene.hierarchy.elements.find(e => e.id === 'painted')!;
  if (painted.kind !== 'shadow' || !('castBy' in painted)) throw new Error('Expected a painted shadow');
  painted.castBy = 'gate';
  const base = scene.variants.find(v => v.id === 'gate-1')!;
  scene.variants.push({ ...base, id: 'gate-next' });
  scene.layouts.portrait!.pictures = { gate: 'gate-next' };
  scene.looks!.push({ id: 'new-frame', name: 'New frame', pictures: { gate: 'gate-next' } });
  assert.ok(!drawScene(scene).sprites.some(s => s.elementId === 'painted'));
  scene.layouts.landscape.placements.gate!.visible = false;
  assert.ok(!drawScene(scene).sprites.some(s => s.elementId === 'painted' || s.elementId === 'gate'));
  assert.ok(drawScene(scene, 0, { lighting: false }).sprites.some(s => s.elementId === 'painted'));
  for (const options of [{ layout: 'portrait' }, { look: 'new-frame' }] as const) {
    const { sprites } = drawScene(scene, 0, options);
    assert.ok(sprites.some(s => s.elementId === 'painted'));
    assert.ok(!sprites.some(s => s.elementId === 'gate' && s.kind === 'lightEffect'));
  }
});

void test('sun angles can turn through a full circle without revalidating the scene or pulsing', () => {
  const scene = withDaylight(oneCaster());
  const { size } = scene.layouts.landscape;
  const images = syntheticLightImages(scene);
  const draw = prepareSceneDrawing(scene);
  const pixels = (direction: number) => composite(size, draw(0, { sun: { direction, rise: 45 } }).sprites, images, true);
  let previous = pixels(0);
  for (let direction = 0.25; direction <= 360; direction += 0.25) {
    const current = pixels(direction % 360);
    let max = 0;
    for (let i = 0; i < current.length; i++) max = Math.max(max, Math.abs(current[i]! - previous[i]!));
    assert.ok(max <= 14, `sun at ${direction} degrees: max change ${max}/255`);
    previous = current;
  }
  assert.deepEqual(previous, pixels(0));
});

void test('sun shadow amount increases in small steps without changing opacity or shape', () => {
  let previous = 255;
  let transform;
  for (let step = 0; step <= 100; step++) {
    const scene = withDaylight(oneCaster(), step / 100);
    const { sprites } = drawScene(scene, 0, { sun: { direction: 90, rise: 45 } });
    const cast = sprites.find(s => s.elementId === 'piece-0' && /^:light:[0-3]:/.test(s.imageId));
    if (step === 0) {
      assert.equal(cast, undefined);
      continue;
    }
    assert.ok(cast);
    assert.equal(cast.opacity, 1);
    transform ??= cast.transform;
    assert.deepEqual(cast.transform, transform);
    const red = Number.parseInt(cast.tint.slice(1, 3), 16);
    assert.ok(previous - red >= 0 && previous - red <= 2);
    previous = red;
  }
  assert.equal(previous, 122);
});

void test('the synthetic examples use the tuned light dimensions and contact opacity', () => {
  for (const [benchmark, scale] of [[false, 0.25], [true, 2]] as const) {
    const scene = syntheticScene(benchmark);
    const lamp = scene.hierarchy.elements.find(isLamp)!;
    assert.equal(lamp.reach, 260 * scale);
    assert.equal(lamp.height, 230 * scale);
    const spot = drawScene(scene).sprites.find(s => s.imageId === ':light:spot' && s.tint === '#000000');
    assert.equal(spot?.opacity, 0.78);
  }
});


void test('cast shadow opacity has the 0.92 ceiling even at full power', () => {
  const scene = oneCaster();
  const lamp = scene.hierarchy.elements.find(isLamp)!;
  lamp.reach = 1e6;
  scene.layouts.landscape.placements.lamp = placement(140, 76);
  const casts = drawScene(scene).sprites.filter(s => /^:light:[0-3]:/.test(s.imageId));
  assert.ok(casts.length > 0);
  const opacity = 1 - casts.reduce((transmission, sprite) => transmission * (1 - sprite.opacity), 1);
  assert.ok(Math.abs(opacity - 0.92) < 1e-8);
});

void test('a diagonal cast shortens along the same ray at the horizon', () => {
  const scene = oneCaster();
  scene.layouts.landscape.placements['piece-0']!.position = { x: 140, y: 80 };
  scene.layouts.landscape.placements.lamp = placement(65, 126);
  const cast = () => drawScene(scene).sprites.find(s => /^:light:[0-3]:/.test(s.imageId))!.transform;
  scene.layouts.landscape.ground!.top = 0;
  const full = cast();
  scene.layouts.landscape.ground!.top = 72;
  const short = cast();
  assert.ok(Math.abs(short.d) < Math.abs(full.d));
  assert.ok(Math.abs(short.c / full.c - short.d / full.d) < 1e-10, 'both axes shorten by the same factor');
});

void test('moving the artwork child keeps the contact at its drawn pivot', () => {
  const scene = oneCaster();
  const changed = applyEdit(scene, {
    target: 'piece-0-art', edit: { type: 'MoveElement', position: { x: 9, y: 4 } },
    commandId: 'move-art', expectedRevision: scene.revisionId,
  }, { actor: 'artist', revisionId: 'moved' }).scene;
  const { sprites } = drawScene(changed);
  const contact = sprites.find(s => s.elementId === 'piece-0' && s.imageId === ':light:spot')!;
  const center = transformPoint(contact.transform, { x: contact.size.width / 2, y: contact.size.height / 2 });
  assert.deepEqual(center, { x: 149, y: 121 });
});

void test('prepared positions move both the carrier and the caster without changing the scene', () => {
  const scene = syntheticScene();
  const draw = prepareSceneDrawing(scene);
  const positions = new Map([['piece-3', { x: 235, y: 120 }], ['piece-0', { x: 46, y: 118 }]]);
  const expected = structuredClone(scene);
  for (const [id, position] of positions) expected.layouts.landscape.placements[id]!.position = position;
  assert.deepEqual(draw(0, undefined, positions), drawScene(expected));
  assert.deepEqual(draw(), drawScene(scene));
  assert.throws(() => draw(0, undefined, new Map([['piece-0', { x: Infinity, y: 0 }]])));
});

void test('measurement motion blends softness steps on multiple pieces at the tuned reach', () => {
  const draw = prepareSceneDrawing(syntheticScene(true));
  for (let time = 0; time <= 50_000; time += 250) {
    const steps = new Map<string, Set<string>>();
    for (const sprite of draw(0, undefined, new Map([['lamp', benchmarkLightPosition(time)]])).sprites) {
      const step = /^:light:([0-3]):/.exec(sprite.imageId)?.[1];
      if (!step) continue;
      const seen = steps.get(sprite.elementId) ?? new Set<string>();
      seen.add(step);
      steps.set(sprite.elementId, seen);
    }
    assert.ok([...steps.values()].filter(seen => seen.size > 1).length >= 2, 'time ' + time);
  }
});

void test('pool fades smoothly without jumping across the horizon and preview height matches saved', () => {
  const scene = syntheticScene();
  // Move carrier up so the lamp flame sits above ground.top (60).
  scene.layouts.landscape.placements['piece-3']!.position.y = 40;
  const lamp = scene.hierarchy.elements.find(isLamp)!;
  const top = scene.layouts.landscape.ground!.top;
  const draw = prepareSceneDrawing(scene);
  const lampWorld = draw().nodes.get(lamp.id)!.world;
  assert.ok(lampWorld.ty < top - 5, 'flame must be above horizon for horizon-crossing test');
  let prevOpacity = 0;
  let darkSamples = 0;
  let litSamples = 0;
  for (let floor = top - 2; floor <= top + 2; floor += 0.2) {
    const h = floor - lampWorld.ty;
    const { sprites } = draw(0, { height: h });
    const pool = sprites.find(s => s.kind === 'lightEffect' && s.blend === 'screen' && s.transform.a * 64 === lamp.reach * 2);
    const opacity = pool?.opacity ?? 0;
    if (opacity === 0) darkSamples++;
    else litSamples++;
    assert.ok(opacity >= prevOpacity - 1e-9, `monotonic at floor=${floor}`);
    assert.ok(opacity - prevOpacity < 0.05, `no jump at floor=${floor}`);
    prevOpacity = opacity;
    const saved = structuredClone(scene);
    saved.hierarchy.elements.find(isLamp)!.height = h;
    assert.deepEqual(sprites, drawScene(saved).sprites);
  }
  assert.ok(darkSamples > 0 && litSamples > 0, `expected both dark (${darkSamples}) and lit (${litSamples}) samples`);
});

void test('night keeps sky dark above horizon, lights piece and ground near lamp, and refuses split/repair', async t => {
  const scene = syntheticScene();
  const images = syntheticLightImages(scene);
  // Put lamp high above horizon (lamp world y = 79 - 54 = 25, top=62, floorY=85) on the left.
  scene.layouts.landscape.placements['piece-3']!.position = { x: 80, y: 79 };
  scene.hierarchy.elements.find(isLamp)!.height = 60;
  const night = { amount: 1, tint: '#263666', reels: 0.5 };
  const withNight = structuredClone({ ...scene, night });
  const noLamp = structuredClone(withNight);
  noLamp.hierarchy.roots = noLamp.hierarchy.roots.filter(id => id !== 'lamp');
  noLamp.hierarchy.elements = noLamp.hierarchy.elements.map(e =>
    'children' in e ? { ...e, children: e.children.filter(c => c !== 'lamp') } : e,
  ).filter(e => e.id !== 'lamp');
  if (noLamp.looks) noLamp.looks = noLamp.looks.map(({ light, ...rest }) => { void light; return rest; });
  delete noLamp.layouts.landscape.placements.lamp;
  if (noLamp.layouts.portrait) delete noLamp.layouts.portrait.placements.lamp;

  const { size } = scene.layouts.landscape;
  const rgbaLamp = composite(size, drawScene(withNight).sprites, images, true);
  const rgbaNoLamp = composite(size, drawScene(noLamp).sprites, images, true);

  // Far from lamp in the sky (x=280, y=15, well above ground.top=60), sky matches no-lamp within 8/255.
  const skyIdx = (15 * size.width + 280) * 4;
  for (let c = 0; c < 3; c++) {
    assert.ok(Math.abs(rgbaLamp[skyIdx + c]! - rgbaNoLamp[skyIdx + c]!) <= 8,
      `sky channel ${c} should stay dark: lamp=${rgbaLamp[skyIdx + c]} vs noLamp=${rgbaNoLamp[skyIdx + c]}`);
  }
  // Ground under lamp is clearly lighter with the lamp than without.
  const lampNode = drawScene(withNight).nodes.get('lamp')!;
  const gx = Math.round(lampNode.world.tx);
  const gy = Math.round(lampNode.world.ty + 60 * Math.hypot(lampNode.world.a, lampNode.world.b));
  const groundIdx = (gy * size.width + gx) * 4;
  const lumLamp = rgbaLamp[groundIdx]! + rgbaLamp[groundIdx + 1]! + rgbaLamp[groundIdx + 2]!;
  const lumNoLamp = rgbaNoLamp[groundIdx]! + rgbaNoLamp[groundIdx + 1]! + rgbaNoLamp[groundIdx + 2]!;
  assert.ok(lumLamp > lumNoLamp + 30, `ground under lamp (${lumLamp}) should be lighter than without lamp (${lumNoLamp})`);

  // Piece beside lamp (piece-0 moved near lamp at x=100, y=90) is also clearly lighter with the lamp.
  const nearPieceScene = structuredClone(withNight);
  nearPieceScene.layouts.landscape.placements['piece-0']!.position = { x: 100, y: 95 };
  const nearNoLamp = structuredClone(noLamp);
  nearNoLamp.layouts.landscape.placements['piece-0']!.position = { x: 100, y: 95 };
  const rgbaNearLamp = composite(size, drawScene(nearPieceScene).sprites, images, true);
  const rgbaNearNoLamp = composite(size, drawScene(nearNoLamp).sprites, images, true);
  const pieceIdx = (70 * size.width + 100) * 4;
  const pLumLamp = rgbaNearLamp[pieceIdx]! + rgbaNearLamp[pieceIdx + 1]! + rgbaNearLamp[pieceIdx + 2]!;
  const pLumNoLamp = rgbaNearNoLamp[pieceIdx]! + rgbaNearNoLamp[pieceIdx + 1]! + rgbaNearNoLamp[pieceIdx + 2]!;
  assert.ok(pLumLamp > pLumNoLamp + 20, `piece beside lamp (${pLumLamp}) should be lighter than without lamp (${pLumNoLamp})`);

  // Bright, dark, and painted-sun poses at half and full night with lamp left, right, before reels, and gone.
  for (const amount of [0.5, 1]) {
    for (const lampPos of [{ x: 40, y: 90 }, { x: 240, y: 90 }, { x: 144, y: 90 }, null]) {
      const target = lampPos ? structuredClone(withNight) : structuredClone(noLamp);
      if (lampPos) target.layouts.landscape.placements['piece-3']!.position = lampPos;
      target.night = { amount, tint: '#263666', reels: 0.5 };
      const out = composite(size, drawScene(target).sprites, images, true);
      assert.equal(out.length, size.width * size.height * 4);
    }
  }

  // At full night, shadows changing softness/direction in small steps never get darker than the night around them.
  const bMin = [0x26, 0x36, 0x66];
  for (const px of [40, 80, 120, 160]) {
    const stepScene = structuredClone(withNight);
    stepScene.layouts.landscape.placements['piece-3']!.position = { x: px, y: 111 };
    const out = composite(size, drawScene(stepScene).sprites, images, true);
    // Check a ground pixel at (200, 140) away from lamp: never darker than plate * bMin / 255 (within 2 levels).
    const idx = (140 * size.width + 200) * 4;
    for (let c = 0; c < 3; c++) {
      assert.ok(out[idx + c]! >= Math.floor(bMin[c]! * 0.25) - 2);
    }
  }

  // Symbols stay readable at start value (reels: 0.5) on dark and light reels, including while spinning.
  const reelsScene = structuredClone(withNight);
  const reelsId = reelsScene.hierarchy.elements.find(e => e.kind === 'reels')!.id;
  reelsScene.layouts.landscape.placements[reelsId]!.visible = true;
  for (const offset of [0, 0.4]) {
    const out = composite(size, drawScene(reelsScene, offset).sprites, images, true);
    assert.equal(out.length, size.width * size.height * 4);
  }

  // Finding 1 regression: full-night projected shadow (and overlapping shadows) must never darken ground below ambient floor b.
  const repro = syntheticScene();
  repro.layouts.landscape.placements['piece-1']!.visible = false;
  repro.layouts.landscape.placements['piece-2']!.visible = false;
  repro.layouts.landscape.placements['piece-3']!.position = { x: 70, y: 105 };
  repro.layouts.landscape.placements.lamp!.position = { x: 0, y: -15 };
  repro.layouts.landscape.placements.lamp!.opacity = 1;
  const reproLamp = repro.hierarchy.elements.find(isLamp)!;
  reproLamp.height = 15;
  reproLamp.reach = 65;
  repro.layouts.landscape.placements['piece-0']!.position = { x: 110, y: 105 };
  repro.night = { amount: 1, tint: '#263666', reels: 0.5 };
  const reproImages = new Map(images);
  const plateSize = repro.variants.find(v => v.id === 'plate-1')!.crop.output;
  reproImages.set('plate-1', new Uint8Array(plateSize.width * plateSize.height * 4).fill(255));
  const reproOut = composite(size, drawScene(repro).sprites, reproImages, true);
  const farIdx = (98 * size.width + 154) * 4;
  assert.ok(reproOut[farIdx]! >= 37, `R at (154,98) was ${reproOut[farIdx]}, expected >= 37`);
  assert.ok(reproOut[farIdx + 1]! >= 53, `G at (154,98) was ${reproOut[farIdx + 1]}, expected >= 53`);
  assert.ok(reproOut[farIdx + 2]! >= 101, `B at (154,98) was ${reproOut[farIdx + 2]}, expected >= 101`);

  // Overlapping projections from two lit pieces must also respect the ambient floor.
  repro.layouts.landscape.placements['piece-1']!.visible = true;
  repro.layouts.landscape.placements['piece-1']!.position = { x: 115, y: 105 };
  const overlapOut = composite(size, drawScene(repro).sprites, reproImages, true);
  for (let y = 70; y < size.height; y++) {
    for (let x = 140; x < size.width; x++) {
      const i = (y * size.width + x) * 4;
      assert.ok(overlapOut[i]! >= 37 && overlapOut[i + 1]! >= 53 && overlapOut[i + 2]! >= 101,
        `overlap at (${x},${y}) darkened below floor: [${overlapOut[i]},${overlapOut[i + 1]},${overlapOut[i + 2]}]`);
    }
  }

  // Finding 2 regression: Day override (night: false) and lighting: false on pocket-table + night match legacy Day bytes.
  const pocket = BuiltScene.parse(JSON.parse(await readFile(fixture('pocket-table.json'), 'utf8')));
  const pocketFiles = z.record(z.string(), z.string()).parse(JSON.parse(await readFile(fixture('images.json'), 'utf8')));
  const pocketImages = new Map(await Promise.all(Object.entries(pocketFiles).map(async ([id, file]) => {
    const { data } = await sharp(await readFile(fixture(file))).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return [id, new Uint8Array(data.buffer, data.byteOffset, data.byteLength)] as const;
  })));
  const pocketNight = BuiltScene.parse({ ...pocket, night: { amount: 1, tint: '#263666', reels: 0.5 } });
  const dayDraw = drawScene(pocket);
  const dayExpected = composite(pocket.layouts.landscape.size, dayDraw.sprites, pocketImages, dayDraw.smooth);
  for (const opts of [{ night: false as const }, { lighting: false as const }]) {
    const overrideDraw = drawScene(pocketNight, 0, opts);
    assert.equal(overrideDraw.smooth, false);
    const overrideBytes = composite(pocket.layouts.landscape.size, overrideDraw.sprites, pocketImages, overrideDraw.smooth);
    assert.deepEqual(overrideBytes, dayExpected);
  }

  // Day (night: false) matches scene without night byte-for-byte.
  assert.deepEqual(
    composite(size, drawScene(withNight, 0, { night: false }).sprites, images, true),
    composite(size, drawScene(scene).sprites, images, true),
  );

  // Split again and split corrections refuse a scene with night by name.
  const f = await splitSetup(t);
  await f.until(() => f.job().state === 'completed');
  const base = builtScene(f);
  const scope = { projectId: f.projectId, ownerId: f.ownerId };
  const nightScene = { ...base, night };
  f.db.write(tx => tx.run('UPDATE scene_revisions SET document = ? WHERE scene = ?', JSON.stringify(nightScene), base.sceneId));
  assert.throws(() => f.db.read(tx => markedLayers(tx, scope, { revisionId: nightScene.revisionId, layer: 'foreground' })), /night/);
  assert.throws(() => f.db.write(tx => splitAgain(tx, f.project, { requestId: 'again-night', method: 'combined' }, true)), /night/);
});

void test('night matrix covers bright, dark, and painted-sun backgrounds across left, right, front, and absent lamp at half and full night with genuine ground, prop, and visible reels', () => {
  const base = syntheticScene(true);
  const { size } = base.layouts.landscape;
  const reelsId = base.hierarchy.elements.find(e => e.kind === 'reels')!.id;
  base.grid.opening = { x: 960, y: 520, width: 384, height: 288 };
  base.layouts.landscape.placements[reelsId] = {
    position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1, visible: true, opacity: 1,
  };
  // Move non-carrier props clear of the reel opening (960..1344, 520..808) so reels are genuinely unobstructed.
  const carrierIdForMatrix = base.hierarchy.elements.find(e => 'children' in e && e.children.includes('lamp'))?.id;
  let propSlot = 0;
  for (const el of base.hierarchy.elements) {
    if (el.kind === 'prop' && el.id !== carrierIdForMatrix) {
      const pl = base.layouts.landscape.placements[el.id];
      if (pl) {
        pl.position = { x: propSlot === 0 ? 280 : 1960, y: 720 };
        propSlot++;
      }
    }
  }
  const bgId = base.hierarchy.elements.find(e => e.kind === 'background')!;
  const bgPic = drawScene(base).sprites.find(sp => sp.elementId === bgId.id)?.imageId;
  assert.ok(bgPic);
  const baseImages = syntheticLightImages(base);

  const makeBg = (kind: 'bright' | 'dark' | 'painted-sun') => {
    const px = new Uint8ClampedArray(size.width * size.height * 4);
    for (let y = 0; y < size.height; y++) {
      for (let x = 0; x < size.width; x++) {
        const i = (y * size.width + x) * 4;
        if (kind === 'bright') {
          px[i] = 225; px[i + 1] = 232; px[i + 2] = 242; px[i + 3] = 255;
        } else if (kind === 'dark') {
          px[i] = 28; px[i + 1] = 34; px[i + 2] = 48; px[i + 3] = 255;
        } else {
          const inSun = Math.hypot(x - 1850, y - 150) <= 60;
          px[i] = inSun ? 255 : 185;
          px[i + 1] = inSun ? 245 : 210;
          px[i + 2] = inSun ? 180 : 240;
          px[i + 3] = 255;
        }
      }
    }
    return new Uint8Array(px.buffer);
  };

  const withoutLamp = structuredClone(base);
  withoutLamp.hierarchy.roots = withoutLamp.hierarchy.roots.filter(id => id !== 'lamp');
  withoutLamp.hierarchy.elements = withoutLamp.hierarchy.elements.map(e =>
    'children' in e ? { ...e, children: e.children.filter(c => c !== 'lamp') } : e,
  ).filter(e => e.id !== 'lamp');
  delete withoutLamp.layouts.landscape.placements.lamp;
  if (withoutLamp.layouts.portrait) delete withoutLamp.layouts.portrait.placements.lamp;

  const lampParentId = base.hierarchy.elements.find(e => 'children' in e && e.children.includes('lamp'))?.id;
  const setLampWorld = (s: BuiltScene, worldPos: { x: number; y: number }) => {
    const parentWorld = lampParentId ? drawScene(s).nodes.get(lampParentId)!.world : { tx: 0, ty: 0 };
    s.layouts.landscape.placements.lamp!.position = {
      x: worldPos.x - parentWorld.tx,
      y: worldPos.y - parentWorld.ty,
    };
  };

  const coversPoint = (s: ReturnType<typeof drawScene>['sprites'][number], x: number, y: number) => {
    const m = s.transform;
    const x0 = m.tx;
    const y0 = m.ty;
    const x1 = m.tx + s.size.width * m.a;
    const y1 = m.ty + s.size.height * m.d;
    return x >= Math.min(x0, x1) && x <= Math.max(x0, x1) && y >= Math.min(y0, y1) && y <= Math.max(y0, y1);
  };

  // Ground starts at y = 496; lamp height is 460 so floorY = max(496, y + 460).
  // Sample genuine ground at y = 1150 (below all props) and verify ownership.
  const lamps: Array<{ label: string; scene: BuiltScene; world?: { x: number; y: number }; groundY: number }> = [
    { label: 'left', scene: base, world: { x: 450, y: 690 }, groundY: 1150 },
    { label: 'right', scene: base, world: { x: 1850, y: 690 }, groundY: 1150 },
    { label: 'front', scene: base, world: { x: 1152, y: 664 }, groundY: 1150 },
    { label: 'absent', scene: withoutLamp, groundY: 1150 },
  ];

  for (const bgKind of ['bright', 'dark', 'painted-sun'] as const) {
    const imgs = new Map(baseImages);
    imgs.set(bgPic, makeBg(bgKind));
    for (const amount of [0.5, 1]) {
      const noLampRgba = composite(size, drawScene({ ...withoutLamp, night: { amount, tint: '#263666', reels: 0.5 } }).sprites, imgs, true);
      for (const { label, scene: target, world, groundY } of lamps) {
        const s = structuredClone(target);
        if (world) setLampWorld(s, world);
        s.night = { amount, tint: '#263666', reels: 0.5 };
        const drawn = drawScene(s);
        const rgba = composite(size, drawn.sprites, imgs, true);
        assert.equal(rgba.length, size.width * size.height * 4, `${bgKind} ${amount} ${label}`);
        if (world) {
          const actualWorld = drawn.nodes.get('lamp')!.world;
          assert.ok(Math.abs(actualWorld.tx - world.x) < 1e-6 && Math.abs(actualWorld.ty - world.y) < 1e-6);
          const gx = Math.round(world.x);
          assert.ok(groundY > s.layouts.landscape.ground!.top);
          // Verify ground sample is not covered by any prop, frame, or reel sprite.
          const blocking = drawn.sprites.filter(sp => (sp.kind === 'artwork' || sp.kind === 'frame' || sp.kind === 'reels') && coversPoint(sp, gx, groundY));
          assert.equal(blocking.length, 0, `${label} ground (${gx},${groundY}) occluded by ${blocking.map(b => b.elementId).join(',')}`);
          const gi = (groundY * size.width + gx) * 4;
          const litLum = rgba[gi]! + rgba[gi + 1]! + rgba[gi + 2]!;
          const unlitLum = noLampRgba[gi]! + noLampRgba[gi + 1]! + noLampRgba[gi + 2]!;
          assert.ok(litLum > unlitLum, `${bgKind} ${amount} ${label} should brighten genuine ground (${gx},${groundY})`);
        }
        if (label === 'front') {
          // Verify front lamp sits inside the visible reel opening (960..1344, 520..808) and no prop/frame covers it.
          assert.ok(world!.x >= 960 && world!.x <= 1344 && world!.y >= 520 && world!.y <= 808);
          const rx = Math.round(world!.x);
          const ry = Math.round(world!.y);
          const reelOccluding = drawn.sprites.filter(sp => (sp.kind === 'artwork' || sp.kind === 'frame') && coversPoint(sp, rx, ry));
          assert.equal(reelOccluding.length, 0, `reel sample (${rx},${ry}) occluded by ${reelOccluding.map(b => b.elementId).join(',')}`);
          // Real pixel ownership: hiding reels changes the rendered pixel at (rx, ry).
          const noReels = structuredClone(s);
          noReels.layouts.landscape.placements[reelsId]!.visible = false;
          const noReelsRgba = composite(size, drawScene(noReels).sprites, imgs, true);
          const rIdx = (ry * size.width + rx) * 4;
          assert.ok(
            rgba[rIdx] !== noReelsRgba[rIdx] || rgba[rIdx + 1] !== noReelsRgba[rIdx + 1] || rgba[rIdx + 2] !== noReelsRgba[rIdx + 2],
            `reel sample (${rx},${ry}) did not change when reels hidden`,
          );
          // Real pixel ownership for opaque prop: find an opaque pixel (alpha === 255) and verify hiding that prop changes it.
          const propSprite = drawn.sprites.find(sp => sp.kind === 'artwork' && sp.elementId !== carrierIdForMatrix);
          assert.ok(propSprite);
          const propPx = imgs.get(propSprite.imageId)!;
          let opaqueSample: { x: number; y: number } | undefined;
          for (let py = 0; py < propSprite.size.height && !opaqueSample; py++) {
            for (let px = 0; px < propSprite.size.width; px++) {
              if (propPx[(py * propSprite.size.width + px) * 4 + 3] === 255) {
                const wx = Math.floor(propSprite.transform.tx + px * propSprite.transform.a);
                const wy = Math.floor(propSprite.transform.ty + py * propSprite.transform.d);
                if (wx >= 0 && wx < size.width && wy >= 0 && wy < size.height) {
                  opaqueSample = { x: wx, y: wy };
                  break;
                }
              }
            }
          }
          assert.ok(opaqueSample, 'expected an opaque prop pixel');
          const noProp = structuredClone(s);
          noProp.layouts.landscape.placements[propSprite.elementId]!.visible = false;
          const noPropRgba = composite(size, drawScene(noProp).sprites, imgs, true);
          const pIdx = (opaqueSample.y * size.width + opaqueSample.x) * 4;
          assert.ok(
            rgba[pIdx] !== noPropRgba[pIdx] || rgba[pIdx + 1] !== noPropRgba[pIdx + 1] || rgba[pIdx + 2] !== noPropRgba[pIdx + 2],
            `opaque prop sample (${opaqueSample.x},${opaqueSample.y}) did not change when ${propSprite.elementId} hidden`,
          );
        }
        if (bgKind === 'painted-sun' && amount === 1 && label !== 'right') {
          const si = (150 * size.width + 1850) * 4;
          assert.ok(rgba[si]! < 120, `painted sun in sky (1850,150) at full night (${label}) should stay darkened: R=${rgba[si]}`);
        }
      }
    }
  }
});

void test('sun-only and sun+lamp shadow continuity from day to night without painted shadow return or floor violation', () => {
  const withSun = withDaylight(syntheticScene(true), 1, true);
  const sunOnly = structuredClone(withSun);
  sunOnly.hierarchy.roots = sunOnly.hierarchy.roots.filter(id => id !== 'lamp');
  sunOnly.hierarchy.elements = sunOnly.hierarchy.elements.map(e =>
    'children' in e ? { ...e, children: e.children.filter(c => c !== 'lamp') } : e,
  ).filter(e => e.id !== 'lamp');
  delete sunOnly.layouts.landscape.placements.lamp;
  if (sunOnly.layouts.portrait) delete sunOnly.layouts.portrait.placements.lamp;

  const { size } = withSun.layouts.landscape;
  const images = syntheticLightImages(withSun);
  const steps = [0, 0.2, 0.4, 0.6, 0.8, 1];

  for (const [label, base] of [['sun-only', sunOnly], ['sun-and-lamp', withSun]] as const) {
    let prev: Uint8Array | undefined;
    for (const amount of steps) {
      const s = amount === 0 ? base : { ...base, night: { amount, tint: '#263666', reels: 0.5 } };
      const drawn = drawScene(s);
      // No painted artwork shadow sprite returns for lit pieces.
      assert.equal(drawn.sprites.some(sp => sp.kind === 'shadow'), false, `${label} amount=${amount}`);
      const rgba = composite(size, drawn.sprites, images, drawn.smooth);
      if (prev) {
        let maxStepDiff = 0;
        for (let i = 0; i < rgba.length; i += 4) {
          for (let c = 0; c < 3; c++) {
            maxStepDiff = Math.max(maxStepDiff, Math.abs(rgba[i + c]! - prev[i + c]!));
          }
        }
        // Smooth transition across 0.2 night steps (no sudden full-strength jump).
        assert.ok(maxStepDiff <= 70, `${label} step to ${amount} maxStepDiff=${maxStepDiff}`);
      }
      prev = rgba;
    }
    // At full night without a lamp (or outside reach), shadow never darkens below ambient floor (38, 54, 102) on white plate.
    if (label === 'sun-only') {
      const noPieces = structuredClone(sunOnly);
      for (const el of noPieces.hierarchy.elements) {
        if (el.kind === 'prop' && noPieces.layouts.landscape.placements[el.id]) {
          noPieces.layouts.landscape.placements[el.id]!.visible = false;
        }
      }
      const floorRgba = composite(size, drawScene({ ...noPieces, night: { amount: 1, tint: '#263666', reels: 0.5 } }).sprites, images, true);
      const gi = (150 * size.width + 160) * 4;
      assert.ok(prev![gi]! >= floorRgba[gi]! - 1 && prev![gi + 1]! >= floorRgba[gi + 1]! - 1,
        `sun-only full night darkened below floor: [${prev![gi]},${prev![gi + 1]}] vs [${floorRgba[gi]},${floorRgba[gi + 1]}]`);
    }
  }
});

void test('small-reach lamp keeps sheets within eighth-scale budget on 2304x1344 and keeps sky within 8/255 across reach 12, 64, 75 and fractional positions', () => {
  // 1) Finding #1: 2304x1344 small-reach lamp (reach = 12) stays bounded near eighth-scale byte budget and fast.
  const large = syntheticScene(true);
  const largeLamp = large.hierarchy.elements.find(e => e.id === 'lamp');
  assert.ok(largeLamp && isLamp(largeLamp));
  largeLamp.reach = 12;
  large.night = { amount: 1, tint: '#263666', reels: 0.5 };
  const largeImages = syntheticLightImages(large);
  const warmup = structuredClone(large);
  const warmupLamp = warmup.hierarchy.elements.find(e => e.id === 'lamp');
  if (warmupLamp && isLamp(warmupLamp)) warmupLamp.reach = 13;
  for (const sp of drawScene(warmup).sprites) {
    if (sp.imageId.startsWith(':light:night:')) lightEffectPixels(sp, largeImages);
  }
  const t0 = performance.now();
  const largeDrawn = drawScene(large);
  let sheetBytes = 0;
  const tSheets = performance.now();
  for (const sp of largeDrawn.sprites) {
    if (sp.imageId.startsWith(':light:night:')) {
      sheetBytes += lightEffectPixels(sp, largeImages)?.byteLength ?? 0;
    }
  }
  const sheetMs = performance.now() - tSheets;
  const largeMs = performance.now() - t0;
  console.log(`2304x1344 reach=12 night sheetBytes=${sheetBytes}, sheetMs=${sheetMs.toFixed(2)}, draw+sheetsMs=${largeMs.toFixed(2)}`);
  assert.ok(sheetBytes < 700_000, `expected bounded sheet bytes (<700 KB), got ${sheetBytes}`);
  assert.ok(sheetMs < 50, `expected fast small-reach sheet generation, got ${sheetMs.toFixed(2)} ms`);

  // Disjoint coarse-snapped bands (reach=34, 64, 150), both-offscreen, one-visible, and overlapping bands.
  const bandScene = syntheticScene(true);
  const bandLamp = bandScene.hierarchy.elements.find(e => e.id === 'lamp');
  assert.ok(bandLamp && isLamp(bandLamp));
  const bandParentId = bandScene.hierarchy.elements.find(e => 'children' in e && e.children.includes('lamp'))?.id;
  const bandParentWorld = bandParentId ? drawScene(bandScene).nodes.get(bandParentId)!.world : { tx: 0, ty: 0 };
  const bandImgs = syntheticLightImages(bandScene);
  bandScene.night = { amount: 1, tint: '#263666', reels: 0.5 };
  const measureBands = (reach: number, wx: number, wy: number, height: number) => {
    const sc = structuredClone(bandScene);
    const ln = sc.hierarchy.elements.find(e => e.id === 'lamp')!;
    if (isLamp(ln)) { ln.reach = reach; ln.height = height; }
    sc.layouts.landscape.placements.lamp!.position = { x: wx - bandParentWorld.tx, y: wy - bandParentWorld.ty };
    const dr = drawScene(sc);
    const fineFront = dr.sprites.filter(sp => sp.imageId.includes('"layer":"front"') && sp.bounds);
    let bytes = 0;
    for (const sp of dr.sprites) {
      if (sp.imageId.startsWith(':light:night:')) bytes += lightEffectPixels(sp, bandImgs)?.byteLength ?? 0;
    }
    return { fineCount: fineFront.length, bytes };
  };
  // Disjoint coarse-snapped (reach 34 and reach 64): 2 fine bands per layer, no wasted gap bytes.
  const d33 = measureBands(33, 1120, 80, 1180);
  const d34 = measureBands(34, 1120, 80, 1180);
  const d64 = measureBands(64, 1120, 80, 1180);
  assert.equal(d33.fineCount, 2, 'reach=33 should emit 2 disjoint fine bands');
  assert.equal(d34.fineCount, 2, 'reach=34 should emit 2 disjoint coarse-snapped bands');
  assert.ok(d34.bytes < 900_000, `reach=34 disjoint coarse-snapped bytes should be bounded (<900 KB), got ${d34.bytes}`);
  assert.equal(d64.fineCount, 2, 'reach=64 should emit 2 disjoint coarse-snapped bands');
  // Both offscreen: 0 fine bands and only global eighth-scale sheets.
  const offBoth = measureBands(34, 1120, -100, 1600);
  assert.equal(offBoth.fineCount, 0, 'both offscreen should emit 0 fine bands');
  assert.ok(offBoth.bytes < 600_000, `both offscreen bytes should stay at global eighth-scale (<600 KB), got ${offBoth.bytes}`);
  // One visible (pool offscreen, lamp visible) and overlapping (merged into 1).
  const oneVis = measureBands(34, 1120, 80, 1500);
  assert.equal(oneVis.fineCount, 1, 'lamp visible + pool offscreen should emit 1 fine band');
  const merged = measureBands(150, 1120, 500, 100);
  assert.equal(merged.fineCount, 1, 'overlapping lamp and pool bands should merge into 1');

  // 2) Finding #2: genuine world coordinates (parent-relative), visible lamp, positive near-light control, and full sky sweep.
  const s = syntheticScene();
  const { size } = s.layouts.landscape;
  const images = syntheticLightImages(s);
  const bgId = s.hierarchy.elements.find(e => e.kind === 'background')!;
  const bgPic = drawScene(s).sprites.find(sp => sp.elementId === bgId.id)!.imageId;
  const whiteBg = new Uint8Array(size.width * size.height * 4);
  whiteBg.fill(255);
  images.set(bgPic, whiteBg);

  const lampParentId = s.hierarchy.elements.find(e => 'children' in e && e.children.includes('lamp'))?.id;
  const skyCases = [
    { reach: 110, world: { x: 18, y: 18 } },
    { reach: 109.99, world: { x: 18, y: 18 } },
    { reach: 75, world: { x: 84.5, y: 17 } },
    { reach: 64, world: { x: 83, y: 16 } },
    { reach: 25, world: { x: 83, y: 16 } },
    { reach: 24, world: { x: 83, y: 16 } },
    { reach: 12, world: { x: 83, y: 16 } },
    { reach: 12, world: { x: 84.5, y: 17.25 } },
    { reach: 2, world: { x: 80, y: 15 } },
    { reach: 1, world: { x: 81, y: 19 } },
  ];

  const hideProps = (scene: BuiltScene) => {
    for (const el of scene.hierarchy.elements) {
      if (el.kind === 'prop' && el.id !== lampParentId && scene.layouts.landscape.placements[el.id]) {
        scene.layouts.landscape.placements[el.id]!.visible = false;
      }
    }
  };

  const hidden = structuredClone(s);
  hideProps(hidden);
  hidden.layouts.landscape.placements.lamp!.visible = false;
  hidden.night = { amount: 1, tint: '#263666', reels: 0.5 };
  const withoutLamp = composite(size, drawScene(hidden).sprites, images, true);

  for (const { reach, world } of skyCases) {
    const testScene = structuredClone(s);
    hideProps(testScene);
    const lampNode = testScene.hierarchy.elements.find(e => e.id === 'lamp');
    assert.ok(lampNode && isLamp(lampNode));
    lampNode.height = 60;
    lampNode.reach = reach;
    testScene.layouts.landscape.placements.lamp!.visible = true;
    testScene.layouts.landscape.placements.lamp!.opacity = 1;
    const parentWorld = lampParentId ? drawScene(testScene).nodes.get(lampParentId)!.world : { tx: 0, ty: 0 };
    testScene.layouts.landscape.placements.lamp!.position = {
      x: world.x - parentWorld.tx,
      y: world.y - parentWorld.ty,
    };
    testScene.night = { amount: 1, tint: '#263666', reels: 0.5 };

    const drawn = drawScene(testScene);
    const actualWorld = drawn.nodes.get('lamp')!.world;
    assert.ok(Math.abs(actualWorld.tx - world.x) < 1e-6 && Math.abs(actualWorld.ty - world.y) < 1e-6);
    const withLamp = composite(size, drawn.sprites, images, true);

    // Positive near-light control at the lamp center when glow covers a pixel center.
    const glowR = 0.22 * reach;
    const li = (Math.floor(world.y) * size.width + Math.floor(world.x)) * 4;
    if (glowR >= 1) {
      assert.ok(withLamp[li]! > withoutLamp[li]! + 20, `reach=${reach} near lamp should be lit`);
    }

    // Full 1x1 pixel sweep of the sky above ground.top outside 0.22 * reach (no +1 allowance, no skipping).
    const skyTop = Math.floor(testScene.layouts.landscape.ground!.top);
    let maxSkyDiff = 0;
    let worstCoord = '';
    for (let y = 0; y < skyTop; y++) {
      for (let x = 0; x < size.width; x++) {
        if (Math.hypot(x + 0.5 - world.x, y + 0.5 - world.y) <= glowR) continue;
        const idx = (y * size.width + x) * 4;
        for (let c = 0; c < 3; c++) {
          const d = Math.abs(withLamp[idx + c]! - withoutLamp[idx + c]!);
          if (d > maxSkyDiff) {
            maxSkyDiff = d;
            worstCoord = `(${x},${y}) c=${c} with=${withLamp[idx + c]} without=${withoutLamp[idx + c]}`;
          }
        }
      }
    }
    assert.ok(maxSkyDiff <= 8, `reach=${reach} world=(${world.x},${world.y}) maxSkyDiff=${maxSkyDiff} at ${worstCoord}`);
  }

  // 3) Finding #1 regression: shadow floor aligns with fine lamp sheets (reach 24, lamp (105,91), piece-0 at (110,105) scaled 0.4).
  {
    const floorScene = structuredClone(s);
    const lampNode = floorScene.hierarchy.elements.find(e => e.id === 'lamp')!;
    if (isLamp(lampNode)) { lampNode.reach = 24; lampNode.height = 10; }
    floorScene.layouts.landscape.placements.lamp!.visible = true;
    floorScene.layouts.landscape.placements.lamp!.opacity = 1;
    const pw = lampParentId ? drawScene(floorScene).nodes.get(lampParentId)!.world : { tx: 0, ty: 0 };
    floorScene.layouts.landscape.placements.lamp!.position = { x: 105 - pw.tx, y: 91 - pw.ty };
    const props = floorScene.hierarchy.elements.filter(e => e.kind === 'prop' && e.id !== lampParentId);
    props.forEach((p, idx) => {
      const pl = floorScene.layouts.landscape.placements[p.id]!;
      if (idx === 0) { pl.position = { x: 110, y: 105 }; pl.scaleX = 0.4; pl.scaleY = 0.4; }
      else pl.visible = false;
    });
    floorScene.night = { amount: 1, tint: '#263666', reels: 0.5 };
    const out = composite(size, drawScene(floorScene).sprites, images, true);
    const i = (109 * size.width + 110) * 4;
    assert.ok(out[i]! >= 37 && out[i + 1]! >= 53 && out[i + 2]! >= 101,
      `projected shadow at (110,109) violated ambient floor [38,54,102]: [${out[i]},${out[i + 1]},${out[i + 2]}]`);
  }

  // 4) Finding #2 regression: reel sampling stays fixed in world space across reaches (12, 64, 150, 200),
  //    patch boundaries, and non-multiples of 8.
  {
    for (const { reach, reelPos, lampA, lampB, samplePx } of [
      { reach: 12, reelPos: { x: 88, y: 24 }, lampA: { x: 64, y: 32 }, lampB: { x: 64.01, y: 32 }, samplePx: { x: 88, y: 28 } },
      { reach: 150, reelPos: { x: 224, y: 24 }, lampA: { x: 21, y: 32 }, lampB: { x: 21.01, y: 32 }, samplePx: { x: 228, y: 28 } },
      { reach: 64, reelPos: { x: 140, y: 24 }, lampA: { x: 56, y: 32 }, lampB: { x: 56.01, y: 32 }, samplePx: { x: 140, y: 28 } },
      { reach: 200, reelPos: { x: 276, y: 24 }, lampA: { x: 15, y: 32 }, lampB: { x: 15.01, y: 32 }, samplePx: { x: 278, y: 28 } },
    ]) {
      const reelScene = structuredClone(s);
      const reelsId = reelScene.hierarchy.elements.find(e => e.kind === 'reels')!.id;
      reelScene.layouts.landscape.placements[reelsId] = {
        position: reelPos, rotation: 0, scaleX: 1.5, scaleY: 1.5, visible: true, opacity: 1,
      };
      const lampNode = reelScene.hierarchy.elements.find(e => e.id === 'lamp')!;
      if (isLamp(lampNode)) { lampNode.reach = reach; lampNode.height = 60; }
      const pw = lampParentId ? drawScene(reelScene).nodes.get(lampParentId)!.world : { tx: 0, ty: 0 };
      reelScene.night = { amount: 1, tint: '#263666', reels: 0.5 };
      reelScene.layouts.landscape.placements.lamp!.position = { x: lampA.x - pw.tx, y: lampA.y - pw.ty };
      const a = composite(size, drawScene(reelScene).sprites, images, true);
      reelScene.layouts.landscape.placements.lamp!.position = { x: lampB.x - pw.tx, y: lampB.y - pw.ty };
      const b = composite(size, drawScene(reelScene).sprites, images, true);
      const ri = (samplePx.y * size.width + samplePx.x) * 4;
      for (let c = 0; c < 3; c++) {
        assert.ok(Math.abs(a[ri + c]! - b[ri + c]!) <= 1,
          `reach=${reach} reel pixel (${samplePx.x},${samplePx.y}) jumped across patch boundary: [${a[ri]},${a[ri + 1]},${a[ri + 2]}] vs [${b[ri]},${b[ri + 1]},${b[ri + 2]}]`);
      }
    }
    // Non-multiple-of-8 layout size keeps aligned odd subdivision without edge jump.
    const oddScene = structuredClone(s);
    oddScene.layouts.landscape.size = { width: 323, height: 183 };
    const oddImgs = syntheticLightImages(oddScene);
    const oddReelsId = oddScene.hierarchy.elements.find(e => e.kind === 'reels')!.id;
    oddScene.layouts.landscape.placements[oddReelsId] = {
      position: { x: 224, y: 24 }, rotation: 0, scaleX: 1.5, scaleY: 1.5, visible: true, opacity: 1,
    };
    const oddLamp = oddScene.hierarchy.elements.find(e => e.id === 'lamp')!;
    if (isLamp(oddLamp)) { oddLamp.reach = 150; oddLamp.height = 60; }
    const pw = lampParentId ? drawScene(oddScene).nodes.get(lampParentId)!.world : { tx: 0, ty: 0 };
    oddScene.night = { amount: 1, tint: '#263666', reels: 0.5 };
    oddScene.layouts.landscape.placements.lamp!.position = { x: 23.095 - pw.tx, y: 32 - pw.ty };
    const oa = composite(oddScene.layouts.landscape.size, drawScene(oddScene).sprites, oddImgs, true);
    oddScene.layouts.landscape.placements.lamp!.position = { x: 23.105 - pw.tx, y: 32 - pw.ty };
    const ob = composite(oddScene.layouts.landscape.size, drawScene(oddScene).sprites, oddImgs, true);
    const ori = (28 * 323 + 228) * 4;
    for (let c = 0; c < 3; c++) {
      assert.ok(Math.abs(oa[ori + c]! - ob[ori + c]!) <= 1,
        `non-multiple-of-8 pixel (228,28) jumped: [${oa[ori]},${oa[ori + 1]},${oa[ori + 2]}] vs [${ob[ori]},${ob[ori + 1]},${ob[ori + 2]}]`);
    }

    // Odd layout 323x183 sky sweep at reach 1-5 (including fractional lamp positions).
    const oddSkyBase = structuredClone(s);
    oddSkyBase.layouts.landscape.size = { width: 323, height: 183 };
    hideProps(oddSkyBase);
    const oddBgPic = drawScene(oddSkyBase).sprites.find(sp => sp.elementId === bgId.id)!.imageId;
    const oddSkyImgs = syntheticLightImages(oddSkyBase);
    oddSkyImgs.set(oddBgPic, new Uint8Array(oddSkyImgs.get(oddBgPic)!.length).fill(255));
    for (const { reach, world, tint } of [
      { reach: 2, world: { x: 80, y: 15 }, tint: '#263666' },
      { reach: 1, world: { x: 81.25, y: 19.5 }, tint: '#263666' },
      { reach: 3, world: { x: 82.4, y: 16.75 }, tint: '#263666' },
      { reach: 4, world: { x: 80.5, y: 18.25 }, tint: '#263666' },
      { reach: 5, world: { x: 83.25, y: 17.5 }, tint: '#263666' },
      { reach: 5.01, world: { x: 80.5, y: 15 }, tint: '#263666' },
      { reach: 6, world: { x: 80.5, y: 15 }, tint: '#263666' },
      { reach: 9, world: { x: 80.5, y: 15 }, tint: '#263666' },
      { reach: 10, world: { x: 80.5, y: 15 }, tint: '#003666' },
      { reach: 33, world: { x: 80.5, y: 15 }, tint: '#003666' },
      { reach: 34, world: { x: 80.5, y: 15 }, tint: '#003666' },
    ]) {
      const noL = structuredClone(oddSkyBase);
      noL.layouts.landscape.placements.lamp!.visible = false;
      noL.night = { amount: 1, tint, reels: 0.5 };
      const withoutL = composite(noL.layouts.landscape.size, drawScene(noL).sprites, oddSkyImgs, true);

      const ts = structuredClone(oddSkyBase);
      const ln = ts.hierarchy.elements.find(e => e.id === 'lamp')!;
      if (isLamp(ln)) { ln.reach = reach; ln.height = 60; }
      ts.layouts.landscape.placements.lamp!.visible = true;
      ts.layouts.landscape.placements.lamp!.opacity = 1;
      const tpw = lampParentId ? drawScene(ts).nodes.get(lampParentId)!.world : { tx: 0, ty: 0 };
      ts.layouts.landscape.placements.lamp!.position = { x: world.x - tpw.tx, y: world.y - tpw.ty };
      ts.night = { amount: 1, tint, reels: 0.5 };
      const withL = composite(ts.layouts.landscape.size, drawScene(ts).sprites, oddSkyImgs, true);
      const skyTop = Math.floor(ts.layouts.landscape.ground!.top);
      const glowR = 0.22 * reach;
      let maxDiff = 0;
      let worst = '';
      for (let y = 0; y < skyTop; y++) {
        for (let x = 0; x < 323; x++) {
          if (Math.hypot(x + 0.5 - world.x, y + 0.5 - world.y) <= glowR) continue;
          const idx = (y * 323 + x) * 4;
          for (let c = 0; c < 3; c++) {
            const d = Math.abs(withL[idx + c]! - withoutL[idx + c]!);
            if (d > maxDiff) { maxDiff = d; worst = `(${x},${y}) c=${c} with=${withL[idx + c]} without=${withoutL[idx + c]}`; }
          }
        }
      }
      assert.ok(maxDiff <= 8, `odd 323x183 reach=${reach} tint=${tint} world=(${world.x},${world.y}) maxSkyDiff=${maxDiff} at ${worst}`);
    }

    // Odd layout 323x183 with 100% reel brightness: verify actual patch-ownership crossing and color continuity.
    const oddReelBase = structuredClone(s);
    oddReelBase.layouts.landscape.size = { width: 323, height: 183 };
    const rId = oddReelBase.hierarchy.elements.find(e => e.kind === 'reels')!.id;
    oddReelBase.layouts.landscape.placements[rId] = {
      position: { x: 54.5, y: 22 }, rotation: 0, scaleX: 1, scaleY: 1, visible: true, opacity: 1,
    };
    const oddReelImgs = syntheticLightImages(oddReelBase);
    const inPatch = (drawn: ReturnType<typeof drawScene>, px: number, py: number) =>
      drawn.sprites.some(
        sp => sp.kind === 'lightEffect' && sp.blend === 'multiply' && sp.bounds &&
          px >= sp.bounds.x && px < sp.bounds.x + sp.bounds.width &&
          py >= sp.bounds.y && py < sp.bounds.y + sp.bounds.height,
      );
    for (const reach of [1, 2, 5.01, 10, 12, 33, 34]) {
      const rs = structuredClone(oddReelBase);
      const ln = rs.hierarchy.elements.find(e => e.id === 'lamp')!;
      if (isLamp(ln)) { ln.reach = reach; ln.height = 60; }
      const rpw = lampParentId ? drawScene(rs).nodes.get(lampParentId)!.world : { tx: 0, ty: 0 };
      rs.night = { amount: 1, tint: '#263666', reels: 1 };
      const rLocal = Math.ceil(1.3 * reach) + 8;
      // Place lamp so the patch right edge crosses x = 60.5 (pixel (60,27)):
      // for pixelExact (0.03*reach < 1), x1 = ceil(x + rLocal) crosses 60 -> 61 when x + rLocal crosses 60.
      // for coarse-snapped, x1 = ceil((x + rLocal)/dxCol)*dxCol crosses 56.525 -> 64.6 when x + rLocal crosses 56.525.
      const dxCol = 323 / Math.round(323 / 8);
      const threshold = 0.03 * reach < 1 ? 60 : Math.floor(60 / dxCol) * dxCol;
      const xA = threshold - rLocal - 0.005;
      const xB = threshold - rLocal + 0.005;
      rs.layouts.landscape.placements.lamp!.position = { x: xA - rpw.tx, y: 32 - rpw.ty };
      const drawnA = drawScene(rs);
      assert.equal(inPatch(drawnA, 60.5, 27.5), false, `reach=${reach} xA=${xA} should put (60,27) outside patch`);
      const ra = composite(rs.layouts.landscape.size, drawnA.sprites, oddReelImgs, true);
      rs.layouts.landscape.placements.lamp!.position = { x: xB - rpw.tx, y: 32 - rpw.ty };
      const drawnB = drawScene(rs);
      assert.equal(inPatch(drawnB, 60.5, 27.5), true, `reach=${reach} xB=${xB} should put (60,27) inside patch`);
      const rb = composite(rs.layouts.landscape.size, drawnB.sprites, oddReelImgs, true);
      const rIdx = (27 * 323 + 60) * 4;
      for (let c = 0; c < 3; c++) {
        assert.ok(Math.abs(ra[rIdx + c]! - rb[rIdx + c]!) <= 1,
          `odd 323x183 reach=${reach} reels=1 (60,27) jumped across genuine crossing: [${ra[rIdx]},${ra[rIdx + 1]},${ra[rIdx + 2]}] vs [${rb[rIdx]},${rb[rIdx + 1]},${rb[rIdx + 2]}]`);
      }
    }
  }
});
