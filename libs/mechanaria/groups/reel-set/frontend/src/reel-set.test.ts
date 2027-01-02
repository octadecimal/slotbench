import { readFileSync } from "node:fs";
import { defineGroup, mustPass } from "mechanaria-engine-core/contract";
import { checkGame } from "mechanaria-engine-core/document";
import { engineFields } from "mechanaria-engine-core/engine";
import { gameCheck } from "mechanaria-engine-core/game-check";
import { buildGraph } from "mechanaria-engine-core/graph";
import { checkMathFacts } from "mechanaria-engine-core/math";
import { createStandInClock } from "mechanaria-engine-core/systems/clock";
import { createStandInAudio } from "mechanaria-engine-core/systems/frontend/audio";
import { createStandInInput } from "mechanaria-engine-core/systems/frontend/input";
import {
  createStandInStage,
  type Box,
  type ClipFact,
  type ReelGrid,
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
      { id: "tall-picture", name: "tall picture", children: [] },
      { id: "ground-picture", name: "picture beneath", children: [] },
      { id: "figure", name: "figure", children: [] },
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

function play(
  ids: readonly string[] = [],
  upright = false,
  stopAtOnce = false,
  stripPadding?: ReelGrid["stripPadding"],
  clips?: readonly ClipFact[],
  legacyReels = true,
  own: Record<string, unknown> = {},
  tall?: Record<string, unknown>,
) {
  const clock = createStandInClock();
  const stage = createStandInStage(clock.system, {
    table: {
      elements: {
        "reel-area": opening,
        "reel-cells": opening,
        "tall-picture": { ...opening, width: 160, visible: false },
        "ground-picture": { ...opening, width: 160, visible: false },
        figure: { x: 0, y: 500, width: 100, height: 100 },
      },
      portrait: {
        elements: {
          "reel-area": opening,
          "reel-cells": { ...opening, x: 32 },
          "tall-picture": { ...opening, width: 160, visible: false },
          "ground-picture": { ...opening, width: 160, visible: false },
          figure: { x: 0, y: 500, width: 100, height: 100 },
        },
      },
      reels: {
        element: "reel-cells",
        opening,
        columns: 5,
        rows: 3,
        symbols: ids,
        stripPadding,
      },
      ...(clips && { clips }),
    },
  });
  const reported: unknown[] = [];
  const report = (failure: unknown) => void reported.push(failure);
  const testGroup = defineGroup({
    ...group,
    exposes: {
      ...group.exposes,
      ...(stopAtOnce && {
        triggers: {
          ...group.exposes.triggers,
          stopAtOnce: { child: "reels", trigger: "stopAtOnce" },
        },
      }),
    },
  });
  const testGame = legacyReels
    ? mustPass(
        "The legacy game",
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
                references: {
                  "reels.root": root,
                  "symbols.root": root,
                  ...(tall && {
                    "symbols.tall": { scene: "table", element: "tall-picture" },
                    "symbols.tallUnder": {
                      scene: "table",
                      element: "ground-picture",
                    },
                    "symbols.waveFrom": { scene: "table", element: "figure" },
                  }),
                },
                settings: {
                  ...tall,
                  // A short start and one slow bounce, so that a test can say where
                  // a reel is.
                  speed: 28,
                  speedUpMs: 80,
                  knock: "spring",
                  bounce: 0.12,
                  stagger: 120,
                  pullDistance: 0,
                  pullMs: 0,
                  startStagger: 0,
                  minSpinMs: 0,
                  springMs: 180,
                  blurSpeed: 0,
                },
              },
            },
            orchestrations: { ...game.frontend.orchestrations, ...own },
          },
          backend: {},
        }),
      )
    : game;
  const graph = mustPass(
    "The graph",
    buildGraph({
      game: testGame,
      side: "frontend",
      libraries:
        stopAtOnce || legacyReels ? [reels, symbols, testGroup] : libraries,
      systems: [clock, stage, createStandInAudio(clock.system, {})],
      engineFields,
      scenes,
      report,
    }),
  );
  const read = (field: string) => graph.model.reader.read(field);
  const area = stage.system.element({ scene: "table", element: "reel-cells" });
  stage.turn(upright);
  const parts = [0, 1, 2, 3, 4].map((column) => area.reel(column));
  const strip = () =>
    parts.map((part) =>
      stage.attached(part).flatMap((node) => {
        const symbol =
          "symbol" in node
            ? node.symbol
            : "text" in node
              ? node.text
              : undefined;
        if (!symbol) return [];
        const center =
          "center" in node
            ? node.center.y
            : "look" in node
              ? (node.look.within as Box).y +
                (node.look.within as Box).height / 2
              : 0;
        const row = (center + part.pose.y - area.grid.opening.y) / 160;
        return [{ symbol, row }];
      }),
    );
  const visible = () =>
    strip().map((reel) => reel.filter(({ row }) => row > -0.4 && row < 3.4));
  const nodes = () => parts.map((part) => stage.attached(part).length);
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
  target.running.listen((event) => {
    if (
      !legacyReels ||
      (event !== "reelLanded" &&
        event !== "tensionStarted" &&
        event !== "tensionEnded")
    ) {
      heard.push(event);
    }
  });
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
    stage,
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
    visible,
    strip,
    parts,
    nodes,
    turn: (upright: boolean) => stage.turn(upright),
  };
}

function playRound(
  name: keyof typeof rounds,
  ids: readonly string[] = [],
  own: Record<string, unknown> = {},
  tall?: Record<string, unknown>,
) {
  const played = play(ids, false, false, undefined, undefined, true, own, tall);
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
      quickStop: false,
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

/** Where the reels of these tests are `at` ms into a spin, if nothing stops them. */
const way = (at: number) => 0.028 * (at - 80 * (1 - Math.exp(-at / 80)));
/** When they have come `cells` far. */
const arrival = (cells: number) => {
  // No closed form: the time behind full speed is put into itself until it holds.
  let at = cells / 0.028 + 80;
  for (let step = 0; step < 8; step += 1) {
    at = cells / 0.028 + 80 * (1 - Math.exp(-at / 80));
  }
  return at;
};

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

const oldGrid = Array.from({ length: 5 }, () => ["old-0", "old-1", "old-2"]);
const pictureIds = (count: number) =>
  Array.from({ length: count }, (_, i) => `art-${i}`);
const idsOn = (visible: ReturnType<ReturnType<typeof play>["visible"]>) =>
  visible.map((reel) =>
    reel.filter(({ row }) => row > 0 && row < 3).map(({ symbol }) => symbol),
  );

it("ordinary pixel moves carry one repeated grid above a pictured reel", () => {
  const { graph, parts, visible } = play(pictureIds(6));
  graph.model.write("shown.grid", oldGrid);
  const first = parts[0]!;
  first.move(0, 320);
  expect(idsOn(visible())[0]).toEqual(["old-1", "old-2", "old-0"]);
  first.move(0, -160);
  expect(idsOn(visible())[0]).toEqual(["old-1", "old-2"]);
  first.move(0, 640);
  expect(idsOn(visible())[0]).toEqual(["old-0", "old-1"]);
});

it.each([
  [0, 10],
  [18, 12],
] as const)(
  "keeps the padded strip after landing (stop requested after %i frames)",
  async (stopAfter, target) => {
    const { graph, running, frame, until, heard, parts, strip } = play(
      pictureIds(12),
      false,
      true,
      { above: 3, below: 2 },
      undefined,
      true,
    );
    graph.model.write("shown.grid", oldGrid);
    const reel = parts[0]!;
    let aimedAt: number | undefined;
    reel.onRoll((motion) => {
      if (motion && motion !== "move") aimedAt ??= motion.landsAt;
    });
    void running.call("spin");
    for (let step = 0; step < stopAfter; step++) await frame();
    graph.model.write("shown.grid", gridOf("win"));
    void running.call("stop");
    await until(() => heard.includes("reelStopped"));
    expect(aimedAt).toBe(target);
    const edge = () =>
      strip()[0]!
        .filter(({ row }) => row < 0 || row > 3)
        .map(({ symbol }) => symbol);
    const outside =
      target === 10
        ? ["art-0", "art-11", "art-10", "art-6", "art-5"]
        : ["art-2", "art-1", "art-0", "art-8", "art-7"];
    expect(edge()).toEqual(outside);
    await until(() => heard.includes("stopped"));
    void running.call("spin");
    await frame();
    expect(edge()).toEqual(outside);
    await running.call("stopAtOnce");
    expect(edge()).toEqual(outside);
    graph.snap();
    expect(edge()).toEqual(["art-2", "art-1", "art-0", "art-8", "art-7"]);
  },
);

it.each([
  // At speed the first reel has come 4 to 5 cells. It needs 3 more for the grid.
  [{ above: 1, below: 0 }, 8],
  [{ above: 1, below: 2 }, 10],
  [{ above: 4, below: 1 }, 11],
] as const)(
  "lands far enough for the rows around the grid: %o",
  async (padding, target) => {
    const { graph, running, frame, parts } = play(
      pictureIds(12),
      false,
      true,
      padding,
    );
    graph.model.write("shown.grid", gridOf("win"));
    let aimedAt: number | undefined;
    parts[0]!.onRoll((motion) => {
      if (motion && motion !== "move") aimedAt ??= motion.landsAt;
    });
    void running.call("spin");
    void running.call("stop");
    for (let step = 0; step < 20; step++) await frame();
    expect(aimedAt).toBe(target);
  },
);

it("applies a late grid write at rest while the landing keeps its first result", async () => {
  const { graph, running, frame, until, heard, visible } = play(pictureIds(12));
  graph.model.write("shown.grid", gridOf("win"));
  void running.call("spin");
  void running.call("stop");
  for (let step = 0; step < 26; step++) await frame();
  expect(idsOn(visible())[0]).toEqual(gridOf("win")[0]);
  graph.model.write("shown.grid", gridOf("loss"));
  await frame();
  expect(idsOn(visible())[0]).toEqual(gridOf("win")[0]);
  await until(() => heard.includes("reelStopped"));
  expect(idsOn(visible())[0]).toEqual(gridOf("loss")[0]);
});

it("jumps from a moving strip to the round's grid immediately", async () => {
  const { engine, answer, frame, visible, clock } = playRound(
    "win",
    pictureIds(6),
  );
  engine.present(answer);
  for (let step = 0; step < 12; step++) await frame();
  expect(
    visible()
      .flat()
      .some(({ symbol }) => symbol.startsWith("art-")),
  ).toBe(true);
  const revealed = answer.round.events.findIndex(
    ({ payload }) => payload.kind === "grid-revealed",
  );
  expect(revealed).toBeGreaterThan(0);
  engine.jumpTo(revealed + 1);
  expect(idsOn(visible())).toEqual(gridOf("win"));
  expect(clock.waiting()).toBe(0);
});

it.each(["stopAtOnce", "snap"] as const)(
  "shows the current grid immediately on %s",
  async (how) => {
    const { graph, clock, running, visible, frame } = play(
      pictureIds(6),
      false,
      true,
    );
    graph.model.write("shown.grid", oldGrid);
    void running.call("spin");
    for (let step = 0; step < 12; step++) await frame();
    const before = visible();
    graph.model.write("shown.grid", gridOf("loss"));
    expect(visible()).toEqual(before);
    if (how === "snap") graph.snap();
    else await running.call(how);
    expect(clock.waiting()).toBe(0);
    expect(idsOn(visible())).toEqual(gridOf("loss"));
    await frame();
    expect(idsOn(visible())).toEqual(gridOf("loss"));
  },
);

describe.each([false, true])("listed reels (upright: %s)", (upright) => {
  it.each([1, 2, 6, 12])(
    "moves each visible symbol down and introduces all %i pictures from above",
    async (count) => {
      const ids = pictureIds(count);
      const game = play(ids, upright);
      const { graph, running, frame, visible, nodes, heard } = game;
      graph.model.write("shown.grid", oldGrid);
      const countAtStart = nodes();
      let previous = visible();
      expect(idsOn(previous)).toEqual(oldGrid);
      const entered: string[][] = Array.from({ length: 5 }, () => []);
      void running.call("spin");
      for (let step = 1; step <= 60; step++) {
        await frame();
        const now = visible();
        const down = way(step * 16) - way((step - 1) * 16);
        for (const [column, reel] of now.entries()) {
          expect(reel.length).toBeGreaterThanOrEqual(3);
          for (const { symbol, row } of reel) {
            const wasAt = row - down;
            if (wasAt <= -0.4 + 1e-9) entered[column]?.push(symbol);
            else
              expect(
                previous[column]?.find(
                  (one) => Math.abs(one.row - wasAt) < 1e-9,
                )?.symbol,
              ).toBe(symbol);
          }
        }
        previous = now;
        if (step === 20) {
          graph.model.write("shown.grid", gridOf("win"));
          expect(visible()).toEqual(now);
        }
      }
      for (const [column, symbols] of entered.entries()) {
        expect(symbols.length).toBeGreaterThan(count);
        expect(symbols).toEqual(
          symbols.map((_, i) => ids[(column + i) % count]),
        );
      }
      expect(nodes()).toEqual(countAtStart);
      expect(heard).toEqual(["spinning"]);
      game.turn(!upright);
      expect(visible()).toEqual(previous);
      await frame();
      expect(visible()).not.toEqual(previous);
    },
  );
});

it.each([0, 1, 2, 6, 12])(
  "lands continuously with %i pictures and the legacy event times",
  async (count) => {
    const collect = async (
      name: keyof typeof rounds,
      ids: readonly string[],
      upright = false,
      turnAt?: number,
    ) => {
      const { graph, running, visible, frame, heard, reported, turn, parts } =
        play(ids, upright);
      const aimedAt: number[] = [];
      for (const [column, part] of parts.entries()) {
        part.onRoll((motion) => {
          if (motion && motion !== "move" && motion.landsAt !== undefined) {
            aimedAt[column] = motion.landsAt;
          }
        });
      }
      const times: [string, number][] = [];
      let time = 0;
      const tick = async () => {
        time += 16;
        await frame();
        if (time === turnAt) {
          const same = visible();
          turn(!upright);
          expect(visible()).toEqual(same);
        }
      };
      running.listen((event) => {
        if (
          event !== "reelLanded" &&
          event !== "tensionStarted" &&
          event !== "tensionEnded"
        ) {
          times.push([event, time]);
        }
      });
      graph.model.write("shown.grid", oldGrid);
      void running.call("spin");
      const before = [];
      while (time < 256) {
        await tick();
        before.push(visible());
        if (time === 128) {
          graph.model.write("shown.grid", gridOf(name));
          if (ids.length) expect(visible()).toEqual(before.at(-1));
          void running.call("stop");
        }
      }
      expect(before[0]?.[0]?.map(({ symbol }) => symbol)).toEqual(oldGrid[0]);
      if (ids.length)
        expect(
          before
            .at(-1)
            ?.flat()
            .some(({ symbol }) => symbol.startsWith("art-")),
        ).toBe(true);
      const grid = gridOf(name);
      /** Where the reel is `at` ms into the spin. */
      const landingDistance = (at: number, column: number) => {
        const target = aimedAt[column]!;
        const since = at - arrival(target);
        if (since < 0) return Math.min(target, way(at));
        return since < 180
          ? target + 0.12 * Math.sin((Math.PI * since) / 180)
          : target;
      };
      const bounced = new Set<number>();
      while (!heard.includes("stopped") && time < 1500) {
        const previous = visible();
        await tick();
        if (!ids.length) continue;
        for (const [column, reel] of visible().entries()) {
          const since = time - arrival(aimedAt[column]!);
          const down =
            landingDistance(time, column) - landingDistance(time - 16, column);
          expect(reel.length).toBeGreaterThanOrEqual(3);
          for (const { symbol, row } of reel) {
            if (row - down > -0.4 + 1e-9)
              expect(
                previous[column]?.find(
                  (one) => Math.abs(one.row - (row - down)) < 1e-9,
                )?.symbol,
              ).toBe(symbol);
            if (since >= 0 && since < 180 && row < 0) {
              expect(ids).toContain(symbol);
              bounced.add(column);
            }
          }
        }
      }
      if (ids.length) expect(bounced.size).toBe(5);
      expect(idsOn(visible())).toEqual(grid);
      expect(reported).toEqual([]);
      return { before, times };
    };
    const win = await collect("win", pictureIds(count));
    const loss = await collect("loss", pictureIds(count), true);
    if (count > 0) expect(win.before).toEqual(loss.before);
    expect(win.times).toEqual(loss.times);
    if (count === 6) {
      for (const at of [16, 256, 320]) {
        expect(await collect("win", pictureIds(count), false, at)).toEqual(win);
        expect(await collect("loss", pictureIds(count), true, at)).toEqual(
          loss,
        );
      }
    }
    // Reels that repeat their grid stop on a multiple of its rows, so a little later.
    const [one, two, three, four, five] =
      count === 0 ? [592, 704, 800, 912, 1024] : [560, 656, 768, 880, 976];
    expect(win.times).toEqual([
      ["spinning", 240],
      ["reelStopped", one],
      ["reelStopped", two],
      ["reelStopped", three],
      ["reelStopped", four],
      ["reelStopped", five],
      ["stopped", five],
    ]);
  },
);

describe("symbol clips in reel-set", () => {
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
      length: 300,
      repeating: false,
    },
    {
      name: "win",
      subject: { kind: "symbol", id: "lemon" },
      length: 900,
      repeating: false,
    },
  ];

  it("plays the first reel's landing clip while the last reel still spins, refuses clips on moving reels, and keeps stop times identical", async () => {
    const { graph, stage, running, frame, heard, reported } = play(
      ["cherry", "lemon"],
      false,
      false,
      undefined,
      symbolClips,
    );
    const clipStarted: {
      clip: string;
      column: number;
      row: number;
      at: number;
    }[] = [];
    let now = 0;
    const stopTimes: number[] = [];
    let playedWhileLastSpinning = false;
    running.listen((event, data) => {
      if (event === "reelStopped") {
        stopTimes.push(now);
        void running.call("playClip", {
          clip: "land",
          positions: data["positions"] as [number, number][],
        });
      } else if (event === "clipStarted") {
        const pos = data["position"] as { column: number; row: number };
        clipStarted.push({
          clip: data["clip"] as string,
          column: pos.column,
          row: pos.row,
          at: now,
        });
        if (pos.column === 0 && !heard.includes("stopped")) {
          playedWhileLastSpinning = true;
        }
      }
    });

    graph.model.write("shown.grid", gridOf("win"));
    void running.call("spin");
    // Before the first frame: all reels are moving, so a clip request is refused immediately.
    const refusedEvents: Record<string, unknown>[] = [];
    const unlisten = running.listen((event, data) => {
      if (event === "clipEnded" && data["reason"] === "refused") {
        refusedEvents.push(data);
      }
    });
    await running.call("playClip", { clip: "win", positions: [[0, 0]] });
    expect(refusedEvents).toHaveLength(1);

    for (let i = 0; i < 8; i += 1) {
      now += 16;
      await frame();
    }
    void running.call("stop");
    while (!heard.includes("stopped") && now < 2000) {
      now += 16;
      await frame();
      // Right after reel 0 stops, reel 4 is still moving: asking on reel 4 is refused!
      if (stopTimes.length === 1) {
        const before = refusedEvents.length;
        await running.call("playClip", { clip: "win", positions: [[4, 0]] });
        expect(refusedEvents.length).toBe(before + 1);
      }
    }
    unlisten();
    expect(playedWhileLastSpinning).toBe(true);
    // Reel 0's landing clip started at 560 ms while reel 4 did not stop until 976 ms.
    expect(stopTimes).toEqual([560, 656, 768, 880, 976]);
    expect(clipStarted.filter((c) => c.column === 0).map((c) => c.at)).toEqual([
      560, 560, 560,
    ]);
    expect(clipStarted.filter((c) => c.column === 4).map((c) => c.at)).toEqual([
      976, 976, 976,
    ]);
    expect(reported).toEqual([]);
    // Let all landing clips finish cleanly.
    for (let i = 0; i < 25; i += 1) await frame();
    expect(stage.running.read("playing")).toEqual([]);
    expect(stage.lifted("table")).toEqual([]);
  });

  it("stops active win clips immediately when a second spin starts, and handles stopAtOnce mid-landing", async () => {
    const { graph, stage, running, frame, heard, reported } = play(
      ["cherry", "lemon"],
      false,
      true,
      undefined,
      symbolClips,
    );
    graph.model.write("shown.grid", gridOf("win"));
    const endedReasons: [number, string][] = [];
    running.listen((event, data) => {
      if (event === "clipEnded") {
        const pos = data["position"] as { column: number; row: number };
        endedReasons.push([pos.column, data["reason"] as string]);
      }
    });

    // Start a win clip across 5 cells of cherry/lemon, then immediately spin again.
    const winCall = running.call("playClip", {
      clip: "win",
      positions: [
        [0, 0],
        [1, 0],
        [2, 0],
        [3, 0],
        [4, 0],
      ],
    });
    expect(stage.running.read("playing")).toHaveLength(5);
    expect(stage.lifted("table")).toHaveLength(5);

    void running.call("spin");
    await winCall;
    expect(stage.running.read("playing")).toEqual([]);
    expect(stage.lifted("table")).toEqual([]);
    expect(endedReasons).toEqual([
      [0, "stopped"],
      [1, "stopped"],
      [2, "stopped"],
      [3, "stopped"],
      [4, "stopped"],
    ]);

    // Stop reels, wait for reel 0 to land and start its land clip, then stopAtOnce!
    void running.call("stop");
    let reel0Landed = false;
    const stopListener = running.listen((event, data) => {
      if (event === "reelStopped") {
        if (data["reel"] === 0) reel0Landed = true;
        void running.call("playClip", {
          clip: "land",
          positions: data["positions"] as [number, number][],
        });
      }
    });
    while (!reel0Landed) await frame();
    expect(stage.running.read("playing")).toHaveLength(3);
    await running.call("stopAtOnce");
    stopListener();
    // Reel 0's 3 clips kept going + reels 1..4 started 12 more = 15 active land clips.
    expect(stage.running.read("playing")).toHaveLength(15);
    for (let i = 0; i < 25; i += 1) await frame();
    expect(stage.running.read("playing")).toEqual([]);
    expect(heard.includes("stopped")).toBe(true);
    expect(reported).toEqual([]);
  });

  it("starts land clip on reelLanded while the reel is still springing, while still refusing clips on running reels", async () => {
    const { graph, stage, running, frame, heard, reported } = play(
      ["cherry", "lemon"],
      false,
      false,
      undefined,
      symbolClips,
      false, // weighted defaults: 320 ms spring, 280 ms stagger
    );
    let now = 0;
    const landTimes = new Map<number, number>();
    const stopTimes = new Map<number, number>();
    const clipStartTimes = new Map<number, number>();
    const refused: number[] = [];

    running.listen((event, data) => {
      if (event === "reelLanded") {
        const reel = data["reel"] as number;
        landTimes.set(reel, now);
        void running.call("playClip", {
          clip: "land",
          positions: data["positions"] as [number, number][],
        });
      } else if (event === "reelStopped") {
        stopTimes.set(data["reel"] as number, now);
      } else if (event === "clipStarted") {
        const pos = data["position"] as { column: number; row: number };
        if (!clipStartTimes.has(pos.column)) {
          clipStartTimes.set(pos.column, now);
        }
      } else if (event === "clipEnded" && data["reason"] === "refused") {
        const pos = data["position"] as { column: number; row: number };
        refused.push(pos.column);
      }
    });

    graph.model.write("shown.grid", gridOf("win"));
    void running.call("spin");
    for (let i = 0; i < 40; i += 1) {
      now += 16;
      await frame();
    }
    void running.call("stop");

    let testedRunningRefusal = false;
    while (!heard.includes("stopped") && now < 4000) {
      now += 16;
      await frame();
      // Right after reel 0 lands (and is still springing!), reel 4 is still running and must refuse clips.
      if (landTimes.has(0) && !testedRunningRefusal) {
        testedRunningRefusal = true;
        expect(stopTimes.has(0)).toBe(false);
        await running.call("playClip", { clip: "win", positions: [[4, 0]] });
      }
    }

    expect(testedRunningRefusal).toBe(true);
    expect(refused).toEqual([4]);
    // Every reel's land clip started at its exact reelLanded time (a knock's time before reelStopped).
    for (let col = 0; col < 5; col += 1) {
      expect(clipStartTimes.get(col)).toBe(landTimes.get(col));
      expect(stopTimes.get(col)! - landTimes.get(col)!).toBeGreaterThanOrEqual(
        160,
      );
    }
    expect(reported).toEqual([]);
    for (let i = 0; i < 25; i += 1) await frame();
    expect(stage.running.read("playing")).toEqual([]);
  });

  it("leaks no hint of hidden reels in pictures, sounds, times, or darkness before the first hidden symbol enters the opening", async () => {
    const runHidden = async (grid: readonly (readonly string[])[]) => {
      const clock = createStandInClock();
      const stage = createStandInStage(clock.system, {
        table: {
          elements: {
            "reel-area": opening,
            "reel-cells": opening,
            bg: opening,
          },
          reels: {
            element: "reel-cells",
            opening,
            columns: 5,
            rows: 3,
            symbols: ["top", "a", "b", "c", "d", "e"],
          },
        },
      });
      const bank = {
        "reel-spin": { kind: "effect", loops: true, volume: 1 },
        "reel-stop": { kind: "effect", loops: false, volume: 1 },
      } as const;
      const audio = createStandInAudio(clock.system, bank);
      const tensionGame = mustPass(
        "Tension game",
        checkGame({
          schemaVersion: 1,
          title: "Hidden parity",
          math: { identity: math.identity },
          scenes: { table: { revision: "1" } },
          stage: ["table"],
          sounds: {
            "reel-spin": { title: "Spin", kind: "effect", loops: true },
            "reel-stop": { title: "Stop", kind: "effect" },
          },
          frontend: {
            children: {
              reelSet: {
                library: group.name,
                version: group.version,
                references: {
                  "reels.root": root,
                  "symbols.root": root,
                  "reels.background": { scene: "table", element: "bg" },
                  "reels.spinLoop": { sound: "reel-spin" },
                  "reels.stopSound": { sound: "reel-stop" },
                },
                settings: {
                  tensionSymbol: "top",
                  tensionCount: 3,
                  tensionFirstMs: 800,
                  tensionNextMs: 1200,
                  tensionDarken: 0.42,
                },
              },
            },
            orchestrations: game.frontend.orchestrations,
          },
          backend: {},
        }),
      );
      const graph = mustPass(
        "The tension graph",
        buildGraph({
          game: tensionGame,
          side: "frontend",
          libraries,
          systems: [clock, stage, audio],
          engineFields,
          scenes: {
            ...scenes,
            table: {
              ...scenes.table,
              elements: [
                ...scenes.table.elements,
                { id: "bg", name: "background", children: [] },
              ],
            },
          },
          report: () => {},
        }),
      );
      const running = graph.scope.targets["reelSet"]!.running;
      const area = stage.system.element({
        scene: "table",
        element: "reel-cells",
      });
      const parts = Array.from({ length: 5 }, (_, c) => area.reel(c));
      const events: [number, string, unknown][] = [];
      let reel2ResultEntered = false;
      parts[2]!.onRoll((f) => {
        if (
          f &&
          f !== "move" &&
          f.landsAt !== undefined &&
          f.distance + 3 > f.landsAt
        ) {
          reel2ResultEntered = true;
        }
      });
      running.listen((event, data) => {
        events.push([clock.system.now(), event, data]);
      });

      const startGrid = [
        ["a", "b", "c"],
        ["b", "c", "d"],
        ["c", "d", "e"],
        ["d", "e", "a"],
        ["e", "a", "b"],
      ];
      graph.model.write("shown.grid", startGrid);
      void running.call("spin");
      for (let i = 0; i < 36; i += 1) {
        clock.advance(16);
        await Promise.resolve();
      }
      graph.model.write("shown.grid", grid);
      void running.call("stop");

      const frames: {
        readonly t: number;
        readonly shade: number;
        readonly sounds: readonly string[];
        readonly pictures: readonly (readonly {
          readonly y: number;
          readonly symbol: string | undefined;
        }[])[];
        readonly poses: readonly number[];
      }[] = [];

      while (!reel2ResultEntered && clock.system.now() < 4000) {
        clock.advance(16);
        await Promise.resolve();
        if (reel2ResultEntered) break;
        frames.push({
          t: clock.system.now(),
          shade: stage.snapshot().scenes["table"]?.elements["bg"]?.shade ?? 1,
          sounds: [...audio.started()],
          pictures: parts.map((p) =>
            stage
              .attached(p)
              .flatMap((one) =>
                "symbol" in one
                  ? [{ y: one.center.y, symbol: one.symbol }]
                  : [],
              ),
          ),
          poses: parts.map((p) => p.pose.y),
        });
      }
      return {
        frames,
        events: events.filter(([t]) => t <= (frames.at(-1)?.t ?? 0)),
      };
    };

    const tensionHit = await runHidden([
      ["top", "a", "b"],
      ["top", "b", "c"],
      ["top", "c", "d"], // 3rd top on reel 2!
      ["e", "a", "b"],
      ["d", "e", "a"],
    ]);
    const tensionMiss = await runHidden([
      ["top", "a", "b"],
      ["top", "b", "c"],
      ["e", "d", "c"], // no top on reels 2..4!
      ["a", "b", "c"],
      ["b", "c", "d"],
    ]);

    expect(tensionHit.frames.length).toBeGreaterThan(80);
    // Must have entered tension on reel 1 landing before reel 2's result enters the opening.
    expect(tensionHit.frames.some((f) => f.shade < 1)).toBe(true);
    expect(tensionHit.events).toEqual(tensionMiss.events);
    expect(tensionHit.frames).toEqual(tensionMiss.frames);
  });
});

describe("stopped reels keep their landed symbols until the next spin", () => {
  const watchedReels = [0, 2] as const;

  const expectReelAtRestWithResult = (
    column: number,
    expected: readonly (string | null)[],
    parts: ReturnType<typeof play>["parts"],
    visible: ReturnType<typeof play>["visible"],
  ) => {
    expect(parts[column]!.pose.y).toBe(0);
    const cells = visible()[column]!;
    expect(cells).toHaveLength(3);
    cells.forEach((cell, row) => {
      expect(cell.row).toBeCloseTo(row + 0.5, 4);
      expect(cell.symbol.startsWith("art-")).toBe(false);
    });
    expect(idsOn(visible())[column]).toEqual(expected);
  };

  it("keeps first and middle reel symbols at rest in every 16 ms step on normal stop through win until next spin", async () => {
    const played = playRound("win", pictureIds(6));
    const { engine, answer, frame, read, running, parts, visible, isMoving } =
      played;
    const expectedGrid = gridOf("win");
    const stoppedReels = new Set<number>();
    running.listen((event, data) => {
      if (event === "reelStopped") stoppedReels.add(data["reel"] as number);
    });

    engine.present(answer);
    for (let step = 0; step < 300; step += 1) {
      await frame();
      for (const column of watchedReels) {
        if (stoppedReels.has(column)) {
          expectReelAtRestWithResult(
            column,
            expectedGrid[column]!,
            parts,
            visible,
          );
        }
      }
      if (read("lifecycle") === "idle" && stoppedReels.size === 5) break;
    }

    expect(stoppedReels.size).toBe(5);
    expect(read("lifecycle")).toBe("idle");

    // Keep checking in 16 ms steps while idle until the next spin starts.
    for (let idleStep = 0; idleStep < 10; idleStep += 1) {
      await frame();
      for (const column of watchedReels) {
        expectReelAtRestWithResult(
          column,
          expectedGrid[column]!,
          parts,
          visible,
        );
      }
    }

    // Next spin starts: reels begin moving again.
    engine.present({ ...answer, requestId: "request-2", round: rounds.loss });
    await played.until(isMoving);
    expect(isMoving()).toBe(true);
  });

  it("keeps first and middle reel symbols at rest in every 16 ms step on early stop by engine.skip()", async () => {
    const played = playRound("win", pictureIds(6));
    const { engine, answer, frame, read, parts, visible, isMoving } = played;
    const expectedGrid = gridOf("win");

    engine.present(answer);
    for (let step = 0; step < 6; step += 1) await frame();
    expect(isMoving()).toBe(true);

    engine.skip();
    expect(read("lifecycle")).toBe("idle");
    for (const column of watchedReels) {
      expectReelAtRestWithResult(column, expectedGrid[column]!, parts, visible);
    }

    for (let idleStep = 0; idleStep < 10; idleStep += 1) {
      await frame();
      for (const column of watchedReels) {
        expectReelAtRestWithResult(
          column,
          expectedGrid[column]!,
          parts,
          visible,
        );
      }
    }

    // Mutating the grid during/after skip to another symbol makes the check fail.
    played.graph.model.write("shown.grid", gridOf("loss"));
    expect(() =>
      expectReelAtRestWithResult(0, expectedGrid[0]!, parts, visible),
    ).toThrow();
  });

  it("shows the new grid at once without movement on grid-transformed", async () => {
    const played = playRound("win", pictureIds(6));
    const { engine, answer, frame, read, parts, visible, isMoving } = played;
    const afterGrid = gridOf("loss");
    const baseRound = answer.outcome === "settled" ? answer.round : undefined;
    if (!baseRound) throw new Error("expected settled round");
    const winEvalIdx = baseRound.events.findIndex(
      (e) => e.payload.kind === "win-rules-evaluated",
    );
    const drawnEvent = {
      sequence: 0,
      modePath: ["base"],
      delta: "0",
      runningTotal: baseRound.total,
      payload: {
        kind: "drawn" as const,
        id: "refill-0",
        bound: 6,
        value: 0,
        rejected: 0,
      },
    };
    const transformEvent = {
      sequence: 0,
      modePath: ["base"],
      delta: "0",
      runningTotal: baseRound.total,
      payload: {
        kind: "grid-transformed" as const,
        action: "cascade",
        operation: "cascade" as const,
        before: gridOf("win"),
        after: afterGrid,
        positions: [
          [0, 0],
          [0, 1],
          [0, 2],
        ] as [number, number][],
        held: [] as [number, number][],
        drawSequences: [] as number[],
        collected: "0" as const,
      },
    };
    const cascadeRound = {
      ...baseRound,
      events: [
        ...baseRound.events.slice(0, winEvalIdx + 3),
        drawnEvent,
        transformEvent,
        {
          sequence: 0,
          modePath: ["base"],
          delta: "0",
          runningTotal: baseRound.total,
          payload: { kind: "win-rules-evaluated" as const, candidates: [] },
        },
        baseRound.events.at(-1)!,
      ].map((e, sequence) => ({ ...e, sequence })),
    };

    engine.present({ ...answer, round: cascadeRound });
    while (read("lifecycle") !== "idle") {
      await frame();
    }
    expect(isMoving()).toBe(false);
    expect(read("shown.grid")).toEqual(afterGrid);
    for (const column of watchedReels) {
      expectReelAtRestWithResult(column, afterGrid[column]!, parts, visible);
    }
  });

  /**
   * The winning round, with reels that land on the losing grid and then exchange it
   * for the winning one.
   */
  function openingRound(answer: RoundAnswer) {
    if (answer.outcome !== "settled") throw new Error("expected settled round");
    const round = answer.round;
    const events = round.events.flatMap((event) =>
      event.payload.kind === "grid-revealed"
        ? [
            {
              ...event,
              payload: { ...event.payload, columns: gridOf("loss") },
            },
            {
              ...event,
              payload: {
                kind: "grid-transformed" as const,
                action: "open",
                operation: "expand" as const,
                before: gridOf("loss"),
                after: gridOf("win"),
                positions: [] as [number, number][],
                held: [] as [number, number][],
                drawSequences: [] as number[],
                collected: "0" as const,
              },
            },
          ]
        : [event],
    );
    return {
      ...round,
      events: events.map((event, sequence) => ({ ...event, sequence })),
    };
  }

  /** Plays it and says when the last reel stood, the grid changed and the round ended. */
  async function timesOf(
    opens: boolean,
    own: Record<string, unknown> = {},
  ): Promise<{ stood: number; changed: number; ended: number }> {
    const played = playRound("win", pictureIds(6), own);
    const { engine, answer, frame, read, isMoving, clock } = played;
    if (answer.outcome !== "settled") throw new Error("expected settled round");
    engine.present(opens ? { ...answer, round: openingRound(answer) } : answer);
    let stood = 0;
    let changed = 0;
    let moved = false;
    while (read("lifecycle") !== "idle") {
      await frame();
      if (isMoving()) {
        moved = true;
        stood = 0;
      } else if (moved && !stood) stood = clock.system.now();
      if (!changed && sameGrid(read("shown.grid"), gridOf("win"))) {
        changed = clock.system.now();
      }
    }
    return { stood, changed, ended: clock.system.now() };
  }
  const sameGrid = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);

  it("exchanges the grid for an opening as soon as the reels stand, and takes no longer", async () => {
    const opened = await timesOf(true);
    expect(opened.changed).toBeGreaterThanOrEqual(opened.stood);
    expect(opened.changed - opened.stood).toBeLessThanOrEqual(16);
    const plain = await timesOf(false);
    expect(opened.ended).toBe(plain.ended);
  });

  it("lets a game's own step before the opening delay it", async () => {
    const opened = await timesOf(true, {
      tap: {
        title: "Tap before the reels open",
        on: { round: "grid-transformed" },
        phase: "before",
        do: [{ block: "wait-for-time", ms: 500 }],
      },
    });
    expect(opened.changed - opened.stood).toBeGreaterThanOrEqual(500);
    expect(opened.changed - opened.stood).toBeLessThanOrEqual(532);
  });

  it("lands in the opened grid on a press during the step before it", async () => {
    const played = playRound("win", pictureIds(6), {
      tap: {
        title: "Tap before the reels open",
        on: { round: "grid-transformed" },
        phase: "before",
        do: [{ block: "wait-for-time", ms: 5_000 }],
      },
    });
    const { engine, answer, frame, read, until } = played;
    engine.present({ ...answer, round: openingRound(answer) });
    await until(() => sameGrid(read("shown.grid"), gridOf("loss")));
    for (let frames = 0; frames < 90; frames += 1) await frame();
    expect(read("shown.grid")).toEqual(gridOf("loss"));
    engine.skip();
    await until(() => read("lifecycle") === "idle");
    expect(read("shown.grid")).toEqual(gridOf("win"));
  });

  /** A step of a game's own, about as long as a figure that taps a reel. */
  const tap = {
    tap: {
      title: "Tap before the reels open",
      on: { round: "grid-transformed" },
      phase: "before",
      do: [{ block: "wait-for-time", ms: 700 }],
    },
  };

  it("shows the grid of the moment after a reload at each step, and goes on to the opened one", async () => {
    const length = openingRound(playRound("win").answer).events.length;
    for (let step = 0; step <= length; step += 1) {
      const played = playRound("win", [], tap);
      const { engine, answer, seen, untilIdle, reported } = played;
      const opened = { ...answer, round: openingRound(answer) };
      const at = (kind: string) =>
        opened.round.events.findIndex(({ payload }) => payload.kind === kind);
      engine.resumeAt(opened, step);
      if (step > at("grid-revealed")) {
        expect(seen()).toEqual(
          gridOf(step > at("grid-transformed") ? "win" : "loss"),
        );
      }
      engine.walkOn();
      await untilIdle();
      expect(seen()).toEqual(gridOf("win"));
      expect(reported).toEqual([]);
    }
  });

  it("shows the grid of the moment at a jump to each event of a round with three open reels", async () => {
    const opened = gridOf("loss").map((reel, at) =>
      at >= 1 && at <= 3 ? reel.map(() => "cherry") : reel,
    );
    const threeOpen = (answer: RoundAnswer) => {
      const round = openingRound(answer);
      return {
        ...round,
        events: round.events.map((event) =>
          event.payload.kind === "grid-transformed"
            ? { ...event, payload: { ...event.payload, after: opened } }
            : event,
        ),
      };
    };
    const length = threeOpen(playRound("win").answer).events.length;
    for (let step = 1; step <= length; step += 1) {
      const played = playRound("win", []);
      const { engine, answer, seen, untilIdle, reported } = played;
      const round = threeOpen(answer);
      const at = (kind: string) =>
        round.events.findIndex(({ payload }) => payload.kind === kind);
      engine.present({ ...answer, round });
      engine.jumpTo(step);
      if (step > at("grid-revealed")) {
        expect(seen()).toEqual(
          step > at("grid-transformed") ? opened : gridOf("loss"),
        );
      }
      engine.walkOn();
      await untilIdle();
      expect(seen()).toEqual(opened);
      expect(reported).toEqual([]);
    }
  });

  /** The winning round, with three reels that open into cherries. */
  const cherries = gridOf("loss").map((reel, at) =>
    at >= 1 && at <= 3 ? reel.map(() => "cherry") : reel,
  );
  function playCherries(waveMs: number) {
    const played = playRound(
      "win",
      pictureIds(6),
      {},
      {
        tallSymbol: "cherry",
        waveMs,
      },
    );
    const round = openingRound(played.answer);
    const events = round.events.map((event) =>
      event.payload.kind === "grid-transformed"
        ? { ...event, payload: { ...event.payload, after: cherries } }
        : event,
    );
    const opening = events.findIndex(
      ({ payload }) => payload.kind === "grid-transformed",
    );
    const reel = (column: number) =>
      played.stage.system
        .element({ scene: "table", element: "reel-cells" })
        .reel(column);
    /** How far the tall picture of each reel has risen, if it has one. */
    const rises = () =>
      [0, 1, 2, 3, 4].map(
        (column) =>
          played.stage
            .attached(reel(column))
            .flatMap((one) => ("tall" in one ? [one.state?.rise] : []))[0],
      );
    const opened = {
      ...played.answer,
      round: { ...round, events },
    } as RoundAnswer;
    return { ...played, opened, opening, rises };
  }

  it.each([
    ["all at once", 0],
    ["one after another", 500],
  ])(
    "calls the reels open %s, and counts the lines when the last one stands",
    async (_, waveMs) => {
      const played = playCherries(waveMs);
      const { engine, opened, opening, rises, read, frame, until } = played;
      engine.present(opened);
      await until(() => rises()[1] !== undefined);
      let frames = 0;
      let apart = false;
      while (
        rises()
          .slice(1, 4)
          .some((rise) => rise !== 1)
      ) {
        // Until then the model has the grid that landed, and no line is counted.
        expect(read("shown.grid")).toEqual(gridOf("loss"));
        expect(read("round.cursor")).toBeLessThanOrEqual(opening);
        apart ||= new Set(rises().slice(1, 4)).size > 1;
        await frame();
        frames += 1;
      }
      expect(apart).toBe(waveMs > 0);
      expect(frames * 16).toBeGreaterThanOrEqual(480);
      await until(() => read("lifecycle") === "idle");
      expect(read("shown.grid")).toEqual(cherries);
      expect(rises()).toEqual([undefined, 1, 1, 1, undefined]);
      expect(played.reported).toEqual([]);
    },
  );

  it("shows three open reels standing on a press between two openings", async () => {
    const played = playCherries(500);
    const { engine, opened, rises, read, until } = played;
    engine.present(opened);
    await until(
      () => rises().filter((rise) => rise !== undefined).length === 1,
    );
    engine.skip();
    await until(() => read("lifecycle") === "idle");
    expect(read("shown.grid")).toEqual(cherries);
    expect(rises()).toEqual([undefined, 1, 1, 1, undefined]);
  });

  /** Plays three open reels to the end, and gets the round that follows them. */
  async function afterThreeOpen(next: "one" | "three" | "none" | "landed") {
    const played = playCherries(0);
    const { engine, answer, opened, rises, untilIdle } = played;
    engine.present(opened);
    await untilIdle();
    expect(rises()).toEqual([undefined, 1, 1, 1, undefined]);
    const oneOpen = gridOf("loss").map((reel, at) =>
      at === 0 ? reel.map(() => "cherry") : reel,
    );
    const opening = openingRound(answer);
    const round = {
      one: {
        ...opening,
        events: opening.events.map((event) =>
          event.payload.kind === "grid-transformed"
            ? { ...event, payload: { ...event.payload, after: oneOpen } }
            : event,
        ),
      },
      three: opened.outcome === "settled" ? opened.round : opening,
      none: rounds.loss,
      // A whole reel of the symbol that can open, with nothing that opens it.
      landed: {
        ...rounds.loss,
        events: rounds.loss.events.map((event) =>
          event.payload.kind === "grid-revealed"
            ? { ...event, payload: { ...event.payload, columns: cherries } }
            : event,
        ),
      },
    }[next];
    return { ...played, next: { ...answer, requestId: "request-2", round } };
  }

  it.each([
    ["one", [1, undefined, undefined, undefined, undefined]],
    ["three", [undefined, 1, 1, 1, undefined]],
    ["none", [undefined, undefined, undefined, undefined, undefined]],
    ["landed", [undefined, undefined, undefined, undefined, undefined]],
  ] as const)(
    "shows after a skip what the next round shows at its end: %s open",
    async (kind, expected) => {
      const straight = await afterThreeOpen(kind);
      straight.engine.present(straight.next);
      await straight.untilIdle();
      expect(straight.rises()).toEqual(expected);
      const skipped = await afterThreeOpen(kind);
      skipped.engine.present(skipped.next);
      for (let frames = 0; frames < 20; frames += 1) await skipped.frame();
      expect(skipped.read("lifecycle")).toBe("presenting");
      skipped.engine.skip();
      for (let frames = 0; frames < 60; frames += 1) await skipped.frame();
      expect(skipped.rises()).toEqual(expected);
      expect(skipped.reported).toEqual([]);
    },
  );

  it("keeps the older open reels at a jump only until the new grid", async () => {
    const { engine, next, rises } = await afterThreeOpen("one");
    const at = (kind: string) =>
      next.round.events.findIndex(({ payload }) => payload.kind === kind);
    engine.present(next);
    for (const [step, expected] of [
      [at("grid-revealed"), [undefined, 1, 1, 1, undefined]],
      [at("grid-revealed") + 1, Array(5).fill(undefined)],
      [at("grid-transformed") + 1, [1, ...Array<undefined>(4)]],
      [at("grid-revealed"), [undefined, 1, 1, 1, undefined]],
    ] as const) {
      engine.jumpTo(step);
      expect(rises()).toEqual(expected);
    }
  });

  it("shows no tall picture after a reload to the landing, and a standing one after it", async () => {
    const length = playCherries(500).opening + 3;
    for (let step = 1; step <= length; step += 1) {
      const played = playCherries(500);
      const { engine, opened, opening, rises, untilIdle, reported } = played;
      engine.resumeAt(opened, step);
      if (step <= opening) {
        expect(rises().every((rise) => rise === undefined)).toBe(true);
      } else expect(rises()).toEqual([undefined, 1, 1, 1, undefined]);
      engine.walkOn();
      await untilIdle();
      expect(rises()).toEqual([undefined, 1, 1, 1, undefined]);
      expect(reported).toEqual([]);
    }
  });

  it("opens after the game's own step also when the screen is rotated while it waits", async () => {
    const played = playRound("win", pictureIds(6), tap);
    const { engine, answer, frame, read, until, clock, turn } = played;
    engine.present({ ...answer, round: openingRound(answer) });
    await until(() => sameGrid(read("shown.grid"), gridOf("loss")));
    const landed = clock.system.now();
    for (let frames = 0; frames < 20; frames += 1) await frame();
    turn(true);
    expect(read("shown.grid")).toEqual(gridOf("loss"));
    await until(() => sameGrid(read("shown.grid"), gridOf("win")));
    expect(clock.system.now() - landed).toBeGreaterThanOrEqual(700);
    await until(() => read("lifecycle") === "idle");
    expect(read("shown.grid")).toEqual(gridOf("win"));
  });

  it("pairs every tensionStarted with exactly one tensionEnded on player skip, jump, reload, and landing", async () => {
    const tensionRound = structuredClone(rounds.loss);
    for (const ev of tensionRound.events) {
      if (ev.payload.kind === "grid-revealed") {
        // Two matching symbols on reels 0 and 1 trigger tension on reels 2..4.
        ev.payload.columns = [
          ["cherry", "lemon", "plum"],
          ["cherry", "lemon", "plum"],
          ["lemon", "plum", "bell"],
          ["lemon", "plum", "bell"],
          ["lemon", "plum", "bell"],
        ];
      }
    }
    const tensionGame = mustPass(
      "The tension game",
      checkGame({
        schemaVersion: 1,
        title: "Tension skip parity",
        math: { identity: math.identity },
        scenes: { table: { revision: "1" } },
        stage: ["table"],
        frontend: {
          children: {
            reelSet: {
              library: group.name,
              version: group.version,
              references: {
                "reels.root": root,
                "symbols.root": root,
                "reels.background": { scene: "table", element: "bg" },
              },
              settings: {
                stagger: 280,
                tensionSymbol: "cherry",
                tensionCount: 3,
                tensionFirstMs: 800,
                tensionNextMs: 1200,
                tensionDarken: 0.42,
              },
            },
          },
          orchestrations: game.frontend.orchestrations,
        },
        backend: {},
      }),
    );
    const tensionScenes = {
      table: {
        grid: { columns: 5, rows: 3 },
        symbols: new Set(["cherry", "lemon", "plum", "bell"]),
        elements: [
          { id: "bg", name: "background", children: [] },
          {
            id: "reel-area",
            name: "reel area",
            children: [{ id: "reel-cells", name: "cells", children: [] }],
          },
        ],
      },
    };

    const runScenario = async (
      kind: "skip-32" | "skip-400" | "skip-1100" | "jump" | "reload" | "land",
    ) => {
      const clock = createStandInClock();
      const stage = createStandInStage(clock.system, {
        table: {
          elements: {
            bg: opening,
            "reel-area": opening,
            "reel-cells": opening,
          },
          reels: {
            element: "reel-cells",
            opening,
            columns: 5,
            rows: 3,
            symbols: ["cherry", "lemon", "plum", "bell"],
          },
        },
      });
      const input = createStandInInput();
      const reported: unknown[] = [];
      const graph = mustPass(
        "The tension graph",
        buildGraph({
          game: tensionGame,
          side: "frontend",
          libraries,
          systems: [clock, stage, input, createStandInAudio(clock.system, {})],
          engineFields,
          scenes: tensionScenes,
          report: (f) => void reported.push(f),
        }),
      );
      const engine = createEngine({
        graph,
        clock: clock.system,
        report: (f) => void reported.push(f),
      });
      // Wire the player's own Space skip control just like the client.
      input.running.listen((event) => {
        if (event === "spinPressed") engine.skip();
      });

      let startedCount = 0;
      let endedCount = 0;
      graph.scope.targets["reelSet"]!.running.listen((event) => {
        if (event === "tensionStarted") startedCount += 1;
        if (event === "tensionEnded") endedCount += 1;
      });
      const shadeOf = () =>
        stage.snapshot().scenes["table"]?.elements["bg"]?.shade ?? 1;
      const settle = async () => {
        for (let t = 0; t < 40; t += 1) await Promise.resolve();
      };
      const stepFrames = async (ms: number) => {
        for (let elapsed = 0; elapsed < ms; elapsed += 16) {
          clock.advance(16);
          await settle();
        }
      };

      engine.start({
        balance: "4800",
        currency: "USD",
        language: "en",
        rules: {
          betLevels: ["200"],
          minimumSpinMs: 0,
          autoplay: false,
          quickStop: false,
          turbo: false,
        },
      });
      const answer: RoundAnswer = {
        outcome: "settled",
        requestId: "req-tension",
        bet: "200",
        balance: "4600",
        round: tensionRound,
      };
      engine.present(answer);

      // Advance until tensionStarted fires (reel 1 lands with 2nd cherry).
      for (let i = 0; i < 200 && startedCount === 0; i += 1) {
        clock.advance(16);
        await settle();
      }
      expect(startedCount, `${kind}: tensionStarted must fire`).toBe(1);
      expect(endedCount, `${kind}: tension still active`).toBe(0);

      if (kind === "skip-32") {
        await stepFrames(32);
        expect(shadeOf()).toBeLessThan(1);
        input.pressSpace();
        expect(shadeOf(), `${kind}: darkening clears at once on skip`).toBe(1);
      } else if (kind === "skip-400") {
        await stepFrames(400);
        expect(shadeOf()).toBeCloseTo(0.58, 2);
        input.pressSpace();
        expect(shadeOf(), `${kind}: darkening clears at once on skip`).toBe(1);
      } else if (kind === "skip-1100") {
        await stepFrames(1100);
        expect(shadeOf()).toBeCloseTo(0.58, 2);
        input.pressSpace();
        expect(shadeOf(), `${kind}: darkening clears at once on skip`).toBe(1);
      } else if (kind === "jump") {
        await stepFrames(400);
        expect(shadeOf()).toBeCloseTo(0.58, 2);
        engine.jumpTo(1);
        expect(shadeOf(), `${kind}: darkening clears at once on jump`).toBe(1);
      } else if (kind === "reload") {
        await stepFrames(400);
        expect(shadeOf()).toBeCloseTo(0.58, 2);
        engine.resumeAt(answer, Infinity);
        expect(shadeOf(), `${kind}: darkening clears at once on reload`).toBe(
          1,
        );
      } else {
        for (
          let i = 0;
          i < 500 && graph.model.reader.read("lifecycle") !== "idle";
          i += 1
        ) {
          clock.advance(16);
          await settle();
        }
        expect(shadeOf(), `${kind}: darkening cleared by rest`).toBe(1);
      }

      await stepFrames(400);
      expect(reported, `${kind}: no reported errors`).toEqual([]);
      expect(startedCount, `${kind}: tensionStarted count`).toBe(1);
      expect(endedCount, `${kind}: tensionEnded count`).toBe(1);
      engine.stop();
    };

    for (const kind of [
      "skip-32",
      "skip-400",
      "skip-1100",
      "jump",
      "reload",
      "land",
    ] as const) {
      await runScenario(kind);
    }
  });

  it("emits stop sound, reelLanded, landing clip, and tension on the exact same frame when springless with blur", async () => {
    const springlessGame = mustPass(
      "The springless blur tension game",
      checkGame({
        schemaVersion: 1,
        title: "Springless blur tension",
        math: { identity: math.identity },
        scenes: { table: { revision: "1" } },
        stage: ["table"],
        sounds: {
          "reel-stop": {
            title: "Reel stop",
            kind: "effect",
            placeholder: true,
          },
        },
        frontend: {
          children: {
            reelSet: {
              library: group.name,
              version: group.version,
              references: {
                "reels.root": root,
                "symbols.root": root,
                "reels.background": { scene: "table", element: "bg" },
                "reels.stopSound": { sound: "reel-stop" },
              },
              settings: {
                bounce: 0,
                springMs: 0,
                blurSpeed: 14,
                trail: 0,
                stagger: 280,
                tensionSymbol: "cherry",
                tensionCount: 3,
                tensionFirstMs: 800,
                tensionNextMs: 1200,
                tensionDarken: 0.42,
              },
            },
          },
          orchestrations: game.frontend.orchestrations,
        },
        backend: {},
      }),
    );
    const landClips: readonly ClipFact[] = [
      "cherry",
      "lemon",
      "plum",
      "bell",
    ].map((id) => ({
      name: "land",
      subject: { kind: "symbol", id },
      length: 300,
      repeating: false,
    }));
    const clock = createStandInClock();
    const stage = createStandInStage(clock.system, {
      table: {
        elements: {
          bg: opening,
          "reel-area": opening,
          "reel-cells": opening,
        },
        reels: {
          element: "reel-cells",
          opening,
          columns: 5,
          rows: 3,
          symbols: ["cherry", "lemon", "plum", "bell"],
        },
        clips: landClips,
      },
    });
    const audio = createStandInAudio(clock.system, springlessGame.sounds);
    const reported: unknown[] = [];
    const graph = mustPass(
      "The springless graph",
      buildGraph({
        game: springlessGame,
        side: "frontend",
        libraries,
        systems: [clock, stage, audio],
        engineFields,
        scenes: {
          table: {
            elements: [
              { id: "bg", name: "background", children: [] },
              {
                id: "reel-area",
                name: "reel area",
                children: [{ id: "reel-cells", name: "cells", children: [] }],
              },
            ],
          },
        },
        report: (f) => void reported.push(f),
      }),
    );
    const running = graph.scope.targets["reelSet"]!.running;
    const landTimes = new Map<number, number>();
    const stopTimes = new Map<number, number>();
    const clipStartTimes = new Map<number, number>();
    const stopSoundTimes: number[] = [];
    let prevSounds = 0;
    let tensionStartedAt = -1;
    let tensionEndedAt = -1;
    let done = false;

    running.listen((event, data) => {
      const t = clock.system.now();
      if (event === "reelLanded") {
        const reel = data["reel"] as number;
        landTimes.set(reel, t);
        void running.call("playClip", {
          clip: "land",
          positions: data["positions"] as [number, number][],
        });
      } else if (event === "reelStopped") {
        stopTimes.set(data["reel"] as number, t);
      } else if (event === "clipStarted") {
        const pos = data["position"] as { column: number; row: number };
        if (!clipStartTimes.has(pos.column)) {
          clipStartTimes.set(pos.column, t);
        }
      } else if (event === "tensionStarted") {
        tensionStartedAt = t;
      } else if (event === "tensionEnded") {
        tensionEndedAt = t;
      } else if (event === "stopped") {
        done = true;
      }
    });

    graph.model.write("shown.grid", [
      ["cherry", "lemon", "plum"],
      ["cherry", "lemon", "plum"],
      ["lemon", "plum", "bell"],
      ["lemon", "plum", "bell"],
      ["lemon", "plum", "bell"],
    ]);
    const settle = async () => {
      for (let i = 0; i < 40; i += 1) await Promise.resolve();
    };
    const trackSounds = () => {
      const count = audio.started().filter((s) => s === "reel-stop").length;
      while (prevSounds < count) {
        stopSoundTimes.push(clock.system.now());
        prevSounds += 1;
      }
    };

    void running.call("spin");
    for (let i = 0; i < 40; i += 1) {
      clock.advance(16);
      await settle();
      trackSounds();
    }
    void running.call("stop");
    for (let i = 0; i < 500 && !done; i += 1) {
      clock.advance(16);
      await settle();
      trackSounds();
    }

    expect(done, "spin completed").toBe(true);
    expect(reported).toEqual([]);
    expect(stopSoundTimes).toHaveLength(5);
    for (let reel = 0; reel < 5; reel += 1) {
      expect(
        stopSoundTimes[reel],
        `reel ${reel}: stopSound fires on exact reelLanded frame`,
      ).toBe(landTimes.get(reel));
      expect(
        clipStartTimes.get(reel),
        `reel ${reel}: land clip starts on exact reelLanded frame`,
      ).toBe(landTimes.get(reel));
      expect(
        stopTimes.get(reel)!,
        `reel ${reel}: blur fade finishes after reelLanded`,
      ).toBeGreaterThan(landTimes.get(reel)!);
    }
    expect(
      tensionStartedAt,
      "tensionStarted fires on exact reel 1 landing frame",
    ).toBe(landTimes.get(1));
    expect(
      tensionEndedAt,
      "tensionEnded fires on exact reel 4 landing frame",
    ).toBe(landTimes.get(4));
  });

  it("keeps tension darkening, blur, spring, and reelLanded on the first grid only and clear before grid-transformed", async () => {
    const baseRound = structuredClone(rounds.win);
    const firstGrid = [
      ["cherry", "lemon", "plum"],
      ["cherry", "lemon", "plum"],
      ["lemon", "plum", "bell"],
      ["lemon", "plum", "bell"],
      ["lemon", "plum", "bell"],
    ];
    const afterGrid = [
      ["plum", "bell", "lemon"],
      ["plum", "bell", "lemon"],
      ["bell", "lemon", "plum"],
      ["bell", "lemon", "plum"],
      ["bell", "lemon", "plum"],
    ];
    for (const ev of baseRound.events) {
      if (ev.payload.kind === "grid-revealed") {
        ev.payload.columns = firstGrid;
      }
    }
    const winEvalIdx = baseRound.events.findIndex(
      (e) => e.payload.kind === "win-rules-evaluated",
    );
    const cascadeRound = {
      ...baseRound,
      events: [
        ...baseRound.events.slice(0, winEvalIdx + 3),
        {
          sequence: 0,
          modePath: ["base"],
          delta: "0",
          runningTotal: baseRound.total,
          payload: {
            kind: "grid-transformed" as const,
            action: "cascade",
            operation: "cascade" as const,
            before: firstGrid,
            after: afterGrid,
            positions: [
              [0, 0],
              [1, 0],
            ] as [number, number][],
            held: [] as [number, number][],
            drawSequences: [] as number[],
            collected: "0" as const,
          },
        },
        {
          sequence: 0,
          modePath: ["base"],
          delta: "0",
          runningTotal: baseRound.total,
          payload: { kind: "win-rules-evaluated" as const, candidates: [] },
        },
        baseRound.events.at(-1)!,
      ].map((e, sequence) => ({ ...e, sequence })),
    };
    const fallIdx = cascadeRound.events.findIndex(
      (e) => e.payload.kind === "grid-transformed",
    );

    const tensionGame = mustPass(
      "The tension cascade game",
      checkGame({
        schemaVersion: 1,
        title: "Tension cascade isolation",
        math: { identity: math.identity },
        scenes: { table: { revision: "1" } },
        stage: ["table"],
        frontend: {
          children: {
            reelSet: {
              library: group.name,
              version: group.version,
              references: {
                "reels.root": root,
                "symbols.root": root,
                "reels.background": { scene: "table", element: "bg" },
              },
              settings: {
                stagger: 280,
                tensionSymbol: "cherry",
                tensionCount: 3,
                tensionFirstMs: 800,
                tensionNextMs: 1200,
                tensionDarken: 0.42,
              },
            },
          },
          orchestrations: game.frontend.orchestrations,
        },
        backend: {},
      }),
    );
    const tensionScenes = {
      table: {
        grid: { columns: 5, rows: 3 },
        symbols: new Set(["cherry", "lemon", "plum", "bell"]),
        elements: [
          { id: "bg", name: "background", children: [] },
          {
            id: "reel-area",
            name: "reel area",
            children: [{ id: "reel-cells", name: "cells", children: [] }],
          },
        ],
      },
    };
    const clock = createStandInClock();
    const stage = createStandInStage(clock.system, {
      table: {
        elements: {
          bg: opening,
          "reel-area": opening,
          "reel-cells": opening,
        },
        reels: {
          element: "reel-cells",
          opening,
          columns: 5,
          rows: 3,
          symbols: ["cherry", "lemon", "plum", "bell"],
        },
        parts: { "reel-area": { cells: "reel-cells" } },
      },
    });
    const audio = createStandInAudio(clock.system, tensionGame.sounds);
    const reported: unknown[] = [];
    const graph = mustPass(
      "The tension cascade graph",
      buildGraph({
        game: tensionGame,
        side: "frontend",
        libraries: [reels, symbols, reelSet],
        systems: [clock, stage, audio],
        engineFields,
        scenes: tensionScenes,
        report: (failure) => reported.push(failure),
      }),
    );
    const rs = graph.scope.targets["reelSet"]!.running;
    let tensionStartedDuringFall = 0;
    let tensionEndedDuringFall = 0;
    let reelLandedDuringFall = 0;
    let tensionStartedCount = 0;
    let tensionEndedCount = 0;
    rs.listen((event) => {
      const cur = Number(graph.model.reader.read("round.cursor"));
      if (event === "tensionStarted") {
        tensionStartedCount += 1;
        if (cur >= fallIdx) tensionStartedDuringFall += 1;
      }
      if (event === "tensionEnded") {
        tensionEndedCount += 1;
        if (cur >= fallIdx) tensionEndedDuringFall += 1;
      }
      if (event === "reelLanded" && cur >= fallIdx) {
        reelLandedDuringFall += 1;
      }
    });

    const engine = createEngine({
      graph,
      clock: clock.system,
      report: (failure) => reported.push(failure),
    });
    engine.start({
      balance: "100000",
      currency: "USD",
      language: "en",
      rules: {
        betLevels: ["100"],
        minimumSpinMs: 0,
        autoplay: false,
        quickStop: false,
        turbo: false,
      },
    });
    engine.present({
      outcome: "settled",
      requestId: "tension-cascade",
      bet: "100",
      balance: "100500",
      round: cascadeRound,
    });

    const settle = async () => {
      for (let t = 0; t < 20; t += 1) await Promise.resolve();
    };
    let minShadeBeforeFall = 1;
    let minShadeAtOrAfterFall = 1;
    let maxBlurAtOrAfterFall = 0;
    let maxOffsetAtOrAfterFall = 0;
    for (let i = 0; i < 600; i += 1) {
      await settle();
      const cur = Number(graph.model.reader.read("round.cursor"));
      const snap = stage.snapshot().scenes["table"];
      const shade = snap?.elements["bg"]?.shade ?? 1;
      if (cur < fallIdx) {
        if (shade < minShadeBeforeFall) minShadeBeforeFall = shade;
      } else {
        if (shade < minShadeAtOrAfterFall) minShadeAtOrAfterFall = shade;
        for (const reel of snap?.elements["reel-cells"]?.reels ?? []) {
          if ((reel.blur ?? 0) > maxBlurAtOrAfterFall) {
            maxBlurAtOrAfterFall = reel.blur ?? 0;
          }
          if (Math.abs(reel.pose.y) > maxOffsetAtOrAfterFall) {
            maxOffsetAtOrAfterFall = Math.abs(reel.pose.y);
          }
        }
      }
      if (graph.model.reader.read("lifecycle") === "idle") break;
      clock.advance(16);
    }

    expect(reported).toEqual([]);
    expect(graph.model.reader.read("lifecycle")).toBe("idle");
    expect(graph.model.reader.read("shown.grid")).toEqual(afterGrid);
    expect(tensionStartedCount).toBe(1);
    expect(tensionEndedCount).toBe(1);
    expect(minShadeBeforeFall).toBeLessThan(0.7);
    expect(minShadeAtOrAfterFall).toBe(1);
    expect(maxBlurAtOrAfterFall).toBe(0);
    expect(maxOffsetAtOrAfterFall).toBe(0);
    expect(tensionStartedDuringFall).toBe(0);
    expect(tensionEndedDuringFall).toBe(0);
    expect(reelLandedDuringFall).toBe(0);
    engine.stop();
  });
});

it("shows when its reels can stop soon, and stops them so", async () => {
  const { running, heard, until, clock, engine, answer, untilIdle } =
    playRound("win");
  expect(running.read("canStopSoon")).toBe(false);
  engine.present(answer);
  await until(() => running.read("canStopSoon") === true);
  const from = clock.system.now();
  await running.call("stopSoon");
  expect(running.read("canStopSoon")).toBe(false);
  await until(() => heard.includes("stopped"));
  expect(clock.system.now() - from).toBeLessThan(900);
  await untilIdle();
});
