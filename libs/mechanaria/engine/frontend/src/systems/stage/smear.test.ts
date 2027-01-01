import { describe, expect, it } from "vitest";
import { smear } from "./smear.ts";

/** The sum as it was before: every row for every pixel. */
function exactly(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
  { clamped, top, bottom }: { clamped: boolean; top: number; bottom: number },
) {
  const sigma = Math.max(1, radius * 0.45);
  const weights = new Float32Array(radius * 2 + 1);
  let total = 0;
  for (let i = -radius; i <= radius; i++) {
    const w = Math.exp(-(i * i) / (2 * sigma * sigma));
    weights[i + radius] = w;
    total += w;
  }
  const out = new Uint8Array(width * height * 4);
  for (let y = clamped ? top : 0; y <= (clamped ? bottom : height - 1); y++) {
    for (let x = 0; x < width; x++) {
      const sum = [0, 0, 0, 0];
      for (let s = -radius; s <= radius; s++) {
        let sy = y + s;
        if (clamped) sy = Math.min(bottom, Math.max(top, sy));
        else if (sy < 0 || sy >= height) continue;
        const w = weights[s + radius]! / total;
        const at = (sy * width + x) * 4;
        const a = src[at + 3]! / 255;
        for (let c = 0; c < 3; c++) sum[c]! += w * (src[at + c]! / 255) * a;
        sum[3]! += w * a;
      }
      const alpha = Math.min(255, Math.round(sum[3]! * 255));
      if (alpha === 0) continue;
      const at = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) {
        out[at + c] = Math.min(alpha, Math.round(sum[c]! * 255));
      }
      out[at + 3] = alpha;
    }
  }
  return out;
}

/** The columns and rows that hold anything, as the picture is trimmed to them. */
function trimmed(data: Uint8Array, width: number) {
  const columns: number[] = [];
  const rows: number[] = [];
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] === 0) continue;
    const pixel = (i - 3) / 4;
    columns.push(pixel % width);
    rows.push(Math.floor(pixel / width));
  }
  return [columns, rows].map((all) => [Math.min(...all), Math.max(...all)]);
}

/** A picture with `radius` empty rows above and below it, as the blur draws it. */
function picture(
  width: number,
  shown: number,
  radius: number,
  alpha: (x: number, y: number) => number,
) {
  const height = shown + radius * 2;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < shown; y++) {
    for (let x = 0; x < width; x++) {
      const at = ((y + radius) * width + x) * 4;
      data[at] = (x * 37) % 256;
      data[at + 1] = y % 9 < 4 ? 255 : 0;
      data[at + 2] = 200;
      data[at + 3] = alpha(x, y);
    }
  }
  return { data, width, height, top: radius, bottom: radius + shown - 1 };
}

/** A disc with a soft rim in the middle of `width` × `height`. */
const disc = (width: number, height: number) => (x: number, y: number) =>
  255 *
  Math.min(
    1,
    Math.max(0, 3 - 3 * Math.hypot((x * 2) / width - 1, (y * 2) / height - 1)),
  );
/** Sharp stripes, which group badly if anything does. */
const stripes = (x: number, y: number) => ((y + x) % 23 < 11 ? 255 : 0);
/** One solid row in every `period`. */
const lines = (period: number) => (_x: number, y: number) =>
  y % period === 0 ? 255 : 0;
/** Such rows that move by one half way down, against anything that groups rows. */
const shifted = (period: number, at: number) => (_x: number, y: number) =>
  (y + (y < at ? 0 : 1)) % period === 0 ? 255 : 0;
/** Barely there, so that the ends of the blur decide what is trimmed. */
const faintSpot = (x: number, y: number) =>
  y >= 20 && y < 30 && x > 3 ? 40 : 0;

describe("the blur of a symbol's picture", () => {
  it.each([
    ["soft edges, a large radius", 40, 96, 93, disc(40, 96), false],
    ["a small radius", 32, 40, 5, disc(32, 40), false],
    ["a radius at the first grouping", 32, 60, 24, stripes, false],
    ["sharp stripes, a large radius", 24, 200, 93, stripes, false],
    ["a tall picture", 16, 300, 60, disc(16, 300), false],
    ["a wide picture", 200, 24, 60, disc(200, 24), false],
    ["a faint spot", 24, 40, 40, faintSpot, false],
    ["every second row", 2, 58, 24, lines(2), false],
    ["every third row", 2, 90, 36, lines(3), false],
    ["every fifth row", 2, 150, 60, lines(5), false],
    ["stripes that shift, a radius of 24", 2, 96, 24, shifted(2, 48), false],
    ["stripes that shift, a radius of 84", 2, 336, 84, shifted(7, 168), false],
    ["a radius under 5", 24, 40, 3, disc(24, 40), false],
    ["opaque edges, fewer rows than a step", 24, 2, 60, () => 255, true],
    ["opaque edges", 24, 80, 93, () => 255, true],
    ["opaque edges over stripes", 24, 150, 47, stripes, true],
  ] as const)(
    "is the exact sum to within 1 of 255: %s",
    (_name, width, shown, radius, alpha, clamped) => {
      const { data, height, top, bottom } = picture(
        width,
        shown,
        radius,
        alpha,
      );
      const edges = { clamped, top, bottom };
      const made = smear(data, width, height, radius, edges);
      const wanted = exactly(data, width, height, radius, edges);
      let farthest = 0;
      for (let i = 0; i < wanted.length; i++) {
        farthest = Math.max(farthest, Math.abs(made[i]! - wanted[i]!));
      }
      expect(farthest).toBeLessThanOrEqual(1);
      const bounds = trimmed(wanted, width);
      // A picture with nothing in it would agree with anything.
      expect(bounds.flat().every(Number.isFinite)).toBe(true);
      expect(trimmed(made, width)).toEqual(bounds);
    },
  );
});
