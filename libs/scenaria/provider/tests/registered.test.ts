import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import type { Region } from '../../contracts/index.ts';
import { prepareLayer } from '../layers.ts';
import { prepareUploadedLayer } from './upload.ts';
import { selectLayerWorkflow } from '../workflows.ts';

const dimensions = { width: 192, height: 128 };
const { width, height } = dimensions;
const crop = { x: 32, y: 12, width: 128, height: 104 };
const opening = { x: 50, y: 28, width: 92, height: 72 };
const regions = [crop, { x: 0, y: 54, width: 40, height: 61 }, { x: 153, y: 54, width: 39, height: 61 }];
const inside = (r: Region, x: number, y: number) =>
  x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height;
const hidden = (x: number, y: number) => regions.some(r => inside(r, x, y));
const glass = (x: number, y: number) => {
  const light = Math.round(27 * Math.sin((x + y) / 7)) + (x % 10 === 0 || y % 9 === 0 ? -46 : 0);
  return [12, 124 + light, 148 + light];
};
function paint(color: (x: number, y: number) => number[]) {
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) pixels.set([...color(x, y), 255], 4 * (y * width + x));
  }
  return pixels;
}
const common = { dimensions, sourceId: 'concept' };
const signal = new AbortController().signal;
const scene = paint((x, y) => hidden(x, y) ? [255, 0, 0] : glass(x, y));
function plate(id: string, source = scene, boxes = regions, version = 'v6') {
  return prepareUploadedLayer({ requestId: 'plate', seed: 7, workflow: { id, version },
    operation: { ...common, kind: 'inpaint', regions: boxes, prompt: 'An empty glasshouse' } },
  'proof', async () => ({ source }), signal);
}

test('Local fill preserves registered scenery and masks exactly the union, independent of the hidden artwork', async () => {
  const job = await plate('flux-plate');
  const alternate = paint((x, y) => hidden(x, y) ? [0, 255, 0] : glass(x, y));
  const other = await plate('flux-plate', alternate, regions.toReversed());
  assert.deepEqual(job.upload.bytes, other.upload.bytes);
  const guide = await sharp(job.upload.bytes).raw().toBuffer();
  const generated = paint((x, y) => hidden(x, y) ? glass(x + 5, y) : [255, 240, 0]);
  const { result, provenance } = await job.finish(generated.slice());
  assert.equal(provenance.processing, 'plate-v8');
  assert.deepEqual(result.rgba, (await other.finish(generated)).result.rgba);
  let differences = 0;
  for (let i = 0; i < guide.length; i += 4) {
    const x = i / 4 % width, y = Math.floor(i / 4 / width);
    assert.equal(guide[i + 3], hidden(x, y) ? 0 : 255);
    assert.equal(guide[i], 12);
    assert.equal(result.rgba[i + 3], 255);
    if (!hidden(x, y)) {
      for (let c = i; c < i + 4; c++) if (scene[c] !== result.rgba[c]) differences++;
    }
  }
  assert.equal(differences, 0);
  const seam = (crop.y * width + 80) * 4;
  assert.equal(result.rgba[seam + 1], guide[seam + 1]);
  const center = (72 * width + 100) * 4;
  assert.equal(result.rgba[center + 1], glass(105, 72)[1]);
});

test('Local fill replaces a low-detail gray panel and broad streaks using visible texture, including full-width gaps', async () => {
  const job = await plate('flux-plate');
  for (const damaged of [
    paint((x, y) => [125 + x % 3, 126 + y % 3, 128]),
    paint((_, y) => [12, 75 + (y % 4) * 19, 144]),
  ]) {
    const { result, provenance } = await job.finish(damaged);
    assert.ok(provenance.settings && 'repairedRegions' in provenance.settings);
    assert.deepEqual(provenance.settings.repairedRegions, [0, 1, 2]);
    for (let i = 0; i < result.rgba.length; i += 4) {
      assert.ok(result.rgba[i]! < 40, 'no gray rim at the edge of the union');
    }
    for (const y of [36, 63, 88]) {
      const row = Array.from({ length: 88 }, (_, x) => (y * width + x + 52) * 4);
      assert.ok(row.every(i => result.rgba[i]! < 40), 'no neutral panel');
      assert.ok(new Set(row.map(i => result.rgba[i + 1])).size > 12, 'horizontal variation');
    }
  }
});

test('visible strips above and below supply texture when the side margins are featureless', async () => {
  const source = paint((x, y) => y < crop.y || y >= crop.y + crop.height ? glass(x, y) : [15, 100, 120]);
  const job = await plate('flux-plate', source, [crop]);
  const guide = await sharp(job.upload.bytes).raw().toBuffer();
  const row = Array.from({ length: 80 }, (_, x) => guide[(67 * width + x + 52) * 4 + 1]);
  assert.ok(new Set(row).size > 12);
});

const muted = paint((x, y) => [32, 83 + Math.round(8 * Math.sin(x / 4 + y / 6)), 111]);
test('low-contrast surroundings also displace strong sampler streaks in either direction', async () => {
  const job = await plate('flux-plate', muted, [crop]);
  for (const axis of ['x', 'y']) {
    const damaged = paint((x, y) => [32, (axis === 'x' ? x : y) % 4 < 2 ? 130 : 51, 111]);
    const { result } = await job.finish(damaged);
    const middle = (64 * width + 99) * 4 + 1;
    assert.ok(Math.abs(result.rgba[middle]! - 83) <= 8);
  }
});

for (const [name, sample] of [
  ['tinted panel', paint(() => [95, 105, 120])],
  ['wide bands', paint((_, y) => [32, y % 24 < 12 ? 130 : 51, 111])],
] as const) {
  test('reports and corrects ' + name + ' against muted scenery', async () => {
    const job = await plate('flux-plate', muted, [crop]);
    const { result, provenance } = await job.finish(sample);
    assert.ok(provenance.settings && 'repairedRegions' in provenance.settings);
    assert.deepEqual(provenance.settings.repairedRegions, [0]);
    for (let y = 32; y < 96; y++) {
      const i = (y * width + 99) * 4;
      assert.ok(Math.abs(result.rgba[i + 1]! - 83) <= 8);
      assert.equal(result.rgba[i], 32);
    }
  });
}

test('color corrections against neutral donors still request inspection', async () => {
  for (const level of [92, 96]) {
    const job = await plate('flux-plate', paint(() => [level, level, level]), [crop]);
    const { result, provenance } = await job.finish(paint(() => [128, 128, 128]));
    assert.ok(Math.abs(result.rgba[4 * (width * 60 + 90)]! - level) <= 10);
    assert.ok(provenance.settings && 'repairedRegions' in provenance.settings);
    assert.deepEqual(provenance.settings.repairedRegions, [0]);
  }
});

for (const thickness of [20, 24]) {
  for (const axis of ['x', 'y']) {
    test(`flag ${thickness}px bands across ${axis} on muted scenery but preserve matching architecture`, async () => {
      const bars = paint((x, y) => [32, Math.floor((axis === 'x' ? x : y) / thickness) % 2 ? 65 : 101, 111]);
      const job = await plate('flux-plate', muted, [crop]);
      const { provenance } = await job.finish(bars.slice());
      assert.ok(provenance.settings && 'uncertainRegions' in provenance.settings);
      assert.deepEqual(provenance.settings.uncertainRegions, [0]);
      const matching = await plate('flux-plate', bars, [crop]);
      const { result, provenance: matched } = await matching.finish(bars.slice());
      assert.ok(matched.settings && 'uncertainRegions' in matched.settings);
      assert.deepEqual(matched.settings.uncertainRegions, []);
      // Reflection at the seam can put a band out of phase. Check that
      // the matching structure survives throughout the interior.
      for (let y = 24; y < 104; y++) {
        const start = (width * y + 44) * 4;
        assert.deepEqual(result.rgba.slice(start, start + 400), bars.slice(start, start + 400));
      }
    });
  }
}

test('a panel replaced with uncertain striped texture is flagged for inspection', async () => {
  const job = await plate('flux-plate', paint((_, y) => [32, y % 4 < 2 ? 130 : 51, 111]), [crop]);
  const { result, provenance } = await job.finish(paint(() => [95, 105, 120]));
  const green = result.rgba[(width * 60 + 90) * 4 + 1]!;
  assert.ok(Math.abs(green - 130) < Math.abs(105 - 130));
  assert.ok(provenance.settings && 'uncertainRegions' in provenance.settings);
  assert.deepEqual(provenance.settings.uncertainRegions, [0]);
});

const panes = (x: number, y: number) => {
  const light = 23 * Math.sin(x / 19 + y / 14) + 12 * Math.cos((x - y) / 5);
  return [20, 124 + light, 150 + light].map(v => x % 26 < 2 || y % 20 < 2 ? v / 2 : v);
};

test('glass bars cannot justify unrelated sampler stripes', async () => {
  const job = await plate('flux-plate', paint(panes), [crop]);
  const damaged = paint((_, y) => [18, 75 + 18 * (y % 4), 143]);
  const { result } = await job.finish(damaged);
  let retained = 0;
  for (let y = 32; y < 98; y++) {
    for (let x = 48; x < 144; x++) {
      const i = (y * width + x) * 4;
      if (result.rgba[i] === 18 && result.rgba[i + 1] === damaged[i + 1] && result.rgba[i + 2] === 143) retained++;
    }
  }
  assert.ok(retained < 10, String(retained));
});

test('without donors, keep the sampler result and expose holes for worker rejection', async () => {
  const job = await plate('flux-plate', scene, [{ x: 0, y: 0, ...dimensions }]);
  const generated = paint(glass);
  generated[3] = 0;
  assert.deepEqual((await job.finish(generated.slice())).result.rgba, generated);
});

test('a neutral panel needs evidence of a mismatch', async () => {
  const neutral = paint(() => [128, 128, 128]);
  const dark = paint(() => [52, 54, 55]);
  const job = await plate('flux-plate', dark, [crop]);
  assert.ok((await job.finish(neutral.slice())).result.rgba.every((value, i) => value === dark[i]));
  const gray = await plate('flux-plate', neutral, [crop]);
  const { provenance } = await gray.finish(neutral.slice());
  assert.ok(provenance.settings && 'repairedRegions' in provenance.settings);
  assert.deepEqual(provenance.settings.repairedRegions, []);
});

test('an unsupported inset stays untouched even if segmentation touches it at two depths', async () => {
  const source = paint((x, y) => inside(crop, x, y) ? [31, 68, 152] : glass(x, y));
  const matte = new Uint8Array(crop.width * crop.height * 4);
  for (const y of [4, 5]) {
    for (let x = 36; x <= 58; x += 2) matte[(y * crop.width + x) * 4] = 255;
  }
  const job = await prepareLayer({ requestId: 'frame', workflow: selectLayerWorkflow('extract'),
    operation: { ...common, kind: 'extract', region: crop } }, 'proof', async () => ({ source, opening }), signal);
  const { variant } = await job.finish(matte);
  assert.equal(variant!.alpha.filter(Boolean).length, 24);
  // Even a locally dense patch cannot establish thousands of connected
  // pixels on all four sides of a featureless inset.
  for (const y of [4, 5]) {
    for (let x = 36; x <= 60; x++) matte[(y * crop.width + x) * 4] = 255;
  }
  const dense = await job.finish(matte);
  assert.equal(dense.variant!.alpha.filter(Boolean).length, 50);
  // A real edge behind the fragment only justifies completing its own
  // columns. Neither side nor the opposite rail has evidence.
  const rim = paint((x, y) => inside(crop, x, y) && !inside(opening, x, y) ? [31, 68, 152] : glass(x, y));
  const partial = await prepareLayer({ requestId: 'frame', workflow: selectLayerWorkflow('extract'),
    operation: { ...common, kind: 'extract', region: crop } }, 'proof', async () => ({ source: rim, opening }), signal);
  const recovered = (await partial.finish(matte)).variant!.alpha;
  assert.ok(recovered.filter(Boolean).length > 50);
  for (let i = 0; i < recovered.length; i++) {
    if (recovered[i]) assert.ok(i % crop.width >= 36 && i % crop.width <= 60 && i < crop.width * 16);
  }
});

for (const color of [[230, 162, 65], [190, 194, 214]]) {
  test('ragged segmentation restores alternating rail materials without filling scenery or a missing sill ' + color[0], async () => {
    const outer = { x: 40, y: 18, width: 112, height: 82 };
    const rail = (x: number, y: number) => inside(outer, x, y) && !inside(opening, x, y);
    const source = paint((x, y) => rail(x, y) ? ((x + y) % 3 === 0 ? [92, 58, 33] : color)
      : inside(opening, x, y) ? color : glass(x, y));
    const matte = new Uint8Array(crop.width * crop.height * 4);
    for (let y = 18; y < 28; y++) {
      for (let x = 66; x < 121; x++) {
        if (x % 5 !== 0) matte[((y - crop.y) * crop.width + x - crop.x) * 4] = 255;
      }
    }
    const workflow = selectLayerWorkflow('extract');
    const job = await prepareLayer({ requestId: 'frame', workflow,
      operation: { ...common, kind: 'extract', region: crop } }, 'proof', async () => ({ source, opening }), signal);
    const { variant, provenance } = await job.finish(matte.slice());
    assert.ok(variant);
    let missing = 0, spill = 0;
    for (let i = 0; i < variant.alpha.length; i++) {
      const x = crop.x + i % crop.width, y = crop.y + Math.floor(i / crop.width);
      if (rail(x, y) && !variant.alpha[i]) missing++;
      if (!rail(x, y) && variant.alpha[i]) spill++;
    }
    assert.equal(spill, 0);
    assert.equal(provenance.processing, 'cutout-v6');
    assert.equal(missing, 0);
  });
}

test('only Local fill masks the sampler and explicit regeneration can replace exterior pixels', async () => {
  for (const kind of ['extract', 'inpaint', 'reconstruct'] as const) {
    const latest = selectLayerWorkflow(kind);
    assert.equal(latest.version, kind === 'inpaint' ? 'v2' : kind === 'reconstruct' ? 'v6' : 'v4');
    if (kind === 'extract') continue;
    const job = await plate(latest.id, scene, regions, latest.version);
    if (kind === 'inpaint') {
      assert.equal(job.graph['10'], undefined);
      assert.deepEqual(job.graph['6']!.inputs.latent_image, ['5', 0]);
      const alternative = paint((x, y) => glass(x, y).toReversed());
      assert.equal((await job.finish(alternative)).result.rgba[0], alternative[0]);
      assert.notEqual(alternative[0], scene[0]);
      continue;
    }
    assert.deepEqual(job.graph['10'], { class_type: 'SetLatentNoiseMask', inputs: { samples: ['5', 0], mask: ['9', 1] } });
    assert.deepEqual(job.graph['6']!.inputs.latent_image, ['10', 0]);
    assert.equal(job.graph['6']!.inputs.denoise, 0.48);
  }
});
