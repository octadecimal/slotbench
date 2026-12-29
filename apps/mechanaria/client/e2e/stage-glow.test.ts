import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type {} from "./pages/stage-glow.ts";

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
