import { expect } from "@playwright/test";
import type { Data } from "mechanaria-engine-core/contract";
import { compare } from "./pictures.ts";
import { test } from "./server.ts";
import { drawLess, holdTime, startRound } from "./time.ts";
import type {} from "./pages/symbol-motion.ts";

declare global {
  interface Window {
    stageClipLog?: { readonly event: string; readonly data: Data }[];
  }
}

test("a growing symbol draws outside its cell and outside the mask, stays behind overlay and frame, keeps its shadow inside the mask, and returns byte-identical to rest", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 640, height: 360 });
  await page.goto("/e2e/pages/symbol-motion.html");
  await expect
    .poll(async () => {
      if (errors.length) throw new Error(errors.join("\n"));
      return page.title();
    })
    .toBe("Ready");

  const restShot = await page.locator("canvas").screenshot();

  // With strength 0 (as reduced motion uses), the symbol is lifted out of the mask
  // for the clip's full duration while every pixel matches rest exactly.
  const playingAtZero = await page.evaluate(() => {
    const { stage, cell, advance, draw } = window.symbolMotionProof;
    void cell(0, 0).playClip("grow", { blend: 0, strength: 0 });
    advance(400);
    draw();
    return stage.running.read("playing");
  });
  expect(playingAtZero).toHaveLength(1);
  const strengthZeroShot = await page.locator("canvas").screenshot();
  const strengthZeroDiff = await compare(page, strengthZeroShot, restShot, {
    x: 0,
    y: 0,
    width: 0,
    height: 0,
  });
  expect(strengthZeroDiff.different).toBe(0);
  await page.evaluate(() => {
    const { advance, draw } = window.symbolMotionProof;
    advance(450);
    draw();
  });

  // Grow cell (0, 0) (top-left) and cell (3, 0) (top-right, next to frame) simultaneously.
  const mid = await page.evaluate(() => {
    const { cell, advance, pixelAt } = window.symbolMotionProof;
    void cell(0, 0).playClip("grow", { blend: 0 });
    void cell(3, 0).playClip("grow", { blend: 0 });
    advance(400); // Peak: scale = 1.8 -> 144x144 centered at (170, 130) & (470, 130)
    return {
      // Outside cell (0, 0) AND outside the reel mask (opening starts at x=120, y=80),
      // clear of overlay (overlay is x=150..210, y=50..90):
      outsideMaskAbove: pixelAt(130, 68),
      outsideMaskLeft: pixelAt(108, 130),
      // On the green overlay where cell (0, 0) reaches: MUST stay green!
      onOverlay: pixelAt(170, 70),
      // On the purple frame where cell (3, 0) reaches (x=520..560): MUST stay purple!
      onFrame: pixelAt(530, 130),
    };
  });

  expect(mid.outsideMaskAbove).toEqual([255, 32, 32]);
  expect(mid.outsideMaskLeft).toEqual([255, 32, 32]);
  expect(mid.onOverlay).toEqual([0, 204, 68]);
  expect(mid.onFrame).toEqual([136, 0, 170]);

  // Finish the clips: every pixel returns to exact rest!
  await page.evaluate(() => {
    const { advance, draw } = window.symbolMotionProof;
    advance(450);
    draw();
  });
  const afterShot = await page.locator("canvas").screenshot();
  const restDiff = await compare(page, afterShot, restShot, {
    x: 0,
    y: 0,
    width: 0,
    height: 0,
  });
  expect(restDiff.different).toBe(0);

  // Shadow stays inside the mask even while a cell is lifted (rise moves cherry UP, not left;
  // cherry's shadow extends 96 px left of center to x=74, which is outside mask x=120).
  const shadowCheck = await page.evaluate(() => {
    const { cell, advance, pixelAt } = window.symbolMotionProof;
    void cell(0, 0).playClip("rise", { blend: 0 });
    advance(400); // Cherry rises 60 px up -> reaches y=30..110, x=130..210
    return {
      cherryAboveMask: pixelAt(135, 50),
      // Left of opening mask (x=105, y=130) where shadow would appear if it left the mask!
      shadowOutsideMask: pixelAt(105, 130),
    };
  });
  expect(shadowCheck.cherryAboveMask).toEqual([255, 32, 32]);
  expect(shadowCheck.shadowOutsideMask).toEqual([16, 32, 64]);
  expect(errors).toEqual([]);
});

test("five copies of the same symbol staggered in time render distinct positions on the same frame", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 640, height: 360 });
  await page.goto("/e2e/pages/symbol-motion.html");
  await expect(page).toHaveTitle("Ready");

  const result = await page.evaluate(() => {
    const { cell, advance, pixelAt } = window.symbolMotionProof;
    // Start col 0 at t=0, col 1 at t=200, col 2 at t=360, col 3 at t=0 (row 1), col 1 row 1 at t=200.
    void cell(0, 0).playClip("rise", { blend: 0 });
    advance(200);
    void cell(1, 0).playClip("rise", { blend: 0 });
    advance(180);
    void cell(2, 0).playClip("rise", { blend: 0 });
    void cell(3, 0).playClip("rise", { blend: 0 });
    void cell(0, 1).playClip("rise", { blend: 0 });
    // Now t = 380: col 0 is near peak (top ~44.4 -> red at y=52), col 1 is partway (top ~68.4 -> blue at y=52, red at y=72),
    // col 2 & 3 just started (top ~90 -> blue at y=52 and y=72)!
    return {
      col0Top: pixelAt(140, 52),
      col1Top: pixelAt(270, 52),
      col1Mid: pixelAt(270, 72),
      col2Top: pixelAt(370, 52),
      col2Mid: pixelAt(370, 72),
      col3Top: pixelAt(470, 52),
    };
  });

  expect(result.col0Top).toEqual([255, 32, 32]);
  expect(result.col1Top).toEqual([16, 32, 64]);
  expect(result.col1Mid).toEqual([255, 32, 32]);
  expect(result.col2Top).toEqual([16, 32, 64]);
  expect(result.col2Mid).toEqual([16, 32, 64]);
  expect(result.col3Top).toEqual([16, 32, 64]);
  expect(errors).toEqual([]);
});

test("Pocket Lines plays symbol landing and win clips and snaps cleanly during a win", async ({
  page,
  server,
}) => {
  await server.start({ rounds: "win,win" });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 800, height: 450 });
  await page.clock.install();
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: "Raise the bet", exact: true }),
  ).toBeEnabled();
  await page.addScriptTag({
    type: "module",
    content: 'import { game } from "/src/index.ts"; window.game = game;',
  });
  await page.waitForFunction(() => "game" in window);
  await page.evaluate(() => {
    const log: { readonly event: string; readonly data: Data }[] = [];
    window.game.stage.listen((event, data) => {
      if (event === "clipEnded" || event === "clipStopped") {
        log.push({ event, data });
      }
    });
    window.stageClipLog = log;
  });
  await holdTime(page);

  await startRound(page);

  // Wait until reel 0 has stopped and is actively playing a symbol `land` clip.
  let landPos: { column: number; row: number } | undefined;
  for (let i = 0; i < 60; i += 1) {
    await page.clock.runFor(32);
    const playing = await page.evaluate(
      () => window.game.stage.read("playing") as readonly Data[],
    );
    const found = playing.find((p) => {
      const subject = p["subject"] as Record<string, unknown> | null;
      const pos = p["position"] as Record<string, unknown> | null;
      return (
        p["clip"] === "land" &&
        subject?.["kind"] === "symbol" &&
        pos?.["column"] === 0
      );
    });
    if (found) {
      landPos = found["position"] as { column: number; row: number };
      break;
    }
  }
  expect(landPos).toBeDefined();

  // Compare ONLY the single landed cell in column 0 (excluding spinning reels 1..4) across 64 ms of its landing bounce!
  const col0Box = await page.evaluate(() => {
    const corners = window.game.corners({
      scene: "pocket-table",
      element: "reel-cells",
    });
    if (!corners) throw new Error("Reels not shown.");
    const [topLeft, , bottomRight] = corners;
    return {
      x: topLeft.x,
      y: topLeft.y,
      width: (bottomRight.x - topLeft.x) / 5,
      height: bottomRight.y - topLeft.y,
    };
  });
  const landCellBox = {
    x: col0Box.x,
    y: col0Box.y + landPos!.row * (col0Box.height / 3),
    width: col0Box.width,
    height: col0Box.height / 3,
  };
  const landA = await page.screenshot({ clip: landCellBox });
  await page.clock.runFor(64);
  const landB = await page.screenshot({ clip: landCellBox });
  expect(
    (
      await compare(page, landB, landA, {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
      })
    ).different,
  ).toBeGreaterThan(20);

  // Advance until a symbol `win` clip is genuinely running!
  let winPos: { column: number; row: number } | undefined;
  for (let i = 0; i < 80; i += 1) {
    await page.clock.runFor(48);
    const playing = await page.evaluate(
      () => window.game.stage.read("playing") as readonly Data[],
    );
    const found = playing.find((p) => {
      const subject = p["subject"] as Record<string, unknown> | null;
      return p["clip"] === "win" && subject?.["kind"] === "symbol";
    });
    if (found) {
      winPos = found["position"] as { column: number; row: number };
      break;
    }
  }
  expect(winPos).toBeDefined();

  // Advance to near the peak of the 900 ms win clip, capture that winning cell, then skip (snap)!
  await page.clock.runFor(320);
  const winCellBox = {
    x: col0Box.x + winPos!.column * col0Box.width,
    y: col0Box.y + winPos!.row * (col0Box.height / 3),
    width: col0Box.width,
    height: col0Box.height / 3,
  };
  const midWinCell = await page.screenshot({ clip: winCellBox });

  // Clear stage event log right before skipping and assert skip is 100% silent on stage!
  await page.evaluate(() => {
    window.stageClipLog!.length = 0;
  });
  await page.keyboard.press("Space");
  await expect(
    page.getByRole("button", { name: "Raise the bet", exact: true }),
  ).toBeEnabled();
  const afterSkip = await page.evaluate(() => ({
    events: window.stageClipLog ?? [],
    playing: window.game.stage.read("playing") as readonly Data[],
  }));
  expect(afterSkip.events).toEqual([]);
  expect(afterSkip.playing).toEqual([]);

  const restWinCell = await page.screenshot({ clip: winCellBox });
  expect(
    (
      await compare(page, midWinCell, restWinCell, {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
      })
    ).different,
  ).toBeGreaterThan(20);

  // Play a second win round to full completion and confirm it reaches idle cleanly.
  await drawLess(page);
  await startRound(page);
  await page.clock.runFor(10_000);
  await expect(
    page.getByRole("button", { name: "Raise the bet", exact: true }),
  ).toBeEnabled();
  expect(server.closed()).toHaveLength(2);
  expect(errors).toEqual([]);
});

test("interrupting land or win with a spin puts the cell back inside the mask immediately, eases smoothly over 120 ms at 16 and 50 ms frames, and matches an unclipped spin afterwards", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 640, height: 360 });

  for (const scenario of [
    { clip: "land", interruptAt: 105, peakDeltaW: 20 },
    { clip: "grow", interruptAt: 400, peakDeltaW: 64 },
  ] as const) {
    for (const frameMs of [16, 50] as const) {
      await page.goto("/e2e/pages/symbol-motion.html");
      await expect(page).toHaveTitle("Ready");

      // Capture reference screenshot of a clean spin without any clip at the first frame >= 120 ms.
      const finalMs = Math.ceil(120 / frameMs) * frameMs;
      const finalDy = (((28 / 1000) * finalMs * finalMs) / (2 * 250)) * 100;
      await page.evaluate((dy) => {
        const { moveReel, draw } = window.symbolMotionProof;
        moveReel(0, dy);
        draw();
      }, finalDy);
      const cleanSpinShot = await page.locator("canvas").screenshot();

      // Reload fresh and interrupt the clip at its peak with a rolling strip.
      await page.goto("/e2e/pages/symbol-motion.html");
      await expect(page).toHaveTitle("Ready");

      const trace = await page.evaluate(
        ({ clip, interruptAt, stepMs }) => {
          const {
            stage,
            cell,
            stopSpin,
            moveReel,
            advance,
            draw,
            pixelAt,
            redBounds,
          } = window.symbolMotionProof;
          const speed = 28 / 1000;
          const speedUpMs = 250;
          const travelPx = (ms: number) =>
            (ms < speedUpMs
              ? (speed * ms * ms) / (2 * speedUpMs)
              : speed * (ms - speedUpMs / 2)) * 100;

          // Measure cell (1, 0) (col 1, clear of overlay at x=150..210) AND cell (0, 0) (adjacent to mask edge).
          void cell(0, 0).playClip(clip, { blend: 0 });
          void cell(1, 0).playClip(clip, { blend: 0 });
          advance(interruptAt);
          draw();
          const beforeCol1 = redBounds(220, 320, 80, 180)!;
          // Interrupt both with spin start (cell returns inside mask on the same frame).
          stopSpin([0, 1]);
          draw();

          const playingAfterStop = stage.running.read("playing");
          // Nothing of cell (0, 0) outside the mask on the very frame the spin starts!
          const outsideAbove = pixelAt(130, 68);
          const outsideLeft = pixelAt(108, 130);

          const frames: {
            readonly elapsed: number;
            readonly width: number;
            readonly height: number;
            readonly relCenterY: number;
            readonly siblingWidth: number;
          }[] = [];

          const measureAt = (elapsed: number, dy: number) => {
            // Opening is y=80..280, col 1 is x=220..320 (centered at x=270, row 0 center y=130+dy).
            // Sample col 1 across x=190..350 so grow's 144 px width is measured cleanly when clear of neighbors,
            // and restrict vertically to row 0 (above row 1's top edge y=190+dy).
            const b = redBounds(220, 320, 80, Math.min(280, 185 + dy))!;
            // Neighbor cell (3, 0) (col 3, x=420..520) stays completely unbent (width 80 px).
            const sib = redBounds(420, 520, 80, 180)!;
            frames.push({
              elapsed,
              width: b.width,
              height: b.height,
              relCenterY: (b.minY + b.maxY) / 2 - dy,
              siblingWidth: sib.width,
            });
          };

          measureAt(0, 0);
          let elapsed = 0;
          while (elapsed < 120) {
            advance(stepMs);
            elapsed += stepMs;
            const dy = travelPx(elapsed);
            moveReel(0, dy);
            moveReel(1, dy);
            draw();
            measureAt(elapsed, dy);
          }
          // Reset col 1 to 0 for pixel comparison with cleanSpinShot (which only moved col 0).
          moveReel(1, 0);
          draw();

          return {
            beforeWidth: beforeCol1.width,
            playingAfterStop,
            outsideAbove,
            outsideLeft,
            frames,
          };
        },
        {
          clip: scenario.clip,
          interruptAt: scenario.interruptAt,
          stepMs: frameMs,
        },
      );

      expect(trace.playingAfterStop).toEqual([]);
      expect(trace.outsideAbove).toEqual([16, 32, 64]);
      expect(trace.outsideLeft).toEqual([16, 32, 64]);

      // Frame 0 width matches beforeStop (masked to column width 100 px for grow, exact 100 px for land).
      const maxStepW = scenario.peakDeltaW * (frameMs / 120) * 1.55 + 3;
      let prev = trace.frames[0]!;
      expect(prev.width).toBeGreaterThan(95);
      for (const frame of trace.frames.slice(1)) {
        expect(Math.abs(frame.width - prev.width)).toBeLessThanOrEqual(
          maxStepW,
        );
        expect(frame.siblingWidth).toBe(80);
        if (frame.elapsed <= 64) {
          // Still visibly easing toward rest width 80 px across the first half of the 120 ms!
          expect(frame.width).toBeGreaterThan(82);
        }
        prev = frame;
      }
      // After 120 ms, width is back to exact rest (80 px) and every pixel of the canvas
      // matches an unclipped spin at the exact same reel offset!
      expect(prev.width).toBe(80);
      const afterEaseShot = await page.locator("canvas").screenshot();
      const diff = await compare(page, afterEaseShot, cleanSpinShot, {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
      });
      expect(diff.different).toBe(0);
    }
  }
  expect(errors).toEqual([]);
});

test("playing a game-placed clip without a position through a real scene refuses it and emits exactly one warning", async ({
  page,
}) => {
  const warnings: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "warning" && !msg.text().startsWith("[.WebGL-")) {
      warnings.push(msg.text());
    }
  });
  await page.goto("/e2e/pages/symbol-motion.html");
  await expect(page).toHaveTitle("Ready");

  const results = await page.evaluate(async () => {
    const { stage, advance } = window.symbolMotionProof;
    const withPos = stage.running.call("playSceneClip", {
      scene: "sym-proof",
      clip: "game-sparkle",
      position: { column: 0, row: 0 },
    });
    advance(400);
    const okRes = await withPos;

    const miss1 = stage.running.call("playSceneClip", {
      scene: "sym-proof",
      clip: "game-sparkle",
    });
    const miss2 = stage.running.call("playSceneClip", {
      scene: "sym-proof",
      clip: "game-sparkle",
    });
    return {
      okRes,
      miss1: await miss1,
      miss2: await miss2,
    };
  });

  expect(results.okRes).toMatchObject({ reason: "finished" });
  expect(results.miss1).toMatchObject({ reason: "refused" });
  expect(results.miss2).toMatchObject({ reason: "refused" });
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("sym-proof");
  expect(warnings[0]).toContain("game-sparkle");
  expect(warnings[0]).toMatch(/position/i);
});
