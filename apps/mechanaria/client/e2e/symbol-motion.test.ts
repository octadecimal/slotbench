import { expect } from "@playwright/test";
import { compare } from "./pictures.ts";
import { test } from "./server.ts";
import { holdTime, startRound } from "./time.ts";
import type {} from "./pages/symbol-motion.ts";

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
  await holdTime(page);

  await startRound(page);
  // Advance to reel 0 landing while reel 4 is still spinning (~580 ms after start).
  await page.clock.runFor(600);
  const midLandingA = await page.locator("canvas").screenshot();
  await page.clock.runFor(60);
  const midLandingB = await page.locator("canvas").screenshot();
  expect(
    (
      await compare(page, midLandingB, midLandingA, {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
      })
    ).different,
  ).toBeGreaterThan(20);

  // Advance into win presentation, then skip (snap) cleanly to idle.
  await page.clock.runFor(1_600);
  await page.keyboard.press("Space");
  await expect(
    page.getByRole("button", { name: "Raise the bet", exact: true }),
  ).toBeEnabled();

  // Play a second win round to full completion and confirm it reaches idle cleanly.
  await startRound(page);
  await page.clock.runFor(10_000);
  await expect(
    page.getByRole("button", { name: "Raise the bet", exact: true }),
  ).toBeEnabled();
  expect(server.closed()).toHaveLength(2);
  expect(errors).toEqual([]);
});
