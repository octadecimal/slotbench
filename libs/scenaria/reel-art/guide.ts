import type { Dimensions, Region } from '../contracts/index.ts';
import { minOpeningSize, reelLimits, type OpeningPreset, type ReelLimits } from './limits.ts';

export type ConceptGuideResult = {
  rgba: Uint8Array;
  size: Dimensions;
  opening: Region;
  windows: Region[];
  columns: number;
  rows: number;
};

type Rgb = readonly [number, number, number];

function fillRect(
  rgba: Uint8Array,
  size: Dimensions,
  rect: Region,
  color: Rgb,
  alpha = 255,
) {
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(size.width, Math.ceil(rect.x + rect.width));
  const y1 = Math.min(size.height, Math.ceil(rect.y + rect.height));
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * size.width + x) * 4;
      rgba[i] = color[0];
      rgba[i + 1] = color[1];
      rgba[i + 2] = color[2];
      rgba[i + 3] = alpha;
    }
  }
}

function defaultOpeningSize(
  size: Dimensions,
  columns: number,
  rows: number,
  limits: ReelLimits,
  preset: OpeningPreset,
): Dimensions {
  const isUpright = size.height > size.width;
  if (!isUpright) {
    return minOpeningSize(size, columns, limits, preset);
  }
  const landscapeMin = minOpeningSize(limits.landscapeConcept, columns, limits, preset);
  const landscapeCellW = landscapeMin.width / columns;
  const landscapeCellH = landscapeMin.height / rows;
  const cellAspect = landscapeCellH / landscapeCellW;
  let width = Math.round(size.width * limits.uprightWidthShare);
  let height = Math.round((width / columns) * cellAspect * rows);
  if (height > size.height) {
    const scale = size.height / height;
    width = Math.max(columns, Math.floor(width * scale));
    height = size.height;
  }
  return { width, height };
}

function clampOpening(
  size: Dimensions,
  columns: number,
  rows: number,
  requested: Region | undefined,
  limits: ReelLimits,
  preset: OpeningPreset,
): Region {
  const min = minOpeningSize(size, columns, limits, preset);
  const def = defaultOpeningSize(size, columns, rows, limits, preset);
  let width: number;
  let height: number;
  if (requested && size.height > size.width && requested.width < min.width && requested.width > 0) {
    let scale = min.width / requested.width;
    if (requested.height * scale > size.height && requested.height > 0) {
      scale = size.height / requested.height;
    }
    width = Math.max(columns, Math.min(size.width, Math.round(requested.width * scale)));
    height = Math.max(rows, Math.min(size.height, Math.round(requested.height * scale)));
  } else if (!requested && size.height > size.width) {
    width = def.width;
    height = def.height;
  } else {
    width = Math.min(size.width, Math.max(min.width, requested?.width ?? def.width));
    height = Math.min(size.height, Math.max(min.height, requested?.height ?? def.height));
  }
  const rawX = requested ? requested.x + Math.round((requested.width - width) / 2) : Math.round((size.width - width) / 2);
  const rawY = requested ? requested.y + Math.round((requested.height - height) / 2) : Math.round((size.height - height) / 2);
  return {
    x: Math.max(0, Math.min(size.width - width, rawX)),
    y: Math.max(0, Math.min(size.height - height, rawY)),
    width,
    height,
  };
}

/**
 * Draw a pure RGBA concept guide holding only the reel panel and grid lines,
 * with an opening of at least the starting size, returning the opening and each cell window.
 */
export function drawConceptGuide({
  size,
  columns,
  rows,
  opening,
  limits = reelLimits,
  preset = 'default',
  backgroundColor = [36, 36, 40],
  panelColor = [22, 22, 28],
  lineColor = [220, 220, 230],
  lineWidth = 2,
}: {
  size: Dimensions;
  columns: number;
  rows: number;
  opening?: Region;
  limits?: ReelLimits;
  preset?: OpeningPreset;
  backgroundColor?: Rgb;
  panelColor?: Rgb;
  lineColor?: Rgb;
  lineWidth?: number;
}): ConceptGuideResult {
  const box = clampOpening(size, columns, rows, opening, limits, preset);
  const rgba = new Uint8Array(size.width * size.height * 4);
  fillRect(rgba, size, { x: 0, y: 0, width: size.width, height: size.height }, backgroundColor);
  fillRect(rgba, size, box, panelColor);

  const stroke = Math.max(1, Math.round(lineWidth));
  const half = Math.floor(stroke / 2);

  for (let col = 0; col <= columns; col++) {
    const x = Math.round(box.x + (col * box.width) / columns) - half;
    fillRect(rgba, size, { x: Math.max(0, x), y: box.y, width: stroke, height: box.height }, lineColor);
  }
  for (let row = 0; row <= rows; row++) {
    const y = Math.round(box.y + (row * box.height) / rows) - half;
    fillRect(rgba, size, { x: box.x, y: Math.max(0, y), width: box.width, height: stroke }, lineColor);
  }

  const windows: Region[] = [];
  for (let row = 0; row < rows; row++) {
    const y0 = Math.round(box.y + (row * box.height) / rows);
    const y1 = Math.round(box.y + ((row + 1) * box.height) / rows);
    for (let col = 0; col < columns; col++) {
      const x0 = Math.round(box.x + (col * box.width) / columns);
      const x1 = Math.round(box.x + ((col + 1) * box.width) / columns);
      windows.push({ x: x0, y: y0, width: Math.max(1, x1 - x0), height: Math.max(1, y1 - y0) });
    }
  }

  return { rgba, size, opening: box, windows, columns, rows };
}
