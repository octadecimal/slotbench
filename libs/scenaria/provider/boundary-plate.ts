import type { Dimensions, Region } from '../contracts/index.ts';
import { directionalSupport, distances, propagate } from './registered-plate.ts';

const clamp = (n: number, limit: number) => Math.min(limit, Math.max(-limit, n));
const byte = (n: number) => Math.round(Math.min(255, Math.max(0, n)));
const ramp = 12;

// An endpoint sees only a contiguous strip of retained pixels. Estimate
// its color along the direction of travel, preserving crosswise features
// such as courses of stone. Never reflect the strip back into the gap.
function endpoint(source: Uint8Array, offset: number, step: number, length: number) {
  // Stop at an object boundary instead of stretching its color across
  // an otherwise continuous wall.
  let count = 1;
  while (count < Math.min(12, length)) {
    const j = 4 * (offset + step * count);
    if (Math.max(...[0, 1, 2].map(c => Math.abs(source[j + c]! - source[4 * offset + c]!))) > 48) break;
    count++;
  }
  const mean = [0, 0, 0], edge = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    let sum = 0;
    for (let d = 0; d < count; d++) sum += source[4 * (offset + step * d) + c]!;
    mean[c] = sum / count;
    const color = source[4 * offset + c]!;
    const slope = (color - mean[c]!) * 2 / Math.max(count - 1, 1);
    edge[c] = color + clamp(slope, 4);
  }
  // Continue short repeating texture only if eight observed pixels
  // agree with a nearby segment. Bound its amplitude so an
  // object or strong edge cannot be tiled into the interior.
  const read = (d: number, c: number) => source[4 * (offset + step * d) + c]!;
  let period = 0, best = 3;
  for (let lag = 2; lag <= Math.min(12, length - 8); lag++) {
    let error = 0;
    for (let k = 0; k < 8; k++) {
      for (let c = 0; c < 3; c++) error += Math.abs(read(k, c) - read(k + lag, c));
    }
    if (error / 24 < best) {
      best = error / 24;
      period = lag;
    }
  }
  function continuation(d: number, c: number) {
    if (!period || d > 16) return edge[c]!;
    return mean[c]! + clamp(read(period - 1 - (d - 1) % period, c) - mean[c]!, 8);
  }
  return { mean, continuation };
}

// When neighboring runs change endpoints, the two independent projections
// can leave a step extending from an inside corner. Diffuse only around
// these joins. Hold the first masked pixel and all retained pixels fixed.
function smoothCorners(guide: Uint8Array, depth: Uint8Array, joins: Uint8Array, width: number) {
  if (!joins.includes(0)) return;
  propagate(joins, width);
  const active = new Uint32Array(depth.length);
  let count = 0;
  for (let i = 0; i < depth.length; i++) {
    if (depth[i]! > 1 && joins[i]! < ramp) active[count++] = i;
  }
  const field = new Float32Array(depth.length);
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < depth.length; i++) field[i] = guide[i * 4 + c]!;
    // Alternate sweep directions so neither side dominates the join.
    for (let pass = 0; pass < 12; pass++) {
      for (let k = 0; k < count; k++) {
        const i = active[pass % 2 ? count - k - 1 : k]!;
        const x = i % width, v = field[i]!;
        field[i] = ((x ? field[i - 1]! : v) + (x < width - 1 ? field[i + 1]! : v)
          + (field[i - width] ?? v) + (field[i + width] ?? v)) / 4;
      }
    }
    for (let k = 0; k < count; k++) {
      const i = active[k]!, j = i * 4 + c;
      guide[j] = byte(field[i]! + (guide[j]! - field[i]!) * (joins[i]! / ramp) ** 2);
    }
  }
}

// Estimate each run independently from its two ends. Opposing strips
// with matching colors can carry structure across a long gap. A nearby
// edge still controls the join even when the far end disagrees.
export function boundaryGuide(source: Uint8Array, { width, height }: Dimensions, regions: Region[], openEnds?: Int8Array) {
  const guide = new Uint8Array(source);
  const area = width * height;
  const depth = distances({ width, height }, regions, ramp + 1);
  const weak = new Uint8Array(area);
  const joins = new Uint8Array(area).fill(ramp);
  const weight = new Float32Array(area);
  let seam: Float32Array | undefined;
  const rows = new Uint8Array(source.length), columns = new Uint8Array(source.length);
  function extend(lines: number, length: number, stride: number, step: number, fallback = false) {
    const input = fallback ? guide : source;
    const projection = step === 1 ? rows : columns;
    const starts = new Uint16Array(length), ends = new Uint16Array(length);
    for (let line = 0; line < lines; line++) {
      const index = (x: number) => line * stride + x * step;
      const missing = (x: number) => depth[index(x)] && (!fallback || !weight[index(x)]);
      for (let x = 0; x < length;) {
        if (!missing(x)) { x++; continue; }
        const lo = x;
        while (x < length && missing(x)) x++;
        const hi = x;
        let before = 0, after = 0;
        while (before < 20 && lo > before && !missing(lo - before - 1)) before++;
        while (after < 20 && hi + after < length && !missing(hi + after)) after++;
        const shortLeft = before < 8, shortRight = after < 8;
        if (!fallback) {
          // A neighboring removal can shorten a donor strip even when
          // the endpoint itself stays put. Reserve a bit for each flag.
          const start = lo * 2 + Number(shortLeft), end = hi * 2 + Number(shortRight);
          for (let p = lo; p < hi; p++) {
            const i = index(p);
            // Count missing ends across both axes for the v6 guide.
            // A short retained strip is only usable for the seam.
            if (openEnds) {
              if ((before && shortLeft) || (after && shortRight)) openEnds[i] = -1;
              else if (openEnds[i]! >= 0) openEnds[i]! += Number(!before) + Number(!after);
            }
            if (line && depth[i - stride] && (starts[p] !== start || ends[p] !== end)) joins[i] = joins[i - stride] = 0;
            starts[p] = start;
            ends[p] = end;
          }
        }
        if (!lo && hi === length) continue;
        const left = before ? endpoint(input, index(lo - 1), -step, before) : undefined;
        const right = after ? endpoint(input, index(hi), step, after) : undefined;
        const a = left ?? right!, b = right ?? left!;
        const difference = Math.max(...a.mean.map((v, c) => Math.abs(v - b.mean[c]!)));
        // A sliver between two removals can carry the color of a cut
        // object. Honor it at the seam but let longer strips set the base.
        const reliable = !shortLeft && !shortRight;
        const seamOnly = shortLeft && shortRight;
        if (seamOnly && fallback) continue;
        const confidence = reliable ? 1 / (1 + (difference / 28) ** 2) : 0.12;
        const uncertain = (seamOnly && (!left || !right)) || (!reliable && difference >= 24);
        for (let p = lo; p < hi; p++) {
          const i = index(p);
          const start = p - lo + 1, end = hi - p;
          const d = Math.min(left ? start : Infinity, right ? end : Infinity);
          if (uncertain) weak[i] = 1;
          const t = start / (start + end);
          // Without a long strip this axis can only supply the seam.
          // Keep its votes separate so the perpendicular pass and the
          // fallback cannot carry them back into the interior.
          if (seamOnly) {
            if (d > ramp) continue;
            seam ??= new Float32Array(source.length);
            const w = (ramp + 1 - d) / d;
            for (let c = 0; c < 3; c++) {
              const j = i * 4 + c;
              const edge = a.continuation(start, c) * (1 - t) + b.continuation(end, c) * t;
              seam[j] = seam[j]! + w * edge;
            }
            seam[i * 4 + 3] = seam[i * 4 + 3]! + w;
            continue;
          }
          const interior = shortLeft === shortRight ? t : Number(shortLeft);
          const near = 1 / (1 + ((d - 1) / 7) ** 2);
          const w = confidence + 10 * near / d;
          if (!fallback && confidence >= 0.5) projection[i * 4 + 3] = 255;
          for (let c = 0; c < 3; c++) {
            const j = i * 4 + c;
            const low = a.mean[c]! * (1 - interior) + b.mean[c]! * interior;
            projection[j] = byte(low);
            const edge = a.continuation(start, c) * (1 - t) + b.continuation(end, c) * t;
            const value = low + near * (edge - low);
            guide[j] = byte((weight[i]! * guide[j]! + w * value) / (weight[i]! + w));
          }
          weight[i] = weight[i]! + w;
        }
      }
    }
  }
  extend(height, width, width, 1);
  extend(width, height, 1, width);
  // A full-width row intersecting a full-height column has no direct
  // neighbor on either axis. Interpolate the already cleared endpoints.
  let fallback = false;
  for (let i = 0; i < area; i++) {
    if (depth[i] && !weight[i]) {
      weak[i] = 1;
      fallback = true;
    }
  }
  if (fallback) extend(height, width, width, 1, true);
  for (let i = 0; i < area; i++) {
    if (!depth[i]) continue;
    if (!weight[i]) guide.fill(128, i * 4, i * 4 + 3);
    const w = seam?.[i * 4 + 3];
    if (seam && w) {
      const base = Math.max(1, weight[i]!);
      for (let j = i * 4; j < i * 4 + 3; j++) guide[j] = byte((guide[j]! * base + seam[j]!) / (base + w));
    }
    guide[i * 4 + 3] = 0;
  }
  smoothCorners(guide, depth, joins, width);
  return { guide, depth, rows, columns, weak };
}

// Mask-normalized low pass of the sampler's change. Subtracting this
// field keeps the original lighting and structure, while allowing new
// local texture. Exterior decoder drift cannot bleed into the result.
function meanShift({ width, height }: Dimensions, depth: Uint8Array, read: (i: number) => number) {
  const pitch = width + 1;
  const sum = new Int32Array(pitch * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (depth[i]) row += read(i);
      const p = y * pitch + x + 1;
      sum[p + pitch] = sum[p]! + row;
    }
  }
  return (x: number, y: number) => {
    const left = Math.max(0, x - 5), right = Math.min(width, x + 6);
    const top = Math.max(0, y - 5) * pitch, bottom = Math.min(height, y + 6) * pitch;
    return sum[bottom + right]! - sum[bottom + left]! - sum[top + right]! + sum[top + left]!;
  };
}

export function boundaryPlate(input: ReturnType<typeof boundaryGuide>, sample: Uint8Array,
  size: Dimensions, regions: Region[]) {
  const { depth, rows, columns } = input;
  const repairedRegions: number[] = [], uncertainRegions: number[] = [];
  if (!depth.includes(0)) return { pixels: sample, repairedRegions, uncertainRegions: regions.map((_, i) => i) };
  const { axis, rejected: suspect } = directionalSupport(rows, columns, sample, size, depth);
  const guide = new Uint8Array(input.guide);
  for (let i = 0; i < axis.length; i++) {
    if (!axis[i] || suspect[i]) continue;
    const projection = axis[i]! > 0 ? columns : rows;
    for (let j = 4 * i; j < 4 * i + 3; j++) guide[j] = projection[j]!;
  }
  const pixels = new Uint8Array(input.guide);
  const repaired = new Uint8Array(depth.length);
  const count = meanShift(size, depth, () => 1);
  const shift = [0, 1, 2].map(c => meanShift(size, depth, i => sample[4 * i + c]! - guide[4 * i + c]!));
  for (let i = 0; i < depth.length; i++) {
    const distance = depth[i]!;
    if (!distance) continue;
    const x = i % size.width, y = Math.floor(i / size.width);
    const n = count(x, y);
    let drift = 0;
    for (let c = 0; c < 3; c++) drift = Math.max(drift, Math.abs(shift[c]!(x, y) / n));
    // Keep small lighting variations when both sources agree. A new
    // palette or solid object is poor evidence even for surface texture.
    const trust = suspect[i] ? 0 : 1 / (1 + (drift / 28) ** 4);
    const lighting = 1 / (1 + (drift / 18) ** 4);
    const seam = (distance - 1) / ramp;
    for (let c = 0; c < 3; c++) {
      const j = i * 4 + c;
      const mean = shift[c]!(x, y) / n;
      const residual = sample[j]! - guide[j]! - mean;
      const correction = guide[j]! - pixels[j]! + trust * (clamp(residual, 24) + mean * lighting);
      pixels[j] = byte(pixels[j]! + seam * correction);
      if (Math.abs(pixels[j]! - sample[j]!) >= 24) repaired[i] = 1;
    }
    pixels[4 * i + 3] = sample[4 * i + 3]!;
    if (drift >= 48 || input.weak[i]) suspect[i] = 1;
  }
  for (const [index, region] of regions.entries()) {
    let changed = 0, uncertain = false;
    for (let y = region.y; y < region.y + region.height; y++) {
      for (let x = region.x; x < region.x + region.width; x++) {
        const i = y * size.width + x;
        changed += repaired[i]!;
        if (suspect[i]) uncertain = true;
      }
    }
    if (uncertain) uncertainRegions.push(index);
    if (changed > region.width * region.height * 0.05) repairedRegions.push(index);
  }
  return { pixels, repairedRegions, uncertainRegions };
}
