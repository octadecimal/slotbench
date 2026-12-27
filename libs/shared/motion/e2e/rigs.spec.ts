import { expect, test } from "@playwright/test";
import { momentAt } from "@slotbench/motion";
import { fixture } from "../demo/fixture.js";

const times = [0, 150, 300, 450, 600, 750, 900, 1050];
test.beforeEach(async ({ page }) => {
  await page.goto("/e2e/");
  await page.waitForFunction(() => Boolean(window.motionProbe));
});

for (const cut of [false, true]) {
  test(`eight moments of a ${cut ? "cut" : "bent"} rig`, async ({ page }) => {
    const moments = await page.evaluate(
      ({ cut, times }) => window.motionProbe.sheet(cut, times),
      { cut, times },
    );
    const { motion, clip } = fixture(cut);
    expect(moments).toEqual(times.map((time) => momentAt(motion, clip, time)));
    expect(new Set(moments.map((moment) => JSON.stringify(moment))).size).toBe(
      8,
    );
    await expect(page.locator("#frames")).toHaveScreenshot(
      `${cut ? "cut" : "bent"}.png`,
    );
  });
}

test("matches scene drawing at rest and keeps atlas coordinates at half size", async ({
  page,
}) => {
  const { difference, full, half } = await page.evaluate(async () => {
    return {
      difference: await window.motionProbe.restDifference(),
      full: window.motionProbe.atlasCoordinates(1),
      half: window.motionProbe.atlasCoordinates(0.5),
    };
  });
  // The two triangulations can round texture interpolation differently in WebGL.
  expect(difference).toBeLessThanOrEqual(4);
  expect(half.width).toBe(full.width / 2);
  expect(half.coordinates).toEqual(full.coordinates);
  expect(half.coordinates.length).toBeGreaterThan(0);
});

test("releases GPU buffers and vertex arrays across 40 draws", async ({
  page,
}) => {
  const result = await page.evaluate(() =>
    window.motionProbe.releaseResources(),
  );
  expect(result).toEqual({
    peakBuffers: 6,
    peakArrays: 2,
    buffers: 0,
    arrays: 0,
    children: 0,
    texturesIntact: true,
  });
});
