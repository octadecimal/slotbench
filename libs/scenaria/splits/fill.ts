// Paints hidden areas of one layer of a saved split. `splitLayers` then makes every layer again from the new fills.
import { grow } from '../concept-layers/assembly.ts';
import { scale, splitLayers, type Layers, type LayersInput, type Picture } from '../concept-layers/index.ts';
import type { Dimensions } from '../contracts/index.ts';
import { fillArea, fillRegions } from './fill-area.ts';
import { colorsOf, paint, type Marks } from './repair.ts';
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

/** How strongly the marks ask for a fill at each pixel that can have one. */
function wanted(layers: Layers, mask: Uint8Array, layer: FillLayer, marks: Marks) {
  const hidden = fillArea(layer, { ...layers, mask });
  return paint(layers.size, marks).keep.map((value, i) => hidden[i] ? value : 0);
}

/** What the image model gets: the layer with all that is behind it, and where to paint. Nothing when no mark is on a hidden area. */
export function fillRequest(input: LayersInput, layer: FillLayer, marks: Marks) {
  const layers = splitLayers(input), { size } = layers;
  const area = wanted(layers, scale(input.reelMask, size, 1), layer, marks).map(value => value ? 1 : 0);
  if (!area.includes(1)) return;
  // A little more than the marks, so that their edge gets a finished picture.
  return { source: drawn(layers, layer), regions: fillRegions(grow(area, size, 6), size) };
}

/** What `splitLayers` is given once the model's picture is in the marked areas. The scene at rest stays within one level of what it was. */
export function fillInput(input: LayersInput, layer: FillLayer, marks: Marks, painted: Uint8Array): LayersInput {
  const before = splitLayers(input), { size } = before;
  const weight = wanted(before, scale(input.reelMask, size, 1), layer, marks), rest = drawn(before, 'foreground');
  const filled = withFill(input, before, layer, weight, painted, size);
  const after = drawn(splitLayers(filled), 'foreground');
  // Behind a nearly clear edge not every color can be made up for. There the layer keeps the one it had.
  const kept = weight.map((value, i) => [0, 1, 2].some(c => Math.abs(after[i * 4 + c]! - rest[i * 4 + c]!) > 1) ? 0 : value);
  return withFill(input, before, layer, kept, painted, size);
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
