import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { corner, cutoutSteps, strip } from '../../studio/tours/cutout-steps.ts';
import { tours } from '../../studio/tours/list.ts';
import { homePreview } from '../home-preview.ts';

let demo: Awaited<ReturnType<typeof homePreview>>;
let url: string;
test.beforeAll(async () => {
  demo = await homePreview(0);
  url = demo.server.resolvedUrls!.local[0]!;
});
test.afterAll(async () => { await demo?.server.close(); });

const last = cutoutSteps.length;
const ending = 'That’s a clean edge';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const card = (page: Page) => page.getByRole('dialog', { name: 'Fix a cutout tour' });
const status = (page: Page) => card(page).getByRole('status');
const row = (page: Page) => page.getByRole('button', { name: /^Fix a cutout/ });
const variant = (page: Page) => page.getByLabel('Artwork variant');
const slider = (page: Page, name: 'Zoom' | 'Radius') => page.getByRole('slider', { name: new RegExp('^' + name) });
const divider = (page: Page) => page.getByRole('separator', { name: 'Compare scenes' });
const overlay = (page: Page) => page.getByRole('img', { name: 'Mark source' });
const inspector = (page: Page) => page.getByRole('region', { name: 'Inspector', exact: true });
/** Every stroke on the source, with one that is still being drawn. */
const strokes = (page: Page) => overlay(page).locator('polyline').evaluateAll(lines => lines.map(line => ({
  mode: line.getAttribute('stroke') === '#4cf7ca' ? 'keep' : 'remove', width: Number(line.getAttribute('stroke-width')),
  points: line.getAttribute('points')!.split(' ').map(point => point.split(',').map(Number)) })));
const kinds = async (page: Page) => (await strokes(page)).map(({ mode }) => mode);

async function home(page: Page, { width = 1440, height = 900, reduced = false, generationDisabled = false } = {}) {
  await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
  await page.setViewportSize({ width, height });
  if (generationDisabled) await page.route('**/session', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), generationDisabled } });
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
    Object.assign(window, { clicks });
    addEventListener('click', ({ isTrusted, target }) => {
      const control = !isTrusted && target instanceof Element && target.closest('.tour-stage button');
      if (!control) return;
      const step = document.querySelector('.tour-count')!.textContent!.match(/(\d+) of/)![1]!;
      clicks.push([step, control.getAttribute('aria-label') ?? control.textContent!]);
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
    return page.evaluate(() => (window as unknown as { clicks: string[][] }).clicks);
  };
}
const at = (page: Page, number: number) => expect(card(page)).toContainText(number + ' of ' + last);
async function next(page: Page, from: number) {
  await button(page, from === last ? 'Finish' : 'Next').click();
  if (from < last) await at(page, from + 1);
}

/** The tour clicked these buttons, and its words name each one as the editor labels it now. */
function named(clicks: string[][]) {
  expect(clicks).toEqual([['2', 'Inspect Right lantern'], ['4', 'Refine cutout'], ['5', 'Remove'], ['6', 'Keep'],
    ['7', 'Refine marked area'], ['8', 'Compare candidate 1'], ['8', 'Isolated'], ['8', 'In scene'], ['9', 'Apply candidate']]);
  for (const [step, label] of clicks) {
    const { title, body, note, ask } = cutoutSteps[Number(step) - 1]!;
    expect([title, body, note, ask].join(' ').toLowerCase()).toContain(label!.toLowerCase());
  }
}

/** The card is whole, on screen, and leaves the highlighted control and the canvas clear. */
const clear = (page: Page) => expect(async () => {
  const { x, y, width, height } = (await card(page).boundingBox())!;
  const size = page.viewportSize()!;
  expect(x >= 0 && y >= 0 && x + width <= size.width && y + height <= size.height).toBe(true);
  if (await card(page).locator('.tour-pair').count()) return;
  expect(await page.locator('.tour-ring').isVisible()).toBe(true);
  for (const item of await page.locator('.tour-ring, .scene-board').all()) {
    const box = await item.boundingBox();
    if (box) expect(x + width <= box.x || box.x + box.width <= x || y + height <= box.y || box.y + box.height <= y).toBe(true);
  }
}).toPass({ timeout: 5000 });

/** Both of the tour's marks are where it means to draw them, whatever size the canvas has. */
async function marked(page: Page, count: 1 | 2) {
  const drawn = await strokes(page);
  expect(drawn.map(({ mode, width }) => [mode, width])).toEqual([['remove', 20], ['keep', 20]].slice(0, count));
  for (const [index, path] of [strip, corner].slice(0, count).entries()) {
    const { points } = drawn[index]!;
    for (const [point, place] of [[points[0]!, path[0]!], [points.at(-1)!, path.at(-1)!]] as const) {
      expect(Math.hypot(point[0]! - place.x, point[1]! - place.y)).toBeLessThan(1);
    }
  }
}

/** What the canvas shows at a place in the 1600 × 900 scene. */
async function color(page: Page, x: number, y: number) {
  const { data, info } = await sharp(await page.locator('.scene-board canvas').screenshot()).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const index = 3 * (Math.floor(info.height * y / 900) * info.width + Math.floor(info.width * x / 1600));
  return [...data.subarray(index, index + 3)];
}

for (const [columns, rows] of [[1440, 900], [1100, 720]] as const) {
  test('with reduced motion and only a keyboard, Next repairs the edge at ' + columns + ' × ' + rows, async ({ page }) => {
    await home(page, { width: columns, height: rows, reduced: true });
    const finish = await start(page);
    await expect(button(page, 'Play')).toBeFocused();
    await page.keyboard.press('Tab');
    // What the sample holds on arriving at each step: everything the earlier ones did.
    const after: (() => Promise<unknown>)[] = [
      () => expect(button(page, 'Right lantern')).toHaveAttribute('aria-pressed', 'false'),
      async () => {
        await expect(button(page, 'Right lantern')).toHaveAttribute('aria-pressed', 'true');
        await expect(page.getByText('Concept / Scene', { exact: true })).toBeVisible();
      },
      () => expect(button(page, 'Refine cutout')).toBeEnabled(),
      async () => {
        await expect(overlay(page)).toBeVisible();
        expect(await strokes(page)).toEqual([]);
      },
      () => marked(page, 1),
      () => marked(page, 2),
      async () => {
        await expect(overlay(page)).toHaveCount(0);
        await expect(button(page, 'Compare candidate 1')).toBeEnabled();
        await expect(variant(page)).toHaveValue('right-1');
      },
      async () => {
        await expect(divider(page)).toBeVisible();
        await expect(button(page, 'In scene')).toHaveAttribute('aria-pressed', 'true');
      },
    ];
    for (const [index, check] of after.entries()) {
      await clear(page);
      await expect(button(page, 'Next')).toBeFocused();
      await page.keyboard.press('Enter');
      await at(page, index + 2);
      await expect(status(page)).toHaveText('Paused');
      await expect(card(page).getByRole('heading')).toHaveText(cutoutSteps[index + 1]!.title);
      await check();
    }
    await clear(page);
    await expect(button(page, 'Finish')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(card(page).getByRole('heading')).toHaveText(ending);
    await expect(variant(page)).toHaveValue('sample-job-1-result');
    const following = tours[tours.findIndex(({ id }) => id === 'cutout') + 1];
    await expect(page.getByRole('button', { name: /^Next: / })).toHaveText(following ? ['Next: ' + following.name] : []);
    named(await finish());
  });
}

test('at normal motion the tour plays to the end by itself, and the edge is clean', async ({ page }) => {
  // Drawing without graphics hardware takes about 20 s on two cores, and the CI runner is slower.
  test.setTimeout(60_000);
  await page.clock.install();
  await home(page);
  const finish = await start(page);
  // Every length of both strokes, because a slow machine misses most of them between two looks.
  await page.evaluate(() => {
    const lengths: Record<string, Set<number>> = {};
    Object.assign(window, { lengths });
    new MutationObserver(changes => {
      for (const { target } of changes) if ((target as Element).matches('.live-marks polyline')) {
        const mode = (target as Element).getAttribute('stroke') === '#4cf7ca' ? 'keep' : 'remove';
        (lengths[mode] ??= new Set()).add((target as Element).getAttribute('points')!.split(' ').length);
      }
    }).observe(document, { subtree: true, attributeFilter: ['points'] });
  });
  const steps = new Set<string>();
  for (let time = 0; time < 200 && !await button(page, 'Try it in this sample').isVisible(); time++) {
    await page.clock.runFor(500);
    const heading = (await card(page).getByRole('heading').textContent())!;
    if (!steps.has(heading) && heading !== ending) await clear(page);
    steps.add(heading);
    expect(await page.evaluate(() => !!document.activeElement?.closest('.tour-card'))).toBe(true);
  }
  // The tour can reach its end after the last look.
  steps.add((await card(page).getByRole('heading').textContent())!);
  expect([...steps]).toEqual([...cutoutSteps.map(step => step.title), ending]);
  // The end card moves to the middle, over the canvas.
  await expect(async () => {
    const { x, y, width, height } = (await card(page).boundingBox())!;
    expect(Math.abs(x + width / 2 - 720)).toBeLessThan(1);
    expect(Math.abs(y + height / 2 - 450)).toBeLessThan(1);
  }).toPass({ timeout: 5000 });
  // The strokes grew as the cursor moved.
  const lengths = await page.evaluate(() => Object.entries((window as unknown as { lengths: Record<string, Set<number>> }).lengths)
    .map(([mode, { size }]) => [mode, size] as const));
  expect(lengths.map(([mode]) => mode)).toEqual(['remove', 'keep']);
  for (const [, count] of lengths) expect(count).toBeGreaterThan(20);
  await expect(variant(page)).toHaveValue('sample-job-1-result');
  named(await finish());

  // The sample can be marked again, from the edge that was just repaired.
  await button(page, 'Try it in this sample').click();
  await button(page, 'Refine cutout').click();
  await overlay(page).click();
  await button(page, 'Refine marked area').click();
  await page.clock.runFor(4000);
  await button(page, 'Compare candidate 2').click();
  await button(page, 'Apply candidate').click();
  await expect(variant(page)).toHaveValue('sample-job-2-result');
});

/** A place in the source picture, on the page now. */
const place = (page: Page, x: number, y: number) => overlay(page).evaluate((node, [x, y]) => {
  const point = new DOMPoint(x, y).matrixTransform((node.querySelector('g') as SVGGElement).getScreenCTM()!);
  return [point.x, point.y] as const;
}, [x, y]);
async function draw(page: Page, path: readonly { x: number; y: number }[]) {
  await page.mouse.move(...await place(page, path[0]!.x, path[0]!.y));
  await page.mouse.down();
  for (const { x, y } of path.slice(1)) await page.mouse.move(...await place(page, x, y), { steps: 5 });
  await page.mouse.up();
}

/** Play up to the step that removes the strip, then stop time in the middle of its stroke. */
async function midStroke(page: Page) {
  // It plays at normal motion, which takes several times longer on a busy machine.
  test.setTimeout(60_000);
  await page.clock.install();
  await home(page);
  await start(page);
  for (let step = 1; step < 5; step++) {
    await expect(button(page, 'Next')).toBeEnabled();
    await next(page, step);
  }
  // Well before the stroke, and far enough ahead that a slow machine isn't past it already.
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000);
  await expect(async () => {
    await page.clock.runFor(100);
    expect((await strokes(page))[0]?.points.length).toBeGreaterThan(10);
  }).toPass({ intervals: [10] });
  await expect(button(page, 'Undo mark')).toBeDisabled();
}

test('a real press cancels the tour’s stroke, and leaves only the real one', async ({ page }) => {
  await midStroke(page);
  await draw(page, [{ x: 1375, y: 490 }, { x: 1372, y: 540 }]);
  await page.clock.resume();
  await expect(status(page)).toHaveText(/^✓ Done/);
  const [mark, ...others] = await strokes(page);
  expect(others).toEqual([]);
  expect(Math.hypot(mark!.points[0]![0]! - 1375, mark!.points[0]![1]! - 490)).toBeLessThan(2);
  await expect(page.locator('.tour-cursor')).toBeHidden();
  // Nothing else is left to take back.
  await button(page, 'Undo mark').click();
  expect(await strokes(page)).toEqual([]);
  await expect(status(page)).toHaveText(/^Your turn/);
  await expect(button(page, 'Undo mark')).toBeDisabled();
});

for (const leave of ['a press elsewhere', 'a key', 'Next', 'Exit'] as const) {
  test('a paused stroke leaves no mark on ' + leave, async ({ page }) => {
    await midStroke(page);
    await card(page).getByRole('button', { name: 'Pause', exact: true }).click();
    await page.clock.resume();
    // It waits, still held, for as long as the tour is paused.
    expect(await kinds(page)).toEqual(['remove']);
    if (leave === 'Exit') {
      await button(page, 'Exit').click();
      await expect(page.locator('.tour-stage')).toHaveCount(0);
    } else if (leave === 'Next') {
      await next(page, 5);
      await expect(status(page)).toHaveText('Playing. Click in the editor to take over.');
      await marked(page, 1);
    } else {
      if (leave === 'a key') {
        await page.keyboard.press('F6');
        await page.keyboard.press('ArrowRight');
      } else await page.getByText('Radius · 10 source px').click({ position: { x: 5, y: 5 } });
      await expect(status(page)).toHaveText(/^Your turn/);
      expect(await strokes(page)).toEqual([]);
      await draw(page, strip);
      await expect(status(page)).toHaveText(/^✓ Done/);
      expect(await kinds(page)).toEqual(['remove']);
    }
  });
}

test('a real stroke still splits where it leaves the source, and ends outside it', async ({ page }) => {
  await home(page, { reduced: true });
  await start(page);
  for (let step = 1; step < 5; step++) await next(page, step);
  const [x, y] = await place(page, 1580, 500);
  const [outside] = await place(page, 1630, 500);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(outside, y, { steps: 6 });
  await page.mouse.move(x, y + 20, { steps: 6 });
  expect(await strokes(page)).toHaveLength(2);
  await page.mouse.move(outside, y + 20, { steps: 6 });
  await page.mouse.up();
  expect(await strokes(page)).toHaveLength(2);
  await expect(button(page, 'Undo mark')).toBeEnabled();
  // Moving on without a press draws nothing.
  await page.mouse.move(x, y + 40, { steps: 6 });
  expect(await strokes(page)).toHaveLength(2);
});

const refine = async (page: Page) => {
  await button(page, 'Refine marked area').click();
  await expect(button(page, 'Compare candidate 1')).toBeVisible();
};
const compare = (page: Page) => page.getByRole('button', { name: /^Compare Right lantern/ }).press('Enter');
// What a person did in a step, and whether that leaves everything ready for the next one.
const own: [string, number, (page: Page) => Promise<unknown>, boolean][] = [
  ['opening the flag from Chat', 2, compare, true],
  ['selecting the lantern alone', 2, page => button(page, 'Right lantern').click(), false],
  ['closing the comparison', 3, page => inspector(page).getByRole('button', { name: 'Done reviewing' }).click(), true],
  ['marking the other lantern', 4, async page => {
    await button(page, 'Left lantern').click();
    await button(page, 'Refine cutout').click();
  }, false],
  ['a closer look and a wider brush', 5, async page => {
    await button(page, 'Remove').click();
    await draw(page, strip);
    await slider(page, 'Zoom').press('End');
    await slider(page, 'Radius').press('End');
  }, true],
  ['a Keep mark instead of a Remove mark', 5, page => draw(page, strip), false],
  ['a mark they undid', 5, async page => {
    await button(page, 'Remove').click();
    await draw(page, strip);
    await button(page, 'Undo mark').click();
  }, false],
  ['a second Remove mark', 6, page => draw(page, corner), false],
  ['a Keep mark of their own', 6, async page => {
    await button(page, 'Keep').click();
    await draw(page, [{ x: 1405, y: 500 }, { x: 1405, y: 530 }]);
  }, true],
  ['refining early', 6, refine, false],
  ['refining themselves', 7, refine, true],
  ['refining they canceled', 7, async page => {
    await button(page, 'Refine marked area').click();
    await page.getByRole('button', { name: /^Cancel/ }).first().click();
  }, false],
  ['rebuilding the lantern instead', 7, async page => {
    await inspector(page).getByRole('button', { name: 'Done reviewing' }).click();
    await button(page, 'Retry element').click();
    await expect(page.getByText('This sample has no result ready for that request on Right lantern. Nothing changed.')).toBeVisible();
  }, false],
  ['refining again', 8, async page => {
    await button(page, 'Refine cutout').click();
    await draw(page, strip);
    await button(page, 'Refine marked area').click();
    await expect(button(page, 'Compare candidate 2')).toBeVisible();
    await button(page, 'Compare candidate 2').click();
  }, true],
  ['applying early', 8, async page => {
    await button(page, 'Compare candidate 1').click();
    await button(page, 'Apply candidate').click();
    await expect(variant(page)).toHaveValue('sample-job-1-result');
  }, false],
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
    for (let number = step; number <= last; number++) {
      await next(page, number);
      // The tour's own marks are drawn in view, whatever a person did to the view.
      if (number === 5) {
        await expect(slider(page, 'Zoom')).toHaveValue(ready && step === 5 ? '5' : '2');
      }
      if (number === 6) await expect(slider(page, 'Zoom')).toHaveValue('2');
    }
    await expect(card(page).getByRole('heading')).toHaveText(ending);
    await expect(variant(page)).toHaveValue(/^sample-job-\d-result$/);
    await finish(!ready);
  });
}

test('a new sample waits for its canvas before the tour works on it', async ({ page }) => {
  await home(page, { reduced: true });
  const finish = await start(page);
  for (let step = 1; step < 5; step++) await next(page, step);
  // The editor names the canvas once it can draw. On a slow machine that comes well after the rest of the sample.
  await page.evaluate(() => {
    const seen = new Set([document.querySelector('.tour-stage [data-tour="board"]')]);
    new MutationObserver(() => {
      const board = document.querySelector('.tour-stage [data-tour="board"]');
      if (!board || seen.has(board)) return;
      seen.add(board);
      board.removeAttribute('data-tour');
      setTimeout(() => { board.setAttribute('data-tour', 'board'); }, 500);
    }).observe(document.body, { subtree: true, childList: true, attributeFilter: ['data-tour'] });
  });
  // Going back rebuilds the sample, and drags its divider at once.
  await button(page, 'Back').click();
  await at(page, 4);
  await expect(status(page)).toHaveText('Paused');
  await expect(divider(page)).toBeVisible();
  await finish(true);
});

test('the applied edge shows the sea beside the tassel, and Undo brings the strip back', async ({ page }) => {
  await home(page, { reduced: true });
  await start(page);
  // Beside the lowered tassel, over the horizon.
  const spot = [1370, 625] as const;
  const rough = await color(page, ...spot);
  for (let step = 1; step <= last; step++) await next(page, step);
  await expect(variant(page)).toHaveValue('sample-job-1-result');
  await expect.poll(() => color(page, ...spot)).not.toEqual(rough);
  await button(page, 'Undo').click();
  await expect(variant(page)).toHaveValue('right-1');
  await expect.poll(() => color(page, ...spot)).toEqual(rough);
});

for (const generationDisabled of [false, true]) {
  test('an account with generation ' + (generationDisabled ? 'off sees and hears that it can only watch' : 'on hears no limit'), async ({ page }) => {
    const limits = generationDisabled ? ['Generation is off for your account, so you can only watch this for now.'] : [];
    await home(page, { reduced: true, generationDisabled });
    await button(page, 'Tours').click();
    await expect(row(page).locator('small')).toHaveText(['Repair an edge that was cut badly', ...limits]);
    await row(page).click();
    await expect(status(page)).toHaveText('Paused');
    await expect(card(page).locator('.tour-aside')).toHaveText(limits);
    await expect(card(page).locator('[aria-live]')).toHaveText(['Step 1 of ' + last + '. ' + cutoutSteps[0]!.title + '. ' + cutoutSteps[0]!.body, ...limits].join(' '));
    if (!generationDisabled) return;
    for (let step = 1; step <= last; step++) await next(page, step);
    await expect(variant(page)).toHaveValue('sample-job-1-result');
  });
}
