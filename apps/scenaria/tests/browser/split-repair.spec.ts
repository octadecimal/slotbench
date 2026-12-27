// Correcting the edge of one layer of a split scene with marks on the concept.
import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { journeyPreview } from '../journey-preview.ts';
import { splitScene } from '../split-model.ts';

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

const maskOf = (stack: Stack) => stack.db.read(tx => tx.get("SELECT document ->> '$.grid.maskId' AS mask FROM scene_revisions ORDER BY seq DESC LIMIT 1"))!.mask;
const marks = (page: Page) => page.getByRole('img', { name: 'Mark source' });
type Spot = readonly [x: number, y: number];

/** Where a part of the shown picture is on the page, from 0 to 1 on each axis. */
async function spots(page: Page, path: readonly Spot[]) {
  const box = (await marks(page).boundingBox())!;
  return path.map(([x, y]) => ({ x: box.x + x * box.width, y: box.y + y * box.height }));
}

async function draw(page: Page, ...path: Spot[]) {
  const count = await marks(page).locator('polyline').count();
  const [first, ...rest] = await spots(page, path);
  await page.mouse.move(first!.x, first!.y);
  await page.mouse.down();
  for (const { x, y } of rest) await page.mouse.move(x, y, { steps: 6 });
  await page.mouse.up();
  await expect(marks(page).locator('polyline')).toHaveCount(count + 1);
}

async function refine(page: Page, name: string, mode: 'Keep' | 'Remove', ...path: Spot[]) {
  await layer(page, name).click();
  await button(page, 'Refine').click();
  await button(page, mode).click();
  await draw(page, ...path);
  await button(page, 'Refine marked area').click();
  await expect(marks(page)).toHaveCount(0);
}
/** Read from the page itself, because a phone shows one pane at a time. */
const ready = (page: Page, part: string) =>
  expect(page.locator('[aria-label="Chat"]').getByText(`The new edge of the ${part} is ready.`)).toHaveCount(1, { timeout: 60_000 });

test('a mark takes a strip off the Foreground, and every layer is compared, applied, undone and restored together', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  try {
    await builtScene(page, stack);
    const first = maskOf(stack);
    await expect(page.getByText('Select the Foreground, the Frame or Runtime reels to refine its edge.')).toBeVisible();
    await refine(page, 'Foreground', 'Remove', [.09, .6], [.22, .6]);
    await ready(page, 'Foreground');
    await expect(chat(page).getByText('New edge requested for the Foreground')).toBeVisible();
    expect(maskOf(stack)).toBe(first);
    // It isn't one of the splits.
    await expect(button(page, 'Compare splits')).toHaveCount(0);
    await expect(button(page, 'Restore Original')).toHaveCount(0);
    await button(page, 'Compare candidate 1').click();
    await expect(page.getByRole('heading', { name: 'Foreground candidate 1' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Finished splits' })).toHaveCount(0);
    const whole = await pictures(page);
    // Alone, the two foregrounds differ.
    for (const name of ['Background', 'Frame', 'Panel', 'Runtime reels']) await page.getByRole('checkbox', { name }).uncheck();
    const [before, after] = await pictures(page, whole);
    expect(before!.equals(after!)).toBe(false);
    await button(page, 'Apply').first().click();
    await expect(boards(page)).toHaveCount(0);
    const second = maskOf(stack);
    expect(second).not.toBe(first);
    await button(page, 'Undo').click();
    await expect.poll(() => maskOf(stack)).toBe(first);
    await button(page, 'Redo').click();
    await expect.poll(() => maskOf(stack)).toBe(second);

    await page.reload();
    await layer(page, 'Foreground').click();
    await expect(button(page, 'Compare candidate 1')).toBeVisible();
    await button(page, 'Restore Original').click();
    await expect.poll(() => maskOf(stack)).toBe(first);
    await expect(button(page, 'Restore Original')).toHaveCount(0);
    await button(page, 'Compare candidate 1').click();
    await button(page, 'Apply').first().click();
    await expect.poll(() => maskOf(stack)).toBe(second);
  } finally {
    await page.close();
    await stack.close();
  }
});

test('a finger marks the Frame and the reel area at phone width, also on an enlarged part', async ({ browser }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const page = await context.newPage();
  try {
    await builtScene(page, stack);
    const first = maskOf(stack);
    const touch = await context.newCDPSession(page);
    const finger = async (...path: Spot[]) => {
      const count = await marks(page).locator('polyline').count();
      const [start, ...rest] = await spots(page, path);
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start!] });
      for (const point of rest) await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] });
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect(marks(page).locator('polyline')).toHaveCount(count + 1);
    };
    const inspector = async (open: boolean) => {
      // The panes start over once when a new scene opens.
      await expect(async () => {
        if (await button(page, 'Hide Inspector').isVisible() !== open) await button(page, open ? 'Show Inspector' : 'Hide Inspector').click({ timeout: 1000 });
        await expect(layer(page, 'Frame')).toBeVisible({ visible: open, timeout: 1000 });
      }).toPass({ timeout: 30_000 });
    };
    await inspector(true);
    await layer(page, 'Frame').click();
    await button(page, 'Refine').click();
    await button(page, 'Remove').click();
    await expect(page.getByRole('slider', { name: 'Move across' })).toHaveCount(0);
    await page.getByRole('slider', { name: 'Zoom' }).fill('4');
    await page.getByRole('slider', { name: 'Move across' }).fill('0.5');
    await page.getByRole('slider', { name: 'Move down' }).fill('0');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await inspector(false);
    // A quarter of the picture is shown, so this is the frame's top rail.
    await finger([.3, .7], [.7, .7]);
    const point = await marks(page).locator('polyline').getAttribute('points');
    const [x, y] = point!.split(' ')[0]!.split(',').map(Number);
    expect(Math.abs(x! - 1152 * (.375 + .3 / 4))).toBeLessThan(3);
    expect(Math.abs(y! - 672 * .7 / 4)).toBeLessThan(3);
    await inspector(true);
    await button(page, 'Undo mark').click();
    await inspector(false);
    await finger([.3, .65], [.7, .65]);
    await inspector(true);
    await button(page, 'Refine marked area').click();
    await ready(page, 'Frame');

    await inspector(true);
    await layer(page, 'Runtime reels').click();
    await button(page, 'Refine').click();
    await button(page, 'Remove').click();
    await inspector(false);
    await finger([.25, .75], [.75, .75]);
    await inspector(true);
    await button(page, 'Refine marked area').click();
    await ready(page, 'reel area');
    await inspector(true);
    await button(page, 'Compare candidate 1').click();
    await expect(button(page, 'Apply').first()).toBeEnabled();
    await button(page, 'Apply').first().click();
    await expect.poll(() => maskOf(stack)).not.toBe(first);
  } finally {
    await context.close();
    await stack.close();
  }
});

test('a corrected edge waits for its own split, and a layer that leaves takes its selection along', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  try {
    await builtScene(page, stack);
    const first = maskOf(stack);
    await refine(page, 'Frame', 'Remove', [.3, .18], [.6, .18]);
    await ready(page, 'Frame');
    await button(page, 'Split again').click();
    const dialog = page.getByRole('dialog', { name: 'Split the picture again?' });
    await dialog.getByRole('radio', { name: 'One pass', exact: true }).check();
    await dialog.getByRole('button', { name: 'Split again' }).click();
    await expect(chat(page)).toContainText('The split with One pass is ready.', { timeout: 60_000 });

    // The Frame is selected when the split without one is applied.
    await button(page, 'Compare splits').click();
    await expect(page.getByRole('radio')).toHaveCount(2);
    await button(page, 'Apply').first().click();
    await expect(layer(page, 'Frame')).toHaveCount(0);
    await expect(page.getByText('Select the Foreground or Runtime reels to refine its edge.')).toBeVisible();
    // Nothing is selected, so Undo doesn't select the layer again.
    await button(page, 'Undo').click();
    await expect(layer(page, 'Frame')).toBeVisible();
    await expect(layer(page, 'Frame')).toHaveAttribute('aria-pressed', 'false');

    // Another tab brings the other split while the correction is compared.
    await layer(page, 'Frame').click();
    await button(page, 'Compare candidate 1').click();
    await expect(button(page, 'Apply').first()).toBeEnabled();
    const other = await page.context().newPage();
    await other.goto(page.url());
    await button(other, 'Compare splits').click();
    await button(other, 'Apply').first().click();
    await expect.poll(() => maskOf(stack)).not.toBe(first);
    await other.close();
    await expect(page.getByText('This corrects another split. Bring that split back first, then apply this.')).toBeVisible();
    await expect(button(page, 'Apply').first()).toBeDisabled();
    await button(page, 'Keep current scene').first().click();
    await layer(page, 'Foreground').click();
    await expect(button(page, 'Refine')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Compare candidate/ })).toHaveCount(0);
  } finally {
    await page.close();
    await stack.close();
  }
});

/** How bright the marking view shows a part of the concept, as a share of the concept's own brightness. */
async function brightness(page: Page, spot: Spot, concept: readonly number[]) {
  const canvas = page.getByRole('region', { name: 'Scene canvas' }).locator('canvas');
  const picture = sharp(await canvas.screenshot()), { width, height } = await picture.metadata();
  // The page's dots show through where the concept is faint, so take the average of a small area.
  const area = await picture.extract({ left: Math.round(spot[0] * width) - 8, top: Math.round(spot[1] * height) - 8, width: 16, height: 16 }).toBuffer();
  const { channels: [r, g, b] } = await sharp(area).stats();
  return (r!.mean + g!.mean + b!.mean) / (concept[0]! + concept[1]! + concept[2]!);
}

test('the marked layer stands out, a stroke stops where the enlarged part ends, and the keyboard keeps its place', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  try {
    await builtScene(page, stack);
    const { framed, objects, scenery } = splitScene, focused = (name: string) => expect(button(page, name).first()).toBeFocused();
    const parts: [string, inside: Spot, readonly number[], outside: Spot, readonly number[]][] = [
      ['Foreground', [.15, .7], objects[0]!.color, [.5, .05], scenery(.5, .05)],
      ['Frame', [.5, .19], framed(.5, .19), [.05, .05], scenery(.05, .05)],
      ['Runtime reels', [.5, .5], framed(.5, .5), [.5, .19], framed(.5, .19)],
    ];
    for (const [name, inside, bright, outside, faint] of parts) {
      await layer(page, name).click();
      await button(page, 'Refine').press('Enter');
      await focused('Keep');
      await expect.poll(() => brightness(page, inside, bright), name).toBeGreaterThan(.9);
      expect(await brightness(page, outside, faint), name).toBeLessThan(.7);
      if (name === 'Runtime reels') break;
      await button(page, 'Done reviewing').press('Enter');
      await focused('Refine');
    }

    // A quarter of the picture is shown. The stroke goes out below it and comes back.
    await page.getByRole('slider', { name: 'Zoom' }).fill('4');
    const path = await spots(page, [[.4, .5], [.4, .9], [.4, 1.3], [.6, 1.3], [.6, .9], [.6, .5]]);
    await page.mouse.move(path[0]!.x, path[0]!.y);
    await page.mouse.down();
    for (const { x, y } of path.slice(1)) await page.mouse.move(x, y, { steps: 8 });
    await page.mouse.up();
    const lines = marks(page).locator('polyline');
    await expect(lines).toHaveCount(2);
    const [left, top, width, height] = (await marks(page).getAttribute('viewBox'))!.split(' ').map(Number);
    for (const line of await lines.all()) for (const point of (await line.getAttribute('points'))!.split(' ')) {
      const [x, y] = point.split(',').map(Number);
      expect(x! >= left! && x! < left! + width! && y! >= top! && y! < top! + height!, point).toBe(true);
    }
    await button(page, 'Undo mark').click();
    await button(page, 'Undo mark').click();
    await button(page, 'Done reviewing').click();
    await focused('Refine');

    await layer(page, 'Foreground').click();
    await button(page, 'Refine').press('Enter');
    await button(page, 'Remove').press('Enter');
    await page.getByRole('slider', { name: 'Zoom' }).fill('1');
    await draw(page, [.09, .6], [.22, .6]);
    await button(page, 'Refine marked area').press('Enter');
    await expect(marks(page)).toHaveCount(0);
    await focused('Refine');
    await ready(page, 'Foreground');
    await button(page, 'Compare candidate 1').press('Enter');
    await focused('Keep current scene');
    await button(page, 'Keep current scene').first().press('Enter');
    await focused('Compare candidate 1');
    await button(page, 'Compare candidate 1').press('Enter');
    await expect(button(page, 'Apply').first()).toBeEnabled();
    await button(page, 'Apply').first().press('Enter');
    await expect(boards(page)).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Scene canvas' })).toBeFocused();
    await button(page, 'Restore Original').press('Enter');
    await expect(button(page, 'Restore Original')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Scene canvas' })).toBeFocused();
  } finally {
    await page.close();
    await stack.close();
  }
});

test('a lost answer is asked for again on the same layers, also after they moved, and not on another split', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  const count = () => stack.db.read(tx => tx.get("SELECT count(*) AS n FROM worker_jobs WHERE job ->> '$.payload.kind'='repairSplit'"))!.n;
  try {
    await builtScene(page, stack);
    const first = maskOf(stack);
    await button(page, 'Split again').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Split again' }).click();
    await expect(chat(page)).toContainText('The split with Combined is ready.', { timeout: 60_000 });
    // The server takes this one, but its answer never arrives.
    await page.route('**/splits/repairs', async route => {
      await route.fetch();
      await route.abort();
    }, { times: 1 });
    await layer(page, 'Foreground').click();
    const mark = async () => {
      await button(page, 'Refine').click();
      await button(page, 'Remove').click();
      await draw(page, [.15, .7]);
      await button(page, 'Refine marked area').click();
    };
    await mark();
    await expect(page.getByText('Request not confirmed. Check progress before trying again.')).toBeVisible();
    await ready(page, 'Foreground');
    await button(page, 'Done reviewing').click();

    await button(page, 'Compare splits').click();
    await button(page, 'Apply').first().click();
    await expect.poll(() => maskOf(stack)).not.toBe(first);
    await layer(page, 'Foreground').click();
    await mark();
    await expect(marks(page)).toHaveCount(0);
    await expect.poll(count).toBe(2);

    await button(page, 'Undo').click();
    await expect.poll(() => maskOf(stack)).toBe(first);
    await layer(page, 'Foreground').click();
    const x = page.getByLabel('X', { exact: true });
    await x.fill(String(Number(await x.inputValue()) + 20));
    await x.press('Enter');
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    await mark();
    await expect(marks(page)).toHaveCount(0);
    expect(count()).toBe(2);
  } finally {
    await page.close();
    await stack.close();
  }
});
