import { expect, test, type Page } from '@playwright/test';
import { build } from 'vite';

let script: string;
let styles: string;

test.beforeAll(async () => {
  // Bundle the callback fixture in memory so it never ships in the preview.
  const bundle = await build({
    logLevel: 'error',
    build: { write: false, cssCodeSplit: false, assetsInlineLimit: Infinity, rolldownOptions: { input: 'tests/browser/production-callbacks.tsx' } },
  });
  if (!('output' in bundle)) throw new Error('Expected one browser bundle');
  script = bundle.output.filter(file => file.type === 'chunk').map(file => file.code).join('\n');
  styles = bundle.output.flatMap(file => file.type === 'asset' && file.fileName.endsWith('.css') ? [file.source] : []).join('\n');
});

test.beforeEach(async ({ page }) => {
  await page.setContent('<!doctype html><html lang="en" data-theme="scenaria"><body></body></html>');
  await page.addStyleTag({ content: styles });
  await page.addScriptTag({ type: 'module', content: script });
});

function button(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true });
}

test('a rejected prompt keeps its original target on retry and apply', async ({ page }) => {
  await page.getByLabel('Variant prompt').fill('Blue glass');
  await button(page, 'Generate variant').click();
  await button(page, 'Right lantern').click();
  await button(page, 'Reject request').click();
  await expect(page.getByRole('alert')).toContainText('Left lantern');
  await expect(button(page, 'Remove Left lantern target')).toBeVisible();
  await expect(button(page, 'Right lantern')).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'Generate variant').click();
  const log = page.locator('pre');
  const submitted = 'prompt left left-1 Blue glass\n'.repeat(2);
  expect(await log.textContent()).toBe(submitted);
  await button(page, 'Finish request').click();
  await button(page, 'Apply variant').click();
  expect(await log.textContent()).toBe(submitted + 'apply left replacement\n');
});

for (const action of ['Refine cutout', 'Compare concept']) {
  test(`opening ${action} for another lantern dismisses a failed retry`, async ({ page }) => {
    await button(page, 'Retry').click();
    await button(page, 'Right lantern').click();
    await button(page, 'Reject request').click();
    await expect(page.getByRole('alert')).toContainText('Left lantern');
    await button(page, action).click();
    await expect(button(page, 'Cancel')).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
}

test('pending correction locks the submitted marks but leaves cancellation available', async ({ page }) => {
  await button(page, 'Refine cutout').click();
  const canvas = page.locator('.workspace-canvas canvas');
  await canvas.click();
  await button(page, 'Apply cutout').click();
  await canvas.click();
  await expect(button(page, 'Apply cutout')).toBeDisabled();
  await expect(page.getByText('1 mark', { exact: true })).toBeVisible();
  await expect(button(page, 'Clear')).toBeDisabled();
  await page.keyboard.press('Control+z');
  await expect(page.getByText('1 mark', { exact: true })).toBeVisible();
  await button(page, 'Cancel').click();
  await button(page, 'Finish request').click();
  await button(page, 'Refine cutout').click();
  await canvas.click();
  await button(page, 'Apply cutout').click();
  await button(page, 'Finish request').click();
  await expect(button(page, 'Replacement')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.locator('pre').textContent()).toBe('refine left left-1 1\n'.repeat(2) + 'apply left replacement\n');
});
