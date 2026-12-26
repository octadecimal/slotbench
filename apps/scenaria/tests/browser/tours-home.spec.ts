import { expect, test, type Locator, type Page } from '@playwright/test';
import { redesignSteps } from '../../studio/tours/redesign-steps.ts';
import { homePreview } from '../home-preview.ts';

let demo: Awaited<ReturnType<typeof homePreview>>;
let url: string;
test.beforeAll(async () => {
  demo = await homePreview(0);
  url = demo.server.resolvedUrls!.local[0]!;
});
test.afterAll(async () => { await demo?.server.close(); });

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const card = (page: Page) => page.getByRole('dialog', { name: 'Redesign a prop tour' });
const variant = (page: Page) => page.getByLabel('Artwork variant');
const divider = (page: Page) => page.getByRole('separator', { name: 'Compare scenes' });
const row = (page: Page) => page.getByRole('button', { name: /^Redesign a prop/ });
const lazy = /\/assets\/(Tour-|saffron)/;

async function home(page: Page, { width = 1440, height = 900, reduced = false } = {}) {
  await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
  await page.setViewportSize({ width, height });
  await page.goto(url);
  await page.getByLabel('Username').fill('artist');
  await page.getByLabel('Password').fill('test');
  await button(page, 'Sign in').click();
  await expect(page.getByLabel('Scene prompt')).toBeVisible();
}

const kept = (page: Page) => page.evaluate(async () => JSON.stringify([{ ...localStorage }, { ...sessionStorage },
  (await indexedDB.databases()).map(({ name }) => name), await caches.keys()]));

/** Start the tour, then record what it asks of the network and storage, and each button it clicks. */
async function start(page: Page) {
  const errors: string[] = [], requests: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.evaluate(() => {
    const clicks: string[][] = [], said: string[] = [];
    Object.assign(window, { clicks, said });
    // Screen readers hear each change of this region, and an empty one says nothing.
    let last = '';
    new MutationObserver(() => {
      const text = document.querySelector('.tour-card [aria-live]')?.textContent ?? '';
      if (text !== last && text) said.push(text);
      last = text;
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
    addEventListener('click', ({ isTrusted, target }) => {
      const control = !isTrusted && target instanceof Element && target.closest('.tour-stage button');
      if (!control) return;
      const step = document.querySelector('.tour-count')!.textContent!.match(/(\d+) of/)![1]!;
      clicks.push([step, control.getAttribute('aria-label') ?? control.textContent!]);
    }, true);
  });
  const before = await kept(page);
  await button(page, 'Tours').click();
  page.on('request', request => requests.push(request.method() + ' ' + new URL(request.url()).pathname));
  await row(page).click();
  await expect(card(page).getByRole('status')).not.toHaveText('Setting up the sample scene…');
  // A new sample brings a new editor, so this mark stays for as long as the sample does.
  await page.locator('.tour-stage > *').evaluate(editor => { editor.setAttribute('data-first-sample', ''); });
  return async (rebuilt = false) => {
    expect(errors).toEqual([]);
    expect(requests.some(request => lazy.test(request))).toBe(true);
    expect(requests.filter(request => !/^GET \/(assets\/|session$)/.test(request))).toEqual([]);
    expect(await kept(page)).toBe(before);
    await expect(page.locator('[data-first-sample]')).toHaveCount(rebuilt ? 0 : 1);
    return page.evaluate(() => (window as unknown as { clicks: string[][] }).clicks);
  };
}

/** Each step was announced once, whole and in one piece, and so was the end. */
async function announced(page: Page) {
  expect(await page.evaluate(() => (window as unknown as { said: string[] }).said)).toEqual([
    ...redesignSteps.map(({ title, body, note }, index) => ['Step ' + (index + 1) + ' of 8. ' + title + '.', body, note].filter(Boolean).join(' ')),
    'That’s a redesign. Select, describe, compare, apply. Your original stays saved if you change your mind.',
  ]);
  const region = page.locator('.tour-card [aria-live]');
  await expect(region).toHaveCount(1);
  await expect(region.locator('*')).toHaveCount(0);
}

/** The tour clicked these buttons, and its words name each one as the editor labels it now. */
function named(clicks: string[][]) {
  expect(clicks).toEqual([['2', 'Stone urn'], ['5', 'Generate variant'], ['6', 'Compare candidate 1'], ['6', 'Isolated'],
    ['6', 'In scene'], ['7', 'Apply candidate'], ['8', 'Undo'], ['8', 'Redo']]);
  for (const [step, label] of clicks) {
    const { title, body, note, ask } = redesignSteps[Number(step) - 1]!;
    // In scene only ends the look at Isolated, which the card does name.
    if (label !== 'In scene') expect([title, body, note, ask].join(' ')).toContain(label);
  }
}

/** The card is whole, on screen, and leaves the highlighted control clear. */
const clear = (page: Page) => expect(async () => {
  const { x, y, width, height } = (await card(page).boundingBox())!;
  const size = page.viewportSize()!;
  expect(x >= 0 && y >= 0 && x + width <= size.width && y + height <= size.height).toBe(true);
  const ring = await page.locator('.tour-ring').boundingBox();
  // The scene is large enough to hold the card.
  if (!ring || await divider(page).isVisible()) return;
  expect(x + width <= ring.x || ring.x + ring.width <= x || y + height <= ring.y || ring.y + ring.height <= y).toBe(true);
}).toPass({ timeout: 5000 });

test('with reduced motion and only a keyboard, Next performs every step on one sample', async ({ page }) => {
  const loaded: string[] = [];
  page.on('request', request => loaded.push(request.url()));
  await home(page, { width: 1100, height: 720, reduced: true });
  await expect(page.getByText('Your first project will appear here.')).toBeVisible();
  expect(loaded.filter(file => lazy.test(file))).toEqual([]);
  await page.getByLabel('Scene prompt').fill('Unsent words');

  // The menu opens and closes from the keyboard, and starts the tour.
  await button(page, 'Tours').focus();
  await page.keyboard.press('Enter');
  await expect(button(page, 'Play all')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Tours', exact: true })).toHaveCount(0);
  await expect(button(page, 'Tours')).toBeFocused();
  const finish = await start(page);
  await expect(button(page, 'Play')).toBeFocused();
  await expect(card(page)).toMatchAriaSnapshot(`
    - dialog "Redesign a prop tour":
      - text: Redesign a prop Step 1 of 8
      - heading "Give one prop a new look" [level=2]
      - paragraph: You’ll turn this stone urn into bronze. The rest of the scene stays exactly as it is.
      - paragraph: Press F6 to move between this card and the highlighted control. Press Escape here to leave the tour.
      - text: Before After
      - button "Back" [disabled]
      - button "Play"
      - button "Next"
      - status: Paused
  `);
  await expect(card(page)).toHaveAccessibleDescription(
    'Press F6 to move between this card and the highlighted control. Press Escape here to leave the tour.');

  await page.keyboard.press('Tab');
  await expect(button(page, 'Next')).toBeFocused();
  const prompt = page.getByLabel('Refinement prompt');
  const after: (() => Promise<unknown>)[] = [
    async () => {},
    () => expect(button(page, 'Stone urn')).toHaveAttribute('aria-pressed', 'true'),
    () => expect(prompt).toHaveValue('Give the urn a weathered bronze finish'),
    () => expect(prompt).toHaveValue('Give the urn a weathered bronze finish'),
    async () => {
      await expect(button(page, 'Compare candidate 1')).toBeVisible();
      await expect(variant(page)).toHaveValue('urn-1');
    },
    async () => {
      await expect(divider(page)).toBeVisible();
      await expect(button(page, 'In scene')).toHaveAttribute('aria-pressed', 'true');
    },
    () => expect(variant(page)).toHaveValue('sample-job-1-result'),
  ];
  for (const [index, check] of after.entries()) {
    await clear(page);
    await page.keyboard.press('Enter');
    await expect(card(page)).toContainText(index + 2 + ' of 8');
    await expect(card(page).getByRole('status')).toHaveText('Paused');
    await expect(card(page).getByRole('heading')).toHaveText(redesignSteps[index + 1]!.title);
    await expect(page.locator('.tour-cursor')).toBeHidden();
    await check();
  }
  await expect(button(page, 'Finish')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(button(page, 'Try it in this sample')).toBeFocused();
  await expect(variant(page)).toHaveValue('sample-job-1-result');
  await expect(button(page, 'Redo')).toBeDisabled();
  await announced(page);
  named(await finish());

  // Leaving shows Home as it was.
  await page.keyboard.press('Escape');
  await expect(button(page, 'Tours')).toBeFocused();
  await expect(page.getByLabel('Scene prompt')).toHaveValue('Unsent words');
  await expect(page.locator('.tour-stage')).toHaveCount(0);
});

test('at normal motion the tour plays to the end by itself', async ({ page }) => {
  // Drawing without graphics hardware takes about 20 s on two cores, and the CI runner is slower.
  test.setTimeout(60_000);
  await page.clock.install();
  await home(page);
  const finish = await start(page);
  await expect(button(page, 'Pause')).toBeFocused();
  // Every place the divider goes, because a slow machine misses most of them between two looks.
  await page.evaluate(() => {
    const splits = new Set<string>();
    Object.assign(window, { splits });
    new MutationObserver(changes => {
      for (const { target } of changes) if ((target as Element).matches('[role="separator"][aria-label="Compare scenes"]')) splits.add((target as Element).getAttribute('aria-valuenow')!);
    }).observe(document, { subtree: true, attributeFilter: ['aria-valuenow'] });
  });
  const steps = new Set<string>();
  for (let time = 0; time < 100 && !await button(page, 'Try it in this sample').isVisible(); time++) {
    await page.clock.runFor(1000);
    const heading = await card(page).getByRole('heading').textContent();
    if (!steps.has(heading!)) await clear(page);
    steps.add(heading!);
  }
  // The tour can reach its end after the last look.
  steps.add((await card(page).getByRole('heading').textContent())!);
  await expect(button(page, 'Try it in this sample')).toBeFocused();
  expect([...steps]).toEqual([...redesignSteps.map(({ title }) => title), 'That’s a redesign']);
  expect(await page.evaluate(() => (window as unknown as { splits: Set<string> }).splits.size)).toBeGreaterThan(20);
  await expect(variant(page)).toHaveValue('sample-job-1-result');
  await announced(page);
  named(await finish());
  // The sample stays open to try, and a new tour can start from it.
  await button(page, 'Try it in this sample').click();
  await expect(card(page)).toHaveCount(0);
  await button(page, 'Undo').click();
  await expect(variant(page)).toHaveValue('urn-1');
  // The name in the bar goes nowhere.
  await expect(page.locator('.tour-stage a[href]')).toHaveCount(0);
  await page.locator('.tour-stage .brand').click();
  await expect(variant(page)).toBeVisible();
  await button(page, 'Tours').click();
  await row(page).click();
  await expect(card(page)).toContainText('1 of 8');
  await finish(true);
});

test('a click, a key and a click without a press each take over, and the tour can resume', async ({ page }) => {
  // Screen readers and voice control can send a click alone. This removes the presses before a real click.
  await page.addInitScript(() => {
    for (const kind of ['pointerdown', 'mousedown']) addEventListener(kind, event => {
      if (document.documentElement.dataset.clickOnly) event.stopImmediatePropagation();
    }, true);
  });
  await page.clock.install();
  await home(page);
  await start(page);
  const status = card(page).getByRole('status');
  async function resume() {
    await button(page, 'Resume tour').click();
    await expect(status).toHaveText('Playing. Click in the editor to take over.');
  }
  const stopped = async () => {
    const text = await card(page).textContent();
    await page.clock.runFor(8000);
    expect(await card(page).textContent()).toBe(text);
  };
  await button(page, 'Stone urn').click();
  await expect(status).toHaveText(/^Your turn/);
  await expect(button(page, 'Stone urn')).toHaveAttribute('aria-pressed', 'true');
  await stopped();
  // What a person did is gone when the tour resumes.
  await resume();
  await expect(button(page, 'Stone urn')).toHaveAttribute('aria-pressed', 'false');

  await button(page, 'Next').click();
  await button(page, 'Next').click();
  await expect(card(page)).toContainText('3 of 8');
  await expect(page.getByLabel('Refinement prompt')).toBeVisible();
  await expect(status).toHaveText(/^Playing/);
  // F6 reaches the highlighted control, and moving there isn't taking over.
  await page.keyboard.press('F6');
  await expect(page.getByLabel('Refinement prompt')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(status).toHaveText(/^Playing/);
  await page.keyboard.type('A rusty urn');
  await expect(page.getByLabel('Refinement prompt')).toHaveValue('A rusty urn');
  await expect(status).toHaveText('✓ Done. Choose Next when you’re ready.');
  await stopped();
  await page.keyboard.press('F6');
  await expect(button(page, 'Resume tour')).toBeFocused();
  await resume();

  await page.evaluate(() => { document.documentElement.dataset.clickOnly = 'yes'; });
  await button(page, 'Stone urn').click();
  await expect(status).toHaveText(/^Your turn/);
  await stopped();
});

test('a real drag takes over from the tour’s own, and dividers let go on release', async ({ page }) => {
  await page.clock.install();
  await home(page);
  await start(page);
  for (let step = 0; step < 5; step++) {
    await button(page, 'Next').click();
    await expect(card(page)).toContainText(step + 2 + ' of 8');
    await expect(button(page, 'Next')).toBeEnabled();
  }
  const split = async () => Number(await divider(page).getAttribute('aria-valuenow'));
  // From here time moves only when asked, so the divider stays where the tour holds it.
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 500);
  await expect(async () => {
    await page.clock.runFor(100);
    await expect(page.locator('.tour-cursor.dragging')).toBeVisible({ timeout: 1 });
    expect(await split()).toBeGreaterThan(90);
  }).toPass({ intervals: [10] });
  const held = await split();
  async function drag(control: ReturnType<typeof divider>, by: number) {
    const { x, y, width, height } = (await control.boundingBox())!;
    const [left, top] = [x + width / 2, y + height / 2];
    await page.mouse.move(left, top);
    await page.mouse.down();
    await page.mouse.move(left + by, top, { steps: 3 });
    await page.mouse.up();
    const value = Number(await control.getAttribute('aria-valuenow'));
    // Released, so more movement changes nothing.
    await page.mouse.move(left - 100, top + 10, { steps: 3 });
    await page.clock.runFor(2000);
    expect(Number(await control.getAttribute('aria-valuenow'))).toBe(value);
    return value;
  }
  expect(await drag(divider(page), -120)).toBeLessThan(held - 5);
  await expect(card(page).getByRole('status')).toHaveText('✓ Done. Choose Next when you’re ready.');
  const again = await split();
  expect(await drag(divider(page), 160)).toBeGreaterThan(again + 5);
  for (const [name, by] of [['Resize Chat', 60], ['Resize Inspector', -60]] as const) {
    const pane = page.getByRole('separator', { name });
    const width = Number(await pane.getAttribute('aria-valuenow'));
    expect(await drag(pane, by)).toBe(width + 60);
  }
});

for (const pause of [false, true]) {
  test('a tour starts again while the tour’s own drag is held' + (pause ? ', once paused' : ''), async ({ page }) => {
    await page.clock.install();
    await home(page);
    await start(page);
    for (let step = 0; step < 5; step++) {
      await button(page, 'Next').click();
      await expect(card(page)).toContainText(step + 2 + ' of 8');
      await expect(button(page, 'Next')).toBeEnabled();
    }
    // Time stops in the middle of the drag.
    await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 500);
    const dragging = page.locator('.tour-cursor.dragging');
    await expect(async () => {
      await page.clock.runFor(100);
      await expect(dragging).toBeVisible({ timeout: 1 });
    }).toPass({ intervals: [10] });
    if (pause) await button(page, 'Pause').click();
    await button(page, 'Tours').click();
    await expect(card(page).getByRole('status')).toHaveText('Paused');
    await page.clock.resume();
    // Pausing leaves the divider held.
    await expect(dragging).toBeVisible();
    await row(page).click();
    await expect(card(page)).toContainText('1 of 8');
    await expect(card(page).getByRole('status')).toHaveText(/^Playing/);
  });
}

// What a person did in a step, whether that leaves everything ready for the next one, and what a rebuild takes back.
const own: [string, number, (page: Page) => Promise<unknown>, boolean][] = [
  ['their own words for the urn', 3, page => page.getByLabel('Refinement prompt').fill('Make it red paper'), true],
  ['words for another prop', 3, async page => {
    await button(page, 'Left lantern').click();
    await page.getByLabel('Refinement prompt').fill('Make it red paper');
  }, false],
  ['words for another prop, in the next step', 4, async page => {
    await button(page, 'Left lantern').click();
    await page.getByLabel('Refinement prompt').fill('Make it red paper');
  }, false],
  ['words with History open over the Inspector', 3, async page => {
    await page.getByLabel('Refinement prompt').fill('Make it red paper');
    await button(page, 'History').click();
  }, false],
  ['words with Chat closed', 3, async page => {
    await page.getByLabel('Refinement prompt').fill('Make it red paper');
    await button(page, 'Collapse Chat').click();
  }, false],
  ['a candidate with the Inspector closed', 5, async page => {
    await button(page, 'Generate variant').click();
    await expect(button(page, 'Compare candidate 1')).toBeVisible();
    await button(page, 'Collapse Inspector').click();
  }, false],
  ['the urn, with its cutout open', 2, async page => {
    await button(page, 'Stone urn').click();
    await button(page, 'Refine cutout').click();
    await expect(button(page, 'Refine marked area')).toBeVisible();
  }, false],
  ['a request made too early', 4, async page => {
    await button(page, 'Generate variant').click();
    await expect(button(page, 'Compare candidate 1')).toBeVisible();
    await page.getByLabel('Refinement prompt').fill('Make it red paper');
  }, false],
  ['a request they canceled and made again', 5, async page => {
    await button(page, 'Generate variant').click();
    await button(page, 'Cancel job').click();
    await page.getByLabel('Refinement prompt').fill('Make it bronze');
    await button(page, 'Generate variant').click();
    await expect(button(page, 'Compare candidate 1')).toBeVisible();
  }, true],
  ['a second variant', 5, async page => {
    for (const number of [1, 2]) {
      await page.getByLabel('Refinement prompt').fill('Make it bronze');
      await button(page, 'Generate variant').click();
      await expect(button(page, 'Compare candidate ' + number)).toBeVisible();
    }
  }, true],
  ['a candidate they isolated', 5, async page => {
    await button(page, 'Generate variant').click();
    await button(page, 'Compare candidate 1').click();
    await button(page, 'Isolated').click();
  }, true],
  ['a candidate they applied early', 5, async page => {
    await button(page, 'Generate variant').click();
    await button(page, 'Compare candidate 1').click();
    await button(page, 'Apply candidate').click();
    await expect(variant(page)).toHaveValue('sample-job-1-result');
  }, false],
  ['a scene edited before comparing', 6, async page => {
    await button(page, 'Hide').click();
    await button(page, 'Compare candidate 1').click();
    await expect(button(page, 'Apply candidate')).toBeEnabled();
  }, false],
  ['an edit they undid before comparing', 6, async page => {
    await button(page, 'Hide').click();
    await button(page, 'Undo').click();
    await button(page, 'Compare candidate 1').click();
    await expect(button(page, 'Apply candidate')).toBeEnabled();
  }, true],
  ['an edit after applying', 7, async page => {
    await button(page, 'Apply candidate').click();
    await expect(variant(page)).toHaveValue('sample-job-1-result');
    await page.getByLabel('X', { exact: true }).fill('300');
    await page.keyboard.press('Enter');
  }, false],
  ['an edit before applying', 7, async page => {
    await button(page, 'Done reviewing').click();
    await button(page, 'Hide').click();
    await button(page, 'Compare candidate 1').click();
    await button(page, 'Apply candidate').click();
    await expect(variant(page)).toHaveValue('sample-job-1-result');
  }, false],
  ['Undo and Redo after applying', 7, async page => {
    await button(page, 'Apply candidate').click();
    await button(page, 'Undo').click();
    await button(page, 'Redo').click();
  }, true],
  ['Undo without Redo', 8, page => button(page, 'Undo').click(), false],
];
for (const [name, step, act, ready] of own) {
  test('Next after ' + name + ' in step ' + step + (ready ? ' goes on with it' : ' starts that step’s result again'), async ({ page }) => {
    await home(page, { reduced: true });
    const finish = await start(page);
    const at = (number: number) => expect(card(page)).toContainText(number + ' of 8');
    async function next(from: number) {
      await expect(button(page, from === 8 ? 'Finish' : 'Next')).toBeEnabled();
      await button(page, from === 8 ? 'Finish' : 'Next').click();
      if (from < 8) await at(from + 1);
    }
    for (let number = 1; number < step; number++) await next(number);
    await act(page);
    // The card checks on every frame, so give a wrong answer time to show.
    await page.waitForTimeout(200);
    await expect(card(page).getByRole('status')).toHaveText(ready ? /^✓ Done/ : /^Your turn/);
    for (let number = step; number <= 8; number++) await next(number);
    await expect(button(page, 'Try it in this sample')).toBeVisible();
    // Nothing follows the last step, so what a person left there stays.
    await expect(variant(page)).toHaveValue(step === 8 ? 'urn-1' : /^sample-job-\d-result$/);
    await finish(!ready && step < 8);
  });
}

test('Tours needs a wide window and waits while Home creates a project', async ({ page }) => {
  await home(page, { width: 1099 });
  await button(page, 'Tours').click();
  const menu = page.getByRole('dialog', { name: 'Tours', exact: true });
  await expect(menu.getByRole('status')).toHaveText('Tours need a window at least 1100 px wide. Widen this window to start one.');
  await expect(row(page)).toBeDisabled();
  await page.setViewportSize({ width: 1100, height: 900 });
  await expect(menu.getByRole('status')).toBeEmpty();
  const files = Promise.withResolvers<void>();
  await page.route(lazy, async route => { await files.promise; await route.continue(); });
  await row(page).click();
  await expect(menu.getByRole('status')).toHaveText('Loading the tour…');
  // A window that got too narrow meanwhile gets no tour, and no message is left for when it is wide again.
  await page.setViewportSize({ width: 1099, height: 900 });
  const loaded = page.waitForResponse(/\/assets\/saffron/);
  files.resolve();
  await loaded;
  await page.waitForTimeout(500);
  await page.setViewportSize({ width: 1100, height: 900 });
  await expect(menu.getByRole('status')).toBeEmpty();
  await expect(card(page)).toHaveCount(0);
  await row(page).click();
  await expect(card(page).getByRole('status')).toHaveText(/^Playing/);
  await page.setViewportSize({ width: 1099, height: 900 });
  await expect(card(page).getByRole('status')).toHaveText(/^Tours need a window/);
  await expect(button(page, 'Next')).toBeDisabled();
  await page.setViewportSize({ width: 1100, height: 900 });
  await expect(card(page).getByRole('status')).toHaveText('Paused');
  await button(page, 'Exit').click();

  const created = Promise.withResolvers<void>();
  await page.route('**/concepts', async route => { await created.promise; await route.continue(); });
  await page.getByLabel('Scene prompt').fill('A quiet harbor');
  await button(page, 'Generate concept').click();
  await expect(button(page, 'Creating project…')).toBeVisible();
  await expect(button(page, 'Tours')).toBeDisabled();
  created.resolve();
  await expect(page).toHaveURL(/\/project\//);
  await expect(button(page, 'Sign out')).toBeVisible();
  await expect(button(page, 'Tours')).toBeEnabled();
});

for (const [width, height] of [[1440, 900], [1100, 720]] as const) {
  test('a click on the canvas selects the urn at ' + width + ' × ' + height, async ({ page }) => {
    await home(page, { width, height, reduced: true });
    await start(page);
    await button(page, 'Next').click();
    await expect(card(page)).toContainText('or click it on the canvas');
    const board = (await page.locator('.scene-board').boundingBox())!;
    // The middle of the urn in the 1600 × 900 scene.
    const [x, y] = [board.x + board.width * 1405 / 1600, board.y + board.height * 750 / 900];
    expect(await page.evaluate(([left, top]) => !!document.elementFromPoint(left!, top!)!.closest('.scene-board'), [x, y])).toBe(true);
    await page.mouse.click(x, y);
    await expect(button(page, 'Stone urn')).toHaveAttribute('aria-pressed', 'true');
    await expect(card(page).getByRole('status')).toHaveText(/^✓ Done/);
  });
}

test('by touch, a scroll leaves the tour alone, and a tap or a drag takes over', async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true });
  const page = await context.newPage();
  await home(page, { width: 1100, height: 720, reduced: true });
  await start(page);
  const status = card(page).getByRole('status');
  const touch = await context.newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...touchPoints: { x: number; y: number }[]) =>
    touch.send('Input.dispatchTouchEvent', { type, touchPoints });
  await button(page, 'Next').click();
  await expect(card(page)).toContainText('2 of 8');
  const lantern = (await button(page, 'Left lantern').boundingBox())!;
  const top = await button(page, 'Left lantern').evaluate(layer => layer.getBoundingClientRect().top);
  const finger = { x: lantern.x + 20, y: lantern.y + 150 };
  await send('touchStart', finger);
  for (let y = finger.y; y > finger.y - 140; y -= 20) await send('touchMove', { x: finger.x, y });
  await send('touchEnd');
  await expect.poll(() => button(page, 'Left lantern').evaluate(layer => layer.getBoundingClientRect().top)).toBeLessThan(top - 50);
  await expect(status).toHaveText('Paused');
  await button(page, 'Stone urn').tap();
  await expect(status).toHaveText(/^✓ Done/);
  for (let step = 3; step <= 7; step++) {
    await button(page, 'Next').click();
    await expect(card(page)).toContainText(step + ' of 8');
    await expect(status).toHaveText('Paused');
  }
  const { x, y, width, height } = (await divider(page).boundingBox())!;
  const from = { x: x + width / 2, y: y + height / 2 };
  const split = Number(await divider(page).getAttribute('aria-valuenow'));
  await send('touchStart', from);
  await expect(status).not.toHaveText('Paused');
  await send('touchMove', { x: from.x - 60, y: from.y });
  await send('touchMove', { x: from.x - 120, y: from.y });
  await send('touchEnd');
  expect(Number(await divider(page).getAttribute('aria-valuenow'))).toBeLessThan(split - 5);
  await context.close();
});

test('Replay in a window that got too narrow waits, and widening doesn’t start it', async ({ page }) => {
  await home(page);
  await start(page);
  const status = card(page).getByRole('status');
  for (let step = 1; step <= 8; step++) {
    await expect(card(page)).toContainText(step + ' of 8');
    await expect(status).toHaveText(/^Playing/);
    await button(page, step === 8 ? 'Finish' : 'Next').click();
  }
  await expect(button(page, 'Replay')).toBeVisible();
  await page.setViewportSize({ width: 1099, height: 900 });
  await button(page, 'Replay').click();
  await expect(status).toHaveText(/^Tours need a window/);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(status).toHaveText('Paused');
  await expect(card(page)).toContainText('1 of 8');
  await button(page, 'Play').click();
  await expect(status).toHaveText(/^Playing/);
});

test('Home keeps its own messages apart, and closes the menu, when a tour or a failed project ends', async ({ page }) => {
  const lost = 'Could not load recent projects. Reload to try again.';
  const unsure = 'Could not confirm creation. Try the same prompt again to retrieve your project.';
  await page.route('**/projects', route => route.abort());
  await home(page);
  await expect(page.getByText(lost)).toBeVisible();
  async function tour() {
    await start(page);
    await expect(card(page).getByRole('status')).toHaveText(/^Playing/);
    await button(page, 'Exit').click();
  }
  // Coming back loads the list again. This time it arrives.
  await page.unroute('**/projects');
  const list = page.waitForResponse('**/projects');
  await tour();
  await list;
  await expect(page.getByText(lost)).toHaveCount(0);

  await page.route('**/concepts', route => route.abort());
  await page.getByLabel('Scene prompt').fill('A quiet harbor');
  await button(page, 'Tours').press('Enter');
  await expect(button(page, 'Play all')).toBeFocused();
  await button(page, 'Generate concept').press('Enter');
  await expect(page.getByText(unsure)).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Tours', exact: true })).toHaveCount(0);
  await page.route('**/projects', route => route.abort());
  await tour();
  await expect(page.getByText(lost)).toBeVisible();
  await expect(page.getByText(unsure)).toBeVisible();
});

test('a tour that can’t load says so and can be tried again', async ({ page }) => {
  await home(page);
  await page.route(lazy, route => route.abort());
  await button(page, 'Tours').click();
  await row(page).click();
  await expect(page.getByText('The tour couldn’t load. Check your connection, then try again.')).toBeVisible();
  await page.unroute(lazy);
  // Closing the menu calls off a tour that is still loading.
  const files = Promise.withResolvers<void>();
  await page.route(lazy, async route => { await files.promise; await route.continue(); });
  await row(page).click();
  await expect(page.getByText('Loading the tour…')).toBeVisible();
  await page.keyboard.press('Escape');
  const loaded = page.waitForResponse(/\/assets\/saffron/);
  files.resolve();
  await loaded;
  await page.waitForTimeout(500);
  await expect(card(page)).toHaveCount(0);
  await button(page, 'Tours').click();
  await row(page).click();
  await expect(card(page)).toBeVisible();
});

test('another tab’s account change ends the tour at once, and its sign-out signs this tab out', async ({ page, context }) => {
  await home(page);
  await page.getByLabel('Scene prompt').fill('Unsent words');
  await start(page);
  const tab = await context.newPage();
  await tab.goto(url);
  await tab.evaluate(() => { new BroadcastChannel('scenaria-session').postMessage('changed'); });
  // The same account is still signed in, so Home returns with its words.
  await expect(page.getByLabel('Scene prompt')).toHaveValue('Unsent words');
  await expect(page.locator('.tour-stage')).toHaveCount(0);
  await start(page);
  await button(tab, 'Sign out').click();
  await expect(page.getByRole('heading', { name: 'Sign in to Scenaria' })).toBeVisible();
  await expect(page.locator('.tour-stage, .tour-card')).toHaveCount(0);
});

test('focus is in the card as soon as the sample appears, so Escape leaves', async ({ page }) => {
  await home(page);
  // Press Escape the moment the sample is on screen, before any timer the player set can run.
  await page.evaluate(() => {
    new MutationObserver((_, observer) => {
      if (!document.querySelector('.tour-stage .workbench')) return;
      observer.disconnect();
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    }).observe(document.body, { subtree: true, childList: true });
  });
  await button(page, 'Tours').click();
  await row(page).click();
  await expect(button(page, 'Tours')).toBeFocused();
  await expect(page.locator('.tour-stage')).toHaveCount(0);
});

for (const [width, height] of [[1440, 300], [1440, 500], [1100, 720]] as const) {
  test('at ' + width + ' × ' + height + ' the menu’s note stays whole, and every tour stays in reach', async ({ page, context }) => {
    await home(page, { width, height });
    const menu = page.getByRole('dialog', { name: 'Tours', exact: true });
    const rows = menu.locator('li').getByRole('button');
    const last = rows.last();
    await button(page, 'Tours').press('Enter');
    await expect(button(page, 'Play all')).toBeFocused();
    // The lowest window can't hold the list, whatever the font and however many tours there are.
    if (height === 300) await expect(last).not.toBeInViewport({ ratio: 1 });
    await context.setOffline(true);
    const whole = async (row: Locator) => {
      await expect(menu.getByRole('status')).toHaveText('You’re offline. Reconnect, then start a tour.');
      await expect(menu.getByRole('status')).toBeInViewport({ ratio: 1 });
      await expect(row).toBeFocused();
      await expect(row).toBeInViewport({ ratio: 1 });
    };
    // The note takes its room from the list as it appears, and the row that was pressed stays in view.
    for (let index = 0; index < await rows.count(); index++) {
      await page.keyboard.press('Tab');
      await expect(rows.nth(index)).toBeFocused();
      await expect(rows.nth(index)).toBeInViewport({ ratio: 1 });
    }
    await page.keyboard.press('Enter');
    await whole(last);
    for (let index = await rows.count() - 2; index >= 0; index--) {
      await page.keyboard.press('Shift+Tab');
      await whole(rows.nth(index));
    }
    // The same with a pointer, from the top of a menu without a note.
    await page.keyboard.press('Escape');
    await button(page, 'Tours').click();
    await expect(menu.getByRole('status')).toHaveText('');
    await rows.first().hover();
    await page.mouse.wheel(0, 5000);
    await expect(last).toBeInViewport({ ratio: 1 });
    await last.click();
    await whole(last);
  });
}

test('in a window that is too narrow and low, the note stays whole and the keys scroll the tours', async ({ page }) => {
  await home(page, { width: 320, height: 400 });
  const menu = page.getByRole('dialog', { name: 'Tours', exact: true });
  const last = menu.locator('li').getByRole('button').last();
  await button(page, 'Tours').press('Enter');
  await expect(menu.getByRole('status')).toHaveText('Tours need a window at least 1100 px wide. Widen this window to start one.');
  await expect(last).not.toBeInViewport();
  await expect(menu.getByRole('status')).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('End');
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(menu.getByRole('status')).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(button(page, 'Tours')).toBeFocused();
});

for (const [width, height] of [[1099, 720], [320, 400]] as const) {
  test('a menu open as the window narrows to ' + width + ' × ' + height + ' keeps the keys', async ({ page }) => {
    await home(page);
    const menu = page.getByRole('dialog', { name: 'Tours', exact: true });
    const last = menu.locator('li').getByRole('button').last();
    await button(page, 'Tours').press('Enter');
    await expect(button(page, 'Play all')).toBeFocused();
    await page.setViewportSize({ width, height });
    await expect(menu.getByRole('status')).toHaveText(/^Tours need a window/);
    await expect(menu.locator('.tour-list')).toBeFocused();
    await page.keyboard.press('End');
    await expect(last).toBeInViewport({ ratio: 1 });
    // Wide again, focus stays there and Tab goes on to the first button.
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(button(page, 'Play all')).toBeEnabled();
    await expect(menu.locator('.tour-list')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(button(page, 'Play all')).toBeFocused();
    // Focus that a person moved out of the menu stays where they put it.
    await button(page, 'Tours').focus();
    await page.setViewportSize({ width, height });
    await expect(menu.getByRole('status')).toHaveText(/^Tours need a window/);
    await expect(button(page, 'Tours')).toBeFocused();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(button(page, 'Play all')).toBeEnabled();
    await button(page, 'Play all').focus();
    await page.setViewportSize({ width, height });
    await expect(menu.locator('.tour-list')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(button(page, 'Tours')).toBeFocused();
  });
}
