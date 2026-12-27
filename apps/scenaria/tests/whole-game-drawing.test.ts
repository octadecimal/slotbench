import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { z } from 'zod';
import { BuiltScene } from '../../../libs/scenaria/contracts/index.ts';
import { sceneView } from '../../../libs/scenaria/renderer/views.ts';
import { checkReels, composite, coveragePicture, drawScene, provisionalSymbols } from '../../../libs/scenaria/scene/index.ts';
import { scene, syntheticImages } from '../../../libs/scenaria/testing/index.ts';
import { renderBuild } from '../worker/build-art.ts';
import { slotMask, slotScene, slotSize } from './slot-fixture.ts';

const fixturePath = (name: string) => fileURLToPath(import.meta.resolve('@slotbench/scene/fixtures/' + name));

async function loadWholeGame() {
  const doc = BuiltScene.parse(JSON.parse(readFileSync(fixturePath('whole-game.json'), 'utf8')));
  const files = z.record(z.string(), z.string()).parse(JSON.parse(readFileSync(fixturePath('whole-game-images.json'), 'utf8')));
  const rawFiles = new Map<string, Uint8Array>();
  const images = new Map<string, Uint8Array>();
  for (const [id, file] of Object.entries(files)) {
    const png = readFileSync(fixturePath(file));
    rawFiles.set(id, png);
    const { data } = await sharp(png).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    images.set(id, new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  }
  const store: Parameters<typeof renderBuild>[0] = {
    async read(_project, id) {
      const bytes = rawFiles.get(id);
      if (!bytes) throw new Error('Missing fixture image ' + id);
      const { width, height } = await sharp(bytes).metadata();
      return { width, height, bytes: Buffer.from(bytes), format: 'png', sha256: '' };
    },
  };
  return { doc, images, store };
}

void test('sceneView defaults to landscape and normal look, and supports portrait and bonus look', async () => {
  const { doc } = await loadWholeGame();
  const land = sceneView(doc);
  assert.deepEqual(land.size, { width: 320, height: 180 });
  assert.equal(land.smooth, true);
  assert.equal(land.cells?.length, 9);

  const port = sceneView(doc, undefined, 0, { layout: 'portrait', look: 'bonus' });
  assert.deepEqual(port.size, { width: 180, height: 320 });
  assert.equal(port.smooth, true);
  assert.equal(port.sprites.find(s => s.elementId === 'host-shadow')?.imageId, 'host-shadow-port-bonus-1');

  const existing = sceneView(scene(true));
  assert.equal(existing.smooth, false);
});

void test('renderBuild draws whole-game in both layouts and looks and matches reference PNGs', async () => {
  const { doc, images, store } = await loadWholeGame();
  const cases = [
    { layout: 'landscape' as const, look: undefined, file: 'whole-game-landscape.png' },
    { layout: 'landscape' as const, look: 'bonus', file: 'whole-game-landscape-bonus.png' },
    { layout: 'portrait' as const, look: undefined, file: 'whole-game-portrait.png' },
    { layout: 'portrait' as const, look: 'bonus', file: 'whole-game-portrait-bonus.png' },
  ];
  for (const { layout, look, file } of cases) {
    const built = await renderBuild(store, doc, 0, look ? { layout, look } : { layout });
    const drawn = drawScene(doc, 0, look ? { layout, look } : { layout });
    const size = layout === 'portrait' ? doc.layouts.portrait!.size : doc.layouts.landscape.size;
    assert.deepEqual(built.dimensions, size);
    const expected = composite(size, drawn.sprites, images, drawn.smooth);
    assert.ok(Buffer.from(built.rgba).equals(expected), `${layout}/${look ?? 'normal'} renderBuild mismatch`);

    const { data: refData } = await sharp(fixturePath(file)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.ok(Buffer.from(built.rgba).equals(refData), `${file} reference mismatch`);
  }
});

void test('portrait layout scales the soft reel mask edge, keeps shadows outside hosts, and spins at three offsets', async () => {
  const { doc, images } = await loadWholeGame();
  const portSize = doc.layouts.portrait!.size;
  const frames = [0, 0.35, 0.7].map(offset => {
    const drawn = drawScene(doc, offset, { layout: 'portrait' });
    return composite(portSize, drawn.sprites, images, drawn.smooth);
  });
  assert.notDeepEqual(frames[0], frames[1]);
  assert.notDeepEqual(frames[1], frames[2]);
  assert.notDeepEqual(frames[0], frames[2]);

  // Verify frame-shadow extends beyond frame's rectangle in landscape.
  const withoutShadow = structuredClone(doc);
  withoutShadow.layouts.landscape.placements['frame-shadow']!.visible = false;
  const landSize = doc.layouts.landscape.size;
  const withSh = composite(landSize, drawScene(doc).sprites, images, true);
  const noSh = composite(landSize, drawScene(withoutShadow).sprites, images, true);
  // Frame is at (119, 78) + safeArea (20, 10) = (139, 88) with pivot (83, 62), so x: 56..222, y: 26..150.
  // Frame-shadow is at (123, 82) + safeArea (20, 10) = (143, 92) size 176x132, extending to x=231.
  const idx = (135 * landSize.width + 225) * 4;
  assert.notEqual(withSh[idx], noSh[idx]);

  // Verify portrait scaled mask soft edge matches expected coverage * unmasked alpha (and fails if coverage is rounded).
  const reelsOnly = sceneView(doc, 'reels', 0, { layout: 'portrait' });
  const reelsRgba = composite(portSize, reelsOnly.sprites, images, true);
  const unmaskedSprites = reelsOnly.sprites.map(s => {
    const copy = { ...s };
    delete copy.clip;
    return copy;
  });
  const noMaskRgba = composite(portSize, unmaskedSprites, images, true);
  const maskCov = coveragePicture(reelsOnly.sprites.find(s => s.clip)!.clip!, portSize, images);
  // Outside the opening (x=15, y=100) alpha must be 0.
  assert.equal(reelsRgba[(100 * portSize.width + 15) * 4 + 3], 0);
  for (const { x, y, unmaskedAlpha, coverage, expected } of [
    { x: 45, y: 123, unmaskedAlpha: 179, coverage: 170, expected: 119 },
    { x: 127, y: 98, unmaskedAlpha: 255, coverage: 85, expected: 85 },
    { x: 44, y: 98, unmaskedAlpha: 106, coverage: 85, expected: 35 },
    { x: 126, y: 99, unmaskedAlpha: 255, coverage: 170, expected: 170 },
  ]) {
    const idx = (y * portSize.width + x) * 4;
    assert.equal(noMaskRgba[idx + 3], unmaskedAlpha, `unmasked alpha at (${x}, ${y})`);
    assert.equal(maskCov[idx], coverage, `mask coverage at (${x}, ${y})`);
    const actual = reelsRgba[idx + 3]!;
    assert.ok(Math.abs(actual - expected) <= 1, `masked alpha at (${x}, ${y}): got ${actual}, expected ${expected}±1`);
  }
});

void test('a 300px symbol drawn in a small cell on a light ground has its center color, blended edge, and no dark halo', () => {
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
  const images = syntheticImages();
  // Light background (240, 245, 250, 255)
  const bg = new Uint8Array(320 * 180 * 4);
  for (let i = 0; i < bg.length; i += 4) {
    bg[i] = 240; bg[i + 1] = 245; bg[i + 2] = 250; bg[i + 3] = 255;
  }
  images.set('plate-1', bg);
  // 300x300 symbol: bright yellow circle (255, 220, 80, 255) on transparent (0, 0, 0, 0)
  const sym = new Uint8Array(300 * 300 * 4);
  for (let y = 0; y < 300; y++) {
    for (let x = 0; x < 300; x++) {
      if (Math.hypot(x + 0.5 - 150, y + 0.5 - 150) <= 110) {
        const i = (y * 300 + x) * 4;
        sym[i] = 255; sym[i + 1] = 220; sym[i + 2] = 80; sym[i + 3] = 255;
      }
    }
  }
  images.set('big-sym-1', sym);
  const { sprites, smooth } = drawScene(doc);
  assert.equal(smooth, true);
  const rgba = composite(doc.layouts.landscape.size, sprites, images, smooth);
  // Center of first cell (80, 50) must show the symbol's own color (255, 220, 80).
  const center = (50 * 320 + 80) * 4;
  assert.deepEqual([rgba[center], rgba[center + 1], rgba[center + 2]], [255, 220, 80]);
  // Every pixel inside the first cell (60..100, 30..70) must not dip below min(symbol, bg) = (240, 220, 80) - 2.
  let blended = 0;
  for (let y = 30; y < 70; y++) {
    for (let x = 60; x < 100; x++) {
      const i = (y * 320 + x) * 4;
      assert.ok(rgba[i]! >= 238, `dark red edge at ${x},${y}: ${rgba[i]}`);
      assert.ok(rgba[i + 1]! >= 218, `dark green edge at ${x},${y}: ${rgba[i + 1]}`);
      assert.ok(rgba[i + 2]! >= 78, `dark blue edge at ${x},${y}: ${rgba[i + 2]}`);
      if (rgba[i + 2]! > 85 && rgba[i + 2]! < 245) blended++;
    }
  }
  assert.ok(blended > 0, 'expected blended edge pixels between symbol and background');
});

void test('checkReels gives the same answer for listed symbols (including dot ids) as for built-in ones', async () => {
  const mask = await slotMask('curved');
  const { grid } = slotScene();
  const builtin = checkReels({ grid: { ...grid, symbols: Array.from({ length: grid.symbols.length }, () => provisionalSymbols[0]!) }, size: slotSize, mask, offset: 0.25 });
  const listed = checkReels({
    grid: { ...grid, symbols: grid.symbols.map((_, i) => i % 2 === 0 ? 'sym.dot' : 'sym_tall') },
    size: slotSize,
    mask,
    offset: 0.25,
  });
  assert.deepEqual(listed, builtin);

  // Existing scene keeps today's exact answer.
  const today = checkReels({ grid, size: slotSize, mask, offset: 0.25 });
  assert.equal(today.passes, true);
  assert.equal(today.fits, true);

  // Whole-game grid gives the exact same result as the same grid of built-in shapes, at rest and at 0.25.
  const { doc } = await loadWholeGame();
  const landSize = doc.layouts.landscape.size;
  const { data: maskRgba } = await sharp(fixturePath('whole-game/reel-mask.png')).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const wgMask = new Uint8Array(landSize.width * landSize.height);
  for (let i = 0; i < wgMask.length; i++) wgMask[i] = maskRgba[i * 4]!;
  const wgBuiltinGrid = {
    ...doc.grid,
    symbols: Array.from({ length: doc.grid.symbols.length }, () => provisionalSymbols[0]!),
  };
  for (const offset of [0, 0.25]) {
    assert.deepEqual(
      checkReels({ grid: doc.grid, size: landSize, mask: wgMask, offset }),
      checkReels({ grid: wgBuiltinGrid, size: landSize, mask: wgMask, offset }),
    );
  }

  // Passing stored symbol sprites or symbolShadow sprites to checkReels throws RangeError.
  const wgSprites = drawScene(doc, 0).sprites;
  const storedSprite = wgSprites.find(s => s.kind === 'reels' && s.stored);
  const shadowSprite = wgSprites.find(s => s.kind === 'symbolShadow');
  assert.ok(storedSprite);
  assert.ok(shadowSprite);
  assert.throws(
    () => checkReels({ grid: doc.grid, size: landSize, mask: wgMask, offset: 0, sprites: [storedSprite] }),
    { name: 'RangeError', message: 'checkReels does not accept stored symbol sprites' },
  );
  assert.throws(
    () => checkReels({ grid: doc.grid, size: landSize, mask: wgMask, offset: 0, sprites: [shadowSprite] }),
    { name: 'RangeError', message: 'checkReels does not accept symbolShadow sprites' },
  );
});
