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

  test(`Sheen preserves the outline at density ${density}`, async ({
    page,
  }) => {
    const mainSheen: Record<number, { changed: number; deltaSum: number }> = {
      1: { changed: 919, deltaSum: 103858 },
      2: { changed: 3790, deltaSum: 414795 },
    };
    const expected = mainSheen[density]!;
    const result = await page.evaluate(
      ({ density }) => window.motionProbe.outlineCheck(density, "Sheen"),
      { density },
    );
    expect(
      Math.abs(result.changed - expected.changed) / expected.changed,
    ).toBeLessThanOrEqual(0.01);
    expect(
      Math.abs(result.deltaSum - expected.deltaSum) / expected.deltaSum,
    ).toBeLessThanOrEqual(0.01);
    expect(result).toMatchObject({
      outside: 0,
      neutralDiff: 0,
      resolution: "inherit",
      antialias: "inherit",
      restored: true,
    });
  });
}

test("batches 28 coins of different frames in one draw", async ({ page }) => {
  expect(await page.evaluate(() => window.motionProbe.particleCalls())).toEqual(
    [28 * 6],
  );
});

test("soft particle light adds over dark and bright pictures, with a tight soft edge", async ({
  page,
}) => {
  const { pixels } = await page.evaluate(() =>
    window.motionProbe.particleShapePixels("light"),
  );
  expect(pixels.centerDark).toEqual([80, 64, 48, 255]);
  expect(pixels.centerBright).toEqual([240, 224, 208, 255]);
  expect(pixels.shoulder[0]).toBeGreaterThan(200);
  expect(pixels.shoulder[0]).toBeLessThan(235);
  expect(pixels.rim[0]).toBeGreaterThan(176);
  expect(pixels.rim[0]).toBeLessThan(183);
  expect(pixels.outside).toEqual([176, 176, 176, 255]);
});

test("soft particle light returns after losing the player WebGL context", async ({
  page,
}) => {
  const { pixels, restored } = await page.evaluate(() =>
    window.motionProbe.particleShapePixels("light", true),
  );
  expect(pixels.centerDark).toEqual([80, 64, 48, 255]);
  expect(restored).toEqual(pixels);
});

test("circle, star and coin keep their existing rendered pixels", async ({
  page,
}) => {
  const samples = await page.evaluate(() =>
    Promise.all(
      ["circle", "star", "coin"].map((shape) =>
        window.motionProbe.particleShapePixels(shape),
      ),
    ),
  );
  const flat = samples.slice(0, 2);
  expect(flat.map(({ pixels }) => pixels)).toEqual([
    {
      centerDark: [72, 56, 40, 255],
      centerBright: [152, 136, 120, 255],
      shoulder: [152, 136, 120, 255],
      rim: [152, 136, 120, 255],
      outside: [176, 176, 176, 255],
    },
    {
      centerDark: [72, 56, 40, 255],
      centerBright: [152, 136, 120, 255],
      shoulder: [152, 136, 120, 255],
      rim: [176, 176, 176, 255],
      outside: [176, 176, 176, 255],
    },
  ]);
  // Browsers on different systems shade the coin's gradient a step or two apart.
  const coin = samples[2]?.pixels;
  const farthest = (seen: readonly number[] | undefined, wanted: number[]) =>
    Math.max(...wanted.map((value, i) => Math.abs(value - (seen?.[i] ?? 999))));
  expect(farthest(coin?.centerDark, [68, 53, 38, 255])).toBeLessThan(4);
  expect(farthest(coin?.centerBright, [148, 133, 118, 255])).toBeLessThan(4);
  expect(farthest(coin?.shoulder, [141, 128, 115, 255])).toBeLessThan(4);
  expect(farthest(coin?.rim, [135, 123, 112, 255])).toBeLessThan(4);
  expect(coin?.outside).toEqual([176, 176, 176, 255]);
});

test("keeps a symbol in two cells and in isolation independent", async ({
  page,
}) => {
  const { positions, restored } = await page.evaluate(() =>
    window.motionProbe.symbolCells(),
  );
  expect(positions).toEqual([100, 10, 100]);
  expect(restored).toBe(true);
});

test("forget refuses non-finite times", async ({ page }) => {
  const { rejects } = await page.evaluate(() =>
    window.motionProbe.symbolCells(),
  );
  expect(rejects).toEqual([true, true, true]);
});

test("edits a playing clip, keeps a timed stop seekable and forgets 2,000 rounds", async ({
  page,
}) => {
  const result = await page.evaluate(() =>
    window.motionProbe.updateAndForget(),
  );
  expect(result.edited).toBe(true);
  expect(result.preserved).toBe(true);
  expect(result).toMatchObject({
    changedSheet: true,
    changedMesh: true,
    removed: true,
  });
  expect(result.final).toBe(result.warm);
  expect(result.elapsed).toBeLessThan(60_000);
  expect(result.finalDraw).toBeLessThan(result.initialDraw * 3 + 20);
});

test("runs both product examples and renders a 128-pixel mipmapped shape", async ({
  page,
}) => {
  expect(
    await page.evaluate(() => window.motionProbe.productExamples()),
  ).toEqual({
    finished: [2],
    missing: undefined,
    mipmaps: true,
    size: 128,
  });
});

test("keeps order and scene pixels in a transformed group without half-sheet bleed", async ({
  page,
}) => {
  const result = await page.evaluate(() => window.motionProbe.groupedSheet());
  expect(result.ordered).toBe(true);
  expect(result.x).toBeCloseTo(64);
  expect(result.y).toBeCloseTo(56);
  expect(result.orange).toBeGreaterThan(50);
  expect(result.yellow).toBe(0);
});

test("picks the rig for the shown picture across layouts and rests when none matches", async ({
  page,
}) => {
  const result = await page.evaluate(() =>
    window.motionProbe.layoutAndRigChoice(),
  );
  expect(result.sharedBound).toBe("hero-land");
  expect(result.inLand).toEqual({
    boundVariant: "hero-land",
    restVisible: false,
  });
  expect(result.inPort).toEqual({
    boundVariant: "hero-port",
    restVisible: false,
  });
  expect(result.missingPort).toEqual({
    boundVariant: undefined,
    restVisible: true,
  });
});

test("moves an own-picture shadow with the whole piece without bending and matches rest", async ({
  page,
}) => {
  const result = await page.evaluate(() =>
    window.motionProbe.wholePieceShadow(),
  );
  for (const combo of [result.landscape, result.portrait, result.bonus]) {
    expect(combo.restMatches).toBe(true);
    expect(combo.deltaX).toBeCloseTo(20);
    expect(combo.deltaY).toBeCloseTo(-10);
    expect(combo.unbentA).toBeCloseTo(1);
  }
  expect(result.movedDuringGroup.x).toBeCloseTo(15);
  expect(result.movedDuringGroup.y).toBeCloseTo(25 + 80);
  expect(result.afterBoneOnly).toEqual(result.beforeBind);
  expect(result.afterBind).toEqual(result.beforeBind);
  expect(result.afterRestDraw).toEqual(result.beforeBind);
  expect(result.afterEnd).toEqual(result.beforeBind);
  expect(result.oldRestored).toEqual(result.beforeBind);
  expect(result.newRestored).toEqual({
    x: 5,
    y: 8,
    sx: -1,
    sy: 1,
    rot: 0,
    kx: 0,
    ky: 0,
  });
  expect(result.glowMovedX).toBeCloseTo(50);
  expect(result.opMovedTx).toBeCloseTo(result.opExpectedTx);
  expect(result.opMovedTy).toBeCloseTo(result.opExpectedTy);
  expect(result.afterZeroScale).toEqual(result.opOrigSnapshot);
  expect(result.afterRecoverTx).toBeCloseTo(result.opExpectedTx);
  expect(result.afterOpDestroy).toEqual(result.opOrigSnapshot);
});

test("places effects in portrait and look views", async ({ page }) => {
  const result = await page.evaluate(() =>
    window.motionProbe.effectPlacesInView(),
  );
  expect(result.elemPort).not.toEqual(result.elemLand);
  expect(result.cellPort).not.toEqual(result.cellLand);
  expect(result.elemLook?.sx).toBeCloseTo((result.elemLand?.sx ?? 0) * 2);
});

test("plays an empty dummy scene, rests an unknown symbol, and matches momentAt in sequences", async ({
  page,
}) => {
  const result = await page.evaluate(() =>
    window.motionProbe.emptySceneAndMissingSymbol(),
  );
  expect(result.elemSingle).toEqual({ bound: "v1", restVisible: false });
  expect(result.symSingle).toEqual({ bound: "v1", restVisible: false });
  expect(result.symTwoNoMap).toEqual({ bound: undefined, restVisible: true });
  expect(result.symMissingInMap).toEqual({
    bound: undefined,
    restVisible: true,
  });
  expect(result.elemDuplicateForSamePicture).toEqual({
    bound: undefined,
    restVisible: true,
  });
  expect(result.parityMatch).toBe(true);
});

test("guards rotated near-zero scale groups on both sides and keeps small real scale moving", async ({
  page,
}) => {
  const result = await page.evaluate(() =>
    window.motionProbe.rotatedZeroScaleGroups(),
  );
  expect(result.casterZero.x).toBeCloseTo(15);
  expect(result.casterZero.y).toBeCloseTo(25);
  expect(result.casterRecovered.x).toBeCloseTo(15 + 40 * Math.cos(1));
  expect(result.casterRecovered.y).toBeCloseTo(25 + 40 * Math.sin(1));
  expect(
    Math.hypot(result.casterSmallScale.x - 15, result.casterSmallScale.y - 25),
  ).toBeGreaterThan(0.01);

  expect(result.followerZero.x).toBeCloseTo(15);
  expect(result.followerZero.y).toBeCloseTo(25);
  expect(result.followerRecovered.x).toBeCloseTo(15 + 40 * Math.cos(-1));
  expect(result.followerRecovered.y).toBeCloseTo(25 + 40 * Math.sin(-1));
  expect(
    Math.hypot(
      result.followerSmallScale.x - 15,
      result.followerSmallScale.y - 25,
    ),
  ).toBeGreaterThan(10);
});

test("update recomputes subjectBones when another rig of the subject gains and loses a bone", async ({
  page,
}) => {
  const result = await page.evaluate(() =>
    window.motionProbe.updateSubjectBones(),
  );
  expect(result.firstX).toBeCloseTo(0);
  expect(result.afterGainX).toBeCloseTo(40);
  expect(result.afterLossX).toBeCloseTo(0);
});

test("leaves own-picture shadow and glow untouched at stance rest and moves them with whole", async ({
  page,
}) => {
  const r = await page.evaluate(() => window.motionProbe.stanceShadowAndGlow());
  expect(r.atBindShadow).toEqual(r.initShadow);
  expect(r.atBindGlow).toEqual(r.initGlow);
  expect(r.atRestShadow).toEqual(r.initShadow);
  expect(r.atRestGlow).toEqual(r.initGlow);
  expect(r.atMoveShadow.x).toBeCloseTo(r.initShadow.x + 18);
  expect(r.atMoveShadow.y).toBeCloseTo(r.initShadow.y - 12);
  expect(r.atMoveGlow.x).toBeCloseTo(r.initGlow.x + 18);
  expect(r.atMoveGlow.y).toBeCloseTo(r.initGlow.y - 12);
  expect(r.atEndShadow).toEqual(r.initShadow);
  expect(r.atEndGlow).toEqual(r.initGlow);
});

test("shares shape textures across simultaneous and sequential players without breaking after destroy", async ({
  page,
}) => {
  const result = await page.evaluate(() =>
    window.motionProbe.sharedShapePictures(),
  );
  for (const shape of ["circle", "star", "coin", "light"] as const) {
    expect(result[shape], shape).toEqual({
      sharedSimultaneous: true,
      intactAfterFirstDestroy: true,
      secondStillDraws: true,
      sharedSequential: true,
    });
  }
});

test("spawns edge particles along top and bottom across the full width in both layouts", async ({
  page,
}) => {
  const r = await page.evaluate(() =>
    window.motionProbe.edgeParticlesInLayouts(),
  );
  expect(r.landscapeTop.count).toBe(24);
  expect(r.landscapeTop.minY).toBeCloseTo(0);
  expect(r.landscapeTop.maxY).toBeCloseTo(0);
  expect(r.landscapeTop.maxX - r.landscapeTop.minX).toBeGreaterThan(200);
  expect(r.landscapeTop.minX).toBeGreaterThanOrEqual(0);
  expect(r.landscapeTop.maxX).toBeLessThanOrEqual(300);

  expect(r.landscapeBottom.minY).toBeCloseTo(160);
  expect(r.landscapeBottom.maxY).toBeCloseTo(160);

  expect(r.portraitTop.count).toBe(24);
  expect(r.portraitTop.minY).toBeCloseTo(0);
  expect(r.portraitTop.maxY).toBeCloseTo(0);
  expect(r.portraitTop.maxX - r.portraitTop.minX).toBeGreaterThan(100);
  expect(r.portraitTop.minX).toBeGreaterThanOrEqual(0);
  expect(r.portraitTop.maxX).toBeLessThanOrEqual(160);

  expect(r.portraitBottom.minY).toBeCloseTo(300);
  expect(r.portraitBottom.maxY).toBeCloseTo(300);
});
