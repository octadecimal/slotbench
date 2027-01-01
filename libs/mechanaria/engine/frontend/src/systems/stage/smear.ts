// The vertical blur of a symbol's picture. A large radius is very soft, so rows are added
// in groups and only every few rows are worked out, with the rest filled in between.

/** Below this a pixel is summed exactly, so that the picture's trimmed size cannot move. */
const faint = 1.5;

/** The weight of each row from `-radius` to `radius`, which add up to 1. */
function gaussian(radius: number) {
  const sigma = Math.max(1, radius * 0.45);
  const weights = Float64Array.from({ length: radius * 2 + 1 }, (_, i) =>
    Math.exp(-((i - radius) ** 2) / (2 * sigma * sigma)),
  );
  const sum = weights.reduce((total, weight) => total + weight, 0);
  return weights.map((weight) => weight / sum);
}

/** Rows that share one weight: their mean. */
function grouped(weights: Float64Array, size: number) {
  return Array.from({ length: Math.ceil(weights.length / size) }, (_, i) => {
    const rows = weights.subarray(i * size, (i + 1) * size);
    const weight = rows.reduce((total, one) => total + one, 0) / rows.length;
    return { from: i * size, to: i * size + rows.length, weight };
  });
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
  // Both are 1 for a small radius, where the sum is then the exact one.
  const groups = grouped(weights, Math.max(1, Math.floor(radius / 12)));
  const step = Math.max(1, Math.floor(radius / 20));
  const first = clamped ? top : 0;
  const last = clamped ? bottom : height - 1;
  /** One column as far as any row reaches, premultiplied and 255 times as large. */
  const rows = height + radius * 2;
  const column = new Int32Array(rows * 4);
  /** What the column adds up to above each row. */
  const above = new Int32Array((rows + 1) * 4);
  const pixel = new Float64Array(4);
  const anchors = new Float64Array((Math.ceil((last - first) / step) + 1) * 4);

  /** The sum for row `y`, in groups of rows. */
  const coarse = (y: number, into: Float64Array, at: number) => {
    for (let c = 0; c < 4; c++) {
      let sum = 0;
      for (const { from, to, weight } of groups) {
        sum += weight * (above[(y + to) * 4 + c]! - above[(y + from) * 4 + c]!);
      }
      into[at + c] = sum / 255;
    }
  };
  /** The same sum, row by row. */
  const exact = (y: number) => {
    for (let c = 0; c < 4; c++) {
      let sum = 0;
      for (let s = 0; s < weights.length; s++) {
        sum += weights[s]! * column[(y + s) * 4 + c]!;
      }
      pixel[c] = sum / 255;
    }
  };

  for (let x = 0; x < width; x++) {
    column.fill(0);
    let empty = true;
    for (let i = 0; i < rows; i++) {
      let y = i - radius;
      if (clamped) y = Math.min(bottom, Math.max(top, y));
      else if (y < 0 || y >= height) continue;
      const at = (y * width + x) * 4;
      const a = src[at + 3]!;
      if (a === 0) continue;
      empty = false;
      column[i * 4] = src[at]! * a;
      column[i * 4 + 1] = src[at + 1]! * a;
      column[i * 4 + 2] = src[at + 2]! * a;
      column[i * 4 + 3] = a * 255;
    }
    if (empty) continue;
    for (let i = 0; i < rows * 4; i++) above[i + 4] = above[i]! + column[i]!;

    // Row `y` reaches the column's rows `y` to `y + radius * 2`.
    for (let i = 0; i * 4 < anchors.length; i++) {
      coarse(Math.min(last, first + i * step), anchors, i * 4);
    }
    for (let y = first; y <= last; y++) {
      if (above[(y + weights.length) * 4 + 3] === above[y * 4 + 3]) continue;
      const before = Math.floor((y - first) / step);
      const from = first + before * step;
      const to = Math.min(last, from + step);
      const part = to > from ? (y - from) / (to - from) : 0;
      const next = part > 0 ? before + 1 : before;
      for (let c = 0; c < 4; c++) {
        const low = anchors[before * 4 + c]!;
        pixel[c] = low + (anchors[next * 4 + c]! - low) * part;
      }
      if (pixel[3]! < faint) exact(y);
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
