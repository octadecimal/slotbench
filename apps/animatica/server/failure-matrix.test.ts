import type * as FsPromises from "node:fs/promises";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { openDocument } from "@slotbench/animatica-document";
import type { Clip, MotionDocument } from "@slotbench/motion";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renameWaits } from "./json-file.ts";
import { openSceneFolder } from "./scene-folder.ts";
import {
  makePng,
  makePocketLinesRepo,
  verifyFolderConsistency,
} from "./studio.test-support.ts";

type FaultOp = "write-before" | "write-after" | "flush" | "rename";

interface ActiveFault {
  readonly targetMatch: (targetName: string) => boolean;
  readonly op: FaultOp;
  readonly makeError: () => Error;
  readonly onTrigger?: (attempt: number) => Promise<void> | void;
  /** If true, keeps throwing on every matching call (e.g. exhausting rename retries). */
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

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  return {
    ...actual,
    async open(
      ...args: Parameters<typeof actual.open>
    ): ReturnType<typeof actual.open> {
      const handle = await actual.open(...args);
      const filePath = String(args[0]);
      const targetName = targetNameOfTemp(filePath);
      const origWrite = handle.writeFile.bind(handle);
      const origSync = handle.sync.bind(handle);

      handle.writeFile = async (
        ...writeArgs: Parameters<typeof handle.writeFile>
      ) => {
        if (
          activeFault &&
          !activeFault.triggered &&
          activeFault.op === "write-before" &&
          activeFault.targetMatch(targetName)
        ) {
          activeFault.triggered = true;
          activeFault.attempts += 1;
          await activeFault.onTrigger?.(activeFault.attempts);
          throw activeFault.makeError();
        }
        await origWrite(...writeArgs);
        if (
          activeFault &&
          !activeFault.triggered &&
          activeFault.op === "write-after" &&
          activeFault.targetMatch(targetName)
        ) {
          activeFault.triggered = true;
          activeFault.attempts += 1;
          await activeFault.onTrigger?.(activeFault.attempts);
          throw activeFault.makeError();
        }
      };

      handle.sync = async () => {
        if (
          activeFault &&
          !activeFault.triggered &&
          activeFault.op === "flush" &&
          activeFault.targetMatch(targetName)
        ) {
          activeFault.triggered = true;
          activeFault.attempts += 1;
          await activeFault.onTrigger?.(activeFault.attempts);
          throw activeFault.makeError();
        }
        await origSync();
      };

      return handle;
    },
    async rename(
      oldPath: Parameters<typeof actual.rename>[0],
      newPath: Parameters<typeof actual.rename>[1],
    ): Promise<void> {
      const targetName = basename(String(newPath));
      if (
        activeFault &&
        (!activeFault.triggered || activeFault.persistent) &&
        activeFault.op === "rename" &&
        activeFault.targetMatch(targetName)
      ) {
        activeFault.triggered = true;
        activeFault.attempts += 1;
        await activeFault.onTrigger?.(activeFault.attempts);
        throw activeFault.makeError();
      }
      await actual.rename(oldPath, newPath);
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

describe("Rule B: one way out of every failure across every step, failure kind, and operation", () => {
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
      label: "EACCES busy rename (portable Linux+Windows)",
      op: "rename",
      makeError: () => makeErrno("EACCES", "permission denied"),
    },
  ];

  const operationTargets: readonly {
    readonly opName: "saveAnimations" | "addPictures" | "replacePicture";
    readonly stepLabel: string;
    readonly match: (name: string) => boolean;
  }[] = [
    {
      opName: "saveAnimations",
      stepLabel: "motion",
      match: (n) => /^motion-.*\.json$/.test(n),
    },
    {
      opName: "saveAnimations",
      stepLabel: "scene",
      match: (n) => n === "scene.json",
    },
    {
      opName: "addPictures",
      stepLabel: "picture",
      match: (n) => n.endsWith(".png"),
    },
    {
      opName: "addPictures",
      stepLabel: "manifest",
      match: (n) => n === "manifest.json",
    },
    {
      opName: "addPictures",
      stepLabel: "motion",
      match: (n) => /^motion-.*\.json$/.test(n),
    },
    {
      opName: "addPictures",
      stepLabel: "scene",
      match: (n) => n === "scene.json",
    },
    {
      opName: "replacePicture",
      stepLabel: "picture",
      match: (n) => n.endsWith(".png"),
    },
    {
      opName: "replacePicture",
      stepLabel: "manifest",
      match: (n) => n === "manifest.json",
    },
    {
      opName: "replacePicture",
      stepLabel: "scene",
      match: (n) => n === "scene.json",
    },
  ];

  it(
    "recovers cleanly and succeeds on immediate retry (same revision, no reload) across all 3 operations, all steps, and all failure kinds",
    { timeout: 120_000 },
    async () => {
      const png64 = await makePng(64, 64, { r: 20, g: 140, b: 220 });
      const cherryPng = await makePng(320, 320, { r: 220, g: 40, b: 60 });
      const motion: MotionDocument = {
        schemaVersion: 1,
        rigs: [],
        clips: [glowClip("c1", "Retry Me")],
      };

      for (const target of operationTargets) {
        for (const fault of failureSpecs) {
          const { repository, gameFolder } = await makePocketLinesRepo();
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
            targetMatch: target.match,
            op: fault.op,
            makeError: fault.makeError,
            persistent: fault.op === "rename",
            triggered: false,
            attempts: 0,
          };

          const first = await runOp(opened.revision);
          expect(activeFault.triggered, `${label}: fault triggered`).toBe(true);
          activeFault = undefined;

          // First attempt refuses cleanly (never throws unhandled ENOSPC/EIO).
          expect(first.ok, `${label}: first refused`).toBe(false);
          if (first.ok) continue;
          expect(first.why, `${label}: refused why`).toBe("refused");

          // Folder stays 100% consistent after failure.
          await verifyFolderConsistency(repository, gameFolder);

          // Immediate retry without reloading (using original revision or returned manifest-only revision) MUST succeed!
          const retryRev = first.revision ?? opened.revision;
          const second = await runOp(retryRev);
          expect(second.ok, `${label}: retry succeeded`).toBe(true);
          await verifyFolderConsistency(repository, gameFolder);
        }
      }
    },
  );

  it(
    "Finding 2: external scene/motion/manifest installed during a failing rename returns changed-on-disk without revision and never authorizes overwriting external edits",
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
        targetMatch: (n) => n === "scene.json",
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
});
