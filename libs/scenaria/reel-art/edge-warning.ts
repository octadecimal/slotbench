import type { Dimensions } from '../contracts/index.ts';
import { acceptPaintedOpening } from './opening-acceptance.ts';
import { removeDetachedOpening } from './opening-components.ts';
import { paintedOpening, type PaintedOpening } from './painted-opening.ts';

export type EdgeSide = 'left' | 'right' | 'top' | 'bottom';

export type SideCount = {
  samples: number;
  movedInBy3: number;
  warns: boolean;
};

export type EdgeAssessment =
  | { kind: 'ok'; result: PaintedOpening; sides: Readonly<Record<EdgeSide, SideCount>> }
  | { kind: 'warn'; warnedSides: readonly EdgeSide[]; result: PaintedOpening; sides: Readonly<Record<EdgeSide, SideCount>> }
  | { kind: 'uncertain' };

/** Runs the Slice 2d painted-opening finder without modifying any scene or layer. */
export function findPaintedOpening(bare: Uint8Array, given: Uint8Array, size: Dimensions, columns: number): PaintedOpening {
  const raw = paintedOpening(bare, given, size, columns);
  return acceptPaintedOpening(removeDetachedOpening(raw, size, columns), given, size, columns);
}

/**
 * Measures inward edge movement against `README.md` ("The measure"), scaled from 1152 x 672:
 * - Left/right: rows 230..429 (scaled)
 * - Top/bottom: columns 350..799 (scaled), excluding divider columns (<= 200 scaled reel pixels in either mask)
 * - Side warns when > 5% of its samples moved inward by >= 3 pixels (scaled).
 */
export function measureEdgeWarning(given: Uint8Array, found: Uint8Array, size: Dimensions): {
  sides: Record<EdgeSide, SideCount>;
  warnedSides: EdgeSide[];
} {
  const { width, height } = size;
  const scaleX = width / 1152;
  const scaleY = height / 672;
  const yStart = Math.max(0, Math.round(230 * scaleY));
  const yEnd = Math.min(height - 1, Math.round(430 * scaleY) - 1);
  const xStart = Math.max(0, Math.round(350 * scaleX));
  const xEnd = Math.min(width - 1, Math.round(800 * scaleX) - 1);
  const dividerMax = 200 * scaleY;
  const thresholdX = 3 * scaleX;
  const thresholdY = 3 * scaleY;

  let leftSamples = 0, leftMoved = 0, rightSamples = 0, rightMoved = 0;
  for (let y = yStart; y <= yEnd; y++) {
    const row = y * width;
    let gx0 = -1, fx0 = -1, gx1 = -1, fx1 = -1;
    for (let x = 0; x < width; x++) {
      if (gx0 < 0 && given[row + x]! > 127) gx0 = x;
      if (fx0 < 0 && found[row + x]! > 127) fx0 = x;
      if (gx0 >= 0 && fx0 >= 0) break;
    }
    for (let x = width - 1; x >= 0; x--) {
      if (gx1 < 0 && given[row + x]! > 127) gx1 = x;
      if (fx1 < 0 && found[row + x]! > 127) fx1 = x;
      if (gx1 >= 0 && fx1 >= 0) break;
    }
    if (gx0 >= 0 && fx0 >= 0) {
      leftSamples++;
      if (fx0 - gx0 >= thresholdX) leftMoved++;
    }
    if (gx1 >= 0 && fx1 >= 0) {
      rightSamples++;
      if (gx1 - fx1 >= thresholdX) rightMoved++;
    }
  }

  let topSamples = 0, topMoved = 0, bottomSamples = 0, bottomMoved = 0;
  for (let x = xStart; x <= xEnd; x++) {
    let gy0 = -1, fy0 = -1, gy1 = -1, fy1 = -1;
    for (let y = 0; y < height; y++) {
      const i = y * width + x;
      if (given[i]! > 127) {
        if (gy0 < 0) gy0 = y;
        gy1 = y;
      }
      if (found[i]! > 127) {
        if (fy0 < 0) fy0 = y;
        fy1 = y;
      }
    }
    if (gy0 < 0 || fy0 < 0 || gy1 - gy0 + 1 <= dividerMax || fy1 - fy0 + 1 <= dividerMax) continue;
    topSamples++;
    if (fy0 - gy0 >= thresholdY) topMoved++;
    bottomSamples++;
    if (gy1 - fy1 >= thresholdY) bottomMoved++;
  }

  const sides: Record<EdgeSide, SideCount> = {
    left: { samples: leftSamples, movedInBy3: leftMoved, warns: leftSamples > 0 && leftMoved > 0.05 * leftSamples },
    top: { samples: topSamples, movedInBy3: topMoved, warns: topSamples > 0 && topMoved > 0.05 * topSamples },
    right: { samples: rightSamples, movedInBy3: rightMoved, warns: rightSamples > 0 && rightMoved > 0.05 * rightSamples },
    bottom: { samples: bottomSamples, movedInBy3: bottomMoved, warns: bottomSamples > 0 && bottomMoved > 0.05 * bottomSamples },
  };
  const warnedSides = (['left', 'top', 'right', 'bottom'] as const).filter(side => sides[side].warns);
  return { sides, warnedSides };
}

/** Checks whether the painted-opening finder warns on any side or gives up. */
export function assessReelEdge(bare: Uint8Array, given: Uint8Array, size: Dimensions, columns: number): EdgeAssessment {
  const result = findPaintedOpening(bare, given, size, columns);
  if (result.uncertain) return { kind: 'uncertain' };
  const { sides, warnedSides } = measureEdgeWarning(given, result.mask, size);
  return warnedSides.length ? { kind: 'warn', warnedSides, result, sides } : { kind: 'ok', result, sides };
}

const sidePhrase: Readonly<Record<EdgeSide, string>> = {
  left: 'on the left',
  right: 'on the right',
  top: 'at the top',
  bottom: 'at the bottom',
};

/** Formats the Chat warning for an assessed reel edge, or undefined when the edge is clean. */
export function edgeWarningText(assessment: EdgeAssessment, splitAgain: boolean): string | undefined {
  if (assessment.kind === 'ok') return undefined;
  if (assessment.kind === 'uncertain') {
    return 'Scenaria couldn’t check the reels’ edge. Look at all four sides, and correct the reel area by hand if needed.';
  }
  const phrases = assessment.warnedSides.map(side => sidePhrase[side]);
  const joined = phrases.length === 1
    ? phrases[0]!
    : `${phrases.slice(0, -1).join(', ')} and ${phrases.at(-1)!}`;
  return splitAgain
    ? `Symbols may cover the frame’s inner edge, most clearly ${joined}. Look at all four sides. Apply this split first, then select Runtime reels to try a tighter edge.`
    : `Symbols may cover the frame’s inner edge, most clearly ${joined}. Look at all four sides. Select Runtime reels to try a tighter edge.`;
}
