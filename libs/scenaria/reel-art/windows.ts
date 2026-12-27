import type { Dimensions, Region } from '../contracts/index.ts';
import { reelLimits, type ReelLimits } from './limits.ts';

export type WindowMode = 'single' | 'cells';

export type ReelWindowSettings = {
  mode: WindowMode;
  opening: Region;
  columns: number;
  rows: number;
  gapX: number;
  gapY: number;
  radius: number;
};

export type ReelOverlaySettings = {
  darkness: number;
  softness: number;
  reach: number;
  color?: readonly [number, number, number];
};

type WindowRect = {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
};

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function windowRects(settings: ReelWindowSettings): WindowRect[] {
  const { mode, opening, columns, rows, gapX, gapY, radius } = settings;
  if (opening.width <= 0 || opening.height <= 0 || columns <= 0 || rows <= 0) return [];
  const gx = Math.max(0, gapX);
  const gy = Math.max(0, gapY);

  if (mode === 'single' || (gx <= 0 && gy <= 0)) {
    const width = Math.max(0, opening.width - gx);
    const height = Math.max(0, opening.height - gy);
    if (width <= 0 || height <= 0) return [];
    return [{
      x: opening.x + (opening.width - width) / 2,
      y: opening.y + (opening.height - height) / 2,
      width,
      height,
      radius,
    }];
  }

  // Touching windows along an axis with zero gap join into one continuous strip.
  const colCount = gx > 0 ? columns : 1;
  const rowCount = gy > 0 ? rows : 1;
  const insetX = gx > 0 ? gx / 2 : 0;
  const insetY = gy > 0 ? gy / 2 : 0;
  const rects: WindowRect[] = [];
  for (let row = 0; row < rowCount; row++) {
    const y0 = opening.y + (row * opening.height) / rowCount + insetY;
    const y1 = opening.y + ((row + 1) * opening.height) / rowCount - insetY;
    const height = y1 - y0;
    if (height <= 0) continue;
    for (let col = 0; col < colCount; col++) {
      const x0 = opening.x + (col * opening.width) / colCount + insetX;
      const x1 = opening.x + ((col + 1) * opening.width) / colCount - insetX;
      const width = x1 - x0;
      if (width <= 0) continue;
      rects.push({ x: x0, y: y0, width, height, radius });
    }
  }
  return rects;
}

function roundedRectSdf(px: number, py: number, rect: WindowRect): number {
  const cr = Math.max(0, Math.min(rect.radius, rect.width / 2, rect.height / 2));
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const dx = Math.abs(px - cx) - (rect.width / 2 - cr);
  const dy = Math.abs(py - cy) - (rect.height / 2 - cr);
  const qx = Math.max(dx, 0);
  const qy = Math.max(dy, 0);
  return Math.hypot(qx, qy) + Math.min(Math.max(dx, dy), 0) - cr;
}

function sampleWindows(px: number, py: number, rects: readonly WindowRect[]) {
  let bestSd = Infinity;
  let bestCoverage = 0;
  for (const rect of rects) {
    const sd = roundedRectSdf(px, py, rect);
    if (sd < bestSd) bestSd = sd;
    const scale = Math.min(1, rect.width) * Math.min(1, rect.height);
    const cov = clamp(0.5 - sd, 0, 1) * scale;
    if (cov > bestCoverage) bestCoverage = cov;
  }
  return { sd: bestSd, coverage: bestCoverage };
}

/**
 * Draw a grayscale reel mask (`width * height` bytes, 0..255) from window settings.
 * Shares the exact rounded-rectangle SDF with `drawReelOverlay`.
 */
export function drawReelMask(settings: ReelWindowSettings, size: Dimensions): Uint8Array {
  const mask = new Uint8Array(size.width * size.height);
  const rects = windowRects(settings);
  if (!rects.length) return mask;

  const { opening } = settings;
  const x0 = Math.max(0, Math.floor(opening.x) - 1);
  const y0 = Math.max(0, Math.floor(opening.y) - 1);
  const x1 = Math.min(size.width, Math.ceil(opening.x + opening.width) + 1);
  const y1 = Math.min(size.height, Math.ceil(opening.y + opening.height) + 1);

  for (let y = y0; y < y1; y++) {
    const py = y + 0.5;
    for (let x = x0; x < x1; x++) {
      const { coverage } = sampleWindows(x + 0.5, py, rects);
      if (coverage > 0) mask[y * size.width + x] = Math.round(coverage * 255);
    }
  }
  return mask;
}

/** Convert a single-channel 0..255 mask into a solid gray RGBA image accepted by `composite`. */
export function maskToRgba(mask: Uint8Array): Uint8Array {
  const rgba = new Uint8Array(mask.length * 4);
  for (let i = 0; i < mask.length; i++) {
    const v = mask[i]!;
    const p = i * 4;
    rgba[p] = v;
    rgba[p + 1] = v;
    rgba[p + 2] = v;
    rgba[p + 3] = 255;
  }
  return rgba;
}

/**
 * Draw the dark soft inner-edge overlay (`width * height * 4` RGBA bytes)
 * from the same window settings as `drawReelMask`.
 */
export function drawReelOverlay(
  settings: ReelWindowSettings,
  size: Dimensions,
  overlay: ReelOverlaySettings,
): Uint8Array {
  const rgba = new Uint8Array(size.width * size.height * 4);
  const darkness = clamp(overlay.darkness, 0, 1);
  const softness = clamp(overlay.softness, 0, 1);
  const reach = Math.max(0, overlay.reach);
  if (darkness <= 0 || reach <= 0) return rgba;

  const rects = windowRects(settings);
  if (!rects.length) return rgba;

  const color = overlay.color ?? [0, 0, 0];
  const { opening } = settings;
  const x0 = Math.max(0, Math.floor(opening.x) - 1);
  const y0 = Math.max(0, Math.floor(opening.y) - 1);
  const x1 = Math.min(size.width, Math.ceil(opening.x + opening.width) + 1);
  const y1 = Math.min(size.height, Math.ceil(opening.y + opening.height) + 1);

  const solidWidth = (1 - softness) * reach;
  const fadeWidth = softness * reach;

  for (let y = y0; y < y1; y++) {
    const py = y + 0.5;
    for (let x = x0; x < x1; x++) {
      const { sd, coverage } = sampleWindows(x + 0.5, py, rects);
      if (coverage <= 0) continue;

      const inward = Math.max(0, -sd);
      if (inward >= reach) continue;

      let falloff: number;
      if (inward <= solidWidth || fadeWidth <= 0) {
        falloff = 1;
      } else {
        const u = clamp((inward - solidWidth) / fadeWidth, 0, 1);
        falloff = 1 - u * u * (3 - 2 * u);
      }
      const alpha = Math.round(coverage * darkness * falloff * 255);
      if (alpha <= 0) continue;

      const p = (y * size.width + x) * 4;
      rgba[p] = color[0];
      rgba[p + 1] = color[1];
      rgba[p + 2] = color[2];
      rgba[p + 3] = alpha;
    }
  }
  return rgba;
}

export type MeasuredWindows = {
  measured: boolean;
  settings: ReelWindowSettings;
  fallbackReason?: string;
};

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function lumaAt(rgba: Uint8Array, width: number, x: number, y: number): number {
  const p = (y * width + x) * 4;
  return 0.299 * rgba[p]! + 0.587 * rgba[p + 1]! + 0.114 * rgba[p + 2]!;
}

/**
 * Measure bounded divider thicknesses around expected grid lines.
 * A valid divider must have open pixels on both sides inside the search window.
 */
function measureBoundedDividers(
  count: number,
  span: number,
  origin: number,
  isBarAt: (pos: number) => boolean,
  limits: ReelLimits,
): number[] | undefined {
  if (count <= 1) return [];
  const cell = span / count;
  const halfSearch = Math.max(2, Math.floor(cell * limits.dividerSearchFraction));
  const widths: number[] = [];

  for (let i = 1; i < count; i++) {
    const center = Math.round(origin + i * cell);
    const start = center - halfSearch;
    const end = center + halfSearch;

    // Find the bar run closest to `center` and verify it is bounded by open pixels on both sides.
    let bestRun = 0;
    let bestStart = -1;
    let bestEnd = -1;
    let runStart = -1;
    for (let pos = start; pos <= end; pos++) {
      if (isBarAt(pos)) {
        if (runStart < 0) runStart = pos;
      } else if (runStart >= 0) {
        const len = pos - runStart;
        if (len > bestRun) {
          bestRun = len;
          bestStart = runStart;
          bestEnd = pos - 1;
        }
        runStart = -1;
      }
    }
    if (runStart >= 0) {
      const len = end + 1 - runStart;
      if (len > bestRun) {
        bestRun = len;
        bestStart = runStart;
        bestEnd = end;
      }
    }

    // Must have open pixels strictly before bestStart and strictly after bestEnd.
    if (bestRun <= 0 || bestStart <= start || bestEnd >= end) return undefined;
    widths.push(bestRun);
  }
  return widths;
}

function consistentWidths(widths: number[], limits: ReelLimits): boolean {
  if (widths.length <= 1) return true;
  const med = median(widths);
  const spread = Math.max(...widths) - Math.min(...widths);
  return spread <= Math.max(limits.minDividerSpreadPx, med * limits.maxDividerSpreadFraction);
}

/**
 * Measure window geometry from a frame image, enforcing even rows and columns.
 * Falls back to starting single-opening values when a measurement makes no sense
 * (such as gradients, stray pixels, indistinguishable bars, or bars leaving too little room).
 */
export function measureWindows({
  rgba,
  size,
  opening,
  columns,
  rows,
  radius = reelLimits.defaultCornerRadius,
  limits = reelLimits,
}: {
  rgba: Uint8Array;
  size: Dimensions;
  opening: Region;
  columns: number;
  rows: number;
  radius?: number;
  limits?: ReelLimits;
}): MeasuredWindows {
  const fallback = (reason: string): MeasuredWindows => ({
    measured: false,
    fallbackReason: reason,
    settings: {
      mode: 'single',
      opening,
      columns,
      rows,
      gapX: 0,
      gapY: 0,
      radius,
    },
  });

  if (rgba.length !== size.width * size.height * 4) {
    return fallback('Image size does not match dimensions');
  }
  if (opening.width <= columns || opening.height <= rows) {
    return fallback('Opening is too small for the grid');
  }

  const xStart = Math.max(0, opening.x);
  const yStart = Math.max(0, opening.y);
  const xEnd = Math.min(size.width, opening.x + opening.width);
  const yEnd = Math.min(size.height, opening.y + opening.height);
  const totalPixels = (xEnd - xStart) * (yEnd - yStart);
  if (totalPixels <= 0) return fallback('Opening lies outside the image');

  let transparentCount = 0;
  let opaqueCount = 0;
  for (let y = yStart; y < yEnd; y++) {
    for (let x = xStart; x < xEnd; x++) {
      if (rgba[(y * size.width + x) * 4 + 3]! < 128) transparentCount++;
      else opaqueCount++;
    }
  }

  let isBar: (x: number, y: number) => boolean;
  const transparentShare = transparentCount / totalPixels;
  const opaqueShare = opaqueCount / totalPixels;

  if (transparentShare >= limits.minAlphaMixShare && opaqueShare >= limits.minAlphaMixShare) {
    isBar = (x, y) => rgba[(y * size.width + x) * 4 + 3]! >= 128;
  } else if (transparentShare >= 1 - limits.minAlphaMixShare) {
    return {
      measured: true,
      settings: { mode: 'single', opening, columns, rows, gapX: 0, gapY: 0, radius },
    };
  } else {
    // Opaque image: compare cell-center luminance against expected divider-line luminance.
    const cellLumas: number[] = [];
    for (let row = 0; row < rows; row++) {
      const cy = Math.round(opening.y + ((row + 0.5) * opening.height) / rows);
      for (let col = 0; col < columns; col++) {
        const cx = Math.round(opening.x + ((col + 0.5) * opening.width) / columns);
        if (cx >= xStart && cx < xEnd && cy >= yStart && cy < yEnd) {
          cellLumas.push(lumaAt(rgba, size.width, cx, cy));
        }
      }
    }
    const divLumas: number[] = [];
    for (let col = 1; col < columns; col++) {
      const dx = Math.round(opening.x + (col * opening.width) / columns);
      for (let row = 0; row < rows; row++) {
        const cy = Math.round(opening.y + ((row + 0.5) * opening.height) / rows);
        if (dx >= xStart && dx < xEnd && cy >= yStart && cy < yEnd) {
          divLumas.push(lumaAt(rgba, size.width, dx, cy));
        }
      }
    }
    for (let row = 1; row < rows; row++) {
      const dy = Math.round(opening.y + (row * opening.height) / rows);
      for (let col = 0; col < columns; col++) {
        const cx = Math.round(opening.x + ((col + 0.5) * opening.width) / columns);
        if (cx >= xStart && cx < xEnd && dy >= yStart && dy < yEnd) {
          divLumas.push(lumaAt(rgba, size.width, cx, dy));
        }
      }
    }
    if (!cellLumas.length || !divLumas.length) {
      return fallback('Not enough samples to distinguish bars from openings');
    }
    const cellMed = median(cellLumas);
    const divMed = median(divLumas);
    if (Math.abs(divMed - cellMed) < limits.minLumaContrast) {
      return fallback('Bars are indistinguishable from openings');
    }
    isBar = (x, y) => {
      const lum = lumaAt(rgba, size.width, x, y);
      return Math.abs(lum - divMed) < Math.abs(lum - cellMed);
    };
  }

  const colBars = measureBoundedDividers(columns, opening.width, opening.x, (x) => {
    if (x < xStart || x >= xEnd) return false;
    let barCount = 0;
    let samples = 0;
    for (let y = yStart; y < yEnd; y += Math.max(1, Math.floor(opening.height / 24))) {
      samples++;
      if (isBar(x, y)) barCount++;
    }
    return samples > 0 && barCount > samples * limits.dividerBarSampleShare;
  }, limits);

  const rowBars = measureBoundedDividers(rows, opening.height, opening.y, (y) => {
    if (y < yStart || y >= yEnd) return false;
    let barCount = 0;
    let samples = 0;
    for (let x = xStart; x < xEnd; x += Math.max(1, Math.floor(opening.width / 24))) {
      samples++;
      if (isBar(x, y)) barCount++;
    }
    return samples > 0 && barCount > samples * limits.dividerBarSampleShare;
  }, limits);

  if (colBars === undefined && rowBars === undefined) {
    return fallback('No consistent bounded bars found');
  }
  if (colBars && !consistentWidths(colBars, limits)) {
    return fallback('Column bar widths are inconsistent');
  }
  if (rowBars && !consistentWidths(rowBars, limits)) {
    return fallback('Row bar heights are inconsistent');
  }

  const cellW = opening.width / columns;
  const cellH = opening.height / rows;
  const rawGapX = colBars?.length ? median(colBars) : 0;
  const rawGapY = rowBars?.length ? median(rowBars) : 0;

  if ((cellW - rawGapX) / cellW < limits.minWindowCellShare || (cellH - rawGapY) / cellH < limits.minWindowCellShare) {
    return fallback('Measured bars leave too little room for windows');
  }

  if (rawGapX === 0 && rawGapY === 0) {
    return {
      measured: true,
      settings: { mode: 'single', opening, columns, rows, gapX: 0, gapY: 0, radius },
    };
  }

  return {
    measured: true,
    settings: {
      mode: 'cells',
      opening,
      columns,
      rows,
      gapX: Math.round(rawGapX),
      gapY: Math.round(rawGapY),
      radius,
    },
  };
}
