import { expect, test, type Page } from '@playwright/test';
import type { BuiltScene } from '../../../../libs/scenaria/contracts/index.ts';
import { claimNext, settle } from '../../../../libs/scenaria/queue/index.ts';
import { frozen } from '../../../../libs/scenaria/refinements/index.ts';
import { openScene } from '../../../../libs/scenaria/revisions/index.ts';
import { redesignPreview } from '../redesign-preview.ts';
import { baselineSeed, colorPrompt, detachedSeed } from '../redesign-provider.ts';

type Stack = Awaited<ReturnType<typeof redesignPreview>>;
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const inspector = (page: Page) => page.getByRole('region', { name: 'Inspector' });
const scene = (stack: Stack) => stack.db.read(tx => openScene(tx, stack.scope).scene) as BuiltScene;
const leftVariant = (scene: BuiltScene) =>
  scene.hierarchy.elements.flatMap(e => e.id === 'left' && 'variantId' in e ? [e.variantId] : [])[0]!;
const saved = (page: Page) => expect(page.locator('.workbench-bar').getByText('Saved', { exact: true })).toBeVisible();
const shapePrompt = 'Make the base much wider with two steps';
const savedKey = (stack: Stack, elementId: string) => 'scenaria:shape:' + stack.scope.projectId + ':' + elementId;

async function openLantern(page: Page, stack: Stack) {
  await page.goto(stack.origin);
  await page.getByLabel('Username').fill('artist');
  await page.getByLabel('Password').fill('test');
  await button(page, 'Sign in').click();
  await page.getByRole('button', { name: /Redesign baseline/ }).click();
  await button(page, 'Left lantern').click();
}

// Open the drawing step on the lantern and widen its base by one source pixel.
async function drawOneChange(page: Page) {
  await page.getByLabel('Refinement prompt').fill(shapePrompt);
  await button(page, 'Draw the change').click();
  const panel = inspector(page);
  await expect(button(page, 'Stretch')).toBeFocused();
  await panel.getByLabel(/^Width/).focus();
  await page.keyboard.press('ArrowRight');
  await expect(panel.getByText('1 change drawn. Takes about 20 seconds.')).toBeVisible();
  return panel;
}

test('a shape request opens the drawing step, paints from the drawing and keeps both versions', async ({ page }) => {
  const stack = await redesignPreview(0, undefined, 'default-routing');
  try {
    await page.goto(stack.origin);
    await page.getByLabel('Username').fill('artist');
    await page.getByLabel('Password').fill('test');
    await button(page, 'Sign in').click();
    await page.getByRole('button', { name: /Redesign baseline/ }).click();
    await button(page, 'Left lantern').click();
    const prompt = page.getByLabel('Refinement prompt');
    const route = page.locator('.conversation-route');
    const originalId = leftVariant(scene(stack));

    // The composer names the method before it runs. Untested changes keep today's method.
    await prompt.fill('Make it much wider');
    await expect(route).toContainText('structural changes stay on standard variant');
    await expect(button(page, 'Generate variant')).toBeVisible();
    await prompt.fill('Make the base much wider with two steps');
    await expect(route).toContainText('Will run: Structure Control, from your drawing');
    await expect(route).toContainText('the whole prop is painted again from your drawing');
    await expect(route).toHaveAttribute('data-refinement-route', 'flux-outline');
    await expect(button(page, 'Generate variant')).toHaveCount(0);

    // A request for a wider base opens on Stretch, with a box on the base.
    await button(page, 'Draw the change').click();
    const panel = inspector(page);
    await expect(panel.getByRole('heading', { name: 'Draw the change' })).toBeVisible();
    // Keyboard focus moves into the step with it.
    await expect(button(page, 'Stretch')).toBeFocused();
    await expect(panel.getByText('The whole prop is painted again, so small details can shift. The original is kept.')).toBeVisible();
    await expect(button(page, 'Stretch')).toHaveAttribute('aria-pressed', 'true');
    await expect(button(page, 'Paint from drawing')).toBeDisabled();
    await expect(panel.getByText('Nothing is drawn yet. Change the outline first.')).toBeVisible();
    await expect(page.getByText('Drawing a change. Finish or close it in the Inspector to write a new prompt.')).toBeVisible();

    // Everything but a freehand stroke works by keyboard: resize the box, then widen it as far as the room allows.
    const part = page.locator('.shape-part');
    const tall = (await part.boundingBox())!.height;
    await part.focus();
    await page.keyboard.press('Shift+ArrowUp');
    await expect.poll(async () => (await part.boundingBox())!.height).toBeLessThan(tall);
    await expect(part).toBeFocused();
    const width = panel.getByLabel(/^Width/);
    await width.focus();
    await page.keyboard.press('ArrowRight');
    await expect(panel.getByText('1 change drawn. Takes about 20 seconds.')).toBeVisible();
    await page.keyboard.press('End');
    await expect(panel.getByRole('status')).toHaveText('That is as wide as the room allows.');
    // Moving the box starts a second part, so two stretches read as two steps.
    await part.focus();
    await page.keyboard.press('ArrowDown');
    await width.focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(panel.getByText('2 changes drawn. Takes about 20 seconds.')).toBeVisible();
    await panel.getByRole('button', { name: 'Undo', exact: true }).press('Enter');
    await expect(panel.getByText('1 change drawn. Takes about 20 seconds.')).toBeVisible();

    // A brush stroke stops at the edge of the room.
    await button(page, 'Brush').focus();
    await page.keyboard.press('Enter');
    await expect(button(page, 'Brush')).toHaveAttribute('aria-pressed', 'true');
    await expect(panel.getByRole('button', { name: /^Color #/ }).first()).toHaveAttribute('aria-pressed', 'true');
    await expect(panel.getByLabel('Other color')).toBeVisible();
    const pad = (await page.locator('.shape-pad').boundingBox())!;
    const x = pad.x + pad.width / 2, y = pad.y + pad.height / 2;
    // A press that starts outside the room draws nothing.
    await page.mouse.move(pad.x + 3, y);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 4 });
    await page.mouse.up();
    await expect(panel.getByText('1 change drawn. Takes about 20 seconds.')).toBeVisible();
    await page.mouse.move(x + 10, y - 20);
    await page.mouse.down();
    await page.mouse.move(x + 60, y - 40, { steps: 5 });
    await page.mouse.move(x + pad.width, y - 60, { steps: 5 });
    await expect(panel.getByRole('status')).toHaveText('The room ends at the dashed line. Nothing is drawn past it.');
    await page.mouse.up();
    await expect(panel.getByText('2 changes drawn. Takes about 20 seconds.')).toBeVisible();
    await panel.getByLabel('Show the original on the canvas').press('Space');
    await expect(panel.getByLabel('Show the original on the canvas')).toBeChecked();

    // Save for later keeps the drawing in this browser through a reload.
    await panel.getByRole('button', { name: 'Save for later', exact: true }).click();
    await expect(page.locator('.shape-pad')).toHaveCount(0);
    await page.reload();
    await button(page, 'Left lantern').click();
    await button(page, 'Continue saved drawing').click();
    await expect(panel.getByText('2 changes drawn. Takes about 20 seconds.')).toBeVisible();
    await expect(panel.getByText('Make the base much wider with two steps')).toBeVisible();

    // The drawing travels with the request and runs the redrawn outline at the brushed denoise.
    await button(page, 'Paint from drawing').click();
    await expect(button(page, 'Side by side')).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
    // The result takes keyboard focus to its view controls.
    await expect(button(page, 'Side by side')).toBeFocused();
    // The finished drawing now travels with the candidate. Nothing stays saved in this browser.
    expect(await page.evaluate(key => localStorage.getItem(key), savedKey(stack, 'left'))).toBeNull();
    expect(stack.fake.methods.at(-1)).toBe('ControlNetApplyAdvanced');
    const spec = stack.db.read(tx => {
      const row = tx.get('SELECT job FROM refinements WHERE project=? ORDER BY rowid DESC LIMIT 1', stack.scope.projectId);
      return frozen(tx, stack.scope.projectId, String(row!.job));
    });
    expect(spec.workflow).toEqual({ id: 'flux-outline', version: 'v1' });
    expect(spec.operation.kind === 'regenerate' && spec.operation.drawing?.ops.map(op => op.tool)).toEqual(['stretch', 'brush']);
    await expect(panel.getByText('Structure Control', { exact: true })).toBeVisible();
    await expect(panel.getByText('The whole prop was painted again. Check the details away from your drawing before you apply.')).toBeVisible();
    await expect(page.getByRole('img', { name: 'Original and result, side by side' })).toBeVisible();
    await button(page, 'In scene').press('Enter');
    await expect(page.getByRole('img', { name: 'Original and result, side by side' })).toHaveCount(0);

    // Edit the drawing reopens it from the candidate, even after a reload.
    await page.reload();
    await button(page, 'Left lantern').click();
    await button(page, 'Compare candidate 1').click();
    await button(page, 'Edit the drawing').click();
    await expect(panel.getByText('2 changes drawn. Takes about 20 seconds.')).toBeVisible();
    await panel.getByRole('button', { name: 'Discard drawing', exact: true }).click();
    await expect(button(page, 'Continue saved drawing')).toHaveCount(0);

    // Try again paints the same drawing as a new candidate.
    await button(page, 'Compare candidate 1').click();
    await button(page, 'Try again').click();
    await expect(button(page, 'Side by side')).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
    await button(page, 'Discard').first().click();
    await expect(button(page, 'Compare candidate 2')).toBeVisible();

    // Applying, undoing and reopening keep both versions.
    await button(page, 'Compare candidate 1').click();
    await button(page, 'Apply candidate').click();
    await saved(page);
    const drawnId = leftVariant(scene(stack));
    expect(drawnId).not.toBe(originalId);
    await button(page, 'Undo').click();
    await saved(page);
    expect(leftVariant(scene(stack))).toBe(originalId);
    await button(page, 'Redo').click();
    await saved(page);
    await page.reload();
    await button(page, 'Left lantern').click();
    const variants = page.getByLabel('Artwork variant');
    await expect(variants).toHaveValue(drawnId);
    await expect(variants.locator('option')).toHaveCount(2);
    await variants.selectOption(originalId);
    await saved(page);
    expect(leftVariant(scene(stack))).toBe(originalId);

    // Materials still route as before.
    await prompt.fill('Give this lantern a green patinated bronze finish');
    await expect(route).toContainText('Will run: Structure Control (local material surface redesign)');
    await expect(route).toHaveAttribute('data-refinement-route', 'flux-control');
  } finally {
    await stack.close();
  }
});

test('moving the box or undoing leaves focus wherever the artist puts it next', async ({ page }) => {
  const stack = await redesignPreview(0, undefined, 'default-routing');
  try {
    await openLantern(page, stack);
    const width = (await drawOneChange(page)).getByLabel(/^Width/);
    const part = page.locator('.shape-part');
    await part.focus();
    const { x } = (await part.boundingBox())!;
    // Leave the box within the frame that moves it.
    await part.evaluate((box, slider) => {
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      slider!.focus();
    }, await width.elementHandle() as unknown as HTMLElement);
    await expect.poll(async () => (await part.boundingBox())!.x).toBeLessThan(x);
    await page.evaluate(() => new Promise(resolve => { requestAnimationFrame(() => requestAnimationFrame(resolve)); }));
    await expect(width).toBeFocused();
    // Moving the box itself keeps focus on it.
    await part.press('ArrowRight');
    await expect.poll(async () => (await part.boundingBox())!.x).toBe(x);
    await expect(part).toBeFocused();
    // Undo moves focus on by itself, but not from where the artist has already gone.
    const undo = inspector(page).getByRole('button', { name: 'Undo', exact: true });
    // A real key, because Undo leaves focus alone after a simulated click. This runs within it, after the editor's own handler.
    await width.evaluate(slider => { addEventListener('click', () => { slider.focus(); }, { once: true }); });
    await undo.press('Enter');
    await expect(undo).toBeDisabled();
    await page.evaluate(() => new Promise(resolve => { requestAnimationFrame(() => requestAnimationFrame(resolve)); }));
    await expect(width).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await undo.press('Enter');
    await expect(button(page, 'Brush')).toBeFocused();
  } finally {
    await page.close();
    await stack.close();
  }
});

test('a run that waits, is interrupted or finishes while the artist is elsewhere leaves every drawing in place', async ({ page }) => {
  const stack = await redesignPreview(0, undefined, 'default-routing');
  try {
    await openLantern(page, stack);
    const panel = await drawOneChange(page);
    const status = panel.getByRole('status');
    const jobs = () => stack.db.read(tx => tx.all('SELECT id, state FROM worker_jobs WHERE project=? AND request<>?',
      stack.scope.projectId, 'build')) as { id: string; state: string }[];

    // The generator can't be reached: the run waits, and says so.
    stack.fake.offline = true;
    await button(page, 'Paint from drawing').click();
    await expect(panel.getByRole('heading', { name: 'Painting Left lantern' })).toBeVisible();
    await expect(button(page, 'Cancel')).toBeFocused();
    await expect(panel.getByText('Waiting for the local generator. Painting starts when it can be reached.')).toBeVisible({ timeout: 15_000 });

    // The worker stops mid-run, as the queue records it. The drawing comes back, ready to paint again.
    await expect.poll(() => {
      stack.db.write(tx => {
        const later = Date.now() + 120_000;
        const claim = claimNext(tx, later);
        if (claim) settle(tx, claim, { kind: 'interrupted' }, { canPublish: () => true, publish() {} }, later);
      });
      return jobs().map(job => job.state);
    }, { timeout: 15_000 }).toEqual(['interrupted']);
    await expect(status).toHaveText('Painting was interrupted, and nothing changed. Your drawing is kept. Paint it again, or check the run in Chat.');
    await expect(panel.getByText('1 change drawn. Takes about 20 seconds.')).toBeVisible();
    await expect(button(page, 'Stretch')).toBeFocused();
    expect(jobs().map(job => job.state)).toEqual(['interrupted']);

    // Paint again, and leave for another layer while it runs.
    stack.fake.offline = false;
    let finish = () => {};
    stack.fake.gates.set('/prompt', new Promise<void>(resolve => { finish = resolve; }));
    await button(page, 'Paint from drawing').click();
    await expect(panel.getByRole('heading', { name: 'Painting Left lantern' })).toBeVisible();
    const other = scene(stack).hierarchy.elements.find(node => node.id !== 'left' && 'variantId' in node)!;
    const sentinel = JSON.stringify({ kept: 'another prop’s drawing' });
    await page.evaluate(([key, value]) => localStorage.setItem(key!, value!), [savedKey(stack, other.id), sentinel]);
    await button(page, other.name).click();
    await expect(page.locator('.shape-pad')).toHaveCount(0);
    finish();
    await expect.poll(() => jobs().map(job => job.state).sort(), { timeout: 15_000 }).toEqual(['completed', 'interrupted']);
    // The finished run opens nothing here and clears only its own prop's drawing.
    await expect.poll(() => page.evaluate(key => localStorage.getItem(key), savedKey(stack, 'left'))).toBeNull();
    await button(page, 'Left lantern').click();
    await expect(button(page, 'Compare candidate 1')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('img', { name: 'Original and result, side by side' })).toHaveCount(0);
    await expect(button(page, 'Continue saved drawing')).toHaveCount(0);
    expect(await page.evaluate(([key, left]) => [localStorage.getItem(key!), localStorage.getItem(left!)],
      [savedKey(stack, other.id), savedKey(stack, 'left')])).toEqual([sentinel, null]);
  } finally {
    await stack.close();
  }
});

test('Save for later says when this browser can’t keep the drawing, and leaves it open', async ({ page }) => {
  const stack = await redesignPreview(0, undefined, 'default-routing');
  try {
    // Browser storage refuses every write until the test frees it. Reading still works.
    await page.addInitScript(() => {
      const { setItem } = Storage.prototype;
      Storage.prototype.setItem = function (key, value) {
        if (!document.documentElement.dataset.storageFreed) throw new DOMException('Storage is full', 'QuotaExceededError');
        setItem.call(this, key, value);
      };
    });
    await openLantern(page, stack);
    const panel = await drawOneChange(page);
    const save = panel.getByRole('button', { name: 'Save for later', exact: true });
    await save.click();
    await expect(panel.getByRole('status')).toHaveText('This browser couldn’t save the drawing. It is still open here.');
    await expect(page.locator('.shape-pad')).toBeVisible();
    await expect(panel.getByText('1 change drawn. Takes about 20 seconds.')).toBeVisible();
    expect(await page.evaluate(key => localStorage.getItem(key), savedKey(stack, 'left'))).toBeNull();

    // Once storage works, the same drawing is kept and the step closes.
    await page.evaluate(() => { document.documentElement.dataset.storageFreed = 'true'; });
    await save.click();
    await expect(page.locator('.shape-pad')).toHaveCount(0);
    await button(page, 'Continue saved drawing').click();
    await expect(panel.getByText('1 change drawn. Takes about 20 seconds.')).toBeVisible();
  } finally {
    await stack.close();
  }
});

test('a result that can’t be used keeps the drawing', async ({ page }) => {
  const stack = await redesignPreview(0, [detachedSeed], 'default-routing');
  try {
    await openLantern(page, stack);
    const panel = await drawOneChange(page);
    await button(page, 'Paint from drawing').click();
    await expect(panel.getByRole('status')).toHaveText('The result couldn’t be used, and nothing changed. Your drawing is kept.',
      { timeout: 15_000 });
    await expect(panel.getByText('1 change drawn. Takes about 20 seconds.')).toBeVisible();
    expect(leftVariant(scene(stack))).toBe('left-1');
    // It is still there after a reload, from this browser or from the blocked run.
    await page.reload();
    await button(page, 'Left lantern').click();
    await button(page, 'Continue saved drawing').click();
    await expect(panel.getByText('1 change drawn. Takes about 20 seconds.')).toBeVisible();
  } finally {
    await stack.close();
  }
});

test('without the local generator a shape request keeps today’s method and no drawing is offered', async ({ page }) => {
  const stack = await redesignPreview(0);
  try {
    await openLantern(page, stack);
    // A drawing saved while the generator was available is not offered either.
    const room = { x: 0, y: 0, width: 8, height: 8 };
    await page.evaluate(([key, value]) => localStorage.setItem(key!, value!), [savedKey(stack, 'left'), JSON.stringify({
      variantId: leftVariant(scene(stack)), prompt: shapePrompt,
      drawing: { room, ops: [{ tool: 'stretch', box: { x: 0, y: 0, width: 4, height: 4 }, width: 6 }] } })]);
    await page.getByLabel('Refinement prompt').fill(shapePrompt);
    const route = page.locator('.conversation-route');
    await expect(route).toContainText('Will run: Standard variant');
    await expect(route).toHaveAttribute('data-refinement-route', 'flux-variant');
    await expect(button(page, 'Generate variant')).toBeVisible();
    await expect(button(page, 'Draw the change')).toHaveCount(0);
    await expect(button(page, 'Continue saved drawing')).toHaveCount(0);
  } finally {
    await stack.close();
  }
});

test('an artwork change from elsewhere closes the drawing, says so and leaves the prop drawable', async ({ page }) => {
  const stack = await redesignPreview(0, undefined, 'default-routing');
  try {
    await openLantern(page, stack);
    // A recolor waits as a candidate. It keeps the outline, so the prop keeps its room.
    await page.getByLabel('Refinement prompt').fill(colorPrompt);
    await button(page, 'Generate variant').click();
    await expect(button(page, 'Compare candidate 1')).toBeVisible({ timeout: 15_000 });

    // A drawing is being painted when another tab applies the recolor.
    const panel = await drawOneChange(page);
    let finish = () => {};
    stack.fake.gates.set('/prompt', new Promise<void>(resolve => { finish = resolve; }));
    await button(page, 'Paint from drawing').click();
    await expect(panel.getByRole('heading', { name: 'Painting Left lantern' })).toBeVisible();
    const other = await page.context().newPage();
    await other.goto(stack.origin);
    await other.getByRole('button', { name: /Redesign baseline/ }).click();
    await button(other, 'Left lantern').click();
    await button(other, 'Compare candidate 1').click();
    await button(other, 'Apply candidate').click();
    await saved(other);
    await other.close();

    // The drawing no longer fits. It closes with a notice, and the old run is no longer followed here.
    await expect(page.getByText('This prop’s artwork or its room changed, so the drawing was closed. Draw the change again on the latest version.'))
      .toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.shape-pad')).toHaveCount(0);
    await page.getByLabel('Refinement prompt').fill(shapePrompt);
    await expect(button(page, 'Draw the change')).toBeEnabled();
    // The old run's result stays a candidate. It never opens over the new version.
    finish();
    await expect(button(page, 'Compare candidate 2')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('img', { name: 'Original and result, side by side' })).toHaveCount(0);
    await button(page, 'Draw the change').click();
    await expect(panel.getByRole('heading', { name: 'Draw the change' })).toBeVisible();
    await expect(panel.getByText('Nothing is drawn yet. Change the outline first.')).toBeVisible();
  } finally {
    await stack.close();
  }
});

test('the hosted app offers no repaint for a finished or a rejected drawing', async ({ page }) => {
  const stack = await redesignPreview(0, [baselineSeed, detachedSeed], 'default-routing');
  try {
    await openLantern(page, stack);
    const panel = await drawOneChange(page);
    await button(page, 'Paint from drawing').click();
    await expect(button(page, 'Try again')).toBeVisible({ timeout: 15_000 });
    await button(page, 'Try again').click();
    await expect(panel.getByRole('status')).toHaveText('The result couldn’t be used, and nothing changed. Your drawing is kept.',
      { timeout: 15_000 });
    await panel.getByRole('button', { name: 'Discard drawing', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Chat' }).getByRole('button', { name: 'Try again', exact: true })).toBeVisible();

    // The same project without the local generator, as the hosted app reports it.
    await page.route('**/session**', async route => {
      const response = await route.fetch();
      const text = await response.text();
      await route.fulfill({ response, body: text.replace('"localMaterialRouting":true,', '').replace(/,?"localMaterialRouting":true/, '') });
    });
    await page.reload();
    await button(page, 'Left lantern').click();
    await page.getByLabel('Refinement prompt').fill(shapePrompt);
    await expect(page.locator('.conversation-route')).toContainText('Will run: Standard variant');
    await expect(page.getByText(/It can’t be used, and nothing changed\./).first()).toBeVisible();
    // The rejected run's card is loaded and nothing is being compared. It offers no repaint either.
    await expect(page.getByRole('img', { name: 'Original and result, side by side' })).toHaveCount(0);
    await expect(button(page, 'Try again')).toHaveCount(0);
    await expect(button(page, 'Edit the drawing')).toHaveCount(0);
    await button(page, 'Compare candidate 1').click();
    await expect(button(page, 'Apply candidate')).toBeVisible();
    await expect(button(page, 'Try again')).toHaveCount(0);
    await expect(button(page, 'Edit the drawing')).toHaveCount(0);
  } finally {
    await stack.close();
  }
});
