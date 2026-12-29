import { fork } from "node:child_process";
import { once } from "node:events";
import { readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { Clip, MotionDocument } from "@slotbench/motion";
import { describe, expect, it, onTestFinished } from "vitest";
import { z } from "zod";
import { folderLockPath } from "./folder-lock.ts";
import {
  openSceneFolder,
  SimulatedStopError,
  type SaveStep,
} from "./scene-folder.ts";
import {
  ask,
  makePng,
  makePocketLinesRepo,
  verifyFolderConsistency,
} from "./studio.test-support.ts";

function makeClip(id: string, name: string): Clip {
  return {
    kind: "effect",
    id,
    name,
    place: { kind: "screen" },
    length: 1000,
    recipe: {
      kind: "glow",
      color: 0xffcc44,
      opacity: 0.75,
      radius: 20,
    },
  };
}

const readyMessageSchema = z.strictObject({
  type: z.literal("ready"),
  port: z.number().int().positive(),
});

const pausedMessageSchema = z.strictObject({
  type: z.literal("paused"),
  step: z.string(),
});

/** Runs an operation to completion to discover every step it executes, then replays stopping after EACH step. */
async function testStopAtEveryStep<T>(
  label: string,
  setup: () => Promise<{
    readonly repository: string;
    readonly gameFolder: string;
    readonly beforeState: string;
    readonly expectedAfterState: string;
    readonly run: (afterStep: (step: SaveStep) => void) => Promise<T>;
    readonly readState: (
      repository: string,
      gameFolder: string,
    ) => Promise<string>;
  }>,
): Promise<readonly SaveStep[]> {
  // 1. Discover every step executed by this operation.
  const executedSteps: SaveStep[] = [];
  const dry = await setup();
  await dry.run((step) => {
    executedSteps.push(step);
  });
  expect(
    executedSteps.length,
    `${label} should execute at least one step`,
  ).toBeGreaterThan(0);
  expect(
    await dry.readState(dry.repository, dry.gameFolder),
    `${label} completed state`,
  ).toBe(dry.expectedAfterState);
  await verifyFolderConsistency(dry.repository, dry.gameFolder);

  // 2. For every single executed step, run on a fresh copy and stop immediately after that step!
  for (const stopAt of executedSteps) {
    const fresh = await setup();
    await expect(
      fresh.run((step) => {
        if (step === stopAt) {
          throw new SimulatedStopError(step);
        }
      }),
    ).rejects.toThrow(SimulatedStopError);

    // Fresh open MUST succeed and folder MUST be completely consistent (old or new, never mixed).
    await verifyFolderConsistency(fresh.repository, fresh.gameFolder);
    const leftState = await fresh.readState(fresh.repository, fresh.gameFolder);
    expect(
      leftState === fresh.beforeState || leftState === fresh.expectedAfterState,
      `${label} stopped after "${stopAt}" left mixed state: ${leftState}`,
    ).toBe(true);
  }
  return executedSteps;
}

describe("stopping the server at every single step of a save", () => {
  it(
    "stays consistent after stopping at every step of saving and updating a clip",
    { timeout: 20_000 },
    async () => {
      const steps = await testStopAtEveryStep("clip update", async () => {
        const { repository, gameFolder } = await makePocketLinesRepo();
        const baseStore = await openSceneFolder(repository, gameFolder);
        const firstOpen = await baseStore.open();
        const m1: MotionDocument = {
          schemaVersion: 1,
          rigs: [],
          clips: [makeClip("c1", "First")],
        };
        const s1 = await baseStore.saveAnimations({
          revision: firstOpen.revision,
          motion: m1,
          pictures: [],
          fitted: [],
        });
        if (!s1.ok) throw new Error(s1.message);

        const m2: MotionDocument = {
          schemaVersion: 1,
          rigs: [],
          clips: [makeClip("c1", "Updated")],
        };
        return {
          repository,
          gameFolder,
          beforeState: "First",
          expectedAfterState: "Updated",
          run: async (afterStep) => {
            const store = await openSceneFolder(repository, gameFolder, {
              afterStep,
            });
            const opened = await store.open();
            return store.saveAnimations({
              revision: opened.revision,
              motion: m2,
              pictures: [],
              fitted: [],
            });
          },
          readState: async (repo, folder) => {
            const store = await openSceneFolder(repo, folder);
            const opened = await store.open();
            return opened.motion?.clips[0]?.name ?? "none";
          },
        };
      });
      expect(steps).toEqual([
        "write-motion",
        "swap-scene",
        "remove-old-motion",
      ]);
    },
  );

  it(
    "stays consistent after stopping at every step of adding a picture",
    { timeout: 20_000 },
    async () => {
      const png = await makePng(64, 64, { r: 100, g: 180, b: 240 });
      const steps = await testStopAtEveryStep("add picture", async () => {
        const { repository, gameFolder } = await makePocketLinesRepo();
        return {
          repository,
          gameFolder,
          beforeState: "0",
          expectedAfterState: "1",
          run: async (afterStep) => {
            const store = await openSceneFolder(repository, gameFolder, {
              afterStep,
            });
            const opened = await store.open();
            return store.addPictures({
              revision: opened.revision,
              pictures: [{ subject: { kind: "scene" }, png }],
            });
          },
          readState: async (repo, folder) => {
            const store = await openSceneFolder(repo, folder);
            const opened = await store.open();
            return String(opened.scene.animation?.pictures.length ?? 0);
          },
        };
      });
      expect(steps).toEqual([
        "write-stored-picture",
        "write-delivery-picture",
        "write-manifest-add",
        "write-motion",
        "swap-scene",
      ]);
    },
  );

  it(
    "stays consistent after stopping at every step of replacing an Animatica picture (including full clean-up)",
    { timeout: 30_000 },
    async () => {
      const png1 = await makePng(320, 320, { r: 220, g: 50, b: 60 });
      const png2 = await makePng(320, 320, { r: 40, g: 210, b: 80 });

      const steps = await testStopAtEveryStep("replace picture", async () => {
        const { repository, gameFolder } = await makePocketLinesRepo();
        let activeAfterStep: ((step: SaveStep) => void) | undefined;
        // Same store instance writes id1, then replaces id1 -> id2 so owned cleanup runs!
        const store = await openSceneFolder(repository, gameFolder, {
          afterStep: (step) => {
            activeAfterStep?.(step);
          },
        });
        const initial = await store.open();
        const r1 = await store.replacePicture({
          revision: initial.revision,
          target: { kind: "symbol", id: "cherry" },
          expectedPictureId: "cherry-1",
          png: png1,
        });
        if (!r1.ok) throw new Error(r1.message);
        const id1 = r1.pictureId;

        let id2 = "";
        return {
          repository,
          gameFolder,
          beforeState: id1,
          expectedAfterState: "replaced",
          run: async (afterStep) => {
            activeAfterStep = afterStep;
            const opened = await store.open();
            const res = await store.replacePicture({
              revision: opened.revision,
              target: { kind: "symbol", id: "cherry" },
              expectedPictureId: id1,
              png: png2,
            });
            if (res.ok) id2 = res.pictureId;
            return res;
          },
          readState: async (repo, folder) => {
            const reader = await openSceneFolder(repo, folder);
            const opened = await reader.open();
            const current =
              opened.scene.symbols?.find((s) => s.id === "cherry")?.variantId ??
              "";
            if (current === id1) return id1;
            if (id2 === "" || current === id2) return "replaced";
            return `unexpected:${current}`;
          },
        };
      });

      expect(steps).toEqual([
        "write-stored-picture",
        "write-delivery-picture",
        "write-manifest-add",
        "swap-scene",
        "write-manifest-cleanup",
        "remove-old-delivery-picture",
        "remove-old-stored-picture",
      ]);
    },
  );

  it.each([
    ["write-motion", "clip", false],
    ["write-manifest-add", "picture", false],
    ["swap-scene", "picture", true],
  ] as const)(
    "Finding 9: kills a real server process with SIGKILL at chosen step %s (proving save not finished), leaves consistent folder, and next server takes over the dead lock",
    { timeout: 60_000 },
    async (stopStep, mode, expectCommitted) => {
      const { repository, gameFolder } = await makePocketLinesRepo();
      const realGame = await realpath(gameFolder);
      const sceneFile = join(gameFolder, "scene", "scene.json");
      const beforeSceneBytes = await readFile(sceneFile);

      const server = fork(
        join(import.meta.dirname, "stopped-server.test-support.ts"),
        [repository, gameFolder, stopStep],
      );
      onTestFinished(() => {
        server.kill("SIGKILL");
      });

      const readyMessage: unknown = await once(server, "message");
      const [{ port }] = z
        .tuple([readyMessageSchema], z.unknown())
        .parse(readyMessage);
      const opened = z
        .looseObject({ revision: z.string() })
        .parse(JSON.parse((await ask(port)).body));

      const pausedPromise = once(server, "message");
      let saveSettled = false;
      const savePromise = (async () => {
        if (mode === "clip") {
          const motion: MotionDocument = {
            schemaVersion: 1,
            rigs: [],
            clips: [makeClip("c1", "In Flight")],
          };
          return ask(port, {
            method: "PUT",
            body: JSON.stringify({
              revision: opened.revision,
              motion,
              pictures: [],
              fitted: [],
            }),
          });
        }
        const png = await makePng(64, 64, { r: 40, g: 140, b: 220 });
        return ask(port, {
          method: "POST",
          path: "/scene-store/pictures",
          headers: {
            "content-type": "image/png",
            "x-animatica-revision": opened.revision,
            "x-animatica-subject-kind": "scene",
          },
          body: png,
        });
      })()
        .then((res) => {
          saveSettled = true;
          return res;
        })
        .catch((err: unknown) => {
          saveSettled = true;
          return err;
        });

      const pausedMessage: unknown = await pausedPromise;
      const [paused] = z
        .tuple([pausedMessageSchema], z.unknown())
        .parse(pausedMessage);
      expect(paused.step).toBe(stopStep);

      // 1. Prove the save has NOT finished before killing the process!
      expect(saveSettled).toBe(false);
      // Lock file MUST exist and belong to the child PID!
      const lockRaw: unknown = JSON.parse(
        await readFile(folderLockPath(realGame), "utf8"),
      );
      const lockInfo = z
        .strictObject({
          pid: z.number().int().positive(),
          token: z.string(),
          createdAt: z.number(),
        })
        .parse(lockRaw);
      expect(lockInfo.pid).toBe(server.pid);
      if (!expectCommitted) {
        expect(await readFile(sceneFile)).toEqual(beforeSceneBytes);
      }

      // 2. Kill with real SIGKILL while paused at the chosen step.
      const exited = once(server, "exit");
      server.kill("SIGKILL");
      await exited;
      await savePromise;

      // 3. Verify folder consistency (exact old or exact new, never mixed).
      const left = await verifyFolderConsistency(repository, gameFolder);
      if (expectCommitted) {
        expect(left.scene.animation?.pictures.length).toBe(1);
      } else {
        expect(left.scene.animation).toBeUndefined();
      }

      // 4. Prove a fresh server takes over the dead process's lock and saves cleanly!
      const nextStore = await openSceneFolder(repository, gameFolder, {
        lockWaitMs: 500,
      });
      const nextOpen = await nextStore.open();
      const recovery = await nextStore.saveAnimations({
        revision: nextOpen.revision,
        motion: {
          schemaVersion: 1,
          rigs: [],
          clips: [makeClip("recovered", "After Crash")],
        },
        pictures: nextOpen.scene.animation?.pictures ?? [],
        fitted: nextOpen.scene.animation?.fitted ?? [],
      });
      expect(recovery.ok).toBe(true);
      await verifyFolderConsistency(repository, gameFolder);
    },
  );
});
