import type { Dimensions } from '../contracts/index.ts';

export type OpeningPreset = 'default' | 'slice3';

/**
 * All reel sizing, opening, window, measurement, and screen limits from the
 * whole-game plan gathered in one setting object.
 */
export const reelLimits = {
  minOpeningHeightShare: 0.49,
  minOpeningColumnWidthShare: 0.092,
  maxMinOpeningWidthShare: 0.46,
  slice3OpeningHeightShare: 0.58,
  slice3OpeningColumnWidthShare: 0.11,
  slice3MaxOpeningWidthShare: 0.55,
  maxGuideInsetPx: 8,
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
  minAlphaMixShare: 0.005,
  maxDividerSpreadFraction: 0.5,
  minDividerSpreadPx: 4,
} as const;

export type ReelLimits = typeof reelLimits;

/** Starting minimum opening dimensions for a concept of `size` and `columns`. */
export function minOpeningSize(
  size: Dimensions,
  columns: number,
  limits: ReelLimits = reelLimits,
  preset: OpeningPreset = 'default',
): Dimensions {
  const isUpright = size.height > size.width;
  if (isUpright) {
    return {
      width: Math.round(size.width * limits.uprightWidthShare),
      height: 1,
    };
  }
  const colShare = preset === 'slice3' ? limits.slice3OpeningColumnWidthShare : limits.minOpeningColumnWidthShare;
  const maxWidthShare = preset === 'slice3' ? limits.slice3MaxOpeningWidthShare : limits.maxMinOpeningWidthShare;
  const heightShare = preset === 'slice3' ? limits.slice3OpeningHeightShare : limits.minOpeningHeightShare;
  const widthShare = Math.min(maxWidthShare, columns * colShare);
  return {
    width: Math.ceil(size.width * widthShare),
    height: Math.ceil(size.height * heightShare),
  };
}
