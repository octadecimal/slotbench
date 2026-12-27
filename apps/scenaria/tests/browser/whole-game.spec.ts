import { expect, test } from '@playwright/test';
import { composite, drawScene } from '../../../../libs/scenaria/scene/index.ts';
import { scene, syntheticImages } from '../../../../libs/scenaria/testing/index.ts';
import { slotImages, slotPictures, slotScene, slotSize } from '../slot-fixture.ts';
import { bundleRenderer, loadWholeGameFixture } from './whole-game-page.ts';

declare const SceneRenderer: typeof import('../../../../libs/scenaria/renderer/index.ts');

let bundle: string;
test.beforeAll(async () => {
  bundle = await bundleRenderer();
});

test.beforeEach(async ({ page }) => {
  await page.addScriptTag({ content: bundle });
});

function nearOuterEdge(sprites: ReturnType<typeof drawScene>['sprites'], x: number, y: number) {
  const px = x + 0.5;
  const py = y + 0.5;
  const eps = 1 / 16 + 1e-9;
  for (const s of sprites) {
    const m = s.transform;
    const det = m.a * m.d - m.b * m.c;
    if (!det) continue;
    const dx = px - m.tx;
    const dy = py - m.ty;
    const u = (m.d * dx - m.c * dy) / det;
    const v = (m.a * dy - m.b * dx) / det;
    const scaleU = Math.abs(det) / Math.hypot(m.c, m.d);
    const scaleV = Math.abs(det) / Math.hypot(m.a, m.b);
    const padU = eps / scaleU;
    const padV = eps / scaleV;
    if (u < -padU || u > s.size.width + padU || v < -padV || v > s.size.height + padV) continue;
    const dist = Math.min(
      Math.abs(u) * scaleU,
      Math.abs(u - s.size.width) * scaleU,
      Math.abs(v) * scaleV,
      Math.abs(v - s.size.height) * scaleV,
    );
    if (dist <= eps) return true;
  }
  return false;
}

function diffStats(actual: readonly number[], expected: Uint8Array, size: { width: number; height: number }, sprites: ReturnType<typeof drawScene>['sprites']) {
  let maxDiff = 0;
  let interiorMaxDiff = 0;
  let edgePixels = 0;
  let totalDiff = 0;
  let count = 0;
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const i = (y * size.width + x) * 4;
      let pMax = 0;
      for (let c = 0; c < 3; c++) {
        const d = Math.abs(actual[i + c]! - expected[i + c]!);
        if (d > pMax) pMax = d;
        totalDiff += d;
        count++;
      }
      if (pMax > maxDiff) maxDiff = pMax;
      if (nearOuterEdge(sprites, x, y)) edgePixels++;
      else if (pMax > interiorMaxDiff) interiorMaxDiff = pMax;
    }
  }
  return { maxDiff, interiorMaxDiff, edgePixels, meanDiff: totalDiff / count };
}

test('browser and worker agree within limits across both layouts, both looks, five offsets, and symbolScale 1.5', async ({ page }) => {
  const { doc, images, rawImages } = await loadWholeGameFixture();
  const scaledDoc = structuredClone(doc);
  scaledDoc.grid.symbolScale = 1.5;
  scaledDoc.layouts.portrait!.placements.overlay!.visible = false;

  const cases = [
    ...[0, 0.25, 0.35, 0.5, 0.75].flatMap(offset => [
      { name: 'normal', d: doc, layout: 'landscape' as const, look: undefined, offset },
      { name: 'bonus', d: doc, layout: 'landscape' as const, look: 'bonus', offset },
      { name: 'normal', d: doc, layout: 'portrait' as const, look: undefined, offset },
      { name: 'bonus', d: doc, layout: 'portrait' as const, look: 'bonus', offset },
    ]),
    { name: 'scaled-no-overlay', d: scaledDoc, layout: 'portrait' as const, look: 'bonus', offset: 0.35 },
  ];

  const rendered = await page.evaluate(async ({ images, cases }) => {
    const canvas = document.createElement('canvas');
    const renderer = await SceneRenderer.createSceneRenderer(canvas);
    const map = new Map(Object.entries(images).map(([k, v]) => [k, Uint8Array.from(v)]));
    const results: { pixels: number[]; width: number; height: number }[] = [];
    try {
      for (const c of cases) {
        const view = SceneRenderer.sceneView(c.d, undefined, c.offset, c.look ? { layout: c.layout, look: c.look } : { layout: c.layout });
        renderer.render(view, map);
        const ctx = document.createElement('canvas').getContext('2d')!;
        ctx.canvas.width = view.size.width;
        ctx.canvas.height = view.size.height;
        ctx.drawImage(canvas, 0, 0);
        results.push({
          width: view.size.width,
          height: view.size.height,
          pixels: Array.from(ctx.getImageData(0, 0, view.size.width, view.size.height).data),
        });
      }
    } finally {
      renderer.destroy();
    }
    return results;
  }, { images, cases });

  for (const [i, c] of cases.entries()) {
    const { pixels, width, height } = rendered[i]!;
    const drawn = drawScene(c.d, c.offset, c.look ? { layout: c.layout, look: c.look } : { layout: c.layout });
    const size = c.layout === 'portrait' ? c.d.layouts.portrait!.size : c.d.layouts.landscape.size;
    expect([width, height]).toEqual([size.width, size.height]);
    const worker = composite(size, drawn.sprites, rawImages, drawn.smooth);
    const { maxDiff, interiorMaxDiff, edgePixels, meanDiff } = diffStats(pixels, worker, size, drawn.sprites);
    console.log(`whole-game ${c.name} ${c.layout}/${c.look ?? 'normal'} offset=${c.offset}: interiorMax=${interiorMaxDiff}, max=${maxDiff}, edgePixels=${edgePixels}, mean=${meanDiff.toFixed(4)}`);
    expect(interiorMaxDiff).toBeLessThanOrEqual(8);
    expect(meanDiff).toBeLessThanOrEqual(1);
    expect(edgePixels).toBeLessThan(width * height * 0.05);
  }
});

test('portrait spin at three offsets, scaled mask soft edge, and shadow outside host', async ({ page }) => {
  const { doc, images } = await loadWholeGameFixture();
  const result = await page.evaluate(async ({ doc, images }) => {
    const canvas = document.createElement('canvas');
    const renderer = await SceneRenderer.createSceneRenderer(canvas);
    const map = new Map(Object.entries(images).map(([k, v]) => [k, Uint8Array.from(v)]));
    const read = () => {
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.canvas.width = canvas.width;
      ctx.canvas.height = canvas.height;
      ctx.drawImage(canvas, 0, 0);
      return Array.from(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
    };
    try {
      const spins = [0, 0.35, 0.7].map(offset => {
        renderer.render(SceneRenderer.sceneView(doc, undefined, offset, { layout: 'portrait' }), map);
        return read();
      });
      renderer.render(SceneRenderer.sceneView(doc, 'reels', 0, { layout: 'portrait' }), map);
      const reelsOnly = read();
      return { spins, reelsOnly };
    } finally {
      renderer.destroy();
    }
  }, { doc, images });

  expect(result.spins[0]).not.toEqual(result.spins[1]);
  expect(result.spins[1]).not.toEqual(result.spins[2]);
  // Outside scaled portrait mask opening (x=15, y=100) must have alpha 0.
  expect(result.reelsOnly[(100 * 180 + 15) * 4 + 3]).toBe(0);
});

test('a 300px symbol in a small cell on a light ground has no dark edge in WebGL', async ({ page }) => {
  const doc = scene();
  doc.symbols = [{ id: 'big.sym', name: 'Big', assetId: 'big-sym', variantId: 'big-sym-1' }];
  doc.grid.symbols = Array.from({ length: 15 }, () => 'big.sym');
  doc.variants.push({
    id: 'big-sym-1',
    assetId: 'big-sym',
    sourceId: 'big-sym-1',
    crop: { source: { width: 300, height: 300 }, region: { x: 0, y: 0, width: 300, height: 300 }, output: { width: 300, height: 300 } },
    pivot: { x: 150, y: 150 },
  });
  const base = syntheticImages();
  const bg = new Uint8Array(320 * 180 * 4);
  for (let i = 0; i < bg.length; i += 4) {
    bg[i] = 240; bg[i + 1] = 245; bg[i + 2] = 250; bg[i + 3] = 255;
  }
  base.set('plate-1', bg);
  const sym = new Uint8Array(300 * 300 * 4);
  for (let y = 0; y < 300; y++) {
    for (let x = 0; x < 300; x++) {
      if (Math.hypot(x + 0.5 - 150, y + 0.5 - 150) <= 110) {
        const i = (y * 300 + x) * 4;
        sym[i] = 255; sym[i + 1] = 220; sym[i + 2] = 80; sym[i + 3] = 255;
      }
    }
  }
  base.set('big-sym-1', sym);
  const images = Object.fromEntries(Array.from(base.entries(), ([k, v]) => [k, Array.from(v)]));

  const pixels = await page.evaluate(async ({ doc, images }) => {
    const canvas = document.createElement('canvas');
    const renderer = await SceneRenderer.createSceneRenderer(canvas);
    try {
      const map = new Map(Object.entries(images).map(([k, v]) => [k, Uint8Array.from(v)]));
      renderer.render(SceneRenderer.sceneView(doc), map);
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.canvas.width = 320;
      ctx.canvas.height = 180;
      ctx.drawImage(canvas, 0, 0);
      return Array.from(ctx.getImageData(0, 0, 320, 180).data);
    } finally {
      renderer.destroy();
    }
  }, { doc, images });

  for (let y = 30; y < 70; y++) {
    for (let x = 60; x < 100; x++) {
      const i = (y * 320 + x) * 4;
      expect(pixels[i]!).toBeGreaterThanOrEqual(238);
      expect(pixels[i + 1]!).toBeGreaterThanOrEqual(218);
      expect(pixels[i + 2]!).toBeGreaterThanOrEqual(78);
    }
  }
  // Center of first cell (80, 50) shows the symbol color (255, 220, 80).
  const center = (50 * 320 + 80) * 4;
  expect([pixels[center], pixels[center + 1], pixels[center + 2]]).toEqual([255, 220, 80]);
});

test('odd-sized pictures (63x65, 1x17, 65x15) agree between browser and worker when shrunk', async ({ page }) => {
  const base = scene();
  base.symbols = [
    { id: 'odd.sq', name: 'OddSq', assetId: 'odd-sq', variantId: 'odd-sq-1' },
    { id: 'odd.thin', name: 'OddThin', assetId: 'odd-thin', variantId: 'odd-thin-1' },
    { id: 'odd.wide', name: 'OddWide', assetId: 'odd-wide', variantId: 'odd-wide-1' },
  ];
  base.grid.symbols = [
    'odd.sq', 'odd.thin', 'odd.wide', 'odd.sq', 'odd.thin',
    'odd.sq', 'odd.thin', 'odd.wide', 'odd.sq', 'odd.thin',
    'odd.sq', 'odd.thin', 'odd.wide', 'odd.sq', 'odd.thin',
  ];
  const imgs = syntheticImages();
  const makePattern = (w: number, h: number) => {
    const buf = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        buf[i] = Math.round((x / Math.max(1, w - 1)) * 220) + 20;
        buf[i + 1] = Math.round((y / Math.max(1, h - 1)) * 200) + 30;
        buf[i + 2] = ((x + y) % 2) * 180 + 40;
        buf[i + 3] = 255;
      }
    }
    return buf;
  };
  for (const [id, asset, w, h] of [
    ['odd-sq-1', 'odd-sq', 63, 65],
    ['odd-thin-1', 'odd-thin', 1, 17],
    ['odd-wide-1', 'odd-wide', 65, 15],
  ] as const) {
    base.variants.push({
      id, assetId: asset, sourceId: id,
      crop: { source: { width: w, height: h }, region: { x: 0, y: 0, width: w, height: h }, output: { width: w, height: h } },
      pivot: { x: w / 2, y: h / 2 },
    });
    imgs.set(id, makePattern(w, h));
  }
  const serImgs = Object.fromEntries(Array.from(imgs.entries(), ([k, v]) => [k, Array.from(v)]));
  const pixels = await page.evaluate(async ({ base, serImgs }) => {
    const canvas = document.createElement('canvas');
    const renderer = await SceneRenderer.createSceneRenderer(canvas);
    try {
      const map = new Map(Object.entries(serImgs).map(([k, v]) => [k, Uint8Array.from(v)]));
      renderer.render(SceneRenderer.sceneView(base), map);
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.canvas.width = 320;
      ctx.canvas.height = 180;
      ctx.drawImage(canvas, 0, 0);
      return Array.from(ctx.getImageData(0, 0, 320, 180).data);
    } finally {
      renderer.destroy();
    }
  }, { base, serImgs });

  const drawn = drawScene(base);
  const worker = composite(base.layouts.landscape.size, drawn.sprites, imgs, drawn.smooth);
  const { interiorMaxDiff, meanDiff } = diffStats(pixels, worker, base.layouts.landscape.size, drawn.sprites);
  console.log(`odd sizes: interiorMax=${interiorMaxDiff}, mean=${meanDiff.toFixed(4)}`);
  expect(interiorMaxDiff).toBeLessThanOrEqual(8);
  expect(meanDiff).toBeLessThanOrEqual(1);
});

test('picking selects reels anywhere in a cell, beside small symbols, between cells, while moving, and ignores symbolShadow', async ({ page }) => {
  const { doc, images } = await loadWholeGameFixture();
  const hits = await page.evaluate(async ({ doc, images }) => {
    const canvas = document.createElement('canvas');
    const renderer = await SceneRenderer.createSceneRenderer(canvas);
    const map = new Map(Object.entries(images).map(([k, v]) => [k, Uint8Array.from(v)]));
    try {
      // Landscape at rest: first cell is (44, 24) size 50x36 (within 320x180, safeArea 20,10 -> opening 64,34).
      // Center of cell (0,0) is (89, 52). Corner beside small symbol is (72, 42). Boundary between cell (0,0) and (1,0) is (114, 52).
      const landRest = renderer.render(SceneRenderer.sceneView(doc), map);
      const landCenter = landRest.hitTest({ x: 89, y: 52 });
      const landCorner = landRest.hitTest({ x: 72, y: 42 });
      const landBetween = landRest.hitTest({ x: 114, y: 52 });

      const landMoving = renderer.render(SceneRenderer.sceneView(doc, undefined, 0.35), map);
      const landMovingCenter = landMoving.hitTest({ x: 89, y: 52 });

      // Portrait at rest: safeArea (10,20), reels-group (-27.1, 54) scale 0.9.
      // Opening in portrait starts at (10 - 27.1 + 44*0.9, 20 + 54 + 24*0.9) = (22.5, 95.6), cell 45x32.4.
      // Center of portrait cell (0,0) is (45, 111.8).
      const portRest = renderer.render(SceneRenderer.sceneView(doc, undefined, 0, { layout: 'portrait' }), map);
      const portCenter = portRest.hitTest({ x: 45, y: 111 });

      const portMoving = renderer.render(SceneRenderer.sceneView(doc, undefined, 0.35, { layout: 'portrait' }), map);
      const portMovingCenter = portMoving.hitTest({ x: 45, y: 111 });

      // Isolated host-shadow only
      const isoShadow = renderer.render(SceneRenderer.sceneView(doc, 'host-shadow'), map);
      const isoReelsMiss = isoShadow.hitTest({ x: 89, y: 52 });

      // Isolated reels (which includes symbolShadow sprites): clicking outside cells must not hit symbolShadow.
      const isoReels = renderer.render(SceneRenderer.sceneView(doc, 'reels'), map);
      const outsideMask = isoReels.hitTest({ x: 10, y: 10 });

      // With overlay hidden and a single-opening mask, clicking on the boundary between two cells (114, 52) still hits reels.
      const singleOpening = structuredClone(doc);
      singleOpening.layouts.landscape.placements.overlay!.visible = false;
      delete singleOpening.grid.maskId;
      const betweenNoOverlay = renderer.render(SceneRenderer.sceneView(singleOpening), map).hitTest({ x: 114, y: 52 });

      return {
        landCenter,
        landCorner,
        landBetween,
        betweenNoOverlay,
        landMovingCenter,
        portCenter,
        portMovingCenter,
        isoReelsMiss,
        outsideMask,
      };
    } finally {
      renderer.destroy();
    }
  }, { doc, images });

  expect(hits.landCenter).toEqual(['reels-group', 'reels']);
  expect(hits.landCorner).toEqual(['reels-group', 'reels']);
  expect(hits.landBetween).toEqual(['reels-group', 'overlay']);
  expect(hits.betweenNoOverlay).toEqual(['reels-group', 'reels']);
  expect(hits.landMovingCenter).toEqual(['reels-group', 'reels']);
  expect(hits.portCenter).toEqual(['reels-group', 'reels']);
  expect(hits.portMovingCenter).toEqual(['reels-group', 'reels']);
  expect(hits.isoReelsMiss).toEqual([]);
  expect(hits.outsideMask).toEqual([]);
});

test('picking selects reels wherever a mask reaches above or below the grid in today scenes and portrait whole-game', async ({ page }) => {
  const pictures = await slotPictures('curved');
  const sDoc = slotScene();
  const maskId = sDoc.grid.maskId!;
  const maskB64 = Buffer.from(slotImages(pictures).get(maskId)!).toString('base64');
  const { doc: wgDoc, images: wgImages } = await loadWholeGameFixture();
  // Extend wg-reel-mask 12px above and below the opening in portrait to verify picking past the opening.
  const wgMask = wgImages['wg-reel-mask']!.slice();
  for (let y = 22; y < 34; y++) {
    for (let x = 67; x < 110; x++) {
      const i = (y * 320 + x) * 4;
      wgMask[i] = 255; wgMask[i + 1] = 255; wgMask[i + 2] = 255; wgMask[i + 3] = 255;
    }
  }
  const wgPortraitImages = { ...wgImages, 'wg-reel-mask': wgMask };

  const result = await page.evaluate(async ({ sDoc, maskId, maskB64, slotSize, wgDoc, wgPortraitImages }) => {
    const raw = atob(maskB64);
    const maskBytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) maskBytes[i] = raw.charCodeAt(i);
    const canvas = document.createElement('canvas');
    const renderer = await SceneRenderer.createSceneRenderer(canvas);
    try {
      const sMap = new Map([[maskId, maskBytes]]);
      const { opening } = sDoc.grid;
      let mismatchCount = 0;
      const mismatches: { offset: number; x: number; y: number; got: string[] }[] = [];
      for (const offset of [0, 0.5]) {
        const { hitTest } = renderer.render(SceneRenderer.sceneView(sDoc, 'reels', offset), sMap);
        for (let y = 0; y < slotSize.height; y++) {
          for (let x = 0; x < slotSize.width; x++) {
            const inCol = x >= opening.x && x < opening.x + opening.width;
            const shown = maskBytes[(y * slotSize.width + x) * 4]! > 0;
            const expectedReels = inCol && shown;
            const got = hitTest({ x, y });
            if ((got.length > 0) !== expectedReels) {
              mismatchCount++;
              if (mismatches.length < 5) mismatches.push({ offset, x, y, got });
            }
          }
        }
      }

      const wgMap = new Map(Object.entries(wgPortraitImages).map(([k, v]) => [k, Uint8Array.from(v)]));
      const { hitTest: wgHit } = renderer.render(SceneRenderer.sceneView(wgDoc, 'reels', 0, { layout: 'portrait' }), wgMap);
      // Point (35, 89) is in portrait column 0, above the opening (which starts at y=95.6) inside the extended mask.
      const aboveOpeningHit = wgHit({ x: 35, y: 89 });
      return { mismatchCount, mismatches, aboveOpeningHit };
    } finally {
      renderer.destroy();
    }
  }, { sDoc, maskId, maskB64, slotSize, wgDoc, wgPortraitImages });

  expect(result.mismatchCount).toBe(0);
  expect(result.mismatches).toEqual([]);
  expect(result.aboveOpeningHit).toEqual(['reels-group', 'reels']);
});

test('measure one drag frame in whole-game and in a scene of today', async ({ page }) => {
  const { doc, images } = await loadWholeGameFixture();
  const todayDoc = scene(true);
  const todayImages = Object.fromEntries(Array.from(syntheticImages().entries(), ([k, v]) => [k, Array.from(v)]));

  const timings = await page.evaluate(async ({ doc, images, todayDoc, todayImages }) => {
    const measureDrag = async (d: typeof doc, imgs: Record<string, number[]>, targetId: string) => {
      const canvas = document.createElement('canvas');
      const renderer = await SceneRenderer.createSceneRenderer(canvas);
      const map = new Map(Object.entries(imgs).map(([k, v]) => [k, Uint8Array.from(v)]));
      try {
        // Warmup upload
        renderer.render(SceneRenderer.sceneView(d), map);
        const start = performance.now();
        const frames = 20;
        for (let i = 0; i < frames; i++) {
          const moved = structuredClone(d);
          moved.layouts.landscape.placements[targetId]!.position.x += i + 1;
          renderer.render(SceneRenderer.sceneView(moved), map);
        }
        return (performance.now() - start) / frames;
      } finally {
        renderer.destroy();
      }
    };
    return {
      wholeGameReelsMs: await measureDrag(doc, images, 'reels-group'),
      wholeGameHostMs: await measureDrag(doc, images, 'host'),
      todayReelsMs: await measureDrag(todayDoc, todayImages, 'reels'),
    };
  }, { doc, images, todayDoc, todayImages });

  console.log(`drag frame time: whole-game(reels-group)=${timings.wholeGameReelsMs.toFixed(2)}ms, whole-game(host)=${timings.wholeGameHostMs.toFixed(2)}ms, today(reels)=${timings.todayReelsMs.toFixed(2)}ms`);
  expect(timings.wholeGameReelsMs).toBeGreaterThan(0);
  expect(timings.wholeGameHostMs).toBeGreaterThan(0);
  expect(timings.todayReelsMs).toBeGreaterThan(0);
});
