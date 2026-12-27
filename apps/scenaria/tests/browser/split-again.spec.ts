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

async function concept(page: Page, stack: Stack) {
  await page.goto(stack.origin);
  await page.getByLabel('Username').fill('artist');
  await page.getByLabel('Password').fill('test');
  await button(page, 'Sign in').click();
  await page.getByLabel('Scene prompt').fill('A harbor at night. On the left, a diving bell. On the right, a coil of rope.');
  await button(page, 'Generate concept').click();
}

async function builtScene(page: Page, stack: Stack, method = 'Combined') {
  await concept(page, stack);
  await button(page, 'Build Scene').first().click();
  await page.getByRole('radio', { name: method, exact: true }).check();
  await button(page, 'Confirm build').click();
  await expect(chat(page)).toContainText('Scene ready for editing.', { timeout: 60_000 });
}

async function splitAgain(page: Page, method?: string) {
  await button(page, 'Split again').click();
  const dialog = page.getByRole('dialog');
  if (method) await dialog.getByRole('radio', { name: method, exact: true }).check();
  await dialog.getByRole('button', { name: 'Split again' }).click();
  await expect(dialog).toHaveCount(0);
}

test('the same way again gives a second split to compare, apply, undo and redo', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  try {
    await builtScene(page, stack);
    await layer(page, 'Foreground').click();
    await button(page, 'Split again').click();
    const dialog = page.getByRole('dialog', { name: 'Split the picture again?' });
    await expect(dialog.getByRole('group', { name: 'How to split the picture' })).toBeVisible();
    await expect(dialog.getByRole('radio', { name: 'Combined', exact: true })).toBeChecked();
    await expect(dialog.locator('label').filter({ hasText: 'Combined' }).first()).toContainText('In use now.');
    await dialog.getByRole('button', { name: 'Split again' }).click();
    // An edit made while it runs is kept.
    await button(page, 'Hide').click();
    await expect(chat(page)).toContainText('The split with Combined is ready. The scene hasn’t changed. Compare the splits to use this one.', { timeout: 60_000 });
    await button(page, 'Compare splits').click();
    const boards = page.locator('.split-boards figure');
    await expect(boards).toHaveCount(2);
    await expect(page.getByRole('group', { name: 'Finished splits' }).getByRole('radio')).toHaveCount(2);
    await expect(page.getByRole('checkbox', { name: /^Foreground/ })).toBeDisabled();
    await page.getByRole('checkbox', { name: 'Frame' }).uncheck();
    await button(page, 'Spin both').first().click();
    await button(page, 'Stop both').first().click();
    await button(page, 'Apply').first().click();
    await expect(boards).toHaveCount(0);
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
    missing.set('qwen-image-layered', ['qwen_image_layered_fp8mixed.safetensors']);
    await dialog.getByRole('button', { name: 'Split again' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('The split didn’t start. Needs Qwen-Image-Layered, which isn’t installed on the computer that runs ComfyUI.');
    await expect(dialog.getByRole('radio', { name: 'Combined', exact: true })).toBeDisabled();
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
    // Outside the editor's own styles it would be see-through.
    await expect(dialog).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await dialog.getByRole('radio', { name: 'One pass', exact: true }).check();
    await dialog.getByRole('button', { name: 'Split again' }).click();
    await expect(chat(page)).toContainText('The split with One pass is ready.', { timeout: 60_000 });
    await tool('Compare splits');
    await expect(page.getByRole('radio', { name: /One pass/ })).toBeChecked();
    await expect(button(page, 'Apply').first()).toBeEnabled();
    await button(page, 'Hide Inspector').click();
    const boards = page.locator('.split-boards figure');
    await expect(boards).toHaveCount(2);
    for (const board of await boards.all()) await expect(board).toBeInViewport({ ratio: 1 });
    const [above, below] = await Promise.all([boards.nth(0).boundingBox(), boards.nth(1).boundingBox()]);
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

test('a scene painted from words says why its picture can’t be split again', async ({ page }) => {
  const stack = await journeyPreview();
  try {
    // The local app also opens scenes from before the split.
    await page.route('**/session', async route => {
      const response = await route.fetch();
      if (route.request().method() === 'DELETE') return route.fulfill({ response });
      await route.fulfill({ response, json: { ...z.looseObject({}).parse(await response.json()), splitMethods: true } });
    });
    await concept(page, stack);
    await button(page, 'Build Scene').first().click();
    await button(page, 'Confirm build').click();
    await expect(page.getByText('This scene’s layers were painted from words, so its picture can’t be split again. A new project can use the new build.'))
      .toBeVisible({ timeout: 60_000 });
    for (const name of ['Split again', 'Compare splits']) await expect(button(page, name)).toHaveCount(0);
  } finally {
    await page.close();
    await stack.close();
  }
});
