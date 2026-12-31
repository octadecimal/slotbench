import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  MotionDocument,
  motionChecksum,
  type Movement,
  type Rig,
} from "@slotbench/motion";
import { BuiltScene } from "@slotbench/scene";
import { describe, expect, it, vi } from "vitest";
import { motionGzipBytes } from "./sizes.js";
import {
  MOVEMENT_HOLD_MAX_MS,
  MOVEMENT_HOLD_MIN_MS,
  MOVEMENT_LENGTH_MAX_MS,
  MOVEMENT_LENGTH_MIN_MS,
  MOVEMENT_LOOP_MIN_GAP_MS,
  clampMovementLoopEndMs,
  clampMovementLoopStartMs,
  defaultMovementLoop,
  movementHoldSliderRange,
  movementKindSentence,
  movementLengthSliderRange,
  movementLoops,
  openDocument,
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
  motionError?: string,
): SceneStore {
  const opened: OpenedScene = {
    scene: motion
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
    ...(motionError === undefined ? {} : { motionError }),
    motionChecksum: motion ? "0".repeat(64) : undefined,
    revision: scene.revisionId,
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

function makeSampleRig(scene: BuiltScene): Rig {
  const el = scene.hierarchy.elements.find(
    (entry): entry is Extract<typeof entry, { kind: "prop" }> =>
      entry.kind === "prop",
  );
  if (!el) throw new Error("Expected a prop element in whole-game fixture");
  const variant = scene.variants.find((v) => v.id === el.variantId);
  if (!variant) throw new Error("Expected a variant on prop element");
  return {
    target: { kind: "element", id: el.id },
    variant,
    bones: [
      { id: "b1", name: "root", joint: { x: 10, y: 10 } },
      { id: "b2", name: "wing", parentId: "b1", joint: { x: 20, y: 20 } },
    ],
    parts: [
      {
        id: "p1",
        pictureId: variant.id,
        region: { x: 0, y: 0, width: 32, height: 32 },
        mesh: {
          vertices: [
            [0, 0, [["b1", 1]]],
            [32, 0, [["b1", 1]]],
            [0, 32, [["b2", 1]]],
          ],
          indices: [0, 1, 2],
        },
      },
    ],
  };
}

function makeMovement(overrides: Partial<Movement> = {}): Movement {
  return {
    kind: "movement",
    id: "clip-win",
    name: "win",
    target: { kind: "element", id: "el-1" },
    length: 1600,
    strength: 1,
    hold: 400,
    easing: "soft",
    loop: { start: 900, end: 2000 },
    whole: [
      { at: 0, pose: [0, 0, 0, 1, 1] },
      { at: 1, pose: [0, -12, 0, 1, 1] },
    ],
    bones: [
      {
        boneId: "b2",
        keys: [
          { at: 0, pose: [0, 0, 0, 1, 1] },
          { at: 1, pose: [0, 0, 0.35, 1, 1] },
        ],
      },
    ],
    ...overrides,
  };
}

async function openWithMovement(
  movementOverrides: Partial<Movement> = {},
  autoSave = false,
  motionError?: string,
) {
  const scene = loadWholeGameScene();
  const rig = makeSampleRig(scene);
  const movement = makeMovement({
    target: rig.target,
    ...movementOverrides,
  });
  const motion = MotionDocument.parse({
    schemaVersion: 1,
    rigs: [rig],
    clips: [movement],
  });
  const store = makeMemoryStore(scene, motion, motionError);
  const doc = await openDocument(store, { autoSave });
  return { doc, movement, store };
}

function getMovement(
  doc: Awaited<ReturnType<typeof openWithMovement>>["doc"],
  clipId = "clip-win",
): Movement {
  const clip = doc.read().motion?.clips.find((c) => c.id === clipId);
  if (!clip || clip.kind !== "movement") {
    throw new Error(`Missing movement ${clipId}`);
  }
  return clip;
}

function bytesOf(
  doc: Awaited<ReturnType<typeof openWithMovement>>["doc"],
): string {
  const motion = doc.read().motion;
  if (!motion) throw new Error("Expected motion document");
  return JSON.stringify(motion);
}

describe("movement commands and loop rules", () => {
  function releaseAtOriginalStrength(
    doc: Awaited<ReturnType<typeof openWithMovement>>["doc"],
  ) {
    const strength = getMovement(doc).strength;
    expect(doc.beginGesture("strength")).toBe(true);
    for (const value of [1.75, strength]) {
      expect(
        doc.run(
          {
            kind: "set-movement-strength",
            clipId: "clip-win",
            strength: value,
          },
          { gesture: "strength" },
        ),
      ).toEqual({ ok: true, changed: true });
    }
    doc.endGesture("strength");
  }

  it("restores the saved scene and both history stacks after a no-op Strength release", async () => {
    const { doc, store } = await openWithMovement({}, true);
    const save = vi.spyOn(store, "saveAnimations");
    const initial = doc.read();
    const initialSizes = initial.sizes;
    releaseAtOriginalStrength(doc);
    expect(doc.read().motionChecksum).toBe(initial.motionChecksum);
    expect(doc.read().scene.animation?.motion).toBe(initial.motionChecksum);
    expect(BuiltScene.parse(doc.read().scene)).toEqual(initial.scene);
    expect(doc.read().sizes).toBe(initialSizes);
    expect(doc.read()).toMatchObject({ canUndo: false, canRedo: false });
    expect(save).not.toHaveBeenCalled();

    for (const strength of [1.25, 1.5]) {
      doc.run({ kind: "set-movement-strength", clipId: "clip-win", strength });
      await doc.save();
    }
    doc.undo();
    await doc.save();
    const savedSizes = doc.read().sizes;
    releaseAtOriginalStrength(doc);
    expect(doc.read().sizes).toBe(savedSizes);
    expect(doc.read()).toMatchObject({ canUndo: true, canRedo: true });
    expect(save).toHaveBeenCalledTimes(3);
    doc.redo();
    expect(getMovement(doc).strength).toBe(1.5);
    await doc.save();
    doc.undo();
    expect(getMovement(doc).strength).toBe(1.25);
    await doc.save();
    doc.undo();
    expect(getMovement(doc).strength).toBe(1);
    expect(doc.read().canUndo).toBe(false);
    await doc.save();
  });

  it("retries a refused autosave exactly once after a no-op Strength release", async () => {
    const { doc, store } = await openWithMovement({}, true);
    const save = vi.spyOn(store, "saveAnimations").mockResolvedValueOnce({
      ok: false,
      why: "refused",
      message: "Store refused the first write.",
    });
    doc.run({
      kind: "set-movement-strength",
      clipId: "clip-win",
      strength: 1.25,
    });
    await expect(doc.save()).resolves.toMatchObject({
      status: "not-saved",
      why: "refused",
    });
    expect(save).toHaveBeenCalledTimes(1);
    releaseAtOriginalStrength(doc);
    expect(doc.read().saveState.status, "release starts the retry").toBe(
      "saving",
    );
    await expect(doc.save()).resolves.toEqual({ status: "saved" });
    expect(save).toHaveBeenCalledTimes(2);
    expect(getMovement(doc).strength).toBe(1.25);
  });

  it("keeps the changed-on-disk failure after a no-op Strength release", async () => {
    const { doc, store } = await openWithMovement({}, true);
    const conflict = {
      why: "changed-on-disk",
      message: "The file changed on disk.",
    } as const;
    const save = vi.spyOn(store, "saveAnimations").mockResolvedValueOnce({
      ok: false,
      ...conflict,
    });
    doc.run({
      kind: "set-movement-strength",
      clipId: "clip-win",
      strength: 1.25,
    });
    const failed = { status: "not-saved", ...conflict };
    await expect(doc.save()).resolves.toEqual(failed);
    const { motion } = doc.read();
    if (!motion) throw new Error("Expected the edited movement");
    const checksum = await motionChecksum(motion);
    releaseAtOriginalStrength(doc);
    expect(doc.read().saveState).toEqual(failed);
    expect(save).toHaveBeenCalledTimes(1);
    expect(doc.read().motionChecksum).toBe(checksum);
  });

  it.each([false, true])(
    "coalesces a gesture with a pending store write, explicit save: %s",
    async (explicitSave) => {
      const { doc, store } = await openWithMovement({}, true);
      const save = vi.spyOn(store, "saveAnimations");
      let markStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        markStarted = resolve;
      });
      let finishWrite!: () => void;
      const finish = new Promise<void>((resolve) => {
        finishWrite = resolve;
      });
      const writing = doc.commitExternalStoreWrite(async ({ scene }) => {
        markStarted();
        await finish;
        const { motion } = doc.read();
        if (!motion || !scene.animation)
          throw new Error("Expected a movement scene");
        const checksum = await motionChecksum(motion);
        return {
          ok: true,
          revision: "external-write",
          scene: {
            ...scene,
            animation: { ...scene.animation, motion: checksum },
          },
          motion,
          motionChecksum: checksum,
          pictureFiles: {},
        };
      });
      await started;
      doc.run({
        kind: "set-movement-strength",
        clipId: "clip-win",
        strength: 1.25,
      });
      releaseAtOriginalStrength(doc);
      const saving = explicitSave ? doc.save() : undefined;
      const settled = new Promise<void>((resolve) => {
        const unsubscribe = doc.subscribe(() => {
          if (doc.read().saveState.status === "saving") return;
          unsubscribe();
          resolve();
        });
      });
      finishWrite();
      await writing;
      await settled;
      await saving;
      expect(doc.read().saveState).toEqual({ status: "saved" });
      expect(save).toHaveBeenCalledTimes(explicitSave ? 1 : 0);
    },
  );

  it("forgets a person's save request once that save has failed", async () => {
    const { doc, store } = await openWithMovement({}, true);
    let fail!: () => void;
    const save = vi.spyOn(store, "saveAnimations").mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          fail = () => {
            resolve({ ok: false, why: "refused", message: "No." });
          };
        }),
    );
    doc.run({
      kind: "set-movement-strength",
      clipId: "clip-win",
      strength: 1.25,
    });
    await vi.waitFor(() => {
      expect(save).toHaveBeenCalledTimes(1);
    });
    const saving = doc.save();
    fail();
    expect((await saving).status).toBe("not-saved");
    doc.undo();
    await vi.waitFor(() => {
      expect(doc.read().saveState).toEqual({ status: "saved" });
    });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])(
    "preserves save metadata when release comes first: %s",
    async (releaseFirst) => {
      const { doc, store } = await openWithMovement(
        {},
        true,
        "Motion size unavailable.",
      );
      const originalSave = store.saveAnimations.bind(store);
      let markStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        markStarted = resolve;
      });
      let finishSave!: () => void;
      const finish = new Promise<void>((resolve) => {
        finishSave = resolve;
      });
      const save = vi
        .spyOn(store, "saveAnimations")
        .mockImplementation(async (request) => {
          markStarted();
          await finish;
          return originalSave(request);
        });
      doc.run({
        kind: "set-movement-strength",
        clipId: "clip-win",
        strength: 1.25,
      });
      const saving = doc.save();
      await started;
      expect(doc.beginGesture("strength")).toBe(true);
      expect(
        doc.run(
          { kind: "set-movement-strength", clipId: "clip-win", strength: 1.75 },
          { gesture: "strength" },
        ),
      ).toEqual({ ok: true, changed: true });
      expect(doc.read().sizes.animationBytes).toBe("not-known");
      if (!releaseFirst) {
        finishSave();
        await saving;
        expect(doc.read().sizes.animationBytes).not.toBe("not-known");
      }
      expect(
        doc.run(
          { kind: "set-movement-strength", clipId: "clip-win", strength: 1.25 },
          { gesture: "strength" },
        ),
      ).toEqual({ ok: true, changed: true });
      doc.endGesture("strength");
      if (releaseFirst) {
        finishSave();
        await saving;
      }
      const settled = doc.read();
      expect(save).toHaveBeenCalledTimes(1);
      if (!settled.motion) throw new Error("Expected the saved movement");
      expect(settled.motionChecksum).toBe(await motionChecksum(settled.motion));
      expect(BuiltScene.parse(settled.scene).animation?.motion).toBe(
        settled.motionChecksum,
      );
      expect(settled.saveState).toEqual({ status: "saved" });
      expect(settled.sizes.animationBytes).not.toBe("not-known");
      doc.undo();
      expect(getMovement(doc).strength).toBe(1);
      await doc.save();
    },
  );

  it("keeps the exact same bytes when each control moves to both ends and back in one gesture", async () => {
    const { doc } = await openWithMovement();
    const initialBytes = bytesOf(doc);

    // Length: down to 300, up to 4000, back to 1600 in one gesture
    doc.beginGesture("len");
    expect(
      doc.run(
        { kind: "set-movement-length", clipId: "clip-win", length: 300 },
        { gesture: "len" },
      ).ok,
    ).toBe(true);
    expect(getMovement(doc).loop).toEqual({ start: 500, end: 700 });
    expect(
      doc.run(
        { kind: "set-movement-length", clipId: "clip-win", length: 4000 },
        { gesture: "len" },
      ).ok,
    ).toBe(true);
    expect(getMovement(doc).loop).toEqual({ start: 900, end: 4400 });
    expect(
      doc.run(
        { kind: "set-movement-length", clipId: "clip-win", length: 1600 },
        { gesture: "len" },
      ).ok,
    ).toBe(true);
    doc.endGesture("len");
    expect(bytesOf(doc)).toBe(initialBytes);
    expect(doc.read().canUndo).toBe(false);

    // Hold: down to 0, up to 2000, back to 400 in one gesture
    doc.beginGesture("hold");
    expect(
      doc.run(
        { kind: "set-movement-hold", clipId: "clip-win", hold: 0 },
        { gesture: "hold" },
      ).ok,
    ).toBe(true);
    expect(getMovement(doc).loop).toEqual({ start: 900, end: 1600 });
    expect(
      doc.run(
        { kind: "set-movement-hold", clipId: "clip-win", hold: 2000 },
        { gesture: "hold" },
      ).ok,
    ).toBe(true);
    expect(getMovement(doc).loop).toEqual({ start: 900, end: 3600 });
    expect(
      doc.run(
        { kind: "set-movement-hold", clipId: "clip-win", hold: 400 },
        { gesture: "hold" },
      ).ok,
    ).toBe(true);
    doc.endGesture("hold");
    expect(bytesOf(doc)).toBe(initialBytes);
    expect(doc.read().canUndo).toBe(false);

    // Strength: 0.2 -> 1.8 -> 1.0 in one gesture
    doc.beginGesture("str");
    expect(
      doc.run(
        { kind: "set-movement-strength", clipId: "clip-win", strength: 0.2 },
        { gesture: "str" },
      ).ok,
    ).toBe(true);
    expect(
      doc.run(
        { kind: "set-movement-strength", clipId: "clip-win", strength: 1.8 },
        { gesture: "str" },
      ).ok,
    ).toBe(true);
    expect(
      doc.run(
        { kind: "set-movement-strength", clipId: "clip-win", strength: 1 },
        { gesture: "str" },
      ).ok,
    ).toBe(true);
    doc.endGesture("str");
    expect(bytesOf(doc)).toBe(initialBytes);
    expect(doc.read().canUndo).toBe(false);

    // Loop start: 0 -> 1800 -> 900 in one gesture
    doc.beginGesture("loop-a");
    expect(
      doc.run(
        {
          kind: "set-movement-loop",
          clipId: "clip-win",
          loop: { start: 0, end: 2000 },
        },
        { gesture: "loop-a" },
      ).ok,
    ).toBe(true);
    expect(
      doc.run(
        {
          kind: "set-movement-loop",
          clipId: "clip-win",
          loop: { start: 1800, end: 2000 },
        },
        { gesture: "loop-a" },
      ).ok,
    ).toBe(true);
    expect(
      doc.run(
        {
          kind: "set-movement-loop",
          clipId: "clip-win",
          loop: { start: 900, end: 2000 },
        },
        { gesture: "loop-a" },
      ).ok,
    ).toBe(true);
    doc.endGesture("loop-a");
    expect(bytesOf(doc)).toBe(initialBytes);
    expect(doc.read().canUndo).toBe(false);

    // Loop end: 1100 -> 2000 in one gesture
    doc.beginGesture("loop-b");
    expect(
      doc.run(
        {
          kind: "set-movement-loop",
          clipId: "clip-win",
          loop: { start: 900, end: 1100 },
        },
        { gesture: "loop-b" },
      ).ok,
    ).toBe(true);
    expect(
      doc.run(
        {
          kind: "set-movement-loop",
          clipId: "clip-win",
          loop: { start: 900, end: 2000 },
        },
        { gesture: "loop-b" },
      ).ok,
    ).toBe(true);
    doc.endGesture("loop-b");
    expect(bytesOf(doc)).toBe(initialBytes);
    expect(doc.read().canUndo).toBe(false);
  });

  it("keeps the exact same bytes across two gestures when the loop still fits", async () => {
    const { doc } = await openWithMovement({
      length: 1600,
      hold: 400,
      loop: { start: 500, end: 1500 },
    });
    const initialBytes = bytesOf(doc);

    doc.beginGesture("g1");
    doc.run(
      { kind: "set-movement-length", clipId: "clip-win", length: 2200 },
      { gesture: "g1" },
    );
    doc.endGesture("g1");
    expect(getMovement(doc).loop).toEqual({ start: 500, end: 1500 });

    doc.beginGesture("g2");
    doc.run(
      { kind: "set-movement-length", clipId: "clip-win", length: 1600 },
      { gesture: "g2" },
    );
    doc.endGesture("g2");
    expect(bytesOf(doc)).toBe(initialBytes);
  });

  it("follows full time when loop end stood at full time, keeps inner end, and moves both in when full time shrinks", async () => {
    // End at full time follows
    const fullDoc = (
      await openWithMovement({
        length: 1600,
        hold: 400,
        loop: { start: 900, end: 2000 },
      })
    ).doc;
    fullDoc.run({
      kind: "set-movement-length",
      clipId: "clip-win",
      length: 2000,
    });
    expect(getMovement(fullDoc).loop).toEqual({ start: 900, end: 2400 });
    fullDoc.run({ kind: "set-movement-hold", clipId: "clip-win", hold: 600 });
    expect(getMovement(fullDoc).hold).toBe(600);
    expect(getMovement(fullDoc).loop).toEqual({ start: 900, end: 2600 });

    // Inner end stays when growing, moves in when shrinking
    const innerDoc = (
      await openWithMovement({
        length: 1600,
        hold: 400,
        loop: { start: 900, end: 1500 },
      })
    ).doc;
    innerDoc.run({
      kind: "set-movement-length",
      clipId: "clip-win",
      length: 2000,
    });
    expect(getMovement(innerDoc).loop).toEqual({ start: 900, end: 1500 });
    innerDoc.run({
      kind: "set-movement-length",
      clipId: "clip-win",
      length: 400,
    });
    expect(getMovement(innerDoc).loop).toEqual({ start: 600, end: 800 });
  });

  it("rejects out-of-bounds values from both sides", async () => {
    const { doc } = await openWithMovement();

    expect(
      doc.run({
        kind: "set-movement-length",
        clipId: "clip-win",
        length: MOVEMENT_LENGTH_MIN_MS - 100,
      }).ok,
    ).toBe(false);
    expect(
      doc.run({
        kind: "set-movement-length",
        clipId: "clip-win",
        length: MOVEMENT_LENGTH_MAX_MS + 100,
      }).ok,
    ).toBe(false);

    expect(
      doc.run({
        kind: "set-movement-hold",
        clipId: "clip-win",
        hold: MOVEMENT_HOLD_MIN_MS - 100,
      }).ok,
    ).toBe(false);
    expect(
      doc.run({
        kind: "set-movement-hold",
        clipId: "clip-win",
        hold: MOVEMENT_HOLD_MAX_MS + 100,
      }).ok,
    ).toBe(false);

    expect(
      doc.run({
        kind: "set-movement-strength",
        clipId: "clip-win",
        strength: -0.1,
      }).ok,
    ).toBe(false);
    expect(
      doc.run({
        kind: "set-movement-strength",
        clipId: "clip-win",
        strength: 2.1,
      }).ok,
    ).toBe(false);

    expect(
      doc.run({
        kind: "set-movement-loop",
        clipId: "clip-win",
        loop: { start: -100, end: 1000 },
      }).ok,
    ).toBe(false);
    expect(
      doc.run({
        kind: "set-movement-loop",
        clipId: "clip-win",
        loop: { start: 900, end: 2100 },
      }).ok,
    ).toBe(false);
    expect(
      doc.run({
        kind: "set-movement-loop",
        clipId: "clip-win",
        loop: { start: 900, end: 900 + MOVEMENT_LOOP_MIN_GAP_MS - 50 },
      }).ok,
    ).toBe(false);
  });

  it("widens Length and Hold ranges for out-of-range stored values, preserves off-step values, and treats unreachable loops as plays once", async () => {
    const { doc, movement } = await openWithMovement({
      length: 5250,
      hold: 2550,
      strength: 0,
      loop: { start: 8000, end: 9000 },
    });

    expect(movementLengthSliderRange(movement)).toEqual({
      min: 300,
      max: 5250,
      step: 100,
    });
    expect(movementHoldSliderRange(movement)).toEqual({
      min: 0,
      max: 2550,
      step: 100,
    });
    expect(movementLoops(movement)).toBe(false);

    // Changing strength preserves off-step length, hold, and unreachable loop
    doc.run({
      kind: "set-movement-strength",
      clipId: "clip-win",
      strength: 0.5,
    });
    const updated = getMovement(doc);
    expect(updated.length).toBe(5250);
    expect(updated.hold).toBe(2550);
    expect(updated.loop).toEqual({ start: 8000, end: 9000 });
    expect(updated.strength).toBe(0.5);

    // Turning Repeat on uses 0 to fullTime
    expect(defaultMovementLoop(updated)).toEqual({ start: 0, end: 7800 });

    // Stored low length widens min downward
    const shortClip = makeMovement({ length: 150, hold: 0 });
    expect(movementLengthSliderRange(shortClip)).toEqual({
      min: 150,
      max: 4000,
      step: 100,
    });
  });

  it("undoes each command kind byte for byte and cancelGesture leaves no undo step", async () => {
    const { doc } = await openWithMovement();
    const b0 = bytesOf(doc);

    doc.run({ kind: "set-movement-length", clipId: "clip-win", length: 2400 });
    const b1 = bytesOf(doc);
    expect(b1).not.toBe(b0);

    doc.run({
      kind: "set-movement-strength",
      clipId: "clip-win",
      strength: 1.5,
    });
    const b2 = bytesOf(doc);
    expect(b2).not.toBe(b1);

    doc.run({ kind: "set-movement-hold", clipId: "clip-win", hold: 1000 });
    const b3 = bytesOf(doc);
    expect(b3).not.toBe(b2);

    doc.run({
      kind: "set-movement-easing",
      clipId: "clip-win",
      easing: "bouncy",
    });
    const b4 = bytesOf(doc);
    expect(b4).not.toBe(b3);

    doc.run({ kind: "set-movement-loop", clipId: "clip-win", loop: undefined });
    const b5 = bytesOf(doc);
    expect(b5).not.toBe(b4);

    expect(doc.undo()).toBe(true);
    expect(bytesOf(doc)).toBe(b4);
    expect(doc.undo()).toBe(true);
    expect(bytesOf(doc)).toBe(b3);
    expect(doc.undo()).toBe(true);
    expect(bytesOf(doc)).toBe(b2);
    expect(doc.undo()).toBe(true);
    expect(bytesOf(doc)).toBe(b1);
    expect(doc.undo()).toBe(true);
    expect(bytesOf(doc)).toBe(b0);
    expect(doc.read().canUndo).toBe(false);

    // Cancelled gesture leaves no step
    doc.beginGesture("cancel-test");
    doc.run(
      { kind: "set-movement-strength", clipId: "clip-win", strength: 1.7 },
      { gesture: "cancel-test" },
    );
    doc.cancelGesture("cancel-test");
    expect(bytesOf(doc)).toBe(b0);
    expect(doc.read().canUndo).toBe(false);
  });

  it("clamps loop ends to 0.1 s steps and 0.2 s minimum gap", () => {
    expect(clampMovementLoopStartMs(1850, 2000)).toBe(1800);
    expect(clampMovementLoopStartMs(1950, 2000)).toBe(1800);
    expect(clampMovementLoopStartMs(-200, 2000)).toBe(0);

    expect(clampMovementLoopEndMs(950, 900, 2000)).toBe(1100);
    expect(clampMovementLoopEndMs(2300, 900, 2000)).toBe(2000);
  });

  it("describes movement capabilities accurately", () => {
    const bendsOnly = makeMovement({ whole: undefined });
    expect(movementKindSentence(bendsOnly)).toBe("The picture bends.");

    const wholeOnly = makeMovement({ bones: [] });
    expect(movementKindSentence(wholeOnly)).toBe(
      "The picture moves as a whole.",
    );
    expect(movementKindSentence(makeMovement({}))).toBe(
      "The picture moves as a whole and bends.",
    );

    const picturesOnly = makeMovement({
      whole: undefined,
      bones: [],
      pictures: [{ partId: "p1", keys: [{ at: 0.5, picture: "alt" }] }],
    });
    expect(movementKindSentence(picturesOnly)).toBe("The picture changes.");

    const bendsAndPictures = makeMovement({
      whole: undefined,
      pictures: [{ partId: "p1", keys: [{ at: 0.5, picture: "alt" }] }],
    });
    expect(movementKindSentence(bendsAndPictures)).toBe(
      "The picture bends. The picture changes.",
    );

    const wholeAndPictures = makeMovement({
      bones: [],
      pictures: [{ partId: "p1", keys: [{ at: 0.5, picture: "alt" }] }],
    });
    expect(movementKindSentence(wholeAndPictures)).toBe(
      "The picture moves as a whole. The picture changes.",
    );
  });

  it("keeps the committed sizes object during a gesture, updates after end, and restores after cancel", async () => {
    const { doc } = await openWithMovement({
      length: 1600,
      hold: 400,
      strength: 1,
    });
    const sizesBefore = doc.read().sizes;

    doc.beginGesture("g-end");
    doc.run(
      { kind: "set-movement-strength", clipId: "clip-win", strength: 1.55 },
      { gesture: "g-end" },
    );
    expect(doc.read().sizes).toBe(sizesBefore);
    doc.run(
      { kind: "set-movement-length", clipId: "clip-win", length: 2345 },
      { gesture: "g-end" },
    );
    expect(doc.read().sizes).toBe(sizesBefore);
    doc.run(
      {
        kind: "set-movement-loop",
        clipId: "clip-win",
        loop: { start: 345, end: 1987 },
      },
      { gesture: "g-end" },
    );
    expect(doc.read().sizes).toBe(sizesBefore);
    doc.endGesture("g-end");
    const sizesAfterEnd = doc.read().sizes;
    expect(sizesAfterEnd).not.toBe(sizesBefore);
    expect(sizesAfterEnd.motionBytes).toBe(motionGzipBytes(doc.read().motion));
    expect(sizesAfterEnd.motionBytes).not.toBe(sizesBefore.motionBytes);

    doc.beginGesture("g-cancel");
    doc.run(
      { kind: "set-movement-loop", clipId: "clip-win", loop: undefined },
      { gesture: "g-cancel" },
    );
    expect(doc.read().sizes).toBe(sizesAfterEnd);
    doc.cancelGesture("g-cancel");
    expect(doc.read().sizes).toBe(sizesAfterEnd);
    expect(doc.read().sizes.motionBytes).toBe(
      motionGzipBytes(doc.read().motion),
    );
  });

  it("restores an out-of-range stored loop verbatim when Length returns to baseline in one gesture", async () => {
    const { doc } = await openWithMovement({
      length: 2800,
      hold: 0,
      loop: { start: 600, end: 3500 },
    });
    const initialBytes = bytesOf(doc);

    doc.beginGesture("len-stored-loop");
    expect(
      doc.run(
        { kind: "set-movement-length", clipId: "clip-win", length: 2000 },
        { gesture: "len-stored-loop" },
      ).ok,
    ).toBe(true);
    expect(getMovement(doc).loop).toEqual({ start: 600, end: 2000 });
    expect(
      doc.run(
        { kind: "set-movement-length", clipId: "clip-win", length: 2800 },
        { gesture: "len-stored-loop" },
      ).ok,
    ).toBe(true);
    expect(getMovement(doc).loop).toEqual({ start: 600, end: 3500 });
    doc.endGesture("len-stored-loop");

    expect(getMovement(doc).loop).toEqual({ start: 600, end: 3500 });
    expect(bytesOf(doc)).toBe(initialBytes);
    expect(doc.read().canUndo).toBe(false);
  });
});
