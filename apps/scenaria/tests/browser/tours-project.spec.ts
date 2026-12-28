import { Session } from '../../studio/home/http.ts';
import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { editScene, openScene } from '../../../../libs/scenaria/revisions/index.ts';
import type { Change } from '../../studio/scene/revisions.ts';
import { homePreview } from '../home-preview.ts';
import { redesignPreview } from '../redesign-preview.ts';
import { expectTurning, glimpse } from './reels-page.ts';

type Stack = Awaited<ReturnType<typeof redesignPreview>>;
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const card = (page: Page) => page.getByRole('dialog', { name: 'Redesign a prop tour' });
const row = (page: Page) => page.getByRole('button', { name: /^Redesign a prop/ });
const note = (page: Page) => page.getByRole('dialog', { name: 'Tours', exact: true }).getByRole('status');
const saved = (page: Page) => expect(page.locator('.workbench-bar').getByText('Saved', { exact: true })).toBeVisible();
const lazy = /\/assets\/(Tour-|saffron)/;
const saving = 'Saving your changes…';
const unsaved = 'Your last change isn’t saved yet. Save it, then start a tour.';

const scene = (stack: Stack) => {
  const document = stack.db.read(tx => openScene(tx, stack.scope).scene);
  if (document.state !== 'built') throw new Error('Expected a built fixture scene');
  return document;
};
const lock = (stack: Stack, id: string) => scene(stack).hierarchy.elements.find(e => e.id === id)!.lock;
const pose = (stack: Stack) => scene(stack).layouts.landscape.placements.left!;
/** The same artist changes the scene in another tab. */
function elsewhere(stack: Stack, change: Change) {
  const command = { ...change, commandId: crypto.randomUUID(), expectedRevision: scene(stack).revisionId };
  stack.db.write(tx => editScene(tx, stack.scope, command, { actor: 'artist' }));
}

async function signIn(page: Page, url: string) {
  await page.goto(url);
  await page.getByLabel('Username').fill('artist');
  await page.getByLabel('Password').fill('test');
  await button(page, 'Sign in').click();
}

async function withLantern(page: Page, run: (stack: Stack) => Promise<void>, size = { width: 1440, height: 900 }) {
  const stack = await redesignPreview(0, undefined, 'default-routing');
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize(size);
    await signIn(page, stack.origin);
    await page.getByRole('button', { name: /Redesign baseline/ }).click();
    await button(page, 'Left lantern').click();
    await saved(page);
    await run(stack);
  } finally { await stack.close(); }
}

/** Hold every request that matches until it is let go. Once all are, later ones pass. */
async function hold(page: Page, match: string | RegExp, settle = (route: Route) => route.continue()) {
  const held: PromiseWithResolvers<void>[] = [];
  let open = false;
  await page.route(match, async route => {
    if (open) return route.continue();
    const turn = Promise.withResolvers<void>();
    held.push(turn);
    await turn.promise;
    await settle(route);
  });
  return { count: () => held.length, next: () => held.shift()!.resolve(),
    all: () => { open = true; held.forEach(turn => turn.resolve()); } };
}

async function choose(page: Page) {
  await button(page, 'Tours').click();
  await row(page).click();
}
/** The tour is up, and the project it covers had saved everything. */
async function covered(page: Page) {
  await expect(card(page)).toBeVisible();
  await expect(page.locator('.workbench-bar .app-status').first()).toHaveText(/Saved/);
}
/** Still in the project, with this message. */
async function waits(page: Page, text: string) {
  await expect(note(page)).toHaveText(text);
  await page.waitForTimeout(200);
  await expect(note(page)).toHaveText(text);
  await expect(card(page)).toHaveCount(0);
}
/** Leave the tour. The project comes back painted, and says nothing on the way. */
async function exit(page: Page) {
  await page.evaluate(() => {
    const alerts: string[] = [];
    window.scenariaTestAlerts = alerts;
    new MutationObserver(() => {
      for (const alert of document.querySelectorAll('[role="alert"]')) {
        if (alert.checkVisibility()) alerts.push(alert.textContent);
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  await button(page, 'Exit').click();
  await expect(card(page)).toHaveCount(0);
  await expect(button(page, 'Tours')).toBeFocused();
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.scenariaTestAlerts)).toEqual([]);
}
const canvas = (page: Page) => page.locator('.scene-board canvas').filter({ visible: true }).screenshot();
/** Press on a control and hold, `from` a place in it, given as shares of its size. */
async function grab(page: Page, control: Locator, from = 0.5) {
  const { x, y, width, height } = (await control.boundingBox())!;
  const at = { x: x + width * from, y: y + height * from };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 30, at.y + 20, { steps: 4 });
}
/** Start a tour from the keyboard, with the mouse still held. */
async function startHeld(page: Page) {
  await button(page, 'Tours').press('Enter');
  await row(page).press('Enter');
  await waits(page, 'Finish your drag to start the tour.');
}

for (const [width, height] of [[1440, 900], [1100, 720]] as const) {
  test('a tour from a project leaves it as it was at ' + width + ' × ' + height, async ({ page }) => {
    const requests: string[] = [];
    page.on('request', request => requests.push(request.url()));
    await withLantern(page, async stack => {
      const prompt = page.getByLabel('Refinement prompt');
      const bare = await canvas(page);
      await button(page, 'Hide').click();
      await expect.poll(() => pose(stack).visible).toBe(false);
      await expect.poll(async () => (await canvas(page)).equals(bare)).toBe(false);
      const painted = await canvas(page);
      await prompt.fill('Unsent words');
      expect(requests.filter(url => lazy.test(url))).toEqual([]);

      // Below 1100 px the menu says why no tour can start.
      await page.setViewportSize({ width: 1099, height });
      await button(page, 'Tours').focus();
      await page.keyboard.press('Enter');
      await expect(note(page)).toHaveText('Tours need a window at least 1100 px wide. Widen this window to start one.');
      await expect(row(page)).toBeDisabled();
      await page.keyboard.press('Escape');
      await expect(button(page, 'Tours')).toBeFocused();
      await page.setViewportSize({ width, height });
      await button(page, 'Tours').focus();
      // The whole bar still fits.
      const bar = page.locator('.workbench-bar');
      expect(await bar.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
      await expect(button(page, 'Sign out')).toBeInViewport({ ratio: 1 });
      await expect(button(page, 'Undo')).toBeInViewport({ ratio: 1 });

      // At one size, the reels are spinning when the tour hides them.
      const spins = width === 1440;
      if (spins) {
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        const still = await glimpse(page);
        await button(page, 'Spin').click();
        await expectTurning(page, still);
        await button(page, 'Tours').focus();
      }
      await page.keyboard.press('Enter');
      await expect(button(page, 'Play all')).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(row(page)).toBeFocused();
      await page.keyboard.press('Enter');
      await covered(page);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await expect(prompt).toBeHidden();
      // The covered project asks for nothing. A change made elsewhere waits for its return.
      const quiet = requests.length;
      elsewhere(stack, { target: 'right', edit: { type: 'SetLock', lock: 'all' } });
      await button(page, 'Next').click();
      await expect(page.getByText('Step 2 of 8', { exact: true })).toBeVisible();
      expect(requests.slice(quiet).filter(url => url.includes('/projects/'))).toEqual([]);

      if (spins) await page.emulateMedia({ reducedMotion: 'no-preference' });
      await exit(page);
      if (spins) {
        // They carry on with the new canvas, and still stop on the saved scene.
        await expectTurning(page, await glimpse(page));
        await button(page, 'Stop').click();
      }
      await expect.poll(async () => (await canvas(page)).equals(painted)).toBe(true);
      await expect(button(page, 'Spin')).toBeEnabled();
      await expect(prompt).toHaveValue('Unsent words');
      await expect(button(page, 'Left lantern')).toHaveAttribute('aria-pressed', 'true');
      await expect(button(page, 'Lock Right lantern')).toHaveText('all');
      // Undo still knows the edit from before the tour, and it saves.
      await button(page, 'Undo').click();
      await expect.poll(() => pose(stack).visible).toBe(true);
      await saved(page);
      expect(lock(stack, 'right')).toBe('all');
    }, { width, height });
  });
}

test('a mark and a drawing are still there after a tour', async ({ page }) => {
  await withLantern(page, async stack => {
    await button(page, 'Refine cutout').click();
    const overlay = page.getByRole('img', { name: 'Mark source' });
    const { x, y, width, height } = (await overlay.boundingBox())!;
    await page.mouse.move(x + width / 3, y + height / 3);
    await page.mouse.down();
    await page.mouse.move(x + width / 2, y + height / 2, { steps: 4 });
    await page.mouse.up();
    const mark = overlay.locator('polyline').first();
    const points = (await mark.getAttribute('points'))!;
    expect(points.length).toBeGreaterThan(10);
    await choose(page);
    await covered(page);
    await exit(page);
    await expect(mark).toHaveAttribute('points', points);
    await expect(button(page, 'Undo mark')).toBeEnabled();
    await button(page, 'Done reviewing').click();

    await page.getByLabel('Refinement prompt').fill('Make the base much wider with two steps');
    await button(page, 'Draw the change').click();
    await expect(button(page, 'Stretch')).toBeFocused();
    await page.getByLabel(/^Width/).press('ArrowRight');
    const drawn = page.getByText('1 change drawn. Takes about 20 seconds.');
    await expect(drawn).toBeVisible();
    const pad = () => page.locator('.shape-pad').evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
    const picture = await pad();
    await choose(page);
    await covered(page);
    elsewhere(stack, { target: 'right', edit: { type: 'SetLock', lock: 'all' } });
    await exit(page);
    await expect(drawn).toBeVisible();
    await expect.poll(pad).toBe(picture);
    await expect(button(page, 'Lock Right lantern')).toHaveText('all');
    // The drawing can still be kept, and one more edit saves.
    await button(page, 'Save for later').click();
    await button(page, 'Lock Right lantern').click();
    await expect.poll(() => lock(stack, 'right')).toBeUndefined();
  });
});

test('a tour waits for a slow save, and for each edit made meanwhile', async ({ page }) => {
  await withLantern(page, async stack => {
    const saves = await hold(page, '**/scene/commands');
    await button(page, 'Hide').click();
    await choose(page);
    await waits(page, saving);
    // The keyboard can leave the menu open and go on editing.
    await button(page, 'Lock Right lantern').press('Enter');
    saves.next();
    await expect.poll(saves.count).toBe(1);
    expect(pose(stack).visible).toBe(false);
    await waits(page, saving);

    // One more arrives while the tour loads.
    const files = await hold(page, lazy);
    saves.next();
    await expect(note(page)).toHaveText('Loading the tour…');
    expect(lock(stack, 'right')).toBe('all');
    await button(page, 'Lock Right lantern').press('Enter');
    await expect.poll(saves.count).toBe(1);
    files.all();
    await waits(page, saving);
    saves.all();
    await covered(page);
    expect(lock(stack, 'right')).toBeUndefined();
    await exit(page);
    await expect(button(page, 'Undo')).toBeEnabled();
  });
});

test('a value still being typed becomes an edit, and saves, before a tour hides it', async ({ page }) => {
  await withLantern(page, async stack => {
    const files = await hold(page, lazy);
    await choose(page);
    await expect(note(page)).toHaveText('Loading the tour…');
    const field = page.getByRole('spinbutton', { name: 'X', exact: true });
    await field.focus();
    await field.fill('123');
    const saves = await hold(page, '**/scene/commands');
    files.all();
    await waits(page, saving);
    expect(pose(stack).position.x).not.toBe(123);
    saves.all();
    await covered(page);
    expect(pose(stack).position.x).toBe(123);
    await exit(page);
    await expect(field).toHaveValue('123');
  });
});

test('a tour waits for a drag, and a reload loses nothing', async ({ page }) => {
  await withLantern(page, async stack => {
    const dialogs: string[] = [];
    page.on('dialog', async dialog => { dialogs.push(dialog.type()); await dialog.accept(); });
    await grab(page, page.locator('.scene-box'));
    // A busy page gets this release and the next press together. The new press still counts.
    await page.evaluate(() => { setTimeout(() => { for (const end = performance.now() + 400; performance.now() < end;); }); });
    await Promise.all([page.mouse.up(), page.mouse.down()]);
    await page.mouse.move(400, 400, { steps: 4 });
    await saved(page);
    const { x } = pose(stack).position;
    await startHeld(page);
    expect(pose(stack).position.x).toBe(x);
    // The move it becomes is saved first, like any other edit.
    const saves = await hold(page, '**/scene/commands');
    expect(saves.count()).toBe(0);
    await page.mouse.up();
    await expect.poll(saves.count).toBe(1);
    await waits(page, saving);
    saves.all();
    await covered(page);
    const moved = pose(stack).position.x;
    expect(moved).not.toBe(x);
    await page.reload();
    await button(page, 'Left lantern').click();
    await expect(page.getByRole('spinbutton', { name: 'X', exact: true })).toHaveValue(String(moved));
    expect(dialogs).toEqual([]);
  });
});

test('every gesture held in a project ends before a tour hides it', async ({ page }) => {
  await withLantern(page, async stack => {
    const { scaleX } = pose(stack);
    await grab(page, button(page, 'Resize selection'));
    await startHeld(page);
    await page.mouse.up();
    await covered(page);
    const resized = pose(stack).scaleX;
    expect(resized).not.toBe(scaleX);
    await exit(page);
    await button(page, 'Undo').click();
    await expect.poll(() => pose(stack).scaleX).toBe(scaleX);
    await saved(page);

    // A press on a button counts too: letting go is what clicks it.
    // This one is far enough down that the open menu doesn't cover it.
    await button(page, 'Hide').hover();
    await page.mouse.down();
    await startHeld(page);
    await page.mouse.up();
    await covered(page);
    expect(pose(stack).visible).toBe(false);
    await exit(page);
    await button(page, 'Undo').click();
    await expect.poll(() => pose(stack).visible).toBe(true);
    await saved(page);

    await button(page, 'Refine cutout').click();
    const overlay = page.getByRole('img', { name: 'Mark source' });
    await grab(page, overlay, 0.4);
    await startHeld(page);
    await page.mouse.up();
    await covered(page);
    await exit(page);
    await expect(overlay.locator('polyline').first()).toBeVisible();
    await expect(button(page, 'Undo mark')).toBeEnabled();
    await button(page, 'Done reviewing').click();

    await page.getByLabel('Refinement prompt').fill('Make the base much wider with two steps');
    await button(page, 'Draw the change').click();
    await button(page, 'Brush').click();
    await grab(page, page.locator('.shape-pad'), 0.4);
    await startHeld(page);
    await page.mouse.up();
    await covered(page);
    await exit(page);
    await expect(page.getByText('1 change drawn. Takes about 20 seconds.')).toBeVisible();

    // Letting go ends the wait only for a menu that is still open.
    await grab(page, page.locator('.shape-pad'), 0.4);
    await startHeld(page);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.waitForTimeout(300);
    await expect(card(page)).toHaveCount(0);
    await choose(page);
    await covered(page);
  });
});

test('a scroll by touch, or a release the page never sees, does not hold a tour back', async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true });
  const page = await context.newPage();
  await page.addInitScript(() => {
    const ends: string[] = [];
    window.scenariaTestEnds = ends; window.scenariaTestLost = false;
    // First in line, so this can lose a release before anything else sees it.
    addEventListener('pointerup', event => {
      if (window.scenariaTestLost) event.stopImmediatePropagation();
      else ends.push('pointerup');
    }, true);
    addEventListener('pointercancel', () => ends.push('pointercancel'), true);
  });
  try {
    await withLantern(page, async () => {
      await page.evaluate(() => { window.scenariaTestEnds.length = 0; });
      const touch = await context.newCDPSession(page);
      const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...touchPoints: { x: number; y: number }[]) =>
        touch.send('Input.dispatchTouchEvent', { type, touchPoints });
      const { x, y } = (await button(page, 'Right lantern').boundingBox())!;
      await send('touchStart', { x: x + 20, y });
      for (let up = 20; up <= 140; up += 20) await send('touchMove', { x: x + 20, y: y - up });
      await send('touchEnd');
      expect(await page.evaluate(() => window.scenariaTestEnds)).toEqual(['pointercancel']);
      await button(page, 'Tours').press('Enter');
      await row(page).press('Enter');
      await covered(page);
      await exit(page);

      await grab(page, page.locator('.scene-box'));
      await startHeld(page);
      await page.evaluate(() => { window.scenariaTestLost = true; });
      await page.mouse.up();
      await waits(page, 'Finish your drag to start the tour.');
      await page.mouse.move(400, 400);
      await covered(page);
    });
  } finally { await context.close(); }
});

/** Each control in the bar is whole and uncovered at every width, and the menu says why no tour can start. */
async function fits(page: Page, ...panels: RegExp[]) {
  for (const width of [1440, 1100, 1099, 800, 760, 759, 720, 641, 640, 520, 519, 412, 390, 320]) {
    await test.step(width + ' px', async () => {
      await page.setViewportSize({ width, height: 720 });
      const phoneScene = panels.length > 0 && width <= 640;
      const barControls = phoneScene ? ['Tours', ...panels] : ['Tours', 'Sign out', ...panels];
      for (const name of barControls) {
        const control = page.locator('.app-bar').getByRole('button', { name, exact: true });
        await expect(control).toBeInViewport({ ratio: 1 });
        // Nothing covers either end of it.
        expect(await control.evaluate(node => {
          const { left, right, top, height } = node.getBoundingClientRect();
          return [left + 3, right - 3].map(x => node.contains(document.elementFromPoint(x, top + height / 2)));
        }), String(name)).toEqual([true, true]);
      }
      if (phoneScene) {
        await page.locator('.workbench-tools summary').click();
        const signOut = page.locator('.workbench-tool-menu').getByRole('button', { name: 'Sign out', exact: true });
        await expect(signOut).toBeVisible();
        await expect(signOut).toBeInViewport({ ratio: 1 });
        expect(await signOut.evaluate(node => {
          const { left, right, top, height } = node.getBoundingClientRect();
          return [left + 3, right - 3].map(x => node.contains(document.elementFromPoint(x, top + height / 2)));
        })).toEqual([true, true]);
        await page.keyboard.press('Escape');
      }
      if (width >= 1100) return;
      await button(page, 'Tours').press('Enter');
      await expect(note(page)).toHaveText('Tours need a window at least 1100 px wide. Widen this window to start one.');
      await expect(note(page)).toBeInViewport({ ratio: 1 });
      await expect(row(page)).toBeDisabled();
      await page.keyboard.press('Escape');
    });
  }
}
/** Load the page again with a long username. */
async function lengthen(page: Page, generationDisabled: boolean) {
  await page.route('**/session', async route => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const session = Session.parse(await response.json());
    await route.fulfill({ response, json: { ...session, ...(generationDisabled && { generationDisabled }),
      account: { ...session.account, username: 'a.much.longer.username' } } });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
}

test('in a project, Tours stays in reach at every width, and never at the cost of Sign out', async ({ page }) => {
  await withLantern(page, async () => {
    const panels = [/(Hide|Show) Chat/, /(Hide|Show) Inspector/];
    await fits(page, ...panels);
    // The longest bar there is also has an edit waiting for a connection.
    await lengthen(page, true);
    await button(page, 'Left lantern').click();
    await page.route('**/scene/commands', route => route.abort());
    await button(page, 'Hide').click();
    await expect(page.getByText('Offline · unsaved')).toBeVisible();
    await fits(page, ...panels);
    page.once('dialog', dialog => dialog.accept());
  });
});

test('phone bar stays one row at 390 and 360 px, moves Sign out at 640 px, and keeps focus across the boundary', async ({ page }) => {
  await withLantern(page, async () => {
    const bar = page.locator('.workbench-bar');
    const tools = page.locator('.workbench-tools summary');
    const menuSignOut = page.locator('.workbench-tool-menu').getByRole('button', { name: 'Sign out', exact: true });
    const barSignOut = bar.locator('> .workbench-account').getByRole('button', { name: 'Sign out', exact: true });

    // 641 vs 640 boundary and focus handoff in both directions.
    await page.setViewportSize({ width: 641, height: 720 });
    await expect(barSignOut).toBeVisible();
    await expect(menuSignOut).toHaveCount(0);
    await barSignOut.focus();
    await page.setViewportSize({ width: 640, height: 720 });
    await expect(tools).toBeFocused();
    await expect(barSignOut).toHaveCount(0);

    await tools.click();
    await expect(menuSignOut).toBeVisible();
    await menuSignOut.focus();
    await page.setViewportSize({ width: 641, height: 720 });
    await expect(barSignOut).toBeFocused();

    // Fast resize straight from 1440 px to 640 / 390 / 320 px and back to 1440 px keeps focus.
    for (const smallWidth of [640, 390, 320]) {
      await page.setViewportSize({ width: 1440, height: 720 });
      await expect(barSignOut).toBeVisible();
      await barSignOut.focus();
      await page.setViewportSize({ width: smallWidth, height: 720 });
      await expect(tools).toBeFocused();
    }
    await page.setViewportSize({ width: 390, height: 720 });
    await tools.click();
    await expect(menuSignOut).toBeVisible();
    await menuSignOut.focus();
    await page.setViewportSize({ width: 1440, height: 720 });
    await expect(barSignOut).toBeFocused();

    // 76-character project name and 64-character username at 1440..641 px, plus short-phone scrolling and 64-char menu wrap.
    const longName = 'Very long project name '.padEnd(76, 'x');
    const longUser = 'a'.repeat(64);
    await page.route('**/session', async route => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      const session = Session.parse(await response.json());
      if (!session.account) return route.fulfill({ response, json: session });
      await route.fulfill({ response, json: { ...session, generationDisabled: true,
        account: { ...session.account, username: longUser } } });
    });
    await page.route('**/projects/*', async route => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      const data: unknown = await response.json();
      if (typeof data === 'object' && data !== null && 'name' in data) {
        Object.assign(data, { name: longName });
      }
      await route.fulfill({ response, json: data });
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.reload();
    await expect(bar.locator('.app-location')).toHaveText(longName);
    await expect(bar.locator('.workbench-account')).toContainText(longUser);

    // Saved to Tours gap is 28px (within 1px) at 1440 and 768px.
    for (const width of [1440, 768]) {
      await page.setViewportSize({ width, height: 900 });
      if (width < 1100) await expect(tools).toBeVisible();
      const statusBox = (await bar.locator('> .app-status').boundingBox())!;
      const toursBox = (await bar.locator('.tour-entry').boundingBox())!;
      expect(Math.abs(toursBox.x - (statusBox.x + statusBox.width) - 28), `Saved to Tours gap at ${width}px`).toBeLessThanOrEqual(1);
    }

    for (const width of [1440, 1300, 1299, 1279, 1100, 1099, 768, 641]) {
      await page.setViewportSize({ width, height: 900 });
      const controls = width >= 1100
        ? ['Undo', 'Redo', 'Solo', 'Spin', 'History', 'Compare concept', 'Tours', 'Sign out', /(Hide|Show) Chat/, /(Hide|Show) Inspector/]
        : ['Tools', 'Tours', 'Sign out', /(Hide|Show) Chat/, /(Hide|Show) Inspector/];
      for (const name of controls) {
        const control = name === 'Tools' ? tools : bar.getByRole('button', { name, exact: true });
        await expect(control, `${String(name)} at ${width}px`).toBeInViewport({ ratio: 1 });
        if (await control.isEnabled()) {
          expect(await control.evaluate(node => {
            const { left, right, top, height } = node.getBoundingClientRect();
            const mid = (left + right) / 2;
            return [left + 3, mid, right - 3].map(x => node.contains(document.elementFromPoint(x, top + height / 2)));
          }), `${String(name)} uncovered at ${width}px`).toEqual([true, true, true]);
        }
      }
      // When no letters fit in project name, its divider must be hidden.
      const locState = await bar.locator('.app-location').evaluate(n => {
        const s = getComputedStyle(n);
        return { width: n.getBoundingClientRect().width, pad: parseFloat(s.paddingLeft), border: s.borderLeftColor };
      });
      if (locState.width <= locState.pad + 4) {
        expect(locState.border, `hidden divider at ${width}px`).toBe('rgba(0, 0, 0, 0)');
      }
    }

    // Short phone (640x360, 390x400) and 768x400: menu stays inside viewport and scrolls to Sign out.
    for (const [w, h] of [[640, 360], [390, 400], [768, 400]] as const) {
      await page.setViewportSize({ width: w, height: h });
      await tools.click();
      const menu = page.locator('.workbench-tool-menu');
      await expect(menu).toBeVisible();
      const box = (await menu.boundingBox())!;
      expect(box.y + box.height, `menu fits in ${w}x${h}`).toBeLessThanOrEqual(h);
      expect(box.x + box.width, `menu width fits in ${w}x${h}`).toBeLessThanOrEqual(w);
      if (w <= 640) {
        await menuSignOut.scrollIntoViewIfNeeded();
        await expect(menuSignOut).toBeInViewport({ ratio: 1 });
      }
      await page.keyboard.press('Escape');
    }

    // Offline unsaved edit: 390 stays 1 row with Retry (even with wider text); 360 with Retry and 320 wrap to 2 rows; Cancel returns focus to Tools.
    await page.setViewportSize({ width: 1440, height: 900 });
    await button(page, 'Left lantern').click();
    await page.route('**/scene/commands', route => route.abort());
    await button(page, 'Hide').click();
    await expect(page.getByText('Offline · unsaved')).toBeVisible();
    await page.addStyleTag({ content: '.workbench-bar, .workbench-pane-header { letter-spacing: .6px; }' });
    await page.setViewportSize({ width: 390, height: 720 });
    await expect(tools).toBeVisible();
    await expect(barSignOut).toHaveCount(0);
    expect(await bar.evaluate(n => n.getBoundingClientRect().height), '1 row with Retry at 390px').toBeLessThanOrEqual(48);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    for (const width of [360, 320]) {
      await page.setViewportSize({ width, height: 720 });
      const h = await bar.evaluate(n => n.getBoundingClientRect().height);
      expect(h, `2 rows at ${width}px`).toBeGreaterThan(48);
      expect(h, `at most 2 rows at ${width}px`).toBeLessThanOrEqual(95);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    }

    // Narrowing a running tour to 390px with Retry keeps the bar within 2 rows (<= 95px) without sideways overflow.
    await page.setViewportSize({ width: 1100, height: 900 });
    await page.context().setOffline(false);
    await page.unroute('**/scene/commands');
    await bar.getByRole('button', { name: 'Retry', exact: true }).click();
    await saved(page);
    await choose(page);
    await covered(page);
    await page.setViewportSize({ width: 390, height: 720 });
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    const tourBar = page.locator('.workbench-bar:has(.tour-bar)');
    await expect(tourBar.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
    const tourBarHeight = await tourBar.evaluate(n => n.getBoundingClientRect().height);
    expect(tourBarHeight).toBeLessThanOrEqual(95);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    await button(page, 'Exit').click();
    await expect(card(page)).toHaveCount(0);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.route('**/scene/commands', route => route.abort());
    await button(page, 'Show').click();
    await expect(page.getByText('Offline · unsaved')).toBeVisible();

    // At 260px Chat with wider text and a long entry count, Collapse Chat stays inside the panel.
    await page.setViewportSize({ width: 1100, height: 900 });
    const pane = page.locator('[aria-label="Chat"]');
    await expect(pane).toBeVisible();
    const resizer = page.getByRole('separator', { name: 'Resize Chat' });
    await resizer.focus();
    await resizer.press('Home');
    await page.evaluate(() => {
      const p = document.querySelector<HTMLElement>('[aria-label="Chat"]')!;
      const count = p.querySelector('.workbench-pane-header .conversation-count')!;
      count.textContent = '46 loaded entries · 4 comparisons';
    });
    const collapse = page.getByRole('button', { name: 'Collapse Chat' });
    const paneBox = (await pane.boundingBox())!;
    const collapseBox = (await collapse.boundingBox())!;
    expect(collapseBox.x + collapseBox.width).toBeLessThanOrEqual(paneBox.x + paneBox.width);
    expect(await collapse.evaluate(node => {
      const r = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    })).toBe(true);

    await page.setViewportSize({ width: 360, height: 720 });
    await tools.click();
    await expect(menuSignOut).toBeVisible();
    page.once('dialog', dialog => dialog.dismiss());
    await menuSignOut.click();
    await expect(tools).toBeFocused();

    // Sign out with unsaved changes accepted.
    await tools.click();
    page.once('dialog', dialog => dialog.accept());
    await menuSignOut.click();
    await expect(page.getByLabel('Username')).toBeVisible();
  });
});

test('phone bar is one row at 390 and 360 px without Retry, and Sign out from Tools works without unsaved changes', async ({ page }) => {
  await withLantern(page, async () => {
    const bar = page.locator('.workbench-bar');
    const tools = page.locator('.workbench-tools summary');
    const menuSignOut = page.locator('.workbench-tool-menu').getByRole('button', { name: 'Sign out', exact: true });
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 720 });
      expect(await bar.evaluate(n => n.getBoundingClientRect().height)).toBeLessThanOrEqual(48);
      expect(await bar.evaluate(n => n.scrollWidth - n.clientWidth)).toBe(0);
    }
    await tools.click();
    await menuSignOut.click();
    await expect(page.getByLabel('Username')).toBeVisible();
  });
});

test('on Home and in concept review, Tours stays in reach at every width, and never at the cost of Sign out', async ({ page }) => {
  const demo = await homePreview(0);
  try {
    await signIn(page, demo.server.resolvedUrls!.local[0]!);
    const review = page.getByRole('heading', { name: 'Concept review' });
    await expect(page.getByLabel('Scene prompt')).toBeVisible();
    await lengthen(page, false);
    await expect(page.getByLabel('Scene prompt')).toBeVisible();
    await fits(page);
    await page.getByLabel('Scene prompt').fill('A quiet harbor');
    await button(page, 'Generate concept').click();
    await expect(review).toBeVisible();
    await fits(page);
    await lengthen(page, true);
    await expect(review).toBeVisible();
    await fits(page);
    await page.getByRole('link', { name: 'Scenaria Home' }).click();
    await expect(page.getByRole('heading', { name: 'Open a saved project' })).toBeVisible();
    await fits(page);
  } finally { await demo.server.close(); }
});

test('a save confirmed just as the tour starts is saved once', async ({ page }) => {
  await withLantern(page, async stack => {
    // The tour is already loaded, so nothing is left to wait for but the save.
    await choose(page);
    await covered(page);
    await exit(page);
    const sent: string[] = [];
    page.on('request', request => { if (request.url().endsWith('/scene/commands')) sent.push(request.postData()!); });
    const reply = await hold(page, '**/scene/commands');
    await button(page, 'Hide').click();
    await choose(page);
    await waits(page, saving);
    reply.all();
    await covered(page);
    expect(pose(stack).visible).toBe(false);
    await exit(page);
    await saved(page);
    expect(sent).toHaveLength(1);
    await button(page, 'Undo').click();
    await expect.poll(() => pose(stack).visible).toBe(true);
  });
});

test('a tour never starts over a change that can’t be saved', async ({ page, context }) => {
  await withLantern(page, async stack => {
    // The save fails while the tour waits for it. The editor sends it again by itself.
    const failing = await hold(page, '**/scene/commands', route => route.fulfill({ status: 503 }));
    await button(page, 'Hide').click();
    await choose(page);
    await waits(page, saving);
    failing.all();
    await waits(page, unsaved);
    await expect.poll(() => pose(stack).visible, { timeout: 10_000 }).toBe(false);
    await saved(page);

    // Offline, with everything saved and then with an edit.
    await context.setOffline(true);
    await row(page).click();
    await waits(page, 'You’re offline. Reconnect, then start a tour.');
    await button(page, 'Show').press('Enter');
    await row(page).click();
    await waits(page, unsaved);
    await context.setOffline(false);
    await expect.poll(() => pose(stack).visible, { timeout: 10_000 }).toBe(true);
    await saved(page);

    // The connection drops while the tour waits.
    const slow = await hold(page, '**/scene/commands');
    await button(page, 'Hide').press('Enter');
    await row(page).click();
    await waits(page, saving);
    await context.setOffline(true);
    await waits(page, unsaved);
    await context.setOffline(false);
    slow.all();
    await expect.poll(() => pose(stack).visible, { timeout: 10_000 }).toBe(false);
    await saved(page);

    // Another tab makes the same change first. The artist has to choose.
    const beaten = await hold(page, '**/scene/commands');
    await button(page, 'Show').press('Enter');
    await row(page).click();
    await waits(page, saving);
    elsewhere(stack, { target: 'left', edit: { type: 'SetVisibility', visible: true } });
    elsewhere(stack, { target: 'left', edit: { type: 'SetVisibility', visible: false } });
    elsewhere(stack, { target: 'left', edit: { type: 'SetLock', lock: 'all' } });
    beaten.all();
    await waits(page, unsaved);
    await row(page).click();
    await waits(page, unsaved);
    page.once('dialog', dialog => dialog.accept());
    await button(page, 'Discard pending edits').click();
    await saved(page);
    await choose(page);
    await covered(page);
  });
});

test('a sign-out in another tab hides a tour and the project under it', async ({ page, context }) => {
  await withLantern(page, async stack => {
    await page.getByLabel('Refinement prompt').fill('Unsent words');
    await choose(page);
    await covered(page);
    const tab = await context.newPage();
    await tab.goto(stack.origin);
    await expect(button(tab, 'Sign out')).toBeVisible();
    const session = await hold(tab, '**/session', route => route.abort());
    await button(tab, 'Sign out').click();
    const gone = async () => {
      await expect(card(page)).toHaveCount(0);
      await expect(page.getByText('Left lantern').filter({ visible: true })).toHaveCount(0);
      await expect(button(page, 'Tours')).toHaveCount(0);
    };
    await gone();
    await expect(page.getByText('Connecting to Scenaria…')).toBeVisible();
    // The sign-out fails, so the artist can go on. The project returns, not the tour.
    session.all();
    await button(page, 'Continue session').click({ timeout: 15_000 });
    await expect(page.getByLabel('Refinement prompt')).toHaveValue('Unsent words');
    await expect(card(page)).toHaveCount(0);

    await choose(page);
    await covered(page);
    await tab.reload();
    await button(tab, 'Sign out').click();
    await expect(button(page, 'Sign in')).toBeVisible();
    await gone();
    await expect(page.getByLabel('Refinement prompt')).toHaveCount(0);
  });
});

test('a tour from concept review keeps the plan being corrected', async ({ page }) => {
  const demo = await homePreview(0);
  try {
    const requests: string[] = [];
    page.on('request', request => requests.push(request.url()));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1100, height: 720 });
    await signIn(page, demo.server.resolvedUrls!.local[0]!);
    await page.getByLabel('Scene prompt').fill('A quiet harbor');
    await button(page, 'Generate concept').click();
    await expect(page.getByRole('heading', { name: 'Concept review' })).toBeVisible();
    expect(requests.filter(url => lazy.test(url))).toEqual([]);
    await button(page, 'Edit').click();
    const name = page.getByLabel('Element name');
    await name.fill('Copper reels');
    await page.getByLabel('Variation request').fill('Unsent words');
    await expect(button(page, 'Sign out')).toBeInViewport({ ratio: 1 });
    await button(page, 'Tours').press('Enter');
    await expect(button(page, 'Play all')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(card(page)).toBeVisible();
    await expect(name).toBeHidden();
    await exit(page);
    await expect(name).toHaveValue('Copper reels');
    await expect(page.getByLabel('Variation request')).toHaveValue('Unsent words');
  } finally { await demo.server.close(); }
});
