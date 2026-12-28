import { fork } from 'node:child_process';
import { once } from 'node:events';
import { expect, test, type Page } from '@playwright/test';
import { z } from 'zod';
import { BuiltScene } from '../../../../libs/scenaria/contracts/index.ts';
import { composite, drawScene } from '../../../../libs/scenaria/scene/index.ts';
import { button, largestDifference, rgba } from './reels-page.ts';
import { loadWholeGameFixture } from './whole-game-page.ts';

async function withWholeGameEditor(
  page: Page,
  projectName: RegExp,
  viewport: { width: number; height: number },
  check: (helpers: {
    url: string;
    picture: () => Promise<Buffer>;
    fetchScene: (name: string) => Promise<BuiltScene>;
  }) => Promise<void>,
) {
  const server = fork('tests/whole-game-preview.ts', ['0'], { execArgv: ['--import', 'tsx'] });
  try {
    const url: unknown = (await Promise.race([
      once(server, 'message'),
      once(server, 'exit').then(() => { throw new Error('Whole-game preview failed'); }),
    ]))[0];
    if (typeof url !== 'string') throw new Error('Expected a preview URL');
    page.on('pageerror', err => console.error('PAGEERROR:', err));
    page.on('response', res => { if (res.status() >= 400) console.error('HTTP', res.status(), res.url()); });
    await page.setViewportSize(viewport);
    await page.goto(url);
    await page.getByLabel('Username', { exact: true }).fill('test');
    await page.getByLabel('Password', { exact: true }).fill('test');
    await page.getByLabel('Password', { exact: true }).press('Enter');
    await page.getByRole('button', { name: projectName }).click();
    await expect(page.locator('.scene-board canvas')).toBeVisible();
    if (viewport.width >= 1000) await expect(button(page, 'Spin')).toBeEnabled();
    else await expect(page.getByRole('button', { name: 'Show Inspector' })).toBeVisible();

    const picture = async () => {
      const canvas = page.locator('.scene-board canvas');
      const style = await page.addStyleTag({
        content: `.scene-board canvas { position:fixed !important; inset:0 auto auto 0 !important;
          width:auto !important; height:auto !important; max-width:none !important; z-index:9999 }`,
      });
      const image = await rgba(await canvas.screenshot());
      await style.evaluate(node => {
        if (node instanceof Element) node.remove();
      });
      return image;
    };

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

    await check({ url, picture, fetchScene });
  } finally {
    await page.close();
    if (server.connected) {
      const exit = once(server, 'exit');
      server.disconnect();
      await exit;
    }
  }
}

function regionMaxDiff(
  a: Uint8Array,
  b: Uint8Array,
  width: number,
  region: { x: number; y: number; width: number; height: number },
) {
  let max = 0;
  for (let y = region.y; y < region.y + region.height; y++) {
    for (let x = region.x; x < region.x + region.width; x++) {
      const i = (y * width + x) * 4;
      for (let c = 0; c < 4; c++) {
        max = Math.max(max, Math.abs(a[i + c]! - b[i + c]!));
      }
    }
  }
  return max;
}

test('whole-game editor protects redesigns including saved history, retains portrait on drag, and disables split/fit-grid', async ({ page }) => {
  await withWholeGameEditor(page, /^Whole Game Landscape/, { width: 1500, height: 900 }, async ({ fetchScene }) => {
    const layers = page.locator('.workbench-layers');
    const inspector = page.getByRole('region', { name: 'Inspector' });
    const chat = page.getByRole('region', { name: 'Chat' });

    await expect(button(page, 'Split again')).toHaveCount(0);
    await expect(button(page, 'Compare splits')).toHaveCount(0);
    await expect(button(page, 'Fit grid')).toHaveCount(0);

    // Dragging a piece persists all layouts.
    await layers.getByRole('button', { name: 'Logo', exact: true }).click();
    const board = page.locator('.scene-board');
    const box = (await board.boundingBox())!;
    const beforeLogo = await fetchScene('Whole Game');
    const startX = box.x + box.width * (beforeLogo.layouts.landscape.placements.logo!.position.x / beforeLogo.layouts.landscape.size.width);
    const startY = box.y + box.height * (beforeLogo.layouts.landscape.placements.logo!.position.y / beforeLogo.layouts.landscape.size.height);
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + 24, startY + 12, { steps: 5 });
    await page.mouse.up();
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
    const afterDrag = await fetchScene('Whole Game');
    expect(afterDrag.layouts.portrait).toEqual(beforeLogo.layouts.portrait);
    expect(afterDrag.layouts.landscape.placements.logo!.position.x).not.toBe(beforeLogo.layouts.landscape.placements.logo!.position.x);

    // Plain props offer redesign and candidate-issue comparison.
    await expect(button(page, 'Inspect Logo')).toBeVisible();
    await expect(button(page, 'Compare Logo · Check the logo edge.')).toBeVisible();
    await expect(inspector.getByLabel('Artwork variant')).toHaveValue('logo-1');
    await expect(chat.getByLabel('Refinement prompt')).toBeVisible();
    await expect(button(page, 'Generate variant')).toBeVisible();

    await layers.getByRole('button', { name: 'Spin button', exact: true }).click();
    await expect(inspector.getByLabel('Artwork variant')).toHaveValue('spin-1');
    await expect(chat.getByLabel('Refinement prompt')).toBeVisible();
    await expect(button(page, 'Compare both')).toBeVisible();
    await expect(button(page, 'Refine cutout')).toBeVisible();
    await chat.getByLabel('Refinement prompt').fill('Widen its base');
    await expect(chat.locator('.conversation-route')).toContainText('Will run: Standard variant');
    await expect(button(page, 'Generate variant')).toBeEnabled();
    await chat.getByLabel('Refinement prompt').fill('');

    // Protected prop (Host) offers no redesign, retains read-only comparison & blocked history, and blocks Restore/Compare/Upgrade/Redraw/Restart/CandidateIssue.
    await layers.getByRole('button', { name: 'Host', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Inspect Host' })).toHaveCount(0);
    await expect(inspector.getByLabel('Artwork variant')).toHaveCount(0);
    await expect(inspector).toContainText('Host can’t be redesigned on its own because it has a shadow or glow with its own picture.');
    await expect(inspector.getByRole('region', { name: 'Saved redesign artwork' })).toBeVisible();
    await expect(inspector).toContainText('Give the host a lantern');
    await expect(button(page, 'Restore Original')).toHaveCount(0);
    await expect(inspector.getByRole('button', { name: /Kontext · In scene/ })).toBeDisabled();

    await expect(chat.getByLabel('Refinement prompt')).toHaveCount(0);
    for (const action of ['Generate variant', 'Draw the change', 'Compare both', 'Refine cutout', 'Use latest workflow', 'Try again', 'Edit the drawing', 'Resume', 'Retry anyway', 'Compare Host · Check the host edge.']) {
      await expect(button(page, action)).toHaveCount(0);
    }
    await expect(chat).toContainText('Host · Check the host edge.');
    await expect(chat).toContainText('Host · flux-control v1');
    await expect(chat).toContainText('The painted picture couldn’t be used, and nothing changed. Try again.');
    await expect(chat).toContainText('Host can’t be redesigned on its own because it has a shadow or glow with its own picture.');
    // Paused/interrupted comparisons on a protected piece still allow Cancel job and Dismiss.
    await expect(button(page, 'Cancel job')).toBeVisible();
    await expect(button(page, 'Dismiss')).toBeVisible();
    await expect(button(page, 'Resume')).toHaveCount(0);
    await expect(button(page, 'Retry anyway')).toHaveCount(0);

    for (const name of ['Frame', 'Cell overlay', 'Host shadow', 'Frame shadow', 'Background']) {
      await layers.getByRole('button', { name, exact: true }).click();
      await expect(inspector.getByLabel('Artwork variant')).toHaveCount(0);
      await expect(chat.getByLabel('Refinement prompt')).toHaveCount(0);
      for (const action of ['Generate variant', 'Draw the change', 'Compare both', 'Refine cutout', 'Refine', 'Local fill']) {
        await expect(button(page, action)).toHaveCount(0);
      }
    }

    // Allowed candidate comparison on plain prop Logo actually opens.
    await layers.getByRole('button', { name: 'Logo', exact: true }).click();
    await button(page, 'Compare Logo · Check the logo edge.').click();
    await expect(button(page, 'Apply candidate')).toBeVisible();
    await expect(button(page, 'Done reviewing')).toBeVisible();
  });
});

test('portrait-only scene keeps smooth drawing during active pointer-down drag', async ({ page }) => {
  await withWholeGameEditor(page, /^Portrait only/, { width: 1500, height: 900 }, async ({ picture, fetchScene }) => {
    const restFrame = await picture();
    const layers = page.locator('.workbench-layers');
    await layers.getByRole('button', { name: 'Logo', exact: true }).click();
    const board = page.locator('.scene-board');
    const box = (await board.boundingBox())!;
    const scene = await fetchScene('Portrait only');
    const startX = box.x + box.width * (scene.layouts.landscape.placements.logo!.position.x / scene.layouts.landscape.size.width);
    const startY = box.y + box.height * (scene.layouts.landscape.placements.logo!.position.y / scene.layouts.landscape.size.height);

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + 24, startY + 12, { steps: 5 });
    const dragFrame = await picture();
    await page.mouse.up();

    // Scaled Host (0.45x) stays smooth during pointer-down when layouts.portrait is retained.
    const hostDiff = regionMaxDiff(dragFrame, restFrame, scene.layouts.landscape.size.width, { x: 225, y: 100, width: 50, height: 55 });
    expect(hostDiff).toBe(0);
  });
});

function meanChannelDiff(a: Uint8Array, b: Uint8Array) {
  let total = 0;
  let count = 0;
  for (let i = 0; i < a.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      total += Math.abs(a[i + c]! - b[i + c]!);
      count++;
    }
  }
  return total / count;
}

test('spin preview runs the full eleven-cell cycle for whole-game symbols', async ({ page }) => {
  const { rawImages } = await loadWholeGameFixture();
  await page.clock.install();
  await withWholeGameEditor(page, /^Whole Game Landscape/, { width: 1500, height: 900 }, async ({ picture, fetchScene }) => {
    const scene = await fetchScene('Whole Game');
    const { size } = scene.layouts.landscape;
    const restFrame = await picture();
    expect(meanChannelDiff(restFrame, composite(size, drawScene(scene, 0).sprites, rawImages))).toBeLessThan(1.5);

    // Pause the clock ahead of Date.now() so fast-forwarding never hits the past.
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 500);
    await button(page, 'Spin').click();
    // First rAF initializes `last` with offset = 0; record its exact timestamp.
    await page.clock.runFor(16);
    const t0 = await page.evaluate(() => performance.now());

    // Advance 55 * 16ms = 880ms -> exact offset = 9.68 cells (beyond 9).
    for (let i = 0; i < 55; i++) await page.clock.runFor(16);
    const t1 = await page.evaluate(() => performance.now());
    const offset1 = ((t1 - t0) / 1000 * 11) % 11;
    expect(offset1).toBeGreaterThan(9.0);
    expect(offset1).toBeLessThan(10.2);

    const frame1 = await picture();
    expect(meanChannelDiff(frame1, composite(size, drawScene(scene, offset1).sprites, rawImages))).toBeLessThan(1.5);
    // Negative controls: neither the old 9-cell wrap nor 5.2 matches frame1.
    const wrap1 = composite(size, drawScene(scene, offset1 % 9).sprites, rawImages);
    const neg52 = composite(size, drawScene(scene, 5.2).sprites, rawImages);
    expect(meanChannelDiff(frame1, wrap1)).toBeGreaterThan(5);
    expect(largestDifference(frame1, wrap1)).toBeGreaterThan(100);
    expect(meanChannelDiff(frame1, neg52)).toBeGreaterThan(5);
    expect(largestDifference(frame1, neg52)).toBeGreaterThan(100);

    // Advance 5 * 16ms = +80ms -> exact offset = 10.56 cells (still beyond 9).
    for (let i = 0; i < 5; i++) await page.clock.runFor(16);
    const t2 = await page.evaluate(() => performance.now());
    const offset2 = ((t2 - t0) / 1000 * 11) % 11;
    expect(offset2).toBeGreaterThan(offset1);
    expect(offset2).toBeLessThan(10.95);

    const frame2 = await picture();
    expect(meanChannelDiff(frame2, composite(size, drawScene(scene, offset2).sprites, rawImages))).toBeLessThan(1.5);
    const wrap2 = composite(size, drawScene(scene, offset2 % 9).sprites, rawImages);
    expect(meanChannelDiff(frame2, wrap2)).toBeGreaterThan(5);
    expect(largestDifference(frame2, wrap2)).toBeGreaterThan(100);
    expect(meanChannelDiff(frame2, neg52)).toBeGreaterThan(5);

    // Stop and advance until the reels decelerate back to rest.
    await button(page, 'Stop').click();
    for (let i = 0; i < 60 && largestDifference(await picture(), restFrame) > 0; i++) {
      await page.clock.runFor(50);
    }
    expect(largestDifference(await picture(), restFrame)).toBe(0);
  });
});

for (const jobs of ['comparison', 'standalone'] as const) {
  test(`delayed and failed scene responses suppress ${jobs} restart controls before the editor opens`, async ({ page }) => {
    const standalone = jobs === 'standalone';
    const server = fork('tests/whole-game-preview.ts', ['0'], { execArgv: ['--import', 'tsx'] });
    try {
      const url: unknown = (await Promise.race([
        once(server, 'message'),
        once(server, 'exit').then(() => { throw new Error('Whole-game preview failed'); }),
      ]))[0];
      if (typeof url !== 'string') throw new Error('Expected a preview URL');
      await page.setViewportSize({ width: 1500, height: 900 });

      const gate = Promise.withResolvers<void>();
      let failNext = false;
      await page.route('**/projects/*/scene', async route => {
        if (failNext) {
          await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'Scene load failed' }) });
          return;
        }
        await gate.promise;
        await route.continue();
      });

      await page.goto(url);
      await page.getByLabel('Username', { exact: true }).fill('test');
      await page.getByLabel('Password', { exact: true }).fill('test');
      await page.getByLabel('Password', { exact: true }).press('Enter');
      await page.getByRole('button', { name: standalone ? /^Standalone refinements/ : /^Whole Game Landscape/ }).click();

      // Comparison jobs are hidden until the editor opens. Standalone jobs still offer Cancel and Dismiss.
      const checkBeforeOpen = async () => {
        for (const action of ['Cancel job', 'Dismiss']) {
          await expect(button(page, action)).toHaveCount(standalone ? 2 : 0);
        }
        for (const action of ['Resume', 'Retry anyway']) {
          await expect.soft(button(page, action)).toHaveCount(0, { timeout: 2000 });
        }
      };
      await expect(page.getByRole('heading', { name: 'Opening scene' })).toBeVisible();
      await checkBeforeOpen();

      // Opening the scene restores restart controls only for the plain Logo prop.
      gate.resolve();
      await expect(page.locator('.scene-board canvas')).toBeVisible();
      for (const action of ['Cancel job', 'Dismiss']) {
        await expect(button(page, action)).toHaveCount(standalone ? 2 : 1);
      }
      for (const [action, stop] of [['Resume', 'Cancel job'], ['Retry anyway', 'Dismiss']] as const) {
        const restart = button(page, action);
        await expect.soft(restart).toHaveCount(standalone ? 1 : 0, { timeout: 2000 });
        if (standalone) {
          // Standalone cards follow submission order: Host, then Logo.
          const cards = page.locator('.job').filter({ has: button(page, stop) });
          await expect(cards.last().getByRole('button', { name: action, exact: true })).toBeEnabled();
        }
      }

      failNext = true;
      await page.reload();
      await expect(page.getByText('Scene unavailable.')).toBeVisible();
      await checkBeforeOpen();
    } finally {
      await page.close();
      if (server.connected) {
        const exit = once(server, 'exit');
        server.disconnect();
        await exit;
      }
    }
  });
}

test('Fit grid is hidden on masked whole-game scenes', async ({ page }) => {
  await withWholeGameEditor(page, /^Whole Game · misfit opening/, { width: 1500, height: 900 }, async () => {
    await expect(button(page, 'Fit grid')).toHaveCount(0);
    await expect(button(page, 'Split again')).toHaveCount(0);
  });
});

test('Fit grid is shown on legacy three-layer scenes without split jobs', async ({ page }) => {
  await withWholeGameEditor(page, /^Three-layer · no split jobs/, { width: 1500, height: 900 }, async () => {
    await expect(button(page, 'Split again')).toHaveCount(0);
    await expect(button(page, 'Fit grid')).toBeVisible({ timeout: 15_000 });
  });
});

test('whole-game editor works at 390px phone width', async ({ page }) => {
  await withWholeGameEditor(page, /^Whole Game Landscape/, { width: 390, height: 844 }, async () => {
    await page.getByRole('button', { name: 'Show Inspector' }).click();
    const layers = page.locator('.workbench-layers');
    const inspector = page.getByRole('region', { name: 'Inspector' });
    await layers.getByRole('button', { name: 'Host', exact: true }).click();
    await expect(inspector.getByLabel('Artwork variant')).toHaveCount(0);
    await expect(inspector).toContainText('Host can’t be redesigned on its own');
  });
});
