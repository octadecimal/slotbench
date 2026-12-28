import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { BuiltScene, clipCoverage, drawScene } from "@slotbench/scene";
import wholeGame from "@slotbench/scene/fixtures/whole-game.json" with { type: "json" };
import wholeGamePictures from "@slotbench/scene/fixtures/whole-game-images.json" with { type: "json" };
import { compare } from "./pictures.ts";
import { holdTime } from "./time.ts";
import { expectWholeGamePicture } from "./whole-game-picture.ts";

for (const layout of ["landscape", "portrait"] as const) {
  test(`reels that have moved by different numbers of cells agree with the ${layout} picture`, async ({
    page,
  }) => {
    await page.setViewportSize(wholeGame.layouts[layout].size);
    // Each reel starts some cells further on, and then moves down by as many.
    const { columns, rows, opening, symbols } = wholeGame.grid;
    const steps = [1, 2, 3];
    const turned = structuredClone(wholeGame);
    turned.grid.symbols = symbols.map((_, place) => {
      const column = place % columns;
      const row = Math.floor(place / columns) + steps[column]!;
      return symbols[(row % rows) * columns + column]!;
    });
    await page.route("**/fixtures/whole-game.json*", (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: `export default ${JSON.stringify(turned)};`,
      }),
    );
    await page.goto("/e2e/pages/whole-game-spin.html");
    await expect(page).toHaveTitle("Ready");
    await page.evaluate(
      ({ steps, cell }) => {
        const { stage } = window.spinProof;
        const area = stage.system.element({
          scene: "whole-game",
          element: "reels",
        });
        for (const [column, step] of steps.entries())
          area.reel(column).move(0, step * cell);
        stage.draw();
      },
      { steps, cell: opening.height / rows },
    );
    await expectWholeGamePicture(page, layout);
  });
}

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
  await page.setViewportSize(wholeGame.layouts.landscape.size);
  const large = wholeGame.symbols[0]!.id;
  let scale = 1;
  await page.route("**/fixtures/whole-game.json*", (route) => {
    const scene = structuredClone(wholeGame);
    const { columns, symbols } = scene.grid;
    scene.grid.symbols = symbols.map((_, i) => (i < columns ? large : "sun"));
    const symbolsOfScene = scene.symbols.map((symbol) =>
      symbol.id === large ? { ...symbol, scale } : symbol,
    );
    return route.fulfill({
      contentType: "text/javascript",
      body: `export default ${JSON.stringify({ ...scene, symbols: symbolsOfScene })};`,
    });
  });
  const { opening, columns, rows } = wholeGame.grid;
  const width = opening.width / columns;
  const height = opening.height / rows;
  // The middle of the center cell lies on its stand-in. Beside the cut corner of that
  // octagon, what is behind it shows.
  const left = opening.x + width;
  const top = opening.y + height;
  const middle = {
    x: left + width / 4,
    y: top + height / 4,
    width: width / 2,
    height: height / 2,
  };
  const corner = { x: left + width / 10, y: top + 7, width: 5, height: 3 };
  const show = async () => {
    await page.goto("/e2e/pages/whole-game-spin.html");
    await expect(page).toHaveTitle("Ready");
    return {
      middle: await page.screenshot({ clip: middle }),
      corner: await page.screenshot({ clip: corner }),
    };
  };
  const small = await show();
  scale = 3;
  const big = await show();
  const none = { x: 0, y: 0, width: 0, height: 0 };
  expect(
    (await compare(page, big.corner, small.corner, none)).different,
  ).toBeGreaterThan(8);
  expect((await compare(page, big.middle, small.middle, none)).different).toBe(
    0,
  );
});
