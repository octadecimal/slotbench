import type { Box, ReelFrame, ReelGrid, ReelPart } from "./contract.ts";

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

/** Shares a reel's position with its attachments when its mover places a frame. */
export function reelTravel(
  move: (x: number, y: number) => void,
): Pick<ReelPart, "move" | "roll" | "onRoll"> {
  const listeners = new Set<(frame: ReelFrame | "move" | undefined) => void>();
  return {
    move(x, y) {
      move(x, y);
      for (const listener of listeners) listener("move");
    },
    roll(y, frame) {
      move(0, y);
      for (const listener of listeners) listener(frame);
    },
    onRoll(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
