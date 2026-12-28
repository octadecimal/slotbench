import { parts } from '../concept-layers/assembly.ts';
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

export type GridFitResult = { kind: 'fits' } | { kind: 'misfit'; opening: Region | null; strips?: boolean };

/**
 * Finds an evenly spaced opening that centers every column within 2 pixels of its strip middle,
 * when the mask has `grid.columns` distinct strips and at least one column is more than 2 pixels off.
 */
function centerOnStrips(grid: Grid, size: Dimensions, mask: Uint8Array, base: Region): Region | undefined {
  const { columns } = grid;
  if (columns <= 1) return undefined;
  const open = mask.map(value => Number(value >= 128));
  const area = open.reduce((sum, value) => sum + value, 0);
  if (!area) return undefined;
  const { labels, sizes } = parts(open, size);
  const strips = sizes
    .map((pixels, label) => ({ pixels, label }))
    .filter(({ pixels, label }) => label > 0 && pixels >= area / (3 * columns));
  if (strips.length !== columns || strips.length !== sizes.length - 1) return undefined;

  const rowSpan = new Map<number, Map<number, { min: number; max: number }>>();
  for (const { label } of strips) rowSpan.set(label, new Map());
  for (let y = 0; y < size.height; y++) {
    const row = y * size.width;
    for (let x = 0; x < size.width; x++) {
      const span = rowSpan.get(labels[row + x]!);
      if (!span) continue;
      const entry = span.get(y);
      if (entry) {
        entry.max = x;
      } else {
        span.set(y, { min: x, max: x });
      }
    }
  }
  const centers = strips.map(({ label }) => {
    const mids = [...rowSpan.get(label)!.values()].map(({ min, max }) => (min + max + 1) / 2).sort((a, b) => a - b);
    return mids[Math.floor(mids.length / 2)]!;
  }).sort((a, b) => a - b);

  const colStep = grid.opening.width / columns;
  if (centers.every((center, c) => Math.abs(grid.opening.x + (c + 0.5) * colStep - center) <= 2)) return undefined;

  const uBar = columns / 2;
  const yBar = centers.reduce((sum, value) => sum + value, 0) / columns;
  let num = 0, den = 0;
  for (let c = 0; c < columns; c++) {
    const du = c + 0.5 - uBar;
    num += du * (centers[c]! - yBar);
    den += du * du;
  }
  const step = num / den;
  if (step <= 0) return undefined;
  const x = yBar - step * uBar;
  const width = step * columns;
  const rounded = { x: Math.round(x), y: base.y, width: Math.round(width), height: base.height };
  const exact = { x: Math.round(x * 10) / 10, y: base.y, width: Math.round(width * 10) / 10, height: base.height };
  const within = (region: Region) => centers.every((center, c) =>
    Math.abs(region.x + (c + 0.5) * (region.width / columns) - center) <= 2);
  if (within(rounded)) return rounded;
  if (within(exact)) return exact;
  return undefined;
}

/** Checks whether `grid` fits `mask` at rest and mid-spin, proposing a conservative `fitGrid` opening if not. */
export function checkGridFit(grid: Grid, size: Dimensions, mask: Uint8Array, options?: { centerStrips?: boolean }): GridFitResult {
  function accepted(placement: Grid) {
    const rest = checkReels({ grid: placement, size, mask });
    const mid = checkReels({ grid: placement, size, mask, offset: 0.5 });
    return rest.fits && rest.passes && mid.passes;
  }
  if (options?.centerStrips) {
    const centered = centerOnStrips(grid, size, mask, grid.opening);
    if (centered && centered.width >= grid.columns && centered.height >= grid.rows && accepted({ ...grid, opening: centered })) {
      return { kind: 'misfit', opening: centered, strips: true };
    }
  }
  if (accepted(grid)) return { kind: 'fits' };
  const proposed = fitGrid(mask, size, grid);
  const { opening } = proposed;
  if (options?.centerStrips) {
    const centered = centerOnStrips(grid, size, mask, opening);
    if (centered && centered.width >= grid.columns && centered.height >= grid.rows && accepted({ ...grid, opening: centered })) {
      return { kind: 'misfit', opening: centered, strips: true };
    }
  }
  const usable = opening.width >= grid.columns && opening.height >= grid.rows && accepted(proposed);
  return { kind: 'misfit', opening: usable ? opening : null };
}
