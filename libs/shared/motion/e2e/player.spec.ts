import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/e2e/");
  await page.waitForFunction(() => Boolean(window.motionProbe));
});

test.afterEach(async ({ page }) => {
  const errors = (await page.consoleMessages())
    .filter((message) => message.type() === "error")
    .map((message) => message.text());
  expect(errors).toEqual([]);
});

for (const density of [1, 2]) {
  test(`seeks six Big win moments at density ${density} with full and half sheets`, async ({
    page,
  }) => {
    for (const scale of [1, 0.5]) {
      const frames = await page.evaluate(
        ({ density, scale }) => window.motionProbe.winFrames(density, scale),
        { density, scale },
      );
      expect(frames).toMatchObject({
        identical: true,
        distinct: 6,
        frame: [0, 0.5, 0.5, 1],
        depth: true,
        two: 2,
        afterStop: 1,
        stillPlaying: true,
        restored: true,
      });
      expect(frames.coinSize).toBeTruthy();
      if (frames.coinSize) {
        expect(frames.coinSize[0]).toBeCloseTo(frames.coinSize[1]!);
        expect(frames.coinSize[0]).toBeCloseTo(1.5);
      }
    }
  });

  test(`releases rigs, frames, particles and filters across 40 rounds at density ${density}`, async ({
    page,
  }) => {
    const { warm, after, childrenReleased, texturesIntact } =
      await page.evaluate(
        (density) => window.motionProbe.releasePlayer(density),
        density,
      );
    expect(warm[3]).toBeGreaterThan(0);
    expect(after).toEqual(warm);
    expect(childrenReleased).toBe(true);
    expect(texturesIntact).toBe(true);
  });

  for (const name of ["Sheen", "Glow"] as const) {
    test(`${name} preserves the outline at density ${density}`, async ({
      page,
    }) => {
      const result = await page.evaluate(
        ({ density, name }) => window.motionProbe.outlineCheck(density, name),
        { density, name },
      );
      expect(result.changed).toBeGreaterThan(20 * density ** 2);
      expect(result).toMatchObject({
        outside: 0,
        neutralDiff: 0,
        resolution: "inherit",
        antialias: "inherit",
        restored: true,
      });
    });
  }
}

test("batches 28 coins of different frames in one draw", async ({ page }) => {
  expect(await page.evaluate(() => window.motionProbe.particleCalls())).toEqual(
    [28 * 6],
  );
});
