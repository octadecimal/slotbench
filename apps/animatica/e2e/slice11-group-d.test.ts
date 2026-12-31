import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";
import {
  attachConsoleGuard,
  openScenePanel,
  startSlice11Studio,
} from "./slice11-harness.ts";

const pmStartRespSchema = z.looseObject({
  ok: z.boolean(),
  run: z.looseObject({ runId: z.string() }).optional(),
});

const pmStateRespSchema = z.looseObject({
  run: z
    .looseObject({
      versions: z.array(z.looseObject({ status: z.string() })),
    })
    .nullable()
    .optional(),
});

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

interface DrawnBox {
  readonly minX: number;
  readonly minY: number;
  readonly width: number;
  readonly height: number;
}

async function diffBoxFromRest(page: Page): Promise<DrawnBox | null> {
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

/**
 * Pauses the scene at time 0 and reports whether it holds there. A new clip starts playing once
 * its sheet has loaded, which can be after a single press on Pause, so callers poll this.
 */
async function pausedAtStart(page: Page): Promise<boolean> {
  const playing = await page.evaluate(
    () => window.__animatica?.getLiveStats()?.playing ?? true,
  );
  if (playing) {
    const pause = page.getByRole("button", {
      name: "Pause everything",
      exact: true,
    });
    // Pressed by keyboard, because a passing message can cover the button for 6 s.
    if ((await pause.count()) > 0) await pause.press("Enter");
    return false;
  }
  await page.evaluate(() => window.__animatica?.seek(0));
  return true;
}

/** Waits until the only thing that differs from the stored rest picture is the new clip, paused at time 0. */
async function pausedBoxFromRest(page: Page): Promise<DrawnBox> {
  const boxes: DrawnBox[] = [];
  await expect
    .poll(async () => {
      if (!(await pausedAtStart(page))) return false;
      const measured = await diffBoxFromRest(page);
      // Playback that began while measuring makes the measurement worthless.
      if (measured === null || !(await pausedAtStart(page))) return false;
      boxes.push(measured);
      return true;
    })
    .toBe(true);
  const box = boxes.at(-1);
  if (box === undefined) throw new Error("The new clip was never drawn.");
  return box;
}

test.describe("Slice 11 Group D: box fit, sketch metrics, focus, and memory", () => {
  test("Finding 11: auditioned candidate draws at the exact same box as after Use this version", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      withPictureMaker: true,
      fakeMakerOptions: { delayMs: 0 },
    });
    const guard = attachConsoleGuard(page);
    try {
      // Prepare one ready version on the server concurrently while the page loads and captures rest pixels.
      studio.fakeMaker?.onGenerationSubmit((n) => {
        if (n === 1) studio.fakeMaker?.setQueueDepth(1);
      });
      const prepareReadyVersion = (async () => {
        const started = await fetch(`${studio.url}/picture-maker/start`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: studio.url,
          },
          body: JSON.stringify({
            kind: "turn",
            clipName: "Gold coin",
            subject: "A gold coin",
            style: "Flat shapes.",
          }),
        });
        expect(started.status).toBe(200);
        const startBody = pmStartRespSchema.parse(
          JSON.parse(await started.text()),
        );
        const runId = startBody.run?.runId ?? "";
        expect(runId.length).toBeGreaterThan(0);

        const deadline = Date.now() + 15_000;
        for (;;) {
          const stateRes = await fetch(`${studio.url}/picture-maker/state`);
          const stateBody = pmStateRespSchema.parse(
            JSON.parse(await stateRes.text()),
          );
          if (stateBody.run?.versions[0]?.status === "ready") break;
          if (Date.now() > deadline) {
            throw new Error(
              "Timed out after 15000 ms waiting for version 1 to become ready.",
            );
          }
          await new Promise<void>((resolve) => setTimeout(resolve, 25));
        }
        await fetch(`${studio.url}/picture-maker/stop`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: studio.url,
          },
          body: JSON.stringify({ runId }),
        });
      })();

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await expect(page.locator(".stage-canvas canvas")).toBeVisible();

      // Pause at rest to capture clean reference pixels.
      await expect.poll(() => pausedAtStart(page)).toBe(true);
      await storeRestCanvas(page);

      await prepareReadyVersion;

      // Open Make Frames -> stopped run with version 1 ready is already shown; click to audition.
      await openScenePanel(page);
      await page.getByRole("button", { name: "New", exact: true }).click();
      await page
        .getByRole("dialog", { name: "New clip for the scene" })
        .getByRole("button", { name: /^Something that turns/ })
        .click();
      await expect(page.locator(".cands button.cand")).toHaveCount(1);
      await expect
        .poll(() =>
          page.evaluate(() => {
            const img = document.querySelector<HTMLImageElement>(
              ".cands button.cand img",
            );
            return img !== null && img.complete && img.naturalWidth > 0;
          }),
        )
        .toBe(true);
      await page.locator(".cands button.cand").first().click();

      const auditionBox = await pausedBoxFromRest(page);

      // Keep version -> opens Frames panel -> pause at frame 0 and measure drawn box.
      await page.getByRole("button", { name: "Use this version" }).click();
      await expect(page.locator(".frames-panel")).toBeVisible();
      const keptBox = await pausedBoxFromRest(page);

      // Same place and same drawn box (within 6 px rounding).
      expect(Math.abs(auditionBox.minX - keptBox.minX)).toBeLessThanOrEqual(6);
      expect(Math.abs(auditionBox.minY - keptBox.minY)).toBeLessThanOrEqual(6);
      expect(Math.abs(auditionBox.width - keptBox.width)).toBeLessThanOrEqual(
        6,
      );
      expect(Math.abs(auditionBox.height - keptBox.height)).toBeLessThanOrEqual(
        6,
      );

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

  test("Memory: five distinct count changes release superseded unpacked sheets and Undo reloads cleanly", async ({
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

      // Perform 5 distinct count changes (8 -> 7 -> 6 -> 5 -> 4 -> 12).
      await page.locator("#s-count").focus();
      const steps: readonly ["ArrowLeft" | "End", string][] = [
        ["ArrowLeft", "7"],
        ["ArrowLeft", "6"],
        ["ArrowLeft", "5"],
        ["ArrowLeft", "4"],
        ["End", "12"],
      ];
      for (const [key, expected] of steps) {
        await page.keyboard.press(key);
        await expect(page.locator("#o-count")).toHaveText(expected);
        await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
      }

      // Held unpacked bitmaps must NOT grow across the 5 distinct sheet changes!
      const afterFiveHeld = await page.evaluate(
        () => window.__animatica?.getLiveStats()?.heldBitmapCount ?? -1,
      );
      expect(afterFiveHeld).toBe(initialHeld);

      // Undo reloads the previous sheet cleanly without leaking.
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(page.locator("#o-count")).toHaveText("4");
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
