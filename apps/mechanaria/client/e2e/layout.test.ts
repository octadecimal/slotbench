import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import wholeGame from "@slotbench/scene/fixtures/whole-game.json" with { type: "json" };
import type {} from "./pages/scene.ts";

const fixturePage = "/e2e/pages/scene.html?whole-game";

declare global {
  interface Window {
    turnCanvas(): Promise<void>;
  }
}

test("the stage decodes the scene images and shared reel mask once across both layouts", async ({
  page,
}) => {
  await page.addInitScript(() => {
    let decodes = 0;
    window.createImageBitmap = new Proxy(
      window.createImageBitmap.bind(window),
      {
        apply(target, receiver: unknown, args: unknown[]) {
          document.documentElement.dataset["decodes"] = String(++decodes);
          return Reflect.apply(target, receiver, args) as ReturnType<
            typeof createImageBitmap
          >;
        },
      },
    );
  });
  await page.goto(fixturePage);
  await expect(page).toHaveTitle("Ready");
  // Ten landscape pictures, the reel mask, two portrait replacements, and eight pictures of
  // symbols and their shadows, plus the bonus background, upright host shadow and dot symbol.
  await expect(page.locator("html")).toHaveAttribute("data-decodes", "24");
});

test("a running stage reports an unknown look and finishes the trigger", async ({
  page,
}) => {
  await page.goto(fixturePage);
  await expect(page).toHaveTitle("Ready");
  const wanted = 'The scene "whole-game" has no look "missing".';
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  const result = await page.evaluate(() =>
    window.fixtureStage.running.call("setLook", {
      scene: "whole-game",
      look: "missing",
    }),
  );
  expect(result.problem).toBe(wanted);
  expect(errors.some((text) => text.includes(wanted))).toBe(true);
});

test("a canvas that turns tall during startup opens portrait and turns back on resize", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 180 });
  await page.exposeFunction("turnCanvas", () =>
    page.setViewportSize({ width: 180, height: 320 }),
  );
  await page.addInitScript(() => {
    const decode = window.createImageBitmap.bind(window);
    window.createImageBitmap = new Proxy(decode, {
      async apply(target, receiver: unknown, args: unknown[]) {
        window.createImageBitmap = decode;
        await window.turnCanvas();
        return Reflect.apply(target, receiver, args) as ReturnType<
          typeof decode
        >;
      },
    });
  });
  await page.goto(fixturePage);
  await expect(page).toHaveTitle("Ready");
  const pointAt = (clientX: number, clientY: number) =>
    page.evaluate(
      ([clientX, clientY]) =>
        window.fixtureStage.frontAt(
          [{ scene: "whole-game", element: "spin" }],
          {
            clientX,
            clientY,
          },
        ) !== undefined,
      [clientX, clientY] as const,
    );
  expect(await pointAt(132, 268)).toBe(true);
  await page.setViewportSize({ width: 320, height: 180 });
  await expect.poll(() => pointAt(278, 146)).toBe(true);
  expect(await pointAt(187, 159)).toBe(false);
  // The preview marks use these same corners.
  expect(
    await page.evaluate(() =>
      window.fixtureStage
        .corners({ scene: "whole-game", element: "spin" })
        ?.map(({ x, y }) => [Number(x.toFixed(1)), Number(y.toFixed(1))]),
    ),
  ).toEqual([
    [260, 128],
    [296, 128],
    [296, 164],
    [260, 164],
  ]);
  const square = await page.context().newPage();
  await square.setViewportSize({ width: 180, height: 180 });
  await square.goto(fixturePage);
  await expect(square).toHaveTitle("Ready");
  expect(
    await square.evaluate(() =>
      window.fixtureStage.frontAt([{ scene: "whole-game", element: "spin" }], {
        clientX: 166,
        clientY: 126,
      }),
    ),
  ).toEqual({ scene: "whole-game", element: "spin" });
});

test("opening landscape checks portrait pictures before taking the canvas", async ({
  page,
}) => {
  const fixture = structuredClone(wholeGame);
  fixture.layouts.portrait.placements.bg.visible = false;
  await page.route("**/fixtures/whole-game.json*", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `export default ${JSON.stringify(fixture)};`,
    }),
  );
  const portrait = "**/whole-game/bg-portrait.png";
  const open = async (message: string) => {
    await page.goto(fixturePage);
    await expect(page.getByRole("alert")).toContainText(message);
    await expect(page.getByRole("progressbar")).toHaveCount(0);
    expect(
      await page.evaluate(
        () => document.querySelector("canvas")?.getContext("2d") != null,
      ),
    ).toBe(true);
  };
  await page.route(portrait, (route) => route.abort());
  await open("Could not load whole-game/bg-portrait.png.");
  await page.unroute(portrait);
  await page.route(portrait, (route) =>
    route.fulfill({
      path: fileURLToPath(
        new URL(
          "../../../../libs/shared/scene/fixtures/whole-game/bg-landscape.png",
          import.meta.url,
        ),
      ),
    }),
  );
  await open('The image "bg-port-1" is 320 by 180, not 180 by 320.');
});

test("an overlay leaves a press for the reels behind it", async ({ page }) => {
  for (const viewport of [
    { width: 320, height: 180 },
    { width: 180, height: 320 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto(fixturePage);
    await expect(page).toHaveTitle("Ready");
    const hit = await page.evaluate(
      ([clientX, clientY]) =>
        window.fixtureStage.frontAt(
          [
            { scene: "whole-game", element: "overlay" },
            { scene: "whole-game", element: "reels" },
          ],
          { clientX, clientY },
        ),
      viewport.width > viewport.height
        ? ([89, 52] as const)
        : ([45, 111] as const),
    );
    expect(hit).toEqual({ scene: "whole-game", element: "reels" });
  }
});
