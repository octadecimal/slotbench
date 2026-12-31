import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";
import {
  attachConsoleGuard,
  openScenePanel,
  startSlice11Studio,
} from "./slice11-harness.ts";

const sceneStoreSnapshotSchema = z.looseObject({
  scene: z
    .looseObject({
      animation: z
        .looseObject({
          pictures: z.array(z.string()).optional(),
        })
        .optional(),
    })
    .optional(),
  motion: z
    .looseObject({
      clips: z.array(
        z.looseObject({
          id: z.string(),
          kind: z.string(),
          sheet: z.string().optional(),
          count: z.number().optional(),
          fps: z.number().optional(),
          length: z.number().nullable().optional(),
          recipe: z
            .looseObject({
              kind: z.string(),
              sprite: z
                .looseObject({
                  kind: z.string(),
                  sheet: z.string().optional(),
                  fps: z.number().optional(),
                })
                .optional(),
            })
            .optional(),
        }),
      ),
    })
    .optional(),
  pictureFiles: z.record(
    z.string(),
    z.looseObject({
      file: z.string(),
      bytes: z.number(),
      width: z.number().optional(),
      height: z.number().optional(),
    }),
  ),
  framesRecords: z
    .record(
      z.string(),
      z.looseObject({
        source: z.looseObject({ file: z.string() }),
        size: z.number().optional(),
      }),
    )
    .optional(),
});

async function fetchSceneStore(page: Page) {
  const text = await page.evaluate(async () => {
    const res = await fetch("/scene-store");
    return res.text();
  });
  return sceneStoreSnapshotSchema.parse(JSON.parse(text));
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function installRebuildHoldGate(page: Page) {
  const gate: {
    release: (() => void) | null;
    hold: boolean;
    arrived: (() => void) | null;
  } = { release: null, hold: false, arrived: null };
  await page.route("**/scene-store/frames/rebuild", async (route) => {
    if (!gate.hold) {
      await route.continue();
      return;
    }
    gate.hold = false;
    const response = await route.fetch();
    const body = await response.body();
    const status = response.status();
    const headers = response.headers();
    await new Promise<void>((resolve) => {
      gate.release = resolve;
      const notify = gate.arrived;
      gate.arrived = null;
      notify?.();
    });
    await route.fulfill({ status, headers, body });
  });
  return {
    armHold(timeoutMs = 15_000): Promise<void> {
      return new Promise((resolve, reject) => {
        gate.hold = true;
        const timer = setTimeout(() => {
          gate.hold = false;
          gate.arrived = null;
          reject(
            new Error(
              `Timed out after ${timeoutMs.toString()} ms waiting for /scene-store/frames/rebuild to reach the hold gate.`,
            ),
          );
        }, timeoutMs);
        gate.arrived = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    },
    releaseHeld(): void {
      const fn = gate.release;
      gate.release = null;
      fn?.();
    },
  };
}

async function installRouteQueueGate(
  page: Page,
  urlPattern: string,
  options: { readonly method?: string; readonly label: string },
) {
  const heldReleases: (() => void)[] = [];
  const arrivalWaiters: (() => void)[] = [];
  let active = true;

  await page.route(urlPattern, async (route) => {
    if (
      !active ||
      (options.method !== undefined &&
        route.request().method() !== options.method)
    ) {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    const body = await response.body();
    const status = response.status();
    const headers = response.headers();
    await new Promise<void>((resolve) => {
      heldReleases.push(resolve);
      arrivalWaiters.shift()?.();
    });
    await route.fulfill({ status, headers, body });
  });

  return {
    setActive(next: boolean): void {
      active = next;
    },
    clear(): void {
      heldReleases.length = 0;
    },
    release(index = 0): void {
      heldReleases[index]?.();
    },
    waitForHeld(target: number, timeoutMs = 15_000): Promise<void> {
      if (heldReleases.length >= target) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(
            new Error(
              `Timed out after ${timeoutMs.toString()} ms waiting for ${target.toString()} held ${options.label} request(s); only ${heldReleases.length.toString()} arrived.`,
            ),
          );
        }, timeoutMs);
        const check = () => {
          if (heldReleases.length >= target) {
            clearTimeout(timer);
            resolve();
          } else {
            arrivalWaiters.push(check);
          }
        };
        arrivalWaiters.push(check);
      });
    },
  };
}

test.describe("Slice 11: Frames panel, sliders, phone memory, and Used by", () => {
  test("a saved non-looping burst still plays, can be edited, removed and restored", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      withPictureMaker: false,
      seedFrames: [{ id: "saved-burst", name: "honey splash", kind: "burst" }],
    });
    const guard = attachConsoleGuard(page);
    try {
      await page.clock.install();
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await page
        .getByRole("navigation", { name: "Scene elements" })
        .getByRole("button", { name: /^The scene/ })
        .press("Enter");
      const clip = page.locator(".crow .clip", { hasText: "honey splash" });
      await clip.press("Enter");
      await expect(page.locator(".frs-cell").first()).toBeVisible();
      const activePicture = page.locator(".frs > div.on");
      await page.evaluate(() => window.__animatica?.seek(80));
      await page.clock.runFor(16);
      const earlyPicture = await activePicture.getAttribute("aria-label");
      await page.evaluate(() => window.__animatica?.seek(240));
      await page.clock.runFor(16);
      await expect(activePicture).not.toHaveAttribute(
        "aria-label",
        earlyPicture ?? "",
      );

      await page.locator("#s-fps").press("End");
      await expect(page.locator("#o-fps")).toHaveText("30 a second");
      await page.locator("#s-px").press("Home");
      await expect(page.locator("#o-px")).toHaveText("32 px");
      const savedBurst = async () => {
        const snapshot = await fetchSceneStore(page);
        const frames = snapshot.motion?.clips.find(
          ({ id }) => id === "saved-burst",
        );
        return {
          fps: frames?.fps,
          count: frames?.count,
          size: frames?.sheet
            ? snapshot.framesRecords?.[frames.sheet]?.size
            : undefined,
        };
      };
      await expect.poll(savedBurst).toMatchObject({ fps: 30, size: 32 });
      await page.locator("#s-count").press("Home");
      await expect(page.locator("#o-count")).toHaveText("4");
      await expect.poll(savedBurst).toMatchObject({ count: 4, size: 32 });
      const saved = page.locator(".top-bar .saved");
      await expect(saved).toHaveText("Saved");
      await page
        .getByRole("button", { name: "Back", exact: true })
        .press("Enter");
      await page
        .getByRole("button", { name: "More for honey splash" })
        .press("Enter");
      await page.getByRole("menuitem", { name: "Remove" }).press("Enter");
      await expect(clip).toHaveCount(0);
      await page
        .locator(".top-bar")
        .getByRole("button", { name: "Undo", exact: true })
        .press("Enter");
      await clip.press("Enter");
      await expect(page.locator(".frs-cell")).toHaveCount(4);
      await expect(saved).toHaveText("Saved");
      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    test(`keeps the coin thumbnail square at ${width.toString()} px`, async ({
      page,
    }) => {
      const studio = await startSlice11Studio({
        game: "sample",
        withPictureMaker: false,
        seedFrames: [{ id: "seeded-coin", name: "coin turn", kind: "turn" }],
      });
      const guard = attachConsoleGuard(page);
      try {
        await page.setViewportSize({ width, height });
        await page.goto(studio.url);
        await openScenePanel(page);
        await page.locator(".crow .clip", { hasText: "coin turn" }).click();
        const cell = await page.locator(".frs-cell").first().boundingBox();
        expect(cell, "the strip shows a measurable coin cell").not.toBeNull();
        if (!cell) throw new Error("Coin thumbnail is missing");
        expect(
          Math.abs(cell.width - cell.height),
          `coin cell is ${cell.width.toString()} × ${cell.height.toString()} px`,
        ).toBeLessThanOrEqual(0.5);
        guard.assertClean();
      } finally {
        await studio.close();
      }
    });
  }

  test("shows exact phone memory (W×H×4), active strip highlight, and Speed slider up to 30 a second", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      withPictureMaker: false,
      seedFrames: [{ id: "seeded-coin", name: "coin turn", kind: "turn" }],
    });
    const guard = attachConsoleGuard(page);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await openScenePanel(page);
      await page.locator(".crow .clip", { hasText: "coin turn" }).click();

      await expect(page.locator(".frames-panel")).toBeVisible();
      await expect(page.locator("#o-count")).toHaveText("8");
      await expect(page.locator("#o-fps")).toHaveText("16 a second");
      await expect(page.locator("#o-px")).toHaveText("64 px");
      await expect(page.locator(".frames-strip .frs > div")).toHaveCount(8);
      await expect(page.locator(".frames-strip .frs > div.on")).toHaveCount(1);

      const initialStore = await fetchSceneStore(page);
      const initialSheetId =
        initialStore.motion?.clips.find((c) => c.id === "seeded-coin")?.sheet ??
        "";
      const initialPicInfo = initialStore.pictureFiles[initialSheetId];
      expect(initialPicInfo?.width).toBeGreaterThan(0);
      expect(initialPicInfo?.height).toBeGreaterThan(0);
      const expectedMemBytes =
        (initialPicInfo?.width ?? 0) * (initialPicInfo?.height ?? 0) * 4;
      const expectedMemKb = expectedMemBytes / 1000;
      const expectedMemText =
        expectedMemKb < 95
          ? `${Math.round(expectedMemKb).toString()} KB`
          : `${(expectedMemKb / 1000).toFixed(1)} MB`;
      await expect(
        page.locator(".frames-panel .kv", { hasText: "In a phone’s memory" }),
      ).toContainText(expectedMemText);

      const fpsSlider = page.locator("#s-fps");
      await fpsSlider.focus();
      await page.keyboard.press("End");
      await expect(page.locator("#o-fps")).toHaveText("30 a second");
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("Pictures slider drag holds KB still during drag, updates on release, and undoes in 1 step", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      withPictureMaker: false,
      seedFrames: [{ id: "seeded-coin", name: "coin turn", kind: "turn" }],
    });
    const guard = attachConsoleGuard(page);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await openScenePanel(page);
      await page.locator(".crow .clip", { hasText: "coin turn" }).click();
      await expect(page.locator(".frames-panel")).toBeVisible();

      const initialKb = await page
        .locator(".details .panel-head .chip")
        .textContent();

      const countSlider = page.locator("#s-count");
      const box = await countSlider.boundingBox();
      if (!box) throw new Error("Missing Pictures slider box");
      await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.15, box.y + box.height / 2, {
        steps: 4,
      });
      await expect(page.locator("#o-count")).not.toHaveText("8");
      expect(
        await page.locator(".details .panel-head .chip").textContent(),
      ).toBe(initialKb);
      await page.mouse.up();

      const afterDragCount = Number(
        (await page.locator("#o-count").textContent())?.trim(),
      );
      expect(afterDragCount).toBeLessThan(8);
      await expect(page.locator(".frames-strip .frs > div")).toHaveCount(
        afterDragCount,
      );
      await expect(page.locator(".details .panel-head .chip")).not.toHaveText(
        initialKb ?? "",
      );
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");

      // Undo restores count 8 and original sheet in ONE step!
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(page.locator("#o-count")).toHaveText("8");
      await expect(page.locator(".details .panel-head .chip")).toHaveText(
        initialKb ?? "",
      );
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("keyboard Pictures round-trip re-resolves active sheet on disk, drops superseded sheet from live pictures, and lowers total bytes", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      withPictureMaker: false,
      seedFrames: [{ id: "seeded-coin", name: "coin turn", kind: "turn" }],
    });
    const guard = attachConsoleGuard(page);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await openScenePanel(page);
      await page.locator(".crow .clip", { hasText: "coin turn" }).click();
      await expect(page.locator(".frames-panel")).toBeVisible();

      const initialStore = await fetchSceneStore(page);
      const initialSheetId =
        initialStore.motion?.clips.find((c) => c.id === "seeded-coin")?.sheet ??
        "";
      const initialFile = initialStore.pictureFiles[initialSheetId]?.file ?? "";
      const initialBytes =
        initialStore.pictureFiles[initialSheetId]?.bytes ?? 0;
      const initialWebpBytes = await readFile(
        join(studio.gameFolder, "assets", initialFile),
      );
      const liveBytesOf = (s: Awaited<ReturnType<typeof fetchSceneStore>>) =>
        (s.scene?.animation?.pictures ?? []).reduce(
          (sum, id) => sum + (s.pictureFiles[id]?.bytes ?? 0),
          0,
        );
      const initialLiveBytes = liveBytesOf(initialStore);

      const countSlider = page.locator("#s-count");
      await countSlider.focus();
      await page.keyboard.press("ArrowLeft");
      await expect(page.locator("#o-count")).toHaveText("7");
      await expect(page.locator(".frames-strip .frs > div")).toHaveCount(7);
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");

      // Re-resolve active sheet ID on disk: superseded sheet is no longer in live scene.animation.pictures,
      // and total live animation bytes fell!
      const shrunkStore = await fetchSceneStore(page);
      const shrunkSheetId =
        shrunkStore.motion?.clips.find((c) => c.id === "seeded-coin")?.sheet ??
        "";
      expect(shrunkSheetId).not.toBe(initialSheetId);
      const shrunkPics = shrunkStore.scene?.animation?.pictures ?? [];
      expect(shrunkPics).toContain(shrunkSheetId);
      expect(shrunkPics).not.toContain(initialSheetId);
      expect(shrunkStore.pictureFiles[shrunkSheetId]?.bytes ?? 0).toBeLessThan(
        initialBytes,
      );
      expect(liveBytesOf(shrunkStore)).toBeLessThan(initialLiveBytes);

      // Step back up to 8 -> re-resolved active sheet ID and file match initial WebP byte-for-byte!
      await page.keyboard.press("ArrowRight");
      await expect(page.locator("#o-count")).toHaveText("8");
      await expect(page.locator(".frames-strip .frs > div")).toHaveCount(8);
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");

      const restoredStore = await fetchSceneStore(page);
      const restoredSheetId =
        restoredStore.motion?.clips.find((c) => c.id === "seeded-coin")
          ?.sheet ?? "";
      const restoredFile =
        restoredStore.pictureFiles[restoredSheetId]?.file ?? "";
      expect(restoredSheetId).toBe(initialSheetId);
      expect(restoredStore.scene?.animation?.pictures ?? []).not.toContain(
        shrunkSheetId,
      );
      const restoredWebpBytes = await readFile(
        join(studio.gameFolder, "assets", restoredFile),
      );
      expect(restoredWebpBytes.equals(initialWebpBytes)).toBe(true);

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("recordless frames clip (sample coin-spin) disables Pictures & Size with a reason while Speed saves to disk", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      withPictureMaker: false,
    });
    const guard = attachConsoleGuard(page);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await openScenePanel(page);

      await page.locator(".crow .clip", { hasText: "coin spin" }).click();
      await expect(page.locator(".frames-panel")).toBeVisible();
      await expect(page.locator("#s-count")).toBeDisabled();
      await expect(page.locator("#s-px")).toBeDisabled();
      await expect(page.locator(".frames-panel")).toContainText(
        "No source picture is saved for this clip",
      );

      await expect(page.locator("#s-fps")).toBeEnabled();
      await page.locator("#s-fps").focus();
      await page.keyboard.press("End");
      await expect(page.locator("#o-fps")).toHaveText("30 a second");
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");

      const savedStore = await fetchSceneStore(page);
      const savedCoin = savedStore.motion?.clips.find(
        (c) => c.id === "coin-spin",
      );
      // Rule 2: 8 pictures at Speed 30 -> length 267 ms -> canonical fps = 8000 / 267 = 29.962547.
      expect(savedCoin?.length).toBe(267);
      expect(savedCoin?.fps).toBe(29.962547);

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("seeded sheet used by two effects lists both in Used by and propagates Speed changes to both", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      withPictureMaker: false,
      seedFrames: [{ id: "seeded-coin", name: "coin turn", kind: "turn" }],
      seedEffects: [
        { id: "fx-coins-1", name: "coins", framesClipId: "seeded-coin" },
        { id: "fx-coins-2", name: "coins 2", framesClipId: "seeded-coin" },
      ],
    });
    const guard = attachConsoleGuard(page);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await openScenePanel(page);
      await page.locator(".crow .clip", { hasText: "coin turn" }).click();
      await expect(page.locator(".frames-panel")).toBeVisible();

      await expect(page.locator(".frames-panel")).toContainText(
        "A change here shows in both. The pictures are sent once.",
      );
      await expect(
        page.locator(".frames-panel .clips", { hasText: "coins" }),
      ).toContainText("coins 2");

      await page.locator("#s-fps").focus();
      await page.keyboard.press("End");
      await expect(page.locator("#o-fps")).toHaveText("30 a second");
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");

      const synced = await fetchSceneStore(page);
      const fxFps = (synced.motion?.clips ?? [])
        .filter(
          (c) =>
            c.kind === "effect" &&
            c.recipe?.kind === "particles" &&
            c.recipe.sprite?.kind === "frames",
        )
        .map((c) => c.recipe?.sprite?.fps);
      expect(fxFps).toEqual([29.962547, 29.962547]);

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("removing frames clip used by two effects asks first, keeps sheet while effects play, and Undo restores all after last removal", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      withPictureMaker: false,
      seedFrames: [{ id: "seeded-coin", name: "coin turn", kind: "turn" }],
      seedEffects: [
        { id: "fx-coins-1", name: "coins", framesClipId: "seeded-coin" },
        { id: "fx-coins-2", name: "coins 2", framesClipId: "seeded-coin" },
      ],
    });
    const guard = attachConsoleGuard(page);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await openScenePanel(page);

      const before = await fetchSceneStore(page);
      const sheetId =
        before.motion?.clips.find((c) => c.id === "seeded-coin")?.sheet ?? "";
      const sourceFile = before.framesRecords?.[sheetId]?.source.file ?? "";
      expect(sheetId).toMatch(/^animatica-/);
      expect(sourceFile).toMatch(/^animatica-source-/);

      // Removing "coin turn" asks first and leaves both effects playing with the sheet.
      await page.getByRole("button", { name: "More for coin turn" }).click();
      await page.getByRole("menuitem", { name: "Remove" }).click();
      const alertDialog = page.getByRole("alertdialog");
      await expect(alertDialog).toBeVisible();
      await expect(alertDialog).toContainText("keep playing with them");
      await alertDialog
        .getByRole("button", { name: "Remove", exact: true })
        .click();

      await expect(
        page.locator(".crow .clip", { hasText: "coin turn" }),
      ).toHaveCount(0);
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
      expect(
        await fileExists(
          join(studio.gameFolder, "assets", "images", `${sheetId}.webp`),
        ),
      ).toBe(true);

      // Remove both effects -> Undo restores all three and keeps sheet, record, and source intact.
      for (const fxName of ["coins", "coins 2"]) {
        await page
          .getByRole("button", { name: `More for ${fxName}`, exact: true })
          .click();
        await page.getByRole("menuitem", { name: "Remove" }).click();
      }
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");

      const undoBtn = page
        .locator(".top-bar")
        .getByRole("button", { name: "Undo", exact: true });
      await undoBtn.click();
      await undoBtn.click();
      await undoBtn.click();
      await expect(
        page.locator(".crow .clip", { hasText: "coin turn" }),
      ).toBeVisible();
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
      expect(
        await fileExists(
          join(studio.gameFolder, "assets", "images", `${sheetId}.webp`),
        ),
      ).toBe(true);
      expect(
        await fileExists(
          join(studio.gameFolder, "scene", "art", `${sheetId}.json`),
        ),
      ).toBe(true);
      expect(
        await fileExists(join(studio.gameFolder, "scene", "art", sourceFile)),
      ).toBe(true);

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("Finding 1a: late rebuild never wins over return-to-start or Undo while pending", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      withPictureMaker: false,
      seedFrames: [{ id: "review-turn", name: "review", kind: "turn" }],
    });
    const guard = attachConsoleGuard(page);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await openScenePanel(page);
      await page.locator(".crow .clip", { hasText: "review" }).click();
      await expect(page.locator(".frames-panel")).toBeVisible();
      const gate = await installRebuildHoldGate(page);

      // Start at 8 -> Left (7 held) -> Right (back to 8) -> release 7 -> stays 8 in UI and on disk.
      const held1 = gate.armHold();
      await page.locator("#s-count").focus();
      await page.keyboard.press("ArrowLeft");
      await held1;
      await page.keyboard.press("ArrowRight");
      await expect(page.locator("#o-count")).toHaveText("8");
      gate.releaseHeld();
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
      const snap1a = await fetchSceneStore(page);
      expect(
        snap1a.motion?.clips.find((c) => c.id === "review-turn")?.count,
      ).toBe(8);

      // Commit 7 cleanly, then press Left (6 held) and Undo while 6 is pending -> takes back ONLY 6 (stays at 7!).
      await page.locator("#s-count").focus();
      await page.keyboard.press("ArrowLeft");
      await expect(page.locator("#o-count")).toHaveText("7");
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
      await expect
        .poll(async () => {
          const s = await fetchSceneStore(page);
          return s.motion?.clips.find((c) => c.id === "review-turn")?.count;
        })
        .toBe(7);

      const held2 = gate.armHold();
      await page.locator("#s-count").focus();
      await page.keyboard.press("ArrowLeft");
      await held2;
      await page.getByRole("button", { name: "Undo" }).click();
      await expect(page.locator("#o-count")).toHaveText("7");
      gate.releaseHeld();
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
      const snap1b = await fetchSceneStore(page);
      expect(
        snap1b.motion?.clips.find((c) => c.id === "review-turn")?.count,
      ).toBe(7);

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("Finding 1b: closing panel lets pending rebuild finish silently; removing clip drops late rebuild", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      withPictureMaker: false,
      seedFrames: [{ id: "review-turn", name: "review", kind: "turn" }],
    });
    const guard = attachConsoleGuard(page);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await openScenePanel(page);
      await page.locator(".crow .clip", { hasText: "review" }).click();
      await expect(page.locator(".frames-panel")).toBeVisible();
      const gate = await installRebuildHoldGate(page);

      // Left (7 held) -> Back -> release 7 -> updates silently without reopening panel.
      const held1 = gate.armHold();
      await page.locator("#s-count").focus();
      await page.keyboard.press("ArrowLeft");
      await held1;
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await expect(page.locator(".frames-panel")).toHaveCount(0);
      gate.releaseHeld();
      await expect
        .poll(async () => {
          const s = await fetchSceneStore(page);
          return s.motion?.clips.find((c) => c.id === "review-turn")?.count;
        })
        .toBe(7);
      await expect(page.locator(".frames-panel")).toHaveCount(0);

      // Reopen review (at 7) -> Left (6 held) -> Back -> Remove -> release 6 -> clip stays removed!
      await page.locator(".crow .clip", { hasText: "review" }).click();
      await expect(page.locator("#o-count")).toHaveText("7");
      const held2 = gate.armHold();
      await page.locator("#s-count").focus();
      await page.keyboard.press("ArrowLeft");
      await held2;
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await page.getByRole("button", { name: "More for review" }).click();
      await page.getByRole("menuitem", { name: "Remove" }).click();
      await expect(
        page.locator(".crow .clip", { hasText: "review" }),
      ).toHaveCount(0);
      gate.releaseHeld();
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
      await expect(
        page.locator(".crow .clip", { hasText: "review" }),
      ).toHaveCount(0);
      const snap2 = await fetchSceneStore(page);
      expect(
        snap2.motion?.clips.find((c) => c.id === "review-turn"),
      ).toBeUndefined();

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  for (const way of ["one drag", "two drags", "keys"] as const) {
    test(`Rule 2 (Fault 8): Speed Home to 6/s gives the exact same stored [count, fps, length] across ${way}`, async ({
      page,
    }) => {
      const studio = await startSlice11Studio({
        game: "sample",
        withPictureMaker: false,
        seedFrames: [{ id: "rule2-turn", name: "coin r2", kind: "turn" }],
      });
      const guard = attachConsoleGuard(page);
      try {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(studio.url);
        await openScenePanel(page);
        await page.locator(".crow .clip", { hasText: "coin r2" }).click();
        await expect(page.locator(".frames-panel")).toBeVisible();

        const readTriple = async () => {
          const s = await fetchSceneStore(page);
          const c = s.motion?.clips.find((clip) => clip.id === "rule2-turn");
          return [c?.count, c?.fps, c?.length];
        };

        // Set Speed to 6 with Home -> length = 1333 ms, canonical fps = 6.0015.
        await page.locator("#s-fps").focus();
        await page.keyboard.press("Home");
        await expect(page.locator("#o-fps")).toHaveText("6 a second");
        await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
        const baseline = await readTriple();
        expect(baseline).toEqual([8, 6.0015, 1333]);

        const countSlider = page.locator("#s-count");
        const box = await countSlider.boundingBox();
        if (!box) throw new Error("Missing Pictures slider box");

        // The slider goes from 4 to 12.
        const xForCount = (n: number) =>
          box.x + 9 + ((n - 4) / (12 - 4)) * (box.width - 18);

        if (way === "one drag") {
          // One drag: 8 -> 4 -> 8 without lifting.
          await page.mouse.move(xForCount(8), box.y + box.height / 2);
          await page.mouse.down();
          await page.mouse.move(xForCount(4), box.y + box.height / 2, {
            steps: 4,
          });
          await expect(page.locator("#o-count")).toHaveText("4");
          await page.mouse.move(xForCount(8), box.y + box.height / 2, {
            steps: 4,
          });
          await expect(page.locator("#o-count")).toHaveText("8");
          await page.mouse.up();
          await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
          expect(await readTriple()).toEqual(baseline);
        } else if (way === "two drags") {
          // Two drags: 8 -> 4 (lift & save -> shows 3 a second), then 4 -> 8 (lift & save).
          await page.mouse.move(xForCount(8), box.y + box.height / 2);
          await page.mouse.down();
          await page.mouse.move(xForCount(4), box.y + box.height / 2, {
            steps: 4,
          });
          await page.mouse.up();
          await expect(page.locator("#o-count")).toHaveText("4");
          await expect(page.locator("#o-fps")).toHaveText("3 a second");
          await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
          await expect.poll(async () => (await readTriple())[0]).toBe(4);

          await page.mouse.move(xForCount(4), box.y + box.height / 2);
          await page.mouse.down();
          await page.mouse.move(xForCount(8), box.y + box.height / 2, {
            steps: 4,
          });
          await page.mouse.up();
          await expect(page.locator("#o-count")).toHaveText("8");
          await expect(page.locator("#o-fps")).toHaveText("6 a second");
          await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
          await expect.poll(readTriple).toEqual(baseline);
        } else {
          // Keys: 8 -> 4 -> 8.
          await countSlider.focus();
          for (let i = 0; i < 4; i += 1) await page.keyboard.press("ArrowLeft");
          await expect(page.locator("#o-count")).toHaveText("4");
          await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
          await expect.poll(async () => (await readTriple())[0]).toBe(4);
          for (let i = 0; i < 4; i += 1)
            await page.keyboard.press("ArrowRight");
          await expect(page.locator("#o-count")).toHaveText("8");
          await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
          await expect.poll(readTriple).toEqual(baseline);
        }

        guard.assertClean();
      } finally {
        await studio.close();
      }
    });
  }

  test("Rule 3 (Fault 4): Undo while a second clip is pending cancels only the newest pending rebuild", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      withPictureMaker: false,
      seedFrames: [
        { id: "clip-a", name: "alpha", kind: "turn" },
        { id: "clip-b", name: "beta", kind: "burst" },
      ],
    });
    const guard = attachConsoleGuard(page);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await openScenePanel(page);

      const gate = await installRouteQueueGate(
        page,
        "**/scene-store/frames/rebuild",
        { label: "rebuild" },
      );

      // alpha 8->7 pending, beta 6->5 pending; release alpha first.
      await page.locator(".crow .clip", { hasText: "alpha" }).click();
      await expect(page.locator(".frames-panel")).toBeVisible();
      await page.locator("#s-count").focus();
      await page.keyboard.press("ArrowLeft");
      await gate.waitForHeld(1);

      await page.getByRole("button", { name: "Back", exact: true }).click();
      await page.locator(".crow .clip", { hasText: "beta" }).click();
      await expect(page.locator(".frames-panel")).toBeVisible();
      await page.locator("#s-count").focus();
      await page.keyboard.press("ArrowLeft");
      await gate.waitForHeld(2);

      gate.release(0);
      await expect
        .poll(async () => {
          const s = await fetchSceneStore(page);
          return s.motion?.clips.find((c) => c.id === "clip-a")?.count;
        })
        .toBe(7);

      // Undo while beta is still pending -> cancels beta (back to 6), keeps alpha at 7, Redo disabled!
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(page.locator("#o-count")).toHaveText("6");
      await expect(
        page.getByRole("button", { name: "Redo", exact: true }),
      ).toBeDisabled();

      // Release beta -> dropped!
      const droppedResp = page.waitForResponse((res) =>
        res.url().includes("/scene-store/frames/rebuild"),
      );
      gate.release(1);
      await droppedResp;
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
      const afterF4 = await fetchSceneStore(page);
      expect(afterF4.motion?.clips.find((c) => c.id === "clip-a")?.count).toBe(
        7,
      );
      expect(afterF4.motion?.clips.find((c) => c.id === "clip-b")?.count).toBe(
        6,
      );

      gate.setActive(false);
      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("Rule 3 (Fault 5a): Speed key during a pending Pictures rebuild steps from the displayed count", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      withPictureMaker: false,
      seedFrames: [{ id: "clip-c", name: "gamma", kind: "turn", size: 48 }],
    });
    const guard = attachConsoleGuard(page);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await openScenePanel(page);

      const gate = await installRouteQueueGate(
        page,
        "**/scene-store/frames/rebuild",
        { label: "rebuild" },
      );

      await page.locator(".crow .clip", { hasText: "gamma" }).click();
      await expect(page.locator(".frames-panel")).toBeVisible();
      await page.locator("#s-count").focus();
      await page.keyboard.press("ArrowLeft");
      await gate.waitForHeld(1);
      await expect(page.locator("#o-count")).toHaveText("7");
      await expect(page.locator("#o-fps")).toHaveText("14 a second");

      await page.locator("#s-fps").focus();
      await page.keyboard.press("ArrowRight");
      await expect(page.locator("#o-fps")).toHaveText("15 a second");

      gate.release(0);
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
      await expect(page.locator("#o-count")).toHaveText("7");
      await expect(page.locator("#o-fps")).toHaveText("15 a second");
      const afterF5a = await fetchSceneStore(page);
      const gamma5a = afterF5a.motion?.clips.find((c) => c.id === "clip-c");
      expect(gamma5a?.count).toBe(7);
      expect(gamma5a?.length).toBe(467);

      gate.setActive(false);
      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("Rule 3 (Fault 5b): Speed drag defers a finished rebuild until release, then Undo reverses drag then count", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      withPictureMaker: false,
      seedFrames: [{ id: "clip-c", name: "gamma", kind: "turn", size: 48 }],
    });
    const guard = attachConsoleGuard(page);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await openScenePanel(page);

      const gate = await installRouteQueueGate(
        page,
        "**/scene-store/frames/rebuild",
        { label: "rebuild" },
      );

      await page.locator(".crow .clip", { hasText: "gamma" }).click();
      await expect(page.locator(".frames-panel")).toBeVisible();
      await page.locator("#s-count").focus();
      await page.keyboard.press("ArrowLeft");
      await gate.waitForHeld(1);
      await expect(page.locator("#o-count")).toHaveText("7");

      const fpsSlider = page.locator("#s-fps");
      const fpsBox = await fpsSlider.boundingBox();
      if (!fpsBox) throw new Error("Missing Speed slider box");
      await page.mouse.move(
        fpsBox.x + fpsBox.width * 0.4,
        fpsBox.y + fpsBox.height / 2,
      );
      await page.mouse.down();
      await page.mouse.move(
        fpsBox.x + fpsBox.width * 0.85,
        fpsBox.y + fpsBox.height / 2,
        { steps: 4 },
      );
      const draggedText = (await page.locator("#o-fps").textContent())?.trim();
      const draggedFps = Number(draggedText?.split(" ")[0]);
      expect(draggedFps).toBeGreaterThanOrEqual(20);

      // Release rebuild while pointer is STILL DOWN and wait for the released response -> drag must stay untouched!
      const releasedResp = page.waitForResponse((res) =>
        res.url().includes("/scene-store/frames/rebuild"),
      );
      gate.release(0);
      await releasedResp;
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
              resolve();
            });
          }),
      );
      expect((await page.locator("#o-fps").textContent())?.trim()).toBe(
        draggedText,
      );

      // Lift mouse -> both count 7 and dragged speed apply & save!
      await page.mouse.up();
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
      await expect(page.locator("#o-count")).toHaveText("7");
      await expect(page.locator("#o-fps")).toHaveText(draggedText ?? "");
      await expect
        .poll(async () => {
          const s = await fetchSceneStore(page);
          return s.motion?.clips.find((c) => c.id === "clip-c")?.count;
        })
        .toBe(7);

      // Undo once -> reverses Speed drag only (keeps count 7, length 500)!
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(page.locator("#o-count")).toHaveText("7");
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
      const afterUndoSpeed = await fetchSceneStore(page);
      expect(
        afterUndoSpeed.motion?.clips.find((c) => c.id === "clip-c")?.length,
      ).toBe(500);

      // Undo again -> reverses count 7 (restores count 8)!
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(page.locator("#o-count")).toHaveText("8");
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");

      gate.setActive(false);
      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("Fault 2: Page A removes its sheet, Page B saves something else, all 5 files stay, and Page A Undo shows the sheet without a failed picture request", async ({
    page,
    context,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      withPictureMaker: false,
      seedFrames: [{ id: "fault2-coin", name: "coin f2", kind: "turn" }],
    });
    const pageErrorsA: string[] = [];
    const consoleErrorsA: string[] = [];
    const pictureStatusesA: {
      readonly url: string;
      readonly status: number;
    }[] = [];
    const unexpectedFailedA: string[] = [];
    const pageIdsA = new Set<string>();
    const pageIdsB = new Set<string>();

    page.on("pageerror", (err) => {
      pageErrorsA.push(err.message);
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrorsA.push(msg.text());
      }
    });
    page.on("request", (req) => {
      if (req.method() === "PUT" && req.url().endsWith("/scene-store")) {
        const post = req.postData();
        if (post) {
          const parsed = z
            .looseObject({ pageId: z.string().optional() })
            .safeParse(JSON.parse(post));
          if (parsed.success && parsed.data.pageId) {
            pageIdsA.add(parsed.data.pageId);
          }
        }
      }
    });
    page.on("response", (res) => {
      const u = res.url();
      if (u.includes("/scene-store/pictures/")) {
        pictureStatusesA.push({ url: u, status: res.status() });
      }
      if (res.status() >= 400) {
        const isExpectedConflict =
          res.status() === 409 &&
          res.request().method() === "PUT" &&
          u.endsWith("/scene-store");
        if (!isExpectedConflict) {
          unexpectedFailedA.push(`${res.status().toString()} ${u}`);
        }
      }
    });
    page.on("requestfailed", (req) => {
      unexpectedFailedA.push(
        `requestfailed ${req.method()} ${req.url()} (${req.failure()?.errorText ?? "failed"})`,
      );
    });

    const pageB = await context.newPage();
    const guardB = attachConsoleGuard(pageB);
    pageB.on("request", (req) => {
      if (req.method() === "PUT" && req.url().endsWith("/scene-store")) {
        const post = req.postData();
        if (post) {
          const parsed = z
            .looseObject({ pageId: z.string().optional() })
            .safeParse(JSON.parse(post));
          if (parsed.success && parsed.data.pageId) {
            pageIdsB.add(parsed.data.pageId);
          }
        }
      }
    });

    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await openScenePanel(page);

      const initialStore = await fetchSceneStore(page);
      const sheetId =
        initialStore.motion?.clips.find((c) => c.id === "fault2-coin")?.sheet ??
        "";
      const sourceFile =
        initialStore.framesRecords?.[sheetId]?.source.file ?? "";
      expect(sheetId).toMatch(/^animatica-/);
      expect(sourceFile).toMatch(/^animatica-source-/);

      // Page A removes its only recorded sheet; Undo holds it for Page A.
      await page.getByRole("button", { name: "More for coin f2" }).click();
      await page.getByRole("menuitem", { name: "Remove" }).click();
      await expect(
        page.locator(".crow .clip", { hasText: "coin f2" }),
      ).toHaveCount(0);
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");

      // Page B opens and saves an unrelated change (Speed on coin spin).
      await pageB.setViewportSize({ width: 1440, height: 900 });
      await pageB.goto(studio.url);
      await openScenePanel(pageB);
      await pageB.locator(".crow .clip", { hasText: "coin spin" }).click();
      await expect(pageB.locator(".frames-panel")).toBeVisible();
      await pageB.locator("#s-fps").focus();
      await pageB.keyboard.press("End");
      await expect(pageB.locator(".top-bar .saved")).toHaveText("Saved");

      // Distinct 32-hex pageIds sent by Page A and Page B.
      expect([...pageIdsA]).toHaveLength(1);
      expect([...pageIdsB]).toHaveLength(1);
      expect([...pageIdsA][0]).not.toBe([...pageIdsB][0]);

      // All 5 items of Page A's removed sheet must STILL exist on disk!
      const manifestRaw = z
        .looseObject({ images: z.record(z.string(), z.unknown()) })
        .parse(
          JSON.parse(
            await readFile(
              join(studio.gameFolder, "assets", "manifest.json"),
              "utf8",
            ),
          ),
        );
      expect(Object.hasOwn(manifestRaw.images, sheetId)).toBe(true);
      expect(
        await fileExists(
          join(studio.gameFolder, "assets", "images", `${sheetId}.webp`),
        ),
      ).toBe(true);
      expect(
        await fileExists(
          join(studio.gameFolder, "scene", "art", `${sheetId}.png`),
        ),
      ).toBe(true);
      expect(
        await fileExists(
          join(studio.gameFolder, "scene", "art", `${sheetId}.json`),
        ),
      ).toBe(true);
      expect(
        await fileExists(join(studio.gameFolder, "scene", "art", sourceFile)),
      ).toBe(true);

      // Page A clicks Undo -> coin f2 returns and renders its sheet cleanly (HTTP 200, never 404!).
      pictureStatusesA.length = 0;
      await page
        .locator(".top-bar")
        .getByRole("button", { name: "Undo", exact: true })
        .click();
      await expect(
        page.locator(".crow .clip", { hasText: "coin f2" }),
      ).toBeVisible();
      await page.locator(".crow .clip", { hasText: "coin f2" }).click();
      await expect(page.locator(".frames-panel")).toBeVisible();
      await expect(page.locator(".frames-strip .frs > div")).toHaveCount(8);

      // Verify the frames strip rendered real pictures AND a fresh fetch for the sheet returns 200 (never 404)!
      await expect
        .poll(() =>
          page.evaluate(() => {
            const imgs = [
              ...document.querySelectorAll<HTMLImageElement>(
                ".frames-strip .frs img",
              ),
            ];
            return (
              imgs.length === 8 &&
              imgs.every((img) => img.complete && img.naturalWidth > 0)
            );
          }),
        )
        .toBe(true);
      const freshFetchStatus = await page.evaluate(async (id) => {
        const res = await fetch(`/scene-store/pictures/${id}`, {
          cache: "no-store",
        });
        return res.status;
      }, sheetId);
      expect(freshFetchStatus).toBe(200);
      expect(pictureStatusesA.filter((p) => p.status >= 400)).toEqual([]);
      expect(unexpectedFailedA).toEqual([]);
      expect(pageErrorsA).toEqual([]);
      // Only the expected 409 conflict console entry on PUT /scene-store (if any); zero 404 or app errors!
      const non409Console = consoleErrorsA.filter(
        (m) => !m.includes("409 (Conflict)"),
      );
      expect(non409Console).toEqual([]);
      guardB.assertClean();
    } finally {
      await pageB.close();
      await studio.close();
    }
  });

  for (const order of ["A-then-B", "B-then-A"] as const) {
    test(`11d Repair 2 (${order}): two clips sharing one sheet replace each other's pending rebuild (Undo -> 8, Redo -> 4)`, async ({
      page,
    }) => {
      const studio = await startSlice11Studio({
        game: "sample",
        withPictureMaker: false,
        // Both turn clips default to size 64, so they share the exact same 8-picture sheet.
        seedFrames: [
          { id: "shared-a", name: "coin A", kind: "turn" },
          { id: "shared-b", name: "coin B", kind: "turn" },
        ],
      });
      const guard = attachConsoleGuard(page);
      try {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(studio.url);
        await openScenePanel(page);

        const gate = await installRouteQueueGate(
          page,
          "**/scene-store/frames/rebuild",
          { label: "rebuild" },
        );

        const readCounts = async () => {
          const s = await fetchSceneStore(page);
          return [
            s.motion?.clips.find((c) => c.id === "shared-a")?.count,
            s.motion?.clips.find((c) => c.id === "shared-b")?.count,
          ];
        };

        // Clip A requests 7 (held).
        await page.locator(".crow .clip", { hasText: "coin A" }).click();
        await expect(page.locator(".frames-panel")).toBeVisible();
        await page.locator("#s-count").focus();
        await page.keyboard.press("ArrowLeft");
        await gate.waitForHeld(1);

        // Back -> open Clip B (same sheet -> immediately shows pending 7!) -> Home requests 4 (held, replaces 7!).
        await page.getByRole("button", { name: "Back", exact: true }).click();
        await page.locator(".crow .clip", { hasText: "coin B" }).click();
        await expect(page.locator("#o-count")).toHaveText("7");
        await page.locator("#s-count").focus();
        await page.keyboard.press("Home");
        await gate.waitForHeld(2);
        await expect(page.locator("#o-count")).toHaveText("4");

        if (order === "A-then-B") {
          const staleResp = page.waitForResponse((res) =>
            res.url().includes("/scene-store/frames/rebuild"),
          );
          gate.release(0);
          await staleResp;
          expect(await readCounts(), order).toEqual([8, 8]);
          gate.release(1);
        } else {
          gate.release(1);
          await expect.poll(readCounts).toEqual([4, 4]);
          const staleResp = page.waitForResponse((res) =>
            res.url().includes("/scene-store/frames/rebuild"),
          );
          gate.release(0);
          await staleResp;
        }

        await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
        await expect.poll(readCounts).toEqual([4, 4]);
        await expect(page.locator("#o-count")).toHaveText("4");

        // ONE Undo gives (8, 8); Redo gives (4, 4)!
        await page
          .locator(".top-bar")
          .getByRole("button", { name: "Undo", exact: true })
          .click();
        await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
        await expect.poll(readCounts).toEqual([8, 8]);
        await expect(
          page
            .locator(".top-bar")
            .getByRole("button", { name: "Undo", exact: true }),
        ).toBeDisabled();

        await page
          .locator(".top-bar")
          .getByRole("button", { name: "Redo", exact: true })
          .click();
        await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
        await expect.poll(readCounts).toEqual([4, 4]);

        gate.setActive(false);
        guard.assertClean();
      } finally {
        await studio.close();
      }
    });
  }

  for (const mode of ["single-panel", "shared-sheet"] as const) {
    test(`11d review (${mode}): 8 -> 7 -> Undo -> 9 (save gated) -> back to 8 keeps sheet 7 for Redo, then deletes 7 after a new edit`, async ({
      page,
    }) => {
      const studio = await startSlice11Studio({
        game: "sample",
        withPictureMaker: false,
        seedFrames:
          mode === "single-panel"
            ? [{ id: "rev-a", name: "coin A", kind: "turn" }]
            : [
                { id: "rev-a", name: "coin A", kind: "turn" },
                { id: "rev-b", name: "coin B", kind: "turn" },
              ],
      });
      const guard = attachConsoleGuard(page);
      try {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(studio.url);
        await openScenePanel(page);

        const picturesGate = await installRouteQueueGate(
          page,
          "**/scene-store/pictures",
          { method: "POST", label: "POST /scene-store/pictures" },
        );
        picturesGate.setActive(false);

        // 1. Change 8 -> 7 on coin A and wait for Saved.
        await page.locator(".crow .clip", { hasText: "coin A" }).click();
        await expect(page.locator(".frames-panel")).toBeVisible();
        const store8 = await fetchSceneStore(page);
        const sheet8Id =
          store8.motion?.clips.find((c) => c.id === "rev-a")?.sheet ?? "";
        const sourceFile = store8.framesRecords?.[sheet8Id]?.source.file ?? "";
        expect(sheet8Id).toMatch(/^animatica-/);

        await page.locator("#s-count").focus();
        await page.keyboard.press("ArrowLeft");
        await expect(page.locator("#o-count")).toHaveText("7");
        await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
        await expect
          .poll(async () => {
            const s = await fetchSceneStore(page);
            return s.motion?.clips.find((c) => c.id === "rev-a")?.count;
          })
          .toBe(7);
        const store7 = await fetchSceneStore(page);
        const sheet7Id =
          store7.motion?.clips.find((c) => c.id === "rev-a")?.sheet ?? "";
        expect(sheet7Id).toMatch(/^animatica-/);
        expect(sheet7Id).not.toBe(sheet8Id);

        // 2. Undo back to 8; Redo can restore 7.
        await page
          .locator(".top-bar")
          .getByRole("button", { name: "Undo", exact: true })
          .click();
        await expect(page.locator("#o-count")).toHaveText("8");
        await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
        await expect(
          page
            .locator(".top-bar")
            .getByRole("button", { name: "Redo", exact: true }),
        ).toBeEnabled();

        // 3. Request 9 (gated on POST /scene-store/pictures), then return to 8 while 9's save is in flight.
        picturesGate.clear();
        picturesGate.setActive(true);
        await page.locator("#s-count").focus();
        await page.keyboard.press("ArrowRight");
        await expect(page.locator("#o-count")).toHaveText("9");
        await picturesGate.waitForHeld(1);
        picturesGate.setActive(false);

        if (mode === "single-panel") {
          await page.locator("#s-count").focus();
          await page.keyboard.press("ArrowLeft");
        } else {
          await page.getByRole("button", { name: "Back", exact: true }).click();
          await page.locator(".crow .clip", { hasText: "coin B" }).click();
          await expect(page.locator("#o-count")).toHaveText("9");
          await page.locator("#s-count").focus();
          await page.keyboard.press("ArrowLeft");
        }
        await expect(page.locator("#o-count")).toHaveText("8");

        // Release 9's save response; page reconciles back to 8 and keeps Redo enabled.
        picturesGate.release(0);
        await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
        await expect(
          page
            .locator(".top-bar")
            .getByRole("button", { name: "Redo", exact: true }),
        ).toBeEnabled();

        // 4. Redo gives 7, saves cleanly, sheet 7 answers HTTP 200, console is empty!
        await page
          .locator(".top-bar")
          .getByRole("button", { name: "Redo", exact: true })
          .click();
        await expect(page.locator("#o-count")).toHaveText("7");
        await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
        const afterRedo = await fetchSceneStore(page);
        expect(
          afterRedo.motion?.clips.find((c) => c.id === "rev-a")?.count,
          mode,
        ).toBe(7);
        if (mode === "shared-sheet") {
          expect(
            afterRedo.motion?.clips.find((c) => c.id === "rev-b")?.count,
            mode,
          ).toBe(7);
        }
        const status7 = await page.evaluate(async (id) => {
          const res = await fetch(`/scene-store/pictures/${id}`, {
            cache: "no-store",
          });
          return res.status;
        }, sheet7Id);
        expect(status7, mode).toBe(200);

        // 5. Undo back to 8 and make a new edit (Speed) that ends the old Redo -> sheet 7 goes away!
        await page
          .locator(".top-bar")
          .getByRole("button", { name: "Undo", exact: true })
          .click();
        await expect(page.locator("#o-count")).toHaveText("8");
        await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
        await page.locator("#s-fps").focus();
        await page.keyboard.press("End");
        await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
        await expect(
          page
            .locator(".top-bar")
            .getByRole("button", { name: "Redo", exact: true }),
        ).toBeDisabled();

        guard.assertClean();

        // Check expected 404 via page.request so Chromium does not log an intentional 404 to the page console.
        const afterRes = await page.request.get(
          `${studio.url}/scene-store/pictures/${sheet7Id}`,
        );
        expect(afterRes.status(), mode).toBe(404);
        expect(
          await fileExists(
            join(studio.gameFolder, "assets", "images", `${sheet7Id}.webp`),
          ),
          mode,
        ).toBe(false);
        expect(
          await fileExists(
            join(studio.gameFolder, "scene", "art", `${sheet7Id}.png`),
          ),
          mode,
        ).toBe(false);
        expect(
          await fileExists(
            join(studio.gameFolder, "scene", "art", `${sheet7Id}.json`),
          ),
          mode,
        ).toBe(false);
        expect(
          await fileExists(join(studio.gameFolder, "scene", "art", sourceFile)),
          mode,
        ).toBe(true);
      } finally {
        await studio.close();
      }
    });
  }
});
