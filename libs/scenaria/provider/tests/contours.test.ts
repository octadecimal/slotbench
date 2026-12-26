import assert from 'node:assert/strict';
import test from 'node:test';
import { assessFrame } from '../../assessment/index.ts';
import type { Region } from '../../contracts/index.ts';
import { prepareLayer } from '../layers.ts';
import { recoverMolding } from '../molding.ts';
import { selectLayerWorkflow } from '../workflows.ts';

const dimensions = { width: 268, height: 226 };
const region = { x: 49, y: 18, width: 173, height: 194 };
const outer = { x: 60, y: 24, width: 151, height: 173 };
const opening = { x: 87, y: 54, width: 98, height: 130 };
const grid = { opening, columns: 5, rows: 3, symbols: Array<string>(15).fill('star') };
const inside = (r: Region, x: number, y: number) =>
  x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;
const index = (x: number, y: number) => (y - region.y) * region.width + x - region.x;

function painting(kind: 'molding' | 'no sill' | 'tiles' | 'inset' | 'bars') {
  const source = new Uint8Array(dimensions.width * dimensions.height * 4);
  for (let y = 0; y < dimensions.height; y++) {
    for (let x = 0; x < dimensions.width; x++) {
      const dx = Math.max(opening.x - x, x - (opening.x + opening.width - 1));
      const dy = Math.max(opening.y - y, y - (opening.y + opening.height - 1));
      const depth = Math.max(dx, dy);
      const carved = inside(outer, x, y) && depth > 0 && kind !== 'tiles'
        && (kind !== 'no sill' || dy <= 0 || y < opening.y)
        && (kind !== 'bars' || dx <= 0 || dy <= 0);
      const shade = (Math.floor(depth / 4) % 2 ? 96 : 185) + (x * y) % 13;
      const wall = kind === 'tiles' ? 40 + 50 * (Math.floor(x / 4) % 2 + Math.floor(y / 4) % 2) : 45;
      const color = kind === 'inset' && inside(outer, x, y) ? [92, 134, 177]
        : carved ? [shade, shade + 12, shade + 31] : [wall, wall + 12, wall + 31];
      source.set([...color, 255], (y * dimensions.width + x) * 4);
    }
  }
  return source;
}

function extraction(source: Uint8Array, workflow = selectLayerWorkflow('extract'), prop = false) {
  return prepareLayer({ requestId: 'proof', workflow, operation: {
    kind: 'extract', sourceId: 'painting', dimensions, region,
  } }, 'proof', async () => prop ? { source } : { source, opening }, new AbortController().signal);
}

for (const fragment of [false, true]) {
  test('recovers molded rails from the source with ' + (fragment ? 'only a corner' : 'no foreground'), async () => {
    const source = painting('molding');
    const matte = new Uint8Array(region.width * region.height * 4);
    if (fragment) {
      for (let y = 26; y < 36; y++) matte.fill(255, index(62, y) * 4, index(75, y) * 4);
    }
    matte[index(120, 99) * 4] = 255;
    const retained = fragment ? 130 : 0;
    const job = await extraction(source);
    const { result, variant, provenance } = await job.finish(matte);
    assert.ok(variant);
    const advice = assessFrame({ crop: variant.crop, frame: result, grid, concept: { dimensions, rgba: source } });
    assert.deepEqual(advice.findings, []);
    assert.ok(advice.pivot);
    let area = 0;
    for (let i = 0; i < variant.alpha.length; i++) {
      const x = region.x + i % region.width, y = region.y + Math.floor(i / region.width);
      const rail = inside(outer, x, y) && !inside(opening, x, y);
      if (rail) area++;
      assert.equal(variant.alpha[i], rail ? 255 : 0, 'coverage at ' + x + ',' + y);
      const rgb = 4 * (y * dimensions.width + x);
      assert.deepEqual(result.rgba.subarray(i * 4, i * 4 + 3), source.subarray(rgb, rgb + 3));
      assert.equal(result.rgba[i * 4 + 3], variant.alpha[i]);
    }
    assert.equal(provenance.processing, 'cutout-v6');
    assert.deepEqual(provenance.settings, { restoredRailPixels: area - retained });
  });
}

test('a missing sill, disconnected bars, tiled wall or plain inset cannot establish a frame', async () => {
  for (const kind of ['no sill', 'tiles', 'inset', 'bars'] as const) {
    const job = await extraction(painting(kind));
    const { variant } = await job.finish(new Uint8Array(region.width * region.height * 4));
    assert.ok(variant!.alpha.every(a => !a), kind);
  }
});

for (const [label, start, end, row, thickness = 1] of [
  ['the opening', opening.x, opening.x + opening.width, 208],
  ['the frame', outer.x, outer.x + outer.width, 208],
  ['the crop', region.x, region.x + region.width, 208],
  ['the frame in a broad stripe', outer.x, outer.x + outer.width, 208, 3],
  ['one corner', outer.x, opening.x + opening.width, 208],
  ['the opening close to the sill', opening.x, opening.x + opening.width, 202],
  ['one corner close to the sill', outer.x, opening.x + opening.width, 202],
  ['the frame close to the sill', outer.x, outer.x + outer.width, 202],
  ['the frame one pixel beyond the sill', outer.x, outer.x + outer.width, 198],
  ['the left crop edge only', 0, outer.x + outer.width, 202, 3],
  ['the right crop edge only', outer.x, dimensions.width, 202, 3],
] as const) {
  test('a detached floor line across ' + label + ' cannot extend the sill', async () => {
    const source = painting('molding');
    for (let y = row; y < row + thickness; y++) {
      for (let x = start; x < end; x++) source.set([227, 223, 220], (y * dimensions.width + x) * 4);
    }
    const job = await extraction(source);
    const { variant } = await job.finish(new Uint8Array(region.width * region.height * 4));
    assert.equal(variant!.alpha[index(100, 196)], 255);
    assert.ok(variant!.alpha.subarray(index(region.x, 197)).every(a => !a));
  });
}

function uncovered(source: Uint8Array) {
  const alpha = new Uint8Array(region.width * region.height);
  assert.equal(recoverMolding(alpha, source, dimensions, region, opening), 0);
  assert.ok(alpha.every(a => !a));
}

test('distant floor stripes cannot establish a sill after an initial gap', () => {
  const source = painting('no sill');
  for (let y = 190; y < 210; y++) {
    const shade = Math.floor((y - 190) / 4) % 2 ? 146 : 220;
    for (let x = outer.x; x < outer.x + outer.width; x++) {
      source.set([shade, shade, shade], (y * dimensions.width + x) * 4);
    }
  }
  uncovered(source);
});

function gradient(panel: boolean, slope: number, length: number) {
  const source = painting(panel ? 'inset' : 'no sill');
  for (let y = outer.y; y < outer.y + outer.height; y++) {
    for (let x = outer.x; x < outer.x + outer.width; x++) {
      const below = y - (opening.y + opening.height - 1);
      if (!panel && below <= 0) continue;
      const depth = panel ? Math.max(opening.x - x, x - (opening.x + opening.width - 1), opening.y - y, below) : below;
      const shade = Math.round((slope > 0 ? 129 : 10) - slope * Math.min(length, Math.max(0, depth - 1)));
      source.set([shade, shade + 12, shade + 31], (y * dimensions.width + x) * 4);
    }
  }
  return source;
}

for (const panel of [false, true]) {
  const subject = panel ? 'a molded inset' : 'a missing sill';
  test('one continuous gradient cannot establish ' + subject, () => uncovered(gradient(panel, 12, 7)));
  for (const slope of [11.25, 11.4, 11.6, 11.75, 11.9, 12.1, -11.6, -11.75]) {
    test('rounding a gradient of ' + slope + ' levels per pixel cannot establish ' + subject, () => {
      uncovered(gradient(panel, slope, 10));
    });
  }
}

test('opposite slopes in different color channels are still one continuous gradient', () => {
  const source = gradient(false, 11.5, 10);
  const rising = gradient(false, -11.5, 10);
  for (let i = 1; i < source.length; i += 4) source[i] = rising[i]!;
  uncovered(source);
});

test('the sill can have flat steps or a sustained reversal of contrast', () => {
  for (const levels of [
    [210, 210, 210, 165, 165, 165, 165, 125, 125, 125, 125, 125, 125],
    [180, 160, 140, 160, 180, 200, 180, 160, 160, 160, 160, 160, 160],
  ]) {
    const source = painting('no sill');
    for (const [row, shade] of levels.entries()) {
      const y = opening.y + opening.height + row;
      for (let x = outer.x; x < outer.x + outer.width; x++) {
        source.set([shade, shade, shade], (y * dimensions.width + x) * 4);
      }
    }
    const alpha = new Uint8Array(region.width * region.height);
    const area = outer.width * outer.height - opening.width * opening.height;
    assert.equal(recoverMolding(alpha, source, dimensions, region, opening), area);
    assert.equal(alpha[index(100, 196)], 255);
    assert.equal(alpha[index(100, 197)], 0);
  }
});

test('textured wall in all four corners cannot connect separate bars', () => {
  const source = painting('bars');
  for (let y = outer.y; y < outer.y + outer.height; y++) {
    for (let x = outer.x; x < outer.x + outer.width; x++) {
      if (x >= opening.x && x < opening.x + opening.width) continue;
      if (y >= opening.y && y < opening.y + opening.height) continue;
      const shade = (x + y) % 2 ? 50 : 95;
      source.set([shade, shade + 12, shade + 31], (y * dimensions.width + x) * 4);
    }
  }
  uncovered(source);
});

test('the fallback preserves detail when most of the molding is already segmented', () => {
  const alpha = new Uint8Array(region.width * region.height);
  for (let i = 0; i < alpha.length; i++) {
    const x = region.x + i % region.width, y = region.y + Math.floor(i / region.width);
    if (inside(outer, x, y) && !inside(opening, x, y)) alpha[i] = x === outer.x ? 63 : 255;
  }
  alpha.fill(0, index(94, 36), index(145, 36));
  const original = alpha.slice();
  assert.equal(recoverMolding(alpha, painting('molding'), dimensions, region, opening), 0);
  assert.deepEqual(alpha, original);
});

test('even a molded prop keeps the supplied coverage', async () => {
  const job = await extraction(painting('molding'), undefined, true);
  const matte = new Uint8Array(region.width * region.height * 4);
  matte[0] = 73;
  const { variant } = await job.finish(matte);
  assert.deepEqual(variant!.alpha, matte.filter((_, i) => i % 4 === 0));
});
