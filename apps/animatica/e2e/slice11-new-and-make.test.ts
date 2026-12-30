import { expect, test } from "@playwright/test";
import {
  attachConsoleGuard,
  openScenePanel,
  startSlice11Studio,
} from "./slice11-harness.ts";

test.describe("Slice 11: New menu and Make Frames flows", () => {
  test("Small pictures entries appear only on The scene; unconfigured picture maker shows away state and keeps clips playable", async ({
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

      await page.getByRole("button", { name: "New", exact: true }).click();
      const dialog = page.getByRole("dialog", {
        name: "New clip for the scene",
      });
      await expect(dialog).toBeVisible();
      const smallGroup = dialog.getByRole("group", { name: "Small pictures" });
      await expect(smallGroup).toBeVisible();
      await expect(
        smallGroup.getByRole("button", { name: /^Something that turns/ }),
      ).toBeVisible();
      await expect(
        smallGroup.getByRole("button", { name: /^Burst or splash/ }),
      ).toBeVisible();
      await expect(smallGroup).toContainText(
        "These cost the most to download.",
      );

      await smallGroup
        .getByRole("button", { name: /^Something that turns/ })
        .click();
      await expect(page.locator(".details")).toContainText(
        "The picture maker doesn’t answer.",
      );
      await expect(
        page.getByRole("button", { name: "Make 4 versions" }),
      ).toBeDisabled();
      await expect(
        page.getByRole("button", { name: "Check again" }),
      ).toBeVisible();

      // Existing clips still open and play when picture maker is away.
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await page.locator(".crow .clip", { hasText: "coin spin" }).click();
      await expect(page.locator(".frames-strip")).toBeVisible();

      // Elements and symbols do not have the "New" small-pictures dialog.
      await page
        .getByRole("navigation", { name: "Scene elements" })
        .getByRole("button", { name: /Pip the fox/ })
        .click();
      await expect(
        page.getByRole("button", { name: "New", exact: true }),
      ).toHaveCount(0);

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("first-time scene style gate blocks submit until filled and remembers style after reload", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      fakeMakerOptions: { delayMs: 800 },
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

      // First time: asks how this scene is drawn; button disabled until filled.
      const styleField = page.locator("#g-style");
      await expect(styleField).toBeVisible();
      const makeBtn = page.getByRole("button", { name: "Make 4 versions" });
      await expect(makeBtn).toBeDisabled();

      // Fill subject without style -> still disabled, 0 submissions sent!
      await page.locator("#g-text").fill("A gold coin with a honeycomb on it");
      await expect(makeBtn).toBeDisabled();
      expect(studio.fakeMaker?.getStats().totalPromptPosts).toBe(0);

      // Tap style example -> fills textarea, editable, enables submit.
      await page
        .getByRole("button", { name: "Cartoon, dark outlines" })
        .click();
      await expect(styleField).toHaveValue(
        "Cartoon with dark outlines, bright even light, strong contrast.",
      );
      await expect(makeBtn).toBeEnabled();

      // Start and stop immediately -> style is saved in browser storage even without keeping a version!
      await makeBtn.click();
      await page.getByRole("button", { name: "Stop", exact: true }).click();
      await expect(page.locator(".warnbox")).toContainText("Stopped.");

      await page.reload();
      await openScenePanel(page);
      await page.getByRole("button", { name: "New", exact: true }).click();
      await page
        .getByRole("dialog", { name: "New clip for the scene" })
        .getByRole("button", { name: /^Something that turns/ })
        .click();
      await expect(page.locator(".stl")).toContainText("Drawn like this scene");
      await expect(page.locator(".stl")).toContainText(
        "Cartoon with dark outlines",
      );
      await page
        .locator(".stl")
        .getByRole("button", { name: "Change" })
        .click();
      await expect(page.locator("#g-style")).toBeVisible();

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("audition and keep reuses the same canvas without jump and is one Undo step", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({ game: "sample" });
    const guard = attachConsoleGuard(page);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await openScenePanel(page);

      const canvasHandle = await page
        .locator(".stage-canvas canvas")
        .elementHandle();

      await page.getByRole("button", { name: "New", exact: true }).click();
      await page
        .getByRole("dialog", { name: "New clip for the scene" })
        .getByRole("button", { name: /^Something that turns/ })
        .click();
      await page.locator("#g-name").fill("star turn");
      await page.locator("#g-text").fill("A golden star");
      await page.getByRole("button", { name: "Flat shapes" }).click();
      await page.getByRole("button", { name: "Make 4 versions" }).click();

      const cards = page.locator("button.cand");
      await expect(cards).toHaveCount(4);
      await expect(cards.first()).toHaveAttribute("aria-pressed", "true");
      await expect(cards.first()).toContainText("8 pictures · adds ");
      await expect(cards.first()).toContainText("KB");

      // Audition version 2 -> same canvas instance, zero new canvas!
      await cards.nth(1).click();
      await expect(cards.nth(1)).toHaveAttribute("aria-pressed", "true");
      const sameCanvas = await page
        .locator(".stage-canvas canvas")
        .evaluate((el, prev) => el === prev, canvasHandle);
      expect(sameCanvas).toBe(true);

      // Keep version 2 -> opens Frames panel with strip, same canvas, 1 Undo step!
      await page.getByRole("button", { name: "Use this version" }).click();
      await expect(page.locator(".details .panel-title h2")).toHaveText(
        "star turn",
      );
      await expect(page.locator(".frames-strip .frs > div")).toHaveCount(8);
      const sameCanvasAfterKeep = await page
        .locator(".stage-canvas canvas")
        .evaluate((el, prev) => el === prev, canvasHandle);
      expect(sameCanvasAfterKeep).toBe(true);

      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(
        page.locator(".crow .clip", { hasText: "star turn" }),
      ).toHaveCount(0);

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("burst failed version 3 retry submits once per click", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      fakeMakerOptions: { delayMs: 5, failMode: "still-version-3" },
    });
    const guard = attachConsoleGuard(page);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await openScenePanel(page);

      await page.getByRole("button", { name: "New", exact: true }).click();
      await page
        .getByRole("dialog", { name: "New clip for the scene" })
        .getByRole("button", { name: /^Burst or splash/ })
        .click();
      await page.locator("#g-text").fill("Honey splashing out from the middle");
      await page.getByRole("button", { name: "Soft painting" }).click();
      await page.getByRole("button", { name: "Make 4 versions" }).click();

      await expect(page.locator("button.cand")).toHaveCount(3);
      await expect(page.locator(".cand.fail")).toHaveCount(1);
      await expect(page.locator(".cand.fail")).toContainText("Didn’t work");
      expect(studio.fakeMaker?.getStats().generationSubmissions.length).toBe(4);

      studio.fakeMaker?.setFailMode("none");
      await page
        .locator(".cand.fail")
        .getByRole("button", { name: "Try again" })
        .click();
      await expect(page.locator("button.cand")).toHaveCount(4);
      expect(studio.fakeMaker?.getStats().generationSubmissions.length).toBe(5);

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("leave-and-return recovery, second tab busy, and server restart stopped without resubmitting", async ({
    browser,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      fakeMakerOptions: { delayMs: 600 },
    });
    const ctx1 = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const ctx2 = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    try {
      const [page1, page2] = await Promise.all([
        ctx1.newPage(),
        ctx2.newPage(),
      ]);
      const guard1 = attachConsoleGuard(page1);
      const guard2 = attachConsoleGuard(page2);
      await Promise.all([page1.goto(studio.url), page2.goto(studio.url)]);
      await Promise.all([openScenePanel(page1), openScenePanel(page2)]);

      await page1.getByRole("button", { name: "New", exact: true }).click();
      await page1
        .getByRole("dialog", { name: "New clip for the scene" })
        .getByRole("button", { name: /^Burst or splash/ })
        .click();
      await page1
        .locator("#g-text")
        .fill("Honey splashing out from the middle");
      await page1.getByRole("button", { name: "Soft painting" }).click();
      await page1.getByRole("button", { name: "Make 4 versions" }).click();
      await expect(page1.locator(".make-frames-panel")).toContainText(
        "of 4 ready. You can keep working",
      );

      // Second tab (already loaded) opens Make Frames -> sees busy immediately!
      await page2.getByRole("button", { name: "New", exact: true }).click();
      await page2
        .getByRole("dialog", { name: "New clip for the scene" })
        .getByRole("button", { name: /^Burst or splash/ })
        .click();
      await expect(page2.locator(".make-frames-panel")).toContainText(
        "Waiting for its turn",
      );
      await expect(page2.locator(".make-frames-panel")).toContainText(
        "The picture maker is making something else",
      );

      // Leave panel and come back in Tab 1 -> same run still alive!
      await page1.getByRole("button", { name: "Back", exact: true }).click();
      await page1.getByRole("button", { name: "New", exact: true }).click();
      await page1
        .getByRole("dialog", { name: "New clip for the scene" })
        .getByRole("button", { name: /^Burst or splash/ })
        .click();
      await expect(page1.locator(".cands")).toBeVisible();

      // Close second tab and step back on page1 before restarting the server so no poll races the brief restart gap.
      await page2.close();
      await page1.getByRole("button", { name: "Back", exact: true }).click();
      const subsBeforeRestart =
        studio.fakeMaker?.getStats().generationSubmissions.length ?? 0;
      await studio.restartServer();
      await page1.reload();
      await openScenePanel(page1);
      await page1.getByRole("button", { name: "New", exact: true }).click();
      await page1
        .getByRole("dialog", { name: "New clip for the scene" })
        .getByRole("button", { name: /^Burst or splash/ })
        .click();
      await expect(page1.locator(".make-frames-panel")).toContainText(
        "The connection to the picture maker broke off.",
      );
      expect(studio.fakeMaker?.getStats().generationSubmissions.length).toBe(
        subsBeforeRestart,
      );

      guard1.assertClean();
      guard2.assertClean();
    } finally {
      await ctx1.close();
      await ctx2.close();
      await studio.close();
    }
  });
});
