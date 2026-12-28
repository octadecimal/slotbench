import { readFileSync } from "node:fs";
import { mustPass } from "mechanaria-engine-core/contract";
import { checkGame } from "mechanaria-engine-core/document";
import { engineFields } from "mechanaria-engine-core/engine";
import { gameCheck } from "mechanaria-engine-core/game-check";
import { buildGraph } from "mechanaria-engine-core/graph";
import { checkMathFacts } from "mechanaria-engine-core/math";
import { createStandInClock } from "mechanaria-engine-core/systems/clock";
import { createStandInAudio } from "mechanaria-engine-core/systems/frontend/audio";
import {
  createStandInStage,
  type Box,
} from "mechanaria-engine-core/systems/frontend/stage";
import { createEngine } from "mechanaria-engine-core/walk";
import {
  checkRecordedRound,
  eventsInMinorUnits,
  type RoundAnswer,
} from "mechanaria-engine-core/wire";
import { reels } from "mechanaria-reels-frontend";
import { symbols } from "mechanaria-symbols-frontend";
import { describe, expect, it } from "vitest";
import group from "./group.json" with { type: "json" };
import { reelSet } from "./index.ts";

const samples = new URL(
  "../../../../engine/core/schemas/samples/valid/",
  import.meta.url,
);
const sample = (path: string) =>
  JSON.parse(readFileSync(new URL(path, samples), "utf8")) as unknown;

const roundOf = (name: "win" | "loss") =>
  mustPass(
    name,
    checkRecordedRound(sample(`wire/recorded-round/${name}.json`)),
  );
const rounds = { win: roundOf("win"), loss: roundOf("loss") };
const math = mustPass(
  "The math facts",
  checkMathFacts(sample("wire/math-facts/pocket-lines.json")),
);

const gridOf = (name: keyof typeof rounds) => {
  for (const { payload } of rounds[name].events) {
    if (payload.kind === "grid-revealed") return payload.columns;
  }
  throw new Error("The round has no grid.");
};

const root = { scene: "table", element: "reel-area" };
const scenes = {
  table: {
    grid: { columns: 5, rows: 3 },
    symbols: new Set(),
    elements: [
      {
        id: "reel-area",
        name: "reel area",
        children: [{ id: "reel-cells", name: "cells", children: [] }],
      },
    ],
  },
};

const game = mustPass(
  "The game",
  checkGame({
    schemaVersion: 1,
    title: "Only the reel set",
    math: { identity: math.identity },
    scenes: { table: { revision: "1" } },
    stage: ["table"],
    frontend: {
      children: {
        reelSet: {
          library: group.name,
          version: group.version,
          references: { "reels.root": root, "symbols.root": root },
        },
      },
      orchestrations: Object.fromEntries(
        [
          "round-started",
          "drawn",
          "win-rules-evaluated",
          "award-applied",
          "round-completed",
        ].map((round) => [
          round.replaceAll("-", ""),
          { title: round, on: { round }, nothing: true },
        ]),
      ),
    },
    backend: {},
  }),
);
const libraries = [reels, symbols, reelSet];

/** 160 by 160 for each cell. */
const opening = { x: 0, y: 0, width: 800, height: 480 };

function play() {
  const clock = createStandInClock();
  const stage = createStandInStage(clock.system, {
    table: {
      elements: { "reel-area": opening, "reel-cells": opening },
      reels: { element: "reel-cells", opening, columns: 5, rows: 3 },
    },
  });
  const reported: unknown[] = [];
  const report = (failure: unknown) => void reported.push(failure);
  const graph = mustPass(
    "The graph",
    buildGraph({
      game,
      side: "frontend",
      libraries,
      systems: [clock, stage, createStandInAudio(clock.system, {})],
      engineFields,
      scenes,
      report,
    }),
  );
  const read = (field: string) => graph.model.reader.read(field);
  const area = stage.system.element({ scene: "table", element: "reel-cells" });
  const parts = [0, 1, 2, 3, 4].map((column) => area.reel(column));
  /** The symbols that a player sees when the reels are at rest, from the top. */
  const seen = () =>
    parts.map((part, column) => {
      expect(part.pose).toMatchObject({ x: 0, y: 0 });
      return [0, 1, 2].map((row) => {
        const { x, y } = area.grid.cells[column]?.[row] ?? { x: 0, y: 0 };
        const words = stage.attached(part).flatMap((one) => {
          if (!("text" in one)) return [];
          const box = one.look.within as Box;
          const isHere =
            Math.abs(box.x + box.width / 2 - (x + 80)) < 1 &&
            Math.abs(box.y + box.height / 2 - (y + 80)) < 1;
          return isHere ? [one.text] : [];
        });
        return words.join();
      });
    });
  const target = graph.scope.targets["reelSet"];
  if (!target) throw new Error("There is no reel set.");
  const heard: string[] = [];
  target.running.listen((event) => void heard.push(event));
  const settle = async () => {
    for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
  };
  const frame = async () => {
    clock.advance(16);
    await settle();
  };
  const until = async (isSo: () => boolean) => {
    for (let frames = 0; frames < 500; frames += 1) {
      await settle();
      if (isSo()) return frames;
      await frame();
    }
    throw new Error("This never comes.");
  };
  return {
    graph,
    clock,
    reported,
    report,
    read,
    seen,
    heard,
    running: target.running,
    frame,
    until,
    isMoving: () => parts.some(({ pose }) => pose.y !== 0),
  };
}

function playRound(name: keyof typeof rounds) {
  const played = play();
  const { graph, clock, report, read, until } = played;
  const engine = createEngine({ graph, clock: clock.system, report });
  engine.start({
    balance: "4800",
    currency: "USD",
    language: "en",
    rules: {
      betLevels: ["200"],
      minimumSpinMs: 0,
      autoplay: false,
      turbo: false,
    },
  });
  const answer: RoundAnswer = {
    outcome: "settled",
    requestId: "request-1",
    bet: "200",
    balance: "5000",
    round: rounds[name],
  };
  return {
    ...played,
    engine,
    answer,
    untilIdle: () => until(() => read("lifecycle") === "idle"),
  };
}

const empty = Array.from({ length: 5 }, () => ["", "", ""]);

it("is the sample of the core", () => {
  expect(group).toEqual(sample("frontend/groups/reel-set.json"));
});

it("passes the game check, but for the look that code draws", () => {
  const { contract: clock } = createStandInClock();
  const { contract: stage } = createStandInStage(
    createStandInClock().system,
    {},
  );
  const found = gameCheck({
    game,
    side: "frontend",
    world: {
      libraries,
      systems: [clock.descriptor, stage.descriptor],
      engineFields,
    },
    math,
    scenes,
  });
  expect(found.errors).toEqual([]);
  // A sound is the game's to set, and this one has none.
  expect(found.warnings.map(({ rule, at }) => [rule, at])).toEqual([
    [30, "frontend/children/reelSet/references/reels.spinLoop"],
    [30, "frontend/children/reelSet/references/reels.stopSound"],
    [54, "frontend/children/reelSet"],
    [54, "frontend/children/reelSet"],
  ]);
});

describe.each(["win", "loss"] as const)("the recorded %s", (name) => {
  it("spins and stops on its grid, one event at a time", async () => {
    const { graph, heard, seen, until, isMoving, reported } = play();
    const events = mustPass(
      "The events",
      eventsInMinorUnits(rounds[name], "200"),
    );
    expect(seen()).toEqual(empty);
    for (const event of events) {
      let isDone = false;
      const { phases } = graph.answersTo(event);
      void graph.start(phases).done.then(() => (isDone = true));
      const { kind } = event.payload;
      const frames = await until(() => isDone);
      if (kind === "spin-started") {
        expect(heard).toEqual(["spinning"]);
        expect(isMoving()).toBe(true);
      } else if (kind === "grid-revealed") {
        expect(heard.slice(1)).toEqual([
          ...Array<string>(5).fill("reelStopped"),
          "stopped",
        ]);
        expect(seen()).toEqual(gridOf(name));
      } else expect(frames).toBe(0);
    }
    expect(reported).toEqual([]);
  });

  it("is walked to its end by the engine", async () => {
    const { engine, answer, untilIdle, seen, heard, reported } =
      playRound(name);
    engine.present(answer);
    await untilIdle();
    expect(seen()).toEqual(gridOf(name));
    expect(heard.at(-1)).toBe("stopped");
    expect(reported).toEqual([]);
  });

  it("shows its grid when it is skipped at any frame", async () => {
    const straight = playRound(name);
    straight.engine.present(straight.answer);
    const frames = await straight.untilIdle();
    expect(frames).toBeGreaterThan(20);
    for (let at = 0; at < frames; at += 1) {
      const { engine, answer, frame, seen, heard, read, clock, reported } =
        playRound(name);
      engine.present(answer);
      for (let passed = 0; passed < at; passed += 1) await frame();
      const before = heard.length;
      engine.skip();
      expect(read("lifecycle")).toBe("idle");
      expect(seen()).toEqual(gridOf(name));
      expect(clock.waiting()).toBe(0);
      for (let passed = 0; passed < 5; passed += 1) await frame();
      expect(heard).toHaveLength(before);
      expect(reported).toEqual([]);
    }
  });

  it("can be jumped into at any step, and walked on from there", async () => {
    const { events } = rounds[name];
    const revealed =
      events.findIndex(({ payload }) => payload.kind === "grid-revealed") + 1;
    for (let step = 0; step <= events.length; step += 1) {
      const { engine, answer, seen, untilIdle, isMoving, reported } =
        playRound(name);
      engine.resumeAt(answer, step);
      expect(isMoving()).toBe(false);
      expect(seen()).toEqual(step < revealed ? empty : gridOf(name));
      engine.walkOn();
      await untilIdle();
      expect(seen()).toEqual(gridOf(name));
      expect(reported).toEqual([]);
    }
  });
});

it("spins on the grid of the round before", async () => {
  const { engine, answer, untilIdle, read, until, isMoving } = playRound("win");
  engine.present(answer);
  await untilIdle();
  engine.present({ ...answer, requestId: "request-2", round: rounds.loss });
  await until(isMoving);
  expect(read("shown.grid")).toEqual(gridOf("win"));
  await untilIdle();
  expect(read("shown.grid")).toEqual(gridOf("loss"));
});

it("spins and stops when its own triggers are called", async () => {
  const { running, heard, until, isMoving, seen } = play();
  void running.call("spin");
  await until(() => heard.includes("spinning"));
  expect(isMoving()).toBe(true);
  void running.call("stop");
  await until(() => heard.includes("stopped"));
  expect(isMoving()).toBe(false);
  expect(seen()).toEqual(empty);
});

it("reports a grid that does not fit the scene, and goes on", async () => {
  const { engine, answer, untilIdle, reported, seen, isMoving } =
    playRound("win");
  engine.present({
    ...answer,
    round: {
      ...rounds.win,
      events: rounds.win.events.map((event) =>
        event.payload.kind === "grid-revealed"
          ? {
              ...event,
              payload: {
                ...event.payload,
                columns: event.payload.columns.slice(1),
              },
            }
          : event,
      ),
    },
  });
  await untilIdle();
  expect(String(reported[0])).toContain(
    "The grid has 4 reels, and the scene has 5.",
  );
  expect(isMoving()).toBe(false);
  expect(seen()).toEqual(empty);
});
