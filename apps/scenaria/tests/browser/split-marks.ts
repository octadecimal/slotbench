// A built split scene in the studio, with marks on its layers.
import { expect, type Page } from '@playwright/test';
import type { journeyPreview } from '../journey-preview.ts';

export type Stack = Awaited<ReturnType<typeof journeyPreview>>;
export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
export const chat = (page: Page) => page.getByRole('region', { name: 'Chat' });
const layers = (page: Page) => page.locator('.workbench-layers');
export const layer = (page: Page, name: string) => layers(page).getByRole('button', { name, exact: true });

async function concept(page: Page, stack: Stack) {
  await page.goto(stack.origin);
  await page.getByLabel('Username').fill('artist');
  await page.getByLabel('Password').fill('test');
  await button(page, 'Sign in').click();
  await page.getByLabel('Scene prompt').fill('A harbor at night. On the left, a diving bell. On the right, a coil of rope.');
  await button(page, 'Generate concept').click();
}

export async function builtScene(page: Page, stack: Stack, method = 'Combined') {
  await concept(page, stack);
  await button(page, 'Build Scene').first().click();
  await page.getByRole('radio', { name: method, exact: true }).check();
  await button(page, 'Confirm build').click();
  await expect(chat(page)).toContainText('Scene ready for editing.', { timeout: 60_000 });
}

export const boards = (page: Page) => page.locator('.split-boards figure');
/** What both sides show, once it differs from `before` on each of them. */
export async function pictures(page: Page, before: readonly Buffer[] = []) {
  let shown: Buffer[] = [];
  await expect.poll(async () => {
    shown = await Promise.all((await boards(page).locator('canvas').all()).map(canvas => canvas.screenshot()));
    return shown.length === 2 && shown.every((picture, i) => !before[i]?.equals(picture));
  }).toBe(true);
  return shown;
}

export const maskOf = (stack: Stack) => stack.db.read(tx => tx.get("SELECT document ->> '$.grid.maskId' AS mask FROM scene_revisions ORDER BY seq DESC LIMIT 1"))!.mask;
export const marks = (page: Page) => page.getByRole('img', { name: 'Mark source' });
export type Spot = readonly [x: number, y: number];

/** Where a part of the shown picture is on the page, from 0 to 1 on each axis. */
export async function spots(page: Page, path: readonly Spot[]) {
  const box = (await marks(page).boundingBox())!;
  return path.map(([x, y]) => ({ x: box.x + x * box.width, y: box.y + y * box.height }));
}

export async function draw(page: Page, ...path: Spot[]) {
  const count = await marks(page).locator('polyline').count();
  const [first, ...rest] = await spots(page, path);
  await page.mouse.move(first!.x, first!.y);
  await page.mouse.down();
  for (const { x, y } of rest) await page.mouse.move(x, y, { steps: 6 });
  await page.mouse.up();
  await expect(marks(page).locator('polyline')).toHaveCount(count + 1);
}

export async function refine(page: Page, name: string, mode: 'Keep' | 'Remove', ...path: Spot[]) {
  await layer(page, name).click();
  await button(page, 'Refine').click();
  await button(page, mode).click();
  await draw(page, ...path);
  await button(page, 'Refine marked area').click();
  await expect(marks(page)).toHaveCount(0);
}
/** Read from the page itself, because a phone shows one pane at a time. */
export const ready = (page: Page, part: string) =>
  expect(page.locator('[aria-label="Chat"]').getByText(`The new edge of the ${part} is ready.`)).toHaveCount(1, { timeout: 60_000 });
