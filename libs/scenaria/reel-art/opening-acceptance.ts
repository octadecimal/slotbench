import { fillHoles, parts } from '../concept-layers/assembly.ts';
import type { Dimensions } from '../contracts/index.ts';
import type { PaintedOpening } from './painted-opening.ts';

/** Reject an excessive retreat from the accepted outer edge, including concave cuts. */
export function acceptPaintedOpening(result: PaintedOpening, given: Uint8Array, size: Dimensions, columns: number): PaintedOpening {
  if (result.uncertain || result.mask === given) return result;
  const original = given.map(value => Number(value >= 128));
  const open = result.mask.map(value => Number(value >= 128));
  const enclosed = fillHoles(open, size);
  let area = 0, removed = 0, left = size.width, right = -1;
  original.forEach((value, i) => {
    if (!value) return;
    area++;
    const x = i % size.width;
    left = Math.min(left, x);
    right = Math.max(right, x);
    if (!enclosed[i]) removed++;
  });
  if (removed <= area * .12) return result;

  // Only gaps between a full set of distinct strips can be painted dividers. A notch
  // interrupts the same strip, or leaves no neighboring strip on that scan line.
  const { labels, sizes } = parts(open, size);
  const strips = sizes.map((pixels, label) => ({ pixels, label, left: size.width }))
    .filter(({ pixels, label }) => label > 0 && pixels >= area / (3 * columns));
  if (columns > 1 && strips.length === columns) {
    const byLabel = new Map(strips.map(strip => [strip.label, strip]));
    labels.forEach((label, i) => {
      const strip = byLabel.get(label);
      if (strip) strip.left = Math.min(strip.left, i % size.width);
    });
    strips.sort((a, b) => a.left - b.left);
    const order = new Map(strips.map(({ label }, column) => [label, column]));
    const first = new Int32Array(columns), last = new Int32Array(columns);
    const dividerWidth = (right - left + 1) / (4 * columns);
    for (let y = 0; y < size.height; y++) {
      const row = y * size.width;
      first.fill(size.width);
      last.fill(-1);
      for (let x = left; x <= right; x++) {
        const column = order.get(labels[row + x]!);
        if (column === undefined) continue;
        first[column] = Math.min(first[column]!, x);
        last[column] = x;
      }
      for (let column = 1; column < columns; column++) {
        const start = last[column - 1]! + 1, end = first[column]!;
        if (!start || end === size.width || end - start > dividerWidth) continue;
        for (let x = start; x < end; x++) if (original[row + x] && !enclosed[row + x]) removed--;
      }
    }
  }
  return removed > area * .12 ? { mask: given, uncertain: true } : result;
}
