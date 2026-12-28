import { expect, it } from "vitest";
import { fitScene } from "./index.ts";

const landscape = { width: 400, height: 200 };
const portrait = { width: 200, height: 400 };
const center = { x: 50, y: 25, width: 300, height: 150 };
const upright = { x: 25, y: 50, width: 150, height: 300 };

it("fills to the safe area and clamps its center against the edges of the picture", () => {
  expect(fitScene(landscape, landscape, center)).toEqual({
    scale: 1,
    x: 0,
    y: 0,
  });
  expect(fitScene({ width: 600, height: 200 }, landscape, center)).toEqual({
    scale: 4 / 3,
    x: (600 - 400 * (4 / 3)) / 2,
    y: (200 - 200 * (4 / 3)) / 2,
  });
  expect(
    fitScene({ width: 400, height: 400 }, landscape, { ...center, x: 0 }),
  ).toEqual({
    scale: 4 / 3,
    x: 0,
    y: (400 - 200 * (4 / 3)) / 2,
  });
  expect(
    fitScene({ width: 400, height: 400 }, portrait, { ...upright, y: 100 }),
  ).toEqual({
    scale: 4 / 3,
    x: (400 - 200 * (4 / 3)) / 2,
    y: 400 - 400 * (4 / 3),
  });
});

it.each([
  [25, 0],
  [125, -25],
  [275, -100],
])(
  "centers a safe area starting at %i and clamps it to %i",
  (start, offset) => {
    expect(
      fitScene({ width: 300, height: 200 }, landscape, {
        x: start,
        y: 0,
        width: 100,
        height: 150,
      }),
    ).toEqual({ scale: 1, x: offset, y: 0 });
    expect(
      fitScene({ width: 200, height: 300 }, portrait, {
        x: 0,
        y: start,
        width: 150,
        height: 100,
      }),
    ).toEqual({ scale: 1, x: 0, y: offset });
  },
);

it.each([landscape, portrait])(
  "keeps the safe area visible at each edge of %j",
  (size) => {
    const width = size.width / 2;
    const height = size.height / 2;
    const areas = [
      { x: width / 2, y: height / 2, width, height },
      { x: 0, y: height / 2, width, height },
      { x: width, y: height / 2, width, height },
      { x: width / 2, y: 0, width, height },
      { x: width / 2, y: height, width, height },
      { x: 0, y: 0, ...size },
    ];
    for (const window of [
      size,
      { width: size.width * 2, height: size.height },
      { width: size.width, height: size.height * 2 },
      { width: 300, height: 300 },
    ]) {
      for (const area of areas) checkFit(window, size, area);
    }
  },
);

it("fits safe areas across reproducible window and scene sizes", () => {
  let seed = 117;
  const random = (max: number) => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * max);
  };
  for (let trial = 0; trial < 1_000; trial++) {
    const size = { width: random(4_000) + 1, height: random(4_000) + 1 };
    const width = random(size.width) + 1;
    const height = random(size.height) + 1;
    checkFit({ width: random(3_000) + 1, height: random(3_000) + 1 }, size, {
      x: random(size.width - width + 1),
      y: random(size.height - height + 1),
      width,
      height,
    });
  }
});

it.each([
  [1600, 900, 1, 0, 0],
  [1800, 900, 1, 100, 0],
  [800, 600, 0.5, 0, 75],
  [800, 800, 0.5, 0, 175],
])(
  "keeps Pocket Lines' original fit at %i by %i",
  (width, height, scale, x, y) => {
    expect(fitScene({ width, height }, { width: 1600, height: 900 })).toEqual({
      scale,
      x,
      y,
    });
  },
);

function checkFit(
  window: typeof landscape,
  size: typeof landscape,
  area: typeof center,
) {
  const { scale, x, y } = fitScene(window, size, area);
  const epsilon = 1e-8;
  expect(scale).toBeGreaterThanOrEqual(
    Math.min(window.width / size.width, window.height / size.height) - epsilon,
  );
  for (const [start, screen, full, safeStart, safeLength] of [
    [x, window.width, size.width, area.x, area.width],
    [y, window.height, size.height, area.y, area.height],
  ] as const) {
    expect(start + safeStart * scale).toBeGreaterThanOrEqual(-epsilon);
    expect(start + (safeStart + safeLength) * scale).toBeLessThanOrEqual(
      screen + epsilon,
    );
    if (full * scale >= screen) {
      expect(start).toBeLessThanOrEqual(epsilon);
      expect(start + full * scale).toBeGreaterThanOrEqual(screen - epsilon);
    } else {
      expect(start).toBeCloseTo((screen - full * scale) / 2, 8);
    }
  }
}
