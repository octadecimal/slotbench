// The solid part of a picture, and how large a winner may become before its solid part
// touches another or leaves the reels' opening.

/** How much of a pixel must be there for it to be solid. */
const solidAlpha = 0.3 * 255;

// What stays between two solid parts is a share of a cell, because a scene pixel is less
// than one pixel of a phone in a large scene.
const gapShare = 0.01;

/**
 * What stays between two solid parts in cells of this size, each way in the cells' own
 * units. `placed` is how large one of those units is drawn, in scene pixels.
 */
export const gapIn = (
  cell: { readonly width: number; readonly height: number },
  placed: Point,
): Point => {
  const share = gapShare * Math.min(cell.width, cell.height);
  return {
    x: Math.max(1 / placed.x, share),
    y: Math.max(1 / placed.y, share),
  };
};

/** The spans of one direction: line `i` covers `start + i * step` to one step further. */
interface Lines {
  readonly start: number;
  readonly step: number;
  /** From and to along the line, and NaN for a line with nothing solid. */
  readonly from: Float64Array;
  readonly to: Float64Array;
}

/**
 * The solid part of a picture in scene pixels from the middle of its cell, as the span of
 * each row and of each column.
 */
export interface Solid {
  readonly rows: Lines;
  readonly columns: Lines;
}

interface Point {
  readonly x: number;
  readonly y: number;
}

/** How a picture lies in scene pixels. It is neither turned nor slanted. */
export interface Placed {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly tx: number;
  readonly ty: number;
}

/** The solid part of a picture in its own pixels, which holds nothing of the picture. */
export function outlineOf(picture: {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
}): Solid {
  const { data, width, height } = picture;
  const solid = (x: number, y: number) =>
    data[(y * width + x) * 4 + 3]! > solidAlpha;
  /** The lines of one direction, `across` pixels of `along` pixels each. */
  const lines = (
    across: number,
    along: number,
    at: (line: number, i: number) => boolean,
  ): Lines => {
    const from = new Float64Array(across).fill(NaN);
    const to = new Float64Array(across).fill(NaN);
    for (let line = 0; line < across; line++) {
      let first = 0;
      while (first < along && !at(line, first)) first++;
      if (first === along) continue;
      let last = along - 1;
      while (!at(line, last)) last--;
      from[line] = first;
      to[line] = last + 1;
    }
    return { start: 0, step: 1, from, to };
  };
  return {
    rows: lines(height, width, (y, x) => solid(x, y)),
    columns: lines(width, height, (x, y) => solid(x, y)),
  };
}

/** An outline where its picture lies. */
export function placeSolid(outline: Solid, { a, d, tx, ty }: Placed): Solid {
  const place = (
    { from, to }: Lines,
    across: { start: number; step: number },
    along: { start: number; step: number },
  ): Lines => {
    const count = from.length;
    const placed = {
      start: Math.min(across.start, across.start + count * across.step),
      step: Math.abs(across.step),
      from: new Float64Array(count).fill(NaN),
      to: new Float64Array(count).fill(NaN),
    };
    for (let line = 0; line < count; line++) {
      if (Number.isNaN(from[line])) continue;
      const ends = [
        along.start + from[line]! * along.step,
        along.start + to[line]! * along.step,
      ];
      // A mirrored picture runs the other way.
      const index = across.step < 0 ? count - 1 - line : line;
      placed.from[index] = Math.min(...ends);
      placed.to[index] = Math.max(...ends);
    }
    return placed;
  };
  const x = { start: tx, step: a };
  const y = { start: ty, step: d };
  return {
    rows: place(outline.rows, y, x),
    columns: place(outline.columns, x, y),
  };
}

export const solidOf = (
  picture: Parameters<typeof outlineOf>[0],
  placed: Placed,
): Solid => placeSolid(outlineOf(picture), placed);

/** Whether any line of the one meets a line of the other. */
function meet(
  one: Lines,
  oneAt: Point,
  oneSize: number,
  other: Lines,
  otherAt: Point,
  otherSize: number,
  across: keyof Point,
  along: keyof Point,
  gap: Point,
): boolean {
  const step = other.step * otherSize;
  const base = otherAt[across] + other.start * otherSize;
  for (let i = 0; i < one.from.length; i++) {
    const from = oneAt[along] + one.from[i]! * oneSize;
    if (Number.isNaN(from)) continue;
    const to = oneAt[along] + one.to[i]! * oneSize;
    const low = oneAt[across] + (one.start + i * one.step) * oneSize;
    const first = Math.max(0, Math.floor((low - gap[across] - base) / step));
    const last = Math.min(
      other.from.length - 1,
      Math.floor((low + one.step * oneSize + gap[across] - base) / step),
    );
    for (let j = first; j <= last; j++) {
      if (
        otherAt[along] + other.from[j]! * otherSize < to + gap[along] &&
        otherAt[along] + other.to[j]! * otherSize > from - gap[along]
      ) {
        return true;
      }
    }
  }
  return false;
}

/** Each set of spans holds all of its picture, so one that keeps them apart is enough. */
function touch(
  one: Solid,
  oneAt: Point,
  oneSize: number,
  other: Solid,
  otherAt: Point,
  otherSize: number,
  gap: Point,
): boolean {
  return (
    meet(
      one.rows,
      oneAt,
      oneSize,
      other.rows,
      otherAt,
      otherSize,
      "y",
      "x",
      gap,
    ) &&
    meet(
      one.columns,
      oneAt,
      oneSize,
      other.columns,
      otherAt,
      otherSize,
      "x",
      "y",
      gap,
    )
  );
}

/** The largest size from 1 to `full` that passes, as long as the sizes below it pass. */
function largest(full: number, passes: (size: number) => boolean): number {
  if (full <= 1 || !passes(1)) return 1;
  if (passes(full)) return full;
  let low = 1;
  let high = full;
  for (let i = 0; i < 12; i++) {
    const middle = (low + high) / 2;
    if (passes(middle)) low = middle;
    else high = middle;
  }
  return low;
}

/**
 * How large both of a pair may become, each around the middle of its cell, before they
 * are nearer than `gap`. With `otherStays`, only the first grows.
 */
export function fitPair(
  one: Solid,
  oneAt: Point,
  other: Solid,
  otherAt: Point,
  full: number,
  gap: Point,
  otherStays = false,
): number {
  return largest(
    full,
    (size) =>
      !touch(one, oneAt, size, other, otherAt, otherStays ? 1 : size, gap),
  );
}

/** How large it may become around the middle of its cell and stay inside `box`. */
export function fitInside(
  solid: Solid,
  at: Point,
  box: Point & { readonly width: number; readonly height: number },
  full: number,
): number {
  /** How far the lines reach from the middle, before and after it. */
  const reach = ({ from, to }: Lines) => {
    let before = 0;
    let after = 0;
    for (let i = 0; i < from.length; i++) {
      if (Number.isNaN(from[i])) continue;
      before = Math.max(before, -from[i]!);
      after = Math.max(after, to[i]!);
    }
    return [before, after] as const;
  };
  const [left, right] = reach(solid.rows);
  const [top, bottom] = reach(solid.columns);
  const rooms = [
    [left, at.x - box.x],
    [right, box.x + box.width - at.x],
    [top, at.y - box.y],
    [bottom, box.y + box.height - at.y],
  ] as const;
  return Math.max(
    1,
    Math.min(
      full,
      ...rooms.map(([needs, room]) => (needs > 0 ? room / needs : full)),
    ),
  );
}
