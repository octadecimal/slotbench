import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Clip, MotionDocument, Rig } from "@slotbench/motion";
import { BuiltScene, drawScene } from "@slotbench/scene";
import { describe, expect, it } from "vitest";
import {
  MOMENT_TIMING,
  momentPlan,
  normalizeMomentClipName,
} from "./index.js";

function loadWholeGameScene(): BuiltScene {
  const path = resolve(
    import.meta.dirname,
    "../../../shared/scene/fixtures/whole-game.json",
  );
  const raw = BuiltScene.parse(JSON.parse(readFileSync(path, "utf8")));
  const copy: BuiltScene = { ...raw };
  delete copy.animation;
  return BuiltScene.parse(copy);
}

function makeRig(scene: BuiltScene, target: Rig["target"]): Rig {
  let variantId: string | undefined;
  if (target.kind === "symbol") {
    variantId = scene.symbols?.find((s) => s.id === target.id)?.variantId;
  } else {
    const el = scene.hierarchy.elements.find((e) => e.id === target.id);
    if (el && "variantId" in el) {
      variantId = el.variantId;
    }
  }
  const variant =
    (variantId ? scene.variants.find((v) => v.id === variantId) : undefined) ??
    scene.variants[0];
  if (!variant) {
    throw new Error("Expected at least one variant in scene");
  }
  const { width, height } = variant.crop.output;
  return {
    target,
    variant,
    bones: [{ id: "root", name: "root", joint: { x: 10, y: 10 } }],
    parts: [
      {
        id: "body",
        pictureId: variant.id,
        region: { x: 0, y: 0, width, height },
        mesh: {
          vertices: [
            [0, 0, [["root", 1]]],
            [width, 0, [["root", 1]]],
            [0, height, [["root", 1]]],
          ],
          indices: [0, 1, 2],
        },
      },
    ],
  };
}

function makeMovement(
  id: string,
  name: string,
  target: Rig["target"],
  length = 600,
): Clip {
  return {
    kind: "movement",
    id,
    name,
    target,
    length,
    strength: 1,
    hold: 0,
    easing: "even",
    bones: [
      {
        boneId: "root",
        keys: [
          { at: 0, pose: [0, 0, 0, 1, 1] },
          { at: length, pose: [0, 0, 0.2, 1, 1] },
        ],
      },
    ],
  };
}

function makeEffect(
  id: string,
  name: string,
  place: { kind: "screen" } | { kind: "game" },
  length = 800,
): Clip {
  return {
    kind: "effect",
    id,
    name,
    place,
    length,
    recipe: {
      kind: "particles",
      emission: { kind: "burst", count: 8 },
      life: [400, 600],
      speed: [20, 40],
      angle: [0, Math.PI * 2],
      drag: 0.1,
      gravity: 0,
      spin: [-1, 1],
      size: [[0, 16]],
      opacity: [[0, 1]],
      color: [[0, 0xffcc00]],
      sprite: { kind: "shape", shape: "star" },
    },
  };
}

function makeSceneMotion(
  scene: BuiltScene,
  clips: Clip[],
  extraRigs: Rig[] = [],
): MotionDocument {
  const rigs = [...extraRigs];
  const seenTargets = new Set(
    rigs.map((r) => `${r.target.kind}:${r.target.id}`),
  );
  for (const clip of clips) {
    if (clip.kind !== "movement") continue;
    const key = `${clip.target.kind}:${clip.target.id}`;
    if (!seenTargets.has(key)) {
      seenTargets.add(key);
      rigs.push(makeRig(scene, clip.target));
    }
  }
  return { schemaVersion: 1, rigs, clips };
}

describe("momentPlan", () => {
  it("handles a scene with none of the usual clips", () => {
    const scene = loadWholeGameScene();
    const drawn = drawScene(scene, 0, { layout: "landscape", lighting: false });
    const shownSymbols = new Set(drawn.cells.map((c) => c.symbol));
    const motion = makeSceneMotion(scene, []);

    const idlePlan = momentPlan(scene, motion, "landscape", "idle");
    expect(idlePlan.plays).toHaveLength(0);
    expect(idlePlan.missing.length).toBeGreaterThanOrEqual(shownSymbols.size);

    const spinPlan = momentPlan(scene, motion, "landscape", "spin");
    expect(spinPlan.hasReels).toBe(true);
    expect(spinPlan.plays).toHaveLength(0);
    expect(
      spinPlan.missing.map((m) =>
        m.target.kind === "symbol" ? m.target.id : "",
      ),
    ).toEqual(expect.arrayContaining([...shownSymbols]));
    expect(spinPlan.durationMs).toBe(
      MOMENT_TIMING.spin.firstStopMs +
        (scene.grid.columns - 1) * MOMENT_TIMING.spin.stopStaggerMs +
        MOMENT_TIMING.endTailMs,
    );

    const landPlan = momentPlan(scene, motion, "landscape", "land");
    expect(landPlan.plays).toHaveLength(0);
    expect(landPlan.missing).toHaveLength(shownSymbols.size);

    const winPlan = momentPlan(scene, motion, "landscape", "win");
    expect(winPlan.plays).toHaveLength(0);
    expect(winPlan.winningPlaces).toHaveLength(Math.min(3, scene.grid.columns));
    expect(winPlan.missing).toHaveLength(1);
    expect(winPlan.missing[0]?.target.kind).toBe("symbol");

    const bigWinPlan = momentPlan(scene, motion, "landscape", "big win");
    expect(bigWinPlan.plays).toHaveLength(0);
    expect(bigWinPlan.sequence).toBeUndefined();
    expect(bigWinPlan.missing).toHaveLength(1);
    expect(bigWinPlan.missing[0]).toMatchObject({
      target: { kind: "scene" },
      clipName: "big win",
      isSequenceCreate: true,
    });
  });

  it("plans all five moments when all usual clips exist", () => {
    const scene = loadWholeGameScene();
    const drawn = drawScene(scene, 0, { layout: "landscape", lighting: false });
    const shownSymbols = (scene.symbols ?? []).filter((s) =>
      drawn.cells.some((c) => c.symbol === s.id),
    );
    const props = scene.hierarchy.elements.filter(
      (e) => e.kind !== "reels" && e.kind !== "group",
    );
    const firstProp = props[0];
    expect(firstProp).toBeDefined();

    const clips: Clip[] = [];
    for (const sym of shownSymbols) {
      clips.push(
        makeMovement(
          `idle-${sym.id}`,
          "idle",
          { kind: "symbol", id: sym.id },
          1000,
        ),
      );
      clips.push(
        makeMovement(
          `land-${sym.id}`,
          "land",
          { kind: "symbol", id: sym.id },
          400,
        ),
      );
      clips.push(
        makeMovement(
          `win-${sym.id}`,
          "win",
          { kind: "symbol", id: sym.id },
          700,
        ),
      );
    }
    if (firstProp) {
      clips.push(
        makeMovement(
          "prop-idle",
          "idle",
          { kind: "element", id: firstProp.id },
          1200,
        ),
      );
      clips.push(
        makeMovement(
          "prop-win",
          "cheer",
          { kind: "element", id: firstProp.id },
          900,
        ),
      );
    }
    clips.push(makeEffect("fx-sparkle", "sparkle", { kind: "game" }, 800));
    clips.push(makeEffect("fx-win", "win-burst", { kind: "screen" }, 1000));
    clips.push({
      kind: "sequence",
      id: "seq-big-win",
      name: "big win",
      length: 3000,
      blocks: [
        { id: "b1", clipId: "fx-win", start: 200, length: 1000 },
        ...(firstProp
          ? [{ id: "b2", clipId: "prop-win", start: 500, length: 900 }]
          : []),
      ],
      markers: [],
    });

    const motion = makeSceneMotion(scene, clips);

    const spinPlan = momentPlan(scene, motion, "landscape", "spin");
    expect(spinPlan.missing).toHaveLength(0);
    expect(spinPlan.plays).toHaveLength(drawn.cells.length);
    for (const entry of spinPlan.plays) {
      const col = entry.place?.column ?? 0;
      expect(entry.startMs).toBe(
        MOMENT_TIMING.spin.firstStopMs +
          col * MOMENT_TIMING.spin.stopStaggerMs,
      );
    }

    const landPlan = momentPlan(scene, motion, "landscape", "land");
    expect(landPlan.missing).toHaveLength(0);
    for (const entry of landPlan.plays) {
      const col = entry.place?.column ?? 0;
      expect(entry.startMs).toBe(col * MOMENT_TIMING.land.staggerMs);
    }

    const winPlan = momentPlan(scene, motion, "landscape", "win");
    expect(winPlan.missing).toHaveLength(0);
    expect(winPlan.usesGamePickedPlace).toBe(true);
    const sparklePlays = winPlan.plays.filter(
      (p) => p.clip.id === "fx-sparkle",
    );
    expect(sparklePlays).toHaveLength(3);
    expect(sparklePlays.map((p) => p.startMs)).toEqual([100, 220, 340]);
    const burstPlay = winPlan.plays.find((p) => p.clip.id === "fx-win");
    expect(burstPlay?.startMs).toBe(300);
    if (firstProp) {
      const propPlay = winPlan.plays.find(
        (p) => p.target.kind === "element" && p.target.id === firstProp.id,
      );
      expect(propPlay?.clip.id).toBe("prop-win");
      expect(propPlay?.startMs).toBe(300);
    }
    expect(winPlan.durationMs).toBe(1300 + MOMENT_TIMING.endTailMs);

    const bigWinPlan = momentPlan(scene, motion, "landscape", "big win");
    expect(bigWinPlan.sequence?.id).toBe("seq-big-win");
    expect(bigWinPlan.durationMs).toBe(3000);
    expect(bigWinPlan.missing).toHaveLength(0);
    expect(bigWinPlan.playRows.length).toBeGreaterThanOrEqual(1);
  });

  it("matches clip names from both sides: Win 2, win-sparkle, twin, Big_Win", () => {
    expect(normalizeMomentClipName("Win 2")).toBe("win");
    expect(normalizeMomentClipName("win-sparkle")).toBe("win sparkle");
    expect(normalizeMomentClipName("twin")).toBe("twin");
    expect(normalizeMomentClipName("Big_Win")).toBe("big win");

    const scene = loadWholeGameScene();
    const firstSym = scene.symbols?.[0];
    expect(firstSym).toBeDefined();
    if (!firstSym) return;

    const clips: Clip[] = [
      makeMovement(
        "sym-win2",
        "Win 2",
        { kind: "symbol", id: firstSym.id },
        600,
      ),
      makeEffect("fx-win-sparkle", "win-sparkle", { kind: "game" }, 700),
      makeEffect("fx-twin", "twin", { kind: "screen" }, 700),
      {
        kind: "sequence",
        id: "seq-big",
        name: "Big_Win",
        length: 2000,
        blocks: [{ id: "b1", clipId: "fx-win-sparkle", start: 0, length: 700 }],
        markers: [],
      },
    ];
    const motion = makeSceneMotion(scene, clips);

    const winPlan = momentPlan(scene, motion, "landscape", "win");
    expect(winPlan.plays.some((p) => p.clip.id === "sym-win2")).toBe(true);
    expect(winPlan.plays.some((p) => p.clip.id === "fx-win-sparkle")).toBe(
      true,
    );
    expect(winPlan.plays.some((p) => p.clip.id === "fx-twin")).toBe(false);

    const bigWinPlan = momentPlan(scene, motion, "landscape", "big win");
    expect(bigWinPlan.sequence?.id).toBe("seq-big");
  });

  it("treats unplayable clips as missing", () => {
    const scene = loadWholeGameScene();
    const drawn = drawScene(scene, 0, { layout: "landscape", lighting: false });
    const midSym = drawn.cells.find(
      (c) => c.column === 0 && c.row === 1,
    )?.symbol;
    expect(midSym).toBeDefined();
    if (!midSym) return;

    // Movement clip referencing a missing bone -> unplayable according to motionProblems.
    const brokenWin: Clip = {
      kind: "movement",
      id: "broken-win",
      name: "win",
      target: { kind: "symbol", id: midSym },
      length: 500,
      strength: 1,
      hold: 0,
      easing: "even",
      bones: [
        {
          boneId: "nonexistent-bone",
          keys: [{ at: 0, pose: [0, 0, 0, 1, 1] }],
        },
      ],
    };
    const motion = makeSceneMotion(
      scene,
      [brokenWin],
      [makeRig(scene, { kind: "symbol", id: midSym })],
    );
    const winPlan = momentPlan(scene, motion, "landscape", "win");
    expect(winPlan.plays.some((p) => p.clip.id === "broken-win")).toBe(false);
    expect(
      winPlan.missing.some(
        (m) => m.target.kind === "symbol" && m.target.id === midSym,
      ),
    ).toBe(true);
  });

  it("picks the winning symbol by most copies shown, breaking ties by scene order", () => {
    const base = loadWholeGameScene();
    const symA = base.symbols?.[0];
    const symB = base.symbols?.[1];
    expect(symA && symB).toBeTruthy();
    if (!symA || !symB) return;

    // Build a 3x3 grid where symB has 5 copies and symA has 4 copies -> symB wins.
    const sceneMoreB = BuiltScene.parse({
      ...base,
      grid: {
        ...base.grid,
        columns: 3,
        rows: 3,
        symbols: [
          symA.id, symB.id, symA.id,
          symB.id, symB.id, symA.id,
          symB.id, symA.id, symB.id,
        ],
      },
    });
    const motion = makeSceneMotion(sceneMoreB, [
      makeMovement("win-a", "win", { kind: "symbol", id: symA.id }),
      makeMovement("win-b", "win", { kind: "symbol", id: symB.id }),
    ]);
    expect(
      momentPlan(sceneMoreB, motion, "landscape", "win").winningSymbolId,
    ).toBe(symB.id);

    // Equal copies (4 each, with 1 of symC) -> symA comes first in scene.symbols.
    const symC = base.symbols?.[2] ?? symA;
    const sceneTie = BuiltScene.parse({
      ...base,
      grid: {
        ...base.grid,
        columns: 3,
        rows: 3,
        symbols: [
          symA.id, symB.id, symA.id,
          symB.id, symB.id, symA.id,
          symB.id, symA.id, symC.id,
        ],
      },
    });
    expect(
      momentPlan(sceneTie, motion, "landscape", "win").winningSymbolId,
    ).toBe(symA.id);
  });

  it("handles even rows, uneven rows, two reels, and no reels", () => {
    const base = loadWholeGameScene();
    const symA = base.symbols?.[0]?.id;
    expect(symA).toBeDefined();
    if (!symA) return;

    // Even rows (4 rows) -> middle row is upper of the two middle ones (index 1).
    const evenScene = BuiltScene.parse({
      ...base,
      grid: {
        ...base.grid,
        columns: 3,
        rows: 4,
        symbols: [
          symA, symA, symA, symA,
          symA, symA, symA, symA,
          symA, symA, symA, symA,
        ],
      },
    });
    const evenPlan = momentPlan(evenScene, undefined, "landscape", "win");
    expect(evenPlan.winningPlaces).toEqual([
      { column: 0, row: 1 },
      { column: 1, row: 1 },
      { column: 2, row: 1 },
    ]);

    // Two reels -> only 2 winning places.
    const twoReelScene = BuiltScene.parse({
      ...base,
      grid: {
        ...base.grid,
        columns: 2,
        rows: 3,
        symbols: [
          symA, symA, symA,
          symA, symA, symA,
        ],
      },
    });
    const twoReelPlan = momentPlan(twoReelScene, undefined, "landscape", "win");
    expect(twoReelPlan.winningPlaces).toEqual([
      { column: 0, row: 1 },
      { column: 1, row: 1 },
    ]);

    // No reels -> reels element hidden in this layout -> hasReels is false, winningPlaces is empty, spin/land have no plays or missing.
    const reelsEl = base.hierarchy.elements.find((e) => e.kind === "reels");
    expect(reelsEl).toBeDefined();
    if (!reelsEl) return;
    const reelsPlacement = base.layouts.landscape.placements[reelsEl.id];
    expect(reelsPlacement).toBeDefined();
    if (!reelsPlacement) return;
    const noReelsScene = BuiltScene.parse({
      ...base,
      layouts: {
        ...base.layouts,
        landscape: {
          ...base.layouts.landscape,
          placements: {
            ...base.layouts.landscape.placements,
            [reelsEl.id]: { ...reelsPlacement, visible: false },
          },
        },
      },
    });
    const noReelsWin = momentPlan(noReelsScene, undefined, "landscape", "win");
    expect(noReelsWin.hasReels).toBe(false);
    expect(noReelsWin.winningPlaces).toEqual([]);
    const noReelsSpin = momentPlan(
      noReelsScene,
      undefined,
      "landscape",
      "spin",
    );
    expect(noReelsSpin.hasReels).toBe(false);
    expect(noReelsSpin.missing).toEqual([]);
  });

  it("respects landscape and portrait layouts and builds longer missing lists", () => {
    const scene = loadWholeGameScene();
    const motion = makeSceneMotion(scene, []);
    const landIdle = momentPlan(scene, motion, "landscape", "idle");
    expect(landIdle.missing.length).toBeGreaterThan(5);

    if (scene.layouts.portrait) {
      const portIdle = momentPlan(scene, motion, "portrait", "idle");
      expect(portIdle.hasReels).toBe(true);
    }
  });
});
