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
  assert.equal(reelLimits.minOpeningHeightShare, 0.49);
  assert.equal(reelLimits.minOpeningColumnWidthShare, 0.092);
  assert.equal(reelLimits.maxMinOpeningWidthShare, 0.46);
  assert.equal(reelLimits.largeOpeningHeightShare, 0.58);
  assert.equal(reelLimits.largeOpeningColumnWidthShare, 0.11);
  assert.equal(reelLimits.largeMaxOpeningWidthShare, 0.55);
  assert.equal(reelLimits.maxGuideInsetPx, 8);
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

  const share = measureOpenShare(settings, size, reelLimits);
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
  // Default 46% width = 530, 49% height = 330 -> cell ~106 x 110, 1080p ~170, sideways phone ~61
  const ok = measureOpening({ x: 311, y: 171, width: 530, height: 330 }, size, 5, 3);
  assert.equal(ok.tooSmall, false);
  assert.equal(Math.round(ok.conceptCell.width), 106);
  assert.equal(Math.round(ok.conceptCell.height), 110);
  assert.ok(Math.round(ok.desktop1080Cell.width) >= 170);
  assert.ok(Math.round(ok.phoneSidewaysCellWidth) >= 61 && Math.round(ok.phoneSidewaysCellWidth) <= 62);

  // Large preset: 55% width = 634, 58% height = 390 -> cell ~127 x 130, 1080p >= 200, sideways phone ~73
  const large = measureOpening({ x: 259, y: 141, width: 634, height: 390 }, size, 5, 3, reelLimits, 'large');
  assert.equal(large.tooSmall, false);
  assert.equal(Math.round(large.conceptCell.width), 127);
  assert.equal(Math.round(large.conceptCell.height), 130);
  assert.ok(Math.round(large.desktop1080Cell.width) >= 200);
  assert.ok(Math.round(large.phoneSidewaysCellWidth) === 74 || Math.round(large.phoneSidewaysCellWidth) === 73);

  // Guide inset warning: <= 8px inside guide is ok, > 8px warns on both tooSmall and tooFarInsideGuide
  const guide = { x: 311, y: 171, width: 530, height: 330 };
  const insetSides = [
    ['left', (px: number) => ({ x: guide.x + px, y: guide.y, width: guide.width - px, height: guide.height })],
    ['top', (px: number) => ({ x: guide.x, y: guide.y + px, width: guide.width, height: guide.height - px })],
    ['right', (px: number) => ({ x: guide.x, y: guide.y, width: guide.width - px, height: guide.height })],
    ['bottom', (px: number) => ({ x: guide.x, y: guide.y, width: guide.width, height: guide.height - px })],
  ] as const;
  for (const [side, makeOpening] of insetSides) {
    const at8 = measureOpening(makeOpening(8), size, 5, 3, reelLimits, 'default', guide);
    assert.equal(at8.tooFarInsideGuide, false, `${side} 8px inset tooFarInsideGuide`);
    assert.equal(at8.tooSmall, false, `${side} 8px inset tooSmall`);
    const at9 = measureOpening(makeOpening(9), size, 5, 3, reelLimits, 'default', guide);
    assert.equal(at9.tooFarInsideGuide, true, `${side} 9px inset tooFarInsideGuide`);
    assert.equal(at9.tooSmall, true, `${side} 9px inset tooSmall`);
  }
  const allSides8 = measureOpening(
    { x: guide.x + 8, y: guide.y + 8, width: guide.width - 16, height: guide.height - 16 },
    size,
    5,
    3,
    reelLimits,
    'default',
    guide,
  );
  assert.equal(allSides8.tooFarInsideGuide, false);
  assert.equal(allSides8.tooSmall, false);

  // Exact Slice 2a guide (528x328) measured against itself has no warning
  const guide2a = { x: 312, y: 166, width: 528, height: 328 };
  const exact2a = measureOpening(guide2a, size, 5, 3, reelLimits, 'default', guide2a);
  assert.equal(exact2a.tooFarInsideGuide, false);
  assert.equal(exact2a.tooSmall, false);

  // Upright guide inset: 8px ok, 9px warns on each side for both warning fields
  const uprightSize = reelLimits.uprightConcept;
  const uprightGuide = drawConceptGuide({ size: uprightSize, columns: 5, rows: 3 }).opening;
  const uprightSides = [
    ['left', (px: number) => ({ x: uprightGuide.x + px, y: uprightGuide.y, width: uprightGuide.width - px, height: uprightGuide.height })],
    ['top', (px: number) => ({ x: uprightGuide.x, y: uprightGuide.y + px, width: uprightGuide.width, height: uprightGuide.height - px })],
    ['right', (px: number) => ({ x: uprightGuide.x, y: uprightGuide.y, width: uprightGuide.width - px, height: uprightGuide.height })],
    ['bottom', (px: number) => ({ x: uprightGuide.x, y: uprightGuide.y, width: uprightGuide.width, height: uprightGuide.height - px })],
  ] as const;
  for (const [side, makeOpening] of uprightSides) {
    const at8 = measureOpening(makeOpening(8), uprightSize, 5, 3, reelLimits, 'default', uprightGuide);
    assert.equal(at8.tooFarInsideGuide, false, `upright ${side} 8px inset tooFarInsideGuide`);
    assert.equal(at8.tooSmall, false, `upright ${side} 8px inset tooSmall`);
    const at9 = measureOpening(makeOpening(9), uprightSize, 5, 3, reelLimits, 'default', uprightGuide);
    assert.equal(at9.tooFarInsideGuide, true, `upright ${side} 9px inset tooFarInsideGuide`);
    assert.equal(at9.tooSmall, true, `upright ${side} 9px inset tooSmall`);
  }

  // Pond-like opening without guide: 39% width, 52% height -> tooSmall, sideways phone cell ~ 52 px
  const pond = measureOpening({ x: 350, y: 160, width: 450, height: 350 }, size, 5, 3);
  assert.equal(pond.tooSmall, true);
  assert.equal(pond.tooFarInsideGuide, false);
  assert.equal(Math.round(pond.heightShare * 100), 52);
  assert.equal(Math.round(pond.phoneSidewaysCellWidth), 52);

  // Open share: 80% of a 5x3 cell on a 390px phone -> cell ~72, window ~57
  const narrow = measureOpenShare({
    mode: 'cells',
    opening: { x: 230, y: 114, width: 700, height: 440 },
    columns: 5,
    rows: 3,
    gapX: 30, // (140 - 30) / 140 = 78.6% < 80%
    gapY: 10,
    radius: 6,
  }, size);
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
  }, size);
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

void test('guide draws background, panel, and grid lines and returns window rectangles', () => {
  const size = reelLimits.landscapeConcept;
  const guide = drawConceptGuide({ size, columns: 5, rows: 3 });
  assert.equal(guide.windows.length, 15);

  const px = (x: number, y: number) => {
    const i = (y * size.width + x) * 4;
    return [guide.rgba[i], guide.rgba[i + 1], guide.rgba[i + 2], guide.rgba[i + 3]];
  };
  // Outside opening -> backgroundColor [36, 36, 40]
  assert.deepEqual(px(10, 10), [36, 36, 40, 255]);
  // Inside cell center -> panelColor [22, 22, 28]
  const cell = guide.windows[0]!;
  assert.deepEqual(px(Math.round(cell.x + cell.width / 2), Math.round(cell.y + cell.height / 2)), [22, 22, 28, 255]);
  // On opening border AND inner grid divider -> lineColor [220, 220, 230]
  assert.deepEqual(px(guide.opening.x, guide.opening.y + 10), [220, 220, 230, 255]);
  const innerColX = Math.round(guide.opening.x + guide.opening.width / 5);
  assert.deepEqual(px(innerColX, guide.opening.y + 20), [220, 220, 230, 255]);
  const innerRowY = Math.round(guide.opening.y + guide.opening.height / 3);
  assert.deepEqual(px(guide.opening.x + 20, innerRowY), [220, 220, 230, 255]);
});

void test('upright guide keeps landscape cell proportions at 92% width without 58% height warning', () => {
  const size = reelLimits.uprightConcept; // 672 x 1152
  for (const [columns, rows, expectedHeight] of [[5, 3, 385], [6, 5, 385], [3, 3, 641]] as const) {
    const guide = drawConceptGuide({ size, columns, rows });
    assert.equal(guide.opening.width, minOpeningSize(size, columns).width);
    assert.ok(
      Math.abs(guide.opening.height - expectedHeight) <= 3,
      `${columns}x${rows} upright height ${guide.opening.height} near ${expectedHeight}`,
    );
    const measured = measureOpening(guide.opening, size, columns, rows);
    assert.equal(measured.tooSmall, false);
  }
});

void test('minOpeningSize rounds up for 3 columns of 1152 and supports large preset', () => {
  const min = minOpeningSize(reelLimits.landscapeConcept, 3);
  assert.ok(min.width >= reelLimits.landscapeConcept.width * 0.276);
  assert.equal(min.width, 318);
  assert.equal(min.height, 330);

  const largeGuide = drawConceptGuide({ size: reelLimits.landscapeConcept, columns: 5, rows: 3, preset: 'large' });
  assert.equal(largeGuide.opening.width, 634);
  assert.equal(largeGuide.opening.height, 390);
});

void test('measureWindows rejects gradients, stray pixels, and 70px bars, and measures opaque frames', () => {
  const size = { width: 600, height: 400 };
  const opening = { x: 100, y: 50, width: 400, height: 300 };

  // 1. Left-to-right gradient on plain opaque panel -> fallback (not cells)
  const gradX = new Uint8Array(size.width * size.height * 4);
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const i = (y * size.width + x) * 4;
      const v = Math.round(20 + (x / size.width) * 40);
      gradX[i] = v; gradX[i + 1] = v; gradX[i + 2] = v; gradX[i + 3] = 255;
    }
  }
  assert.equal(measureWindows({ rgba: gradX, size, opening, columns: 5, rows: 3 }).measured, false);

  // 2. Top-to-bottom gradient -> fallback
  const gradY = new Uint8Array(size.width * size.height * 4);
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const i = (y * size.width + x) * 4;
      const v = Math.round(20 + (y / size.height) * 40);
      gradY[i] = v; gradY[i + 1] = v; gradY[i + 2] = v; gradY[i + 3] = 255;
    }
  }
  assert.equal(measureWindows({ rgba: gradY, size, opening, columns: 5, rows: 3 }).measured, false);

  // 3. Opaque frame with one stray transparent pixel -> fallback
  const strayAlpha = new Uint8Array(gradX.length).fill(255);
  strayAlpha[(100 * size.width + 200) * 4 + 3] = 0;
  assert.equal(measureWindows({ rgba: strayAlpha, size, opening, columns: 5, rows: 3 }).measured, false);

  // 4. Dark bars as dark as openings + one bright pixel -> fallback
  const oneBright = new Uint8Array(size.width * size.height * 4);
  for (let i = 0; i < oneBright.length; i += 4) {
    oneBright[i] = 18; oneBright[i + 1] = 16; oneBright[i + 2] = 22; oneBright[i + 3] = 255;
  }
  oneBright[(120 * size.width + 180) * 4] = 255;
  oneBright[(120 * size.width + 180) * 4 + 1] = 255;
  oneBright[(120 * size.width + 180) * 4 + 2] = 255;
  assert.equal(measureWindows({ rgba: oneBright, size, opening, columns: 5, rows: 3 }).measured, false);

  // 5. Transparent openings with 70 px bars in 80 px cells -> fallback (raw bars leave < 20%)
  const thickBars = makeFrameCutout(size, opening, 5, 3, 70);
  assert.equal(measureWindows({ rgba: thickBars, size, opening, columns: 5, rows: 3 }).measured, false);

  // 6. Opaque frame with dark 10 px bars on lighter openings -> measured: true, ~10 px gaps
  const opaqueDarkBars = makeFrameCutout(size, opening, 5, 3, 10);
  for (let i = 0; i < opaqueDarkBars.length; i += 4) {
    if (opaqueDarkBars[i + 3] === 0) {
      opaqueDarkBars[i] = 180; opaqueDarkBars[i + 1] = 170; opaqueDarkBars[i + 2] = 160; opaqueDarkBars[i + 3] = 255;
    } else {
      opaqueDarkBars[i] = 20; opaqueDarkBars[i + 1] = 18; opaqueDarkBars[i + 2] = 24; opaqueDarkBars[i + 3] = 255;
    }
  }
  const resOpaque = measureWindows({ rgba: opaqueDarkBars, size, opening, columns: 5, rows: 3 });
  assert.equal(resOpaque.measured, true);
  assert.equal(resOpaque.settings.mode, 'cells');
  assert.ok(Math.abs(resOpaque.settings.gapX - 10) <= 2);
  assert.ok(Math.abs(resOpaque.settings.gapY - 10) <= 2);
});

void test('column-only bars have no false cuts between rows and touching cells match single', () => {
  const size = { width: 600, height: 400 };
  const opening = { x: 100, y: 50, width: 400, height: 300 };
  // Frame with 10 px column bars and no row bars (gapY = 0)
  const colOnlyMask = drawReelMask({
    mode: 'cells',
    opening,
    columns: 5,
    rows: 3,
    gapX: 10,
    gapY: 0,
    radius: 8,
  }, size);
  // Row boundary at y = 150 inside column 0 (x = 140) must stay 255 (no notches or seams)
  for (let y = 146; y <= 154; y++) {
    assert.equal(colOnlyMask[y * size.width + 140], 255, `y=${y} should be open`);
    assert.equal(colOnlyMask[y * size.width + 107], 255, `near col edge y=${y} should be open`);
  }
  const colOnlyOverlay = drawReelOverlay({
    mode: 'cells',
    opening,
    columns: 5,
    rows: 3,
    gapX: 10,
    gapY: 0,
    radius: 8,
  }, size, { darkness: 0.7, softness: 0.5, reach: 10 });
  assert.equal(colOnlyOverlay[(150 * size.width + 140) * 4 + 3], 0);

  // Touching cells with gap 0 and radius 0 must equal single mode pixel-for-pixel
  const nonDivOpening = { x: 67, y: 43, width: 503, height: 301 };
  const mSingle = drawReelMask({ mode: 'single', opening: nonDivOpening, columns: 5, rows: 3, gapX: 0, gapY: 0, radius: 0 }, { width: 640, height: 400 });
  const mCells = drawReelMask({ mode: 'cells', opening: nonDivOpening, columns: 5, rows: 3, gapX: 0, gapY: 0, radius: 0 }, { width: 640, height: 400 });
  assert.deepEqual(mCells, mSingle);
});

void test('measureOpenShare handles single mode with gap and measureMask reports per-cell openness', () => {
  const share = measureOpenShare({
    mode: 'single',
    opening: { x: 100, y: 50, width: 400, height: 300 },
    columns: 5,
    rows: 3,
    gapX: 200,
    gapY: 0,
    radius: 0,
  }, { width: 600, height: 400 });
  assert.equal(share.widthShare, 0);
  assert.equal(share.warns, true);

  // Hand-painted mask covering 60% of each cell's width
  const size = { width: 320, height: 200 };
  const opening = { x: 40, y: 30, width: 250, height: 150 };
  const grid = makeGrid(5, 3, opening);
  const mask = new Uint8Array(size.width * size.height);
  for (let col = 0; col < 5; col++) {
    const x0 = opening.x + col * 50 + 10;
    const x1 = x0 + 30; // 30 / 50 = 60%
    for (let y = opening.y; y < opening.y + opening.height; y++) {
      for (let x = x0; x < x1; x++) mask[y * size.width + x] = 255;
    }
  }
  const measured = measureMask(mask, size, grid);
  assert.ok(Math.abs(measured.widthShare - 0.6) < 0.02);
  assert.equal(measured.heightShare, 1);
  assert.equal(measured.warns, true);
  assert.ok(measured.phoneWindowWidth < 45);
});

void test('overlay softness transitions continuously near 0 without jumping', () => {
  const size = { width: 200, height: 200 };
  const settings: ReelWindowSettings = {
    mode: 'single',
    opening: { x: 20, y: 20, width: 160, height: 160 },
    columns: 1,
    rows: 1,
    gapX: 0,
    gapY: 0,
    radius: 0,
  };
  const alphaAt = (softness: number, inwardPx: number) => {
    const overlay = drawReelOverlay(settings, size, { darkness: 1, softness, reach: 20 });
    return overlay[((20 + inwardPx) * size.width + 100) * 4 + 3]!;
  };
  // At softness 0, all pixels in [0, 19] are 255.
  assert.equal(alphaAt(0, 10), 255);
  // At softness 0.01, solidWidth = 19.8 so inward 10 is still 255 (no jump!).
  assert.equal(alphaAt(0.01, 10), 255);
  // At softness 0.5, solidWidth = 10 so inward 5 is 255, inward 15 is ~128, inward 19 is small.
  assert.equal(alphaAt(0.5, 5), 255);
  assert.ok(alphaAt(0.5, 15) > 90 && alphaAt(0.5, 15) < 160);
  assert.ok(alphaAt(0.5, 19) > 0 && alphaAt(0.5, 19) < 40);
});

void test('sub-pixel tiny window scales coverage by real width instead of drawing 128', () => {
  const size = { width: 100, height: 100 };
  const mask = drawReelMask({
    mode: 'cells',
    opening: { x: 10, y: 10, width: 50, height: 60 },
    columns: 5,
    rows: 3,
    gapX: 9.999, // window width = 0.001
    gapY: 0,
    radius: 0,
  }, size);
  const maxVal = mask.reduce((m, v) => Math.max(m, v), 0);
  assert.ok(maxVal <= 1, `expected sub-pixel window coverage <= 1, got ${maxVal}`);
});

void test('measureWindows handles partial-axis failure, lit openings with bars, and 1px bars', () => {
  const size = { width: 600, height: 400 };
  const opening = { x: 100, y: 50, width: 400, height: 300 };

  // 1. Opaque dark 10 px bars (20), openings lit 40..160 left-to-right -> 10/10 (or fallback, never 0/10)
  const litDarkBars = makeFrameCutout(size, opening, 5, 3, 10);
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const i = (y * size.width + x) * 4;
      if (litDarkBars[i + 3] === 0) {
        const v = Math.round(40 + ((x - opening.x) / opening.width) * 120);
        litDarkBars[i] = v; litDarkBars[i + 1] = v; litDarkBars[i + 2] = v; litDarkBars[i + 3] = 255;
      } else {
        litDarkBars[i] = 20; litDarkBars[i + 1] = 20; litDarkBars[i + 2] = 20; litDarkBars[i + 3] = 255;
      }
    }
  }
  const r1 = measureWindows({ rgba: litDarkBars, size, opening, columns: 5, rows: 3 });
  assert.ok(!r1.measured || (Math.abs(r1.settings.gapX - 10) <= 2 && Math.abs(r1.settings.gapY - 10) <= 2));

  // 2. Opaque light 10 px bars (160), openings lit 20..140 left-to-right -> 10/10 (or fallback, never 0/10)
  const litLightBars = makeFrameCutout(size, opening, 5, 3, 10);
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const i = (y * size.width + x) * 4;
      if (litLightBars[i + 3] === 0) {
        const v = Math.round(20 + ((x - opening.x) / opening.width) * 120);
        litLightBars[i] = v; litLightBars[i + 1] = v; litLightBars[i + 2] = v; litLightBars[i + 3] = 255;
      } else {
        litLightBars[i] = 160; litLightBars[i + 1] = 160; litLightBars[i + 2] = 160; litLightBars[i + 3] = 255;
      }
    }
  }
  const r2 = measureWindows({ rgba: litLightBars, size, opening, columns: 5, rows: 3 });
  assert.ok(!r2.measured || (Math.abs(r2.settings.gapX - 10) <= 2 && Math.abs(r2.settings.gapY - 10) <= 2));

  // 3. Transparent openings, 10 px bars, one of four column bars missing -> fallback (never 0/10)
  const missingOneBar = makeFrameCutout(size, opening, 5, 3, 10);
  const col2X = Math.round(opening.x + (2 * opening.width) / 5);
  for (let row = 0; row < 3; row++) {
    const ry0 = Math.round(opening.y + (row * opening.height) / 3 + 5);
    const ry1 = Math.round(opening.y + ((row + 1) * opening.height) / 3 - 5);
    for (let y = ry0; y < ry1; y++) {
      for (let x = col2X - 6; x <= col2X + 6; x++) {
        missingOneBar[(y * size.width + x) * 4 + 3] = 0;
      }
    }
  }
  const r3 = measureWindows({ rgba: missingOneBar, size, opening, columns: 5, rows: 3 });
  assert.equal(r3.measured, false);

  // 4. Transparent openings, 50 px column bars, 10 px row bars -> fallback (never 50/0)
  const wideColThinRow = makeFrameCutout(size, opening, 5, 3, 10);
  for (let col = 1; col < 5; col++) {
    const cx = Math.round(opening.x + (col * opening.width) / 5);
    for (let y = opening.y; y < opening.y + opening.height; y++) {
      for (let x = cx - 25; x < cx + 25; x++) {
        const i = (y * size.width + x) * 4;
        wideColThinRow[i] = 80; wideColThinRow[i + 1] = 50; wideColThinRow[i + 2] = 30; wideColThinRow[i + 3] = 255;
      }
    }
  }
  const r4 = measureWindows({ rgba: wideColThinRow, size, opening, columns: 5, rows: 3 });
  assert.ok(!r4.measured || (Math.abs(r4.settings.gapX - 50) <= 2 && Math.abs(r4.settings.gapY - 10) <= 2));

  // 5. Opaque frame with outer rail and bars as dark as openings -> fallback
  const darkBarsWithRail = makeFrameCutout(size, opening, 5, 3, 10);
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const i = (y * size.width + x) * 4;
      const inOpening = x >= opening.x && x < opening.x + opening.width && y >= opening.y && y < opening.y + opening.height;
      if (inOpening) {
        darkBarsWithRail[i] = 18; darkBarsWithRail[i + 1] = 16; darkBarsWithRail[i + 2] = 22; darkBarsWithRail[i + 3] = 255;
      } else {
        darkBarsWithRail[i] = 180; darkBarsWithRail[i + 1] = 140; darkBarsWithRail[i + 2] = 90; darkBarsWithRail[i + 3] = 255;
      }
    }
  }
  assert.equal(measureWindows({ rgba: darkBarsWithRail, size, opening, columns: 5, rows: 3 }).measured, false);

  // 6. 1 px transparent-opening bars -> measured: true with both gaps exactly 1
  const onePxBars = makeFrameCutout(size, opening, 5, 3, 1);
  const r6 = measureWindows({ rgba: onePxBars, size, opening, columns: 5, rows: 3 });
  assert.equal(r6.measured, true);
  assert.equal(r6.settings.mode, 'cells');
  assert.equal(r6.settings.gapX, 1);
  assert.equal(r6.settings.gapY, 1);

  // 7. Opaque 5x3, openings 20, faint 10 px col bars (42) and bright row bars (160) -> fallback (never 0/10)
  const faintCol = makeFrameCutout(size, opening, 5, 3, 10);
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const i = (y * size.width + x) * 4;
      if (faintCol[i + 3] === 0) {
        faintCol[i] = 20; faintCol[i + 1] = 20; faintCol[i + 2] = 20; faintCol[i + 3] = 255;
      } else {
        const nearColBar = [1, 2, 3, 4].some(c => Math.abs(x - (opening.x + (c * opening.width) / 5)) <= 6);
        const v = nearColBar ? 42 : 160;
        faintCol[i] = v; faintCol[i + 1] = v; faintCol[i + 2] = v; faintCol[i + 3] = 255;
      }
    }
  }
  const r7 = measureWindows({ rgba: faintCol, size, opening, columns: 5, rows: 3 });
  assert.equal(r7.measured, false);

  // 8. Opaque 5x3, openings 20, bright 10 px col bars (160) and faint row bars (42) -> fallback (never 10/0)
  const faintRow = makeFrameCutout(size, opening, 5, 3, 10);
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const i = (y * size.width + x) * 4;
      if (faintRow[i + 3] === 0) {
        faintRow[i] = 20; faintRow[i + 1] = 20; faintRow[i + 2] = 20; faintRow[i + 3] = 255;
      } else {
        const nearRowBar = [1, 2].some(r => Math.abs(y - (opening.y + (r * opening.height) / 3)) <= 6);
        const v = nearRowBar ? 42 : 160;
        faintRow[i] = v; faintRow[i + 1] = v; faintRow[i + 2] = v; faintRow[i + 3] = 255;
      }
    }
  }
  const r8 = measureWindows({ rgba: faintRow, size, opening, columns: 5, rows: 3 });
  assert.equal(r8.measured, false);

  // 9. Opaque 5x3, openings lit 35..185 top-to-bottom, all bars 20 px at 110 -> 20/20 or fallback (never 0/20)
  const litVertical = makeFrameCutout(size, opening, 5, 3, 20);
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const i = (y * size.width + x) * 4;
      if (litVertical[i + 3] === 0) {
        const v = Math.round(35 + ((y - opening.y) / opening.height) * 150);
        litVertical[i] = v; litVertical[i + 1] = v; litVertical[i + 2] = v; litVertical[i + 3] = 255;
      } else {
        litVertical[i] = 110; litVertical[i + 1] = 110; litVertical[i + 2] = 110; litVertical[i + 3] = 255;
      }
    }
  }
  const r9 = measureWindows({ rgba: litVertical, size, opening, columns: 5, rows: 3 });
  assert.ok(!r9.measured || (Math.abs(r9.settings.gapX - 20) <= 2 && Math.abs(r9.settings.gapY - 20) <= 2));
});

void test('upright guide scales both sides uniformly when a tall requested opening hits height cap', () => {
  const size = reelLimits.uprightConcept; // 672 x 1152
  const guide = drawConceptGuide({
    size,
    columns: 5,
    rows: 3,
    opening: { x: 186, y: 76, width: 300, height: 1000 },
  });
  assert.equal(guide.opening.height, size.height);
  assert.ok(Math.abs(guide.opening.width / guide.opening.height - 300 / 1000) < 0.01);
});

void test('upright 618 and 500 px openings compute phone cell width and warning accurately', () => {
  const size = reelLimits.uprightConcept; // 672 x 1152
  const open618 = measureOpening({ x: 27, y: 386, width: 618, height: 380 }, size, 5, 3);
  assert.equal(open618.tooSmall, false);
  assert.ok(Math.abs(open618.phoneCellWidth - 71.73) < 0.5);

  const open500 = measureOpening({ x: 86, y: 386, width: 500, height: 308 }, size, 5, 3);
  assert.equal(open500.tooSmall, true);
  assert.ok(Math.abs(open500.phoneCellWidth - 58.04) < 0.5);

  const share500 = measureOpenShare({
    mode: 'single',
    opening: { x: 86, y: 386, width: 500, height: 308 },
    columns: 5,
    rows: 3,
    gapX: 0,
    gapY: 0,
    radius: 8,
  }, size);
  assert.ok(Math.abs(share500.phoneCellWidth - 58.04) < 0.5);
});

void test('single mode with 60px gap and Decision 9 rounded corners agree between settings and mask', () => {
  const size = { width: 600, height: 400 };
  const opening = { x: 100, y: 50, width: 400, height: 300 };
  const single60: ReelWindowSettings = {
    mode: 'single',
    opening,
    columns: 5,
    rows: 3,
    gapX: 60,
    gapY: 0,
    radius: 0,
  };
  const sShare = measureOpenShare(single60, size);
  const sMask = measureMask(drawReelMask(single60, size), size, { opening, columns: 5, rows: 3 });
  assert.ok(Math.abs(sShare.widthShare - 0.625) < 0.02);
  assert.ok(Math.abs(sMask.widthShare - 0.625) < 0.02);
  assert.equal(sShare.warns, true);
  assert.equal(sMask.warns, true);

  // Decision 9: 82.5% x 77% with radius 20 should not falsely warn on mask
  const dec9: ReelWindowSettings = {
    mode: 'cells',
    opening: { x: 100, y: 50, width: 500, height: 300 }, // cell 100 x 100
    columns: 5,
    rows: 3,
    gapX: 17.5, // 82.5%
    gapY: 23,   // 77%
    radius: 20,
  };
  const dMask = measureMask(drawReelMask(dec9, size), size, { opening: dec9.opening, columns: 5, rows: 3 });
  assert.equal(dMask.warns, false);
});
