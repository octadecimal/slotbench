import type { Dimensions } from '../contracts/index.ts';

type Side = { x: number; top: number; bottom: number; count: number };
type Column = { x: number; top: number; bottom: number };
type Candidate = { columns: Column[]; left: number; right: number; area: number };
export type SupportRaster = Dimensions & { alpha: Uint8Array; rgba: Uint8Array };

function materialContrast(rgba: Uint8Array, i: number, a: number, b: number, t: number) {
  const backdrop = (c: number) => rgba[a + c]! * (1 - t) + rgba[b + c]! * t;
  const green = rgba[i + 1]!, bgGreen = backdrop(1);
  const gain = green / Math.max(1, bgGreen);
  const red = rgba[i]!, blue = rgba[i + 2]!;
  const bgRed = backdrop(0), bgBlue = backdrop(2);
  const offset = green - bgGreen;
  // Cast shadows may shift the backdrop by an offset or attenuate it.
  // Require a color change beyond both explanations.
  return Math.min(
    Math.max(Math.abs(red - bgRed - offset), Math.abs(blue - bgBlue - offset)),
    Math.max(Math.abs(red - bgRed * gain), Math.abs(blue - bgBlue * gain)),
  );
}

// A support missing from the matte needs independent RGB evidence: two sustained
// sides, visible top and bottom edges, and contact with the existing silhouette.
export function propSupport(alpha: Uint8Array, rgba: Uint8Array, { width, height }: Dimensions, native?: SupportRaster) {
  if (Math.min(width, height) < 48) return;
  const first = alpha.findIndex(value => value >= 128);
  if (first < 0) return;
  const top = Math.floor(first / width);
  const bottom = Math.floor(alpha.findLastIndex(value => value >= 128) / width);
  const start = Math.max(3, Math.floor((top + bottom) / 2));
  const shortSide = Math.min(width, height);
  const scanGap = Math.max(2, Math.round(shortSide / 32));
  const minSide = Math.max(7, Math.round(shortSide / 22));

  function edge(x: number, y: number, step: number) {
    const i = 4 * (y * width + x);
    let strongest = 0;
    for (let c = 0; c < 3; c++) {
      const p = i + c;
      const before = rgba[p - step]! + rgba[p - 2 * step]! + rgba[p - 3 * step]!;
      const after = rgba[p]! + rgba[p + step]! + rgba[p + 2 * step]!;
      strongest = Math.max(strongest, Math.abs(after - before) / 3);
    }
    return strongest;
  }

  const sides: Side[] = [];
  for (let x = 4; x < width - 4; x++) {
    let from = -1, last = -1, count = 0;
    const record = () => {
      if (count >= minSide && count >= (last + 1 - from) * 0.65) {
        sides.push({ x, top: from, bottom: last + 1, count });
      }
    };
    for (let y = start; y < height - 3; y++) {
      if (y - last > scanGap && count) {
        record();
        count = 0;
      }
      const i = y * width + x;
      if ((alpha[i - 3]! >= 128 && alpha[i + 2]! >= 128) || edge(x, y, 4) < 30) continue;
      if (!count) from = y;
      last = y;
      count++;
    }
    record();
  }

  // Keep one track for each thick side edge. Bound the combinations we check
  // when a textured image happens to have many vertical edges.
  const distinct: Side[] = [];
  sides.sort((a, b) => b.count - a.count);
  for (const side of sides) {
    if (distinct.some(other => Math.abs(other.x - side.x) <= 4
      && Math.min(other.bottom, side.bottom) > Math.max(other.top, side.top))) continue;
    distinct.push(side);
    if (distinct.length === 18) break;
  }
  distinct.sort((a, b) => a.x - b.x);

  function horizontalEdge(x: number, center: number, radius: number) {
    let best = -1, strength = 24;
    for (let y = Math.max(3, center - radius); y <= Math.min(height - 3, center + radius); y++) {
      const measured = edge(x, y, 4 * width);
      if (measured > strength || (measured === strength && Math.abs(y - center) < Math.abs(best - center))) {
        strength = measured;
        best = y;
      }
    }
    return best;
  }

  function shadowBoundary(column: Column, flank: number, radius: number) {
    const { x, top, bottom } = column;
    const floor = 4 * (Math.min(height - 1, bottom + 3) * width + flank);
    const start = Math.max(top + minSide, bottom - radius);
    let sample = -1;
    for (let y = start; y < bottom - 1; y++) {
      const i = y * width + flank;
      if (alpha[i]! < 128 && (sample < 0 || rgba[4 * i + 1]! < rgba[sample + 1]!)) sample = 4 * i;
    }
    if (sample < 0 || rgba[floor + 1]! - rgba[sample + 1]! < 30) return bottom;
    const stride = 4 * width;
    let best = bottom, strength = 6;
    for (let y = start; y < bottom - 1; y++) {
      const lower = 4 * (y * width + x);
      const upper = lower - 3 * stride;
      const material = (materialContrast(rgba, upper, sample, sample, 0)
        + materialContrast(rgba, upper - stride, sample, sample, 0)) / 2;
      const shadow = (materialContrast(rgba, lower, sample, sample, 0)
        + materialContrast(rgba, lower + stride, sample, sample, 0)) / 2;
      if (material >= 9 && shadow <= 8 && material - shadow > strength) {
        strength = material - shadow;
        best = y;
      }
    }
    return best;
  }

  function continueContour(l: Column, r: Column, gapLimit: number, outerLeft: number, outerRight: number) {
    const gap = r.x - l.x - 1;
    const tolerance = Math.max(2, Math.ceil(gap / 3));
    if (gap > gapLimit || Math.abs(l.top - r.top) > tolerance || Math.abs(l.bottom - r.bottom) > tolerance) return;
    const between: Column[] = [];
    for (let x = l.x + 1; x < r.x; x++) {
      const t = (x - l.x) / (gap + 1);
      const top = Math.round(l.top + (r.top - l.top) * t);
      const bottom = Math.round(l.bottom + (r.bottom - l.bottom) * t);
      const depth = bottom - top;
      const first = top + Math.ceil(depth / 4), last = top + Math.floor(depth * 0.75);
      const backdropPosition = (x - outerLeft) / (outerRight - outerLeft);
      let corroborated = 0;
      // Compare the interior with the neighboring faces and with both
      // flanks. An edge can fade into a highlight; an empty slot cannot
      // supply the same material along its middle.
      for (let y = first; y <= last; y++) {
        const row = y * width;
        if (alpha[row + outerLeft]! >= 128 || alpha[row + outerRight]! >= 128) continue;
        const p = 4 * (row + x), a = 4 * (row + l.x), b = 4 * (row + r.x);
        let distance = 0;
        for (let c = 0; c < 3; c++) {
          distance = Math.max(distance, Math.abs(rgba[p + c]! - (rgba[a + c]! * (1 - t) + rgba[b + c]! * t)));
        }
        if (distance <= 24
          && materialContrast(rgba, p, 4 * (row + outerLeft), 4 * (row + outerRight), backdropPosition) >= 12) {
          corroborated++;
        }
      }
      if (corroborated < (last - first + 1) * 0.75) return;
      between.push({ x, top, bottom });
    }
    return between;
  }

  function trace(left: Side, right: Side): Candidate | undefined {
    const span = right.x - left.x;
    const sharedTop = Math.max(left.top, right.top);
    const sharedBottom = Math.min(left.bottom, right.bottom);
    const shared = sharedBottom - sharedTop;
    const tolerance = Math.max(4, Math.round(Math.min(span, height) / 9));
    if (span < Math.max(12, width * 0.10) || span > width * 0.9
      || shared < Math.max(minSide, span * 0.06)
      || Math.abs(left.top - right.top) > tolerance || Math.abs(left.bottom - right.bottom) > tolerance) return;
    const outerLeft = left.x - 4, outerRight = right.x + 3;
    let leftCovered = 0, rightCovered = 0;
    for (let y = sharedTop; y < sharedBottom; y++) {
      leftCovered += Number(alpha[y * width + outerLeft]! >= 128);
      rightCovered += Number(alpha[y * width + outerRight]! >= 128);
    }
    // A tail can cover one flank. A gap with matte on both flanks is an opening.
    if (Math.min(leftCovered, rightCovered) > shared * 0.5) return;
    const topRadius = Math.max(4, Math.min(8, Math.floor(tolerance / 2)));
    const bottomRadius = Math.max(5, Math.min(12, tolerance));
    const edges: Column[] = [];
    for (let x = left.x; x < right.x; x++) {
      const t = (x - left.x) / span;
      const upper = horizontalEdge(x, Math.round(left.top + (right.top - left.top) * t), topRadius);
      const lower = horizontalEdge(x, Math.round(left.bottom + (right.bottom - left.bottom) * t), bottomRadius);
      if (upper >= 0 && lower - upper >= minSide) edges.push({ x, top: upper, bottom: lower });
    }
    const measured = edges.filter((column, i) => {
      const adjacent = (other: Column | undefined) => other && Math.abs(other.x - column.x) === 1
        && Math.abs(other.bottom - column.bottom) <= 3;
      return adjacent(edges[i - 1]) || adjacent(edges[i + 1]);
    });
    if (measured.length < span * 0.86) return;
    const columns: Column[] = [];
    for (const column of measured) {
      const previous = columns.at(-1);
      if (previous && column.x > previous.x + 1) {
        const gap = continueContour(previous, column, Math.min(12, Math.floor(span / 10)), outerLeft, outerRight);
        if (!gap) return;
        columns.push(...gap);
      }
      columns.push(column);
    }

    let attached = 0, coveredBelow = 0, area = 0, missing = 0, sampled = 0, material = 0;
    for (const column of columns) {
      const x = column.x;
      coveredBelow += Number(alpha[(column.bottom + 2) * width + x]! >= 128);
      const t = (x - left.x) / span;
      const shoulder = Math.round(left.top + (right.top - left.top) * t);
      if (alpha[(column.top - 1) * width + x]! >= 128 || alpha[column.top * width + x]! >= 128) {
        let joined = true;
        for (let y = column.top; y < Math.max(column.top, shoulder) + 2; y++) {
          const row = y * width;
          if (alpha[row + x]! >= 128) continue;
          const a = 4 * (row + outerLeft), b = 4 * (row + outerRight), p = 4 * (row + x);
          let contrast = 0;
          for (let c = 0; c < 3; c++) {
            contrast = Math.max(contrast, Math.abs(rgba[p + c]! - (rgba[a + c]! * (1 - t) + rgba[b + c]! * t)));
          }
          if (contrast < 12) { joined = false; break; }
        }
        if (joined) attached++;
      }
      for (let y = column.top; y < column.bottom; y++) {
        area++;
        const row = y * width;
        if (alpha[row + x]! >= 128) continue;
        missing++;
        if (y < column.top + 3 || y >= column.bottom - 3
          || alpha[row + outerLeft]! >= 128 || alpha[row + outerRight]! >= 128) continue;
        sampled++;
        if (materialContrast(rgba, 4 * (row + x), 4 * (row + outerLeft), 4 * (row + outerRight),
          (x - outerLeft) / (outerRight - outerLeft)) >= 12) material++;
      }
    }
    if (coveredBelow > columns.length * 0.5 || attached < Math.max(6, span * 0.16) || missing < area * 0.8
      || sampled < area * 0.2 || material < sampled * 0.28) return;
    // A dark cast shadow can meet an angled support and end at a stronger
    // edge farther down. Prefer an earlier color boundary only when the
    // lower pixels match the adjoining shadow across neighboring columns.
    const trimmed = columns.map(column => Math.min(
      shadowBoundary(column, outerLeft, bottomRadius), shadowBoundary(column, outerRight, bottomRadius),
    ));
    const contour = columns.map((column, i) => {
      const cut = trimmed[i]!;
      const supportsCut = (j: number) => {
        const neighbor = columns[j], other = trimmed[j];
        return neighbor && other !== undefined && other < neighbor.bottom
          && Math.abs(neighbor.x - column.x) === 1 && Math.abs(other - cut) <= 2;
      };
      return cut < column.bottom && (supportsCut(i - 1) || supportsCut(i + 1))
        ? { ...column, bottom: cut } : column;
    });
    let previous = -1;
    for (const [i, right] of contour.entries()) {
      if (right.bottom === columns[i]!.bottom) continue;
      const left = contour[previous];
      if (left && i - previous <= 4 && right.x - left.x === i - previous
        && Math.abs(right.bottom - left.bottom) <= 2) {
        // Two measured ends bound a short break in the shadow edge.
        const limit = Math.max(left.bottom, right.bottom);
        for (let j = previous + 1; j < i; j++) {
          const column = contour[j]!;
          contour[j] = { ...column, bottom: Math.min(column.bottom, limit) };
        }
      }
      previous = i;
    }
    return { columns: contour, left: left.x, right: right.x, area };
  }

  const candidates: Candidate[] = [];
  for (const [i, left] of distinct.entries()) {
    for (let j = i + 1; j < distinct.length; j++) {
      const match = trace(left, distinct[j]!);
      if (match) candidates.push(match);
    }
  }
  candidates.sort((a, b) => b.area - a.area);
  const best = candidates[0];
  if (!best || candidates.some(other => other.area >= best.area * 0.6
    && Math.min(best.right, other.right) - Math.max(best.left, other.left) < (other.right - other.left) * 0.8)) return;
  const raster = { width, height, alpha, rgba };
  return connectedMaterial(best, raster, native ? nativeGap(best, raster, native) : height);
}

function colorDistance(rgba: Uint8Array, a: number, b: number) {
  return Math.max(Math.abs(rgba[a]! - rgba[b]!), Math.abs(rgba[a + 1]! - rgba[b + 1]!),
    Math.abs(rgba[a + 2]! - rgba[b + 2]!));
}

function backdropFlank({ alpha, rgba, width }: SupportRaster, y: number, near: number, outward: -1 | 1, reach: number) {
  const row = y * width;
  const margin = row + (outward < 0 ? 0 : width - 1);
  const start = row + near;
  if (alpha[margin]! >= 128 || colorDistance(rgba, 4 * margin, 4 * start) < 18) return near;
  // A projecting foot can put a previously clear flank inside the prop.
  // Look just outward for the return to the outside backdrop.
  for (let d = 1; d <= reach; d++) {
    const x = near + d * outward;
    if (x <= 0 || x >= width - 1) break;
    const i = row + x, next = i + outward;
    if (alpha[i]! < 128 && alpha[next]! < 128 && colorDistance(rgba, 4 * i, 4 * margin) < 10
      && colorDistance(rgba, 4 * next, 4 * margin) < 10) return x;
  }
  return near;
}

function materialLevel({ alpha, rgba, width }: SupportRaster, x: number, y: number, left: number, right: number) {
  const row = y * width, i = row + x;
  if (alpha[i]! >= 128) return 2;
  const a = row + left, b = row + right;
  const clearLeft = alpha[a]! < 128, clearRight = alpha[b]! < 128;
  if (!clearLeft && !clearRight) return 0;
  const t = clearLeft && clearRight ? (x - left) / (right - left) : Number(clearRight);
  const green = rgba[4 * a + 1]! * (1 - t) + rgba[4 * b + 1]! * t;
  const dimming = green - rgba[4 * i + 1]!;
  // Within the calibrated backdrop range, slight dimming needs a closer
  // color match so that a pale highlight can still connect the surface.
  const tolerance = dimming < 16 ? 2 : 5;
  if (dimming >= 8 && dimming <= 48 && materialContrast(rgba, 4 * i, 4 * a, 4 * b, t) < tolerance) return 0;
  let distance = 0;
  for (let c = 0; c < 3; c++) {
    const backdrop = rgba[4 * a + c]! * (1 - t) + rgba[4 * b + c]! * t;
    distance = Math.max(distance, Math.abs(rgba[4 * i + c]! - backdrop));
  }
  return distance >= 12 ? 2 : distance >= 8 ? 1 : 0;
}

function nativeGap({ columns, left, right }: Candidate, size: Dimensions, native: SupportRaster) {
  const sx = native.width / size.width, sy = native.height / size.height;
  const outerLeft = Math.floor((left - 4) * sx), outerRight = Math.ceil((right + 3) * sx);
  const reach = Math.ceil(Math.min(16, (right - left) * 0.12) * sx);
  const first = Math.floor(Math.min(...columns.map(column => column.top)) * sy);
  const last = Math.ceil(Math.max(...columns.map(column => column.bottom)) * sy);
  for (let y = first; y < last; y++) {
    const row = Math.floor(y / sy);
    const a = backdropFlank(native, y, outerLeft, -1, reach);
    const b = backdropFlank(native, y, outerRight, 1, reach);
    let active = 0, observed = false;
    for (const { x, top, bottom } of columns) {
      if (row < top || row >= bottom) continue;
      active++;
      for (let u = Math.floor(x * sx); u < Math.ceil((x + 1) * sx); u++) {
        if (materialLevel(native, u, y, a, b)) { observed = true; break; }
      }
      if (observed) break;
    }
    // A native backdrop row can disappear when its neighbors are resized.
    // A full-width break terminates this support before it reaches the slab.
    if (!observed && active >= columns.length * 0.85) return Math.ceil(y / sy);
  }
  return size.height;
}

function connectedMaterial(candidate: Candidate, raster: SupportRaster, limit: number) {
  const { alpha, width, height } = raster;
  const { columns, left, right } = candidate;
  const states = new Uint8Array(alpha.length);
  const distinctRow = new Uint8Array(height);
  const queue: number[] = [];
  const outerLeft = left - 4, outerRight = right + 3;
  const reach = Math.ceil(Math.min(16, (right - left) * 0.12));
  const flanks = new Map<number, [number, number]>();
  for (const { x, top, bottom } of columns) for (let y = top; y < Math.min(bottom, limit); y++) {
    let pair = flanks.get(y);
    if (!pair) {
      pair = [backdropFlank(raster, y, outerLeft, -1, reach), backdropFlank(raster, y, outerRight, 1, reach)];
      flanks.set(y, pair);
    }
    const level = materialLevel(raster, x, y, ...pair);
    states[y * width + x] = level;
    if (level === 2) distinctRow[y] = 1;
  }
  // A faint span can belong to a highlighted surface. A whole row with
  // only faint or matching pixels breaks the connection to a lower slab.
  const material = (i: number) => states[i] === 2 || (states[i] === 1 && distinctRow[Math.floor(i / width)] === 1);
  for (const { x, top } of columns) {
    const i = top * width + x;
    if (!material(i) || (alpha[i]! < 128 && alpha[i - width]! < 128)) continue;
    states[i] = 3;
    queue.push(i);
  }
  // Follow only observed material touching the existing silhouette. A
  // backdrop opening remains clear and a full gap stops the connection.
  for (const i of queue) {
    for (const j of [i - width, i + width, i - 1, i + 1]) {
      if (!material(j)) continue;
      states[j] = 3;
      queue.push(j);
    }
  }
  const connected: Column[] = [];
  for (const { x, top, bottom } of columns) {
    let start = -1;
    for (let y = top; y <= bottom; y++) {
      if (y < bottom && states[y * width + x] === 3) {
        if (start < 0) start = y;
      } else if (start >= 0) {
        connected.push({ x, top: start, bottom: y });
        start = -1;
      }
    }
  }
  return connected;
}

function priorConfirmsSupport(support: Column[], alpha: Uint8Array, prior: Uint8Array, width: number) {
  let missing = 0, shared = 0, base = 0, sharedBase = 0;
  const face = new Uint16Array(width);
  const priorFace = new Uint16Array(width);
  const first = new Uint16Array(width);
  const last = new Uint16Array(width);
  for (const { x, top, bottom } of support) {
    if (!last[x]) first[x] = top;
    last[x] = bottom;
  }
  for (const { x, top, bottom } of support) {
    const lowerThird = last[x]! - Math.ceil((last[x]! - first[x]!) / 3);
    for (let y = top; y < bottom; y++) {
      const i = y * width + x;
      if (alpha[i]! >= 128) continue;
      const covered = Number(prior[i]! >= 128);
      missing++;
      shared += covered;
      if (y >= lowerThird) {
        base++;
        sharedBase += covered;
        face[x] = face[x]! + 1;
        priorFace[x] = priorFace[x]! + covered;
      }
    }
  }
  if (!missing || shared < missing * 0.75 || !base || sharedBase < base * 0.6) return false;
  const matchesSide = (count: number, x: number) => count > 0 && priorFace[x]! >= count * 0.6;
  const left = face.findIndex(count => count > 0);
  const right = face.findLastIndex(count => count > 0);
  const tolerance = Math.max(2, Math.floor((right - left + 1) * 0.06));
  // A matching upper face cannot confirm a deeper replacement, and a
  // matching center cannot confirm sides that extend far beyond the prior.
  const priorLeft = face.findIndex(matchesSide);
  return priorLeft >= 0 && priorLeft <= left + tolerance && face.findLastIndex(matchesSide) >= right - tolerance;
}

export function restorePropSupport(alpha: Uint8Array, rgba: Uint8Array, size: Dimensions, prior?: Uint8Array, native?: SupportRaster) {
  const support = propSupport(alpha, rgba, size, native);
  if (!support || (prior && !priorConfirmsSupport(support, alpha, prior, size.width))) return 0;
  let restored = 0;
  for (const { x, top, bottom } of support) for (let y = top; y < bottom; y++) {
    const i = y * size.width + x;
    const coverage = prior ? prior[i]! : 255;
    if (alpha[i]! >= 128 || coverage < 128) continue;
    alpha[i] = coverage;
    restored++;
  }
  return restored;
}
