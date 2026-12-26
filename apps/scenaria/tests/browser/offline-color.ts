import { expect, type Page } from '@playwright/test';

export async function submitOfflineColor(page: Page, prompt: string) {
  await page.getByLabel('Refinement prompt').fill(prompt);
  const generate = page.getByRole('button', { name: 'Generate variant', exact: true });
  const [receipt] = await Promise.all([
    page.waitForResponse(response => response.request().method() === 'POST' &&
      new URL(response.url()).pathname.endsWith('/refinements'), { timeout: 10_000 }),
    // The revision from the preceding edit can arrive after Saved and disable
    // generation during a pointer gesture. Activate only while enabled, in
    // the same browser task, then require evidence that the job was submitted.
    expect.poll(() => generate.evaluate(element => {
      if (!(element instanceof HTMLButtonElement) || element.matches(':disabled')) return false;
      element.click();
      return true;
    }), { message: 'Generate variant is enabled after the saved scene is synchronized' }).toBe(true),
  ]);
  expect(receipt.status(), 'Offline color refinement submission').toBe(201);
}
