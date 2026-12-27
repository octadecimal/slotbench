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

export function meshShape(
  shape: Silhouette,
  joints: readonly Point[],
  region: Region,
) {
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
    return area * (1 + Number(edge) + Number(near) * 2);
  };
  const root = { left: 0, top: 0, right: width, bottom: height };
  const cells = new Set([root]);
  const pending = [{ cell: root, score: score(root) }];
  let mesh = triangulate([root]);
  while (pending.length) {
    pending.sort((a, b) => b.score - a.score);
    const { cell } = pending.shift()!;
    if (cell.right - cell.left === 1 && cell.bottom - cell.top === 1) continue;
    const children = split(cell).filter((candidate) => count(candidate) > 0);
    cells.delete(cell);
    for (const child of children) cells.add(child);
    const next = triangulate([...cells]);
    if (next.points.length > 220) {
      for (const child of children) cells.delete(child);
      cells.add(cell);
      continue;
    }
    mesh = next;
    for (const child of children)
      pending.push({ cell: child, score: score(child) });
  }
  return mesh;
}
