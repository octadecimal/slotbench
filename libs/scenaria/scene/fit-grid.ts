import type { Dimensions, Grid, Region } from '../contracts/index.ts';
import { measureRestingSymbols } from '../reel-art/opening-measures.ts';
import { gridCells } from './drawing.ts';
import { checkReels } from './reels.ts';
import { provisionalSymbols, symbolImage } from './symbols.ts';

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

const symbolBounds = new Map(provisionalSymbols.map(id => {
  const { rgba, width, height } = symbolImage(id);
  let left: number = width, right = 0, top: number = height, bottom = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!rgba[(y * width + x) * 4 + 3]) continue;
    left = Math.min(left, x);
    right = Math.max(right, x + 1);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y + 1);
  }
  return [id, { x: left / width, y: top / height, width: (right - left) / width, height: (bottom - top) / height }];
}));

export function restingSymbolBoxes(grid: Grid): Region[] {
  const symbols = grid.symbols.map(id => symbolBounds.has(id) ? id : provisionalSymbols[0]!);
  return gridCells({ ...grid, symbols }).map(cell => {
    const box = symbolBounds.get(cell.symbol)!;
    return { x: cell.x + box.x * cell.width, y: cell.y + box.y * cell.height,
      width: box.width * cell.width, height: box.height * cell.height };
  });
}

/** Fit the symbol boxes within the visible mask without moving any grid edge by half a cell. */
function fitSymbolBoxes(mask: Uint8Array, size: Dimensions, grid: Grid) {
  const { width, height } = size;
  const original = grid.opening;
  const boxes = restingSymbolBoxes({ ...grid, opening: { x: 0, y: 0, width: grid.columns, height: grid.rows } });
  const stride = width + 1, sum = new Uint32Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += Number(mask[y * width + x] !== 255);
      sum[(y + 1) * stride + x + 1] = sum[y * stride + x + 1]! + row;
    }
  }
  const clear = (place: Region) => {
    if (place.width < grid.columns || place.height < grid.rows) return false;
    const dx = place.width / grid.columns, dy = place.height / grid.rows;
    return boxes.every(box => {
      const l = Math.floor(place.x + box.x * dx), r = Math.ceil(place.x + (box.x + box.width) * dx);
      const t = Math.floor(place.y + box.y * dy) * stride, b = Math.ceil(place.y + (box.y + box.height) * dy) * stride;
      return sum[b + r]! + sum[t + l]! === sum[t + r]! + sum[b + l]!;
    });
  };
  const distances = (cell: number) => Array.from({ length: 5 }, (_, i) => Math.floor(cell * i / 10));
  const horizontal = distances(original.width / grid.columns), vertical = distances(original.height / grid.rows);
  let best: Region | null = null;
  for (const l of horizontal) for (const r of horizontal) for (const t of vertical) for (const b of vertical) {
    const candidate = { x: original.x + l, y: original.y + t, width: original.width - l - r, height: original.height - t - b };
    if ((!best || candidate.width * candidate.height > best.width * best.height) && clear(candidate)) best = candidate;
  }
  if (!best) return null;
  // Recover pixels between search steps once the boxes fit.
  const directions = [[-1, 0, 1, 0], [0, -1, 0, 1], [0, 0, 1, 0], [0, 0, 0, 1]] as const;
  for (const [left, top, across, down] of directions) {
    while (true) {
      const candidate: Region = { x: best.x + left, y: best.y + top, width: best.width + across, height: best.height + down };
      if (candidate.x < original.x || candidate.y < original.y || candidate.x + candidate.width > original.x + original.width
        || candidate.y + candidate.height > original.y + original.height || !clear(candidate)) break;
      best = candidate;
    }
  }
  return best;
}

/** Keep the opening-time check for saved scenes. First splits and new placements also require whole symbols. */
export function checkGridFit(grid: Grid, size: Dimensions, mask: Uint8Array, wholeAtRest = false): GridFitResult {
  function accepted(placement: Grid) {
    const rest = checkReels({ grid: placement, size, mask });
    const mid = checkReels({ grid: placement, size, mask, offset: 0.5 });
    return rest.fits && rest.passes && mid.passes;
  }
  const whole = (placement: Grid) => !measureRestingSymbols(size, mask, restingSymbolBoxes(placement)).length;
  if (accepted(grid) && (!wholeAtRest || whole(grid))) return { kind: 'fits' };
  const proposed = fitGrid(mask, size, grid);
  const opening = whole(proposed) ? proposed.opening : fitSymbolBoxes(mask, size, proposed);
  const usable = opening && opening.width >= grid.columns && opening.height >= grid.rows && accepted({ ...grid, opening });
  return { kind: 'misfit', opening: usable ? opening : null };
}
