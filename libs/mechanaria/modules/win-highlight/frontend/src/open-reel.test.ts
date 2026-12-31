import { engineFields } from "mechanaria-engine-core/engine";
import { createModel } from "mechanaria-engine-core/model";
import { createStandInClock } from "mechanaria-engine-core/systems/clock";
import { createStandInAudio } from "mechanaria-engine-core/systems/frontend/audio";
import {
  createStandInStage,
  type Shape,
} from "mechanaria-engine-core/systems/frontend/stage";
import { expect, it } from "vitest";
import { mergedOpenings, winHighlight } from "./index.ts";

const area = { x: 0, y: 0, width: 500, height: 300 };
const ref = (element: string) => ({ scene: "table", element });

type Cells = readonly (readonly [number, number])[];

/** A big win, and a tall picture on each reel of `opened`. */
function bigWin(opened: readonly number[], style: "boxes" | "symbols") {
  const clock = createStandInClock();
  const stage = createStandInStage(clock.system, {
    table: {
      elements: { reels: area, tall: { ...area, width: 100 } },
      reels: { element: "reels", opening: area, columns: 5, rows: 3 },
    },
  });
  const element = stage.system.element(ref("reels"));
  for (const column of opened) {
    element
      .reel(column)
      .attachTall(stage.system.element(ref("tall")))
      .show({ rise: 1, opacity: 1, beneath: 1, rolled: 0 });
  }
  const audio = createStandInAudio(clock.system, {});
  const systems: Record<string, unknown> = {
    clock: clock.system,
    audio: audio.system,
    stage: stage.system,
  };
  const model = createModel(engineFields);
  model.write("settled.winMultiple", { numerator: "20", denominator: "1" });
  model.write("settled.celebrates", true);
  const running = winHighlight.create({
    settings: {
      time: 600,
      maxTime: 3000,
      mediumLimit: 3,
      bigLimit: 8,
      strength: 1,
      style,
      kind: "gilded",
      color: "#ffcc00",
    },
    references: { root: ref("reels"), cells: ref("reels") },
    model: model.reader,
    word: (key) => key,
    system: ({ descriptor: { name } }) => systems[name] as never,
  });
  return { clock, stage, element, running };
}

function sheetOpenings(opened: number, positions: Cells) {
  const { clock, stage, element, running } = bigWin([opened], "boxes");
  void running.call("mark", { positions });
  clock.advance(1_000);
  const sheet = stage
    .attached(element)
    .flatMap((one): readonly Shape[] => ("shapes" in one ? one.shapes : []))
    .find((shape) => shape.shape === "rectangle" && shape.fill === "#000000");
  return sheet?.shape === "rectangle" ? sheet.openings : undefined;
}

/** How bright an open reel shows: as its brightest winner, or as the sheet leaves it. */
function brightnessOf({ stage }: ReturnType<typeof bigWin>, reel: number) {
  const win = stage.snapshot().scenes["table"]?.elements["reels"]?.symbolWin;
  if (!win) return 1;
  const own = win.winners.filter((winner) => winner.reel === reel);
  return own.length
    ? Math.max(...own.map((winner) => winner.brightness))
    : 1 - win.sheetOpacity;
}

/** The brightness of a reel every 10 ms, from now on. */
function watch(win: ReturnType<typeof bigWin>, reels: readonly number[]) {
  const seen = reels.map((reel) => [brightnessOf(win, reel)]);
  for (let at = 0; at < 600; at += 10) {
    win.clock.advance(10);
    reels.forEach((reel, i) => seen[i]!.push(brightnessOf(win, reel)));
  }
  return seen;
}

/** The changes from each picture to the next. */
const steps = (values: readonly number[]) =>
  values.slice(1).map((value, i) => value - values[i]!);

const grid = Array.from({ length: 5 }, (_, column) =>
  Array.from({ length: 3 }, (_, row) => ({
    x: -250 + column * 100,
    y: -150 + row * 100,
    width: 100,
    height: 100,
  })),
);
const open = (positions: readonly (readonly [number, number])[]) =>
  mergedOpenings(grid, positions, 10);

it("leaves the whole of an open reel undimmed when one of its cells wins", () => {
  expect(
    sheetOpenings(2, [
      [0, 1],
      [2, 1],
    ]),
  ).toEqual(
    open([
      [0, 1],
      [2, 1],
      [2, 0],
      [2, 2],
    ]),
  );
});

it("dims an open reel none of whose cells wins", () => {
  expect(sheetOpenings(4, [[0, 1]])).toEqual(open([[0, 1]]));
});

it("keeps an open reel as bright as before, from the sheet's first picture", () => {
  const win = bigWin([2], "symbols");
  void win.running.call("mark", {
    positions: [
      [0, 1],
      [1, 1],
      [2, 1],
    ],
  });
  const [open] = watch(win, [2]);
  expect(Math.min(...open!)).toBeGreaterThan(0.999);
});

it("changes the brightness of an open reel evenly from one line to the next", () => {
  const win = bigWin([2, 4], "symbols");
  void win.running.call("mark", {
    positions: [
      [0, 1],
      [2, 1],
    ],
  });
  win.clock.advance(600);
  void win.running.call("mark", {
    positions: [
      [0, 0],
      [2, 0],
      [4, 0],
    ],
  });
  const [stays, joins] = watch(win, [2, 4]);
  expect(Math.min(...stays!)).toBeGreaterThan(0.999);
  expect(joins![0]).toBeLessThan(0.5);
  expect(joins!.at(-1)).toBeCloseTo(1);
  expect(Math.min(...steps(joins!))).toBeGreaterThan(-0.001);
  expect(Math.max(...steps(joins!))).toBeLessThan(0.1);

  void win.running.call("mark", {
    positions: [
      [0, 2],
      [4, 2],
    ],
  });
  const [stops, goesOn] = watch(win, [2, 4]);
  expect(Math.min(...goesOn!)).toBeGreaterThan(0.999);
  expect(stops!.at(-1)).toBeLessThan(0.8);
  expect(Math.max(...steps(stops!))).toBeLessThan(0.001);
  expect(Math.min(...steps(stops!))).toBeGreaterThan(-0.1);

  // The sheet leaves: no reel gets darker on the way to its own brightness.
  void win.running.call("clear", { soft: true });
  for (const values of watch(win, [2, 4])) {
    expect(Math.min(...steps(values))).toBeGreaterThan(-0.001);
  }
  win.clock.advance(2_000);
  expect([2, 4].map((reel) => brightnessOf(win, reel))).toEqual([1, 1]);
});
