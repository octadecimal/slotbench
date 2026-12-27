import { expect, test, type Page, type Locator } from '@playwright/test';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { build } from 'vite';
import { writeFile } from 'node:fs/promises';
import { tightCrop } from '../workbench-fixture.ts';
import { workbenchThumbnail } from '../workbench-thumbnails.ts';
import { workbenchReads } from '../workbench-reads.ts';

const reads = workbenchReads();

let script: string;
let css: string;
test.beforeAll(async () => {
  const bundle = await build({
    logLevel: 'error',
    build: { write: false, cssCodeSplit: false, assetsInlineLimit: Infinity, rolldownOptions: { input: 'tests/browser/workbench-chat.tsx', output: { codeSplitting: false } } },
  });
  if (!('output' in bundle)) throw new Error('Expected one Workbench browser bundle');
  script = bundle.output.filter(file => file.type === 'chunk').map(file => file.code).join('\n');
  css = bundle.output.flatMap(file => file.type === 'asset' && file.fileName.endsWith('.css') ? [file.source] : []).join('\n');
});

async function open(page: Page, width = 1524, height = 840, fixtures = true, job = '') {
  await page.setViewportSize({ width, height });
  if (fixtures) await page.route('**/files/*', async route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1)!;
    const body = await workbenchThumbnail(id);
    return body ? route.fulfill({ contentType: 'image/png', body }) : route.fulfill({ status: 404 });
  });
  await page.route(url => url.pathname === reads.prefix ||
    url.pathname.startsWith(reads.prefix + '/') && !url.pathname.startsWith(reads.prefix + '/files/'), route => {
    const result = route.request().method() === 'GET' && reads.get(new URL(route.request().url()).pathname);
    return result ? route.fulfill({ json: result }) : route.fulfill({ status: 404 });
  });
  // Keep only the test adapter, without mounting the normal application.
  await page.route('**/workbench-chat-fixture*', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="en" data-theme="scenaria"><body></body></html>' }));
  await page.goto('/workbench-chat-fixture' + (job ? '?job=' + job : ''));
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ type: 'module', content: script });
}

test('selecting a saved comparison keeps a lower layer visible when the list contracts', async ({ page }) => {
  await open(page);
  const inspector = page.getByRole('region', { name: 'Inspector', exact: true });
  const layers = inspector.locator('.workbench-layers');
  const urn = layers.getByRole('button', { name: 'Stone urn', exact: true });
  await expect(urn).toHaveAttribute('aria-pressed', 'false');
  await urn.press('Enter');
  await expect(urn).toHaveAttribute('aria-pressed', 'true');
  await expect(urn).toBeInViewport({ ratio: 1 });
  await expect(urn).toBeFocused();
  await expect(inspector.locator('.workbench-scroll')).toHaveJSProperty('scrollTop', 0);
});

test('Find opens saved methods, then finds older prompts after retrying history', async ({ page }) => {
  await open(page);
  await expect(page.getByRole('button', { name: '2 need attention' })).toBeVisible();
  await page.keyboard.press('/');
  const find = page.getByRole('searchbox', { name: 'Find in Chat' });
  await expect(find).toBeFocused();
  await find.fill('oxblood');
  const results = page.getByRole('region', { name: 'Find results' });
  await results.getByRole('button', { name: /oxblood/ }).click();
  const group = page.getByRole('region', { name: 'Local comparison 1', exact: true });
  await expect(group.getByRole('button', { name: 'Compare Structure Control' })).not.toHaveAccessibleDescription(/Tight crop/);
  await expect(group.getByRole('button', { name: 'Compare Structure Control' })).toBeVisible();
  await expect(group.locator('img[alt="Structure Control"]')).toBeVisible();
  await expect(group.getByRole('button', { name: 'Compare Kontext' })).toHaveAccessibleDescription(
    'Tight crop. Inspect the shadow and glow at the edges.');
  await find.fill('moodier');
  await expect(results.getByText('No loaded matches')).toBeVisible();
  await page.getByRole('button', { name: 'Interrupt history' }).click();
  await find.focus();
  await results.getByRole('button', { name: 'Earlier messages' }).click();
  await expect(results.getByRole('alert')).toContainText('Could not load');
  await expect(results.getByRole('alert')).toHaveCSS('color', 'rgb(235, 226, 218)');
  await expect(results.getByRole('alert')).toHaveCSS('font-size', '13px');
  await results.getByRole('button', { name: 'Earlier messages' }).click();
  await results.getByRole('button', { name: /moodier/ }).click();
  await expect(page.getByRole('button', { name: /Make the sky moodier/ })).toBeFocused();
  await expect(page.getByRole('button', { name: '2 need attention' })).toBeVisible();
  await page.getByRole('button', { name: 'Issues', exact: true }).click();
  await expect(page.getByText(/tassel/i).first()).toBeVisible();
  await expect(page.getByText(/lettering/i).first()).toBeVisible();
});

test('reconnect bridges the gap and a narrow pane keeps its composer draft', async ({ page }) => {
  await open(page, 700, 720);
  const openChat = page.getByRole('button', { name: 'Open Chat', exact: true });
  if (await openChat.isVisible()) await openChat.click();
  await page.getByRole('searchbox', { name: 'Find in Chat' }).fill('oxblood');
  await page.getByRole('region', { name: 'Find results' }).getByRole('button', { name: /oxblood/ }).click();
  const prompt = page.getByLabel('Refinement prompt');
  await prompt.fill('Keep this draft');
  await page.getByRole('button', { name: 'Collapse Chat' }).click();
  await expect(openChat).toBeFocused();
  await openChat.click();
  await expect(prompt).toHaveValue('Keep this draft');
  // Reconnect from the narrow view without using a toolbar that may be overflowed.
  await page.setViewportSize({ width: 1524, height: 840 });
  await page.getByRole('button', { name: 'Reconnect with 55 updates' }).click();
  await page.getByRole('searchbox', { name: 'Find in Chat' }).fill('Reconnected update 1');
  await expect(page.getByRole('region', { name: 'Find results' }).getByRole('button',
    { name: 'Reconnected update 1', exact: true })).toBeVisible();
});

test('comparison thumbnails bound requests and release work when Chat closes', async ({ page }) => {
  const requests = new Set<string>();
  let inFlight = 0;
  let peak = 0;
  let cancelled = 0;
  const release = Promise.withResolvers<void>();
  await page.route('**/files/*', async route => {
    const url = route.request().url();
    requests.add(url);
    inFlight++;
    peak = Math.max(peak, inFlight);
    await release.promise;
    await route.abort().catch(() => {});
    inFlight--;
  });
  page.on('requestfailed', request => {
    if (requests.has(request.url()) && request.failure()?.errorText === 'net::ERR_ABORTED') cancelled++;
  });
  try {
    await open(page, 1524, 840, false);
    await expect.poll(() => requests.size).toBe(2);
    await page.getByRole('button', { name: 'Collapse Chat' }).click();
    await expect.poll(() => cancelled).toBe(2);
    expect(peak).toBe(2);
  } finally {
    release.resolve();
  }
});

test('Find anchors the expanded heading below the scroller edge and uses opaque phase and dashed fold styling', async ({ page }) => {
  for (const width of [1524, 1000, 700]) {
    await open(page, width);
    await page.getByRole('searchbox', { name: 'Find in Chat' }).fill('oxblood');
    await page.getByRole('region', { name: 'Find results' }).getByRole('button', { name: /oxblood/ }).click();
    const heading = page.getByRole('button', { name: /Left lantern.*Local comparison #1/ });
    await expect(heading).toBeFocused();
    await expect.poll(async () => (await heading.boundingBox())!.y - (await page.locator('.conversation-timeline').locator('..').boundingBox())!.y).toBeGreaterThanOrEqual(30);
    await expect(page.locator('.workbench')).toHaveCSS('background-color', 'rgb(29, 26, 25)');
    await expect(page.locator('.conversation-phase-heading').last()).toHaveCSS('background-color', 'rgb(42, 38, 36)');
    await expect(page.locator('.conversation-fold').last()).toHaveCSS('border-top-style', 'dashed');
  }
});

test('earlier request keeps keyboard focus while pending and moves it after the last page', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Hold history' }).click();
  const earlier = page.getByRole('button', { name: 'Earlier messages' });
  await earlier.focus();
  await earlier.press('Enter');
  await expect(earlier).toHaveAttribute('aria-disabled', 'true');
  await expect(earlier).toBeFocused();
  await page.getByRole('button', { name: 'Release history' }).dispatchEvent('click');
  await expect(page.getByRole('searchbox', { name: 'Find in Chat' })).toBeFocused();
});

for (const [state, action] of [['interrupted', 'Retry anyway'], ['paused', 'Resume'], ['running', 'Cancel job'],
  ['failed', 'No usable image returned'], ['cancelled', 'Stopped without a result']] as const) {
  test('saved ' + state + ' comparison remains discoverable without selecting a prop', async ({ page }) => {
    await open(page, 1524, 840, true, state);
    const group = page.getByRole('region', { name: 'Local comparison 4', exact: true });
    const recovery = action.endsWith('result') || state === 'failed'
      ? group.getByText(new RegExp(action)) : group.getByRole('button', { name: action });
    await expect(recovery).toHaveCount(1);
    await expect(recovery).toBeVisible();
    if (state === 'interrupted') {
      const divider = page.getByRole('separator', { name: 'Resize Chat' });
      await divider.focus();
      await page.keyboard.press('Home');
      await expect(divider).toHaveAttribute('aria-valuenow', '260');
      const dismiss = group.getByRole('button', { name: 'Dismiss' });
      expect(await dismiss.evaluate(node => node.scrollWidth <= node.clientWidth + 2)).toBe(true);
      const cardRect = (await group.boundingBox())!;
      const dismissRect = (await dismiss.boundingBox())!;
      expect(dismissRect.x + dismissRect.width).toBeLessThanOrEqual(cardRect.x + cardRect.width + 1);
    }
  });
}

test('expanding the last card and collapsing a sticky phase keep the interaction in view', async ({ page }) => {
  await open(page);
  const scroller = page.locator('.conversation-timeline').locator('..');
  const sign = page.getByRole('button', { name: /Title sign.*Local comparison #4/ });
  await sign.scrollIntoViewIfNeeded();
  await sign.click();
  await expect(sign).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(async () => (await sign.boundingBox())!.y >= (await scroller.boundingBox())!.y).toBe(true);
  await page.getByRole('button', { name: 'Earlier messages' }).click();
  const build = page.getByRole('button', { name: /^Build .*entries$/ }).first();
  await build.scrollIntoViewIfNeeded();
  const before = (await build.boundingBox())!.y;
  await build.click();
  await expect(build).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(async () => Math.abs((await build.boundingBox())!.y - before)).toBeLessThanOrEqual(2);
});

test('an incoming comparison opens without transferring the old phase collapse', async ({ page }) => {
  await open(page);
  const last = page.getByRole('button', { name: /^Redesign .*entries$/ }).last();
  await last.click();
  const collapsed = page.getByRole('button', { name: /^Redesign .*entries$/ }).and(page.locator('[aria-expanded=false]'));
  await expect(collapsed).toHaveCount(1);
  await page.getByRole('button', { name: 'Append a comparison' }).dispatchEvent('click');
  const incoming = page.getByRole('region', { name: 'Local comparison 5', exact: true });
  await expect(incoming.getByText('Incoming comparison prompt')).toBeVisible();
  await expect(incoming.getByRole('button', { name: /Local comparison #5/ })).toHaveAttribute('aria-expanded', 'true');
  await expect(collapsed).toHaveCount(1);
});

test('a failed thumbnail has a fallback and access loss clears the active Chat', async ({ page }) => {
  await page.route('**/files/*', route => route.fulfill({ status: 500 }));
  await open(page, 1524, 840, false);
  await expect(page.getByRole('img', { name: /Kontext unavailable/ }).first()).toBeVisible();
  await page.unroute('**/files/*');
  await page.route('**/files/*', route => route.fulfill({ status: 403 }));
  await page.reload();
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ type: 'module', content: script });
  await expect(page.getByText('Account changed · paused')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Chat', exact: true })).toHaveCount(0);
});

test('phase split keeps both refinements unique through collapse and paging', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Queue two refinements' }).dispatchEvent('click');
  const first = page.getByText('First ordinary refinement', { exact: true });
  const second = page.getByText('Second ordinary refinement', { exact: true });
  await expect(first).toBeVisible();
  await expect(second).toBeVisible();
  await page.getByRole('button', { name: 'Finish two refinements' }).dispatchEvent('click');
  const phase = page.getByRole('button', { name: /^Redesign 1 entries$/ }).last();
  await phase.click();
  await expect(first).toBeVisible();
  await expect(second).toBeHidden();
  await phase.click();
  await page.getByRole('button', { name: 'Earlier messages' }).click();
  await expect(first).toHaveCount(1);
  await expect(second).toHaveCount(1);
  await expect(first).toBeVisible();
  await expect(second).toBeVisible();
});

test('layout growth retains follow intent but scrolling away preserves the reading position', async ({ page }) => {
  await open(page);
  const scroll = page.locator('.conversation-timeline').locator('..');
  const gap = () => scroll.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight);
  await expect.poll(gap).toBeLessThan(24);
  await page.getByRole('button', { name: 'Stone urn', exact: true }).click();
  await page.getByRole('button', { name: 'Queue two refinements' }).dispatchEvent('click');
  await expect(page.getByText('Second ordinary refinement', { exact: true })).toBeInViewport();
  await expect.poll(gap).toBeLessThan(24);
  await scroll.hover();
  await page.mouse.wheel(0, -350);
  await expect.poll(gap).toBeGreaterThan(100);
  const position = await scroll.evaluate(node => node.scrollTop);
  await page.getByRole('button', { name: 'Reconnect with 55 updates' }).dispatchEvent('click');
  await expect(page.getByText(/loaded entries · 4 comparisons/)).toHaveText(/10[0-9] loaded entries/);
  await expect.poll(() => scroll.evaluate(node => node.scrollTop)).toBe(position);
});


test('a background arrival leaves an explicitly expanded comparison heading in place', async ({ page }) => {
  await page.route('**/projects/demo/refinements/*', route => route.fulfill({ status: 404 }));
  await page.route('**/projects/demo', route => route.fulfill({ json: { projectId: 'demo', sceneId: 'garden', name: 'Harbor dusk' } }));
  await open(page);
  const scroll = page.locator('.conversation-timeline').locator('..');
  await expect.poll(() => scroll.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)).toBeLessThan(24);
  const heading = page.getByRole('button', { name: /Right lantern.*Local comparison #3/ });
  await heading.click();
  await expect(heading).toHaveAttribute('aria-expanded', 'true');
  const top = (await heading.boundingBox())!.y;
  await page.getByRole('button', { name: 'Append background issue' }).dispatchEvent('click');
  await expect(page.getByText(/Background worker found/)).toHaveCount(1);
  await expect.poll(async () => Math.abs((await heading.boundingBox())!.y - top)).toBeLessThanOrEqual(2);
});

test('revealing the newest Find result still follows the next arrival', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Queue two refinements' }).dispatchEvent('click');
  await page.getByRole('searchbox', { name: 'Find in Chat' }).fill('Second ordinary refinement');
  await page.getByRole('region', { name: 'Find results' }).getByRole('button', { name: 'Second ordinary refinement' }).click();
  await expect(page.getByRole('button', { name: /You Second ordinary refinement/ })).toBeFocused();
  const scroll = page.locator('.conversation-timeline').locator('..');
  const gap = () => scroll.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight);
  await expect.poll(gap).toBeLessThan(24);
  await page.getByRole('button', { name: 'Append background issue' }).dispatchEvent('click');
  await expect(page.getByText(/Background worker found/)).toBeInViewport();
  await expect.poll(gap).toBeLessThan(24);
});

test('cross-pane links focus the exact saved comparison on a narrow workbench', async ({ page }) => {
  await open(page, 700, 840);
  const find = page.getByRole('searchbox', { name: 'Find in Chat' });
  await find.fill('oxblood');
  await page.getByRole('region', { name: 'Find results' }).getByRole('button', { name: /oxblood/ }).press('Enter');
  const group = page.getByRole('region', { name: 'Local comparison 1', exact: true });
  await group.getByRole('button', { name: 'Method details', exact: true }).press('Enter');
  const inspector = page.getByRole('region', { name: 'Inspector', exact: true });
  await expect(inspector.getByRole('button', { name: 'Method details', exact: true })).toBeFocused();
  await expect(inspector.getByText('flux-kontext · v1', { exact: true })).toBeVisible();
  await inspector.getByRole('button', { name: 'Show in Chat', exact: true }).press('Enter');
  await expect(group.getByRole('button', { name: /Left lantern.*Local comparison #1/ })).toBeFocused();
  await expect(group.getByRole('button', { name: 'Compare Kontext' })).toBeEnabled();
  await expect(inspector).toBeHidden();
});

test('a saved comparison for a missing layer explains why method details are unavailable', async ({ page }) => {
  await open(page, 700, 840, true, 'missing-layer');
  const find = page.getByRole('searchbox', { name: 'Find in Chat' });
  await find.fill('oxblood');
  await page.getByRole('region', { name: 'Find results' }).getByRole('button', { name: /oxblood/ }).press('Enter');
  await expect(page.getByRole('alert')).toHaveText('This saved comparison or method is no longer available.');
  await find.press('Escape');
  const group = page.getByRole('region', { name: 'Local comparison 1', exact: true });
  await group.getByRole('button', { name: /Saved prop.*Local comparison #1/ }).press('Enter');
  await group.getByRole('button', { name: 'Method details', exact: true }).press('Enter');
  await expect(page.getByRole('alert')).toHaveText('This saved comparison or method is no longer available.');
  await expect(page.getByRole('region', { name: 'Inspector', exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Keep original', exact: true })).toHaveCount(0);
});

test('details for another comparison leave the active review and layer in place', async ({ page }) => {
  await open(page, 1000, 840);
  const find = page.getByRole('searchbox', { name: 'Find in Chat' });
  const inspector = page.getByRole('region', { name: 'Inspector', exact: true });
  const jump = async (query: string) => {
    await find.fill(query);
    await page.getByRole('region', { name: 'Find results' }).getByRole('button', { name: new RegExp(query) }).press('Enter');
  };
  await jump('oxblood');
  await page.getByRole('region', { name: 'Local comparison 1', exact: true })
    .getByRole('button', { name: 'Compare Kontext' }).click();
  await expect(page.getByRole('button', { name: 'Apply Kontext' })).toHaveAccessibleDescription(tightCrop);
  await jump('lacquered');
  const sign = page.getByRole('region', { name: 'Local comparison 4', exact: true });
  await sign.getByRole('button', { name: 'Method details', exact: true }).press('Enter');
  const details = inspector.getByRole('region', { name: 'Saved comparison details', exact: true });
  await expect(details.getByText('comparison-4-flux-kontext', { exact: true })).toBeVisible();
  await expect(inspector.getByRole('button', { name: 'Left lantern', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Apply Kontext' })).toHaveAccessibleDescription(tightCrop);
  await details.getByRole('button', { name: 'Show in Chat' }).press('Enter');
  await expect(sign.getByRole('button', { name: /Title sign.*Local comparison #4/ })).toBeFocused();
  await expect(page.getByText('Previewing Kontext on Left lantern · not applied', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Keep original', exact: true }).click();
  await page.getByRole('button', { name: 'Open Inspector', exact: true }).click();
  await expect(inspector.getByRole('region', { name: 'Saved comparison details' })).toHaveCount(0);
});

for (const [width, height] of [[1524, 840], [700, 720]] as const) {
  test(`Inspector returns to the newly viewed method at ${width}px`, async ({ page }) => {
    await open(page, width, height);
    await page.getByRole('searchbox').fill('oxblood');
    await page.getByRole('region', { name: 'Find results' }).getByRole('button', { name: /oxblood/ }).click();
    const pair = page.getByRole('region', { name: 'Local comparison 1', exact: true });
    await pair.getByRole('button', { name: 'Compare Kontext', exact: true }).click();
    await pair.getByRole('button', { name: 'Method details', exact: true }).press('Enter');
    const inspector = page.getByRole('region', { name: 'Inspector', exact: true });
    await inspector.getByRole('button', { name: 'Compare Structure Control', exact: true }).press('Enter');
    await expect(inspector.getByRole('button', { name: 'Keep original', exact: true })).toBeFocused();
    await expect(inspector.getByRole('region', { name: 'Kontext', exact: true })).not.toHaveClass('viewed');
    await expect(inspector.getByRole('region', { name: 'Structure Control', exact: true })).toHaveClass('viewed');
    await inspector.getByRole('button', { name: 'Show in Chat' }).press('Enter');
    await expect(pair.getByRole('group', { name: 'Structure Control', exact: true })).toBeFocused();
  });
}

test('choosing another comparison gives it its own Inspector disclosure', async ({ page }) => {
  await open(page);
  await page.getByRole('searchbox').fill('oxblood');
  await page.getByRole('region', { name: 'Find results' }).getByRole('button', { name: /oxblood/ }).click();
  await page.getByRole('button', { name: 'Append a comparison' }).click();
  await page.getByRole('region', { name: 'Local comparison 1', exact: true })
    .getByRole('button', { name: 'Method details', exact: true }).click();
  const inspector = page.getByRole('region', { name: 'Inspector', exact: true });
  await inspector.getByLabel('Saved comparisons').selectOption('incoming-comparison');
  await expect(inspector.getByRole('region', { name: 'Saved comparison details' })).toHaveCount(0);
  const artwork = inspector.getByRole('region', { name: 'Saved redesign artwork' });
  await artwork.getByRole('button', { name: 'Method details', exact: true }).press('Enter');
  await expect(artwork.getByText('incoming-comparison-job', { exact: true })).toBeVisible();
});

test('blocked method and History reads keep the fixture session open', async ({ page }) => {
  await open(page);
  await page.getByRole('searchbox').fill('jade tassel');
  await page.getByRole('region', { name: 'Find results' }).getByRole('button', { name: /jade tassel/ }).click();
  const pair = page.getByRole('region', { name: 'Local comparison 3', exact: true });
  await expect(pair.getByText('Right lantern · flux-kontext v1', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await page.getByRole('button', { name: /Stone urn bronze finish/ }).click();
  await expect(page.getByText('View only', { exact: true })).toBeVisible();
  await expect(page.getByText('Account changed · paused')).toHaveCount(0);
});

test('the published demo serves the comparison journey and read-only recovery', async ({ page }) => {
  const server = fork('tests/workbench-preview.ts', ['0'], { execArgv: ['--import', 'tsx'] });
  const failures: string[] = [];
  page.on('response', response => {
    if (new URL(response.url()).pathname.startsWith(reads.prefix) && !response.ok()) {
      failures.push(response.request().method() + ' ' + response.url());
    }
  });
  try {
    const url: unknown = (await once(server, 'message'))[0];
    await page.setViewportSize({ width: 1524, height: 840 });
    if (typeof url !== 'string') throw new Error('Expected a preview URL');
    await page.goto(url);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const inspector = page.getByRole('region', { name: 'Inspector', exact: true });
    await inspector.getByRole('button', { name: 'Left lantern', exact: true }).click();
    const find = page.getByRole('searchbox');
    await find.fill('oxblood');
    await page.getByRole('region', { name: 'Find results' }).getByRole('button', { name: /oxblood/ }).click();
    const pair = page.getByRole('region', { name: 'Local comparison 1', exact: true });
    await pair.getByRole('button', { name: 'Compare Kontext' }).click();
    await expect(button('Apply Kontext')).toHaveAccessibleDescription(tightCrop);
    await pair.getByRole('button', { name: 'Method details' }).click();
    await inspector.getByRole('button', { name: 'Compare Structure Control' }).click();
    await expect(button('Apply Structure Control')).toBeVisible();
    await page.getByRole('slider', { name: 'Zoom' }).press('ArrowRight');
    await page.getByRole('slider', { name: 'Zoom' }).press('ArrowRight');
    const split = page.getByRole('separator', { name: 'Compare scenes' });
    await split.press('Home');
    for (let i = 0; i < 4; i++) await split.press('ArrowRight');
    await button('Hide Chat').click();
    await button('Hide Inspector').click();
    await button('Show Chat').click();
    await button('Show Inspector').click();
    await expect(split).toHaveAttribute('aria-valuenow', '20');
    await expect(page.getByRole('slider', { name: 'Zoom' })).toHaveValue('2');
    await inspector.getByRole('button', { name: 'Show in Chat' }).click();
    await expect(pair.getByRole('group', { name: 'Structure Control' })).toBeFocused();
    await button('Keep original').click();
    await button('Earlier messages').click();
    await expect(page.getByText('66 loaded entries · 4 comparisons')).toBeVisible();
    await button('Back to latest').click();
    await inspector.getByRole('button', { name: 'Right lantern', exact: true }).click();
    await expect(page.getByText('Right lantern · flux-kontext v1', { exact: true })).toBeVisible();
    await button('2 need attention').click();
    const blocked = page.locator('.conversation-attention li').filter({ hasText: 'Right lantern' });
    await blocked.getByRole('button', { name: 'Show method' }).click();
    await expect(page.getByText('Right lantern · flux-kontext v1', { exact: true })).toBeVisible();
    await button('History').click();
    await page.getByRole('button', { name: /Stone urn bronze finish/ }).click();
    await expect(page.getByText('View only', { exact: true })).toBeVisible();
    await expect(page.getByText('Account changed · paused')).toHaveCount(0);
    expect(failures).toEqual([]);
  } finally {
    await page.close();
    if (server.connected) {
      const exited = once(server, 'exit');
      server.disconnect();
      await exited;
    }
  }
});

test('deferred review focus does not interrupt a Find shortcut', async ({ page }) => {
  await open(page, 700, 720);
  const find = page.getByRole('searchbox', { name: 'Find in Chat' });
  await find.fill('oxblood');
  await page.getByRole('region', { name: 'Find results' }).getByRole('button', { name: /oxblood/ }).press('Enter');
  await page.getByRole('region', { name: 'Local comparison 1', exact: true })
    .getByRole('button', { name: 'Compare Kontext' }).click();
  const keep = page.getByRole('button', { name: 'Keep original', exact: true });
  await expect(keep).toBeVisible();
  await keep.evaluate(button => {
    const frame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = callback => {
      window.requestAnimationFrame = frame;
      window.addEventListener('release-review-focus', () => frame(callback), { once: true });
      return 0;
    };
    if (!(button instanceof HTMLButtonElement)) throw new Error('Expected a button');
      button.click();
  });
  await expect(keep).toBeHidden();
  await page.keyboard.press('/');
  await expect(find).toBeFocused();
  await page.evaluate(async () => {
    window.dispatchEvent(new Event('release-review-focus'));
    await new Promise(requestAnimationFrame);
  });
  await expect(find).toBeFocused();
});

for (const [width, height] of [[1524, 840], [1440, 900], [1280, 720], [1000, 720], [700, 720], [1000, 840], [700, 840]] as const) {
  test(`Workbench comparison journey at ${width}×${height}`, async ({ page }, testInfo) => {
    const writes: string[] = [];
    page.on('request', request => { if (request.method() !== 'GET') writes.push(request.url()); });
    await open(page, width, height);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const chat = page.getByRole('region', { name: 'Chat', exact: true });
    const inspector = page.getByRole('region', { name: 'Inspector', exact: true });
    const group = chat.getByRole('region', { name: 'Local comparison 1', exact: true });
    const find = chat.getByRole('searchbox', { name: 'Find in Chat' });
    const step = async (number: number) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      if (process.env.WORKBENCH_EVIDENCE) {
        await page.locator('.workbench').screenshot({
          path: testInfo.outputPath(`stage-${number}.png`), style: '[data-fixture-controls] { display: none !important; }',
        });
        const bounds = await page.locator('.workbench').evaluate(root => Object.fromEntries(
          ['.workbench-bar', '[aria-label="Chat"]:not([hidden])', '[aria-label="Inspector"]:not([hidden])',
            '.workbench-pane:not([hidden]) .workbench-pane-header', '.workbench-side > [role="separator"]',
            '.workbench-rail', '.scene-board'].map(selector => {
            const box = root.querySelector(selector)?.getBoundingClientRect();
            return [selector, box ? [box.width, box.height] : null];
          }),
        ));
        await writeFile(testInfo.outputPath(`stage-${number}.json`), JSON.stringify(bounds));
      }
    };
    // Native Tab traversal, including the first pane reveal at narrow sizes.
    const activate = async (target: ReturnType<Page['locator']>) => {
      await expect(target).toBeVisible();
      const active = () => target.evaluate(node => node === document.activeElement);
      for (let i = 0; i < 100 && !(await active()); i++) await page.keyboard.press('Tab');
      await expect(target).toBeFocused();
      await page.keyboard.press('Enter');
    };

    await expect(page.getByRole('region', { name: 'Scene canvas' })).toBeVisible();
    if (!(await inspector.isVisible())) await page.keyboard.press(']');
    await activate(inspector.getByRole('button', { name: 'Left lantern', exact: true }));
    if (!(await chat.isVisible())) await page.keyboard.press('[');
    await step(0);
    await page.keyboard.press('/');
    await expect(find).toBeFocused();
    await page.keyboard.type('oxblood');
    await step(1);
    await activate(chat.getByRole('region', { name: 'Find results' }).getByRole('button', { name: /oxblood/ }));
    await expect(group.getByRole('button', { name: 'Compare Kontext' })).toHaveAccessibleDescription(tightCrop);
    await expect(group.getByRole('button', { name: 'Compare Structure Control' })).not.toHaveAccessibleDescription(tightCrop);
    const prompt = page.getByLabel('Refinement prompt');
    await prompt.focus();
    await page.keyboard.type('Keep [/ ] in this draft');
    await expect(prompt).toHaveValue('Keep [/ ] in this draft');
    await expect(prompt).toBeFocused();
    await expect(button('Compare both')).toHaveCount(0);
    await step(2);

    await activate(group.getByRole('button', { name: 'Compare Kontext' }));
    await expect(button('Apply Kontext')).toHaveAccessibleDescription(tightCrop);
    await expect(button('Apply Kontext')).toBeInViewport({ ratio: 1 });
    await expect(page.getByText(tightCrop, { exact: true })).toHaveCount(1);
    await expect(button('Keep original')).toBeFocused();
    if (!(await chat.isVisible())) await activate(inspector.getByRole('button', { name: 'Show in Chat', exact: true }));
    if (width === 1524) {
      expect((await chat.boundingBox())!.width).toBe(392);
      expect((await inspector.boundingBox())!.width).toBe(328);
      const board = (await page.locator('.scene-board').boundingBox())!;
      expect(board.width).toBe(756);
      expect(Math.round(board.height)).toBe(425);
    }
    await step(3);

    await activate(group.getByRole('button', { name: 'Compare Structure Control' }));
    await expect(button('Apply Structure Control')).toBeInViewport({ ratio: 1 });
    await expect(button('Apply Structure Control')).not.toHaveAccessibleDescription(tightCrop);
    await step(4);
    const split = page.getByRole('separator', { name: 'Compare scenes' });
    const zoom = page.getByRole('slider', { name: 'Zoom' });
    await split.press('Home');
    for (let i = 0; i < 4; i++) await split.press('ArrowRight');
    await zoom.press('ArrowRight');
    await zoom.press('ArrowRight');
    await expect(zoom).toHaveValue('2');
    await expect(button('In scene')).toHaveAttribute('aria-pressed', 'true');
    await step(5);

    await activate(group.getByRole('button', { name: 'Method details', exact: true }));
    await expect(inspector.getByRole('region', { name: 'Structure Control', exact: true })).toBeFocused();
    await expect(inspector.getByText('flux-kontext · v1', { exact: true })).toBeVisible();
    await expect(zoom).toHaveValue('2');
    await expect(split).toHaveAttribute('aria-valuenow', '20');
    await step(6);

    if (await chat.isVisible()) await page.keyboard.press('[');
    if (await inspector.isVisible()) await page.keyboard.press(']');
    await expect(chat).toBeHidden();
    await expect(inspector).toBeHidden();
    await expect(button('Keep original')).toBeInViewport({ ratio: 1 });
    await step(7);
    await page.keyboard.press(']');
    await expect(inspector).toBeVisible();
    if (width >= 1098) {
      await page.keyboard.press('[');
      await expect(chat).toBeVisible();
    }
    await expect(zoom).toHaveValue('2');
    await expect(split).toHaveAttribute('aria-valuenow', '20');
    await step(8);
    await activate(inspector.getByRole('button', { name: 'Show in Chat', exact: true }));
    await expect(group.getByRole('group', { name: 'Structure Control', exact: true })).toBeVisible();
    await activate(button('Keep original'));
    await expect(button('Keep original')).toBeHidden();
    await expect(prompt).toHaveValue('Keep [/ ] in this draft');
    await page.keyboard.press('/');
    await expect(find).toBeFocused();
    await page.keyboard.press('Escape');
    await activate(button('Earlier messages'));
    await expect(chat.getByText('66 loaded entries · 4 comparisons')).toBeVisible();
    await activate(button('Back to latest'));
    await expect(find).toHaveValue('');
    await step(9);

    await find.fill('patina');
    await activate(chat.getByRole('region', { name: 'Find results' }).getByRole('button', { name: /patina/ }));
    await expect(chat.getByRole('region', { name: 'Local comparison 2', exact: true })
      .getByText('Structure Control in scene', { exact: true })).toBeVisible();
    await find.fill('jade tassel');
    await activate(chat.getByRole('region', { name: 'Find results' }).getByRole('button', { name: /jade tassel/ }));
    await expect(chat.getByRole('region', { name: 'Local comparison 3', exact: true }).getByText('1 blocked')).toBeVisible();
    const sign = chat.getByRole('region', { name: 'Local comparison 4', exact: true });
    await activate(sign.getByRole('button', { name: /Title sign.*Local comparison #4/ }));
    await expect(sign.getByRole('button', { name: 'Compare Structure Control' })).toBeVisible();
    await expect(sign.getByRole('button', { name: 'Compare Kontext' })).toBeVisible();
    if (width < 1098) {
      await activate(page.locator('summary').filter({ hasText: /^Tools$/ }));
    }
    await activate(button('End demo session'));
    await expect(page.getByText('Account changed · paused')).toBeVisible();
    await expect(prompt).toHaveCount(0);
    expect(writes).toEqual([]);
  });
}

test('comparison bar stays on one line at 1440px and card links and status surfaces use Scenaria tokens', async ({ page }) => {
  await open(page, 1440, 900);
  await expect(page.getByRole('region', { name: 'Scene canvas' })).toBeVisible();
  const chat = page.getByRole('region', { name: 'Chat', exact: true });
  const issue = chat.locator('.conversation-entry.issue').first();
  await expect(issue).toBeVisible();
  await expect(issue).toHaveCSS('background-color', 'rgb(58, 48, 32)');
  await expect(issue).toHaveCSS('border-top-color', 'rgb(99, 86, 51)');
  const find = chat.getByRole('searchbox', { name: 'Find in Chat' });
  await find.fill('oxblood');
  await chat.getByRole('region', { name: 'Find results' }).getByRole('button', { name: /oxblood/ }).click();
  const group = chat.getByRole('region', { name: 'Local comparison 1', exact: true });
  const cardLink = group.getByRole('button', { name: 'Method details', exact: true });
  await expect(cardLink).toHaveCSS('color', 'rgb(235, 226, 218)');
  await cardLink.hover();
  await expect(cardLink).toHaveCSS('color', 'rgb(255, 250, 245)');
  // R2: card buttons do not clip horizontally.
  for (const btn of await group.locator('.button').all()) {
    const fits = await btn.evaluate(node => node.scrollWidth <= node.clientWidth + 2);
    expect(fits).toBe(true);
  }
  await group.getByRole('button', { name: 'Compare Kontext' }).click();
  await expect(page.getByRole('button', { name: 'Keep original', exact: true })).toBeVisible();
  // R9: Return to current scene is 28px high at 1440px.
  const returnBtn = (await page.locator('.comparison-return.button').boundingBox())!;
  expect(returnBtn.height).toBe(28);
  const tops = await page.locator('.workbench-scene-status > *').evaluateAll(nodes =>
    nodes.map(node => Math.round(node.getBoundingClientRect().top)),
  );
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(6);
  // R9: issue card comparison button is >= 32px at 390px.
  await page.setViewportSize({ width: 390, height: 844 });
  const issueBtn = (await issue.locator('.button').first().boundingBox())!;
  expect(issueBtn.height).toBeGreaterThanOrEqual(32);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: 'Collapse Chat', exact: true }).click();
  await expect(page.locator('.workbench-rail-attention')).toHaveCSS('background-color', 'rgb(58, 48, 32)');
});

for (const [width, height] of [[1440, 630], [640, 360], [320, 568]] as const) {
  test(`an open attention list leaves every part of Chat within reach at ${width} × ${height}`, async ({ page }) => {
    await open(page, 1440, 900);
    const chat = page.getByRole('region', { name: 'Chat', exact: true });
    await chat.getByRole('button', { name: /need attention/ }).click();
    await chat.getByRole('button', { name: 'Show method' }).first().click();
    await expect(chat.locator('.conversation-composer textarea')).toBeVisible();
    await expect(chat.getByRole('button', { name: 'Show method' }).first()).toBeVisible();
    await page.setViewportSize({ width, height });
    if (!await chat.isVisible()) await page.getByRole('button', { name: 'Show Chat', exact: true }).click();
    expect((await chat.locator('.workbench-scroll').boundingBox())!.height).toBeGreaterThan(150);
    for (const control of [chat.getByRole('button', { name: /need attention/ }), chat.getByRole('button', { name: 'Show method' }).first(),
      chat.getByRole('searchbox', { name: 'Find in Chat' }), chat.locator('.conversation-composer textarea')]) {
      await control.scrollIntoViewIfNeeded();
      await expect(control).toBeInViewport({ ratio: .9 });
      // Nothing lies over it.
      await control.click({ trial: true });
    }
    // What a person opens comes into view by itself, with the focus on it.
    const focused = page.locator(':focus');
    const show = chat.getByRole('button', { name: 'Show method' }).first();
    await show.focus();
    await page.keyboard.press('Enter');
    await expect(focused).toHaveText('Compare Kontext');
    await expect(focused).toBeInViewport({ ratio: 1 });
    const find = chat.getByRole('searchbox', { name: 'Find in Chat' });
    await find.fill('patina');
    await expect(chat.getByRole('region', { name: 'Find results' })).toBeInViewport({ ratio: .99 });
    await expect(find).toBeInViewport({ ratio: 1 });
    await chat.getByRole('region', { name: 'Find results' }).getByRole('button', { name: /patina/ }).first().click();
    await expect(focused).toBeInViewport({ ratio: 1 });
    await chat.getByRole('button', { name: 'Back to latest' }).click();
    await expect(find).toBeFocused();
    await expect(find).toBeInViewport({ ratio: 1 });
    await expect(chat.locator('.workbench-scroll')).toBeInViewport({ ratio: .99 });
  });
}

test('narrow 260px Chat wraps Compare Structure Control and long Select layer buttons inside their card', async ({ page }) => {
  await open(page, 1440, 900);
  const divider = page.getByRole('separator', { name: 'Resize Chat' });
  await divider.focus();
  await page.keyboard.press('Home');
  await expect(divider).toHaveAttribute('aria-valuenow', '260');
  const chat = page.getByRole('region', { name: 'Chat', exact: true });
  const chatRect = (await chat.boundingBox())!;
  // Point 1 (fix-2): collapsed card headings keep their name (> 40px) and stay inside the heading at 260px.
  for (const card of await chat.locator('.conversation-card:not(.open)').all()) {
    const heading = card.locator('.conversation-card-heading');
    const headingRect = (await heading.boundingBox())!;
    const nameRect = (await heading.locator('> span:not(.conversation-minis) > b').boundingBox())!;
    expect(nameRect.width, 'collapsed card name width > 40px at 260px').toBeGreaterThan(40);
    expect(nameRect.x + nameRect.width, 'collapsed card name inside heading at 260px').toBeLessThanOrEqual(headingRect.x + headingRect.width + 1);
  }
  for (const filter of await chat.getByRole('group', { name: 'Show' }).getByRole('button').all()) {
    const lineCount = await filter.evaluate(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getClientRects().length;
    });
    expect(lineCount, 'filter label stays on one line at 260px').toBe(1);
    const filterRect = (await filter.boundingBox())!;
    expect(filterRect.x + filterRect.width).toBeLessThanOrEqual(chatRect.x + chatRect.width + 1);
  }
  const filterGroup = chat.getByRole('group', { name: 'Show' });
  await filterGroup.evaluate(node => {
    for (const btn of node.querySelectorAll('button')) (btn as HTMLElement).style.letterSpacing = '0.6px';
  });
  const filterGroupRect = (await filterGroup.boundingBox())!;
  expect(filterGroupRect.x + filterGroupRect.width, 'filter bar stays inside chat with wider text').toBeLessThanOrEqual(chatRect.x + chatRect.width + 1);
  for (const filter of await filterGroup.getByRole('button').all()) {
    const filterRect = (await filter.boundingBox())!;
    expect(filterRect.x + filterRect.width, 'filter button wraps inside bar with wider text').toBeLessThanOrEqual(filterGroupRect.x + filterGroupRect.width + 1);
    expect(filterRect.y + filterRect.height).toBeLessThanOrEqual(filterGroupRect.y + filterGroupRect.height + 1);
  }
  await filterGroup.evaluate(node => {
    for (const btn of node.querySelectorAll('button')) (btn as HTMLElement).style.letterSpacing = '';
  });
  const longName68 = 'LongLayerNameWithoutAnySpacesUsedToStressChatLayoutAcrossAllWidths12';
  await chat.getByRole('button', { name: /need attention/ }).click();
  await chat.locator('.conversation-attention li strong').evaluateAll((nodes, name) => {
    for (const node of nodes) node.textContent = name;
  }, longName68);
  // A box stays as narrow as its column when a long word runs out of it, so measure the letters.
  const textRight = (locator: Locator) => locator.evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return range.getBoundingClientRect().right;
  });
  const attnRow = chat.locator('.conversation-attention li').first();
  const attnRowRect = (await attnRow.boundingBox())!;
  const showMethodRect = (await attnRow.getByRole('button', { name: 'Show method' }).boundingBox())!;
  expect(await textRight(attnRow.locator('strong')), 'attention name clears Show method at 260px').toBeLessThanOrEqual(showMethodRect.x + 1);
  expect(attnRowRect.x + attnRowRect.width, 'attention row inside chat at 260px').toBeLessThanOrEqual(chatRect.x + chatRect.width + 1);
  // However long the attention list is, the messages stay in view.
  const attentionList = chat.locator('.conversation-attention ul');
  await attentionList.evaluate(node => { for (let i = 0; i < 5; i++) node.append(node.children[0]!.cloneNode(true)); });
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: 630 });
  expect((await chat.locator('.workbench-scroll').boundingBox())!.height, 'scroll area keeps room beside a long attention list').toBeGreaterThan(150);
  await page.setViewportSize(size);
  await attentionList.evaluate(node => { while (node.children.length > 2) node.lastElementChild!.remove(); });

  const find = chat.getByRole('searchbox', { name: 'Find in Chat' });
  await find.fill('patina');
  const resultsBox = chat.getByRole('region', { name: 'Find results' });
  await resultsBox.locator('small').first().evaluate((node, name) => { node.textContent = name + ' · Local comparison #2'; }, longName68);
  const resultsRect260 = (await resultsBox.boundingBox())!;
  const hitRect260 = (await resultsBox.getByRole('button').first().boundingBox())!;
  expect(hitRect260.x + hitRect260.width, 'Find result inside results at 260px').toBeLessThanOrEqual(resultsRect260.x + resultsRect260.width + 1);
  expect(await textRight(resultsBox.locator('small').first()), '68-char name inside its result at 260px').toBeLessThanOrEqual(hitRect260.x + hitRect260.width);
  await resultsBox.getByRole('button', { name: /patina/ }).first().click();

  // Points 3 & 4 (fix-2): comparison #2 (Saved original + 8 routine updates fold) stays inside its card at 260px.
  const group2 = chat.getByRole('region', { name: 'Local comparison 2', exact: true });
  const card2Rect = (await group2.boundingBox())!;
  const savedOrigChipRect = (await group2.locator('.conversation-original .ui-chip').boundingBox())!;
  expect(savedOrigChipRect.x + savedOrigChipRect.width, 'Saved original chip inside card at 260px').toBeLessThanOrEqual(card2Rect.x + card2Rect.width + 1);
  const foldRect = (await group2.locator('.conversation-fold').boundingBox())!;
  expect(foldRect.x + foldRect.width, 'routine updates fold inside card at 260px').toBeLessThanOrEqual(card2Rect.x + card2Rect.width + 1);

  // Point 5 (fix-2): candidate names in comparison have font-weight 550.
  await group2.getByRole('button', { name: /^Select / }).click();
  await expect(page.getByRole('region', { name: 'Inspector', exact: true }).locator('.comparison-choice strong').first()).toHaveCSS('font-weight', '550');

  await find.fill('oxblood');
  await chat.getByRole('region', { name: 'Find results' }).getByRole('button', { name: /oxblood/ }).click();
  const group = chat.getByRole('region', { name: 'Local comparison 1', exact: true });
  const method = group.getByRole('group', { name: 'Structure Control' });
  const methodNameRect = (await method.locator('> .conversation-method-controls > strong').boundingBox())!;
  const methodChipRect = (await method.locator('> .conversation-method-controls > .conversation-method-status').boundingBox())!;
  expect(methodNameRect.x + methodNameRect.width, 'method name clears status chip at 260px').toBeLessThanOrEqual(methodChipRect.x + 1);
  const cardRect = (await group.boundingBox())!;
  const originalChipRect = (await group.locator('.conversation-original .ui-chip').boundingBox())!;
  expect(originalChipRect.x + originalChipRect.width, 'Original chip inside card at 260px').toBeLessThanOrEqual(cardRect.x + cardRect.width + 1);
  const composer = chat.locator('.conversation-composer');
  await composer.evaluate(node => {
    const label = node.querySelector('label');
    if (label && label.firstChild) label.firstChild.textContent = 'Refine GoldenLanternWithRedSilkTasselsAndAPaintedPorcelainShadeWithoutSpaces';
  });
  expect(await composer.evaluate(node => node.scrollWidth <= node.clientWidth + 1), 'composer does not overflow at 260px').toBe(true);
  const selectBtn = group.getByRole('button', { name: /^Select / });
  await selectBtn.evaluate(node => { node.textContent = 'Select GoldenLanternWithRedSilkTasselsAndAPaintedPorcelainShade'; });
  for (const name of ['Compare Structure Control', /^Select /]) {
    const btn = group.getByRole('button', { name }).first();
    await expect(btn).toBeVisible();
    const fits = await btn.evaluate(node => node.scrollWidth <= node.clientWidth + 2);
    expect(fits, `${String(name)} fits at 260px`).toBe(true);
    const btnRect = (await btn.boundingBox())!;
    expect(btnRect.x + btnRect.width, `${String(name)} inside card at 260px`).toBeLessThanOrEqual(cardRect.x + cardRect.width + 1);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => (await chat.boundingBox())!.width, 'Chat fills the phone').toBeGreaterThan(350);
  const cardRectPhone = (await group.boundingBox())!;
  const selectRectPhone = (await selectBtn.boundingBox())!;
  expect(selectRectPhone.x + selectRectPhone.width, 'unbroken Select inside card at 390px').toBeLessThanOrEqual(cardRectPhone.x + cardRectPhone.width + 1);
  expect(await composer.evaluate(node => node.scrollWidth <= node.clientWidth + 1), 'composer does not overflow at 390px').toBe(true);
  await find.fill('oxblood');
  await resultsBox.locator('small').first().evaluate((node, name) => { node.textContent = name + ' · Local comparison #1'; }, longName68);
  const findFieldRect = (await find.locator('..').boundingBox())!;
  const resultsRect = (await resultsBox.boundingBox())!;
  expect(resultsRect.y, 'search results start below Find field on phone').toBeGreaterThanOrEqual(findFieldRect.y + findFieldRect.height - 0.5);
  const hitRectPhone = (await resultsBox.getByRole('button').first().boundingBox())!;
  expect(hitRectPhone.x + hitRectPhone.width, 'Find result inside results at 390px').toBeLessThanOrEqual(resultsRect.x + resultsRect.width + 1);
  expect(await textRight(resultsBox.locator('small').first()), '68-char name inside its result at 390px').toBeLessThanOrEqual(hitRectPhone.x + hitRectPhone.width);
  const attnRowRectPhone = (await attnRow.boundingBox())!;
  const chatRectPhone = (await chat.boundingBox())!;
  expect(attnRowRectPhone.x + attnRowRectPhone.width, 'attention row inside chat at 390px').toBeLessThanOrEqual(chatRectPhone.x + chatRectPhone.width + 1);
  const showMethodRectPhone = (await attnRow.getByRole('button', { name: 'Show method' }).boundingBox())!;
  expect(await textRight(attnRow.locator('strong')), 'attention name clears Show method at 390px').toBeLessThanOrEqual(showMethodRectPhone.x + 1);
});
