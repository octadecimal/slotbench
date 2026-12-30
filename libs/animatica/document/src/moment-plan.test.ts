import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Clip, MotionDocument, Rig } from "@slotbench/motion";
import { BuiltScene, drawScene } from "@slotbench/scene";
import { describe, expect, it } from "vitest";
import {
  momentCellState,
  momentIdleAllowed,
  momentPlan,
  momentRowIsLit,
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
      1100 + (scene.grid.columns - 1) * 280 + 300,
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
      expect(entry.startMs).toBe(1100 + col * 280);
    }

    const landPlan = momentPlan(scene, motion, "landscape", "land");
    expect(landPlan.missing).toHaveLength(0);
    for (const entry of landPlan.plays) {
      const col = entry.place?.column ?? 0;
      expect(entry.startMs).toBe(col * 160);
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
    expect(winPlan.durationMs).toBe(1600);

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
          symA.id,
          symB.id,
          symA.id,
          symB.id,
          symB.id,
          symA.id,
          symB.id,
          symA.id,
          symB.id,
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
          symA.id,
          symB.id,
          symA.id,
          symB.id,
          symB.id,
          symA.id,
          symB.id,
          symA.id,
          symC.id,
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
          symA,
          symA,
          symA,
          symA,
          symA,
          symA,
          symA,
          symA,
          symA,
          symA,
          symA,
          symA,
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
        symbols: [symA, symA, symA, symA, symA, symA],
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

  it("respects landscape and portrait layouts, hides portrait-hidden elements, and checks literal timing numbers", () => {
    const base = loadWholeGameScene();
    const elA = base.hierarchy.elements.find((e) => e.kind !== "reels");
    expect(elA).toBeDefined();
    if (!elA) return;
    const symA = base.symbols?.[0]?.id;
    expect(symA).toBeDefined();
    if (!symA) return;

    const motion = makeSceneMotion(base, [
      makeMovement("el-cheer", "cheer", { kind: "element", id: elA.id }, 500),
      makeMovement("sym-land", "land", { kind: "symbol", id: symA }, 400),
    ]);

    // Check literal timing numbers (not imported from MOMENT_TIMING).
    const spinPlan = momentPlan(base, motion, "landscape", "spin");
    expect(spinPlan.reelStopMs.slice(0, 3)).toEqual([1100, 1380, 1660]);
    const lastStop = spinPlan.reelStopMs[spinPlan.reelStopMs.length - 1] ?? 0;
    const maxPlayEnd = Math.max(
      lastStop,
      ...spinPlan.plays.map((p) => p.startMs + p.lengthMs),
    );
    expect(spinPlan.durationMs).toBe(maxPlayEnd + 300);

    const landPlan = momentPlan(base, motion, "landscape", "land");
    const landMaxEnd = Math.max(
      0,
      ...landPlan.plays.map((p) => p.startMs + p.lengthMs),
    );
    expect(landPlan.durationMs).toBe(landMaxEnd + 300);

    // Hide elA in Portrait only -> Landscape includes elA, Portrait excludes elA.
    const portraitLayout = base.layouts.portrait ?? base.layouts.landscape;
    const elPlacement = portraitLayout.placements[elA.id];
    expect(elPlacement).toBeDefined();
    if (!elPlacement) return;
    const hiddenInPortrait = BuiltScene.parse({
      ...base,
      layouts: {
        ...base.layouts,
        portrait: {
          ...portraitLayout,
          placements: {
            ...portraitLayout.placements,
            [elA.id]: { ...elPlacement, visible: false },
          },
        },
      },
    });
    const landWin = momentPlan(hiddenInPortrait, motion, "landscape", "win");
    const portWin = momentPlan(hiddenInPortrait, motion, "portrait", "win");
    expect(
      landWin.plays.some(
        (p) => p.target.kind === "element" && p.target.id === elA.id,
      ),
    ).toBe(true);
    expect(
      portWin.plays.some(
        (p) => p.target.kind === "element" && p.target.id === elA.id,
      ),
    ).toBe(false);
    expect(
      portWin.missing.some(
        (m) => m.target.kind === "element" && m.target.id === elA.id,
      ),
    ).toBe(false);
  });

  it("matches contains-big-win fallback sequence when no exact big win sequence exists", () => {
    const scene = loadWholeGameScene();
    const symA = scene.symbols?.[0]?.id;
    expect(symA).toBeDefined();
    if (!symA) return;
    const winClip = makeMovement(
      "sym-win",
      "win",
      { kind: "symbol", id: symA },
      600,
    );
    const seq: Clip = {
      kind: "sequence",
      id: "mega-bw",
      name: "mega big win celebration",
      length: 2800,
      markers: [],
      blocks: [
        {
          id: "b1",
          clipId: "sym-win",
          start: 0,
          length: 600,
          place: { kind: "game" },
        },
      ],
    };
    const motion = makeSceneMotion(scene, [winClip, seq]);
    const bigWin = momentPlan(scene, motion, "landscape", "big win");
    expect(bigWin.sequence?.id).toBe("mega-bw");
    expect(bigWin.durationMs).toBe(2800);
  });

  it("enforces 1500 ms minimum duration for win and big win even without clips", () => {
    const scene = loadWholeGameScene();
    const emptyWin = momentPlan(scene, undefined, "landscape", "win");
    expect(emptyWin.durationMs).toBe(1500);

    const emptyBigWin = momentPlan(scene, undefined, "landscape", "big win");
    expect(emptyBigWin.durationMs).toBe(1500);
  });

  it("computes single-answer momentCellState, momentIdleAllowed, and gap-aware momentRowIsLit", () => {
    const scene = loadWholeGameScene();
    const symA = scene.symbols?.[0]?.id;
    const symB = scene.symbols?.[1]?.id;
    const elA = scene.hierarchy.elements.find((e) => e.kind !== "reels");
    expect(symA && symB && elA).toBeTruthy();
    if (!symA || !symB || !elA) return;

    const winClip = makeMovement(
      "sym-win",
      "win",
      { kind: "symbol", id: symA },
      400,
    );
    const cheerClip = makeMovement(
      "el-cheer",
      "cheer",
      { kind: "element", id: elA.id },
      250,
    );
    const sceneIdle = makeEffect("fx-idle", "idle", { kind: "screen" }, 1000);
    const otherFx = makeEffect("fx-coin", "coin", { kind: "screen" }, 500);
    const bwSeq: Clip = {
      kind: "sequence",
      id: "bw-1",
      name: "big win",
      length: 2500,
      markers: [],
      blocks: [
        { id: "b1", clipId: "el-cheer", start: 0, length: 250 },
        { id: "b2", clipId: "el-cheer", start: 1800, length: 250 },
        { id: "b3", clipId: "fx-coin", start: 200, length: 500 },
      ],
    };
    const motion = makeSceneMotion(scene, [
      winClip,
      cheerClip,
      sceneIdle,
      otherFx,
      bwSeq,
    ]);

    const winPlan = momentPlan(scene, motion, "landscape", "win");
    const winPlace = winPlan.winningPlaces[1];
    expect(winPlace).toBeDefined();
    if (!winPlace) return;

    // Before staggered clip at col 1 (120ms): winning place STILL shows winner, framed, not idle.
    const before = momentCellState(
      winPlan,
      50,
      { column: winPlace.column, row: winPlace.row, symbolId: symB },
      false,
    );
    expect(before.symbolId).toBe(winPlan.winningSymbolId);
    expect(before.mode.kind).toBe("resting");
    expect(before.framed).toBe(true);
    expect(before.dimmed).toBe(false);
    expect(
      momentIdleAllowed(
        winPlan,
        50,
        { kind: "symbol", id: symB, position: winPlace },
        "idle-clip",
        symB,
        false,
      ),
    ).toBe(false);

    // During clip (200ms): playing.
    const during = momentCellState(
      winPlan,
      200,
      { column: winPlace.column, row: winPlace.row, symbolId: symB },
      false,
    );
    expect(during.mode.kind).toBe("playing");

    // After clip ends (1300ms, still before 1500ms end): STILL winner resting, NOT idle.
    const afterClip = momentCellState(
      winPlan,
      1300,
      { column: winPlace.column, row: winPlace.row, symbolId: symB },
      false,
    );
    expect(afterClip.symbolId).toBe(winPlan.winningSymbolId);
    expect(afterClip.mode.kind).toBe("resting");
    expect(afterClip.framed).toBe(true);

    // Non-winning cell is dimmed and free for idle.
    const nonWin = momentCellState(
      winPlan,
      200,
      { column: 0, row: winPlace.row === 0 ? 1 : 0, symbolId: symB },
      false,
    );
    expect(nonWin.symbolId).toBe(symB);
    expect(nonWin.dimmed).toBe(true);
    expect(nonWin.framed).toBe(false);
    expect(nonWin.mode.kind).toBe("idle");

    // When done: back to own symbol and idle.
    const doneState = momentCellState(
      winPlan,
      1600,
      { column: winPlace.column, row: winPlace.row, symbolId: symB },
      true,
    );
    expect(doneState.symbolId).toBe(symB);
    expect(doneState.mode.kind).toBe("idle");
    expect(doneState.framed).toBe(false);
    expect(doneState.dimmed).toBe(false);

    // Big win: unrelated scene idle stays allowed; row with two separated blocks is NOT lit in the gap (900ms).
    const bwPlan = momentPlan(scene, motion, "landscape", "big win");
    expect(
      momentIdleAllowed(
        bwPlan,
        300,
        { kind: "scene" },
        "fx-idle",
        undefined,
        false,
      ),
    ).toBe(true);
    const cheerRow = bwPlan.playRows.find((r) => r.clip.id === "el-cheer");
    expect(cheerRow).toBeDefined();
    if (!cheerRow) return;
    expect(cheerRow.intervals).toEqual([
      { startMs: 0, endMs: 250 },
      { startMs: 1800, endMs: 2050 },
    ]);
    expect(momentRowIsLit(cheerRow, 100, false, false, true)).toBe(true);
    expect(momentRowIsLit(cheerRow, 100, false, false, false)).toBe(true);
    expect(momentRowIsLit(cheerRow, 900, false, false, true)).toBe(false);
    expect(momentRowIsLit(cheerRow, 1900, false, false, true)).toBe(true);
    expect(momentRowIsLit(cheerRow, 100, false, true, true)).toBe(false);
    expect(momentRowIsLit(cheerRow, 100, true, false, true)).toBe(true);
    expect(momentRowIsLit(cheerRow, 100, true, false, false)).toBe(false);

    // Idle moment leaves every reel cell free for its own idle clip (never marked "playing" / occupied).
    const idlePlan = momentPlan(scene, motion, "landscape", "idle");
    expect(
      momentCellState(idlePlan, 500, { column: 0, row: 1, symbolId: symA }),
    ).toEqual({
      symbolId: symA,
      mode: { kind: "idle" },
      dimmed: false,
      framed: false,
    });
  });

  it("matches win effects only by first word (win, wins, sparkle, sparkles) and applies resolveTargetName", () => {
    const scene = loadWholeGameScene();
    const elA = scene.hierarchy.elements.find((e) => e.kind !== "reels");
    expect(elA).toBeDefined();
    if (!elA) return;

    const motion = makeSceneMotion(scene, [
      makeEffect("fx-win-sparkle", "win-sparkle", { kind: "screen" }, 500),
      makeEffect("fx-sparkle-burst", "sparkle burst", { kind: "screen" }, 500),
      makeEffect("fx-wind", "wind", { kind: "screen" }, 500),
      makeEffect("fx-winter", "winter", { kind: "screen" }, 500),
      makeEffect("fx-winner", "winner", { kind: "screen" }, 500),
    ]);

    const winPlan = momentPlan(scene, motion, "landscape", "win", {
      resolveTargetName: (key, rawName) =>
        key === `element:${elA.id}` ? `Spin button, ${rawName}` : rawName,
    });
    const playedIds = new Set(winPlan.plays.map((p) => p.clip.id));
    expect(playedIds.has("fx-win-sparkle")).toBe(true);
    expect(playedIds.has("fx-sparkle-burst")).toBe(true);
    expect(playedIds.has("fx-wind")).toBe(false);
    expect(playedIds.has("fx-winter")).toBe(false);
    expect(playedIds.has("fx-winner")).toBe(false);

    const idlePlan = momentPlan(scene, motion, "landscape", "idle", {
      resolveTargetName: (key, rawName) =>
        key === `element:${elA.id}` ? `Spin button, ${rawName}` : rawName,
    });
    const missingEl = idlePlan.missing.find(
      (m) => m.target.kind === "element" && m.target.id === elA.id,
    );
    expect(missingEl?.target.kind === "element" && missingEl.target.name).toBe(
      `Spin button, ${elA.name}`,
    );
  });
});
