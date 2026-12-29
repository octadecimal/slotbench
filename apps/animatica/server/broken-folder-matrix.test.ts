import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Clip, MotionDocument } from "@slotbench/motion";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { openSceneFolder } from "./scene-folder.ts";
import {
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

async function snapshotFolder(folder: string): Promise<Map<string, Buffer>> {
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

function expectSameSnapshot(
  before: Map<string, Buffer>,
  after: Map<string, Buffer>,
  label: string,
) {
  expect([...after.keys()].sort(), `${label} file list`).toEqual(
    [...before.keys()].sort(),
  );
  for (const [rel, bytes] of before) {
    expect(after.get(rel), `${label} bytes of ${rel}`).toEqual(bytes);
  }
}

type BrokenKind =
  | "missing-motion"
  | "wrong-checksum-motion"
  | "corrupt-motion"
  | "missing-animation-picture"
  | "missing-symbol-picture"
  | "missing-manifest-picture";

async function makeBrokenFolder(kind: BrokenKind) {
  const { repository, gameFolder } = await makePocketLinesRepo();
  const setupStore = await openSceneFolder(repository, gameFolder);

  if (
    kind === "missing-motion" ||
    kind === "wrong-checksum-motion" ||
    kind === "corrupt-motion"
  ) {
    const m: MotionDocument = {
      schemaVersion: 1,
      rigs: [],
      clips: [glowClip("c1", "Existing")],
    };
    const saved = await setupStore.saveAnimations({
      revision: (await setupStore.open()).revision,
      motion: m,
      pictures: [],
      fitted: [],
    });
    if (!saved.ok || !saved.scene.animation) throw new Error("setup failed");
    const motionPath = join(
      gameFolder,
      "scene",
      `motion-${saved.scene.animation.motion.slice(0, 8)}.json`,
    );
    if (kind === "missing-motion") {
      await rm(motionPath);
    } else if (kind === "wrong-checksum-motion") {
      await writeFile(
        motionPath,
        JSON.stringify({
          schemaVersion: 1,
          rigs: [],
          clips: [glowClip("c1", "Tampered")],
        }),
        "utf8",
      );
    } else {
      await writeFile(motionPath, "{not valid json", "utf8");
    }
  } else if (kind === "missing-animation-picture") {
    const png = await makePng(64, 64, { r: 100, g: 50, b: 200 });
    const added = await setupStore.addPictures({
      revision: (await setupStore.open()).revision,
      pictures: [{ subject: { kind: "scene" }, png }],
    });
    if (!added.ok) throw new Error("setup failed");
    const picId = added.added[0]?.id;
    if (!picId) throw new Error("missing added id");
    await rm(join(gameFolder, "assets", "images", `${picId}.png`));
  } else if (kind === "missing-symbol-picture") {
    // Delete a non-cherry symbol's delivery file while operations target cherry.
    const opened = await setupStore.open();
    const otherSym = opened.scene.symbols?.find((s) => s.id !== "cherry");
    if (!otherSym) throw new Error("expected a second symbol in Pocket Lines");
    const fileEntry = opened.pictureFiles[otherSym.variantId];
    if (!fileEntry) throw new Error("expected delivery file for second symbol");
    await rm(join(gameFolder, "assets", fileEntry.file));
  } else {
    // Add an extra manifest entry whose delivery file does not exist on disk.
    const manifestPath = join(gameFolder, "assets", "manifest.json");
    const raw = await readFile(manifestPath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("images" in parsed) ||
      typeof parsed.images !== "object" ||
      parsed.images === null
    ) {
      throw new Error("unexpected manifest");
    }
    const next = {
      ...parsed,
      images: {
        ...parsed.images,
        "orphan-missing": { levels: [{ file: "images/does-not-exist.png" }] },
      },
    };
    await writeFile(manifestPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  }

  return { repository, gameFolder };
}

describe("Rule A: one gate before every write across all broken folder kinds and all 3 operations", () => {
  const brokenKinds: readonly BrokenKind[] = [
    "missing-motion",
    "wrong-checksum-motion",
    "corrupt-motion",
    "missing-animation-picture",
    "missing-symbol-picture",
    "missing-manifest-picture",
  ];

  it.each(brokenKinds)(
    "refuses saveAnimations, addPictures, and replacePicture on %s without writing a single byte",
    async (kind) => {
      const { repository, gameFolder } = await makeBrokenFolder(kind);
      const before = await snapshotFolder(gameFolder);
      const store = await openSceneFolder(repository, gameFolder);
      const opened = await store.open();

      const png64 = await makePng(64, 64, { r: 20, g: 120, b: 220 });
      const cherryPng = await makePng(320, 320, { r: 230, g: 30, b: 60 });

      const saveRes = await store.saveAnimations({
        revision: opened.revision,
        motion: {
          schemaVersion: 1,
          rigs: [],
          clips: [glowClip("new-clip", "New")],
        },
        pictures: opened.scene.animation?.pictures ?? [],
        fitted: opened.scene.animation?.fitted ?? [],
      });
      expect(saveRes).toMatchObject({ ok: false, why: "refused" });
      expectSameSnapshot(
        before,
        await snapshotFolder(gameFolder),
        `${kind}/save`,
      );

      const addRes = await store.addPictures({
        revision: opened.revision,
        pictures: [{ subject: { kind: "scene" }, png: png64 }],
      });
      expect(addRes).toMatchObject({ ok: false, why: "refused" });
      expectSameSnapshot(
        before,
        await snapshotFolder(gameFolder),
        `${kind}/add`,
      );

      const repRes = await store.replacePicture({
        revision: opened.revision,
        target: { kind: "symbol", id: "cherry" },
        expectedPictureId: "cherry-1",
        png: cherryPng,
      });
      expect(repRes).toMatchObject({ ok: false, why: "refused" });
      expectSameSnapshot(
        before,
        await snapshotFolder(gameFolder),
        `${kind}/replace`,
      );
    },
  );

  it("Finding 3 (review 3): refuses replacing a symbol even when its own picture (original or Animatica) is missing, naming the picture and recovery steps", async () => {
    const png1 = await makePng(320, 320, { r: 220, g: 40, b: 50 });
    const png2 = await makePng(320, 320, { r: 40, g: 200, b: 80 });

    // Case 3a: original cherry.png is missing -> replacePicture refused without writing.
    {
      const { repository, gameFolder } = await makePocketLinesRepo();
      await rm(join(gameFolder, "assets", "images", "cherry.png"));
      const before = await snapshotFolder(gameFolder);
      const store = await openSceneFolder(repository, gameFolder);
      const opened = await store.open();
      const res = await store.replacePicture({
        revision: opened.revision,
        target: { kind: "symbol", id: "cherry" },
        expectedPictureId: "cherry-1",
        png: png1,
      });
      expect(res).toMatchObject({ ok: false, why: "refused" });
      if (!res.ok) {
        expect(res.message).toContain("cherry-1");
        expect(res.message).toContain("Scenaria");
      }
      expectSameSnapshot(
        before,
        await snapshotFolder(gameFolder),
        "missing-original-cherry",
      );
    }

    // Case 3b: owned Animatica delivery PNG is missing -> replacePicture also refused without writing.
    {
      const { repository, gameFolder } = await makePocketLinesRepo();
      const store = await openSceneFolder(repository, gameFolder);
      const r1 = await store.replacePicture({
        revision: (await store.open()).revision,
        target: { kind: "symbol", id: "cherry" },
        expectedPictureId: "cherry-1",
        png: png1,
      });
      if (!r1.ok) throw new Error(r1.message);
      await rm(join(gameFolder, "assets", "images", `${r1.pictureId}.png`));
      const before = await snapshotFolder(gameFolder);

      const opened = await store.open();
      const res = await store.replacePicture({
        revision: opened.revision,
        target: { kind: "symbol", id: "cherry" },
        expectedPictureId: r1.pictureId,
        png: png2,
      });
      expect(res).toMatchObject({ ok: false, why: "refused" });
      if (!res.ok) {
        expect(res.message).toContain(r1.pictureId);
        expect(res.message).toContain("Scenaria");
      }
      expectSameSnapshot(
        before,
        await snapshotFolder(gameFolder),
        "missing-animatica-cherry",
      );
    }
  });

  it("Finding 4 (review 3): manifest entry ownership is verified by content — relinquishes ownership if another writer remapped the entry", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const manifestPath = join(gameFolder, "assets", "manifest.json");
    const png64 = await makePng(64, 64, { r: 20, g: 160, b: 220 });
    let remappedId = "";

    const store = await openSceneFolder(repository, gameFolder, {
      beforeSwap: async () => {
        if (remappedId !== "") return;
        const manifestJson = z
          .looseObject({
            images: z.record(
              z.string(),
              z.strictObject({
                levels: z.array(z.strictObject({ file: z.string() })),
              }),
            ),
          })
          .parse(JSON.parse(await readFile(manifestPath, "utf8")));
        const addedKey = Object.keys(manifestJson.images).find((k) =>
          k.startsWith("animatica-scene-"),
        );
        if (!addedKey) throw new Error("expected newly added manifest key");
        remappedId = addedKey;
        // External writer remaps the newly added manifest ID to point to its own valid PNG.
        manifestJson.images[addedKey] = {
          levels: [{ file: "images/cherry.png" }],
        };
        await writeFile(
          manifestPath,
          `${JSON.stringify(manifestJson, null, 2)}\n`,
          "utf8",
        );
      },
    });

    const first = await store.addPictures({
      revision: (await store.open()).revision,
      pictures: [{ subject: { kind: "scene" }, png: png64 }],
    });
    expect(first).toMatchObject({ ok: false, why: "changed-on-disk" });
    expect(remappedId).not.toBe("");

    // Reopen and save an unrelated clip -> cleanup MUST NOT delete the externally remapped entry!
    const reopened = await store.open();
    const saved = await store.saveAnimations({
      revision: reopened.revision,
      motion: {
        schemaVersion: 1,
        rigs: [],
        clips: [glowClip("c1", "Unrelated")],
      },
      pictures: [],
      fitted: [],
    });
    expect(saved.ok).toBe(true);

    const manifestAfter = z
      .looseObject({
        images: z.record(
          z.string(),
          z.strictObject({
            levels: z.array(z.strictObject({ file: z.string() })),
          }),
        ),
      })
      .parse(JSON.parse(await readFile(manifestPath, "utf8")));
    expect(manifestAfter.images[remappedId]).toEqual({
      levels: [{ file: "images/cherry.png" }],
    });
    await verifyFolderConsistency(repository, gameFolder);
  });

  it("Finding 5: ownership is verified by content checksum — never deletes an unrelated file placed at a former filename", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const storeA = await openSceneFolder(repository, gameFolder);
    const storeB = await openSceneFolder(repository, gameFolder);

    // Store A writes motion M1.
    const m1: MotionDocument = {
      schemaVersion: 1,
      rigs: [],
      clips: [glowClip("c1", "From A")],
    };
    const s1 = await storeA.saveAnimations({
      revision: (await storeA.open()).revision,
      motion: m1,
      pictures: [],
      fitted: [],
    });
    if (!s1.ok || !s1.scene.animation) throw new Error("s1 failed");
    const motionFileA = `motion-${s1.scene.animation.motion.slice(0, 8)}.json`;

    // Store B replaces M1 with M2 (removing M1).
    const m2: MotionDocument = {
      schemaVersion: 1,
      rigs: [],
      clips: [glowClip("c1", "From B")],
    };
    const s2 = await storeB.saveAnimations({
      revision: (await storeB.open()).revision,
      motion: m2,
      pictures: [],
      fitted: [],
    });
    if (!s2.ok) throw new Error("s2 failed");

    // An unrelated file is placed at A's former filename.
    const unrelatedPath = join(gameFolder, "scene", motionFileA);
    const unrelatedContent = '{"unrelated":"keep-me"}\n';
    await writeFile(unrelatedPath, unrelatedContent, "utf8");

    // Store A reopens the current scene and saves M3 -> MUST NOT delete the unrelated file!
    const m3: MotionDocument = {
      schemaVersion: 1,
      rigs: [],
      clips: [glowClip("c1", "From A Again")],
    };
    const s3 = await storeA.saveAnimations({
      revision: (await storeA.open()).revision,
      motion: m3,
      pictures: [],
      fitted: [],
    });
    expect(s3.ok).toBe(true);
    expect(await readFile(unrelatedPath, "utf8")).toBe(unrelatedContent);
    await verifyFolderConsistency(repository, gameFolder);
  });
});
