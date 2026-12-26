import type { Dimensions, Region } from '../contracts/index.ts';

// Local means from summed rows and columns. A sliding window avoids tile
// boundaries in both the guide and the final blend.
type Support = { distance: Uint8Array; fraction: Float32Array };
function average({ width, height }: Dimensions, sample: (i: number) => number, support?: Support) {
  const pitch = width + 1;
  const integral = new Uint32Array(pitch * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!support || support.distance[i]) row += sample(i);
      const p = y * pitch + x + 1;
      integral[p + pitch] = integral[p]! + row;
    }
  }
  const result = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const top = Math.max(0, y - 16), bottom = Math.min(height, y + 17);
    for (let x = 0; x < width; x++) {
      const left = Math.max(0, x - 16), right = Math.min(width, x + 17);
      const sum = integral[bottom * pitch + right]! - integral[bottom * pitch + left]!
        - integral[top * pitch + right]! + integral[top * pitch + left]!;
      const i = y * width + x;
      const count = Math.round((bottom - top) * (right - left) * (support?.fraction[i] ?? 1));
      result[i] = count ? sum / count : 0;
    }
  }
  return result;
}

// A row repeated across a wall has high contrast in only one direction.
// Clip large steps so one strong edge cannot stand in for texture.
function texture(pixels: Uint8Array, size: Dimensions, support: Support) {
  function difference(i: number, j: number) {
    if (!support.distance[j / 4]) return 0;
    return Math.min(40, Math.max(Math.abs(pixels[i]! - pixels[j]!),
      Math.abs(pixels[i + 1]! - pixels[j + 1]!), Math.abs(pixels[i + 2]! - pixels[j + 2]!)));
  }
  const across = average(size, i => i % size.width ? difference(i * 4, (i - 1) * 4) : 0, support);
  const down = average(size, i => i >= size.width ? difference(i * 4, (i - size.width) * 4) : 0, support);
  return across.map((a, i) => Math.min(a, down[i]!));
}

// Look for repeated peaks and troughs, so a single horizon or a smooth
// gradient doesn't count as banding. The sign records the changing axis.
function bands(pixels: Uint8Array, size: Dimensions, support: Support, wide = false) {
  const { width, height } = size;
  function peak(i: number, step: number) {
    if (!support.distance[i - step] || !support.distance[i + step]) return 0;
    let strength = 0;
    for (let j = 4 * i; j < 4 * i + 3; j++) {
      const a = pixels[j]! - pixels[j - 4 * step]!, b = pixels[j]! - pixels[j + 4 * step]!;
      if (a * b > 0) strength = Math.max(strength, Math.min(Math.abs(a), Math.abs(b)));
    }
    return Math.min(40, strength);
  }
  function contrast(i: number, margin: number, step: number) {
    if (wide) return margin >= 24 ? peak(i, 24 * step) : 0;
    return Math.max(margin >= 2 ? peak(i, 2 * step) : 0, margin >= 6 ? peak(i, 6 * step) : 0,
      margin >= 12 ? peak(i, 12 * step) : 0);
  }
  return average(size, i => {
    const x = i % width, y = Math.floor(i / width);
    // Offset signed differences for the unsigned integral image.
    return 40 + contrast(i, Math.min(x, width - x - 1), 1)
      - contrast(i, Math.min(y, height - y - 1), width);
  }, support).map(n => n - 40);
}

// Check each projection separately. Averaging competing directions
// first could hide a row of real mullions behind a horizontal course.
export function directionalSupport(rows: Uint8Array, columns: Uint8Array, sample: Uint8Array,
  size: Dimensions, distance: Uint8Array) {
  const support = { distance, fraction: average(size, i => distance[i] ? 1 : 0) };
  const weak = texture(sample, size, support);
  const axis = new Int8Array(distance.length), rejected = new Uint8Array(distance.length);
  for (const wide of [false, true]) {
    const observed = bands(sample, size, support, wide);
    let across: Float32Array | undefined, down: Float32Array | undefined;
    for (let i = 0; i < distance.length; i++) {
      const contrast = observed[i]!;
      if (!distance[i] || weak[i]! >= 1.5 || Math.abs(contrast) < (wide ? 16 : 8)) continue;
      const vertical = contrast > 0;
      const reference = vertical ? (across ??= bands(columns, size, support, wide))
        : (down ??= bands(rows, size, support, wide));
      const evidence = (vertical ? columns : rows)[i * 4 + 3];
      if (evidence && Math.sign(contrast) * reference[i]! >= Math.abs(contrast) * 0.7) axis[i] = Math.sign(contrast);
      else rejected[i] = 1;
    }
  }
  return { axis, rejected };
}

// Distance to retained artwork, capped at the seam radius. Neither the
// canvas edge nor an overlapping rectangle creates an internal seam.
export function distances({ width, height }: Dimensions, regions: Region[], cap = 9) {
  const distance = new Uint8Array(width * height);
  for (const r of regions) {
    for (let y = r.y; y < r.y + r.height; y++) distance.fill(cap, y * width + r.x, y * width + r.x + r.width);
  }
  return propagate(distance, width);
}

export function propagate(distance: Uint8Array, width: number) {
  for (let i = 0; i < distance.length; i++) {
    if (i % width) distance[i] = Math.min(distance[i]!, distance[i - 1]! + 1);
    if (i >= width) distance[i] = Math.min(distance[i]!, distance[i - width]! + 1);
  }
  for (let i = distance.length - 1; i >= 0; i--) {
    if (i % width < width - 1) distance[i] = Math.min(distance[i]!, distance[i + 1]! + 1);
    if (i + width < distance.length) distance[i] = Math.min(distance[i]!, distance[i + width]! + 1);
  }
  return distance;
}
