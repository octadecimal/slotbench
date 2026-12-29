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

function field(shape: Silhouette, start: Point, tips: readonly Point[]) {
  const { width, height } = shape.bounds;
  const distance = new Float64Array(width * height).fill(-1);
  const unit = 70;
  const diagonal = 99;
  const buckets: number[][] = Array.from({ length: diagonal + 1 }, () => []);
  for (const pixel of shape.pixels) {
    distance[pixel] = Infinity;
    if (
      tips.some(
        (tip) =>
          segmentDistance(shape.point(pixel), start, tip) <= Math.SQRT1_2,
      )
    ) {
      distance[pixel] = 0;
      buckets[0]!.push(pixel);
    }
  }
  if (!buckets[0]!.length) {
    const seed = shape.closest(start);
    distance[seed] = 0;
    buckets[0]!.push(seed);
  }
  let queued = buckets[0]!.length;
  const visit = (pixel: number, steps: number) => {
    if (steps >= distance[pixel]!) return;
    distance[pixel] = steps;
    buckets[steps % buckets.length]!.push(pixel);
    queued++;
  };
  for (let step = 0; queued; step++) {
    const bucket = buckets[step % buckets.length]!;
    while (bucket.length) {
      const pixel = bucket.pop()!;
      queued--;
      if (distance[pixel] !== step) continue;
      const x = pixel % width;
      const y = Math.floor(pixel / width);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (
            !(dx || dy) ||
            x + dx < 0 ||
            x + dx >= width ||
            y + dy < 0 ||
            y + dy >= height
          )
            continue;
          visit(pixel + dy * width + dx, step + (dx && dy ? diagonal : unit));
        }
      }
    }
  }
  return distance.map((steps) => steps / unit);
}

function tipPoints(bone: Bone, bones: readonly Bone[]) {
  return bone.tip
    ? [bone.tip]
    : bones
        .filter(({ parentId }) => parentId === bone.id)
        .map(({ joint }) => joint);
}

export function findTips(
  shape: Silhouette,
  bones: readonly Bone[],
  eligible: readonly Bone[],
) {
  const entries = eligible.map((bone) => {
    const tips = tipPoints(bone, bones);
    return {
      bone,
      tips,
      distance: field(shape, bone.joint, [bone.tip ?? bone.joint]),
    };
  });
  return new Map(
    entries
      .filter(({ tips }) => tips.length === 0)
      .map(({ bone, distance }) => {
        let tip = shape.closest(bone.joint);
        let longest = 0;
        for (const pixel of shape.pixels) {
          const steps = distance[pixel]!;
          if (!Number.isFinite(steps) || steps <= longest) continue;
          if (entries.some(({ distance }) => distance[pixel]! < steps))
            continue;
          longest = steps;
          tip = pixel;
        }
        return [bone.id, shape.point(tip)] as const;
      }),
  );
}

export function weightVertices(
  shape: Silhouette,
  points: readonly Point[],
  bones: readonly Bone[],
  eligible: readonly Bone[],
): Weights[] {
  return points.map(weightSampler(shape, bones, eligible));
}

export function weightSampler(
  shape: Silhouette,
  bones: readonly Bone[],
  eligible: readonly Bone[],
): (point: Point) => Weights {
  if (eligible.length === 1) return () => [[eligible[0]!.id, 1]];
  const { width, height } = shape.bounds;
  const fields = eligible.map((bone) => {
    const tips = tipPoints(bone, bones);
    return { ...bone, tips, distance: field(shape, bone.joint, tips) };
  });
  const spread = Math.max(1, Math.max(width, height) / 13);
  return (point) => {
    const pixel = shape.closest(point);
    const reached = fields.filter(({ distance }) =>
      Number.isFinite(distance[pixel]),
    );
    const ranked = (reached.length ? reached : fields)
      .map(({ id, joint, tips, distance }) => ({
        id,
        distance: reached.length
          ? distance[pixel]!
          : Math.min(...tips.map((tip) => segmentDistance(point, joint, tip))),
      }))
      .sort((a, b) => a.distance - b.distance)
      .slice(0, 4);
    const nearest = ranked[0]!.distance / spread;
    const strengths = ranked.map(({ distance }) =>
      Math.exp(nearest ** 2 - (distance / spread) ** 2),
    );
    const sum = strengths.reduce((total, weight) => total + weight, 0);
    const rounded = strengths.map((weight) =>
      Math.round((weight / sum) * 10_000),
    );
    rounded[0] =
      rounded[0]! +
      10_000 -
      rounded.reduce((total, weight) => total + weight, 0);
    return ranked.flatMap(({ id }, i): Weights =>
      rounded[i]! > 0 ? [[id, rounded[i]! / 10_000]] : [],
    );
  };
}

/**
 * Weight a soft-joint part along its bone from the parent bone (0) to its own
 * bone (1), over a band proportional to the contiguous cross-section width at
 * or nearest the joint.
 */
export function softJointSampler(
  shape: Silhouette,
  bone: Bone,
  parentId: string,
  tipPoint: Point | undefined = bone.tip,
): (point: Point) => Weights {
  const { joint } = bone;
  const tip = tipPoint ?? joint;
  const dx = tip.x - joint.x;
  const dy = tip.y - joint.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) {
    throw new Error(
      "Soft joint bone direction must have nonzero length: " + bone.id,
    );
  }
  const ux = dx / length;
  const uy = dy / length;
  const vx = -uy;
  const vy = ux;

  // Connected component containing the pixel nearest the joint.
  const seed = shape.closest(joint);
  const { width: bw, height: bh } = shape.bounds;
  const occupied = new Uint8Array(bw * bh);
  for (const p of shape.pixels) occupied[p] = 1;
  const visited = new Uint8Array(bw * bh);
  const component: number[] = [seed];
  visited[seed] = 1;
  for (let k = 0; k < component.length; k++) {
    const p = component[k]!;
    const px = p % bw;
    const py = Math.floor(p / bw);
    for (let dy8 = -1; dy8 <= 1; dy8++) {
      for (let dx8 = -1; dx8 <= 1; dx8++) {
        if (!dx8 && !dy8) continue;
        const nx = px + dx8;
        const ny = py + dy8;
        if (nx < 0 || nx >= bw || ny < 0 || ny >= bh) continue;
        const ni = ny * bw + nx;
        if (occupied[ni] && !visited[ni]) {
          visited[ni] = 1;
          component.push(ni);
        }
      }
    }
  }

  const sp = shape.point(seed);
  const seedS = (sp.x - joint.x) * ux + (sp.y - joint.y) * uy;
  const seedW = (sp.x - joint.x) * vx + (sp.y - joint.y) * vy;
  const band = Math.max(2, length * 0.05);
  const ws: number[] = [];
  for (const pixel of component) {
    const p = shape.point(pixel);
    const px = p.x - joint.x;
    const py = p.y - joint.y;
    const s = px * ux + py * uy;
    if (Math.abs(s - seedS) <= band) {
      ws.push(px * vx + py * vy);
    }
  }
  ws.sort((a, b) => a - b);
  // Find contiguous interval in `w` containing `seedW` (splitting across concavities).
  let idx = ws.findIndex((w) => w >= seedW);
  if (idx < 0) idx = ws.length - 1;
  let lo = idx;
  while (lo > 0 && ws[lo]! - ws[lo - 1]! <= 1.5) lo--;
  let hi = idx;
  while (hi + 1 < ws.length && ws[hi + 1]! - ws[hi]! <= 1.5) hi++;
  const width = Math.max(1, ws.length > 0 ? ws[hi]! - ws[lo]! + 1 : 1);
  const from = -0.4 * width;
  const to = 0.6 * width;
  const span = to - from;
  return (point) => {
    const s = (point.x - joint.x) * ux + (point.y - joint.y) * uy;
    const t = Math.min(1, Math.max(0, (s - from) / span));
    const smooth = t * t * (3 - 2 * t);
    const wBone = Math.round(smooth * 10_000);
    if (wBone <= 0) return [[parentId, 1]];
    if (wBone >= 10_000) return [[bone.id, 1]];
    return [
      [parentId, (10_000 - wBone) / 10_000],
      [bone.id, wBone / 10_000],
    ];
  };
}
