import { expect, type Page } from "@playwright/test";

/**
 * From now on, time passes on the page only when the test says so. The page needs
 * `page.clock.install()` before it is opened. The minute leaves a slow machine room to
 * get here.
 */
export const holdTime = async (page: Page) =>
  page.clock.pauseAt(
    await page.evaluate(() => Math.ceil((Date.now() + 60_000) / 50) * 50),
  );

/**
 * Holds the page clock after loading and optionally steps down frame rate with
 * `drawLess` so tests that do not measure free-running breathing avoid continuous
 * SwiftShader redraws between steps.
 */
export async function settleClock(
  page: Page,
  options?: { readonly drawLess?: boolean },
) {
  await holdTime(page);
  if (options?.drawLess) await drawLess(page);
}

/**
 * Starts a round and waits until the page has taken the server's answer. Held time that
 * passes before that isn't part of the round, and a slow machine can take a while.
 */
export async function startRound(
  page: Page,
  press = () => page.keyboard.press("Space"),
) {
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await press();
  // The bet is out of reach until the round is over, and Spin until the answer is there.
  await expect(button("Raise the bet")).toBeDisabled();
  await expect(button("Lower the bet")).toBeDisabled();
  await expect(button("Spin")).toBeEnabled();
}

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
      const wait = 50 - (Math.floor(Date.now()) % 50) || 50;
      const id = window.setTimeout(() => {
        waiting.delete(id);
        draw(performance.now());
      }, wait);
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
