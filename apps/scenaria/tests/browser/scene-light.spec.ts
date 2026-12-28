import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import { build, preview } from 'vite';
import { BuiltScene, drawScene, transformPoint, type Sprite } from '@slotbench/scene';
import { lightCases, lightFixturePose } from '../../tools/scene-light/cases.ts';
import { syntheticLightImages, withDaylight } from '../../tools/scene-light/synthetic.ts';
import { bundleRenderer } from './whole-game-page.ts';

declare const SceneRenderer: typeof import('../../../../libs/scenaria/renderer/index.ts');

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
});

test('the synthetic measurement page reports times at phone width', async ({ page }) => {
  // Each mode needs its own warmup and sample batch on software-rendered CI.
  test.setTimeout(150_000);
  const root = 'tools/scene-light';
  const dist = '../../dist/scene-light-e2e';
  await build({ root, logLevel: 'error', build: { outDir: dist } });
  const server = await preview({ root, logLevel: 'error', build: { outDir: dist }, preview: { host: '127.0.0.1', port: 0 } });
  try {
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
    });
    await page.goto(server.resolvedUrls!.local[0]!);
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
      await expect(output).toHaveText(/^-?[\d.]+ ms$/, { timeout: 40_000 });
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
      await expect(output).toHaveText(/^-?[\d.]+ ms$/, { timeout: 40_000 });
      console.log(`scene sun ${id} ${await output.textContent()}`);
    }
    expect(await mipmaps()).toBe(sunPrepared);
    await expect(page.getByRole('alert')).toBeEmpty();
  } finally {
    await server.close();
  }
});
