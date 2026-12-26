import type { Dimensions, Region } from '../contracts/index.ts';
import { boundaryGuide } from './boundary-plate.ts';
import { aroundInterior } from './plate-opening.ts';

type Axis = {
  length: number; across: number; step: number; stride: number;
};

// A distant repeated edge is only a reason to inspect an unsupported
// continuation. Never use it as a source of color for a different gap.
function distantEdges(source: Uint8Array, mask: Uint8Array, axis: Axis) {
  const { length, across, step, stride } = axis;
  const light = (p: number) => source[p * 4]! + 2 * source[p * 4 + 1]! + source[p * 4 + 2]!;
  const edges = new Uint8Array(length);
  for (let line = 1; line < length; line++) {
    let count = 0, rise = 0, fall = 0;
    for (let j = 0; j < across; j++) {
      const p = line * step + j * stride;
      if (mask[p] || mask[p - step]) continue;
      const d = light(p) - light(p - step);
      if (d >= 4 * 16) rise++;
      if (d <= -4 * 16) fall++;
      count++;
    }
    if (count >= Math.max(8, across / 10) && Math.max(rise, fall) >= count / 2) edges[line] = 1;
  }
  return edges;
}

// Measure a row or column change only where both pixels are retained
// and contiguous with this gap. Stop at the next removal or canvas edge.
function donor(source: Uint8Array, mask: Uint8Array, start: number, step: number, stride: number, limit: number) {
  const values: number[][] = [[], [], []];
  let count = 0;
  for (; count < Math.min(20, limit); count++) {
    const p = start + count * stride;
    if (mask[p] || mask[p - step]) break;
    for (let c = 0; c < 3; c++) values[c]!.push(source[4 * p + c]! - source[4 * (p - step) + c]!);
  }
  if (count < 8) return;
  const rgb = values.map(channel => {
    channel.sort((a, b) => a - b);
    const trim = Math.floor(count / 5);
    let sum = 0;
    for (let i = trim; i < count - trim; i++) sum += channel[i]!;
    return sum / (count - 2 * trim);
  });
  return { count, rgb, light: (rgb[0]! + 2 * rgb[1]! + rgb[2]!) / 4 };
}

// Require a sustained run on a one-sided gap. Divide a quarter of the
// gap width (16–96 pixels) into consecutive strips at least eight wide.
function strips(lo: number, hi: number, across: number) {
  if (lo && hi < across) return [
    { start: lo - 1, direction: -1, limit: lo },
    { start: hi, direction: 1, limit: across - hi },
  ];
  const span = Math.min(96, Math.max(16, Math.ceil((hi - lo) / 4)));
  const count = Math.floor(span / 8);
  const direction = lo ? -1 : 1;
  return Array.from({ length: count }, (_, i) => {
    const offset = Math.floor(span * i / count);
    const start = (lo ? lo - 1 : hi) + direction * offset;
    const end = Math.floor(span * (i + 1) / count);
    const limit = end <= (lo || across - hi) ? end - offset : 0;
    return { start, direction, limit };
  });
}

// The two edges of a thin molding count as a single feature.
function separated(lines: number[]) {
  return lines.length >= 2 && lines.at(-1)! - lines[0]! >= 4;
}

function profile(source: Uint8Array, mask: Uint8Array, axis: Axis, distant: Uint8Array,
  from: number, to: number, lo: number, hi: number) {
  const { length, across, step, stride } = axis;
  const begin = Math.max(0, from - 1), end = Math.min(length, to + 1);
  const rgb = Array.from({ length: 3 }, () => new Float32Array(end - begin));
  const edges = new Uint8Array(end - begin);
  const samples = strips(lo, hi, across);
  const oneSided = lo === 0 || hi === across;
  const matches: number[] = [], conflicts: number[] = [], remote: number[] = [];
  let blocked = false;
  for (let line = begin + 1; line < end; line++) {
    const i = line - begin;
    const inside = line > from && line < to;
    if (inside && distant[line]) remote.push(line);
    const values = [];
    for (const { start, direction, limit } of samples) {
      const sample = donor(source, mask, line * step + start * stride, step, direction * stride, limit);
      if (!sample || (oneSided && sample.count < limit)) break;
      values.push(sample);
    }
    const strong = values.some(v => Math.abs(v.light) >= 16);
    const missing = values.length !== samples.length;
    if (missing) blocked = true;
    let disagree = missing && strong;
    for (let c = 0; c < 3; c++) {
      let min = Infinity, max = -Infinity, sum = 0;
      for (const v of values) {
        const d = v.rgb[c]!;
        min = Math.min(min, d);
        max = Math.max(max, d);
        sum += d;
      }
      if ((max >= 16 && min < 8) || (min <= -16 && max > -8)) disagree = true;
      if (max >= 16 || min <= -16) edges[i] = 1;
      if (!missing) rgb[c]![i] = sum / values.length;
    }
    if (disagree) {
      for (const channel of rgb) channel[i] = 0;
      if (inside) conflicts.push(line);
    } else if (inside && strong) matches.push(line);
  }
  const supported = separated(matches) && matches.length >= 2 * conflicts.length;
  // Keep gentle lighting changes, but never integrate a rejected edge
  // just because the perpendicular direction has enough support.
  for (const channel of rgb) {
    for (let i = 1; i < channel.length; i++) {
      channel[i] = channel[i - 1]! + (!supported && edges[i] ? 0 : channel[i]!);
    }
  }
  return { begin, length: end - begin, rgb, supported, blocked,
    weak: separated(conflicts) || (!supported && separated(remote)) };
}

// Extend the remaining illumination as a harmonic field with fixed
// exterior values. Start coarse so opposite edges influence even a large
// opening, then resolve the actual mask and its corners at full size.
function extend(field: Float32Array, mask: Uint8Array, width: number, height: number, levels: number, minSize = 40) {
  if (levels && width >= minSize && height >= minSize) {
    const w = Math.ceil(width / 2), h = Math.ceil(height / 2);
    const low = new Float32Array(w * h), holes = new Uint8Array(w * h);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        const j = (y >> 1) * w + (x >> 1);
        low[j]! += field[i]!;
        if (mask[i]) holes[j]!++;
      }
    }
    for (let i = 0; i < low.length; i++) {
      const n = Math.min(width - 2 * (i % w), 2) * Math.min(height - 2 * Math.floor(i / w), 2);
      low[i]! /= n;
      holes[i] = Number(holes[i] === n);
    }
    extend(low, holes, w, h, levels - 1, minSize);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        if (mask[i]) field[i] = low[(y >> 1) * w + (x >> 1)]!;
      }
    }
  }
  for (let pass = 0; pass < 8; pass++) {
    for (let k = 0; k < field.length; k++) {
      const i = pass % 2 ? field.length - 1 - k : k;
      if (!mask[i]) continue;
      const x = i % width, v = field[i]!;
      field[i] = ((x ? field[i - 1]! : v) + (x < width - 1 ? field[i + 1]! : v)
        + (field[i - width] ?? v) + (field[i + width] ?? v)) / 4;
    }
  }
}

// Find real edges across a gap in the union, even when the ends belong
// to different rectangles. Test the two neighboring lines together.
function anchorEdges(source: Uint8Array, input: ReturnType<typeof boundaryGuide>, mask: Uint8Array,
  axis: Axis, projection: Uint8Array) {
  const { length, across, step, stride } = axis;
  const { depth, guide } = input;
  for (let line = 1; line < length; line++) {
    const index = (p: number) => line * step + p * stride;
    for (let p = 0; p < across;) {
      if (!depth[index(p)] || !depth[index(p) - step]) { p++; continue; }
      const lo = p;
      while (p < across && depth[index(p)] && depth[index(p) - step]) p++;
      if (!lo && p === across) continue;
      const oneSided = !lo || p === across;
      let sign = 0;
      const supported = strips(lo, p, across).every(({ start, direction, limit }) => {
        const edge = donor(source, depth, index(start), step, direction * stride, limit);
        if (!edge || (oneSided && edge.count < limit) || Math.abs(edge.light) < 16) return false;
        sign ||= Math.sign(edge.light);
        return sign === Math.sign(edge.light);
      });
      if (!supported) continue;
      for (let j = lo; j < p; j++) {
        for (const i of [index(j), index(j) - step]) {
          if (!mask[i]) continue;
          mask[i] = 0;
          guide.set(projection.subarray(4 * i, 4 * i + 3), 4 * i);
          projection[4 * i + 3] = 255;
        }
      }
    }
  }
}

// A horizon has color on both sides of the step. Pinning just its edge
// leaves a wire across a blurred field. Estimate the broad changes in
// light from the clear span and interpolate through the concealed rim.
function illumination(source: Uint8Array, depth: Uint8Array, size: Dimensions, keep: Region, channel: number) {
  const level = new Float32Array(size.height);
  let last = -1;
  for (let y = 0; y < size.height; y++) {
    let sum = 0, count = 0;
    for (let x = keep.x; x < keep.x + keep.width; x++) {
      const i = y * size.width + x;
      if (depth[i]) continue;
      sum += source[4 * i + channel]!;
      count++;
    }
    if (count < keep.width / 2) continue;
    level[y] = sum / count;
    if (last < 0) level.fill(level[y]!, 0, y);
    else for (let j = last + 1; j < y; j++) {
      level[j] = level[last]! + (level[y]! - level[last]!) * (j - last) / (y - last);
    }
    last = y;
  }
  if (last >= 0) level.fill(level[last]!, last + 1);
  return level;
}

// Carry only fine variation from the revealed surface on this same row.
// The high pass discards its palette, and a flat surface contributes zero.
// Stop at the far edge of the opening instead of tiling a narrow strip.
function surfaceDetail(source: Uint8Array, depth: Uint8Array, size: Dimensions, keep: Region, i: number, c: number) {
  const x = i % size.width, y = Math.floor(i / size.width);
  if (y < keep.y || y >= keep.y + keep.height) return 0;
  const right = keep.x + keep.width;
  const distance = x < keep.x ? keep.x - x : x - right + 1;
  if (distance < 1 || distance > keep.width) return 0;
  const donor = x < keep.x ? keep.x + distance - 1 : right - distance;
  const radius = Math.min(16, donor - keep.x, right - 1 - donor);
  if (!radius) return 0;
  const p = y * size.width + donor;
  if (depth[p] || depth[p - radius] || depth[p + radius]) return 0;
  const j = 4 * p + c;
  const detail = source[j]! - (source[j - 4 * radius]! + source[j + 4 * radius]!) / 2;
  return Math.min(1, depth[i]! / 12) * Math.max(-10, Math.min(10, detail));
}

export function lightingGuide(source: Uint8Array, size: Dimensions, regions: Region[], keep?: Region) {
  const openEnds = new Int8Array(size.width * size.height);
  const input = boundaryGuide(source, size, keep ? aroundInterior(regions, keep) : regions, openEnds);
  const { depth, guide, weak } = input;
  const { width, height } = size;
  const horizontal = { length: height, across: width, step: width, stride: 1 };
  const vertical = { length: width, across: height, step: 1, stride: width };
  const distantRows = distantEdges(source, depth, horizontal);
  const distantColumns = distantEdges(source, depth, vertical);
  const free = new Uint8Array(depth.length);
  const seen = new Set<string>();
  for (const region of regions) {
    const { x, y, width: w, height: h } = region;
    const key = [x, y, w, h].join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    const rows = profile(source, depth, horizontal, distantRows, y, y + h, x, x + w);
    const columns = profile(source, depth, vertical, distantColumns, x, x + w, y, y + h);
    const supported = rows.supported || columns.supported;
    const blocked = rows.blocked || columns.blocked;
    if (rows.weak || columns.weak || (blocked && supported)) weak[y * width + x] = 1;
    // Never run the rectangular profile solver across a retained island.
    if (blocked || !supported || (keep && region === regions[0])) {
      // Two missing ends mean a completely masked row/column or a
      // corner with no opposing donors. Include the entire rectangle to
      // avoid a new seam where projections change. Use the directional seam for slivers.
      let open = false;
      for (let j = y; j < y + h; j++) {
        const start = j * width + x;
        for (let i = start; i < start + w; i++) {
          if (openEnds[i]! >= 2) open = true;
        }
      }
      if (open) {
        for (let j = y; j < y + h; j++) {
          const start = j * width + x;
          for (let i = start; i < start + w; i++) if (depth[i] && openEnds[i]! >= 0) free[i] = 1;
        }
      }
      continue;
    }
    const pitch = columns.length;
    const field = new Float32Array(pitch * rows.length);
    const mask = new Uint8Array(field.length);
    const origin = rows.begin * width + columns.begin;
    for (let j = y; j < y + h; j++) {
      const start = (j - rows.begin) * pitch + x - columns.begin;
      mask.fill(1, start, start + w);
    }
    const projections = [];
    if (rows.supported) projections.push(input.rows);
    if (columns.supported) projections.push(input.columns);
    for (let c = 0; c < 3; c++) {
      let low = Infinity, high = -Infinity;
      const base = (i: number) => rows.rgb[c]![Math.floor(i / pitch)]! + columns.rgb[c]![i % pitch]!;
      for (let i = 0; i < field.length; i++) {
        const p = origin + Math.floor(i / pitch) * width + i % pitch;
        field[i] = guide[4 * p + c]! - base(i);
        if (!mask[i]) {
          low = Math.min(low, field[i]!);
          high = Math.max(high, field[i]!);
        }
      }
      // A blurred guide can leave a tint even after the solve.
      // Bound the residual light by the actual perimeter.
      for (let i = 0; i < field.length; i++) field[i] = Math.max(low, Math.min(high, field[i]!));
      extend(field, mask, pitch, rows.length, 4);
      for (let i = 0; i < field.length; i++) {
        if (!mask[i]) continue;
        const p = origin + Math.floor(i / pitch) * width + i % pitch;
        const value = Math.max(0, Math.min(255, Math.round(field[i]! + base(i))));
        guide[4 * p + c] = value;
        // Use the same evidence when the sampler returns supported slats.
        for (const projection of projections) {
          projection[4 * p + c] = value;
          projection[4 * p + 3] = 255;
        }
      }
    }
  }
  if (free.includes(1) && depth.includes(0)) {
    anchorEdges(source, input, free, horizontal, input.rows);
    anchorEdges(source, input, free, vertical, input.columns);
    for (let i = 0; i < free.length; i++) {
      if (free[i] !== 1) continue;
      input.rows[i * 4 + 3] = input.columns[i * 4 + 3] = 0;
      weak[i] = 1;
    }
    const field = new Float32Array(depth.length);
    for (let c = 0; c < 3; c++) {
      const base = keep && illumination(source, depth, size, keep, c);
      for (let i = 0; i < field.length; i++) {
        field[i] = base && free[i] ? 0 : guide[i * 4 + c]! - (base?.[Math.floor(i / width)] ?? 0);
      }
      // Cover the full gap even when it spans the entire canvas.
      extend(field, free, width, height, Infinity, 8);
      for (let i = 0; i < field.length; i++) {
        if (free[i] !== 1) continue;
        const value = field[i]! + (base?.[Math.floor(i / width)] ?? 0)
          + (keep ? surfaceDetail(source, depth, size, keep, i, c) : 0);
        guide[i * 4 + c] = Math.max(0, Math.min(255, Math.round(value)));
      }
    }
  }
  return input;
}
