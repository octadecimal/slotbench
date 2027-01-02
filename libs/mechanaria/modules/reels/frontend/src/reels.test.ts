import { readFileSync } from "node:fs";
import type {
  Data,
  Json,
  ReferenceTarget,
  Running,
} from "mechanaria-engine-core/contract";
import {
  clock as clockContract,
  createStandInClock,
  type Clock,
} from "mechanaria-engine-core/systems/clock";
import {
  audio as audioContract,
  createStandInAudio,
} from "mechanaria-engine-core/systems/frontend/audio";
import {
  type ReelFrame,
  createStandInStage,
  type ReelGrid,
} from "mechanaria-engine-core/systems/frontend/stage";
import { describe, expect, it } from "vitest";
import descriptor from "./descriptor.json" with { type: "json" };
import { reels } from "./index.ts";

/** Three reels of three cells, each 80 high. */
const opening = { x: 0, y: 0, width: 300, height: 240 };
const area = { scene: "table", element: "reels" };
const cell = 80;
const bank = {
  "reel-spin": { kind: "effect", loops: true, volume: 1 },
  "reel-stop": { kind: "effect", loops: false, volume: 1 },
} as const;

function play(
  settings: Record<string, number | string> = {},
  references: Record<string, ReferenceTarget> = {
    cells: area,
    spinLoop: { sound: "reel-spin" },
    stopSound: { sound: "reel-stop" },
  },
  options?: {
    readonly grid?: readonly (readonly string[])[];
    readonly symbols?: readonly string[];
    readonly stripPadding?: ReelGrid["stripPadding"];
    readonly columns?: number;
    readonly rows?: number;
    readonly reducedMotion?: boolean;
    /** The test draws the frames itself, with `draw`. */
    readonly byHand?: boolean;
    /** The events of the round, and how many of them have been shown. */
    readonly round?: {
      readonly events: Json;
      readonly cursor: number;
    };
  },
) {
  const clock = createStandInClock();
  const stage = createStandInStage(clock.system, {
    table: {
      elements: {
        reels: opening,
        bg: { x: 0, y: 0, width: 300, height: 240 },
      },
      reels: {
        element: "reels",
        opening,
        columns: options?.columns ?? 3,
        rows: options?.rows ?? 3,
        ...(options?.symbols && { symbols: options.symbols }),
        ...(options?.stripPadding && { stripPadding: options.stripPadding }),
      },
    },
  });
  if (options?.reducedMotion) {
    stage.setReducedMotion(true);
  }
  const audio = createStandInAudio(clock.system, bank);
  /** Time that passed without a frame, as in a page that nobody sees. */
  let unseen = 0;
  const drawn = new Set<(now: number) => void>();
  const page: Clock = {
    now: () => clock.system.now() + unseen,
    after: (ms, run) => clock.system.after(ms, run),
    eachFrame: (run) => {
      if (!options?.byHand) {
        return clock.system.eachFrame((now) => run(now + unseen));
      }
      drawn.add(run);
      return () => void drawn.delete(run);
    },
  };
  let gridState = options?.grid;
  /** The reels whose blurred pictures the module asked for. */
  const askedForBlur: number[] = [];
  for (let column = 0; column < (options?.columns ?? 3); column += 1) {
    stage.system.element(area).reel(column).prepareBlur = () =>
      void askedForBlur.push(column);
  }
  const running = reels.create({
    settings: {
      speed: 28,
      stagger: 120,
      bounce: 0.12,
      pullDistance: 0,
      pullMs: 0,
      startStagger: 0,
      minSpinMs: 0,
      speedUpMs: 80,
      springMs: 180,
      knock: "spring",
      blurSpeed: 0,
      tensionSymbol: "",
      tensionCount: 0,
      tensionFirstMs: 800,
      tensionNextMs: 1200,
      tensionDarken: 0.42,
      grid: "shown.grid",
      ...settings,
    },
    references,
    model: {
      read: (field) => {
        if (field === "round.events" && options?.round) {
          return options.round.events;
        }
        if (field === "round.cursor" && options?.round) {
          return options.round.cursor;
        }
        if (gridState) return gridState;
        throw new Error("It has nothing to read.");
      },
      subscribe: () => () => {},
    },
    word: (key) => key,
    system: <System>({ descriptor }: { descriptor: { name: string } }) => {
      if (descriptor.name === clockContract.descriptor.name) {
        return page as System;
      }
      return (
        descriptor.name === audioContract.descriptor.name
          ? audio.system
          : stage.system
      ) as System;
    },
  });
  const columnCount = options?.columns ?? 3;
  /** How far each reel is from rest, in cells. */
  const places = () =>
    Array.from({ length: columnCount }, (_, column) => {
      const { pose } = stage.system.element(area).reel(column);
      expect(pose).toMatchObject({ x: 0, opacity: 1, visible: true });
      return pose.y / cell;
    });
  const isAtRest = () => places().every((place) => place === 0);
  const heard: string[] = [];
  const allEvents: string[] = [];
  const movingEvents: boolean[][] = [];
  running.listen((event, data) => {
    const reel = data["reel"];
    const label = typeof reel === "number" ? `${event} ${reel}` : event;
    allEvents.push(label);
    if (event === "movingChanged") {
      const reels = data["reels"] as boolean[];
      movingEvents.push(reels);
      expect(running.read("movingReels")).toEqual(reels);
      return;
    }
    if (
      event === "reelLanded" ||
      event === "tensionStarted" ||
      event === "tensionEnded"
    ) {
      return;
    }
    heard.push(label);
    // What it says of itself is true at every event.
    expect([event, running.read("isSpinning")]).toEqual([event, !isAtRest()]);
  });
  const settle = async () => {
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
  };
  /** One frame at a time, as in a page. Looks at each when asked. */
  const advance = async (ms: number, look = () => {}) => {
    for (let passed = 0; passed < ms; passed += 16) {
      await settle();
      clock.advance(16);
      look();
    }
    await settle();
  };
  /** Calls a trigger, and says whether it has settled. */
  const call = (trigger: string, data?: Data) => {
    const state = { settled: false };
    void running.call(trigger, data).then(() => (state.settled = true));
    return state;
  };
  return {
    askedForBlur,
    clock,
    stage,
    running,
    heard,
    allEvents,
    movingEvents,
    playing: audio.playing,
    started: audio.started,
    takes: audio.takes,
    places,
    isAtRest,
    advance,
    settle,
    call,
    setGrid: (next: readonly (readonly string[])[]) => {
      gridState = next;
    },
    hide: (ms: number) => void (unseen += ms),
    draw: () => {
      for (const run of [...drawn]) run(page.now());
    },
  };
}

/** Long enough for any motion here to end. */
const long = 3000;

it("is described as its sample in the core says", () => {
  const sample = new URL(
    "../../../../engine/core/schemas/samples/valid/frontend/modules/reels.json",
    import.meta.url,
  );
  expect(descriptor).toEqual(JSON.parse(readFileSync(sample, "utf8")));
});

describe("a spin", () => {
  it("speeds up, says so at full speed, and goes on", async () => {
    const { call, heard, places, advance, running, clock } = play();
    const spin = call("spin");
    await advance(32);
    expect(spin.settled).toBe(false);
    expect(heard).toEqual([]);
    expect(running.read("isSpinning")).toBe(true);
    await advance(400);
    expect(spin.settled).toBe(true);
    expect(heard).toEqual(["spinning"]);
    // 28 cells a second, within the three cells that a reel is long.
    const [before = 0] = places();
    clock.advance(16);
    const [after = 0] = places();
    expect((after - before + 3) % 3).toBeCloseTo(28 * 0.016);
    await advance(long, () => {
      for (const place of places()) {
        expect(place).toBeGreaterThanOrEqual(0);
        expect(place).toBeLessThan(3);
      }
    });
    expect(heard).toEqual(["spinning"]);
  });

  it("goes on when it is asked for again", async () => {
    const { call, heard, places, advance, settle, clock } = play();
    const first = call("spin");
    await advance(64);
    const at = places();
    const second = call("spin");
    expect(places()).toEqual(at);
    await advance(400);
    expect([first.settled, second.settled]).toEqual([true, true]);
    const third = call("spin");
    await settle();
    expect(third.settled).toBe(true);
    expect(heard).toEqual(["spinning", "spinning", "spinning"]);
    expect(clock.waiting()).toBe(1);
  });
});

it("is at full speed only once a frame has shown it", async () => {
  const { call, heard, advance, settle, hide, isAtRest } = play();
  const first = call("spin");
  hide(10_000);
  const second = call("spin");
  await settle();
  expect([first.settled, second.settled]).toEqual([false, false]);
  expect(heard).toEqual([]);
  await advance(16);
  expect([first.settled, second.settled]).toEqual([true, true]);
  expect(isAtRest()).toBe(false);
});

describe("a stop", () => {
  it("stops the reels one after the other, each exactly at rest", async () => {
    const { call, heard, places, advance, clock, running } = play();
    call("spin");
    await advance(500);
    const stop = call("stop");
    const stoppedAt: number[] = [];
    let passed = 0;
    await advance(long, () => {
      passed += 16;
      for (const [reel, place] of places().entries()) {
        const isHeard = heard.includes(`reelStopped ${reel}`);
        if (isHeard) {
          stoppedAt[reel] ??= passed;
          expect(place).toBe(0);
        }
      }
    });
    expect(heard).toEqual([
      "spinning",
      "reelStopped 0",
      "reelStopped 1",
      "reelStopped 2",
      "stopped",
    ]);
    expect(stop.settled).toBe(true);
    const [first = 0, second = 0, third = 0] = stoppedAt;
    // 120 ms is three whole cells at 28 a second, to the frame.
    expect(Math.abs(second - first - 107)).toBeLessThanOrEqual(16);
    expect(Math.abs(third - second - 107)).toBeLessThanOrEqual(16);
    expect(running.read("isSpinning")).toBe(false);
    // It asks for frames only while it moves.
    expect(clock.waiting()).toBe(0);
  });

  it.each([
    ["in the lift", { pullDistance: 0.14, pullMs: 150 }],
    ["as a knock rings", { knock: "ringing", bounce: 0.12 }],
  ])(
    "keeps reels that repeat their grid covered, also above rest %s",
    async (_, settings) => {
      const { call, places, advance } = play({ stagger: 0, ...settings });
      const seen: number[] = [];
      const look = () => void seen.push(...places());
      call("spin");
      await advance(500, look);
      call("stop");
      await advance(long, look);
      // A strip above its place would leave a line of nothing at the bottom, so it is
      // drawn a grid further down, where its repeated rows cover the opening.
      expect(Math.min(...seen)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...seen)).toBeLessThan(3);
      expect(places()).toEqual([0, 0, 0]);
    },
  );

  it("goes below rest by the bounce and no further, and comes back", async () => {
    const { call, places, advance } = play({ stagger: 0, bounce: 0.5 });
    call("spin");
    await advance(500);
    call("stop");
    const seen: number[] = [];
    await advance(long, () => void seen.push(places()[0] ?? 0));
    const end = seen.lastIndexOf(seen.findLast((place) => place > 0) ?? 0);
    const bounce = seen.slice(end - 6, end + 1);
    expect(Math.max(...bounce)).toBeLessThanOrEqual(0.5);
    expect(Math.max(...bounce)).toBeGreaterThan(0.4);
    expect(seen.at(-1)).toBe(0);
  });

  it("marks every frame from a reel's arrival on as landed, through its bounce", async () => {
    const { stage, call, advance } = play(
      { stagger: 0, bounce: 0.5 },
      undefined,
      { symbols: ["top", "a", "b", "c"] },
    );
    const frames: ReelFrame[] = [];
    stage.system
      .element(area)
      .reel(0)
      .onRoll((frame) => {
        if (frame && frame !== "move" && frame.landsAt !== undefined) {
          frames.push(frame);
        }
      });
    call("spin");
    await advance(600);
    call("stop");
    await advance(2500);
    const arrived = frames.findIndex((frame) => frame.landed);
    expect(arrived).toBeGreaterThan(0);
    for (const frame of frames.slice(0, arrived)) {
      expect(frame.distance).toBeLessThan(frame.landsAt!);
    }
    const swinging = frames.slice(arrived).filter((frame) => !frame.settled);
    expect(swinging.every((frame) => frame.landed)).toBe(true);
    expect(swinging.some((frame) => frame.distance > frame.landsAt!)).toBe(
      true,
    );
  });

  it("marks a landing without a bounce as landed while its blur fades", async () => {
    const { stage, call, advance } = play(
      // The other reels still run when the first one lands.
      { stagger: 2000, bounce: 0, blurSpeed: 14 },
      undefined,
      { symbols: ["top", "a", "b", "c"] },
    );
    const standing: ReelFrame[] = [];
    stage.system
      .element(area)
      .reel(0)
      .onRoll((frame) => {
        if (!frame || frame === "move" || frame.settled) return;
        if (frame.distance === frame.landsAt) standing.push(frame);
      });
    call("spin");
    await advance(600);
    call("stop");
    for (let ms = 0; ms < 3000 && standing.length === 0; ms += 16) {
      await advance(16);
    }
    await advance(48);
    expect(standing.length).toBeGreaterThan(0);
    expect(standing.every((frame) => frame.landed)).toBe(true);
  });

  it("does nothing without a spin, but says that all is at rest", async () => {
    const { call, heard, settle, isAtRest, clock } = play();
    const stop = call("stop");
    await settle();
    expect(stop.settled).toBe(true);
    expect(heard).toEqual(["stopped"]);
    expect(isAtRest()).toBe(true);
    expect(clock.waiting()).toBe(0);
  });

  it.each([0, 64])(
    "waits for full speed when it is asked for %i ms after a spin",
    async (ms) => {
      const { call, heard, advance, isAtRest } = play();
      const spin = call("spin");
      await advance(ms);
      const stop = call("stop");
      await advance(long);
      expect(heard).toEqual([
        "spinning",
        "reelStopped 0",
        "reelStopped 1",
        "reelStopped 2",
        "stopped",
      ]);
      expect([spin.settled, stop.settled]).toEqual([true, true]);
      expect(isAtRest()).toBe(true);
    },
  );

  it("goes on when it is asked for again", async () => {
    const { call, heard, advance } = play();
    call("spin");
    await advance(500);
    const first = call("stop");
    await advance(250);
    const second = call("stop");
    await advance(long);
    expect([first.settled, second.settled]).toEqual([true, true]);
    expect(heard.filter((event) => event.startsWith("reelStopped"))).toEqual([
      "reelStopped 0",
      "reelStopped 1",
      "reelStopped 2",
    ]);
    expect(heard.slice(-2)).toEqual(["stopped", "stopped"]);
  });

  const { speed, stagger, bounce } = descriptor.settings;
  const ends = ({ min, max }: { min: number; max: number }) => [min, max];
  it.each(
    ends(speed).flatMap((speed) =>
      ends(stagger).flatMap((stagger) =>
        ends(bounce).map((bounce) => ({ speed, stagger, bounce })),
      ),
    ),
  )("comes to its end with %o", async (settings) => {
    const { call, heard, places, advance, isAtRest, clock } = play(settings);
    const spin = call("spin");
    await advance(500);
    const stop = call("stop");
    await advance(15_000, () => {
      for (const place of places()) expect(place).not.toBeNaN();
    });
    expect([spin.settled, stop.settled]).toEqual([true, true]);
    expect(heard.at(-1)).toBe("stopped");
    expect(isAtRest()).toBe(true);
    expect(clock.waiting()).toBe(0);
  });
});

describe("a stop at once", () => {
  it.each([
    ["at rest", 0, undefined, []],
    ["while they speed up", 64, undefined, [0, 1, 2]],
    ["at full speed", 500, undefined, [0, 1, 2]],
    ["as they start to stop", 500, 32, [0, 1, 2]],
    ["when one has stopped", 500, 450, [1, 2]],
  ] as const)(
    "puts the reels at rest %s, and settles what it overtakes",
    async (_, spinning, stopping, left) => {
      const { call, heard, advance, settle, isAtRest, clock } = play();
      const calls = [];
      if (spinning > 0) {
        calls.push(call("spin"));
        await advance(spinning);
      }
      if (stopping !== undefined) {
        calls.push(call("stop"));
        await advance(stopping);
      }
      heard.length = 0;
      calls.push(call("stopAtOnce"));
      expect(isAtRest()).toBe(true);
      expect(heard).toEqual(left.map((reel) => `reelStopped ${reel}`));
      await settle();
      expect(calls.every(({ settled }) => settled)).toBe(true);
      // Also when the spin that it overtakes has to say that it is over.
      expect(heard.at(-1)).toBe("stopped");
      const after = heard.length;
      await advance(long);
      expect(heard).toHaveLength(after);
      expect(clock.waiting()).toBe(0);
    },
  );
});

it("puts the reels at rest before it spins them again, when they were stopping", async () => {
  const { call, heard, advance, settle, isAtRest } = play();
  call("spin");
  await advance(500);
  const stop = call("stop");
  await advance(450);
  expect(heard).toEqual(["spinning", "reelStopped 0"]);
  const spin = call("spin");
  expect(isAtRest()).toBe(true);
  await settle();
  expect(stop.settled).toBe(true);
  expect(heard.slice(2)).toEqual(["reelStopped 1", "reelStopped 2", "stopped"]);
  await advance(500);
  expect(spin.settled).toBe(true);
  expect(isAtRest()).toBe(false);
  const last = call("stop");
  await advance(long);
  expect(last.settled).toBe(true);
  expect(isAtRest()).toBe(true);
});

describe("a rest", () => {
  const grid = [
    ["top", "a", "b"],
    ["top", "a", "b"],
    ["top", "b", "c"],
  ];
  const settings = { minSpinMs: 600, tensionSymbol: "top", tensionCount: 3 };
  const open = () =>
    play(settings, undefined, { grid, symbols: ["top", "a", "b", "c"] });

  it.each([16, 200, 2000])(
    "after %d ms lands the reels as a stop does, and holds none back",
    async (ms) => {
      const rested = open();
      const stopped = open();
      const spins = [rested.call("spin"), stopped.call("spin")];
      await rested.advance(ms);
      await stopped.advance(ms);
      rested.running.rest?.();
      rested.running.rest?.();
      stopped.call("stop");
      const seen: number[][] = [];
      const expected: number[][] = [];
      await rested.advance(long, () => seen.push(rested.places()));
      await stopped.advance(long, () => expected.push(stopped.places()));
      expect(rested.isAtRest()).toBe(true);
      expect(rested.playing()).toEqual([]);
      expect(spins.map((spin) => spin.settled)).toEqual([true, true]);
      expect(rested.allEvents).not.toContain("tensionStarted");
      // Only a stop that Anticipation holds back goes another way.
      if (!stopped.allEvents.includes("tensionStarted")) {
        expect(seen).toEqual(expected);
      }
    },
  );

  it("does nothing without a spin", () => {
    const { running, isAtRest } = open();
    running.rest?.();
    expect(isAtRest()).toBe(true);
  });
});

describe("a snap", () => {
  it("works before anything was called, and twice", () => {
    const { running, isAtRest, heard } = play();
    running.snap();
    running.snap();
    expect(isAtRest()).toBe(true);
    expect(heard).toEqual([]);
  });

  it("ends everything at every frame of a spin and a stop", async () => {
    // A whole spin and stop takes less than 80 frames.
    for (let at = 0; at < 80; at += 1) {
      const { call, running, heard, advance, isAtRest, clock } = play();
      const spin = call("spin");
      let stop: { settled: boolean } | undefined;
      for (let frame = 0; frame < at; frame += 1) {
        if (frame === 20) stop = call("stop");
        await advance(16);
      }
      const settled = [spin.settled, stop?.settled];
      const before = heard.length;
      running.snap();
      expect(isAtRest()).toBe(true);
      expect(running.read("isSpinning")).toBe(false);
      expect(clock.waiting()).toBe(0);
      await advance(500);
      expect(isAtRest()).toBe(true);
      expect(heard).toHaveLength(before);
      expect([spin.settled, stop?.settled]).toEqual(settled);

      const again = call("spin");
      await advance(500);
      expect(again.settled).toBe(true);
    }
  });

  it.each(["stop", "stopAtOnce", "spin"])(
    "ends a %s from inside an event of it",
    async (trigger) => {
      const { call, running, heard, advance, isAtRest, clock } = play();
      call("spin");
      await advance(500);
      if (trigger === "spin") {
        call("stop");
        await advance(32);
      }
      running.listen((event) => {
        if (event === "reelStopped") running.snap();
      });
      heard.length = 0;
      const called = call(trigger);
      await advance(long);
      expect(heard).toEqual(["reelStopped 0"]);
      expect(called.settled).toBe(false);
      expect(isAtRest()).toBe(true);
      expect(clock.waiting()).toBe(0);
    },
  );
});

describe("the sounds", () => {
  const spin = "reel-spin";
  const stop = "reel-stop";

  it.each([120, 0])(
    "last from the start of a spin until the last reel is at rest, with a stagger of %i",
    async (stagger) => {
      const { call, heard, playing, started, advance, isAtRest } = play({
        stagger,
        // Without a knock, a reel is at rest in the frame in which it stops.
        bounce: 0,
      });
      call("spin");
      expect(playing()).toEqual([spin]);
      await advance(500);
      expect(playing()).toEqual([spin]);
      call("stop");
      await advance(long, () => {
        expect(playing().includes(spin)).toBe(!isAtRest());
        // One for each reel that has landed so far.
        const landed = heard.filter((event) => event.startsWith("reelStopped"));
        expect(started()).toEqual([spin, ...landed.map(() => stop)]);
      });
      expect(started()).toEqual([spin, stop, stop, stop]);
      expect(playing()).toEqual([]);
    },
  );

  it.each([120, 0])(
    "name the reel that each stop is for, with a stagger of %i",
    async (stagger) => {
      const { call, takes, advance } = play({ stagger });
      call("spin");
      await advance(500);
      call("stop");
      await advance(long);
      expect(
        takes()
          .slice(1)
          .map(({ place }) => place),
      ).toEqual([0, 1, 2]);
    },
  );

  it.each(["a snap", "stopAtOnce"])(
    "end with %s, also that of a reel that has just landed",
    async (how) => {
      const { call, running, heard, playing, started, advance } = play({
        bounce: 0,
      });
      call("spin");
      await advance(500);
      call("stop");
      await advance(256);
      expect(heard).toEqual(["spinning", "reelStopped 0"]);
      expect(playing()).toEqual([spin, stop]);
      if (how === "a snap") running.snap();
      else call("stopAtOnce");
      expect(playing()).toEqual([]);
      await advance(long);
      expect(started()).toEqual([spin, stop]);
    },
  );

  it("have one loop when a spin starts again during a stop", async () => {
    const { call, playing, advance } = play();
    call("spin");
    await advance(500);
    call("stop");
    await advance(350);
    call("spin");
    call("spin");
    expect(playing().filter((id) => id === spin)).toEqual([spin]);
    await advance(500);
    expect(playing()).toEqual([spin]);
    call("stop");
    await advance(long);
    expect(playing()).toEqual([]);
  });

  it("are skipped when they are not set", async () => {
    const { call, heard, started, advance } = play({}, { cells: area });
    call("spin");
    call("stop");
    await advance(long);
    expect(heard.at(-1)).toBe("stopped");
    expect(started()).toEqual([]);
  });
});

describe("a listener that fails", () => {
  const failOnce = (running: Running) => {
    let failed = false;
    running.listen((event) => {
      if (event !== "reelStopped" || failed) return;
      failed = true;
      throw new Error("It cannot listen.");
    });
  };

  it.each([
    ["stopAtOnce", "before full speed", 64, false],
    ["stopAtOnce", "in a stop", 500, true],
    ["spin", "in a stop", 500, true],
  ])(
    "holds up nothing that %s overtakes %s",
    async (trigger, _, ms, isStopping) => {
      const { call, running, advance, settle, isAtRest, clock } = play();
      const overtaken = [call("spin")];
      await advance(ms);
      if (isStopping) {
        overtaken.push(call("stop"));
        await advance(32);
      }
      failOnce(running);
      await expect(running.call(trigger)).rejects.toThrow("cannot listen");
      await settle();
      expect(overtaken.every(({ settled }) => settled)).toBe(true);
      expect(isAtRest()).toBe(true);
      expect(clock.waiting()).toBe(0);
    },
  );

  it("does not hold up a stop of its own either", async () => {
    const { call, running, advance, isAtRest } = play();
    call("spin");
    await advance(500);
    failOnce(running);
    const stop = call("stop");
    await expect(advance(long)).rejects.toThrow("cannot listen");
    await advance(long);
    expect(stop.settled).toBe(true);
    expect(isAtRest()).toBe(true);
  });
});

it("works without its cells", async () => {
  const { call, heard, advance, clock } = play({}, {});
  const spin = call("spin");
  await advance(500);
  const stop = call("stop");
  await advance(long);
  expect([spin.settled, stop.settled]).toEqual([true, true]);
  expect(heard).toEqual(["spinning", "stopped"]);
  expect(clock.waiting()).toBe(0);
});

describe("per-reel moving state", () => {
  it("reports each reel moving from the spin trigger on, before the first frame, while isSpinning stays unchanged", async () => {
    const { call, running, movingEvents, advance } = play();
    expect(running.read("movingReels")).toEqual([false, false, false]);
    expect(running.read("isSpinning")).toBe(false);

    call("spin");
    // Immediately after trigger, before any frame has run:
    expect(running.read("movingReels")).toEqual([true, true, true]);
    expect(running.read("isSpinning")).toBe(false);
    expect(movingEvents).toEqual([[true, true, true]]);

    await advance(500);
    expect(running.read("isSpinning")).toBe(true);

    call("stop");
    // Advance until reel 0 lands while reels 1 and 2 still spin.
    let sawReel0Stopped = false;
    await advance(long, () => {
      const m = running.read("movingReels") as boolean[];
      if (m[0] === false && m[2] === true) sawReel0Stopped = true;
    });
    expect(sawReel0Stopped).toBe(true);
    expect(running.read("movingReels")).toEqual([false, false, false]);
    expect(movingEvents).toEqual([
      [true, true, true],
      [false, true, true],
      [false, false, true],
      [false, false, false],
    ]);
  });

  it("announces movingChanged before reelLanded and reelStopped and includes the reel's cell positions", async () => {
    const { call, running, advance } = play({ bounce: 0 });
    const order: string[] = [];
    let positions0: unknown;
    running.listen((event, data) => {
      if (event === "movingChanged") {
        order.push(`moving:${JSON.stringify(data["reels"])}`);
      } else if (event === "reelLanded") {
        order.push(`landed:${Number(data["reel"])}`);
        if (data["reel"] === 0) positions0 = data["positions"];
      } else if (event === "reelStopped") {
        order.push(`stopped:${Number(data["reel"])}`);
      }
    });
    call("spin");
    await advance(500);
    call("stop");
    await advance(long);
    expect(positions0).toEqual([
      [0, 0],
      [0, 1],
      [0, 2],
    ]);
    expect(order).toEqual([
      "moving:[true,true,true]",
      "moving:[false,true,true]",
      "landed:0",
      "stopped:0",
      "moving:[false,false,true]",
      "landed:1",
      "stopped:1",
      "moving:[false,false,false]",
      "landed:2",
      "stopped:2",
    ]);
  });

  it("clears movingReels on stopAtOnce even before the first frame, and silently on snap", async () => {
    const { call, running, movingEvents, settle } = play();
    call("spin");
    expect(running.read("movingReels")).toEqual([true, true, true]);
    call("stopAtOnce");
    await settle();
    expect(running.read("movingReels")).toEqual([false, false, false]);
    expect(movingEvents).toEqual([
      [true, true, true],
      [false, false, false],
    ]);

    movingEvents.length = 0;
    call("spin");
    expect(running.read("movingReels")).toEqual([true, true, true]);
    running.snap();
    expect(running.read("movingReels")).toEqual([false, false, false]);
    // Snap is silent: no second movingChanged event.
    expect(movingEvents).toEqual([[true, true, true]]);
  });

  it("allows stopAtOnce from the first movingChanged listener without failing", async () => {
    const { running, settle } = play();
    const stopListener = running.listen((event, data) => {
      if (event === "movingChanged" && (data["reels"] as boolean[])[0]) {
        stopListener();
        void running.call("stopAtOnce");
      }
    });
    await expect(running.call("spin")).resolves.toBeDefined();
    await settle();
    expect(running.read("movingReels")).toEqual([false, false, false]);
    expect(running.read("isSpinning")).toBe(false);
  });
});

describe("weighted reels and tension", () => {
  const weightedDefaults = {
    speed: 28,
    stagger: 280,
    bounce: 0.12,
    pullDistance: 0.14,
    pullMs: 150,
    startStagger: 80,
    minSpinMs: 1200,
    springMs: 320,
    blurSpeed: 14,
  };

  it("announces reelLanded (with stopSound) before reelStopped (320 ms later)", async () => {
    const { call, allEvents, started, advance } = play(weightedDefaults);
    call("spin");
    await advance(600);
    call("stop");
    const times = new Map<string, number>();
    let elapsed = 600;
    await advance(3000, () => {
      elapsed += 16;
      for (const e of allEvents) {
        if (!times.has(e)) times.set(e, elapsed);
      }
    });

    // These reels repeat their grid, so the 31 cells of the first stop become 33:
    // 1,259 ms. It rests 320 ms later.
    const land0 = times.get("reelLanded 0")!;
    const stop0 = times.get("reelStopped 0")!;
    expect(Math.abs(land0 - 1259)).toBeLessThanOrEqual(16);
    expect(Math.abs(stop0 - land0 - 320)).toBeLessThanOrEqual(16);
    expect(times.get("reelLanded 1")! - land0).toBeCloseTo(280, -2);
    expect(started().filter((s) => s === "reel-stop")).toHaveLength(3);
  });

  it("starts tension only from landed reels, and ends at once when the third symbol lands", async () => {
    const gridA = [
      ["top", "a", "b"],
      ["top", "a", "b"],
      ["a", "b", "c"],
    ];
    const gridB = [
      ["top", "a", "b"],
      ["top", "a", "b"],
      ["top", "b", "c"],
    ];
    const settings = {
      ...weightedDefaults,
      tensionSymbol: "top",
      tensionCount: 3,
      tensionFirstMs: 800,
      tensionNextMs: 1200,
    };

    const runA = play(settings, undefined, {
      grid: gridA,
      symbols: ["top", "a", "b", "c"],
    });
    const runB = play(settings, undefined, {
      grid: gridB,
      symbols: ["top", "a", "b", "c"],
    });
    runA.call("spin");
    runB.call("spin");
    await runA.advance(600);
    await runB.advance(600);
    runA.call("stop");
    runB.call("stop");

    // Up to reel 1 landing (just before reel 2 lands), both rounds behave identically.
    await runA.advance(1400);
    await runB.advance(1400);
    expect(runA.allEvents).toEqual(runB.allEvents);
    expect(runA.allEvents).toContain("tensionStarted");
    expect(runA.allEvents).not.toContain("tensionEnded");

    // Finish both rounds: runA ends tension when reel 2 stops (no 3rd top), runB when reel 2 lands (3rd top).
    await runA.advance(3000);
    await runB.advance(3000);
    expect(runA.allEvents).toContain("tensionEnded");
    expect(runB.allEvents).toContain("tensionEnded");
  });

  it("neither lifts nor knocks more than a third with less movement", async () => {
    const { stage, call, places, allEvents, advance } = play(weightedDefaults);
    stage.setReducedMotion(true);
    const spin = call("spin");
    await advance(140);
    expect(places()[0]).toBeGreaterThanOrEqual(0);
    await advance(460);
    expect(spin.settled).toBe(true);
    call("stop");
    let lowest = 0;
    await advance(1200, () => {
      if (!allEvents.includes("reelLanded 0")) return;
      lowest = Math.max(lowest, places()[0] ?? 0);
    });
    expect(lowest).toBeGreaterThan(0.12 * 0.3 * 0.9);
    expect(lowest).toBeLessThanOrEqual(0.12 * 0.3);
  });

  it("eases background darkening in during tension and out on end, stopAtOnce, or snap", async () => {
    const bg = { scene: "table", element: "bg" };
    const { stage, call, running, advance } = play(
      {
        ...weightedDefaults,
        tensionSymbol: "top",
        tensionCount: 3,
        tensionDarken: 0.42,
      },
      {
        cells: area,
        background: bg,
        spinLoop: { sound: "reel-spin" },
        stopSound: { sound: "reel-stop" },
      },
      {
        grid: [
          ["top", "a", "b"],
          ["top", "a", "b"],
          ["a", "b", "c"],
        ],
        symbols: ["top", "a", "b", "c"],
      },
    );
    const shadeOf = () =>
      stage.snapshot().scenes["table"]?.elements["bg"]?.shade ?? 1;

    call("spin");
    await advance(600);
    call("stop");
    // Advance until reel 1 lands and tension starts (~1480 ms).
    await advance(960);
    expect(shadeOf()).toBeLessThan(1);
    // After 320 ms, reaches 1 - 0.42 = 0.58.
    await advance(350);
    expect(shadeOf()).toBeCloseTo(0.58, 2);

    // Pressing stopAtOnce eases darkening back out to 1.
    call("stopAtOnce");
    expect(shadeOf()).toBeLessThan(1);
    await advance(400);
    expect(shadeOf()).toBe(1);

    // Snap resets darkening immediately.
    call("spin");
    await advance(600);
    call("stop");
    await advance(1300);
    expect(shadeOf()).toBeLessThan(1);
    running.snap();
    expect(shadeOf()).toBe(1);
  });

  it("decays blur smoothly at most 1/120 ms on landing (with spring, without spring, and in reducedMotion) and cuts at once on stopAtOnce", async () => {
    for (const variant of ["spring", "no-spring", "reduced"] as const) {
      const settings = {
        ...weightedDefaults,
        bounce: variant === "no-spring" ? 0 : 0.12,
      };
      const { stage, call, advance } = play(settings, undefined, {
        symbols: ["top", "a", "b", "c"],
        reducedMotion: variant === "reduced",
      });
      const blurs: number[] = [];
      const reel0 = stage.system.element(area).reel(0);
      reel0.onRoll((frame) => {
        if (frame && frame !== "move") {
          blurs.push(frame.blur ?? 0);
        }
      });

      call("spin");
      await advance(600);
      call("stop");
      await advance(2500);

      // Must reach full blur and decay smoothly (never drop more than 16/120 + epsilon in one 16 ms frame).
      expect(Math.max(...blurs), variant).toBeGreaterThan(0.95);
      for (let i = 1; i < blurs.length; i += 1) {
        const drop = blurs[i - 1]! - blurs[i]!;
        expect(
          drop,
          `${variant}: frame ${i} dropped from ${blurs[i - 1]} to ${blurs[i]}`,
        ).toBeLessThanOrEqual(16 / 120 + 0.02);
      }
      expect(blurs.at(-1), `${variant} ends at 0 blur`).toBe(0);
    }

    // Pressing stopAtOnce cuts blur to 0 immediately.
    const { stage, call, advance } = play(weightedDefaults, undefined, {
      symbols: ["top", "a", "b", "c"],
    });
    let lastBlur = -1;
    stage.system
      .element(area)
      .reel(0)
      .onRoll((frame) => {
        if (frame && frame !== "move") lastBlur = frame.blur ?? 0;
      });
    call("spin");
    await advance(700);
    expect(lastBlur).toBeGreaterThan(0.9);
    call("stopAtOnce");
    expect(lastBlur).toBe(0);
  });

  it("keeps reel velocity continuous without jumping when a third special symbol ends tension", async () => {
    const grid = [
      ["top", "a", "b"],
      ["top", "a", "b"],
      ["top", "a", "b"],
      ["a", "b", "c"],
      ["a", "b", "c"],
    ];
    const { stage, call, advance } = play(
      {
        ...weightedDefaults,
        tensionSymbol: "top",
        tensionCount: 3,
        tensionFirstMs: 800,
        tensionNextMs: 1200,
      },
      undefined,
      {
        grid,
        symbols: ["top", "a", "b", "c"],
        columns: 5,
      },
    );
    const distances: { ms: number; d: number }[] = [];
    let elapsed = 0;
    const reel3 = stage.system.element(area).reel(3);
    reel3.onRoll((frame) => {
      if (frame && frame !== "move" && !frame.settled) {
        distances.push({ ms: elapsed, d: frame.distance });
      }
    });

    call("spin");
    await advance(600, () => {
      elapsed += 16;
    });
    call("stop");
    // Advance until reel 3 lands (after reel 2 lands with 3rd top symbol around 2560 ms).
    await advance(3500, () => {
      elapsed += 16;
    });

    // Check frame-to-frame speed continuity across the whole spin after speed-up (including
    // stop-planning rounding, at most 3%), and around tension end (< 0.5 cells/s).
    const velocities: { ms: number; v: number }[] = [];
    for (let i = 1; i < distances.length; i += 1) {
      const dt = distances[i]!.ms - distances[i - 1]!.ms;
      if (dt > 0) {
        velocities.push({
          ms: distances[i]!.ms,
          v: ((distances[i]!.d - distances[i - 1]!.d) / dt) * 1000,
        });
      }
    }
    const cruiseToEnd = velocities.filter((x) => x.ms >= 760 && x.ms <= 2800);
    expect(cruiseToEnd.length).toBeGreaterThan(20);
    for (let i = 1; i < cruiseToEnd.length; i += 1) {
      const prevV = cruiseToEnd[i - 1]!.v;
      const curV = cruiseToEnd[i]!.v;
      const relStep = Math.abs(curV - prevV) / Math.max(prevV, curV, 1);
      expect(
        relStep,
        `whole-spin speed step from ${prevV.toFixed(2)} to ${curV.toFixed(2)} at ${cruiseToEnd[i]!.ms} ms exceeds 3%`,
      ).toBeLessThanOrEqual(0.03);
    }
    const aroundReplan = velocities.filter((x) => x.ms >= 2200 && x.ms <= 2800);
    expect(aroundReplan.length).toBeGreaterThan(5);
    for (let i = 1; i < aroundReplan.length; i += 1) {
      const dv = Math.abs(aroundReplan[i]!.v - aroundReplan[i - 1]!.v);
      expect(
        dv,
        `speed jumped from ${aroundReplan[i - 1]!.v.toFixed(2)} to ${aroundReplan[i]!.v.toFixed(2)} at ${aroundReplan[i]!.ms} ms`,
      ).toBeLessThan(0.5);
    }
  });

  it("without a spring, darkening eases back to exactly 1.0 within 320 ms and an early spin continues from current brightness", async () => {
    const bg = { scene: "table", element: "bg" };
    const { clock, stage, call, running, advance } = play(
      {
        ...weightedDefaults,
        bounce: 0,
        tensionSymbol: "top",
        tensionCount: 3,
        tensionDarken: 0.42,
      },
      {
        cells: area,
        background: bg,
        spinLoop: { sound: "reel-spin" },
        stopSound: { sound: "reel-stop" },
      },
      {
        grid: [
          ["top", "a", "b"],
          ["top", "a", "b"],
          ["a", "b", "c"],
        ],
        symbols: ["top", "a", "b", "c"],
      },
    );
    const shadeOf = () =>
      stage.snapshot().scenes["table"]?.elements["bg"]?.shade ?? 1;
    let lastLandAt = -1;
    running.listen((event, data) => {
      if (event === "reelLanded" && data["reel"] === 2) {
        lastLandAt = clock.system.now();
      }
    });

    // 1. Complete ease-out without interruption: reaches exactly 1.0 within 320 ms of last landing.
    call("spin");
    await advance(600);
    call("stop");
    for (let i = 0; i < 400 && lastLandAt < 0; i += 1) {
      await advance(16);
    }
    expect(lastLandAt).toBeGreaterThan(0);
    expect(shadeOf()).toBeLessThan(1);
    await advance(320);
    expect(
      shadeOf(),
      "shade reaches exact 1.0 within 320 ms of last landing",
    ).toBe(1);

    // 2. Start a new spin mid-ease-out (128 ms after last landing): starts from current
    //    brightness without jumping down and finishes reaching exact 1.0 without staying dark.
    lastLandAt = -1;
    call("spin");
    await advance(600);
    call("stop");
    for (let i = 0; i < 400 && lastLandAt < 0; i += 1) {
      await advance(16);
    }
    await advance(128);
    const midShade = shadeOf();
    expect(midShade).toBeGreaterThan(0.58);
    expect(midShade).toBeLessThan(1);

    call("spin");
    await advance(16);
    const afterSpinStart = shadeOf();
    expect(
      afterSpinStart,
      "early spin continues brightening from current shade instead of snapping dark",
    ).toBeGreaterThanOrEqual(midShade);
    await advance(256);
    expect(shadeOf(), "early spin reaches exact 1.0 without staying dark").toBe(
      1,
    );
  });

  it("ends tension at the last reel's landing so darkening clears completely by rest, and never announces tensionEnded twice", async () => {
    const bg = { scene: "table", element: "bg" };
    const { clock, stage, call, running, advance } = play(
      {
        ...weightedDefaults,
        tensionSymbol: "top",
        tensionCount: 3,
        tensionDarken: 0.42,
      },
      {
        cells: area,
        background: bg,
        spinLoop: { sound: "reel-spin" },
        stopSound: { sound: "reel-stop" },
      },
      {
        // Tension miss: 2 tops on reels 0 and 1, none on reels 2..4.
        grid: [
          ["top", "a", "b"],
          ["top", "a", "b"],
          ["a", "b", "c"],
          ["a", "b", "c"],
          ["a", "b", "c"],
        ],
        symbols: ["top", "a", "b", "c"],
        columns: 5,
      },
    );
    const shadeOf = () =>
      stage.snapshot().scenes["table"]?.elements["bg"]?.shade ?? 1;
    let lastLandAt = -1;
    let tensionEndAt = -1;
    let tensionEndCount = 0;
    let shadeAtStopped = -1;
    running.listen((event, data) => {
      if (event === "reelLanded" && data["reel"] === 4) {
        lastLandAt = clock.system.now();
      } else if (event === "tensionEnded") {
        tensionEndAt = clock.system.now();
        tensionEndCount += 1;
      } else if (event === "stopped") {
        shadeAtStopped = shadeOf();
      }
    });

    call("spin");
    await advance(600);
    call("stop");
    await advance(6000);

    expect(lastLandAt).toBeGreaterThan(0);
    // Tension ends on the exact landing frame of the last reel (not 320 ms later at reelStopped).
    expect(tensionEndAt).toBe(lastLandAt);
    expect(tensionEndCount).toBe(1);
    // By the time the last reel finishes its 320 ms spring and reaches rest, darkening is completely gone.
    expect(shadeAtStopped).toBe(1);
  });

  it("does not start tension when a single reel landing already brings all required special symbols", async () => {
    const { call, allEvents, advance } = play(
      {
        ...weightedDefaults,
        tensionSymbol: "top",
        tensionCount: 3,
        tensionDarken: 0.42,
      },
      {
        cells: area,
        background: { scene: "table", element: "bg" },
        spinLoop: { sound: "reel-spin" },
        stopSound: { sound: "reel-stop" },
      },
      {
        // Reel 0 alone brings all 3 special symbols.
        grid: [
          ["top", "top", "top"],
          ["a", "b", "c"],
          ["a", "b", "c"],
        ],
        symbols: ["top", "a", "b", "c"],
        columns: 3,
      },
    );
    call("spin");
    await advance(600);
    call("stop");
    await advance(3000);
    expect(allEvents).not.toContain("tensionStarted");
    expect(allEvents).not.toContain("tensionEnded");
  });
});

/** The settings that a game gets without naming any. */
const defaults: Record<string, number | string> = Object.fromEntries(
  Object.entries(descriptor.settings).map(([name, field]) => [
    name,
    field.default,
  ]),
);

interface Shown {
  readonly at: number;
  readonly distance: number;
  readonly landsAt: number | undefined;
  readonly landed: boolean;
  readonly settled: boolean;
  readonly trail: number | undefined;
  readonly tint: number | undefined;
}

/** Spins reels with a strip, and notes what each one shows in every frame. */
function spinStrip({
  settings = {},
  reels: columns = 5,
  rows = 3,
  above = 1,
  grid,
  reducedMotion = false,
}: {
  readonly settings?: Record<string, number | string>;
  readonly reels?: number;
  readonly rows?: number;
  readonly above?: number;
  readonly grid?: readonly (readonly string[])[];
  readonly reducedMotion?: boolean;
} = {}) {
  const game = play({ ...defaults, ...settings }, undefined, {
    columns,
    rows,
    symbols: ["a", "b", "x"],
    stripPadding: { above, below: 0, blurAbove: 3, blurBelow: 2 },
    reducedMotion,
    byHand: true,
    ...(grid && { grid }),
  });
  const shown = Array.from({ length: columns }, (_, column) => {
    const frames: Shown[] = [];
    game.stage.system
      .element(area)
      .reel(column)
      .onRoll((frame) => {
        if (!frame || frame === "move") return;
        frames.push({
          at: game.clock.system.now(),
          distance: frame.distance,
          landsAt: frame.landsAt,
          landed: frame.landed === true,
          settled: frame.settled === true,
          trail: frame.trail,
          tint: frame.tint,
        });
      });
    return frames;
  });
  const heardAt = new Map<string, number>();
  game.running.listen((event, data) => {
    const reel = data["reel"];
    const name = typeof reel === "number" ? `${event} ${reel}` : event;
    if (!heardAt.has(name)) heardAt.set(name, game.clock.system.now());
  });
  /** One frame every `step` ms, until the clock shows `until`. */
  const run = async (until: number, step = 1) => {
    while (game.clock.system.now() < until - 1e-6) {
      await game.settle();
      game.clock.advance(Math.min(step, until - game.clock.system.now()));
      game.draw();
    }
    await game.settle();
  };
  const landings = () =>
    shown.map((frames) => frames.find((frame) => frame.landed)?.at ?? NaN);
  return { ...game, shown, heardAt, run, landings };
}

/** The speed in cells a ms between each two frames in which a reel rolls on. */
const speeds = (frames: readonly Shown[], from: number) =>
  frames.flatMap((frame, i) => {
    const before = frames[i - 1];
    // The frame of the landing ends short of a whole step.
    if (!before || before.at < from || frame.landed) return [];
    return [(frame.distance - before.distance) / (frame.at - before.at)];
  });

/** Whether the way only goes on, no faster than `speed`, until the reel lands. */
function expectSteady(frames: readonly Shown[], speed = 0.014) {
  for (const one of speeds(frames, 500)) {
    expect(one).toBeLessThanOrEqual(speed * 1.0001);
    expect(one).toBeGreaterThan(speed * 0.98);
  }
}

const stops = [1049, 1334, 1620, 1906, 2191];

function expectTimes(
  times: readonly number[],
  expected: readonly number[],
  within: number,
) {
  expect(times).toHaveLength(expected.length);
  for (const [i, time] of times.entries()) {
    expect(
      Math.abs(time - expected[i]!),
      `reel ${i}: ${time} ms`,
    ).toBeLessThanOrEqual(within);
  }
}

describe("the blurred pictures", () => {
  it("are asked for only where the reels blur", () => {
    expect(play().askedForBlur).toEqual([]);
    expect(play({ blurSpeed: 7 }).askedForBlur).toEqual([0, 1, 2]);
  });
});

describe("a spin at one speed", () => {
  it.each([5, 3])(
    "stops %i reels on whole cells at even times, without braking",
    async (reels) => {
      const game = spinStrip({ reels });
      game.call("spin");
      game.call("stop");
      await game.run(3000);
      expectTimes(game.landings(), stops.slice(0, reels), 1);
      for (const frames of game.shown) {
        expectSteady(frames);
        const landed = frames.find((frame) => frame.landed)!;
        expect(Number.isInteger(landed.landsAt)).toBe(true);
        const oneBefore = frames.find(
          (frame) => frame.distance >= landed.landsAt! - 1,
        )!;
        // The last cell takes as long as any other.
        expect(landed.at - oneBefore.at).toBeGreaterThanOrEqual(70);
        expect(landed.at - oneBefore.at).toBeLessThanOrEqual(73);
        expect(frames.at(-1)).toMatchObject({
          distance: landed.landsAt,
          settled: true,
        });
      }
      expect(game.heardAt.get("spinning")).toBe(360);
      // At rest a knock's time after the hard stop.
      expect(
        game.heardAt.get("reelStopped 0")! - game.heardAt.get("reelLanded 0")!,
      ).toBeGreaterThanOrEqual(169);
      expect(
        game.heardAt.get("reelStopped 0")! - game.heardAt.get("reelLanded 0")!,
      ).toBeLessThanOrEqual(171);
    },
  );

  it.each([1000 / 60, 1000 / 120])(
    "lands at the same times with a picture every %f ms",
    async (step) => {
      const game = spinStrip();
      game.call("spin");
      game.call("stop");
      await game.run(3000, step);
      expectTimes(game.landings(), stops, step);
      for (const frames of game.shown) expectSteady(frames);
    },
  );

  it("lands at the same times after pictures that were not drawn", async () => {
    const game = spinStrip();
    game.call("spin");
    game.call("stop");
    await game.run(600);
    game.hide(300);
    await game.run(3000);
    // The clock of the test does not count the time that passed unseen.
    expectTimes(
      game.landings().map((at) => at + 300),
      stops,
      1,
    );
  });

  it("goes on at the same speed until a late answer, and keeps the gaps", async () => {
    const game = spinStrip();
    game.call("spin");
    await game.run(2000);
    game.call("stop");
    await game.run(5000);
    const [first = 0, ...others] = game.landings();
    expect(first).toBeGreaterThan(2000);
    for (const [i, at] of others.entries()) {
      expect(Math.abs(at - first - (stops[i + 1]! - stops[0]!))).toBeLessThan(
        2,
      );
    }
    for (const frames of game.shown) {
      expectSteady(frames);
      const planned = frames.find((frame) => frame.landsAt !== undefined)!;
      expect(planned.landsAt! - planned.distance).toBeGreaterThanOrEqual(3);
    }
  });

  it("keeps a game's old times, gap for gap", async () => {
    const speed = 28;
    const game = spinStrip({
      settings: { speed, stagger: 280, startStagger: 80, minSpinMs: 1200 },
    });
    game.call("spin");
    game.call("stop");
    await game.run(3000);
    const times = game.landings();
    const half = 500 / speed;
    expect(Math.abs(times[0]! - 1200)).toBeLessThanOrEqual(half);
    for (let reel = 1; reel < times.length; reel += 1) {
      expect(
        Math.abs(times[reel]! - times[reel - 1]! - 280),
      ).toBeLessThanOrEqual(half);
    }
  });

  it("settles on the cell where it landed, also while it rings above it", async () => {
    const game = spinStrip({
      settings: { knock: "ringing", bounce: 0.032 },
      reels: 3,
    });
    game.call("spin");
    game.call("stop");
    // 160 ms after the first reel's stop.
    await game.run(1209);
    const ringing = game.shown[0]!.at(-1)!;
    expect(ringing.distance).toBeLessThan(ringing.landsAt!);
    expect(ringing.landed).toBe(true);
    game.call("stopAtOnce");
    await game.settle();
    expect(game.shown[0]!.at(-1)).toMatchObject({
      distance: ringing.landsAt,
      settled: true,
    });
  });

  it("is at speed at the same moment with less movement", async () => {
    const game = spinStrip({ reducedMotion: true });
    game.call("spin");
    await game.run(400);
    expect(game.heardAt.get("spinning")).toBe(360);
    expect(game.shown[0]!.every((frame) => frame.distance >= 0)).toBe(true);
  });
});

describe("anticipation", () => {
  const plain = ["a", "b", "a"];
  const one = ["x", "a", "b"];
  const grid = (rows: number, ...columns: (readonly string[])[]) =>
    columns.map((column) =>
      Array.from({ length: rows }, (_, row) => column[row] ?? "a"),
    );
  const tension = { tensionSymbol: "x", tensionCount: 3 };

  /** What each later reel is from its stop when `event` changes where that is. */
  const changes = (frames: readonly Shown[]) =>
    frames.flatMap((frame, i) => {
      const before = frames[i - 1];
      return before?.landsAt !== undefined && before.landsAt !== frame.landsAt
        ? [
            {
              distance: before.distance,
              from: before.landsAt,
              to: frame.landsAt!,
            },
          ]
        : [];
    });

  it.each([
    [3, 2],
    [4, 1],
  ])(
    "adds cells at the same speed, and changes nothing that shows, with %i rows",
    async (rows, above) => {
      const game = spinStrip({
        rows,
        above,
        settings: tension,
        grid: grid(rows, one, one, plain, plain, plain),
      });
      game.call("spin");
      game.call("stop");
      await game.run(7000);
      // 800, 2,000 and 3,200 ms more are 11, 28 and 45 cells.
      expectTimes(
        game.landings(),
        [1049, 1334, 1620 + 786, 1906 + 2000, 2191 + 3214],
        2,
      );
      for (const frames of game.shown) {
        expectSteady(frames);
        for (const change of changes(frames)) {
          const shows = rows + above - 1;
          expect(change.from - change.distance).toBeGreaterThanOrEqual(shows);
          expect(change.to - change.distance).toBeGreaterThanOrEqual(shows);
        }
      }
    },
  );

  it.each([
    [3, 2],
    [4, 1],
  ])(
    "lets the reels go on at the same speed when it ends early, with %i rows",
    async (rows, above) => {
      const game = spinStrip({
        rows,
        above,
        settings: tension,
        grid: grid(rows, one, one, one, plain, plain),
      });
      game.call("spin");
      game.call("stop");
      await game.run(7000);
      const times = game.landings();
      // The limit of a late answer holds, which can cost one cell. Then the gaps.
      expect(times[3]! - times[2]!).toBeGreaterThanOrEqual(284);
      expect(times[3]! - times[2]!).toBeLessThanOrEqual(359);
      expect(Math.abs(times[4]! - times[3]! - 286)).toBeLessThanOrEqual(2);
      for (const frames of game.shown) {
        expectSteady(frames);
        const shows = rows + above - 1;
        for (const change of changes(frames)) {
          expect(change.to - change.distance).toBeGreaterThanOrEqual(shows);
        }
      }
    },
  );

  it("holds back a reel before its result is in view, also with a long speed-up", async () => {
    // The gaps are as many cells as the opening has rows, and no more.
    const game = spinStrip({
      settings: { ...tension, speedUpMs: 1000, stagger: 214 },
      grid: grid(3, one, one, plain, plain, plain),
    });
    game.call("spin");
    game.call("stop");
    await game.run(12000);
    const held = game.shown.flatMap(changes);
    expect(held.length).toBeGreaterThan(0);
    for (const change of held) {
      expect(change.from - change.distance).toBeGreaterThanOrEqual(3);
    }
  });

  it("can be skipped, with every reel on a whole cell", async () => {
    const game = spinStrip({
      settings: tension,
      grid: grid(3, one, one, plain, plain, plain),
    });
    game.call("spin");
    game.call("stop");
    await game.run(2000);
    game.call("stopAtOnce");
    await game.settle();
    expect(game.isAtRest()).toBe(true);
    for (const frames of game.shown) {
      expect(Number.isInteger(frames.at(-1)!.distance)).toBe(true);
    }
  });
});

describe("the faint copy and the color of a roll", () => {
  const tinted = { rollTint: "#808080" };
  const grey = (frame: Shown) => (frame.tint ?? 0xffffff) & 255;
  const plain = (frame: Shown) =>
    frame.trail === undefined && frame.tint === undefined;

  /** Both come in over 200 ms, stay while the reel rolls, and go as it stops. */
  function expectRollingLook(frames: readonly Shown[]) {
    const landing = frames.findIndex((frame) => frame.landed);
    const stopped = frames[landing]!.at;
    expect(landing).toBeGreaterThan(0);
    for (const frame of frames.slice(0, landing)) {
      const come = Math.min(1, frame.at / 200);
      expect(frame.trail ?? 0).toBeCloseTo(0.32 * come, 8);
      expect(Math.abs(grey(frame) - (255 - 127 * come))).toBeLessThanOrEqual(1);
    }
    for (const frame of frames.slice(landing)) {
      expect(frame.trail).toBeUndefined();
      // The first frame of the landing is up to a millisecond after the stop.
      const left = Math.max(0, 1 - (frame.at - stopped) / 170);
      // It goes from as far as it had come.
      const share = Math.min(1, stopped / 200) * left;
      expect(Math.abs(grey(frame) - (255 - 127 * share))).toBeLessThanOrEqual(
        2,
      );
    }
    expect(frames.at(-1)).toMatchObject({ settled: true, tint: undefined });
  }

  it.each([0, 2500])(
    "come in, stay and go with each reel, with the answer after %i ms",
    async (answer) => {
      const game = spinStrip({ settings: tinted });
      game.call("spin");
      await game.run(answer);
      game.call("stop");
      await game.run(9000);
      for (const frames of game.shown) expectRollingLook(frames);
    },
  );

  it("go from as far as they had come on a reel that lands before that", async () => {
    const game = spinStrip({
      settings: {
        ...tinted,
        speed: 200,
        minSpinMs: 0,
        stagger: 0,
        pullMs: 0,
        speedUpMs: 0,
      },
    });
    game.call("spin");
    game.call("stop");
    await game.run(3000);
    expect(game.landings()[0]).toBeLessThan(200);
    for (const frames of game.shown) expectRollingLook(frames);
  });

  it("stay on a reel that is held back for as long as it rolls", async () => {
    const one = ["x", "a", "b"];
    const other = ["a", "b", "a"];
    const game = spinStrip({
      settings: { ...tinted, tensionSymbol: "x", tensionCount: 3 },
      grid: [one, one, other, other, other],
    });
    game.call("spin");
    game.call("stop");
    await game.run(9000);
    expect(game.landings()[4]).toBeGreaterThan(5000);
    for (const frames of game.shown) expectRollingLook(frames);
  });

  it.each([100, 800, 1100])(
    "are gone at once after a press at %i ms",
    async (at) => {
      const game = spinStrip({ settings: tinted });
      game.call("spin");
      game.call("stop");
      await game.run(at);
      game.call("stopAtOnce");
      await game.settle();
      for (const frames of game.shown) {
        expect(frames.at(-1)).toMatchObject({ settled: true });
        expect(plain(frames.at(-1)!)).toBe(true);
      }
    },
  );

  it("leaves only the color with less movement", async () => {
    const game = spinStrip({ settings: tinted, reducedMotion: true });
    game.call("spin");
    await game.run(400);
    expect(game.shown[0]!.every((frame) => frame.trail === undefined)).toBe(
      true,
    );
    expect(grey(game.shown[0]!.at(-1)!)).toBe(128);
  });

  it("draws neither where the settings say so", async () => {
    const game = spinStrip({ settings: { trail: 0 } });
    game.call("spin");
    game.call("stop");
    await game.run(4000);
    expect(game.shown.every((frames) => frames.every(plain))).toBe(true);
  });

  it.each([
    ["#ffffff", 0],
    ["#808080", 170],
  ])(
    "settles a reel without a knock that much later with the color %s",
    async (rollTint, later) => {
      const game = spinStrip({ settings: { rollTint, bounce: 0 } });
      game.call("spin");
      game.call("stop");
      await game.run(4000);
      const frames = game.shown[0]!;
      const landed = frames.find((frame) => frame.landed)!;
      const settled = frames.find((frame) => frame.settled)!;
      expect(settled.at - landed.at).toBeGreaterThanOrEqual(later - 2);
      expect(settled.at - landed.at).toBeLessThanOrEqual(later);
    },
  );
});

describe("a stop that comes soon", () => {
  /** A round whose answer is there, beside the same round that is left as planned. */
  function pair(options: Parameters<typeof spinStrip>[0] = {}) {
    const games = [spinStrip(options), spinStrip(options)] as const;
    for (const game of games) {
      game.call("spin");
      game.call("stop");
    }
    const [hurried, planned] = games;
    /** Plays both to the same moment, then asks the first to stop soon. */
    const stopSoonAt = async (at: number) => {
      await hurried.run(at);
      hurried.call("stopSoon");
    };
    const finish = async () => {
      await hurried.run(12_000);
      await planned.run(12_000);
    };
    return { hurried, planned, stopSoonAt, finish };
  }

  const canStop = (game: ReturnType<typeof spinStrip>) =>
    game.running.read("canStopSoon");

  it("says how long the reels still roll", async () => {
    const game = spinStrip();
    const left = () => Number(game.running.read("landsIn"));
    expect(left()).toBe(-1);
    game.call("spin");
    // Before the answer, as for one that comes now.
    const first = left();
    expect(Math.abs(first - (stops.at(-1) ?? NaN))).toBeLessThan(75);
    game.call("stop");
    await game.run(1000);
    expect(Math.abs(left() + 1000 - (stops.at(-1) ?? NaN))).toBeLessThan(2);
    game.call("stopSoon");
    expect(left()).toBeLessThan(400);
    await game.run(3000);
    expect(left()).toBe(-1);
  });

  it("is not possible before the reels are at full speed and stop", async () => {
    const game = spinStrip();
    expect(canStop(game)).toBe(false);
    game.call("spin");
    await game.run(100);
    expect(canStop(game)).toBe(false);
    game.call("stopSoon");
    await game.run(600);
    // No answer yet.
    expect(canStop(game)).toBe(false);
    game.call("stopSoon");
    game.call("stop");
    await game.run(3000);
    // Nothing was kept for later.
    expectTimes(game.landings(), stops, 1);
  });

  it.each([
    ["right after the plan", 400, 0],
    ["in the middle", 700, 0],
    ["with two reels landed", 1400, 2],
  ])(
    "lands the reels that roll together, %s, on whole cells and no later",
    async (_name, at, landed) => {
      const { hurried, planned, stopSoonAt, finish } = pair();
      await stopSoonAt(at);
      expect(canStop(hurried)).toBe(false);
      await finish();
      const times = hurried.landings();
      expect(times.slice(0, landed)).toEqual(
        planned.landings().slice(0, landed),
      );
      const together = new Set(times.slice(landed));
      expect(together.size).toBe(1);
      const [time = NaN] = together;
      // Three rows at 14 cells a second, and the rest of a cell.
      expect(time - at).toBeGreaterThan(210);
      expect(time - at).toBeLessThan(360);
      expect(time).toBeLessThanOrEqual(planned.landings()[landed]!);
      expect(time).toBeLessThan(planned.landings()[4]!);
      for (const frames of hurried.shown) {
        expectSteady(frames);
        const end = frames.find((frame) => frame.landed)!;
        expect(Number.isInteger(end.landsAt)).toBe(true);
      }
      // One sound for the reels that land together.
      expect(hurried.started().filter((id) => id === "reel-stop")).toHaveLength(
        landed + 1,
      );
      for (let reel = 0; reel < 5; reel += 1) {
        expect(hurried.heardAt.has(`reelLanded ${reel}`)).toBe(true);
        expect(hurried.heardAt.has(`reelStopped ${reel}`)).toBe(true);
      }
      expect(
        hurried.allEvents.filter((event) => event === "stopped"),
      ).toHaveLength(1);
    },
  );

  it("changes nothing just before the last stop, and nothing when asked again", async () => {
    const late = pair();
    await late.stopSoonAt(stops[4]! - 1);
    await late.finish();
    expect(late.hurried.landings()).toEqual(late.planned.landings());

    const twice = pair();
    await twice.stopSoonAt(700);
    await twice.stopSoonAt(800);
    await twice.finish();
    const once = pair();
    await once.stopSoonAt(700);
    await once.finish();
    expect(twice.hurried.landings()).toEqual(once.hurried.landings());
  });

  it("ends anticipation once, with the last reel, and starts none", async () => {
    const grid = [
      ["x", "a", "a"],
      ["x", "a", "a"],
      ["a", "a", "a"],
      ["a", "a", "a"],
      ["a", "a", "a"],
    ];
    const settings = { tensionSymbol: "x", tensionCount: 3 };
    const during = pair({ settings, grid });
    await during.stopSoonAt(1500);
    expect(during.hurried.allEvents).toContain("tensionStarted");
    await during.finish();
    expect(new Set(during.hurried.landings().slice(2)).size).toBe(1);
    expect(
      during.hurried.allEvents.filter((event) => event === "tensionEnded"),
    ).toHaveLength(1);
    expect(during.hurried.heardAt.get("tensionEnded")).toBe(
      during.hurried.landings()[4],
    );

    const before = pair({ settings, grid });
    await before.stopSoonAt(700);
    await before.finish();
    expect(new Set(before.hurried.landings()).size).toBe(1);
    expect(before.hurried.allEvents).not.toContain("tensionStarted");
  });

  it("sounds as one for reels that land a few ms apart", async () => {
    const { hurried, stopSoonAt, finish } = pair({
      settings: { startStagger: 2 },
    });
    await stopSoonAt(700);
    await finish();
    const landings = hurried.landings();
    expect(new Set(landings).size).toBeGreaterThan(1);
    expect(Math.max(...landings) - Math.min(...landings)).toBeLessThan(55);
    expect(hurried.started().filter((id) => id === "reel-stop")).toHaveLength(
      1,
    );
  });

  it("is the same with less movement", async () => {
    const { hurried, stopSoonAt, finish } = pair({ reducedMotion: true });
    await stopSoonAt(700);
    await finish();
    expect(new Set(hurried.landings()).size).toBe(1);
  });
});

describe("a fall", () => {
  /** Reel 0 won with its lowest cell, and reel 1 with its lowest one too. */
  const before = [
    ["a", "b", "c"],
    ["a", "b", "c"],
    ["a", "b", "c"],
  ];
  const after = [
    ["x", "a", "b"],
    ["y", "a", "b"],
    ["a", "b", "c"],
  ];
  const round = (winners: readonly (readonly [number, number])[]) => ({
    cursor: 1,
    events: [
      {
        payload: {
          kind: "win-rules-evaluated",
          candidates: [
            { disposition: "accepted", positions: winners },
            { disposition: "refused", positions: [[2, 0]] },
          ],
        },
      },
      { payload: { kind: "grid-transformed", operation: "cascade" } },
    ],
  });
  /** The reels, and what a fall does to their cells. */
  const falling = ({
    removed = [
      [0, 2],
      [1, 2],
    ],
    settings = {},
    ...options
  }: {
    reducedMotion?: boolean;
    byHand?: boolean;
    settings?: Parameters<typeof play>[0];
    removed?: readonly (readonly [number, number])[];
  } = {}) => {
    const played = play(settings, undefined, {
      symbols: ["a", "b", "c", "x", "y"],
      round: round(removed),
      ...options,
    });
    const reel = (column: number) =>
      played.stage.system.element(area).reel(column);
    const moved = (column: number) =>
      [0, 1, 2].map((row) => played.stage.slotMove(reel(column), row).down);
    const seen = (column: number) =>
      [0, 1, 2].map((row) => played.stage.slotOpacity(reel(column), row));
    const dropped: (readonly (string | null)[])[] = [];
    for (const column of [0, 1, 2]) {
      reel(column).onDrop((ids) => void dropped.push(ids));
    }
    const clock = played.clock;
    const stopSounds = () =>
      played.started().filter((id) => id === "reel-stop").length;
    return { ...played, moved, seen, dropped, clock, stopSounds };
  };

  it("goes on unchanged when a stop is asked for in the middle of it", async () => {
    const { call, running, moved, seen, dropped, advance, stopSounds } =
      falling();
    const fall = call("fall", { before, after });
    await advance(96);
    expect(running.read("canStopSoon")).toBe(false);
    expect(running.read("landsIn")).toBe(-1);
    const part = { moved: moved(0), seen: seen(0) };
    call("stopSoon");
    expect({ moved: moved(0), seen: seen(0) }).toEqual(part);
    expect(fall.settled).toBe(false);
    await advance(2_000);
    expect(fall.settled).toBe(true);
    expect(dropped).toHaveLength(2);
    expect(stopSounds()).toBeGreaterThan(0);
  });

  it("fades the winners, lets go after them and ends at rest", async () => {
    const { call, moved, seen, dropped, advance, clock, stopSounds, takes } =
      falling();
    const fall = call("fall", { before, after });
    await advance(96);
    expect(seen(0)[2]).toBeGreaterThan(0);
    expect(seen(0)[2]).toBeLessThan(1);
    expect(seen(0).slice(0, 2)).toEqual([1, 1]);
    await advance(96);
    expect(seen(0)[2]).toBe(0);
    expect(dropped).toEqual([]);
    // The rows now hold what the fall brings, each still one cell up.
    await advance(64);
    expect(dropped).toEqual([after[0], after[1]]);
    expect(seen(0)).toEqual([1, 1, 1]);
    for (const down of moved(0)) expect(down).toBeLessThanOrEqual(0);
    expect(moved(0)[0]).toBe(-1);
    expect(moved(2)).toEqual([0, 0, 0]);
    expect(stopSounds()).toBe(0);
    // Reel 1 lands its three cells last, 310 ms after they were let go.
    await advance(320);
    // Reel 1 lands 26 ms after reel 0, which is too soon for a second sound.
    expect(stopSounds()).toBe(1);
    // It names its reel, and is softer than a stop of the spin.
    expect(takes().map(({ place }) => place)).toEqual([0]);
    for (const { volume } of takes()) expect(volume).toBeCloseTo(0.6);
    expect(fall.settled).toBe(false);
    await advance(192);
    expect(fall.settled).toBe(true);
    expect([moved(0), moved(1)]).toEqual([
      [0, 0, 0],
      [0, 0, 0],
    ]);
    expect(stopSounds()).toBe(1);
    // Once the sounds are over, it asks for nothing more.
    await advance(1100);
    expect(clock.waiting()).toBe(0);
  });

  it("says that a symbol comes from above only until its hit", async () => {
    const played = falling({ settings: { knock: "ringing", bounce: 0.12 } });
    const { call, advance } = played;
    const top = played.stage.system.element(area).reel(0);
    call("fall", { before, after });
    let landed = false;
    let above = 0;
    await advance(800, () => {
      const { down, entering } = played.stage.slotMove(top, 0);
      if (down > 0) landed = true;
      if (!landed && down < 0) expect(entering).toBe(true);
      // Its knock lifts it again, which is not a way in.
      if (landed && down < 0) {
        above += 1;
        expect(entering).toBe(false);
      }
    });
    expect(above).toBeGreaterThan(0);
  });

  it("knocks each symbol from its own hit", async () => {
    const { call, moved, advance } = falling();
    call("fall", { before, after });
    // The lowest of reel 0 hits 245 + 192 ms after the call, the one above 46 ms later.
    await advance(480);
    expect(moved(0)[2]).toBeGreaterThan(0);
    expect(moved(0)[0]).toBeLessThan(0);
  });

  it("sounds a reel at its own first hit, or not at all", async () => {
    // The first hits are 192, 359 and 244 ms after the symbols are let go.
    const { call, clock, settle, takes } = falling({
      removed: [
        [0, 2],
        [1, 0],
        [1, 1],
        [1, 2],
        [2, 2],
      ],
    });
    call("fall", {
      before,
      after: [after[0]!, ["x", "y", "a"], ["y", "a", "b"]],
    });
    const at: number[] = [];
    for (let ms = 0; ms < 1000; ms += 1) {
      await settle();
      clock.advance(1);
      if (takes().length > at.length) at.push(ms);
    }
    // Reel 2 lands 52 ms after reel 0, which is too soon. It is not played later.
    expect(takes().map(({ place }) => place)).toEqual([0, 1]);
    // 167 ms apart, as far as pictures 16 ms apart show it.
    expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(150);
    expect(at[1]! - at[0]!).toBeLessThanOrEqual(184);
  });

  it("is over after a hidden page, without the sounds that it did not show", async () => {
    const { call, draw, hide, settle, takes, moved, seen, dropped } = falling({
      byHand: true,
    });
    const fall = call("fall", { before, after });
    draw();
    await settle();
    // A hidden page draws nothing, and its next picture comes long after.
    hide(900);
    draw();
    await settle();
    expect(takes()).toEqual([]);
    expect(dropped).toEqual([after[0], after[1]]);
    expect([moved(0), seen(0)]).toEqual([
      [0, 0, 0],
      [1, 1, 1],
    ]);
    expect(fall.settled).toBe(true);
  });

  it("leaves nothing over after a snap in it", async () => {
    const { call, moved, seen, running, advance, clock } = falling();
    call("fall", { before, after });
    await advance(320);
    running.snap();
    const still = () =>
      expect([moved(0), seen(0)]).toEqual([
        [0, 0, 0],
        [1, 1, 1],
      ]);
    still();
    expect(clock.waiting()).toBe(0);
    await advance(400, still);
  });

  it("only fades with less movement, every cell that changes", async () => {
    // Reel 0 won in the middle: its top symbol goes down a row and its bottom one stays.
    const { call, moved, seen, dropped, advance } = falling({
      reducedMotion: true,
      removed: [
        [0, 1],
        [1, 2],
      ],
    });
    const next = [["x", "a", "c"], after[1]!, after[2]!];
    const fall = call("fall", { before, after: next });
    await advance(96);
    expect(seen(0)[0]).toBeGreaterThan(0);
    expect(seen(0)[0]).toBeLessThan(1);
    expect(seen(0)).toEqual([seen(0)[1], seen(0)[1], 1]);
    expect(dropped).toEqual([]);
    await advance(128, () => expect(moved(0)).toEqual([0, 0, 0]));
    expect(dropped).toEqual([next[0], next[1]]);
    expect(seen(0)[0]).toBeGreaterThan(0);
    expect(seen(0)[0]).toBeLessThan(1);
    expect(seen(0)).toEqual([seen(0)[1], seen(0)[1], 1]);
    await advance(200, () => expect(moved(0)).toEqual([0, 0, 0]));
    expect(seen(0)).toEqual([1, 1, 1]);
    expect(fall.settled).toBe(true);
  });
});
