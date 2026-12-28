import { chamferDistance } from "./rigbuild.js";

export type Point2D = readonly [number, number];

export type JointMap = Readonly<Record<string, Point2D>>;

export type WrongPartMeasurement = {
  partId: string;
  eligiblePixels: number;
  wrongPixels: number;
  share: number;
  flaggedForLook: boolean;
};

export type JointErrorMeasurement = {
  jointId: string;
  marked: Point2D;
  actual: Point2D;
  distancePx: number;
  errorShare: number;
  withinLimit: boolean;
};

export type PlanTableEvaluation = {
  partsMissed: string[];
  leftRightSwapped: boolean;
  wrongPartShares: WrongPartMeasurement[];
  maxWrongPartShare: number;
  correctionCount: number;
  jointErrors: JointErrorMeasurement[];
  maxJointErrorShare: number;
  meanJointErrorShare: number;
};

export const WRONG_PART_LOOK_THRESHOLD = 0.03;
export const SEAM_BAND_PX = 12;
export const MIN_VALID_PART_SOLID_PIXELS = 50;
export const IN_PLACE_DIFF_LIMIT = 5.0;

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
 * Count solid pixels (alpha > 128) in an RGBA buffer.
 */
export function countSolidPixels(rgba: Uint8Array): number {
  let count = 0;
  for (let i = 3; i < rgba.length; i += 4) {
    if ((rgba[i] ?? 0) > 128) count++;
  }
  return count;
}

/**
 * E129: a body-back part with fewer than 50 solid pixels is empty and omitted.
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
    if (mask[i] && (rgba[i * 4 + 3] ?? 0) > 128) count++;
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
 * Measure the share of each marked part's pixels (outside a `seamBandPx` band along
 * the marked seam) that the method gave to another part instead of that part.
 * Parts above `flagThreshold` (default 3%) are flagged for a full-size look.
 */
export function measureWrongPartShare(
  markedMasks: Readonly<Record<string, Uint8Array>>,
  producedParts: Readonly<Record<string, Uint8Array>>,
  size: number,
  seamBandPx = SEAM_BAND_PX,
  flagThreshold = WRONG_PART_LOOK_THRESHOLD,
): WrongPartMeasurement[] {
  const partIds = Object.keys(markedMasks);
  const results: WrongPartMeasurement[] = [];

  for (const partId of partIds) {
    const mask = markedMasks[partId];
    if (!mask) continue;
    const dist = chamferDistance(mask, size);
    const ownRgba = producedParts[partId];
    const otherRgbas = partIds
      .filter((otherId) => otherId !== partId)
      .map((otherId) => producedParts[otherId])
      .filter((buf): buf is Uint8Array => buf !== undefined);

    let eligiblePixels = 0;
    let wrongPixels = 0;

    for (let i = 0; i < mask.length; i++) {
      if (!mask[i]) continue;
      if ((dist[i] ?? 0) <= seamBandPx) continue;
      eligiblePixels++;
      const ownSolid = ownRgba ? (ownRgba[i * 4 + 3] ?? 0) > 128 : false;
      if (ownSolid) continue;
      const givenToOther = otherRgbas.some(
        (other) => (other[i * 4 + 3] ?? 0) > 128,
      );
      if (givenToOther) wrongPixels++;
    }

    const share = eligiblePixels === 0 ? 0 : wrongPixels / eligiblePixels;
    results.push({
      partId,
      eligiblePixels,
      wrongPixels,
      share,
      flaggedForLook: share > flagThreshold,
    });
  }

  return results;
}

/**
 * Measure joint distance from hand-marked joints as a share of character height.
 */
export function measureJointErrors(
  markedJoints: JointMap,
  actualJoints: JointMap,
  characterHeight: number,
  limit = 0.05,
): JointErrorMeasurement[] {
  if (characterHeight <= 0) {
    throw new RangeError("characterHeight must be positive");
  }
  const out: JointErrorMeasurement[] = [];
  for (const [jointId, marked] of Object.entries(markedJoints)) {
    const actual = actualJoints[jointId];
    if (!actual) continue;
    const distancePx = Math.hypot(actual[0] - marked[0], actual[1] - marked[1]);
    const errorShare = distancePx / characterHeight;
    out.push({
      jointId,
      marked,
      actual,
      distancePx,
      errorShare,
      withinLimit: errorShare <= limit,
    });
  }
  return out;
}

/**
 * Mean absolute RGB difference between two images on core pixels away from the edge
 * (used for `nohead` and `closed` in-place checks; trial limit is <= 5.0).
 */
export function measureInPlaceDiff(
  baseRgb: Uint8Array,
  otherRgb: Uint8Array,
  coreMask: Uint8Array,
  distToEdge: Float32Array,
  minEdgeDist = 12,
  limit = IN_PLACE_DIFF_LIMIT,
): { diff: number; passes: boolean; sampledPixels: number } {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < coreMask.length; i++) {
    if (!coreMask[i] || (distToEdge[i] ?? 0) <= minEdgeDist) continue;
    sum +=
      Math.abs((baseRgb[i * 3] ?? 0) - (otherRgb[i * 3] ?? 0)) +
      Math.abs((baseRgb[i * 3 + 1] ?? 0) - (otherRgb[i * 3 + 1] ?? 0)) +
      Math.abs((baseRgb[i * 3 + 2] ?? 0) - (otherRgb[i * 3 + 2] ?? 0));
    count++;
  }
  const diff = count === 0 ? 0 : sum / count / 3;
  return { diff, passes: diff <= limit, sampledPixels: count };
}

/**
 * Compute all measurements for the Slice 11 plan table for one character.
 */
export function evaluatePlanTable(params: {
  requiredPartIds: readonly string[];
  markedMasks: Readonly<Record<string, Uint8Array>>;
  producedParts: Readonly<Record<string, Uint8Array>>;
  markedJoints: JointMap;
  actualJoints: JointMap;
  characterHeight: number;
  correctionCount: number;
  size: number;
  seamBandPx?: number;
  wrongPartThreshold?: number;
  jointErrorLimit?: number;
}): PlanTableEvaluation {
  const partsMissed = measurePartsMissed(
    params.requiredPartIds,
    params.producedParts,
  );
  const markedLeft = params.markedMasks["left-arm"];
  const markedRight = params.markedMasks["right-arm"];
  const leftRightSwapped =
    markedLeft && markedRight
      ? measureLeftRightSwapped(
          markedLeft,
          markedRight,
          params.producedParts["left-arm"],
          params.producedParts["right-arm"],
        )
      : false;

  const wrongPartShares = measureWrongPartShare(
    params.markedMasks,
    params.producedParts,
    params.size,
    params.seamBandPx ?? SEAM_BAND_PX,
    params.wrongPartThreshold ?? WRONG_PART_LOOK_THRESHOLD,
  );
  const maxWrongPartShare = wrongPartShares.reduce(
    (m, r) => Math.max(m, r.share),
    0,
  );

  const jointErrors = measureJointErrors(
    params.markedJoints,
    params.actualJoints,
    params.characterHeight,
    params.jointErrorLimit ?? 0.05,
  );
  const maxJointErrorShare = jointErrors.reduce(
    (m, r) => Math.max(m, r.errorShare),
    0,
  );
  const meanJointErrorShare =
    jointErrors.length === 0
      ? 0
      : jointErrors.reduce((s, r) => s + r.errorShare, 0) / jointErrors.length;

  return {
    partsMissed,
    leftRightSwapped,
    wrongPartShares,
    maxWrongPartShare,
    correctionCount: params.correctionCount,
    jointErrors,
    maxJointErrorShare,
    meanJointErrorShare,
  };
}
