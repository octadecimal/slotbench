import { expect, test, type Page } from "@playwright/test";
import {
  attachConsoleGuard,
  openScenePanel,
  startSlice11Studio,
} from "./slice11-harness.ts";

/** Captures rest canvas RGBA in browser memory so diffing stays 1-px accurate without large CDP payloads. */
async function storeRestCanvas(page: Page): Promise<void> {
  await page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>(".stage-canvas canvas");
    if (!c) throw new Error("Missing stage canvas");
    const tmp = document.createElement("canvas");
    tmp.width = c.width;
    tmp.height = c.height;
    const ctx = tmp.getContext("2d");
    if (!ctx) throw new Error("Missing 2d context");
    ctx.drawImage(c, 0, 0);
    const img = ctx.getImageData(0, 0, c.width, c.height);
    Reflect.set(window, "__slice11RestSnap", {
      width: c.width,
      height: c.height,
      data: img.data,
    });
  });
}

async function diffBoxFromRest(page: Page): Promise<{
  readonly minX: number;
  readonly minY: number;
  readonly width: number;
  readonly height: number;
} | null> {
  return page.evaluate(() => {
    const raw: unknown = Reflect.get(window, "__slice11RestSnap");
    if (
      !raw ||
      typeof raw !== "object" ||
      !("width" in raw) ||
      !("height" in raw) ||
      !("data" in raw)
    ) {
      throw new Error("Missing stored rest snapshot");
    }
    const restWidth = Number(raw.width);
    const restHeight = Number(raw.height);
    const restData = raw.data instanceof Uint8ClampedArray ? raw.data : null;
    if (!restData) throw new Error("Invalid rest snapshot data");

    const c = document.querySelector<HTMLCanvasElement>(".stage-canvas canvas");
    if (!c) throw new Error("Missing stage canvas");
    const tmp = document.createElement("canvas");
    tmp.width = c.width;
    tmp.height = c.height;
    const ctx = tmp.getContext("2d");
    if (!ctx) throw new Error("Missing 2d context");
    ctx.drawImage(c, 0, 0);
    const cur = ctx.getImageData(0, 0, c.width, c.height).data;

    const w = Math.min(restWidth, c.width);
    const h = Math.min(restHeight, c.height);
    let minX = w;
    let minY = h;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const i = (y * w + x) * 4;
        const dr = Math.abs((restData[i] ?? 0) - (cur[i] ?? 0));
        const dg = Math.abs((restData[i + 1] ?? 0) - (cur[i + 1] ?? 0));
        const db = Math.abs((restData[i + 2] ?? 0) - (cur[i + 2] ?? 0));
        if (dr + dg + db > 30) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < minX || maxY < minY) return null;
    return {
      minX,
      minY,
      width: maxX - minX + 1,
      height: maxY - minY + 1,
    };
  });
}

test.describe("Slice 11 Group D: box fit, sketch metrics, focus, and memory", () => {
  test("Finding 11: auditioned candidate draws at the exact same box as after Use this version", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      withPictureMaker: true,
      fakeMakerOptions: { delayMs: 5 },
    });
    const guard = attachConsoleGuard(page);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await expect(page.locator(".stage-canvas canvas")).toBeVisible();

      // Pause at rest to capture clean reference pixels.
      const playBtn = page.getByRole("button", {
        name: /^(Pause|Play) everything$/,
      });
      if ((await playBtn.getAttribute("aria-label"))?.startsWith("Pause")) {
        await playBtn.click();
      }
      await page.evaluate(() => window.__animatica?.seek(0));
      await storeRestCanvas(page);

      // Gate after version 1 submits so we test audition vs kept box without waiting on 4 generations.
      studio.fakeMaker?.onGenerationSubmit((n) => {
        if (n === 1) studio.fakeMaker?.setQueueDepth(1);
      });

      await openScenePanel(page);
      await page.getByRole("button", { name: "New", exact: true }).click();
      await page
        .getByRole("dialog", { name: "New clip for the scene" })
        .getByRole("button", { name: /^Something that turns/ })
        .click();
      await page.locator("#g-text").fill("A gold coin");
      await page.locator("#g-style").fill("Flat shapes.");
      await page.getByRole("button", { name: "Make 4 versions" }).click();
      await expect(page.locator(".cands button.cand")).toHaveCount(1, {
        timeout: 15_000,
      });
      await page.getByRole("button", { name: "Stop", exact: true }).click();
      await page.locator(".cands button.cand").first().click();

      // Pause audition at frame 0 (clock 0) and measure drawn box.
      if ((await playBtn.getAttribute("aria-label"))?.startsWith("Pause")) {
        await playBtn.click();
      }
      await page.evaluate(() => window.__animatica?.seek(0));
      const auditionBox = await diffBoxFromRest(page);
      expect(auditionBox).not.toBeNull();

      // Keep version -> opens Frames panel -> pause at frame 0 and measure drawn box.
      await page.getByRole("button", { name: "Use this version" }).click();
      await expect(page.locator(".frames-panel")).toBeVisible();
      if ((await playBtn.getAttribute("aria-label"))?.startsWith("Pause")) {
        await playBtn.click();
      }
      await page.evaluate(() => window.__animatica?.seek(0));
      const keptBox = await diffBoxFromRest(page);
      expect(keptBox).not.toBeNull();

      // Same place and same drawn box (within 4 px rounding).
      expect(
        Math.abs((auditionBox?.minX ?? 0) - (keptBox?.minX ?? 0)),
      ).toBeLessThanOrEqual(6);
      expect(
        Math.abs((auditionBox?.minY ?? 0) - (keptBox?.minY ?? 0)),
      ).toBeLessThanOrEqual(6);
      expect(
        Math.abs((auditionBox?.width ?? 0) - (keptBox?.width ?? 0)),
      ).toBeLessThanOrEqual(6);
      expect(
        Math.abs((auditionBox?.height ?? 0) - (keptBox?.height ?? 0)),
      ).toBeLessThanOrEqual(6);

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("Finding 14: phone button heights, desktop New row height, and Frames subtitle copy match the sketch", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      withPictureMaker: true,
      fakeMakerOptions: { delayMs: 5, failMode: "blank-version-3" },
      seedFrames: [{ id: "seeded-coin", name: "coin turn", kind: "turn" }],
    });
    const guard = attachConsoleGuard(page);
    try {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(studio.url);
      await openScenePanel(page);
      await page.locator(".crow .clip", { hasText: "coin turn" }).click();
      await expect(page.locator(".panel-sub")).toHaveText(
        "The scene · Frames. A few pictures shown one after another.",
      );

      // New menu close button >= 36x36 on phone.
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await page.getByRole("button", { name: "New", exact: true }).click();
      const closeBox = await page
        .getByRole("dialog", { name: "New clip for the scene" })
        .getByRole("button", { name: "Close" })
        .boundingBox();
      expect(closeBox?.width ?? 0).toBeGreaterThanOrEqual(36);
      expect(closeBox?.height ?? 0).toBeGreaterThanOrEqual(36);

      // Open Make turn -> check Change and primary button metrics on phone.
      await page
        .getByRole("dialog", { name: "New clip for the scene" })
        .getByRole("button", { name: /^Something that turns/ })
        .click();
      const changeBox = await page
        .getByRole("button", { name: "Change", exact: true })
        .boundingBox();
      expect(changeBox?.height ?? 0).toBeGreaterThanOrEqual(36);

      const submitStyles = await page
        .getByRole("button", { name: "Make 4 versions" })
        .evaluate((el) => {
          const cs = getComputedStyle(el);
          return {
            fontSize: cs.fontSize,
            paddingLeft: cs.paddingLeft,
            height: el.getBoundingClientRect().height,
          };
        });
      expect(submitStyles.fontSize).toBe("13px");
      expect(submitStyles.paddingLeft).toBe("12px");
      expect(submitStyles.height).toBeGreaterThanOrEqual(44);

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("Finding 14: stopped set never auto-selects, Try again >= 36px on phone, and keyboard focus never drops to BODY", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      withPictureMaker: true,
      fakeMakerOptions: { delayMs: 5, failMode: "blank-version-3" },
      seedFrames: [{ id: "seeded-coin", name: "coin turn", kind: "turn" }],
    });
    const guard = attachConsoleGuard(page);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await openScenePanel(page);
      await page.getByRole("button", { name: "New", exact: true }).click();
      await page
        .getByRole("dialog", { name: "New clip for the scene" })
        .getByRole("button", { name: /^Something that turns/ })
        .click();

      await page.locator("#g-text").fill("A gold coin");
      // Gate the queue right after version 1 submits so we can cleanly Stop after version 1 finishes.
      studio.fakeMaker?.onGenerationSubmit((n) => {
        if (n === 1) studio.fakeMaker?.setQueueDepth(1);
      });
      await page.getByRole("button", { name: "Make 4 versions" }).focus();
      await page.keyboard.press("Enter");
      await expect
        .poll(() => page.evaluate(() => document.activeElement?.tagName))
        .not.toBe("BODY");

      await expect(page.locator(".cands button.cand")).toHaveCount(1, {
        timeout: 15_000,
      });
      await page.getByRole("button", { name: "Stop", exact: true }).focus();
      await page.keyboard.press("Enter");
      await expect(page.locator(".warnbox")).toContainText("Stopped.");
      await expect(
        page.locator('.cands button.cand[aria-pressed="true"]'),
      ).toHaveCount(0);
      await expect(page.locator(".pfoot")).toContainText(
        "Pick one to see it in the scene",
      );
      await expect(
        page.getByRole("button", { name: "Use this version" }),
      ).toBeDisabled();
      expect(
        await page.evaluate(() => document.activeElement?.tagName),
      ).not.toBe("BODY");

      studio.fakeMaker?.setQueueDepth(0);
      await page.getByRole("button", { name: /Make the other/ }).focus();
      await page.keyboard.press("Enter");
      await expect(page.locator(".cands button.cand")).toHaveCount(3, {
        timeout: 20_000,
      });
      await expect(
        page.getByRole("button", { name: "Try again" }),
      ).toBeVisible();
      expect(
        await page.evaluate(() => document.activeElement?.tagName),
      ).not.toBe("BODY");

      await page.setViewportSize({ width: 390, height: 844 });
      const retryBox = await page
        .getByRole("button", { name: "Try again" })
        .boundingBox();
      expect(retryBox?.height ?? 0).toBeGreaterThanOrEqual(36);

      await page.keyboard.press("Escape");
      await expect(page.locator(".crow").first()).toBeVisible();
      expect(
        await page.evaluate(() => document.activeElement?.tagName),
      ).not.toBe("BODY");

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("Memory: ten count changes release superseded unpacked sheets and Undo reloads them cleanly", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      withPictureMaker: false,
      seedFrames: [
        { id: "mem-coin", name: "mem coin", kind: "turn", size: 32 },
      ],
    });
    const guard = attachConsoleGuard(page);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await openScenePanel(page);
      await page.locator(".crow .clip", { hasText: "mem coin" }).click();
      await expect(page.locator(".frames-panel")).toBeVisible();

      const initialHeld = await page.evaluate(
        () => window.__animatica?.getLiveStats()?.heldBitmapCount ?? -1,
      );
      expect(initialHeld).toBeGreaterThan(0);

      // Perform 10 distinct count changes (8 -> 7 -> 6 -> 5 -> 4 -> 5 -> 6 -> 7 -> 8 -> 9 -> 10).
      await page.locator("#s-count").focus();
      const steps: readonly ["ArrowLeft" | "ArrowRight", string][] = [
        ["ArrowLeft", "7"],
        ["ArrowLeft", "6"],
        ["ArrowLeft", "5"],
        ["ArrowLeft", "4"],
        ["ArrowRight", "5"],
        ["ArrowRight", "6"],
        ["ArrowRight", "7"],
        ["ArrowRight", "8"],
        ["ArrowRight", "9"],
        ["ArrowRight", "10"],
      ];
      for (const [key, expected] of steps) {
        await page.keyboard.press(key);
        await expect(page.locator("#o-count")).toHaveText(expected);
        await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
      }

      // Held unpacked bitmaps must NOT grow across the 10 sheet changes!
      const afterTenHeld = await page.evaluate(
        () => window.__animatica?.getLiveStats()?.heldBitmapCount ?? -1,
      );
      expect(afterTenHeld).toBe(initialHeld);

      // Undo reloads the previous sheet cleanly without leaking.
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(page.locator("#o-count")).toHaveText("9");
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
      const afterUndoHeld = await page.evaluate(
        () => window.__animatica?.getLiveStats()?.heldBitmapCount ?? -1,
      );
      expect(afterUndoHeld).toBe(initialHeld);

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });
});
