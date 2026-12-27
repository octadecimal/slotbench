import { readFileSync } from "node:fs";
import { BuiltScene } from "@slotbench/scene";
import { expect, it } from "vitest";
import {
  momentAt,
  problems,
  readMotion,
  resolvePlace,
  type Sequence,
} from "./index.js";

const fixture: unknown = JSON.parse(
  readFileSync(
    new URL(import.meta.resolve("@slotbench/scene/fixtures/pocket-table.json")),
    "utf8",
  ),
);

it("resolves the four places in scene pixels through scaled groups", () => {
  const scene = BuiltScene.parse(fixture);
  const placements = scene.layouts.landscape.placements;
  placements["reel-area"]!.scaleX = 0.5;
  placements["reel-area"]!.scaleY = 2;
  placements["hud"]!.scaleX = 0.5;
  const position = { column: 1, row: 1 };
  expect(resolvePlace(scene, { kind: "screen" })).toEqual({
    kind: "placed",
    box: { x: 0, y: 0, width: 1600, height: 900 },
  });
  expect(resolvePlace(scene, { kind: "element", id: "reel-area" })).toEqual({
    kind: "placed",
    elementId: "reel-area",
    box: { x: 240, y: 215, width: 400, height: 960 },
  });
  const cell = {
    kind: "placed",
    elementId: "reel-cells",
    box: { x: 320, y: 535, width: 80, height: 320 },
  };
  expect(resolvePlace(scene, { kind: "reel", ...position })).toEqual(cell);
  expect(resolvePlace(scene, { kind: "game" }, position)).toEqual(cell);
  expect(resolvePlace(scene, { kind: "game" })).toEqual({
    kind: "refused",
    reason: "missing-position",
  });
  expect(
    resolvePlace(scene, { kind: "game" }, { ...position, row: 3 }),
  ).toEqual({
    kind: "refused",
    reason: "position-out-of-grid",
  });
  expect(resolvePlace(scene, { kind: "element", id: "missing" })).toEqual({
    kind: "refused",
    reason: "missing-element",
  });
  expect(
    resolvePlace(scene, { kind: "element", id: "spin-face" }),
  ).toMatchObject({
    kind: "placed",
    elementId: "spin-face",
  });
});

it("locates missing scene elements and missing or nested clips without playing those blocks", () => {
  const scene = BuiltScene.parse(fixture);
  const sequence: Sequence = {
    kind: "sequence",
    id: "big-win",
    name: "big win",
    length: 5000,
    place: { kind: "element", id: "missing" },
    blocks: [
      { id: "first", clipId: "gone", start: 500, length: 2000 },
      {
        id: "second",
        clipId: "big-win",
        start: 950,
        length: 500,
        place: { kind: "element", id: "also-missing" },
      },
    ],
    markers: [],
  };
  const motion = readMotion({ schemaVersion: 1, rigs: [], clips: [sequence] });
  expect(problems(scene, motion).map(({ code, path }) => [code, path])).toEqual(
    [
      ["missing-element", ["clips", 0, "place", "id"]],
      ["missing-clip", ["clips", 0, "blocks", 0, "clipId"]],
      ["missing-element", ["clips", 0, "blocks", 1, "place", "id"]],
      ["nested-sequence", ["clips", 0, "blocks", 1, "clipId"]],
    ],
  );
  expect(momentAt(motion, sequence, 1000)).toEqual({
    kind: "sequence",
    blocks: [],
  });
});
