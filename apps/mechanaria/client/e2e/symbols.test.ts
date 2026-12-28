import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { BuiltScene, clipCoverage, drawScene } from "@slotbench/scene";
import wholeGame from "@slotbench/scene/fixtures/whole-game.json" with { type: "json" };
import wholeGamePictures from "@slotbench/scene/fixtures/whole-game-images.json" with { type: "json" };
import { compare } from "./pictures.ts";
import { holdTime } from "./time.ts";

test("a shadow reaching into a neighboring reel is drawn behind that neighbor's symbol, pixel by pixel", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 180 });
  await page.goto("/e2e/pages/whole-game-spin.html");
  await expect(page).toHaveTitle("Ready");

  // Move reel 0 and reel 1 to different offsets so sym-big's wide shadow on reel 0
  // reaches into reel 1's cell, and verify the pixel color in the overlap is reel 1's
  // symbol (not reel 0's shadow).
  const overlapColor = await page.evaluate(async () => {
    const { stage } = window.spinProof;
    const area = stage.system.element({
      scene: "whole-game",
      element: "reels",
    });
    area.reel(0).move(0, 12);
    area.reel(1).move(0, 24);
    stage.draw();
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    const canvas = document.querySelector("canvas")!;
    const gl = canvas.getContext("webgl2");
    if (!gl) throw new Error("No webgl2");
    const pixel = new Uint8Array(4);
    // Inside window (1, 1), where reel 0's shadow reaches right into reel 1's symbol.
    const x = 114;
    const y = canvas.height - 1 - 106;
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    return [...pixel];
  });
  expect(overlapColor[3]).toBe(255);
  // Reel 1's symbol is opaque and not darkened to black shadow.
  expect(
    Math.max(overlapColor[0]!, overlapColor[1]!, overlapColor[2]!),
  ).toBeGreaterThan(40);
});

test("spinning the whole game with nine windows keeps symbols and shadows inside the mask at ten moments", async ({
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

  // Decode the mask picture in browser to find exact pixels where mask === 0 (outside windows).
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

  // Capture the scene with reels hidden as the exact outside-windows & overlay baseline.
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

  await page.evaluate(() => window.spinProof.startSpin());
  const frames: Buffer[] = [];
  for (let i = 0; i < 10; i++) {
    await page.clock.runFor(48);
    frames.push(await page.locator("canvas").screenshot());
  }

  // Every frame must match the reference outside the nine windows (where mask === 0),
  // and must differ from the previous frame inside the windows (symbols are moving).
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
          return ctx.getImageData(0, 0, img.width, img.height).data;
        };
        const [a, e] = await Promise.all([load(actualB64), load(refB64)]);
        let maxOutside = 0;
        for (const idx of outsideIndices) {
          for (let c = 0; c < 3; c++) {
            const d = Math.abs(a[idx * 4 + c]! - e[idx * 4 + c]!);
            if (d > maxOutside) maxOutside = d;
          }
        }
        return maxOutside;
      },
      {
        actualB64: frames[i]!.toString("base64"),
        refB64: withoutReels.toString("base64"),
        outsideIndices: Array.from(
          { length: 320 * 180 },
          (_, idx) => idx,
        ).filter((idx) => {
          const x = idx % 320;
          const y = Math.floor(idx / 320);
          // Exclude outer 1px edge of mask/overlay transitions.
          return (
            coverage({ x: x + 0.5, y: y + 0.5 }) === 0 &&
            coverage({ x: x - 0.5, y: y + 0.5 }) === 0 &&
            coverage({ x: x + 1.5, y: y + 0.5 }) === 0 &&
            coverage({ x: x + 0.5, y: y - 0.5 }) === 0 &&
            coverage({ x: x + 0.5, y: y + 1.5 }) === 0
          );
        }),
      },
    );
    expect(stats).toBeLessThanOrEqual(8);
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
});

test("a large picture of scale 3 does not cover the drawn stand-in of the cell below it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 180 });
  const scaled = structuredClone(wholeGame);
  scaled.symbols = [
    {
      ...scaled.symbols[0]!,
      scale: 3,
    },
  ];
  // Row 0 has the scale-3 pictured symbol; row 1 has an unpictured built-in symbol ("sun").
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
  // Wait for symbols to draw; the center of row 1 col 1 (x=139, y=88) must show
  // the yellow "sun" stand-in, not the scale-3 picture from row 0.
  const pixel = await page.evaluate(async () => {
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    const canvas = document.querySelector("canvas")!;
    const gl = canvas.getContext("webgl2")!;
    const p = new Uint8Array(4);
    gl.readPixels(
      139,
      canvas.height - 1 - 88,
      1,
      1,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      p,
    );
    return [...p];
  });
  expect(pixel[3]).toBe(255);
  // Stand-in "sun" shape is bright yellow/warm or holds the text/shape color, distinct from background.
  expect(Math.max(pixel[0]!, pixel[1]!, pixel[2]!)).toBeGreaterThan(80);
});
