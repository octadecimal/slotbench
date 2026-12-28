import { z } from "zod";
import type { CharacterKind } from "./fixed-set.js";
import { checkSoftJointGaps, type GapCheckResult } from "./gaps.js";
import {
  chamferDistance,
  type IntentionalOverlapMasks,
  type RigBuildResult,
} from "./rigbuild.js";

export type Point2D = readonly [number, number];

export type JointMap = Readonly<Record<string, Point2D>>;

export const VISIBLE_ALPHA_THRESHOLD = 24;
export const REST_DIFF_LIMIT = 0.02;
export const UNCLAIMED_LIMIT = 0.02;
export const WRONG_PART_LOOK_THRESHOLD = 0.03;
export const SEAM_BAND_PX = 12;
export const MIN_VALID_PART_SOLID_PIXELS = 50;
export const IN_PLACE_DIFF_LIMIT = 5.0;
export const REFIT_JOINT_LIMIT = 0.05;

export const REQUIRED_PARTS_BY_KIND: Readonly<
  Record<CharacterKind, readonly string[]>
> = {
  upright: ["head", "body", "left-arm", "right-arm"],
  bird: ["head", "body", "left-wing", "right-wing"],
  "four-legs": ["head", "body", "left-front-leg", "right-front-leg"],
};

export const LIMB_PAIR_BY_KIND: Readonly<
  Record<CharacterKind, readonly [string, string]>
> = {
  upright: ["left-arm", "right-arm"],
  bird: ["left-wing", "right-wing"],
  "four-legs": ["left-front-leg", "right-front-leg"],
};

export const VisualLookVerdictSchema = z.object({
  imageSha256: z.string().regex(/^[0-9a-f]{64}$/),
  reviewer: z.string().min(1),
  sentence: z.string().min(3),
  passed: z.boolean(),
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

export type TableRowResult = {
  id:
    | "rest-difference"
    | "unclaimed-pixels"
    | "parts-missed"
    | "left-right-swapped"
    | "wrong-part-share"
    | "parts-look"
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
  tailWrongPart: WrongPartMeasurement | null;
  gaps: GapCheckResult | null;
  inPlace: { diff: number | null; passed: boolean; reason?: string };
  jointErrors: JointErrorMeasurement[];
  correctionCount: number;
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
 * Compute distance from the marked seam for `partId` and check overlap depth:
 * - A gap of up to `SEAM_BAND_PX` (12 px) between two marked outlines still forms a seam.
 * - An overlap of more than 12 px in depth is reported via `seamOverlapDepthPx`.
 */
function analyzePartSeam(
  partId: string,
  markedMasks: Readonly<Record<string, Uint8Array>>,
  size: number,
  seamBandPx = SEAM_BAND_PX,
): { distToSeam: Float32Array; seamOverlapDepthPx: number } {
  const own = markedMasks[partId];
  const n = size * size;
  if (!own) {
    return { distToSeam: new Float32Array(n).fill(1e9), seamOverlapDepthPx: 0 };
  }

  const othersUnion = new Uint8Array(n);
  for (const [otherId, m] of Object.entries(markedMasks)) {
    if (otherId === partId) continue;
    for (let i = 0; i < n; i++) {
      if (m[i]) othersUnion[i] = 1;
    }
  }

  // Distance from every pixel to the union of other marked parts
  const othersInv = Uint8Array.from(othersUnion, (v) => (v ? 0 : 1));
  const distToOthers = chamferDistance(othersInv, size);

  // Measure overlap depth inside `own` where `othersUnion` is also present
  const ownInv = Uint8Array.from(own, (v) => (v ? 0 : 1));
  const distToOwnOut = chamferDistance(ownInv, size);
  let maxOverlapDepth = 0;
  for (let i = 0; i < n; i++) {
    if (own[i] && othersUnion[i]) {
      const d = distToOwnOut[i] ?? 0;
      if (d > maxOverlapDepth) maxOverlapDepth = d;
    }
  }

  // A pixel of `own` is on/near the seam if it is within `seamBandPx` of any other part
  // (covers both 0-px touching seams and gaps up to 12 px between two outlines).
  const seamMask = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (own[i] && (distToOthers[i] ?? 1e9) <= seamBandPx + 1) {
      seamMask[i] = 1;
    }
  }
  const seamInv = Uint8Array.from(seamMask, (v) => (v ? 0 : 1));
  const distFromSeamBand = chamferDistance(seamInv, size);
  // Return distance from the inner edge of the seam (distToOthers already gives
  // exact distance to the nearest other part!).
  void distFromSeamBand;
  return {
    distToSeam: distToOthers,
    seamOverlapDepthPx: maxOverlapDepth,
  };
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
 * Normalize marked masks by merging an optional `prop` into its carrying arm
 * (Decision 14: a prop belongs to the arm that holds it).
 */
export function mergePropIntoCarryingArm(
  markedMasks: Readonly<Record<string, Uint8Array>>,
  carryingArm?: string,
): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  for (const [k, v] of Object.entries(markedMasks)) {
    if (k === "prop") continue;
    out[k] = v;
  }
  const propMask = markedMasks["prop"];
  if (propMask && carryingArm && out[carryingArm]) {
    const arm = out[carryingArm];
    const merged = new Uint8Array(arm.length);
    for (let i = 0; i < arm.length; i++) {
      merged[i] = arm[i] || propMask[i] ? 1 : 0;
    }
    out[carryingArm] = merged;
  } else if (propMask) {
    out["prop"] = propMask;
  }
  return out;
}

/**
 * Map a rig's part IDs (`left-arm`/`right-arm`) to a kind's canonical names
 * (`left-wing`/`right-wing` for bird, `left-front-leg`/`right-front-leg` for four-legs).
 */
export function mapPartsByKind(
  parts: Readonly<Record<string, Uint8Array>>,
  kind: CharacterKind,
): Record<string, Uint8Array> {
  const [leftName, rightName] = LIMB_PAIR_BY_KIND[kind];
  const mapped: Record<string, Uint8Array> = {};
  for (const [id, buf] of Object.entries(parts)) {
    if (id === "left-arm" && leftName !== "left-arm") {
      mapped[leftName] = buf;
    } else if (id === "right-arm" && rightName !== "right-arm") {
      mapped[rightName] = buf;
    } else {
      mapped[id] = buf;
    }
  }
  return mapped;
}

/**
 * Measure the share of each marked part's pixels (outside a `seamBandPx` band along
 * the marked seam) that the method gave to another part, excluding intentional overlap.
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
    if (partId === "body-back") continue;
    const mask = markedMasks[partId];
    if (!mask) continue;

    const { distToSeam, seamOverlapDepthPx } = analyzePartSeam(
      partId,
      markedMasks,
      size,
      seamBandPx,
    );

    if (seamOverlapDepthPx > seamBandPx) {
      results.push({
        partId,
        eligiblePixels: 0,
        wrongPixels: 0,
        intentionalOverlapPixels: 0,
        share: 1,
        noEligiblePixels: true,
        flaggedForLook: true,
        seamOverlapDepthPx,
        reason: `marked outlines overlap by ${seamOverlapDepthPx.toFixed(1)} px (> ${seamBandPx} px); marker must resolve`,
      });
      continue;
    }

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
        seamOverlapDepthPx,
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
      seamOverlapDepthPx,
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
  limit = REFIT_JOINT_LIMIT,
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
      withinLimit: Number.isFinite(errorShare) && errorShare <= limit,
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
 * - Uses retained rig parts and intentional overlap masks from `rigBuild`.
 * - Maps parts by `kind` (upright / bird / four-legs) and merges `prop` into `carryingArm`.
 * - `tail` is optional and never decides `overallPassed`.
 * - 3% wrong-part triggers closer inspection (`flaggedForLook`); `parts-look` requires
 *   an explicit `visualVerdict` matching `imageSha256`.
 * - Joint errors are recorded as numbers without applying the refit's 5% limit to the original cut.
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
  imageSha256?: string;
  visualVerdict?: VisualLookVerdict;
  originalRgba?: Uint8Array;
  gapInput?: Parameters<typeof checkSoftJointGaps>[0];
  intentionalOverlap?: IntentionalOverlapMasks;
  seamBandPx?: number;
  wrongPartThreshold?: number;
}): WholePictureEvaluation {
  const kind = params.kind ?? "upright";
  const requiredPartIds = REQUIRED_PARTS_BY_KIND[kind];
  const [leftName, rightName] = LIMB_PAIR_BY_KIND[kind];
  const { rigBuild } = params;

  const rawProducedParts: Record<string, Uint8Array> = rigBuild.ok
    ? rigBuild.outputs.retainedParts
    : rigBuild.parts;
  const producedParts = mapPartsByKind(rawProducedParts, kind);

  const intentional =
    params.intentionalOverlap ??
    (rigBuild.ok ? rigBuild.outputs.intentionalOverlap : undefined);

  const originalRgba =
    params.originalRgba ??
    (rigBuild.ok ? rigBuild.outputs.original : undefined);

  const orderedPartBufs: Uint8Array[] = rigBuild.ok
    ? rigBuild.outputs.rig.parts
        .map((p) => rigBuild.outputs.retainedParts[p.id])
        .filter((b): b is Buffer => b !== undefined)
    : Object.values(rawProducedParts);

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

  const partsMissed = measurePartsMissed(requiredPartIds, producedParts);
  const partsMissedPassed = rigBuild.ok && partsMissed.length === 0;

  const markedWithProp = mergePropIntoCarryingArm(
    params.markedMasks,
    params.carryingArm,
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
    params.seamBandPx ?? SEAM_BAND_PX,
    params.wrongPartThreshold ?? WRONG_PART_LOOK_THRESHOLD,
    intentional,
  );
  const seamErrors = wrongPartShares.filter(
    (w) => w.seamOverlapDepthPx > (params.seamBandPx ?? SEAM_BAND_PX),
  );
  const wrongPartPassed = wrongPartShares.length > 0 && seamErrors.length === 0;
  const wrongPartFlags = wrongPartShares
    .filter((w) => w.noEligiblePixels || w.flaggedForLook)
    .map((w) => `${w.partId}: ${w.reason ?? "inspect"}`);

  const tailWrongPart = tailMask
    ? (measureWrongPartShare(
        { ...requiredMarkedMasks, tail: tailMask },
        producedParts,
        params.size,
        params.seamBandPx ?? SEAM_BAND_PX,
        params.wrongPartThreshold ?? WRONG_PART_LOOK_THRESHOLD,
        intentional,
      ).find((w) => w.partId === "tail") ?? null)
    : null;

  const gapNotchRadii: Record<string, number> = {
    ...(params.gapInput?.notchRadii ?? {}),
  };
  if (rigBuild.ok && params.gapInput) {
    for (const limb of rigBuild.outputs.stats.limbs) {
      gapNotchRadii[limb.id] ??= limb.cap;
    }
  }
  const gaps = params.gapInput
    ? checkSoftJointGaps({ ...params.gapInput, notchRadii: gapNotchRadii })
    : null;

  const shiftError = rigBuild.ok
    ? rigBuild.outputs.stats.shift.e
    : rigBuild.inPlaceShift.e;
  const sampledCorePixels = rigBuild.ok
    ? rigBuild.outputs.stats.shift.sampledPixels
    : rigBuild.inPlaceShift.sampledPixels;
  const inPlace = evaluateInPlaceDiff(shiftError, sampledCorePixels);

  const top = rigBuild.ok ? rigBuild.outputs.stats.top : rigBuild.top;
  const bottom = rigBuild.ok ? rigBuild.outputs.stats.bottom : rigBuild.bottom;
  const characterHeight = Math.max(1, bottom - top + 1);
  const jointErrors = measureJointErrors(
    params.markedJoints,
    params.actualJoints,
    characterHeight,
    REFIT_JOINT_LIMIT,
  );
  const jointsMeasurable =
    jointErrors.length > 0 && jointErrors.every((j) => !j.missing);

  const visualVerdictValid =
    params.visualVerdict !== undefined &&
    (!params.imageSha256 ||
      params.visualVerdict.imageSha256 === params.imageSha256);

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
        ? { reason: `${leftName} or ${rightName} missing for swap check` }
        : {}),
    },
    {
      id: "wrong-part-share",
      label: "Pixels on the wrong part (3% triggers look)",
      value: Number(
        wrongPartShares.reduce((m, w) => Math.max(m, w.share), 0).toFixed(4),
      ),
      limit: "inspect > 3%",
      passed: wrongPartPassed,
      ...(wrongPartFlags.length > 0
        ? { reason: wrongPartFlags.join("; ") }
        : !wrongPartPassed
          ? { reason: "no marked parts" }
          : {}),
    },
    {
      id: "parts-look",
      label: "Are the parts right? (visual look)",
      value: visualVerdictValid
        ? params.visualVerdict!.passed
        : "not looked at yet",
      limit: "visual pass",
      passed: visualVerdictValid && Boolean(params.visualVerdict?.passed),
      ...(!visualVerdictValid
        ? {
            reason: params.visualVerdict
              ? "visual verdict imageSha256 mismatch"
              : "not looked at yet",
          }
        : !params.visualVerdict?.passed
          ? { reason: params.visualVerdict?.sentence ?? "failed visual look" }
          : {}),
    },
    {
      id: "gaps",
      label: "Gaps when turned (5 deg steps, soft-joint)",
      value: gaps ? gaps.maxNewGapPixels : null,
      limit: "<= 4 px",
      passed: gaps ? gaps.passed : false,
      ...(gaps?.reason
        ? { reason: gaps.reason }
        : !gaps
          ? { reason: "gap check not run" }
          : !gaps.passed
            ? {
                reason: `new gap ${gaps.maxNewGapPixels} px (width ${gaps.maxNewGapWidthPx} px) > 4 px at ${gaps.worstStep?.boneId ?? "?"} ${gaps.worstStep?.angleDeg ?? "?"}°`,
              }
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
      label: "Joint distance from hand marks (recorded)",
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
      limit: "recorded",
      passed: jointsMeasurable,
      ...(!jointsMeasurable
        ? {
            reason:
              jointErrors
                .filter((j) => j.missing)
                .map((j) => j.reason ?? j.jointId)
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
    tailWrongPart,
    gaps,
    inPlace,
    jointErrors,
    correctionCount: params.correctionCount,
    visualVerdict: visualVerdictValid ? (params.visualVerdict ?? null) : null,
  };
}
