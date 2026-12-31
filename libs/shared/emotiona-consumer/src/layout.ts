/** Which cells a frozen grid layout leaves in play. */

import type { GridDimensions, GridLayout } from "./types.js";

/**
 * Test whether cell `(reel, row)` is active under an optional `GridLayout`.
 */
export function isCellActive(
  layout: GridLayout | undefined,
  dimensions: GridDimensions,
  reel: number,
  row: number,
): boolean {
  if (
    !Number.isInteger(reel) ||
    !Number.isInteger(row) ||
    reel < 0 ||
    reel >= dimensions.reels ||
    row < 0 ||
    row >= dimensions.rows
  ) {
    return false;
  }
  if (layout === undefined) {
    return true;
  }
  const height = layout.heights[reel] ?? 0;
  if (row >= height) {
    return false;
  }
  for (const [col, r] of layout.inactive) {
    if (col === reel && r === row) {
      return false;
    }
  }
  return true;
}
