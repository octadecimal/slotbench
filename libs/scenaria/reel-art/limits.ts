import type { Dimensions } from '../contracts/index.ts';

/**
 * All reel sizing, opening, window, measurement, and screen limits from the
 * whole-game plan gathered in one setting object.
 */
export const reelLimits = {
  minOpeningHeightShare: 0.58,
  minOpeningColumnWidthShare: 0.11,
  maxMinOpeningWidthShare: 0.55,
  defaultOpeningWidthShare: 0.60,
  defaultOpeningHeightShare: 0.66,
  uprightWidthShare: 0.92,
  minWindowWidthShare: 0.80,
  minWindowHeightShare: 0.75,
  phoneWidth: 390,
  maxDesktopScreen: { width: 2560, height: 1440 },
  referenceDesktopScreen: { width: 1920, height: 1080 },
  maxPhoneWidth: 1290,
  defaultSymbolShare: 0.90,
  defaultCornerRadius: 8,
  landscapeConcept: { width: 1152, height: 672 },
  uprightConcept: { width: 672, height: 1152 },
  landscapeMargin: { width: 1536, height: 864 },
  uprightMargin: { width: 896, height: 1536 },
  dividerSearchFraction: 0.35,
  dividerBarSampleShare: 0.5,
  minLumaContrast: 24,
  minWindowCellShare: 0.2,
  minAlphaMixShare: 0.02,
  maxDividerSpreadFraction: 0.5,
  minDividerSpreadPx: 4,
} as const;

export type ReelLimits = typeof reelLimits;

/** Starting minimum opening dimensions for a concept of `size` and `columns`. */
export function minOpeningSize(size: Dimensions, columns: number, limits: ReelLimits = reelLimits): Dimensions {
  const isUpright = size.height > size.width;
  if (isUpright) {
    return {
      width: Math.ceil(size.width * limits.uprightWidthShare),
      height: 1,
    };
  }
  const widthShare = Math.min(limits.maxMinOpeningWidthShare, columns * limits.minOpeningColumnWidthShare);
  return {
    width: Math.ceil(size.width * widthShare),
    height: Math.ceil(size.height * limits.minOpeningHeightShare),
  };
}
