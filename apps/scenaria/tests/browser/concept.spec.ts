import { expect, test, type Page } from '@playwright/test';
import { ApprovedBreakdown } from '../../../../libs/scenaria/contracts/index.ts';
import { approval } from '../../../../libs/scenaria/testing/index.ts';
import { homePreview } from '../home-preview.ts';
import { journeyPreview } from '../journey-preview.ts';
import { chat } from './split-marks.ts';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const field = (page: Page, name: string) => page.getByRole('spinbutton', { name, exact: true });

for (const width of [1440, 390]) {
  test(`guided concepts and variations show a reel edge note in Chat at ${width}px`, async ({ page }) => {
    const stack = await journeyPreview(0, undefined, { conceptVersion: 'v5', split: { opening: [.271, .247, .729, .8] } });
    const warning = chat(page).getByText('Look at the bottom edge of the reels.', { exact: true });
    try {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(stack.origin);
      await page.getByLabel('Username').fill('artist');
      await page.getByLabel('Password').fill('test');
      await button(page, 'Sign in').click();
      await page.getByLabel('Scene prompt').fill('A harbor at dusk');
      await button(page, 'Generate concept').click();
      await expect(warning).toBeVisible();
      await warning.scrollIntoViewIfNeeded();
      await expect(warning).toBeInViewport();
      await expect(button(page, 'Build Scene').first()).toBeEnabled();
      await button(page, 'Explore variations').click();
      await expect(warning).toHaveCount(2);
      await page.reload();
      await expect(warning).toHaveCount(2);
      await expect(button(page, 'Build Scene').first()).toBeEnabled();
    } finally {
      await page.close();
      await stack.close();
    }
  });
}

test('Escape returns focus to the invoking Build Scene button without submitting', async ({ page }) => {
  await page.goto('/concept-review');
  for (const build of await button(page, 'Build Scene').all()) {
    await build.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('dialog')).not.toContainText(/background first/i);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(build).toBeFocused();
    await expect(page.getByLabel('Confirmed request')).toHaveCount(0);
  }
});

test('typing dimensions commits once per field and preserves the symbol arrangement', async ({ page }) => {
  await page.goto('/concept-review');
  await button(page, 'Edit').click();
  const columns = field(page, 'Columns');
  await columns.fill('');
  await columns.pressSequentially('10');
  await columns.press('Enter');
  await columns.fill('5');
  await columns.press('Tab');
  const rows = field(page, 'Rows');
  await rows.fill('');
  await rows.pressSequentially('12');
  await rows.press('Enter');
  await rows.fill('3');
  await button(page, 'Build Scene').first().click();
  await button(page, 'Confirm build').click();
  const request = ApprovedBreakdown.parse(JSON.parse(await page.getByLabel('Confirmed request').textContent() ?? ''));
  expect(request.grid).toEqual(approval.grid);
  expect(request.planRevision).toBe(approval.planRevision + 4);
});

test('pending invalid dimensions block both buttons before and after blur', async ({ page }) => {
  await page.goto('/concept-review');
  await button(page, 'Edit').click();
  const columns = field(page, 'Columns');
  for (const value of ['', '0', '2.5', '201']) {
    await columns.fill(value);
    await expect(page.getByRole('alert')).toBeVisible();
    for (const build of await button(page, 'Build Scene').all()) await expect(build).toBeDisabled();
    await columns.press('Tab');
    for (const build of await button(page, 'Build Scene').all()) await expect(build).toBeDisabled();
  }
  await columns.fill('5');
  await columns.press('Enter');
  await expect(page.getByRole('alert')).toHaveCount(0);
  for (const build of await button(page, 'Build Scene').all()) await expect(build).toBeEnabled();
});

test('a misplaced opening and nonadjacent grouping explain how to correct the plan', async ({ page }) => {
  await page.goto('/concept-review');
  await button(page, 'Edit').click();
  await field(page, 'X').fill('51');
  await expect(page.getByRole('alert')).toContainText(/inside the frame/i);
  for (const build of await button(page, 'Build Scene').all()) await expect(build).toBeDisabled();
  await field(page, 'X').fill('52');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.getByLabel('Group Left lantern').check();
  await page.getByLabel('Group Garden').check();
  await expect(button(page, 'Group selected')).toBeDisabled();
  await expect(page.getByText(/adjacent/i)).toBeVisible();
  await page.getByLabel('Group Garden').uncheck();
  await page.getByLabel('Group Right lantern').check();
  await expect(button(page, 'Group selected')).toBeEnabled();
});

for (const width of [1280, 1440]) {
  test(`compares directions and retains split, focus and plan at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/concept-review');
    await expect(page.getByRole('heading', { name: 'Concept review' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Chat' })).toBeVisible();
    await expect(button(page, 'Compare')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Scene canvas' })).toBeFocused();
    await button(page, 'Explore variations').click();
    await button(page, 'Compare').click();
    const divider = page.getByRole('separator', { name: 'Compare concepts' });
    await divider.press('ArrowRight');
    await button(page, 'First light').click();
    const fold = button(page, 'Hide Build plan');
    await fold.focus();
    await expect(page.getByRole('tooltip', { name: 'Hide Build plan' })).toHaveCSS('opacity', '1');
    await fold.press('Enter');
    await expect(button(page, 'Show Build plan')).toBeFocused();
    await expect(page.getByText('5 elements', { exact: true })).toBeVisible();
    await expect(divider).toHaveAttribute('aria-valuenow', '55');
    await button(page, 'Edit').click();
    await expect(button(page, 'Hide Build plan')).toBeVisible();
    expect(await page.locator('body').evaluate(body => body.scrollWidth)).toBe(width);
    await expect(page.getByRole('region', { name: 'Inspector' })).toBeInViewport({ ratio: 0.99 });
  });
}

test('only confirmation approves, and both entry points send the same selected draft once', async ({ page }) => {
  const results = [];
  for (const entry of ['toolbar', 'chat']) {
    await page.goto('/concept-review');
    const chat = page.getByRole('textbox', { name: 'Variation request' });
    await chat.fill('Build Scene');
    await button(page, 'Send variation').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByLabel('Confirmed request')).toHaveCount(0);
    await button(page, 'First light').click();
    await button(page, 'Edit').click();
    await field(page, 'Columns').fill('4');
    await page.getByLabel('Group Left lantern').check();
    await page.getByLabel('Group Right lantern').check();
    await button(page, 'Group selected').click();
    await page.getByLabel('Element name').fill('Lanterns');
    await button(page, 'Move down').click();
    await expect(page.getByText('6 elements', { exact: true })).toBeVisible();
    await button(page, 'Done').click();
    await button(page, 'Moonlit Garden').click();
    await expect(page.getByText('5 elements', { exact: true })).toBeVisible();
    await button(page, 'First light').click();
    const build = entry === 'toolbar' ? button(page, 'Build Scene').first() : button(page, 'Build Scene').last();
    await build.click();
    await button(page, 'Cancel').click();
    await expect(build).toBeFocused();
    await expect(page.getByLabel('Confirmed request')).toHaveCount(0);
    await build.click();
    await button(page, 'Confirm build').evaluate(node => {
      if (!(node instanceof HTMLButtonElement)) throw new Error('Expected a button');
      node.click();
      if (!(node instanceof HTMLButtonElement)) throw new Error('Expected a button');
      node.click();
    });
    await expect(page.getByText('1 request confirmed')).toBeVisible();
    const request = ApprovedBreakdown.parse(JSON.parse(await page.getByLabel('Confirmed request').textContent() ?? ''));
    expect(request).toMatchObject({ conceptId: 'dawn', source: { width: 320, height: 180 },
      grid: { columns: 4, rows: 3 }, roots: ['frame', 'group-1', 'reels', 'plate'] });
    expect(request.planRevision).toBeGreaterThan(1);
    expect(request.grid.symbols).toHaveLength(12);
    expect(request.elements).toContainEqual({ id: 'group-1', name: 'Lanterns', kind: 'group', children: ['left', 'right'] });
    results.push(request);
  }
  expect(results[1]).toEqual(results[0]);
});

test('corrects an opening and a subject in source pixels at two zoom levels', async ({ page }) => {
  await page.goto('/concept-review');
  await button(page, 'Edit').click();
  await button(page, 'Exact grid').click();
  await field(page, 'Width').fill('300');
  await expect(page.getByRole('alert')).toBeVisible();
  for (const build of await button(page, 'Build Scene').all()) await expect(build).toBeDisabled();
  await field(page, 'Width').fill('200');
  await expect(page.getByRole('alert')).toHaveCount(0);
  const opening = button(page, 'Move Opening');
  await opening.press('ArrowLeft');
  await expect(field(page, 'X')).toHaveValue('59');
  for (const zoom of [100, 150]) {
    if (zoom === 150) await button(page, 'Zoom in').click();
    const art = await page.getByRole('img', { name: 'Moonlit Garden' }).boundingBox();
    const drag = async (name: string, dx: number, dy: number) => {
      await button(page, name).scrollIntoViewIfNeeded();
      const rect = (await button(page, name).boundingBox())!;
      const x = rect.x + rect.width / 2;
      const y = rect.y + rect.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx * art!.width / 320, y + dy * art!.height / 180, { steps: 8 });
      await page.mouse.up();
    };
    await drag('Move Opening', 3, -2);
    await expect(field(page, 'X')).toHaveValue(zoom === 100 ? '62' : '65');
    await expect(field(page, 'Y')).toHaveValue(zoom === 100 ? '28' : '26');
    await drag('Resize Left lantern', 4, 3);
    await expect(field(page, 'Width')).toHaveValue(zoom === 100 ? '44' : '48');
    await expect(field(page, 'Height')).toHaveValue(zoom === 100 ? '83' : '86');
    await drag('Resize Left lantern', -16, -16);
    await expect(field(page, 'Width')).toHaveValue(zoom === 100 ? '28' : '32');
    await expect(field(page, 'Height')).toHaveValue(zoom === 100 ? '67' : '70');
    await drag('Resize Left lantern', 16, 16);
    await expect(field(page, 'Width')).toHaveValue(zoom === 100 ? '44' : '48');
    const grid = (await page.getByRole('group', { name: 'Exact grid' }).boundingBox())!;
    expect(Math.abs(grid.x - (await opening.boundingBox())!.x)).toBeLessThan(1);
  }
});

// 44px phone buttons + 2px top/bottom padding + 1px border = 49px; focus rings draw inside (.app-bar :focus-visible outline-offset: -2px).
test('phone concept review keeps signed-in header on one 49px row at 390px and draws focus rings inside controls', async ({ page }) => {
  const demo = await homePreview(0);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(demo.server.resolvedUrls!.local[0]!);
    await page.getByLabel('Username').fill('artist');
    await page.getByLabel('Password').fill('test');
    await button(page, 'Sign in').click();
    await page.getByLabel('Scene prompt').fill('A harbor at dusk');
    await button(page, 'Generate concept').click();
    await expect(page.getByRole('heading', { name: 'Concept review' })).toBeVisible();
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 844 });
      const bar = (await page.locator('.concept-review .app-bar').boundingBox())!;
      const brand = page.locator('.concept-review .app-bar .brand');
      const brandBox = (await brand.boundingBox())!;
      expect(brandBox.x, `signed-in brand left at ${width}px`).toBeGreaterThanOrEqual(0);
      expect(brandBox.y, `signed-in brand top at ${width}px`).toBeGreaterThanOrEqual(0);
      await page.keyboard.press('Tab');
      await brand.focus();
      await expect(brand).toBeFocused();
      await expect(brand).toHaveCSS('outline-offset', '-2px');
      expect(bar.height, `signed-in concept review bar height at ${width}px`).toBeLessThanOrEqual(49);
      for (const name of ['Tours', 'Sign out']) {
        const control = button(page, name);
        await expect(control, `${name} in viewport at ${width}px`).toBeInViewport({ ratio: 1 });
        expect((await control.boundingBox())!.width, `${name} width at ${width}px`).toBeGreaterThanOrEqual(44);
        expect(await control.evaluate(node => {
          const box = node.getBoundingClientRect();
          return [box.left + 3, box.left + box.width / 2, box.right - 3].every(x =>
            node.contains(document.elementFromPoint(x, box.top + box.height / 2)));
        }), `${name} uncovered at ${width}px`).toBe(true);
      }
      for (const account of ['alexandra', 'm'.repeat(64)]) {
        await page.locator('.concept-review .user-menu > span').evaluate((node, name) => { node.textContent = name; }, account);
        expect((await page.locator('.concept-review .app-bar').boundingBox())!.height, `bar with ${account} at ${width}px`).toBeLessThanOrEqual(49);
        expect(await page.locator('.concept-review .app-location').evaluate(node => node.scrollWidth - node.clientWidth), `the concept's number beside ${account} at ${width}px`).toBe(0);
        await expect(button(page, 'Sign out'), `Sign out beside ${account} at ${width}px`).toBeInViewport({ ratio: 1 });
      }
    }
    await page.setViewportSize({ width: 768, height: 1024 });
    const wide = (await page.locator('.concept-review .app-bar .brand').boundingBox())!;
    expect((await page.locator('.concept-review .app-location').boundingBox())!.x, 'the divider beside the brand at 768px')
      .toBeGreaterThanOrEqual(wide.x + wide.width);
    expect(await page.locator('.concept-review .app-bar .brand').evaluate(node => node.scrollWidth - node.clientWidth), 'the whole brand at 768px').toBe(0);
  } finally {
    await demo.server.close();
  }
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/concept-review');
    await expect(page.getByRole('heading', { name: 'Concept review' })).toBeVisible();
    const brand = page.locator('.concept-review .app-bar .brand');
    expect((await brand.boundingBox())!.y, `/concept-review brand top at ${width}px`).toBeGreaterThanOrEqual(0);
  }
});

test('long concept layer name wraps without blocking its checkbox and tray thumbnail sits above caption', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/concept-review');
  await expect(page.getByRole('heading', { name: 'Concept review' })).toBeVisible();

  // R5: concept tray thumbnail sits above its caption.
  const trayBtn = page.locator('.cr-tray .button').first();
  const traySpan = trayBtn.locator('> span').first();
  const trayBox = (await trayBtn.boundingBox())!;
  const spanBox = (await traySpan.boundingBox())!;
  expect(trayBox.height).toBeGreaterThanOrEqual(spanBox.height + 16);
  expect(trayBox.width).toBeLessThan(160);

  // R1: long layer name wraps without covering the grouping checkbox.
  await button(page, 'Edit').click();
  await page.locator('.layer-list').getByRole('button', { name: /Left lantern/ }).click();
  const longName = 'Golden lantern with red silk tassels and a painted porcelain shade';
  await page.getByLabel('Name').fill(longName);
  const checkbox = page.getByRole('checkbox', { name: 'Group ' + longName });
  await checkbox.click();
  await expect(checkbox).toBeChecked();
});

test('confirmation dialog opens, cancels, and confirms by keyboard at 1440px and 390px without taking space when closed', async ({ page }) => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto('/concept-review');
    await expect(page.locator('dialog.cr-confirm')).toHaveCount(0);
    const build = button(page, 'Build Scene').first();
    await build.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveCSS('display', 'flex');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(build).toBeFocused();

    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    await button(page, 'Confirm build').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByLabel('Confirmed request')).toHaveCount(1);
  }
});

test('unsaved concept review edits are protected on unload and sign-out only while dirty', async ({ page }) => {
  const stack = await journeyPreview(0);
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
    const initialCols = await columns.inputValue();

    // Clean state: beforeunload does not cancel.
    const cleanUnloadCancelled = await page.evaluate(() => {
      const ev = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(ev);
      return ev.defaultPrevented;
    });
    expect(cleanUnloadCancelled).toBe(false);

    // Make an edit: dirty state protects beforeunload and sign-out.
    await columns.fill('7');
    await columns.press('Enter');
    expect(await columns.inputValue()).toBe('7');

    const dirtyUnloadCancelled = await page.evaluate(() => {
      const ev = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(ev);
      return ev.defaultPrevented;
    });
    expect(dirtyUnloadCancelled).toBe(true);

    // Dismissing sign-out confirm preserves the session and the unsaved edit.
    const dialogs: string[] = [];
    page.once('dialog', async (dialog) => {
      dialogs.push(dialog.message());
      await dialog.dismiss();
    });
    await button(page, 'Sign out').click();
    expect(dialogs).toHaveLength(1);
    expect(await columns.inputValue()).toBe('7');

    // Accepting sign-out confirm signs out.
    page.once('dialog', async (dialog) => {
      dialogs.push(dialog.message());
      await dialog.accept();
    });
    await button(page, 'Sign out').click();
    expect(dialogs).toHaveLength(2);
    await button(page, 'Sign in').waitFor({ state: 'visible' });

    // Clean sign-out after signing back in without edits does not prompt.
    await page.getByLabel('Username').fill('artist');
    await page.getByLabel('Password').fill('test');
    await button(page, 'Sign in').click();
    await page.getByRole('button', { name: /A lantern harbor at dusk/i }).first().click();
    await button(page, 'Edit').waitFor({ state: 'visible' });
    await button(page, 'Edit').click();
    expect(await field(page, 'Columns').inputValue()).toBe(initialCols);

    let promptedWhenClean = false;
    page.once('dialog', async (dialog) => {
      promptedWhenClean = true;
      await dialog.dismiss();
    });
    await button(page, 'Sign out').click();
    await button(page, 'Sign in').waitFor({ state: 'visible' });
    expect(promptedWhenClean).toBe(false);
  } finally {
    await page.close();
    await stack.close();
  }
});

test('starting a tour preserves dirty Concept Review unload protection', async ({ page }) => {
  const stack = await journeyPreview(0);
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

    await button(page, 'Tours').click();
    await page.getByRole('button', { name: /Arrange the scene/i }).first().click();
    await expect(button(page, 'Exit')).toBeVisible();

    const unloadCancelledDuringTour = await page.evaluate(() => {
      const ev = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(ev);
      return ev.defaultPrevented;
    });
    expect(unloadCancelledDuringTour).toBe(true);

    await button(page, 'Exit').click();
    await expect(columns).toHaveValue('7');
  } finally {
    await page.close();
    await stack.close();
  }
});

test('HTTP 400 build refusal keeps confirmation open and shows the server reason', async ({ page }) => {
  const stack = await journeyPreview(0);
  try {
    await page.goto(stack.origin);
    await page.getByLabel('Username').fill('artist');
    await page.getByLabel('Password').fill('test');
    await button(page, 'Sign in').click();
    await page.getByLabel('Scene prompt').fill('A lantern harbor at dusk');
    await button(page, 'Generate concept').click();

    await button(page, 'Build Scene').first().waitFor({ state: 'visible' });
    await page.route('**/projects/*/concepts/confirm', async route => {
      await route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Bad Request', message: 'The reel opening touches the frame edge; leave space for the rail.' }),
      });
    }, { times: 1 });

    await button(page, 'Build Scene').first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await button(page, 'Confirm build').click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('The reel opening touches the frame edge; leave space for the rail.');
  } finally {
    await page.close();
    await stack.close();
  }
});

test('concept review resize handles expand touch targets on phone without changing visible square', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/concept-review');
  await button(page, 'Edit').click();
  const resize = page.locator('.cr-region .cr-resize').first();
  await expect(resize).toBeVisible();
  const box = (await resize.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(36);
  expect(box.height).toBeGreaterThanOrEqual(36);
  const visual = await resize.evaluate(el => {
    const style = getComputedStyle(el, '::after');
    return { width: parseFloat(style.width), height: parseFloat(style.height) };
  });
  expect(visual.width).toBe(14);
  expect(visual.height).toBe(14);
});
