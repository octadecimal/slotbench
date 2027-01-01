import { expect, it } from "vitest";
import { readScenes } from "./index.ts";

const at = { x: 0, y: 0 };
const placement = {
  position: at,
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
  visible: true,
  opacity: 1,
};
const size = { width: 400, height: 200 };
/** A reel area in a group, in front of a table. */
const scene = {
  projectId: "demo",
  state: "built",
  schemaVersion: 1,
  sceneId: "drawn-table",
  revisionId: "r7",
  hierarchy: {
    roots: ["middle", "table"],
    elements: [
      {
        id: "table",
        name: "the table",
        kind: "background",
        assetId: "table",
        variantId: "wood",
      },
      { id: "cells", name: "the cells", kind: "reels" },
      { id: "middle", name: "the middle", kind: "group", children: ["cells"] },
    ],
  },
  layouts: {
    landscape: {
      size,
      safeArea: { ...at, ...size },
      placements: { table: placement, cells: placement, middle: placement },
    },
  },
  grid: {
    opening: { ...at, ...size },
    columns: 4,
    rows: 2,
    symbols: ["sun", "moon", "star", "sun", "moon", "star", "sun", "moon"],
  },
  variants: [
    {
      id: "wood",
      assetId: "table",
      sourceId: "wood-source",
      crop: { source: size, region: { ...at, ...size }, output: size },
      pivot: at,
    },
  ],
};

it("gives a scene as plain data, by the id that the game uses", () => {
  const scenes = readScenes({ table: scene });
  expect(scenes.read()).toEqual({
    table: {
      id: "table",
      revision: "r7",
      grid: { columns: 4, rows: 2 },
      symbols: [],
      elements: [
        {
          id: "middle",
          name: "the middle",
          kind: "group",
          children: [
            { id: "cells", name: "the cells", kind: "reels", children: [] },
          ],
        },
        { id: "table", name: "the table", kind: "background", children: [] },
      ],
    },
  });
  expect(scenes.read()).toBe(scenes.read());
});

it("refuses a document that is no scene", () => {
  expect(() => readScenes({ table: {} })).toThrow("The scene is not valid.");
});

it("keeps the portrait row-height fact and pictured symbol ids for the studio check", () => {
  const landscape = scene.layouts.landscape;
  const picture = {
    id: "sun",
    name: "Sun",
    assetId: "table",
    variantId: "wood",
  };
  const documents = {
    table: {
      ...scene,
      layouts: { landscape, portrait: { ...landscape, rowScale: 1.25 } },
      grid: { ...scene.grid, symbols: Array<string>(8).fill("sun") },
      symbols: [picture],
    },
  };
  expect(readScenes(documents).read().table).toMatchObject({
    portraitRowsScaled: true,
    symbols: ["sun"],
  });
});
