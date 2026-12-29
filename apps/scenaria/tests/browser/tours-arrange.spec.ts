import { expect, test, type Page } from '@playwright/test';
import { arrangeSteps } from '../../studio/tours/arrange-steps.ts';
import { tours } from '../../studio/tours/list.ts';
import { homePreview } from '../home-preview.ts';

let demo: Awaited<ReturnType<typeof homePreview>>;
let url: string;
test.beforeAll(async () => {
  demo = await homePreview(0);
  url = demo.server.resolvedUrls!.local[0]!;
});
test.afterAll(async () => { await demo?.server.close(); });

const name = 'Arrange the scene';
const button = (page: Page, label: string) => page.getByRole('button', { name: label, exact: true });
const card = (page: Page, tour = name) => page.getByRole('dialog', { name: tour + ' tour' });
const status = (page: Page) => card(page).getByRole('status');
const field = (page: Page, label: string) => page.getByLabel(label, { exact: true });
const number = async (page: Page, label: string) => Number(await field(page, label).inputValue());
const urnLock = (page: Page) => button(page, 'Lock Stone urn');
const dragging = (page: Page) => page.locator('.tour-cursor.dragging');

async function home(page: Page, { width = 1440, height = 900, reduced = false } = {}) {
  await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
  await page.setViewportSize({ width, height });
  await page.goto(url);
  await page.getByLabel('Username').fill('artist');
  await page.getByLabel('Password').fill('test');
  await button(page, 'Sign in').click();
  await expect(page.getByLabel('Scene prompt')).toBeVisible();
}

/** Start the tour, then record what it asks of the network and storage, and each button it clicks. */
async function start(page: Page) {
  const errors: string[] = [], requests: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.evaluate(() => {
    const clicks: string[] = [];
    window.tourArrangeClicks = clicks;
    addEventListener('click', ({ isTrusted, target }) => {
      const control = !isTrusted && target instanceof Element && target.closest('.tour-stage button');
      if (control) clicks.push(control.getAttribute('aria-label') ?? control.textContent);
    }, true);
  });
  const kept = () => page.evaluate(async () => JSON.stringify([{ ...localStorage }, { ...sessionStorage },
    (await indexedDB.databases()).map(database => database.name), await caches.keys()]));
  const before = await kept();
  await button(page, 'Tours').click();
  page.on('request', request => requests.push(request.method() + ' ' + new URL(request.url()).pathname));
  await page.getByRole('button', { name: /^Arrange the scene/ }).click();
  await expect(status(page)).not.toHaveText('Setting up the sample scene…');
  return async () => {
    expect(errors).toEqual([]);
    expect(requests.filter(request => !/^GET \/(assets\/|session$)/.test(request))).toEqual([]);
    expect(await kept()).toBe(before);
    return page.evaluate(() => window.tourArrangeClicks);
  };
}

/** The urn where the sample keeps it, and how it is kept there. */
async function urn(page: Page, { x, scale, locked }: { x: number; scale: number; locked: boolean }) {
  await expect.poll(() => number(page, 'X')).toBeCloseTo(x, 0);
  await expect.poll(() => number(page, 'Scale X')).toBeCloseTo(scale, 1);
  expect(await number(page, 'Scale Y')).toBeCloseTo(scale, 1);
  await expect(urnLock(page)).toHaveAttribute('aria-pressed', String(locked));
}

/** The card is whole, on screen, and leaves the highlighted control and the canvas clear. */
const clear = (page: Page) => expect(async () => {
  const { x, y, width, height } = (await card(page).boundingBox())!;
  const size = page.viewportSize()!;
  expect(x >= 0 && y >= 0 && x + width <= size.width && y + height <= size.height).toBe(true);
  const covered = await page.locator('.tour-ring, .scene-board').all();
  for (const item of await card(page).locator('.tour-pair').count() ? [] : covered) {
    const box = await item.boundingBox();
    if (box) expect(x + width <= box.x || box.x + box.width <= x || y + height <= box.y || box.y + box.height <= y).toBe(true);
  }
}).toPass({ timeout: 5000 });

const arranged = { x: 1197, scale: 1.32, locked: true };

for (const [width, height] of [[1440, 900], [1100, 720]] as const) {
  test('with reduced motion, Next arranges the sample one step at a time at ' + width + ' × ' + height, async ({ page }) => {
    await home(page, { width, height, reduced: true });
    const finish = await start(page);
    // What the sample holds on arriving at each step: everything the earlier ones did.
    const after = [
      async () => { await expect(button(page, 'Stone urn')).toHaveAttribute('aria-pressed', 'false'); },
      () => urn(page, { x: 1405, scale: 1, locked: false }),
      () => urn(page, { x: 1197, scale: 1, locked: false }),
      () => urn(page, { x: 1197, scale: 1.32, locked: false }),
      () => urn(page, arranged),
    ];
    for (const [index, check] of after.entries()) {
      await clear(page);
      await button(page, 'Next').click();
      await expect(card(page)).toContainText(index + 2 + ' of 6');
      await expect(status(page)).toHaveText('Paused');
      await expect(card(page).getByRole('heading')).toHaveText(arrangeSteps[index + 1]!.title);
      await check();
    }
    await button(page, 'Finish').click();
    await expect(card(page).getByRole('heading')).toHaveText('That’s the scene arranged');
    await urn(page, arranged);
    const clicks = await finish();
    expect(clicks).toEqual(['Lock Stone urn', 'Undo', 'Undo', 'Redo', 'Redo']);
    for (const label of clicks) expect(arrangeSteps.map(step => [step.title, step.body, step.ask].join(' ')).join(' ')).toContain(label.split(' ')[0]!);
    // A single tour offers the one after it.
    await expect(page.getByRole('button', { name: /^Next: / })).toHaveText('Next: Draw a shape change');
  });
}

test('at normal motion the tour plays to the end by itself', async ({ page }) => {
  await page.clock.install();
  await home(page);
  const finish = await start(page);
  const steps = new Set<string>();
  for (let time = 0; time < 100 && !await button(page, 'Try it in this sample').isVisible(); time++) {
    await page.clock.runFor(1000);
    const heading = (await card(page).getByRole('heading').textContent())!;
    if (!steps.has(heading) && heading !== 'That’s the scene arranged') await clear(page);
    steps.add(heading);
  }
  // The tour can reach its end after the last look.
  steps.add((await card(page).getByRole('heading').textContent())!);
  expect([...steps]).toEqual([...arrangeSteps.map(step => step.title), 'That’s the scene arranged']);
  // The end card moves to the middle, over the canvas.
  await expect(async () => {
    const { x, y, width, height } = (await card(page).boundingBox())!;
    expect(Math.abs(x + width / 2 - 720)).toBeLessThan(1);
    expect(Math.abs(y + height / 2 - 450)).toBeLessThan(1);
  }).toPass({ timeout: 5000 });
  await urn(page, arranged);
  await finish();
});

/** Move to a step, then stop time in the middle of the drag it makes. */
async function midDrag(page: Page, step: 3 | 4) {
  await page.clock.install();
  await home(page);
  await start(page);
  for (let number = 2; number <= step; number++) {
    await expect(button(page, 'Next')).toBeEnabled();
    await button(page, 'Next').click();
    await expect(card(page)).toContainText(number + ' of 6');
  }
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 500);
  const box = page.locator('.scene-box').first();
  const before = (await box.boundingBox())!;
  await expect(async () => {
    await page.clock.runFor(100);
    await expect(dragging(page)).toBeVisible({ timeout: 1 });
    const now = (await box.boundingBox())!;
    expect(Math.abs(now.x - before.x) + Math.abs(now.width - before.width)).toBeGreaterThan(5);
  }).toPass({ intervals: [10], timeout: 30_000 });
}

/** A real press at a place in the 1600 × 900 scene, moved across it. */
async function realDrag(page: Page, x: number, y: number, by: number) {
  const board = (await page.locator('.scene-board').boundingBox())!;
  const [left, top, unit] = [board.x + board.width * x / 1600, board.y + board.height * y / 900, board.width / 1600];
  await page.mouse.move(left, top);
  await page.mouse.down();
  await page.mouse.move(left + by * unit, top, { steps: 4 });
  await page.mouse.up();
}

test('a real press cancels the tour’s drag of the prop, and a real drag of it then works', async ({ page }) => {
  await midDrag(page, 3);
  await realDrag(page, 1405, 750, -100);
  await page.clock.resume();
  await expect(status(page)).toHaveText(/^✓ Done/);
  await urn(page, { x: 1305, scale: 1, locked: false });
  // One edit: the person's own. The tour's half move left none.
  await button(page, 'Undo').click();
  await urn(page, { x: 1405, scale: 1, locked: false });
  await expect(button(page, 'Undo')).toBeDisabled();
});

test('a real press cancels the tour’s resize, and the handle then resizes for real', async ({ page }) => {
  await midDrag(page, 4);
  // The handle's place before the tour's resize: the corner of the moved urn.
  await realDrag(page, 1197 + 109, 750 + 110, 60);
  await page.clock.resume();
  await expect(status(page)).toHaveText(/^✓ Done/);
  await expect.poll(() => number(page, 'Scale X')).toBeGreaterThan(1.2);
  await button(page, 'Undo').click();
  await urn(page, { x: 1197, scale: 1, locked: false });
});

for (const leave of ['Next', 'Exit', 'another tour', 'a press elsewhere'] as const) {
  test('a paused drag ends without an edit on ' + leave, async ({ page }) => {
    await midDrag(page, 3);
    await button(page, 'Pause').click();
    await page.clock.resume();
    await expect(dragging(page)).toBeVisible();
    if (leave === 'Next') {
      await button(page, 'Next').click();
      await expect(card(page)).toContainText('4 of 6');
      await urn(page, { x: 1197, scale: 1, locked: false });
    } else if (leave === 'Exit') {
      await button(page, 'Exit').click();
      await expect(page.locator('.tour-stage')).toHaveCount(0);
    } else if (leave === 'another tour') {
      await button(page, 'Tours').click();
      await page.getByRole('button', { name: /^Arrange the scene/ }).click();
      await expect(card(page)).toContainText('1 of 6');
    } else {
      await button(page, 'Stone urn').click();
      await expect(status(page)).toHaveText(/^Your turn/);
      await urn(page, { x: 1405, scale: 1, locked: false });
      await expect(button(page, 'Undo')).toBeDisabled();
      await realDrag(page, 1405, 750, -100);
      await urn(page, { x: 1305, scale: 1, locked: false });
    }
  });
}

test('a person can do every step, and Next goes on with what they did', async ({ page }) => {
  await home(page, { reduced: true });
  await start(page);
  const next = async (number: number) => {
    await button(page, 'Next').click();
    await expect(card(page)).toContainText(number + ' of 6');
  };
  const done = () => expect(status(page)).toHaveText(/^✓ Done/);
  await next(2);
  await page.locator('.scene-board').click({ position: await page.locator('.scene-board').evaluate(board =>
    ({ x: board.clientWidth * 1405 / 1600, y: board.clientHeight * 750 / 900 })) });
  await done();
  await next(3);
  await realDrag(page, 1405, 750, -150);
  await done();
  await next(4);
  await button(page, 'Resize selection').press('ArrowUp');
  await done();
  await next(5);
  await urnLock(page).click();
  await done();
  await next(6);
  await button(page, 'Undo').click();
  await expect(status(page)).toHaveText(/^Your turn/);
  await button(page, 'Redo').click();
  await done();
  await urn(page, { x: 1255, scale: 1.05, locked: true });
  // What the card says about a locked prop: the editor asks before it changes.
  const asked: string[] = [];
  page.once('dialog', dialog => { asked.push(dialog.message()); void dialog.dismiss(); });
  await button(page, 'Resize selection').press('ArrowUp');
  expect(asked).toEqual(['Locked: Stone urn (all lock). Override protection for this adjustment only? The lock will stay on.']);
});

test('Play all runs every tour in the list, stops for a person, resumes and ends', async ({ page }) => {
  // Every tour draws at normal motion, which a slow CI runner does far more slowly.
  test.setTimeout(60_000 * tours.length);
  await page.clock.install();
  await home(page);
  await button(page, 'Tours').click();
  await button(page, 'Play all').click();
  for (const [index, tour] of tours.entries()) {
    const box = card(page, tour.name);
    const state = box.getByRole('status');
    await expect(box).toContainText(`Tour ${index + 1} of ${tours.length} · ${tour.name}`);
    await expect(state).toHaveText(/^Playing/);
    // A new sample, untouched by the tour before. The one that starts before its scene has no Undo yet.
    if (tour.id === 'prompt') await expect(page.locator('.tour-stage').getByRole('textbox', { name: 'Scene prompt' })).toHaveValue('');
    else await expect(button(page, 'Undo')).toBeDisabled();
    // A person takes over in the middle, then resumes.
    await page.locator('.tour-stage .brand').click();
    await expect(state).toHaveText(/^Your turn/);
    await page.clock.runFor(8000);
    await expect(box).toContainText('Step 1 of');
    await button(page, 'Resume tour').click();
    await expect(state).toHaveText(/^Playing/);
    for (let time = 0; time < 100 && !await button(page, 'Try it in this sample').isVisible(); time++) await page.clock.runFor(1000);
    const following = tours[index + 1];
    if (!following) break;
    await expect(button(page, 'Next: ' + following.name)).toBeVisible();
    await expect(state).toHaveText('The next tour starts in a few seconds.');
    // A press in the editor holds the next tour back, and so does Pause.
    await page.locator('.tour-stage .brand').click();
    await expect(state).toHaveText('Paused. The next tour waits for you.');
    await page.clock.runFor(10_000);
    await expect(box).toContainText(`Tour ${index + 1} of`);
    await button(page, 'Play').click();
    await button(page, 'Pause').click();
    await page.clock.runFor(10_000);
    await expect(box).toContainText(`Tour ${index + 1} of`);
    await button(page, 'Play').click();
    await page.clock.runFor(5000);
  }
  // Nothing follows the last one.
  const last = card(page, tours.at(-1)!.name);
  await page.clock.runFor(10_000);
  await expect(last).toContainText(`Tour ${tours.length} of ${tours.length}`);
  await expect(page.getByRole('button', { name: /^Next: / })).toHaveCount(0);
  await expect(button(page, 'Replay')).toBeVisible();
  await button(page, 'Back to my work').click();
  await expect(page.locator('.tour-stage')).toHaveCount(0);
  await expect(button(page, 'Tours')).toBeFocused();
});

test('a narrow window holds an end card, says why and lets the person go on once it is wide', async ({ page }) => {
  await home(page, { reduced: true });
  await button(page, 'Tours').click();
  await button(page, 'Play all').click();
  const box = card(page, tours[0]!.name);
  // Redesign a prop has eight steps.
  for (let step = 1; step <= 8; step++) {
    await expect(box).toContainText(step + ' of 8');
    await button(page, step === 8 ? 'Finish' : 'Next').click();
  }
  const state = box.getByRole('status');
  const next = button(page, 'Next: ' + tours[1]!.name);
  await expect(state).toHaveText('Paused. The next tour waits for you.');
  await page.setViewportSize({ width: 1099, height: 900 });
  await expect(state).toHaveText('Tours need a window at least 1100 px wide. Widen this window to start one.');
  await expect(button(page, 'Play')).toBeDisabled();
  await expect(next).toBeDisabled();
  await button(page, 'Play').click({ force: true });
  await next.click({ force: true });
  await expect(state).toHaveText(/^Tours need a window/);
  await expect(box).toContainText('Tour 1 of');
  // The card stays whole in a window that got much smaller, and scrolls when it is taller than the window.
  for (const [width, height] of [[360, 640], [320, 568], [640, 240]] as const) {
    await page.setViewportSize({ width, height });
    await expect(async () => {
      const { x, y, width: wide, height: high } = (await box.boundingBox())!;
      expect(Math.min(x, y)).toBeGreaterThanOrEqual(12);
      expect(x + wide).toBeLessThanOrEqual(width - 12);
      expect(y + high).toBeLessThanOrEqual(height - 12);
    }).toPass();
    expect(await box.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
    const leave = button(page, 'Back to my work');
    await leave.scrollIntoViewIfNeeded();
    await expect(leave).toBeInViewport({ ratio: 1 });
  }
  await page.setViewportSize({ width: 1100, height: 900 });
  await expect(state).toHaveText('Paused. The next tour waits for you.');
  await button(page, 'Play').click();
  await expect(state).toHaveText('The next tour starts in a few seconds.');
  await expect(card(page, tours[1]!.name)).toBeVisible();
});

// The clock holds the player's timers, so a person can act before the one that gives focus back.
for (const way of ['a click into a field', 'Tab into the editor'] as const) {
  test('focus stays where a person puts it with ' + way + ' as the sample appears', async ({ page }) => {
    await page.clock.install();
    await home(page);
    await button(page, 'Tours').click();
    await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 500);
    await page.getByRole('button', { name: /^Arrange the scene/ }).click();
    await expect(page.locator('.tour-stage .workbench')).toBeVisible();
    const inStage = () => page.evaluate(() => !!document.activeElement!.closest('.tour-stage'));
    if (way === 'Tab into the editor') {
      for (let press = 0; press < 4 && !await inStage(); press++) await page.keyboard.press('Shift+Tab');
    } else await page.getByPlaceholder('Find a prompt or message').click();
    expect(await inStage()).toBe(true);
    const held = await page.evaluateHandle(() => document.activeElement);
    await page.clock.runFor(100);
    expect(await held.evaluate(node => node === document.activeElement)).toBe(true);
  });
}

test('an opening card fits a small window, with its buttons and focus in view', async ({ page }) => {
  await home(page, { width: 1100, height: 360, reduced: true });
  await start(page);
  const box = card(page);
  await expect(box.locator('.tour-pair')).toBeVisible();
  await expect(box.locator(':focus')).toBeInViewport({ ratio: 1 });
  for (const [width, height] of [[1100, 360], [360, 640], [320, 568]] as const) {
    await page.setViewportSize({ width, height });
    for (const label of ['Back', 'Next']) await expect(box.getByRole('button', { name: label, exact: true })).toBeInViewport({ ratio: 1 });
    expect(await box.evaluate(node => node.scrollWidth - node.clientWidth), `nothing wider than the card at ${width}px`).toBe(0);
  }
});

test('clicking aria-disabled Back keeps focus in the tour card so Escape closes it', async ({ page }) => {
  await home(page, { reduced: true });
  await start(page);
  const back = button(page, 'Back');
  await expect(back).toHaveAttribute('aria-disabled', 'true');
  const box = (await back.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(back).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(card(page)).toHaveCount(0);
});
