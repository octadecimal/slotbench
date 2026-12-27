import type { Point, Region } from "@slotbench/scene";
import type { Silhouette } from "./build-silhouette.js";

type Cell = { left: number; top: number; right: number; bottom: number };

function triangulate(cells: readonly Cell[]) {
  const rows = new Map<number, Set<number>>();
  const columns = new Map<number, Set<number>>();
  const add = (
    lines: Map<number, Set<number>>,
    line: number,
    position: number,
  ) => {
    const points = lines.get(line) ?? new Set<number>();
    points.add(position);
    lines.set(line, points);
  };
  for (const { left, top, right, bottom } of cells) {
    for (const y of [top, bottom]) {
      for (const x of [left, right]) {
        add(rows, y, x);
        add(columns, x, y);
      }
    }
  }
  const between = (line: Set<number>, start: number, end: number) =>
    [...line].filter((n) => n > start && n < end).sort((a, b) => a - b);

  const points: Point[] = [];
  const indices: number[] = [];
  const ids = new Map<string, number>();
  const vertex = (x: number, y: number) => {
    const key = x + ":" + y;
    const previous = ids.get(key);
    if (previous !== undefined) return previous;
    const id = points.length;
    points.push({ x, y });
    ids.set(key, id);
    return id;
  };
  for (const { left, top, right, bottom } of cells) {
    const a = vertex(left, top);
    const b = vertex(right, top);
    const c = vertex(right, bottom);
    const d = vertex(left, bottom);
    const upper = between(rows.get(top)!, left, right).map((x) =>
      vertex(x, top),
    );
    const east = between(columns.get(right)!, top, bottom).map((y) =>
      vertex(right, y),
    );
    const lower = between(rows.get(bottom)!, left, right)
      .reverse()
      .map((x) => vertex(x, bottom));
    const west = between(columns.get(left)!, top, bottom)
      .reverse()
      .map((y) => vertex(left, y));
    if (!upper.length && !east.length && !lower.length && !west.length) {
      indices.push(a, b, d, b, c, d);
      continue;
    }
    // Both sides of a shared edge must use the same segments when the rig bends.
    const boundary = [a, ...upper, b, ...east, c, ...lower, d, ...west];
    const center = vertex((left + right) / 2, (top + bottom) / 2);
    for (const [i, first] of boundary.entries()) {
      indices.push(center, first, boundary[(i + 1) % boundary.length]!);
    }
  }
  return { points, indices };
}

function split({ left, top, right, bottom }: Cell): Cell[] {
  const middle = Math.floor((left + right) / 2);
  const center = Math.floor((top + bottom) / 2);
  return [
    { left, top, right: middle, bottom: center },
    { left: middle, top, right, bottom: center },
    { left, top: center, right: middle, bottom },
    { left: middle, top: center, right, bottom },
  ];
}

export type MeshInput = {
  shape: Silhouette;
  joints: readonly Point[];
  region: Region;
  weightAt: (point: Point) => [string, number][];
};

function meshPart({ shape, joints, region, weightAt }: MeshInput) {
  const { x, y, width, height } = region;
  const offsetX = shape.bounds.x - x;
  const offsetY = shape.bounds.y - y;
  const count = ({ left, top, right, bottom }: Cell) => {
    left = Math.max(0, left - offsetX);
    top = Math.max(0, top - offsetY);
    right = Math.min(shape.bounds.width, right - offsetX);
    bottom = Math.min(shape.bounds.height, bottom - offsetY);
    return left < right && top < bottom
      ? shape.count(left, top, right, bottom)
      : 0;
  };
  const sampled = new Map<string, Map<string, number>>();
  const sample = (x: number, y: number) => {
    const key = x + ":" + y;
    const weights = sampled.get(key) ?? new Map(weightAt({ x, y }));
    sampled.set(key, weights);
    return weights;
  };
  const score = (cell: Cell) => {
    const { left, top, right, bottom } = cell;
    const area = (right - left) * (bottom - top);
    const reach = Math.max(right - left, bottom - top) / 3;
    const near = joints.some(
      (point) =>
        point.x >= x + left - reach &&
        point.x <= x + right + reach &&
        point.y >= y + top - reach &&
        point.y <= y + bottom + reach,
    );
    const edge = count(cell) < area;
    const u = x + left;
    const v = y + top;
    const r = x + right;
    const b = y + bottom;
    const uMid = (u + r) / 2;
    const vMid = (v + b) / 2;
    const samples = [
      [sample(uMid, v), sample(u, v), sample(r, v)],
      [sample(u, vMid), sample(u, v), sample(u, b)],
      [sample(r, vMid), sample(r, v), sample(r, b)],
      [sample(uMid, b), sample(u, b), sample(r, b)],
      [sample(uMid, vMid), sample(r, v), sample(u, b)],
    ] as const;
    let error = 0;
    for (const [middle, a, b] of samples) {
      for (const id of new Set([...middle.keys(), ...a.keys(), ...b.keys()])) {
        error = Math.max(
          error,
          Math.abs(
            (middle.get(id) ?? 0) - ((a.get(id) ?? 0) + (b.get(id) ?? 0)) / 2,
          ),
        );
      }
    }
    return area * (1 + Number(edge) + Number(near) * 2 + error * 12);
  };
  const root = { left: 0, top: 0, right: width, bottom: height };
  return {
    root,
    count,
    score,
    cells: new Set([root]),
    mesh: triangulate([root]),
  };
}

export function meshShapes(inputs: readonly MeshInput[], limit: number) {
  const parts = inputs.map(meshPart);
  let points = parts.length * 4;
  if (points > limit)
    throw new RangeError("Too many cut parts for a 220-point rig");
  const pending = parts.map((part) => ({
    part,
    cell: part.root,
    score: part.score(part.root),
  }));
  while (pending.length) {
    pending.sort((a, b) => b.score - a.score);
    const { part, cell } = pending.shift()!;
    if (cell.right - cell.left === 1 && cell.bottom - cell.top === 1) continue;
    const children = split(cell).filter(
      (candidate) => part.count(candidate) > 0,
    );
    part.cells.delete(cell);
    for (const child of children) part.cells.add(child);
    const next = triangulate([...part.cells]);
    const total = points - part.mesh.points.length + next.points.length;
    if (total > limit) {
      for (const child of children) part.cells.delete(child);
      part.cells.add(cell);
      continue;
    }
    points = total;
    part.mesh = next;
    for (const child of children)
      pending.push({ part, cell: child, score: part.score(child) });
  }
  return parts.map(({ mesh }) => mesh);
}
