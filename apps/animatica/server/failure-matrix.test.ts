import type * as FsPromises from "node:fs/promises";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { openDocument } from "@slotbench/animatica-document";
import type { Clip, MotionDocument } from "@slotbench/motion";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { renameWaits } from "./json-file.ts";
import { openSceneFolder } from "./scene-folder.ts";
import {
  makePng,
  makePocketLinesRepo,
  verifyFolderConsistency,
} from "./studio.test-support.ts";

type FaultOp =
  "write-before" | "write-after" | "flush" | "rename" | "rename-after" | "rm";

interface ActiveFault {
  readonly pathMatch: (normalizedPath: string, targetName: string) => boolean;
  readonly op: FaultOp;
  readonly makeError?: () => Error;
  readonly onTrigger?: (attempt: number) => Promise<void> | void;
  /** If true, keeps matching on subsequent calls (e.g. exhausting rename retries). */
  readonly persistent?: boolean;
  triggered: boolean;
  attempts: number;
}

let activeFault: ActiveFault | undefined;

function makeErrno(code: string, message: string): NodeJS.ErrnoException {
  const err: NodeJS.ErrnoException = new Error(message);
  err.code = code;
  return err;
}

/** Extracts target file name from a temp path like `.scene.json.<uuid>`. */
function targetNameOfTemp(tempPath: string): string {
  const base = basename(tempPath);
  if (!base.startsWith(".")) return base;
  const lastDot = base.lastIndexOf(".");
  return lastDot > 1 ? base.slice(1, lastDot) : base;
}

function normPath(filePath: string): string {
  return filePath.replaceAll("\\", "/");
}

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  return {
    ...actual,
    async open(
      ...args: Parameters<typeof actual.open>
    ): ReturnType<typeof actual.open> {
      const handle = await actual.open(...args);
      const filePath = normPath(String(args[0]));
      const targetName = targetNameOfTemp(filePath);
      const origWrite = handle.writeFile.bind(handle);
      const origSync = handle.sync.bind(handle);

      handle.writeFile = async (
        ...writeArgs: Parameters<typeof handle.writeFile>
      ) => {
        if (
          activeFault &&
          (!activeFault.triggered || activeFault.persistent) &&
          activeFault.op === "write-before" &&
          activeFault.pathMatch(filePath, targetName)
        ) {
          activeFault.triggered = true;
          activeFault.attempts += 1;
          const makeErr = activeFault.makeError;
          await activeFault.onTrigger?.(activeFault.attempts);
          if (makeErr) throw makeErr();
        }
        await origWrite(...writeArgs);
        if (
          activeFault &&
          (!activeFault.triggered || activeFault.persistent) &&
          activeFault.op === "write-after" &&
          activeFault.pathMatch(filePath, targetName)
        ) {
          activeFault.triggered = true;
          activeFault.attempts += 1;
          const makeErr = activeFault.makeError;
          await activeFault.onTrigger?.(activeFault.attempts);
          if (makeErr) throw makeErr();
        }
      };

      handle.sync = async () => {
        if (
          activeFault &&
          (!activeFault.triggered || activeFault.persistent) &&
          activeFault.op === "flush" &&
          activeFault.pathMatch(filePath, targetName)
        ) {
          activeFault.triggered = true;
          activeFault.attempts += 1;
          const makeErr = activeFault.makeError;
          await activeFault.onTrigger?.(activeFault.attempts);
          if (makeErr) throw makeErr();
        }
        await origSync();
      };

      return handle;
    },
    async rename(
      oldPath: Parameters<typeof actual.rename>[0],
      newPath: Parameters<typeof actual.rename>[1],
    ): Promise<void> {
      const normalized = normPath(String(newPath));
      const targetName = basename(normalized);
      if (
        activeFault &&
        (!activeFault.triggered || activeFault.persistent) &&
        activeFault.op === "rename" &&
        activeFault.pathMatch(normalized, targetName)
      ) {
        activeFault.triggered = true;
        activeFault.attempts += 1;
        const makeErr = activeFault.makeError;
        await activeFault.onTrigger?.(activeFault.attempts);
        if (makeErr) throw makeErr();
      }
      await actual.rename(oldPath, newPath);
      if (
        activeFault &&
        (!activeFault.triggered || activeFault.persistent) &&
        activeFault.op === "rename-after" &&
        activeFault.pathMatch(normalized, targetName)
      ) {
        activeFault.triggered = true;
        activeFault.attempts += 1;
        const makeErr = activeFault.makeError;
        await activeFault.onTrigger?.(activeFault.attempts);
        if (makeErr) throw makeErr();
      }
    },
    async link(
      existingPath: Parameters<typeof actual.link>[0],
      newPath: Parameters<typeof actual.link>[1],
    ): Promise<void> {
      const normalized = normPath(String(newPath));
      const targetName = basename(normalized);
      if (
        activeFault &&
        (!activeFault.triggered || activeFault.persistent) &&
        activeFault.op === "rename" &&
        activeFault.pathMatch(normalized, targetName)
      ) {
        activeFault.triggered = true;
        activeFault.attempts += 1;
        const makeErr = activeFault.makeError;
        await activeFault.onTrigger?.(activeFault.attempts);
        if (makeErr) throw makeErr();
      }
      await actual.link(existingPath, newPath);
      if (
        activeFault &&
        (!activeFault.triggered || activeFault.persistent) &&
        activeFault.op === "rename-after" &&
        activeFault.pathMatch(normalized, targetName)
      ) {
        activeFault.triggered = true;
        activeFault.attempts += 1;
        const makeErr = activeFault.makeError;
        await activeFault.onTrigger?.(activeFault.attempts);
        if (makeErr) throw makeErr();
      }
    },
    async rm(
      ...args: Parameters<typeof actual.rm>
    ): ReturnType<typeof actual.rm> {
      const normalized = normPath(String(args[0]));
      const targetName = basename(normalized);
      if (
        activeFault &&
        (!activeFault.triggered || activeFault.persistent) &&
        activeFault.op === "rm" &&
        activeFault.pathMatch(normalized, targetName)
      ) {
        activeFault.triggered = true;
        activeFault.attempts += 1;
        const makeErr = activeFault.makeError;
        await activeFault.onTrigger?.(activeFault.attempts);
        if (makeErr) throw makeErr();
      }
      await actual.rm(...args);
    },
  };
});

afterEach(() => {
  activeFault = undefined;
});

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

describe("Rule B & Rule C: every step, every failure kind (including post-rename and cleanup), verified on reopen", () => {
  const failureSpecs: readonly {
    readonly label: string;
    readonly op: FaultOp;
    readonly makeError: () => Error;
  }[] = [
    {
      label: "ENOSPC at write",
      op: "write-before",
      makeError: () => makeErrno("ENOSPC", "no space left on device"),
    },
    {
      label: "ENOSPC at flush",
      op: "flush",
      makeError: () => makeErrno("ENOSPC", "no space left on device"),
    },
    {
      label: "ENOSPC at rename",
      op: "rename",
      makeError: () => makeErrno("ENOSPC", "no space left on device"),
    },
    {
      label: "exception before write",
      op: "write-before",
      makeError: () => makeErrno("EIO", "injected before write"),
    },
    {
      label: "exception after write",
      op: "write-after",
      makeError: () => makeErrno("EIO", "injected after write"),
    },
    {
      label: "exception right after rename",
      op: "rename-after",
      makeError: () => makeErrno("EIO", "injected right after rename"),
    },
    {
      label: "EACCES busy rename (portable Linux+Windows)",
      op: "rename",
      makeError: () => makeErrno("EACCES", "permission denied"),
    },
  ];

  const operationTargets: readonly {
    readonly opName: "saveAnimations" | "addPictures" | "replacePicture";
    readonly stepLabel: string;
    readonly match: (path: string, name: string) => boolean;
  }[] = [
    {
      opName: "saveAnimations",
      stepLabel: "motion",
      match: (_p, n) => /^motion-.*\.json$/.test(n),
    },
    {
      opName: "saveAnimations",
      stepLabel: "scene",
      match: (_p, n) => n === "scene.json",
    },
    {
      opName: "addPictures",
      stepLabel: "stored-picture",
      match: (p, n) => p.includes("/scene/art/") && n.endsWith(".png"),
    },
    {
      opName: "addPictures",
      stepLabel: "delivery-picture",
      match: (p, n) => p.includes("/assets/images/") && n.endsWith(".png"),
    },
    {
      opName: "addPictures",
      stepLabel: "manifest",
      match: (_p, n) => n === "manifest.json",
    },
    {
      opName: "addPictures",
      stepLabel: "motion",
      match: (_p, n) => /^motion-.*\.json$/.test(n),
    },
    {
      opName: "addPictures",
      stepLabel: "scene",
      match: (_p, n) => n === "scene.json",
    },
    {
      opName: "replacePicture",
      stepLabel: "stored-picture",
      match: (p, n) => p.includes("/scene/art/") && n.endsWith(".png"),
    },
    {
      opName: "replacePicture",
      stepLabel: "delivery-picture",
      match: (p, n) => p.includes("/assets/images/") && n.endsWith(".png"),
    },
    {
      opName: "replacePicture",
      stepLabel: "manifest",
      match: (_p, n) => n === "manifest.json",
    },
    {
      opName: "replacePicture",
      stepLabel: "scene",
      match: (_p, n) => n === "scene.json",
    },
  ];

  it(
    "recovers cleanly across all 3 operations, all steps (separate stored/delivery + post-rename), and all failure kinds, verifying reopened result bytes",
    { timeout: 180_000 },
    async () => {
      const png64 = await makePng(64, 64, { r: 20, g: 140, b: 220 });
      const cherryPng = await makePng(320, 320, { r: 220, g: 40, b: 60 });
      const motion: MotionDocument = {
        schemaVersion: 1,
        rigs: [],
        clips: [glowClip("c1", "Retry Me")],
      };

      const expectDecodedDeliveryPixelsEqual = async (
        deliveryPath: string,
        expectedPng: Buffer,
        label: string,
      ) => {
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
      };

      const verifyIntendedResultOnReopen = async (
        repository: string,
        gameFolder: string,
        opName: "saveAnimations" | "addPictures" | "replacePicture",
        label: string,
      ) => {
        const reopened = await verifyFolderConsistency(repository, gameFolder);
        if (opName === "saveAnimations") {
          expect(reopened.motion?.clips[0]?.id, `${label}: clip id`).toBe("c1");
          expect(reopened.motion?.clips[0]?.name, `${label}: clip name`).toBe(
            "Retry Me",
          );
        } else if (opName === "addPictures") {
          const addedId = reopened.scene.animation?.pictures[0];
          expect(addedId, `${label}: added picture in scene`).toBeDefined();
          if (!addedId) return;
          expect(
            await readFile(join(gameFolder, "scene", "art", `${addedId}.png`)),
            `${label}: stored picture bytes`,
          ).toEqual(png64);
          expect(
            Object.hasOwn(reopened.pictureFiles, addedId),
            `${label}: delivery picture file`,
          ).toBe(true);
          await expectDecodedDeliveryPixelsEqual(
            join(gameFolder, "assets", "images", `${addedId}.png`),
            png64,
            label,
          );
        } else {
          const currentCherry = reopened.scene.symbols?.find(
            (s) => s.id === "cherry",
          )?.variantId;
          expect(currentCherry, `${label}: cherry replaced`).toMatch(
            /^animatica-cherry-/,
          );
          if (!currentCherry) return;
          expect(
            await readFile(
              join(gameFolder, "scene", "art", `${currentCherry}.png`),
            ),
            `${label}: replaced cherry bytes`,
          ).toEqual(cherryPng);
          await expectDecodedDeliveryPixelsEqual(
            join(gameFolder, "assets", "images", `${currentCherry}.png`),
            cherryPng,
            label,
          );
        }
      };

      for (const target of operationTargets) {
        for (const fault of failureSpecs) {
          const { repository, gameFolder } = await makePocketLinesRepo(
            target.opName === "addPictures" && target.stepLabel === "motion"
              ? { withoutAnimation: true }
              : undefined,
          );
          const store = await openSceneFolder(repository, gameFolder);
          const opened = await store.open();

          const runOp = (rev: string) => {
            if (target.opName === "saveAnimations") {
              return store.saveAnimations({
                revision: rev,
                motion,
                pictures: [],
                fitted: [],
              });
            }
            if (target.opName === "addPictures") {
              return store.addPictures({
                revision: rev,
                pictures: [{ subject: { kind: "scene" }, png: png64 }],
              });
            }
            return store.replacePicture({
              revision: rev,
              target: { kind: "symbol", id: "cherry" },
              expectedPictureId: "cherry-1",
              png: cherryPng,
            });
          };

          const label = `${target.opName}/${target.stepLabel}/${fault.label}`;
          activeFault = {
            pathMatch: target.match,
            op: fault.op,
            makeError: fault.makeError,
            persistent: fault.op === "rename",
            triggered: false,
            attempts: 0,
          };

          const first = await runOp(opened.revision);
          expect(activeFault.triggered, `${label}: fault triggered`).toBe(true);
          activeFault = undefined;

          // Rule C: an exception RIGHT AFTER the scene swap rename means disk ALREADY holds "after",
          // so the save has happened and is reported as ok: true!
          if (target.stepLabel === "scene" && fault.op === "rename-after") {
            expect(
              first.ok,
              `${label}: post-swap exception reports saved`,
            ).toBe(true);
            await verifyIntendedResultOnReopen(
              repository,
              gameFolder,
              target.opName,
              label,
            );
            continue;
          }

          // Otherwise: refused cleanly, folder consistent, and immediate retry succeeds with intended bytes!
          expect(first.ok, `${label}: first refused`).toBe(false);
          if (first.ok) continue;
          expect(first.why, `${label}: refused why`).toBe("refused");
          await verifyFolderConsistency(repository, gameFolder);

          const retryRev = first.revision ?? opened.revision;
          const second = await runOp(retryRev);
          expect(second.ok, `${label}: retry succeeded`).toBe(true);
          await verifyIntendedResultOnReopen(
            repository,
            gameFolder,
            target.opName,
            label,
          );
        }
      }
    },
  );

  it(
    "reports saved and leaves leftover harmlessly when a cleanup step fails (manifest cleanup or old motion removal)",
    { timeout: 20_000 },
    async () => {
      // Cleanup failure A: old motion rm throws EIO -> save still succeeds, new clip committed, old motion stays harmlessly.
      {
        const { repository, gameFolder } = await makePocketLinesRepo();
        const store = await openSceneFolder(repository, gameFolder);
        const s1 = await store.saveAnimations({
          revision: (await store.open()).revision,
          motion: {
            schemaVersion: 1,
            rigs: [],
            clips: [glowClip("c1", "Old")],
          },
          pictures: [],
          fitted: [],
        });
        if (!s1.ok || !s1.scene.animation) throw new Error("s1 failed");
        const oldMotionFile = `motion-${s1.scene.animation.motion.slice(0, 8)}.json`;

        activeFault = {
          pathMatch: (_p, n) => n === oldMotionFile,
          op: "rm",
          makeError: () => makeErrno("EIO", "cleanup rm failed"),
          triggered: false,
          attempts: 0,
        };
        const s2 = await store.saveAnimations({
          revision: s1.revision,
          motion: {
            schemaVersion: 1,
            rigs: [],
            clips: [glowClip("c1", "New")],
          },
          pictures: [],
          fitted: [],
        });
        expect(activeFault.triggered).toBe(true);
        activeFault = undefined;

        expect(s2.ok).toBe(true);
        const reopened = await verifyFolderConsistency(repository, gameFolder);
        expect(reopened.motion?.clips[0]?.name).toBe("New");
        expect(await readdir(join(gameFolder, "scene"))).toContain(
          oldMotionFile,
        );
      }

      // Cleanup failure B: manifest cleanup rename throws ENOSPC -> save still succeeds, replaced cherry committed!
      {
        const { repository, gameFolder } = await makePocketLinesRepo();
        const store = await openSceneFolder(repository, gameFolder);
        const png1 = await makePng(320, 320, { r: 220, g: 40, b: 60 });
        const png2 = await makePng(320, 320, { r: 40, g: 200, b: 80 });
        const r1 = await store.replacePicture({
          revision: (await store.open()).revision,
          target: { kind: "symbol", id: "cherry" },
          expectedPictureId: "cherry-1",
          png: png1,
        });
        if (!r1.ok) throw new Error(r1.message);

        let manifestWriteCount = 0;
        activeFault = {
          pathMatch: (_p, n) => n === "manifest.json",
          op: "write-before",
          makeError: () => makeErrno("ENOSPC", "disk full on cleanup"),
          persistent: true,
          triggered: false,
          attempts: 0,
        };
        // Only fail the SECOND manifest write (cleanup), letting Step 3 (add) succeed!
        activeFault = {
          pathMatch: (_p, n) => {
            if (n !== "manifest.json") return false;
            manifestWriteCount += 1;
            return manifestWriteCount === 2;
          },
          op: "write-before",
          makeError: () => makeErrno("ENOSPC", "disk full on cleanup"),
          triggered: false,
          attempts: 0,
        };
        const r2 = await store.replacePicture({
          revision: r1.revision,
          target: { kind: "symbol", id: "cherry" },
          expectedPictureId: r1.pictureId,
          png: png2,
        });
        expect(activeFault.triggered).toBe(true);
        activeFault = undefined;

        expect(r2.ok).toBe(true);
        const reopened = await verifyFolderConsistency(repository, gameFolder);
        if (r2.ok) {
          expect(
            reopened.scene.symbols?.find((s) => s.id === "cherry")?.variantId,
          ).toBe(r2.pictureId);
        }
      }
    },
  );

  it(
    "Finding 1 (review 3): external scene+motion installed immediately after swap-scene is never returned as our revision and never overwritten on next save",
    { timeout: 20_000 },
    async () => {
      const { repository, gameFolder } = await makePocketLinesRepo();

      // Prepare a valid external scene + motion from another copy.
      const external = await makePocketLinesRepo();
      const extStore = await openSceneFolder(
        external.repository,
        external.gameFolder,
      );
      const extSaved = await extStore.saveAnimations({
        revision: (await extStore.open()).revision,
        motion: {
          schemaVersion: 1,
          rigs: [],
          clips: [glowClip("ext", "External After Swap")],
        },
        pictures: [],
        fitted: [],
      });
      if (!extSaved.ok || !extSaved.scene.animation) {
        throw new Error("ext setup failed");
      }
      const extMotionName = `motion-${extSaved.scene.animation.motion.slice(0, 8)}.json`;
      const extSceneBytes = await readFile(
        join(external.gameFolder, "scene", "scene.json"),
      );
      const extMotionBytes = await readFile(
        join(external.gameFolder, "scene", extMotionName),
      );

      let injected = false;
      const store = await openSceneFolder(repository, gameFolder, {
        afterStep: async (step) => {
          if (step === "swap-scene" && !injected) {
            injected = true;
            await writeFile(
              join(gameFolder, "scene", extMotionName),
              extMotionBytes,
            );
            await writeFile(
              join(gameFolder, "scene", "scene.json"),
              extSceneBytes,
            );
          }
        },
      });
      const doc = await openDocument(store);
      doc.run({ kind: "add-clip", clip: glowClip("mine", "My Clip") });

      const firstSave = await doc.save();
      expect(injected).toBe(true);
      expect(firstSave).toMatchObject({
        status: "not-saved",
        why: "changed-on-disk",
      });

      // A second doc.save() MUST still refuse with changed-on-disk and NEVER delete the external motion!
      doc.run({ kind: "rename-clip", clipId: "mine", name: "My Clip 2" });
      const secondSave = await doc.save();
      expect(secondSave).toMatchObject({
        status: "not-saved",
        why: "changed-on-disk",
      });

      const verified = await verifyFolderConsistency(repository, gameFolder);
      expect(verified.motion?.clips[0]?.id).toBe("ext");
    },
  );

  it(
    "Finding 2 (review 3): rollback rechecks scene and motion before its rename — never strips a manifest entry needed by an external scene installed during rollback prep",
    { timeout: 20_000 },
    async () => {
      const { repository, gameFolder } = await makePocketLinesRepo();
      const png64 = await makePng(64, 64, { r: 90, g: 180, b: 240 });
      const store = await openSceneFolder(repository, gameFolder);
      const opened = await store.open();

      let rollbackIntercepted = false;
      let addedId = "";
      const manifestSchema = z.looseObject({
        images: z.record(z.string(), z.unknown()),
      });
      const rawSceneSchema = z.record(z.string(), z.unknown());

      const installExternalUsingAddedPicture = async () => {
        const currentManifest = manifestSchema.parse(
          JSON.parse(
            await readFile(join(gameFolder, "assets", "manifest.json"), "utf8"),
          ),
        );
        const foundId = Object.keys(currentManifest.images).find((k) =>
          k.startsWith("animatica-scene-"),
        );
        if (!foundId) throw new Error("expected added picture in manifest");
        addedId = foundId;
        const motionDoc: MotionDocument = {
          schemaVersion: 1,
          rigs: [],
          clips: [glowClip("ext-uses-pic", "Uses Added Pic")],
        };
        const motionJson = JSON.stringify(motionDoc);
        const { createHash } = await import("node:crypto");
        const sha = createHash("sha256").update(motionJson).digest("hex");
        await writeFile(
          join(gameFolder, "scene", `motion-${sha.slice(0, 8)}.json`),
          motionJson,
          "utf8",
        );
        const rawScene = rawSceneSchema.parse(
          JSON.parse(
            await readFile(join(gameFolder, "scene", "scene.json"), "utf8"),
          ),
        );
        rawScene["animation"] = {
          motion: sha,
          pictures: [foundId],
          fitted: [],
        };
        await writeFile(
          join(gameFolder, "scene", "scene.json"),
          `${JSON.stringify(rawScene, null, 2)}\n`,
          "utf8",
        );
      };

      // Phase 1: fail scene.json rename persistently so recovery enters manifest rollback.
      // Phase 2: during rollback temp-file prep (write-after on manifest.json), install a valid
      // external scene+motion that uses the newly added picture, WITHOUT throwing so rollback's
      // beforeRename runs and MUST abort!
      activeFault = {
        pathMatch: (_p, n) => n === "scene.json",
        op: "rename",
        makeError: () => makeErrno("EACCES", "busy"),
        persistent: true,
        onTrigger: (attempt) => {
          if (attempt === renameWaits.length + 1) {
            activeFault = {
              pathMatch: (_p2, n2) => n2 === "manifest.json",
              op: "write-after",
              triggered: false,
              attempts: 0,
              onTrigger: async () => {
                rollbackIntercepted = true;
                await installExternalUsingAddedPicture();
              },
            };
          }
        },
        triggered: false,
        attempts: 0,
      };

      const res = await store.addPictures({
        revision: opened.revision,
        pictures: [{ subject: { kind: "scene" }, png: png64 }],
      });
      activeFault = undefined;

      expect(rollbackIntercepted).toBe(true);
      expect(addedId).not.toBe("");
      // Rollback MUST have aborted and returned changed-on-disk without stripping the manifest entry!
      expect(res).toMatchObject({ ok: false, why: "changed-on-disk" });
      if (!res.ok) expect(res.revision).toBeUndefined();

      const verified = await verifyFolderConsistency(repository, gameFolder);
      expect(verified.motion?.clips[0]?.id).toBe("ext-uses-pic");
      expect(verified.scene.animation?.pictures).toContain(addedId);
    },
  );

  it(
    "Finding 2 (review 2): external scene/motion/manifest installed during a failing rename returns changed-on-disk without revision and never authorizes overwriting external edits",
    { timeout: 20_000 },
    async () => {
      const { repository, gameFolder } = await makePocketLinesRepo();
      const store = await openSceneFolder(repository, gameFolder);
      const doc = await openDocument(store);
      const png64 = await makePng(64, 64, { r: 80, g: 160, b: 240 });

      // Prepare a valid external edit on a separate copy so we can drop it in atomically mid-failure.
      const external = await makePocketLinesRepo();
      const extStore = await openSceneFolder(
        external.repository,
        external.gameFolder,
      );
      const extSaved = await extStore.saveAnimations({
        revision: (await extStore.open()).revision,
        motion: {
          schemaVersion: 1,
          rigs: [],
          clips: [glowClip("external-clip", "External Work")],
        },
        pictures: [],
        fitted: [],
      });
      if (!extSaved.ok || !extSaved.scene.animation) {
        throw new Error("external setup failed");
      }
      const extMotionName = `motion-${extSaved.scene.animation.motion.slice(0, 8)}.json`;
      const extSceneBytes = await readFile(
        join(external.gameFolder, "scene", "scene.json"),
      );
      const extMotionBytes = await readFile(
        join(external.gameFolder, "scene", extMotionName),
      );
      const extManifestBytes = await readFile(
        join(external.gameFolder, "assets", "manifest.json"),
      );

      // Inject persistent failing scene rename during addPictures; on the final retry attempt
      // an external writer installs a valid scene+motion+manifest!
      activeFault = {
        pathMatch: (_p, n) => n === "scene.json",
        op: "rename",
        makeError: () => makeErrno("EACCES", "busy"),
        persistent: true,
        onTrigger: async (attempt) => {
          if (attempt === renameWaits.length + 1) {
            await writeFile(
              join(gameFolder, "scene", extMotionName),
              extMotionBytes,
            );
            await writeFile(
              join(gameFolder, "assets", "manifest.json"),
              extManifestBytes,
            );
            await writeFile(
              join(gameFolder, "scene", "scene.json"),
              extSceneBytes,
            );
          }
        },
        triggered: false,
        attempts: 0,
      };

      const addRes = await doc.addPictures([
        { subject: { kind: "scene" }, png: png64 },
      ]);
      activeFault = undefined;

      // MUST be changed-on-disk WITHOUT a new revision!
      expect(addRes.ok).toBe(false);
      if (!addRes.ok) {
        expect(addRes.why).toBe("changed-on-disk");
        expect(addRes.revision).toBeUndefined();
      }

      // Retrying save MUST still fail with changed-on-disk and NEVER delete the external clip!
      const retrySave = await doc.save();
      expect(retrySave).toMatchObject({
        status: "not-saved",
        why: "changed-on-disk",
      });
      const verified = await verifyFolderConsistency(repository, gameFolder);
      expect(verified.motion?.clips.map((c) => c.id)).toEqual([
        "external-clip",
      ]);
    },
  );

  it(
    "Optional 1 (review 4): exception right after a successful manifest rollback rename returns ordinary refusal with original revision standing",
    { timeout: 20_000 },
    async () => {
      const png64 = await makePng(64, 64, { r: 20, g: 140, b: 220 });
      const cherryPng = await makePng(320, 320, { r: 220, g: 40, b: 60 });

      for (const opName of ["addPictures", "replacePicture"] as const) {
        const { repository, gameFolder } = await makePocketLinesRepo();
        let armed = true;
        let rollbackThrew = false;

        const store = await openSceneFolder(repository, gameFolder, {
          afterStep: (step) => {
            if (armed && step === "write-manifest-add") {
              // Fail the next write (scene.json) so manifest rollback runs, then throw right after rollback's rename!
              activeFault = {
                pathMatch: (_p, n) => n === "scene.json",
                op: "write-before",
                makeError: () => makeErrno("ENOSPC", "disk full at swap"),
                onTrigger: () => {
                  activeFault = {
                    pathMatch: (_p, n) => n === "manifest.json",
                    op: "rename-after",
                    makeError: () => {
                      rollbackThrew = true;
                      return makeErrno(
                        "EIO",
                        "injected right after rollback rename",
                      );
                    },
                    triggered: false,
                    attempts: 0,
                  };
                },
                triggered: false,
                attempts: 0,
              };
            }
          },
        });

        const opened = await store.open();
        const runOp = (rev: string) =>
          opName === "addPictures"
            ? store.addPictures({
                revision: rev,
                pictures: [{ subject: { kind: "scene" }, png: png64 }],
              })
            : store.replacePicture({
                revision: rev,
                target: { kind: "symbol", id: "cherry" },
                expectedPictureId: "cherry-1",
                png: cherryPng,
              });

        const first = await runOp(opened.revision);
        armed = false;
        activeFault = undefined;

        expect(rollbackThrew, `${opName}: rollback rename-after threw`).toBe(
          true,
        );
        expect(
          first,
          `${opName}: ordinary refusal, not changed-on-disk`,
        ).toMatchObject({
          ok: false,
          why: "refused",
        });
        if (!first.ok) {
          expect(
            first.revision,
            `${opName}: old revision stands`,
          ).toBeUndefined();
        }
        await verifyFolderConsistency(repository, gameFolder);

        // Immediate retry with the original revision succeeds!
        const retry = await runOp(opened.revision);
        expect(retry.ok, `${opName}: immediate retry succeeded`).toBe(true);
        await verifyFolderConsistency(repository, gameFolder);
      }
    },
  );
});
