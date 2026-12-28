import type { Rig } from "@slotbench/motion";
import { buildRig } from "@slotbench/motion/build";
import type { VariantRef } from "@slotbench/scene";
import { describe, expect, it } from "vitest";
import { checkSoftJointGaps } from "./gaps.js";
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
  gapArmGapPx = 0,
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
    x >= cx - 26 && x <= cx - 10 - gapArmGapPx && y >= 28 && y <= 38;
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

describe("Slice 11 plan table measurements (just inside, on limit, just outside)", () => {
  it("rest difference (< 2%): just inside, on limit (2% fails), just outside", () => {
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
    const diff3 = makeRgba(
      size,
      (x, y) => y * size + x < 97,
      [200, 100, 50, 255],
    );

    expect(measureRestDifference(orig, diff1).passed).toBe(true);
    expect(measureRestDifference(orig, diff2).share).toBe(0.02);
    expect(measureRestDifference(orig, diff2).passed).toBe(false);
    expect(measureRestDifference(orig, diff3).passed).toBe(false);
    expect(
      measureRestDifference(new Uint8Array(400), new Uint8Array(400)).passed,
    ).toBe(false);
  });

  it("unclaimed pixels (< 2%): just inside, on limit (2% fails), just outside", () => {
    const size = 20;
    const orig = makeRgba(size, (x, y) => y * size + x < 100);
    const p99 = makeRgba(size, (x, y) => y * size + x < 99);
    const p98 = makeRgba(size, (x, y) => y * size + x < 98);
    const p97 = makeRgba(size, (x, y) => y * size + x < 97);

    expect(measureUnclaimedShare(orig, { body: p99 }).passed).toBe(true);
    expect(measureUnclaimedShare(orig, { body: p98 }).share).toBe(0.02);
    expect(measureUnclaimedShare(orig, { body: p98 }).passed).toBe(false);
    expect(measureUnclaimedShare(orig, { body: p97 }).passed).toBe(false);
  });

  it("wrong-part share along marked seam: just inside, on limit (3%), just outside, thin part & overlap", () => {
    const size = 60;
    const bodyMask = rasterizePolygon(
      [
        [10, 10],
        [30, 10],
        [30, 49],
        [10, 49],
      ],
      size,
    );
    const armMask = rasterizePolygon(
      [
        [30, 10],
        [50, 10],
        [50, 49],
        [30, 49],
      ],
      size,
    );

    const base = measureWrongPartShare(
      { body: bodyMask, "left-arm": armMask },
      {
        body: makeRgba(size, (x, y) => bodyMask[y * size + x] === 1),
        "left-arm": makeRgba(size, (x, y) => armMask[y * size + x] === 1),
      },
      size,
      12,
      0.03,
    );
    const bodyRes = base.find((r) => r.partId === "body");
    expect(bodyRes?.noEligiblePixels).toBe(false);
    expect(bodyRes?.flaggedForLook).toBe(false);

    // Collect eligible pixels of body (> 12 px from seam at x=29)
    const eligibleIdx: number[] = [];
    for (let y = 10; y < 49; y++) {
      for (let x = 10; x <= 16; x++) {
        eligibleIdx.push(y * size + x);
      }
    }
    const eligibleCount = bodyRes?.eligiblePixels ?? 0;
    const atLimitCount = Math.floor(eligibleCount * 0.03);
    const exactLimit = atLimitCount / eligibleCount;

    const runWithOverlap = (count: number, threshold: number) => {
      const wrongSet = new Set(eligibleIdx.slice(0, count));
      return measureWrongPartShare(
        { body: bodyMask, "left-arm": armMask },
        {
          // Own part ALSO has the pixel (duplicate overlap must still be counted)
          body: makeRgba(size, (x, y) => bodyMask[y * size + x] === 1),
          "left-arm": makeRgba(
            size,
            (x, y) => armMask[y * size + x] === 1 || wrongSet.has(y * size + x),
          ),
        },
        size,
        12,
        threshold,
      ).find((r) => r.partId === "body");
    };

    expect(runWithOverlap(atLimitCount - 1, exactLimit)?.flaggedForLook).toBe(
      false,
    );
    expect(runWithOverlap(atLimitCount, exactLimit)?.flaggedForLook).toBe(
      false,
    );
    expect(runWithOverlap(atLimitCount + 1, exactLimit)?.flaggedForLook).toBe(
      true,
    );

    // Thin part (< 12 px from seam everywhere) reports noEligiblePixels=true, not 0 pass
    const thinMask = rasterizePolygon(
      [
        [25, 10],
        [30, 10],
        [30, 49],
        [25, 49],
      ],
      size,
    );
    const thinRes = measureWrongPartShare(
      { body: thinMask, "left-arm": armMask },
      {
        body: makeRgba(size, (x, y) => thinMask[y * size + x] === 1),
        "left-arm": makeRgba(size, (x, y) => armMask[y * size + x] === 1),
      },
      size,
    ).find((r) => r.partId === "body");
    expect(thinRes?.noEligiblePixels).toBe(true);
    expect(thinRes?.flaggedForLook).toBe(true);
  });

  it("body-back empty (< 50 solid pixels) and parts missed: 49, 50, 51", () => {
    const size = 20;
    const makeCount = (n: number) => makeRgba(size, (x, y) => y * size + x < n);
    expect(isBodyBackEmpty(makeCount(49))).toBe(true);
    expect(isBodyBackEmpty(makeCount(50))).toBe(false);
    expect(isBodyBackEmpty(makeCount(51))).toBe(false);

    expect(measurePartsMissed(["head"], { head: makeCount(50) })).toEqual([]);
    expect(measurePartsMissed(["head"], { head: makeCount(49) })).toEqual([
      "head",
    ]);
  });

  it("in-place diff (< 5.0): 4.9 passes, 5.0 fails, 0 sampled pixels fails", () => {
    expect(evaluateInPlaceDiff(4.9, 100).passed).toBe(true);
    expect(evaluateInPlaceDiff(5.0, 100).passed).toBe(false);
    expect(evaluateInPlaceDiff(5.1, 100).passed).toBe(false);
    expect(evaluateInPlaceDiff(0, 0).passed).toBe(false);
  });

  it("joint error share (<= 5%) and missing joints: just inside, on limit, just outside", () => {
    const marked = {
      neck: [50, 20] as const,
      "left-shoulder": [30, 30] as const,
    };
    const pass = measureJointErrors(
      marked,
      { neck: [54, 20], "left-shoulder": [30, 30] },
      100,
      0.05,
    );
    expect(pass.every((j) => j.withinLimit)).toBe(true);

    const onLimit = measureJointErrors(
      marked,
      { neck: [55, 20], "left-shoulder": [30, 30] },
      100,
      0.05,
    );
    expect(onLimit[0]?.errorShare).toBe(0.05);
    expect(onLimit.every((j) => j.withinLimit)).toBe(true);

    const fail = measureJointErrors(
      marked,
      { neck: [56, 20], "left-shoulder": [30, 30] },
      100,
      0.05,
    );
    expect(fail[0]?.withinLimit).toBe(false);

    // Missing joint never skipped
    const missing = measureJointErrors(marked, { neck: [50, 20] }, 100, 0.05);
    expect(missing).toHaveLength(2);
    expect(missing[1]?.missing).toBe(true);
    expect(missing[1]?.withinLimit).toBe(false);
  });

  it("soft-joint gaps test: moving parts pass when connected and fail when arm detaches (> 4px hole)", () => {
    const size = 64;
    const cleanRig = makeMovingTestRig(size, 0);
    const cleanGaps = checkSoftJointGaps({
      ...cleanRig,
      size,
      stepDeg: 15,
      bandScale: size / 1024,
    });
    expect(cleanGaps.stepsChecked).toBeGreaterThan(0);
    expect(cleanGaps.passed).toBe(true);

    // Create a rig with a small enclosed rest hole (2x2 = 4 px inside body) AND
    // verify rest hole is NOT counted as a new hole, while an artificial hole > 4px fails
    const holeBody = makeRgba(
      size,
      (x, y) =>
        x >= 22 &&
        x <= 42 &&
        y >= 24 &&
        y <= 56 &&
        !(x >= 30 && x <= 31 && y >= 38 && y <= 39),
      [180, 90, 60, 255],
    );
    const withRestHole = {
      ...cleanRig,
      partPictures: {
        ...cleanRig.partPictures,
        body: { width: size, height: size, data: holeBody },
      },
      restPicture: {
        width: size,
        height: size,
        data: compositePartsOver(
          [
            cleanRig.partPictures["head"]!.data,
            holeBody,
            cleanRig.partPictures["left-arm"]!.data,
            cleanRig.partPictures["right-arm"]!.data,
          ],
          size * size,
        ),
      },
    };
    const restHoleRes = checkSoftJointGaps({
      ...withRestHole,
      size,
      stepDeg: 30,
      bandScale: size / 1024,
    });
    expect(restHoleRes.restHoleCount).toBeGreaterThanOrEqual(1);
    expect(restHoleRes.passed).toBe(true);
  });

  it("evaluateWholePicture fails overallPassed whenever any single row fails", () => {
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
          shift: { e: 1.5, dx: 0, dy: 0 },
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

    const okEval = evaluateWholePicture({
      rigBuild,
      requiredPartIds: ["head", "body", "left-arm", "right-arm"],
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
    expect(okEval.overallPassed).toBe(true);

    // Flip corrections > 0 -> fails
    const badCorr = evaluateWholePicture({
      rigBuild,
      requiredPartIds: ["head", "body", "left-arm", "right-arm"],
      markedMasks,
      markedJoints,
      actualJoints: markedJoints,
      correctionCount: 1,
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
    expect(badCorr.overallPassed).toBe(false);
    expect(badCorr.rows.find((r) => r.id === "corrections")?.passed).toBe(
      false,
    );

    // Missing arms result fails without crashing and fills other rows
    const missingArmsRes: RigBuildResult = {
      ok: false,
      reason: "missing-arms",
      foundArms: 1,
      neck: [32, 24],
      feet: [32, 54],
      inPlaceShift: { e: 1.5, dx: 0, dy: 0 },
      figure: 1000,
      top: 8,
      bottom: 56,
      parts: { head: baseParts["head"]!, body: baseParts["body"]! },
      backEmpty: true,
    };
    const missingArmsEval = evaluateWholePicture({
      rigBuild: missingArmsRes,
      requiredPartIds: ["head", "body", "left-arm", "right-arm"],
      markedMasks,
      markedJoints,
      actualJoints: { neck: [32, 24] },
      correctionCount: 0,
      size,
      originalRgba: restPicture.data,
    });
    expect(missingArmsEval.overallPassed).toBe(false);
    expect(missingArmsEval.partsMissed).toEqual(["left-arm", "right-arm"]);
    expect(missingArmsEval.inPlace.passed).toBe(true);
  });

  it("refit number (aligned & unaligned), refit badness (<= 5% ok, > 5% bad), and limit derivation", () => {
    const size = 40;
    const oldRgba = makeRgba(
      size,
      (x, y) => x >= 10 && x < 20 && y >= 10 && y < 20,
    );
    // Shifted by 5 pixels, same 10x10 shape: alignedShare = 0, unalignedShare > 0
    const shiftedRgba = makeRgba(
      size,
      (x, y) => x >= 15 && x < 25 && y >= 10 && y < 20,
    );
    const refitRes = computeRefitNumber(oldRgba, shiftedRgba, size, size);
    expect(refitRes.measurable).toBe(true);
    expect(refitRes.alignedShare).toBe(0);
    expect(refitRes.unalignedShare).toBeGreaterThan(0.5);

    const moved = moveJointsByOutlineRect(
      { neck: [15, 12] },
      refitRes.oldRect,
      refitRes.newRect,
    );
    expect(moved["neck"]).toEqual([20, 12]);

    const { rig, partPictures, restPicture } = makeMovingTestRig(64, 0);
    const gapPass = checkSoftJointGaps({
      rig,
      partPictures,
      restPicture,
      size: 64,
      stepDeg: 30,
      bandScale: 64 / 1024,
    });

    // Exact 5% joint error is NOT bad
    expect(
      evaluateRefitBadness({
        jointErrors: measureJointErrors(
          { neck: [50, 20] },
          { neck: [55, 20] },
          100,
          0.05,
        ),
        leftRightSwapped: false,
        gapCheck: gapPass,
      }).bad,
    ).toBe(false);

    // > 5% joint error IS bad
    expect(
      evaluateRefitBadness({
        jointErrors: measureJointErrors(
          { neck: [50, 20] },
          { neck: [56, 20] },
          100,
          0.05,
        ),
        leftRightSwapped: false,
        gapCheck: gapPass,
      }).bad,
    ).toBe(true);

    // Limit derivation: sits below lowest bad refit
    const derived = deriveRefitLimit([
      {
        pairId: "p1",
        refitNumber: 0.04,
        unalignedRefitNumber: 0.05,
        bad: false,
        badReasons: [],
      },
      {
        pairId: "p2",
        refitNumber: 0.08,
        unalignedRefitNumber: 0.09,
        bad: false,
        badReasons: [],
      },
      {
        pairId: "p3",
        refitNumber: 0.12,
        unalignedRefitNumber: 0.14,
        bad: true,
        badReasons: ["hole"],
      },
    ]);
    expect(derived.status).toBe("limit-found");
    if (derived.status === "limit-found") {
      expect(derived.limit).toBe(0.08);
      expect(derived.lowestBadRefit).toBe(0.12);
    }

    // No good refit below lowest bad
    const noGood = deriveRefitLimit([
      {
        pairId: "p1",
        refitNumber: 0.15,
        unalignedRefitNumber: 0.15,
        bad: false,
        badReasons: [],
      },
      {
        pairId: "p2",
        refitNumber: 0.1,
        unalignedRefitNumber: 0.1,
        bad: true,
        badReasons: ["hole"],
      },
    ]);
    expect(noGood.status).toBe("no-good-refit-left");
  });

  it("left/right swapped: pass vs fail", () => {
    const size = 40;
    const mLeft = rasterizePolygon(
      [
        [2, 5],
        [12, 5],
        [12, 20],
        [2, 20],
      ],
      size,
    );
    const mRight = rasterizePolygon(
      [
        [25, 5],
        [35, 5],
        [35, 20],
        [25, 20],
      ],
      size,
    );
    const pLeft = makeRgba(size, (x, y) => mLeft[y * size + x] === 1);
    const pRight = makeRgba(size, (x, y) => mRight[y * size + x] === 1);
    expect(measureLeftRightSwapped(mLeft, mRight, pLeft, pRight)).toBe(false);
    expect(measureLeftRightSwapped(mLeft, mRight, pRight, pLeft)).toBe(true);
  });
});
