import { createHash } from "node:crypto";
import { z } from "zod";
import {
  isDecisionJoint,
  isIntendedOverlapForKind,
  LIMB_PAIR_BY_KIND,
  mapPartsByKind,
  normalizeJointId,
  normalizeJointMap,
  normalizePartId,
  REQUIRED_PARTS_BY_KIND,
  type CharacterKind,
  type Point2D,
} from "./kinds.js";
import {
  checkSoftJointGaps,
  type GapCheckResult,
  type RegionPlace,
} from "./gaps.js";
import {
  chamferDistance,
  type IntentionalOverlapMasks,
  type RigBuildResult,
} from "./rigbuild.js";

export { LIMB_PAIR_BY_KIND, mapPartsByKind, REQUIRED_PARTS_BY_KIND };
export type { Point2D };

export type JointMap = Readonly<Record<string, Point2D>>;

const ISO_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

export const VISIBLE_ALPHA_THRESHOLD = 24;
export const REST_DIFF_LIMIT = 0.02;
export const UNCLAIMED_LIMIT = 0.02;
export const WRONG_PART_LOOK_THRESHOLD = 0.03;
export const SEAM_BAND_PX = 12;
export const MIN_VALID_PART_SOLID_PIXELS = 50;
export const IN_PLACE_DIFF_LIMIT = 5.0;
export const REFIT_JOINT_LIMIT = 0.05;

export const VisualLookVerdictSchema = z.strictObject({
  imageSha256: z.string().regex(/^[0-9a-f]{64}$/),
  passed: z.boolean(),
  reviewer: z.string().trim().min(1),
  lookedAt: z
    .string()
    .refine(
      (s) => ISO_TIMESTAMP_RE.test(s) && !Number.isNaN(Date.parse(s)),
      "lookedAt must be a valid ISO-8601 timestamp",
    ),
  sentence: z.string().trim().min(3),
});

export type VisualLookVerdict = z.infer<typeof VisualLookVerdictSchema>;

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

export type WrongPartMeasurement = {
  partId: string;
  eligiblePixels: number;
  wrongPixels: number;
  intentionalOverlapPixels: number;
  share: number;
  noEligiblePixels: boolean;
  flaggedForLook: boolean;
  seamOverlapDepthPx: number;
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

export type LimbStumpMeasurement = {
  limbId: string;
  area: number;
  maxReachPx: number;
  place: RegionPlace | null;
  passed: boolean;
  reason?: string;
};

export type BodyStumpResult = {
  passed: boolean;
  worstLimbId: string | null;
  area: number;
  maxReachPx: number;
  place: RegionPlace | null;
  perLimb: LimbStumpMeasurement[];
  reason?: string;
};

export type CutRowStatus =
  "pass" | "fail" | "can't be measured" | "not needed" | "not measured";

export type TableRowResult = {
  id:
    | "rest-difference"
    | "unclaimed-pixels"
    | "parts-missed"
    | "left-right-swapped"
    | "wrong-part-share"
    | "body-stump"
    | "parts-look"
    | "gaps"
    | "in-place"
    | "joint-errors"
    | "corrections";
  label: string;
  value: number | string | boolean | null;
  limit: string;
  status: CutRowStatus;
  passed: boolean;
  /** True when no eligible pixel exists to measure this row (Point 8 / Review-4 point 7). */
  cantBeMeasured?: boolean;
  reason?: string;
};

export type WholePictureEvaluation = {
  status: "pass" | "fail" | "can't be measured" | "not measured";
  overallPassed: boolean;
  expectedPartsSha256: string;
  rows: TableRowResult[];
  restDifference: RestDifferenceResult;
  unclaimed: UnclaimedPixelsResult;
  partsMissed: string[];
  leftRightSwapped: boolean;
  wrongPartShares: WrongPartMeasurement[];
  bodyStump: BodyStumpResult;
  tailWrongPart: WrongPartMeasurement | null;
  gaps: GapCheckResult | null;
  inPlace: {
    diff: number | null;
    passed: boolean;
    cantBeMeasured?: boolean;
    reason?: string;
  } | null;
  jointErrors: JointErrorMeasurement[];
  correctionCount: number | null;
  visualVerdict: VisualLookVerdict | null;
};

/**
 * Scanline-fill a closed polygon into a binary mask.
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
 * Uses exact integer premultiplied arithmetic (`|c1 * a1 - c2 * a2| > 24 * 255`).
 */
export function measureRestDifference(
  originalRgba: Uint8Array,
  compositedRgba: Uint8Array,
  limit = REST_DIFF_LIMIT,
): RestDifferenceResult {
  const pixelCount = Math.floor(originalRgba.length / 4);
  const premulThreshold = VISIBLE_ALPHA_THRESHOLD * 255;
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
    const differs =
      Math.abs(a1 - a2) > VISIBLE_ALPHA_THRESHOLD ||
      Math.abs(
        (originalRgba[idx] ?? 0) * a1 - (compositedRgba[idx] ?? 0) * a2,
      ) > premulThreshold ||
      Math.abs(
        (originalRgba[idx + 1] ?? 0) * a1 - (compositedRgba[idx + 1] ?? 0) * a2,
      ) > premulThreshold ||
      Math.abs(
        (originalRgba[idx + 2] ?? 0) * a1 - (compositedRgba[idx + 2] ?? 0) * a2,
      ) > premulThreshold;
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
 * E129: `body-back` with fewer than 50 solid pixels (`alpha > 128`) is empty and omitted.
 */
export function isBodyBackEmpty(
  rgba: Uint8Array | undefined,
  minSolidPixels = MIN_VALID_PART_SOLID_PIXELS,
): boolean {
  if (!rgba) return true;
  return countSolidPixels(rgba) < minSolidPixels;
}

/**
 * Identify required parts that are missing or have no visible pixels (`alpha > 24`).
 */
export function measurePartsMissed(
  requiredPartIds: readonly string[],
  producedParts: Readonly<Record<string, Uint8Array>>,
): string[] {
  const missed: string[] = [];
  for (const id of requiredPartIds) {
    const buf = producedParts[id];
    if (!buf || countVisiblePixels(buf) === 0) {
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
 * Determine whether produced left and right limbs are swapped relative to
 * hand-marked left and right limb masks.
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
 * Compute interior overlap depth and exact seam-band distance for `partId` (Finding 7):
 * - Interior overlap depth uses the UNINVERTED `own` mask (`chamferDistance(own, size)`).
 * - A seam pixel of `own` is either an overlapping pixel (`own & others`) or a boundary pixel
 *   of `own` within `seamBandPx + 1` of another part (so gaps of 0..12 px all form a seam).
 * - `distFromSeamEdge` is the distance from that seam edge; pixels with `< seamBandPx`
 *   (exact 12-pixel band inward from the seam) are excluded from `wrong-part-share`.
 */
function analyzePartSeam(
  partId: string,
  markedMasks: Readonly<Record<string, Uint8Array>>,
  size: number,
  seamBandPx = SEAM_BAND_PX,
): {
  distFromSeamEdge: Float32Array;
  seamOverlapDepthPx: number;
  completelyCovered: boolean;
} {
  const own = markedMasks[partId];
  const n = size * size;
  if (!own) {
    return {
      distFromSeamEdge: new Float32Array(n).fill(1e9),
      seamOverlapDepthPx: 0,
      completelyCovered: false,
    };
  }

  const othersUnion = new Uint8Array(n);
  for (const [otherId, m] of Object.entries(markedMasks)) {
    if (otherId === partId) continue;
    for (let i = 0; i < n; i++) {
      if (m[i]) othersUnion[i] = 1;
    }
  }

  // Distance from every pixel to the nearest pixel of `othersUnion`
  const othersInv = Uint8Array.from(othersUnion, (v) => (v ? 0 : 1));
  const distToOthers = chamferDistance(othersInv, size);

  // Interior distance inside `own` (UNINVERTED `own`: distance to nearest 0 of `own`)
  const distInOwn = chamferDistance(own, size);
  let maxOverlapDepth = 0;
  let ownPixels = 0;
  let exclusivePixels = 0;
  const seamEdge = new Uint8Array(n);

  for (let i = 0; i < n; i++) {
    if (!own[i]) continue;
    ownPixels++;
    if (othersUnion[i]) {
      seamEdge[i] = 1;
      const d = distInOwn[i] ?? 0;
      if (d > maxOverlapDepth) maxOverlapDepth = d;
    } else {
      exclusivePixels++;
      // Boundary pixel of `own` facing another part across a gap of <= seamBandPx:
      // it must be within `seamBandPx + 1` of another part AND have a 4-connected
      // neighbor outside `own` that is strictly closer to that other part.
      const dToOther = distToOthers[i] ?? 1e9;
      if ((distInOwn[i] ?? 1e9) <= 1.5 && dToOther <= seamBandPx + 1) {
        const x = i % size;
        const y = Math.floor(i / size);
        const facesOther =
          (x > 0 &&
            !own[i - 1] &&
            (distToOthers[i - 1] ?? 1e9) < dToOther - 0.5) ||
          (x + 1 < size &&
            !own[i + 1] &&
            (distToOthers[i + 1] ?? 1e9) < dToOther - 0.5) ||
          (y > 0 &&
            !own[i - size] &&
            (distToOthers[i - size] ?? 1e9) < dToOther - 0.5) ||
          (y + 1 < size &&
            !own[i + size] &&
            (distToOthers[i + size] ?? 1e9) < dToOther - 0.5);
        if (facesOther) {
          seamEdge[i] = 1;
        }
      }
    }
  }

  const seamEdgeInv = Uint8Array.from(seamEdge, (v) => (v ? 0 : 1));
  const distFromSeamEdge = chamferDistance(seamEdgeInv, size);

  return {
    distFromSeamEdge,
    seamOverlapDepthPx: maxOverlapDepth,
    completelyCovered: ownPixels > 0 && exclusivePixels === 0,
  };
}

/**
 * Normalize marked masks by merging an optional `prop` into its carrying limb
 * (Decision 14: a prop belongs to the limb that holds it).
 */
export function mergePropIntoCarryingArm(
  markedMasks: Readonly<Record<string, Uint8Array>>,
  carryingArm?: string,
  kind: CharacterKind = "upright",
): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  for (const [k, v] of Object.entries(markedMasks)) {
    const canon = normalizePartId(k, kind);
    if (canon === "prop") continue;
    out[canon] = v;
  }
  const propMask = markedMasks["prop"];
  const targetLimb = carryingArm
    ? normalizePartId(carryingArm, kind)
    : undefined;
  if (propMask && targetLimb && out[targetLimb]) {
    const arm = out[targetLimb];
    const merged = new Uint8Array(arm.length);
    for (let i = 0; i < arm.length; i++) {
      merged[i] = arm[i] || propMask[i] ? 1 : 0;
    }
    out[targetLimb] = merged;
  } else if (propMask) {
    out["prop"] = propMask;
  }
  return out;
}

/**
 * Measure the share of each marked part's pixels (outside a `seamBandPx` band along
 * the marked seam) that the method gave to another part, excluding intentional overlap
 * normalized through the single kind table.
 */
export function measureWrongPartShare(
  markedMasks: Readonly<Record<string, Uint8Array>>,
  producedParts: Readonly<Record<string, Uint8Array>>,
  size: number,
  seamBandPx = SEAM_BAND_PX,
  flagThreshold = WRONG_PART_LOOK_THRESHOLD,
  intentional?: IntentionalOverlapMasks,
  kind: CharacterKind = "upright",
): WrongPartMeasurement[] {
  const normMarked: Record<string, Uint8Array> = {};
  for (const [id, m] of Object.entries(markedMasks)) {
    normMarked[normalizePartId(id, kind)] = m;
  }
  const normProduced = mapPartsByKind(producedParts, kind);
  const producedEntries = Object.entries(normProduced);
  const results: WrongPartMeasurement[] = [];

  for (const [partId, mask] of Object.entries(normMarked)) {
    if (partId === "body-back") continue;

    const { distFromSeamEdge, seamOverlapDepthPx, completelyCovered } =
      analyzePartSeam(partId, normMarked, size, seamBandPx);

    if (completelyCovered || seamOverlapDepthPx > seamBandPx) {
      results.push({
        partId,
        eligiblePixels: 0,
        wrongPixels: 0,
        intentionalOverlapPixels: 0,
        share: 1,
        noEligiblePixels: true,
        flaggedForLook: true,
        seamOverlapDepthPx: completelyCovered
          ? Math.max(seamOverlapDepthPx, seamBandPx + 1)
          : seamOverlapDepthPx,
        reason: completelyCovered
          ? `marked outline "${partId}" is completely covered by neighboring outlines; marker must resolve`
          : `marked outlines overlap by ${seamOverlapDepthPx.toFixed(1)} px (> ${String(seamBandPx)} px); marker must resolve`,
      });
      continue;
    }

    let eligiblePixels = 0;
    let wrongPixels = 0;
    let intentionalOverlapPixels = 0;

    for (let i = 0; i < mask.length; i++) {
      if (!mask[i]) continue;
      if ((distFromSeamEdge[i] ?? 1e9) < seamBandPx) continue;
      eligiblePixels++;

      let hasNonIntentionalOther = false;
      let hasIntentionalOther = false;

      for (const [otherId, otherRgba] of producedEntries) {
        if (otherId === partId) continue;
        if ((otherRgba[i * 4 + 3] ?? 0) <= VISIBLE_ALPHA_THRESHOLD) continue;
        if (isIntendedOverlapForKind(kind, partId, otherId, i, intentional)) {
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
        seamOverlapDepthPx,
        reason: `no eligible pixels outside ${String(seamBandPx)}px marked seam band`,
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
      seamOverlapDepthPx,
    });
  }

  return results;
}

/**
 * Measure joint distance from hand-marked joints as a share of character height.
 * Normalizes joint names through the single kind table; missing counterparts fail explicitly.
 */
export function measureJointErrors(
  markedJoints: JointMap,
  actualJoints: JointMap,
  characterHeight: number,
  limit = REFIT_JOINT_LIMIT,
): JointErrorMeasurement[] {
  if (characterHeight <= 0) {
    throw new RangeError("characterHeight must be positive");
  }
  const normActual = normalizeJointMap(actualJoints);
  const out: JointErrorMeasurement[] = [];
  for (const [rawJointId, marked] of Object.entries(markedJoints)) {
    const jointId = normalizeJointId(rawJointId);
    const actual = normActual[jointId];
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
      withinLimit: Number.isFinite(errorShare) && errorShare <= limit,
    });
  }
  return out;
}

/**
 * Evaluate `rigbuild`'s already-computed in-place shift error (`diff < 5.0` passes;
 * `5.0` fails; 0 sampled core pixels is `"can't be measured"` — Review-4 point 7).
 */
export function evaluateInPlaceDiff(
  shiftError: number,
  sampledCorePixels: number,
  limit = IN_PLACE_DIFF_LIMIT,
): {
  diff: number | null;
  passed: boolean;
  cantBeMeasured?: boolean;
  reason?: string;
} {
  if (sampledCorePixels <= 0 || !Number.isFinite(shiftError)) {
    return {
      diff: null,
      passed: false,
      cantBeMeasured: true,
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

const INF_DIST_SQ = 1e12;

function dt1dSquared(
  f: Float64Array,
  n: number,
  out: Float64Array,
  v: Int32Array,
  z: Float64Array,
): void {
  let k = -1;
  for (let q = 0; q < n; q++) {
    const fq = f[q]!;
    if (fq >= INF_DIST_SQ) continue;
    if (k < 0) {
      k = 0;
      v[0] = q;
      z[0] = Number.NEGATIVE_INFINITY;
      z[1] = Number.POSITIVE_INFINITY;
      continue;
    }
    let s = 0;
    while (k >= 0) {
      const vk = v[k]!;
      s = (fq + q * q - (f[vk]! + vk * vk)) / (2 * q - 2 * vk);
      if (s <= z[k]!) {
        k--;
      } else {
        break;
      }
    }
    k++;
    v[k] = q;
    z[k] = k === 0 ? Number.NEGATIVE_INFINITY : s;
    z[k + 1] = Number.POSITIVE_INFINITY;
  }
  if (k < 0) {
    out.fill(INF_DIST_SQ, 0, n);
    return;
  }
  let idx = 0;
  for (let q = 0; q < n; q++) {
    while (z[idx + 1]! < q) idx++;
    const vk = v[idx]!;
    const dq = q - vk;
    out[q] = dq * dq + f[vk]!;
  }
}

/**
 * Exact 2D squared Euclidean distance from every pixel to the nearest pixel where `zeroMask[i] !== 0`.
 */
export function exactEuclideanDistanceSquared(
  zeroMask: Uint8Array,
  size: number,
): Float64Array {
  const n = size * size;
  const tmp = new Float64Array(n);
  const out = new Float64Array(n);
  const f = new Float64Array(size);
  const d = new Float64Array(size);
  const v = new Int32Array(size);
  const z = new Float64Array(size + 1);

  for (let y = 0; y < size; y++) {
    const rowOff = y * size;
    for (let x = 0; x < size; x++) {
      f[x] = zeroMask[rowOff + x] ? 0 : INF_DIST_SQ;
    }
    dt1dSquared(f, size, d, v, z);
    for (let x = 0; x < size; x++) tmp[rowOff + x] = d[x]!;
  }
  for (let x = 0; x < size; x++) {
    for (let y = 0; y < size; y++) f[y] = tmp[y * size + x]!;
    dt1dSquared(f, size, d, v, z);
    for (let y = 0; y < size; y++) out[y * size + x] = d[y]!;
  }
  return out;
}

/**
 * Point 13 + Review-4 point 6: Measure any stump of an arm, wing, or front leg that stayed
 * in the front `body` picture after the cut (not `body-back`):
 * - Solid pixels (`alpha > 128`) in `bodyRgba` inside the marked limb whose EXACT Euclidean
 *   distance from `markedBodyMask` is strictly `> bandPx` (12 px, i.e. `distSq > bandPx * bandPx`).
 * - ALL qualifying pixels of the limb are counted together (split pieces sum together).
 * - `>= 50` solid pixels is a fault (`passed: false`).
 */
export function measureBodyStumps(params: {
  bodyRgba: Uint8Array | undefined;
  markedBodyMask: Uint8Array | undefined;
  markedLimbMasks: Readonly<Record<string, Uint8Array | undefined>>;
  size: number;
  kind?: CharacterKind;
  bandPx?: number;
  maxAllowedStumpPixels?: number;
}): BodyStumpResult {
  const kind = params.kind ?? "upright";
  const bandPx = params.bandPx ?? SEAM_BAND_PX;
  const bandSq = bandPx * bandPx;
  const maxAllowed =
    params.maxAllowedStumpPixels ?? MIN_VALID_PART_SOLID_PIXELS;
  const [leftLimb, rightLimb] = LIMB_PAIR_BY_KIND[kind];
  const limbIds = [leftLimb, rightLimb] as const;

  if (!params.bodyRgba || !params.markedBodyMask) {
    return {
      passed: true,
      worstLimbId: null,
      area: 0,
      maxReachPx: 0,
      place: null,
      perLimb: limbIds.map((limbId) => ({
        limbId,
        area: 0,
        maxReachPx: 0,
        place: null,
        passed: true,
      })),
    };
  }

  const n = params.size * params.size;
  const distSq = exactEuclideanDistanceSquared(
    params.markedBodyMask,
    params.size,
  );

  const perLimb: LimbStumpMeasurement[] = [];
  for (const limbId of limbIds) {
    const limbMask = params.markedLimbMasks[limbId];
    if (!limbMask) {
      perLimb.push({
        limbId,
        area: 0,
        maxReachPx: 0,
        place: null,
        passed: true,
      });
      continue;
    }

    let area = 0;
    let maxDistSq = 0;
    let minX = params.size;
    let minY = params.size;
    let maxX = 0;
    let maxY = 0;
    let sx = 0;
    let sy = 0;

    for (let i = 0; i < n; i++) {
      if (!limbMask[i] || (params.bodyRgba[i * 4 + 3] ?? 0) <= 128) continue;
      const d2 = distSq[i] ?? 0;
      if (d2 <= bandSq) continue;
      area++;
      const x = i % params.size;
      const y = (i / params.size) | 0;
      sx += x;
      sy += y;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (d2 > maxDistSq) maxDistSq = d2;
    }

    if (area === 0) {
      perLimb.push({
        limbId,
        area: 0,
        maxReachPx: 0,
        place: null,
        passed: true,
      });
      continue;
    }

    const maxReachPx = Math.sqrt(maxDistSq);
    const place: RegionPlace = {
      cx: Math.round(sx / area),
      cy: Math.round(sy / area),
      minX,
      minY,
      maxX,
      maxY,
      pixels: area,
    };
    const passed = area < maxAllowed;
    perLimb.push({
      limbId,
      area,
      maxReachPx,
      place,
      passed,
      ...(!passed
        ? {
            reason: `${limbId} stump on body: ${String(area)} solid px (>= ${String(maxAllowed)}), reach ${maxReachPx.toFixed(1)} px at (${String(place.cx)}, ${String(place.cy)})`,
          }
        : {}),
    });
  }

  let worst: LimbStumpMeasurement | null = null;
  for (const m of perLimb) {
    if (
      worst === null ||
      m.area > worst.area ||
      (m.area === worst.area && m.maxReachPx > worst.maxReachPx)
    ) {
      worst = m;
    }
  }
  const failedLimbs = perLimb.filter((m) => !m.passed);
  const passed = failedLimbs.length === 0;
  return {
    passed,
    worstLimbId: worst && worst.area > 0 ? worst.limbId : null,
    area: worst?.area ?? 0,
    maxReachPx: worst?.maxReachPx ?? 0,
    place: worst?.place ?? null,
    perLimb,
    ...(!passed
      ? {
          reason: failedLimbs
            .map((m) => m.reason ?? `${m.limbId} stump ${String(m.area)} px`)
            .join("; "),
        }
      : {}),
  };
}

/**
 * Deterministic checksum of the cut parts picture for a cutting method (Review-4 point 1).
 * Swapping any two parts or changing any part pixel changes the SHA-256.
 */
export function computePartsLookChecksum(
  parts: Readonly<Record<string, Uint8Array>>,
  size: number,
): string {
  const h = createHash("sha256");
  h.update(`parts-look-v1:${String(size)}x${String(size)}\n`);
  const keys = Object.keys(parts)
    .filter((k) => k !== "body-back")
    .sort();
  for (const k of keys) {
    const buf = parts[k];
    if (!buf) continue;
    h.update(`part:${k}:${String(buf.byteLength)}\n`);
    h.update(buf);
  }
  return h.digest("hex");
}

export type CutPictureJudgeInput = {
  size: number;
  kind?: CharacterKind;
  carryingArm?: string;
  originalRgba?: Uint8Array;
  producedParts: Readonly<Record<string, Uint8Array>>;
  /** Optional explicit front `body` RGBA for body-stump (defaults to `producedParts["body"]`). */
  frontBodyRgba?: Uint8Array;
  /** Optional explicit composited draw-order layers (defaults to canonical draw order). */
  orderedLayers?: readonly Uint8Array[];
  /** Optional explicit failure reason from rig construction (e.g. `empty-head`, `missing-arms`). */
  cutFailureReason?: string;
  /** Optional required parts marked unclear/missing by a part finder. */
  unclearRequiredParts?: readonly string[];
  markedMasks: Readonly<Record<string, Uint8Array>>;
  markedJoints?: JointMap;
  actualJoints?: JointMap;
  characterHeight?: number;
  corrections: { ok: true; count: number } | { ok: false; reason: string };
  /**
   * Look verdict evidence for THIS way's parts picture.
   * When a picture already fails by a number, no look is needed (`status: "not needed"`).
   */
  visualLook?:
    { ok: true; verdict: VisualLookVerdict } | { ok: false; reason: string };
  /** Override expected look checksum (defaults to `computePartsLookChecksum(producedParts, size)`). */
  expectedLookSha256?: string;
  /** Optional raw visual verdict object (for unit-test convenience via `evaluateWholePicture`). */
  rawVisualVerdict?: unknown;
  gapInput?: Parameters<typeof checkSoftJointGaps>[0];
  inPlaceInput?: { shiftError: number; sampledCorePixels: number };
  intentionalOverlap?: IntentionalOverlapMasks;
  seamBandPx?: number;
  wrongPartThreshold?: number;
};

/**
 * ONE unified verdict function for ANY cut picture (trial, Slice 9 names, Slice 9 points).
 * Knows nothing about which method produced the parts; applies the exact same rows, limits,
 * corrections rule (0 to pass; malformed -> not measured), and visual look rule (tied to the
 * checksum of the picture made from its parts; "not needed" when a picture already fails by a number).
 */
export function judgeCutPicture(
  params: CutPictureJudgeInput,
): WholePictureEvaluation {
  const kind = params.kind ?? "upright";
  const requiredPartIds = REQUIRED_PARTS_BY_KIND[kind];
  const [leftName, rightName] = LIMB_PAIR_BY_KIND[kind];
  const seamBandPx = params.seamBandPx ?? SEAM_BAND_PX;
  const wrongPartThreshold =
    params.wrongPartThreshold ?? WRONG_PART_LOOK_THRESHOLD;

  const producedParts = mapPartsByKind(params.producedParts, kind);
  const expectedPartsSha256 =
    params.expectedLookSha256 ??
    computePartsLookChecksum(producedParts, params.size);

  const orderedLayers: readonly Uint8Array[] =
    params.orderedLayers ??
    (["body-back", "body", leftName, rightName, "head", "tail"] as const)
      .map((id) => producedParts[id])
      .filter((b): b is Uint8Array => b !== undefined);

  const composited = compositePartsOver(
    orderedLayers,
    params.size * params.size,
  );

  const restDifference: RestDifferenceResult = params.originalRgba
    ? measureRestDifference(params.originalRgba, composited)
    : {
        visiblePixels: 0,
        differingPixels: 0,
        share: 1,
        passed: false,
        reason: "original picture unavailable",
      };

  const unclaimed: UnclaimedPixelsResult = params.originalRgba
    ? measureUnclaimedShare(params.originalRgba, producedParts)
    : {
        visiblePixels: 0,
        unclaimedPixels: 0,
        share: 1,
        passed: false,
        reason: "original picture unavailable",
      };

  const partsMissed = measurePartsMissed(requiredPartIds, producedParts);
  const unclearParts = params.unclearRequiredParts ?? [];
  const partsMissedPassed =
    !params.cutFailureReason &&
    partsMissed.length === 0 &&
    unclearParts.length === 0;

  const markedWithProp = mergePropIntoCarryingArm(
    params.markedMasks,
    params.carryingArm,
    kind,
  );
  const tailMask = markedWithProp["tail"];
  const requiredMarkedMasks: Record<string, Uint8Array> = {};
  for (const [id, m] of Object.entries(markedWithProp)) {
    if (id === "tail") continue;
    requiredMarkedMasks[id] = m;
  }

  const markedLeft = requiredMarkedMasks[leftName];
  const markedRight = requiredMarkedMasks[rightName];
  const leftRightSwapped =
    markedLeft && markedRight
      ? measureLeftRightSwapped(
          markedLeft,
          markedRight,
          producedParts[leftName],
          producedParts[rightName],
        )
      : false;
  const swappedMeasurable = Boolean(
    markedLeft &&
    markedRight &&
    producedParts[leftName] &&
    producedParts[rightName],
  );

  const wrongPartShares = measureWrongPartShare(
    requiredMarkedMasks,
    producedParts,
    params.size,
    seamBandPx,
    wrongPartThreshold,
    params.intentionalOverlap,
    kind,
  );
  const seamErrors = wrongPartShares.filter(
    (w) => w.seamOverlapDepthPx > seamBandPx,
  );
  const noEligibleParts = wrongPartShares.filter((w) => w.noEligiblePixels);
  const wrongPartCantBeMeasured =
    seamErrors.length === 0 && noEligibleParts.length > 0;
  const wrongPartPassed =
    wrongPartShares.length > 0 &&
    seamErrors.length === 0 &&
    !wrongPartCantBeMeasured;
  const wrongPartFlags = wrongPartShares
    .filter((w) => w.noEligiblePixels || w.flaggedForLook)
    .map((w) => `${w.partId}: ${w.reason ?? "inspect"}`);

  const bodyStump = measureBodyStumps({
    bodyRgba: params.frontBodyRgba ?? producedParts["body"],
    markedBodyMask: requiredMarkedMasks["body"],
    markedLimbMasks: {
      [leftName]: requiredMarkedMasks[leftName],
      [rightName]: requiredMarkedMasks[rightName],
    },
    size: params.size,
    kind,
    bandPx: seamBandPx,
  });

  const tailWrongPart = tailMask
    ? (measureWrongPartShare(
        { ...requiredMarkedMasks, tail: tailMask },
        producedParts,
        params.size,
        seamBandPx,
        wrongPartThreshold,
        params.intentionalOverlap,
        kind,
      ).find((w) => w.partId === "tail") ?? null)
    : null;

  const gaps = params.gapInput
    ? checkSoftJointGaps({
        ...params.gapInput,
        kind: params.gapInput.kind ?? kind,
        requireAllMovableBones: params.gapInput.requireAllMovableBones ?? true,
      })
    : null;

  const inPlace = params.inPlaceInput
    ? evaluateInPlaceDiff(
        params.inPlaceInput.shiftError,
        params.inPlaceInput.sampledCorePixels,
      )
    : null;

  const hasJointEval =
    params.markedJoints !== undefined &&
    params.actualJoints !== undefined &&
    params.characterHeight !== undefined &&
    params.characterHeight > 0;
  const jointErrors = hasJointEval
    ? measureJointErrors(
        params.markedJoints!,
        params.actualJoints!,
        params.characterHeight!,
        REFIT_JOINT_LIMIT,
      )
    : [];
  const decisionJointErrors = jointErrors.filter((j) =>
    isDecisionJoint(j.jointId, kind),
  );
  const jointsMeasurable =
    decisionJointErrors.length > 0 &&
    decisionJointErrors.every((j) => !j.missing);

  const missedReasonParts: string[] = [];
  if (params.cutFailureReason) missedReasonParts.push(params.cutFailureReason);
  if (partsMissed.length > 0) {
    missedReasonParts.push(`missed: ${partsMissed.join(", ")}`);
  }
  if (unclearParts.length > 0) {
    missedReasonParts.push(
      `unclear treated as missed: ${unclearParts.join(", ")}`,
    );
  }

  const correctionsStatus: CutRowStatus = !params.corrections.ok
    ? "not measured"
    : params.corrections.count === 0
      ? "pass"
      : "fail";

  const rows: TableRowResult[] = [
    {
      id: "rest-difference",
      label: "The parts, put together, look like the picture",
      value: restDifference.share,
      limit: "< 2%",
      status: restDifference.passed ? "pass" : "fail",
      passed: restDifference.passed,
      ...(restDifference.reason ? { reason: restDifference.reason } : {}),
    },
    {
      id: "unclaimed-pixels",
      label: "Every pixel belongs to a part",
      value: unclaimed.share,
      limit: "< 2%",
      status: unclaimed.passed ? "pass" : "fail",
      passed: unclaimed.passed,
      ...(unclaimed.reason ? { reason: unclaimed.reason } : {}),
    },
    {
      id: "parts-missed",
      label: "Parts missed",
      value: partsMissed.length + unclearParts.length,
      limit: "0",
      status: partsMissedPassed ? "pass" : "fail",
      passed: partsMissedPassed,
      ...(missedReasonParts.length > 0
        ? { reason: missedReasonParts.join("; ") }
        : {}),
    },
    {
      id: "left-right-swapped",
      label: "Left and right swapped",
      value: swappedMeasurable ? leftRightSwapped : null,
      limit: "false",
      status: swappedMeasurable && !leftRightSwapped ? "pass" : "fail",
      passed: swappedMeasurable && !leftRightSwapped,
      ...(!swappedMeasurable
        ? { reason: `${leftName} or ${rightName} missing for swap check` }
        : leftRightSwapped
          ? { reason: "left and right limbs are swapped" }
          : {}),
    },
    {
      id: "wrong-part-share",
      label: "Pixels on the wrong part (3% triggers look)",
      value: wrongPartCantBeMeasured
        ? null
        : wrongPartShares.reduce((m, w) => Math.max(m, w.share), 0),
      limit: "inspect > 3%",
      status: wrongPartCantBeMeasured
        ? "can't be measured"
        : wrongPartPassed
          ? "pass"
          : "fail",
      passed: wrongPartPassed,
      ...(wrongPartCantBeMeasured ? { cantBeMeasured: true } : {}),
      ...(wrongPartCantBeMeasured
        ? {
            reason: `can't be measured: ${noEligibleParts.map((w) => `${w.partId}: ${w.reason ?? "no eligible pixels"}`).join("; ")}`,
          }
        : wrongPartFlags.length > 0
          ? { reason: wrongPartFlags.join("; ") }
          : !wrongPartPassed
            ? { reason: "no marked parts" }
            : {}),
    },
    {
      id: "body-stump",
      label: "Arm/wing/front-leg stump on body",
      value: bodyStump.area,
      limit: "< 50 solid px",
      status: bodyStump.passed ? "pass" : "fail",
      passed: bodyStump.passed,
      ...(bodyStump.reason ? { reason: bodyStump.reason } : {}),
    },
    {
      id: "gaps",
      label: "Gaps when turned (5 deg steps, soft-joint)",
      value: gaps ? gaps.maxNewGapPixels : null,
      limit: "<= 4 px",
      status: gaps?.passed ? "pass" : "fail",
      passed: Boolean(gaps?.passed),
      ...(gaps?.reason
        ? { reason: gaps.reason }
        : !gaps
          ? {
              reason: params.cutFailureReason
                ? `rig build failed: ${params.cutFailureReason}`
                : "gap check not run",
            }
          : !gaps.passed
            ? {
                reason: `new gap ${gaps.maxNewGapPixels} px (width ${gaps.maxNewGapWidthPx} px) > 4 px at ${gaps.worstStep?.boneId ?? "?"} ${gaps.worstStep?.angleDeg ?? "?"}°`,
              }
            : {}),
    },
  ];

  if (inPlace !== null) {
    const inPlaceStatus: CutRowStatus = inPlace.cantBeMeasured
      ? "can't be measured"
      : inPlace.passed
        ? "pass"
        : "fail";
    rows.push({
      id: "in-place",
      label: "No-head edit stayed in place",
      value: inPlace.diff,
      limit: "< 5.0",
      status: inPlaceStatus,
      passed: inPlace.passed,
      ...(inPlace.cantBeMeasured ? { cantBeMeasured: true } : {}),
      ...(inPlace.reason ? { reason: inPlace.reason } : {}),
    });
  }

  if (hasJointEval) {
    rows.push({
      id: "joint-errors",
      label: "Joint distance from hand marks (recorded)",
      value: decisionJointErrors.reduce(
        (m, j) =>
          Number.isFinite(j.errorShare) ? Math.max(m, j.errorShare) : Infinity,
        0,
      ),
      limit: "recorded",
      status: jointsMeasurable ? "pass" : "fail",
      passed: jointsMeasurable,
      ...(!jointsMeasurable
        ? {
            reason:
              decisionJointErrors
                .filter((j) => j.missing)
                .map((j) => j.reason ?? j.jointId)
                .join("; ") || "no decision joints",
          }
        : {}),
    });
  }

  rows.push({
    id: "corrections",
    label: "Hand corrections needed",
    value: params.corrections.ok ? params.corrections.count : null,
    limit: "0",
    status: correctionsStatus,
    passed: correctionsStatus === "pass",
    ...(!params.corrections.ok
      ? { reason: params.corrections.reason }
      : params.corrections.count > 0
        ? {
            reason: `${String(params.corrections.count)} hand corrections needed (limit: 0)`,
          }
        : {}),
  });

  // Review-4 point 1: A picture that already fails by a number (or can't be measured) needs no look ("not needed").
  const failedOrCantBeMeasuredByNumber = rows.some(
    (r) => r.status === "fail" || r.status === "can't be measured",
  );

  let resolvedVisualVerdict: VisualLookVerdict | null = null;
  let lookRow: TableRowResult;

  if (failedOrCantBeMeasuredByNumber) {
    lookRow = {
      id: "parts-look",
      label: "Are the parts right? (visual look)",
      value: "not needed",
      limit: "visual pass",
      status: "not needed",
      passed: false,
      reason: "not needed (picture already failed a measured check)",
    };
  } else if (params.visualLook !== undefined) {
    if (!params.visualLook.ok) {
      lookRow = {
        id: "parts-look",
        label: "Are the parts right? (visual look)",
        value: "not looked at yet",
        limit: "visual pass",
        status: "not measured",
        passed: false,
        reason: params.visualLook.reason,
      };
    } else if (params.visualLook.verdict.imageSha256 !== expectedPartsSha256) {
      lookRow = {
        id: "parts-look",
        label: "Are the parts right? (visual look)",
        value: "not looked at yet",
        limit: "visual pass",
        status: "not measured",
        passed: false,
        reason: `visual look checksum mismatch: got ${params.visualLook.verdict.imageSha256}, expected parts picture checksum ${expectedPartsSha256}`,
      };
    } else {
      resolvedVisualVerdict = params.visualLook.verdict;
      const ok = resolvedVisualVerdict.passed;
      lookRow = {
        id: "parts-look",
        label: "Are the parts right? (visual look)",
        value: ok,
        limit: "visual pass",
        status: ok ? "pass" : "fail",
        passed: ok,
        ...(!ok ? { reason: resolvedVisualVerdict.sentence } : {}),
      };
    }
  } else {
    // Raw visual verdict convenience path (used by evaluateWholePicture unit tests)
    const parsedVerdict =
      params.rawVisualVerdict !== undefined
        ? VisualLookVerdictSchema.safeParse(params.rawVisualVerdict)
        : null;
    const validatedVerdict = parsedVerdict?.success ? parsedVerdict.data : null;
    const hashMatches =
      validatedVerdict !== null &&
      validatedVerdict.imageSha256 === expectedPartsSha256;
    if (params.rawVisualVerdict === undefined) {
      lookRow = {
        id: "parts-look",
        label: "Are the parts right? (visual look)",
        value: "not looked at yet",
        limit: "visual pass",
        status: "not measured",
        passed: false,
        reason: "not looked at yet",
      };
    } else if (!parsedVerdict?.success) {
      lookRow = {
        id: "parts-look",
        label: "Are the parts right? (visual look)",
        value: "not looked at yet",
        limit: "visual pass",
        status: "not measured",
        passed: false,
        reason: `invalid visual verdict: ${parsedVerdict?.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") ?? "schema error"}`,
      };
    } else if (!hashMatches) {
      lookRow = {
        id: "parts-look",
        label: "Are the parts right? (visual look)",
        value: "not looked at yet",
        limit: "visual pass",
        status: "not measured",
        passed: false,
        reason: "visual verdict imageSha256 mismatch",
      };
    } else {
      resolvedVisualVerdict = validatedVerdict;
      const ok = validatedVerdict.passed;
      lookRow = {
        id: "parts-look",
        label: "Are the parts right? (visual look)",
        value: ok,
        limit: "visual pass",
        status: ok ? "pass" : "fail",
        passed: ok,
        ...(!ok ? { reason: validatedVerdict.sentence } : {}),
      };
    }
  }

  // Place `parts-look` right after `body-stump` to preserve canonical table order.
  const stumpIdx = rows.findIndex((r) => r.id === "body-stump");
  rows.splice(stumpIdx + 1, 0, lookRow);

  const hasNotMeasured = rows.some((r) => r.status === "not measured");
  const hasFail = rows.some((r) => r.status === "fail");
  const hasCantBeMeasured = rows.some((r) => r.status === "can't be measured");
  const status: WholePictureEvaluation["status"] = hasNotMeasured
    ? "not measured"
    : hasFail
      ? "fail"
      : hasCantBeMeasured
        ? "can't be measured"
        : "pass";

  return {
    status,
    overallPassed: status === "pass",
    expectedPartsSha256,
    rows,
    restDifference,
    unclaimed,
    partsMissed,
    leftRightSwapped,
    wrongPartShares,
    bodyStump,
    tailWrongPart,
    gaps,
    inPlace,
    jointErrors,
    correctionCount: params.corrections.ok ? params.corrections.count : null,
    visualVerdict: resolvedVisualVerdict,
  };
}

/**
 * Evaluate a `RigBuildResult` through the single unified `judgeCutPicture` function.
 */
export function evaluateWholePicture(params: {
  rigBuild: RigBuildResult;
  kind?: CharacterKind;
  carryingArm?: string;
  markedMasks: Readonly<Record<string, Uint8Array>>;
  markedJoints: JointMap;
  actualJoints: JointMap;
  correctionCount: number;
  size: number;
  characterHeight?: number;
  imageSha256?: string;
  visualVerdict?: unknown;
  originalRgba?: Uint8Array;
  gapInput?: Parameters<typeof checkSoftJointGaps>[0];
  intentionalOverlap?: IntentionalOverlapMasks;
  seamBandPx?: number;
  wrongPartThreshold?: number;
}): WholePictureEvaluation {
  const kind = params.kind ?? "upright";
  const { rigBuild } = params;
  const rawProducedParts: Record<string, Uint8Array> = rigBuild.ok
    ? rigBuild.outputs.retainedParts
    : rigBuild.parts;
  const frontBodyRgba = rigBuild.ok
    ? rigBuild.outputs.parts["body"]
    : rigBuild.parts["body"];
  const orderedLayers: Uint8Array[] = rigBuild.ok
    ? rigBuild.outputs.rig.parts
        .map((p) => rigBuild.outputs.retainedParts[p.id])
        .filter((b): b is Buffer => b !== undefined)
    : Object.values(rawProducedParts);

  const gapNotchRadii: Record<string, number> = {
    ...(params.gapInput?.notchRadii ?? {}),
  };
  if (rigBuild.ok && params.gapInput) {
    for (const limb of rigBuild.outputs.stats.limbs) {
      gapNotchRadii[limb.id] ??= limb.cap;
      gapNotchRadii[normalizePartId(limb.id, kind)] ??= limb.cap;
    }
  }

  const top = rigBuild.ok ? rigBuild.outputs.stats.top : rigBuild.top;
  const bottom = rigBuild.ok ? rigBuild.outputs.stats.bottom : rigBuild.bottom;
  const characterHeight =
    params.characterHeight ?? Math.max(1, bottom - top + 1);
  const shiftError = rigBuild.ok
    ? rigBuild.outputs.stats.shift.e
    : rigBuild.inPlaceShift.e;
  const sampledCorePixels = rigBuild.ok
    ? rigBuild.outputs.stats.shift.sampledPixels
    : rigBuild.inPlaceShift.sampledPixels;
  const intentionalOverlap =
    params.intentionalOverlap ??
    (rigBuild.ok
      ? rigBuild.outputs.intentionalOverlap
      : rigBuild.intentionalOverlap);
  const originalRgba =
    params.originalRgba ??
    (rigBuild.ok ? rigBuild.outputs.original : rigBuild.original);

  return judgeCutPicture({
    size: params.size,
    kind,
    ...(params.carryingArm ? { carryingArm: params.carryingArm } : {}),
    ...(originalRgba ? { originalRgba } : {}),
    producedParts: rawProducedParts,
    ...(frontBodyRgba ? { frontBodyRgba } : {}),
    orderedLayers,
    ...(!rigBuild.ok ? { cutFailureReason: rigBuild.reason } : {}),
    markedMasks: params.markedMasks,
    markedJoints: params.markedJoints,
    actualJoints: params.actualJoints,
    characterHeight,
    corrections: { ok: true, count: params.correctionCount },
    ...(params.imageSha256 ? { expectedLookSha256: params.imageSha256 } : {}),
    ...(params.visualVerdict !== undefined
      ? { rawVisualVerdict: params.visualVerdict }
      : {}),
    ...(params.gapInput
      ? { gapInput: { ...params.gapInput, notchRadii: gapNotchRadii } }
      : {}),
    inPlaceInput: { shiftError, sampledCorePixels },
    ...(intentionalOverlap ? { intentionalOverlap } : {}),
    ...(params.seamBandPx !== undefined
      ? { seamBandPx: params.seamBandPx }
      : {}),
    ...(params.wrongPartThreshold !== undefined
      ? { wrongPartThreshold: params.wrongPartThreshold }
      : {}),
  });
}
