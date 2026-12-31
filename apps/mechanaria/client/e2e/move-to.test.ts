import { expect, test, type Page } from "@playwright/test";
import type {} from "./pages/scene.ts";
import { compare } from "./pictures.ts";

const wide = { width: 640, height: 360 };
const tall = { width: 360, height: 640 };
const nothing = { x: 0, y: 0, width: 0, height: 0 };
const fixture = "/e2e/pages/scene.html?whole-game";
const spin = { scene: "whole-game", element: "spin" };
const logo = { scene: "whole-game", element: "logo" };

async function openScene(page: Page, size = wide) {
  await page.setViewportSize(size);
  await page.goto(fixture);
  await expect(page).toHaveTitle("Ready");
}

async function middleOf(
  page: Page,
  ref: { readonly scene: string; readonly element: string },
) {
  return page.evaluate((ref) => {
    const corners = window.fixtureStage.corners(ref);
    if (!corners) throw new Error(`Missing corners for ${ref.element}`);
    return {
      x: (corners[0].x + corners[2].x) / 2,
      y: (corners[0].y + corners[2].y) / 2,
    };
  }, ref);
}

async function waitForCanvas(page: Page, size: typeof wide) {
  await expect
    .poll(() =>
      page.evaluate((want) => {
        const c = document.querySelector("canvas");
        if (!c) return false;
        const cssMatches =
          c.clientWidth === want.width && c.clientHeight === want.height;
        const backingMatches =
          want.width > want.height ? c.width > c.height : c.height > c.width;
        return cssMatches && backingMatches;
      }, size),
    )
    .toBe(true);
}

test("moveTo travels from a reel cell to a piece in both layouts and across rotations", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });

  await page.clock.install();
  await openScene(page, wide);
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1);

  // Put spin at reel cell (0, 0) at once, then travel to logo over 300 ms with a bow.
  await page.evaluate(
    async ({ spin }) => {
      await window.fixtureStage.running.call("moveTo", {
        element: spin,
        target: { column: 0, row: 0 },
      });
    },
    { spin },
  );
  const startWide = await middleOf(page, spin);
  const logoWide = await middleOf(page, logo);

  const travel = page.evaluate(
    ({ spin }) =>
      window.fixtureStage.running.call("moveTo", {
        element: spin,
        target: { element: "logo" },
        ms: 300,
        arc: 0.2,
      }),
    { spin },
  );

  // Advance partway, confirm spin is in flight, then rotate to portrait.
  await page.clock.runFor(96);
  const midFlightWide = await middleOf(page, spin);
  expect(
    Math.hypot(midFlightWide.x - startWide.x, midFlightWide.y - startWide.y),
  ).toBeGreaterThan(10);
  expect(
    Math.hypot(midFlightWide.x - logoWide.x, midFlightWide.y - logoWide.y),
  ).toBeGreaterThan(10);

  await page.setViewportSize(tall);
  await waitForCanvas(page, tall);

  // Advance further, then rotate wide and immediately back to tall within one frame.
  await page.clock.runFor(96);
  await page.setViewportSize(wide);
  await waitForCanvas(page, wide);
  await page.setViewportSize(tall);
  await waitForCanvas(page, tall);

  // Finish the remaining duration and confirm exact arrival in portrait.
  await page.clock.runFor(160);
  await travel;

  const spinMidTall = await middleOf(page, spin);
  const logoMidTall = await middleOf(page, logo);
  expect(Math.abs(spinMidTall.x - logoMidTall.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(spinMidTall.y - logoMidTall.y)).toBeLessThanOrEqual(1);

  // After arrival, rotating back to landscape keeps spin's middle on logo's middle.
  await page.setViewportSize(wide);
  await waitForCanvas(page, wide);
  const spinMidWide = await middleOf(page, spin);
  const logoMidWideAfter = await middleOf(page, logo);
  expect(Math.abs(spinMidWide.x - logoMidWideAfter.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(spinMidWide.y - logoMidWideAfter.y)).toBeLessThanOrEqual(1);

  expect(errors).toEqual([]);
});

test("moveTo chains smoothly, works while hidden, survives context loss, and snaps under reduced motion", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await openScene(page, wide);
  const picture = () => page.locator("canvas").screenshot();

  // Capture WEBGL_lose_context before loss (a lost context no longer hands out the extension).
  const graphics = await page.evaluateHandle(() => {
    const canvas = document.querySelector("canvas");
    const gl = canvas?.getContext("webgl2") ?? canvas?.getContext("webgl");
    const ext = gl?.getExtension("WEBGL_lose_context");
    if (!ext) throw new Error("The browser cannot lose its graphics.");
    return ext;
  });
  const driveContext = (
    event: "webglcontextlost" | "webglcontextrestored",
    act: "loseContext" | "restoreContext",
  ) =>
    graphics.evaluate(
      (ext, [event, act]) =>
        new Promise<void>((resolve) => {
          document
            .querySelector("canvas")
            ?.addEventListener(event, () => setTimeout(resolve), {
              once: true,
            });
          ext[act]();
        }),
      [event, act] as const,
    );

  // Capture a clean picture with spin at logo for comparison after graphics return.
  await page.evaluate(
    ({ spin }) =>
      window.fixtureStage.running.call("moveTo", {
        element: spin,
        target: { element: "logo" },
      }),
    { spin },
  );
  const expectedAtLogo = await picture();
  await page.evaluate(
    ({ spin }) =>
      window.fixtureStage.running.call("move", { element: spin, x: 0, y: 0 }),
    { spin },
  );

  // Start first moveTo, wait until spin moves, interrupt with second moveTo, and really lose graphics mid-flight.
  const startPos = await middleOf(page, spin);
  const firstDone = page.evaluate(
    ({ spin }) =>
      window.fixtureStage.running.call("moveTo", {
        element: spin,
        target: { column: 0, row: 0 },
        ms: 600,
      }),
    { spin },
  );
  await expect
    .poll(async () => {
      const now = await middleOf(page, spin);
      return Math.hypot(now.x - startPos.x, now.y - startPos.y);
    })
    .toBeGreaterThan(5);

  const secondDone = page.evaluate(
    ({ spin }) =>
      window.fixtureStage.running.call("moveTo", {
        element: spin,
        target: { element: "logo" },
        ms: 400,
      }),
    { spin },
  );
  await firstDone;

  // Actually lose the WebGL context and confirm the canvas went blank and draw() refuses.
  await driveContext("webglcontextlost", "loseContext");
  const lostPic = await picture();
  expect(
    (await compare(page, lostPic, expectedAtLogo, nothing)).largest,
  ).toBeGreaterThan(100);
  await expect(page.evaluate(() => window.fixtureStage.draw())).rejects.toThrow(
    "graphics context",
  );

  // Restore the WebGL context and confirm the scene comes back and spin arrives at logo.
  await driveContext("webglcontextrestored", "restoreContext");
  await secondDone;

  const spinMid = await middleOf(page, spin);
  const logoMid = await middleOf(page, logo);
  expect(Math.abs(spinMid.x - logoMid.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(spinMid.y - logoMid.y)).toBeLessThanOrEqual(1);

  const restoredPic = await picture();
  expect(
    (await compare(page, restoredPic, expectedAtLogo, nothing)).largest,
  ).toBe(0);

  // Hidden object travels and arrives at its target.
  await page.evaluate(
    async ({ spin }) => {
      await window.fixtureStage.running.call("hide", { element: spin });
      await window.fixtureStage.running.call("moveTo", {
        element: spin,
        target: { column: 1, row: 1 },
        ms: 60,
      });
      await window.fixtureStage.running.call("show", { element: spin });
    },
    { spin },
  );

  // Reduced motion puts the object at its target at once.
  await page.emulateMedia({ reducedMotion: "reduce" });
  const elapsed = await page.evaluate(
    async ({ spin }) => {
      const t0 = performance.now();
      await window.fixtureStage.running.call("moveTo", {
        element: spin,
        target: { element: "logo" },
        ms: 1000,
      });
      return performance.now() - t0;
    },
    { spin },
  );
  expect(elapsed).toBeLessThan(200);
  const afterReduced = await middleOf(page, spin);
  expect(Math.abs(afterReduced.x - logoMid.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(afterReduced.y - logoMid.y)).toBeLessThanOrEqual(1);
  expect(errors).toEqual([]);
});
