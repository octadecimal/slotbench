import { parts } from '../concept-layers/assembly.ts';
import type { Dimensions } from '../contracts/index.ts';
import type { PaintedOpening } from './painted-opening.ts';

/** Keep the connected opening that covers the center of each reel, including its soft edge. */
export function removeDetachedOpening(result: PaintedOpening, size: Dimensions, columns: number): PaintedOpening {
  if (result.uncertain) return result;
  const { mask } = result, { width, height } = size;
  const { labels, sizes } = parts(mask, size);
  if (sizes.length <= 2) return result;
  let left = width, top = height, right = -1, bottom = -1;
  mask.forEach((value, i) => {
    if (value < 128) return;
    const x = i % width, y = Math.floor(i / width);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  });
  if (right < left) return result;
  const reelWidth = (right - left + 1) / columns, start = Math.floor((bottom - top) / 4);
  const anchors = new Set<number>();
  for (let reel = 0; reel < columns; reel++) {
    const from = Math.floor(left + (reel + .25) * reelWidth);
    const to = Math.ceil(left + (reel + .75) * reelWidth);
    const support = new Uint32Array(sizes.length);
    for (let y = top + start; y <= bottom - start; y++) for (let x = from; x < to; x++) {
      const i = y * width + x;
      if (mask[i]! >= 128) support[labels[i]!]!++;
    }
    const best = support.reduce((found, count, label) => count > support[found]! ? label : found, 0);
    if (best) anchors.add(best);
  }
  if (!anchors.size || anchors.size === sizes.length - 1) return result;
  return { ...result, mask: mask.map((value, i) => anchors.has(labels[i]!) ? value : 0) };
}
