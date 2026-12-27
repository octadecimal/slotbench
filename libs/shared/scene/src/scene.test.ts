import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  BuiltScene as FrozenBuiltScene,
  SceneDocument as FrozenSceneDocument,
} from "../test-support/frozen-schema.js";
import {
  BuiltScene,
  drawScene,
  Element,
  gridCells,
  gridSprites,
  provisionalSymbols,
  SceneDocument,
  symbolImage,
  symbolSize,
  SymbolId,
} from "./index.js";

const fixtures = new URL("../fixtures/", import.meta.url);
const pocketTable: unknown = JSON.parse(
  readFileSync(new URL("pocket-table.json", fixtures), "utf8"),
);

function clone<T>(value: T): T {
  return structuredClone(value);
}

function minimalScene(): BuiltScene {
  return BuiltScene.parse({
    projectId: "demo",
    sceneId: "base",
    state: "built",
    schemaVersion: 1,
    revisionId: "r1",
    hierarchy: {
      roots: ["reels-group", "bg"],
      elements: [
        {
          id: "reels-group",
          name: "Reels group",
          kind: "group",
          children: ["frame", "reels"],
        },
        {
          id: "frame",
          name: "Frame",
          kind: "frame",
          assetId: "frame",
          variantId: "frame-1",
        },
        { id: "reels", name: "Reels", kind: "reels" },
        {
          id: "bg",
          name: "Background",
          kind: "background",
          assetId: "bg",
          variantId: "bg-1",
        },
      ],
    },
    layouts: {
      landscape: {
        size: { width: 320, height: 180 },
        safeArea: { x: 0, y: 0, width: 320, height: 180 },
        placements: {
          "reels-group": {
            position: { x: 0, y: 0 },
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            visible: true,
            opacity: 1,
          },
          frame: {
            position: { x: 160, y: 90 },
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            visible: true,
            opacity: 1,
          },
          reels: {
            position: { x: 0, y: 0 },
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            visible: true,
            opacity: 1,
          },
          bg: {
            position: { x: 160, y: 90 },
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            visible: true,
            opacity: 1,
          },
        },
      },
    },
    grid: {
      opening: { x: 60, y: 30, width: 200, height: 120 },
      columns: 5,
      rows: 3,
      symbols: [
        "sun",
        "moon",
        "star",
        "sun",
        "star",
        "moon",
        "sun",
        "moon",
        "star",
        "moon",
        "star",
        "moon",
        "sun",
        "moon",
        "sun",
      ],
    },
    variants: [
      {
        id: "frame-1",
        assetId: "frame",
        sourceId: "src",
        crop: {
          source: { width: 320, height: 180 },
          region: { x: 40, y: 20, width: 240, height: 140 },
          output: { width: 240, height: 140 },
        },
        pivot: { x: 120, y: 70 },
      },
      {
        id: "bg-1",
        assetId: "bg",
        sourceId: "src",
        crop: {
          source: { width: 320, height: 180 },
          region: { x: 0, y: 0, width: 320, height: 180 },
          output: { width: 320, height: 180 },
        },
        pivot: { x: 160, y: 90 },
      },
    ],
  });
}

function addVariant(
  scene: BuiltScene,
  id: string,
  assetId: string,
  extra: Partial<BuiltScene["variants"][number]> = {},
) {
  scene.variants.push({
    id,
    assetId,
    sourceId: "src",
    crop: {
      source: { width: 320, height: 180 },
      region: { x: 0, y: 0, width: 32, height: 32 },
      output: { width: 32, height: 32 },
    },
    pivot: { x: 16, y: 16 },
    ...extra,
  });
}

function expectError(scene: BuiltScene, pattern: RegExp) {
  const res = BuiltScene.safeParse(scene);
  expect(res.success).toBe(false);
  if (!res.success) {
    const messages = res.error.issues.map((i) => i.message).join("\n");
    expect(messages).toMatch(pattern);
  }
}

const p0 = {
  position: { x: 0, y: 0 },
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
  visible: true,
  opacity: 1,
};

describe("shared scene format and rest drawing", () => {
  it("parses and writes the shared pocket-table fixture byte-for-byte with the frozen schema", () => {
    const parsed = BuiltScene.parse(pocketTable);
    const frozen = FrozenBuiltScene.parse(pocketTable);
    expect(SceneDocument.parse(pocketTable)).toEqual(parsed);
    expect(FrozenSceneDocument.parse(pocketTable)).toEqual(frozen);
    expect(JSON.stringify(parsed)).toBe(JSON.stringify(frozen));

    const { nodes, sprites } = drawScene(parsed);
    expect(nodes.size).toBe(parsed.hierarchy.elements.length);
    expect(sprites[0]?.kind).toBe("background");
    expect(sprites.filter((s) => s.kind === "reels")).toHaveLength(
      parsed.grid.columns * parsed.grid.rows,
    );
  });

  it("rejects an unknown schema version", () => {
    const parsed = BuiltScene.parse(pocketTable);
    expect(BuiltScene.safeParse({ ...parsed, schemaVersion: 2 }).success).toBe(
      false,
    );
  });

  it("provides the three provisional symbols as 32x32 RGBA images", () => {
    expect(provisionalSymbols).toEqual(["sun", "moon", "star"]);
    for (const id of provisionalSymbols) {
      const image = symbolImage(id);
      expect(image.width).toBe(symbolSize.width);
      expect(image.height).toBe(symbolSize.height);
      expect(image.rgba.length).toBe(symbolSize.width * symbolSize.height * 4);
    }
    expect(() => symbolImage("missing")).toThrow(RangeError);
  });

  it("validates SymbolId according to Emotiona math rules", () => {
    expect(SymbolId.safeParse("sym.dot").success).toBe(true);
    expect(SymbolId.safeParse("_lead-1.a").success).toBe(true);
    expect(SymbolId.safeParse("a".repeat(64)).success).toBe(true);
    expect(SymbolId.safeParse("").success).toBe(false);
    expect(SymbolId.safeParse("a".repeat(65)).success).toBe(false);
    expect(SymbolId.safeParse("bad/id").success).toBe(false);
  });

  it("gives a usable error for a refused element", () => {
    const bad = Element.safeParse({ id: "x", name: "X", kind: "unknown" });
    expect(bad.success).toBe(false);
    if (!bad.success) {
      expect(bad.error.issues.length).toBeGreaterThan(0);
    }
  });

  it("frozen schema refuses each new part alone", () => {
    const cases: Array<[string, (s: BuiltScene) => void]> = [
      [
        "portrait layout",
        (s) => {
          s.layouts.portrait = clone(s.layouts.landscape);
        },
      ],
      [
        "grid.symbolScale",
        (s) => {
          s.grid.symbolScale = 0.8;
        },
      ],
      [
        "grid symbol with dot",
        (s) => {
          s.grid.symbols[0] = "sym.dot";
        },
      ],
      [
        "symbols list",
        (s) => {
          addVariant(s, "sym-1", "sym");
          s.symbols = [
            { id: "sym1", name: "Sym 1", assetId: "sym", variantId: "sym-1" },
          ];
        },
      ],
      [
        "looks",
        (s) => {
          s.looks = [{ id: "bonus", name: "Bonus" }];
        },
      ],
      [
        "animation",
        (s) => {
          s.animation = {
            motion: "a".repeat(64),
            pictures: [],
            fitted: [],
          };
        },
      ],
      [
        "overlay element",
        (s) => {
          addVariant(s, "ov-1", "ov");
          s.hierarchy.elements.push({
            id: "ov",
            name: "Overlay",
            kind: "overlay",
            assetId: "ov",
            variantId: "ov-1",
          });
          const grp = s.hierarchy.elements.find((e) => e.id === "reels-group");
          if (grp && "children" in grp) grp.children.unshift("ov");
          s.layouts.landscape.placements["ov"] = p0;
        },
      ],
      [
        "own-picture shadow",
        (s) => {
          addVariant(s, "fsh-1", "fsh");
          s.hierarchy.elements.push({
            id: "fsh",
            name: "Frame Shadow",
            kind: "shadow",
            tint: "#000000",
            assetId: "fsh",
            variantId: "fsh-1",
          });
          const grp = s.hierarchy.elements.find((e) => e.id === "reels-group");
          if (grp && "children" in grp) grp.children.push("fsh");
          s.layouts.landscape.placements["fsh"] = p0;
        },
      ],
      [
        "own-picture glow",
        (s) => {
          addVariant(s, "fgl-1", "fgl");
          s.hierarchy.elements.push({
            id: "fgl",
            name: "Frame Glow",
            kind: "glow",
            tint: "#ffffff",
            assetId: "fgl",
            variantId: "fgl-1",
          });
          const grp = s.hierarchy.elements.find((e) => e.id === "reels-group");
          if (grp && "children" in grp) grp.children.push("fgl");
          s.layouts.landscape.placements["fgl"] = p0;
        },
      ],
      [
        "prop without shadow and glow",
        (s) => {
          addVariant(s, "logo-1", "logo", {
            effects: { shadow: "logo-sh-1", glow: "logo-gl-1" },
          });
          s.hierarchy.roots.push("logo");
          s.hierarchy.elements.push(
            {
              id: "logo",
              name: "Logo",
              kind: "prop",
              assetId: "logo",
              variantId: "logo-1",
              children: ["logo-art"],
            },
            { id: "logo-art", name: "Art", kind: "artwork" },
          );
          s.layouts.landscape.placements["logo"] = p0;
          s.layouts.landscape.placements["logo-art"] = p0;
        },
      ],
    ];

    for (const [label, mutate] of cases) {
      const s = minimalScene();
      mutate(s);
      expect(
        FrozenBuiltScene.safeParse(s).success,
        `frozen schema should refuse: ${label}`,
      ).toBe(false);
    }
  });

  it("refuses a picture of another asset in portrait.pictures, look.pictures, and look.portraitPictures", () => {
    const s1 = minimalScene();
    s1.layouts.portrait = {
      ...clone(s1.layouts.landscape),
      pictures: { bg: "frame-1" },
    };
    expectError(
      s1,
      /Portrait picture for bg must reference a variant of its own asset/,
    );

    const s2 = minimalScene();
    s2.looks = [{ id: "bonus", name: "Bonus", pictures: { bg: "frame-1" } }];
    expectError(
      s2,
      /Look bonus picture for bg must reference a variant of its own asset/,
    );

    const s3 = minimalScene();
    s3.looks = [
      { id: "bonus", name: "Bonus", portraitPictures: { bg: "frame-1" } },
    ];
    expectError(
      s3,
      /Look bonus portrait picture for bg must reference a variant of its own asset/,
    );
  });

  it("refuses a missing upright placement", () => {
    const s = minimalScene();
    const portrait = clone(s.layouts.landscape);
    delete portrait.placements["bg"];
    s.layouts.portrait = portrait;
    expectError(s, /Expected one placement for each element/);
  });

  it("refuses an overlay behind the reels and refuses two overlays", () => {
    const s1 = minimalScene();
    addVariant(s1, "ov-1", "ov");
    s1.hierarchy.elements.push({
      id: "ov",
      name: "Overlay",
      kind: "overlay",
      assetId: "ov",
      variantId: "ov-1",
    });
    const grp1 = s1.hierarchy.elements.find((e) => e.id === "reels-group");
    if (grp1 && "children" in grp1) grp1.children.push("ov"); // after reels -> behind reels
    s1.layouts.landscape.placements["ov"] = p0;
    expectError(s1, /overlay before reels/);

    const s2 = minimalScene();
    addVariant(s2, "ov-1", "ov1");
    addVariant(s2, "ov-2", "ov2");
    s2.hierarchy.elements.push(
      {
        id: "ov1",
        name: "Overlay 1",
        kind: "overlay",
        assetId: "ov1",
        variantId: "ov-1",
      },
      {
        id: "ov2",
        name: "Overlay 2",
        kind: "overlay",
        assetId: "ov2",
        variantId: "ov-2",
      },
    );
    const grp2 = s2.hierarchy.elements.find((e) => e.id === "reels-group");
    if (grp2 && "children" in grp2) grp2.children.unshift("ov1", "ov2");
    s2.layouts.landscape.placements["ov1"] = p0;
    s2.layouts.landscape.placements["ov2"] = p0;
    expectError(s2, /overlay before reels/);
  });

  it("refuses a shadow or glow with only half of its two fields in a complete scene", () => {
    for (const kind of ["shadow", "glow"] as const) {
      for (const extra of [{ assetId: "eff" }, { variantId: "eff-1" }]) {
        const s = minimalScene();
        addVariant(s, "eff-1", "eff");
        s.hierarchy.elements.push({
          id: "eff",
          name: "Effect",
          kind,
          tint: "#000000",
          ...extra,
        });
        const grp = s.hierarchy.elements.find((e) => e.id === "reels-group");
        if (grp && "children" in grp) grp.children.push("eff");
        s.layouts.landscape.placements["eff"] = p0;
        expect(BuiltScene.safeParse(s).success).toBe(false);
      }
    }
  });

  it("refuses a plain pair without effects and a plain shadow or glow without its pair", () => {
    // Plain pair without effects
    const s1 = minimalScene();
    addVariant(s1, "prop-1", "prop"); // no effects!
    s1.hierarchy.roots.push("prop");
    s1.hierarchy.elements.push(
      {
        id: "prop",
        name: "Prop",
        kind: "prop",
        assetId: "prop",
        variantId: "prop-1",
        children: ["prop-art", "prop-sh", "prop-gl"],
      },
      { id: "prop-art", name: "Art", kind: "artwork" },
      { id: "prop-sh", name: "Shadow", kind: "shadow", tint: "#000000" },
      { id: "prop-gl", name: "Glow", kind: "glow", tint: "#ffffff" },
    );
    s1.layouts.landscape.placements["prop"] = p0;
    s1.layouts.landscape.placements["prop-art"] = p0;
    s1.layouts.landscape.placements["prop-sh"] = p0;
    s1.layouts.landscape.placements["prop-gl"] = p0;
    expectError(s1, /Invalid variant binding or masks/);

    // Plain shadow without plain glow (variant has effects so only pairing breaks)
    const s2 = minimalScene();
    addVariant(s2, "prop-1", "prop", {
      effects: { shadow: "prop-sh-1", glow: "prop-gl-1" },
    });
    s2.hierarchy.roots.push("prop");
    s2.hierarchy.elements.push(
      {
        id: "prop",
        name: "Prop",
        kind: "prop",
        assetId: "prop",
        variantId: "prop-1",
        children: ["prop-art", "prop-sh"],
      },
      { id: "prop-art", name: "Art", kind: "artwork" },
      { id: "prop-sh", name: "Shadow", kind: "shadow", tint: "#000000" },
    );
    s2.layouts.landscape.placements["prop"] = p0;
    s2.layouts.landscape.placements["prop-art"] = p0;
    s2.layouts.landscape.placements["prop-sh"] = p0;
    expectError(s2, /Each prop must own one artwork, glow and shadow sprite/);

    // Plain glow without plain shadow (variant has effects so only pairing breaks)
    const s3 = minimalScene();
    addVariant(s3, "prop-1", "prop", {
      effects: { shadow: "prop-sh-1", glow: "prop-gl-1" },
    });
    s3.hierarchy.roots.push("prop");
    s3.hierarchy.elements.push(
      {
        id: "prop",
        name: "Prop",
        kind: "prop",
        assetId: "prop",
        variantId: "prop-1",
        children: ["prop-art", "prop-gl"],
      },
      { id: "prop-art", name: "Art", kind: "artwork" },
      { id: "prop-gl", name: "Glow", kind: "glow", tint: "#ffffff" },
    );
    s3.layouts.landscape.placements["prop"] = p0;
    s3.layouts.landscape.placements["prop-art"] = p0;
    s3.layouts.landscape.placements["prop-gl"] = p0;
    expectError(s3, /Each prop must own one artwork, glow and shadow sprite/);
  });

  it("refuses two symbols with one id and refuses an unlisted/non-builtin grid id", () => {
    const s1 = minimalScene();
    addVariant(s1, "sym-1", "sym");
    s1.symbols = [
      { id: "dup", name: "A", assetId: "sym", variantId: "sym-1" },
      { id: "dup", name: "B", assetId: "sym", variantId: "sym-1" },
    ];
    expectError(s1, /Duplicate symbol id: dup/);

    const s2 = minimalScene();
    addVariant(s2, "sym-1", "sym");
    s2.symbols = [
      { id: "cherry", name: "Cherry", assetId: "sym", variantId: "sym-1" },
    ];
    s2.grid.symbols[0] = "not-listed";
    expectError(
      s2,
      /Grid symbol not-listed is neither listed in symbols nor built in/,
    );
  });

  it("refuses a tint for each kind of element that cannot have one", () => {
    const base = minimalScene();
    addVariant(base, "prop-1", "prop", {
      effects: { shadow: "prop-sh-1", glow: "prop-gl-1" },
    });
    addVariant(base, "fsh-1", "fsh");
    base.hierarchy.roots.push("prop");
    base.hierarchy.elements.push(
      {
        id: "prop",
        name: "Prop",
        kind: "prop",
        assetId: "prop",
        variantId: "prop-1",
        children: ["prop-art", "prop-sh", "prop-gl"],
      },
      { id: "prop-art", name: "Art", kind: "artwork" },
      { id: "prop-sh", name: "Shadow", kind: "shadow", tint: "#000000" },
      { id: "prop-gl", name: "Glow", kind: "glow", tint: "#ffffff" },
      {
        id: "fsh",
        name: "Frame Shadow",
        kind: "shadow",
        tint: "#000000",
        assetId: "fsh",
        variantId: "fsh-1",
      },
    );
    const grp = base.hierarchy.elements.find((e) => e.id === "reels-group");
    if (grp && "children" in grp) grp.children.push("fsh");
    for (const id of ["prop", "prop-art", "prop-sh", "prop-gl", "fsh"]) {
      base.layouts.landscape.placements[id] = p0;
    }

    for (const badTarget of [
      "reels-group",
      "prop-art",
      "prop-sh",
      "prop-gl",
      "fsh",
      "missing-id",
    ]) {
      const s = clone(base);
      s.looks = [
        { id: "bonus", name: "Bonus", tints: { [badTarget]: "#ff0000" } },
      ];
      expectError(
        s,
        new RegExp(`Look bonus tint target ${badTarget} cannot be tinted`),
      );
    }

    // Valid tints on prop, frame, bg, reels
    const good = clone(base);
    good.looks = [
      {
        id: "bonus",
        name: "Bonus",
        tints: {
          prop: "#ff0000",
          frame: "#00ff00",
          bg: "#0000ff",
          reels: "#ffffff",
        },
      },
    ];
    expect(BuiltScene.safeParse(good).success).toBe(true);
  });

  it("refuses a symbol entry in looks with both a picture and a tint", () => {
    const base = minimalScene();
    addVariant(base, "sym-1", "sym");
    addVariant(base, "sym-2", "sym");
    addVariant(base, "sym-sh-1", "sym-sh");
    base.symbols = [
      {
        id: "cherry",
        name: "Cherry",
        assetId: "sym",
        variantId: "sym-1",
        shadow: { assetId: "sym-sh", variantId: "sym-sh-1" },
      },
    ];

    const s1 = clone(base);
    s1.looks = [
      {
        id: "bonus",
        name: "Bonus",
        symbols: [{ id: "cherry", variantId: "sym-2", tint: "#ff0000" }],
      },
    ];
    expectError(
      s1,
      /Look bonus symbol cherry cannot have both a picture and a tint/,
    );

    const s2 = clone(base);
    s2.looks = [
      {
        id: "bonus",
        name: "Bonus",
        symbols: [
          { id: "cherry", shadowVariantId: "sym-sh-1", tint: "#ff0000" },
        ],
      },
    ];
    expectError(
      s2,
      /Look bonus symbol cherry cannot have both a picture and a tint/,
    );
  });

  it("validates castBy on own-picture shadow and glow", () => {
    const base = minimalScene();
    addVariant(base, "ov-1", "ov");
    addVariant(base, "sh-1", "sh");
    addVariant(base, "sh-2", "sh2");
    addVariant(base, "prop-1", "prop");
    base.hierarchy.roots.push("prop");
    base.hierarchy.elements.push(
      {
        id: "ov",
        name: "Overlay",
        kind: "overlay",
        assetId: "ov",
        variantId: "ov-1",
      },
      {
        id: "sh",
        name: "Frame shadow",
        kind: "shadow",
        tint: "#000000",
        assetId: "sh",
        variantId: "sh-1",
        castBy: "frame",
      },
      {
        id: "sh2",
        name: "Other shadow",
        kind: "shadow",
        tint: "#000000",
        assetId: "sh2",
        variantId: "sh-2",
      },
      {
        id: "prop",
        name: "Prop",
        kind: "prop",
        assetId: "prop",
        variantId: "prop-1",
        children: ["prop-art"],
      },
      { id: "prop-art", name: "Art", kind: "artwork" },
    );
    const grp = base.hierarchy.elements.find((e) => e.id === "reels-group");
    if (grp && "children" in grp) grp.children.unshift("ov");
    if (grp && "children" in grp) grp.children.push("sh", "sh2");
    for (const id of ["ov", "sh", "sh2", "prop", "prop-art"]) {
      base.layouts.landscape.placements[id] = p0;
    }

    // Good case
    expect(BuiltScene.safeParse(base).success).toBe(true);
    expect(FrozenBuiltScene.safeParse(base).success).toBe(false);

    // Unknown id
    const sUnknown = clone(base);
    const shUnknown = sUnknown.hierarchy.elements.find((e) => e.id === "sh");
    if (shUnknown && "castBy" in shUnknown) shUnknown.castBy = "missing";
    expectError(
      sUnknown,
      /castBy on sh must name a prop, background, frame, foreground, or panel \(missing\)/,
    );

    // Overlay as target
    const sOv = clone(base);
    const shOv = sOv.hierarchy.elements.find((e) => e.id === "sh");
    if (shOv && "castBy" in shOv) shOv.castBy = "ov";
    expectError(
      sOv,
      /castBy on sh must name a prop, background, frame, foreground, or panel \(ov\)/,
    );

    // Another shadow as target
    const sSh = clone(base);
    const shSh = sSh.hierarchy.elements.find((e) => e.id === "sh");
    if (shSh && "castBy" in shSh) shSh.castBy = "sh2";
    expectError(
      sSh,
      /castBy on sh must name a prop, background, frame, foreground, or panel \(sh2\)/,
    );

    // Inside a prop
    const sInProp = clone(base);
    const propEl = sInProp.hierarchy.elements.find((e) => e.id === "prop");
    if (propEl && "children" in propEl) propEl.children.push("sh");
    const grpInProp = sInProp.hierarchy.elements.find(
      (e) => e.id === "reels-group",
    );
    if (grpInProp && "children" in grpInProp) {
      grpInProp.children = grpInProp.children.filter((id) => id !== "sh");
    }
    expectError(sInProp, /castBy cannot be set on a child of a prop \(sh\)/);

    // Plain shape cannot have castBy
    expect(
      Element.safeParse({
        id: "plain-sh",
        name: "Plain",
        kind: "shadow",
        tint: "#000000",
        castBy: "frame",
      }).success,
    ).toBe(false);
  });

  it("accepts an animation that names a missing look, element, and picture", () => {
    const s = minimalScene();
    s.animation = {
      motion: "0".repeat(64),
      pictures: ["missing-picture"],
      fitted: [
        {
          target: { kind: "element", id: "missing-element" },
          look: "missing-look",
          layout: "portrait",
          variant: "missing-variant",
          kept: "missing-kept",
        },
        {
          target: { kind: "symbol", id: "missing.symbol" },
          variant: "missing-sym-variant",
        },
      ],
    };
    expect(BuiltScene.safeParse(s).success).toBe(true);
  });

  it("accepts uneven reel scale in upright layout, look without upright picture, and 'constructor' as an id", () => {
    const s = minimalScene();
    addVariant(s, "bg-2", "bg");
    addVariant(s, "frame-2", "frame");
    s.hierarchy.elements.push({
      id: "constructor",
      name: "Constructor group",
      kind: "group",
      children: ["bg"],
    });
    s.hierarchy.roots = ["reels-group", "constructor"];
    s.layouts.landscape.placements["constructor"] = p0;
    s.layouts.portrait = clone(s.layouts.landscape);
    s.layouts.portrait.placements["reels"] = { ...p0, scaleX: 1.5, scaleY: 1 };
    s.layouts.portrait.pictures = { bg: "bg-2" };
    s.looks = [{ id: "bonus", name: "Bonus", pictures: { bg: "bg-2" } }];
    expect(BuiltScene.safeParse(s).success).toBe(true);
  });

  it("drawScene fails with a clear message on scenes with new parts", () => {
    const s = minimalScene();
    s.layouts.portrait = clone(s.layouts.landscape);
    expect(() => drawScene(s)).toThrow(/portrait|not yet support/i);

    const s2 = minimalScene();
    s2.grid.symbolScale = 0.8;
    expect(() => drawScene(s2)).toThrow(/symbolScale|not yet support/i);
    expect(() => gridCells(s2.grid)).toThrow(/symbolScale|not yet support/i);
    expect(() =>
      gridSprites(s2.grid, s2.layouts.landscape.size, "reels"),
    ).toThrow(/symbolScale|not yet support/i);
  });

  it("parses the whole-game fixture, maps all its images, and refuses it on the frozen schema", () => {
    const wholeGame: unknown = JSON.parse(
      readFileSync(new URL("whole-game.json", fixtures), "utf8"),
    );
    const wholeImages = z
      .record(z.string(), z.string())
      .parse(
        JSON.parse(
          readFileSync(new URL("whole-game-images.json", fixtures), "utf8"),
        ),
      );

    const parsed = BuiltScene.parse(wholeGame);
    expect(FrozenBuiltScene.safeParse(wholeGame).success).toBe(false);
    expect(() => drawScene(parsed)).toThrow(/not yet support/i);

    for (const v of parsed.variants) {
      expect(Object.hasOwn(wholeImages, v.id)).toBe(true);
      if (v.maskId) expect(Object.hasOwn(wholeImages, v.maskId)).toBe(true);
      if (v.effects) {
        expect(Object.hasOwn(wholeImages, v.effects.shadow)).toBe(true);
        expect(Object.hasOwn(wholeImages, v.effects.glow)).toBe(true);
      }
    }
    if (parsed.grid.maskId) {
      expect(Object.hasOwn(wholeImages, parsed.grid.maskId)).toBe(true);
    }

    // Empty look.symbols entry is refused
    const sEmpty = clone(parsed);
    sEmpty.looks = [
      { id: "bonus", name: "Bonus", symbols: [{ id: "sym.dot" }] },
    ];
    expectError(
      sEmpty,
      /Look bonus symbol sym\.dot must have a picture or a tint/,
    );
  });

  it("every piece in whole-game (except backgrounds and masks) has at least a 2px transparent border", () => {
    const wholeImages = z
      .record(z.string(), z.string())
      .parse(
        JSON.parse(
          readFileSync(new URL("whole-game-images.json", fixtures), "utf8"),
        ),
      );

    function decodeRgba(buf: Buffer) {
      let width = 0;
      let height = 0;
      const idats: Buffer[] = [];
      let offset = 8;
      while (offset < buf.length) {
        const len = buf.readUInt32BE(offset);
        const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
        const data = buf.subarray(offset + 8, offset + 8 + len);
        if (type === "IHDR") {
          width = data.readUInt32BE(0);
          height = data.readUInt32BE(4);
        } else if (type === "IDAT") {
          idats.push(data);
        }
        offset += 12 + len;
      }
      const raw = inflateSync(Buffer.concat(idats));
      return { width, height, raw };
    }

    for (const [id, relPath] of Object.entries(wholeImages)) {
      if (id.startsWith("bg-") || id.endsWith("-mask")) continue;
      const { width, height, raw } = decodeRgba(
        readFileSync(new URL(relPath, fixtures)),
      );
      const stride = width * 4 + 1;
      for (let y = 0; y < height; y++) {
        expect(raw[y * stride]).toBe(0);
        for (let x = 0; x < width; x++) {
          if (x < 2 || x >= width - 2 || y < 2 || y >= height - 2) {
            const alpha = raw[y * stride + 1 + x * 4 + 3];
            expect(alpha, `${id} (${relPath}) opaque at (${x}, ${y})`).toBe(0);
          }
        }
      }
    }
  });
});
