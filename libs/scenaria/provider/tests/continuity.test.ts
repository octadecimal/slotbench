import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import type { Region } from '../../contracts/index.ts';
import { prepareLayer } from '../layers.ts';
import { prepareUploadedLayer } from './upload.ts';
import { selectLayerWorkflow } from '../workflows.ts';
import { recoverRails } from '../rails.ts';

const dimensions = { width: 160, height: 96 };
const { width, height } = dimensions;
const inside = (r: Region, x: number, y: number) =>
  x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;
const frame = { x: 41, y: 8, width: 78, height: 80 };
const aperture = { x: 61, y: 25, width: 38, height: 54 };
const rim = { x: 55, y: 17, width: 50, height: 68 };
const signal = new AbortController().signal;
const common = { dimensions, sourceId: 'scene' };

function pixels(paint: (x: number, y: number) => number[]) {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) rgba.set([...paint(x, y), 255], (y * width + x) * 4);
  }
  return rgba;
}

const pattern = (x: number, y: number) => {
  const relief = ((x + Math.floor(y / 8) * 4) % 8 < 3 ? 45 : 0) + (y % 8 === 0 ? 30 : 0);
  return [20, 75 + relief, 110 + relief];
};

test('fragmentary segmentation recovers connected rails without attached background or detached ornaments', async () => {
  for (const color of [[220, 156, 49], [202, 201, 218]]) {
    const rail = (x: number, y: number) => inside(rim, x, y) && !inside(aperture, x, y);
    const source = pixels((x, y) => {
      if (rail(x, y) || (x === 43 && y < 65)) return color.map(v => v - (x + y) % 24);
      // A wall inset touches both rails and differs from the rest of the scenery.
      if (inside(frame, x, y) && !inside(rim, x, y) && y < 80) return [35, 65, 160];
      return pattern(x, y);
    });
    const matte = new Uint8Array(frame.width * frame.height * 4);
    for (const y of [10, 11, 12, 13, 14, 15]) {
      for (let x = 24; x < 51; x++) matte[(y * frame.width + x) * 4] = 255;
    }
    matte[(22 * frame.width + 25) * 4] = 255; // painted mark inside opening
    const operation = { ...common, kind: 'extract', region: frame };
    const job = await prepareLayer({ requestId: 'frame', workflow: selectLayerWorkflow('extract'), operation },
      'proof', async () => ({ source, opening: aperture }), signal);
    const { variant, result, provenance } = await job.finish(matte.slice());
    assert.ok(variant);
    let lost = 0, spill = 0;
    for (let i = 0; i < variant.alpha.length; i++) {
      const x = frame.x + i % frame.width, y = frame.y + Math.floor(i / frame.width);
      const a: number = variant.alpha[i]!;
      if (inside(aperture, x, y)) assert.equal(a, 0);
      if (!rail(x, y) && a) spill++;
      if (rail(x, y) && a < 128) lost++;
      assert.equal(result.rgba[i * 4 + 3], a);
      assert.equal(variant.unmasked[i * 4], source[(y * width + x) * 4]);
    }
    assert.equal(spill, 0);
    assert.equal(lost, 0);
    assert.deepEqual(provenance.settings, {
      restoredRailPixels: rim.width * rim.height - aperture.width * aperture.height - 162,
    });
  }
});

const local = (x: number, y: number) => (y - frame.y) * frame.width + x - frame.x;
const rail = (x: number, y: number) => inside(rim, x, y) && !inside(aperture, x, y);
const gold = [220, 156, 49];
function fragment() {
  const alpha = new Uint8Array(frame.width * frame.height);
  for (let y = 17; y < 25; y++) alpha.fill(255, local(61, y), local(99, y));
  return alpha;
}

for (const [name, inset] of [['blue spill', [35, 65, 160]], ['sandstone', [176, 144, 112]]] as const) {
  test('does not propagate ' + name + ' from the surrounding wall', () => {
    const source = pixels((x, y) => rail(x, y) ? gold.map(v => v - (x + y) % 24)
      : inside(frame, x, y) && !inside(rim, x, y) && y < 80 ? [...inset] : pattern(x, y));
    const alpha = fragment();
    alpha.fill(255, local(65, 16), local(92, 16));
    const prior = alpha.slice();
    recoverRails(alpha, source, dimensions, frame, aperture);
    let spill = 0;
    for (let i = 0; i < alpha.length; i++) {
      if (prior[i] === 0 && alpha[i] && !rail(frame.x + i % frame.width, frame.y + Math.floor(i / frame.width))) spill++;
    }
    assert.equal(spill, 0);
    assert.equal(alpha[local(57, 45)], 255);
  });
}

test('a single opaque line cannot establish a rail palette or extend the supported thickness', () => {
  const source = pixels((x, y) => inside(frame, x, y) && !inside(aperture, x, y)
    ? y < 12 ? [35, 65, 160] : gold : pattern(x, y));
  const alpha = new Uint8Array(frame.width * frame.height);
  alpha.fill(255, local(61, 9), local(99, 9));
  assert.equal(recoverRails(alpha, source, dimensions, frame, aperture), 0);
  alpha.fill(255, local(65, 18), local(92, 18));
  assert.equal(recoverRails(alpha, source, dimensions, frame, aperture), 0);
  alpha.fill(255, local(65, 19), local(92, 19));
  assert.ok(recoverRails(alpha, source, dimensions, frame, aperture) > 0);
  assert.equal(alpha[local(52, 45)], 0);
  assert.equal(alpha[local(75, 16)], 0);
});

test('a deep header cannot widen thinner side rails or the sill', () => {
  const source = pixels((x, y) => inside(frame, x, y) && !inside(aperture, x, y) ? gold : pattern(x, y));
  const alpha = new Uint8Array(frame.width * frame.height);
  for (const y of [12, 13]) alpha.fill(255, local(61, y), local(99, y));
  for (let y = 35; y < 48; y++) alpha.fill(255, local(56, y), local(58, y));
  for (const y of [82, 83]) alpha.fill(255, local(65, y), local(92, y));
  recoverRails(alpha, source, dimensions, frame, aperture);
  assert.equal(alpha[local(77, 11)], 255);
  assert.equal(alpha[local(57, 45)], 255);
  assert.equal(alpha[local(54, 45)], 0);
  assert.equal(alpha[local(105, 45)], 0);
  assert.equal(alpha[local(77, 85)], 0);
});

test('only restores the supported inner strip of wider side rails', () => {
  const wide = { ...rim, x: 43, width: 74 };
  const source = pixels((x, y) => inside(wide, x, y) && !inside(aperture, x, y) ? gold : pattern(x, y));
  const alpha = fragment();
  alpha.fill(0, local(61, 17), local(99, 17));
  assert.ok(recoverRails(alpha, source, dimensions, frame, aperture) > 0);
  for (const x of [53, 106]) assert.equal(alpha[local(x, 45)], 255);
  for (const x of [52, 107]) assert.equal(alpha[local(x, 45)], 0);
});

test('a painted symbol in the center cannot veto the segmented frame palette', () => {
  const source = pixels((x, y) => inside(rim, x, y) ? gold : pattern(x, y));
  const alpha = fragment();
  recoverRails(alpha, source, dimensions, frame, aperture);
  assert.equal(alpha[local(57, 45)], 255);
  assert.equal(alpha[local(78, 45)], 0);
});

test('restores long translucent runs and retains edge ramps and small enclosed details', () => {
  const source = pixels((x, y) => rail(x, y) ? gold : pattern(x, y));
  const alpha = fragment();
  for (let y = 17; y < 85; y++) {
    for (let x = 55; x < 105; x++) {
      if (rail(x, y)) alpha[local(x, y)] = x === 55 ? 42 : x < 61 ? 40 : 255;
    }
  }
  alpha[local(77, 21)] = 0;
  alpha[local(79, 21)] = 40;
  alpha[local(81, 21)] = 170;
  recoverRails(alpha, source, dimensions, frame, aperture);
  assert.equal(alpha[local(58, 43)], 255);
  assert.equal(alpha[local(55, 43)], 42);
  assert.deepEqual([77, 79, 81].map(x => alpha[local(x, 21)]), [0, 40, 170]);
});

test('a patterned wall with no rail evidence is never converted to a rectangular frame', async () => {
  const source = pixels((x, y) => inside(frame, x, y) && !inside(aperture, x, y)
    ? pattern(x, y).toReversed() : pattern(x, y));
  const job = await prepareLayer({ requestId: 'frame', workflow: selectLayerWorkflow('extract'),
    operation: { ...common, kind: 'extract', region: frame } }, 'proof', async () => ({ source, opening: aperture }), signal);
  const matte = new Uint8Array(frame.width * frame.height * 4);
  matte[0] = 77;
  const { variant } = await job.finish(matte);
  assert.equal(variant!.alpha[0], 77);
  assert.ok(variant!.alpha.subarray(1).every(a => !a));
});

test('a regenerated crop has no exterior context and cannot borrow the original frame silhouette', async () => {
  const source = pixels((x, y) => rail(x, y) ? gold : pattern(x, y));
  for (const version of ['v1', 'v2']) {
    const job = await prepareLayer({ requestId: 'repair', workflow: { id: 'flux-variant', version },
      operation: { ...common, kind: 'regenerate', region: frame, prompt: 'Complete border' } },
      'proof', async () => ({ source, opening: aperture }), signal);
    const decoded = new Uint8Array(job.size.width * job.size.height * 4);
    for (let y = 0; y < job.size.height; y++) {
      for (let x = 0; x < job.size.width; x++) {
        const v = y / job.size.height;
        decoded.set([35, 65, 160, v > 0.12 && v < 0.17 ? 255 : 0], (y * job.size.width + x) * 4);
      }
    }
    const { variant, provenance } = await job.finish(decoded);
    assert.ok(variant && provenance.settings);
    assert.equal(variant.alpha[local(57, 45)], 0);
    assert.equal(variant.unmasked[local(57, 45) * 4], 35);
    assert.ok(variant.alpha[local(77, 19)]! >= 240); // resampled edge
    assert.equal('restoredRailPixels' in provenance.settings, false);
  }
});

async function plate(regions: Region[], removed: number[]) {
  const source = pixels((x, y) => regions.some(r => inside(r, x, y)) ? removed : pattern(x, y));
  const operation = { ...common, kind: 'inpaint', regions, prompt: 'Empty courtyard' };
  const job = await prepareUploadedLayer({ requestId: 'plate', workflow: selectLayerWorkflow('inpaint'), operation,
    seed: 42 }, 'proof', async () => ({ source }), signal);
  const guide = await sharp(job.upload.bytes).ensureAlpha().raw().toBuffer();
  return { guide, job };
}

const overlapping = [{ x: 22, y: 9, width: 116, height: 77 },
  { x: 0, y: 38, width: 32, height: 58 }, { x: 128, y: 38, width: 32, height: 58 }];

test('overlapping removals spanning full rows preserve texture without sampling any hidden artwork', async () => {
  const regions = overlapping;
  const at = (guide: Buffer, y: number) => new Set(Array.from({ length: 100 }, (_, x) => guide[(y * width + x + 30) * 4 + 1]));
  const { guide } = await plate(regions, [255, 0, 0]);
  assert.ok(guide.equals((await plate(regions.toReversed(), [0, 255, 255])).guide));
  for (const y of [24, 45, 64, 84]) assert.ok(at(guide, y).size > 1, 'texture at row ' + y);
  assert.ok(guide.every((v, i) => i % 4 !== 3 || v === 255));
});

test('scores the exposed perimeter of a flat union and excludes every suspect neighbor as a donor', async () => {
  const { job } = await plate(overlapping, [255, 0, 0]);
  const covered = (x: number, y: number) => overlapping.some(r => inside(r, x, y));
  const scar = pixels((x, y) => covered(x, y) ? [128, 128, 128] : pattern(x, y));
  const { result, provenance } = await job.finish(scar);
  assert.ok(provenance.settings && 'repairedRegions' in provenance.settings);
  assert.deepEqual(provenance.settings.repairedRegions, [0, 1, 2]);
  assert.ok(result.rgba.every((v, i) => i % 4 !== 0 || v === 20));
});

test('a separate smooth patch is excluded from donors without changing its pixels', async () => {
  const neighbor = { x: 5, y: 20, width: 22, height: 48 };
  const { job } = await plate([neighbor, frame], [255, 0, 0]);
  const scar = pixels((x, y) => inside(frame, x, y) ? [128, 128, 128]
    : inside(neighbor, x, y) ? [38, 94, 129] : pattern(x, y));
  const { result, provenance } = await job.finish(scar);
  assert.ok(provenance.settings && 'repairedRegions' in provenance.settings);
  assert.deepEqual(provenance.settings.repairedRegions, [1]);
  assert.ok(result.rgba.every((v, i) => i % 4 !== 0
    || v === (inside(neighbor, (i / 4) % width, Math.floor(i / 4 / width)) ? 38 : 20)));
});

test('uses vertical texture when a horizontal donor is only one to eight pixels wide', async () => {
  for (let margin = 1; margin <= 8; margin++) {
    const regions = overlapping.map(r => ({ ...r }));
    regions[1]!.x = margin;
    regions[1]!.width -= margin;
    const { guide } = await plate(regions, [255, 0, 0]);
    const row = (y: number) => guide.subarray((y * width + 10) * 4, (y * width + 120) * 4);
    assert.ok(row(38).equals(row(37)), 'vertical donor at margin ' + margin);
    assert.ok(new Set(row(64).filter((_, i) => i % 4 === 1)).size > 1);
  }
});

test('favors the longer donor when both axes have fewer than nine pixels of texture', async () => {
  const { guide } = await plate([{ x: 8, y: 1, width: 144, height: 94 }], [255, 0, 0]);
  for (const y of [8, 25, 53, 80]) {
    assert.equal(guide[(y * width + 8) * 4 + 1], pattern(7, y)[1]);
  }
  const vertical = await plate([{ x: 1, y: 8, width: 158, height: 80 }], [255, 0, 0]);
  for (const x of [8, 25, 53, 80]) {
    assert.equal(vertical.guide[(8 * width + x) * 4 + 1], pattern(x, 7)[1]);
  }
});

test('a flat rectangular sampler scar is repaired from generated context, preserving a good result', async () => {
  const { job } = await plate([frame], [255, 0, 0]);
  const generated = pixels((x, y) => pattern(x + 4, y).toReversed());
  const scar = pixels((x, y) => inside(frame, x, y) ? [0, 65, 90] : pattern(x + 4, y).toReversed());
  assert.ok(Buffer.from(generated).equals((await job.finish(generated.slice())).result.rgba));
  // A missing pixel or a detailed subject inside a smooth rim must
  // remain visible to downstream hole and residual checks.
  const hole = scar.slice();
  hole[3] = 0;
  assert.ok(Buffer.from(hole).equals((await job.finish(hole.slice())).result.rgba));
  const detailed = pixels((x, y) => inside(frame, x, y) && !inside(rim, x, y)
    ? [0, 65, 90] : pattern(x + 4, y).toReversed());
  assert.ok(Buffer.from(detailed).equals((await job.finish(detailed.slice())).result.rgba));
  const { result, provenance } = await job.finish(scar);
  assert.ok(provenance.settings && 'repairedRegions' in provenance.settings);
  assert.deepEqual(provenance.settings.repairedRegions, [0]);
  assert.equal(scar[(frame.y * width + frame.x) * 4], 0);
  let remaining = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (!inside(frame, x, y)) assert.equal(result.rgba[i], generated[i]);
      else if (result.rgba[i]! < 100) remaining++;
    }
  }
  assert.equal(remaining, 0);
});
