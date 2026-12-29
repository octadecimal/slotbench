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

test("draws alternate part pictures before, during and after a change while keeping plain shadow and glow unchanged", async ({
  page,
}) => {
  const { packed, separate } = await page.evaluate(() =>
    window.motionProbe.partPicturesPackedAndSeparate(),
  );
  for (const [label, res] of [
    ["packed", packed],
    ["separate", separate],
  ] as const) {
    // Before: own green square at center, empty at outer margin (10, 10).
    expect(res.centerBefore[1], `${label} before green`).toBeGreaterThan(180);
    expect(res.centerBefore[0], `${label} before red`).toBeLessThan(60);
    expect(res.outerBefore[3], `${label} outer before`).toBe(0);
    // During: alternate orange-red square covers center AND wider outer margin (10, 10).
    expect(res.centerDuring[0], `${label} during red`).toBeGreaterThan(200);
    expect(res.centerDuring[1], `${label} during green`).toBeLessThan(100);
    expect(res.outerDuring[0], `${label} outer during red`).toBeGreaterThan(
      200,
    );
    expect(res.outerDuring[3], `${label} outer during alpha`).toBeGreaterThan(
      200,
    );
    // After: returns identically to the own picture.
    expect(res.afterMatchesBefore, `${label} after matches before`).toBe(0);
    // Plain shadow and glow are visible and completely unchanged while the picture switches.
    expect(res.shadowVisible, `${label} shadow visible`).toBe(true);
    expect(res.glowVisible, `${label} glow visible`).toBe(true);
    expect(res.effectsDiff, `${label} shadow/glow unchanged`).toBe(0);
  }
});

test("requires every named picture of a rig before the first frame, packed, separate, symbols and multi-element atomic cleanup", async ({
  page,
}) => {
  const result = await page.evaluate(() =>
    window.motionProbe.partPicturesMissingUpfront(),
  );
  expect(result).toEqual({
    separateThrows: true,
    packedThrows: true,
    playerThrows: true,
    symbolThrows: true,
    twoRetriesAllThrew: true,
    atomicCleanup: true,
    symShadowThrows: true,
    symGlowThrows: true,
    portraitAltThrows: true,
    checkUntouched: true,
  });
});

test("draws overlapping subjects in each subject's first-rig order (A2 behind B for A1, B, A2)", async ({
  page,
}) => {
  const { center } = await page.evaluate(() =>
    window.motionProbe.partPicturesSubjectOrder(),
  );
  // B (blue) must be on top of A2 (green).
  expect(center[0]).toBeLessThan(40);
  expect(center[1]).toBeLessThan(100);
  expect(center[2]).toBeGreaterThan(200);
  expect(center[3]).toBe(255);
});

test("keeps shared-parent depth order in WebGL across update() for replaced texture, look change, and middle of three", async ({
  page,
}) => {
  const { initial, afterReplaceA, afterLookA, afterMiddleB } =
    await page.evaluate(() =>
      window.motionProbe.partPicturesUpdateDepthOrder(),
    );
  const isRed = (p: number[]) => p[0]! > 190 && p[1]! < 60 && p[2]! < 60;
  const isCyan = (p: number[]) => p[0]! < 60 && p[1]! > 170 && p[2]! > 190;
  const isGreen = (p: number[]) => p[0]! < 60 && p[1]! > 170 && p[2]! < 100;
  const isYellow = (p: number[]) => p[0]! > 210 && p[1]! > 190 && p[2]! < 60;
  const isBlue = (p: number[]) => p[0]! < 60 && p[1]! < 110 && p[2]! > 200;

  expect(isRed(initial.aOnly)).toBe(true);
  expect(isGreen(initial.ab)).toBe(true);
  expect(isBlue(initial.abc)).toBe(true);

  expect(isRed(afterReplaceA.aOnly)).toBe(true);
  expect(isGreen(afterReplaceA.ab)).toBe(true);
  expect(isBlue(afterReplaceA.abc)).toBe(true);

  expect(isCyan(afterLookA.aOnly)).toBe(true);
  expect(isGreen(afterLookA.ab)).toBe(true);
  expect(isBlue(afterLookA.abc)).toBe(true);

  expect(isCyan(afterMiddleB.aOnly)).toBe(true);
  expect(isYellow(afterMiddleB.ab)).toBe(true);
  expect(isBlue(afterMiddleB.abc)).toBe(true);
});

test("keeps a packed empty alternate picture transparent at one-third and quarter scale in WebGL without neighbor bleed", async ({
  page,
}) => {
  const results = await page.evaluate(() =>
    window.motionProbe.partPicturesPackedNoBleed(),
  );
  for (const r of results) {
    expect(r.maxAlpha, `scaleY=${r.scaleY} mipmaps=${r.mipmaps}`).toBe(0);
    expect(r.drawnPixels, `scaleY=${r.scaleY} mipmaps=${r.mipmaps}`).toBe(0);
  }
});

test("draws frog-soft2 blinking while its head turns and releases GPU buffers cleanly", async ({
  page,
}) => {
  const result = await page.evaluate(() =>
    window.motionProbe.partPicturesFrogBlinkAndRelease(),
  );
  expect(result.eyeChangedPixels).toBeGreaterThan(50);
  expect(result.maxAfterDiff).toBe(0);
  expect(result.leakedBuffers).toBe(0);
  expect(result.leakedArrays).toBe(0);
});

test("draws an empty-own-picture vest-edge above the arm only when both switch together", async ({
  page,
}) => {
  const samples = await page.evaluate(() =>
    window.motionProbe.partPicturesEmptyAndSimultaneous(),
  );
  for (const {
    t,
    shoulder,
    maxBodyDiff,
    checkedBodyPixels,
    redEdge,
    goldPalm,
    tealBack,
  } of samples) {
    // Nothing else on the body moves or changes across the entire twist or at the switch.
    expect(checkedBodyPixels).toBeGreaterThan(400);
    expect(maxBodyDiff, `body outside arm/edge unchanged at t=${t}`).toBe(0);
    const wantPalm = t >= 350 && t < 750;
    if (wantPalm) {
      // Red vest-edge on top at shoulder (30, 30), gold palm visible, zero back-of-hand pixels.
      expect(shoulder[0], `shoulder red at t=${t}`).toBeGreaterThan(200);
      expect(shoulder[1], `shoulder green at t=${t}`).toBeLessThan(60);
      expect(redEdge, `red vest-edge pixels at t=${t}`).toBeGreaterThan(100);
      expect(goldPalm, `gold palm pixels at t=${t}`).toBeGreaterThan(200);
      expect(tealBack, `no back-of-hand pixels at t=${t}`).toBe(0);
    } else {
      // Vest-edge is empty; teal back-of-hand shows at shoulder and arm, zero palm/edge pixels.
      expect(shoulder[0], `shoulder teal red at t=${t}`).toBeLessThan(70);
      expect(shoulder[1], `shoulder teal green at t=${t}`).toBeGreaterThan(130);
      expect(redEdge, `no vest-edge pixels at t=${t}`).toBe(0);
      expect(goldPalm, `no palm pixels at t=${t}`).toBe(0);
      expect(tealBack, `back-of-hand pixels at t=${t}`).toBeGreaterThan(200);
    }
  }
});
