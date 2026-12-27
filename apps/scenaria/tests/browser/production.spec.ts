import { expect, test, type Page } from '@playwright/test';

// A captured brush can otherwise overflow without changing headless layout.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

function button(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true });
}

function pixel(page: Page, x: number, y: number) {
  return page.locator('.workspace-canvas canvas').evaluate((node, point) => { if (!(node instanceof HTMLCanvasElement)) throw new Error('Expected the canvas'); return [...node.getContext('2d')!.getImageData(point.x, point.y, 1, 1).data]; }, { x, y });
}

test.beforeEach(async ({ page }) => {
  await page.goto('/production-review');
  await expect(button(page, 'Refine cutout')).toBeVisible();
});

test('show the concept through assembly, then edit through the last stage', async ({ page }) => {
  await button(page, 'Replay build').click();
  const canvas = page.locator('.workspace-canvas canvas');
  await expect(canvas).toHaveAccessibleName('Approved concept');
  await button(page, 'Next stage').click();
  await expect(page.getByRole('img', { name: 'Gilded frame preview' })).toBeVisible();
  await expect(canvas).toHaveAccessibleName('Approved concept');
  await button(page, 'Next stage').click();
  await page.getByLabel('Position X').fill('44');
  await button(page, 'Next stage').click();
  await expect(page.getByLabel('Position X')).toHaveValue('44');
  await expect(page.getByText(/roof is clipped/).first()).toBeVisible();
});

test('refine in place and inspect both environments before applying', async ({ page }) => {
  const canvas = page.locator('.workspace-canvas canvas');
  const original = await canvas.elementHandle();
  const before = await canvas.evaluate(node => {
      if (!(node instanceof HTMLCanvasElement)) throw new Error('Expected the canvas');
      return node.toDataURL();
    });
  await button(page, 'Refine cutout').click();
  await button(page, 'Keep').click();
  await canvas.click({ position: { x: 200, y: 150 } });
  await button(page, 'Undo').click();
  await expect(button(page, 'Apply cutout')).toBeDisabled();
  await button(page, 'Remove').click();
  await canvas.click({ position: { x: 200, y: 150 } });
  await button(page, 'Clear').click();
  await expect(button(page, 'Apply cutout')).toBeDisabled();
  await button(page, 'Try sample marks').click();
  await button(page, 'Preview cutout').click();
  await button(page, 'Isolated').click();
  await expect(canvas).toHaveAccessibleName('Isolated cutout');
  await button(page, 'In scene').click();
  await expect(canvas).toHaveAccessibleName('Cutout in scene');
  await button(page, 'Apply cutout').click();
  await expect(button(page, 'Correction 1')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Needs review')).toHaveCount(0);
  expect(await canvas.evaluate(node => {
      if (!(node instanceof HTMLCanvasElement)) throw new Error('Expected the canvas');
      return node.toDataURL();
    })).not.toBe(before);
  await button(page, 'Original').click();
  await expect(button(page, 'Original')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Needs review')).toBeVisible();
  expect(await canvas.evaluate(node => {
      if (!(node instanceof HTMLCanvasElement)) throw new Error('Expected the canvas');
      return node.toDataURL();
    })).toBe(before);
  expect(await original.evaluate(node => node.isConnected)).toBe(true);
});

test('a single stroke reaches the source edge and resumes after re-entry', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await button(page, 'Refine cutout').click();
  const box = (await page.locator('.workspace-canvas canvas').boundingBox())!;
  // Unzoomed Detail spans x = -34..86. Cross the left edge at source y = 130.
  const move = (x: number) => page.mouse.move(box.x + (x + 34) * box.width / 120, box.y + box.height / 2);
  await move(-4);
  await page.mouse.down();
  await move(10);
  await page.mouse.up();
  await expect(button(page, 'Undo')).toBeDisabled();
  await page.mouse.down();
  for (const x of [-4, 10, 60]) await move(x);
  await page.mouse.up();
  await button(page, 'Isolated').click();
  const alpha = async (x: number) => (await pixel(page, 6 * (x + 34), 360))[3];
  expect([await alpha(-2), await alpha(3), await alpha(55)]).toEqual([0, 255, 255]);
  await button(page, 'Undo').click();
  await expect(button(page, 'Apply cutout')).toBeDisabled();
});

for (const [width, height] of [[1280, 800], [1440, 900]] as const) {
  test(`captured brush keeps the canvas fixed with classic scrollbars at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await button(page, 'Refine cutout').click();
    await page.getByRole('slider', { name: 'Brush size' }).fill('40');
    const canvas = page.locator('.workspace-canvas canvas');
    const box = (await canvas.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, height - 1);
    expect.soft(await canvas.boundingBox()).toEqual(box);
    await page.mouse.move(x, y);
    await page.mouse.move(width - 1, y);
    expect.soft(await canvas.boundingBox()).toEqual(box);
    await page.mouse.move(x, y);
    await page.mouse.up();
    await button(page, 'Isolated').click();
    // Both excursions must still paint through to the last in-source pixels.
    expect((await pixel(page, 360, 650))[3]).toBe(255);
    expect((await pixel(page, 710, 360))[3]).toBe(255);
    await button(page, 'Undo').click();
    await expect(button(page, 'Apply cutout')).toBeDisabled();
  });
}

test('focused concept follows the moved and resized roof while Scene stays fixed', async ({ page }) => {
  await page.getByLabel('Position X').fill('160');
  await page.getByRole('slider', { name: 'Size' }).fill('80');
  await button(page, 'Compare clipped roof').click();
  await page.getByRole('separator', { name: 'Comparison divider' }).press('Home');
  // The roof at (26,90) is 40 source pixels above the focused center.
  const roof = [55, 26, 47, 255];
  expect(await pixel(page, 360, 360 - 40 * 0.8 * 6)).toEqual(roof);
  await button(page, 'Scene').click();
  expect(await pixel(page, 26 * 4, 90 * 4)).toEqual(roof);
});

test('keep the roof warning until a correction covers the missing pixels', async ({ page }) => {
  await button(page, 'Refine cutout').click();
  await button(page, 'Remove').click();
  await page.locator('.workspace-canvas canvas').click({ position: { x: 400, y: 200 } });
  await button(page, 'Apply cutout').click();
  await expect(button(page, 'Retry')).toBeVisible();
  await expect(page.getByText('Needs review')).toBeVisible();
  await button(page, 'Refine cutout').click();
  await page.getByRole('slider', { name: 'Brush size' }).fill('80');
  await button(page, 'Scene').click();
  const box = (await page.locator('.workspace-canvas canvas').boundingBox())!;
  await page.mouse.click(box.x + box.width * 26 / 320, box.y + box.height / 2);
  await button(page, 'Apply cutout').click();
  await expect(button(page, 'Correction 2')).toBeVisible();
  await expect(page.getByText('Needs review')).toHaveCount(0);
  await expect(button(page, 'Retry')).toHaveCount(0);
});

for (const action of ['Refine cutout', 'Compare concept', 'Compare clipped roof']) {
  test('Escape cancels immediately after opening ' + action, async ({ page }) => {
    await button(page, action).press('Enter');
    await expect(button(page, 'Cancel')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(button(page, 'Refine cutout')).toBeVisible();
  });
}

test('paint past the crop after moving, scaling and zooming, then cancel', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByLabel('Position X').fill('78');
  await page.getByLabel('Position Y').fill('140');
  await page.getByRole('slider', { name: 'Size' }).fill('80');
  const canvas = page.locator('.workspace-canvas canvas');
  const before = await canvas.evaluate(node => {
      if (!(node instanceof HTMLCanvasElement)) throw new Error('Expected the canvas');
      return node.toDataURL();
    });
  await button(page, 'Refine cutout').click();
  await page.getByRole('slider', { name: 'Zoom' }).fill('1.5');
  await page.getByRole('slider', { name: 'Brush size' }).fill('36');
  const box = (await canvas.boundingBox())!;
  // Focus is at (26,130) in the source. The clipped roof pixel (26,90)
  // lies 32 scene units above center in an 80-unit view. It should be
  // absent, restored with Keep, then absent again with Remove.
  const tip = { x: box.width / 2, y: box.height / 10 };
  const alpha = (x: number) => canvas.evaluate((node, column) => { if (!(node instanceof HTMLCanvasElement)) throw new Error('Expected the canvas'); return node.getContext('2d')!.getImageData(column, 72, 1, 1).data[3]; }, x);
  await button(page, 'Isolated').click();
  expect(await alpha(360)).toBe(0);
  await button(page, 'Keep').click();
  await canvas.click({ position: tip });
  await button(page, 'Isolated').click();
  expect(await alpha(360)).toBe(255);
  expect(await alpha(396)).toBe(0);
  await button(page, 'Remove').click();
  await canvas.click({ position: tip });
  await button(page, 'Isolated').click();
  expect(await alpha(360)).toBe(0);
  await button(page, 'Cancel').click();
  expect(await canvas.evaluate(node => {
      if (!(node instanceof HTMLCanvasElement)) throw new Error('Expected the canvas');
      return node.toDataURL();
    })).toBe(before);
});

test('discard late results, keep the comparison split and preserve the canvas', async ({ page }) => {
  const canvas = await page.locator('.workspace-canvas canvas').elementHandle();
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 10000));
  await button(page, 'Retry').click();
  await button(page, 'Cancel').click();
  await button(page, 'Compare clipped roof').click();
  const divider = page.getByRole('separator', { name: 'Comparison divider' });
  await divider.press('Home');
  await page.clock.fastForward(3000);
  await expect(button(page, 'Apply variant')).toHaveCount(0);
  await button(page, 'Scene').click();
  await expect(divider).toHaveAttribute('aria-valuenow', '0');
  await divider.press('End');
  await expect(divider).toHaveAttribute('aria-valuenow', '100');
  expect(await canvas.evaluate(node => node.isConnected)).toBe(true);
});

test('a pending prompt stays with its target through selection, compare and restore', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await button(page, 'Remove Left lantern target').click();
  await page.getByLabel('Variant prompt').fill('Blue glass');
  await expect(button(page, 'Generate variant')).toBeDisabled();
  await button(page, 'Left lantern').click();
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 10000));
  await button(page, 'Generate variant').click();
  await button(page, 'Right lantern').click();
  await page.clock.fastForward(3000);
  await expect(page.getByRole('heading', { name: 'Compare Left lantern' })).toBeVisible();
  const divider = page.getByRole('separator', { name: 'Comparison divider' });
  await divider.press('ArrowLeft');
  await button(page, 'Scene').click();
  await expect(divider).toHaveAttribute('aria-valuenow', '45');
  await button(page, 'Apply variant').click();
  await expect(button(page, 'Right lantern')).toHaveAttribute('aria-pressed', 'true');
  await expect(button(page, 'Original')).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'Left lantern').click();
  await expect(button(page, 'Variant 1')).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'Original').click();
  await button(page, 'Retry').click();
  await page.clock.fastForward(3000);
  await button(page, 'Cancel').click();
  await expect(button(page, 'Original')).toHaveAttribute('aria-pressed', 'true');
});

test('phone toolbars keep controls inside the viewport and uncovered', async ({ page }) => {
  for (const width of [360, 390, 430, 759, 760, 761]) {
    await page.setViewportSize({ width, height: 844 });
    const bar = page.locator('.production .app-bar');
    expect(await bar.evaluate(node => node.scrollWidth), `bar overflow at ${width}px`).toBeLessThanOrEqual(width);
    const brand = (await bar.locator('.brand').boundingBox())!;
    const replayBtn = button(page, 'Replay build');
    const replay = (await replayBtn.boundingBox())!;
    if (width <= 640) {
      expect(replay.y, `Replay build top at ${width}px`).toBeGreaterThanOrEqual(0);
      await page.keyboard.press('Tab');
      await replayBtn.focus();
      await expect(replayBtn).toBeFocused();
      await expect(replayBtn).toHaveCSS('outline-offset', '-2px');
    } else {
      expect(replay.y, `Replay build top clearance at ${width}px`).toBeGreaterThanOrEqual(4);
    }
    expect(replay.height, `Replay build single line at ${width}px`).toBeLessThanOrEqual(45);
    if (width < 760) {
      expect(Math.abs(replay.y - brand.y), `Replay build row at ${width}px`).toBeLessThanOrEqual(12);
      expect(replay.x + replay.width, `Replay build right alignment at ${width}px`).toBeGreaterThanOrEqual(width - 16);
    }
    for (const name of ['Scene', 'Detail', 'Compare concept', 'Hide Inspector', 'Replay build']) {
      const control = button(page, name);
      await expect(control).toBeInViewport({ ratio: 1 });
      const hit = await control.evaluate(node => {
        const rect = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
      });
      expect(hit, `${name} at ${width}px`).toBe(true);
    }
  }
});
