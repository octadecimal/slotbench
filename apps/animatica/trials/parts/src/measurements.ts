import { checkSoftJointGaps, type GapCheckResult } from "./gaps.js";
import { chamferDistance, type RigBuildResult } from "./rigbuild.js";

export type Point2D = readonly [number, number];

export type JointMap = Readonly<Record<string, Point2D>>;

export const VISIBLE_ALPHA_THRESHOLD = 24;
export const REST_DIFF_LIMIT = 0.02;
export const UNCLAIMED_LIMIT = 0.02;
export const WRONG_PART_LOOK_THRESHOLD = 0.03;
export const SEAM_BAND_PX = 12;
export const MIN_VALID_PART_SOLID_PIXELS = 50;
export const IN_PLACE_DIFF_LIMIT = 5.0;
export const JOINT_ERROR_LIMIT = 0.05;

export type RestDifferenceResult = {
  visiblePixels: number;
  differingPixels: number;
  share: number;
  passed: boolean;
  reason?: string;
};

export type UnclaimedPixelsResult = {
  visiblePixels: number;
  unclaimedPixels: number;
  share: number;
  passed: boolean;
  reason?: string;
};

export type IntentionalOverlapMasks = {
  /** Pixels of `head` that come from `headonly` under the body's collar. */
  neckUnderMask?: Uint8Array;
  /** Pixels of each arm inside its shoulder cap (`inCap(arm, i) < 1`). */
  armCapMasks?: Readonly<Record<string, Uint8Array>>;
};

export type WrongPartMeasurement = {
  partId: string;
  eligiblePixels: number;
  wrongPixels: number;
  intentionalOverlapPixels: number;
  share: number;
  noEligiblePixels: boolean;
  flaggedForLook: boolean;
  reason?: string;
};

export type JointErrorMeasurement = {
  jointId: string;
  marked: Point2D;
  actual: Point2D | null;
  missing: boolean;
  distancePx: number;
  errorShare: number;
  withinLimit: boolean;
  reason?: string;
};

export type TableRowResult = {
  id:
    | "rest-difference"
    | "unclaimed-pixels"
    | "parts-missed"
    | "left-right-swapped"
    | "wrong-part-share"
    | "gaps"
    | "in-place"
    | "joint-errors"
    | "corrections";
  label: string;
  value: number | string | boolean | null;
  limit: string;
  passed: boolean;
  reason?: string;
};

export type WholePictureEvaluation = {
  overallPassed: boolean;
  rows: TableRowResult[];
  restDifference: RestDifferenceResult;
  unclaimed: UnclaimedPixelsResult;
  partsMissed: string[];
  leftRightSwapped: boolean;
  wrongPartShares: WrongPartMeasurement[];
  gaps: GapCheckResult | null;
  inPlace: { diff: number | null; passed: boolean; reason?: string };
  jointErrors: JointErrorMeasurement[];
  correctionCount: number;
};

/**
 * Scanline-fill a closed polygon (12..40 points in pixel coordinates) into a binary mask.
 */
export function rasterizePolygon(
  points: readonly Point2D[],
  size: number,
): Uint8Array {
  const mask = new Uint8Array(size * size);
  if (points.length < 3) return mask;

  let minY = size - 1;
  let maxY = 0;
  for (const [, y] of points) {
    minY = Math.max(0, Math.min(minY, Math.floor(y)));
    maxY = Math.min(size - 1, Math.max(maxY, Math.ceil(y)));
  }

  for (let y = minY; y <= maxY; y++) {
    const py = y + 0.5;
    const xs: number[] = [];
    for (let i = 0; i < points.length; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      if (!a || !b) continue;
      const [x1, y1] = a;
      const [x2, y2] = b;
      if ((y1 <= py && y2 > py) || (y2 <= py && y1 > py)) {
        const t = (py - y1) / (y2 - y1);
        xs.push(x1 + t * (x2 - x1));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xStart = Math.max(0, Math.ceil((xs[k] ?? 0) - 0.5));
      const xEnd = Math.min(size - 1, Math.floor((xs[k + 1] ?? 0) - 0.5));
      for (let x = xStart; x <= xEnd; x++) {
        mask[y * size + x] = 1;
      }
    }
  }
  return mask;
}

/**
 * Composite parts back-to-front using standard Porter-Duff source-over blending.
 */
export function compositePartsOver(
  orderedPartRgbas: readonly Uint8Array[],
  pixelCount: number,
): Uint8Array {
  const out = new Uint8Array(pixelCount * 4);
  for (const part of orderedPartRgbas) {
    for (let i = 0; i < pixelCount; i++) {
      const idx = i * 4;
      const sa = (part[idx + 3] ?? 0) / 255;
      if (sa <= 0) continue;
      const da = (out[idx + 3] ?? 0) / 255;
      const oa = sa + da * (1 - sa);
      if (oa <= 0) continue;
      out[idx] = Math.round(
        ((part[idx] ?? 0) * sa + (out[idx] ?? 0) * da * (1 - sa)) / oa,
      );
      out[idx + 1] = Math.round(
        ((part[idx + 1] ?? 0) * sa + (out[idx + 1] ?? 0) * da * (1 - sa)) / oa,
      );
      out[idx + 2] = Math.round(
        ((part[idx + 2] ?? 0) * sa + (out[idx + 2] ?? 0) * da * (1 - sa)) / oa,
      );
      out[idx + 3] = Math.round(oa * 255);
    }
  }
  return out;
}

/**
 * Plan row: "The parts, put together, look like the picture" (< 2% differ).
 * Visible = alpha > 24. Two pixels differ when any premultiplied RGB channel
 * or alpha differs by > 24.
 */
export function measureRestDifference(
  originalRgba: Uint8Array,
  compositedRgba: Uint8Array,
  limit = REST_DIFF_LIMIT,
): RestDifferenceResult {
  const pixelCount = Math.floor(originalRgba.length / 4);
  let visiblePixels = 0;
  let differingPixels = 0;

  for (let i = 0; i < pixelCount; i++) {
    const idx = i * 4;
    const a1 = originalRgba[idx + 3] ?? 0;
    const a2 = compositedRgba[idx + 3] ?? 0;
    if (a1 > VISIBLE_ALPHA_THRESHOLD) {
      visiblePixels++;
    }
    if (a1 <= VISIBLE_ALPHA_THRESHOLD && a2 <= VISIBLE_ALPHA_THRESHOLD) {
      continue;
    }
    const f1 = a1 / 255;
    const f2 = a2 / 255;
    const differs =
      Math.abs(a1 - a2) > VISIBLE_ALPHA_THRESHOLD ||
      Math.abs(
        (originalRgba[idx] ?? 0) * f1 - (compositedRgba[idx] ?? 0) * f2,
      ) > VISIBLE_ALPHA_THRESHOLD ||
      Math.abs(
        (originalRgba[idx + 1] ?? 0) * f1 - (compositedRgba[idx + 1] ?? 0) * f2,
      ) > VISIBLE_ALPHA_THRESHOLD ||
      Math.abs(
        (originalRgba[idx + 2] ?? 0) * f1 - (compositedRgba[idx + 2] ?? 0) * f2,
      ) > VISIBLE_ALPHA_THRESHOLD;
    if (differs) {
      differingPixels++;
    }
  }

  if (visiblePixels === 0) {
    return {
      visiblePixels: 0,
      differingPixels,
      share: 1,
      passed: false,
      reason: "no visible pixels in original picture",
    };
  }

  const share = differingPixels / visiblePixels;
  return {
    visiblePixels,
    differingPixels,
    share,
    passed: share < limit,
  };
}

/**
 * Plan row: "Every pixel belongs to a part" (< 2% belong to none).
 * Visible = alpha > 24.
 */
export function measureUnclaimedShare(
  originalRgba: Uint8Array,
  producedParts: Readonly<Record<string, Uint8Array>>,
  limit = UNCLAIMED_LIMIT,
): UnclaimedPixelsResult {
  const partBufs = Object.values(producedParts);
  const pixelCount = Math.floor(originalRgba.length / 4);
  let visiblePixels = 0;
  let unclaimedPixels = 0;

  for (let i = 0; i < pixelCount; i++) {
    const aOrig = originalRgba[i * 4 + 3] ?? 0;
    if (aOrig <= VISIBLE_ALPHA_THRESHOLD) continue;
    visiblePixels++;
    const claimed = partBufs.some(
      (b) => (b[i * 4 + 3] ?? 0) > VISIBLE_ALPHA_THRESHOLD,
    );
    if (!claimed) unclaimedPixels++;
  }

  if (visiblePixels === 0) {
    return {
      visiblePixels: 0,
      unclaimedPixels: 0,
      share: 1,
      passed: false,
      reason: "no visible pixels in original picture",
    };
  }

  const share = unclaimedPixels / visiblePixels;
  return {
    visiblePixels,
    unclaimedPixels,
    share,
    passed: share < limit,
  };
}

/**
 * Count visible pixels (alpha > 24) in an RGBA buffer.
 */
export function countVisiblePixels(rgba: Uint8Array): number {
  let count = 0;
  for (let i = 3; i < rgba.length; i += 4) {
    if ((rgba[i] ?? 0) > VISIBLE_ALPHA_THRESHOLD) count++;
  }
  return count;
}

/**
 * Count solid pixels (alpha > 128) in an RGBA buffer (used by E129 `body-back < 50`).
 */
export function countSolidPixels(rgba: Uint8Array): number {
  let count = 0;
  for (let i = 3; i < rgba.length; i += 4) {
    if ((rgba[i] ?? 0) > 128) count++;
  }
  return count;
}

/**
 * E129: a body-back part with fewer than 50 solid pixels (alpha > 128) is empty and omitted.
 */
export function isBodyBackEmpty(
  rgba: Uint8Array | undefined,
  minSolidPixels = MIN_VALID_PART_SOLID_PIXELS,
): boolean {
  if (!rgba) return true;
  return countSolidPixels(rgba) < minSolidPixels;
}

/**
 * Identify required parts that are missing or have fewer than `minSolidPixels` solid pixels.
 */
export function measurePartsMissed(
  requiredPartIds: readonly string[],
  producedParts: Readonly<Record<string, Uint8Array>>,
  minSolidPixels = MIN_VALID_PART_SOLID_PIXELS,
): string[] {
  const missed: string[] = [];
  for (const id of requiredPartIds) {
    const buf = producedParts[id];
    if (!buf || countSolidPixels(buf) < minSolidPixels) {
      missed.push(id);
    }
  }
  return missed;
}

function overlapCount(mask: Uint8Array, rgba: Uint8Array | undefined): number {
  if (!rgba) return 0;
  let count = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] && (rgba[i * 4 + 3] ?? 0) > VISIBLE_ALPHA_THRESHOLD) count++;
  }
  return count;
}

/**
 * Determine whether produced `left-arm` and `right-arm` are swapped relative to
 * hand-marked `left-arm` and `right-arm` masks.
 */
export function measureLeftRightSwapped(
  markedLeft: Uint8Array,
  markedRight: Uint8Array,
  producedLeft: Uint8Array | undefined,
  producedRight: Uint8Array | undefined,
): boolean {
  const ll = overlapCount(markedLeft, producedLeft);
  const lr = overlapCount(markedRight, producedLeft);
  const rl = overlapCount(markedLeft, producedRight);
  const rr = overlapCount(markedRight, producedRight);
  return lr > ll && rl > rr;
}

/**
 * Compute the seam mask for `partId`: pixels of `markedMasks[partId]` that are
 * 8-adjacent to any other marked part `otherId !== partId`.
 */
export function computeMarkedSeamMask(
  partId: string,
  markedMasks: Readonly<Record<string, Uint8Array>>,
  size: number,
): Uint8Array {
  const own = markedMasks[partId];
  const seam = new Uint8Array(size * size);
  if (!own) return seam;

  const others = Object.entries(markedMasks)
    .filter(([id]) => id !== partId)
    .map(([, m]) => m);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      if (!own[i]) continue;
      let touchesOther = false;
      for (let dy = -1; dy <= 1 && !touchesOther; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const X = x + dx;
          const Y = y + dy;
          if (X < 0 || Y < 0 || X >= size || Y >= size) continue;
          const j = Y * size + X;
          if (others.some((m) => Boolean(m[j]))) {
            touchesOther = true;
            break;
          }
        }
      }
      if (touchesOther) seam[i] = 1;
    }
  }
  return seam;
}

function isIntentionalOverlap(
  partId: string,
  otherId: string,
  pixelIndex: number,
  intentional?: IntentionalOverlapMasks,
): boolean {
  if (
    (partId === "head" && otherId === "body-back") ||
    (partId === "body-back" && otherId === "head")
  ) {
    return true;
  }
  if (
    ((partId === "head" && otherId === "body") ||
      (partId === "body" && otherId === "head")) &&
    Boolean(intentional?.neckUnderMask?.[pixelIndex])
  ) {
    return true;
  }
  if (
    partId === "body" &&
    (otherId === "left-arm" || otherId === "right-arm") &&
    Boolean(intentional?.armCapMasks?.[otherId]?.[pixelIndex])
  ) {
    return true;
  }
  if (
    (partId === "left-arm" || partId === "right-arm") &&
    otherId === "body" &&
    Boolean(intentional?.armCapMasks?.[partId]?.[pixelIndex])
  ) {
    return true;
  }
  return false;
}

/**
 * Measure the share of each marked part's pixels (outside a `seamBandPx` band along
 * the marked **seam** where two marked parts meet) that the method gave to another part
 * (even when the own part also has the pixel), excluding intentional overlap.
 * Reports `noEligiblePixels: true` and flags for a look if no pixels remain outside the band.
 */
export function measureWrongPartShare(
  markedMasks: Readonly<Record<string, Uint8Array>>,
  producedParts: Readonly<Record<string, Uint8Array>>,
  size: number,
  seamBandPx = SEAM_BAND_PX,
  flagThreshold = WRONG_PART_LOOK_THRESHOLD,
  intentional?: IntentionalOverlapMasks,
): WrongPartMeasurement[] {
  const markedIds = Object.keys(markedMasks);
  const producedEntries = Object.entries(producedParts);
  const results: WrongPartMeasurement[] = [];

  for (const partId of markedIds) {
    const mask = markedMasks[partId];
    if (!mask) continue;
    const seam = computeMarkedSeamMask(partId, markedMasks, size);
    const seamInverted = Uint8Array.from(seam, (v) => (v ? 0 : 1));
    const distToSeam = chamferDistance(seamInverted, size);

    let eligiblePixels = 0;
    let wrongPixels = 0;
    let intentionalOverlapPixels = 0;

    for (let i = 0; i < mask.length; i++) {
      if (!mask[i]) continue;
      if ((distToSeam[i] ?? 0) <= seamBandPx) continue;
      eligiblePixels++;

      let hasNonIntentionalOther = false;
      let hasIntentionalOther = false;

      for (const [otherId, otherRgba] of producedEntries) {
        if (otherId === partId) continue;
        if ((otherRgba[i * 4 + 3] ?? 0) <= VISIBLE_ALPHA_THRESHOLD) continue;
        if (isIntentionalOverlap(partId, otherId, i, intentional)) {
          hasIntentionalOther = true;
        } else {
          hasNonIntentionalOther = true;
        }
      }

      if (hasNonIntentionalOther) {
        wrongPixels++;
      } else if (hasIntentionalOther) {
        intentionalOverlapPixels++;
      }
    }

    if (eligiblePixels === 0) {
      results.push({
        partId,
        eligiblePixels: 0,
        wrongPixels: 0,
        intentionalOverlapPixels: 0,
        share: 1,
        noEligiblePixels: true,
        flaggedForLook: true,
        reason: "no eligible pixels outside 12px marked seam band",
      });
      continue;
    }

    const share = wrongPixels / eligiblePixels;
    results.push({
      partId,
      eligiblePixels,
      wrongPixels,
      intentionalOverlapPixels,
      share,
      noEligiblePixels: false,
      flaggedForLook: share > flagThreshold,
    });
  }

  return results;
}

/**
 * Measure joint distance from hand-marked joints as a share of character height.
 * Missing counterparts are never skipped; they fail with `missing: true`.
 */
export function measureJointErrors(
  markedJoints: JointMap,
  actualJoints: JointMap,
  characterHeight: number,
  limit = JOINT_ERROR_LIMIT,
): JointErrorMeasurement[] {
  if (characterHeight <= 0) {
    throw new RangeError("characterHeight must be positive");
  }
  const out: JointErrorMeasurement[] = [];
  for (const [jointId, marked] of Object.entries(markedJoints)) {
    const actual = actualJoints[jointId];
    if (!actual) {
      out.push({
        jointId,
        marked,
        actual: null,
        missing: true,
        distancePx: Number.POSITIVE_INFINITY,
        errorShare: Number.POSITIVE_INFINITY,
        withinLimit: false,
        reason: `missing joint "${jointId}"`,
      });
      continue;
    }
    const distancePx = Math.hypot(actual[0] - marked[0], actual[1] - marked[1]);
    const errorShare = distancePx / characterHeight;
    out.push({
      jointId,
      marked,
      actual,
      missing: false,
      distancePx,
      errorShare,
      withinLimit: errorShare <= limit,
    });
  }
  return out;
}

/**
 * Evaluate `rigbuild`'s already-computed in-place shift error (`diff < 5.0` passes;
 * `5.0` or no sampled pixels fails).
 */
export function evaluateInPlaceDiff(
  shiftError: number,
  sampledCorePixels: number,
  limit = IN_PLACE_DIFF_LIMIT,
): { diff: number | null; passed: boolean; reason?: string } {
  if (sampledCorePixels <= 0 || !Number.isFinite(shiftError)) {
    return {
      diff: null,
      passed: false,
      reason: "no sampled core pixels for in-place check",
    };
  }
  return {
    diff: shiftError,
    passed: shiftError < limit,
    ...(shiftError >= limit
      ? { reason: `in-place diff ${shiftError.toFixed(2)} >= ${limit}` }
      : {}),
  };
}

/**
 * Evaluate a character picture as a whole against every row of the Slice 11 plan table.
 * Any row that cannot be measured fails with a reason and never counts as passed.
 */
export function evaluateWholePicture(params: {
  rigBuild: RigBuildResult;
  requiredPartIds: readonly string[];
  markedMasks: Readonly<Record<string, Uint8Array>>;
  markedJoints: JointMap;
  actualJoints: JointMap;
  correctionCount: number;
  size: number;
  originalRgba?: Uint8Array;
  gapInput?: Parameters<typeof checkSoftJointGaps>[0];
  intentionalOverlap?: IntentionalOverlapMasks;
  seamBandPx?: number;
  wrongPartThreshold?: number;
  jointErrorLimit?: number;
}): WholePictureEvaluation {
  const { rigBuild } = params;
  const producedParts: Record<string, Uint8Array> = rigBuild.ok
    ? rigBuild.outputs.parts
    : rigBuild.parts;

  const originalRgba =
    params.originalRgba ??
    (rigBuild.ok ? rigBuild.outputs.original : undefined);

  const orderedPartBufs = rigBuild.ok
    ? rigBuild.outputs.rig.parts
        .map((p) => producedParts[p.id])
        .filter((b): b is Uint8Array => b !== undefined)
    : Object.values(producedParts);

  const composited = compositePartsOver(
    orderedPartBufs,
    params.size * params.size,
  );

  const restDifference: RestDifferenceResult = originalRgba
    ? measureRestDifference(originalRgba, composited)
    : {
        visiblePixels: 0,
        differingPixels: 0,
        share: 1,
        passed: false,
        reason: "original picture unavailable",
      };

  const unclaimed: UnclaimedPixelsResult = originalRgba
    ? measureUnclaimedShare(originalRgba, producedParts)
    : {
        visiblePixels: 0,
        unclaimedPixels: 0,
        share: 1,
        passed: false,
        reason: "original picture unavailable",
      };

  const partsMissed = measurePartsMissed(params.requiredPartIds, producedParts);
  const partsMissedPassed = rigBuild.ok && partsMissed.length === 0;

  const markedLeft = params.markedMasks["left-arm"];
  const markedRight = params.markedMasks["right-arm"];
  const leftRightSwapped =
    markedLeft && markedRight
      ? measureLeftRightSwapped(
          markedLeft,
          markedRight,
          producedParts["left-arm"],
          producedParts["right-arm"],
        )
      : false;
  const swappedMeasurable = Boolean(
    markedLeft &&
    markedRight &&
    producedParts["left-arm"] &&
    producedParts["right-arm"],
  );

  const wrongPartShares = measureWrongPartShare(
    params.markedMasks,
    producedParts,
    params.size,
    params.seamBandPx ?? SEAM_BAND_PX,
    params.wrongPartThreshold ?? WRONG_PART_LOOK_THRESHOLD,
    params.intentionalOverlap,
  );
  const wrongPartPassed =
    wrongPartShares.length > 0 &&
    wrongPartShares.every((w) => !w.flaggedForLook && !w.noEligiblePixels);

  const gaps = params.gapInput ? checkSoftJointGaps(params.gapInput) : null;

  const shiftError = rigBuild.ok
    ? rigBuild.outputs.stats.shift.e
    : rigBuild.inPlaceShift.e;
  const figure = rigBuild.ok ? rigBuild.outputs.stats.figure : rigBuild.figure;
  const inPlace = evaluateInPlaceDiff(shiftError, figure);

  const top = rigBuild.ok ? rigBuild.outputs.stats.top : rigBuild.top;
  const bottom = rigBuild.ok ? rigBuild.outputs.stats.bottom : rigBuild.bottom;
  const characterHeight = Math.max(1, bottom - top + 1);
  const jointErrors = measureJointErrors(
    params.markedJoints,
    params.actualJoints,
    characterHeight,
    params.jointErrorLimit ?? JOINT_ERROR_LIMIT,
  );
  const jointsPassed =
    jointErrors.length > 0 && jointErrors.every((j) => j.withinLimit);

  const rows: TableRowResult[] = [
    {
      id: "rest-difference",
      label: "The parts, put together, look like the picture",
      value: Number(restDifference.share.toFixed(4)),
      limit: "< 2%",
      passed: restDifference.passed,
      ...(restDifference.reason ? { reason: restDifference.reason } : {}),
    },
    {
      id: "unclaimed-pixels",
      label: "Every pixel belongs to a part",
      value: Number(unclaimed.share.toFixed(4)),
      limit: "< 2%",
      passed: unclaimed.passed,
      ...(unclaimed.reason ? { reason: unclaimed.reason } : {}),
    },
    {
      id: "parts-missed",
      label: "Parts missed",
      value: partsMissed.length,
      limit: "0",
      passed: partsMissedPassed,
      ...(!rigBuild.ok
        ? { reason: rigBuild.reason }
        : partsMissed.length > 0
          ? { reason: `missed: ${partsMissed.join(", ")}` }
          : {}),
    },
    {
      id: "left-right-swapped",
      label: "Left and right swapped",
      value: swappedMeasurable ? leftRightSwapped : null,
      limit: "false",
      passed: swappedMeasurable && !leftRightSwapped,
      ...(!swappedMeasurable
        ? { reason: "left-arm or right-arm missing for swap check" }
        : {}),
    },
    {
      id: "wrong-part-share",
      label: "Pixels on the wrong part (outside 12px seam)",
      value: Number(
        wrongPartShares.reduce((m, w) => Math.max(m, w.share), 0).toFixed(4),
      ),
      limit: "<= 3%",
      passed: wrongPartPassed,
      ...(!wrongPartPassed
        ? {
            reason:
              wrongPartShares
                .filter((w) => w.flaggedForLook || w.noEligiblePixels)
                .map((w) => `${w.partId}: ${w.reason ?? w.share.toFixed(3)}`)
                .join("; ") || "no marked parts",
          }
        : {}),
    },
    {
      id: "gaps",
      label: "Gaps when turned (5 deg steps, soft-joint)",
      value: gaps ? gaps.maxNewHolePixels : null,
      limit: "<= 4 px",
      passed: gaps ? gaps.passed : false,
      ...(gaps?.reason
        ? { reason: gaps.reason }
        : !gaps
          ? { reason: "gap check not run" }
          : {}),
    },
    {
      id: "in-place",
      label: "No-head edit stayed in place",
      value: inPlace.diff !== null ? Number(inPlace.diff.toFixed(2)) : null,
      limit: "< 5.0",
      passed: inPlace.passed,
      ...(inPlace.reason ? { reason: inPlace.reason } : {}),
    },
    {
      id: "joint-errors",
      label: "Joint distance from hand marks",
      value: Number(
        jointErrors
          .reduce(
            (m, j) =>
              Number.isFinite(j.errorShare)
                ? Math.max(m, j.errorShare)
                : Infinity,
            0,
          )
          .toFixed(4),
      ),
      limit: `<= ${params.jointErrorLimit ?? JOINT_ERROR_LIMIT}`,
      passed: jointsPassed,
      ...(!jointsPassed
        ? {
            reason:
              jointErrors
                .filter((j) => !j.withinLimit)
                .map(
                  (j) => j.reason ?? `${j.jointId}: ${j.errorShare.toFixed(3)}`,
                )
                .join("; ") || "no joints",
          }
        : {}),
    },
    {
      id: "corrections",
      label: "Hand corrections needed",
      value: params.correctionCount,
      limit: "0",
      passed: params.correctionCount === 0,
    },
  ];

  return {
    overallPassed: rows.every((r) => r.passed),
    rows,
    restDifference,
    unclaimed,
    partsMissed,
    leftRightSwapped,
    wrongPartShares,
    gaps,
    inPlace,
    jointErrors,
    correctionCount: params.correctionCount,
  };
}
