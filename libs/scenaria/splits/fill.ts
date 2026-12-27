// Paints hidden areas of one layer of a saved split. `splitLayers` then makes every layer again from the new fills.
import { assessPlate } from '../assessment/index.ts';
import { connectedTo, grow, matchColors, shrink, soften } from '../concept-layers/assembly.ts';
import { scale, splitLayers, type Layers, type LayersInput, type Picture } from '../concept-layers/index.ts';
import type { Dimensions, Region } from '../contracts/index.ts';
import { fillArea, fillRegions } from './fill-area.ts';
import { brushed, colorsOf, type Marks } from './repair.ts';
import type { FillLayer } from './saved.ts';

const names = ['background', 'panel', 'frame', 'foreground'] as const;

/** The layers drawn over each other up to `last`, without the symbols. */
function drawn(layers: Layers, last: typeof names[number]) {
  const out = new Uint8Array(layers.size.width * layers.size.height * 4).fill(255);
  const shown = names.slice(0, names.indexOf(last) + 1).flatMap(name => layers[name] ?? []);
  for (let i = 0; i < out.length; i += 4) for (let c = 0; c < 3; c++) {
    out[i + c] = Math.round(shown.reduce((under, rgba) => (rgba[i + c]! * rgba[i + 3]! + under * (255 - rgba[i + 3]!)) / 255, 0));
  }
  return out;
}

/** How strongly to fill each pixel: only those under the brush, a little less along its edge, but never so little that a small mark is lost. */
function wanted(layers: Layers, mask: Uint8Array, layer: FillLayer, marks: Marks) {
  const hidden = fillArea(layer, { ...layers, mask }), { keep } = brushed(layers.size, marks);
  return soften(keep, layers.size).map((value, i) => keep[i] && hidden[i] ? Math.max(value, 128) : 0);
}

/** What is behind a Frame shown alone. An image model leaves it where no frame belongs. */
const empty = 128;

/** The Frame alone, without what it has at the marks, so that nothing but the Frame itself says what to paint there. */
function frameAlone(frame: Uint8Array, area: Uint8Array) {
  return frame.map((value, i) => {
    const alpha = area[i >> 2] ? 0 : frame[i | 3]!;
    return i % 4 === 3 ? 255 : Math.round((value * alpha + empty * (255 - alpha)) / 255);
  });
}

/**
 * What the image model gets, and where to paint: a Frame alone, or another layer with all that is behind it.
 * Nothing when no mark is on a hidden area.
 */
export function fillRequest(input: LayersInput, layer: FillLayer, marks: Marks) {
  const layers = splitLayers(input), { size } = layers;
  const area = wanted(layers, scale(input.reelMask, size, 1), layer, marks).map(value => value ? 1 : 0);
  if (!area.includes(1)) return;
  // A little more than the marks, so that their edge gets a finished picture.
  return { source: layer === 'frame' ? frameAlone(layers.frame!, area) : drawn(layers, layer), regions: fillRegions(grow(area, size, 6), size) };
}

/**
 * Where the model painted no frame. Every cleared pixel that kept the backdrop's gray is empty, as the model gave it
 * or once its shade is `matched`, because a model can shift the whole picture. So is the blurred rim
 * around an even patch of them, or around the backdrop outside the marks. A silver rail has some of those grays too,
 * so a single pixel with painted frame on every side is the frame's.
 */
function leftEmpty(painted: Uint8Array, matched: Uint8Array, frame: Uint8Array, cleared: Uint8Array, inside: Uint8Array, size: Dimensions) {
  const gray = (by: number, picture = painted) => Uint8Array.from(cleared, (_, i) => [0, 1, 2].every(c => Math.abs(picture[i * 4 + c]! - empty) <= by) ? 1 : 0);
  const shifted = gray(4, matched), near = gray(4).map((value, i) => (value || shifted[i]) && cleared[i] ? 1 : 0), { width } = size;
  const around = [-width - 1, -width, -width + 1, -1, 1, width - 1, width, width + 1];
  const kept = near.map((value, i) => value && !around.every(by => cleared[i + by] && !near[i + by]) ? 1 : 0), even = shrink(kept, size, 1), plain = gray(14);
  const anchors = plain.map((value, i) => even[i] || (value && !inside[i] && !frame[i * 4 + 3]) ? 1 : 0);
  return grow(connectedTo(plain, anchors, size), size, 2).map((value, i) => value || kept[i] ? 1 : 0);
}

/** Whether the filled Background has a patch that is smooth amid texture, where it had none. */
function smoother(before: Uint8Array, after: Uint8Array, regions: Region[], size: Dimensions) {
  const x = Math.min(...regions.map(r => r.x)), y = Math.min(...regions.map(r => r.y));
  const filled = { x, y, width: Math.max(...regions.map(r => r.x + r.width)) - x, height: Math.max(...regions.map(r => r.y + r.height)) - y };
  const patches = (rgba: Uint8Array) => assessPlate({ source: size, concept: null, plate: { dimensions: size, rgba: rgba.slice() }, occluded: [filled] })
    .flatMap(({ category, region }) => category === 'smooth-patch' ? [region] : []);
  const shared = (a: Region, b: Region) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
    * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const old = patches(before);
  return patches(after).some(patch => !old.some(was => shared(patch, was) >= patch.width * patch.height / 2));
}

/**
 * The layers with the model's picture in the marked areas, and what `splitLayers` was given for them. The scene
 * at rest stays within one level of what it was. `share` is how much of the marked area changed, from 0 to 1, and
 * `smooth` whether a Background got a patch without detail. Nothing when no mark is on a hidden area.
 */
export function fillLayer(input: LayersInput, layer: FillLayer, marks: Marks, picture: Uint8Array) {
  const request = fillRequest(input, layer, marks);
  if (!request) return;
  const before = splitLayers(input), { size } = before, inside = new Uint8Array(size.width * size.height);
  for (const { x, y, width, height } of request.regions) {
    for (let row = y; row < y + height; row++) inside.fill(1, row * size.width + x, row * size.width + x + width);
  }
  // A model repaints the whole picture a little, so its shade is matched to what is around the areas.
  const painted = matchColors(picture, request.source, inside, size);
  const marked = wanted(before, scale(input.reelMask, size, 1), layer, marks);
  const bare = layer === 'frame' ? leftEmpty(picture, painted, before.frame!, marked.map(value => value ? 1 : 0), inside, size) : undefined;
  const weight = marked.map((value, i) => bare?.[i] ? 0 : value);
  const rest = drawn(before, 'foreground');
  const after = drawn(splitLayers(withFill(input, before, layer, weight, painted, size)), 'foreground');
  // Behind a nearly clear edge not every color can be made up for. There the layer keeps the one it had.
  const kept = weight.map((value, i) => [0, 1, 2].some(c => Math.abs(after[i * 4 + c]! - rest[i * 4 + c]!) > 1) ? 0 : value);
  const filled = withFill(input, before, layer, kept, painted, size), layers = splitLayers(filled);
  const old = before[layer]!, now = layers[layer]!;
  const changed = marked.filter((value, i) => value && [0, 1, 2, 3].some(c => Math.abs(old[i * 4 + c]! - now[i * 4 + c]!) > 8)).length;
  return { input: filled, layers, share: changed / marked.filter(Boolean).length,
    smooth: layer === 'background' && smoother(old, now, request.regions, size) };
}

function withFill(input: LayersInput, { foreground }: Layers, layer: FillLayer, weight: Uint8Array, painted: Uint8Array, size: Dimensions): LayersInput {
  const concept = input.concept.pixels, channels = concept.length / (size.width * size.height);
  /** The color to paint. Behind a soft Foreground it stays where the Foreground can still make up the concept's color. */
  const color = (i: number, c: number) => {
    const alpha = foreground[i * 4 + 3]! / 255, value = painted[i * 4 + c]!;
    if (!alpha || alpha === 1) return value;
    const target = concept[i * channels + c]!;
    return Math.min(target / (1 - alpha), Math.max((target - 255 * alpha) / (1 - alpha), value));
  };
  const blend = (from: Picture, share = (i: number) => weight[i]! / 255): Picture => {
    const pixels = colorsOf(from, size);
    weight.forEach((value, i) => {
      if (value) for (let c = 0; c < 3; c++) pixels[i * 4 + c] = Math.round(pixels[i * 4 + c]! + (color(i, c) - pixels[i * 4 + c]!) * share(i));
    });
    return { ...size, pixels };
  };
  const panelFill = input.panelFill && layer !== 'frame' && (layer === 'panel' || !input.panel) ? blend(input.panelFill) : input.panelFill;
  if (layer === 'panel') return { ...input, panelFill };
  if (layer === 'background') return { ...input, background: blend(input.background), panelFill };
  if (!input.frame) throw new RangeError('Expected a separated frame');
  // The Frame grows where it had a gap, and its old color counts only as far as it was there.
  const own = scale(input.frame.coverage, size, 1);
  const coverage = own.map((value, i) => Math.round(255 - (255 - value) * (255 - weight[i]!) / 255));
  return { ...input, frame: { coverage: { ...size, pixels: coverage }, fill: blend(input.frame.fill, i => weight[i]! / coverage[i]!) } };
}
