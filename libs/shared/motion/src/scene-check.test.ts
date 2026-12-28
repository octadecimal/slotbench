import { readFileSync } from "node:fs";
import { BuiltScene, type Matrix } from "@slotbench/scene";
import { describe, expect, it } from "vitest";
import {
  momentAt,
  motionChecksum,
  problems,
  readMotion,
  resolvePlace,
  rigKey,
  targetKey,
  type MotionDocument,
  type Movement,
  type Pose,
  type Rig,
} from "./index.js";

const pocketFixture: unknown = JSON.parse(
  readFileSync(
    new URL(import.meta.resolve("@slotbench/scene/fixtures/pocket-table.json")),
    "utf8",
  ),
);

const wholeGameFixture: unknown = JSON.parse(
  readFileSync(
    new URL(import.meta.resolve("@slotbench/scene/fixtures/whole-game.json")),
    "utf8",
  ),
);

const pose = (x = 0, angle = 0): Pose => [x, 0, angle, 1, 1];
const track = (first: Pose, last = first) => [
  { at: 0, pose: first },
  { at: 1, pose: last },
];

function makeRig(
  target: Rig["target"],
  variant: BuiltScene["variants"][number],
  bones: Rig["bones"] = [
    { id: "body", name: "Body", joint: { x: 0, y: 0 } },
    { id: "arm", name: "Arm", parentId: "body", joint: { x: 2, y: 2 } },
  ],
): Rig {
  return {
    target,
    variant,
    bones,
    parts: [
      {
        id: "main",
        pictureId: variant.id,
        region: {
          x: 0,
          y: 0,
          width: variant.crop.output.width,
          height: variant.crop.output.height,
        },
        mesh: {
          vertices: [
            [0, 0, [[bones[0]!.id, 1]]],
            [10, 0, [[bones[0]!.id, 1]]],
            [0, 10, [[bones[0]!.id, 1]]],
          ],
          indices: [0, 1, 2],
        },
      },
    ],
  };
}

function makeMove(
  id: string,
  target: Movement["target"],
  boneIds: string[] = ["body"],
  whole?: Pose,
): Movement {
  return {
    kind: "movement",
    id,
    name: id,
    target,
    length: 1000,
    strength: 1,
    hold: 0,
    easing: "even",
    ...(whole ? { whole: track(whole) } : {}),
    bones: boneIds.map((boneId) => ({
      boneId,
      keys: track(pose(), pose(0, Math.PI / 2)),
    })),
  };
}

describe("scene and animation checks (animatica-foundation/7a)", () => {
  it("reports a missing motion document when scene.animation is present", () => {
    const scene = BuiltScene.parse(wholeGameFixture);
    scene.animation = {
      motion: "a".repeat(64),
      pictures: [],
      fitted: [],
    };
    const issues = problems(scene, undefined);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      code: "missing-document",
      source: "scene",
      path: ["animation", "motion"],
    });
  });

  it("reports a wrong checksum when the calculated checksum differs from scene.animation.motion", async () => {
    const scene = BuiltScene.parse(wholeGameFixture);
    const motion = readMotion({ schemaVersion: 1, rigs: [], clips: [] });
    const checksum = await motionChecksum(motion);
    scene.animation = {
      motion: "0".repeat(64),
      pictures: [],
      fitted: [],
    };
    const issues = problems(scene, { document: motion, checksum });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      code: "wrong-checksum",
      source: "scene",
      path: ["animation", "motion"],
    });
  });

  it("distinguishes picture-changed (not looked at) from picture-kept (previous kept)", async () => {
    const scene = BuiltScene.parse(wholeGameFixture);
    const frameEl = scene.hierarchy.elements.find((e) => e.id === "frame")!;
    if (!("variantId" in frameEl)) throw new Error("Expected frame variantId");
    const currentVariant = frameEl.variantId;
    const oldVariant = "old-frame-v";

    const propEl = scene.hierarchy.elements.find((e) => e.kind === "prop")!;
    if (!("variantId" in propEl)) throw new Error("Expected prop variantId");
    const propCurrentVariant = propEl.variantId;

    const frameRig = makeRig(
      { kind: "element", id: "frame" },
      {
        ...scene.variants.find((v) => v.id === currentVariant)!,
        id: oldVariant,
      },
    );
    const propRig = makeRig(
      { kind: "element", id: propEl.id },
      {
        ...scene.variants.find((v) => v.id === propCurrentVariant)!,
        id: "old-prop-v",
      },
    );
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [frameRig, propRig],
      clips: [],
    });
    const checksum = await motionChecksum(motion);

    scene.animation = {
      motion: checksum,
      pictures: [],
      fitted: [
        {
          target: { kind: "element", id: "frame" },
          variant: oldVariant,
        },
        {
          target: { kind: "element", id: propEl.id },
          variant: "old-prop-v",
          kept: propCurrentVariant,
        },
      ],
    };

    const issues = problems(scene, { document: motion, checksum });
    expect(issues).toHaveLength(2);
    expect(issues[0]).toMatchObject({
      code: "picture-changed",
      source: "scene",
      path: ["animation", "fitted", 0],
    });
    expect(issues[1]).toMatchObject({
      code: "picture-kept",
      source: "scene",
      path: ["animation", "fitted", 1],
    });
    expect(issues[0]!.message).not.toBe(issues[1]!.message);
  });

  it("checks hidden elements and scatter symbols not in grid.symbols across layouts and looks", async () => {
    const scene = BuiltScene.parse(wholeGameFixture);
    const propEl = scene.hierarchy.elements.find((e) => e.kind === "prop")!;
    if (!("variantId" in propEl)) throw new Error("Expected prop variantId");
    // Hide the prop in landscape
    scene.layouts.landscape.placements[propEl.id]!.visible = false;
    // Pick a symbol that is in scene.symbols (or add one not in grid.symbols)
    const scatterSymId = "scatter.special";
    const baseSym = scene.symbols![0]!;
    scene.symbols!.push({
      ...baseSym,
      id: scatterSymId,
      name: "Scatter",
    });

    const propRig = makeRig(
      { kind: "element", id: propEl.id },
      {
        ...scene.variants.find((v) => v.id === propEl.variantId)!,
        id: "stale-prop-v",
      },
    );
    const symRig = makeRig(
      { kind: "symbol", id: scatterSymId },
      {
        ...scene.variants.find((v) => v.id === baseSym.variantId)!,
        id: "stale-sym-v",
      },
    );
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [propRig, symRig],
      clips: [],
    });
    const checksum = await motionChecksum(motion);
    scene.animation = {
      motion: checksum,
      pictures: [],
      fitted: [
        { target: { kind: "element", id: propEl.id }, variant: "stale-prop-v" },
        {
          target: { kind: "symbol", id: scatterSymId },
          variant: "stale-sym-v",
        },
      ],
    };

    const issues = problems(scene, { document: motion, checksum });
    expect(issues.map((i) => [i.code, i.path])).toEqual([
      ["picture-changed", ["animation", "fitted", 0]],
      ["picture-changed", ["animation", "fitted", 1]],
    ]);
  });

  it("reports a difference between fitted and the rig's own record", async () => {
    const scene = BuiltScene.parse(wholeGameFixture);
    const frameEl = scene.hierarchy.elements.find((e) => e.id === "frame")!;
    if (!("variantId" in frameEl)) throw new Error("Expected frame variantId");
    const frameVariant = scene.variants.find(
      (v) => v.id === frameEl.variantId,
    )!;

    const motion = readMotion({
      schemaVersion: 1,
      rigs: [
        makeRig(
          { kind: "element", id: "frame" },
          { ...frameVariant, id: "different-rig-v" },
        ),
      ],
      clips: [],
    });
    const checksum = await motionChecksum(motion);
    scene.animation = {
      motion: checksum,
      pictures: [],
      fitted: [
        {
          target: { kind: "element", id: "frame" },
          variant: frameEl.variantId,
        },
      ],
    };

    const issues = problems(scene, { document: motion, checksum });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      code: "fitted-rig-mismatch",
      source: "scene",
      path: ["animation", "fitted", 0, "variant"],
    });
  });

  it("reports a rig or clip for a symbol that the scene does not have", async () => {
    const scene = BuiltScene.parse(wholeGameFixture);
    const v = scene.variants[0]!;
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [makeRig({ kind: "symbol", id: "gone.sym" }, v)],
      clips: [makeMove("bounce", { kind: "symbol", id: "gone.sym" })],
    });
    const checksum = await motionChecksum(motion);
    scene.animation = {
      motion: checksum,
      pictures: [],
      fitted: [{ target: { kind: "symbol", id: "gone.sym" }, variant: v.id }],
    };

    const issues = problems(scene, { document: motion, checksum });
    expect(issues.map((i) => [i.code, i.source, i.path])).toEqual([
      ["missing-symbol", "scene", ["animation", "fitted", 0, "target", "id"]],
      ["missing-symbol", "motion", ["rigs", 0, "target", "id"]],
      ["missing-symbol", "motion", ["clips", 0, "target", "id"]],
    ]);
  });

  it("reports a layer that left the scene when its picture was split again", async () => {
    const scene = BuiltScene.parse(pocketFixture);
    // Remove the foreground layer (or frame) from the scene
    scene.hierarchy.roots = scene.hierarchy.roots.filter(
      (id) => id !== "frame",
    );
    scene.hierarchy.elements = scene.hierarchy.elements.filter(
      (e) => e.id !== "frame",
    );
    delete scene.layouts.landscape.placements.frame;
    const v = scene.variants[0]!;
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [makeRig({ kind: "element", id: "frame" }, v)],
      clips: [makeMove("sway", { kind: "element", id: "frame" })],
    });
    const checksum = await motionChecksum(motion);
    scene.animation = {
      motion: checksum,
      pictures: [],
      fitted: [{ target: { kind: "element", id: "frame" }, variant: v.id }],
    };

    const issues = problems(scene, { document: motion, checksum });
    expect(issues.map((i) => [i.code, i.source, i.path])).toEqual([
      ["missing-element", "scene", ["animation", "fitted", 0, "target", "id"]],
      ["missing-element", "motion", ["rigs", 0, "target", "id"]],
      ["missing-element", "motion", ["clips", 0, "target", "id"]],
    ]);
  });

  it("reports all problems together and returns empty for a clean scene", async () => {
    const scene = BuiltScene.parse(wholeGameFixture);
    const frameEl = scene.hierarchy.elements.find((e) => e.id === "frame")!;
    if (!("variantId" in frameEl)) throw new Error("Expected frame variantId");
    const frameVariant = scene.variants.find(
      (v) => v.id === frameEl.variantId,
    )!;

    const cleanMotion = readMotion({
      schemaVersion: 1,
      rigs: [makeRig({ kind: "element", id: "frame" }, frameVariant)],
      clips: [makeMove("idle", { kind: "element", id: "frame" })],
    });
    const cleanChecksum = await motionChecksum(cleanMotion);
    scene.animation = {
      motion: cleanChecksum,
      pictures: [],
      fitted: [
        { target: { kind: "element", id: "frame" }, variant: frameVariant.id },
      ],
    };
    expect(
      problems(scene, { document: cleanMotion, checksum: cleanChecksum }),
    ).toEqual([]);

    // Now combine: wrong checksum, picture-changed, picture-kept, fitted-rig-mismatch, missing-symbol, missing-element
    const propEl = scene.hierarchy.elements.find((e) => e.kind === "prop")!;
    if (!("variantId" in propEl)) throw new Error("Expected prop variantId");
    const propVariant = scene.variants.find((v) => v.id === propEl.variantId)!;
    const dirtyMotion = readMotion({
      schemaVersion: 1,
      rigs: [
        makeRig(
          { kind: "element", id: "frame" },
          { ...frameVariant, id: "old-frame" },
        ),
        makeRig(
          { kind: "element", id: propEl.id },
          { ...propVariant, id: "old-prop" },
        ),
        makeRig(
          { kind: "element", id: "bg" },
          { ...frameVariant, id: "mismatch-rig" },
        ),
        makeRig({ kind: "symbol", id: "missing.sym" }, frameVariant),
        makeRig({ kind: "element", id: "removed-layer" }, frameVariant),
      ],
      clips: [],
    });
    scene.animation = {
      motion: "f".repeat(64),
      pictures: [],
      fitted: [
        { target: { kind: "element", id: "frame" }, variant: "old-frame" },
        {
          target: { kind: "element", id: propEl.id },
          variant: "old-prop",
          kept: propVariant.id,
        },
        {
          target: { kind: "element", id: "bg" },
          variant: scene.variants[0]!.id,
        },
      ],
    };
    const allIssues = problems(scene, {
      document: dirtyMotion,
      checksum: cleanChecksum,
    });
    const codes = new Set(allIssues.map((i) => i.code));
    expect(codes).toEqual(
      new Set([
        "wrong-checksum",
        "picture-changed",
        "picture-kept",
        "fitted-rig-mismatch",
        "missing-symbol",
        "missing-element",
      ]),
    );
  });

  it("allows several rigs per subject (one per picture) and reports duplicate-rig only for the same picture", () => {
    const scene = BuiltScene.parse(wholeGameFixture);
    const v1 = scene.variants[0]!;
    const v2 = { ...v1, id: "v2" };
    const target = { kind: "element", id: "frame" } as const;

    const twoPictures = readMotion({
      schemaVersion: 1,
      rigs: [makeRig(target, v1), makeRig(target, v2)],
      clips: [],
    });
    expect(problems(twoPictures)).toEqual([]);

    const duplicatePicture = readMotion({
      schemaVersion: 1,
      rigs: [makeRig(target, v1), makeRig(target, v1)],
      clips: [],
    });
    expect(problems(duplicatePicture).map((i) => i.code)).toEqual([
      "duplicate-rig",
    ]);
  });

  it("allows a clip to move a bone that only one rig of the subject has, and leaves it out on rigs without it", () => {
    const scene = BuiltScene.parse(wholeGameFixture);
    const v1 = scene.variants[0]!;
    const v2 = { ...v1, id: "v2" };
    const target = { kind: "element", id: "frame" } as const;
    const rig1 = makeRig(target, v1, [
      { id: "body", name: "Body", joint: { x: 0, y: 0 } },
      { id: "tail", name: "Tail", parentId: "body", joint: { x: 5, y: 5 } },
    ]);
    const rig2 = makeRig(target, v2, [
      { id: "body", name: "Body", joint: { x: 0, y: 0 } },
    ]);
    const move = makeMove("wag", target, ["body", "tail"]);
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [rig1, rig2],
      clips: [move],
    });
    expect(problems(motion)).toEqual([]);

    // rig2 plays without "tail" and still moves "body"
    const m2 = momentAt(motion, move, 500, { variantId: v2.id });
    expect(m2).toBeDefined();
    expect(m2?.parts[0]?.points[1]).not.toEqual([10, 0]);

    // A bone that NO rig of the subject has is still a problem
    const badMove = makeMove("bad", target, ["body", "wings"]);
    const badMotion = readMotion({
      schemaVersion: 1,
      rigs: [rig1, rig2],
      clips: [badMove],
    });
    expect(problems(badMotion).map((i) => i.code)).toEqual([
      "missing-track-bone",
    ]);
  });

  it("resolves a place on a cell in the upright (portrait) layout", () => {
    const scene = BuiltScene.parse(wholeGameFixture);
    const landscapeCell = resolvePlace(
      scene,
      { kind: "reel", column: 1, row: 1 },
      undefined,
      "landscape",
    );
    const portraitCell = resolvePlace(
      scene,
      { kind: "reel", column: 1, row: 1 },
      undefined,
      "portrait",
    );
    expect(landscapeCell.kind).toBe("placed");
    expect(portraitCell.kind).toBe("placed");
    if (landscapeCell.kind === "placed" && portraitCell.kind === "placed") {
      expect(portraitCell.box).not.toEqual(landscapeCell.box);
    }
  });

  it("supports symbol ids with dots and never mixes up an element and a symbol with the same id", () => {
    const scene = BuiltScene.parse(wholeGameFixture);
    const v = scene.variants[0]!;
    const dotSym = "sym.1";
    const sharedId = "shared_id";
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [
        makeRig({ kind: "symbol", id: dotSym }, v),
        makeRig({ kind: "element", id: sharedId }, v),
        makeRig({ kind: "symbol", id: sharedId }, v),
      ],
      clips: [
        makeMove("spin", { kind: "symbol", id: dotSym }),
        makeMove("bounce", { kind: "element", id: sharedId }),
        makeMove("flash", { kind: "symbol", id: sharedId }),
      ],
    });
    expect(problems(motion)).toEqual([]);
  });

  it("property: no two different targets share a key", () => {
    const ids = ["a", "b", "a.b", "a-b", "a_b", "element:a", "reel:0,0", "a:b"];
    const kinds = ["element", "symbol"] as const;
    const positions = [
      undefined,
      { column: 0, row: 0 },
      { column: 1, row: 0 },
      { column: 0, row: 1 },
    ];
    const targetKeys = new Map<string, string>();
    const rigKeys = new Map<string, string>();
    for (const kind of kinds) {
      for (const id of ids) {
        const t = { kind, id };
        const tk = targetKey(t);
        const label = `${kind}|${id}`;
        if (targetKeys.has(tk)) {
          throw new Error(`Collision: ${targetKeys.get(tk)} vs ${label}`);
        }
        targetKeys.set(tk, label);
        for (const pos of positions) {
          const rk = rigKey(t, pos);
          const rLabel = `${label}|${pos ? `${pos.column},${pos.row}` : "none"}`;
          if (rigKeys.has(rk)) {
            throw new Error(
              `Rig key collision: ${rigKeys.get(rk)} vs ${rLabel}`,
            );
          }
          rigKeys.set(rk, rLabel);
        }
      }
    }
    expect(targetKeys.size).toBe(kinds.length * ids.length);
    expect(rigKeys.size).toBe(kinds.length * ids.length * positions.length);
  });

  it("includes the movement of the whole piece in MovementMoment", () => {
    const scene = BuiltScene.parse(wholeGameFixture);
    const v = scene.variants[0]!;
    const target = { kind: "element", id: "frame" } as const;
    const rig = makeRig(target, v);
    const move = makeMove("hop", target, ["body"], [12, -8, 0.25, 1, 1]);
    const motion: MotionDocument = readMotion({
      schemaVersion: 1,
      rigs: [rig],
      clips: [move],
    });
    const moment = momentAt(motion, move, 500);
    expect(moment).toBeDefined();
    expect(moment?.whole).toBeDefined();
    const expectedWhole: Matrix = moment!.whole;
    expect(expectedWhole.tx).not.toBe(0);
    expect(expectedWhole.b).not.toBe(0);
  });
});
