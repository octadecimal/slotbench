import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { designGuide, matchesDesign } from '../design.ts';
import { prepareLayer } from '../layers.ts';
import { prepareUploadedLayer } from './upload.ts';
import { lighting } from '../masks.ts';
import { selectLayerWorkflow } from '../workflows.ts';

const region = { x: 7, y: 11, width: 128, height: 96 };
const dimensions = { width: 152, height: 120 };
const prompt = 'Redesign the instrument with two separate adjustment wheels and a ribbed casing.';
const operation = { kind: 'regenerate', prompt, dimensions, region, sourceId: 'painting' };
const signal = new AbortController().signal;
const reference = { sourceId: 'painting', maskId: 'selected', region };
const prior = { ...reference, alpha: new Uint8Array(region.width * region.height) };

function scene(background: number) {
  const data = Buffer.alloc(dimensions.width * dimensions.height * 4);
  for (let i = 0; i < data.length; i += 4) data.set([background, background, background, 255], i);
  for (let y = 0; y < region.height; y++) for (let x = 0; x < region.width; x++) {
    const tube = x >= 16 && x < 112 && Math.abs(y - (70 - x / 2)) < 5;
    const stand = x >= 60 && x < 68 && y >= 38 && y < 80;
    const foot = x >= 40 && x < 88 && y >= 80 && y < 88;
    if (tube || stand || foot) {
      prior.alpha[y * region.width + x] = 255;
      data.set([48, 48, 48, 255], 4 * ((y + region.y) * dimensions.width + x + region.x));
    }
  }
  return data;
}

const prepare = (source: Buffer, workflow = selectLayerWorkflow('regenerate'), mask = prior) =>
  prepareUploadedLayer({ requestId: 'design', seed: 42, workflow, operation }, 'proof',
    async () => ({ source, prior: mask }), signal);

test('selected coverage isolates the raised instrument and foot from scenery at higher resolution', async () => {
  const a = scene(0), b = scene(255);
  const old = { id: 'flux-variant', version: 'v2' };
  const oldA = await prepare(a, old), oldB = await prepare(b, old);
  const first = await prepare(a), second = await prepare(b);
  const decode = (bytes: Uint8Array) => sharp(bytes).greyscale().raw().toBuffer();
  const delta = (left: Buffer, right: Buffer) => left.reduce((n, v, i) => n + Number(v !== right[i]), 0);
  const before = delta(await decode(oldA.upload.bytes), await decode(oldB.upload.bytes));
  const pixels = await decode(first.upload.bytes);
  const after = delta(pixels, await decode(second.upload.bytes));
  assert.ok(before > oldA.size.width * oldA.size.height * .75);
  assert.equal(after, 0);
  assert.deepEqual(first.size, { width: 768, height: 576 });
  assert.deepEqual(first.workflow, { id: 'flux-variant', version: 'v4' });
  const dark = (x: number, y: number) => pixels[(y * 6 + 3) * 768 + x * 6 + 3]! < 120;
  const center = (x: number) => {
    const rows = Array.from({length: 96}, (_, y) => y).filter(y => dark(x, y));
    return (rows[0]! + rows.at(-1)!) / 2;
  };
  const slope = (center(104) - center(24)) / 80;
  const footWidth = Array.from({ length: region.width }, (_, x) => x).filter(x => dark(x, 87)).length;
  assert.equal(slope, -.5);
  assert.equal(footWidth, 48);
  assert.deepEqual([dark(39, 87), dark(40, 87), dark(87, 87), dark(88, 87), dark(64, 88)],
    [false, true, true, false, false]);
  const positive = String(first.graph['2']!.inputs.text);
  assert.ok(positive.startsWith(prompt + '\n'));
  assert.match(positive, /angle/);
  assert.match(positive, /base/);
  assert.equal(first.graph['4']!.inputs.text, '');
  const { provenance } = await first.finish(Buffer.alloc(768 * 576 * 4, 255));
  assert.deepEqual(provenance.operation, operation);
  assert.ok(provenance.settings && 'positivePrompt' in provenance.settings);
  assert.equal(provenance.settings.positivePrompt, positive);
  assert.equal(provenance.settings.referenceMaskId, prior.maskId);
  assert.equal(provenance.seed, 42);
  assert.deepEqual(first.graph, second.graph);
  console.log({ before, after, slope, footWidth, render: first.size });
});

test('soft edges blend once against a contrasting neutral without modifying the source', () => {
  const region = { x: 0, y: 0, width: 3, height: 1 };
  const source = Buffer.from([255, 255, 255, 255, 192, 128, 64, 255, 0, 0, 0, 255]);
  const { pixels, backdrop } = designGuide(source, reference.sourceId, region,
    { ...reference, region, alpha: Buffer.of(255, 128, 0) });
  assert.equal(backdrop, 64);
  assert.deepEqual([...pixels], [255, 255, 255, 255, 128, 96, 64, 255, 64, 64, 64, 255]);
  assert.equal(source[8], 0);
});

test('prop redesign uploads the masked subject in full color and verifies that setting', async () => {
  const color = [212, 61, 34];
  const source = Buffer.alloc(dimensions.width * dimensions.height * 4);
  for (let i = 0; i < source.length; i += 4) source.set([...color, 255], i);
  const alpha = Buffer.alloc(region.width * region.height);
  for (let y = 24; y < 72; y++) alpha.fill(255, y * region.width + 32, y * region.width + 96);
  const job = await prepare(source, undefined, { ...reference, alpha });
  const rgb = await sharp(job.upload.bytes).removeAlpha().raw().toBuffer();
  const middle = 3 * (288 * job.size.width + 384);
  assert.deepEqual([...rgb.subarray(middle, middle + 3)], color);
  assert.deepEqual([...rgb.subarray(0, 3)], [192, 192, 192]);

  const { provenance } = await job.finish(Buffer.alloc(job.size.width * job.size.height * 4, 255));
  assert.ok(provenance.settings && 'referenceSaturation' in provenance.settings);
  assert.equal(provenance.settings.referenceSaturation, 1);
  assert.ok(matchesDesign(provenance, job.workflow, prompt, reference.maskId));
  const stale = { ...provenance, settings: { ...provenance.settings, referenceSaturation: 0.25 } };
  assert.equal(matchesDesign(stale, job.workflow, prompt, reference.maskId), false);
});

test('prop redesign requires matching nonempty registered coverage', async () => {
  const source = scene(100);
  for (const bad of [{ sourceId: 'other' }, { region: { ...region, x: 4 } },
    { alpha: Buffer.alloc(prior.alpha.length) }, { alpha: Buffer.of(255) }]) {
    await assert.rejects(prepare(source, undefined, { ...prior, ...bad }), { kind: 'failed' });
  }
  await assert.rejects(prepareLayer({ requestId: 'bad', workflow: selectLayerWorkflow('regenerate'), operation },
    'bad', async () => ({ source }), signal), { kind: 'failed' });
});

type SupportFixture = 'steps' | 'soft' | 'sloped' | 'fractional' | 'contact-shadow' | 'crease' | 'rounded'
  | 'iron' | 'midtone' | 'same-tint' | 'same-tint-gap' | 'off-grid' | 'fractional-shadow' | 'fractional-crease'
  | 'native-slope' | 'native-shadow' | 'native-crease' | 'vein' | 'native-gap' | 'diagonal-gap'
  | 'native-ramp' | 'half-edge' | 'dark-slanted-edge' | 'thick-vein' | 'matte-gap'
  | 'steep-gap' | 'thick-steep-gap'
  | 'shoulder' | 'shoulder-gap' | 'one-shoulder'
  | 'shadow' | 'seam' | 'detached' | 'detached-near' | 'detached-lower' | 'fractional-gap'
  | 'tripod' | 'removed' | 'faint';

async function supportFixture(kind: SupportFixture) {
  const source = Buffer.alloc(dimensions.width * dimensions.height * 4);
  for (let i = 0; i < source.length; i += 4) source.set([88, 49, 26, 255], i);
  const oldMask = new Uint8Array(region.width * region.height);
  for (let y = 18; y < 83; y++) for (let x = 24; x < 106; x++) {
    // A broad old foot with holes and scallops along its lower edge.
    if (y < 67 || y < 83 - x % 13 || x < 29) oldMask[y * region.width + x] = 255;
  }
  const job = await prepare(source, undefined, { ...reference, alpha: oldMask });
  const decoded = Buffer.alloc(job.size.width * job.size.height * 4);
  const attached = ['steps', 'soft', 'sloped', 'fractional', 'contact-shadow', 'crease', 'rounded',
    'iron', 'midtone', 'same-tint', 'same-tint-gap', 'off-grid', 'fractional-shadow', 'fractional-crease',
    'native-slope', 'native-shadow', 'native-crease', 'vein', 'native-gap', 'diagonal-gap',
    'shoulder', 'shoulder-gap', 'one-shoulder', 'fractional-gap',
    'native-ramp', 'half-edge', 'dark-slanted-edge', 'thick-vein', 'matte-gap', 'steep-gap', 'thick-steep-gap'].includes(kind);
  for (let j = 0; j < job.size.height; j++) for (let i = 0; i < job.size.width; i++) {
    const x = i * region.width / job.size.width;
    const y = j * region.height / job.size.height;
    const contact = kind === 'sloped' ? 54 + Math.max(0, Math.min(2, (x - 32) / 33))
      : kind === 'off-grid' || kind === 'native-slope' ? 54 + 1 / 3 + Math.max(0, Math.min(2.3, (x - 32) / 29))
      : kind === 'fractional' || kind === 'iron' ? 54 + 1 / 3 : kind === 'tripod' ? 44 : 54;
    const body = y >= 18 && y < contact && x >= 32 && x < 99;
    const legs = kind === 'tripod' && y >= 44 && y < 71 && (x >= 28 && x < 34
      || x >= 58 && x < 64 || x >= 94 && x < 100);
    const shoulder = (kind === 'shoulder' || kind === 'shoulder-gap' || kind === 'one-shoulder') && y >= 51
      && y < (kind === 'shoulder-gap' ? 53 : 54)
      && (x >= 28 && x < 32 || kind !== 'one-shoulder' && x >= 99 && x < 103);
    const right = kind === 'half-edge' ? 103.5 : kind === 'dark-slanted-edge' ? 103.5 - (y - 54) / 4 : 103;
    const top = (y >= contact && y < 63 && x >= 28 && x < right) || shoulder;
    const lower = y >= 63 && (kind === 'rounded'
      ? y < 77 && Math.abs(x - 65) < Math.min(31, 5 + (77 - y) * 3.5)
      : y < 79 && x >= 34 && x < 96);
    const background = kind === 'dark-slanted-edge' ? [67, 65, 63, 0] : kind === 'native-slope' ? [192, 192, 192, 0]
      : kind === 'midtone' ? [150, 150, 150, 0] : [167, 166, 163, 0];
    let pixel = background;
    if (body || legs) {
      const sameTint = kind === 'same-tint' || kind === 'same-tint-gap';
      const tint = sameTint ? background.slice(0, 3)
        : kind === 'midtone' ? [40, 175, 255] : kind === 'native-slope' ? [48, 48, 48]
        : kind === 'iron' ? [48, 47, 46] : kind === 'dark-slanted-edge' ? [10, 12, 15] : [38, 52, 71];
      pixel = [...tint, (sameTint || kind === 'soft' || kind === 'midtone') && y >= 53 ? 140 : 255];
    }
    else if (kind === 'seam' && y >= 54 && y < 56) pixel = [222, 216, 203, 0];
    else if (kind === 'shadow' && (top || lower)) pixel = [120, 118, 116, 0];
    else if (kind === 'detached' && lower) pixel = [222, 216, 203, 0];
    else if (kind === 'detached-near' && (top && y >= 55 || lower)) pixel = [222, 216, 203, 0];
    else if (kind === 'detached-lower' && top) pixel = [235, 228, 207, 0];
    else if (kind === 'detached-lower' && lower && y >= 64) pixel = [221, 211, 186, 0];
    else if (kind === 'faint' && (top || lower)) pixel = [175, 174, 171, 0];
    else if (kind === 'same-tint-gap' && y >= 54 && y < 54.5) pixel = background;
    else if (kind === 'fractional-gap' && y >= 63 + 1 / 3 && y < 64 + 1 / 3) pixel = background;
    else if (kind === 'crease' && lower && y < 64 || kind === 'contact-shadow' && top && y < 55
      || kind === 'fractional-crease' && lower && y >= 63 + 1 / 3 && y < 64 + 1 / 3
      || kind === 'fractional-shadow' && top && y >= 54 + 1 / 3 && y < 55 + 1 / 3) {
      pixel = [105, 96, 80, 0];
    } else if (attached) {
      if (top) pixel = kind === 'native-slope' ? [226, 226, 226, 0]
        : kind === 'iron' || kind === 'native-shadow' || kind === 'native-ramp' ? [226, 224, 220, 0] : [235, 228, 207, 0];
      if (lower) pixel = kind === 'native-slope' || kind === 'native-crease' ? [226, 224, 220, 0] : [221, 211, 186, 0];
    }
    const nativeContact = Math.floor(contact * job.size.height / region.height);
    if (kind === 'native-slope' && x >= 32 && x < 99 && j === nativeContact) {
      pixel = [192, 192, 192, 31 + i % 33];
    }
    if (kind === 'native-shadow' && top && j >= 326 && j < 330
      || kind === 'native-crease' && lower && j >= 384 && j < 390) pixel = [105, 104, 102, 0];
    if (kind === 'native-shadow' && top && j === 330 || kind === 'native-crease' && lower && j === 390) {
      pixel = [166, 164, 161, 0];
    }
    if (kind === 'native-gap' && top && j === 330) pixel = background;
    if (kind === 'native-ramp' && top && j >= 326 && j < 331) {
      pixel = [[105, 104, 102, 0], [105, 104, 102, 0], [130, 129, 126, 0], [158, 157, 154, 0], [176, 175, 172, 0]][j - 326]!;
    }
    if (kind === 'matte-gap' && top && y >= 54 && y < 55) pixel = [167, 166, 163, 30];
    if ((kind === 'vein' || kind === 'diagonal-gap') && lower && j === 391 + Math.floor((i - 204) / 12)) {
      pixel = kind === 'vein' ? [169, 168, 165, 0] : background;
    }
    const steepVein = 386 + Math.floor((i - 204) / 5);
    if (lower && j >= steepVein && j < steepVein + (kind === 'steep-gap' ? 1 : 2)) {
      if (kind === 'thick-vein') pixel = [169, 168, 165, 0];
      if (kind === 'steep-gap' || kind === 'thick-steep-gap') pixel = background;
    }
    decoded.set(pixel, (j * job.size.width + i) * 4);
  }
  const render = { raw: { ...job.size, channels: 1 as const } };
  const coverage = decoded.filter((_, i) => i % 4 === 3);
  const output = { width: region.width, height: region.height, fit: 'fill' as const };
  const sampledAlpha = await sharp(coverage, render).resize(output).greyscale().raw().toBuffer();
  const rgb = Buffer.from(decoded);
  for (let i = 3; i < rgb.length; i += 4) rgb[i] = 255;
  const sampledRgb = await sharp(rgb, { raw: { ...job.size, channels: 4 } }).resize(output).raw().toBuffer();
  return { ...(await job.finish(decoded)), oldMask, sampledAlpha, sampledRgb };
}

test('generated steps extend coverage and move the lighting contact to the new foot', async () => {
  const current = await supportFixture('steps');
  const { variant, provenance, result, oldMask, sampledAlpha, sampledRgb } = current;
  assert.ok(variant);
  const at = (x: number, y: number) => y * region.width + x;
  assert.equal(oldMask[at(64, 74)], 0, 'the new support crosses a scallop in the old foot');
  assert.equal(variant.alpha[at(64, 74)], 255, 'generated lower step is visible');
  assert.equal(sampledAlpha[at(64, 74)], 0);
  assert.equal(variant.alpha[at(30, 58)], 255, 'generated upper step is wider than the lower step');
  assert.equal(variant.alpha[at(30, 74)], 0, 'old support does not leak beside the new contour');
  assert.equal(variant.alpha[at(60, 82)], 0, 'old support does not extend the new foot');
  assert.equal(variant.alpha[at(60, 51)], sampledAlpha[at(60, 51)], 'body coverage is preserved');
  assert.deepEqual([...result.rgba.subarray(4 * at(64, 72), 4 * at(64, 72) + 4)], [221, 211, 186, 255]);
  assert.deepEqual(variant.unmasked, sampledRgb, 'generated RGB is preserved everywhere for Keep');
  assert.ok(variant.effects);
  assert.ok(variant.effects.shadow[4 * at(64, 79) + 3]! > 0);
  assert.deepEqual(variant.effects, await lighting(variant.alpha, region));
  assert.equal(provenance.processing, 'design-v2');
  assert.deepEqual(provenance.workflow, { id: 'flux-variant', version: 'v4' });
  assert.deepEqual(provenance.settings && 'referenceMaskId' in provenance.settings && provenance.settings.referenceMaskId,
    reference.maskId);
  assert.equal(provenance.settings && 'restoredSupportPixels' in provenance.settings && provenance.settings.restoredSupportPixels,
    variant.alpha.reduce((n, alpha, i) => n + Number(alpha > sampledAlpha[i]!), 0));
});

for (const kind of ['soft', 'sloped', 'fractional', 'contact-shadow', 'iron', 'midtone', 'same-tint', 'off-grid',
  'fractional-shadow', 'native-slope', 'native-shadow', 'native-ramp', 'half-edge', 'dark-slanted-edge'] as const) {
  test(`${kind} contact has continuous coverage between generated body and recovered steps`, async () => {
    const { variant } = await supportFixture(kind);
    assert.ok(variant);
    for (let y = 52; y <= 57; y++) for (let x = 35; x <= 95; x++) {
      assert.ok(variant.alpha[y * region.width + x]! >= 245, `transparent pixel at ${x},${y}`);
    }
    assert.equal(variant.alpha[54 * region.width + 23], 0);
    assert.equal(variant.alpha[74 * region.width + 64], 255);
  });
}

for (const kind of ['crease', 'fractional-crease', 'native-crease', 'vein', 'thick-vein'] as const) test(`an aligned lower step joins across a ${kind}`, async () => {
  const { variant } = await supportFixture(kind);
  assert.ok(variant);
  for (let y = 60; y <= 74; y++) assert.equal(variant.alpha[y * region.width + 64], 255, `coverage at row ${y}`);
  assert.equal(variant.alpha[63 * region.width + 30], 0);
});

test('bright shoulders of the attached top step are visible beside the body', async () => {
  const { variant } = await supportFixture('shoulder');
  assert.ok(variant);
  assert.equal(variant.alpha[52 * region.width + 30], 255);
  assert.equal(variant.alpha[52 * region.width + 100], 255);
  assert.equal(variant.alpha[52 * region.width + 25], 0);
});

test('floating shoulder patches do not join across a backdrop gap', async () => {
  const { variant } = await supportFixture('shoulder-gap');
  assert.ok(variant);
  assert.equal(variant.alpha[52 * region.width + 30], 0);
  assert.equal(variant.alpha[52 * region.width + 100], 0);
  assert.equal(variant.alpha[58 * region.width + 30], 255);
});

test('a one-sided shoulder remains available for Keep when the opposite edge is ambiguous', async () => {
  const { variant } = await supportFixture('one-shoulder');
  assert.ok(variant);
  assert.equal(variant.alpha[52 * region.width + 30], 0);
  assert.ok(variant.unmasked[4 * (52 * region.width + 30)]! > 220);
  assert.equal(variant.alpha[58 * region.width + 30], 255);
});

test('a centered curved foot can taper below half the contact width', async () => {
  const { variant } = await supportFixture('rounded');
  assert.ok(variant);
  assert.equal(variant.alpha[75 * region.width + 65], 255);
  assert.equal(variant.alpha[75 * region.width + 47], 0);
  assert.equal(variant.alpha[80 * region.width + 65], 0);
});

test('a broad shallow ellipse retains its centered lowest row', async () => {
  const size = { width: 480, height: 128 };
  const crop = { x: 0, y: 0, ...size };
  const source = Buffer.alloc(crop.width * crop.height * 4, 255);
  const old = new Uint8Array(crop.width * crop.height);
  for (let y = 12; y < 110; y++) old.fill(255, y * crop.width + 35, y * crop.width + 445);
  const job = await prepareLayer({ requestId: 'ellipse', workflow: selectLayerWorkflow('regenerate'),
    operation: { ...operation, dimensions: size, region: crop } }, 'ellipse',
  async () => ({ source, prior: { ...reference, region: crop, alpha: old } }), signal);
  const decoded = Buffer.alloc(job.size.width * job.size.height * 4);
  for (let j = 0; j < job.size.height; j++) for (let i = 0; i < job.size.width; i++) {
    const x = i * crop.width / job.size.width, y = j * crop.height / job.size.height;
    const body = y >= 20 && y < 68 && x >= 58 && x < 422;
    const base = y >= 68 && y < 104 && Math.abs(x - 240) < 200 * Math.sqrt(1 - (Math.max(0, y - 89) / 15) ** 2);
    decoded.set(body ? [48, 47, 46, 255] : base ? [226, 224, 220, 0] : [167, 166, 163, 0],
      4 * (j * job.size.width + i));
  }
  const { variant } = await job.finish(decoded);
  assert.ok(variant);
  assert.equal(variant.alpha[103 * crop.width + 240], 255);
  assert.equal(variant.alpha[103 * crop.width + 140], 0);
  assert.equal(variant.alpha[108 * crop.width + 240], 0);
});

test('a narrow backdrop gap still excludes a detached lower slab', async () => {
  const { variant } = await supportFixture('detached-lower');
  assert.ok(variant);
  assert.equal(variant.alpha[60 * region.width + 64], 255);
  assert.equal(variant.alpha[63 * region.width + 64], 0);
  assert.equal(variant.alpha[69 * region.width + 64], 0);
});

test('resampling a fractional backdrop gap does not join the detached lower slab', async () => {
  const { variant } = await supportFixture('fractional-gap');
  assert.ok(variant);
  assert.equal(variant.alpha[61 * region.width + 64], 255);
  assert.equal(variant.alpha[69 * region.width + 64], 0);
});

for (const kind of ['diagonal-gap', 'steep-gap', 'thick-steep-gap'] as const) test(`a ${kind} separates the lower slab`, async () => {
  const { variant } = await supportFixture(kind);
  assert.ok(variant);
  assert.equal(variant.alpha[61 * region.width + 64], 255);
  assert.equal(variant.alpha[74 * region.width + 64], 0);
});

for (const kind of ['shadow', 'seam', 'detached', 'detached-near', 'same-tint-gap', 'native-gap', 'matte-gap',
  'tripod', 'removed', 'faint'] as const) {
  test(`weak or absent support (${kind}) retains the segmentation and lighting`, async () => {
    const { variant, sampledAlpha, sampledRgb } = await supportFixture(kind);
    assert.ok(variant);
    assert.deepEqual(variant.alpha, sampledAlpha);
    assert.deepEqual(variant.unmasked, sampledRgb);
    assert.deepEqual(variant.effects, await lighting(sampledAlpha, region));
  });
}

for (const gap of [57, 57.5]) test(`a full backdrop row starting at ${gap} leaves the lower slab detached`, async () => {
  const source = Buffer.alloc(dimensions.width * dimensions.height * 4, 255);
  const alpha = new Uint8Array(region.width * region.height);
  for (let y = 18; y < 80; y++) alpha.fill(255, y * region.width + 26, y * region.width + 104);
  const job = await prepare(source, undefined, { ...reference, alpha });
  const decoded = Buffer.alloc(job.size.width * job.size.height * 4);
  for (let v = 0; v < job.size.height; v++) for (let u = 0; u < job.size.width; u++) {
    const x = Math.floor(u * region.width / job.size.width);
    const y = v * region.height / job.size.height;
    const body = y >= 18 && y < 54 && x >= 32 && x < 99;
    const support = x >= 28 && x < 103 && y >= 54 && y < 79 && (y < gap || y >= gap + 1);
    const color = body ? [38, 52, 71, 255] : support ? [235, 218, 185, 0] : [167, 166, 163, 0];
    decoded.set(color, 4 * (v * job.size.width + u));
  }
  const { variant } = await job.finish(decoded);
  assert.ok(variant);
  assert.equal(variant.alpha[68 * region.width + 64], 0);
});
