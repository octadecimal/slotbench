import { Session } from '../../studio/home/http.ts';
import { expect, test, type Page } from '@playwright/test';
import { drawSteps, wider } from '../../studio/tours/draw-steps.ts';
import { tours } from '../../studio/tours/list.ts';
import { homePreview } from '../home-preview.ts';

let demo: Awaited<ReturnType<typeof homePreview>>;
let url: string;
test.beforeAll(async () => {
  demo = await homePreview(0);
  url = demo.server.resolvedUrls!.local[0]!;
});
test.afterAll(async () => { await demo?.server.close(); });

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const card = (page: Page) => page.getByRole('dialog', { name: 'Draw a shape change tour' });
const status = (page: Page) => card(page).getByRole('status');
const row = (page: Page) => page.getByRole('button', { name: /^Draw a shape change/ });
const variant = (page: Page) => page.getByLabel('Artwork variant');
const width = (page: Page) => page.getByRole('slider', { name: /^Width/ });
const localOnly = 'This runs only in the local app.';

async function home(page: Page, { width = 1440, height = 900, reduced = false, local = false, generationDisabled = false } = {}) {
  await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
  await page.setViewportSize({ width, height });
  if (local || generationDisabled) await page.route('**/session', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...Session.parse(await response.json()), ...(local && { localMaterialRouting: true }), ...(generationDisabled && { generationDisabled }) } });
  });
  await page.goto(url);
  await page.getByLabel('Username').fill('artist');
  await page.getByLabel('Password').fill('test');
  await button(page, 'Sign in').click();
  await expect(button(page, 'Tours')).toBeVisible();
}

/** Start the tour, then record what it asks of the network and storage, and each button it clicks. */
async function start(page: Page) {
  const errors: string[] = [], requests: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.evaluate(() => {
    const clicks: string[][] = [];
    window.scenariaTestClicks = clicks;
    addEventListener('click', ({ isTrusted, target }) => {
      const control = !isTrusted && target instanceof Element && target.closest('.tour-stage button');
      if (!control) return;
      const step = document.querySelector('.tour-count')!.textContent.match(/(\d+) of/)![1]!;
      clicks.push([step, control.getAttribute('aria-label') ?? control.textContent]);
    }, true);
  });
  const kept = () => page.evaluate(async () => JSON.stringify([{ ...localStorage }, { ...sessionStorage },
    (await indexedDB.databases()).map(({ name }) => name), await caches.keys()]));
  const before = await kept();
  await button(page, 'Tours').click();
  page.on('request', request => requests.push(request.method() + ' ' + new URL(request.url()).pathname));
  await row(page).click();
  await expect(status(page)).not.toHaveText('Setting up the sample scene…');
  // A new sample brings a new editor, so this mark stays for as long as the sample does.
  await page.locator('.tour-stage > *').evaluate(editor => { editor.setAttribute('data-first-sample', ''); });
  return async (rebuilt = false) => {
    expect(errors).toEqual([]);
    expect(requests.filter(request => !/^GET \/(assets\/|session$)/.test(request))).toEqual([]);
    expect(await kept()).toBe(before);
    await expect(page.locator('[data-first-sample]')).toHaveCount(rebuilt ? 0 : 1);
    return page.evaluate(() => window.scenariaTestClicks);
  };
}
const at = (page: Page, number: number, timeout?: number) =>
  expect(card(page)).toContainText(number + ' of 8', timeout === undefined ? undefined : { timeout });
async function next(page: Page, from: number) {
  await button(page, from === 8 ? 'Finish' : 'Next').click();
  if (from < 8) await at(page, from + 1);
}

/** The tour clicked these buttons, and its words name each one as the editor labels it now. */
function named(clicks: string[][]) {
  expect(clicks).toEqual([['2', 'Stone urn'], ['3', 'Draw the change'], ['4', 'Stretch'], ['6', 'Paint from drawing'],
    ['7', 'In scene'], ['8', 'Apply candidate']]);
  for (const [step, label] of clicks) {
    const { title, body, note, ask } = drawSteps[Number(step) - 1]!;
    expect([title, body, note, ask].join(' ')).toContain(label);
  }
}

/** The card is whole, on screen, and leaves the highlighted control and the canvas clear. */
const clear = (page: Page) => expect(async () => {
  const { x, y, width, height } = (await card(page).boundingBox())!;
  const size = page.viewportSize()!;
  expect(x >= 0 && y >= 0 && x + width <= size.width && y + height <= size.height).toBe(true);
  if (await card(page).locator('.tour-pair').count()) return;
  await expect(page.locator('.tour-ring')).toBeVisible({ timeout: 1 });
  for (const item of await page.locator('.tour-ring, .scene-board, .shape-pad').all()) {
    const box = await item.boundingBox();
    if (box) expect(x + width <= box.x || box.x + box.width <= x || y + height <= box.y || box.y + box.height <= y).toBe(true);
  }
}).toPass({ timeout: 5000 });

/** How wide the outline is in each half of Side by side, in source pixels, and what is painted at a place in the room. */
const compared = (page: Page, spot = { x: 0, y: 0 }) => page.locator('.shape-step[data-view="review"] .shape-pad').evaluate((node, spot) => {
  if (!(node instanceof HTMLCanvasElement)) throw new Error('Expected the canvas');
    const { width, height } = node;
  const { data } = node.getContext('2d')!.getImageData(0, 0, width, height);
  return [0, width / 2].map(left => {
    // The room is a plain ground, so anything else inside it is the prop.
    const pixel = (x: number, y: number) => [...data.subarray(4 * (y * width + x), 4 * (y * width + x) + 4)];
    const middle = Math.round(height / 2);
    const inside: number[] = [];
    for (let x = Math.ceil(left); x < left + width / 2; x++) if (pixel(x, middle)[3] === 255) inside.push(x);
    const [from, to] = [inside[0]!, inside.at(-1)! + 1];
    const scale = (to - from) / 328;
    const ground = pixel(from + 2, middle).join();
    const rows: number[] = [];
    for (let y = 0; y < height; y++) if (pixel(from + 2, y).join() === ground) rows.push(y);
    const columns: number[] = [];
    for (let x = from + 2; x < to - 2; x++) if (rows.slice(2, -2).some(y => pixel(x, y).join() !== ground)) columns.push(x);
    return { outline: (columns.at(-1)! - columns[0]! + 1) / scale,
      painted: pixel(Math.round(from + spot.x * scale), Math.round(rows[0]! + spot.y * scale)).join() !== ground };
  });
}, spot);

for (const [columns, rows] of [[1440, 900], [1100, 720]] as const) {
  test('with reduced motion and only a keyboard, Next draws and applies the change at ' + columns + ' × ' + rows, async ({ page }) => {
    await home(page, { width: columns, height: rows, reduced: true });
    const finish = await start(page);
    await expect(button(page, 'Play')).toBeFocused();
    await page.keyboard.press('Tab');
    const prompt = page.getByLabel('Refinement prompt');
    // What the sample holds on arriving at each step: everything the earlier ones did.
    const after: (() => Promise<unknown>)[] = [
      () => expect(button(page, 'Stone urn')).toHaveAttribute('aria-pressed', 'false'),
      async () => {
        await expect(prompt).toHaveValue(wider);
        await expect(button(page, 'Draw the change')).toBeEnabled();
      },
      async () => {
        await expect(page.locator('.shape-pad')).toBeVisible();
        await expect(button(page, 'Paint from drawing')).toBeDisabled();
      },
      () => expect(width(page)).toHaveValue('214'),
      async () => {
        await expect(width(page)).toHaveValue('300');
        await expect(button(page, 'Paint from drawing')).toBeEnabled();
      },
      async () => {
        await expect(button(page, 'Side by side')).toHaveAttribute('aria-pressed', 'true');
        await expect(variant(page)).toHaveCount(0);
        // As wide as the drawing, which left 19 pixels of the 328 free on each side.
        const [original, result] = await compared(page);
        expect(Math.abs(original!.outline - 208)).toBeLessThan(5);
        expect(Math.abs(result!.outline - 290)).toBeLessThan(5);
      },
      async () => {
        await expect(button(page, 'In scene')).toHaveAttribute('aria-pressed', 'true');
        await expect(page.getByRole('separator', { name: 'Compare scenes' })).toBeVisible();
      },
    ];
    for (const [index, check] of after.entries()) {
      await clear(page);
      // The drawing step moves focus to its own tools, and the card keeps it.
      await expect(button(page, 'Next')).toBeFocused();
      await page.keyboard.press('Enter');
      await at(page, index + 2);
      await expect(status(page)).toHaveText('Paused');
      await expect(card(page).getByRole('heading')).toHaveText(drawSteps[index + 1]!.title);
      await check();
    }
    await clear(page);
    await expect(button(page, 'Finish')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(card(page).getByRole('heading')).toHaveText('That’s a drawn change');
    await expect(variant(page)).toHaveValue('sample-job-1-result');
    const following = tours[tours.findIndex(({ id }) => id === 'draw') + 1]!;
    await expect(page.getByRole('button', { name: /^Next: / })).toHaveText('Next: ' + following.name);
    named(await finish());
  });
}

test('at normal motion the tour plays to the end by itself, and the sample can be drawn on again', async ({ page }) => {
  await page.clock.install();
  await home(page);
  const finish = await start(page);
  // Every place the slider goes, because a slow machine misses most of them between two looks.
  await page.evaluate(() => {
    const widths = new Set<string>();
    window.scenariaTestWidths = widths;
    new MutationObserver(changes => {
      for (const { target } of changes) if (target instanceof Element && target.matches('input[type="range"]')) widths.add(target.getAttribute('value')!);
    }).observe(document, { subtree: true, attributeFilter: ['value'] });
  });
  const steps = new Set<string>();
  for (let time = 0; time < 200 && !await button(page, 'Try it in this sample').isVisible(); time++) {
    await page.clock.runFor(500);
    const heading = (await card(page).getByRole('heading').textContent())!;
    if (!steps.has(heading) && heading !== 'That’s a drawn change') await clear(page);
    steps.add(heading);
    // Pause, until the end card's own first button.
    expect(await page.evaluate(() => !!document.activeElement?.closest('.tour-card'))).toBe(true);
  }
  // The tour can reach its end after the last look.
  steps.add((await card(page).getByRole('heading').textContent())!);
  expect([...steps]).toEqual([...drawSteps.map(step => step.title), 'That’s a drawn change']);
  // The slider moved along its range.
  expect(await page.evaluate(() => window.scenariaTestWidths.size)).toBeGreaterThan(20);
  await expect(variant(page)).toHaveValue('sample-job-1-result');
  named(await finish());

  await button(page, 'Try it in this sample').click();
  await page.getByLabel('Refinement prompt').fill(wider);
  await button(page, 'Draw the change').click();
  await expect(button(page, 'Stretch')).toBeFocused();
  // Room only for the few pixels the first drawing left.
  await expect(page.getByText(/source px wider fits in the room\.|fits in the room\./)).toBeVisible();
  await width(page).press('End');
  await button(page, 'Paint from drawing').click();
  await page.clock.runFor(4000);
  await button(page, 'Apply candidate').click();
  await expect(variant(page)).toHaveValue('sample-job-2-result');
});

/** Drag across the drawing pad in source pixels of the 328 × 253 room. */
async function dragOnPad(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, steps: number) {
  const pad = (await page.locator('.shape-pad').boundingBox())!;
  // The room is centered, with 34 source pixels around it.
  const scale = Math.min(pad.width / (328 + 68), pad.height / (253 + 68));
  const place = ({ x, y }: { x: number; y: number }) =>
    [pad.x + pad.width / 2 + (x - 164) * scale, pad.y + pad.height / 2 + (y - 126.5) * scale] as const;
  await page.mouse.move(...place(from));
  await page.mouse.down();
  await page.mouse.move(...place(to), { steps });
  await page.mouse.up();
}

test('a person who draws something else gets that shape', async ({ page }) => {
  await home(page, { reduced: true });
  const finish = await start(page);
  for (let step = 1; step < 5; step++) await next(page, step);
  await button(page, 'Brush').click();
  await dragOnPad(page, { x: 200, y: 60 }, { x: 300, y: 60 }, 8);
  await expect(status(page)).toHaveText(/^✓ Done/);
  await clear(page);
  await next(page, 5);
  await next(page, 6);
  const [original, result] = await compared(page, { x: 280, y: 60 });
  expect([original!.painted, result!.painted]).toEqual([false, true]);
  // From the shadow's left edge to the end of the handle, and not the base the tour would draw.
  expect(Math.abs(result!.outline - 245)).toBeLessThan(8);
  await next(page, 7);
  await next(page, 8);
  await expect(variant(page)).toHaveValue('sample-job-1-result');
  await finish();
});

test('a real press on the slider stops the tour’s own move, and F6 reaches it', async ({ page }) => {
  await page.clock.install();
  await home(page);
  await start(page);
  for (let step = 1; step < 5; step++) {
    await expect(button(page, 'Next')).toBeEnabled();
    await next(page, step);
  }
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 500);
  await page.keyboard.press('F6');
  await expect(width(page)).toBeFocused();
  await expect(status(page)).toHaveText(/^Playing/);
  await expect(async () => {
    await page.clock.runFor(100);
    const value = Number(await width(page).inputValue());
    expect(value > 225 && value < 290).toBe(true);
  }).toPass({ intervals: [10], timeout: 30_000 });
  await width(page).press('ArrowRight');
  const value = await width(page).inputValue();
  await page.clock.runFor(8000);
  await expect(status(page)).toHaveText(/^✓ Done/);
  await expect(width(page)).toHaveValue(value);
  await expect(card(page)).toContainText('5 of 8');
});

/** Choose a box against the right edge, where it can't grow. */
async function filled(page: Page) {
  // The pad clamps the drag to the room's edge.
  await dragOnPad(page, { x: 4, y: 175 }, { x: 332, y: 220 }, 1);
  await expect(page.getByText('No room to widen this part.')).toBeVisible();
  await expect(width(page)).toBeDisabled();
}

// What a person did in a step, and whether that leaves everything ready for the next one.
const own: [string, number, (page: Page) => Promise<unknown>, boolean][] = [
  ['words that need no drawing', 2, async page => {
    await button(page, 'Stone urn').click();
    await page.getByLabel('Refinement prompt').fill('Make it bronze');
  }, false],
  ['words for an added part', 2, async page => {
    await button(page, 'Stone urn').click();
    await page.getByLabel('Refinement prompt').fill('Add a handle to the urn');
  }, true],
  ['the drawing saved for later', 3, async page => {
    await button(page, 'Draw the change').click();
    await page.getByRole('region', { name: 'Inspector', exact: true }).getByRole('button', { name: 'Save for later' }).click();
  }, false],
  ['a box with no room to widen', 3, async page => {
    await button(page, 'Draw the change').click();
    await filled(page);
  }, false],
  ['a box with no room to widen', 4, filled, false],
  ['Brush instead of Stretch', 4, page => button(page, 'Brush').click(), false],
  ['a part moved by keyboard', 4, page => page.getByRole('group', { name: /^Part to stretch/ }).press('ArrowUp'), true],
  ['a width they undid', 5, async page => {
    await width(page).press('ArrowRight');
    await page.getByRole('region', { name: 'Inspector', exact: true }).getByRole('button', { name: 'Undo', exact: true }).click();
  }, false],
  ['painting they canceled', 6, async page => {
    await button(page, 'Paint from drawing').click();
    await button(page, 'Cancel').click();
    await expect(button(page, 'Paint from drawing')).toBeEnabled();
  }, false],
  ['a second drawing', 7, async page => {
    await button(page, 'Edit the drawing').click();
    await width(page).press('ArrowRight');
    await button(page, 'Paint from drawing').click();
    await expect(button(page, 'Side by side')).toBeVisible();
  }, true],
  ['a result they discarded', 7, page => page.getByRole('region', { name: 'Inspector', exact: true })
    .getByRole('button', { name: 'Discard', exact: true }).click(), false],
];
for (const [name, step, act, ready] of own) {
  test('Next after ' + name + ' in step ' + step + (ready ? ' goes on with it' : ' starts that step’s result again'), async ({ page }) => {
    await home(page, { reduced: true });
    const finish = await start(page);
    for (let number = 1; number < step; number++) await next(page, number);
    await act(page);
    // The card checks on every frame, so give a wrong answer time to show.
    await page.waitForTimeout(200);
    await expect(status(page)).toHaveText(ready ? /^✓ Done/ : /^Your turn/);
    await clear(page);
    for (let number = step; number <= 8; number++) await next(page, number);
    await expect(variant(page)).toHaveValue(/^sample-job-\d-result$/);
    await finish(!ready);
  });
}

test('a slow frame can’t move focus from the card into the editor', async ({ page }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    const now = requestAnimationFrame.bind(window);
    window.requestAnimationFrame = callback => now(() => { setTimeout(() => callback(performance.now()), 60); });
  });
  await home(page, { reduced: true });
  await start(page);
  await button(page, 'Next').focus();
  for (let step = 1; step <= 8; step++) {
    await page.keyboard.press('Enter');
    if (step < 8) await at(page, step + 1, 20_000);
    // Longer than any frame the step was still waiting for.
    await page.waitForTimeout(250);
    if (step < 8) {
      await expect(button(page, step === 7 ? 'Finish' : 'Next')).toBeFocused();
      await expect(status(page)).toHaveText('Paused');
    }
  }
  await expect(variant(page)).toHaveValue('sample-job-1-result', { timeout: 20_000 });
});

test('while the tour acts, only a person moves focus into the editor', async ({ page }) => {
  await page.clock.install();
  await home(page);
  await start(page);
  for (let step = 1; step < 6; step++) {
    await expect(button(page, 'Next')).toBeEnabled();
    await next(page, step);
  }
  // Time stops while the drawing is painted, before the step's actions are over.
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 500);
  const painting = page.getByRole('progressbar', { name: 'Progress', exact: true });
  await expect(async () => {
    await page.clock.runFor(100);
    await expect(painting).toBeVisible({ timeout: 1 });
  }).toPass({ intervals: [10], timeout: 30_000 });
  await expect(button(page, 'Next')).toBeFocused();
  // Focus that the editor moves by itself, as it does when a control appears late.
  const late = () => page.locator('.shape-controls button').evaluate((control: HTMLElement) => { control.focus(); });
  await page.keyboard.press('Shift');
  await late();
  await expect(button(page, 'Next')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(card(page).getByRole('button', { name: 'Pause', exact: true })).toBeFocused();
  await late();
  await expect(card(page).getByRole('button', { name: 'Pause', exact: true })).toBeFocused();
  await card(page).getByRole('heading').click();
  await late();
  await expect(card(page).getByRole('button', { name: 'Pause', exact: true })).toBeFocused();
  await expect(status(page)).toHaveText(/^Playing/);
  // F6 and Tab take a person in, and then the editor may move focus on.
  await page.keyboard.press('F6');
  await expect(page.locator('.workbench-scene')).toBeFocused();
  await late();
  await expect(button(page, 'Cancel')).toBeFocused();
  await expect(status(page)).toHaveText(/^Playing/);
});

/** Start the second step, stop time, then play into the words it types, just after it clicked. */
async function typing(page: Page, first: () => Promise<unknown> = async () => {}) {
  await page.clock.install();
  await home(page);
  await start(page);
  await expect(status(page)).toHaveText(/^Playing/);
  await next(page, 1);
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 500);
  await first();
  let typed: string | undefined;
  await expect(async () => {
    await page.clock.runFor(100);
    // This never waits. A read that times out on a slow machine lets the step end unseen.
    [typed] = await page.getByLabel('Refinement prompt').evaluateAll(fields => fields.map(field => field instanceof HTMLTextAreaElement ? field.value : ''));
    expect(typed).toMatch(/^Give/);
  }).toPass({ intervals: [10], timeout: 30_000 });
  // Words are still to come, so the step is still acting.
  expect(typed!.length).toBeLessThan(wider.length);
}

test('Tab out of the card takes a person into the editor while the tour acts', async ({ page }) => {
  await typing(page);
  const inside = () => page.evaluate(() => !!document.activeElement!.closest('.tour-stage'));
  for (let press = 0; press < 4 && !await inside(); press++) await page.keyboard.press('Shift+Tab');
  expect(await inside()).toBe(true);
  await page.clock.runFor(200);
  expect(await inside()).toBe(true);
});

// Screen readers and voice control can move focus and then send a click alone.
for (const when of ['while the tour acts', 'after Pause', 'after the window got too narrow'] as const) {
  test('a click without a press ' + when + ' leaves focus on the control it activates', async ({ page }) => {
    await page.addInitScript(() => {
      for (const kind of ['pointerdown', 'mousedown']) addEventListener(kind, event => {
        if (document.documentElement.dataset.clickOnly) event.stopImmediatePropagation();
      }, true);
    });
    await typing(page);
    if (when === 'after Pause') await card(page).getByRole('button', { name: 'Pause', exact: true }).click();
    if (when === 'after the window got too narrow') {
      await page.setViewportSize({ width: 1099, height: 900 });
      await expect(status(page)).toHaveText(/^Tours need a window/);
    }
    const prompt = page.getByLabel('Refinement prompt');
    // Focus that the tour's own click moves late still goes back to the card.
    await prompt.evaluate(field => { field.focus(); });
    expect(await page.evaluate(() => !!document.activeElement!.closest('.tour-card'))).toBe(true);
    await page.evaluate(() => { document.documentElement.dataset.clickOnly = 'yes'; });
    await prompt.click();
    await expect(prompt).toBeFocused();
    if (when === 'after the window got too narrow') await page.setViewportSize({ width: 1440, height: 900 });
    await expect(status(page)).toHaveText(/^(Your turn|✓ Done)/);
    await page.clock.runFor(500);
    await expect(prompt).toBeFocused();
    await page.keyboard.type(' now');
    await expect(prompt).toHaveValue(/ now/);
  });
}

test('the Tours menu takes focus from its own button while the tour acts', async ({ page }) => {
  await typing(page, () => button(page, 'Tours').focus());
  await expect(button(page, 'Tours')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(button(page, 'Play all')).toBeFocused();
});

/** What a screen reader hears for the step. */
const spoken = (page: Page) => card(page).locator('[aria-live]');
for (const [account, limits] of [['hosted', {}], ['hosted, with generation off', { generationDisabled: true }], ['local', { local: true }]] as const) {
  const local = account === 'local';
  test('drawing runs only in the local app, which an account that is ' + account + (local ? ' doesn’t need to hear' : ' sees and hears once'), async ({ page }) => {
    await page.addInitScript(() => {
      const draw: unknown = Reflect.get(CanvasRenderingContext2D.prototype, 'putImageData');
      if (typeof draw !== 'function') throw new Error('Expected a native canvas method');
      window.scenariaTestDrawings = 0;
      Object.assign(CanvasRenderingContext2D.prototype, { putImageData(this: CanvasRenderingContext2D, ...values: unknown[]) {
        window.scenariaTestDrawings++;
        Reflect.apply(draw, this, values);
      } });
    });
    await home(page, { reduced: true, ...limits });
    await button(page, 'Tours').click();
    await expect(page.getByRole('dialog', { name: 'Tours', exact: true }).getByText(localOnly)).toHaveCount(local ? 0 : 1);
    // One line for each tour, even for an account with both limits.
    await expect(row(page).locator('small')).toHaveText(['Widen a base or add a part by drawing it', ...local ? [] : [localOnly]]);
    await row(page).click();
    await at(page, 1);
    await expect(status(page)).toHaveText('Paused');
    const asides = [drawSteps[0]!.note!, ...local ? [] : [localOnly]];
    await expect(card(page).locator('.tour-aside')).toHaveText(asides);
    await expect(spoken(page)).toHaveText(['Step 1 of 8. ' + drawSteps[0]!.title + '. ' + drawSteps[0]!.body, ...asides].join(' '));
    // The two pictures are drawn once, whatever changes on the card.
    const drawings = () => page.evaluate(() => window.scenariaTestDrawings);
    const before = await drawings();
    await page.locator('.tour-stage .brand').click();
    await expect(status(page)).toHaveText(/^Your turn/);
    expect(await drawings()).toBe(before);
    await button(page, 'Next').click();
    await at(page, 2);
    await expect(status(page)).toHaveText('Paused');
    await expect(spoken(page)).toHaveText('Step 2 of 8. ' + drawSteps[1]!.title + '. ' + drawSteps[1]!.body);
    await expect(card(page).locator('.tour-aside')).toHaveCount(0);
    if (!('generationDisabled' in limits)) return;
    for (let step = 2; step <= 8; step++) await next(page, step);
    await expect(variant(page)).toHaveValue('sample-job-1-result');
  });
}

test('Side by side shows whole titles in a narrow canvas', async ({ page }) => {
  await home(page, { width: 1100, height: 720, reduced: true });
  await start(page);
  for (let step = 1; step < 7; step++) await next(page, step);
  const pad = page.locator('.shape-step[data-view="review"] .shape-pad');
  /** How many rows of light text there are above each room. */
  const titles = () => pad.evaluate(node => {
    if (!(node instanceof HTMLCanvasElement)) throw new Error('Expected the canvas');
    const { width, height } = node;
    const { data } = node.getContext('2d')!.getImageData(0, 0, width, height);
    return [0, width / 2].map(left => {
      const x = Math.round(left + width / 4);
      // The room's plain ground starts below its title.
      let top = 0;
      while (top < height && !(data[4 * (top * width + x - 40)] === 58 && data[4 * (top * width + x - 40) + 3] === 255)) top++;
      let rows = 0;
      for (let y = 0; y < top; y++) {
        for (let at = x - 35; at < x + 35; at++) {
          const i = 4 * (y * width + at);
          if (data[i]! > 180 && data[i + 3]! > 100) { rows++; break; }
        }
      }
      return rows;
    });
  });
  const narrow = await titles();
  // A wide canvas has room for them.
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect.poll(async () => (await pad.boundingBox())!.width).toBeGreaterThan(600);
  const wide = await titles();
  expect(Math.min(...wide)).toBeGreaterThan(7);
  expect(narrow).toEqual(wide);
});
