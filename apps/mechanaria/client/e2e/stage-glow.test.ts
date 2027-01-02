import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type {} from "./pages/stage-glow.ts";
import { holdTime } from "./time.ts";

const gamesDir = resolve(
  import.meta.dirname,
  "../../../../libs/mechanaria/games",
);

async function serveSceneJson(page: Page) {
  await page.route("**/e2e/scene-json/*.json", async (route) => {
    const file = route.request().url().split("/").at(-1) ?? "";
    const game = file.replace(/\.json$/, "");
    const body = readFileSync(
      resolve(gamesDir, game, "scene/scene.json"),
      "utf8",
    );
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body,
    });
  });
  await page.route("**/e2e/game-assets/**", async (route) => {
    const url = new URL(route.request().url());
    const rel = url.pathname.replace(/^\/e2e\/game-assets\//, "");
    const slash = rel.indexOf("/");
    const game = rel.slice(0, slash);
    const assetRel = rel.slice(slash + 1);
    const body = readFileSync(resolve(gamesDir, game, "assets", assetRel));
    const ext = assetRel.split(".").at(-1)?.toLowerCase();
    const contentType =
      ext === "json"
        ? "application/json"
        : ext === "webp"
          ? "image/webp"
          : ext === "avif"
            ? "image/avif"
            : "image/png";
    await route.fulfill({ status: 200, contentType, body });
  });
}

test("A.1: Sample Six without symbol clips lights reel cells with glow and sheen in landscape and portrait", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await serveSceneJson(page);
  await page.setViewportSize({ width: 640, height: 360 });
  await page.goto("/e2e/pages/stage-glow.html?mode=sample-six-reels");
  await expect
    .poll(async () => {
      if (errors.length) throw new Error(errors.join("\n"));
      return page.title();
    })
    .toBe("Ready");

  const checkLayout = () =>
    page.evaluate(async () => {
      const { stage, advance, pixelAt, cellCenterCss } = window.stageGlowProof;
      const c0 = cellCenterCss("sample-six", "reel-cells", 0, 0);
      const c1 = cellCenterCss("sample-six", "reel-cells", 1, 0);
      const glowX = c0.x + c0.w * 0.25;
      const seqGlowX = c1.x + c1.w * 0.25;

      const restGlow = pixelAt(glowX, c0.y);
      const restCenter = pixelAt(c0.x, c0.y);
      const restSeq = pixelAt(seqGlowX, c1.y);

      const p1 = stage.running.call("playSceneClip", {
        scene: "sample-six",
        clip: "fixed-glow",
      });
      advance(100);
      const fixedGlowPx = pixelAt(glowX, c0.y);
      advance(800);
      await p1;

      const p2 = stage.running.call("playSceneClip", {
        scene: "sample-six",
        clip: "game-glow",
        position: { column: 0, row: 0 },
      });
      advance(100);
      const gameGlowPx = pixelAt(glowX, c0.y);
      advance(800);
      await p2;

      const p3 = stage.running.call("playSceneClip", {
        scene: "sample-six",
        clip: "seq-glow",
      });
      advance(100);
      const seqGlowPx = pixelAt(seqGlowX, c1.y);
      advance(800);
      await p3;

      const p4 = stage.running.call("playSceneClip", {
        scene: "sample-six",
        clip: "fixed-sheen",
      });
      advance(400);
      const fixedSheenPx = pixelAt(c0.x, c0.y);
      advance(500);
      await p4;

      const p5 = stage.running.call("playSceneClip", {
        scene: "sample-six",
        clip: "game-sheen",
        position: { column: 0, row: 0 },
      });
      advance(400);
      const gameSheenPx = pixelAt(c0.x, c0.y);
      advance(500);
      await p5;

      return {
        restGlow,
        fixedGlowPx,
        gameGlowPx,
        restSeq,
        seqGlowPx,
        restCenter,
        fixedSheenPx,
        gameSheenPx,
      };
    });

  const land = await checkLayout();
  expect(land.fixedGlowPx[0]).toBeGreaterThan(land.restGlow[0] + 20);
  expect(land.gameGlowPx[0]).toBeGreaterThan(land.restGlow[0] + 20);
  expect(land.seqGlowPx[0]).toBeGreaterThan(land.restSeq[0] + 20);
  expect(land.fixedSheenPx[1]).toBeGreaterThan(land.restCenter[1] + 20);
  expect(land.gameSheenPx[1]).toBeGreaterThan(land.restCenter[1] + 20);

  await page.setViewportSize({ width: 360, height: 640 });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.stageGlowProof.canvas.width <
          window.stageGlowProof.canvas.height,
      ),
    )
    .toBe(true);
  const port = await checkLayout();
  expect(port.fixedGlowPx[0]).toBeGreaterThan(port.restGlow[0] + 20);
  expect(port.gameGlowPx[0]).toBeGreaterThan(port.restGlow[0] + 20);
  expect(port.seqGlowPx[0]).toBeGreaterThan(port.restSeq[0] + 20);
  expect(port.fixedSheenPx[1]).toBeGreaterThan(port.restCenter[1] + 20);
  expect(port.gameSheenPx[1]).toBeGreaterThan(port.restCenter[1] + 20);
  expect(errors).toEqual([]);
});

test("A.2: reel glow lies above shadows, below all neighboring symbols, under the mask, and stays in its layer when lifted", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 640, height: 360 });
  await page.goto("/e2e/pages/stage-glow.html?mode=reel-layer");
  await expect
    .poll(async () => {
      if (errors.length) throw new Error(errors.join("\n"));
      return page.title();
    })
    .toBe("Ready");

  const result = await page.evaluate(async () => {
    const { stage, cell, advance, pixelAt } = window.stageGlowProof;
    // Grid opening is x=120..520, y=80..280 (4x2 -> cell 100x100, symbolScale 0.8 -> 80x80).
    // Col 0 center=(170,130) [130..210], Col 1 center=(270,130) [230..310], Col 2 center=(370,130) [330..410].
    // Gap between col 0 and col 1 is x=210..230 (shadow reaches 270-52=218..230).
    const restGapShadow = pixelAt(222, 130);
    const restLeftNeighbor = pixelAt(208, 130);
    const restRightNeighbor = pixelAt(332, 130);

    const pGlow1 = stage.running.call("playSceneClip", {
      scene: "layer-proof",
      clip: "cell-glow",
      position: { column: 1, row: 0 },
    });
    advance(100);
    const glowGap = pixelAt(222, 130);
    const glowLeftNeighbor = pixelAt(208, 130);
    const glowRightNeighbor = pixelAt(332, 130);

    // Lift cell (1, 0) while its glow plays: glow must stay in the layer (no jump, still behind col 0).
    const pLift1 = cell(1, 0)!.playClip("hold-lift", { blend: 0 });
    advance(50);
    const liftedGap = pixelAt(222, 130);
    const liftedLeftNeighbor = pixelAt(208, 130);
    advance(900);
    await Promise.all([pGlow1, pLift1]);

    // Light on col 0 (left edge of opening at x=120): must be clipped outside mask (x=114), even when lifted!
    const pGlow0 = stage.running.call("playSceneClip", {
      scene: "layer-proof",
      clip: "cell-glow",
      position: { column: 0, row: 0 },
    });
    const pLift0 = cell(0, 0)!.playClip("hold-lift", { blend: 0 });
    advance(100);
    const insideMaskEdge = pixelAt(124, 130);
    const outsideMaskLeft = pixelAt(114, 130);
    advance(900);
    await Promise.all([pGlow0, pLift0]);

    return {
      restGapShadow,
      restLeftNeighbor,
      restRightNeighbor,
      glowGap,
      glowLeftNeighbor,
      glowRightNeighbor,
      liftedGap,
      liftedLeftNeighbor,
      insideMaskEdge,
      outsideMaskLeft,
    };
  });

  // Glow brightens above the shadow in the gap.
  expect(result.glowGap[0]).toBeGreaterThan(result.restGapShadow[0] + 40);
  // Both earlier-drawn (col 0) and later-drawn (col 2) neighboring symbols are completely untouched!
  expect(result.glowLeftNeighbor).toEqual(result.restLeftNeighbor);
  expect(result.glowRightNeighbor).toEqual(result.restRightNeighbor);
  // Lifting col 1 produces no jump and still keeps glow behind col 0!
  expect(result.liftedGap).toEqual(result.glowGap);
  expect(result.liftedLeftNeighbor).toEqual(result.restLeftNeighbor);
  // Glow on col 0 is visible inside the mask edge and clipped outside the mask even while lifted!
  expect(result.insideMaskEdge[0]).toBeGreaterThan(40);
  expect(result.outsideMaskLeft).toEqual([16, 32, 64]);
  expect(errors).toEqual([]);
});

test("A.4: syncBoundBands and updateArtworkTint target the bands, not the live glow sprite", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 640, height: 360 });
  await page.goto("/e2e/pages/stage-glow.html?mode=rig-bands");
  await expect
    .poll(async () => {
      if (errors.length) throw new Error(errors.join("\n"));
      return page.title();
    })
    .toBe("Ready");

  const result = await page.evaluate(async () => {
    const { stage, advance, pixelAt } = window.stageGlowProof;
    // spin-face is 100x100 centered at (320, 180) -> [270..370, 130..230].
    // Outside glow sample at (376, 180), interior artwork sample at (320, 180).
    const restOutside = pixelAt(376, 180);

    const pDim = stage.running.call("playSceneClip", {
      scene: "bands-proof",
      clip: "face-glow",
      strength: 0.1,
    });
    advance(100);
    const dimOutside = pixelAt(376, 180);
    advance(1000);
    await pDim;

    const pFull = stage.running.call("playSceneClip", {
      scene: "bands-proof",
      clip: "face-glow",
      strength: 1,
    });
    advance(100);
    const fullOutside = pixelAt(376, 180);

    // Fade child artwork to 0 while glow plays: artwork disappears, glow stays.
    await stage.running.call("fade", {
      element: { scene: "bands-proof", element: "spin-face-art" },
      to: 0,
    });
    const fadedArtCenter = pixelAt(320, 180);
    const fadedGlowOutside = pixelAt(376, 180);

    // Restore artwork and switch to bonus look (green tint) while glow plays.
    await stage.running.call("fade", {
      element: { scene: "bands-proof", element: "spin-face-art" },
      to: 1,
    });
    await stage.running.call("setLook", {
      scene: "bands-proof",
      look: "bonus",
    });
    const bonusArtCenter = pixelAt(320, 180);
    advance(1000);
    await pFull;

    return {
      restOutside,
      dimOutside,
      fullOutside,
      fadedArtCenter,
      fadedGlowOutside,
      bonusArtCenter,
    };
  });

  // 10% glow must be much dimmer than 100% glow!
  const dimDelta = result.dimOutside[0] - result.restOutside[0];
  const fullDelta = result.fullOutside[0] - result.restOutside[0];
  expect(fullDelta).toBeGreaterThan(40);
  expect(dimDelta).toBeGreaterThan(0);
  expect(fullDelta).toBeGreaterThan(dimDelta * 3);
  // Fading artwork fades the center (not white anymore) while outside glow stays lit.
  expect(result.fadedArtCenter[2]).toBeLessThan(150);
  expect(result.fadedGlowOutside[0]).toBeGreaterThan(
    result.restOutside[0] + 40,
  );
  // Switching look tints the artwork green!
  expect(result.bonusArtCenter[1]).toBeGreaterThan(200);
  expect(result.bonusArtCenter[0]).toBeLessThan(80);
  expect(errors).toEqual([]);
});

test("A.5 & C: portrait pictures of Pocket Lines table and Sample Six balance plate allocate nothing on first play and survive stage WebGL context loss", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await serveSceneJson(page);

  const runPortraitAndLoss = async (
    modeName: string,
    sceneId: string,
    elementId: string,
    clipName: string,
  ) => {
    await page.setViewportSize({ width: 640, height: 360 });
    await page.goto(`/e2e/pages/stage-glow.html?mode=${modeName}`);
    await expect
      .poll(async () => {
        if (errors.length) throw new Error(errors.join("\n"));
        return page.title();
      })
      .toBe("Ready");

    await page.evaluate(() => window.stageGlowProof.resetCounters());
    await page.setViewportSize({ width: 360, height: 640 });
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.stageGlowProof.canvas.width <
            window.stageGlowProof.canvas.height,
        ),
      )
      .toBe(true);

    const portraitRun = await page.evaluate(
      async ({ sceneId, elementId, clipName }) => {
        const {
          stage,
          advance,
          pixelAt,
          elementCenterCss,
          resetCounters,
          counters,
        } = window.stageGlowProof;
        const box = elementCenterCss(sceneId, elementId);
        const glowX = box.x + box.w * 0.25 + 3;
        const restPx = pixelAt(glowX, box.y);
        const turnCanvases = counters().canvases;

        // Reset right before the first glow play in portrait (the turn above may upload the
        // scene's own portrait texture, which Mechanaria's later preload slice covers).
        resetCounters();
        const p = stage.running.call("playSceneClip", {
          scene: sceneId,
          clip: clipName,
        });
        advance(100);
        const litPx = pixelAt(glowX, box.y);
        const duringPortrait = counters();
        advance(800);
        await p;
        return { restPx, litPx, turnCanvases, duringPortrait };
      },
      { sceneId, elementId, clipName },
    );

    expect(portraitRun.turnCanvases).toBe(0);
    expect(portraitRun.duringPortrait).toEqual({
      canvases: 0,
      texCreates: 0,
      texUploads: 0,
      imageUploads: 0,
      canvasUploads: 0,
      uploads: [],
    });
    expect(portraitRun.litPx[0]).toBeGreaterThan(portraitRun.restPx[0] + 15);

    // Lose and restore WebGL context through the stage's own webglcontextrestored hook.
    await page.evaluate(() => window.stageGlowProof.loseAndRestoreContext());
    const afterLoss = await page.evaluate(
      async ({ sceneId, elementId, clipName }) => {
        const {
          stage,
          advance,
          pixelAt,
          elementCenterCss,
          resetCounters,
          counters,
        } = window.stageGlowProof;
        const box = elementCenterCss(sceneId, elementId);
        const glowX = box.x + box.w * 0.25 + 3;
        const restPx = pixelAt(glowX, box.y);

        resetCounters();
        const p = stage.running.call("playSceneClip", {
          scene: sceneId,
          clip: clipName,
        });
        advance(100);
        const litPx = pixelAt(glowX, box.y);
        const duringWin = counters();
        advance(800);
        await p;
        return { restPx, litPx, duringWin };
      },
      { sceneId, elementId, clipName },
    );

    expect(afterLoss.duringWin).toEqual({
      canvases: 0,
      texCreates: 0,
      texUploads: 0,
      imageUploads: 0,
      canvasUploads: 0,
      uploads: [],
    });
    expect(afterLoss.litPx[0]).toBeGreaterThan(afterLoss.restPx[0] + 15);
  };

  await runPortraitAndLoss(
    "portrait-pocket",
    "pocket-lines",
    "table",
    "table-glow-seq",
  );
  await runPortraitAndLoss(
    "portrait-sample",
    "sample-six",
    "balance-plate",
    "plate-glow-seq",
  );
  expect(errors).toEqual([]);
});

test("R2.1: replacing a lit cell or switching look/layout during a glowing sequence survives and stays lit in both games", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await serveSceneJson(page);

  for (const [modeName, sceneId, lookId] of [
    ["real-pocket-lines", "pocket-lines", undefined],
    ["real-sample-six", "sample-six", "second"],
  ] as const) {
    await page.setViewportSize({ width: 960, height: 540 });
    await page.goto(`/e2e/pages/stage-glow.html?mode=${modeName}`);
    await expect
      .poll(async () => {
        if (errors.length) throw new Error(errors.join("\n"));
        return page.title();
      })
      .toBe("Ready");

    const check = await page.evaluate(
      async ({ sceneId, lookId }) => {
        const {
          stage,
          advance,
          draw,
          removeCell,
          attachCell,
          cellCenterCss,
          pixelsAt,
        } = window.stageGlowProof;
        const sampleCell = () => {
          const c1 = cellCenterCss(sceneId, "reel-cells", 1, 0);
          const pts: [number, number][] = [];
          for (let dy = -0.45; dy <= 0.45; dy += 0.15) {
            for (let dx = -0.45; dx <= 0.45; dx += 0.15) {
              pts.push([c1.x + c1.w * dx, c1.y + c1.h * dy]);
            }
          }
          return { box: c1, pts };
        };
        const maxBrighter = (
          lit: readonly (readonly [number, number, number])[],
          rest: readonly (readonly [number, number, number])[],
        ) =>
          Math.max(
            ...lit.map(
              (p, i) =>
                p[0] + p[1] + p[2] - (rest[i]![0] + rest[i]![1] + rest[i]![2]),
            ),
          );
        const rgbDiff = (
          a: readonly [number, number, number],
          b: readonly [number, number, number],
        ) =>
          Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);

        const bgPts: [number, number][] = [
          [60, 60],
          [900, 60],
          [60, 480],
          [900, 480],
        ];
        const { box: landBox, pts } = sampleCell();
        const restDefault = pixelsAt(pts);
        const defaultBg = pixelsAt(bgPts);

        // Capture second-look rest baselines (Sample Six only).
        let restSecond:
          readonly (readonly [number, number, number])[] | undefined;
        let secondBg:
          readonly (readonly [number, number, number])[] | undefined;
        if (lookId) {
          await stage.running.call("setLook", { scene: sceneId, look: lookId });
          draw();
          restSecond = pixelsAt(pts);
          secondBg = pixelsAt(bgPts);
          await stage.running.call("setLook", { scene: sceneId });
          draw();
        }

        const seq = stage.running.call("playSceneClip", {
          scene: sceneId,
          clip: "seq-col1-glow",
        });
        advance(100);
        // Remove the lit cell, advance 10 ms while missing, attach replacement, advance 50 ms.
        removeCell(1, 0);
        advance(10);
        attachCell(sceneId, "reel-cells", 1, 0);
        advance(50);
        const afterReplaceBrighter = maxBrighter(pixelsAt(pts), restDefault);

        // Switch look and back while still lit (only for games that define an alternate look).
        let lookChangedDelta: number | undefined;
        let lookMatchedSecondDelta: number | undefined;
        let afterLookBrighter: number | undefined;
        let backMatchedDefaultDelta: number | undefined;
        let afterBackBrighter: number | undefined;
        if (lookId && restSecond && secondBg) {
          await stage.running.call("setLook", { scene: sceneId, look: lookId });
          advance(20);
          const litSecondBg = pixelsAt(bgPts);
          lookChangedDelta = Math.max(
            ...litSecondBg.map((p, i) => rgbDiff(p, defaultBg[i]!)),
          );
          lookMatchedSecondDelta = Math.max(
            ...litSecondBg.map((p, i) => rgbDiff(p, secondBg[i]!)),
          );
          afterLookBrighter = maxBrighter(pixelsAt(pts), restSecond);

          await stage.running.call("setLook", { scene: sceneId });
          advance(20);
          const litBackBg = pixelsAt(bgPts);
          backMatchedDefaultDelta = Math.max(
            ...litBackBg.map((p, i) => rgbDiff(p, defaultBg[i]!)),
          );
          afterBackBrighter = maxBrighter(pixelsAt(pts), restDefault);
        }

        advance(700);
        await seq;
        return {
          landBox,
          afterReplaceBrighter,
          lookChangedDelta,
          lookMatchedSecondDelta,
          afterLookBrighter,
          backMatchedDefaultDelta,
          afterBackBrighter,
        };
      },
      { sceneId, lookId },
    );

    expect(
      check.afterReplaceBrighter,
      `${sceneId} brighter after cell replace`,
    ).toBeGreaterThan(20);
    if (lookId) {
      expect(
        check.lookChangedDelta,
        `${sceneId} look "${lookId}" visibly changed the scene`,
      ).toBeGreaterThan(20);
      expect(
        check.lookMatchedSecondDelta,
        `${sceneId} background matches look "${lookId}" while lit`,
      ).toBeLessThanOrEqual(4);
      expect(
        check.afterLookBrighter,
        `${sceneId} brighter in look "${lookId}" while lit`,
      ).toBeGreaterThan(20);
      expect(
        check.backMatchedDefaultDelta,
        `${sceneId} background returned to default look while lit`,
      ).toBeLessThanOrEqual(4);
      expect(
        check.afterBackBrighter,
        `${sceneId} brighter after returning to default look`,
      ).toBeGreaterThan(20);
    }

    // Turn to portrait mid-sequence and confirm layout changed AND cell (1, 0) is brighter than rest.
    await page.evaluate(
      ({ sceneId }) => {
        const { stage, advance, holdSeq } = window.stageGlowProof;
        holdSeq(
          stage.running.call("playSceneClip", {
            scene: sceneId,
            clip: "seq-col1-glow",
          }),
        );
        advance(100);
      },
      { sceneId },
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.stageGlowProof.canvas.width <
            window.stageGlowProof.canvas.height,
        ),
      )
      .toBe(true);
    const portraitCheck = await page.evaluate(
      async ({ sceneId }) => {
        const { advance, cellCenterCss, pixelsAt, canvas, awaitSeq } =
          window.stageGlowProof;
        advance(100);
        const portBox = cellCenterCss(sceneId, "reel-cells", 1, 0);
        const pts: [number, number][] = [];
        for (let dy = -0.45; dy <= 0.45; dy += 0.15) {
          for (let dx = -0.45; dx <= 0.45; dx += 0.15) {
            pts.push([portBox.x + portBox.w * dx, portBox.y + portBox.h * dy]);
          }
        }
        const lit = pixelsAt(pts);
        advance(700);
        await awaitSeq();
        const rest = pixelsAt(pts);
        const brighter = Math.max(
          ...lit.map(
            (p, i) =>
              p[0] + p[1] + p[2] - (rest[i]![0] + rest[i]![1] + rest[i]![2]),
          ),
        );
        return {
          canvasW: canvas.width,
          canvasH: canvas.height,
          portBox,
          brighter,
        };
      },
      { sceneId },
    );
    expect(portraitCheck.canvasW, `${sceneId} canvas is portrait`).toBeLessThan(
      portraitCheck.canvasH,
    );
    expect(
      Math.hypot(
        portraitCheck.portBox.x - check.landBox.x,
        portraitCheck.portBox.y - check.landBox.y,
      ),
      `${sceneId} cell moved to portrait layout`,
    ).toBeGreaterThan(20);
    expect(
      portraitCheck.brighter,
      `${sceneId} brighter around symbol after turning to portrait`,
    ).toBeGreaterThan(20);
  }

  expect(errors).toEqual([]);
});

for (const vp of [
  { width: 960, height: 540, dpr: 1 },
  { width: 390, height: 844, dpr: 3 },
]) {
  test(`R2.2 (${vp.width}x${vp.height}@${vp.dpr}x): first reel glow with real artwork creates and uploads nothing before and after context loss`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: vp.dpr,
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await serveSceneJson(page);

    for (const [modeName, sceneId, lookId] of [
      ["real-sample-six", "sample-six", "second"],
      ["real-pocket-lines", "pocket-lines", undefined],
    ] as const) {
      await page.goto(`/e2e/pages/stage-glow.html?mode=${modeName}`);
      await expect
        .poll(async () => {
          if (errors.length) throw new Error(errors.join("\n"));
          return page.title();
        })
        .toBe("Ready");

      // Render one steady rest frame, then measure the first reel glow on edge cell (0, 0),
      // both unlifted and with the edge symbol lifted, and in the alternate look when present.
      const firstGlow = await page.evaluate(
        async ({ sceneId, lookId }) => {
          const {
            stage,
            cell,
            advance,
            draw,
            pixelsAt,
            cellCenterCss,
            resetCounters,
            counters,
          } = window.stageGlowProof;
          const measureGlow = async (lifted: boolean) => {
            draw();
            const c0 = cellCenterCss(sceneId, "reel-cells", 0, 0);
            const pts: [number, number][] = [];
            for (let dy = -0.45; dy <= 0.45; dy += 0.15) {
              for (let dx = -0.45; dx <= 0.45; dx += 0.15) {
                pts.push([c0.x + c0.w * dx, c0.y + c0.h * dy]);
              }
            }
            const restEdges = pixelsAt(pts);
            resetCounters();
            const p = stage.running.call("playSceneClip", {
              scene: sceneId,
              clip: "seq-col0-glow",
            });
            const pLift = lifted
              ? cell(0, 0)!.playClip("hold-lift", { blend: 0 })
              : undefined;
            advance(100);
            const litEdges = pixelsAt(pts);
            const during = counters();
            const maxEdgeDiff = Math.max(
              ...litEdges.map(
                (lit, i) =>
                  Math.abs(lit[0] - restEdges[i]![0]) +
                  Math.abs(lit[1] - restEdges[i]![1]) +
                  Math.abs(lit[2] - restEdges[i]![2]),
              ),
            );
            advance(800);
            await Promise.all(pLift ? [p, pLift] : [p]);
            return { during, maxEdgeDiff };
          };

          const base = await measureGlow(false);
          const lifted = await measureGlow(true);
          let altLook: Awaited<ReturnType<typeof measureGlow>> | undefined;
          if (lookId) {
            await stage.running.call("setLook", {
              scene: sceneId,
              look: lookId,
            });
            altLook = await measureGlow(false);
            await stage.running.call("setLook", { scene: sceneId });
          }
          return { base, lifted, altLook };
        },
        { sceneId, lookId },
      );

      for (const [label, res] of [
        ["base", firstGlow.base],
        ["lifted", firstGlow.lifted],
        ...(firstGlow.altLook
          ? ([["altLook", firstGlow.altLook]] as const)
          : []),
      ] as const) {
        expect(
          res.during,
          `${sceneId} ${label} at ${vp.width}x${vp.height}@${vp.dpr}x before loss`,
        ).toEqual({
          canvases: 0,
          texCreates: 0,
          texUploads: 0,
          imageUploads: 0,
          canvasUploads: 0,
          uploads: [],
        });
        expect(
          res.maxEdgeDiff,
          `${sceneId} ${label} edge glow visible at ${vp.width}x${vp.height}@${vp.dpr}x`,
        ).toBeGreaterThan(20);
      }

      // Lose and restore context through stage's own hooks, draw rest frame, then measure first glow again.
      await page.evaluate(() => window.stageGlowProof.loseAndRestoreContext());
      const afterLoss = await page.evaluate(async (sceneId) => {
        const { stage, advance, draw, resetCounters, counters } =
          window.stageGlowProof;
        draw();
        resetCounters();
        const p = stage.running.call("playSceneClip", {
          scene: sceneId,
          clip: "seq-col0-glow",
        });
        advance(100);
        const during = counters();
        advance(800);
        await p;
        return during;
      }, sceneId);

      expect(
        afterLoss,
        `${sceneId} at ${vp.width}x${vp.height}@${vp.dpr}x after loss`,
      ).toEqual({
        canvases: 0,
        texCreates: 0,
        texUploads: 0,
        imageUploads: 0,
        canvasUploads: 0,
        uploads: [],
      });
    }

    expect(errors).toEqual([]);
    await context.close();
  });
}

test("R3.1: real clock draws a lone glow all the way, paints the clean final rest picture on end/stop/spin/replace, and draws nothing after", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await serveSceneJson(page);
  await page.setViewportSize({ width: 480, height: 270 });
  await page.clock.install();
  await page.goto(
    "/e2e/pages/stage-glow.html?mode=real-pocket-lines&clock=real",
  );
  await expect
    .poll(async () => {
      if (errors.length) throw new Error(errors.join("\n"));
      return page.title();
    })
    .toBe("Ready");

  // Pause the clock cleanly so time only passes when runFor() steps it.
  await holdTime(page);
  await page.clock.runFor(100);
  const restShot = await page.locator("canvas").screenshot();

  // Helper: confirm no draws happen across 1.5 s at rest AND canvas matches rest byte-for-byte.
  const expectCleanRest = async (label: string) => {
    const afterShot = await page.locator("canvas").screenshot();
    expect(
      afterShot.equals(restShot),
      `${label}: final painted screen must match rest (light really gone)`,
    ).toBe(true);
    await page.evaluate(() => window.stageGlowProof.resetDrawCount());
    await page.clock.runFor(1500);
    const extraDraws = await page.evaluate(() =>
      window.stageGlowProof.drawCount(),
    );
    expect(extraDraws, `${label}: zero draws after end`).toBe(0);
  };

  // 1. Standalone glow while nothing else moves: draws all the way, lights the screen, then cleans up.
  await page.evaluate(() => {
    const { stage, resetDrawCount, holdSeq } = window.stageGlowProof;
    resetDrawCount();
    holdSeq(
      stage.running.call("playSceneClip", {
        scene: "pocket-lines",
        clip: "reel-glow",
        position: { column: 1, row: 0 },
      }),
    );
  });
  await page.clock.runFor(400);
  const midGlowShot = await page.locator("canvas").screenshot();
  expect(
    midGlowShot.equals(restShot),
    "lone glow must visibly light the screen mid-play",
  ).toBe(false);
  const midDraws = await page.evaluate(() => window.stageGlowProof.drawCount());
  expect(
    midDraws,
    "lone glow draws continuously while playing",
  ).toBeGreaterThanOrEqual(15);
  await page.clock.runFor(500);
  await page.evaluate(() => window.stageGlowProof.awaitSeq());
  const totalGlowDraws = await page.evaluate(() =>
    window.stageGlowProof.drawCount(),
  );
  expect(
    totalGlowDraws,
    "lone glow draws all the way through its 800 ms length",
  ).toBeGreaterThan(midDraws + 10);
  await expectCleanRest("standalone glow finished");

  // 2. Standalone sheen finishes -> clean rest, 0 further draws.
  await page.evaluate(() => {
    const { stage, holdSeq } = window.stageGlowProof;
    holdSeq(
      stage.running.call("playSceneClip", {
        scene: "pocket-lines",
        clip: "reel-sheen",
        position: { column: 1, row: 0 },
      }),
    );
  });
  await page.clock.runFor(500);
  await page.evaluate(() => window.stageGlowProof.awaitSeq());
  await expectCleanRest("standalone sheen finished");

  // 3. Sequence with glow finishes -> clean rest, 0 further draws.
  await page.evaluate(() => {
    const { stage, holdSeq } = window.stageGlowProof;
    holdSeq(
      stage.running.call("playSceneClip", {
        scene: "pocket-lines",
        clip: "seq-col1-glow",
      }),
    );
  });
  await page.clock.runFor(900);
  await page.evaluate(() => window.stageGlowProof.awaitSeq());
  await expectCleanRest("sequence glow finished");

  // 4. Standalone glow stopped mid-play via stopClip -> light gone from screen immediately, 0 draws after.
  await page.evaluate(() => {
    const { stage, holdSeq } = window.stageGlowProof;
    holdSeq(
      stage.running.call("playSceneClip", {
        scene: "pocket-lines",
        clip: "reel-glow",
        position: { column: 1, row: 0 },
      }),
    );
  });
  await page.clock.runFor(200);
  expect(
    (await page.locator("canvas").screenshot()).equals(restShot),
    "glow lit before stopClip",
  ).toBe(false);
  await page.evaluate(async () => {
    const { stage, awaitSeq } = window.stageGlowProof;
    await stage.running.call("stopClip", {
      scene: "pocket-lines",
      clip: "reel-glow",
    });
    await awaitSeq();
  });
  await page.clock.runFor(32);
  await expectCleanRest("standalone glow stopClip");

  // 5. Standalone glow stopped by spin (stopSymbolClips) -> light gone from screen, 0 draws after.
  await page.evaluate(() => {
    const { stage, holdSeq } = window.stageGlowProof;
    holdSeq(
      stage.running.call("playSceneClip", {
        scene: "pocket-lines",
        clip: "reel-glow",
        position: { column: 1, row: 0 },
      }),
    );
  });
  await page.clock.runFor(200);
  expect(
    (await page.locator("canvas").screenshot()).equals(restShot),
    "glow lit before spin stop",
  ).toBe(false);
  await page.evaluate(async () => {
    const { stopSpinColumn, awaitSeq } = window.stageGlowProof;
    stopSpinColumn("pocket-lines", "reel-cells", 1);
    await awaitSeq();
  });
  await page.clock.runFor(32);
  await expectCleanRest("standalone glow spin stop");

  // 6. Glow whose cell was replaced mid-play -> finishes cleanly, light gone, 0 draws after.
  await page.evaluate(() => {
    const { stage, holdSeq } = window.stageGlowProof;
    holdSeq(
      stage.running.call("playSceneClip", {
        scene: "pocket-lines",
        clip: "seq-col1-glow",
      }),
    );
  });
  await page.clock.runFor(200);
  await page.evaluate(() => {
    window.stageGlowProof.replaceCell("pocket-lines", "reel-cells", 1, 0);
  });
  await page.clock.runFor(700);
  await page.evaluate(() => window.stageGlowProof.awaitSeq());
  await expectCleanRest("cell-replaced glow finished");

  expect(errors).toEqual([]);
});

for (const [modeName, sceneId] of [
  ["real-pocket-lines", "pocket-lines"],
  ["real-sample-six", "sample-six"],
] as const) {
  test(`R3.2 (${sceneId}): sharpness step-down, resize, and context loss while glow plays keep the light right and create no glow textures`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await serveSceneJson(page);
    await page.clock.install();
    // Drive rAF at 40 Hz (25 ms/frame < 54 fps) so sharpness steps down mid-glow.
    await page.addInitScript(() => {
      window.requestAnimationFrame = (cb) =>
        window.setTimeout(() => cb(performance.now()), 25);
      window.cancelAnimationFrame = (id) => window.clearTimeout(id);
    });

    await page.goto(`/e2e/pages/stage-glow.html?mode=${modeName}&clock=real`);
    await expect
      .poll(async () => {
        if (errors.length) throw new Error(errors.join("\n"));
        return page.title();
      })
      .toBe("Ready");
    await holdTime(page);

    const sampleCellBrighter = async (
      restPts: readonly (readonly [number, number, number])[],
      pts: readonly (readonly [number, number])[],
    ) =>
      page.evaluate(
        ({ restPts, pts }) => {
          const lit = window.stageGlowProof.pixelsAt(pts);
          return Math.max(
            ...lit.map(
              (p, i) =>
                p[0] +
                p[1] +
                p[2] -
                (restPts[i]![0] + restPts[i]![1] + restPts[i]![2]),
            ),
          );
        },
        { restPts, pts },
      );

    const getCellPts = () =>
      page.evaluate((sceneId) => {
        const c1 = window.stageGlowProof.cellCenterCss(
          sceneId,
          "reel-cells",
          1,
          0,
        );
        const pts: [number, number][] = [];
        for (let dy = -0.45; dy <= 0.45; dy += 0.15) {
          for (let dx = -0.45; dx <= 0.45; dx += 0.15) {
            pts.push([c1.x + c1.w * dx, c1.y + c1.h * dy]);
          }
        }
        return pts;
      }, sceneId);

    const portPts = await getCellPts();
    const portRest = await page.evaluate(
      (pts) => window.stageGlowProof.pixelsAt(pts),
      portPts,
    );
    const startSharpness = await page.evaluate(() =>
      window.stageGlowProof.stage.sharpness(),
    );

    // Start a 4 s glow sequence while nothing else moves, reset counters, and drive until sharpness steps down.
    await page.evaluate((sceneId) => {
      const { stage, resetCounters, holdSeq } = window.stageGlowProof;
      resetCounters();
      holdSeq(
        stage.running.call("playSceneClip", {
          scene: sceneId,
          clip: "seq-col1-long-glow",
        }),
      );
    }, sceneId);

    // Advance the first 1200 ms in one chunk, then step by 100 ms until sharpness steps down.
    await page.clock.runFor(1200);
    let steppedSharpness = await page.evaluate(() =>
      window.stageGlowProof.stage.sharpness(),
    );
    for (
      let i = 0;
      i < 20 && steppedSharpness >= startSharpness - 1e-4;
      i += 1
    ) {
      await page.clock.runFor(100);
      steppedSharpness = await page.evaluate(() =>
        window.stageGlowProof.stage.sharpness(),
      );
    }
    expect(
      steppedSharpness,
      `${sceneId}: sharpness stepped down while glow played`,
    ).toBeLessThan(startSharpness);

    const stepCounters = await page.evaluate(() =>
      window.stageGlowProof.counters(),
    );
    expect(
      stepCounters.canvases,
      `${sceneId}: zero canvases on sharpness step-down`,
    ).toBe(0);
    expect(
      stepCounters.imageUploads,
      `${sceneId}: zero glow/image uploads on sharpness step-down`,
    ).toBe(0);
    if (sceneId === "pocket-lines") {
      expect(stepCounters.texCreates).toBe(0);
      expect(stepCounters.texUploads).toBe(0);
    }
    expect(
      await sampleCellBrighter(portRest, portPts),
      `${sceneId}: glow stays bright after sharpness step-down`,
    ).toBeGreaterThan(20);

    // 1. Same-orientation resize mid-glow: zero canvases and zero image/glow uploads.
    await page.evaluate(() => window.stageGlowProof.resetCounters());
    await page.setViewportSize({ width: 320, height: 690 });
    await page.clock.runFor(50);
    const sameResizeCounters = await page.evaluate(() =>
      window.stageGlowProof.counters(),
    );
    expect(
      sameResizeCounters.canvases,
      `${sceneId}: zero canvases on mid-glow resize`,
    ).toBe(0);
    expect(
      sameResizeCounters.imageUploads,
      `${sceneId}: zero glow/image uploads on mid-glow resize`,
    ).toBe(0);
    if (sceneId === "pocket-lines") {
      expect(sameResizeCounters.texCreates).toBe(0);
      expect(sameResizeCounters.texUploads).toBe(0);
    }

    // 2. Orientation turn mid-glow (portrait -> landscape): zero glow canvases/uploads
    // (the scene's own landscape background may upload once, which Mechanaria's preload slice covers).
    await page.evaluate(() => window.stageGlowProof.resetCounters());
    await page.setViewportSize({ width: 640, height: 360 });
    await page.clock.runFor(50);
    const landPts = await getCellPts();
    const turnCounters = await page.evaluate(() =>
      window.stageGlowProof.counters(),
    );
    expect(
      turnCounters.canvases,
      `${sceneId}: zero canvases on mid-glow turn to landscape`,
    ).toBe(0);
    expect(
      turnCounters.canvasUploads,
      `${sceneId}: zero glow canvas uploads on mid-glow turn`,
    ).toBe(0);

    // Lose and restore context mid-glow: prepareGlows() restores glow on context restore,
    // and subsequent lit frames create/upload nothing.
    await page.evaluate(() => window.stageGlowProof.loseAndRestoreContext());
    await page.evaluate(() => window.stageGlowProof.resetCounters());
    await page.clock.runFor(100);
    // Also light another cell after restore to prove prepareGlows() uploaded all glow textures on restore.
    await page.evaluate((sceneId) => {
      void window.stageGlowProof.stage.running.call("playSceneClip", {
        scene: sceneId,
        clip: "seq-col0-glow",
      });
    }, sceneId);
    await page.clock.runFor(50);
    const afterLossCounters = await page.evaluate(() =>
      window.stageGlowProof.counters(),
    );
    expect(
      afterLossCounters,
      `${sceneId}: zero allocations on lit frames after mid-glow context loss`,
    ).toEqual({
      canvases: 0,
      texCreates: 0,
      texUploads: 0,
      imageUploads: 0,
      canvasUploads: 0,
      uploads: [],
    });
    const litLand = await page.evaluate(
      (pts) => window.stageGlowProof.pixelsAt(pts),
      landPts,
    );

    // Stop the glow sequences and confirm the landscape lit frame was brighter than rest.
    await page.evaluate(async (sceneId) => {
      const { stage, awaitSeq } = window.stageGlowProof;
      await stage.running.call("stopClip", { scene: sceneId });
      await awaitSeq();
    }, sceneId);
    await page.clock.runFor(50);
    const restLand = await page.evaluate(
      (pts) => window.stageGlowProof.pixelsAt(pts),
      landPts,
    );
    const landBrighter = Math.max(
      ...litLand.map(
        (p, i) =>
          p[0] +
          p[1] +
          p[2] -
          (restLand[i]![0] + restLand[i]![1] + restLand[i]![2]),
      ),
    );
    expect(
      landBrighter,
      `${sceneId}: glow stays bright after resize and mid-glow context loss`,
    ).toBeGreaterThan(20);

    expect(errors).toEqual([]);
    await context.close();
  });
}

test("orientation turn in both directions uploads zero scene textures in Pocket Lines and Sample Six", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await serveSceneJson(page);

  for (const modeName of ["real-pocket-lines", "real-sample-six"] as const) {
    // 1. Start in landscape, turn to portrait -> zero image/canvas uploads.
    await page.setViewportSize({ width: 640, height: 360 });
    await page.goto(`/e2e/pages/stage-glow.html?mode=${modeName}`);
    await expect
      .poll(async () => {
        if (errors.length) throw new Error(errors.join("\n"));
        return page.title();
      })
      .toBe("Ready");

    await page.evaluate(() => window.stageGlowProof.resetCounters());
    await page.setViewportSize({ width: 360, height: 640 });
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.stageGlowProof.canvas.width <
            window.stageGlowProof.canvas.height,
        ),
      )
      .toBe(true);
    const landToPort = await page.evaluate(() =>
      window.stageGlowProof.counters(),
    );
    expect(
      landToPort.imageUploads,
      `${modeName} landscape->portrait imageUploads (${landToPort.uploads.join(", ")})`,
    ).toBe(0);
    expect(
      landToPort.canvasUploads,
      `${modeName} landscape->portrait canvasUploads`,
    ).toBe(0);
    expect(
      landToPort.canvases,
      `${modeName} landscape->portrait canvases`,
    ).toBe(0);

    // 2. Start fresh in portrait, turn to landscape -> zero image/canvas uploads.
    await page.setViewportSize({ width: 360, height: 640 });
    await page.goto(`/e2e/pages/stage-glow.html?mode=${modeName}`);
    await expect
      .poll(async () => {
        if (errors.length) throw new Error(errors.join("\n"));
        return page.title();
      })
      .toBe("Ready");

    await page.evaluate(() => window.stageGlowProof.resetCounters());
    await page.setViewportSize({ width: 640, height: 360 });
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.stageGlowProof.canvas.width >
            window.stageGlowProof.canvas.height,
        ),
      )
      .toBe(true);
    const portToLand = await page.evaluate(() =>
      window.stageGlowProof.counters(),
    );
    expect(
      portToLand.imageUploads,
      `${modeName} portrait->landscape imageUploads (${portToLand.uploads.join(", ")})`,
    ).toBe(0);
    expect(
      portToLand.canvasUploads,
      `${modeName} portrait->landscape canvasUploads`,
    ).toBe(0);
    expect(
      portToLand.canvases,
      `${modeName} portrait->landscape canvases`,
    ).toBe(0);
  }
  expect(errors).toEqual([]);
});

test("a symbol's clip fades at a soft edge, and none of it shows past the opening", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await serveSceneJson(page);
  await page.setViewportSize({ width: 480, height: 270 });

  /**
   * A page of its own, as a game goes: the zone while it loads, then a clip that is
   * drawn at rest, and then the reel rolls until the clip lies in the zone below it.
   */
  const picture = async (options: {
    zone?: number;
    clip?: boolean;
    rolls?: boolean;
  }) => {
    await page.goto("/e2e/pages/stage-glow.html?mode=real-pocket-lines");
    await expect
      .poll(async () => {
        if (errors.length) throw new Error(errors.join("\n"));
        return page.title();
      })
      .toBe("Ready");
    const clip = await page.evaluate(({ zone, clip, rolls }) => {
      const { stage, cell, advance, draw } = window.stageGlowProof;
      const ref = { scene: "pocket-lines", element: "reel-cells" };
      const area = stage.system.element(ref);
      const column = area.grid.rest.findIndex((reel) => reel[2] === "cherry");
      if (column < 0) throw new Error("No cherry in the bottom row.");
      const reel = area.reel(column);
      if (zone !== undefined) reel.fadeEdges!(zone);
      draw();
      if (clip) {
        void cell(column, 2)!.playClip("hold-lift", { blend: 0 });
        advance(400);
      }
      const row = area.grid.cells[column]![2]!.height;
      for (const distance of rolls ? [0.1, 0.45, 0.45] : []) {
        reel.roll(row * distance, { distance, landsAt: 20 });
        draw();
      }
      const corners = stage.corners(ref)!;
      const [{ x: left, y: top }, , { x: right, y: bottom }] = corners;
      const width = (right - left) / area.grid.columns;
      return {
        x: Math.floor(left + column * width),
        y: Math.floor(top),
        width: Math.ceil(width),
        // The opening, and a third of a row below it.
        height: Math.floor(bottom) - Math.floor(top),
        past: Math.ceil((bottom - top) / area.grid.rows / 3),
      };
    }, options);
    const { past, ...opening } = clip;
    const shot = (y: number, height: number) =>
      page.screenshot({ clip: { ...opening, y, height } });
    return {
      inside: await shot(opening.y, opening.height),
      below: await shot(opening.y + opening.height + 1, past),
    };
  };

  const rest = await picture({});
  const still = await picture({ rolls: true });
  const hard = await picture({ clip: true, rolls: true });
  const soft = await picture({ zone: 0.4, clip: true, rolls: true });
  // The clip is on the screen, and the zone changes how it leaves.
  expect(hard.inside.equals(still.inside)).toBe(false);
  expect(soft.inside.equals(hard.inside)).toBe(false);
  // Without a zone the clip passes the opening, and with one it does not.
  expect(hard.below.equals(rest.below)).toBe(false);
  expect(soft.below.equals(rest.below)).toBe(true);
  expect(errors).toEqual([]);
});
