import { fork } from 'node:child_process';
import { once } from 'node:events';
import { expect, test, type Page } from '@playwright/test';
import { z } from 'zod';
import { BuiltScene } from '../../../../libs/scenaria/contracts/index.ts';

async function withNightEditor(page: Page, check: (readScene: () => Promise<BuiltScene>) => Promise<void>) {
  const server = fork('tests/whole-game-preview.ts', ['0', '--scene-lighting'], { execArgv: ['--import', 'tsx'] });
  try {
    const url: unknown = (await Promise.race([
      once(server, 'message'),
      once(server, 'exit').then(() => { throw new Error('Lighting preview failed'); }),
    ]))[0];
    await page.goto(z.url().parse(url));
    await page.getByLabel('Username', { exact: true }).fill('test');
    await page.getByLabel('Password', { exact: true }).fill('test');
    await page.getByLabel('Password', { exact: true }).press('Enter');
    await page.getByRole('button', { name: /^Whole Game Landscape/ }).click();
    await expect(page.locator('.scene-board canvas')).toBeVisible();
    const projects = z.array(z.object({ projectId: z.string(), name: z.string() })).parse(
      await page.evaluate(async () => (await fetch('/projects')).json() as Promise<unknown>),
    );
    const project = projects.find(({ name }) => name === 'Whole Game')!;
    await check(async () => {
      const response = await page.request.get(new URL('/projects/' + project.projectId + '/scene', page.url()).href);
      return z.object({ scene: BuiltScene }).parse(await response.json()).scene;
    });
  } finally {
    if (server.connected) {
      const exit = once(server, 'exit');
      server.disconnect();
      await exit;
    }
  }
}

test('unmounting Night panel mid-drag clears uncommitted preview and non-primary mouse buttons do not lock either slider', async ({ page }) => {
  test.setTimeout(90_000);
  await withNightEditor(page, async readScene => {
    const nightSlider = page.getByRole('slider', { name: 'Day to night' });
    const sliderBox = (await nightSlider.boundingBox())!;

    // F7: Start dragging Day to night, then unmount Night panel by opening History mid-drag.
    await page.mouse.move(sliderBox.x + sliderBox.width * 0.15, sliderBox.y + sliderBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(sliderBox.x + sliderBox.width * 0.8, sliderBox.y + sliderBox.height / 2, { steps: 5 });
    await expect(page.locator('.la-time output').first()).not.toHaveText('Day');

    await page.getByRole('button', { name: 'History', exact: true }).evaluate(el => {
      if (el instanceof HTMLElement) el.click();
    });
    await expect(page.getByRole('button', { name: 'History', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.up();
    await page.getByRole('button', { name: 'History', exact: true }).click();

    await expect(page.locator('.la-time output').first()).toHaveText('Day', { timeout: 3000 });
    expect((await readScene()).night).toBeUndefined();

    // U1 (control 1): Right-click on Day to night does not start a drag, so keyboard ArrowRight commits.
    await nightSlider.dispatchEvent('pointerdown', { button: 2, pointerId: 11 });
    const firstCommit = page.waitForResponse(
      res => res.url().endsWith('/commands') && res.request().method() === 'POST',
      { timeout: 3000 },
    );
    await nightSlider.focus();
    await page.keyboard.press('ArrowRight');
    expect((await firstCommit).ok()).toBe(true);
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
    expect((await readScene()).night).toBeDefined();

    // U1 (control 2): Right-click on Keep the reels bright does not start a drag, so keyboard ArrowRight commits.
    const reelsSlider = page.getByRole('slider', { name: 'Keep the reels bright' });
    const beforeReels = (await readScene()).night!.reels;
    await reelsSlider.dispatchEvent('pointerdown', { button: 2, pointerId: 12 });
    const secondCommit = page.waitForResponse(
      res => res.url().endsWith('/commands') && res.request().method() === 'POST',
      { timeout: 3000 },
    );
    await reelsSlider.focus();
    await page.keyboard.press('ArrowRight');
    expect((await secondCommit).ok()).toBe(true);
    expect((await readScene()).night!.reels).toBeGreaterThan(beforeReels);
  });
});

test('hiding and revealing Activity mid-drag clears localNight and preview on both sliders', async ({ page }) => {
  test.setTimeout(90_000);
  await withNightEditor(page, async readScene => {
    const hideActivity = async () => {
      await page.evaluate(() => {
        const ch = new BroadcastChannel('scenaria-session');
        ch.postMessage('signing-out');
        ch.close();
      });
      await expect(page.getByRole('slider', { name: 'Day to night' })).toBeHidden();
    };
    const revealActivity = async () => {
      await page.evaluate(() => {
        const ch = new BroadcastChannel('scenaria-session');
        ch.postMessage('changed');
        ch.close();
      });
      await page.getByRole('button', { name: 'Continue session', exact: true }).click();
      await expect(page.getByRole('slider', { name: 'Day to night' })).toBeVisible();
    };

    // 1) Day to night slider: drag to ~70%, hide Activity, release, reveal -> stays Day.
    const nightSlider = page.getByRole('slider', { name: 'Day to night' });
    const nightBox = (await nightSlider.boundingBox())!;
    await page.mouse.move(nightBox.x + nightBox.width * 0.1, nightBox.y + nightBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(nightBox.x + nightBox.width * 0.7, nightBox.y + nightBox.height / 2, { steps: 5 });
    await expect(page.locator('.la-time output').first()).not.toHaveText('Day');

    await hideActivity();
    await page.mouse.up();
    await revealActivity();

    await expect(page.locator('.la-time output').first()).toHaveText('Day', { timeout: 3000 });
    expect((await readScene()).night).toBeUndefined();

    // Turn Night on so Keep the reels bright is visible (default reels: 50%).
    const commitNight = page.waitForResponse(
      res => res.url().endsWith('/commands') && res.request().method() === 'POST',
      { timeout: 5000 },
    );
    await nightSlider.focus();
    await page.keyboard.press('ArrowRight');
    expect((await commitNight).ok()).toBe(true);
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
    expect((await readScene()).night!.reels).toBe(0.5);

    // 2) Keep the reels bright slider: drag to ~85%, hide Activity, release, reveal -> stays 50%.
    const reelsSlider = page.getByRole('slider', { name: 'Keep the reels bright' });
    await reelsSlider.dispatchEvent('pointerdown', { button: 0, pointerId: 21 });
    await reelsSlider.fill('85');
    await expect(page.locator('.la-time output').nth(1)).toHaveText('85%');

    await hideActivity();
    await page.evaluate(() => {
      window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 21, bubbles: true }));
    });
    await revealActivity();

    expect((await readScene()).night!.reels).toBe(0.5);
    await expect(page.locator('.la-time output').nth(1)).toHaveText('50%', { timeout: 3000 });
  });
});
