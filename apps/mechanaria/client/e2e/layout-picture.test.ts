import { expect, test } from "@playwright/test";
import wholeGame from "@slotbench/scene/fixtures/whole-game.json" with { type: "json" };
import { expectWholeGamePicture } from "./whole-game-picture.ts";

for (const layout of ["landscape", "portrait"] as const) {
  test(`the whole game agrees with its ${layout} picture`, async ({ page }) => {
    const size = wholeGame.layouts[layout].size;
    await page.setViewportSize(size);
    await page.goto("/e2e/pages/scene.html?whole-game&symbols");
    await expect(page).toHaveTitle("Ready");
    await expectWholeGamePicture(page, layout);
  });
}
