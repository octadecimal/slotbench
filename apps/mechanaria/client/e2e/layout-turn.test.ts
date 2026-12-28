import { expect, test, type Page } from "@playwright/test";
import { compare } from "./pictures.ts";
import type {} from "./pages/scene.ts";

const wide = { width: 320, height: 180 };
const tall = { width: 180, height: 320 };
const fixture = "/e2e/pages/scene.html?whole-game";
const picture = (page: Page) => page.locator("canvas").screenshot();
const nothing = { x: 0, y: 0, width: 0, height: 0 };
const spin = { scene: "whole-game", element: "spin" };

async function at(page: Page, upright: boolean) {
  const start = upright ? [114, 250] : [260, 128];
  await expect
    .poll(() =>
      page.evaluate((spin) => {
        const point = window.fixtureStage.corners(spin)?.[0];
        return point && [Math.round(point.x), Math.round(point.y)];
      }, spin),
    )
    .toEqual(start);
}

test("the whole game and its fitted texts match a freshly opened layout after three turns", async ({
  page,
  context,
}) => {
  const open = async (page: Page, upright: boolean) => {
    await page.setViewportSize(upright ? tall : wide);
    await page.goto(fixture);
    await expect(page).toHaveTitle("Ready");
    await at(page, upright);
    await page.evaluate(
      ({ spin }) => {
        const backdrop = window.fixtureStage.system.element({
          scene: spin.scene,
          element: "bg",
        });
        backdrop
          .attachText({
            size: 15,
            color: "#ffffff",
            within: (rest) => ({
              ...rest,
              y: rest.y + 10,
              height: 12,
              width: rest.width / 2,
            }),
          })
          .write("Ready");
        backdrop
          .attachText({
            size: 38,
            color: "#ffffff",
            within: (rest) => ({ ...rest, width: rest.width / 2 }),
          })
          .write("A whole game with text that has to shrink");
      },
      { spin },
    );
    return picture(page);
  };
  const other = await context.newPage();
  const landscape = await open(page, false);
  const portrait = await open(other, true);
  for (const upright of [true, false, true]) {
    const size = upright ? tall : wide;
    await page.setViewportSize(size);
    await at(page, upright);
    expect(
      await compare(
        page,
        await picture(page),
        upright ? portrait : landscape,
        nothing,
      ),
    ).toEqual({
      sizes: [size.width, size.height, size.width, size.height],
      compared: size.width * size.height,
      different: 0,
      largest: 0,
    });
  }
});

test("whoever hears a turn sees the scene at its new size, and an error there leaves it whole", async ({
  page,
}) => {
  await page.setViewportSize(wide);
  await page.goto(fixture);
  await expect(page).toHaveTitle("Ready");
  await at(page, false);
  const errors: string[] = [];
  page.on("pageerror", ({ message }) => errors.push(message));
  await page.evaluate((spin) => {
    const { fixtureStage } = window;
    fixtureStage.system.element(spin).onLayout(() => {
      document.body.dataset["corner"] = JSON.stringify(
        fixtureStage.corners(spin)?.[0],
      );
      throw new Error("This listener fails.");
    });
  }, spin);
  // Twice as large, so the scale changes with the layout.
  await page.setViewportSize({ width: 360, height: 640 });
  await expect(page.locator("body")).toHaveAttribute("data-corner", /./);
  const corner = await page.evaluate(
    (spin) => window.fixtureStage.corners(spin)?.[0],
    spin,
  );
  expect(corner?.x).toBeCloseTo(228);
  expect(corner?.y).toBeCloseTo(500);
  await expect(page.locator("body")).toHaveAttribute(
    "data-corner",
    JSON.stringify(corner),
  );
  expect(errors).toEqual(["This listener fails."]);
});

test("a hidden canvas keeps its layout and two resizes in one frame use the last size", async ({
  page,
}) => {
  await page.setViewportSize(tall);
  await page.goto(fixture);
  await expect(page).toHaveTitle("Ready");
  await page.evaluate((spin) => {
    const part = window.fixtureStage.system.element(spin);
    document.body.dataset["turns"] = "0";
    part.onLayout(() => {
      document.body.dataset["turns"] = String(
        Number(document.body.dataset["turns"]) + 1,
      );
    });
    document.querySelector("canvas")!.style.display = "none";
  }, spin);
  await page.setViewportSize(wide);
  const canvas = page.locator("canvas");
  await expect(canvas).toBeHidden();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await expect(page.locator("body")).toHaveAttribute("data-turns", "0");
  await canvas.evaluate((canvas) => canvas.style.removeProperty("display"));
  await at(page, false);
  await expect(page.locator("body")).toHaveAttribute("data-turns", "1");
  await canvas.evaluate(
    (canvas) =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => {
          canvas.style.width = "180px";
          canvas.style.height = "320px";
          if (canvas.clientHeight !== 320)
            throw new Error("The canvas did not resize.");
          canvas.style.removeProperty("width");
          canvas.style.removeProperty("height");
          requestAnimationFrame(() => resolve());
        }),
      ),
  );
  await at(page, false);
  await expect(page.locator("body")).toHaveAttribute("data-turns", "1");
});

test("a context restored after a turn draws the portrait layout again", async ({
  page,
}) => {
  await page.setViewportSize(wide);
  await page.goto(fixture);
  await expect(page).toHaveTitle("Ready");
  await page.setViewportSize(tall);
  await at(page, true);
  const before = await picture(page);
  const graphics = await page.evaluateHandle(() => {
    const context = document.querySelector("canvas")?.getContext("webgl2");
    const extension = context?.getExtension("WEBGL_lose_context");
    if (!extension) throw new Error("The browser cannot lose its graphics.");
    return extension;
  });
  const make = (event: string, action: "loseContext" | "restoreContext") =>
    graphics.evaluate(
      (extension, [event, action]) =>
        new Promise<void>((resolve) => {
          document
            .querySelector("canvas")
            ?.addEventListener(event, () => setTimeout(resolve), {
              once: true,
            });
          extension[action]();
        }),
      [event, action] as const,
    );
  await make("webglcontextlost", "loseContext");
  expect(
    (await compare(page, await picture(page), before, nothing)).different,
  ).toBeGreaterThan(10_000);
  await make("webglcontextrestored", "restoreContext");
  expect(
    (await compare(page, await picture(page), before, nothing)).different,
  ).toBe(0);
});
