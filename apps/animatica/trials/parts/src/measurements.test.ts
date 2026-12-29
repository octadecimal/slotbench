import type { Rig } from "@slotbench/motion";
import { buildRig } from "@slotbench/motion/build";
import type { VariantRef } from "@slotbench/scene";
import { describe, expect, it } from "vitest";
import {
  chooseBetterMethodForKind,
  evaluateKindDecisions,
} from "./evaluate.js";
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
  measureBodyStumps,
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

    // Memory retention: steps never retain rendered RGBA; keepWorstRendered controls worstStep/worstNotchStep
    const defaultGaps = checkSoftJointGaps({
      rig,
      partPictures,
      restPicture,
      size,
      stepDeg: 30,
      bandScale: size / 1024,
    });
    expect(defaultGaps.steps.length).toBeGreaterThan(0);
    expect(defaultGaps.steps.every((s) => s.rendered === undefined)).toBe(true);
    expect(defaultGaps.worstStep?.rendered).toBeInstanceOf(Uint8Array);
    expect(defaultGaps.worstNotchStep?.rendered).toBeInstanceOf(Uint8Array);

    const leanGaps = checkSoftJointGaps({
      rig,
      partPictures,
      restPicture,
      size,
      stepDeg: 30,
      bandScale: size / 1024,
      keepWorstRendered: false,
    });
    expect(leanGaps.steps.every((s) => s.rendered === undefined)).toBe(true);
    expect(leanGaps.worstStep?.rendered).toBeUndefined();
    expect(leanGaps.worstNotchStep?.rendered).toBeUndefined();
    expect(leanGaps.maxNewGapPixels).toBe(defaultGaps.maxNewGapPixels);
    expect(leanGaps.openNotchPixels).toBe(defaultGaps.openNotchPixels);
    expect(leanGaps.passed).toBe(defaultGaps.passed);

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
    // Point 12: refit-hole comparison reports both largest holes AND their places
    expect(sameRefit.gapComparison.maxPlacedGapPlace).not.toBeNull();
    expect(sameRefit.gapComparison.maxMarkedGapPlace).not.toBeNull();
    expect(
      wrongShoulderRefit.gapComparison.perJoint["left-arm"]?.placedPlace
        ?.pixels,
    ).toBeGreaterThan(4);
  });

  it("enforces per-kind decisions (11/12/16 upright, count-only bird/four-legs), full precision, and better-way winner (C2 points 6 & 7)", () => {
    // Upright 11 of 16 fails
    const d11 = evaluateKindDecisions({
      upright: { passedCount: 11, totalCount: 16 },
      bird: { passedCount: 0, totalCount: 4 },
      "four-legs": { passedCount: 0, totalCount: 4 },
    });
    expect(d11.upright.status).toBe("fail");
    expect(d11.upright.autoCutApproved).toBe(false);
    expect(d11.bird.status).toBe("pass");
    expect(d11.bird.autoCutApproved).toBeNull();
    expect(d11["four-legs"].status).toBe("pass");
    expect(d11["four-legs"].autoCutApproved).toBeNull();

    // Upright 12 of 16 passes
    const d12 = evaluateKindDecisions({
      upright: { passedCount: 12, totalCount: 16 },
      bird: { passedCount: 2, totalCount: 4 },
      "four-legs": { passedCount: 3, totalCount: 4 },
    });
    expect(d12.upright.status).toBe("pass");
    expect(d12.upright.autoCutApproved).toBe(true);

    // Upright 16 of 16 passes
    const d16 = evaluateKindDecisions({
      upright: { passedCount: 16, totalCount: 16 },
      bird: { passedCount: 4, totalCount: 4 },
      "four-legs": { passedCount: 4, totalCount: 4 },
    });
    expect(d16.upright.status).toBe("pass");
    expect(d16.upright.autoCutApproved).toBe(true);

    // Full precision refit midpoint (not rounded to 4 decimals)
    const precise = deriveRefitLimit(
      make36Pairs({
        0: { refitNumber: 0.000001, bad: false },
        1: { refitNumber: 0.0000023334, bad: true, badReasons: ["hole"] },
      }),
    );
    expect(precise.status).toBe("limit-found");
    if (precise.status === "limit-found") {
      expect(precise.limit).toBeCloseTo(0.0000016667, 10);
      expect(precise.limit).not.toBe(0);
    }

    // Point 7: better-way winner (more passing -> fewer corrections -> trial)
    const morePassing = chooseBetterMethodForKind({
      kind: "upright",
      trial: { passingPictures: 12, totalPictures: 16, totalCorrections: 0 },
      slice9Names: {
        passingPictures: 10,
        totalPictures: 16,
        totalCorrections: 0,
      },
      slice9Points: {
        passingPictures: 14,
        totalPictures: 16,
        totalCorrections: 5,
      },
    });
    expect(morePassing.winner).toBe("slice9-points");

    const fewerCorr = chooseBetterMethodForKind({
      kind: "bird",
      trial: { passingPictures: 3, totalPictures: 4, totalCorrections: 3 },
      slice9Names: {
        passingPictures: 3,
        totalPictures: 4,
        totalCorrections: 1,
      },
      slice9Points: {
        passingPictures: 3,
        totalPictures: 4,
        totalCorrections: 2,
      },
    });
    expect(fewerCorr.winner).toBe("slice9-names");

    const tieTrial = chooseBetterMethodForKind({
      kind: "four-legs",
      trial: { passingPictures: 4, totalPictures: 4, totalCorrections: 1 },
      slice9Names: {
        passingPictures: 4,
        totalPictures: 4,
        totalCorrections: 1,
      },
      slice9Points: {
        passingPictures: 4,
        totalPictures: 4,
        totalCorrections: 1,
      },
    });
    expect(tieTrial.winner).toBe("trial");
  });

  it("marks wrong-part-share as can't be measured when no pixel lies outside the 12 px seam band (C2 point 8)", () => {
    const N = 64;
    const { rig, partPictures, restPicture } = makeMovingTestRig(N);
    const partsBuf: Record<string, Buffer> = {
      head: Buffer.from(partPictures["head"]!.data),
      body: Buffer.from(partPictures["body"]!.data),
      "left-arm": Buffer.from(partPictures["left-arm"]!.data),
      "right-arm": Buffer.from(partPictures["right-arm"]!.data),
    };
    const rigBuild: RigBuildResult = {
      ok: true,
      outputs: {
        original: Buffer.from(restPicture.data),
        parts: partsBuf,
        retainedParts: partsBuf,
        headSwaps: {},
        rig: {
          size: [N, N],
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
          shift: { e: 0, dx: 0, dy: 0, sampledPixels: 200 },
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
          neckUnderMask: new Uint8Array(N * N),
          armCapMasks: {},
        },
      },
    };
    const rectMask = (x0: number, y0: number, x1: number, y1: number) => {
      const m = new Uint8Array(N * N);
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) m[y * N + x] = 1;
      }
      return m;
    };
    const evalRes = evaluateWholePicture({
      rigBuild,
      kind: "upright",
      markedMasks: {
        head: rectMask(24, 8, 40, 24),
        body: rectMask(22, 24, 42, 56),
        // Tiny 8-pixel-wide left-arm right next to body -> 0 pixels outside 12 px seam band!
        "left-arm": rectMask(14, 28, 22, 38),
        "right-arm": rectMask(42, 28, 58, 38),
      },
      markedJoints: {
        neck: [32, 24],
        "left-shoulder": [22, 33],
        "right-shoulder": [42, 33],
      },
      actualJoints: {
        neck: [32, 24],
        "left-shoulder": [22, 33],
        "right-shoulder": [42, 33],
      },
      correctionCount: 0,
      size: N,
      imageSha256: "a".repeat(64),
      visualVerdict: {
        imageSha256: "a".repeat(64),
        passed: true,
        reviewer: "owner",
        lookedAt: "2026-12-28T22:00:00Z",
        sentence: "Clean test figure.",
      },
      gapInput: {
        rig,
        partPictures,
        restPicture,
        size: N,
        kind: "upright",
        stepDeg: 30,
        bandScale: N / 1024,
        requireAllMovableBones: true,
      },
    });
    const wpRow = evalRes.rows.find((r) => r.id === "wrong-part-share");
    expect(wpRow?.cantBeMeasured).toBe(true);
    expect(wpRow?.passed).toBe(false);
    expect(wpRow?.value).toBeNull();
    expect(evalRes.overallPassed).toBe(false);
  });

  it("opens an enclosed > 4 px hole ONLY when turned at stepDeg 5 and fails final whole-picture verdict (C2 point 10)", () => {
    const N = 64;
    // Body + thin frame around pocket x in [12..25], y in [22..35]; left-arm fills the pocket flush at rest (0°).
    const bodyData = makeRgba(
      N,
      (x, y) =>
        (x >= 26 && x <= 42 && y >= 16 && y <= 52) ||
        (x >= 10 && x <= 26 && y >= 20 && y < 22) ||
        (x >= 10 && x <= 26 && y > 35 && y <= 37) ||
        (x >= 10 && x < 12 && y >= 20 && y <= 37),
      [180, 90, 60, 255],
    );
    const headData = makeRgba(
      N,
      (x, y) => x >= 28 && x <= 40 && y >= 4 && y <= 16,
      [90, 180, 90, 255],
    );
    const leftData = makeRgba(
      N,
      (x, y) => x >= 12 && x <= 25 && y >= 22 && y <= 35,
      [90, 90, 200, 255],
    );
    const rightData = makeRgba(
      N,
      (x, y) => x >= 42 && x <= 56 && y >= 24 && y <= 34,
      [90, 90, 200, 255],
    );
    const restData = compositePartsOver(
      [headData, bodyData, leftData, rightData],
      N * N,
    );

    // At rest (0°), zero new enclosed holes exist!
    const restSpaces = classifyTransparentSpaces(restData, restData, N);
    expect(restSpaces.maxNewGapPixels).toBe(0);

    const built = buildRig({
      target: { kind: "element", id: "turn-gap-fig" },
      variant: makeTestVariant(N),
      picture: { width: N, height: N, data: restData },
      bones: [
        {
          id: "body",
          name: "Body",
          joint: { x: 34, y: 50 },
          tip: { x: 34, y: 16 },
        },
        {
          id: "head",
          name: "Head",
          joint: { x: 34, y: 16 },
          tip: { x: 34, y: 6 },
          parentId: "body",
        },
        {
          id: "left-arm",
          name: "Left arm",
          joint: { x: 26, y: 29 },
          tip: { x: 14, y: 29 },
          parentId: "body",
        },
        {
          id: "right-arm",
          name: "Right arm",
          joint: { x: 42, y: 29 },
          tip: { x: 54, y: 29 },
          parentId: "body",
        },
      ],
      cuts: {
        pictureId: "packed",
        parts: [
          {
            id: "head",
            region: { x: 0, y: 0, width: N, height: N },
            picture: { width: N, height: N, data: headData },
            boneIds: ["head"],
          },
          {
            id: "body",
            region: { x: 0, y: 0, width: N, height: N },
            picture: { width: N, height: N, data: bodyData },
            boneIds: ["body"],
          },
          {
            id: "left-arm",
            region: { x: 0, y: 0, width: N, height: N },
            picture: { width: N, height: N, data: leftData },
            boneIds: ["left-arm"],
          },
          {
            id: "right-arm",
            region: { x: 0, y: 0, width: N, height: N },
            picture: { width: N, height: N, data: rightData },
            boneIds: ["right-arm"],
          },
        ],
      },
    });

    const partsBuf: Record<string, Buffer> = {
      head: Buffer.from(headData),
      body: Buffer.from(bodyData),
      "left-arm": Buffer.from(leftData),
      "right-arm": Buffer.from(rightData),
    };
    const rigBuild: RigBuildResult = {
      ok: true,
      outputs: {
        original: Buffer.from(restData),
        parts: partsBuf,
        retainedParts: partsBuf,
        headSwaps: {},
        rig: {
          size: [N, N],
          parts: built.rig.parts.map((p) => ({
            id: p.id,
            file: `parts/${p.id}.png`,
            bones: [p.id],
          })),
          bones: built.rig.bones.map((b) => ({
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
          shift: { e: 0, dx: 0, dy: 0, sampledPixels: 200 },
          limbs: [],
          neck: [34, 16],
          neckInfo: {},
          closedInPlace: null,
          feet: [34, 50],
          top: 4,
          bottom: 52,
          residue: [],
          besideFixed: 0,
          backEmpty: true,
        },
        intentionalOverlap: {
          neckUnderMask: new Uint8Array(N * N),
          armCapMasks: {},
        },
      },
    };

    const evalRes = evaluateWholePicture({
      rigBuild,
      kind: "upright",
      markedMasks: {
        head: Uint8Array.from({ length: N * N }, (_, i) =>
          (headData[i * 4 + 3] ?? 0) > 24 ? 1 : 0,
        ),
        body: Uint8Array.from({ length: N * N }, (_, i) =>
          (bodyData[i * 4 + 3] ?? 0) > 24 ? 1 : 0,
        ),
        "left-arm": Uint8Array.from({ length: N * N }, (_, i) =>
          (leftData[i * 4 + 3] ?? 0) > 24 ? 1 : 0,
        ),
        "right-arm": Uint8Array.from({ length: N * N }, (_, i) =>
          (rightData[i * 4 + 3] ?? 0) > 24 ? 1 : 0,
        ),
      },
      markedJoints: {
        neck: [34, 16],
        "left-shoulder": [26, 29],
        "right-shoulder": [42, 29],
      },
      actualJoints: {
        neck: [34, 16],
        "left-shoulder": [26, 29],
        "right-shoulder": [42, 29],
      },
      correctionCount: 0,
      size: N,
      imageSha256: "a".repeat(64),
      visualVerdict: {
        imageSha256: "a".repeat(64),
        passed: true,
        reviewer: "owner",
        lookedAt: "2026-12-28T22:00:00Z",
        sentence: "Clean at rest.",
      },
      gapInput: {
        rig: built.rig,
        partPictures: {
          head: { width: N, height: N, data: headData },
          body: { width: N, height: N, data: bodyData },
          "left-arm": { width: N, height: N, data: leftData },
          "right-arm": { width: N, height: N, data: rightData },
        },
        restPicture: { width: N, height: N, data: restData },
        size: N,
        kind: "upright",
        stepDeg: 5,
        bandScale: N / 1024,
        requireAllMovableBones: true,
      },
    });

    expect(evalRes.gaps?.maxNewGapPixels).toBeGreaterThan(4);
    expect(evalRes.gaps?.passed).toBe(false);
    expect(evalRes.rows.find((r) => r.id === "gaps")?.passed).toBe(false);
    expect(evalRes.overallPassed).toBe(false);
  });

  it("detects arm stump on front body (>= 50 solid px > 12 px from marked body) and allows clean cuts and 12 px sleeves (C2 point 13)", () => {
    const N = 128;
    const rectMask = (x0: number, y0: number, x1: number, y1: number) => {
      const m = new Uint8Array(N * N);
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) m[y * N + x] = 1;
      }
      return m;
    };

    const markedBody = rectMask(44, 44, 84, 112);
    const markedLeftArm = rectMask(10, 48, 44, 64);
    const markedRightArm = rectMask(84, 48, 118, 64);

    // 1. Clean cut (no stump on body): area = 0, passes
    const cleanBody = makeRgba(
      N,
      (x, y) => x >= 44 && x < 84 && y >= 44 && y < 112,
    );
    const cleanRes = measureBodyStumps({
      bodyRgba: cleanBody,
      markedBodyMask: markedBody,
      markedLimbMasks: {
        "left-arm": markedLeftArm,
        "right-arm": markedRightArm,
      },
      size: N,
      kind: "upright",
    });
    expect(cleanRes.passed).toBe(true);
    expect(cleanRes.area).toBe(0);
    expect(cleanRes.maxReachPx).toBe(0);
    expect(cleanRes.place).toBeNull();

    // 2. Sleeve overlapping by exactly 12 pixels outside marked body (x in [32, 44), distance 1..12 px): passes!
    const sleeve12Body = makeRgba(
      N,
      (x, y) =>
        (x >= 44 && x < 84 && y >= 44 && y < 112) ||
        (x >= 32 && x < 44 && y >= 48 && y < 64),
    );
    const sleeve12Res = measureBodyStumps({
      bodyRgba: sleeve12Body,
      markedBodyMask: markedBody,
      markedLimbMasks: {
        "left-arm": markedLeftArm,
        "right-arm": markedRightArm,
      },
      size: N,
      kind: "upright",
    });
    expect(sleeve12Res.passed).toBe(true);
    expect(sleeve12Res.area).toBe(0);

    // 3. Stump extending past 12 px into marked left-arm (x in [18, 32), y in [50, 60) -> 14x10 = 140 solid px, reach 26 px): fails!
    const stumpBody = makeRgba(
      N,
      (x, y) =>
        (x >= 44 && x < 84 && y >= 44 && y < 112) ||
        (x >= 18 && x < 44 && y >= 50 && y < 60),
    );
    const stumpRes = measureBodyStumps({
      bodyRgba: stumpBody,
      markedBodyMask: markedBody,
      markedLimbMasks: {
        "left-arm": markedLeftArm,
        "right-arm": markedRightArm,
      },
      size: N,
      kind: "upright",
    });
    expect(stumpRes.passed).toBe(false);
    expect(stumpRes.worstLimbId).toBe("left-arm");
    expect(stumpRes.area).toBe(140);
    expect(stumpRes.maxReachPx).toBe(26);
    expect(stumpRes.place?.pixels).toBe(140);
    expect(stumpRes.place?.cx).toBeGreaterThanOrEqual(18);
    expect(stumpRes.place?.cx).toBeLessThanOrEqual(31);

    // Also verify evaluateWholePicture marks body-stump failed and overallPassed = false when body has a stump
    const headData = makeRgba(
      N,
      (x, y) => x >= 52 && x < 76 && y >= 16 && y < 44,
    );
    const leftData = makeRgba(
      N,
      (x, y) => x >= 10 && x < 44 && y >= 48 && y < 64,
    );
    const rightData = makeRgba(
      N,
      (x, y) => x >= 84 && x < 118 && y >= 48 && y < 64,
    );
    const restData = compositePartsOver(
      [headData, stumpBody, leftData, rightData],
      N * N,
    );
    const built = buildRig({
      target: { kind: "element", id: "stump-fig" },
      variant: makeTestVariant(N),
      picture: { width: N, height: N, data: restData },
      bones: [
        {
          id: "body",
          name: "Body",
          joint: { x: 64, y: 110 },
          tip: { x: 64, y: 44 },
        },
        {
          id: "head",
          name: "Head",
          joint: { x: 64, y: 44 },
          tip: { x: 64, y: 20 },
          parentId: "body",
        },
        {
          id: "left-arm",
          name: "Left arm",
          joint: { x: 44, y: 56 },
          tip: { x: 14, y: 56 },
          parentId: "body",
        },
        {
          id: "right-arm",
          name: "Right arm",
          joint: { x: 84, y: 56 },
          tip: { x: 114, y: 56 },
          parentId: "body",
        },
      ],
      cuts: {
        pictureId: "packed",
        parts: [
          {
            id: "head",
            region: { x: 0, y: 0, width: N, height: N },
            picture: { width: N, height: N, data: headData },
            boneIds: ["head"],
          },
          {
            id: "body",
            region: { x: 0, y: 0, width: N, height: N },
            picture: { width: N, height: N, data: stumpBody },
            boneIds: ["body"],
          },
          {
            id: "left-arm",
            region: { x: 0, y: 0, width: N, height: N },
            picture: { width: N, height: N, data: leftData },
            boneIds: ["left-arm"],
          },
          {
            id: "right-arm",
            region: { x: 0, y: 0, width: N, height: N },
            picture: { width: N, height: N, data: rightData },
            boneIds: ["right-arm"],
          },
        ],
      },
    });
    const stumpPartsBuf: Record<string, Buffer> = {
      head: Buffer.from(headData),
      body: Buffer.from(stumpBody),
      "left-arm": Buffer.from(leftData),
      "right-arm": Buffer.from(rightData),
    };
    const whole = evaluateWholePicture({
      rigBuild: {
        ok: true,
        outputs: {
          original: Buffer.from(restData),
          parts: stumpPartsBuf,
          retainedParts: stumpPartsBuf,
          headSwaps: {},
          rig: {
            size: [N, N],
            parts: built.rig.parts.map((p) => ({
              id: p.id,
              file: `parts/${p.id}.png`,
              bones: [p.id],
            })),
            bones: built.rig.bones.map((b) => ({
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
            figure: 2000,
            inscribed: 12,
            r: 8,
            shift: { e: 0, dx: 0, dy: 0, sampledPixels: 500 },
            limbs: [],
            neck: [64, 44],
            neckInfo: {},
            closedInPlace: null,
            feet: [64, 110],
            top: 16,
            bottom: 112,
            residue: [],
            besideFixed: 0,
            backEmpty: true,
          },
          intentionalOverlap: {
            neckUnderMask: new Uint8Array(N * N),
            armCapMasks: {},
          },
        },
      },
      kind: "upright",
      markedMasks: {
        head: rectMask(52, 16, 76, 44),
        body: markedBody,
        "left-arm": markedLeftArm,
        "right-arm": markedRightArm,
      },
      markedJoints: {
        neck: [64, 44],
        "left-shoulder": [44, 56],
        "right-shoulder": [84, 56],
      },
      actualJoints: {
        neck: [64, 44],
        "left-shoulder": [44, 56],
        "right-shoulder": [84, 56],
      },
      correctionCount: 0,
      size: N,
      imageSha256: "a".repeat(64),
      visualVerdict: {
        imageSha256: "a".repeat(64),
        passed: true,
        reviewer: "owner",
        lookedAt: "2026-12-28T22:00:00Z",
        sentence: "Looks ok except body stump.",
      },
      gapInput: {
        rig: built.rig,
        partPictures: {
          head: { width: N, height: N, data: headData },
          body: { width: N, height: N, data: stumpBody },
          "left-arm": { width: N, height: N, data: leftData },
          "right-arm": { width: N, height: N, data: rightData },
        },
        restPicture: { width: N, height: N, data: restData },
        size: N,
        kind: "upright",
        stepDeg: 30,
        bandScale: N / 1024,
        requireAllMovableBones: true,
      },
    });
    expect(whole.bodyStump.passed).toBe(false);
    expect(whole.rows.find((r) => r.id === "body-stump")?.passed).toBe(false);
    expect(whole.overallPassed).toBe(false);
  });

  it("counts all split qualifying pixels per limb together and uses exact Euclidean 12 px distance on diagonal borders (Review-4 point 6 & point 7)", () => {
    const N = 128;
    const rectMask = (x0: number, y0: number, x1: number, y1: number) => {
      const m = new Uint8Array(N * N);
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) m[y * N + x] = 1;
      }
      return m;
    };

    const markedBody = rectMask(44, 44, 84, 112);
    const markedLeftArm = rectMask(10, 44, 44, 100);
    const markedRightArm = rectMask(84, 44, 118, 100);

    // 1. Two separated 30-pixel pieces on left-arm (each < 50, total = 60 >= 50) MUST fail!
    const splitBody = makeRgba(
      N,
      (x, y) =>
        (x >= 44 && x < 84 && y >= 44 && y < 112) ||
        // Piece A: 6x5 = 30 px at x in [20, 26), y in [48, 53) (dist >= 19 > 12)
        (x >= 20 && x < 26 && y >= 48 && y < 53) ||
        // Piece B: 6x5 = 30 px at x in [20, 26), y in [70, 75) (separated by 17 px, dist >= 19 > 12)
        (x >= 20 && x < 26 && y >= 70 && y < 75),
    );
    const splitRes = measureBodyStumps({
      bodyRgba: splitBody,
      markedBodyMask: markedBody,
      markedLimbMasks: {
        "left-arm": markedLeftArm,
        "right-arm": markedRightArm,
      },
      size: N,
      kind: "upright",
    });
    expect(splitRes.area).toBe(60);
    expect(splitRes.passed).toBe(false);

    // 2. Exact Euclidean distance at the 12 px diagonal boundary:
    // Corner of markedBody is (44, 44).
    // Pixel (34, 38) has dx=10, dy=6 -> exact dist = sqrt(136) = 11.662 <= 12 (MUST NOT count!).
    // Pixel (34, 37) has dx=10, dy=7 -> exact dist = sqrt(149) = 12.207 > 12 (MUST count!).
    const diagArm = rectMask(10, 30, 44, 80);
    // 49 solid pixels strictly > 12 px (7x7 at x in [20, 27), y in [50, 57)) + 1 pixel at (34, 38) (dist 11.662 <= 12)
    const body49 = makeRgba(
      N,
      (x, y) =>
        (x >= 44 && x < 84 && y >= 44 && y < 112) ||
        (x >= 20 && x < 27 && y >= 50 && y < 57) ||
        (x === 34 && y === 38),
    );
    const res49 = measureBodyStumps({
      bodyRgba: body49,
      markedBodyMask: markedBody,
      markedLimbMasks: { "left-arm": diagArm, "right-arm": markedRightArm },
      size: N,
      kind: "upright",
    });
    expect(res49.area).toBe(49);
    expect(res49.passed).toBe(true);

    // Add 1 pixel at (34, 37) (exact dist 12.207 > 12) -> 50 pixels -> FAILS!
    const body50 = makeRgba(
      N,
      (x, y) =>
        (x >= 44 && x < 84 && y >= 44 && y < 112) ||
        (x >= 20 && x < 27 && y >= 50 && y < 57) ||
        (x === 34 && y === 38) ||
        (x === 34 && y === 37),
    );
    const res50 = measureBodyStumps({
      bodyRgba: body50,
      markedBodyMask: markedBody,
      markedLimbMasks: { "left-arm": diagArm, "right-arm": markedRightArm },
      size: N,
      kind: "upright",
    });
    expect(res50.area).toBe(50);
    expect(res50.passed).toBe(false);

    // 3. Point 7: evaluateInPlaceDiff with 0 sampled pixels reports cantBeMeasured: true
    const noCore = evaluateInPlaceDiff(0, 0);
    expect(noCore.passed).toBe(false);
    expect(noCore.cantBeMeasured).toBe(true);
  });
});
