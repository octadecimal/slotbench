import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import {
  BuiltScene,
  drawScene,
  pixelAt,
  transformPoint,
} from "@slotbench/scene";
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
    const boxAround = (sprite: (typeof sprites)[number]) => {
      const corners = boxOf(sprite);
      const xs = corners.map(({ x }) => x);
      const ys = corners.map(({ y }) => y);
      return {
        left: Math.min(...xs),
        top: Math.min(...ys),
        right: Math.max(...xs),
        bottom: Math.max(...ys),
      };
    };
    const extraBoxes = sprites.filter(({ extra }) => extra).map(boxAround);
    const masked = sprites.filter(({ clip }) => clip);
    const maskedBoxes = masked.map(boxAround);
    // The mask is read at its nearest pixel. Where the center of a pixel of the picture lies on
    // the border of two mask pixels, the graphics card may round to the other one.
    const maskPixel = pixelAt(masked[0]!.clip!.transform);
    const between = 1 / 256;
    const maskBorders = {
      columns: Array.from({ length: size.width }, (_, i) => i + 0.5).filter(
        (x) =>
          maskPixel({ x: x - between, y: 0 }).u !==
          maskPixel({ x: x + between, y: 0 }).u,
      ),
      rows: Array.from({ length: size.height }, (_, i) => i + 0.5).filter(
        (y) =>
          maskPixel({ x: 0, y: y - between }).v !==
          maskPixel({ x: 0, y: y + between }).v,
      ),
    };
    const result = await page.evaluate(
      async ({ images, edges, extraBoxes, maskedBoxes, maskBorders }) => {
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
        let total = 0;
        for (let i = 0; i < actual.width * actual.height; i++) {
          const x = (i % actual.width) + 0.5;
          const y = Math.floor(i / actual.width) + 0.5;
          const inside = (boxes: typeof extraBoxes) =>
            boxes.some(
              ({ left, top, right, bottom }) =>
                x >= left && x < right && y >= top && y < bottom,
            );
          if (inside(extraBoxes)) {
            extraPixels++;
            continue;
          }
          const onMaskBorder =
            (maskBorders.columns.includes(x) || maskBorders.rows.includes(y)) &&
            inside(maskedBoxes);
          const nearEdge =
            onMaskBorder ||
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
          extraPixels,
          interiorMax,
          mean: total / (compared * 3),
        };
      },
      {
        images: [ours.toString("base64"), reference.toString("base64")],
        edges,
        extraBoxes,
        maskedBoxes,
        maskBorders,
      },
    );
    expect(result.compared - result.edgePixels).toBeGreaterThan(40_000);
    expect(result.interiorMax).toBeLessThanOrEqual(8);
    expect(result.mean).toBeLessThanOrEqual(1);
  });
}
