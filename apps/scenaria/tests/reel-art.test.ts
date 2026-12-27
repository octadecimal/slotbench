import assert from 'node:assert/strict';
import test from 'node:test';
import {
  drawConceptGuide,
  drawReelMask,
  drawReelOverlay,
  drawSymbolShadow,
  maskToRgba,
  measureMask,
  measureOpening,
  measureOpenShare,
  measureWindows,
  minOpeningSize,
  reelLimits,
  smallestSymbolSize,
  type ReelWindowSettings,
} from '../../../libs/scenaria/reel-art/index.ts';
import { checkReels, composite, gridSprites } from '../../../libs/scenaria/scene/index.ts';

function symbolsFor(columns: number, rows: number) {
  const base = ['sun', 'moon', 'star'];
  return Array.from({ length: columns * rows }, (_, i) => base[i % base.length]!);
}

function makeGrid(columns: number, rows: number, opening = { x: 230, y: 114, width: 692, height: 444 }) {
  return { opening, columns, rows, symbols: symbolsFor(columns, rows), maskId: 'reel-mask' };
}

/** Synthetic frame cutout: opaque bars (alpha 255), transparent openings (alpha 0). */
function makeFrameCutout(
  size: { width: number; height: number },
  opening: { x: number; y: number; width: number; height: number },
  columns: number,
  rows: number,
  barWidth: number,
  { openBottom = false }: { openBottom?: boolean } = {},
) {
  const rgba = new Uint8Array(size.width * size.height * 4);
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const i = (y * size.width + x) * 4;
      rgba[i] = 80;
      rgba[i + 1] = 50;
      rgba[i + 2] = 30;
      rgba[i + 3] = 255;
    }
  }
  const cellW = opening.width / columns;
  const cellH = opening.height / rows;
  const halfBar = barWidth / 2;
  const bottomLimit = openBottom ? size.height : opening.y + opening.height;
  for (let row = 0; row < rows; row++) {
    const ry0 = Math.round(opening.y + row * cellH + halfBar);
    const ry1 = row === rows - 1 && openBottom
      ? bottomLimit
      : Math.round(opening.y + (row + 1) * cellH - halfBar);
    for (let col = 0; col < columns; col++) {
      const rx0 = Math.round(opening.x + col * cellW + halfBar);
      const rx1 = Math.round(opening.x + (col + 1) * cellW - halfBar);
      for (let y = Math.max(0, ry0); y < Math.min(size.height, ry1); y++) {
        for (let x = Math.max(0, rx0); x < Math.min(size.width, rx1); x++) {
          const i = (y * size.width + x) * 4;
          rgba[i] = 0;
          rgba[i + 1] = 0;
          rgba[i + 2] = 0;
          rgba[i + 3] = 0;
        }
      }
    }
  }
  return rgba;
}

void test('all reel limits live in one setting matching the plan', () => {
  assert.equal(reelLimits.minOpeningHeightShare, 0.58);
  assert.equal(reelLimits.minOpeningColumnWidthShare, 0.11);
  assert.equal(reelLimits.maxMinOpeningWidthShare, 0.55);
  assert.equal(reelLimits.minWindowWidthShare, 0.80);
  assert.equal(reelLimits.minWindowHeightShare, 0.75);
  assert.equal(reelLimits.phoneWidth, 390);
  assert.equal(reelLimits.defaultOpeningWidthShare, 0.60);
  assert.equal(reelLimits.defaultOpeningHeightShare, 0.66);
  assert.equal(reelLimits.uprightWidthShare, 0.92);
  assert.deepEqual(reelLimits.maxDesktopScreen, { width: 2560, height: 1440 });
  assert.equal(reelLimits.maxPhoneWidth, 1290);
  assert.equal(reelLimits.defaultSymbolShare, 0.90);
  assert.deepEqual(reelLimits.landscapeConcept, { width: 1152, height: 672 });
  assert.deepEqual(reelLimits.uprightConcept, { width: 672, height: 1152 });
  assert.deepEqual(reelLimits.landscapeMargin, { width: 1536, height: 864 });
  assert.deepEqual(reelLimits.uprightMargin, { width: 896, height: 1536 });
});

void test('concept guide draws a plain panel and grid with at least the starting opening size', () => {
  for (const [columns, rows] of [[3, 3], [5, 3], [6, 5]] as const) {
    const size = reelLimits.landscapeConcept;
    const min = minOpeningSize(size, columns);
    const guide = drawConceptGuide({ size, columns, rows });
    assert.equal(guide.rgba.length, size.width * size.height * 4);
    assert.ok(guide.opening.width >= min.width, `${columns}x${rows} width ${guide.opening.width} >= ${min.width}`);
    assert.ok(guide.opening.height >= min.height, `${columns}x${rows} height ${guide.opening.height} >= ${min.height}`);

    // Even if a tiny opening is requested, the guide enforces at least the starting size.
    const clamped = drawConceptGuide({
      size,
      columns,
      rows,
      opening: { x: 400, y: 200, width: 100, height: 100 },
    });
    assert.ok(clamped.opening.width >= min.width);
    assert.ok(clamped.opening.height >= min.height);
  }
});

for (const [columns, rows] of [[3, 3], [5, 3], [6, 5]] as const) {
  for (const mode of ['single', 'cells'] as const) {
    void test(`${columns}x${rows} in ${mode} mode produces matching mask and overlay accepted by checkReels`, () => {
      const size = reelLimits.landscapeConcept;
      const opening = { x: 230, y: 114, width: 692, height: 444 };
      const grid = makeGrid(columns, rows, opening);
      const settings: ReelWindowSettings = {
        mode,
        opening,
        columns,
        rows,
        gapX: mode === 'cells' ? 8 : 0,
        gapY: mode === 'cells' ? 8 : 0,
        radius: 10,
      };
      const mask = drawReelMask(settings, size);
      assert.equal(mask.length, size.width * size.height);

      // Solid gray RGBA conversion works in composite without ReelMaskError.
      const maskRgba = maskToRgba(mask);
      assert.equal(maskRgba.length, size.width * size.height * 4);
      const sprites = gridSprites(grid, size, 'reels');
      const drawn = composite(size, sprites, new Map([['reel-mask', maskRgba]]));
      assert.equal(drawn.length, size.width * size.height * 4);

      const check = checkReels({ grid, size, mask });
      assert.equal(check.passes, true);
      assert.equal(check.fits, true);

      const overlay = drawReelOverlay(settings, size, { darkness: 0.65, softness: 0.5, reach: 12 });
      assert.equal(overlay.length, size.width * size.height * 4);

      // Outside the mask, the overlay must be completely transparent.
      let insideEdgeAlpha = 0;
      let deepCenterZero = 0;
      for (let i = 0; i < mask.length; i++) {
        const a = overlay[i * 4 + 3]!;
        if (mask[i] === 0) {
          assert.equal(a, 0, 'overlay must not bleed outside mask');
        } else if (mask[i] === 255) {
          if (a > 0) insideEdgeAlpha++;
          else deepCenterZero++;
        }
      }
      assert.ok(insideEdgeAlpha > 0, 'overlay has dark edge inside windows');
      assert.ok(deepCenterZero > 0, 'overlay fades to transparent in window centers');

      // Zero darkness or zero reach produces a transparent overlay.
      const emptyOverlay = drawReelOverlay(settings, size, { darkness: 0, softness: 0.5, reach: 12 });
      assert.equal(emptyOverlay.every((v, idx) => idx % 4 !== 3 || v === 0), true);
    });
  }
}

void test('a space so large that a window would vanish produces an empty valid mask accepted by checkReels', () => {
  const size = { width: 300, height: 200 };
  const opening = { x: 30, y: 20, width: 240, height: 150 };
  const grid = makeGrid(5, 3, opening);
  const settings: ReelWindowSettings = {
    mode: 'cells',
    opening,
    columns: 5,
    rows: 3,
    gapX: 60, // cell width is 48, so 48 - 60 <= 0
    gapY: 60, // cell height is 50, so 50 - 60 <= 0
    radius: 8,
  };
  const mask = drawReelMask(settings, size);
  assert.equal(mask.every(v => v === 0), true);
  const overlay = drawReelOverlay(settings, size, { darkness: 0.7, softness: 0.5, reach: 10 });
  assert.equal(overlay.every((v, idx) => idx % 4 !== 3 || v === 0), true);
  const check = checkReels({ grid, size, mask });
  assert.equal(check.passes, true);
  assert.equal(check.fits, false);

  const share = measureOpenShare(settings, reelLimits);
  assert.equal(share.warns, true);
  assert.equal(share.widthShare, 0);
  assert.equal(share.heightShare, 0);
});

void test('an opening that the columns do not divide still passes checkReels and measures cleanly', () => {
  const size = { width: 640, height: 400 };
  const opening = { x: 67, y: 43, width: 503, height: 301 }; // 503 % 5 !== 0, 301 % 3 !== 0
  const grid = makeGrid(5, 3, opening);
  for (const mode of ['single', 'cells'] as const) {
    const settings: ReelWindowSettings = {
      mode,
      opening,
      columns: 5,
      rows: 3,
      gapX: mode === 'cells' ? 6 : 0,
      gapY: mode === 'cells' ? 6 : 0,
      radius: 6,
    };
    const mask = drawReelMask(settings, size);
    const check = checkReels({ grid, size, mask });
    assert.equal(check.passes, true);
    assert.equal(check.fits, true);
  }
});

void test('a mask painted by hand is accepted by checkReels and can be measured', () => {
  const size = { width: 320, height: 200 };
  const opening = { x: 40, y: 30, width: 240, height: 140 };
  const grid = makeGrid(5, 3, opening);
  // Hand-painted organic mask with wavy top/bottom edges inside opening.
  const mask = new Uint8Array(size.width * size.height);
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const wave = Math.round(Math.sin(x * 0.08) * 6);
      if (x >= opening.x && x < opening.x + opening.width && y >= opening.y + wave && y < opening.y + opening.height - wave) {
        mask[y * size.width + x] = 255;
      }
    }
  }
  const check = checkReels({ grid, size, mask });
  assert.equal(check.passes, true);
  assert.equal(check.fits, true);
  const measured = measureMask(mask, size, grid);
  assert.ok(measured.coverageShare > 0.85);
});

void test('measureWindows measures even rows and columns from a frame cutout', () => {
  const size = { width: 600, height: 400 };
  const opening = { x: 100, y: 50, width: 400, height: 300 };
  const frame = makeFrameCutout(size, opening, 5, 3, 10);
  const measured = measureWindows({ rgba: frame, size, opening, columns: 5, rows: 3 });
  assert.equal(measured.measured, true);
  assert.equal(measured.settings.mode, 'cells');
  assert.ok(Math.abs(measured.settings.gapX - 10) <= 2);
  assert.ok(Math.abs(measured.settings.gapY - 10) <= 2);

  const mask = drawReelMask(measured.settings, size);
  const check = checkReels({ grid: makeGrid(5, 3, opening), size, mask });
  assert.equal(check.passes, true);
  assert.equal(check.fits, true);
});

void test('measureWindows falls back to starting values when a bar is as dark as its openings', () => {
  const size = { width: 600, height: 400 };
  const opening = { x: 100, y: 50, width: 400, height: 300 };
  // Completely opaque dark image where bars and openings have identical dark RGB.
  const dark = new Uint8Array(size.width * size.height * 4);
  for (let i = 0; i < dark.length; i += 4) {
    dark[i] = 18;
    dark[i + 1] = 16;
    dark[i + 2] = 22;
    dark[i + 3] = 255;
  }
  const measured = measureWindows({ rgba: dark, size, opening, columns: 5, rows: 3 });
  assert.equal(measured.measured, false);
  assert.ok(measured.fallbackReason);
  const mask = drawReelMask(measured.settings, size);
  const check = checkReels({ grid: makeGrid(5, 3, opening), size, mask });
  assert.equal(check.passes, true);
  assert.equal(check.fits, true);
});

void test('measureWindows handles nothing below the bottom row by keeping even row height', () => {
  const size = { width: 600, height: 400 };
  const opening = { x: 100, y: 50, width: 400, height: 300 };
  const frame = makeFrameCutout(size, opening, 5, 3, 10, { openBottom: true });
  const measured = measureWindows({ rgba: frame, size, opening, columns: 5, rows: 3 });
  assert.equal(measured.measured, true);
  assert.equal(measured.settings.mode, 'cells');
  assert.ok(Math.abs(measured.settings.gapY - 10) <= 2);

  const mask = drawReelMask(measured.settings, size);
  const check = checkReels({ grid: makeGrid(5, 3, opening), size, mask });
  assert.equal(check.passes, true);
  assert.equal(check.fits, true);
});

void test('measureOpening and measureOpenShare match the plan thresholds and 390px phone sizes', () => {
  const size = reelLimits.landscapeConcept; // 1152 x 672
  // 55% width = 634, 58% height = 390 -> cell ~127 x 130
  const ok = measureOpening({ x: 259, y: 141, width: 634, height: 390 }, size, 5);
  assert.equal(ok.tooSmall, false);
  assert.ok(Math.round(ok.conceptCell.width) === 127);
  assert.ok(Math.round(ok.conceptCell.height) === 130);

  // Pond-like opening: 39% width, 52% height -> tooSmall
  const pond = measureOpening({ x: 350, y: 160, width: 450, height: 350 }, size, 5);
  assert.equal(pond.tooSmall, true);

  // Open share: 80% of a 5x3 cell on a 390px phone -> cell ~72, window ~57
  const narrow = measureOpenShare({
    mode: 'cells',
    opening: { x: 230, y: 114, width: 700, height: 440 },
    columns: 5,
    rows: 3,
    gapX: 30, // (140 - 30) / 140 = 78.6% < 80%
    gapY: 10,
    radius: 6,
  });
  assert.equal(narrow.warns, true);
  assert.equal(Math.round(narrow.phoneCellWidth), 72);
  assert.ok(narrow.phoneWindowWidth < 58);

  // Decision 9: 82% width, 77% height -> no warning
  const dec9 = measureOpenShare({
    mode: 'cells',
    opening: { x: 230, y: 114, width: 500, height: 300 },
    columns: 5,
    rows: 3,
    gapX: 18, // 82%
    gapY: 23, // 77%
    radius: 6,
  });
  assert.equal(dec9.warns, false);
});

void test('smallestSymbolSize matches the Sizes table in the plan', () => {
  const s53 = smallestSymbolSize({ columns: 5, rows: 3 });
  assert.equal(Math.round(s53.at1920x1080.width), 222);
  assert.equal(Math.round(s53.at1920x1080.height), 238);
  assert.equal(Math.round(s53.at2560x1440.width), 296);
  assert.equal(Math.round(s53.at2560x1440.height), 317);
  assert.equal(Math.round(s53.atPhone1290), 237);
  assert.ok(s53.symbolSize >= 265 && s53.symbolSize <= 275);

  const s65 = smallestSymbolSize({ columns: 6, rows: 5 });
  assert.equal(Math.round(s65.at1920x1080.width), 185);
  assert.equal(Math.round(s65.at1920x1080.height), 143);
  assert.equal(Math.round(s65.at2560x1440.width), 247);
  assert.equal(Math.round(s65.at2560x1440.height), 190);
  assert.equal(Math.round(s65.atPhone1290), 198);
  assert.ok(s65.symbolSize >= 175 && s65.symbolSize <= 185);

  const s33 = smallestSymbolSize({ columns: 3, rows: 3 });
  assert.equal(Math.round(s33.at1920x1080.width), 370);
  assert.equal(Math.round(s33.at1920x1080.height), 238);
  assert.equal(Math.round(s33.at2560x1440.width), 494);
  assert.equal(Math.round(s33.at2560x1440.height), 317);
  assert.equal(Math.round(s33.atPhone1290), 396);
  assert.ok(s33.symbolSize >= 355 && s33.symbolSize <= 365);
});

void test('drawSymbolShadow keeps the symbol size and softens and shifts its alpha', () => {
  const size = { width: 64, height: 64 };
  const rgba = new Uint8Array(size.width * size.height * 4);
  for (let y = 20; y < 44; y++) {
    for (let x = 20; x < 44; x++) {
      const i = (y * size.width + x) * 4;
      rgba[i] = 240;
      rgba[i + 1] = 180;
      rgba[i + 2] = 60;
      rgba[i + 3] = 255;
    }
  }
  const shadow = drawSymbolShadow(rgba, size, { offsetX: 4, offsetY: 6, sigma: 3, opacity: 0.6 });
  assert.equal(shadow.length, rgba.length);
  // Center shifted by (4, 6) has shadow alpha > 0 and rgb = (0, 0, 0)
  const centerIdx = ((32 + 6) * size.width + (32 + 4)) * 4;
  assert.equal(shadow[centerIdx], 0);
  assert.equal(shadow[centerIdx + 1], 0);
  assert.equal(shadow[centerIdx + 2], 0);
  assert.ok(shadow[centerIdx + 3]! > 100 && shadow[centerIdx + 3]! <= Math.round(0.6 * 255));
  // Soft edge outside the shifted square has partial alpha
  const edgeIdx = ((20 + 6 - 3) * size.width + (32 + 4)) * 4;
  assert.ok(shadow[edgeIdx + 3]! > 0 && shadow[edgeIdx + 3]! < shadow[centerIdx + 3]!);
});
