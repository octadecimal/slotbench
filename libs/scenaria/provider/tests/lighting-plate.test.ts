import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import type { Region } from '../../contracts/index.ts';
import { prepareUploadedLayer } from './upload.ts';
import { boundaryGuide, boundaryPlate } from '../boundary-plate.ts';
import { lightingGuide } from '../lighting-plate.ts';
import { lighting } from '../masks.ts';

test('a detached mask fleck casts no contact shadow and does not move the base shadow', async () => {
  const size = { width: 80, height: 64 };
  const clean = new Uint8Array(size.width * size.height);
  for (let y = 12; y < 44; y++) clean.fill(255, y * size.width + 9, y * size.width + 63);
  const marked = clean.slice();
  for (let y = 53; y < 58; y++) marked.fill(255, y * size.width + 53, y * size.width + 56);
  const before = await lighting(clean, size);
  const after = await lighting(marked, size);
  assert.ok(after.shadow[4 * (45 * size.width + 36) + 3]! > 0);
  assert.deepEqual(after.shadow, before.shadow);
});

test('a fully translucent cutout gives off glow without casting a contact shadow', async () => {
  const size = { width: 24, height: 24 };
  for (const coverage of [1, 127]) {
    const alpha = new Uint8Array(size.width * size.height).fill(coverage);
    const { shadow, glow } = await lighting(alpha, size);
    assert.equal(shadow.some((value, i) => i % 4 === 3 && value > 0), false, `Contact shadow at alpha ${coverage}`);
    assert.ok(glow[3]! > 0, `Missing glow at alpha ${coverage}`);
  }
});

const dimensions = { width: 576, height: 336 };
const { width, height } = dimensions;
const regions = [
  { x: 182, y: 38, width: 212, height: 261 },
  { x: 0, y: 126, width: 145, height: 190 },
  { x: 455, y: 164, width: 88, height: 149 },
];
const offset = (x: number, y: number) => 4 * (y * width + x);
function surface() {
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const light = 30 + 40 * x / width + 14 * y / height;
      const molding = [264, 269, 273].includes(y) ? -18 : [266, 271, 292].includes(y) ? 10 : 0;
      const level = light + molding + (y >= 297 ? 34 : 0);
      pixels.set([level * 0.7, level, level + 27, 255], offset(x, y));
    }
  }
  return pixels;
}

function prepare(source: Uint8Array, boxes: Region[] = regions) {
  return prepareUploadedLayer({ requestId: 'fill', seed: 37, workflow: { id: 'flux-plate', version: 'v6' },
    operation: { kind: 'inpaint', sourceId: 'source', dimensions, regions: boxes, prompt: 'Empty room' } },
  'test', async () => ({ source }), new AbortController().signal);
}

test('a side crop reaching the canvas edge keeps the baseboard and the floor under uneven lighting', async () => {
  const truth = surface();
  const source = truth.slice();
  for (const r of regions) {
    for (let y = r.y; y < r.y + r.height; y++) source.fill(218, offset(r.x, y), offset(r.x + r.width, y));
  }
  for (let i = 3; i < source.length; i += 4) source[i] = 255;
  async function echo() {
    const job = await prepare(source);
    const sample = await sharp(job.upload.bytes).raw().toBuffer();
    for (let i = 3; i < sample.length; i += 4) sample[i] = 255;
    return (await job.finish(sample)).result.rgba;
  }
  const current = await echo();
  const proof = process.env.SCENARIA_PLATE_PROOF;
  if (proof) {
    for (const [name, data] of Object.entries({ truth, source, current })) {
      await sharp(data, { raw: { ...dimensions, channels: 4 } }).png().toFile(join(proof, name + '.png'));
    }
  }
  for (const r of regions) {
    let contrast = 0, peak = 0;
    for (let x = r.x; x < r.x + r.width; x++) {
      contrast += current[offset(x, 263) + 1]! - current[offset(x, 264) + 1]!;
      for (let y = 250; y < 305; y++) {
        const i = offset(x, y) + 1;
        const step = current[i]! - current[i - width * 4]!;
        peak = Math.max(peak, Math.abs(step - (truth[i]! - truth[i - width * 4]!)));
      }
    }
    assert.ok(contrast / r.width > 16 && peak < 5, JSON.stringify({ r, contrast: contrast / r.width, peak }));
  }
});

test('overlapping removals keep exact exterior, hide all source RGB and preserve sampler holes', async () => {
  const boxes = [...regions, { x: 121, y: 143, width: 101, height: 94 }];
  const source = surface();
  const other = source.slice();
  const hidden = new Uint8Array(width * height);
  for (const r of boxes) {
    for (let y = r.y; y < r.y + r.height; y++) {
      hidden.fill(1, y * width + r.x, y * width + r.x + r.width);
      for (let x = r.x; x < r.x + r.width; x++) other.set([250, 14, 110, 255], offset(x, y));
    }
  }
  const job = await prepare(source, boxes);
  assert.deepEqual(job.upload.bytes, (await prepare(other, boxes.toReversed())).upload.bytes);
  assert.deepEqual(job.upload.bytes, (await prepare(other, [...boxes, regions[2]!])).upload.bytes);
  const guide = await sharp(job.upload.bytes).raw().toBuffer();
  const sample = new Uint8Array(source.length).fill(255);
  sample[offset(134, 194) + 3] = 0;
  const { result, provenance } = await job.finish(sample);
  assert.equal(provenance.processing, 'plate-v8');
  assert.equal(result.rgba[offset(134, 194) + 3], 0);
  for (let i = 0; i < hidden.length; i++) {
    assert.equal(guide[i * 4 + 3], hidden[i] ? 0 : 255);
    if (hidden[i]) continue;
    for (let k = i * 4; k < i * 4 + 4; k++) assert.equal(result.rgba[k], source[k]);
  }
});

test('parallel lines cannot pull a narrow donor into the interior', async () => {
  const source = surface();
  const boxes = [regions[0]!, { ...regions[1]!, width: 180 }];
  for (let y = 0; y < height; y++) source.fill(255, offset(180, y), offset(182, y));
  assert.deepEqual((await prepare(source, boxes)).upload.bytes, (await prepare(source, boxes.toReversed())).upload.bytes);
});

const wall = { width: 1152, height: 256 };
const at = (x: number, y: number) => 4 * (y * wall.width + x);
function paintedWall(boxes: Region[], shade: (x: number, y: number) => number) {
  const pixels = new Uint8Array(wall.width * wall.height * 4);
  for (let y = 0; y < wall.height; y++) {
    for (let x = 0; x < wall.width; x++) {
      const value = shade(x, y);
      pixels.set([value, value, value, 255], at(x, y));
    }
  }
  const input = lightingGuide(pixels, wall, boxes);
  const echo = Uint8Array.from(input.guide, (v, i) => i % 4 === 3 ? 255 : v);
  return { pixels, input, output: boundaryPlate(input, echo, wall, boxes) };
}

function shelves(boxes: Region[], period = 32) {
  return paintedWall(boxes, (x, y) => x < wall.width / 2 && y % period < period / 2 ? 160 : 100);
}

const gap = { x: 800, y: 32, width: 150, height: 192 };
for (const [width, ornament] of [[145, 14], [145, 28], [290, 56]] as const) {
  test(`a ${ornament}-pixel ornament cannot project across a ${width}-pixel canvas-edge removal`, () => {
    const boxes = [{ ...gap, x: 0, width }];
    const { input, pixels, output } = paintedWall(boxes,
      (x, y) => x >= width && x < width + ornament && y % 32 < 16 ? 160 : 100);
    const old = boundaryGuide(pixels, wall, boxes);
    assert.equal(input.guide[at(4, 132)], old.guide[at(4, 132)]);
    assert.deepEqual(input.guide, old.guide);
    assert.deepEqual(output.uncertainRegions, [0]);
  });
}

test('a neighboring removal interrupts the evidence for a right edge fill', () => {
  const x = wall.width - 145;
  // The last pixel of the required 37-pixel span is already masked.
  const boxes = [{ ...gap, x, width: 145 }, { ...gap, x: x - 56, width: 20 }];
  const { input, pixels, output } = paintedWall(boxes, (_, y) => y % 32 < 16 ? 160 : 100);
  const old = boundaryGuide(pixels, wall, boxes);
  for (let y = gap.y; y < gap.y + gap.height; y++) {
    assert.equal(input.guide[at(x + 80, y)], old.guide[at(x + 80, y)]);
  }
  assert.ok(output.uncertainRegions.includes(0));
});

test('supported horizontal slats do not extend a rejected vertical molding', () => {
  const boxes = [{ ...gap, x: 160 }];
  const { input, output } = paintedWall(boxes, (x, y) => 80 + (y % 16 < 8 ? 40 : 0) + (x === 230 ? 60 : 0));
  for (const data of [input.guide, output.pixels]) {
    const value = data[at(230, 132)]!;
    assert.ok(Math.abs(value - data[at(229, 132)]!) <= 2, String(value));
    assert.ok(value - data[at(230, 140)]! >= 38);
  }
  assert.deepEqual(output.uncertainRegions, []);
});

for (const kind of ['stray row', 'thin molding']) {
  test('a single ' + kind + ' does not trigger a conflict warning', () => {
    const { output } = paintedWall([gap], (x, y) =>
      (kind === 'stray row' ? x < gap.x && y === 120 : y >= 120 && y < 123) ? 160 : 100);
    assert.deepEqual(output.uncertainRegions, []);
  });
}

test('a shelf on the left cannot imprint a plain wall on the right', () => {
  const { pixels, input, output } = shelves([gap]);
  assert.equal(input.guide[at(875, 132)], 100);
  assert.deepEqual(input.guide, boundaryGuide(pixels, wall, [gap]).guide);
  assert.deepEqual(output.uncertainRegions, [0]);
  assert.deepEqual(output.repairedRegions, []);
});

test('local shelf support survives a plain majority, conflicting ends keep the local guide and warn', () => {
  const boxes = [{ ...gap, x: 160 }, { ...gap, x: 500 }];
  const { pixels, input, output } = shelves(boxes);
  const old = boundaryGuide(pixels, wall, boxes);
  for (let y = 64; y < 192; y++) {
    assert.ok(Math.abs(output.pixels[at(230, y)]! - pixels[at(230, y)]!) <= 2);
    assert.equal(input.guide[at(580, y)], old.guide[at(580, y)]);
  }
  assert.deepEqual(output.uncertainRegions, [1]);
});

test('an edge slat echo needs neither a repair nor a warning when locally supported', () => {
  const { output, pixels } = shelves([{ ...gap, x: 0 }], 4);
  assert.deepEqual(output.uncertainRegions, []);
  assert.deepEqual(output.repairedRegions, []);
  for (let y = 64; y < 192; y++) assert.ok(Math.abs(output.pixels[at(4, y)]! - pixels[at(4, y)]!) <= 2);
});

test('a two-pixel donor at a separate gap leaves the supported shelf alone', () => {
  const boxes = [{ ...gap, x: 0 }, gap, { ...gap, x: 952 }];
  const { output, pixels } = shelves(boxes);
  assert.deepEqual(output.uncertainRegions, [1, 2]);
  assert.ok(Math.abs(output.pixels[at(40, 132)]! - pixels[at(40, 132)]!) <= 2);
});

test('opposed strips near the canvas edge cannot drive a continuation', () => {
  const boxes = [{ ...gap, x: 0, width: wall.width / 2 - 8 }];
  const { input, output, pixels } = shelves(boxes);
  assert.deepEqual(input.guide, boundaryGuide(pixels, wall, boxes).guide);
  assert.deepEqual(output.uncertainRegions, [0]);
});

test('vertical slats also need local evidence, independent of region order', () => {
  const boxes = [{ ...gap, x: 160 }, gap];
  const { pixels } = shelves(boxes);
  const rotated = new Uint8Array(pixels.length);
  for (let y = 0; y < wall.height; y++) {
    for (let x = 0; x < wall.width; x++) {
      rotated.set(pixels.subarray(at(x, y), at(x, y) + 4), 4 * (x * wall.height + y));
    }
  }
  const size = { width: wall.height, height: wall.width };
  const regions = boxes.map(({ x, y, width, height }) => ({ x: y, y: x, width: height, height: width }));
  const input = lightingGuide(rotated, size, regions);
  assert.deepEqual(input.guide, lightingGuide(rotated, size, regions.toReversed()).guide);
  const echo = Uint8Array.from(input.guide, (v, i) => i % 4 === 3 ? 255 : v);
  const result = boundaryPlate(input, echo, size, regions);
  assert.deepEqual(result.uncertainRegions, [1]);
  assert.deepEqual(result.pixels, rotated);
});
