import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Clip, MotionDocument, Rig } from "@slotbench/motion";
import { BuiltScene } from "@slotbench/scene";
import { describe, expect, it } from "vitest";
import {
  computeSizeCosts,
  computeSizes,
  openDocument,
  type OpenedScene,
  type PictureFile,
  type SceneStore,
  type SizeCosts,
  type SizeCostsCalculator,
  type SizeCostsInput,
} from "./index.js";
import { computeSizeTotals, mergeSizes } from "./sizes.js";

const scene = BuiltScene.parse(
  JSON.parse(
    readFileSync(
      resolve(
        import.meta.dirname,
        "../../../shared/scene/fixtures/whole-game.json",
      ),
      "utf8",
    ),
  ),
);
delete scene.animation;

const allPictures: Record<string, PictureFile> = Object.fromEntries(
  scene.variants.map((v, at) => [
    v.id,
    { file: `${v.id}.webp`, bytes: 1000 + at },
  ]),
);

function rig(at: number): Rig {
  const symbol = scene.symbols?.[at];
  const variant = scene.variants.find((v) => v.id === symbol?.variantId);
  if (!symbol || !variant) throw new Error("Expected a symbol with a picture");
  const { width, height } = variant.crop.output;
  return {
    target: { kind: "symbol", id: symbol.id },
    variant,
    bones: [{ id: "root", name: "root", joint: { x: 100, y: 100 } }],
    parts: [
      {
        id: "body",
        pictureId: variant.id,
        region: { x: 0, y: 0, width, height },
        mesh: {
          vertices: [
            [0, 0, [["root", 1]]],
            [100, 0, [["root", 1]]],
            [50, 100, [["root", 1]]],
          ],
          indices: [0, 1, 2],
        },
      },
    ],
  };
}

function effect(id: string, pictureId?: string): Clip {
  return {
    kind: "effect",
    id,
    name: id,
    place: { kind: "screen" },
    length: 1500,
    recipe: {
      kind: "particles",
      emission: { kind: "burst", count: id.length },
      life: [400, 800],
      speed: [50, 150],
      angle: [-1, 1],
      drag: 0.1,
      gravity: 200,
      spin: [-2, 2],
      size: [[0, 24]],
      opacity: [
        [0, 1],
        [1, 0],
      ],
      color: [[0, 0xffcc00]],
      sprite:
        pictureId === undefined
          ? { kind: "shape", shape: "star" }
          : { kind: "picture", pictureId },
    },
  };
}

function movement(id: string, of: Rig): Clip {
  return {
    kind: "movement",
    id,
    name: id,
    target: of.target,
    length: 800,
    strength: 1,
    hold: 100,
    easing: "soft",
    bones: [
      {
        boneId: "root",
        keys: [
          { at: 0, pose: [0, 0, 0, 1, 1] },
          { at: 1, pose: [0, 0, 0, 1, 1] },
        ],
      },
    ],
  };
}

const shared = scene.variants[0]?.id;
if (shared === undefined) throw new Error("Expected a picture");

const small: MotionDocument = {
  schemaVersion: 1,
  rigs: [],
  clips: [effect("one")],
};
const many: MotionDocument = {
  schemaVersion: 1,
  rigs: [rig(0), rig(1)],
  clips: [
    ...Array.from({ length: 12 }, (_, at) => effect(`fx-${at.toString()}`)),
    effect("shares-a", shared),
    effect("shares-b", shared),
    movement("move-a", rig(0)),
    movement("move-b", rig(1)),
  ],
};

interface Call {
  readonly input: SizeCostsInput;
  readonly answer: () => Promise<void>;
}

/** A calculator that answers only when the test says so, in any order. */
function heldCalculator() {
  const calls: Call[] = [];
  let closed = false;
  const calculator: SizeCostsCalculator = {
    calculate(input) {
      let resolveWith: (costs: SizeCosts) => void = () => undefined;
      const result = new Promise<SizeCosts>((done) => {
        resolveWith = done;
      });
      calls.push({
        input,
        async answer() {
          const { motion, pictureFiles } = input;
          resolveWith(computeSizeCosts(input.scene, motion, pictureFiles));
          await result;
        },
      });
      return result;
    },
    close() {
      closed = true;
    },
  };
  return { calculator, calls, isClosed: () => closed };
}

async function open(
  motion: MotionDocument | undefined,
  pictureFiles = allPictures,
) {
  const opened: OpenedScene = {
    scene,
    motion,
    revision: "1",
    pictureFiles,
    clientSize: { baseBytes: 1000, motionPlayerBytes: 200 },
    motionChecksum: motion ? "a".repeat(64) : undefined,
  };
  const unused = () => Promise.reject(new Error("Not used here"));
  const store: SceneStore = {
    open: () => Promise.resolve(opened),
    readPicture: unused,
    saveAnimations: unused,
    addPictures: unused,
    replacePicture: unused,
  };
  const held = heldCalculator();
  const doc = await openDocument(store, { sizeCosts: held.calculator });
  return { doc, ...held };
}

/** What the sizes are when they are all worked out in one go. */
function inOneGo(state: {
  readonly scene: BuiltScene;
  readonly motion: MotionDocument | undefined;
  readonly pictureFiles: Readonly<Record<string, PictureFile>>;
}) {
  return computeSizes(state.scene, state.motion, state.pictureFiles, {
    clientSize: { baseBytes: 1000, motionPlayerBytes: 200 },
  });
}

/** What an element was last known to cost, before the change on the way. */
function lastKnown(
  of: Rig,
  entry: {
    readonly hasRig: boolean;
    readonly meshBytes: number;
    readonly clipsBytes: number;
    readonly clipCount: number;
  },
): SizeCosts {
  const key = `symbol:${of.target.id}`;
  return {
    rigsBytes: entry.hasRig ? entry.meshBytes : 0,
    clips: [],
    elements: {
      [key]: {
        targetKey: key,
        totalBytes: entry.meshBytes + entry.clipsBytes,
        hasExtraRigPictures: false,
        hasSharedPicture: false,
        soleAnimation: false,
        ...entry,
      },
    },
  };
}

function waitingFor(motion: MotionDocument, costs: SizeCosts) {
  const totals = computeSizeTotals(scene, motion, allPictures);
  return mergeSizes(totals, motion, costs, false);
}

describe("a part with no number yet", () => {
  const added = rig(0);
  const key = `symbol:${added.target.id}`;
  const rigged: MotionDocument = {
    schemaVersion: 1,
    rigs: [added],
    clips: [movement("move", added)],
  };

  it("is not known, not 0, for a first joint set", () => {
    const sizes = waitingFor(
      rigged,
      lastKnown(added, {
        hasRig: false,
        meshBytes: 0,
        clipsBytes: 100,
        clipCount: 1,
      }),
    );
    expect(sizes.rigsBytes).toBe("not-known");
    expect(sizes.elements[key]).toMatchObject({
      meshBytes: "not-known",
      clipsBytes: 100,
      totalBytes: 100,
    });
  });

  it("is not known, not 0, for an element's first clip", () => {
    const sizes = waitingFor(
      rigged,
      lastKnown(added, {
        hasRig: true,
        meshBytes: 500,
        clipsBytes: 0,
        clipCount: 0,
      }),
    );
    expect(sizes.rigsBytes).toBe(500);
    expect(sizes.elements[key]).toMatchObject({
      meshBytes: 500,
      clipsBytes: "not-known",
      totalBytes: 500,
    });
  });
});

describe("sizes with costs worked out elsewhere", () => {
  it.each([
    ["a small document", small, allPictures],
    ["many clips, joint sets and shared pictures", many, allPictures],
    ["a missing picture", many, {}],
  ] as const)(
    "settle on the same numbers for %s",
    async (_, motion, pictures) => {
      const { doc, calls } = await open(motion, pictures);
      const first = doc.read().sizes;
      expect(first.totalBytes).toBe(inOneGo(doc.read()).totalBytes);
      await calls[0]?.answer();
      expect(doc.read().sizes).toEqual(inOneGo(doc.read()));
    },
  );

  it("keeps the last numbers while new ones are on the way", async () => {
    const { doc, calls } = await open(many);
    await calls[0]?.answer();
    const before = doc.read();
    doc.run({ kind: "add-clip", clip: effect("late") });
    const { sizes } = doc.read();
    expect(sizes.totalBytes).toBe(inOneGo(doc.read()).totalBytes);
    expect(sizes.clips).toEqual(before.sizes.clips);
    expect(sizes.rigsBytes).toBe(before.sizes.rigsBytes);
    expect(sizes.elements["scene"]?.totalBytes).toBe(
      before.sizes.elements["scene"]?.totalBytes,
    );
    await calls[1]?.answer();
    expect(doc.read().sizes).toEqual(inOneGo(doc.read()));
  });

  it("says not known for an element that has no number yet", async () => {
    const { doc } = await open(small);
    const { sizes } = doc.read();
    expect(sizes.clips).toEqual([]);
    expect(sizes.elements["scene"]).toMatchObject({
      totalBytes: "not-known",
      clipCount: 1,
    });
  });

  it.each([
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ])("shows only the newest answer, arriving %i %i %i", async (...order) => {
    const { doc, calls } = await open(small);
    doc.run({ kind: "add-clip", clip: effect("two") });
    doc.run({ kind: "add-clip", clip: effect("three") });
    let changes = 0;
    doc.subscribe(() => {
      changes += 1;
    });
    for (const at of order) {
      await calls[at]?.answer();
      const settled = order.indexOf(2) <= order.indexOf(at);
      expect(doc.read().sizes.clips).toEqual(
        settled ? inOneGo(doc.read()).clips : [],
      );
    }
    expect(changes).toBe(1);
  });

  it("drops an answer that Undo has overtaken, and asks nothing twice", async () => {
    const { doc, calls } = await open(small);
    await calls[0]?.answer();
    const first = doc.read().sizes;
    doc.run({ kind: "add-clip", clip: effect("two") });
    doc.undo();
    expect(doc.read().sizes).toEqual(first);
    await calls[1]?.answer();
    expect(doc.read().sizes).toEqual(first);
    expect(calls).toHaveLength(2);
    doc.redo();
    expect(calls).toHaveLength(3);
  });

  it("ignores answers once disposed and closes the calculator", async () => {
    const { doc, calls, isClosed } = await open(small);
    let changes = 0;
    doc.subscribe(() => {
      changes += 1;
    });
    doc.dispose();
    await calls[0]?.answer();
    expect(changes).toBe(0);
    expect(isClosed()).toBe(true);
  });
});
