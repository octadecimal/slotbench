import assert from 'node:assert/strict';
import test from 'node:test';
import { conceptView, layerPath, sceneView } from '../../../libs/scenaria/renderer/views.ts';
import { approval, scene } from '../../../libs/scenaria/testing/index.ts';

test('review covers only the measured opening and shares fractional cell boundaries with the scene', () => {
  const doc = scene();
  doc.grid.opening.width = 203;
  const { conceptId, source } = approval;
  assert.equal(conceptView(conceptId, source).sprites.length, 1);
  const review = conceptView(conceptId, source, doc.grid);
  assert.deepEqual(review.cover, { x: 60, y: 30, width: 203, height: 120 });
  const cells = sceneView(doc).sprites.filter(s => s.kind === 'reels');
  assert.deepEqual(review.sprites.slice(1), cells);
  assert.throws(() => conceptView(conceptId, { width: 262, height: 180 }, doc.grid), /Opening/);
});

test('isolation keeps a nested subtree in world space, including group opacity and linked effects', () => {
  const doc = scene(true);
  const layout = doc.layouts.landscape;
  layout.safeArea = { x: 8, y: 4, width: 304, height: 172 };
  Object.assign(layout.placements.pair!, { scaleX: 2, opacity: 0.5 });
  const left = sceneView(doc, 'left');
  assert.deepEqual(layerPath(left, 'left-glow'), ['pair', 'left', 'left-glow']);
  assert.deepEqual(left.sprites.map(s => s.kind), ['shadow', 'glow', 'artwork']);
  assert.equal(left.sprites[1]!.opacity, 0.375);
  assert.deepEqual(left.sprites[2]!.transform, { a: 2, b: 0, c: 0, d: 1, tx: 20, ty: 88 });
  layout.placements.pair!.visible = false;
  assert.deepEqual(sceneView(doc, 'left').sprites, []);
  assert.throws(() => sceneView(doc, 'absent'), /Unknown layer/);
});
