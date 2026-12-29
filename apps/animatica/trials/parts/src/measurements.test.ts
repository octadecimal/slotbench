import type { Rig } from "@slotbench/motion";
import { buildRig } from "@slotbench/motion/build";
import type { VariantRef } from "@slotbench/scene";
import { describe, expect, it } from "vitest";
import {
  checkSoftJointGaps,
  classifyTransparentSpaces,
  rasterizeRigAtMoment,
} from "./gaps.js";
import {
  compositePartsOver,
  evaluateInPlaceDiff,
  evaluateWholePicture,
  isBodyBackEmpty,
  measureJointErrors,
  measureLeftRightSwapped,
  measurePartsMissed,
  measureRestDifference,
  measureUnclaimedShare,
  measureWrongPartShare,
  rasterizePolygon,
} from "./measurements.js";
import {
  computeRefitNumber,
  deriveRefitLimit,
  evaluateRefitBadness,
  evaluateRefitPair,
  EXPECTED_REFIT_PAIR_IDS,
  moveJointsByOutlineRect,
  type RefitPairEvaluation,
} from "./refit.js";
import type { RigBuildResult } from "./rigbuild.js";

function makeRgba(
  size: number,
  pred: (x: number, y: number) => boolean,
  rgba: readonly [number, number, number, number] = [200, 100, 50, 255],
): Uint8Array {
  const buf = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (pred(x, y)) {
        const i = (y * size + x) * 4;
        buf[i] = rgba[0];
        buf[i + 1] = rgba[1];
        buf[i + 2] = rgba[2];
        buf[i + 3] = rgba[3];
      }
    }
  }
  return buf;
}

function makeTestVariant(size: number): VariantRef {
  return {
    id: "test-v1",
    assetId: "test-asset",
    sourceId: "test-src",
    crop: {
      source: { width: size, height: size },
      region: { x: 0, y: 0, width: size, height: size },
      output: { width: size, height: size },
    },
    pivot: { x: size / 2, y: size / 2 },
  };
}

function makeMovingTestRig(
  size: number,
  armGapPx = 0,
): {
  rig: Rig;
  partPictures: Record<
    string,
    { width: number; height: number; data: Uint8Array }
  >;
  restPicture: { width: number; height: number; data: Uint8Array };
} {
  const cx = size / 2;
  const bodyData = makeRgba(
    size,
    (x, y) => x >= cx - 10 && x <= cx + 10 && y >= 24 && y <= 56,
    [180, 90, 60, 255],
  );
  const headData = makeRgba(
    size,
    (x, y) => x >= cx - 8 && x <= cx + 8 && y >= 8 && y <= 24,
    [90, 180, 90, 255],
  );
  const leftData = makeRgba(
    size,
    (x, y) => x >= cx - 26 && x <= cx - 10 - armGapPx && y >= 28 && y <= 38,
    [90, 90, 200, 255],
  );
  const rightData = makeRgba(
    size,
    (x, y) => x >= cx + 10 && x <= cx + 26 && y >= 28 && y <= 38,
    [90, 90, 200, 255],
  );
  const restData = compositePartsOver(
    [headData, bodyData, leftData, rightData],
    size * size,
  );

  const built = buildRig({
    target: { kind: "element", id: "char" },
    variant: makeTestVariant(size),
    picture: { width: size, height: size, data: restData },
    bones: [
      {
        id: "body",
        name: "Body",
        joint: { x: cx, y: 54 },
        tip: { x: cx, y: 24 },
      },
      {
        id: "head",
        name: "Head",
        joint: { x: cx, y: 24 },
        tip: { x: cx, y: 10 },
        parentId: "body",
      },
      {
        id: "left-arm",
        name: "Left arm",
        joint: { x: cx - 10, y: 33 },
        tip: { x: cx - 25, y: 33 },
        parentId: "body",
      },
      {
        id: "right-arm",
        name: "Right arm",
        joint: { x: cx + 10, y: 33 },
        tip: { x: cx + 25, y: 33 },
        parentId: "body",
      },
    ],
    cuts: {
      pictureId: "packed",
      parts: [
        {
          id: "head",
          region: { x: 0, y: 0, width: size, height: size },
          picture: { width: size, height: size, data: headData },
          boneIds: ["head"],
        },
        {
          id: "body",
          region: { x: 0, y: 0, width: size, height: size },
          picture: { width: size, height: size, data: bodyData },
          boneIds: ["body"],
        },
        {
          id: "left-arm",
          region: { x: 0, y: 0, width: size, height: size },
          picture: { width: size, height: size, data: leftData },
          boneIds: ["left-arm"],
        },
        {
          id: "right-arm",
          region: { x: 0, y: 0, width: size, height: size },
          picture: { width: size, height: size, data: rightData },
          boneIds: ["right-arm"],
        },
      ],
    },
  });

  return {
    rig: built.rig,
    partPictures: {
      head: { width: size, height: size, data: headData },
      body: { width: size, height: size, data: bodyData },
      "left-arm": { width: size, height: size, data: leftData },
      "right-arm": { width: size, height: size, data: rightData },
    },
    restPicture: { width: size, height: size, data: restData },
  };
}

function make36Pairs(
  overrides: Readonly<Record<number, Partial<RefitPairEvaluation>>> = {},
): RefitPairEvaluation[] {
  return EXPECTED_REFIT_PAIR_IDS.map((pairId, i) => ({
    pairId,
    refitNumber: 0,
    unalignedRefitNumber: 0,
    bad: false,
    badReasons: [],
    measurable: true,
    ...(overrides[i] ?? {}),
  }));
}

describe("Slice 11 measurements, gaps, and refits (Findings 6-17, 19, 20)", () => {
  it("rest difference (< 2%), unclaimed (< 2%), exact premul 24 (Finding 19), and body-back < 50 solid", () => {
    const size = 20;
    const orig = makeRgba(
      size,
      (x, y) => y * size + x < 100,
      [200, 100, 50, 255],
    );
    expect(
      measureRestDifference(
        orig,
        makeRgba(size, (x, y) => y * size + x < 99, [200, 100, 50, 255]),
      ).passed,
    ).toBe(true);
    expect(
      measureRestDifference(
        orig,
        makeRgba(size, (x, y) => y * size + x < 98, [200, 100, 50, 255]),
      ).passed,
    ).toBe(false);

    // Exact premultiplied diff 24: |69*34 - 249*34| = 6120 === 24*255 -> 0 differing pixels
    expect(
      measureRestDifference(
        makeRgba(size, () => true, [69, 0, 0, 34]),
        makeRgba(size, () => true, [249, 0, 0, 34]),
      ).differingPixels,
    ).toBe(0);

    // Unclaimed pixels: 1% pass, 2% fail
    expect(
      measureUnclaimedShare(orig, {
        body: makeRgba(size, (x, y) => y * size + x < 99),
      }).passed,
    ).toBe(true);
    expect(
      measureUnclaimedShare(orig, {
        body: makeRgba(size, (x, y) => y * size + x < 98),
      }).passed,
    ).toBe(false);

    // E129 body-back (< 50 solid) applies only to body-back; required parts need > 0 visible
    expect(isBodyBackEmpty(makeRgba(10, (x, y) => y * 10 + x < 49))).toBe(true);
    expect(isBodyBackEmpty(makeRgba(10, (x, y) => y * 10 + x < 50))).toBe(
      false,
    );
    expect(
      measurePartsMissed(["head"], {
        head: makeRgba(10, (x, y) => x === 0 && y === 0, [200, 200, 200, 30]),
      }),
    ).toEqual([]);
  });

  it("rasterizer marks painted AFTER checking source transparency (Finding 6) and keeps alpha 16 exact", () => {
    const size = 24;
    // Two triangles overlap at destination pixel (10, 10):
    // Triangle 0 maps (10, 10) to transparent source pixel (2, 2);
    // Triangle 1 maps (10, 10) to opaque source pixel (18, 18).
    const texData = makeRgba(
      size,
      (x, y) => x >= 14 && x <= 22 && y >= 14 && y <= 22,
      [255, 80, 40, 255],
    );
    const rig: Rig = {
      target: { kind: "element", id: "overlap-test" },
      variant: makeTestVariant(size),
      bones: [
        {
          id: "body",
          name: "Body",
          joint: { x: 12, y: 12 },
          tip: { x: 12, y: 4 },
        },
      ],
      parts: [
        {
          id: "body",
          pictureId: "p",
          region: { x: 0, y: 0, width: size, height: size },
          mesh: {
            // Vertices 0..2 form tri 0 sampling transparent region (0..6);
            // Vertices 3..5 form tri 1 sampling opaque region (14..22), both covering (10,10) when drawn.
            vertices: [
              [0, 0, [["body", 1]]],
              [6, 0, [["body", 1]]],
              [0, 6, [["body", 1]]],
              [14, 14, [["body", 1]]],
              [22, 14, [["body", 1]]],
              [14, 22, [["body", 1]]],
            ],
            indices: [0, 1, 2, 3, 4, 5],
          },
        },
      ],
    };

    // Shift both triangles onto the same pixel using a mesh where tri 0 is transparent and tri 1 is opaque
    const sharedTriRig: Rig = {
      ...rig,
      parts: [
        {
          ...rig.parts[0]!,
          mesh: {
            // Tri 0: vertices at (8,8), (16,8), (8,16) but wait: vertices ARE both rest pos and UV!
            // Fold tri 0 (transparent region x in [0,8]) over tri 1 (opaque region x in [14,22]) via bone rotation or alpha-16 check.
            vertices: [
              [8, 8, [["body", 1]]],
              [16, 8, [["body", 1]]],
              [8, 16, [["body", 1]]],
              [16, 16, [["body", 1]]],
            ],
            indices: [0, 1, 2, 1, 3, 2],
          },
        },
      ],
    };
    const alpha16Tex = makeRgba(size, () => true, [100, 120, 140, 16]);
    const clip = {
      id: "still",
      name: "still",
      kind: "movement" as const,
      target: sharedTriRig.target,
      length: 1000,
      strength: 1,
      hold: 0,
      easing: "even" as const,
      bones: [
        {
          boneId: "body",
          keys: [
            {
              at: 0,
              pose: [0, 0, 0, 1, 1] as [number, number, number, number, number],
            },
            {
              at: 1,
              pose: [0, 0, 0, 1, 1] as [number, number, number, number, number],
            },
          ],
        },
      ],
    };
    const alpha16Out = rasterizeRigAtMoment(
      sharedTriRig,
      { body: { width: size, height: size, data: alpha16Tex } },
      clip,
      0,
      size,
      size,
    );
    // Shared diagonal edge must stay alpha 16 (painted once, not 31)
    expect(alpha16Out[(12 * size + 12) * 4 + 3]).toBe(16);

    // Folding transparent triangle onto an opaque pixel via 2 bones on one part (same as single-body refit!)
    const foldRig: Rig = {
      target: { kind: "element", id: "fold" },
      variant: makeTestVariant(size),
      bones: [
        {
          id: "body",
          name: "Body",
          joint: { x: 12, y: 12 },
          tip: { x: 12, y: 4 },
        },
        {
          id: "arm",
          name: "Arm",
          parentId: "body",
          joint: { x: 12, y: 12 },
          tip: { x: 20, y: 12 },
        },
      ],
      parts: [
        {
          id: "body",
          pictureId: "p",
          region: { x: 0, y: 0, width: size, height: size },
          mesh: {
            // Tri 0 (transparent region x=2..8) rotates 180 deg via "arm" right on top of Tri 1 (opaque region x=14..22)!
            vertices: [
              [2, 2, [["arm", 1]]],
              [10, 2, [["arm", 1]]],
              [2, 10, [["arm", 1]]],
              [14, 14, [["body", 1]]],
              [22, 14, [["body", 1]]],
              [14, 22, [["body", 1]]],
            ],
            indices: [0, 1, 2, 3, 4, 5],
          },
        },
      ],
    };
    const foldClip = {
      id: "fold",
      name: "fold",
      kind: "movement" as const,
      target: foldRig.target,
      length: 1000,
      strength: 1,
      hold: 0,
      easing: "even" as const,
      bones: [
        {
          boneId: "arm",
          keys: [
            {
              at: 0,
              pose: [0, 0, Math.PI, 1, 1] as [
                number,
                number,
                number,
                number,
                number,
              ],
            },
            {
              at: 1,
              pose: [0, 0, Math.PI, 1, 1] as [
                number,
                number,
                number,
                number,
                number,
              ],
            },
          ],
        },
      ],
    };
    const folded = rasterizeRigAtMoment(
      foldRig,
      { body: { width: size, height: size, data: texData } },
      foldClip,
      0,
      size,
      size,
    );
    // Transparent Tri 0 landed over (16, 16) first, then opaque Tri 1 must still paint (16, 16)!
    expect(folded[(16 * size + 16) * 4 + 3]).toBe(255);
  });

  it("computes uninverted overlap depth, uses actual 12px seam band across 0/1/12px gaps, and normalizes kind exemptions (Findings 7, 12, 14)", () => {
    const size = 140;
    const rectMask = (x0: number, y0: number, x1: number, y1: number) => {
      const m = new Uint8Array(size * size);
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) m[y * size + x] = 1;
      }
      return m;
    };
    const emptyProd = {
      a: makeRgba(size, () => false),
      b: makeRgba(size, () => false),
    };

    // 20-pixel overlap -> seamOverlapDepthPx === 20 (> 12) -> error
    const res20 = measureWrongPartShare(
      { a: rectMask(10, 20, 60, 120), b: rectMask(40, 20, 90, 120) },
      emptyProd,
      size,
      12,
    );
    expect(res20[0]?.seamOverlapDepthPx).toBe(20);
    expect(res20[0]?.reason).toContain("overlap");

    // Adjacent (0px gap), 1px gap, AND 12px gap ALL exclude the 12px seam band (3,800 eligible px each)
    const adj = measureWrongPartShare(
      { a: rectMask(10, 20, 60, 120), b: rectMask(60, 20, 110, 120) },
      emptyProd,
      size,
      12,
    );
    const gap1 = measureWrongPartShare(
      { a: rectMask(10, 20, 60, 120), b: rectMask(61, 20, 111, 120) },
      emptyProd,
      size,
      12,
    );
    const gap12 = measureWrongPartShare(
      { a: rectMask(10, 20, 60, 120), b: rectMask(72, 20, 122, 120) },
      emptyProd,
      size,
      12,
    );
    const gap13 = measureWrongPartShare(
      { a: rectMask(10, 20, 60, 120), b: rectMask(73, 20, 123, 120) },
      emptyProd,
      size,
      12,
    );
    expect(adj[0]?.eligiblePixels).toBe(3800);
    expect(gap1[0]?.eligiblePixels).toBe(3800);
    expect(gap12[0]?.eligiblePixels).toBe(3800);
    expect(gap13[0]?.eligiblePixels).toBe(5000);

    // Kind-normalized limb cap exemptions: upright, bird, and four-legs all exempt armCapMasks["left-arm"]
    const bodyMask = rectMask(40, 20, 100, 120);
    const leftLimbRgba = makeRgba(
      size,
      (x, y) => x >= 45 && x < 75 && y >= 50 && y < 80,
    );
    const capMask = rectMask(45, 50, 75, 80);
    const intentional = {
      neckUnderMask: new Uint8Array(size * size),
      armCapMasks: { "left-arm": capMask },
    };

    for (const [kind, limbId] of [
      ["upright", "left-arm"],
      ["bird", "left-wing"],
      ["four-legs", "left-front-leg"],
    ] as const) {
      const shares = measureWrongPartShare(
        { body: bodyMask },
        { body: makeRgba(size, () => false), [limbId]: leftLimbRgba },
        size,
        12,
        0.03,
        intentional,
        kind,
      );
      expect(shares[0]?.wrongPixels).toBe(0);
      expect(shares[0]?.intentionalOverlapPixels).toBe(900);
    }
  });

  it("enforces full look verdict schema (with lookedAt) and excludes optional tail from decision (Finding 8)", () => {
    const size = 64;
    const { rig, partPictures, restPicture } = makeMovingTestRig(size, 0);
    const baseParts: Record<string, Buffer> = {
      head: Buffer.from(partPictures["head"]!.data),
      body: Buffer.from(partPictures["body"]!.data),
      "left-arm": Buffer.from(partPictures["left-arm"]!.data),
      "right-arm": Buffer.from(partPictures["right-arm"]!.data),
    };
    const rigBuild: RigBuildResult = {
      ok: true,
      outputs: {
        original: Buffer.from(restPicture.data),
        parts: baseParts,
        retainedParts: baseParts,
        headSwaps: {},
        rig: {
          size: [size, size],
          parts: rig.parts.map((p) => ({
            id: p.id,
            file: `parts/${p.id}.png`,
            bones: [p.id],
          })),
          bones: rig.bones.map((b) => ({
            id: b.id,
            name: b.name,
            joint: [b.joint.x, b.joint.y],
            tip: [b.tip?.x ?? 0, b.tip?.y ?? 0],
            ...(b.parentId ? { parentId: b.parentId } : {}),
          })),
          swaps: [],
          made: [],
        },
        stats: {
          figure: 1000,
          inscribed: 10,
          r: 6,
          shift: { e: 1.5, dx: 0, dy: 0, sampledPixels: 100 },
          limbs: [],
          neck: [32, 24],
          neckInfo: {},
          closedInPlace: null,
          feet: [32, 54],
          top: 8,
          bottom: 56,
          residue: [],
          besideFixed: 0,
          backEmpty: true,
        },
        intentionalOverlap: {
          neckUnderMask: new Uint8Array(size * size),
          armCapMasks: {},
        },
      },
    };
    const markedMasks = {
      head: Uint8Array.from({ length: size * size }, (_, i) =>
        (partPictures["head"]!.data[i * 4 + 3] ?? 0) > 24 ? 1 : 0,
      ),
      body: Uint8Array.from({ length: size * size }, (_, i) =>
        (partPictures["body"]!.data[i * 4 + 3] ?? 0) > 24 ? 1 : 0,
      ),
      "left-arm": Uint8Array.from({ length: size * size }, (_, i) =>
        (partPictures["left-arm"]!.data[i * 4 + 3] ?? 0) > 24 ? 1 : 0,
      ),
      "right-arm": Uint8Array.from({ length: size * size }, (_, i) =>
        (partPictures["right-arm"]!.data[i * 4 + 3] ?? 0) > 24 ? 1 : 0,
      ),
    };
    const markedWithTail = {
      neck: [32, 24] as const,
      "left-shoulder": [22, 33] as const,
      "right-shoulder": [42, 33] as const,
      "tail-root": [32, 52] as const,
    };
    const actualWithoutTail = {
      neck: [32, 24] as const,
      "left-shoulder": [22, 33] as const,
      "right-shoulder": [42, 33] as const,
    };

    // Verdict missing reviewer / lookedAt / sentence MUST fail runtime validation
    const malformedVerdict: unknown = {
      imageSha256: "a".repeat(64),
      passed: true,
    };
    const badVerdictRes = evaluateWholePicture({
      rigBuild,
      markedMasks,
      markedJoints: markedWithTail,
      actualJoints: actualWithoutTail,
      correctionCount: 0,
      size,
      imageSha256: "a".repeat(64),
      visualVerdict: malformedVerdict,
      seamBandPx: 2,
      gapInput: {
        rig,
        partPictures,
        restPicture,
        size,
        stepDeg: 30,
        bandScale: size / 1024,
      },
    });
    expect(badVerdictRes.rows.find((r) => r.id === "parts-look")?.passed).toBe(
      false,
    );
    expect(badVerdictRes.overallPassed).toBe(false);

    // Valid verdict + missing optional tail-root: tail is shown as missing, yet joint-errors and overallPassed PASS
    const okRes = evaluateWholePicture({
      rigBuild,
      markedMasks,
      markedJoints: markedWithTail,
      actualJoints: actualWithoutTail,
      correctionCount: 0,
      size,
      imageSha256: "a".repeat(64),
      visualVerdict: {
        imageSha256: "a".repeat(64),
        passed: true,
        reviewer: "coordinator",
        lookedAt: "2026-12-28T23:00:00Z",
        sentence: "All four required parts separate cleanly.",
      },
      seamBandPx: 2,
      gapInput: {
        rig,
        partPictures,
        restPicture,
        size,
        stepDeg: 30,
        bandScale: size / 1024,
      },
    });
    expect(
      okRes.jointErrors.find((j) => j.jointId === "tail-root")?.missing,
    ).toBe(true);
    expect(okRes.rows.find((r) => r.id === "joint-errors")?.passed).toBe(true);
    expect(okRes.overallPassed).toBe(true);
  });

  it("requires all movable bones of kind and visible textures in checkSoftJointGaps (Finding 10) and classifies 4 vs 5 px gaps / notches / pose space", () => {
    const size = 64;
    const { rig, partPictures, restPicture } = makeMovingTestRig(size, 0);

    // Entirely transparent head fails with explicit reason
    const transparentHead = checkSoftJointGaps({
      rig,
      partPictures: {
        ...partPictures,
        head: {
          width: size,
          height: size,
          data: new Uint8Array(size * size * 4),
        },
      },
      restPicture,
      size,
      stepDeg: 30,
      bandScale: size / 1024,
    });
    expect(transparentHead.passed).toBe(false);
    expect(transparentHead.reason).toContain("no visible pixels");

    // Head-only rig (missing left/right limb bones) fails production gap check
    const headOnlyRig: Rig = {
      ...rig,
      bones: rig.bones.filter((b) => b.id === "body" || b.id === "head"),
      parts: rig.parts.filter((p) => p.id === "body" || p.id === "head"),
    };
    const headOnlyRes = checkSoftJointGaps({
      rig: headOnlyRig,
      partPictures,
      restPicture,
      size,
      kind: "upright",
      stepDeg: 30,
      bandScale: size / 1024,
    });
    expect(headOnlyRes.passed).toBe(false);
    expect(headOnlyRes.reason).toContain("missing required movable bones");

    // Enclosed 4px vs 5px formerly-visible gap classification + open slit notch + mixed pose space
    const restSolid = makeRgba(
      size,
      (x, y) => x >= 10 && x <= 50 && y >= 10 && y <= 50,
    );
    const hole4 = makeRgba(
      size,
      (x, y) =>
        x >= 10 &&
        x <= 50 &&
        y >= 10 &&
        y <= 50 &&
        !(y === 30 && x >= 25 && x < 29),
    );
    const hole5 = makeRgba(
      size,
      (x, y) =>
        x >= 10 &&
        x <= 50 &&
        y >= 10 &&
        y <= 50 &&
        !(y === 30 && x >= 25 && x < 30),
    );
    expect(
      classifyTransparentSpaces(hole4, restSolid, size).maxNewGapPixels,
    ).toBe(4);
    expect(
      classifyTransparentSpaces(hole5, restSolid, size).maxNewGapPixels,
    ).toBe(5);

    // Open slit notch (5px wide touching border) reported as openNotchPixels, not gap
    const openSlit = makeRgba(
      size,
      (x, y) =>
        x >= 10 &&
        x <= 50 &&
        y >= 10 &&
        y <= 50 &&
        !(y >= 28 && y < 33 && x <= 25),
    );
    const slitCls = classifyTransparentSpaces(openSlit, restSolid, size);
    expect(slitCls.maxNewGapPixels).toBe(0);
    expect(slitCls.openNotchPixels).toBeGreaterThan(0);

    // Mixed 6px enclosed space: 5 formerly-visible + 1 rest-background => 0 gap, 5 notch, 1 pose
    const restWith1Bg = makeRgba(
      size,
      (x, y) =>
        x >= 10 && x <= 50 && y >= 10 && y <= 50 && !(x === 25 && y === 30),
    );
    const turnedWith6 = makeRgba(
      size,
      (x, y) =>
        x >= 10 &&
        x <= 50 &&
        y >= 10 &&
        y <= 50 &&
        !(y === 30 && x >= 25 && x < 31),
    );
    const mixed = classifyTransparentSpaces(turnedWith6, restWith1Bg, size);
    expect(mixed.maxNewGapPixels).toBe(0);
    expect(mixed.openNotchPixels).toBe(5);
    expect(mixed.poseSpacePixels).toBe(1);
  });

  it("enforces 36 unique measurable pairs in deriveRefitLimit (Finding 16) and normalizes/completes refit placements & tips (Findings 11, 17)", () => {
    // 1 pair -> incomplete-cohort (35 missing)
    const onePair = deriveRefitLimit([make36Pairs()[0]!]);
    expect(onePair.status).toBe("incomplete-cohort");
    expect(onePair.limit).toBeNull();
    if (onePair.status === "incomplete-cohort") {
      expect(onePair.missingPairIds).toHaveLength(35);
    }

    // 36 copies of 1 pair -> incomplete-cohort (duplicates rejected)
    const dup36 = deriveRefitLimit(
      Array.from({ length: 36 }, () => make36Pairs()[0]!),
    );
    expect(dup36.status).toBe("incomplete-cohort");
    expect(dup36.limit).toBeNull();

    // 35 good + 1 unmeasurable -> incomplete-cohort, limit withheld (NO invented 0.5!)
    const withUnmeasurable = deriveRefitLimit(
      make36Pairs({ 7: { measurable: false, refitNumber: 1, bad: true } }),
    );
    expect(withUnmeasurable.status).toBe("incomplete-cohort");
    expect(withUnmeasurable.limit).toBeNull();
    if (withUnmeasurable.status === "incomplete-cohort") {
      expect(withUnmeasurable.unmeasurablePairIds).toEqual([
        EXPECTED_REFIT_PAIR_IDS[7],
      ]);
    }

    // 36 unique measurable pairs: good 0 and bad 0.1 -> limit = 0.05
    const found = deriveRefitLimit(
      make36Pairs({ 0: { refitNumber: 0.1, bad: true, badReasons: ["hole"] } }),
    );
    expect(found.status).toBe("limit-found");
    if (found.status === "limit-found") expect(found.limit).toBe(0.05);

    // 36 unique measurable pairs: equal good/bad -> no-good-refit-left
    const equal = deriveRefitLimit(
      make36Pairs({
        0: { refitNumber: 0, bad: true, badReasons: ["hole"] },
      }),
    );
    expect(equal.status).toBe("no-good-refit-left");
    expect(equal.limit).toBeNull();

    // All 36 unique good -> all-good
    const allGood = deriveRefitLimit(make36Pairs());
    expect(allGood.status).toBe("all-good");

    // Mixed-size 768 vs 1024 proportional rectangles -> 0% aligned & unaligned
    const old768 = makeRgba(
      768,
      (x, y) => x >= 192 && x < 384 && y >= 192 && y < 384,
    );
    const new1024 = makeRgba(
      1024,
      (x, y) => x >= 256 && x < 512 && y >= 256 && y < 512,
    );
    const mixed = computeRefitNumber(
      { width: 768, height: 768, data: old768, format: "rgba" },
      { width: 1024, height: 1024, data: new1024, format: "rgba" },
    );
    expect(mixed.alignedShare).toBe(0);
    expect(mixed.unalignedShare).toBe(0);

    // Finding 17: normalize placement names ("Head" vs "neck"), require complete placements, transform tips
    const N = 64;
    const bodyPic = {
      width: N,
      height: N,
      data: makeRgba(
        N,
        (x, y) =>
          (x >= 24 && x <= 40 && y >= 12 && y <= 54) ||
          (x >= 10 && x <= 54 && y >= 26 && y <= 38),
        [180, 120, 80, 255],
      ),
    };
    const fullRig = buildRig({
      target: { kind: "element", id: "single" },
      variant: makeTestVariant(N),
      picture: bodyPic,
      bones: [
        {
          id: "body",
          name: "Body",
          joint: { x: 32, y: 52 },
          tip: { x: 32, y: 24 },
        },
        {
          id: "head",
          name: "Head",
          joint: { x: 32, y: 24 },
          tip: { x: 32, y: 12 },
          parentId: "body",
        },
        {
          id: "left-arm",
          name: "Left arm",
          joint: { x: 24, y: 32 },
          tip: { x: 10, y: 32 },
          parentId: "body",
        },
        {
          id: "right-arm",
          name: "Right arm",
          joint: { x: 40, y: 32 },
          tip: { x: 54, y: 32 },
          parentId: "body",
        },
      ],
    }).rig;

    // Incomplete placement (missing right-arm) MUST fail as unmeasurable
    const incomplete = evaluateRefitPair({
      pairId: "incomplete",
      previousRig: fullRig,
      oldOutline: { width: N, height: N, data: bodyPic.data },
      newOutline: { width: N, height: N, data: bodyPic.data },
      newPicture: bodyPic,
      newVariant: makeTestVariant(N),
      placedJoints: { Body: [32, 52], Head: [32, 24], "Left arm": [24, 32] },
      markedChangedJoints: {
        neck: [32, 24],
        "left-shoulder": [24, 32],
        "right-shoulder": [40, 32],
      },
      changedCharacterHeight: 42,
      bandScale: N / 1024,
      stepDeg: 30,
    });
    expect(incomplete.measurable).toBe(false);
    expect(incomplete.bad).toBe(true);
    expect(incomplete.badReasons.join(" ")).toContain(
      "incomplete joint placements",
    );

    // Normalized names ("Head" / "Left arm" / "Right arm" vs "neck" / "left-shoulder" / "right-shoulder") score 0 error
    // AND single-body refit supplies joint radii (Finding 11)
    const completeByNames = evaluateRefitPair({
      pairId: "complete",
      previousRig: fullRig,
      oldOutline: { width: N, height: N, data: bodyPic.data },
      newOutline: { width: N, height: N, data: bodyPic.data },
      newPicture: bodyPic,
      newVariant: makeTestVariant(N),
      placedJoints: {
        Body: [32, 52],
        Head: [32, 24],
        "Left arm": [24, 32],
        "Right arm": [40, 32],
      },
      markedChangedJoints: {
        neck: [32, 24],
        "left-shoulder": [24, 32],
        "right-shoulder": [40, 32],
      },
      changedCharacterHeight: 42,
      bandScale: N / 1024,
      stepDeg: 30,
    });
    expect(completeByNames.measurable).toBe(true);
    expect(completeByNames.jointErrors.every((j) => j.errorShare === 0)).toBe(
      true,
    );
    expect(completeByNames.bad).toBe(false);

    // 2x scaled new picture (64 -> 128) transforms old tips into 128x128 coordinates cleanly
    const N2 = 128;
    const bodyPic2 = {
      width: N2,
      height: N2,
      data: makeRgba(
        N2,
        (x, y) =>
          (x >= 48 && x <= 80 && y >= 24 && y <= 108) ||
          (x >= 20 && x <= 108 && y >= 52 && y <= 76),
        [180, 120, 80, 255],
      ),
    };
    const scaledRefit = evaluateRefitPair({
      pairId: "scaled",
      previousRig: fullRig,
      oldOutline: { width: N, height: N, data: bodyPic.data },
      newOutline: { width: N2, height: N2, data: bodyPic2.data },
      newPicture: bodyPic2,
      newVariant: makeTestVariant(N2),
      placedJoints: {
        feet: [64, 104],
        neck: [64, 48],
        "left-shoulder": [48, 64],
        "right-shoulder": [80, 64],
      },
      markedChangedJoints: {
        neck: [64, 48],
        "left-shoulder": [48, 64],
        "right-shoulder": [80, 64],
      },
      changedCharacterHeight: 84,
      bandScale: N2 / 1024,
      stepDeg: 30,
    });
    expect(scaledRefit.measurable).toBe(true);
    expect(scaledRefit.refitNumber).toBeLessThan(0.05);
    expect(scaledRefit.bad).toBe(false);

    // Sanity checks on helper boundaries
    expect(
      evaluateRefitBadness({
        jointErrors: [],
        leftRightSwapped: false,
        gapCheck: completeByNames.gapCheck,
      }).bad,
    ).toBe(true);
    expect(
      moveJointsByOutlineRect(
        { neck: [15, 12] },
        { x: 10, y: 10, width: 10, height: 10 },
        { x: 15, y: 10, width: 10, height: 10 },
      )["neck"],
    ).toEqual([20, 12]);
    expect(evaluateInPlaceDiff(4.9, 10).passed).toBe(true);
    expect(evaluateInPlaceDiff(5.0, 10).passed).toBe(false);
    expect(evaluateInPlaceDiff(0, 0).passed).toBe(false);
    expect(
      measureLeftRightSwapped(
        rasterizePolygon(
          [
            [2, 5],
            [12, 5],
            [12, 20],
            [2, 20],
          ],
          40,
        ),
        rasterizePolygon(
          [
            [25, 5],
            [35, 5],
            [35, 20],
            [25, 20],
          ],
          40,
        ),
        makeRgba(40, (x, y) => x >= 25 && x < 35 && y >= 5 && y < 20),
        makeRgba(40, (x, y) => x >= 2 && x < 12 && y >= 5 && y < 20),
      ),
    ).toBe(true);
    expect(measureJointErrors({ neck: [50, 20] }, {}, 100)[0]?.missing).toBe(
      true,
    );
  });

  it("compares refit holes per joint against the marked-joints rig on the same picture (Delivery B point 1)", () => {
    // Drawn 128x128 figure whose right arm at x=84 closes a > 4 px ordinary under-arm space
    // while the marked left arm at x=40 stays <= 4 px. Height = 112 - 12 + 1 = 101 px (5% = 5.05 px).
    const N = 128;
    const figPic = {
      width: N,
      height: N,
      data: makeRgba(
        N,
        (x, y) =>
          Math.hypot(x - 64, y - 28) <= 16 ||
          (x >= 44 && x <= 84 && y >= 44 && y <= 112) ||
          (x >= 12 && x < 44 && y >= 48 && y <= 62) ||
          (x > 84 && x <= 116 && y >= 48 && y <= 62),
        [200, 140, 90, 255],
      ),
    };
    const markedJoints = {
      feet: [64, 112] as const,
      neck: [64, 44] as const,
      "left-shoulder": [40, 55] as const,
      "right-shoulder": [84, 55] as const,
    };
    const baseRig = buildRig({
      target: { kind: "element", id: "armpit-figure" },
      variant: makeTestVariant(N),
      picture: figPic,
      bones: [
        {
          id: "body",
          name: "Body",
          joint: { x: 64, y: 112 },
          tip: { x: 64, y: 44 },
        },
        {
          id: "head",
          name: "Head",
          joint: { x: 64, y: 44 },
          tip: { x: 64, y: 14 },
          parentId: "body",
        },
        {
          id: "left-arm",
          name: "Left arm",
          joint: { x: 40, y: 55 },
          tip: { x: 14, y: 55 },
          parentId: "body",
        },
        {
          id: "right-arm",
          name: "Right arm",
          joint: { x: 84, y: 55 },
          tip: { x: 114, y: 55 },
          parentId: "body",
        },
      ],
    }).rig;

    // 1. Same picture with the same joints: arm genuinely closes a > 4 px space,
    //    yet refit is GOOD with refitNumber 0 and both numbers are reported.
    const sameRefit = evaluateRefitPair({
      pairId: "same-pic-same-joints",
      kind: "upright",
      previousRig: baseRig,
      oldOutline: { width: N, height: N, data: figPic.data },
      newOutline: { width: N, height: N, data: figPic.data },
      newPicture: figPic,
      newVariant: makeTestVariant(N),
      placedJoints: markedJoints,
      markedChangedJoints: markedJoints,
      changedCharacterHeight: 101,
      bandScale: N / 1024,
      stepDeg: 15,
    });
    expect(sameRefit.measurable).toBe(true);
    expect(sameRefit.refitNumber).toBe(0);
    // Explicitly verify the drawn figure really closes a > 4 px space on right-arm
    expect(sameRefit.gapCheck.maxNewGapPixels).toBeGreaterThan(4);
    expect(sameRefit.markedGapCheck.maxNewGapPixels).toBeGreaterThan(4);
    expect(
      sameRefit.gapComparison.perJoint["right-arm"]?.placed,
    ).toBeGreaterThan(4);
    expect(
      sameRefit.gapComparison.perJoint["right-arm"]?.marked,
    ).toBeGreaterThan(4);
    expect(
      sameRefit.gapComparison.perJoint["left-arm"]?.marked,
    ).toBeLessThanOrEqual(4);
    expect(sameRefit.bad).toBe(false);
    expect(sameRefit.badReasons).toEqual([]);

    // 2. Same figure with left-shoulder placed 4 px wrong (3.96% <= 5% height, NOT swapped):
    //    a > 4 px hole appears on left-arm where the marked joint had <= 4 px -> BAD for that reason alone.
    const wrongShoulderRefit = evaluateRefitPair({
      pairId: "wrong-shoulder-hole",
      kind: "upright",
      previousRig: baseRig,
      oldOutline: { width: N, height: N, data: figPic.data },
      newOutline: { width: N, height: N, data: figPic.data },
      newPicture: figPic,
      newVariant: makeTestVariant(N),
      placedJoints: {
        ...markedJoints,
        "left-shoulder": [44, 55],
      },
      markedChangedJoints: markedJoints,
      changedCharacterHeight: 101,
      bandScale: N / 1024,
      stepDeg: 15,
    });
    expect(wrongShoulderRefit.measurable).toBe(true);
    expect(wrongShoulderRefit.leftRightSwapped).toBe(false);
    expect(wrongShoulderRefit.jointErrors.every((j) => j.withinLimit)).toBe(
      true,
    );
    expect(
      wrongShoulderRefit.gapComparison.perJoint["left-arm"]?.placed,
    ).toBeGreaterThan(4);
    expect(
      wrongShoulderRefit.gapComparison.perJoint["left-arm"]?.marked,
    ).toBeLessThanOrEqual(4);
    expect(wrongShoulderRefit.gapComparison.badJoints).toEqual(["left-arm"]);
    expect(wrongShoulderRefit.bad).toBe(true);
    expect(wrongShoulderRefit.badReasons).toHaveLength(1);
    expect(wrongShoulderRefit.badReasons[0]).toContain("left-arm");
  });
});
