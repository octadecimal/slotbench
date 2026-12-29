import type { Dimensions, Region } from '../contracts/index.ts';
import { findForegroundComponents } from './components.ts';

export type BoardPlaceStatus = 'usable' | 'empty' | 'multipart' | 'tile';

export interface BoardPlace {
  readonly index: number;
  readonly row: number;
  readonly column: number;
  readonly cellRegion: Region;
  readonly status: BoardPlaceStatus;
  readonly piece?: {
    readonly region: Region;
    readonly rgba: Uint8Array;
    readonly dimensions: Dimensions;
  };
}

export interface BoardExtraction {
  readonly places: readonly BoardPlace[];
  readonly usableCount: number;
  readonly canLift: boolean;
  readonly reason?: string;
}

/**
 * Extract individual symbol places from an enlarged, background-removed board image.
 * Marks empty, multipart, and tile-with-backing places as unusable.
 */
export function extractBoardPlaces(
  rgba: Uint8Array,
  dimensions: Dimensions,
  grid: { readonly columns: number; readonly rows: number },
  {
    alphaThreshold = 16,
    minCoverage = 0.01,
    tileCoverage = 0.90,
  }: { alphaThreshold?: number; minCoverage?: number; tileCoverage?: number } = {},
): BoardExtraction {
  const { width, height } = dimensions;
  if (rgba.length !== width * height * 4) {
    throw new RangeError('Expected RGBA image matching board dimensions');
  }
  const places: BoardPlace[] = [];
  let usableCount = 0;

  for (let row = 0; row < grid.rows; row++) {
    const y0 = Math.round((row * height) / grid.rows);
    const y1 = Math.round(((row + 1) * height) / grid.rows);
    const cellH = Math.max(1, y1 - y0);

    for (let column = 0; column < grid.columns; column++) {
      const x0 = Math.round((column * width) / grid.columns);
      const x1 = Math.round(((column + 1) * width) / grid.columns);
      const cellW = Math.max(1, x1 - x0);
      const cellRegion: Region = { x: x0, y: y0, width: cellW, height: cellH };

      const cellRgba = new Uint8Array(cellW * cellH * 4);
      let foregroundPixels = 0;
      for (let cy = 0; cy < cellH; cy++) {
        const srcRow = (y0 + cy) * width + x0;
        const dstRow = cy * cellW;
        for (let cx = 0; cx < cellW; cx++) {
          const s = (srcRow + cx) * 4;
          const d = (dstRow + cx) * 4;
          cellRgba[d] = rgba[s]!;
          cellRgba[d + 1] = rgba[s + 1]!;
          cellRgba[d + 2] = rgba[s + 2]!;
          cellRgba[d + 3] = rgba[s + 3]!;
          if (rgba[s + 3]! > alphaThreshold) foregroundPixels++;
        }
      }

      const index = row * grid.columns + column;
      const cellArea = cellW * cellH;
      const coverage = foregroundPixels / cellArea;

      if (coverage < minCoverage) {
        places.push({ index, row, column, cellRegion, status: 'empty' });
        continue;
      }

      if (coverage > tileCoverage) {
        places.push({ index, row, column, cellRegion, status: 'tile' });
        continue;
      }

      const minPixels = Math.max(16, Math.floor(cellArea * 0.002));
      const components = findForegroundComponents(cellRgba, { width: cellW, height: cellH }, { alphaThreshold, minPixels });

      if (components.length === 0) {
        places.push({ index, row, column, cellRegion, status: 'empty' });
        continue;
      }

      const sorted = [...components].sort((a, b) => b.pixelCount - a.pixelCount);
      const largest = sorted[0]!;
      const second = sorted[1];
      if (second && second.pixelCount >= Math.max(32, largest.pixelCount * 0.1)) {
        places.push({ index, row, column, cellRegion, status: 'multipart' });
        continue;
      }

      usableCount++;
      places.push({
        index,
        row,
        column,
        cellRegion,
        status: 'usable',
        piece: {
          region: {
            x: x0 + largest.region.x,
            y: y0 + largest.region.y,
            width: largest.region.width,
            height: largest.region.height,
          },
          rgba: largest.rgba,
          dimensions: largest.region,
        },
      });
    }
  }

  const canLift = usableCount >= 6;
  return {
    places,
    usableCount,
    canLift,
    ...(!canLift && { reason: `Board has ${usableCount} usable places (fewer than 6) and cannot be lifted.` }),
  };
}
