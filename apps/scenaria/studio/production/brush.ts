import type { CropTransform, Point } from '../../../../libs/scenaria/contracts/index.ts';
import { transformPoint, type Matrix } from '../../../../libs/scenaria/scene/drawing.ts';

export type Mark = {
  mode: 'keep' | 'remove';
  points: Point[];
  // Images of the two screen radius vectors in the full source.
  axisX: Point;
  axisY: Point;
};

export function sourceMatrix(sprite: Matrix, { region, output }: CropTransform): Matrix {
  const sx = output.width / region.width;
  const sy = output.height / region.height;
  const { a, b, c, d, tx, ty } = sprite;
  return {
    a: a * sx, b: b * sx, c: c * sy, d: d * sy,
    tx: tx - a * sx * region.x - c * sy * region.y,
    ty: ty - b * sx * region.x - d * sy * region.y,
  };
}

// Sprite maps output pixels through the pivot, prop and all ancestors.
// View includes the focused region, zoom and CSS size of the canvas.
export function brushMapping(sprite: Matrix, crop: CropTransform, view: Matrix, radius: number) {
  const source = sourceMatrix(sprite, crop);
  const a = view.a * source.a + view.c * source.b;
  const b = view.b * source.a + view.d * source.b;
  const c = view.a * source.c + view.c * source.d;
  const d = view.b * source.c + view.d * source.d;
  const origin = transformPoint(view, { x: source.tx, y: source.ty });
  const det = a * d - b * c;
  if (!Number.isFinite(det) || !det) throw new RangeError('Invalid canvas transform');
  const vector = (x: number, y: number) => ({ x: (d * x - c * y) / det, y: (a * y - b * x) / det });
  return {
    axisX: vector(radius, 0), axisY: vector(0, radius),
    point(screen: Point, continuing = false) {
      const p = vector(screen.x - origin.x, screen.y - origin.y);
      // Only the first sample must land on the source. Preserve the path
      // outside it so clipping the painted stroke doesn't join exit and entry.
      if (continuing) return p;
      return p.x >= 0 && p.y >= 0 && p.x < crop.source.width && p.y < crop.source.height ? p : null;
    },
  };
}
