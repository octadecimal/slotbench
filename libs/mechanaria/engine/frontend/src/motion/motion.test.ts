import { motionChecksum, type MotionDocument } from "@slotbench/motion";
import { BuiltScene } from "@slotbench/scene";
import { describe, expect, it } from "vitest";
import { readScene } from "../scene/index.ts";
import {
  extractClipFacts,
  loadSceneMotion,
  motionFileName,
  shownPicturesFor,
} from "./index.ts";

const place = (x: number, y: number) => ({
  position: { x, y },
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
  visible: true,
  opacity: 1,
});

const variant = (id: string, assetId: string) => ({
  id,
  assetId,
  sourceId: `${id}-src`,
  crop: {
    source: { width: 40, height: 40 },
    region: { x: 0, y: 0, width: 40, height: 40 },
    output: { width: 40, height: 40 },
  },
  pivot: { x: 20, y: 20 },
});

function makeDoc(checksum: string, propVariant = "hero-1") {
  return BuiltScene.parse({
    projectId: "p",
    sceneId: "s",
    state: "built",
    schemaVersion: 1,
    revisionId: "1",
    hierarchy: {
      roots: ["hero", "reels", "bg"],
      elements: [
        {
          id: "hero",
          name: "Hero",
          kind: "prop",
          assetId: "hero",
          variantId: propVariant,
          children: ["hero-art"],
        },
        { id: "hero-art", name: "artwork", kind: "artwork" },
        { id: "reels", name: "cells", kind: "reels" },
        {
          id: "bg",
          name: "bg",
          kind: "background",
          assetId: "bg",
          variantId: "bg-1",
        },
      ],
    },
    layouts: {
      landscape: {
        size: { width: 200, height: 100 },
        safeArea: { x: 0, y: 0, width: 200, height: 100 },
        placements: {
          hero: place(50, 50),
          "hero-art": place(0, 0),
          reels: place(0, 0),
          bg: place(0, 0),
        },
      },
    },
    grid: {
      opening: { x: 0, y: 0, width: 100, height: 100 },
      columns: 1,
      rows: 1,
      symbols: ["sun"],
    },
    variants: [variant(propVariant, "hero"), variant("bg-1", "bg")],
    animation: {
      motion: checksum,
      pictures: propVariant === "hero-1" ? [] : ["hero-1"],
      fitted: [{ target: { kind: "element", id: "hero" }, variant: "hero-1" }],
    },
  });
}

const sampleMotion: MotionDocument = {
  schemaVersion: 1,
  rigs: [
    {
      target: { kind: "element", id: "hero" },
      variant: variant("hero-1", "hero"),
      bones: [{ id: "root", name: "root", joint: { x: 20, y: 20 } }],
      parts: [
        {
          id: "body",
          pictureId: "hero-1",
          region: { x: 0, y: 0, width: 40, height: 40 },
          mesh: {
            vertices: [
              [0, 0, [["root", 1]]],
              [40, 0, [["root", 1]]],
              [0, 40, [["root", 1]]],
            ],
            indices: [0, 1, 2],
          },
        },
      ],
    },
  ],
  clips: [
    {
      kind: "movement",
      id: "hop",
      name: "hop",
      target: { kind: "element", id: "hero" },
      length: 500,
      hold: 0,
      strength: 1,
      easing: "even",
      whole: [{ at: 0, pose: [0, -10, 0, 1, 1] }],
      bones: [],
    },
  ],
};

describe("loadSceneMotion", () => {
  it("loads a valid motion document matching the scene checksum", async () => {
    const checksum = await motionChecksum(sampleMotion);
    const scene = readScene(makeDoc(checksum));
    const loaded = await loadSceneMotion(scene, sampleMotion);
    expect(loaded.motion?.checksum).toBe(checksum);
    expect(loaded.clips?.map((c) => c.name)).toEqual(["hop"]);
    expect(loaded.warnings).toBeUndefined();
    expect(motionFileName(checksum)).toBe(
      `scene/motion-${checksum.slice(0, 8)}.json`,
    );
  });

  it("warns with file and path and plays nothing when the file is missing or its checksum differs", async () => {
    const checksum = await motionChecksum(sampleMotion);
    const scene = readScene(makeDoc(checksum));
    const missing = await loadSceneMotion(
      scene,
      undefined,
      motionFileName(checksum),
    );
    expect(missing.motion).toBeUndefined();
    expect(missing.warnings?.some((w) => w.message.includes("motion-"))).toBe(
      true,
    );

    const wrong = await loadSceneMotion(
      readScene(makeDoc("0".repeat(64))),
      sampleMotion,
      "scene/motion-00000000.json",
    );
    expect(wrong.motion).toBeUndefined();
    expect(
      wrong.warnings?.some(
        (w) =>
          w.message.includes("scene/motion-00000000.json") &&
          w.message.includes("animation.motion"),
      ),
    ).toBe(true);
  });

  it("warns on invalid motion JSON or read problems with a single warning (no duplicate missing-document)", async () => {
    const checksum = await motionChecksum(sampleMotion);
    const file = motionFileName(checksum);
    const scene = readScene(makeDoc(checksum));

    const invalid = await loadSceneMotion(scene, { schemaVersion: 99 }, file);
    expect(invalid.motion).toBeUndefined();
    expect(invalid.warnings).toHaveLength(1);
    expect(invalid.warnings?.[0]?.message).toContain("Unsupported");

    const oversize = await loadSceneMotion(
      scene,
      undefined,
      file,
      "The scene's animation file is too large.",
    );
    expect(oversize.motion).toBeUndefined();
    expect(oversize.warnings).toHaveLength(1);
    expect(oversize.warnings?.[0]?.message).toContain("too large");
  });

  it("keeps a prop's fitted picture in shownPicturesFor even before kept is recorded", async () => {
    const checksum = await motionChecksum(sampleMotion);
    const doc = makeDoc(checksum, "hero-2");
    const pics = shownPicturesFor(
      doc,
      sampleMotion,
      "landscape",
      undefined,
      new Set(["hero-1", "hero-2", "bg-1"]),
    );
    expect(pics.get("element:hero")).toBe("hero-1");
    expect(pics.get("element:bg")).toBe("bg-1");
  });
});

describe("extractClipFacts", () => {
  const movement = {
    kind: "movement" as const,
    id: "opens",
    name: "opens",
    target: { kind: "element" as const, id: "hero" },
    length: 4_000,
    strength: 1,
    hold: 0,
    easing: "even" as const,
    bones: [],
  };

  it("tells where a movement's loop starts, and nothing without one", () => {
    const [looping, once] = extractClipFacts({
      schemaVersion: 1,
      rigs: [],
      clips: [
        { ...movement, loop: { start: 1_270, end: 4_000 } },
        { ...movement, id: "once", name: "once" },
      ],
    });
    expect(looping).toMatchObject({ repeating: true, loopStart: 1_270 });
    expect(once).not.toHaveProperty("loopStart");
  });
});
