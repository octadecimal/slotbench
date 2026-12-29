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
  const { difference, outline, cut, full, half } = await page.evaluate(
    async () => {
      return {
        difference: await window.motionProbe.restDifference(false),
        outline: await window.motionProbe.restDifference(false, true),
        cut: await window.motionProbe.restDifference(true),
        full: window.motionProbe.atlasCoordinates(1),
        half: window.motionProbe.atlasCoordinates(0.5),
      };
    },
  );
  // The two triangulations can round texture interpolation differently in WebGL.
  expect(difference).toBeLessThanOrEqual(4);
  expect(outline).toBeLessThanOrEqual(4);
  expect(cut).toBeLessThanOrEqual(4);
  expect(half.width).toBe(full.width / 2);
  expect(half.coordinates).toEqual(full.coordinates);
  expect(half.coordinates.length).toBeGreaterThan(0);
});

test("matches a translucent cut rig at rest at renderer density 2", async ({
  page,
}) => {
  expect(
    await page.evaluate(() =>
      window.motionProbe.restDifference(true, false, 2),
    ),
  ).toBeLessThanOrEqual(4);
});

for (const resolution of [1, 2]) {
  test(`releases GPU buffers and vertex arrays across 40 draws at renderer density ${resolution}`, async ({
    page,
  }) => {
    const result = await page.evaluate(
      (density) => window.motionProbe.releaseResources(density),
      resolution,
    );
    expect(result).toEqual({
      peakBuffers: 3,
      peakArrays: 1,
      buffers: 0,
      arrays: 0,
      warmTextures: expect.any(Number),
      warmFramebuffers: expect.any(Number),
      newTextures: 0,
      newFramebuffers: 0,
      children: 0,
      texturesIntact: true,
    });
    expect(result.warmFramebuffers).toBeGreaterThan(0);
    expect(result.warmTextures).toBeGreaterThan(3);
  });
}

test("handles hidden layers, invalid moments, missing effects and a destroyed parent", async ({
  page,
}) => {
  expect(await page.evaluate(() => window.motionProbe.drawingStates())).toEqual(
    {
      emptyChildren: 0,
      wrongTarget: false,
      wrongPoints: false,
      valid: true,
      variantEffects: [1, 1, 1],
      noEffects: [0, 0, 1],
      partialEffects: [0, 0, 1],
      explicitEffects: [1, 1, 1],
    },
  );
});

test("the demo opens and its slider redraws both rigs", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/demo/");
  const slider = page.getByRole("slider");
  await expect(slider).toBeEnabled();
  const rigs = page.locator("#rigs canvas");
  await expect(rigs).toHaveCount(2);
  const pixels = () =>
    rigs.evaluateAll((items) =>
      items.map((item) =>
        item instanceof HTMLCanvasElement ? item.toDataURL() : "",
      ),
    );
  const before = await pixels();
  await slider.fill("720");
  await expect(page.locator("#elapsed")).toHaveText("720 ms");
  expect((await pixels()).every((frame, i) => frame !== before[i])).toBe(true);
  expect(errors).toEqual([]);
});

test("player rest drawing of a stance rig agrees with renderRigRest within the two-drawings limit", async ({
  page,
}) => {
  const { frog60, raccoon60, frogLarge, raccoon60Pixel65_63Compared } =
    await page.evaluate(() => window.motionProbe.restDrawingAgreement());
  const maskCheck = await page.evaluate(() =>
    window.motionProbe.comparisonMaskCheck(),
  );
  expect(maskCheck.sameWindingSharedEdgeCompared).toBe(true);
  expect(maskCheck.oppositeWindingSharedEdgeExcluded).toBe(true);
  expect(raccoon60Pixel65_63Compared).toBe(true);
  for (const [label, res] of [
    ["frog60", frog60],
    ["raccoon60", raccoon60],
    ["frogLarge", frogLarge],
  ] as const) {
    expect(res.excludedPixels, label).toBeLessThan(res.visiblePixels * 0.02);
    expect(
      res.maxInterior,
      `${label} ${JSON.stringify(res.maxAt)}`,
    ).toBeLessThanOrEqual(8);
    expect(res.meanAll, label).toBeLessThanOrEqual(1);
  }
});

test("folded two-color mesh with a hand-built atlas agrees within limits", async ({
  page,
}) => {
  const res = await page.evaluate(() =>
    window.motionProbe.foldedTwoColorHandBuiltAtlas(),
  );
  expect(res.excludedPixels).toBeLessThan(res.visiblePixels * 0.02);
  expect(res.maxInterior, JSON.stringify(res.maxAt)).toBeLessThanOrEqual(8);
  expect(res.meanAll).toBeLessThanOrEqual(1);
});

test("stance packed atlases isolate contrasting neighbors at low scales", async ({
  page,
}) => {
  const results = await page.evaluate(() =>
    window.motionProbe.packedNeighborLeakage(),
  );
  for (const r of results) {
    expect(r.maxBluePixi, `scale ${r.scale}`).toBe(0);
    expect(r.maxBlueRest, `scale ${r.scale}`).toBe(0);
  }
});
