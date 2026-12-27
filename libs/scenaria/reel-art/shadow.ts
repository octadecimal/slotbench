import type { Dimensions } from '../contracts/index.ts';

export type SymbolShadowSettings = {
  offsetX?: number;
  offsetY?: number;
  sigma?: number;
  opacity?: number;
  color?: readonly [number, number, number];
};

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function blurPlane(plane: Float32Array, { width, height }: Dimensions, sigma: number): Float32Array {
  if (sigma <= 0) return plane;
  const radius = Math.ceil(sigma * 3);
  const kernel = new Float32Array(radius + 1);
  let total = 0;
  for (let i = 0; i <= radius; i++) {
    const w = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel[i] = w;
    total += i === 0 ? w : 2 * w;
  }
  for (let i = 0; i <= radius; i++) kernel[i] = kernel[i]! / total;

  const horizontal = new Float32Array(plane.length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let sum = plane[row + x]! * kernel[0]!;
      for (let k = 1; k <= radius; k++) {
        const w = kernel[k]!;
        const left = x - k >= 0 ? plane[row + x - k]! : 0;
        const right = x + k < width ? plane[row + x + k]! : 0;
        sum += (left + right) * w;
      }
      horizontal[row + x] = sum;
    }
  }

  const vertical = new Float32Array(plane.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = horizontal[y * width + x]! * kernel[0]!;
      for (let k = 1; k <= radius; k++) {
        const w = kernel[k]!;
        const up = y - k >= 0 ? horizontal[(y - k) * width + x]! : 0;
        const down = y + k < height ? horizontal[(y + k) * width + x]! : 0;
        sum += (up + down) * w;
      }
      vertical[y * width + x] = sum;
    }
  }
  return vertical;
}

function sampleAlpha(rgba: Uint8Array, width: number, height: number, x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const at = (ix: number, iy: number) =>
    ix >= 0 && iy >= 0 && ix < width && iy < height ? rgba[(iy * width + ix) * 4 + 3]! / 255 : 0;
  const top = at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx;
  const bottom = at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx;
  return top * (1 - fy) + bottom * fy;
}

/**
 * Draw a soft shadow for a symbol, keeping the exact dimensions of the symbol's RGBA image.
 */
export function drawSymbolShadow(
  rgba: Uint8Array,
  size: Dimensions,
  {
    offsetX = 0,
    offsetY = 6,
    sigma = 4,
    opacity = 0.45,
    color = [0, 0, 0],
  }: SymbolShadowSettings = {},
): Uint8Array {
  const { width, height } = size;
  if (rgba.length !== width * height * 4) {
    throw new RangeError('Expected RGBA image matching symbol dimensions');
  }
  const strength = clamp(opacity, 0, 1);
  const out = new Uint8Array(rgba.length);
  if (strength <= 0) return out;

  const shifted = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      shifted[y * width + x] = sampleAlpha(rgba, width, height, x - offsetX, y - offsetY);
    }
  }

  const blurred = blurPlane(shifted, size, Math.max(0, sigma));
  for (let i = 0; i < blurred.length; i++) {
    const a = Math.round(clamp(blurred[i]! * strength, 0, 1) * 255);
    if (a <= 0) continue;
    const p = i * 4;
    out[p] = color[0];
    out[p + 1] = color[1];
    out[p + 2] = color[2];
    out[p + 3] = a;
  }
  return out;
}
