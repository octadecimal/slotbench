import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import sharp from 'sharp';
import { assessFrame } from '../../assessment/index.ts';
import { OperationInput, OperationResult } from '../../contracts/index.ts';
import { createComfyProvider, selectLayerWorkflow, selectRepairWorkflow } from '../index.ts';
import { endpoint } from './endpoint.ts';

const model = 'flux1-dev-fp8.safetensors';
const dimensions = { width: 64, height: 48 };
const region = { x: 11, y: 13, width: 24, height: 16 };
const opening = { x: 20, y: 19, width: 6, height: 4 };
const scene = { sourceId: 'approved-concept', dimensions };
const signal = new AbortController().signal;
const scenery = OperationInput.parse({
  requestId: 'new-scenery', seed: 31, workflow: { id: 'flux-scenery', version: 'v1' },
  operation: { ...scene, kind: 'inpaint', regions: [region], prompt: 'Empty cove, unobstructed dock, teal moonlight' },
});
const artwork = OperationInput.parse({
  requestId: 'new-artwork', seed: 32, workflow: { id: 'flux-artwork', version: 'v2' },
  operation: { ...scene, kind: 'regenerate', region, prompt: 'One isolated brass lantern on plain gray' },
});

function pixels(size: typeof dimensions, rgb: number, alpha = 255) {
  const rgba = new Uint8Array(size.width * size.height * 4);
  for (let offset = 0; offset < rgba.length; offset += 4) rgba.set([rgb, rgb + 1, rgb + 2, alpha], offset);
  return rgba;
}

const encode = (rgba: Uint8Array, size: typeof dimensions) => sharp(rgba, { raw: { ...size, channels: 4 } }).png().toBuffer();
const settings = { steps: 20, guidance: 3.5, cfg: 1, sampler: 'euler', scheduler: 'simple', denoise: 1 };

test('plate-first and repair selectors retain their distinct strategies', () => {
  assert.deepEqual(selectLayerWorkflow('inpaint', scenery.workflow), scenery.workflow);
  assert.deepEqual(selectLayerWorkflow('regenerate', artwork.workflow), artwork.workflow);
  assert.deepEqual(selectLayerWorkflow('regenerate', artwork.workflow, 'latest'), artwork.workflow);
  assert.throws(() => selectLayerWorkflow('reconstruct', scenery.workflow), { kind: 'failed' });
  assert.throws(() => selectLayerWorkflow('inpaint', artwork.workflow), { kind: 'failed' });
  assert.deepEqual(selectLayerWorkflow('inpaint'), { id: 'flux-empty', version: 'v2' });
  assert.deepEqual(selectLayerWorkflow('reconstruct'), { id: 'flux-plate', version: 'v6' });
  assert.deepEqual(selectLayerWorkflow('regenerate'), { id: 'flux-variant', version: 'v4' });
  assert.deepEqual(selectRepairWorkflow(), { id: 'flux-variant', version: 'v1' });
});

async function generate(t: TestContext, request: OperationInput,
  png: Buffer, concept: Uint8Array, render: typeof dimensions, frameOpening?: typeof opening) {
  const { origin, submitted, requests } = await endpoint(t, png, model);
  let resolutions = 0;
  const provider = createComfyProvider(origin, { resolve: async (operation, cancellation) => {
    assert.deepEqual(operation, request.operation);
    assert.equal(cancellation, signal);
    resolutions++;
    return { source: concept, ...(frameOpening && { opening: frameOpening }) };
  } });
  const result = await provider.run(request, signal);
  assert.equal(resolutions, 1);
  assert.ok(requests.every(({ pathname }) => !['/upload/image', '/object_info/LoadImage'].includes(pathname)));
  const { prompt: graph } = await submitted;
  assert.ok(Object.values(graph).every(node =>
    !['LoadImage', 'VAEEncode', 'SetLatentNoiseMask'].includes(node.class_type)));
  assert.deepEqual(graph['5'], { class_type: 'EmptySD3LatentImage', inputs: { ...render, batch_size: 1 } });
  assert.deepEqual(graph['6']?.inputs.latent_image, ['5', 0]);
  assert.equal(graph['6']?.inputs.denoise, 1);
  assert.equal(graph['6']?.inputs.seed, request.seed);
  assert.ok(graph['2'] && 'prompt' in request.operation);
  assert.equal(graph['2'].inputs.text, request.operation.prompt);
  assert.deepEqual(OperationResult.parse(result), result);
  const layer = result.layer!;
  assert.deepEqual(layer.operation, request.operation);
  assert.deepEqual(result.workflow, request.workflow);
  assert.equal(layer.seed, request.seed);
  assert.deepEqual(layer.settings, settings);
  assert.deepEqual(layer.original, png);
  assert.equal(OperationResult.safeParse({ ...result, layer: { ...layer, conditioningImage: 'invalid' } }).success, false);
  graph['8']!.inputs.filename_prefix = 'normalized';
  return { graph, result, layer };
}

test('full-size scenery is identical across different concept rasters and preserves the approved regions as evidence', async t => {
  const rgba = pixels(dimensions, 49);
  const png = await encode(rgba, dimensions);
  const first = await generate(t, scenery, png, pixels(dimensions, 1), dimensions, opening);
  const second = await generate(t, scenery, png, pixels(dimensions, 200), dimensions, opening);
  assert.deepEqual(first, second);
  assert.deepEqual(first.result.dimensions, dimensions);
  assert.deepEqual(first.result.rgba, rgba);
  assert.deepEqual(first.graph['8']?.inputs.images, ['7', 0]);
  assert.deepEqual(Object.keys(first.graph), ['1', '2', '3', '4', '5', '6', '7', '8']);
  assert.equal(first.layer.variant, undefined);
  assert.equal(first.layer.opening, undefined);
});

for (const frame of [false, true]) {
  test('independent ' + (frame ? 'frame' : 'prop') + ' registers generated RGB and coverage to the approved crop', async t => {
    const request = frame ? OperationInput.parse({ ...artwork,
      operation: { ...artwork.operation, prompt: 'One brass rectangular frame with an open center, plain gray background' },
    }) : artwork;
    const render = { width: 768, height: 512 };
    const rgba = pixels(render, 74, 0);
    for (let y = 96; y < 416; y++) {
      for (let x = 96; x < 672; x++) {
        const clear = frame && x >= 240 && x < 528 && y >= 176 && y < 336;
        rgba[(y * render.width + x) * 4 + 3] = clear ? 0 : x < 192 ? 128 : 255;
      }
    }
    const png = await encode(rgba, render);
    const first = await generate(t, request, png, pixels(dimensions, 1), render, frame ? opening : undefined);
    const second = await generate(t, request, png, pixels(dimensions, 200), render, frame ? opening : undefined);
    assert.deepEqual(first, second);
    const { graph, result, layer } = first;
    assert.equal(graph['10']?.class_type, 'BiRefNetRMBG');
    assert.deepEqual(graph['10']?.inputs.image, ['7', 0]);
    assert.deepEqual(graph['12']?.inputs, { image: ['7', 0], alpha: ['11', 0] });
    assert.deepEqual(graph['8']?.inputs.images, ['12', 0]);
    assert.deepEqual(Object.keys(graph), ['1', '2', '3', '4', '5', '6', '7', '8', '10', '11', '12']);
    const output = { width: region.width, height: region.height };
    const { crop, unmasked, alpha, effects } = layer.variant!;
    assert.deepEqual(layer.render, render);
    assert.equal(layer.segmenter, 'BiRefNet-general');
    assert.deepEqual(crop, { source: dimensions, region, output });
    assert.deepEqual(result.dimensions, output);
    assert.deepEqual(new Uint8Array(unmasked), pixels(output, 74));
    assert.deepEqual(result.rgba.filter((_, index) => index % 4 === 3), new Uint8Array(alpha));
    if (frame) {
      assert.deepEqual(layer.opening, opening);
      for (let y = opening.y; y < opening.y + opening.height; y++) {
        for (let x = opening.x; x < opening.x + opening.width; x++) {
          assert.equal(alpha[(y - region.y) * output.width + x - region.x], 0);
        }
      }
      assert.equal(alpha[8 * output.width + 8], 255);
      assert.equal(effects, undefined);
      const grid = { opening, columns: 3, rows: 2, symbols: Array<string>(6).fill('bell') };
      assert.ok(assessFrame({ crop, frame: result, grid }).findings.every(finding => finding.category !== 'blocked-cell'));
    } else {
      assert.equal(alpha[0], 0);
      assert.equal(alpha[8 * output.width + 4], 128);
      assert.equal(alpha[8 * output.width + 10], 255);
      assert.ok(effects);
      assert.ok(effects.shadow.some(Boolean));
      assert.ok(effects.glow.some(Boolean));
    }
  });
}

test('independent generation still requires resolver validation and installed workflow dependencies', async t => {
  const png = await encode(pixels(dimensions, 49), dimensions);
  const { origin, fake, requests } = await endpoint(t, png, model);
  const provider = createComfyProvider(origin, { resolve: async () => ({ source: pixels(dimensions, 1) }) });
  const denied = createComfyProvider(origin, { resolve: async () => ({ source: pixels(dimensions, 1).subarray(4) }) });
  await assert.rejects(denied.run(scenery, signal), { kind: 'failed', message: 'Expected an opaque source' });
  await assert.rejects(createComfyProvider(origin).run(artwork, signal), { kind: 'failed' });
  assert.deepEqual(requests, []);
  fake.weights = false;
  assert.equal(await provider.probe(scenery.workflow), 'ready');
  assert.equal(await provider.probe(artwork.workflow), 'missing_dependency');
  fake.weights = true;
  assert.equal(await provider.probe(artwork.workflow), 'ready');
  fake.missing = 'EmptySD3LatentImage';
  assert.equal(await provider.probe(scenery.workflow), 'missing_dependency');
  assert.equal(await provider.probe(artwork.workflow), 'missing_dependency');
  assert.equal(await provider.probe({ ...scenery.workflow, version: 'v0' }), 'unknown_workflow');
  assert.ok(requests.every(({ pathname }) => !['/upload/image', '/prompt'].includes(pathname)));
});

test('rejects a scenery response of the wrong size and an artwork opening outside its registered crop', async t => {
  const png = await encode(pixels({ width: 32, height: 32 }, 49), { width: 32, height: 32 });
  const { origin, requests } = await endpoint(t, png, model);
  const provider = createComfyProvider(origin, { resolve: async () => ({
    source: pixels(dimensions, 1), opening: { ...opening, x: region.x - 1 },
  }) });
  await assert.rejects(provider.run(artwork, signal), { kind: 'failed', message: 'Opening must fit inside the crop' });
  assert.deepEqual(requests, []);
  await assert.rejects(provider.run(scenery, signal), { kind: 'failed', message: 'Unexpected workflow format or dimensions' });
});

test('maps an asymmetric generated frame and its real aperture to the approved crop and opening', async t => {
  const dimensions = { width: 192, height: 128 };
  const region = { x: 30, y: 20, width: 120, height: 96 };
  const opening = { x: 48, y: 55, width: 76, height: 40 };
  const output = { width: region.width, height: region.height };
  const render = { width: 768, height: 608 };
  const rgba = pixels(render, 80, 0);
  for (let y = 65; y < 530; y++) {
    for (let x = 75; x < 674; x++) {
      const inset = x >= 180 && x < 610 && y >= 146 && y < 447;
      const crest = x >= 320 && x < 408 && y < 180;
      const rail = !inset || crest;
      const rgb = rail ? [155 + Math.floor(x / 12), 48 + Math.floor(y / 9), 21] : [10, 66, 82];
      rgba.set([...rgb, rail ? 255 : 180], (y * render.width + x) * 4);
    }
  }
  for (let y = 28; y < 65; y++) {
    for (let x = 320; x < 408; x++) rgba.set([193, 53, 21, 255], (y * render.width + x) * 4);
  }
  const png = await encode(rgba, render);
  const request = OperationInput.parse({ ...artwork, operation: { ...artwork.operation, dimensions, region,
    prompt: 'Asymmetric brass frame with blank blue backing and a crest', } });
  const { result, layer } = await generate(t, request, png, pixels(dimensions, 3), render, opening);
  const { alpha, unmasked } = layer.variant!;
  const at = (x: number, y: number) => y * output.width + x;
  const inner = { x: opening.x - region.x, y: opening.y - region.y };
  // Retain the crest below the nominal top rail while removing the adjacent backing.
  assert.equal(alpha[at(52, inner.y - 2)], 255);
  assert.equal(alpha[at(33, inner.y - 2)], 0);
  assert.equal(alpha[at(65, inner.y + 3)], 0);
  // Margin pixels in the original must not keep the actual silhouette inset.
  assert.equal(alpha[at(1, 60)], 255);
  assert.equal(alpha[at(118, 60)], 255);
  assert.equal(alpha[at(52, 1)], 255);
  assert.equal(alpha[at(65, 94)], 255);
  assert.ok(alpha.every((a, i) => a !== 255 || unmasked[i * 4 + 2] === 21));
  assert.deepEqual(result.rgba.filter((_, i) => i % 4 !== 3), unmasked.filter((_, i) => i % 4 !== 3));
  assert.ok(new Set(Array.from({ length: 30 }, (_, y) => unmasked[at(1, y + 34) * 4 + 1])).size > 20);
});

test('rejects a filled matte with no reliable frame opening as a failed artwork result', async t => {
  const render = { width: 768, height: 512 };
  const png = await encode(pixels(render, 74), render);
  const { origin, requests } = await endpoint(t, png, model);
  const provider = createComfyProvider(origin, { resolve: async () => ({ source: pixels(dimensions, 1), opening }) });
  await assert.rejects(provider.run(artwork, signal), {
    kind: 'failed', message: 'Generated frame has no measurable four-sided opening',
  });
  assert.equal(requests.filter(({ pathname }) => pathname === '/prompt').length, 1);
  assert.ok(requests.every(({ pathname }) => pathname !== '/upload/image'));
});

for (const shape of ['noisy', 'rounded'] as const) {
  test('fits the rail consensus around a ' + shape + ' opening without a wide gap or backing stub', async t => {
    const dimensions = { width: 256, height: 192 };
    const region = { x: 12, y: 12, width: 192, height: 144 };
    const opening = { x: 36, y: 65, width: 144, height: 68 };
    const render = { width: 768, height: 576 };
    const rgba = pixels(render, 100, 0);
    for (let y = 40; y < 536; y++) {
      for (let x = 40; x < 728; x++) {
        let panel = x >= 126 && x < 642 && y >= 178 && y < 450;
        if (shape === 'rounded' && panel) {
          const dx = Math.max(0, 192 - x, x - 575);
          const dy = Math.max(0, 244 - y, y - 383);
          panel = dx * dx + dy * dy <= 66 * 66;
        }
        const noisy = shape === 'noisy' && x === 310 && y >= 178 && y < 242;
        rgba.set(panel && !noisy ? [11, 53, 82, 255] : [195, 100, 22, 255], (y * render.width + x) * 4);
      }
    }
    const request = OperationInput.parse({ ...artwork, operation: { ...artwork.operation, dimensions, region } });
    const { layer } = await generate(t, request, await encode(rgba, render), pixels(dimensions, 3), render, opening);
    const { alpha, unmasked } = layer.variant!;
    const top = opening.y - region.y, left = opening.x - region.x;
    const at = (x: number, y: number) => y * region.width + x;
    // The stronger cross-axis contour at a corner or one corrupt column
    // cannot pull the flat majority of the upper rail away from the grid.
    for (let x = 45; x < 147; x++) {
      assert.ok(alpha[at(x, top - 5)]! >= 128, 'upper rail gap exceeds four pixels');
      for (let y = top - 5; y < top; y++) {
        const i = at(x, y);
        assert.ok(alpha[i]! < 128 || unmasked[i * 4]! > 110,
          'opaque backing at ' + x + ',' + y + ' (' + alpha[i] + ' alpha, red ' + unmasked[i * 4] + ')');
      }
    }
    for (let y = top; y < top + opening.height; y++) {
      assert.ok(alpha.subarray(at(left, y), at(left + opening.width, y)).every(a => a === 0));
    }
  });
}

test('rejects an aperture surrounded by rails too thin to fit the approved margins', async t => {
  const render = { width: 768, height: 512 };
  const rgba = pixels(render, 74, 0);
  for (let y = 96; y < 416; y++) {
    for (let x = 96; x < 672; x++) {
      if (y < 100 || y >= 412 || x < 150 || x >= 610) rgba[(y * render.width + x) * 4 + 3] = 255;
    }
  }
  const { origin } = await endpoint(t, await encode(rgba, render), model);
  const provider = createComfyProvider(origin, { resolve: async () => ({ source: pixels(dimensions, 1), opening }) });
  await assert.rejects(provider.run(artwork, signal), {
    kind: 'failed', message: 'Generated frame has no measurable four-sided opening',
  });
});

test('artwork v2 rejects a tiny or competing silhouette after sampling', async t => {
  const render = { width: 768, height: 512 };
  for (const boxes of [
    [{ x: 340, y: 396, width: 90, height: 54 }],
    [{ x: 80, y: 154, width: 240, height: 220 }, { x: 450, y: 164, width: 230, height: 210 }],
  ]) {
    const rgba = pixels(render, 74, 0);
    for (const box of boxes) {
      for (let y = box.y; y < box.y + box.height; y++) {
        for (let x = box.x; x < box.x + box.width; x++) rgba[(y * render.width + x) * 4 + 3] = 255;
      }
    }
    const png = await encode(rgba, render);
    const { origin, requests } = await endpoint(t, png, model);
    const provider = createComfyProvider(origin, { resolve: async () => ({ source: pixels(dimensions, 1) }) });
    await assert.rejects(provider.run(artwork, signal), {
      kind: 'failed', message: 'Generated prop has no usable single silhouette',
    });
    assert.equal(requests.filter(({ pathname }) => pathname === '/prompt').length, 1);
    assert.ok(requests.every(({ pathname }) => pathname !== '/upload/image'));
  }
});

test('artwork v2 preserves a slender connected prop in a small registered crop', async t => {
  const render = { width: 768, height: 512 };
  const rgba = pixels(render, 74, 0);
  for (let y = 50; y < 450; y++) {
    for (let x = 360; x < 393; x++) rgba[(y * render.width + x) * 4 + 3] = 255;
  }
  const png = await encode(rgba, render);
  const { layer } = await generate(t, artwork, png, pixels(dimensions, 1), render);
  const { alpha, unmasked, crop } = layer.variant!;
  assert.deepEqual(crop.region, region);
  assert.deepEqual(crop.output, { width: region.width, height: region.height });
  assert.deepEqual([...unmasked.subarray(0, 4)], [74, 75, 76, 255]);
  assert.ok(alpha.some(a => a >= 128));
  assert.ok(alpha.filter(a => a >= 128).length < alpha.length / 8);
  assert.ok(alpha[8 * region.width + 11]! >= 128);
});

for (const { name, liner, panelColor, bevel } of [
  { name: 'clears connected pale backing', liner: [218, 211, 205], panelColor: [249, 246, 240], bevel: false },
  { name: 'preserves a dark neutral bevel', liner: [160, 158, 154], panelColor: [249, 246, 240], bevel: true },
  { name: 'preserves a pale neutral bevel', liner: [239, 235, 231], panelColor: [167, 165, 161], bevel: true },
]) {
  test('artwork v2 ' + name + ' while preserving ornament and Keep RGB', async t => {
    const dimensions = { width: 192, height: 128 };
    const region = { x: 30, y: 20, width: 144, height: 96 };
    const opening = { x: 52, y: 43, width: 100, height: 52 };
    const render = { width: 768, height: 512 };
    const rgba = pixels(render, 80, 0);
    const ornament = [246, 210, 150];
    const wood = [159, 86, 36];
    for (let y = 40; y < 474; y++) {
      for (let x = 50; x < 718; x++) {
        const panel = x >= 145 && x < 625 && y >= 113 && y < 391;
        const shade = y < 130 || x >= 608;
        const engraving = x >= 335 && x < 400 && y >= 100 && y < 129;
        const rgb = engraving ? ornament : panel ? shade ? liner : panelColor : wood;
        rgba.set([...rgb, 255], (y * render.width + x) * 4);
      }
    }
    const png = await encode(rgba, render);
    const request = OperationInput.parse({ ...artwork, operation: { ...artwork.operation, dimensions, region } });
    const next = await generate(t, request, png, pixels(dimensions, 1), render, opening);
    const after = next.layer.variant!;
    assert.deepEqual(after.crop.region, region);
    assert.deepEqual(next.result.rgba.filter((_, i) => i % 4 !== 3), after.unmasked.filter((_, i) => i % 4 !== 3));
    const visibleTone = ({ unmasked, alpha }: typeof after, tone: number[]) => alpha.reduce((n, a, i) =>
      n + Number(a >= 128 && tone.every((c, k) => Math.abs(unmasked[i * 4 + k]! - c) <= 5)), 0);
    if (bevel) assert.equal(visibleTone(after, liner), 512);
    else {
      const top = opening.y - region.y, right = opening.x - region.x + opening.width;
      const rails = [
        [35, top - 1, 0, -1], [100, top - 1, 0, -1], [right, 40, 1, 0], [right, 60, 1, 0],
      ] as const;
      for (const [x, y, dx, dy] of rails) {
        const start = y * region.width + x, step = dy * region.width + dx;
        const gap = [0, 1, 2, 3].find(distance => after.alpha[start + distance * step]! >= 128);
        assert.ok(gap !== undefined, 'Cleaned rail exceeds the three-pixel gap at ' + x + ',' + y);
        // The sample just inside the registered rail is the original wood,
        // with coverage and Keep RGB following the same adjusted fit.
        const i = start + (gap + 1) * step;
        assert.equal(after.alpha[i], 255);
        assert.deepEqual([...after.unmasked.subarray(i * 4, i * 4 + 3)], wood);
      }
      assert.ok(visibleTone(after, liner) < 50);
    }
    assert.ok(visibleTone(after, ornament) >= 20);
    for (let y = opening.y - region.y; y < opening.y - region.y + opening.height; y++) {
      const start = y * region.width + opening.x - region.x;
      assert.ok(after.alpha.subarray(start, start + opening.width).every(a => a === 0));
    }
  });
}
