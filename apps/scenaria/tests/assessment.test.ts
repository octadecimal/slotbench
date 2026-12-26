import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import type { Dimensions, Region } from '../../../libs/scenaria/contracts/index.ts';
import { approval, scene, syntheticImages } from '../../../libs/scenaria/testing/index.ts';
import {
  assessFrame, assessPlate, Finding, prioritize,
} from '../../../libs/scenaria/assessment/index.ts';

const { grid, source } = approval;
const images = syntheticImages();
const crop = scene().variants.find(v => v.id === 'left-1')!.crop;
const frameCrop = scene().variants.find(v => v.id === 'frame-1')!.crop;

function image(id: string, dimensions: Dimensions = source) {
  return { dimensions, rgba: images.get(id)!.slice() };
}

function paint(target: ReturnType<typeof image>, region: Region, color: number[]) {
  for (let y = region.y; y < region.y + region.height; y++) {
    for (let x = region.x; x < region.x + region.width; x++) {
      target.rgba.set(color, 4 * (y * target.dimensions.width + x));
    }
  }
}

const clear = [0, 0, 0, 0];
const gold = [255, 190, 35, 255];
const concept = image('painting');
test('checks frame alpha against the registered opening and centers the pivot', () => {
  const frame = image('frame-1', frameCrop.output);
  const fit = assessFrame({ crop: frameCrop, frame, grid });
  assert.deepEqual(fit.findings, []);
  assert.deepEqual(fit.pivot, { x: 108, y: 68 });
  paint(frame, { x: 52, y: 92, width: 1, height: 1 }, gold);
  const blocked = assessFrame({ crop: frameCrop, frame, grid }).findings;
  assert.equal(blocked[0]?.category, 'blocked-cell');
  assert.deepEqual(blocked[0]?.region, { x: 100, y: 110, width: 40, height: 40 });
});

test('a clear opening with only one corner left needs review on all four rails', () => {
  const frame = image('frame-1', frameCrop.output);
  frame.rgba.fill(0);
  paint(frame, { x: 0, y: 0, width: 1, height: 1 }, gold);
  const advice = assessFrame({ crop: frameCrop, grid, frame, concept });
  assert.deepEqual(advice.pivot, { x: 108, y: 68 });
  assert.deepEqual(advice.findings.map(f => f.region), [
    { x: 60, y: 22, width: 200, height: 8 }, { x: 60, y: 150, width: 200, height: 8 },
    { x: 52, y: 30, width: 8, height: 120 }, { x: 260, y: 30, width: 8, height: 120 },
  ]);
  for (const f of advice.findings) {
    assert.equal(Finding.parse(f).category, 'rail-gap');
    assert.equal(f.action, 'review');
    assert.ok(f.evidence.pixels > 0);
  }
});

test('checks just the lost side of an asymmetric frame and still blocks cell obstructions', () => {
  const region = { x: 87, y: 11, width: 157, height: 156 };
  const opening = { x: 121, y: 32, width: 103, height: 110 };
  const output = { width: region.width, height: region.height };
  const frame = { dimensions: output, rgba: new Uint8Array(output.width * output.height * 4).fill(255) };
  const original = image('plate-1');
  paint(original, region, gold);
  const fit = () => assessFrame({ frame, concept: original, crop: { source, region, output }, grid: { ...grid, opening } });
  paint(frame, { x: 34, y: 21, width: 123, height: 110 }, clear);
  const advice = fit();
  assert.deepEqual(advice.findings.map(f => f.region), [{ x: 224, y: 32, width: 20, height: 110 }]);
  paint(frame, { x: 35, y: 22, width: 1, height: 1 }, gold);
  assert.equal(fit().findings[0]?.category, 'blocked-cell');
});

test('thin rails, short gaps and sparse decoration over a plain field stay usable', () => {
  const frame = image('frame-1', frameCrop.output);
  const fit = (original = concept) => assessFrame({ crop: frameCrop, grid, frame, concept: original });
  paint(frame, { x: 0, y: 0, width: 216, height: 8 }, clear);
  paint(frame, { x: 8, y: 3, width: 184, height: 1 }, gold);
  assert.deepEqual(fit().findings, []);
  const sparse = image('plate-1');
  paint(sparse, { x: 0, y: 0, ...source }, [45, 83, 96, 255]);
  paint(sparse, grid.opening, gold);
  paint(sparse, { x: 52, y: 22, width: 8, height: 8 }, gold);
  frame.rgba.fill(0);
  paint(frame, { x: 0, y: 0, width: 8, height: 8 }, gold);
  assert.deepEqual(fit(sparse).findings, []);
});

test('isolates an offset smooth fill within patterned scenery, including the opening', () => {
  const plate = image('plate-1');
  const frame = { region: frameCrop.region, opening: grid.opening };
  const check = (candidate = plate) => assessPlate({ source, concept, plate: candidate, frame, occluded: [] })
    .filter(f => f.category === 'smooth-patch');
  assert.deepEqual(check(), []); // gradients, stars and a horizon
  for (let y = 0; y < source.height; y++) {
    for (let x = 0; x < source.width; x++) {
      const shade = (x * 3 + y * 7) % 37;
      plate.rgba.set([45, 80 + shade, 86 + shade, 255], 4 * (y * source.width + x));
    }
  }
  assert.deepEqual(check(), []);
  const patch = { x: 117, y: 43, width: 69, height: 93 };
  for (let x = patch.x; x < patch.x + patch.width; x++) {
    paint(plate, { ...patch, x, width: 1 }, [44 + Math.max(0, 66 - 4 * Math.abs(x - 159)), 87, 82, 255]);
  }
  const matches = check();
  assert.equal(matches.length, 1);
  const match = matches[0]!;
  assert.equal(Finding.parse(match).action, 'review');
  assert.ok(Math.abs(match.region.x - patch.x) <= 5 && Math.abs(match.region.y - patch.y) <= 5);
  assert.ok(Math.abs(match.region.width - patch.width) <= 9 && Math.abs(match.region.height - patch.height) <= 9);
  assert.ok(match.evidence.pixels > 0);
  assert.ok(!assessPlate({ source, concept, plate, occluded: [crop.region] }).some(f => f.category === 'smooth-patch'));
  const withSky = { ...plate, rgba: plate.rgba.slice() };
  paint(withSky, { x: 0, y: 0, width: source.width, height: 40 }, [44, 87, 82, 255]);
  assert.deepEqual(check(withSky), []); // the smooth sky above the patch offers no surrounding texture
  paint(plate, { x: 0, y: 0, width: source.width, height: 140 }, [44, 87, 82, 255]);
  assert.deepEqual(check(), []); // a smooth sky over textured ground
});

test('a second scale distinguishes a boxed repair from a rounded pool of light', () => {
  const size = { width: 704, height: 512 };
  const plate = { dimensions: size, rgba: new Uint8Array(size.width * size.height * 4) };
  const region = { x: 180, y: 80, width: 358, height: 347 };
  const check = () => assessPlate({ source: size, plate, concept: null, occluded: [region] })
    .filter(f => f.category === 'smooth-patch');
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const level = Math.hypot(x - 350, y - 245) <= 110 ? 66 : 25 + (3 * x + 19 * y) % 52;
      plate.rgba.set([level, 37, 29, 255], 4 * (y * size.width + x));
    }
  }
  assert.deepEqual(check(), []);
  paint(plate, { x: 225, y: 115, width: 264, height: 252 }, [66, 37, 29, 255]);
  assert.equal(check().length, 1);
});

test('prioritizes a hole and blocked grid over cosmetic or uncertain findings', () => {
  const plate = image('plate-1');
  const hole = { x: 90, y: 20, width: 3, height: 4 };
  paint(plate, hole, clear);
  const frame = image('frame-1', frameCrop.output);
  paint(frame, { x: 20, y: 20, width: 4, height: 4 }, gold);
  const findings = prioritize([
    ...assessPlate({ source, concept, plate, occluded: [crop.region] }),
    ...assessFrame({ crop: frameCrop, frame, grid }).findings,
  ]);
  assert.deepEqual(findings.map(f => f.category), ['hole', 'blocked-cell', 'occluded']);
  assert.deepEqual(findings[0]?.region, hole);
  assert.equal(findings[0]?.action, 'inpaint');
  assert.equal(findings[1]?.action, 'regenerate');
});

test('checks repaired boundaries and copied silhouettes but always defers hidden content', () => {
  const plate = image('plate-1');
  const input = { source, concept, plate, occluded: [crop.region] };
  assert.deepEqual(assessPlate({ ...input, occluded: [] }), []);
  const clean = assessPlate(input);
  assert.deepEqual(clean.map(f => f.category), ['occluded']);
  assert.equal(clean[0]?.action, 'review');
  assert.deepEqual(clean[0]?.options, ['compare', 'retry']);
  assert.ok(assessPlate({ ...input, plate: concept }).some(f => f.category === 'residual'));
  paint(plate, crop.region, gold);
  assert.ok(assessPlate(input).some(f => f.category === 'seam'));
});

test('opening contours are independent of both frame rims', () => {
  const frame = { region: frameCrop.region, opening: grid.opening };
  const original = image('plate-1');
  const base = [30, 60, 90, 255];
  paint(original, { x: 0, y: 0, ...source }, base);
  paint(original, frame.region, gold);
  paint(original, frame.opening, base);
  const residuals = () => assessPlate({ source, concept: original, plate: original, occluded: [], frame })
    .filter(f => f.category === 'residual');
  const perimeter = (box: Region) => 2 * (box.width + box.height);
  const rails = perimeter(frame.region) + perimeter(frame.opening);
  assert.deepEqual(residuals().map(f => [f.region, f.evidence.pixels]), [[frame.region, rails]]);
  const detail = { x: 90, y: 50, width: 22, height: 18 };
  paint(original, detail, gold);
  const findings = residuals();
  assert.deepEqual(findings.map(f => [f.region, f.evidence.pixels]),
    [[frame.region, rails], [frame.opening, perimeter(detail)]]);
  assert.equal(findings[0]?.evidence.insideOpening, undefined);
  assert.equal(findings[1]?.evidence.insideOpening, true);
  assert.equal(findings[1]?.action, 'review');
});

test('a tight crop still checks the subject boundary and ignores reversed contrast', () => {
  const region = { x: 10, y: 20, width: 8, height: 12 };
  const original = image('plate-1'), shifted = image('plate-1');
  paint(original, { x: 0, y: 0, ...source }, [10, 20, 30, 255]);
  paint(original, region, [95, 105, 115, 255]);
  paint(shifted, { x: 0, y: 0, ...source }, [70, 80, 90, 255]);
  paint(shifted, region, [155, 165, 175, 255]);
  const check = () => assessPlate({ source, concept: original, plate: shifted, occluded: [region] })
    .find(f => f.category === 'residual');
  assert.deepEqual(check()?.evidence, { pixels: 40, edgePixels: 40 });
  paint(shifted, { x: 0, y: 0, ...source }, [155, 165, 175, 255]);
  paint(shifted, region, [70, 80, 90, 255]);
  assert.equal(check(), undefined);
});

test('a consistent gain and offset preserve contour direction even below the original edge threshold', () => {
  const region = { x: 10, y: 20, width: 8, height: 12 };
  const original = image('plate-1'), shifted = image('plate-1');
  paint(original, { x: 0, y: 0, ...source }, [30, 20, 10, 255]);
  paint(original, region, [80, 60, 40, 255]);
  shifted.rgba.set(original.rgba.map((v, i) => i % 4 === 3 ? v : Math.round(v * 0.3 + 69)));
  const findings = assessPlate({ source, concept: original, plate: shifted, occluded: [region] });
  assert.deepEqual(findings.find(f => f.category === 'residual')?.evidence, { pixels: 40, edgePixels: 40 });
});

test('unavailable or misregistered evidence requests Compare and Retry', () => {
  const frame = image('frame-1', frameCrop.output);
  for (const findings of [
    assessPlate({ source, concept, plate: null, occluded: [] }),
    assessPlate({ source, concept, plate: frame, occluded: [] }),
    assessFrame({ crop: frameCrop, frame: null, grid }).findings,
    assessFrame({ crop: frameCrop, frame: concept, grid }).findings,
  ]) {
    assert.equal(findings[0]?.action, 'review');
    assert.deepEqual(findings[0]?.options, ['compare', 'retry']);
    assert.equal(findings[0]?.confidence, 'low');
  }
});

test('rejects unsafe decision payloads and invalid action combinations', () => {
  const frame = image('frame-1', frameCrop.output);
  paint(frame, { x: 20, y: 20, width: 4, height: 4 }, gold);
  const [decision] = assessFrame({ crop: frameCrop, frame, grid }).findings;
  assert.equal(decision?.category, 'blocked-cell');
  assert.ok(Finding.safeParse(decision).success);
  for (const patch of [{ action: 'execute' }, { action: 'inpaint' }, { confidence: 'low' },
    { region: { ...crop.region, x: -1 } }, { evidence: { pixels: -1 } }, { url: 'untrusted' }]) {
    assert.equal(Finding.safeParse({ ...decision, ...patch }).success, false);
  }
});

test('maps a scaled, off-center opening and refuses an absent frame', () => {
  const output = { width: 120, height: 80 };
  const scaled = { source, region: { x: 36, y: 10, width: 240, height: 160 }, output };
  const frame = { dimensions: output, rgba: new Uint8Array(output.width * output.height * 4) };
  const empty = assessFrame({ crop: scaled, frame, grid });
  assert.equal(empty.findings[0]?.action, 'review');
  paint(frame, { x: 0, y: 0, width: 120, height: 5 }, gold);
  paint(frame, { x: 92, y: 30, width: 1, height: 1 }, gold);
  const result = assessFrame({ crop: scaled, frame, grid });
  assert.deepEqual(result.pivot, { x: 62, y: 40 });
  assert.deepEqual(result.findings.map(f => f.region), [{ x: 220, y: 70, width: 40, height: 40 }]);
});

test('fragmented plate damage blocks assembly without recommending a whole-image repaint', () => {
  const plate = image('plate-1');
  for (let x = 0; x < 100; x += 2) paint(plate, { x, y: 0, width: 1, height: 1 }, clear);
  const issues = assessPlate({ source, concept, plate, occluded: [] });
  assert.equal(issues.length, 1);
  assert.equal(issues[0]?.category, 'hole');
  assert.equal(issues[0]?.action, 'review');
  assert.equal(issues[0]?.evidence.pixels, 50);
});

// Integrate the opaque 8px rim over each output pixel's source footprint.
function resizedFrame(width: number, height: number) {
  const rgba = new Uint8Array(width * height * 4);
  function coverage(i: number, size: number, original: number) {
    const start = Math.max(i * original, 8 * size);
    const end = Math.min((i + 1) * original, (original - 8) * size);
    return Math.max(0, end - start) / original;
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const open = coverage(x, width, 216) * coverage(y, height, 136);
      rgba[(y * width + x) * 4 + 3] = Math.round(255 * (1 - open));
    }
  }
  return { dimensions: { width, height }, rgba };
}

for (const [width, height] of [[100, 63], [256, 161], [512, 322], [1024, 645]] as const) {
  test(`ignores fractional rim coverage but detects the first interior pixel at ${width}x${height}`, () => {
    const frame = resizedFrame(width, height);
    const input = { frame, grid, crop: { ...frameCrop, output: frame.dimensions } };
    assert.deepEqual(assessFrame(input).findings, []);
    paint(frame, { x: Math.ceil(8 * width / 216), y: Math.ceil(8 * height / 136), width: 1, height: 1 }, gold);
    assert.deepEqual(assessFrame(input).findings.map(f => f.region), [{ x: 60, y: 30, width: 40, height: 40 }]);
  });
}

test('preserves straddling interior cell pixels and defers undersampled openings', () => {
  const frame = resizedFrame(100, 63);
  paint(frame, { x: 22, y: 10, width: 1, height: 1 }, gold);
  const result = assessFrame({ frame, grid, crop: { ...frameCrop, output: frame.dimensions } });
  assert.deepEqual(result.findings.map(f => f.region.x), [60, 100]);
  const tiny = resizedFrame(6, 4);
  paint(tiny, { x: 0, y: 0, width: 1, height: 1 }, gold);
  const small = assessFrame({ frame: tiny, grid, crop: { ...frameCrop, output: tiny.dimensions } });
  assert.equal(small.findings[0]?.action, 'review');
});

test('uses fractional source cell boundaries when the opening is not evenly divisible', () => {
  const frame = image('frame-1', frameCrop.output);
  const uneven = { ...grid, opening: { ...grid.opening, width: 199 } };
  // The first boundary is at 99.8 in source pixels, inside pixel 99.
  paint(frame, { x: 47, y: 28, width: 1, height: 1 }, gold);
  const result = assessFrame({ crop: frameCrop, frame, grid: uneven });
  assert.deepEqual(result.findings.map(f => f.region), [
    { x: 60, y: 30, width: 40, height: 40 },
    { x: 99, y: 30, width: 41, height: 40 },
  ]);
});

for (const [width, height] of [[100, 63], [432, 272], [512, 322], [1024, 645]] as const) {
  test(`Lanczos rim alpha at ${width}x${height} cannot trigger frame regeneration`, async () => {
    const rgba = await sharp(images.get('frame-1')!, { raw: { ...frameCrop.output, channels: 4 } })
      .resize(width, height, { fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer();
    const output = { width, height };
    const input = { frame: { dimensions: output, rgba }, grid, crop: { ...frameCrop, output } };
    const clean = assessFrame(input);
    assert.ok(clean.findings.every(f => f.action === 'review'));
    // An obstruction well inside the opening still blocks assembly.
    rgba[(Math.floor(height / 2) * width + Math.floor(width / 2)) * 4 + 3] = 128;
    const [issue] = assessFrame(input).findings;
    assert.equal(issue?.category, 'blocked-cell');
    assert.deepEqual(issue.region, { x: 140, y: 70, width: 40, height: 40 });
  });
}

test('ambiguous rim evidence counts an interpolated pixel shared by two cells once', () => {
  const frame = resizedFrame(100, 63);
  paint(frame, { x: 22, y: 4, width: 1, height: 1 }, [240, 200, 120, 10]);
  const [issue] = assessFrame({ frame, grid, crop: { ...frameCrop, output: frame.dimensions } }).findings;
  assert.equal(issue?.action, 'review');
  assert.equal(issue.evidence.pixels, 1);
});
