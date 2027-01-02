import { expect, test, type Page } from "@playwright/test";
import type {} from "./pages/audio.ts";
import { listenToSpeakers, loudness, startedSounds } from "./speakers.ts";

declare global {
  interface Window {
    /** Each connection of two nodes, by their kinds. */
    connections: string[];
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

const connectedIn = async (page: Page, limited: boolean) => {
  await page.addInitScript(() => {
    window.connections = [];
    const connect = Reflect.get(AudioNode.prototype, "connect") as (
      ...to: unknown[]
    ) => unknown;
    Reflect.set(
      AudioNode.prototype,
      "connect",
      function (this: AudioNode, ...to: unknown[]) {
        if (to[0] instanceof AudioNode) {
          window.connections.push(
            `${this.constructor.name} > ${to[0].constructor.name}`,
          );
        }
        return Reflect.apply(connect, this, to);
      },
    );
  });
  await page.goto("/e2e/pages/audio.html");
  await expect(page).toHaveTitle("Ready");
  await page.evaluate((one) => window.openLimitedAudio(one), limited);
  await page.locator("body").press("Shift");
  await expect
    .poll(() => page.evaluate(() => window.connections.length))
    .toBeGreaterThan(2);
  const connections = await page.evaluate(() => [
    ...new Set(window.connections),
  ]);
  await page.evaluate(() => window.limitedAudio.stop());
  return connections.sort();
};

// A voice's volume, then the volume of its kind, which is the other gain.
const voice = ["AudioBufferSourceNode > GainNode", "GainNode > GainNode"];

test("a page with a limiter has it after the volumes, last before the speakers", async ({
  page,
}) => {
  expect(await connectedIn(page, true)).toEqual(
    [
      ...voice,
      "GainNode > DynamicsCompressorNode",
      "DynamicsCompressorNode > AudioDestinationNode",
    ].sort(),
  );
});

test("a page without a limiter goes from the volumes to the speakers", async ({
  page,
}) => {
  expect(await connectedIn(page, false)).toEqual(
    [...voice, "GainNode > AudioDestinationNode"].sort(),
  );
});

test("a sound plays a file for each reel, not the same variant twice, and a damaged one is silent", async ({
  page,
}) => {
  await listenToSpeakers(page);
  await page.goto("/e2e/pages/audio.html");
  await expect(page).toHaveTitle("Ready");
  // The first picks among two variants; after that only the other one is left.
  await page.evaluate(() => window.openSeveralFiles([0.9, 0, 0]));
  await page.locator("body").press("Shift");
  const before = await startedSounds(page);
  await page.evaluate(() => {
    window.reel(0);
    window.reel(1);
    window.reel(2);
    window.broken();
  });
  expect(
    await page.evaluate((from) => window.startedSounds.slice(from), before),
  ).toEqual([210, 120, 230]);
  expect(await page.evaluate(() => window.reported)).toEqual([
    'Error: The sound "broken" cannot be played.',
  ]);
});
