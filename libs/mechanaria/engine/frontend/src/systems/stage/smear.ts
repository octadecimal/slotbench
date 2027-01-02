// The vertical blur of a symbol's picture. A large radius is very soft, so only every few
// rows are summed, and the rows between are filled in.

/** Below this a pixel is summed exactly, so that the picture's trimmed size cannot move. */
const faint = 1.5;

/** The weight of a row and of each one up to `radius` away: all rows' add up to 1. */
function gaussian(radius: number) {
  const sigma = Math.max(1, radius * 0.45);
  const weights = Float64Array.from({ length: radius + 1 }, (_, i) =>
    Math.exp(-(i * i) / (2 * sigma * sigma)),
  );
  const sum = weights.reduce((total, one) => total + 2 * one, -weights[0]!);
  return weights.map((weight) => weight / sum);
}

/**
 * Blurs the rows `top` to `bottom` of the straight-alpha picture `src` down its columns,
 * into a premultiplied one. Above and below, the picture is `clamped` to those two rows
 * or is taken as it is, with nothing beyond it.
 */
export function smear(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
  { clamped, top, bottom }: { clamped: boolean; top: number; bottom: number },
) {
  const out = new Uint8Array(width * height * 4);
  const weights = gaussian(radius);
  // 1 for a small radius, where every row is then summed.
  const step = Math.max(1, Math.floor(radius / 20));
  const first = clamped ? top : 0;
  const last = clamped ? bottom : height - 1;
  /** One column as far as any row reaches, premultiplied and 255 times as large. */
  const rows = height + radius * 2;
  const column = new Int32Array(rows * 4);
  /** How many of the column's rows above each one hold anything. */
  const held = new Int32Array(rows + 1);
  const pixel = new Float64Array(4);
  const anchors = new Float64Array((Math.ceil((last - first) / step) + 1) * 4);

  /** Whether nothing reaches row `y`, which has the column's rows `y` to `y + radius * 2`. */
  const isEmpty = (y: number) => held[y + radius * 2 + 1] === held[y];
  /** The sum for row `y`. */
  const sum = (y: number, into: Float64Array, at: number) => {
    const middle = (y + radius) * 4;
    let weight = weights[0]!;
    let r = weight * column[middle]!;
    let g = weight * column[middle + 1]!;
    let b = weight * column[middle + 2]!;
    let a = weight * column[middle + 3]!;
    for (let s = 1; s <= radius; s++) {
      weight = weights[s]!;
      const up = middle - s * 4;
      const down = middle + s * 4;
      r += weight * (column[up]! + column[down]!);
      g += weight * (column[up + 1]! + column[down + 1]!);
      b += weight * (column[up + 2]! + column[down + 2]!);
      a += weight * (column[up + 3]! + column[down + 3]!);
    }
    into[at] = r / 255;
    into[at + 1] = g / 255;
    into[at + 2] = b / 255;
    into[at + 3] = a / 255;
  };

  for (let x = 0; x < width; x++) {
    column.fill(0);
    for (let i = 0; i < rows; i++) {
      let y = i - radius;
      if (clamped) y = Math.min(bottom, Math.max(top, y));
      const at = (y * width + x) * 4;
      const a = y < 0 || y >= height ? 0 : src[at + 3]!;
      held[i + 1] = held[i]! + (a === 0 ? 0 : 1);
      if (a === 0) continue;
      column[i * 4] = src[at]! * a;
      column[i * 4 + 1] = src[at + 1]! * a;
      column[i * 4 + 2] = src[at + 2]! * a;
      column[i * 4 + 3] = a * 255;
    }
    if (held[rows] === 0) continue;

    anchors.fill(0);
    for (let i = 0; i * 4 < anchors.length; i++) {
      const y = Math.min(last, first + i * step);
      if (!isEmpty(y)) sum(y, anchors, i * 4);
    }
    for (let y = first; y <= last; y++) {
      if (isEmpty(y)) continue;
      const before = Math.floor((y - first) / step);
      const from = first + before * step;
      const to = Math.min(last, from + step);
      const part = to > from ? (y - from) / (to - from) : 0;
      const next = part > 0 ? before + 1 : before;
      for (let c = 0; c < 4; c++) {
        const low = anchors[before * 4 + c]!;
        pixel[c] = low + (anchors[next * 4 + c]! - low) * part;
      }
      if (pixel[3]! < faint) sum(y, pixel, 0);
      const alpha = Math.min(255, Math.round(pixel[3]!));
      if (alpha === 0) continue;
      const at = (y * width + x) * 4;
      out[at] = Math.min(alpha, Math.round(pixel[0]!));
      out[at + 1] = Math.min(alpha, Math.round(pixel[1]!));
      out[at + 2] = Math.min(alpha, Math.round(pixel[2]!));
      out[at + 3] = alpha;
    }
  }
  return out;
}
