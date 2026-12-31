import { fork } from 'node:child_process';
import { once } from 'node:events';
import { expect, test, type Page } from '@playwright/test';
import { z } from 'zod';
import { BuiltScene } from '../../../../libs/scenaria/contracts/index.ts';

async function withGolemPreview(
  page: Page,
  projectName: RegExp,
  viewport: { width: number; height: number },
  check: (helpers: { fetchScene: (name: string) => Promise<BuiltScene> }) => Promise<void>,
) {
  const server = fork('tests/golem-layouts-preview.ts', ['0'], { execArgv: ['--import', 'tsx'] });
  try {
    const url: unknown = (await Promise.race([
      once(server, 'message'),
      once(server, 'exit').then(() => { throw new Error('Golem preview failed'); }),
    ]))[0];
    if (typeof url !== 'string') throw new Error('Expected a preview URL');
    page.on('pageerror', err => console.error('PAGEERROR:', err));
    page.on('response', res => { if (res.status() >= 400) console.error('HTTP', res.status(), res.url()); });
    await page.setViewportSize(viewport);
    await page.goto(url);
    await page.getByLabel('Username', { exact: true }).fill('test');
    await page.getByLabel('Password', { exact: true }).fill('test');
    await page.getByLabel('Password', { exact: true }).press('Enter');
    await page.getByRole('button', { name: projectName }).first().click();
    await expect(page.locator('.scene-board canvas')).toBeVisible();

    const fetchScene = async (name: string) => {
      const projects = z.array(z.object({ projectId: z.string(), name: z.string() })).parse(
        await page.evaluate(async () => (await fetch('/projects')).json() as Promise<unknown>),
      );
      const target = projects.find(p => p.name === name)!;
      const raw: unknown = await page.evaluate(
        async projectId => (await fetch(`/projects/${projectId}/scene`)).json() as Promise<unknown>,
        target.projectId,
      );
      return z.object({ scene: BuiltScene }).parse(raw).scene;
    };

    await check({ fetchScene });
  } finally {
    await page.close();
    if (server.connected) {
      const exit = once(server, 'exit');
      server.disconnect();
      await exit;
    }
  }
}

test('two-layout editor switches views without mutating, toggles guides, edits per-view transforms/visibility, and undoes/reloads', async ({ page }) => {
  await withGolemPreview(page, /^Stone Golem · Two layouts/, { width: 1440, height: 900 }, async ({ fetchScene }) => {
    const initial = await fetchScene('Stone Golem · Two layouts (stand-in)');
    const guidesBtn = page.getByRole('button', { name: 'Guides', exact: true });
    const portraitBtn = page.getByRole('button', { name: 'Portrait', exact: true });
    const landscapeBtn = page.getByRole('button', { name: 'Landscape', exact: true });

    await expect(guidesBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(landscapeBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.scene-guides')).toHaveCount(0);
    await expect(page.locator('.workbench-dimensions')).toHaveText('2,400 × 1,350');

    await guidesBtn.click();
    await expect(guidesBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.scene-guides .safe')).toContainText('Safe square');

    // Switching views alone must not autosave or mutate.
    await portraitBtn.click();
    await expect(portraitBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.workbench-dimensions')).toHaveText('1,350 × 2,400');
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
    const afterSwitch = await fetchScene('Stone Golem · Two layouts (stand-in)');
    expect(afterSwitch.revisionId).toBe(initial.revisionId);

    // Edit golem in Portrait via drag and resize, and verify Landscape stays intact.
    await page.locator('.workbench-layers').getByRole('button', { name: 'Stone golem', exact: true }).click();
    const board = page.locator('.scene-board');
    const box = (await board.boundingBox())!;
    const golemPort = initial.layouts.portrait!.placements.golem!;
    const gx = box.x + box.width * (golemPort.position.x / 1350);
    const gy = box.y + box.height * ((golemPort.position.y - 200) / 2400);
    await page.mouse.move(gx, gy);
    await page.mouse.down();
    await page.mouse.move(gx + 25, gy - 15, { steps: 5 });
    await page.mouse.up();
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();

    const afterDrag = await fetchScene('Stone Golem · Two layouts (stand-in)');
    expect(afterDrag.layouts.portrait!.placements.golem!.position.x).not.toBe(golemPort.position.x);
    expect(afterDrag.layouts.landscape).toEqual(initial.layouts.landscape);

    // Hide in Portrait only affects Portrait.
    await page.getByRole('button', { name: 'Hide in Portrait', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
    const afterHide = await fetchScene('Stone Golem · Two layouts (stand-in)');
    expect(afterHide.layouts.portrait!.placements.golem!.visible).toBe(false);
    expect(afterHide.layouts.landscape.placements.golem!.visible).toBe(true);

    // Undo restores visibility in Portrait; Redo hides it again; Undo restores it.
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
    const afterUndo = await fetchScene('Stone Golem · Two layouts (stand-in)');
    expect(afterUndo.layouts.portrait!.placements.golem!.visible).toBe(true);

    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
    expect((await fetchScene('Stone Golem · Two layouts (stand-in)')).layouts.portrait!.placements.golem!.visible).toBe(false);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();

    // Resize in Portrait via keyboard handle affects Portrait only.
    const resizeBefore = await fetchScene('Stone Golem · Two layouts (stand-in)');
    await page.locator('[data-resize]').focus();
    await page.keyboard.press('ArrowUp');
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
    const afterResize = await fetchScene('Stone Golem · Two layouts (stand-in)');
    expect(afterResize.layouts.portrait!.placements.golem!.scaleX).toBeGreaterThan(resizeBefore.layouts.portrait!.placements.golem!.scaleX);
    expect(afterResize.layouts.landscape).toEqual(initial.layouts.landscape);

    // Reload preserves both layouts.
    await page.reload();
    await expect(page.locator('.scene-board canvas')).toBeVisible();
    const afterReload = await fetchScene('Stone Golem · Two layouts (stand-in)');
    expect(afterReload.layouts.portrait!.placements.golem!.position.x).toBe(afterDrag.layouts.portrait!.placements.golem!.position.x);
    expect(afterReload.layouts.landscape).toEqual(initial.layouts.landscape);
  });
});

test('single-layout scene suggests Portrait placements without saving until settled via Keep here', async ({ page }) => {
  await withGolemPreview(page, /^Stone Golem · Single layout/, { width: 390, height: 844 }, async ({ fetchScene }) => {
    const initial = await fetchScene('Stone Golem · Single layout (stand-in)');
    expect(initial.layouts.portrait).toBeUndefined();

    // On phone width, collapse the Chat overlay so the canvas controls are uncovered.
    await page.getByRole('button', { name: 'Hide Chat' }).click();
    await page.getByRole('button', { name: 'Portrait', exact: true }).click();
    await expect(page.locator('.workbench-dimensions')).toHaveText('1,350 × 2,400');
    await expect(page.locator('.scene-suggested').first()).toBeVisible();

    const stillUnsaved = await fetchScene('Stone Golem · Single layout (stand-in)');
    expect(stillUnsaved.layouts.portrait).toBeUndefined();
    expect(stillUnsaved.revisionId).toBe(initial.revisionId);

    // Open Inspector on phone, select Stone golem, and settle with Keep here.
    await page.getByRole('button', { name: 'Show Inspector' }).click();
    await page.locator('.workbench-layers').getByRole('button', { name: 'Stone golem', exact: true }).click();
    await page.getByRole('button', { name: 'Keep here', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();

    const saved = await fetchScene('Stone Golem · Single layout (stand-in)');
    expect(saved.layouts.portrait).toBeDefined();
    expect(JSON.stringify(saved)).not.toContain('suggested');

    // Keep here on a second suggested piece after initial placement is undoable and restores Suggested on Undo.
    await page.locator('.workbench-layers').getByRole('button', { name: 'Stone drum', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Keep here', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Keep here', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Keep here', exact: true })).toHaveCount(0);

    await page.locator('summary', { hasText: 'Tools' }).click();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Keep here', exact: true })).toBeVisible();

    // Mixed undo: Keep drum -> Lock Stone golem -> Undo unlocks Stone golem without restoring drum's Suggested -> Undo restores Keep here on drum.
    await page.getByRole('button', { name: 'Keep here', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Keep here', exact: true })).toHaveCount(0);
    await page.locator('.workbench-layers').getByRole('button', { name: 'Lock Stone golem', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
    await page.locator('summary', { hasText: 'Tools' }).click();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
    expect((await fetchScene('Stone Golem · Single layout (stand-in)')).hierarchy.elements.find(e => e.id === 'golem')?.lock).toBeUndefined();
    await expect(page.getByRole('button', { name: 'Keep here', exact: true })).toHaveCount(0);
    await page.locator('summary', { hasText: 'Tools' }).click();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Keep here', exact: true })).toBeVisible();

    // Branching with Keep here after undoing a real move clears stale Redo.
    await page.getByLabel('X', { exact: true }).fill('620');
    await page.getByLabel('X', { exact: true }).press('Enter');
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
    await page.locator('summary', { hasText: 'Tools' }).click();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Keep here', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Keep here', exact: true }).click();
    await page.locator('summary', { hasText: 'Tools' }).click();
    await expect(page.getByRole('button', { name: 'Redo', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Keep here', exact: true })).toBeVisible();
  });
});

test('phone guides readout sits outside the painted canvas without clipping or overlap, including target hints', async ({ page }) => {
  await withGolemPreview(page, /^Stone Golem · Two layouts/, { width: 390, height: 844 }, async () => {
    await page.getByRole('button', { name: 'Hide Chat' }).click();
    await page.getByRole('button', { name: 'Portrait', exact: true }).click();
    const guidesBtn = page.getByRole('button', { name: 'Guides', exact: true });
    await expect(guidesBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.scene-guides-readout')).toHaveCount(0);

    await guidesBtn.click();
    await expect(guidesBtn).toHaveAttribute('aria-pressed', 'true');

    const assertReadoutBelowCanvas = async () => {
      const readout = page.locator('.scene-guides-readout');
      await expect(readout).toBeVisible();
      await expect(page.locator('.scene-guides .reels-span')).toBeHidden();
      const artBox = await page.locator('.scene-board').boundingBox();
      const outBox = await readout.boundingBox();
      expect(artBox).not.toBeNull();
      expect(outBox).not.toBeNull();
      expect(outBox!.y).toBeGreaterThanOrEqual(artBox!.y + artBox!.height);
      expect(outBox!.x).toBeGreaterThanOrEqual(0);
      expect(outBox!.x + outBox!.width).toBeLessThanOrEqual(390);
      expect(outBox!.y + outBox!.height).toBeLessThanOrEqual(844);
    };

    // Portrait readout clears canvas & Buttons reserve.
    await expect(page.locator('.scene-guides-readout')).toContainText('Reels 86% of width');
    await assertReadoutBelowCanvas();

    // Shrink Board in Portrait so Target 85%+ of width warning hint appears and still clears canvas.
    await page.getByRole('button', { name: 'Show Inspector' }).click();
    await page.locator('.workbench-layers').getByRole('button', { name: 'Board', exact: true }).click();
    await page.getByLabel('Scale X', { exact: true }).fill('0.8');
    await page.getByLabel('Scale X', { exact: true }).press('Enter');
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
    await page.getByRole('button', { name: 'Hide Inspector' }).click();
    await expect(page.locator('.scene-guides-readout')).toContainText('Target 85%+ of width');
    await assertReadoutBelowCanvas();

    // Switch to Landscape and verify readout + Target 60%+ of height hint clears canvas & Safe square.
    await page.getByRole('button', { name: 'Landscape', exact: true }).click();
    await expect(page.locator('.scene-guides-readout')).toContainText('Reels 60% of height');
    await assertReadoutBelowCanvas();

    await page.getByRole('button', { name: 'Show Inspector' }).click();
    await page.locator('.workbench-layers').getByRole('button', { name: 'Board', exact: true }).click();
    await page.getByLabel('Scale Y', { exact: true }).fill('0.9');
    await page.getByLabel('Scale Y', { exact: true }).press('Enter');
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
    await page.getByRole('button', { name: 'Hide Inspector' }).click();
    await expect(page.locator('.scene-guides-readout')).toContainText('Target 60%+ of height');
    await assertReadoutBelowCanvas();
  });
});
