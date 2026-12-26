import assert from 'node:assert/strict';
import test from 'node:test';
import { scene, syntheticImages } from '../../../libs/scenaria/testing/index.ts';
import {
  applyEdit, composite, drawScene, framePivot, gridCells, gridSprites, propPivot, symbolImage, transformPoint,
  type Sprite,
} from '../../../libs/scenaria/scene/index.ts';

test('nested anchors inherit rotation, nonuniform scale, visibility and opacity in painter order', () => {
  const doc = scene(true);
  const layout = doc.layouts.landscape;
  layout.safeArea = { x: 10, y: 5, width: 300, height: 170 };
  Object.assign(layout.placements.pair!, {
    position: { x: 120, y: 10 }, rotation: Math.PI / 2, scaleX: 2, scaleY: 0.5, opacity: 0.5,
  });
  Object.assign(layout.placements.left!, { position: { x: 12, y: 30 }, opacity: 0.8 });
  layout.placements['left-glow']!.position = { x: 2, y: 4 };
  const { sprites, nodes } = drawScene(doc);
  assert.deepEqual(sprites.filter(s => s.kind !== 'reels').map(s => s.elementId), [
    'plate', 'frame', 'right-shadow', 'right-glow', 'right-art', 'left-shadow', 'left-glow', 'left-art',
  ]);
  assert.equal(sprites[1]!.kind, 'reels');
  const glow = sprites.find(s => s.elementId === 'left-glow')!;
  assert.equal(glow.imageId, 'left-glow-1');
  assert.equal(glow.tint, '#ffb445');
  assert.ok(Math.abs(glow.opacity - 0.3) < 1e-10);
  assert.deepEqual(transformPoint(nodes.get('left')!.world, { x: 0, y: 0 }), { x: 115, y: 39 });
  assert.deepEqual(transformPoint(glow.transform, { x: 20, y: 80 }), { x: 113, y: 43 });
  const hidden = applyEdit(doc, {
    commandId: 'hide', expectedRevision: 'v1', target: 'pair', edit: { type: 'SetVisibility', visible: false },
  }, { actor: 'artist', revisionId: 'v2' }).scene;
  assert.deepEqual(drawScene(hidden).sprites.filter(s => s.kind !== 'reels').map(s => s.elementId), ['plate', 'frame']);
});

test('a shared asset uses instance-specific pivots and switches every mask at the same world anchor', () => {
  const doc = scene(true);
  const right = doc.hierarchy.elements.find(e => e.id === 'right')!;
  Object.assign(right, { assetId: 'left', variantId: 'left-1' });
  doc.variants = doc.variants.filter(v => v.assetId !== 'right');
  const p = doc.layouts.landscape.placements;
  Object.assign(p.pair!, { rotation: Math.PI / 2, position: { x: 180, y: 0 } });
  Object.assign(p.left!, { rotation: Math.PI / 2, scaleX: 2, scaleY: 3 });
  const pivot = { x: 4, y: 61 };
  const adjusted = applyEdit(doc, { commandId: 'pivot', expectedRevision: 'v1', target: 'left',
    edit: { type: 'SetPivot', variantId: 'left-1', pivot },
  }, { actor: 'artist', revisionId: 'v2' });
  const original = doc.variants[0]!;
  const variant = {
    ...original, id: 'other', crop: { ...original.crop, output: { width: 60, height: 100 } },
    pivot: { x: 30, y: 96 }, effects: { glow: 'new-glow', shadow: 'new-shadow' },
  };
  const switched = applyEdit(adjusted.scene, { commandId: 'replace', expectedRevision: 'v2', target: 'left',
    edit: { type: 'SelectVariant', variantId: variant.id, variant },
  }, { actor: 'artist', revisionId: 'v3' });
  assert.deepEqual(switched.scene.layouts, doc.layouts);
  const back = applyEdit(switched.scene, { ...switched.inverse, commandId: 'back', expectedRevision: 'v3' },
    { actor: 'artist', revisionId: 'v4' });
  for (const [document, anchor] of [[adjusted.scene, pivot], [switched.scene, variant.pivot], [back.scene, pivot]] as const) {
    const sprites = drawScene(document).sprites;
    for (const s of sprites.filter(s => s.elementId.startsWith('left-'))) {
      const point = transformPoint(s.transform, anchor);
      assert.ok(Math.hypot(point.x - 16, point.y - 26) < 1e-10);
    }
    const peer = sprites.find(s => s.elementId === 'right-art')!;
    assert.equal(peer.imageId, 'left-1');
    assert.ok(Math.abs(peer.transform.tx - 96) < 1e-10);
  }
  assert.deepEqual(drawScene(switched.scene).sprites.slice(-3).map(s => s.imageId), ['new-shadow', 'new-glow', 'other']);
  assert.equal(back.scene.variants.length, 4);
});

test('grid cells share edges and symbols, with a single transform relative to the safe-area rest pose', () => {
  const doc = scene(true);
  const { placements } = doc.layouts.landscape;
  doc.layouts.landscape.safeArea = { x: 10, y: 5, width: 300, height: 170 };
  doc.hierarchy.roots.splice(doc.hierarchy.roots.indexOf('reels'), 1);
  doc.hierarchy.elements.find(e => e.kind === 'group')!.children.push('reels');
  doc.grid.opening.width = 201;
  const cells = gridCells(doc.grid);
  assert.deepEqual(cells.map(c => c.symbol), doc.grid.symbols);
  assert.equal(cells[0]!.x, 60);
  assert.equal(cells[1]!.x, cells[0]!.x + cells[0]!.width);
  assert.equal(cells[14]!.x + cells[14]!.width, 261);
  assert.equal(cells[14]!.y + cells[14]!.height, 150);
  const first = () => drawScene(doc).sprites.find(s => s.kind === 'reels')!;
  assert.deepEqual(drawScene(doc).sprites.filter(s => s.kind === 'reels'), gridSprites(doc.grid, doc.layouts.landscape.size, 'reels'));
  assert.deepEqual(transformPoint(first().transform, { x: 0, y: 0 }), { x: 60, y: 30 });
  placements.pair!.position.x = 8;
  assert.deepEqual(transformPoint(first().transform, { x: 0, y: 0 }), { x: 68, y: 30 });
  placements.pair!.scaleX = 2;
  placements.reels!.position.x = 3;
  assert.deepEqual(transformPoint(first().transform, { x: 0, y: 0 }), { x: 124, y: 30 });
  for (const id of new Set(doc.grid.symbols)) {
    const { width, height, rgba } = symbolImage(id);
    assert.equal(rgba.length, width * height * 4);
    assert.ok(rgba.some((v, i) => i % 4 === 3 && v > 0));
  }
});

test('contact edge and opening center use cropped output pixels', () => {
  const rgba = new Uint8Array(5 * 5 * 4);
  assert.throws(() => propPivot({ width: 5, height: 5 }, rgba));
  for (const offset of [4, 10, 11, 12]) rgba[offset * 4 + 3] = 255;
  assert.deepEqual(propPivot({ width: 5, height: 5 }, rgba), { x: 1.5, y: 3 });
  const doc = scene();
  const crop = doc.variants.find(v => v.assetId === 'frame')!.crop;
  assert.deepEqual(framePivot({ ...crop, output: { width: 432, height: 68 } }, doc.grid.opening), { x: 216, y: 34 });
});

test('prop contact uses the silhouette even with haze below and beside the feet', () => {
  const size = { width: 8, height: 6 };
  const rgba = new Uint8Array(8 * 6 * 4);
  const mark = (x: number, y: number, alpha: number) => { rgba[(8 * y + x) * 4 + 3] = alpha; };
  mark(1, 3, 128);
  mark(4, 3, 255);
  mark(7, 3, 127);
  mark(6, 5, 1);
  assert.deepEqual(propPivot(size, rgba), { x: 3, y: 4 });
});

test('a translucent prop uses half its peak alpha and rejects an empty cutout', () => {
  const size = { width: 3, height: 3 };
  const rgba = new Uint8Array(3 * 3 * 4);
  assert.throws(() => propPivot(size, rgba), /transparent cutout/);
  rgba[4 * 5 + 3] = 1;
  assert.deepEqual(propPivot(size, rgba), { x: 2.5, y: 2 });
  rgba[3] = 100;
  assert.deepEqual(propPivot(size, rgba), { x: 0.5, y: 1 });
  rgba[4 * 4 + 3] = 50;
  assert.deepEqual(propPivot(size, rgba), { x: 1.5, y: 2 });
  rgba[3] = 101;
  assert.deepEqual(propPivot(size, rgba), { x: 0.5, y: 1 });
});

function contactMask(...rectangles: [x: number, y: number, width: number, height: number, alpha?: number][]) {
  const size = { width: 80, height: 64 };
  const rgba = new Uint8Array(size.width * size.height * 4);
  for (const [left, top, width, height, alpha = 255] of rectangles) {
    for (let y = top; y < top + height; y++) {
      for (let x = left; x < left + width; x++) rgba[4 * (y * size.width + x) + 3] = alpha;
    }
  }
  return propPivot(size, rgba);
}

test('a flat prop stays centered when either end has a lower edge pixel or detached fleck', () => {
  const base = [9, 12, 54, 32] as const;
  assert.deepEqual(contactMask([...base]), { x: 36, y: 44 });
  assert.deepEqual(contactMask([...base], [10, 44, 1, 1]), { x: 36, y: 44 });
  assert.deepEqual(contactMask([...base], [62, 44, 1, 6]), { x: 36, y: 44 });
  assert.deepEqual(contactMask([...base], [62, 50, 3, 2]), { x: 36, y: 44 });
  assert.deepEqual(contactMask([...base], [70, 40, 3, 4]), { x: 36, y: 44 });
});

test('prop contact keeps thin feet, including separate contacts at slightly different heights', () => {
  assert.deepEqual(contactMask([20, 10, 40, 20], [53, 30, 2, 12]), { x: 54, y: 42 });
  assert.deepEqual(contactMask([20, 10, 40, 20], [21, 30, 2, 12], [53, 31, 1, 10]), { x: 37.5, y: 42 });
  assert.deepEqual(contactMask([20, 10, 40, 20], [21, 30, 2, 12], [53, 31, 1, 14]), { x: 37.5, y: 45 });
  const longerFoot = contactMask([20, 10, 40, 20], [21, 30, 2, 12], [53, 31, 1, 15]);
  assert.equal(longerFoot.y, 46);
  assert.ok(longerFoot.x > 37.5 && longerFoot.x < 42, `Unexpected contact at ${longerFoot.x}`);
  assert.deepEqual(contactMask([20, 10, 40, 12], [21, 22, 2, 20], [53, 39, 1, 3]), { x: 37.5, y: 42 });
});

test('a translucent base can use faint support and ignore detached noise', () => {
  assert.deepEqual(contactMask([9, 12, 54, 26, 100], [9, 38, 54, 6, 52],
    [62, 44, 1, 1, 52], [79, 60, 1, 3, 100], [30, 47, 30, 2, 45]), { x: 36, y: 44 });
});

test('a resampled frame maps the measured opening back to scene units around its output pivot', () => {
  const doc = scene();
  const frame = doc.variants.find(v => v.assetId === 'frame')!;
  frame.crop.output = { width: 432, height: 68 };
  frame.pivot = framePivot(frame.crop, doc.grid.opening);
  const sprite = drawScene(doc).sprites.find(s => s.kind === 'frame')!;
  assert.deepEqual(sprite.size, { width: 432, height: 68 });
  assert.deepEqual(transformPoint(sprite.transform, frame.pivot), { x: 160, y: 90 });
  assert.deepEqual(transformPoint(sprite.transform, { x: 16, y: 4 }), { x: 60, y: 30 });
  assert.deepEqual(transformPoint(sprite.transform, { x: 416, y: 64 }), { x: 260, y: 150 });
});

test('resampling a rotated prop preserves its footprint, registered effects and local offsets', () => {
  const doc = scene(true);
  const placements = doc.layouts.landscape.placements;
  Object.assign(placements.left!, { scaleX: 2, scaleY: 3, rotation: Math.PI / 2 });
  placements['left-glow']!.position = { x: 2, y: 4 };
  const original = doc.variants[0]!;
  const variant = {
    ...original, id: 'resampled', crop: { ...original.crop, output: { width: 80, height: 40 } },
    pivot: { x: 40, y: 40 }, effects: { glow: 'resampled-glow', shadow: 'resampled-shadow' },
  };
  const changed = applyEdit(doc, { commandId: 'switch', target: 'left', expectedRevision: 'v1',
    edit: { type: 'SelectVariant', variantId: variant.id, variant },
  }, { actor: 'artist', revisionId: 'v2' }).scene;
  assert.deepEqual(changed.layouts, doc.layouts);
  const sprites = drawScene(changed).sprites.filter(s => s.elementId.startsWith('left-'));
  assert.equal(sprites.length, 3);
  for (const sprite of sprites) {
    // (60, 35) is ten scene units right and ten up from the pivot before placement.
    const point = transformPoint(sprite.transform, { x: 60, y: 35 });
    const expected = sprite.kind === 'glow' ? { x: 44, y: 188 } : { x: 56, y: 184 };
    assert.ok(Math.hypot(point.x - expected.x, point.y - expected.y) < 1e-10);
  }
});

test('source-over uses straight alpha, sprite opacity, tint and inverse sampling at pixel centers', () => {
  const size = { width: 2, height: 1 };
  const base: Sprite = {
    kind: 'frame', elementId: 'frame', imageId: 'under', size, opacity: 1, tint: '#ffffff',
    transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
  };
  const top: Sprite = { ...base, imageId: 'over', kind: 'glow', opacity: 0.5,
    tint: '#ff0000', transform: { ...base.transform, tx: 1 } };
  const images = new Map([
    ['under', Uint8Array.of(0, 0, 255, 128, 0, 0, 255, 128)],
    ['over', Uint8Array.of(255, 255, 255, 255, 0, 0, 0, 0)],
  ]);
  assert.deepEqual([...composite(size, [base, top], images)], [0, 0, 255, 128, 170, 0, 85, 192]);
  images.set('over', new Uint8Array(4));
  assert.throws(() => composite(size, [top], images));
  const doc = scene();
  const garden = composite(doc.layouts.landscape.size, drawScene(doc).sprites, syntheticImages());
  const edge = (22 * 320 + 52) * 4;
  assert.deepEqual(garden.slice(edge, edge + 4), Uint8Array.of(255, 211, 122, 255));
});
