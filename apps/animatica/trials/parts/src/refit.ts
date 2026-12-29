import type { Rig } from "@slotbench/motion";
import {
  refitRig,
  type RigBuild,
  type RigPictureInput,
} from "@slotbench/motion/build";
import type { VariantRef } from "@slotbench/scene";
import { TWELVE_CHARACTERS } from "./fixed-set.js";
import {
  checkSoftJointGaps,
  measureContiguousPartWidthAtJoint,
  type GapCheckResult,
  type RgbaPicture,
} from "./gaps.js";
import {
  isDecisionJoint,
  normalizeJointId,
  normalizeJointMap,
  type CharacterKind,
} from "./kinds.js";
import {
  measureJointErrors,
  VISIBLE_ALPHA_THRESHOLD,
  type JointErrorMeasurement,
  type JointMap,
  type Point2D,
} from "./measurements.js";

export type OutlineRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type OutlineSource = {
  width: number;
  height: number;
  data: Uint8Array;
  /** "rgba" checks alpha > 24; "grayscale" checks intensity > 24 (supports 1-ch or 4-ch). */
  format?: "rgba" | "grayscale";
};

export type RefitNumberResult = {
  /** Symmetric difference / union after aligning outline bounding boxes. */
  alignedShare: number;
  /** Symmetric difference / union without aligning outline bounding boxes. */
  unalignedShare: number;
  unionPixelsAligned: number;
  onlyOnePixelsAligned: number;
  unionPixelsUnaligned: number;
  onlyOnePixelsUnaligned: number;
  oldRect: OutlineRect;
  newRect: OutlineRect;
  measurable: boolean;
  reason?: string;
};

export type RefitBadnessInput = {
  jointErrors: readonly JointErrorMeasurement[];
  leftRightSwapped: boolean;
  gapCheck: GapCheckResult;
  kind?: CharacterKind;
  measurable?: boolean;
};

export type RefitPairEvaluation = {
  pairId: string;
  refitNumber: number;
  unalignedRefitNumber: number;
  bad: boolean;
  badReasons: string[];
  measurable: boolean;
};

export type DerivedRefitLimit =
  | {
      status: "limit-found";
      limit: number;
      lowestBadRefit: number;
      highestGoodBelowLimit: number;
      goodBelowLimit: RefitPairEvaluation[];
      badCases: RefitPairEvaluation[];
      goodAboveLimit: RefitPairEvaluation[];
    }
  | {
      status: "no-good-refit-left";
      limit: null;
      lowestBadRefit: number;
      goodCases: RefitPairEvaluation[];
      badCases: RefitPairEvaluation[];
    }
  | {
      status: "all-good";
      limit: number;
      highestGoodObserved: number;
      note: string;
      goodCases: RefitPairEvaluation[];
      badCases: [];
    }
  | {
      status: "incomplete-cohort";
      limit: null;
      missingPairIds: string[];
      duplicatePairIds: string[];
      unmeasurablePairIds: string[];
      presentCount: number;
      expectedCount: number;
    };

export const REFIT_JOINT_BAD_THRESHOLD = 0.05;
export const REQUIRED_REFIT_PAIR_COUNT = 36;

/** All 36 unique expected refit pairs: 12 cutting pairs + 24 changed-artwork pairs. */
export const EXPECTED_REFIT_PAIR_IDS: readonly string[] = Object.freeze(
  TWELVE_CHARACTERS.flatMap((ch) => [
    `${ch.id}:cut-1-vs-cut-2`,
    `${ch.id}:redraw-1`,
    `${ch.id}:redraw-2`,
  ]),
);

/**
 * Extract visible mask (`alpha > 24` or grayscale `intensity > 24`) and tight
 * bounding rectangle, validating buffer length against `width * height`.
 */
export function extractVisibleMaskAndRect(source: OutlineSource): {
  mask: Uint8Array;
  rect: OutlineRect;
  visibleCount: number;
} {
  const { width, height, data } = source;
  const format = source.format ?? "rgba";
  const n = width * height;
  if (width <= 0 || height <= 0) {
    throw new RangeError(
      `Invalid outline dimensions ${String(width)}x${String(height)}`,
    );
  }
  if (format === "rgba" && data.length !== n * 4) {
    throw new RangeError(
      `Expected RGBA buffer of length ${String(n * 4)}, got ${String(data.length)}`,
    );
  }
  if (format === "grayscale" && data.length !== n && data.length !== n * 4) {
    throw new RangeError(
      `Expected grayscale buffer of length ${String(n)} or ${String(n * 4)}, got ${String(data.length)}`,
    );
  }

  const stride = data.length === n ? 1 : 4;
  const mask = new Uint8Array(n);
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let visibleCount = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const val =
        format === "rgba" ? (data[i * 4 + 3] ?? 0) : (data[i * stride] ?? 0);
      if (val > VISIBLE_ALPHA_THRESHOLD) {
        mask[i] = 1;
        visibleCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const rect: OutlineRect =
    visibleCount > 0
      ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 }
      : { x: 0, y: 0, width: 0, height: 0 };

  return { mask, rect, visibleCount };
}

/**
 * Plan's refit number supporting mixed source dimensions (e.g. 768x768 vs 1024x1024)
 * and RGBA or grayscale outline masks.
 */
export function computeRefitNumber(
  oldSource: OutlineSource,
  newSource: OutlineSource,
): RefitNumberResult {
  const oldVis = extractVisibleMaskAndRect(oldSource);
  const newVis = extractVisibleMaskAndRect(newSource);

  if (oldVis.visibleCount === 0 || newVis.visibleCount === 0) {
    return {
      alignedShare: 1,
      unalignedShare: 1,
      unionPixelsAligned: 0,
      onlyOnePixelsAligned: 0,
      unionPixelsUnaligned: 0,
      onlyOnePixelsUnaligned: 0,
      oldRect: oldVis.rect,
      newRect: newVis.rect,
      measurable: false,
      reason:
        oldVis.visibleCount === 0
          ? "old picture has no visible pixels"
          : "new picture has no visible pixels",
    };
  }

  const gw = oldSource.width;
  const gh = oldSource.height;
  const nw = newSource.width;
  const nh = newSource.height;

  let unionUnaligned = 0;
  let onlyOneUnaligned = 0;
  for (let y = 0; y < gh; y++) {
    const sy = Math.min(nh - 1, Math.floor(((y + 0.5) / gh) * nh));
    for (let x = 0; x < gw; x++) {
      const sx = Math.min(nw - 1, Math.floor(((x + 0.5) / gw) * nw));
      const a = oldVis.mask[y * gw + x] ?? 0;
      const b = newVis.mask[sy * nw + sx] ?? 0;
      if (a || b) {
        unionUnaligned++;
        if (a !== b) onlyOneUnaligned++;
      }
    }
  }

  const alignedNewMask = new Uint8Array(gw * gh);
  const ow = oldVis.rect.width;
  const oh = oldVis.rect.height;
  const nrw = newVis.rect.width;
  const nrh = newVis.rect.height;

  for (let dy = 0; dy < oh; dy++) {
    const ny = Math.min(
      nh - 1,
      newVis.rect.y + Math.floor(((dy + 0.5) / oh) * nrh),
    );
    const oy = oldVis.rect.y + dy;
    if (oy < 0 || oy >= gh) continue;
    for (let dx = 0; dx < ow; dx++) {
      const nx = Math.min(
        nw - 1,
        newVis.rect.x + Math.floor(((dx + 0.5) / ow) * nrw),
      );
      const ox = oldVis.rect.x + dx;
      if (ox < 0 || ox >= gw) continue;
      alignedNewMask[oy * gw + ox] = newVis.mask[ny * nw + nx] ?? 0;
    }
  }

  let unionAligned = 0;
  let onlyOneAligned = 0;
  for (let i = 0; i < oldVis.mask.length; i++) {
    const a = oldVis.mask[i] ?? 0;
    const b = alignedNewMask[i] ?? 0;
    if (a || b) {
      unionAligned++;
      if (a !== b) onlyOneAligned++;
    }
  }

  return {
    alignedShare: unionAligned === 0 ? 1 : onlyOneAligned / unionAligned,
    unalignedShare:
      unionUnaligned === 0 ? 1 : onlyOneUnaligned / unionUnaligned,
    unionPixelsAligned: unionAligned,
    onlyOnePixelsAligned: onlyOneAligned,
    unionPixelsUnaligned: unionUnaligned,
    onlyOnePixelsUnaligned: onlyOneUnaligned,
    oldRect: oldVis.rect,
    newRect: newVis.rect,
    measurable: true,
  };
}

export function movePointByOutlineRect(
  pt: { x: number; y: number },
  oldRect: OutlineRect,
  newRect: OutlineRect,
): { x: number; y: number } {
  if (oldRect.width <= 0 || oldRect.height <= 0) {
    throw new RangeError("oldRect must have positive dimensions");
  }
  return {
    x: Math.round(
      newRect.x + ((pt.x - oldRect.x) / oldRect.width) * newRect.width,
    ),
    y: Math.round(
      newRect.y + ((pt.y - oldRect.y) / oldRect.height) * newRect.height,
    ),
  };
}

/**
 * Way 1 of placing new joints on a changed picture:
 * move the old picture's joints with the outline's bounding rectangle.
 */
export function moveJointsByOutlineRect(
  oldJoints: JointMap,
  oldRect: OutlineRect,
  newRect: OutlineRect,
): JointMap {
  const moved: Record<string, Point2D> = {};
  for (const [id, [x, y]] of Object.entries(oldJoints)) {
    const p = movePointByOutlineRect({ x, y }, oldRect, newRect);
    moved[id] = [p.x, p.y];
  }
  return moved;
}

/**
 * Determine whether a refit is bad (Decision 8 & 16):
 * - unmeasurable, empty decision jointErrors, or non-finite/NaN joint error
 * - any decision joint missing or > 5% of character height from its mark (exact 5% is NOT bad;
 *   optional tail-root is measured and shown but never decides)
 * - left and right swapped
 * - a gap/hole > 4 px in the soft-joint turn test
 */
export function evaluateRefitBadness(input: RefitBadnessInput): {
  bad: boolean;
  reasons: string[];
} {
  const kind = input.kind ?? "upright";
  const reasons: string[] = [];
  if (input.measurable === false) {
    reasons.push("refit unmeasurable");
  }
  const decisionJoints = input.jointErrors.filter((je) =>
    isDecisionJoint(je.jointId, kind),
  );
  if (decisionJoints.length === 0) {
    reasons.push("no decision joint errors evaluated");
  }
  for (const je of decisionJoints) {
    if (je.missing) {
      reasons.push(`missing joint ${je.jointId}`);
    } else if (!Number.isFinite(je.errorShare)) {
      reasons.push(`non-finite joint error for ${je.jointId}`);
    } else if (je.errorShare > REFIT_JOINT_BAD_THRESHOLD) {
      reasons.push(
        `joint ${je.jointId} error ${(je.errorShare * 100).toFixed(2)}% > 5%`,
      );
    }
  }
  if (input.leftRightSwapped) {
    reasons.push("left and right swapped");
  }
  if (!input.gapCheck.passed) {
    reasons.push(
      input.gapCheck.reason ??
        `new enclosed hole ${String(input.gapCheck.maxNewGapPixels)} px > 4 px`,
    );
  }
  return { bad: reasons.length > 0, reasons };
}

/**
 * Derive the refit limit strictly from ALL 36 unique expected pairs (Decision 16):
 * - Requires all 36 unique expected pair IDs; duplicates or missing pairs withhold the limit.
 * - If ANY pair is unmeasurable (or has a non-finite refitNumber), withholds the limit and names it.
 * - Otherwise picks the midpoint `(highestGoodBelowLimit + lowestBadRefit) / 2` strictly below
 *   `lowestBadRefit`, or returns `no-good-refit-left` / `all-good`.
 */
export function deriveRefitLimit(
  pairs: readonly RefitPairEvaluation[],
  options?: { expectedPairIds?: readonly string[] },
): DerivedRefitLimit {
  const expectedIds = options?.expectedPairIds ?? EXPECTED_REFIT_PAIR_IDS;
  const uniqueExpected = [...new Set(expectedIds)];

  const seen = new Set<string>();
  const duplicatePairIds: string[] = [];
  const byId = new Map<string, RefitPairEvaluation>();
  for (const p of pairs) {
    if (seen.has(p.pairId)) {
      duplicatePairIds.push(p.pairId);
    } else {
      seen.add(p.pairId);
      byId.set(p.pairId, p);
    }
  }

  const missingPairIds = uniqueExpected.filter((id) => !byId.has(id));
  const unmeasurablePairIds = uniqueExpected.filter((id) => {
    const p = byId.get(id);
    return (
      p !== undefined && (!p.measurable || !Number.isFinite(p.refitNumber))
    );
  });

  if (
    uniqueExpected.length !== REQUIRED_REFIT_PAIR_COUNT ||
    duplicatePairIds.length > 0 ||
    missingPairIds.length > 0 ||
    unmeasurablePairIds.length > 0
  ) {
    return {
      status: "incomplete-cohort",
      limit: null,
      missingPairIds,
      duplicatePairIds: [...new Set(duplicatePairIds)],
      unmeasurablePairIds,
      presentCount: byId.size - unmeasurablePairIds.length,
      expectedCount: REQUIRED_REFIT_PAIR_COUNT,
    };
  }

  const cohortPairs = uniqueExpected.map((id) => byId.get(id)!);
  const badCases = cohortPairs.filter((p) => p.bad);
  const goodCases = cohortPairs.filter((p) => !p.bad);

  if (badCases.length === 0) {
    const highestGoodObserved = goodCases.reduce(
      (m, p) => Math.max(m, p.refitNumber),
      0,
    );
    return {
      status: "all-good",
      limit: highestGoodObserved,
      highestGoodObserved,
      note: "all 36 pairs passed; no bad case was found to test the limit against",
      goodCases,
      badCases: [],
    };
  }

  const lowestBadRefit = badCases.reduce(
    (m, p) => Math.min(m, p.refitNumber),
    Number.POSITIVE_INFINITY,
  );
  const goodBelow = goodCases.filter((p) => p.refitNumber < lowestBadRefit);
  if (goodBelow.length === 0) {
    return {
      status: "no-good-refit-left",
      limit: null,
      lowestBadRefit,
      goodCases,
      badCases,
    };
  }

  const highestGoodBelowLimit = goodBelow.reduce(
    (m, p) => Math.max(m, p.refitNumber),
    0,
  );
  const limit = (highestGoodBelowLimit + lowestBadRefit) / 2;
  const goodAboveLimit = goodCases.filter(
    (p) => p.refitNumber >= lowestBadRefit,
  );

  return {
    status: "limit-found",
    limit,
    lowestBadRefit,
    highestGoodBelowLimit,
    goodBelowLimit: goodBelow,
    badCases,
    goodAboveLimit,
  };
}

export function measureRefitJointWays(params: {
  oldJoints: JointMap;
  oldRect: OutlineRect;
  newRect: OutlineRect;
  modelJoints: JointMap;
  markedChangedJoints: JointMap;
  changedCharacterHeight: number;
}): {
  movedFromOutline: JointErrorMeasurement[];
  fromSlice10Model: JointErrorMeasurement[];
} {
  const moved = moveJointsByOutlineRect(
    params.oldJoints,
    params.oldRect,
    params.newRect,
  );
  return {
    movedFromOutline: measureJointErrors(
      params.markedChangedJoints,
      moved,
      params.changedCharacterHeight,
      REFIT_JOINT_BAD_THRESHOLD,
    ),
    fromSlice10Model: measureJointErrors(
      params.markedChangedJoints,
      params.modelJoints,
      params.changedCharacterHeight,
      REFIT_JOINT_BAD_THRESHOLD,
    ),
  };
}

export function refitCharacterRig(
  previous: Rig,
  input: RigPictureInput & {
    joints: Parameters<typeof refitRig>[1]["joints"];
  },
): RigBuild {
  return refitRig(previous, input);
}

/**
 * Complete refit pair evaluation (Findings 11 & 17):
 * - Normalizes placement and marked joint names via the single kind table.
 * - Requires complete joint placements for every bone in `previousRig` (never silently falls back).
 * - Transforms old bone tips into the new picture's coordinates via `movePointByOutlineRect`.
 * - Supplies a per-joint notch radius for every refitted movable joint by the same width-at-joint rule.
 */
export function evaluateRefitPair(params: {
  pairId: string;
  kind?: CharacterKind;
  previousRig: Rig;
  oldOutline: OutlineSource;
  newOutline: OutlineSource;
  newPicture: RgbaPicture;
  newVariant: VariantRef;
  placedJoints: JointMap;
  placedTips?: JointMap;
  markedChangedJoints: JointMap;
  changedCharacterHeight: number;
  bandScale?: number;
  stepDeg?: number;
  requireAllMovableBones?: boolean;
}): RefitPairEvaluation & {
  refitNumberResult: RefitNumberResult;
  gapCheck: GapCheckResult;
  jointErrors: JointErrorMeasurement[];
  leftRightSwapped: boolean;
} {
  const kind = params.kind ?? "upright";
  const refitNumberResult = computeRefitNumber(
    params.oldOutline,
    params.newOutline,
  );

  const normPlaced = normalizeJointMap(params.placedJoints);
  const normPlacedTips = params.placedTips
    ? normalizeJointMap(params.placedTips)
    : {};
  const normMarked = normalizeJointMap(params.markedChangedJoints);

  const jointErrors = measureJointErrors(
    normMarked,
    normPlaced,
    params.changedCharacterHeight,
    REFIT_JOINT_BAD_THRESHOLD,
  );

  const placedLeft = normPlaced["left-shoulder"];
  const placedRight = normPlaced["right-shoulder"];
  const markedLeft = normMarked["left-shoulder"];
  const markedRight = normMarked["right-shoulder"];
  const leftRightSwapped = Boolean(
    placedLeft &&
    placedRight &&
    markedLeft &&
    markedRight &&
    (placedLeft[0] - placedRight[0]) * (markedLeft[0] - markedRight[0]) < 0,
  );

  // Require complete placements for every bone of previousRig (Decision 17)
  const missingPlacements: string[] = [];
  const jointPlacements: Array<{
    name: string;
    joint: { x: number; y: number };
    tip?: { x: number; y: number };
  }> = [];

  for (const bone of params.previousRig.bones) {
    const canonJoint = normalizeJointId(bone.id);
    const pt =
      normPlaced[canonJoint] ?? normPlaced[normalizeJointId(bone.name)];
    if (!pt) {
      missingPlacements.push(`${bone.id} (${canonJoint})`);
      continue;
    }
    const explicitTip = normPlacedTips[canonJoint];
    let transformedTip: { x: number; y: number } | undefined;
    if (explicitTip) {
      transformedTip = { x: explicitTip[0], y: explicitTip[1] };
    } else if (bone.tip && refitNumberResult.measurable) {
      const moved = movePointByOutlineRect(
        bone.tip,
        refitNumberResult.oldRect,
        refitNumberResult.newRect,
      );
      transformedTip = {
        x: Math.max(0, Math.min(params.newPicture.width - 1, moved.x)),
        y: Math.max(0, Math.min(params.newPicture.height - 1, moved.y)),
      };
    }
    jointPlacements.push({
      name: bone.name,
      joint: { x: pt[0], y: pt[1] },
      ...(transformedTip ? { tip: transformedTip } : {}),
    });
  }

  if (!refitNumberResult.measurable || missingPlacements.length > 0) {
    const emptyGap: GapCheckResult = {
      passed: false,
      maxNewGapPixels: 0,
      maxNewGapWidthPx: 0,
      poseSpacePixels: 0,
      openNotchPixels: 0,
      stepsChecked: 0,
      worstStep: null,
      worstNotchStep: null,
      steps: [],
      reason:
        missingPlacements.length > 0
          ? `incomplete joint placements: missing ${missingPlacements.join(", ")}`
          : (refitNumberResult.reason ?? "refit outlines unmeasurable"),
    };
    const badness = evaluateRefitBadness({
      jointErrors,
      leftRightSwapped,
      gapCheck: emptyGap,
      kind,
      measurable: false,
    });
    return {
      pairId: params.pairId,
      refitNumber: refitNumberResult.alignedShare,
      unalignedRefitNumber: refitNumberResult.unalignedShare,
      bad: true,
      badReasons: [
        ...(missingPlacements.length > 0
          ? [
              `incomplete joint placements: missing ${missingPlacements.join(", ")}`,
            ]
          : []),
        ...badness.reasons,
      ],
      measurable: false,
      refitNumberResult,
      gapCheck: emptyGap,
      jointErrors,
      leftRightSwapped,
    };
  }

  const built = refitRig(params.previousRig, {
    variant: params.newVariant,
    picture: params.newPicture,
    joints: jointPlacements,
  });

  const partPictures: Record<string, RgbaPicture> = {};
  for (const part of built.rig.parts) {
    partPictures[part.id] = params.newPicture;
  }

  // Supply a radius for every refitted joint by the same width-at-joint rule (Decision 11)
  const notchRadii: Record<string, number> = {};
  for (const bone of built.rig.bones) {
    if (!bone.parentId) continue;
    notchRadii[bone.id] = measureContiguousPartWidthAtJoint(
      params.newPicture,
      bone.joint,
      bone.tip,
    );
  }

  const gapCheck = checkSoftJointGaps({
    rig: built.rig,
    partPictures,
    restPicture: params.newPicture,
    size: params.newPicture.width,
    kind,
    notchRadii,
    ...(params.requireAllMovableBones !== undefined
      ? { requireAllMovableBones: params.requireAllMovableBones }
      : {}),
    ...(params.bandScale !== undefined ? { bandScale: params.bandScale } : {}),
    ...(params.stepDeg !== undefined ? { stepDeg: params.stepDeg } : {}),
  });

  const badness = evaluateRefitBadness({
    jointErrors,
    leftRightSwapped,
    gapCheck,
    kind,
    measurable: true,
  });

  return {
    pairId: params.pairId,
    refitNumber: refitNumberResult.alignedShare,
    unalignedRefitNumber: refitNumberResult.unalignedShare,
    bad: badness.bad,
    badReasons: badness.reasons,
    measurable: true,
    refitNumberResult,
    gapCheck,
    jointErrors,
    leftRightSwapped,
  };
}
