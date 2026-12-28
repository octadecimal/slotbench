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
    const mask = await readFile(
      new URL(
        "../../../../libs/shared/scene/fixtures/whole-game/reel-mask.png",
        import.meta.url,
      ),
    );
    const maskAt = sprites.find(({ kind }) => kind === "reels")!.clip!
      .transform;
    const result = await page.evaluate(
      async ({ images, edges, maskAt }) => {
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
        const [actual, expected, mask] = await Promise.all(images.map(pixels));
        if (
          !actual ||
          !expected ||
          !mask ||
          actual.width !== expected.width ||
          actual.height !== expected.height
        ) {
          throw new Error("The two pictures must have the same dimensions.");
        }
        const { a, b, c, d, tx, ty } = maskAt;
        const inMask = new DOMMatrix([a, b, c, d, tx, ty]).inverse();
        const coverage = (x: number, y: number) => {
          const at = inMask.transformPoint({ x, y });
          const u = Math.floor(at.x);
          const v = Math.floor(at.y);
          return u < 0 || v < 0 || u >= mask.width || v >= mask.height
            ? 0
            : mask.data[(v * mask.width + u) * 4]!;
        };
        // The mask is read at its nearest pixel. Where the center of a pixel lies on the
        // border of two different ones, the graphics card may round to the other.
        const betweenMaskPixels = (x: number, y: number) => {
          const near = 1 / 256;
          const own = coverage(x - near, y - near);
          return (
            own !== coverage(x + near, y - near) ||
            own !== coverage(x - near, y + near) ||
            own !== coverage(x + near, y + near)
          );
        };
        let compared = 0;
        let edgePixels = 0;
        let interiorMax = 0;
        let total = 0;
        for (let i = 0; i < actual.width * actual.height; i++) {
          const x = (i % actual.width) + 0.5;
          const y = Math.floor(i / actual.width) + 0.5;
          const nearEdge =
            betweenMaskPixels(x, y) ||
            edges.some(({ start, end }) => {
              const dx = end.x - start.x;
              const dy = end.y - start.y;
              const along = Math.max(
                0,
                Math.min(
                  1,
                  ((x - start.x) * dx + (y - start.y) * dy) /
                    (dx * dx + dy * dy),
                ),
              );
              return (
                Math.hypot(
                  x - start.x - along * dx,
                  y - start.y - along * dy,
                ) <=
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
          edgePixels,
          interiorMax,
          mean: total / (compared * 3),
        };
      },
      {
        images: [ours, reference, mask].map((image) =>
          image.toString("base64"),
        ),
        edges,
        maskAt,
      },
    );
    expect(result.compared - result.edgePixels).toBeGreaterThan(40_000);
    expect(result.interiorMax).toBeLessThanOrEqual(8);
    expect(result.mean).toBeLessThanOrEqual(1);
  });
}
