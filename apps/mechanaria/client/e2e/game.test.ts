import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import pocketTable from "mechanaria-pocket-lines/scene/scene.json" with { type: "json" };
import { colorsAt, compare } from "./pictures.ts";

const reference = readFileSync(
  fileURLToPath(import.meta.resolve("@slotbench/scene/fixtures/reference.png")),
);
const opening = { x: 400, y: 130, width: 800, height: 480 };

test("the scene without its game looks as Scenaria draws it", async ({
  page,
}) => {
  const changed = structuredClone(pocketTable);
  changed.layouts.landscape.placements.table.visible = false;
  let gameSceneLoads = 0;
  await page.route("**/pocket-lines/scene/scene.json*", async (route) => {
    gameSceneLoads += 1;
    await route.fulfill({
      contentType: "text/javascript",
      body: `export default ${JSON.stringify(changed)};`,
    });
  });
  await page.goto("/");
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(gameSceneLoads).toBe(1);
  const gamePixel = await colorsAt(page, [[20, 20]]);

  await page.route(
    (url) =>
      url.pathname.startsWith("/images/") ||
      url.pathname.includes("/pocket-lines/assets/"),
    (route) => route.abort(),
  );
  await page.goto("/e2e/pages/scene.html");
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  expect(gameSceneLoads).toBe(1);
  expect(await colorsAt(page, [[20, 20]])).not.toEqual(gamePixel);
  const difference = await compare(
    page,
    await page.screenshot(),
    reference,
    opening,
  );
  expect(difference).toMatchObject({
    sizes: [1600, 900, 1600, 900],
    compared: 1600 * 900 - 800 * 480,
  });
  // Of 255, in a color of a pixel. Images are premultiplied once more here.
  expect(difference.largest).toBeLessThanOrEqual(1);
  // The symbols of the scene are provisional, so the reel area is empty.
  expect(await colorsAt(page, [[480, 210]])).toEqual([[20, 27, 43]]);
});

test("the scene fits a narrow window whole", async ({ page }) => {
  await page.goto("/e2e/pages/scene.html");
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  await page.setViewportSize({ width: 400, height: 800 });
  // The scene is 400 by 225 now, in the middle, with the page above and below it.
  await expect
    .poll(() =>
      colorsAt(page, [
        [200, 280],
        [2, 290],
        [397, 510],
        [200, 520],
      ]),
    )
    .toEqual([
      [11, 20, 22],
      [23, 64, 60],
      [23, 64, 60],
      [11, 20, 22],
    ]);
});

test("a one-layout scene draws the same picture between the bars of a tall window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 400, height: 225 });
  await page.goto("/e2e/pages/scene.html");
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  const before = await page.locator("canvas").screenshot();
  await page.setViewportSize({ width: 400, height: 801 });
  await expect
    .poll(() =>
      page
        .locator("canvas")
        .evaluate((canvas) => canvas.getAttribute("height")),
    )
    .toBe("801");
  const middle = await page.screenshot({
    clip: { x: 0, y: 288, width: 400, height: 225 },
  });
  expect(
    await compare(page, middle, before, { x: 0, y: 0, width: 0, height: 0 }),
  ).toEqual({
    sizes: [400, 225, 400, 225],
    compared: 90_000,
    different: 0,
    largest: 0,
  });
});

test("the game page says which file is missing", async ({ page }) => {
  await page.route("**/images/spin.png", (route) =>
    route.fulfill({ status: 404 }),
  );
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("images/spin.png");
});
