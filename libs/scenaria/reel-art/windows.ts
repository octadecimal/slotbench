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
  if (mode === 'single') {
    const width = Math.max(0, opening.width - Math.max(0, gapX));
    const height = Math.max(0, opening.height - Math.max(0, gapY));
    if (width <= 0 || height <= 0) return [];
    return [{
      x: opening.x + (opening.width - width) / 2,
      y: opening.y + (opening.height - height) / 2,
      width,
      height,
      radius,
    }];
  }
  const insetX = Math.max(0, gapX) / 2;
  const insetY = Math.max(0, gapY) / 2;
  const rects: WindowRect[] = [];
  for (let row = 0; row < rows; row++) {
    const y0 = opening.y + (row * opening.height) / rows + insetY;
    const y1 = opening.y + ((row + 1) * opening.height) / rows - insetY;
    const height = y1 - y0;
    if (height <= 0) continue;
    for (let col = 0; col < columns; col++) {
      const x0 = opening.x + (col * opening.width) / columns + insetX;
      const x1 = opening.x + ((col + 1) * opening.width) / columns - insetX;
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

function minWindowDistance(px: number, py: number, rects: readonly WindowRect[]): number {
  let best = Infinity;
  for (const rect of rects) {
    const sd = roundedRectSdf(px, py, rect);
    if (sd < best) best = sd;
  }
  return best;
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
      const sd = minWindowDistance(x + 0.5, py, rects);
      const coverage = clamp(0.5 - sd, 0, 1);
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

  for (let y = y0; y < y1; y++) {
    const py = y + 0.5;
    for (let x = x0; x < x1; x++) {
      const sd = minWindowDistance(x + 0.5, py, rects);
      const coverage = clamp(0.5 - sd, 0, 1);
      if (coverage <= 0) continue;

      const inward = Math.max(0, -sd);
      if (inward >= reach) continue;

      const t = inward / reach;
      let falloff: number;
      if (softness <= 0) {
        falloff = 1;
      } else {
        const linear = 1 - t;
        const smooth = linear * linear * (3 - 2 * linear);
        falloff = linear * (1 - softness) + Math.pow(smooth, 1 + softness) * softness;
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

function measureDividerThickness(
  count: number,
  span: number,
  origin: number,
  isBarAt: (pos: number) => boolean,
): number[] {
  const cell = span / count;
  const halfSearch = Math.max(1, Math.floor(cell * 0.35));
  const widths: number[] = [];
  for (let i = 1; i < count; i++) {
    const center = Math.round(origin + i * cell);
    let run = 0;
    let bestRun = 0;
    for (let pos = center - halfSearch; pos <= center + halfSearch; pos++) {
      if (isBarAt(pos)) {
        run++;
        if (run > bestRun) bestRun = run;
      } else {
        run = 0;
      }
    }
    if (bestRun > 0) widths.push(bestRun);
  }
  return widths;
}

/**
 * Measure window geometry from a frame image, enforcing even rows and columns.
 * Falls back to starting single-opening values when a measurement makes no sense
 * (such as an opaque frame where bars are as dark as the openings).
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

  let hasTransparent = false;
  let hasOpaque = false;
  let minLuma = Infinity;
  let maxLuma = -Infinity;
  const xStart = Math.max(0, opening.x);
  const yStart = Math.max(0, opening.y);
  const xEnd = Math.min(size.width, opening.x + opening.width);
  const yEnd = Math.min(size.height, opening.y + opening.height);

  for (let y = yStart; y < yEnd; y++) {
    for (let x = xStart; x < xEnd; x++) {
      const p = (y * size.width + x) * 4;
      const a = rgba[p + 3]!;
      if (a < 128) hasTransparent = true;
      else hasOpaque = true;
      const luma = 0.299 * rgba[p]! + 0.587 * rgba[p + 1]! + 0.114 * rgba[p + 2]!;
      if (luma < minLuma) minLuma = luma;
      if (luma > maxLuma) maxLuma = luma;
    }
  }

  let isBar: (x: number, y: number) => boolean;
  if (hasTransparent && hasOpaque) {
    isBar = (x, y) => rgba[(y * size.width + x) * 4 + 3]! >= 128;
  } else if (hasTransparent && !hasOpaque) {
    return {
      measured: true,
      settings: { mode: 'single', opening, columns, rows, gapX: 0, gapY: 0, radius },
    };
  } else {
    if (maxLuma - minLuma < 24) {
      return fallback('Bars are indistinguishable from openings');
    }
    const threshold = (minLuma + maxLuma) / 2;
    isBar = (x, y) => {
      const p = (y * size.width + x) * 4;
      const luma = 0.299 * rgba[p]! + 0.587 * rgba[p + 1]! + 0.114 * rgba[p + 2]!;
      return luma >= threshold;
    };
  }

  const colBars = measureDividerThickness(columns, opening.width, opening.x, (x) => {
    if (x < xStart || x >= xEnd) return false;
    let barCount = 0;
    let samples = 0;
    for (let y = yStart; y < yEnd; y += Math.max(1, Math.floor(opening.height / 24))) {
      samples++;
      if (isBar(x, y)) barCount++;
    }
    return samples > 0 && barCount > samples * 0.5;
  });

  const rowBars = measureDividerThickness(rows, opening.height, opening.y, (y) => {
    if (y < yStart || y >= yEnd) return false;
    let barCount = 0;
    let samples = 0;
    for (let x = xStart; x < xEnd; x += Math.max(1, Math.floor(opening.width / 24))) {
      samples++;
      if (isBar(x, y)) barCount++;
    }
    return samples > 0 && barCount > samples * 0.5;
  });

  if (!colBars.length && !rowBars.length) {
    return {
      measured: true,
      settings: { mode: 'single', opening, columns, rows, gapX: 0, gapY: 0, radius },
    };
  }

  const cellW = opening.width / columns;
  const cellH = opening.height / rows;
  const gapX = Math.round(clamp(median(colBars), 0, cellW * 0.5));
  const gapY = Math.round(clamp(median(rowBars), 0, cellH * 0.5));

  if ((cellW - gapX) / cellW < 0.2 || (cellH - gapY) / cellH < 0.2) {
    return fallback('Measured bars leave too little room for windows');
  }

  // Ensure limits reference stays valid; open-share warnings are evaluated separately.
  void limits;
  return {
    measured: true,
    settings: {
      mode: 'cells',
      opening,
      columns,
      rows,
      gapX,
      gapY,
      radius,
    },
  };
}
