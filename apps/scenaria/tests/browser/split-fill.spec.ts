// Filling a hidden area of one layer of a split scene.
import { expect, test, type Page } from '@playwright/test';
import { z } from 'zod';
import { journeyPreview } from '../journey-preview.ts';
import { boards, builtScene, button, chat, draw, layer, marks, maskOf, pictures, ready, refine, spots, type Spot } from './split-marks.ts';

test.use({ viewport: { width: 1680, height: 1000 }, actionTimeout: 30_000 });
test.setTimeout(150_000);
test.describe.configure({ mode: 'parallel' });

const filled = (page: Page, name: string) =>
  expect(page.locator('[aria-label="Chat"]').getByText(`The Local fill of the ${name} is ready.`)).toHaveCount(1, { timeout: 60_000 });
/** The left rail behind the left object. */
const hiddenRail: Spot[] = [[.215, .6], [.215, .85]];

/** Takes the rail away behind the object, as a split does that loses it there. */
async function gap(page: Page) {
  await refine(page, 'Frame', 'Remove', ...hiddenRail);
  await ready(page, 'Frame');
  await button(page, 'Compare candidate 1').click();
  await expect(button(page, 'Apply').first()).toBeEnabled();
  await button(page, 'Apply').first().click();
  await expect(boards(page)).toHaveCount(0);
}

test('a gap in the Frame is marked, filled, compared, applied, undone and still there after reopening', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  try {
    await builtScene(page, stack);
    await expect(page.getByText('Local fill paints hidden areas of the Background, the Panel and the Frame.')).toBeVisible();
    await gap(page);
    const before = maskOf(stack);
    await layer(page, 'Frame').click();
    await button(page, 'Local fill').press('Enter');
    await expect(button(page, 'Fill')).toBeFocused();
    // The top rail shows in the scene, so a mark there fills nothing.
    await draw(page, [.4, .19], [.6, .19]);
    await button(page, 'Fill marked area').click();
    await expect(page.getByText('Nothing hidden is marked. Mark a part of the layer that something in front of it covers.')).toBeVisible();
    await button(page, 'Undo mark').click();
    await page.getByRole('slider', { name: 'Radius' }).fill('8');
    await draw(page, ...hiddenRail);
    await button(page, 'Fill marked area').press('Enter');
    await expect(marks(page)).toHaveCount(0);
    await expect(button(page, 'Local fill')).toBeFocused();
    await expect(chat(page).getByText('Local fill requested for the Frame')).toBeVisible();
    await filled(page, 'Frame');
    expect(maskOf(stack)).toBe(before);

    await button(page, 'Compare candidate 2').press('Enter');
    await expect(page.getByRole('heading', { name: 'Frame candidate 2' })).toBeVisible();
    const whole = await pictures(page);
    // Without the Foreground, only the gap differs.
    await page.getByRole('checkbox', { name: 'Foreground' }).uncheck();
    const [current, candidate] = await pictures(page, whole);
    expect(current!.equals(candidate!)).toBe(false);
    await button(page, 'Apply').first().click();
    await expect.poll(() => maskOf(stack)).not.toBe(before);
    const after = maskOf(stack);
    await button(page, 'Undo').click();
    await expect.poll(() => maskOf(stack)).toBe(before);
    await button(page, 'Redo').click();
    await expect.poll(() => maskOf(stack)).toBe(after);
    await page.reload();
    await layer(page, 'Frame').click();
    await expect(button(page, 'Compare candidate 2')).toBeVisible();
    await button(page, 'Restore Original').click();
    await expect.poll(() => maskOf(stack)).not.toBe(after);
  } finally {
    await page.close();
    await stack.close();
  }
});

test('a missing model is named beside the marks, and an app that doesn’t split offers no Local fill', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  try {
    await builtScene(page, stack);
    stack.models!.missing.set('flux-frame-fill', ['flux1-dev-kontext_fp8_scaled.safetensors']);
    await layer(page, 'Frame').click();
    await button(page, 'Local fill').click();
    await draw(page, ...hiddenRail);
    await button(page, 'Fill marked area').click();
    await expect(page.getByText('Needs FLUX.1 Kontext, which isn’t installed on the computer that runs ComfyUI.')).toBeVisible();
    await expect(marks(page).locator('polyline')).toHaveCount(1);
    await expect(chat(page).getByText('Local fill requested')).toHaveCount(0);
    // A mark made while the request is on its way keeps the marks open, and closing them later still gives focus back.
    stack.models!.missing.clear();
    let answer = () => {};
    const answered = new Promise<void>(resolve => { answer = resolve; });
    await page.route('**/splits/repairs', async route => { await answered; await route.continue(); });
    await button(page, 'Fill marked area').press('Enter');
    await draw(page, [.215, .55], [.215, .58]);
    answer();
    await expect(chat(page).getByText('Local fill requested for the Frame')).toBeVisible();
    await expect(button(page, 'Undo mark')).toBeEnabled();
    await expect(marks(page).locator('polyline')).toHaveCount(2);
    await button(page, 'Done reviewing').press('Enter');
    await expect(marks(page)).toHaveCount(0);
    await expect(button(page, 'Local fill')).toBeFocused();
    await page.route('**/session', async route => {
      const response = await route.fetch();
      const session = z.looseObject({}).parse(await response.json());
      delete session.splitMethods;
      await route.fulfill({ response, json: session });
    });
    await page.reload();
    await layer(page, 'Frame').click();
    await expect(button(page, 'Refine')).toBeVisible();
    await expect(button(page, 'Local fill')).toHaveCount(0);
  } finally {
    await page.close();
    await stack.close();
  }
});

test('a finger fills the Background and the Panel at phone width', async ({ browser }) => {
  const stack = await journeyPreview(0, undefined, { split: { fills: [250, 0, 200] } });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const page = await context.newPage();
  try {
    await builtScene(page, stack);
    const touch = await context.newCDPSession(page);
    const inspector = async (open: boolean) => {
      await expect(async () => {
        if (await button(page, 'Hide Inspector').isVisible() !== open) await button(page, open ? 'Show Inspector' : 'Hide Inspector').click({ timeout: 1000 });
        await expect(layer(page, 'Frame')).toBeVisible({ visible: open, timeout: 1000 });
      }).toPass({ timeout: 30_000 });
    };
    // Behind the object, and behind the part of the object that is in front of the Panel.
    for (const [name, path] of [['Background', [[.12, .6], [.16, .7]]], ['Panel', [[.22, .6], [.25, .7]]]] as const) {
      await inspector(true);
      await layer(page, name).click();
      await expect(button(page, 'Refine')).toHaveCount(0);
      await button(page, 'Local fill').click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await inspector(false);
      const [start, end] = await spots(page, path);
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start!] });
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [end!] });
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect(marks(page).locator('polyline')).toHaveCount(1);
      await inspector(true);
      await button(page, 'Fill marked area').click();
      if (name === 'Background') await filled(page, name);
      else await expect(page.getByText('Nothing hidden is marked.')).toBeVisible();
    }
  } finally {
    await context.close();
    await stack.close();
  }
});
