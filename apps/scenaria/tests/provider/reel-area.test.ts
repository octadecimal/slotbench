import assert from 'node:assert/strict';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { creativeWorker } from '../../worker/creative.ts';
import { runOperation } from '../../worker/index.ts';
import { openDatabase } from '../../../../libs/scenaria/persistence/src/index.ts';
import {
  chooseKeyColor, createComfyProvider, findReelArea, keyColors, ProviderError, reelAreaLimits, ReelAreaRefused,
  selectLayerWorkflow,
} from '../../../../libs/scenaria/provider/index.ts';
import { endpoint } from '../../../../libs/scenaria/provider/tests/endpoint.ts';
import { promiseOf } from '../../../../libs/scenaria/testing/async.ts';

const size = { width: 576, height: 336 };
const { width, height } = size;
const checkpoint = 'flux1-dev-fp8.safetensors';
const unet = 'flux1-dev-kontext_fp8_scaled.safetensors';
const workflow = { id: 'flux-reel-area', version: 'v1' };
const operation = { kind: 'reelArea', sourceId: 'bare', dimensions: size } as const;
const signal = new AbortController().signal;
const green = keyColors[0];

type Shape = (x: number, y: number) => boolean;
const box = (left: number, top: number, right: number, bottom: number): Shape =>
  (x, y) => x >= left && x < right && y >= top && y < bottom;
const disc = (cx: number, cy: number, rx: number, ry = rx): Shape =>
  (x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
const either = (...shapes: Shape[]): Shape => (x, y) => shapes.some(shape => shape(x, y));
const without = (shape: Shape, ...cuts: Shape[]): Shape => (x, y) => shape(x, y) && !either(...cuts)(x, y);

// An arched top over a rectangle, with a quarter round bitten out of each lower corner and a scalloped sill.
const ornate = without(either(box(120, 110, 456, 270), disc(288, 110, 168, 66)),
  disc(120, 270, 28), disc(456, 270, 28), disc(220, 270, 14), disc(288, 270, 14), disc(356, 270, 14));

// A shaded scene with a wooden board where the frame stands.
const scene = Buffer.alloc(width * height * 4, 255);
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    const shade = 40 + (x * 3 + y * 7) % 130;
    scene[i] = shade + 25;
    scene[i + 1] = shade + 10;
    scene[i + 2] = shade;
  }
}

/** Paint a shape as Kontext does: flat, or as a tint that keeps the light. Its edge is antialiased. */
function paint(shape: Shape, color = [0, 255, 0], { tint = false, over = scene } = {}) {
  const painted = Buffer.from(over);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let covered = 0;
      for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) {
        if (shape(x + (sx + 0.5) / 4, y + (sy + 0.5) / 4)) covered++;
      }
      if (!covered) continue;
      const i = (y * width + x) * 4;
      const light = tint ? 0.45 + over[i]! / 300 : 1;
      for (let c = 0; c < 3; c++) {
        const key = Math.min(255, color[c]! * light);
        painted[i + c] = Math.round(over[i + c]! + (key - over[i + c]!) * covered / 16);
      }
    }
  }
  return painted;
}

/** The scene with the shape's opening already in it, as a picture with a frame shows one. */
const opening = (shape: Shape, over = scene) => paint(shape, [20, 20, 20], { over });
const check = (shape: Shape, over = opening(shape), color = [0, 255, 0]) =>
  findReelArea(over, paint(shape, color, { over }), size, green);

/** How far, in pixels, the mask's edge strays from the painted shape's edge, both ways. */
function edgeDistance(mask: Uint8Array, shape: Shape) {
  const edge = (inside: (x: number, y: number) => boolean) => {
    const points: [number, number][] = [];
    for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
      if (inside(x, y) && !(inside(x - 1, y) && inside(x + 1, y) && inside(x, y - 1) && inside(x, y + 1))) {
        points.push([x, y]);
      }
    }
    return points;
  };
  const found = edge((x, y) => mask[y * width + x]! >= 128);
  const truth = edge((x, y) => shape(x + 0.5, y + 0.5));
  const farthest = (from: [number, number][], to: [number, number][]) => Math.max(...from.map(([x, y]) =>
    Math.sqrt(to.reduce((least, [u, v]) => Math.min(least, (x - u) ** 2 + (y - v) ** 2), Infinity))));
  return Math.max(farthest(found, truth), farthest(truth, found));
}

/** The picture and its painting, as `findReelArea` takes them. */
const pair = (over: typeof scene, shape: Shape, color = [0, 255, 0]) => [over, paint(shape, color, { over })] as const;

function found(shape: Shape, over = opening(shape), options = {}) {
  const area = findReelArea(over, paint(shape, [0, 255, 0], { over, ...options }), size, green);
  assert.ok(area.mask, area.mask ? '' : area.message);
  return area.mask;
}

void test('the mask follows an arched top and ornate corners within 2 px, flat or tinted', () => {
  for (const tint of [false, true]) {
    const mask = found(ornate, opening(ornate), { tint });
    assert.ok(edgeDistance(mask, ornate) <= 2);
    assert.equal(mask[190 * width + 288], 255);
    assert.equal(mask[0], 0);
  }
});

void test('the edge is soft by at most 2 px', () => {
  const mask = found(box(120, 80, 456, 260));
  const row = Array.from(mask.subarray(170 * width + 116, 170 * width + 125));
  assert.deepEqual(row, [0, 0, 0, 85, 170, 255, 255, 255, 255]);
});

void test('holes are filled, and specks and thin leaks are removed', () => {
  // A moon the paint missed, a thread of paint across the frame and a speck beyond it.
  const shape = either(without(ornate, disc(288, 170, 30)), box(40, 180, 130, 183), disc(30, 30, 3));
  const mask = found(shape, opening(ornate));
  assert.equal(mask[170 * width + 288], 255);
  assert.equal(mask[181 * width + 60], 0);
  assert.equal(mask[30 * width + 30], 0);
  assert.ok(edgeDistance(mask, ornate) <= 2);
});

void test('a patch that already had the key color belongs to the area it lies in', () => {
  const shape = box(120, 80, 456, 260);
  const over = paint(disc(434, 190, 22), [0, 255, 0], { over: opening(shape) });
  // A leaf on the rail beside it has the hue but not the painted color.
  const leaf = paint(disc(470, 120, 14), [60, 150, 50], { over });
  const mask = found(shape, paint(box(456, 180, 470, 200), [40, 40, 40], { over: leaf }));
  assert.equal(mask[190 * width + 450], 255);
  assert.equal(mask[120 * width + 466], 0);
  assert.ok(edgeDistance(mask, shape) <= 2);
});

void test('gray stone never counts as paint, however dark the tint', () => {
  const shape = box(120, 80, 456, 260);
  const tint = [40, 110, 40], gray = [75, 75, 75];
  const rails = without(box(87, 47, 489, 293), shape);
  const railed = findReelArea(...pair(paint(rails, gray, { over: opening(shape) }), shape, tint), size, green);
  assert.ok(railed.mask && edgeDistance(railed.mask, shape) <= 2);
  // Gray scenery beyond a brown frame.
  const scenery = paint(without(box(0, 0, 576, 336), box(87, 47, 489, 293)), gray, { over: opening(shape) });
  const behind = findReelArea(...pair(scenery, shape, tint), size, green);
  assert.ok(behind.mask && edgeDistance(behind.mask, shape) <= 2);
});

void test('a key-colored patch the painting left alone is not a second area', () => {
  const shape = box(120, 80, 456, 260);
  for (const patch of [box(486, 60, 566, 280), box(0, 0, 100, 336)]) {
    const over = paint(patch, [0, 255, 0], { over: opening(shape) });
    const area = findReelArea(...pair(over, shape), size, green);
    assert.ok(area.mask && edgeDistance(area.mask, shape) <= 2);
  }
});

void test('a pointed ornament is kept to its tip', () => {
  const spire = (rise: number, base: number): Shape => (x, y) =>
    y < 110 && y >= 110 - rise && Math.abs(x - 288) <= base / 2 * (1 - (110 - y) / rise);
  for (const [rise, base] of [[38, 32], [50, 14]] as const) {
    const shape = either(box(120, 110, 456, 260), spire(rise, base));
    assert.ok(edgeDistance(found(shape), shape) <= 2, `${rise} by ${base}`);
  }
});

void test('leaks across a rail to paint outside are cut, however short', () => {
  const shape = box(120, 80, 456, 260);
  for (const rail of [6, 40]) {
    const patch = box(456 + rail, 140, 500 + rail, 200);
    const leak = box(450, 150, 460 + rail, 153), other = box(450, 185, 460 + rail, 188);
    const mask = findReelArea(opening(shape), paint(either(shape, patch, leak, other), [0, 255, 0],
      { over: opening(shape) }), size, green).mask;
    // The two leaks and the patch close a loop around a piece of the rail.
    assert.ok(mask && edgeDistance(mask, shape) <= 2, `rail ${rail}`);
  }
});

void test('a leak with a slightly wider foot is cut at any length', () => {
  const shape = box(120, 80, 456, 260);
  for (const length of [12, 44, 120]) {
    const leak = either(box(456, 150, 457, 154), box(457, 150, 456 + length, 153));
    const area = findReelArea(...pair(opening(shape), either(shape, leak)), size, green);
    assert.ok(area.mask && edgeDistance(area.mask, shape) <= 2, `${length}`);
  }
});

void test('a keystone stays out of the area when paint bleeds across its foot', () => {
  const shape = without(box(120, 80, 456, 260), box(276, 80, 300, 104));
  const area = findReelArea(...pair(opening(shape), either(shape, box(276, 80, 300, 82))), size, green);
  assert.ok(area.mask && edgeDistance(area.mask, shape) <= 2);
});

void test('an unpainted hole is filled from 3 px inside the edge', () => {
  const shape = box(120, 80, 456, 260);
  for (let gap = 3; gap <= 8; gap++) {
    const over = opening(shape);
    const mask = findReelArea(over, paint(without(shape, box(275, 80 + gap, 301, 139)), [0, 255, 0], { over }),
      size, green).mask;
    assert.ok(mask && edgeDistance(mask, shape) <= 1, `gap ${gap}`);
  }
});

const refused: [string, string, Shape][] = [
  ['no key color', 'missing', () => false],
  ['an area off center', 'offCenter', box(20, 80, 300, 260)],
  ['two small areas', 'small', either(box(100, 120, 200, 220), box(376, 120, 476, 220))],
  ['a thin strip', 'small', box(60, 150, 516, 186)],
  ['a thin upright strip', 'small', box(260, 20, 316, 316)],
  ['an area split by a post', 'split', without(box(100, 70, 476, 270), box(270, 0, 306, 336))],
  ['paint that reaches the picture edge', 'large', box(120, 80, 456, 336)],
  ['paint 1 px from the picture edge', 'large', box(1, 1, 575, 335)],
  ['paint 9 px from one picture edge', 'large', box(120, 80, 456, 327)],
  ['a ragged cross', 'broken', either(box(110, 140, 466, 200), box(250, 40, 326, 300))],
];
for (const [name, refusal, shape] of refused) {
  void test('refuses ' + name + ' in plain words', () => {
    const area = check(shape);
    assert.equal(area.refusal, refusal);
    assert.equal(area.mask, undefined);
    assert.match(area.message, /^This concept has no clear reel area inside a frame\. \S/);
  });
}

void test('each size limit holds on both sides', () => {
  const answer = (w: number, h: number) =>
    check(box(288 - w / 2, 168 - h / 2, 288 + w / 2, 168 + h / 2)).refusal;
  assert.equal(reelAreaLimits.minWidth, 0.35);
  assert.equal(answer(204, 150), undefined);
  assert.equal(answer(198, 150), 'small');
  assert.equal(answer(260, 104), undefined);
  assert.equal(answer(260, 98), 'small');
  assert.equal(answer(210, 112), undefined);
  assert.equal(answer(204, 108), 'small');
  const moved = (dx: number) => check(box(168 + dx, 80, 408 + dx, 260)).refusal;
  assert.equal(moved(66), undefined);
  assert.equal(moved(72), 'offCenter');
});

void test('the shape and position limits hold on both sides', () => {
  const answer = (shape: Shape) => check(shape).refusal;
  const lowered = (dy: number) => answer(box(168, 93 + dy, 408, 243 + dy));
  assert.equal(lowered(57), undefined);
  assert.equal(lowered(63), 'offCenter');
  // Two opposite corners cut from a rectangle leave two thirds of it, then five eighths.
  const notched = (side: number) => answer(without(box(138, 68, 438, 268),
    box(138, 68, 138 + side, 68 + side), box(438 - side, 268 - side, 438, 268)));
  assert.equal(notched(100), undefined);
  assert.equal(notched(108), 'broken');
  const beside = (w: number, h: number) => answer(either(box(120, 80, 456, 260), box(10, 100, 10 + w, 100 + h)));
  assert.equal(beside(80, 70), undefined);
  assert.equal(beside(90, 80), 'split');
});

void test('the color limits hold on both sides', () => {
  const shape = box(120, 80, 456, 260);
  const answer = (color: number[], over = opening(shape)) => check(shape, over, color).refusal;
  assert.equal(answer([0, 255, 120]), undefined);
  assert.equal(answer([0, 255, 150]), 'missing');
  assert.equal(answer([40, 110, 40]), undefined);
  assert.equal(answer([40, 100, 40]), 'missing');
  const greenish = paint(shape, [0, 200, 0]);
  assert.equal(answer([0, 245, 0], greenish), undefined);
  assert.equal(answer([0, 235, 0], greenish), 'missing');
});

/** A picture and its painting at the size the app uses, from the color of each pixel. */
const large = { width: 1152, height: 672 };
type Color = (x: number, y: number) => number | readonly [number, number, number];
function draw(color: Color) {
  const rgba = Buffer.alloc(large.width * large.height * 4, 255);
  for (let i = 0; i < rgba.length; i += 4) {
    const value = color(i / 4 % large.width, Math.floor(i / 4 / large.width));
    rgba.set(typeof value === 'number' ? [value, value, value] : value, i);
  }
  return rgba;
}
const key = [0, 255, 0] as const;
const answer = (picture: Color, painted: Color) => {
  const { mask, refusal } = findReelArea(draw(picture), draw(painted), large, green);
  return mask ? 'mask' : refusal;
};
const wide = box(240, 180, 912, 540);

void test('refuses an area that was mostly not painted', () => {
  const picture: Color = (x, y) => wide(x, y) ? 20 : 120;
  const inside = box(245, 185, 907, 535);
  assert.equal(answer(picture, (x, y) => wide(x, y) && !inside(x, y) ? key : picture(x, y)), 'missing');
  const unpainted = (right: number) => answer(picture, (x, y) =>
    wide(x, y) && !box(245, 185, right, 535)(x, y) ? key : picture(x, y));
  assert.equal(unpainted(570), 'mask');
  assert.equal(unpainted(605), 'missing');
  // Nothing painted at all, around a dark panel.
  assert.equal(answer(picture, picture), 'missing');
});

void test('refuses a rectangle painted across an arch', () => {
  const arch = either(wide, disc(576, 180, 252, 90));
  const picture: Color = (x, y) => arch(x, y) ? 20 : 120;
  assert.equal(answer(picture, (x, y) => wide(x, y) ? key : picture(x, y)), 'unframed');
  assert.equal(answer(picture, (x, y) => arch(x, y) ? key : picture(x, y)), 'mask');
});

void test('accepts a frame with no bottom rail, and needs the other three', () => {
  const sides = { left: box(216, 156, 240, 540), top: box(216, 156, 936, 180), right: box(912, 156, 936, 540) };
  const framedBy = (...rails: Shape[]) => {
    const picture: Color = (x, y) => either(...rails)(x, y) ? 200 : 60;
    return answer(picture, (x, y) => wide(x, y) ? key : picture(x, y));
  };
  assert.equal(framedBy(sides.left, sides.top, sides.right), 'mask');
  assert.equal(framedBy(sides.top, sides.right), 'unframed');
  assert.equal(framedBy(sides.left, sides.right), 'unframed');
  assert.equal(framedBy(sides.left, sides.top), 'unframed');
  const partly = (right: number) => framedBy(sides.left, box(216, 156, right, 180), sides.right);
  assert.equal(partly(680), 'mask');
  assert.equal(partly(610), 'unframed');
});

void test('accepts a dark frame that is close to its surroundings', () => {
  const rails = box(216, 156, 936, 564);
  const picture: Color = (x, y) => wide(x, y) ? 12 : rails(x, y) ? 31 : 5;
  assert.equal(answer(picture, (x, y) => wide(x, y) ? key : picture(x, y)), 'mask');
});

void test('refuses a frame that only the painting has, thick or thin, on a busy wall', () => {
  const screen = box(176, 196, 976, 476);
  for (const banded of [(x: number) => x, (_: number, y: number) => y]) {
    const wall: Color = (x, y) => Math.floor(banded(x, y) / 8) % 2 ? 120 : 90;
    for (const rim of [5, 8, 24]) {
      const added = box(176 - rim, 196 - rim, 976 + rim, 476 + rim);
      assert.equal(answer(wall, (x, y) => screen(x, y) ? key : added(x, y) ? 255 : wall(x, y)), 'repainted', `${rim}`);
    }
  }
  // Both sides and part of the top, which is 800 px long.
  const wall: Color = x => Math.floor(x / 8) % 2 ? 120 : 90;
  const picture: Color = (x, y) => screen(x, y) ? 20 : wall(x, y);
  const around = (right: number) => answer(picture, (x, y) =>
    screen(x, y) ? key : either(box(168, 188, 176, 484), box(976, 188, 984, 484), box(168, 188, right, 196))(x, y)
      ? 255 : picture(x, y));
  assert.equal(around(740), 'mask'); // 71%
  assert.equal(around(810), 'repainted'); // 79%
  // Thinner than the paint's own soft edge, it still stands where a plain wall had no edge.
  const plain: Color = () => 90, thin = box(173, 193, 979, 479);
  assert.equal(answer(plain, (x, y) => screen(x, y) ? key : thin(x, y) ? 255 : 90), 'unframed');
});

void test('refuses an added frame that stands on the ground, with no bottom rail', () => {
  const screen = box(176, 196, 976, 476);
  const wall: Color = (x, y) => Math.floor((Math.floor(x / 8) * 8 + y) / 8) % 2 ? 120 : 90;
  for (const rim of [8, 24, 48]) {
    const added = box(176 - rim, 196 - rim, 976 + rim, 476);
    assert.equal(answer(wall, (x, y) => screen(x, y) ? key : added(x, y) ? 255 : wall(x, y)), 'repainted', `${rim}`);
  }
});

void test('accepts an opening just inside the reach of the rings', () => {
  assert.equal(check(box(10, 10, 566, 326)).refusal, undefined);
});

void test('asks for the key color the picture uses least', () => {
  assert.equal(chooseKeyColor(scene).name, 'bright green');
  assert.equal(chooseKeyColor(paint(box(0, 0, 576, 200), [20, 230, 30])).name, 'bright magenta');
});

async function loopback(t: Parameters<typeof endpoint>[0], painted: Buffer) {
  const png = await sharp(painted, { raw: { ...size, channels: 4 } }).png().toBuffer();
  return endpoint(t, png, checkpoint);
}
const framed = opening(ornate);
const resolve = () => promiseOf(() => ({ source: framed }));

void test('the workflow paints with Kontext on core nodes and returns the mask with its evidence', async t => {
  const { origin, submitted, uploads } = await loopback(t, paint(ornate, [0, 255, 0], { over: framed }));
  const provider = createComfyProvider(origin, { resolve, localConceptLayers: true });
  assert.equal(await provider.probe(workflow), 'ready');
  const result = await runOperation(provider, { requestId: 'reels', workflow, operation, seed: 7 }, signal);
  assert.deepEqual(result.dimensions, size);
  const gray = result.rgba.filter((_, i) => i % 4 === 0);
  assert.ok(edgeDistance(gray, ornate) <= 2);
  assert.ok(result.rgba.every((value, i) => value === (i % 4 === 3 ? 255 : gray[i >> 2])));
  const { layer } = result;
  assert.equal(layer!.processing, 'reel-area-v1');
  assert.equal(layer!.seed, 7);
  assert.equal(layer!.settings!.keyColor, 'bright green');
  assert.equal(result.model, unet);

  const { prompt: graph } = await submitted;
  assert.deepEqual([...new Set(Object.values(graph).map(node => node.class_type))].sort(), ['CLIPTextEncode',
    'CheckpointLoaderSimple', 'EmptySD3LatentImage', 'FluxGuidance', 'KSampler', 'LoadImage', 'ReferenceLatent',
    'SaveImage', 'UNETLoader', 'VAEDecode', 'VAEEncode']);
  assert.deepEqual(graph['13']!.inputs, { unet_name: unet, weight_dtype: 'default' });
  assert.deepEqual(graph['5']!.inputs, { ...size, batch_size: 1 });
  assert.deepEqual(graph['8']!.inputs.images, ['7', 0]);
  assert.equal(graph['2']!.inputs.text, layer!.settings!.prompt);
  assert.equal(graph['2']!.inputs.text, 'Fill the whole area inside the frame in the middle of the picture, where the '
    + 'reels of a slot machine would show, with one flat solid bright green color, right up to the inner edge of the '
    + 'frame on every side. Keep the frame itself and everything outside it exactly as it is, in the same place and '
    + 'at the same size, with the same colors, lighting and painted style.');
  const sent = await sharp(await uploads[0]!.arrayBuffer()).ensureAlpha().raw().toBuffer();
  assert.ok(sent.equals(framed));
});

void test('a painting without a reel area is refused and keeps what it judged', async t => {
  const painted = paint(box(20, 80, 300, 260), [0, 255, 0], { over: framed });
  const { origin } = await loopback(t, painted);
  const provider = createComfyProvider(origin, { resolve, localConceptLayers: true });
  await assert.rejects(provider.run({ requestId: 'reels', workflow, operation }, signal), error => {
    assert.ok(error instanceof ReelAreaRefused);
    assert.equal(error.kind, 'failed');
    assert.equal(error.refusal, 'offCenter');
    assert.match(error.message, /no clear reel area inside a frame/);
    assert.deepEqual(Buffer.from(error.painted), painted);
    return true;
  });
});

void test('without its own grant the workflow behaves as one that does not exist', async t => {
  const { origin, requests } = await loopback(t, paint(ornate, [0, 255, 0], { over: framed }));
  assert.deepEqual(selectLayerWorkflow('reelArea'), workflow);
  let resolved = 0;
  const counted = () => { return promiseOf(() => { resolved++; return { source: framed }; }); };
  const refusal = async (provider: ReturnType<typeof createComfyProvider>, id = workflow) => {
    assert.equal(await provider.probe(id), 'unknown_workflow');
    const input = { requestId: 'reels', workflow: id, operation };
    const errors = await Promise.all([provider.run(input, signal), provider.runLayer(input, signal)]
      .map(run => run.then(() => undefined, (error: ProviderError) => [error.kind, error.message])));
    return errors;
  };
  const unknown = await refusal(createComfyProvider(origin, { resolve: counted, localConceptLayers: true }),
    { ...workflow, version: 'v0' });
  assert.equal(unknown[0]![0], 'unavailable');
  for (const options of [{}, { localRedesign: true }, { localRedesign: 'control' as const }]) {
    assert.deepEqual(await refusal(createComfyProvider(origin, { resolve: counted, ...options })), unknown);
  }
  assert.equal(resolved, 0);
  assert.deepEqual(requests, []);
});

void test('the grant does not open the redesign workflows', async t => {
  const { origin, requests } = await loopback(t, paint(ornate, [0, 255, 0], { over: framed }));
  const provider = createComfyProvider(origin, { localConceptLayers: true });
  for (const id of ['flux-kontext', 'flux-control', 'flux-outline']) {
    assert.equal(await provider.probe({ id, version: 'v1' }), 'unknown_workflow');
  }
  assert.deepEqual(requests, []);
});

void test('only the local app worker grants it, not the packaged worker or a test harness', async t => {
  const { origin, requests } = await loopback(t, paint(ornate, [0, 255, 0], { over: framed }));
  const root = mkdtempDisposableSync(join(tmpdir(), 'reel-area-'));
  const db = openDatabase(join(root.path, 'db.sqlite'));
  t.after(() => { db.close(); root.remove(); });
  const probe = (options?: Parameters<typeof creativeWorker>[2]) =>
    creativeWorker(db, root.path, options).provider(origin).probe(workflow);
  // The packaged server passes no options. The others are the test harnesses' grants.
  for (const options of [undefined, { localRedesign: true }, { localControl: true }, { localComparison: true }]) {
    assert.equal(await probe(options), 'unknown_workflow');
  }
  assert.deepEqual(requests, []);
  assert.equal(await probe({ localMaterialRouting: true, splitConcepts: true }), 'ready');
});

void test('each missing model or node is reported', async t => {
  const { origin, fake } = await loopback(t, paint(ornate, [0, 255, 0], { over: framed }));
  const provider = createComfyProvider(origin, { localConceptLayers: true });
  for (const [folder, file] of [['diffusion_models', unet], ['checkpoints', checkpoint]] as const) {
    fake.files.set(folder, []);
    assert.equal(await provider.probe(workflow), 'missing_dependency');
    fake.files.set(folder, [file]);
  }
  fake.missing = 'ReferenceLatent';
  assert.equal(await provider.probe(workflow), 'missing_dependency');
});
