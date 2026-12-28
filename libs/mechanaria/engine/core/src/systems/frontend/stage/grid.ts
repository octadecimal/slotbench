import type { Box, ReelGrid } from "./contract.ts";

/** Divides the opening of a reel area into its cells. */
export function reelGrid(
  opening: Box,
  columns: number,
  rows: number,
  symbols: ReadonlySet<string> = new Set(),
  rest: readonly (readonly string[])[] = [],
): ReelGrid {
  const width = opening.width / columns;
  const height = opening.height / rows;
  return {
    opening,
    columns,
    rows,
    cells: Array.from({ length: columns }, (_, column) =>
      Array.from({ length: rows }, (_, row) => ({
        x: opening.x + column * width,
        y: opening.y + row * height,
        width,
        height,
      })),
    ),
    symbols,
    rest,
  };
}

/** The box of each reel. */
export function reelBoxes({ opening, cells }: ReelGrid): Box[] {
  return cells.flatMap(([top]) =>
    top ? [{ ...top, height: opening.height }] : [],
  );
}
