import { readFileSync } from "node:fs";
import type { Json } from "mechanaria-engine-core/contract";
import { createModel } from "mechanaria-engine-core/model";
import { createStandInClock } from "mechanaria-engine-core/systems/clock";
import {
  createStandInStage,
  type Box,
} from "mechanaria-engine-core/systems/frontend/stage";
import { describe, expect, it } from "vitest";
import descriptor from "./descriptor.json" with { type: "json" };
import { symbols } from "./index.ts";

const samples = new URL(
  "../../../../engine/core/schemas/samples/valid/",
  import.meta.url,
);
const sample = (path: string) =>
  JSON.parse(readFileSync(new URL(path, samples), "utf8")) as unknown;

/** Two reels of three cells, each 100 wide and 80 high. The middle is at 0, 0. */
const opening = { x: 100, y: 200, width: 200, height: 240 };
const area = { scene: "table", element: "reels" };
const grid = [
  ["cherry", "lemon", "cherry"],
  ["lemon", "bell", "lemon"],
];

function show(
  start: Json = [],
  references: Record<string, typeof area> = { cells: area },
  options?: {
    readonly symbols?: readonly string[];
    readonly rest?: readonly (readonly string[])[];
    readonly lifecycle?: string;
  },
) {
  const clock = createStandInClock();
  const stage = createStandInStage(clock.system, {
    table: {
      elements: { reels: opening },
      reels: {
        element: "reels",
        opening,
        columns: 2,
        rows: 3,
        ...(options?.symbols && { symbols: options.symbols }),
        ...(options?.rest && { rest: options.rest }),
      },
    },
  });
  const model = createModel({
    "shown.grid": { type: "data", start },
    lifecycle: { type: "text", start: options?.lifecycle ?? "idle" },
  });
  const running = symbols.create({
    settings: { grid: "shown.grid" },
    references,
    model: model.reader,
    word: (key) => key,
    // The stage is the one system it asks for.
    system: <System>() => stage.system as System,
  });
  const attached = (column: number) =>
    stage.attached(stage.system.element(area).reel(column));
  /** The words on a reel, with the cell that each is in. Row -3 is one grid above. */
  const words = (column: number) =>
    Object.fromEntries(
      attached(column).flatMap((one) => {
        if (!("text" in one) || !one.text) return [];
        const { x, y, width, height } = one.look.within as Box;
        expect(x + width / 2).toBe(column * 100 - 50);
        return [[Math.floor((y + height / 2 + 120) / 80), one.text]];
      }),
    );
  const shapes = (column: number) =>
    attached(column).flatMap((one) => ("shapes" in one ? one.shapes : []));
  const pictures = (column: number) =>
    attached(column).flatMap((one) =>
      "symbol" in one ? [{ y: one.center.y, symbol: one.symbol }] : [],
    );
  return { model, running, stage, attached, words, shapes, pictures };
}

it("is described as its sample in the core says", () => {
  expect(descriptor).toEqual(sample("frontend/modules/symbols.json"));
});

it("shows the symbol of each cell, and the same once more above", () => {
  const { model, words } = show();
  model.write("shown.grid", grid);
  expect(words(0)).toEqual({
    [-3]: "cherry",
    [-2]: "lemon",
    [-1]: "cherry",
    0: "cherry",
    1: "lemon",
    2: "cherry",
  });
  expect(words(1)).toMatchObject({ [-2]: "bell", 0: "lemon", 1: "bell" });
});

it("draws on the reels only, so that what moves a reel moves its symbols", () => {
  const { stage } = show(grid);
  expect(stage.attached(stage.system.element(area))).toEqual([]);
});

it("follows the model, and leaves nothing of the grid before", () => {
  const { model, words, attached } = show(grid);
  const before = attached(1).length;
  model.write("shown.grid", [grid[1] ?? [], grid[0] ?? []]);
  expect(words(1)).toMatchObject({ 0: "cherry", 1: "lemon", 2: "cherry" });
  expect(attached(1)).toHaveLength(before);
});

it("shows empty places before the first round, and no symbol", () => {
  const { model, words, shapes } = show();
  expect(words(0)).toEqual({});
  const empty = shapes(0);
  // One in each cell and in each copy above, all alike.
  expect(empty).toHaveLength(6);
  expect(new Set(empty.map(({ fill }) => fill)).size).toBe(1);
  model.write("shown.grid", grid);
  expect(shapes(0)).not.toEqual(empty);
  model.write("shown.grid", []);
  expect(shapes(0)).toEqual(empty);
});

it("shows a cell that the math leaves without a symbol as an empty place", () => {
  const { model, words, shapes } = show();
  const [empty] = shapes(0);
  model.write("shown.grid", [["cherry", null, "lemon"], grid[1] ?? []]);
  expect(words(0)).toEqual({
    [-3]: "cherry",
    [-1]: "lemon",
    0: "cherry",
    2: "lemon",
  });
  expect(words(1)).toMatchObject({ 0: "lemon", 1: "bell", 2: "lemon" });
  const looks = shapes(0).map(({ fill }) => fill === empty?.fill);
  expect(looks).toEqual([false, true, false, false, true, false]);
});

it("tells the symbols of the math apart by their shape and by their color", () => {
  const { symbols: ids } = sample("wire/math-facts/pocket-lines.json") as {
    symbols: string[];
  };
  const looks = ids.map((id) => {
    const { shapes } = show([
      [id, id, id],
      [id, id, id],
    ]);
    const [first] = shapes(0);
    return [first?.shape, first?.fill];
  });
  expect(looks.length).toBeGreaterThan(1);
  for (const part of [0, 1]) {
    expect(new Set(looks.map((look) => look[part])).size).toBe(looks.length);
  }
});

describe("a grid that is not one of its reel area", () => {
  it.each([
    ["a reel too few", [["cherry", "lemon", "cherry"]], "1 reel"],
    ["a reel too many", [...grid, grid[0]], "3 reels"],
    ["a reel that is short", [grid[0], ["lemon", "bell"]], "reel 1"],
    ["an id that is no text", [grid[0], ["lemon", 7, "bell"]], "reel 1"],
    ["something else", { reels: 2 }, "no list of reels"],
  ] as [string, Json, string][])(
    "is refused, and nothing of it is drawn: %s",
    (_, wrong, why) => {
      const { model, running, words, shapes } = show(grid);
      expect(() => model.write("shown.grid", wrong)).toThrow(why);
      expect(words(0)).toEqual({});
      expect(shapes(0)).toHaveLength(6);
      expect(() => running.snap()).toThrow(why);
      model.write("shown.grid", grid);
      expect(words(1)).toMatchObject({ 1: "bell" });
    },
  );
});

it("draws the model at once when it snaps", () => {
  const { running, words, attached } = show(grid);
  const before = attached(0);
  running.snap();
  running.snap();
  expect(attached(0)).toEqual(before);
  expect(words(0)).toMatchObject({ 0: "cherry" });
});

it("works without its cells", () => {
  const { model, running } = show([], {});
  model.write("shown.grid", grid);
  running.snap();
});

it("mixes pictured and unpictured symbols in one grid, attaches top down, and uses the rest grid only after loading", () => {
  const rest = [
    ["cherry", "lemon", "cherry"],
    ["lemon", "cherry", "lemon"],
  ];
  const { model, running, words, shapes, pictures, attached } = show(
    [],
    { cells: area },
    {
      symbols: ["cherry"],
      rest,
      lifecycle: "loading",
    },
  );
  // While loading or waiting for an unresolved round, shows empty cells rather than the rest grid.
  expect(words(0)).toEqual({});
  expect(pictures(0).every(({ symbol }) => symbol === undefined)).toBe(true);
  expect(shapes(0)).toHaveLength(6);

  model.write("lifecycle", "waiting");
  expect(words(0)).toEqual({});
  expect(pictures(0).every(({ symbol }) => symbol === undefined)).toBe(true);
  expect(shapes(0)).toHaveLength(6);

  // A grid with a problem never shows the rest grid before throwing.
  model.write("lifecycle", "idle");
  expect(() => model.write("shown.grid", [["bad"]])).toThrow("1 reel");
  expect(words(0)).toEqual({});
  expect(pictures(0).every(({ symbol }) => symbol === undefined)).toBe(true);
  model.write("shown.grid", []);

  // When a session starts without a prior round (idle with empty grid), shows the rest grid.
  expect(pictures(0)).toEqual([
    { y: -320, symbol: "cherry" },
    { y: -240, symbol: undefined },
    { y: -160, symbol: "cherry" },
    { y: -80, symbol: "cherry" },
    { y: 0, symbol: undefined },
    { y: 80, symbol: "cherry" },
  ]);
  expect(words(0)).toEqual({ [-2]: "lemon", 1: "lemon" });
  expect(shapes(0)).toHaveLength(2);

  // Each cell's drawing sits beside its own picture and word from top down.
  const order = attached(0).map((one) =>
    "shapes" in one ? "drawing" : "symbol" in one ? "symbol" : "text",
  );
  expect(order).toEqual(
    Array.from({ length: 6 }, () => ["drawing", "symbol", "text"]).flat(),
  );

  // The first round keeps the rest grid until its own grid is known.
  const resting = pictures(0);
  for (const lifecycle of ["waiting", "presenting"]) {
    model.write("lifecycle", lifecycle);
    expect(pictures(0)).toEqual(resting);
    expect(words(0)).toEqual({ [-2]: "lemon", 1: "lemon" });
  }

  // A round that is taken up again is idle for a moment, and is then drawn afresh.
  running.snap();
  expect(pictures(0).every(({ symbol }) => symbol === undefined)).toBe(true);
  model.write("lifecycle", "idle");
  expect(pictures(0)).toEqual(resting);

  // When a round's grid arrives, replaces the rest grid cell by cell.
  model.write("shown.grid", [
    ["cherry", null, "bell"],
    ["lemon", "cherry", "lemon"],
  ]);
  expect(pictures(0).map(({ symbol }) => symbol)).toEqual([
    "cherry",
    undefined,
    undefined,
    "cherry",
    undefined,
    undefined,
  ]);
  expect(words(0)).toEqual({ [-1]: "bell", 2: "bell" });
  expect(shapes(0)).toHaveLength(4);
});
