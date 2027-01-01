import { readFileSync } from "node:fs";
import type { Data } from "mechanaria-engine-core/contract";
import { engineFields } from "mechanaria-engine-core/engine";
import { createModel } from "mechanaria-engine-core/model";
import { createStandInClock } from "mechanaria-engine-core/systems/clock";
import { createStandInAudio } from "mechanaria-engine-core/systems/frontend/audio";
import {
  createStandInStage,
  roundedRectPerimeter,
  type Shape,
} from "mechanaria-engine-core/systems/frontend/stage";
import { describe, expect, it } from "vitest";
import {
  arrivalProgress,
  boxMetrics,
  boxRules,
  boxShapes,
  glowShape,
} from "./boxes.ts";
import json from "./descriptor.json" with { type: "json" };
import { defaultBoxColor, winHighlight } from "./index.ts";

const cells = { scene: "table", element: "outlines" };
const chime = { sound: "chime" };

/** Cells of 100 by 100, on an element whose middle is the middle of the reel area. */
function open({
  time = 100,
  maxTime = 1200,
  mediumLimit = 3,
  bigLimit = 8,
  strength = 1,
  style = "boxes",
  kind = "plain",
  color = defaultBoxColor,
  dim = 0,
  grow = 0.12,
  easeMs = 180,
  references = { cells, sound: chime },
  withEngineFields = true,
}: {
  time?: number;
  maxTime?: number;
  mediumLimit?: number;
  bigLimit?: number;
  strength?: number;
  style?: "boxes" | "symbols";
  kind?: "gilded" | "corners" | "plain";
  color?: string;
  dim?: number;
  grow?: number;
  easeMs?: number;
  references?: Record<string, typeof cells | typeof chime>;
  withEngineFields?: boolean;
} = {}) {
  const clock = createStandInClock();
  const stage = createStandInStage(clock.system, {
    table: {
      size: { x: -400, y: -250, width: 800, height: 500 },
      elements: {
        outlines: { x: 0, y: 0, width: 500, height: 300 },
        reels: { x: 0, y: 0, width: 500, height: 300 },
      },
      portrait: {
        size: { x: -300, y: -400, width: 600, height: 800 },
        elements: {
          outlines: { x: -200, y: 0, width: 500, height: 300 },
          reels: { x: 0, y: 0, width: 500, height: 300 },
        },
      },
      reels: {
        element: "reels",
        opening: { x: 0, y: 0, width: 500, height: 300 },
        columns: 5,
        rows: 3,
      },
    },
  });
  const audio = createStandInAudio(clock.system, {
    chime: { kind: "effect", loops: false, volume: 1 },
  });
  const element = stage.system.element(cells);
  const systems: Record<string, unknown> = {
    clock: clock.system,
    audio: audio.system,
    stage: stage.system,
  };
  const model = createModel(withEngineFields ? engineFields : {});
  if (withEngineFields) {
    model.write("settled.winMultiple", { numerator: "2", denominator: "1" });
    model.write("settled.celebrates", true);
  }
  const running = winHighlight.create({
    settings: {
      time,
      maxTime,
      mediumLimit,
      bigLimit,
      strength,
      style,
      kind,
      color,
      dim,
      grow,
      easeMs,
    },
    references,
    model: model.reader,
    word: (key) => key,
    system: ({ descriptor: { name } }) => systems[name] as never,
  });
  const heard: [string, Data][] = [];
  running.listen((event, data) => heard.push([event, data]));
  const shapes = (): readonly Shape[] => {
    const [first] = stage.attached(element);
    return first && "shapes" in first ? first.shapes : [];
  };
  const sheet = () =>
    shapes().find(
      (shape) => shape.shape === "rectangle" && shape.fill === "#000000",
    );
  const outlines = () =>
    shapes().filter(
      (shape) => shape.shape === "rectangle" && shape.fill !== "#000000",
    );
  return {
    clock,
    model,
    stage,
    running,
    heard,
    shapes,
    sheet,
    outlines,
    playing: audio.playing,
    started: audio.started,
    turn: stage.turn.bind(stage),
    /** The reel and the row of each outline, by the middle of it. */
    marked: () =>
      outlines().map((shape) => {
        if (shape.shape !== "rectangle") throw new Error("It is no outline.");
        const { x, y, width, height } = shape;
        return [
          (x + width / 2 + 250 - 50) / 100,
          (y + height / 2 + 150 - 50) / 100,
        ];
      }),
    mark: (...positions: [number, number][]) =>
      running.call("mark", { positions }),
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve));

it("is described as its sample says", () => {
  const sample = new URL(
    "../../../../engine/core/schemas/samples/valid/frontend/modules/win-highlight.json",
    import.meta.url,
  );
  expect(json).toEqual(JSON.parse(readFileSync(sample, "utf8")));
});

describe("a mark", () => {
  it("is around each cell for its time, with its sound", async () => {
    const { mark, marked, shapes, clock, heard, playing } = open();
    void mark([0, 0], [1, 2], [4, 1]);
    expect(playing()).toEqual(["chime"]);
    clock.advance(48);
    expect(marked()).toEqual([
      [0, 0],
      [1, 2],
      [4, 1],
    ]);
    expect(shapes().map(({ opacity }) => opacity)).toEqual([1, 1, 1]);
    expect(heard).toEqual([]);
    clock.advance(100);
    await settle();
    // Boxes stay once they came (dimmer until hold).
    expect(marked()).toEqual([
      [0, 0],
      [1, 2],
      [4, 1],
    ]);
    expect(heard).toEqual([["marked", {}]]);
    // The sound rings out.
    expect(playing()).toEqual(["chime"]);
    clock.advance(1000);
    expect(clock.waiting()).toBe(0);
  });

  it("moves the outline to the portrait cells before another frame or sound", () => {
    const { mark, marked, turn, clock, started, shapes } = open();
    void mark([1, 1]);
    clock.advance(16);
    expect(marked()).toEqual([[1, 1]]);
    turn(true);
    expect(marked()).toEqual([[3, 1]]);
    expect(shapes()[0]?.opacity).toBe(1);
    expect(started()).toEqual(["chime"]);
  });

  it("stays at held opacity on a turn once its time is over", () => {
    const { mark, marked, turn, clock } = open();
    void mark([1, 1]);
    clock.advance(48);
    expect(marked()).toEqual([[1, 1]]);
    clock.advance(100);
    turn(true);
    expect(marked()).toEqual([[3, 1]]);
  });

  it("settles when another overtakes it", async () => {
    const { mark, marked, clock, heard, started } = open();
    void mark([0, 0]);
    clock.advance(48);
    void mark([1, 1]);
    await settle();
    expect(heard).toEqual([["marked", {}]]);
    clock.advance(16);
    expect(marked()).toEqual([
      [0, 0],
      [1, 1],
    ]);
    clock.advance(100);
    await settle();
    expect(heard).toHaveLength(2);
    expect(started()).toEqual(["chime", "chime"]);
  });

  it("settles when it is cleared, with its sound", async () => {
    const { mark, marked, running, clock, heard, playing } = open();
    void mark([0, 0]);
    clock.advance(48);
    await running.call("clear");
    await settle();
    expect(marked()).toEqual([]);
    expect(playing()).toEqual([]);
    expect(clock.waiting()).toBe(0);
    expect(heard.map(([event]) => event).sort()).toEqual(["cleared", "marked"]);
  });

  it("shows nothing and is silent when it has no time", async () => {
    const { mark, clock, started } = open({ time: 0 });
    await mark([0, 0]);
    expect(clock.waiting()).toBe(0);
    expect(started()).toEqual([]);
  });

  it("fails on a cell that is not there, and leaves nothing behind", async () => {
    const { mark, marked, running, clock, started } = open();
    await expect(mark([0, 0], [5, 0])).rejects.toThrow("row 0 of reel 5");
    await expect(mark([0, 3])).rejects.toThrow("row 3 of reel 0");
    expect(marked()).toEqual([]);
    expect(clock.waiting()).toBe(0);
    expect(started()).toEqual([]);
    await running.call("hold");
    clock.advance(160);
    expect(marked()).toEqual([]);
    void mark([1, 1]);
    clock.advance(48);
    expect(marked()).toEqual([[1, 1]]);
  });
});

describe("a snap", () => {
  const steps = Array.from({ length: 15 }, (_, step) => step * 8);

  it.each(steps)("%i ms into a mark takes it away at once", async (ms) => {
    const { mark, marked, running, clock, heard, playing } = open();
    void mark([0, 0], [1, 0]);
    clock.advance(ms);
    running.snap();
    const isStill = () => {
      expect(marked()).toEqual([]);
      expect(playing()).toEqual([]);
      expect(clock.waiting()).toBe(0);
    };
    isStill();
    running.snap();
    clock.advance(1000);
    await settle();
    isStill();
    expect(heard).toEqual([]);
    void mark([2, 0]);
    clock.advance(48);
    expect(marked()).toEqual([[2, 0]]);
  });

  it("ends every sound that it started, and works before the first mark", () => {
    const { mark, running, clock, playing } = open();
    running.snap();
    void mark([0, 0]);
    clock.advance(200);
    void mark([1, 0]);
    expect(playing()).toEqual(["chime", "chime"]);
    running.snap();
    expect(playing()).toEqual([]);
  });
});

it("takes its time with nothing to draw on and no sound", async () => {
  const { mark, running, clock, heard } = open({ references: {} });
  void mark([0, 0]);
  clock.advance(48);
  running.snap();
  void mark([0, 0]);
  clock.advance(200);
  await settle();
  expect(heard).toEqual([["marked", {}]]);
});

describe("hold and replay", () => {
  it("holds all unique marked cells at full strength until clear, moves on turn, and makes no sound", async () => {
    const { mark, marked, running, clock, heard, shapes, started, turn } =
      open();
    void mark([0, 0], [1, 0]);
    clock.advance(112);
    await settle();
    void mark([1, 0], [2, 0]);
    clock.advance(112);
    await settle();
    expect(marked()).toEqual([
      [0, 0],
      [1, 0],
      [2, 0],
    ]);

    await running.call("hold");
    clock.advance(160);
    expect(marked()).toEqual([
      [0, 0],
      [1, 0],
      [2, 0],
    ]);
    expect(shapes().map(({ opacity }) => opacity)).toEqual([1, 1, 1]);
    expect(started()).toEqual(["chime", "chime"]);
    expect(heard.at(-1)).toEqual(["held", {}]);

    turn(true);
    expect(marked()).toEqual([
      [2, 0],
      [3, 0],
      [4, 0],
    ]);

    await running.call("clear");
    expect(marked()).toEqual([]);
  });

  it("snap clears held marks and its turn listener", async () => {
    const { mark, marked, running, clock, turn } = open();
    void mark([0, 0]);
    clock.advance(112);
    await settle();
    await running.call("hold");
    clock.advance(160);
    expect(marked()).toEqual([[0, 0]]);

    running.snap();
    expect(marked()).toEqual([]);
    turn(true);
    expect(marked()).toEqual([]);
  });

  it("replays mark, hold, and clear without events or sounds, and restores on remember", () => {
    const { marked, running, heard, started } = open();
    const restore = running.replay!.remember();
    running.replay!.apply("mark", {
      positions: [
        [0, 0],
        [1, 1],
      ],
    });
    expect(marked()).toEqual([
      [0, 0],
      [1, 1],
    ]);
    running.replay!.apply("hold", {});
    expect(marked()).toEqual([
      [0, 0],
      [1, 1],
    ]);
    expect(heard).toEqual([]);
    expect(started()).toEqual([]);

    restore();
    expect(marked()).toEqual([]);

    running.replay!.apply("mark", { positions: [[2, 2]] });
    running.replay!.apply("hold", {});
    expect(marked()).toEqual([[2, 2]]);
    running.replay!.apply("clear", {});
    expect(marked()).toEqual([]);
  });
});

describe("win sizes, dark sheet, and soft leaving", () => {
  it("draws no sheet for small wins, 22% for medium, and 46% for big within 350 ms", async () => {
    for (const [win, bet, expected] of [
      ["299", "100", 0],
      ["300", "100", 0.22],
      ["799", "100", 0.22],
      ["800", "100", 0.46],
    ] as const) {
      const { model, mark, sheet, clock, running } = open({
        time: 600,
        withEngineFields: true,
      });
      model.write("settled.bet", bet);
      model.write("settled.win", win);
      model.write("settled.winMultiple", { numerator: win, denominator: bet });
      void mark([0, 0], [1, 0], [3, 2]);
      clock.advance(175);
      if (expected === 0) {
        expect(sheet()).toBeUndefined();
      } else {
        const mid = sheet();
        expect(mid?.opacity).toBeGreaterThan(0);
        expect(mid?.opacity).toBeLessThan(expected);
        clock.advance(200);
        const full = sheet();
        expect(full?.opacity).toBeCloseTo(expected, 5);
        if (full?.shape === "rectangle") {
          expect(full.openings).toHaveLength(2);
          expect(full.openings?.[0]?.shape).toBe("polygon");
          expect(full.openings?.[1]?.shape).toBe("rectangle");
        }
      }
      await running.call("clear");
    }
  });

  it("keeps every box steady in a replay of a quiet win", () => {
    const { model, running, outlines } = open();
    const lines: [number, number][][] = [
      [
        [0, 0],
        [1, 0],
      ],
      [[0, 0]],
      [
        [1, 0],
        [2, 0],
      ],
    ];
    model.write("settled.celebrates", false);
    model.write("round.events", [
      {
        payload: {
          kind: "win-rules-evaluated",
          candidates: lines.map((positions) => ({
            disposition: "accepted",
            positions,
          })),
        },
      },
    ]);
    for (const positions of lines.slice(0, 2)) {
      running.replay!.apply("mark", { positions });
    }
    expect(outlines().map((s) => s.opacity ?? 1)).toEqual([1, 1]);
    // As a jump or a reload leaves it.
    running.snap();
    expect(outlines().map((s) => s.opacity ?? 1)).toEqual([1, 1]);
  });

  it("dims in a falling round only from when its total is above the bet", async () => {
    const lines: [number, number][][] = [
      [
        [0, 0],
        [1, 0],
      ],
      [[0, 0]],
      [
        [1, 0],
        [2, 0],
      ],
    ];
    for (const aboveBet of [false, true]) {
      const { model, mark, outlines, clock } = open({ time: 200 });
      // A falling round is not celebrated before its end, though it may be above its bet.
      model.write("settled.celebrates", false);
      model.write("settled.aboveBet", aboveBet);
      model.write("round.events", [
        {
          payload: {
            kind: "win-rules-evaluated",
            candidates: lines.map((positions) => ({
              disposition: "accepted",
              positions,
            })),
          },
        },
      ]);
      void mark(...lines[0]!);
      clock.advance(200);
      await settle();
      void mark(...lines[1]!);
      clock.advance(200);
      await settle();
      expect(outlines().map((s) => s.opacity ?? 1)).toEqual(
        aboveBet ? [1, 0.55] : [1, 1],
      );
    }
  });

  it("keeps prior boxes dimmer while the active line is brighter", async () => {
    const { mark, outlines, clock } = open({ time: 200 });
    void mark([0, 0], [1, 0]);
    clock.advance(200);
    await settle();
    void mark([0, 1]);
    clock.advance(160);
    const opacities = outlines().map((s) => s.opacity ?? 0);
    // [0, 0] and [1, 0] are dimmer, [0, 1] is brighter (1).
    expect(opacities).toEqual([0.55, 0.55, 1]);
  });

  it("caps total mark time across multiple lines at maxTime", async () => {
    const { model, mark, clock, heard } = open({
      time: 600,
      maxTime: 1200,
      withEngineFields: true,
    });
    model.write("round.events", [
      {
        payload: {
          kind: "win-rules-evaluated",
          candidates: Array.from({ length: 5 }, (_, i) => ({
            disposition: "accepted",
            positions: [[i, 0]],
          })),
        },
      },
    ]);
    void mark([0, 0]);
    clock.advance(239);
    expect(heard).toEqual([]);
    clock.advance(1);
    await settle();
    expect(heard).toEqual([["marked", {}]]);
  });

  it("fades out softly over 700 ms without blocking when soft clear is called", async () => {
    const { model, mark, marked, sheet, running, clock } = open({
      time: 600,
      withEngineFields: true,
    });
    model.write("settled.winMultiple", { numerator: "8", denominator: "1" });
    void mark([0, 0]);
    clock.advance(600);
    await settle();
    await running.call("hold");
    await running.call("clear", { soft: true });
    // Clear finishes immediately, but boxes and sheet fade out over 700 ms.
    expect(marked()).toEqual([[0, 0]]);
    expect(sheet()?.opacity).toBeCloseTo(0.46, 5);
    clock.advance(350);
    expect(sheet()?.opacity).toBeLessThan(0.46);
    expect(sheet()?.opacity).toBeGreaterThan(0);
    clock.advance(366);
    expect(marked()).toEqual([]);
    expect(sheet()).toBeUndefined();
  });

  it("follows stage.reducedMotion held for the round", async () => {
    const { stage, mark, outlines, clock, running } = open({
      time: 600,
      withEngineFields: true,
    });
    stage.setReducedMotion(true);
    stage.holdReducedMotion(true);
    void mark([0, 0]);
    // At reducedMotion (strength 0), box fades in softly instead of jumping to full opacity in one frame.
    clock.advance(16);
    expect(outlines()[0]?.opacity).toBeLessThan(1);
    clock.advance(160);
    expect(outlines()[0]?.opacity).toBe(1);
    // Changing live reducedMotion while held does not affect the current round.
    stage.setReducedMotion(false);
    await running.call("clear");
    void mark([1, 0]);
    clock.advance(176);
    expect(outlines()[0]?.opacity).toBe(1);
    // Releasing the round hold lets the next round read the new live setting.
    await running.call("clear");
    stage.holdReducedMotion(false);
    stage.holdReducedMotion(true);
    void mark([1, 0]);
    clock.advance(16);
    expect(outlines()[0]?.opacity).toBeLessThan(1);
  });

  it("throws when created without the required engine fields", () => {
    expect(() => open({ withEngineFields: false })).toThrow();
  });

  it("does not remember a soft-cleared win into the next round", async () => {
    const { model, mark, marked, sheet, running, clock } = open({
      time: 600,
    });
    model.write("settled.winMultiple", { numerator: "8", denominator: "1" });
    void mark([0, 0]);
    clock.advance(600);
    await settle();
    await running.call("hold");
    await running.call("clear", { soft: true });
    // Soft leave is still running at 100 ms when the next round starts and remembers state.
    clock.advance(100);
    const restore = running.replay!.remember();
    restore();
    expect(marked()).toEqual([]);
    expect(sheet()).toBeUndefined();
  });

  it("keeps shared cells lit and eases brightness transitions instead of snapping", async () => {
    const { mark, outlines, clock, running } = open({ time: 600 });
    const box = (reel: number, row: number) =>
      outlines().find(
        (s) =>
          s.shape === "rectangle" &&
          Math.abs(s.x - (reel * 100 - 245)) < 1 &&
          Math.abs(s.y - (row * 100 - 145)) < 1,
      );

    void mark([0, 0], [1, 0]);
    clock.advance(300);
    expect(box(0, 0)?.opacity).toBe(1);
    expect(box(1, 0)?.opacity).toBe(1);

    // Overtake with a second line sharing [1, 0]: [1, 0] must not drop to 0, and [0, 0] eases down.
    void mark([1, 0], [1, 1]);
    expect(box(1, 0)?.opacity).toBeGreaterThanOrEqual(0.55);
    clock.advance(16);
    expect(box(1, 0)?.opacity).toBeGreaterThanOrEqual(0.55);
    expect(box(0, 0)?.opacity).toBeLessThan(1);
    expect(box(0, 0)?.opacity).toBeGreaterThan(0.55);

    clock.advance(200);
    expect(box(0, 0)?.opacity).toBeCloseTo(0.55, 5);
    expect(box(1, 0)?.opacity).toBe(1);

    // Finish second mark, then hold: dimmer cells ease up to 1 over 160 ms.
    clock.advance(400);
    await settle();
    expect(box(0, 0)?.opacity).toBeCloseTo(0.55, 5);
    await running.call("hold");
    clock.advance(16);
    expect(box(0, 0)?.opacity).toBeGreaterThan(0.55);
    expect(box(0, 0)?.opacity).toBeLessThan(1);
    clock.advance(160);
    expect(box(0, 0)?.opacity).toBe(1);
  });

  it("cuts the outer ring and keeps the middle island dark for the 8 outer cells of 3x3", async () => {
    const { model, mark, sheet, clock } = open({ time: 600 });
    model.write("settled.winMultiple", { numerator: "8", denominator: "1" });
    void mark([0, 0], [1, 0], [2, 0], [0, 1], [2, 1], [0, 2], [1, 2], [2, 2]);
    clock.advance(600);
    await settle();
    const sheetShape = sheet();
    const openings =
      sheetShape?.shape === "rectangle" ? (sheetShape.openings ?? []) : [];
    expect(openings).toHaveLength(2);
    const areas = openings.map((o) => {
      if (o.shape !== "polygon") return 0;
      let sum = 0;
      for (let i = 0; i < o.points.length; i++) {
        const a = o.points[i]!;
        const b = o.points[(i + 1) % o.points.length]!;
        sum += a.x * b.y - b.x * a.y;
      }
      return sum / 2;
    });
    // One positive-area outer opening (~80,000) and one negative-area inner island (~-10,000).
    expect(areas.some((a: number) => a > 70000)).toBe(true);
    expect(areas.some((a: number) => a < -9000)).toBe(true);
  });

  it("eases a returning box over 150 to 200 ms even when three lines share maxTime", async () => {
    const { model, mark, outlines, clock } = open({
      time: 600,
      maxTime: 1200,
    });
    // Simulate 3 accepted lines so each mark gets 1200 / 3 = 400 ms (arrival 60 ms).
    model.write("round.events", [
      {
        payload: {
          kind: "win-rules-evaluated",
          candidates: [
            { disposition: "accepted" },
            { disposition: "accepted" },
            { disposition: "accepted" },
          ],
        },
      },
    ]);
    model.write("round.cursor", 0);
    const box = (reel: number, row: number) =>
      outlines().find(
        (s) =>
          s.shape === "rectangle" &&
          Math.abs(s.x - (reel * 100 - 245)) < 1 &&
          Math.abs(s.y - (row * 100 - 145)) < 1,
      );

    // Line 1: [0, 0]
    void mark([0, 0]);
    clock.advance(400);
    await settle();
    // Line 2: [1, 0], so [0, 0] eases down to 0.55.
    void mark([1, 0]);
    clock.advance(400);
    await settle();
    expect(box(0, 0)?.opacity).toBeCloseTo(0.55, 5);

    // Line 3: [0, 0] (returning) and [2, 0] (new).
    void mark([0, 0], [2, 0]);
    clock.advance(64);
    // New box [2, 0] has finished its 60 ms arrival, while returning box [0, 0] must still be easing (< 0.95).
    expect(box(2, 0)?.opacity).toBe(1);
    expect(box(0, 0)?.opacity).toBeGreaterThan(0.55);
    expect(box(0, 0)?.opacity).toBeLessThan(0.95);
    clock.advance(112);
    expect(box(0, 0)?.opacity).toBe(1);
  });

  it("eases new cells open in the dark sheet over 160 ms without changing old or losing cells", async () => {
    const { model, mark, shapes, clock, running } = open({
      time: 600,
      maxTime: 1200,
      withEngineFields: true,
    });
    model.write("settled.winMultiple", { numerator: "3", denominator: "1" });
    const sheets = () =>
      shapes().filter(
        (s) => s.shape === "rectangle" && "fill" in s && s.fill === "#000000",
      );

    // Line 1: [0, 2]
    void mark([0, 2]);
    clock.advance(600);
    await settle();
    expect(sheets()).toHaveLength(1);
    expect(sheets()[0]!.opacity).toBeCloseTo(0.22, 5);

    // Line 2: [0, 1] joins; at 80 ms (midpoint of 160 ms), two sheets keep losing cells at 0.22
    // and ease the new cell smoothly from 0.22 toward 0.
    void mark([0, 1]);
    clock.advance(80);
    const mid = sheets();
    expect(mid).toHaveLength(2);
    const a = mid[0]!.opacity ?? 0;
    const b = mid[1]!.opacity ?? 0;
    expect(1 - (1 - a) * (1 - b)).toBeCloseTo(0.22, 5);
    expect(b).toBeGreaterThan(0.05);
    expect(b).toBeLessThan(0.18);

    // After 160 ms, back to a single sheet with all cells open.
    clock.advance(96);
    expect(sheets()).toHaveLength(1);
    expect(sheets()[0]!.opacity).toBeCloseTo(0.22, 5);

    // Leaving in the middle of a third-line opening fades smoothly without jumping.
    void mark([0, 0]);
    clock.advance(80);
    const beforeLeave = sheets();
    expect(beforeLeave).toHaveLength(2);
    await running.call("clear", { soft: true });
    const atLeaveStart = sheets();
    expect(atLeaveStart).toHaveLength(2);
    expect(atLeaveStart[1]!.opacity).toBeCloseTo(beforeLeave[1]!.opacity!, 5);
    clock.advance(716);
    expect(sheets()).toHaveLength(0);
  });

  it("handles second-line opening while first sheet arrives, on turn, and on jump", async () => {
    const { model, stage, mark, shapes, clock, running } = open({
      time: 200,
      maxTime: 1200,
      withEngineFields: true,
    });
    model.write("settled.winMultiple", { numerator: "8", denominator: "1" });
    const sheets = () =>
      shapes().filter(
        (s) => s.shape === "rectangle" && "fill" in s && s.fill === "#000000",
      );

    // Line 1 lasts 200 ms, so the 350 ms first sheet is still arriving when line 2 begins.
    void mark([0, 2]);
    clock.advance(200);
    await settle();
    void mark([0, 1]);
    clock.advance(80);
    const during = sheets();
    expect(during).toHaveLength(2);
    // Turning the stage mid-opening keeps both sheets drawn at the current progress.
    stage.turn(true);
    const afterTurn = sheets();
    expect(afterTurn).toHaveLength(2);
    expect(afterTurn[0]!.opacity).toBeCloseTo(during[0]!.opacity!, 5);
    expect(afterTurn[1]!.opacity).toBeCloseTo(during[1]!.opacity!, 5);

    // A jump (replay.apply) shows the finished single-sheet state immediately.
    running.replay!.apply("mark", { positions: [[0, 0]] });
    expect(sheets()).toHaveLength(1);
    expect(sheets()[0]!.opacity).toBeCloseTo(0.46, 5);
  });
});

describe("gilded and corners boxes", () => {
  const glowRef = { scene: "table", element: "reels" };

  it("uses gilded by default, staggers columns by 110 ms, and settles from 93% of its size", async () => {
    const { clock, stage, mark, running, shapes } = open({
      kind: "gilded",
      time: 600,
      references: { cells, glow: glowRef, sound: chime },
      withEngineFields: true,
    });
    expect(json.settings.kind.default).toBe("gilded");
    const reelsElement = stage.system.element(glowRef);
    const glowShapes = () => {
      const [first] = stage.attached(reelsElement);
      return first && "shapes" in first ? first.shapes : [];
    };

    void mark([0, 1], [1, 1], [2, 1]);
    // At 50 ms: only reel 0 has started (reel 1 starts at 110 ms, reel 2 at 220 ms).
    clock.advance(50);
    expect(
      shapes().filter((s) => s.shape === "stamp" && s.reveal !== undefined),
    ).toHaveLength(1);
    expect(glowShapes()).toHaveLength(1);

    // At 200 ms: reel 0 and reel 1 have started, reel 2 has not.
    clock.advance(150);
    expect(glowShapes()).toHaveLength(2);

    // After 600 ms mark ends and hold starts; reel 2 started at 220 ms so it is still arriving until 780 ms.
    clock.advance(400);
    await settle();
    await running.call("hold");
    expect(glowShapes()).toHaveLength(3);
    const stampsAt600 = shapes().filter((s) => s.shape === "stamp");
    // Reels 0 and 1 have on >= 1 (stamps), reel 2 is at 380/560 ms (u=0.678, a=0.967, on=1 -> stamp too, scale < 1 settling from below).
    expect(stampsAt600.length).toBeGreaterThanOrEqual(2);
    const reel2Stamp = stampsAt600.at(-1);
    if (reel2Stamp?.shape === "stamp") {
      expect(reel2Stamp.scaleX).toBeGreaterThan(0.93);
      expect(reel2Stamp.scaleX).toBeLessThan(1);
    }

    // By 800 ms, all reels have settled to scale 1 and running light is active.
    clock.advance(200);
    const settledStamps = shapes().filter((s) => s.shape === "stamp");
    expect(settledStamps).toHaveLength(3);
    for (const s of settledStamps) {
      if (s.shape === "stamp") expect(s.scaleX).toBeCloseTo(1, 5);
    }
    expect(
      shapes().filter((s) => s.shape === "rectangle" && s.blend === "add"),
    ).toHaveLength(3);
  });

  it("does not restart arrival for a cell shared by multiple lines", async () => {
    const { clock, mark, shapes } = open({
      kind: "gilded",
      time: 300,
      withEngineFields: true,
    });
    void mark([0, 1], [1, 1]);
    clock.advance(300);
    await settle();
    // [0, 1] is now a settled stamp at 300 ms (on=1). Mark line 2 containing [0, 1] and [2, 1].
    void mark([0, 1], [2, 1]);
    clock.advance(16);
    const stamps = shapes().filter((s) => s.shape === "stamp");
    // [0, 1] stays a stamp (did not reset to arriving dashed lines).
    expect(stamps.length).toBeGreaterThanOrEqual(1);
  });

  it("draws corners with rivets and periodic sheen, and omits glow without the glow reference", async () => {
    const { clock, mark, running, shapes } = open({
      kind: "corners",
      time: 600,
      references: { cells, sound: chime },
      withEngineFields: true,
    });
    void mark([0, 1]);
    clock.advance(50);
    expect(shapes().some((s) => s.shape === "stamp")).toBe(true);

    clock.advance(550);
    await settle();
    await running.call("hold");
    expect(shapes().some((s) => s.shape === "stamp")).toBe(true);
    // At t=600, sheen is active (phase 600 < 620).
    expect(
      shapes().some(
        (s) =>
          s.shape === "rectangle" &&
          s.blend === "add" &&
          typeof s.fill === "object",
      ),
    ).toBe(true);
    // At t=800, sheen is off until 1500.
    clock.advance(200);
    expect(
      shapes().some(
        (s) =>
          s.shape === "rectangle" &&
          s.blend === "add" &&
          typeof s.fill === "object",
      ),
    ).toBe(false);
  });

  it("stands still at strength 0 and leaves without widening at strength 1", async () => {
    const still = open({
      kind: "gilded",
      strength: 0,
      time: 600,
      references: { cells, glow: glowRef, sound: chime },
      withEngineFields: true,
    });
    void still.mark([0, 1], [4, 1]);
    still.clock.advance(350);
    const stillStamps = still.shapes().filter((s) => s.shape === "stamp");
    expect(stillStamps).toHaveLength(2);
    for (const s of stillStamps) {
      if (s.shape === "stamp") expect(s.scaleX).toBe(1);
    }
    expect(
      still.shapes().some((s) => s.shape === "rectangle" && s.blend === "add"),
    ).toBe(false);

    const moving = open({
      kind: "gilded",
      strength: 1,
      time: 600,
      withEngineFields: true,
    });
    void moving.mark([0, 1]);
    moving.clock.advance(600);
    await settle();
    await moving.running.call("hold");
    await moving.running.call("clear", { soft: true });
    moving.clock.advance(350);
    const leavingStamp = moving.shapes().find((s) => s.shape === "stamp");
    expect(leavingStamp?.shape).toBe("stamp");
    if (leavingStamp?.shape === "stamp") {
      expect(leavingStamp.scaleX).toBeCloseTo(1, 5);
      expect(leavingStamp.opacity).toBeGreaterThan(0.1);
      expect(leavingStamp.opacity).toBeLessThan(0.9);
    }
    moving.clock.advance(366);
    expect(moving.shapes()).toEqual([]);
  });

  it("does not bring back a leaving big win when the next spin starts 200 ms later and jumps", async () => {
    const { clock, model, stage, mark, running, shapes } = open({
      kind: "gilded",
      time: 600,
      references: { cells, glow: glowRef, sound: chime },
      withEngineFields: true,
    });
    const reelsElement = stage.system.element(glowRef);
    const glowShapes = () => {
      const [first] = stage.attached(reelsElement);
      return first && "shapes" in first ? first.shapes : [];
    };

    model.write("settled.winMultiple", { numerator: "8", denominator: "1" });
    void mark([0, 1], [1, 1], [2, 1], [3, 1], [4, 1]);
    clock.advance(600);
    await settle();
    await running.call("hold");
    await running.call("clear", { soft: true });

    // 200 ms into the 700 ms leave: still fading out, then next spin clears and snaps/jumps.
    clock.advance(200);
    expect(shapes().length).toBeGreaterThan(0);
    expect(glowShapes().length).toBeGreaterThan(0);

    if (!running.replay) throw new Error("Expected replay.");
    const restore = running.replay.remember();
    await running.call("clear");
    expect(shapes()).toEqual([]);
    expect(glowShapes()).toEqual([]);

    // Jumping back to an empty step leaves no old boxes or glow.
    restore();
    running.snap();
    expect(shapes()).toEqual([]);
    expect(glowShapes()).toEqual([]);
  });

  it("eases an existing cell back to full brightness over 160 ms even when three lines share 1,200 ms", async () => {
    const { clock, model, mark, shapes } = open({
      kind: "gilded",
      time: 600,
      maxTime: 1200,
      withEngineFields: true,
    });
    model.write("settled.winMultiple", { numerator: "8", denominator: "1" });
    model.write("round.events", [
      {
        payload: {
          kind: "win-rules-evaluated",
          candidates: [
            { disposition: "accepted" },
            { disposition: "accepted" },
            { disposition: "accepted" },
          ],
        },
      },
    ]);
    const stampOpacity = () => {
      const first = shapes().find((s) => s.shape === "stamp");
      return first && first.shape === "stamp" ? (first.opacity ?? 1) : 0;
    };

    // Line 1 (duration 1200 / 3 = 400 ms): [0, 1] starts arriving.
    void mark([0, 1]);
    clock.advance(400);
    await settle();

    // Line 2 (duration 400 ms): [1, 1] only; by 800 ms [0, 1] is settled as a stamp at dim opacity 0.55.
    void mark([1, 1]);
    clock.advance(400);
    await settle();
    expect(stampOpacity()).toBeCloseTo(0.55, 2);

    // Line 3 (duration 400 ms -> fadeShare * 400 = 60 ms): [0, 1] returns to 1.
    // Because it already has a box, it must still take 160 ms (not 60 ms), so at 60 ms it is < 0.9.
    void mark([0, 1]);
    clock.advance(60);
    expect(stampOpacity()).toBeGreaterThan(0.55);
    expect(stampOpacity()).toBeLessThan(0.9);
    clock.advance(100);
    expect(stampOpacity()).toBeCloseTo(1, 2);
  });

  it("opens second-line cells softly in the dark sheet with gilded boxes while keeping first-line stamps settled", async () => {
    const { clock, model, mark, shapes } = open({
      kind: "gilded",
      time: 700,
      maxTime: 1400,
      withEngineFields: true,
    });
    model.write("settled.winMultiple", { numerator: "8", denominator: "1" });
    model.write("round.events", [
      {
        payload: {
          kind: "win-rules-evaluated",
          candidates: [
            { disposition: "accepted" },
            { disposition: "accepted" },
          ],
        },
      },
    ]);
    const sheets = () =>
      shapes().filter(
        (s) =>
          s.shape === "rectangle" &&
          s.fill === "#000000" &&
          s.openings !== undefined,
      );

    // Line 1: [0, 1], [1, 1], [2, 1] arrive and settle by 700 ms (700 > 110*2 + 560? at 700 ms reel 0 is settled).
    void mark([0, 1], [1, 1]);
    clock.advance(700);
    await settle();
    expect(sheets()).toHaveLength(1);
    const settledBefore = shapes().filter((s) => s.shape === "stamp").length;
    expect(settledBefore).toBe(2);

    // Line 2 shares [0, 1] and adds [2, 0]: at 80 ms (mid-160ms opening), two sheets ease [2, 0] open
    // while [0, 1] and [1, 1] remain settled stamps without re-arriving.
    void mark([0, 1], [2, 0]);
    clock.advance(80);
    expect(sheets()).toHaveLength(2);
    expect(shapes().filter((s) => s.shape === "stamp").length).toBe(2);

    // After 160 ms, back to one sheet with all three cells open.
    clock.advance(80);
    expect(sheets()).toHaveLength(1);
  });

  it("advances running light monotonically along roundedRectPerimeter over two laps and eases in over 160 ms", () => {
    for (const cell of [
      { x: 0, y: 0, width: 96, height: 97 },
      { x: 0, y: 0, width: 60, height: 62 },
      { x: 0, y: 0, width: 28, height: 28 },
    ]) {
      const closeOffset =
        boxRules.arrivalMs *
        (1 - Math.cbrt(1 - 1 / boxRules.gilded.drawOnFactor));
      const lightAt = (now: number) =>
        boxShapes({
          kind: "gilded",
          color: "#ffe9b0",
          cell,
          reel: 0,
          now,
          startedAt: 0,
          winStart: 0,
          strength: 1,
          sizeFactor: 1,
          out: 1,
          lineDim: 1,
        }).find((s) => s.shape === "rectangle" && s.blend === "add");

      // Just after closing: eases in over 160 ms (near 0 at close, full at close + 160).
      const early = lightAt(closeOffset + 16);
      const mid = lightAt(closeOffset + 80);
      const full = lightAt(closeOffset + 160);
      expect(early?.opacity ?? 0).toBeLessThan(0.15);
      expect(mid?.opacity ?? 0).toBeGreaterThan(early?.opacity ?? 0);
      expect(full?.opacity ?? 0).toBeGreaterThan(mid?.opacity ?? 0);

      // Over two laps in 16 ms steps: dash[0] + dash[1] matches roundedRectPerimeter,
      // and dashOffset only steps forward evenly.
      let prevOffset = 0;
      const { w0, h0, r0 } = boxMetrics(cell);
      const expectedStep = -(
        roundedRectPerimeter(w0, h0, r0) *
        (16 / boxRules.gilded.runningLight.lapMs)
      );
      for (
        let t = boxRules.arrivalMs;
        t <= boxRules.arrivalMs + boxRules.gilded.runningLight.lapMs * 2;
        t += 16
      ) {
        const light = lightAt(t);
        expect(light).toBeDefined();
        if (!light || light.shape !== "rectangle" || !light.dash) continue;
        const per = light.dash[0]! + light.dash[1]!;
        const offset = light.dashOffset ?? 0;
        if (prevOffset !== 0) {
          let delta = offset - prevOffset;
          if (delta > per / 2) delta -= per;
          expect(delta).toBeCloseTo(expectedStep, 3);
        }
        prevOffset = offset;
      }
    }
  });

  it("keeps snap still while paused, then continues light, sheen, and pulse once walking resumes", async () => {
    const { clock, model, running, stage, shapes } = open({
      kind: "gilded",
      strength: 1,
      time: 600,
      withEngineFields: true,
    });
    model.write("settled.winMultiple", { numerator: "2", denominator: "1" });
    running.replay?.apply("mark", { positions: [[0, 0]] });
    running.replay?.apply("hold", {});
    running.snap();
    const snapped = shapes();
    clock.advance(400);
    // While paused after snap (before walking resumes), the picture stays still.
    expect(shapes()).toEqual(snapped);

    // Resuming the walk starts the hold animation.
    stage.resumeWalk?.();
    clock.advance(250);
    const at250 = shapes();
    clock.advance(350);
    const at600 = shapes();
    expect(at250).not.toEqual(snapped);
    expect(at600).not.toEqual(at250);
    await running.call("clear");
  });

  it("fades gilded and corners in over 350 ms with the sheet at strength 0 even without a sheet", async () => {
    const { clock, model, mark, running, shapes } = open({
      kind: "gilded",
      strength: 0,
      time: 600,
      withEngineFields: true,
    });
    // Small win above the bet (no sheet): box still fades in from 0 to 0.35 * 0.75 over 350 ms.
    model.write("settled.winMultiple", { numerator: "2", denominator: "1" });
    const stampOpacity = () =>
      shapes().find((s) => s.shape === "stamp")?.opacity ?? 0;

    void mark([0, 0]);
    expect(stampOpacity()).toBe(0);
    clock.advance(175);
    const mid = stampOpacity();
    expect(mid).toBeGreaterThan(0.05);
    expect(mid).toBeLessThan(0.25);
    clock.advance(175);
    expect(stampOpacity()).toBeCloseTo(0.35 * 0.75, 2);
    // No running light at strength 0.
    expect(
      shapes().some((s) => s.shape === "rectangle" && s.blend === "add"),
    ).toBe(false);
    await running.call("hold");
    await running.call("clear", { soft: true });
    clock.advance(352);
    expect(stampOpacity()).toBeCloseTo((0.35 * 0.75) / 2, 2);
    clock.advance(352);
    expect(shapes()).toEqual([]);
  });

  it("follows 16 ms arrival (560 ms) and leaving (700 ms) curves without jumps", () => {
    const maxArrivalStep = (3 * 16) / boxRules.arrivalMs;
    let prev = 0;
    for (let t = 0; t <= boxRules.arrivalMs; t += 16) {
      const a = arrivalProgress(t, 0, 1);
      expect(a).toBeGreaterThanOrEqual(prev);
      expect(a - prev).toBeLessThanOrEqual(maxArrivalStep + 1e-6);
      prev = a;
    }
    expect(arrivalProgress(boxRules.arrivalMs, 0, 1)).toBe(1);
    for (const kind of ["gilded", "corners"] as const) {
      let prevOp = 0;
      for (let t = 0; t <= boxRules.arrivalMs; t += 16) {
        const s = boxShapes({
          kind,
          color: "#ffe9b0",
          cell: { x: 0, y: 0, width: 96, height: 97 },
          reel: 0,
          now: t,
          startedAt: 0,
          winStart: 0,
          strength: 1,
          sizeFactor: 1,
          out: 1,
          lineDim: 1,
        });
        const op =
          s.find((item) => item.shape === "stamp" && item.blend !== "add")
            ?.opacity ??
          s[1]?.opacity ??
          s[0]?.opacity ??
          0;
        expect(op - prevOp).toBeLessThanOrEqual(maxArrivalStep + 1e-4);
        prevOp = op;
      }
    }
  });

  it("draws nothing on a zero-pay round and uses quiet plain boxes at or below the bet", async () => {
    const glowRef = { scene: "table", element: "reels" };
    for (const kind of ["gilded", "corners"] as const) {
      const { clock, model, stage, mark, running, shapes } = open({
        kind,
        strength: 1,
        time: 600,
        references: { cells, glow: glowRef, sound: chime },
        withEngineFields: true,
      });
      const glowEl = stage.system.element(glowRef);
      const glowShapes = () => {
        const [first] = stage.attached(glowEl);
        return first && "shapes" in first ? first.shapes : [];
      };

      // Zero pay: never draws box, light, glow, or dark sheet on mark, hold, clear, or replay.
      model.write("settled.winMultiple", { numerator: "0", denominator: "1" });
      model.write("settled.celebrates", false);
      await mark([0, 0]);
      for (let t = 0; t <= 700; t += 16) {
        expect(shapes()).toEqual([]);
        expect(glowShapes()).toEqual([]);
        clock.advance(16);
      }
      await running.call("hold");
      expect(shapes()).toEqual([]);
      expect(glowShapes()).toEqual([]);
      await running.call("clear", { soft: true });
      clock.advance(750);
      expect(shapes()).toEqual([]);
      running.replay?.apply("mark", { positions: [[0, 0]] });
      expect(shapes()).toEqual([]);
      running.replay?.apply("hold", {});
      expect(shapes()).toEqual([]);
      await running.call("clear");

      // Below the bet (1/2) and exactly the bet (100/100): quiet plain box only, no stamp/glow/sheet.
      for (const mult of [
        { numerator: "1", denominator: "2" },
        { numerator: "100", denominator: "100" },
      ]) {
        model.write("settled.winMultiple", mult);
        model.write("settled.celebrates", false);
        const p = mark([0, 0]);
        expect(shapes()).toEqual([]);
        expect(glowShapes()).toEqual([]);
        clock.advance(32);
        const midPlain = shapes().find(
          (s) => s.shape === "rectangle" && s.line !== undefined,
        );
        expect(midPlain?.opacity ?? 0).toBeGreaterThan(0);
        expect(midPlain?.opacity ?? 1).toBeLessThan(0.95);
        clock.advance(600);
        await p;
        // No dark sheet, no stamp, no glow, no additive running light.
        expect(
          shapes().every(
            (s) => s.shape === "rectangle" && s.line !== undefined,
          ),
        ).toBe(true);
        expect(glowShapes()).toEqual([]);

        // Jump (replay.apply) and reload (snap) still draw quiet plain box and stay still.
        running.replay?.apply("mark", { positions: [[0, 0]] });
        running.replay?.apply("hold", {});
        expect(
          shapes().every(
            (s) => s.shape === "rectangle" && s.line !== undefined,
          ),
        ).toBe(true);
        expect(glowShapes()).toEqual([]);
        running.snap();
        expect(
          shapes().every(
            (s) => s.shape === "rectangle" && s.line !== undefined,
          ),
        ).toBe(true);
        expect(glowShapes()).toEqual([]);
        const settledAfterSnap = shapes();
        clock.advance(300);
        expect(shapes()).toEqual(settledAfterSnap);

        // Soft leave fades out cleanly.
        await running.call("clear", { soft: true });
        clock.advance(350);
        const leavingOp = shapes()[0]?.opacity ?? 0;
        expect(leavingOp).toBeGreaterThan(0);
        expect(leavingOp).toBeLessThan(1);
        clock.advance(400);
        expect(shapes()).toEqual([]);
      }

      // Just above the bet (101/100): game's own gilded/corners box and glow return.
      model.write("settled.winMultiple", {
        numerator: "101",
        denominator: "100",
      });
      model.write("settled.celebrates", true);
      const above = mark([0, 0]);
      clock.advance(640);
      await above;
      expect(shapes().some((s) => s.shape === "stamp")).toBe(true);
      expect(glowShapes().length).toBeGreaterThan(0);
      await running.call("clear");
    }
  });

  it("keeps strength fixed during soft leaving when reducedMotion toggles mid-leave", async () => {
    const glowRef = { scene: "table", element: "reels" };
    // Case 1: leaving starts with reducedMotion=false (strength 1), then toggles true mid-leave.
    const a = open({
      kind: "gilded",
      strength: 1,
      time: 600,
      references: { cells, glow: glowRef, sound: chime },
      withEngineFields: true,
    });
    const glowElA = a.stage.system.element(glowRef);
    const glowA = () => {
      const [first] = a.stage.attached(glowElA);
      return first && "shapes" in first ? first.shapes : [];
    };
    a.model.write("settled.winMultiple", { numerator: "8", denominator: "1" });
    const mA = a.mark([0, 0]);
    a.clock.advance(640);
    await mA;
    await a.running.call("hold");
    await a.running.call("clear", { soft: true });
    a.clock.advance(320);
    const beforeToggleScale =
      a.shapes().find((s) => s.shape === "stamp")?.scaleX ?? 0;
    const beforeToggleGlow = glowA().length;
    expect(beforeToggleScale).toBeCloseTo(1, 5);
    expect(beforeToggleGlow).toBeGreaterThan(0);
    // Toggle reducedMotion on mid-leave: light and glow stay active (no jump to 0 light).
    a.stage.setReducedMotion(true);
    a.clock.advance(16);
    const afterToggleScale =
      a.shapes().find((s) => s.shape === "stamp")?.scaleX ?? 0;
    expect(afterToggleScale).toBeCloseTo(1, 5);
    expect(glowA().length).toBe(beforeToggleGlow);
    expect(
      a.shapes().some((s) => s.shape === "rectangle" && s.blend === "add"),
    ).toBe(true);

    // Case 2: leaving starts with reducedMotion=true (strength 0), then toggles false mid-leave.
    const b = open({
      kind: "gilded",
      strength: 1,
      time: 600,
      references: { cells, glow: glowRef, sound: chime },
      withEngineFields: true,
    });
    const glowElB = b.stage.system.element(glowRef);
    const glowB = () => {
      const [first] = b.stage.attached(glowElB);
      return first && "shapes" in first ? first.shapes : [];
    };
    b.stage.setReducedMotion(true);
    b.model.write("settled.winMultiple", { numerator: "8", denominator: "1" });
    const mB = b.mark([0, 0]);
    b.clock.advance(640);
    await mB;
    await b.running.call("hold");
    await b.running.call("clear", { soft: true });
    b.clock.advance(320);
    const beforeGlowB = glowB();
    expect(beforeGlowB).toHaveLength(1);
    // Toggle reducedMotion off mid-leave: box stays still at scale 1, glow keeps fading without pulsing, no running light.
    b.stage.setReducedMotion(false);
    b.clock.advance(16);
    const stampB = b.shapes().find((s) => s.shape === "stamp");
    expect(stampB?.shape === "stamp" ? stampB.scaleX : 0).toBe(1);
    expect(glowB()).toHaveLength(1);
    expect(glowB()[0]?.opacity ?? 1).toBeLessThan(beforeGlowB[0]?.opacity ?? 0);
    expect(
      b.shapes().some((s) => s.shape === "rectangle" && s.blend === "add"),
    ).toBe(false);
  });

  it("eases a second line in and dims the first softly with reducedMotion or strength 0 without jumping", async () => {
    for (const kind of ["gilded", "corners"] as const) {
      for (const mode of ["reducedMotion", "strength0"] as const) {
        const ctx = open({
          kind,
          strength: mode === "strength0" ? 0 : 1,
          time: 600,
          withEngineFields: true,
        });
        if (mode === "reducedMotion") ctx.stage.setReducedMotion(true);

        const cellOpacities = () => {
          const map = new Map<number, number>();
          for (const s of ctx.shapes()) {
            if (s.shape !== "stamp") continue;
            const key = Math.round(s.x);
            if (!map.has(key)) map.set(key, s.opacity ?? 1);
            expect(s.scaleX ?? 1).toBe(1);
          }
          return map;
        };

        void ctx.mark([0, 0]);
        let prev = cellOpacities();
        for (let t = 16; t <= 600; t += 16) {
          ctx.clock.advance(16);
          const cur = cellOpacities();
          for (const [k, op] of cur) {
            expect(Math.abs(op - (prev.get(k) ?? 0))).toBeLessThanOrEqual(0.1);
          }
          prev = cur;
        }
        await settle();

        void ctx.mark([1, 0]);
        for (let t = 16; t <= 600; t += 16) {
          ctx.clock.advance(16);
          const cur = cellOpacities();
          for (const k of new Set([...prev.keys(), ...cur.keys()])) {
            expect(
              Math.abs((cur.get(k) ?? 0) - (prev.get(k) ?? 0)),
              `${kind} ${mode} step ${t}`,
            ).toBeLessThanOrEqual(0.1);
          }
          prev = cur;
        }
      }
    }
  });

  it("updates dark sheet bounds on a layout turn even when the first cell position stays unchanged (A1)", async () => {
    const clock = createStandInClock();
    const stage = createStandInStage(clock.system, {
      table: {
        size: { x: -400, y: -250, width: 800, height: 500 },
        elements: {
          outlines: { x: 0, y: 0, width: 500, height: 300 },
          reels: { x: 0, y: 0, width: 500, height: 300 },
        },
        portrait: {
          size: { x: -300, y: -400, width: 600, height: 800 },
          elements: {
            outlines: { x: 0, y: 0, width: 500, height: 300 },
            reels: { x: 0, y: 0, width: 500, height: 300 },
          },
        },
        reels: {
          element: "reels",
          opening: { x: 0, y: 0, width: 500, height: 300 },
          columns: 5,
          rows: 3,
        },
      },
    });
    const audio = createStandInAudio(clock.system, {
      chime: { kind: "effect", loops: false, volume: 1 },
    });
    const model = createModel(engineFields);
    model.write("settled.winMultiple", { numerator: "8", denominator: "1" });
    model.write("settled.celebrates", true);
    const systems: Record<string, unknown> = {
      clock: clock.system,
      audio: audio.system,
      stage: stage.system,
    };
    const running = winHighlight.create({
      settings: {
        time: 600,
        maxTime: 1200,
        mediumLimit: 3,
        bigLimit: 8,
        strength: 1,
        kind: "gilded",
        color: "#ffe9b0",
      },
      references: { cells, sound: chime },
      model: model.reader,
      word: (k) => k,
      system: ({ descriptor: { name } }) => systems[name] as never,
    });
    const element = stage.system.element(cells);
    const shapes = (): readonly Shape[] => {
      const [first] = stage.attached(element);
      return first && "shapes" in first ? first.shapes : [];
    };

    const done = running.call("mark", { positions: [[0, 0]] });
    clock.advance(640);
    await done;
    await running.call("hold");
    const sheetBefore = shapes().find(
      (s) => s.shape === "rectangle" && s.fill === "#000000",
    );
    expect(sheetBefore).toMatchObject(element.scene);

    stage.turn(true);
    const sheetAfter = shapes().find(
      (s) => s.shape === "rectangle" && s.fill === "#000000",
    );
    expect(sheetAfter).toMatchObject(element.scene);
  });

  it("clips behind-symbol glow to the reel opening after arrival scaling (A3)", () => {
    const opening = { x: 0, y: 0, width: 500, height: 300 };
    const topLeftCell = { x: 0, y: 0, width: 100, height: 100 };
    const shape = glowShape(
      {
        kind: "gilded",
        color: "#ffe9b0",
        cell: topLeftCell,
        reel: 0,
        now: 128,
        startedAt: 0,
        winStart: 0,
        strength: 1,
        sizeFactor: 1,
        out: 1,
        lineDim: 1,
      },
      opening,
    );
    expect(shape).toBeDefined();
    expect(shape!.shape).toBe("stamp");
    expect(shape!.clip).toEqual(opening);
  });

  it("grows corners arms during arrival instead of starting at full length (B1)", () => {
    const cell = { x: 0, y: 0, width: 96, height: 97 };
    const early = boxShapes({
      kind: "corners",
      color: "#ffe9b0",
      cell,
      reel: 0,
      now: 100,
      startedAt: 0,
      winStart: 0,
      strength: 1,
      sizeFactor: 1,
      out: 1,
      lineDim: 1,
    }).filter(
      (s): s is Extract<Shape, { shape: "stamp" }> => s.shape === "stamp",
    );
    const settled = boxShapes({
      kind: "corners",
      color: "#ffe9b0",
      cell,
      reel: 0,
      now: 560,
      startedAt: 0,
      winStart: 0,
      strength: 1,
      sizeFactor: 1,
      out: 1,
      lineDim: 1,
    }).filter(
      (s): s is Extract<Shape, { shape: "stamp" }> => s.shape === "stamp",
    );

    expect(early).toHaveLength(4);
    expect(settled).toHaveLength(4);
    for (const s of early) {
      expect(s.reveal).toBeDefined();
      expect(s.reveal && "kind" in s.reveal ? s.reveal.kind : undefined).toBe(
        "corner",
      );
      if (s.reveal && "kind" in s.reveal && s.reveal.kind === "corner") {
        expect(s.reveal.arm).toBeLessThan(s.reveal.fullArm);
      }
    }
    for (const s of settled) {
      expect(s.reveal).toBeUndefined();
    }
  });

  it("shifts win movement origins by pause duration across a turn, outside event, and two pauses (A3)", () => {
    const clock = createStandInClock();
    const stage = createStandInStage(clock.system, {
      table: {
        size: { x: -400, y: -250, width: 800, height: 500 },
        elements: {
          outlines: { x: 0, y: 0, width: 500, height: 300 },
          reels: { x: 0, y: 0, width: 500, height: 300 },
        },
        portrait: {
          size: { x: -300, y: -400, width: 600, height: 800 },
          elements: {
            outlines: { x: 0, y: 0, width: 500, height: 300 },
            reels: { x: 0, y: 0, width: 500, height: 300 },
          },
        },
        reels: {
          element: "reels",
          opening: { x: 0, y: 0, width: 500, height: 300 },
          columns: 5,
          rows: 3,
        },
      },
    });
    const audio = createStandInAudio(clock.system, {
      chime: { kind: "effect", loops: false, volume: 1 },
    });
    const model = createModel(engineFields);
    model.write("settled.winMultiple", { numerator: "8", denominator: "1" });
    model.write("settled.celebrates", true);
    const walkListeners = new Set<() => void>();
    const stageWithWalk = {
      ...stage.system,
      onWalk(listener: () => void) {
        walkListeners.add(listener);
        return () => {
          walkListeners.delete(listener);
        };
      },
    };
    const emitWalk = () => {
      for (const listener of [...walkListeners]) listener();
    };
    const systems: Record<string, unknown> = {
      clock: clock.system,
      audio: audio.system,
      stage: stageWithWalk,
    };
    const running = winHighlight.create({
      settings: {
        time: 600,
        maxTime: 1200,
        mediumLimit: 3,
        bigLimit: 8,
        strength: 1,
        kind: "gilded",
        color: "#ffe9b0",
      },
      references: {
        cells,
        glow: { scene: "table", element: "reels" },
        sound: chime,
      },
      model: model.reader,
      word: (k) => k,
      system: ({ descriptor: { name } }) => systems[name] as never,
    });

    const cellsEl = stage.system.element(cells);
    const glowEl = stage.system.element({ scene: "table", element: "reels" });
    const currentLightOffset = () => {
      const [first] = stage.attached(cellsEl);
      const list = first && "shapes" in first ? first.shapes : [];
      const light = list.find(
        (s) => s.shape === "rectangle" && s.blend === "add" && s.dash,
      );
      return light?.dashOffset;
    };
    const currentGlowOpacity = () => {
      const [first] = stage.attached(glowEl);
      const list = first && "shapes" in first ? first.shapes : [];
      return list[0]?.opacity;
    };

    // Pause 1: replay + snap at t = 1000.
    clock.advance(1000);
    running.replay!.apply("mark", { positions: [[0, 0]] });
    running.replay!.apply("hold", {});
    running.snap();

    const paused1Offset = currentLightOffset();
    const paused1Glow = currentGlowOpacity();
    expect(paused1Offset).toBeDefined();
    expect(paused1Glow).toBeDefined();

    // Pause 624 ms (half a lap) with a layout turn and an outside-round model write in between.
    clock.advance(300);
    stage.turn(true);
    expect(currentLightOffset()).toBeCloseTo(paused1Offset!, 5);
    expect(currentGlowOpacity()).toBeCloseTo(paused1Glow!, 5);
    clock.advance(124);
    model.write("shown.bet", "200");
    expect(currentLightOffset()).toBeCloseTo(paused1Offset!, 5);
    clock.advance(200);

    // Resume walk: first frame after pause must equal the last frame in pause (no half-lap jump).
    emitWalk();
    expect(currentLightOffset()).toBeCloseTo(paused1Offset!, 5);
    expect(currentGlowOpacity()).toBeCloseTo(paused1Glow!, 5);

    // Let the win run live for 256 ms (16 frames) and confirm movement advances.
    clock.advance(256);
    const liveOffset = currentLightOffset()!;
    const liveGlow = currentGlowOpacity()!;
    expect(Math.abs(liveOffset - paused1Offset!)).toBeGreaterThan(20);

    // Pause 2 in the same win (remember + restore + snap), wait 400 ms with another turn, resume.
    const restore = running.replay!.remember();
    restore();
    running.snap();
    const paused2Offset = currentLightOffset()!;
    const paused2Glow = currentGlowOpacity()!;
    expect(paused2Offset).toBeCloseTo(liveOffset, 5);
    expect(paused2Glow).toBeCloseTo(liveGlow, 5);

    clock.advance(200);
    stage.turn(false);
    expect(currentLightOffset()).toBeCloseTo(paused2Offset, 5);
    clock.advance(200);

    emitWalk();
    expect(currentLightOffset()).toBeCloseTo(paused2Offset, 5);
    expect(currentGlowOpacity()).toBeCloseTo(paused2Glow, 5);

    // Confirm movement continues smoothly after pause 2.
    clock.advance(112);
    expect(Math.abs(currentLightOffset()! - paused2Offset)).toBeGreaterThan(10);

    // Also verify finite box arrival (startedAt) and sheet fade (sheetStart) shift seamlessly across a pause.
    void running.call("clear");
    clock.advance(100);
    const markDone = running.call("mark", {
      positions: [
        [0, 0],
        [1, 0],
      ],
    });
    clock.advance(160);
    const midRestore = running.replay!.remember();
    const midShapes = () => {
      const [first] = stage.attached(cellsEl);
      return first && "shapes" in first ? first.shapes : [];
    };
    const beforeSheet = midShapes().find(
      (s) => s.shape === "rectangle" && s.fill === "#000000",
    )?.opacity;
    const beforeReveal = midShapes().find(
      (s): s is Extract<Shape, { shape: "stamp" }> =>
        s.shape === "stamp" && s.reveal !== undefined,
    )?.reveal;
    expect(beforeSheet).toBeGreaterThan(0);
    expect(beforeSheet).toBeLessThan(0.46);
    expect(beforeReveal).toBeDefined();

    midRestore();
    running.snap();
    const pausedSheet = midShapes().find(
      (s) => s.shape === "rectangle" && s.fill === "#000000",
    )?.opacity;
    const pausedReveal = midShapes().find(
      (s): s is Extract<Shape, { shape: "stamp" }> =>
        s.shape === "stamp" && s.reveal !== undefined,
    )?.reveal;
    expect(pausedSheet).toBeCloseTo(beforeSheet!, 5);
    expect(pausedReveal).toEqual(beforeReveal);

    clock.advance(500);
    emitWalk();
    const resumedSheet = midShapes().find(
      (s) => s.shape === "rectangle" && s.fill === "#000000",
    )?.opacity;
    const resumedReveal = midShapes().find(
      (s): s is Extract<Shape, { shape: "stamp" }> =>
        s.shape === "stamp" && s.reveal !== undefined,
    )?.reveal;
    expect(resumedSheet).toBeCloseTo(pausedSheet!, 5);
    expect(resumedReveal).toEqual(pausedReveal);
    void markDone;
  });

  it("finishes five quiet lines within one 60 Hz frame of 1,200 ms while keeping celebrated timing", async () => {
    const make60HzClock = () => {
      let now = 0;
      const frame = 1000 / 60;
      const listeners = new Set<(at: number) => void>();
      return {
        system: {
          now: () => now,
          after: (ms: number, run: () => void) => {
            const target = now + ms;
            const cb = (at: number) => {
              if (at >= target) {
                listeners.delete(cb);
                run();
              }
            };
            listeners.add(cb);
            return () => void listeners.delete(cb);
          },
          eachFrame: (run: (at: number) => void) => {
            listeners.add(run);
            return () => void listeners.delete(run);
          },
        },
        stepFrame: () => {
          now += frame;
          for (const cb of [...listeners]) cb(now);
        },
      };
    };

    const runFiveLines = async (celebrate: boolean) => {
      const clock = make60HzClock();
      const stage = createStandInStage(clock.system, {
        table: {
          size: { x: -400, y: -250, width: 800, height: 500 },
          elements: {
            outlines: { x: 0, y: 0, width: 500, height: 300 },
            reels: { x: 0, y: 0, width: 500, height: 300 },
          },
          reels: {
            element: "reels",
            opening: { x: 0, y: 0, width: 500, height: 300 },
            columns: 5,
            rows: 3,
          },
        },
      });
      const audio = createStandInAudio(clock.system, {
        chime: { kind: "effect", loops: false, volume: 1 },
      });
      const model = createModel(engineFields);
      model.write("settled.winMultiple", {
        numerator: celebrate ? "2" : "1",
        denominator: "1",
      });
      model.write("settled.celebrates", celebrate);
      model.write("round.events", [
        {
          payload: {
            kind: "win-rules-evaluated",
            candidates: Array.from({ length: 5 }, (_, i) => ({
              disposition: "accepted",
              positions: [[i, 0]],
            })),
          },
        },
      ]);
      model.write("round.cursor", 0);
      const systems: Record<string, unknown> = {
        clock: clock.system,
        audio: audio.system,
        stage: stage.system,
      };
      const running = winHighlight.create({
        settings: {
          time: 600,
          maxTime: 1200,
          mediumLimit: 3,
          bigLimit: 8,
          strength: 1,
          kind: "gilded",
          color: "#ffe9b0",
        },
        references: { cells, sound: chime },
        model: model.reader,
        word: (k) => k,
        system: ({ descriptor: { name } }) => systems[name] as never,
      });

      let finishedAt: number | undefined;
      const done = (async () => {
        for (let i = 0; i < 5; i++) {
          await running.call("mark", { positions: [[i, 0]] });
        }
        finishedAt = clock.system.now();
      })();
      for (let f = 0; f < 100 && finishedAt === undefined; f++) {
        clock.stepFrame();
        for (let m = 0; m < 10; m++) await Promise.resolve();
      }
      await done;
      return finishedAt!;
    };

    const quietMs = await runFiveLines(false);
    const celebratedMs = await runFiveLines(true);
    expect(quietMs).toBeGreaterThanOrEqual(1200);
    expect(quietMs).toBeLessThanOrEqual(1200 + 1000 / 60 + 0.01);
    expect(celebratedMs).toBeGreaterThan(1240);
  });

  it("draws no dark sheet when settled.celebrates is false even if mediumLimit is below 1", async () => {
    const { model, running, clock, shapes } = open({
      time: 600,
      maxTime: 1200,
      mediumLimit: 0.5,
      bigLimit: 8,
      kind: "gilded",
    });
    model.write("settled.winMultiple", { numerator: "1", denominator: "1" });
    model.write("settled.celebrates", false);
    const done = running.call("mark", { positions: [[0, 0]] });
    clock.advance(608);
    await done;
    expect(
      shapes().some((s) => s.shape === "rectangle" && s.fill === "#000000"),
    ).toBe(false);
  });

  it("defaults box color to #ffc64a and preserves a game-specified color", async () => {
    expect(json.settings.color.default).toBe("#ffc64a");
    expect(defaultBoxColor).toBe("#ffc64a");

    const {
      model: defModel,
      running: defRun,
      clock: defClock,
      shapes: defShapes,
    } = open({
      time: 600,
      kind: "gilded",
    });
    defModel.write("settled.winMultiple", { numerator: "2", denominator: "1" });
    defModel.write("settled.celebrates", true);
    const defDone = defRun.call("mark", { positions: [[0, 0]] });
    defClock.advance(200);
    expect(JSON.stringify(defShapes())).toContain("#ffc64a");
    defClock.advance(500);
    await defDone;

    const {
      model: customModel,
      running: customRun,
      clock: customClock,
      shapes: customShapes,
    } = open({
      time: 600,
      kind: "gilded",
      color: "#44cc88",
    });
    customModel.write("settled.winMultiple", {
      numerator: "2",
      denominator: "1",
    });
    customModel.write("settled.celebrates", true);
    const customDone = customRun.call("mark", { positions: [[0, 0]] });
    customClock.advance(200);
    expect(JSON.stringify(customShapes())).toContain("#44cc88");
    expect(JSON.stringify(customShapes())).not.toContain("#ffc64a");
    customClock.advance(500);
    await customDone;
  });

  describe("box containment inside cell", () => {
    const testCells = [
      { label: "60px strip", x: 120, y: 60, width: 60, height: 60 },
      { label: "96px ref", x: 96, y: 97, width: 96, height: 97 },
      { label: "140px strip", x: 140, y: 140, width: 140, height: 140 },
      { label: "wider cell", x: 140, y: 80, width: 140, height: 80 },
      { label: "higher cell", x: 80, y: 140, width: 80, height: 140 },
    ] as const;

    const assertShapeInside = (
      shape: Shape,
      cell: {
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
      },
      context: string,
    ) => {
      const minX = cell.x + cell.width * 0.01 - 1e-4;
      const maxX = cell.x + cell.width * 0.99 + 1e-4;
      const minY = cell.y + cell.height * 0.01 - 1e-4;
      const maxY = cell.y + cell.height * 0.99 + 1e-4;

      if (shape.shape === "stamp") {
        const sx = shape.scaleX ?? 1;
        const sy = shape.scaleY ?? 1;
        expect(sx, `${context}: stamp scaleX <= 1`).toBeLessThanOrEqual(
          1 + 1e-6,
        );
        expect(sy, `${context}: stamp scaleY <= 1`).toBeLessThanOrEqual(
          1 + 1e-6,
        );
        const texW = Math.ceil(shape.bounds.width * 2) / 2;
        const texH = Math.ceil(shape.bounds.height * 2) / 2;
        expect(
          shape.x + shape.bounds.x * sx,
          `${context}: stamp left`,
        ).toBeGreaterThanOrEqual(minX);
        expect(
          shape.x + (shape.bounds.x + texW) * sx,
          `${context}: stamp right`,
        ).toBeLessThanOrEqual(maxX);
        expect(
          shape.y + shape.bounds.y * sy,
          `${context}: stamp top`,
        ).toBeGreaterThanOrEqual(minY);
        expect(
          shape.y + (shape.bounds.y + texH) * sy,
          `${context}: stamp bottom`,
        ).toBeLessThanOrEqual(maxY);

        for (const child of shape.shapes) {
          const halfLw =
            child.line !== undefined ? (child.lineWidth ?? 1) * 0.5 : 0;
          if (child.shape === "rectangle" || child.shape === "corners") {
            expect(
              shape.x + (child.x - halfLw) * sx,
              `${context}: child ${child.shape} left`,
            ).toBeGreaterThanOrEqual(minX);
            expect(
              shape.x + (child.x + child.width + halfLw) * sx,
              `${context}: child ${child.shape} right`,
            ).toBeLessThanOrEqual(maxX);
            expect(
              shape.y + (child.y - halfLw) * sy,
              `${context}: child ${child.shape} top`,
            ).toBeGreaterThanOrEqual(minY);
            expect(
              shape.y + (child.y + child.height + halfLw) * sy,
              `${context}: child ${child.shape} bottom`,
            ).toBeLessThanOrEqual(maxY);
          } else if (child.shape === "ellipse") {
            expect(
              shape.x + child.x * sx,
              `${context}: child ellipse left`,
            ).toBeGreaterThanOrEqual(minX);
            expect(
              shape.x + (child.x + child.width) * sx,
              `${context}: child ellipse right`,
            ).toBeLessThanOrEqual(maxX);
            expect(
              shape.y + child.y * sy,
              `${context}: child ellipse top`,
            ).toBeGreaterThanOrEqual(minY);
            expect(
              shape.y + (child.y + child.height) * sy,
              `${context}: child ellipse bottom`,
            ).toBeLessThanOrEqual(maxY);
          }
        }
        if (shape.reveal && shape.reveal.kind !== "corner") {
          const outset = Math.max(0, -shape.bounds.x - shape.reveal.width / 2);
          expect(
            shape.x - (shape.reveal.width / 2 + outset) * sx,
            `${context}: reveal left`,
          ).toBeGreaterThanOrEqual(minX);
          expect(
            shape.x + (shape.reveal.width / 2 + outset) * sx,
            `${context}: reveal right`,
          ).toBeLessThanOrEqual(maxX);
          expect(
            shape.y - (shape.reveal.height / 2 + outset) * sy,
            `${context}: reveal top`,
          ).toBeGreaterThanOrEqual(minY);
          expect(
            shape.y + (shape.reveal.height / 2 + outset) * sy,
            `${context}: reveal bottom`,
          ).toBeLessThanOrEqual(maxY);
        }
        return;
      }

      if (shape.shape === "rectangle") {
        if (shape.blend === "add" && shape.dash && shape.shadow) {
          const lw = shape.lineWidth ?? 1;
          const halfStrip = Math.max(0.5, lw * 0.5 + shape.shadow.blur * 1.25);
          if (shape.clip) {
            expect(
              shape.clip.x,
              `${context}: running light clip left`,
            ).toBeGreaterThanOrEqual(minX);
            expect(
              shape.clip.x + shape.clip.width,
              `${context}: running light clip right`,
            ).toBeLessThanOrEqual(maxX);
            expect(
              shape.clip.y,
              `${context}: running light clip top`,
            ).toBeGreaterThanOrEqual(minY);
            expect(
              shape.clip.y + shape.clip.height,
              `${context}: running light clip bottom`,
            ).toBeLessThanOrEqual(maxY);
          } else {
            expect(
              shape.x - halfStrip,
              `${context}: running light outer left`,
            ).toBeGreaterThanOrEqual(minX);
            expect(
              shape.x + shape.width + halfStrip,
              `${context}: running light outer right`,
            ).toBeLessThanOrEqual(maxX);
            expect(
              shape.y - halfStrip,
              `${context}: running light outer top`,
            ).toBeGreaterThanOrEqual(minY);
            expect(
              shape.y + shape.height + halfStrip,
              `${context}: running light outer bottom`,
            ).toBeLessThanOrEqual(maxY);
          }
          expect(
            shape.x - lw * 0.5,
            `${context}: running light core left`,
          ).toBeGreaterThanOrEqual(minX);
          expect(
            shape.x + shape.width + lw * 0.5,
            `${context}: running light core right`,
          ).toBeLessThanOrEqual(maxX);
          expect(
            shape.y - lw * 0.5,
            `${context}: running light core top`,
          ).toBeGreaterThanOrEqual(minY);
          expect(
            shape.y + shape.height + lw * 0.5,
            `${context}: running light core bottom`,
          ).toBeLessThanOrEqual(maxY);
          return;
        }
        const halfLw =
          shape.line !== undefined ? (shape.lineWidth ?? 1) * 0.5 : 0;
        expect(
          shape.x - halfLw,
          `${context}: rect left`,
        ).toBeGreaterThanOrEqual(minX);
        expect(
          shape.x + shape.width + halfLw,
          `${context}: rect right`,
        ).toBeLessThanOrEqual(maxX);
        expect(shape.y - halfLw, `${context}: rect top`).toBeGreaterThanOrEqual(
          minY,
        );
        expect(
          shape.y + shape.height + halfLw,
          `${context}: rect bottom`,
        ).toBeLessThanOrEqual(maxY);
      }
    };

    for (const kind of ["plain", "gilded", "corners"] as const) {
      it(`${kind} stays inside its cell with >= 1% free on every side at every 16 ms step of arrival, pulse, light, and leaving`, () => {
        for (const cell of testCells) {
          // Arrival (0..560 ms) and settled pulse / running light / sheen (560..2160 ms).
          for (let t = 16; t <= boxRules.arrivalMs + 1600; t += 16) {
            const shapes = boxShapes({
              kind,
              color: defaultBoxColor,
              cell,
              reel: 0,
              now: t,
              startedAt: 0,
              winStart: 0,
              strength: 1,
              sizeFactor: 1,
              out: 1,
              lineDim: 1,
            });
            for (const s of shapes) {
              assertShapeInside(s, cell, `${kind} ${cell.label} t=${t}`);
            }
          }
          // Leaving (700 ms).
          for (let t = 0; t < boxRules.leaveMs; t += 16) {
            const u = t / boxRules.leaveMs;
            const out = 1 - u * u * (3 - 2 * u);
            const shapes = boxShapes({
              kind,
              color: defaultBoxColor,
              cell,
              reel: 0,
              now: boxRules.arrivalMs + t,
              startedAt: 0,
              winStart: 0,
              strength: 1,
              sizeFactor: 1,
              out,
              lineDim: 1,
            });
            for (const s of shapes) {
              assertShapeInside(s, cell, `${kind} ${cell.label} leave=${t}`);
            }
          }
        }
      });
    }
  });

  describe("soft clear shortening on early spin", () => {
    it.each([100, 350, 550])(
      "shortens an active soft leave at %i ms so sheet, boxes, and glow fade within 300 ms with <= 1/6 step per 16 ms",
      async (startAtMs) => {
        const glowRef = { scene: "table", element: "reels" };
        const { model, running, clock, stage, shapes } = open({
          time: 600,
          maxTime: 1200,
          mediumLimit: 3,
          bigLimit: 8,
          kind: "gilded",
          references: { cells, glow: glowRef, sound: chime },
        });
        const glowEl = stage.system.element(glowRef);
        const glowShapes = () => {
          const [first] = stage.attached(glowEl);
          return first && "shapes" in first ? first.shapes : [];
        };
        model.write("settled.winMultiple", {
          numerator: "8",
          denominator: "1",
        });
        model.write("settled.celebrates", true);

        const done = running.call("mark", { positions: [[0, 0]] });
        clock.advance(608);
        await done;
        await running.call("hold");
        clock.advance(16);

        const readLevels = () => {
          const list = shapes();
          const sheet =
            list.find((s) => s.shape === "rectangle" && s.fill === "#000000")
              ?.opacity ?? 0;
          const box = list.find((s) => s.shape === "stamp")?.opacity ?? 0;
          const glow = glowShapes()[0]?.opacity ?? 0;
          return { sheet, box, glow };
        };

        const full = readLevels();
        // Round completes: normal 700 ms soft leave starts.
        await running.call("clear", { soft: true });
        for (let t = 0; t < startAtMs; t += 16) clock.advance(16);

        const before = readLevels();
        expect(before.sheet).toBeGreaterThan(0);
        expect(before.box).toBeGreaterThan(0);
        expect(before.glow).toBeGreaterThan(0);

        // Early spin shortens the leave to at most 300 ms without jumping.
        await running.call("clear", { soft: true, maxMs: 300 });
        const rightAfter = readLevels();
        expect(rightAfter.sheet).toBeCloseTo(before.sheet, 5);
        expect(rightAfter.box).toBeCloseTo(before.box, 5);
        expect(rightAfter.glow).toBeCloseTo(before.glow, 5);

        let prev = rightAfter;
        const maxElapsed = Math.min(300, boxRules.leaveMs - startAtMs) + 32;
        for (let t = 16; t <= maxElapsed; t += 16) {
          clock.advance(16);
          const now = readLevels();
          expect(now.sheet).toBeLessThanOrEqual(prev.sheet + 1e-6);
          expect(now.box).toBeLessThanOrEqual(prev.box + 1e-6);
          expect(now.glow).toBeLessThanOrEqual(prev.glow + 1e-6);
          expect(prev.sheet - now.sheet).toBeLessThanOrEqual(
            full.sheet / 6 + 1e-4,
          );
          expect(prev.box - now.box).toBeLessThanOrEqual(full.box / 6 + 1e-4);
          expect(prev.glow - now.glow).toBeLessThanOrEqual(
            full.glow / 6 + 1e-4,
          );
          prev = now;
        }
        expect(prev).toEqual({ sheet: 0, box: 0, glow: 0 });
        expect(shapes()).toEqual([]);
        expect(glowShapes()).toEqual([]);
      },
    );

    it("hard clear and snap still end a leaving win in one frame", async () => {
      const { model, running, clock, shapes } = open({
        time: 600,
        kind: "gilded",
      });
      model.write("settled.winMultiple", { numerator: "8", denominator: "1" });
      model.write("settled.celebrates", true);
      const done = running.call("mark", { positions: [[0, 0]] });
      clock.advance(608);
      await done;
      await running.call("clear", { soft: true });
      clock.advance(100);
      expect(shapes().length).toBeGreaterThan(0);

      await running.call("clear");
      expect(shapes()).toEqual([]);

      const done2 = running.call("mark", { positions: [[0, 0]] });
      clock.advance(608);
      await done2;
      await running.call("clear", { soft: true });
      clock.advance(100);
      expect(shapes().length).toBeGreaterThan(0);
      running.snap();
      expect(shapes()).toEqual([]);
    });
  });

  describe("symbols win style", () => {
    const rootRef = { scene: "table", element: "reels" };

    it("dims to 0.56 in 320 ms for all celebrated sizes, scales non-winners to 0.95, staggers winners by 85 ms over 260 ms, and draws no boxes", async () => {
      const { model, running, clock, stage, shapes } = open({
        time: 600,
        maxTime: 1200,
        mediumLimit: 3,
        bigLimit: 8,
        strength: 1,
        style: "symbols",
        kind: "gilded",
        references: { root: rootRef, cells, glow: rootRef, sound: chime },
      });
      const readSymbolWin = () =>
        stage.snapshot().scenes["table"]?.elements["reels"]?.symbolWin;
      const glowShapes = () => {
        const [first] = stage.attached(stage.system.element(rootRef));
        return first && "shapes" in first ? first.shapes : [];
      };

      // Even a small win (2x bet, below mediumLimit=3) gets the full 0.56 dark sheet in symbols style.
      model.write("settled.winMultiple", { numerator: "2", denominator: "1" });
      model.write("settled.celebrates", true);

      const done = running.call("mark", {
        positions: [
          [0, 0],
          [1, 0],
          [2, 0],
        ],
      });
      // Immediately at t=0: no boxes, no reel-board glow.
      expect(shapes()).toEqual([]);
      expect(glowShapes()).toEqual([]);

      // At 80 ms: cell 0 is lighting up, cell 1 has not started (starts at 85 ms), cell 2 has not started (170 ms).
      clock.advance(80);
      const at80 = readSymbolWin();
      expect(at80).toBeDefined();
      expect(at80!.sheetOpacity).toBeGreaterThan(0);
      expect(at80!.sheetOpacity).toBeLessThan(0.56);
      expect(at80!.nonWinnerScale).toBeLessThan(1);
      expect(at80!.nonWinnerScale).toBeGreaterThan(0.95);
      expect(at80!.winners[0]!.glowOpacity).toBeGreaterThan(0);
      expect(at80!.winners[1]!.glowOpacity).toBe(0);
      expect(at80!.winners[2]!.glowOpacity).toBe(0);

      // At 160 ms: cell 0 brighter, cell 1 lighting up, cell 2 still 0.
      clock.advance(80);
      const at160 = readSymbolWin()!;
      expect(at160.winners[1]!.glowOpacity).toBeGreaterThan(0);
      expect(at160.winners[2]!.glowOpacity).toBe(0);

      // At 320 ms: dark sheet reaches 0.56 and non-winners reach 0.95.
      clock.advance(160);
      const at320 = readSymbolWin()!;
      expect(at320.sheetOpacity).toBeCloseTo(0.56, 4);
      expect(at320.nonWinnerScale).toBeCloseTo(0.95, 4);
      expect(at320.winners[0]!.brightness).toBeCloseTo(1, 4);
      expect(at320.winners[2]!.glowOpacity).toBeGreaterThan(0);

      // By 448 ms (> 170 + 260 = 430 ms): all three winners are fully lit.
      clock.advance(128);
      const at448 = readSymbolWin()!;
      expect(at448.winners.every((w) => w.brightness >= 0.999)).toBe(true);
      expect(shapes()).toEqual([]);
      expect(glowShapes()).toEqual([]);

      clock.advance(200);
      await done;
      await running.call("hold");
      expect(readSymbolWin()!.sheetOpacity).toBeCloseTo(0.56, 4);
    });

    it("keeps all winning cells above the sheet in multi-line wins with earlier lines dimmed softly", async () => {
      const { model, running, clock, stage } = open({
        time: 600,
        maxTime: 1200,
        style: "symbols",
        references: { root: rootRef, cells, sound: chime },
      });
      const readSymbolWin = () =>
        stage.snapshot().scenes["table"]?.elements["reels"]?.symbolWin;
      model.write("settled.winMultiple", { numerator: "4", denominator: "1" });
      model.write("settled.celebrates", true);

      const m1 = running.call("mark", {
        positions: [
          [0, 0],
          [1, 0],
          [2, 0],
        ],
      });
      clock.advance(608);
      await m1;

      const m2 = running.call("mark", {
        positions: [
          [0, 1],
          [1, 1],
          [2, 1],
        ],
      });
      // Advance 400 ms so line 2 is lit and line 1 has dimmed softly.
      clock.advance(400);
      const mid = readSymbolWin()!;
      expect(mid.winners).toHaveLength(6);
      const line1 = mid.winners.filter((w) => w.row === 0);
      const line2 = mid.winners.filter((w) => w.row === 1);
      // Earlier line stays above the dark sheet (brighter than 1 - 0.56 = 0.44) but dimmed below line 2.
      for (const w of line1) {
        expect(w.brightness).toBeGreaterThan(0.65);
        expect(w.brightness).toBeLessThan(0.85);
      }
      for (const w of line2) {
        expect(w.brightness).toBeGreaterThan(0.95);
      }
      clock.advance(256);
      await m2;

      await running.call("hold");
      clock.advance(200);
      const held = readSymbolWin()!;
      expect(held.winners).toHaveLength(6);
      expect(held.winners.every((w) => w.brightness >= 0.999)).toBe(true);
    });

    it("keeps sheet and steady glow without pulse or size change at strength 0 and reducedMotion", async () => {
      for (const mode of ["strength0", "reducedMotion"] as const) {
        const { model, running, clock, stage } = open({
          time: 600,
          strength: mode === "strength0" ? 0 : 1,
          style: "symbols",
          references: { root: rootRef, cells, sound: chime },
        });
        if (mode === "reducedMotion") stage.setReducedMotion(true);
        const readSymbolWin = () =>
          stage.snapshot().scenes["table"]?.elements["reels"]?.symbolWin;
        model.write("settled.winMultiple", {
          numerator: "8",
          denominator: "1",
        });
        model.write("settled.celebrates", true);

        const done = running.call("mark", { positions: [[0, 0]] });
        clock.advance(608);
        await done;
        await running.call("hold");
        clock.advance(200);
        const steady1 = readSymbolWin()!;
        expect(steady1.sheetOpacity).toBeCloseTo(0.56, 4);
        expect(steady1.nonWinnerScale).toBe(1);
        expect(steady1.winners[0]!.scale).toBeUndefined();
        expect(steady1.winners[0]!.glowOpacity).toBeGreaterThan(0.8);

        // Glow stays completely steady (no pulse) and clock has no idle animation timers left.
        clock.advance(300);
        const steady2 = readSymbolWin()!;
        expect(steady2.winners[0]!.glowOpacity).toBeCloseTo(
          steady1.winners[0]!.glowOpacity,
          6,
        );
        expect(clock.waiting()).toBe(0);
      }
    });

    it("uses only plain boxes (no sheet, glow, or scale) for quiet <= bet returns and clears on loss", async () => {
      const { model, running, clock, stage, shapes } = open({
        time: 600,
        style: "symbols",
        references: { root: rootRef, cells, sound: chime },
      });
      const readSymbolWin = () =>
        stage.snapshot().scenes["table"]?.elements["reels"]?.symbolWin;

      // Quiet return (<= bet): settled.celebrates === false
      model.write("settled.winMultiple", { numerator: "1", denominator: "1" });
      model.write("settled.celebrates", false);
      const done = running.call("mark", { positions: [[0, 0]] });
      clock.advance(200);
      expect(readSymbolWin()).toBeUndefined();
      expect(shapes()).toHaveLength(1);
      expect(shapes()[0]!.shape).toBe("rectangle");
      clock.advance(500);
      await done;

      // Loss (0): nothing at all.
      model.write("settled.winMultiple", { numerator: "0", denominator: "1" });
      await running.call("mark", { positions: [[0, 0]] });
      expect(readSymbolWin()).toBeUndefined();
      expect(shapes()).toEqual([]);
    });

    it("shortens soft leave within 300 ms with trackRoll enabled for early spin and clears on snap", async () => {
      const { model, running, clock, stage } = open({
        time: 600,
        style: "symbols",
        references: { root: rootRef, cells, sound: chime },
      });
      const readSymbolWin = () =>
        stage.snapshot().scenes["table"]?.elements["reels"]?.symbolWin;
      model.write("settled.winMultiple", { numerator: "8", denominator: "1" });
      model.write("settled.celebrates", true);

      const done = running.call("mark", {
        positions: [
          [0, 0],
          [1, 0],
          [2, 0],
        ],
      });
      clock.advance(608);
      await done;
      await running.call("hold");
      await running.call("clear", { soft: true });
      clock.advance(96);

      const before = readSymbolWin()!;
      expect(before.trackRoll).toBe(true);
      expect(before.sheetOpacity).toBeGreaterThan(0.4);

      await running.call("clear", { soft: true, maxMs: 300 });
      let prevSheet = readSymbolWin()!.sheetOpacity;
      expect(prevSheet).toBeCloseTo(before.sheetOpacity, 5);
      for (let t = 16; t <= 320; t += 16) {
        clock.advance(16);
        const cur = readSymbolWin()?.sheetOpacity ?? 0;
        expect(cur).toBeLessThanOrEqual(prevSheet + 1e-6);
        expect(prevSheet - cur).toBeLessThanOrEqual(0.56 / 6 + 1e-4);
        prevSheet = cur;
      }
      expect(readSymbolWin()).toBeUndefined();

      // Snap mid-mark clears symbols win in one step.
      void running.call("mark", { positions: [[0, 0]] });
      clock.advance(320);
      expect(readSymbolWin()).toBeDefined();
      running.snap();
      expect(readSymbolWin()).toBeUndefined();
    });

    it("prepares symbol glows on startup only for symbols style, never for boxes", () => {
      const boxesRun = open({
        time: 600,
        style: "boxes",
        references: { root: rootRef, cells, sound: chime },
      });
      expect(
        boxesRun.stage.snapshot().scenes["table"]?.elements["reels"]
          ?.symbolGlowsPrepared,
      ).toBeUndefined();

      const symbolsRun = open({
        time: 600,
        style: "symbols",
        references: { root: rootRef, cells, sound: chime },
      });
      expect(
        symbolsRun.stage.snapshot().scenes["table"]?.elements["reels"]
          ?.symbolGlowsPrepared,
      ).toBe(true);
    });
  });
});

describe("symbols win style with dim", () => {
  const rootRef = { scene: "table", element: "reels" };
  const lines: [number, number][][] = [
    [
      [0, 0],
      [1, 0],
    ],
    [
      [0, 1],
      [1, 2],
    ],
  ];

  function dimmed(more: Parameters<typeof open>[0] = {}) {
    const game = open({
      time: 600,
      style: "symbols",
      dim: 0.5,
      grow: 0.1,
      easeMs: 200,
      references: { root: rootRef, cells, sound: chime },
      ...more,
    });
    game.model.write("round.events", [
      {
        payload: {
          kind: "win-rules-evaluated",
          candidates: lines.map((positions) => ({
            disposition: "accepted",
            positions,
          })),
        },
      },
    ]);
    const state = () =>
      game.stage.snapshot().scenes["table"]?.elements["reels"]?.symbolWin;
    const winner = (reel: number, row: number) =>
      state()!.winners.find((one) => one.reel === reel && one.row === row)!;
    return { ...game, state, winner };
  }

  it("dims each losing symbol in the ease time, without a sheet, and never darkens a winner of the line", async () => {
    const { clock, state, winner, mark } = dimmed();
    const done = mark(...lines[0]!);
    clock.advance(16);
    expect(winner(1, 0).brightness).toBe(1);

    clock.advance(84);
    expect(state()!.sheetOpacity).toBe(0);
    // Halfway, to the nearest frame.
    expect(state()!.othersBrightness).toBeCloseTo(0.75, 1);
    expect(winner(1, 0).brightness).toBe(1);

    clock.advance(132);
    expect(state()!.othersBrightness).toBeCloseTo(0.5, 4);
    expect(state()!.nonWinnerScale).toBeCloseTo(0.95, 4);

    clock.advance(200);
    expect(winner(0, 0).brightness).toBe(1);
    expect(winner(0, 0).scale).toBeGreaterThanOrEqual(1.1);
    expect(winner(0, 0).scale).toBeLessThanOrEqual(1.1 * 1.02);
    // A winner of a line that is still to come is barely dimmed and not enlarged.
    expect(winner(0, 1).brightness).toBeCloseTo(1 - 0.5 * 0.45, 4);
    expect(winner(0, 1).scale).toBeUndefined();
    clock.advance(300);
    await done;
  });

  it("enlarges only the shown line, and all of them when the lines are held", async () => {
    const { clock, winner, mark, running } = dimmed();
    const first = mark(...lines[0]!);
    clock.advance(700);
    await first;
    const second = mark(...lines[1]!);
    clock.advance(400);
    expect(winner(0, 0).brightness).toBeCloseTo(1 - 0.5 * 0.45, 4);
    expect(winner(0, 0).scale).toBeUndefined();
    expect(winner(0, 1).brightness).toBe(1);
    expect(winner(0, 1).scale).toBeGreaterThanOrEqual(1.1);
    clock.advance(300);
    await second;

    await running.call("hold");
    clock.advance(400);
    for (const [reel, row] of lines.flat()) {
      expect(winner(reel, row).brightness).toBe(1);
      expect(winner(reel, row).scale).toBeGreaterThanOrEqual(1.1);
    }
  });

  it("brings a later line back to full brightness together and softly, then grows it one after the other", async () => {
    const { clock, winner, mark } = dimmed();
    const first = mark(...lines[0]!);
    clock.advance(700);
    await first;
    const waiting = 1 - 0.5 * 0.45;
    const second = mark(...lines[1]!);
    clock.advance(48);
    const [one, other] = lines[1]!.map(([reel, row]) => winner(reel, row));
    expect(one!.brightness).toBeGreaterThan(waiting);
    expect(one!.brightness).toBeLessThan(1);
    expect(other!.brightness).toBe(one!.brightness);
    // The second cell waits for its own growth, and is not darkened for that.
    expect(one!.scale).toBeGreaterThan(1);
    expect(other!.scale).toBeUndefined();
    clock.advance(200);
    for (const [reel, row] of lines[1]!) {
      expect(winner(reel, row).brightness).toBe(1);
      expect(winner(reel, row).scale).toBeGreaterThan(1);
    }
    clock.advance(500);
    await second;
  });

  it.each(["less movement asked for", "a strength of 0"])(
    "dims and holds the glow steady, and moves nothing, with %s",
    async (how) => {
      const { clock, stage, state, winner, mark, running } = dimmed(
        how === "a strength of 0" ? { strength: 0 } : {},
      );
      if (how !== "a strength of 0") stage.setReducedMotion(true);
      const done = mark(...lines[0]!);
      clock.advance(700);
      await done;
      await running.call("hold");
      clock.advance(400);
      expect(state()!.othersBrightness).toBeCloseTo(0.5, 4);
      expect(state()!.nonWinnerScale).toBe(1);
      for (const [reel, row] of lines[0]!) {
        expect(winner(reel, row).brightness).toBe(1);
        expect(winner(reel, row).scale ?? 1).toBe(1);
      }
      const held = state();
      clock.advance(432);
      expect(state()).toEqual(held);
    },
  );

  it.each([
    ["coming", 48],
    ["holding", 700],
    ["leaving", 848],
  ])("is gone after a snap while it is %s", async (phase, at) => {
    const { clock, state, mark, running } = dimmed();
    void mark(...lines[0]!);
    clock.advance(Math.min(at, 700));
    if (phase === "leaving") {
      await running.call("clear", { soft: true });
      clock.advance(at - 700);
    }
    expect(state()!.othersBrightness).toBeLessThan(1);
    running.snap();
    expect(state()).toBeUndefined();
  });

  it.each([100, 350])(
    "fades within 300 ms, by small steps, when the next spin starts %i ms after the win",
    async (after) => {
      const { clock, state, mark, running } = dimmed();
      const done = mark(...lines[0]!);
      clock.advance(700);
      await done;
      await running.call("clear", { soft: true });
      clock.advance(after);
      await running.call("clear", { soft: true, maxMs: 300 });
      const read = () => ({
        dimmed: 1 - (state()?.othersBrightness ?? 1),
        grown: (state()?.winners[0]?.scale ?? 1) - 1,
      });
      const from = read();
      let before = from;
      for (let t = 0; t < 320; t += 16) {
        clock.advance(16);
        const now = read();
        for (const name of ["dimmed", "grown"] as const) {
          expect(Math.abs(before[name] - now[name])).toBeLessThanOrEqual(
            from[name] / 5 + 1e-9,
          );
        }
        before = now;
      }
      expect(state()).toBeUndefined();
    },
  );

  it("only dims, without growth or a step back, at a strength of 0", async () => {
    const { clock, state, winner, mark } = dimmed({ strength: 0 });
    const done = mark(...lines[0]!);
    clock.advance(400);
    expect(state()!.othersBrightness).toBeCloseTo(0.5, 4);
    expect(state()!.nonWinnerScale).toBe(1);
    expect(winner(0, 0).scale).toBeUndefined();
    clock.advance(300);
    await done;
  });

  it("brings the brightness back as it leaves, and marks nothing in a quiet round", async () => {
    const { clock, state, mark, running, model } = dimmed();
    const done = mark(...lines[0]!);
    clock.advance(700);
    await done;
    await running.call("clear", { soft: true });
    clock.advance(350);
    expect(state()!.othersBrightness).toBeGreaterThan(0.5);
    expect(state()!.othersBrightness).toBeLessThan(1);
    clock.advance(400);
    expect(state()).toBeUndefined();

    model.write("settled.celebrates", false);
    void mark(...lines[0]!);
    // Through the whole time in which a win would come and hold.
    for (let at = 0; at <= 4000; at += 50) {
      expect(state(), `${String(at)} ms`).toBeUndefined();
      clock.advance(50);
    }
  });

  it("refuses a dim outside its limits or beside boxes by name", () => {
    expect(() => dimmed({ dim: 0.1 })).toThrow(/dim.*0\.2.*0\.7/);
    expect(() => dimmed({ style: "boxes" })).toThrow(/dim.*symbols/);
  });
});
