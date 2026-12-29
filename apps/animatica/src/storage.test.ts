import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openDocument } from "@slotbench/animatica-document";
import type { Clip } from "@slotbench/motion";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  makePng,
  makePocketLinesRepo,
  startServer,
  verifyFolderConsistency,
} from "../server/studio.test-support.ts";
import { sceneStore } from "./storage.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

async function connectPageStore() {
  const place = await makePocketLinesRepo();
  const running = await startServer(place);
  const origin = `http://127.0.0.1:${running.port.toString()}`;
  const realFetch = fetch;
  vi.stubGlobal(
    "fetch",
    (input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const method = init?.method ?? "GET";
      if (method !== "GET") headers.set("origin", origin);
      const target = typeof input === "string" ? new URL(input, origin) : input;
      return realFetch(target, { ...init, headers });
    },
  );
  return {
    ...place,
    ...running,
    copyFolder: join(place.copies, "0"),
  };
}

function makeGlow(id: string, name: string, radius = 24): Clip {
  return {
    kind: "effect",
    id,
    name,
    place: { kind: "screen" },
    length: 1000,
    recipe: {
      kind: "glow",
      color: 0xffcc44,
      opacity: 0.8,
      radius,
    },
  };
}

describe("browser storage over HTTP", () => {
  it("runs open, clip commands, gesture undo, save, addPictures, and replacePicture end-to-end over HTTP", async () => {
    const { repository, copyFolder } = await connectPageStore();
    const doc = await openDocument(sceneStore);

    expect(doc.read().title).toBe("Pocket Lines");
    expect(doc.read().saveState).toEqual({ status: "saved" });
    expect(doc.read().problems).toEqual([]);
    expect(doc.read().sizes.clientBytes).toBe("not-known");
    expect(doc.read().sizes.artworkBytes).toBeGreaterThan(0);

    // Add clip and drag radius 40 times in one gesture.
    expect(
      doc.run({ kind: "add-clip", clip: makeGlow("g1", "Glow", 10) }),
    ).toEqual({
      ok: true,
      changed: true,
    });
    for (let r = 11; r <= 50; r += 1) {
      doc.run(
        { kind: "change-clip", clipId: "g1", clip: makeGlow("g1", "Glow", r) },
        { gesture: "drag-radius" },
      );
    }
    doc.endGesture();
    expect(await doc.save()).toEqual({ status: "saved" });
    await verifyFolderConsistency(repository, copyFolder);

    // Undo gesture in one step and save over HTTP.
    expect(doc.undo()).toBe(true);
    expect(await doc.save()).toEqual({ status: "saved" });
    const reopened = await sceneStore.open();
    const clip = reopened.motion?.clips.find((c) => c.id === "g1");
    expect(clip?.kind).toBe("effect");
    if (clip?.kind === "effect" && clip.recipe.kind === "glow") {
      expect(clip.recipe.radius).toBe(10);
    }

    // Add a picture over HTTP and read its bytes back over HTTP.
    const png64 = await makePng(64, 64, { r: 250, g: 120, b: 40 });
    const added = await doc.addPictures([
      { subject: { kind: "scene" }, png: png64 },
    ]);
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    const addedId = added.added[0]?.id ?? "";
    const readBack = await sceneStore.readPicture(addedId);
    expect(Buffer.from(readBack)).toEqual(png64);

    // Replace cherry symbol over HTTP, then undo and restore original cherry-1 over HTTP.
    const cherryPng = await makePng(320, 320, { r: 220, g: 30, b: 80 });
    const replaced = await doc.replacePicture({
      target: { kind: "symbol", id: "cherry" },
      png: cherryPng,
    });
    expect(replaced.ok).toBe(true);
    if (!replaced.ok) return;
    expect(
      doc.read().scene.symbols?.find((s) => s.id === "cherry")?.variantId,
    ).toBe(replaced.pictureId);

    expect(doc.undo()).toBe(true);
    expect(await doc.save()).toEqual({ status: "saved" });
    expect(
      doc.read().scene.symbols?.find((s) => s.id === "cherry")?.variantId,
    ).toBe("cherry-1");

    await verifyFolderConsistency(repository, copyFolder);
  });

  it("reports changed-on-disk over HTTP without losing local changes", async () => {
    const { copyFolder } = await connectPageStore();
    const doc = await openDocument(sceneStore);
    doc.run({ kind: "add-clip", clip: makeGlow("g1", "Kept") });

    // Modify scene.json externally on disk.
    const scenePath = join(copyFolder, "scene", "scene.json");
    const raw = await readFile(scenePath, "utf8");
    await writeFile(
      scenePath,
      raw.replace('"win outlines"', '"win lines"'),
      "utf8",
    );

    const state = await doc.save();
    expect(state).toMatchObject({
      status: "not-saved",
      why: "changed-on-disk",
    });
    expect(doc.read().motion?.clips.find((c) => c.id === "g1")?.name).toBe(
      "Kept",
    );
  });

  it("rejects when a non-JSON server answers", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        new Response("<html></html>", {
          headers: { "content-type": "text/html" },
        }),
      ),
    );
    await expect(sceneStore.open()).rejects.toThrow("did not answer");
  });
});
