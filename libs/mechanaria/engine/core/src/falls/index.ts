// Which cell each symbol of a fallen grid comes from. The rules of a recorded round and
// the movement on screen both ask this, so that they cannot differ.

/**
 * For each reel, and in it for each row of the grid after a fall, the row of the grid
 * before that its symbol comes from. What the wins remove leaves, what stays sinks to
 * the bottom in its order, and a row below 0 is a new symbol from that far above the
 * opening.
 */
export function fallSources(
  reels: number,
  rows: number,
  removed: readonly (readonly [reel: number, row: number])[],
): number[][] {
  return Array.from({ length: reels }, (_, reel) => {
    const gone = new Set(
      removed.filter(([of]) => of === reel).map(([, row]) => row),
    );
    const kept = Array.from({ length: rows }, (_, row) => row).filter(
      (row) => !gone.has(row),
    );
    return Array.from({ length: rows }, (_, row) =>
      row < rows - kept.length
        ? row - (rows - kept.length)
        : kept[row - (rows - kept.length)]!,
    );
  });
}
