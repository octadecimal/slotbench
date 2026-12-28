import { parts } from '../concept-layers/assembly.ts';
import type { Dimensions } from '../contracts/index.ts';
import { acceptPaintedOpening } from './opening-acceptance.ts';
import { removeDetachedOpening } from './opening-components.ts';
import { paintedOpening, type PaintedOpening } from './painted-opening.ts';

export type EdgeSide = 'left' | 'right' | 'top' | 'bottom';

export type EdgeAssessment =
  | { kind: 'ok'; result: PaintedOpening }
  | { kind: 'warn'; sides: readonly EdgeSide[]; result: PaintedOpening }
  | { kind: 'uncertain' };

/** Runs the Slice 2d painted-opening finder without modifying any scene or layer. */
export function findPaintedOpening(bare: Uint8Array, given: Uint8Array, size: Dimensions, columns: number): PaintedOpening {
  const raw = paintedOpening(bare, given, size, columns);
  return acceptPaintedOpening(removeDetachedOpening(raw, size, columns), given, size, columns);
}

/**
 * Checks whether the painted-opening finder would move any side inward by at least 3 pixels
 * (scaled from 1152 x 672) along more than 5% of that side's middle span, or gives up.
 */
export function assessReelEdge(bare: Uint8Array, given: Uint8Array, size: Dimensions, columns: number): EdgeAssessment {
  const result = findPaintedOpening(bare, given, size, columns);
  if (result.uncertain) return { kind: 'uncertain' };

  const { width, height } = size;
  let left = width, right = -1, top = height, bottom = -1, area = 0;
  for (let i = 0; i < given.length; i++) {
    if (given[i]! < 128) continue;
    const x = i % width, y = Math.floor(i / width);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
    area++;
  }
  if (right < left || bottom < top) return { kind: 'uncertain' };

  const found = result.mask;
  const span = right - left + 1, tall = bottom - top + 1;
  const padX = Math.floor(span * 0.1), padY = Math.floor(tall * 0.1);
  const x0 = left + padX, x1 = right - padX;
  const y0 = top + padY, y1 = bottom - padY;
  const thresholdX = 3 * width / 1152;
  const thresholdY = 3 * height / 672;

  // Exclude columns in divider gaps between distinct strips so painted dividers do not trigger top/bottom warnings.
  const dividerColumns = new Set<number>();
  if (columns > 1) {
    const open = found.map(value => Number(value >= 128));
    const { labels, sizes } = parts(open, size);
    const strips = sizes
      .map((pixels, label) => ({ pixels, label, left: width }))
      .filter(({ pixels, label }) => label > 0 && pixels >= area / (3 * columns));
    if (strips.length === columns) {
      const byLabel = new Map(strips.map(strip => [strip.label, strip]));
      for (let i = 0; i < labels.length; i++) {
        const strip = byLabel.get(labels[i]!);
        if (strip) strip.left = Math.min(strip.left, i % width);
      }
      strips.sort((a, b) => a.left - b.left);
      const order = new Map(strips.map(({ label }, column) => [label, column]));
      const first = new Int32Array(columns), last = new Int32Array(columns);
      const dividerWidth = span / (4 * columns);
      const gapHits = new Int32Array(width);
      for (let y = top; y <= bottom; y++) {
        const row = y * width;
        first.fill(width);
        last.fill(-1);
        for (let x = left; x <= right; x++) {
          const column = order.get(labels[row + x]!);
          if (column === undefined) continue;
          first[column] = Math.min(first[column]!, x);
          last[column] = x;
        }
        for (let column = 1; column < columns; column++) {
          const start = last[column - 1]! + 1, end = first[column]!;
          if (start > 0 && end < width && end - start <= dividerWidth) {
            for (let x = start; x < end; x++) gapHits[x] = (gapHits[x] ?? 0) + 1;
          }
        }
      }
      for (let x = x0; x <= x1; x++) {
        if ((gapHits[x] ?? 0) > tall * 0.25) dividerColumns.add(x);
      }
    }
  }

  const sides: EdgeSide[] = [];

  if (y1 >= y0) {
    let leftSamples = 0, leftMoved = 0, rightSamples = 0, rightMoved = 0;
    for (let y = y0; y <= y1; y++) {
      const row = y * width;
      let gx0 = -1, fx0 = -1, gx1 = -1, fx1 = -1;
      for (let x = left; x <= right; x++) {
        if (gx0 < 0 && given[row + x]! >= 128) gx0 = x;
        if (fx0 < 0 && found[row + x]! >= 128) fx0 = x;
        if (gx0 >= 0 && fx0 >= 0) break;
      }
      for (let x = right; x >= left; x--) {
        if (gx1 < 0 && given[row + x]! >= 128) gx1 = x;
        if (fx1 < 0 && found[row + x]! >= 128) fx1 = x;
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
    if (leftSamples > 0 && leftMoved > 0.05 * leftSamples) sides.push('left');
    if (rightSamples > 0 && rightMoved > 0.05 * rightSamples) sides.push('right');
  }

  if (x1 >= x0) {
    let topSamples = 0, topMoved = 0, bottomSamples = 0, bottomMoved = 0;
    for (let x = x0; x <= x1; x++) {
      if (dividerColumns.has(x)) continue;
      let gy0 = -1, fy0 = -1, gy1 = -1, fy1 = -1;
      for (let y = top; y <= bottom; y++) {
        if (gy0 < 0 && given[y * width + x]! >= 128) gy0 = y;
        if (fy0 < 0 && found[y * width + x]! >= 128) fy0 = y;
        if (gy0 >= 0 && fy0 >= 0) break;
      }
      for (let y = bottom; y >= top; y--) {
        if (gy1 < 0 && given[y * width + x]! >= 128) gy1 = y;
        if (fy1 < 0 && found[y * width + x]! >= 128) fy1 = y;
        if (gy1 >= 0 && fy1 >= 0) break;
      }
      if (gy0 >= 0 && fy0 >= 0) {
        topSamples++;
        if (fy0 - gy0 >= thresholdY) topMoved++;
      }
      if (gy1 >= 0 && fy1 >= 0) {
        bottomSamples++;
        if (gy1 - fy1 >= thresholdY) bottomMoved++;
      }
    }
    if (topSamples > 0 && topMoved > 0.05 * topSamples) sides.push('top');
    if (bottomSamples > 0 && bottomMoved > 0.05 * bottomSamples) sides.push('bottom');
  }

  return sides.length ? { kind: 'warn', sides, result } : { kind: 'ok', result };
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
  const phrases = assessment.sides.map(side => sidePhrase[side]);
  const joined = phrases.length === 1
    ? phrases[0]!
    : `${phrases.slice(0, -1).join(', ')} and ${phrases.at(-1)!}`;
  return splitAgain
    ? `Symbols may cover the frame’s inner edge, most clearly ${joined}. Look at all four sides. Apply this split first, then select Runtime reels to try a tighter edge.`
    : `Symbols may cover the frame’s inner edge, most clearly ${joined}. Look at all four sides. Select Runtime reels to try a tighter edge.`;
}
