import type { Page } from "@playwright/test";

/**
 * From now on, time passes on the page only when the test says so. The page needs
 * `page.clock.install()` before it is opened. The minute leaves a slow machine room to
 * get here.
 */
export const holdTime = async (page: Page) =>
  page.clock.pauseAt(await page.evaluate(() => Date.now() + 60_000));

/**
 * The page draws twenty times a second instead of sixty. The processor draws every picture
 * of a spin where there is no graphics card, and a long test needs only a few of them. The
 * page needs `page.clock.install()` first, and this before it is opened.
 */
export const drawLess = (page: Page) =>
  page.addInitScript(() => {
    window.requestAnimationFrame = (draw) =>
      window.setTimeout(() => draw(performance.now()), 50);
    window.cancelAnimationFrame = (id) => window.clearTimeout(id);
  });
