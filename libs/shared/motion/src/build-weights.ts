import type { Point } from "@slotbench/scene";
import type { Rig } from "./rig.js";
import type { Silhouette } from "./build-silhouette.js";

type Bone = Rig["bones"][number];
type Weights = Rig["parts"][number]["mesh"]["vertices"][number][2];

function segmentDistance(point: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  if (!length) return Math.hypot(point.x - a.x, point.y - a.y);
  const along = Math.max(
    0,
    Math.min(
      length,
      (point.x - a.x) * (dx / length) + (point.y - a.y) * (dy / length),
    ),
  );
  return Math.hypot(
    point.x - a.x - along * (dx / length),
    point.y - a.y - along * (dy / length),
  );
}

function distances(shape: Silhouette, start: Point, tips: readonly Point[]) {
  const { width, height } = shape.bounds;
  const distance = new Int32Array(width * height).fill(-2);
  const queue = new Int32Array(shape.pixels.length);
  let tail = 0;
  for (const pixel of shape.pixels) {
    const point = shape.point(pixel);
    if (
      tips.some((tip) => segmentDistance(point, start, tip) <= Math.SQRT1_2)
    ) {
      distance[pixel] = 0;
      queue[tail++] = pixel;
    } else distance[pixel] = -1;
  }
  if (!tail) {
    const seed = shape.closest(start);
    distance[seed] = 0;
    queue[tail++] = seed;
  }
  const visit = (pixel: number, steps: number) => {
    if (distance[pixel] !== -1) return;
    distance[pixel] = steps;
    queue[tail++] = pixel;
  };
  for (let head = 0; head < tail; head++) {
    const pixel = queue[head]!;
    const steps = distance[pixel]! + 1;
    const column = pixel % width;
    if (column) visit(pixel - 1, steps);
    if (column + 1 < width) visit(pixel + 1, steps);
    if (pixel >= width) visit(pixel - width, steps);
    if (pixel < width * (height - 1)) visit(pixel + width, steps);
  }
  return distance;
}

export function weightVertices(
  shape: Silhouette,
  points: readonly Point[],
  bones: readonly Bone[],
  eligible: readonly Bone[],
): Weights[] {
  if (eligible.length === 1) return points.map(() => [[eligible[0]!.id, 1]]);
  const { width, height } = shape.bounds;
  const fields = eligible.map(({ id, joint, tip }) => {
    const tips = tip
      ? [tip]
      : bones
          .filter(({ parentId }) => parentId === id)
          .map((child) => child.joint);
    return { id, joint, tips, field: distances(shape, joint, tips) };
  });
  const spread = Math.max(1, Math.max(width, height) / 4);
  return points.map((point) => {
    const pixel = shape.closest(point);
    const reached = fields.filter(({ field }) => field[pixel]! >= 0);
    const ranked = (reached.length ? reached : fields)
      .map(({ id, joint, tips, field }) => {
        const direct = Math.min(
          ...tips.map((tip) => segmentDistance(point, joint, tip)),
        );
        // Discount the grid's diagonal bias while charging for trips around transparent gaps.
        const detour = reached.length
          ? Math.max(0, field[pixel]! - direct * Math.SQRT2 - 1)
          : 0;
        return {
          id,
          distance: direct + detour / 4 + Math.max(0, detour - spread),
        };
      })
      .sort((a, b) => a.distance - b.distance)
      .slice(0, 4);
    const nearest = ranked[0]!.distance / spread;
    const weights = ranked.map(({ id, distance }): Weights[number] => [
      id,
      Math.exp(nearest ** 2 - (distance / spread) ** 2),
    ]);
    const sum = weights.reduce((total, [, weight]) => total + weight, 0);
    return weights
      .filter(([, weight]) => weight > 0)
      .map(([id, weight]) => [id, weight / sum]);
  });
}
