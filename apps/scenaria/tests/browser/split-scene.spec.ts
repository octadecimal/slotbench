// Build Scene in the local app: a concept split into background, reels and foreground.
// docs/scenaria/journey-verification.md names the behaviors these journeys prove.
import { expect, test, type Page } from '@playwright/test';
import { z } from 'zod';
import { journeyPreview } from '../journey-preview.ts';

type Stack = Awaited<ReturnType<typeof journeyPreview>>;
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const method = (page: Page, name: string) => page.getByRole('radio', { name, exact: true });
const chat = (page: Page) => page.getByRole('region', { name: 'Chat' });
const layered = 'qwen_image_layered_fp8mixed.safetensors', kontext = 'flux1-dev-kontext_fp8_scaled.safetensors';

test.use({ viewport: { width: 1680, height: 1000 } });
test.setTimeout(120_000);

async function concept(page: Page, stack: Stack) {
  await page.goto(stack.origin);
  await page.getByLabel('Username').fill('artist');
  await page.getByLabel('Password').fill('test');
  await button(page, 'Sign in').click();
  await page.getByLabel('Scene prompt').fill('A harbor at night. On the left, a diving bell. On the right, a coil of rope.');
  await button(page, 'Generate concept').click();
  await expect(page.getByRole('heading', { name: 'Concept review' })).toBeVisible();
}

test('the plan has three layers, and the build opens a scene with them', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  const { provider, stages } = stack.models!;
  const run = provider.run;
  let gate = Promise.withResolvers<void>();
  provider.run = async (input, signal) => {
    if (input.operation.kind !== 'concept') await gate.promise;
    return run(input, signal);
  };
  try {
    await concept(page, stack);
    const inspector = page.getByRole('region', { name: 'Inspector' });
    await expect(page.getByText('Check where the reel grid sits before building.')).toBeVisible();
    await expect(inspector).toContainText('3 layers');
    await expect(inspector.locator('.layer-list button')).toHaveText(['Foregroundforeground', 'Reelsgroup', 'Runtime reelsreels', 'Backgroundbackground']);
    await button(page, 'Edit').click();
    // Only the grid has a place, and there is nothing to group or order.
    await expect(page.locator('.cr-region')).toHaveCount(1);
    await expect(inspector.getByText('Grid position · source pixels')).toBeVisible();
    for (const name of ['Move up', 'Move down', 'Group selected']) await expect(button(page, name)).toHaveCount(0);
    await expect(inspector.getByRole('checkbox')).toHaveCount(0);
    await inspector.getByRole('button', { name: /^Foreground/ }).click();
    await page.getByLabel('Layer name').fill('Diving gear');
    await expect(page.getByLabel('Width', { exact: true })).toHaveCount(0);
    await button(page, 'Done').click();

    await button(page, 'Build Scene').first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('group', { name: 'How to split the picture' })).toBeVisible();
    await expect(method(page, 'Combined')).toBeChecked();
    for (const name of ['Combined', 'One pass', 'Step by step']) await expect(method(page, name)).toBeEnabled();
    await expect(dialog).not.toContainText('again from words');
    await button(page, 'Confirm build').click();

    const status = page.locator('.live-build-status');
    // What the finished stages made can be looked at while the next one runs.
    for (const [stage, previews] of [['Splitting the picture', []], ['Finding the reel area', ['Without the objects']],
      ['Taking off the frame', ['Without the objects', 'Reel area']]] as const) {
      await expect(status).toContainText(stage, { timeout: 30_000 });
      await expect(inspector.getByRole('button')).toHaveText(['Approved concept', ...previews]);
      const latest = previews.at(-1);
      if (latest) {
        await button(page, latest).click();
        await expect(button(page, latest)).toHaveAttribute('aria-pressed', 'true');
        await expect(page.getByRole('img', { name: 'Asset preview' })).toBeVisible();
      }
      const { promise, resolve } = Promise.withResolvers<void>();
      const passed = gate;
      gate = { ...gate, promise, resolve };
      passed.resolve();
    }
    gate.resolve();
    await expect(chat(page)).toContainText('Scene ready for editing. Spin the reels and compare the layers with the approved concept.', { timeout: 40_000 });
    expect(stages()).toEqual(['splitImage', 'reelArea', 'removeFrame']);
    const layers = page.locator('.workbench-layers');
    const rows = layers.locator('.scene-layer > button:first-child');
    await expect(rows).toHaveCount(6);
    expect(await rows.evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label'))))
      .toEqual(['Diving gear', 'Reels', 'Frame', 'Runtime reels', 'Panel', 'Background']);
    for (const name of ['Diving gear', 'Frame', 'Panel', 'Background']) {
      await layers.getByRole('button', { name, exact: true }).click();
      await expect(button(page, 'Reset pivot')).toBeVisible();
      await expect(page.getByLabel('Artwork variant')).toHaveCount(0);
      for (const action of ['Retry element', 'Refine cutout', 'Generate variant']) await expect(button(page, action)).toHaveCount(0);
    }
    await expect(page.locator('.live-flag')).toHaveCount(0);
    await button(page, 'Spin').click();
    await layers.getByRole('button', { name: 'Diving gear', exact: true }).click();
    await button(page, 'Hide').click();
    await expect(button(page, 'Show')).toBeVisible();
    await page.reload();
    await expect(rows).toHaveCount(6);
  } finally {
    gate.resolve();
    await page.close();
    await stack.close();
  }
});

test('a way whose model is missing can’t be chosen, and says what it needs', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  const { missing, state } = stack.models!;
  const dialog = page.getByRole('dialog');
  const open = async () => {
    await button(page, 'Cancel').click();
    await button(page, 'Build Scene').first().click();
  };
  try {
    await concept(page, stack);
    missing.set('qwen-image-layered', [layered]);
    await button(page, 'Build Scene').first().click();
    await expect(dialog.getByText('Needs Qwen-Image-Layered, which isn’t installed on the computer that runs ComfyUI.')).toHaveCount(2);
    for (const name of ['Combined', 'One pass']) await expect(method(page, name)).toBeDisabled();
    await expect(method(page, 'Step by step')).toBeChecked();
    await expect(dialog.getByRole('status')).toHaveText('Step by step is chosen, because Combined needs a model that isn’t installed.');
    await expect(button(page, 'Confirm build')).toBeEnabled();

    // The answer is read again each time.
    missing.clear();
    missing.set('flux-reel-area', [kontext]);
    await open();
    await expect(dialog.getByText('Needs FLUX.1 Kontext, which isn’t installed')).toHaveCount(3);
    await expect(button(page, 'Confirm build')).toBeDisabled();
    missing.clear();
    state.online = false;
    await open();
    await expect(dialog.getByRole('status')).toHaveText('ComfyUI doesn’t answer, so its models couldn’t be checked. The build waits for it.');
    await expect(method(page, 'Combined')).toBeChecked();
    await expect(button(page, 'Confirm build')).toBeEnabled();
  } finally {
    await page.close();
    await stack.close();
  }
});

test('an approval saved while building is off keeps its way to split', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {}, building: false });
  try {
    await concept(page, stack);
    await button(page, 'Build Scene').first().click();
    await method(page, 'One pass').check();
    await button(page, 'Confirm build').click();
    await expect(page.getByText('Build unavailable · Approval saved. No job started.')).toBeVisible();
    await stack.stopApi();
    await stack.startApi();
    await page.reload();
    await button(page, 'Build Scene').first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('The saved plan uses One pass. Choose Edit plan to pick another way.');
    await expect(method(page, 'One pass')).toBeChecked();
    for (const name of ['Combined', 'Step by step']) await expect(method(page, name)).toBeDisabled();
    await button(page, 'Confirm build').click();
    await expect(chat(page)).toContainText('Scene ready for editing.', { timeout: 40_000 });
    expect(stack.models!.stages()).toEqual(['splitImage', 'reelArea']);
  } finally {
    await page.close();
    await stack.close();
  }
});

test('a build with no reel area says why, and its button opens the choice again', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: { needsObjects: true, splitsFrame: false } });
  const { options, stages } = stack.models!;
  try {
    await concept(page, stack);
    await button(page, 'Build Scene').first().click();
    await method(page, 'One pass').check();
    await button(page, 'Confirm build').click();
    await expect(page.getByRole('heading', { name: 'Build blocked' })).toBeVisible({ timeout: 40_000 });
    const said = /Build stopped at “Finding the reel area”\. .+ Try another way to split the picture, or edit the plan\. Finished steps are saved\./;
    await expect(page.locator('.live-build-status')).toContainText(said);
    await expect(chat(page)).toContainText(said);
    for (const width of [1440, 1100]) {
      await page.setViewportSize({ width, height: 900 });
      const statusBox = (await page.locator('.live-build-status > [role="status"]').boundingBox())!;
      for (const label of ['Edit plan', 'Try another way to split']) {
        const box = (await button(page, label).boundingBox())!;
        expect(box.x, `${label} beside status at ${width}px`).toBeGreaterThanOrEqual(statusBox.x + statusBox.width);
      }
    }
    await page.setViewportSize({ width: 1680, height: 1000 });
    // The first refusal is final.
    expect(stages()).toEqual(['splitImage', 'reelArea']);

    options.needsObjects = false;
    options.keepsFrame = true;
    await button(page, 'Try another way to split').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('group', { name: 'How to split the picture' })).toBeVisible();
    await expect(dialog.locator('label').filter({ hasText: 'One pass' })).toContainText('Used in the last build.');
    await expect(method(page, 'Combined')).toBeChecked();
    await method(page, 'Step by step').check();
    await button(page, 'Confirm build').click();
    const kept = 'The frame couldn’t be separated, so it stays in the background. The reels still play inside it.';
    await expect(chat(page)).toContainText(kept, { timeout: 60_000 });
    await expect(page.getByRole('button', { name: 'Inspect Background', exact: true })).toHaveAttribute('title', kept);
    await expect(button(page, 'Spin')).toBeEnabled();
    await page.locator('.workbench-layers').getByRole('button', { name: 'Background', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Inspector' })).toContainText(kept);
    await expect(button(page, 'Retry element')).toHaveCount(0);
  } finally {
    await page.close();
    await stack.close();
  }
});

test('nothing is chosen until the models are checked, and focus stays in the dialog', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  const held = Promise.withResolvers<void>();
  const dialog = page.getByRole('dialog');
  const focused = () => dialog.evaluate(element => element.contains(document.activeElement));
  try {
    await concept(page, stack);
    stack.models!.missing.set('qwen-image-layered', [layered]);
    await page.route('**/concepts/methods', async route => {
      await held.promise;
      await route.continue();
    });
    await button(page, 'Build Scene').first().click();
    await expect(dialog.getByRole('status')).toHaveText('Checking which models are installed…');
    for (const name of ['Combined', 'One pass', 'Step by step']) {
      await expect(method(page, name)).toBeDisabled();
      await expect(method(page, name)).not.toBeChecked();
    }
    await expect(button(page, 'Confirm build')).toBeDisabled();
    expect(await focused()).toBe(true);
    held.resolve();
    await expect(method(page, 'Step by step')).toBeChecked();
    expect(await focused()).toBe(true);
    await expect(method(page, 'Combined')).toHaveAccessibleDescription(/^Splits the whole picture at once, then .+ Needs Qwen-Image-Layered/);
    await expect(method(page, 'Step by step')).toHaveAccessibleDescription(/^Takes off the objects one at a time/);
    await expect(button(page, 'Confirm build')).toBeEnabled();
  } finally {
    held.resolve();
    await page.close();
    await stack.close();
  }
});

test('a model that goes missing after the choice opened is named, and the plan stays', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  const dialog = page.getByRole('dialog');
  try {
    await concept(page, stack);
    await button(page, 'Edit').click();
    const left = page.getByLabel('X', { exact: true });
    const moved = String(Number(await left.inputValue()) + 7);
    await left.fill(moved);
    await button(page, 'Done').click();
    await button(page, 'Build Scene').first().click();
    await expect(method(page, 'Combined')).toBeChecked();
    stack.models!.missing.set('qwen-image-layered', [layered]);
    await button(page, 'Confirm build').click();
    const reason = 'The build didn’t start. Needs Qwen-Image-Layered, which isn’t installed on the computer that runs ComfyUI.';
    await expect(dialog.getByRole('alert')).toHaveText(reason);
    await expect(method(page, 'Combined')).toBeDisabled();
    await expect(method(page, 'Step by step')).toBeChecked();
    await expect(page.getByText('Could not verify the change')).toHaveCount(0);
    await button(page, 'Cancel').click();
    await button(page, 'Edit').click();
    await expect(left).toHaveValue(moved);
    await button(page, 'Done').click();
    await button(page, 'Build Scene').first().click();
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await button(page, 'Confirm build').click();
    await expect(chat(page)).toContainText('Scene ready for editing.', { timeout: 60_000 });
    expect(stack.models!.stages()[0]).toBe('removeForeground');
  } finally {
    await page.close();
    await stack.close();
  }
});

test('an answer that names another way to split isn’t taken for this one', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {}, building: false });
  try {
    await concept(page, stack);
    await page.route('**/concepts/confirm', async route => {
      const response = await route.fetch();
      const body = z.looseObject({ frozen: z.looseObject({}) }).parse(await response.json());
      await route.fulfill({ response, json: { ...body, frozen: { ...body.frozen, method: 'one-pass' } } });
    });
    await button(page, 'Build Scene').first().click();
    await button(page, 'Confirm build').click();
    await expect(page.getByText('Could not verify the change. Check the latest project state before trying again.')).toBeVisible();
  } finally {
    await page.close();
    await stack.close();
  }
});

test('a three-layer plan can’t be confirmed in an app that doesn’t split, which says why', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  try {
    await page.route('**/session', async route => {
      const response = await route.fetch();
      if (route.request().method() === 'DELETE') return route.fulfill({ response });
      const { splitMethods, ...session } = z.looseObject({ splitMethods: z.unknown() }).parse(await response.json());
      await route.fulfill({ response, json: session });
      expect(splitMethods).toBe(true);
    });
    await concept(page, stack);
    await button(page, 'Build Scene').first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('This plan splits the concept into layers, and this app isn’t set up for that, so it can’t build the plan.');
    await expect(dialog.getByRole('radio')).toHaveCount(0);
    await expect(button(page, 'Confirm build')).toBeDisabled();
  } finally {
    await page.close();
    await stack.close();
  }
});

test('unchecked hosted models say when they are checked, and an old prop plan can’t be confirmed when splitting is on', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  try {
    await page.route('**/concepts/methods', route => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        methods: [
          { method: 'combined', status: 'unknown' },
          { method: 'one-pass', status: 'unknown' },
          { method: 'step-by-step', status: 'unknown' },
        ],
        checked: false,
      }),
    }));
    await concept(page, stack);
    await button(page, 'Build Scene').first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('status')).toHaveText('Models are checked when the build starts.');
    await expect(button(page, 'Confirm build')).toBeEnabled();
  } finally {
    await page.close();
    await stack.close();
  }
});

test('an old prop plan is refused in confirmation when splitting is on', async ({ page }) => {
  const stack = await journeyPreview(0);
  try {
    await page.route('**/session', async route => {
      const response = await route.fetch();
      if (route.request().method() === 'DELETE') return route.fulfill({ response });
      await route.fulfill({ response, json: { ...z.looseObject({}).parse(await response.json()), splitMethods: true } });
    });
    await concept(page, stack);
    await button(page, 'Build Scene').first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Explore variations to get a concept that splits.');
    await expect(button(page, 'Confirm build')).toBeDisabled();
  } finally {
    await page.close();
    await stack.close();
  }
});
