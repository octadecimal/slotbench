import { expect, test, type Locator, type Page } from '@playwright/test';
import { Session } from '../../studio/home/http.ts';
import { promptSteps } from '../../studio/tours/prompt-steps.ts';
import { homePreview } from '../home-preview.ts';

let demo: Awaited<ReturnType<typeof homePreview>>;
let url: string;
test.beforeAll(async () => {
  demo = await homePreview(0);
  url = demo.server.resolvedUrls!.local[0]!;
});
test.afterAll(async () => { await demo?.server.close(); });

const last = promptSteps.length;
const ending = 'That’s a scene from words';
const typed = 'A harbor at dusk with paper lanterns and an urn';
const stage = (page: Page) => page.locator('.tour-stage');
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const card = (page: Page) => page.getByRole('dialog', { name: 'Prompt to scene tour' });
const status = (page: Page) => card(page).getByRole('status');
const row = (page: Page) => page.getByRole('button', { name: /^Prompt to scene/ });
const heading = (page: Page, name: string) => stage(page).getByRole('heading', { name, level: 1 });
const scenePrompt = (page: Page) => stage(page).getByRole('textbox', { name: 'Scene prompt' });
const ask = (page: Page) => stage(page).getByRole('dialog', { name: 'Build scene from Concept 1?' });
const inspector = (page: Page) => stage(page).getByRole('region', { name: 'Inspector', exact: true });
const field = (page: Page, name: string) => inspector(page).getByRole('spinbutton', { name, exact: true });
const layer = (page: Page, name: string) => inspector(page).getByRole('button', { name, exact: true });
const build = (page: Page) => stage(page).getByRole('button', { name: 'Build Scene', exact: true }).first();
const spin = (page: Page) => stage(page).locator('.spin-button');
const focusInCard = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('.tour-card'));

async function home(page: Page, { width = 1440, height = 900, reduced = true, session = {}, clock = false } = {}) {
  if (clock) await page.clock.install();
  await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
  await page.setViewportSize({ width, height });
  if (Object.keys(session).length) await page.route('**/session', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...Session.parse(await response.json()), ...session } });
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
  // Each sample opens its own Home, once, so the prompt fields that have appeared count the samples.
  await page.evaluate(() => {
    const seen = new Set<Element>();
    window.scenariaTestSamples = () => seen.size;
    new MutationObserver(() => {
      for (const field of document.querySelectorAll('.tour-stage textarea[data-tour="scene-prompt"]')) seen.add(field);
    }).observe(document.body, { childList: true, subtree: true });
  });
  // A blob is a picture the sample holds in memory, so reading it reaches nothing.
  page.on('request', request => {
    if (!request.url().startsWith('blob:')) requests.push(request.method() + ' ' + new URL(request.url()).pathname);
  });
  await row(page).click();
  await expect(status(page)).not.toHaveText('Setting up the sample scene…');
  return async () => {
    expect(errors).toEqual([]);
    expect(requests.filter(request => !/^GET \/(assets\/|session$)/.test(request))).toEqual([]);
    expect(await kept()).toBe(before);
    return page.evaluate(() => window.scenariaTestClicks);
  };
}

const samples = (page: Page) => page.evaluate(() => window.scenariaTestSamples());
const at = (page: Page, number: number) => expect(card(page)).toContainText(number + ' of ' + last);
async function next(page: Page, from: number) {
  await button(page, from === last ? 'Finish' : 'Next').click();
  if (from < last) await at(page, from + 1);
}
const upTo = async (page: Page, step: number) => { for (let from = 1; from < step; from++) await next(page, from); };

/** The card is whole and on screen, and covers neither the bar nor anything it asks a person to use. */
const clear = (page: Page, ...used: Locator[]) => expect(async () => {
  const size = page.viewportSize()!;
  const box = (await card(page).boundingBox())!;
  expect(box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width && box.y + box.height <= size.height).toBe(true);
  for (const control of [button(page, 'Tours'), button(page, 'Exit'), ...used]) {
    const other = (await control.boundingBox())!;
    expect(box.x + box.width <= other.x || other.x + other.width <= box.x || box.y + box.height <= other.y ||
      other.y + other.height <= box.y, String(control)).toBe(true);
  }
}).toPass({ timeout: 5000 });
/** What each step's card asks a person to use as it opens, and so must leave clear. */
const used: ((page: Page) => Locator[])[] = [
  () => [],
  page => [scenePrompt(page)],
  page => [stage(page).getByRole('button', { name: 'Generate concept' })],
  page => [inspector(page)],
  page => [build(page)],
  page => [ask(page)],
  page => [spin(page)],
  page => [layer(page, 'Foreground'), stage(page).locator('.scene-board')],
];

/** The tour clicked these buttons, and its words name what each one is as the app labels it now. */
function named(clicks: string[][]) {
  expect(clicks).toEqual([['3', 'Generate concept'], ['4', 'Exact grid'], ['4', 'Edit'], ['5', 'Build Scene'],
    ['6', 'Confirm build'], ['7', 'Spin'], ['7', 'Stop'], ['8', 'Foreground'], ['8', 'Hide'], ['8', 'Show']]);
  for (const [step, label] of clicks) {
    const { title, body, note, ask: asks } = promptSteps[Number(step) - 1]!;
    expect([title, body, note, asks].join(' ')).toContain(label!);
  }
}

// What the sample holds on arriving at each step after the first: everything the earlier ones did.
const arrived: ((page: Page) => Promise<unknown>)[] = [
  page => expect(scenePrompt(page)).toHaveValue(''),
  page => expect(scenePrompt(page)).toHaveValue(typed),
  async page => {
    await expect(heading(page, 'Concept review')).toBeVisible();
    await expect(stage(page).getByRole('region', { name: 'Chat' })).toContainText(typed);
  },
  async page => {
    for (const [name, value] of [['X', '374'], ['Y', '174'], ['Width', '852'], ['Height', '512']] as const) {
      await expect(field(page, name)).toHaveValue(value);
    }
    await expect(ask(page)).toHaveCount(0);
  },
  page => expect(ask(page).getByRole('button', { name: 'Confirm build' })).toBeEnabled(),
  async page => {
    await expect(stage(page).locator('.workbench-layers .scene-layer > button:first-child')).toHaveCount(5);
    await expect(spin(page)).toBeEnabled();
  },
  async page => {
    await expect(spin(page)).toHaveAttribute('aria-label', 'Spin');
    await expect(button(page, 'Undo')).toBeDisabled();
  },
];
/** The sample after the last step: Foreground is back, and Undo can take that back. */
async function edited(page: Page) {
  await expect(layer(page, 'Foreground')).toHaveAttribute('aria-pressed', 'true');
  await expect(layer(page, 'Foreground')).not.toContainText('Hidden');
  await expect(button(page, 'Hide')).toBeVisible();
  await expect(button(page, 'Undo')).toBeEnabled();
}
async function selfContained(page: Page) {
  await expect(stage(page).locator('a')).toHaveCount(0);
}

test('with reduced motion and only a keyboard, Next goes from a prompt to edited layers at 1100 × 720', async ({ page }) => {
  await home(page, { width: 1100, height: 720 });
  await page.getByLabel('Scene prompt').fill('My own unsent words');
  const finish = await start(page);
  await expect(button(page, 'Play')).toBeFocused();
  await page.keyboard.press('Tab');
  for (const [index, check] of arrived.entries()) {
    await selfContained(page);
    await clear(page, ...used[index]!(page));
    await expect(button(page, 'Next')).toBeFocused();
    await page.keyboard.press('Enter');
    await at(page, index + 2);
    await expect(status(page)).toHaveText('Paused');
    await expect(card(page).getByRole('heading')).toHaveText(promptSteps[index + 1]!.title);
    await check(page);
    // Also as a new page opens, and with the confirmation open.
    await expect(button(page, index === arrived.length - 1 ? 'Finish' : 'Next')).toBeFocused();
  }
  await clear(page, ...used[last - 1]!(page));
  await expect(button(page, 'Finish')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(card(page).getByRole('heading')).toHaveText(ending);
  await expect(card(page)).toContainText('The other tours use a scene with separate props.');
  await expect(page.getByRole('button', { name: /^Next: / })).toHaveCount(0);
  named(await finish());
  await button(page, 'Try it in this sample').click();
  await edited(page);
  await button(page, 'Exit').click();
  await expect(page.getByLabel('Scene prompt')).toHaveValue('My own unsent words');
});

test('at normal motion the tour plays to the end by itself, with focus in its card on every page', async ({ page }) => {
  // Drawing without graphics hardware is slow, and slower on a CI runner.
  test.setTimeout(120_000);
  await page.clock.install();
  await home(page, { reduced: false });
  const finish = await start(page);
  const steps = new Set<string>();
  let asked = false;
  for (let time = 0; time < 300 && !await button(page, 'Try it in this sample').isVisible(); time++) {
    await page.clock.runFor(500);
    steps.add((await card(page).getByRole('heading').textContent())!);
    expect(await focusInCard(page)).toBe(true);
    asked ||= await ask(page).isVisible();
  }
  // The tour can reach its end after the last look.
  steps.add((await card(page).getByRole('heading').textContent())!);
  expect([...steps]).toEqual([...promptSteps.map(step => step.title), ending]);
  expect(asked).toBe(true);
  named(await finish());
  await button(page, 'Try it in this sample').click();
  await edited(page);
});

async function fit(page: Page) {
  await button(page, 'Edit').click();
  for (const [name, value] of [['X', '400'], ['Y', '200'], ['Width', '800'], ['Height', '480']] as const) await field(page, name).fill(value);
}
async function generate(page: Page) {
  await button(page, 'Generate concept').click();
  await expect(heading(page, 'Concept review')).toBeVisible();
}
async function confirm(page: Page) {
  await button(page, 'Confirm build').click();
  await expect(spin(page)).toBeEnabled();
  await expect(stage(page).locator('.scene-board canvas')).toBeVisible();
}
const hide = async (page: Page) => {
  await layer(page, 'Foreground').click();
  await button(page, 'Hide').click();
};

/** Run with the page's time standing still, so that a job can't end before the test has stopped it. */
async function held(page: Page, act: () => Promise<void>) {
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  await act();
  await page.clock.resume();
}

/** Generate the concept, and then act on its review, before the tour has. */
const reviewed = (act: (page: Page) => Promise<unknown>) => async (page: Page) => {
  await generate(page);
  await act(page);
};

// What a person did in a step, on each page, and whether that leaves everything ready for the next one.
// The last item checks, after Next, that what a person made is still there.
const own: [string, number, (page: Page) => Promise<unknown>, boolean, ((page: Page) => Promise<unknown>)?][] = [
  ['typing their own prompt', 2, page => scenePrompt(page).fill('A quiet garden'), true,
    page => expect(scenePrompt(page)).toHaveValue('A quiet garden')],
  ['clearing the prompt', 2, async page => {
    await scenePrompt(page).fill('A garden');
    await scenePrompt(page).fill('');
  }, false],
  ['generating early', 2, async page => {
    await scenePrompt(page).fill('A garden');
    await generate(page);
  }, false],
  ['generating themselves', 3, generate, true],
  ['canceling the concept on its page', 3, page => held(page, async () => {
    await button(page, 'Generate concept').click();
    await button(page, 'Cancel job').click();
    await expect(stage(page).getByText('Cancelled', { exact: true })).toBeVisible();
  }), false],
  ['choosing Edit', 3, reviewed(page => button(page, 'Edit').click()), false],
  ['selecting Foreground, then Done', 3, reviewed(async page => {
    await inspector(page).getByRole('button', { name: /^Foreground/ }).click();
    await button(page, 'Done').click();
  }), false],
  ['collapsing the Inspector', 3, reviewed(page => stage(page).getByRole('button', { name: 'Hide Inspector' }).click()), false],
  ['setting Columns to 0, then Done', 3, reviewed(async page => {
    await button(page, 'Edit').click();
    await field(page, 'Columns').fill('0');
    await button(page, 'Done').click();
  }), false],
  ['opening the confirmation', 3, reviewed(page => build(page).click()), false],
  ['showing Exact grid', 3, reviewed(page => button(page, 'Exact grid').click()), false],
  ['fitting the grid themselves', 4, fit, true, page => expect(field(page, 'X')).toHaveValue('400')],
  ['choosing Edit and no more', 4, page => button(page, 'Edit').click(), false],
  ['fitting the grid and opening the confirmation', 4, async page => {
    await fit(page);
    await build(page).click();
  }, false],
  ['opening the confirmation themselves', 5, page => build(page).click(), true],
  ['confirming early', 5, async page => {
    await build(page).click();
    await confirm(page);
  }, false],
  ['canceling in the confirmation', 6, page => button(page, 'Cancel').click(), false],
  ['building themselves', 6, confirm, true],
  ['canceling on the build page', 6, page => held(page, async () => {
    await button(page, 'Confirm build').click();
    await button(page, 'Cancel job').click();
    await expect(heading(page, 'Build cancelled')).toBeVisible();
  }), false],
  ['building and hiding Foreground', 6, async page => {
    await confirm(page);
    await hide(page);
  }, false],
  ['building and locking Foreground', 6, async page => {
    await confirm(page);
    await button(page, 'Lock Foreground').click();
  }, false],
  ['building and opening History', 6, async page => {
    await confirm(page);
    await button(page, 'History').click();
  }, false],
  ['building and comparing the concept', 6, async page => {
    await confirm(page);
    await button(page, 'Compare concept').click();
  }, false],
  ['building and leaving the reels spinning', 6, async page => {
    await confirm(page);
    await button(page, 'Spin').click();
  }, false],
  ['building and folding Placement', 6, async page => {
    await confirm(page);
    await layer(page, 'Foreground').click();
    await button(page, 'Placement').click();
    await stage(page).locator('.scene-board').press('Escape');
  }, false],
  ['spinning themselves', 7, page => button(page, 'Spin').click(), false],
  ['hiding and showing Foreground themselves', 8, async page => {
    await hide(page);
    await button(page, 'Show').click();
  }, true],
  ['only hiding Foreground', 8, hide, false],
];
for (const [name, step, act, ready, survives] of own) {
  test('Next after ' + name + ' in step ' + step + (ready ? ' goes on with it' : ' starts that step’s result again'), async ({ page }) => {
    await home(page, { clock: name.startsWith('canceling on') || name.startsWith('canceling the concept') });
    const finish = await start(page);
    await upTo(page, step);
    await act(page);
    // The card checks on every frame, so give a wrong answer time to show.
    await page.waitForTimeout(200);
    await expect(status(page)).toHaveText(ready ? /^✓ Done/ : /^Your turn/);
    await next(page, step);
    // Nothing follows the last step, so Finish ends the tour over whatever they did.
    if (step < last) await expect(status(page)).toHaveText('Paused');
    expect(await samples(page)).toBe(ready || step === last ? 1 : 2);
    await survives?.(page);
    for (let number = step + 1; number <= last; number++) await next(page, number);
    await expect(card(page).getByRole('heading')).toHaveText(ending);
    await finish();
  });
}

test('with the confirmation open, the card and bar work, F6 moves between them and Escape cancels it', async ({ page }) => {
  await home(page, { width: 1100, height: 720 });
  await start(page);
  await upTo(page, 6);
  await button(page, 'Play').click();
  await expect(status(page)).toHaveText(/^Playing/);
  await button(page, 'Pause').click();
  await expect(status(page)).toHaveText('Paused');
  await button(page, 'Tours').click();
  await expect(page.getByRole('dialog', { name: 'Tours', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(ask(page)).toBeVisible();

  await button(page, 'Play').focus();
  await page.keyboard.press('F6');
  expect(await ask(page).evaluate(node => node.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('F6');
  expect(await focusInCard(page)).toBe(true);
  await page.keyboard.press('F6');
  await page.keyboard.press('Escape');
  await expect(ask(page)).toHaveCount(0);
  await expect(status(page)).toHaveText(/^Your turn/);
  await next(page, 6);
  await expect(spin(page)).toBeEnabled();

  await button(page, 'Back').click();
  await at(page, 6);
  await expect(ask(page)).toBeVisible();
  await button(page, 'Next').focus();
  await page.keyboard.press('Escape');
  await expect(stage(page)).toHaveCount(0);

  await button(page, 'Tours').click();
  await row(page).click();
  await upTo(page, 6);
  await button(page, 'Exit').click();
  await expect(stage(page)).toHaveCount(0);
});

test('Back and Replay work across the pages', async ({ page }) => {
  await home(page);
  await start(page);
  await upTo(page, 4);
  await button(page, 'Back').click();
  await at(page, 3);
  await expect(status(page)).toHaveText('Paused');
  await expect(scenePrompt(page)).toHaveValue(typed);
  for (let from = 3; from <= last; from++) await next(page, from);
  await button(page, 'Replay').click();
  await at(page, 1);
  await expect(scenePrompt(page)).toHaveValue('');
  await upTo(page, 7);
  await button(page, 'Back').click();
  await at(page, 6);
  await expect(ask(page)).toBeVisible();
});

test('a tour from a real concept review restores it, and its words match the confirmation’s', async ({ page }) => {
  await home(page);
  await page.getByLabel('Scene prompt').fill('A real harbor');
  await button(page, 'Generate concept').click();
  await expect(page.getByRole('heading', { name: 'Concept review' })).toBeVisible();
  await page.getByLabel('Variation request').fill('Unsent words');
  // The app's words for a build that doesn't split, which step 5's note puts plainly. Reread the card if they change.
  await button(page, 'Build Scene').first().click();
  await expect(page.getByRole('dialog').locator('.cr-note').last()).toContainText('Splitting the concept itself works only in the local app for now');
  await expect(page.getByRole('dialog').locator('.cr-note').last()).toContainText('This build paints each layer again from words.');
  await button(page, 'Cancel').click();

  await button(page, 'Tours').click();
  await row(page).click();
  await upTo(page, 6);
  // The same for a build that splits, which steps 5 and 6 explain.
  await expect(ask(page).locator('.cr-note')).toHaveText(['The build splits this picture into layers, so the scene keeps the concept’s look.']);
  await button(page, 'Exit').click();
  await expect(page.getByRole('heading', { name: 'Concept review' })).toBeVisible();
  await expect(page.getByLabel('Variation request')).toHaveValue('Unsent words');
});

for (const [name, session, limits] of [
  ['generation off', { generationDisabled: true }, ['Generation is off for your account, so you can only watch this for now.']],
  // The hosted app’s session doesn’t say that it routes materials locally.
  ['the hosted app', {}, []],
] as const) {
  test('an account with ' + name + ' can watch the tour', async ({ page }) => {
    await home(page, { session });
    await button(page, 'Tours').click();
    await expect(row(page).locator('small')).toHaveText(['From your first prompt to editable layers', ...limits]);
    await row(page).click();
    await expect(status(page)).toHaveText('Paused');
    await expect(card(page).locator('.tour-aside')).toHaveText([...limits]);
    await upTo(page, last);
    await expect(layer(page, 'Foreground')).toBeVisible();
  });
}
