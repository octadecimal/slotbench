import { expect, test } from "@playwright/test";
import type {} from "./pages/preview.ts";

test.use({ viewport: { width: 800, height: 450 } });

test("marks follow the picture and pressing cycles through the elements below", async ({
  page,
}) => {
  await page.goto("/e2e/pages/preview.html");
  await expect(page).toHaveTitle("Ready");
  await page.evaluate(async () => {
    const { preview, game, rounds, until } = window;
    const round = rounds["win"];
    if (!round) throw new Error("The round is missing.");
    preview.mark([
      {
        element: { scene: "pocket-table", element: "reel-cells" },
        look: "root",
        label: "Reels",
      },
    ]);
    preview.onElement((did, element) => {
      document.body.dataset[did] = element?.element ?? "";
    });
    preview.show(game);
    preview.showRound(round);
    await until(() => preview.read().picture === "current");
  });
  const label = page.getByText("Reels", { exact: true });
  const outline = label.locator("xpath=preceding-sibling::*[1]");
  const before = { x: 200, y: 65, width: 400, height: 240 };
  await expect.poll(() => outline.boundingBox()).toEqual(before);

  const body = page.locator("body");
  await page.mouse.move(400, 180);
  await expect(body).toHaveAttribute("data-over", "win-outlines");
  await page.mouse.down();
  await page.mouse.up();
  await expect(body).toHaveAttribute("data-press", "win-outlines");
  await page.mouse.click(400, 180);
  await expect(body).toHaveAttribute("data-press", "reel-frame");
  await page.mouse.click(400, 180);
  await expect(body).toHaveAttribute("data-press", "reel-cells");
  await expect
    .poll(() => page.evaluate(() => window.preview.read().step))
    .toBe(0);

  await page.evaluate(async () => {
    const { preview, gameWith, until } = window;
    preview.show(gameWith("Changed"));
    await until(() => preview.read().picture === "current");
  });
  expect(await outline.boundingBox()).toEqual(before);
  await page.mouse.click(400, 180);
  await expect(body).toHaveAttribute("data-press", "win-outlines");

  await page.evaluate(async () => {
    const { preview, game, until } = window;
    preview.show({ ...game, stage: ["moon"] });
    await until(() => preview.read().picture === "old");
  });
  expect(await outline.boundingBox()).toEqual(before);
  await page.setViewportSize({ width: 800, height: 225 });
  await expect
    .poll(() => outline.boundingBox())
    .toEqual({
      // The safe area, 810 high from 45 on, fills the height.
      x: expect.closeTo(400 - (400 * 225) / 810, 1) as number,
      y: expect.closeTo(((130 - 45) * 225) / 810, 1) as number,
      width: expect.closeTo((800 * 225) / 810, 1) as number,
      height: expect.closeTo((480 * 225) / 810, 1) as number,
    });

  await page.evaluate(() => window.preview.stop());
  await expect(label).toHaveCount(0);
  await page.mouse.click(400, 255);
  await expect(body).toHaveAttribute("data-press", "win-outlines");
});

test("an outline follows stage motion while playing and returns to rest after a jump", async ({
  page,
}) => {
  await page.goto("/e2e/pages/preview.html");
  await expect(page).toHaveTitle("Ready");
  await page.evaluate(async () => {
    const { preview, game, rounds, until } = window;
    const round = rounds["win"];
    if (!round) throw new Error("The round is missing.");
    const element = { scene: "pocket-table", element: "reel-area" };
    const front = { ...element, element: "win-outlines" };
    preview.mark([
      {
        element: { ...element, element: "reel-cells" },
        look: "root",
        label: "Reels",
      },
      { element: front, look: "chosen", label: "Win outlines" },
    ]);
    preview.onElement((did, element) => {
      document.body.dataset[did] = element?.element ?? "";
    });
    preview.show({
      ...game,
      frontend: {
        ...game.frontend,
        orchestrations: {
          ...game.frontend.orchestrations,
          roundStarted: {
            title: "Move the reels",
            phase: "main",
            on: { round: "round-started" },
            do: [
              {
                block: "call",
                target: "stage",
                trigger: "move",
                wait: true,
                with: {
                  element: { value: element },
                  x: { value: 0 },
                  y: { value: 80 },
                },
              },
              {
                block: "call",
                target: "stage",
                trigger: "hide",
                wait: true,
                with: { element: { value: front } },
              },
            ],
          },
        },
      },
    });
    preview.showRound(round);
    await until(() => preview.read().picture !== "building");
    const { failure } = preview.read();
    if (failure) throw new Error(failure);
  });
  const label = page.getByText("Reels", { exact: true });
  const outline = label.locator("xpath=preceding-sibling::*[1]");
  const frontLabel = page.getByText("Win outlines", { exact: true });
  const frontOutline = frontLabel.locator("xpath=preceding-sibling::*[1]");
  const before = { x: 200, y: 65, width: 400, height: 240 };
  const body = page.locator("body");
  await page.mouse.move(400, 180);
  await expect(body).toHaveAttribute("data-over", "win-outlines");
  await expect.poll(() => outline.boundingBox()).toEqual(before);

  await page.evaluate(() => window.preview.play());
  await expect.poll(() => outline.boundingBox()).toEqual({ ...before, y: 105 });
  await expect(frontLabel).toBeHidden();
  await expect(frontOutline).toBeHidden();
  await expect(body).toHaveAttribute("data-over", "reel-frame");
  await page.evaluate(() => window.preview.jumpTo(0));
  await expect.poll(() => outline.boundingBox()).toEqual(before);
  await expect(frontLabel).toBeVisible();
  await expect(frontOutline).toBeVisible();
  await expect(body).toHaveAttribute("data-over", "win-outlines");

  await page.evaluate(async () => {
    const { preview, game, until } = window;
    preview.show({ ...game, stage: [] });
    await until(() => preview.read().picture !== "building");
  });
  await expect(label).toBeHidden();
  await expect(outline).toBeHidden();
  await expect(body).toHaveAttribute("data-over", "");
  await page.evaluate(async () => {
    const { preview, game, until } = window;
    preview.show(game);
    await until(() => preview.read().picture === "current");
  });
  await expect.poll(() => outline.boundingBox()).toEqual(before);
});
