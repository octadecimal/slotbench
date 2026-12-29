// Corrects the edge of one layer of a saved split from the artist's marks. Every layer is then made again
// by `splitLayers`, so the ones behind take the concept's pixels wherever they now show.
import { connectedTo, fillHoles, grow, shrink, soften, stripWidth, withoutForeground } from '../concept-layers/assembly.ts';
import { scale, type LayersInput, type Picture } from '../concept-layers/index.ts';
import type { Dimensions, OperationInput } from '../contracts/index.ts';
import { guidance, withinBrushBudget } from '../provider/masks.ts';
import { tidyReels } from './reel-area.ts';
import type { EdgeLayer } from './saved.ts';

type Brush = Extract<OperationInput['operation'], { kind: 'refine' }>;
export type Marks = Brush['marks'];

const whole = (size: Dimensions) => ({ x: 0, y: 0, width: size.width, height: size.height });
const brush = ({ width, height }: Dimensions, marks: Marks): Brush =>
  ({ kind: 'refine', sourceId: 'concept', maskId: 'coverage', dimensions: { width, height }, marks });

/** Whether the marks are few and small enough to paint, by the same limit as on a prop. */
export function marksFit(size: Dimensions, marks: Marks) {
  return withinBrushBudget(brush(size, marks), whole(size), 'cutout-v2');
}

/** The pixels under the brush, 1 where the marks keep and where they remove. A later mark wins over an earlier one. */
export function brushed(size: Dimensions, marks: Marks) {
  const alpha = new Uint8Array(size.width * size.height);
  const painted = guidance(brush(size, marks), { sourceId: 'concept', maskId: 'coverage', region: whole(size), alpha }, whole(size));
  const channel = (c: number) => alpha.map((_, i) => painted[i * 3 + c] ? 1 : 0);
  return { keep: channel(1), remove: channel(2) };
}

/** Where the marks keep and remove, with a soft edge. */
export function paint(size: Dimensions, marks: Marks) {
  const { keep, remove } = brushed(size, marks);
  return { keep: soften(keep, size), remove: soften(remove, size) };
}

/** The Frame's coverage once the reel mask has cut it, as `splitLayers` does. */
const shownFrame = (coverage: number, reel: number) => reel >= 254 ? 0 : Math.round(coverage * (255 - reel) / 255);

const channelsOf = ({ width, height, pixels }: Picture) => pixels.length / (width * height);

/** A picture as RGBA at the given size, for a copy that can be changed. */
export function colorsOf(picture: Picture, size: Dimensions) {
  const channels = channelsOf(picture), from = scale(picture, size, channels);
  if (channels === 4) return from.slice();
  return Uint8Array.from({ length: size.width * size.height * 4 }, (_, i) => i % 4 === 3 ? 255 : from[(i >> 2) * channels + i % 4]!);
}

/**
 * What `splitLayers` is given once the marks have changed a layer's edge. The marks say what the concept
 * shows there, so what the Frame keeps is no longer the Foreground's. Nothing when the marks change no edge.
 */
export function repairInput(input: LayersInput, layer: EdgeLayer, marks: Marks): LayersInput | undefined {
  const size = { width: input.concept.width, height: input.concept.height };
  return finishRepair(input, corrected(input, layer, size, paint(size, marks)), size);
}

/** What `splitLayers` is given when the painted-opening finder replaces the reel mask. */
export function tighterReelInput(input: LayersInput, reel: Uint8Array): LayersInput | undefined {
  const size = { width: input.concept.width, height: input.concept.height };
  const before = scale(input.reelMask, size, 1);
  const none = new Uint8Array(before.length);
  const tidy = tidyReels(reel, before, { keep: none, remove: none }, size);
  return finishRepair(input, applyReelMask(input, size, tidy), size);
}

function finishRepair(input: LayersInput, repaired: LayersInput, size: Dimensions): LayersInput | undefined {
  // Where the marks changed what shows, the layers behind a soft edge take the concept's own color. Over
  // another one, no color of the soft pixel could always match the concept. Behind a Foreground that the
  // marks left alone, the concept shows the Foreground, so the fills stay.
  const edges = ({ foreground, frame, reelMask }: LayersInput) => {
    const reel = scale(reelMask, size, 1);
    // The reel mask cuts the Frame, so only what it leaves can change.
    return { front: scale(foreground, size, 1), frame: frame && scale(frame.coverage, size, 1).map((value, i) => shownFrame(value, reel[i]!)), reel };
  };
  const was = edges(input), is = edges(repaired);
  if ((['front', 'frame', 'reel'] as const).every(name => !is[name]?.some((value, i) => value !== was[name]![i]))) return;
  const partial = (value = 0) => value > 0 && value < 255;
  const soft = [...is.front.keys()].filter(i => is.front[i] !== was.front[i] ? is.front[i]! < 255 && (partial(is.front[i]) || partial(is.frame?.[i]))
    : !is.front[i] && is.frame?.[i] !== was.frame?.[i] && partial(is.frame?.[i]));
  if (!soft.length) return repaired;
  const concept = colorsOf(input.concept, size);
  const behind = (from: Picture): Picture => {
    const pixels = colorsOf(from, size);
    for (const i of soft) pixels.set(concept.subarray(i * 4, i * 4 + 3), i * 4);
    return { ...size, pixels };
  };
  const { frame } = repaired;
  return { ...repaired, background: behind(repaired.background), ...frame && { frame: { ...frame, fill: behind(frame.fill) } } };
}

function extendedFrame({ fill }: NonNullable<LayersInput['frame']>, size: Dimensions, was: Uint8Array, coverage: Uint8Array, bare: Uint8Array) {
  const colors = colorsOf(fill, size);
  coverage.forEach((value, i) => { if (value > was[i]!) colors.set(bare.subarray(i * 4, i * 4 + 3), i * 4); });
  return { coverage: { ...size, pixels: coverage }, fill: { ...size, pixels: colors } };
}

function applyReelMask(input: LayersInput, size: Dimensions, reel: Uint8Array): LayersInput {
  const picture = (pixels: Uint8Array): Picture => ({ ...size, pixels });
  const before = scale(input.reelMask, size, 1), reelMask = picture(reel);
  const changed = reel.map((value, i) => value === before[i] ? 0 : 1);
  const { frame, background } = input;
  const own = frame && scale(frame.coverage, size, 1);
  const bare = withoutForeground({ concept: input.concept, foreground: input.foreground, background, frame });
  let repaired: LayersInput = { ...input, reelMask };
  if (frame && own) {
    // The rail beside a moved edge belongs to the Frame, as where the split first met the reel area. So does
    // everything that a smaller opening gives up along the rail, or it would stay behind when the Frame moves.
    const edge = grow(reel.map(value => value ? 1 : 0), size, stripWidth), near = grow(changed, size, stripWidth);
    const rail = own.map(value => value > 128 ? 1 : 0), beside = grow(rail, size, 9);
    // An edge close to the outside of the rail must not take scenery from past it.
    const enclosed = fillHoles(rail, size), closed = before.every((value, i) => !value || enclosed[i]);
    const given = connectedTo(reel.map((value, i) => value < before[i]! ? 1 : 0), beside, size);
    repaired = { ...repaired, frame: extendedFrame(frame, size, own,
      own.map((value, i) => reel[i]! < 255 && (given[i] || (near[i] && edge[i] && beside[i] && (!closed || enclosed[i]))) ? 255 : value), bare) };
  }
  if (input.panel) return { ...repaired, panel: picture(reel.map(value => value ? 255 : 0)) };
  if (!input.panelFill) return repaired;
  // With no panel, the scenery shows behind the symbols near the edge.
  const colors = colorsOf(input.panelFill, size), scenery = colorsOf(background, size);
  const deep = soften(shrink(reel.map(value => value === 255 ? 1 : 0), size, 6), size), moved = grow(changed, size, 8);
  for (let i = 0; i < reel.length; i++) if (moved[i]) for (let c = 0; c < 3; c++) {
    colors[i * 4 + c] = Math.round((bare[i * 4 + c]! * deep[i]! + scenery[i * 4 + c]! * (255 - deep[i]!)) / 255);
  }
  return { ...repaired, panelFill: picture(colors) };
}

function corrected(input: LayersInput, layer: EdgeLayer, size: Dimensions, { keep, remove }: ReturnType<typeof paint>): LayersInput {
  if (layer === 'frame') scale(input.reelMask, size, 1).forEach((value, i) => { if (value >= 254) keep[i] = remove[i] = 0; });
  const picture = (pixels: Uint8Array): Picture => ({ ...size, pixels });
  const mark = (coverage: Uint8Array) => coverage.map((value, i) => Math.min(Math.max(value, keep[i]!), 255 - remove[i]!));
  const foreground = scale(input.foreground, size, 1);
  if (layer === 'foreground') return { ...input, foreground: picture(mark(foreground)) };

  const { frame, background } = input;
  const own = frame && scale(frame.coverage, size, 1);
  if (layer === 'frame') {
    if (!frame || !own) throw new RangeError('Expected a separated frame');
    const front = picture(foreground.map((value, i) => Math.min(value, 255 - keep[i]!)));
    return { ...input, foreground: front,
      frame: extendedFrame(frame, size, own, mark(own), withoutForeground({ concept: input.concept, foreground: front, background, frame })) };
  }

  const before = scale(input.reelMask, size, 1), reel = tidyReels(mark(before), before, { keep, remove }, size);
  return applyReelMask(input, size, reel);
}
