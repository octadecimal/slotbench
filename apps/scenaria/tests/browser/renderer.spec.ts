import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { approval, scene, syntheticImages } from '../../../../libs/scenaria/testing/index.ts';
import { composite, drawScene } from '../../../../libs/scenaria/scene/index.ts';

async function pixels(page: Page) {
  const canvas = page.locator('canvas');
  const { data, info } = await sharp(await canvas.screenshot()).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return {
    ...info,
    at(x: number, y: number) {
      const i = (info.width * y + x) * 3;
      return Array.from(data.subarray(i, i + 3));
    },
  };
}

test.beforeEach(async ({ page }) => {
  await page.goto('/renderer.html');
  // Snap the canvas to device pixels so a fractional layout origin can't add a screenshot row.
  await page.addStyleTag({ content: 'canvas { width:auto !important; position:absolute; left:0; top:200px; margin:0 }' });
  await expect(page.getByRole('button', { name: 'Scene', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('the two painted rows give way to exactly the same fifteen cells as the named runtime reels', async ({ page }) => {
  await page.getByText('Painting', { exact: true }).click();
  const painting = await pixels(page);
  for (const y of [60, 120]) expect(painting.at(80, y)).toEqual([244, 169, 76]);
  expect(painting.at(80, 90)).toEqual([34, 23, 54]);
  const expected = approval.grid.symbols.map((id, i) =>
    [id, 60 + (i % 5) * 40, 30 + Math.floor(i / 5) * 40, 40, 40].join(' '));
  for (const name of ['Exact reels', 'Scene']) {
    await page.getByRole('button', { name, exact: true }).click();
    expect(await page.locator('pre').textContent()).toBe(['Runtime reels', ...expected].join('\n'));
    const image = await pixels(page);
    expect(image.at(59, 30)).toEqual([155, 75, 43]);
    expect(image.at(80, 50)).toEqual([255, 172, 60]);
    expect(image.at(110, 50)).toEqual([165, 203, 255]);
    expect(image.at(80, 130)).toEqual([255, 239, 157]);
    if (name === 'Exact reels') expect(image.at(80, 69)).toEqual([34, 23, 54]);
  }
  await page.getByRole('button', { name: 'Painting' }).click();
  expect((await pixels(page)).at(80, 90)).toEqual([34, 23, 54]);
});

test('Pixi matches the reference composite including tints, order and effects, then hides the whole pair', async ({ page }) => {
  await page.getByRole('button', { name: 'Scene' }).click();
  const image = await pixels(page);
  const doc = scene(true);
  const reference = composite(doc.layouts.landscape.size, drawScene(doc).sprites, syntheticImages());
  let maxError = 0;
  for (let y = 0; y < 180; y++) {
    for (let x = 0; x < 320; x++) {
      const rgb = image.at(x, y);
      for (let i = 0; i < 3; i++) {
        maxError = Math.max(maxError, Math.abs(rgb[i]! - reference[(y * 320 + x) * 4 + i]!));
      }
    }
  }
  expect(maxError).toBeLessThanOrEqual(2);
  await page.getByRole('button', { name: 'Hide pair' }).click();
  const hidden = await pixels(page);
  for (const x of [26, 294]) {
    expect(hidden.at(x, 130)).toEqual([29, 42, 65]);
    expect(hidden.at(x + 15, 160)).toEqual([53, 42, 62]);
  }
  await page.locator('canvas').click({ position: { x: 41, y: 118 } });
  await expect(page.locator('output')).toHaveText('plate');
});

test('picks follow inherited rotation, nonuniform scale, safe area, alpha and variant registration', async ({ page }) => {
  const click = async (x: number, y: number, path: string) => {
    await page.locator('canvas').click({ position: { x, y } });
    await expect(page.locator('output')).toHaveText(path);
  };
  await page.getByRole('button', { name: 'Transform' }).click();
  expect((await pixels(page)).at(138, 39)).toEqual([255, 202, 70]);
  await click(138, 39, 'pair / left / left-art');
  await click(154, 3, 'No layer');
  for (const name of ['Scene', 'Taller lantern']) {
    await page.getByRole('button', { name, exact: true }).click();
    const image = await pixels(page);
    expect(image.at(26, 163)).toEqual([116, 62, 40]);
    expect(image.at(26, 164)).toEqual([53, 42, 62]);
    await click(26, 163, 'pair / left / left-art');
    await click(41, name === 'Scene' ? 118 : 107, 'pair / left / left-glow');
    await click(7, 85, 'plate');
    await click(80, 50, 'reels');
  }
  expect((await pixels(page)).at(26, 72)).toEqual([55, 26, 47]);
});

test('crop and comparison clip pixels and picking to the same view, isolation drops unrelated sprites', async ({ page }) => {
  await page.getByRole('button', { name: 'Crop' }).click();
  const crop = await pixels(page);
  expect([crop.width, crop.height]).toEqual([200, 120]);
  expect(crop.at(20, 20)).toEqual([255, 172, 60]);
  await page.locator('canvas').click({ position: { x: 20, y: 20 } });
  await expect(page.locator('output')).toHaveText('reels');
  await page.getByRole('button', { name: 'Compare' }).click();
  const split = await pixels(page);
  expect(split.at(80, 50)).toEqual([34, 23, 54]);
  expect(split.at(240, 130)).toEqual([255, 172, 60]);
  await page.locator('canvas').click({ position: { x: 80, y: 50 } });
  await expect(page.locator('output')).toHaveText('painting');
  await page.getByRole('slider').press('Home');
  expect((await pixels(page)).at(80, 50)).toEqual([255, 172, 60]);
  await page.getByRole('button', { name: 'Isolate' }).click();
  expect((await pixels(page)).at(26, 118)).toEqual([255, 202, 70]);
  await page.locator('canvas').click({ position: { x: 80, y: 50 } });
  await expect(page.locator('output')).toHaveText('No layer');
});

test('a 2× scene variant keeps the lantern, glow and shadow registered for drawing and picking', async ({ page }) => {
  const original = await pixels(page);
  await page.getByRole('button', { name: 'Resampled' }).click();
  const resampled = await pixels(page);
  for (let y = 84; y < 164; y++) {
    for (let x = 6; x < 46; x++) expect(resampled.at(x, y)).toEqual(original.at(x, y));
  }
  await page.locator('canvas').click({ position: { x: 37, y: 163 } });
  await expect(page.locator('output')).toHaveText('pair / left / left-art');
  await page.locator('canvas').click({ position: { x: 38, y: 163 } });
  await expect(page.locator('output')).toHaveText('plate');
  await page.locator('canvas').click({ position: { x: 41, y: 118 } });
  await expect(page.locator('output')).toHaveText('pair / left / left-glow');
  await page.locator('canvas').click({ position: { x: 41, y: 160 } });
  await expect(page.locator('output')).toHaveText('pair / left / left-shadow');
});
