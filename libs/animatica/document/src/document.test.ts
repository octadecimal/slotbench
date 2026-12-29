import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import {
  MotionDocument,
  motionChecksum,
  type Clip,
  type Rig,
} from "@slotbench/motion";
import { BuiltScene } from "@slotbench/scene";
import { gzip } from "pako";
import { describe, expect, it } from "vitest";
import {
  addedClipDifference,
  computeSizes,
  isAnimaticaPictureId,
  makePictureId,
  motionGzipBytes,
  openDocument,
  sha256Hex,
  utf8Bytes,
  type AddPicturesRequest,
  type AddPicturesResult,
  type DocumentCommand,
  type OpenedScene,
  type PictureFile,
  type ReplacePictureRequest,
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
  return BuiltScene.parse(JSON.parse(readFileSync(path, "utf8")));
}

function firstSymbol(scene: BuiltScene) {
  const sym = scene.symbols?.[0];
  if (!sym) throw new Error("Expected a symbol in whole-game fixture");
  return sym;
}

function makeRig(scene: BuiltScene): Rig {
  const sym = firstSymbol(scene);
  const variant = scene.variants.find((v) => v.id === sym.variantId);
  if (!variant) throw new Error("Expected variant for symbol");
  return {
    target: { kind: "symbol", id: sym.id },
    variant,
    bones: [{ id: "root", name: "root", joint: { x: 100, y: 100 } }],
    parts: [
      {
        id: "body",
        pictureId: variant.id,
        region: {
          x: 0,
          y: 0,
          width: variant.crop.output.width,
          height: variant.crop.output.height,
        },
        mesh: {
          vertices: [
            [0, 0, [["root", 1]]],
            [100, 0, [["root", 1]]],
            [50, 100, [["root", 1]]],
          ],
          indices: [0, 1, 2],
        },
      },
    ],
  };
}

function makeMovementClip(
  id: string,
  name: string,
  symbolId: string,
  strength = 1,
): Clip {
  return {
    kind: "movement",
    id,
    name,
    target: { kind: "symbol", id: symbolId },
    length: 800,
    strength,
    hold: 100,
    easing: "soft",
    bones: [
      {
        boneId: "root",
        keys: [
          { at: 0, pose: [0, 0, 0, 1, 1] },
          { at: 0.5, pose: [0, -10, 0.1, 1.05, 0.95] },
          { at: 1, pose: [0, 0, 0, 1, 1] },
        ],
      },
    ],
  };
}

function makeEffectClip(id: string, name: string, pictureId?: string): Clip {
  return {
    kind: "effect",
    id,
    name,
    place: { kind: "screen" },
    length: 1500,
    recipe: {
      kind: "particles",
      emission: { kind: "burst", count: 12 },
      life: [400, 800],
      speed: [50, 150],
      angle: [-1, 1],
      drag: 0.1,
      gravity: 200,
      spin: [-2, 2],
      size: [[0, 24]],
      opacity: [
        [0, 1],
        [1, 0],
      ],
      color: [[0, 0xffcc00]],
      sprite:
        pictureId !== undefined
          ? { kind: "picture", pictureId }
          : { kind: "shape", shape: "star" },
    },
  };
}

function makeFramesClip(id: string, name: string, sheet: string): Clip {
  return {
    kind: "frames",
    id,
    name,
    place: { kind: "screen" },
    length: 600,
    sheet,
    count: 6,
    columns: 3,
    fps: 12,
    repeat: false,
  };
}

/** Deterministic PRNG (Mulberry32) for fixed-seed fuzz tests. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function cloneMotion(
  doc: MotionDocument | undefined,
): MotionDocument | undefined {
  if (!doc) return undefined;
  return MotionDocument.parse(JSON.parse(JSON.stringify(doc)));
}

function createMemoryStore(
  initialScene: BuiltScene,
  options?: {
    readonly pictureFiles?: Record<string, PictureFile>;
    readonly pictureBytes?: Record<string, Uint8Array>;
    readonly motion?: MotionDocument | undefined;
    readonly motionChecksum?: string | undefined;
    readonly clientBytes?: number;
    readonly onSave?: (req: SaveAnimationsRequest) => Promise<void> | void;
  },
) {
  let scene = BuiltScene.parse(JSON.parse(JSON.stringify(initialScene)));
  let motion = cloneMotion(options?.motion);
  let checksum =
    options?.motionChecksum ??
    (motion ? sha256Hex(JSON.stringify(motion)) : undefined);
  const pictureFiles: Record<string, PictureFile> = {
    ...(options?.pictureFiles ?? {}),
  };
  for (const v of scene.variants) {
    pictureFiles[v.id] ??= { file: `images/${v.id}.png`, bytes: 1000 };
  }
  const pictureBytes = new Map<string, Uint8Array>(
    Object.entries(options?.pictureBytes ?? {}),
  );
  for (const id of Object.keys(pictureFiles)) {
    if (!pictureBytes.has(id)) {
      pictureBytes.set(id, Uint8Array.from([137, 80, 78, 71, id.length]));
    }
  }

  let revCounter = 1;
  let revision = `rev-${revCounter.toString()}`;
  let activeSaves = 0;
  let maxConcurrentSaves = 0;
  let saveCalls = 0;
  let externalPictureChanged = false;
  let externalDiskChanged = false;

  const store: SceneStore = {
    open(): Promise<OpenedScene> {
      return Promise.resolve({
        scene: BuiltScene.parse(JSON.parse(JSON.stringify(scene))),
        motion: cloneMotion(motion),
        motionChecksum: checksum,
        revision,
        pictureFiles: { ...pictureFiles },
        ...(options?.clientBytes !== undefined
          ? { clientBytes: options.clientBytes }
          : {}),
        title: "Whole Game",
      });
    },
    readPicture(pictureId): Promise<Uint8Array> {
      const bytes = pictureBytes.get(pictureId);
      if (!bytes) return Promise.reject(new Error(`Missing ${pictureId}`));
      return Promise.resolve(Uint8Array.from(bytes));
    },
    async saveAnimations(
      request: SaveAnimationsRequest,
    ): Promise<SaveAnimationsResult> {
      saveCalls += 1;
      activeSaves += 1;
      maxConcurrentSaves = Math.max(maxConcurrentSaves, activeSaves);
      try {
        await options?.onSave?.(request);
        if (externalDiskChanged || request.revision !== revision) {
          return {
            ok: false,
            why: "changed-on-disk",
            message: "The folder changed on disk.",
          };
        }
        motion = cloneMotion(request.motion);
        checksum = motion ? sha256Hex(JSON.stringify(motion)) : undefined;
        const nextScene: BuiltScene = { ...scene };
        if (motion && checksum) {
          nextScene.animation = {
            motion: checksum,
            pictures: [...request.pictures],
            fitted: [...request.fitted],
          };
        } else {
          delete nextScene.animation;
        }
        scene = BuiltScene.parse(nextScene);
        revCounter += 1;
        revision = `rev-${revCounter.toString()}`;
        return {
          ok: true,
          revision,
          scene: BuiltScene.parse(JSON.parse(JSON.stringify(scene))),
          motion: cloneMotion(motion),
          motionChecksum: checksum,
          pictureFiles: { ...pictureFiles },
        };
      } finally {
        activeSaves -= 1;
      }
    },
    addPictures(request: AddPicturesRequest): Promise<AddPicturesResult> {
      if (externalDiskChanged || request.revision !== revision) {
        return Promise.resolve({
          ok: false,
          why: "changed-on-disk",
          message: "The folder changed on disk.",
        });
      }
      const added = request.pictures.map((pic) => {
        const hash = sha256Hex(pic.png);
        const id = makePictureId(pic.subject, hash);
        pictureBytes.set(id, Uint8Array.from(pic.png));
        pictureFiles[id] = {
          file: `images/${id}.png`,
          bytes: pic.png.byteLength,
        };
        return {
          id,
          width: 64,
          height: 64,
          deliveryFile: `images/${id}.png`,
          deliveryBytes: pic.png.byteLength,
        };
      });
      const nextMotion: MotionDocument = request.motion ??
        motion ?? { schemaVersion: 1, rigs: [], clips: [] };
      motion = MotionDocument.parse(nextMotion);
      checksum = sha256Hex(JSON.stringify(motion));
      const existingPics = scene.animation?.pictures ?? [];
      const pics = [...new Set([...existingPics, ...added.map((a) => a.id)])];
      scene = BuiltScene.parse({
        ...scene,
        animation: {
          motion: checksum,
          pictures: pics,
          fitted: [...(request.fitted ?? scene.animation?.fitted ?? [])],
        },
      });
      revCounter += 1;
      revision = `rev-${revCounter.toString()}`;
      return Promise.resolve({
        ok: true,
        revision,
        added,
        scene: BuiltScene.parse(JSON.parse(JSON.stringify(scene))),
        motion: cloneMotion(motion),
        motionChecksum: checksum,
        pictureFiles: { ...pictureFiles },
      });
    },
    replacePicture(
      request: ReplacePictureRequest,
    ): Promise<ReplacePictureResult> {
      if (externalDiskChanged || request.revision !== revision) {
        return Promise.resolve({
          ok: false,
          why: "changed-on-disk",
          message: "The folder changed on disk.",
        });
      }
      if (externalPictureChanged) {
        return Promise.resolve({
          ok: false,
          why: "picture-changed",
          message: "The expected picture has changed.",
        });
      }
      const sym =
        request.target.kind === "symbol"
          ? scene.symbols?.find((s) => s.id === request.target.id)
          : undefined;
      if (!sym) {
        return Promise.resolve({
          ok: false,
          why: "refused",
          message: "Target not found.",
        });
      }
      if (sym.variantId !== request.expectedPictureId) {
        return Promise.resolve({
          ok: false,
          why: "picture-changed",
          message: "The expected picture has changed.",
        });
      }
      let nextVariant;
      if (request.restore) {
        nextVariant = request.restore.variant;
        if (request.restore.png) {
          pictureBytes.set(
            nextVariant.id,
            Uint8Array.from(request.restore.png),
          );
          pictureFiles[nextVariant.id] = {
            file: `images/${nextVariant.id}.png`,
            bytes: request.restore.png.byteLength,
          };
        }
      } else if (request.png) {
        const oldVariant = scene.variants.find((v) => v.id === sym.variantId);
        if (!oldVariant) {
          return Promise.resolve({
            ok: false,
            why: "refused",
            message: "Old variant missing.",
          });
        }
        const id = makePictureId(request.target, sha256Hex(request.png));
        nextVariant = {
          ...oldVariant,
          id,
          sourceId: `${id}-source`,
        };
        pictureBytes.set(id, Uint8Array.from(request.png));
        pictureFiles[id] = {
          file: `images/${id}.png`,
          bytes: request.png.byteLength,
        };
      } else {
        return Promise.resolve({
          ok: false,
          why: "refused",
          message: "No picture provided.",
        });
      }
      const variants = [
        ...scene.variants.filter(
          (v) => v.id !== sym.variantId && v.id !== nextVariant.id,
        ),
        nextVariant,
      ];
      scene = BuiltScene.parse({
        ...scene,
        variants,
        symbols: scene.symbols?.map((s) =>
          s.id === sym.id ? { ...s, variantId: nextVariant.id } : s,
        ),
      });
      revCounter += 1;
      revision = `rev-${revCounter.toString()}`;
      return Promise.resolve({
        ok: true,
        revision,
        pictureId: nextVariant.id,
        variant: nextVariant,
        scene: BuiltScene.parse(JSON.parse(JSON.stringify(scene))),
        pictureFiles: { ...pictureFiles },
      });
    },
  };

  return {
    store,
    pictureBytes,
    getRevision: () => revision,
    getMaxConcurrentSaves: () => maxConcurrentSaves,
    getSaveCalls: () => saveCalls,
    simulateExternalDiskChange: () => {
      externalDiskChanged = true;
    },
    simulateExternalPictureChange: () => {
      externalPictureChanged = true;
    },
  };
}

describe("hash and gzip parity", () => {
  it("matches @slotbench/motion motionChecksum across varied documents", async () => {
    const scene = loadWholeGameScene();
    const symId = firstSymbol(scene).id;
    const docs: MotionDocument[] = [
      MotionDocument.parse({ schemaVersion: 1, rigs: [], clips: [] }),
      MotionDocument.parse({
        schemaVersion: 1,
        rigs: [makeRig(scene)],
        clips: [
          makeMovementClip("c1", "Idle — café 🎰", symId, 0.75),
          makeEffectClip("c2", "Sparkle ✨"),
        ],
      }),
    ];
    for (const doc of docs) {
      expect(sha256Hex(JSON.stringify(doc))).toBe(await motionChecksum(doc));
    }
  });

  it("measures real RFC 1952 gzip level 9 bytes matching compact JSON round-trip", () => {
    const scene = loadWholeGameScene();
    const symId = firstSymbol(scene).id;
    const doc = MotionDocument.parse({
      schemaVersion: 1,
      rigs: [makeRig(scene)],
      clips: [
        makeMovementClip("c1", "Idle", symId, 1),
        makeEffectClip("c2", "Coins"),
      ],
    });
    const compact = JSON.stringify(doc);
    const compressed = gzip(utf8Bytes(compact), { level: 9 });
    expect(gunzipSync(compressed).toString("utf8")).toBe(compact);
    expect(motionGzipBytes(doc)).toBe(compressed.byteLength);
    // Real gzip level 9 stays within a few bytes of Node's zlib level 9.
    const nodeBytes = gzipSync(Buffer.from(compact, "utf8"), {
      level: 9,
    }).byteLength;
    expect(Math.abs(motionGzipBytes(doc) - nodeBytes)).toBeLessThanOrEqual(8);
  });

  it("creates valid Animatica picture IDs from subject and checksum prefix", () => {
    const id = makePictureId(
      { kind: "symbol", id: "sym.wild-1" },
      "abcdef1234567890".repeat(4),
    );
    expect(id).toBe("animatica-sym_wild-1-abcdef12");
    expect(isAnimaticaPictureId(id)).toBe(true);
    expect(isAnimaticaPictureId("cherry-1")).toBe(false);
    expect(isAnimaticaPictureId("animatica-cherry-nothex00")).toBe(false);
  });
});

describe("sizes and problems", () => {
  it("counts unique delivery files once, leaves unknown clientBytes as not-known, and computes clip delta", () => {
    const scene = loadWholeGameScene();
    const sharedFiles: Record<string, PictureFile> = {};
    for (const v of scene.variants) {
      sharedFiles[v.id] = {
        file: v.id.endsWith("-shadow")
          ? "images/shared-clear.png"
          : `images/${v.id}.png`,
        bytes: v.id.endsWith("-shadow") ? 500 : 1200,
      };
      if (v.maskId) {
        sharedFiles[v.maskId] = { file: `images/${v.maskId}.png`, bytes: 400 };
      }
      if (v.effects) {
        sharedFiles[v.effects.shadow] = {
          file: "images/shared-clear.png",
          bytes: 500,
        };
        sharedFiles[v.effects.glow] = {
          file: "images/shared-clear.png",
          bytes: 500,
        };
      }
    }
    if (scene.grid.maskId) {
      sharedFiles[scene.grid.maskId] = {
        file: `images/${scene.grid.maskId}.png`,
        bytes: 700,
      };
    }
    sharedFiles["animatica-sheet-11111111"] = {
      file: "images/animatica-sheet-11111111.png",
      bytes: 16_207,
    };

    const emptySizes = computeSizes(scene, undefined, sharedFiles);
    expect(emptySizes.clientBytes).toBe("not-known");
    expect(emptySizes.totalBytes).toBe("not-known");
    expect(emptySizes.motionBytes).toBe(0);

    const uniqueArtwork = new Map<string, number>();
    for (const v of scene.variants) {
      for (const id of [v.id, v.maskId, v.effects?.shadow, v.effects?.glow]) {
        const entry = id ? sharedFiles[id] : undefined;
        if (entry) {
          uniqueArtwork.set(entry.file, entry.bytes);
        }
      }
    }
    const gridMaskEntry = scene.grid.maskId
      ? sharedFiles[scene.grid.maskId]
      : undefined;
    if (gridMaskEntry) {
      uniqueArtwork.set(gridMaskEntry.file, gridMaskEntry.bytes);
    }
    const expectedArtwork = [...uniqueArtwork.values()].reduce(
      (a, b) => a + b,
      0,
    );
    expect(emptySizes.artworkBytes).toBe(expectedArtwork);

    const framesClip = makeFramesClip(
      "splash",
      "Honey splash",
      "animatica-sheet-11111111",
    );
    const diff = addedClipDifference(scene, undefined, sharedFiles, framesClip);
    expect(diff.pictureDeltaBytes).toBe(16_207);
    expect(diff.motionDeltaBytes).toBe(
      motionGzipBytes({ schemaVersion: 1, rigs: [], clips: [framesClip] }),
    );
    expect(diff.deltaBytes).toBe(
      diff.motionDeltaBytes + diff.pictureDeltaBytes,
    );

    const motionWithOne: MotionDocument = {
      schemaVersion: 1,
      rigs: [],
      clips: [framesClip],
    };
    const secondFrames = makeFramesClip(
      "splash-2",
      "Second splash",
      "animatica-sheet-11111111",
    );
    const diffShared = addedClipDifference(
      scene,
      motionWithOne,
      sharedFiles,
      secondFrames,
    );
    expect(diffShared.pictureDeltaBytes).toBe(0);
    expect(diffShared.deltaBytes).toBe(diffShared.motionDeltaBytes);

    const known = computeSizes(scene, motionWithOne, sharedFiles, {
      clientBytes: 412_000,
    });
    expect(known.clientBytes).toBe(412_000);
    expect(known.totalBytes).toBe(
      known.artworkBytes + known.animationBytes + 412_000,
    );
  });

  it("reports problems directly from @slotbench/motion problems()", async () => {
    const scene = loadWholeGameScene();
    const badScene: BuiltScene = {
      ...scene,
      animation: {
        motion: "a".repeat(64),
        pictures: [],
        fitted: [],
      },
    };
    const { store } = createMemoryStore(badScene, {
      motion: undefined,
      motionChecksum: undefined,
    });
    const doc = await openDocument(store);
    expect(doc.read().problems.map((p) => p.code)).toContain(
      "missing-document",
    );

    const { store: wrongStore } = createMemoryStore(badScene, {
      motion: { schemaVersion: 1, rigs: [], clips: [] },
      motionChecksum: "b".repeat(64),
    });
    const wrongDoc = await openDocument(wrongStore);
    expect(wrongDoc.read().problems.map((p) => p.code)).toContain(
      "wrong-checksum",
    );
  });
});

describe("commands, gestures, and 100 random commands undone across 25 seeds", () => {
  it("groups a drag of 100 changes with one gesture into a single undo/redo step", async () => {
    const scene = loadWholeGameScene();
    const symId = firstSymbol(scene).id;
    const { store } = createMemoryStore(scene);
    const doc = await openDocument(store);

    const baseClip = makeMovementClip("wave", "Wave", symId, 1.0);
    expect(
      doc.run({ kind: "add-clip", clip: baseClip, rig: makeRig(scene) }),
    ).toEqual({
      ok: true,
      changed: true,
    });
    const beforeDrag = JSON.stringify([doc.read().scene, doc.read().motion]);

    for (let i = 1; i <= 100; i += 1) {
      const nextStrength = Number((0.2 + (i / 100) * 1.6).toFixed(4));
      const updated = makeMovementClip("wave", "Wave", symId, nextStrength);
      const res = doc.run(
        { kind: "change-clip", clipId: "wave", clip: updated },
        { gesture: "drag-strength" },
      );
      expect(res.ok).toBe(true);
    }
    doc.endGesture();
    const afterDrag = JSON.stringify([doc.read().scene, doc.read().motion]);
    expect(afterDrag).not.toBe(beforeDrag);

    expect(doc.undo()).toBe(true);
    expect(JSON.stringify([doc.read().scene, doc.read().motion])).toBe(
      beforeDrag,
    );

    expect(doc.redo()).toBe(true);
    expect(JSON.stringify([doc.read().scene, doc.read().motion])).toBe(
      afterDrag,
    );
  });

  const seeds = Array.from({ length: 25 }, (_, i) => 1001 + i * 7919);

  it.each(seeds)(
    "undoes 100 random commands back to exact bytes at every step (seed %i)",
    async (seed) => {
      const scene = loadWholeGameScene();
      const symId = firstSymbol(scene).id;
      const { store } = createMemoryStore(scene);
      const doc = await openDocument(store);
      const rand = mulberry32(seed);

      const snapshotBytes = () =>
        JSON.stringify([
          doc.read().scene,
          doc.read().motion ?? null,
          doc.read().motionChecksum ?? null,
        ]);

      const history: string[] = [snapshotBytes()];
      let clipCounter = 0;

      for (let step = 0; step < 100; step += 1) {
        const clips = doc.read().motion?.clips ?? [];
        const pick = rand();
        let command: DocumentCommand;

        if (clips.length === 0 || pick < 0.35) {
          clipCounter += 1;
          const id = `clip-${seed.toString()}-${clipCounter.toString()}`;
          const name = `Clip ${clipCounter.toString()}`;
          const clip =
            rand() < 0.5
              ? makeMovementClip(
                  id,
                  name,
                  symId,
                  Number((0.3 + rand() * 1.4).toFixed(3)),
                )
              : makeEffectClip(id, name);
          command = { kind: "add-clip", clip };
        } else if (pick < 0.6) {
          const target = clips[Math.floor(rand() * clips.length)];
          if (!target) continue;
          const suffix = Math.floor(rand() * 1000);
          command = {
            kind: "rename-clip",
            clipId: target.id,
            name: `Renamed ${step.toString()}-${suffix.toString()}`,
          };
        } else if (pick < 0.85) {
          const target = clips[Math.floor(rand() * clips.length)];
          if (!target) continue;
          const updated: Clip =
            target.kind === "movement"
              ? {
                  ...target,
                  strength: Number((0.2 + rand() * 1.6).toFixed(3)),
                  hold: Math.floor(rand() * 500),
                }
              : target.kind === "effect"
                ? { ...target, length: 500 + Math.floor(rand() * 2000) }
                : target;
          command = { kind: "change-clip", clipId: target.id, clip: updated };
        } else {
          const target = clips[Math.floor(rand() * clips.length)];
          if (!target) continue;
          command = { kind: "remove-clip", clipId: target.id };
        }

        const res = doc.run(command);
        if (res.ok && res.changed) {
          history.push(snapshotBytes());
        }
      }

      expect(history.length).toBeGreaterThan(50);

      for (let idx = history.length - 2; idx >= 0; idx -= 1) {
        expect(doc.undo()).toBe(true);
        expect(snapshotBytes()).toBe(history[idx]);
      }
      expect(doc.undo()).toBe(false);
      expect(doc.read().canUndo).toBe(false);

      for (let idx = 1; idx < history.length; idx += 1) {
        expect(doc.redo()).toBe(true);
        expect(snapshotBytes()).toBe(history[idx]);
      }
      expect(doc.redo()).toBe(false);
    },
  );
});

describe("saving concurrency, conflicts, and picture undo", () => {
  it("never runs two saves at once and folds changes made during a save into the next save", async () => {
    const scene = loadWholeGameScene();
    const symId = firstSymbol(scene).id;
    let releaseFirstSave: (() => void) | undefined;
    let firstSaveStarted: (() => void) | undefined;
    const firstStarted = new Promise<void>((resolve) => {
      firstSaveStarted = resolve;
    });
    let callNum = 0;

    const mem = createMemoryStore(scene, {
      onSave: async () => {
        callNum += 1;
        if (callNum === 1) {
          firstSaveStarted?.();
          await new Promise<void>((resolve) => {
            releaseFirstSave = resolve;
          });
        }
      },
    });

    const doc = await openDocument(mem.store);
    doc.run({
      kind: "add-clip",
      clip: makeMovementClip("c1", "First", symId, 1),
    });

    const firstSave = doc.save();
    await firstStarted;
    expect(doc.read().saveState).toEqual({ status: "saving" });

    doc.run({ kind: "rename-clip", clipId: "c1", name: "Second" });
    const secondSave = doc.save();

    releaseFirstSave?.();
    const [r1, r2] = await Promise.all([firstSave, secondSave]);
    expect(r1).toEqual({ status: "saved" });
    expect(r2).toEqual({ status: "saved" });
    expect(mem.getMaxConcurrentSaves()).toBe(1);
    expect(mem.getSaveCalls()).toBe(2);

    const reopened = await mem.store.open();
    expect(reopened.motion?.clips[0]?.name).toBe("Second");
  });

  it("keeps local edits and reports reason when folder changed on disk", async () => {
    const scene = loadWholeGameScene();
    const symId = firstSymbol(scene).id;
    const mem = createMemoryStore(scene);
    const doc = await openDocument(mem.store);

    doc.run({
      kind: "add-clip",
      clip: makeMovementClip("c1", "Kept", symId, 1),
    });
    mem.simulateExternalDiskChange();

    const state = await doc.save();
    expect(state).toMatchObject({
      status: "not-saved",
      why: "changed-on-disk",
    });
    expect(doc.read().motion?.clips[0]?.name).toBe("Kept");
  });

  it("restores old picture bytes on undo after replacePicture, and refuses undo if picture changed externally", async () => {
    const scene = loadWholeGameScene();
    const sym = firstSymbol(scene);
    const originalBytes = Uint8Array.from([137, 80, 78, 71, 1, 2, 3, 4]);
    const replacementBytes = Uint8Array.from([137, 80, 78, 71, 9, 8, 7, 6]);
    const mem = createMemoryStore(scene, {
      pictureBytes: { [sym.variantId]: originalBytes },
    });
    const doc = await openDocument(mem.store);

    const replaced = await doc.replacePicture({
      target: { kind: "symbol", id: sym.id },
      png: replacementBytes,
    });
    expect(replaced.ok).toBe(true);
    if (!replaced.ok) return;
    expect(replaced.pictureId).not.toBe(sym.variantId);
    expect(doc.read().scene.symbols?.[0]?.variantId).toBe(replaced.pictureId);

    expect(doc.undo()).toBe(true);
    const savedUndo = await doc.save();
    expect(savedUndo).toEqual({ status: "saved" });
    expect(doc.read().scene.symbols?.[0]?.variantId).toBe(sym.variantId);
    expect(await mem.store.readPicture(sym.variantId)).toEqual(originalBytes);

    expect(doc.redo()).toBe(true);
    expect(await doc.save()).toEqual({ status: "saved" });
    mem.simulateExternalPictureChange();
    expect(doc.undo()).toBe(true);
    const refusedUndo = await doc.save();
    expect(refusedUndo).toMatchObject({
      status: "not-saved",
      why: "picture-changed",
    });
  });
});
