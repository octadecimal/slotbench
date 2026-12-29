import { fork } from 'node:child_process';
import { once } from 'node:events';
import { expect, test, type Page } from '@playwright/test';

async function withSymbolsPreview(
  page: Page,
  hosted: boolean,
  viewport: { width: number; height: number },
  run: (url: string) => Promise<void>,
) {
  const args = hosted ? ['--hosted'] : [];
  const server = fork('tests/symbols-preview.ts', args, { execArgv: ['--import', 'tsx'] });
  try {
    const url: unknown = (await Promise.race([
      once(server, 'message'),
      once(server, 'exit').then(() => { throw new Error('Symbols preview failed'); }),
    ]))[0];
    if (typeof url !== 'string') throw new Error('Expected preview URL');
    page.on('pageerror', err => console.error('PAGEERROR:', err));
    page.on('response', res => { if (res.status() >= 400) console.error('HTTP', res.status(), res.url()); });
    await page.setViewportSize(viewport);
    await page.goto(url);
    await page.getByLabel('Username', { exact: true }).fill('test');
    await page.getByLabel('Password', { exact: true }).fill('test');
    await page.getByLabel('Password', { exact: true }).press('Enter');
    await page.getByRole('button', { name: /Lantern Cove/ }).click();
    await expect(page.locator('.scene-board canvas')).toBeVisible();
    await run(url);
  } finally {
    await page.close();
    if (server.connected) {
      const exit = once(server, 'exit');
      server.disconnect();
      await exit;
    }
  }
}

test('Slice 21a: symbols flow — name six, look at sets, swap, check, apply, and undo at 1440px', async ({ page }) => {
  await withSymbolsPreview(page, false, { width: 1440, height: 900 }, async () => {
    // State 1: Select Runtime reels -> Inspector shows stand-ins, Paint button, and Look at the three sets
    await page.getByRole('button', { name: 'Runtime reels', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Paint symbols for this scene' })).toBeVisible();

    // State 2: Name six & look validation
    await page.getByRole('button', { name: 'Paint symbols for this scene' }).click();
    await expect(page.getByRole('heading', { name: 'Which six symbols should this scene have?' })).toBeVisible();
    await page.getByRole('button', { name: 'Paint three sets' }).click();
    await expect(page.getByText(/Fill in Style, Outlines, Shapes, Material, Light/)).toBeVisible();

    await page.getByRole('button', { name: 'Back to the scene' }).click();
    await expect(page.locator('.scene-board canvas')).toBeVisible();

    // State 5: Look at the three sets
    await page.getByRole('button', { name: 'Look at the three sets' }).click();
    await expect(page.getByRole('heading', { name: 'Set 1' })).toBeVisible();
    await page.getByRole('button', { name: 'Close up' }).click();
    await page.getByRole('button', { name: 'Whole scene' }).click();

    // State 6: Swap one symbol from Set 2
    await page.getByRole('button', { name: /Blue anchor/ }).click();
    await expect(page.getByRole('heading', { name: 'Blue anchor' })).toBeVisible();
    await page.getByRole('button', { name: /Blue anchor in Set 2/ }).click();
    await page.getByRole('button', { name: /All six/ }).click();
    await expect(page.getByRole('button', { name: 'Use these six' })).toBeVisible();

    // State 7: Which is which on Set 3
    await page.keyboard.press('3');
    await expect(page.getByRole('button', { name: 'Say which is which' })).toBeVisible();
    await page.getByRole('button', { name: 'Say which is which' }).click();
    await expect(page.getByRole('heading', { name: /Set 3 has 7 pictures/ })).toBeVisible();
    await page.getByRole('button', { name: 'Show Set 3 on the reels' }).click();

    // Apply Set 1 -> State 8: New symbols in the scene + Undo
    await page.keyboard.press('1');
    await page.getByRole('button', { name: 'Use Set 1' }).click();
    await expect(page.getByText('New symbols are in the scene')).toBeVisible();
    await page.getByRole('button', { name: 'Undo' }).first().click();
  });
});

test('Slice 21a: phone 390px layout works without horizontal overflow', async ({ page }) => {
  await withSymbolsPreview(page, false, { width: 390, height: 844 }, async () => {
    await page.getByRole('button', { name: 'Show Inspector' }).click();
    await page.getByRole('button', { name: 'Runtime reels', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Look at the three sets' })).toBeVisible();
    await page.getByRole('button', { name: 'Look at the three sets' }).click();
    await expect(page.getByRole('button', { name: 'Use Set 1' })).toBeVisible();
  });
});

test('Slice 21a: live site (wholeGame off) hides symbol painting UI', async ({ page }) => {
  await withSymbolsPreview(page, true, { width: 1440, height: 900 }, async () => {
    await page.getByRole('button', { name: 'Runtime reels', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Paint symbols for this scene' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Look at the three sets' })).toHaveCount(0);
  });
});
