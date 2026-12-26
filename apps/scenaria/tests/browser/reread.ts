import type { Page } from '@playwright/test';

// Wait for the write receipt so follow-up clicks act on the saved revision.
export async function saveAndReread(page: Page, save: () => Promise<unknown>) {
  const write = page.waitForResponse(r => r.request().method() === 'POST' && r.ok()
    && /\/(scene\/commands|candidates\/apply)$/.test(r.url()));
  await Promise.all([write, save()]);
}
