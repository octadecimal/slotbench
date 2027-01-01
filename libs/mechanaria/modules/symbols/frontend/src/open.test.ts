import type { Data, Json } from "mechanaria-engine-core/contract";
import { createModel } from "mechanaria-engine-core/model";
import {
  clock,
  createStandInClock,
} from "mechanaria-engine-core/systems/clock";
import {
  createStandInStage,
  stage as stageContract,
  type ClipFact,
  type TallState,
} from "mechanaria-engine-core/systems/frontend/stage";
import { describe, expect, it } from "vitest";
import descriptor from "./descriptor.json" with { type: "json" };
import { symbols } from "./index.ts";

const opening = { x: 0, y: 0, width: 300, height: 300 };
const ref = (element: string) => ({ scene: "table", element });
const landed = [
  ["star", "star", "star"],
  ["lemon", "star", "bell"],
  ["bell", "lemon", "star"],
];
const full = ["star", "star", "star"];

function game(
  options: {
    readonly references?: readonly string[];
    readonly settings?: Data;
    readonly figure?: typeof opening;
    readonly clips?: readonly ClipFact[];
  } = {},
) {
  const time = createStandInClock();
  const stage = createStandInStage(time.system, {
    table: {
      elements: {
        reels: opening,
        tall: { ...opening, width: 100, visible: false },
        under: { ...opening, width: 100, visible: false },
        ...(options.figure && { figure: options.figure }),
      },
      ...(options.clips && { clips: options.clips }),
      reels: {
        element: "reels",
        opening,
        columns: 3,
        rows: 3,
        symbols: ["star", "lemon", "bell"],
      },
    },
  });
  const model = createModel({
    "shown.grid": { type: "data", start: landed },
    lifecycle: { type: "text", start: "presenting" },
    "round.events": { type: "data", start: [] },
    "round.cursor": { type: "number", start: 0 },
  });
  const named = options.references ?? ["cells", "tall", "tallUnder"];
  const elements: Record<string, string> = {
    cells: "reels",
    tall: "tall",
    tallUnder: "under",
    waveFrom: "figure",
  };
  const running = symbols.create({
    settings: {
      grid: "shown.grid",
      tallSymbol: "star",
      waveMs: 500,
      waveFlat: 1,
      waveEarly: 0,
      leaveFrom: 60,
      leaveBy: 180,
      leaveRow: 0,
      leaveSink: 0,
      waterline: 0,
      ...(options.settings as Record<string, string | number>),
    },
    references: Object.fromEntries(
      named.map((name) => [name, ref(elements[name]!)]),
    ),
    model: model.reader,
    word: (key) => key,
    system: <System>(contract: { descriptor: { name: string } }) =>
      (contract.descriptor.name === stageContract.descriptor.name
        ? stage.system
        : contract.descriptor.name === clock.descriptor.name
          ? time.system
          : undefined) as System,
  });
  const events: string[] = [];
  running.listen((event) => events.push(event));
  const area = stage.system.element(ref("reels"));
  const reel = (column: number) => area.reel(column);
  /** What the tall picture of a reel shows, and undefined while there is none. */
  const tall = (column: number): TallState | undefined =>
    stage
      .attached(reel(column))
      .flatMap((one) => ("tall" in one ? [one] : []))[0]?.state;
  /** How much of the symbol in a row of a reel can be seen. */
  const seen = (column: number, row: number) =>
    stage.slotOpacity(reel(column), row);
  /** How far it has sunk, and behind which line. */
  const dive = (column: number, row: number) =>
    stage.slotDive(reel(column), row);
  const open = (after: Json = [full, full, full], data: Data = {}) =>
    running.call("open", { before: landed, after, ...data });
  /** Waits for what is settled between two pictures. */
  const advance = async (ms: number) => {
    time.advance(ms);
    await Promise.resolve();
  };
  return {
    time,
    stage,
    model,
    running,
    events,
    area,
    reel,
    tall,
    seen,
    dive,
    open,
    advance,
  };
}

const standing = { rise: 1, opacity: 1, beneath: 1, rolled: 0 };

it("shows the grid of a full reel with its symbols, until it is opened", () => {
  const { tall, seen } = game();
  expect([tall(0), tall(1), tall(2)]).toEqual([
    undefined,
    undefined,
    undefined,
  ]);
  expect(seen(0, 0)).toBe(1);
});

describe("an opened reel", () => {
  it.each([
    [
      "one reel, already full when it landed",
      [full, landed[1], landed[2]],
      [0],
    ],
    ["the last reel", [["lemon", "bell", "lemon"], landed[1], full], [2]],
    ["two reels", [full, landed[1], full], [0, 2]],
    ["three reels", [full, full, full], [0, 1, 2]],
  ] as [string, Json, number[]][])(
    "shows the tall picture in place of its symbols: %s",
    async (_, after, columns) => {
      const { open, advance, tall, seen, events, area } = game();
      const done = open(after);
      await advance(600);
      await done;
      for (const column of [0, 1, 2]) {
        const opened = columns.includes(column);
        expect(tall(column)).toEqual(opened ? standing : undefined);
        for (const row of [-1, 0, 1, 2, 3]) {
          expect(seen(column, row)).toBe(opened ? 0 : 1);
        }
      }
      expect(area.openReels()).toEqual(columns);
      expect(events).toEqual(["opened"]);
    },
  );
});

it("opens nothing without a tall picture, and is over at once", async () => {
  const { open, tall, seen, events } = game({ references: ["cells"] });
  await open();
  expect(tall(0)).toBeUndefined();
  expect(seen(0, 0)).toBe(1);
  expect(events).toEqual(["opened"]);
});

it("keeps the picture while the model takes the recorded grid", async () => {
  const { open, advance, tall, model, seen } = game();
  const done = open();
  await advance(600);
  await done;
  model.write("shown.grid", [full, full, full]);
  expect(tall(1)).toEqual(standing);
  expect(seen(1, 1)).toBe(0);
});

it("leaves at once when a grid at rest no longer holds what it opened", async () => {
  const { open, advance, tall, model, seen } = game();
  const done = open();
  await advance(600);
  await done;
  model.write("shown.grid", [full, ["lemon", "bell", "lemon"], full]);
  expect(tall(1)).toBeUndefined();
  expect(seen(1, 1)).toBe(1);
  expect(tall(0)).toEqual(standing);
});

describe("the next spin", () => {
  const rolled = async () => {
    const it = game();
    const done = it.open();
    await it.advance(600);
    await done;
    it.model.write("shown.grid", [full, full, full]);
    return it;
  };

  it("takes the picture along with the reel, also back while it pulls", async () => {
    const { reel, tall, seen, advance } = await rolled();
    reel(0).roll(80, { distance: -0.2 });
    expect(tall(0)).toEqual({ ...standing, rolled: -1 });
    await advance(128);
    reel(0).roll(50, { distance: 1.5 });
    expect(tall(0)).toEqual({ ...standing, rolled: 1 });
    // The rows that left the covered places are new, and the old ones stay away.
    expect(seen(0, -1)).toBe(1);
    expect(seen(0, 1)).toBe(0);
    expect(seen(0, 3)).toBe(0);
    expect(tall(1)).toEqual(standing);
  });

  it("lets what lies beyond the reel come back over 120 ms, not at once", async () => {
    const { reel, seen, advance } = await rolled();
    const at = async (ms: number) => {
      await advance(ms);
      reel(0).roll(0, { distance: 0 });
      return [seen(0, -1), seen(0, 3)];
    };
    expect(await at(0)).toEqual([0, 0]);
    expect((await at(64))[0]).toBeCloseTo(64 / 120);
    expect(await at(64)).toEqual([1, 1]);
  });

  it("is rid of it once it has rolled out of the reel", async () => {
    const { reel, tall, seen } = await rolled();
    reel(0).roll(50, { distance: 4.5 });
    expect(tall(0)).toBeUndefined();
    for (const row of [-1, 0, 1, 2, 3]) expect(seen(0, row)).toBe(1);
  });

  it("is rid of it when the reel comes to rest at once", async () => {
    const { reel, tall, seen } = await rolled();
    reel(0).roll(20, { distance: 0.2 });
    reel(0).roll(0, { distance: 0, settled: true });
    expect(tall(0)).toBeUndefined();
    expect(seen(0, 0)).toBe(1);
  });

  it("keeps it on a reel that is only put at rest where it is", async () => {
    const { reel, tall } = await rolled();
    reel(0).roll(0);
    expect(tall(0)).toEqual(standing);
  });
});

it("plays no clip on the cells of an open reel, and ends at once", async () => {
  const { open, advance, running, events } = game();
  const done = open([full, landed[1]!, landed[2]!]);
  await advance(600);
  await done;
  const played = async (column: number) => {
    events.length = 0;
    await running.call("playClip", { clip: "win", positions: [[column, 0]] });
    return events;
  };
  // A reel that is not open says how its clip went. An open one only says that all are over.
  expect(await played(1)).toContain("clipEnded");
  expect(await played(0)).toEqual(["clipsEnded"]);
});

it("is described with its new trigger", () => {
  expect(Object.keys(descriptor.triggers)).toContain("open");
});

describe("the climb", () => {
  const opened = async (at: number) => {
    const it = game();
    const done = it.open([full, landed[1]!, landed[2]!]);
    await it.advance(at);
    return { ...it, done };
  };

  it("starts below the reel and slows down at its end", async () => {
    const rises: number[] = [];
    const { tall, advance } = await opened(0);
    // The stand-in draws a picture every 16 ms.
    for (let at = 0; at < 480; at += 96) {
      rises.push(tall(0)!.rise);
      await advance(96);
    }
    await advance(32);
    rises.push(tall(0)!.rise);
    expect(rises[0]).toBe(0);
    expect(rises.at(-1)).toBe(1);
    const steps = rises.slice(1).map((rise, i) => rise - rises[i]!);
    expect(steps.every((step) => step > 0)).toBe(true);
    expect(steps.at(-1)!).toBeLessThan(steps[2]!);
  });

  it("lets an old symbol go only once the picture covers its whole place", async () => {
    const { tall, seen, advance } = await opened(0);
    // How many pictures, one every 16 ms, each row is seen fading in.
    const fading = [0, 0, 0];
    for (let at = 0; at <= 512; at += 16) {
      for (const row of [0, 1, 2]) {
        // The top of this row, as a share of the way of the picture's upper edge.
        const covered = tall(0)!.rise * 3 >= 3 - row - 1e-9;
        if (covered) expect(seen(0, row)).toBe(0);
        else expect(seen(0, row)).toBeGreaterThan(0);
        if (seen(0, row) > 0 && seen(0, row) < 1) fading[row]! += 1;
      }
      await advance(16);
    }
    for (const frames of fading) {
      expect(frames).toBeGreaterThan(0);
      // Within 120 ms: no more than eight pictures, one every 16 ms.
      expect(frames).toBeLessThanOrEqual(8);
    }
    for (const row of [-1, 0, 1, 2, 3]) expect(seen(0, row)).toBe(0);
  });

  it("says that it is over only when the picture stands", async () => {
    const { events, advance } = await opened(496);
    expect(events).toEqual([]);
    await advance(16);
    expect(events).toEqual(["opened"]);
  });

  it("brings the picture beneath in as the other climbs, without moving it", async () => {
    const { tall } = await opened(250);
    expect(tall(0)!.beneath).toBeCloseTo(tall(0)!.rise);
  });

  it("only fades in, in 120 ms, with less movement", async () => {
    const it = game();
    it.stage.setReducedMotion(true);
    const done = it.open([full, full, full]);
    await it.advance(64);
    const share = 64 / 120;
    expect(it.tall(2)).toEqual({
      rise: 1,
      opacity: share,
      beneath: share,
      rolled: 0,
    });
    expect(it.seen(2, 0)).toBeCloseTo(1 - share);
    await it.advance(64);
    await done;
    expect(it.tall(2)).toEqual(standing);
    expect(it.seen(2, 0)).toBe(0);
  });
});

describe("a jump", () => {
  /** What the engine does: rewind, replay the steps up to there, then snap. */
  const jump = (
    it: ReturnType<typeof game>,
    restore: () => void,
    toOpening: boolean,
  ) => {
    restore();
    if (toOpening) {
      it.running.replay!.apply("open", {
        before: landed,
        after: [full, full, full],
      });
    }
    it.running.snap();
  };

  it("to the landing shows no picture, also on a reel that landed full", async () => {
    const it = game();
    const restore = it.running.replay!.remember();
    const done = it.open();
    await it.advance(200);
    jump(it, restore, false);
    void done;
    expect([0, 1, 2].map(it.tall)).toEqual([undefined, undefined, undefined]);
    expect(it.seen(0, 0)).toBe(1);
    await it.advance(1_000);
    expect(it.tall(0)).toBeUndefined();
  });

  it.each(["before it begins", "half way", "once it stands"])(
    "to the opening or later shows it standing, %s",
    async (when) => {
      const it = game();
      const restore = it.running.replay!.remember();
      if (when !== "before it begins") {
        void it.open();
        await it.advance(when === "half way" ? 250 : 600);
      }
      jump(it, restore, true);
      for (const column of [0, 1, 2]) {
        expect(it.tall(column)).toEqual(standing);
        expect(it.seen(column, 1)).toBe(0);
      }
      expect(it.events.filter((event) => event !== "opened")).toEqual([]);
    },
  );

  it("in the start of the next spin brings it back to its place", async () => {
    const it = game();
    const done = it.open();
    await it.advance(600);
    await done;
    const restore = it.running.replay!.remember();
    it.reel(0).roll(50, { distance: 1.5 });
    it.reel(0).roll(0);
    jump(it, restore, false);
    expect(it.tall(0)).toEqual(standing);
    expect(it.seen(0, 1)).toBe(0);
  });
});

describe("a wave", () => {
  // The figure is left of the reels, level with the middle row. The reels are 100 wide
  // and their rows 100 high, and the figure's centre is at -50, 150.
  const figure = { x: -100, y: 100, width: 100, height: 100 };
  const wave = (settings: Data = {}) =>
    game({
      references: ["cells", "tall", "waveFrom"],
      settings: { waveMs: 1_000, ...settings },
      figure,
    });
  /** When each reel's picture first shows, to the frame. */
  const moments = async (it: ReturnType<typeof game>, after?: Json) => {
    const done = it.open(after);
    const shown: (number | undefined)[] = [undefined, undefined, undefined];
    for (let at = 0; at <= 1_600; at += 16) {
      for (const column of [0, 1, 2]) {
        if (shown[column] === undefined && it.tall(column)) shown[column] = at;
      }
      await it.advance(16);
    }
    await done;
    return shown;
  };
  /** The part of the wave's time after which it has gone this part of its way. */
  const part = (way: number) => way ** (1 / 0.78);
  const within = (shown: (number | undefined)[], expected: number[]) => {
    for (const [column, at] of expected.entries()) {
      expect(shown[column]! - at).toBeGreaterThanOrEqual(0);
      expect(shown[column]! - at).toBeLessThanOrEqual(16);
    }
  };

  it("opens one reel at the end of its time", async () => {
    const it = wave();
    within([(await moments(it, [landed[0]!, full, landed[2]!]))[1]], [1_000]);
  });

  it("opens the nearest first and the farthest at the end, slowing as it goes", async () => {
    // Reel 0 is full and nearest in its middle row, 100 away. Reel 1 landed in the
    // middle row, 200 away, and reel 2 in the lowest, hypot(300, 100) away.
    const far = Math.hypot(300, 100);
    within(await moments(wave()), [
      1_000 * part(100 / far),
      1_000 * part(200 / far),
      1_000,
    ]);
  });

  it("can run on flat ground, where a way up or down counts for more", async () => {
    const far = Math.hypot(300, 300);
    within(await moments(wave({ waveFlat: 3 })), [
      1_000 * part(100 / far),
      1_000 * part(200 / far),
      1_000,
    ]);
  });

  it("can let an opening begin before it is there, but never before the call", async () => {
    const far = Math.hypot(300, 100);
    within(await moments(wave({ waveEarly: 400 })), [
      0,
      1_000 * part(200 / far) - 400,
      600,
    ]);
  });

  it("shows the symbols of a reel until the wave is there, and says it is over after the last", async () => {
    const it = wave();
    const done = it.open();
    await it.advance(400);
    expect(it.seen(2, 2)).toBe(1);
    expect(it.seen(0, 2)).toBeLessThan(1);
    await it.advance(800);
    expect(it.events).toEqual([]);
    await it.advance(400);
    await done;
    expect(it.events).toEqual(["opened"]);
  });

  it("is not there with less movement: all come at once", async () => {
    const it = wave();
    it.stage.setReducedMotion(true);
    expect(await moments(it)).toEqual([0, 0, 0]);
  });

  it("is over at once for a jump between two openings", async () => {
    const it = wave();
    const restore = it.running.replay!.remember();
    void it.open();
    await it.advance(400);
    restore();
    it.running.replay!.apply("open", {
      before: landed,
      after: [full, full, full],
    });
    it.running.snap();
    expect([0, 1, 2].map(it.tall)).toEqual([standing, standing, standing]);
    expect(it.seen(2, 2)).toBe(0);
  });
});

/** A movement made for an element, whose loop starts after `loopStart`. */
const made = (
  element: string,
  name = "opens",
  loopStart = 1_000,
): ClipFact => ({
  name,
  subject: { kind: "element", id: element },
  length: Infinity,
  repeating: true,
  loopStart,
});

describe("an open reel with a movement made for it", () => {
  const clips = [made("tall"), made("under")];

  it("plays it from the moment the reel begins, and goes on in its loop", async () => {
    const { open, advance, tall, events } = game({ clips });
    void open();
    await advance(400);
    expect(tall(0)!.clip).toEqual({ row: undefined, time: 400 });
    await advance(1_600);
    expect(tall(0)!.clip!.time).toBe(2_000);
    await advance(160);
    expect(tall(0)!.clip!.time).toBe(2_160);
    expect(events).toEqual(["opened"]);
  });

  it("counts as open where its loop starts, and not before", async () => {
    const { open, advance, events } = game({ clips });
    void open();
    await advance(992);
    expect(events).toEqual([]);
    await advance(16);
    expect(events).toEqual(["opened"]);
  });

  it("counts as open at its end without a loop, and holds there", async () => {
    const once: ClipFact = {
      name: "opens",
      subject: { kind: "element", id: "tall" },
      length: 800,
      repeating: false,
    };
    const { open, advance, tall, events } = game({
      clips: [once],
      references: ["cells", "tall"],
    });
    void open();
    await advance(784);
    expect(events).toEqual([]);
    await advance(32);
    expect(events).toEqual(["opened"]);
    expect(tall(2)!.clip!.time).toBeGreaterThanOrEqual(800);
  });

  it("lets its symbols stay for 60 ms and then fade until 180 ms", async () => {
    const { open, advance, seen } = game({ clips });
    void open();
    await advance(48);
    expect(seen(1, 2)).toBe(1);
    await advance(64);
    expect(seen(1, 2)).toBeCloseTo(1 - 52 / 120);
    await advance(80);
    for (const row of [-1, 0, 1, 2, 3]) expect(seen(1, row)).toBe(0);
  });

  it("runs each reel on its own time, one after another in a wave", async () => {
    const { open, advance, tall } = game({
      clips,
      references: ["cells", "tall", "tallUnder", "waveFrom"],
      figure: { x: -100, y: 100, width: 100, height: 100 },
      settings: { waveMs: 1_000 },
    });
    void open();
    await advance(400);
    expect(tall(2)).toBeUndefined();
    await advance(800);
    const times = [0, 1, 2].map((column) => tall(column)!.clip!.time);
    expect(times[0]!).toBeGreaterThan(times[1]!);
    expect(times[1]!).toBeGreaterThan(times[2]!);
    expect(times[2]).toBe(200);
  });

  it("waits for its loop also when only the picture beneath has no clip", async () => {
    const { open, advance, tall, events } = game({ clips: [made("tall")] });
    void open();
    await advance(512);
    expect(tall(0)!.beneath).toBe(1);
    expect(events).toEqual([]);
    await advance(512);
    expect(events).toEqual(["opened"]);
  });

  it("goes with the next spin, and stops when the picture is gone", async () => {
    const { open, advance, tall, model, reel } = game({ clips });
    void open();
    await advance(1_200);
    model.write("shown.grid", [full, full, full]);
    reel(0).roll(50, { distance: 1.5 });
    await advance(160);
    expect(tall(0)!.rolled).toBe(1);
    expect(tall(0)!.clip!.time).toBe(1_360);
    reel(0).roll(50, { distance: 4.5 });
    expect(tall(0)).toBeUndefined();
  });
});

describe("the clip for the row of the landing", () => {
  // The first reel landed full, the second in the middle row, the third in the lowest.
  const clips = [
    made("tall"),
    made("tall", "opens-1"),
    made("tall", "opens-2"),
    made("tall", "opens-3"),
    made("under"),
  ];
  const rows = (tall: (column: number) => TallState | undefined) =>
    [0, 1, 2].map((column) => tall(column)!.clip!.row);

  it("is that of the row, and the plain one when it landed in several", async () => {
    const { open, advance, tall } = game({ clips });
    void open();
    await advance(16);
    expect(rows(tall)).toEqual([undefined, 1, 2]);
  });

  it("draws the landed symbol from its first picture, which then goes at once", () => {
    const { open, seen } = game({ clips });
    void open();
    expect(seen(1, 1)).toBe(0);
    expect(seen(2, 2)).toBe(0);
    expect([seen(1, 0), seen(1, 2), seen(2, 0), seen(2, 1)]).toEqual([
      1, 1, 1, 1,
    ]);
    // Landed full, so the plain clip, which all its symbols leave under.
    expect([0, 1, 2].map((row) => seen(0, row))).toEqual([1, 1, 1]);
  });

  it("lets the landed symbol fade with the others under the plain clip", () => {
    const { open, seen } = game({ clips: [made("tall")] });
    void open();
    expect(seen(1, 1)).toBe(1);
  });

  it("is the same after a jump", () => {
    const it = game({ clips });
    const restore = it.running.replay!.remember();
    restore();
    it.running.replay!.apply("open", {
      before: landed,
      after: [full, full, full],
    });
    it.running.snap();
    expect(rows(it.tall)).toEqual([undefined, 1, 2]);
  });
});

describe("the loop of an open reel", () => {
  const clips = [made("tall"), made("under")];
  const all = [full, full, full];

  it.each([0, 500, 3_000])(
    "stands at its start after a jump %i ms after the opening, and goes on from there",
    async (ms) => {
      const it = game({ clips });
      const restore = it.running.replay!.remember();
      void it.open();
      await it.advance(ms);
      restore();
      it.running.replay!.apply("open", { before: landed, after: all });
      it.running.snap();
      expect([0, 1, 2].map((column) => it.tall(column)!.clip!.time)).toEqual([
        1_000, 1_000, 1_000,
      ]);
      expect(it.seen(0, 1)).toBe(0);
      await it.advance(160);
      expect(it.tall(2)!.clip!.time).toBe(1_160);
    },
  );

  it("rests in its loop, and not while a reel opens", async () => {
    const { open, advance, time } = game({ clips });
    void open();
    await advance(160);
    expect(time.resting()).toBe(0);
    await advance(1_200);
    expect([time.resting(), time.waiting()]).toEqual([1, 1]);
    void open();
    await advance(16);
    expect([time.resting(), time.waiting()]).toEqual([0, 1]);
  });

  it("asks for no more pictures once the reels have taken it away", async () => {
    const { open, advance, reel, time } = game({ clips });
    void open();
    await advance(1_200);
    expect(time.waiting()).toBe(1);
    for (const column of [0, 1, 2]) reel(column).roll(50, { distance: 4.5 });
    expect(time.waiting()).toBe(0);
  });

  it("is gone after a jump to before the opening", async () => {
    const it = game({ clips });
    const restore = it.running.replay!.remember();
    void it.open();
    await it.advance(1_200);
    restore();
    it.running.snap();
    expect(it.tall(0)).toBeUndefined();
    expect(it.time.waiting()).toBe(0);
  });

  it("fades in where its loop starts and does not move, with less movement", async () => {
    const it = game({ clips });
    it.stage.setReducedMotion(true);
    const done = it.open();
    await it.advance(64);
    expect(it.tall(0)).toMatchObject({ opacity: 64 / 120, clip: {} });
    expect(it.tall(0)!.clip).not.toHaveProperty("time");
    expect(it.seen(0, 0)).toBeCloseTo(1 - 64 / 120);
    await it.advance(64);
    await done;
    expect(it.seen(0, 0)).toBe(0);
    expect(it.time.waiting()).toBe(0);
    expect(it.events).toEqual(["opened"]);
  });

  it("does not move after a jump with less movement", () => {
    const it = game({ clips });
    it.stage.setReducedMotion(true);
    const restore = it.running.replay!.remember();
    restore();
    it.running.replay!.apply("open", { before: landed, after: all });
    it.running.snap();
    expect(it.tall(0)).toMatchObject({ opacity: 1 });
    expect(it.tall(0)!.clip).not.toHaveProperty("time");
    expect(it.time.waiting()).toBe(0);
  });

  it.each([0, 50])(
    "stands fully at once after a jump with less movement, with a loop from %i ms",
    (loopStart) => {
      const it = game({
        clips: [
          made("tall", "opens", loopStart),
          made("under", "opens", loopStart),
        ],
      });
      it.stage.setReducedMotion(true);
      const restore = it.running.replay!.remember();
      restore();
      it.running.replay!.apply("open", { before: landed, after: all });
      it.running.snap();
      expect(it.tall(0)).toMatchObject({ opacity: 1, beneath: 1 });
      expect([0, 1, 2].map((row) => it.seen(0, row))).toEqual([0, 0, 0]);
      expect(it.time.waiting()).toBe(0);
    },
  );

  it("starts again when the same reel opens a second time", async () => {
    const { open, advance, tall, events } = game({ clips });
    void open();
    await advance(1_200);
    events.length = 0;
    void open();
    await advance(16);
    expect(tall(0)!.clip!.time).toBeLessThanOrEqual(16);
    expect(events).toEqual([]);
    await advance(1_000);
    expect(events).toEqual(["opened"]);
  });
});

describe("how the old symbols leave under a clip", () => {
  const clips = [made("tall"), made("under")];
  const settings = {
    leaveFrom: 100,
    leaveBy: 500,
    leaveRow: 150,
    leaveSink: 0.3,
    waterline: 0.2,
  };

  const at = async (ms: number, more: Data = {}) => {
    const it = game({ clips, settings: { ...settings, ...more } });
    void it.open();
    await it.advance(ms);
    return it;
  };

  it("lets the lowest row be gone first, and each above it later", async () => {
    const { seen } = await at(496);
    expect(seen(1, 2)).toBeCloseTo(1 - 396 / 400);
    expect(seen(1, 1)).toBeCloseTo(1 - 396 / 550);
    expect(seen(1, 0)).toBeCloseTo(1 - 396 / 700);
  });

  it("is gone in the lowest row at its time, and in the top row two steps later", async () => {
    const { seen, advance } = await at(512);
    expect([0, 1, 2].map((row) => seen(1, row) > 0)).toEqual([
      true,
      true,
      false,
    ]);
    await advance(304);
    expect([0, 1, 2].map((row) => seen(1, row))).toEqual([0, 0, 0]);
  });

  it("sinks each as it fades, behind a waterline", async () => {
    const { dive, seen } = await at(304);
    const gone = 1 - seen(1, 2);
    expect(dive(1, 2)!.down).toBeGreaterThan(0);
    expect(dive(1, 2)!.down).toBeLessThan(0.3);
    expect(dive(1, 2)!.waterline).toEqual({
      height: 0.2,
      ramp: Math.min(1, gone * 4),
    });
  });

  it("stands as it is before it begins to leave, without a waterline", async () => {
    const { dive, seen } = await at(96);
    expect(seen(1, 2)).toBe(1);
    expect(dive(1, 2)).toBeUndefined();
  });

  // The game may say that they are gone before they begin to leave.
  const gone = { leaveFrom: 200, leaveBy: 100, leaveRow: 0 };

  it("never lets an old symbol go before its time to leave", async () => {
    const { seen, advance } = await at(192, gone);
    expect([0, 1, 2].map((row) => seen(1, row))).toEqual([1, 1, 1]);
    await advance(16);
    expect([0, 1, 2].map((row) => seen(1, row))).toEqual([0, 0, 0]);
  });

  it("never lets an old symbol go before the wave arrives", async () => {
    const it = game({
      references: ["cells", "tall", "tallUnder", "waveFrom"],
      figure: { x: -100, y: 100, width: 100, height: 100 },
      clips,
      settings: { ...gone, waveMs: 1_000 },
    });
    void it.open();
    await it.advance(16);
    expect(it.tall(2)).toBeUndefined();
    expect([0, 1, 2].map((row) => it.seen(2, row))).toEqual([1, 1, 1]);
  });

  it("neither sinks nor has a waterline at first", async () => {
    const it = game({ clips });
    void it.open();
    await it.advance(112);
    expect(it.dive(1, 2)).toBeUndefined();
  });

  it("keeps what lies beyond the rows where it is", async () => {
    const { dive } = await at(304);
    expect([dive(1, -1), dive(1, 3)]).toEqual([undefined, undefined]);
  });

  it("only fades out, all together, with less movement", async () => {
    const it = game({ clips, settings });
    it.stage.setReducedMotion(true);
    void it.open();
    await it.advance(64);
    expect(it.dive(1, 2)).toBeUndefined();
    expect(it.seen(1, 0)).toBeCloseTo(it.seen(1, 2));
  });
});
