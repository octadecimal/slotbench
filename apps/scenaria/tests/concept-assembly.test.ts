import assert from 'node:assert/strict';
import test from 'node:test';
import { applyRemoval, assemblyInput, assignLayers, frameFromEdit, grow, matchColors, shrink } from '../../../libs/scenaria/concept-layers/assembly.ts';
import { splitLayers } from '../../../libs/scenaria/concept-layers/index.ts';

const pixel = (rgba: Uint8Array, width: number, x: number, y: number) =>
  [...rgba.subarray((y * width + x) * 4, (y * width + x + 1) * 4)];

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
