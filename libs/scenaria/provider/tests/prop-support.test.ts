import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { prepareLayer } from '../layers.ts';
import { prepareUploadedLayer } from './upload.ts';

const size = { width: 192, height: 144 };
const region = { x: 0, y: 0, ...size };
const signal = new AbortController().signal;
const pixel = (x: number, y: number) => y * size.width + x;

type Fixture = 'wide' | 'tall' | 'angled' | 'highlight' | 'slot'
  | 'detached' | 'floor' | 'shadow' | 'hard-shadow' | 'hole' | 'thin-rim' | 'open-base' | 'split-base'
  | 'projecting-foot' | 'dark-opening' | 'dark-gap' | 'deep-opening' | 'groove' | 'inlay';

function fixture(kind: Fixture, { shade = 20, inlay = [20, 20, 20] } = {}) {
  const alpha = new Uint8Array(size.width * size.height);
  const rgb = Buffer.alloc(alpha.length * 4);
  for (let y = 0; y < size.height; y++) for (let x = 0; x < size.width; x++) {
    const i = pixel(x, y);
    const tall = kind === 'tall';
    const angled = kind === 'angled';
    const shaft = kind === 'projecting-foot' && y < 100;
    const enclosed = kind === 'hole' || kind === 'thin-rim';
    const insideHole = x >= (kind === 'thin-rim' ? 52 : 75) && x < (kind === 'thin-rim' ? 138 : 115)
      && y >= 80 && y < 110;
    const body = enclosed ? x >= 50 && x < 140 && y >= 20 && y < 125 && !insideHole
      : y >= 36 && y < 78 && x >= 54 && x < (tall ? 110 : 140);
    const tail = tall && x >= (y < 78 ? 102 : 116) && x < 125 && y >= 68 && y < 109;
    const bottom = tall ? 125 + Math.floor((x - 92) / 16)
      : angled ? 108 - Math.max(0, Math.floor((x - 92) / 8)) : kind === 'highlight' || kind === 'deep-opening' ? 126 : 106;
    const base = x >= (tall ? 57 : shaft ? 45 : 37) && x < (tall ? 116 : shaft ? 147 : 155)
      && y >= (kind === 'detached' ? 84 : 78) && y < bottom;
    const floor = !enclosed && y >= (kind === 'deep-opening' ? 126 : 106) ? 225 : 211;
    const strip = x >= 109 && x < 119;
    const background = [floor, floor - 3, floor - 7];
    const fade = Math.max(0, (y - 106) / 20);
    const stone = [x < 93 ? 166 : 143, 133, 105];
    const color = body || tail ? [53, 63, 74]
      : enclosed ? (kind === 'thin-rim' && insideHole ? [240, 181, 139] : [211, 208, 204])
      : kind === 'hard-shadow' ? [floor, floor - 3, floor - 7].map(value =>
        y >= 78 && y < 108 && x >= 37 && x < 155 ? value - 40 : value)
      : kind === 'open-base' && x >= 57 && x < 135 && y >= 88 && y < 98 ? background
      : kind === 'split-base' && y === 93 ? background
      : (kind === 'dark-opening' && x >= 57 && x < 135 && y >= 88 && y < 98)
        || (kind === 'dark-gap' && y === 93 && base) ? background.map(v => v - shade)
      : kind === 'deep-opening' && x >= 42 && x < 150 && y >= 114 && y < 120 ? background
      : base && kind === 'groove' && y >= 88 && y <= 90 ? inlay
      : base && kind === 'inlay' && x >= 75 && x < 115 && y >= 87 && y <= 90 ? inlay
      : kind === 'projecting-foot' && base ? [150, 133, 105]
      : base && strip && kind === 'slot' ? background
      : base && strip && kind === 'highlight' ? stone.map((v, c) => Math.round(v + (background[c]! - v) * fade))
      : base && kind !== 'floor' && kind !== 'shadow' ? stone
      : angled && x >= 93 && x < 182 && y >= Math.min(bottom, 101) && y < 112
        ? (x >= 145 && x <= 147 ? [92, 80, 70] : [82, 82, 82])
      : kind === 'shadow' && y >= 78 && y < 108 ? Array(3).fill(floor - Math.max(0, 23 - Math.abs(x - 95) / 3))
      : background;
    rgb.set([...color, 255], i * 4);
    alpha[i] = body || tail ? 255 : 0;
  }
  return { rgb, alpha };
}

async function register(f: ReturnType<typeof fixture>, prior?: Uint8Array) {
  const workflow = prior ? { id: 'flux-variant', version: 'v4' } : { id: 'flux-artwork', version: 'v2' };
  const job = await prepareLayer({ requestId: 'support', workflow,
    operation: { kind: 'regenerate', sourceId: 'reference', prompt: 'One isolated object', dimensions: size, region } },
  'support', async () => ({ source: f.rgb, ...(prior && {
    prior: { sourceId: 'reference', maskId: 'prior', region, alpha: prior },
  }) }), signal);
  const decoded = await sharp(f.rgb, { raw: { ...size, channels: 4 } })
    .resize({ ...job.size, kernel: 'nearest' }).raw().toBuffer();
  const mask = await sharp(f.alpha, { raw: { ...size, channels: 1 } })
    .resize({ ...job.size, kernel: 'nearest' }).greyscale().raw().toBuffer();
  for (let i = 0; i < mask.length; i++) decoded[i * 4 + 3] = mask[i]!;
  const { variant, result, provenance } = await job.finish(decoded);
  assert.ok(variant);
  return { variant, result, provenance };
}

for (const kind of ['wide', 'tall'] as const) test('independent registration restores the bounded ' + kind + ' support', async () => {
  const { result, variant } = await register(fixture(kind));
  const base = pixel(75, kind === 'wide' ? 102 : 120);
  assert.equal(variant.alpha[base], 255);
  assert.deepEqual([...result.rgba.subarray(4 * base, 4 * base + 3)], [...variant.unmasked.subarray(4 * base, 4 * base + 3)]);
  assert.equal(variant.alpha[pixel(35, 97)], 0);
  assert.equal(variant.alpha[pixel(130, 128)], 0);
  assert.ok(variant.effects?.shadow[4 * pixel(75, kind === 'wide' ? 107 : 127) + 3]);
});

test('independent registration stops at the angled material edge before the connected cast shadow', async () => {
  const { variant } = await register(fixture('angled'));
  assert.equal(variant.alpha[pixel(145, 100)], 255);
  assert.equal(variant.alpha[pixel(145, 107)], 0);
  assert.equal(variant.alpha[pixel(147, 107)], 0);
  assert.equal(variant.alpha[pixel(75, 103)], 255);
});

test('a short pale stretch in the lower edge retains the corroborated RGB between measured columns', async () => {
  const { result, variant } = await register(fixture('highlight'));
  for (let x = 109; x < 119; x++) {
    const inside = pixel(x, 123);
    assert.equal(variant.alpha[inside], 255, `missing support at x=${x}`);
    assert.deepEqual([...result.rgba.subarray(4 * inside, 4 * inside + 3)],
      [...variant.unmasked.subarray(4 * inside, 4 * inside + 3)]);
    assert.equal(variant.alpha[pixel(x, 129)], 0);
  }
});

test('a gap without matching material remains transparent', async () => {
  const { variant } = await register(fixture('slot'));
  assert.equal(variant.alpha[pixel(114, 101)], 0);
});

function widePrior(bottom = 106) {
  const { alpha } = fixture('wide');
  for (let y = 78; y < bottom; y++) alpha.fill(255, pixel(37, y), pixel(155, y));
  return alpha;
}

test('redesign restores a dark, measured support only within the prior coverage', async () => {
  const prior = widePrior();
  for (let y = 93; y < 98; y++) prior.fill(0, pixel(86, y), pixel(95, y));
  const softened = pixel(74, 103);
  prior[softened] = 176;
  const { variant, result, provenance } = await register(fixture('wide'), prior);
  const stone = pixel(75, 103);
  assert.equal(variant.alpha[stone], 255);
  assert.equal(variant.alpha[softened], 176);
  assert.equal(variant.alpha[pixel(90, 96)], 0, 'previous exclusion stays open');
  assert.equal(variant.alpha[pixel(36, 100)], 0);
  assert.equal(variant.alpha[pixel(75, 108)], 0);
  assert.deepEqual([...result.rgba.subarray(4 * stone, 4 * stone + 3)],
    [...variant.unmasked.subarray(4 * stone, 4 * stone + 3)]);
  assert.ok(provenance.settings && 'restoredSupportPixels' in provenance.settings);
  assert.ok(provenance.settings.restoredSupportPixels > 0);
});

test('redesign leaves a measured support excluded by the prior matte transparent', async () => {
  const f = fixture('wide');
  const { variant } = await register(f, f.alpha);
  assert.equal(variant.alpha[pixel(75, 103)], 0);
});

test('redesign does not partially restore a deeper replacement from the old shallow support', async () => {
  const { variant } = await register(fixture('tall'), widePrior(116));
  assert.equal(variant.alpha[pixel(75, 100)], 0);
  assert.equal(variant.alpha[pixel(75, 121)], 0);
});

test('redesign does not truncate a wider support to the old silhouette', async () => {
  const prior = widePrior();
  for (let y = 78; y < 106; y++) {
    prior.fill(0, pixel(37, y), pixel(50, y));
    prior.fill(0, pixel(142, y), pixel(155, y));
  }
  const { variant } = await register(fixture('wide'), prior);
  assert.equal(variant.alpha[pixel(95, 103)], 0);
});

for (const redesign of [false, true]) test(`a newly open support stays open after ${redesign ? 'redesign' : 'registration'}`, async () => {
  const { variant } = await register(fixture('open-base'), redesign ? widePrior() : undefined);
  assert.equal(variant.alpha[pixel(95, 93)], 0);
  assert.equal(variant.alpha[pixel(95, 103)], 255, 'attached lower rail is still recovered');
});

for (const redesign of [false, true]) test(`a solid projecting foot stays attached after ${redesign ? 'redesign' : 'registration'}`, async () => {
  const { variant } = await register(fixture('projecting-foot'), redesign ? widePrior() : undefined);
  for (let y = 100; y <= 105; y++) for (let x = 45; x <= 144; x++) {
    assert.equal(variant.alpha[pixel(x, y)], 255, `missing foot at ${x},${y}`);
  }
  assert.equal(variant.alpha[pixel(96, 108)], 0);
});

for (const shade of [10, 14, 20, 40]) {
  test(`redesign leaves a backdrop opening dimmed by ${shade} levels transparent`, async () => {
    const { variant } = await register(fixture('dark-opening', { shade }), widePrior());
    assert.equal(variant.alpha[pixel(95, 93)], 0);
    assert.equal(variant.alpha[pixel(95, 103)], 255);
  });
  test(`a backdrop row dimmed by ${shade} levels leaves the lower slab detached`, async () => {
    const { variant } = await register(fixture('dark-gap', { shade }));
    assert.equal(variant.alpha[pixel(95, 93)], 0);
    assert.equal(variant.alpha[pixel(95, 103)], 0);
  });
}

test('a dark groove across the plinth keeps the base attached', async () => {
  const { variant } = await register(fixture('groove'));
  assert.equal(variant.alpha[pixel(95, 89)], 255);
  assert.equal(variant.alpha[pixel(95, 103)], 255);
});

for (const inlay of [[20, 20, 20], [150, 148, 145]]) {
  test(`redesign retains the neutral inlay with RGB ${inlay.join(', ')}`, async () => {
    const { result, variant } = await register(fixture('inlay', { inlay }), widePrior());
    const i = pixel(95, 88);
    assert.equal(variant.alpha[i], 255);
    assert.deepEqual([...result.rgba.subarray(i * 4, i * 4 + 3)], [...variant.unmasked.subarray(i * 4, i * 4 + 3)]);
  });
}

test('the prior must support the bottom of a column split by an opening', async () => {
  const { variant } = await register(fixture('deep-opening'), widePrior(114));
  assert.equal(variant.alpha[pixel(95, 103)], 0);
  assert.equal(variant.alpha[pixel(95, 122)], 0);
});

test('prop registration does not cross a single full backdrop row above a detached slab', async () => {
  const { variant } = await register(fixture('split-base'));
  assert.equal(variant.alpha[pixel(95, 88)], 255);
  assert.equal(variant.alpha[pixel(95, 93)], 0);
  assert.equal(variant.alpha[pixel(95, 103)], 0);
});

for (const kind of ['floor', 'hard-shadow', 'detached', 'hole'] as const) test('redesign keeps the omission transparent for ' + kind, async () => {
  const { variant, provenance } = await register(fixture(kind), widePrior());
  assert.equal(variant.alpha[pixel(90, 103)], 0);
  assert.ok(provenance.settings && 'restoredSupportPixels' in provenance.settings);
  assert.equal(provenance.settings.restoredSupportPixels, 0);
});

for (const kind of ['detached', 'floor', 'shadow', 'hard-shadow', 'hole', 'thin-rim'] as const) test('independent registration preserves transparency for ' + kind, async () => {
  const { variant } = await register(fixture(kind));
  assert.equal(variant.alpha[pixel(90, 100)], 0);
});

async function guide(keep: { x: number; y: number }, radius = 2, kind: Fixture = 'wide', remove = { x: 51.5, y: 97.5 }) {
  const { rgb, alpha } = fixture(kind);
  const job = await prepareUploadedLayer({ requestId: 'support-edit', workflow: { id: 'guided-mask', version: 'v2' },
    operation: { kind: 'refine', sourceId: 'generated', maskId: 'prior', dimensions: size,
      marks: [{ mode: 'keep', points: [keep], radius }, { mode: 'remove', points: [remove], radius: 2 }] } },
  'support-edit', async () => ({ source: rgb, prior: { sourceId: 'generated', maskId: 'prior', region, bounds: region, alpha } }), signal);
  return sharp(job.upload.bytes).removeAlpha().raw().toBuffer();
}

test('a Keep seed on the bounded support extends coverage while Remove retains precedence', async () => {
  const guidePixels = await guide({ x: 75.5, y: 98.5 });
  assert.equal(guidePixels[3 * pixel(42, 100) + 1], 255);
  assert.deepEqual([...guidePixels.subarray(3 * pixel(51, 97), 3 * pixel(51, 97) + 3)], [0, 0, 255]);
  assert.equal(guidePixels[3 * pixel(75, 108) + 1], 0);
});

test('a Keep seed outside the bounded support affects only the marked pixels', async () => {
  const guidePixels = await guide({ x: 75.5, y: 110.5 });
  assert.equal(guidePixels[3 * pixel(75, 110) + 1], 255);
  assert.equal(guidePixels[3 * pixel(75, 100) + 1], 0);
});

test('a Keep stroke inside an enclosed opening affects only the marked pixels', async () => {
  const guidePixels = await guide({ x: 92.5, y: 100.5 }, 2, 'hole');
  assert.equal(guidePixels[3 * pixel(92, 100) + 1], 255);
  assert.equal(guidePixels[3 * pixel(106, 100) + 1], 0);
});

test('the edge of a Keep brush can overlap a support without recovering it as a whole', async () => {
  const guidePixels = await guide({ x: 75.5, y: 76.5 }, 4);
  assert.equal(guidePixels[3 * pixel(75, 79) + 1], 255);
  assert.equal(guidePixels[3 * pixel(75, 100) + 1], 0);
});

test('a later Remove can clear the Keep centerline that would recover the support', async () => {
  const seed = { x: 75.5, y: 98.5 };
  const guidePixels = await guide(seed, 2, 'wide', seed);
  assert.deepEqual([...guidePixels.subarray(3 * pixel(75, 98), 3 * pixel(75, 98) + 3)], [0, 0, 255]);
  assert.equal(guidePixels[3 * pixel(75, 104) + 1], 0);
});

test('a Keep seed on an open support extends the material around the opening', async () => {
  const guidePixels = await guide({ x: 75.5, y: 102.5 }, 2, 'open-base');
  assert.equal(guidePixels[3 * pixel(95, 93) + 1], 0);
  assert.equal(guidePixels[3 * pixel(95, 103) + 1], 255);
});

test('a Keep seed on the shaft recovers the attached projecting foot', async () => {
  const guidePixels = await guide({ x: 75.5, y: 90.5 }, 2, 'projecting-foot');
  assert.equal(guidePixels[3 * pixel(95, 104) + 1], 255);
  assert.equal(guidePixels[3 * pixel(95, 107) + 1], 0);
});

test('a Keep seed on a detached slab retains its brush area alone', async () => {
  const guidePixels = await guide({ x: 75.5, y: 102.5 }, 2, 'split-base');
  assert.equal(guidePixels[3 * pixel(75, 102) + 1], 255);
  assert.equal(guidePixels[3 * pixel(95, 103) + 1], 0);
  assert.equal(guidePixels[3 * pixel(75, 88) + 1], 0);
});
