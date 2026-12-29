import type {
  Box,
  ShapeOpening,
} from "mechanaria-engine-core/systems/frontend/stage";

type Position = readonly [reel: number, row: number];
type Point = { readonly x: number; readonly y: number };

const arcSegments = 4;

/**
 * Builds rounded openings for the given winning cells, merging any orthogonally
 * touching cells into a single rounded polygon so shared edges have no seam.
 */
export function mergedOpenings(
  grid: readonly (readonly Box[])[],
  positions: readonly Position[],
  corner: number,
): ShapeOpening[] {
  if (positions.length === 0) return [];
  const key = (reel: number, row: number) => `${reel},${row}`;
  const remaining = new Map<string, Position>();
  for (const pos of positions) remaining.set(key(pos[0], pos[1]), pos);

  const components: Position[][] = [];
  while (remaining.size > 0) {
    const first = remaining.values().next().value!;
    remaining.delete(key(first[0], first[1]));
    const queue: Position[] = [first];
    const group: Position[] = [];
    while (queue.length > 0) {
      const current = queue.shift()!;
      group.push(current);
      const [r, c] = current;
      for (const [nr, nc] of [
        [r - 1, c],
        [r + 1, c],
        [r, c - 1],
        [r, c + 1],
      ] as const) {
        const neighborKey = key(nr, nc);
        const neighbor = remaining.get(neighborKey);
        if (neighbor) {
          remaining.delete(neighborKey);
          queue.push(neighbor);
        }
      }
    }
    components.push(group);
  }

  const openings: ShapeOpening[] = [];
  for (const group of components) {
    if (group.length === 1) {
      const [reel, row] = group[0]!;
      const cell = grid[reel]?.[row];
      if (cell) openings.push({ shape: "rectangle", ...cell, corner });
      continue;
    }
    for (const loop of traceLoops(grid, group)) {
      openings.push({
        shape: "polygon",
        points: roundPolygon(loop, corner),
      });
    }
  }
  return openings;
}

function traceLoops(
  grid: readonly (readonly Box[])[],
  group: readonly Position[],
): Point[][] {
  const filled = new Set(group.map(([r, c]) => `${r},${c}`));
  const has = (r: number, c: number) => filled.has(`${r},${c}`);

  const minReel = Math.min(...group.map(([r]) => r));
  const maxReel = Math.max(...group.map(([r]) => r));
  const minRow = Math.min(...group.map(([, c]) => c));
  const maxRow = Math.max(...group.map(([, c]) => c));

  const xAt = (reel: number): number => {
    const col = grid[reel];
    if (col?.[0]) return col[0].x;
    const prev = grid[reel - 1]?.[0];
    if (prev) return prev.x + prev.width;
    return 0;
  };
  const yAt = (row: number): number => {
    const cell = grid[minReel]?.[row];
    if (cell) return cell.y;
    const prev = grid[minReel]?.[row - 1];
    if (prev) return prev.y + prev.height;
    return 0;
  };

  interface Edge {
    readonly from: readonly [number, number];
    readonly to: readonly [number, number];
    used: boolean;
  }
  const edges: Edge[] = [];
  for (let r = minReel; r <= maxReel; r++) {
    for (let c = minRow; c <= maxRow; c++) {
      if (!has(r, c)) continue;
      if (!has(r, c - 1))
        edges.push({ from: [r, c], to: [r + 1, c], used: false });
      if (!has(r + 1, c))
        edges.push({ from: [r + 1, c], to: [r + 1, c + 1], used: false });
      if (!has(r, c + 1))
        edges.push({ from: [r + 1, c + 1], to: [r, c + 1], used: false });
      if (!has(r - 1, c))
        edges.push({ from: [r, c + 1], to: [r, c], used: false });
    }
  }

  const byStart = new Map<string, Edge[]>();
  for (const edge of edges) {
    const k = `${edge.from[0]},${edge.from[1]}`;
    const list = byStart.get(k) ?? [];
    list.push(edge);
    byStart.set(k, list);
  }

  const turnScore = (
    prev: readonly [number, number],
    curr: readonly [number, number],
    next: readonly [number, number],
  ) => {
    const dx1 = curr[0] - prev[0];
    const dy1 = curr[1] - prev[1];
    const dx2 = next[0] - curr[0];
    const dy2 = next[1] - curr[1];
    // Prefer turning right (cross > 0 in screen coords y-down), then straight, then left.
    const cross = dx1 * dy2 - dy1 * dx2;
    if (cross > 0) return 0;
    if (cross === 0 && dx1 * dx2 + dy1 * dy2 > 0) return 1;
    return 2;
  };

  const loops: Point[][] = [];
  for (const startEdge of edges) {
    if (startEdge.used) continue;
    const vertices: (readonly [number, number])[] = [];
    let current: Edge | undefined = startEdge;
    while (current && !current.used) {
      current.used = true;
      vertices.push(current.from);
      const candidates: Edge[] = (
        byStart.get(`${current.to[0]},${current.to[1]}`) ?? []
      ).filter((e) => !e.used);
      if (candidates.length === 0) break;
      const from = current.from;
      const to = current.to;
      candidates.sort(
        (a, b) => turnScore(from, to, a.to) - turnScore(from, to, b.to),
      );
      current = candidates[0];
    }
    const simplified: (readonly [number, number])[] = [];
    for (let i = 0; i < vertices.length; i++) {
      const prev = vertices[(i - 1 + vertices.length) % vertices.length]!;
      const curr = vertices[i]!;
      const next = vertices[(i + 1) % vertices.length]!;
      const collinear =
        (prev[0] === curr[0] && curr[0] === next[0]) ||
        (prev[1] === curr[1] && curr[1] === next[1]);
      if (!collinear) simplified.push(curr);
    }
    if (simplified.length >= 3) {
      loops.push(simplified.map(([r, c]) => ({ x: xAt(r), y: yAt(c) })));
    }
  }
  return loops;
}

function roundPolygon(vertices: readonly Point[], corner: number): Point[] {
  const points: Point[] = [];
  const count = vertices.length;
  for (let i = 0; i < count; i++) {
    const prev = vertices[(i - 1 + count) % count]!;
    const curr = vertices[i]!;
    const next = vertices[(i + 1) % count]!;
    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const len1 = Math.hypot(dx1, dy1);
    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;
    const len2 = Math.hypot(dx2, dy2);
    const r = Math.min(corner, len1 / 2, len2 / 2);
    if (r <= 0.5) {
      points.push(curr);
      continue;
    }
    const ux1 = dx1 / len1;
    const uy1 = dy1 / len1;
    const ux2 = dx2 / len2;
    const uy2 = dy2 / len2;
    const p1 = { x: curr.x - ux1 * r, y: curr.y - uy1 * r };
    const p2 = { x: curr.x + ux2 * r, y: curr.y + uy2 * r };
    // Quarter-circle center for orthogonal corners.
    const cx = p1.x + ux2 * r;
    const cy = p1.y + uy2 * r;
    const a1 = Math.atan2(p1.y - cy, p1.x - cx);
    let a2 = Math.atan2(p2.y - cy, p2.x - cx);
    let diff = a2 - a1;
    while (diff > Math.PI) diff -= 2 * Math.PI;
    while (diff < -Math.PI) diff += 2 * Math.PI;
    a2 = a1 + diff;
    for (let s = 0; s <= arcSegments; s++) {
      const angle = a1 + ((a2 - a1) * s) / arcSegments;
      points.push({
        x: cx + Math.cos(angle) * r,
        y: cy + Math.sin(angle) * r,
      });
    }
  }
  return points;
}
