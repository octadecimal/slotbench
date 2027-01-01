// Two winners of Sample Six's pictures at their largest, measured pixel by pixel.
import { join } from "node:path";
import { readGameFolder } from "mechanaria-game-folder";
import {
  fitPair,
  gapIn,
  readScene,
  solidOf,
} from "mechanaria-engine-frontend/scene";
import sharp from "sharp";
import { expect, it } from "vitest";
import { scenesOf } from "../src/game-parts.ts";

/** The largest that the list allows, with the breathing. */
const full = 1 + 0.2 + 1.2 * 0.02;

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** The part of the gap between two boxes, in the direction in which they are farther. */
const apart = (one: Box, other: Box, gap: { x: number; y: number }) =>
  Math.max(
    (other.left - one.right) / gap.x,
    (one.left - other.right) / gap.x,
    (other.top - one.bottom) / gap.y,
    (one.top - other.bottom) / gap.y,
  );

it("keeps the solid parts of any two of the sample's winners apart at their largest", async () => {
  const folder = join(
    import.meta.dirname,
    "../../../../libs/mechanaria/games/sample-six",
  );
  const opened = await readGameFolder(folder);
  const base = scenesOf(opened)["pocket-table"]!;
  const pictures = new Map<
    string,
    { data: Uint8ClampedArray; width: number; height: number }
  >();
  for (const { id } of base.document.symbols ?? []) {
    const file = opened.manifest.images[`symbol-${id}`]!.levels[0]!.file;
    const { data, info } = await sharp(join(folder, "assets", file))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    pictures.set(id, {
      data: new Uint8ClampedArray(data),
      width: info.width,
      height: info.height,
    });
  }

  let cut = 0;
  let compared = 0;
  let nearest = Infinity;
  // As the sample draws them, and large enough to nearly fill their cells.
  for (const scale of [0.84, 1.3]) {
    for (const rows of [1, 0.8, 1.25]) {
      const document = structuredClone(base.document);
      for (const symbol of document.symbols ?? []) symbol.scale = scale;
      // Rows of another height need a scene without a mask picture.
      delete document.grid.maskId;
      document.layouts.portrait!.rowScale = rows;
      const scene = readScene(document);
      for (const layout of [scene, scene.portrait!]) {
        // A symbol's transform is in the cell's own units, before the cell is placed.
        const cell = layout.cells[0]!;
        const { width, height } = cell.size;
        const { a, b, c, d } = cell.transform;
        const gap = gapIn(
          { width, height },
          { x: Math.hypot(a, b), y: Math.hypot(c, d) },
        );
        const parts = [...pictures].map(([id, picture]) => {
          const { symbol } = layout.symbols.get(id)!;
          const m = symbol.transform;
          const placed = {
            a: (m.a * symbol.width) / picture.width,
            b: 0,
            c: 0,
            d: (m.d * symbol.height) / picture.height,
            tx: m.tx,
            ty: m.ty,
          };
          /** The solid pixels at the rim, in scene pixels from the cell's middle. */
          const rim: Box[] = [];
          const solid = (x: number, y: number) =>
            x >= 0 &&
            y >= 0 &&
            x < picture.width &&
            y < picture.height &&
            picture.data[(y * picture.width + x) * 4 + 3]! > 0.3 * 255;
          for (let y = 0; y < picture.height; y++) {
            for (let x = 0; x < picture.width; x++) {
              if (!solid(x, y)) continue;
              if (
                solid(x - 1, y) &&
                solid(x + 1, y) &&
                solid(x, y - 1) &&
                solid(x, y + 1)
              )
                continue;
              rim.push({
                left: placed.tx + x * placed.a,
                top: placed.ty + y * placed.d,
                right: placed.tx + (x + 1) * placed.a,
                bottom: placed.ty + (y + 1) * placed.d,
              });
            }
          }
          return { id, solid: solidOf(picture, placed), rim };
        });
        for (const one of parts) {
          for (const other of parts) {
            for (const [across, down] of [
              [1, 0],
              [0, 1],
              [1, 1],
              [-1, 1],
            ] as const) {
              const at = { x: across * width, y: down * height };
              const size = fitPair(
                one.solid,
                { x: 0, y: 0 },
                other.solid,
                at,
                full,
                gap,
              );
              // One that cannot grow is drawn as it is at rest.
              if (size === 1) continue;
              compared++;
              if (size < full) cut++;
              const sized = (rim: readonly Box[], x: number, y: number) =>
                rim.map((box) => ({
                  left: x + box.left * size,
                  top: y + box.top * size,
                  right: x + box.right * size,
                  bottom: y + box.bottom * size,
                }));
              const first = sized(one.rim, 0, 0);
              const second = sized(other.rim, at.x, at.y);
              /** Only what comes this near the other's whole box can matter. */
              const near = (boxes: Box[], to: Box[]) => {
                const all = {
                  left: Math.min(...to.map((box) => box.left)),
                  top: Math.min(...to.map((box) => box.top)),
                  right: Math.max(...to.map((box) => box.right)),
                  bottom: Math.max(...to.map((box) => box.bottom)),
                };
                return boxes.filter((box) => apart(box, all, gap) < 1);
              };
              const candidates = near(second, first);
              for (const a of near(first, second)) {
                for (const b of candidates) {
                  const distance = apart(a, b, gap);
                  if (distance < 1) nearest = Math.min(nearest, distance);
                }
              }
            }
          }
        }
      }
    }
  }
  expect(cut, "some pairs must be held back").toBeGreaterThan(0);
  // Every pair, each way, but for the one that touches at rest.
  expect(compared).toBe(2 * 3 * 2 * 6 * 6 * 4 - 1);
  // Nothing nearer than the gap, but for the last step of the search.
  expect(nearest).toBeGreaterThan(0.99);
});
