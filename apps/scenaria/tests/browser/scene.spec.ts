import { SceneBody } from '../response.ts';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { expect, test, type Page } from '@playwright/test';

function button(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true });
}

async function openSecondEditor(page: Page) {
  const other = await page.context().newPage();
  await other.goto(page.url());
  // Both editors must finish their initial refresh on the same revision.
  // Otherwise a competing edit can queue behind it or become the first editor's baseline.
  for (const editor of [page, other]) {
    await expect(button(editor, 'Update right glow')).toBeEnabled();
  }
  return other;
}

async function set(page: Page, name: string, value: string) {
  const field = page.getByLabel(name, { exact: true });
  await field.fill(value);
  await field.press('Enter');
  await expect(field).toHaveValue(value);
}

const servers = new Map<Page, ReturnType<typeof fork>>();
test.afterEach(async ({ page }) => {
  const server = servers.get(page);
  if (server?.connected) {
    const exit = once(server, 'exit');
    server.disconnect();
    await exit;
  }
  servers.delete(page);
});

test.beforeEach(async ({ page }) => {
  const server = fork('tests/scene-preview.ts', [], { execArgv: ['--import', 'tsx'] });
  servers.set(page, server);
  const url: unknown = (await Promise.race([once(server, 'message'), once(server, 'exit').then(() => { throw new Error('Preview failed'); })]))[0];
    if (typeof url !== 'string') throw new Error('Expected a preview URL');
  await page.goto(String(url));
  await expect(button(page, 'Lantern pair')).toBeVisible({ timeout: 4000 });
});

test('Workbench keeps pane state and closes the narrow overlay before navigating layers', async ({ page }) => {
  await page.setViewportSize({ width: 1524, height: 840 });
  const chat = page.getByRole('region', { name: 'Chat', exact: true });
  const inspector = page.getByRole('region', { name: 'Inspector', exact: true });
  const scene = page.getByRole('region', { name: 'Scene canvas' });
  await expect(chat).toBeVisible();
  expect((await chat.boundingBox())?.width).toBe(392);
  expect((await inspector.boundingBox())?.width).toBe(328);
  const divider = page.getByRole('separator', { name: 'Resize Chat' });
  const grip = (await divider.boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 + 16, grip.y + grip.height / 2);
  await page.mouse.up();
  await expect(divider).toHaveAttribute('aria-valuenow', '408');
  await divider.press('Home');
  await expect(divider).toHaveAttribute('aria-valuenow', '260');
  await divider.press('ArrowRight');
  await expect(divider).toHaveAttribute('aria-valuenow', '276');
  expect((await chat.boundingBox())?.width).toBe(276);
  await button(page, 'Left lantern').click();
  await page.getByRole('button', { name: /^Layers/ }).click();
  await expect(button(page, 'Left lantern')).toBeHidden();
  await page.getByRole('button', { name: /^Layers/ }).click();
  await expect(button(page, 'Left lantern')).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'Placement').click();
  await expect(page.getByRole('spinbutton', { name: 'X', exact: true })).toBeHidden();
  await expect(button(page, 'Left lantern')).toBeVisible();
  await button(page, 'Placement').click();
  await button(page, 'Left lantern').press(']');
  await expect(button(page, 'Show Inspector')).toBeFocused();
  await button(page, 'Show Inspector').click();
  await expect(button(page, 'Left lantern')).toBeFocused();

  await page.setViewportSize({ width: 700, height: 720 });
  await button(page, 'Show Chat').click();
  await expect(inspector).toBeHidden();
  await button(page, 'Show Inspector').first().click();
  await expect(chat).toBeHidden();
  expect((await inspector.boundingBox())?.width).toBe(420);
  await page.getByRole('spinbutton', { name: 'X', exact: true }).press('Escape');
  await expect(inspector).toBeVisible();
  await button(page, 'Left lantern').press('Escape');
  await expect(inspector).toBeHidden();
  await expect(button(page, 'Show Inspector').first()).toBeFocused();
  expect((await scene.boundingBox())!.width).toBeGreaterThanOrEqual(300);
  await scene.press('Escape');
  await page.setViewportSize({ width: 1524, height: 840 });
  await expect(button(page, 'Lantern pair')).toHaveAttribute('aria-pressed', 'true');
  expect((await chat.boundingBox())?.width).toBe(276);
});

test('narrow Tools reveals History and keeps Placement folded across navigation', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 720 });
  const tools = page.getByText('Tools', { exact: true });
  const history = button(page, 'History');
  await tools.click();
  await history.click();
  await expect(page.getByRole('heading', { name: 'Inspector' })).toBeVisible();
  await expect(history).toBeHidden();
  await tools.click();
  await history.click();
  await button(page, 'Left lantern').click();
  await button(page, 'Placement').click();
  await button(page, 'Right lantern').click();
  await expect(button(page, 'Placement')).toHaveAttribute('aria-expanded', 'false');
  await tools.click();
  await history.click();
  await tools.click();
  await history.click();
  await expect(button(page, 'Placement')).toHaveAttribute('aria-expanded', 'false');
  await tools.click();
  await page.keyboard.press('Escape');
  await expect(tools).toBeFocused();
  await expect(history).toBeHidden();
  await tools.click();
  await page.getByRole('heading', { name: 'Inspector' }).click();
  await expect(history).toBeHidden();
  await expect(tools).toBeFocused();
});

test('nested picking, locked adjustments, automatic revision, undo and reopen', async ({ page }) => {
  const canvas = page.locator('canvas');
  await expect(canvas).toHaveAttribute('width', '320');
  const box = (await canvas.boundingBox())!;
  const position = { x: box.width * 26 / 320, y: box.height * 116 / 180 };
  const selected = (name: string) => expect(page.locator('.workspace-inspector h3')).toHaveText(name);
  await canvas.click({ position });
  await selected('Lantern pair');
  await canvas.dblclick({ position });
  await selected('Left lantern');
  await canvas.click({ position, modifiers: ['Control'] });
  await selected('Artwork');
  await page.keyboard.press('Escape');
  await selected('Left lantern');
  await expect(page.getByRole('region', { name: 'Chat', exact: true })).toContainText('Left lantern');
  await page.getByLabel('Protection').selectOption('layout');
  page.once('dialog', dialog => dialog.dismiss());
  await page.getByLabel('X', { exact: true }).fill('30');
  await page.getByLabel('X', { exact: true }).press('Enter');
  await expect(page.getByLabel('X', { exact: true })).toHaveValue('26');
  page.once('dialog', dialog => dialog.accept());
  await set(page, 'X', '35');
  await expect(page.getByRole('status')).toHaveText('Saved');
  await button(page, 'Update right glow').click();
  await expect(page.getByText('Right glow updated')).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await page.keyboard.press('Control+z');
  await expect(page.getByLabel('X', { exact: true })).toHaveValue('26');
  await expect(page.getByRole('status')).toHaveText('Saved');
  await expect(button(page, 'Redo')).toBeEnabled();
  await page.reload();
  await button(page, 'Left lantern').click();
  await expect(page.getByLabel('Protection')).toHaveValue('layout');
  await expect(page.getByLabel('X', { exact: true })).toHaveValue('26');
  await button(page, 'Glow').last().click();
  await expect(page.getByLabel('Opacity')).toHaveValue('0.35');
  await expect(button(page, 'Undo')).toBeDisabled();
  await expect(button(page, 'Redo')).toBeDisabled();
});

test('save a grouped snapshot, compare, preserve locks, restore and save after restore', async ({ page }) => {
  await button(page, 'Left lantern').click();
  await set(page, 'X', '45');
  await set(page, 'Scale Y', '1.2');
  await button(page, 'History').click();
  await page.getByLabel('Snapshot name').fill('Twilight');
  await button(page, 'Save snapshot').click();
  await expect(page.getByText('Manual edits (2)')).toBeVisible();
  await expect(page.getByText('Prompt · Build')).toBeVisible();
  await button(page, 'History').click();
  await set(page, 'X', '62');
  await page.getByLabel('Protection').selectOption('artwork');
  await button(page, 'History').click();
  await page.getByText('Twilight').click();
  await expect(page.getByText(/Move to 45, 164/)).toBeVisible();
  await page.getByRole('separator', { name: 'Compare scenes' }).press('ArrowLeft');
  await expect(page.getByRole('separator', { name: 'Compare scenes' })).toHaveAttribute('aria-valuenow', '45');
  page.once('dialog', dialog => dialog.accept());
  await button(page, 'Restore scene').click();
  await expect(page.getByText('Whole scene restored')).toBeVisible();
  await button(page, 'History').click();
  await expect(button(page, 'Undo')).toBeDisabled();
  await expect(button(page, 'Redo')).toBeDisabled();
  await expect(page.getByLabel('X', { exact: true })).toHaveValue('45');
  await expect(page.getByLabel('Protection')).toHaveValue('artwork');
  await set(page, 'X', '37');
  await expect(page.getByRole('status')).toHaveText('Saved');
  await page.reload();
  await button(page, 'Left lantern').click();
  await expect(page.getByLabel('X', { exact: true })).toHaveValue('37');
  await expect(page.getByLabel('Scale Y')).toHaveValue('1.2');
});

test('lost acknowledgment, queued edits and account changes never duplicate or cross accounts', async ({ page }) => {
  const requests: string[] = [];
  await page.route('**/fixture/commands', async route => {
    requests.push(route.request().postData()!);
    if (requests.length === 1) {
      expect((await route.fetch()).status()).toBe(201);
      await route.abort();
    } else await route.continue();
  });
  await button(page, 'Left lantern').click();
  await set(page, 'X', '48');
  await expect(page.getByRole('status')).toHaveText('Offline · unsaved');
  await expect(button(page, 'Update right glow')).toBeDisabled();
  await page.context().setOffline(true);
  await set(page, 'Scale X', '1.5');
  await button(page, 'Hide').click();
  const warned = await page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
  expect(warned).toBe(true);
  await button(page, 'Switch demo account').click();
  await page.context().setOffline(false);
  await expect(page.getByRole('status')).toContainText('Account changed');
  await expect(page.locator('canvas')).toHaveCount(0);
  expect(requests).toHaveLength(1);
  await button(page, 'Switch demo account').click();
  await expect(page.getByRole('status')).toHaveText('Saved');
  expect(requests).toHaveLength(4);
  expect(requests[1]).toBe(requests[0]);
  await page.reload();
  await button(page, 'Left lantern').click();
  await expect(page.getByLabel('X', { exact: true })).toHaveValue('48');
  await expect(page.getByLabel('Scale X')).toHaveValue('1.5');
  await expect(button(page, 'Show')).toBeVisible();
});

for (const reapply of [false, true]) {
  test('conflict with a second editor · ' + (reapply ? 'selected reapply' : 'discard'), async ({ page, context }) => {
    const other = await openSecondEditor(page);
    await button(other, 'Left lantern').click();
    // Verify the competing revision itself as well as the editor's acknowledgment.
    const saved = other.waitForResponse('**/fixture/commands');
    await set(other, 'X', '40');
    const receipt = await saved;
    expect(receipt.status()).toBe(201);
    expect(SceneBody.parse(await receipt.json()).scene.layouts.landscape.placements.left!.position.x).toBe(40);
    await expect(other.getByRole('status')).toHaveText('Saved');
    await other.close();
    await context.setOffline(true);
    await button(page, 'Left lantern').click();
    await set(page, 'X', '63');
    await button(page, 'Hide').click();
    await page.setViewportSize({ width: 1000, height: 720 });
    await expect(page.getByRole('region', { name: 'Chat', exact: true })).toBeVisible();
    await context.setOffline(false);
    await expect(page.getByRole('status')).toHaveText('Conflict');
    await expect(page.getByRole('separator', { name: 'Compare scenes' })).toBeVisible();
    const resolve = button(page, reapply ? 'Reapply selected' : 'Discard pending edits');
    if (reapply) await page.getByRole('checkbox', { name: /Move to 63/ }).check();
    page.once('dialog', dialog => dialog.dismiss());
    await resolve.click();
    await expect(page.getByRole('status')).toHaveText('Conflict');
    page.once('dialog', dialog => dialog.accept());
    await resolve.click();
    await expect(page.getByRole('status')).toHaveText('Saved');
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(button(page, 'Hide')).toBeVisible();
    const x = page.getByLabel('X', { exact: true });
    await expect(x).toHaveValue(reapply ? '63' : '40');
    if (reapply) {
      await button(page, 'Undo').click();
      await expect(x).toHaveValue('40');
      await expect(page.getByRole('status')).toHaveText('Saved');
    }
    await expect(button(page, 'Undo')).toBeDisabled();
    await page.reload();
    await button(page, 'Left lantern').click();
    await expect(x).toHaveValue('40');
  });
}


test('drag and resize, reorder, pivot, switch artwork and edit a linked glow at 1440 px', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await button(page, 'Left lantern').click();
  await expect(page.locator('canvas')).toHaveAttribute('width', '320');
  const canvas = (await page.locator('canvas').boundingBox())!;
  const start = { x: canvas.x + canvas.width * 26 / 320, y: canvas.y + canvas.height * 116 / 180 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + canvas.width / 10, start.y, { steps: 4 });
  await page.mouse.up();
  const x = page.getByLabel('X', { exact: true });
  const moved = await x.inputValue();
  expect(Number(moved)).toBeCloseTo(58, 0);
  await expect(page.getByRole('status')).toHaveText('Saved');
  const handle = (await button(page, 'Resize selection').boundingBox())!;
  await page.mouse.move(handle.x + 6, handle.y + 6);
  await page.mouse.down();
  await page.mouse.move(handle.x + 26, handle.y + 6, { steps: 4 });
  await page.mouse.up();
  const scale = await page.getByLabel('Scale X').inputValue();
  expect(Number(scale)).toBeGreaterThan(1);
  await set(page, 'Pivot X', '16');
  await page.getByLabel('Artwork variant').selectOption('left-2');
  await expect(x).toHaveValue(moved);
  await expect(page.getByLabel('Pivot X')).toHaveValue('20');
  await button(page, 'Lower').click();
  await button(page, 'Glow').last().click();
  await set(page, 'Opacity', '0.4');
  await set(page, 'Y', '-5');
  await set(page, 'Scale X', '0.9');
  await page.getByLabel('Color').fill('#2288ff');
  await expect(page.getByRole('status')).toHaveText('Saved');
  await button(page, 'Garden').click();
  await button(page, 'Solo').click();
  await expect(button(page, 'Solo')).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await button(page, 'Glow').last().click();
  await expect(page.getByLabel('Opacity')).toHaveValue('0.4');
  await expect(page.getByLabel('Color')).toHaveValue('#2288ff');
  await expect(page.getByLabel('Y', { exact: true })).toHaveValue('-5');
  await expect(page.getByLabel('Scale X')).toHaveValue('0.9');
  await button(page, 'Left lantern').click();
  await expect(button(page, 'Lower')).toBeDisabled();
  await expect(x).toHaveValue(moved);
  await expect(page.getByLabel('Scale X')).toHaveValue(scale);
  await expect(page.getByLabel('Artwork variant')).toHaveValue('left-2');
  await page.getByLabel('Artwork variant').selectOption('left-1');
  await expect(page.getByLabel('Pivot X')).toHaveValue('16');
  await expect(page.getByRole('status')).toHaveText('Saved');
});

test('reconnect replays two independent edits across a director update without losing undo', async ({ page, context }) => {
  await button(page, 'Left lantern').click();
  await expect(button(page, 'Update right glow')).toBeEnabled();
  await context.setOffline(true);
  await set(page, 'X', '62');
  await set(page, 'Scale X', '1.4');
  await updateLighting(page);
  await context.setOffline(false);
  await expect(page.getByRole('status')).toHaveText('Saved');
  await expect(button(page, 'Update right glow')).toBeEnabled();
  await expect(page.getByLabel('Scale X')).toHaveValue('1.4');
  await button(page, 'Undo').click();
  await expect(page.getByLabel('Scale X')).toHaveValue('1');
  await expect(page.getByLabel('X', { exact: true })).toHaveValue('62');
  await button(page, 'Undo').click();
  await expect(page.getByLabel('X', { exact: true })).toHaveValue('26');
  await expect(page.getByRole('status')).toHaveText('Saved');
  await button(page, 'Glow').last().click();
  await expect(page.getByLabel('Opacity')).toHaveValue('0.35');
});

async function dragLantern(page: Page, pixels: number, halfway?: () => Promise<void>, initialPixels = pixels / 2) {
  await expect(page.locator('canvas')).toHaveAttribute('width', '320');
  const box = (await page.locator('canvas').boundingBox())!;
  const x = box.x + box.width * 26 / 320;
  const y = box.y + box.height * 116 / 180;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + initialPixels, y);
  await halfway?.();
  await page.mouse.move(x + pixels, y);
  await page.mouse.up();
}

async function delayReceipt(page: Page) {
  const gate = Promise.withResolvers<void>();
  await page.route('**/fixture/commands', async route => {
    const response = await route.fetch();
    await gate.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  return gate.resolve;
}

test('a save receipt mid-drag keeps the original anchor', async ({ page }) => {
  await button(page, 'Left lantern').click();
  const release = await delayReceipt(page);
  await set(page, 'Scale Y', '0.9');
  await expect(page.getByRole('status')).toHaveText('Saving…');
  await dragLantern(page, 40, async () => {
    release();
    await expect(page.getByRole('status')).toHaveText('Saved');
  });
  await expect(page.getByRole('status')).toHaveText('Saved');
  const box = (await page.locator('canvas').boundingBox())!;
  expect(Number(await page.getByLabel('X', { exact: true }).inputValue())).toBeCloseTo(26 + 40 * 320 / box.width, 0);
  await button(page, 'Undo').click();
  await expect(page.getByLabel('Scale Y')).toHaveValue('0.9');
  await expect(page.getByRole('status')).toHaveText('Saved');
});

for (const started of [false, true]) {
  test('a transparent glow keeps its resize across a receipt · ' + (started ? 'moving' : 'held'), async ({ page }) => {
    await button(page, 'Glow').last().click();
    const release = await delayReceipt(page);
    await set(page, 'Opacity', '0');
    await expect(page.getByRole('status')).toHaveText('Saving…');
    const handle = (await button(page, 'Resize selection').boundingBox())!;
    await page.mouse.move(handle.x + 6, handle.y + 6);
    await page.mouse.down();
    if (started) await page.mouse.move(handle.x + 16, handle.y + 6);
    release();
    await expect(page.getByRole('status')).toHaveText('Saved');
    await page.mouse.move(handle.x + 36, handle.y + 6);
    await page.mouse.up();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByRole('status')).toHaveText('Saved');
    expect(Number(await page.getByLabel('Scale X').inputValue())).toBeGreaterThan(1);
    await button(page, 'Undo').click();
    await expect(page.getByLabel('Scale X')).toHaveValue('1');
    await expect(page.getByLabel('Opacity')).toHaveValue('0');
  });
}

test('selecting the frame on the canvas saves the focused Inspector draft', async ({ page }) => {
  await button(page, 'Left lantern').click();
  const field = page.getByLabel('X', { exact: true });
  await field.fill('35');
  const canvas = page.locator('canvas');
  const box = (await canvas.boundingBox())!;
  await canvas.click({ position: { x: box.width / 2, y: box.height * 25 / 180 } });
  await expect(page.locator('.workspace-inspector h3')).toHaveText('Gilded frame');
  await expect(page.getByRole('status')).toHaveText('Saved');
  await button(page, 'Left lantern').click();
  await expect(field).toHaveValue('35');
  await expect(button(page, 'Undo')).toBeEnabled();
  await page.reload();
  await button(page, 'Left lantern').click();
  await expect(field).toHaveValue('35');
});

async function prepareAccessWarning(page: Page) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await button(page, 'Left lantern').click();
  await page.route('**/fixture/commands', route => route.fulfill({ status: 403 }), { times: 1 });
  await set(page, 'X', '30');
  await expect(page.getByRole('alert')).toContainText('Access unavailable');
  await page.context().setOffline(true);
  await page.getByLabel('X', { exact: true }).fill('35');
  const canvas = page.locator('canvas');
  const box = (await canvas.boundingBox())!;
  // Just inside the top edge of the frame, two scene pixels above the reels.
  return { canvas, box, x: box.x + box.width / 2, y: box.y + box.height * 28 / 180 };
}

test('clearing an access warning keeps the original canvas pick and drag distance', async ({ page, context }) => {
  const { box, x, y } = await prepareAccessWarning(page);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.mouse.move(x + 40, y);
  await page.mouse.up();
  await expect(page.locator('.workspace-inspector h3')).toHaveText('Gilded frame');
  await context.setOffline(false);
  await expect(page.getByRole('status')).toHaveText('Saved');
  const field = page.getByLabel('X', { exact: true });
  expect(Number(await field.inputValue())).toBeCloseTo(160 + 40 * 320 / box.width, 0);
  await expect(page.getByLabel('Y', { exact: true })).toHaveValue('90');
  await button(page, 'Left lantern').click();
  await expect(field).toHaveValue('35');
});

test('a double-click stays on the frame when the access warning clears', async ({ page, context }) => {
  const { canvas, box, x, y } = await prepareAccessWarning(page);
  await page.mouse.dblclick(x, y);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.locator('.workspace-inspector h3')).toHaveText('Gilded frame');
  expect(await canvas.boundingBox()).toEqual(box);
  await context.setOffline(false);
  await expect(page.getByRole('status')).toHaveText('Saved');
});

for (const accept of [true, false]) {
  test('canvas picking follows the protected draft decision · ' + (accept ? 'accept' : 'dismiss'), async ({ page }) => {
    await button(page, 'Left lantern').click();
    await page.getByLabel('Protection').selectOption('layout');
    await expect(page.getByRole('status')).toHaveText('Saved');
    let prompts = 0;
    page.on('dialog', async dialog => {
      prompts++;
      if (accept) await dialog.accept();
      else await dialog.dismiss();
    });
    const field = page.getByLabel('X', { exact: true });
    await field.fill('55');
    const canvas = page.locator('canvas');
    const box = (await canvas.boundingBox())!;
    // At X=55 the lantern would cover the frame's left edge.
    await canvas.click({ position: { x: box.width * 55 / 320, y: box.height * 116 / 180 } });
    await expect(page.getByRole('status')).toHaveText('Saved');
    expect(prompts).toBe(1);
    await expect(page.locator('.workspace-inspector h3')).toHaveText(accept ? 'Left lantern' : 'Gilded frame');
    await button(page, 'Left lantern').click();
    await expect(field).toHaveValue(accept ? '55' : '26');
    await expect(page.getByLabel('Protection')).toHaveValue('layout');
  });
}

test('releasing left while holding right finishes exactly one move', async ({ page }) => {
  await button(page, 'Left lantern').click();
  await expect(page.locator('canvas')).toHaveAttribute('width', '320');
  const box = (await page.locator('canvas').boundingBox())!;
  const x = box.x + box.width * 26 / 320;
  const y = box.y + box.height * 116 / 180;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 40, y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.up();
  try {
    await expect(button(page, 'Undo')).toBeEnabled();
  } finally {
    await page.mouse.up({ button: 'right' });
  }
  await expect(page.getByRole('status')).toHaveText('Saved');
  const field = page.getByLabel('X', { exact: true });
  expect(Number(await field.inputValue())).toBeCloseTo(26 + 40 * 320 / box.width, 0);
  await button(page, 'Undo').click();
  await expect(field).toHaveValue('26');
  await expect(button(page, 'Undo')).toBeDisabled();
});

for (const accept of [true, false]) for (const next of ['hover', 'Ctrl-click']) {
  const response = accept ? 'accept' : 'dismiss';
  test('a mouse release inside a lock prompt ends the press · ' + response + ' ' + next, async ({ page }) => {
    await button(page, 'Left lantern').click();
    await page.getByLabel('Protection').selectOption('layout');
    await expect(page.getByRole('status')).toHaveText('Saved');
    const box = (await page.locator('canvas').boundingBox())!;
    const x = box.x + box.width * 26 / 320;
    const y = box.y + box.height * 116 / 180;
    const field = page.getByLabel('X', { exact: true });
    await field.fill('35');
    await page.mouse.move(x, y);
    // Blurring the field opens a native dialog during pointerdown. Release
    // before handling it so the canvas may lose capture without pointerup.
    const opened = page.waitForEvent('dialog');
    const down = page.mouse.down();
    const dialog = await opened;
    await page.mouse.up();
    if (accept) await dialog.accept();
    else await dialog.dismiss();
    await down;
    await expect(field).toHaveValue(accept ? '35' : '26');
    const selection = page.locator('.scene-box');
    const before = await selection.boundingBox();
    let extra = 0;
    page.on('dialog', async prompt => { extra++; await prompt.dismiss(); });
    if (next === 'hover') {
      await page.mouse.move(x + 60, y);
      const after = await selection.boundingBox();
      await page.mouse.click(x + 60, y);
      expect(after).toEqual(before);
    } else {
      // No intervening pointermove or implicit move from mouse.click.
      await page.keyboard.down('Control');
      await page.mouse.down();
      await page.mouse.up();
      await page.keyboard.up('Control');
      await expect(page.locator('.workspace-inspector h3')).toHaveText('Artwork');
    }
    expect(extra).toBe(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
}

test('Escape during a drag goes up one layer without a scene change warning', async ({ page }) => {
  await button(page, 'Left lantern').click();
  await dragLantern(page, 40, () => page.keyboard.press('Escape'));
  await expect(page.locator('.workspace-inspector h3')).toHaveText('Lantern pair');
  await expect(button(page, 'Undo')).toBeDisabled();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('resolving a conflict clears the interrupted drag warning', async ({ page, context }) => {
  const other = await openSecondEditor(page);
  await button(other, 'Gilded frame').click();
  await set(other, 'X', '162');
  await expect(other.getByRole('status')).toHaveText('Saved');
  await other.close();
  await context.setOffline(true);
  await button(page, 'Gilded frame').click();
  await set(page, 'X', '148');
  await button(page, 'Left lantern').click();
  await dragLantern(page, 40, async () => {
    await context.setOffline(false);
    await expect(page.getByRole('status')).toHaveText('Conflict');
  });
  await expect(page.getByText(/Drag cancelled/)).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await button(page, 'Discard pending edits').click();
  await expect(page.getByRole('status')).toHaveText('Saved');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(button(page, 'Undo')).toBeDisabled();
});

test('restoring the scene clears the interrupted drag warning', async ({ page }) => {
  const other = await openSecondEditor(page);
  await button(other, 'Left lantern').click();
  await button(page, 'Left lantern').click();
  await dragLantern(page, 40, async () => {
    await set(other, 'X', '35');
    await expect(other.getByRole('status')).toHaveText('Saved');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.getByRole('alert')).toContainText('Drag cancelled');
  });
  await other.close();
  await button(page, 'History').click();
  await page.getByText('Prompt · Build').click();
  page.once('dialog', dialog => dialog.accept());
  await button(page, 'Restore scene').click();
  await expect(page.getByText('Whole scene restored')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('resizing after a cancelled drag keeps the handle aligned with its pivot', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const other = await openSecondEditor(page);
  await button(other, 'Left lantern').click();
  await button(page, 'Left lantern').click();
  const canvas = page.locator('canvas');
  await expect(canvas).toHaveAttribute('width', '320');
  const box = (await canvas.boundingBox())!;
  await dragLantern(page, 40, async () => {
    await set(other, 'X', '35');
    await expect(other.getByRole('status')).toHaveText('Saved');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.getByRole('alert')).toContainText('Drag cancelled');
  });
  await other.close();
  const withWarning = await canvas.boundingBox();
  const handle = (await button(page, 'Resize selection').boundingBox())!;
  const x = handle.x + handle.width / 2;
  const y = handle.y + handle.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.mouse.move(x, y + 20);
  await page.mouse.up();
  await expect(page.getByRole('status')).toHaveText('Saved');
  // The handle starts 20 scene pixels to the right of the lantern's bottom pivot.
  const factor = Math.hypot(20, 20 * 180 / box.height) / 20;
  for (const label of ['Scale X', 'Scale Y']) {
    expect(Number(await page.getByLabel(label).inputValue())).toBeCloseTo(factor, 2);
  }
  expect(withWarning).toEqual(box);
  expect(await canvas.boundingBox()).toEqual(box);
});

test('a changed parent transform cancels a drag visibly through later lighting updates', async ({ page }) => {
  const other = await openSecondEditor(page);
  await button(other, 'Lantern pair').click();
  await button(page, 'Left lantern').click();
  await dragLantern(page, 40, async () => {
    await set(other, 'Scale X', '1.2');
    await expect(other.getByRole('status')).toHaveText('Saved');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.getByRole('alert')).toContainText('Drag cancelled');
    await updateLighting(page);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(button(page, 'Update right glow')).toBeEnabled();
    await expect(page.getByRole('alert')).toContainText('Drag cancelled');
  });
  await other.close();
  await expect(page.getByLabel('X', { exact: true })).toHaveValue('26');
  await expect(button(page, 'Undo')).toBeDisabled();
  await set(page, 'X', '42');
  await expect(page.getByRole('status')).toHaveText('Saved');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('a second save receipt keeps the drag cancellation visible until selection changes', async ({ page }) => {
  const other = await openSecondEditor(page);
  await button(other, 'Lantern pair').click();
  const gate = Promise.withResolvers<void>();
  await page.route('**/fixture/commands', async route => {
    await gate.promise;
    await route.continue();
  }, { times: 1 });
  await button(page, 'Gilded frame').click();
  await set(page, 'X', '148');
  await set(page, 'Scale X', '1.1');
  await button(page, 'Left lantern').click();
  await dragLantern(page, 40, async () => {
    await set(other, 'Scale X', '1.2');
    await expect(other.getByRole('status')).toHaveText('Saved');
    gate.resolve();
    await expect(page.getByRole('status')).toHaveText('Saved');
  });
  await other.close();
  await expect(page.getByRole('alert')).toContainText('Drag cancelled');
  await expect(page.getByLabel('X', { exact: true })).toHaveValue('26');
  await button(page, 'Gilded frame').click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByLabel('Scale X')).toHaveValue('1.1');
});

test('a slight pointer wobble selects without editing', async ({ page }) => {
  await dragLantern(page, 1);
  await expect(page.locator('.workspace-inspector h3')).toHaveText('Lantern pair');
  await expect(button(page, 'Undo')).toBeDisabled();
  await expect(page.getByLabel('X', { exact: true })).toHaveValue('0');
});

test('a picker gesture is one protected adjustment and one undo', async ({ page }) => {
  await button(page, 'Glow').last().click();
  await page.getByLabel('Protection').selectOption('artwork');
  await expect(page.getByRole('status')).toHaveText('Saved');
  let approvals = 0;
  page.on('dialog', async dialog => { approvals++; await dialog.accept(); });
  const color = page.getByLabel('Color');
  await color.evaluate((input: HTMLInputElement) => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.bind(input);
    for (const tint of ['#ff0000', '#ee1100', '#dd2200', '#cc3300', '#bb4400']) {
      setValue(tint);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.getByRole('status')).toHaveText('Saved');
  await expect(color).toHaveValue('#bb4400');
  expect(approvals).toBe(1);
  await button(page, 'Undo').click();
  await expect(color).toHaveValue('#ffb445');
  await expect(page.getByRole('status')).toHaveText('Saved');
});

test('a pending snapshot name survives an autosave receipt', async ({ page }) => {
  const gate = Promise.withResolvers<void>();
  await page.route('**/fixture/commands', async route => {
    await gate.promise;
    await route.continue();
  });
  await button(page, 'Left lantern').click();
  await set(page, 'X', '40');
  await button(page, 'History').click();
  await page.getByLabel('Snapshot name').fill('Twilight');
  gate.resolve();
  await expect(page.getByRole('status')).toHaveText('Saved');
  await expect(page.getByLabel('Snapshot name')).toHaveValue('Twilight');
  await button(page, 'Save snapshot').click();
  await expect(page.getByText('Twilight')).toBeVisible();
});

async function updateLighting(page: Page) {
  const response = await fetch(new URL('/fixture/automatic', page.url()), {
    method: 'POST', headers: { 'x-scene-demo': '1' }, body: '{}',
  });
  expect(response.status).toBe(200);
}

for (const scenario of ['first', 'behind a frame edit', 'after two cancelling updates']) {
  test('override needs renewed consent on a changed base · ' + scenario, async ({ page, context }) => {
    await button(page, 'Left lantern').click();
    await page.getByLabel('Protection').selectOption('layout');
    await expect(page.getByRole('status')).toHaveText('Saved');
    await context.setOffline(true);
    if (scenario !== 'first') {
      await button(page, 'Gilded frame').click();
      await set(page, 'X', '148');
      await button(page, 'Left lantern').click();
    }
    let approvals = 0;
    page.on('dialog', async dialog => { approvals++; await dialog.accept(); });
    await set(page, 'X', '58');
    expect(approvals).toBe(1);
    await updateLighting(page);
    if (scenario === 'after two cancelling updates') await updateLighting(page);
    await context.setOffline(false);
    await expect(page.getByRole('status')).toHaveText('Conflict');
    const saved = await page.request.get(new URL('/fixture', page.url()).href, { headers: { 'x-scene-demo': '1' } });
    const { placements } = SceneBody.parse(await saved.json()).scene.layouts.landscape;
    expect(placements.left!.position.x).toBe(26);
    if (scenario !== 'first') expect(placements.frame!.position.x).toBe(148);
    await page.getByRole('checkbox', { name: /Move to 58/ }).check();
    await button(page, 'Reapply selected').click();
    await expect(page.getByRole('status')).toHaveText('Saved');
    expect(approvals).toBe(2);
    await page.reload();
    await button(page, 'Left lantern').click();
    await expect(page.getByLabel('X', { exact: true })).toHaveValue('58');
    await expect(page.getByLabel('Protection')).toHaveValue('layout');
  });
}

test('a stale snapshot retains its draft until saved against the reviewed scene', async ({ page }) => {
  await button(page, 'History').click();
  const name = page.getByLabel('Snapshot name');
  await name.fill('Twilight');
  await updateLighting(page);
  await button(page, 'Save snapshot').click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(name).toHaveValue('Twilight');
  await button(page, 'Save snapshot').click();
  await expect(page.getByText('Twilight')).toBeVisible();
  await expect(name).toHaveValue('');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('a stale snapshot leaves an unrelated queued move and its undo intact', async ({ page }) => {
  const gate = Promise.withResolvers<void>();
  await page.route('**/fixture/history', async route => {
    if (route.request().method() === 'POST') await gate.promise;
    await route.continue();
  });
  await button(page, 'History').click();
  await page.getByLabel('Snapshot name').fill('Dusk');
  await button(page, 'Save snapshot').click();
  await button(page, 'Left lantern').click();
  await set(page, 'X', '55');
  await updateLighting(page);
  gate.resolve();
  await expect(page.getByRole('status')).toHaveText('Saved');
  await expect(page.getByRole('alert')).toContainText('Snapshot');
  await button(page, 'Undo').click();
  await expect(page.getByRole('status')).toHaveText('Saved');
  await expect(page.getByLabel('X', { exact: true })).toHaveValue('26');
  await button(page, 'Glow').last().click();
  await expect(page.getByLabel('Opacity')).toHaveValue('0.35');
  await button(page, 'History').click();
  await expect(page.getByLabel('Snapshot name')).toHaveValue('Dusk');
  await page.getByLabel('Snapshot name').clear();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('a placement refresh during a stationary click does not report a cancelled drag', async ({ page }) => {
  const other = await openSecondEditor(page);
  await button(other, 'Left lantern').click();
  await button(page, 'Left lantern').click();
  await dragLantern(page, 0, async () => {
    await set(other, 'X', '35');
    await expect(other.getByRole('status')).toHaveText('Saved');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.getByLabel('X', { exact: true })).toHaveValue('35');
  });
  await other.close();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(button(page, 'Undo')).toBeDisabled();
});

test('a drag starting after a held press uses the refreshed pose and protection', async ({ page }) => {
  const other = await openSecondEditor(page);
  await button(other, 'Left lantern').click();
  await button(page, 'Left lantern').click();
  let confirmations = 0;
  page.on('dialog', async dialog => { confirmations++; await dialog.accept(); });
  await dragLantern(page, 60, async () => {
    await set(other, 'X', '35');
    await other.getByLabel('Protection').selectOption('layout');
    await expect(other.getByRole('status')).toHaveText('Saved');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.getByLabel('X', { exact: true })).toHaveValue('35');
    await expect(page.getByLabel('Protection')).toHaveValue('layout');
    await expect(page.getByRole('alert')).toHaveCount(0);
  }, 0);
  await other.close();
  await expect(page.getByRole('status')).toHaveText('Saved');
  const box = (await page.locator('canvas').boundingBox())!;
  expect(Number(await page.getByLabel('X', { exact: true }).inputValue())).toBeCloseTo(35 + 60 * 320 / box.width, 0);
  expect(confirmations).toBe(1);
  await button(page, 'Undo').click();
  await expect(page.getByLabel('X', { exact: true })).toHaveValue('35');
  expect(confirmations).toBe(2);
});

test('a held press on a now hidden subtree reports cancellation only if it moves', async ({ page }) => {
  const other = await openSecondEditor(page);
  await button(other, 'Lantern pair').click();
  await button(page, 'Left lantern').click();
  await dragLantern(page, 60, async () => {
    await button(other, 'Hide').click();
    await expect(other.getByRole('status')).toHaveText('Saved');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(button(page, 'Lantern pair')).toContainText('Hidden');
    await expect(page.getByRole('alert')).toHaveCount(0);
  }, 0);
  await other.close();
  await expect(page.getByRole('alert')).toContainText('Drag cancelled');
  await expect(button(page, 'Undo')).toBeDisabled();
  await expect(page.getByLabel('X', { exact: true })).toHaveValue('26');
});

test('a moved resize handle cannot resize from its old anchor', async ({ page }) => {
  const other = await openSecondEditor(page);
  await button(other, 'Left lantern').click();
  await button(page, 'Left lantern').click();
  const handle = (await button(page, 'Resize selection').boundingBox())!;
  await page.mouse.move(handle.x + 6, handle.y + 6);
  await page.mouse.down();
  await set(other, 'X', '42');
  await expect(other.getByRole('status')).toHaveText('Saved');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByLabel('X', { exact: true })).toHaveValue('42');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.mouse.move(handle.x + 36, handle.y + 6);
  await page.mouse.up();
  await other.close();
  await expect(page.getByRole('alert')).toContainText('Drag cancelled');
  await expect(page.getByLabel('Scale X')).toHaveValue('1');
  await expect(button(page, 'Undo')).toBeDisabled();
});

test('phone workbench bar keeps every control and its focus ring inside the viewport and uncovered', async ({ page }) => {
  for (const width of [320, 360, 390, 430, 520, 640]) {
    await page.setViewportSize({ width, height: 844 });
    const bar = page.locator('.workbench-bar');
    const barBox = (await bar.boundingBox())!;
    if (width >= 360 && width <= 640) {
      expect(barBox.height, `unwrapped workbench bar height at ${width}px`).toBeLessThanOrEqual(48);
    }
    // Without Tours or Retry, the brand mark stays visible in the phone bar.
    await expect(bar.locator('.brand')).toBeVisible();
    const tools = page.locator('.workbench-tools summary');
    for (const target of [bar.locator('.brand'), tools, bar.getByRole('button', { name: /(Hide|Show) Chat/, exact: true }),
      bar.getByRole('button', { name: /(Hide|Show) Inspector/, exact: true })]) {
      await expect(target).toBeInViewport({ ratio: 1 });
      await target.focus();
      const ring = await target.evaluate(node => {
        const box = node.getBoundingClientRect();
        const barRect = node.closest('.workbench-bar')!.getBoundingClientRect();
        const style = getComputedStyle(node);
        const out = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
        return {
          top: box.top - out >= barRect.top - 0.5,
          bottom: box.bottom + out <= barRect.bottom + 0.5,
          left: box.left - out >= 0,
          right: box.right + out <= innerWidth,
          hit: node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)),
        };
      });
      expect(ring, `focus ring & hit at ${width}px`).toEqual({ top: true, bottom: true, left: true, right: true, hit: true });
    }
    await tools.click();
    const account = page.locator('.workbench-tool-menu').getByRole('button', { name: 'Switch demo account', exact: true });
    await expect(account).toBeInViewport({ ratio: 1 });
    const hit = await account.evaluate(node => {
      const box = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    });
    expect(hit, `Switch demo account at ${width}px`).toBe(true);
    await page.keyboard.press('Escape');
  }
});

test('layer rows align left without clipping and mark selection on the left', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const row = page.locator('.layer-list .scene-layer > .button').first();
  await row.click();
  await expect(row).toHaveAttribute('aria-pressed', 'true');
  const metrics = await row.evaluate(node => {
    const rowBox = node.getBoundingClientRect();
    const mark = node.querySelector('.layer-mark')!;
    const markBox = mark.getBoundingClientRect();
    const name = node.querySelector('.workbench-layer-name')!;
    const nameStyle = getComputedStyle(name);
    return {
      iconOffset: markBox.left - rowBox.left,
      lineHeight: parseFloat(nameStyle.lineHeight),
      scrollHeight: name.scrollHeight,
      clientHeight: name.clientHeight,
      boxShadow: getComputedStyle(node).boxShadow,
    };
  });
  expect(metrics.iconOffset).toBeLessThanOrEqual(12);
  expect(metrics.lineHeight).toBeGreaterThanOrEqual(18);
  expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.clientHeight + 1);
  expect(metrics.boxShadow).toContain('2px 0px');
  expect(metrics.boxShadow).not.toContain('-2px');

  // R7: panel heading collapse buttons are 28x28 until Slice 3.
  const collapseBox = (await page.locator('.workbench-collapse.button').first().boundingBox())!;
  expect(collapseBox.width).toBe(28);
  expect(collapseBox.height).toBe(28);

  // R6: collapsed rail icon starts at the top of the rail at 768px.
  await page.setViewportSize({ width: 768, height: 900 });
  await page.getByRole('button', { name: 'Collapse Chat', exact: true }).click();
  const railIcon = (await page.locator('.workbench-rail[data-pane-rail="Chat"] svg').boundingBox())!;
  expect(railIcon.y).toBeLessThan(120);
});

test('dragging resize handle commits pending Inspector numeric input without cancelling', async ({ page }) => {
  await button(page, 'Left lantern').click();
  const scaleX = page.getByRole('spinbutton', { name: 'Scale X', exact: true });
  await scaleX.click();
  await scaleX.fill('1.15');

  const resize = (await button(page, 'Resize selection').boundingBox())!;
  await page.mouse.move(resize.x + resize.width / 2, resize.y + resize.height / 2);
  await page.mouse.down();
  await page.mouse.move(resize.x + resize.width / 2 + 40, resize.y + resize.height / 2 + 40, { steps: 6 });
  await page.mouse.up();

  await expect(page.getByText('Drag cancelled. Try again.')).toHaveCount(0);
  await expect(scaleX).not.toHaveValue('1.15');
  await expect(button(page, 'Undo')).toBeEnabled();
});

test('scene editor resize handle expands touch target on phone without changing visible square', async ({ page }) => {
  await button(page, 'Left lantern').click();
  await expect(button(page, 'Resize selection')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('separator', { name: 'Resize Inspector' })).toHaveCount(0);
  const inspToggle = page.locator('[data-pane-toggle="Inspector"]');
  if ((await inspToggle.getAttribute('aria-expanded')) === 'true') {
    await inspToggle.click();
  }
  await expect(inspToggle).toHaveAttribute('aria-expanded', 'false');
  const resize = button(page, 'Resize selection');
  await expect(resize).toBeVisible();
  const box = (await resize.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(36);
  expect(box.height).toBeGreaterThanOrEqual(36);
  const visual = await resize.evaluate(el => {
    const style = getComputedStyle(el, '::after');
    return { width: parseFloat(style.width), height: parseFloat(style.height) };
  });
  expect(visual.width).toBe(12);
  expect(visual.height).toBe(12);
});
