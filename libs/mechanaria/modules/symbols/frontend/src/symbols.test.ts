import { readFileSync } from "node:fs";
import type { Data, Json } from "mechanaria-engine-core/contract";
import { createModel } from "mechanaria-engine-core/model";
import { createStandInClock } from "mechanaria-engine-core/systems/clock";
import {
  createStandInStage,
  type Box,
  type ClipFact,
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
    readonly clips?: readonly ClipFact[];
    readonly columns?: number;
    readonly portraitRowScale?: number;
  },
) {
  const columns = options?.columns ?? 2;
  const areaOpening = { ...opening, width: columns * 100 };
  const clock = createStandInClock();
  const stage = createStandInStage(clock.system, {
    table: {
      elements: { reels: areaOpening },
      ...(options?.portraitRowScale !== undefined && {
        portrait: {
          elements: { reels: areaOpening },
          reelOpening: {
            ...areaOpening,
            height: areaOpening.height * options.portraitRowScale,
          },
        },
      }),
      reels: {
        element: "reels",
        opening: areaOpening,
        columns,
        rows: 3,
        ...(options?.symbols && { symbols: options.symbols }),
        ...(options?.rest && { rest: options.rest }),
      },
      ...(options?.clips && { clips: options.clips }),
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
  return { clock, model, running, stage, attached, words, shapes, pictures };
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
  expect(shapes(0)).toHaveLength(3);

  model.write("lifecycle", "waiting");
  expect(words(0)).toEqual({});
  expect(pictures(0).every(({ symbol }) => symbol === undefined)).toBe(true);
  expect(shapes(0)).toHaveLength(3);

  // A grid with a problem never shows the rest grid before throwing.
  model.write("lifecycle", "idle");
  expect(() => model.write("shown.grid", [["bad"]])).toThrow("1 reel");
  expect(words(0)).toEqual({});
  expect(pictures(0).every(({ symbol }) => symbol === undefined)).toBe(true);
  model.write("shown.grid", []);

  // When a session starts without a prior round (idle with empty grid), shows the rest grid.
  expect(pictures(0)).toEqual([
    { y: -320, symbol: undefined },
    { y: -240, symbol: undefined },
    { y: -160, symbol: undefined },
    { y: -80, symbol: "cherry" },
    { y: 0, symbol: undefined },
    { y: 80, symbol: "cherry" },
    { y: 160, symbol: "cherry" },
  ]);
  expect(words(0)).toEqual({ 1: "lemon" });
  expect(shapes(0)).toHaveLength(1);

  // Each cell's drawing sits beside its own picture and word from top down.
  const order = attached(0).map((one) =>
    "shapes" in one ? "drawing" : "symbol" in one ? "symbol" : "text",
  );
  expect(order).toEqual(
    Array.from({ length: 7 }, () => ["drawing", "symbol", "text"]).flat(),
  );

  // The first round keeps the rest grid until its own grid is known.
  const resting = pictures(0);
  for (const lifecycle of ["waiting", "presenting"]) {
    model.write("lifecycle", lifecycle);
    expect(pictures(0)).toEqual(resting);
    expect(words(0)).toEqual({ 1: "lemon" });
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
    undefined,
    undefined,
    undefined,
    "cherry",
    undefined,
    undefined,
    "cherry",
  ]);
  expect(words(0)).toEqual({ 2: "bell" });
  expect(shapes(0)).toHaveLength(2);
});

describe("symbol clips", () => {
  const symbolClips: readonly ClipFact[] = [
    {
      name: "land",
      subject: { kind: "symbol", id: "cherry" },
      length: 300,
      repeating: false,
    },
    {
      name: "win",
      subject: { kind: "symbol", id: "cherry" },
      length: 900,
      repeating: false,
    },
    {
      name: "land",
      subject: { kind: "symbol", id: "lemon" },
      length: 250,
      repeating: false,
    },
  ];

  const settle = async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  };

  it("plays each symbol's own clip in a mixed list and supports a single-position call", async () => {
    const { clock, running, stage } = show(
      [
        ["cherry", "lemon", "cherry"],
        ["lemon", "cherry", "lemon"],
      ],
      { cells: area },
      { symbols: ["cherry", "lemon"], clips: symbolClips },
    );
    const events: [string, Data][] = [];
    running.listen((event, data) => events.push([event, data]));

    // Single position call
    const single = running.call("playClip", {
      clip: "land",
      positions: [[0, 1]],
      blend: 60,
      strength: 0.8,
    });
    expect(stage.running.read("playing")).toEqual([
      {
        clip: "land",
        subject: { kind: "symbol", scene: "table", symbol: "lemon" },
        position: { column: 0, row: 1 },
        play: 1,
      },
    ]);
    clock.advance(260);
    await single;
    expect(events.filter(([e]) => e === "clipEnded")).toEqual([
      [
        "clipEnded",
        {
          clip: "land",
          subject: { kind: "symbol", scene: "table", symbol: "lemon" },
          position: { column: 0, row: 1 },
          play: 1,
          reason: "finished",
        },
      ],
    ]);

    // Mixed list: cherry (300 ms) and lemon (250 ms)
    events.length = 0;
    let mixedDone = false;
    void running
      .call("playClip", {
        clip: "land",
        positions: [
          [0, 0],
          [1, 0],
        ],
      })
      .then(() => {
        mixedDone = true;
      });
    clock.advance(260);
    await settle();
    expect(mixedDone).toBe(false);
    expect(events.filter(([e]) => e === "clipEnded")).toHaveLength(1);
    clock.advance(60);
    await settle();
    expect(mixedDone).toBe(true);
    expect(events.filter(([e]) => e === "clipEnded")).toHaveLength(2);
  });

  it("ends at once for a symbol without a picture, one without the clip, an empty cell, an out-of-bounds position, and a moving reel", async () => {
    const { running, stage } = show(
      [
        ["cherry", null, "bell"],
        ["lemon", "cherry", "lemon"],
      ],
      { cells: area },
      { symbols: ["cherry", "lemon"], clips: symbolClips },
    );
    const ended: Data[] = [];
    running.listen((event, data) => {
      if (event === "clipEnded") ended.push(data);
    });
    await running.call("setMoving", { reels: [false, true] });

    await running.call("playClip", {
      clip: "win",
      positions: [
        [0, 2], // unpictured symbol ("bell") -> missing
        [0, 1], // empty cell (null) -> missing
        [5, 0], // outside grid -> refused
        [1, 1], // moving reel -> refused
      ],
    });
    expect(ended.map((e) => [e["position"], e["reason"]])).toEqual([
      [{ column: 0, row: 2 }, "missing"],
      [{ column: 0, row: 1 }, "missing"],
      [{ column: 5, row: 0 }, "refused"],
      [{ column: 1, row: 1 }, "refused"],
    ]);

    // Symbol with picture ("lemon") but without the "win" clip -> missing
    ended.length = 0;
    await running.call("setMoving", { reels: [false, false] });
    await running.call("playClip", {
      clip: "win",
      positions: [[1, 0]],
    });
    expect(ended).toEqual([
      expect.objectContaining({
        clip: "win",
        subject: { kind: "symbol", scene: "table", symbol: "lemon" },
        position: { column: 1, row: 0 },
        reason: "missing",
      }),
    ]);
    expect(stage.running.read("playing")).toEqual([]);
  });

  it("plays one clip without restarting when the same cell is in two wins at once", async () => {
    const { clock, running, stage } = show(
      [
        ["cherry", "cherry", "lemon"],
        ["cherry", "cherry", "lemon"],
      ],
      { cells: area },
      { symbols: ["cherry", "lemon"], clips: symbolClips },
    );
    const started: Data[] = [];
    const ended: Data[] = [];
    running.listen((event, data) => {
      if (event === "clipStarted") started.push(data);
      if (event === "clipEnded") ended.push(data);
    });

    const first = running.call("playClip", {
      clip: "win",
      positions: [
        [0, 0],
        [1, 0],
      ],
    });
    clock.advance(200);
    await settle();
    const second = running.call("playClip", {
      clip: "win",
      positions: [
        [1, 0],
        [1, 1],
      ],
    });
    await settle();
    expect(started).toHaveLength(3);
    expect(
      (stage.running.read("playing") as readonly Data[]).map(
        (p) => p["position"],
      ),
    ).toEqual([
      { column: 0, row: 0 },
      { column: 1, row: 0 },
      { column: 1, row: 1 },
    ]);
    // Duplicate ask for (1, 0) ended at once as refused without restarting the running clip.
    expect(ended).toEqual([
      expect.objectContaining({
        clip: "win",
        position: { column: 1, row: 0 },
        reason: "refused",
      }),
    ]);

    // Original (1, 0) clip finishes at 900 ms (frame 57 = 912 ms), not 1100 ms.
    clock.advance(712);
    await first;
    expect(
      (stage.running.read("playing") as readonly Data[]).map(
        (p) => p["position"],
      ),
    ).toEqual([{ column: 1, row: 1 }]);
    clock.advance(200);
    await second;
    expect(stage.running.read("playing")).toEqual([]);
  });

  it("stops active clips on moving reels when setMoving runs, and on a new grid, but keeps them across lifecycle changes", async () => {
    const { model, running, stage } = show(
      [
        ["cherry", "cherry", "cherry"],
        ["cherry", "cherry", "cherry"],
      ],
      { cells: area },
      { symbols: ["cherry"], clips: symbolClips },
    );
    const ended: Data[] = [];
    running.listen((event, data) => {
      if (event === "clipEnded") ended.push(data);
    });

    const p0 = running.call("playClip", { clip: "win", positions: [[0, 0]] });
    const p1 = running.call("playClip", { clip: "win", positions: [[1, 0]] });
    // Lifecycle change alone does not interrupt active symbol clips.
    model.write("lifecycle", "presenting");
    model.write("lifecycle", "idle");
    expect(stage.running.read("playing")).toHaveLength(2);

    // Reel 0 starts moving -> stops (0, 0) only.
    await running.call("setMoving", { reels: [true, false] });
    await p0;
    expect(ended).toEqual([
      expect.objectContaining({
        position: { column: 0, row: 0 },
        reason: "stopped",
      }),
    ]);
    expect(stage.running.read("playing")).toHaveLength(1);

    // New grid written while (1, 0) plays -> stops (1, 0) cleanly.
    await running.call("setMoving", { reels: [false, false] });
    model.write("shown.grid", [
      ["cherry", "cherry", "cherry"],
      ["lemon", "cherry", "cherry"],
    ]);
    await p1;
    expect(ended).toHaveLength(2);
    expect(ended[1]).toMatchObject({
      position: { column: 1, row: 0 },
      reason: "stopped",
    });
    expect(stage.running.read("playing")).toEqual([]);
  });

  it("ends a win silently on snap with playing empty and lifted cleared at once", async () => {
    const { clock, running, stage } = show(
      [
        ["cherry", "cherry", "cherry"],
        ["cherry", "cherry", "cherry"],
      ],
      { cells: area },
      { symbols: ["cherry"], clips: symbolClips },
    );
    const events: string[] = [];
    running.listen((event) => events.push(event));

    let settled = false;
    void running
      .call("playClip", {
        clip: "win",
        positions: [
          [0, 0],
          [1, 0],
        ],
      })
      .then(() => {
        settled = true;
      });
    expect(stage.running.read("playing")).toHaveLength(2);
    expect(stage.lifted("table")).toEqual([
      { column: 0, row: 0 },
      { column: 1, row: 0 },
    ]);

    events.length = 0;
    stage.running.snap();
    running.snap();
    expect(stage.running.read("playing")).toEqual([]);
    expect(stage.lifted("table")).toEqual([]);
    expect(events).toEqual([]);
    clock.advance(2000);
    await settle();
    expect(events).toEqual([]);
    expect(settled).toBe(false);
  });

  it("publishes a new grid before stopping active clips, and marks all reels moving in setMoving before stopping clips", async () => {
    const { model, running, stage } = show(
      [
        ["cherry", "cherry", "cherry"],
        ["cherry", "cherry", "cherry"],
      ],
      { cells: area },
      { symbols: ["cherry", "lemon"], clips: symbolClips },
    );

    // 1. A listener on stage clipEnded triggered by a grid change sees the NEW symbol ("lemon").
    const p0 = running.call("playClip", { clip: "win", positions: [[0, 0]] });
    let followUp: Promise<Data> | undefined;
    const stop1 = stage.running.listen((event, data) => {
      if (event === "clipEnded" && data["reason"] === "stopped") {
        stop1();
        followUp = running.call("playClip", {
          clip: "land",
          positions: [[0, 0]],
        });
      }
    });
    const startedAfter: Data[] = [];
    const stop2 = running.listen((event, data) => {
      if (event === "clipStarted") startedAfter.push(data);
    });
    model.write("shown.grid", [
      ["lemon", "cherry", "cherry"],
      ["cherry", "cherry", "cherry"],
    ]);
    await p0;
    expect(followUp).toBeDefined();
    expect(startedAfter).toEqual([
      expect.objectContaining({
        clip: "land",
        subject: { kind: "symbol", scene: "table", symbol: "lemon" },
      }),
    ]);
    stop2();
    running.snap();
    stage.running.snap();

    // 2. In setMoving([true, true]), all reels are already marked moving before reel 0's clipEnded fires.
    model.write("shown.grid", [
      ["cherry", "cherry", "cherry"],
      ["cherry", "cherry", "cherry"],
    ]);
    const pReel0 = running.call("playClip", {
      clip: "win",
      positions: [[0, 0]],
    });
    const reel1Ended: Data[] = [];
    const stop3 = stage.running.listen((event, data) => {
      if (event === "clipEnded" && data["reason"] === "stopped") {
        stop3();
        void running.call("playClip", { clip: "land", positions: [[1, 0]] });
      }
    });
    const stop4 = running.listen((event, data) => {
      if (event === "clipEnded" && data["clip"] === "land") {
        reel1Ended.push(data);
      }
    });
    await running.call("setMoving", { reels: [true, true] });
    await pReel0;
    await settle();
    stop4();
    expect(reel1Ended).toEqual([
      expect.objectContaining({
        clip: "land",
        position: { column: 1, row: 0 },
        reason: "refused",
      }),
    ]);
  });

  it("ends every asked position as missing when the symbols module has no cells reference", async () => {
    const { running } = show(
      [
        ["cherry", "cherry", "cherry"],
        ["cherry", "cherry", "cherry"],
      ],
      {},
      { symbols: ["cherry"], clips: symbolClips },
    );
    const ended: Data[] = [];
    running.listen((event, data) => {
      if (event === "clipEnded") ended.push(data);
    });
    await running.call("playClip", {
      clip: "win",
      positions: [
        [0, 0],
        [1, 1],
      ],
    });
    expect(ended).toEqual([
      expect.objectContaining({
        clip: "win",
        position: { column: 0, row: 0 },
        reason: "missing",
      }),
      expect.objectContaining({
        clip: "win",
        position: { column: 1, row: 1 },
        reason: "missing",
      }),
    ]);
  });

  it("stops only pre-existing plays on a grid change, letting new plays started from clipEnded finish", async () => {
    const startGrid = [
      ["cherry", "cherry", "cherry"],
      ["cherry", "cherry", "cherry"],
    ];
    const nextGrid = [
      ["lemon", "lemon", "lemon"],
      ["lemon", "lemon", "lemon"],
    ];
    const clips: ClipFact[] = [
      {
        name: "win",
        subject: { kind: "symbol", id: "cherry" },
        length: 900,
        repeating: false,
      },
      {
        name: "land",
        subject: { kind: "symbol", id: "lemon" },
        length: 300,
        repeating: false,
      },
    ];
    const { clock, model, running, stage } = show(startGrid, undefined, {
      symbols: ["cherry", "lemon"],
      clips,
    });
    const ended: Data[] = [];
    let landDone: Promise<unknown> | undefined;
    stage.running.listen((event, data) => {
      if (event !== "clipEnded") return;
      ended.push(data);
      if (!landDone && data["clip"] === "win" && data["reason"] === "stopped") {
        landDone = Promise.resolve(
          running.call("playClip", {
            clip: "land",
            positions: [
              [0, 0],
              [1, 0],
              [0, 1],
            ],
          }),
        );
      }
    });

    const winDone = running.call("playClip", {
      clip: "win",
      positions: [[0, 0]],
    });
    clock.advance(200);

    // Changing the grid to lemons must stop only the old cherry win play, NOT the new
    // lemon land plays started synchronously from its clipEnded listener at (0,0), (1,0), and (0,1).
    model.write("shown.grid", nextGrid);
    await winDone;

    const active = stage.running.read("playing") as readonly Data[];
    expect(active).toHaveLength(3);
    expect(active.map((p) => p["position"])).toEqual([
      { column: 0, row: 0 },
      { column: 1, row: 0 },
      { column: 0, row: 1 },
    ]);

    clock.advance(320);
    await landDone;
    const landEnds = ended.filter((e) => e["clip"] === "land");
    expect(landEnds).toHaveLength(3);
    for (const end of landEnds) {
      expect(end["reason"]).toBe("finished");
    }
  });
});

it("shows a symbol below the last row from the very first spin on, including during pull-back", () => {
  const { stage, pictures } = show(grid, undefined, {
    symbols: ["cherry", "lemon", "bell", "star"],
  });
  // Before any spin settles, the slot below row 2 (y = 160) already has a symbol.
  expect(pictures(0).at(-1)).toEqual({ y: 160, symbol: "cherry" });
  // On the very first spin, pulling back (distance = -0.14) keeps a symbol below row 2.
  stage.system
    .element(area)
    .reel(0)
    .roll(0.86 * 80, { distance: -0.14 });
  expect(pictures(0).at(-1)?.symbol).toBeDefined();
});

it("keeps the initial edge pictures when a reel with scaled rows starts its first spin", () => {
  const { stage, pictures } = show(grid, undefined, {
    symbols: ["cherry", "lemon", "bell", "star"],
    portraitRowScale: 1.25,
  });
  const reel = stage.system.element(area).reel(0);
  const edges = () => [pictures(0).at(-5)?.symbol, pictures(0).at(-1)?.symbol];
  const initial = edges();
  expect(initial).toEqual(["cherry", "lemon"]);
  reel.roll(0, { distance: 0 });
  expect(edges()).toEqual(initial);
});

it("keeps the edge pictures through landing and into the next spin with scaled rows", () => {
  const { model, stage, pictures } = show(grid, undefined, {
    symbols: ["cherry", "lemon", "bell", "star"],
    portraitRowScale: 1.25,
  });
  const reel = stage.system.element(area).reel(0);
  const edges = () => [pictures(0).at(-5)?.symbol, pictures(0).at(-1)?.symbol];
  reel.roll(0, { distance: 0 });
  model.write("shown.grid", [["star", "star", "bell"], grid[1]!]);
  reel.roll(0, { distance: 12, landsAt: 12 });
  const landed = edges();
  expect(landed).toEqual(["cherry", "cherry"]);
  reel.roll(0, { distance: 12, landsAt: 12, settled: true });
  expect(edges()).toEqual(landed);
  reel.roll(0, { distance: 0 });
  expect(edges()).toEqual(landed);
});

it("attaches every strip slot with its signed grid row so row -1 can be hidden during pull-back", () => {
  const attachedRows: (number | undefined)[] = [];
  const clock = createStandInClock();
  const stage = createStandInStage(clock.system, {
    table: {
      elements: { reels: opening },
      reels: {
        element: "reels",
        opening,
        columns: 2,
        rows: 3,
        symbols: ["cherry", "lemon", "bell", "star"],
      },
    },
  });
  const baseElement = stage.system.element(area);
  const reel0 = baseElement.reel(0);
  const originalAttachSymbol = reel0.attachSymbol.bind(reel0);
  reel0.attachSymbol = (center, row) => {
    attachedRows.push(row);
    return originalAttachSymbol(center, row);
  };
  const model = createModel({
    "shown.grid": { type: "data", start: grid },
    lifecycle: { type: "text", start: "idle" },
  });
  symbols.create({
    settings: { grid: "shown.grid" },
    references: { cells: area },
    model: model.reader,
    word: (key) => key,
    system: <System>() => stage.system as System,
  });
  expect(attachedRows).toEqual([-3, -2, -1, 0, 1, 2, 3]);
});
