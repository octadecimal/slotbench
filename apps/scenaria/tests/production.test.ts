import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drawScene } from '../../../libs/scenaria/scene/drawing.ts';
import { scene } from '../../../libs/scenaria/testing/scenes.ts';
import { brushMapping } from '../studio/production/brush.ts';

test('a CSS circle becomes a rotated ellipse outside the old crop in full source coordinates', () => {
  const fixture = scene(true);
  const { placements } = fixture.layouts.landscape;
  Object.assign(placements.pair!, { position: { x: 200, y: 10 }, rotation: Math.PI / 2, scaleX: 2 });
  Object.assign(placements.left!, { position: { x: 50, y: 100 }, scaleX: 1.5, scaleY: 2 });
  const sprite = drawScene(fixture).sprites.find(s => s.elementId === 'left-art')!;
  const brush = brushMapping(sprite.transform, {
    source: { width: 320, height: 180 },
    region: { x: 6, y: 94, width: 80, height: 80 }, output: { width: 40, height: 80 },
  }, { a: 4, b: 0, c: 0, d: 4, tx: -900, ty: -300 }, 12);
  // (46,90) -> (20,-4) -> anchor local (0,-84) -> (50,-68)
  // -> parent (268,110) -> CSS (172,140).
  const point = brush.point({ x: 172, y: 140 })!;
  assert.ok(Math.abs(point.x - 46) < 1e-9 && Math.abs(point.y - 90) < 1e-9);
  assert.ok(Math.abs(brush.axisX.x) < 1e-9 && Math.abs(brush.axisX.y + 1.5) < 1e-9);
  assert.ok(Math.abs(brush.axisY.x - 2) < 1e-9 && Math.abs(brush.axisY.y) < 1e-9);
  assert.equal(brush.point({ x: 910, y: 140 }), null);
});
