import { expect, test } from '@playwright/test';

for (const entry of ['/', '/scene.html', '/renderer.html']) {
  test(`publishes Scenaria icon links at ${entry}`, async ({ page }) => {
    await page.goto(entry);
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#242120');
    await expect(page.locator('link[rel="icon"][type="image/svg+xml"]'))
      .toHaveAttribute('href', '/assets/scenaria-icon.svg');
    await expect(page.locator('link[rel="icon"][type="image/png"][sizes="32x32"]'))
      .toHaveAttribute('href', '/assets/scenaria-32.png');
    await expect(page.locator('link[rel="apple-touch-icon"][sizes="180x180"]'))
      .toHaveAttribute('href', '/assets/scenaria-apple-touch.png');
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/assets/scenaria.webmanifest');
  });
}
