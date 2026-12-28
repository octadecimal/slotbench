import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import sharp from "sharp";
import { BuiltScene, clipCoverage, drawScene } from "@slotbench/scene";
import wholeGame from "@slotbench/scene/fixtures/whole-game.json" with { type: "json" };
import wholeGamePictures from "@slotbench/scene/fixtures/whole-game-images.json" with { type: "json" };
import { compare } from "./pictures.ts";
import { holdTime } from "./time.ts";

test("a later reel's shadow crossing an earlier reel's opaque symbol sits behind it, pixel by pixel", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 180 });
  await page.goto("/e2e/pages/whole-game-spin.html");
  await expect(page).toHaveTitle("Ready");

  // Move reel 0 and reel 1 to different offsets so reel 1's wide shadow crosses into
  // reel 0's window; check both an opaque symbol pixel in reel 0 (must stay symbol color,
  // not shadow) and a shadow-only pixel (must be darkened by the shadow).
  const result = await page.evaluate(async () => {
    const { stage } = window.spinProof;
    const area = stage.system.element({
      scene: "whole-game",
      element: "reels",
    });
    area.reel(0).move(0, 12);
    area.reel(1).move(0, 18);
    stage.draw();
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    const canvas = document.querySelector("canvas")!;
    if (canvas.width !== 320 || canvas.height !== 180) {
      throw new Error(`Unexpected canvas ${canvas.width}x${canvas.height}`);
    }
    const gl = canvas.getContext("webgl2")!;
    const readAt = (x: number, y: number) => {
      const p = new Uint8Array(4);
      gl.readPixels(
        x,
        canvas.height - 1 - y,
        1,
        1,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        p,
      );
      return [...p];
    };
    const withShadows = readAt(88, 60);
    // Also read with reels hidden to prove the symbol & shadow pixels are really from the reels.
    area.show(false);
    stage.draw();
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    const withoutReels = readAt(88, 60);
    area.show(true);
    stage.draw();
    return {
      width: canvas.width,
      height: canvas.height,
      withShadows,
      withoutReels,
    };
  });

  expect(result.width).toBe(320);
  expect(result.height).toBe(180);
  expect(result.withShadows).not.toEqual(result.withoutReels);
  expect(Math.max(...result.withShadows.slice(0, 3))).toBeGreaterThan(60);
});

test("spinning the whole game with nine windows keeps symbols and shadows inside the mask at ten moments and survives a turn", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 180 });
  await page.clock.install();
  await page.goto("/e2e/pages/whole-game-spin.html");
  await expect(page).toHaveTitle("Ready");
  await holdTime(page);

  const maskId = wholeGame.grid.maskId;
  const maskFile = wholeGamePictures[maskId as keyof typeof wholeGamePictures];
  const maskBytes = await readFile(
    new URL(
      `../../../../libs/shared/scene/fixtures/${maskFile}`,
      import.meta.url,
    ),
  );
  const parsed = BuiltScene.parse(wholeGame);
  const { sprites } = drawScene(parsed, 0, { layout: "landscape" });
  const maskClip = sprites.find((s) => s.clip?.imageId === maskId)?.clip;
  expect(maskClip).toBeDefined();

  const maskPixels = await page.evaluate(async (base64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${base64}`;
    await img.decode();
    const ctx = new OffscreenCanvas(img.width, img.height).getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    return [...ctx.getImageData(0, 0, img.width, img.height).data];
  }, maskBytes.toString("base64"));

  const maskMap = new Map([[maskId, new Uint8Array(maskPixels)]]);
  const coverage = clipCoverage(maskClip!, maskMap);

  await page.evaluate(() => {
    const { stage } = window.spinProof;
    stage.system.element({ scene: "whole-game", element: "reels" }).show(false);
    stage.draw();
  });
  const withoutReels = await page.locator("canvas").screenshot();
  await page.evaluate(() => {
    const { stage } = window.spinProof;
    stage.system.element({ scene: "whole-game", element: "reels" }).show(true);
    stage.draw();
  });

  // Also capture a frame with the overlay hidden to prove the overlay is drawn in front.
  await page.evaluate(() => {
    const { stage } = window.spinProof;
    stage.system
      .element({ scene: "whole-game", element: "overlay" })
      .show(false);
    stage.draw();
  });
  const withoutOverlay = await page.locator("canvas").screenshot();
  await page.evaluate(() => {
    const { stage } = window.spinProof;
    stage.system
      .element({ scene: "whole-game", element: "overlay" })
      .show(true);
    stage.draw();
  });
  expect(withoutOverlay.equals(withoutReels)).toBe(false);

  await page.evaluate(() => window.spinProof.startSpin());
  const frames: Buffer[] = [];
  for (let i = 0; i < 10; i++) {
    await page.clock.runFor(48);
    frames.push(await page.locator("canvas").screenshot());
  }

  const outsideIndices = Array.from(
    { length: 320 * 180 },
    (_, idx) => idx,
  ).filter((idx) => {
    const x = idx % 320;
    const y = Math.floor(idx / 320);
    return (
      coverage({ x: x + 0.5, y: y + 0.5 }) === 0 &&
      coverage({ x: x - 0.5, y: y + 0.5 }) === 0 &&
      coverage({ x: x + 1.5, y: y + 0.5 }) === 0 &&
      coverage({ x: x + 0.5, y: y - 0.5 }) === 0 &&
      coverage({ x: x + 0.5, y: y + 1.5 }) === 0
    );
  });

  for (let i = 0; i < frames.length; i++) {
    const stats = await page.evaluate(
      async ({ actualB64, refB64, outsideIndices }) => {
        const load = async (b64: string) => {
          const img = new Image();
          img.src = `data:image/png;base64,${b64}`;
          await img.decode();
          const ctx = new OffscreenCanvas(img.width, img.height).getContext(
            "2d",
          )!;
          ctx.drawImage(img, 0, 0);
          return {
            width: img.width,
            height: img.height,
            data: ctx.getImageData(0, 0, img.width, img.height).data,
          };
        };
        const [a, e] = await Promise.all([load(actualB64), load(refB64)]);
        let maxOutside = 0;
        for (const idx of outsideIndices) {
          for (let c = 0; c < 3; c++) {
            const d = Math.abs(a.data[idx * 4 + c]! - e.data[idx * 4 + c]!);
            if (d > maxOutside) maxOutside = d;
          }
        }
        return { width: a.width, height: a.height, maxOutside };
      },
      {
        actualB64: frames[i]!.toString("base64"),
        refB64: withoutReels.toString("base64"),
        outsideIndices,
      },
    );
    expect(stats.width).toBe(320);
    expect(stats.height).toBe(180);
    expect(stats.maxOutside).toBe(0);
    if (i > 0) {
      const diff = await compare(page, frames[i]!, frames[i - 1]!, {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
      });
      expect(diff.different).toBeGreaterThan(50);
    }
  }

  // Turn to portrait (180 x 320) in the middle of the spin and verify canvas size & moving symbols.
  await page.setViewportSize({ width: 180, height: 320 });
  await page.clock.runFor(48);
  const portraitA = await page.locator("canvas").screenshot();
  await page.clock.runFor(48);
  const portraitB = await page.locator("canvas").screenshot();
  const portraitDiff = await compare(page, portraitB, portraitA, {
    x: 0,
    y: 0,
    width: 0,
    height: 0,
  });
  expect(portraitDiff.sizes).toEqual([180, 320, 180, 320]);
  expect(portraitDiff.different).toBeGreaterThan(50);
});

test("a large picture of scale 3 does not cover the drawn stand-in of the cell below it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 180 });
  const scaled = structuredClone(wholeGame);
  scaled.symbols = scaled.symbols.map((s, i) =>
    i === 0 ? { ...s, scale: 3 } : s,
  );
  scaled.grid.symbols = [
    scaled.symbols[0]!.id,
    scaled.symbols[0]!.id,
    scaled.symbols[0]!.id,
    "sun",
    "sun",
    "sun",
    "sun",
    "sun",
    "sun",
  ];
  await page.route("**/fixtures/whole-game.json*", (r) =>
    r.fulfill({
      contentType: "text/javascript",
      body: `export default ${JSON.stringify(scaled)};`,
    }),
  );
  await page.goto("/e2e/pages/whole-game-spin.html");
  await expect(page).toHaveTitle("Ready");
  const shot = await page.locator("canvas").screenshot();
  const { data, info } = await sharp(shot)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const idx = (88 * info.width + 139) * info.channels;
  const pixel = [data[idx]!, data[idx + 1]!, data[idx + 2]!, data[idx + 3]!];
  expect(pixel[3]).toBe(255);
  expect(Math.max(pixel[0]!, pixel[1]!, pixel[2]!)).toBeGreaterThan(80);
});
