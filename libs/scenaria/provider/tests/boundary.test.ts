import { boundaryGuide, boundaryPlate } from '../boundary-plate.ts';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import type { Region } from '../../contracts/index.ts';
import { prepareUploadedLayer } from './upload.ts';
import { selectLayerWorkflow } from '../workflows.ts';

const dimensions = { width: 384, height: 240 };
const { width, height } = dimensions;
const removals = [
  { x: 98, y: 32, width: 188, height: 164 },
  { x: 16, y: 104, width: 54, height: 114 },
  { x: 314, y: 85, width: 62, height: 134 },
];
function inside(r: Region, x: number, y: number) {
  return x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height;
}
function paint(fn: (x: number, y: number) => number[]) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const rgb = fn(x, y).map(c => Math.max(0, Math.min(255, Math.round(c))));
      data.set([...rgb, 255], 4 * (y * width + x));
    }
  }
  return data;
}
function prepare(source: Uint8Array, regions = removals) {
  return prepareUploadedLayer({ requestId: 'plate', seed: 23, workflow: selectLayerWorkflow('reconstruct'),
    operation: { kind: 'inpaint', sourceId: 'source', dimensions, regions,
      prompt: 'Empty scenery only, no props, frame, reels or symbols. Turquoise courtyard' } },
  'proof', async () => ({ source }), new AbortController().signal);
}
const at = (data: Uint8Array, x: number, y: number) => Array.from(data.subarray((y * width + x) * 4, (y * width + x) * 4 + 3));
const occluded = (x: number, y: number) => removals.some(r => inside(r, x, y));

const joined = [removals[0]!, { x: 70, y: 104, width: 54, height: 114 }];
const gray = (level: number) => [level, level, level];

test('the sampler blend follows the inside corner of the union along both rays', async () => {
  const job = await prepare(paint(() => gray(100)), joined);
  const { result } = await job.finish(paint(() => gray(113)));
  for (let d = 0; d <= 16; d++) {
    const row = at(result.rgba, 98 + d, 104)[0]!;
    const column = at(result.rgba, 98, 104 + d)[0]!;
    assert.equal(row, column);
    assert.ok(Math.abs(row - at(result.rgba, 98 + d, 103)[0]!) <= 1);
    assert.ok(Math.abs(column - at(result.rgba, 97, 104 + d)[0]!) <= 1);
    if (d === 0) assert.ok(row <= 101);
    if (d === 16) assert.equal(row, 110);
  }
});

for (const textured of [false, true]) {
  test('the guide continues both rays of a ' + (textured ? 'textured' : 'flat') + ' inside corner', async () => {
    const source = paint((x, y) => gray((x < 98 && y < 104 ? 140 : 100)
      + (textured ? 3 * Math.cos(x / 2 + y / 3) : 0)));
    const job = await prepare(source, joined);
    const guide = await sharp(job.upload.bytes).raw().toBuffer();
    const echo = Uint8Array.from(guide, (v, i) => i % 4 === 3 ? 255 : v);
    const { result } = await job.finish(echo);
    for (const data of [guide, result.rgba]) {
      for (let d = 0; d < 80; d++) {
        for (let cross = -8; cross <= 8; cross++) {
          const x = 98 + d, y = 104 + d;
          const a = at(data, x, 104 + cross)[0]! - at(data, x, 103 + cross)[0]!;
          const b = at(data, 98 + cross, y)[0]! - at(data, 97 + cross, y)[0]!;
          assert.ok(Math.max(Math.abs(a), Math.abs(b)) <= 8, JSON.stringify({ d, cross, a, b }));
        }
      }
    }
  });
}

test('a narrow donor between removals cannot color the interiors and prompts inspection', async () => {
  const boxes = [removals[0]!, { x: 16, y: 104, width: 80, height: 114 }];
  const source = paint(x => gray(x === 96 || x === 97 ? 180 : 100));
  const job = await prepare(source, boxes);
  const guide = await sharp(job.upload.bytes).raw().toBuffer();
  const { result, provenance } = await job.finish(Uint8Array.from(guide, (v, i) => i % 4 === 3 ? 255 : v));
  for (const data of [guide, result.rgba]) {
    for (const x of [96, 97]) assert.equal(at(data, x, 150)[0], 180);
    for (const x of [76, 117, 152]) assert.ok(at(data, x, 150)[0]! <= 103);
    // The frame edge stays put as its left donor shrinks to two pixels.
    for (let x = 98; x < 160; x++) assert.ok(Math.abs(at(data, x, 103)[0]! - at(data, x, 104)[0]!) <= 8);
  }
  assert.ok(provenance.settings && 'uncertainRegions' in provenance.settings);
  assert.deepEqual(provenance.settings.uncertainRegions, [0, 1]);
});

for (const h of [114, 136]) {
  test('a lone two-pixel strip stays at the seam of an edge removal of height ' + h, async () => {
    const boxes = [removals[0]!, { x: 0, y: 104, width: 96, height: h }];
    const source = paint(x => gray(x === 96 || x === 97 ? 180 : 100));
    const job = await prepare(source, boxes);
    const guide = await sharp(job.upload.bytes).raw().toBuffer();
    const { result, provenance } = await job.finish(Uint8Array.from(guide, (v, i) => i % 4 === 3 ? 255 : v));
    for (const data of [guide, result.rgba]) {
      for (const x of [96, 97]) assert.equal(at(data, x, 150)[0], 180);
      assert.ok(at(data, 95, 150)[0]! > 150, 'keep the join against the visible strip');
      for (const x of [83, 76, 20, 0]) {
        const level = at(data, x, 150)[0]!;
        assert.ok(Math.abs(level - 100) <= 2, 'x=' + x + ' level=' + level);
      }
    }
    assert.ok(provenance.settings && 'uncertainRegions' in provenance.settings);
    assert.deepEqual(provenance.settings.uncertainRegions, [0, 1]);
  });
}

test('one short vertical donor warns even when the sampler and the strip have similar colors', async () => {
  const boxes = [{ x: 130, y: 0, width: 100, height: 96 }, { x: 130, y: 98, width: 100, height: 80 }];
  const source = paint((_, y) => gray(y === 96 || y === 97 ? 116 : 100));
  const job = await prepare(source, boxes);
  const { provenance } = await job.finish(paint(() => gray(100)));
  const settings = provenance.settings;
  assert.ok(settings && 'uncertainRegions' in settings && 'repairedRegions' in settings);
  assert.deepEqual(settings.uncertainRegions, [0]);
  assert.deepEqual(settings.repairedRegions, []);
});

test('a seam-only donor cannot become an interior fallback when both axes lack support', async () => {
  const boxes = [{ x: 0, y: 0, width: 96, height }, { x: 98, y: 0, width: width - 98, height }];
  const source = paint(x => gray(x === 96 || x === 97 ? 180 : 100));
  const job = await prepare(source, boxes);
  const guide = await sharp(job.upload.bytes).raw().toBuffer();
  for (const x of [0, 76, 117, width - 1]) assert.deepEqual(at(guide, x, 100), gray(128));
  const { provenance } = await job.finish(paint(() => gray(128)));
  assert.ok(provenance.settings && 'uncertainRegions' in provenance.settings);
  assert.deepEqual(provenance.settings.uncertainRegions, [0, 1]);
});

test('repair threshold counts a 24-level change on strictly more than 5% independently of uncertainty', async () => {
  // One-pixel-high masks keep the blend at the boundary so every
  // submitted change is measured exactly against the same guide.
  const box = { x: 120, y: 130, width: 100, height: 1 };
  const source = paint(() => gray(100));
  const job = await prepare(source, [box, removals[1]!]);
  for (const [shift, count, reported] of [[23, 6, false], [24, 5, false], [24, 6, true]] as const) {
    const sample = paint((x, y) => inside(removals[1]!, x, y) ? gray(140)
      : inside(box, x, y) && x < box.x + count ? [100 + shift, 100, 100] : gray(100));
    const { provenance } = await job.finish(sample);
    const settings = provenance.settings;
    assert.ok(settings && 'uncertainRegions' in settings && 'repairedRegions' in settings);
    assert.deepEqual(settings.uncertainRegions, []);
    assert.deepEqual(settings.repairedRegions, reported ? [0, 1] : [1]);
  }
});

test('masks only the approved union, excludes hidden RGB and preserves holes', async () => {
  const source = paint((x, y) => [x % 197, y, 144]);
  const boxes = [...removals, { x: 0, y: 110, width, height: 26 }];
  boxes.push({ x: 112, y: 0, width: 8, height });
  const other = paint((x, y) => boxes.some(r => inside(r, x, y)) ? [220, 0, 90] : at(source, x, y));
  const workflow = selectLayerWorkflow('reconstruct');
  assert.deepEqual(selectLayerWorkflow('inpaint', workflow), workflow);
  const job = await prepare(source, boxes);
  assert.deepEqual(job.upload.bytes, (await prepare(other, boxes.toReversed())).upload.bytes);
  const mask = await sharp(job.upload.bytes).raw().toBuffer();
  for (let i = 0; i < width * height; i++) {
    const hidden = boxes.some(r => inside(r, i % width, Math.floor(i / width)));
    assert.equal(mask[i * 4 + 3], hidden ? 0 : 255);
  }
  assert.deepEqual(job.graph['6']!.inputs.latent_image, ['10', 0]);
  assert.equal(job.graph['6']!.inputs.denoise, 0.48);
  assert.match(String(job.graph['2']!.inputs.text), /Turquoise courtyard/);
  assert.doesNotMatch(String(job.graph['2']!.inputs.text), /props|frame|reels|symbols/);
  const sample = paint(() => [120, 130, 140]);
  sample[(127 * width + 10) * 4 + 3] = 0;
  const { result, provenance } = await job.finish(sample.slice());
  assert.equal(provenance.processing, 'plate-v8');
  assert.ok(provenance.settings && 'uncertainRegions' in provenance.settings);
  assert.ok(Array.isArray(provenance.settings.uncertainRegions) && provenance.settings.uncertainRegions.includes(4));
  assert.equal(result.rgba[(127 * width + 10) * 4 + 3], 0);
  const full = await prepare(other, [{ x: 0, y: 0, ...dimensions }]);
  const unanchored = await full.finish(sample.slice());
  assert.deepEqual(unanchored.result.rgba, sample);
  assert.ok(unanchored.provenance.settings && 'uncertainRegions' in unanchored.provenance.settings);
  assert.deepEqual(unanchored.provenance.settings.uncertainRegions, [0]);
});

test('surface grain survives, unsupported banding is suppressed and the decoded exterior is ignored', async () => {
  const muted = paint((x, y) => [32, 83 + 8 * Math.sin(x / 4 + y / 6), 111]);
  const job = await prepare(muted);
  for (const thickness of [2, 12, 20, 24]) {
    const sample = paint((_, y) => [32, 83 + (Math.floor(y / thickness) % 2 ? 32 : -32), 111]);
    const { result, provenance } = await job.finish(sample);
    assert.ok(provenance.settings && 'uncertainRegions' in provenance.settings);
    assert.ok(Array.isArray(provenance.settings.uncertainRegions) && provenance.settings.uncertainRegions.includes(0));
    for (let y = 74; y < 156; y++) assert.ok(Math.abs(at(result.rgba, 141, y)[1]! - 83) <= 10);
  }
  const texture = paint((x, y) => [32, 83 + ((x + y) % 2 ? 8 : -8), 111]);
  const outside = paint((x, y) => occluded(x, y) ? at(texture, x, y) : [255, 0, 0]);
  const a = await job.finish(texture);
  const b = await job.finish(outside);
  assert.deepEqual(a.result.rgba, b.result.rgba);
  assert.ok(Math.abs(at(a.result.rgba, 141, 80)[1]! - at(a.result.rgba, 142, 80)[1]!) >= 12);
});

test('when directions compete, bars supported above and below keep their contrast and original color', async () => {
  const crop = removals[0]!;
  const bar = (p: number) => p % 4 < 2 ? 130 : 51;
  const source = paint((x, y) => [32, bar(y < crop.y || y >= crop.y + crop.height ? x : y), 111]);
  const job = await prepare(source, [crop]);
  for (const red of [32, 200]) {
    const { result, provenance } = await job.finish(paint(x => [red, bar(x), 111]));
    assert.ok(provenance.settings && 'uncertainRegions' in provenance.settings);
    assert.deepEqual(provenance.settings.uncertainRegions, [0]);
    for (let x = 125; x < 257; x++) {
      const color = at(result.rgba, x, 101);
      assert.equal(color[0], 32);
      assert.equal(color[2], 111);
      if (x < 255) {
        const contrast = color[1]! - at(result.rgba, x + 2, 101)[1]!;
        assert.equal(Math.sign(contrast), Math.sign(bar(x) - bar(x + 2)));
        assert.ok(Math.abs(contrast) >= 60);
      }
    }
  }
});

// Each intact scene contains a distinctive ochre vessel just outside
// the frame, never inside a removal.
function scene(name: string) {
  const glass = name === 'greenhouse';
  return paint((x, y) => {
    const cx = glass ? 299 : 84;
    if ((Math.abs(x - cx) < 11 && y >= 115 && y < 120)
      || (Math.abs(x - cx) < 10 - (y - 120) / 6 && y >= 120 && y < 148)) return [227, 81, 22];
    if (name === 'estuary') {
      // Separate holdout with sloping banks, low rolling hills and
      // ripples instead of horizontal courses or regular glazing.
      const wave = 7 * Math.sin(x / 16 + y * 2.7) + 4 * Math.cos(x / 5 - y * 0.7);
      const ridge = 97 + 16 * Math.sin(x / 39) - x * 0.08;
      if (y < ridge) return [122, 164, 191].map(c => c + y * 0.42);
      if (y < 134 - x * 0.06) return [70, 112, 100].map(c => c + wave * 0.6);
      if (y > 164 + x * 0.12) return [134, 127, 108].map(c => c + wave * 0.3);
      return [44, 123, 161].map(c => c + wave);
    }
    const grain = 3 * Math.sin(x * 1.7 + y * 0.3) + 2 * Math.cos(y * 0.8 - x);
    const light = 22 * Math.sin(x / 120) + grain;
    if (y >= (glass ? 164 : 151)) {
      const joint = (y % 24 < 2 || (x + Math.floor(y / 24) * 35) % 70 < 2) ? 26 : 0;
      return [104, 123, 128].map(c => c + light - joint);
    }
    if (glass) {
      const line = x % 48 < 3 || y % 50 < 2;
      return [40, 107, 137].map(c => c + light + 14 * Math.cos(y / 42 + x / 75) - (line ? 31 : 0));
    }
    const joint = y % 32 < 2 || (x + 41 * Math.floor(y / 32)) % 82 < 2;
    return [37, 117, 115].map(c => c + light + y / 6 - (joint ? 21 : 0));
  });
}

function score(truth: Uint8Array, output: Uint8Array) {
  let error = 0, count = 0, seam = 0, edges = 0, copies = 0;
  let propSeam = 0, propEdges = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const r = removals.find(box => inside(box, x, y));
      if (!r) {
        for (let k = i; k < i + 4; k++) assert.equal(output[k], truth[k]);
        continue;
      }
      if (output[i]! - output[i + 1]! > 55 && output[i]! - output[i + 2]! > 85) copies++;
      for (let k = i; k < i + 3; k++) {
        const delta = output[k]! - truth[k]!;
        error += Math.abs(delta);
        count++;
        // Normal gradient error includes the actual join and the ramp
        // where a hard seam can move inward after feathering.
        for (const step of [x - r.x < 12 ? -4 : r.x + r.width - x <= 12 ? 4 : 0,
          y - r.y < 12 ? -4 * width : r.y + r.height - y <= 12 ? 4 * width : 0]) {
          if (!step) continue;
          const mismatch = Math.abs(delta - (output[k + step]! - truth[k + step]!));
          seam += mismatch;
          edges++;
          if (r !== removals[0]) {
            propSeam += mismatch;
            propEdges++;
          }
        }
      }
    }
  }
  return { seam: seam / edges, propSeam: propSeam / propEdges, error: error / count, copies };
}

for (const name of ['courtyard', 'greenhouse', 'estuary']) {
  test(name + ' held-out gradient, color and duplicated vessel across local fill revisions', async () => {
    const truth = scene(name);
    const source = paint((x, y) => occluded(x, y) ? [230, 22, 190] : at(truth, x, y));
    // Identical adverse sample for both workflows, independent of their
    // guides. Local color shift at props, detailed light panel and copied
    // vessel under the frame. No intact interior pixels reach the provider.
    const adverse = paint((x, y) => {
      if (!occluded(x, y)) return [0, 0, 0];
      if (inside(removals[0]!, x, y)) {
        if (x >= 155 && x < 179 && y >= 115 && y < 148) return at(source, x - 167 + (name === 'greenhouse' ? 299 : 84), y);
        const stripe = 15 * Math.sin(x / 3 + y / 2) + 10 * Math.cos(x / 2 - y / 3);
        return [176, 185, 173].map(c => c + stripe);
      }
      return [103, 173, 162].map(c => c + 9 * Math.sin(x / 2 + y));
    });
    const images: Uint8Array[] = [truth, source, adverse];
    // The projection guide is a stage of current local fill. Compare it
    // with the completed lighting guide on identical inputs.
    const projection = boundaryGuide(source, dimensions, removals);
    const job = await prepare(source);
    const guide = await sharp(job.upload.bytes).raw().toBuffer();
    for (const mode of ['echo', 'adverse', 'oracle'] as const) {
      const echo = (pixels: Uint8Array) => Uint8Array.from(pixels, (v, i) => i % 4 === 3 ? 255 : v);
      const sampler = mode === 'oracle' ? truth : adverse;
      const base = boundaryPlate(projection, mode === 'echo' ? echo(projection.guide) : sampler.slice(), dimensions, removals);
      const { result } = await job.finish(mode === 'echo' ? echo(guide) : sampler.slice());
      const before = score(truth, base.pixels), after = score(truth, result.rgba);
      const evidence = JSON.stringify({ mode, before, after });
      if (name === 'estuary') assert.deepEqual(result.rgba, base.pixels);
      else {
        assert.ok(after.seam < before.seam * 0.85, evidence);
        assert.ok(after.propSeam < before.propSeam, evidence);
        assert.ok(after.error <= before.error, evidence);
        assert.equal(after.copies, 0);
      }
      if (mode === 'oracle') assert.ok(after.error < 12, evidence);
      images.push(base.pixels, result.rgba);
      if (process.env.SCENARIA_PLATE_PROOF) console.log(name, mode, { before, after });
    }
    if (process.env.SCENARIA_PLATE_PROOF) {
      const raw = { ...dimensions, channels: 4 as const };
      for (let i = 3; i < guide.length; i += 4) guide[i] = 255;
      images.splice(2, 0, guide);
      await sharp({ create: { width: width * 2, height: height * 5, channels: 4, background: '#333' } })
        .composite(images.map((input, i) => ({ input: Buffer.from(input), raw, left: i % 2 * width, top: Math.floor(i / 2) * height })))
        .png().toFile(join(process.env.SCENARIA_PLATE_PROOF, name + '.png'));
    }
  });
}
