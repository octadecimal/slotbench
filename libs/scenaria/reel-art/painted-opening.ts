import { fillHoles, parts, soften } from '../concept-layers/assembly.ts';
import type { Dimensions } from '../contracts/index.ts';

export type PaintedOpening = { mask: Uint8Array; uncertain: boolean };

/** Trace from the board inside the accepted mask. The accepted mask is an upper bound on coverage. */
export function paintedOpening(bare: Uint8Array, given: Uint8Array, size: Dimensions, columns: number): PaintedOpening {
  const { width, height } = size;
  const original = given.map(value => value >= 128 ? 1 : 0);
  let left = width, right = -1, top = height, bottom = -1, area = 0;
  original.forEach((value, i) => {
    if (!value) return;
    const x = i % width, y = Math.floor(i / width);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
    area++;
  });
  const fallback = { mask: given, uncertain: true };
  if (!area) return fallback;
  const span = right - left + 1, tall = bottom - top + 1;
  const difference = (a: number, b: number) => Math.max(
    Math.abs(bare[a * 4]! - bare[b * 4]!),
    Math.abs(bare[a * 4 + 1]! - bare[b * 4 + 1]!),
    Math.abs(bare[a * 4 + 2]! - bare[b * 4 + 2]!),
  );
  // A strip's board can be a different color from its neighbors. Sample the middle of each strip.
  const medians = Array.from({ length: columns }, (_, column) => {
    const x = Math.round(left + (column + .5) * (span - 1) / columns);
    const samples = [0, 1, 2].map(channel => {
      const values: number[] = [];
      for (let y = top + Math.floor(tall / 4); y <= bottom - Math.floor(tall / 4); y += 2) {
        if (original[y * width + x]) values.push(bare[(y * width + x) * 4 + channel]!);
      }
      return values.sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? -255;
    });
    return samples;
  });
  const seeds = new Int32Array(area);
  let seedCount = 0;
  for (let y = top + 2; y <= bottom - 2; y++) for (let x = left + 2; x <= right - 2; x++) {
    const i = y * width + x;
    if (!original[i]) continue;
    const color = medians[Math.min(columns - 1, Math.floor((x - left) * columns / span))]!;
    if (color.every((value, channel) => Math.abs(value - bare[i * 4 + channel]!) <= 12)) seeds[seedCount++] = i;
  }
  if (seedCount < area / 5) return fallback;

  function trace(limit: number) {
    const open = new Uint8Array(given.length), queue = new Int32Array(area);
    queue.set(seeds.subarray(0, seedCount));
    let end = seedCount;
    for (let j = 0; j < seedCount; j++) open[queue[j]!] = 1;
    const visit = (from: number, to: number) => {
      if (original[to] && !open[to] && difference(from, to) <= limit) {
        open[to] = 1;
        queue[end++] = to;
      }
    };
    for (let j = 0; j < end; j++) {
      const i = queue[j]!, x = i % width;
      if (x > 0) visit(i, i - 1);
      if (x + 1 < width) visit(i, i + 1);
      visit(i, i - width);
      visit(i, i + width);
    }
    return open;
  }

  let opening = trace(25);
  // Stop when a flat board and its surround are indistinguishable. An already correct mask can be
  // confirmed independently when its own edge has contrast in the original picture.
  const edge = original.reduce((sum, value, i) => {
    if (!value) return sum;
    const x = i % width;
    const neighbors = [x > 0 ? i - 1 : -1, x + 1 < width ? i + 1 : -1, i - width, i + width];
    if (!neighbors.some(n => n >= 0 && n < given.length && !original[n])) return sum;
    sum.border++;
    if (neighbors.some(n => n >= 0 && n < given.length && !original[n] && difference(i, n) >= 16)) sum.contrast++;
    if (opening[i]) sum.reached++;
    return sum;
  }, { border: 0, contrast: 0, reached: 0 });
  if (edge.reached > edge.border * .5 && edge.contrast < edge.border * .25) opening = trace(14);

  // A small break in a painted line can let the flood around a rail. Along a scan line with
  // a clear rail, discard the tail beyond it, even if the flood reached it from elsewhere.
  function trim(first: number, last: number, step: number, reach: number) {
    if (!opening[first] || first === last) return;
    let at = first, strongest = 0;
    const edges: { at: number; strength: number; out: number }[] = [];
    for (let n = 1; n <= reach && at !== last; n++) {
      const next = at + step;
      const strength = difference(at, next);
      const out = bare[next * 4 + 1]! - bare[at * 4 + 1]!;
      if (strength >= 18) edges.push({ at: next, strength, out });
      strongest = Math.max(strongest, strength);
      at = next;
    }
    // If both banks of a dark band are in view, the darker transition is inside the board.
    const brightest = edges.find(e => e.out >= 12 && e.strength >= Math.max(18, strongest * .36));
    const boundary = brightest ?? edges.find(e => e.strength >= Math.max(26, strongest * .7));
    if (!boundary) return;
    for (let p = boundary.at; ; p += step) {
      opening[p] = 0;
      if (p === last) break;
    }
  }
  for (let x = left; x <= right; x++) {
    const reach = Math.ceil(tall * .16);
    trim((top + reach) * width + x, top * width + x, -width, reach);
    trim((bottom - reach) * width + x, bottom * width + x, width, reach);
  }
  for (let y = top; y <= bottom; y++) {
    const reach = Math.ceil(span * .07), row = y * width;
    trim(row + left + reach, row + left, -1, reach);
    trim(row + right - reach, row + right, 1, reach);
  }

  // Painted shadows can leave enclosed gaps. Keep an interior vertical division only when the
  // picture supplies a full set of substantial reel strips.
  const filled = fillHoles(opening, size);
  const components = parts(opening, size).sizes.slice(1).filter(n => n > area / (columns * 3));
  if (components.length > 1 && components.length !== columns) {
    for (let y = top; y <= bottom; y++) {
      let start = -1, end = -1;
      for (let x = left; x <= right; x++) if (filled[y * width + x]) {
        if (start < 0) start = x;
        end = x;
      }
      if (start >= 0) for (let x = start; x <= end; x++) {
        const i = y * width + x;
        opening[i] = original[i]!;
      }
    }
  } else if (components.length === 1) {
    opening = filled.map((value, i) => value && original[i] ? 1 : 0);
  }
  // Bridge narrow horizontal shadows between matching board pixels on both sides.
  for (let x = left; x <= right; x++) {
    let prior = -1;
    for (let y = top; y <= bottom; y++) if (opening[y * width + x]) {
      if (prior >= 0 && y - prior <= Math.max(4, tall * .08)) {
        for (let k = prior + 1; k < y; k++) opening[k * width + x] = original[k * width + x]!;
      }
      prior = y;
    }
  }
  if (components.length !== columns && columns > 1) {
    const reach = Math.max(2, Math.min(7, Math.floor(span / columns / 4)));
    const above = top + Math.ceil(tall * .06), below = bottom - Math.ceil(tall * .06);
    const offset = Math.max(1, Math.floor(span / columns * .17));
    const contrast = (i: number, x: number, y: number) =>
      Math.min(difference(i, y * width + x - reach), difference(i, y * width + x + reach));
    const dividers: number[] = [];
    for (let col = 1; col < columns; col++) {
      const center = left + Math.round(col * span / columns);
      let best = 0, ridge = -1;
      for (let x = center - offset; x <= center + offset; x++) {
        const quarters = [0, 0, 0, 0], length = below - above + 1;
        for (let y = above; y <= below; y++) {
          const i = y * width + x, quarter = Math.floor(4 * (y - above) / length);
          if (opening[i] && contrast(i, x, y) >= 32) quarters[quarter]!++;
        }
        const support = Math.min(...quarters);
        if (support > best) { best = support; ridge = x; }
      }
      if (ridge >= 0 && best >= (below - above + 1) / 6) dividers.push(ridge);
    }
    // Some line fragments are strong enough to stop the flood. Only retain them as bars
    // if the board has one full strip per column.
    if (dividers.length === columns - 1) for (const ridge of dividers) {
      for (let y = top; y <= bottom; y++) {
        const row = y * width;
        opening[row + ridge] = 0;
        for (const step of [-1, 1]) for (let n = 1; n < reach; n++) {
          if (contrast(row + ridge + n * step, ridge, y) < 20) break;
          opening[row + ridge + n * step] = 0;
        }
      }
    }
  }
  let removed = 0;
  for (let y = top; y <= bottom; y++) {
    let first = right + 1, last = left - 1;
    for (let x = left; x <= right; x++) if (opening[y * width + x]) {
      first = Math.min(first, x);
      last = x;
    }
    for (let x = left; x <= right; x++) if (original[y * width + x] && (x < first || x > last)) removed++;
  }
  if (removed > area * .12) return fallback;
  const oldComponents = parts(original, size).sizes.length - 1;
  const newComponents = parts(opening, size).sizes.slice(1).filter(n => n > area * .002).length;
  if (!newComponents || newComponents > oldComponents && newComponents !== columns) return fallback;
  if (original.every((value, i) => value === opening[i])) {
    return edge.contrast >= edge.border * .25 ? { mask: given, uncertain: false } : fallback;
  }
  return { mask: soften(opening, size).map((value, i) => Math.min(value, given[i]!)), uncertain: false };
}
