// Splitting a finished scene's picture again, comparing the splits and swapping them.
import { expect, test, type Page } from '@playwright/test';
import { z } from 'zod';
import { journeyPreview } from '../journey-preview.ts';

type Stack = Awaited<ReturnType<typeof journeyPreview>>;
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const chat = (page: Page) => page.getByRole('region', { name: 'Chat' });
const layers = (page: Page) => page.locator('.workbench-layers');
const layer = (page: Page, name: string) => layers(page).getByRole('button', { name, exact: true });

test.use({ viewport: { width: 1680, height: 1000 }, actionTimeout: 30_000 });
test.setTimeout(150_000);
test.describe.configure({ mode: 'parallel' });

async function concept(page: Page, stack: Stack, prompt = 'A harbor at night. On the left, a diving bell. On the right, a coil of rope.') {
  await page.goto(stack.origin);
  await page.getByLabel('Username').fill('artist');
  await page.getByLabel('Password').fill('test');
  await button(page, 'Sign in').click();
  await page.getByLabel('Scene prompt').fill(prompt);
  await button(page, 'Generate concept').click();
}

async function builtScene(page: Page, stack: Stack, method = 'Combined', prompt?: string) {
  await concept(page, stack, prompt);
  await button(page, 'Build Scene').first().click();
  await page.getByRole('radio', { name: method, exact: true }).check();
  await button(page, 'Confirm build').click();
  await expect(chat(page)).toContainText('Scene ready for editing.', { timeout: 60_000 });
}

const boards = (page: Page) => page.locator('.split-boards figure');
/** What both sides show, once it differs from `before` on each of them. */
async function pictures(page: Page, before: readonly Buffer[] = []) {
  let shown: Buffer[] = [];
  await expect.poll(async () => {
    shown = await Promise.all((await boards(page).locator('canvas').all()).map(canvas => canvas.screenshot()));
    return shown.length === 2 && shown.every((picture, i) => !before[i]?.equals(picture));
  }).toBe(true);
  return shown;
}

/** Holds every request to a path back until it is let go. */
async function hold(page: Page, path: string) {
  const { promise, resolve } = Promise.withResolvers<void>();
  await page.route(path, async route => {
    if (route.request().method() === 'POST') await promise;
    await route.continue();
  });
  return resolve;
}

async function splitAgain(page: Page, method?: string) {
  await button(page, 'Split again').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toHaveClass(/ui-dialog-sheet/);
  await expect(dialog).toHaveCSS('border-top-width', '1px');
  if (method) await dialog.getByRole('radio', { name: method, exact: true }).check();
  await dialog.getByRole('button', { name: 'Split again' }).click();
  await expect(dialog).toHaveCount(0);
}

test('on a small phone the dialog keeps its focused button in view above the reasons for what’s missing', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  try {
    await builtScene(page, stack);
    stack.models!.missing.set('qwen-image-layered', ['qwen_image_layered_fp8mixed.safetensors']);
    await page.setViewportSize({ width: 360, height: 640 });
    await page.locator('.workbench-tools summary').click();
    await button(page, 'Split again').click();
    const dialog = page.getByRole('dialog', { name: 'Split the picture again?' });
    const cancel = dialog.getByRole('button', { name: 'Cancel' });
    await expect(dialog.locator('em').first()).toBeVisible();
    expect(await dialog.evaluate(node => node.scrollHeight - node.clientHeight), 'the choices are longer than the window').toBeGreaterThan(0);
    await expect(cancel).toBeFocused();
    await expect(cancel).toBeInViewport({ ratio: 1 });
    const choice = dialog.getByRole('radio', { name: 'Step by step', exact: true });
    await choice.focus();
    expect(await choice.evaluate(node => {
      const box = node.getBoundingClientRect();
      return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === node;
    }), 'a focused choice stays clear of the buttons').toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    // The model goes while the dialog is open, so the app chooses another way. The artist must see it before trying again.
    stack.models!.missing.clear();
    await page.locator('.workbench-tools summary').click();
    await button(page, 'Split again').click();
    await expect(dialog.getByRole('radio', { name: 'Combined', exact: true })).toBeChecked();
    stack.models!.missing.set('qwen-image-layered', ['qwen_image_layered_fp8mixed.safetensors']);
    await dialog.getByRole('button', { name: 'Split again' }).click();
    await expect(choice).toBeChecked();
    for (const shown of [choice, dialog.getByText('Step by step is chosen, because')]) {
      await expect.poll(() => shown.evaluate(node => {
        const box = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
      }), 'the new choice and its reason are clear of the buttons').toBe(true);
    }
  } finally {
    await page.close();
    await stack.close();
  }
});

test('the same way again gives a second split to compare, apply, undo and redo', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  const { provider } = stack.models!, { run } = provider;
  const gate = Promise.withResolvers<void>();
  try {
    await builtScene(page, stack);
    await layer(page, 'Foreground').click();
    provider.run = async (input, signal) => { await gate.promise; return run(input, signal); };
    await button(page, 'Split again').click();
    const dialog = page.getByRole('dialog', { name: 'Split the picture again?' });
    await expect(dialog.getByRole('group', { name: 'How to split the picture' })).toBeVisible();
    await expect(dialog.getByRole('radio', { name: 'Combined', exact: true })).toBeChecked();
    await expect(dialog.locator('label').filter({ hasText: 'Combined' }).first()).toContainText('In use now.');
    await dialog.getByRole('button', { name: 'Split again' }).click();
    await expect(chat(page)).toContainText('Splitting the picture');
    // An edit made while it runs is kept.
    await button(page, 'Hide').click();
    gate.resolve();
    await expect(chat(page)).toContainText('The split with Combined is ready. The scene hasn’t changed. Compare the splits to use this one.', { timeout: 60_000 });
    await button(page, 'Compare splits').click();
    await expect(boards(page)).toHaveCount(2);
    await expect(page.getByRole('group', { name: 'Finished splits' }).getByRole('radio')).toHaveCount(2);
    await expect(page.getByRole('checkbox', { name: /^Foreground/ })).toBeDisabled();
    await expect(button(page, 'Apply').first()).toBeEnabled();
    const whole = await pictures(page);
    await page.getByRole('checkbox', { name: 'Frame' }).uncheck();
    const frameless = await pictures(page, whole);
    await button(page, 'Spin both').first().click();
    await pictures(page, frameless);
    await button(page, 'Stop both').first().click();
    await button(page, 'Apply').first().click();
    await expect(boards(page)).toHaveCount(0);
    await expect(layer(page, 'Frame')).toBeVisible();
    await expect(layer(page, 'Foreground')).toContainText('Hidden');
    await expect(layer(page, 'Frame')).not.toContainText('Hidden');
    const revision = () => stack.db.read(tx => tx.get("SELECT document ->> '$.grid.maskId' AS mask FROM scene_revisions ORDER BY seq DESC LIMIT 1"))!.mask;
    const second = revision();
    await button(page, 'Undo').click();
    await expect.poll(revision).not.toBe(second);
    await button(page, 'Redo').click();
    await expect.poll(revision).toBe(second);
  } finally {
    gate.resolve();
    await page.close();
    await stack.close();
  }
});

test('a scene keeps its Frame’s settings while a split without one is shown, also after reopening', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  try {
    await builtScene(page, stack);
    await layer(page, 'Frame').click();
    await button(page, 'Hide').click();
    await splitAgain(page, 'One pass');
    await expect(chat(page)).toContainText('The split with One pass is ready.', { timeout: 60_000 });
    // The scene doesn't show that split, so its warning opens the comparison and marks no layer.
    await expect(page.locator('.live-flag')).toHaveCount(0);
    await chat(page).getByRole('button', { name: /^Compare splits · The frame couldn’t be separated/ }).click();
    await expect(page.getByRole('radio', { name: /One pass/ })).toBeChecked();
    await expect(page.getByText('Frame leaves the scene, because this split has none.')).toBeVisible();
    await button(page, 'Apply').first().click();
    await expect(layer(page, 'Frame')).toHaveCount(0);
    await expect(layer(page, 'Panel')).toHaveCount(0);
    await expect(button(page, 'Inspect Background')).toBeVisible();
    await page.reload();
    await button(page, 'Compare splits').click();
    await expect(page.getByRole('radio', { name: /Combined.*First build/ })).toBeChecked();
    await expect(page.getByText('Frame is added.')).toBeVisible();
    await button(page, 'Apply').first().click();
    await expect(layer(page, 'Frame')).toContainText('Hidden');
    await expect(layer(page, 'Panel')).not.toContainText('Hidden');
    await expect(page.locator('.live-flag')).toHaveCount(0);
  } finally {
    await page.close();
    await stack.close();
  }
});

const maskOf = (stack: Stack) => stack.db.read(tx => tx.get("SELECT document ->> '$.grid.maskId' AS mask FROM scene_revisions ORDER BY seq DESC LIMIT 1"))!.mask;

test('a locked layer asks first, a change in another tab refreshes the comparison, and History returns to the first split', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  try {
    await builtScene(page, stack);
    const first = maskOf(stack);
    await button(page, 'History').click();
    await page.getByLabel('Snapshot name').fill('First split');
    await button(page, 'Save snapshot').click();
    await expect(page.getByRole('button', { name: /First split/ })).toBeVisible();
    await button(page, 'History').click();
    await splitAgain(page, 'Step by step');
    await expect(chat(page)).toContainText('The split with Step by step is ready.', { timeout: 60_000 });
    await button(page, 'Compare splits').click();
    await expect(button(page, 'Apply').first()).toBeEnabled();

    const tab = await page.context().newPage();
    await tab.goto(page.url());
    await layer(tab, 'Foreground').click();
    await tab.getByLabel('Protection').selectOption('artwork');
    await expect(tab.getByText('Saved', { exact: true })).toBeVisible();
    await tab.close();
    // It compares with the scene as it now is, and applying asks because of the new lock.
    const asked: string[] = [];
    let accept = false;
    page.on('dialog', dialog => {
      asked.push(dialog.message());
      void (accept ? dialog.accept() : dialog.dismiss());
    });
    await expect(button(page, 'Lock Foreground')).toHaveAttribute('aria-pressed', 'true');
    await button(page, 'Apply').first().click();
    await expect.poll(() => asked.length).toBe(1);
    expect(maskOf(stack)).toBe(first);
    accept = true;
    await button(page, 'Apply').first().click();
    await expect(page.locator('.split-boards')).toHaveCount(0);
    expect(asked[1]).toContain('Override protection');
    expect(maskOf(stack)).not.toBe(first);

    await layer(page, 'Foreground').click();
    await page.getByLabel('Protection').selectOption('');
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    await button(page, 'History').click();
    await page.getByRole('button', { name: /First split/ }).click();
    await expect(page.getByText('Every layer · Use another split of the picture')).toBeVisible();
    await button(page, 'Restore scene').click();
    await expect.poll(() => maskOf(stack)).toBe(first);
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  } finally {
    await page.close();
    await stack.close();
  }
});

test('a missing model and a refused split say why, and the scene stays', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  const { missing, options } = stack.models!;
  try {
    await builtScene(page, stack);
    const first = maskOf(stack);
    await button(page, 'Split again').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('radio', { name: 'Combined', exact: true })).toBeChecked();
    // A way that was picked and then lost its model gives way to one that is ready.
    await dialog.getByRole('radio', { name: 'One pass', exact: true }).check();
    missing.set('qwen-image-layered', ['qwen_image_layered_fp8mixed.safetensors']);
    await dialog.getByRole('button', { name: 'Split again' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('The split didn’t start. Needs Qwen-Image-Layered, which isn’t installed on the computer that runs ComfyUI.');
    await expect(dialog.getByRole('radio', { name: 'One pass', exact: true })).toBeDisabled();
    await expect(dialog.getByRole('radio', { name: 'Step by step', exact: true })).toBeChecked();
    // The keyboard stays in the dialog after a refusal, and Escape closes the dialog and not Chat behind it.
    await expect(dialog.getByRole('button', { name: 'Split again' })).toBeFocused();
    await dialog.getByRole('heading').click();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(chat(page)).toBeVisible();
    await button(page, 'Split again').click();
    await expect(dialog.getByRole('radio', { name: 'Step by step', exact: true })).toBeChecked();
    options.frameless = true;
    await dialog.getByRole('button', { name: 'Split again' }).click();
    await expect(chat(page)).toContainText(/Splitting again stopped at “Finding the reel area”\..+The scene hasn’t changed\./, { timeout: 60_000 });
    await expect(button(page, 'Split again')).toBeEnabled();
    await expect(button(page, 'Compare splits')).toHaveCount(0);
    expect(maskOf(stack)).toBe(first);

    // On a phone the two are one above the other, and everything can be reached.
    options.frameless = false;
    missing.clear();
    await page.setViewportSize({ width: 390, height: 844 });
    const tool = async (name: string) => {
      await page.getByText('Tools', { exact: true }).click();
      await button(page, name).click();
    };
    await tool('Split again');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.locator('summary').filter({ hasText: 'Tools' })).toBeFocused();
    await tool('Split again');
    // Outside the editor's own styles it would be see-through.
    await expect(dialog).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await dialog.getByRole('radio', { name: 'One pass', exact: true }).check();
    await dialog.getByRole('button', { name: 'Split again' }).click();
    await expect(chat(page)).toContainText('The split with One pass is ready.', { timeout: 60_000 });
    await tool('Compare splits');
    await expect(page.getByRole('radio', { name: /One pass/ })).toBeChecked();
    await expect(button(page, 'Apply').first()).toBeEnabled();
    await button(page, 'Hide Inspector').click();
    await expect(boards(page)).toHaveCount(2);
    for (const board of await boards(page).all()) await expect(board).toBeInViewport({ ratio: 1 });
    const [above, below] = await Promise.all([0, 1].map(i => boards(page).nth(i).boundingBox()));
    expect(below!.y).toBeGreaterThanOrEqual(above!.y + above!.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await button(page, 'Show Inspector').click();
    await button(page, 'Apply').first().click();
    await expect.poll(() => maskOf(stack)).not.toBe(first);
  } finally {
    await page.close();
    await stack.close();
  }
});

test('a lost reply, a slow save and a board that can’t draw don’t leave a split half chosen', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  try {
    await builtScene(page, stack);
    const first = maskOf(stack);
    const dialog = page.getByRole('dialog');
    for (const leave of [() => dialog.getByRole('button', { name: 'Cancel' }).click(), () => page.keyboard.press('Escape')]) {
      await button(page, 'Split again').click();
      await leave();
      await expect(dialog).toHaveCount(0);
      await expect(button(page, 'Split again')).toBeFocused();
    }

    // The server takes this one, but its answer never arrives.
    await page.route('**/splits', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      await route.fetch();
      await route.abort();
    });
    await splitAgain(page);
    await expect(chat(page).getByText('The split with Combined is ready.')).toHaveCount(1, { timeout: 60_000 });
    await page.unroute('**/splits');
    // The same way again is a new split.
    await splitAgain(page);
    await expect(chat(page).getByText('The split with Combined is ready.')).toHaveCount(2, { timeout: 60_000 });

    // Everything inside a hidden group is hidden too.
    await layer(page, 'Reels').click();
    await button(page, 'Hide').click();
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    await button(page, 'Compare splits').click();
    await expect(page.getByRole('group', { name: 'Finished splits' }).getByRole('radio')).toHaveCount(3);
    for (const name of [/^Frame/, /^Runtime reels/, /^Panel/]) {
      const choice = page.getByRole('checkbox', { name });
      await expect(choice).not.toBeChecked();
      await expect(choice).toBeDisabled();
    }
    await expect(page.getByRole('checkbox', { name: /^Background/ })).toBeChecked();

    // While it saves, nothing closes the comparison.
    await expect(button(page, 'Apply').first()).toBeEnabled();
    const letGo = await hold(page, '**/scene/commands');
    await button(page, 'Apply').first().click();
    await expect(button(page, 'Keep current scene').first()).toBeDisabled();
    for (const radio of await page.getByRole('group', { name: 'Finished splits' }).getByRole('radio').all()) await expect(radio).toBeDisabled();
    await page.locator('section.workbench-scene').focus();
    await page.keyboard.press('Escape');
    await layer(page, 'Foreground').click();
    await expect(boards(page)).toHaveCount(2);
    expect(maskOf(stack)).toBe(first);
    letGo();
    await expect(boards(page)).toHaveCount(0);
    expect(maskOf(stack)).not.toBe(first);

    // Without WebGL neither side can be judged, so nothing can be applied.
    await page.evaluate(() => {
      const get = Reflect.get(HTMLCanvasElement.prototype, 'getContext') as (type: string, ...rest: unknown[]) => unknown;
      Reflect.set(HTMLCanvasElement.prototype, 'getContext', function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
        return type.startsWith('webgl') ? null : get.call(this, type, ...rest);
      });
    });
    await button(page, 'Compare splits').click();
    await expect(page.locator('.split-boards').getByRole('alert')).toContainText('WebGL is unavailable');
    await expect(button(page, 'Apply').first()).toBeDisabled();
    await expect(button(page, 'Keep current scene').first()).toBeEnabled();
  } finally {
    await page.close();
    await stack.close();
  }
});

test('a split with a smaller reel area brings up the grid warning, and Fit grid fits it', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  try {
    await builtScene(page, stack);
    const warning = page.getByText('The symbol grid doesn’t fit the frame’s opening.');
    await expect(warning).toHaveCount(0);
    stack.models!.options.area = [.245, .225, .755, .64];
    await splitAgain(page);
    await expect(chat(page)).toContainText('The split with Combined is ready.', { timeout: 60_000 });
    await button(page, 'Compare splits').click();
    await button(page, 'Apply').first().click();
    await expect(warning).toBeVisible();
    await button(page, 'Fit grid').click();
    await expect(warning).toHaveCount(0);
  } finally {
    await page.close();
    await stack.close();
  }
});

test('a scene painted from words says why its picture can’t be split again', async ({ page }) => {
  const stack = await journeyPreview();
  try {
    await concept(page, stack);
    await button(page, 'Build Scene').first().click();
    await button(page, 'Confirm build').click();
    await expect(page.getByText('Scene ready for editing.')).toBeVisible({ timeout: 60_000 });
    // The local app also opens scenes from before the split.
    await page.route('**/session', async route => {
      const response = await route.fetch();
      if (route.request().method() === 'DELETE') return route.fulfill({ response });
      await route.fulfill({ response, json: { ...z.looseObject({}).parse(await response.json()), splitMethods: true } });
    });
    await page.reload();
    await expect(page.getByText('This scene’s layers were painted from words, so its picture can’t be split again. A new project can use the new build.'))
      .toBeVisible({ timeout: 60_000 });
    for (const name of ['Split again', 'Compare splits']) await expect(button(page, name)).toHaveCount(0);
  } finally {
    await page.close();
    await stack.close();
  }
});

test('two splits with a 76-character name keep every bar control uncovered and 12px spare, saved and offline', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  const longName = 'Very long project name '.padEnd(76, 'x');
  try {
    await builtScene(page, stack, 'Combined', longName);
    await splitAgain(page);
    await expect(chat(page)).toContainText('The split with Combined is ready.', { timeout: 60_000 });
    await expect(page.locator('.workbench-bar .app-location')).toHaveText(longName);
    await page.addStyleTag({ content: '.workbench-bar { letter-spacing: .3px; }' });
    const widths = [1440, 1400, 1340, 1320, 1300, 1299, 1279, 1200, 1120, 1100, 1099, 768, 641];
    const checkAll = async (offline: boolean) => {
      for (const width of widths) {
        const controls = width >= 1100
          ? ['Undo', 'Redo', 'Solo', 'Spin', 'History', 'Compare concept', 'Split again', 'Compare splits',
            ...(offline ? ['Retry'] : []), 'Tours', 'Sign out', /(Hide|Show) Chat/, /(Hide|Show) Inspector/]
          : ['Tools', ...(offline ? ['Retry'] : []), 'Tours', 'Sign out', /(Hide|Show) Chat/, /(Hide|Show) Inspector/];
        // Check with 12px less width to confirm >= 12px spare on Linux-wider fonts.
        // At 1100px narrow the bar itself so it stays above the 1100px Tools-menu breakpoint.
        if (width === 1100) {
          await page.setViewportSize({ width, height: 720 });
          await expect(page.locator('.workbench-tools summary')).toHaveCount(0);
          await page.locator('.workbench-bar').evaluate((n, w) => { n.style.width = `${w}px`; }, width - 12);
          expect(await page.locator('.workbench-bar').evaluate(n => n.scrollWidth - n.clientWidth), `spare 12px at ${width}px`).toBe(0);
          await page.locator('.workbench-bar').evaluate(n => { n.style.width = ''; });
        } else {
          await page.setViewportSize({ width: width - 12, height: 720 });
          if (width - 12 < 1100) await expect(page.locator('.workbench-tools summary')).toBeVisible();
          expect(await page.locator('.workbench-bar').evaluate(n => n.scrollWidth - n.clientWidth), `spare 12px at ${width}px`).toBe(0);
          await page.setViewportSize({ width, height: 720 });
          if (width >= 1100) await expect(page.locator('.workbench-tools summary')).toHaveCount(0);
        }
        for (const name of controls) {
          const control = name === 'Tools' ? page.locator('.workbench-tools summary') : page.locator('.workbench-bar').getByRole('button', { name, exact: true });
          await expect(control, `${name} in viewport at ${width}px`).toBeInViewport({ ratio: 1 });
          expect(await control.evaluate(node => {
            const box = node.getBoundingClientRect();
            return [box.left + 3, box.left + box.width / 2, box.right - 3].every(x => {
              const hit = document.elementFromPoint(x, box.top + box.height / 2);
              return node.contains(hit) || (node.matches(':disabled') && hit === node.parentElement);
            });
          }), `${name} uncovered at ${width}px`).toBe(true);
        }
      }
    };
    await checkAll(false);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.context().setOffline(true);
    await button(page, 'Lock Foreground').click();
    await expect(page.getByText('Offline · unsaved')).toBeVisible();
    await checkAll(true);
    page.once('dialog', dialog => dialog.accept());
  } finally {
    await page.close();
    await stack.close();
  }
});

test('two splits with an offline unsaved edit keep every toolbar control uncovered from 1100 to 1299px', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  try {
    await builtScene(page, stack);
    await splitAgain(page);
    await expect(chat(page)).toContainText('The split with Combined is ready.', { timeout: 60_000 });
    await page.context().setOffline(true);
    await button(page, 'Lock Foreground').click();
    await expect(page.getByText('Offline · unsaved')).toBeVisible();
    for (const width of [1299, 1280, 1279, 1160, 1120, 1102, 1100]) {
      await page.setViewportSize({ width, height: 720 });
      const signOut = (await button(page, 'Sign out').boundingBox())!;
      const chatToggle = (await button(page, 'Hide Chat').boundingBox())!;
      expect(signOut.x + signOut.width, `Sign out clear of Chat at ${width}px`).toBeLessThanOrEqual(chatToggle.x);
      for (const name of ['Split again', 'Compare splits', 'Retry', 'Tours', 'Sign out', 'Hide Chat', 'Hide Inspector']) {
        const control = button(page, name);
        await expect(control, `${name} in viewport at ${width}px`).toBeInViewport({ ratio: 1 });
        expect(await control.evaluate(node => {
          const box = node.getBoundingClientRect();
          return [box.left + 3, box.left + box.width / 2, box.right - 3].every(x => {
            const hit = document.elementFromPoint(x, box.top + box.height / 2);
            return node.contains(hit) || (node.matches(':disabled') && hit === node.parentElement);
          });
        }), `${name} uncovered at ${width}px`).toBe(true);
      }
    }
    page.once('dialog', dialog => dialog.accept());
  } finally {
    await page.close();
    await stack.close();
  }
});

test('an offline scene with one split keeps its project name visible in full at 1279px', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  try {
    await builtScene(page, stack, 'Combined', 'Dusk harbor.');
    await button(page, 'Hide Chat').click();
    await page.context().setOffline(true);
    await expect(page.locator('.workbench-bar .app-status')).toHaveText('Offline');
    await page.setViewportSize({ width: 1279, height: 720 });
    const location = page.locator('.workbench-bar .app-location');
    await expect(location).toBeVisible();
    await expect(location).toHaveText('Dusk harbor.');
    expect(await location.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  } finally {
    await page.close();
    await stack.close();
  }
});

test('Keep current scene exits in one click after failed split apply and does not abandon unrelated failed work', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  try {
    await builtScene(page, stack);
    await splitAgain(page);
    await expect(chat(page)).toContainText('The split with Combined is ready.', { timeout: 60_000 });

    await button(page, 'Compare splits').click();
    await expect(page.locator('.split-boards')).toBeVisible();
    await page.getByRole('radio').last().check();
    await expect(button(page, 'Apply')).toBeEnabled();

    let splitApplyAborts = 0;
    await page.route('**/scene/commands', async route => {
      if (route.request().method() === 'POST') {
        splitApplyAborts++;
        await route.abort('failed');
        return;
      }
      await route.continue();
    });
    await button(page, 'Apply').click();
    await expect.poll(() => splitApplyAborts).toBeGreaterThanOrEqual(1);
    await expect(button(page, 'Cancel apply')).toBeVisible();

    await button(page, 'Keep current scene').click();
    await page.unroute('**/scene/commands');
    await expect(page.locator('.split-boards')).toHaveCount(0);
    await expect(button(page, 'Cancel apply')).toHaveCount(0);
    await expect(page.locator('.workbench-bar .app-status')).toHaveText('Saved');

    // Unrelated failed work (offline Lock Foreground) must not be abandoned when exiting Compare splits via Keep current scene.
    await page.route('**/scene/commands', route => route.abort('failed'));
    await button(page, 'Lock Foreground').click();
    await expect(page.locator('.workbench-bar .app-status')).toHaveText('Offline · unsaved');

    await button(page, 'Compare splits').click();
    await expect(page.locator('.split-boards')).toBeVisible();
    await button(page, 'Keep current scene').click();
    await expect(page.locator('.split-boards')).toHaveCount(0);
    await expect(page.locator('.workbench-bar .app-status')).toHaveText('Offline · unsaved');
    await page.unroute('**/scene/commands');
    await button(page, 'Retry').click();
    await expect(page.locator('.workbench-bar .app-status')).toHaveText('Saved');
  } finally {
    await page.close();
    await stack.close();
  }
});
