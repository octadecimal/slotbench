import type { Page } from "@playwright/test";

/**
 * From now on, time passes on the page only when the test says so. The page needs
 * `page.clock.install()` before it is opened. The minute leaves a slow machine room to
 * get here.
 */
export const holdTime = async (page: Page) =>
  page.clock.pauseAt(await page.evaluate(() => Date.now() + 60_000));

/**
 * From now on, the page draws twenty times a second instead of sixty, also after a reload.
 * The processor draws every picture of a spin where there is no graphics card, and a long
 * test needs only a few of them. A round then ends up to 50 ms later, so a test measures its
 * times before this. The page needs a held clock.
 */
export async function drawLess(page: Page) {
  const slower = () => {
    window.requestAnimationFrame = (draw) =>
      window.setTimeout(() => draw(performance.now()), 50);
    window.cancelAnimationFrame = (id) => window.clearTimeout(id);
  };
  await page.addInitScript(slower);
  await page.evaluate(slower);
}
