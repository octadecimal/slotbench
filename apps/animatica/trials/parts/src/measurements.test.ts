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
  moveJointsByOutlineRect,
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
  const bodyFn = (x: number, y: number) =>
    x >= cx - 10 && x <= cx + 10 && y >= 24 && y <= 56;
  const headFn = (x: number, y: number) =>
    x >= cx - 8 && x <= cx + 8 && y >= 8 && y <= 24;
  const armFn = (x: number, y: number) =>
    x >= cx - 26 && x <= cx - 10 - armGapPx && y >= 28 && y <= 38;
  const rightArmFn = (x: number, y: number) =>
    x >= cx + 10 && x <= cx + 26 && y >= 28 && y <= 38;

  const bodyData = makeRgba(size, bodyFn, [180, 90, 60, 255]);
  const headData = makeRgba(size, headFn, [90, 180, 90, 255]);
  const leftData = makeRgba(size, armFn, [90, 90, 200, 255]);
  const rightData = makeRgba(size, rightArmFn, [90, 90, 200, 255]);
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

describe("Slice 11 plan table measurements (Part 2 rules and limits)", () => {
  it("rest difference (< 2%) uses exact integer premultiplied arithmetic (24 exact passes)", () => {
    const size = 20;
    const orig = makeRgba(
      size,
      (x, y) => y * size + x < 100,
      [200, 100, 50, 255],
    );
    const diff1 = makeRgba(
      size,
      (x, y) => y * size + x < 99,
      [200, 100, 50, 255],
    );
    const diff2 = makeRgba(
      size,
      (x, y) => y * size + x < 98,
      [200, 100, 50, 255],
    );
    expect(measureRestDifference(orig, diff1).passed).toBe(true);
    expect(measureRestDifference(orig, diff2).share).toBe(0.02);
    expect(measureRestDifference(orig, diff2).passed).toBe(false);

    // Finding 19: red 69 vs 249 at alpha 34 -> |69*34 - 249*34| = 180*34 = 6120 = 24*255 (exact 24)
    const p1 = makeRgba(size, () => true, [69, 0, 0, 34]);
    const p2 = makeRgba(size, () => true, [249, 0, 0, 34]);
    expect(measureRestDifference(p1, p2).differingPixels).toBe(0);
  });

  it("unclaimed pixels (< 2%): just inside, on limit (2% fails), just outside", () => {
    const size = 20;
    const orig = makeRgba(size, (x, y) => y * size + x < 100);
    const p99 = makeRgba(size, (x, y) => y * size + x < 99);
    const p98 = makeRgba(size, (x, y) => y * size + x < 98);
    expect(measureUnclaimedShare(orig, { body: p99 }).passed).toBe(true);
    expect(measureUnclaimedShare(orig, { body: p98 }).passed).toBe(false);
  });

  it("wrong-part share uses actual 3% threshold, seam gap <= 12px, and > 12px overlap error", () => {
    const size = 60;
    // 2px gap between body [10..28] and arm [31..50] still forms a seam
    const bodyMask = rasterizePolygon(
      [
        [10, 10],
        [28, 10],
        [28, 49],
        [10, 49],
      ],
      size,
    );
    const armMask = rasterizePolygon(
      [
        [31, 10],
        [50, 10],
        [50, 49],
        [31, 49],
      ],
      size,
    );

    const eligibleIdx: number[] = [];
    for (let y = 10; y < 49; y++) {
      for (let x = 10; x <= 16; x++) {
        eligibleIdx.push(y * size + x);
      }
    }
    const base = measureWrongPartShare(
      { body: bodyMask, "left-arm": armMask },
      {
        body: makeRgba(size, (x, y) => bodyMask[y * size + x] === 1),
        "left-arm": makeRgba(size, (x, y) => armMask[y * size + x] === 1),
      },
      size,
    ).find((r) => r.partId === "body");
    expect(base?.noEligiblePixels).toBe(false);
    expect(base?.flaggedForLook).toBe(false);

    const eligibleCount = base?.eligiblePixels ?? 0;
    const over3Pct = Math.floor(eligibleCount * 0.03) + 1;
    const wrongSet = new Set(eligibleIdx.slice(0, over3Pct));
    const flagged = measureWrongPartShare(
      { body: bodyMask, "left-arm": armMask },
      {
        body: makeRgba(size, (x, y) => bodyMask[y * size + x] === 1),
        "left-arm": makeRgba(
          size,
          (x, y) => armMask[y * size + x] === 1 || wrongSet.has(y * size + x),
        ),
      },
      size,
    ).find((r) => r.partId === "body");
    expect(flagged?.share).toBeGreaterThan(0.03);
    expect(flagged?.flaggedForLook).toBe(true);
  });

  it("body-back (< 50 solid) applies only to body-back; partsMissed checks visible pixels", () => {
    const size = 20;
    const makeCount = (n: number) => makeRgba(size, (x, y) => y * size + x < n);
    expect(isBodyBackEmpty(makeCount(49))).toBe(true);
    expect(isBodyBackEmpty(makeCount(50))).toBe(false);
    // Required part with 10 visible pixels is NOT missed
    expect(measurePartsMissed(["head"], { head: makeCount(10) })).toEqual([]);
    expect(measurePartsMissed(["head"], { head: makeCount(0) })).toEqual([
      "head",
    ]);
  });

  it("rasterizer uses nearest-pixel once per part (alpha 16 stays 16) and detects 5px gap & open notch", () => {
    const size = 64;
    const { rig, partPictures, restPicture } = makeMovingTestRig(size, 0);

    // Uniform alpha-16 texture stays alpha <= 16 (never 31 from double-painted triangle edges)
    const alpha16 = makeRgba(size, () => true, [100, 100, 100, 16]);
    const clip0 = {
      id: "c0",
      name: "c0",
      kind: "movement" as const,
      target: rig.target,
      length: 1000,
      strength: 1,
      hold: 0,
      easing: "even" as const,
      bones: [
        {
          boneId: "head",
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
    const rendered16 = rasterizeRigAtMoment(
      rig,
      {
        head: { width: size, height: size, data: alpha16 },
        body: {
          width: size,
          height: size,
          data: new Uint8Array(size * size * 4),
        },
        "left-arm": {
          width: size,
          height: size,
          data: new Uint8Array(size * size * 4),
        },
        "right-arm": {
          width: size,
          height: size,
          data: new Uint8Array(size * size * 4),
        },
      },
      clip0,
      0,
      size,
      size,
    );
    let maxAlpha = 0;
    for (let i = 3; i < rendered16.length; i += 4) {
      maxAlpha = Math.max(maxAlpha, rendered16[i] ?? 0);
    }
    expect(maxAlpha).toBeLessThanOrEqual(16);

    // Connected rig passes gap test
    const cleanGaps = checkSoftJointGaps({
      rig,
      partPictures,
      restPicture,
      size,
      stepDeg: 15,
      bandScale: size / 1024,
      requireArmOrWingBones: true,
    });
    expect(cleanGaps.passed).toBe(true);

    // Missing texture fails (Finding 10)
    const missingTex = checkSoftJointGaps({
      rig,
      partPictures: {},
      restPicture,
      size,
    });
    expect(missingTex.passed).toBe(false);
    expect(missingTex.reason).toContain("missing texture");

    // Create a rig whose left-arm has a 1x5 transparent slit inside its arm near the body,
    // which is enclosed when turned -> 5 formerly-visible pixels fail (> 4 px)!
    // And an open 5px-wide notch at the joint -> openNotchPixels > 0!
    const badArmData = makeRgba(
      size,
      (x, y) =>
        x >= 6 &&
        x <= 22 &&
        y >= 28 &&
        y <= 38 &&
        !(x === 16 && y >= 31 && y <= 35),
      [90, 90, 200, 255],
    );
    const badGaps = checkSoftJointGaps({
      rig,
      partPictures: {
        ...partPictures,
        "left-arm": { width: size, height: size, data: badArmData },
      },
      restPicture,
      size,
      stepDeg: 15,
      bandScale: size / 1024,
    });
    expect(badGaps.maxNewGapPixels).toBeGreaterThan(4);
    expect(badGaps.passed).toBe(false);

    // Open notch (5px wide slit on top edge of arm near joint, visible at rest)
    const notchArm = makeRgba(
      size,
      (x, y) =>
        x >= 6 &&
        x <= 22 &&
        y >= 28 &&
        y <= 38 &&
        !(x >= 15 && x <= 19 && y >= 28 && y <= 32),
      [90, 90, 200, 255],
    );
    const notchRes = checkSoftJointGaps({
      rig,
      partPictures: {
        ...partPictures,
        "left-arm": { width: size, height: size, data: notchArm },
      },
      restPicture,
      size,
      stepDeg: 30,
      bandScale: size / 1024,
    });
    expect(notchRes.openNotchPixels).toBeGreaterThan(0);
  });

  it("evaluateWholePicture enforces visual look verdict, prop-with-arm, and bird/four-legs kinds", () => {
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
    const markedJoints = {
      neck: [32, 24] as const,
      "left-shoulder": [22, 33] as const,
      "right-shoulder": [42, 33] as const,
    };

    // Without visualVerdict -> "not looked at yet" and overallPassed === false
    const unlooked = evaluateWholePicture({
      rigBuild,
      markedMasks,
      markedJoints,
      actualJoints: markedJoints,
      correctionCount: 0,
      size,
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
    expect(unlooked.overallPassed).toBe(false);
    expect(unlooked.rows.find((r) => r.id === "parts-look")?.value).toBe(
      "not looked at yet",
    );

    // With visualVerdict -> overallPassed === true
    const looked = evaluateWholePicture({
      rigBuild,
      markedMasks,
      markedJoints,
      actualJoints: markedJoints,
      correctionCount: 0,
      size,
      imageSha256: "a".repeat(64),
      visualVerdict: {
        imageSha256: "a".repeat(64),
        reviewer: "coordinator",
        sentence: "All four parts separate cleanly.",
        passed: true,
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
    expect(looked.overallPassed).toBe(true);
  });

  it("mixed-size refit (768 vs 1024), midpoint limit preserving 0, and evaluateRefitPair", () => {
    // 768x768 vs 1024x1024 proportional rectangles -> alignedShare === 0
    const old768 = makeRgba(
      768,
      (x, y) => x >= 192 && x < 384 && y >= 192 && y < 384,
    );
    const new1024 = makeRgba(
      1024,
      (x, y) => x >= 256 && x < 512 && y >= 256 && y < 512,
    );
    const mixedRefit = computeRefitNumber(
      { width: 768, height: 768, data: old768, format: "rgba" },
      { width: 1024, height: 1024, data: new1024, format: "rgba" },
    );
    expect(mixedRefit.alignedShare).toBe(0);

    // Grayscale 1-ch outline support
    const gray1 = new Uint8Array(64 * 64);
    for (let y = 16; y < 32; y++) {
      for (let x = 16; x < 32; x++) gray1[y * 64 + x] = 255;
    }
    const grayRefit = computeRefitNumber(
      { width: 64, height: 64, data: gray1, format: "grayscale" },
      { width: 64, height: 64, data: gray1, format: "grayscale" },
    );
    expect(grayRefit.alignedShare).toBe(0);

    // Midpoint limit: 0 good + 0.1 bad -> limit = 0.05 (strictly > 0 and < 0.1)
    const derived = deriveRefitLimit([
      {
        pairId: "p1",
        refitNumber: 0,
        unalignedRefitNumber: 0,
        bad: false,
        badReasons: [],
        measurable: true,
      },
      {
        pairId: "p2",
        refitNumber: 0.1,
        unalignedRefitNumber: 0.1,
        bad: true,
        badReasons: ["hole"],
        measurable: true,
      },
    ]);
    expect(derived.status).toBe("limit-found");
    if (derived.status === "limit-found") {
      expect(derived.limit).toBe(0.05);
    }

    // NaN / empty joint errors -> bad: true
    const { rig, partPictures, restPicture } = makeMovingTestRig(64, 0);
    const gapPass = checkSoftJointGaps({
      rig,
      partPictures,
      restPicture,
      size: 64,
      stepDeg: 30,
      bandScale: 64 / 1024,
    });
    expect(
      evaluateRefitBadness({
        jointErrors: [],
        leftRightSwapped: false,
        gapCheck: gapPass,
      }).bad,
    ).toBe(true);

    // Complete pair evaluation via evaluateRefitPair (using a compact torso+head rig where head turns +-20 deg cleanly)
    const headOnlyVariant = makeTestVariant(64);
    const compactPic = {
      width: 64,
      height: 64,
      data: makeRgba(
        64,
        (x, y) => x >= 24 && x <= 40 && y >= 16 && y <= 48,
        [180, 120, 80, 255],
      ),
    };
    const compactRig = buildRig({
      target: { kind: "element", id: "compact" },
      variant: headOnlyVariant,
      picture: compactPic,
      bones: [
        {
          id: "body",
          name: "Body",
          joint: { x: 32, y: 46 },
          tip: { x: 32, y: 28 },
        },
        {
          id: "head",
          name: "Head",
          joint: { x: 32, y: 28 },
          tip: { x: 32, y: 16 },
          parentId: "body",
        },
      ],
    }).rig;
    const pairRes = evaluateRefitPair({
      pairId: "pair-1",
      previousRig: compactRig,
      oldOutline: { width: 64, height: 64, data: compactPic.data },
      newOutline: { width: 64, height: 64, data: compactPic.data },
      newPicture: compactPic,
      newVariant: headOnlyVariant,
      placedJoints: { neck: [32, 28] },
      markedChangedJoints: { neck: [32, 28] },
      changedCharacterHeight: 32,
      bandScale: 64 / 1024,
      stepDeg: 20,
    });
    expect(pairRes.measurable).toBe(true);
    expect(pairRes.refitNumber).toBe(0);
    expect(pairRes.bad).toBe(false);

    // moveJointsByOutlineRect + measureLeftRightSwapped + evaluateInPlaceDiff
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

  it("detects an enclosed joint gap that is 0px at rest and opens only when turned", () => {
    const size = 64;
    const { partPictures } = makeMovingTestRig(size, 0);
    // Body has a top & bottom flange forming a sleeve on the left side (x=14..24),
    // while left-arm fills x=10..24, y=26..40 at rest (0°).
    // Rotating left-arm around (14, 33) pulls x=18..23 out of the sleeve, enclosing a >4px gap!
    const sleeveBody = makeRgba(
      size,
      (x, y) =>
        (x >= 22 && x <= 44 && y >= 22 && y <= 46) ||
        (x >= 10 &&
          x <= 22 &&
          ((y >= 22 && y <= 25) || (y >= 41 && y <= 44))) ||
        (x >= 10 && x <= 12 && y >= 22 && y <= 44),
      [200, 90, 90, 255],
    );
    const sleeveArm = makeRgba(
      size,
      (x, y) => x >= 4 && x <= 23 && y >= 26 && y <= 40,
      [90, 90, 200, 255],
    );
    const sleeveRest = new Uint8Array(size * size * 4);
    for (const data of [
      sleeveBody,
      partPictures["head"]!.data,
      sleeveArm,
      partPictures["right-arm"]!.data,
    ]) {
      for (let i = 0; i < sleeveRest.length; i += 4) {
        if ((data[i + 3] ?? 0) > 0) {
          sleeveRest[i] = data[i]!;
          sleeveRest[i + 1] = data[i + 1]!;
          sleeveRest[i + 2] = data[i + 2]!;
          sleeveRest[i + 3] = data[i + 3]!;
        }
      }
    }
    const sleeveBuilt = buildRig({
      target: { kind: "element", id: "char" },
      variant: makeTestVariant(size),
      picture: { width: size, height: size, data: sleeveRest },
      bones: [
        {
          id: "body",
          name: "Body",
          joint: { x: 32, y: 54 },
          tip: { x: 32, y: 24 },
        },
        {
          id: "head",
          name: "Head",
          joint: { x: 32, y: 24 },
          tip: { x: 32, y: 10 },
          parentId: "body",
        },
        {
          id: "left-arm",
          name: "Left arm",
          joint: { x: 22, y: 33 },
          tip: { x: 4, y: 33 },
          parentId: "body",
        },
        {
          id: "right-arm",
          name: "Right arm",
          joint: { x: 42, y: 33 },
          tip: { x: 57, y: 33 },
          parentId: "body",
        },
      ],
      cuts: {
        pictureId: "packed",
        parts: [
          {
            id: "head",
            region: { x: 0, y: 0, width: size, height: size },
            picture: {
              width: size,
              height: size,
              data: partPictures["head"]!.data,
            },
            boneIds: ["head"],
          },
          {
            id: "body",
            region: { x: 0, y: 0, width: size, height: size },
            picture: { width: size, height: size, data: sleeveBody },
            boneIds: ["body"],
          },
          {
            id: "left-arm",
            region: { x: 0, y: 0, width: size, height: size },
            picture: { width: size, height: size, data: sleeveArm },
            boneIds: ["left-arm"],
          },
          {
            id: "right-arm",
            region: { x: 0, y: 0, width: size, height: size },
            picture: {
              width: size,
              height: size,
              data: partPictures["right-arm"]!.data,
            },
            boneIds: ["right-arm"],
          },
        ],
      },
    });
    const res = checkSoftJointGaps({
      rig: sleeveBuilt.rig,
      partPictures: {
        ...partPictures,
        body: { width: size, height: size, data: sleeveBody },
        "left-arm": { width: size, height: size, data: sleeveArm },
      },
      restPicture: { width: size, height: size, data: sleeveRest },
      size,
      stepDeg: 15,
      bandScale: size / 1024,
    });
    expect(res.passed).toBe(false);
    expect(res.maxNewGapPixels).toBeGreaterThan(4);
    expect(res.worstStep?.angleDeg).not.toBe(0);
  });

  it("distinguishes gaps (>4px enclosed formerly-visible), notches (touches rest background), and pose space", () => {
    const size = 40;
    // Base solid square [8..31, 8..31]
    const restBase = makeRgba(
      size,
      (x, y) => x >= 8 && x <= 31 && y >= 8 && y <= 31,
    );

    // 1. Middle-of-body tear of 4 px (passes <= 4) vs 5 px (fails > 4)
    const tear4 = makeRgba(
      size,
      (x, y) =>
        x >= 8 &&
        x <= 31 &&
        y >= 8 &&
        y <= 31 &&
        !(y === 20 && x >= 18 && x <= 21),
    );
    const tear5 = makeRgba(
      size,
      (x, y) =>
        x >= 8 &&
        x <= 31 &&
        y >= 8 &&
        y <= 31 &&
        !(y === 20 && x >= 18 && x <= 22),
    );
    const r4 = classifyTransparentSpaces(tear4, restBase, size);
    expect(r4.maxNewGapPixels).toBe(4);
    expect(r4.openNotchPixels).toBe(0);
    expect(r4.poseSpacePixels).toBe(0);

    const r5 = classifyTransparentSpaces(tear5, restBase, size);
    expect(r5.maxNewGapPixels).toBe(5);
    expect(r5.openNotchPixels).toBe(0);

    // 2. Same 4px and 5px tears when pose has also closed a background space elsewhere ([12..14, 4..7] closed by top bridge y=2..3)
    const closedElsewhere = (tearPred: (x: number, y: number) => boolean) =>
      makeRgba(
        size,
        (x, y) =>
          tearPred(x, y) ||
          (x >= 10 && x <= 16 && y >= 2 && y <= 3) ||
          ((x === 10 || x === 16) && y >= 4 && y <= 7),
      );
    const r4Closed = classifyTransparentSpaces(
      closedElsewhere(
        (x, y) =>
          x >= 8 &&
          x <= 31 &&
          y >= 8 &&
          y <= 31 &&
          !(y === 20 && x >= 18 && x <= 21),
      ),
      restBase,
      size,
    );
    expect(r4Closed.maxNewGapPixels).toBe(4);
    expect(r4Closed.poseSpacePixels).toBe(20); // 5 cols (11..15) x 4 rows (4..7)

    const r5Closed = classifyTransparentSpaces(
      closedElsewhere(
        (x, y) =>
          x >= 8 &&
          x <= 31 &&
          y >= 8 &&
          y <= 31 &&
          !(y === 20 && x >= 18 && x <= 22),
      ),
      restBase,
      size,
    );
    expect(r5Closed.maxNewGapPixels).toBe(5);
    expect(r5Closed.poseSpacePixels).toBe(20);

    // 3. Tear that reaches the outer edge => notch (not a gap)
    const edgeTear = makeRgba(
      size,
      (x, y) =>
        x >= 8 &&
        x <= 31 &&
        y >= 8 &&
        y <= 31 &&
        !(x === 8 && y >= 15 && y <= 22),
    );
    const rEdge = classifyTransparentSpaces(edgeTear, restBase, size);
    expect(rEdge.maxNewGapPixels).toBe(0);
    expect(rEdge.openNotchPixels).toBe(8);

    // 4. Pose closes a space and also pulls an edge in (raccoon's case) => notch + poseSpace, 0 gap
    const raccoonCase = makeRgba(
      size,
      (x, y) =>
        (x >= 8 &&
          x <= 31 &&
          y >= 8 &&
          y <= 31 &&
          !(x >= 12 && x <= 16 && y >= 8 && y <= 11)) ||
        (x >= 10 && x <= 18 && y >= 2 && y <= 3) ||
        ((x === 10 || x === 18) && y >= 4 && y <= 7),
    );
    const rRaccoon = classifyTransparentSpaces(raccoonCase, restBase, size);
    expect(rRaccoon.maxNewGapPixels).toBe(0);
    expect(rRaccoon.poseSpacePixels).toBe(28); // 7 cols (11..17) x 4 rows (4..7)
    expect(rRaccoon.openNotchPixels).toBe(20); // 5 cols (12..16) x 4 rows (8..11)

    // 5. Hole that was already there at rest and grows => notch, 0 gap
    const restWithHole = makeRgba(
      size,
      (x, y) =>
        x >= 8 &&
        x <= 31 &&
        y >= 8 &&
        y <= 31 &&
        !(x >= 18 && x <= 19 && y >= 18 && y <= 19),
    );
    const grownHole = makeRgba(
      size,
      (x, y) =>
        x >= 8 &&
        x <= 31 &&
        y >= 8 &&
        y <= 31 &&
        !(x >= 18 && x <= 21 && y >= 18 && y <= 21),
    );
    const rGrown = classifyTransparentSpaces(grownHole, restWithHole, size);
    expect(rGrown.maxNewGapPixels).toBe(0);
    expect(rGrown.openNotchPixels).toBe(12); // 16 - 4 = 12 newly empty pixels
  });

  it("wrong-part-share skips body-back and does not fail on no-eligible-pixels", () => {
    const size = 20;
    const bodyBack = new Uint8Array(size * size);
    bodyBack.fill(1);
    const headMask = new Uint8Array(size * size);
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < size; x++) headMask[y * size + x] = 1;
    }
    const produced = {
      "body-back": makeRgba(size, () => true),
      head: makeRgba(size, (x, y) => y < 8),
    };
    const res = measureWrongPartShare(
      { "body-back": bodyBack, head: headMask },
      produced,
      size,
      12,
    );
    expect(res.find((r) => r.partId === "body-back")).toBeUndefined();
    expect(res.find((r) => r.partId === "head")?.noEligiblePixels).toBe(true);
  });

  it("reports gap width (2 * max distance to non-gap) and scopes notches to joint neighborhood", () => {
    const size = 64;
    const { partPictures } = makeMovingTestRig(size, 0);
    // Arm with a rounded shoulder cap centered at joint (22, 33) (as rigbuild produces):
    // turning it gives 0 gaps and 0 notches inside the joint neighborhood (radius 10),
    // even though the arm tip moves away outside the circle.
    const cappedArm = makeRgba(
      size,
      (x, y) =>
        (x >= 6 && x <= 22 && y >= 28 && y <= 38) ||
        Math.hypot(x - 22, y - 33) <= 5.5,
      [90, 90, 200, 255],
    );
    const cappedRest = compositePartsOver(
      [
        partPictures["head"]!.data,
        partPictures["body"]!.data,
        cappedArm,
        partPictures["right-arm"]!.data,
      ],
      size * size,
    );
    const cappedBuilt = buildRig({
      target: { kind: "element", id: "char" },
      variant: makeTestVariant(size),
      picture: { width: size, height: size, data: cappedRest },
      bones: [
        {
          id: "body",
          name: "Body",
          joint: { x: 32, y: 54 },
          tip: { x: 32, y: 24 },
        },
        {
          id: "head",
          name: "Head",
          joint: { x: 32, y: 24 },
          tip: { x: 32, y: 10 },
          parentId: "body",
        },
        {
          id: "left-arm",
          name: "Left arm",
          joint: { x: 22, y: 33 },
          tip: { x: 6, y: 33 },
          parentId: "body",
        },
        {
          id: "right-arm",
          name: "Right arm",
          joint: { x: 42, y: 33 },
          tip: { x: 57, y: 33 },
          parentId: "body",
        },
      ],
      cuts: {
        pictureId: "packed",
        parts: [
          {
            id: "head",
            region: { x: 0, y: 0, width: size, height: size },
            picture: {
              width: size,
              height: size,
              data: partPictures["head"]!.data,
            },
            boneIds: ["head"],
          },
          {
            id: "body",
            region: { x: 0, y: 0, width: size, height: size },
            picture: {
              width: size,
              height: size,
              data: partPictures["body"]!.data,
            },
            boneIds: ["body"],
          },
          {
            id: "left-arm",
            region: { x: 0, y: 0, width: size, height: size },
            picture: { width: size, height: size, data: cappedArm },
            boneIds: ["left-arm"],
          },
          {
            id: "right-arm",
            region: { x: 0, y: 0, width: size, height: size },
            picture: {
              width: size,
              height: size,
              data: partPictures["right-arm"]!.data,
            },
            boneIds: ["right-arm"],
          },
        ],
      },
    });
    const clean = checkSoftJointGaps({
      rig: cappedBuilt.rig,
      partPictures: {
        ...partPictures,
        "left-arm": { width: size, height: size, data: cappedArm },
      },
      restPicture: { width: size, height: size, data: cappedRest },
      size,
      stepDeg: 15,
      bandScale: size / 1024,
      notchRadii: { "left-arm": 10, "right-arm": 10, head: 10 },
    });
    expect(clean.passed).toBe(true);
    expect(clean.maxNewGapPixels).toBe(0);
    expect(clean.maxNewGapWidthPx).toBe(0);
    // Within the 10px joint neighborhood, the ~6x10 upper-arm pixels inside the radius
    // vacate their resting horizontal footprint when turned -75° (59 px), while all
    // distal arm pixels outside the 10px radius are excluded.
    expect(clean.openNotchPixels).toBe(59);

    // A 3x5 enclosed gap has max distance 2 from a non-gap pixel at its center -> width 4 px
    const restSolid = makeRgba(
      size,
      (x, y) => x >= 10 && x <= 50 && y >= 10 && y <= 50,
    );
    const turnedWith3x5Gap = makeRgba(
      size,
      (x, y) =>
        x >= 10 &&
        x <= 50 &&
        y >= 10 &&
        y <= 50 &&
        !(x >= 28 && x <= 30 && y >= 28 && y <= 32),
    );
    const gapRes = classifyTransparentSpaces(turnedWith3x5Gap, restSolid, size);
    expect(gapRes.maxNewGapPixels).toBe(15);
    expect(gapRes.maxNewGapWidthPx).toBe(4);
    expect(gapRes.newGapPlace?.widthPx).toBe(4);
  });
});
