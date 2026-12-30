import { createHash } from "node:crypto";
import { access, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  FramesSheetRecordSchema,
  framesLengthMs,
  makeKeepPageId,
  makePictureId,
  openDocument,
  type NewFramesRecord,
} from "@slotbench/animatica-document";
import type { Frames, LiveEffect, MotionDocument } from "@slotbench/motion";
import { describe, expect, it } from "vitest";
import { z } from "zod";

function sha256Buffer(buf: Uint8Array): string {
  return createHash("sha256").update(buf).digest("hex");
}
import {
  openSceneFolder,
  SimulatedStopError,
  type SaveStep,
} from "./scene-folder.ts";
import {
  makePng,
  makePocketLinesRepo,
  verifyFolderConsistency,
} from "./studio.test-support.ts";

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function makeFramesClip(
  id: string,
  name: string,
  sheet: string,
  count: number,
  fps: number,
): Frames {
  return {
    kind: "frames",
    id,
    name,
    place: { kind: "reel", column: 1, row: 1 },
    length: framesLengthMs(count, fps),
    sheet,
    count,
    columns: Math.ceil(Math.sqrt(count)),
    fps,
    repeat: true,
  };
}

function makeParticleEffect(
  id: string,
  name: string,
  sheet: string,
  count: number,
  columns: number,
  fps: number,
): LiveEffect {
  return {
    kind: "effect",
    id,
    name,
    place: { kind: "screen" },
    length: 3000,
    recipe: {
      kind: "particles",
      emission: { kind: "stream", rate: 20, duration: 1500 },
      life: [1000, 1500],
      speed: [50, 100],
      angle: [1.2, 1.9],
      drag: 0.2,
      gravity: 240,
      spin: [-4, 4],
      spread: [800, 400],
      size: [
        [0, 32],
        [1, 32],
      ],
      opacity: [
        [0, 1],
        [1, 0],
      ],
      color: [[0, 0xffc53a]],
      sprite: { kind: "frames", sheet, count, columns, fps },
    },
  };
}

describe("frames source, record and WebP sheet in SceneFolderStore", () => {
  it("stores PNG sheet, WebP delivery, JSON record and source PNG together, reuses source, cleans up on last user removal, and restores with Undo", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo({
      withoutAnimation: true,
    });
    const store = await openSceneFolder(repository, gameFolder);
    const sourcePng = await makePng(128, 128, { r: 240, g: 190, b: 40 });
    const sheetPng8 = await makePng(204, 204, { r: 240, g: 190, b: 40 });
    const sheetPng5 = await makePng(204, 136, { r: 220, g: 170, b: 35 });

    const opened0 = await store.open();
    const record8: NewFramesRecord = {
      kind: "turn",
      subject: "A gold coin with a honeycomb on it",
      art: { style: "Cartoon with soft shading." },
      seed: 452101,
      count: 8,
      size: 64,
      sourcePng,
      source: {
        frames: 1,
        columns: 1,
        frameWidth: 128,
        frameHeight: 128,
        maxVisibleSide: 120,
      },
    };
    const added8 = await store.addPictures({
      revision: opened0.revision,
      pictures: [
        {
          subject: { kind: "scene" },
          png: sheetPng8,
          deliveryFormat: "webp",
          framesRecord: record8,
        },
      ],
    });
    expect(added8.ok).toBe(true);
    if (!added8.ok) return;

    const firstAdded = added8.added[0];
    expect(firstAdded).toBeDefined();
    if (!firstAdded) return;
    const sheetId8 = firstAdded.id;
    expect(firstAdded.deliveryFile).toBe(`images/${sheetId8}.webp`);
    expect(added8.pictureFiles[sheetId8]).toMatchObject({
      file: `images/${sheetId8}.webp`,
      width: 204,
      height: 204,
    });
    const savedRec8 = added8.framesRecords?.[sheetId8];
    expect(savedRec8).toBeDefined();
    if (!savedRec8) return;
    const sourceFile = savedRec8.source.file;

    // Verify all 4 files on disk: stored PNG, delivery WebP, JSON record, source PNG.
    expect(
      await exists(join(gameFolder, "scene", "art", `${sheetId8}.png`)),
    ).toBe(true);
    expect(
      await exists(join(gameFolder, "assets", "images", `${sheetId8}.webp`)),
    ).toBe(true);
    expect(
      await exists(join(gameFolder, "scene", "art", `${sheetId8}.json`)),
    ).toBe(true);
    expect(await exists(join(gameFolder, "scene", "art", sourceFile))).toBe(
      true,
    );

    // Record and source are NOT in assets/manifest.json.
    const manifestSchema = z.object({
      images: z.record(
        z.string(),
        z.object({ levels: z.array(z.object({ file: z.string() })) }),
      ),
    });
    const manifest1 = manifestSchema.parse(
      JSON.parse(
        await readFile(join(gameFolder, "assets", "manifest.json"), "utf8"),
      ),
    );
    expect(manifest1.images[sheetId8]?.levels[0]?.file).toBe(
      `images/${sheetId8}.webp`,
    );
    expect(Object.keys(manifest1.images)).not.toContain(
      sourceFile.replace(/\.png$/, ""),
    );
    const manifestFiles = Object.values(manifest1.images).map(
      (e) => e.levels[0]?.file,
    );
    expect(manifestFiles.some((f) => f?.includes("animatica-source"))).toBe(
      false,
    );
    expect(manifestFiles.some((f) => f?.endsWith(".json"))).toBe(false);

    // Attach frames clip + two effects referencing sheetId8 through openDocument.
    const doc = await openDocument(store, { autoSave: false });
    const coinClip = makeFramesClip("coin", "coin turn", sheetId8, 8, 16);
    const fx1 = makeParticleEffect("fx1", "shower 1", sheetId8, 8, 3, 16);
    const fx2 = makeParticleEffect("fx2", "shower 2", sheetId8, 8, 3, 16);
    expect(doc.run({ kind: "add-clip", clip: coinClip }).ok).toBe(true);
    expect(doc.run({ kind: "add-clip", clip: fx1 }).ok).toBe(true);
    expect(doc.run({ kind: "add-clip", clip: fx2 }).ok).toBe(true);
    expect(await doc.save()).toEqual({ status: "saved" });

    // Rebuild to 5 pictures reusing the same source -> reaches BOTH effects in one Undo step!
    const sourceBytesBefore = await readFile(
      join(gameFolder, "scene", "art", sourceFile),
    );
    const record8BytesBefore = await readFile(
      join(gameFolder, "scene", "art", `${sheetId8}.json`),
    );

    const rebuilt = await doc.commitExternalStoreWrite(async (ctx) => {
      const addRes = await store.addPictures({
        revision: ctx.revision,
        pictures: [
          {
            subject: { kind: "scene" },
            png: sheetPng5,
            deliveryFormat: "webp",
            framesRecord: {
              kind: record8.kind,
              subject: record8.subject,
              art: record8.art,
              seed: record8.seed,
              count: 5,
              size: record8.size,
              source: savedRec8.source,
            },
          },
        ],
        motion: ctx.motion,
        fitted: ctx.scene.animation?.fitted ?? [],
        keepPictures: ctx.keepPictures,
      });
      if (!addRes.ok) return addRes;
      const added5 = addRes.added[0];
      if (!added5) {
        return { ok: false, why: "refused", message: "missing added id" };
      }
      const sheetId5 = added5.id;
      const nextMotion: MotionDocument = {
        schemaVersion: 1,
        rigs: ctx.motion?.rigs ?? [],
        clips: (ctx.motion?.clips ?? []).map((c) => {
          if (c.id === "coin" && c.kind === "frames") {
            return {
              ...c,
              sheet: sheetId5,
              count: 5,
              columns: 3,
              fps: 10,
              length: 500,
            };
          }
          if (
            c.kind === "effect" &&
            c.recipe.kind === "particles" &&
            c.recipe.sprite.kind === "frames" &&
            c.recipe.sprite.sheet === sheetId8
          ) {
            return {
              ...c,
              recipe: {
                ...c.recipe,
                sprite: {
                  kind: "frames",
                  sheet: sheetId5,
                  count: 5,
                  columns: 3,
                  fps: 10,
                },
              },
            };
          }
          return c;
        }),
      };
      return store.saveAnimations({
        revision: addRes.revision,
        motion: nextMotion,
        pictures: [sheetId5],
        fitted: ctx.scene.animation?.fitted ?? [],
        keepPictures: [...ctx.keepPictures, sheetId5],
      });
    });
    expect(rebuilt.ok).toBe(true);
    if (!rebuilt.ok) return;

    const coinAfter = doc
      .read()
      .motion?.clips.find(
        (c): c is Frames => c.id === "coin" && c.kind === "frames",
      );
    const sheetId5 = coinAfter?.sheet;
    expect(sheetId5).toBeDefined();
    if (!sheetId5) return;
    expect(sheetId5).not.toBe(sheetId8);

    // Source and old record were NEVER modified.
    expect(
      await readFile(join(gameFolder, "scene", "art", sourceFile)),
    ).toEqual(sourceBytesBefore);
    expect(
      await readFile(join(gameFolder, "scene", "art", `${sheetId8}.json`)),
    ).toEqual(record8BytesBefore);

    // Both effects now point to sheetId5.
    for (const id of ["fx1", "fx2"]) {
      const fx = doc.read().motion?.clips.find((c) => c.id === id);
      expect(
        fx?.kind === "effect" &&
          fx.recipe.kind === "particles" &&
          fx.recipe.sprite.kind === "frames"
          ? fx.recipe.sprite
          : undefined,
      ).toEqual({
        kind: "frames",
        sheet: sheetId5,
        count: 5,
        columns: 3,
        fps: 10,
      });
    }

    // Remove coin clip & fx1 -> fx2 still keeps sheetId5, its record, and source!
    expect(doc.run({ kind: "remove-clip", clipId: "coin" }).ok).toBe(true);
    expect(doc.run({ kind: "remove-clip", clipId: "fx1" }).ok).toBe(true);
    expect(await doc.save()).toEqual({ status: "saved" });
    expect(doc.read().scene.animation?.pictures).toEqual([sheetId5]);

    // Remove last user (fx2) -> document drops sheetId5; Undo brings it all back!
    expect(doc.run({ kind: "remove-clip", clipId: "fx2" }).ok).toBe(true);
    expect(await doc.save()).toEqual({ status: "saved" });
    expect(doc.read().scene.animation).toBeUndefined();

    // Undo restores fx2, fx1, coin, AND sheetId5 with valid record & source!
    expect(doc.undo()).toBe(true);
    expect(doc.undo()).toBe(true);
    expect(doc.undo()).toBe(true);
    expect(await doc.save()).toEqual({ status: "saved" });
    expect(doc.read().motion?.clips.map((c) => c.id)).toEqual([
      "coin",
      "fx1",
      "fx2",
    ]);
    expect(doc.read().framesRecords[sheetId5]?.source.file).toBe(sourceFile);

    // Now simulate session-end cleanup (fresh store after restart, no keepPictures):
    // removing all clips removes sheet PNG, delivery WebP, JSON record, AND source PNG from disk!
    const restartedForDrop = await openSceneFolder(repository, gameFolder);
    const snapBeforeDrop = await restartedForDrop.open();
    const dropped = await restartedForDrop.saveAnimations({
      revision: snapBeforeDrop.revision,
      motion: undefined,
      pictures: [],
      fitted: [],
      keepPictures: [],
    });
    expect(dropped.ok).toBe(true);
    expect(
      await exists(join(gameFolder, "assets", "images", `${sheetId8}.webp`)),
    ).toBe(false);
    expect(
      await exists(join(gameFolder, "assets", "images", `${sheetId5}.webp`)),
    ).toBe(false);
    expect(
      await exists(join(gameFolder, "scene", "art", `${sheetId8}.png`)),
    ).toBe(false);
    expect(
      await exists(join(gameFolder, "scene", "art", `${sheetId5}.png`)),
    ).toBe(false);
    expect(
      await exists(join(gameFolder, "scene", "art", `${sheetId8}.json`)),
    ).toBe(false);
    expect(
      await exists(join(gameFolder, "scene", "art", `${sheetId5}.json`)),
    ).toBe(false);
    expect(await exists(join(gameFolder, "scene", "art", sourceFile))).toBe(
      false,
    );
    await verifyFolderConsistency(repository, gameFolder);
  });

  it("treats damaged, foreign, or source-missing records as missing without breaking open()", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo({
      withoutAnimation: true,
    });
    const store = await openSceneFolder(repository, gameFolder);
    const sourcePng = await makePng(64, 64, { r: 200, g: 150, b: 30 });
    const sheetPng = await makePng(136, 136, { r: 200, g: 150, b: 30 });
    const opened0 = await store.open();
    const added = await store.addPictures({
      revision: opened0.revision,
      pictures: [
        {
          subject: { kind: "scene" },
          png: sheetPng,
          deliveryFormat: "webp",
          framesRecord: {
            kind: "turn",
            subject: "A gold coin",
            art: { style: "Flat shapes." },
            seed: 7,
            count: 4,
            size: 64,
            sourcePng,
            source: {
              frames: 1,
              columns: 1,
              frameWidth: 64,
              frameHeight: 64,
              maxVisibleSide: 64,
            },
          },
        },
      ],
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    const addedPic = added.added[0];
    expect(addedPic).toBeDefined();
    if (!addedPic) return;
    const sheetId = addedPic.id;
    const recPath = join(gameFolder, "scene", "art", `${sheetId}.json`);
    const validText = await readFile(recPath, "utf8");
    const validRec = FramesSheetRecordSchema.parse(JSON.parse(validText));

    // 1. Valid record is read.
    expect((await store.open()).framesRecords?.[sheetId]?.subject).toBe(
      "A gold coin",
    );

    // 2. Foreign extra property -> counts as missing.
    await writeFile(
      recPath,
      JSON.stringify({ ...validRec, extraForeign: "nope" }),
      "utf8",
    );
    expect((await store.open()).framesRecords?.[sheetId]).toBeUndefined();

    // 3. Damaged JSON -> counts as missing.
    await writeFile(recPath, "{not valid json", "utf8");
    expect((await store.open()).framesRecords?.[sheetId]).toBeUndefined();

    // 4. Restore valid JSON, then delete source PNG -> counts as missing.
    await writeFile(recPath, validText, "utf8");
    expect((await store.open()).framesRecords?.[sheetId]).toBeDefined();
    await rm(join(gameFolder, "scene", "art", validRec.source.file));
    expect((await store.open()).framesRecords?.[sheetId]).toBeUndefined();
    expect(await store.readFramesSource(sheetId)).toBeUndefined();
  });

  it("stays consistent after stopping at every single step of saving and removing a frames sheet with source and record", async () => {
    const sourcePng = await makePng(64, 64, { r: 230, g: 180, b: 30 });
    const sheetPng = await makePng(136, 136, { r: 230, g: 180, b: 30 });

    const makeAddSetup = async () => {
      const { repository, gameFolder } = await makePocketLinesRepo({
        withoutAnimation: true,
      });
      return { repository, gameFolder };
    };

    // Discover steps of adding a frames sheet + source + record.
    const addSteps: SaveStep[] = [];
    {
      const { repository, gameFolder } = await makeAddSetup();
      const store = await openSceneFolder(repository, gameFolder, {
        afterStep: (step) => {
          addSteps.push(step);
        },
      });
      const opened = await store.open();
      const res = await store.addPictures({
        revision: opened.revision,
        pictures: [
          {
            subject: { kind: "scene" },
            png: sheetPng,
            deliveryFormat: "webp",
            framesRecord: {
              kind: "turn",
              subject: "Coin",
              art: { style: "Flat shapes." },
              seed: 1,
              count: 4,
              size: 64,
              sourcePng,
              source: {
                frames: 1,
                columns: 1,
                frameWidth: 64,
                frameHeight: 64,
                maxVisibleSide: 64,
              },
            },
          },
        ],
      });
      expect(res.ok).toBe(true);
    }
    expect(addSteps).toEqual([
      "write-frames-source",
      "write-frames-record",
      "write-stored-picture",
      "write-delivery-picture",
      "write-manifest-add",
      "write-motion",
      "swap-scene",
    ]);

    // Stop after EVERY step of adding -> folder is always completely consistent (0 or 1 picture, never mixed).
    for (const stopAt of addSteps) {
      const { repository, gameFolder } = await makeAddSetup();
      const store = await openSceneFolder(repository, gameFolder, {
        afterStep: (step) => {
          if (step === stopAt) throw new SimulatedStopError(step);
        },
      });
      const opened = await store.open();
      await expect(
        store.addPictures({
          revision: opened.revision,
          pictures: [
            {
              subject: { kind: "scene" },
              png: sheetPng,
              deliveryFormat: "webp",
              framesRecord: {
                kind: "turn",
                subject: "Coin",
                art: { style: "Flat shapes." },
                seed: 1,
                count: 4,
                size: 64,
                sourcePng,
                source: {
                  frames: 1,
                  columns: 1,
                  frameWidth: 64,
                  frameHeight: 64,
                  maxVisibleSide: 64,
                },
              },
            },
          ],
        }),
      ).rejects.toThrow(SimulatedStopError);

      await verifyFolderConsistency(repository, gameFolder);
      const reader = await openSceneFolder(repository, gameFolder);
      const left = await reader.open();
      const count = left.scene.animation?.pictures.length ?? 0;
      expect(count === 0 || count === 1).toBe(true);
      if (count === 1) {
        const id = left.scene.animation?.pictures[0];
        expect(id).toBeDefined();
        if (id) {
          expect(left.framesRecords?.[id]?.subject).toBe("Coin");
        }
      }
    }

    // Also test stopping at every step of cleanup (removing sheet, record, and source).
    const cleanSteps: SaveStep[] = [];
    {
      const { repository, gameFolder } = await makeAddSetup();
      const hook: { onStep?: (step: SaveStep) => void } = {};
      const store = await openSceneFolder(repository, gameFolder, {
        afterStep: (step) => {
          hook.onStep?.(step);
        },
      });
      const o0 = await store.open();
      const a0 = await store.addPictures({
        revision: o0.revision,
        pictures: [
          {
            subject: { kind: "scene" },
            png: sheetPng,
            deliveryFormat: "webp",
            framesRecord: {
              kind: "turn",
              subject: "Coin",
              art: { style: "Flat shapes." },
              seed: 1,
              count: 4,
              size: 64,
              sourcePng,
              source: {
                frames: 1,
                columns: 1,
                frameWidth: 64,
                frameHeight: 64,
                maxVisibleSide: 64,
              },
            },
          },
        ],
      });
      expect(a0.ok).toBe(true);
      if (!a0.ok) return;
      hook.onStep = (step) => {
        cleanSteps.push(step);
      };
      const dropped = await store.saveAnimations({
        revision: a0.revision,
        motion: undefined,
        pictures: [],
        fitted: [],
        keepPictures: [],
      });
      expect(dropped.ok).toBe(true);
    }
    expect(cleanSteps).toEqual([
      "swap-scene",
      "write-manifest-cleanup",
      "remove-old-motion",
      "remove-old-delivery-picture",
      "remove-old-stored-picture",
      "remove-old-frames-record",
      "remove-old-frames-source",
    ]);

    for (const stopAt of cleanSteps) {
      const { repository, gameFolder } = await makeAddSetup();
      const hook: { onStep?: (step: SaveStep) => void } = {};
      const store = await openSceneFolder(repository, gameFolder, {
        afterStep: (step) => {
          hook.onStep?.(step);
        },
      });
      const o0 = await store.open();
      const a0 = await store.addPictures({
        revision: o0.revision,
        pictures: [
          {
            subject: { kind: "scene" },
            png: sheetPng,
            deliveryFormat: "webp",
            framesRecord: {
              kind: "turn",
              subject: "Coin",
              art: { style: "Flat shapes." },
              seed: 1,
              count: 4,
              size: 64,
              sourcePng,
              source: {
                frames: 1,
                columns: 1,
                frameWidth: 64,
                frameHeight: 64,
                maxVisibleSide: 64,
              },
            },
          },
        ],
      });
      if (!a0.ok) throw new Error(a0.message);
      hook.onStep = (step) => {
        if (step === stopAt) throw new SimulatedStopError(step);
      };
      await expect(
        store.saveAnimations({
          revision: a0.revision,
          motion: undefined,
          pictures: [],
          fitted: [],
          keepPictures: [],
        }),
      ).rejects.toThrow(SimulatedStopError);

      await verifyFolderConsistency(repository, gameFolder);
    }
  }, 30_000);

  it("Finding 3: addPictures prunes superseded frames sheets from live scene.animation.pictures while keeping standalone art and undo-only files", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo({
      withoutAnimation: true,
    });
    const store = await openSceneFolder(repository, gameFolder);
    const opened = await store.open();

    // Seed one unrelated standalone picture + initial 8-frame sheet.
    const standalonePng = await makePng(64, 64, {
      r: 20,
      g: 120,
      b: 220,
      alpha: 1,
    });
    const sheet8Png = await makePng(192, 192, {
      r: 240,
      g: 180,
      b: 40,
      alpha: 1,
    });
    const sheet5Png = await makePng(128, 128, {
      r: 220,
      g: 150,
      b: 30,
      alpha: 1,
    });
    const sheet64Png = await makePng(96, 96, {
      r: 200,
      g: 130,
      b: 20,
      alpha: 1,
    });
    const sourcePng = await makePng(192, 192, {
      r: 255,
      g: 220,
      b: 90,
      alpha: 1,
    });

    const addStandalone = await store.addPictures({
      revision: opened.revision,
      pictures: [{ subject: { kind: "scene" }, png: standalonePng }],
    });
    expect(addStandalone.ok).toBe(true);
    if (!addStandalone.ok) return;
    const standaloneId = addStandalone.added[0]?.id ?? "";

    const sheet8Id = makePictureId({ kind: "scene" }, sha256Buffer(sheet8Png));
    const sheet5Id = makePictureId({ kind: "scene" }, sha256Buffer(sheet5Png));
    const sheet64Id = makePictureId(
      { kind: "scene" },
      sha256Buffer(sheet64Png),
    );
    const makeMotion = (
      sheet: string,
      count: number,
      fps: number,
    ): MotionDocument => ({
      schemaVersion: 1,
      rigs: [],
      clips: [
        {
          kind: "frames",
          id: "burst",
          name: "splash",
          place: { kind: "reel", column: 1, row: 1 },
          length: 500,
          sheet,
          count,
          columns: 3,
          fps,
          repeat: false,
        },
      ],
    });

    const r1 = await store.addPictures({
      revision: addStandalone.revision,
      pictures: [
        {
          subject: { kind: "scene" },
          png: sheet8Png,
          deliveryFormat: "webp",
          framesRecord: {
            kind: "burst",
            subject: "Honey splash",
            art: { style: "Soft painting." },
            seed: 1,
            count: 8,
            size: 160,
            sourcePng,
            source: {
              frames: 1,
              columns: 1,
              frameWidth: 192,
              frameHeight: 192,
              maxVisibleSide: 192,
            },
          },
        },
      ],
      motion: makeMotion(sheet8Id, 8, 16),
    });
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(r1.scene.animation?.pictures).toEqual([standaloneId, sheet8Id]);
    const sourceFile = r1.framesRecords?.[sheet8Id]?.source.file;
    expect(sourceFile).toBeDefined();

    // Replace with smaller 5-frame sheet while keeping sheet8 for Undo.
    const r2 = await store.addPictures({
      revision: r1.revision,
      pictures: [
        {
          subject: { kind: "scene" },
          png: sheet5Png,
          deliveryFormat: "webp",
          framesRecord: {
            kind: "burst",
            subject: "Honey splash",
            art: { style: "Soft painting." },
            seed: 1,
            count: 5,
            size: 160,
            source: {
              ...(sourceFile !== undefined ? { file: sourceFile } : {}),
              frames: 1,
              columns: 1,
              frameWidth: 192,
              frameHeight: 192,
              maxVisibleSide: 192,
            },
          },
        },
      ],
      motion: makeMotion(sheet5Id, 5, 10),
      keepPictures: [sheet8Id],
    });
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    // Live scene names ONLY standalone + active sheet5 (never superseded sheet8).
    expect(r2.scene.animation?.pictures).toEqual([standaloneId, sheet5Id]);
    // Undo-only sheet8 still exists on disk because keepPictures named it.
    expect(r2.pictureFiles[sheet8Id]).toBeDefined();

    // Replace with smaller 64-px sheet while keeping sheet8 and sheet5 for Undo.
    const r3 = await store.addPictures({
      revision: r2.revision,
      pictures: [
        {
          subject: { kind: "scene" },
          png: sheet64Png,
          deliveryFormat: "webp",
          framesRecord: {
            kind: "burst",
            subject: "Honey splash",
            art: { style: "Soft painting." },
            seed: 1,
            count: 5,
            size: 64,
            source: {
              ...(sourceFile !== undefined ? { file: sourceFile } : {}),
              frames: 1,
              columns: 1,
              frameWidth: 192,
              frameHeight: 192,
              maxVisibleSide: 192,
            },
          },
        },
      ],
      motion: makeMotion(sheet64Id, 5, 10),
      keepPictures: [sheet8Id, sheet5Id],
    });
    expect(r3.ok).toBe(true);
    if (!r3.ok) return;
    expect(r3.scene.animation?.pictures).toEqual([standaloneId, sheet64Id]);

    // Restart and reopen: live scene still names ONLY standalone + sheet64.
    const reopened = await (
      await openSceneFolder(repository, gameFolder)
    ).open();
    expect(reopened.scene.animation?.pictures).toEqual([
      standaloneId,
      sheet64Id,
    ]);
  });

  it("Finding 4: after a stop at each step or clean restart, one normal save sweeps all self-describing leftovers and never touches recordless or mismatched files", async () => {
    const sourcePng = await makePng(64, 64, {
      r: 230,
      g: 180,
      b: 30,
      alpha: 1,
    });
    const sheetPng = await makePng(136, 136, {
      r: 230,
      g: 180,
      b: 30,
      alpha: 1,
    });

    const countAnimaticaLeftovers = async (gameFolder: string) => {
      const artFiles = (await readdir(join(gameFolder, "scene", "art"))).filter(
        (f) => f.startsWith("animatica-"),
      );
      const deliveryFiles = (
        await readdir(join(gameFolder, "assets", "images"))
      ).filter((f) => f.startsWith("animatica-"));
      const manifestRaw = z
        .looseObject({ images: z.record(z.string(), z.unknown()) })
        .parse(
          JSON.parse(
            await readFile(join(gameFolder, "assets", "manifest.json"), "utf8"),
          ),
        );
      const manifestEntries = Object.keys(manifestRaw.images).filter((id) =>
        id.startsWith("animatica-"),
      );
      return { artFiles, deliveryFiles, manifestEntries };
    };

    const addSteps: SaveStep[] = [
      "write-frames-source",
      "write-frames-record",
      "write-stored-picture",
      "write-delivery-picture",
      "write-manifest-add",
      "write-motion",
      "swap-scene",
    ];
    for (const stopAt of addSteps) {
      const { repository, gameFolder } = await makePocketLinesRepo({
        withoutAnimation: true,
      });
      const store = await openSceneFolder(repository, gameFolder, {
        afterStep: (step) => {
          if (step === stopAt) throw new SimulatedStopError(step);
        },
      });
      const opened = await store.open();
      await expect(
        store.addPictures({
          revision: opened.revision,
          pictures: [
            {
              subject: { kind: "scene" },
              png: sheetPng,
              deliveryFormat: "webp",
              framesRecord: {
                kind: "turn",
                subject: "Coin",
                art: { style: "Flat shapes." },
                seed: 1,
                count: 4,
                size: 64,
                sourcePng,
                source: {
                  frames: 1,
                  columns: 1,
                  frameWidth: 64,
                  frameHeight: 64,
                  maxVisibleSide: 64,
                },
              },
            },
          ],
        }),
      ).rejects.toThrow(SimulatedStopError);

      await verifyFolderConsistency(repository, gameFolder);
      // Fresh store (restart): open NEVER deletes anything, then one normal save sweeps leftovers.
      const restarted = await openSceneFolder(repository, gameFolder);
      const reopened = await restarted.open();
      const saved = await restarted.saveAnimations({
        revision: reopened.revision,
        motion: reopened.motion,
        pictures: reopened.scene.animation?.pictures ?? [],
        fitted: reopened.scene.animation?.fitted ?? [],
        keepPictures: [],
      });
      expect(saved.ok).toBe(true);
      await verifyFolderConsistency(repository, gameFolder);

      const left = await countAnimaticaLeftovers(gameFolder);
      if (stopAt === "swap-scene") {
        expect(reopened.scene.animation?.pictures.length).toBe(1);
        expect(left.artFiles.length).toBe(3);
        expect(left.manifestEntries.length).toBe(1);
      } else {
        expect(left.artFiles, `stopAt=${stopAt} artFiles`).toEqual([]);
        expect(left.deliveryFiles, `stopAt=${stopAt} deliveryFiles`).toEqual(
          [],
        );
        expect(left.manifestEntries, `stopAt=${stopAt} manifest`).toEqual([]);
      }
    }

    const cleanSteps: SaveStep[] = [
      "swap-scene",
      "write-manifest-cleanup",
      "remove-old-motion",
      "remove-old-delivery-picture",
      "remove-old-stored-picture",
      "remove-old-frames-record",
      "remove-old-frames-source",
    ];
    for (const stopAt of cleanSteps) {
      const { repository, gameFolder } = await makePocketLinesRepo({
        withoutAnimation: true,
      });
      const hook: { onStep?: (step: SaveStep) => void } = {};
      const store = await openSceneFolder(repository, gameFolder, {
        afterStep: (step) => {
          hook.onStep?.(step);
        },
      });
      const o0 = await store.open();
      const a0 = await store.addPictures({
        revision: o0.revision,
        pictures: [
          {
            subject: { kind: "scene" },
            png: sheetPng,
            deliveryFormat: "webp",
            framesRecord: {
              kind: "turn",
              subject: "Coin",
              art: { style: "Flat shapes." },
              seed: 1,
              count: 4,
              size: 64,
              sourcePng,
              source: {
                frames: 1,
                columns: 1,
                frameWidth: 64,
                frameHeight: 64,
                maxVisibleSide: 64,
              },
            },
          },
        ],
      });
      if (!a0.ok) throw new Error(a0.message);
      hook.onStep = (step) => {
        if (step === stopAt) throw new SimulatedStopError(step);
      };
      await expect(
        store.saveAnimations({
          revision: a0.revision,
          motion: undefined,
          pictures: [],
          fitted: [],
          keepPictures: [],
        }),
      ).rejects.toThrow(SimulatedStopError);

      await verifyFolderConsistency(repository, gameFolder);
      const restarted = await openSceneFolder(repository, gameFolder);
      const reopened = await restarted.open();
      const saved = await restarted.saveAnimations({
        revision: reopened.revision,
        motion: reopened.motion,
        pictures: reopened.scene.animation?.pictures ?? [],
        fitted: reopened.scene.animation?.fitted ?? [],
        keepPictures: [],
      });
      expect(saved.ok).toBe(true);
      await verifyFolderConsistency(repository, gameFolder);

      const left = await countAnimaticaLeftovers(gameFolder);
      expect(left.artFiles, `remove stopAt=${stopAt} artFiles`).toEqual([]);
      expect(
        left.deliveryFiles,
        `remove stopAt=${stopAt} deliveryFiles`,
      ).toEqual([]);
      expect(left.manifestEntries, `remove stopAt=${stopAt} manifest`).toEqual(
        [],
      );
    }

    // Clean restart between add and last removal also removes all files + manifest entries.
    {
      const { repository, gameFolder } = await makePocketLinesRepo({
        withoutAnimation: true,
      });
      const s1 = await openSceneFolder(repository, gameFolder);
      const o1 = await s1.open();
      const a1 = await s1.addPictures({
        revision: o1.revision,
        pictures: [
          {
            subject: { kind: "scene" },
            png: sheetPng,
            deliveryFormat: "webp",
            framesRecord: {
              kind: "turn",
              subject: "Coin",
              art: { style: "Flat shapes." },
              seed: 1,
              count: 4,
              size: 64,
              sourcePng,
              source: {
                frames: 1,
                columns: 1,
                frameWidth: 64,
                frameHeight: 64,
                maxVisibleSide: 64,
              },
            },
          },
        ],
      });
      expect(a1.ok).toBe(true);

      // Also drop an unrelated recordless PNG and a mismatched source PNG in scene/art -> must stay untouched!
      const recordlessPath = join(
        gameFolder,
        "scene",
        "art",
        "animatica-scene-12345678.png",
      );
      const badSourcePath = join(
        gameFolder,
        "scene",
        "art",
        "animatica-source-12345678.png",
      );
      await writeFile(recordlessPath, sheetPng);
      await writeFile(badSourcePath, sourcePng);

      // Fresh store after restart removes the added frames clip cleanly.
      const s2 = await openSceneFolder(repository, gameFolder);
      const o2 = await s2.open();
      const dropped = await s2.saveAnimations({
        revision: o2.revision,
        motion: undefined,
        pictures: [],
        fitted: [],
        keepPictures: [],
      });
      expect(dropped.ok).toBe(true);

      const left = await countAnimaticaLeftovers(gameFolder);
      expect(left.manifestEntries).toEqual([]);
      expect(left.deliveryFiles).toEqual([]);
      // Only the two protected foreign/mismatched files remain untouched.
      expect(left.artFiles.sort()).toEqual([
        "animatica-scene-12345678.png",
        "animatica-source-12345678.png",
      ]);
    }
  }, 45_000);

  it("Finding 5: verifies sheet and source byte hashes and record-to-sheet match on open and under lock; same-size replacement or swapped valid record counts as missing", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo({
      withoutAnimation: true,
    });
    const store = await openSceneFolder(repository, gameFolder);
    const o0 = await store.open();

    const sourceA = await makePng(64, 64, { r: 230, g: 180, b: 30, alpha: 1 });
    const replacementSameSize = await makePng(64, 64, {
      r: 30,
      g: 100,
      b: 240,
      alpha: 1,
    });
    const sheetA = await makePng(136, 136, { r: 230, g: 180, b: 30, alpha: 1 });
    const sourceB = await makePng(64, 64, { r: 90, g: 210, b: 90, alpha: 1 });
    const sheetB = await makePng(136, 136, { r: 90, g: 210, b: 90, alpha: 1 });

    const added = await store.addPictures({
      revision: o0.revision,
      pictures: [
        {
          subject: { kind: "scene" },
          png: sheetA,
          deliveryFormat: "webp",
          framesRecord: {
            kind: "turn",
            subject: "Gold coin",
            art: { style: "Flat shapes." },
            seed: 11,
            count: 8,
            size: 64,
            sourcePng: sourceA,
            source: {
              frames: 1,
              columns: 1,
              frameWidth: 64,
              frameHeight: 64,
              maxVisibleSide: 64,
            },
          },
        },
        {
          subject: { kind: "scene" },
          png: sheetB,
          deliveryFormat: "webp",
          framesRecord: {
            kind: "turn",
            subject: "Green gem",
            art: { style: "Flat shapes." },
            seed: 22,
            count: 6,
            size: 64,
            sourcePng: sourceB,
            source: {
              frames: 1,
              columns: 1,
              frameWidth: 64,
              frameHeight: 64,
              maxVisibleSide: 64,
            },
          },
        },
      ],
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    const idA = added.added[0]?.id ?? "";
    const idB = added.added[1]?.id ?? "";
    const recA = added.framesRecords?.[idA];
    expect(recA).toBeDefined();
    if (!recA) return;

    const artDir = join(gameFolder, "scene", "art");
    const sourceAPath = join(artDir, recA.source.file);
    const recAPath = join(artDir, `${idA}.json`);
    const recBPath = join(artDir, `${idB}.json`);
    const origRecAText = await readFile(recAPath, "utf8");

    // 1. Replace sourceA with a DIFFERENT 64x64 PNG of the exact same dimensions!
    await writeFile(sourceAPath, replacementSameSize);
    const reopened1 = await store.open();
    expect(reopened1.pictureFiles[idA]).toBeDefined(); // sheet still plays
    expect(reopened1.framesRecords?.[idA]).toBeUndefined(); // counts as missing
    expect(await store.readFramesSource(idA)).toBeUndefined(); // refused under lock
    // Reusing the tampered source file in addPictures must also be refused.
    const reuseTampered = await store.addPictures({
      revision: reopened1.revision,
      pictures: [
        {
          subject: { kind: "scene" },
          png: await makePng(120, 120, { r: 200, g: 150, b: 20, alpha: 1 }),
          deliveryFormat: "webp",
          framesRecord: {
            kind: "turn",
            subject: "Gold coin",
            art: { style: "Flat shapes." },
            seed: 11,
            count: 5,
            size: 64,
            source: {
              file: recA.source.file,
              frames: 1,
              columns: 1,
              frameWidth: 64,
              frameHeight: 64,
              maxVisibleSide: 64,
            },
          },
        },
      ],
    });
    expect(reuseTampered.ok).toBe(false);

    // 2. Restore sourceA, then overwrite sheetA's record with sheetB's valid record!
    await writeFile(sourceAPath, sourceA);
    const validRecBText = await readFile(recBPath, "utf8");
    await writeFile(recAPath, validRecBText, "utf8");
    const reopened2 = await store.open();
    expect(reopened2.pictureFiles[idA]).toBeDefined();
    expect(reopened2.framesRecords?.[idA]).toBeUndefined();
    expect(await store.readFramesSource(idA)).toBeUndefined();
    expect(reopened2.framesRecords?.[idB]?.subject).toBe("Green gem");

    // 3. Restore recA, then replace sheetA's stored PNG with a different same-size PNG!
    await writeFile(recAPath, origRecAText, "utf8");
    const sheetAPath = join(artDir, `${idA}.png`);
    await writeFile(
      sheetAPath,
      await makePng(136, 136, { r: 10, g: 20, b: 30, alpha: 1 }),
    );
    const reopened3 = await store.open();
    expect(reopened3.pictureFiles[idA]).toBeDefined();
    expect(reopened3.framesRecords?.[idA]).toBeUndefined();
    expect(await store.readFramesSource(idA)).toBeUndefined();
  });

  it("Rule 1 (Fault 1): after restart, side PNG, replaced WebP, or remapped manifest entry leaves the whole set and user art untouched byte for byte", async () => {
    const sourcePng = await makePng(64, 64, {
      r: 230,
      g: 180,
      b: 30,
      alpha: 1,
    });
    const sheetPng = await makePng(136, 136, {
      r: 230,
      g: 180,
      b: 30,
      alpha: 1,
    });
    const userArtPng = await makePng(64, 64, {
      r: 12,
      g: 210,
      b: 140,
      alpha: 1,
    });
    const replacedWebp = await makePng(64, 64, {
      r: 200,
      g: 40,
      b: 200,
      alpha: 1,
    });

    const addOneSheet = async () => {
      const { repository, gameFolder } = await makePocketLinesRepo({
        withoutAnimation: true,
      });
      const store = await openSceneFolder(repository, gameFolder);
      const o0 = await store.open();
      const added = await store.addPictures({
        revision: o0.revision,
        pictures: [
          {
            subject: { kind: "scene" },
            png: sheetPng,
            deliveryFormat: "webp",
            framesRecord: {
              kind: "turn",
              subject: "Coin",
              art: { style: "Flat shapes." },
              seed: 7,
              count: 4,
              size: 64,
              sourcePng,
              source: {
                frames: 1,
                columns: 1,
                frameWidth: 64,
                frameHeight: 64,
                maxVisibleSide: 64,
              },
            },
          },
        ],
      });
      expect(added.ok).toBe(true);
      if (!added.ok) throw new Error(added.message);
      const id = added.added[0]?.id ?? "";
      const sourceFile = added.framesRecords?.[id]?.source.file ?? "";
      return { repository, gameFolder, store, id, sourceFile };
    };

    const imagesDir = (g: string) => join(g, "assets", "images");
    const artDir = (g: string) => join(g, "scene", "art");

    // 1a. `side`: user places a PNG beside the delivered WebP, restarts, removes last user -> whole set + user PNG preserved!
    {
      const { repository, gameFolder, id, sourceFile } = await addOneSheet();
      const sidePath = join(imagesDir(gameFolder), `${id}.png`);
      await writeFile(sidePath, userArtPng);
      const restarted = await openSceneFolder(repository, gameFolder);
      const o = await restarted.open();
      const saved = await restarted.saveAnimations({
        revision: o.revision,
        motion: undefined,
        pictures: [],
        fitted: [],
        keepPictures: [],
      });
      expect(saved.ok).toBe(true);
      expect(await readFile(sidePath)).toEqual(userArtPng);
      expect(await readFile(join(artDir(gameFolder), sourceFile))).toEqual(
        sourcePng,
      );
      expect(await readFile(join(artDir(gameFolder), `${id}.png`))).toEqual(
        sheetPng,
      );
    }

    // 1b. `replace`: user replaces the delivered WebP bytes, restarts, removes last user -> whole set + replaced file preserved!
    {
      const { repository, gameFolder, id, sourceFile } = await addOneSheet();
      const webpPath = join(imagesDir(gameFolder), `${id}.webp`);
      await writeFile(webpPath, replacedWebp);
      const restarted = await openSceneFolder(repository, gameFolder);
      const o = await restarted.open();
      const saved = await restarted.saveAnimations({
        revision: o.revision,
        motion: undefined,
        pictures: [],
        fitted: [],
        keepPictures: [],
      });
      expect(saved.ok).toBe(true);
      expect(await readFile(webpPath)).toEqual(replacedWebp);
      expect(await readFile(join(artDir(gameFolder), sourceFile))).toEqual(
        sourcePng,
      );
      expect(await readFile(join(artDir(gameFolder), `${id}.png`))).toEqual(
        sheetPng,
      );
    }

    // 1c. `remap`: user edits manifest entry to point at images/handmade.png, restarts, removes last user -> handmade.png + whole set preserved!
    {
      const { repository, gameFolder, id, sourceFile } = await addOneSheet();
      const handmadePath = join(imagesDir(gameFolder), "handmade.png");
      await writeFile(handmadePath, userArtPng);
      const manifestPath = join(gameFolder, "assets", "manifest.json");
      const manifestSchema = z.looseObject({
        images: z.record(
          z.string(),
          z.looseObject({
            levels: z.array(z.looseObject({ file: z.string() })),
          }),
        ),
      });
      const manifest = manifestSchema.parse(
        JSON.parse(await readFile(manifestPath, "utf8")),
      );
      const entry = manifest.images[id];
      if (entry?.levels[0]) entry.levels[0].file = "images/handmade.png";
      await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

      const restarted = await openSceneFolder(repository, gameFolder);
      const o = await restarted.open();
      const saved = await restarted.saveAnimations({
        revision: o.revision,
        motion: undefined,
        pictures: [],
        fitted: [],
        keepPictures: [],
      });
      expect(saved.ok).toBe(true);
      expect(await readFile(handmadePath)).toEqual(userArtPng);
      expect(await readFile(join(artDir(gameFolder), sourceFile))).toEqual(
        sourcePng,
      );
      const manifestAfter = manifestSchema.parse(
        JSON.parse(await readFile(manifestPath, "utf8")),
      );
      expect(manifestAfter.images[id]?.levels[0]?.file).toBe(
        "images/handmade.png",
      );
    }

    // 1d. `same`: same-session replacement also preserves replaced delivery file.
    {
      const { gameFolder, store, id } = await addOneSheet();
      const webpPath = join(imagesDir(gameFolder), `${id}.webp`);
      await writeFile(webpPath, replacedWebp);
      const o = await store.open();
      const saved = await store.saveAnimations({
        revision: o.revision,
        motion: undefined,
        pictures: [],
        fitted: [],
        keepPictures: [],
      });
      expect(saved.ok).toBe(true);
      expect(await readFile(webpPath)).toEqual(replacedWebp);
    }
  });

  it("Rule 1 (Fault 3): changing only record.source.file invalidates the record on open/lock and preserves A's original source on save", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo({
      withoutAnimation: true,
    });
    const store = await openSceneFolder(repository, gameFolder);
    const sourceA = await makePng(64, 64, { r: 240, g: 180, b: 20, alpha: 1 });
    const sourceB = await makePng(64, 64, { r: 30, g: 120, b: 230, alpha: 1 });
    const sheetA = await makePng(136, 136, { r: 240, g: 180, b: 20, alpha: 1 });
    const sheetB = await makePng(136, 136, {
      r: 30,
      g: 120,
      b: 230,
      alpha: 1,
    });

    const o0 = await store.open();
    const added = await store.addPictures({
      revision: o0.revision,
      pictures: [
        {
          subject: { kind: "scene" },
          png: sheetA,
          deliveryFormat: "webp",
          framesRecord: {
            kind: "turn",
            subject: "Coin A",
            art: { style: "Flat shapes." },
            seed: 1,
            count: 4,
            size: 64,
            sourcePng: sourceA,
            source: {
              frames: 1,
              columns: 1,
              frameWidth: 64,
              frameHeight: 64,
              maxVisibleSide: 64,
            },
          },
        },
        {
          subject: { kind: "scene" },
          png: sheetB,
          deliveryFormat: "webp",
          framesRecord: {
            kind: "turn",
            subject: "Gem B",
            art: { style: "Flat shapes." },
            seed: 2,
            count: 4,
            size: 64,
            sourcePng: sourceB,
            source: {
              frames: 1,
              columns: 1,
              frameWidth: 64,
              frameHeight: 64,
              maxVisibleSide: 64,
            },
          },
        },
      ],
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    const idA = added.added[0]?.id ?? "";
    const idB = added.added[1]?.id ?? "";
    const fileA = added.framesRecords?.[idA]?.source.file ?? "";
    const fileB = added.framesRecords?.[idB]?.source.file ?? "";
    expect(fileA).not.toBe(fileB);

    // Edit ONLY A's record.source.file to point at B's valid source filename!
    const artDir = join(gameFolder, "scene", "art");
    const recAPath = join(artDir, `${idA}.json`);
    const recAObj = z
      .looseObject({ source: z.looseObject({ file: z.string() }) })
      .parse(JSON.parse(await readFile(recAPath, "utf8")));
    recAObj.source.file = fileB;
    await writeFile(recAPath, `${JSON.stringify(recAObj, null, 2)}\n`);

    const restarted = await openSceneFolder(repository, gameFolder);
    const reopened = await restarted.open();
    // Tampered record A must count as missing on open and under lock!
    expect(reopened.framesRecords?.[idA]).toBeUndefined();
    expect(await restarted.readFramesSource(idA)).toBeUndefined();
    // Saving with only A retained must NOT delete A's original source file!
    const saved = await restarted.saveAnimations({
      revision: reopened.revision,
      motion: { schemaVersion: 1, rigs: [], clips: [] },
      pictures: [idA],
      fitted: [],
      keepPictures: [idA],
    });
    expect(saved.ok).toBe(true);
    expect(await readFile(join(artDir, fileA))).toEqual(sourceA);
  });

  it("Fault 2: per-page keepPictures protects sheets and non-sheet pictures from other pages, releases on own next list, enforces page limit without forgetting, and rejects bad pageIds", async () => {
    const sourcePng = await makePng(64, 64, {
      r: 230,
      g: 180,
      b: 30,
      alpha: 1,
    });
    const sheetPng = await makePng(136, 136, {
      r: 230,
      g: 180,
      b: 30,
      alpha: 1,
    });
    const standalonePng = await makePng(64, 64, {
      r: 20,
      g: 160,
      b: 220,
      alpha: 1,
    });

    // 1. Frames sheet (all 5 items): Page A removes sheet while keeping it for Undo -> Page B saves something else -> all 5 stay -> Page A's own next list without it lets all 5 go!
    {
      const { repository, gameFolder } = await makePocketLinesRepo({
        withoutAnimation: true,
      });
      const store = await openSceneFolder(repository, gameFolder);
      const pageA = makeKeepPageId();
      const pageB = makeKeepPageId();

      const o0 = await store.open();
      const added = await store.addPictures({
        revision: o0.revision,
        pictures: [
          {
            subject: { kind: "scene" },
            png: sheetPng,
            deliveryFormat: "webp",
            framesRecord: {
              kind: "turn",
              subject: "Coin",
              art: { style: "Flat shapes." },
              seed: 1,
              count: 4,
              size: 64,
              sourcePng,
              source: {
                frames: 1,
                columns: 1,
                frameWidth: 64,
                frameHeight: 64,
                maxVisibleSide: 64,
              },
            },
          },
        ],
        pageId: pageA,
        keepPictures: [],
      });
      expect(added.ok).toBe(true);
      if (!added.ok) return;
      const sheetId = added.added[0]?.id ?? "";
      const sourceFile = added.framesRecords?.[sheetId]?.source.file ?? "";

      // Page A removes its only sheet, holding sheetId in its Undo keepPictures list.
      const afterRemoveA = await store.saveAnimations({
        revision: added.revision,
        motion: undefined,
        pictures: [],
        fitted: [],
        keepPictures: [sheetId],
        pageId: pageA,
      });
      expect(afterRemoveA.ok).toBe(true);
      if (!afterRemoveA.ok) return;

      // Page B saves an unrelated glow effect with its own empty keepPictures list.
      const glowMotion: MotionDocument = {
        schemaVersion: 1,
        rigs: [],
        clips: [
          {
            kind: "effect",
            id: "glow-b",
            name: "Glow B",
            place: { kind: "screen" },
            length: 1000,
            recipe: {
              kind: "glow",
              color: 0xffcc44,
              opacity: 0.8,
              radius: 24,
            },
          },
        ],
      };
      const afterSaveB = await store.saveAnimations({
        revision: afterRemoveA.revision,
        motion: glowMotion,
        pictures: [],
        fitted: [],
        keepPictures: [],
        pageId: pageB,
      });
      expect(afterSaveB.ok).toBe(true);
      if (!afterSaveB.ok) return;

      // All 5 items must STILL be present on disk and readable!
      const artDir = join(gameFolder, "scene", "art");
      const imagesDir = join(gameFolder, "assets", "images");
      expect(afterSaveB.pictureFiles[sheetId]).toBeDefined();
      expect(await exists(join(imagesDir, `${sheetId}.webp`))).toBe(true);
      expect(await exists(join(artDir, `${sheetId}.png`))).toBe(true);
      expect(await exists(join(artDir, `${sheetId}.json`))).toBe(true);
      expect(await exists(join(artDir, sourceFile))).toBe(true);
      expect((await store.readPicture(sheetId)).byteLength).toBeGreaterThan(0);

      // Page A's own next list without sheetId replaces A's old list and lets all 5 items go!
      const afterReleaseA = await store.saveAnimations({
        revision: afterSaveB.revision,
        motion: glowMotion,
        pictures: [],
        fitted: [],
        keepPictures: [],
        pageId: pageA,
      });
      expect(afterReleaseA.ok).toBe(true);
      if (!afterReleaseA.ok) return;
      expect(afterReleaseA.pictureFiles[sheetId]).toBeUndefined();
      expect(await exists(join(imagesDir, `${sheetId}.webp`))).toBe(false);
      expect(await exists(join(artDir, `${sheetId}.png`))).toBe(false);
      expect(await exists(join(artDir, `${sheetId}.json`))).toBe(false);
      expect(await exists(join(artDir, sourceFile))).toBe(false);

      // Invalid pageId is refused like any other field.
      const badIdRes = await store.saveAnimations({
        revision: afterReleaseA.revision,
        motion: glowMotion,
        pictures: [],
        fitted: [],
        keepPictures: [],
        pageId: "not-a-32-hex-id",
      });
      expect(badIdRes.ok).toBe(false);
      if (!badIdRes.ok) expect(badIdRes.why).toBe("refused");
    }

    // 2. Non-sheet picture (standalone PNG): same protection from Page B, released by Page A's own next list!
    {
      const { repository, gameFolder } = await makePocketLinesRepo({
        withoutAnimation: true,
      });
      const store = await openSceneFolder(repository, gameFolder);
      const pageA = makeKeepPageId();
      const pageB = makeKeepPageId();

      const o0 = await store.open();
      const added = await store.addPictures({
        revision: o0.revision,
        pictures: [{ subject: { kind: "scene" }, png: standalonePng }],
        pageId: pageA,
        keepPictures: [],
      });
      expect(added.ok).toBe(true);
      if (!added.ok) return;
      const picId = added.added[0]?.id ?? "";

      const afterRemoveA = await store.saveAnimations({
        revision: added.revision,
        motion: undefined,
        pictures: [],
        fitted: [],
        keepPictures: [picId],
        pageId: pageA,
      });
      expect(afterRemoveA.ok).toBe(true);
      if (!afterRemoveA.ok) return;

      const glowMotion: MotionDocument = {
        schemaVersion: 1,
        rigs: [],
        clips: [
          {
            kind: "effect",
            id: "glow-b",
            name: "Glow B",
            place: { kind: "screen" },
            length: 1000,
            recipe: {
              kind: "glow",
              color: 0xffcc44,
              opacity: 0.8,
              radius: 24,
            },
          },
        ],
      };
      const afterSaveB = await store.saveAnimations({
        revision: afterRemoveA.revision,
        motion: glowMotion,
        pictures: [],
        fitted: [],
        keepPictures: [],
        pageId: pageB,
      });
      expect(afterSaveB.ok).toBe(true);
      if (!afterSaveB.ok) return;

      const artDir = join(gameFolder, "scene", "art");
      const imagesDir = join(gameFolder, "assets", "images");
      expect(afterSaveB.pictureFiles[picId]).toBeDefined();
      expect(await exists(join(imagesDir, `${picId}.png`))).toBe(true);
      expect(await exists(join(artDir, `${picId}.png`))).toBe(true);

      const afterReleaseA = await store.saveAnimations({
        revision: afterSaveB.revision,
        motion: glowMotion,
        pictures: [],
        fitted: [],
        keepPictures: [],
        pageId: pageA,
      });
      expect(afterReleaseA.ok).toBe(true);
      if (!afterReleaseA.ok) return;
      expect(afterReleaseA.pictureFiles[picId]).toBeUndefined();
      expect(await exists(join(imagesDir, `${picId}.png`))).toBe(false);
      expect(await exists(join(artDir, `${picId}.png`))).toBe(false);
    }

    // 3. Page limit (`maxKeepPages: 2`): beyond the limit, delete NOTHING instead of forgetting a page!
    {
      const { repository, gameFolder } = await makePocketLinesRepo({
        withoutAnimation: true,
      });
      const store = await openSceneFolder(repository, gameFolder, {
        maxKeepPages: 2,
      });
      const page1 = makeKeepPageId();
      const page2 = makeKeepPageId();
      const page3 = makeKeepPageId();

      const o0 = await store.open();
      const added = await store.addPictures({
        revision: o0.revision,
        pictures: [
          {
            subject: { kind: "scene" },
            png: sheetPng,
            deliveryFormat: "webp",
            framesRecord: {
              kind: "turn",
              subject: "Coin",
              art: { style: "Flat shapes." },
              seed: 1,
              count: 4,
              size: 64,
              sourcePng,
              source: {
                frames: 1,
                columns: 1,
                frameWidth: 64,
                frameHeight: 64,
                maxVisibleSide: 64,
              },
            },
          },
        ],
        pageId: page1,
        keepPictures: [],
      });
      expect(added.ok).toBe(true);
      if (!added.ok) return;
      const sheetId = added.added[0]?.id ?? "";
      const sourceFile = added.framesRecords?.[sheetId]?.source.file ?? "";

      // Page 1 removes sheet & holds it; Page 2 saves with [] (reaches limit of 2); Page 3 exceeds limit!
      const s1 = await store.saveAnimations({
        revision: added.revision,
        motion: undefined,
        pictures: [],
        fitted: [],
        keepPictures: [sheetId],
        pageId: page1,
      });
      expect(s1.ok).toBe(true);
      if (!s1.ok) return;

      const s2 = await store.saveAnimations({
        revision: s1.revision,
        motion: undefined,
        pictures: [],
        fitted: [],
        keepPictures: [],
        pageId: page2,
      });
      expect(s2.ok).toBe(true);
      if (!s2.ok) return;

      // Page 3 exceeds maxKeepPages (2) -> nothing may be deleted, even if Page 1 later sends []!
      const s3 = await store.saveAnimations({
        revision: s2.revision,
        motion: undefined,
        pictures: [],
        fitted: [],
        keepPictures: [],
        pageId: page3,
      });
      expect(s3.ok).toBe(true);
      if (!s3.ok) return;

      const s4 = await store.saveAnimations({
        revision: s3.revision,
        motion: undefined,
        pictures: [],
        fitted: [],
        keepPictures: [],
        pageId: page1,
      });
      expect(s4.ok).toBe(true);
      if (!s4.ok) return;

      const artDir = join(gameFolder, "scene", "art");
      const imagesDir = join(gameFolder, "assets", "images");
      expect(s4.pictureFiles[sheetId]).toBeDefined();
      expect(await exists(join(imagesDir, `${sheetId}.webp`))).toBe(true);
      expect(await exists(join(artDir, `${sheetId}.png`))).toBe(true);
      expect(await exists(join(artDir, `${sheetId}.json`))).toBe(true);
      expect(await exists(join(artDir, sourceFile))).toBe(true);

      // After a restart, the in-memory page lists are gone and Rule 1 record cleanup sweeps the sheet cleanly.
      const restarted = await openSceneFolder(repository, gameFolder);
      const ro = await restarted.open();
      const cleaned = await restarted.saveAnimations({
        revision: ro.revision,
        motion: undefined,
        pictures: [],
        fitted: [],
        keepPictures: [],
      });
      expect(cleaned.ok).toBe(true);
      expect(await exists(join(imagesDir, `${sheetId}.webp`))).toBe(false);
      expect(await exists(join(artDir, `${sheetId}.png`))).toBe(false);
      expect(await exists(join(artDir, `${sheetId}.json`))).toBe(false);
      expect(await exists(join(artDir, sourceFile))).toBe(false);
    }
  });

  it("11d Repair 1: single record-based cleanup protects side, replace, remap, changed record, changed source name, and broken record in BOTH same-session and after-restart, while untouched removal deletes all 5", async () => {
    const sourceA = await makePng(64, 64, { r: 230, g: 180, b: 30, alpha: 1 });
    const sourceB = await makePng(64, 64, { r: 40, g: 130, b: 230, alpha: 1 });
    const sheetA = await makePng(136, 136, { r: 230, g: 180, b: 30, alpha: 1 });
    const sheetB = await makePng(136, 136, { r: 40, g: 130, b: 230, alpha: 1 });
    const extraArt = await makePng(64, 64, { r: 15, g: 215, b: 145, alpha: 1 });
    const replacedWebp = await makePng(64, 64, {
      r: 205,
      g: 45,
      b: 205,
      alpha: 1,
    });

    type TamperKind =
      | "side"
      | "replace"
      | "remap"
      | "changed-record"
      | "changed-source-name"
      | "broken-record";
    const cases: readonly TamperKind[] = [
      "side",
      "replace",
      "remap",
      "changed-record",
      "changed-source-name",
      "broken-record",
    ];
    const modes: readonly ("same-session" | "restart")[] = [
      "same-session",
      "restart",
    ];
    const usages: readonly ("in-use" | "removed")[] = ["in-use", "removed"];

    for (const mode of modes) {
      for (const usage of usages) {
        for (const kind of cases) {
          const { repository, gameFolder } = await makePocketLinesRepo({
            withoutAnimation: true,
          });
          const store = await openSceneFolder(repository, gameFolder);
          const o0 = await store.open();

          const idA = makePictureId({ kind: "scene" }, sha256Buffer(sheetA));
          const initialMotion: MotionDocument = {
            schemaVersion: 1,
            rigs: [],
            clips: [
              {
                kind: "frames",
                id: "clip-a",
                name: "Coin A",
                place: { kind: "reel", column: 1, row: 1 },
                length: 500,
                sheet: idA,
                count: 4,
                columns: 2,
                fps: 8,
                repeat: true,
              },
            ],
          };

          const picsToAdd = [
            {
              subject: { kind: "scene" as const },
              png: sheetA,
              deliveryFormat: "webp" as const,
              framesRecord: {
                kind: "turn" as const,
                subject: "Coin A",
                art: { style: "Flat shapes." },
                seed: 1,
                count: 4,
                size: 64,
                sourcePng: sourceA,
                source: {
                  frames: 1,
                  columns: 1,
                  frameWidth: 64,
                  frameHeight: 64,
                  maxVisibleSide: 64,
                },
              },
            },
            ...(kind === "changed-source-name"
              ? [
                  {
                    subject: { kind: "scene" as const },
                    png: sheetB,
                    deliveryFormat: "webp" as const,
                    framesRecord: {
                      kind: "turn" as const,
                      subject: "Gem B",
                      art: { style: "Flat shapes." },
                      seed: 2,
                      count: 4,
                      size: 64,
                      sourcePng: sourceB,
                      source: {
                        frames: 1,
                        columns: 1,
                        frameWidth: 64,
                        frameHeight: 64,
                        maxVisibleSide: 64,
                      },
                    },
                  },
                ]
              : []),
          ];

          const added = await store.addPictures({
            revision: o0.revision,
            pictures: picsToAdd,
            motion: initialMotion,
          });
          expect(added.ok, `${mode}/${usage}/${kind}`).toBe(true);
          if (!added.ok) return;

          const sourceFileA = added.framesRecords?.[idA]?.source.file ?? "";
          const idB = added.added[1]?.id;
          const sourceFileB =
            idB !== undefined
              ? (added.framesRecords?.[idB]?.source.file ?? "")
              : "";
          const artDir = join(gameFolder, "scene", "art");
          const imagesDir = join(gameFolder, "assets", "images");
          const recPath = join(artDir, `${idA}.json`);
          const webpPath = join(imagesDir, `${idA}.webp`);
          const storedPath = join(artDir, `${idA}.png`);
          const sourcePath = join(artDir, sourceFileA);
          const manifestPath = join(gameFolder, "assets", "manifest.json");
          const origWebpBytes = await readFile(webpPath);
          const origRecText = await readFile(recPath, "utf8");

          let expectedExtraPath: string | undefined;
          let expectedExtraBytes: Uint8Array | undefined;
          let expectedWebpBytes: Uint8Array = origWebpBytes;
          let expectedRecBytes: Uint8Array = Buffer.from(origRecText, "utf8");

          if (kind === "side") {
            expectedExtraPath = join(imagesDir, `${idA}.png`);
            expectedExtraBytes = extraArt;
            await writeFile(expectedExtraPath, extraArt);
          } else if (kind === "replace") {
            expectedWebpBytes = replacedWebp;
            await writeFile(webpPath, replacedWebp);
          } else if (kind === "remap") {
            expectedExtraPath = join(imagesDir, "handmade.png");
            expectedExtraBytes = extraArt;
            await writeFile(expectedExtraPath, extraArt);
            const mSchema = z.looseObject({
              images: z.record(
                z.string(),
                z.looseObject({
                  levels: z.array(z.looseObject({ file: z.string() })),
                }),
              ),
            });
            const m = mSchema.parse(
              JSON.parse(await readFile(manifestPath, "utf8")),
            );
            const entry = m.images[idA];
            if (entry?.levels[0]) entry.levels[0].file = "images/handmade.png";
            await writeFile(manifestPath, `${JSON.stringify(m, null, 2)}\n`);
          } else if (kind === "changed-record") {
            const obj = z
              .looseObject({ subject: z.string() })
              .parse(JSON.parse(origRecText));
            obj.subject = "Edited by external tool";
            const edited = `${JSON.stringify(obj, null, 2)}\n`;
            expectedRecBytes = Buffer.from(edited, "utf8");
            await writeFile(recPath, edited, "utf8");
          } else if (kind === "changed-source-name") {
            const obj = z
              .looseObject({ source: z.looseObject({ file: z.string() }) })
              .parse(JSON.parse(origRecText));
            obj.source.file = sourceFileB;
            const edited = `${JSON.stringify(obj, null, 2)}\n`;
            expectedRecBytes = Buffer.from(edited, "utf8");
            await writeFile(recPath, edited, "utf8");
          } else {
            // broken-record (truncated JSON still naming sourceFileA)
            const cutIdx =
              origRecText.indexOf(sourceFileA) + sourceFileA.length;
            const truncated = origRecText.slice(0, cutIdx);
            expectedRecBytes = Buffer.from(truncated, "utf8");
            await writeFile(recPath, truncated, "utf8");
          }

          const activeStore =
            mode === "restart"
              ? await openSceneFolder(repository, gameFolder)
              : store;
          const reopened = await activeStore.open();

          const saved = await activeStore.saveAnimations({
            revision: reopened.revision,
            motion: usage === "in-use" ? initialMotion : undefined,
            pictures: usage === "in-use" ? [idA] : [],
            fitted: [],
            keepPictures: usage === "in-use" ? [idA] : [],
          });
          const label = `${mode}/${usage}/${kind}`;
          expect(saved.ok, label).toBe(true);

          // Every file made/changed by another program AND every file of the mismatched set must stay byte for byte!
          if (expectedExtraPath && expectedExtraBytes) {
            expect(await readFile(expectedExtraPath), label).toEqual(
              expectedExtraBytes,
            );
          }
          expect(await readFile(webpPath), label).toEqual(expectedWebpBytes);
          expect(await readFile(storedPath), label).toEqual(sheetA);
          expect(await readFile(recPath), label).toEqual(expectedRecBytes);
          expect(await readFile(sourcePath), label).toEqual(sourceA);
        }
      }
    }

    // Untouched folder: removing last user in the SAME session still deletes all 5 items!
    {
      const { repository, gameFolder } = await makePocketLinesRepo({
        withoutAnimation: true,
      });
      const store = await openSceneFolder(repository, gameFolder);
      const o0 = await store.open();
      const added = await store.addPictures({
        revision: o0.revision,
        pictures: [
          {
            subject: { kind: "scene" },
            png: sheetA,
            deliveryFormat: "webp",
            framesRecord: {
              kind: "turn",
              subject: "Coin A",
              art: { style: "Flat shapes." },
              seed: 1,
              count: 4,
              size: 64,
              sourcePng: sourceA,
              source: {
                frames: 1,
                columns: 1,
                frameWidth: 64,
                frameHeight: 64,
                maxVisibleSide: 64,
              },
            },
          },
        ],
      });
      expect(added.ok).toBe(true);
      if (!added.ok) return;
      const id = added.added[0]?.id ?? "";
      const sourceFile = added.framesRecords?.[id]?.source.file ?? "";
      const removed = await store.saveAnimations({
        revision: added.revision,
        motion: undefined,
        pictures: [],
        fitted: [],
        keepPictures: [],
      });
      expect(removed.ok).toBe(true);
      if (!removed.ok) return;
      expect(removed.pictureFiles[id]).toBeUndefined();
      expect(
        await exists(join(gameFolder, "assets", "images", `${id}.webp`)),
      ).toBe(false);
      expect(await exists(join(gameFolder, "scene", "art", `${id}.png`))).toBe(
        false,
      );
      expect(await exists(join(gameFolder, "scene", "art", `${id}.json`))).toBe(
        false,
      );
      expect(await exists(join(gameFolder, "scene", "art", sourceFile))).toBe(
        false,
      );
    }
  }, 30_000);

  it("11d review: collectKeepPictures keeps restorable pending savedRedoStack and activeGesture history, then releases them once ended", async () => {
    const sourcePng = await makePng(64, 64, {
      r: 220,
      g: 170,
      b: 30,
      alpha: 1,
    });
    const sheet8Png = await makePng(192, 192, {
      r: 220,
      g: 170,
      b: 30,
      alpha: 1,
    });
    const sheet7Png = await makePng(192, 192, {
      r: 200,
      g: 150,
      b: 40,
      alpha: 1,
    });
    const sheet9Png = await makePng(192, 192, {
      r: 180,
      g: 130,
      b: 50,
      alpha: 1,
    });

    const makeBuiltRecord = (count: number, sourceFile: string) => ({
      kind: "turn" as const,
      subject: "Coin",
      art: { style: "Flat shapes." },
      seed: 1,
      count,
      size: 64,
      source: {
        file: sourceFile,
        frames: 1,
        columns: 1,
        frameWidth: 64,
        frameHeight: 64,
        maxVisibleSide: 64,
      },
    });

    // Part 1: 8 -> 7 -> Undo -> 9 (addPictures in flight while returning to 8) -> Redo saves 7 -> new edit deletes 7.
    {
      const { repository, gameFolder } = await makePocketLinesRepo({
        withoutAnimation: true,
      });
      const realStore = await openSceneFolder(repository, gameFolder);
      const o0 = await realStore.open();
      const sheet8Id = makePictureId(
        { kind: "scene" },
        sha256Buffer(sheet8Png),
      );
      const sheet7Id = makePictureId(
        { kind: "scene" },
        sha256Buffer(sheet7Png),
      );
      const sheet9Id = makePictureId(
        { kind: "scene" },
        sha256Buffer(sheet9Png),
      );
      const seeded = await realStore.addPictures({
        revision: o0.revision,
        pictures: [
          {
            subject: { kind: "scene" },
            png: sheet8Png,
            deliveryFormat: "webp",
            framesRecord: {
              kind: "turn",
              subject: "Coin",
              art: { style: "Flat shapes." },
              seed: 1,
              count: 8,
              size: 64,
              sourcePng,
              source: {
                frames: 1,
                columns: 1,
                frameWidth: 64,
                frameHeight: 64,
                maxVisibleSide: 64,
              },
            },
          },
        ],
        motion: {
          schemaVersion: 1,
          rigs: [],
          clips: [makeFramesClip("coin", "Coin", sheet8Id, 8, 12)],
        },
      });
      expect(seeded.ok).toBe(true);
      if (!seeded.ok) return;
      const sourceFile = seeded.framesRecords?.[sheet8Id]?.source.file ?? "";

      // Gate addPictures for 9 AFTER the real server finishes executing it (with 9's keepPictures).
      let holdNextAdd = false;
      let releaseAdd: (() => void) | undefined;
      let notifyAddHeld: (() => void) | undefined;
      const waitAddHeld = () =>
        new Promise<void>((resolve) => {
          if (releaseAdd) {
            resolve();
            return;
          }
          notifyAddHeld = resolve;
        });

      const wrappedStore: typeof realStore = {
        ...realStore,
        addPictures: async (req) => {
          const res = await realStore.addPictures(req);
          if (holdNextAdd) {
            holdNextAdd = false;
            await new Promise<void>((resolve) => {
              releaseAdd = resolve;
              notifyAddHeld?.();
              notifyAddHeld = undefined;
            });
          }
          return res;
        },
      };

      const doc = await openDocument(wrappedStore, { autoSave: false });
      const r7 = await doc.requestFramesRebuild({
        clipId: "coin",
        count: 7,
        size: 64,
        makeSheet: () =>
          Promise.resolve({
            ok: true,
            sheetId: sheet7Id,
            png: sheet7Png,
            count: 7,
            columns: 3,
            effectiveSize: 64,
            framesRecord: makeBuiltRecord(7, sourceFile),
          }),
      });
      expect(r7.ok).toBe(true);
      expect(doc.undo()).toBe(true);
      expect((await doc.save()).status).toBe("saved");
      expect(doc.read().canRedo).toBe(true);

      // Start 9, wait until server finishes addPictures for 9, then return to 8 before releasing response.
      holdNextAdd = true;
      const p9 = doc.requestFramesRebuild({
        clipId: "coin",
        count: 9,
        size: 64,
        makeSheet: () =>
          Promise.resolve({
            ok: true,
            sheetId: sheet9Id,
            png: sheet9Png,
            count: 9,
            columns: 3,
            effectiveSize: 64,
            framesRecord: makeBuiltRecord(9, sourceFile),
          }),
      });
      await waitAddHeld();

      // Return to 8 while 9's save response is in flight -> restores savedRedoStack ([8 -> 7]).
      const backTo8 = await doc.requestFramesRebuild({
        clipId: "coin",
        count: 8,
        size: 64,
        makeSheet: () =>
          Promise.reject(new Error("Should not rebuild when returning to 8")),
      });
      expect(backTo8.ok).toBe(true);
      releaseAdd?.();
      await p9;

      // Redo must restore 7 and save cleanly because sheet 7 was kept!
      expect(doc.read().canRedo).toBe(true);
      expect(doc.redo()).toBe(true);
      const redoSave = await doc.save();
      expect(redoSave.status).toBe("saved");
      expect(
        (await realStore.readPicture(sheet7Id)).byteLength,
      ).toBeGreaterThan(0);

      // Undo back to 8, then make a new Speed edit that ends the old Redo -> sheet 7 goes away!
      expect(doc.undo()).toBe(true);
      expect((await doc.save()).status).toBe("saved");
      const speedRes = doc.run({
        kind: "update-frames-clip",
        clipId: "coin",
        fps: 24,
        length: framesLengthMs(8, 24),
      });
      expect(speedRes.ok).toBe(true);
      expect(doc.read().canRedo).toBe(false);
      expect((await doc.save()).status).toBe("saved");

      const imagesDir = join(gameFolder, "assets", "images");
      const artDir = join(gameFolder, "scene", "art");
      expect(await exists(join(imagesDir, `${sheet7Id}.webp`))).toBe(false);
      expect(await exists(join(artDir, `${sheet7Id}.png`))).toBe(false);
      expect(await exists(join(artDir, `${sheet7Id}.json`))).toBe(false);
      expect(await exists(join(imagesDir, `${sheet8Id}.webp`))).toBe(true);
      expect(await exists(join(artDir, sourceFile))).toBe(true);
    }
  }, 30_000);

  it("11d review (gesture): collectKeepPictures keeps activeGesture savedCurrent/savedUndoStack/savedRedoStack through a save during drag, then releases once ended", async () => {
    const sourcePng = await makePng(64, 64, {
      r: 220,
      g: 170,
      b: 30,
      alpha: 1,
    });
    const sheet8Png = await makePng(192, 192, {
      r: 220,
      g: 170,
      b: 30,
      alpha: 1,
    });
    const sheet7Png = await makePng(192, 192, {
      r: 200,
      g: 150,
      b: 40,
      alpha: 1,
    });
    const makeBuiltRecord = (count: number, sourceFile: string) => ({
      kind: "turn" as const,
      subject: "Coin",
      art: { style: "Flat shapes." },
      seed: 1,
      count,
      size: 64,
      source: {
        file: sourceFile,
        frames: 1,
        columns: 1,
        frameWidth: 64,
        frameHeight: 64,
        maxVisibleSide: 64,
      },
    });

    // Part 2: Gesture case — save finishing during an active gesture whose savedRedoStack holds sheet 7
    // (even after redoStack was cleared by a failed pending rebuild during the drag), followed by
    // cancelGesture() and Redo -> sheet 7 must survive and save cleanly, then go away once old Redo ends.
    {
      const { repository, gameFolder } = await makePocketLinesRepo({
        withoutAnimation: true,
      });
      const realStore = await openSceneFolder(repository, gameFolder);
      const o0 = await realStore.open();
      const sheet8Id = makePictureId(
        { kind: "scene" },
        sha256Buffer(sheet8Png),
      );
      const sheet7Id = makePictureId(
        { kind: "scene" },
        sha256Buffer(sheet7Png),
      );
      const seeded = await realStore.addPictures({
        revision: o0.revision,
        pictures: [
          {
            subject: { kind: "scene" },
            png: sheet8Png,
            deliveryFormat: "webp",
            framesRecord: {
              kind: "turn",
              subject: "Coin",
              art: { style: "Flat shapes." },
              seed: 1,
              count: 8,
              size: 64,
              sourcePng,
              source: {
                frames: 1,
                columns: 1,
                frameWidth: 64,
                frameHeight: 64,
                maxVisibleSide: 64,
              },
            },
          },
        ],
        motion: {
          schemaVersion: 1,
          rigs: [],
          clips: [makeFramesClip("coin", "Coin", sheet8Id, 8, 12)],
        },
      });
      expect(seeded.ok).toBe(true);
      if (!seeded.ok) return;
      const sourceFile = seeded.framesRecords?.[sheet8Id]?.source.file ?? "";

      const doc = await openDocument(realStore, { autoSave: false });
      const r7 = await doc.requestFramesRebuild({
        clipId: "coin",
        count: 7,
        size: 64,
        makeSheet: () =>
          Promise.resolve({
            ok: true,
            sheetId: sheet7Id,
            png: sheet7Png,
            count: 7,
            columns: 3,
            effectiveSize: 64,
            framesRecord: makeBuiltRecord(7, sourceFile),
          }),
      });
      expect(r7.ok).toBe(true);
      expect(doc.undo()).toBe(true);
      // Do NOT save Undo yet: start a drag so activeGesture captures savedRedoStack=[8->7],
      // then a failed rebuild clears live redoStack while activeGesture is still open,
      // and the queued Undo save runs & finishes during the drag!
      expect(doc.beginGesture("speed-drag")).toBe(true);
      doc.run(
        {
          kind: "update-frames-clip",
          clipId: "coin",
          fps: 20,
          length: framesLengthMs(8, 20),
        },
        { gesture: "speed-drag" },
      );
      const failed9 = await doc.requestFramesRebuild({
        clipId: "coin",
        count: 9,
        size: 64,
        makeSheet: () => Promise.resolve({ ok: false, message: "stopped" }),
      });
      expect(failed9.ok).toBe(false);
      // Live redoStack and pendingRebuilds are now empty, while activeGesture.savedRedoStack still holds [8->7].
      expect((await doc.save()).status).toBe("saved");

      // Cancel the drag -> restores savedRedoStack ([8->7]); Redo must still save cleanly!
      doc.cancelGesture("speed-drag");
      expect(doc.read().canRedo).toBe(true);
      expect(doc.redo()).toBe(true);
      const redoSave = await doc.save();
      expect(redoSave.status).toBe("saved");
      expect(
        (await realStore.readPicture(sheet7Id)).byteLength,
      ).toBeGreaterThan(0);

      // Undo back to 8 and commit a real drag edit that ends the old Redo -> sheet 7 goes away!
      expect(doc.undo()).toBe(true);
      expect((await doc.save()).status).toBe("saved");
      expect(doc.beginGesture("speed-drag")).toBe(true);
      doc.run(
        {
          kind: "update-frames-clip",
          clipId: "coin",
          fps: 24,
          length: framesLengthMs(8, 24),
        },
        { gesture: "speed-drag" },
      );
      doc.endGesture("speed-drag");
      expect((await doc.save()).status).toBe("saved");
      const imagesDir = join(gameFolder, "assets", "images");
      const artDir = join(gameFolder, "scene", "art");
      expect(await exists(join(imagesDir, `${sheet7Id}.webp`))).toBe(false);
      expect(await exists(join(artDir, `${sheet7Id}.png`))).toBe(false);
      expect(await exists(join(artDir, `${sheet7Id}.json`))).toBe(false);
    }
  }, 30_000);
});
