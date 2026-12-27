import type { Dimensions, Grid, Region } from '../contracts/index.ts';
import { minOpeningSize, reelLimits, type OpeningPreset, type ReelLimits } from './limits.ts';
import type { ReelWindowSettings } from './windows.ts';

export type OpeningMeasurement = {
  widthShare: number;
  heightShare: number;
  minWidth: number;
  minHeight: number;
  tooSmall: boolean;
  maxGuideInset: number;
  tooFarInsideGuide: boolean;
  conceptCell: Dimensions;
  desktop1080Cell: Dimensions;
  phoneCellWidth: number;
  phoneSidewaysCellWidth: number;
};

/** Measure a concept opening against the starting-size thresholds, guide inset limit, and target screens. */
export function measureOpening(
  opening: Region,
  size: Dimensions,
  columns: number,
  rows: number,
  limits: ReelLimits = reelLimits,
  preset: OpeningPreset = 'default',
  guide?: Region,
): OpeningMeasurement {
  const min = minOpeningSize(size, columns, limits, preset);
  const widthShare = opening.width / size.width;
  const heightShare = opening.height / size.height;
  const isUpright = size.height > size.width;
  const maxGuideInset = guide
    ? Math.max(
        0,
        opening.x - guide.x,
        opening.y - guide.y,
        guide.x + guide.width - (opening.x + opening.width),
        guide.y + guide.height - (opening.y + opening.height),
      )
    : 0;
  const tooFarInsideGuide = guide !== undefined && maxGuideInset > limits.maxGuideInsetPx;
  const tooSmall = guide !== undefined
    ? tooFarInsideGuide
    : isUpright
      ? opening.width < min.width
      : opening.width < min.width || opening.height < min.height;

  const scale1080 = Math.min(
    limits.referenceDesktopScreen.width / size.width,
    limits.referenceDesktopScreen.height / size.height,
  );
  const phoneSidewaysWidth = (limits.phoneWidth / size.height) * size.width;
  const phoneSidewaysCellWidth = ((opening.width / size.width) * phoneSidewaysWidth) / columns;
  const phoneCellWidth = isUpright
    ? ((opening.width / size.width) * limits.phoneWidth) / columns
    : phoneSidewaysCellWidth;

  return {
    widthShare,
    heightShare,
    minWidth: min.width,
    minHeight: min.height,
    tooSmall,
    maxGuideInset,
    tooFarInsideGuide,
    conceptCell: {
      width: opening.width / columns,
      height: opening.height / rows,
    },
    desktop1080Cell: {
      width: (opening.width * scale1080) / columns,
      height: (opening.height * scale1080) / rows,
    },
    phoneCellWidth,
    phoneSidewaysCellWidth,
  };
}

export type OpenShareMeasurement = {
  widthShare: number;
  heightShare: number;
  tooNarrow: boolean;
  tooShort: boolean;
  warns: boolean;
  phoneCellWidth: number;
  phoneWindowWidth: number;
  phoneCellHeight: number;
  phoneWindowHeight: number;
};

function shareReport(
  widthShare: number,
  heightShare: number,
  cellW: number,
  cellH: number,
  columns: number,
  limits: ReelLimits,
  size?: Dimensions,
): OpenShareMeasurement {
  const tooNarrow = widthShare < limits.minWindowWidthShare;
  const tooShort = heightShare < limits.minWindowHeightShare;
  const isUpright = size !== undefined && size.height > size.width;
  const phoneCellWidth = isUpright
    ? (((cellW * columns) / size.width) * limits.phoneWidth) / columns
    : (limits.phoneWidth * limits.uprightWidthShare) / columns;
  const phoneCellHeight = cellW > 0 ? phoneCellWidth * (cellH / cellW) : 0;

  return {
    widthShare,
    heightShare,
    tooNarrow,
    tooShort,
    warns: tooNarrow || tooShort,
    phoneCellWidth,
    phoneWindowWidth: phoneCellWidth * widthShare,
    phoneCellHeight,
    phoneWindowHeight: phoneCellHeight * heightShare,
  };
}

/** Measure how open a window is relative to its cell and on a 390 px wide phone. */
export function measureOpenShare(
  settings: ReelWindowSettings,
  size: Dimensions,
  limits: ReelLimits = reelLimits,
): OpenShareMeasurement {
  const { mode, opening, columns, rows, gapX, gapY } = settings;
  const cellW = opening.width / columns;
  const cellH = opening.height / rows;
  if (mode === 'single') {
    const winW = Math.max(0, cellW - Math.max(0, gapX) / 2);
    const winH = Math.max(0, cellH - Math.max(0, gapY) / 2);
    const widthShare = cellW > 0 ? winW / cellW : 0;
    const heightShare = cellH > 0 ? winH / cellH : 0;
    return shareReport(widthShare, heightShare, cellW, cellH, columns, limits, size);
  }
  const winW = Math.max(0, cellW - Math.max(0, gapX));
  const winH = Math.max(0, cellH - Math.max(0, gapY));
  const widthShare = cellW > 0 ? winW / cellW : 0;
  const heightShare = cellH > 0 ? winH / cellH : 0;
  return shareReport(widthShare, heightShare, cellW, cellH, columns, limits, size);
}

export type MaskMeasurement = OpenShareMeasurement & {
  pixels: number;
  coverageShare: number;
};

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Measure an arbitrary (e.g. hand-painted) mask: overall area coverage plus
 * per-cell width/height open shares, warning state, and 390 px phone sizes.
 */
export function measureMask(
  mask: Uint8Array,
  size: Dimensions,
  grid: Pick<Grid, 'opening' | 'columns' | 'rows'>,
  limits: ReelLimits = reelLimits,
): MaskMeasurement {
  if (mask.length !== size.width * size.height) {
    throw new RangeError('Expected one mask value for each pixel');
  }
  const { opening, columns, rows } = grid;
  const x0 = Math.max(0, opening.x);
  const y0 = Math.max(0, opening.y);
  const x1 = Math.min(size.width, opening.x + opening.width);
  const y1 = Math.min(size.height, opening.y + opening.height);
  let total = 0;
  let covered = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      total++;
      covered += mask[y * size.width + x]! / 255;
    }
  }

  let minWidthShare = 1;
  let minHeightShare = 1;
  for (let row = 0; row < rows; row++) {
    const cy0 = Math.max(0, Math.round(opening.y + (row * opening.height) / rows));
    const cy1 = Math.min(size.height, Math.round(opening.y + ((row + 1) * opening.height) / rows));
    for (let col = 0; col < columns; col++) {
      const cx0 = Math.max(0, Math.round(opening.x + (col * opening.width) / columns));
      const cx1 = Math.min(size.width, Math.round(opening.x + ((col + 1) * opening.width) / columns));
      const cw = cx1 - cx0;
      const ch = cy1 - cy0;
      if (cw <= 0 || ch <= 0) {
        minWidthShare = 0;
        minHeightShare = 0;
        continue;
      }
      const rowShares: number[] = [];
      for (let y = cy0; y < cy1; y++) {
        let open = 0;
        for (let x = cx0; x < cx1; x++) {
          if (mask[y * size.width + x]! >= 128) open++;
        }
        if (open > 0) rowShares.push(open / cw);
      }
      const colShares: number[] = [];
      for (let x = cx0; x < cx1; x++) {
        let open = 0;
        for (let y = cy0; y < cy1; y++) {
          if (mask[y * size.width + x]! >= 128) open++;
        }
        if (open > 0) colShares.push(open / ch);
      }
      minWidthShare = Math.min(minWidthShare, median(rowShares));
      minHeightShare = Math.min(minHeightShare, median(colShares));
    }
  }

  const report = shareReport(
    minWidthShare,
    minHeightShare,
    opening.width / columns,
    opening.height / rows,
    columns,
    limits,
    size,
  );
  return {
    ...report,
    pixels: total,
    coverageShare: total > 0 ? covered / total : 0,
  };
}

export type SymbolSizeReport = {
  at1920x1080: Dimensions;
  at2560x1440: Dimensions;
  atPhone1290: number;
  symbolSize: number;
};

/**
 * Compute the cell sizes at 1920×1080, 2560×1440, and 1290 px upright phone,
 * and the smallest symbol size (90% of the largest constraining cell dimension).
 */
export function smallestSymbolSize(
  { columns, rows }: Pick<Grid, 'columns' | 'rows'>,
  limits: ReelLimits = reelLimits,
): SymbolSizeReport {
  const safe1080Scale = Math.min(
    limits.referenceDesktopScreen.width / limits.landscapeConcept.width,
    limits.referenceDesktopScreen.height / limits.landscapeConcept.height,
  );
  const safe1440Scale = Math.min(
    limits.maxDesktopScreen.width / limits.landscapeConcept.width,
    limits.maxDesktopScreen.height / limits.landscapeConcept.height,
  );

  const at1920x1080: Dimensions = {
    width: (limits.landscapeConcept.width * safe1080Scale * limits.defaultOpeningWidthShare) / columns,
    height: (limits.landscapeConcept.height * safe1080Scale * limits.defaultOpeningHeightShare) / rows,
  };
  const at2560x1440: Dimensions = {
    width: (limits.landscapeConcept.width * safe1440Scale * limits.defaultOpeningWidthShare) / columns,
    height: (limits.landscapeConcept.height * safe1440Scale * limits.defaultOpeningHeightShare) / rows,
  };
  const atPhone1290 = (limits.maxPhoneWidth * limits.uprightWidthShare) / columns;

  const desktopCell = Math.min(at2560x1440.width, at2560x1440.height);
  const symbolSize = Math.round(Math.max(desktopCell, atPhone1290) * limits.defaultSymbolShare);

  return { at1920x1080, at2560x1440, atPhone1290, symbolSize };
}
