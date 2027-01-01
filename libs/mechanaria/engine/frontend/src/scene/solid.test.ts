import { describe, expect, it } from "vitest";
import { fitInside, fitPair, gapIn, solidOf, type Solid } from "./solid.ts";

/** A picture of `width` × `height` pixels with the pixels that `filled` names. */
function picture(
  width: number,
  height: number,
  filled: (x: number, y: number) => number | boolean,
) {
  const alpha = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = filled(x, y);
      alpha[(y * width + x) * 4 + 3] =
        value === true ? 255 : value === false ? 0 : value;
    }
  }
  return { data: alpha, width, height };
}

/** A scene pixel each way, where a cell is drawn as large as it is. */
const pixel = { x: 1, y: 1 };

/** The picture with its middle on the middle of its cell, one pixel per scene pixel. */
const centered = (source: ReturnType<typeof picture>): Solid =>
  solidOf(source, {
    a: 1,
    b: 0,
    c: 0,
    d: 1,
    tx: -source.width / 2,
    ty: -source.height / 2,
  });

const square = (size: number) => centered(picture(size, size, () => true));

describe("the solid part of a picture", () => {
  it("leaves out what is at most 30% opaque", () => {
    const soft = centered(
      picture(90, 90, (x) => (x >= 20 && x < 70 ? 255 : 76)),
    );
    // Beside its like at 100, the solid 50 pixels may double.
    expect(
      fitPair(soft, { x: 0, y: 0 }, soft, { x: 100, y: 0 }, 1.2, pixel),
    ).toBe(1.2);
  });

  it("lets a pair grow until they would touch, both by the same", () => {
    // 90 wide, 100 apart: they meet at 100/90, and a scene pixel stays between.
    const size = fitPair(
      square(90),
      { x: 0, y: 0 },
      square(90),
      { x: 100, y: 0 },
      1.2,
      pixel,
    );
    expect(size).toBeGreaterThan(1.08);
    expect(size).toBeLessThanOrEqual(99 / 90);
    expect(
      fitPair(
        square(90),
        { x: 0, y: 0 },
        square(90),
        { x: 0, y: 100 },
        1.2,
        pixel,
      ),
    ).toBeCloseTo(size, 3);
    expect(
      fitPair(
        square(90),
        { x: 0, y: 0 },
        square(90),
        { x: 100, y: 100 },
        1.2,
        pixel,
      ),
    ).toBeCloseTo(size, 3);
  });

  it("keeps a pair that fills its cells, or touches already, at its size", () => {
    const full = square(100);
    expect(
      fitPair(full, { x: 0, y: 0 }, full, { x: 100, y: 0 }, 1.2, pixel),
    ).toBe(1);
  });

  it("keeps 1% of the smaller side of a cell between them, and at least a scene pixel", () => {
    expect(gapIn({ width: 400, height: 380 }, pixel).x).toBeCloseTo(3.8);
    expect(gapIn({ width: 60, height: 90 }, pixel)).toEqual(pixel);
    // The scene pixel is more of the cell's units where the cell is drawn smaller.
    expect(gapIn({ width: 60, height: 90 }, { x: 0.75, y: 0.5 })).toEqual({
      x: 1 / 0.75,
      y: 2,
    });
    const size = fitPair(
      square(90),
      { x: 0, y: 0 },
      square(90),
      { x: 100, y: 0 },
      1.2,
      { x: 4, y: 4 },
    );
    expect(size).toBeGreaterThan(1.06);
    expect(size).toBeLessThanOrEqual(96 / 90);
    // Nearer than the gap at rest, they keep their size and are not made smaller.
    expect(
      fitPair(square(98), { x: 0, y: 0 }, square(98), { x: 100, y: 0 }, 1.2, {
        x: 4,
        y: 4,
      }),
    ).toBe(1);
  });

  it("keeps each direction's own gap", () => {
    const across = fitPair(
      square(90),
      { x: 0, y: 0 },
      square(90),
      { x: 100, y: 0 },
      1.2,
      { x: 4, y: 1 },
    );
    const down = fitPair(
      square(90),
      { x: 0, y: 0 },
      square(90),
      { x: 0, y: 100 },
      1.2,
      { x: 4, y: 1 },
    );
    expect(across).toBeCloseTo(96 / 90, 3);
    expect(down).toBeCloseTo(99 / 90, 3);
  });

  it("goes by the shape row by row and column by column", () => {
    const disc = centered(
      picture(90, 90, (x, y) => Math.hypot(x + 0.5 - 45, y + 0.5 - 45) <= 45),
    );
    // Discs at a corner are far apart, though their boxes would meet.
    expect(
      fitPair(disc, { x: 0, y: 0 }, disc, { x: 100, y: 100 }, 1.2, pixel),
    ).toBe(1.2);
  });

  it("stays inside a box, and keeps its size where it reaches out already", () => {
    const solid = square(90);
    const box = { x: 0, y: 0, width: 300, height: 300 };
    expect(fitInside(solid, { x: 150, y: 150 }, box, 1.2)).toBe(1.2);
    expect(fitInside(solid, { x: 50, y: 150 }, box, 1.2)).toBeCloseTo(
      50 / 45,
      3,
    );
    expect(fitInside(solid, { x: 40, y: 150 }, box, 1.2)).toBe(1);
  });
});
