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

/** Use the strip centers halfway down the fitted opening. */
function centerOnStrips(mask: Uint8Array, size: Dimensions, opening: Region, columns: number): Region | undefined {
  if (columns < 2) return;
  const row = (opening.y + Math.floor(opening.height / 2)) * size.width;
  const centers: number[] = [];
  let start = -1;
  for (let x = 0; x <= size.width; x++) {
    const open = x < size.width && mask[row + x]! >= 128;
    if (open && start < 0) start = x;
    if (!open && start >= 0) {
      centers.push((start + x) / 2);
      start = -1;
    }
  }
  if (centers.length !== columns) return;
  const mean = centers.reduce((sum, x) => sum + x, 0) / columns;
  const middle = (columns - 1) / 2;
  const scale = centers.reduce((sum, _, i) => sum + (i - middle) ** 2, 0);
  const pitch = centers.reduce((sum, x, i) => sum + (i - middle) * (x - mean), 0) / scale;
  if (centers.some((center, i) => Math.abs(center - mean - (i - middle) * pitch) > 2)) return;
  const x = Math.round(mean - columns * pitch / 2);
  const right = Math.round(mean + columns * pitch / 2);
  const width = right - x;
  if (x < 0 || right > size.width || width < columns) return;
  if (centers.some((center, i) => Math.abs(center - x - (i + .5) * width / columns) > 2)) return;
  return { ...opening, x, width };
}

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
function fitSymbolBoxes(mask: Uint8Array, size: Dimensions, grid: Grid, verticalOnly = false) {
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
  const horizontal = verticalOnly ? [0] : distances(original.width / grid.columns);
  const vertical = distances(original.height / grid.rows);
  let best: Region | null = null;
  for (const l of horizontal) for (const r of horizontal) for (const t of vertical) for (const b of vertical) {
    const candidate = { x: original.x + l, y: original.y + t, width: original.width - l - r, height: original.height - t - b };
    if ((!best || candidate.width * candidate.height > best.width * best.height) && clear(candidate)) best = candidate;
  }
  if (!best) return null;
  // Recover pixels between search steps once the boxes fit.
  const directions = [[-1, 0, 1, 0], [0, -1, 0, 1], [0, 0, 1, 0], [0, 0, 0, 1]] as const;
  for (const [left, top, across, down] of directions) {
    if (verticalOnly && across) continue;
    while (true) {
      const candidate: Region = { x: best.x + left, y: best.y + top, width: best.width + across, height: best.height + down };
      if (candidate.x < original.x || candidate.y < original.y || candidate.x + candidate.width > original.x + original.width
        || candidate.y + candidate.height > original.y + original.height || !clear(candidate)) break;
      best = candidate;
    }
  }
  return best;
}

function passesGridChecks(grid: Grid, size: Dimensions, mask: Uint8Array) {
  const rest = checkReels({ grid, size, mask });
  const mid = checkReels({ grid, size, mask, offset: 0.5 });
  return rest.fits && rest.passes && mid.passes;
}

function hasWholeRestingSymbols(grid: Grid, size: Dimensions, mask: Uint8Array) {
  return measureRestingSymbols(size, mask, restingSymbolBoxes(grid)).length === 0;
}

function checkedCenter(grid: Grid, size: Dimensions, mask: Uint8Array, opening: Region): Region | undefined {
  const centered = centerOnStrips(mask, size, opening, grid.columns);
  if (!centered) return;
  const placement = { ...grid, opening: centered };
  if (hasWholeRestingSymbols(placement, size, mask) && passesGridChecks(placement, size, mask)) return centered;
}

function fitCenteredHeight(grid: Grid, size: Dimensions, mask: Uint8Array): Region | undefined {
  const centered = centerOnStrips(mask, size, grid.opening, grid.columns);
  if (!centered) return;
  const fitted = fitSymbolBoxes(mask, size, { ...grid, opening: centered }, true);
  if (fitted) return checkedCenter(grid, size, mask, fitted);
}

/** Offer a placement only when clear strips support a different horizontal alignment. */
export function centeredGridOpening(grid: Grid, size: Dimensions, mask: Uint8Array): Region | undefined {
  const centered = checkedCenter(grid, size, mask, grid.opening) ?? fitCenteredHeight(grid, size, mask);
  if (centered && (centered.x !== grid.opening.x || centered.width !== grid.opening.width)) return centered;
}

/** Keep the opening-time check for saved scenes. First splits and new placements also require whole symbols. */
export function checkGridFit(grid: Grid, size: Dimensions, mask: Uint8Array, wholeAtRest = false): GridFitResult {
  const currentFits = passesGridChecks(grid, size, mask) && (!wholeAtRest || hasWholeRestingSymbols(grid, size, mask));
  if (currentFits && !wholeAtRest) return { kind: 'fits' };
  const proposed = currentFits ? grid : fitGrid(mask, size, grid);
  const immediate = wholeAtRest ? checkedCenter(proposed, size, mask, proposed.opening) : undefined;
  if (immediate) {
    return currentFits && immediate.x === grid.opening.x && immediate.width === grid.opening.width
      ? { kind: 'fits' } : { kind: 'misfit', opening: immediate };
  }
  const opening = hasWholeRestingSymbols(proposed, size, mask) ? proposed.opening : fitSymbolBoxes(mask, size, proposed);
  if (wholeAtRest) {
    const repaired = opening && opening !== proposed.opening ? checkedCenter(proposed, size, mask, opening) : undefined;
    const centered = repaired ?? fitCenteredHeight(proposed, size, mask);
    if (centered) return { kind: 'misfit', opening: centered };
  }
  if (currentFits) return { kind: 'fits' };
  const usable = opening && opening.width >= grid.columns && opening.height >= grid.rows
    && passesGridChecks({ ...grid, opening }, size, mask);
  return { kind: 'misfit', opening: usable ? opening : null };
}
