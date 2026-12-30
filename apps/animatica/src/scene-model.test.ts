import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  computeSizes,
  type DocumentProblem,
  type DocumentState,
} from "@slotbench/animatica-document";
import {
  motionChecksum,
  problems as motionProblems,
  readMotion,
  type MotionDocument,
} from "@slotbench/motion";
import { BuiltScene } from "@slotbench/scene";
import { ESLint } from "eslint";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  analyzeScene,
  clipCertainlyStill,
  elementMoves,
  placeTagRects,
  resolveDisplayNames,
} from "./scene-model.ts";

const sampleRoot = resolve(import.meta.dirname, "../sample");

const manifestSchema = z.object({
  images: z.record(
    z.string(),
    z.object({ levels: z.tuple([z.object({ file: z.string() })]) }),
  ),
});

async function loadSampleState(options?: {
  readonly motion?: MotionDocument | undefined;
  readonly mutateMotion?: (m: MotionDocument) => MotionDocument;
  readonly checksumOverride?: string;
  readonly extraProblems?: readonly DocumentProblem[];
}): Promise<DocumentState> {
  const sceneRaw: unknown = JSON.parse(
    readFileSync(resolve(sampleRoot, "scene/scene.json"), "utf8"),
  );
  const scene = BuiltScene.parse(sceneRaw);
  const manifestRaw = manifestSchema.parse(
    JSON.parse(
      readFileSync(resolve(sampleRoot, "assets/manifest.json"), "utf8"),
    ),
  );
  const pictureFiles = Object.fromEntries(
    Object.entries(manifestRaw.images).map(([id, entry]) => [
      id,
      { file: entry.levels[0].file, bytes: 1024 },
    ]),
  );

  let motion: MotionDocument | undefined;
  let checksum: string | undefined;
  if (options && "motion" in options) {
    motion = options.motion;
    if (motion) checksum = await motionChecksum(motion);
  } else if (scene.animation) {
    const file = `motion-${scene.animation.motion.slice(0, 8)}.json`;
    const motionRaw: unknown = JSON.parse(
      readFileSync(resolve(sampleRoot, "scene", file), "utf8"),
    );
    motion = readMotion(motionRaw);
    if (options?.mutateMotion) {
      motion = options.mutateMotion(structuredClone(motion));
    }
    checksum = options?.checksumOverride ?? (await motionChecksum(motion));
  }

  const nextScene: BuiltScene =
    motion === undefined
      ? (() => {
          const copy: BuiltScene = { ...scene };
          delete copy.animation;
          return copy;
        })()
      : options?.checksumOverride !== undefined
        ? scene
        : {
            ...scene,
            animation: {
              ...(scene.animation ?? {
                motion: checksum ?? "",
                pictures: [],
                fitted: [],
              }),
              motion: checksum ?? "",
            },
          };

  const baseProblems: DocumentProblem[] = [
    ...motionProblems(
      nextScene,
      motion && checksum ? { document: motion, checksum } : undefined,
    ),
    ...(options?.extraProblems ?? []),
  ];

  return {
    scene: nextScene,
    motion,
    committedMotion: motion,
    previousMotion: undefined,
    undoDepth: 0,
    motionChecksum: checksum,
    revision: "rev-test",
    title: "Starlight Meadow",
    saveState: { status: "saved" },
    canUndo: false,
    canRedo: false,
    pictureFiles,
    framesRecords: {},
    pendingRebuilds: [],
    sizes: computeSizes(nextScene, motion, pictureFiles),
    problems: baseProblems,
  };
}

describe("scene-model", () => {
  test("lists every element in Scenaria front-to-back order with symbols under Reels", async () => {
    const state = await loadSampleState();
    const analysis = analyzeScene(state, "landscape");

    expect(analysis.motionUnusable).toBeUndefined();
    expect(analysis.items.map((item) => item.name)).toEqual([
      "The scene",
      "Meadow flowers",
      "Pip the fox",
      "Hanging lantern",
      "Stone signpost",
      "Reel frame",
      "Reel glass",
      "Golden crown",
      "Firefly jar",
      "Star crystal",
      "Night berry",
      "Oak acorn",
      "Reel panel",
      "Night meadow",
    ]);

    expect(analysis.realItems).toHaveLength(13);
    expect(analysis.movingCount).toBe(5);
    expect(analysis.stillCount).toBe(8);
    expect(analysis.hasAnyPlayableIdle).toBe(true);
    expect(analysis.brokenClips).toHaveLength(0);

    // Verify all four clip kinds exist in the sample document.
    const kinds = new Set(state.motion?.clips.map((c) => c.kind));
    expect(kinds).toEqual(
      new Set(["movement", "effect", "frames", "sequence"]),
    );
  });

  test("element with only broken clips counts as still in one unified moves rule while keeping clip count and warning", async () => {
    const state = await loadSampleState({
      mutateMotion(m) {
        // Keep only one broken clip on guardian (two missing track bones).
        m.clips = m.clips.filter(
          (c) =>
            !(
              c.kind === "movement" &&
              c.target.kind === "element" &&
              c.target.id === "guardian" &&
              c.id === "guardian-idle"
            ),
        );
        const cheer = m.clips.find((c) => c.id === "guardian-cheer");
        if (cheer?.kind === "movement") {
          cheer.bones.push(
            { boneId: "ghost-arm", keys: [{ at: 0, pose: [0, 0, 0, 1, 1] }] },
            { boneId: "ghost-hat", keys: [{ at: 0, pose: [0, 0, 0, 1, 1] }] },
          );
        }
        return m;
      },
    });
    const analysis = analyzeScene(state, "landscape");
    const guardian = analysis.itemByKey("element:guardian");
    expect(guardian).toBeDefined();
    if (!guardian) return;
    expect(guardian.moves).toBe(false);
    expect(elementMoves(guardian)).toBe(false);
    expect(guardian.clipCount).toBe(1);
    expect(guardian.hasBrokenClip).toBe(true);
    expect(guardian.brokenClips[0]?.problems).toHaveLength(2);
    // Moving count drops from 5 to 4; still count rises from 8 to 9.
    expect(analysis.movingCount).toBe(4);
    expect(analysis.stillCount).toBe(9);
    // Working idle clips on other elements stay playable.
    expect(analysis.playableIdleClipIds.has("lantern-idle")).toBe(true);
    expect(analysis.playableIdleClipIds.has("crown-idle")).toBe(true);
    expect(analysis.playableIdleClipIds.has("scene-fireflies")).toBe(true);
  });

  test("unusable motion file marks scene at rest with one scene-level problem", async () => {
    const state = await loadSampleState({
      checksumOverride: "f".repeat(64),
    });
    const analysis = analyzeScene(state, "landscape");
    expect(analysis.motionUnusable?.code).toBe("wrong-checksum");
    expect(analysis.movingCount).toBe(0);
    expect(analysis.hasAnyPlayableIdle).toBe(false);
    expect(analysis.playableIdleClipIds.size).toBe(0);
  });

  test("still scene has zero moving elements and no playable idle clips", async () => {
    const state = await loadSampleState({ motion: undefined });
    const analysis = analyzeScene(state, "landscape");
    expect(analysis.motionUnusable).toBeUndefined();
    expect(analysis.movingCount).toBe(0);
    expect(analysis.stillCount).toBe(13);
    expect(analysis.hasAnyPlayableIdle).toBe(false);
  });

  test("portrait layout tracks elements not shown in portrait while keeping them in the list", async () => {
    const state = await loadSampleState();
    const landscape = analyzeScene(state, "landscape");
    const portrait = analyzeScene(state, "portrait");
    expect(landscape.itemByKey("element:signpost")?.inLayout).toBe(true);
    expect(portrait.itemByKey("element:signpost")?.inLayout).toBe(false);
    expect(
      portrait.hitBoxes.some((h) => h.item.key === "element:signpost"),
    ).toBe(false);
    expect(portrait.items.some((item) => item.key === "element:signpost")).toBe(
      true,
    );
  });

  test("disambiguates repeated element names from scene hierarchy and numbers indistinguishable duplicates", () => {
    const pocketRoot = resolve(
      import.meta.dirname,
      "../../../libs/mechanaria/games/pocket-lines",
    );
    const pocketScene = BuiltScene.parse(
      JSON.parse(readFileSync(resolve(pocketRoot, "scene/scene.json"), "utf8")),
    );
    const motionSha = pocketScene.animation?.motion;
    const pocketMotion = motionSha
      ? readMotion(
          JSON.parse(
            readFileSync(
              resolve(pocketRoot, `scene/motion-${motionSha.slice(0, 8)}.json`),
              "utf8",
            ),
          ),
        )
      : undefined;
    const pocketState: DocumentState = {
      scene: pocketScene,
      motion: pocketMotion,
      committedMotion: pocketMotion,
      previousMotion: undefined,
      undoDepth: 0,
      motionChecksum: motionSha,
      revision: "rev-pocket",
      title: "Pocket Lines",
      saveState: { status: "saved" },
      canUndo: false,
      canRedo: false,
      pictureFiles: {},
      framesRecords: {},
      pendingRebuilds: [],
      sizes: computeSizes(pocketScene, pocketMotion, {}),
      problems: [],
    };
    const analysis = analyzeScene(pocketState, "landscape");
    expect(analysis.movingCount).toBe(3);
    expect(analysis.stillCount).toBe(11);
    expect(analysis.hasAnyPlayableIdle).toBe(false);
    expect(analysis.itemByKey("scene")?.clipCount).toBe(2);
    expect(analysis.itemByKey("element:spin-face")?.moves).toBe(true);
    expect(analysis.itemByKey("element:spin-face")?.clipCount).toBe(1);
    expect(analysis.itemByKey("symbol:cherry")?.moves).toBe(true);
    expect(analysis.itemByKey("symbol:cherry")?.clipCount).toBe(2);
    expect(analysis.itemByKey("symbol:lemon")?.moves).toBe(true);
    expect(analysis.itemByKey("symbol:lemon")?.clipCount).toBe(2);
    expect(analysis.itemByKey("element:bet-minus-face")?.moves).toBe(false);
    expect(analysis.items.map((item) => item.name)).toEqual([
      "The scene",
      "Spin button, face",
      "Bet minus, face",
      "Bet plus, face",
      "Balance readout, label",
      "Balance readout, value",
      "Bet readout, label",
      "Bet readout, value",
      "Win readout, label",
      "Win readout, value",
      "win outlines",
      "reel frame",
      "Cherry",
      "Lemon",
      "table",
    ]);
    // Stored scene names stay completely untouched.
    expect(
      pocketScene.hierarchy.elements.find((e) => e.id === "spin-face")?.name,
    ).toBe("face");

    // Fallback numbering in list order when no parent structure distinguishes duplicates.
    const fallback = resolveDisplayNames([
      { key: "a", rawName: "face", ancestors: [] },
      { key: "b", rawName: "unique", ancestors: ["panel"] },
      { key: "c", rawName: "face", ancestors: [] },
      { key: "d", rawName: "gem", ancestors: ["hud"] },
      { key: "e", rawName: "gem", ancestors: ["hud"] },
    ]);
    expect(fallback.get("a")).toBe("face 1");
    expect(fallback.get("b")).toBe("unique");
    expect(fallback.get("c")).toBe("face 2");
    expect(fallback.get("d")).toBe("gem 1");
    expect(fallback.get("e")).toBe("gem 2");
  });

  test("places stage tags outside elements, away from faces, without overlap or leaving the scene", () => {
    const stage = { width: 382, height: 215 };
    const foxRect = { x: 12, y: 80, width: 70, height: 110 };
    const neighborRect = { x: 20, y: 74, width: 60, height: 90 };
    const placed = placeTagRects(
      stage,
      [
        {
          key: "fox",
          elementKind: "prop",
          elementRect: foxRect,
          tagSize: { width: 92, height: 18 },
          priority: 2,
        },
        {
          key: "neighbor",
          elementKind: "prop",
          elementRect: neighborRect,
          tagSize: { width: 220, height: 18 },
          priority: 1,
        },
      ],
      [
        { key: "fox", rect: foxRect },
        { key: "neighbor", rect: neighborRect },
      ],
    );
    const foxPos = placed.get("fox");
    const neighborPos = placed.get("neighbor");
    expect(foxPos).toBeDefined();
    expect(neighborPos).toBeDefined();
    if (!foxPos || !neighborPos) return;

    // Fox tag sits completely outside both prop boxes (never covering either figure's face).
    const overlapsFox =
      foxPos.x < foxRect.x + foxRect.width &&
      foxPos.x + 92 > foxRect.x &&
      foxPos.y < foxRect.y + foxRect.height &&
      foxPos.y + 18 > foxRect.y;
    const overlapsNeighbor =
      foxPos.x < neighborRect.x + neighborRect.width &&
      foxPos.x + 92 > neighborRect.x &&
      foxPos.y < neighborRect.y + neighborRect.height &&
      foxPos.y + 18 > neighborRect.y;
    expect(overlapsFox).toBe(false);
    expect(overlapsNeighbor).toBe(false);
    // Neither tag leaves the scene bounds.
    expect(foxPos.x).toBeGreaterThanOrEqual(0);
    expect(foxPos.x + 92).toBeLessThanOrEqual(stage.width);
    expect(neighborPos.x).toBeGreaterThanOrEqual(0);
    expect(neighborPos.x + 220).toBeLessThanOrEqual(stage.width);
    expect(neighborPos.y).toBeGreaterThanOrEqual(0);
    expect(neighborPos.y + 18).toBeLessThanOrEqual(stage.height);
    // Tags do not overlap each other.
    const overlap =
      foxPos.x < neighborPos.x + 220 &&
      foxPos.x + 92 > neighborPos.x &&
      foxPos.y < neighborPos.y + 18 &&
      foxPos.y + 18 > neighborPos.y;
    expect(overlap).toBe(false);
  });

  test("includes built-in provisional symbols used by mixed grids alongside stored symbols", async () => {
    const state = await loadSampleState();
    const mixedScene = structuredClone(state.scene);
    mixedScene.grid.symbols[0] = "sun";
    const analysis = analyzeScene({ ...state, scene: mixedScene }, "landscape");
    const sun = analysis.itemByKey("symbol:sun");
    expect(sun).toBeDefined();
    expect(sun?.name).toBe("Sun");
    expect(sun?.thumbnailProvisional).toBe("sun");
    expect(sun?.copiesInView).toBe(1);
    expect(analysis.hitBoxes.some((h) => h.item.key === "symbol:sun")).toBe(
      true,
    );
  });

  test("prefers specific unreadable-motion problem over missing-document and retains orphan target problems", async () => {
    // 1. Parse error in store produces both missing-document and unreadable-motion; specific store message wins.
    const parseErrState = await loadSampleState({
      motion: undefined,
      extraProblems: [
        {
          code: "missing-document",
          source: "scene",
          path: ["animation", "motion"],
          message: "The animation file is missing.",
        },
        {
          code: "unreadable-motion",
          source: "store",
          path: ["animation", "motion"],
          message: "Unexpected token } in motion JSON at line 4.",
        },
      ],
    });
    const parseAnalysis = analyzeScene(parseErrState, "landscape");
    expect(parseAnalysis.motionUnusable?.code).toBe("unreadable-motion");
    expect(parseAnalysis.motionUnusable?.message).toBe(
      "Unexpected token } in motion JSON at line 4.",
    );

    // 2. Clip targeting an element ("gone") that is not in the scene stays in brokenClips and is never dropped.
    const orphanState = await loadSampleState({
      mutateMotion(m) {
        const lantern = m.clips.find((c) => c.id === "lantern-idle");
        if (lantern?.kind === "movement") {
          lantern.target = { kind: "element", id: "gone" };
        }
        return m;
      },
    });
    const orphanAnalysis = analyzeScene(orphanState, "landscape");
    expect(
      orphanAnalysis.brokenClips.some(
        (b) => b.status.clip.id === "lantern-idle",
      ),
    ).toBe(true);
    // Every problem in doc.problems must be accounted for by displayed warnings.
    const shownProblemCount =
      orphanAnalysis.brokenClips.reduce(
        (sum, b) => sum + b.status.problems.length,
        0,
      ) + orphanAnalysis.unattachedProblems.length;
    expect(shownProblemCount).toBe(orphanState.problems.length);
  });

  test("Group 3: clipCertainlyStill does not assume an unknown clip kind is a sequence", async () => {
    const state = await loadSampleState();
    const drawable = {
      ...state.scene,
      variants: state.scene.variants.map((v) => ({
        ...v,
        crop: { ...v.crop },
      })),
    };
    const futureClip = {
      kind: "orbit",
      id: "future-orbit",
      name: "orbit",
    };
    expect(
      clipCertainlyStill(
        drawable,
        "landscape",
        "ready",
        new Set<string>(),
        [],
        state.motion ?? { schemaVersion: 1, rigs: [], clips: [] },
        futureClip,
      ),
    ).toBe(false);
  });

  test("Blocker 2: clipCertainlyStill does not overflow the stack on self-referencing or mutually cyclic sequences", async () => {
    const state = await loadSampleState();
    const drawable = {
      ...state.scene,
      variants: state.scene.variants.map((v) => ({
        ...v,
        crop: { ...v.crop },
      })),
    };
    const baseMotion = state.motion ?? {
      schemaVersion: 1 as const,
      rigs: [],
      clips: [],
    };
    const selfSeq = {
      kind: "sequence" as const,
      id: "big-win",
      name: "big win",
      length: 2600,
      blocks: [
        { id: "b-self", clipId: "big-win", start: 0, length: 500 },
        { id: "b-ok", clipId: "guardian-cheer", start: 200, length: 900 },
      ],
      markers: [],
    };
    const seqA = {
      kind: "sequence" as const,
      id: "seq-a",
      name: "seq a",
      length: 2600,
      blocks: [
        { id: "ba-1", clipId: "seq-b", start: 0, length: 500 },
        { id: "ba-2", clipId: "guardian-cheer", start: 200, length: 900 },
      ],
      markers: [],
    };
    const seqB = {
      kind: "sequence" as const,
      id: "seq-b",
      name: "seq b",
      length: 2600,
      blocks: [{ id: "bb-1", clipId: "seq-a", start: 0, length: 500 }],
      markers: [],
    };
    const cyclicMotion = {
      ...baseMotion,
      clips: [
        ...baseMotion.clips.filter((c) => c.id !== "big-win"),
        selfSeq,
        seqA,
        seqB,
      ],
    };
    const drawnEls = new Set(["guardian"]);
    expect(
      clipCertainlyStill(
        drawable,
        "landscape",
        undefined,
        drawnEls,
        [],
        cyclicMotion,
        selfSeq,
      ),
    ).toBe(false);
    expect(
      clipCertainlyStill(
        drawable,
        "landscape",
        undefined,
        drawnEls,
        [],
        cyclicMotion,
        seqA,
      ),
    ).toBe(false);
    // seqB has only a faulty nested sequence block and no direct playable blocks -> still (never walks into seqA)
    expect(
      clipCertainlyStill(
        drawable,
        "landscape",
        undefined,
        drawnEls,
        [],
        cyclicMotion,
        seqB,
      ),
    ).toBe(true);
  });

  test("invalidates rest scene cache when shallow-copied scene swaps symbol definitions", async () => {
    const state1 = await loadSampleState();
    const analysis1 = analyzeScene(state1, "landscape");
    const symbols = state1.scene.symbols;
    expect(symbols).toBeDefined();
    if (!symbols) return;
    const firstSym = symbols[0];
    const secondSym = symbols[1];
    expect(firstSym).toBeDefined();
    expect(secondSym).toBeDefined();
    if (!firstSym || !secondSym) return;
    const beforeThumb = analysis1.itemByKey(
      `symbol:${firstSym.id}`,
    )?.thumbnailId;
    const secondThumb = analysis1.itemByKey(
      `symbol:${secondSym.id}`,
    )?.thumbnailId;
    expect(beforeThumb).toBeDefined();
    expect(secondThumb).toBeDefined();
    expect(beforeThumb).not.toBe(secondThumb);

    const swappedSymbols = [
      { ...secondSym, id: firstSym.id, name: firstSym.name },
      { ...firstSym, id: secondSym.id, name: secondSym.name },
      ...symbols.slice(2),
    ];
    const state2: DocumentState = {
      ...state1,
      scene: { ...state1.scene, symbols: swappedSymbols },
    };
    const analysis2 = analyzeScene(state2, "landscape");
    expect(analysis2.itemByKey(`symbol:${firstSym.id}`)?.thumbnailId).toBe(
      secondThumb,
    );
  });
});

describe("lint boundary for pixi.js and @slotbench/motion/pixi", () => {
  test("refuses importing pixi.js and @slotbench/motion/pixi outside src/live-picture.ts", async () => {
    const appRoot = resolve(import.meta.dirname, "..");
    const eslint = new ESLint({
      cwd: appRoot,
      overrideConfigFile: resolve(appRoot, "eslint.config.mjs"),
    });
    const [badPixi] = await eslint.lintText(
      'import { Application } from "pixi.js"; export const a = Application;\n',
      { filePath: resolve(appRoot, "src/views/scene/stage.tsx") },
    );
    expect(
      badPixi?.messages.some(
        (m) => m.ruleId === "animatica-local/pixi-drawing",
      ),
    ).toBe(true);

    const [badMotionPixi] = await eslint.lintText(
      'import { playMotion } from "@slotbench/motion/pixi"; export const p = playMotion;\n',
      { filePath: resolve(appRoot, "src/views/scene/stage.tsx") },
    );
    expect(
      badMotionPixi?.messages.some(
        (m) => m.ruleId === "animatica/motion-drawing",
      ),
    ).toBe(true);
  }, 30_000);
});
