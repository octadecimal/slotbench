import { describe, expect, it } from "vitest";
import wholeGame from "@slotbench/scene/fixtures/whole-game.json" with { type: "json" };
import { readScene, restBoxes, type SceneElement } from "./index.ts";

const place = (x: number, y: number, more: object = {}) => ({
  position: { x, y },
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
  visible: true,
  opacity: 1,
  ...more,
});

it("prepares each layout's bonus art, including untinted replacement symbols", () => {
  const scene = readScene(wholeGame);
  const bonus = scene.looks?.get("bonus");
  expect(bonus?.landscape.elementSprites.get("bg")?.imageId).toBe("bg-bonus-1");
  expect(bonus?.portrait?.elementSprites.get("bg")).toMatchObject({
    imageId: "bg-port-1",
    tint: "#b0c8ff",
  });
  expect(bonus?.portrait?.elementSprites.get("host-shadow")?.imageId).toBe(
    "host-shadow-port-bonus-1",
  );
  expect(bonus?.landscape.symbols.get("sym.dot")?.symbol).toMatchObject({
    id: "sym-dot-bonus-1",
    tint: "#ffffff",
  });
  expect(bonus?.landscape.symbols.get("sym_tall")?.symbol.tint).toBe("#80d0ff");
  expect(bonus?.landscape.symbols.get("sym-big")?.symbol.tint).toBe("#ffe8b0");
  expect(scene.warnings).toEqual([
    expect.objectContaining({
      kind: "missing-portrait-look-picture",
      elementId: "bg",
    }),
  ]);
});

it("reads each layout's pictures when only the portrait layout hides one", () => {
  const fixture = structuredClone(wholeGame);
  fixture.layouts.portrait.placements["host-shadow"].visible = false;
  const scene = readScene(fixture);
  expect(scene.size).toEqual({ width: 320, height: 180 });
  expect(scene.portrait?.size).toEqual({ width: 180, height: 320 });
  expect(scene.elementSprites.get("host-shadow")?.imageId).toBe(
    "host-shadow-land-1",
  );
  expect(
    scene.portrait?.sprites.find(
      ({ elementId }) => elementId === "host-shadow",
    ),
  ).toBeUndefined();
  expect(scene.portrait?.elementSprites.get("host-shadow")?.imageId).toBe(
    "host-shadow-port-1",
  );
  expect(scene.portrait?.reelClip?.size).toEqual({ width: 320, height: 180 });
  expect(readScene(document())).not.toHaveProperty("portrait");
});

it("reads each layout's pictures when only the landscape layout hides one", () => {
  const fixture = structuredClone(wholeGame);
  fixture.layouts.landscape.placements.logo.visible = false;
  const scene = readScene(fixture);
  expect(
    scene.sprites.find(({ elementId }) => elementId === "logo-art"),
  ).toBeUndefined();
  expect(scene.elementSprites.get("logo-art")?.imageId).toBe("logo-1");
  expect(
    scene.portrait?.sprites.find(({ elementId }) => elementId === "logo-art")
      ?.imageId,
  ).toBe("logo-1");
});

it("draws a portrait reel mask the same way with rowScale 1 as without it", () => {
  const portrait = { ...wholeGame.layouts.portrait, rowScale: 1 };
  expect(
    readScene({ ...wholeGame, layouts: { ...wholeGame.layouts, portrait } })
      .portrait,
  ).toEqual(readScene(wholeGame).portrait);
});

it.each([0.8, 1.25])(
  "refuses portrait rowScale %s with a reel mask",
  (rowScale) => {
    const portrait = { ...wholeGame.layouts.portrait, rowScale };
    expect(() =>
      readScene({ ...wholeGame, layouts: { ...wholeGame.layouts, portrait } }),
    ).toThrow('layouts.portrait.rowScale with reel mask "wg-reel-mask"');
  },
);

it("refuses portrait rowScale with an unpictured symbol", () => {
  const portrait = { ...wholeGame.layouts.portrait, rowScale: 1.25 };
  const grid = {
    ...wholeGame.grid,
    maskId: undefined,
    symbols: [...wholeGame.grid.symbols],
  };
  grid.symbols[0] = "sun";
  expect(() =>
    readScene({
      ...wholeGame,
      grid,
      layouts: { ...wholeGame.layouts, portrait },
    }),
  ).toThrow('layouts.portrait.rowScale because symbol "sun" has no picture');
});
const sprites = (id: string) => [
  { id: `${id}-art`, name: "artwork", kind: "artwork" },
  { id: `${id}-glow`, name: "glow", kind: "glow", tint: "#ff0000" },
  { id: `${id}-shadow`, name: "shadow", kind: "shadow", tint: "#000000" },
];
const variant = (id: string, width: number, height: number, more = {}) => ({
  id,
  assetId: id,
  sourceId: `${id}-source`,
  crop: {
    source: { width, height },
    region: { x: 0, y: 0, width, height },
    output: { width, height },
  },
  pivot: { x: 0, y: 0 },
  ...more,
});

/** A scene of 400 by 200 with a safe area that starts at 20, 10. */
function document() {
  return {
    projectId: "game",
    sceneId: "table",
    state: "built",
    schemaVersion: 1 as number,
    revisionId: "r1",
    hierarchy: {
      roots: ["button", "frame", "reels", "back"],
      elements: [
        { id: "button", name: "button", kind: "group", children: ["face"] },
        {
          id: "face",
          name: "face",
          kind: "prop",
          assetId: "face",
          variantId: "face",
          pivots: { face: { x: 5, y: 10 } },
          children: ["face-art", "face-glow", "face-shadow"],
        },
        ...sprites("face"),
        {
          id: "frame",
          name: "frame",
          kind: "frame",
          assetId: "frame",
          variantId: "frame",
        },
        { id: "reels", name: "cells", kind: "reels" },
        {
          id: "back",
          name: "back",
          kind: "background",
          assetId: "back",
          variantId: "back",
        },
      ],
    },
    layouts: {
      landscape: {
        size: { width: 400, height: 200 },
        safeArea: { x: 20, y: 10, width: 360, height: 180 },
        placements: {
          button: place(100, 50, { scaleX: 2, scaleY: 2 }),
          face: place(10, 0, { rotation: Math.PI / 2 }),
          "face-art": place(0, 0),
          "face-glow": place(0, 0),
          "face-shadow": place(0, 3, { visible: false, opacity: 0.5 }),
          frame: place(0, 0),
          reels: place(0, 0),
          back: place(-20, -10),
        } as Record<string, object>,
      },
    },
    grid: {
      opening: { x: 50, y: 20, width: 90, height: 60 },
      columns: 3,
      rows: 2,
      symbols: ["sun", "moon", "star", "sun", "moon", "star"],
    },
    variants: [
      // Drawn at half the size it is shown at.
      variant("face", 20, 40, {
        crop: {
          source: { width: 20, height: 40 },
          region: { x: 0, y: 0, width: 20, height: 40 },
          output: { width: 10, height: 20 },
        },
        effects: { glow: "face-g", shadow: "face-s" },
      }),
      variant("frame", 360, 180),
      variant("back", 400, 200),
    ],
  };
}

const find = (elements: readonly SceneElement[], id: string): SceneElement => {
  const all = elements.flatMap(function deep(one): SceneElement[] {
    return [one, ...one.children.flatMap(deep)];
  });
  const found = all.find((element) => element.id === id);
  if (!found) throw new Error(id);
  return found;
};

const close = (box: Record<string, number>) =>
  Object.fromEntries(
    Object.entries(box).map(([side, value]) => [
      side,
      expect.closeTo(value, 10),
    ]),
  );

describe("a scene at rest", () => {
  const scene = readScene(document());

  it("keeps the tree in its order, front first", () => {
    expect(scene).toMatchObject({
      id: "table",
      revision: "r1",
      size: { width: 400, height: 200 },
    });
    expect(scene.elements.map(({ id }) => id)).toEqual([
      "button",
      "frame",
      "reels",
      "back",
    ]);
    expect(
      find(scene.elements, "face").children.map(({ kind }) => kind),
    ).toEqual(["artwork", "glow", "shadow"]);
  });

  it("gives each sprite its image, from the pivot, at the size of its source", () => {
    expect(find(scene.elements, "face-art").image).toEqual({
      id: "face",
      width: 10,
      height: 20,
      box: close({ x: -10, y: -20, width: 20, height: 40 }),
      tint: "#ffffff",
    });
    expect(find(scene.elements, "face-glow").image).toMatchObject({
      id: "face-g",
      tint: "#ff0000",
    });
    expect(find(scene.elements, "face").image).toBeUndefined();
    expect(find(scene.elements, "back").image).toMatchObject({ id: "back" });
  });

  it("measures elements in their own coordinates", () => {
    const boxes = restBoxes(scene);
    expect(boxes.get("face")).toMatchObject({
      own: close({ x: -10, y: -20, width: 20, height: 40 }),
    });
    // A quarter turn, so what was 20 wide and 40 high is 40 wide and 20 high.
    const button = boxes.get("button")?.own;
    expect(button?.x).toBeCloseTo(-10);
    expect(button?.y).toBeCloseTo(-10);
    expect(button?.width).toBeCloseTo(40);
    expect(button?.height).toBeCloseTo(20);
    expect(boxes.get("reels")?.own).toEqual({
      x: 30,
      y: 10,
      width: 90,
      height: 60,
    });
  });

  it("gives each element the reel area in its own coordinates", () => {
    const boxes = restBoxes(scene);
    const cells = boxes.get("reels");
    expect(cells?.grid.opening).toEqual(cells?.own);
    expect(cells?.grid.cells[2]?.[1]).toEqual({
      x: 90,
      y: 40,
      width: 30,
      height: 30,
    });
    // The button is at 120, 60 of the scene, and twice as large.
    expect(boxes.get("button")?.grid).toMatchObject({
      opening: { x: -35, y: -20, width: 45, height: 30 },
      columns: 3,
      rows: 2,
    });
  });

  it("measures a reel area that is moved, turned and scaled with its parents", () => {
    const changed = document();
    const { hierarchy, layouts } = changed;
    hierarchy.roots[2] = "area";
    hierarchy.elements.push({
      id: "area",
      name: "area",
      kind: "group",
      children: ["reels"],
    });
    Object.assign(layouts.landscape.placements, {
      area: place(100, 0, { rotation: Math.PI / 2 }),
      reels: place(4, 0, { scaleX: 2 }),
    });
    const boxes = restBoxes(readScene(changed));
    // Its own opening is 30 to 120 and 10 to 70. In the group it is 64 to 244 across,
    // and a quarter turn puts x at 100 - y, and y at x.
    const own = close({ x: 30, y: 10, width: 90, height: 60 });
    expect(boxes.get("reels")).toMatchObject({ own, grid: { opening: own } });
    expect(boxes.get("area")?.own).toEqual(
      close({ x: 64, y: 10, width: 180, height: 60 }),
    );
    // The frame has the coordinates of the outermost elements.
    const { opening, cells } = boxes.get("frame")?.grid ?? {};
    expect(opening).toEqual(close({ x: 30, y: 64, width: 60, height: 180 }));
    // The first reel goes across now, from its top at the right.
    expect(cells?.[0]?.[0]).toEqual(
      close({ x: 60, y: 64, width: 30, height: 60 }),
    );
    expect(cells?.[0]?.[1]).toEqual(
      close({ x: 30, y: 64, width: 30, height: 60 }),
    );
    expect(cells?.[1]?.[0]).toEqual(
      close({ x: 60, y: 124, width: 30, height: 60 }),
    );
  });

  it("reads foreground and panel cutouts from the shared scene format", () => {
    const layered = document();
    const { hierarchy, layouts, variants } = layered;
    hierarchy.roots = ["foreground", "machine", "back"];
    hierarchy.elements = [
      {
        id: "foreground",
        name: "foreground",
        kind: "foreground",
        assetId: "foreground",
        variantId: "foreground",
      },
      {
        id: "machine",
        name: "machine",
        kind: "group",
        children: ["frame", "reels", "panel"],
      },
      {
        id: "frame",
        name: "frame",
        kind: "frame",
        assetId: "frame",
        variantId: "frame",
      },
      { id: "reels", name: "cells", kind: "reels" },
      {
        id: "panel",
        name: "panel",
        kind: "panel",
        assetId: "panel",
        variantId: "panel",
      },
      {
        id: "back",
        name: "back",
        kind: "background",
        assetId: "back",
        variantId: "back",
      },
    ];
    layouts.landscape.placements = {
      foreground: place(-20, -10),
      machine: place(0, 0),
      frame: place(0, 0),
      reels: place(0, 0),
      panel: place(-20, -10),
      back: place(-20, -10),
    };
    variants.splice(
      0,
      variants.length,
      variant("foreground", 400, 200, { maskId: "foreground-mask" }),
      variant("frame", 360, 180),
      variant("panel", 400, 200, { maskId: "panel-mask" }),
      variant("back", 400, 200),
    );
    const parsed = readScene(layered);
    expect(find(parsed.elements, "foreground").image).toMatchObject({
      id: "foreground",
    });
    expect(find(parsed.elements, "panel").image).toMatchObject({ id: "panel" });
  });
});

describe("a scene that is refused", () => {
  type Scene = ReturnType<typeof document>;
  const refused = (change: (scene: Scene) => void) => {
    const scene = document();
    change(scene);
    return () => readScene(scene);
  };

  it("has another schema version", () => {
    expect(refused((scene) => (scene.schemaVersion = 2))).toThrow(
      "schemaVersion",
    );
  });
  it("is not built", () => {
    expect(() =>
      readScene({ projectId: "game", sceneId: "table", state: "unbuilt" }),
    ).toThrow("state");
  });
  it("has an element under two parents, or under none", () => {
    expect(refused(({ hierarchy }) => hierarchy.roots.push("face"))).toThrow(
      "Invalid hierarchy or references",
    );
    expect(refused(({ hierarchy }) => hierarchy.roots.pop())).toThrow(
      "Invalid hierarchy or references",
    );
  });
  it("names an element, a place or an image that is missing", () => {
    expect(refused(({ hierarchy }) => hierarchy.roots.push("lamp"))).toThrow(
      "Invalid hierarchy or references",
    );
    expect(
      refused(({ layouts }) => delete layouts.landscape.placements["frame"]),
    ).toThrow("Expected one placement for each element");
    expect(refused(({ variants }) => variants.pop())).toThrow(
      "Invalid variant binding or masks",
    );
  });
  it("has no reel area", () => {
    expect(
      refused(({ hierarchy }) => {
        hierarchy.roots.splice(2, 1);
        hierarchy.elements = hierarchy.elements.filter(
          ({ id }) => id !== "reels",
        );
      }),
    ).toThrow("Expected one background and reels");
  });
  it("has a prop without exactly one artwork, glow and shadow", () => {
    const reason =
      "Each prop must own one artwork, at most one shadow and glow (with plain ones paired), and those sprites must belong to a prop";
    const face = ({ hierarchy }: Scene) => {
      const found = hierarchy.elements.find(({ id }) => id === "face");
      if (!found || !("children" in found)) throw new Error("face");
      return found.children;
    };
    const without = (scene: Scene, id: string) => {
      const { hierarchy } = scene;
      face(scene).splice(face(scene).indexOf(id), 1);
      hierarchy.elements = hierarchy.elements.filter((one) => one.id !== id);
    };
    expect(refused((scene) => without(scene, "face-art"))).toThrow(reason);
    expect(refused((scene) => without(scene, "face-glow"))).toThrow(reason);
    expect(
      refused((scene) => {
        scene.hierarchy.elements.push({
          id: "more",
          name: "more",
          kind: "artwork",
        });
        scene.layouts.landscape.placements["more"] = place(0, 0);
        face(scene).push("more");
      }),
    ).toThrow(reason);
    // An image under a prop would show the image of the prop.
    expect(
      refused((scene) => {
        scene.hierarchy.roots.splice(1, 1);
        without(scene, "face-art");
        face(scene).push("frame");
      }),
    ).toThrow(reason);
  });
  it.each(["artwork", "glow", "shadow"])(
    "has an element of the kind %s outside a prop",
    (kind) => {
      const lone =
        kind === "artwork"
          ? { id: "lone", name: "lone", kind }
          : { id: "lone", name: "lone", kind, tint: "#ff0000" };
      expect(
        refused(({ hierarchy, layouts }) => {
          hierarchy.roots.push("lone");
          hierarchy.elements.push(lone);
          layouts.landscape.placements["lone"] = place(0, 0);
        }),
      ).toThrow(
        "Each prop must own one artwork, at most one shadow and glow (with plain ones paired), and those sprites must belong to a prop",
      );
      expect(
        refused(({ hierarchy, layouts }) => {
          hierarchy.roots.push("holder");
          hierarchy.elements.push(lone, {
            id: "holder",
            name: "holder",
            kind: "group",
            children: ["lone"],
          });
          layouts.landscape.placements["lone"] = place(0, 0);
          layouts.landscape.placements["holder"] = place(0, 0);
        }),
      ).toThrow(
        "Each prop must own one artwork, at most one shadow and glow (with plain ones paired), and those sprites must belong to a prop",
      );
    },
  );
  it("has two elements or two images with one id", () => {
    expect(
      refused(({ hierarchy }) =>
        hierarchy.elements.unshift({
          id: "button",
          name: "another",
          kind: "group",
          children: ["face"],
        }),
      ),
    ).toThrow("Invalid hierarchy or references");
    expect(
      refused(({ variants }) => variants.unshift(variant("back", 9, 9))),
    ).toThrow("Invalid variant binding or masks");
  });
  it("has no place for an element with a name that every object has", () => {
    expect(
      refused(({ hierarchy }) => {
        hierarchy.roots.push("toString");
        hierarchy.elements.push({
          id: "toString",
          name: "label",
          kind: "group",
          children: ["back"],
        });
        hierarchy.roots.splice(3, 1);
      }),
    ).toThrow("Expected one placement for each element");
  });
});

it("reads a pivot by its own name only", () => {
  const scene = document();
  const { hierarchy, variants } = scene;
  const frame = hierarchy.elements.find(({ id }) => id === "frame");
  if (!frame) throw new Error("frame");
  Object.assign(frame, { variantId: "constructor", pivots: {} });
  Object.assign(variants[1] ?? {}, {
    id: "constructor",
    pivot: { x: 180, y: 90 },
  });
  expect(find(readScene(scene).elements, "frame").image?.box).toEqual({
    x: -180,
    y: -90,
    width: 360,
    height: 180,
  });
});

it("finds the same cells with small symbols and large shadows as with none", () => {
  const base = document();
  const small = document() as ReturnType<typeof document> & {
    grid: { symbolScale?: number };
    symbols?: unknown[];
  };
  small.grid.symbolScale = 0.4;
  small.variants.push(
    variant("gem-v", 40, 80, { assetId: "gem", pivot: { x: 20, y: 40 } }),
    variant("gem-sh-v", 200, 200, {
      assetId: "gem-sh",
      pivot: { x: 100, y: 100 },
    }),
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

  const baseBoxes = restBoxes(readScene(base));
  const smallBoxes = restBoxes(readScene(small));
  expect(smallBoxes.get("reels")?.own).toEqual(baseBoxes.get("reels")?.own);
  expect(smallBoxes.get("reels")?.grid.cells).toEqual(
    baseBoxes.get("reels")?.grid.cells,
  );
  expect(readScene(small).smooth).toBe(true);
  expect(readScene(base).smooth).toBe(false);
});

it("computes exact cells when reels are rotated by 30 degrees inside a moved and scaled group", () => {
  const base = document();
  base.layouts.landscape.placements["reels"] = place(40, 25, {
    scaleX: 0.75,
    scaleY: 1.25,
    rotation: Math.PI / 6,
  });
  const small = structuredClone(base) as ReturnType<typeof document> & {
    grid: { symbolScale?: number };
    symbols?: unknown[];
  };
  small.grid.symbolScale = 0.4;
  small.variants.push(
    variant("gem-v", 40, 80, { assetId: "gem", pivot: { x: 20, y: 40 } }),
  );
  small.symbols = [
    {
      id: "gem",
      name: "Gem",
      assetId: "gem",
      variantId: "gem-v",
      scale: 0.5,
    },
  ];
  small.grid.symbols = small.grid.symbols.map(() => "gem");

  const baseReels = restBoxes(readScene(base)).get("reels")!;
  const smallReels = restBoxes(readScene(small)).get("reels")!;
  expect(smallReels.own).toEqual(baseReels.own);
  expect(smallReels.grid.cells).toEqual(baseReels.grid.cells);
  // In reels' own coordinates, cell (0,0) is always the unrotated grid cell at (50 - 20, 20 - 10) = (30, 10) with size 30x30
  expect(smallReels.grid.cells[0]![0]).toEqual(
    close({ x: 30, y: 10, width: 30, height: 30 }),
  );
});

it("reads listed symbols including unplaced ones, dotted ids, and non-square pictures with shadows", () => {
  const doc = document() as ReturnType<typeof document> & {
    grid: { symbolScale?: number; symbols: string[] };
    symbols?: unknown[];
  };
  // Opening is 90 x 60, 3 columns x 2 rows -> cell is 30 x 30.
  doc.grid.symbolScale = 0.8;
  // Non-square symbol: 40 x 80, pivot (10, 20).
  // fit = min(30 / 40, 30 / 80) = 0.375.
  // With symbolScale 0.8 and sym.scale 0.5: scale = 0.375 * 0.8 * 0.5 = 0.15.
  // From cell center: tx = -10 * 0.15 = -1.5, ty = -20 * 0.15 = -3.
  // Shadow: 120 x 60, pivot (50, 10), same scale 0.15:
  // tx = -50 * 0.15 = -7.5, ty = -10 * 0.15 = -1.5.
  doc.variants.push(
    variant("wild-v", 40, 80, { assetId: "wild", pivot: { x: 10, y: 20 } }),
    variant("wild-sh-v", 120, 60, {
      assetId: "wild-sh",
      pivot: { x: 50, y: 10 },
    }),
    variant("bonus-v", 60, 60, { assetId: "bonus", pivot: { x: 30, y: 30 } }),
  );
  doc.symbols = [
    {
      id: "wild.2x",
      name: "Wild",
      assetId: "wild",
      variantId: "wild-v",
      shadow: { assetId: "wild-sh", variantId: "wild-sh-v" },
      scale: 0.5,
    },
    {
      id: "bonus",
      name: "Bonus",
      assetId: "bonus",
      variantId: "bonus-v",
    },
  ];
  // Grid mixes a pictured symbol ("wild.2x") with an unpictured built-in ("sun"),
  // while "bonus" is listed in symbols but absent from the grid at rest.
  doc.grid.symbols = ["wild.2x", "sun", "wild.2x", "sun", "wild.2x", "sun"];

  const scene = readScene(doc);
  expect([...scene.symbols.keys()]).toEqual(["wild.2x", "bonus"]);
  expect(scene.grid.rest).toEqual([
    ["wild.2x", "sun"],
    ["sun", "wild.2x"],
    ["wild.2x", "sun"],
  ]);

  const wild = scene.symbols.get("wild.2x")!;
  expect(wild.symbol).toEqual({
    id: "wild-v",
    width: 40,
    height: 80,
    tint: "#ffffff",
    transform: close({ a: 0.15, b: 0, c: 0, d: 0.15, tx: -1.5, ty: -3 }),
  });
  expect(wild.shadow).toEqual({
    id: "wild-sh-v",
    width: 120,
    height: 60,
    tint: "#ffffff",
    transform: close({ a: 0.15, b: 0, c: 0, d: 0.15, tx: -7.5, ty: -1.5 }),
  });
  const bonus = scene.symbols.get("bonus")!;
  // fit = 30 / 60 = 0.5, * symbolScale 0.8 = 0.4; tx = -30 * 0.4 = -12.
  expect(bonus.symbol.transform).toEqual(
    close({ a: 0.4, b: 0, c: 0, d: 0.4, tx: -12, ty: -12 }),
  );
  expect(bonus.shadow).toBeUndefined();
});

it("refuses both forms of scene light by name until Mechanaria draws them", () => {
  const scene = document();
  const lamp = {
    id: "lamp",
    name: "Lantern",
    kind: "light",
    tint: "#ffb254",
    reach: 75,
    height: 18,
  };
  const sun = {
    id: "sun",
    name: "Daylight",
    kind: "light",
    sun: { direction: 0, rise: 45 },
  };
  expect(() =>
    readScene({
      ...scene,
      hierarchy: {
        roots: ["lamp", "sun", ...scene.hierarchy.roots],
        elements: [...scene.hierarchy.elements, lamp, sun],
      },
      layouts: {
        landscape: {
          ...scene.layouts.landscape,
          placements: {
            ...scene.layouts.landscape.placements,
            lamp: place(1, 2),
            sun: place(0, 0),
          },
        },
      },
    }),
  ).toThrow(/scene light "lamp", "sun"/);
});

it("refuses a scene light even when it is off in landscape and on in portrait", () => {
  const source = structuredClone(wholeGame);
  const lamp = {
    id: "lamp",
    name: "Lantern",
    kind: "light",
    tint: "#ffb254",
    reach: 75,
    height: 18,
  };
  expect(() =>
    readScene({
      ...source,
      hierarchy: {
        roots: ["lamp", ...source.hierarchy.roots],
        elements: [...source.hierarchy.elements, lamp],
      },
      layouts: {
        landscape: {
          ...source.layouts.landscape,
          placements: {
            ...source.layouts.landscape.placements,
            lamp: place(0, 0, { visible: false }),
          },
        },
        portrait: {
          ...source.layouts.portrait,
          placements: {
            ...source.layouts.portrait.placements,
            lamp: place(30, 40),
          },
        },
      },
    }),
  ).toThrow('Mechanaria cannot draw scene light "lamp"');

  expect(() =>
    readScene({
      ...source,
      night: { amount: 1, tint: "#263666", reels: 0.5 },
    }),
  ).toThrow("Mechanaria cannot draw scene night");
});
