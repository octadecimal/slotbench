import { expect, test, type Page } from '@playwright/test';
import { journeyPreview } from '../journey-preview.ts';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const field = (page: Page, name: string) => page.getByRole('spinbutton', { name, exact: true });

test('another tab signing out with unsaved concept edits asks before losing the draft', async ({ page, context }) => {
  const stack = await journeyPreview(0);
  const tab = await context.newPage();
  try {
    await page.goto(stack.origin);
    await page.getByLabel('Username').fill('artist');
    await page.getByLabel('Password').fill('test');
    await button(page, 'Sign in').click();
    await page.getByLabel('Scene prompt').fill('A lantern harbor at dusk');
    await button(page, 'Generate concept').click();

    await button(page, 'Edit').waitFor({ state: 'visible' });
    await button(page, 'Edit').click();
    const columns = field(page, 'Columns');
    await columns.fill('7');
    await columns.press('Enter');
    await expect(columns).toHaveValue('7');

    await tab.goto(stack.origin);
    await expect(button(tab, 'Sign out')).toBeVisible();

    let beforeUnloadCount = 0;
    const dialogSeen = new Promise<string>(resolve => {
      page.on('dialog', async dialog => {
        if (dialog.type() === 'beforeunload') beforeUnloadCount++;
        await dialog.dismiss();
        resolve(dialog.type());
      });
    });

    await button(tab, 'Sign out').click();
    await expect(button(tab, 'Sign in')).toBeVisible();
    expect(await dialogSeen).toBe('beforeunload');
    expect(beforeUnloadCount).toBe(1);
    expect(new URL(page.url()).pathname).toMatch(/^\/project\//);
  } finally {
    if (!tab.isClosed()) await tab.close();
    await page.close();
    await stack.close();
  }
});
