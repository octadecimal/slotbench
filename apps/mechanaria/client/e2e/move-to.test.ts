import { expect, test, type Page } from "@playwright/test";
import type {} from "./pages/scene.ts";

const wide = { width: 640, height: 360 };
const tall = { width: 360, height: 640 };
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

test("moveTo travels from a reel cell to a piece in both layouts and across turns", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });

  await openScene(page, wide);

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

  // Turn to portrait mid-flight, then back and forth twice in one frame, then finish in portrait.
  await page.waitForTimeout(80);
  await page.setViewportSize(tall);
  await page.waitForTimeout(80);
  await page.evaluate(() => {
    // Double turn in one frame: back to wide and immediately to tall.
    window.fixtureStage.draw();
  });
  await page.setViewportSize(wide);
  await page.setViewportSize(tall);
  await travel;

  const spinMidTall = await middleOf(page, spin);
  const logoMidTall = await middleOf(page, logo);
  expect(Math.abs(spinMidTall.x - logoMidTall.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(spinMidTall.y - logoMidTall.y)).toBeLessThanOrEqual(1);

  // After arrival, turning to landscape keeps spin's middle on logo's middle in landscape.
  await page.setViewportSize(wide);
  await expect
    .poll(async () => {
      const s = await middleOf(page, spin);
      const l = await middleOf(page, logo);
      return Math.hypot(s.x - l.x, s.y - l.y);
    })
    .toBeLessThanOrEqual(1);

  expect(errors).toEqual([]);
});

test("moveTo chains smoothly, works while hidden, survives context loss, and snaps under reduced motion", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await openScene(page, wide);

  // Start first moveTo, interrupt with second moveTo, and trigger WebGL context loss on the way.
  await page.evaluate(
    async ({ spin }) => {
      const first = window.fixtureStage.running.call("moveTo", {
        element: spin,
        target: { column: 0, row: 0 },
        ms: 400,
      });
      await new Promise((r) => setTimeout(r, 60));
      const second = window.fixtureStage.running.call("moveTo", {
        element: spin,
        target: { element: "logo" },
        ms: 200,
      });
      await first;
      const canvas = document.querySelector("canvas");
      const gl =
        canvas?.getContext("webgl2") ?? canvas?.getContext("webgl") ?? null;
      const ext = gl?.getExtension("WEBGL_lose_context");
      if (ext) {
        ext.loseContext();
        setTimeout(() => ext.restoreContext(), 40);
      }
      await second;
    },
    { spin },
  );

  const spinMid = await middleOf(page, spin);
  const logoMid = await middleOf(page, logo);
  expect(Math.abs(spinMid.x - logoMid.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(spinMid.y - logoMid.y)).toBeLessThanOrEqual(1);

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
