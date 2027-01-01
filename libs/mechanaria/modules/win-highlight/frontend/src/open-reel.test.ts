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
  const tall = new Map(
    opened.map((column) => {
      const node = element
        .reel(column)
        .attachTall(stage.system.element(ref("tall")));
      node.show({ rise: 1, opacity: 1, beneath: 1, rolled: 0 });
      return [column, node] as const;
    }),
  );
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
  return { clock, stage, element, running, tall };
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

/**
 * How bright a reel of the line's symbols shows every 20 ms, from now on: as its
 * brightest winner, or as the dark sheet leaves it.
 */
function watch(win: ReturnType<typeof bigWin>, reel: number) {
  return Array.from({ length: 30 }, () => {
    const shown =
      win.stage.snapshot().scenes["table"]?.elements["reels"]?.symbolWin;
    const own = shown?.winners.filter((one) => one.reel === reel) ?? [];
    win.clock.advance(20);
    if (!shown) return 1;
    return own.length
      ? Math.max(...own.map((one) => one.brightness))
      : 1 - shown.sheetOpacity;
  });
}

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

it("lights an open reel as an ordinary winner in the same place of the line", () => {
  const line: Cells = [
    [0, 1],
    [1, 1],
    [2, 1],
    [3, 1],
  ];
  for (const [reel] of line) {
    const [open, ordinary] = [[reel], []].map((opened) => {
      const win = bigWin(opened, "symbols");
      void win.running.call("mark", { positions: line });
      return watch(win, reel);
    });
    expect(open).toEqual(ordinary);
  }
});

it("keeps an open reel bright when the next line takes another of its cells", () => {
  const win = bigWin([1], "symbols");
  void win.running.call("mark", {
    positions: [
      [0, 1],
      [1, 1],
    ],
  });
  win.clock.advance(600);
  void win.running.call("mark", {
    positions: [
      [0, 0],
      [1, 0],
    ],
  });
  // As an ordinary symbol that is in both lines, it never dims.
  expect(Math.min(...watch(win, 1))).toBe(1);
});

it("keeps the shape of the fading dark sheet when an open reel has left already", async () => {
  const win = bigWin([2], "boxes");
  const openings = () => {
    const sheet = win.stage
      .attached(win.element)
      .flatMap((one): readonly Shape[] => ("shapes" in one ? one.shapes : []))
      .find((shape) => shape.shape === "rectangle" && shape.fill === "#000000");
    return sheet?.shape === "rectangle" ? sheet.openings : undefined;
  };
  void win.running.call("mark", {
    positions: [
      [0, 1],
      [2, 1],
    ],
  });
  win.clock.advance(1_000);
  const before = openings();
  await win.running.call("clear", { soft: true });
  // A fast reel is at rest again while the sheet still fades.
  win.tall.get(2)!.show(undefined);
  expect(win.element.openReels?.()).toEqual([]);
  win.clock.advance(40);
  expect(openings()).toEqual(before);
});
