import { expect, test, type Page } from '@playwright/test';
import { z } from 'zod';
import { journeyPreview } from '../journey-preview.ts';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const chat = (page: Page) => page.getByRole('region', { name: 'Chat' });

test.use({ viewport: { width: 1440, height: 900 }, actionTimeout: 30_000 });
test.setTimeout(150_000);
test.describe.configure({ mode: 'parallel' });

async function startConcept(page: Page, origin: string, prompt = 'A harbor at night. On the left, a diving bell.') {
  await page.goto(origin);
  await page.getByLabel('Username').fill('artist');
  await page.getByLabel('Password').fill('test');
  await button(page, 'Sign in').click();
  await page.getByLabel('Scene prompt').fill(prompt);
  await button(page, 'Generate concept').click();
  await expect(button(page, 'Build Scene').first()).toBeVisible({ timeout: 60_000 });
}

test('creates a new project from the concept page and retries with the same requestId', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  try {
    await startConcept(page, stack.origin);
    const oldUrl = page.url();
    const newBtn = button(page, 'New project from this concept');
    await expect(newBtn).toBeVisible();

    let attempts = 0;
    const requestIds: string[] = [];
    await page.route('**/concepts/project', async route => {
      attempts++;
      const body = z.object({ requestId: z.string() }).parse(route.request().postDataJSON());
      requestIds.push(body.requestId);
      if (attempts === 1) {
        await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'Try again' }) });
        return;
      }
      await route.continue();
    });

    await newBtn.click();
    await expect(page.getByText('Could not create a new project. Try again.')).toBeVisible();
    expect(page.url()).toBe(oldUrl);

    await newBtn.click();
    await page.waitForURL(url => url.href !== oldUrl);
    expect(attempts).toBe(2);
    expect(requestIds[0]).toBe(requestIds[1]);

    await expect(button(page, 'Build Scene').first()).toBeVisible();
    await button(page, 'Build Scene').first().click();
    await expect(page.getByRole('radio', { name: 'Combined', exact: true })).toBeVisible();
  } finally {
    await stack.close();
  }
});

test('creates a new project from a finished scene and works on mobile', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  try {
    await startConcept(page, stack.origin);
    await button(page, 'Build Scene').first().click();
    await page.getByRole('radio', { name: 'Combined', exact: true }).check();
    await button(page, 'Confirm build').click();
    await expect(chat(page)).toContainText('Scene ready for editing.', { timeout: 60_000 });

    const sceneUrl = page.url();
    await page.setViewportSize({ width: 390, height: 844 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);

    const newBtn = button(page, 'New project from this concept');
    const showChat = page.getByRole('button', { name: 'Show Chat', exact: true });
    await expect(newBtn.or(showChat)).toBeVisible();
    if (!await newBtn.isVisible()) await showChat.click();
    await expect(newBtn).toBeVisible();
    await newBtn.click();
    await page.waitForURL(url => url.href !== sceneUrl);

    const conceptOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(conceptOverflow).toBeLessThanOrEqual(0);
    await expect(button(page, 'Build Scene').first()).toBeVisible();
  } finally {
    await stack.close();
  }
});

test('shows server 400 refusal reason on both pages and deduplicates rapid second click after success', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  try {
    await startConcept(page, stack.origin);
    const oldUrl = page.url();
    const newBtn = button(page, 'New project from this concept');

    // 400 refusal on concept page shows the server reason, not "Job API returned 400".
    let fail400 = true;
    const requestIds: string[] = [];
    await page.route('**/concepts/project', async route => {
      const body = z.object({ requestId: z.string() }).parse(route.request().postDataJSON());
      requestIds.push(body.requestId);
      if (fail400) {
        await route.fulfill({
          status: 400, contentType: 'application/json',
          body: JSON.stringify({ message: 'A saved picture is missing or damaged.', error: 'Bad Request' }),
        });
        return;
      }
      await route.continue();
    });

    await newBtn.click();
    await expect(page.getByText('A saved picture is missing or damaged.')).toBeVisible();
    await expect(page.getByText(/Job API returned 400/)).toHaveCount(0);

    // Delayed navigation: sample disabled state inside page AFTER response received while navigation is held.
    fail400 = false;
    requestIds.length = 0;
    await page.route(/\/project\//, async route => {
      if (route.request().isNavigationRequest() && route.request().url() !== oldUrl) {
        await new Promise(resolve => setTimeout(resolve, 600));
      }
      await route.continue();
    });
    await page.evaluate(() => {
      sessionStorage.removeItem('__sampledConcept');
      const origFetch = window.fetch.bind(window);
      window.fetch = async (...args) => {
        const res = await origFetch(...args);
        if (typeof args[0] === 'string' && args[0].endsWith('/concepts/project') && res.status === 201) {
          setTimeout(() => {
            const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'New project from this concept');
            if (btn) {
              sessionStorage.setItem('__sampledConcept', JSON.stringify({ disabled: btn.disabled }));
              btn.click();
            }
          }, 50);
        }
        return res;
      };
    });
    await newBtn.click();
    await page.waitForURL(url => url.href !== oldUrl);
    await page.unroute(/\/project\//);
    expect(JSON.parse(await page.evaluate(() => sessionStorage.getItem('__sampledConcept') ?? 'null'))).toEqual({ disabled: true });
    expect(requestIds).toHaveLength(1);

    // Build scene and verify 400 refusal reason, 14px inset, recovery, delayed navigation + Background select, and Stay after unsaved changes.
    await button(page, 'Build Scene').first().click();
    await page.getByRole('radio', { name: 'Combined', exact: true }).check();
    await button(page, 'Confirm build').click();
    await expect(chat(page)).toContainText('Scene ready for editing.', { timeout: 60_000 });

    const sceneBtn = button(page, 'New project from this concept');
    const [infoBox, btnBox] = await Promise.all([
      page.locator('.conversation-project .project-info > strong').boundingBox(),
      sceneBtn.boundingBox(),
    ]);
    expect(infoBox && btnBox && Math.abs(btnBox.x - infoBox.x) <= 1).toBe(true);

    fail400 = true;
    await sceneBtn.click();
    await expect(page.getByText('A saved picture is missing or damaged.')).toBeVisible();
    await expect(page.getByText(/Job API returned 400/)).toHaveCount(0);
    await expect(sceneBtn).toBeEnabled();

    fail400 = false;
    requestIds.length = 0;
    const sceneUrl = page.url();
    // Hold POST response; hide Background while POST is in flight and hold autosave so dirty becomes true before navigation.
    let releasePost!: () => void;
    const postHeld = new Promise<void>(resolve => { releasePost = resolve; });
    let holdNextPost = true;
    await page.unroute('**/concepts/project');
    await page.route('**/concepts/project', async route => {
      const body = z.object({ requestId: z.string() }).parse(route.request().postDataJSON());
      requestIds.push(body.requestId);
      if (holdNextPost) {
        holdNextPost = false;
        await postHeld;
      }
      await route.continue();
    });
    let releaseSave!: () => void;
    const saveHeld = new Promise<void>(resolve => { releaseSave = resolve; });
    await page.route('**/scene/commands', async route => {
      await saveHeld;
      await route.continue();
    });

    await sceneBtn.click();
    await expect.poll(() => requestIds.length).toBe(1);
    await page.locator('.workbench-layers button', { hasText: 'Background' }).click();
    await button(page, 'Hide').click();
    releasePost();

    await expect(page.getByText('Save or discard your scene changes, then choose New project from this concept again to open it.')).toBeVisible();
    await expect(sceneBtn).toBeDisabled();
    releaseSave();
    await page.unroute('**/scene/commands');
    await expect(sceneBtn).toBeEnabled();

    // Retry with same requestId, hold navigation, click Foreground then Background (asserting each transition), and verify disabled state.
    await page.route(/\/project\//, async route => {
      if (route.request().isNavigationRequest() && route.request().url() !== sceneUrl) {
        await new Promise(resolve => setTimeout(resolve, 600));
      }
      await route.continue();
    });
    await page.evaluate(() => {
      sessionStorage.removeItem('__sampledScene');
      const origFetch = window.fetch.bind(window);
      window.fetch = async (...args) => {
        const res = await origFetch(...args);
        if (typeof args[0] === 'string' && args[0].endsWith('/concepts/project') && res.status === 201) {
          setTimeout(() => {
            const layers = [...document.querySelectorAll<HTMLButtonElement>('.workbench-layers button')];
            const foreground = layers.find(b => b.textContent?.startsWith('Foreground'));
            const bg = layers.find(b => b.textContent?.startsWith('Background'));
            if (!foreground || !bg) throw new Error('Expected Foreground and Background layer buttons');
            foreground.click();
            setTimeout(() => {
              const btnAfterFg = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'New project from this concept');
              const fgSelected = foreground.getAttribute('aria-pressed');
              const bgAfterFg = bg.getAttribute('aria-pressed');
              const disabledAfterFg = btnAfterFg?.disabled;
              bg.click();
              setTimeout(() => {
                const btnAfterBg = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'New project from this concept');
                if (btnAfterBg) {
                  sessionStorage.setItem('__sampledScene', JSON.stringify({
                    fgSelected,
                    bgAfterFg,
                    disabledAfterFg,
                    bgSelected: bg.getAttribute('aria-pressed'),
                    fgAfterBg: foreground.getAttribute('aria-pressed'),
                    disabledAfterBg: btnAfterBg.disabled,
                  }));
                  btnAfterBg.click();
                }
              }, 50);
            }, 50);
          }, 50);
        }
        return res;
      };
    });
    await sceneBtn.click();
    await page.waitForURL(url => url.href !== sceneUrl);
    await page.unroute(/\/project\//);
    expect(JSON.parse(await page.evaluate(() => sessionStorage.getItem('__sampledScene') ?? 'null'))).toEqual({
      fgSelected: 'true',
      bgAfterFg: 'false',
      disabledAfterFg: true,
      bgSelected: 'true',
      fgAfterBg: 'false',
      disabledAfterBg: true,
    });
    expect(new Set(requestIds).size).toBe(1);
    expect(requestIds).toHaveLength(2);
  } finally {
    await stack.close();
  }
});

test('hides New project from this concept when splitting is off', async ({ page }) => {
  const stack = await journeyPreview(0);
  try {
    await startConcept(page, stack.origin);
    await expect(button(page, 'New project from this concept')).toHaveCount(0);

    await button(page, 'Build Scene').first().click();
    await button(page, 'Confirm build').click();
    await expect(chat(page)).toContainText('Scene ready for editing.', { timeout: 60_000 });
    await expect(button(page, 'New project from this concept')).toHaveCount(0);
  } finally {
    await stack.close();
  }
});
