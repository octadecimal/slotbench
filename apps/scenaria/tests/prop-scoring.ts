import type { Dimensions } from '../../../libs/scenaria/contracts/index.ts';

// Distances are scene pixels: a cutout at the size of its region in the scene.
export const propLimits: Readonly<Record<'visible' | 'square' | 'edgeRun' | 'contact' | 'halo' | 'core' | 'reach', number>> = Object.freeze({
  /** A pixel counts when it is at least half opaque. */
  visible: 128,
  /** Leftover fails when a square this wide fits inside it. */
  square: 8,
  /** The prop may touch one edge of its crop for this many pixels in a row. */
  edgeRun: 8,
  /** The contact point may sit this share of the crop's height off the ground line. */
  contact: 0.05,
  /** Reported only. An outline pixel is pale when it is this many levels lighter than both sides. */
  halo: 40,
  /** How far inside the outline the prop's own color is read. */
  core: 3,
  /** How far from an outline pixel either side is read. */
  reach: 4,
});

export type Method = 'today' | 'kontext';
export type Row = 'rejected' | 'leftover' | 'edge' | 'design' | 'contact';
/** The rows that fail either method, in the order of the plan's table. */
export const sharedRows: readonly Row[] = Object.freeze(['rejected', 'leftover', 'edge']);

/** What one marker saw in one prop. The leftover mask has one value per scene pixel, non-zero where marked. */
export interface Marks {
  leftover: Uint8Array;
  /** Another object than the concept's. */
  otherObject: boolean;
  /** Listed parts that are missing. */
  lacks: string[];
  /** Parts nobody asked for. */
  gains: string[];
}

export interface ScoredProp {
  method: Method;
  /** Why the app's own checks rejected it. A rejected prop skips the other rows. */
  rejected?: string | undefined;
  size: Dimensions;
  alpha: Uint8Array;
  /** One entry for each marker. */
  marks: Marks[];
  /** The app's contact point, in rows from the top of the crop. */
  contact: number;
  /** Where the concept's object meets the ground, in rows from the top of the crop. */
  ground: number;
  /** The crop cuts the concept's object off. */
  cutOff: boolean;
}

export interface PropFault {
  row: Row;
  /** False when the row is only reported for this method. */
  fails: boolean;
  /** The measured pixels or share, or the number of markers who saw a by-eye fault. */
  measure: number;
  /** Markers who saw it, for the rows judged by eye. */
  markers?: number[];
}

/** Side of the largest square that fits inside the set pixels. */
export function largestSquare(set: Uint8Array, { width, height }: Dimensions) {
  if (set.length !== width * height) throw new RangeError('Mask dimensions differ');
  let above = new Uint16Array(width + 1), row = new Uint16Array(width + 1), largest = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      row[x + 1] = set[y * width + x] ? 1 + Math.min(row[x]!, above[x]!, above[x + 1]!) : 0;
      largest = Math.max(largest, row[x + 1]!);
    }
    [above, row] = [row, above];
  }
  return largest;
}

/** Longest run of visible pixels along any one edge of the crop. */
export function edgeRun(alpha: Uint8Array, { width, height }: Dimensions) {
  if (alpha.length !== width * height) throw new RangeError('Mask dimensions differ');
  const lines: [count: number, at: (i: number) => number][] = [
    [width, i => i], [width, i => (height - 1) * width + i],
    [height, i => i * width], [height, i => i * width + width - 1],
  ];
  let longest = 0;
  for (const [count, at] of lines) {
    for (let i = 0, run = 0; i < count; i++) {
      run = alpha[at(i)]! >= propLimits.visible ? run + 1 : 0;
      longest = Math.max(longest, run);
    }
  }
  return longest;
}

/** Keeps a pixel only when every pixel within `reach` of it, by row and column, is set. The crop's edge counts as set. */
function shrink(set: Uint8Array, { width, height }: Dimensions, reach: number) {
  const pass = (from: Uint8Array, step: number, count: number, lines: number, start: (line: number) => number) => {
    const to = new Uint8Array(from.length);
    for (let line = 0; line < lines; line++) {
      for (let i = 0, clear = -Infinity; i < count + reach; i++) {
        if (i < count && !from[start(line) + i * step]) clear = i;
        const centre = i - reach;
        if (centre >= 0 && clear < centre - reach) to[start(line) + centre * step] = 1;
      }
    }
    return to;
  };
  return pass(pass(set, 1, width, height, line => line * width), width, height, width, line => line);
}

/**
 * Reported only. The share of the prop's outline that is at least 40 levels
 * lighter than the prop just inside it and the scene just outside it. `scene`
 * is the prop over its background, as RGBA at the crop's size. Outline pixels
 * with nothing to compare on one side, such as a thin stem, are not measured.
 */
export function paleHalo(scene: Uint8Array, alpha: Uint8Array, size: Dimensions) {
  const { width, height } = size;
  if (alpha.length !== width * height || scene.length !== alpha.length * 4) throw new RangeError('Image dimensions differ');
  const { visible, halo, core, reach } = propLimits;
  const inside = alpha.map(value => Number(value >= visible));
  const within = shrink(inside, size, core - 1), beyond = shrink(inside.map(value => 1 - value), size, 1);
  const level = (i: number) => 0.2126 * scene[i * 4]! + 0.7152 * scene[i * 4 + 1]! + 0.0722 * scene[i * 4 + 2]!;
  let measured = 0, pale = 0;
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const i = y * width + x;
    if (!inside[i] || (inside[i - 1] && inside[i + 1] && inside[i - width] && inside[i + width])) continue;
    let inner = 0, inners = 0, outer = 0, outers = 0;
    for (let ny = Math.max(0, y - reach); ny <= Math.min(height - 1, y + reach); ny++) {
      for (let nx = Math.max(0, x - reach); nx <= Math.min(width - 1, x + reach); nx++) {
        const n = ny * width + nx;
        if (inside[n] && within[n]) { inner += level(n); inners++; }
        if (!inside[n] && beyond[n]) { outer += level(n); outers++; }
      }
    }
    if (!inners || !outers) continue;
    measured++;
    pale += Number(level(i) - inner / inners >= halo && level(i) - outer / outers >= halo);
  }
  return { share: measured ? pale / measured : 0, measured };
}

/**
 * The rows of the plan's table that one prop fails. Two markers judge the rows
 * marked by eye, and a fault that only one of them sees still fails.
 */
export function scoreProp(prop: ScoredProp): PropFault[] {
  const { method, size, alpha, marks, cutOff } = prop;
  if (prop.rejected !== undefined) return [{ row: 'rejected', fails: true, measure: 1 }];
  if (alpha.length !== size.width * size.height || marks.some(({ leftover }) => leftover.length !== alpha.length)) {
    throw new RangeError('Prop dimensions differ');
  }
  const faults: PropFault[] = [];
  const seen = (flags: boolean[]) => flags.flatMap((flag, marker) => flag ? [marker] : []);

  const squares = marks.map(({ leftover }) =>
    largestSquare(alpha.map((value, i) => Number(value >= propLimits.visible && leftover[i]! > 0)), size));
  const leftover = seen(squares.map(side => side >= propLimits.square));
  if (leftover.length) faults.push({ row: 'leftover', fails: true, measure: Math.max(...squares), markers: leftover });

  const run = edgeRun(alpha, size);
  if (run > propLimits.edgeRun) faults.push({ row: 'edge', fails: true, measure: run });

  // Today's method never sees the concept, so its last two rows are reported without failing it.
  const fails = method === 'kontext';
  const design = seen(marks.map(mark => mark.otherObject || mark.lacks.length > 0 || mark.gains.length > 0));
  if (design.length) faults.push({ row: 'design', fails, measure: design.length, markers: design });

  const offset = Math.abs(prop.contact - prop.ground) / size.height;
  if (!cutOff && offset > propLimits.contact) faults.push({ row: 'contact', fails, measure: offset });
  return faults;
}

export const passes = (faults: PropFault[]) => !faults.some(fault => fault.fails);

/**
 * Kontext qualifies with 12 of its 16 results passing, at least two in each
 * concept, and at most two more results than today's failing any of the rows
 * both methods share.
 */
export function qualify(results: { concept: string; method: Method; faults: PropFault[] }[]) {
  const of = (method: Method) => results.filter(result => result.method === method);
  const shared = (method: Method) => of(method).filter(({ faults }) => faults.some(({ row }) => sharedRows.includes(row))).length;
  const kontext = of('kontext'), concepts = [...new Set(results.map(({ concept }) => concept))];
  const perConcept = Object.fromEntries(concepts.map(concept =>
    [concept, kontext.filter(result => result.concept === concept && passes(result.faults)).length]));
  const passed = kontext.filter(({ faults }) => passes(faults)).length;
  const sharedFailures = { today: shared('today'), kontext: shared('kontext') };
  const complete = kontext.length === 16 && of('today').length === 16 && concepts.length === 4
    && concepts.every(concept => (['today', 'kontext'] as const).every(method =>
      of(method).filter(result => result.concept === concept).length === 4));
  return {
    passed, perConcept, sharedFailures, complete,
    qualifies: complete && passed >= 12 && Object.values(perConcept).every(count => count >= 2)
      && sharedFailures.kontext - sharedFailures.today <= 2,
  };
}
