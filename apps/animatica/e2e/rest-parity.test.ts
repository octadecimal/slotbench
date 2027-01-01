import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { BuiltScene, drawScene, transformPoint } from "@slotbench/scene";
import sharp from "sharp";
import { z } from "zod";
import { portraitRowsFixture } from "../../../libs/shared/scene/test-support/portrait-rows.ts";

const fixturesDir = resolve(
  import.meta.dirname,
  "../../../libs/shared/scene/fixtures",
);
const imagesMapSchema = z.record(z.string(), z.string());

async function serveFixture(
  page: Page,
  sceneFile: string,
  imagesFile: string,
  customise: (scene: BuiltScene) => BuiltScene = (scene) => scene,
) {
  const sceneRaw: unknown = JSON.parse(
    readFileSync(resolve(fixturesDir, sceneFile), "utf8"),
  );
  const parsed = BuiltScene.parse(sceneRaw);
  // Strip animation block so rest drawing is compared directly against the rest reference.
  const scene: BuiltScene = customise(parsed);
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

  return { scene, pictureBytes };
}

async function captureCanvasRgba(page: Page, width: number, height: number) {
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
  const canvas = page.locator(".stage-canvas canvas");
  await expect(canvas).toHaveJSProperty("width", width);
  await expect(canvas).toHaveJSProperty("height", height);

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
  return sharp(actualBuf)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
}

async function compareWithSharedRule(
  page: Page,
  scene: BuiltScene,
  layout: "landscape" | "portrait",
  referencePath: string,
  maskBytes: Buffer | undefined,
) {
  const size =
    layout === "portrait" && scene.layouts.portrait
      ? scene.layouts.portrait.size
      : scene.layouts.landscape.size;
  const actual = await captureCanvasRgba(page, size.width, size.height);
  const expected = await sharp(referencePath)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  expect(actual.info.width).toBe(expected.info.width);
  expect(actual.info.height).toBe(expected.info.height);
  expect(actual.data.some((value, i) => i % 4 === 3 && value > 0)).toBe(true);

  const drawn = drawScene(scene, 0, { layout });
  const edges = drawn.sprites
    .filter(({ opacity }) => opacity > 0)
    .flatMap(({ size: spriteSize, transform }) => {
      const corners = [
        { x: 0, y: 0 },
        { x: spriteSize.width, y: 0 },
        { x: spriteSize.width, y: spriteSize.height },
        { x: 0, y: spriteSize.height },
      ].map((pt) => transformPoint(transform, pt));
      return corners.map((start, i) => ({
        start,
        end: corners[(i + 1) % 4] ?? start,
      }));
    });

  // Nearest-sampled reel mask borders may round to the neighboring pixel on GPU.
  const reelClip = drawn.sprites.find((s) => s.kind === "reels")?.clip;
  let maskLookup: ((x: number, y: number) => number) | undefined;
  if (maskBytes && reelClip?.imageId) {
    const maskRaw = await sharp(maskBytes)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const { a, b, c, d, tx, ty } = reelClip.transform;
    const det = a * d - b * c;
    const maskW = maskRaw.info.width;
    const maskH = maskRaw.info.height;
    maskLookup = (x: number, y: number) => {
      const dx = x - tx;
      const dy = y - ty;
      const u = Math.floor((d * dx - c * dy) / det);
      const v = Math.floor((a * dy - b * dx) / det);
      if (u < 0 || v < 0 || u >= maskW || v >= maskH) return 0;
      return maskRaw.data[(v * maskW + u) * 4] ?? 0;
    };
  }
  const betweenMaskPixels = (x: number, y: number): boolean => {
    if (!maskLookup) return false;
    const near = 1 / 256;
    const own = maskLookup(x - near, y - near);
    return (
      own !== maskLookup(x + near, y - near) ||
      own !== maskLookup(x - near, y + near) ||
      own !== maskLookup(x + near, y + near)
    );
  };

  let interiorMax = 0;
  let maxAll = 0;
  let edgePixels = 0;
  let sumDiff = 0;
  const totalPixels = size.width * size.height;

  for (let i = 0; i < totalPixels; i++) {
    const x = (i % size.width) + 0.5;
    const y = Math.floor(i / size.width) + 0.5;
    const nearEdge =
      drawn.smooth &&
      (betweenMaskPixels(x, y) ||
        edges.some(({ start, end }) => {
          const dx = end.x - start.x;
          const dy = end.y - start.y;
          const len2 = dx * dx + dy * dy;
          const along =
            len2 > 0
              ? Math.max(
                  0,
                  Math.min(1, ((x - start.x) * dx + (y - start.y) * dy) / len2),
                )
              : 0;
          return (
            Math.hypot(x - start.x - along * dx, y - start.y - along * dy) <=
            1 / 16 + 1e-9
          );
        }));
    if (nearEdge) edgePixels += 1;
    for (let c = 0; c < 3; c++) {
      const idx = i * 4 + c;
      const diff = Math.abs(
        (actual.data[idx] ?? 0) - (expected.data[idx] ?? 0),
      );
      sumDiff += diff;
      if (diff > maxAll) maxAll = diff;
      if (!nearEdge && diff > interiorMax) interiorMax = diff;
    }
  }

  return {
    compared: totalPixels,
    edgePixels,
    interiorMax,
    maxAll,
    meanDiff: sumDiff / (totalPixels * 3),
  };
}

test("rest drawing matches pocket-table reference.png", async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 1800, height: 1100 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const { scene } = await serveFixture(
    page,
    "pocket-table.json",
    "images.json",
  );
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  const stats = await compareWithSharedRule(
    page,
    scene,
    "landscape",
    resolve(fixturesDir, "reference.png"),
    undefined,
  );
  await context.close();

  expect(stats.meanDiff).toBeLessThanOrEqual(1);
  expect(stats.maxAll).toBeLessThanOrEqual(8);
});

test("rest drawing matches whole-game landscape and portrait references within 1/16 px outer-edge rule", async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 1200, height: 900 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const { scene, pictureBytes } = await serveFixture(
    page,
    "whole-game.json",
    "whole-game-images.json",
  );
  const maskBytes = scene.grid.maskId
    ? pictureBytes.get(scene.grid.maskId)
    : undefined;
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");

  const landStats = await compareWithSharedRule(
    page,
    scene,
    "landscape",
    resolve(fixturesDir, "whole-game-landscape.png"),
    maskBytes,
  );
  expect(landStats.compared - landStats.edgePixels).toBeGreaterThan(40_000);
  expect(landStats.meanDiff).toBeLessThanOrEqual(1);
  expect(landStats.interiorMax).toBeLessThanOrEqual(8);
  await context.close();

  // Portrait layout check with exact 1/16 px sprite outer-edge + mask-border rule (no % allowance).
  const portCtx = await browser.newContext({
    viewport: { width: 1200, height: 900 },
    deviceScaleFactor: 1,
  });
  const portPage = await portCtx.newPage();
  await serveFixture(portPage, "whole-game.json", "whole-game-images.json");
  await portPage.goto("/");
  await portPage.waitForSelector(".stage-canvas canvas");
  await portPage.getByRole("radio", { name: "Portrait" }).click();
  await expect(portPage.getByRole("radio", { name: "Portrait" })).toBeChecked();
  const portStats = await compareWithSharedRule(
    portPage,
    scene,
    "portrait",
    resolve(fixturesDir, "whole-game-portrait.png"),
    maskBytes,
  );
  await portCtx.close();

  expect(portStats.compared - portStats.edgePixels).toBeGreaterThan(40_000);
  expect(portStats.meanDiff).toBeLessThanOrEqual(1);
  expect(portStats.interiorMax).toBeLessThanOrEqual(8);
});

for (const lighting of ["none", "lamp", "night"] as const) {
  test(`portrait rows match the ${lighting} reference`, async ({ page }) => {
    const { scene } = await serveFixture(
      page,
      "whole-game.json",
      "whole-game-images.json",
      (base) => portraitRowsFixture(base, lighting),
    );
    await page.goto("/");
    const portrait = page.getByRole("radio", { name: "Portrait" });
    await portrait.click();
    await expect(portrait).toBeChecked();
    const stats = await compareWithSharedRule(
      page,
      scene,
      "portrait",
      resolve(fixturesDir, `whole-game-portrait-rows-${lighting}.png`),
      undefined,
    );
    expect(stats.compared - stats.edgePixels).toBeGreaterThan(40_000);
    expect(stats.meanDiff).toBeLessThanOrEqual(1);
    expect(stats.interiorMax).toBeLessThanOrEqual(8);
  });
}
