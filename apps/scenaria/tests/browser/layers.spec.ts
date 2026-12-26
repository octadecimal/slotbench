import { expect, test, type Page } from '@playwright/test';
import type { BuiltScene } from '../../../../libs/scenaria/contracts/index.ts';
import { composite, drawScene } from '../../../../libs/scenaria/scene/index.ts';
import { layerImages, layerPicture, layerScene } from '../../../../libs/scenaria/testing/index.ts';
import { layeredSlot, layeredSlotImages, layeredSlotPictures, slotSize } from '../slot-fixture.ts';
import { button, expectTurning, glimpse, largestDifference, mount, rgba, withEditor } from './reels-page.ts';

async function drawn(page: Page, doc: BuiltScene, offset = 0) {
  const url = await page.evaluate(([doc, offset]) => window.reels.draw(doc, offset), [doc, offset] as const);
  return rgba(Buffer.from(url.split(',')[1]!, 'base64'));
}

test('the renderer draws the known three-layer picture, still, spinning, hidden and moved', async ({ page }) => {
  await mount(page, layerImages());
  async function check(doc: BuiltScene, expected: Parameters<typeof layerPicture>[0] = {}) {
    expect(largestDifference(await drawn(page, doc, expected.offset), layerPicture(expected)), JSON.stringify(expected)).toBeLessThanOrEqual(1);
  }
  for (const offset of [0, 0.25, 0.5, 2.75]) await check(layerScene(), { offset });
  for (const id of ['foreground', 'frame', 'reels', 'panel'] as const) {
    const doc = layerScene();
    doc.layouts.landscape.placements[id]!.visible = false;
    await check(doc, { hidden: [id] });
  }
  const group = layerScene();
  group.layouts.landscape.placements.machine!.visible = false;
  await check(group, { hidden: ['frame', 'reels', 'panel'] });
  for (const reels of [{ x: 24, y: -10, scale: 1 }, { x: -100, y: -60, scale: 2 }]) {
    const doc = layerScene();
    Object.assign(doc.layouts.landscape.placements.machine!, { position: { x: reels.x, y: reels.y }, scaleX: reels.scale, scaleY: reels.scale });
    for (const offset of [0, 0.5]) await check(doc, { reels, offset });
  }
  await check(layerScene({ frame: false, panel: false }), { hidden: ['frame', 'panel'], offset: 0.5 });
});

test('a click picks the layer in front: Foreground, Frame, a symbol, then the Panel behind it', async ({ page }) => {
  await mount(page, layerImages());
  const hit = (x: number, y: number) => page.evaluate(([x, y]) => window.reels.hit(x, y), [x, y] as const);
  const doc = layerScene();
  await drawn(page, doc);
  expect(await hit(62, 150)).toEqual(['foreground']);
  expect(await hit(66, 60)).toEqual(['machine', 'frame']);
  expect(await hit(160, 90)).toEqual(['machine', 'reels']);
  // Inside the mask but beside the grid, only the Panel shows.
  expect(await hit(77, 90)).toEqual(['machine', 'panel']);
  expect(await hit(20, 60)).toEqual(['scenery']);
  doc.layouts.landscape.placements.foreground!.visible = false;
  doc.layouts.landscape.placements.frame!.visible = false;
  await drawn(page, doc);
  expect(await hit(66, 60)).toEqual(['scenery']);
  expect(await hit(70, 60)).toEqual(['machine', 'panel']);
});

for (const separate of [true, false]) {
  test(`the renderer and the worker agree on a slot screen ${separate ? 'with all its layers' : 'whose frame stayed in the background'}`, async ({ page }) => {
    const pictures = await layeredSlotPictures('ornate', separate);
    const images = layeredSlotImages(pictures);
    const { document } = layeredSlot(pictures);
    await mount(page, images);
    for (const offset of [0, 0.5]) {
      // Painted edges are soft here, and the browser rounds once for each soft layer.
      expect(largestDifference(await drawn(page, document, offset), composite(slotSize, drawScene(document, offset).sprites, images)))
        .toBeLessThanOrEqual(3);
    }
  });
}

test('an artist hides, moves, locks and undoes each layer, and spins the reels', async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await withEditor(page, /three layers/, async picture => {
    const pictures = await layeredSlotPictures('ornate');
    const images = layeredSlotImages(pictures);
    const { document } = layeredSlot(pictures);
    const { placements } = document.layouts.landscape;
    // The editor shows the scene the worker would draw.
    const expectScene = () => {
      const worker = composite(slotSize, drawScene(document).sprites, images);
      return expect.poll(async () => {
        const shown = await picture();
        // The page shows through where nothing is drawn, as behind a hidden Background.
        for (let i = 3; i < worker.length; i += 4) if (worker[i] !== 255) shown.set(worker.subarray(i - 3, i + 1), i - 3);
        return largestDifference(shown, worker);
      }).toBeLessThanOrEqual(3);
    };
    const x = page.getByLabel('X', { exact: true });
    await expectScene();

    const names = { foreground: 'Foreground', machine: 'Reels', frame: 'Frame', reels: 'Runtime reels', panel: 'Panel', scenery: 'Background' };
    await expect(page.locator('.scene-layer .workbench-layer-name')).toHaveText(Object.values(names));
    for (const [id, name] of Object.entries(names)) {
      await button(page, name).click();
      const placement = placements[id]!;

      await button(page, 'Hide').click();
      placement.visible = false;
      await expectScene();
      await button(page, 'Undo').click();
      placement.visible = true;
      await expect(button(page, 'Hide')).toBeVisible();

      const start = placement.position.x;
      await x.fill(String(start + 40));
      await x.press('Enter');
      placement.position.x = start + 40;
      await expectScene();
      await button(page, 'Undo').click();
      await expect(x).toHaveValue(String(start));
      placement.position.x = start;

      await page.getByLabel('Protection').selectOption('all');
      await x.fill('9');
      await x.press('Enter');
      await expect(x).toHaveValue(String(start));
      await button(page, 'Undo').click();
      await expect(page.getByLabel('Protection')).toHaveValue('');

      // Prop tools stay on props.
      await expect(page.getByLabel('Color')).toHaveCount(0);
      await expect(page.getByLabel('Opacity')).toHaveCount(0);
      await expect(page.getByRole('button', { name: /shape|mask|refine/i })).toHaveCount(0);
    }
    await expect(page.getByText('This scene has no props to refine.')).toBeVisible();
    await expectScene();

    const rest = await picture();
    const still = await glimpse(page);
    await button(page, 'Spin').click();
    await expectTurning(page, still);
    await button(page, 'Stop').click();
    await expect.poll(async () => largestDifference(await picture(), rest), { timeout: 10_000 }).toBe(0);
    expect(errors).toEqual([]);
  });
});
