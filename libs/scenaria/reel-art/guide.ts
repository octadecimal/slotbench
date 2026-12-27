import type { Dimensions, Region } from '../contracts/index.ts';
import { minOpeningSize, reelLimits, type ReelLimits } from './limits.ts';

export type ConceptGuideResult = {
  rgba: Uint8Array;
  size: Dimensions;
  opening: Region;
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

function clampOpening(size: Dimensions, columns: number, requested: Region | undefined, limits: ReelLimits): Region {
  const min = minOpeningSize(size, columns, limits);
  const isUpright = size.height > size.width;
  const defaultWidth = Math.round(
    size.width * (isUpright ? limits.uprightWidthShare : limits.defaultOpeningWidthShare),
  );
  const defaultHeight = Math.round(size.height * limits.defaultOpeningHeightShare);
  const width = Math.min(size.width, Math.max(min.width, requested?.width ?? defaultWidth));
  const height = Math.min(size.height, Math.max(min.height, requested?.height ?? defaultHeight));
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
 * with an opening of at least the starting size.
 */
export function drawConceptGuide({
  size,
  columns,
  rows,
  opening,
  limits = reelLimits,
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
  backgroundColor?: Rgb;
  panelColor?: Rgb;
  lineColor?: Rgb;
  lineWidth?: number;
}): ConceptGuideResult {
  const box = clampOpening(size, columns, opening, limits);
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

  return { rgba, size, opening: box, columns, rows };
}
