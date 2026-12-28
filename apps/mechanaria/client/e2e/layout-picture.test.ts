import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { BuiltScene, drawScene, transformPoint } from "@slotbench/scene";
import wholeGame from "@slotbench/scene/fixtures/whole-game.json" with { type: "json" };

for (const layout of ["landscape", "portrait"] as const) {
  test(`the whole game agrees with its ${layout} picture outside the reel opening`, async ({
    page,
  }) => {
    const size = wholeGame.layouts[layout].size;
    await page.setViewportSize(size);
    await page.goto("/e2e/pages/scene.html?whole-game");
    await expect(page).toHaveTitle("Ready");
    const ours = await page.locator("canvas").screenshot();
    const reference = await readFile(
      new URL(
        `../../../../libs/shared/scene/fixtures/whole-game-${layout}.png`,
        import.meta.url,
      ),
    );
    const { sprites } = drawScene(BuiltScene.parse(wholeGame), 0, { layout });
    const edges = sprites
      .filter(
        ({ opacity, kind }) =>
          opacity > 0 && kind !== "reels" && kind !== "symbolShadow",
      )
      .flatMap(({ size: { width, height }, transform }) => {
        const corners = [
          { x: 0, y: 0 },
          { x: width, y: 0 },
          { x: width, y: height },
          { x: 0, y: height },
        ].map((point) => transformPoint(transform, point));
        return corners.map((start, i) => ({
          start,
          end: corners[(i + 1) % 4]!,
        }));
      });
    // The 150 x 108 opening moves with the portrait reel group (-27.1, 54)
    // and scales by 0.9 from the landscape safe area's origin (20, 10).
    const opening =
      layout === "landscape"
        ? { x: 64, y: 34, width: 150, height: 108 }
        : { x: 22.5, y: 95.6, width: 135, height: 97.2 };
    const result = await page.evaluate(
      async ({ images, opening, edges }) => {
        const pixels = async (image: string) => {
          const picture = new Image();
          picture.src = `data:image/png;base64,${image}`;
          await picture.decode();
          const ctx = new OffscreenCanvas(
            picture.width,
            picture.height,
          ).getContext("2d");
          if (!ctx) throw new Error("No 2D canvas.");
          ctx.drawImage(picture, 0, 0);
          return ctx.getImageData(0, 0, picture.width, picture.height);
        };
        const [actual, expected] = await Promise.all(images.map(pixels));
        if (
          !actual ||
          !expected ||
          actual.width !== expected.width ||
          actual.height !== expected.height
        ) {
          throw new Error("The two pictures must have the same dimensions.");
        }
        let compared = 0;
        let edgePixels = 0;
        let reelPixels = 0;
        let interiorMax = 0;
        let total = 0;
        for (let i = 0; i < actual.width * actual.height; i++) {
          const x = (i % actual.width) + 0.5;
          const y = Math.floor(i / actual.width) + 0.5;
          if (
            x >= opening.x &&
            x < opening.x + opening.width &&
            y >= opening.y &&
            y < opening.y + opening.height
          ) {
            reelPixels++;
            continue;
          }
          const nearEdge = edges.some(({ start, end }) => {
            const dx = end.x - start.x;
            const dy = end.y - start.y;
            const along = Math.max(
              0,
              Math.min(
                1,
                ((x - start.x) * dx + (y - start.y) * dy) / (dx * dx + dy * dy),
              ),
            );
            return (
              Math.hypot(x - start.x - along * dx, y - start.y - along * dy) <=
              1 / 16 + 1e-9
            );
          });
          if (nearEdge) edgePixels++;
          compared++;
          for (let color = 0; color < 3; color++) {
            const index = i * 4 + color;
            const delta = Math.abs(actual.data[index]! - expected.data[index]!);
            if (!nearEdge) interiorMax = Math.max(interiorMax, delta);
            total += delta;
          }
        }
        return {
          compared,
          reelPixels,
          edgePixels,
          interiorMax,
          mean: total / (compared * 3),
        };
      },
      {
        images: [ours.toString("base64"), reference.toString("base64")],
        opening,
        edges,
      },
    );
    console.log(layout, result);
    expect(result.compared - result.edgePixels).toBeGreaterThan(40_000);
    expect(result.interiorMax).toBeLessThanOrEqual(8);
    expect(result.mean).toBeLessThanOrEqual(1);
  });
}
