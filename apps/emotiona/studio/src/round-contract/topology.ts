import { array, ensure, index, object } from "./wire";

export const topologyEvaluatorVersion = 6;
export const candidateLimit = 4000;
export const topologyKinds = ["ways", "pattern", "cluster"] as const;
export const adjacencies = ["orthogonal", "diagonal"] as const;
export type Cell = readonly [reel: number, row: number];

export type Layout = {
  readonly heights: readonly number[];
  readonly inactive: readonly Cell[];
};

export const fullLayout: Layout = { heights: [3, 3, 3, 3, 3], inactive: [] };

export function fullLayoutFor(dimensions: {
  readonly reels: number;
  readonly rows: number;
}): Layout {
  return {
    heights: Array.from({ length: dimensions.reels }, () => dimensions.rows),
    inactive: [],
  };
}

export function isFullLayout(
  layout: Layout | undefined,
  dimensions: { readonly reels: number; readonly rows: number } = {
    reels: 5,
    rows: 3,
  },
): boolean {
  if (layout === undefined) return true;
  return (
    layout.inactive.length === 0 &&
    layout.heights.length === dimensions.reels &&
    layout.heights.every((height) => height === dimensions.rows)
  );
}

export function isActive(layout: Layout, [reel, row]: Cell) {
  return (
    row < (layout.heights[reel] ?? 0) &&
    !layout.inactive.some(([col, hole]) => col === reel && hole === row)
  );
}

export function activeCells(layout: Layout) {
  return layout.heights.flatMap((height, reel) =>
    Array.from({ length: height }, (_, row) => [reel, row] as const).filter(
      (cell) => isActive(layout, cell),
    ),
  );
}

export function byCell(a: Cell, b: Cell) {
  return a[0] - b[0] || a[1] - b[1];
}

function cellKey(cell: Cell) {
  return cell.join(",");
}

export function readCell(
  value: unknown,
  dimensions: { readonly reels: number; readonly rows: number } = {
    reels: 5,
    rows: 3,
  },
): Cell {
  const [reel, row] = array(value, index, 2);
  ensure(
    reel !== undefined &&
      reel < dimensions.reels &&
      row !== undefined &&
      row < dimensions.rows,
    "Invalid win position.",
  );
  return [reel, row];
}

function readCells(
  value: unknown,
  dimensions: { readonly reels: number; readonly rows: number } = {
    reels: 5,
    rows: 3,
  },
) {
  const cells = array(value, (cell) => readCell(cell, dimensions));
  ensure(
    new Set(cells.map(cellKey)).size === cells.length,
    "Use distinct cells.",
  );
  return cells.sort(byCell);
}

export function readLayout(
  value: unknown,
  dimensions: { readonly reels: number; readonly rows: number } = {
    reels: 5,
    rows: 3,
  },
): Layout {
  const wire = object(value, "heights inactive");
  const heights = array(wire.heights, index, dimensions.reels);
  ensure(
    heights.every((height) => height >= 1 && height <= dimensions.rows),
    "Layout heights must match grid dimensions.",
  );
  const inactive = readCells(wire.inactive, dimensions);
  ensure(
    inactive.every(([reel, row]) => row < (heights[reel] ?? 0)),
    "Inactive cells must be inside the layout.",
  );
  const active = activeCells({ heights, inactive });
  ensure(
    new Set(active.map(([reel]) => reel)).size === dimensions.reels,
    "Keep at least one active cell on each reel.",
  );
  return { heights, inactive };
}

export function readPatterns(
  value: unknown,
  layout: Layout | undefined,
  awards: readonly { count: number }[],
  dimensions: { readonly reels: number; readonly rows: number } = {
    reels: 5,
    rows: 3,
  },
) {
  const patterns = array(value, (item) => readCells(item, dimensions));
  ensure(
    patterns.length >= 1 && patterns.length <= 32,
    "Configure 1–32 patterns per rule.",
  );
  ensure(
    patterns.every(
      (cells) =>
        cells.every((cell) =>
          layout
            ? isActive(layout, cell)
            : cell[0] < dimensions.reels && cell[1] < dimensions.rows,
        ) && awards.some(({ count }) => count === cells.length),
    ),
    "Each pattern needs distinct active cells and an award at its size.",
  );
  const geometry = (cells: readonly Cell[]) => cells.map(cellKey).join(";");
  ensure(
    new Set(patterns.map(geometry)).size === patterns.length,
    "Duplicate pattern geometry.",
  );
  return patterns.sort((a, b) => {
    const left = geometry(a);
    const right = geometry(b);
    // Treat the end of a pattern as lower than any additional cells.
    return left < right ? -1 : Number(left > right);
  });
}

type TopologyRule = {
  kind: string;
  direction: string;
  awards: readonly { count: number }[];
  symbols: readonly string[];
  patterns?: readonly (readonly Cell[])[];
  payOnce?: boolean;
};

export function topologyWork(
  layout: Layout | undefined,
  rule: TopologyRule,
  dimensions: { readonly reels: number; readonly rows: number } = {
    reels: 5,
    rows: 3,
  },
  collapsedWays = false,
) {
  const count = layout
    ? activeCells(layout).length
    : dimensions.reels * dimensions.rows;
  if (rule.kind === "pattern")
    return (rule.patterns?.length ?? 0) * rule.symbols.length;
  if (rule.kind === "cluster")
    return (
      rule.awards.reduce(
        (total, award) => total + Math.floor(count / award.count),
        0,
      ) * rule.symbols.length
    );
  if (rule.kind === "ways" && rule.payOnce) {
    return rule.symbols.length;
  }
  if (collapsedWays) {
    const dirs = rule.direction === "both" ? 2 : 1;
    return dirs * rule.symbols.length;
  }
  const sizes = layout
    ? layout.heights.map(
        (height, reel) =>
          height - layout.inactive.filter(([column]) => column === reel).length,
      )
    : Array.from({ length: dimensions.reels }, () => dimensions.rows);
  const work = (reels: readonly number[]) =>
    rule.awards.reduce(
      (total, { count }) =>
        total +
        reels.slice(0, count).reduce((product, size) => product * size, 1),
      0,
    );
  return (
    ((rule.direction !== "right-to-left" ? work(sizes) : 0) +
      (rule.direction !== "left-to-right" ? work([...sizes].reverse()) : 0)) *
    rule.symbols.length
  );
}

export function usesTopology(value: unknown) {
  return (
    typeof value === "object" &&
    value !== null &&
    "layout" in value &&
    value.layout !== undefined
  );
}
