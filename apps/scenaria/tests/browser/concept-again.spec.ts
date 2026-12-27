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
    if (!await newBtn.isVisible()) await page.getByRole('button', { name: /Chat/i }).click();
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
