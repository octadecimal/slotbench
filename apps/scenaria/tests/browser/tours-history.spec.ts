import { expect, test, type Page } from '@playwright/test';
import { historySteps } from '../../studio/tours/history-steps.ts';
import { tours } from '../../studio/tours/list.ts';
import { homePreview } from '../home-preview.ts';

let demo: Awaited<ReturnType<typeof homePreview>>;
let url: string;
test.beforeAll(async () => {
  demo = await homePreview(0);
  url = demo.server.resolvedUrls!.local[0]!;
});
test.afterAll(async () => { await demo?.server.close(); });

const last = historySteps.length;
const ending = 'That’s earlier work, found';
const prompt = 'Give the urn a weathered bronze finish';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const card = (page: Page) => page.getByRole('dialog', { name: 'Find earlier work tour' });
const status = (page: Page) => card(page).getByRole('status');
const row = (page: Page) => page.getByRole('button', { name: /^Find earlier work/ });
const chat = (page: Page) => page.getByRole('region', { name: 'Chat', exact: true });
const inspector = (page: Page) => page.getByRole('region', { name: 'Inspector', exact: true });
const find = (page: Page) => page.getByRole('searchbox', { name: 'Find in Chat' });
const results = (page: Page) => page.getByRole('region', { name: 'Find results' });
const found = (page: Page) => page.locator('.tour-stage .conversation-entry.found');
const divider = (page: Page) => page.getByRole('separator', { name: 'Compare scenes' });
const restore = (page: Page) => button(page, 'Restore scene');
const snapshot = (page: Page) => page.getByRole('button', { name: /^Opening layout/ });
const x = (page: Page) => inspector(page).getByRole('spinbutton', { name: 'X', exact: true });
const lock = (page: Page, name: string) => button(page, 'Lock ' + name);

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
const upTo = async (page: Page, step: number) => { for (let from = 1; from < step; from++) await next(page, from); };

/** The tour clicked these buttons, and its words name what each one is as the editor labels it now. */
function named(clicks: string[][]) {
  expect(clicks.map(([step, label]) => [step, label!.includes(prompt) ? 'the match'
    : label!.startsWith('Opening layout') ? 'Opening layout' : label])).toEqual([['2', 'the match'], ['3', 'Stone urn'],
    ['4', 'Compare candidate 1'], ['5', 'Done reviewing'], ['5', 'History'], ['6', 'Opening layout'], ['7', 'Restore scene']]);
  for (const [step, label] of clicks) {
    if (label!.includes(prompt)) continue;
    const { title, body, note, ask } = historySteps[Number(step) - 1]!;
    expect([title, body, note, ask].join(' ')).toContain(label!.startsWith('Opening layout') ? 'Opening layout' : label!);
  }
}

/** The card is whole, on screen, and leaves the highlighted control clear. */
const clear = (page: Page) => expect(async () => {
  const { x, y, width, height } = (await card(page).boundingBox())!;
  const size = page.viewportSize()!;
  expect(x >= 0 && y >= 0 && x + width <= size.width && y + height <= size.height).toBe(true);
  if (await card(page).locator('.tour-pair').count()) return;
  expect(await page.locator('.tour-ring').isVisible()).toBe(true);
  const box = (await page.locator('.tour-ring').boundingBox())!;
  // The ring stands 5 px outside its control, and may be the whole canvas.
  if (box.width < 400) expect(x + width <= box.x || box.x + box.width <= x || y + height <= box.y || box.y + box.height <= y).toBe(true);
}).toPass({ timeout: 5000 });

/** The sample is as the restore leaves it: both props back, the lock kept and nothing to undo. */
async function restored(page: Page) {
  await expect(restore(page)).toHaveCount(0);
  await expect(lock(page, 'Title sign')).toHaveAttribute('aria-pressed', 'true');
  await expect(button(page, 'Undo')).toBeDisabled();
  await expect(button(page, 'Redo')).toBeDisabled();
  await expect(page.getByRole('button', { name: /^Whole scene restored/ })).toBeVisible();
  await button(page, 'Stone urn').click();
  await expect(x(page)).toHaveValue('1405');
  await button(page, 'Right lantern').click();
  await expect(inspector(page).getByRole('spinbutton', { name: 'Y', exact: true })).toHaveValue('345');
}

for (const [width, height] of [[1440, 900], [1100, 720]] as const) {
  test('with reduced motion and only a keyboard, Next restores the scene at ' + width + ' × ' + height, async ({ page }) => {
    await home(page, { width, height, reduced: true });
    const finish = await start(page);
    await expect(button(page, 'Play')).toBeFocused();
    await page.keyboard.press('Tab');
    // What the sample holds on arriving at each step: everything the earlier ones did.
    const after: (() => Promise<unknown>)[] = [
      () => expect(find(page)).toHaveValue(''),
      async () => {
        await expect(find(page)).toHaveValue('bronze');
        await expect(results(page)).toHaveCount(0);
        await expect(found(page)).toContainText(prompt);
        await expect(found(page)).toBeInViewport();
        await expect(button(page, 'Stone urn')).toHaveAttribute('aria-pressed', 'false');
      },
      async () => {
        await expect(button(page, 'Stone urn')).toHaveAttribute('aria-pressed', 'true');
        await expect(x(page)).toHaveValue('1120');
        await expect(button(page, 'Compare candidate 1')).toBeEnabled();
      },
      async () => {
        await expect(divider(page)).toBeVisible();
        await expect(button(page, 'Apply candidate')).toBeEnabled();
      },
      async () => {
        await expect(snapshot(page)).toBeEnabled();
        await expect(button(page, 'Apply candidate')).toHaveCount(0);
      },
      async () => {
        await expect(restore(page)).toBeEnabled();
        await expect(inspector(page)).toContainText('Stone urn · Move to 1405, 750');
        await expect(inspector(page)).not.toContainText('Unlock');
        await expect(lock(page, 'Title sign')).toHaveAttribute('aria-pressed', 'true');
      },
    ];
    for (const [index, check] of after.entries()) {
      await clear(page);
      await expect(button(page, 'Next')).toBeFocused();
      await page.keyboard.press('Enter');
      await at(page, index + 2);
      await expect(status(page)).toHaveText('Paused');
      await expect(card(page).getByRole('heading')).toHaveText(historySteps[index + 1]!.title);
      await check();
    }
    await clear(page);
    await expect(button(page, 'Finish')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(card(page).getByRole('heading')).toHaveText(ending);
    const following = tours[tours.findIndex(({ id }) => id === 'history') + 1];
    await expect(page.getByRole('button', { name: /^Next: / })).toHaveText(following ? ['Next: ' + following.name] : []);
    named(await finish());
    await button(page, 'Try it in this sample').click();
    await restored(page);
  });
}

test('at normal motion the tour plays to the end by itself, and the scene is restored', async ({ page }) => {
  // Drawing without graphics hardware takes about 28 s on two cores, and over 60 s on a slow CI runner.
  test.setTimeout(120_000);
  await page.clock.install();
  await home(page);
  const finish = await start(page);
  const steps = new Set<string>();
  for (let time = 0; time < 200 && !await button(page, 'Try it in this sample').isVisible(); time++) {
    await page.clock.runFor(500);
    const heading = (await card(page).getByRole('heading').textContent())!;
    steps.add(heading);
    expect(await page.evaluate(() => !!document.activeElement?.closest('.tour-card'))).toBe(true);
  }
  // The tour can reach its end after the last look.
  steps.add((await card(page).getByRole('heading').textContent())!);
  expect([...steps]).toEqual([...historySteps.map(step => step.title), ending]);
  named(await finish());
  await button(page, 'Try it in this sample').click();
  await restored(page);
});

const search = async (page: Page, text: string) => {
  await find(page).fill(text);
  await results(page).getByRole('button').first().click();
};
const compare = (page: Page) => button(page, 'Compare candidate 1').click();
const openSnapshot = async (page: Page) => {
  await snapshot(page).click();
  await expect(restore(page)).toBeEnabled();
};
const answer = (page: Page, accept: boolean) => page.once('dialog', dialog => accept ? dialog.accept() : dialog.dismiss());

// What a person did in a step, and whether that leaves everything ready for the next one.
const own: [string, number, (page: Page) => Promise<unknown>, boolean][] = [
  ['finding the prompt themselves', 2, page => search(page, 'Bronze'), true],
  ['opening another prompt', 2, page => search(page, 'lantern'), true],
  ['searching and choosing nothing', 2, page => find(page).fill('bronze'), false],
  ['searching and then leaving the results', 2, async page => {
    await find(page).fill('bronze');
    await find(page).press('Escape');
  }, false],
  ['closing Chat', 2, page => chat(page).getByRole('button', { name: /^Collapse/ }).press('Enter'), false],
  ['opening the match and going back to the latest', 2, async page => {
    await search(page, 'bronze');
    await button(page, 'Back to latest').click();
  }, false],
  // Each of these leaves a later step unable to finish, so opening the prompt after it isn't enough.
  ['locking the urn and then finding the prompt', 2, async page => {
    await button(page, 'Stone urn').click();
    await lock(page, 'Stone urn').click();
    await search(page, 'bronze');
  }, false],
  ['applying the saved result and then finding the prompt', 2, async page => {
    await button(page, 'Stone urn').click();
    await compare(page);
    await button(page, 'Apply candidate').click();
    await search(page, 'bronze');
  }, false],
  ['restoring and then finding the prompt', 2, async page => {
    await button(page, 'History').click();
    await openSnapshot(page);
    answer(page, true);
    await restore(page).click();
    await expect(restore(page)).toHaveCount(0);
    await search(page, 'bronze');
  }, false],
  ['pausing a job and then finding the prompt', 2, async page => {
    await button(page, 'Stone urn').click();
    await page.getByLabel('Refinement prompt').fill('Make it mossy');
    await button(page, 'Generate variant').click();
    await button(page, 'Pause').and(page.locator('.project-info button')).click();
    await expect(button(page, 'Resume')).toBeVisible();
    await search(page, 'bronze');
  }, false],
  ['marking the urn’s cutout and then finding the prompt', 2, async page => {
    await button(page, 'Stone urn').click();
    await button(page, 'Refine cutout').click();
    await expect(page.getByRole('img', { name: 'Mark source' })).toBeVisible();
    await search(page, 'bronze');
  }, false],
  ['selecting another prop', 3, page => button(page, 'Left lantern').click(), false],
  ['selecting the urn and leaving History open', 3, async page => {
    await button(page, 'Stone urn').click();
    await button(page, 'History').click();
  }, false],
  ['locking the urn', 3, async page => {
    await button(page, 'Stone urn').click();
    await lock(page, 'Stone urn').click();
  }, false],
  ['comparing themselves', 4, compare, true],
  ['comparing and then keeping it for later', 4, async page => {
    await compare(page);
    await button(page, 'Done reviewing').click();
  }, false],
  ['comparing the concept instead', 4, page => button(page, 'Compare concept').click(), false],
  ['applying the saved result', 4, async page => {
    await compare(page);
    await button(page, 'Apply candidate').click();
  }, false],
  ['closing the comparison and no more', 5, page => button(page, 'Done reviewing').click(), false],
  ['opening History themselves', 5, async page => {
    await button(page, 'Done reviewing').click();
    await button(page, 'History').click();
    await expect(snapshot(page)).toBeEnabled();
  }, true],
  ['saving a snapshot of their own', 6, async page => {
    await page.getByLabel('Snapshot name').fill('Mine');
    await button(page, 'Save snapshot').click();
    await expect(page.getByRole('button', { name: /^Mine/ })).toBeVisible();
  }, false],
  ['comparing the snapshot themselves', 6, openSnapshot, true],
  ['moving and locking another lantern', 6, async page => {
    await button(page, 'Left lantern').click();
    await x(page).fill('200');
    await x(page).press('Enter');
    await lock(page, 'Left lantern').click();
    await button(page, 'History').click();
    await openSnapshot(page);
  }, false],
  ['moving the locked Title sign', 6, async page => {
    await button(page, 'Title sign').click();
    answer(page, true);
    await x(page).fill('500');
    await x(page).press('Enter');
    await button(page, 'History').click();
    await openSnapshot(page);
  }, false],
  ['unlocking Title sign', 6, async page => {
    await lock(page, 'Title sign').click();
    await openSnapshot(page);
  }, false],
  ['comparing their own edits instead', 6, page => page.getByRole('button', { name: /^Manual edits/ }).click(), false],
  ['leaving History', 6, page => button(page, 'History').click(), false],
  // Nothing follows the last step, so Finish ends the tour over whatever they did.
  ['going back to the list', 7, page => button(page, 'Back to history').click(), false],
  ['canceling the question', 7, async page => {
    answer(page, false);
    await restore(page).click();
    await expect(restore(page)).toBeEnabled();
  }, false],
  ['restoring themselves', 7, async page => {
    answer(page, true);
    await restore(page).click();
    await expect(restore(page)).toHaveCount(0);
  }, true],
  ['locking the urn before restoring', 7, async page => {
    await button(page, 'Back to history').click();
    await lock(page, 'Stone urn').click();
  }, false],
];
for (const [name, step, act, ready] of own) {
  test('Next after ' + name + ' in step ' + step + (ready ? ' goes on with it' : ' starts that step’s result again'), async ({ page }) => {
    await home(page, { reduced: true });
    const finish = await start(page);
    await upTo(page, step);
    await act(page);
    // The card checks on every frame, so give a wrong answer time to show.
    await page.waitForTimeout(200);
    await expect(status(page)).toHaveText(ready ? /^✓ Done/ : /^Your turn/);
    for (let number = step; number <= last; number++) await next(page, number);
    await expect(card(page).getByRole('heading')).toHaveText(ending);
    await finish(!ready && step < last);
    await button(page, 'Try it in this sample').click();
    await expect(lock(page, 'Title sign')).toHaveAttribute('aria-pressed', 'true');
    if (ready || step < last) await expect(button(page, 'Undo')).toBeDisabled();
  });
}

test('Back and Replay from the restored scene start over, and Exit leaves History behind', async ({ page }) => {
  await home(page, { reduced: true });
  await start(page);
  await upTo(page, last);
  answer(page, true);
  await restore(page).click();
  await button(page, 'Back').click();
  await at(page, last - 1);
  await expect(status(page)).toHaveText('Paused');
  await expect(restore(page)).toHaveCount(0);
  await expect(snapshot(page)).toBeEnabled();
  await next(page, last - 1);
  await expect(restore(page)).toBeEnabled();
  await button(page, 'Exit').click();
  await expect(page.locator('.tour-stage')).toHaveCount(0);
});

test('a lock set before restoring stays', async ({ page }) => {
  await home(page, { reduced: true });
  await start(page);
  await upTo(page, 6);
  await lock(page, 'Left lantern').click();
  await openSnapshot(page);
  await expect(status(page)).toHaveText(/^✓ Done/);
  await next(page, 6);
  await next(page, 7);
  await button(page, 'Try it in this sample').click();
  await expect(lock(page, 'Left lantern')).toHaveAttribute('aria-pressed', 'true');
  await expect(lock(page, 'Title sign')).toHaveAttribute('aria-pressed', 'true');
});

test('restoring over a locked prop is refused, as in a project', async ({ page }) => {
  await home(page, { reduced: true });
  await start(page);
  await upTo(page, 6);
  await lock(page, 'Stone urn').click();
  await openSnapshot(page);
  await expect(status(page)).toHaveText(/^Your turn/);
  answer(page, true);
  await restore(page).click();
  await expect(page.getByText('Change the affected locks before restoring.')).toBeVisible();
  await button(page, 'Stone urn').click();
  await expect(x(page)).toHaveValue('1120');
});

for (const generationDisabled of [false, true]) {
  test('an account with generation ' + (generationDisabled ? 'off' : 'on') + ' watches the tour and hears no limit', async ({ page }) => {
    await home(page, { reduced: true, generationDisabled });
    await button(page, 'Tours').click();
    await expect(row(page).locator('small')).toHaveText(['Search Chat and restore from History']);
    await row(page).click();
    await expect(status(page)).toHaveText('Paused');
    await expect(card(page).locator('.tour-aside')).toHaveCount(0);
    for (let step = 1; step <= last; step++) await next(page, step);
    await expect(card(page).getByRole('heading')).toHaveText(ending);
  });
}
