import { describe, expect, it } from "vitest";
import { fallMoves, fallPlan, type Kind, type Move } from "./fall.ts";

// A fall of `cells` takes the root of 2 cells over the gravity of its kind.
const oneCell = {
  light: 192.095,
  hanging: 220.594,
  heavy: 208.969,
  ringing: 215.666,
} as const;

const hits = (moves: readonly Move[]) =>
  fallPlan(moves).map(({ start, hit }) => [start, Number(hit.toFixed(3))]);

const column = (reel: number, kind: Kind = "light", cells = 3): Move[] =>
  [0, 1, 2].map((row) => ({ reel, row, cells, kind }));

describe("fallPlan", () => {
  it.each(Object.entries(oneCell) as [Kind, number][])(
    "drops one cell of a %s symbol",
    (kind, ms) => {
      expect(hits([{ reel: 0, row: 0, cells: 1, kind }])).toEqual([[0, ms]]);
    },
  );

  it("starts a full column from its lowest symbol, 46 ms apart", () => {
    const plan = fallPlan(column(0));
    expect(plan.map(({ row, start }) => [row, start])).toEqual([
      [2, 0],
      [1, 46],
      [0, 92],
    ]);
    expect(plan.map(({ hit }) => Number(hit.toFixed(3)))).toEqual([
      332.718, 378.718, 424.718,
    ]);
  });

  it("starts each reel 26 ms after the one before, for all fifteen cells", () => {
    const moves = [4, 3, 2, 1, 0].flatMap((reel) => column(reel));
    const plan = fallPlan(moves);
    expect(plan).toHaveLength(15);
    expect(
      plan.filter(({ row }) => row === 2).map(({ start }) => start),
    ).toEqual([0, 26, 52, 78, 104]);
    expect(Math.max(...plan.map(({ hit }) => hit))).toBeCloseTo(528.718, 3);
  });

  it("keeps a symbol from catching up with the one below it", () => {
    // Left alone, the light one would hit 29.1 ms after the heavy one below it.
    const plan = fallPlan([
      { reel: 0, row: 0, cells: 1, kind: "light" },
      { reel: 0, row: 1, cells: 1, kind: "heavy" },
    ]);
    expect(plan[1]!.hit).toBeCloseTo(238.969, 3);
    expect(plan[1]!.start).toBeCloseTo(46.875, 2);
  });

  it("leaves out what does not move", () => {
    expect(fallPlan([{ reel: 0, row: 0, cells: 0, kind: "light" }])).toEqual(
      [],
    );
  });
});

describe("fallMoves", () => {
  it("names each cell that moves, with how far and as what", () => {
    const kind = (symbol: string | null) =>
      symbol === "stone" ? "heavy" : "light";
    expect(
      fallMoves(
        [
          ["x", "y", "z"],
          ["a", "b", "c"],
        ],
        [
          ["x", "y", "z"],
          ["stone", "a", "c"],
        ],
        [[1, 1]],
        kind,
      ),
    ).toEqual([
      { reel: 1, row: 0, cells: 1, kind: "heavy" },
      { reel: 1, row: 1, cells: 1, kind: "light" },
    ]);
  });
});
