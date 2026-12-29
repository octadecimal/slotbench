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

test("red shape keeps interior color, falls off outside to <1 beyond radius, and trims empty edges", async ({
  page,
}) => {
  const r = await page.evaluate(() =>
    window.motionProbe.glow.redShapeAndEdgeCases(),
  );
  expect(r.hasFilter).toBe(false);
  expect(r.inside[0]).toBeGreaterThanOrEqual(253);
  expect(r.inside[1]).toBeLessThanOrEqual(2);
  expect(r.inside[2]).toBeLessThanOrEqual(2);
  expect(r.near[0]).toBeGreaterThan(20);
  expect(r.near[0]).toBeGreaterThan(r.mid[0]);
  expect(r.mid[0]).toBeGreaterThan(r.far[0]);
  expect(r.far[0]).toBeLessThanOrEqual(1);
  expect(r.glowTexSize).toBeTruthy();
  expect(Math.max(...r.glowTexSize!)).toBeLessThanOrEqual(128);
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

test("stop removes glow on the next picture and leaves nothing behind", async ({
  page,
}) => {
  const r = await page.evaluate(() =>
    window.motionProbe.glow.stopAndCutEasing(),
  );
  expect(r.full).toBeGreaterThan(40);
  expect(r.afterStop).toBe(0);
  expect(r.afterCut).toBe(0);
});

test("animatica reach slider creates at most one texture per step and drops the old one", async ({
  page,
}) => {
  const r = await page.evaluate(() =>
    window.motionProbe.glow.animaticaReachSlider(),
  );
  for (const s of r.steps) expect(s).toBeLessThanOrEqual(3); // sil + glow + trim (1 glow texture)
  expect(r.texCounts).toEqual([1, 1, 1, 1]);
});

test("re-uploads glow textures after WebGL context loss and restore", async ({
  page,
}) => {
  const r = await page.evaluate(() =>
    window.motionProbe.glow.contextLossAndRestore(),
  );
  expect(r.uploadsDuringWin).toBe(0);
  expect(r.px[0]).toBeGreaterThan(15);
});

test("bending rig in scaled and turned group keeps glow centered within 3 px across 8 moments", async ({
  page,
}) => {
  const r = await page.evaluate(() =>
    window.motionProbe.glow.bendingAndGroupedRig(),
  );
  for (const d of r.offsets) expect(d).toBeLessThanOrEqual(3);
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
