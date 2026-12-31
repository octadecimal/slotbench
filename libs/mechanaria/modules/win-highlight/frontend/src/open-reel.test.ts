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

/** A big win with boxes, and a tall picture on the reel `opened`. */
function sheetOpenings(
  opened: number,
  positions: readonly (readonly [number, number])[],
) {
  const clock = createStandInClock();
  const stage = createStandInStage(clock.system, {
    table: {
      elements: { reels: area, tall: { ...area, width: 100 } },
      reels: { element: "reels", opening: area, columns: 5, rows: 3 },
    },
  });
  const element = stage.system.element(ref("reels"));
  element
    .reel(opened)
    .attachTall(stage.system.element(ref("tall")))
    .show({ rise: 1, opacity: 1, beneath: 1, rolled: 0 });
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
      time: 100,
      maxTime: 1200,
      mediumLimit: 3,
      bigLimit: 8,
      strength: 1,
      style: "boxes",
      kind: "gilded",
      color: "#ffcc00",
    },
    references: { root: ref("reels"), cells: ref("reels") },
    model: model.reader,
    word: (key) => key,
    system: ({ descriptor: { name } }) => systems[name] as never,
  });
  void running.call("mark", { positions });
  clock.advance(1_000);
  const sheet = stage
    .attached(element)
    .flatMap((one): readonly Shape[] => ("shapes" in one ? one.shapes : []))
    .find((shape) => shape.shape === "rectangle" && shape.fill === "#000000");
  return sheet?.shape === "rectangle" ? sheet.openings : undefined;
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
