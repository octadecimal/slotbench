// Compare ways to split a concept into layers with today's Build Scene. Trial code: the app never imports it.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { z } from 'zod';
import { assemble, inspectFrame, layerSeed, subjects } from '../worker/build-art.ts';
import { frameDirection, propDirection, readDirection, sceneryDirection } from '../worker/directions.ts';
import { splitLayers, type Layers, type LayersInput, type Picture } from '../../../libs/scenaria/concept-layers/index.ts';
import { ApprovedBreakdown, type Dimensions, type Grid, type OperationResult, type Region, type VariantRef } from '../../../libs/scenaria/contracts/index.ts';
import { prepareLayer, ReelAreaRefused } from '../../../libs/scenaria/provider/layers.ts';
import { lookupLayer, prepareConcept, type Graph } from '../../../libs/scenaria/provider/workflows.ts';
import { checkReels, composite, drawScene, gridSprites, provisionalSymbols, type Sprite } from '../../../libs/scenaria/scene/index.ts';
import { checkProp } from './trial-props.ts';
import { prepareRequest, render } from './trial-requests.ts';

export const Arm = z.enum(['today', 'staged', 'model', 'mix']);
export type Arm = z.infer<typeof Arm>;
export const conceptSize: Readonly<Dimensions> = Object.freeze({ width: 1152, height: 672 });

// ---------------------------------------------------------------- the app's own plan

/** The words the app adds to every concept request. */
export const conceptInstructions = 'Landscape game painting, straight-on view. Center a large ornate rectangular frame '
  + 'around a 5 by 3 reel opening. Put one distinct foreground object at each lower side. No text.';
/** The same without its frame sentence, for the one concept that must come out without a frame. */
export const framelessInstructions = conceptInstructions.replace(/ Center a [^.]+\./, '');

/** The breakdown the app proposes for a new concept, with no correction. */
export function appPlan(source: Dimensions): ApprovedBreakdown {
  const { width, height } = source;
  const region = (left: number, top: number, right: number, bottom: number): Region => {
    const x = Math.floor(left * width), y = Math.floor(top * height);
    return { x, y, width: Math.ceil(right * width) - x, height: Math.ceil(bottom * height) - y };
  };
  return ApprovedBreakdown.parse({
    projectId: 'trial', sceneId: 'trial', conceptId: 'concept', approvalId: 'trial', planRevision: 1, source,
    grid: { opening: region(.21, .2, .79, .8), columns: 5, rows: 3,
      symbols: Array.from({ length: 15 }, (_, i) => provisionalSymbols[i % provisionalSymbols.length]!) },
    roots: ['left', 'right', 'frame', 'reels', 'plate'],
    elements: [
      { id: 'left', name: 'Left subject', kind: 'prop', region: region(0, .4, .2, 1) },
      { id: 'right', name: 'Right subject', kind: 'prop', region: region(.8, .4, 1, 1) },
      { id: 'frame', name: 'Reel frame', kind: 'frame', region: region(.14, .1, .86, .9) },
      { id: 'reels', name: 'Runtime reels', kind: 'reels' },
      { id: 'plate', name: 'Background', kind: 'background', region: { x: 0, y: 0, ...source } },
    ],
  });
}

// ---------------------------------------------------------------- wording

const keep = ' Keep everything else exactly as it is, in the same place and at the same size, with the same colors, lighting and painted style.';

function named(phrase: string) {
  return 'the ' + phrase.replace(/^(?:(?:and|with|an?|the|one) )+/i, '').replace(/[.,;!? ]+$/, '');
}

/** The frame as the app reads it from the concept's text, or fixed words where it reads none. */
export function framePhrase(text: string) {
  const clause = readDirection(text).finish.split(/[.;,](?: |$)/).find(part => /\bframe\b/i.test(part));
  return clause && clause.split(' ').length <= 14 ? named(clause) : 'the large frame';
}

/** Every edit staged removal asks for, from the concept's own text. No scene gets words of its own. */
export function removalWords(text: string) {
  const { left, right } = readDirection(text);
  const objects: string[] = [];
  for (const [side, name] of [['left', left], ['right', right]] as const) {
    if (name) objects.push(`Remove ${named(name)} on the ${side}, with anything loose lying beside it. Show what is behind it.${keep}`);
  }
  if (objects.length < 2) {
    objects.push('Remove everything that stands in front of the frame in the middle of the picture, on both sides and along the bottom. '
      + `Show what is behind it, with the frame complete.${keep}`);
  }
  return { objects, frame: `Remove ${framePhrase(text)} in the middle of the picture, with any panel inside it. `
    + `Fill the place where it was with the scenery that is behind it, continuing seamlessly from around it.${keep}` };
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
  const pass = (from: Float32Array, length: number, lines: number, step: number, next: number) => {
    const to = new Float32Array(from.length);
    const mirror = (i: number) => {
      const at = i < 0 ? -i : i >= length ? 2 * length - 2 - i : i;
      return Math.min(length - 1, Math.max(0, at));
    };
    for (let line = 0; line < lines; line++) for (let i = 0; i < length; i++) {
      const base = line * next;
      let sum = from[base + i * step]! * kernel[0]!;
      for (let k = 1; k <= radius; k++) {
        const a = i >= k ? i - k : mirror(i - k), b = i + k < length ? i + k : mirror(i + k);
        sum += (from[base + a * step]! + from[base + b * step]!) * kernel[k]!;
      }
      to[base + i * step] = sum;
    }
    return to;
  };
  return pass(pass(plane, width, height, 1, width), height, width, width, 1);
}

const linear = Float32Array.from({ length: 256 }, (_, i) => i <= 10 ? i / 255 / 12.92 : ((i / 255 + .055) / 1.055) ** 2.4);

/** Lab planes of a blurred picture, with lightness from 0 to 255 like the two color planes. */
function lab(rgba: Rgba, size: Dimensions, sigma: number) {
  const count = size.width * size.height;
  const rgb = [0, 1, 2].map(c => {
    const plane = Float32Array.from({ length: count }, (_, i) => rgba[i * 4 + c]!);
    return sigma ? blur(plane, size, sigma) : plane;
  });
  const planes = [new Float32Array(count), new Float32Array(count), new Float32Array(count)];
  const curve = (t: number) => t > .008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  for (let i = 0; i < count; i++) {
    const [r, g, b] = rgb.map(plane => linear[Math.min(255, Math.max(0, Math.round(plane[i]!)))]!) as [number, number, number];
    const x = curve((.412453 * r + .35758 * g + .180423 * b) / .950456), y = curve(.212671 * r + .71516 * g + .072169 * b);
    const z = curve((.019334 * r + .119193 * g + .950227 * b) / 1.088754);
    planes[0]![i] = (116 * y - 16) * 2.55;
    planes[1]![i] = 500 * (x - y);
    planes[2]![i] = 200 * (y - z);
  }
  return planes;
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
function parts(mask: Mask, { width, height }: Dimensions) {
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
export const grow = (mask: Mask, size: Dimensions, radius: number): Mask =>
  Uint8Array.from(distances(mask, size), value => value <= radius * radius ? 1 : 0);
export const shrink = (mask: Mask, size: Dimensions, radius: number) => inverse(grow(inverse(mask), size, radius));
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
 * A model repaints the whole picture a shade off. Take the difference it shows
 * where `truth` is visible, spread it smoothly and take it out everywhere, so a
 * filled area leaves no outline.
 */
export function matchColors(fill: Rgba, truth: Rgba, hidden: Mask, { width, height }: Dimensions): Rgba {
  const block = 8, small = { width: Math.ceil(width / block), height: Math.ceil(height / block) };
  const sums = [0, 1, 2, 3].map(() => new Float32Array(small.width * small.height));
  for (let i = 0; i < hidden.length; i++) {
    if (hidden[i]) continue;
    const difference = [0, 1, 2].map(c => truth[i * 4 + c]! - fill[i * 4 + c]!);
    // More than a shade is something else that stands or glows there in one of the two.
    if (difference.some(value => Math.abs(value) > 16)) continue;
    const x = i % width, at = Math.floor((i - x) / width / block) * small.width + Math.floor(x / block);
    difference.forEach((value, c) => { sums[c]![at]! += value; });
    sums[3]![at]!++;
  }
  // Near the edge the closest pixels decide, then the farther ones. Deep inside, the fill keeps its own color.
  const near = sums.map(plane => blur(plane, small, 2)), far = sums.map(plane => blur(plane, small, 9));
  const weight = near[3]!.map((value, i) => value + .02 * far[3]![i]! + .5);
  const shift = [0, 1, 2].map(c => near[c]!.map((value, i) => (value + .02 * far[c]![i]!) / weight[i]!));
  const out = fill.slice();
  for (let i = 0; i < hidden.length; i++) {
    const px = i % width, x = Math.min(small.width - 1, Math.max(0, (px + .5) / block - .5)), y = Math.min(small.height - 1, Math.max(0, ((i - px) / width + .5) / block - .5));
    const u = Math.min(small.width - 2, Math.floor(x)), v = Math.min(small.height - 2, Math.floor(y)), a = v * small.width + u, dx = x - u, dy = y - v;
    for (let c = 0; c < 3; c++) {
      const plane = shift[c]!, below = a + small.width;
      out[i * 4 + c] = Math.min(255, Math.max(0, Math.round(fill[i * 4 + c]!
        + (plane[a]! * (1 - dx) + plane[a + 1]! * dx) * (1 - dy) + (plane[below]! * (1 - dx) + plane[below + 1]! * dx) * dy)));
    }
  }
  return out;
}

/** What an edit changed: strong changes with the weaker ones around them, without specks. */
export function changed(difference: Float32Array, size: Dimensions, holes: 'fill' | 'keep'): Mask {
  // A picture repainted a little all over needs a higher floor.
  const low = Math.max(13, 3.5 * middle(difference.slice(), .2)), high = Math.max(28, low + 12);
  const weak = Uint8Array.from(difference, value => value > low ? 1 : 0);
  const { labels, sizes } = parts(weak, size);
  const strong = new Set<number>();
  difference.forEach((value, i) => { if (value > high) strong.add(labels[i]!); });
  const kept = weak.map((value, i) => value && strong.has(labels[i]!) && sizes[labels[i]!]! >= 150 ? 1 : 0);
  // A small part counts only beside a large one.
  const again = parts(kept, size);
  const large = Math.max(2500, .04 * Math.max(...again.sizes));
  const near = grow(kept.map((_, i) => again.sizes[again.labels[i]!]! >= large ? 1 : 0), size, 24);
  const beside = new Set<number>();
  near.forEach((value, i) => { if (value && kept[i]) beside.add(again.labels[i]!); });
  const whole = closed(kept.map((value, i) => value && beside.has(again.labels[i]!) ? 1 : 0), size, 2);
  return holes === 'fill' ? fillHoles(whole, size) : whole;
}

// ---------------------------------------------------------------- layers

/** The model's background can be a shade short of opaque. */
const solid = (rgba: Rgba) => rgba.map((value, i) => i % 4 === 3 ? 255 : value);
const channel = (rgba: Rgba, c: number) => rgba.filter((_, i) => i % 4 === c);
const picture = (size: Dimensions, pixels: Uint8Array): Picture => ({ ...size, pixels });
const empty = (size: Dimensions) => picture(size, new Uint8Array(size.width * size.height));

function layerSprite(name: string, kind: 'background' | 'frame' | 'artwork', size: Dimensions, x = 0): Sprite {
  return { elementId: name, kind, imageId: name, size, opacity: 1, tint: '#ffffff', transform: { a: 1, b: 0, c: 0, d: 1, tx: x, ty: 0 } };
}

export type View = {
  /** Cells the reels have moved down. */
  offset?: number;
  hide?: readonly ('background' | 'reels' | 'foreground')[];
  /** Pixels to the right. */
  foreground?: number;
  reels?: number;
};

export type Screen = {
  size: Dimensions;
  grid: Grid;
  /** Where the symbols may show. */
  mask: Uint8Array;
  frameSeparated: boolean;
  draw(view?: View): Rgba;
  /** Full pictures back to front, with the symbols between Panel and Frame. */
  layers: { background: Rgba; panel?: Rgba; frame?: Rgba; foreground: Rgba };
};

/** Draw Slice 3's layers with Slice 2a's reels, in the order the three-layer scene has. */
export function layersScreen(layers: Layers, mask: Uint8Array, placement: Grid): Screen {
  const { size, background, panel, frame, foreground } = layers;
  const grid: Grid = { ...placement, maskId: 'reel-mask' };
  const gray = new Uint8Array(mask.length * 4).fill(255);
  mask.forEach((value, i) => gray.fill(value, i * 4, i * 4 + 3));
  const images = new Map([['background', background], ['foreground', foreground], ['reel-mask', gray],
    ...(panel ? [['panel', panel] as const] : []), ...(frame ? [['frame', frame] as const] : [])]);
  return { size, grid, mask, frameSeparated: !!frame, layers: { background, ...(panel && { panel }), ...(frame && { frame }), foreground },
    draw({ offset = 0, hide = [], foreground: shift = 0, reels = 0 } = {}) {
      const sprites: Sprite[] = [];
      if (!hide.includes('background')) sprites.push(layerSprite('background', 'background', size));
      if (!hide.includes('reels')) {
        if (panel) sprites.push(layerSprite('panel', 'artwork', size, reels));
        sprites.push(...gridSprites(grid, size, 'reels', offset, { a: 1, b: 0, c: 0, d: 1, tx: reels, ty: 0 }));
        if (frame) sprites.push(layerSprite('frame', 'frame', size, reels));
      }
      if (!hide.includes('foreground')) sprites.push(layerSprite('foreground', 'artwork', size, shift));
      return composite(size, sprites, images);
    } };
}

/** The picture with only the foreground taken off, by the shared function with no reel area yet. */
export function withoutForeground(input: Omit<LayersInput, 'reelMask'>): Rgba {
  const size = { width: input.concept.width, height: input.concept.height };
  const { background, frame } = splitLayers({ ...input, reelMask: empty(size) });
  const names = frame ? ['background', 'frame'] as const : ['background'] as const;
  return composite(size, names.map(name => layerSprite(name, name, size)), new Map([['background', background], ...(frame ? [['frame', frame] as const] : [])]));
}

/** The mask's box, with its emptiest side moved in until seven tenths of every side lie inside. It stands in for the artist's grid placement. */
export function fitGrid(mask: Uint8Array, { width }: Dimensions, placement: Grid): Grid {
  let x0 = Infinity, x1 = -1, y0 = Infinity, y1 = -1;
  mask.forEach((value, i) => {
    if (value < 128) return;
    const x = i % width, y = (i - x) / width;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  });
  const share = (length: number, at: (i: number) => number) => {
    let inside = 0;
    for (let i = 0; i < length; i++) if (mask[at(i)]! >= 128) inside++;
    return inside / length;
  };
  const row = (y: number) => share(x1 - x0 + 1, i => y * width + x0 + i), column = (x: number) => share(y1 - y0 + 1, i => (y0 + i) * width + x);
  while (x1 - x0 > placement.columns && y1 - y0 > placement.rows) {
    const shares = [row(y0), row(y1), column(x0), column(x1)], worst = Math.min(...shares);
    if (worst >= .7) break;
    const side = shares.indexOf(worst);
    if (side === 0) y0++; else if (side === 1) y1--; else if (side === 2) x0++; else x1--;
  }
  return { ...placement, opening: { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 } };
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

/**
 * Every candidate's last step: Slice 3's function, then the drawing. `bare` is the
 * picture without the foreground. The reel mask and a frame's coverage never meet
 * exactly, and the concept's rail shows in between. That sliver belongs to the
 * Frame, and what is behind it comes from the background's fill.
 */
export function assembleSplit(concept: Rgba, size: Dimensions, split: Split, bare: Rgba, reel: Uint8Array) {
  const input = { concept: picture(size, concept), foreground: split.foreground, background: split.background, frame: split.frame, reelMask: picture(size, reel) };
  const panel = split.frame && split.carriesPanel ? picture(size, reel.map(value => value ? 255 : 0)) : undefined;
  let panelFill = bare;
  if (split.frame) {
    const inside = reel.map(value => value ? 1 : 0);
    const own = splitLayers({ ...input, foreground: empty(size), reelMask: empty(size) }).frame!;
    const edge = grow(inside, size, 5), beside = grow(inside.map((_, i) => own[i * 4 + 3]! > 128 ? 1 : 0), size, 9);
    const coverage = inside.map((_, i) => Math.max(own[i * 4 + 3]!, edge[i] && beside[i] && reel[i]! < 255 ? 255 : 0));
    // A color picture any size becomes one of the concept's size where the foreground hides everything.
    const scaled = (fill: Picture) => splitLayers({ ...input, frame: undefined, foreground: picture(size, new Uint8Array(reel.length).fill(255)), background: fill, reelMask: empty(size) }).background;
    // Known fault, kept as it ran: a clear fill turns the added strip black under the foreground.
    // See the limits of "Layer split comparison" in docs/journey-verification.md.
    input.frame = { coverage: picture(size, coverage), fill: split.frame.fill };
    if (!panel) {
      const behind = scaled(split.background), deep = soften(shrink(reel.map(value => value === 255 ? 1 : 0), size, 6), size);
      panelFill = bare.map((value, i) => Math.round((value * deep[i >> 2]! + behind[i]! * (255 - deep[i >> 2]!)) / 255));
    }
  }
  const layers = splitLayers({ ...input, panel, panelFill: picture(size, panelFill) });
  return { layers, screen: layersScreen(layers, reel, fitGrid(reel, size, appPlan(size).grid)) };
}

/** What removing the frame from `bare` gave. The frame stays in the background when the change doesn't run round the reel area. */
export function frameFromEdit(bare: Rgba, edited: Rgba, size: Dimensions, reel: Uint8Array): Partial<Split> {
  const difference = change(bare, edited, size);
  // A rail can cross scenery of its own color. A wide closing bridges the slit that leaves.
  const frame = closed(changed(difference, size, 'keep'), size, 8);
  if (!surrounds(frame, reel, size)) return {};
  const inside = reel.map(value => value >= 128 ? 1 : 0);
  let count = 0, gone = 0;
  inside.forEach((value, i) => { if (value) { count++; if (difference[i]! > 13) gone++; } });
  const whole = grow(fillHoles(frame.map((value, i) => value || inside[i] ? 1 : 0), size), size, 1);
  // Known fault, kept as it ran: the edit's pixels belong only where the frame was, and `bare` everywhere else.
  // See the limits of "Layer split comparison" in docs/journey-verification.md.
  return { frame: { coverage: picture(size, soften(whole, size)), fill: picture(size, bare) }, carriesPanel: gone > count / 2,
    background: picture(size, matchColors(edited, bare, grow(whole, size, rim), size)) };
}

const rim = 3;

/** Add what one removal changed to the foreground, and take the edit's pixels only there. */
export function applyRemoval(concept: Rgba, size: Dimensions, before: { bare: Rgba; foreground: Mask }, edited: Rgba) {
  // The rim takes the object's own soft edge along, which would stay behind as an outline.
  const gone = grow(changed(change(before.bare, edited, size), size, 'fill'), size, rim);
  const foreground = before.foreground.map((value, i) => value || gone[i] ? 1 : 0);
  const fill = before.bare.slice();
  const matched = matchColors(edited, before.bare, grow(gone, size, rim), size);
  soften(gone, size).forEach((value, i) => { if (value) fill.set(matched.subarray(i * 4, i * 4 + 4), i * 4); });
  const coverage = picture(size, soften(foreground, size));
  return { foreground, coverage, bare: withoutForeground({ concept: picture(size, concept), foreground: coverage, background: picture(size, fill) }) };
}

// ---------------------------------------------------------------- the layer-splitting model

export const splitter = Object.freeze({
  size: Object.freeze({ width: 768, height: 448 }), layers: 3, steps: 20, cfg: 2.5, shift: 1,
  unet: 'qwen_image_layered_fp8mixed.safetensors', clip: 'qwen_2.5_vl_7b_fp8_scaled.safetensors', vae: 'qwen_image_layered_vae.safetensors',
});

/** ComfyUI's own template for the model, with built-in nodes. It returns the picture, a background, then the layers back to front. */
export function splitterGraph(text: string, seed: number, prefix: string): Graph {
  const { size, layers, steps, cfg, shift, unet, clip, vae } = splitter;
  return {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: unet, weight_dtype: 'default' } },
    '2': { class_type: 'CLIPLoader', inputs: { clip_name: clip, type: 'qwen_image', device: 'default' } },
    '3': { class_type: 'VAELoader', inputs: { vae_name: vae } },
    '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text } },
    '5': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: '' } },
    '9': { class_type: 'LoadImage', inputs: { image: prefix + '.png' } },
    '10': { class_type: 'VAEEncode', inputs: { pixels: ['9', 0], vae: ['3', 0] } },
    '11': { class_type: 'ReferenceLatent', inputs: { conditioning: ['4', 0], latent: ['10', 0] } },
    '12': { class_type: 'ReferenceLatent', inputs: { conditioning: ['5', 0], latent: ['10', 0] } },
    '13': { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift } },
    '14': { class_type: 'EmptyQwenImageLayeredLatentImage', inputs: { ...size, layers, batch_size: 1 } },
    '6': { class_type: 'KSampler', inputs: { model: ['13', 0], positive: ['11', 0], negative: ['12', 0], latent_image: ['14', 0],
      seed, steps, cfg, sampler_name: 'euler', scheduler: 'simple', denoise: 1 } },
    '15': { class_type: 'LatentCutToBatch', inputs: { samples: ['6', 0], dim: 't', slice_size: 1 } },
    '7': { class_type: 'VAEDecode', inputs: { samples: ['15', 0], vae: ['3', 0] } },
    '8': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: prefix } },
  };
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

/** The clear area that a layer encloses. */
function holeIn(alpha: Uint8Array, size: Dimensions, openBottom: boolean) {
  const solid = closed(alpha.map(value => value > 110 ? 1 : 0), size, 2);
  if (!openBottom) {
    const inside = fillHoles(solid, size);
    return central(largest(opened(inside.map((value, i) => value && !solid[i] ? 1 : 0), size, 5), size), size);
  }
  // Close a frame that misses its bottom rail level with the shorter side rail.
  const { width } = size;
  let count = 0, x0 = width, x1 = -1;
  solid.forEach((value, i) => { if (value) { count++; x0 = Math.min(x0, i % width); x1 = Math.max(x1, i % width); } });
  if (count < .003 * solid.length) return 0;
  const wide = Math.max(5, Math.floor((x1 - x0) / 8));
  const foot = (from: number) => solid.findLastIndex((value, i) => !!value && i % width >= from && i % width < from + wide);
  const end = Math.floor(Math.min(foot(x0), foot(x1 - wide + 1)) / width);
  const shut = solid.slice();
  for (let x = x0; x <= x1; x++) shut[end * width + x] = 1;
  const inside = fillHoles(shut, size);
  return central(largest(opened(inside.map((value, i) => value && !shut[i] ? 1 : 0), size, 8), size), size);
}

/** The large plain area in the middle of a solid layer. */
function panelIn(rgba: Rgba, size: Dimensions) {
  const light = lab(rgba, size, 0)[0]!, smooth = blur(light, size, 4);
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
  const split: Split = { foreground: picture(size, foreground), background: picture(size, matchColors(solid(pictures[1]!), source, grow(covered, size, 2), size)),
    ...(frame >= 0 && { frame: { coverage: picture(size, alphas[frame]!), fill: picture(size, front[frame]!) } }) };
  return { split, frame: frame < 0 ? undefined : frame + 2, found };
}

// ---------------------------------------------------------------- today's Build Scene

type Prepared = { graph: Graph; output: string; upload?: { image: string; bytes: Buffer } | undefined };
type Made = { pictures: Rgba[]; seconds: number | undefined };
/** Runs one prepared job, or gives back what it returned before. Throws `JobFailed` when ComfyUI could not finish it. */
export type RunJob = (name: string, prepare: (prefix: string) => Promise<Prepared> | Prepared) => Promise<Made>;
export class JobFailed extends Error {}

const never = new AbortController().signal;

/** Draws a scene the app assembled, exactly as its worker does. */
export function builtScreen(scene: ReturnType<typeof assemble>, images: ReadonlyMap<string, Rgba>): Screen {
  const { grid, layouts: { landscape } } = scene;
  const { size } = landscape, { opening } = grid;
  const mask = new Uint8Array(size.width * size.height);
  for (let y = opening.y; y < opening.y + opening.height; y++) mask.fill(255, y * size.width + opening.x, y * size.width + opening.x + opening.width);
  const role = (kind: Sprite['kind']) => kind === 'background' ? 'background' : kind === 'reels' || kind === 'frame' ? 'reels' : 'foreground';
  const { sprites } = drawScene(scene);
  const flat = (test: (sprite: Sprite) => boolean) => composite(size, sprites.filter(test), images);
  return { size, grid, mask, frameSeparated: true,
    layers: { background: flat(s => s.kind === 'background'), frame: flat(s => s.kind === 'frame'), foreground: flat(s => role(s.kind) === 'foreground') },
    draw({ offset = 0, hide = [], foreground = 0, reels = 0 } = {}) {
      const moved = structuredClone(scene);
      for (const element of moved.hierarchy.elements) {
        const by = element.kind === 'prop' ? foreground : element.kind === 'frame' || element.kind === 'reels' ? reels : 0;
        moved.layouts.landscape.placements[element.id]!.position.x += by;
      }
      return composite(size, drawScene(moved, offset).sprites.filter(({ kind }) => !hide.includes(role(kind))), images);
    } };
}

export type Attempt = { layer: string; seconds: number | undefined; rejected?: string };

/**
 * Today's Build Scene on the plan the app proposes: its own requests, workflows,
 * cutouts, checks and retries. A layer gets two retries and the build six.
 */
export async function buildToday(run: RunJob, text: string, seed: number, concept: Rgba) {
  const source = { ...conceptSize }, plan = appPlan(source), { opening } = plan.grid;
  const attempts: Attempt[] = [], variants: VariantRef[] = [], images = new Map<string, Rgba>();
  const layers = subjects(plan);
  let retries = 0;
  for (const subject of layers) {
    const { id, name, kind, region } = subject;
    for (let step = 0; ; step++) {
      const own = layerSeed({ id: String(seed), stepRetries: step } as Parameters<typeof layerSeed>[0], id);
      let seconds: number | undefined;
      let rejected: string | undefined;
      try {
        const variant = { id: `${id}-art`, assetId: id, sourceId: 'concept', crop: { source, region, output: { width: region.width, height: region.height } } };
        if (kind === 'background') {
          let job: Awaited<ReturnType<typeof prepareLayer>>;
          const made = await run(`${id}-${step}`, async prefix => job = await prepareLayer({ requestId: 'trial', seed: own, workflow: { id: 'flux-scenery', version: 'v1' },
            operation: { kind: 'inpaint', sourceId: 'concept', dimensions: source, regions: layers.slice(1).map(layer => layer.region), prompt: sceneryDirection(name, text) } },
          prefix, async () => ({ source: concept, opening }), never));
          seconds = made.seconds;
          const { result } = await job!.finish(made.pictures[0]!);
          images.set(variant.id, result.rgba);
          variants.push({ ...variant, sourceId: variant.id, pivot: { x: source.width / 2, y: source.height / 2 } });
        } else {
          const prompt = kind === 'frame' ? frameDirection(name, region, opening, text) : propDirection(subject, text, subject === layers[2]);
          let job: Awaited<ReturnType<typeof prepareRequest>>;
          const made = await run(`${id}-${step}`, async prefix => job = await prepareRequest({ name: id, kind: kind === 'frame' ? kind : 'prop', workflow: 'flux-artwork', prompt, seed: own, longSide: 768, region,
            ...(kind === 'frame' && { opening }) }, prefix));
          seconds = made.seconds;
          const done = await job!.finish(made.pictures[0]!);
          images.set(variant.id, done.rgba);
          if (kind === 'frame') {
            const advice = inspectFrame({ crop: variant.crop, grid: plan.grid, frame: { rgba: done.rgba, dimensions: done.dimensions, workflow: job!.workflow } as OperationResult });
            if (!advice) throw new Error('The build\'s layer check rejected the frame');
            variants.push({ ...variant, pivot: advice.pivot });
          } else {
            const check = checkProp(source, opening, region, done);
            if (!check.accepted) throw new Error(check.rejected);
            const effects = { shadow: `${id}-shadow`, glow: `${id}-glow` };
            images.set(effects.shadow, done.effects!.shadow);
            images.set(effects.glow, done.effects!.glow);
            variants.push({ ...variant, pivot: check.pivot, effects });
          }
        }
      } catch (error) {
        if (!(error instanceof Error) || error instanceof Unfinished) throw error;
        rejected = error.message;
      }
      attempts.push({ layer: id, seconds, ...(rejected !== undefined && { rejected }) });
      if (rejected === undefined) break;
      if (step >= 2 || retries >= 6) return { attempts, stopped: `The build stopped at the ${kind}: ${rejected}` };
      retries++;
    }
  }
  return { attempts, screen: builtScreen(assemble(plan, variants), images) };
}

/** Something outside the comparison went wrong, such as a lost connection. The run stops here and can go on later. */
export class Unfinished extends Error {}

// ---------------------------------------------------------------- the candidates

const kontext = { id: 'flux-reel-area', version: 'v1' };

/** One Kontext edit of a whole picture, with the settings of the app's key-color edit. */
export async function prepareEdit(source: Rgba, size: Dimensions, prompt: string, seed: number, prefix: string): Promise<Prepared> {
  const entry = lookupLayer(kontext)!;
  return { graph: entry.graph({ seed, dimensions: size, model: entry.model, settings: entry.settings, prompt }, prefix), output: '8',
    upload: { image: prefix + '.png', bytes: await sharp(source, { raw: { ...size, channels: 4 } }).png().toBuffer() } };
}

/** The app's key-color edit and check. Returns the reel mask, or its refusal. */
export async function findReels(run: RunJob, name: string, bare: Rgba, size: Dimensions, seed: number) {
  let job: Awaited<ReturnType<typeof prepareLayer>>;
  const made = await run(name, async prefix => job = await prepareLayer({ requestId: 'trial', seed, workflow: kontext,
    operation: { kind: 'reelArea', sourceId: 'concept', dimensions: size } }, prefix, async () => ({ source: bare }), never));
  try {
    return { mask: channel((await job!.finish(made.pictures[0]!)).result.rgba, 0) };
  } catch (error) {
    if (error instanceof ReelAreaRefused) return { refused: error.message, refusal: error.refusal };
    throw error;
  }
}

export type Candidate = {
  refused?: string; refusal?: string;
  screen?: Screen; layers?: Layers; bare?: Rgba;
  /** What the layer rule found, for the two arms that use the layer-splitting model. */
  rule?: string;
};

export async function splitByModel(run: RunJob, text: string, seed: number, concept: Rgba, from: Dimensions = conceptSize) {
  const { size } = splitter;
  const source = await sharp(concept, { raw: { ...from, channels: 4 } }).removeAlpha().resize({ ...size, fit: 'fill', kernel: 'lanczos3' }).ensureAlpha().raw().toBuffer();
  const made = await run('model-split', async prefix => ({ graph: splitterGraph(text, seed, prefix), output: '8',
    upload: { image: prefix + '.png', bytes: await sharp(source, { raw: { ...size, channels: 4 } }).removeAlpha().png().toBuffer() } }));
  return assignLayers(made.pictures, size, new Uint8Array(source));
}

/** Runs one candidate on one concept. Every step gets one try. */
export async function runCandidate(arm: Exclude<Arm, 'today'>, run: RunJob, text: string, seed: number, concept: Rgba,
  { size = conceptSize, draw = true }: { size?: Dimensions; draw?: boolean } = {}): Promise<Candidate> {
  const words = removalWords(text);
  let split: Split, bare: Rgba, rule: string | undefined;
  if (arm === 'staged') {
    let state = { bare: concept, foreground: new Uint8Array(size.width * size.height), coverage: empty(size) };
    for (const [i, prompt] of words.objects.entries()) {
      const { pictures } = await run(`staged-object-${i}`, prefix => prepareEdit(state.bare, size, prompt, seed, prefix));
      state = applyRemoval(concept, size, state, pictures[0]!);
    }
    bare = state.bare;
    split = { foreground: state.coverage, background: picture(size, bare) };
  } else {
    const assigned = await splitByModel(run, text, seed, concept, size);
    split = assigned.split;
    rule = assigned.found ?? 'none';
    bare = withoutForeground({ concept: picture(size, concept), ...split });
  }
  // The model and the mix ask the same question of the same picture, so they share the answer.
  const found = await findReels(run, `${arm === 'staged' ? arm : 'model'}-reels`, bare, size, seed);
  if (!found.mask || (!draw && (split.frame || arm === 'model'))) return { ...(found.mask ? {} : found), bare, ...(rule && { rule }) };
  const reel = found.mask;
  if (split.frame) {
    const alpha = splitLayers({ concept: picture(size, concept), ...split, reelMask: empty(size) }).frame!;
    let count = 0, solid = 0;
    reel.forEach((value, i) => { if (value >= 128) { count++; if (alpha[i * 4 + 3]! > 128) solid++; } });
    split.carriesPanel = solid > count / 2;
  } else if (arm !== 'model') {
    const { pictures } = await run(`${arm}-frame`, prefix => prepareEdit(bare, size, words.frame, seed, prefix));
    if (!draw) return { bare };
    const taken = frameFromEdit(bare, pictures[0]!, size, reel);
    split = { ...split, ...taken };
  }
  return { ...assembleSplit(concept, size, split, bare, reel), bare, ...(rule && { rule }) };
}

// ---------------------------------------------------------------- runs

const Name = z.string().regex(/^[a-z0-9-]+$/);
export const Inputs = z.strictObject({
  seeds: z.array(z.int().nonnegative()).min(1),
  concepts: z.array(z.strictObject({ name: Name, seed: z.int().nonnegative(), text: z.string().min(1),
    /** Generated without the app's frame sentence. */
    frameless: z.boolean().optional(),
    /** A picture made before, for a try-out. */
    picture: z.string().optional() })).min(1),
});
type Inputs = z.infer<typeof Inputs>;

const Saved = z.object({ seconds: z.number().optional(), pictures: z.int(), failed: z.string().optional() });

/** Takes the card's turn by making a folder, and lets others in once it has held it for `minutes`. */
export function cardTurn(folder: string, owner: string, minutes = 25) {
  let since = 0;
  const mine = async () => (await readFile(join(folder, 'owner.txt'), 'utf8').catch(() => '')).startsWith(owner + '\n');
  const release = async () => {
    if (since && await mine()) await rm(folder, { recursive: true });
    since = 0;
  };
  return { release, async hold() {
    if (since && Date.now() - since < minutes * 60_000) return;
    if (since) {
      await release();
      await delay(20_000);
    }
    // A run that was cut off leaves its own turn behind.
    while (!await mkdir(folder).then(() => true, (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
      return mine();
    })) await delay(5000);
    since = Date.now();
    await writeFile(join(folder, 'owner.txt'), `${owner}\nstarted ${new Date(since).toISOString()}\n`);
  } };
}

const png = (rgba: Uint8Array, size: Dimensions, channels: 1 | 4 = 4) => sharp(rgba, { raw: { ...size, channels } }).png().toBuffer();
const decode = async (bytes: Uint8Array) => new Uint8Array(await sharp(bytes).toColourspace('srgb').ensureAlpha().raw().toBuffer());

/**
 * Keeps every job's pictures in `folder`. A finished or failed job is never run
 * again, so an interrupted run goes on where it stopped. `ask` is absent when
 * every job must already be there.
 */
export function savedJobs(folder: string, ask?: (job: Prepared, client: string) => Promise<{ pngs: Buffer[]; seconds: number | undefined }>,
  report: (line: string) => Promise<void> = async () => {}): RunJob {
  return async (name, prepare) => {
    const base = join(folder, name);
    const prefix = 'scenaria_layers_' + createHash('sha256').update(base).digest('hex').slice(0, 24);
    // Prepared again on every read, because the app's finishing step comes with it.
    const job = await prepare(prefix);
    if (!existsSync(base + '.json')) {
      if (!ask) throw new Unfinished('Missing ' + name);
      await mkdir(dirname(base), { recursive: true });
      const started = new Date();
      let record: object;
      try {
        const { pngs, seconds } = await ask(job, prefix);
        for (const [i, bytes] of pngs.entries()) await writeFile(`${base}-${i}.png`, bytes);
        record = { seconds, pictures: pngs.length };
      } catch (error) {
        // Only ComfyUI's own answer is a result. Anything else stops the run.
        const failed = error instanceof Error ? error.message : String(error);
        if (!failed.startsWith('ComfyUI could not finish')) throw new Unfinished(failed, { cause: error });
        record = { pictures: 0, failed };
      }
      await writeFile(base + '.json', JSON.stringify({ started: started.toISOString(), waited: (Date.now() - started.getTime()) / 1000, ...record, graph: job.graph }, null, 1));
      await report(`${name} ${JSON.stringify(record)}`);
    }
    const { seconds, pictures, failed } = Saved.parse(JSON.parse(await readFile(base + '.json', 'utf8')));
    if (failed) throw new JobFailed(failed);
    return { seconds, pictures: await Promise.all(Array.from({ length: pictures }, async (_, i) => decode(await readFile(`${base}-${i}.png`)))) };
  };
}

/** The pictures the markers and the sheet see. Each arm gets the same ones. */
export function views(screen: Screen) {
  const { width } = screen.size, foreground = Math.round(width * .01), reels = Math.round(width * .005);
  return {
    rest: screen.draw(), spin: screen.draw({ offset: .5 }), bare: screen.draw({ hide: ['foreground'] }),
    shifted: screen.draw({ foreground: Math.round(width * .06) }), drift: screen.draw({ foreground, reels }),
    scenery: screen.draw({ hide: ['foreground', 'reels'] }), objects: screen.draw({ hide: ['background', 'reels'] }),
  };
}

async function main() {
  const { values } = parseArgs({ options: { comfy: { type: 'string' }, inputs: { type: 'string' }, out: { type: 'string' }, phase: { type: 'string' },
    turn: { type: 'string' }, owner: { type: 'string', default: 'trial-layers' }, only: { type: 'string' }, arms: { type: 'string', default: Arm.options.join() } } });
  const phase = z.enum(['paint', 'split', 'edit', 'screens']).safeParse(values.phase);
  if (!values.inputs || !values.out || !phase.success || (phase.data !== 'screens' && !/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(values.comfy ?? ''))) {
    throw new Error('Supply --inputs FILE, --out DIRECTORY, --phase paint|split|edit|screens and, except for screens, --comfy http://127.0.0.1:PORT.');
  }
  const out = values.out, comfy = values.comfy ?? '';
  const arms = values.arms.split(',').map(arm => Arm.parse(arm));
  const inputs: Inputs = Inputs.parse(JSON.parse(await readFile(values.inputs, 'utf8')));
  const wanted = inputs.concepts.filter(({ name }) => !values.only || values.only.split(',').includes(name));
  await mkdir(out, { recursive: true });
  const say = async (line: string) => {
    console.log(line);
    await appendFile(join(out, 'progress.log'), new Date().toISOString() + ' ' + line + '\n');
  };
  const turn = values.turn ? cardTurn(values.turn, values.owner) : undefined;
  const ask = phase.data === 'screens' ? undefined : async (job: Prepared, client: string) => {
    await turn?.hold();
    return render(comfy, { ...job, upload: job.upload }, client);
  };
  const conceptOf = async ({ name, seed, text, frameless, picture: file }: Inputs['concepts'][number]) => {
    if (file) return decode(await readFile(join(dirname(values.inputs!), file)));
    const { pictures } = await savedJobs(join(out, name), ask, line => say(name + ' ' + line))('concept', prefix => prepareConcept({ requestId: 'trial', seed,
      workflow: { id: 'flux-concept', version: 'v1' }, operation: { kind: 'concept', prompt: text, dimensions: { ...conceptSize }, references: [],
        instructions: frameless ? framelessInstructions : conceptInstructions } }, prefix));
    return pictures[0]!;
  };
  try {
    if (phase.data === 'paint') for (const concept of wanted) await conceptOf(concept);
    for (const seed of inputs.seeds) for (const concept of wanted) {
      const rgba = await conceptOf(concept), place = `${concept.name}/${seed}`;
      const run = savedJobs(join(out, place), ask, line => say(place + ' ' + line));
      if (phase.data === 'split') {
        if (arms.some(arm => arm === 'model' || arm === 'mix')) await splitByModel(run, concept.text, seed, rgba).catch(failure);
        continue;
      }
      for (const arm of arms) {
        if (phase.data !== 'screens' && (arm === 'today') !== (phase.data === 'paint')) continue;
        const used: string[] = [];
        const noting: RunJob = (name, prepare) => {
          used.push(name);
          return run(name, prepare);
        };
        let outcome: Candidate & Partial<Awaited<ReturnType<typeof buildToday>>> & { failed?: string };
        try {
          outcome = arm === 'today' ? await buildToday(noting, concept.text, seed, rgba) : await runCandidate(arm, noting, concept.text, seed, rgba, { draw: phase.data === 'screens' });
        } catch (error) {
          outcome = { failed: failure(error) };
        }
        if (phase.data === 'screens') await saveScreen(join(out, place, 'screens', arm), outcome, used, join(out, place));
      }
    }
  } finally {
    await turn?.release();
  }
}

/** What ComfyUI could not finish is a result. Anything else stops the run. */
function failure(error: unknown) {
  if (error instanceof JobFailed) return error.message;
  throw error;
}

async function saveScreen(folder: string, outcome: Candidate & Partial<Awaited<ReturnType<typeof buildToday>>> & { failed?: string }, used: string[], jobs: string) {
  await mkdir(folder, { recursive: true });
  const { screen, layers, bare, ...rest } = outcome;
  const seconds = Object.fromEntries(await Promise.all(used.map(async name => [name, Saved.parse(JSON.parse(await readFile(join(jobs, name + '.json'), 'utf8'))).seconds ?? null])));
  const record: Record<string, unknown> = { ...rest, seconds };
  if (bare) await writeFile(join(folder, 'bare.png'), await png(bare, conceptSize));
  if (screen) {
    const { size, grid, mask } = screen, checkAt = (placement: Grid, offset: number) => checkReels({ grid: placement, size, mask, offset });
    Object.assign(record, { grid, frameSeparated: screen.frameSeparated, panel: !!screen.layers.panel, measures: layers?.measures,
      reels: { rest: checkAt(grid, 0), spin: checkAt(grid, .5) }, appPlacementFits: checkAt({ ...appPlan(size).grid }, 0).fits });
    for (const [name, rgba] of Object.entries(screen.layers)) await writeFile(join(folder, `layer-${name}.png`), await png(rgba, size));
    await writeFile(join(folder, 'layer-mask.png'), await png(mask, size, 1));
    for (const [name, rgba] of Object.entries(views(screen))) await writeFile(join(folder, `view-${name}.png`), await png(rgba, size));
  }
  await writeFile(join(folder, 'result.json'), JSON.stringify(record, null, 1));
}

if (import.meta.main) await main();
