import { expect, test } from "@playwright/test";
import wholeGame from "@slotbench/scene/fixtures/whole-game.json" with { type: "json" };
import { expectWholeGamePicture } from "./whole-game-picture.ts";
import { installWebGLMeter } from "./webgl-meter.ts";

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

for (const destination of ["landscape", "portrait"] as const) {
  test(`scaled rows match a game opened in ${destination} through a turn in a spin and a win`, async ({
    page,
    context,
  }) => {
    const comparison = await context.newPage();
    const start =
      wholeGame.layouts[destination === "landscape" ? "portrait" : "landscape"]
        .size;
    const finish = wholeGame.layouts[destination].size;
    const url = "/e2e/pages/whole-game-spin.html?manual&portrait-rows";
    await installWebGLMeter(page);
    await page.setViewportSize(start);
    await comparison.setViewportSize(finish);
    await Promise.all([page.goto(url), comparison.goto(url)]);
    const canvas = (view: typeof page) => view.locator("canvas");
    const turn = async (size: typeof start) => {
      await page.setViewportSize(size);
      await expect(canvas(page)).toHaveJSProperty("width", size.width);
    };
    const samePicture = async () => {
      expect(await canvas(page).screenshot()).toEqual(
        await canvas(comparison).screenshot(),
      );
    };
    for (const view of [page, comparison])
      await expect(view).toHaveTitle("Ready");
    await page.evaluate(() => window.__mechanariaWebGLMeter!.reset());
    await turn(finish);
    await samePicture();
    await expectWholeGamePicture(page, destination, undefined, true);
    await turn(start);
    for (const view of [page, comparison]) {
      await view.evaluate(() => {
        const proof = window.spinProof;
        proof.startSpin();
        proof.advance(224);
        proof.stage.draw();
      });
    }
    await turn(finish);
    await samePicture();
    for (const view of [page, comparison]) {
      await view.evaluate(() => {
        window.spinProof.advance(152);
        window.spinProof.stage.draw();
      });
    }
    await samePicture();
    for (const [style, celebrates] of [
      ["symbols", true],
      ["boxes", true],
      ["symbols", false],
    ] as const) {
      await turn(start);
      for (const view of [page, comparison]) {
        await view.evaluate(
          ([style, celebrates]) => {
            const proof = window.spinProof;
            proof.showWin(style, celebrates);
            proof.advance(240);
            proof.stage.draw();
          },
          [style, celebrates] as const,
        );
      }
      await turn(finish);
      await samePicture();
      const marked = await canvas(page).screenshot();
      for (const view of [page, comparison]) {
        await view.evaluate(async () => {
          await window.spinProof.clearWin();
          window.spinProof.stage.draw();
        });
      }
      expect(
        await canvas(page).screenshot(),
        `${style} with ${celebrates ? "a win" : "a small return"} draws a mark`,
      ).not.toEqual(marked);
    }
    const meter = await page.evaluate(() =>
      window.__mechanariaWebGLMeter!.snapshot(),
    );
    expect(meter.texturesCreated).toBe(0);
    expect(meter.uploads).toEqual([]);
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
