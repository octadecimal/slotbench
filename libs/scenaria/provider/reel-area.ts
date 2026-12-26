// Find the reel area in a picture that had the inside of its frame painted a key
// color. Pure pixel work, so every caller reaches the same mask or refusal.
import type { Dimensions } from '../contracts/index.ts';

/** Offered to the painting in this order. The one the picture uses least is asked for. */
export const keyColors = [
  { name: 'bright green', hue: 120 },
  { name: 'bright magenta', hue: 300 },
  { name: 'bright blue', hue: 221 },
  { name: 'bright yellow', hue: 56 },
] as const;
export type KeyColor = typeof keyColors[number];

/** The limits a painted area is held to. Sizes and distances are shares of the picture. */
export const reelAreaLimits = Object.freeze({
  /** Degrees of hue either side of the key color. */
  hueTolerance: 30,
  /** Least difference between a pixel's strongest and weakest channel, out of 255. */
  minChroma: 64,
  /** Least change of one channel from the picture that was painted, out of 255. */
  minChange: 40,
  /** Parts up to twice this wide, in pixels, are thin: leaks and specks, unless they narrow to a point. */
  trim: 2,
  /** Joins up to this wide, in pixels, are bleeds: they never close a loop around something unpainted. */
  bleed: 2,
  /** The far half of a thin part against its near half. A leak's is as large, a point's a third. */
  maxTaper: 0.7,
  minArea: 0.12,
  minWidth: 0.35,
  minHeight: 0.3,
  /** How far the area's center may sit from the picture's center. */
  maxOffsetX: 0.12,
  maxOffsetY: 0.18,
  /** Share of its bounding box that the area covers. */
  minBoxFill: 0.65,
  /** A second area this large, beside the largest, means the reel area is split. */
  maxSecondArea: 0.1,
  /** Share of the area that the painting changed. The rest had the color already or are filled holes. */
  minPainted: 0.5,
  /** Least change across two pixels, in one channel, that counts as an edge of the picture. */
  edgeStep: 12,
  /** How far from the area's edge, in pixels, the picture's own edge may lie. */
  edgeReach: 4,
  /** Share of the top, left and right of the area that must each follow an edge the picture had. */
  minOwnEdge: 0.6,
  /**
   * The rings around the area, one pixel wide each, where an added frame shows.
   * Closer in, the paint's own soft edge changes up to nine tenths of a real frame.
   */
  ringFrom: 5,
  ringTo: 10,
  /** An added frame changes more than this of the top, left and right, all in one ring. */
  maxRingChange: 0.75,
});

const reasons = {
  missing: 'No area inside a frame could be marked.',
  small: 'The area found is too small for the reels.',
  large: 'The area found is not held inside a frame.',
  offCenter: 'The area found is too far from the middle of the picture.',
  split: 'The area found is split into separate parts.',
  broken: 'The area found is too irregular for the reels.',
  repainted: 'The frame around it was added by the painting.',
  unframed: 'The concept has no frame along its top and both sides.',
};
export type ReelAreaRefusal = keyof typeof reasons;

/** `mask` holds one coverage byte for each pixel: 255 where symbols may show. */
export type ReelArea = { mask: Uint8Array; refusal?: never }
  | { mask?: never; refusal: ReelAreaRefusal; message: string };

function refuse(refusal: ReelAreaRefusal): ReelArea {
  return { refusal, message: 'This concept has no clear reel area inside a frame. ' + reasons[refusal] };
}

function hasHue(rgba: Uint8Array, i: number, hue: number) {
  const r = rgba[i]!, g = rgba[i + 1]!, b = rgba[i + 2]!;
  const max = Math.max(r, g, b), chroma = max - Math.min(r, g, b);
  if (chroma < reelAreaLimits.minChroma) return false;
  const sector = max === r ? (g - b) / chroma : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
  const distance = Math.abs((sector * 60 + 360) % 360 - hue);
  return Math.min(distance, 360 - distance) <= reelAreaLimits.hueTolerance;
}

export function chooseKeyColor(picture: Uint8Array): KeyColor {
  let best: KeyColor = keyColors[0], least = Infinity;
  for (const color of keyColors) {
    let used = 0;
    for (let i = 0; i < picture.length; i += 4) if (hasHue(picture, i, color.hue)) used++;
    if (used < least) { best = color; least = used; }
  }
  return best;
}

/** How many set pixels lie in the square of `radius` around each pixel. */
function neighbors(mask: Uint8Array, { width, height }: Dimensions, radius: number) {
  const stride = width + 1;
  const sums = new Int32Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += mask[y * width + x]!;
      sums[(y + 1) * stride + x + 1] = sums[y * stride + x + 1]! + row;
    }
  }
  const counts = new Uint16Array(mask.length);
  for (let y = 0; y < height; y++) {
    const top = Math.max(0, y - radius) * stride, bottom = Math.min(height, y + radius + 1) * stride;
    for (let x = 0; x < width; x++) {
      const left = Math.max(0, x - radius), right = Math.min(width, x + radius + 1);
      counts[y * width + x] = sums[bottom + right]! - sums[bottom + left]! - sums[top + right]! + sums[top + left]!;
    }
  }
  return counts;
}

/** Visit every pixel joined side by side to `start` that `take` accepts and claims. */
function flood(start: number, { width, height }: Dimensions, stack: Int32Array, take: (i: number) => boolean) {
  if (!take(start)) return 0;
  stack[0] = start;
  let size = 1, visited = 0;
  while (size) {
    const i = stack[--size]!;
    visited++;
    const x = i % width;
    if (x > 0 && take(i - 1)) stack[size++] = i - 1;
    if (x < width - 1 && take(i + 1)) stack[size++] = i + 1;
    if (i >= width && take(i - width)) stack[size++] = i - width;
    if (i < width * (height - 1) && take(i + width)) stack[size++] = i + width;
  }
  return visited;
}

type Test = (i: number) => boolean;

/** Every pixel that is set, or that the picture's border can't reach. */
function fillHoles(mask: Uint8Array, size: Dimensions, stack: Int32Array) {
  const { width, height } = size;
  const filled = new Uint8Array(mask.length).fill(1);
  const reach = (p: number) => flood(p, size, stack, i => !mask[i] && !!filled[i] && !(filled[i] = 0));
  for (let x = 0; x < width; x++) { reach(x); reach(mask.length - width + x); }
  for (let y = 0; y < height; y++) { reach(y * width); reach(y * width + width - 1); }
  return filled;
}

/** The pixels whose whole square of `radius` is set. */
function erode(mask: Uint8Array, size: Dimensions, radius: number) {
  const counts = neighbors(mask, size, radius);
  return mask.map((_, i) => counts[i] === (2 * radius + 1) ** 2 ? 1 : 0);
}

/**
 * The largest part of the mask that is thicker than a leak, the other such parts,
 * and their sizes. Only pixels the painting changed count toward a size.
 */
function thickParts(mask: Uint8Array, changed: Uint8Array, size: Dimensions, stack: Int32Array) {
  const { trim } = reelAreaLimits;
  const core = erode(mask, size, trim);
  const labels = new Int32Array(mask.length);
  const sizes: number[] = [];
  for (let p = 0; p < mask.length; p++) {
    if (!core[p] || labels[p]) continue;
    const label = sizes.push(0);
    flood(p, size, stack, i => {
      if (!core[i] || labels[i]) return false;
      sizes[label - 1]! += changed[i]!;
      return !!(labels[i] = label);
    });
  }
  const largest = 1 + sizes.reduce((best, count, i) => count > sizes[best]! ? i : best, 0);
  const grown = (wanted: Test) => neighbors(core.map((set, i) => set && wanted(i) ? 1 : 0), size, trim);
  const main = grown(i => labels[i] === largest), rest = grown(i => labels[i] !== largest);
  return {
    main: mask.map((set, i) => set && main[i] ? 1 : 0),
    rest: mask.map((set, i) => set && rest[i] && !main[i] ? 1 : 0),
    first: labels.indexOf(largest),
    largest: sizes[largest - 1] ?? 0,
    second: Math.max(0, ...sizes.filter((_, i) => i !== largest - 1)),
  };
}

/** The painted area with its holes filled and its leaks cut, before any limit but the split. */
function areaOf(marked: Uint8Array, changed: Uint8Array, size: Dimensions) {
  const { width } = size;
  const stack = new Int32Array(marked.length);
  const painted = thickParts(marked, changed, size, stack);
  if (!painted.largest) return { ...painted, filled: painted.main };
  // Fill from the area alone, so leaks to a patch outside never close a loop around a rail.
  const joined = new Uint8Array(marked.length);
  flood(painted.first, size, stack, i => !!marked[i] && !painted.rest[i] && !joined[i] && !!(joined[i] = 1));
  const { bleed } = reelAreaLimits;
  const broad = neighbors(erode(joined, size, bleed / 2), size, bleed / 2);
  const whole = fillHoles(joined.map((set, i) => set && broad[i] ? 1 : 0), size, stack);
  joined.forEach((set, i) => { if (set) whole[i] = 1; });
  const { main: filled, rest } = thickParts(whole, changed, size, stack);

  // How many steps each thin pixel lies from the area it hangs on.
  const depth = new Uint16Array(marked.length);
  const beside = (i: number) => [i - 1, i + 1, i - width, i + width];
  const thin: Test = i => !!whole[i] && !filled[i] && !rest[i];
  let end = 0;
  for (let i = 0; i < whole.length; i++) if (thin(i) && beside(i).some(j => filled[j])) { depth[i] = 1; stack[end++] = i; }
  for (let next = 0; next < end; next++) {
    const i = stack[next]!;
    for (const j of beside(i)) if (thin(j) && !depth[j]) { depth[j] = depth[i]! + 1; stack[end++] = j; }
  }
  // Give back the thin parts that narrow to a point. A leak keeps its width, or ends in other paint.
  const seen = new Uint8Array(marked.length);
  for (let p = 0; p < whole.length; p++) {
    if (!depth[p] || seen[p]) continue;
    const part: number[] = [];
    let leaks = false, deepest = 0;
    flood(p, size, stack, i => {
      if (painted.rest[i] || rest[i]) leaks = true;
      if (!depth[i] || seen[i]) return false;
      part.push(i);
      deepest = Math.max(deepest, depth[i]!);
      return !!(seen[i] = 1);
    });
    let near = 0, far = 0;
    for (const i of part) {
      if (depth[i]! * 2 < deepest + 1) near++;
      if (depth[i]! * 2 > deepest + 1) far++;
    }
    if (!leaks && far <= near * reelAreaLimits.maxTaper) for (const i of part) filled[i] = 1;
  }
  return { ...painted, filled };
}

/** What the limits are held against. */
export function measureReelArea(picture: Uint8Array, painted: Uint8Array, size: Dimensions, key: KeyColor) {
  const { width, height } = size;
  const { minChange, edgeStep, edgeReach, ringFrom, ringTo } = reelAreaLimits;
  const pixels = width * height;
  if (picture.length !== pixels * 4 || painted.length !== pixels * 4) throw new Error('Expected two pictures of one size');
  const differ = (a: Uint8Array, i: number, b: Uint8Array, j: number, step: number) =>
    Math.abs(a[i]! - b[j]!) >= step || Math.abs(a[i + 1]! - b[j + 1]!) >= step || Math.abs(a[i + 2]! - b[j + 2]!) >= step;
  const changed = new Uint8Array(pixels), marked = new Uint8Array(pixels);
  const tones = [0, 1, 2].map(() => new Uint32Array(256));
  let total = 0;
  for (let p = 0, i = 0; p < pixels; p++, i += 4) {
    if (!differ(painted, i, picture, i, minChange)) continue;
    changed[p] = 1;
    if (!hasHue(painted, i, key.hue)) continue;
    marked[p] = 1;
    total++;
    tones.forEach((tone, c) => tone[painted[i + c]!]!++);
  }
  // A patch that looked like the paint already is painted too, although it didn't change.
  const paint = Uint8Array.from(tones, tone => {
    let count = 0;
    return tone.findIndex(n => (count += n) * 2 >= total);
  });
  for (let p = 0, i = 0; p < pixels; p++, i += 4) {
    if (!changed[p] && hasHue(painted, i, key.hue) && !differ(painted, i, paint, 0, minChange)) marked[p] = 1;
  }

  const { filled, largest, second } = areaOf(marked, changed, size);
  let count = 0, real = 0, sumX = 0, sumY = 0, left = width, top = height, right = -1, bottom = -1;
  const edges = { top: [0, 0], left: [0, 0], right: [0, 0] };
  const reach = Array.from({ length: ringTo - ringFrom + 1 }, (_, i) => ringFrom + i);
  const beyond = reach.map(() => ({ top: [0, 0], left: [0, 0], right: [0, 0] }));
  const offset = (x: number, y: number) =>
    4 * (Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x)));
  for (let p = 0; p < pixels; p++) {
    if (!filled[p]) continue;
    const x = p % width, y = (p - x) / width;
    count++;
    real += marked[p]! & changed[p]!;
    sumX += x + 0.5;
    sumY += y + 0.5;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
    // Look straight across the edge for one that the picture had. The bottom may be open.
    for (const [side, dx, dy] of [['top', 0, -1], ['left', -1, 0], ['right', 1, 0]] as const) {
      if (filled[p + dy * width + dx]) continue;
      edges[side][1]!++;
      reach.forEach((r, i) => {
        const q = offset(x + dx * r, y + dy * r) / 4;
        if (filled[q]) return;
        beyond[i]![side][0]! += changed[q]!;
        beyond[i]![side][1]!++;
      });
      for (let k = -edgeReach; k <= edgeReach; k++) {
        if (!differ(picture, offset(x + dx * (k - 1), y + dy * (k - 1)),
          picture, offset(x + dx * (k + 1), y + dy * (k + 1)), edgeStep)) continue;
        edges[side][0]!++;
        break;
      }
    }
  }
  const share = ([edged, sides]: number[]) => edged! / sides!;
  const boxWidth = right - left + 1, boxHeight = bottom - top + 1;
  return {
    filled, area: count / pixels, second: second / largest, painted: real / count,
    width: boxWidth / width, height: boxHeight / height, boxFill: count / (boxWidth * boxHeight),
    offsetX: Math.abs(sumX / count / width - 0.5), offsetY: Math.abs(sumY / count / height - 0.5),
    // A frame stands between its opening and the picture's edge, and the rings need room to see it.
    margin: Math.min(left, top, width - 1 - right, height - 1 - bottom),
    edges: { top: share(edges.top), left: share(edges.left), right: share(edges.right) },
    // The least changed of the three sides, ring by ring. A side with nothing to see is never unchanged.
    rings: beyond.map(sides => Math.min(...Object.values(sides).map(side => side[1] ? share(side) : 1))),
  };
}

/**
 * The mask of the key-colored area, or why there is none. `picture` is what was
 * painted and `painted` is the result, both RGBA at `size`.
 */
export function findReelArea(picture: Uint8Array, painted: Uint8Array, size: Dimensions, key: KeyColor): ReelArea {
  const limits = reelAreaLimits;
  const found = measureReelArea(picture, painted, size, key);
  if (!found.area || found.painted < limits.minPainted) return refuse('missing');
  // Two patches too small to be a reel area are not a reel area split in two.
  if (found.second >= limits.maxSecondArea) return refuse(found.area < limits.minArea ? 'small' : 'split');
  if (found.margin < limits.ringTo) return refuse('large');
  if (found.area < limits.minArea || found.width < limits.minWidth || found.height < limits.minHeight) {
    return refuse('small');
  }
  if (found.offsetX > limits.maxOffsetX || found.offsetY > limits.maxOffsetY) return refuse('offCenter');
  if (found.boxFill < limits.minBoxFill) return refuse('broken');
  if (found.rings.some(share => share > limits.maxRingChange)) return refuse('repainted');
  const { top, left, right } = found.edges;
  if (Math.min(top, left, right) < limits.minOwnEdge) return refuse('unframed');
  // One pixel of softening on each side of the edge.
  const soft = neighbors(found.filled, size, 1);
  return { mask: found.filled.map((_, i) => Math.round(soft[i]! * 255 / 9)) };
}
