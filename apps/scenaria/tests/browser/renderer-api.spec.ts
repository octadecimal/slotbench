import { test, expect } from '@playwright/test';
import { build } from 'vite';
import { scene, syntheticImages } from '../../../../libs/scenaria/testing/index.ts';

// Exercise the public API in a blank page without exposing test hooks in the editor.
declare const SceneRenderer: typeof import('../../../../libs/scenaria/renderer/index.ts');
let bundle: string;
test.beforeAll(async () => {
  const result = await build({
    configFile: false, logLevel: 'error',
    build: { write: false, lib: { entry: '../../libs/scenaria/renderer/index.ts', name: 'SceneRenderer', formats: ['iife'] } },
  });
  const built = Array.isArray(result) ? result[0] : result;
  if (!built || !('output' in built)) throw new Error('Expected a renderer bundle');
  bundle = built.output[0].code;
});

test.beforeEach(async ({ page }) => {
  await page.addScriptTag({ content: bundle });
});

test('a canvas admits one initialization even when calls overlap or the renderer was destroyed', async ({ page }) => {
  test.setTimeout(15_000);
  const result = await page.evaluate(async doc => {
    const canvas = document.createElement('canvas');
    const create = SceneRenderer.createSceneRenderer;
    const attempts = await Promise.allSettled([create(canvas), create(canvas)]);
    for (const attempt of attempts) {
      if (attempt.status === 'fulfilled') attempt.value.destroy();
    }
    // A lost context can hang Pixi's shader loop. Fail safely if reuse reaches WebGL.
    canvas.getContext = () => { throw new Error('Reached the destroyed WebGL context'); };
    const reuse = await create(canvas).then(r => r.destroy(), error => error.message);
    const fresh = await create(document.createElement('canvas'));
    const view = SceneRenderer.sceneView(doc, 'reels');
    try {
      fresh.render(view, new Map());
    } finally {
      fresh.destroy();
      fresh.destroy();
    }
    let afterDestroy;
    try {
      fresh.render(view, new Map());
    } catch (error) {
      afterDestroy = String(error);
    }
    return {
      attempts: attempts.map(a => a.status),
      claimed: Symbol.for('scenaria.sceneRenderer.canvas') in canvas,
      reuse,
      afterDestroy,
    };
  }, scene());
  expect(result.attempts).toEqual(['fulfilled', 'rejected']);
  expect(result.claimed).toBe(true);
  expect(result.reuse).toMatch(/fresh canvas/i);
  expect(result.afterDestroy).toMatch(/renderer has been destroyed/i);
});

const lantern = Array.from(syntheticImages().get('left-1')!);

test('picks the painted pixel on both sides of a cropped comparison at a rotated edge', async ({ page }) => {
  const doc = scene(true);
  for (const id of ['left', 'right']) {
    Object.assign(doc.layouts.landscape.placements[id]!, { rotation: Math.PI, position: { x: 150, y: 90 } });
  }
  const result = await page.evaluate(async ({ doc, lantern }) => {
    const canvas = document.createElement('canvas');
    const renderer = await SceneRenderer.createSceneRenderer(canvas);
    try {
      const images = new Map([['left-1', Uint8Array.from(lantern)], ['right-1', Uint8Array.from(lantern)]]);
      const { hitTest } = renderer.render(SceneRenderer.sceneView(doc, 'right-art'), images, {
        crop: { x: 138, y: 90, width: 2, height: 1 },
        compare: { before: SceneRenderer.sceneView(doc, 'left-art'), split: 0.5 },
      });
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.drawImage(canvas, 0, 0);
      return {
        pixels: Array.from(ctx.getImageData(0, 0, 2, 1).data),
        hits: [-0.1, 0, 0.99, 1, 1.99, 2].map(x => hitTest({ x, y: 0 })),
      };
    } finally {
      renderer.destroy();
    }
  }, { doc, lantern });
  expect(result.pixels).toEqual([116, 62, 40, 255, 116, 62, 40, 255]);
  const left = ['pair', 'left', 'left-art'];
  const right = ['pair', 'right', 'right-art'];
  expect(result.hits).toEqual([[], left, left, right, right, []]);
});

test('a fractionally placed crop samples distinct native texels away from ties', async ({ page }) => {
  const doc = scene(true);
  const variant = doc.variants.find(v => v.id === 'left-1')!;
  variant.crop.region = { x: 16, y: 124, width: 20, height: 40 };
  doc.layouts.landscape.placements.left!.position = { x: 26.125, y: 164.125 };
  const result = await page.evaluate(async ({ doc, lantern }) => {
    const canvas = document.createElement('canvas');
    const renderer = await SceneRenderer.createSceneRenderer(canvas);
    try {
      const { hitTest } = renderer.render(SceneRenderer.sceneView(doc, 'left-art'),
        new Map([['left-1', Uint8Array.from(lantern)]]), { crop: { x: 16, y: 124, width: 20, height: 40 } });
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.drawImage(canvas, 0, 0);
      return {
        pixels: Array.from(ctx.getImageData(0, 0, 20, 40).data),
        hits: Array.from({ length: 800 }, (_, i) => hitTest({ x: i % 20, y: Math.floor(i / 20) }).length > 0),
      };
    } finally {
      renderer.destroy();
    }
  }, { doc, lantern });
  // Centres map to (2x + 0.75, 2y + 0.75) in the original 40 × 80 texture.
  const expected = lantern.filter((_, i) => Math.floor(i / 4) % 2 === 0 && Math.floor(i / 160) % 2 === 0);
  expect(result.pixels).toEqual(expected);
  expect(result.hits).toEqual(expected.filter((_, i) => i % 4 === 3).map(alpha => alpha > 0));
});
