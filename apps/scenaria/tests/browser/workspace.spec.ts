import { expect, test, type Locator, type Page } from '@playwright/test';

async function dragDivider(page: Page, divider: Locator, dx: number, dy: number) {
  const rect = (await divider.boundingBox())!;
  const x = rect.x + rect.width / 2;
  const y = rect.y + rect.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy);
  await page.mouse.up();
}

async function controlledSize(divider: Locator, dimension: 'width' | 'height') {
  return divider.evaluate((node, axis) => {
    const target = document.getElementById(node.getAttribute('aria-controls')!);
    return target?.getBoundingClientRect()[axis];
  }, dimension);
}

for (const width of [1280, 1440]) {
  test(`opens and arranges the Ember workspace at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/workspace');
    await expect(page.getByRole('heading', { name: 'What scene should we build?' })).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Scenaria Home' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('textbox', { name: 'Scene prompt' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Preview concept' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Open Moonlit Garden' })).toBeFocused();
    await page.keyboard.press('Enter');
    const canvas = page.getByRole('region', { name: 'Scene canvas' });
    await expect(canvas).toBeFocused();
    await expect(page.getByRole('heading', { name: 'Project' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Chat' })).toBeVisible();

    const panels = page.getByRole('separator', { name: 'Resize left panel' });
    await panels.focus();
    await page.keyboard.press('ArrowRight');
    await expect(panels).toHaveAttribute('aria-valuenow', '312');
    await dragDivider(page, panels, 20, 0);
    await expect(panels).toHaveAttribute('aria-valuenow', '332');
    expect(await controlledSize(panels, 'width')).toBe(332);
    const inspectorDivider = page.getByRole('separator', { name: 'Resize Inspector' });
    await dragDivider(page, inspectorDivider, -20, 0);
    await expect(inspectorDivider).toHaveAttribute('aria-valuenow', '340');
    expect(await controlledSize(inspectorDivider, 'width')).toBe(340);
    await page.keyboard.press('ArrowLeft');
    await expect(inspectorDivider).toHaveAttribute('aria-valuenow', '356');
    await page.keyboard.press('ArrowRight');
    await expect(inspectorDivider).toHaveAttribute('aria-valuenow', '340');
    const center = (await canvas.boundingBox())!.width;
    const inspector = page.getByRole('button', { name: 'Hide Inspector' });
    await inspector.focus();
    await expect(page.getByRole('tooltip', { name: 'Hide Inspector' })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Show Inspector' })).toBeFocused();
    await expect(page.getByRole('region', { name: 'Inspector' })).toBeHidden();
    expect((await canvas.boundingBox())!.width).toBeGreaterThan(center);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('region', { name: 'Inspector' })).toBeVisible();

    await page.getByRole('button', { name: 'Hide left panel' }).click();
    await expect(page.getByRole('heading', { name: 'Chat' })).toBeHidden();
    await page.getByRole('button', { name: 'Show left panel' }).click();
    await expect(page.getByRole('heading', { name: 'Chat' })).toBeVisible();
    await expect(panels).toHaveAttribute('aria-valuenow', '332');
    const chatDivider = page.getByRole('separator', { name: 'Resize Chat' });
    await chatDivider.focus();
    await page.keyboard.press('ArrowDown');
    await expect(chatDivider).toHaveAttribute('aria-valuenow', '336');

    const compare = page.getByRole('button', { name: 'Compare artwork' });
    await compare.click();
    const divider = page.getByRole('separator', { name: 'Artwork comparison' });
    await divider.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(divider).toHaveAttribute('aria-valuenow', '45');
    await dragDivider(page, divider, 45, 0);
    const split = await divider.getAttribute('aria-valuenow');
    expect(Number(split)).toBeGreaterThan(45);
    await compare.click();
    await compare.click();
    await expect(divider).toHaveAttribute('aria-valuenow', split!);
    expect(await page.locator('body').evaluate(body => body.scrollWidth)).toBe(width);
  });
}

test('validates a prompt before opening a synthetic concept', async ({ page }) => {
  await page.goto('/workspace');
  const submit = page.getByRole('button', { name: 'Preview concept' });
  await submit.click();
  await expect(page.getByRole('alert')).toHaveText('Describe your scene to continue.');
  const prompt = page.getByRole('textbox', { name: 'Scene prompt' });
  await expect(prompt).toBeFocused();
  await prompt.fill('A landscape with two gold lanterns');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await submit.click();
  await expect(page.getByRole('heading', { name: 'Concept preview' })).toBeVisible();
  await expect(page.getByText('A landscape with two gold lanterns')).toBeVisible();
});

test('reserves the selected panel height even when Chat overflows', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/workspace');
  await page.getByRole('textbox', { name: 'Scene prompt' }).fill('A scene with warm lanterns '.repeat(100).slice(0, 2500));
  await page.getByRole('button', { name: 'Preview concept' }).click();
  const divider = page.getByRole('separator', { name: 'Resize Chat' });
  const chat = page.getByRole('region', { name: 'Chat' });
  await expect(divider).toHaveAttribute('aria-valuenow', '320');
  expect(await controlledSize(divider, 'height')).toBe(320);
  await divider.focus();
  await page.keyboard.press('ArrowDown');
  expect(await controlledSize(divider, 'height')).toBe(336);
  await dragDivider(page, divider, 0, 36);
  await expect(divider).toHaveAttribute('aria-valuenow', '372');
  expect(await controlledSize(divider, 'height')).toBe(372);
  await page.keyboard.press('End');
  await expect(divider).toHaveAttribute('aria-valuenow', '500');
  expect(await controlledSize(divider, 'height')).toBe(500);

  await page.setViewportSize({ width: 1280, height: 720 });
  await expect.poll(async () => Number(await divider.getAttribute('aria-valuemax'))).toBeLessThan(500);
  const max = Number(await divider.getAttribute('aria-valuemax'));
  await expect(divider).toHaveAttribute('aria-valuenow', String(max));
  expect(await controlledSize(divider, 'height')).toBe(max);
  await dragDivider(page, divider, 0, -32);
  await expect(divider).toHaveAttribute('aria-valuenow', String(max - 32));
  expect(await controlledSize(divider, 'height')).toBe(max - 32);
  await page.keyboard.press('End');
  expect(await controlledSize(divider, 'height')).toBe(max);
  expect(await chat.evaluate(node => node.clientHeight)).toBeGreaterThan(0);
  expect(await chat.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
});

test('exposes panel hints during focus or hover and dismisses them with Escape', async ({ page }) => {
  await page.goto('/workspace');
  await page.getByRole('button', { name: 'Open Moonlit Garden' }).click();
  const hint = page.getByRole('tooltip', { name: 'Hide Inspector' });
  const inspector = page.getByRole('button', { name: 'Hide Inspector' });
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await inspector.focus();
  await expect(inspector).toBeFocused();
  await expect(hint).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(hint).toHaveCount(0);
  await expect(inspector).toBeFocused();
  await page.keyboard.press('Tab');
  await inspector.hover();
  await expect(hint).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(hint).toHaveCount(0);
});

test('loads shared UI styles before screen styles on every built entry', async ({ page }) => {
  for (const route of ['/', '/workspace', '/concept-review', '/production-review', '/scene.html']) {
    await page.goto(route);
    if (route === '/workspace') await expect(page.getByRole('button', { name: 'Open Moonlit Garden' })).toBeVisible();
    else if (route === '/concept-review') await expect(page.getByRole('heading', { name: 'Concept review' })).toBeVisible();
    else if (route === '/production-review') await expect(page.getByRole('heading', { name: 'Production review' })).toBeVisible();
    else await page.waitForLoadState('networkidle');
    const hrefs = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].map(link => new URL(link.href).pathname),
    );
    const uiIndex = hrefs.findIndex(href => /\/assets\/(ui|index)-.*\.css$/.test(href));
    const workspaceIndex = hrefs.findIndex(href => /\/assets\/workspace-.*\.css$/.test(href));
    expect(uiIndex, `${route} stylesheets: ${hrefs.join(', ')}`).toBe(0);
    if (workspaceIndex >= 0) {
      expect(uiIndex, `${route} stylesheets: ${hrefs.join(', ')}`).toBeLessThan(workspaceIndex);
    }
  }
  await page.goto('/workspace');
  const row = page.getByRole('button', { name: 'Open Moonlit Garden' });
  await row.hover();
  await expect(row).toHaveCSS('background-color', 'rgb(58, 53, 50)');
  await row.focus();
  await page.keyboard.press('Enter');
  const canvas = page.getByRole('region', { name: 'Scene canvas' });
  await expect(canvas).toBeFocused();
  await expect(canvas).toHaveCSS('outline-offset', '-3px');
});

test('phone workspace scene header draws focus rings inside controls at 360px', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 844 });
  await page.goto('/workspace');
  await page.getByRole('button', { name: 'Open Moonlit Garden' }).click();
  await expect(page.getByRole('region', { name: 'Scene canvas' })).toBeVisible();
  const brand = page.locator('.app-bar .brand');
  expect((await brand.boundingBox())!.y, '/workspace brand top at 360px').toBeGreaterThanOrEqual(0);
  await page.keyboard.press('Tab');
  await brand.focus();
  await expect(brand).toBeFocused();
  await expect(brand).toHaveCSS('outline-offset', '-2px');
});
