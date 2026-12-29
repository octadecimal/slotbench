import { createServer } from "node:http";
import { chmod, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { makePictureId, openDocument } from "@slotbench/animatica-document";
import type { Clip, MotionDocument } from "@slotbench/motion";
import { describe, expect, it, onTestFinished } from "vitest";
import { z } from "zod";
import { endpoint } from "./endpoint.ts";
import { sha256Buffer } from "./json-file.ts";
import { openSceneFolder, type FolderStoreOptions } from "./scene-folder.ts";
import {
  ask,
  makePng,
  makePocketLinesRepo,
  verifyFolderConsistency,
} from "./studio.test-support.ts";

function glowClip(id: string, name: string): Clip {
  return {
    kind: "effect",
    id,
    name,
    place: { kind: "screen" },
    length: 1000,
    recipe: { kind: "glow", color: 0xffcc44, opacity: 0.8, radius: 20 },
  };
}

function framesClip(id: string, name: string, sheet: string): Clip {
  return {
    kind: "frames",
    id,
    name,
    place: { kind: "screen" },
    length: 800,
    sheet,
    count: 4,
    columns: 2,
    fps: 10,
    repeat: false,
  };
}

async function startHttpFolderServer(
  repository: string,
  gameFolder: string,
  options?: FolderStoreOptions,
) {
  const store = await openSceneFolder(repository, gameFolder, options);
  const handle = endpoint(store, () => undefined);
  const server = createServer((req, res) => {
    handle(req, res, () => {
      res.writeHead(404).end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  onTestFinished(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  );
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Server did not bind.");
  }
  return { port: addr.port, store };
}

const manifestJsonSchema = z.looseObject({
  images: z.record(
    z.string(),
    z.strictObject({
      levels: z.array(z.strictObject({ file: z.string() })),
    }),
  ),
});

describe("review findings tests", () => {
  it("Finding 1a: two real HTTP servers — paused after motion write — second server refuses cleanly and first commits intact", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    let releaseA: (() => void) | undefined;
    let pausedA: (() => void) | undefined;
    const waitPausedA = new Promise<void>((r) => {
      pausedA = r;
    });

    const serverA = await startHttpFolderServer(repository, gameFolder, {
      afterStep: async (step) => {
        if (step === "write-motion") {
          pausedA?.();
          await new Promise<void>((r) => {
            releaseA = r;
          });
        }
      },
    });
    const serverB = await startHttpFolderServer(repository, gameFolder, {
      lockWaitMs: 120,
    });

    const openA = z
      .looseObject({ revision: z.string() })
      .parse(JSON.parse((await ask(serverA.port)).body));
    const openB = z
      .looseObject({ revision: z.string() })
      .parse(JSON.parse((await ask(serverB.port)).body));

    const saveA = ask(serverA.port, {
      method: "PUT",
      body: JSON.stringify({
        revision: openA.revision,
        motion: { schemaVersion: 1, rigs: [], clips: [glowClip("c1", "A")] },
        pictures: [],
        fitted: [],
      }),
    });
    await waitPausedA;

    // Server B tries an unchanged save while Server A holds the lock -> refused cleanly within bounded wait!
    const startedB = Date.now();
    const resB = await ask(serverB.port, {
      method: "PUT",
      body: JSON.stringify({
        revision: openB.revision,
        pictures: [],
        fitted: [],
      }),
    });
    expect(Date.now() - startedB).toBeLessThan(2000);
    expect(resB.status).toBe(422);

    releaseA?.();
    const resA = await saveA;
    expect(resA.status).toBe(200);

    const reopened = await verifyFolderConsistency(repository, gameFolder);
    expect(reopened.motion?.clips[0]?.id).toBe("c1");
  });

  it("Finding 1b: two real HTTP servers — paused after staging a picture — second server cannot delete staged picture", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const png64 = await makePng(64, 64, { r: 20, g: 160, b: 220 });
    let releaseA: (() => void) | undefined;
    let pausedA: (() => void) | undefined;
    const waitPausedA = new Promise<void>((r) => {
      pausedA = r;
    });

    const serverA = await startHttpFolderServer(repository, gameFolder, {
      afterStep: async (step) => {
        if (step === "write-delivery-picture") {
          pausedA?.();
          await new Promise<void>((r) => {
            releaseA = r;
          });
        }
      },
    });
    const serverB = await startHttpFolderServer(repository, gameFolder, {
      lockWaitMs: 120,
    });

    const openA = z
      .looseObject({ revision: z.string() })
      .parse(JSON.parse((await ask(serverA.port)).body));
    const openB = z
      .looseObject({ revision: z.string() })
      .parse(JSON.parse((await ask(serverB.port)).body));

    const addA = ask(serverA.port, {
      method: "POST",
      path: "/scene-store/pictures",
      headers: {
        "content-type": "image/png",
        "x-animatica-revision": openA.revision,
        "x-animatica-subject-kind": "scene",
      },
      body: png64,
    });
    await waitPausedA;

    // Server B tries saving while Server A has staged the picture -> refused cleanly!
    const resB = await ask(serverB.port, {
      method: "PUT",
      body: JSON.stringify({
        revision: openB.revision,
        pictures: [],
        fitted: [],
      }),
    });
    expect(resB.status).toBe(422);

    releaseA?.();
    const resA = await addA;
    expect(resA.status).toBe(200);

    const reopened = await verifyFolderConsistency(repository, gameFolder);
    expect(reopened.scene.animation?.pictures.length).toBe(1);
  });

  it("Finding 2: external manifest edit is caught before Step 3, directly before Step 5 swap, and before Step 6 cleanup", async () => {
    const png64 = await makePng(64, 64, { r: 20, g: 120, b: 220 });

    // Moment 1: external manifest change right before Step 3 (write-manifest-add).
    {
      const { repository, gameFolder } = await makePocketLinesRepo();
      const manifestPath = join(gameFolder, "assets", "manifest.json");
      const store = await openSceneFolder(repository, gameFolder, {
        beforeManifestAdd: async () => {
          const parsed = manifestJsonSchema.parse(
            JSON.parse(await readFile(manifestPath, "utf8")),
          );
          parsed.images["external-before-add"] = {
            levels: [{ file: "images/cherry.png" }],
          };
          await writeFile(manifestPath, `${JSON.stringify(parsed, null, 2)}\n`);
        },
      });
      const opened = await store.open();
      const res = await store.addPictures({
        revision: opened.revision,
        pictures: [{ subject: { kind: "scene" }, png: png64 }],
      });
      expect(res).toMatchObject({ ok: false, why: "changed-on-disk" });
      const manifestAfter = manifestJsonSchema.parse(
        JSON.parse(await readFile(manifestPath, "utf8")),
      );
      expect(manifestAfter.images["external-before-add"]).toBeDefined();
      await verifyFolderConsistency(repository, gameFolder);
    }

    // Moment 2: external manifest change after Step 3 and directly before Step 5 (swap-scene).
    {
      const { repository, gameFolder } = await makePocketLinesRepo();
      const manifestPath = join(gameFolder, "assets", "manifest.json");
      const originalManifest = await readFile(manifestPath, "utf8");
      const store = await openSceneFolder(repository, gameFolder, {
        beforeSwap: async () => {
          await writeFile(manifestPath, originalManifest, "utf8");
        },
      });
      const opened = await store.open();
      const res = await store.addPictures({
        revision: opened.revision,
        pictures: [{ subject: { kind: "scene" }, png: png64 }],
      });
      expect(res).toMatchObject({ ok: false, why: "changed-on-disk" });
      const verified = await verifyFolderConsistency(repository, gameFolder);
      expect(verified.scene.animation).toBeUndefined();
    }

    // Moment 3: external manifest change after Step 5 and directly before Step 6 (write-manifest-cleanup).
    {
      const { repository, gameFolder } = await makePocketLinesRepo();
      const manifestPath = join(gameFolder, "assets", "manifest.json");
      const png1 = await makePng(320, 320, { r: 220, g: 50, b: 60 });
      const png2 = await makePng(320, 320, { r: 40, g: 210, b: 80 });
      let triggerExternalCleanupEdit = false;

      const store = await openSceneFolder(repository, gameFolder, {
        beforeManifestCleanup: async () => {
          if (!triggerExternalCleanupEdit) return;
          const parsed = manifestJsonSchema.parse(
            JSON.parse(await readFile(manifestPath, "utf8")),
          );
          parsed.images["external-during-cleanup"] = {
            levels: [{ file: "images/cherry.png" }],
          };
          await writeFile(manifestPath, `${JSON.stringify(parsed, null, 2)}\n`);
        },
      });
      const r1 = await store.replacePicture({
        revision: (await store.open()).revision,
        target: { kind: "symbol", id: "cherry" },
        expectedPictureId: "cherry-1",
        png: png1,
      });
      if (!r1.ok) throw new Error(r1.message);

      triggerExternalCleanupEdit = true;
      const r2 = await store.replacePicture({
        revision: r1.revision,
        target: { kind: "symbol", id: "cherry" },
        expectedPictureId: r1.pictureId,
        png: png2,
      });
      expect(r2.ok).toBe(true);
      // External manifest edit MUST NOT have been overwritten by cleanup!
      const manifestAfter = manifestJsonSchema.parse(
        JSON.parse(await readFile(manifestPath, "utf8")),
      );
      expect(manifestAfter.images["external-during-cleanup"]).toBeDefined();
      await verifyFolderConsistency(repository, gameFolder);
    }
  });

  it("Finding 3: preserves pre-existing files, reuses identical bytes without claiming ownership, and lengthens checksum on byte collision", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const preMotion = join(gameFolder, "scene", "motion-deadbeef.json");
    await writeFile(preMotion, '{"pre":true}\n', "utf8");

    const preArt = join(
      gameFolder,
      "scene",
      "art",
      "animatica-pre-12345678.png",
    );
    const preDelivery = join(
      gameFolder,
      "assets",
      "images",
      "animatica-pre-12345678.png",
    );
    const pngA = await makePng(32, 32, { r: 10, g: 20, b: 30 });
    await writeFile(preArt, pngA);
    await writeFile(preDelivery, pngA);

    // Another manifest ID references that delivery file.
    const manifestPath = join(gameFolder, "assets", "manifest.json");
    const manifest = manifestJsonSchema.parse(
      JSON.parse(await readFile(manifestPath, "utf8")),
    );
    manifest.images["external-alias"] = {
      levels: [{ file: "images/animatica-pre-12345678.png" }],
    };
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

    const store = await openSceneFolder(repository, gameFolder);
    const opened = await store.open();
    const saved = await store.saveAnimations({
      revision: opened.revision,
      motion: opened.motion,
      pictures: [],
      fitted: [],
    });
    expect(saved.ok).toBe(true);

    // None of the pre-existing files may be deleted!
    expect(await readdir(join(gameFolder, "scene"))).toContain(
      "motion-deadbeef.json",
    );
    expect(await readdir(join(gameFolder, "scene", "art"))).toContain(
      "animatica-pre-12345678.png",
    );
    expect(await readdir(join(gameFolder, "assets", "images"))).toContain(
      "animatica-pre-12345678.png",
    );

    // Existing delivery PNG at the exact default name with DIFFERENT bytes must not be overwritten!
    const pngB = await makePng(64, 64, { r: 200, g: 100, b: 50 });
    const defaultId = makePictureId({ kind: "scene" }, sha256Buffer(pngB));
    const collidingDelivery = join(
      gameFolder,
      "assets",
      "images",
      `${defaultId}.png`,
    );
    const foreignBytes = await makePng(16, 16, { r: 1, g: 2, b: 3 });
    await writeFile(collidingDelivery, foreignBytes);

    const added = await store.addPictures({
      revision: (await store.open()).revision,
      pictures: [{ subject: { kind: "scene" }, png: pngB }],
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(await readFile(collidingDelivery)).toEqual(foreignBytes);
    const addedId = added.added[0]?.id ?? "";
    expect(addedId).not.toBe(defaultId);
    expect(addedId.startsWith(defaultId)).toBe(true);

    // Existing motion file at default 8-char name with DIFFERENT bytes must not be overwritten!
    const motionDoc: MotionDocument = {
      schemaVersion: 1,
      rigs: [],
      clips: [glowClip("m1", "Motion Collision")],
    };
    const motionSha = sha256Buffer(
      Buffer.from(JSON.stringify(motionDoc), "utf8"),
    );
    const collidingMotionPath = join(
      gameFolder,
      "scene",
      `motion-${motionSha.slice(0, 8)}.json`,
    );
    const foreignMotion = '{"foreign":true}\n';
    await writeFile(collidingMotionPath, foreignMotion, "utf8");

    const savedMotion = await store.saveAnimations({
      revision: (await store.open()).revision,
      motion: motionDoc,
      pictures: added.scene.animation?.pictures ?? [],
      fitted: [],
    });
    expect(savedMotion.ok).toBe(true);
    expect(await readFile(collidingMotionPath, "utf8")).toBe(foreignMotion);
    expect(await readdir(join(gameFolder, "scene"))).toContain(
      `motion-${motionSha.slice(0, 12)}.json`,
    );

    // Fresh store reopens the longer-named motion file cleanly!
    const verified = await verifyFolderConsistency(repository, gameFolder);
    expect(verified.motion?.clips[0]?.id).toBe("m1");
  });

  it("Finding 5: a picture save refused due to read-only scene can be retried after making writable without reloading", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const scenePath = join(gameFolder, "scene", "scene.json");
    const store = await openSceneFolder(repository, gameFolder);
    const opened = await store.open();
    const png = await makePng(64, 64, { r: 90, g: 180, b: 240 });

    await chmod(scenePath, 0o444);
    try {
      const failed = await store.addPictures({
        revision: opened.revision,
        pictures: [{ subject: { kind: "scene" }, png }],
      });
      expect(failed.ok).toBe(false);
    } finally {
      await chmod(scenePath, 0o666);
    }

    // Retry with the exact same revision (no reload!) must succeed!
    const retried = await store.addPictures({
      revision: opened.revision,
      pictures: [{ subject: { kind: "scene" }, png }],
    });
    expect(retried.ok).toBe(true);
    await verifyFolderConsistency(repository, gameFolder);
  });

  it("Finding 6: formatted CRLF motion untouched on no-op save; missing/wrong-checksum/corrupt motion opens and refuses saveAnimations", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const store1 = await openSceneFolder(repository, gameFolder);
    const m: MotionDocument = {
      schemaVersion: 1,
      rigs: [],
      clips: [glowClip("g1", "Glow")],
    };
    const s1 = await store1.saveAnimations({
      revision: (await store1.open()).revision,
      motion: m,
      pictures: [],
      fitted: [],
    });
    if (!s1.ok || !s1.scene.animation) throw new Error("setup failed");
    const motionFile = join(
      gameFolder,
      "scene",
      `motion-${s1.scene.animation.motion.slice(0, 8)}.json`,
    );
    const formattedCrlf = `${JSON.stringify(m, null, 2).replace(/\n/g, "\r\n")}\r\n`;
    await writeFile(motionFile, formattedCrlf, "utf8");
    const beforeMotionBytes = await readFile(motionFile);

    const openFormatted = await store1.open();
    const noop = await store1.saveAnimations({
      revision: openFormatted.revision,
      motion: openFormatted.motion,
      pictures: openFormatted.scene.animation?.pictures ?? [],
      fitted: openFormatted.scene.animation?.fitted ?? [],
    });
    expect(noop.ok).toBe(true);
    expect(await readFile(motionFile)).toEqual(beforeMotionBytes);

    // 6b: Wrong checksum -> opens, reports wrong-checksum, refuses saveAnimations!
    const wrongMotion: MotionDocument = {
      schemaVersion: 1,
      rigs: [],
      clips: [glowClip("g1", "Tampered")],
    };
    await writeFile(motionFile, JSON.stringify(wrongMotion), "utf8");
    const docWrong = await openDocument(store1);
    expect(docWrong.read().problems.map((p) => p.code)).toContain(
      "wrong-checksum",
    );
    const saveWrong = await docWrong.save();
    expect(saveWrong).toMatchObject({ status: "not-saved", why: "refused" });

    // 6c: Missing motion file -> opens, reports missing-document, refuses saveAnimations without removing scene.animation!
    await rm(motionFile);
    const docMissing = await openDocument(store1);
    expect(docMissing.read().problems.map((p) => p.code)).toContain(
      "missing-document",
    );
    const saveMissing = await docMissing.save();
    expect(saveMissing).toMatchObject({ status: "not-saved", why: "refused" });
    expect((await store1.open()).scene.animation).toBeDefined();

    // 6d: Unreadable / corrupt JSON motion file -> opens cleanly, names problem, refuses saveAnimations!
    await writeFile(motionFile, "{not json", "utf8");
    const docCorrupt = await openDocument(store1);
    expect(docCorrupt.read().problems.map((p) => p.code)).toContain(
      "unreadable-motion",
    );
    const saveCorrupt = await docCorrupt.save();
    expect(saveCorrupt).toMatchObject({ status: "not-saved", why: "refused" });
  });

  it("Finding 7: server refuses saving missing delivery picture and nonexistent frames sheet", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const store = await openSceneFolder(repository, gameFolder);
    const opened = await store.open();

    // Frames clip referencing nonexistent sheet must be refused!
    const badFrames = await store.saveAnimations({
      revision: opened.revision,
      motion: {
        schemaVersion: 1,
        rigs: [],
        clips: [framesClip("f1", "Burst", "does-not-exist")],
      },
      pictures: [],
      fitted: [],
    });
    expect(badFrames).toMatchObject({ ok: false, why: "refused" });

    // Add a picture, then delete its delivery PNG on disk -> open reports missing-picture & not-known size, save refuses!
    const png = await makePng(64, 64, { r: 100, g: 50, b: 200 });
    const added = await store.addPictures({
      revision: opened.revision,
      pictures: [{ subject: { kind: "scene" }, png }],
    });
    if (!added.ok) throw new Error("add failed");
    const firstAdded = added.added[0];
    if (!firstAdded) throw new Error("expected added picture");
    await rm(join(gameFolder, "assets", "images", `${firstAdded.id}.png`));

    const doc = await openDocument(store);
    expect(doc.read().sizes.animationPictureBytes).toBe("not-known");
    expect(doc.read().sizes.totalBytes).toBe("not-known");
    expect(doc.read().problems.some((p) => p.code === "missing-picture")).toBe(
      true,
    );
    const saveWithMissing = await store.saveAnimations({
      revision: doc.read().revision,
      motion: doc.read().motion,
      pictures: doc.read().scene.animation?.pictures ?? [],
      fitted: doc.read().scene.animation?.fitted ?? [],
    });
    expect(saveWithMissing).toMatchObject({ ok: false, why: "refused" });
  });
});
