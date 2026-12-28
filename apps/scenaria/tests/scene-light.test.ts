import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import sharp from 'sharp';
import { BuiltScene, drawScene, lightEffectPixels, prepareSceneDrawing, transformPoint } from '@slotbench/scene';
import { splitAgain } from '../../../libs/scenaria/concepts/index.ts';
import { markedLayers } from '../../../libs/scenaria/splits/repair-request.ts';
import { builtScene, splitSetup } from './split-setup.ts';
import { composite } from '../../../libs/scenaria/scene/index.ts';
import { sceneView } from '../../../libs/scenaria/renderer/index.ts';
import { applyEdit, LockError, type Edit } from '../../../libs/scenaria/scene/commands.ts';
import { renderBuild } from '../worker/build-art.ts';
import { lightCases, lightFixturePose } from '../tools/scene-light/cases.ts';
import { benchmarkLightPosition, placement, syntheticLightImages, syntheticScene } from '../tools/scene-light/synthetic.ts';

const fixture = (path: string) => new URL(import.meta.resolve('@slotbench/scene/fixtures/' + path));

void test('worker draws each synthetic light reference from stored artwork only', async () => {
  const doc = BuiltScene.parse(JSON.parse(await readFile(fixture('scene-light.json'), 'utf8')));
  assert.deepEqual(doc, syntheticScene());
  const images = syntheticLightImages(doc);
  const files = new Map(await Promise.all(doc.variants.map(async ({ id, crop: { output } }) => {
    const rgba = images.get(id);
    assert.ok(rgba);
    const bytes = await sharp(rgba, { raw: { ...output, channels: 4 } }).png().toBuffer();
    return [id, { ...output, bytes, format: 'png', sha256: createHash('sha256').update(bytes).digest('hex') }] as const;
  })));
  for (const c of lightCases) {
    const { scene, options } = lightFixturePose(doc, c);
    const result = await renderBuild({ read(_project, id) {
      const image = files.get(id);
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
  const lamp = scene.hierarchy.elements.find(e => e.kind === 'light')!;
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
  const lamp = scene.hierarchy.elements.find(e => e.kind === 'light')!;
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


void test('Split again and split corrections refuse an existing scene light by name', async t => {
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
});

void test('soft shadows leave painted artwork unchanged and honor the pool, shadow and halo order', () => {
  const scene = syntheticScene();
  for (const pose of lightCases.filter(c => !c.off)) {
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

void test('the synthetic examples use the tuned light dimensions and contact opacity', () => {
  for (const [benchmark, scale] of [[false, 0.25], [true, 2]] as const) {
    const scene = syntheticScene(benchmark);
    const lamp = scene.hierarchy.elements.find(e => e.kind === 'light')!;
    assert.equal(lamp.reach, 260 * scale);
    assert.equal(lamp.height, 230 * scale);
    const spot = drawScene(scene).sprites.find(s => s.imageId === ':light:spot' && s.tint === '#000000');
    assert.equal(spot?.opacity, 0.78);
  }
});


void test('cast shadow opacity has the 0.92 ceiling even at full power', () => {
  const scene = oneCaster();
  const lamp = scene.hierarchy.elements.find(e => e.kind === 'light')!;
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
