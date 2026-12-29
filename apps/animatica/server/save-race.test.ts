import { readFile, rename, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Clip, MotionDocument } from "@slotbench/motion";
import { describe, expect, it } from "vitest";
import { openSceneFolder } from "./scene-folder.ts";
import { makePocketLinesRepo, temporaryFolder } from "./studio.test-support.ts";

function sampleMotion(name: string): MotionDocument {
  const clip: Clip = {
    kind: "effect",
    id: "sparkle",
    name,
    place: { kind: "screen" },
    length: 1000,
    recipe: {
      kind: "glow",
      color: 0xffdd44,
      opacity: 0.8,
      radius: 24,
    },
  };
  return { schemaVersion: 1, rigs: [], clips: [clip] };
}

describe("save races between check and swap", () => {
  it("keeps external scene.json edits made between initial check and swap", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const scenePath = join(gameFolder, "scene", "scene.json");
    const externalContent = "Someone else changed scene.json.\n";

    const store = await openSceneFolder(repository, gameFolder, {
      beforeSwap: async () => {
        await writeFile(scenePath, externalContent, "utf8");
      },
    });
    const opened = await store.open();
    const saved = await store.saveAnimations({
      revision: opened.revision,
      motion: sampleMotion("Mine"),
      pictures: [],
      fitted: [],
    });

    expect(saved).toMatchObject({ ok: false, why: "changed-on-disk" });
    expect(await readFile(scenePath, "utf8")).toBe(externalContent);
  });

  it("writes nothing outside when scene folder becomes a symlink between check and swap", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const outside = await temporaryFolder();
    const originalScene = await readFile(
      join(gameFolder, "scene", "scene.json"),
      "utf8",
    );
    await writeFile(join(outside, "scene.json"), originalScene, "utf8");

    const store = await openSceneFolder(repository, gameFolder, {
      beforeSwap: async () => {
        await rename(join(gameFolder, "scene"), join(gameFolder, "scene-old"));
        await symlink(outside, join(gameFolder, "scene"), "junction");
      },
    });
    const opened = await store.open();

    await expect(
      store.saveAnimations({
        revision: opened.revision,
        motion: sampleMotion("Mine"),
        pictures: [],
        fitted: [],
      }),
    ).rejects.toThrow("has moved");
    expect(await readFile(join(outside, "scene.json"), "utf8")).toBe(
      originalScene,
    );
  });
});
