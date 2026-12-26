import type { Dimensions, Region } from '../contracts/index.ts';

// Visit each four-connected component once. Reuse the queue for the second
// pass over incomplete coverage, including full-size crops.
function components(mask: Uint8Array, width: number, queue: Int32Array, inspect: (pixels: Int32Array) => void) {
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start]) continue;
    let count = 0;
    function visit(i: number) {
      if (!mask[i]) return;
      mask[i] = 0;
      queue[count++] = i;
    }
    visit(start);
    for (let head = 0; head < count; head++) {
      const i = queue[head]!;
      if (i % width > 0) visit(i - 1);
      if (i % width + 1 < width) visit(i + 1);
      if (i >= width) visit(i - width);
      if (i + width < mask.length) visit(i + width);
    }
    inspect(queue.subarray(0, count));
  }
}

// Salient-object masks can find only an ornament at one end of a rail.
// Use the surviving opaque runs to constrain both material and thickness.
export function recoverRails(alpha: Uint8Array, source: Uint8Array, size: Dimensions, crop: Region, opening: Region) {
  const { width, height } = crop;
  const left = opening.x - crop.x, right = left + opening.width;
  const top = opening.y - crop.y, bottom = top + opening.height;
  const depth = (x: number, y: number) => Math.max(0, left - x, x - right + 1, top - y, y - bottom + 1);
  const bin = (x: number, y: number) => {
    const i = ((crop.y + y) * size.width + crop.x + x) * 4;
    return (source[i]! >> 5) * 64 + (source[i + 1]! >> 5) * 8 + (source[i + 2]! >> 5);
  };
  // Sample only outside the crop. Painted symbols in the opening may
  // share the frame's palette and cannot establish background color.
  const background = new Uint32Array(512);
  const surround = new Uint32Array(512);
  const colors = new Uint16Array(alpha.length);
  const pad = Math.ceil(Math.min(width, height) / 16);
  let context = 0;
  for (let y = Math.max(-crop.y, -pad); y < Math.min(size.height - crop.y, height + pad); y++) {
    for (let x = Math.max(-crop.x, -pad); x < Math.min(size.width - crop.x, width + pad); x++) {
      const key = bin(x, y);
      if (x < 0 || x >= width || y < 0 || y >= height) {
        background[key] = background[key]! + 1;
        context++;
      } else if (depth(x, y)) {
        colors[y * width + x] = key;
        surround[key] = surround[key]! + 1;
      }
    }
  }
  if (!context) return 0;
  const area = alpha.length - opening.width * opening.height;
  const distinctive = (key: number) => surround[key]! * context > 4 * background[key]! * area;
  const similar = (a: number, b: number) => Math.abs((a >> 6) - (b >> 6)) <= 1
    && Math.abs(((a >> 3) & 7) - ((b >> 3) & 7)) <= 1 && Math.abs((a & 7) - (b & 7)) <= 1;

  // A long line of spill can follow a rail. Require matching, opaque
  // runs at two neighboring depths before counting any color or depth.
  const seeds = new Uint8Array(alpha.length);
  const palette = new Uint8Array(512);
  const histogram = () => new Uint32Array(Math.max(width, height) + 1);
  const west = histogram(), east = histogram(), north = histogram(), south = histogram();
  for (let i = 0; i < alpha.length; i++) {
    const x = i % width, y = Math.floor(i / width);
    const horizontal = x >= left && x < right && (y < top || y >= bottom);
    const vertical = y >= top && y < bottom && (x < left || x >= right);
    if (!(horizontal || vertical) || alpha[i]! < 192) continue;
    const d = depth(x, y);
    if (d < 2 || (horizontal ? x + 6 > right : y + 6 > bottom)) continue;
    const step = horizontal ? 1 : width;
    const inward = horizontal ? (y < top ? width : -width) : (x < left ? 1 : -1);
    const matches = (j: number) => alpha[j]! >= 192 && distinctive(colors[j]!) && similar(colors[i]!, colors[j]!);
    const end = i + step * 6;
    let j = i;
    while (j < end && matches(j) && matches(j + inward)) j += step;
    if (j !== end) {
      if (!matches(i) || (horizontal ? right - x : bottom - y) < 24) continue;
      // Carving, highlights and matte gaps can interrupt every solid run.
      // Count support for this shade independently on both rows, without
      // promoting the intervening pixels or reaching beyond this edge.
      // Require two spans so an isolated cluster cannot seed a wall.
      const supported = (start: number) => {
        let outer = 0, inner = 0, paired = 0;
        for (let k = start; k < start + 12 * step; k += step) {
          if (alpha[k]! >= 192 && alpha[k + inward]! >= 192) paired++;
          if (matches(k)) outer++;
          if (matches(k + inward)) inner++;
        }
        return paired >= 9 && outer >= 3 && inner >= 3;
      };
      if (!supported(i) || !supported(i + 12 * step)) continue;
      seeds[i] = 1;
      palette[colors[i]!] = 1;
    } else {
      for (let k = i; k < end; k += step) {
        seeds[k] = seeds[k + inward] = 1;
        palette[colors[k]!] = palette[colors[k + inward]!] = 1;
      }
    }
    const depths = horizontal ? (y < top ? north : south) : (x < left ? west : east);
    depths[d] = depths[d]! + 1;
  }
  // A tall header must not inflate measured side widths. For missing
  // edges borrow the opposite measurement, then the narrowest available.
  function limit(depths: Uint32Array) {
    const total = depths.reduce((a, b) => a + b, 0);
    if (!total) return;
    let d = 0, seen = 0;
    while (seen < total * 0.9) seen += depths[++d]!;
    return d + 1; // one pixel of fringe
  }
  const w = limit(west), e = limit(east), n = limit(north), s = limit(south);
  const narrowest = Math.min(w ?? Infinity, e ?? Infinity, n ?? Infinity, s ?? Infinity);
  if (!Number.isFinite(narrowest)) return 0;
  const x0 = left - (w ?? e ?? narrowest), x1 = right + (e ?? w ?? narrowest);
  const y0 = top - (n ?? s ?? narrowest), y1 = bottom + (s ?? n ?? narrowest);
  const allowed = surround.map((_, key) =>
    Number(distinctive(key) && palette.some((present, seed) => !!present && similar(key, seed))));
  const material = new Uint8Array(alpha.length);
  for (let i = 0; i < alpha.length; i++) {
    const x = i % width, y = Math.floor(i / width);
    if (x >= x0 && x < x1 && y >= y0 && y < y1 && depth(x, y)) material[i] = allowed[colors[i]!]!;
  }

  const queue = new Int32Array(alpha.length);
  const missing = new Uint8Array(alpha.length);
  components(material.slice(), width, queue, pixels => {
    if (!pixels.some(i => !!seeds[i])) return;
    let minX = width, maxX = -1, minY = height, maxY = -1, observed = 0;
    for (const i of pixels) {
      if (alpha[i]! >= 192) observed++;
      const x = i % width, y = Math.floor(i / width);
      if (x >= left && x < right) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
      }
      if (y >= top && y < bottom) {
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
    if (maxX - minX + 1 < opening.width * 0.65 && maxY - minY + 1 < opening.height * 0.65) return;
    // A small fragment cannot justify borrowing across corners. Only
    // complete its own short cross-sections where the source shows a
    // distinct inner edge, never a uniform panel spanning the opening.
    const sparse = pixels.length > observed * 12;
    function supportedSection(i: number) {
      const x = i % width, y = Math.floor(i / width);
      const row = y >= top && y < bottom;
      if (!row && (x < left || x >= right)) return false;
      const dx = row ? (x < left ? -1 : 1) : 0;
      const dy = row ? 0 : (y < top ? -1 : 1);
      const d = depth(x, y);
      if (d > 12) return false;
      const inner = i - d * (dx + dy * width);
      if (allowed[bin(x - d * dx, y - d * dy)]) return false;
      for (let k = 1; k <= 12; k++) {
        const p = inner + k * (dx + dy * width);
        if ((row && Math.floor(p / width) !== y) || !material[p]) break;
        if (seeds[p]) return true;
      }
      return false;
    }
    for (const i of pixels) {
      if (alpha[i]! >= 128) continue;
      if (sparse && !supportedSection(i)) continue;
      // Preserve fractional coverage at silhouette boundaries.
      if (alpha[i] && (!(i % width) || i % width === width - 1 || !material[i - 1] || !material[i + 1]
        || !material[i - width] || !material[i + width])) continue;
      missing[i] = 1;
    }
  });
  let restored = 0;
  components(missing, width, queue, pixels => {
    // Keep small enclosed details and pinholes in otherwise intact rails.
    if (pixels.length < 12) {
      // A narrow slit can cross an entire rail. Keep compact pinholes.
      if (pixels.length < 6) return;
      const columns = new Set(pixels.map(i => i % width));
      const rows = new Set(pixels.map(i => Math.floor(i / width)));
      if (Math.max(columns.size, rows.size) < 6) return;
    }
    for (const i of pixels) alpha[i] = 255;
    restored += pixels.length;
  });
  return restored;
}
