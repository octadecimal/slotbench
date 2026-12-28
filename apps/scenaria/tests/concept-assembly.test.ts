import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyRemoval, assemblyInput, assignLayers, clearOpening, dropCopies, filledSides, frameFromEdit, grow, matchColors, removeLeftover, shrink, type Split,
} from '../../../libs/scenaria/concept-layers/assembly.ts';
import { splitLayers, type Picture } from '../../../libs/scenaria/concept-layers/index.ts';
import { applyStage } from '../../../libs/scenaria/splits/stages.ts';

const pixel = (rgba: Uint8Array, width: number, x: number, y: number) =>
  [...rgba.subarray((y * width + x) * 4, (y * width + x + 1) * 4)];

void test('a solid board can have painted dividing lines between five plain strips', () => {
  const size = { width: 520, height: 310 };
  const { width, height } = size;
  const layer = (at: (x: number, y: number) => number) => Uint8Array.from(
    { length: width * height * 4 }, (_, index) => {
      const p = Math.floor(index / 4);
      const light = at(p % width, Math.floor(p / width));
      return index % 4 === 3 ? (light ? 255 : 0) : light;
    });
  const background = layer(() => 100);
  const inside = (x: number, y: number) => x >= 110 && x < 410 && y >= 70 && y < 235;
  const divider = (x: number) => (x - 110) % 60 >= 52;
  const pieces = layer((x, y) => y >= 150 && y < 225 && (x < 50 || x >= 470) ? 205 : 0);
  const divided = layer((x, y) => inside(x, y) ? (divider(x) ? 60 : 180) : 0);
  const plain = layer((x, y) => inside(x, y) ? 180 : 0);
  const fence = layer((x, y) => inside(x, y) && (!divider(x) || y >= 227) ? 180 : 0);
  const trunks = layer((x, y) => inside(x, y) && !divider(x) ? 180 : 0);
  const assign = (...layers: Uint8Array[]) => assignLayers([background, background, ...layers], size);

  assert.equal(assign(plain, pieces).found, 'panel');
  assert.equal(assign(pieces).frame, undefined);
  assert.equal(assign(fence).frame, undefined);
  assert.equal(assign(trunks).frame, undefined);
  assert.equal(assign(pieces, divided).frame, 3);
});

void test('painted strips require a solid join and can sit below unrelated plain trim', () => {
  const size = { width: 768, height: 448 };
  const { width, height } = size;
  const layer = (at: (x: number, y: number) => number) => Uint8Array.from(
    { length: width * height * 4 }, (_, index) => {
      const p = Math.floor(index / 4);
      const light = at(p % width, Math.floor(p / width));
      return index % 4 === 3 ? (light ? 255 : 0) : light;
    });
  const background = layer(() => 100);
  const assign = (...layers: Uint8Array[]) => assignLayers([background, background, ...layers], size);
  const board = (x: number, y: number) => x >= 208 && x < 560 && y >= 122 && y < 322;
  const seam = (x: number) => (x - 208) % 70 >= 68;
  const slits = layer((x, y) => board(x, y) && !seam(x) ? 180 : 0);
  const fence = layer((x, y) => board(x, y) ? (seam(x) ? (y < 175 ? 0 : 45) : 180) : 0);
  const trim = (x: number, y: number) => x >= 305 && x < 344 && y >= 12 && y < 100;
  const painted = (x: number, y: number) => board(x, y) ? (seam(x) ? 45 : 180) : 0;
  const decorated = layer((x, y) => trim(x, y) ? 175 : painted(x, y));
  const plain = layer((x, y) => board(x, y) ? 180 : 0);
  const rail = (bottom: boolean) => layer((x, y) => board(x, y)
    && (x < 225 || x >= 543 || y < 139 || bottom && y >= 305) ? 180 : 0);

  assert.equal(assign(slits).frame, undefined, 'narrow transparent slits');
  assert.equal(assign(fence).frame, undefined, 'partially transparent slits');
  assert.equal(assign(decorated).frame, 2, 'a crest above the strip band');
  assert.equal(assign(decorated, plain).frame, 3, 'a plain panel keeps precedence');
  assert.equal(assign(decorated, rail(true)).found, 'hole');
  assert.equal(assign(decorated, rail(false)).found, 'open bottom');

  const rows = [
    { label: 'four strips', widths: [68, 68, 68, 68] },
    { label: 'unequal widths', widths: [52, 52, 92, 52, 52] },
    { label: 'wide gap', gap: 73 },
    { label: 'offset strip ends', tops: [122, 102, 142, 122, 122] },
    { label: 'too small', widths: [30, 30, 30, 30, 30], height: 105 },
    { label: 'off center', left: 48 },
  ];
  for (const { label, widths = [60, 60, 60, 60, 60], gap = 6, tops = [122, 122, 122, 122, 122],
    height = 200, left = 208 } of rows) {
    let start = left;
    const bands = widths.map((wide, i) => {
      const band = { start, stop: start + wide, top: tops[i]! };
      start = band.stop + (i === 2 ? gap : 6);
      return band;
    });
    const { stop } = bands.at(-1)!;
    const top = Math.min(...tops), bottom = Math.max(...tops) + height;
    const candidate = layer((x, y) => {
      if (x < left || x >= stop || y < top || y >= bottom) return 0;
      if (bands.some(({ start, stop, top }) => x >= start && x < stop && y >= top && y < top + height)) return 180;
      return (x + y) % 2 ? 45 : 90;
    });
    assert.equal(assign(candidate).frame, undefined, label);
  }
});

void test('the frame removal edits only its own area and leaves an earlier object fill alone', () => {
  const size = { width: 144, height: 96 };
  const inReels = (x: number, y: number) => x >= 36 && x < 108 && y >= 25 && y < 70;
  const bare = new Uint8Array(size.width * size.height * 4);
  const edited = bare.slice();
  const reel = new Uint8Array(size.width * size.height);
  for (let p = 0; p < reel.length; p++) {
    const x = p % size.width, y = Math.floor(p / size.width);
    const inFrame = x >= 24 && x < 120 && y >= 14 && y < 82;
    const earlierFill = x < 17 && y >= 64;
    const faintEdge = x >= 17 && x < 24 && y > 31 && y < 54;
    const oldColor = inFrame ? 210 : earlierFill ? 75 : faintEdge ? 62 : 50;
    const newColor = earlierFill ? 81 : 50;
    bare.set([oldColor, oldColor, oldColor, 255], p * 4);
    edited.set([newColor, newColor, newColor, 255], p * 4);
    reel[p] = inReels(x, y) ? 255 : 0;
  }
  const result = frameFromEdit(bare, edited, size, reel);
  assert.ok(result.frame && result.background);
  assert.deepEqual(pixel(result.background.pixels, size.width, 10, 78), [75, 75, 75, 255]);
  assert.deepEqual(pixel(result.background.pixels, size.width, 28, 35), [50, 50, 50, 255]);
  assert.equal(result.frame.coverage.pixels[42 * size.width + 17], 255);
  assert.equal(result.frame.coverage.pixels[42 * size.width + 13], 0);
});

void test('a disconnected repaint stays out of the frame and preserves its earlier fill', () => {
  const size = { width: 400, height: 300 };
  const count = size.width * size.height;
  const bare = new Uint8Array(count * 4);
  const edited = bare.slice();
  const reel = new Uint8Array(count);
  for (let p = 0; p < count; p++) {
    const x = p % size.width, y = Math.floor(p / size.width);
    const corner = x < 120 && y < 120;
    const opening = x >= 170 && x < 320 && y >= 95 && y < 225;
    const frame = x >= 150 && x < 340 && y >= 75 && y < 245 && !opening;
    const before = frame ? 210 : corner ? 80 : 50;
    const after = corner ? 160 : 50;
    bare.set([before, before, before, 255], p * 4);
    edited.set([after, after, after, 255], p * 4);
    reel[p] = opening ? 255 : 0;
  }
  const result = frameFromEdit(bare, edited, size, reel);
  assert.ok(result.frame && result.background);
  assert.equal(result.frame.coverage.pixels[40 * size.width + 40], 0);
  assert.deepEqual(pixel(result.background.pixels, size.width, 40, 40), [80, 80, 80, 255]);
  assert.equal(result.frame.coverage.pixels[120 * size.width + 158], 255);
});

void test('object removal takes a faint connected edge and leaves detached scenery alone', () => {
  const size = { width: 240, height: 180 };
  const count = size.width * size.height;
  const concept = new Uint8Array(count * 4);
  const edit = concept.slice();
  for (let p = 0; p < count; p++) {
    const x = p % size.width, y = Math.floor(p / size.width);
    const body = x >= 80 && x < 160 && y >= 40 && y < 140;
    const faintEdge = x >= 72 && x < 80 && y >= 55 && y < 85;
    const detached = x >= 167 && x < 175 && y >= 55 && y < 125;
    const before = body ? 210 : faintEdge || detached ? 61 : 50;
    concept.set([before, before, before, 255], p * 4);
    edit.set([50, 50, 50, 255], p * 4);
  }
  const result = applyRemoval(concept, size, { bare: concept, foreground: new Uint8Array(count) }, edit);
  assert.equal(result.foreground[68 * size.width + 71], 1);
  assert.equal(result.foreground[95 * size.width + 169], 0);
});

void test('object removal leaves a faint connected strip out when the edit repaints unevenly', () => {
  const size = { width: 240, height: 180 };
  const count = size.width * size.height;
  const concept = new Uint8Array(count * 4);
  const edit = concept.slice();
  for (let p = 0; p < count; p++) {
    const x = p % size.width, y = Math.floor(p / size.width);
    const body = x >= 130 && x < 195 && y >= 38 && y < 142;
    const strip = x >= 118 && x < 130 && y >= 60 && y < 104;
    const before = body ? 210 : strip ? 101 : 90;
    const after = 90 + Math.round(36 * x / (size.width - 1) - 18);
    concept.set([before, before, before, 255], p * 4);
    edit.set([after, after, after, 255], p * 4);
  }
  const result = applyRemoval(concept, size, { bare: concept, foreground: new Uint8Array(count) }, edit);
  assert.equal(result.foreground[80 * size.width + 150], 1);
  assert.equal(result.foreground[80 * size.width + 118], 0);
});

void test('the strip added to the frame takes color from behind the foreground', () => {
  const size = { width: 32, height: 24 };
  const count = size.width * size.height;
  const picture = (pixels: Uint8Array) => ({ ...size, pixels });
  const rgba = (rgb: readonly number[]) => {
    const data = new Uint8Array(count * 4);
    for (let p = 0; p < count; p++) data.set([...rgb, 255], p * 4);
    return data;
  };
  const bare = rgba([110, 70, 40]);
  const concept = rgba([30, 140, 80]);
  const fill = rgba([190, 100, 50]);
  const frame = Uint8Array.from({ length: count }, (_, p) => p % size.width < 11 ? 255 : 0);
  const foreground = new Uint8Array(count).fill(255);
  const mask = Uint8Array.from({ length: count }, (_, p) => p % size.width >= 14 ? 255 : 0);
  const input = assemblyInput(concept, size, {
    frame: { coverage: picture(frame), fill: picture(fill) },
    foreground: picture(foreground),
    background: picture(rgba([45, 60, 65])),
  }, bare, mask);
  assert.ok(input.frame);
  const y = 10;
  assert.deepEqual(pixel(input.frame.fill.pixels, size.width, 10, y), [190, 100, 50, 255]);
  assert.equal(input.frame.coverage.pixels[y * size.width + 12], 255);
  assert.deepEqual(pixel(input.frame.fill.pixels, size.width, 12, y), [110, 70, 40, 255]);
  const layers = splitLayers(input);
  assert.ok(layers.frame);
  assert.deepEqual(pixel(layers.frame, size.width, 12, y), [110, 70, 40, 255]);
  assert.equal(pixel(layers.frame, size.width, 14, y)[3], 0);
  assert.equal(layers.measures.atRest.faults, 0);
});

void test('matching the fill works when a reduced plane is one block wide or high', () => {
  const size = { width: 6, height: 6 };
  const fill = new Uint8Array(size.width * size.height * 4).fill(90);
  const truth = new Uint8Array(fill.length).fill(98);
  const hidden = new Uint8Array(size.width * size.height);
  hidden[14] = 1;
  const matched = matchColors(fill, truth, hidden, size);
  assert.deepEqual([...matched.subarray(14 * 4, 14 * 4 + 4)], [98, 98, 98, 90]);
  assert.deepEqual([...fill.subarray(14 * 4, 14 * 4 + 4)], [90, 90, 90, 90]);
});

void test('matching a separated frame uses the visible rail to color the fill behind an object', () => {
  const size = { width: 144, height: 112 };
  const background = new Uint8Array(size.width * size.height * 4);
  const source = background.slice(), frame = background.slice(), object = background.slice();
  for (let p = 0; p < background.length; p += 4) {
    const x = (p / 4) % size.width, y = Math.floor(p / 4 / size.width);
    const outer = x >= 18 && x < 126 && y >= 10 && y < 98;
    const inner = x >= 34 && x < 110 && y >= 26 && y < 82;
    const rail = outer && !inner;
    const overlaps = x >= 10 && x < 41 && y >= 56 && y < 72;
    background.set([45, 68, 82, 255], p);
    source.set(overlaps ? [20, 190, 65, 255] : rail ? [125, 110, 85, 255] : [45, 68, 82, 255], p);
    if (rail) frame.set([117, 102, 77, 255], p);
    if (overlaps) object.set([20, 190, 65, 255], p);
  }
  const result = assignLayers([source, background, frame, object], size);
  assert.equal(result.found, 'hole');
  assert.ok(result.split.frame);
  assert.deepEqual(pixel(result.split.frame.fill.pixels, size.width, 27, 64), [125, 110, 85, 255]);
});

type Box = readonly [left: number, top: number, right: number, bottom: number];
const small = { width: 240, height: 160 };
const inBox = (x: number, y: number, [left, top, right, bottom]: Box) => x >= left && x < right && y >= top && y < bottom;
const paintBoxes = (ground: number, ...boxes: readonly (readonly [Box, number])[]) => {
  const pixels = new Uint8Array(small.width * small.height * 4).fill(255);
  for (let p = 0; p < pixels.length / 4; p++) {
    const x = p % small.width, y = Math.floor(p / small.width);
    pixels.fill(boxes.findLast(([box]) => inBox(x, y, box))?.[1] ?? ground, p * 4, p * 4 + 3);
  }
  return pixels;
};
const cover = (...boxes: readonly (readonly [Box, number])[]) => ({ ...small, pixels: paintBoxes(0, ...boxes).filter((_, i) => i % 4 === 0) });
const valueAt = ({ pixels }: { pixels: Uint8Array }, x: number, y: number) => pixels[y * small.width + x];

void test('a copy leaves the foreground with its soft edge, and real pieces stay, however dark, thin or faint', () => {
  const copy: Box = [20, 90, 60, 140], beside: Box = [66, 90, 100, 140], dark: Box = [130, 90, 170, 140], thin: Box = [200, 20, 205, 140], faint: Box = [120, 20, 160, 50];
  const concept = paintBoxes(60, [copy, 200], [beside, 180], [dark, 28], [thin, 150], [faint, 120]);
  // Without the foreground, the first object still stands there.
  const bare = paintBoxes(60, [copy, 202]);
  const foreground = cover([[17, 88, 63, 142], 60], [copy, 255], [beside, 255], [dark, 255], [thin, 255], [faint, 90]);
  const kept = dropCopies(concept, small, foreground, bare);
  assert.equal(valueAt(kept, 40, 110), 0);
  assert.equal(valueAt(kept, 18, 110), 0);
  for (const [x, y, value] of [[80, 110, 255], [150, 110, 255], [202, 60, 255], [140, 35, 90]] as const) assert.equal(valueAt(kept, x, y), value, `${x},${y}`);
  // Nothing to leave out gives the same picture.
  const clean = cover([beside, 255], [dark, 255]);
  assert.equal(dropCopies(concept, small, clean, bare), clean);
});

void test('a side counts as filled only by something at its lower part', () => {
  const sides = (...boxes: Box[]) => filledSides(cover(...boxes.map(box => [box, 255] as const)));
  assert.deepEqual(sides([20, 90, 60, 140]), ['left']);
  assert.deepEqual(sides([20, 90, 60, 140], [190, 100, 220, 150]), ['left', 'right']);
  // Scenery above, something in the middle and a scrap of an object.
  assert.deepEqual(sides([20, 10, 60, 70], [90, 90, 150, 150], [190, 100, 198, 112]), []);
});

void test('taking off what a split left behind keeps the edges it has and fills the frame and the scenery apart', () => {
  const frame: Box = [60, 20, 180, 130], object: Box = [40, 90, 90, 140], other: Box = [200, 90, 230, 140];
  const concept = paintBoxes(60, [frame, 200], [object, 20], [other, 120]);
  // The split already took the object's lower part, as well as all of the other one.
  const split: Split = {
    foreground: cover([[198, 88, 232, 142], 70], [other, 255], [[40, 125, 90, 140], 255]),
    background: { ...small, pixels: paintBoxes(60, [object, 20]) },
    // The split's own frame shows the object where it stands in front.
    frame: { coverage: cover([frame, 255]), fill: { ...small, pixels: paintBoxes(60, [frame, 200], [object, 20]) } },
  };
  const edited = paintBoxes(60, [frame, 200], [other, 120]);
  const left = removeLeftover(small, split, concept, edited, 'left');
  assert.deepEqual([valueAt(left.foreground, 60, 120), valueAt(left.foreground, 215, 110), valueAt(left.foreground, 199, 110)], [255, 255, 70]);
  assert.deepEqual(left.frame!.coverage.pixels, split.frame!.coverage.pixels);
  assert.deepEqual(pixel(left.frame!.fill.pixels, small.width, 75, 110), [200, 200, 200, 255]);
  for (const y of [110, 135]) assert.deepEqual(pixel(left.background.pixels, small.width, 50, y), [60, 60, 60, 255]);
  const layers = splitLayers({ concept: { ...small, pixels: concept }, ...left, reelMask: cover([[90, 45, 150, 100], 255]) });
  assert.equal(layers.measures.atRest.faults, 0);
  // Without a separate frame, all of it is background.
  const whole = { foreground: split.foreground, background: split.background };
  assert.deepEqual(pixel(removeLeftover(small, whole, concept, edited, 'left').background.pixels, small.width, 75, 110), [200, 200, 200, 255]);
  assert.equal(removeLeftover(small, split, concept, concept, 'left'), split);
});

void test('a thin, a faint and a translucent piece stay, and only the opaque copy they touch goes', () => {
  const copy: Box = [20, 40, 60, 120], line: Box = [100, 20, 101, 140], faint: Box = [120, 60, 160, 130], veil: Box = [60, 60, 90, 110];
  const concept = paintBoxes(60, [copy, 200], [line, 130], [faint, 71], [veil, 100]);
  const kept = dropCopies(concept, small, cover([copy, 255], [line, 255], [faint, 255], [veil, 80]), paintBoxes(60, [copy, 203]));
  for (const [x, y, value] of [[40, 80, 0], [100, 80, 255], [140, 90, 255], [80, 80, 80]] as const) assert.equal(valueAt(kept, x, y), value, `${x},${y}`);
});

for (const separate of [true, false]) for (const gap of [0, 3]) {
  void test(`a removal ${gap} pixels from an earlier one leaves its fill clean, frame ${separate ? 'separated' : 'left too'}`, () => {
    const frame: Box = [30, 20, 210, 100], first: Box = [70, 70, 115 - gap, 130], second: Box = [115, 70, 160, 130];
    const concept = paintBoxes(60, [frame, 200], [first, 20], [second, 120]);
    const split: Split = { foreground: cover(), background: { ...small, pixels: paintBoxes(60, ...separate ? [] : [[frame, 200] as const], [first, 20], [second, 120]) },
      ...(separate && { frame: { coverage: cover([frame, 255]), fill: { ...small, pixels: concept } } }) };
    const one = removeLeftover(small, split, concept, paintBoxes(60, [frame, 200], [second, 120]), 'left');
    const both = removeLeftover(small, one, concept, paintBoxes(60, [frame, 200], [first, 20]), 'right');
    for (let x = 60; x < 170; x++) {
      assert.deepEqual(pixel((both.frame?.fill ?? both.background).pixels, small.width, x, 85), [200, 200, 200, 255], `frame at ${x}`);
      assert.deepEqual(pixel(both.background.pixels, small.width, x, 120), [60, 60, 60, 255], `ground at ${x}`);
    }
  });
}

void test('a removal takes what changed on its own side, and nothing that stayed the same', () => {
  const object: Box = [20, 60, 60, 140], other: Box = [180, 80, 230, 140];
  const concept = paintBoxes(60, [object, 200], [other, 120]);
  const split: Split = { foreground: cover(), background: { ...small, pixels: concept } };
  // The edit took both.
  const left = removeLeftover(small, split, concept, paintBoxes(60), 'left');
  assert.equal(valueAt(left.foreground, 40, 100), 255);
  assert.equal(valueAt(left.foreground, 200, 110), 0);
  assert.deepEqual(pixel(left.background.pixels, small.width, 200, 110), [120, 120, 120, 255]);
  // Its fill still covers the soft edge, but the Foreground ends with the object.
  for (let x = 62; x < 80; x++) assert.equal(valueAt(left.foreground, x, 100), 0, String(x));
  // An edit that changed only the other side took nothing it was asked for.
  assert.equal(removeLeftover(small, split, concept, paintBoxes(60, [object, 200]), 'left'), split);
});

void test('symbols right beside a removed object are not covered', () => {
  const frame: Box = [30, 20, 210, 130], opening: Box = [56, 40, 190, 110], object: Box = [6, 56, 55, 150];
  const concept = paintBoxes(60, [frame, 200], [opening, 40], [object, 120]), edited = paintBoxes(60, [frame, 200], [opening, 40]);
  const split: Split = { foreground: cover(), background: { ...small, pixels: paintBoxes(60, [object, 120]) },
    frame: { coverage: { ...small, pixels: cover([frame, 255], [opening, 0]).pixels }, fill: { ...small, pixels: concept } } };
  const cleaned = removeLeftover(small, split, concept, edited, 'left');
  const layers = splitLayers(assemblyInput(concept, small, cleaned, edited, cover([opening, 255]).pixels));
  for (let y = 62; y < 108; y++) for (let x = 57; x < 70; x++) assert.equal(pixel(layers.foreground, small.width, x, y)[3], 0, `${x},${y}`);
  assert.equal(layers.measures.atRest.faults, 0);
});

void test('a small named object is taken off, and the uneven colors of an edit are not', () => {
  const size = { width: 576, height: 336 };
  const paint = (at: (x: number, y: number) => number) => Uint8Array.from({ length: size.width * size.height * 4 }, (_, i) =>
    i % 4 === 3 ? 255 : at((i >> 2) % size.width, Math.floor((i >> 2) / size.width)));
  const inside = (x: number, y: number) => x >= 60 && x < 95 && y >= 250 && y < 285;
  const concept = paint((x, y) => inside(x, y) ? 180 : 60);
  const split: Split = { foreground: { ...size, pixels: new Uint8Array(size.width * size.height) }, background: { ...size, pixels: concept } };
  const at = ({ pixels }: { pixels: Uint8Array }, x: number, y: number) => pixels[y * size.width + x];
  assert.equal(at(removeLeftover(size, split, concept, paint(() => 60), 'left').foreground, 75, 265), 255);
  // Grain, and a few blotches smaller than any object.
  const noisy = paint((x, y) => (inside(x, y) ? 180 : 60) + (x * 7 + y * 13) % 9 - 4 + ((x - 40) ** 2 + (y - 60) ** 2 < 64 || (x - 150) ** 2 + (y - 200) ** 2 < 64 ? 40 : 0));
  assert.equal(removeLeftover(size, split, concept, noisy, 'left'), split);
});

void test('behind the frame, nothing of a removed object stays', () => {
  const frame: Box = [60, 20, 180, 130], object: Box = [40, 90, 72, 140];
  const concept = paintBoxes(60, [frame, 200], [object, 20]);
  const split: Split = { foreground: cover(), background: { ...small, pixels: paintBoxes(60, [object, 20]) },
    frame: { coverage: cover([frame, 255]), fill: { ...small, pixels: concept } } };
  const { background } = removeLeftover(small, split, concept, paintBoxes(60, [frame, 200]), 'left');
  for (let y = 84; y < 146; y += 6) for (let x = 36; x < 80; x += 3) assert.ok(Math.abs(pixel(background.pixels, small.width, x, y)[0]! - 60) <= 4, `${x},${y}`);
});

void test('an outer edge of the frame that an object covered joins the Frame, and the scenery beside it does not', () => {
  const frame: Box = [60, 20, 180, 130], opening: Box = [90, 45, 150, 105], object: Box = [40, 80, 64, 140];
  const concept = paintBoxes(60, [frame, 200], [opening, 40], [object, 20]), edited = paintBoxes(60, [frame, 200], [opening, 40]);
  const split: Split = { foreground: cover(), background: { ...small, pixels: paintBoxes(60, [object, 20]) },
    frame: { coverage: cover([frame, 255], [opening, 0], [object, 0]), fill: { ...small, pixels: concept } } };
  const { background, frame: whole } = removeLeftover(small, split, concept, edited, 'left');
  for (let y = 86; y < 126; y += 4) {
    assert.deepEqual([valueAt(whole!.coverage, 61, y), valueAt(whole!.coverage, 55, y)], [255, 0], String(y));
    assert.equal(pixel(whole!.fill.pixels, small.width, 61, y)[0], 200);
    assert.ok(Math.abs(pixel(background.pixels, small.width, 61, y)[0]! - 60) <= 4, String(y));
  }
  // The opening has the frame around it, but it is no outer edge.
  assert.equal(valueAt(whole!.coverage, 94, 90), 0);
});

void test('scenery inside the opening joins the background, and what hangs in front of the reels stays', () => {
  const opening: Box = [60, 20, 180, 130], hill: Box = [100, 60, 140, 72], leaf: Box = [90, 14, 98, 40], tip: Box = [90, 42, 98, 50], beside: Box = [64, 100, 78, 125];
  const concept = paintBoxes(60, [hill, 90], [leaf, 150], [tip, 150], [beside, 200]);
  const split: Split = { foreground: cover([hill, 255], [leaf, 255], [tip, 255], [beside, 255]), background: { ...small, pixels: paintBoxes(60) } };
  const cleared = clearOpening(split, concept, small, cover([opening, 255]).pixels);
  for (const [x, y, value] of [[120, 66, 0], [94, 30, 255], [94, 46, 255], [70, 110, 255]] as const) assert.equal(valueAt(cleared.foreground, x, y), value, `${x},${y}`);
  assert.deepEqual(pixel(cleared.background.pixels, small.width, 120, 66), [90, 90, 90, 255]);
  assert.equal(clearOpening({ ...split, foreground: cover([leaf, 255]) }, concept, small, cover([opening, 255]).pixels).background, split.background);
});

void test('a named object, and what hangs over the edge of the opening, never join the background', () => {
  const opening: Box = [40, 20, 200, 140], reel = cover([opening, 255]).pixels;
  const cleared = (foreground: Picture, concept: Uint8Array, before?: Uint8Array) =>
    clearOpening({ foreground, background: { ...small, pixels: paintBoxes(60) } }, concept, small, reel, before && { before, after: paintBoxes(60) }).foreground;
  // It fills the left side, although its middle is farther in.
  const object: Box = [54, 90, 102, 130];
  assert.equal(valueAt(cleared(cover([object, 255]), paintBoxes(60, [object, 200])), 80, 110), 255);
  // A removal took this one off, so the picture before it still shows it.
  const high: Box = [90, 40, 130, 70], painted = paintBoxes(60, [high, 200]);
  assert.equal(valueAt(cleared(cover([high, 255]), painted, painted), 110, 55), 255);
  assert.equal(valueAt(cleared(cover([high, 255]), painted, paintBoxes(60)), 110, 55), 0);
  // The split had most of this one already, and a removal took the rest.
  const most: Box = [90, 40, 120, 70];
  assert.equal(valueAt(cleared(cover([high, 255]), painted, paintBoxes(60, [high, 200], [most, 60])), 100, 55), 255);
  // Two parts fill the side together.
  const parts: readonly Box[] = [[50, 90, 60, 100], [50, 110, 60, 120]];
  assert.equal(valueAt(cleared(cover(...parts.map(box => [box, 255] as const)), paintBoxes(60, ...parts.map(box => [box, 200] as const))), 55, 95), 255);
  // Its chain is less than a hundredth of it.
  const pendant: Box = [90, 40, 152, 99], chain: Box = [120, 14, 122, 40];
  assert.equal(valueAt(cleared(cover([pendant, 255], [chain, 255]), paintBoxes(60, [pendant, 200], [chain, 200])), 110, 70), 255);
});

void test('scenery in an opening that the frame covers still joins the background after an object was taken off', async () => {
  const opening: Box = [60, 20, 180, 130], hill: Box = [100, 60, 140, 72], object: Box = [8, 90, 36, 140];
  const at = (...boxes: Parameters<typeof paintBoxes>[1][]) => paintBoxes(40, [opening, 85], ...boxes);
  const concept = at([hill, 180], [object, 200]), panel = cover([opening, 255]);
  const split: Split = { foreground: cover([hill, 255], [object, 255]), background: { ...small, pixels: paintBoxes(40) },
    frame: { coverage: panel, fill: { ...small, pixels: at() } } };
  const reel = { ...small, pixels: panel.pixels.reduce((rgba, value, i) => { rgba.fill(value, i * 4, i * 4 + 4); return rgba; }, new Uint8Array(panel.pixels.length * 4)) };
  const { split: cleared } = await applyStage({ bare: at(), before: at([object, 200]), split }, { stage: 'reels' }, concept, small, [reel]);
  assert.deepEqual([valueAt(cleared.foreground, 120, 66), valueAt(cleared.foreground, 20, 110)], [0, 255]);
});

void test('symbols seen through a hole in a removed object are not covered', () => {
  const frame: Box = [16, 20, 224, 140], opening: Box = [36, 40, 204, 120], object: Box = [20, 65, 90, 135], hole: Box = [38, 82, 72, 118], dent: Box = [76, 100, 80, 104];
  const plain = paintBoxes(60, [frame, 200], [opening, 40]);
  const concept = paintBoxes(60, [frame, 200], [opening, 40], [object, 120], [hole, 40], [dent, 40]);
  const split: Split = { foreground: cover(), background: { ...small, pixels: concept },
    frame: { coverage: { ...small, pixels: cover([frame, 255], [opening, 0]).pixels }, fill: { ...small, pixels: concept } } };
  const cleaned = removeLeftover(small, split, concept, plain, 'left');
  for (let y = 86; y < 114; y += 3) for (let x = 42; x < 68; x += 3) assert.equal(valueAt(cleaned.foreground, x, y), 0, `${x},${y}`);
  // A spot of the object that has the color behind it is no hole.
  for (const [x, y] of [[78, 102], [28, 100], [80, 90], [55, 74]] as const) assert.equal(valueAt(cleaned.foreground, x, y), 255, `${x},${y}`);
  // A gap in the frame's ornament is not its opening, also when the frame is open below.
  const broken = cover([frame, 255], [opening, 0], [[100, 119, 140, 140], 0], [[210, 30, 214, 34], 0]);
  const open = removeLeftover(small, { ...split, frame: { ...split.frame!, coverage: broken } }, concept, plain, 'left');
  assert.equal(valueAt(open.foreground, 55, 100), 0);
});

void test('a hole close to the side stays open too when no frame is known', () => {
  const size = { width: 576, height: 336 };
  const paint = (...boxes: readonly (readonly [Box, number])[]) => Uint8Array.from({ length: size.width * size.height * 4 }, (_, i) =>
    i % 4 === 3 ? 255 : boxes.findLast(([box]) => inBox((i >> 2) % size.width, Math.floor((i >> 2) / size.width), box))?.[1] ?? 60);
  const concept = paint([[32, 160, 120, 265], 180], [[65, 190, 84, 240], 60]);
  const split: Split = { foreground: { ...size, pixels: new Uint8Array(size.width * size.height) }, background: { ...size, pixels: concept } };
  assert.equal(removeLeftover(size, split, concept, paint(), 'left').foreground.pixels[210 * size.width + 73], 0);
});

void test('a thin piece stays when it is lighter than the picture behind it in one half and darker in the other', () => {
  const upper: Box = [100, 20, 101, 80], lower: Box = [100, 80, 101, 140];
  const kept = dropCopies(paintBoxes(60, [upper, 90], [lower, 30]), small, cover([upper, 255], [lower, 255]), paintBoxes(60));
  assert.deepEqual([valueAt(kept, 100, 50), valueAt(kept, 100, 110)], [255, 255]);
});

void test('a removal is judged by the size of its own object, whatever else the edit changed', () => {
  const size = { width: 576, height: 336 };
  const paint = (...boxes: readonly (readonly [Box, number])[]) => Uint8Array.from({ length: size.width * size.height * 4 }, (_, i) =>
    i % 4 === 3 ? 255 : boxes.findLast(([box]) => inBox((i >> 2) % size.width, Math.floor((i >> 2) / size.width), box))?.[1] ?? 60);
  const object: Box = [60, 250, 95, 285], second: Box = [140, 250, 175, 285], high: Box = [60, 40, 100, 80], across: Box = [350, 100, 550, 300];
  const concept = paint([object, 180], [second, 180], [high, 120], [across, 120]);
  const split: Split = { foreground: { ...size, pixels: new Uint8Array(size.width * size.height) }, background: { ...size, pixels: concept } };
  const { foreground } = removeLeftover(size, split, concept, paint(), 'left');
  const at = (x: number, y: number) => foreground.pixels[y * size.width + x];
  // Both of a pair go, and neither the repaint above them nor the other side.
  assert.deepEqual([at(75, 265), at(155, 265), at(80, 60), at(450, 200)], [255, 255, 0, 0]);
  // One that reaches only a little into the side counts as a whole.
  const inner = paint([[165, 240, 205, 280], 180], [[50, 240, 95, 285], 180]);
  const both = removeLeftover(size, { ...split, background: { ...size, pixels: inner } }, inner, paint(), 'left').foreground;
  assert.deepEqual([both.pixels[260 * size.width + 190], both.pixels[260 * size.width + 70]], [255, 255]);
  // A speck below an object that hangs higher up is not the object.
  const hung = paint([[65, 69, 140, 145], 180], [[25, 250, 39, 264], 180]);
  assert.equal(removeLeftover(size, { ...split, background: { ...size, pixels: hung } }, hung, paint(), 'left').foreground.pixels[100 * size.width + 100], 255);
});

void test('where an object was taken off, the background shows no outline of the frame', () => {
  const frame: Box = [60, 20, 180, 130], opening: Box = [90, 45, 150, 105], object: Box = [40, 80, 72, 140];
  const concept = paintBoxes(60, [frame, 200], [opening, 40], [object, 20]), edited = paintBoxes(60, [frame, 200], [opening, 40]);
  // The split's own frame has a soft edge.
  const coverage = Uint8Array.from(cover([frame, 255], [opening, 0]).pixels, (value, i) => [60, 179].includes(i % small.width) ? value * .5 : value);
  const split: Split = { foreground: cover(), background: { ...small, pixels: paintBoxes(60, [object, 20]) },
    frame: { coverage: { ...small, pixels: coverage }, fill: { ...small, pixels: concept } } };
  const cleaned = removeLeftover(small, split, concept, edited, 'left');
  for (let y = 84; y < 126; y += 3) for (let x = 50; x < 80; x++)
    assert.ok(Math.abs(pixel(cleaned.background.pixels, small.width, x, y)[0]! - 60) <= 4, `background ${x},${y}`);
});

void test('a mask grows and shrinks by whole circles, also at the edge of the picture', () => {
  const area = { width: 23, height: 17 }, places = Array.from({ length: area.width * area.height }, (_, i) => [i % area.width, Math.floor(i / area.width)] as const);
  const boxes: [string, (x: number, y: number) => boolean][] = [
    ['inside', (x, y) => x > 5 && x < 16 && y > 4 && y < 13], ['in a corner', (x, y) => x > 12 && y < 9],
    ['two parts', (x, y) => (x < 7 && y < 7) || (x > 15 && y > 9)], ['nothing', () => false], ['everything', () => true],
  ];
  for (const [name, set] of boxes) for (const radius of [1, 3]) {
    const mask = Uint8Array.from(places, ([x, y]) => set(x, y) ? 1 : 0);
    const reaches = (value: number) => places.map(([x, y]) => places.some(([a, b], i) => mask[i] === value && Math.hypot(a - x, b - y) <= radius) ? 1 : 0);
    assert.deepEqual([...grow(mask, area, radius)], reaches(1), `${name} grown by ${radius}`);
    assert.deepEqual([...shrink(mask, area, radius)], reaches(0).map(value => 1 - value), `${name} shrunk by ${radius}`);
  }
});
