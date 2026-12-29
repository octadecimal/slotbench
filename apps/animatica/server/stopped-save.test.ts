import { fork } from "node:child_process";
import { once } from "node:events";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { Clip, MotionDocument } from "@slotbench/motion";
import { describe, expect, it, onTestFinished } from "vitest";
import { z } from "zod";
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
  it("stays consistent after stopping at every step of saving and updating a clip", async () => {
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
    expect(steps).toEqual(["write-motion", "swap-scene", "remove-old-motion"]);
  });

  it("stays consistent after stopping at every step of adding a picture", async () => {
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
  });

  it(
    "stays consistent after stopping at every step of replacing an Animatica picture (including full clean-up)",
    { timeout: 30_000 },
    async () => {
      const png1 = await makePng(320, 320, { r: 220, g: 50, b: 60 });
      const png2 = await makePng(320, 320, { r: 40, g: 210, b: 80 });

      const steps = await testStopAtEveryStep("replace picture", async () => {
        const { repository, gameFolder } = await makePocketLinesRepo();
        const baseStore = await openSceneFolder(repository, gameFolder);
        const initial = await baseStore.open();
        // First replace cherry-1 -> animatica-cherry-<hash1>.
        const r1 = await baseStore.replacePicture({
          revision: initial.revision,
          target: { kind: "symbol", id: "cherry" },
          expectedPictureId: "cherry-1",
          png: png1,
        });
        if (!r1.ok) throw new Error(r1.message);
        const id1 = r1.pictureId;

        // Second replace animatica-cherry-<hash1> -> animatica-cherry-<hash2> with no keepPictures,
        // exercising EVERY single write AND clean-up step!
        let id2 = "";
        return {
          repository,
          gameFolder,
          beforeState: id1,
          expectedAfterState: "replaced",
          run: async (afterStep) => {
            const store = await openSceneFolder(repository, gameFolder, {
              afterStep,
            });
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
            const store = await openSceneFolder(repo, folder);
            const opened = await store.open();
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

  it(
    "leaves a consistent old or new folder when a real server process is killed with SIGKILL mid-save",
    { timeout: 120_000 },
    async () => {
      // Build a large motion document so writing takes multiple disk steps and SIGKILL catches it mid-save.
      const manyClips: Clip[] = Array.from({ length: 400 }, (_, i) =>
        makeClip(
          `clip-${i.toString()}`,
          `Clip ${i.toString()} — ${"long ".repeat(40)}`,
        ),
      );
      const largeMotion: MotionDocument = {
        schemaVersion: 1,
        rigs: [],
        clips: manyClips,
      };

      let stoppedInTime = false;
      for (let attempt = 0; attempt < 8 && !stoppedInTime; attempt += 1) {
        const { repository, gameFolder } = await makePocketLinesRepo();
        const server = fork(
          join(import.meta.dirname, "stopped-server.test-support.ts"),
          [repository, gameFolder],
        );
        onTestFinished(() => {
          server.kill("SIGKILL");
        });
        const message: unknown = await once(server, "message");
        const [port] = z
          .tuple([z.number().int().positive()], z.unknown())
          .parse(message);
        const opened = z
          .looseObject({ revision: z.string() })
          .parse(JSON.parse((await ask(port)).body));

        const sceneDir = join(gameFolder, "scene");
        const sceneFile = join(sceneDir, "scene.json");
        const fingerprint = async () => {
          const info = await stat(sceneFile);
          return JSON.stringify([
            await readdir(sceneDir),
            info.size,
            info.mtimeMs,
          ]);
        };
        const start = await fingerprint();
        const savePromise = ask(port, {
          method: "PUT",
          body: JSON.stringify({
            revision: opened.revision,
            motion: largeMotion,
            pictures: [],
            fitted: [],
          }),
        }).catch((error: unknown) => error);

        while ((await fingerprint()) === start) {
          await setImmediate();
        }
        const exit = once(server, "exit");
        server.kill("SIGKILL");
        await exit;
        await savePromise;

        const left = await verifyFolderConsistency(repository, gameFolder);
        const clipCount = left.motion?.clips.length ?? 0;
        expect(clipCount === 0 || clipCount === manyClips.length).toBe(true);

        const filesInScene = await readdir(sceneDir);
        if (filesInScene.length > 2 || clipCount === 0) {
          stoppedInTime = true;
        }
      }
      expect(stoppedInTime).toBe(true);
    },
  );
});
