import { expect, test } from '@playwright/test';

test('mounts validated documents and switches the synthetic hierarchy', async ({ page }) => {
  const errors: Error[] = [];
  page.on('pageerror', error => errors.push(error));
  await page.goto('/contracts');
  const fixture = page.getByRole('combobox', { name: 'Fixture' });
  await expect(fixture).toHaveValue('five');
  await expect(page.getByRole('img', { name: 'Synthetic concept' })).toBeVisible();
  const hierarchy = page.getByRole('complementary');
  await expect(hierarchy.getByText('Runtime reels')).toBeVisible();
  await expect(hierarchy.getByText('Left lantern')).toBeVisible();
  await expect(hierarchy.getByText('Right lantern')).toBeVisible();
  await fixture.selectOption('nested');
  const group = page.getByRole('listitem').filter({ hasText: 'Lantern pair' });
  await expect(group.getByText('Left lantern')).toBeVisible();
  await expect(group.getByText('Right lantern')).toBeVisible();
  await page.getByText('Validated JSON').click();
  await expect(page.locator('pre')).toContainText('"name": "Lantern pair"');
  await fixture.selectOption('unbuilt');
  await expect(page.locator('pre')).toContainText('"state": "unbuilt"');
  await expect(page.getByText('No revision yet')).toBeVisible();
  await expect(page.getByRole('img')).toHaveCount(0);
  expect(errors).toEqual([]);
});
