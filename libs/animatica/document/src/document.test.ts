import { createHash } from "node:crypto";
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
  replaceTargetVariant,
  sceneArtworkPictureIds,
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

function testSha256(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function loadWholeGameScene(): BuiltScene {
  const path = resolve(
    import.meta.dirname,
    "../../../shared/scene/fixtures/whole-game.json",
  );
  return BuiltScene.parse(JSON.parse(readFileSync(path, "utf8")));
}

function loadCleanScene(): BuiltScene {
  const scene = loadWholeGameScene();
  const copy: BuiltScene = { ...scene };
  delete copy.animation;
  return BuiltScene.parse(copy);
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
    readonly omitPictureFiles?: readonly string[];
    readonly pictureBytes?: Record<string, Uint8Array>;
    readonly motion?: MotionDocument | undefined;
    readonly motionChecksum?: string | undefined;
    readonly motionError?: string | undefined;
    readonly clientBytes?: number;
    readonly onSave?: (req: SaveAnimationsRequest) => Promise<void> | void;
    readonly onAddPictures?: (req: AddPicturesRequest) => Promise<void> | void;
    readonly onReplacePicture?: (
      req: ReplacePictureRequest,
    ) => Promise<void> | void;
  },
) {
  let scene = BuiltScene.parse(JSON.parse(JSON.stringify(initialScene)));
  let motion = cloneMotion(options?.motion);
  let checksum =
    options?.motionChecksum ??
    (motion ? testSha256(JSON.stringify(motion)) : undefined);
  const pictureFiles: Record<string, PictureFile> = {
    ...(options?.pictureFiles ?? {}),
  };
  const omitSet = new Set(options?.omitPictureFiles ?? []);
  for (const id of sceneArtworkPictureIds(scene)) {
    if (!omitSet.has(id)) {
      pictureFiles[id] ??= { file: `images/${id}.png`, bytes: 1000 };
    }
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
        ...(options?.motionError !== undefined
          ? { motionError: options.motionError }
          : {}),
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
        checksum = motion ? testSha256(JSON.stringify(motion)) : undefined;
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
    async addPictures(request: AddPicturesRequest): Promise<AddPicturesResult> {
      activeSaves += 1;
      maxConcurrentSaves = Math.max(maxConcurrentSaves, activeSaves);
      try {
        await options?.onAddPictures?.(request);
        if (externalDiskChanged || request.revision !== revision) {
          return {
            ok: false,
            why: "changed-on-disk",
            message: "The folder changed on disk.",
          };
        }
        const added = request.pictures.map((pic) => {
          const hash = testSha256(pic.png);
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
        checksum = testSha256(JSON.stringify(motion));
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
        return {
          ok: true,
          revision,
          added,
          scene: BuiltScene.parse(JSON.parse(JSON.stringify(scene))),
          motion: cloneMotion(motion),
          motionChecksum: checksum,
          pictureFiles: { ...pictureFiles },
        };
      } finally {
        activeSaves -= 1;
      }
    },
    async replacePicture(
      request: ReplacePictureRequest,
    ): Promise<ReplacePictureResult> {
      activeSaves += 1;
      maxConcurrentSaves = Math.max(maxConcurrentSaves, activeSaves);
      try {
        await options?.onReplacePicture?.(request);
        if (externalDiskChanged || request.revision !== revision) {
          return {
            ok: false,
            why: "changed-on-disk",
            message: "The folder changed on disk.",
          };
        }
        if (externalPictureChanged) {
          return {
            ok: false,
            why: "picture-changed",
            message: "The expected picture has changed.",
          };
        }
        const sym =
          request.target.kind === "symbol"
            ? scene.symbols?.find((s) => s.id === request.target.id)
            : undefined;
        if (!sym) {
          return {
            ok: false,
            why: "refused",
            message: "Target not found.",
          };
        }
        if (sym.variantId !== request.expectedPictureId) {
          return {
            ok: false,
            why: "picture-changed",
            message: "The expected picture has changed.",
          };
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
            return {
              ok: false,
              why: "refused",
              message: "Old variant missing.",
            };
          }
          const id = makePictureId(request.target, testSha256(request.png));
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
          return {
            ok: false,
            why: "refused",
            message: "No picture provided.",
          };
        }
        scene = BuiltScene.parse(
          replaceTargetVariant(scene, request.target, nextVariant),
        );
        revCounter += 1;
        revision = `rev-${revCounter.toString()}`;
        return {
          ok: true,
          revision,
          pictureId: nextVariant.id,
          variant: nextVariant,
          scene: BuiltScene.parse(JSON.parse(JSON.stringify(scene))),
          pictureFiles: { ...pictureFiles },
        };
      } finally {
        activeSaves -= 1;
      }
    },
  };

  return {
    store,
    pictureBytes,
    getDiskState: () => ({
      scene: BuiltScene.parse(JSON.parse(JSON.stringify(scene))),
      motion: cloneMotion(motion),
      motionChecksum: checksum,
    }),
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

describe("gzip parity and picture IDs", () => {
  it("computes real motion checksum via @slotbench/motion on save", async () => {
    const scene = loadCleanScene();
    const symId = firstSymbol(scene).id;
    const mem = createMemoryStore(scene);
    const doc = await openDocument(mem.store);
    const clip = makeMovementClip("c1", "Idle — café 🎰", symId, 0.75);
    expect(doc.run({ kind: "add-clip", clip })).toEqual({
      ok: true,
      changed: true,
    });
    expect(await doc.save()).toEqual({ status: "saved" });
    const savedMotion = doc.read().motion;
    expect(savedMotion).toBeDefined();
    if (!savedMotion) return;
    expect(doc.read().motionChecksum).toBe(await motionChecksum(savedMotion));
  });

  it("measures real RFC 1952 gzip level 9 bytes matching compact JSON round-trip", () => {
    const scene = loadCleanScene();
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
    const compressed = gzip(compact, { level: 9 });
    expect(gunzipSync(compressed).toString("utf8")).toBe(compact);
    expect(motionGzipBytes(doc)).toBe(compressed.byteLength);
    // Real gzip level 9 stays within a few bytes of Node's zlib level 9.
    const nodeBytes = gzipSync(Buffer.from(compact, "utf8"), {
      level: 9,
    }).byteLength;
    expect(Math.abs(motionGzipBytes(doc) - nodeBytes)).toBeLessThanOrEqual(8);
  });

  it("creates valid Animatica picture IDs with configurable checksum prefix lengths", () => {
    const hash = "abcdef1234567890".repeat(4);
    const id = makePictureId({ kind: "symbol", id: "sym.wild-1" }, hash);
    expect(id).toBe("animatica-sym_wild-1-abcdef12");
    expect(isAnimaticaPictureId(id)).toBe(true);
    const longer = makePictureId(
      { kind: "symbol", id: "sym.wild-1" },
      hash,
      16,
    );
    expect(longer).toBe("animatica-sym_wild-1-abcdef1234567890");
    expect(isAnimaticaPictureId(longer)).toBe(true);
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
    expect(diff.deltaBytes).toBe(diff.motionDeltaBytes + 16_207);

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
    expect(known.incomplete).toBe(false);
    expect(known.totalBytes).toBe(
      Number(known.artworkBytes) + Number(known.animationBytes) + 412_000,
    );
  });

  it("Finding 7: marks missing pictures as not-known, names the problem, and refuses commands referencing missing pictures", async () => {
    const scene = loadCleanScene();
    const missingAnimId = "animatica-scene-12345678";
    const sceneWithMissingAnim: BuiltScene = {
      ...scene,
      animation: {
        motion: "a".repeat(64),
        pictures: [missingAnimId],
        fitted: [],
      },
    };
    const { store } = createMemoryStore(sceneWithMissingAnim, {
      motion: {
        schemaVersion: 1,
        rigs: [],
        clips: [makeFramesClip("f1", "Splash", missingAnimId)],
      },
      motionChecksum: "a".repeat(64),
    });
    const doc = await openDocument(store);
    const sizes = doc.read().sizes;
    expect(sizes.animationPictureBytes).toBe("not-known");
    expect(sizes.animationBytes).toBe("not-known");
    expect(sizes.totalBytes).toBe("not-known");
    expect(sizes.incomplete).toBe(true);
    expect(sizes.missingPictures).toContain(missingAnimId);
    expect(sizes.clips[0]?.bytes).toBe("not-known");
    expect(doc.read().problems.map((p) => p.code)).toContain("missing-picture");

    // Missing artwork picture marks artworkBytes and totalBytes as not-known.
    const sym = firstSymbol(scene);
    const { store: missingArtStore } = createMemoryStore(scene, {
      omitPictureFiles: [sym.variantId],
    });
    const missingArtDoc = await openDocument(missingArtStore);
    expect(missingArtDoc.read().sizes.artworkBytes).toBe("not-known");
    expect(missingArtDoc.read().sizes.totalBytes).toBe("not-known");
    expect(missingArtDoc.read().sizes.incomplete).toBe(true);
    expect(missingArtDoc.read().problems.map((p) => p.code)).toContain(
      "missing-picture",
    );

    // Commands referencing a nonexistent picture are refused.
    const refusedFrames = missingArtDoc.run({
      kind: "add-clip",
      clip: makeFramesClip("bad", "Bad", "nonexistent-sheet"),
    });
    expect(refusedFrames.ok).toBe(false);
    const refusedRig = missingArtDoc.run({
      kind: "set-rig",
      rig: makeRig(scene),
    });
    expect(refusedRig.ok).toBe(false);
  });

  it("delegates duplicate clip-name checks to @slotbench/motion problems()", async () => {
    const scene = loadCleanScene();
    const { store } = createMemoryStore(scene);
    const doc = await openDocument(store);
    expect(
      doc.run({ kind: "add-clip", clip: makeEffectClip("c1", "Sparkle") }),
    ).toEqual({ ok: true, changed: true });
    const dup = doc.run({
      kind: "add-clip",
      clip: makeEffectClip("c2", "  Sparkle  "),
    });
    expect(dup.ok).toBe(false);
  });

  it("reports unreadable-motion problem from OpenedScene", async () => {
    const scene = loadCleanScene();
    const { store } = createMemoryStore(scene, {
      motionError: "The motion document is not valid JSON.",
    });
    const doc = await openDocument(store);
    expect(doc.read().problems.map((p) => p.code)).toContain(
      "unreadable-motion",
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

  it("Finding 4: keeps concurrent clip edits during addPictures and replacePicture, and settles overlapping undo/redo", async () => {
    const scene = loadCleanScene();
    const sym = firstSymbol(scene);

    // Case A: clip added while addPictures is in flight.
    {
      let releaseAdd: (() => void) | undefined;
      let startedAdd: (() => void) | undefined;
      const waitStartedAdd = new Promise<void>((r) => {
        startedAdd = r;
      });
      const mem = createMemoryStore(scene, {
        onAddPictures: async () => {
          startedAdd?.();
          await new Promise<void>((r) => {
            releaseAdd = r;
          });
        },
      });
      const doc = await openDocument(mem.store);
      const png = Uint8Array.from([137, 80, 78, 71, 5, 6, 7, 8]);
      const adding = doc.addPictures([{ subject: { kind: "scene" }, png }]);
      await waitStartedAdd;

      expect(doc.read().saveState).toEqual({ status: "saving" });
      expect(
        doc.run({
          kind: "add-clip",
          clip: makeEffectClip("during-add", "During Add"),
        }),
      ).toEqual({ ok: true, changed: true });
      expect(doc.read().saveState).toEqual({ status: "saving" });

      releaseAdd?.();
      const addResult = await adding;
      expect(addResult.ok).toBe(true);
      expect(doc.read().saveState).toEqual({ status: "saved" });
      expect(doc.read().motion?.clips.map((c) => c.id)).toEqual(["during-add"]);
      expect((await mem.store.open()).motion?.clips.map((c) => c.id)).toEqual([
        "during-add",
      ]);

      // History order: clip happened first, then added picture completed after.
      expect(doc.undo()).toBe(true);
      expect(doc.read().scene.animation?.pictures ?? []).toEqual([]);
      expect(doc.read().motion?.clips.map((c) => c.id)).toEqual(["during-add"]);
      expect(doc.undo()).toBe(true);
      expect(doc.read().motion).toBeUndefined();
    }

    // Case B: clip added while replacePicture is in flight.
    {
      let releaseReplace: (() => void) | undefined;
      let startedReplace: (() => void) | undefined;
      const waitStartedReplace = new Promise<void>((r) => {
        startedReplace = r;
      });
      const mem = createMemoryStore(scene, {
        onReplacePicture: async () => {
          startedReplace?.();
          await new Promise<void>((r) => {
            releaseReplace = r;
          });
        },
      });
      const doc = await openDocument(mem.store);
      const png = Uint8Array.from([137, 80, 78, 71, 9, 8, 7, 6]);
      const replacing = doc.replacePicture({
        target: { kind: "symbol", id: sym.id },
        png,
      });
      await waitStartedReplace;

      expect(
        doc.run({
          kind: "add-clip",
          clip: makeEffectClip("during-replace", "During Replace"),
        }),
      ).toEqual({ ok: true, changed: true });

      releaseReplace?.();
      const repResult = await replacing;
      expect(repResult.ok).toBe(true);
      expect(doc.read().saveState).toEqual({ status: "saved" });
      expect(doc.read().motion?.clips.map((c) => c.id)).toEqual([
        "during-replace",
      ]);
      const reopened = await mem.store.open();
      expect(reopened.motion?.clips.map((c) => c.id)).toEqual([
        "during-replace",
      ]);
      if (repResult.ok) {
        expect(reopened.scene.symbols?.[0]?.variantId).toBe(
          repResult.pictureId,
        );
      }
    }

    // Case C: redo during an in-flight picture undo settles identically in memory and on disk.
    {
      let callCount = 0;
      let releaseUndoReplace: (() => void) | undefined;
      let startedUndoReplace: (() => void) | undefined;
      const waitStartedUndoReplace = new Promise<void>((r) => {
        startedUndoReplace = r;
      });
      const mem = createMemoryStore(scene, {
        onReplacePicture: async () => {
          callCount += 1;
          if (callCount === 2) {
            startedUndoReplace?.();
            await new Promise<void>((r) => {
              releaseUndoReplace = r;
            });
          }
        },
      });
      const doc = await openDocument(mem.store, { autoSave: true });
      const png = Uint8Array.from([137, 80, 78, 71, 3, 4, 5, 6]);
      const rep = await doc.replacePicture({
        target: { kind: "symbol", id: sym.id },
        png,
      });
      expect(rep.ok).toBe(true);
      if (!rep.ok) return;

      expect(doc.undo()).toBe(true);
      await waitStartedUndoReplace;
      // Redo while the undo replacePicture is still in flight!
      expect(doc.redo()).toBe(true);
      expect(doc.read().saveState).toEqual({ status: "saving" });

      releaseUndoReplace?.();
      expect(await doc.save()).toEqual({ status: "saved" });
      const reopened = await mem.store.open();
      expect(doc.read().scene.symbols?.[0]?.variantId).toBe(rep.pictureId);
      expect(reopened.scene.symbols?.[0]?.variantId).toBe(rep.pictureId);
      expect(mem.getMaxConcurrentSaves()).toBe(1);
    }
  });

  const slowSeeds = Array.from({ length: 20 }, (_, i) => 2001 + i * 3571);

  it.each(slowSeeds)(
    "Finding 4: overlapping edits, picture ops, undo and redo with a slow store settle identically (seed %i)",
    async (seed) => {
      const scene = loadCleanScene();
      const sym = firstSymbol(scene);
      const rand = mulberry32(seed);
      const waitTick = () =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, Math.floor(rand() * 5));
        });

      const mem = createMemoryStore(scene, {
        onSave: waitTick,
        onAddPictures: waitTick,
        onReplacePicture: waitTick,
      });
      const doc = await openDocument(mem.store, { autoSave: true });

      const normalize = (
        s: BuiltScene,
        m: MotionDocument | undefined,
      ): string =>
        JSON.stringify([
          s.animation ? { ...s, animation: { ...s.animation, motion: "" } } : s,
          m ?? null,
        ]);

      const checkNeverFalseSaved = () => {
        const state = doc.read();
        if (state.saveState.status === "saved") {
          const disk = mem.getDiskState();
          expect(normalize(state.scene, state.motion)).toBe(
            normalize(disk.scene, disk.motion),
          );
        }
      };

      const unsubscribe = doc.subscribe(checkNeverFalseSaved);
      const pending: Promise<unknown>[] = [];
      let clipCounter = 0;
      let picCounter = 0;

      for (let step = 0; step < 30; step += 1) {
        const pick = rand();
        const clips = doc.read().motion?.clips ?? [];
        if (pick < 0.28) {
          clipCounter += 1;
          doc.run({
            kind: "add-clip",
            clip: makeEffectClip(
              `c-${seed.toString()}-${clipCounter.toString()}`,
              `Clip ${clipCounter.toString()}`,
            ),
          });
        } else if (pick < 0.42 && clips.length > 0) {
          const target = clips[Math.floor(rand() * clips.length)];
          if (target) {
            doc.run({
              kind: "rename-clip",
              clipId: target.id,
              name: `R-${step.toString()}-${Math.floor(rand() * 999).toString()}`,
            });
          }
        } else if (pick < 0.54 && clips.length > 0) {
          const target = clips[Math.floor(rand() * clips.length)];
          if (target) {
            doc.run({ kind: "remove-clip", clipId: target.id });
          }
        } else if (pick < 0.68) {
          picCounter += 1;
          const png = Uint8Array.from([
            137,
            80,
            78,
            71,
            seed & 0xff,
            picCounter & 0xff,
            step & 0xff,
          ]);
          pending.push(doc.addPictures([{ subject: { kind: "scene" }, png }]));
        } else if (pick < 0.8) {
          picCounter += 1;
          const png = Uint8Array.from([
            137,
            80,
            78,
            71,
            (seed >> 4) & 0xff,
            picCounter & 0xff,
            (step + 77) & 0xff,
          ]);
          pending.push(
            doc.replacePicture({
              target: { kind: "symbol", id: sym.id },
              png,
            }),
          );
        } else if (pick < 0.9) {
          doc.undo();
        } else {
          doc.redo();
        }
        checkNeverFalseSaved();
        if (rand() < 0.35) {
          await waitTick();
        }
      }

      await Promise.all(pending);
      expect(await doc.save()).toEqual({ status: "saved" });
      unsubscribe();

      const reopened = await mem.store.open();
      expect(reopened.scene).toEqual(doc.read().scene);
      expect(reopened.motion).toEqual(doc.read().motion);
      expect(reopened.motionChecksum).toBe(doc.read().motionChecksum);
      expect(mem.getMaxConcurrentSaves()).toBe(1);
    },
  );

  it("Finding 8: set-rig, change-rig, and remove-rig keep animation.fitted right in the same undo step", async () => {
    const scene = loadCleanScene();
    const bigSym = scene.symbols?.find((s) => s.id === "sym-big");
    expect(bigSym).toBeDefined();
    if (!bigSym) return;
    const bigVariant = scene.variants.find((v) => v.id === bigSym.variantId);
    expect(bigVariant).toBeDefined();
    if (!bigVariant) return;
    const rig: Rig = {
      target: { kind: "symbol", id: bigSym.id },
      variant: bigVariant,
      bones: [{ id: "root", name: "root", joint: { x: 100, y: 100 } }],
      parts: [
        {
          id: "body",
          pictureId: bigVariant.id,
          region: {
            x: 0,
            y: 0,
            width: bigVariant.crop.output.width,
            height: bigVariant.crop.output.height,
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
    const { store } = createMemoryStore(scene);
    const doc = await openDocument(store);

    // Add rig -> fitted gains entry, zero problems.
    expect(doc.run({ kind: "set-rig", rig })).toEqual({
      ok: true,
      changed: true,
    });
    expect(doc.read().problems).toEqual([]);
    expect(doc.read().scene.animation?.fitted).toEqual([
      { target: rig.target, variant: rig.variant.id },
    ]);

    // Change rig (move bone joint) -> fitted stays right, zero problems.
    const changedRig: Rig = {
      ...rig,
      bones: [{ id: "root", name: "root", joint: { x: 120, y: 80 } }],
    };
    expect(doc.run({ kind: "set-rig", rig: changedRig })).toEqual({
      ok: true,
      changed: true,
    });
    expect(doc.read().problems).toEqual([]);
    expect(doc.read().scene.animation?.fitted).toEqual([
      { target: rig.target, variant: rig.variant.id },
    ]);

    // Remove rig -> fitted cleared and animation collapsed, zero problems.
    expect(
      doc.run({
        kind: "remove-rig",
        target: rig.target,
        variantId: rig.variant.id,
      }),
    ).toEqual({ ok: true, changed: true });
    expect(doc.read().motion).toBeUndefined();
    expect(doc.read().scene.animation).toBeUndefined();
    expect(doc.read().problems).toEqual([]);

    // Undo remove-rig -> restores changedRig AND fitted in one step.
    expect(doc.undo()).toBe(true);
    expect(doc.read().motion?.rigs[0]?.bones[0]?.joint).toEqual({
      x: 120,
      y: 80,
    });
    expect(doc.read().scene.animation?.fitted).toEqual([
      { target: rig.target, variant: rig.variant.id },
    ]);
    expect(doc.read().problems).toEqual([]);

    // Undo change-rig -> restores original rig AND fitted.
    expect(doc.undo()).toBe(true);
    expect(doc.read().motion?.rigs[0]?.bones[0]?.joint).toEqual({
      x: 100,
      y: 100,
    });
    expect(doc.read().problems).toEqual([]);

    // Undo set-rig -> removes both rig and fitted in one step.
    expect(doc.undo()).toBe(true);
    expect(doc.read().motion).toBeUndefined();
    expect(doc.read().scene.animation).toBeUndefined();
    expect(doc.read().problems).toEqual([]);

    // Redo set-rig -> restores rig and fitted in one step.
    expect(doc.redo()).toBe(true);
    expect(doc.read().scene.animation?.fitted).toEqual([
      { target: rig.target, variant: rig.variant.id },
    ]);
    expect(doc.read().problems).toEqual([]);
  });

  it("Finding 7 (review 2): never holds a made-up checksum; undo and redo restore the real checksum or not-known", async () => {
    const scene = loadCleanScene();
    const mem = createMemoryStore(scene);
    const doc = await openDocument(mem.store);

    // Unsaved clip -> checksum is "not-known", never all-zeros.
    expect(
      doc.run({ kind: "add-clip", clip: makeEffectClip("c1", "Sparkle") }),
    ).toEqual({ ok: true, changed: true });
    expect(doc.read().motionChecksum).toBe("not-known");
    expect(doc.read().motionChecksum).not.toBe("0".repeat(64));
    expect(doc.read().scene.animation?.motion).toBe("not-known");
    expect(doc.read().saveState).toMatchObject({
      status: "not-saved",
      why: "unsaved",
    });

    // Save -> real SHA-256 checksum matching disk.
    expect(await doc.save()).toEqual({ status: "saved" });
    const savedMotion = doc.read().motion;
    expect(savedMotion).toBeDefined();
    if (!savedMotion) return;
    const realChecksum = await motionChecksum(savedMotion);
    expect(doc.read().motionChecksum).toBe(realChecksum);
    expect(doc.read().scene.animation?.motion).toBe(realChecksum);

    // Undo -> no animation, unsaved relative to disk.
    expect(doc.undo()).toBe(true);
    expect(doc.read().motionChecksum).toBeUndefined();
    expect(doc.read().saveState).toMatchObject({
      status: "not-saved",
      why: "unsaved",
    });

    // Redo -> contents match disk AND checksum is the REAL checksum (never all-zeros!).
    expect(doc.redo()).toBe(true);
    expect(doc.read().saveState).toEqual({ status: "saved" });
    expect(doc.read().motionChecksum).toBe(realChecksum);
    expect(doc.read().scene.animation?.motion).toBe(realChecksum);
  });

  it("Optional 2 (review 4): replacePicture returns the store refusal when the current picture is missing on disk", async () => {
    const scene = loadCleanScene();
    const sym = firstSymbol(scene);
    const mem = createMemoryStore(scene);
    const storeMessage = `Picture "${sym.variantId}" is missing from disk. Save the scene again in Scenaria, or put the file back.`;
    const wrappedStore: SceneStore = {
      ...mem.store,
      readPicture: () => Promise.reject(new Error("file missing")),
      replacePicture: () =>
        Promise.resolve({
          ok: false,
          why: "refused",
          message: storeMessage,
        }),
    };

    const doc = await openDocument(wrappedStore);
    const res = await doc.replacePicture({
      target: { kind: "symbol", id: sym.id },
      png: new Uint8Array([1, 2, 3, 4]),
    });

    expect(res).toEqual({
      ok: false,
      why: "refused",
      message: storeMessage,
    });
    expect(doc.read().saveState).toEqual({
      status: "not-saved",
      why: "refused",
      message: storeMessage,
    });
  });

  it("Slice 5: clientSize adds motionPlayer only when clips exist, and budget/element/sequence-removal rules hold", async () => {
    const scene = loadCleanScene();
    const mem = createMemoryStore(scene, {
      pictureFiles: {
        "animatica-sheet-11111111": {
          file: "images/animatica-sheet-11111111.png",
          bytes: 18_000,
        },
      },
    });
    const clientSize = { baseBytes: 220_000, motionPlayerBytes: 21_500 };
    let allFiles: Readonly<Record<string, { file: string; bytes: number }>> =
      {};
    const doc = await openDocument({
      ...mem.store,
      open: async () => {
        const o = await mem.store.open();
        allFiles = o.pictureFiles;
        return { ...o, clientSize };
      },
    });

    // No clips -> baseBytes only
    expect(doc.read().sizes.clientBytes).toBe(220_000);
    expect(doc.read().sizes.overBudgetBytes).toBe(0);

    // Add a clip -> baseBytes + motionPlayerBytes
    const c1 = makeEffectClip("glow-1", "glow-one");
    expect(doc.run({ kind: "add-clip", clip: c1 })).toEqual({
      ok: true,
      changed: true,
    });
    expect(doc.read().sizes.clientBytes).toBe(241_500);

    // Remove last clip -> back to baseBytes, Undo -> back to baseBytes + motionPlayerBytes
    expect(doc.run({ kind: "remove-clip", clipId: "glow-1" })).toEqual({
      ok: true,
      changed: true,
    });
    expect(doc.read().sizes.clientBytes).toBe(220_000);
    expect(doc.undo()).toBe(true);
    expect(doc.read().sizes.clientBytes).toBe(241_500);

    // Two clips sharing a picture on the scene -> shared picture not in either clip, but in scene element total
    const f1 = makeFramesClip("f1", "splash-one", "animatica-sheet-11111111");
    const f2 = makeFramesClip("f2", "splash-two", "animatica-sheet-11111111");
    expect(doc.run({ kind: "add-clip", clip: f1 })).toEqual({
      ok: true,
      changed: true,
    });
    expect(doc.run({ kind: "add-clip", clip: f2 })).toEqual({
      ok: true,
      changed: true,
    });
    const sizes = doc.read().sizes;
    const f1Entry = sizes.clips.find((c) => c.clipId === "f1");
    const f2Entry = sizes.clips.find((c) => c.clipId === "f2");
    expect(f1Entry?.sharesPicture).toBe(true);
    expect(f2Entry?.sharesPicture).toBe(true);
    expect(Number(f1Entry?.bytes)).toBeGreaterThan(0);
    expect(Number(f1Entry?.bytes)).toBeLessThan(18_000);
    expect(Number(f2Entry?.bytes)).toBeGreaterThan(0);
    expect(Number(f2Entry?.bytes)).toBeLessThan(18_000);
    const sceneEl = sizes.elements["scene"];
    expect(sceneEl?.hasSharedPicture).toBe(true);
    expect(Number(sceneEl?.totalBytes)).toBeGreaterThan(18_000);
    expect(sceneEl?.totalBytes).toBe(
      Number(sceneEl?.meshBytes) + Number(sceneEl?.clipsBytes),
    );

    // Sequence using glow-1 (once in seq1, twice in seq2)
    const seq1: Clip = {
      kind: "sequence",
      id: "seq-1",
      name: "big-win",
      length: 3000,
      blocks: [
        { id: "b1", clipId: "glow-1", start: 100, length: 500 },
        { id: "b2", clipId: "f1", start: 900, length: 400 },
      ],
      markers: [],
    };
    const seq2: Clip = {
      kind: "sequence",
      id: "seq-2",
      name: "mega-win",
      length: 3000,
      blocks: [
        { id: "b3", clipId: "glow-1", start: 100, length: 500 },
        { id: "b4", clipId: "glow-1", start: 800, length: 500 },
      ],
      markers: [],
    };
    expect(doc.run({ kind: "add-clip", clip: seq1 })).toEqual({
      ok: true,
      changed: true,
    });
    expect(doc.run({ kind: "add-clip", clip: seq2 })).toEqual({
      ok: true,
      changed: true,
    });
    expect(doc.sequencesUsingClip("glow-1")).toEqual([
      { sequenceId: "seq-1", sequenceName: "big-win", count: 1 },
      { sequenceId: "seq-2", sequenceName: "mega-win", count: 2 },
    ]);

    // Rename clip: empty, taken, trimmed, keeps id
    expect(doc.run({ kind: "rename-clip", clipId: "f1", name: "   " })).toEqual(
      { ok: false, message: "A clip needs a name." },
    );
    expect(
      doc.run({ kind: "rename-clip", clipId: "f1", name: "splash-two" }),
    ).toEqual({
      ok: false,
      message: "The scene already has a clip named “splash-two”.",
    });
    expect(
      doc.run({
        kind: "rename-clip",
        clipId: "f1",
        name: "  splash-renamed  ",
      }),
    ).toEqual({ ok: true, changed: true });
    expect(doc.read().motion?.clips.find((c) => c.id === "f1")?.name).toBe(
      "splash-renamed",
    );
    // Sequence block still points to id "f1"
    const seq1AfterRename = doc
      .read()
      .motion?.clips.find((c) => c.id === "seq-1");
    expect(
      seq1AfterRename?.kind === "sequence" && seq1AfterRename.blocks[1]?.clipId,
    ).toBe("f1");

    // Remove glow-1: removes clip + blocks in both sequences in one step, preserves later block start, Undo restores byte-for-byte
    const beforeRemoveJson = JSON.stringify(doc.read().motion);
    expect(doc.run({ kind: "remove-clip", clipId: "glow-1" })).toEqual({
      ok: true,
      changed: true,
    });
    expect(
      doc.read().motion?.clips.find((c) => c.id === "glow-1"),
    ).toBeUndefined();
    const seq1After = doc.read().motion?.clips.find((c) => c.id === "seq-1");
    expect(seq1After?.kind === "sequence" ? seq1After.blocks : []).toEqual([
      { id: "b2", clipId: "f1", start: 900, length: 400 },
    ]);
    const seq2After = doc.read().motion?.clips.find((c) => c.id === "seq-2");
    expect(seq2After?.kind === "sequence" ? seq2After.blocks : []).toEqual([]);

    expect(doc.undo()).toBe(true);
    expect(JSON.stringify(doc.read().motion)).toBe(beforeRemoveJson);

    // Budget boundary: exact budget is NOT over; +1 byte IS over
    const exactSizes = computeSizes(scene, doc.read().motion, allFiles, {
      clientSize,
      budgetBytes: doc.read().sizes.knownTotalBytes,
    });
    expect(exactSizes.overBudgetBytes).toBe(0);
    const overSizes = computeSizes(scene, doc.read().motion, allFiles, {
      clientSize,
      budgetBytes: doc.read().sizes.knownTotalBytes - 1,
    });
    expect(overSizes.overBudgetBytes).toBe(1);
  });

  it("counts, keeps across save/undo/redo/clip-removal, and flags missing named part pictures", async () => {
    const scene = loadCleanScene();
    const bigSym = scene.symbols?.find((s) => s.id === "sym-big");
    expect(bigSym).toBeDefined();
    if (!bigSym) return;
    const bigVariant = scene.variants.find((v) => v.id === bigSym.variantId);
    expect(bigVariant).toBeDefined();
    if (!bigVariant) return;

    const closedId = "sym-big-closed";
    const closedBytes = new Uint8Array(777);
    const rigWithClosed: Rig = {
      target: { kind: "symbol", id: bigSym.id },
      variant: bigVariant,
      bones: [{ id: "root", name: "root", joint: { x: 100, y: 100 } }],
      parts: [
        {
          id: "body",
          pictureId: bigVariant.id,
          region: {
            x: 0,
            y: 0,
            width: bigVariant.crop.output.width,
            height: bigVariant.crop.output.height,
          },
          pictures: { closed: { pictureId: closedId } },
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
    const blinkClip: Clip = {
      kind: "movement",
      id: "blink-1",
      name: "Blink",
      target: { kind: "symbol", id: bigSym.id },
      length: 500,
      hold: 0,
      strength: 1,
      easing: "even",
      bones: [],
      pictures: [
        {
          partId: "body",
          keys: [
            { at: 0.2, picture: "closed" },
            { at: 0.6, picture: null },
          ],
        },
      ],
    };

    const mem = createMemoryStore(scene, {
      pictureFiles: {
        [closedId]: {
          file: `images/${closedId}.png`,
          bytes: closedBytes.byteLength,
        },
      },
      pictureBytes: { [closedId]: closedBytes },
    });
    const doc = await openDocument(mem.store);

    // 1) Set rig with closed-eyes picture that nothing else names -> counted ONCE in size.
    expect(doc.run({ kind: "set-rig", rig: rigWithClosed })).toEqual({
      ok: true,
      changed: true,
    });
    expect(doc.read().sizes.animationPictureBytes).toBe(closedBytes.byteLength);
    expect(doc.read().sizes.missingPictures).toEqual([]);

    // 2) Add blink clip, save -> keeps closed-eyes picture.
    expect(doc.run({ kind: "add-clip", clip: blinkClip })).toEqual({
      ok: true,
      changed: true,
    });
    expect(await doc.save()).toEqual({ status: "saved" });
    expect(
      doc.read().motion?.rigs[0]?.parts[0]?.pictures?.closed?.pictureId,
    ).toBe(closedId);
    expect(doc.read().sizes.animationPictureBytes).toBe(closedBytes.byteLength);

    // 3) Remove blink clip and save -> rig still references closed-eyes picture, size still includes it!
    expect(doc.run({ kind: "remove-clip", clipId: blinkClip.id })).toEqual({
      ok: true,
      changed: true,
    });
    expect(await doc.save()).toEqual({ status: "saved" });
    expect(doc.read().sizes.animationPictureBytes).toBe(closedBytes.byteLength);

    // 4) Undo and redo keep the closed-eyes picture and its size.
    expect(doc.undo()).toBe(true); // restores blink clip
    expect(
      doc.read().motion?.rigs[0]?.parts[0]?.pictures?.closed?.pictureId,
    ).toBe(closedId);
    expect(doc.read().sizes.animationPictureBytes).toBe(closedBytes.byteLength);
    expect(doc.redo()).toBe(true); // removes blink clip again
    expect(
      doc.read().motion?.rigs[0]?.parts[0]?.pictures?.closed?.pictureId,
    ).toBe(closedId);
    expect(doc.read().sizes.animationPictureBytes).toBe(closedBytes.byteLength);

    // 5) Missing file for closed-eyes picture: set-rig refuses it, and an opened doc reports it as missing.
    const missingMem = createMemoryStore(scene);
    const missingDoc = await openDocument(missingMem.store);
    expect(missingDoc.run({ kind: "set-rig", rig: rigWithClosed })).toEqual({
      ok: false,
      message: `Picture "${closedId}" does not exist.`,
    });

    const missingMotion: MotionDocument = {
      schemaVersion: 1,
      rigs: [rigWithClosed],
      clips: [blinkClip],
    };
    const missingSha = await motionChecksum(missingMotion);
    const openedMissingMem = createMemoryStore(
      {
        ...scene,
        animation: {
          motion: missingSha,
          pictures: [],
          fitted: [{ target: rigWithClosed.target, variant: bigVariant.id }],
        },
      },
      { motion: missingMotion, motionChecksum: missingSha },
    );
    const openedMissingDoc = await openDocument(openedMissingMem.store);
    expect(openedMissingDoc.read().sizes.missingPictures).toContain(closedId);
    expect(openedMissingDoc.read().sizes.animationPictureBytes).toBe(
      "not-known",
    );
    expect(
      openedMissingDoc
        .read()
        .problems.some(
          (p) => p.code === "missing-picture" && p.message.includes(closedId),
        ),
    ).toBe(true);
  });

  it("Slice 5: named part pictures count once, credit sole clip, exclude shared/rest-pose pictures, restore on undo, and mark missing as not-known", async () => {
    const scene = loadCleanScene();
    const bigSym = scene.symbols?.find((s) => s.id === "sym-big");
    expect(bigSym).toBeDefined();
    if (!bigSym) return;
    const bigVariant = scene.variants.find((v) => v.id === bigSym.variantId);
    expect(bigVariant).toBeDefined();
    if (!bigVariant) return;

    const closedId = "sym-big-closed";
    const closedBytes = 777;
    const rigWithClosedAndRestAlias: Rig = {
      target: { kind: "symbol", id: bigSym.id },
      variant: bigVariant,
      bones: [{ id: "root", name: "root", joint: { x: 100, y: 100 } }],
      parts: [
        {
          id: "body",
          pictureId: bigVariant.id,
          region: {
            x: 0,
            y: 0,
            width: bigVariant.crop.output.width,
            height: bigVariant.crop.output.height,
          },
          pictures: {
            closed: { pictureId: closedId },
            restAlias: { pictureId: bigVariant.id },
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

    const blink1: Clip = {
      kind: "movement",
      id: "blink-1",
      name: "Blink1",
      target: { kind: "symbol", id: bigSym.id },
      length: 500,
      hold: 0,
      strength: 1,
      easing: "even",
      bones: [],
      pictures: [{ partId: "body", keys: [{ at: 0.2, picture: "closed" }] }],
    };
    const blink2: Clip = {
      kind: "movement",
      id: "blink-2",
      name: "Blink2",
      target: { kind: "symbol", id: bigSym.id },
      length: 500,
      hold: 0,
      strength: 1,
      easing: "even",
      bones: [],
      pictures: [{ partId: "body", keys: [{ at: 0.4, picture: "closed" }] }],
    };
    const restOnlyClip: Clip = {
      kind: "movement",
      id: "rest-clip",
      name: "RestClip",
      target: { kind: "symbol", id: bigSym.id },
      length: 500,
      hold: 0,
      strength: 1,
      easing: "even",
      bones: [],
      pictures: [{ partId: "body", keys: [{ at: 0.3, picture: "restAlias" }] }],
    };

    const mem = createMemoryStore(scene, {
      pictureFiles: {
        [closedId]: { file: `images/${closedId}.png`, bytes: closedBytes },
      },
      pictureBytes: { [closedId]: new Uint8Array(closedBytes) },
    });
    const doc = await openDocument(mem.store);

    expect(
      doc.run({ kind: "set-rig", rig: rigWithClosedAndRestAlias }),
    ).toEqual({
      ok: true,
      changed: true,
    });
    // Sole clip using closedId gets closedBytes in its marginal cost; restAlias does not.
    expect(doc.run({ kind: "add-clip", clip: blink1 })).toEqual({
      ok: true,
      changed: true,
    });
    expect(doc.run({ kind: "add-clip", clip: restOnlyClip })).toEqual({
      ok: true,
      changed: true,
    });

    const soleSizes = doc.read().sizes;
    expect(soleSizes.animationPictureBytes).toBe(closedBytes);
    const blink1Sole = soleSizes.clips.find((c) => c.clipId === "blink-1");
    const restEntry = soleSizes.clips.find((c) => c.clipId === "rest-clip");
    // Named pictures belong to the rig, not to the clip; clip gets no bytes for closedId.
    expect(Number(blink1Sole?.bytes)).toBeLessThan(closedBytes);
    expect(Number(restEntry?.bytes)).toBeLessThan(closedBytes);
    const symElemSole = soleSizes.elements[`symbol:${bigSym.id}`];
    expect(Number(symElemSole?.meshBytes)).toBeGreaterThanOrEqual(closedBytes);
    expect(Number(symElemSole?.totalBytes)).toBeGreaterThanOrEqual(closedBytes);

    // Add second clip sharing closedId -> total animationPictureBytes still counts closedBytes once.
    expect(doc.run({ kind: "add-clip", clip: blink2 })).toEqual({
      ok: true,
      changed: true,
    });
    const sharedSizes = doc.read().sizes;
    expect(sharedSizes.animationPictureBytes).toBe(closedBytes);

    // Remove blink-2 -> blink-1 still gets no bytes for closedId (it belongs to the rig); Undo reverses cleanly.
    expect(doc.run({ kind: "remove-clip", clipId: "blink-2" })).toEqual({
      ok: true,
      changed: true,
    });
    expect(
      Number(doc.read().sizes.clips.find((c) => c.clipId === "blink-1")?.bytes),
    ).toBeLessThan(closedBytes);
    expect(doc.undo()).toBe(true);

    // Missing named picture on rig -> movement clip, element, and total are "not-known".
    const missingMotion: MotionDocument = {
      schemaVersion: 1,
      rigs: [rigWithClosedAndRestAlias],
      clips: [blink1],
    };
    const missingSizes = computeSizes(scene, missingMotion, {});
    expect(missingSizes.clips.find((c) => c.clipId === "blink-1")?.bytes).toBe(
      "not-known",
    );
    expect(missingSizes.elements[`symbol:${bigSym.id}`]?.totalBytes).toBe(
      "not-known",
    );
    expect(missingSizes.totalBytes).toBe("not-known");
  });

  it("Group 1: clip and element costs equal real removal deltas, frames sheets prune on remove-clip + Undo, sole animation reports player bytes, missing rig picture marks movements not-known, and reload() refreshes clientSize", async () => {
    const sheetPicId = "frames-sheet-1";
    const sheetBytes = 10_900;
    const baseScene = loadCleanScene();
    const heroRig = makeRig(baseScene);
    const sceneWithSheet: BuiltScene = {
      ...baseScene,
      animation: {
        motion: "0".repeat(64),
        pictures: [sheetPicId],
        fitted: [],
      },
    };
    const motion: MotionDocument = {
      schemaVersion: 1,
      rigs: [heroRig],
      clips: [
        makeMovementClip("hero-cheer", "cheer", heroRig.target.id),
        makeFramesClip("coin-spin", "coin spin", sheetPicId),
        {
          kind: "sequence",
          id: "big-win",
          name: "big win",
          length: 1200,
          blocks: [
            { id: "b1", clipId: "hero-cheer", start: 0, length: 800 },
            { id: "b2", clipId: "coin-spin", start: 200, length: 800 },
          ],
          markers: [],
        },
      ],
    };

    let currentClientSize:
      { baseBytes: number; motionPlayerBytes: number } | undefined = {
      baseBytes: 200_000,
      motionPlayerBytes: 22_000,
    };
    const mem = createMemoryStore(sceneWithSheet, {
      motion,
      pictureFiles: {
        [sheetPicId]: {
          file: `images/${sheetPicId}.png`,
          bytes: sheetBytes,
        },
      },
      pictureBytes: { [sheetPicId]: new Uint8Array(sheetBytes) },
    });
    const wrappedStore: typeof mem.store = {
      ...mem.store,
      async open() {
        const res = await mem.store.open();
        return {
          ...res,
          ...(currentClientSize !== undefined
            ? { clientSize: currentClientSize }
            : {}),
        };
      },
    };

    const doc = await openDocument(wrappedStore);
    const before = doc.read().sizes;

    // Every clip's reported bytes must equal the exact totalBytes drop when removed via real remove-clip.
    for (const clipEntry of before.clips) {
      expect(Number(clipEntry.bytes)).toBeGreaterThan(0);
      expect(
        doc.run({ kind: "remove-clip", clipId: clipEntry.clipId }),
      ).toEqual({
        ok: true,
        changed: true,
      });
      const afterRemove = doc.read().sizes;
      expect(Number(before.totalBytes) - Number(afterRemove.totalBytes)).toBe(
        Number(clipEntry.bytes) +
          (afterRemove.clips.length === 0
            ? currentClientSize.motionPlayerBytes
            : 0),
      );
      expect(doc.undo()).toBe(true);
    }

    // Every element's reported totalBytes must equal the exact drop when all its clips & rigs are removed.
    for (const [elKey, elEntry] of Object.entries(before.elements)) {
      const targetClipIds = before.clips
        .filter((c) => c.targetKey === elKey)
        .map((c) => c.clipId);
      const targetRigs =
        elKey === "scene"
          ? []
          : (doc.read().motion?.rigs ?? []).filter(
              (r) => `${r.target.kind}:${r.target.id}` === elKey,
            );
      let steps = 0;
      for (const cid of targetClipIds) {
        expect(doc.run({ kind: "remove-clip", clipId: cid })).toEqual({
          ok: true,
          changed: true,
        });
        steps += 1;
      }
      for (const rig of targetRigs) {
        expect(
          doc.run({
            kind: "remove-rig",
            target: rig.target,
            variantId: rig.variant.id,
          }),
        ).toEqual({ ok: true, changed: true });
        steps += 1;
      }
      const afterRemoveEl = doc.read().sizes;
      expect(Number(before.totalBytes) - Number(afterRemoveEl.totalBytes)).toBe(
        Number(elEntry.totalBytes) +
          (afterRemoveEl.clips.length === 0
            ? currentClientSize.motionPlayerBytes
            : 0),
      );
      for (let i = 0; i < steps; i++) {
        expect(doc.undo()).toBe(true);
      }
    }

    // Removing coin-spin removes frames-sheet-1 from scene.animation.pictures (and persists on save), and Undo restores it.
    expect(doc.run({ kind: "remove-clip", clipId: "coin-spin" })).toEqual({
      ok: true,
      changed: true,
    });
    expect(doc.read().scene.animation?.pictures).not.toContain(sheetPicId);
    expect(await doc.save()).toEqual({ status: "saved" });
    const reopenedAfterSave = await openDocument(wrappedStore);
    expect(reopenedAfterSave.read().scene.animation?.pictures).not.toContain(
      sheetPicId,
    );
    expect(doc.undo()).toBe(true);
    expect(doc.read().scene.animation?.pictures).toContain(sheetPicId);
    expect(await doc.save()).toEqual({ status: "saved" });

    // Missing rig picture makes that element's movement clip price "not-known" too, while healthy elements stay known.
    const missingRigPicMotion: MotionDocument = {
      schemaVersion: 1,
      rigs: [heroRig],
      clips: [
        makeMovementClip("m-rig-miss", "move-on-broken-rig", heroRig.target.id),
        makeEffectClip("e-healthy", "healthy-fx"),
      ],
    };
    const openedPics = (await mem.store.open()).pictureFiles;
    const missingRigFiles = Object.fromEntries(
      Object.entries(openedPics).filter(([k]) => k !== heroRig.variant.id),
    );
    const missingRigSizes = computeSizes(
      baseScene,
      missingRigPicMotion,
      missingRigFiles,
    );
    expect(
      missingRigSizes.clips.find((c) => c.clipId === "m-rig-miss")?.bytes,
    ).toBe("not-known");
    expect(
      Number(
        missingRigSizes.clips.find((c) => c.clipId === "e-healthy")?.bytes,
      ),
    ).toBeGreaterThan(0);

    // Reload refreshes clientSize when it disappears and when it reappears.
    currentClientSize = undefined;
    await doc.reload();
    expect(doc.read().sizes.clientBytes).toBe("not-known");
    currentClientSize = { baseBytes: 210_000, motionPlayerBytes: 24_000 };
    await doc.reload();
    expect(doc.read().sizes.clientBytes).toBe(234_000);
    expect(doc.read().sizes.motionPlayerBytes).toBe(24_000);

    // Sole-animation check: remove hero-cheer and big-win so only coin-spin remains on scene.
    expect(doc.run({ kind: "remove-clip", clipId: "hero-cheer" })).toEqual({
      ok: true,
      changed: true,
    });
    expect(doc.run({ kind: "remove-clip", clipId: "big-win" })).toEqual({
      ok: true,
      changed: true,
    });
    expect(doc.read().sizes.elements.scene?.soleAnimation).toBe(true);
    const beforeLast = doc.read().sizes;
    const lastClipBytes = Number(
      beforeLast.clips.find((c) => c.clipId === "coin-spin")?.bytes,
    );
    expect(doc.run({ kind: "remove-clip", clipId: "coin-spin" })).toEqual({
      ok: true,
      changed: true,
    });
    const afterLast = doc.read().sizes;
    expect(Number(beforeLast.totalBytes) - Number(afterLast.totalBytes)).toBe(
      lastClipBytes + 24_000,
    );
  });

  it("Group 3: unreadable motion file (e.g. unknown clip kind) marks animationBytes and totalBytes not-known with reason", async () => {
    const baseScene = loadCleanScene();
    const reason = 'Unknown clip kind "orbit".';
    const mem = createMemoryStore(baseScene);
    const doc = await openDocument({
      ...mem.store,
      async open() {
        const opened = await mem.store.open();
        return {
          ...opened,
          motionError: reason,
          clientSize: { baseBytes: 200_000, motionPlayerBytes: 22_000 },
        };
      },
    });
    const sizes = doc.read().sizes;
    expect(sizes.animationBytes).toBe("not-known");
    expect(sizes.totalBytes).toBe("not-known");
    expect(sizes.incomplete).toBe(true);
    expect(sizes.incompleteReasons).toContain(reason);
  });

  it("closes an implicit gesture on a no-op command while keeping an explicit gesture open", async () => {
    const baseScene = loadCleanScene();
    const clip = makeEffectClip("fx-1", "Sparkle");
    const mem = createMemoryStore(baseScene, {
      motion: { schemaVersion: 1, rigs: [], clips: [clip] },
    });
    const doc = await openDocument(mem.store);

    expect(
      doc.run(
        { kind: "rename-clip", clipId: "fx-1", name: "Sparkle" },
        { gesture: "g1" },
      ),
    ).toEqual({ ok: true, changed: false });
    expect(doc.hasActiveGesture()).toBe(false);
    expect(doc.beginGesture("g2")).toBe(true);
    doc.endGesture("g2");

    expect(doc.beginGesture("g1")).toBe(true);
    expect(
      doc.run(
        { kind: "rename-clip", clipId: "fx-1", name: "Sparkle" },
        { gesture: "g1" },
      ),
    ).toEqual({ ok: true, changed: false });
    expect(doc.hasActiveGesture()).toBe(true);
    expect(doc.beginGesture("g2")).toBe(false);
    doc.endGesture("g1");
    expect(doc.hasActiveGesture()).toBe(false);
  });
});
