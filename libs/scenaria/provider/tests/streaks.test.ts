import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { composite } from '../../scene/index.ts';
import { boundaryPlate } from '../boundary-plate.ts';
import { prepareUploadedLayer } from './upload.ts';
import { lightingGuide } from '../lighting-plate.ts';
import { clearInterior } from '../plate-opening.ts';
import { selectLayerWorkflow } from '../workflows.ts';

const dimensions = { width: 1152, height: 672 };
const { width, height } = dimensions;
const regions = [
  { x: 161, y: 67, width: 830, height: 538 },
  { x: 0, y: 268, width: 231, height: 404 },
  { x: 921, y: 268, width: 231, height: 404 },
];
const at = (x: number, y: number) => 4 * (x + width * y);
const opening = { x: 241, y: 134, width: 670, height: 404 };

function landscape() {
  const sample = new Uint8Array(width * height * 4);
  const source = sample.slice();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = at(x, y);
      const sand = Math.min(1, Math.max(0, (y - 350) / 220));
      const light = 9 * Math.sin(x / 25 + y / 14) + 5 * Math.cos(x / 7 - y / 6);
      sample.set([48 + y / 6 + sand * 70 + light, 140 + y / 11 + light, 230 - sand * 115 + light, 255], i);
      if (y >= 403 && y < 498) sample.set([30 + light, 118 + light, 166 + light, 255], i);
      const side = Math.min(x, width - x - 1);
      let color = sample.subarray(i, i + 4);
      if (Math.abs(side - 149 + y / 3) < 22) color = Uint8Array.of(87 + light, 49 + light, 23 + light, 255);
      if (y > 48 && y < 205 && side < 245 && (y + side / 3) % 37 < 12) color = Uint8Array.of(22, 115, 52, 255);
      if (x >= 578 && x < 583 && y >= 54 && y < 67) color = Uint8Array.of(244, 119, 18, 255);
      if (side >= 161 && y >= 67 && y < 605 && (side < 192 || y < 99 || y > 572)) color = Uint8Array.of(185, 68, 48, 255);
      if (Math.hypot(side - 95, y - 485) < 105) {
        color = Uint8Array.of(214 + light, 54 + (y - 380) / 3, 122 + light, 255);
      }
      source.set(color, i);
    }
  }
  return { source, sample };
}

// Fraction of near-identical pairs sixty pixels apart down each side.
// Also measure contrast across the cut leaves and the short top ornament.
function measure(data: Uint8Array) {
  // Count full runs, so local stretching cannot hide in the average.
  const runs = new Uint16Array(width).fill(1);
  let longest = 1;
  for (let y = 1; y < height; y++) {
    let same = 0;
    for (let x = width - 1; x >= 0; x--) {
      const i = at(x, y), j = at(x, y - 1);
      same = data[i] === data[j] && data[i + 1] === data[j + 1] && data[i + 2] === data[j + 2] ? same + 1 : 0;
      runs[x] = same >= 15 ? runs[x]! + 1 : 1;
      longest = Math.max(longest, runs[x]!);
    }
  }
  function repeated(start: number, end: number) {
    let count = 0;
    for (let x = start; x < end; x++) {
      for (let y = 280; y < 450; y++) {
        const i = at(x, y), j = at(x, y + 60);
        if (Math.abs(data[i]! - data[j]!) + Math.abs(data[i + 1]! - data[j + 1]!)
          + Math.abs(data[i + 2]! - data[j + 2]!) <= 9) count++;
      }
    }
    return count / ((end - start) * 170);
  }
  function contrast(x: number, y: number, dx: number, dy: number, offset: number) {
    let peak = 0;
    for (let k = 0; k < 90; k++) {
      const i = at(x + dx * k, y + dy * k) + 2;
      peak = Math.max(peak, Math.abs(data[i]! - data[i + offset]!));
    }
    return peak;
  }
  return { longest, left: repeated(1, 156), right: repeated(1000, 1150),
    horizontal: contrast(300, 100, 0, 1, 4 * width), vertical: contrast(580, 310, 0, 1, 4 * 8) };
}

test('short edges cannot streak into overlapping frame and corner removals on either axis', async () => {
  const { source, sample } = landscape();
  const proof = process.env.SCENARIA_PLATE_PROOF;
  async function run() {
    const workflow = selectLayerWorkflow('reconstruct');
    const job = await prepareUploadedLayer({ requestId: 'corners', seed: 37, workflow,
      operation: { kind: 'inpaint', sourceId: 'source', dimensions, regions, prompt: 'Open landscape' } },
    'test', async () => ({ source, opening }), new AbortController().signal);
    const guide = await sharp(job.upload.bytes).raw().toBuffer();
    assert.equal(guide[at(500, 403) + 3], 255, 'leave the horizon out of the sampling mask');
    assert.equal(guide[at(500, 152) + 3], 0, 'keep the inner rim masked');
    const { result, provenance } = await job.finish(sample.slice());
    const plate = result.rgba;
    const flat = (await job.finish(new Uint8Array(source.length).fill(255))).result.rgba;
    for (const data of [guide, plate, flat]) {
      for (const x of [70, 570, 1050]) {
        assert.ok(data[at(x, 392)]! - data[at(x, 420)]! >= 45, 'horizon continues at ' + x);
      }
      for (let y = 202; y < 470; y++) {
        const row = data.subarray(at(320, y), at(832, y));
        assert.ok(Buffer.from(row).equals(source.subarray(at(320, y), at(832, y))), 'scenery at row ' + y);
      }
    }
    for (let i = 0; i < guide.length; i += 4) {
      if (guide[i + 3]) {
        for (let j = i; j < i + 4; j++) assert.equal(plate[j], source[j]);
      }
      guide[i + 3] = 255;
    }
    const rendered = composite(dimensions, [{ kind: 'background', elementId: 'plate', imageId: 'plate',
      transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 }, opacity: 1, tint: '#ffffff', size: dimensions }],
    new Map([['plate', plate]]));
    assert.ok(Buffer.from(plate).equals(rendered));
    if (proof) {
      for (const [name, data] of Object.entries({ source, guide, sample, plate, rendered })) {
        console.log(workflow.version, name, measure(data));
        await sharp(data, { raw: { ...dimensions, channels: 4 } }).png().toFile(join(proof, workflow.version + '-' + name + '.png'));
      }
    }
    return { guide: measure(guide), plate: measure(plate), provenance };
  }
  for (const data of [source, sample]) {
    const stats = measure(data);
    assert.ok(stats.left < 0.05 && stats.right < 0.05, JSON.stringify(stats));
  }
  const current = await run();
  for (const stats of [current.guide, current.plate]) {
    assert.ok(stats.left < 0.05 && stats.right < 0.05, JSON.stringify(stats));
    assert.ok(stats.horizontal < 20 && stats.vertical < 20, JSON.stringify(stats));
    assert.ok(stats.longest < 15, JSON.stringify(stats));
  }
  assert.equal(current.provenance.processing, 'plate-v8');
  const settings = current.provenance.settings;
  assert.ok(settings && 'uncertainRegions' in settings);
  assert.deepEqual(settings.uncertainRegions, [0, 1, 2]);
});

function shoreline(source: Uint8Array) {
  for (let y = 462; y < 498; y++) {
    for (let x = 280; x < 880; x++) source.set([195, 168, 95, 255], at(x, y));
  }
}

test('a horizon and a distant shoreline can both cross the approved opening', () => {
  const { source } = landscape();
  shoreline(source);
  const keep = clearInterior(source, dimensions, regions, opening);
  assert.ok(keep && keep.y < 403 && keep.y + keep.height > 462);
  // A third full-width step is ambiguous even if widely spaced.
  for (let y = 190; y < 280; y++) {
    for (let x = 280; x < 880; x++) source.set([200, 120, 40, 255], at(x, y));
  }
  assert.equal(clearInterior(source, dimensions, regions, opening), undefined);
});

test('an isolated leaf tip is masked without discarding the clear shoreline or horizon', async () => {
  const { source } = landscape();
  // The original inset ends at x=852. A leaf grazes its first six rows.
  for (let y = 178; y < 201; y++) {
    for (let x = 851 - Math.floor((200 - y) / 3); x < 882; x++) source.set([22, 95, 40, 255], at(x, y));
  }
  const cropped = clearInterior(source, dimensions, regions, opening);
  assert.ok(cropped && (cropped.x + cropped.width <= 844 || cropped.y >= 201));
  shoreline(source);
  const job = await prepareUploadedLayer({ requestId: 'coast', seed: 37, workflow: selectLayerWorkflow('reconstruct'),
    operation: { kind: 'inpaint', sourceId: 'source', dimensions, regions, prompt: 'Open landscape' } },
  'test', async () => ({ source, opening }), new AbortController().signal);
  const guide = await sharp(job.upload.bytes).raw().toBuffer();
  const { result, provenance } = await job.finish(new Uint8Array(source.length).fill(255));
  const settings = provenance.settings;
  assert.ok(settings && 'preservedInterior' in settings);
  assert.deepEqual(settings.preservedInterior, cropped);
  assert.equal(guide[at(851, 197) + 3], 0);
  for (const y of [402, 403, 461, 462]) {
    for (const data of [guide, result.rgba]) {
      assert.ok(Buffer.from(data.subarray(at(360, y), at(790, y))).equals(source.subarray(at(360, y), at(790, y))));
    }
  }
  const proof = process.env.SCENARIA_PLATE_PROOF;
  if (proof) {
    for (const [name, data] of Object.entries({ coast: source, retained: result.rgba })) {
      await sharp(data, { raw: { ...dimensions, channels: 4 } }).png().toFile(join(proof, name + '.png'));
    }
  }
  // The edge exception must not conceal a second, central obstruction.
  for (let y = 246; y < 295; y++) {
    for (let x = 520; x < 561; x++) source.set([245, 245, 245, 255], at(x, y));
  }
  assert.equal(clearInterior(source, dimensions, regions, opening), undefined);
});

test('opposite edge details leave one clean core without admitting rails or painted symbols', async () => {
  const { source } = landscape();
  const paint = (x: number, y: number, endX: number, endY: number) => {
    for (let row = y; row < endY; row++) {
      for (let col = x; col < endX; col++) source.set([220, 95, 40, 255], at(col, row));
    }
  };
  // The leaf grazes x=851..852 and the coast gives four-pixel contrast
  // as far as x=336 at rows 410..411, then another tip near x=316.
  paint(851, 178, 882, 201);
  paint(280, 405, 333, 412);
  paint(280, 433, 316, 439);
  const core = { x: 335, y: 192, width: 482, height: 288 };
  assert.deepEqual(clearInterior(source, dimensions, regions, opening), core);
  shoreline(source);
  const job = await prepareUploadedLayer({ requestId: 'both-edges', seed: 37, workflow: selectLayerWorkflow('reconstruct'),
    operation: { kind: 'inpaint', sourceId: 'source', dimensions, regions, prompt: 'Open landscape' } },
  'test', async () => ({ source, opening }), new AbortController().signal);
  const guide = await sharp(job.upload.bytes).raw().toBuffer();
  const { result } = await job.finish(new Uint8Array(source.length).fill(255));
  for (const [x, y] of [[851, 197], [332, 410], [315, 438]] as const) assert.equal(guide[at(x, y) + 3], 0);
  for (let y = core.y; y < core.y + core.height; y++) {
    const start = at(core.x, y), end = at(core.x + core.width, y);
    for (const data of [guide, result.rgba]) {
      assert.ok(Buffer.from(data.subarray(start, end)).equals(source.subarray(start, end)));
    }
  }
  const proof = process.env.SCENARIA_PLATE_PROOF;
  if (proof) {
    await sharp(source, { raw: { ...dimensions, channels: 4 } }).png().toFile(join(proof, 'both-edges.png'));
  }
  const clean = source.slice();
  for (const [x, y, endX, endY] of [
    [520, 246, 561, 295], // central symbol
    [450, 240, 700, 244], // a rail spanning half the core only after trimming
    [280, 190, 880, 280], // third broad step
    [280, 405, 337, 412], // the coast extends into the core
    [851, 192, 882, 229], // too tall for the edge exception
  ] as const) {
    source.set(clean);
    paint(x, y, endX, endY);
    assert.equal(clearInterior(source, dimensions, regions, opening), undefined);
  }
});

test('a twelve-pixel donor keeps horizontal trim across a full-height gap', () => {
  const size = { width: 320, height: 192 };
  const boxes = [
    { x: 40, y: 0, width: 160, height: 192 },
    { x: 212, y: 32, width: 70, height: 128 },
  ];
  const source = new Uint8Array(320 * 192 * 4).fill(255);
  const index = (x: number, y: number) => 4 * (y * 320 + x);
  for (let y = 0; y < 192; y++) {
    for (let x = 0; x < 320; x++) {
      source.fill(y === 82 || y === 87 ? 180 : 80, index(x, y), index(x, y) + 3);
    }
  }
  const { guide } = lightingGuide(source, size, boxes);
  for (const y of [82, 87]) assert.equal(guide[index(120, y)]! - guide[index(120, y + 1)]!, 100);
});

test('a short strip beside part of an open gap cannot enable unrelated streaks', () => {
  const size = { width: 320, height: 192 };
  const boxes = [
    { x: 40, y: 0, width: 160, height: 192 },
    { x: 203, y: 120, width: 70, height: 36 },
  ];
  const source = new Uint8Array(320 * 192 * 4).fill(255);
  const index = (x: number, y: number) => 4 * (y * 320 + x);
  for (let y = 0; y < 192; y++) {
    for (let x = 0; x < 320; x++) {
      source.fill(y === 42 && x >= 36 && x < 40 ? 180 : 80, index(x, y), index(x, y) + 3);
    }
  }
  const { guide } = lightingGuide(source, size, boxes);
  assert.ok(Math.abs(guide[index(120, 42)]! - guide[index(120, 43)]!) < 4);
});

test('the opening guard excludes props and falls back on painted symbols or intrusive rails', async () => {
  const size = { width: 320, height: 192 };
  const frame = { x: 40, y: 10, width: 240, height: 172 };
  const prop = { x: 0, y: 80, width: 120, height: 112 };
  const gap = { x: 60, y: 22, width: 200, height: 148 };
  const index = (x: number, y: number) => 4 * (y * 320 + x);
  for (const kind of ['clear', 'symbol', 'rail', 'thin-rail']) {
    const pixels = new Uint8Array(320 * 192 * 4).fill(255);
    for (let y = 0; y < 192; y++) {
      for (let x = 0; x < 320; x++) {
        const suspect = kind === 'symbol' ? Math.hypot(x - 164, y - 92) < 24
          : kind === 'thin-rail' ? y >= 54 && y < 58 : kind === 'rail' && y >= 54 && y < 66;
        const covered = x < 120 && y >= 80;
        pixels.fill(suspect || covered ? 200 : 80, index(x, y), index(x, y) + 3);
      }
    }
    const operation = { kind: 'inpaint', sourceId: 'source', dimensions: size, regions: [frame, prop], prompt: 'Empty' };
    const job = await prepareUploadedLayer({ requestId: kind, seed: 1, workflow: selectLayerWorkflow('reconstruct'), operation },
      'test', async () => ({ source: pixels, opening: gap }), new AbortController().signal);
    const guide = await sharp(job.upload.bytes).raw().toBuffer();
    assert.equal(guide[index(110, 100) + 3], 0);
    assert.equal(guide[index(164, 92) + 3], kind === 'clear' ? 255 : 0, kind);
    assert.equal(guide[index(164, 58) + 3], kind === 'clear' ? 255 : 0, kind);
    const { provenance } = await job.finish(new Uint8Array(pixels.length).fill(255));
    assert.deepEqual(provenance.operation, operation);
    const settings = provenance.settings;
    assert.ok(settings && 'uncertainRegions' in settings && 'repairedRegions' in settings);
    assert.ok('preservedInterior' in settings && 'approvedOpening' in settings);
    assert.deepEqual(settings.approvedOpening, gap);
    assert.equal(Boolean(settings.preservedInterior), kind === 'clear');
    assert.deepEqual(settings.repairedRegions, [0, 1]);
    if (kind !== 'clear') assert.ok(Array.isArray(settings.uncertainRegions) && settings.uncertainRegions.includes(0));
  }
});

test('an open union keeps supported trim, rejects a short lookalike and ignores the hidden colors', () => {
  const size = { width: 320, height: 192 };
  const boxes = [
    { x: 48, y: 24, width: 224, height: 144 },
    { x: 0, y: 80, width: 64, height: 112 },
    { x: 256, y: 80, width: 64, height: 112 },
  ];
  const index = (x: number, y: number) => 4 * (y * size.width + x);
  const source = new Uint8Array(4 * size.width * size.height).fill(255);
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      // Sustained molding at x=20, repeated rails at y=45 and 57.
      // The matching-looking stub at x=34 lasts only twelve pixels.
      const trim = x === 20 || (x === 34 && y >= 68) || y === 45 || y === 57;
      source.fill(trim ? 160 : 80, index(x, y), index(x, y) + 3);
    }
  }
  const input = lightingGuide(source, size, boxes);
  const other = source.slice();
  for (const r of boxes) {
    for (let y = r.y; y < r.y + r.height; y++) other.fill(0, index(r.x, y), index(r.x + r.width, y));
  }
  const reversed = lightingGuide(other, size, boxes.toReversed());
  assert.ok(Buffer.from(input.guide).equals(reversed.guide));
  const echo = Uint8Array.from(input.guide, (v, i) => i % 4 === 3 ? 255 : v);
  const output = boundaryPlate(input, echo, size, boxes);
  for (const data of [input.guide, output.pixels]) {
    assert.equal(data[index(20, 185)], 160);
    assert.ok(Math.abs(data[index(34, 185)]! - data[index(35, 185)]!) < 4);
    for (const y of [45, 57]) assert.equal(data[index(160, y)]! - data[index(160, y + 1)]!, 80);
  }
});
