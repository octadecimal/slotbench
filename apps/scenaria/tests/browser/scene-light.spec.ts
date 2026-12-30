import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { build, preview } from 'vite';
import { BuiltScene, drawScene, transformPoint, type Sprite } from '@slotbench/scene';
import { lightCases, lightFixturePose } from '../../tools/scene-light/cases.ts';
import { syntheticLightImages, withDaylight } from '../../tools/scene-light/synthetic.ts';
import { bundleRenderer } from './whole-game-page.ts';

declare const SceneRenderer: typeof import('../../../../libs/scenaria/renderer/index.ts');

function trackGlConsole(page: Page) {
  const issues: string[] = [];
  const onConsole = (msg: { type: () => string; text: () => string }) => {
    const text = msg.text();
    if (/GPU stall due to ReadPixels/i.test(text)) return;
    if (/pixijs|webgl|shader|useprogram|precision/i.test(text) || msg.type() === 'error') {
      issues.push(`${msg.type()}: ${text}`);
    }
  };
  const onPageError = (err: Error) => issues.push(`pageerror: ${err.message}`);
  page.on('console', onConsole);
  page.on('pageerror', onPageError);
  return () => {
    page.off('console', onConsole);
    page.off('pageerror', onPageError);
    expect(issues, 'PixiJS/WebGL console diagnostics').toEqual([]);
  };
}

function nearEdge(sprite: Sprite, px: number, py: number) {
  const { width, height } = sprite.size;
  const corners = [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }]
    .map(point => transformPoint(sprite.transform, point));
  return corners.some((a, i) => {
    const b = corners[(i + 1) % corners.length]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const t = Math.min(1, Math.max(0, ((px - a.x) * dx + (py - a.y) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(px - a.x - dx * t, py - a.y - dy * t) <= 1 / 16;
  });
}

test('WebGL matches the worker’s lamp and sun references', async ({ page }) => {
  const assertNoGlIssues = trackGlConsole(page);
  const fixture = (path: string) => new URL(import.meta.resolve('@slotbench/scene/fixtures/' + path));
  const doc = BuiltScene.parse(JSON.parse(await readFile(fixture('scene-light.json'), 'utf8')));
  const images = [doc, withDaylight(doc)].map(scene =>
    Object.fromEntries([...syntheticLightImages(scene)].map(([id, bytes]) => [id, Array.from(bytes)])));
  const cases = lightCases.map(c => lightFixturePose(doc, c));
  await page.addScriptTag({ content: await bundleRenderer() });
  const results = await page.evaluate(async ({ cases, images }) => {
    const canvas = document.createElement('canvas');
    const renderer = await SceneRenderer.createSceneRenderer(canvas);
    const maps = images.map(image => new Map(Object.entries(image).map(([id, bytes]) => [id, Uint8Array.from(bytes)])));
    try {
      return cases.map(({ scene, options }) => {
        const view = SceneRenderer.sceneView(scene, undefined, 0, options);
        const { hitTest } = renderer.render(view, maps[scene.hierarchy.elements.some(e => e.id === 'sun') ? 1 : 0]!);
        if (hitTest({ x: 4, y: 4 }).join() !== 'plate') throw new Error('Light intercepted a background click');
        const ctx = document.createElement('canvas').getContext('2d')!;
        ctx.canvas.width = canvas.width;
        ctx.canvas.height = canvas.height;
        ctx.drawImage(canvas, 0, 0);
        return Array.from(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
      });
    } finally {
      renderer.destroy();
    }
  }, { cases, images });

  for (const [index, { scene, size, options }] of cases.entries()) {
    const name = lightCases[index]!.name;
    const reference = await sharp(await readFile(fixture('scene-light/' + name + '.png'))).raw().toBuffer();
    const { sprites } = drawScene(scene, 0, options);
    let total = 0;
    let max = 0;
    for (let i = 0; i < reference.length; i += 4) {
      const diffs = [0, 1, 2, 3].map(c => Math.abs(reference[i + c]! - results[index]![i + c]!));
      const d = Math.max(...diffs);
      total += diffs.reduce((a, b) => a + b, 0);
      if (d > max && !sprites.some(s => nearEdge(s, (i / 4) % size.width + 0.5, Math.floor(i / 4 / size.width) + 0.5))) max = d;
    }
    const mean = total / reference.length;
    console.log(`${name} light: max interior channel ${max}, mean ${mean.toFixed(3)}`);
    expect(max, name).toBeLessThanOrEqual(8);
    expect(mean, name).toBeLessThanOrEqual(1);
  }
  assertNoGlIssues();
});

async function startMeasurePreview() {
  const root = 'tools/scene-light';
  const dist = await mkdtemp(join(tmpdir(), 'scene-light-e2e-'));
  await build({ root, logLevel: 'error', build: { outDir: dist } });
  const server = await preview({ root, logLevel: 'error', build: { outDir: dist }, preview: { host: '127.0.0.1', port: 0 } });
  return {
    url: server.resolvedUrls!.local[0]!,
    async close() {
      await server.close();
      await rm(dist, { recursive: true, force: true });
    },
  };
}

async function installMeasureInit(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    let mipmaps = 0;
    for (const gl of [WebGLRenderingContext, WebGL2RenderingContext]) {
      const generate: unknown = Reflect.get(gl.prototype, 'generateMipmap');
      if (typeof generate !== 'function') throw new Error('WebGL mipmap method is missing');
      gl.prototype.generateMipmap = function (this: WebGLRenderingContext | WebGL2RenderingContext, target: number) {
        mipmaps++;
        Reflect.apply(generate, this, [target]);
      };
    }
    Object.defineProperty(window, 'lightMipmaps', { get: () => mipmaps });
    const series: string[] = [];
    let prevLast = '';
    Object.defineProperty(window, 'nightFrameSeries', { value: series, configurable: true });
    const tick = () => {
      if (location.search.includes('night')) {
        const text = document.getElementById('last')?.textContent ?? '';
        if (text && text !== prevLast) {
          prevLast = text;
          series.push(text);
        }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

test('the synthetic measurement page reports lamp and sun times at phone width', async ({ page }) => {
  const assertNoGlIssues = trackGlConsole(page);
  // Each mode needs its own warmup and sample batch on software-rendered CI.
  test.setTimeout(150_000);
  const previewServer = await startMeasurePreview();
  try {
    await installMeasureInit(page);
    await page.goto(previewServer.url);
    await expect(page.locator('#preparation')).toHaveText(/^[\d.]+ ms$/);
    const mipmaps = () => page.evaluate(() => {
      const count: unknown = Reflect.get(window, 'lightMipmaps');
      if (typeof count !== 'number') throw new Error('WebGL mipmap count is missing');
      return count;
    });
    const prepared = await mipmaps();
    expect(prepared).toBeGreaterThanOrEqual(25);
    for (const id of ['preparation', 'lit', 'unlit', 'delta']) {
      const output = page.locator('#' + id);
      await expect(output).toHaveText(/^-?[\d.]+ ms$/, { timeout: 60_000 });
      console.log(`scene light ${id} ${await output.textContent()}`);
    }
    expect(await mipmaps()).toBe(prepared);
    await expect(page.getByRole('alert')).toBeEmpty();
    await page.getByRole('button', { name: 'Show light' }).click();
    await expect(page.getByRole('button', { name: 'Show light' })).toHaveAttribute('aria-pressed', 'false');
    await page.getByRole('link', { name: 'Sun and frame' }).click();
    await expect(page.locator('#preparation')).toHaveText(/^[\d.]+ ms$/);
    const sunPrepared = await mipmaps();
    expect(sunPrepared).toBeGreaterThan(0);
    for (const id of ['preparation', 'lit', 'unlit', 'delta']) {
      const output = page.locator('#' + id);
      await expect(output).toHaveText(/^-?[\d.]+ ms$/, { timeout: 60_000 });
      console.log(`scene sun ${id} ${await output.textContent()}`);
    }
    expect(await mipmaps()).toBe(sunPrepared);
    await expect(page.getByRole('alert')).toBeEmpty();
    assertNoGlIssues();
  } finally {
    await previewServer.close();
  }
});

test('the synthetic measurement page reports night times at phone width', async ({ page }) => {
  const assertNoGlIssues = trackGlConsole(page);
  // Night mode gets its own full budget so software-rendered CI never collides with Lamp+Sun.
  test.setTimeout(150_000);
  const previewServer = await startMeasurePreview();
  try {
    await installMeasureInit(page);
    await page.goto(new URL('?night', previewServer.url).toString());
    await expect(page.getByRole('link', { name: 'Night' })).toHaveAttribute('href', '?night');
    await expect(page.locator('#preparation')).toHaveText(/^[\d.]+ ms$/);
    const nightPrepared = await page.evaluate(() => {
      const count: unknown = Reflect.get(window, 'lightMipmaps');
      if (typeof count !== 'number') throw new Error('WebGL mipmap count is missing');
      return count;
    });
    expect(nightPrepared).toBeGreaterThan(0);
    for (const id of ['preparation', 'lit', 'unlit', 'delta']) {
      const output = page.locator('#' + id);
      await expect(output).toHaveText(/^-?[\d.]+ ms$/, { timeout: 135_000 });
      console.log(`scene night ${id} ${await output.textContent()}`);
    }
    const nightSummary = await page.evaluate(() => ({
      peak: document.getElementById('peak')?.textContent,
      frames: Reflect.get(window, 'nightFrameSeries') as unknown,
    }));
    console.log('scene night series:', JSON.stringify(nightSummary));
    await expect(page.getByRole('alert')).toBeEmpty();
    assertNoGlIssues();
  } finally {
    await previewServer.close();
  }
});

test('WebGL matches worker composite at night across hidden background, hidden reels, portrait, look, and sun+lamp', async ({ page }) => {
  const assertNoGlIssues = trackGlConsole(page);
  const fixture = (path: string) => new URL(import.meta.resolve('@slotbench/scene/fixtures/' + path));
  const doc = BuiltScene.parse(JSON.parse(await readFile(fixture('scene-light.json'), 'utf8')));
  const sunLamp = withDaylight(doc, 1, true);
  const images = Object.fromEntries([...syntheticLightImages(sunLamp)].map(([id, bytes]) => [id, Array.from(bytes)]));
  const bgId = doc.hierarchy.elements.find(e => e.kind === 'background')!.id;
  const reelsId = doc.hierarchy.elements.find(e => e.kind === 'reels')!.id;

  const night = { amount: 1, tint: '#263666', reels: 0.5 };
  const hiddenBg = structuredClone(doc);
  hiddenBg.layouts.landscape.placements[bgId]!.visible = false;
  const hiddenBgVisibleReels = structuredClone(hiddenBg);
  hiddenBgVisibleReels.layouts.landscape.placements[reelsId] = {
    position: { x: 42, y: 111 },
    rotation: 0,
    scaleX: 3,
    scaleY: 3,
    visible: true,
    opacity: 1,
  };
  const hbvLamp = hiddenBgVisibleReels.hierarchy.elements.find(e => e.id === 'lamp');
  if (hbvLamp && 'reach' in hbvLamp && 'height' in hbvLamp) {
    hbvLamp.reach = 90;
    hbvLamp.height = 20;
  }
  const hbvParentId = hiddenBgVisibleReels.hierarchy.elements.find(e => 'children' in e && e.children.includes('lamp'))?.id;
  const hbvParentWorld = hbvParentId ? drawScene(hiddenBgVisibleReels).nodes.get(hbvParentId)!.world : { tx: 0, ty: 0 };
  hiddenBgVisibleReels.layouts.landscape.placements.lamp!.position = {
    x: 24 - hbvParentWorld.tx,
    y: 80 - hbvParentWorld.ty,
  };
  const visibleReels = structuredClone(doc);
  visibleReels.layouts.landscape.placements[reelsId] = {
    position: { x: 24, y: 18 },
    rotation: 0,
    scaleX: 1.5,
    scaleY: 1.5,
    visible: true,
    opacity: 1,
  };
  visibleReels.layouts.portrait!.placements[reelsId] = {
    position: { x: 12, y: 40 },
    rotation: 0,
    scaleX: 1.2,
    scaleY: 1.2,
    visible: true,
    opacity: 1,
  };

  const disjointCoarse = structuredClone(doc);
  const dcLamp = disjointCoarse.hierarchy.elements.find(e => e.id === 'lamp');
  if (dcLamp && 'reach' in dcLamp && 'height' in dcLamp) {
    dcLamp.reach = 35;
    dcLamp.height = 150;
  }
  const dcParentId = disjointCoarse.hierarchy.elements.find(e => 'children' in e && e.children.includes('lamp'))?.id;
  const dcParentWorld = dcParentId ? drawScene(disjointCoarse).nodes.get(dcParentId)!.world : { tx: 0, ty: 0 };
  disjointCoarse.layouts.landscape.placements.lamp!.position = {
    x: 160 - dcParentWorld.tx,
    y: 10 - dcParentWorld.ty,
  };
  const nightCases = [
    { name: 'full-night', scene: { ...doc, night }, options: undefined, offset: 0 },
    { name: 'disjoint-coarse-bands', scene: { ...disjointCoarse, night }, options: undefined, offset: 0 },
    { name: 'half-night-sun-lamp', scene: { ...sunLamp, night: { amount: 0.5, tint: '#263666', reels: 0.5 } }, options: undefined, offset: 0 },
    { name: 'hidden-bg', scene: { ...hiddenBg, night }, options: undefined, offset: 0 },
    { name: 'hidden-bg-visible-reels', scene: { ...hiddenBgVisibleReels, night }, options: undefined, offset: 0 },
    { name: 'visible-reels-landscape', scene: { ...visibleReels, night }, options: undefined, offset: 0 },
    { name: 'visible-reels-spinning', scene: { ...visibleReels, night }, options: undefined, offset: 0.4 },
    { name: 'visible-reels-portrait', scene: { ...visibleReels, night }, options: { layout: 'portrait' as const }, offset: 0 },
    { name: 'portrait-night', scene: { ...doc, night }, options: { layout: 'portrait' as const }, offset: 0 },
    { name: 'look-night', scene: { ...doc, night }, options: { look: 'evening' }, offset: 0 },
  ];

  const { composite } = await import('../../../../libs/scenaria/scene/index.ts');
  const imageMap = new Map(Object.entries(images).map(([id, bytes]) => [id, Uint8Array.from(bytes)]));
  await page.addScriptTag({ content: await bundleRenderer() });
  const results = await page.evaluate(async ({ cases, images }) => {
    const canvas = document.createElement('canvas');
    const renderer = await SceneRenderer.createSceneRenderer(canvas);
    const maps = new Map(Object.entries(images).map(([id, bytes]) => [id, Uint8Array.from(bytes)]));
    try {
      return cases.map(({ scene, options, offset }) => {
        const view = SceneRenderer.sceneView(scene, undefined, offset, options);
        renderer.render(view, maps);
        const ctx = document.createElement('canvas').getContext('2d')!;
        ctx.canvas.width = canvas.width;
        ctx.canvas.height = canvas.height;
        ctx.drawImage(canvas, 0, 0);
        return Array.from(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
      });
    } finally {
      renderer.destroy();
    }
  }, { cases: nightCases, images });

  for (const [index, { name, scene, options, offset }] of nightCases.entries()) {
    const drawn = drawScene(scene, offset, options);
    const size = options?.layout === 'portrait' ? scene.layouts.portrait!.size : scene.layouts.landscape.size;
    const expected = composite(size, drawn.sprites, imageMap, drawn.smooth);
    let total = 0;
    let max = 0;
    for (let i = 0; i < expected.length; i += 4) {
      const diffs = [0, 1, 2, 3].map(c => Math.abs(expected[i + c]! - results[index]![i + c]!));
      const d = Math.max(...diffs);
      total += diffs.reduce((a, b) => a + b, 0);
      if (d > max && !drawn.sprites.some(s => nearEdge(s, (i / 4) % size.width + 0.5, Math.floor(i / 4 / size.width) + 0.5))) max = d;
    }
    const mean = total / expected.length;
    console.log(`${name}: max interior channel ${max}, mean ${mean.toFixed(3)}`);
    expect(max, name).toBeLessThanOrEqual(8);
    expect(mean, name).toBeLessThanOrEqual(1);
  }
  assertNoGlIssues();
});

test('phone-width spinning reels stay readable on distinct dark and light reels at default 50% night and match worker composite', async ({ page }) => {
  const assertNoGlIssues = trackGlConsole(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const fixture = (path: string) => new URL(import.meta.resolve('@slotbench/scene/fixtures/' + path));
  const doc = BuiltScene.parse(JSON.parse(await readFile(fixture('scene-light.json'), 'utf8')));
  const reelsId = doc.hierarchy.elements.find(e => e.kind === 'reels')!.id;
  const visibleReels = structuredClone(doc);
  visibleReels.layouts.landscape.placements[reelsId] = {
    position: { x: 24, y: 18 }, rotation: 0, scaleX: 1.5, scaleY: 1.5, visible: true, opacity: 1,
  };
  const drawnReels = drawScene(visibleReels, 0.4);
  const symbolSprites = drawnReels.sprites.filter(s => s.kind === 'reels');
  const symIds = [...new Set(drawnReels.cells.map(c => c.symbol))];
  const symSize = symbolSprites[0]!.size;
  const bgAssetId = visibleReels.variants[0]!.assetId;
  visibleReels.variants.push({
    id: 'stored-reel-sym',
    assetId: bgAssetId,
    sourceId: 'stored-reel-sym-img',
    pivot: { x: 0, y: 0 },
    crop: { source: symSize, region: { x: 0, y: 0, ...symSize }, output: symSize },
  });
  visibleReels.symbols = symIds.map(id => ({ id, name: id, assetId: bgAssetId, variantId: 'stored-reel-sym' }));

  const storedSprites = drawScene(visibleReels, 0.4).sprites.filter(s => s.kind === 'reels');
  expect(storedSprites[0]?.stored).toBe(true);
  expect(storedSprites[0]?.imageId).toBe('stored-reel-sym');

  const baseImages = syntheticLightImages(visibleReels);
  const makeSymbol = (size: { width: number; height: number }, bg: [number, number, number], fg: [number, number, number]) => {
    const px = new Uint8Array(size.width * size.height * 4);
    const padX = Math.max(1, Math.floor(size.width / 4));
    const padY = Math.max(1, Math.floor(size.height / 4));
    for (let y = 0; y < size.height; y++) {
      for (let x = 0; x < size.width; x++) {
        const i = (y * size.width + x) * 4;
        const inCore = x >= padX && x < size.width - padX && y >= padY && y < size.height - padY;
        const c = inCore ? fg : bg;
        px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = 255;
      }
    }
    return px;
  };
  const darkReelImages = new Map(baseImages);
  const lightReelImages = new Map(baseImages);
  darkReelImages.set('stored-reel-sym', makeSymbol(symSize, [24, 28, 38], [235, 225, 195]));
  lightReelImages.set('stored-reel-sym', makeSymbol(symSize, [235, 238, 244], [30, 36, 52]));

  const nightScene = { ...visibleReels, night: { amount: 1, tint: '#263666', reels: 0.5 } };
  const smallReachScene = structuredClone(nightScene);
  const lampNode = smallReachScene.hierarchy.elements.find(e => e.id === 'lamp')!;
  if ('reach' in lampNode) lampNode.reach = 12;

  const serialize = (m: Map<string, Uint8Array>) => Object.fromEntries([...m].map(([k, v]) => [k, Array.from(v)]));
  const cases = [
    { name: 'dark-reels-default-50', scene: nightScene, images: darkReelImages },
    { name: 'light-reels-default-50', scene: nightScene, images: lightReelImages },
    { name: 'small-reach-12-night', scene: smallReachScene, images: darkReelImages },
  ];

  const { composite } = await import('../../../../libs/scenaria/scene/index.ts');
  await page.addScriptTag({ content: await bundleRenderer() });
  const rendered = await page.evaluate(async ({ cases }) => {
    const canvas = document.createElement('canvas');
    const renderer = await SceneRenderer.createSceneRenderer(canvas);
    try {
      return cases.map(({ scene, images }) => {
        const maps = new Map(Object.entries(images).map(([id, bytes]) => [id, Uint8Array.from(bytes)]));
        const view = SceneRenderer.sceneView(scene, undefined, 0.4);
        renderer.render(view, maps);
        const ctx = document.createElement('canvas').getContext('2d')!;
        ctx.canvas.width = canvas.width;
        ctx.canvas.height = canvas.height;
        ctx.drawImage(canvas, 0, 0);
        return Array.from(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
      });
    } finally {
      renderer.destroy();
    }
  }, { cases: cases.map(({ scene, images }) => ({ scene, images: serialize(images) })) });

  const box = visibleReels.grid.opening;
  const pose = visibleReels.layouts.landscape.placements[reelsId];
  const x0 = Math.max(0, Math.floor(pose.position.x + box.x * pose.scaleX) + 2);
  const y0 = Math.max(0, Math.floor(pose.position.y + box.y * pose.scaleY) + 2);
  const x1 = Math.min(visibleReels.layouts.landscape.size.width, Math.ceil(pose.position.x + (box.x + box.width) * pose.scaleX) - 2);
  const y1 = Math.min(visibleReels.layouts.landscape.size.height, Math.ceil(pose.position.y + (box.y + box.height) * pose.scaleY) - 2);
  for (const [index, { name, scene, images }] of cases.entries()) {
    const drawn = drawScene(scene, 0.4);
    const size = scene.layouts.landscape.size;
    const expected = composite(size, drawn.sprites, images, drawn.smooth);
    let max = 0;
    let total = 0;
    let minLum = 255;
    let maxLum = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * size.width + x) * 4;
        const lum = (rendered[index]![i]! + rendered[index]![i + 1]! + rendered[index]![i + 2]!) / 3;
        minLum = Math.min(minLum, lum);
        maxLum = Math.max(maxLum, lum);
      }
    }
    for (let i = 0; i < expected.length; i += 4) {
      const diffs = [0, 1, 2, 3].map(c => Math.abs(expected[i + c]! - rendered[index]![i + c]!));
      const d = Math.max(...diffs);
      total += diffs.reduce((a, b) => a + b, 0);
      if (d > max && !drawn.sprites.some(s => nearEdge(s, (i / 4) % size.width + 0.5, Math.floor(i / 4 / size.width) + 0.5))) max = d;
    }
    const mean = total / expected.length;
    const contrast = maxLum - minLum;
    console.log(`${name}: max interior ${max}, mean ${mean.toFixed(3)}, contrast ${contrast.toFixed(1)}`);
    expect(max, name).toBeLessThanOrEqual(8);
    expect(mean, name).toBeLessThanOrEqual(1);
    expect(contrast, name).toBeGreaterThanOrEqual(30);
  }
  expect(Buffer.compare(Buffer.from(rendered[0]!), Buffer.from(rendered[1]!))).not.toBe(0);
  assertNoGlIssues();
});
