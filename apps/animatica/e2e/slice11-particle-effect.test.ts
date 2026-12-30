import { expect, test } from "@playwright/test";
import {
  attachConsoleGuard,
  openScenePanel,
  startSlice11Studio,
} from "./slice11-harness.ts";

test.describe("Slice 11: Effects that use a frames sheet", () => {
  test("Effect Picture section shows thumbnails, offers ONLY repeating frames clips (never bursts), and opens Frames panel from card", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      withPictureMaker: false,
      seedFrames: [
        { id: "gold-coin", name: "gold coin", kind: "turn" },
        { id: "honey-burst", name: "honey burst", kind: "burst" },
      ],
    });
    const guard = attachConsoleGuard(page);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await openScenePanel(page);

      // Create a Coins effect -> Picture section has thumbnails, shows "gold coin", NEVER "honey burst"!
      await page.getByRole("button", { name: "New", exact: true }).click();
      await page
        .getByRole("dialog", { name: "New clip for the scene" })
        .getByRole("button", { name: /^Coins/ })
        .click();

      const picks = page.locator(".picks.pp");
      await expect(picks).toBeVisible();
      await expect(
        picks.getByRole("button", { name: "circle" }).locator("svg"),
      ).toBeVisible();
      await expect(
        picks.getByRole("button", { name: "star" }).locator("svg"),
      ).toBeVisible();
      await expect(
        picks.getByRole("button", { name: "coin" }).locator("svg"),
      ).toBeVisible();
      await expect(
        picks.getByRole("button", { name: "gold coin" }).locator("img"),
      ).toBeVisible();
      await expect(
        picks.getByRole("button", { name: "honey burst" }),
      ).toHaveCount(0);

      // 3. Pick "gold coin" -> shows "Frames clip" chip and clickable card that opens Frames panel!
      await picks.getByRole("button", { name: "gold coin" }).click();
      await expect(
        page.locator(".fx-panel .chip", { hasText: "Frames clip" }),
      ).toBeVisible();
      const framesCard = page.locator(".fx-panel button.fx-frames-card");
      await expect(framesCard).toBeVisible();
      await expect(framesCard).toContainText("gold coin");
      await expect(framesCard).toContainText("8 pictures");
      await framesCard.click();

      await expect(page.locator(".frames-panel")).toBeVisible();
      await expect(page.locator(".details .panel-title h2")).toHaveText(
        "gold coin",
      );

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("+ New picture from a particle effect creates a turning clip and assigns it to the effect in ONE Undo step", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({ game: "sample" });
    const guard = attachConsoleGuard(page);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await openScenePanel(page);

      // Create a Coins effect.
      await page.getByRole("button", { name: "New", exact: true }).click();
      await page
        .getByRole("dialog", { name: "New clip for the scene" })
        .getByRole("button", { name: /^Coins/ })
        .click();
      await expect(page.locator(".details .panel-title h2")).toHaveText(
        "coins",
      );

      // Click "+ New picture" inside the effect's Picture section.
      await page
        .locator(".picks.pp")
        .getByRole("button", { name: "New picture" })
        .click();
      await expect(page.locator(".panel-sub")).toContainText("For coins.");

      await page.locator("#g-name").fill("honey coin");
      await page.locator("#g-text").fill("A gold coin with a honeycomb");
      await page.getByRole("button", { name: "Soft painting" }).click();
      await page.getByRole("button", { name: "Make 4 versions" }).click();
      await expect(page.locator("button.cand")).toHaveCount(4);

      const useBtn = page.getByRole("button", { name: "Use in coins" });
      await expect(useBtn).toBeEnabled();
      await useBtn.click();

      // Returns straight to coins effect panel, now using "honey coin"!
      await expect(page.locator(".details .panel-title h2")).toHaveText(
        "coins",
      );
      await expect(
        page.locator(".fx-panel button.fx-frames-card"),
      ).toContainText("honey coin");
      await expect(
        page.locator(".picks.pp").getByRole("button", { name: "honey coin" }),
      ).toHaveAttribute("aria-pressed", "true");

      // ONE Undo step reverts BOTH the effect's sprite AND removes "honey coin"!
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(page.locator(".fx-panel .fx-frames-card")).toHaveCount(0);
      await expect(
        page
          .locator(".picks.pp")
          .getByRole("button", { name: "coin", exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
      await expect(
        page.locator(".picks.pp").getByRole("button", { name: "honey coin" }),
      ).toHaveCount(0);

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });
});
