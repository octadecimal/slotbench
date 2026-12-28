import { fork } from 'node:child_process';
import { once } from 'node:events';
import { expect, type Page } from '@playwright/test';
import sharp from 'sharp';
import { build } from 'vite';
import type { BuiltScene } from '../../../../libs/scenaria/contracts/index.ts';

// Shared by the browser tests that draw reels, alone or in the real editor.
declare const SceneRenderer: typeof import('../../../../libs/scenaria/renderer/index.ts');
declare global { interface Window { reels: {
  draw: (doc: BuiltScene, offset: number, isolate?: string, testTiles?: 'solid' | 'empty') => string;
  hit: (x: number, y: number) => string[];
} } }

let bundle: Promise<string> | undefined;
async function bundleRenderer() {
  const result = await build({
    configFile: false, logLevel: 'error',
    build: { write: false, lib: { entry: '../../libs/scenaria/renderer/index.ts', name: 'SceneRenderer', formats: ['iife'] } },
  });
  const built = Array.isArray(result) ? result[0] : result;
  if (!built || !('output' in built)) throw new Error('Expected a renderer bundle');
  return built.output[0].code;
}

/** Mount one renderer on an empty page with these pictures. */
export async function mount(page: Page, images: ReadonlyMap<string, Uint8Array>) {
  await page.route('**/reels-fixture', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
  await page.route('**/reels-picture/*', route => route.fulfill({ contentType: 'application/octet-stream',
    body: Buffer.from(images.get(route.request().url().split('/').at(-1)!)!) }));
  await page.goto('/reels-fixture');
  await page.addScriptTag({ content: await (bundle ??= bundleRenderer()) });
  await page.evaluate(async ids => {
    const pictures = new Map(await Promise.all(ids.map(async id =>
      [id, new Uint8Array(await (await fetch('/reels-picture/' + id)).arrayBuffer())] as const)));
    const canvas = document.createElement('canvas');
    const renderer = await SceneRenderer.createSceneRenderer(canvas);
    let result: ReturnType<typeof renderer.render>;
    window.reels = {
      draw(doc, offset, isolate, testTiles) {
        const view = SceneRenderer.sceneView(doc, isolate, offset);
        if (testTiles === 'empty') view.sprites = view.sprites.filter(sprite => sprite.kind !== 'reels');
        if (testTiles === 'solid') view.sprites = view.sprites.map(sprite =>
          sprite.kind === 'reels' ? { ...sprite, imageId: 'solid-test-tile', stored: true } : sprite);
        result = renderer.render(view, pictures);
        const copy = Object.assign(document.createElement('canvas'), { width: canvas.width, height: canvas.height });
        copy.getContext('2d')!.drawImage(canvas, 0, 0);
        return copy.toDataURL();
      },
      hit: (x, y) => result.hitTest({ x, y }),
    };
  }, [...images.keys()]);
}
export async function rgba(png: Buffer) {
  return sharp(png).ensureAlpha().raw().toBuffer();
}
export function largestDifference(a: Uint8Array, b: Uint8Array) {
  expect(a.length).toBe(b.length);
  let most = 0;
  for (let i = 0; i < a.length; i++) most = Math.max(most, Math.abs(a[i]! - b[i]!));
  return most;
}

export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

/** A small part of the reels, to see whether they turn. A whole picture takes far longer while they do. */
export async function glimpse(page: Page) {
  const { x, y, width, height } = (await page.locator('.scene-board').filter({ visible: true }).boundingBox())!;
  return rgba(await page.screenshot({ clip: { x: x + width / 2 - 60, y: y + height / 2 - 40, width: 120, height: 80 } }));
}
/** The reels turn: they left `still`, and they keep moving. */
export async function expectTurning(page: Page, still: Uint8Array) {
  await expect.poll(async () => largestDifference(await glimpse(page), still)).toBeGreaterThan(50);
  const now = await glimpse(page);
  await expect.poll(async () => largestDifference(await glimpse(page), now)).toBeGreaterThan(50);
}

/** Open a preview project in the real editor. */
export async function withEditor(page: Page, name: RegExp, check: (picture: () => Promise<Buffer>, writes: string[]) => Promise<void>,
  prepare?: () => Promise<void>) {
  const server = fork('tests/reels-preview.ts', ['0', '--only=' + name.source], { execArgv: ['--import', 'tsx'] });
  const writes: string[] = [];
  try {
    const url: unknown = (await Promise.race([once(server, 'message'), once(server, 'exit').then(() => { throw new Error('Preview failed'); })]))[0];
    if (typeof url !== 'string') throw new Error('Expected a preview URL');
    await page.setViewportSize({ width: 1500, height: 900 });
    await prepare?.();
    await page.goto(url);
    await page.getByLabel('Username', { exact: true }).fill('artist');
    await page.getByLabel('Password', { exact: true }).fill('test');
    await page.getByLabel('Password', { exact: true }).press('Enter');
    await page.getByRole('button', { name }).click();
    await expect(button(page, 'Spin')).toBeEnabled();
    page.on('request', request => { if (request.method() !== 'GET') writes.push(request.url()); });
    // A picture at the scene's own size, without the board around it.
    const picture = async () => {
      const canvas = page.locator('.scene-board canvas');
      const style = await page.addStyleTag({ content: `.scene-board canvas { position:fixed !important; inset:0 auto auto 0 !important;
        width:auto !important; height:auto !important; max-width:none !important; z-index:9999 }` });
      const image = await rgba(await canvas.screenshot());
      await style.evaluate(node => {
        if (node instanceof Element) node.remove();
      });
      return image;
    };
    await check(picture, writes);
  } finally {
    await page.close();
    if (server.connected) {
      const exit = once(server, 'exit');
      server.disconnect();
      await exit;
    }
  }
}
