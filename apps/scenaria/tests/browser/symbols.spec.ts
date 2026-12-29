import { fork } from 'node:child_process';
import { once } from 'node:events';
import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { z } from 'zod';

const ProjectListSnapshot = z.array(z.object({ projectId: z.string(), name: z.string() }));

const SceneSnapshot = z.object({
  scene: z.object({
    symbols: z.array(z.object({
      id: z.string(),
      variantId: z.string(),
      shadow: z.object({ assetId: z.string(), variantId: z.string() }).optional(),
    })).optional(),
    grid: z.object({ symbols: z.array(z.string()) }),
    hierarchy: z.object({ roots: z.array(z.string()) }),
  }),
});

async function withSymbolsPreview(
  page: Page,
  hosted: boolean,
  viewport: { width: number; height: number },
  run: (url: string) => Promise<void>,
  projectName: RegExp = /Lantern Cove/,
  extraArgs: string[] = [],
) {
  const args = [...(hosted ? ['--hosted'] : []), ...extraArgs];
  const server = fork('tests/symbols-preview.ts', args, { execArgv: ['--import', 'tsx'] });
  try {
    const url: unknown = (await Promise.race([
      once(server, 'message'),
      once(server, 'exit').then(() => { throw new Error('Symbols preview failed'); }),
    ]))[0];
    if (typeof url !== 'string') throw new Error('Expected preview URL');
    page.on('pageerror', err => console.error('PAGEERROR:', err));
    page.on('response', async res => {
      if (res.status() >= 400) {
        const body = await res.text().catch(() => '');
        console.error('HTTP', res.status(), res.url(), body);
      }
    });
    await page.setViewportSize(viewport);
    await page.goto(url);
    await page.getByLabel('Username', { exact: true }).fill('test');
    await page.getByLabel('Password', { exact: true }).fill('test');
    await page.getByLabel('Password', { exact: true }).press('Enter');
    await page.getByRole('button', { name: projectName }).click();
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

async function assertCanvasNotUniform(page: Page, selector: string) {
  const png = await page.locator(selector).first().screenshot();
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const seen = new Set<string>();
  const step = Math.max(4, Math.floor((info.width * info.height) / 400) * 4);
  for (let i = 0; i < data.length; i += step) {
    seen.add(`${data[i]},${data[i + 1]},${data[i + 2]}`);
    if (seen.size >= 8) break;
  }
  expect(seen.size).toBeGreaterThanOrEqual(4);
}

test('Slice 21a: symbols flow — name six, look at sets, swap, check, apply, and undo at 1440px', async ({ page }) => {
  await withSymbolsPreview(page, false, { width: 1440, height: 900 }, async () => {
    // State 1: Select Runtime reels -> Inspector shows stand-ins, Paint button, and Look at the three sets
    await page.getByRole('button', { name: 'Runtime reels', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Paint symbols for this scene' })).toBeVisible();

    // State 2: Name six & look validation (draftLook is hydrated from the saved step; clearing Material triggers validation)
    await page.getByRole('button', { name: 'Paint symbols for this scene' }).click();
    await expect(page.getByRole('heading', { name: 'Which six symbols should this scene have?' })).toBeVisible();
    await page.getByLabel('Material').fill('');
    await page.getByRole('button', { name: 'Paint three sets' }).click();
    await expect(page.getByText(/Fill in Material/)).toBeVisible();

    await page.getByRole('button', { name: 'Back to the scene' }).click();
    await expect(page.locator('.scene-board canvas')).toBeVisible();

    // State 5: Look at the three sets (verify rendered board + thumbnails have visible non-uniform pixels)
    await page.getByRole('button', { name: 'Look at the three sets' }).click();
    await expect(page.getByText('Not in the scene yet')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Set 1' })).toBeVisible();
    await expect(page.getByText(/No (Golden )?bell/)).toBeVisible();
    await assertCanvasNotUniform(page, '.scene-board canvas');
    await assertCanvasNotUniform(page, '.sy-tile .wg-pic canvas');
    await page.getByRole('button', { name: 'Close up' }).click();
    await page.getByRole('button', { name: 'Whole scene' }).click();

    // State 6: Swap one symbol from Set 2
    await page.getByRole('button', { name: /Blue anchor/ }).click();
    await expect(page.getByRole('heading', { name: 'Blue anchor' })).toBeVisible();
    await expect(page.locator('.wg-peek')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Try this one again' })).toBeInViewport();
    await page.getByRole('button', { name: /Blue anchor in Set 2/ }).click();
    await page.getByRole('button', { name: /All six/ }).click();
    await expect(page.getByRole('button', { name: 'Use these six' })).toBeVisible();

    // State 7: Which is which on Set 3
    await page.getByRole('button', { name: /^Set 3 / }).click();
    await expect(page.getByRole('button', { name: 'Say which is which' })).toBeVisible();
    await page.getByRole('button', { name: 'Say which is which' }).click();
    await expect(page.getByRole('heading', { name: /Set 3 has \d+ pictures/ })).toBeVisible();
    await page.getByRole('button', { name: 'Show Set 3 on the reels' }).click();

    // Apply mixed picks -> State 8: New symbols in the scene + verify persisted scene + Undo + consecutive second pick
    await page.getByRole('button', { name: /^Set 1 / }).click();
    await page.getByRole('button', { name: 'Use these six' }).click();
    await expect(page.getByText('New symbols are in the scene')).toBeVisible();

    const projectId = ProjectListSnapshot.parse(JSON.parse(await page.evaluate(async () => {
      const res = await fetch('/projects');
      return res.text();
    }))).find(p => p.name === 'Lantern Cove')?.projectId ?? '';
    expect(projectId).toBeTruthy();
    const afterApply = SceneSnapshot.parse(JSON.parse(await page.evaluate(async (pid) => {
      const res = await fetch(`/projects/${pid}/scene`);
      return res.text();
    }, projectId))).scene;
    expect(afterApply.symbols?.length).toBe(6);
    expect(afterApply.hierarchy.roots).toEqual(['frame', 'reels', 'bg']);

    await page.getByRole('button', { name: 'Undo' }).first().click();
    await expect(page.getByRole('button', { name: 'Look at the three sets' })).toBeVisible();
    await page.getByRole('button', { name: 'Look at the three sets' }).click();
    await page.getByRole('button', { name: /^Set 2 / }).click();
    await page.getByRole('button', { name: 'Use Set 2' }).click();
    await expect(page.getByText('New symbols are in the scene')).toBeVisible();
  });
});

test('Slice 21a: phone 390px layout works without horizontal overflow and shows swap peek; 768px hides swap peek', async ({ page }) => {
  await withSymbolsPreview(page, false, { width: 390, height: 844 }, async () => {
    const showBtn = page.getByRole('button', { name: 'Show Inspector' });
    await showBtn.click();
    await page.getByRole('button', { name: 'Runtime reels', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Look at the three sets' })).toBeVisible();
    await page.getByRole('button', { name: 'Look at the three sets' }).click();
    await expect(page.getByRole('button', { name: 'Use Set 1' })).toBeVisible();
    const overflow390 = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow390).toBe(false);

    if (await showBtn.isVisible()) await showBtn.click();
    await page.getByRole('button', { name: /Blue anchor/ }).click();
    await expect(page.getByRole('heading', { name: 'Blue anchor' })).toBeVisible();
    await expect(page.locator('.wg-peek')).toBeVisible();

    await page.setViewportSize({ width: 768, height: 1024 });
    if (await showBtn.isVisible()) await showBtn.click();
    await expect(page.getByRole('heading', { name: 'Blue anchor' })).toBeVisible();
    await expect(page.locator('.wg-peek')).toBeHidden();
  });
});

test('Slice 21a: mixed picks survive browsing (0/Today) and apply/undo', async ({ page }) => {
  await withSymbolsPreview(page, false, { width: 1440, height: 900 }, async () => {
    await page.getByRole('button', { name: 'Runtime reels', exact: true }).click();
    await page.getByRole('button', { name: 'Look at the three sets' }).click();
    await page.getByRole('button', { name: /Blue anchor/ }).click();
    await page.getByRole('button', { name: /Blue anchor in Set 2/ }).click();
    await page.getByRole('button', { name: /All six/ }).click();
    // Browsing Today (0) and back to Set 1 (1) must not clear the swapped pick
    await page.keyboard.press('0');
    await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
    await page.keyboard.press('1');
    await expect(page.getByRole('button', { name: 'Use these six' })).toBeVisible();
    await page.getByRole('button', { name: 'Use these six' }).click();
    await expect(page.getByText('New symbols are in the scene')).toBeVisible();
    await page.getByRole('button', { name: 'Undo' }).first().click();
  });
});

test('Slice 21a: reload hydrates look/symbols and single-symbol retry preserves other five through completion and reload', async ({ page }) => {
  await withSymbolsPreview(page, false, { width: 1440, height: 900 }, async () => {
    const projectId = ProjectListSnapshot.parse(JSON.parse(await page.evaluate(async () => {
      const res = await fetch('/projects');
      return res.text();
    }))).find(p => p.name === 'Lantern Cove')?.projectId ?? '';
    expect(projectId).toBeTruthy();

    // First apply Set 1 so we have a baseline of 6 symbols persisted in the scene
    await page.getByRole('button', { name: 'Runtime reels', exact: true }).click();
    await page.getByRole('button', { name: 'Look at the three sets' }).click();
    await page.getByRole('button', { name: 'Use Set 1' }).click();
    await expect(page.getByText('New symbols are in the scene')).toBeVisible();

    const beforeRetry = SceneSnapshot.parse(JSON.parse(await page.evaluate(async (pid) => {
      const res = await fetch(`/projects/${pid}/scene`);
      return res.text();
    }, projectId))).scene;
    expect(beforeRetry.symbols?.length).toBe(6);

    await page.reload();
    await expect(page.locator('.scene-board canvas')).toBeVisible();
    await page.getByRole('button', { name: 'Runtime reels', exact: true }).click();
    await page.getByRole('button', { name: 'Change them' }).click();
    // Mix Blue anchor from Set 2 before retrying it (pre-retry mixed picks must not shadow the replacement before reload)
    await page.getByRole('button', { name: /Blue anchor/ }).click();
    await page.getByRole('button', { name: /Blue anchor in Set 2/ }).click();
    await page.getByLabel('shaped like').fill('heavy iron anchor');
    const retryStepPromise = page.waitForResponse(
      res => res.url().includes(`/projects/${projectId}/tries/symbol-sheet`) && res.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Try this one again' }).click();
    const retryStepRes = await retryStepPromise;
    expect(retryStepRes.status()).toBe(201);
    await expect(page.getByText(/^(?:0 of 3 sets are ready|1 of 3 sets is ready|[23] of 3 sets are ready)$/)).toBeVisible();

    // Wait for synthetic completion and apply WITHOUT reloading first
    await expect(page.getByRole('button', { name: 'Look at them on the reels' })).toBeEnabled({ timeout: 10000 });
    await page.getByRole('button', { name: 'Look at them on the reels' }).click();
    await expect(page.getByRole('button', { name: 'Use these six' })).toBeVisible();
    await page.getByRole('button', { name: 'Use these six' }).click();
    await expect(page.getByText('New symbols are in the scene')).toBeVisible();

    const afterApplyNoReload = SceneSnapshot.parse(JSON.parse(await page.evaluate(async (pid) => {
      const res = await fetch(`/projects/${pid}/scene`);
      return res.text();
    }, projectId))).scene;
    expect(afterApplyNoReload.symbols?.length).toBe(6);
    const beforeMap = new Map(beforeRetry.symbols!.map(s => [s.id, s.variantId]));
    const noReloadMap = new Map(afterApplyNoReload.symbols!.map(s => [s.id, s.variantId]));
    expect(noReloadMap.get('anchor')).not.toBe(beforeMap.get('anchor'));

    // Reload and verify the saved scene matches
    await page.reload();
    await expect(page.locator('.scene-board canvas')).toBeVisible();
    const afterRetry = SceneSnapshot.parse(JSON.parse(await page.evaluate(async (pid) => {
      const res = await fetch(`/projects/${pid}/scene`);
      return res.text();
    }, projectId))).scene;
    expect(afterRetry.symbols?.length).toBe(6);
    const afterMap = new Map(afterRetry.symbols!.map(s => [s.id, s.variantId]));
    expect(afterMap.get('anchor')).toBe(noReloadMap.get('anchor'));
    for (const unchangedId of ['lantern', 'wheel', 'shell', 'fish', 'bell']) {
      expect(afterMap.get(unchangedId)).toBe(beforeMap.get(unchangedId));
    }
  }, /Lantern Cove/, ['--complete-queued']);
});

test('Slice 21a: painting state shows progress and ready set', async ({ page }) => {
  await withSymbolsPreview(page, false, { width: 1440, height: 900 }, async () => {
    await page.getByRole('button', { name: 'Runtime reels', exact: true }).click();
    await expect(page.getByRole('button', { name: 'View painting progress' })).toBeVisible();
    await page.getByRole('button', { name: 'View painting progress' }).click();
    await expect(page.getByText('1 of 3 sets is ready')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Look at them on the reels' })).toBeEnabled();
    await page.getByRole('button', { name: 'Look at them on the reels' }).click();
    await expect(page.getByRole('button', { name: 'Use Set 1' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Three more sets' })).toBeDisabled();
  }, /Harbor Painting/);
});

test('Slice 21a: failed try shows reason and Paint Set again replaces only that slot without phantom slots', async ({ page }) => {
  await withSymbolsPreview(page, false, { width: 1440, height: 900 }, async () => {
    await page.getByRole('button', { name: 'Runtime reels', exact: true }).click();
    await expect(page.getByRole('button', { name: 'View painting status' })).toBeVisible();
    await page.getByRole('button', { name: 'View painting status' }).click();
    await expect(page.getByText('The image host stopped answering. The other sets are safe.', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Paint Set 2 again' })).toBeVisible();

    await page.getByRole('button', { name: 'Paint Set 2 again' }).click();
    await expect(page.getByText('3 of 3 sets are ready')).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('Set 4')).toHaveCount(0);

    // Reload and verify Set 2 is replaced in-place with no phantom Set 4
    await page.reload();
    await expect(page.locator('.scene-board canvas')).toBeVisible();
    await page.getByRole('button', { name: 'Runtime reels', exact: true }).click();
    await page.getByRole('button', { name: 'Look at the three sets' }).click();
    await expect(page.getByRole('button', { name: /^Set 2/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Set 4/ })).toHaveCount(0);
    await page.getByRole('button', { name: /^Set 2/ }).click();
    await expect(page.getByText('Set 2 on your reels')).toBeVisible();
  }, /Harbor Failed/, ['--complete-queued']);
});

test('Slice 21a: cancel retry before first publication preserves failed slot across reload and retries cleanly', async ({ page }) => {
  await withSymbolsPreview(page, false, { width: 1440, height: 900 }, async () => {
    await page.getByRole('button', { name: 'Runtime reels', exact: true }).click();
    await page.getByRole('button', { name: 'View painting status' }).click();
    await expect(page.getByRole('button', { name: 'Paint Set 2 again' })).toBeVisible();

    // Start Set 2 retry, then Stop/cancel before publication completes
    await page.getByRole('button', { name: 'Paint Set 2 again' }).click();
    await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
    await page.getByRole('button', { name: 'Stop' }).click();
    await expect(page.getByRole('button', { name: 'Paint Set 2 again' })).toBeVisible();

    // Reload: cancelled-before-publication retry must still preserve original eligible failed Set 2
    await page.reload();
    await expect(page.locator('.scene-board canvas')).toBeVisible();
    await page.getByRole('button', { name: 'Runtime reels', exact: true }).click();
    await page.getByRole('button', { name: 'View painting status' }).click();
    await expect(page.getByRole('button', { name: 'Paint Set 2 again' })).toBeVisible();
    await expect(page.getByText('Set 4')).toHaveCount(0);

    // Click retry again -> succeeds and replaces Set 2 in-place with no phantom sets
    await page.getByRole('button', { name: 'Paint Set 2 again' }).click();
    await expect(page.getByText('3 of 3 sets are ready')).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('Set 4')).toHaveCount(0);
  }, /Harbor Failed/, ['--complete-queued', '--complete-delay=3000']);
});

test('Slice 21a: live site (wholeGame off) hides symbol painting UI', async ({ page }) => {
  await withSymbolsPreview(page, true, { width: 1440, height: 900 }, async () => {
    await page.getByRole('button', { name: 'Runtime reels', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Paint symbols for this scene' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Look at the three sets' })).toHaveCount(0);
  });
});

test('Slice 21a: delayed check reply does not overwrite user shape removal, keeps painting enabled, and requires OpenRouter consent', async ({ page }) => {
  let planLookCalls = 0;
  let planCheckCalls = 0;
  await page.route('**/projects/*/tries', async route => {
    const pid = /\/projects\/([^/]+)\/tries/.exec(route.request().url())?.[1] ?? 'p1';
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ projectId: pid, steps: [] }),
    });
  });
  await page.route('**/plan-idea', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        subscription: { enabled: false, installed: false, model: 'gemini-4-neon-low' },
        openrouter: { hasKey: true, model: 'openai/gpt-6.1-terra', estimatedCostUsd: 0.0025 },
      }),
    });
  });
  await page.route('**/projects/*/symbols/plan', async route => {
    const body = z.object({ mode: z.string().optional() }).nullable().parse(route.request().postDataJSON());
    if (body?.mode === 'look') {
      planLookCalls += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          mode: 'look',
          usedImage: true,
          look: { style: 'Storybook cartoon', line: 'Bold and dark', form: 'A little rounded', material: 'Matte paint', light: 'Warm dusk' },
        }),
      });
      return;
    }
    if (body?.mode === 'check') {
      planCheckCalls += 1;
      await new Promise(resolve => setTimeout(resolve, 400));
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          mode: 'check',
          usedImage: false,
          notes: [{ id: 'symbol-1', proposedShape: 'tall glass box' }],
        }),
      });
      return;
    }
    await route.continue();
  });

  await withSymbolsPreview(page, false, { width: 1440, height: 900 }, async () => {
    await page.getByRole('button', { name: 'Runtime reels', exact: true }).click();
    await page.getByRole('button', { name: 'Paint symbols for this scene' }).click();
    // OpenRouter must not be auto-selected or call look automatically
    expect(planLookCalls).toBe(0);
    await expect(page.getByRole('button', { name: /Use OpenRouter/ })).toBeVisible();
    await page.getByRole('button', { name: /Use OpenRouter/ }).click();
    await expect.poll(() => planLookCalls).toBe(1);

    // Fill all six names so blurring triggers a real in-flight check request
    const names = ['Harbor lantern', 'Brass compass', 'Blue anchor', 'Pink shell', 'Green fish', 'Golden bell'];
    for (let i = 0; i < names.length; i++) {
      await page.locator(`#sym-name-${i}`).fill(names[i]!);
    }
    await page.locator('#sym-name-5').blur();
    await expect.poll(() => planCheckCalls).toBe(1);

    // Add and remove shape while check is still in flight (invalidating sequence)
    await page.getByRole('button', { name: 'Add the shape of Harbor lantern' }).click();
    await page.getByRole('button', { name: 'Remove the shape of Harbor lantern' }).click();
    await page.waitForTimeout(500);
    // Delayed check reply must not re-add the removed shape and Paint three sets must remain enabled
    await expect(page.getByRole('button', { name: 'Add the shape of Harbor lantern' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Paint three sets' })).toBeEnabled();
  });
});

test('Slice 21a: browsing away from mixed picks keeps preview and apply in sync', async ({ page }) => {
  await withSymbolsPreview(page, false, { width: 1440, height: 900 }, async () => {
    await page.getByRole('button', { name: 'Runtime reels', exact: true }).click();
    await page.getByRole('button', { name: 'Look at the three sets' }).click();
    await expect(page.getByText('Set 1 on your reels')).toBeVisible();

    // Mix Set 1 + Set 2 via symbol swap
    await page.getByRole('button', { name: /Blue anchor/ }).click();
    await page.getByRole('button', { name: /Blue anchor in Set 2/ }).click();
    await page.getByRole('button', { name: /All six/ }).click();
    await expect(page.getByRole('button', { name: 'Use these six' })).toBeVisible();

    // Browse to Today: Use a set is disabled
    await page.getByRole('button', { name: /Today/ }).click();
    await expect(page.getByText('What the scene shows today')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Use a set' })).toBeDisabled();

    // Browse to Set 3: preview and apply both reflect Set 3
    await page.getByRole('button', { name: /Set 3/ }).click();
    await expect(page.getByText('Set 3 on your reels')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Use Set 3' })).toBeVisible();
    await page.getByRole('button', { name: 'Use Set 3' }).click();
    await expect(page.getByText(/Set 3 applied/)).toBeVisible();
  });
});

test('Slice 21a: pick one symbol from Today, reload, then add other five preserving first picture and no job pick write', async ({ page }) => {
  let jobPickCalls = 0;
  await page.route('**/tries/*/pick', async route => {
    jobPickCalls += 1;
    await route.continue();
  });

  await withSymbolsPreview(page, false, { width: 1440, height: 900 }, async () => {
    const projectId = ProjectListSnapshot.parse(JSON.parse(await page.evaluate(async () => {
      const res = await fetch('/projects');
      return res.text();
    }))).find(p => p.name === 'Lantern Cove')?.projectId ?? '';
    expect(projectId).toBeTruthy();

    await page.getByRole('button', { name: 'Runtime reels', exact: true }).click();
    await page.getByRole('button', { name: 'Look at the three sets' }).click();
    await page.getByRole('button', { name: /Today/ }).click();
    await expect(page.getByText('What the scene shows today')).toBeVisible();

    // Pick just one symbol (Brass lantern) from Set 1 while on Today
    await page.getByRole('button', { name: /Brass lantern/ }).click();
    await page.getByRole('button', { name: /Brass lantern in Set 1/ }).click();
    await page.getByRole('button', { name: /All six/ }).click();
    await expect(page.getByRole('button', { name: 'Use this one' })).toBeVisible();
    await page.getByRole('button', { name: 'Use this one' }).click();
    await expect(page.getByText(/1 of 6 symbols/)).toBeVisible();

    await page.reload();
    await expect(page.locator('.scene-board canvas')).toBeVisible();
    const afterOne = SceneSnapshot.parse(JSON.parse(await page.evaluate(async (pid) => {
      const res = await fetch(`/projects/${pid}/scene`);
      return res.text();
    }, projectId))).scene;
    expect(afterOne.symbols?.length).toBe(1);
    const firstLantern = afterOne.symbols![0]!;
    expect(firstLantern.id).toBe('lantern');
    expect(afterOne.grid.symbols).toEqual([
      'lantern', 'sun', 'sun', 'sun', 'sun',
      'sun', 'lantern', 'sun', 'sun', 'sun',
      'sun', 'sun', 'lantern', 'sun', 'sun',
    ]);

    // Add the other five from Today without replacing Brass lantern
    await page.getByRole('button', { name: 'Runtime reels', exact: true }).click();
    await page.getByRole('button', { name: 'Change them' }).click();
    await page.getByRole('button', { name: /Today/ }).click();
    for (const symName of ["Ship's wheel", 'Blue anchor', 'Pink shell', 'Green fish', 'Golden bell']) {
      await page.getByRole('button', { name: new RegExp(`^${symName}`) }).click();
      await page.getByRole('button', { name: new RegExp(`${symName} in Set 2`) }).click();
      await page.getByRole('button', { name: /All six/ }).click();
    }
    await expect(page.getByRole('button', { name: 'Use these six' })).toBeVisible();
    await page.getByRole('button', { name: 'Use these six' }).click();
    await expect(page.getByText(/6 of 6 symbols/)).toBeVisible();

    await page.reload();
    await expect(page.locator('.scene-board canvas')).toBeVisible();
    const afterSix = SceneSnapshot.parse(JSON.parse(await page.evaluate(async (pid) => {
      const res = await fetch(`/projects/${pid}/scene`);
      return res.text();
    }, projectId))).scene;
    expect(afterSix.symbols?.length).toBe(6);
    const lanternAfter = afterSix.symbols!.find(s => s.id === 'lantern')!;
    expect(lanternAfter.variantId).toBe(firstLantern.variantId);
    expect(lanternAfter.shadow?.variantId).toBe(firstLantern.shadow?.variantId);
    for (const id of ['lantern', 'wheel', 'anchor', 'shell', 'fish', 'bell']) {
      expect(afterSix.grid.symbols).toContain(id);
    }
    expect(afterSix.grid.symbols[0]).toBe('lantern');
    expect(afterSix.grid.symbols[6]).toBe('lantern');
    expect(afterSix.grid.symbols[12]).toBe('lantern');
    expect(jobPickCalls).toBe(0);
  });
});

test('Slice 21a: delayed candidate artwork redraws set thumbnail and main canvas, and undo clears applied card for second pick', async ({ page }) => {
  let delayFiles = false;
  await page.route('**/projects/*/files/*', async route => {
    if (delayFiles) {
      await new Promise(resolve => setTimeout(resolve, 350));
    }
    await route.continue();
  });

  await withSymbolsPreview(page, false, { width: 1440, height: 900 }, async () => {
    const projectId = ProjectListSnapshot.parse(JSON.parse(await page.evaluate(async () => {
      const res = await fetch('/projects');
      return res.text();
    }))).find(p => p.name === 'Lantern Cove')?.projectId ?? '';
    expect(projectId).toBeTruthy();

    delayFiles = true;
    await page.getByRole('button', { name: 'Runtime reels', exact: true }).click();
    await page.getByRole('button', { name: 'Look at the three sets' }).click();

    // Wait for delayed candidate images to settle and verify Set 1 thumbnail + main canvas redraw
    await page.waitForTimeout(600);
    await assertCanvasNotUniform(page, '.sy-tile:nth-of-type(2) canvas');
    await assertCanvasNotUniform(page, '.scene-board canvas');

    // Apply Set 1, then Undo from chat card: card must clear (no stale second Undo)
    await page.getByRole('button', { name: 'Use Set 1' }).click();
    await expect(page.getByText('New symbols are in the scene')).toBeVisible();
    await page.getByRole('button', { name: 'Undo' }).first().click();
    await expect(page.getByText('New symbols are in the scene')).toHaveCount(0);

    // Second pick (Set 2) saves cleanly to scene
    await page.getByRole('button', { name: 'Look at the three sets' }).click();
    await page.getByRole('button', { name: /Set 2/ }).click();
    await page.getByRole('button', { name: 'Use Set 2' }).click();
    await expect(page.getByText(/Set 2 applied/)).toBeVisible();
    const afterSecond = SceneSnapshot.parse(JSON.parse(await page.evaluate(async (pid) => {
      const res = await fetch(`/projects/${pid}/scene`);
      return res.text();
    }, projectId))).scene;
    expect(afterSecond.symbols?.length).toBe(6);
  });
});
