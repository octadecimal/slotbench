import { expect, test, type Page } from '@playwright/test';
import type { BuiltScene } from '../../../../libs/scenaria/contracts/index.ts';
import { openScene } from '../../../../libs/scenaria/revisions/index.ts';
import { redesignPreview } from '../redesign-preview.ts';
import { colorPrompt, redesignPrompt } from '../redesign-provider.ts';

type Stack = Awaited<ReturnType<typeof redesignPreview>>;
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const scene = (stack: Stack) => stack.db.read(tx => openScene(tx, stack.scope).scene) as BuiltScene;
function leftVariant(scene: BuiltScene) {
  return scene.hierarchy.elements.flatMap(e => e.id === 'left' && 'variantId' in e ? [e.variantId] : [])[0]!;
}

const saved = (page: Page) => expect(page.locator('.workbench-bar').getByText('Saved', { exact: true })).toBeVisible();

async function openProject(page: Page, stack: { origin: string }) {
  await page.goto(stack.origin);
  await page.getByLabel('Username').fill('artist');
  await page.getByLabel('Password').fill('test');
  await button(page, 'Sign in').click();
  await page.getByRole('button', { name: /Redesign baseline/ }).click();
  await button(page, 'Left lantern').click();
}

test('default local routing shows what will run, uses Structure Control for materials, preserves other routes, and persists choices', async ({ page }) => {
  const stack = await redesignPreview(0, undefined, 'default-routing');
  try {
    await openProject(page, stack);
    const prompt = page.getByLabel('Refinement prompt');
    const route = page.locator('.conversation-route');
    const initial = scene(stack);
    const originalId = leftVariant(initial);

    // 1. Shows what will run for each class before submission.
    await prompt.fill('Give this lantern a green patinated bronze finish');
    await expect(route).toContainText('Will run: Structure Control');
    await expect(route).toHaveAttribute('data-refinement-route', 'flux-control');

    await prompt.fill(colorPrompt);
    await expect(route).toContainText('Will run: Offline color');
    await expect(route).toHaveAttribute('data-refinement-route', 'guided-color');

    await prompt.fill(redesignPrompt);
    await expect(route).toContainText('Will run: Standard variant');
    await expect(route).toHaveAttribute('data-refinement-route', 'flux-variant');

    await prompt.fill('Make this lantern more ornate');
    await expect(route).toContainText('Will run: Standard variant');
    await expect(route).toContainText('structural changes stay on standard variant');

    // 2. Submit qualifying material prompt -> runs flux-control/v1, shows Structure Control during compare,
    //    applies with undo, and survives reload.
    await prompt.fill('Give this lantern a green patinated bronze finish');
    await button(page, 'Generate variant').click();
    const compare1 = button(page, 'Compare candidate 1');
    await expect(compare1).toBeVisible({ timeout: 15_000 });
    expect(stack.fake.methods.at(-1)).toBe('ControlNetApplyAdvanced');
    await compare1.click();
    await expect(page.getByRole('region', { name: 'Inspector' }).getByText('Structure Control', { exact: true })).toBeVisible();
    await button(page, 'Apply candidate').click();
    await saved(page);
    const applied = scene(stack);
    const materialId = leftVariant(applied);
    expect(materialId).not.toBe(originalId);

    // Undo restores Original; reapply and reload persists the Structure Control choice.
    await button(page, 'Undo').click();
    await saved(page);
    expect(leftVariant(scene(stack))).toBe(originalId);
    await compare1.click();
    await button(page, 'Apply candidate').click();
    await saved(page);
    await page.reload();
    await button(page, 'Left lantern').click();
    await expect(page.getByLabel('Artwork variant')).toHaveValue(materialId);

    // 3. Partial failure: missing ControlNet blocks a material request without breaking offline color.
    stack.fake.unavailable.add('/models/controlnet');
    await prompt.fill('Give it a weathered copper surface');
    await button(page, 'Generate variant').click();
    await expect(page.getByText(/required workflow dependency is missing/i)).toBeVisible({ timeout: 15_000 });
    expect(leftVariant(scene(stack))).toBe(materialId);

    await prompt.fill(colorPrompt);
    await button(page, 'Generate variant').click();
    await expect(button(page, 'Compare candidate 2')).toBeVisible({ timeout: 15_000 });
  } finally {
    await stack.close();
  }
});
