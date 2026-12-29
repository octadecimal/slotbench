import sharp from 'sharp';
import type { Dimensions, Region } from '../contracts/index.ts';
import { reelLimits } from '../reel-art/limits.ts';
import { drawSymbolShadow, type SymbolShadowSettings } from '../reel-art/shadow.ts';
import { findForegroundComponents } from './components.ts';

export interface SheetPiece {
  readonly index: number;
  readonly region: Region;
  readonly rgba: Uint8Array;
  readonly dimensions: Dimensions;
  readonly touchesEdge: boolean;
  readonly pixelCount: number;
}

export interface SheetSeparation {
  readonly pieces: readonly SheetPiece[];
  readonly countStatus: 'ok' | 'fewer_than_six' | 'more_than_six';
  readonly warning?: string;
}

/**
 * Separate a background-removed 6-symbol sheet into individual pieces.
 * Interior holes stay transparent. Pieces are ordered top-to-bottom, left-to-right.
 */
export function separateSheetSymbols(
  rgba: Uint8Array,
  dimensions: Dimensions,
  options?: { alphaThreshold?: number; minPixels?: number },
): SheetSeparation {
  const components = findForegroundComponents(rgba, dimensions, options);
  const rowHeight = Math.max(1, Math.floor(dimensions.height / 2));
  const sorted = [...components].sort((a, b) => {
    const rowA = Math.floor((a.region.y + a.region.height / 2) / rowHeight);
    const rowB = Math.floor((b.region.y + b.region.height / 2) / rowHeight);
    if (rowA !== rowB) return rowA - rowB;
    return a.region.x - b.region.x;
  });

  const pieces: SheetPiece[] = sorted.map((comp, index) => ({
    index,
    region: comp.region,
    rgba: comp.rgba,
    dimensions: { width: comp.region.width, height: comp.region.height },
    touchesEdge: comp.touchesEdge,
    pixelCount: comp.pixelCount,
  }));

  const count = pieces.length;
  if (count < 6) {
    return {
      pieces,
      countStatus: 'fewer_than_six',
      warning: `Found ${count} ${count === 1 ? 'piece' : 'pieces'} instead of 6; a symbol may be missing or two symbols may be touching.`,
    };
  }
  if (count > 6) {
    return {
      pieces,
      countStatus: 'more_than_six',
      warning: `Found ${count} pieces instead of 6; a symbol may be split or repeated.`,
    };
  }
  return { pieces, countStatus: 'ok' };
}

/**
 * Uniformly scale a symbol to fit inside a cell (up to `maxShare` of cell width and height)
 * without cropping any part of it.
 */
export async function fitSymbolToCell(
  rgba: Uint8Array,
  dimensions: Dimensions,
  cell: Dimensions,
  maxShare = reelLimits.defaultSymbolShare,
): Promise<{ rgba: Uint8Array; dimensions: Dimensions }> {
  const maxWidth = Math.max(1, Math.floor(cell.width * maxShare));
  const maxHeight = Math.max(1, Math.floor(cell.height * maxShare));
  const scale = Math.min(1, maxWidth / dimensions.width, maxHeight / dimensions.height);
  const targetWidth = Math.max(1, Math.round(dimensions.width * scale));
  const targetHeight = Math.max(1, Math.round(dimensions.height * scale));
  if (targetWidth === dimensions.width && targetHeight === dimensions.height) {
    return { rgba: new Uint8Array(rgba), dimensions };
  }
  const { data, info } = await sharp(rgba, { raw: { ...dimensions, channels: 4 } })
    .resize(targetWidth, targetHeight, { fit: 'inside' })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    rgba: new Uint8Array(data),
    dimensions: { width: info.width, height: info.height },
  };
}

/** Draw the symbol's own soft shadow at the symbol's exact dimensions. */
export function createSymbolShadow(
  rgba: Uint8Array,
  dimensions: Dimensions,
  settings?: SymbolShadowSettings,
): Uint8Array {
  return drawSymbolShadow(rgba, dimensions, settings);
}
