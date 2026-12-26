import type { Dimensions, Region } from '../../../libs/scenaria/contracts/index.ts';

/** Edges traced by eye on a painting: 0 outside the frame, 128 on a rail, 255 in its opening. */
export interface FrameMarks extends Dimensions { labels: Uint8Array }

/** A registered cutout after its opening is cleared, with the source position of each column and row. */
export interface FrameCutout {
  alpha: Uint8Array;
  crop: Region;
  opening: Region;
  columns: Float64Array;
  rows: Float64Array;
}

type Side = 'top' | 'right' | 'bottom' | 'left';
export interface FrameFault {
  kind: 'placement' | 'starts-early' | 'starts-late' | 'extends-outside' | 'ends-short' | 'missing';
  side?: Side;
  /** Longest run along the edge, or the measured distance for a placement fault. */
  pixels: number;
}

// Distances are scene pixels. The edge limit is the larger of 3 px and the
// distance that covers 95% of the disagreement between two tracings (2.9 px).
// A mark sits on a painting pixel, up to 1.5 scene pixels wide, so an inner edge
// may step by one more pixel before a difference counts.
export const frameLimits: Readonly<Record<
  'edge' | 'grid' | 'run' | 'share' | 'solidDepth' | 'visible' | 'solid', number>> = Object.freeze({
  edge: 3, grid: 1, run: 8, share: 0.02, solidDepth: 0.9, visible: 128, solid: 192,
});

export function openingGap({ width, height }: Dimensions) {
  return Math.max(2, Math.min(12, Math.round(Math.min(width, height) / 20)));
}

const sides = ['top', 'right', 'bottom', 'left'] as const;

/** Resamples marks into the scene through the cutout's own fit. */
function sceneLabels({ labels, width, height }: FrameMarks, { crop, columns, rows }: FrameCutout) {
  const result = new Uint8Array(crop.width * crop.height);
  const xs = Array.from(columns, x => Math.round(x)), ys = Array.from(rows, y => Math.round(y));
  for (const [row, y] of ys.entries()) for (const [col, x] of xs.entries()) {
    if (x >= -1 && y >= -1 && x <= width && y <= height) {
      result[row * crop.width + col] = labels[
        Math.max(0, Math.min(height - 1, y)) * width + Math.max(0, Math.min(width - 1, x))]!;
    }
  }
  return result;
}

/** Longest run and total of true entries. */
function runs(flags: boolean[]) {
  let longest = 0, current = 0, total = 0;
  for (const flag of flags) {
    current = flag ? current + 1 : 0;
    longest = Math.max(longest, current);
    total += Number(flag);
  }
  return { longest, total };
}

/** Squared Euclidean distance to the nearest set pixel (Felzenszwalb and Huttenlocher). */
function squaredDistance(set: Uint8Array, { width, height }: Dimensions) {
  const far = (width + height) ** 2;
  const field = Float64Array.from(set, value => value ? 0 : far);
  function pass(count: number, length: number, start: (line: number) => number, step: number) {
    const f = new Float64Array(length), v = new Int32Array(length), z = new Float64Array(length + 1);
    for (let line = 0; line < count; line++) {
      const base = start(line);
      for (let i = 0; i < length; i++) f[i] = field[base + i * step]!;
      let k = 0;
      v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
      for (let q = 1; q < length; q++) {
        let s = (f[q]! + q * q - f[v[k]!]! - v[k]! ** 2) / (2 * q - 2 * v[k]!);
        while (s <= z[k]!) {
          k--;
          s = (f[q]! + q * q - f[v[k]!]! - v[k]! ** 2) / (2 * q - 2 * v[k]!);
        }
        v[++k] = q; z[k] = s; z[k + 1] = Infinity;
      }
      k = 0;
      for (let q = 0; q < length; q++) {
        while (z[k + 1]! < q) k++;
        field[base + q * step] = (q - v[k]!) ** 2 + f[v[k]!]!;
      }
    }
  }
  pass(width, height, col => col, width);
  pass(height, width, row => row * width, 1);
  return field;
}

/** Longest side of the bounding box of any connected group of set pixels. */
function widestGroup(set: Uint8Array, { width, height }: Dimensions) {
  const seen = new Uint8Array(set.length), stack: number[] = [];
  let widest = 0;
  for (let seed = 0; seed < set.length; seed++) {
    if (!set[seed] || seen[seed]) continue;
    let left = width, right = 0, top = height, bottom = 0;
    seen[seed] = 1;
    stack.push(seed);
    while (stack.length) {
      const i = stack.pop()!, x = i % width, y = Math.floor(i / width);
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy, n = ny * width + nx;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height || !set[n] || seen[n]) continue;
        seen[n] = 1;
        stack.push(n);
      }
    }
    widest = Math.max(widest, right - left + 1, bottom - top + 1);
  }
  return widest;
}

/**
 * Faults the marks-free warning must catch: a rail less than half solid, or a
 * band of backdrop past the edge limit, for a run over 8 px.
 */
export function severeFaults(marks: FrameMarks, cutout: FrameCutout) {
  const faults = scoreFrame(marks, cutout);
  return {
    missingRail: scoreFrame(marks, cutout, { ...frameLimits, solidDepth: 0.5 }).some(({ kind }) => kind === 'missing'),
    backdropBand: faults.some(({ kind, pixels }) =>
      kind === 'extends-outside' || (kind === 'starts-early' && pixels > frameLimits.run)),
  };
}

export function scoreFrame(
  marks: FrameMarks, cutout: FrameCutout, limits: typeof frameLimits = frameLimits,
): FrameFault[] {
  const { alpha, crop, opening } = cutout;
  const { width, height } = crop;
  if (alpha.length !== width * height || cutout.columns.length !== width || cutout.rows.length !== height
    || marks.labels.length !== marks.width * marks.height) throw new RangeError('Frame dimensions differ');
  const { edge, grid, run, share, solidDepth, visible, solid } = limits;
  const labels = sceneLabels(marks, cutout);
  const faults: FrameFault[] = [];
  const x0 = opening.x - crop.x, y0 = opening.y - crop.y;
  const x1 = x0 + opening.width, y1 = y0 + opening.height;

  for (const side of sides) {
    const across = side === 'top' || side === 'bottom';
    const span = across ? width : height;
    const [from, to] = across ? [x0, x1] : [y0, y1];
    const room = side === 'top' ? y0 : side === 'bottom' ? height - y1 : side === 'left' ? x0 : width - x1;
    // Depth 0 is the first pixel outside the opening; negative depths lie inside it.
    const at = (line: number, depth: number) => side === 'top' ? (y0 - 1 - depth) * width + line
      : side === 'bottom' ? (y1 + depth) * width + line
        : side === 'left' ? line * width + x0 - 1 - depth : line * width + x1 + depth;
    const inward = across ? opening.height : opening.width;

    const marked: number[] = [], started: number[] = [];
    for (let line = from; line < to; line++) {
      let mark = 0;
      if (labels[at(line, 0)] === 128) while (mark > -inward && labels[at(line, mark - 1)] === 128) mark--;
      else while (mark < room && labels[at(line, mark)] !== 128) mark++;
      marked.push(mark);
      let start = 0;
      while (start < room && alpha[at(line, start)]! < visible) start++;
      started.push(start);
    }
    const median = marked.toSorted((a, b) => a - b)[marked.length >> 1]!;
    if (median < -edge || median > openingGap(opening) + edge) faults.push({ kind: 'placement', side, pixels: median });

    // Ornament may slope, so compare with the marks up to one edge limit
    // along the side as well as across it.
    const early: boolean[] = [], late: boolean[] = [];
    for (const [i, start] of started.entries()) {
      const near = marked.slice(Math.max(0, i - edge), i + edge + 1).map(mark => Math.max(0, mark));
      early.push(start < Math.min(...near) - edge - grid);
      late.push(start > Math.max(...near) + edge + grid);
    }
    // One limit covers both directions: a run or a share of the side may mix
    // them. Each kind that is over the limit alone is reported, or both when
    // only their sum is.
    const over = ({ longest, total }: ReturnType<typeof runs>) => longest > run || total > share * started.length;
    const kinds = [['starts-early', runs(early)], ['starts-late', runs(late)]] as const;
    if (over(runs(early.map((flag, i) => flag || late[i]!)))) {
      const alone = kinds.filter(([, found]) => over(found));
      for (const [kind, found] of alone.length ? alone : kinds) faults.push({ kind, side, pixels: found.longest });
    }

    // Beyond the ends of the opening, each line crosses a corner and stops
    // level with the opening.
    const gaps: boolean[] = [];
    for (let line = 0; line < span; line++) {
      const inner = line < from || line >= to ? 0 : Math.max(0, marked[line - from]!);
      let end = room;
      while (end > inner && labels[at(line, end - 1)] !== 128) end--;
      const first = inner + (line < from || line >= to ? 0 : edge), last = end - edge;
      let depth = 0, filled = 0;
      for (let d = first; d < last; d++) {
        if (labels[at(line, d)] !== 128) continue;
        depth++;
        filled += Number(alpha[at(line, d)]! >= solid);
      }
      gaps.push(depth > 0 && filled < solidDepth * depth);
    }
    const { longest } = runs(gaps);
    if (longest > run) faults.push({ kind: 'missing', side, pixels: longest });
  }

  const silhouette = labels.map(label => Number(label !== 0));
  const outside = squaredDistance(silhouette, crop);
  // The marks say nothing beyond the crop, so the frame ends there at the latest.
  const inside = squaredDistance(silhouette.map(value => 1 - value), crop).map((distance, i) => {
    const x = i % width, y = Math.floor(i / width);
    return Math.min(distance, Math.min(x + 1, width - x, y + 1, height - y) ** 2);
  });
  // Marks end at pixel borders, half a pixel before the nearest pixel center.
  const limit = (edge + 0.5) ** 2, band = (edge + 2) ** 2;
  const excess = widestGroup(alpha.map((value, i) => Number(value >= visible && outside[i]! > limit)), crop);
  if (excess > run) faults.push({ kind: 'extends-outside', pixels: excess });
  const short = widestGroup(alpha.map((value, i) => Number(value < visible && labels[i] === 128
    && inside[i]! > limit && inside[i]! <= band)), crop);
  if (short > run) faults.push({ kind: 'ends-short', pixels: short });
  return faults;
}
