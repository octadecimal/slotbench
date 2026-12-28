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
  placements["spin-face"]!.visible = false;
  placements["reel-cells"]!.visible = false;
  scene.grid.symbols[0] = "custom-art";
  const original = structuredClone(scene);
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
  expect(resolvePlace(scene, { kind: "element", id: "spin-face" })).toEqual({
    kind: "placed",
    elementId: "spin-face",
    box: { x: 665, y: 678, width: 80, height: 160 },
  });
  expect(
    resolvePlace(scene, { kind: "element", id: "spin-button" }),
  ).toMatchObject({
    box: { x: 665, y: 678, width: 80, height: 160 },
  });
  expect(scene).toEqual(original);
  placements["spin-face-art"]!.rotation = Math.PI / 2;
  placements["spin-face-art"]!.scaleX = 2;
  const rotated = resolvePlace(scene, { kind: "element", id: "spin-face" });
  expect(rotated.kind).toBe("placed");
  if (rotated.kind === "placed") {
    expect(rotated.box.x).toBeCloseTo(665);
    expect(rotated.box.y).toBeCloseTo(598);
    expect(rotated.box.width).toBeCloseTo(80);
    expect(rotated.box.height).toBeCloseTo(320);
  }
});

it("locates missing scene elements and missing or nested clips without playing those blocks", () => {
  const scene = BuiltScene.parse(fixture);
  const sequence: Sequence = {
    kind: "sequence",
    id: "big-win",
    name: "big win",
    length: 5000,

    blocks: [
      {
        id: "first",
        clipId: "gone",
        start: 500,
        length: 2000,
        place: { kind: "reel", column: 5, row: 0 },
      },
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
  expect(
    problems(scene, { document: motion, checksum: "" }).map(
      ({ code, path }) => [code, path],
    ),
  ).toEqual([
    ["position-out-of-grid", ["clips", 0, "blocks", 0, "place"]],
    ["missing-clip", ["clips", 0, "blocks", 0, "clipId"]],
    ["missing-element", ["clips", 0, "blocks", 1, "place", "id"]],
    ["nested-sequence", ["clips", 0, "blocks", 1, "clipId"]],
  ]);
  expect(momentAt(motion, sequence, 1000)).toEqual({
    kind: "sequence",
    blocks: [],
  });
});

it("checks rig and movement targets and effect and frames places against the scene", () => {
  const scene = BuiltScene.parse(fixture);
  const target = { kind: "element", id: "removed" };
  const motion = readMotion({
    schemaVersion: 1,
    rigs: [
      {
        target,
        variant: scene.variants[0],
        bones: [{ id: "bone", name: "bone", joint: { x: 0, y: 0 } }],
        parts: [
          {
            id: "part",
            pictureId: "picture",
            region: { x: 0, y: 0, width: 1, height: 1 },
            mesh: {
              vertices: [
                [0, 0, [["bone", 1]]],
                [1, 0, [["bone", 1]]],
                [0, 1, [["bone", 1]]],
              ],
              indices: [0, 1, 2],
            },
          },
        ],
      },
    ],
    clips: [
      {
        kind: "movement",
        id: "move",
        name: "move",
        target,
        length: 100,
        strength: 1,
        hold: 0,
        easing: "even",
        bones: [],
      },
      {
        kind: "effect",
        id: "glow",
        name: "glow",
        place: { kind: "element", id: "removed" },
        length: 100,
        recipe: { kind: "glow", color: 0, opacity: 1, radius: 1 },
      },
      {
        kind: "frames",
        id: "flip",
        name: "flip",
        place: { kind: "reel", column: 0, row: 3 },
        length: 100,
        sheet: "sheet",
        count: 1,
        columns: 1,
        fps: 1,
        repeat: false,
      },
    ],
  });
  expect(
    problems(scene, { document: motion, checksum: "" }).map(
      ({ code, path }) => [code, path],
    ),
  ).toEqual([
    ["missing-element", ["rigs", 0, "target", "id"]],
    ["missing-element", ["clips", 0, "target", "id"]],
    ["missing-element", ["clips", 1, "place", "id"]],
    ["position-out-of-grid", ["clips", 2, "place"]],
  ]);
});

it("finds the same cells with small symbols and large shadows as with none", () => {
  const base = BuiltScene.parse(fixture);
  const placements = base.layouts.landscape.placements;
  placements["reel-area"]!.scaleX = 0.5;
  placements["reel-area"]!.scaleY = 2;

  const small = structuredClone(base);
  small.grid.symbolScale = 0.4;
  small.variants.push(
    {
      id: "gem-v",
      assetId: "gem",
      sourceId: "gem-src",
      crop: {
        source: { width: 40, height: 80 },
        region: { x: 0, y: 0, width: 40, height: 80 },
        output: { width: 40, height: 80 },
      },
      pivot: { x: 20, y: 40 },
    },
    {
      id: "gem-sh-v",
      assetId: "gem-sh",
      sourceId: "gem-sh-src",
      crop: {
        source: { width: 200, height: 200 },
        region: { x: 0, y: 0, width: 200, height: 200 },
        output: { width: 200, height: 200 },
      },
      pivot: { x: 100, y: 100 },
    },
  );
  small.symbols = [
    {
      id: "gem",
      name: "Gem",
      assetId: "gem",
      variantId: "gem-v",
      shadow: { assetId: "gem-sh", variantId: "gem-sh-v" },
      scale: 0.5,
    },
  ];
  small.grid.symbols = small.grid.symbols.map(() => "gem");

  const pos = { column: 1, row: 1 };
  expect(resolvePlace(small, { kind: "reel", ...pos })).toEqual(
    resolvePlace(base, { kind: "reel", ...pos }),
  );
  expect(resolvePlace(small, { kind: "game" }, pos)).toEqual(
    resolvePlace(base, { kind: "game" }, pos),
  );
  expect(resolvePlace(small, { kind: "element", id: "reel-area" })).toEqual(
    resolvePlace(base, { kind: "element", id: "reel-area" }),
  );

  // Rotated reels by 30 degrees inside a moved and scaled group
  const rotBase = BuiltScene.parse(fixture);
  rotBase.layouts.landscape.placements["reel-area"] = {
    position: { x: 100, y: 50 },
    scaleX: 0.75,
    scaleY: 1.25,
    rotation: 0,
    visible: true,
    opacity: 1,
  };
  rotBase.layouts.landscape.placements["reel-cells"]!.rotation = Math.PI / 6;
  const rotSmall = structuredClone(rotBase);
  rotSmall.grid.symbolScale = 0.4;
  rotSmall.variants.push(small.variants.find((v) => v.id === "gem-v")!);
  rotSmall.symbols = [
    { id: "gem", name: "Gem", assetId: "gem", variantId: "gem-v", scale: 0.5 },
  ];
  rotSmall.grid.symbols = rotSmall.grid.symbols.map(() => "gem");

  const rotReel = resolvePlace(rotSmall, { kind: "reel", ...pos });
  const rotBaseReel = resolvePlace(rotBase, { kind: "reel", ...pos });
  expect(rotReel).toEqual(rotBaseReel);
  expect(resolvePlace(rotSmall, { kind: "element", id: "reel-area" })).toEqual(
    resolvePlace(rotBase, { kind: "element", id: "reel-area" }),
  );
});
