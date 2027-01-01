import { expect, test } from "@playwright/test";
import type {} from "./pages/audio.ts";
import { listenToSpeakers, loudness, startedSounds } from "./speakers.ts";

declare global {
  interface Window {
    /** The kinds of node that are connected to the speakers. */
    toSpeakers: string[];
  }
}

test("audio plays into a supplied output without managing its context", async ({
  page,
}) => {
  await listenToSpeakers(page);
  await page.goto("/e2e/pages/audio.html");
  await expect(page).toHaveTitle("Ready");
  const external = await page.evaluateHandle(() => window.openExternalAudio());
  try {
    const whileSuspended = await external.evaluate(({ audio, context }) => {
      audio.system.sound({ sound: "line-win" }).play();
      return context.state;
    });
    expect(whileSuspended).toBe("suspended");
    expect(await startedSounds(page)).toBe(1);
    expect(await loudness(page)).toBe(0);

    await external.evaluate(({ context }) => context.resume());
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.05);
    const leftOpen = await external.evaluate(({ context, audio }) => {
      Object.defineProperty(document, "visibilityState", { value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
      audio.stop();
      return context.state;
    });
    expect(leftOpen).toBe("running");
    await expect.poll(() => loudness(page)).toBeLessThan(0.001);
  } finally {
    await external.evaluate(({ context }) => context.close());
    await external.dispose();
  }
});

test("a limiter holds many loud sounds and only scales quiet ones", async ({
  page,
}) => {
  await page.goto("/e2e/pages/audio.html");
  await expect(page).toHaveTitle("Ready");
  const peak = (tones: number, height: number) =>
    page.evaluate(([many, high]) => window.peakThroughLimiter(many, high), [
      tones,
      height,
    ] as const);
  expect(await peak(8, 0.9)).toBeLessThanOrEqual(1);
  // Below the threshold, every sound is scaled by the same factor.
  const factor = (await peak(1, 0.02)) / 0.02;
  expect(factor).toBeGreaterThan(0.5);
  expect((await peak(1, 0.1)) / 0.1).toBeCloseTo(factor, 2);
  expect((await peak(2, 0.05)) / 0.1).toBeCloseTo(factor, 2);
});

test("a page with a limiter has it last before the speakers", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.toSpeakers = [];
    const connect = Reflect.get(AudioNode.prototype, "connect") as (
      ...to: unknown[]
    ) => unknown;
    Reflect.set(
      AudioNode.prototype,
      "connect",
      function (this: AudioNode, ...to: unknown[]) {
        if (to[0] instanceof AudioDestinationNode) {
          window.toSpeakers.push(this.constructor.name);
        }
        return Reflect.apply(connect, this, to);
      },
    );
  });
  await page.goto("/e2e/pages/audio.html");
  await expect(page).toHaveTitle("Ready");
  await page.evaluate(() => window.openLimitedAudio());
  await page.locator("body").press("Shift");
  await expect
    .poll(() => page.evaluate(() => window.toSpeakers))
    .toEqual(["DynamicsCompressorNode"]);
  await page.evaluate(() => window.limitedAudio.stop());
});
