// Turns a concept, each layer's coverage and a method's fills into the layers'
// pictures, keeping the concept's own pixels wherever the concept shows them.
// README.md states the compositing rules.
import type { Dimensions } from '../contracts/index.ts';

// Row-major 8-bit pixels. The channel count follows from the length: 1 for
// coverage, 3 (RGB) or 4 (straight RGBA) for colors.
export type Picture = Dimensions & { pixels: Uint8Array };

export type LayersInput = {
  // Sets the size of the result. Its alpha, if any, is ignored.
  concept: Picture;
  // How opaque the Foreground is at each pixel: 0 clear, 255 solid.
  foreground: Picture;
  // The method's opaque picture of the scenery behind everything.
  background: Picture;
  // Present when the method separates the frame. `fill` colors the frame where
  // the Foreground hides it.
  frame?: { coverage: Picture; fill: Picture } | undefined;
  // Coverage of the panel, present when the method separates it.
  panel?: Picture | undefined;
  // The method's panel with no painted symbols. Without it, the reel area takes
  // one plain color from the concept. To keep scenery there, pass it here.
  panelFill?: Picture | undefined;
  // 255 where symbols may show, 0 where they may not, soft only at the edge.
  reelMask: Picture;
};

export type Measures = {
  // How the layers, drawn at rest, differ from the concept where the reel mask
  // is 0, as the largest difference of any channel.
  atRest: {
    // Share of those pixels that differ by more than 10 levels.
    over10: number;
    // Pixels off by more than 1 level only in channels where no color of a soft
    // edge can reach the concept over the fill behind it.
    clamped: number;
    // Pixels off by more than 1 level in any other channel.
    faults: number;
  };
  transparentBackground: number;
  // Reel area pixels with more Frame coverage than the reel mask leaves: any
  // where the mask is 255, and the given coverage's share along its soft edge.
  frameInReelArea: number;
};

export type Layers = {
  size: Dimensions;
  // Straight RGBA at the concept's size. Draw background, panel, the symbols,
  // frame, then foreground.
  background: Uint8Array;
  panel?: Uint8Array;
  frame?: Uint8Array;
  foreground: Uint8Array;
  measures: Measures;
};

// A resize can round 255 down to 254.
const full = (value: number) => value >= 254 ? 255 : value;

function channelsOf({ width, height, pixels }: Picture, name: string, allowed: readonly number[]) {
  const channels = pixels.length / (width * height);
  if (!allowed.includes(channels)) throw new RangeError(`The ${name} picture has the wrong length for its size`);
  return channels;
}

// The two source samples beside each output pixel center. The second one's
// integer weight is out of twice the output length, so rounding never depends on
// float error.
function axis(from: number, to: number) {
  const low = new Int32Array(to), high = new Int32Array(to), weight = new Int32Array(to);
  for (let i = 0; i < to; i++) {
    const at = Math.min((from - 1) * 2 * to, Math.max(0, (2 * i + 1) * from - to));
    low[i] = Math.floor(at / (2 * to));
    high[i] = Math.min(from - 1, low[i]! + 1);
    weight[i] = at - low[i]! * 2 * to;
  }
  return { low, high, weight };
}

// Bilinear at pixel centers, so a result never leaves the range of its source.
// RGB is weighted by alpha when the picture has it.
export function scale(picture: Picture, size: Dimensions, channels: number): Uint8Array {
  const { width, height, pixels } = picture;
  if (width === size.width && height === size.height) return pixels;
  const out = new Uint8Array(size.width * size.height * channels);
  const columns = axis(width, size.width);
  const rows = axis(height, size.height);
  const acrossWhole = 2 * size.width, downWhole = 2 * size.height;
  for (let y = 0; y < size.height; y++) {
    const top = rows.low[y]! * width, bottom = rows.high[y]! * width, down = rows.weight[y]!;
    for (let x = 0; x < size.width; x++) {
      const left = columns.low[x]!, right = columns.high[x]!, across = columns.weight[x]!;
      const a = (top + left) * channels, b = (top + right) * channels;
      const c = (bottom + left) * channels, d = (bottom + right) * channels;
      let wa = (acrossWhole - across) * (downWhole - down), wb = across * (downWhole - down);
      let wc = (acrossWhole - across) * down, wd = across * down;
      let total = acrossWhole * downWhole;
      const o = (y * size.width + x) * channels;
      if (channels === 4) {
        wa *= pixels[a + 3]!; wb *= pixels[b + 3]!; wc *= pixels[c + 3]!; wd *= pixels[d + 3]!;
        const alpha = wa + wb + wc + wd;
        out[o + 3] = Math.round(alpha / total);
        total = alpha || 1;
      }
      for (let k = 0; k < Math.min(channels, 3); k++) {
        out[o + k] = Math.round((wa * pixels[a + k]! + wb * pixels[b + k]! + wc * pixels[c + k]! + wd * pixels[d + k]!) / total);
      }
    }
  }
  return out;
}

// The median color of the concept along the reel area's edge. Pixels under the
// Foreground don't count, so where it covers the whole edge the search moves
// inward a ring at a time. Under a Foreground that covers everything, the edge
// counts anyway.
function panelColor(size: Dimensions, concept: Uint8Array, channels: number, mask: Uint8Array, foreground: Uint8Array) {
  const { width, height } = size;
  const floor = mask.some(value => full(value) === 255) ? 254 : 1;
  const left = Uint8Array.from(mask, value => Number(value >= floor));
  const median = (pixels: readonly number[]) => [0, 1, 2].map(c => {
    const values = pixels.map(p => concept[p * channels + c]!).sort((a, b) => a - b);
    return values[Math.floor((values.length - 1) / 2)] ?? 0;
  });
  let ring: number[] = [];
  for (let p = 0; p < left.length; p++) {
    const x = p % width;
    if (left[p] && (x === 0 || x === width - 1 || p < width || p >= width * (height - 1)
      || !left[p - 1] || !left[p + 1] || !left[p - width] || !left[p + width])) ring.push(p);
  }
  const edge = ring;
  for (const p of ring) left[p] = 0;
  while (ring.length) {
    const open = ring.filter(p => !foreground[p]);
    if (open.length) return median(open);
    const next: number[] = [];
    const visit = (p: number) => {
      if (!left[p]) return;
      left[p] = 0;
      next.push(p);
    };
    for (const p of ring) {
      const x = p % width;
      if (x > 0) visit(p - 1);
      if (x < width - 1) visit(p + 1);
      if (p >= width) visit(p - width);
      if (p < width * (height - 1)) visit(p + width);
    }
    ring = next;
  }
  return median(edge);
}

// How far, in pixels, a layer in the reel area looks for its own color.
const reach = 8;

// For each pixel, the rows to the nearest marked pixel in its own column, up
// before down on a tie, or `none` when there is none in reach.
const none = 127;
function columnSteps(marked: (p: number) => boolean, { width, height }: Dimensions) {
  const steps = new Int8Array(width * height).fill(none);
  const last = new Int32Array(width).fill(-1 - reach);
  for (let p = 0; p < steps.length; p++) {
    const x = p % width, y = Math.floor(p / width);
    if (marked(p)) last[x] = y;
    if (y - last[x]! <= reach) steps[p] = last[x]! - y;
  }
  last.fill(height + reach);
  for (let p = steps.length - 1; p >= 0; p--) {
    const x = p % width, y = Math.floor(p / width);
    if (steps[p] === 0) last[x] = y;
    if (last[x]! - y < Math.min(reach + 1, Math.abs(steps[p]!))) steps[p] = last[x]! - y;
  }
  return steps;
}

export function splitLayers(input: LayersInput): Layers {
  const size = { width: input.concept.width, height: input.concept.height };
  const count = size.width * size.height;
  const conceptChannels = channelsOf(input.concept, 'concept', [3, 4]);
  const concept = input.concept.pixels;
  const coverage = (picture: Picture, name: string) => {
    channelsOf(picture, name, [1]);
    return scale(picture, size, 1);
  };
  const color = (picture: Picture, name: string) => {
    const channels = channelsOf(picture, name, [3, 4]);
    return { pixels: scale(picture, size, channels), channels };
  };

  const mask = coverage(input.reelMask, 'reel mask');
  const background = color(input.background, 'background');
  const fill = input.panelFill && color(input.panelFill, 'panel fill');
  type Colors = { pixels: Uint8Array; channels: number };
  // Back to front. `fill` is what a layer takes where one in front covers it.
  // `ends` is the reel mask value from which the layer's solid pixels no longer
  // vouch for its color: the mask wins over the Frame, and a Panel pixel in the
  // reel area may hold a painted symbol.
  type Plane = { coverage: Uint8Array; fill?: Colors | undefined; ends: number; rgba: Uint8Array };
  const plane = (picture: Picture, name: string, ends: number, behind?: Colors): Plane =>
    ({ coverage: coverage(picture, name), fill: behind, ends, rgba: new Uint8Array(count * 4) });
  const panel = input.panel ? plane(input.panel, 'panel', 1, fill) : undefined;
  const frame = input.frame
    ? plane(input.frame.coverage, 'frame', 254, color(input.frame.fill, 'frame fill'))
    : undefined;
  const foreground = plane(input.foreground, 'foreground', 256);
  const plain = panelColor(size, concept, conceptChannels, mask, foreground.coverage);

  const planes = [panel, frame, foreground].filter(p => p !== undefined);
  const backgroundRgba = new Uint8Array(count * 4);

  // The nearest pixel within reach where the concept shows the layer itself, or
  // -1. Layer -1 is the background, which shows wherever nothing covers it
  // outside the reel area. Ties go to the upper pixel, then the left one.
  const columns: Int8Array[] = [];
  const nearest = (n: number, p: number) => {
    const layer = planes[n], ends = layer?.ends ?? 1;
    const steps = columns[n + 1] ??= columnSteps(q => (!layer || layer.coverage[q]! >= 254) && mask[q]! < ends
      && planes.every((front, i) => i <= n || !front.coverage[q]), size);
    const x = p % size.width;
    let found = -1, best = reach * reach, row = none;
    for (let dx = Math.max(-reach, -x); dx <= reach && x + dx < size.width; dx++) {
      const dy = steps[p + dx]!;
      const distance = dx * dx + dy * dy;
      if (distance > best || (distance === best && dy >= row)) continue;
      best = distance;
      row = dy;
      found = p + dx + dy * size.width;
    }
    return found;
  };

  // Lay the panel over the layer the symbols stand on, once, by the reel mask.
  const layPanel = (rgba: Uint8Array, p: number, reel: number) => {
    const i = p * 4;
    const kept = rgba[i + 3]! * (255 - reel) / 255;
    for (let c = 0; c < 3; c++) {
      const painted = fill ? fill.pixels[p * fill.channels + c]! : plain[c]!;
      rgba[i + c] = Math.round((painted * reel + rgba[i + c]! * kept) / (reel + kept));
    }
    rgba[i + 3] = Math.round(reel + kept);
  };

  let outside = 0, over10 = 0, clamped = 0, faults = 0, transparentBackground = 0, frameInReelArea = 0;
  // The pixel as drawn so far, blended as the app's composite does.
  const drawn = [0, 0, 0];
  const unreachable = [false, false, false];

  for (let p = 0; p < count; p++) {
    const i = p * 4;
    const reel = full(mask[p]!);
    // Coverage left by the reel mask, and the frontmost layer that has any.
    const shown = (layer: Plane) => {
      const given = full(layer.coverage[p]!);
      if (layer === frame) return Math.round(given * (255 - reel) / 255);
      return layer === panel ? Math.max(given, reel) : given;
    };
    let top = planes.length - 1;
    while (top >= 0 && !shown(planes[top]!)) top--;

    // The background takes its fill under anything, and the concept otherwise.
    // In the reel area the concept may show a painted symbol, so it takes its
    // nearest color outside, or its fill. Where the mask is full it needs none.
    const shows = top >= 0 || reel === 255 ? -1 : reel ? nearest(-1, p) : p;
    for (let c = 0; c < 3; c++) {
      backgroundRgba[i + c] = shows >= 0
        ? concept[shows * conceptChannels + c]! : background.pixels[p * background.channels + c]!;
    }
    backgroundRgba[i + 3] = shows < 0 && background.channels === 4 ? full(background.pixels[p * 4 + 3]!) : 255;
    if (reel && !panel) layPanel(backgroundRgba, p, reel);
    let covered = backgroundRgba[i + 3]! / 255;
    for (let c = 0; c < 3; c++) {
      drawn[c] = backgroundRgba[i + c]! * covered;
      unreachable[c] = false;
    }

    for (let n = 0; n <= top; n++) {
      const layer = planes[n]!;
      if (!shown(layer)) continue;
      const { rgba } = layer;
      const given = full(layer.coverage[p]!);
      rgba[i + 3] = layer === panel ? given : shown(layer);
      const alpha = rgba[i + 3]! / 255;
      // Under another layer, take the fill. In front, solve outside the reel
      // area. Inside it, a solid Foreground or Frame pixel is the concept's own.
      // Elsewhere the concept may show a painted symbol, so the color comes from
      // the layer's nearest solid pixel, or else from the fill or what is behind.
      const solve = n === top && !reel;
      // Where the panel is all painted, it needs no color of its own.
      const search = n === top && !solve && !(layer === panel && (!given || reel === 255));
      const near = !search ? -1 : given === 255 && layer !== panel ? p : nearest(n, p);
      for (let c = 0; c < 3; c++) {
        const under = drawn[c]! * (1 - alpha);
        if (solve) {
          const target = concept[p * conceptChannels + c]!;
          rgba[i + c] = Math.min(255, Math.max(0, Math.round((target - under) / alpha)));
          unreachable[c] = Math.round(255 * alpha + under) < target - 1 || Math.round(under) > target + 1;
        } else if (near >= 0) rgba[i + c] = concept[near * conceptChannels + c]!;
        else if (layer.fill) rgba[i + c] = layer.fill.pixels[p * layer.fill.channels + c]!;
        else rgba[i + c] = layer === panel ? plain[c]! : Math.round(drawn[c]! / (covered || 1));
      }
      if (reel && layer === panel) layPanel(rgba, p, reel);
      const a = rgba[i + 3]! / 255;
      for (let c = 0; c < 3; c++) drawn[c] = rgba[i + c]! * a + drawn[c]! * (1 - a);
      covered = a + covered * (1 - a);
    }

    if (backgroundRgba[i + 3]! < 255) transparentBackground++;
    if (reel) {
      // Half a level of rounding is allowed along the soft edge.
      if (frame && frame.rgba[i + 3]! * 255 > full(frame.coverage[p]!) * (255 - reel) + 127.5) frameInReelArea++;
      continue;
    }

    outside++;
    let largest = 0, fault = false;
    for (let c = 0; c < 3; c++) {
      const value = covered ? Math.round(drawn[c]! / covered) : 0;
      const difference = Math.abs(value - concept[p * conceptChannels + c]!);
      largest = Math.max(largest, difference);
      if (difference > 1 && !unreachable[c]) fault = true;
    }
    if (largest > 10) over10++;
    if (fault) faults++;
    else if (largest > 1) clamped++;
  }

  return {
    size,
    background: backgroundRgba,
    ...(panel && { panel: panel.rgba }),
    ...(frame && { frame: frame.rgba }),
    foreground: foreground.rgba,
    measures: {
      atRest: { over10: outside ? over10 / outside : 0, clamped, faults },
      transparentBackground,
      frameInReelArea,
    },
  };
}
