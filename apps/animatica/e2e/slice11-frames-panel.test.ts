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
    armHold(): Promise<void> {
      return new Promise((resolve) => {
        gate.hold = true;
        gate.arrived = resolve;
      });
    },
    releaseHeld(): void {
      const fn = gate.release;
      gate.release = null;
      fn?.();
    },
  };
}

test.describe("Slice 11: Frames panel, sliders, phone memory, and Used by", () => {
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
      expect(savedCoin?.fps).toBe(30);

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
      expect(fxFps).toEqual([30, 30]);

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
});
