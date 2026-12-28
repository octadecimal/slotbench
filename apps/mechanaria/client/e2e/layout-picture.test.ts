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
  test(`the whole game switches to its ${layout} bonus picture`, async ({
    page,
  }) => {
    await page.setViewportSize(wholeGame.layouts[layout].size);
    await page.goto("/e2e/pages/scene.html?whole-game&symbols");
    await expect(page).toHaveTitle("Ready");
    await page.evaluate(async () => {
      await window.fixtureStage.running.call("setLook", {
        scene: "whole-game",
        look: "bonus",
      });
    });
    await expectWholeGamePicture(page, layout, "bonus");
  });
}

test("a switch matches starting in that look through a spin, motion and turn", async ({
  page,
  context,
}) => {
  const comparison = await context.newPage();
  const pages = [page, comparison];
  const landscape = wholeGame.layouts.landscape.size;
  const portrait = wholeGame.layouts.portrait.size;
  const url = "/e2e/pages/whole-game-spin.html?manual";
  for (const view of pages) await view.setViewportSize(landscape);
  await comparison.goto(`${url}&bonus`);
  await page.goto(url);
  for (const view of pages) await expect(view).toHaveTitle("Ready");
  const shot = (view: typeof page) => view.locator("canvas").screenshot();
  const switchTo = (bonus: boolean) =>
    page.evaluate(async (bonus) => {
      const { stage } = window.spinProof;
      await stage.running.call("setLook", {
        scene: "whole-game",
        ...(bonus && { look: "bonus" }),
      });
      stage.draw();
    }, bonus);
  const samePixels = async () =>
    expect(await shot(page)).toEqual(await shot(comparison));
  expect((await shot(page)).equals(await shot(comparison))).toBe(false);
  await switchTo(true);
  await samePixels();
  await switchTo(false);
  for (const view of pages) {
    await view.evaluate(() => {
      const proof = window.spinProof;
      const { stage } = proof;
      proof.startSpin();
      void stage.running.call("move", {
        element: { scene: "whole-game", element: "host" },
        x: 30,
        y: -8,
        ms: 500,
      });
      proof.advance(224);
      stage.draw();
      if (
        Math.abs(
          stage.system.element({ scene: "whole-game", element: "host" }).pose
            .x - 13.44,
        ) > 0.001 ||
        stage.system.element({ scene: "whole-game", element: "reels" }).reel(0)
          .pose.y === 0
      ) {
        throw new Error("Expected both the host and the reel to be moving.");
      }
    });
  }
  await switchTo(true);
  await switchTo(true);
  await samePixels();
  for (const view of pages) {
    await view.setViewportSize(portrait);
    await expect(view.locator("canvas")).toHaveJSProperty(
      "width",
      portrait.width,
    );
  }
  await samePixels();
});
