import { expect, test, type Page } from '@playwright/test';
import { build } from 'vite';

const stage = (page: Page) => page.locator('.tour-stage');
const button = (page: Page, name: string) => stage(page).getByRole('button', { name, exact: true });
const card = (page: Page, name: string) => page.getByRole('region', { name: 'Tour' }).getByRole('button', { name });
const heading = (page: Page, name: string) => stage(page).getByRole('heading', { name, level: 1 });
const ask = (page: Page) => stage(page).getByRole('dialog', { name: 'Build scene from Concept 1?' });

let script: string;
let css: string;
/** What the app itself loads from `/assets/`, such as the worker that checks the grid. */
let assets: Map<string, string | Uint8Array>;
test.beforeAll(async () => {
  const bundle = await build({
    logLevel: 'error',
    build: { write: false, cssCodeSplit: false, assetsInlineLimit: Infinity,
      rolldownOptions: { input: 'tests/browser/tour-journey.tsx', output: { codeSplitting: false } } },
  });
  if (!('output' in bundle)) throw new Error('Expected one journey bundle');
  script = bundle.output.filter(file => file.type === 'chunk').map(file => file.code).join('\n');
  css = bundle.output.flatMap(file => file.type === 'asset' && file.fileName.endsWith('.css') ? [file.source] : []).join('\n');
  assets = new Map(bundle.output.flatMap(file => file.type === 'asset' ? [['/' + file.fileName, file.source] as const] : []));
  assets.set('/assets/scenaria-icon.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
});

/** Opens the journey on an empty page, then refuses and records everything it tries to reach but the app's own assets. */
async function open(page: Page, { step = 150, width = 1440, height = 900 } = {}) {
  const attempts: string[] = [];
  page.on('pageerror', error => attempts.push(error.message));
  page.on('websocket', socket => attempts.push('socket ' + socket.url()));
  await page.addInitScript(() => {
    const used: string[] = [];
    window.scenariaTestStorageUsed = used;
    for (const name of ['getItem', 'setItem', 'removeItem', 'clear', 'key'] as const) {
      Object.assign(Storage.prototype, { [name]() { used.push(name); return null; } });
    }
  });
  await page.setViewportSize({ width, height });
  await page.route('**/tour-journey-fixture*', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="en" data-theme="scenaria"><body></body></html>' }));
  await page.goto('/tour-journey-fixture?step=' + step);
  await page.route('**/*', route => {
    const asset = assets.get(new URL(route.request().url()).pathname);
    if (asset) return route.fulfill({ body: Buffer.from(asset), contentType: route.request().url().endsWith('.svg') ? 'image/svg+xml' : 'text/javascript' });
    attempts.push(route.request().method() + ' ' + route.request().url());
    return route.abort();
  });
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ type: 'module', content: script });
  await expect(heading(page, 'What scene should we build?')).toBeVisible();
  return attempts;
}

/** Every label and description on the page belongs to it, and nothing leads away. */
async function selfContained(page: Page) {
  expect(await page.evaluate(() => {
    const shown = document.querySelector('.tour-stage')!, wrong: string[] = [];
    for (const name of ['for', 'aria-labelledby', 'aria-describedby', 'aria-controls']) {
      for (const node of shown.querySelectorAll(`[${name}]`)) {
        for (const id of node.getAttribute(name)!.split(' ')) if (!shown.contains(document.getElementById(id))) wrong.push(`${name} ${id}`);
      }
    }
    const ids = [...document.querySelectorAll('[id]')].map(node => node.id);
    const groups = [...document.querySelectorAll('.real [name]')].map(node => node.getAttribute('name'));
    return [...wrong, ...ids.filter((id, i) => ids.indexOf(id) !== i),
      ...[...shown.querySelectorAll('[name]')].map(node => node.getAttribute('name')).filter(name => groups.includes(name)),
      ...[...shown.querySelectorAll('a')].map(link => 'link ' + link.href)];
  })).toEqual([]);
}

async function reviewed(page: Page) {
  await stage(page).getByLabel('Scene prompt').fill('A harbor at dusk with paper lanterns');
  await button(page, 'Generate concept').click();
  await expect(heading(page, 'Concept review')).toBeVisible();
}

test('the app’s pages go from a prompt to a scene in three layers without reaching anything', async ({ page }) => {
  const attempts = await open(page, { step: 400 });
  // The person's own pages are there, and hidden.
  await expect(page.locator('.real dialog')).toHaveCount(1);
  await expect(page.locator('.real')).toBeHidden();
  await selfContained(page);
  await stage(page).getByLabel('Scene prompt').fill('A harbor at dusk with paper lanterns');
  await button(page, 'Generate concept').click();
  await expect(heading(page, 'Concept generation')).toBeVisible();
  await expect(stage(page).getByText('Generating concept')).toBeVisible();
  await selfContained(page);

  await expect(heading(page, 'Concept review')).toBeVisible();
  await expect(stage(page).getByRole('img', { name: 'Concept 1' })).toBeVisible();
  await expect(stage(page).getByRole('region', { name: 'Chat' })).toContainText('A harbor at dusk with paper lanterns');
  await button(page, 'Exact grid').click();
  await expect(stage(page).getByRole('group', { name: 'Exact grid' }).locator('canvas')).toBeVisible();
  await button(page, 'Edit').click();
  for (const [name, value] of [['X', 380], ['Y', 180], ['Width', 840], ['Height', 500]] as const) {
    await stage(page).getByLabel(name, { exact: true }).fill(String(value));
  }
  await selfContained(page);
  await button(page, 'Build Scene').first().click();
  await expect(ask(page).getByRole('radio', { name: 'Combined' })).toBeChecked();
  for (const name of ['One pass', 'Step by step']) await expect(ask(page).getByRole('radio', { name })).toBeDisabled();
  await expect(ask(page).getByText('This sample was prepared with Combined only.')).toHaveCount(2);
  await selfContained(page);
  await button(page, 'Confirm build').click();

  await expect(heading(page, 'Building scene')).toBeVisible();
  await selfContained(page);
  for (const name of ['Edit plan', 'Try another way to split']) await expect(button(page, name)).toHaveCount(0);
  await button(page, 'Without the objects').click();
  await expect(stage(page).getByRole('img', { name: 'Asset preview' })).toBeVisible();
  await expect(button(page, 'Foreground')).toBeVisible();

  const layers = stage(page).locator('.workbench-layers .scene-layer > button:first-child');
  await expect(layers).toHaveCount(5);
  expect(await layers.evaluateAll(rows => rows.map(row => row.getAttribute('aria-label')))).toEqual(['Foreground', 'Reels', 'Frame', 'Runtime reels', 'Background']);
  await selfContained(page);
  expect(await page.evaluate(() => window.scenariaTestOpening())).toEqual({ x: 380, y: 180, width: 840, height: 500 });
  await button(page, 'Spin').click();
  await button(page, 'Foreground').click();
  await button(page, 'Hide').click();
  await expect(button(page, 'Show')).toBeVisible();
  await expect(stage(page).getByText('Couldn’t check whether the grid fits')).toHaveCount(0);
  expect(attempts).toEqual([]);
  expect(await page.evaluate(() => window.scenariaTestStorageUsed)).toEqual([]);
});

test('the sample’s confirmation holds only the workspace, by mouse', async ({ page }) => {
  const attempts = await open(page, { width: 1100, height: 720 });
  await reviewed(page);
  const start = button(page, 'Build Scene').first();
  await start.click();
  await expect(ask(page)).toBeVisible();
  expect(await ask(page).evaluate(node => node.contains(document.activeElement) && !node.matches(':modal'))).toBe(true);

  // The bar and the card keep working. The workspace is dimmed and out of reach.
  await button(page, 'Exit').click();
  await expect(stage(page).locator('output')).toHaveText('1');
  await expect(ask(page)).toBeVisible();
  const workspace = stage(page).locator('.workspace');
  await expect(workspace).toHaveAttribute('inert');
  expect(await workspace.evaluate(node => getComputedStyle(node, '::after').backgroundColor)).toBe('rgba(0, 0, 0, 0.6)');
  await expect(page.locator('[inert]:visible')).toHaveCount(1);

  // The tour's card fits beside it. Moved over it, the highlight, card and cursor are all in front.
  const [dialog, beside] = [await ask(page).boundingBox(), await page.locator('.tour-card').boundingBox()];
  expect(dialog!.x).toBeGreaterThanOrEqual(0);
  expect(dialog!.x + dialog!.width).toBeLessThanOrEqual(beside!.x);
  expect(await page.evaluate(({ x, y }) => ['.tour-ring', '.tour-card', '.tour-cursor'].map(name => {
    const node = document.querySelector<HTMLElement>(name)!, before = node.style.cssText;
    node.hidden = false;
    Object.assign(node.style, { left: x + 'px', top: y + 'px', width: '80px', height: '80px', pointerEvents: 'auto', transition: 'none' });
    const front = node.contains(document.elementFromPoint(x + 40, y + 40));
    node.style.cssText = before;
    return front;
  }), { x: dialog!.x + 40, y: dialog!.y + 40 })).toEqual([true, true, true]);

  await button(page, 'Cancel').click();
  await expect(ask(page)).toHaveCount(0);
  await expect(start).toBeFocused();
  await expect(workspace).not.toHaveAttribute('inert');
  expect(attempts).toEqual([]);
});

test('the sample’s confirmation works by keyboard, and a tour’s own actions leave focus in its card', async ({ page }) => {
  await open(page, { width: 1100, height: 720 });
  await reviewed(page);
  await page.evaluate(() => {
    window.scenariaTestSaid = [];
    addEventListener('keydown', event => { window.scenariaTestSaid.push(event.key); });
  });
  // The second Build Scene, in Chat, gets focus back when it was the one used.
  const start = button(page, 'Build Scene').last();
  await start.focus();
  await page.keyboard.press('Enter');
  await expect(ask(page)).toBeVisible();
  const dialogBox = (await ask(page).boundingBox())!;
  expect(dialogBox.x).toBeGreaterThanOrEqual(0);
  expect(dialogBox.y).toBeGreaterThanOrEqual(0);
  expect(dialogBox.x + dialogBox.width).toBeLessThanOrEqual(1100);
  expect(dialogBox.y + dialogBox.height).toBeLessThanOrEqual(720);
  expect(await ask(page).evaluate(node => node.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(ask(page)).toHaveCount(0);
  await expect(start).toBeFocused();
  // Nothing outside the confirmation heard that Escape.
  expect(await page.evaluate(() => window.scenariaTestSaid)).toEqual(['Enter']);

  await card(page, 'Ask first').focus();
  await page.keyboard.press('Enter');
  await expect(ask(page)).toBeVisible();
  await expect(card(page, 'Ask first')).toBeFocused();
  // Escape in the card is the tour's, so the confirmation stays.
  await page.keyboard.press('Escape');
  await expect(ask(page)).toBeVisible();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(ask(page)).toHaveCount(0);
  await expect(card(page, 'Take it back')).toBeFocused();
});

test('the sample’s confirmation is centered where there is room, as in a project', async ({ page }) => {
  await open(page);
  await reviewed(page);
  await button(page, 'Build Scene').first().click();
  const { x, y, width, height } = (await ask(page).boundingBox())!;
  expect(Math.abs(x + width / 2 - 720)).toBeLessThan(1);
  expect(Math.abs(y + height / 2 - 450)).toBeLessThan(1);
});

test('a variation, a canceled concept and a canceled build each end plainly', async ({ page }) => {
  const attempts = await open(page, { step: 400 });
  await stage(page).getByLabel('Scene prompt').fill('A harbor at dusk');
  await button(page, 'Generate concept').click();
  await button(page, 'Cancel job').click();
  await expect(stage(page).getByText('Cancelled', { exact: true })).toBeVisible();
  await button(page, 'Generate again').click();
  await expect(heading(page, 'Concept review')).toBeVisible();

  const chat = stage(page).getByRole('region', { name: 'Chat' });
  await stage(page).getByLabel('Variation request').fill('Make it stormy');
  await button(page, 'Send variation').click();
  await expect(chat).toContainText('This sample has no result ready for that request. Nothing changed.');
  await expect(stage(page).getByText('Failed', { exact: true })).toBeVisible();
  await expect(stage(page).getByLabel('Variation request')).toHaveValue('');

  await button(page, 'Build Scene').first().click();
  await button(page, 'Confirm build').click();
  await button(page, 'Pause').click();
  await expect(heading(page, 'Build paused')).toBeVisible();
  await button(page, 'Resume').click();
  await expect(heading(page, 'Building scene')).toBeVisible();
  await button(page, 'Cancel job').click();
  await expect(heading(page, 'Build cancelled')).toBeVisible();
  for (const name of ['Edit plan', 'Try another way to split', 'Cancel job']) await expect(button(page, name)).toHaveCount(0);
  expect(attempts).toEqual([]);
});
