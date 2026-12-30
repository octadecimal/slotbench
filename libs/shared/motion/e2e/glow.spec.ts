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

test("red shape keeps whole interior color, falls off along the whole outward line to <1 beyond radius, and caps texture at about 128 px", async ({
  page,
}) => {
  const r = await page.evaluate(() =>
    window.motionProbe.glow.redShapeAndEdgeCases(),
  );
  expect(r.hasFilter).toBe(false);
  expect(r.maxInteriorDiff).toBeLessThanOrEqual(2);
  expect(r.outwardR[0]!).toBeGreaterThan(20);
  for (let i = 2; i < 24; i++) {
    expect(r.outwardR[i]!).toBeLessThanOrEqual(r.outwardR[i - 1]! + 1);
  }
  for (let i = 24; i < r.outwardR.length; i++) {
    expect(r.outwardR[i]!).toBeLessThanOrEqual(1);
  }
  expect(r.glowTexSize).toBeTruthy();
  expect(Math.max(...r.glowTexSize!)).toBeLessThanOrEqual(129);
});

test("half-transparent picture keeps opaque colors unchanged and lets glow brighten without darkening", async ({
  page,
}) => {
  const r = await page.evaluate(() =>
    window.motionProbe.glow.halfTransparentPicture(),
  );
  expect(r.maxOpaqueDiff).toBeLessThanOrEqual(2);
  expect(r.anyDarker).toBe(false);
  expect(r.maxBrightened).toBeGreaterThan(15);
});

test("artwork sprite with add blend mode still receives a glow", async ({
  page,
}) => {
  const r = await page.evaluate(() =>
    window.motionProbe.glow.addBlendArtwork(),
  );
  expect(r.outside).toBeGreaterThan(20);
});

test("glows inside holes and outside file edges without clipping", async ({
  page,
}) => {
  const r = await page.evaluate(() =>
    window.motionProbe.glow.holeAndEdgeTextures(),
  );
  expect(r.holeInnerEdge[0]).toBeGreaterThan(5);
  expect(r.fullOutside[0]).toBeGreaterThan(15);
  expect(r.fullBeyond[0]).toBeLessThanOrEqual(1);
});

test("15 places at once use no filter, allocate nothing after warmup, and 40 rounds leave nothing behind", async ({
  page,
}) => {
  const r = await page.evaluate(() =>
    window.motionProbe.glow.fifteenPlacesAndFortyRounds(),
  );
  expect(r.anyFilter).toBe(false);
  expect(r.canvases).toBe(0);
  expect(r.texCreates).toBe(0);
  expect(r.texUploads).toBe(0);
  expect(r.programs).toBe(0);
  expect(r.warmChildren).toBe(30);
  expect(r.afterChildren).toBe(15);
  expect(r.destroyedChildren).toBe(15);
});

test("timed stop and immediate stop both remove glow without pre-stopping", async ({
  page,
}) => {
  const r = await page.evaluate(() =>
    window.motionProbe.glow.stopAndCutEasing(),
  );
  expect(r.full).toBeGreaterThan(40);
  expect(r.beforeStop).toBeGreaterThan(40);
  expect(r.afterStop).toBe(0);
  expect(r.secondFull).toBeGreaterThan(40);
  expect(r.afterImmediateStop).toBe(0);
});

test("reach change destroys old glow textures on update and builds only the lit place on draw", async ({
  page,
}) => {
  const r = await page.evaluate(() =>
    window.motionProbe.glow.animaticaReachSlider(),
  );
  expect(r.updateCanvases).toEqual([0, 0, 0, 0]);
  expect(r.drawCanvases).toEqual([2, 2, 2, 2]);
  expect(r.oldDestroyed).toEqual([true, true, true, true]);
  for (const d of r.deletedPerStep) expect(d).toBeGreaterThanOrEqual(1);
});

test("two-bone bending rig in scaled and turned group keeps drawn light centroid within 8 px across 8 moments", async ({
  page,
}) => {
  const r = await page.evaluate(() =>
    window.motionProbe.glow.bendingAndGroupedRig(),
  );
  expect(r.travel).toBeGreaterThan(20);
  for (const d of r.offsets) expect(d).toBeLessThanOrEqual(8);
});

test("sheen and glow work together, seek identically across 6 moments, and strength 0 shows no glow", async ({
  page,
}) => {
  const r = await page.evaluate(() =>
    window.motionProbe.glow.sheenAndGlowAndSeekAndStrength(),
  );
  expect(r.seekMatch).toBe(true);
  expect(r.bothFilter).toBe(true);
  expect(r.outsideWithBoth).toBeGreaterThan(15);
  expect(r.outsideStrength0).toBe(0);
});

test("stance-rigged element at rest and moving stance-rigged symbol keep light centered on figure", async ({
  page,
}) => {
  const r = await page.evaluate(() =>
    window.motionProbe.glow.stanceGlowCenter(),
  );
  expect(r.restOffset).toBeLessThanOrEqual(4);
  expect(r.movingSymbolOffset).toBeLessThanOrEqual(4);
});
