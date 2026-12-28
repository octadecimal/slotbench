import type { Dimensions } from '../contracts/index.ts';
import { composite, type Sprite } from '../scene/index.ts';
import { scale, splitLayers, type LayersInput, type Picture } from './index.ts';

// ---------------------------------------------------------------- wording

const keep = ' Keep everything else exactly as it is, in the same place and at the same size, with the same colors, lighting and painted style.';

function named(phrase: string) {
  return 'the ' + phrase.replace(/^(?:(?:and|with|an?|the|one) )+/i, '').replace(/[.,;!? ]+$/, '');
}

/** The frame as the app reads it from the concept's text, or fixed words where it reads none. */
export function framePhrase(finish: string) {
  const clause = finish.split(/[.;,](?: |$)/).find(part => /\bframe\b/i.test(part));
  return clause && clause.split(' ').length <= 14 ? named(clause) : 'the large frame';
}

/** Every edit staged removal asks for, from the concept's own text. No scene gets words of its own. */
export function removalWords({ left, right, finish }: { left: string | undefined; right: string | undefined; finish: string }) {
  const sides = ([['left', left], ['right', right]] as const).flatMap(([side, name]) => name
    ? [{ side, prompt: `Remove ${named(name)} on the ${side}, with anything loose lying beside it. Show what is behind it.${keep}` }] : []);
  const objects = sides.map(({ prompt }) => prompt);
  if (objects.length < 2) {
    objects.push('Remove everything that stands in front of the frame in the middle of the picture, on both sides and along the bottom. '
      + `Show what is behind it, with the frame complete.${keep}`);
  }
  return { named: sides, objects, frame: `Remove ${framePhrase(finish)} in the middle of the picture, with any panel inside it. `
    + `Fill the place where it was with the scenery that is behind it, continuing seamlessly from around it.${keep}` };
}

/** Asks an edit to paint the missing part of a frame that is shown alone. */
export function completionWords(finish: string) {
  return `Complete ${framePhrase(finish)}. Its missing part continues unbroken around the corner, with the same width, molding and material as the rest of it.${keep}`;
}

// ---------------------------------------------------------------- pixels

type Rgba = Uint8Array;
type Mask = Uint8Array;

/** Blur one plane, with the edge pixels mirrored. */
export function blur(plane: Float32Array, { width, height }: Dimensions, sigma: number) {
  const radius = Math.ceil(sigma * 4);
  const kernel = Float32Array.from({ length: radius + 1 }, (_, i) => Math.exp(-i * i / (2 * sigma * sigma)));
  const total = kernel.reduce((sum, value, i) => sum + (i ? 2 : 1) * value, 0);
  kernel.forEach((value, i) => { kernel[i] = value / total; });
  const k0 = kernel[0]!;
  const pass = (from: Float32Array, length: number, lines: number, step: number, next: number) => {
    const to = new Float32Array(from.length);
    const mirror = (i: number) => {
      const at = i < 0 ? -i : i >= length ? 2 * length - 2 - i : i;
      return Math.min(length - 1, Math.max(0, at));
    };
    const safeStart = Math.min(radius, length);
    const safeEnd = Math.max(safeStart, length - radius);
    for (let line = 0; line < lines; line++) {
      const base = line * next;
      for (let i = 0; i < safeStart; i++) {
        let sum = from[base + i * step]! * k0;
        for (let k = 1; k <= radius; k++) {
          const a = i >= k ? i - k : mirror(i - k), b = i + k < length ? i + k : mirror(i + k);
          sum += (from[base + a * step]! + from[base + b * step]!) * kernel[k]!;
        }
        to[base + i * step] = sum;
      }
      for (let i = safeStart; i < safeEnd; i++) {
        const at = base + i * step;
        let sum = from[at]! * k0;
        for (let k = 1; k <= radius; k++) {
          const off = k * step;
          sum += (from[at - off]! + from[at + off]!) * kernel[k]!;
        }
        to[at] = sum;
      }
      for (let i = safeEnd; i < length; i++) {
        let sum = from[base + i * step]! * k0;
        for (let k = 1; k <= radius; k++) {
          const a = i >= k ? i - k : mirror(i - k), b = i + k < length ? i + k : mirror(i + k);
          sum += (from[base + a * step]! + from[base + b * step]!) * kernel[k]!;
        }
        to[base + i * step] = sum;
      }
    }
    return to;
  };
  return pass(pass(plane, width, height, 1, width), height, width, width, 1);
}

const linear = Float32Array.from({ length: 256 }, (_, i) => i <= 10 ? i / 255 / 12.92 : ((i / 255 + .055) / 1.055) ** 2.4);

/** Lab planes of a blurred picture, with lightness from 0 to 255 like the two color planes. */
function lab(rgba: Rgba, size: Dimensions, sigma: number) {
  const count = size.width * size.height;
  let rPlane = new Float32Array(count), gPlane = new Float32Array(count), bPlane = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const p = i * 4;
    rPlane[i] = rgba[p]!;
    gPlane[i] = rgba[p + 1]!;
    bPlane[i] = rgba[p + 2]!;
  }
  if (sigma) {
    rPlane = blur(rPlane, size, sigma);
    gPlane = blur(gPlane, size, sigma);
    bPlane = blur(bPlane, size, sigma);
  }
  const l0 = new Float32Array(count), l1 = new Float32Array(count), l2 = new Float32Array(count);
  const curve = (t: number) => t > .008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  for (let i = 0; i < count; i++) {
    const r = linear[Math.min(255, Math.max(0, Math.round(rPlane[i]!)))]!;
    const g = linear[Math.min(255, Math.max(0, Math.round(gPlane[i]!)))]!;
    const b = linear[Math.min(255, Math.max(0, Math.round(bPlane[i]!)))]!;
    const x = curve((.412453 * r + .35758 * g + .180423 * b) / .950456), y = curve(.212671 * r + .71516 * g + .072169 * b);
    const z = curve((.019334 * r + .119193 * g + .950227 * b) / 1.088754);
    l0[i] = (116 * y - 16) * 2.55;
    l1[i] = 500 * (x - y);
    l2[i] = 200 * (y - z);
  }
  return [l0, l1, l2] as const;
}

const middle = (values: Float32Array, share = .5) => values.length ? values.sort()[Math.floor((values.length - 1) * share)]! : 0;

/**
 * How far two pictures differ at each pixel. Both are blurred first, so repainted
 * texture cancels, and a drift of the whole picture's color is taken out. The
 * drift comes from the quarter that changed least, since a frame and its panel
 * can cover more than half of the picture.
 */
export function change(a: Rgba, b: Rgba, size: Dimensions) {
  const before = lab(a, size, 2.5), after = lab(b, size, 2.5);
  const delta = before.map((plane, c) => plane.map((value, i) => value - after[c]![i]!));
  const length = (drift: readonly number[]) => delta[0]!.map((value, i) =>
    Math.hypot(value - drift[0]!, delta[1]![i]! - drift[1]!, delta[2]![i]! - drift[2]!));
  const raw = length([0, 0, 0]);
  const limit = middle(raw.slice(), .25);
  return length(delta.map(plane => middle(plane.filter((_, i) => raw[i]! <= limit))));
}

/** Labels of the parts of a mask joined side by side, from 1, and their sizes by label. */
export function parts(mask: Mask, { width, height }: Dimensions) {
  const labels = new Int32Array(mask.length), sizes = [0];
  const stack: number[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || labels[start]) continue;
    const label = sizes.push(0) - 1;
    const visit = (i: number) => {
      if (mask[i] && !labels[i]) {
        labels[i] = label;
        stack.push(i);
      }
    };
    visit(start);
    while (stack.length) {
      const i = stack.pop()!, x = i % width;
      sizes[label]!++;
      if (x > 0) visit(i - 1);
      if (x < width - 1) visit(i + 1);
      if (i >= width) visit(i - width);
      if (i < width * (height - 1)) visit(i + width);
    }
  }
  return { labels, sizes };
}

/** Squared distance from each pixel to the nearest set one. */
function distances(mask: Mask, { width, height }: Dimensions) {
  const far = 1e9;
  const pass = (from: Float64Array, length: number, lines: number, step: number, next: number) => {
    const to = new Float64Array(from.length), hull = new Int32Array(length), border = new Float64Array(length + 1);
    for (let line = 0; line < lines; line++) {
      const at = (i: number) => from[line * next + i * step]!;
      let k = 0;
      hull[0] = 0;
      border[0] = -Infinity;
      border[1] = Infinity;
      for (let q = 1; q < length; q++) {
        const cross = () => (at(q) + q * q - at(hull[k]!) - hull[k]! ** 2) / (2 * q - 2 * hull[k]!);
        let s = cross();
        while (s <= border[k]!) {
          k--;
          s = cross();
        }
        hull[++k] = q;
        border[k] = s;
        border[k + 1] = Infinity;
      }
      k = 0;
      for (let q = 0; q < length; q++) {
        while (border[k + 1]! < q) k++;
        to[line * next + q * step] = (q - hull[k]!) ** 2 + at(hull[k]!);
      }
    }
    return to;
  };
  const from = Float64Array.from(mask, value => value ? 0 : far);
  return pass(pass(from, width, height, 1, width), height, width, width, 1);
}

const inverse = (mask: Mask) => mask.map(value => value ? 0 : 1);
const within = (mask: Mask, size: Dimensions, radius: number): Mask =>
  Uint8Array.from(distances(mask, size), value => value <= radius * radius ? 1 : 0);

/** Work on the part of a mask that holds everything set and a margin around it. The rest stays empty. */
function around(mask: Mask, { width, height }: Dimensions, margin: number, work: (part: Mask, size: Dimensions) => Mask): Mask {
  let left = width, right = -1, top = height, bottom = -1;
  mask.forEach((value, i) => {
    if (!value) return;
    const x = i % width, y = (i - x) / width;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = y;
  });
  const whole = new Uint8Array(mask.length);
  if (right < 0) return whole;
  left = Math.max(0, left - margin);
  top = Math.max(0, top - margin);
  const size = { width: Math.min(width, right + margin + 1) - left, height: Math.min(height, bottom + margin + 1) - top };
  const part = new Uint8Array(size.width * size.height);
  for (let y = 0; y < size.height; y++) part.set(mask.subarray((top + y) * width + left).subarray(0, size.width), y * size.width);
  const done = work(part, size);
  for (let y = 0; y < size.height; y++) whole.set(done.subarray(y * size.width, (y + 1) * size.width), (top + y) * width + left);
  return whole;
}

export const grow = (mask: Mask, size: Dimensions, radius: number) =>
  around(mask, size, Math.ceil(radius), (part, whole) => within(part, whole, radius));
/** One empty pixel around the mask is enough, because nothing empty lies nearer than that. */
export const shrink = (mask: Mask, size: Dimensions, radius: number) =>
  around(mask, size, 1, (part, whole) => inverse(within(inverse(part), whole, radius)));
const opened = (mask: Mask, size: Dimensions, radius: number) => grow(shrink(mask, size, radius), size, radius);
const closed = (mask: Mask, size: Dimensions, radius: number) => shrink(grow(mask, size, radius), size, radius);

/** Everything the picture's border can't reach. */
export function fillHoles(mask: Mask, size: Dimensions): Mask {
  const { width, height } = size;
  const { labels } = parts(inverse(mask), size);
  const outer = new Set<number>();
  for (let x = 0; x < width; x++) outer.add(labels[x]!).add(labels[width * (height - 1) + x]!);
  for (let y = 0; y < height; y++) outer.add(labels[y * width]!).add(labels[y * width + width - 1]!);
  return mask.map((value, i) => value || !outer.has(labels[i]!) ? 1 : 0);
}

function largest(mask: Mask, size: Dimensions): Mask {
  const { labels, sizes } = parts(mask, size);
  const best = sizes.reduce((found, value, i) => value > sizes[found]! ? i : found, 0);
  return mask.map((_, i) => best && labels[i] === best ? 1 : 0);
}

/** A mask as coverage, full inside and gone about two pixels outside it. */
export function soften(mask: Mask, size: Dimensions): Uint8Array {
  return Uint8Array.from(blur(Float32Array.from(mask), size, 1.2), value =>
    Math.round(255 * Math.min(1, Math.max(0, (value - .25) / .5))));
}

/**
 * Known colors or differences spread smoothly over the whole picture. `sample` gives
 * them where they are known. Near one the closest decide, then the farther ones, and
 * deep inside a gap the value goes to zero, the later the smaller `hold` is.
 */
function spread(sample: (i: number) => ArrayLike<number> | undefined, { width, height }: Dimensions, hold: number) {
  const block = 8, small = { width: Math.ceil(width / block), height: Math.ceil(height / block) };
  const sums = [0, 1, 2, 3].map(() => new Float32Array(small.width * small.height));
  for (let i = 0; i < width * height; i++) {
    const values = sample(i);
    if (!values) continue;
    const x = i % width, at = Math.floor((i - x) / width / block) * small.width + Math.floor(x / block);
    for (let c = 0; c < 3; c++) sums[c]![at]! += values[c]!;
    sums[3]![at]!++;
  }
  const near = sums.map(plane => blur(plane, small, 2)), far = sums.map(plane => blur(plane, small, 9));
  const weight = near[3]!.map((value, i) => value + .02 * far[3]![i]! + hold);
  const planes = [0, 1, 2].map(c => near[c]!.map((value, i) => (value + .02 * far[c]![i]!) / weight[i]!));
  return (i: number) => {
    const px = i % width, x = Math.min(small.width - 1, Math.max(0, (px + .5) / block - .5)), y = Math.min(small.height - 1, Math.max(0, ((i - px) / width + .5) / block - .5));
    const u = Math.floor(x), v = Math.floor(y), dx = x - u, dy = y - v;
    const right = Math.min(u + 1, small.width - 1), bottom = Math.min(v + 1, small.height - 1);
    const a = v * small.width + u, b = v * small.width + right;
    const c0 = bottom * small.width + u, d = bottom * small.width + right;
    return planes.map(plane => (plane[a]! * (1 - dx) + plane[b]! * dx) * (1 - dy) + (plane[c0]! * (1 - dx) + plane[d]! * dx) * dy);
  };
}

/**
 * A model repaints the whole picture a shade off. Take the difference it shows
 * where `truth` is visible, spread it smoothly and take it out everywhere, so a
 * filled area leaves no outline.
 */
export function matchColors(fill: Rgba, truth: Rgba, hidden: Mask, size: Dimensions): Rgba {
  const shift = spread(i => {
    if (hidden[i]) return;
    const difference = [0, 1, 2].map(c => truth[i * 4 + c]! - fill[i * 4 + c]!);
    // More than a shade is something else that stands or glows there in one of the two.
    return difference.some(value => Math.abs(value) > 16) ? undefined : difference;
  }, size, .5);
  const out = fill.slice();
  for (let i = 0; i < hidden.length; i++) {
    shift(i).forEach((value, c) => { out[i * 4 + c] = Math.min(255, Math.max(0, Math.round(fill[i * 4 + c]! + value))); });
  }
  return out;
}

// A picture repainted a little all over needs a higher floor.
const editNoise = (difference: Float32Array) => 3.5 * middle(difference.slice(), .2);

// How far apart the parts of one object can lie.
const close = 24;

/** What an edit changed, on one side or everywhere: strong changes with the weaker ones around them, without specks. */
function changed(difference: Float32Array, size: Dimensions, holes: 'fill' | 'keep', noise: number, side?: 'left' | 'right'): Mask {
  const low = Math.max(13, noise), high = Math.max(28, low + 12);
  const weak = Uint8Array.from(difference, value => value > low ? 1 : 0);
  const { labels, sizes } = parts(weak, size);
  const strong = new Set<number>();
  difference.forEach((value, i) => { if (value > high) strong.add(labels[i]!); });
  const all = weak.map((value, i) => value && strong.has(labels[i]!) && sizes[labels[i]!]! >= 150 ? 1 : 0);
  const least = side ? Math.min(2500, .0032 * all.length) : 2500;
  const kept = side ? standing(onSide(all, size, side), size, least) : all;
  // A small part counts only beside a large one.
  const again = parts(kept, size);
  const large = Math.max(least, .04 * Math.max(...again.sizes));
  const near = grow(kept.map((_, i) => again.sizes[again.labels[i]!]! >= large ? 1 : 0), size, close);
  const beside = new Set<number>();
  near.forEach((value, i) => { if (value && kept[i]) beside.add(again.labels[i]!); });
  const whole = closed(kept.map((value, i) => value && beside.has(again.labels[i]!) ? 1 : 0), size, 2);
  return holes === 'fill' ? fillHoles(whole, size) : whole;
}

/** Keep only components that touch at least one anchor pixel. */
export function connectedTo(mask: Mask, anchors: Mask, size: Dimensions): Mask {
  const { labels, sizes } = parts(mask, size);
  const keep = new Uint8Array(sizes.length);
  anchors.forEach((value, i) => {
    if (value && labels[i]) keep[labels[i]] = 1;
  });
  return Uint8Array.from(labels, label => keep[label]!);
}

/** Take weaker changes connected to a known outline, where a cut leaves scraps. */
function followEdge(outline: Mask, difference: Float32Array, size: Dimensions, noise: number) {
  const nearby = grow(outline, size, 5);
  // The edge can use weaker evidence than the initial outline.
  const low = Math.max(8, noise * (8 / 13));
  const eligible = nearby.map((value, i) => outline[i] || (value && difference[i]! > low) ? 1 : 0);
  return connectedTo(eligible, outline, size);
}

// ---------------------------------------------------------------- layers

/** The model's background can be a shade short of opaque. */
const solid = (rgba: Rgba) => rgba.map((value, i) => i % 4 === 3 ? 255 : value);
const channel = (rgba: Rgba, c: number) => rgba.filter((_, i) => i % 4 === c);
const picture = (size: Dimensions, pixels: Uint8Array): Picture => ({ ...size, pixels });
const empty = (size: Dimensions) => picture(size, new Uint8Array(size.width * size.height));

function layerSprite(name: string, kind: 'background' | 'frame', size: Dimensions): Sprite {
  return { elementId: name, kind, imageId: name, size, opacity: 1, tint: '#ffffff', transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 } };
}

/** The picture with only the foreground taken off, by the shared function with no reel area yet. */
export function withoutForeground(input: Omit<LayersInput, 'reelMask'>): Rgba {
  const size = { width: input.concept.width, height: input.concept.height };
  const { background, frame } = splitLayers({ ...input, reelMask: empty(size) });
  const names = frame ? ['background', 'frame'] as const : ['background'] as const;
  return composite(size, names.map(name => layerSprite(name, name, size)), new Map([['background', background], ...(frame ? [['frame', frame] as const] : [])]));
}

/** Whether what a frame's removal changed stands above the reel area and on both sides of it. A frame open below can be shorter than its opening. */
export function surrounds(frame: Mask, reel: Uint8Array, { width, height }: Dimensions) {
  return ([[0, -1], [-1, 0], [1, 0]] as const).every(([dx, dy]) => {
    let edge = 0, found = 0;
    for (let i = 0; i < reel.length; i++) {
      let x = i % width + dx, y = Math.floor(i / width) + dy;
      if (reel[i]! < 128 || (reel[i + dy * width + dx] ?? 0) >= 128) continue;
      edge++;
      for (; x >= 0 && y >= 0 && x < width && y < height; x += dx, y += dy) {
        if (frame[y * width + x] && reel[y * width + x]! < 128) { found++; break; }
      }
    }
    return edge > 0 && found >= .4 * edge;
  });
}

/** What a method knows once the reel area is found. Pictures may be any size Slice 3 takes. */
export type Split = {
  foreground: Picture;
  background: Picture;
  frame?: { coverage: Picture; fill: Picture } | undefined;
  /** The frame carries a panel behind the symbols. */
  carriesPanel?: boolean | undefined;
};

/** How far past the reel area the Frame gets a strip of its own, in pixels, where the split first met a rail. */
export const stripWidth = 5;

/**
 * Prepare the inputs to splitLayers. `bare` is the
 * picture without the foreground. The reel mask and a frame's coverage never meet
 * exactly, and the concept's rail shows in between. That sliver belongs to the
 * Frame, and what is behind it comes from the background's fill.
 */
export function assemblyInput(concept: Rgba, size: Dimensions, split: Split, bare: Rgba, reel: Uint8Array): LayersInput {
  const input = { concept: picture(size, concept), foreground: split.foreground, background: split.background, frame: split.frame, reelMask: picture(size, reel) };
  const panel = split.frame && split.carriesPanel ? picture(size, reel.map(value => value ? 255 : 0)) : undefined;
  let panelFill = bare;
  if (split.frame) {
    const inside = reel.map(value => value ? 1 : 0);
    const own = splitLayers({ ...input, foreground: empty(size), reelMask: empty(size) }).frame!;
    const edge = grow(inside, size, stripWidth), beside = grow(inside.map((_, i) => own[i * 4 + 3]! > 128 ? 1 : 0), size, 9);
    const coverage = inside.map((_, i) => Math.max(own[i * 4 + 3]!, edge[i] && beside[i] && reel[i]! < 255 ? 255 : 0));
    // A color picture any size becomes one of the concept's size where the foreground hides everything.
    const scaled = (fill: Picture) => splitLayers({ ...input, frame: undefined, foreground: picture(size, new Uint8Array(reel.length).fill(255)), background: fill, reelMask: empty(size) }).background;
    let fill = split.frame.fill;
    if (coverage.some((value, i) => value > own[i * 4 + 3]!)) {
      const extended = scaled(fill);
      coverage.forEach((value, i) => {
        if (value > own[i * 4 + 3]!) extended.set(bare.subarray(i * 4, i * 4 + 4), i * 4);
      });
      fill = picture(size, extended);
    }
    input.frame = { coverage: picture(size, coverage), fill };
    if (!panel) {
      const behind = scaled(split.background), deep = soften(shrink(reel.map(value => value === 255 ? 1 : 0), size, 6), size);
      panelFill = bare.map((value, i) => Math.round((value * deep[i >> 2]! + behind[i]! * (255 - deep[i >> 2]!)) / 255));
    }
  }
  return { ...input, panel, panelFill: picture(size, panelFill) };
}

/** What removing the frame from `bare` gave. The frame stays in the background when the change doesn't run round the reel area. */
export function frameFromEdit(bare: Rgba, edited: Rgba, size: Dimensions, reel: Uint8Array): Partial<Split> {
  const difference = change(bare, edited, size);
  const noise = editNoise(difference);
  const inside = reel.map(value => value >= 128 ? 1 : 0);
  // A rail can cross scenery of its own color. Allow the same narrow gap
  // between a rail and the opening that closing can bridge along the rail.
  const changes = closed(changed(difference, size, 'keep', noise), size, 8);
  const frame = connectedTo(changes, grow(inside, size, 8), size);
  if (!surrounds(frame, reel, size)) return {};
  let count = 0, gone = 0;
  inside.forEach((value, i) => { if (value) { count++; if (difference[i]! > 13) gone++; } });
  const outline = fillHoles(frame.map((value, i) => value || inside[i] ? 1 : 0), size);
  const whole = grow(followEdge(outline, difference, size, noise), size, 1);
  const coverage = soften(whole, size);
  const matched = matchColors(edited, bare, grow(whole, size, rim), size);
  const background = bare.slice();
  coverage.forEach((value, i) => {
    if (value) background.set(matched.subarray(i * 4, i * 4 + 4), i * 4);
  });
  return { frame: { coverage: picture(size, coverage), fill: picture(size, bare) },
    carriesPanel: gone > count / 2, background: picture(size, background) };
}

const rim = 3;

/** Where a removal took something off, and the edit in the colors of the picture around it. */
function removed(bare: Rgba, edited: Rgba, size: Dimensions, side?: 'left' | 'right') {
  const difference = change(bare, edited, size);
  const noise = editNoise(difference);
  const area = changed(difference, size, 'fill', noise, side);
  // The rim takes the object's own soft edge along, which would stay behind as an outline.
  const gone = grow(followEdge(area, difference, size, noise), size, rim);
  return { gone, matched: matchColors(edited, bare, grow(gone, size, rim), size) };
}

/** The parts that have their middle on one side of the picture. */
function onSide(mask: Mask, size: Dimensions, side: 'left' | 'right'): Mask {
  const { labels, sizes } = parts(mask, size), sums = new Float64Array(sizes.length);
  labels.forEach((label, i) => { sums[label]! += i % size.width + .5; });
  return Uint8Array.from(labels, label => label && (sums[label]! / sizes[label]! < size.width / 2) === (side === 'left') ? 1 : 0);
}

/**
 * The groups of parts with at least that many pixels at a lower side, where an object stands,
 * or everything when none has. A group that only reaches into the side needs twice as many in
 * all: in a saved split, an animal far away beside the object had 1.5 times as many.
 */
function standing(mask: Mask, size: Dimensions, least: number): Mask {
  const { labels, sizes } = parts(grow(mask, size, close / 2), size), groups = sizes.map(() => ({ count: 0, low: 0 }));
  mask.forEach((value, i) => {
    const group = value && groups[labels[i]!];
    if (!group) return;
    group.count++;
    if (atSide(i, size)) group.low++;
  });
  const stands = groups.map(({ count, low }) => low >= least || (low > 0 && count >= 2 * least));
  const kept = mask.map((value, i) => value && stands[labels[i]!] ? 1 : 0);
  return kept.includes(1) ? kept : mask;
}

/** How far two pictures differ at a pixel, as the largest difference of any channel. */
const gap = (a: Rgba, b: Rgba, i: number) => Math.max(...[0, 1, 2].map(c => Math.abs(a[i * 4 + c]! - b[i * 4 + c]!)));

/** Add what one removal changed to the foreground, and take the edit's pixels only there. */
export function applyRemoval(concept: Rgba, size: Dimensions, before: { bare: Rgba; foreground: Mask }, edited: Rgba) {
  const { gone, matched } = removed(before.bare, edited, size);
  const foreground = before.foreground.map((value, i) => value || gone[i] ? 1 : 0);
  const fill = before.bare.slice();
  soften(gone, size).forEach((value, i) => { if (value) fill.set(matched.subarray(i * 4, i * 4 + 4), i * 4); });
  const coverage = picture(size, soften(foreground, size));
  return { foreground, coverage,
    bare: withoutForeground({ concept: picture(size, concept), foreground: coverage, background: picture(size, fill) }) };
}

/**
 * The split without one more object, which its foreground takes over. The layers
 * it has keep their own edges. Under the object, the Frame shows what the edit
 * shows inside the Frame's cover, and the background shows it outside.
 */
export function removeLeftover(size: Dimensions, split: Split, concept: Rgba, edited: Rgba, side: 'left' | 'right'): Split {
  return applyLeftover(size, split, concept, edited, side, false).split;
}

/** Same as `removeLeftover`, also returning the unblurred object mask (excluding soft board illumination) when requested. */
export function removeLeftoverWithMask(size: Dimensions, split: Split, concept: Rgba, edited: Rgba, side: 'left' | 'right', withMask = true) {
  return applyLeftover(size, split, concept, edited, side, withMask);
}

function applyLeftover(size: Dimensions, split: Split, concept: Rgba, edited: Rgba, side: 'left' | 'right', withMask: boolean): { split: Split; taken?: Mask } {
  const { gone, matched } = removed(concept, edited, size, side);
  if (!gone.includes(1)) return { split };
  const full = (part: Picture, channels: 1 | 4) => scale(part, size, channels).slice();
  const foreground = full(split.foreground, 1), background = full(split.background, 4);
  const coverage = split.frame && full(split.frame.coverage, 1), fill = split.frame && full(split.frame.fill, 4);
  const before = foreground.slice(), behind = new Uint8Array(gone.length);
  if (coverage) uncovered(coverage, gone, matched, size).forEach((value, i) => { coverage[i] = Math.max(coverage[i]!, value); });
  // What looks the same without the object isn't part of it. It would cover the symbols beside the object.
  const seen = parts(closed(gone.map((value, i) => value && gap(concept, matched, i) > visible ? 1 : 0), size, 2), size);
  const filled = fillHoles(Uint8Array.from(seen.labels, label => label && seen.sizes[label]! >= 60 ? 1 : 0), size);
  const clear = openHoles(filled.map((value, i) => value && !seen.labels[i] ? 1 : 0), size, i => gap(concept, matched, i), coverage);
  const own = filled.map((value, i) => value && !clear[i] ? 1 : 0);
  soften(own, size).forEach((value, i) => { foreground[i] = Math.max(foreground[i]!, value); });
  soften(gone, size).forEach((value, i) => {
    // Under an object taken off before, this edit still shows that object.
    if (!value || (before[i]! >= 64 && !own[i])) return;
    const shown = matched.subarray(i * 4, i * 4 + 4), framed = coverage?.[i] ?? 0;
    if (framed) fill?.set(shown, i * 4);
    if (!framed) background.set(shown, i * 4);
    else if (gap(background, concept, i) <= alike) behind[i] = 1;
  });
  // The edit shows the frame there. What is behind it comes from the scenery around it.
  if (behind.includes(1)) {
    const patch = grow(closed(behind, size, 4), size, 4);
    const scenery = spread(i => patch[i] ? undefined : background.subarray(i * 4, i * 4 + 3), size, 1e-6);
    soften(patch, size).forEach((value, i) => {
      // Only where the layers above hide it, so the screen at rest stays as it is.
      const share = Math.min(value, 2 * Math.max(foreground[i]!, coverage?.[i] ?? 0) - 255) / 255;
      if (share > 0) scenery(i).forEach((color, c) => { background[i * 4 + c] = Math.round(background[i * 4 + c]! * (1 - share) + color * share); });
    });
  }
  const next: Split = { ...split, foreground: picture(size, foreground), background: picture(size, background),
    ...(coverage && fill && { frame: { coverage: picture(size, coverage), fill: picture(size, fill) } }) };
  return withMask ? { split: next, taken: extractObjectMask(concept, matched, gone, size, coverage) } : { split: next };
}

/**
 * The holes of an object that symbols can be seen through: large spots over the frame's
 * opening that the edit left as they were. A small spot is a part of the object that has
 * the color behind it by chance, and a large dark part only comes close to that color: in
 * saved splits it was 13 levels off, and holes at most 6.
 */
function openHoles(spots: Mask, size: Dimensions, off: (i: number) => number, coverage: Uint8Array | undefined): Mask {
  const frame = coverage?.map(value => value >= 128 ? 1 : 0);
  const opening = frame && largest(fillHoles(frame, size).map((value, i) => value && !frame[i] ? 1 : 0), size);
  // Without a closed frame, the opening isn't known yet. In saved splits it left at least 11.7% of the width on each side.
  const known = opening && central(opening, size) ? opening : undefined;
  const over = (i: number) => known ? known[i] : Math.abs((i % size.width + .5) / size.width - .5) < .383;
  const { labels, sizes } = parts(spots, size), holes = sizes.map(() => ({ off: 0, over: false }));
  labels.forEach((label, i) => {
    const hole = label && holes[label];
    if (!hole) return;
    hole.off += off(i);
    if (over(i)) hole.over = true;
  });
  const open = holes.map((hole, label) => hole.over && sizes[label]! >= 250 && hole.off <= visible / 2 * sizes[label]!);
  // The object keeps its soft edge, so a thin part between two holes, such as a twig, stays solid.
  return shrink(Uint8Array.from(labels, label => open[label] ? 1 : 0), size, 2);
}

/**
 * What an object hid of the frame's outer edge, as coverage: the places close to
 * the frame, turned away from the middle of the picture, where the edit has the
 * colors of the frame rather than those of the scenery beside it.
 */
function uncovered(coverage: Uint8Array, gone: Mask, edited: Rgba, size: Dimensions): Uint8Array {
  const { width, height } = size, reach = Math.round(width / 48);
  const frame = coverage.map(value => value >= 128 ? 1 : 0), distance = distances(frame, size);
  // Each side of the picture is walked from its middle outwards, so the opening is never outside.
  const outside = new Uint8Array(frame.length);
  const walk = (start: number, step: number, count: number) => {
    for (let i = start, n = 0, met = 0; n < count; n++, i += step) { if (frame[i]) met = 1; else if (met) outside[i] = 1; }
  };
  const x = width >> 1, y = height >> 1;
  for (let row = 0; row < height; row++) { walk(row * width + x, 1, width - x); walk(row * width + x, -1, x + 1); }
  for (let column = 0; column < width; column++) { walk(y * width + column, width, height - y); walk(y * width + column, -width, y + 1); }
  const planes = lab(edited, size, 0), known: { at: number; framed: boolean }[] = [], asked: number[] = [];
  const beside = grow(gone.map((value, i) => value && distance[i]! <= reach ** 2 ? 1 : 0), size, reach);
  gone.forEach((value, i) => {
    const near = distance[i]! <= reach ** 2;
    if (value && !frame[i] && near && outside[i]) asked.push(i);
    else if (beside[i] && i % 7 === 0 && (frame[i] ? !gone[i] : outside[i] && !near)) known.push({ at: i, framed: Boolean(frame[i]) });
  });
  if (!asked.length || !known.length) return new Uint8Array(frame.length);
  const found = frame.slice();
  const [p0, p1, p2] = planes;
  const nKnown = known.length;
  const kx = new Float64Array(nKnown), ky = new Float64Array(nKnown);
  const kl = new Float32Array(nKnown), ka = new Float32Array(nKnown), kb = new Float32Array(nKnown);
  const kf = new Uint8Array(nKnown);
  for (let j = 0; j < nKnown; j++) {
    const { at, framed } = known[j]!;
    kx[j] = at % width;
    ky[j] = Math.floor(at / width);
    kl[j] = p0[at]!;
    ka[j] = p1[at]!;
    kb[j] = p2[at]!;
    kf[j] = framed ? 1 : 0;
  }
  for (const i of asked) {
    const ix = i % width, iy = Math.floor(i / width);
    const il = p0[i]!, ia = p1[i]!, ib = p2[i]!;
    let best = Infinity;
    for (let j = 0; j < nKnown; j++) {
      // A near sample says more than a far one, so four pixels count as one level of color.
      const across = (ix - kx[j]!) / 4, down = (iy - ky[j]!) / 4;
      const dl = il - kl[j]!, da = ia - ka[j]!, db = ib - kb[j]!;
      const far = across * across + down * down + dl * dl + da * da + db * db;
      if (far < best) { best = far; found[i] = kf[j]!; }
    }
  }
  const joined = connectedTo(opened(closed(found, size, 2), size, 5).map((value, i) => value || frame[i] ? 1 : 0), frame, size);
  // The frame keeps its own edge everywhere else.
  const edge = grow(joined.map((value, i) => value && !frame[i] && gone[i] ? 1 : 0), size, rim);
  return soften(joined, size).map((value, i) => edge[i] && gone[i] ? value : 0);
}
const visible = 12, alike = 32;

// The splitting model can return a piece of the picture and leave the same thing
// in the picture behind it. In Slice 5's splits, taking such a copy away left at
// least 96% of its place as it was, and a real piece at most 61%. Blurring hides a
// piece that is thin or faint, so where a copy seems the same, its color must be the
// same on average too: within 5 levels for a copy there, and 18 off for the thinnest real piece.
// A piece can be lighter in one half and darker in the other, so the average without the
// signs counts as well. A copy's texture is painted again, which gives up to 21 levels there.
const copied = .8, shade = 10, uneven = 24;

/** The foreground without its copies: the pieces that `bare`, the picture without the foreground, still shows. */
export function dropCopies(concept: Rgba, size: Dimensions, foreground: Picture, bare: Rgba): Picture {
  const coverage = scale(foreground, size, 1), difference = change(concept, bare, size);
  // A piece is what stays joined where the coverage is solid, with its soft edge. Clearer parts are pieces of their own.
  const solid = coverage.map(value => value >= 128 ? 1 : 0), edge = grow(solid, size, rim);
  const pieces = parts(solid, size), veils = parts(coverage.map((value, i) => value && !edge[i] ? 1 : 0), size);
  const labels = pieces.labels.map((label, i) => label || (veils.labels[i] ? veils.labels[i] + pieces.sizes.length - 1 : 0));
  const sizes = [...pieces.sizes, ...veils.sizes.slice(1)];
  const same = new Float64Array(sizes.length), shift = [0, 1, 2].map(() => ({ sum: new Float64Array(sizes.length), far: new Float64Array(sizes.length) }));
  labels.forEach((label, i) => {
    if (difference[i]! >= 13) return;
    same[label]!++;
    shift.forEach(({ sum, far }, c) => {
      const difference = concept[i * 4 + c]! - bare[i * 4 + c]!;
      sum[label]! += difference;
      far[label]! += Math.abs(difference);
    });
  });
  const copy = sizes.map((count, label) => label > 0 && same[label]! >= copied * count
    && shift.every(({ sum, far }) => Math.abs(sum[label]!) < shade * same[label]! && far[label]! < uneven * same[label]!));
  if (!copy.includes(true)) return foreground;
  // A piece takes its soft edge along.
  const near = (wanted: boolean) => distances(Uint8Array.from(labels, label => label && copy[label] === wanted ? 1 : 0), size);
  const toCopy = near(true), toReal = near(false);
  return picture(size, coverage.map((value, i) => toCopy[i]! < toReal[i]! ? 0 : value));
}

// A +16 RGB illumination shift has unblurred Lab distance <= 21.91 across the whole RGB cube;
// strong object pixels exceed 25, while lower-contrast parts of an object are recovered by
// color continuity in `concept` from its strong core without crossing into adjacent illumination.
const objectDelta = 25;
const colorStep = 12;
const colorDrift = 24;

/**
 * Grow from `seeds` within `allowed` across 4-connected neighbors whose unblurred Lab color
 * in `planes` changes smoothly (`<= maxStep` per step and `<= maxDrift` from the entering seed).
 */
function growColorContinuous(
  allowed: Mask,
  seeds: Mask,
  planes: readonly [Float32Array, Float32Array, Float32Array],
  { width, height }: Dimensions,
  maxStep: number,
  maxDrift: number,
): Mask {
  const [l0, l1, l2] = planes;
  const reached = new Uint8Array(allowed.length);
  const origin = new Int32Array(allowed.length).fill(-1);
  const queue = new Int32Array(allowed.length);
  let head = 0, tail = 0;
  for (let i = 0; i < seeds.length; i++) {
    if (seeds[i] && allowed[i]) {
      reached[i] = 1;
      origin[i] = i;
      queue[tail++] = i;
    }
  }
  const stepSq = maxStep * maxStep;
  const driftSq = maxDrift * maxDrift;
  const tryVisit = (from: number, to: number) => {
    if (!allowed[to] || reached[to]) return;
    const dl = l0[to]! - l0[from]!, da = l1[to]! - l1[from]!, db = l2[to]! - l2[from]!;
    if (dl * dl + da * da + db * db > stepSq) return;
    const src = origin[from]!;
    const sl = l0[to]! - l0[src]!, sa = l1[to]! - l1[src]!, sb = l2[to]! - l2[src]!;
    if (sl * sl + sa * sa + sb * sb > driftSq) return;
    reached[to] = 1;
    origin[to] = src;
    queue[tail++] = to;
  };
  while (head < tail) {
    const i = queue[head++]!;
    const x = i % width;
    if (x > 0) tryVisit(i, i - 1);
    if (x < width - 1) tryVisit(i, i + 1);
    if (i >= width) tryVisit(i, i - width);
    if (i < width * (height - 1)) tryVisit(i, i + width);
  }
  return reached;
}

/** Fast separable rectangular dilation of `mask` by `(rx, ry)` pixels. */
function growBox(mask: Mask, { width, height }: Dimensions, rx: number, ry: number): Mask {
  const horiz = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    for (let x = 0; x <= Math.min(rx, width - 1); x++) sum += mask[row + x]!;
    for (let x = 0; x < width; x++) {
      if (sum > 0) horiz[row + x] = 1;
      const drop = x - rx;
      if (drop >= 0) sum -= mask[row + drop]!;
      const add = x + rx + 1;
      if (add < width) sum += mask[row + add]!;
    }
  }
  const out = new Uint8Array(mask.length);
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let y = 0; y <= Math.min(ry, height - 1); y++) sum += horiz[y * width + x]!;
    for (let y = 0; y < height; y++) {
      if (sum > 0) out[y * width + x] = 1;
      const drop = y - ry;
      if (drop >= 0) sum -= horiz[drop * width + x]!;
      const add = y + ry + 1;
      if (add < height) sum += horiz[add * width + x]!;
    }
  }
  return out;
}

/**
 * Margin around `opening` wide enough to enclose shifted boards, board rings, and slightly
 * inset reel masks without reaching exterior side props or hanging ornaments.
 */
function boardMarginZone(opening: Mask, size: Dimensions): Mask {
  const rx = Math.max(10, Math.round(size.width * .05));
  const ry = Math.max(10, Math.round(size.height * .05));
  return growBox(opening, size, rx, ry);
}

const fineStep = 10;
const coarseStep = 20;

function packBin(l: number, a: number, b: number, step: number) {
  const bl = Math.max(0, Math.min(63, Math.round(l / step)));
  const ba = Math.max(0, Math.min(63, Math.round((a + 160) / step)));
  const bb = Math.max(0, Math.min(63, Math.round((b + 160) / step)));
  return (bl << 12) | (ba << 6) | bb;
}

function hasNearFineBin(set: ReadonlySet<number>, l: number, a: number, b: number) {
  const bl = Math.max(0, Math.min(63, Math.round(l / fineStep)));
  const ba = Math.max(0, Math.min(63, Math.round((a + 160) / fineStep)));
  const bb = Math.max(0, Math.min(63, Math.round((b + 160) / fineStep)));
  const center = (bl << 12) | (ba << 6) | bb;
  if (set.has(center)) return true;
  if (bl > 0 && set.has(((bl - 1) << 12) | (ba << 6) | bb)) return true;
  if (bl < 63 && set.has(((bl + 1) << 12) | (ba << 6) | bb)) return true;
  if (ba > 0 && set.has((bl << 12) | ((ba - 1) << 6) | bb)) return true;
  if (ba < 63 && set.has((bl << 12) | ((ba + 1) << 6) | bb)) return true;
  if (bb > 0 && set.has((bl << 12) | (ba << 6) | (bb - 1))) return true;
  if (bb < 63 && set.has((bl << 12) | (ba << 6) | (bb + 1))) return true;
  return false;
}

function addCoarseNeighbors(set: Set<number>, key: number) {
  const bl = (key >> 12) & 63, ba = (key >> 6) & 63, bb = key & 63;
  for (let dl = -1; dl <= 1; dl++) {
    const nl = bl + dl;
    if (nl < 0 || nl > 63) continue;
    for (let da = -1; da <= 1; da++) {
      const na = ba + da;
      if (na < 0 || na > 63) continue;
      for (let db = -1; db <= 1; db++) {
        const nb = bb + db;
        if (nb < 0 || nb > 63) continue;
        set.add((nl << 12) | (na << 6) | nb);
      }
    }
  }
}

/**
 * Grow from `seeds` within `allowed` across 4-connected neighbors whose adjacent pixel Lab
 * step is smooth (`<= maxStep`), without a total drift cap so continuous gradients stay whole.
 */
function growSmooth(
  allowed: Mask,
  seeds: Mask,
  planes: readonly [Float32Array, Float32Array, Float32Array],
  { width, height }: Dimensions,
  maxStep: number,
): Mask {
  const [l0, l1, l2] = planes;
  const reached = new Uint8Array(allowed.length);
  const queue = new Int32Array(allowed.length);
  let head = 0, tail = 0;
  for (let i = 0; i < seeds.length; i++) {
    if (seeds[i] && allowed[i]) {
      reached[i] = 1;
      queue[tail++] = i;
    }
  }
  const stepSq = maxStep * maxStep;
  const tryVisit = (from: number, to: number) => {
    if (!allowed[to] || reached[to]) return;
    const dl = l0[to]! - l0[from]!, da = l1[to]! - l1[from]!, db = l2[to]! - l2[from]!;
    if (dl * dl + da * da + db * db > stepSq) return;
    reached[to] = 1;
    queue[tail++] = to;
  };
  while (head < tail) {
    const i = queue[head++]!;
    const x = i % width;
    if (x > 0) tryVisit(i, i - 1);
    if (x < width - 1) tryVisit(i, i + 1);
    if (i >= width) tryVisit(i, i - width);
    if (i < width * (height - 1)) tryVisit(i, i + width);
  }
  return reached;
}

/**
 * Foreground pixels belonging to exterior artwork (either anchored beyond `boardZone` or
 * distinct non-board/non-background art crossing the `opening` edge) and their full
 * continuation into `opening`, preserving gradients, stripes, and contrasting tips while
 * stopping at the board surface inside the opening.
 */
function outsideExtensions(
  fgSolid: Mask,
  opening: Mask,
  planes: readonly [Float32Array, Float32Array, Float32Array],
  size: Dimensions,
  zone?: Mask,
  behindCheck?: (i: number) => boolean,
): Mask {
  const { width, height } = size;
  let hasOutsideOpening = false;
  for (let i = 0; i < fgSolid.length; i++) {
    if (fgSolid[i] && !opening[i]) {
      hasOutsideOpening = true;
      break;
    }
  }
  if (!hasOutsideOpening) return new Uint8Array(fgSolid.length);

  const boardZone = zone ?? boardMarginZone(opening, size);
  const farOutside = new Uint8Array(fgSolid.length);
  let farCount = 0;
  for (let i = 0; i < fgSolid.length; i++) {
    if (fgSolid[i] && !boardZone[i]) {
      farOutside[i] = 1;
      farCount++;
    }
  }

  const [l0, l1, l2] = planes;
  const smoothExt = farCount > 0 ? growSmooth(fgSolid, farOutside, planes, size, 10) : undefined;
  const extPalettes = new Map<number, Set<number>>();
  const extCoarse = new Map<number, number>();
  let labels: Int32Array | undefined;
  if (farCount > 0) {
    const comp = parts(fgSolid, size);
    labels = comp.labels;
    const reachesOpening = new Uint8Array(comp.sizes.length);
    for (let i = 0; i < opening.length; i++) {
      if (opening[i] && labels[i]) reachesOpening[labels[i]!] = 1;
    }
    for (let i = 0; i < farOutside.length; i++) {
      if (!farOutside[i]) continue;
      const cKey = packBin(l0[i]!, l1[i]!, l2[i]!, coarseStep);
      extCoarse.set(cKey, (extCoarse.get(cKey) ?? 0) + 1);
      const label = labels[i]!;
      if (!reachesOpening[label]) continue;
      let pal = extPalettes.get(label);
      if (!pal) {
        pal = new Set<number>();
        extPalettes.set(label, pal);
      }
      pal.add(packBin(l0[i]!, l1[i]!, l2[i]!, fineStep));
    }
  }

  // Opening central core (away from overlap margins) to identify any dominant board surface.
  let ox0 = width, ox1 = -1, oy0 = height, oy1 = -1;
  for (let i = 0; i < opening.length; i++) {
    if (!opening[i]) continue;
    const x = i % width, y = (i - x) / width;
    if (x < ox0) ox0 = x;
    if (x > ox1) ox1 = x;
    if (y < oy0) oy0 = y;
    if (y > oy1) oy1 = y;
  }
  const boardSurface = new Uint8Array(fgSolid.length);
  if (ox1 >= ox0 && oy1 >= oy0) {
    const insetX = Math.floor((ox1 - ox0 + 1) * .15);
    const insetY = Math.floor((oy1 - oy0 + 1) * .08);
    const cx0 = ox0 + insetX, cx1 = ox1 - insetX;
    const cy0 = oy0 + insetY, cy1 = oy1 - insetY;

    const allCoreCoarse = new Map<number, number>();
    let coreTotal = 0, fgCoreTotal = 0;
    for (let y = cy0; y <= cy1; y++) {
      const row = y * width;
      for (let x = cx0; x <= cx1; x++) {
        const i = row + x;
        if (!opening[i]) continue;
        coreTotal++;
        if (!fgSolid[i]) continue;
        fgCoreTotal++;
        const cKey = packBin(l0[i]!, l1[i]!, l2[i]!, coarseStep);
        allCoreCoarse.set(cKey, (allCoreCoarse.get(cKey) ?? 0) + 1);
      }
    }
    const coreOverridesExt = new Set<number>();
    if (fgCoreTotal > 0 && farCount > 0) {
      for (const [cKey, count] of allCoreCoarse) {
        if (count >= .3 * fgCoreTotal && (extCoarse.get(cKey) ?? 0) < .1 * farCount) {
          coreOverridesExt.add(cKey);
        }
      }
    }

    const isExteriorKnown = (i: number) => {
      if (smoothExt?.[i]) return true;
      if (!labels) return false;
      const pal = extPalettes.get(labels[i]!);
      if (!pal || !hasNearFineBin(pal, l0[i]!, l1[i]!, l2[i]!)) return false;
      return !coreOverridesExt.has(packBin(l0[i]!, l1[i]!, l2[i]!, coarseStep));
    };

    const nonExtCoarse = new Map<number, number>();
    let nonExtCore = 0;
    for (let y = cy0; y <= cy1; y++) {
      const row = y * width;
      for (let x = cx0; x <= cx1; x++) {
        const i = row + x;
        if (!opening[i] || !fgSolid[i] || isExteriorKnown(i)) continue;
        nonExtCore++;
        const cKey = packBin(l0[i]!, l1[i]!, l2[i]!, coarseStep);
        nonExtCoarse.set(cKey, (nonExtCoarse.get(cKey) ?? 0) + 1);
      }
    }

    if (coreTotal > 0 && nonExtCore >= .25 * coreTotal) {
      const dominantBins = new Set<number>();
      const minDom = Math.max(50, .1 * nonExtCore);
      for (const [key] of nonExtCoarse) {
        const bl = (key >> 12) & 63, ba = (key >> 6) & 63, bb = key & 63;
        let nb = 0;
        for (let dl = -1; dl <= 1; dl++) {
          const nl = bl + dl;
          if (nl < 0 || nl > 63) continue;
          for (let da = -1; da <= 1; da++) {
            const na = ba + da;
            if (na < 0 || na > 63) continue;
            for (let db = -1; db <= 1; db++) {
              const nbIdx = bb + db;
              if (nbIdx < 0 || nbIdx > 63) continue;
              nb += nonExtCoarse.get((nl << 12) | (na << 6) | nbIdx) ?? 0;
            }
          }
        }
        if (nb >= minDom) addCoarseNeighbors(dominantBins, key);
      }

      const boardAllowed = new Uint8Array(fgSolid.length);
      const boardSeed = new Uint8Array(fgSolid.length);
      let hasBoardSeed = false;
      for (let i = 0; i < fgSolid.length; i++) {
        if (!fgSolid[i] || !boardZone[i] || isExteriorKnown(i)) continue;
        boardAllowed[i] = 1;
        if (dominantBins.has(packBin(l0[i]!, l1[i]!, l2[i]!, coarseStep))) {
          boardSeed[i] = 1;
          hasBoardSeed = true;
        }
      }
      if (hasBoardSeed) {
        boardSurface.set(growColorContinuous(boardAllowed, boardSeed, planes, size, colorStep, colorDrift));
      }
      if (behindCheck) {
        for (let i = 0; i < fgSolid.length; i++) {
          if (fgSolid[i] && boardZone[i] && !opening[i] && !isExteriorKnown(i) && behindCheck(i)) {
            boardSurface[i] = 1;
          }
        }
      }
    }
  }

  // Flood-fill from all exterior anchors (distant art outside `boardZone`, plus distinct
  // non-board/non-background art immediately outside `opening`) through `fgSolid && !boardSurface`.
  const reached = new Uint8Array(fgSolid.length);
  const queue = new Int32Array(fgSolid.length);
  let head = 0, tail = 0;
  for (let i = 0; i < fgSolid.length; i++) {
    if (!fgSolid[i] || opening[i]) continue;
    if (farOutside[i] || (!boardSurface[i] && !behindCheck?.(i))) {
      reached[i] = 1;
      queue[tail++] = i;
    }
  }
  const visit = (to: number) => {
    if (!fgSolid[to] || boardSurface[to] || reached[to]) return;
    reached[to] = 1;
    queue[tail++] = to;
  };
  while (head < tail) {
    const i = queue[head++]!;
    const x = i % width;
    if (x > 0) visit(i - 1);
    if (x < width - 1) visit(i + 1);
    if (i >= width) visit(i - width);
    if (i < width * (height - 1)) visit(i + width);
  }
  return reached;
}

/**
 * Geometric fallback when `concept` is unavailable: marks connected foreground components
 * that extend past the board-margin zone around `opening` (side objects, hanging ornaments)
 * so they are never mistaken for a reel board, while shifted boards and inset masks stay board.
 */
function geometricOutsideObjects(fgSolid: Mask, opening: Mask, size: Dimensions, zone?: Mask): Mask {
  const boardZone = zone ?? boardMarginZone(opening, size);
  const { labels, sizes } = parts(fgSolid, size);
  const isOutside = new Uint8Array(sizes.length);
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i]!;
    if (label && !boardZone[i]) isOutside[label] = 1;
  }
  return Uint8Array.from(labels, label => isOutside[label]!);
}

/**
 * Whether unprotected foreground pixels inside `opening` form a reel board (whole, shifted,
 * disconnected into columns or 15 cells, or asymmetric two-piece) spanning most of the opening.
 */
function openingHasBoard(
  fgSolid: Mask,
  opening: Mask,
  protectedMask: Mask | undefined,
  { width, height }: Dimensions,
): boolean {
  let ox0 = width, ox1 = -1, oy0 = height, oy1 = -1, openingCount = 0;
  for (let i = 0; i < opening.length; i++) {
    if (!opening[i]) continue;
    openingCount++;
    const x = i % width, y = (i - x) / width;
    if (x < ox0) ox0 = x;
    if (x > ox1) ox1 = x;
    if (y < oy0) oy0 = y;
    if (y > oy1) oy1 = y;
  }
  if (!openingCount || ox1 < ox0 || oy1 < oy0) return false;
  const midX = (ox0 + ox1) / 2;
  let available = 0, boardCount = 0;
  let leftAvail = 0, leftBoard = 0, rightAvail = 0, rightBoard = 0;
  let ax0 = width, ax1 = -1, ay0 = height, ay1 = -1;
  let bx0 = width, bx1 = -1, by0 = height, by1 = -1;
  for (let i = 0; i < opening.length; i++) {
    if (!opening[i] || protectedMask?.[i]) continue;
    const x = i % width, y = (i - x) / width;
    available++;
    if (x < ax0) ax0 = x;
    if (x > ax1) ax1 = x;
    if (y < ay0) ay0 = y;
    if (y > ay1) ay1 = y;
    const isBoard = fgSolid[i] === 1;
    if (isBoard) {
      boardCount++;
      if (x < bx0) bx0 = x;
      if (x > bx1) bx1 = x;
      if (y < by0) by0 = y;
      if (y > by1) by1 = y;
    }
    if (x <= midX) {
      leftAvail++;
      if (isBoard) leftBoard++;
    } else {
      rightAvail++;
      if (isBoard) rightBoard++;
    }
  }
  if (available < .25 * openingCount || !boardCount) return false;
  const availW = ax1 - ax0 + 1, availH = ay1 - ay0 + 1;
  const boardW = bx1 - bx0 + 1, boardH = by1 - by0 + 1;
  return boardCount >= .5 * available
    && boardW >= .75 * availW && boardH >= .7 * availH
    && (leftAvail === 0 || leftBoard >= .2 * leftAvail)
    && (rightAvail === 0 || rightBoard >= .2 * rightAvail);
}

function extractObjectMask(concept: Rgba, matched: Rgba, gone: Mask, size: Dimensions, coverage: Uint8Array | undefined): Mask {
  const before = lab(concept, size, 0), after = lab(matched, size, 0);
  const [b0, b1, b2] = before, [a0, a1, a2] = after;
  const own = new Uint8Array(gone.length);
  const core = new Uint8Array(gone.length);
  const deltaSq = objectDelta * objectDelta;
  for (let i = 0; i < gone.length; i++) {
    if (!gone[i]) continue;
    if (gap(concept, matched, i) > visible) own[i] = 1;
    const dl = b0[i]! - a0[i]!, da = b1[i]! - a1[i]!, db = b2[i]! - a2[i]!;
    if (dl * dl + da * da + db * db >= deltaSq) core[i] = 1;
  }
  const recovered = growColorContinuous(own, core, before, size, colorStep, colorDrift);
  const combined = new Uint8Array(gone.length);
  for (let i = 0; i < gone.length; i++) combined[i] = core[i] || recovered[i] ? 1 : 0;
  const seen = parts(combined, size);
  const filled = fillHoles(Uint8Array.from(seen.labels, label => label && seen.sizes[label]! >= 60 ? 1 : 0), size);
  const clear = openHoles(filled.map((value, i) => value && !seen.labels[i] ? 1 : 0), size, i => gap(concept, matched, i), coverage);
  return filled.map((value, i) => value && !clear[i] ? 1 : 0);
}

/** The unblurred pixel mask of the object removed on `side` between `concept` and `edited`, excluding soft board illumination. */
export function objectRemovalMask(concept: Rgba, edited: Rgba, size: Dimensions, side: 'left' | 'right', frameCoverage?: Picture): Mask {
  const { gone, matched } = removed(concept, edited, size, side);
  if (!gone.includes(1)) return new Uint8Array(gone.length);
  return extractObjectMask(concept, matched, gone, size, frameCoverage && scale(frameCoverage, size, 1));
}

/** Whether the split's foreground carries a reel board (whole, shifted, disconnected, or sharing a layer with side objects). */
export function hasForegroundBoard(split: Split, concept?: Rgba): boolean {
  const size = { width: split.foreground.width, height: split.foreground.height };
  const { width, height } = size;
  const fg = split.foreground.pixels;
  const fgSolid = fg.map(value => value >= 128 ? 1 : 0);
  const planes = concept && concept.length === width * height * 4 ? lab(concept, size, 0) : undefined;
  const background = planes && scale(split.background, size, 4);
  const frameCov = split.frame && scale(split.frame.coverage, size, 1);
  const frameFill = planes && split.frame && scale(split.frame.fill, size, 4);
  const matchesBehind = planes && concept && background
    ? (i: number) => {
        const behind = frameCov && frameCov[i]! >= 128 && frameFill ? frameFill : background;
        return gap(concept, behind, i) <= visible;
      }
    : undefined;
  const opening = frameCov && frameOpening(frameCov, size);
  if (opening) {
    const protectedMask = planes
      ? outsideExtensions(fgSolid, opening, planes, size, undefined, matchesBehind)
      : geometricOutsideObjects(fgSolid, opening, size);
    return openingHasBoard(fgSolid, opening, protectedMask, size);
  }
  // Without a separate frame, check the central board zone while protecting side objects
  // and hanging ornaments extending beyond the far border (18%-82% width, 14%-86% height).
  const farZone = new Uint8Array(width * height);
  const fx0 = Math.round(width * .18), fx1 = Math.round(width * .82);
  const fy0 = Math.round(height * .14), fy1 = Math.round(height * .86);
  for (let y = fy0; y < fy1; y++) {
    const row = y * width;
    for (let x = fx0; x < fx1; x++) farZone[row + x] = 1;
  }
  const protectedMask = planes
    ? outsideExtensions(fgSolid, farZone, planes, size, farZone, matchesBehind)
    : geometricOutsideObjects(fgSolid, farZone, size, farZone);
  const x0 = Math.round(width * .28), x1 = Math.round(width * .72);
  const bandH = Math.max(1, Math.round(height * .42));
  const yStart = Math.round(height * .15), yEnd = Math.min(height, Math.round(height * .85));
  if (x1 <= x0 || yEnd - yStart < bandH) return false;
  const prefix = new Int32Array(height + 1);
  for (let y = yStart; y < yEnd; y++) {
    let count = 0;
    const row = y * width;
    for (let x = x0; x < x1; x++) if (fgSolid[row + x] && !protectedMask[row + x]) count++;
    prefix[y + 1] = prefix[y]! + count;
  }
  let bestY = yStart, bestCount = -1;
  for (let y = yStart; y + bandH <= yEnd; y++) {
    const count = prefix[y + bandH]! - prefix[y]!;
    if (count > bestCount) { bestCount = count; bestY = y; }
  }
  if (bestCount <= 0) return false;
  const candidate = new Uint8Array(width * height);
  for (let y = bestY; y < bestY + bandH; y++) {
    const row = y * width;
    for (let x = x0; x < x1; x++) candidate[row + x] = 1;
  }
  return openingHasBoard(fgSolid, candidate, protectedMask, size);
}

/**
 * The split with scenery seen through the opening back in the background, where it
 * can't cut the symbols: solid pieces of the foreground that lie completely inside the
 * opening, away from its edge and from what reaches over it. A piece that fills a side
 * where a named object stands stays, and so does one that a removal took off, even in part:
 * there the picture without the foreground differs `before` the removals and `after` them,
 * or `taken` preserves the unblurred removal masks directly. When the foreground carries a
 * separate reel board (whole, disconnected, or sharing a layer with side objects), the board
 * moves behind the reels while non-board art, overlapping objects continuing from outside
 * the opening, and removed object overlaps stay in Foreground. Splits without such a board
 * behave identically to before.
 */
export function clearOpening(split: Split, concept: Rgba, size: Dimensions, reel: Uint8Array,
  removals?: { before: Rgba; after: Rgba }, taken?: Uint8Array): Split {
  const foreground = scale(split.foreground, size, 1);
  // A tip of straw or a leaf can come loose from the rest, so what is close belongs together.
  const { labels, sizes } = parts(grow(foreground.map(value => value ? 1 : 0), size, rim), size);
  const reelMask = reel.map(value => value >= 128 ? 1 : 0);
  const inside = shrink(reelMask, size, rim);
  const pieces = sizes.map(() => ({ count: 0, solid: 0, edge: 0, out: 0, left: 0, right: 0, taken: 0 }));
  let reelCount = 0, fgInReel = 0;
  foreground.forEach((value, i) => {
    if (reelMask[i]) {
      reelCount++;
      if (value >= 128) fgInReel++;
    }
    const piece = value && pieces[labels[i]!];
    if (!piece) return;
    piece.count++;
    if (value >= 128) piece.solid++;
    if (!inside[i]) piece.edge++;
    if (reel[i]! < 128) piece.out++;
    const side = value >= 128 && atSide(i, size);
    if (side) piece[side]++;
    if (removals && gap(removals.before, removals.after, i) > visible) piece.taken++;
  });
  const filled = filledSides({ ...size, pixels: foreground });
  const stands = (piece: (typeof pieces)[number]) => filled.some(side => piece[side] >= Math.min(piece.count / 2, fills * labels.length));
  const scenery = pieces.map(piece => piece.solid > 0 && !piece.out && piece.edge <= .01 * piece.count && piece.taken <= .01 * piece.count && !stands(piece));

  const background = scale(split.background, size, 4);
  const frameCov = split.frame && scale(split.frame.coverage, size, 1);
  const frameFill = split.frame && scale(split.frame.fill, size, 4);
  let hasBoard = false;
  let protectedMask: Mask | undefined;
  let fgSolid: Mask | undefined;
  let conceptPlanes: readonly [Float32Array, Float32Array, Float32Array] | undefined;
  if (reelCount > 0 && (taken !== undefined || fgInReel >= .25 * reelCount)) {
    fgSolid = foreground.map(value => value >= 128 ? 1 : 0);
    conceptPlanes = lab(concept, size, 0);
    const matchesBehind = (i: number) => {
      const behind = frameCov && frameCov[i]! >= 128 && frameFill ? frameFill : background;
      return gap(concept, behind, i) <= visible;
    };
    const outsideArt = outsideExtensions(fgSolid, reelMask, conceptPlanes, size, undefined, matchesBehind);
    let takenMask: Mask | undefined;
    if (taken) {
      takenMask = taken;
    } else if (removals) {
      const { gone, matched } = removed(removals.before, removals.after, size);
      if (gone.includes(1)) {
        takenMask = extractObjectMask(removals.before, matched, gone, size, split.frame && scale(split.frame.coverage, size, 1));
      }
    }
    protectedMask = new Uint8Array(fgSolid.length);
    for (let i = 0; i < protectedMask.length; i++) {
      if (outsideArt[i] || (takenMask && takenMask[i]! >= 1)) protectedMask[i] = 1;
    }
    hasBoard = openingHasBoard(fgSolid, reelMask, protectedMask, size);
  }
  if (!scenery.includes(true) && !hasBoard) return split;

  const outBg = background.slice(), left = foreground.slice();
  let clearBoard: Mask | undefined;
  if (hasBoard && fgSolid && protectedMask && conceptPlanes) {
    const clearedInside = new Uint8Array(fgSolid.length);
    for (let i = 0; i < clearedInside.length; i++) {
      if (foreground[i] && reelMask[i] && !protectedMask[i]) clearedInside[i] = 1;
    }
    // Only clear a thin board sliver outside `reelMask` if it is directly attached to the
    // cleared board (never a separate ornament outside the opening) and either matches the
    // frame/background behind it or continues the board's own color.
    const nearReel = grow(reelMask, size, 8);
    const bulk = fgSolid.map((value, i) => value && !reelMask[i] && !nearReel[i] ? 1 : 0);
    const keepOutside = grow(bulk, size, 9);
    const ringColor = growColorContinuous(
      fgSolid.map((value, i) => (clearedInside[i] || (value && nearReel[i] && !reelMask[i] && !keepOutside[i])) ? 1 : 0),
      clearedInside,
      conceptPlanes,
      size,
      colorStep,
      colorDrift,
    );
    const ringEligible = new Uint8Array(fgSolid.length);
    for (let i = 0; i < ringEligible.length; i++) {
      if (clearedInside[i]) {
        ringEligible[i] = 1;
        continue;
      }
      if (!foreground[i] || reelMask[i] || !nearReel[i] || keepOutside[i] || protectedMask[i]) continue;
      if (taken && taken[i]! >= 1) continue;
      const behind = frameCov && frameCov[i]! >= 128 && frameFill ? frameFill : outBg;
      if (ringColor[i] || gap(concept, behind, i) <= visible) ringEligible[i] = 1;
    }
    clearBoard = connectedTo(ringEligible, clearedInside, size);
  }
  labels.forEach((label, i) => {
    if (!foreground[i]) return;
    if (!scenery[label] && !clearBoard?.[i]) return;
    left[i] = 0;
    outBg.set(concept.subarray(i * 4, i * 4 + 4), i * 4);
  });
  return { ...split, foreground: picture(size, left), background: picture(size, outBg) };
}

/** Whether a pixel lies where the app asks for an object: at the lower part of either side. */
function atSide(i: number, { width, height }: Dimensions) {
  const x = (i % width + .5) / width;
  return i >= width * height / 2 && (x < .3 || x > .7) && (x < .5 ? 'left' : 'right');
}

// In Slice 5's splits an object took at least 0.38% of the picture at its lower side,
// and a part of one or other scenery at most 0.28%.
const fills = .0033;

/** The lower sides where the foreground already holds something, as the app asks for one object at each. */
export function filledSides({ width, height, pixels }: Picture) {
  const count = { left: 0, right: 0 };
  pixels.forEach((value, i) => {
    const side = value >= 128 && atSide(i, { width, height });
    if (side) count[side]++;
  });
  return (['left', 'right'] as const).filter(side => count[side] >= fills * width * height);
}

/** Whether the separated model frame also covers the reel opening. */
export function carriesPanel(concept: Picture, split: Split, reel: Uint8Array) {
  const alpha = splitLayers({ concept, ...split, reelMask: empty(concept) }).frame!;
  let count = 0, solid = 0;
  reel.forEach((value, i) => { if (value >= 128) { count++; if (alpha[i * 4 + 3]! > 128) solid++; } });
  return solid > count / 2;
}

/** A large central area that fills most of its own box. */
function central(mask: Mask, { width, height }: Dimensions) {
  let count = 0, sum = 0, x0 = width, x1 = -1, y0 = height, y1 = -1;
  mask.forEach((value, i) => {
    if (!value) return;
    const x = i % width, y = (i - x) / width;
    count++;
    sum += x;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  });
  const share = count / mask.length;
  return share > .07 && share < .75 && count > .6 * (x1 - x0 + 1) * (y1 - y0 + 1) && Math.abs(sum / count - width / 2) < .15 * width ? count : 0;
}

function holeMask(solid: Mask, size: Dimensions, openBottom: boolean) {
  if (!openBottom) {
    const inside = fillHoles(solid, size);
    return largest(opened(inside.map((value, i) => value && !solid[i] ? 1 : 0), size, 5), size);
  }
  // Close a frame that misses its bottom rail level with the shorter side rail.
  const { width } = size;
  let count = 0, x0 = width, x1 = -1;
  solid.forEach((value, i) => { if (value) { count++; x0 = Math.min(x0, i % width); x1 = Math.max(x1, i % width); } });
  if (count < .003 * solid.length) return undefined;
  const wide = Math.max(5, Math.floor((x1 - x0) / 8));
  const foot = (from: number) => solid.findLastIndex((value, i) => !!value && i % width >= from && i % width < from + wide);
  const end = Math.floor(Math.min(foot(x0), foot(x1 - wide + 1)) / width);
  const shut = solid.slice();
  for (let x = x0; x <= x1; x++) shut[end * width + x] = 1;
  const inside = fillHoles(shut, size);
  return largest(opened(inside.map((value, i) => value && !shut[i] ? 1 : 0), size, 8), size);
}

function frameOpening(coverage: Uint8Array, size: Dimensions): Mask | undefined {
  const solid = closed(coverage.map(value => value >= 128 ? 1 : 0), size, 2);
  for (const openBottom of [false, true]) {
    const hole = holeMask(solid, size, openBottom);
    if (hole && central(hole, size)) return hole;
  }
  return undefined;
}

/** The clear area that a layer encloses. */
function holeIn(alpha: Uint8Array, size: Dimensions, openBottom: boolean) {
  const solid = closed(alpha.map(value => value > 110 ? 1 : 0), size, 2);
  const hole = holeMask(solid, size, openBottom);
  return hole ? central(hole, size) : 0;
}

/** The large plain area in the middle of a solid layer. */
function panelIn(rgba: Rgba, size: Dimensions) {
  const light = lab(rgba, size, 0)[0], smooth = blur(light, size, 4);
  const solid = shrink(channel(rgba, 3).map(value => value > 128 ? 1 : 0), size, 3);
  const plain = opened(solid.map((value, i) => value && Math.abs(light[i]! - smooth[i]!) < 2.2 ? 1 : 0), size, 7);
  return central(closed(fillHoles(largest(plain, size), size), size, 5), size);
}

/**
 * The frozen layer rule. The Frame is the first of these that exists: a layer with
 * a hole in it, one with a plain panel inside, or a frame that misses only its
 * bottom rail. Every other layer is Foreground. Where a layer in front covers
 * another, the concept shows only the one in front.
 */
export function assignLayers(pictures: readonly Rgba[], size: Dimensions, source: Rgba = pictures[0]!) {
  const front = pictures.slice(2);
  // The model leaves a faint haze where a layer is clear, and stops just short of solid where it isn't.
  const alphas = front.map(rgba => channel(rgba, 3).map(value => Math.round(255 * Math.min(1, Math.max(0, (value - 20) / 215)))));
  const tests: [string, (i: number) => number][] = [['hole', i => holeIn(alphas[i]!, size, false)],
    ['panel', i => panelIn(front[i]!, size)], ['open bottom', i => holeIn(alphas[i]!, size, true)]];
  let frame = -1, found: string | undefined;
  for (const [name, test] of tests) {
    const areas = front.map((_, i) => test(i)), best = areas.indexOf(Math.max(...areas));
    if (!areas[best]) continue;
    frame = best;
    found = name;
    break;
  }
  const foreground = new Uint8Array(size.width * size.height);
  for (let i = 0; i < foreground.length; i++) {
    let clear = 1;
    alphas.forEach((alpha, n) => {
      if (n === frame) return;
      const hidden = n < frame ? alphas[frame]![i]! / 255 : 0;
      clear *= 1 - alpha[i]! / 255 * (1 - hidden);
    });
    foreground[i] = Math.round(255 * (1 - clear));
  }
  const covered = foreground.map((value, i) => value || alphas[frame]?.[i] ? 1 : 0);
  const split: Split = { foreground: picture(size, foreground),
    background: picture(size, matchColors(solid(pictures[1]!), source, grow(covered, size, 2), size)) };
  if (frame >= 0) {
    const coverage = alphas[frame]!;
    const hidden = coverage.map((value, i) => value < 254 || foreground[i] ? 1 : 0);
    const fill = matchColors(front[frame]!, source, hidden, size);
    split.frame = { coverage: picture(size, coverage), fill: picture(size, fill) };
  }
  return { split, frame: frame < 0 ? undefined : frame + 2, found };
}
