import { readFileSync } from "node:fs";
import type {
  Data,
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
    readonly reducedMotion?: boolean;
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
        rows: 3,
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
  const page: Clock = {
    now: () => clock.system.now() + unseen,
    after: (ms, run) => clock.system.after(ms, run),
    eachFrame: (run) => clock.system.eachFrame((now) => run(now + unseen)),
  };
  let gridState = options?.grid;
  const running = reels.create({
    settings: {
      speed: 28,
      stagger: 120,
      bounce: 0.12,
      pullDistance: 0,
      pullMs: 0,
      startStagger: 0,
      minSpinMs: 0,
      springMs: 0,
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
      read: () => {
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
    clock,
    stage,
    running,
    heard,
    allEvents,
    movingEvents,
    playing: audio.playing,
    started: audio.started,
    places,
    isAtRest,
    advance,
    settle,
    call,
    setGrid: (next: readonly (readonly string[])[]) => {
      gridState = next;
    },
    hide: (ms: number) => void (unseen += ms),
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
    // To the frame.
    expect(Math.abs(second - first - 120)).toBeLessThanOrEqual(16);
    expect(Math.abs(third - second - 120)).toBeLessThanOrEqual(16);
    expect(running.read("isSpinning")).toBe(false);
    // It asks for frames only while it moves.
    expect(clock.waiting()).toBe(0);
  });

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
    await advance(12_000, () => {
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
    ["when one has stopped", 500, 350, [1, 2]],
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
  await advance(350);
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

  it.each(["a snap", "stopAtOnce"])(
    "end with %s, also that of a reel that has just landed",
    async (how) => {
      const { call, running, heard, playing, started, advance } = play();
      call("spin");
      await advance(500);
      call("stop");
      await advance(350);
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
    const { call, running, advance } = play();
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

    // Reel 0 lands at ~1200 ms, rests 320 ms later at ~1520 ms.
    const land0 = times.get("reelLanded 0")!;
    const stop0 = times.get("reelStopped 0")!;
    expect(Math.abs(land0 - 1200)).toBeLessThanOrEqual(16);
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

  it("removes pull and spring when reducedMotion is enabled", async () => {
    const { stage, call, places, allEvents, advance } = play(weightedDefaults);
    stage.setReducedMotion(true);
    call("spin");
    await advance(140);
    // No pull-back: reel 0 has moved >= 0 (never negative).
    expect(places()[0]).toBeGreaterThanOrEqual(0);
    call("stop");
    await advance(3000);
    const land0Idx = allEvents.indexOf("reelLanded 0");
    const stop0Idx = allEvents.indexOf("reelStopped 0");
    expect(land0Idx).toBeGreaterThan(-1);
    expect(stop0Idx).toBe(land0Idx + 1); // movingChanged -> reelLanded -> reelStopped on same frame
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

  it("matches origin/main places, landsAt, moving events, and stop sounds with symbols and real padding when all new settings are 0", async () => {
    // origin/main settings for 5 reels with Pocket Lines' old stagger (140 ms), bounce 0.12, speed 28.
    const zeroNew = {
      speed: 28,
      stagger: 140,
      bounce: 0.12,
      pullDistance: 0,
      pullMs: 0,
      startStagger: 0,
      minSpinMs: 0,
      springMs: 0,
      blurSpeed: 0,
      tensionSymbol: "",
      tensionCount: 0,
      tensionFirstMs: 0,
      tensionNextMs: 0,
      tensionDarken: 0,
    };
    // Exact Pocket Lines stripPadding from buildScene (sharp above=1, below=0; blur adds reach only when blurSpeed > 0).
    const pocketLinesPadding = {
      above: 1,
      below: 0,
      blurAbove: 2,
      blurBelow: 1,
    };
    const symbolList = ["a", "b", "c", "d", "e", "f"];

    // Test a stop asked for at several moments (128 ms before full speed, 256 ms at full speed, 400 ms past full speed).
    const expectedCases: readonly {
      readonly stopAt: number;
      readonly landsAt0: number;
      readonly firstStopAt: number;
      readonly lastStopAt: number;
      readonly stopTimes: readonly number[];
    }[] = [
      {
        stopAt: 128,
        landsAt0: 7,
        firstStopAt: 544,
        lastStopAt: 1104,
        stopTimes: [544, 688, 832, 976, 1104],
      },
      {
        stopAt: 256,
        landsAt0: 8,
        firstStopAt: 560,
        lastStopAt: 1120,
        stopTimes: [560, 704, 848, 992, 1120],
      },
      {
        stopAt: 400,
        landsAt0: 12,
        firstStopAt: 704,
        lastStopAt: 1264,
        stopTimes: [704, 848, 992, 1136, 1264],
      },
    ];

    for (const c of expectedCases) {
      const { clock, stage, call, running, places, started, advance } = play(
        zeroNew,
        undefined,
        {
          columns: 5,
          symbols: symbolList,
          stripPadding: pocketLinesPadding,
        },
      );
      let landsAt0: number | undefined;
      stage.system
        .element(area)
        .reel(0)
        .onRoll((frame) => {
          if (frame && frame !== "move" && frame.landsAt !== undefined) {
            landsAt0 ??= frame.landsAt;
          }
        });
      const eventTimes: [string, number][] = [];
      const movingTimes: [boolean[], number][] = [];
      const stopSoundTimes: number[] = [];
      let prevStops = 0;
      running.listen((event, data) => {
        if (event === "movingChanged") {
          movingTimes.push([
            [...(data["reels"] as boolean[])],
            clock.system.now(),
          ]);
        } else if (
          event === "spinning" ||
          event === "reelStopped" ||
          event === "stopped"
        ) {
          eventTimes.push([
            event === "reelStopped"
              ? `${event} ${Number(data["reel"])}`
              : event,
            clock.system.now(),
          ]);
        }
      });
      const trackSounds = () => {
        const count = started().filter((s) => s === "reel-stop").length;
        while (prevStops < count) {
          stopSoundTimes.push(clock.system.now());
          prevStops += 1;
        }
      };

      const samples = new Map<number, number[]>();
      call("spin");
      await advance(c.stopAt, () => {
        trackSounds();
        if (clock.system.now() === 128) samples.set(128, places());
      });
      call("stop");
      await advance(1400, () => {
        trackSounds();
        const t = clock.system.now();
        if (t === c.lastStopAt - 16 || t === c.lastStopAt) {
          samples.set(t, places());
        }
      });

      expect(landsAt0, `stopAt=${c.stopAt}: reel 0 landsAt`).toBe(c.landsAt0);
      expect(
        stopSoundTimes,
        `stopAt=${c.stopAt}: reel-stop sound timestamps`,
      ).toEqual(c.stopTimes);
      expect(
        movingTimes.map(([, t]) => t),
        `stopAt=${c.stopAt}: movingChanged timestamps`,
      ).toEqual([0, ...c.stopTimes]);
      expect(
        eventTimes,
        `stopAt=${c.stopAt}: spinning / reelStopped / stopped timestamps`,
      ).toEqual([
        ["spinning", 256],
        ["reelStopped 0", c.stopTimes[0]!],
        ["reelStopped 1", c.stopTimes[1]!],
        ["reelStopped 2", c.stopTimes[2]!],
        ["reelStopped 3", c.stopTimes[3]!],
        ["reelStopped 4", c.stopTimes[4]!],
        ["stopped", c.lastStopAt],
      ]);
      // At 128 ms (during 250 ms speedup): distance = (0.028 * 128^2) / 500 = 0.917504 cells on all reels.
      for (const p of samples.get(128)!) {
        expect(p).toBeCloseTo((0.028 * 128 * 128) / 500, 6);
      }
      // 16 ms before rest (during reel 4's 180 ms bounce): reel 4 is still bouncing (> 0).
      expect(samples.get(c.lastStopAt - 16)![4]).toBeGreaterThan(0);
      // At rest: all reels at 0.
      expect(samples.get(c.lastStopAt)).toEqual([0, 0, 0, 0, 0]);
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
