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
 * test needs only a few of them. Movements end on a picture, so they take longer after this:
 * a test measures its times before. The page needs a held clock.
 */
export async function drawLess(page: Page) {
  const slower = () => {
    const cancel = window.cancelAnimationFrame.bind(window);
    const waiting = new Set<number>();
    window.requestAnimationFrame = (draw) => {
      const id = window.setTimeout(() => {
        waiting.delete(id);
        draw(performance.now());
      }, 50);
      waiting.add(id);
      return id;
    };
    // A picture asked for before this has the page's own number.
    window.cancelAnimationFrame = (id) => {
      if (waiting.delete(id)) window.clearTimeout(id);
      else cancel(id);
    };
  };
  await page.addInitScript(slower);
  await page.evaluate(slower);
}
