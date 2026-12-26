import type { Dimensions, Region } from '../contracts/index.ts';
import { ProviderError } from './workflows.ts';

type Span = { start: number; end: number };
type Axis = {
  outer: Span;
  inner: Span;
  first: Int32Array;
  last: Int32Array;
};

function unmeasurable(): never {
  throw new ProviderError('failed', 'Generated frame has no measurable four-sided opening');
}

function silhouette(alpha: Uint8Array, { width, height }: Dimensions) {
  let left = width, right = 0, top = height, bottom = 0;
  for (let i = 0; i < alpha.length; i++) {
    if (alpha[i]! < 128) continue;
    const x = i % width, y = Math.floor(i / width);
    left = Math.min(left, x);
    right = Math.max(right, x + 1);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y + 1);
  }
  if (right - left < 24 || bottom - top < 24) unmeasurable();
  return {
    x: { start: Math.max(0, left - 2), end: Math.min(width, right + 2) },
    y: { start: Math.max(0, top - 2), end: Math.min(height, bottom + 2) },
  };
}

function measureAxis(
  rgba: Uint8Array, alpha: Uint8Array, stride: number, step: number,
  outer: Span, across: Span, axisLength: number, crossLength: number,
): Axis {
  const middle = Math.floor((outer.start + outer.end) / 2);
  const inset = Math.round((across.end - across.start) / 6);
  const tolerance = Math.max(3, Math.round((outer.end - outer.start) / 80));
  const reach = Math.ceil((outer.end - outer.start) / 7);

  // The generated panel may be included in the segmentation. Follow the
  // first sustained color edge or the transition from a clear matte to a rail.
  function edge(line: number, direction: -1 | 1, stop: number) {
    const start = line * stride;
    for (let p = middle; direction * (p - stop) <= 0 && p >= 3 && p < axisLength - 3; p += direction) {
      const i = start + p * step, delta = direction * step;
      if (alpha[i]! < 128 || alpha[i + delta]! < 128) continue;
      if (alpha[i - delta]! < 32) return direction < 0 ? p + 1 : p;
      for (let channel = 0; channel < 3; channel++) {
        const current = i * 4 + channel, d = delta * 4;
        const change = rgba[current]! - rgba[current - d]!;
        if (Math.abs(change) < 12) continue;
        const before = rgba[current - d]! + rgba[current - 2 * d]! + rgba[current - 3 * d]!;
        const after = rgba[current]! + rgba[current + d]! + rgba[current + 2 * d]!;
        const sign = Math.sign(change);
        // A single contrast row inside the backing cannot establish a rail.
        if (sign * (after - before) >= 72
          && Math.max(sign * (rgba[current + d]! - before / 3), sign * (rgba[current + 2 * d]! - before / 3)) >= 16) {
          return direction < 0 ? p + 1 : p;
        }
      }
    }
    return undefined;
  }

  function rail(direction: -1 | 1) {
    const stop = direction < 0 ? outer.start : outer.end - 1;
    const votes = new Uint16Array(axisLength + 1);
    const start = across.start + inset, end = across.end - inset;
    for (let line = start; line < end; line++) {
      const p = edge(line, direction, stop);
      if (p !== undefined && Math.abs(p - middle) >= reach) votes[p] = votes[p]! + 1;
    }
    let position = -1, best = 0, supported = 0;
    for (let p = 0; p < votes.length; p++) {
      if (!votes[p]) continue;
      let weight = 0, support = 0;
      for (let i = Math.max(0, p - tolerance); i <= Math.min(votes.length - 1, p + tolerance); i++) {
        support += votes[i]!;
        weight += votes[i]! * (tolerance + 1 - Math.abs(i - p));
      }
      if (weight > best) {
        best = weight;
        supported = support;
        position = p;
      }
    }
    if (supported < (end - start) / 3) unmeasurable();
    return position;
  }

  const left = rail(-1), right = rail(1);
  const first = new Int32Array(crossLength).fill(left);
  const last = new Int32Array(crossLength).fill(right);
  for (let line = across.start; line < across.end; line++) {
    const near = edge(line, -1, Math.max(outer.start, left - 2 * tolerance));
    const far = edge(line, 1, Math.min(outer.end - 1, right + 2 * tolerance));
    if (near !== undefined && Math.abs(near - left) <= reach) first[line] = near;
    if (far !== undefined && Math.abs(far - right) <= reach) last[line] = far;
  }
  // A short cross-section can disagree with its neighbors due to texture
  // or segmentation noise. Apply the same contour filter to fit and matte.
  const radius = Math.max(2, Math.round((across.end - across.start) / 120));
  const smooth = (edges: Int32Array) => edges.map((edge, i) => {
    if (i < radius || i + radius >= edges.length) return edge;
    return edges.slice(i - radius, i + radius + 1).sort()[radius]!;
  });
  return { outer, inner: { start: left, end: right }, first: smooth(first), last: smooth(last) };
}

function fitOpening(axis: Axis, across: Span, target: Span, length: number, gap: number) {
  // Start with the rail votes. Only supported contours across the central
  // span can increase the clearance. Curved corners may be punched locally.
  const margin = Math.floor((across.end - across.start) / 8);
  let start = axis.inner.start, end = axis.inner.end;
  for (let i = across.start + margin; i < across.end - margin; i++) {
    start = Math.max(start, axis.first[i]!);
    end = Math.min(end, axis.last[i]!);
  }
  // Bound the gap in destination pixels. Extending an outer span moves the
  // straight part of the rail away from the grid by depth * extra / (rail + extra).
  const allowance = (rail: number, depth: number) => depth > gap ? rail * gap / (depth - gap) : Infinity;
  return {
    start: Math.min(start, axis.inner.start + allowance(axis.inner.start - axis.outer.start, target.start)),
    end: Math.max(end, axis.inner.end - allowance(axis.outer.end - axis.inner.end, length - target.end)),
  };
}

function coordinates(length: number, target: Span, axis: Axis, across: Span, gap: number) {
  const { outer, inner } = axis;
  // Compare each rail's scale with a whole-frame fit. A sliver stretched
  // to several times that scale creates repeated-looking streaks.
  const minRate = (outer.end - outer.start) / length / 4;
  const validRail = (samples: number, depth: number) => depth > 0 && samples >= 3 && samples / depth >= minRate;
  if (!validRail(inner.start - outer.start, target.start)
    || !validRail(outer.end - inner.end, length - target.end)) unmeasurable();
  const source = fitOpening(axis, across, target, length, gap);
  if (source.end - source.start < (inner.end - inner.start) / 2) unmeasurable();
  // Fit the two rails and the intervening aperture as three continuous
  // spans. Every destination samples the original raster at its center.
  return Float64Array.from({ length }, (_, i) => {
    const center = i + 0.5;
    const mapped = center < target.start
      ? outer.start + center * (source.start - outer.start) / target.start
      : center < target.end
        ? source.start + (center - target.start) * (source.end - source.start) / (target.end - target.start)
        : source.end + (center - target.end) * (outer.end - source.end) / (length - target.end);
    return mapped - 0.5;
  });
}

// The first strong edge can lie between two shades of painted backing.
// Extend from the cleared panel only if a nearby material change identifies
// the rail on this line and on its neighbors.
function clearPanelFringe(rgba: Uint8Array, coverage: Uint8Array, axis: Axis, across: Axis,
  stride: number, step: number, direction: -1 | 1) {
  const end = direction < 0 ? axis.outer.start : axis.outer.end - 1;
  const edges = direction < 0 ? axis.first : axis.last;
  const depthLimit = Math.min(32, Math.round((axis.outer.end - axis.outer.start) / 24));
  const candidates = new Uint8Array(edges.length);
  const start = across.inner.start, stop = across.inner.end;
  const delta = direction * step;
  const chromaLimit = 0.075;

  for (let line = start; line < stop; line++) {
    const near = edges[line]! - Number(direction < 0);
    const anchor = near - direction * 3;
    if (line < across.first[anchor]! || line >= across.last[anchor]!) continue;
    const base = line * stride + anchor * step;
    if (coverage[base]) continue;
    const r = rgba[base * 4]!, g = rgba[base * 4 + 1]!, b = rgba[base * 4 + 2]!;
    const sum = r + g + b;
    if (sum < 36) continue;

    // Normalize brightness so steps between shadows on the same backing
    // cannot count as a transition to the neighboring rail material.
    function distance(i: number) {
      const red = rgba[i * 4]!, green = rgba[i * 4 + 1]!, blue = rgba[i * 4 + 2]!;
      const light = red + green + blue;
      return light === 0 ? Infinity : Math.abs(red / light - r / sum)
        + Math.abs(green / light - g / sum) + Math.abs(blue / light - b / sum);
    }

    const first = line * stride + near * step;
    if (coverage[first - delta]) continue;
    const railDepth = Math.abs(end - near);
    const limit = Math.min(depthLimit, Math.floor(railDepth / 3), railDepth - 2);
    const brightness = (i: number) => rgba[i * 4]! + rgba[i * 4 + 1]! + rgba[i * 4 + 2]!;
    let previous = brightness(first - delta);
    let depth = 0;
    while (depth < limit && distance(first + delta * depth) < chromaLimit) {
      const light = brightness(first + delta * depth);
      // A neutral molding can share the backing's chroma. A strong step
      // or sustained brightness change within the band makes it ambiguous.
      if (Math.abs(light - previous) >= 120 || Math.abs(light - sum) >= 0.42 * sum) {
        depth = limit;
        break;
      }
      previous = light;
      depth++;
    }
    if (depth < 2 || depth >= limit) continue;
    const rail = first + delta * depth;
    if (coverage[rail]! < 128 || coverage[rail + delta]! < 128 || coverage[rail + 2 * delta]! < 128
      || distance(rail + delta) < chromaLimit || distance(rail + 2 * delta) < chromaLimit) continue;
    candidates[line] = depth;
  }

  let changed = false;
  for (let line = start; line < stop; line++) {
    const depth = candidates[line]!;
    if (!depth) continue;
    const edge = edges[line]! + direction * depth;
    let support = 0;
    for (let i = Math.max(start, line - 3); i < Math.min(stop, line + 4); i++) {
      if (candidates[i] && Math.abs(edges[i]! + direction * candidates[i]! - edge) <= 3) support++;
    }
    if (support < 4) continue;
    const first = line * stride + (edges[line]! - Number(direction < 0)) * step;
    for (let i = 0; i < depth; i++) {
      const pixel = first + delta * i;
      if (coverage[pixel]) changed = true;
      coverage[pixel] = 0;
    }
  }
  return changed;
}

export function registerFrame(rgba: Uint8Array, coverage: Uint8Array, render: Dimensions, crop: Region, opening: Region) {
  const outer = silhouette(coverage, render);
  const measure = () => ({
    x: measureAxis(rgba, coverage, render.width, 1, outer.x, outer.y, render.width, render.height),
    y: measureAxis(rgba, coverage, 1, render.width, outer.y, outer.x, render.height, render.width),
  });
  const initial = measure();
  const { x, y } = initial;
  const left = opening.x - crop.x, top = opening.y - crop.y;
  const gap = Math.max(2, Math.min(12, Math.round(Math.min(opening.width, opening.height) / 20)));
  const fit = ({ x, y }: typeof initial) => ({
    columns: coordinates(crop.width, { start: left, end: left + opening.width }, x, y.inner, gap),
    rows: coordinates(crop.height, { start: top, end: top + opening.height }, y, x.inner, gap),
  });
  let placement = fit(initial);

  // Remove only backing between the measured opposing contours. Keep the
  // original color everywhere, including under transparent coverage.
  for (let row = y.outer.start; row < y.outer.end; row++) {
    for (let col = x.first[row]!; col < x.last[row]!; col++) {
      if (row >= y.first[col]! && row < y.last[col]!) coverage[row * render.width + col] = 0;
    }
  }
  const adjusted = [
    clearPanelFringe(rgba, coverage, y, x, 1, render.width, -1),
    clearPanelFringe(rgba, coverage, y, x, 1, render.width, 1),
    clearPanelFringe(rgba, coverage, x, y, render.width, 1, -1),
    clearPanelFringe(rgba, coverage, x, y, render.width, 1, 1),
  ];
  // Both the voted rail positions and the local opening span must
  // describe what remains after trimming the connected backing.
  if (adjusted.some(Boolean)) placement = fit(measure());

  const { columns, rows } = placement;
  const unmasked = new Uint8Array(crop.width * crop.height * 4);
  const alpha = new Uint8Array(crop.width * crop.height);
  for (let row = 0; row < crop.height; row++) {
    const sy = Math.max(0, rows[row]!);
    const y0 = Math.floor(sy), y1 = Math.min(render.height - 1, y0 + 1);
    const ty = sy - y0;
    for (let col = 0; col < crop.width; col++) {
      const sx = Math.max(0, columns[col]!);
      const x0 = Math.floor(sx), x1 = Math.min(render.width - 1, x0 + 1);
      const tx = sx - x0;
      const a = y0 * render.width + x0, b = y0 * render.width + x1;
      const c = y1 * render.width + x0, d = y1 * render.width + x1;
      const i = row * crop.width + col;
      const interpolate = (pixels: Uint8Array, step: number, offset: number) => Math.round(
        (pixels[a * step + offset]! * (1 - tx) + pixels[b * step + offset]! * tx) * (1 - ty)
        + (pixels[c * step + offset]! * (1 - tx) + pixels[d * step + offset]! * tx) * ty);
      alpha[i] = interpolate(coverage, 1, 0);
      for (let channel = 0; channel < 3; channel++) unmasked[i * 4 + channel] = interpolate(rgba, 4, channel);
      unmasked[i * 4 + 3] = 255;
    }
  }
  // Also return the source position of each output column and row, so marks
  // made on the painting can follow this fit.
  return { unmasked, alpha, columns, rows };
}
