import type * as FsPromises from "node:fs/promises";
import { realpath } from "node:fs/promises";
import { dirname, relative } from "node:path";
import type { MotionDocument } from "@slotbench/motion";
import { describe, expect, it, vi } from "vitest";
import { isInside } from "./json-file.ts";
import { openSceneFolder } from "./scene-folder.ts";
import { makePng, makePocketLinesRepo } from "./studio.test-support.ts";

interface FileOpEvent {
  readonly op: "write" | "flush" | "rename" | "link";
  readonly path: string;
  readonly to?: string;
}

const recordedOps: FileOpEvent[] = [];

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  return {
    ...actual,
    async open(
      ...args: Parameters<typeof actual.open>
    ): ReturnType<typeof actual.open> {
      const handle = await actual.open(...args);
      const filePath = String(args[0]);
      const originalWriteFile = handle.writeFile.bind(handle);
      const originalSync = handle.sync.bind(handle);
      handle.writeFile = async (
        ...writeArgs: Parameters<typeof handle.writeFile>
      ) => {
        await originalWriteFile(...writeArgs);
        recordedOps.push({ op: "write", path: filePath });
      };
      handle.sync = async () => {
        await originalSync();
        recordedOps.push({ op: "flush", path: filePath });
      };
      return handle;
    },
    async rename(
      oldPath: Parameters<typeof actual.rename>[0],
      newPath: Parameters<typeof actual.rename>[1],
    ): Promise<void> {
      await actual.rename(oldPath, newPath);
      recordedOps.push({
        op: "rename",
        path: String(oldPath),
        to: String(newPath),
      });
    },
    async link(
      existingPath: Parameters<typeof actual.link>[0],
      newPath: Parameters<typeof actual.link>[1],
    ): Promise<void> {
      await actual.link(existingPath, newPath);
      recordedOps.push({
        op: "link",
        path: String(existingPath),
        to: String(newPath),
      });
    },
  };
});

describe("Finding 9: atomic file write -> flush -> rename ordering", () => {
  it("writes to a temp file in the same folder, flushes (fsync), and renames for every saved file", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const realGame = await realpath(gameFolder);
    const store = await openSceneFolder(repository, gameFolder);
    const opened = await store.open();

    // Clear setup copy operations; observe only store writes.
    recordedOps.length = 0;

    // 1. Add a picture (writes stored PNG, delivery PNG, manifest, motion, scene).
    const png64 = await makePng(64, 64, { r: 25, g: 150, b: 225 });
    const added = await store.addPictures({
      revision: opened.revision,
      pictures: [{ subject: { kind: "scene" }, png: png64 }],
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;

    // 2. Save animations (writes new motion + scene).
    const motion: MotionDocument = {
      schemaVersion: 1,
      rigs: [],
      clips: [
        {
          kind: "effect",
          id: "spark",
          name: "Spark",
          place: { kind: "screen" },
          length: 900,
          recipe: { kind: "glow", color: 0xffcc00, opacity: 0.9, radius: 16 },
        },
      ],
    };
    const saved = await store.saveAnimations({
      revision: added.revision,
      motion,
      pictures: added.scene.animation?.pictures ?? [],
      fitted: added.scene.animation?.fitted ?? [],
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    // 3. Replace cherry symbol (writes stored PNG, delivery PNG, manifest, scene).
    const cherryPng = await makePng(320, 320, { r: 230, g: 40, b: 60 });
    const replaced = await store.replacePicture({
      revision: saved.revision,
      target: { kind: "symbol", id: "cherry" },
      expectedPictureId: "cherry-1",
      png: cherryPng,
    });
    expect(replaced.ok).toBe(true);

    // Filter commits (link for new files, rename for replaced files) targeting files inside the game folder.
    const gameCommits = recordedOps
      .map((event, index) => ({ event, index }))
      .filter(
        ({ event }) =>
          (event.op === "rename" || event.op === "link") &&
          event.to !== undefined &&
          isInside(realGame, event.to),
      );

    // Must have covered stored PNG, delivery PNG, manifest.json, motion-*.json, and scene.json!
    const targets = gameCommits.map(({ event }) =>
      relative(realGame, event.to ?? "").replaceAll("\\", "/"),
    );
    expect(targets.some((t) => t.startsWith("scene/art/"))).toBe(true);
    expect(targets.some((t) => t.startsWith("assets/images/"))).toBe(true);
    expect(targets).toContain("assets/manifest.json");
    expect(targets.some((t) => /^scene\/motion-.*\.json$/.test(t))).toBe(true);
    expect(targets).toContain("scene/scene.json");

    // For EVERY SINGLE committed file, prove strict order: write(tmp) -> flush(tmp) -> link/rename(tmp -> target)!
    for (const { event, index: commitIdx } of gameCommits) {
      const tmpPath = event.path;
      const targetPath = event.to ?? "";
      expect(dirname(tmpPath)).toBe(dirname(targetPath));

      const writeIdx = recordedOps.findIndex(
        (op, i) => i < commitIdx && op.op === "write" && op.path === tmpPath,
      );
      const flushIdx = recordedOps.findIndex(
        (op, i) => i < commitIdx && op.op === "flush" && op.path === tmpPath,
      );
      expect(
        writeIdx,
        `missing write for ${targetPath}`,
      ).toBeGreaterThanOrEqual(0);
      expect(flushIdx, `missing flush for ${targetPath}`).toBeGreaterThan(
        writeIdx,
      );
      expect(
        commitIdx,
        `${event.op} before flush for ${targetPath}`,
      ).toBeGreaterThan(flushIdx);
    }
  });
});
