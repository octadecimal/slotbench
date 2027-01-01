import {
  cp,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  isAnimaticaPictureId,
  openDocument,
} from "@slotbench/animatica-document";
import type { Clip, MotionDocument } from "@slotbench/motion";
import { BuiltScene } from "@slotbench/scene";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { openSceneFolder } from "./scene-folder.ts";
import {
  makePng,
  makePocketLinesRepo,
  temporaryFolder,
  verifyFolderConsistency,
} from "./studio.test-support.ts";

function effectClip(id: string, name: string, pictureId?: string): Clip {
  return {
    kind: "effect",
    id,
    name,
    place: { kind: "screen" },
    length: 1200,
    recipe: {
      kind: "particles",
      emission: { kind: "burst", count: 10 },
      life: [300, 700],
      speed: [40, 120],
      angle: [-1, 1],
      drag: 0.1,
      gravity: 100,
      spin: [-1, 1],
      size: [[0, 20]],
      opacity: [
        [0, 1],
        [1, 0],
      ],
      color: [[0, 0xffd700]],
      sprite:
        pictureId !== undefined
          ? { kind: "picture", pictureId }
          : { kind: "shape", shape: "star" },
    },
  };
}

async function snapshotAllFiles(folder: string): Promise<Map<string, Buffer>> {
  const result = new Map<string, Buffer>();
  const walk = async (dir: string, prefix: string) => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, rel);
      } else if (entry.isFile()) {
        result.set(rel, await readFile(full));
      }
    }
  };
  await walk(folder, "");
  return result;
}

describe("scene-folder store", () => {
  it.each([
    ["LF", "\n"],
    ["CRLF", "\r\n"],
  ] as const)(
    "opening and saving Pocket Lines without a change leaves every byte untouched (%s)",
    async (_label, lineEnding) => {
      const { repository, gameFolder } = await makePocketLinesRepo({
        lineEnding,
      });
      const before = await snapshotAllFiles(gameFolder);
      const store = await openSceneFolder(repository, gameFolder);
      const opened = await store.open();

      const saved = await store.saveAnimations({
        revision: opened.revision,
        motion: opened.motion,
        pictures: opened.scene.animation?.pictures ?? [],
        fitted: opened.scene.animation?.fitted ?? [],
      });
      expect(saved).toMatchObject({ ok: true, revision: opened.revision });

      const after = await snapshotAllFiles(gameFolder);
      expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
      for (const [rel, bytes] of before) {
        expect(after.get(rel), rel).toEqual(bytes);
      }
    },
  );

  it("keeps portrait rowScale when saved animations rewrite the scene", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const scenePath = join(gameFolder, "scene", "scene.json");
    const scene = BuiltScene.parse(
      JSON.parse(await readFile(scenePath, "utf8")),
    );
    const portrait = scene.layouts.portrait;
    if (!portrait) {
      throw new Error("The rowScale save test requires a portrait layout");
    }
    portrait.rowScale = 1.25;
    await writeFile(scenePath, JSON.stringify(scene));

    const store = await openSceneFolder(repository, gameFolder);
    const opened = await store.open();
    expect(opened.scene.layouts.portrait?.rowScale).toBe(1.25);
    const saved = await store.saveAnimations({
      revision: opened.revision,
      motion: {
        schemaVersion: 1,
        rigs: [],
        clips: [effectClip("star", "Star")],
      },
      pictures: [],
      fitted: [],
    });
    expect(saved.ok).toBe(true);
    const persisted = BuiltScene.parse(
      JSON.parse(await readFile(scenePath, "utf8")),
    );
    expect(persisted.layouts.portrait).toEqual(scene.layouts.portrait);
    expect(persisted.animation?.motion).not.toBe(scene.animation?.motion);
  });

  it("saves motion documents under content-addressed names, cleans up old ones, and preserves revisionId and game.json", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const gameBefore = await readFile(join(gameFolder, "game.json"));
    const store = await openSceneFolder(repository, gameFolder);
    const opened = await store.open();
    const originalRevId = opened.scene.revisionId;

    const motion1: MotionDocument = {
      schemaVersion: 1,
      rigs: [],
      clips: [effectClip("sparkle", "Sparkle")],
    };
    const save1 = await store.saveAnimations({
      revision: opened.revision,
      motion: motion1,
      pictures: [],
      fitted: [],
    });
    expect(save1.ok).toBe(true);
    if (!save1.ok) return;
    expect(save1.scene.revisionId).toBe(originalRevId);
    expect(await readFile(join(gameFolder, "game.json"))).toEqual(gameBefore);

    const anim1 = save1.scene.animation;
    expect(anim1).toBeDefined();
    if (!anim1) return;
    const motionFile1 = `motion-${anim1.motion.slice(0, 8)}.json`;
    expect(await readdir(join(gameFolder, "scene"))).toContain(motionFile1);

    const motion2: MotionDocument = {
      schemaVersion: 1,
      rigs: [],
      clips: [effectClip("sparkle", "Bright sparkle")],
    };
    const save2 = await store.saveAnimations({
      revision: save1.revision,
      motion: motion2,
      pictures: [],
      fitted: [],
    });
    expect(save2.ok).toBe(true);
    if (!save2.ok) return;

    const anim2 = save2.scene.animation;
    expect(anim2).toBeDefined();
    if (!anim2) return;
    const motionFile2 = `motion-${anim2.motion.slice(0, 8)}.json`;
    expect(motionFile2).not.toBe(motionFile1);
    const sceneEntries = await readdir(join(gameFolder, "scene"));
    expect(sceneEntries).toContain(motionFile2);
    expect(sceneEntries).not.toContain(motionFile1);

    await verifyFolderConsistency(repository, gameFolder);
  });

  it("adds valid PNG pictures, validates non-PNG/size limits, and never lets external input choose filenames", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const store = await openSceneFolder(repository, gameFolder);
    const opened = await store.open();

    // Non-PNG bytes are refused and change nothing.
    const notPng = await store.addPictures({
      revision: opened.revision,
      pictures: [
        {
          subject: { kind: "scene" },
          png: Buffer.from("not a png at all"),
        },
      ],
    });
    expect(notPng).toMatchObject({ ok: false, why: "refused" });

    // JPEG bytes are refused (must be real PNG).
    const jpeg = await sharp({
      create: {
        width: 32,
        height: 32,
        channels: 3,
        background: { r: 255, g: 0, b: 0 },
      },
    })
      .jpeg()
      .toBuffer();
    const wrongFormat = await store.addPictures({
      revision: opened.revision,
      pictures: [{ subject: { kind: "scene" }, png: jpeg }],
    });
    expect(wrongFormat).toMatchObject({ ok: false, why: "refused" });

    // Wrong expected dimensions are refused.
    const png64 = await makePng(64, 64);
    const wrongDim = await store.addPictures({
      revision: opened.revision,
      pictures: [
        {
          subject: { kind: "element", id: "spin-face" },
          png: png64,
          expectedSize: { width: 160, height: 160 },
        },
      ],
    });
    expect(wrongDim).toMatchObject({ ok: false, why: "refused" });

    // Valid PNG succeeds; stored original matches incoming bytes and delivery is lossless PNG.
    const added = await store.addPictures({
      revision: opened.revision,
      pictures: [
        {
          subject: { kind: "symbol", id: "cherry" },
          png: png64,
          expectedSize: { width: 64, height: 64 },
        },
      ],
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    const pic = added.added[0];
    expect(pic).toBeDefined();
    if (!pic) return;
    expect(isAnimaticaPictureId(pic.id)).toBe(true);
    expect(pic.id).toMatch(/^animatica-cherry-[0-9a-f]{8}$/);

    const stored = await readFile(
      join(gameFolder, "scene", "art", `${pic.id}.png`),
    );
    expect(stored).toEqual(png64);
    const delivery = await readFile(
      join(gameFolder, "assets", "images", `${pic.id}.png`),
    );
    const meta = await sharp(delivery).metadata();
    expect(meta.format).toBe("png");
    expect(meta.width).toBe(64);
    expect(meta.height).toBe(64);

    await verifyFolderConsistency(repository, gameFolder);
  });

  it("replaces a symbol or prop picture, refuses wrong expected picture/size/layer, and restores bytes on undo", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const store = await openSceneFolder(repository, gameFolder);
    const opened = await store.open();

    // Refuses layer (background).
    const bgPng = await makePng(1600, 900);
    const layerRefused = await store.replacePicture({
      revision: opened.revision,
      target: { kind: "element", id: "table" },
      expectedPictureId: "table-1",
      png: bgPng,
    });
    expect(layerRefused).toMatchObject({ ok: false, why: "refused" });

    // Refuses wrong expectedPictureId.
    const cherryPng1 = await makePng(320, 320, { r: 240, g: 20, b: 40 });
    const wrongExpected = await store.replacePicture({
      revision: opened.revision,
      target: { kind: "symbol", id: "cherry" },
      expectedPictureId: "cherry-999",
      png: cherryPng1,
    });
    expect(wrongExpected).toMatchObject({ ok: false, why: "picture-changed" });

    // Refuses wrong dimensions for cherry (expects 320x320).
    const wrongSizePng = await makePng(100, 100);
    const wrongSize = await store.replacePicture({
      revision: opened.revision,
      target: { kind: "symbol", id: "cherry" },
      expectedPictureId: "cherry-1",
      png: wrongSizePng,
    });
    expect(wrongSize).toMatchObject({ ok: false, why: "refused" });

    // Drive replace -> replace -> undo -> undo through openDocument!
    const doc = await openDocument(store);
    const r1 = await doc.replacePicture({
      target: { kind: "symbol", id: "cherry" },
      png: cherryPng1,
    });
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    const id1 = r1.pictureId;
    expect(id1).toMatch(/^animatica-cherry-[0-9a-f]{8}$/);

    const cherryPng2 = await makePng(320, 320, { r: 20, g: 200, b: 60 });
    const r2 = await doc.replacePicture({
      target: { kind: "symbol", id: "cherry" },
      png: cherryPng2,
    });
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    const id2 = r2.pictureId;
    expect(id2).not.toBe(id1);

    // Undo brings back id1 and its exact bytes!
    expect(doc.undo()).toBe(true);
    expect(await doc.save()).toEqual({ status: "saved" });
    expect(
      doc.read().scene.symbols?.find((s) => s.id === "cherry")?.variantId,
    ).toBe(id1);
    expect(await store.readPicture(id1)).toEqual(new Uint8Array(cherryPng1));
    // While document is open, id2 stays on disk because redo can bring it back!
    expect(await readdir(join(gameFolder, "scene", "art"))).toContain(
      `${id2}.png`,
    );

    // Undo again brings back original cherry-1!
    expect(doc.undo()).toBe(true);
    expect(await doc.save()).toEqual({ status: "saved" });
    expect(
      doc.read().scene.symbols?.find((s) => s.id === "cherry")?.variantId,
    ).toBe("cherry-1");
    // Original cherry.svg and cherry.png were never touched or deleted.
    expect(await readdir(join(gameFolder, "scene", "art"))).toContain(
      "cherry.svg",
    );
    expect(await readdir(join(gameFolder, "assets", "images"))).toContain(
      "cherry.png",
    );

    // A second page opening and saving must NOT delete the first page's Redo pictures (Fault 2).
    const secondPage = await openDocument(store);
    expect(await secondPage.save()).toEqual({ status: "saved" });
    expect(await readdir(join(gameFolder, "scene", "art"))).toContain(
      `${id1}.png`,
    );

    // Reloading the first page clears its own Undo/Redo holds; its next save cleans up unused id1 & id2!
    expect(await doc.reload()).toEqual({ status: "saved" });
    expect(await doc.save()).toEqual({ status: "saved" });
    const artAfterClose = await readdir(join(gameFolder, "scene", "art"));
    const imagesAfterClose = await readdir(
      join(gameFolder, "assets", "images"),
    );
    expect(artAfterClose).not.toContain(`${id1}.png`);
    expect(artAfterClose).not.toContain(`${id2}.png`);
    expect(imagesAfterClose).not.toContain(`${id1}.png`);
    expect(imagesAfterClose).not.toContain(`${id2}.png`);
    // Pre-existing files remain untouched!
    expect(artAfterClose).toContain("cherry.svg");
    expect(imagesAfterClose).toContain("cherry.png");

    await verifyFolderConsistency(repository, gameFolder);
  });

  it("keeps shared variant arrow-1 when replacing only bet-minus-face", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const store = await openSceneFolder(repository, gameFolder);
    const opened = await store.open();
    const arrowVariant = opened.scene.variants.find((v) => v.id === "arrow-1");
    expect(arrowVariant).toBeDefined();
    if (!arrowVariant) return;

    const arrowPng = await makePng(
      arrowVariant.crop.output.width,
      arrowVariant.crop.output.height,
      { r: 50, g: 120, b: 250 },
    );
    const replaced = await store.replacePicture({
      revision: opened.revision,
      target: { kind: "element", id: "bet-minus-face" },
      expectedPictureId: "arrow-1",
      png: arrowPng,
    });
    expect(replaced.ok).toBe(true);
    if (!replaced.ok) return;
    expect(replaced.scene.variants.some((v) => v.id === "arrow-1")).toBe(true);
    await verifyFolderConsistency(repository, gameFolder);
  });

  it("refuses files outside the repository or reached through symlinks", async () => {
    const { repository } = await makePocketLinesRepo();
    const outside = await makePocketLinesRepo();
    await expect(
      openSceneFolder(repository, outside.gameFolder),
    ).rejects.toThrow("outside the repository");

    const linked = join(repository, "linked-game");
    await symlink(outside.gameFolder, linked, "junction");
    await expect(openSceneFolder(repository, linked)).rejects.toThrow(
      "outside the repository",
    );

    // Symlink inside the game folder pointing outside (assets/images replaced by junction).
    const { repository: r2, gameFolder: g2 } = await makePocketLinesRepo();
    const externalImages = await temporaryFolder();
    await mkdir(externalImages, { recursive: true });
    await rename(
      join(g2, "assets", "images"),
      join(g2, "assets", "images-old"),
    );
    await symlink(externalImages, join(g2, "assets", "images"), "junction");
    await expect(openSceneFolder(r2, g2)).rejects.toThrow("has moved");
  });

  it.each([
    ["a needless decimal zero", '"scaleX": 1,', '"scaleX": 1.0,'],
    ["a needless plus in exponent", '"scaleX": 1,', '"scaleX": 1e+21,'],
    [
      "a needless escape",
      '"projectId": "pocket-lines"',
      '"projectId": "\\u0070ocket-lines"',
    ],
    [
      "a duplicate key",
      '"revisionId": "2",',
      '"revisionId": "1", "revisionId": "2",',
    ],
  ])("refuses scene.json with %s", async (_label, find, replaceWith) => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const scenePath = join(gameFolder, "scene", "scene.json");
    const raw = await readFile(scenePath, "utf8");
    expect(raw).toContain(find);
    await writeFile(scenePath, raw.replace(find, replaceWith), "utf8");
    await expect(openSceneFolder(repository, gameFolder)).rejects.toThrow(
      "save would change",
    );
  });

  it("refuses invalid UTF-8 and BOM in scene.json", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const scenePath = join(gameFolder, "scene", "scene.json");
    const raw = await readFile(scenePath);
    await writeFile(scenePath, Buffer.concat([Buffer.from("\uFEFF"), raw]));
    await expect(openSceneFolder(repository, gameFolder)).rejects.toThrow(
      "broken",
    );

    await writeFile(scenePath, Buffer.concat([raw, Buffer.from([0xff])]));
    await expect(openSceneFolder(repository, gameFolder)).rejects.toThrow(
      "not valid UTF-8",
    );
  });

  it("serializes two concurrent saves so one succeeds and the second gets changed-on-disk", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const store = await openSceneFolder(repository, gameFolder);
    const opened = await store.open();

    const [first, second] = await Promise.all([
      store.saveAnimations({
        revision: opened.revision,
        motion: {
          schemaVersion: 1,
          rigs: [],
          clips: [effectClip("one", "One")],
        },
        pictures: [],
        fitted: [],
      }),
      store.saveAnimations({
        revision: opened.revision,
        motion: {
          schemaVersion: 1,
          rigs: [],
          clips: [effectClip("two", "Two")],
        },
        pictures: [],
        fitted: [],
      }),
    ]);

    expect(first.ok).toBe(true);
    expect(second).toMatchObject({ ok: false, why: "changed-on-disk" });
    const reopened = await store.open();
    expect(reopened.motion?.clips[0]?.id).toBe("one");
  });

  it("reads client-size.json when valid and returns undefined when missing or invalid", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const validPath = join(repository, "valid-client-size.json");
    await writeFile(
      validPath,
      JSON.stringify({
        commit: "abc",
        base: { raw: 700_000, gzip: 220_000 },
        motionPlayer: { raw: 60_000, gzip: 21_500 },
      }),
    );
    const validStore = await openSceneFolder(repository, gameFolder, {
      clientSizeFile: validPath,
    });
    expect((await validStore.open()).clientSize).toEqual({
      baseBytes: 220_000,
      motionPlayerBytes: 21_500,
    });

    const missingStore = await openSceneFolder(repository, gameFolder, {
      clientSizeFile: join(repository, "does-not-exist.json"),
    });
    expect((await missingStore.open()).clientSize).toBeUndefined();

    const brokenJsonPath = join(repository, "broken-client-size.json");
    await writeFile(brokenJsonPath, "{not valid json");
    const brokenStore = await openSceneFolder(repository, gameFolder, {
      clientSizeFile: brokenJsonPath,
    });
    expect((await brokenStore.open()).clientSize).toBeUndefined();

    const wrongSchemaPath = join(repository, "wrong-schema-client-size.json");
    await writeFile(
      wrongSchemaPath,
      JSON.stringify({ base: { gzip: -5 }, motionPlayer: {} }),
    );
    const wrongSchemaStore = await openSceneFolder(repository, gameFolder, {
      clientSizeFile: wrongSchemaPath,
    });
    expect((await wrongSchemaStore.open()).clientSize).toBeUndefined();
  });

  it("keeps a rig's closed-eyes named picture file and manifest entry across save, clip removal, undo/redo, and reports missing files", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const store = await openSceneFolder(repository, gameFolder);
    const doc = await openDocument(store);
    const closedPng = await makePng(64, 64, {
      r: 220,
      g: 120,
      b: 40,
      alpha: 1,
    });

    // Add a closed-eyes PNG owned by Animatica.
    const added = await doc.addPictures([
      { subject: { kind: "element", id: "spin" }, png: closedPng },
    ]);
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    const closedEntry = added.added[0];
    expect(closedEntry).toBeDefined();
    if (!closedEntry) return;
    const closedId = closedEntry.id;
    expect(isAnimaticaPictureId(closedId)).toBe(true);

    // Attach closedId ONLY on rig.parts[0].pictures.closed (not in scene.animation.pictures!).
    const baseRig = doc.read().motion?.rigs[0];
    expect(baseRig).toBeDefined();
    if (!baseRig) return;
    const firstPart = baseRig.parts[0];
    expect(firstPart).toBeDefined();
    if (!firstPart) return;
    const rigWithClosed = {
      ...baseRig,
      parts: baseRig.parts.map((part, idx) =>
        idx === 0
          ? { ...part, pictures: { closed: { pictureId: closedId } } }
          : part,
      ),
    };
    const blinkClip: Clip = {
      kind: "movement",
      id: "spin-blink",
      name: "Blink",
      target: baseRig.target,
      length: 500,
      hold: 0,
      strength: 1,
      easing: "even",
      bones: [],
      pictures: [
        {
          partId: firstPart.id,
          keys: [
            { at: 0.2, picture: "closed" },
            { at: 0.6, picture: null },
          ],
        },
      ],
    };

    expect(doc.run({ kind: "set-rig", rig: rigWithClosed })).toEqual({
      ok: true,
      changed: true,
    });
    expect(doc.run({ kind: "add-clip", clip: blinkClip })).toEqual({
      ok: true,
      changed: true,
    });
    // Save with pictures: [] so ONLY rig.parts[0].pictures.closed names closedId!
    const current = await store.open();
    const savedOnlyOnRig = await store.saveAnimations({
      revision: current.revision,
      motion: doc.read().motion,
      pictures: [],
      fitted: doc.read().scene.animation?.fitted ?? [],
    });
    expect(savedOnlyOnRig.ok).toBe(true);
    if (!savedOnlyOnRig.ok) return;

    // File and manifest entry MUST stay on disk, and download size counts closedId once.
    const opened1 = await store.open();
    expect(Object.hasOwn(opened1.pictureFiles, closedId)).toBe(true);
    expect(await store.readPicture(closedId)).toBeInstanceOf(Uint8Array);
    const closedFile = opened1.pictureFiles[closedId];
    expect(closedFile).toBeDefined();
    if (!closedFile) return;
    const closedFileBytes = closedFile.bytes;
    expect(closedFileBytes).toBeGreaterThan(0);

    // Removing the blink clip and saving MUST keep closedId as long as the rig is there.
    const reopened1 = await openDocument(store);
    expect(reopened1.read().sizes.animationPictureBytes).toBe(closedFileBytes);
    expect(
      reopened1.run({ kind: "remove-clip", clipId: blinkClip.id }),
    ).toEqual({ ok: true, changed: true });
    expect(await reopened1.save()).toEqual({ status: "saved" });
    const opened2 = await store.open();
    expect(Object.hasOwn(opened2.pictureFiles, closedId)).toBe(true);
    const manifestSchema = z.object({
      images: z.record(
        z.string(),
        z.object({ levels: z.array(z.object({ file: z.string() })) }),
      ),
    });
    const manifest = manifestSchema.parse(
      JSON.parse(
        await readFile(join(gameFolder, "assets", "manifest.json"), "utf8"),
      ),
    );
    expect(Object.hasOwn(manifest.images, closedId)).toBe(true);
    await verifyFolderConsistency(repository, gameFolder);

    // Undo and redo keep closedId on disk and in the document.
    expect(reopened1.undo()).toBe(true);
    expect(await reopened1.save()).toEqual({ status: "saved" });
    expect(reopened1.redo()).toBe(true);
    expect(await reopened1.save()).toEqual({ status: "saved" });
    expect(Object.hasOwn((await store.open()).pictureFiles, closedId)).toBe(
      true,
    );

    // Deleting the closed-eyes files from disk causes open() / document to report a missing picture.
    const relFile = manifest.images[closedId]?.levels[0]?.file;
    expect(relFile).toBeDefined();
    if (!relFile) return;
    await rm(join(gameFolder, "assets", relFile));
    await rm(join(gameFolder, "scene", "art", `${closedId}.png`), {
      force: true,
    });
    const afterDelete = await openDocument(store);
    expect(
      afterDelete
        .read()
        .problems.some(
          (p) => p.code === "missing-picture" && p.message.includes(closedId),
        ),
    ).toBe(true);
  });

  it("Group 1: real Pocket Lines and Starlight Meadow clip/element prices match exact removal deltas and last-clip player drop", async () => {
    const sampleSource = resolve(import.meta.dirname, "../sample");
    const clientSizeSource = resolve(
      import.meta.dirname,
      "../../mechanaria/client/client-size.json",
    );
    const withClientSize = async (repository: string) => {
      const dest = join(repository, "apps/mechanaria/client/client-size.json");
      await mkdir(join(repository, "apps/mechanaria/client"), {
        recursive: true,
      });
      await cp(clientSizeSource, dest);
    };
    const games: readonly {
      readonly name: string;
      readonly setup: () => Promise<{
        readonly repository: string;
        readonly gameFolder: string;
      }>;
    }[] = [
      {
        name: "Pocket Lines",
        setup: async () => {
          const res = await makePocketLinesRepo();
          await withClientSize(res.repository);
          return res;
        },
      },
      {
        name: "Starlight Meadow",
        setup: async () => {
          const { repository } = await makePocketLinesRepo();
          await withClientSize(repository);
          const sampleCopy = join(repository, "apps/animatica/sample");
          await cp(sampleSource, sampleCopy, { recursive: true });
          return { repository, gameFolder: sampleCopy };
        },
      },
    ];

    for (const game of games) {
      const { repository, gameFolder } = await game.setup();
      const store = await openSceneFolder(repository, gameFolder);
      const doc = await openDocument(store);
      const before = doc.read().sizes;
      expect(typeof before.totalBytes).toBe("number");
      expect(typeof before.motionPlayerBytes).toBe("number");
      const playerBytes = Number(before.motionPlayerBytes);
      expect(playerBytes).toBeGreaterThan(0);

      // Every clip's bytes equals exact removal delta (+ playerBytes if sole clip).
      for (const clipEntry of before.clips) {
        expect(typeof clipEntry.bytes).toBe("number");
        expect(
          doc.run({ kind: "remove-clip", clipId: clipEntry.clipId }),
        ).toEqual({ ok: true, changed: true });
        const after = doc.read().sizes;
        const expectedDrop =
          Number(clipEntry.bytes) +
          (after.clips.length === 0 ? playerBytes : 0);
        expect(
          Number(before.totalBytes) - Number(after.totalBytes),
          `${game.name} clip ${clipEntry.clipId}`,
        ).toBe(expectedDrop);
        expect(doc.undo()).toBe(true);
      }

      // Every element's totalBytes equals exact removal delta of all its clips and rigs.
      for (const [elKey, elEntry] of Object.entries(before.elements)) {
        const clipIds = before.clips
          .filter((c) => c.targetKey === elKey)
          .map((c) => c.clipId);
        const rigs =
          elKey === "scene"
            ? []
            : (doc.read().motion?.rigs ?? []).filter(
                (r) => `${r.target.kind}:${r.target.id}` === elKey,
              );
        let steps = 0;
        for (const cid of clipIds) {
          expect(doc.run({ kind: "remove-clip", clipId: cid })).toEqual({
            ok: true,
            changed: true,
          });
          steps += 1;
        }
        for (const rig of rigs) {
          expect(
            doc.run({
              kind: "remove-rig",
              target: rig.target,
              variantId: rig.variant.id,
            }),
          ).toEqual({ ok: true, changed: true });
          steps += 1;
        }
        const afterEl = doc.read().sizes;
        const expectedDrop =
          Number(elEntry.totalBytes) +
          (afterEl.clips.length === 0 ? playerBytes : 0);
        expect(
          Number(before.totalBytes) - Number(afterEl.totalBytes),
          `${game.name} element ${elKey}`,
        ).toBe(expectedDrop);
        for (let i = 0; i < steps; i++) expect(doc.undo()).toBe(true);
      }

      // Remove all clips except the last one -> soleAnimation becomes true, removing last drops clip + playerBytes.
      const allClipIds = before.clips.map((c) => c.clipId);
      for (const cid of allClipIds.slice(0, -1)) {
        expect(doc.run({ kind: "remove-clip", clipId: cid })).toEqual({
          ok: true,
          changed: true,
        });
      }
      const oneLeft = doc.read().sizes;
      expect(oneLeft.clips).toHaveLength(1);
      const lastClip = oneLeft.clips[0];
      expect(lastClip).toBeDefined();
      if (!lastClip) continue;
      expect(oneLeft.elements[lastClip.targetKey]?.soleAnimation).toBe(true);
      expect(doc.run({ kind: "remove-clip", clipId: lastClip.clipId })).toEqual(
        { ok: true, changed: true },
      );
      const zeroLeft = doc.read().sizes;
      expect(Number(oneLeft.totalBytes) - Number(zeroLeft.totalBytes)).toBe(
        Number(lastClip.bytes) + playerBytes,
      );
    }
  });

  it("A.5: unknown clip kind returns plain sentence without raw checker JSON", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const sceneDir = join(gameFolder, "scene");
    const sceneJsonPath = join(sceneDir, "scene.json");
    const scene = z
      .object({
        animation: z.object({ motion: z.string() }).optional(),
      })
      .parse(JSON.parse(await readFile(sceneJsonPath, "utf8")));
    const motionSha = scene.animation?.motion;
    expect(motionSha).toBeTruthy();
    if (!motionSha) return;
    const motionPath = join(sceneDir, `motion-${motionSha.slice(0, 8)}.json`);
    const motionRaw = z
      .looseObject({ clips: z.array(z.unknown()) })
      .parse(JSON.parse(await readFile(motionPath, "utf8")));
    motionRaw.clips.push({
      kind: "future-physics",
      id: "future-1",
      name: "future",
    });
    await writeFile(motionPath, JSON.stringify(motionRaw));

    const store = await openSceneFolder(repository, gameFolder);
    const opened = await store.open();
    expect(opened.motion).toBeUndefined();
    expect(opened.motionError).toBe(
      "This game's animation file has a kind of clip that Animatica doesn't know.",
    );
    expect(opened.motionError).not.toContain("invalid_union");

    // Other invalid motion structure also avoids dumping raw Zod JSON arrays.
    await writeFile(motionPath, JSON.stringify({ version: 1, clips: "bad" }));
    const openedBad = await store.open();
    expect(openedBad.motion).toBeUndefined();
    expect(openedBad.motionError).toBeDefined();
    expect(openedBad.motionError).not.toContain("invalid_type");
    expect(openedBad.motionError).not.toContain("[");
  });
});
