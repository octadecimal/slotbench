import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { BuiltScene, drawScene, transformPoint } from "@slotbench/scene";
import wholeGame from "@slotbench/scene/fixtures/whole-game.json" with { type: "json" };

for (const layout of ["landscape", "portrait"] as const) {
  test(`the whole game agrees with its ${layout} picture`, async ({ page }) => {
    const size = wholeGame.layouts[layout].size;
    await page.setViewportSize(size);
    await page.goto("/e2e/pages/scene.html?whole-game&symbols");
    await expect(page).toHaveTitle("Ready");
    const ours = await page.locator("canvas").screenshot();
    const reference = await readFile(
      new URL(
        `../../../../libs/shared/scene/fixtures/whole-game-${layout}.png`,
        import.meta.url,
      ),
    );
    const { sprites } = drawScene(BuiltScene.parse(wholeGame), 0, { layout });
    const boxOf = ({
      size: { width, height },
      transform,
    }: (typeof sprites)[number]) => {
      const corners = [
        { x: 0, y: 0 },
        { x: width, y: 0 },
        { x: width, y: height },
        { x: 0, y: height },
      ].map((point) => transformPoint(transform, point));
      return corners;
    };
    const edges = sprites
      .filter(({ opacity }) => opacity > 0)
      .flatMap((sprite) => {
        const corners = boxOf(sprite);
        return corners.map((start, i) => ({
          start,
          end: corners[(i + 1) % 4]!,
        }));
      });
    // The reference repeats the symbol list above and below the grid (extra: true),
    // which Mechanaria does not draw until Slice 8.
    const extraBoxes = sprites
      .filter(({ extra }) => extra)
      .map((sprite) => {
        const corners = boxOf(sprite);
        const xs = corners.map((c) => c.x);
        const ys = corners.map((c) => c.y);
        return {
          x: Math.min(...xs),
          y: Math.min(...ys),
          width: Math.max(...xs) - Math.min(...xs),
          height: Math.max(...ys) - Math.min(...ys),
        };
      });
    const result = await page.evaluate(
      async ({ images, edges, extraBoxes }) => {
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
        let extraPixels = 0;
        let interiorMax = 0;
        let overLimit = 0;
        let worst = {
          x: 0,
          y: 0,
          delta: 0,
          actual: [0, 0, 0],
          expected: [0, 0, 0],
        };
        let total = 0;
        for (let i = 0; i < actual.width * actual.height; i++) {
          const x = (i % actual.width) + 0.5;
          const y = Math.floor(i / actual.width) + 0.5;
          if (
            extraBoxes.some(
              (b) =>
                x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height,
            )
          ) {
            extraPixels++;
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
            if (!nearEdge) {
              interiorMax = Math.max(interiorMax, delta);
              if (delta > 8) overLimit++;
              if (delta > worst.delta) {
                worst = {
                  x,
                  y,
                  delta,
                  actual: [
                    actual.data[i * 4]!,
                    actual.data[i * 4 + 1]!,
                    actual.data[i * 4 + 2]!,
                  ],
                  expected: [
                    expected.data[i * 4]!,
                    expected.data[i * 4 + 1]!,
                    expected.data[i * 4 + 2]!,
                  ],
                };
              }
            }
            total += delta;
          }
        }
        return {
          compared,
          edgePixels,
          extraPixels,
          interiorMax,
          overLimit,
          worst,
          mean: total / (compared * 3),
        };
      },
      {
        images: [ours.toString("base64"), reference.toString("base64")],
        edges,
        extraBoxes,
      },
    );
    expect(result.compared - result.edgePixels).toBeGreaterThan(40_000);
    expect(result.interiorMax).toBeLessThanOrEqual(8);
    expect(result.mean).toBeLessThanOrEqual(1);
  });
}
