import { readFileSync } from "node:fs";
import {
  createRunning,
  defineModule,
  mustPass,
} from "mechanaria-engine-core/contract";
import {
  checkGame,
  libraryGroupProblems,
  type World,
} from "mechanaria-engine-core/document";
import { engineFields } from "mechanaria-engine-core/engine";
import { gameCheck } from "mechanaria-engine-core/game-check";
import { buildGraph } from "mechanaria-engine-core/graph";
import { checkMathFacts } from "mechanaria-engine-core/math";
import {
  clock as clockSystem,
  createStandInClock,
} from "mechanaria-engine-core/systems/clock";
import { createStandInAudio } from "mechanaria-engine-core/systems/frontend/audio";
import { createStandInStage } from "mechanaria-engine-core/systems/frontend/stage";
import { createEngine } from "mechanaria-engine-core/walk";
import {
  checkRecordedRound,
  type RecordedRound,
} from "mechanaria-engine-core/wire";
import { counter } from "mechanaria-counter-frontend";
import { winHighlight } from "mechanaria-win-highlight-frontend";
import { describe, expect, it } from "vitest";
import json from "./group.json" with { type: "json" };
import { winPresentation } from "./index.ts";

const sample = (path: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(
        `../../../../engine/core/schemas/samples/valid/${path}.json`,
        import.meta.url,
      ),
      "utf8",
    ),
  );
const round = (name: string) =>
  mustPass(name, checkRecordedRound(sample(`wire/recorded-round/${name}`)));
const win = round("win");
const loss = round("loss");

/** The sample win with other events, numbered as the wire wants them. */
const madeUp = (events: RecordedRound["events"]) =>
  mustPass(
    "The made-up round",
    checkRecordedRound({
      ...win,
      total: events.at(-1)?.runningTotal,
      events: events.map((event, sequence) => ({ ...event, sequence })),
    }),
  );
const rounds = {
  win,
  loss,
  capped: round("capped"),
  /** A spin that wins, and then one that wins nothing. */
  twoSpins: madeUp([
    ...win.events.slice(0, -1),
    ...[...loss.events.slice(1, -1), ...win.events.slice(-1)].map((event) => ({
      ...event,
      runningTotal: win.total,
    })),
  ]),
};

const libraries = [winPresentation, winHighlight, counter];
const bank = {
  "line-win": { title: "Line win", kind: "effect" },
  "count-up-tick": { title: "Tick", kind: "effect", loops: true },
};
const math = mustPass(
  "The math facts",
  checkMathFacts(sample("wire/math-facts/pocket-lines")),
);
const table = "table";
const at = (element: string) => ({ scene: table, element });
const ways = ["round-started", "drawn", "grid-revealed", "round-completed"];
const game = mustPass(
  "The game",
  checkGame({
    schemaVersion: 1,
    title: "Wins",
    math: { identity: math.identity },
    scenes: { [table]: { revision: "1" } },
    stage: [table],
    sounds: bank,
    frontend: {
      children: {
        wins: {
          library: winPresentation.group.name,
          version: winPresentation.group.version,
          settings: {
            timeForEachWin: 60,
            "highlight.kind": "plain",
            "counter.countUpTime": 80,
            "counter.mediumTime": 80,
            "counter.bigTime": 80,
          },
          references: {
            "highlight.root": at("reel-area"),
            "highlight.cells": at("outlines"),
            "highlight.glow": at("reel-area"),
            "highlight.sound": { sound: "line-win" },
            "counter.root": at("readout"),
            "counter.tick": { sound: "count-up-tick" },
          },
        },
      },
      orchestrations: Object.fromEntries(
        ways.map((kind) => [
          kind.replaceAll(/-(.)/g, (_, letter: string) => letter.toUpperCase()),
          { title: kind, on: { round: kind }, nothing: true },
        ]),
      ),
    },
    backend: {},
  }),
);
const named = (id: string, name = id, children: object[] = []) => ({
  id,
  name,
  children,
});
const scenes = {
  [table]: {
    grid: { columns: 5, rows: 3 },
    symbols: new Set(),
    elements: [
      named("outlines"),
      named("reel-area", "reel-area", [named("cells")]),
      named("readout", "readout", [named("amount", "value")]),
    ] as never[],
  },
};

const box = { x: 0, y: 0, width: 500, height: 300 };

/** The game over stand-ins, from a session with a balance of 5000. */
function open(
  cheer = false,
  timeForEachWin = 60,
  quiet?: "box" | "amount",
  style: "boxes" | "symbols" = "boxes",
) {
  const timed =
    timeForEachWin === 60 && quiet === undefined && style === "boxes"
      ? game
      : mustPass(
          "The changed game",
          checkGame(
            JSON.parse(
              JSON.stringify(game).replace(
                '"timeForEachWin":60',
                `"timeForEachWin":${timeForEachWin},"highlight.style":"${style}"${quiet ? `,"highlight.quiet":"${quiet}"` : ""}`,
              ),
            ),
          ),
        );
  const activeGame = cheer
    ? mustPass(
        "The cheer game",
        checkGame({
          ...game,
          frontend: {
            ...game.frontend,
            children: {
              ...game.frontend.children,
              cheer: {
                library: winHighlight.descriptor.name,
                version: winHighlight.descriptor.version,
                settings: { time: 100 },
                references: { cells: at("outlines") },
              },
            },
            orchestrations: {
              ...game.frontend.orchestrations,
              roundCompleted: {
                title: "cheer",
                on: { round: "round-completed" },
                phase: "before",
                do: [
                  {
                    block: "call",
                    target: "cheer",
                    trigger: "mark",
                    wait: true,
                    with: { positions: { value: [] } },
                  },
                ],
              },
            },
          },
        }),
      )
    : timed;
  const clock = createStandInClock();
  const stage = createStandInStage(clock.system, {
    [table]: {
      elements: {
        outlines: box,
        "reel-area": box,
        cells: box,
        readout: box,
        amount: box,
      },
      portrait: {
        elements: {
          outlines: { x: -200, y: 0, width: 500, height: 300 },
          "reel-area": box,
          cells: box,
          readout: box,
          amount: box,
        },
      },
      reels: { element: "reel-area", opening: box, columns: 5, rows: 3 },
    },
  });
  let layoutListeners = 0;
  const element = stage.system.element.bind(stage.system);
  const wrappedElements = new WeakSet<object>();
  stage.system.element = ((reference?: Parameters<typeof element>[0]) => {
    const found = element(reference);
    if (found && !wrappedElements.has(found)) {
      wrappedElements.add(found);
      const onLayout = found.onLayout.bind(found);
      found.onLayout = (listener) => {
        layoutListeners++;
        const stop = onLayout(listener);
        let stopped = false;
        return () => {
          if (!stopped) {
            stopped = true;
            layoutListeners--;
          }
          stop();
        };
      };
    }
    return found;
  }) as typeof stage.system.element;
  const audio = createStandInAudio(clock.system, activeGame.sounds);
  const reported: unknown[] = [];
  const report = (failure: unknown) => reported.push(failure);
  const graph = mustPass(
    "The graph",
    buildGraph({
      game: activeGame,
      side: "frontend",
      libraries,
      systems: [clock, stage, audio],
      engineFields,
      scenes,
      report,
    }),
  );
  const engine = createEngine({ graph, clock: clock.system, report });
  engine.start({
    balance: "5000",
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
  const attached = (element: string) =>
    stage.attached(stage.system.element(at(element)))[0];
  const read = (field: string) => graph.model.reader.read(field);

  const screen = () => {
    const amount = attached("amount");
    const outlines = attached("outlines");
    return {
      amount: amount && "text" in amount ? amount.text : "missing",
      // The column and the row of each outline.
      marked:
        outlines && "shapes" in outlines
          ? outlines.shapes
              .filter((shape) => shape.fill !== "#000000")
              .map((shape) =>
                "x" in shape
                  ? `${Math.floor((shape.x + 250) / 100)},${Math.floor((shape.y + 150) / 100)}`
                  : "",
              )
              .join(" ")
          : "missing",
      playing: audio.playing().join(" "),
    };
  };
  /** Everything that a player has seen or heard, each once until it changes. */
  const seen = {
    amount: [screen().amount],
    marked: [screen().marked],
    playing: [screen().playing],
  };
  const look = () => {
    for (const [what, now] of Object.entries(screen())) {
      const list = seen[what as keyof typeof seen];
      if (list.at(-1) !== now) list.push(now);
    }
  };
  /** Lets this many milliseconds pass, or as many as it takes to be idle. */
  const pass = async (ms = 5000) => {
    for (let passed = 0; passed < ms; passed += 4) {
      await new Promise((resolve) => setImmediate(resolve));
      look();
      if (ms === 5000 && read("lifecycle") === "idle") return passed;
      clock.advance(4);
    }
    return ms;
  };
  return {
    engine,
    clock,
    graph,
    reported,
    seen,
    screen,
    pass,
    read,
    scale: () => {
      const amount = attached("amount");
      return amount && "scale" in amount ? (amount.scale ?? 1) : 1;
    },
    turn: stage.turn.bind(stage),
    /** Everything that the stage holds, also the winning symbols. */
    everything: () => stage.snapshot(),
    /** The opacity of each box on screen, by the column and the row of its cell. */
    boxes: (): Readonly<Record<string, number>> => {
      const outlines = attached("outlines");
      const shapes =
        outlines && "shapes" in outlines ? outlines.shapes : ([] as const);
      return Object.fromEntries(
        shapes.flatMap((shape) =>
          shape.shape === "rectangle" && shape.fill !== "#000000"
            ? [
                [
                  `${Math.floor((shape.x + 250) / 100)},${Math.floor((shape.y + 150) / 100)}`,
                  shape.opacity ?? 1,
                ],
              ]
            : [],
        ),
      );
    },
    layoutListeners: () => layoutListeners,
    started: audio.started,
    present: (recorded: RecordedRound) =>
      engine.present({
        outcome: "settled",
        requestId: "request-1",
        bet: "200",
        balance: "5000",
        round: recorded,
      }),
  };
}

const nothing = { amount: "", marked: "", playing: "" };

it("is described as its sample says, and has nothing wrong", () => {
  expect(json).toEqual(sample("frontend/groups/win-presentation"));
  const world: World = {
    libraries,
    systems: [],
    engineFields,
  };
  expect(libraryGroupProblems(winPresentation.group, world)).toEqual([]);
});

it("passes the game check, with only the two looks that code draws", () => {
  const { errors, warnings } = gameCheck({
    game,
    side: "frontend",
    world: { libraries, systems: [], engineFields },
    math,
    scenes,
  });
  expect(errors).toEqual([]);
  expect(warnings.map(({ rule }) => rule)).toEqual([54, 54]);
});

describe("a round", () => {
  it("marks two wins on two lines in turn, and counts once to the total", async () => {
    const { present, pass, seen, screen, read, started, reported, clock } =
      open();
    present(rounds.win);
    await pass();
    // Boxes stay once they came; soft clear runs after round-completed without blocking.
    expect(seen.marked).toEqual([
      "",
      "0,0 1,0 2,0 3,0",
      "0,0 1,0 2,0 3,0 0,1 1,1 2,1",
    ]);
    expect(seen.amount[0]).toBe("");
    const amounts = seen.amount.slice(1).map((text) => Number(text.slice(1)));
    expect(amounts).toEqual([...amounts].sort((a, b) => a - b));
    expect(amounts.at(-1)).toBe(6);
    expect(started()).toEqual(["line-win", "line-win", "count-up-tick"]);
    expect(read("shown.win")).toBe(read("settled.win"));
    expect(read("settled.win")).toBe("600");
    await pass(720);
    expect(screen()).toEqual({ ...nothing, amount: "$6.00" });
    expect(clock.waiting()).toBe(0);
    expect(reported).toEqual([]);
  });

  it("marks one win and counts to it", async () => {
    const { present, pass, seen, read } = open();
    const [started, evaluated, award, , completed] = [0, 8, 9, 10, 11].map(
      (event) => rounds.win.events[event],
    );
    if (!started || !evaluated || !award || !completed) throw new Error("win");
    if (evaluated.payload.kind !== "win-rules-evaluated") throw new Error();
    present(
      madeUp([
        started,
        {
          ...evaluated,
          payload: {
            ...evaluated.payload,
            candidates: evaluated.payload.candidates.slice(0, 1),
          },
        },
        award,
        { ...completed, runningTotal: award.runningTotal },
      ]),
    );
    await pass();
    expect(seen.marked).toEqual(["", "0,0 1,0 2,0 3,0"]);
    await pass(720);
    expect(seen.marked).toEqual(["", "0,0 1,0 2,0 3,0", ""]);
    expect(seen.amount.at(-1)).toBe("$4.00");
    expect(read("shown.win")).toBe("400");
  });

  it("shows nothing and makes no sound for a loss, also after a win", async () => {
    const { present, pass, seen, screen, clock } = open();
    present(rounds.loss);
    await pass();
    expect(seen).toEqual({ amount: [""], marked: [""], playing: [""] });
    present(rounds.win);
    await pass();
    clock.advance(1000);
    present(rounds.loss);
    await pass();
    expect(screen()).toEqual(nothing);
  });

  it("keeps what an earlier spin won when a later one wins nothing", async () => {
    const { present, pass, seen, screen, read, clock } = open();
    present(rounds.twoSpins);
    await pass();
    clock.advance(1000);
    expect(read("shown.win")).toBe("600");
    expect(screen()).toEqual({ ...nothing, amount: "$6.00" });
    // It was never taken away in between.
    expect(seen.amount.lastIndexOf("")).toBe(0);
  });

  it("counts to what was paid when the cap paid less than the wins", async () => {
    const { present, pass, seen, read, reported } = open();
    present(rounds.capped);
    await pass();
    expect(read("shown.win")).toBe(read("settled.win"));
    const paid = Number(read("settled.win")) / 100;
    expect(Number(seen.amount.at(-1)?.slice(1))).toBe(paid);
    expect(Math.max(...seen.amount.map((text) => Number(text.slice(1))))).toBe(
      paid,
    );
    expect(reported).toEqual([]);
  });

  it("takes the last win away when the group is told to clear", async () => {
    const { present, pass, graph, screen, clock } = open();
    present(rounds.win);
    await pass();
    expect(screen().amount).toBe("$6.00");
    await graph.scope.targets["wins"]?.running.call("clear");
    expect(screen()).toEqual(nothing);
    expect(clock.waiting()).toBe(0);
  });

  it("goes on with the next win when it is told to clear in the middle", async () => {
    const { present, pass, graph, screen } = open();
    present(rounds.win);
    await pass(20);
    expect(screen().marked).toBe("0,0 1,0 2,0 3,0");
    await graph.scope.targets["wins"]?.running.call("clear");
    await pass(16);
    expect(screen().marked).toBe("0,1 1,1 2,1");
    await pass();
    await pass(720);
    expect(screen()).toMatchObject({ amount: "$6.00", marked: "" });
  });
});

describe("the end of a round comes at once", () => {
  it.each(["win", "loss", "twoSpins"] as const)(
    "with a skip at any moment of the %s",
    async (name) => {
      const whole = open();
      whole.present(rounds[name]);
      const length = await whole.pass();
      whole.clock.advance(1000);
      const end = whole.screen();

      for (let moment = 0; moment <= length; moment += 4) {
        const { present, pass, engine, screen, clock, read, reported } = open();
        present(rounds[name]);
        await pass(moment);
        engine.skip();
        // What rang on after a round that was over is not cut.
        if (moment < length) expect(screen()).toEqual(end);
        expect(read("shown.win")).toBe(read("settled.win"));
        await pass(400);
        clock.advance(1000);
        expect(screen()).toEqual(end);
        expect(clock.waiting()).toBe(0);
        expect(reported).toEqual([]);
      }
    },
  );

  it.each(["win", "loss", "twoSpins"] as const)(
    "with a jump to each step of the %s, and a walk from there",
    async (name) => {
      const recorded = rounds[name];
      for (let step = 0; step <= recorded.events.length; step += 1) {
        const { present, pass, engine, screen, clock, read, reported } = open();
        present(recorded);
        await pass(50);
        engine.jumpTo(step);
        const total = Number(read("shown.win")) / 100;
        const events = recorded.events.slice(0, step);
        const awarded = events.some(
          (e) => e.payload.kind === "win-rules-evaluated",
        );
        const secondSpin =
          events.filter((e) => e.payload.kind === "spin-started").length > 1;
        const completed = events.some(
          (e) => e.payload.kind === "round-completed",
        );
        const expectedMarked =
          name !== "loss" && awarded && !secondSpin && !completed
            ? "0,0 1,0 2,0 3,0 0,1 1,1 2,1"
            : "";
        const there = {
          ...nothing,
          amount: total === 0 ? "" : `$${total.toFixed(2)}`,
          marked: expectedMarked,
        };
        expect(screen()).toEqual(there);
        await pass(200);
        expect(screen()).toEqual(there);
        expect(clock.waiting()).toBe(0);
        engine.walkOn();
        await pass();
        clock.advance(1000);
        const won = Number(read("settled.win")) / 100;
        expect(screen().amount).toBe(won === 0 ? "" : `$${won.toFixed(2)}`);
        expect(reported).toEqual([]);
      }
    },
  );
});

it("stop in the marks, in the count, and after the last count leaves nothing and no layout listener, even on a turn", async () => {
  for (const [ms, cheer] of [
    [20, false],
    [140, false],
    [320, true],
  ] as const) {
    const { present, pass, engine, screen, turn, read, layoutListeners } =
      open(cheer);
    present(rounds.win);
    await pass(ms);
    expect(read("lifecycle")).not.toBe("idle");
    if (cheer) {
      expect(read("shown.win")).toBe("600");
      expect(screen().marked).toBe("0,0 1,0 2,0 3,0 0,1 1,1 2,1");
    }
    engine.stop();
    expect(screen().marked).toBe("");
    expect(layoutListeners()).toBe(0);
    turn(true);
    expect(screen().marked).toBe("");
  }
});

it("counts each paying spin to its own running total instead of jumping to the round total", async () => {
  const shift = BigInt(win.total);
  const twoPayingSpins = madeUp([
    ...win.events.slice(0, -1),
    ...win.events.slice(1, -1).map((e) => {
      const runningTotal = String(BigInt(e.runningTotal) + shift);
      if (e.payload.kind === "win-rules-evaluated") {
        return {
          ...e,
          runningTotal,
          payload: {
            ...e.payload,
            candidates: e.payload.candidates.map((c) => ({
              ...c,
              id: `spin2-${c.id}`,
            })),
          },
        };
      }
      if (e.payload.kind === "award-applied") {
        return {
          ...e,
          runningTotal,
          payload: { ...e.payload, id: `spin2-${e.payload.id}` },
        };
      }
      return { ...e, runningTotal };
    }),
    {
      ...win.events.at(-1)!,
      runningTotal: String(shift * 2n),
    },
  ]);
  const { present, pass, screen, reported } = open();
  present(twoPayingSpins);
  // Follow every 16 ms step of spin 1's marks and count: amount must never exceed $6.00 during spin 1.
  const spin1Amounts: string[] = [];
  for (let ms = 0; ms < 208; ms += 16) {
    await pass(16);
    spin1Amounts.push(screen().amount);
  }
  const parse = (s: string) =>
    s === "" ? 0 : Math.round(Number(s.replace(/[^0-9.]/g, "")) * 100);
  expect(Math.max(...spin1Amounts.map(parse))).toBe(600);
  expect(spin1Amounts.at(-1)).toBe("$6.00");

  // Spin 2 rises from $6.00 to $12.00 without exceeding $12.00.
  const spin2Amounts: string[] = [];
  for (let ms = 0; ms < 304; ms += 16) {
    await pass(16);
    spin2Amounts.push(screen().amount);
  }
  expect(Math.max(...spin2Amounts.map(parse))).toBe(1200);
  expect(spin2Amounts.at(-1)).toBe("$12.00");
  expect(reported).toEqual([]);
});

it("preserves the grown amount size when jumping to an award-applied step", async () => {
  const awardStep =
    win.events.findIndex((e) => e.payload.kind === "award-applied") + 1;
  const { present, pass, engine, scale, read } = open();
  present(win);
  await pass(50);
  engine.jumpTo(awardStep);
  expect(read("shown.win")).toBe("600");
  expect(scale()).toBeGreaterThan(1.05);
});

it("fades a finished win's marks and amount within 300 ms when a new spin starts while leaving", async () => {
  const spinTimer = defineModule(
    {
      name: "test-spin-timer",
      version: "0.1.0",
      title: "Spin timer",
      about: "Waits for a spin.",
      triggers: { wait: { finishes: "waited" } },
      events: { waited: {} },
    },
    (context, descriptor) => {
      const timer = context.system(clockSystem);
      return createRunning(descriptor, () => ({
        triggers: {
          wait: () =>
            new Promise<void>((resolve) => {
              timer.after(500, resolve);
            }),
        },
      }));
    },
  );
  // Add a spin-started delay so the second round stays presenting during the 300 ms fade.
  const delayedGame = mustPass(
    "The delayed game",
    checkGame({
      ...game,
      frontend: {
        ...game.frontend,
        children: {
          ...game.frontend.children,
          spinWait: {
            library: spinTimer.descriptor.name,
            version: spinTimer.descriptor.version,
          },
        },
        orchestrations: {
          ...game.frontend.orchestrations,
          spinStarted: {
            title: "spin",
            on: { round: "spin-started" },
            do: [{ block: "call", target: "spinWait", trigger: "wait" }],
          },
        },
      },
    }),
  );
  const clock = createStandInClock();
  const stage = createStandInStage(clock.system, {
    [table]: {
      elements: {
        outlines: box,
        "reel-area": box,
        cells: box,
        readout: box,
        amount: box,
      },
      reels: { element: "reel-area", opening: box, columns: 5, rows: 3 },
    },
  });
  const audio = createStandInAudio(clock.system, delayedGame.sounds);
  const reported: unknown[] = [];
  const graph = mustPass(
    "The graph",
    buildGraph({
      game: delayedGame,
      side: "frontend",
      libraries: [...libraries, spinTimer],
      systems: [clock, stage, audio],
      engineFields,
      scenes,
      report: (f) => reported.push(f),
    }),
  );
  const engine = createEngine({
    graph,
    clock: clock.system,
    report: (f) => reported.push(f),
  });
  engine.start({
    balance: "5000",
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
  const read = (field: string) => graph.model.reader.read(field);
  const step = async (ms: number) => {
    for (let passed = 0; passed < ms; passed += 16) {
      await new Promise((r) => setImmediate(r));
      clock.advance(16);
    }
    await new Promise((r) => setImmediate(r));
  };
  const presentRound = (recorded: RecordedRound) =>
    engine.present({
      outcome: "settled",
      requestId: "req",
      bet: "200",
      balance: "5000",
      round: recorded,
    });

  // Finish a winning round completely so soft leave (700 ms) starts.
  presentRound(rounds.win);
  for (let i = 0; i < 200 && read("lifecycle") !== "idle"; i++) {
    await step(16);
  }
  expect(read("lifecycle")).toBe("idle");

  // Wait 96 ms into the 700 ms leave, then start a new (losing) spin.
  await step(96);
  const readLevels = () => {
    const outlines = stage.attached(stage.system.element(at("outlines")))[0];
    const amount = stage.attached(stage.system.element(at("amount")))[0];
    const boxOpacity =
      outlines && "shapes" in outlines
        ? Math.max(0, ...outlines.shapes.map((s) => s.opacity ?? 1))
        : 0;
    const amountText = amount && "text" in amount ? amount.text : "";
    const amountOpacity =
      amount && "text" in amount
        ? amount.text === ""
          ? 0
          : (amount.opacity ?? 1)
        : 0;
    return { boxOpacity, amountText, amountOpacity };
  };

  const beforeSpin = readLevels();
  expect(beforeSpin.boxOpacity).toBeGreaterThan(0.5);
  expect(beforeSpin.amountText).toBe("$6.00");
  expect(beforeSpin.amountOpacity).toBe(1);

  presentRound(rounds.loss);
  await new Promise((r) => setImmediate(r));
  const atSpinStart = readLevels();
  // Neither boxes nor amount vanish in one frame.
  expect(atSpinStart.boxOpacity).toBeCloseTo(beforeSpin.boxOpacity, 4);
  expect(atSpinStart.amountText).toBe("$6.00");
  expect(atSpinStart.amountOpacity).toBe(1);

  let prev = atSpinStart;
  for (let t = 16; t <= 320; t += 16) {
    await step(16);
    const now = readLevels();
    expect(now.boxOpacity).toBeLessThanOrEqual(prev.boxOpacity + 1e-6);
    expect(now.amountOpacity).toBeLessThanOrEqual(prev.amountOpacity + 1e-6);
    expect(prev.boxOpacity - now.boxOpacity).toBeLessThanOrEqual(
      beforeSpin.boxOpacity / 6 + 1e-4,
    );
    expect(prev.amountOpacity - now.amountOpacity).toBeLessThanOrEqual(
      1 / 6 + 1e-4,
    );
    prev = now;
  }
  expect(prev.boxOpacity).toBe(0);
  expect(prev.amountOpacity).toBe(0);
  expect(prev.amountText).toBe("");

  // Let the losing spin finish cleanly.
  for (let i = 0; i < 100 && read("lifecycle") !== "idle"; i++) {
    await step(16);
  }
  expect(read("lifecycle")).toBe("idle");
  expect(readLevels()).toEqual({
    boxOpacity: 0,
    amountText: "",
    amountOpacity: 0,
  });
  expect(reported).toEqual([]);
});

it("clears the last win marks immediately before grid-transformed", () => {
  const revealed = win.events.find((e) => e.payload.kind === "grid-revealed");
  if (!revealed || revealed.payload.kind !== "grid-revealed") {
    throw new Error("missing grid-revealed");
  }
  const baseGrid = revealed.payload.columns;
  const winEvalIdx = win.events.findIndex(
    (e) => e.payload.kind === "win-rules-evaluated",
  );
  const winEval = win.events[winEvalIdx]!;
  if (winEval.payload.kind !== "win-rules-evaluated") {
    throw new Error("missing win-rules-evaluated");
  }
  const removedByReel = baseGrid.map(() => new Set<number>());
  for (const c of winEval.payload.candidates) {
    if (c.disposition !== "accepted") continue;
    for (const [r, row] of c.positions) removedByReel[r]?.add(row);
  }
  const afterGrid = baseGrid.map((col, r) => {
    const rem = removedByReel[r]!;
    const kept = col.filter((_, row) => !rem.has(row));
    return [...Array.from({ length: rem.size }, () => "plum"), ...kept];
  });
  const positions: [number, number][] = [];
  for (let r = 0; r < baseGrid.length; r++) {
    for (let row = 0; row < baseGrid[r]!.length; row++) {
      if (baseGrid[r]![row] !== afterGrid[r]![row]) positions.push([r, row]);
    }
  }
  const removedCount = removedByReel.reduce((n, s) => n + s.size, 0);
  const drawnEvents = Array.from({ length: removedCount }, (_, i) => ({
    sequence: 0,
    modePath: ["base"],
    delta: "0",
    runningTotal: win.total,
    payload: {
      kind: "drawn" as const,
      id: `refill-${i}`,
      bound: 6,
      value: 0,
      rejected: 0,
    },
  }));
  const firstDrawSeq = winEvalIdx + 3;
  const dims = { reels: 5, rows: 3 };
  const cascadeEvents = [
    {
      ...win.events[0]!,
      payload: { kind: "round-started" as const, dimensions: dims },
    },
    ...win.events.slice(1, winEvalIdx + 3),
    ...drawnEvents,
    {
      sequence: 0,
      modePath: ["base"],
      delta: "0",
      runningTotal: win.total,
      payload: {
        kind: "grid-transformed" as const,
        action: "cascade",
        operation: "cascade" as const,
        before: baseGrid,
        after: afterGrid,
        positions,
        held: [],
        drawSequences: Array.from(
          { length: removedCount },
          (_, i) => firstDrawSeq + i,
        ),
        collected: "0" as const,
      },
    },
    {
      sequence: 0,
      modePath: ["base"],
      delta: "0",
      runningTotal: win.total,
      payload: { kind: "win-rules-evaluated" as const, candidates: [] },
    },
    win.events.at(-1)!,
  ].map((event, sequence) => ({ ...event, sequence }));
  const cascadeRound = mustPass(
    "The cascade round",
    checkRecordedRound({
      ...win,
      evaluatorVersion: 8,
      dimensions: dims,
      total: cascadeEvents.at(-1)?.runningTotal,
      events: cascadeEvents,
    }),
  );
  const gtIndex = cascadeRound.events.findIndex(
    (e) => e.payload.kind === "grid-transformed",
  );

  const { engine, screen, reported } = open();
  engine.resumeAt(
    {
      outcome: "settled",
      requestId: "r-cascade",
      bet: "200",
      balance: "5000",
      round: cascadeRound,
    },
    gtIndex,
  );
  expect(screen().marked).not.toBe("");

  engine.jumpTo(gtIndex + 1);
  expect(screen().marked).toBe("");
  expect(reported).toEqual([]);
});

describe("the boxes of a win that may celebrate nothing", () => {
  /** The sample round with these lines, each with its share of the bet. */
  const lines = (
    name: string,
    ...won: { amount: number; positions: [number, number][] }[]
  ) => {
    const events: RecordedRound["events"] = [];
    let total = 0;
    for (const event of win.events) {
      const { payload } = event;
      if (payload.kind === "award-applied") continue;
      if (payload.kind !== "win-rules-evaluated") {
        events.push({ ...event, runningTotal: String(total) });
        continue;
      }
      const [first] = payload.candidates;
      events.push({
        ...event,
        payload: {
          ...payload,
          candidates: won.map(({ amount, positions }, index) => ({
            ...first!,
            id: `${name}-${index}`,
            amount: String(amount),
            base: String(amount),
            positions,
          })),
        },
      });
      for (const [index, { amount }] of won.entries()) {
        total += amount;
        events.push({
          ...event,
          delta: String(amount),
          runningTotal: String(total),
          payload: {
            kind: "award-applied",
            id: `${name}-${index}`,
            requested: String(amount),
          },
        });
      }
    }
    return madeUp(events);
  };
  /** A round that pays `total` of a bet of 1,000,000 over this many lines, each on its own cells. */
  const paying = (total: number, count: 1 | 5) => {
    // A bet of 200 takes whole amounts in steps of 5,000.
    const each = Math.floor(total / count / 5000) * 5000;
    return lines(
      "paying",
      ...Array.from({ length: count }, (_, line) => ({
        amount: line === count - 1 ? total - each * (count - 1) : each,
        positions: [0, 1, 2].map<[number, number]>((reel) => [
          reel + (line > 2 ? 2 : 0),
          line % 3,
        ]),
      })),
    );
  };
  const returns = [
    ["half the bet", 500_000, "$1.00"],
    ["exactly the bet", 1_000_000, "$2.00"],
  ] as const;
  const counts = [1, 5] as const;

  it.each(
    returns.flatMap(([paid, total, text]) =>
      (["boxes", "symbols"] as const).flatMap((style) =>
        counts.map((count) => [paid, style, count, total, text] as const),
      ),
    ),
  )(
    "with amount mark no cell for %s with %s on %i line(s), and end as soon as a loss does",
    async (_, style, count, total, text) => {
      const loss = open(false, 600, "amount", style);
      loss.present(rounds.loss);
      const lossTook = await loss.pass();

      const game = open(false, 600, "amount", style);
      game.present(paying(total, count));
      expect(await game.pass()).toBe(lossTook);
      await game.pass(2000);
      expect(game.seen).toEqual({
        amount: ["", text],
        marked: [""],
        playing: [""],
      });
      expect(game.started()).toEqual([]);
      expect(game.scale()).toBe(1);
      expect(game.clock.waiting()).toBe(0);
      expect(game.reported).toEqual([]);
    },
  );

  it.each(
    (["boxes", "symbols"] as const).flatMap((style) =>
      counts.map((count) => [style, count] as const),
    ),
  )(
    "show the same with %s for a hundredth above the bet on %i line(s) with both words",
    async (style, count) => {
      const seen = [];
      for (const quiet of ["box", "amount"] as const) {
        const game = open(false, 600, quiet, style);
        game.present(paying(1_010_000, count));
        const steps = [];
        for (let at = 0; at <= 4000; at += 4) {
          await new Promise((resolve) => setImmediate(resolve));
          steps.push({
            boxes: game.boxes(),
            ...game.screen(),
            stage: game.everything(),
          });
          game.clock.advance(4);
        }
        expect(game.reported).toEqual([]);
        seen.push(steps);
      }
      if (style === "boxes") {
        expect(Object.keys(seen[0]![100]!.boxes).length).toBeGreaterThan(0);
      } else {
        expect(seen[0]![100]!.stage).not.toEqual(seen[0]![0]!.stage);
      }
      expect(seen[1]).toEqual(seen[0]);
    },
  );

  it("with amount mark no cell after a skip, a jump, a reload and a rotation", async () => {
    const recorded = paying(1_000_000, 5);
    const answer = {
      outcome: "settled",
      requestId: "request-1",
      bet: "200",
      balance: "5000",
      round: recorded,
    } as const;
    const interrupted = [
      ...recorded.events.flatMap((_, step) => [
        { how: "resume", step },
        { how: "jump", step },
        { how: "skip", step },
      ]),
    ];
    for (const { how, step } of interrupted) {
      const { present, pass, engine, turn, boxes, clock, reported } = open(
        false,
        600,
        "amount",
      );
      if (how === "resume") engine.resumeAt(answer, step);
      else {
        present(recorded);
        await pass(how === "skip" ? step * 4 : 500);
        if (how === "skip") engine.skip();
        else engine.jumpTo(step);
      }
      expect(boxes(), `${how} at ${step}`).toEqual({});
      turn(true);
      expect(boxes(), `rotated after ${how} at ${step}`).toEqual({});
      engine.walkOn();
      for (let at = 0; at < 1200; at += 4) {
        await new Promise((resolve) => setImmediate(resolve));
        expect(boxes(), `${how} at ${step}, ${at} ms on`).toEqual({});
        clock.advance(4);
      }
      expect(reported).toEqual([]);
    }
  });

  /** Three lines over shared cells. The third goes back to a cell of the first. */
  const shared = (times: number) =>
    lines(
      "shared",
      {
        amount: 500_000 * times,
        positions: [
          [0, 0],
          [1, 0],
          [2, 0],
        ],
      },
      {
        amount: 250_000 * times,
        positions: [
          [0, 0],
          [1, 1],
          [2, 0],
        ],
      },
      {
        amount: 250_000 * times,
        positions: [
          [0, 1],
          [1, 0],
          [2, 0],
        ],
      },
    );
  const cells = ["0,0", "0,1", "1,0", "1,1", "2,0"];

  /** A game whose marks take as long as they do by default, so that a dimmed box gets all the way down. */
  const slow = () => open(false, 600);
  /** Every box at every step of the clock, until the round is over and no box is left. */
  const watch = async (recorded: RecordedRound) => {
    const game = slow();
    game.present(recorded);
    const steps: Readonly<Record<string, number>>[] = [];
    for (let at = 0; at <= 3000; at += 4) {
      await new Promise((resolve) => setImmediate(resolve));
      steps.push(game.boxes());
      game.clock.advance(4);
    }
    expect(game.read("lifecycle")).toBe("idle");
    expect(game.reported).toEqual([]);
    return steps;
  };
  /** The opacities of one box, one for each change, from when it comes until it goes. */
  const changes = (
    steps: readonly Readonly<Record<string, number>>[],
    cell: string,
  ) =>
    steps
      .map((boxes) => boxes[cell] ?? 0)
      .filter((opacity, index, all) => opacity !== all[index - 1]);

  /** The steps where a box was dimmed: it fell while another stayed, not all leaving as one. */
  const dimmed = (steps: readonly Readonly<Record<string, number>>[]) =>
    steps.filter((boxes, at) => {
      const before = steps[at - 1] ?? {};
      const fell = Object.entries(boxes).some(
        ([cell, opacity]) => opacity < (before[cell] ?? 0),
      );
      return fell && new Set(Object.values(boxes)).size > 1;
    });

  it("come once, stay at full strength and leave once, all together", async () => {
    const steps = await watch(shared(1));
    const shown = steps.filter((boxes) => Object.keys(boxes).length > 0);
    expect(Object.keys(shown.at(-1)!).sort()).toEqual(cells);
    const left = new Set<number>();
    for (const cell of cells) {
      const there = steps.map((boxes) => boxes[cell] ?? 0);
      const full = there.indexOf(1);
      const last = there.lastIndexOf(1);
      const gone = there.indexOf(0, last);
      // It rises to full strength, holds it without a break, and only falls after it.
      expect(there.slice(full, last + 1).every((o) => o === 1)).toBe(true);
      const rise = there.slice(
        there.findIndex((o) => o > 0),
        full + 1,
      );
      expect([...rise].sort((a, b) => a - b)).toEqual(rise);
      const fall = there.slice(last, gone + 1);
      expect([...fall].sort((a, b) => b - a)).toEqual(fall);
      expect(there.slice(gone).every((o) => o === 0)).toBe(true);
      left.add(last).add(gone);
    }
    expect(left.size).toBe(2);
    // They start to leave when the round is over, within the 1,200 ms of a quiet round and one frame.
    expect(Math.min(...left) * 4).toBeLessThanOrEqual(1216);
  });

  it("dim the earlier lines as before when the same lines win more than the bet", async () => {
    const steps = await watch(shared(2));
    for (const cell of ["0,0", "1,1"]) {
      expect(changes(steps, cell)).toContain(0.55);
    }
    // The cell that the third line goes back to is dimmed and lit again.
    const again = changes(steps, "1,0");
    expect(again.slice(again.indexOf(0.55))).toContain(1);
  });

  it.each([
    ["one line", 1],
    ["two lines that share no cell", 2],
  ])("keep every box of %s at full strength", async (_, count) => {
    const each = 1_000_000 / count;
    const steps = await watch(
      lines(
        "apart",
        ...Array.from({ length: count }, (_, row) => ({
          amount: each,
          positions: [
            [0, row],
            [1, row],
            [2, row],
          ] as [number, number][],
        })),
      ),
    );
    expect(changes(steps, "0,0")).toContain(1);
    expect(dimmed(steps)).toEqual([]);
  });

  it("stay steady after a rotation at any moment", async () => {
    const whole = (await watch(shared(1))).map(Object.values);
    // The last of the three marks ends after 1,200 ms.
    for (let moment = 0; moment <= 1200; moment += 100) {
      const { present, pass, turn, boxes, clock, reported } = slow();
      present(shared(1));
      await pass(moment);
      turn(true);
      for (let at = moment; at <= 2000; at += 4) {
        await new Promise((resolve) => setImmediate(resolve));
        expect(
          Object.values(boxes()),
          `${at} ms, rotated at ${moment}`,
        ).toEqual(whole[at / 4]);
        clock.advance(4);
      }
      expect(reported).toEqual([]);
    }
  });

  it("are steady after a skip, and after a reload or a jump to any step", async () => {
    const recorded = shared(1);
    const answer = {
      outcome: "settled",
      requestId: "request-1",
      bet: "200",
      balance: "5000",
      round: recorded,
    } as const;
    const interrupted = [
      ...recorded.events.flatMap((_, step) => [
        { how: "resume", step },
        { how: "jump", step },
      ]),
      ...[0, 200, 500, 900, 1150].map((step) => ({ how: "skip", step })),
    ];
    for (const { how, step } of interrupted) {
      const { present, pass, engine, boxes, clock, reported } = slow();
      if (how === "resume") engine.resumeAt(answer, step);
      else {
        present(recorded);
        await pass(how === "skip" ? step : 500);
        if (how === "skip") engine.skip();
        else engine.jumpTo(step);
      }
      const steps = [boxes()];
      engine.walkOn();
      for (let at = 0; at < 2400; at += 4) {
        await new Promise((resolve) => setImmediate(resolve));
        steps.push(boxes());
        clock.advance(4);
      }
      expect(dimmed(steps), `${how} at ${step}`).toEqual([]);
      expect(reported).toEqual([]);
    }
  });
});
