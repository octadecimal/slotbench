import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BuiltScene as FrozenBuiltScene } from "../test-support/frozen-schema.js";
import { frozenDrawScene } from "../test-support/frozen-drawing.js";
import { PrePortraitRowsScene } from "../test-support/pre-portrait-rows-schema.js";
import {
  BuiltScene,
  clipCoverage,
  coveragePicture,
  drawScene,
  gridCells,
  gridSprites,
  reelLength,
  sceneWarnings,
  transformPoint,
} from "./index.js";

const fixtures = new URL("../fixtures/", import.meta.url);
const pocketTable = BuiltScene.parse(
  JSON.parse(readFileSync(new URL("pocket-table.json", fixtures), "utf8")),
);
const wholeGame = BuiltScene.parse(
  JSON.parse(readFileSync(new URL("whole-game.json", fixtures), "utf8")),
);

const clone = <T>(v: T): T => structuredClone(v);

describe("portrait row height", () => {
  function withRowScale(rowScale: unknown) {
    return {
      ...wholeGame,
      layouts: {
        ...wholeGame.layouts,
        portrait: { ...wholeGame.layouts.portrait, rowScale },
      },
    };
  }

  it("accepts the limits and writes rowScale last; the older reader refuses it", () => {
    expect(PrePortraitRowsScene.safeParse(wholeGame).success).toBe(true);
    for (const factor of [0.5, 1, 2]) {
      const input = withRowScale(factor);
      const parsed = BuiltScene.parse(input);
      expect(Object.entries(parsed.layouts.portrait!).at(-1)).toEqual([
        "rowScale",
        factor,
      ]);
      expect(PrePortraitRowsScene.safeParse(input).success).toBe(false);
    }
  });

  it.each([0, 0.49, 2.01, "1"])(
    "rejects %j at layouts.portrait.rowScale",
    (value) => {
      const result = BuiltScene.safeParse(withRowScale(value));
      expect(result.error?.issues[0]?.path).toEqual([
        "layouts",
        "portrait",
        "rowScale",
      ]);
    },
  );

  it("draws scale 1 exactly like the original portrait, including its picture mask", () => {
    const portrait = { layout: "portrait" } as const;
    const before = drawScene(wholeGame, 0, portrait);
    expect(
      before.sprites.some(
        (s) => s.clip?.imageId === wholeGame.grid.maskId && s.clip,
      ),
    ).toBe(true);
    expect(drawScene(BuiltScene.parse(withRowScale(1)), 0, portrait)).toEqual(
      before,
    );
  });

  it("draws exact fractional cells, grows height-limited symbols and clips to the opening", () => {
    const scene = BuiltScene.parse(withRowScale(1.25));
    scene.grid.opening.height = 105;
    const portrait = { layout: "portrait" } as const;
    const baseline = clone(scene);
    delete baseline.layouts.portrait!.rowScale;
    expect(drawScene(scene)).toEqual(drawScene(baseline));
    const original = drawScene(baseline, 0, portrait);
    const scaled = drawScene(scene, 0, portrait);
    expect(scaled.cells).toHaveLength(9);
    const originalReels = original.sprites.filter(
      (s) => s.kind === "reels" && !s.extra,
    );
    const portraitReels = scaled.sprites.filter(
      (s) => s.kind === "reels" && !s.extra,
    );
    for (const [index, cell] of scaled.cells.entries()) {
      const previous = original.cells[index]!;
      expect(cell.size).toEqual({ width: 50, height: 43.75 });
      expect(cell.transform.tx).toBeCloseTo(
        previous.transform.tx + previous.transform.c * cell.row * 8.75,
      );
      expect(cell.transform.ty).toBeCloseTo(
        previous.transform.ty + previous.transform.d * cell.row * 8.75,
      );
      const reel = portraitReels[index]!;
      expect(reel.clip?.size).toEqual({ width: 150, height: 131.25 });
      expect(reel.clip?.imageId).toBeUndefined();
      expect(Math.hypot(reel.transform.a, reel.transform.b)).toBeCloseTo(
        Math.hypot(reel.transform.c, reel.transform.d),
      );
      if (cell.symbol === "sym_tall") {
        expect(Math.hypot(reel.transform.a, reel.transform.b)).toBeGreaterThan(
          Math.hypot(
            originalReels[index]!.transform.a,
            originalReels[index]!.transform.b,
          ),
        );
      }
    }
    delete scene.grid.maskId;
    expect(drawScene(scene, 0, portrait)).toEqual(scaled);
  });

  it("clips inside a fractional pixel in both worker and editor coverage", () => {
    const clip = {
      size: { width: 1, height: 1.75 },
      transform: { a: 1, b: 0, c: 0, d: 2, tx: 0, ty: 0 },
    };
    const images = new Map<string, Uint8Array>();
    const coverage = clipCoverage(clip, images);
    expect(coverage({ x: 0.5, y: 3.25 })).toBe(1);
    expect(coverage({ x: 0.5, y: 3.5 })).toBe(0);
    expect(
      coveragePicture(clip, { width: 1, height: 4 }, images).filter(
        (_, i) => i % 4 === 0,
      ),
    ).toEqual(Uint8Array.of(255, 255, 255, 0));
  });
});

const place = (
  x: number,
  y: number,
  more: Partial<BuiltScene["layouts"]["landscape"]["placements"][string]> = {},
) => ({
  position: { x, y },
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
  visible: true,
  opacity: 1,
  ...more,
});

const variant = (
  id: string,
  assetId: string,
  width: number,
  height: number,
  pivot = { x: 0, y: 0 },
) => ({
  id,
  assetId,
  sourceId: `${id}-src`,
  crop: {
    source: { width, height },
    region: { x: 0, y: 0, width, height },
    output: { width, height },
  },
  pivot,
});

describe("existing scenes parity with frozen 8872d06f drawing", () => {
  it("matches pocket-table.json sprites and fields at rest and between two cells", () => {
    for (const offset of [0, 0.35, 1.7]) {
      const actual = drawScene(pocketTable, offset);
      const expected = frozenDrawScene(
        FrozenBuiltScene.parse(pocketTable),
        offset,
      );
      expect(actual.sprites).toEqual(expected.sprites);
      expect(actual.smooth).toBe(false);
      for (const s of actual.sprites) {
        expect("stored" in s).toBe(false);
      }
    }
  });

  it("matches a scene without a mask, with a hidden group, and rotated prop at rest and mid-spin", () => {
    const noMask = clone(pocketTable);
    delete noMask.grid.maskId;
    noMask.layouts.landscape.placements["reel-area"]!.visible = false;
    for (const offset of [0, 0.4]) {
      expect(drawScene(noMask, offset).sprites).toEqual(
        frozenDrawScene(FrozenBuiltScene.parse(noMask), offset).sprites,
      );
    }
  });
});

describe("error messages for missing layout or look", () => {
  it("names the missing upright layout or unknown look", () => {
    expect(() => drawScene(pocketTable, 0, { layout: "portrait" })).toThrow(
      /portrait/,
    );
    expect(() => drawScene(wholeGame, 0, { look: "midnight" })).toThrow(
      /midnight/,
    );
  });
});

describe("whole-game drawing across layouts, looks, and offsets", () => {
  it("sets smooth=true on scenes with portrait, symbols, or looks individually", () => {
    expect(drawScene(wholeGame).smooth).toBe(true);

    const onlyPortrait = clone(pocketTable);
    onlyPortrait.layouts.portrait = clone(onlyPortrait.layouts.landscape);
    expect(drawScene(onlyPortrait).smooth).toBe(true);

    const onlySymbols = clone(pocketTable);
    onlySymbols.variants.push(
      variant("sym-v", "sym-a", 32, 32, { x: 16, y: 16 }),
    );
    onlySymbols.symbols = [
      { id: "sym", name: "Sym", assetId: "sym-a", variantId: "sym-v" },
    ];
    onlySymbols.grid.symbols[0] = "sym";
    expect(drawScene(onlySymbols).smooth).toBe(true);

    const onlyLooks = clone(pocketTable);
    onlyLooks.looks = [{ id: "alt", name: "Alt" }];
    expect(drawScene(onlyLooks).smooth).toBe(true);
  });

  it("draws both layouts and both looks, asserts every element picture including own shadows, and ignores castBy", () => {
    const expectedPictures = {
      landscape: {
        normal: {
          "logo-art": "logo-1",
          "host-art": "host-1",
          "host-shadow": "host-shadow-land-1",
          "spin-art": "spin-1",
          "spin-glow": "spin-glow-1",
          "spin-shadow": "spin-shadow-1",
          frame: "frame-1",
          overlay: "overlay-1",
          "frame-shadow": "frame-shadow-1",
          bg: "bg-land-1",
        },
        bonus: {
          "logo-art": "logo-1",
          "host-art": "host-1",
          "host-shadow": "host-shadow-land-1",
          "spin-art": "spin-1",
          "spin-glow": "spin-glow-1",
          "spin-shadow": "spin-shadow-1",
          frame: "frame-1",
          overlay: "overlay-1",
          "frame-shadow": "frame-shadow-1",
          bg: "bg-bonus-1",
        },
      },
      portrait: {
        normal: {
          "logo-art": "logo-1",
          "host-art": "host-1",
          "host-shadow": "host-shadow-port-1",
          "spin-art": "spin-1",
          "spin-glow": "spin-glow-1",
          "spin-shadow": "spin-shadow-1",
          frame: "frame-1",
          overlay: "overlay-1",
          "frame-shadow": "frame-shadow-1",
          bg: "bg-port-1",
        },
        bonus: {
          "logo-art": "logo-1",
          "host-art": "host-1",
          "host-shadow": "host-shadow-port-bonus-1",
          "spin-art": "spin-1",
          "spin-glow": "spin-glow-1",
          "spin-shadow": "spin-shadow-1",
          frame: "frame-1",
          overlay: "overlay-1",
          "frame-shadow": "frame-shadow-1",
          bg: "bg-port-1",
        },
      },
    };
    for (const layout of ["landscape", "portrait"] as const) {
      for (const look of [undefined, "bonus"] as const) {
        const drawn = drawScene(wholeGame, 0, {
          layout,
          ...(look !== undefined && { look }),
        });
        const actualPictures = Object.fromEntries(
          drawn.sprites
            .filter((s) => s.kind !== "reels" && s.kind !== "symbolShadow")
            .map((s) => [s.elementId, s.imageId]),
        );
        expect(actualPictures).toEqual(
          expectedPictures[layout][look ?? "normal"],
        );
        // Removing castBy from frame-shadow produces identical sprites
        const withoutCastBy = clone(wholeGame);
        const fs = withoutCastBy.hierarchy.elements.find(
          (e) => e.id === "frame-shadow",
        )!;
        if ("castBy" in fs) delete fs.castBy;
        expect(
          drawScene(withoutCastBy, 0, {
            layout,
            ...(look !== undefined && { look }),
          }).sprites,
        ).toEqual(drawn.sprites);
      }
    }
  });

  it("draws nine windows at three offsets with symbolShadows before symbols and overlay in front", () => {
    for (const offset of [0, 0.25, 1.5]) {
      const { sprites } = drawScene(wholeGame, offset);
      const firstShadow = sprites.findIndex((s) => s.kind === "symbolShadow");
      const lastShadow = sprites.reduce(
        (last, s, i) => (s.kind === "symbolShadow" ? i : last),
        -1,
      );
      const firstReel = sprites.findIndex((s) => s.kind === "reels");
      const lastReel = sprites.reduce(
        (last, s, i) => (s.kind === "reels" ? i : last),
        -1,
      );
      const overlayIdx = sprites.findIndex((s) => s.kind === "overlay");

      expect(firstShadow).toBeGreaterThanOrEqual(0);
      expect(lastShadow).toBeLessThan(firstReel);
      expect(lastReel).toBeLessThan(overlayIdx);

      const shadows = sprites.filter((s) => s.kind === "symbolShadow");
      const symbols = sprites.filter((s) => s.kind === "reels");
      expect(shadows.length).toBe(symbols.length);
      for (const sh of shadows) {
        expect(sh.elementId).toBe("reels");
        expect(sh.clip).toEqual(symbols[0]!.clip);
      }
      for (const sym of symbols) {
        expect(sym.stored).toBe(true);
      }
    }
  });
});

describe("worked hand calculations", () => {
  it("computes all nine cells, mask, and overlay in a moved and scaled upright reels group at three offsets", () => {
    const s = clone(wholeGame);
    s.grid.symbols = [
      "sym.dot",
      "sym_tall",
      "sym-big",
      "sym_scatter",
      "sym.dot",
      "sym_tall",
      "sym-big",
      "sym_scatter",
      "sym.dot",
    ];
    // In portrait: safeArea = (10, 20). Move reels-group to (5, 30) with scale (0.5, 0.5), reels at (0, 0).
    s.layouts.portrait!.placements["reels-group"] = place(5, 30, {
      scaleX: 0.5,
      scaleY: 0.5,
    });
    s.layouts.portrait!.placements["reels"] = place(0, 0);

    const expectedIdsByOffset = [
      [
        "sym-dot-1",
        "sym-tall-1",
        "sym-big-1",
        "sym-scatter-1",
        "sym-dot-1",
        "sym-tall-1",
        "sym-big-1",
        "sym-scatter-1",
        "sym-dot-1",
      ],
      [
        "sym-dot-1",
        "sym-tall-1",
        "sym-big-1",
        "sym-scatter-1",
        "sym-dot-1",
        "sym-tall-1",
        "sym-big-1",
        "sym-scatter-1",
        "sym-dot-1",
      ],
      [
        "sym-big-1",
        "sym-scatter-1",
        "sym-dot-1",
        "sym-dot-1",
        "sym-tall-1",
        "sym-big-1",
        "sym-scatter-1",
        "sym-dot-1",
        "sym-tall-1",
      ],
    ];
    const offsets = [0, 0.25, 1.5] as const;

    for (const [oi, offset] of offsets.entries()) {
      const drawn = drawScene(s, offset, { layout: "portrait" });
      const part = offset - Math.floor(offset);
      // whole-game.json: landscape safeArea = (20, 10), grid.opening = (64, 34, 150, 108), 3x3 => 50x36 cells
      // reels world = T(15, 50) * S(0.5, 0.5); subtract landscape safeArea (20, 10):
      // tx(col) = 15 + (64 + col * 50 - 20) * 0.5 = 37 + col * 25
      // ty(row) = 50 + (34 + row * 36 - 10) * 0.5 = 62 + row * 18
      expect(drawn.cells).toHaveLength(9);
      for (let row = 0; row < 3; row++) {
        for (let col = 0; col < 3; col++) {
          expect(drawn.cells[row * 3 + col]).toMatchObject({
            row,
            column: col,
            size: { width: 50, height: 36 },
            transform: {
              a: 0.5,
              b: 0,
              c: 0,
              d: 0.5,
              tx: 37 + col * 25,
              ty: 62 + row * 18,
            },
          });
        }
      }

      // Assert all 9 of the grid's own (!extra) symbols and shadows by place and picture
      const ownReels = drawn.sprites.filter(
        (sp) => sp.kind === "reels" && !sp.extra,
      );
      const ownShadows = drawn.sprites.filter(
        (sp) => sp.kind === "symbolShadow" && !sp.extra,
      );
      expect(ownReels).toHaveLength(9);
      expect(ownShadows).toHaveLength(9);
      expect(ownReels.map((sp) => sp.imageId)).toEqual(expectedIdsByOffset[oi]);
      expect(ownShadows.map((sp) => sp.imageId)).toEqual(
        expectedIdsByOffset[oi]!.map((id) => id.replace(/-1$/, "-sh-1")),
      );
      for (let row = 0; row < 3; row++) {
        for (let col = 0; col < 3; col++) {
          const sp = ownReels[row * 3 + col]!;
          const cx = 37 + col * 25 + 12.5;
          const cy = 62 + (row + part) * 18 + 9;
          const pivot = transformPoint(sp.transform, {
            x: sp.size.width / 2,
            y: sp.size.height / 2,
          });
          expect(pivot.x).toBeCloseTo(cx, 10);
          expect(pivot.y).toBeCloseTo(cy, 10);
          const shadow = ownShadows[row * 3 + col]!;
          const shadowPivot = transformPoint(
            shadow.transform,
            s.variants.find((v) => v.id === shadow.imageId)!.pivot,
          );
          expect(shadowPivot.x).toBeCloseTo(cx, 10);
          expect(shadowPivot.y).toBeCloseTo(cy, 10);
        }
      }

      // Mask keeps landscape size (320x180) and takes the same relative transform
      const firstReel = ownReels[0]!;
      expect(firstReel.clip).toEqual({
        imageId: "wg-reel-mask",
        size: { width: 320, height: 180 },
        transform: {
          a: 0.5,
          b: 0,
          c: 0,
          d: 0.5,
          tx: 5,
          ty: 45,
        },
      });

      // Overlay in the same group shares the group's world transform:
      // overlay placement = (119, 78), pivot = (75, 54) -> world (15 + 119*0.5, 50 + 78*0.5) = (74.5, 89)
      // sprite tx = 74.5 - 75*0.5 = 37, ty = 89 - 54*0.5 = 62
      const overlay = drawn.sprites.find((sp) => sp.kind === "overlay")!;
      expect(overlay.transform).toEqual({
        a: 0.5,
        b: 0,
        c: 0,
        d: 0.5,
        tx: 37,
        ty: 62,
      });
    }
  });

  it("computes a tall symbol in a wide cell with both scales, and a shadow with another pivot and size", () => {
    const s = clone(pocketTable);
    s.layouts.landscape.safeArea = { x: 0, y: 0, width: 1600, height: 900 };
    s.layouts.landscape.placements["reel-area"] = place(0, 0);
    s.layouts.landscape.placements["reel-cells"] = place(0, 0);
    // 1x1 cell of 100x60 at (10, 20)
    s.grid = {
      opening: { x: 10, y: 20, width: 100, height: 60 },
      columns: 1,
      rows: 1,
      symbols: ["tall"],
      symbolScale: 0.8,
    };
    s.variants.push(
      variant("tall-v", "tall", 32, 64, { x: 10, y: 20 }),
      variant("tall-sh-v", "tall-sh", 140, 140, { x: 52, y: 68 }),
    );
    s.symbols = [
      {
        id: "tall",
        name: "Tall",
        assetId: "tall",
        variantId: "tall-v",
        shadow: { assetId: "tall-sh", variantId: "tall-sh-v" },
        scale: 0.9,
      },
    ];

    const drawn = drawScene(s);
    // Cell center: cx = 10 + 50 = 60, cy = 20 + 30 = 50
    // Tall symbol: 32x64 in 100x60 -> fit = min(100/32, 60/64) = 60/64 = 0.9375
    // Total scale = 0.9375 * 0.8 * 0.9 = 0.675
    // Symbol pivot (10, 20) lands on (60, 50) -> tx = 60 - 10 * 0.675 = 53.25, ty = 50 - 20 * 0.675 = 36.5
    const sym = drawn.sprites.find((sp) => sp.kind === "reels" && !sp.extra)!;
    expect(sym.stored).toBe(true);
    expect(sym.size).toEqual({ width: 32, height: 64 });
    expect(sym.transform.a).toBeCloseTo(0.675, 10);
    expect(sym.transform.d).toBeCloseTo(0.675, 10);
    expect(sym.transform.tx).toBeCloseTo(53.25, 10);
    expect(sym.transform.ty).toBeCloseTo(36.5, 10);
    const symPivot = transformPoint(sym.transform, { x: 10, y: 20 });
    expect(symPivot.x).toBeCloseTo(60, 10);
    expect(symPivot.y).toBeCloseTo(50, 10);

    // Shadow: 140x140 (NOT shrunk to fit cell!), same scale 0.675, pivot (52, 68) on (60, 50)
    // tx = 60 - 52 * 0.675 = 24.9, ty = 50 - 68 * 0.675 = 4.1
    const sh = drawn.sprites.find(
      (sp) => sp.kind === "symbolShadow" && !sp.extra,
    )!;
    expect(sh.elementId).toBe("reel-cells");
    expect(sh.size).toEqual({ width: 140, height: 140 });
    expect(sh.transform.a).toBeCloseTo(0.675, 10);
    expect(sh.transform.d).toBeCloseTo(0.675, 10);
    expect(sh.transform.tx).toBeCloseTo(24.9, 10);
    expect(sh.transform.ty).toBeCloseTo(4.1, 10);
    const shPivot = transformPoint(sh.transform, { x: 52, y: 68 });
    expect(shPivot.x).toBeCloseTo(60, 10);
    expect(shPivot.y).toBeCloseTo(50, 10);
  });

  it("handles wide symbol in tall cell and symbol larger than cell", () => {
    const s = clone(pocketTable);
    s.layouts.landscape.safeArea = { x: 0, y: 0, width: 1600, height: 900 };
    s.layouts.landscape.placements["reel-area"] = place(0, 0);
    s.layouts.landscape.placements["reel-cells"] = place(0, 0);
    // 1x1 cell of 50x100 at (0, 0); wide symbol 80x40, scale 1.5 -> fit = 50/80 = 0.625, scale = 0.9375
    s.grid = {
      opening: { x: 0, y: 0, width: 50, height: 100 },
      columns: 1,
      rows: 1,
      symbols: ["wide"],
    };
    s.variants.push(variant("wide-v", "wide", 80, 40, { x: 40, y: 20 }));
    s.symbols = [
      {
        id: "wide",
        name: "Wide",
        assetId: "wide",
        variantId: "wide-v",
        scale: 1.5,
      },
    ];
    const sym = drawScene(s).sprites.find((sp) => sp.kind === "reels")!;
    // Drawn width = 80 * 0.9375 = 75 (> 50, larger than cell!)
    expect(sym.transform.a).toBeCloseTo(0.9375, 10);
  });
});

describe("picture order, tints, and warnings", () => {
  it("follows each step of the picture order and tint rule in both layouts", () => {
    const s = clone(wholeGame);
    s.variants.push(
      variant("bg-port-bonus-1", "bg", 180, 320, { x: 90, y: 160 }),
      variant("logo-look-1", "logo", 96, 28, { x: 48, y: 14 }),
    );
    // whole-game.json already has portrait.pictures["bg"] = "bg-port-1" and look.pictures["bg"] = "bg-bonus-1"
    // Case A: portrait.pictures["bg"] exists, look.pictures["bg"] exists, no look.portraitPictures["bg"]
    // Landscape + bonus -> look.pictures["bg"] (from look -> NO tint)
    const landBonus = drawScene(s, 0, { layout: "landscape", look: "bonus" });
    const bgLand = landBonus.sprites.find((sp) => sp.elementId === "bg")!;
    expect(bgLand.imageId).toBe("bg-bonus-1");
    expect(bgLand.tint).toBe("#ffffff");

    // Portrait + bonus -> portrait.pictures["bg"] (NOT from look -> tint "#b0c8ff" applies!)
    const portBonus = drawScene(s, 0, { layout: "portrait", look: "bonus" });
    const bgPort = portBonus.sprites.find((sp) => sp.elementId === "bg")!;
    expect(bgPort.imageId).toBe("bg-port-1");
    expect(bgPort.tint).toBe("#b0c8ff");

    // Case B: look.portraitPictures["bg"] wins over portrait.pictures["bg"] and is NOT tinted
    s.looks![0]!.portraitPictures!["bg"] = "bg-port-bonus-1";
    const portBonus2 = drawScene(s, 0, { layout: "portrait", look: "bonus" });
    const bgPort2 = portBonus2.sprites.find((sp) => sp.elementId === "bg")!;
    expect(bgPort2.imageId).toBe("bg-port-bonus-1");
    expect(bgPort2.tint).toBe("#ffffff");

    // Case C: no portrait.pictures for logo, only look.pictures["logo"] -> upright bonus falls back to look.pictures["logo"] (from look -> NO tint)
    s.looks![0]!.pictures!["logo"] = "logo-look-1";
    s.looks![0]!.tints!["logo"] = "#123456";
    const portLogo = drawScene(s, 0, {
      layout: "portrait",
      look: "bonus",
    }).sprites.find((sp) => sp.elementId === "logo-art")!;
    expect(portLogo.imageId).toBe("logo-look-1");
    expect(portLogo.tint).toBe("#ffffff");

    // Symbol tints: sym.dot has look variantId (no tint), sym_tall has look tint #80d0ff (wins over reels tint #ffe8b0), sym-big uses reels tint #ffe8b0
    const symSprites = landBonus.sprites.filter((sp) => sp.kind === "reels");
    expect(
      symSprites.find((sp) => sp.imageId === "sym-dot-bonus-1")!.tint,
    ).toBe("#ffffff");
    expect(symSprites.find((sp) => sp.imageId === "sym-tall-1")!.tint).toBe(
      "#80d0ff",
    );
    expect(symSprites.find((sp) => sp.imageId === "sym-big-1")!.tint).toBe(
      "#ffe8b0",
    );

    // Shadows keep their own tint (own-picture shadow, plain shadow on tinted prop, symbolShadow)
    s.looks![0]!.tints!["spin"] = "#123456";
    const spinBonus = drawScene(s, 0, { layout: "landscape", look: "bonus" });
    expect(
      spinBonus.sprites.find((sp) => sp.elementId === "spin-art")!.tint,
    ).toBe("#123456");
    expect(
      spinBonus.sprites.find((sp) => sp.elementId === "spin-shadow")!.tint,
    ).toBe("#081018");
    expect(
      spinBonus.sprites.find((sp) => sp.elementId === "frame-shadow")!.tint,
    ).toBe("#101820");
    const bonusShadows = spinBonus.sprites.filter(
      (sp) => sp.kind === "symbolShadow",
    );
    expect(bonusShadows.filter((sp) => !sp.extra)).toHaveLength(9);
    for (const sh of bonusShadows) {
      expect(sh.tint).toBe("#ffffff");
    }

    // Look shadowVariantId overrides symbol shadow, and unlisted built-in shapes take reels tint
    s.variants.push(
      variant("sym-dot-sh-bonus-1", "sym-dot-sh", 48, 48, { x: 24, y: 24 }),
    );
    s.looks![0]!.symbols = [
      { id: "sym.dot", shadowVariantId: "sym-dot-sh-bonus-1" },
    ];
    s.grid.symbols[0] = "moon";
    const shOverride = drawScene(s, 0, { layout: "landscape", look: "bonus" });
    expect(
      shOverride.sprites.some(
        (sp) =>
          sp.kind === "symbolShadow" && sp.imageId === "sym-dot-sh-bonus-1",
      ),
    ).toBe(true);
    expect(
      shOverride.sprites.find(
        (sp) => sp.kind === "reels" && sp.imageId === "moon",
      )!.tint,
    ).toBe("#ffe8b0");
  });

  it("reports sceneWarnings for missing portrait look pictures and uneven upright reels scale, and stays silent when not applicable", () => {
    expect(sceneWarnings(pocketTable)).toEqual([]);

    // Silent when portrait.pictures does not name the element
    const noPortraitPic = clone(wholeGame);
    delete noPortraitPic.layouts.portrait!.pictures!["bg"];
    expect(sceneWarnings(noPortraitPic)).toEqual([]);

    // Silent when look.portraitPictures also names the element
    const withPortraitLook = clone(wholeGame);
    withPortraitLook.variants.push(
      variant("bg-port-bonus-1", "bg", 180, 320, { x: 90, y: 160 }),
    );
    withPortraitLook.looks![0]!.portraitPictures!["bg"] = "bg-port-bonus-1";
    expect(sceneWarnings(withPortraitLook)).toEqual([]);

    const s = clone(wholeGame);
    s.layouts.portrait!.placements["reels"]!.scaleX = 1.5;

    const warnings = sceneWarnings(s);
    expect(warnings).toHaveLength(2);
    expect(
      warnings.some(
        (w) =>
          w.kind === "missing-portrait-look-picture" &&
          w.elementId === "bg" &&
          w.lookId === "bonus",
      ),
    ).toBe(true);
    expect(warnings.some((w) => w.elementId === "reels")).toBe(true);
  });
});

describe("listed symbol 'sun' and strip of ten symbols over its seam", () => {
  it("lets a listed symbol named 'sun' win over built-in sun, while unlisted 'moon' stays built-in", () => {
    const s = clone(pocketTable);
    s.grid.columns = 2;
    s.grid.rows = 1;
    s.grid.symbols = ["sun", "moon"];
    s.variants.push(variant("sun-v", "sun-asset", 48, 48, { x: 24, y: 24 }));
    s.symbols = [
      {
        id: "sun",
        name: "Listed Sun",
        assetId: "sun-asset",
        variantId: "sun-v",
      },
    ];
    const syms = drawScene(s).sprites.filter((sp) => sp.kind === "reels");
    expect(syms[0]!.imageId).toBe("sun-v");
    expect(syms[0]!.stored).toBe(true);
    expect(syms[1]!.imageId).toBe("moon");
    expect("stored" in syms[1]!).toBe(false);
  });

  it("repeats a strip of ten symbols with no seam, even when the grid's last symbol is an unlisted built-in", () => {
    const ten = Array.from({ length: 10 }, (_, i) => ({
      id: `s${i}`,
      name: `S${i}`,
      assetId: `a${i}`,
      variantId: `v${i}`,
    }));
    const grid = {
      opening: { x: 0, y: 0, width: 100, height: 200 },
      columns: 1,
      rows: 2,
      symbols: ["s0", "sun"], // "sun" is built-in and NOT in `ten`
    };
    expect(reelLength(grid)).toBe(2 + 2 * 3);
    expect(reelLength(grid, ten)).toBe(2 + 2 * 10);

    const cells = gridCells(grid, ten);
    expect(cells).toHaveLength(2);
    expect(cells.map((c) => c.symbol)).toEqual(["s0", "sun"]);

    // Scroll by 10 cells down: should show s0..s9 in order without a seam
    const seen: string[] = [];
    for (let step = 1; step <= 20; step++) {
      const sprites = gridSprites(
        grid,
        { width: 100, height: 200 },
        "reels",
        step,
        undefined,
        1,
        {
          symbols: ten,
          variants: ten.map((t) =>
            variant(t.variantId, t.assetId, 32, 32, { x: 16, y: 16 }),
          ),
        },
      );
      // Top visible cell at integer offset `step`
      seen.push(sprites[0]!.imageId);
    }
    // Check that the 10-symbol repeat is contiguous v9, v8, ..., v0, v9, v8, ...
    const expectedCycle = [
      "v9",
      "v8",
      "v7",
      "v6",
      "v5",
      "v4",
      "v3",
      "v2",
      "v1",
      "v0",
      "v9",
      "v8",
      "v7",
      "v6",
      "v5",
      "v4",
      "v3",
      "v2",
      "v1",
      "v0",
    ];
    expect(seen).toEqual(expectedCycle);
  });
});

describe("oversized symbol order, oversized picture reach, hidden reels, and skewed scale", () => {
  it("keeps top-to-bottom order of oversized symbols and shadows across a whole-cell boundary", () => {
    const s = clone(wholeGame);
    s.grid.symbolScale = 2;

    for (const offset of [0.99999, 1]) {
      const { sprites } = drawScene(s, offset);
      const col0Reels = sprites.filter(
        (sp) =>
          sp.kind === "reels" &&
          Math.abs(
            sp.transform.tx + (sp.size.width * sp.transform.a) / 2 - 89,
          ) < 2,
      );
      const col0Shadows = sprites.filter(
        (sp) =>
          sp.kind === "symbolShadow" &&
          Math.abs(
            sp.transform.tx + (sp.size.width * sp.transform.a) / 2 - 89,
          ) < 10,
      );
      for (let i = 1; i < col0Reels.length; i++) {
        expect(col0Reels[i]!.transform.ty).toBeGreaterThan(
          col0Reels[i - 1]!.transform.ty,
        );
      }
      for (let i = 1; i < col0Shadows.length; i++) {
        expect(col0Shadows[i]!.transform.ty).toBeGreaterThan(
          col0Shadows[i - 1]!.transform.ty,
        );
      }
    }
  });

  it("includes oversized symbols and shadows before their cell enters the window, with and without a mask", () => {
    const s = clone(wholeGame);
    s.symbols![1]!.scale = 5;
    s.grid.symbols = [
      "sym.dot",
      "sym.dot",
      "sym.dot",
      "sym.dot",
      "sym.dot",
      "sym.dot",
      "sym-big",
      "sym-big",
      "sym-big",
    ];

    // Without mask: row -2 (sym_tall) has bottom 0 < 34 at offset 0.05555, yet its scaled sym_tall reaches past 40.5
    const noMask = clone(s);
    delete noMask.grid.maskId;
    for (const offset of [0.05555, 0.05556]) {
      const { sprites } = drawScene(noMask, offset);
      const extraTall = sprites.filter(
        (sp) =>
          sp.kind === "reels" &&
          sp.imageId === "sym-tall-1" &&
          sp.extra === true &&
          sp.transform.ty < -90 &&
          sp.transform.ty + sp.size.height * sp.transform.d > 40.5,
      );
      expect(extraTall.length).toBeGreaterThan(0);
    }

    // With mask: row -2 has bottom 0 at offset 0.05555, yet its scaled sym_tall reaches past 40.5
    for (const offset of [0.05555, 0.05556]) {
      const { sprites } = drawScene(s, offset);
      const aboveZero = sprites.filter(
        (sp) =>
          sp.kind === "reels" &&
          sp.imageId === "sym-tall-1" &&
          sp.extra === true &&
          sp.transform.ty < -90 &&
          sp.transform.ty + sp.size.height * sp.transform.d > 40.5,
      );
      expect(aboveZero.length).toBeGreaterThan(0);
    }

    // Reaching UP from below the window (row = 3 starts at y = 142, omitted when reachAbove = 0 at offset 0)
    const reachUpScene = clone(noMask);
    reachUpScene.grid.symbols = Array<string>(9).fill("sym.dot");
    const reachUp = drawScene(reachUpScene, 0).sprites.filter(
      (sp) =>
        sp.kind === "reels" &&
        sp.imageId === "sym-tall-1" &&
        sp.extra === true &&
        sp.transform.ty > 60 &&
        sp.transform.ty < 142,
    );
    expect(reachUp.length).toBeGreaterThan(0);

    // Shadow reach counted even when its symbol fits inside the cell (scale = 1)
    const shReach = clone(pocketTable);
    delete shReach.grid.maskId;
    shReach.layouts.landscape.safeArea = {
      x: 0,
      y: 0,
      width: 1600,
      height: 900,
    };
    shReach.layouts.landscape.placements["reel-area"] = place(0, 0);
    shReach.layouts.landscape.placements["reel-cells"] = place(0, 0);
    shReach.variants.push(
      variant("small-v", "small", 32, 32, { x: 16, y: 16 }),
      variant("huge-sh-v", "huge-sh", 240, 240, { x: 120, y: 120 }),
    );
    shReach.symbols = [
      {
        id: "small",
        name: "Small",
        assetId: "small",
        variantId: "small-v",
        shadow: { assetId: "huge-sh", variantId: "huge-sh-v" },
      },
    ];
    shReach.grid = {
      opening: { x: 64, y: 34, width: 150, height: 108 },
      columns: 3,
      rows: 3,
      symbols: Array<string>(9).fill("small"),
    };
    const hugeShadows = drawScene(shReach, 0).sprites.filter(
      (sp) => sp.kind === "symbolShadow" && sp.extra === true,
    );
    expect(hugeShadows.length).toBeGreaterThan(6);

    // 1-cell grid with 1 symbol and 32x160 shadow (reach 4 > period 3): present at both 0 and 0.00001
    const shortList = clone(pocketTable);
    shortList.layouts.landscape.safeArea = {
      x: 0,
      y: 0,
      width: 1600,
      height: 900,
    };
    shortList.layouts.landscape.placements["reel-area"] = place(0, 0);
    shortList.layouts.landscape.placements["reel-cells"] = place(0, 0);
    shortList.grid = {
      opening: { x: 100, y: 100, width: 32, height: 32 },
      columns: 1,
      rows: 1,
      symbols: ["one"],
    };
    shortList.variants.push(
      variant("one-v", "one", 32, 32, { x: 16, y: 16 }),
      variant("one-sh-v", "one-sh", 32, 160, { x: 16, y: 16 }),
    );
    shortList.symbols = [
      {
        id: "one",
        name: "One",
        assetId: "one",
        variantId: "one-v",
        shadow: { assetId: "one-sh", variantId: "one-sh-v" },
      },
    ];
    for (const offset of [0, 0.00001]) {
      const shAbove = drawScene(shortList, offset).sprites.filter(
        (sp) =>
          sp.kind === "symbolShadow" &&
          sp.extra === true &&
          sp.transform.ty < 100,
      );
      expect(shAbove.length).toBeGreaterThanOrEqual(4);
    }
  });

  it("draws a scene with hidden reels even when grid.symbols contains an unknown id", () => {
    const s = clone(pocketTable);
    s.grid.symbols[0] = "custom-art";
    s.layouts.landscape.placements["reel-cells"]!.visible = false;
    const drawn = drawScene(s);
    expect(drawn.sprites.length).toBe(16);
    expect(drawn.cells.length).toBe(15);
  });

  it("warns when upright reels have a skewed transform with equal axis lengths", () => {
    const s = clone(wholeGame);
    s.layouts.portrait!.placements["reels-group"]!.scaleX = 2;
    s.layouts.portrait!.placements["reels-group"]!.scaleY = 1;
    s.layouts.portrait!.placements["reels"]!.rotation = Math.PI / 4;

    const warnings = sceneWarnings(s);
    expect(
      warnings.some(
        (w) =>
          w.kind === "uneven-portrait-reels-scale" && w.elementId === "reels",
      ),
    ).toBe(true);
  });
});

describe("own-property lookups and unmasked stored symbol clipping", () => {
  it("ignores Object.prototype keys for elements and symbols named constructor and toString", () => {
    const s = clone(pocketTable);
    const frame = s.hierarchy.elements.find((e) => e.kind === "frame")!;
    const frameId = frame.id;
    frame.id = "constructor";
    const bg = s.hierarchy.elements.find((e) => e.kind === "background")!;
    const bgId = bg.id;
    bg.id = "toString";
    s.hierarchy.roots = s.hierarchy.roots.map((id) =>
      id === frameId ? "constructor" : id === bgId ? "toString" : id,
    );
    const reelArea = s.hierarchy.elements.find((e) => e.id === "reel-area")!;
    if ("children" in reelArea) {
      reelArea.children = reelArea.children.map((id) =>
        id === frameId ? "constructor" : id,
      );
    }
    s.layouts.landscape.placements["constructor"] =
      s.layouts.landscape.placements[frameId]!;
    delete s.layouts.landscape.placements[frameId];
    s.layouts.landscape.placements["toString"] =
      s.layouts.landscape.placements[bgId]!;
    delete s.layouts.landscape.placements[bgId];

    s.layouts.portrait = clone(s.layouts.landscape);
    s.variants.push(
      variant("ctor-sym-v", "ctor-sym", 40, 40, { x: 20, y: 20 }),
    );
    s.symbols = [
      {
        id: "constructor",
        name: "Ctor",
        assetId: "ctor-sym",
        variantId: "ctor-sym-v",
      },
    ];
    s.grid.symbols[0] = "constructor";
    s.looks = [
      {
        id: "alt",
        name: "Alt",
        pictures: {},
        portraitPictures: {},
        tints: {},
        symbols: [],
      },
    ];

    expect(() =>
      drawScene(s, 0, { layout: "portrait", look: "alt" }),
    ).not.toThrow();
    const drawn = drawScene(s, 0, { layout: "portrait", look: "alt" });
    expect(
      drawn.sprites.find((sp) => sp.elementId === "constructor")!.tint,
    ).toBe("#ffffff");
    expect(drawn.sprites.find((sp) => sp.elementId === "toString")!.tint).toBe(
      "#ffffff",
    );
    expect(sceneWarnings(s)).toEqual([]);
  });

  it("clips unmasked grids with listed symbols to the opening at rest, while leaving built-in grids unclipped", () => {
    const builtIn = clone(pocketTable);
    delete builtIn.grid.maskId;
    const builtInReels = drawScene(builtIn, 0).sprites.filter(
      (sp) => sp.kind === "reels",
    );
    for (const sp of builtInReels) {
      expect("clip" in sp).toBe(false);
    }

    const withStored = clone(builtIn);
    withStored.variants.push(
      variant("big-v", "big", 120, 120, { x: 60, y: 60 }),
      variant("big-sh-v", "big-sh", 160, 160, { x: 80, y: 80 }),
    );
    withStored.symbols = [
      {
        id: "big",
        name: "Big",
        assetId: "big",
        variantId: "big-v",
        shadow: { assetId: "big-sh", variantId: "big-sh-v" },
        scale: 1.5,
      },
    ];
    withStored.grid.symbols[0] = "big";
    const storedDrawn = drawScene(withStored, 0);
    const storedReels = storedDrawn.sprites.filter((sp) => sp.kind === "reels");
    const storedShadows = storedDrawn.sprites.filter(
      (sp) => sp.kind === "symbolShadow",
    );
    expect(storedShadows.length).toBeGreaterThan(0);
    for (const sp of [...storedReels, ...storedShadows]) {
      expect(sp.clip).toEqual({
        transform: { a: 1, b: 0, c: 0, d: 1, tx: 400, ty: 130 },
        size: { width: 800, height: 480 },
      });
    }
  });
});
