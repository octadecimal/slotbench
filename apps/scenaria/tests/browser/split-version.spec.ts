// Which way to split is chosen first, and what One pass warns of. Both go by the concept's own version.
import { expect, test, type Page } from '@playwright/test';
import { journeyPreview } from '../journey-preview.ts';
import { button, chat, type Stack } from './split-marks.ts';

const warning = 'May leave a side piece in the scenery or on the frame.';
const names = ['Combined', 'One pass', 'Step by step'] as const;
const method = (page: Page, name: string) => page.getByRole('radio', { name, exact: true });

test.use({ viewport: { width: 1680, height: 1000 } });
test.setTimeout(180_000);
test.describe.configure({ mode: 'parallel' });

async function open(page: Page, stack: Stack) {
  await page.goto(stack.origin);
  await page.getByLabel('Username').fill('artist');
  await page.getByLabel('Password').fill('test');
  await button(page, 'Sign in').click();
  await page.getByLabel('Scene prompt').fill('A harbor at night. On the left, a diving bell. On the right, a coil of rope.');
  await button(page, 'Generate concept').click();
}

/** The open dialog offers all three ways, has one chosen, and warns on One pass only for a local version 5 concept. */
async function offers(page: Page, chosen: typeof names[number], warns: boolean) {
  await expect(method(page, chosen)).toBeChecked();
  for (const name of names) await expect(method(page, name)).toBeEnabled();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(warning)).toHaveCount(warns ? 1 : 0);
  if (!warns) return;
  await expect(method(page, 'One pass')).toHaveAccessibleDescription(new RegExp(warning));
  for (const name of ['Combined', 'Step by step']) await expect(method(page, name)).not.toHaveAccessibleDescription(new RegExp(warning));
}

const cases = [
  ...['v1', 'v2', 'v3', 'v4'].map(version => ({ version, unchecked: false, chosen: 'Combined' as const, warns: false })),
  { version: 'v5', unchecked: false, chosen: 'Step by step' as const, warns: true },
  ...['v1', 'v2', 'v3', 'v4', 'v5'].map(version => ({ version, unchecked: true, chosen: 'Combined' as const, warns: false })),
];
for (const { version, unchecked, chosen, warns } of cases) {
  test(`${unchecked ? 'hosted' : 'local'} ${version} starts a first build with ${chosen}`, async ({ page }) => {
    const stack = await journeyPreview(0, undefined, { split: {}, conceptVersion: version, unchecked });
    try {
      await open(page, stack);
      await button(page, 'Build Scene').first().click();
      await offers(page, chosen, warns);
    } finally {
      await page.close();
      await stack.close();
    }
  });
}

async function build(page: Page, way?: typeof names[number]) {
  await button(page, 'Build Scene').first().click();
  if (way) await method(page, way).check();
  await button(page, 'Confirm build').click();
  await expect(chat(page)).toContainText('Scene ready for editing.', { timeout: 60_000 });
}

for (const version of ['v1', 'v5']) {
  for (const way of names) {
    test(`splitting a ${version} scene built with ${way} again starts with ${way}`, async ({ page }) => {
      const stack = await journeyPreview(0, undefined, { split: {}, conceptVersion: version });
      try {
        await open(page, stack);
        await build(page, way);
        await button(page, 'Split again').click();
        await offers(page, way, version === 'v5');
        // The answer is the same after the page is read again from what was stored.
        await page.reload();
        await button(page, 'Split again').click();
        await offers(page, way, version === 'v5');
      } finally {
        await page.close();
        await stack.close();
      }
    });
  }
}

test('a local v5 concept falls back while Step by step can’t run, and a repeat of it starts with Step by step', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {}, conceptVersion: 'v5' });
  const dialog = page.getByRole('dialog');
  try {
    await open(page, stack);
    await expect(page.getByRole('heading', { name: 'Concept review' })).toBeVisible();
    // Step by step and Combined both take objects off with this one, so One pass is what's left.
    stack.models!.missing.set('flux-remove-foreground', ['flux1-dev-kontext_fp8_scaled.safetensors']);
    await button(page, 'Build Scene').first().click();
    await expect(method(page, 'Step by step')).toBeDisabled();
    await expect(method(page, 'Combined')).toBeDisabled();
    await expect(method(page, 'One pass')).toBeChecked();
    await expect(method(page, 'One pass')).toHaveAccessibleDescription(new RegExp(warning));
    await expect(dialog.getByRole('status')).toContainText('needs a model that isn’t installed');
    await button(page, 'Cancel').click();
    stack.models!.missing.clear();

    await page.getByRole('button', { name: /Explore/ }).click();
    await page.getByRole('button', { name: 'Concept 2', exact: true }).click({ timeout: 60_000 });
    await button(page, 'Build Scene').first().click();
    await offers(page, 'Step by step', true);
  } finally {
    await page.close();
    await stack.close();
  }
});

test('two concepts of different versions in one project each start by their own', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {}, conceptVersion: 'v1' });
  try {
    await open(page, stack);
    await expect(page.getByRole('heading', { name: 'Concept review' })).toBeVisible();
    await stack.stopApi();
    await stack.startApi(true, 'v5');
    await page.reload();
    await page.getByRole('button', { name: 'Explore variations' }).click();
    for (const [concept, chosen, warns] of [['Concept 2', 'Step by step', true], ['Concept 1', 'Combined', false]] as const) {
      await page.getByRole('button', { name: concept, exact: true }).click({ timeout: 60_000 });
      await button(page, 'Build Scene').first().click();
      await offers(page, chosen, warns);
      await button(page, 'Cancel').click();
    }
  } finally {
    await page.close();
    await stack.close();
  }
});
