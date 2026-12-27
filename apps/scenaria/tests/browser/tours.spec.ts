import { expect, test, type Page } from '@playwright/test';
import { build } from 'vite';

const bronze = 'Give the urn a weathered bronze finish';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const inspector = (page: Page) => page.getByRole('region', { name: 'Inspector', exact: true });

let script: string;
let css: string;
test.beforeAll(async () => {
  const bundle = await build({
    logLevel: 'error',
    build: { write: false, cssCodeSplit: false, assetsInlineLimit: Infinity,
      rolldownOptions: { input: 'tests/browser/tour-sample.tsx', output: { codeSplitting: false } } },
  });
  if (!('output' in bundle)) throw new Error('Expected one sample bundle');
  script = bundle.output.filter(file => file.type === 'chunk').map(file => file.code).join('\n');
  css = bundle.output.flatMap(file => file.type === 'asset' && file.fileName.endsWith('.css') ? [file.source] : []).join('\n');
});

// Mount the sample on an empty page, then block and record everything it tries to reach. The bar's
// Scenaria icon is part of the app, not of a project, so that one file is served.
async function open(page: Page, search = '') {
  const attempts: string[] = [];
  await page.addInitScript(() => {
    const used: string[] = [];
    window.scenariaTestStorageUsed = used;
    for (const name of ['getItem', 'setItem', 'removeItem', 'clear', 'key'] as const) {
      const original: unknown = Reflect.get(Storage.prototype, name);
      if (typeof original !== 'function') throw new Error('Expected a storage method');
      Object.assign(Storage.prototype, { [name](this: Storage, ...values: string[]) {
        used.push(name + ' ' + values.join(' '));
        const value: unknown = Reflect.apply(original, this, values);
        return value;
      } });
    }
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('**/tour-sample-fixture*', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="en" data-theme="scenaria"><body></body></html>' }));
  await page.goto('/tour-sample-fixture' + search);
  await page.route('**/*', route => {
    attempts.push(route.request().method() + ' ' + route.request().url());
    return route.abort();
  });
  await page.route('**/assets/scenaria-icon.svg', route => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' }));
  page.on('websocket', socket => attempts.push('socket ' + socket.url()));
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ type: 'module', content: script });
  await expect(button(page, 'Stone urn')).toBeVisible();
  return {
    attempts,
    storage: () => page.evaluate(() => ({ used: window.scenariaTestStorageUsed, kept: localStorage.length })),
  };
}
const status = (page: Page, text: string) => expect(page.locator('.workbench-bar').getByText(text, { exact: true })).toBeVisible();

test('the real editor redesigns the sample’s urn without reaching anything', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const { attempts, storage } = await open(page);
  const variant = page.getByLabel('Artwork variant');
  await button(page, 'Stone urn').click();
  await expect(variant).toHaveValue('urn-1');

  await page.getByLabel('Refinement prompt').fill(bronze);
  await expect(page.locator('.conversation-route')).toContainText('Will run: Structure Control');
  await button(page, 'Generate variant').click();
  await expect(page.getByRole('progressbar', { name: 'Job progress' })).toBeVisible();
  await expect(page.getByLabel('Refinement prompt')).toHaveValue('');
  await button(page, 'Compare candidate 1').click();
  await expect(page.getByRole('separator', { name: 'Compare scenes' })).toBeVisible();
  await expect(inspector(page).getByText('Structure Control', { exact: true })).toBeVisible();
  await button(page, 'Apply candidate').click();
  await expect(variant).toHaveValue('sample-job-1-result');
  await status(page, 'Saved');
  await button(page, 'Undo').click();
  await expect(variant).toHaveValue('urn-1');
  await status(page, 'Saved');
  await button(page, 'Redo').click();
  await expect(variant).toHaveValue('sample-job-1-result');
  await status(page, 'Saved');

  // A new sample keeps nothing from the last one.
  await button(page, 'Start again').click();
  await button(page, 'Stone urn').click();
  await expect(variant).toHaveValue('urn-1');
  await expect(button(page, 'Compare candidate 1')).toHaveCount(0);
  await expect(button(page, 'Undo')).toBeDisabled();

  expect(attempts).toEqual([]);
  expect(errors).toEqual([]);
  expect(await storage()).toEqual({ used: [], kept: 0 });
  // The guard itself works: a request from this page is recorded and refused.
  expect(await page.evaluate(() => fetch('/projects').then(() => 'reached', () => 'blocked'))).toBe('blocked');
  expect(attempts).toHaveLength(1);
});

test('a result the tour starts with opens and applies', async ({ page }) => {
  const { attempts } = await open(page, '?finished');
  await button(page, 'Stone urn').click();
  await button(page, 'Compare candidate 1').click();
  await expect(page.getByRole('separator', { name: 'Compare scenes' })).toBeVisible();
  await button(page, 'Apply candidate').click();
  await expect(page.getByLabel('Artwork variant')).toHaveValue('earlier-result');
  await status(page, 'Saved');
  expect(attempts).toEqual([]);
});

test('a drawing saved in the sample stays out of this browser and ends with the sample', async ({ page }) => {
  const { attempts, storage } = await open(page);
  const panel = inspector(page);
  await button(page, 'Stone urn').click();
  await page.getByLabel('Refinement prompt').fill('Give the urn a wider base');
  await button(page, 'Draw the change').click();
  await expect(button(page, 'Stretch')).toBeFocused();
  await panel.getByLabel(/^Width/).focus();
  await page.keyboard.press('ArrowRight');
  await expect(panel.getByText('1 change drawn. Takes about 20 seconds.')).toBeVisible();
  await panel.getByRole('button', { name: 'Save for later', exact: true }).click();
  await expect(page.locator('.shape-pad')).toHaveCount(0);
  await button(page, 'Continue saved drawing').click();
  await expect(panel.getByText('1 change drawn. Takes about 20 seconds.')).toBeVisible();

  await button(page, 'Start again').click();
  await button(page, 'Stone urn').click();
  await expect(page.getByLabel('Refinement prompt')).toBeVisible();
  await expect(button(page, 'Continue saved drawing')).toHaveCount(0);
  expect(await storage()).toEqual({ used: [], kept: 0 });
  expect(attempts).toEqual([]);
});
