import type { Dimensions, Grid, Region } from '../contracts/index.ts';
import { checkReels } from './reels.ts';

/** The mask's box, with its emptiest side moved in until seven tenths of every side lie inside. */
export function fitGrid(mask: Uint8Array, { width }: Dimensions, placement: Grid): Grid {
  let x0 = Infinity, x1 = -1, y0 = Infinity, y1 = -1;
  mask.forEach((value, i) => {
    if (value < 128) return;
    const x = i % width, y = (i - x) / width;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  });
  if (x1 < 0) return placement;
  const share = (length: number, at: (i: number) => number) => {
    let inside = 0;
    for (let i = 0; i < length; i++) if (mask[at(i)]! >= 128) inside++;
    return inside / length;
  };
  const row = (y: number) => share(x1 - x0 + 1, i => y * width + x0 + i), column = (x: number) => share(y1 - y0 + 1, i => (y0 + i) * width + x);
  while (x1 - x0 > placement.columns && y1 - y0 > placement.rows) {
    const shares = [row(y0), row(y1), column(x0), column(x1)], worst = Math.min(...shares);
    if (worst >= .7) break;
    const side = shares.indexOf(worst);
    if (side === 0) y0++; else if (side === 1) y1--; else if (side === 2) x0++; else x1--;
  }
  return { ...placement, opening: { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 } };
}

export type GridFitResult = { kind: 'fits' } | { kind: 'misfit'; opening: Region | null };

/** Checks whether `grid` fits `mask` at rest and mid-spin, proposing a conservative `fitGrid` opening if not. */
export function checkGridFit(grid: Grid, size: Dimensions, mask: Uint8Array): GridFitResult {
  function accepted(placement: Grid) {
    const rest = checkReels({ grid: placement, size, mask });
    const mid = checkReels({ grid: placement, size, mask, offset: 0.5 });
    return rest.fits && rest.passes && mid.passes;
  }
  if (accepted(grid)) return { kind: 'fits' };
  const proposed = fitGrid(mask, size, grid);
  const { opening } = proposed;
  const usable = opening.width >= grid.columns && opening.height >= grid.rows && accepted(proposed);
  return { kind: 'misfit', opening: usable ? opening : null };
}
