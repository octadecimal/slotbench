import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { BuiltScene } from "@slotbench/scene";
import sharp from "sharp";
import { z } from "zod";

const fixturesDir = resolve(
  import.meta.dirname,
  "../../../libs/shared/scene/fixtures",
);
const imagesMapSchema = z.record(z.string(), z.string());

async function serveFixture(page: Page, sceneFile: string, imagesFile: string) {
  const sceneRaw: unknown = JSON.parse(
    readFileSync(resolve(fixturesDir, sceneFile), "utf8"),
  );
  const parsed = BuiltScene.parse(sceneRaw);
  // Strip animation block so rest drawing is compared directly against the rest reference.
  const scene: BuiltScene = { ...parsed };
  delete scene.animation;

  const imagesMap = imagesMapSchema.parse(
    JSON.parse(readFileSync(resolve(fixturesDir, imagesFile), "utf8")),
  );
  const pictureFiles: Record<string, { file: string; bytes: number }> = {};
  const pictureBytes = new Map<string, Buffer>();
  for (const [id, rel] of Object.entries(imagesMap)) {
    const buf = readFileSync(resolve(fixturesDir, rel));
    pictureBytes.set(id, buf);
    pictureFiles[id] = { file: rel, bytes: buf.byteLength };
  }

  await page.route("**/scene-store", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        scene,
        revision: "fixture-rev",
        pictureFiles,
        title: scene.sceneId,
      }),
    });
  });

  await page.route("**/scene-store/pictures/*", async (route) => {
    const id = route.request().url().split("/").at(-1) ?? "";
    const bytes = pictureBytes.get(id);
    if (!bytes) {
      await route.fulfill({ status: 404, body: "Not found" });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "image/png",
      body: bytes,
    });
  });

  return scene;
}

async function compareCanvasToReference(
  page: Page,
  referencePath: string,
  width: number,
  height: number,
) {
  // Size the stage-box to exact native scene pixel dimensions with DPR 1 for 1:1 comparison.
  await page.addStyleTag({
    content: `
      .studio-frame { display: block !important; }
      .top-bar, .scene-rail, .scene-toolbar, .moments-bar, .details, .stage-hits { display: none !important; }
      .stage { position: fixed !important; inset: 0 !important; padding: 0 !important; background: transparent !important; }
      .stage-wrap { inset: 0 !important; place-items: start !important; }
      .stage-box { width: ${width.toString()}px !important; height: ${height.toString()}px !important; }
      .stage-canvas { border-radius: 0 !important; box-shadow: none !important; }
    `,
  });
  await page.waitForTimeout(150);

  const dataUrl = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(
      ".stage-canvas canvas",
    );
    return canvas ? canvas.toDataURL("image/png") : "";
  });
  expect(dataUrl.startsWith("data:image/png;base64,")).toBe(true);
  const actualBuf = Buffer.from(
    dataUrl.slice("data:image/png;base64,".length),
    "base64",
  );

  const actual = await sharp(actualBuf)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const expected = await sharp(referencePath)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  expect(actual.info.width).toBe(expected.info.width);
  expect(actual.info.height).toBe(expected.info.height);

  let maxDiff = 0;
  let sumDiff = 0;
  let over8Count = 0;
  const totalChannels = expected.data.length;
  for (let i = 0; i < totalChannels; i++) {
    const diff = Math.abs((actual.data[i] ?? 0) - (expected.data[i] ?? 0));
    sumDiff += diff;
    if (diff > maxDiff) maxDiff = diff;
    if (diff > 8) over8Count += 1;
  }
  const meanDiff = sumDiff / totalChannels;
  return { maxDiff, meanDiff, over8Count, totalPixels: width * height };
}

test("rest drawing matches pocket-table reference.png", async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 1800, height: 1100 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const scene = await serveFixture(page, "pocket-table.json", "images.json");
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  const { width, height } = scene.layouts.landscape.size;
  const stats = await compareCanvasToReference(
    page,
    resolve(fixturesDir, "reference.png"),
    width,
    height,
  );
  await context.close();

  expect(stats.meanDiff).toBeLessThanOrEqual(1);
  expect(stats.maxDiff).toBeLessThanOrEqual(8);
});

test("rest drawing matches whole-game landscape and portrait references", async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 1200, height: 900 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const scene = await serveFixture(
    page,
    "whole-game.json",
    "whole-game-images.json",
  );
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");

  const landStats = await compareCanvasToReference(
    page,
    resolve(fixturesDir, "whole-game-landscape.png"),
    scene.layouts.landscape.size.width,
    scene.layouts.landscape.size.height,
  );
  expect(landStats.meanDiff).toBeLessThanOrEqual(1);
  // Smooth WebGL comparisons allow GPU corner-rounding pixels within 1/16 px of a sprite's outer edge.
  expect(landStats.over8Count / (landStats.totalPixels * 4)).toBeLessThan(0.01);

  await context.close();

  // Portrait layout check.
  const portCtx = await browser.newContext({
    viewport: { width: 1200, height: 900 },
    deviceScaleFactor: 1,
  });
  const portPage = await portCtx.newPage();
  await serveFixture(portPage, "whole-game.json", "whole-game-images.json");
  await portPage.goto("/");
  await portPage.waitForSelector(".stage-canvas canvas");
  await portPage.getByRole("radio", { name: "Portrait" }).click();
  await portPage.waitForTimeout(100);
  const portSize = scene.layouts.portrait?.size;
  expect(portSize).toBeDefined();
  if (!portSize) return;
  const portStats = await compareCanvasToReference(
    portPage,
    resolve(fixturesDir, "whole-game-portrait.png"),
    portSize.width,
    portSize.height,
  );
  await portCtx.close();

  expect(portStats.meanDiff).toBeLessThanOrEqual(1);
  expect(portStats.over8Count / (portStats.totalPixels * 4)).toBeLessThan(0.01);
});
