import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { frameDirection } from '../worker/directions.ts';
import { prepareLayer } from '../../../libs/scenaria/provider/layers.ts';
import { lighting } from '../../../libs/scenaria/provider/masks.ts';
import { restorePropSupport } from '../../../libs/scenaria/provider/prop-support.ts';
import { lookupLayer } from '../../../libs/scenaria/provider/workflows.ts';
import { frameRequests, longSides, prepareRequest } from '../tools/trial-requests.ts';
import { cover, paintFrame } from './frame-fixture.ts';

const signal = new AbortController().signal;
const region = { x: 200, y: 100, width: 830, height: 538 }, opening = { x: 295, y: 177, width: 640, height: 384 };
const concept = 'Moonlit harbor at night, hand-painted gouache style. A weathered driftwood frame bound with rope.';

test('each written arm adds one thing to the request before it', () => {
  const { today, style, room } = frameRequests('Reel frame', region, opening, concept);
  assert.equal(today, frameDirection('Reel frame', region, opening, concept));
  const lead = ' one isolated, straight-on rectangular reel frame with four complete rails and all outer edges in view. ';
  assert.ok(today.startsWith('Paint' + lead));
  assert.equal(style, 'Hand-painted gouache style game asset illustration of' + today.slice('Paint'.length));
  assert.ok(style.endsWith('\nFrame material and ornament reference: A weathered driftwood frame bound with rope.'));
  const crop = 'In a 830 by 538 crop, place the opening 95 pixels from the left and 77 from the top. '
    + 'Fit the rail thicknesses to the approved margins of 77 top, 95 right, 77 bottom and 95 left pixels. ';
  assert.equal(room, style.replace(crop, 'On a frame 830 wide and 538 tall, make the rails 77 thick at the top, 95 on the right, '
    + '77 at the bottom and 95 on the left. Center the frame with clear empty backdrop between it and every edge of the image, '
    + 'about a tenth of the image on each side. '));
  assert.notEqual(room, style);
});

test('the style is the phrase a prop request would get', () => {
  const opens = (name: string, direction: string) => frameRequests(name, region, opening, direction).style.split(' of one isolated')[0];
  assert.equal(opens('Reel frame', 'A painted jungle temple with a golden frame'), 'Stylized painted game asset illustration');
  assert.equal(opens('', 'Art deco casino lobby with a brass frame'), 'Art deco style game asset illustration');
  assert.equal(opens('Carved jade frame', 'Watercolor bamboo grove'), 'Watercolor style game asset illustration');
  // A name that states its own style wins over the concept's.
  const named = frameRequests('Pixel art copper frame', region, opening, 'Watercolor bamboo grove').style;
  assert.ok(named.startsWith('Game asset illustration of one isolated'));
  assert.ok(named.endsWith('\nApproved frame: Pixel art copper frame.'));
});

test('Kontext is told what to keep and which rails to add', () => {
  const ask = (name: string, lacks?: ('top' | 'bottom')[]) => frameRequests(name, region, opening, concept, lacks).kontext;
  assert.equal(ask('Reel frame'), 'Replace everything around the frame with a plain flat light gray background, also inside its opening. '
    + 'Keep the frame exactly as it is, with the same colors, shading and painted style.');
  assert.equal(ask('A Carved jade frame.', ['bottom']),
    'Replace everything around the carved jade frame with a plain flat light gray background, also inside its opening. '
    + 'Keep the carved jade frame exactly as it is, with the same colors, shading and painted style. '
    + 'Add a matching bottom rail so the frame has four complete rails.');
  assert.ok(ask('...', ['top', 'bottom']).endsWith(' Add matching top and bottom rails so the frame has four complete rails.'));
});

/** A painting as ComfyUI returns it: the segmenter's coverage is its alpha. */
async function painted(rgba: Uint8Array, coverage: Uint8Array, from: { width: number; height: number }, to: { width: number; height: number }) {
  const pixels = new Uint8Array(rgba);
  for (let i = 0; i < coverage.length; i++) pixels[i * 4 + 3] = coverage[i]!;
  return new Uint8Array(await sharp(pixels, { raw: { ...from, channels: 4 } }).resize({ ...to, fit: 'fill', kernel: 'nearest' }).raw().toBuffer());
}

function app(kind: 'frame' | 'prop', prompt: string, dimensions: { width: number; height: number }, crop: typeof region, hole?: typeof region) {
  const source = new Uint8Array(dimensions.width * dimensions.height * 4).fill(255);
  return prepareLayer({ requestId: kind, workflow: { id: 'flux-artwork', version: 'v2' }, seed: 9601,
    operation: { kind: 'regenerate', sourceId: 'concept', dimensions, region: crop, prompt } },
  'same-prefix', async () => ({ source, ...(hole && { opening: hole }) }), signal);
}

test('a Today frame matches the app byte for byte, from the graph to the cutout', async () => {
  const frame = paintFrame();
  // A segmenter's mistakes must come out the same too: lost rail and kept backdrop.
  cover(frame.coverage, frame.render.width, { left: 150, top: 30, right: 200, bottom: 40 }, 0);
  cover(frame.coverage, frame.render.width, { left: 72, top: 62, right: 120, bottom: 90 }, 255);
  const dimensions = { width: 480, height: 336 };
  const prompt = frameRequests('Reel frame', frame.crop, frame.opening, concept).today;
  const theirs = await app('frame', prompt, dimensions, frame.crop, frame.opening);
  const ours = await prepareRequest({ name: 'frame', kind: 'frame', workflow: 'flux-artwork', prompt, seed: 9601,
    longSide: longSides.today, region: frame.crop, opening: frame.opening }, 'same-prefix');
  assert.deepEqual(ours.graph, theirs.graph);
  assert.deepEqual([ours.workflow, ours.size, ours.output, ours.upload], [theirs.workflow, theirs.size, theirs.output, theirs.upload]);
  assert.deepEqual(ours.size, { width: 768, height: 496 });
  const decoded = await painted(frame.rgba, frame.coverage, frame.render, ours.size);
  const expected = await theirs.finish(new Uint8Array(decoded));
  const actual = await ours.finish(new Uint8Array(decoded));
  assert.deepEqual(actual.dimensions, expected.result.dimensions);
  assert.ok(Buffer.from(actual.rgba).equals(Buffer.from(expected.result.rgba)));
  assert.ok(actual.rgba.some((value, i) => i % 4 === 3 && value === 255));
  assert.equal(actual.effects, undefined);
  assert.deepEqual([actual.fit!.columns.length, actual.fit!.rows.length], [frame.crop.width, frame.crop.height]);
});

test('a painting the app rejects is rejected with the same message', async () => {
  const frame = paintFrame();
  cover(frame.coverage, frame.render.width, { left: 40, top: 30, right: 344, bottom: 226 }, 0);
  cover(frame.coverage, frame.render.width, { left: 40, top: 30, right: 80, bottom: 226 }, 255);
  const theirs = await app('frame', 'A frame', { width: 480, height: 336 }, frame.crop, frame.opening);
  const ours = await prepareRequest({ name: 'frame', kind: 'frame', workflow: 'flux-artwork', prompt: 'A frame', seed: 9601,
    longSide: 768, region: frame.crop, opening: frame.opening }, 'same-prefix');
  const decoded = await painted(frame.rgba, frame.coverage, frame.render, ours.size);
  const message = /no measurable four-sided opening/;
  await assert.rejects(theirs.finish(new Uint8Array(decoded)), message);
  await assert.rejects(ours.finish(new Uint8Array(decoded)), message);
});

const propRegion = { x: 16, y: 120, width: 120, height: 200 };
function paintProp(width: number, height: number) {
  const rgba = new Uint8Array(width * height * 4), coverage = new Uint8Array(width * height);
  for (let i = 0; i < coverage.length; i++) {
    const x = i % width / width, y = Math.floor(i / width) / height;
    const body = Math.hypot((x - .5) / .3, (y - .45) / .35) < 1 || (x > .3 && x < .7 && y >= .78 && y < .9);
    rgba.set(body ? [120 + Math.round(60 * x), 84, 52, 255] : [200, 200, 200, 255], i * 4);
    coverage[i] = body ? 255 : 0;
  }
  return { rgba, coverage };
}

test('a prop painted at the app\'s size matches the app byte for byte', async () => {
  const dimensions = { width: 480, height: 336 }, prompt = 'Stylized painted game asset illustration of a bronze urn.';
  const theirs = await app('prop', prompt, dimensions, propRegion);
  const ours = await prepareRequest({ name: 'prop', kind: 'prop', workflow: 'flux-artwork', prompt, seed: 9601,
    longSide: 768, region: propRegion }, 'same-prefix');
  assert.deepEqual(ours.graph, theirs.graph);
  assert.deepEqual(ours.size, theirs.size);
  const { rgba, coverage } = paintProp(ours.size.width, ours.size.height);
  const decoded = await painted(rgba, coverage, ours.size, ours.size);
  const expected = await theirs.finish(new Uint8Array(decoded));
  const actual = await ours.finish(new Uint8Array(decoded));
  assert.ok(Buffer.from(actual.rgba).equals(Buffer.from(expected.result.rgba)));
  assert.ok(Buffer.from(actual.effects!.shadow).equals(Buffer.from(expected.variant!.effects!.shadow)));
  assert.ok(Buffer.from(actual.effects!.glow).equals(Buffer.from(expected.variant!.effects!.glow)));
  assert.equal(actual.fit, undefined);
  await assert.rejects(ours.finish(new Uint8Array(decoded.length).fill(255)), /no usable single silhouette/);
});

test('the painting size is an input and the cutout keeps the approved size', async () => {
  const frame = paintFrame();
  const sizes = await Promise.all([768, 960].map(async longSide => {
    const job = await prepareRequest({ name: 'frame', kind: 'frame', workflow: 'flux-artwork', prompt: 'A frame', seed: 9602,
      longSide, region: frame.crop, opening: frame.opening }, 'room');
    assert.deepEqual(job.graph['5']!.inputs, { ...job.size, batch_size: 1 });
    const done = await job.finish(await painted(frame.rgba, frame.coverage, frame.render, job.size));
    assert.deepEqual(done.dimensions, { width: frame.crop.width, height: frame.crop.height });
    return job.size;
  }));
  assert.deepEqual(sizes, [{ width: 768, height: 496 }, { width: 960, height: 624 }]);
});

test('Kontext sees the plain crop of the source picture, or a wider one', async () => {
  const dimensions = { width: 480, height: 336 }, frame = paintFrame();
  const rgba = new Uint8Array(dimensions.width * dimensions.height * 4);
  for (let i = 0; i < rgba.length / 4; i++) rgba.set([i % dimensions.width % 256, Math.floor(i / dimensions.width) % 256, 90, 255], i * 4);
  const source = { dimensions, rgba };
  const run = { name: 'frame', kind: 'frame' as const, workflow: 'flux-kontext' as const, prompt: 'Keep the frame.', seed: 9601,
    longSide: longSides.kontext, region: frame.crop, opening: frame.opening };
  const job = await prepareRequest({ ...run, source }, 'crop');
  assert.deepEqual(job.workflow, { id: 'flux-kontext', version: 'v1' });
  assert.deepEqual(job.size, { width: 1024, height: 672 });
  const entry = lookupLayer(job.workflow)!;
  assert.deepEqual(job.graph, entry.graph({ seed: 9601, dimensions: job.size, model: entry.model, settings: entry.settings,
    prompt: 'Keep the frame.' }, 'crop'));
  assert.equal(job.graph['9']!.inputs.image, job.upload!.image);
  const { x, y, width, height } = frame.crop;
  const expected = await sharp(rgba, { raw: { ...dimensions, channels: 4 } }).extract({ left: x, top: y, width, height })
    .resize({ ...job.size, fit: 'fill' }).raw().toBuffer();
  assert.ok((await sharp(job.upload!.bytes).raw().toBuffer()).equals(expected));
  // A wider view changes what is painted, not where the frame is fitted.
  const reference = { x: 0, y: 8, width: 480, height: 320 };
  const padded = await prepareRequest({ ...run, reference, source }, 'crop');
  assert.deepEqual(padded.size, { width: 1024, height: 688 });
  const done = await padded.finish(await painted(frame.rgba, frame.coverage, frame.render, padded.size));
  assert.deepEqual(done.dimensions, { width, height });
  await assert.rejects(prepareRequest(run, 'crop'), /needs the source picture/);
  await assert.rejects(prepareRequest({ ...run, workflow: 'flux-artwork', reference }, 'crop'), /Only Kontext/);
  await assert.rejects(prepareRequest({ ...run, kind: 'prop' }, 'crop'), /A frame needs an opening/);
});

test('a prop at a larger size keeps its region, with either workflow', async () => {
  const dimensions = { width: 480, height: 336 };
  const picture = new Uint8Array(dimensions.width * dimensions.height * 4);
  for (let i = 0; i < picture.length / 4; i++) picture.set([i % dimensions.width % 256, Math.floor(i / dimensions.width) % 256, 90, 255], i * 4);
  const source = { dimensions, rgba: picture };
  const output = { width: propRegion.width, height: propRegion.height };
  for (const [workflow, longSide, size] of [['flux-artwork', 960, { width: 576, height: 960 }],
    ['flux-kontext', 1024, { width: 608, height: 1024 }]] as const) {
    const run = { name: 'prop', kind: 'prop' as const, workflow, prompt: 'A bronze urn.', seed: 9602, longSide, region: propRegion };
    const job = await prepareRequest({ ...run, source }, 'prop');
    assert.deepEqual(job.size, size);
    const entry = lookupLayer(job.workflow)!;
    assert.deepEqual(job.graph, entry.graph({ seed: 9602, dimensions: size, model: entry.model, settings: entry.settings,
      prompt: 'A bronze urn.' }, 'prop'));
    if (workflow === 'flux-kontext') {
      // The plain crop of the prop's own region, at the painting's size.
      const crop = await sharp(picture, { raw: { ...dimensions, channels: 4 } })
        .extract({ left: propRegion.x, top: propRegion.y, ...output }).resize({ ...size, fit: 'fill' }).raw().toBuffer();
      assert.equal(job.graph['9']!.inputs.image, job.upload!.image);
      assert.ok((await sharp(job.upload!.bytes).raw().toBuffer()).equals(crop));
    } else assert.equal(job.upload, undefined);
    const { rgba, coverage } = paintProp(size.width, size.height);
    const decoded = await painted(rgba, coverage, size, size);
    const done = await job.finish(new Uint8Array(decoded));
    assert.deepEqual(done.dimensions, output);
    // The painting and its coverage scaled to the region, then the app's support, shadow and glow.
    const colour = await sharp(rgba, { raw: { ...size, channels: 4 } }).resize({ ...output, fit: 'fill' }).raw().toBuffer();
    const alpha = new Uint8Array(await sharp(coverage, { raw: { ...size, channels: 1 } })
      .resize({ ...output, fit: 'fill' }).greyscale().raw().toBuffer());
    restorePropSupport(alpha, new Uint8Array(colour), output);
    assert.ok(alpha.includes(0) && alpha.includes(255));
    const expected = new Uint8Array(colour);
    for (let i = 0; i < alpha.length; i++) expected[i * 4 + 3] = alpha[i]!;
    assert.ok(Buffer.from(done.rgba).equals(Buffer.from(expected)));
    const effects = await lighting(alpha, output);
    assert.ok(Buffer.from(done.effects!.shadow).equals(Buffer.from(effects.shadow)));
    assert.ok(Buffer.from(done.effects!.glow).equals(Buffer.from(effects.glow)));
    assert.ok(done.effects!.shadow.some((value, i) => i % 4 === 3 && value > 0));
    assert.equal(done.fit, undefined);
    await assert.rejects(job.finish(new Uint8Array(decoded.length).fill(255)), /no usable single silhouette/);
    // A view of another shape would squeeze the prop into its region.
    await assert.rejects(prepareRequest({ ...run, workflow: 'flux-kontext', reference: { x: 0, y: 8, width: 480, height: 320 }, source },
      'prop'), /painted from its own region/);
  }
});

test('the app never imports the trial runner', () => {
  const root = resolve(import.meta.dirname, '..');
  const files = globSync(['{api,hosted,studio,worker}/**/*.{ts,tsx}', '../../libs/scenaria/**/*.{ts,tsx}'], { cwd: root })
    .filter(file => !file.split(/[\\/]/).includes('node_modules'));
  assert.ok(files.length > 20 && files.some(file => file.endsWith('directions.ts')));
  const importers = files.filter(file => /trial-requests/.test(readFileSync(join(root, file), 'utf8')));
  assert.deepEqual(importers, []);
});
