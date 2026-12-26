import type { Dimensions, Region } from '../contracts/index.ts';

// Continue visible texture into a gap from both edges. Mirror entire runs
// so a wide gap cannot pull a removed subject back into the guide.
function extend(image: Uint8Array, lines: number, length: number, stride: number, step: number, minimum: number) {
  let deferred = -1;
  for (let line = 0; line < lines; line++) {
    const offset = (x: number) => (line * stride + x * step) * 4;
    const known = (x: number) => image[offset(x) + 3] === 255;
    let start = 0;
    for (let x = 0; x < length;) {
      if (known(x)) { x++; continue; }
      const lo = x;
      while (x < length && !known(x)) x++;
      const hi = x;
      while (x < length && known(x)) x++;
      const before = lo - start >= minimum ? lo - start : 0;
      const after = x - hi >= minimum ? x - hi : 0;
      if (!before && !after) deferred = Math.max(deferred, lo - start, x - hi);
      start = hi;
      if (!before && !after) continue;
      for (let i = lo; i < hi; i++) {
        const a = before ? offset(lo - 1 - reflect(i - lo, before)) : offset(hi);
        const b = after ? offset(hi + reflect(hi - 1 - i, after)) : a;
        const phase = (i - lo + 1) / (hi - lo + 1);
        const t = before === 0 ? 1 : phase * phase * (3 - 2 * phase);
        const at = offset(i);
        for (let c = 0; c < 3; c++) {
          image[at + c] = Math.round(image[a + c]! * (1 - t) + image[b + c]! * t);
        }
        image[at + 3] = 255;
      }
    }
  }
  return deferred;
}

function reflect(distance: number, length: number) {
  const phase = distance % (2 * length);
  return phase < length ? phase : 2 * length - 1 - phase;
}

export function sceneryGuide(source: Uint8Array, { width, height }: Dimensions, regions: Region[]) {
  const guide = new Uint8Array(source);
  for (const r of regions) {
    for (let y = r.y; y < r.y + r.height; y++) {
      guide.fill(0, (y * width + r.x) * 4, (y * width + r.x + r.width) * 4);
    }
  }
  // Try rows first. For narrow margins use the
  // longer axis, skipping lengths absent from both passes.
  let minimum = 9;
  while (minimum > 0) {
    const first = extend(guide, height, width, width, 1, minimum);
    if (first < 0) return guide;
    const second = extend(guide, width, height, 1, width, minimum);
    if (second < 0) return guide;
    minimum = Math.max(first, second);
  }
  // Neither axis had a single donor pixel.
  guide.fill(128);
  for (let i = 3; i < guide.length; i += 4) guide[i] = 255;
  return guide;
}

// A sampler can echo the removal box as an unnaturally smooth patch.
// Require both a sustained perimeter step and texture loss. Look only at
// the generated image, never at the original frame or props.
export function repairFlatRegions(generated: Uint8Array, size: Dimensions, regions: Region[]) {
  const unchanged = { pixels: generated, repairedRegions: [] as number[] };
  // Leave damaged results intact for the worker's hole checks.
  if (generated.some((v, i) => i % 4 === 3 && v !== 255)) return unchanged;
  const { width, height } = size;
  const difference = (a: number, b: number) => Math.max(
    Math.abs(generated[a]! - generated[b]!), Math.abs(generated[a + 1]! - generated[b + 1]!),
    Math.abs(generated[a + 2]! - generated[b + 2]!));
  const suspects = regions.map((_, index) => index).filter(index => {
    const r = regions[index]!;
    if (Math.min(r.width, r.height) < 16) return false;
    // A smooth border around detailed artwork is not a flat patch.
    let detail = 0, pairs = 0;
    for (let y = 1; y < r.height; y += Math.ceil(r.height / 64)) {
      for (let x = 1; x < r.width; x += Math.ceil(r.width / 64)) {
        const i = ((r.y + y) * width + r.x + x) * 4;
        detail += difference(i, i - 4) + difference(i, i - width * 4);
        pairs += 2;
      }
    }
    return detail < 3 * pairs;
  });
  if (!suspects.length) return unchanged;

  // Score connected rectangles together, counting each exposed edge
  // once. The provider accepts at most 64 rectangles per operation.
  const group = regions.map((_, i) => i + 1);
  for (const i of suspects) {
    const a = regions[i]!;
    for (const j of suspects) {
      if (j >= i) break;
      const b = regions[j]!;
      const dx = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const dy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      if (dx < 0 || dy < 0 || !(dx || dy)) continue;
      const old = group[i]!;
      for (const k of suspects) if (group[k] === old) group[k] = group[j]!;
    }
  }
  const labels = new Uint8Array(width * height);
  for (const i of suspects) {
    const r = regions[i]!;
    for (let y = r.y; y < r.y + r.height; y++) {
      labels.fill(group[i]!, y * width + r.x, y * width + r.x + r.width);
    }
  }
  const scores = Array.from({ length: regions.length + 1 }, () => ({ samples: 0, steps: 0, inside: 0, outside: 0 }));
  function edge(p: number, stride: number) {
    for (let n = 1; n <= 5; n++) if (labels[p + n * stride]) return;
    const score = scores[labels[p]!]!;
    const i = p * 4, d = stride * 4;
    if (difference(i, i + d) >= 32) score.steps++;
    for (let j = 1; j <= 4; j++) {
      score.inside += difference(i - j * d, i - (j + 1) * d);
      score.outside += difference(i + j * d, i + (j + 1) * d);
    }
    score.samples++;
  }
  for (let p = 0; p < labels.length; p++) {
    if (!labels[p]) continue;
    const x = p % width, y = Math.floor(p / width);
    if (x >= 5 && !labels[p - 1]) edge(p, -1);
    if (x + 5 < width && !labels[p + 1]) edge(p, 1);
    if (y >= 5 && !labels[p - width]) edge(p, -width);
    if (y + 5 < height && !labels[p + width]) edge(p, width);
  }
  const repairedRegions = suspects.filter(i => {
    const { steps, samples, outside, inside } = scores[group[i]!]!;
    return steps >= 0.7 * samples && outside > 16 * samples && inside < outside * 0.25;
  });
  if (!repairedRegions.length) return unchanged;
  // Exclude even unconfirmed neighbors as donors, but only publish
  // repairs inside the confirmed groups.
  const pixels = sceneryGuide(generated, size, suspects.map(i => regions[i]!));
  for (const i of suspects) {
    if (repairedRegions.includes(i)) continue;
    const r = regions[i]!;
    for (let y = r.y; y < r.y + r.height; y++) {
      const start = (y * width + r.x) * 4;
      pixels.set(generated.subarray(start, start + r.width * 4), start);
    }
  }
  return { pixels, repairedRegions };
}
