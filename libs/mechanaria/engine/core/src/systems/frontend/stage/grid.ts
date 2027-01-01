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

/** Extends a resting reel with the scene's symbol strip, as in the shared drawing. */
export function restingReelSymbol(
  reel: readonly (string | null)[],
  rows: number,
  strip: readonly string[],
  row: number,
) {
  const length = rows + 2 * strip.length;
  const index = ((row % length) + length) % length;
  if (index < rows) return reel[index] ?? null;
  const last = strip.indexOf(reel[rows - 1] ?? "");
  return strip[(last + index - rows + 1) % strip.length];
}

/** Moves an attachment to the same row of a reel whose opening changed. */
export function placeReelSlot(
  center: { readonly x: number; readonly y: number },
  row: number,
  rows: number,
  from: Box,
  to: Box,
) {
  return {
    x: center.x + (to.x - from.x) + (to.width - from.width) / 2,
    y:
      center.y +
      (to.y - from.y) +
      ((to.height - from.height) / rows) * (row + 0.5),
  };
}

/** Shares a reel's position with its attachments when its mover places a frame. */
export function reelTravel(
  move: (x: number, y: number) => void,
  height: () => number,
): Pick<ReelPart, "move" | "roll" | "onRoll"> & { relayout(): void } {
  const listeners = new Set<(frame: ReelFrame | "move" | undefined) => void>();
  let rolling = false;
  let offset = 0;
  let rollHeight = 0;
  return {
    move(x, y) {
      rolling = false;
      move(x, y);
      for (const listener of listeners) listener("move");
    },
    roll(y, frame) {
      rolling = frame !== undefined && !frame.settled;
      offset = y;
      rollHeight = height();
      move(0, y);
      for (const listener of listeners) listener(frame);
    },
    onRoll(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    relayout() {
      if (rolling && rollHeight > 0) move(0, (offset / rollHeight) * height());
    },
  };
}
