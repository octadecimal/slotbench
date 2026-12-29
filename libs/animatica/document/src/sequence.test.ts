import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  MotionDocument,
  motionChecksum,
  problems as motionProblems,
  type Clip,
  type Rig,
  type Sequence,
} from "@slotbench/motion";
import { BuiltScene } from "@slotbench/scene";
import { describe, expect, it } from "vitest";
import {
  blockLengthSliderRange,
  blockStartSliderRange,
  clipNeedsBlockPlace,
  defaultBlockPlace,
  defaultNewBlockLengthMs,
  freeMarkerName,
  freeSequenceName,
  openDocument,
  sequenceLengthSliderRange,
  type AddPicturesResult,
  type OpenedScene,
  type ReplacePictureResult,
  type SaveAnimationsRequest,
  type SaveAnimationsResult,
  type SceneStore,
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

function makeMemoryStore(
  scene: BuiltScene,
  motion?: MotionDocument,
): SceneStore {
  const motionJson = motion ? JSON.stringify(motion) : undefined;
  const opened: OpenedScene = {
    scene:
      motion && motionJson
        ? {
            ...scene,
            animation: {
              motion: "0".repeat(64),
              pictures: [],
              fitted: [],
            },
          }
        : scene,
    motion,
    motionChecksum: motion ? "0".repeat(64) : undefined,
    revision: "1",
    pictureFiles: {},
    clientSize: { baseBytes: 100_000, motionPlayerBytes: 10_000 },
  };
  return {
    open: () => Promise.resolve(opened),
    readPicture: () => Promise.resolve(new Uint8Array()),
    saveAnimations: async (
      req: SaveAnimationsRequest,
    ): Promise<SaveAnimationsResult> => ({
      ok: true,
      revision: "2",
      scene: opened.scene,
      motion: req.motion,
      motionChecksum: req.motion ? await motionChecksum(req.motion) : undefined,
      pictureFiles: {},
    }),
    addPictures: (): Promise<AddPicturesResult> =>
      Promise.resolve({
        ok: false,
        why: "refused",
        message: "unused",
      }),
    replacePicture: (): Promise<ReplacePictureResult> =>
      Promise.resolve({
        ok: false,
        why: "refused",
        message: "unused",
      }),
  };
}

function makeSymbolMovement(id: string, name: string, symbolId: string): Clip {
  return {
    kind: "movement",
    id,
    name,
    target: { kind: "symbol", id: symbolId },
    length: 1200,
    strength: 1,
    hold: 300,
    easing: "soft",
    bones: [{ boneId: "root", keys: [{ at: 0, pose: [0, 0, 0, 1, 1] }] }],
  };
}

function makeElementMovement(
  id: string,
  name: string,
  elementId: string,
): Clip {
  return {
    kind: "movement",
    id,
    name,
    target: { kind: "element", id: elementId },
    length: 900,
    strength: 1,
    hold: 200,
    easing: "soft",
    bones: [{ boneId: "root", keys: [{ at: 0, pose: [0, 0, 0, 1, 1] }] }],
  };
}

function makeGameEffect(id: string, name: string): Clip {
  return {
    kind: "effect",
    id,
    name,
    place: { kind: "game" },
    length: 1600,
    recipe: {
      kind: "particles",
      emission: { kind: "burst", count: 8 },
      life: [400, 800],
      speed: [50, 100],
      angle: [-1, 1],
      drag: 0.1,
      gravity: 100,
      spin: [-1, 1],
      size: [[0, 16]],
      opacity: [[0, 1]],
      color: [[0, 0xffcc00]],
      sprite: { kind: "shape", shape: "star" },
    },
  };
}

function makeBaseMotion(scene: BuiltScene): MotionDocument {
  const sym = scene.symbols?.[0];
  const prop = scene.hierarchy.elements.find((e) => e.kind === "prop");
  if (!sym || !prop) {
    throw new Error("Expected symbol and prop in fixture");
  }
  const symVariant = scene.variants.find((v) => v.id === sym.variantId);
  const propVariant = scene.variants.find((v) => v.id === prop.variantId);
  if (!symVariant || !propVariant) {
    throw new Error("Expected variants for symbol and prop");
  }
  const makePart = (variantId: string, width: number, height: number) => [
    {
      id: "body",
      pictureId: variantId,
      region: { x: 0, y: 0, width, height },
      mesh: {
        vertices: [
          [0, 0, [["root", 1]]],
          [width, 0, [["root", 1]]],
          [0, height, [["root", 1]]],
        ] as [number, number, [string, number][]][],
        indices: [0, 1, 2],
      },
    },
  ];
  const symRig: Rig = {
    target: { kind: "symbol", id: sym.id },
    variant: symVariant,
    bones: [{ id: "root", name: "root", joint: { x: 10, y: 10 } }],
    parts: makePart(
      symVariant.id,
      symVariant.crop.output.width,
      symVariant.crop.output.height,
    ),
  };
  const propRig: Rig = {
    target: { kind: "element", id: prop.id },
    variant: propVariant,
    bones: [{ id: "root", name: "root", joint: { x: 10, y: 10 } }],
    parts: makePart(
      propVariant.id,
      propVariant.crop.output.width,
      propVariant.crop.output.height,
    ),
  };
  return {
    schemaVersion: 1,
    rigs: [symRig, propRig],
    clips: [
      makeSymbolMovement("sym-win", "win", sym.id),
      makeElementMovement("el-cheer", "cheer", prop.id),
      makeGameEffect("fx-sparkle", "sparkle"),
    ],
  };
}

function getSeq(motion: MotionDocument | undefined, id = "seq"): Sequence {
  const clip = motion?.clips.find((c) => c.id === id);
  if (!clip || clip.kind !== "sequence") {
    throw new Error(`Expected sequence ${id}`);
  }
  return clip;
}

describe("sequence commands and rules", () => {
  it("creates sequences with free names and enforces limits from both sides", async () => {
    const scene = loadWholeGameScene();
    const base = makeBaseMotion(scene);
    const doc = await openDocument(makeMemoryStore(scene, base));

    expect(freeSequenceName(doc.read().motion)).toBe("sequence");
    expect(doc.run({ kind: "create-sequence", clipId: "seq" })).toEqual({
      ok: true,
      changed: true,
    });
    expect(getSeq(doc.read().motion).name).toBe("sequence");
    expect(getSeq(doc.read().motion).length).toBe(5000);

    expect(freeSequenceName(doc.read().motion)).toBe("sequence 2");
    expect(doc.run({ kind: "create-sequence", clipId: "seq-2" })).toEqual({
      ok: true,
      changed: true,
    });
    expect(getSeq(doc.read().motion, "seq-2").name).toBe("sequence 2");

    // Block start limits: [0, length - 100]
    expect(
      doc.run({
        kind: "add-sequence-block",
        clipId: "seq",
        blockId: "b1",
        targetClipId: "el-cheer",
        start: -1,
        length: 100,
      }).ok,
    ).toBe(false);
    expect(
      doc.run({
        kind: "add-sequence-block",
        clipId: "seq",
        blockId: "b1",
        targetClipId: "el-cheer",
        start: 4901,
        length: 100,
      }).ok,
    ).toBe(false);
    expect(
      doc.run({
        kind: "add-sequence-block",
        clipId: "seq",
        blockId: "b1",
        targetClipId: "el-cheer",
        start: 4900,
        length: 100,
      }),
    ).toEqual({ ok: true, changed: true });

    // Move block start limits: [0, length - 100]
    expect(
      doc.run({
        kind: "move-sequence-block",
        clipId: "seq",
        blockId: "b1",
        start: -1,
      }).ok,
    ).toBe(false);
    expect(
      doc.run({
        kind: "move-sequence-block",
        clipId: "seq",
        blockId: "b1",
        start: 4901,
      }).ok,
    ).toBe(false);
    expect(
      doc.run({
        kind: "move-sequence-block",
        clipId: "seq",
        blockId: "b1",
        start: 0,
      }),
    ).toEqual({ ok: true, changed: true });

    // Block length limits: [100, length - start]
    expect(
      doc.run({
        kind: "resize-sequence-block",
        clipId: "seq",
        blockId: "b1",
        length: 99,
      }).ok,
    ).toBe(false);
    expect(
      doc.run({
        kind: "resize-sequence-block",
        clipId: "seq",
        blockId: "b1",
        length: 5001,
      }).ok,
    ).toBe(false);
    expect(
      doc.run({
        kind: "resize-sequence-block",
        clipId: "seq",
        blockId: "b1",
        length: 5000,
      }),
    ).toEqual({ ok: true, changed: true });
    expect(
      doc.run({
        kind: "resize-sequence-block",
        clipId: "seq",
        blockId: "b1",
        length: 100,
      }),
    ).toEqual({ ok: true, changed: true });
  });

  it("enforces sequence length floor and preserves stored block lengths across shrink/grow", async () => {
    const scene = loadWholeGameScene();
    const base = makeBaseMotion(scene);
    const doc = await openDocument(makeMemoryStore(scene, base));

    doc.run({ kind: "create-sequence", clipId: "seq" });
    // Empty sequence min length is 1000 ms
    expect(
      doc.run({ kind: "set-sequence-length", clipId: "seq", length: 999 }).ok,
    ).toBe(false);
    expect(
      doc.run({ kind: "set-sequence-length", clipId: "seq", length: 1000 }).ok,
    ).toBe(true);
    doc.run({ kind: "set-sequence-length", clipId: "seq", length: 5000 });

    // Add a block starting at 2400 with length 2000
    doc.run({
      kind: "add-sequence-block",
      clipId: "seq",
      blockId: "b1",
      targetClipId: "el-cheer",
      start: 2400,
      length: 2000,
    });

    // Add a marker at 2800
    doc.run({
      kind: "add-sequence-marker",
      clipId: "seq",
      at: 2800,
      name: "impact",
    });

    // Min length is max(1000, 2400+100, 2800) = 2800
    expect(sequenceLengthSliderRange(getSeq(doc.read().motion)).min).toBe(2800);
    expect(
      doc.run({ kind: "set-sequence-length", clipId: "seq", length: 2799 }).ok,
    ).toBe(false);

    const beforeBytes = JSON.stringify(doc.read().motion);
    expect(
      doc.run({ kind: "set-sequence-length", clipId: "seq", length: 2800 }).ok,
    ).toBe(true);
    // Stored block length is untouched
    expect(getSeq(doc.read().motion).blocks[0]?.length).toBe(2000);

    // Growing back to 5000 restores the exact same bytes
    expect(
      doc.run({ kind: "set-sequence-length", clipId: "seq", length: 5000 }).ok,
    ).toBe(true);
    expect(JSON.stringify(doc.read().motion)).toBe(beforeBytes);

    // Blocker 5: separate block-only floor (no marker) and marker-only floor (no block)
    doc.run({ kind: "create-sequence", clipId: "seq-block-only" });
    doc.run({
      kind: "set-sequence-length",
      clipId: "seq-block-only",
      length: 5000,
    });
    doc.run({
      kind: "add-sequence-block",
      clipId: "seq-block-only",
      blockId: "b-only",
      targetClipId: "el-cheer",
      start: 2400,
      length: 2000,
    });
    expect(
      sequenceLengthSliderRange(getSeq(doc.read().motion, "seq-block-only"))
        .min,
    ).toBe(2500);
    expect(
      doc.run({
        kind: "set-sequence-length",
        clipId: "seq-block-only",
        length: 2499,
      }).ok,
    ).toBe(false);
    expect(
      doc.run({
        kind: "set-sequence-length",
        clipId: "seq-block-only",
        length: 2500,
      }).ok,
    ).toBe(true);

    doc.run({ kind: "create-sequence", clipId: "seq-marker-only" });
    doc.run({
      kind: "set-sequence-length",
      clipId: "seq-marker-only",
      length: 5000,
    });
    doc.run({
      kind: "add-sequence-marker",
      clipId: "seq-marker-only",
      at: 2800,
      name: "solo-impact",
    });
    expect(
      sequenceLengthSliderRange(getSeq(doc.read().motion, "seq-marker-only"))
        .min,
    ).toBe(2800);
    expect(
      doc.run({
        kind: "set-sequence-length",
        clipId: "seq-marker-only",
        length: 2799,
      }).ok,
    ).toBe(false);
    expect(
      doc.run({
        kind: "set-sequence-length",
        clipId: "seq-marker-only",
        length: 2800,
      }).ok,
    ).toBe(true);
  });

  it("handles markers: free names, empty/taken names, end boundary, and duplicate-name files", async () => {
    const scene = loadWholeGameScene();
    const base = makeBaseMotion(scene);
    const doc = await openDocument(makeMemoryStore(scene, base));
    doc.run({ kind: "create-sequence", clipId: "seq" });

    expect(freeMarkerName(getSeq(doc.read().motion))).toBe("marker 1");
    expect(
      doc.run({ kind: "add-sequence-marker", clipId: "seq", at: 0 }).ok,
    ).toBe(true);
    expect(getSeq(doc.read().motion).markers[0]).toEqual({
      name: "marker 1",
      at: 0,
    });

    // Marker exactly at sequence end is allowed, past end is rejected
    expect(
      doc.run({ kind: "add-sequence-marker", clipId: "seq", at: 5001 }).ok,
    ).toBe(false);
    expect(
      doc.run({ kind: "add-sequence-marker", clipId: "seq", at: 5000 }).ok,
    ).toBe(true);
    expect(getSeq(doc.read().motion).markers[1]?.name).toBe("marker 2");

    // Empty and taken names
    const emptyRes = doc.run({
      kind: "rename-sequence-marker",
      clipId: "seq",
      markerIndex: 0,
      name: "   ",
    });
    expect(emptyRes).toEqual({ ok: false, message: "A marker needs a name." });

    const takenRes = doc.run({
      kind: "rename-sequence-marker",
      clipId: "seq",
      markerIndex: 0,
      name: "marker 2",
    });
    expect(takenRes).toEqual({
      ok: false,
      message: "This sequence already has a marker named “marker 2”.",
    });

    // File with two markers sharing the same name: each can be renamed by index
    const dupMotion: MotionDocument = {
      ...base,
      clips: [
        ...base.clips,
        {
          kind: "sequence",
          id: "seq-dup",
          name: "dup",
          length: 5000,
          blocks: [],
          markers: [
            { name: "hit", at: 500 },
            { name: "hit", at: 1500 },
          ],
        },
      ],
    };
    const dupDoc = await openDocument(makeMemoryStore(scene, dupMotion));
    expect(
      dupDoc.run({
        kind: "rename-sequence-marker",
        clipId: "seq-dup",
        markerIndex: 1,
        name: "settle",
      }).ok,
    ).toBe(true);
    expect(getSeq(dupDoc.read().motion, "seq-dup").markers).toEqual([
      { name: "hit", at: 500 },
      { name: "settle", at: 1500 },
    ]);
  });

  it("preserves finer millisecond times from a file and allows overlapping blocks of one element", async () => {
    const scene = loadWholeGameScene();
    const base = makeBaseMotion(scene);
    const fineMotion: MotionDocument = {
      ...base,
      clips: [
        ...base.clips,
        {
          kind: "sequence",
          id: "seq-fine",
          name: "fine",
          length: 4321,
          blocks: [
            { id: "b1", clipId: "el-cheer", start: 123, length: 777 },
            { id: "b2", clipId: "el-cheer", start: 300, length: 800 },
          ],
          markers: [{ name: "impact", at: 654 }],
        },
      ],
    };
    const doc = await openDocument(makeMemoryStore(scene, fineMotion));
    const loadedMotion = doc.read().motion;
    if (!loadedMotion) throw new Error("Expected loaded motion");
    expect(
      motionProblems(scene, {
        document: loadedMotion,
        checksum: "0".repeat(64),
      }),
    ).toEqual([]);

    // Adding a marker doesn't round existing finer times
    doc.run({ kind: "add-sequence-marker", clipId: "seq-fine", at: 1000 });
    const seq = getSeq(doc.read().motion, "seq-fine");
    expect(seq.length).toBe(4321);
    expect(seq.blocks[0]).toEqual({
      id: "b1",
      clipId: "el-cheer",
      start: 123,
      length: 777,
    });
    expect(seq.markers[0]).toEqual({ name: "impact", at: 654 });
  });

  it("computes default block places and undo restores byte-for-byte", async () => {
    const scene = loadWholeGameScene();
    const base = makeBaseMotion(scene);
    const doc = await openDocument(makeMemoryStore(scene, base));
    doc.run({ kind: "create-sequence", clipId: "seq" });

    const symClip = base.clips.find((c) => c.id === "sym-win");
    const elClip = base.clips.find((c) => c.id === "el-cheer");
    const fxClip = base.clips.find((c) => c.id === "fx-sparkle");
    if (!symClip || !elClip || !fxClip) {
      throw new Error("Expected base clips");
    }

    expect(clipNeedsBlockPlace(symClip)).toBe(true);
    expect(clipNeedsBlockPlace(elClip)).toBe(false);
    expect(clipNeedsBlockPlace(fxClip)).toBe(true);

    const symPlace = defaultBlockPlace(scene, symClip, "landscape");
    expect(symPlace?.kind).toBe("reel");
    expect(defaultBlockPlace(scene, elClip, "landscape")).toBeUndefined();
    expect(defaultBlockPlace(scene, fxClip, "landscape")).toEqual({
      kind: "reel",
      column: Math.floor(scene.grid.columns / 2),
      row: Math.floor(scene.grid.rows / 2),
    });

    expect(defaultNewBlockLengthMs(symClip, 0, 5000)).toBe(1500);
    expect(defaultNewBlockLengthMs(symClip, 4000, 5000)).toBe(1000);

    // Undo byte-for-byte for each change + gesture coalescing
    const snap0 = JSON.stringify(doc.read().motion);
    doc.run({
      kind: "add-sequence-block",
      clipId: "seq",
      blockId: "b1",
      targetClipId: "sym-win",
      start: 0,
      ...(symPlace !== undefined ? { place: symPlace } : {}),
    });
    const snap1 = JSON.stringify(doc.read().motion);

    doc.run(
      { kind: "move-sequence-block", clipId: "seq", blockId: "b1", start: 200 },
      { gesture: "drag-b1" },
    );
    doc.run(
      { kind: "move-sequence-block", clipId: "seq", blockId: "b1", start: 450 },
      { gesture: "drag-b1" },
    );
    doc.endGesture();
    expect(getSeq(doc.read().motion).blocks[0]?.start).toBe(450);

    // Single undo reverts the entire drag gesture
    expect(doc.undo()).toBe(true);
    expect(JSON.stringify(doc.read().motion)).toBe(snap1);

    expect(doc.undo()).toBe(true);
    expect(JSON.stringify(doc.read().motion)).toBe(snap0);
  });

  it("preserves finer ms, validates add-sequence-marker, and strips removed clips from sequences", async () => {
    const scene = loadWholeGameScene();
    const symClip = makeSymbolMovement("sym-win", "win", "crown");
    const doc = await openDocument(
      makeMemoryStore(scene, {
        schemaVersion: 1,
        rigs: [],
        clips: [symClip],
      }),
    );

    expect(
      doc.run({ kind: "create-sequence", clipId: "seq", name: "intro" }).ok,
    ).toBe(true);
    expect(
      doc.run({ kind: "set-sequence-length", clipId: "seq", length: 3123 }).ok,
    ).toBe(true);
    expect(getSeq(doc.read().motion).length).toBe(3123);

    expect(
      doc.run({
        kind: "add-sequence-marker",
        clipId: "seq",
        name: "  ",
        at: 100,
      }).ok,
    ).toBe(false);
    expect(
      doc.run({
        kind: "add-sequence-marker",
        clipId: "seq",
        name: "hit",
        at: 100,
      }).ok,
    ).toBe(true);
    expect(
      doc.run({
        kind: "add-sequence-marker",
        clipId: "seq",
        name: "hit",
        at: 200,
      }).ok,
    ).toBe(false);
    expect(
      doc.run({
        kind: "add-sequence-marker",
        clipId: "seq",
        name: "late",
        at: 4000,
      }).ok,
    ).toBe(false);

    expect(
      doc.run({
        kind: "add-sequence-block",
        clipId: "seq",
        blockId: "b1",
        targetClipId: "sym-win",
        start: 0,
        place: { kind: "reel", column: 0, row: 0 },
      }).ok,
    ).toBe(true);
    expect(doc.run({ kind: "remove-clip", clipId: "sym-win" }).ok).toBe(true);
    expect(getSeq(doc.read().motion).blocks).toHaveLength(0);
  });

  it("unified gesture model: preserves redo on cancel/no-op, isolates owner, and cancels before non-gesture commands", async () => {
    const scene = loadWholeGameScene();
    const symClip = makeSymbolMovement("sym-win", "win", "crown");
    const doc = await openDocument(
      makeMemoryStore(scene, {
        schemaVersion: 1,
        rigs: [],
        clips: [symClip],
      }),
    );

    doc.run({ kind: "create-sequence", clipId: "seq", name: "intro" });
    doc.run({
      kind: "add-sequence-block",
      clipId: "seq",
      blockId: "b1",
      targetClipId: "sym-win",
      start: 200,
      length: 500,
      place: { kind: "reel", column: 0, row: 0 },
    });
    doc.run({
      kind: "move-sequence-block",
      clipId: "seq",
      blockId: "b1",
      start: 600,
    });
    // Undo move so Redo has start=600
    expect(doc.undo()).toBe(true);
    expect(getSeq(doc.read().motion).blocks[0]?.start).toBe(200);
    expect(doc.read().canRedo).toBe(true);

    // Begin gesture with owner A, move block, try foreign owner B (must change nothing), then cancel A
    expect(doc.beginGesture("ptr-1")).toBe(true);
    expect(doc.beginGesture("ptr-2")).toBe(false);
    expect(doc.hasActiveGesture()).toBe(true);
    expect(
      doc.run(
        {
          kind: "move-sequence-block",
          clipId: "seq",
          blockId: "b1",
          start: 1000,
        },
        { gesture: "ptr-1" },
      ).ok,
    ).toBe(true);
    expect(getSeq(doc.read().motion).blocks[0]?.start).toBe(1000);
    // Foreign owner cannot mutate, finish, or cancel ptr-1's gesture
    const foreign = doc.run(
      {
        kind: "move-sequence-block",
        clipId: "seq",
        blockId: "b1",
        start: 1500,
      },
      { gesture: "ptr-2" },
    );
    expect(foreign).toEqual({ ok: true, changed: false });
    expect(getSeq(doc.read().motion).blocks[0]?.start).toBe(1000);
    doc.endGesture("ptr-2");
    doc.cancelGesture("ptr-2");
    expect(doc.hasActiveGesture()).toBe(true);
    expect(getSeq(doc.read().motion).blocks[0]?.start).toBe(1000);

    // Cancel ptr-1 restores document AND preserves Redo stack exactly!
    doc.cancelGesture("ptr-1");
    expect(doc.hasActiveGesture()).toBe(false);
    expect(getSeq(doc.read().motion).blocks[0]?.start).toBe(200);
    expect(doc.read().canRedo).toBe(true);

    // Gesture that returns to original value commits 0 steps and preserves Redo!
    doc.beginGesture("ptr-3");
    doc.run(
      { kind: "move-sequence-block", clipId: "seq", blockId: "b1", start: 800 },
      { gesture: "ptr-3" },
    );
    doc.run(
      { kind: "move-sequence-block", clipId: "seq", blockId: "b1", start: 200 },
      { gesture: "ptr-3" },
    );
    doc.endGesture("ptr-3");
    expect(doc.read().canRedo).toBe(true);
    expect(doc.redo()).toBe(true);
    expect(getSeq(doc.read().motion).blocks[0]?.start).toBe(600);

    // Non-gesture command during an active gesture cancels the gesture FIRST, then runs
    doc.beginGesture("ptr-4");
    doc.run(
      {
        kind: "move-sequence-block",
        clipId: "seq",
        blockId: "b1",
        start: 1400,
      },
      { gesture: "ptr-4" },
    );
    expect(getSeq(doc.read().motion).blocks[0]?.start).toBe(1400);
    expect(
      doc.run({ kind: "remove-sequence-block", clipId: "seq", blockId: "b1" })
        .ok,
    ).toBe(true);
    expect(doc.hasActiveGesture()).toBe(false);
    expect(getSeq(doc.read().motion).blocks).toHaveLength(0);
    // One Undo gives back the block where it stood BEFORE the drag (600, not 1400)!
    expect(doc.undo()).toBe(true);
    expect(getSeq(doc.read().motion).blocks[0]?.start).toBe(600);
  });

  it("refuses fractional ms and out-of-grid places while allowing repair of existing files, and preserves slider range floor", async () => {
    const scene = loadWholeGameScene();
    const symClip = makeSymbolMovement("sym-win", "win", "crown");
    const badFileSeq: Sequence = {
      kind: "sequence",
      id: "seq",
      name: "legacy",
      length: 60000,
      blocks: [
        {
          id: "b1",
          clipId: "sym-win",
          start: 0,
          length: 500,
          place: { kind: "reel", column: 99, row: 99 },
        },
      ],
      markers: [{ name: "a", at: 1000 }],
    };
    const doc = await openDocument(
      makeMemoryStore(scene, {
        schemaVersion: 1,
        rigs: [],
        clips: [symClip, badFileSeq],
      }),
    );

    // Existing file stays loaded and can be repaired
    expect(getSeq(doc.read().motion).blocks[0]?.place).toEqual({
      kind: "reel",
      column: 99,
      row: 99,
    });
    expect(
      doc.run({
        kind: "set-sequence-block-place",
        clipId: "seq",
        blockId: "b1",
        place: { kind: "reel", column: scene.grid.columns, row: 0 },
      }).ok,
    ).toBe(false);
    expect(
      doc.run({
        kind: "set-sequence-block-place",
        clipId: "seq",
        blockId: "b1",
        place: { kind: "reel", column: 0, row: 0 },
      }).ok,
    ).toBe(true);

    // Fractional milliseconds refused across sequence commands
    expect(
      doc.run({
        kind: "create-sequence",
        clipId: "seq2",
        name: "f",
        length: 5000.5,
      }).ok,
    ).toBe(false);
    expect(
      doc.run({ kind: "set-sequence-length", clipId: "seq", length: 5000.25 })
        .ok,
    ).toBe(false);
    expect(
      doc.run({
        kind: "move-sequence-block",
        clipId: "seq",
        blockId: "b1",
        start: 100.5,
      }).ok,
    ).toBe(false);
    expect(
      doc.run({
        kind: "resize-sequence-block",
        clipId: "seq",
        blockId: "b1",
        length: 250.5,
      }).ok,
    ).toBe(false);
    expect(
      doc.run({
        kind: "add-sequence-marker",
        clipId: "seq",
        name: "m2",
        at: 200.5,
      }).ok,
    ).toBe(false);
    expect(
      doc.run({
        kind: "move-sequence-marker",
        clipId: "seq",
        markerIndex: 0,
        at: 1000.5,
      }).ok,
    ).toBe(false);

    // Slider range follows the committed value (60000 -> 59950 tightens max to 59950; Undo restores 60000)
    expect(sequenceLengthSliderRange(getSeq(doc.read().motion)).max).toBe(
      60000,
    );
    expect(
      doc.run({ kind: "set-sequence-length", clipId: "seq", length: 59950 }).ok,
    ).toBe(true);
    expect(sequenceLengthSliderRange(getSeq(doc.read().motion)).max).toBe(
      59950,
    );
    expect(doc.undo()).toBe(true);
    expect(sequenceLengthSliderRange(getSeq(doc.read().motion)).max).toBe(
      60000,
    );

    // Default slider range max is 15000 for sequences <= 15000 ms; command refuses lengths above range.max
    expect(
      doc.run({ kind: "set-sequence-length", clipId: "seq", length: 5000 }).ok,
    ).toBe(true);
    expect(sequenceLengthSliderRange(getSeq(doc.read().motion)).max).toBe(
      15000,
    );
    expect(
      doc.run({ kind: "set-sequence-length", clipId: "seq", length: 15001 }).ok,
    ).toBe(false);
    expect(
      doc.run({ kind: "set-sequence-length", clipId: "seq", length: 15000 }).ok,
    ).toBe(true);
    expect(sequenceLengthSliderRange(getSeq(doc.read().motion)).max).toBe(
      15000,
    );

    // Shortest block length on add-sequence-block is 100 ms
    expect(
      doc.run({
        kind: "add-sequence-block",
        clipId: "seq",
        blockId: "b-short",
        targetClipId: "sym-win",
        start: 1000,
        length: 99,
        place: { kind: "reel", column: 0, row: 0 },
      }).ok,
    ).toBe(false);

    // Marker move bounds and removal
    expect(
      doc.run({
        kind: "move-sequence-marker",
        clipId: "seq",
        markerIndex: 0,
        at: -1,
      }).ok,
    ).toBe(false);
    expect(
      doc.run({
        kind: "move-sequence-marker",
        clipId: "seq",
        markerIndex: 0,
        at: 20001,
      }),
    ).toEqual({
      ok: false,
      message: "A marker cannot follow the sequence end.",
    });
    expect(
      doc.run({
        kind: "move-sequence-marker",
        clipId: "seq",
        markerIndex: 0,
        at: 2500,
      }).ok,
    ).toBe(true);
    expect(getSeq(doc.read().motion).markers[0]?.at).toBe(2500);
    expect(
      doc.run({
        kind: "remove-sequence-marker",
        clipId: "seq",
        markerIndex: 0,
      }).ok,
    ).toBe(true);
    expect(getSeq(doc.read().motion).markers).toHaveLength(0);

    // Removing a block removes only that block and rejects unknown ids
    expect(
      doc.run({
        kind: "remove-sequence-block",
        clipId: "seq",
        blockId: "no-such-block",
      }).ok,
    ).toBe(false);
    expect(
      doc.run({
        kind: "remove-sequence-block",
        clipId: "seq",
        blockId: "b1",
      }).ok,
    ).toBe(true);
    expect(getSeq(doc.read().motion).blocks).toHaveLength(0);
  });

  it("Blocker 1 & Small Point 2: never writes unfinished gesture drafts to disk and clears refused implicit gestures", async () => {
    const scene = loadWholeGameScene();
    const base = makeBaseMotion(scene);
    const savedStarts: number[] = [];
    let holdNextSave = false;
    let refuseNextSave = false;
    let pendingResolve: (() => void) | undefined;
    let saveEnteredResolve: (() => void) | undefined;
    const waitForIdle = () =>
      new Promise<void>((resolve) => {
        if (doc.read().saveState.status !== "saving") {
          resolve();
          return;
        }
        const unsub = doc.subscribe(() => {
          if (doc.read().saveState.status !== "saving") {
            unsub();
            resolve();
          }
        });
      });
    let rev = 1;
    let lastSavedMotion: MotionDocument | undefined = base;

    const baseStore = makeMemoryStore(scene, base);
    const store: SceneStore = {
      ...baseStore,
      saveAnimations: async (req) => {
        const seq = req.motion?.clips.find(
          (c): c is Sequence => c.kind === "sequence" && c.id === "seq",
        );
        if (seq?.blocks[0]) {
          savedStarts.push(seq.blocks[0].start);
        }
        if (holdNextSave) {
          holdNextSave = false;
          const gate = new Promise<void>((r) => {
            pendingResolve = r;
          });
          saveEnteredResolve?.();
          saveEnteredResolve = undefined;
          await gate;
        }
        if (refuseNextSave) {
          return {
            ok: false,
            why: "refused",
            message: "Disk refused write.",
          };
        }
        rev += 1;
        lastSavedMotion = req.motion;
        return {
          ok: true,
          revision: rev.toString(),
          scene: {
            ...scene,
            ...(req.motion !== undefined
              ? {
                  animation: {
                    motion: await motionChecksum(req.motion),
                    pictures: [...req.pictures],
                    fitted: [...req.fitted],
                  },
                }
              : {}),
          },
          motion: req.motion,
          motionChecksum: req.motion
            ? await motionChecksum(req.motion)
            : undefined,
          pictureFiles: {},
        };
      },
    };

    const doc = await openDocument(store, { autoSave: true });
    doc.run({ kind: "create-sequence", clipId: "seq", name: "save test" });
    doc.run({
      kind: "add-sequence-block",
      clipId: "seq",
      blockId: "b1",
      targetClipId: "el-cheer",
      start: 0,
      length: 500,
    });
    await doc.save();
    savedStarts.length = 0;

    // 1. Hold autosave of 250 ms in flight, begin drag to 700 ms, let first save finish
    holdNextSave = true;
    const entered = new Promise<void>((r) => {
      saveEnteredResolve = r;
    });
    expect(
      doc.run({
        kind: "move-sequence-block",
        clipId: "seq",
        blockId: "b1",
        start: 250,
      }).ok,
    ).toBe(true);
    await entered;
    expect(pendingResolve).toBeDefined();

    expect(doc.beginGesture("drag-1")).toBe(true);
    expect(
      doc.run(
        {
          kind: "move-sequence-block",
          clipId: "seq",
          blockId: "b1",
          start: 700,
        },
        { gesture: "drag-1" },
      ).ok,
    ).toBe(true);

    // Release the held 250 ms save and wait for save loop to go idle (no wall-clock timers)
    pendingResolve?.();
    await waitForIdle();

    // Disk must hold ONLY 250 ms, with NO second write of 700 ms!
    expect(savedStarts).toEqual([250]);
    expect(getSeq(lastSavedMotion).blocks[0]?.start).toBe(250);
    expect(getSeq(doc.read().motion).blocks[0]?.start).toBe(700);

    // 2. Escape (cancelGesture) writes NOTHING to disk — even if disk now refuses writes!
    refuseNextSave = true;
    doc.cancelGesture("drag-1");
    await waitForIdle();
    expect(savedStarts).toEqual([250]);
    expect(getSeq(lastSavedMotion).blocks[0]?.start).toBe(250);
    expect(getSeq(doc.read().motion).blocks[0]?.start).toBe(250);
    expect(doc.read().saveState.status).toBe("saved");

    // 3. Commit a drag to 700 ms -> writes 700 ms exactly once
    refuseNextSave = false;
    expect(doc.beginGesture("drag-2")).toBe(true);
    doc.run(
      {
        kind: "move-sequence-block",
        clipId: "seq",
        blockId: "b1",
        start: 700,
      },
      { gesture: "drag-2" },
    );
    doc.endGesture("drag-2");
    await waitForIdle();
    expect(savedStarts).toEqual([250, 700]);
    expect(getSeq(lastSavedMotion).blocks[0]?.start).toBe(700);

    // 4. Explicit doc.save() during a gesture writes only the committed snapshot, never the draft
    const manualDoc = await openDocument(
      {
        ...store,
        saveAnimations: async (req) => {
          const seq = req.motion?.clips.find(
            (c): c is Sequence => c.kind === "sequence" && c.id === "seq",
          );
          if (seq?.blocks[0]) savedStarts.push(seq.blocks[0].start);
          return baseStore.saveAnimations(req);
        },
      },
      { autoSave: false },
    );
    manualDoc.run({ kind: "create-sequence", clipId: "seq", name: "manual" });
    manualDoc.run({
      kind: "add-sequence-block",
      clipId: "seq",
      blockId: "b1",
      targetClipId: "el-cheer",
      start: 250,
      length: 500,
    });
    savedStarts.length = 0;
    manualDoc.beginGesture("drag-explicit");
    manualDoc.run(
      {
        kind: "move-sequence-block",
        clipId: "seq",
        blockId: "b1",
        start: 900,
      },
      { gesture: "drag-explicit" },
    );
    await manualDoc.save();
    expect(savedStarts).toEqual([250]);
    manualDoc.cancelGesture("drag-explicit");

    // 5. Small Point 2: refused first command of an implicitly started gesture ends it so another owner can start
    expect(
      doc.run(
        {
          kind: "move-sequence-block",
          clipId: "seq",
          blockId: "b1",
          start: -50,
        },
        { gesture: "bad-owner" },
      ).ok,
    ).toBe(false);
    expect(doc.hasActiveGesture()).toBe(false);
    expect(doc.beginGesture("next-owner")).toBe(true);
    doc.cancelGesture("next-owner");
  });

  it("Review-3 Blocker 1: addPictures and replacePicture cancel an active gesture before applying the store answer", async () => {
    const scene = loadWholeGameScene();
    const base = makeBaseMotion(scene);
    const targetEl = scene.hierarchy.elements.find(
      (
        e,
      ): e is (typeof scene.hierarchy.elements)[number] & {
        readonly variantId: string;
      } =>
        "variantId" in e &&
        typeof e.variantId === "string" &&
        scene.variants.some((v) => v.id === e.variantId),
    );
    if (!targetEl) {
      throw new Error("Expected an element with variantId");
    }
    const origVariantId = targetEl.variantId;
    const origVariant = scene.variants.find((v) => v.id === origVariantId);
    if (!origVariant) throw new Error("Expected element variant");

    let currentScene = structuredClone(scene);
    let currentMotion: MotionDocument | undefined = {
      ...structuredClone(base),
      clips: [
        ...structuredClone(base.clips),
        {
          kind: "sequence",
          id: "seq",
          name: "win",
          length: 4000,
          blocks: [{ id: "b1", clipId: "el-cheer", start: 200, length: 1000 }],
          markers: [],
        },
      ],
    };
    let rev = 1;
    let holdAdd = false;
    let addEnteredResolve: (() => void) | undefined;
    let addReleaseResolve: (() => void) | undefined;
    let holdReplace = false;
    let replaceEnteredResolve: (() => void) | undefined;
    let replaceReleaseResolve: (() => void) | undefined;
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

    const store: SceneStore = {
      async open(): Promise<OpenedScene> {
        const checksum = currentMotion
          ? await motionChecksum(currentMotion)
          : undefined;
        return {
          scene: structuredClone(currentScene),
          motion: structuredClone(currentMotion),
          motionChecksum: checksum,
          revision: rev.toString(),
          pictureFiles: {},
          clientSize: { baseBytes: 1000, motionPlayerBytes: 500 },
          title: "Test",
        };
      },
      async saveAnimations(
        req: SaveAnimationsRequest,
      ): Promise<SaveAnimationsResult> {
        rev += 1;
        currentMotion = req.motion ? structuredClone(req.motion) : undefined;
        const checksum = currentMotion
          ? await motionChecksum(currentMotion)
          : undefined;
        currentScene = {
          ...structuredClone(currentScene),
          ...(currentMotion && checksum
            ? {
                animation: {
                  motion: checksum,
                  pictures: [...req.pictures],
                  fitted: [...req.fitted],
                },
              }
            : {}),
        };
        return {
          ok: true,
          revision: rev.toString(),
          scene: structuredClone(currentScene),
          motion: structuredClone(currentMotion),
          motionChecksum: checksum,
          pictureFiles: {},
        };
      },
      async addPictures(): Promise<AddPicturesResult> {
        if (holdAdd) {
          addEnteredResolve?.();
          await new Promise<void>((r) => {
            addReleaseResolve = r;
          });
        }
        rev += 1;
        const addedId = "animatica-pic-added";
        const checksum = currentMotion
          ? await motionChecksum(currentMotion)
          : undefined;
        currentScene = {
          ...structuredClone(currentScene),
          ...(checksum !== undefined
            ? {
                animation: {
                  motion: checksum,
                  pictures: [
                    ...(currentScene.animation?.pictures ?? []),
                    addedId,
                  ],
                  fitted: [...(currentScene.animation?.fitted ?? [])],
                },
              }
            : {}),
        };
        return {
          ok: true,
          revision: rev.toString(),
          added: [
            {
              id: addedId,
              deliveryFile: `${addedId}.png`,
              deliveryBytes: 8,
              width: 16,
              height: 16,
            },
          ],
          scene: structuredClone(currentScene),
          motion: structuredClone(currentMotion),
          motionChecksum: checksum,
          pictureFiles: { [addedId]: { file: `${addedId}.png`, bytes: 8 } },
        };
      },
      readPicture(): Promise<Uint8Array> {
        return Promise.resolve(new Uint8Array(pngBytes));
      },
      async replacePicture(req): Promise<ReplacePictureResult> {
        if (holdReplace) {
          replaceEnteredResolve?.();
          await new Promise<void>((r) => {
            replaceReleaseResolve = r;
          });
        }
        rev += 1;
        const newPicId = "animatica-pic-replaced";
        const newVariant = { ...structuredClone(origVariant), id: newPicId };
        currentScene = {
          ...structuredClone(currentScene),
          variants: [...currentScene.variants, newVariant],
          hierarchy: {
            ...currentScene.hierarchy,
            elements: currentScene.hierarchy.elements.map((e) =>
              e.id === req.target.id ? { ...e, variantId: newPicId } : e,
            ),
          },
        };
        return {
          ok: true,
          revision: rev.toString(),
          pictureId: newPicId,
          variant: newVariant,
          scene: structuredClone(currentScene),
          pictureFiles: { [newPicId]: { file: `${newPicId}.png`, bytes: 8 } },
        };
      },
    };

    const doc = await openDocument(store);
    const waitForIdle = async () => {
      if (doc.read().saveState.status !== "saving") return;
      await new Promise<void>((resolve) => {
        const unsub = doc.subscribe(() => {
          if (doc.read().saveState.status !== "saving") {
            unsub();
            resolve();
          }
        });
      });
    };

    // 1. addPictures with an active gesture starting during the wait
    holdAdd = true;
    const addEntered = new Promise<void>((r) => {
      addEnteredResolve = r;
    });
    const addPromise = doc.addPictures([
      { subject: { kind: "scene" }, png: pngBytes },
    ]);
    await addEntered;

    expect(doc.beginGesture("drag-add")).toBe(true);
    expect(
      doc.run(
        {
          kind: "move-sequence-block",
          clipId: "seq",
          blockId: "b1",
          start: 700,
        },
        { gesture: "drag-add" },
      ).ok,
    ).toBe(true);
    expect(getSeq(doc.read().motion).blocks[0]?.start).toBe(700);

    addReleaseResolve?.();
    const addRes = await addPromise;
    expect(addRes.ok).toBe(true);
    await waitForIdle();

    // Disk and live editor both stay at 200 ms; gesture was cancelled first
    expect(doc.hasActiveGesture()).toBe(false);
    expect(getSeq(currentMotion).blocks[0]?.start).toBe(200);
    expect(getSeq(doc.read().motion).blocks[0]?.start).toBe(200);
    // Pointer release afterwards changes nothing
    doc.endGesture("drag-add");
    expect(getSeq(doc.read().motion).blocks[0]?.start).toBe(200);
    // Undo takes the picture back with Pip still at 200 ms
    expect(doc.undo()).toBe(true);
    await waitForIdle();
    expect(getSeq(currentMotion).blocks[0]?.start).toBe(200);
    expect(getSeq(doc.read().motion).blocks[0]?.start).toBe(200);
    expect(
      doc.read().scene.animation?.pictures.includes("animatica-pic-added") ??
        false,
    ).toBe(false);

    // 2. replacePicture with an active gesture starting during the wait
    holdReplace = true;
    const replaceEntered = new Promise<void>((r) => {
      replaceEnteredResolve = r;
    });
    const replacePromise = doc.replacePicture({
      target: { kind: "element", id: targetEl.id },
      png: pngBytes,
    });
    await replaceEntered;

    expect(doc.beginGesture("drag-replace")).toBe(true);
    expect(
      doc.run(
        {
          kind: "move-sequence-block",
          clipId: "seq",
          blockId: "b1",
          start: 700,
        },
        { gesture: "drag-replace" },
      ).ok,
    ).toBe(true);
    expect(getSeq(doc.read().motion).blocks[0]?.start).toBe(700);

    replaceReleaseResolve?.();
    const replaceRes = await replacePromise;
    expect(replaceRes.ok).toBe(true);
    await waitForIdle();

    expect(doc.hasActiveGesture()).toBe(false);
    expect(getSeq(currentMotion).blocks[0]?.start).toBe(200);
    expect(getSeq(doc.read().motion).blocks[0]?.start).toBe(200);
    doc.endGesture("drag-replace");
    expect(getSeq(doc.read().motion).blocks[0]?.start).toBe(200);
    expect(doc.undo()).toBe(true);
    await waitForIdle();
    expect(getSeq(currentMotion).blocks[0]?.start).toBe(200);
    expect(getSeq(doc.read().motion).blocks[0]?.start).toBe(200);
  });

  it("Review-3 Blocker 2: no remembered limits — range widens only to committed value, reviewer chain never stores start >= length, recycled IDs get usual limits, and gesture drag out-and-back works", async () => {
    const scene = loadWholeGameScene();
    const base = makeBaseMotion(scene);
    const shortEmptySeq: Sequence = {
      kind: "sequence",
      id: "seq-850",
      name: "short 850",
      length: 850,
      blocks: [],
      markers: [],
    };
    const long60sSeq: Sequence = {
      kind: "sequence",
      id: "seq-60s",
      name: "long 60s",
      length: 60000,
      blocks: [],
      markers: [],
    };
    const edgeBlockSeq: Sequence = {
      kind: "sequence",
      id: "seq-edge",
      name: "edge block",
      length: 5000,
      blocks: [{ id: "b1", clipId: "el-cheer", start: 4950, length: 50 }],
      markers: [],
    };
    const faultyAfterEndSeq: Sequence = {
      kind: "sequence",
      id: "seq-faulty",
      name: "faulty after end",
      length: 5000,
      blocks: [{ id: "b-bad", clipId: "el-cheer", start: 5000, length: 50 }],
      markers: [],
    };
    const doc = await openDocument(
      makeMemoryStore(scene, {
        ...base,
        clips: [
          ...base.clips,
          shortEmptySeq,
          long60sSeq,
          edgeBlockSeq,
          faultyAfterEndSeq,
        ],
      }),
    );

    const assertNoMotionProblems = (excludeFaulty = true) => {
      const m = doc.read().motion;
      if (!m) throw new Error("Expected motion");
      const checked: MotionDocument = excludeFaulty
        ? {
            ...m,
            clips: m.clips.filter((c) => c.id !== "seq-faulty"),
          }
        : m;
      expect(motionProblems(checked)).toEqual([]);
    };

    // 1. Reviewer's exact chain: 5000 ms with 50 ms block b1 at 4950 -> move to 0 -> shorten to 1000 -> Undo -> Redo -> End on Starts
    expect(
      doc.run({
        kind: "move-sequence-block",
        clipId: "seq-edge",
        blockId: "b1",
        start: 0,
      }).ok,
    ).toBe(true);
    expect(
      doc.run({ kind: "set-sequence-length", clipId: "seq-edge", length: 1000 })
        .ok,
    ).toBe(true);
    expect(doc.undo()).toBe(true);
    expect(doc.redo()).toBe(true);
    const seqAfterChain = getSeq(doc.read().motion, "seq-edge");
    const b1AfterChain = seqAfterChain.blocks[0];
    if (!b1AfterChain) throw new Error("Expected b1 after chain");
    const rangeAfterChain = blockStartSliderRange(seqAfterChain, b1AfterChain);
    expect(rangeAfterChain.max).toBe(900);
    expect(rangeAfterChain.max).toBeLessThan(seqAfterChain.length);
    // Moving to 1000 (== length) MUST be refused!
    expect(
      doc.run({
        kind: "move-sequence-block",
        clipId: "seq-edge",
        blockId: "b1",
        start: 1000,
      }).ok,
    ).toBe(false);
    // Moving to End (900) succeeds and produces zero motion problems!
    expect(
      doc.run({
        kind: "move-sequence-block",
        clipId: "seq-edge",
        blockId: "b1",
        start: rangeAfterChain.max,
      }).ok,
    ).toBe(true);
    assertNoMotionProblems();

    // 2. Recycled block ID `b1` and recycled sequence ID `seq-850` get ONLY the usual limits
    expect(
      doc.run({
        kind: "remove-sequence-block",
        clipId: "seq-edge",
        blockId: "b1",
      }).ok,
    ).toBe(true);
    expect(
      doc.run({
        kind: "add-sequence-block",
        clipId: "seq-edge",
        blockId: "b1",
        targetClipId: "el-cheer",
        start: 0,
        length: 500,
      }).ok,
    ).toBe(true);
    const newB1 = getSeq(doc.read().motion, "seq-edge").blocks[0];
    if (!newB1) throw new Error("Expected recreated b1");
    expect(
      blockLengthSliderRange(getSeq(doc.read().motion, "seq-edge"), newB1).min,
    ).toBe(100);
    expect(
      doc.run({
        kind: "resize-sequence-block",
        clipId: "seq-edge",
        blockId: "b1",
        length: 50,
      }).ok,
    ).toBe(false);
    expect(
      doc.run({
        kind: "move-sequence-block",
        clipId: "seq-edge",
        blockId: "b1",
        start: 950,
      }).ok,
    ).toBe(false);

    // 850 -> 900 committed: cannot go back to 850 via set-sequence-length; Undo brings 850 back!
    expect(
      doc.run({ kind: "set-sequence-length", clipId: "seq-850", length: 900 })
        .ok,
    ).toBe(true);
    expect(
      doc.run({ kind: "set-sequence-length", clipId: "seq-850", length: 850 })
        .ok,
    ).toBe(false);
    expect(doc.undo()).toBe(true);
    expect(getSeq(doc.read().motion, "seq-850").length).toBe(850);

    // Remove seq-850 and recreate with same ID: gets usual 1000 ms minimum (not 850)
    expect(doc.run({ kind: "remove-clip", clipId: "seq-850" }).ok).toBe(true);
    expect(doc.run({ kind: "create-sequence", clipId: "seq-850" }).ok).toBe(
      true,
    );
    expect(
      doc.run({ kind: "set-sequence-length", clipId: "seq-850", length: 900 })
        .ok,
    ).toBe(false);
    assertNoMotionProblems();

    // 3. Committed range during a gesture: 60000 -> 40000 -> 60000 inside ONE gesture works;
    //    committing 40000 tightens max to 40000 (and 12000 tightens max to 15000); Undo restores 60000
    expect(doc.beginGesture("len-drag")).toBe(true);
    expect(
      doc.run(
        { kind: "set-sequence-length", clipId: "seq-60s", length: 40000 },
        { gesture: "len-drag" },
      ).ok,
    ).toBe(true);
    expect(
      doc.run(
        { kind: "set-sequence-length", clipId: "seq-60s", length: 60000 },
        { gesture: "len-drag" },
      ).ok,
    ).toBe(true);
    expect(
      doc.run(
        { kind: "set-sequence-length", clipId: "seq-60s", length: 12000 },
        { gesture: "len-drag" },
      ).ok,
    ).toBe(true);
    doc.endGesture("len-drag");
    expect(
      sequenceLengthSliderRange(getSeq(doc.read().motion, "seq-60s")).max,
    ).toBe(15000);
    expect(doc.undo()).toBe(true);
    expect(getSeq(doc.read().motion, "seq-60s").length).toBe(60000);
    assertNoMotionProblems();

    // 4. Faulty file with block.start >= sequence.length does NOT widen range past valid starts
    const faultySeq = getSeq(doc.read().motion, "seq-faulty");
    const faultyBlock = faultySeq.blocks[0];
    if (!faultyBlock) throw new Error("Expected faulty block");
    expect(blockStartSliderRange(faultySeq, faultyBlock).max).toBe(4900);
    expect(
      doc.run({
        kind: "move-sequence-block",
        clipId: "seq-faulty",
        blockId: "b-bad",
        start: 5000,
      }).ok,
    ).toBe(false);
    expect(
      doc.run({
        kind: "move-sequence-block",
        clipId: "seq-faulty",
        blockId: "b-bad",
        start: 4900,
      }).ok,
    ).toBe(true);
    // 5. Review-4 Point 3: set-sequence-length refuses lengths above sequenceLengthSliderRange(committed).max
    //    (60000 -> 59950 -> 60000 fails by command; Undo brings 60000 back; gesture refuses > 60000)
    expect(
      doc.run({ kind: "set-sequence-length", clipId: "seq-60s", length: 59950 })
        .ok,
    ).toBe(true);
    expect(
      doc.run({ kind: "set-sequence-length", clipId: "seq-60s", length: 60000 })
        .ok,
    ).toBe(false);
    expect(getSeq(doc.read().motion, "seq-60s").length).toBe(59950);
    expect(doc.undo()).toBe(true);
    expect(getSeq(doc.read().motion, "seq-60s").length).toBe(60000);
    expect(doc.beginGesture("len-over")).toBe(true);
    expect(
      doc.run(
        { kind: "set-sequence-length", clipId: "seq-60s", length: 60001 },
        { gesture: "len-over" },
      ).ok,
    ).toBe(false);
    doc.cancelGesture("len-over");
    assertNoMotionProblems(false);
  });
});
