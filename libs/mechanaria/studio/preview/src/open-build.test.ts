import { readFileSync } from "node:fs";
import { mustPass } from "mechanaria-engine-core/contract";
import { checkGame } from "mechanaria-engine-core/document";
import type * as Graph from "mechanaria-engine-core/graph";
import { createStandInAssets } from "mechanaria-engine-core/systems/frontend/assets";
import { createStandInAudio } from "mechanaria-engine-core/systems/frontend/audio";
import { createStandInClock } from "mechanaria-engine-core/systems/clock";
import { createStandInStage } from "mechanaria-engine-core/systems/frontend/stage";
import { checkRecordedRound } from "mechanaria-engine-core/wire";
import type * as PageClock from "mechanaria-engine-frontend/systems/clock";
import type { StageOptions } from "mechanaria-engine-frontend/systems/stage";
import type { SampleRound } from "mechanaria-studio-editing/rounds";
import { afterEach, expect, it, vi } from "vitest";
import { gameNamed, win } from "./builds.test-support.ts";
import { buildsIn } from "./open-build.ts";

/** What there is of a build, as it is taken and let go of. */
const held = vi.hoisted(() => new Set<string>());
const failing = vi.hoisted(() => new Set<string>());
const lastReader = vi.hoisted(() => ({
  current: undefined as { read: (field: string) => unknown } | undefined,
}));
const letGoOf = vi.hoisted(() => (what: string) => {
  held.delete(what);
  if (failing.has(what)) throw new Error(`The ${what} holds on.`);
});

// Only a browser has the real stage. The browser test of the app uses that one.
vi.mock("mechanaria-engine-frontend/systems/stage", () => ({
  createStage({ clock }: StageOptions) {
    held.add("stage");
    return Promise.resolve({
      ...createStandInStage(clock, {}),
      draw() {},
      stop: () => letGoOf("stage"),
    });
  },
}));
vi.mock(
  "mechanaria-engine-frontend/systems/clock",
  async (real: () => Promise<typeof PageClock>) => {
    const { createClock } = await real();
    return {
      createClock() {
        const clock = createClock();
        held.add("clock");
        const stop = () => {
          clock.stop();
          letGoOf("clock");
        };
        return { ...clock, stop };
      },
    };
  },
);
vi.mock(
  "mechanaria-engine-core/graph",
  async (real: () => Promise<typeof Graph>) => {
    const { buildGraph, ...rest } = await real();
    return {
      ...rest,
      buildGraph(parts: Graph.GraphParts) {
        const built = buildGraph(parts);
        if (!built.ok) return built;
        const { reader } = built.value.model;
        lastReader.current = reader;
        const subscribe: typeof reader.subscribe = (fields, listener) => {
          const stop = reader.subscribe(fields, listener);
          held.add("model");
          return () => {
            stop();
            letGoOf("model");
          };
        };
        const model = {
          ...built.value.model,
          reader: { ...reader, subscribe },
        };
        return { ok: true, value: { ...built.value, model } };
      },
    };
  },
);

afterEach(() => {
  failing.clear();
  held.clear();
  vi.restoreAllMocks();
});

const canvas = {
  style: { cssText: "", removeProperty: () => "" },
  remove: () => letGoOf("canvas"),
};
const place = {
  ownerDocument: { createElement: (name: string) => ({ ...canvas, name }) },
  prepend: () => void held.add("canvas"),
} as HTMLElement;
const openIt = () =>
  buildsIn({
    place,
    libraries: [],
    scenes: {},
    load: () => Promise.resolve(createStandInAssets({}).system),
    audio: (game, stage) =>
      Promise.resolve({
        ...createStandInAudio(createStandInClock().system, game.sounds, {
          scenes: game.scenes,
          stage,
        }),
        cut() {},
        level() {},
        startRound() {},
        finishRound() {},
        cutRound() {},
      }),
  })(gameNamed("game"), win, () => {});

it("lets go of all that it took", async () => {
  const build = await openIt();
  expect([...held].sort()).toEqual(["canvas", "clock", "model", "stage"]);
  build.stop();
  expect([...held]).toEqual([]);
});

it("lets go of the rest when a part of it fails to stop, and says so", async () => {
  const heard = vi.spyOn(console, "error").mockReturnValue();
  const build = await openIt();
  failing.add("stage").add("clock");
  build.stop();
  expect([...held]).toEqual([]);
  expect(heard.mock.calls.flat().map(String)).toEqual([
    "Error: The stage holds on.",
    "Error: The clock holds on.",
  ]);
});

it("jumps to each event of a 4-win cascading round and shows that moment's grid", async () => {
  const grids: readonly (readonly (readonly string[])[])[] = [
    [
      ["a", "b"],
      ["a", "c"],
    ],
    [
      ["d", "b"],
      ["e", "c"],
    ],
    [
      ["f", "b"],
      ["g", "c"],
    ],
    [
      ["h", "b"],
      ["i", "c"],
    ],
    [
      ["j", "b"],
      ["k", "c"],
    ],
  ];
  const events: SampleRound["answer"]["round"]["events"][number][] = [
    {
      sequence: 0,
      modePath: ["base"],
      delta: "0",
      runningTotal: "0",
      payload: { kind: "round-started", dimensions: { reels: 2, rows: 2 } },
    },
    {
      sequence: 1,
      modePath: ["base"],
      delta: "0",
      runningTotal: "0",
      payload: { kind: "spin-started" },
    },
    {
      sequence: 2,
      modePath: ["base"],
      delta: "0",
      runningTotal: "0",
      payload: {
        kind: "grid-revealed",
        stops: [0, 0],
        columns: grids[0]!.map((col) => [...col]),
      },
    },
  ];
  let running = 0;
  for (let w = 0; w < 4; w += 1) {
    const evalSeq = events.length;
    events.push({
      sequence: evalSeq,
      modePath: ["base"],
      delta: "0",
      runningTotal: String(running),
      payload: {
        kind: "win-rules-evaluated",
        candidates: [
          {
            id: `win-${w}`,
            ruleId: "line",
            lineId: "top",
            symbolId: grids[w]![0]![0]!,
            positions: [
              [0, 0],
              [1, 0],
            ],
            base: "2000000",
            bonuses: [],
            multiplier: "1",
            amount: "2000000",
            disposition: "accepted",
          },
        ],
      },
    });
    running += 2_000_000;
    events.push({
      sequence: events.length,
      modePath: ["base"],
      delta: "2000000",
      runningTotal: String(running),
      payload: {
        kind: "award-applied",
        id: `win-${w}`,
        requested: "2000000",
      },
    });
    const d0 = events.length;
    events.push({
      sequence: d0,
      modePath: ["base"],
      delta: "0",
      runningTotal: String(running),
      payload: {
        kind: "drawn",
        id: `d-${w}-0`,
        bound: 10,
        value: w,
        rejected: 0,
      },
    });
    const d1 = events.length;
    events.push({
      sequence: d1,
      modePath: ["base"],
      delta: "0",
      runningTotal: String(running),
      payload: {
        kind: "drawn",
        id: `d-${w}-1`,
        bound: 10,
        value: w,
        rejected: 0,
      },
    });
    events.push({
      sequence: events.length,
      modePath: ["base"],
      delta: "0",
      runningTotal: String(running),
      payload: {
        kind: "grid-transformed",
        action: "cascade",
        operation: "cascade",
        before: grids[w]!.map((col) => [...col]),
        after: grids[w + 1]!.map((col) => [...col]),
        positions: [
          [0, 0],
          [1, 0],
        ],
        held: [],
        drawSequences: [d0, d1],
        collected: "0",
      },
    });
  }
  events.push(
    {
      sequence: events.length,
      modePath: ["base"],
      delta: "0",
      runningTotal: String(running),
      payload: { kind: "win-rules-evaluated", candidates: [] },
    },
    {
      sequence: events.length + 1,
      modePath: ["base"],
      delta: "0",
      runningTotal: String(running),
      payload: { kind: "round-completed", reason: "finished" },
    },
  );

  const cascadeGame = mustPass(
    "The cascade game",
    checkGame({
      schemaVersion: 1,
      title: "Four wins",
      math: { identity: "0".repeat(64) },
      scenes: {},
      stage: [],
      frontend: {
        fields: { "shown.grid": { type: "data", start: null } },
        orchestrations: {
          reveal: {
            title: "Show initial grid",
            on: { round: "grid-revealed" },
            do: [
              {
                block: "set",
                field: "shown.grid",
                to: { from: "event.payload.columns" },
              },
            ],
          },
          fall: {
            title: "Show fallen grid",
            on: { round: "grid-transformed" },
            do: [
              {
                block: "set",
                field: "shown.grid",
                to: { from: "event.payload.after" },
              },
            ],
          },
        },
      },
      backend: {},
    }),
  );

  const fourWinRound: SampleRound = {
    id: "four-wins",
    title: "Four wins",
    session: {
      balance: "10000",
      currency: "EUR",
      language: "en",
      rules: {
        betLevels: ["100"],
        minimumSpinMs: 0,
        autoplay: false,
        quickStop: false,
        turbo: false,
      },
    },
    answer: {
      outcome: "settled",
      requestId: "req-four-wins",
      bet: "100",
      balance: "10700",
      round: {
        version: 1,
        streamVersion: 1,
        evaluatorVersion: 8,
        dimensions: { reels: 2, rows: 2 },
        snapshotId: "0".repeat(64),
        seed: [],
        wager: "1000000",
        rules: { cap: null, stepLimit: 100 },
        total: String(running),
        events,
      },
    },
  };

  const build = await buildsIn({
    place,
    libraries: [],
    scenes: {},
    load: () => Promise.resolve(createStandInAssets({}).system),
    audio: (game, stage) =>
      Promise.resolve({
        ...createStandInAudio(createStandInClock().system, game.sounds, {
          scenes: game.scenes,
          stage,
        }),
        cut() {},
        level() {},
        startRound() {},
        finishRound() {},
        cutRound() {},
      }),
  })(cascadeGame, fourWinRound, () => {});

  try {
    // Expected grid after executing events 0 .. step - 1.
    const expectedGridAt = (step: number) => {
      let current: readonly (readonly string[])[] | null = null;
      for (let i = 0; i < step; i += 1) {
        const p = events[i]!.payload;
        if (p.kind === "grid-revealed") current = p.columns as string[][];
        else if (p.kind === "grid-transformed") current = p.after as string[][];
      }
      return current;
    };

    // Jump forward through every event of the 4-win round, then backward through every event.
    const order = [
      ...Array.from({ length: events.length + 1 }, (_, step) => step),
      ...Array.from({ length: events.length + 1 }, (_, i) => events.length - i),
    ];
    for (const step of order) {
      build.jumpTo(step);
      expect(build.now().step).toBe(step);
      expect(lastReader.current?.read("shown.grid")).toEqual(
        expectedGridAt(step),
      );
    }
  } finally {
    build.stop();
  }
});

it("jumps to each event of a round with three open reels and shows that moment's grid", async () => {
  const round = mustPass(
    "The round of opening-six",
    checkRecordedRound(
      JSON.parse(
        readFileSync(
          new URL(
            "../../../games/opening-six/math/rounds/big-win.json",
            import.meta.url,
          ),
          "utf8",
        ),
      ),
    ),
  );
  const { events } = round;
  /** The grid after events 0 .. step - 1. */
  const gridAt = (step: number) => {
    let current: unknown = null;
    for (const { payload } of events.slice(0, step)) {
      if (payload.kind === "grid-revealed") current = payload.columns;
      else if (payload.kind === "grid-transformed") current = payload.after;
    }
    return current;
  };
  const full = (grid: unknown) =>
    (grid as string[][]).filter((reel) => reel.every((id) => id === "top"));
  expect(full(gridAt(events.length))).toHaveLength(3);

  const openingGame = mustPass(
    "The opening game",
    checkGame({
      schemaVersion: 1,
      title: "Three open reels",
      math: { identity: "0".repeat(64) },
      scenes: {},
      stage: [],
      frontend: {
        fields: { "shown.grid": { type: "data", start: null } },
        orchestrations: {
          reveal: {
            title: "Show the landed grid",
            on: { round: "grid-revealed" },
            do: [
              {
                block: "set",
                field: "shown.grid",
                to: { from: "event.payload.columns" },
              },
            ],
          },
          open: {
            title: "Show the opened grid",
            on: { round: "grid-transformed" },
            do: [
              {
                block: "set",
                field: "shown.grid",
                to: { from: "event.payload.after" },
              },
            ],
          },
        },
      },
      backend: {},
    }),
  );
  const build = await buildsIn({
    place,
    libraries: [],
    scenes: {},
    load: () => Promise.resolve(createStandInAssets({}).system),
    audio: (game, stage) =>
      Promise.resolve({
        ...createStandInAudio(createStandInClock().system, game.sounds, {
          scenes: game.scenes,
          stage,
        }),
        cut() {},
        level() {},
        startRound() {},
        finishRound() {},
        cutRound() {},
      }),
  })(
    openingGame,
    {
      id: "three-open",
      title: "Three open reels",
      session: {
        balance: "10000",
        currency: "EUR",
        language: "en",
        rules: {
          betLevels: ["100"],
          minimumSpinMs: 0,
          autoplay: false,
          quickStop: false,
          turbo: false,
        },
      },
      answer: {
        outcome: "settled",
        requestId: "req-three-open",
        bet: "100",
        balance: "10400",
        round,
      },
    },
    () => {},
  );

  try {
    // Forward through every event of the round, then backward through every one.
    const forward = Array.from(
      { length: events.length + 1 },
      (_, step) => step,
    );
    for (const step of [...forward, ...[...forward].reverse()]) {
      build.jumpTo(step);
      expect(build.now().step).toBe(step);
      expect(lastReader.current?.read("shown.grid")).toEqual(gridAt(step));
    }
  } finally {
    build.stop();
  }
});
