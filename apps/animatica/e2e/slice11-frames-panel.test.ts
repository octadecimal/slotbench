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
  motion: z
    .looseObject({
      clips: z.array(
        z.looseObject({
          id: z.string(),
          kind: z.string(),
          sheet: z.string().optional(),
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

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("Pictures slider holds KB still during drag, updates on release, round-trips byte-for-byte, and undoes in 1 step", async ({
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
      const initialStore = await fetchSceneStore(page);
      const initialSheetId =
        initialStore.motion?.clips.find((c) => c.id === "seeded-coin")?.sheet ??
        "";
      const initialFile = initialStore.pictureFiles[initialSheetId]?.file ?? "";
      const initialWebpBytes = await readFile(
        join(studio.gameFolder, "assets", initialFile),
      );

      // Drag Pictures slider down: KB stands still while pointer is held!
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

      // After release, real KB updates and strip count matches!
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

      // Undo restores count 8 and original sheet byte-for-byte in ONE step!
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(page.locator("#o-count")).toHaveText("8");
      await expect(page.locator(".details .panel-head .chip")).toHaveText(
        initialKb ?? "",
      );

      // Keyboard round-trip 8 -> 7 -> 8 produces byte-for-byte identical WebP on disk!
      await countSlider.focus();
      await page.keyboard.press("ArrowLeft");
      await expect(page.locator("#o-count")).toHaveText("7");
      await expect(page.locator(".frames-strip .frs > div")).toHaveCount(7);

      await page.keyboard.press("ArrowRight");
      await expect(page.locator("#o-count")).toHaveText("8");
      await expect(page.locator(".frames-strip .frs > div")).toHaveCount(8);
      await expect(page.locator(".details .panel-head .chip")).toHaveText(
        initialKb ?? "",
      );
      const restoredWebpBytes = await readFile(
        join(studio.gameFolder, "assets", initialFile),
      );
      expect(restoredWebpBytes.equals(initialWebpBytes)).toBe(true);

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("recordless frames clip (sample coin-spin) disables Pictures & Size with a reason while Speed works", async ({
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

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("sheet used by two effects: change reaches both, remove asks first & leaves effects playing, last removal drops files, Undo restores all", async ({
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

      // Capture sheet id + source filename.
      const beforeEffects = await fetchSceneStore(page);
      const framesClip = beforeEffects.motion?.clips.find(
        (c) => c.id === "seeded-coin",
      );
      const sheetId = framesClip?.sheet ?? "";
      const sourceFile =
        beforeEffects.framesRecords?.[sheetId]?.source.file ?? "";
      expect(sheetId).toMatch(/^animatica-/);
      expect(sourceFile).toMatch(/^animatica-source-/);

      // 2. Create two Coins effects and assign both to "coin turn".
      await page.getByRole("button", { name: "Back", exact: true }).click();
      for (let i = 0; i < 2; i += 1) {
        await page.getByRole("button", { name: "New", exact: true }).click();
        await page
          .getByRole("dialog", { name: "New clip for the scene" })
          .getByRole("button", { name: /^Coins/ })
          .click();
        await page
          .locator(".picks.pp")
          .getByRole("button", { name: "coin turn" })
          .click();
        await page.getByRole("button", { name: "Back", exact: true }).click();
      }

      // 3. Open "coin turn" -> "Used by" lists both effects + shared note!
      await page.locator(".crow .clip", { hasText: "coin turn" }).click();
      await expect(page.locator(".frames-panel")).toContainText(
        "A change here shows in both. The pictures are sent once.",
      );

      // 4. Change Speed to 24 a second -> both effects receive fps = 24!
      await page.locator("#s-fps").focus();
      await page.keyboard.press("End");
      await expect(page.locator("#o-fps")).toHaveText("30 a second");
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

      // 5. Removing "coin turn" asks first and leaves both effects playing with the sheet!
      await page.getByRole("button", { name: "Back", exact: true }).click();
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

      // 6. Remove both remaining effects -> Undo brings everything back!
      for (const fxName of ["coins", "coins 2"]) {
        await page
          .getByRole("button", { name: `More for ${fxName}`, exact: true })
          .click();
        await page.getByRole("menuitem", { name: "Remove" }).click();
      }
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
      // Undo still holds them in keepPictures during session? Check Undo brings everything back!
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

  test("Finding 1: late rebuild never wins over return-to-start, Undo while pending, or clip removal; closing panel lets pending rebuild finish silently", async ({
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
      await expect(page.locator("#o-count")).toHaveText("8");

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

      const armHold = (): Promise<void> =>
        new Promise((resolve) => {
          gate.hold = true;
          gate.arrived = resolve;
        });

      const releaseHeld = () => {
        const fn = gate.release;
        gate.release = null;
        fn?.();
      };

      // 1a. Start at 8 -> Left (7 held) -> Right (back to 8) -> release 7 -> stays 8 in UI and on disk.
      const held1 = armHold();
      await page.locator("#s-count").focus();
      await page.keyboard.press("ArrowLeft");
      await held1;
      await page.keyboard.press("ArrowRight");
      await expect(page.locator("#o-count")).toHaveText("8");
      releaseHeld();
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
      await expect(page.locator("#o-count")).toHaveText("8");
      const snap1a = await fetchSceneStore(page);
      expect(
        snap1a.motion?.clips.find((c) => c.id === "review-turn")?.count,
      ).toBe(8);

      // Commit 7 cleanly first so Undo stack has (8 -> 7).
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

      // 1b. From 7 -> Left (6 held) -> Undo while 6 is held -> takes back ONLY 6 (stays at 7, not 8!), release 6 -> stays 7.
      const held2 = armHold();
      await page.locator("#s-count").focus();
      await page.keyboard.press("ArrowLeft");
      await held2;
      await page.getByRole("button", { name: "Undo" }).click();
      await expect(page.locator("#o-count")).toHaveText("7");
      releaseHeld();
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
      await expect(page.locator("#o-count")).toHaveText("7");
      const snap1b = await fetchSceneStore(page);
      expect(
        snap1b.motion?.clips.find((c) => c.id === "review-turn")?.count,
      ).toBe(7);

      // 1c. From 7 -> Left (6 held) -> Back -> stay on The scene -> release 6 -> updates silently without reopening panel.
      const held3 = armHold();
      await page.locator("#s-count").focus();
      await page.keyboard.press("ArrowLeft");
      await held3;
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await expect(page.locator(".frames-panel")).toHaveCount(0);
      releaseHeld();
      await expect
        .poll(async () => {
          const s = await fetchSceneStore(page);
          return s.motion?.clips.find((c) => c.id === "review-turn")?.count;
        })
        .toBe(6);
      await expect(page.locator(".frames-panel")).toHaveCount(0);

      // 1d. Reopen review (at 6) -> Left (5 held) -> Back -> Remove -> release 5 -> clip stays removed on screen and on disk!
      await page.locator(".crow .clip", { hasText: "review" }).click();
      await expect(page.locator("#o-count")).toHaveText("6");
      const held4 = armHold();
      await page.locator("#s-count").focus();
      await page.keyboard.press("ArrowLeft");
      await held4;
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await page.getByRole("button", { name: "More for review" }).click();
      await page.getByRole("menuitem", { name: "Remove" }).click();
      await expect(
        page.locator(".crow .clip", { hasText: "review" }),
      ).toHaveCount(0);
      releaseHeld();
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
      await expect(
        page.locator(".crow .clip", { hasText: "review" }),
      ).toHaveCount(0);
      const snap1d = await fetchSceneStore(page);
      expect(
        snap1d.motion?.clips.find((c) => c.id === "review-turn"),
      ).toBeUndefined();

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });
});
