import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openDocument } from "@slotbench/animatica-document";
import type { Clip, MotionDocument } from "@slotbench/motion";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { sha256Buffer } from "./json-file.ts";
import { openSceneFolder, type SaveStep } from "./scene-folder.ts";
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

async function copyFolderTree(src: string, dst: string): Promise<void> {
  await rm(dst, { recursive: true, force: true });
  await mkdir(dst, { recursive: true });
  for (const name of ["scene", "assets", "game.json"]) {
    await cp(join(src, name), join(dst, name), { recursive: true });
  }
}

async function restoreFolderTree(
  backup: string,
  target: string,
): Promise<void> {
  for (const name of ["scene", "assets"]) {
    await rm(join(target, name), { recursive: true, force: true });
    await cp(join(backup, name), join(target, name), { recursive: true });
  }
}

async function snapshotTree(gameFolder: string): Promise<Map<string, Buffer>> {
  const out = new Map<string, Buffer>();
  const walk = async (dir: string, prefix: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const rel = `${prefix}/${entry.name}`;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, rel);
      } else if (entry.isFile()) {
        out.set(rel, await readFile(full));
      }
    }
  };
  await walk(join(gameFolder, "scene"), "scene");
  await walk(join(gameFolder, "assets"), "assets");
  return out;
}

function mapsEqual(
  a: ReadonlyMap<string, Buffer>,
  b: ReadonlyMap<string, Buffer>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    const other = b.get(k);
    if (other === undefined || !other.equals(v)) return false;
  }
  return true;
}

function diffWrittenFiles(
  before: ReadonlyMap<string, Buffer>,
  now: ReadonlyMap<string, Buffer>,
): string[] {
  const written: string[] = [];
  for (const [k, v] of now) {
    const prev = before.get(k);
    if (prev === undefined || !prev.equals(v)) written.push(k);
  }
  return written.sort();
}

async function expectDecodedDeliveryPixelsEqual(
  deliveryPath: string,
  expectedPng: Buffer,
  label: string,
): Promise<void> {
  const [actualDecoded, expectedDecoded] = await Promise.all([
    sharp(await readFile(deliveryPath))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true }),
    sharp(expectedPng)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true }),
  ]);
  expect(actualDecoded.info.width, `${label}: delivery width`).toBe(
    expectedDecoded.info.width,
  );
  expect(actualDecoded.info.height, `${label}: delivery height`).toBe(
    expectedDecoded.info.height,
  );
  expect(actualDecoded.data, `${label}: delivery RGBA pixels`).toEqual(
    expectedDecoded.data,
  );
}

describe("Review 4 findings (Rule D: every disk change through one door)", () => {
  it("Finding 1a: restoring the earlier scene in beforeManifestCleanup stops cleanup, keeps restored motion, and returns changed-on-disk", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const backup = join(repository, ".backup-1a");
    const png1 = await makePng(320, 320, { r: 220, g: 40, b: 60 });
    const png2 = await makePng(320, 320, { r: 40, g: 200, b: 80 });
    let shouldRestore = false;

    const store = await openSceneFolder(repository, gameFolder, {
      beforeManifestCleanup: async () => {
        if (!shouldRestore) return;
        await restoreFolderTree(backup, gameFolder);
      },
    });

    const r1 = await store.replacePicture({
      revision: (await store.open()).revision,
      target: { kind: "symbol", id: "cherry" },
      expectedPictureId: "cherry-1",
      png: png1,
    });
    if (!r1.ok) throw new Error(r1.message);
    const s1 = await store.saveAnimations({
      revision: r1.revision,
      motion: {
        schemaVersion: 1,
        rigs: [],
        clips: [glowClip("c1", "Restored Clip")],
      },
      pictures: [],
      fitted: [],
    });
    if (!s1.ok || !s1.scene.animation) throw new Error("s1 failed");
    const restoredMotionFile = `motion-${s1.scene.animation.motion.slice(0, 8)}.json`;
    const restoredMotionBytes = await readFile(
      join(gameFolder, "scene", restoredMotionFile),
    );

    await copyFolderTree(gameFolder, backup);
    shouldRestore = true;
    const r2 = await store.replacePicture({
      revision: s1.revision,
      target: { kind: "symbol", id: "cherry" },
      expectedPictureId: r1.pictureId,
      png: png2,
    });

    expect(r2).toMatchObject({ ok: false, why: "changed-on-disk" });
    if (!r2.ok) expect(r2.revision).toBeUndefined();
    expect(
      await readFile(join(gameFolder, "scene", restoredMotionFile)),
    ).toEqual(restoredMotionBytes);
    expect(
      await readFile(
        join(gameFolder, "assets", "images", `${r1.pictureId}.png`),
      ),
    ).toBeDefined();
    const reopened = await verifyFolderConsistency(repository, gameFolder);
    expect(reopened.motion?.clips[0]?.name).toBe("Restored Clip");
  });

  it("Finding 1b: restoring the earlier scene & manifest right after manifest cleanup stops file deletions and returns changed-on-disk", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const backup = join(repository, ".backup-1b");
    const png1 = await makePng(320, 320, { r: 220, g: 40, b: 60 });
    const png2 = await makePng(320, 320, { r: 40, g: 200, b: 80 });
    let shouldRestore = false;

    const store = await openSceneFolder(repository, gameFolder, {
      afterStep: async (step) => {
        if (shouldRestore && step === "write-manifest-cleanup") {
          await restoreFolderTree(backup, gameFolder);
        }
      },
    });

    const r1 = await store.replacePicture({
      revision: (await store.open()).revision,
      target: { kind: "symbol", id: "cherry" },
      expectedPictureId: "cherry-1",
      png: png1,
    });
    if (!r1.ok) throw new Error(r1.message);
    const oldDeliveryBytes = await readFile(
      join(gameFolder, "assets", "images", `${r1.pictureId}.png`),
    );

    await copyFolderTree(gameFolder, backup);
    shouldRestore = true;
    const r2 = await store.replacePicture({
      revision: r1.revision,
      target: { kind: "symbol", id: "cherry" },
      expectedPictureId: r1.pictureId,
      png: png2,
    });

    expect(r2).toMatchObject({ ok: false, why: "changed-on-disk" });
    if (!r2.ok) expect(r2.revision).toBeUndefined();
    expect(
      await readFile(
        join(gameFolder, "assets", "images", `${r1.pictureId}.png`),
      ),
    ).toEqual(oldDeliveryBytes);
    await verifyFolderConsistency(repository, gameFolder);
  });

  it("Finding 2a: removing the new motion file in beforeSwap aborts the scene swap and leaves a valid folder", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const sceneBefore = await readFile(join(gameFolder, "scene", "scene.json"));
    const existingMotionFiles = new Set(
      (await readdir(join(gameFolder, "scene"))).filter(
        (f) => f.startsWith("motion-") && f.endsWith(".json"),
      ),
    );

    const store = await openSceneFolder(repository, gameFolder, {
      beforeSwap: async () => {
        const files = await readdir(join(gameFolder, "scene"));
        for (const f of files) {
          if (
            f.startsWith("motion-") &&
            f.endsWith(".json") &&
            !existingMotionFiles.has(f)
          ) {
            await rm(join(gameFolder, "scene", f));
          }
        }
      },
    });

    const res = await store.saveAnimations({
      revision: (await store.open()).revision,
      motion: {
        schemaVersion: 1,
        rigs: [],
        clips: [glowClip("c1", "Needs Motion")],
      },
      pictures: [],
      fitted: [],
    });

    expect(res).toMatchObject({ ok: false, why: "changed-on-disk" });
    expect(await readFile(join(gameFolder, "scene", "scene.json"))).toEqual(
      sceneBefore,
    );
    await verifyFolderConsistency(repository, gameFolder);
  });

  it("Finding 2b: removing the staged delivery PNG in beforeSwap aborts the scene swap, rolls back manifest, and leaves a valid folder", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const sceneBefore = await readFile(join(gameFolder, "scene", "scene.json"));
    const png64 = await makePng(64, 64, { r: 20, g: 140, b: 220 });

    const store = await openSceneFolder(repository, gameFolder, {
      beforeSwap: async () => {
        const files = await readdir(join(gameFolder, "assets", "images"));
        for (const f of files) {
          if (f.startsWith("animatica-")) {
            await rm(join(gameFolder, "assets", "images", f));
          }
        }
      },
    });

    const res = await store.addPictures({
      revision: (await store.open()).revision,
      pictures: [{ subject: { kind: "scene" }, png: png64 }],
    });

    expect(res).toMatchObject({ ok: false, why: "changed-on-disk" });
    expect(await readFile(join(gameFolder, "scene", "scene.json"))).toEqual(
      sceneBefore,
    );
    await verifyFolderConsistency(repository, gameFolder);
  });

  it("Finding 2c: replacing the staged delivery PNG with other bytes in beforeSwap aborts the scene swap and preserves the external PNG", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const sceneBefore = await readFile(join(gameFolder, "scene", "scene.json"));
    const png64 = await makePng(64, 64, { r: 20, g: 140, b: 220 });
    const otherPng = await makePng(64, 64, { r: 240, g: 180, b: 10 });
    let replacedPath = "";

    const store = await openSceneFolder(repository, gameFolder, {
      beforeSwap: async () => {
        const files = await readdir(join(gameFolder, "assets", "images"));
        for (const f of files) {
          if (f.startsWith("animatica-")) {
            replacedPath = join(gameFolder, "assets", "images", f);
            await writeFile(replacedPath, otherPng);
          }
        }
      },
    });

    const res = await store.addPictures({
      revision: (await store.open()).revision,
      pictures: [{ subject: { kind: "scene" }, png: png64 }],
    });

    expect(res).toMatchObject({ ok: false, why: "changed-on-disk" });
    expect(await readFile(join(gameFolder, "scene", "scene.json"))).toEqual(
      sceneBefore,
    );
    expect(replacedPath).not.toBe("");
    expect(await readFile(replacedPath)).toEqual(otherPng);
    await verifyFolderConsistency(repository, gameFolder);
  });

  it("Finding 3: another valid motion document placed at the chosen motion filename after manifest add is never overwritten", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo({
      withoutAnimation: true,
    });
    const png64 = await makePng(64, 64, { r: 20, g: 140, b: 220 });
    const emptyMotion: MotionDocument = {
      schemaVersion: 1,
      rigs: [],
      clips: [],
    };
    const chosenName = `motion-${sha256Buffer(Buffer.from(JSON.stringify(emptyMotion), "utf8")).slice(0, 8)}.json`;
    const chosenPath = join(gameFolder, "scene", chosenName);
    const foreignMotion: MotionDocument = {
      schemaVersion: 1,
      rigs: [],
      clips: [glowClip("ext", "Foreign Motion")],
    };
    const foreignBytes = Buffer.from(JSON.stringify(foreignMotion), "utf8");

    const store = await openSceneFolder(repository, gameFolder, {
      afterStep: async (step) => {
        if (step === "write-manifest-add") {
          await writeFile(chosenPath, foreignBytes);
        }
      },
    });

    const res = await store.addPictures({
      revision: (await store.open()).revision,
      pictures: [{ subject: { kind: "scene" }, png: png64 }],
    });

    expect(res).toMatchObject({ ok: false, why: "changed-on-disk" });
    expect(await readFile(chosenPath)).toEqual(foreignBytes);
    await verifyFolderConsistency(repository, gameFolder);
  });

  it("Optional 2: document.replacePicture on a missing original picture returns the store refusal naming the picture and recovery steps", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    await rm(join(gameFolder, "assets", "images", "cherry.png"));
    const png = await makePng(320, 320, { r: 220, g: 40, b: 60 });

    const store = await openSceneFolder(repository, gameFolder);
    const doc = await openDocument(store);
    const res = await doc.replacePicture({
      target: { kind: "symbol", id: "cherry" },
      png,
    });

    expect(res).toMatchObject({ ok: false, why: "refused" });
    if (!res.ok) {
      expect(res.message).toContain("cherry-1");
      expect(res.message).toContain("Scenaria");
    }
  });

  it(
    "Rule D broad test: before every step of every operation (plain save, add picture, replace picture, cleanup saves), external restore, removal, or alteration never breaks Mechanaria, never loses external work, and never reports false success",
    { timeout: 120_000 },
    async () => {
      const pngAdd = await makePng(64, 64, { r: 30, g: 150, b: 230 });
      const pngOld = await makePng(320, 320, { r: 220, g: 40, b: 60 });
      const pngNew = await makePng(320, 320, { r: 40, g: 210, b: 90 });
      const foreignPng = await makePng(64, 64, { r: 250, g: 200, b: 10 });
      const foreignMotionBytes = Buffer.from(
        JSON.stringify({
          schemaVersion: 1,
          rigs: [],
          clips: [glowClip("foreign", "External")],
        }),
        "utf8",
      );

      type ScenarioId =
        | "plain-save"
        | "add-picture"
        | "replace-picture"
        | "replace-with-cleaning"
        | "save-with-cleaning";

      interface ScenarioHandle {
        readonly repository: string;
        readonly gameFolder: string;
        readonly backup: string;
        readonly run: () => Promise<
          | { readonly ok: true }
          | {
              readonly ok: false;
              readonly why: string;
              readonly revision?: string;
            }
        >;
        readonly verifyCleanResult: () => Promise<void>;
      }

      const buildScenario = async (
        id: ScenarioId,
        beforeStep?: (step: SaveStep) => void | Promise<void>,
      ): Promise<ScenarioHandle> => {
        const { repository, gameFolder } = await makePocketLinesRepo();
        const backup = join(repository, `.backup-${id}`);
        let armed = false;
        const store = await openSceneFolder(repository, gameFolder, {
          beforeStep: async (step) => {
            if (armed) await beforeStep?.(step);
          },
        });

        if (id === "plain-save") {
          // Prepare a distinct valid "earlier" folder so restore-earlier-folder actually changes disk!
          const seed = await store.saveAnimations({
            revision: (await store.open()).revision,
            motion: {
              schemaVersion: 1,
              rigs: [],
              clips: [glowClip("seed", "Earlier Clip")],
            },
            pictures: [],
            fitted: [],
          });
          if (!seed.ok) throw new Error(seed.message);
          await copyFolderTree(gameFolder, backup);
          // Re-open on a fresh store so we test a plain save without owned-file cleanup.
          const freshStore = await openSceneFolder(repository, gameFolder, {
            beforeStep: async (step) => {
              if (armed) await beforeStep?.(step);
            },
          });
          const rev = (await freshStore.open()).revision;
          return {
            repository,
            gameFolder,
            backup,
            run: () => {
              armed = true;
              return freshStore.saveAnimations({
                revision: rev,
                motion: {
                  schemaVersion: 1,
                  rigs: [],
                  clips: [glowClip("c1", "Plain Save")],
                },
                pictures: [],
                fitted: [],
              });
            },
            verifyCleanResult: async () => {
              const reopened = await verifyFolderConsistency(
                repository,
                gameFolder,
              );
              expect(reopened.motion?.clips[0]?.id).toBe("c1");
            },
          };
        }

        if (id === "add-picture") {
          const seed = await store.saveAnimations({
            revision: (await store.open()).revision,
            motion: {
              schemaVersion: 1,
              rigs: [],
              clips: [glowClip("seed", "Earlier Clip")],
            },
            pictures: [],
            fitted: [],
          });
          if (!seed.ok) throw new Error(seed.message);
          await copyFolderTree(gameFolder, backup);
          const rev = seed.revision;
          return {
            repository,
            gameFolder,
            backup,
            run: () => {
              armed = true;
              return store.addPictures({
                revision: rev,
                pictures: [{ subject: { kind: "scene" }, png: pngAdd }],
              });
            },
            verifyCleanResult: async () => {
              const reopened = await verifyFolderConsistency(
                repository,
                gameFolder,
              );
              const picId = reopened.scene.animation?.pictures[0];
              expect(picId).toBeDefined();
              if (!picId) return;
              expect(
                await readFile(
                  join(gameFolder, "scene", "art", `${picId}.png`),
                ),
              ).toEqual(pngAdd);
              await expectDecodedDeliveryPixelsEqual(
                join(gameFolder, "assets", "images", `${picId}.png`),
                pngAdd,
                "add-picture",
              );
            },
          };
        }

        if (id === "replace-picture") {
          await copyFolderTree(gameFolder, backup);
          const rev = (await store.open()).revision;
          return {
            repository,
            gameFolder,
            backup,
            run: () => {
              armed = true;
              return store.replacePicture({
                revision: rev,
                target: { kind: "symbol", id: "cherry" },
                expectedPictureId: "cherry-1",
                png: pngNew,
              });
            },
            verifyCleanResult: async () => {
              const reopened = await verifyFolderConsistency(
                repository,
                gameFolder,
              );
              const variant = reopened.scene.symbols?.find(
                (s) => s.id === "cherry",
              )?.variantId;
              expect(variant).toMatch(/^animatica-cherry-/);
              if (!variant) return;
              expect(
                await readFile(
                  join(gameFolder, "scene", "art", `${variant}.png`),
                ),
              ).toEqual(pngNew);
              await expectDecodedDeliveryPixelsEqual(
                join(gameFolder, "assets", "images", `${variant}.png`),
                pngNew,
                "replace-picture",
              );
            },
          };
        }

        if (id === "replace-with-cleaning") {
          const r1 = await store.replacePicture({
            revision: (await store.open()).revision,
            target: { kind: "symbol", id: "cherry" },
            expectedPictureId: "cherry-1",
            png: pngOld,
          });
          if (!r1.ok) throw new Error(r1.message);
          await copyFolderTree(gameFolder, backup);
          return {
            repository,
            gameFolder,
            backup,
            run: () => {
              armed = true;
              return store.replacePicture({
                revision: r1.revision,
                target: { kind: "symbol", id: "cherry" },
                expectedPictureId: r1.pictureId,
                png: pngNew,
              });
            },
            verifyCleanResult: async () => {
              const reopened = await verifyFolderConsistency(
                repository,
                gameFolder,
              );
              const variant = reopened.scene.symbols?.find(
                (s) => s.id === "cherry",
              )?.variantId;
              expect(variant).toMatch(/^animatica-cherry-/);
              expect(variant).not.toBe(r1.pictureId);
              if (!variant) return;
              await expectDecodedDeliveryPixelsEqual(
                join(gameFolder, "assets", "images", `${variant}.png`),
                pngNew,
                "replace-with-cleaning",
              );
            },
          };
        }

        // save-with-cleaning: drop an owned picture AND replace an owned motion clip -> hits Steps 4, 5, 6, 7, 8, 9.
        const added = await store.addPictures({
          revision: (await store.open()).revision,
          pictures: [{ subject: { kind: "scene" }, png: pngAdd }],
        });
        if (!added.ok) throw new Error(added.message);
        await copyFolderTree(gameFolder, backup);
        return {
          repository,
          gameFolder,
          backup,
          run: () => {
            armed = true;
            return store.saveAnimations({
              revision: added.revision,
              motion: {
                schemaVersion: 1,
                rigs: [],
                clips: [glowClip("cleaned", "Cleaned Save")],
              },
              pictures: [],
              fitted: [],
            });
          },
          verifyCleanResult: async () => {
            const reopened = await verifyFolderConsistency(
              repository,
              gameFolder,
            );
            expect(reopened.motion?.clips[0]?.id).toBe("cleaned");
            expect(reopened.scene.animation?.pictures).toEqual([]);
          },
        };
      };

      const scenarios: readonly ScenarioId[] = [
        "plain-save",
        "add-picture",
        "replace-picture",
        "replace-with-cleaning",
        "save-with-cleaning",
      ];

      // 1. Clean discovery run: record exact executed steps and verify every clean save's reopened result.
      const stepsByScenario = new Map<ScenarioId, SaveStep[]>();
      const allCoveredSteps = new Set<SaveStep>();
      for (const id of scenarios) {
        const recorded: SaveStep[] = [];
        const h = await buildScenario(id, (step) => {
          if (!recorded.includes(step)) recorded.push(step);
        });
        const cleanRes = await h.run();
        expect(cleanRes.ok, `${id}: clean run succeeded`).toBe(true);
        await h.verifyCleanResult();
        stepsByScenario.set(id, recorded);
        for (const s of recorded) allCoveredSteps.add(s);
      }

      // Assert every single one of the 9 SaveStep values is covered across the scenarios!
      const allNineSteps: readonly SaveStep[] = [
        "write-stored-picture",
        "write-delivery-picture",
        "write-manifest-add",
        "write-motion",
        "swap-scene",
        "write-manifest-cleanup",
        "remove-old-motion",
        "remove-old-delivery-picture",
        "remove-old-stored-picture",
      ];
      for (const step of allNineSteps) {
        expect(allCoveredSteps.has(step), `covered step ${step}`).toBe(true);
      }

      // Build one distinct valid external folder up front for first-step restores (where `h.backup === current`).
      const altRepo = await makePocketLinesRepo();
      const altStore = await openSceneFolder(
        altRepo.repository,
        altRepo.gameFolder,
      );
      const altSaved = await altStore.saveAnimations({
        revision: (await altStore.open()).revision,
        motion: {
          schemaVersion: 1,
          rigs: [],
          clips: [glowClip("ext-restore", "Restored Earlier")],
        },
        pictures: [],
        fitted: [],
      });
      if (!altSaved.ok) throw new Error(altSaved.message);
      const altBackupSnap = await snapshotTree(altRepo.gameFolder);

      // 2. Interference matrix: before EVERY executed step of EVERY scenario!
      for (const id of scenarios) {
        const steps = stepsByScenario.get(id) ?? [];
        for (let stepIdx = 0; stepIdx < steps.length; stepIdx += 1) {
          const targetStep = steps[stepIdx];
          if (!targetStep) continue;

          // 2a. Restore the earlier folder right before `targetStep` (using `altRepo` on step 0 so disk actually changes).
          {
            let restored = false;
            const useAlt = stepIdx === 0;
            const h = await buildScenario(id, async (step) => {
              if (restored || step !== targetStep) return;
              restored = true;
              await restoreFolderTree(
                useAlt ? altRepo.gameFolder : h.backup,
                h.gameFolder,
              );
            });
            const res = await h.run();
            expect(restored, `${id}/${targetStep}/restore: triggered`).toBe(
              true,
            );
            const expectedRestored = useAlt
              ? altBackupSnap
              : await snapshotTree(h.backup);
            const afterDisk = await snapshotTree(h.gameFolder);
            expect(
              res,
              `${id}/${targetStep}/restore: changed-on-disk`,
            ).toMatchObject({
              ok: false,
              why: "changed-on-disk",
            });
            if (!res.ok) {
              expect(
                res.revision,
                `${id}/${targetStep}/restore: no revision`,
              ).toBeUndefined();
            }
            expect(
              mapsEqual(expectedRestored, afterDisk),
              `${id}/${targetStep}/restore: restored folder untouched byte-for-byte`,
            ).toBe(true);
            await verifyFolderConsistency(h.repository, h.gameFolder);
          }

          // 2b. Remove OR change every new file this save has written so far right before `targetStep`.
          for (const mode of ["remove", "change"] as const) {
            let triggeredFiles: string[] = [];
            let probeDone = false;
            const probe = await buildScenario(id, async (step) => {
              if (probeDone || step !== targetStep) return;
              probeDone = true;
              const beforeSnap = await snapshotTree(probe.backup);
              const nowSnap = await snapshotTree(probe.gameFolder);
              triggeredFiles = diffWrittenFiles(beforeSnap, nowSnap);
            });
            await probe.run();

            for (const relFile of triggeredFiles) {
              let interfered = false;
              let afterInterferenceSnap: Map<string, Buffer> | undefined;
              const externalBytes = relFile.endsWith(".png")
                ? foreignPng
                : foreignMotionBytes;

              const h = await buildScenario(id, async (step) => {
                if (interfered || step !== targetStep) return;
                interfered = true;
                const fullPath = join(h.gameFolder, relFile);
                if (mode === "remove") {
                  await rm(fullPath);
                } else {
                  await writeFile(fullPath, externalBytes);
                }
                afterInterferenceSnap = await snapshotTree(h.gameFolder);
              });

              const res = await h.run();
              const label = `${id}/${targetStep}/${mode}/${relFile}`;
              expect(interfered, `${label}: interfered`).toBe(true);
              expect(res, `${label}: never reports success`).toMatchObject({
                ok: false,
                why: "changed-on-disk",
              });
              if (!res.ok) {
                expect(res.revision, `${label}: no revision`).toBeUndefined();
              }

              if (mode === "change") {
                expect(
                  await readFile(join(h.gameFolder, relFile)),
                  `${label}: external bytes preserved`,
                ).toEqual(externalBytes);
              }

              // Resulting folder MUST either open cleanly in Mechanaria OR match what the external writer left byte-for-byte!
              const finalSnap = await snapshotTree(h.gameFolder);
              const exactExternal =
                afterInterferenceSnap !== undefined &&
                mapsEqual(afterInterferenceSnap, finalSnap);
              if (!exactExternal) {
                await verifyFolderConsistency(h.repository, h.gameFolder);
              }
            }
          }
        }
      }
    },
  );
});
