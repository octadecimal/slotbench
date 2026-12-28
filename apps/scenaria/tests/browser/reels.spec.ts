import { expect, test, type Page } from '@playwright/test';
import type { BuiltScene } from '../../../../libs/scenaria/contracts/index.ts';
import { measureOpeningSpin, measureRestingSymbols, visibleOpening } from '../../../../libs/scenaria/reel-art/opening-measures.ts';
import { checkGridFit, restingSymbolBoxes } from '../../../../libs/scenaria/scene/fit-grid.ts';
import { clipCoverage, composite, drawScene, gridSprites } from '../../../../libs/scenaria/scene/index.ts';
import { assembleLayers } from '../../../../libs/scenaria/splits/stages.ts';
import { approval, scene, syntheticImages } from '../../../../libs/scenaria/testing/index.ts';
import { carved, fixture, size as paintedSize } from '../painted-opening-fixture.ts';
import { badMasks, layeredSlot, layeredSlotImages, slotImages, slotPictures, slotScene, slotSize, type SlotEdge } from '../slot-fixture.ts';
import { button, expectTurning, glimpse, largestDifference, mount, rgba, withEditor } from './reels-page.ts';

declare const SceneRenderer: typeof import('../../../../libs/scenaria/renderer/index.ts');

// The renderer rounds to 8 bits once for each layer under a soft edge and once for the mask. The worker rounds once.
const rounding = 3;

async function expectSameDrawing(page: Page, doc: BuiltScene, offset: number, images: ReadonlyMap<string, Uint8Array>) {
  const url = await page.evaluate(([doc, offset]) => window.reels.draw(doc, offset), [doc, offset] as const);
  const worker = composite(doc.layouts.landscape.size, drawScene(doc, offset).sprites, images);
  expect(largestDifference(await rgba(Buffer.from(url.split(',')[1]!, 'base64')), worker), 'at ' + offset).toBeLessThanOrEqual(rounding);
}

test('browser and worker keep solid spinning tiles inside a newly split painted edge', async ({ page }) => {
  const { concept, state } = fixture(carved, 'carved lip', true, false);
  const { input, layers, uncertain } = assembleLayers(state, concept, paintedSize);
  expect(uncertain).toBe(false);
  const mask = input.reelMask.pixels;
  const pictures = { background: layers.background, foreground: layers.foreground, frame: layers.frame!, mask };
  const { document: doc } = layeredSlot(pictures, { x: 30, y: 28, width: 244, height: 168 }, paintedSize);
  const fit = checkGridFit(doc.grid, paintedSize, mask, true);
  if (fit.kind === 'misfit') {
    expect(fit.opening).toBeTruthy();
    doc.grid.opening = fit.opening!;
  }
  const opening = { mask, frame: layers.frame };
  expect(measureRestingSymbols(paintedSize, visibleOpening(opening), restingSymbolBoxes(doc.grid))).toEqual([]);
  const images = layeredSlotImages(pictures);
  images.set('solid-test-tile', Uint8Array.from({ length: 32 * 32 * 4 }, (_, i) => i % 4 === 1 ? 0 : 255));
  await mount(page, images);
  const browser = async (offset: number, testTiles: 'solid' | 'empty') => {
    const url = await page.evaluate(([doc, offset, mode]) => window.reels.draw(doc, offset, undefined, mode), [doc, offset, testTiles] as const);
    return rgba(Buffer.from(url.split(',')[1]!, 'base64'));
  };
  const worker = (offset: number, tiles: boolean) => {
    const sprites = drawScene(doc, offset).sprites;
    return composite(paintedSize, tiles ? sprites.map(sprite => sprite.kind === 'reels'
      ? { ...sprite, imageId: 'solid-test-tile', stored: true } : sprite) : sprites.filter(sprite => sprite.kind !== 'reels'), images);
  };
  const browserBefore = await browser(0, 'empty'), workerBefore = worker(0, false);
  for (const offset of [0, .1, .2, .3, .4, .5, .6, .7, .8, .9, 1.25]) {
    const workerSpin = worker(offset, true);
    expect(measureOpeningSpin(paintedSize, doc.grid.opening, opening, workerBefore, workerSpin).passes).toBe(true);
    if ([0, .5, 1.25].includes(offset)) {
      const browserSpin = await browser(offset, 'solid');
      expect(measureOpeningSpin(paintedSize, doc.grid.opening, opening, browserBefore, browserSpin).passes).toBe(true);
      expect(largestDifference(browserSpin, workerSpin)).toBeLessThanOrEqual(rounding);
    }
  }
});

for (const kind of ['curved', 'ornate'] as SlotEdge[]) {
  test(`the renderer and the worker agree on a ${kind} mask at rest and through a spin`, async ({ page }) => {
    const images = slotImages(await slotPictures(kind));
    await mount(page, images);
    const doc = slotScene();
    for (let tenth = 0; tenth < 10; tenth++) await expectSameDrawing(page, doc, tenth / 10, images);
    // The mask belongs to the reels, so it moves, turns and fades with them.
    const reels = doc.layouts.landscape.placements.reels!;
    Object.assign(reels, { position: { x: 900, y: -240 }, rotation: Math.PI / 2, opacity: 0.7 });
    await expectSameDrawing(page, doc, 0.5, images);
    Object.assign(reels, { position: { x: -300, y: -90 }, rotation: 0, scaleX: 2, scaleY: 2 });
    await expectSameDrawing(page, doc, 0.5, images);
  });
}

test('the renderer and the worker agree on a spin without a reel mask', async ({ page }) => {
  const images = syntheticImages();
  await mount(page, images);
  const doc = scene();
  // Cells of 32 px draw each symbol pixel once.
  doc.grid.opening = { x: 80, y: 42, width: 160, height: 96 };
  for (const offset of [0, 0.3, 0.5]) await expectSameDrawing(page, doc, offset, images);
  Object.assign(doc.layouts.landscape.placements.reels!, { position: { x: 250, y: -70 }, rotation: Math.PI / 2 });
  await expectSameDrawing(page, doc, 0.5, images);
});

/** The scene a review found leaking: 32 px cells, so half a pixel puts every pixel center between two texels. */
function driftScene(masked: boolean) {
  const doc = scene();
  doc.grid.opening = { x: 80, y: 42, width: 160, height: 96 };
  const { width, height } = doc.layouts.landscape.size;
  const mask = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = x >= 77 && x < 241 && y >= 23 && y < 160 ? 255 : 0;
      mask.set([value, value, value, 255], (y * width + x) * 4);
    }
  }
  if (masked) doc.grid.maskId = 'mask';
  return { doc, images: new Map([['mask', mask]]) };
}

const fractions = [0, 0.25, 0.5, 0.75];
const drifts = Object.entries({
  ...Object.fromEntries(fractions.map(x => ['x ' + x, fractions.map(y => ({ position: { x, y } }))])),
  'other sizes': [{ position: { x: -20.25, y: -11.5 }, scaleX: 1.25, scaleY: 1.25 },
    { position: { x: 60.5, y: 40.75 }, scaleX: 0.75, scaleY: 0.625 }],
});
for (const masked of [true, false]) for (const [drift, places] of drifts) {
  test(`reels at a fraction of a pixel draw and pick alike ${masked ? 'with' : 'without'} a mask · ${drift}`, async ({ page }) => {
    const { doc, images } = driftScene(masked);
    await mount(page, images);
    const reels = doc.layouts.landscape.placements.reels!;
    const { width, height } = doc.layouts.landscape.size;
    for (const place of places) {
      Object.assign(reels, { scaleX: 1, scaleY: 1 }, place);
      for (const offset of masked ? [0, 0.5, 0.3] : [0.5, 0.3]) {
        const name = JSON.stringify(place) + ' at ' + offset;
        const { url, hits } = await page.evaluate(([doc, offset, width, height]) => {
          const url = window.reels.draw(doc, offset, 'reels');
          return { url, hits: Array.from({ length: width * height }, (_, i) =>
            window.reels.hit(i % width, Math.floor(i / width)).length > 0 ? 1 : 0) };
        }, [doc, offset, width, height] as const);
        const shown = await rgba(Buffer.from(url.split(',')[1]!, 'base64'));
        const { sprites } = drawScene(doc, offset);
        const reelsOnly = sprites.filter(sprite => sprite.kind === 'reels');
        const worker = composite({ width, height }, reelsOnly, images);
        const tile = new Uint8Array(32 * 32 * 4).fill(255);
        const cells = composite({ width, height }, reelsOnly.map(sprite => ({ ...sprite, kind: 'frame' as const, imageId: 'tile' })),
          new Map([...images, ['tile', tile]]));
        let differ = 0;
        let picked = 0;
        for (let i = 0; i < width * height; i++) {
          if ([0, 1, 2, 3].some(c => Math.abs(shown[i * 4 + c]! - worker[i * 4 + c]!) > rounding)) differ++;
          if (!!hits[i] !== !!cells[i * 4 + 3]) picked++;
        }
        expect.soft({ name, differ, picked }).toEqual({ name, differ: 0, picked: 0 });
      }
    }
  });
}

test('the editor refuses a reel mask that is not a solid gray picture, as the worker does', async ({ page }) => {
  const { doc } = driftScene(true);
  const masks = await badMasks(doc.layouts.landscape.size);
  await mount(page, new Map(Object.entries({ mask: new Uint8Array(1) })));
  for (const [name, png] of Object.entries(masks)) {
    const error = await page.evaluate(async ([doc, png]) => {
      // Decode it the way an open project does.
      const image = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob());
      const surface = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
      const context = surface.getContext('2d')!;
      context.drawImage(image, 0, 0);
      const mask = new Uint8Array(context.getImageData(0, 0, image.width, image.height).data.buffer);
      const renderer = await SceneRenderer.createSceneRenderer(document.createElement('canvas'));
      try {
        renderer.render(SceneRenderer.sceneView(doc, 'reels'), new Map([['mask', mask]]));
        return 'drawn';
      } catch (error) { return String(error); } finally { renderer.destroy(); }
    }, [doc, png.toString('base64')] as const);
    expect(error, name).toMatch(/solid gray picture/);
  }
});

test('no symbol shows outside the mask wherever the reels drift or turn', async ({ page }) => {
  const { doc, images } = driftScene(true);
  await mount(page, images);
  const reels = doc.layouts.landscape.placements.reels!;
  const { width, height } = doc.layouts.landscape.size;
  for (const place of [{ position: { x: 0.137, y: 0.913 } }, { position: { x: -3.499, y: 2.501 }, scaleX: 1.013, scaleY: 0.987 },
    { position: { x: 30.5, y: -20.5 }, rotation: 0.17 }, { position: { x: 250.5, y: -70.5 }, rotation: Math.PI / 2 }]) {
    Object.assign(reels, { scaleX: 1, scaleY: 1, rotation: 0 }, place);
    for (const offset of [0, 0.37, 0.5]) {
      const url = await page.evaluate(([doc, offset]) => window.reels.draw(doc, offset, 'reels'), [doc, offset] as const);
      const shown = await rgba(Buffer.from(url.split(',')[1]!, 'base64'));
      const coverage = clipCoverage(drawScene(doc, offset).sprites.find(sprite => sprite.kind === 'reels')!.clip!, images);
      let outside = 0;
      for (let i = 0; i < width * height; i++) {
        if (shown[i * 4 + 3] && !coverage({ x: i % width + 0.5, y: Math.floor(i / width) + 0.5 })) outside++;
      }
      expect(outside, JSON.stringify(place) + ' at ' + offset).toBe(0);
    }
  }
});

test('a partial symbol picks the reels, and a symbol the mask hides picks nothing', async ({ page }) => {
  const images = slotImages(await slotPictures('curved'));
  await mount(page, images);
  const doc = slotScene();
  await page.evaluate(doc => window.reels.draw(doc, 0), doc);
  const hit = (x: number, y: number) => page.evaluate(([x, y]) => window.reels.hit(x, y), [x, y] as const);
  expect(await hit(576, 120)).toEqual(['reels']);
  expect(await hit(576, 560)).toEqual(['reels']);
  // Above the arch over the first reel, a hidden symbol would be in front of the scenery.
  expect(await hit(300, 40)).toEqual(['plate']);
});

test('concept review covers the painting and clips the reels to a mask alike', async ({ page }) => {
  const size = approval.source;
  const mask = new Uint8Array(size.width * size.height * 4);
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const inside = ((x - 160) / 104) ** 2 + ((y - 90) / 78) ** 2 < 1;
      mask.set([inside ? 255 : 0, inside ? 255 : 0, inside ? 255 : 0, 255], (y * size.width + x) * 4);
    }
  }
  const painting = syntheticImages().get(approval.conceptId)!;
  // Cells of 32 px draw each symbol pixel once.
  const grid = { ...approval.grid, opening: { x: 80, y: 42, width: 160, height: 96 }, maskId: 'mask' };
  await mount(page, new Map([[approval.conceptId, painting], ['mask', mask]]));
  const url = await page.evaluate(async ({ grid, conceptId, source }) => {
    const pictures = new Map(await Promise.all([conceptId, 'mask'].map(async id =>
      [id, new Uint8Array(await (await fetch('/reels-picture/' + id)).arrayBuffer())] as const)));
    const canvas = document.createElement('canvas');
    const renderer = await SceneRenderer.createSceneRenderer(canvas);
    renderer.render(SceneRenderer.conceptView(conceptId, source, grid), pictures);
    const copy = Object.assign(document.createElement('canvas'), source);
    copy.getContext('2d')!.drawImage(canvas, 0, 0);
    renderer.destroy();
    return copy.toDataURL();
  }, { grid, conceptId: approval.conceptId, source: size });
  const expected = painting.slice();
  for (let i = 0; i < mask.length; i += 4) if (mask[i]) expected.set([0x22, 0x17, 0x36, 255], i);
  const symbols = composite(size, gridSprites(grid, size, 'reels'), new Map([['mask', mask]]));
  for (let i = 0; i < mask.length; i += 4) if (symbols[i + 3]) expected.set(symbols.subarray(i, i + 4), i);
  expect(largestDifference(await rgba(Buffer.from(url.split(',')[1]!, 'base64')), expected)).toBeLessThanOrEqual(2);
});

type Frame = { start: number; end: number };
declare global { interface Window { scenariaTestFrames: Frame[] } }
/** Make every frame that draws hold up the page for 120 ms, as a computer without a graphics card can. */
async function slowFrames(page: Page) {
  await page.addInitScript(() => {
    const frames: Frame[] = [];
    window.scenariaTestFrames = frames;
    let drew = false;
    const draw: unknown = Reflect.get(WebGL2RenderingContext.prototype, 'drawElements');
    if (typeof draw !== 'function') throw new Error('Expected a native WebGL method');
    WebGL2RenderingContext.prototype.drawElements = function (...values) {
      drew = true;
      Reflect.apply(draw, this, values);
    };
    const request = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = callback => request(time => {
      const start = performance.now();
      drew = false;
      callback(time);
      if (!drew) return;
      while (performance.now() - start < 120);
      frames.push({ start, end: performance.now() });
    });
  });
  return () => page.evaluate(() => window.scenariaTestFrames);
}

test('Spin turns the reels, Stop brings them to rest, and nothing is edited', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const drawn = await slowFrames(page);
  await withEditor(page, /ornate frame/, async (picture, writes) => {
    const images = slotImages(await slotPictures('ornate'));
    const rest = await picture();
    expect(largestDifference(rest, composite(slotSize, drawScene(slotScene()).sprites, images))).toBeLessThanOrEqual(rounding);
    const still = await glimpse(page);
    await button(page, 'Spin').focus();
    await page.keyboard.press('Enter');
    await expect(button(page, 'Stop')).toBeFocused();
    await expect(page.getByText('Spin preview', { exact: true })).toBeVisible();
    await expectTurning(page, still);
    // However slow a frame is, the page is free for as long before the next one.
    await expect.poll(async () => (await drawn()).length).toBeGreaterThan(3);
    const turning = await drawn();
    for (const [i, { end }] of turning.slice(0, -1).entries()) expect(turning[i + 1]!.start - end).toBeGreaterThan(100);
    await page.keyboard.press('Space');
    await expect(button(page, 'Spin')).toBeFocused();
    const stopped = (await drawn()).length;
    await expect.poll(async () => largestDifference(await picture(), rest), { timeout: 10_000 }).toBe(0);
    // They stop by the clock, within about two seconds, which is few frames of this length.
    expect((await drawn()).length - stopped).toBeLessThan(15);
    await expect(button(page, 'Undo')).toBeDisabled();
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    expect(writes).toEqual([]);

    // The selection box stays on the grid, which resizing uses, not on the partial symbols past it.
    await button(page, 'Runtime reels').click();
    const box = (await page.locator('.scene-box').boundingBox())!;
    const board = (await page.locator('.scene-board').boundingBox())!;
    expect(box.width / board.width).toBeCloseTo(640 / 1152, 2);
    expect(box.height / board.height).toBeCloseTo(384 / 672, 2);

    // Reviewing the concept needs the scene at rest.
    await button(page, 'Spin').click();
    await button(page, 'Compare concept').click();
    await expect(button(page, 'Spin')).toBeDisabled();
    await button(page, 'Done reviewing').first().click();
    await expect(button(page, 'Spin')).toBeEnabled();
    expect(largestDifference(await picture(), rest)).toBe(0);

    // Leaving takes the canvas away mid-spin. Coming back opens the scene at rest.
    await button(page, 'Spin').click();
    await expect(button(page, 'Stop')).toBeVisible();
    await page.goBack();
    await page.getByRole('button', { name: /ornate frame/ }).click();
    await expect(button(page, 'Spin')).toBeEnabled();
    await expect(page.getByText('Current scene', { exact: true })).toBeVisible();
    await expect.poll(async () => largestDifference(await picture(), rest)).toBe(0);
    await expect(page.getByText(/Artwork unavailable/)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

test('a scene whose reel mask is not solid gray says so instead of drawing', async ({ page }) => {
  await withEditor(page, /curved frame/, async () => {
    await expect(page.getByRole('alert')).toHaveText(/reel mask can’t be used/);
    await expect(page.locator('.scene-board canvas')).toBeHidden();
  }, async () => {
    const { 'half-clear RGBA': body } = await badMasks(slotSize);
    await page.route('**/files/reel-mask', route => route.fulfill({ contentType: 'image/png', body }));
  });
});

test('the fitted grid follows undo, redo, reopening and history restore', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await withEditor(page, /grid needs fitting/, async () => {
    const fit = button(page, 'Fit grid');
    const saved = page.getByText('Saved', { exact: true });
    await expect(fit).toBeVisible();
    await button(page, 'History').click();
    await page.getByLabel('Snapshot name').fill('Before fitting');
    await button(page, 'Save snapshot').click();
    await expect(page.getByRole('button', { name: /Before fitting/ })).toBeVisible();
    await button(page, 'History').click();
    await fit.press('Enter');
    await expect(page.getByRole('region', { name: 'Scene canvas' })).toBeFocused();
    await expect(fit).toBeHidden();
    await expect(saved).toBeVisible();
    await button(page, 'Undo').click();
    await expect(fit).toBeVisible();
    await expect(saved).toBeVisible();
    await button(page, 'Redo').click();
    await expect(fit).toBeHidden();
    await expect(saved).toBeVisible();
    await page.reload();
    await expect(page.locator('.scene-board canvas')).toBeVisible();
    await expect(fit).toBeHidden();
    await button(page, 'History').click();
    await page.getByRole('button', { name: /Before fitting/ }).click();
    await expect(page.getByText('Reels / Runtime reels · Change grid placement')).toBeVisible();
    page.once('dialog', dialog => dialog.accept());
    await button(page, 'Restore scene').click();
    await expect(fit).toBeVisible();
    await expect(saved).toBeVisible();
    await page.setViewportSize({ width: 430, height: 932 });
    await button(page, 'Hide Inspector').click();
    await expect(fit).toBeInViewport();
    await fit.click();
    await expect(fit).toBeHidden();
  });
});

test('an already passing grid only centers on explicit Fit grid', async ({ page }) => {
  await withEditor(page, /passing grid off center/, async (_picture, writes) => {
    const fit = button(page, 'Fit grid');
    await expect(fit).toBeVisible();
    await expect(page.getByText('The symbol grid doesn’t fit the frame’s opening.')).toHaveCount(0);
    expect(writes).toEqual([]);
    await fit.click();
    await expect(fit).toBeHidden();
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    expect(writes.length).toBeGreaterThan(0);
    await page.reload();
    await expect(page.locator('.scene-board canvas')).toBeVisible();
    await expect(fit).toBeHidden();
  });
});

test('a passing notched grid does not offer unrelated stricter fitting', async ({ page }) => {
  await withEditor(page, /passing notched grid/, async (_picture, writes) => {
    const response = page.locator('html');
    await expect(response).toHaveAttribute('data-grid-check', '{"kind":"fits"}');
    await expect(button(page, 'Fit grid')).toHaveCount(0);
    expect(writes).toEqual([]);
  }, async () => {
    await page.addInitScript(() => {
      const BrowserWorker = window.Worker;
      window.Worker = class extends BrowserWorker {
        constructor(url: string | URL, options?: WorkerOptions) {
          super(url, options);
          if (!String(url).includes('grid-fit.worker')) return;
          this.addEventListener('message', ({ data }: MessageEvent<unknown>) => {
            document.documentElement.dataset.gridCheck = JSON.stringify(data);
          }, { once: true });
        }
      };
    });
  });
});

test('Fit grid repairs height and centers carved strips in one action', async ({ page }) => {
  await withEditor(page, /carved strips need fitting/, async (_picture, writes) => {
    const fit = button(page, 'Fit grid');
    await expect(fit).toBeVisible();
    expect(writes).toEqual([]);
    await fit.click();
    await expect(fit).toBeHidden();
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.locator('.scene-board canvas')).toBeVisible();
    await expect(fit).toHaveCount(0);
  });
});

test('Fit grid explains a worker connection failure until the page reloads', async ({ page }) => {
  const worker = '**/grid-fit.worker-*.js';
  await withEditor(page, /grid needs fitting/, async () => {
    const message = page.getByText('Couldn’t check whether the grid fits. Reload the page to try again.');
    await expect(message).toBeVisible();
    await expect(button(page, 'Fit grid')).toHaveCount(0);
    await page.unroute(worker);
    await page.reload();
    await expect(button(page, 'Fit grid')).toBeVisible();
    await expect(message).toHaveCount(0);
  }, async () => { await page.route(worker, route => route.abort()); });
});

test('Undo clears a failed fit message when it brings back a different grid', async ({ page }) => {
  const worker = '**/grid-fit.worker-*.js';
  await withEditor(page, /grid needs fitting/, async () => {
    const fit = button(page, 'Fit grid');
    await expect(fit).toBeVisible();
    // Simulate a grid check that offers no placement after the initial edit.
    await page.route(worker, route => route.fulfill({ contentType: 'text/javascript',
      body: "globalThis.onmessage = () => postMessage({ kind: 'misfit', opening: null });" }), { times: 1 });
    await fit.click();
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    await fit.click();
    const noPlacement = page.getByText('No grid placement was found that fits this reel opening.');
    await expect(noPlacement).toBeVisible();
    await expect(fit).toBeFocused();
    await button(page, 'Undo').click();
    await expect(page.getByText('The symbol grid doesn’t fit the frame’s opening.')).toBeVisible();
    await expect(noPlacement).toHaveCount(0);
  });
});

for (const layer of ['Runtime reels', 'Reels']) for (const lock of ['layout', 'all']) {
  test(`Fit grid confirms ${layer} ${lock} protection`, async ({ page }) => {
    await withEditor(page, /grid needs fitting/, async (_picture, writes) => {
      await button(page, layer).click();
      await page.getByLabel('Protection').selectOption(lock);
      await expect(page.getByText('Saved', { exact: true })).toBeVisible();
      const before = writes.length;
      const fit = button(page, 'Fit grid');
      const decline = page.waitForEvent('dialog').then(async dialog => {
        expect(dialog.message()).toMatch(/Override protection for this adjustment only/);
        await dialog.dismiss();
      });
      await Promise.all([fit.click(), decline]);
      await expect(fit).toBeVisible();
      expect(writes).toHaveLength(before);
      page.once('dialog', dialog => dialog.accept());
      await fit.click();
      await expect(fit).toBeHidden();
      await expect(page.getByLabel('Protection')).toHaveValue(lock);
    });
  });
}

test('an empty reel mask gives no fitted grid and saves nothing', async ({ page }) => {
  await withEditor(page, /empty mask/, async (_picture, writes) => {
    await button(page, 'Fit grid').click();
    await expect(page.getByText('No grid placement was found that fits this reel opening.')).toBeVisible();
    await expect(button(page, 'Undo')).toBeDisabled();
    expect(writes).toEqual([]);
  });
});

test('with reduced motion, Spin holds the reels half a cell down until Stop', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await withEditor(page, /no reel mask/, async picture => {
    await expect(button(page, 'Fit grid')).toHaveCount(0);
    const rest = await picture();
    await button(page, 'Spin').click();
    const half = composite(approval.source, drawScene(scene(), 0.5).sprites, syntheticImages());
    await expect.poll(async () => largestDifference(await picture(), half)).toBeLessThanOrEqual(2);
    await button(page, 'Stop').click();
    await expect.poll(async () => largestDifference(await picture(), rest)).toBe(0);

    // Spin keeps its word where the bar has room, and its name and width either way.
    const width = async (name: string) => (await button(page, name).boundingBox())!.width;
    const labeled = await width('Spin');
    await expect(button(page, 'Spin').getByText('Spin', { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 1100, height: 900 });
    await expect(button(page, 'Spin').getByText('Spin', { exact: true })).toBeHidden();
    const folded = await width('Spin');
    expect(folded).toBeLessThan(labeled);
    await button(page, 'Spin').click();
    expect(await width('Stop')).toBe(folded);
    await page.setViewportSize({ width: 1500, height: 900 });
    await expect(button(page, 'Stop').getByText('Stop', { exact: true })).toBeVisible();
    expect(await width('Stop')).toBe(labeled);
  });
});
