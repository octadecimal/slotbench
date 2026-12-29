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
  rigPictureKey,
  scenePictures,
  targetKey,
  type MotionDocument,
  type Movement,
  type Pose,
  type Rig,
  type Sequence,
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
    const frameEl = scene.hierarchy.elements.find(
      (e) => e.id === "reel-frame",
    )!;
    expect(frameEl.kind).toBe("frame");
    scene.hierarchy.roots = scene.hierarchy.roots.filter(
      (id) => id !== "reel-frame",
    );
    scene.hierarchy.elements = scene.hierarchy.elements.filter(
      (e) => e.id !== "reel-frame",
    );
    if ("assetId" in frameEl) {
      scene.variants = scene.variants.filter(
        (v) => v.assetId !== frameEl.assetId,
      );
    }
    delete scene.layouts.landscape.placements["reel-frame"];
    if (scene.layouts.portrait)
      delete scene.layouts.portrait.placements["reel-frame"];
    const validAfterSplit = BuiltScene.parse(scene);
    expect(
      validAfterSplit.hierarchy.elements.some((e) => e.id === "reel-frame"),
    ).toBe(false);
    const v = validAfterSplit.variants[0]!;
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [makeRig({ kind: "element", id: "reel-frame" }, v)],
      clips: [makeMove("sway", { kind: "element", id: "reel-frame" })],
    });
    const checksum = await motionChecksum(motion);
    validAfterSplit.animation = {
      motion: checksum,
      pictures: [],
      fitted: [
        { target: { kind: "element", id: "reel-frame" }, variant: v.id },
      ],
    };

    const issues = problems(validAfterSplit, { document: motion, checksum });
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
    scene.looks = [];
    delete scene.layouts.portrait;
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
    expect(
      allIssues.map(({ code, source, path }) => [code, source, path]),
    ).toEqual([
      ["wrong-checksum", "scene", ["animation", "motion"]],
      ["missing-symbol", "motion", ["rigs", 3, "target", "id"]],
      ["missing-element", "motion", ["rigs", 4, "target", "id"]],
      ["picture-changed", "scene", ["animation", "fitted", 0]],
      ["picture-kept", "scene", ["animation", "fitted", 1]],
      ["fitted-rig-mismatch", "scene", ["animation", "fitted", 2, "variant"]],
    ]);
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
    const m2 = momentAt(motion, move, 500, {
      pictures: new Map([[targetKey(target), v2.id]]),
    });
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

  it("resolves a place on a cell in the portrait layout", () => {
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
      // Hand-calculated portrait cell (1, 1) from whole-game.json (reels inside reel-group):
      const pReels = scene.layouts.portrait!.placements.reels!;
      const parentGroup = scene.hierarchy.elements.find(
        (e) => "children" in e && e.children.includes("reels"),
      );
      const pGroup = parentGroup
        ? scene.layouts.portrait!.placements[parentGroup.id]!
        : { position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1 };
      const pSafe = scene.layouts.portrait!.safeArea;
      const lSafe = scene.layouts.landscape.safeArea;
      const cellW = scene.grid.opening.width / scene.grid.columns;
      const cellH = scene.grid.opening.height / scene.grid.rows;
      const totalScaleX = pGroup.scaleX * pReels.scaleX;
      const totalScaleY = pGroup.scaleY * pReels.scaleY;
      const expectedX =
        pSafe.x +
        pGroup.position.x +
        pReels.position.x * pGroup.scaleX +
        (scene.grid.opening.x + cellW - lSafe.x) * totalScaleX;
      const expectedY =
        pSafe.y +
        pGroup.position.y +
        pReels.position.y * pGroup.scaleY +
        (scene.grid.opening.y + cellH - lSafe.y) * totalScaleY;
      expect(portraitCell.box.x).toBeCloseTo(expectedX);
      expect(portraitCell.box.y).toBeCloseTo(expectedY);
      expect(portraitCell.box.width).toBeCloseTo(cellW * totalScaleX);
      expect(portraitCell.box.height).toBeCloseTo(cellH * totalScaleY);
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

  it("property: no two different targets or variant pictures share a key", () => {
    const ids = ["a", "b", "a.b", "a-b", "a_b", "element:a", "reel:0,0", "a:b"];
    const kinds = ["element", "symbol"] as const;
    const variants = ["v1", "v2", "a:b"];
    const positions = [
      { column: 0, row: 0 },
      { column: 1, row: 0 },
      { column: 0, row: 1 },
    ];
    const targetKeys = new Map<string, string>();
    const picKeys = new Map<string, string>();
    const symRigKeys = new Map<string, string>();
    for (const kind of kinds) {
      for (const id of ids) {
        const t = { kind, id };
        const tk = targetKey(t);
        const label = `${kind}|${id}`;
        if (targetKeys.has(tk)) {
          throw new Error(`Collision: ${targetKeys.get(tk)} vs ${label}`);
        }
        targetKeys.set(tk, label);
        for (const v of variants) {
          const pk = rigPictureKey(t, v);
          const pLabel = `${label}|${v}`;
          if (picKeys.has(pk)) {
            throw new Error(
              `Picture key collision: ${picKeys.get(pk)} vs ${pLabel}`,
            );
          }
          picKeys.set(pk, pLabel);
        }
        if (kind === "element") {
          for (const pos of positions) {
            expect(rigKey(t, pos)).toBe(rigKey(t));
          }
        } else {
          for (const pos of [undefined, ...positions]) {
            const rk = rigKey(t, pos);
            const rLabel = `${label}|${pos ? `${pos.column},${pos.row}` : "none"}`;
            if (symRigKeys.has(rk)) {
              throw new Error(
                `Rig key collision: ${symRigKeys.get(rk)} vs ${rLabel}`,
              );
            }
            symRigKeys.set(rk, rLabel);
          }
        }
      }
    }
    expect(targetKeys.size).toBe(kinds.length * ids.length);
    expect(picKeys.size).toBe(kinds.length * ids.length * variants.length);
    expect(symRigKeys.size).toBe(ids.length * (positions.length + 1));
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

  it("reports un-fitted pictures in portrait or looks, missing layout or look entries, and checks the scene even when the document is missing", async () => {
    const scene = BuiltScene.parse(wholeGameFixture);
    const bg = scene.hierarchy.elements.find((e) => e.kind === "background")!;
    if (!("variantId" in bg)) throw new Error("Expected background variantId");
    const bgBase = scene.variants.find((v) => v.id === bg.variantId)!;
    const bgPort = { ...bgBase, id: "bg-port" };
    const bgBonus = { ...bgBase, id: "bg-bonus" };
    scene.variants.push(bgPort, bgBonus);
    scene.layouts.portrait!.pictures = {
      ...scene.layouts.portrait!.pictures,
      [bg.id]: bgPort.id,
    };
    scene.looks = [
      { id: "bonus-bg", name: "Bonus BG", pictures: { [bg.id]: bgBonus.id } },
    ];

    const motion = readMotion({
      schemaVersion: 1,
      rigs: [makeRig({ kind: "element", id: bg.id }, bgBase)],
      clips: [],
    });
    const checksum = await motionChecksum(motion);
    scene.animation = {
      motion: checksum,
      pictures: [],
      fitted: [{ target: { kind: "element", id: bg.id }, variant: bgBase.id }],
    };

    const issues = problems(scene, { document: motion, checksum });
    expect(issues.map((i) => [i.code, i.source, i.path])).toEqual([
      ["picture-changed", "scene", ["animation", "fitted", 0]],
      ["picture-changed", "scene", ["animation", "fitted", 0]],
    ]);

    // Unknown layout and look in fitted
    scene.animation.fitted.push(
      {
        target: { kind: "element", id: bg.id },
        variant: bgPort.id,
        layout: "portrait",
        look: "no-such-look",
      },
      {
        target: { kind: "element", id: bg.id },
        variant: bgBonus.id,
        look: "bonus-bg",
      },
    );
    const sceneOnly = BuiltScene.parse(wholeGameFixture);
    sceneOnly.looks = [];
    delete sceneOnly.layouts.portrait;
    sceneOnly.animation = {
      motion: "b".repeat(64),
      pictures: [],
      fitted: [
        {
          target: { kind: "element", id: bg.id },
          variant: bg.variantId,
          layout: "portrait",
        },
        {
          target: { kind: "element", id: bg.id },
          variant: bg.variantId,
          look: "no-such-look",
        },
      ],
    };
    const missingDocIssues = problems(sceneOnly, undefined);
    expect(missingDocIssues.map((i) => [i.code, i.source, i.path])).toEqual([
      ["missing-document", "scene", ["animation", "motion"]],
      ["missing-layout", "scene", ["animation", "fitted", 0, "layout"]],
      ["missing-look", "scene", ["animation", "fitted", 1, "look"]],
    ]);
    expect(
      missingDocIssues.find((i) => i.code === "missing-layout")?.message,
    ).toBe("The scene has no portrait layout.");
  });

  it("prefers an undecided matching-view entry over a kept entry regardless of order", async () => {
    const scene = BuiltScene.parse(wholeGameFixture);
    const bg = scene.hierarchy.elements.find((e) => e.kind === "background")!;
    if (!("variantId" in bg)) throw new Error("Expected background variantId");
    const bgBase = scene.variants.find((v) => v.id === bg.variantId)!;
    const bgOld = { ...bgBase, id: "bg-old" };
    scene.variants.push(bgOld);
    scene.looks = [];
    delete scene.layouts.portrait!.pictures;
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [makeRig({ kind: "element", id: bg.id }, bgOld)],
      clips: [],
    });
    const checksum = await motionChecksum(motion);
    scene.animation = {
      motion: checksum,
      pictures: [],
      fitted: [
        {
          target: { kind: "element", id: bg.id },
          variant: bgOld.id,
          kept: bgBase.id,
        },
        {
          target: { kind: "element", id: bg.id },
          variant: bgOld.id,
        },
      ],
    };
    expect(
      problems(scene, { document: motion, checksum }).map(
        ({ code, source, path }) => [code, source, path],
      ),
    ).toEqual([["picture-changed", "scene", ["animation", "fitted", 1]]]);

    scene.animation.fitted.reverse();
    expect(
      problems(scene, { document: motion, checksum }).map(
        ({ code, source, path }) => [code, source, path],
      ),
    ).toEqual([["picture-changed", "scene", ["animation", "fitted", 0]]]);
  });

  it("reports picture-kept when a portrait entry declined the new portrait picture even though an unchanged landscape entry has no kept", async () => {
    const scene = BuiltScene.parse(wholeGameFixture);
    const prop = scene.hierarchy.elements.find((e) => e.kind === "prop")!;
    if (!("variantId" in prop)) throw new Error("Expected prop variantId");
    const vLand = scene.variants.find((v) => v.id === prop.variantId)!;
    const vPortOld = { ...vLand, id: "host-port" };
    const vPortNew = { ...vLand, id: "host-port-2" };
    scene.variants.push(vPortOld, vPortNew);
    scene.looks = [];
    scene.layouts.portrait!.pictures = { [prop.id]: vPortNew.id };

    const motion = readMotion({
      schemaVersion: 1,
      rigs: [
        makeRig({ kind: "element", id: prop.id }, vLand),
        makeRig({ kind: "element", id: prop.id }, vPortOld),
      ],
      clips: [],
    });
    const checksum = await motionChecksum(motion);
    scene.animation = {
      motion: checksum,
      pictures: [],
      fitted: [
        { target: { kind: "element", id: prop.id }, variant: vLand.id },
        {
          target: { kind: "element", id: prop.id },
          layout: "portrait",
          variant: vPortOld.id,
          kept: vPortNew.id,
        },
      ],
    };
    expect(
      problems(scene, { document: motion, checksum }).map((i) => [
        i.code,
        i.source,
        i.path,
      ]),
    ).toEqual([["picture-kept", "scene", ["animation", "fitted", 1]]]);

    // Reverse entry order -> still picture-kept on the portrait entry
    scene.animation.fitted.reverse();
    expect(
      problems(scene, { document: motion, checksum }).map((i) => [
        i.code,
        i.source,
        i.path,
      ]),
    ).toEqual([["picture-kept", "scene", ["animation", "fitted", 0]]]);
  });

  it("reports picture-changed when a matching-view entry declined only an older picture, and uses the subject's first entry when no entry matches the view", async () => {
    const scene = BuiltScene.parse(wholeGameFixture);
    const prop = scene.hierarchy.elements.find((e) => e.kind === "prop")!;
    if (!("variantId" in prop)) throw new Error("Expected prop variantId");
    const vLand = scene.variants.find((v) => v.id === prop.variantId)!;
    const vPortOld = { ...vLand, id: "host-port" };
    const vPortOlder = { ...vLand, id: "host-port-older" };
    const vPortNew = { ...vLand, id: "host-port-2" };
    scene.variants.push(vPortOld, vPortOlder, vPortNew);
    scene.looks = [];
    scene.layouts.portrait!.pictures = { [prop.id]: vPortNew.id };

    const motion = readMotion({
      schemaVersion: 1,
      rigs: [
        makeRig({ kind: "element", id: prop.id }, vLand),
        makeRig({ kind: "element", id: prop.id }, vPortOld),
      ],
      clips: [],
    });
    const checksum = await motionChecksum(motion);
    // Matching-view entry has kept naming an older picture -> picture-changed on that entry
    scene.animation = {
      motion: checksum,
      pictures: [],
      fitted: [
        { target: { kind: "element", id: prop.id }, variant: vLand.id },
        {
          target: { kind: "element", id: prop.id },
          layout: "portrait",
          variant: vPortOld.id,
          kept: vPortOlder.id,
        },
      ],
    };
    expect(
      problems(scene, { document: motion, checksum }).map((i) => [
        i.code,
        i.source,
        i.path,
      ]),
    ).toEqual([["picture-changed", "scene", ["animation", "fitted", 1]]]);

    // No entry is for portrait, portrait shows vPortNew -> uses subject's first entry
    scene.animation.fitted = [
      { target: { kind: "element", id: prop.id }, variant: vLand.id },
    ];
    expect(
      problems(scene, { document: motion, checksum }).map((i) => [
        i.code,
        i.source,
        i.path,
      ]),
    ).toEqual([
      ["picture-changed", "scene", ["animation", "fitted", 0]],
      ["fitted-rig-mismatch", "motion", ["rigs", 1, "variant", "id"]],
    ]);
  });

  it("reports every unmatched fitted entry and every extra unmatched rig for a subject", async () => {
    const scene = BuiltScene.parse(wholeGameFixture);
    const frameEl = scene.hierarchy.elements.find((e) => e.id === "frame")!;
    if (!("variantId" in frameEl)) throw new Error("Expected frame variantId");
    const vA = {
      ...scene.variants.find((v) => v.id === frameEl.variantId)!,
      id: "vA",
    };
    const vB = scene.variants.find((v) => v.id === frameEl.variantId)!;
    const vC = { ...vB, id: "vC" };
    const vD = { ...vB, id: "vD" };
    scene.looks = [];
    delete scene.layouts.portrait!.pictures;

    const motion = readMotion({
      schemaVersion: 1,
      rigs: [
        makeRig({ kind: "element", id: "frame" }, vB),
        makeRig({ kind: "element", id: "frame" }, vC),
        makeRig({ kind: "element", id: "frame" }, vD),
      ],
      clips: [],
    });
    const checksum = await motionChecksum(motion);
    scene.animation = {
      motion: checksum,
      pictures: [],
      fitted: [
        { target: { kind: "element", id: "frame" }, variant: vA.id },
        { target: { kind: "element", id: "frame" }, variant: vB.id },
      ],
    };
    expect(
      problems(scene, { document: motion, checksum }).map((i) => [
        i.code,
        i.source,
        i.path,
      ]),
    ).toEqual([
      ["fitted-rig-mismatch", "scene", ["animation", "fitted", 0, "variant"]],
      ["fitted-rig-mismatch", "motion", ["rigs", 2, "variant", "id"]],
    ]);
  });

  it("compares fitted entries and rigs both ways when a rig or an entry is missing its counterpart", async () => {
    const scene = BuiltScene.parse(wholeGameFixture);
    const frameEl = scene.hierarchy.elements.find((e) => e.id === "frame")!;
    if (!("variantId" in frameEl)) throw new Error("Expected frame variantId");
    const v1 = scene.variants.find((v) => v.id === frameEl.variantId)!;
    const v2 = { ...v1, id: "frame-v2" };
    scene.variants.push(v2);

    // Rig without an entry beside another with one
    const motionExtraRig = readMotion({
      schemaVersion: 1,
      rigs: [
        makeRig({ kind: "element", id: "frame" }, v1),
        makeRig({ kind: "element", id: "frame" }, v2),
      ],
      clips: [],
    });
    const cs1 = await motionChecksum(motionExtraRig);
    scene.animation = {
      motion: cs1,
      pictures: [],
      fitted: [{ target: { kind: "element", id: "frame" }, variant: v1.id }],
    };
    expect(
      problems(scene, { document: motionExtraRig, checksum: cs1 }).map((i) => [
        i.code,
        i.source,
        i.path,
      ]),
    ).toEqual([
      ["fitted-rig-mismatch", "motion", ["rigs", 1, "variant", "id"]],
    ]);

    // Entry with no rig at all
    const motionNoRig = readMotion({ schemaVersion: 1, rigs: [], clips: [] });
    const cs2 = await motionChecksum(motionNoRig);
    scene.animation = {
      motion: cs2,
      pictures: [],
      fitted: [{ target: { kind: "element", id: "frame" }, variant: v1.id }],
    };
    expect(
      problems(scene, { document: motionNoRig, checksum: cs2 }).map((i) => [
        i.code,
        i.source,
        i.path,
      ]),
    ).toEqual([
      ["fitted-rig-mismatch", "scene", ["animation", "fitted", 0, "variant"]],
    ]);
  });

  it("ignores reel position for element movements, resolves sequences across subjects with pictures map, and rejects unknown bones", () => {
    const scene = BuiltScene.parse(wholeGameFixture);
    const v1 = scene.variants[0]!;
    const v2 = { ...v1, id: "v2" };
    const elemTarget = { kind: "element", id: "frame" } as const;
    const symTarget = { kind: "symbol", id: scene.symbols![0]!.id } as const;
    const rigE1 = makeRig(elemTarget, v1, [
      { id: "body", name: "Body", joint: { x: 0, y: 0 } },
    ]);
    const rigE2 = makeRig(elemTarget, v2, [
      { id: "body", name: "Body", joint: { x: 0, y: 0 } },
    ]);
    const rigS = makeRig(symTarget, v1, [
      { id: "body", name: "Body", joint: { x: 0, y: 0 } },
    ]);
    const moveE = makeMove("e", elemTarget, ["body"]);
    const moveS = makeMove("s", symTarget, ["body"]);
    const badMove = makeMove("bad", elemTarget, ["unknown-bone"]);
    const seq: Sequence = {
      kind: "sequence",
      id: "seq",
      name: "seq",
      length: 1000,
      markers: [],
      blocks: [
        { id: "b1", clipId: "e", start: 0, length: 1000 },
        {
          id: "b2",
          clipId: "s",
          start: 0,
          length: 1000,
          place: { kind: "reel", column: 0, row: 0 },
        },
      ],
    };
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [rigE1, rigE2, rigS],
      clips: [moveE, moveS, badMove, seq],
    });
    const pictures = new Map([
      [targetKey(elemTarget), v2.id],
      [targetKey(symTarget), v1.id],
    ]);

    // Element movement with position given still plays
    const mElemWithPos = momentAt(motion, moveE, 500, {
      position: { column: 0, row: 0 },
      pictures,
    });
    expect(mElemWithPos).toBeDefined();

    // Sequence moving two subjects uses pictures map
    const mSeq = momentAt(motion, seq, 500, { pictures });
    expect(mSeq.kind).toBe("sequence");
    if (mSeq.kind === "sequence") {
      expect(mSeq.blocks).toHaveLength(2);
    }

    // Clip with unknown bone does not play
    expect(momentAt(motion, badMove, 500, { pictures })).toBeUndefined();

    // Two rigs for one picture -> no moment
    const dupMotion = readMotion({
      schemaVersion: 1,
      rigs: [rigE1, rigE1],
      clips: [moveE],
    });
    expect(
      momentAt(dupMotion, moveE, 500, {
        pictures: new Map([[targetKey(elemTarget), v1.id]]),
      }),
    ).toBeUndefined();
  });

  it("does not shift symbol pictures in scenePictures when a large symbol adds extra rows", () => {
    const scene = BuiltScene.parse(wholeGameFixture);
    const syms = scene.symbols!;
    expect(syms.length).toBeGreaterThanOrEqual(2);
    syms[0]!.scale = 13;
    const pics = scenePictures(scene, "landscape");
    for (const sym of syms) {
      expect(pics.get(`symbol:${sym.id}`)).toBe(sym.variantId);
    }
  });

  it("resolves an element place using the look's picture size", () => {
    const scene = BuiltScene.parse(wholeGameFixture);
    const prop = scene.hierarchy.elements.find((e) => e.kind === "prop")!;
    if (!("variantId" in prop)) throw new Error("Expected prop variantId");
    const origV = scene.variants.find((v) => v.id === prop.variantId)!;
    const bigSize = {
      width: origV.crop.output.width * 2,
      height: origV.crop.output.height * 2,
    };
    const bigV = {
      ...origV,
      id: "prop-big-look",
      sourceId: "prop-big-src",
      crop: {
        source: bigSize,
        region: { x: 0, y: 0, ...bigSize },
        output: bigSize,
      },
    };
    scene.variants.push(bigV);
    scene.looks = [
      ...(scene.looks ?? []),
      { id: "big-look", name: "Big", pictures: { [prop.id]: bigV.id } },
    ];
    const normalBox = resolvePlace(
      scene,
      { kind: "element", id: prop.id },
      undefined,
      "landscape",
    );
    const lookBox = resolvePlace(
      scene,
      { kind: "element", id: prop.id },
      undefined,
      "landscape",
      "big-look",
    );
    expect(normalBox.kind).toBe("placed");
    expect(lookBox.kind).toBe("placed");
    if (normalBox.kind === "placed" && lookBox.kind === "placed") {
      expect(lookBox.box.width).toBeCloseTo(normalBox.box.width * 2);
    }
  });

  function cleanBaseScene() {
    const s = BuiltScene.parse(wholeGameFixture);
    s.looks = [];
    delete s.layouts.portrait!.pictures;
    delete s.animation;
    return s;
  }

  it("reports picture-changed alone when a picture changed without a kept decision", async () => {
    const scene = cleanBaseScene();
    const frame = scene.hierarchy.elements.find((e) => e.id === "frame")!;
    if (!("variantId" in frame)) throw new Error("Expected frame variantId");
    const oldV = {
      ...scene.variants.find((v) => v.id === frame.variantId)!,
      id: "old-frame",
    };
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [makeRig({ kind: "element", id: "frame" }, oldV)],
      clips: [],
    });
    const checksum = await motionChecksum(motion);
    scene.animation = {
      motion: checksum,
      pictures: [],
      fitted: [{ target: { kind: "element", id: "frame" }, variant: oldV.id }],
    };
    expect(
      problems(scene, { document: motion, checksum }).map((i) => [
        i.code,
        i.source,
        i.path,
      ]),
    ).toEqual([["picture-changed", "scene", ["animation", "fitted", 0]]]);
  });

  it("reports picture-kept alone when the changed picture was declined", async () => {
    const scene = cleanBaseScene();
    const frame = scene.hierarchy.elements.find((e) => e.id === "frame")!;
    if (!("variantId" in frame)) throw new Error("Expected frame variantId");
    const oldV = {
      ...scene.variants.find((v) => v.id === frame.variantId)!,
      id: "old-frame",
    };
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [makeRig({ kind: "element", id: "frame" }, oldV)],
      clips: [],
    });
    const checksum = await motionChecksum(motion);
    scene.animation = {
      motion: checksum,
      pictures: [],
      fitted: [
        {
          target: { kind: "element", id: "frame" },
          variant: oldV.id,
          kept: frame.variantId,
        },
      ],
    };
    expect(
      problems(scene, { document: motion, checksum }).map((i) => [
        i.code,
        i.source,
        i.path,
      ]),
    ).toEqual([["picture-kept", "scene", ["animation", "fitted", 0]]]);
  });

  it("reports picture-changed when only the portrait layout shows a new picture", async () => {
    const scene = cleanBaseScene();
    const frame = scene.hierarchy.elements.find((e) => e.id === "frame")!;
    if (!("variantId" in frame)) throw new Error("Expected frame variantId");
    const landV = scene.variants.find((v) => v.id === frame.variantId)!;
    const portV = { ...landV, id: "frame-port-new" };
    scene.variants.push(portV);
    scene.layouts.portrait!.pictures = { frame: portV.id };
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [makeRig({ kind: "element", id: "frame" }, landV)],
      clips: [],
    });
    const checksum = await motionChecksum(motion);
    scene.animation = {
      motion: checksum,
      pictures: [],
      fitted: [{ target: { kind: "element", id: "frame" }, variant: landV.id }],
    };
    expect(
      problems(scene, { document: motion, checksum }).map((i) => [
        i.code,
        i.source,
        i.path,
      ]),
    ).toEqual([["picture-changed", "scene", ["animation", "fitted", 0]]]);
  });

  it("reports picture-changed when only a look shows a new picture", async () => {
    const scene = cleanBaseScene();
    const frame = scene.hierarchy.elements.find((e) => e.id === "frame")!;
    if (!("variantId" in frame)) throw new Error("Expected frame variantId");
    const landV = scene.variants.find((v) => v.id === frame.variantId)!;
    const lookV = { ...landV, id: "frame-look-new" };
    scene.variants.push(lookV);
    scene.looks = [
      { id: "bonus", name: "Bonus", pictures: { frame: lookV.id } },
    ];
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [makeRig({ kind: "element", id: "frame" }, landV)],
      clips: [],
    });
    const checksum = await motionChecksum(motion);
    scene.animation = {
      motion: checksum,
      pictures: [],
      fitted: [{ target: { kind: "element", id: "frame" }, variant: landV.id }],
    };
    expect(
      problems(scene, { document: motion, checksum }).map((i) => [
        i.code,
        i.source,
        i.path,
      ]),
    ).toEqual([["picture-changed", "scene", ["animation", "fitted", 0]]]);
  });

  it("reports missing-symbol alone for a rig targeting an absent symbol", async () => {
    const scene = cleanBaseScene();
    const v = scene.variants[0]!;
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [makeRig({ kind: "symbol", id: "gone.sym" }, v)],
      clips: [],
    });
    const checksum = await motionChecksum(motion);
    expect(
      problems(scene, { document: motion, checksum }).map((i) => [
        i.code,
        i.source,
        i.path,
      ]),
    ).toEqual([["missing-symbol", "motion", ["rigs", 0, "target", "id"]]]);
  });

  it("reports missing-symbol for a clip targeting an absent symbol", async () => {
    const scene = cleanBaseScene();
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [],
      clips: [makeMove("spin", { kind: "symbol", id: "gone.sym" })],
    });
    const checksum = await motionChecksum(motion);
    expect(
      problems(scene, { document: motion, checksum }).map((i) => [
        i.code,
        i.source,
        i.path,
      ]),
    ).toEqual([
      ["missing-symbol", "motion", ["clips", 0, "target", "id"]],
      ["missing-rig", "motion", ["clips", 0, "target"]],
    ]);
  });

  it("checks a character with one picture in both layouts, with two, and with a second picture that has no rig in problems()", async () => {
    const scene = BuiltScene.parse(wholeGameFixture);
    scene.looks = [];
    delete scene.layouts.portrait!.pictures;
    const prop = scene.hierarchy.elements.find((e) => e.kind === "prop")!;
    if (!("variantId" in prop)) throw new Error("Expected prop variantId");
    const v1 = scene.variants.find((v) => v.id === prop.variantId)!;
    const v2 = { ...v1, id: "prop-port" };
    scene.variants.push(v2);

    // One picture in both layouts -> []
    const m1 = readMotion({
      schemaVersion: 1,
      rigs: [makeRig({ kind: "element", id: prop.id }, v1)],
      clips: [],
    });
    const cs1 = await motionChecksum(m1);
    scene.animation = {
      motion: cs1,
      pictures: [],
      fitted: [{ target: { kind: "element", id: prop.id }, variant: v1.id }],
    };
    expect(problems(scene, { document: m1, checksum: cs1 })).toEqual([]);

    // Two pictures with two rigs and two fitted entries -> []
    scene.layouts.portrait!.pictures = { [prop.id]: v2.id };
    const m2 = readMotion({
      schemaVersion: 1,
      rigs: [
        makeRig({ kind: "element", id: prop.id }, v1),
        makeRig({ kind: "element", id: prop.id }, v2),
      ],
      clips: [],
    });
    const cs2 = await motionChecksum(m2);
    scene.animation = {
      motion: cs2,
      pictures: [],
      fitted: [
        { target: { kind: "element", id: prop.id }, variant: v1.id },
        {
          target: { kind: "element", id: prop.id },
          layout: "portrait",
          variant: v2.id,
        },
      ],
    };
    expect(problems(scene, { document: m2, checksum: cs2 })).toEqual([]);

    // Second picture with no rig -> reports picture-changed (no fitted entry for v2)
    scene.animation = {
      motion: cs1,
      pictures: [],
      fitted: [{ target: { kind: "element", id: prop.id }, variant: v1.id }],
    };
    expect(
      problems(scene, { document: m1, checksum: cs1 }).map((i) => i.code),
    ).toEqual(["picture-changed"]);
  });

  it("ignores invalid movements before choosing the active sequence block or starting a blend", () => {
    const scene = BuiltScene.parse(wholeGameFixture);
    const v = scene.variants[0]!;
    const target = { kind: "element", id: "frame" } as const;
    const rig = makeRig(target, v, [
      { id: "body", name: "Body", joint: { x: 0, y: 0 } },
    ]);
    const valid = makeMove("valid", target, ["body"], [20, 0, 0, 1, 1]);
    const invalid = makeMove(
      "invalid",
      target,
      ["unknown-bone"],
      [99, 0, 0, 1, 1],
    );
    const seq: Sequence = {
      kind: "sequence",
      id: "seq",
      name: "seq",
      length: 1000,
      markers: [],
      blocks: [
        { id: "b1", clipId: "valid", start: 0, length: 1000 },
        { id: "b2", clipId: "invalid", start: 200, length: 800 },
      ],
    };
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [rig],
      clips: [valid, invalid, seq],
    });
    const seqMoment = momentAt(motion, seq, 350);
    expect(seqMoment.kind).toBe("sequence");
    if (seqMoment.kind === "sequence") {
      expect(seqMoment.blocks).toHaveLength(1);
      expect(seqMoment.blocks[0]?.moment.kind).toBe("movement");
      if (seqMoment.blocks[0]?.moment.kind === "movement") {
        expect(seqMoment.blocks[0].moment.whole.tx).toBeCloseTo(20);
      }
    }

    // Invalid earlier clip must not start a blend into a valid movement
    const blended = momentAt(motion, valid, 50, {
      earlier: [{ clip: invalid, start: -50 }],
    });
    expect(blended?.whole.tx).toBeCloseTo(20);
  });

  it("reports missing-layout and missing-look even when the fitted entry's target is missing", async () => {
    const scene = cleanBaseScene();
    delete scene.layouts.portrait;
    const motion = readMotion({ schemaVersion: 1, rigs: [], clips: [] });
    const checksum = await motionChecksum(motion);
    scene.animation = {
      motion: checksum,
      pictures: [],
      fitted: [
        {
          target: { kind: "element", id: "gone-element" },
          layout: "portrait",
          look: "gone-look",
          variant: "v1",
        },
      ],
    };
    expect(
      problems(scene, { document: motion, checksum }).map((i) => [
        i.code,
        i.source,
        i.path,
      ]),
    ).toEqual([
      ["missing-layout", "scene", ["animation", "fitted", 0, "layout"]],
      ["missing-look", "scene", ["animation", "fitted", 0, "look"]],
      ["missing-element", "scene", ["animation", "fitted", 0, "target", "id"]],
    ]);
  });

  it("falls back to a kept decision on another view when no entry exists for the view showing the new picture", async () => {
    const scene = cleanBaseScene();
    const prop = scene.hierarchy.elements.find((e) => e.kind === "prop")!;
    if (!("variantId" in prop)) throw new Error("Expected prop variantId");
    const vLand = scene.variants.find((v) => v.id === prop.variantId)!;
    const vPortNew = { ...vLand, id: "prop-port-new" };
    scene.variants.push(vPortNew);
    scene.layouts.portrait!.pictures = { [prop.id]: vPortNew.id };
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [makeRig({ kind: "element", id: prop.id }, vLand)],
      clips: [],
    });
    const checksum = await motionChecksum(motion);
    scene.animation = {
      motion: checksum,
      pictures: [],
      fitted: [
        {
          target: { kind: "element", id: prop.id },
          variant: vLand.id,
          kept: vPortNew.id,
        },
      ],
    };
    expect(
      problems(scene, { document: motion, checksum }).map((i) => [
        i.code,
        i.source,
        i.path,
      ]),
    ).toEqual([["picture-kept", "scene", ["animation", "fitted", 0]]]);
  });

  it("reports picture-changed on the first rig for un-fitted shown pictures when fitted is empty", async () => {
    const scene = BuiltScene.parse(wholeGameFixture);
    const bg = scene.hierarchy.elements.find((e) => e.kind === "background")!;
    if (!("variantId" in bg)) throw new Error("Expected background variantId");
    const bgBase = scene.variants.find((v) => v.id === bg.variantId)!;
    const bgPort = { ...bgBase, id: "bg-port" };
    const bgBonus = { ...bgBase, id: "bg-bonus" };
    scene.variants.push(bgPort, bgBonus);
    scene.layouts.portrait!.pictures = { [bg.id]: bgPort.id };
    scene.looks = [
      { id: "bonus-bg", name: "Bonus BG", pictures: { [bg.id]: bgBonus.id } },
    ];

    const motion = readMotion({
      schemaVersion: 1,
      rigs: [makeRig({ kind: "element", id: bg.id }, bgBase)],
      clips: [],
    });
    const checksum = await motionChecksum(motion);
    scene.animation = { motion: checksum, pictures: [], fitted: [] };

    expect(
      problems(scene, { document: motion, checksum }).map((i) => [
        i.code,
        i.source,
        i.path,
      ]),
    ).toEqual([
      ["picture-changed", "motion", ["rigs", 0, "variant", "id"]],
      ["picture-changed", "motion", ["rigs", 0, "variant", "id"]],
      ["fitted-rig-mismatch", "motion", ["rigs", 0, "variant", "id"]],
    ]);
  });
});
