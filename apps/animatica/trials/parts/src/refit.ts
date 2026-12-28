import type { Rig } from "@slotbench/motion";
import {
  refitRig,
  type RigBuild,
  type RigPictureInput,
} from "@slotbench/motion/build";
import type { VariantRef } from "@slotbench/scene";
import {
  checkSoftJointGaps,
  type GapCheckResult,
  type RgbaPicture,
} from "./gaps.js";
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
      presentCount: number;
      expectedCount: number;
    };

export const REFIT_JOINT_BAD_THRESHOLD = 0.05;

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
    throw new RangeError(`Invalid outline dimensions ${width}x${height}`);
  }
  if (format === "rgba" && data.length !== n * 4) {
    throw new RangeError(
      `Expected RGBA buffer of length ${n * 4}, got ${data.length}`,
    );
  }
  if (format === "grayscale" && data.length !== n && data.length !== n * 4) {
    throw new RangeError(
      `Expected grayscale buffer of length ${n} or ${n * 4}, got ${data.length}`,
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
      ? {
          x: minX,
          y: minY,
          width: maxX - minX + 1,
          height: maxY - minY + 1,
        }
      : { x: 0, y: 0, width: 0, height: 0 };

  return { mask, rect, visibleCount };
}

/**
 * Plan's refit number supporting mixed source dimensions (e.g. 768x768 vs 1024x1024)
 * and RGBA or grayscale outline masks. Compares on a common grid matching `oldSource`
 * while retaining each picture's native `oldRect` and `newRect`.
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

  // Resample newMask onto common grid (gw x gh) preserving proportional coordinates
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

  // Align newRect over oldRect on the common grid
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

/**
 * Way 1 of placing new joints on a changed picture:
 * move the old picture's joints with the outline's bounding rectangle.
 */
export function moveJointsByOutlineRect(
  oldJoints: JointMap,
  oldRect: OutlineRect,
  newRect: OutlineRect,
): JointMap {
  if (oldRect.width <= 0 || oldRect.height <= 0) {
    throw new RangeError("oldRect must have positive dimensions");
  }
  const moved: Record<string, Point2D> = {};
  for (const [id, [x, y]] of Object.entries(oldJoints)) {
    const nx = newRect.x + ((x - oldRect.x) / oldRect.width) * newRect.width;
    const ny = newRect.y + ((y - oldRect.y) / oldRect.height) * newRect.height;
    moved[id] = [Math.round(nx), Math.round(ny)];
  }
  return moved;
}

/**
 * Determine whether a refit is bad:
 * - unmeasurable, empty jointErrors, or non-finite/NaN joint error
 * - any joint missing or further than 5% of character height from its mark (exact 5% is NOT bad)
 * - left and right swapped
 * - a gap/hole > 4 px in the soft-joint turn test
 */
export function evaluateRefitBadness(input: RefitBadnessInput): {
  bad: boolean;
  reasons: string[];
} {
  const reasons: string[] = [];
  if (input.measurable === false) {
    reasons.push("refit unmeasurable");
  }
  if (input.jointErrors.length === 0) {
    reasons.push("no joint errors evaluated");
  }
  for (const je of input.jointErrors) {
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
        `new enclosed hole ${input.gapCheck.maxNewGapPixels} px > 4 px`,
    );
  }
  return { bad: reasons.length > 0, reasons };
}

/**
 * Derive the refit limit from the complete cohort of evaluated pairs (36 pairs).
 * Chooses a threshold strictly between the highest good score below `lowestBadRefit`
 * and `lowestBadRefit` itself (`(highestGood + lowestBad) / 2`), preserving `0` good cases.
 */
export function deriveRefitLimit(
  pairs: readonly RefitPairEvaluation[],
  options?: { expectedPairIds?: readonly string[] },
): DerivedRefitLimit {
  if (options?.expectedPairIds) {
    const seen = new Set(pairs.map((p) => p.pairId));
    const missingPairIds = options.expectedPairIds.filter(
      (id) => !seen.has(id),
    );
    if (missingPairIds.length > 0) {
      return {
        status: "incomplete-cohort",
        limit: null,
        missingPairIds,
        presentCount: pairs.length,
        expectedCount: options.expectedPairIds.length,
      };
    }
  } else if (pairs.length === 0) {
    return {
      status: "incomplete-cohort",
      limit: null,
      missingPairIds: [],
      presentCount: 0,
      expectedCount: 1,
    };
  }

  const badCases = pairs.filter((p) => p.bad || !p.measurable);
  const goodCases = pairs.filter((p) => !p.bad && p.measurable);

  if (badCases.length === 0) {
    const highestGoodObserved = goodCases.reduce(
      (m, p) => Math.max(m, p.refitNumber),
      0,
    );
    return {
      status: "all-good",
      limit: highestGoodObserved,
      highestGoodObserved,
      note: "all pairs passed; no bad case was found to test the limit against",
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

/**
 * Measure both joint-placement ways for one changed-picture pair against its hand-marked joints.
 */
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

/**
 * Refit an existing rig to a new picture and new joints by bone name using `@slotbench/motion/build`.
 */
export function refitCharacterRig(
  previous: Rig,
  input: RigPictureInput & {
    joints: Parameters<typeof refitRig>[1]["joints"];
  },
): RigBuild {
  return refitRig(previous, input);
}

/**
 * Complete refit pair evaluation (Finding 17):
 * computes the refit number, builds the actual refitted rig via `refitRig`,
 * sweeps it through `checkSoftJointGaps` with the changed picture's texture,
 * checks left/right swap and joint errors, and evaluates refit badness.
 */
export function evaluateRefitPair(params: {
  pairId: string;
  previousRig: Rig;
  oldOutline: OutlineSource;
  newOutline: OutlineSource;
  newPicture: RgbaPicture;
  newVariant: VariantRef;
  placedJoints: JointMap;
  markedChangedJoints: JointMap;
  changedCharacterHeight: number;
  bandScale?: number;
  stepDeg?: number;
}): RefitPairEvaluation & {
  refitNumberResult: RefitNumberResult;
  gapCheck: GapCheckResult;
  jointErrors: JointErrorMeasurement[];
  leftRightSwapped: boolean;
} {
  const refitNumberResult = computeRefitNumber(
    params.oldOutline,
    params.newOutline,
  );

  const jointPlacements = params.previousRig.bones.map((bone) => {
    const key =
      bone.id === "head"
        ? "neck"
        : bone.id === "left-arm"
          ? "left-shoulder"
          : bone.id === "right-arm"
            ? "right-shoulder"
            : bone.id === "tail"
              ? "tail-root"
              : bone.id === "body"
                ? "feet"
                : bone.id;
    const pt =
      params.placedJoints[bone.name] ??
      params.placedJoints[key] ??
      params.placedJoints[bone.id];
    const joint = pt
      ? { x: pt[0], y: pt[1] }
      : { x: bone.joint.x, y: bone.joint.y };
    return {
      name: bone.name,
      joint,
      ...(bone.tip ? { tip: bone.tip } : {}),
    };
  });

  const built = refitRig(params.previousRig, {
    variant: params.newVariant,
    picture: params.newPicture,
    joints: jointPlacements,
  });

  const partPictures: Record<string, RgbaPicture> = {};
  for (const part of built.rig.parts) {
    partPictures[part.id] = params.newPicture;
  }

  const gapCheck = checkSoftJointGaps({
    rig: built.rig,
    partPictures,
    restPicture: params.newPicture,
    size: params.newPicture.width,
    ...(params.bandScale !== undefined ? { bandScale: params.bandScale } : {}),
    ...(params.stepDeg !== undefined ? { stepDeg: params.stepDeg } : {}),
  });

  const jointErrors = measureJointErrors(
    params.markedChangedJoints,
    params.placedJoints,
    params.changedCharacterHeight,
    REFIT_JOINT_BAD_THRESHOLD,
  );

  const placedLeft =
    params.placedJoints["left-shoulder"] ?? params.placedJoints["Left arm"];
  const placedRight =
    params.placedJoints["right-shoulder"] ?? params.placedJoints["Right arm"];
  const markedLeft =
    params.markedChangedJoints["left-shoulder"] ??
    params.markedChangedJoints["Left arm"];
  const markedRight =
    params.markedChangedJoints["right-shoulder"] ??
    params.markedChangedJoints["Right arm"];
  const leftRightSwapped = Boolean(
    placedLeft &&
    placedRight &&
    markedLeft &&
    markedRight &&
    (placedLeft[0] - placedRight[0]) * (markedLeft[0] - markedRight[0]) < 0,
  );

  const badness = evaluateRefitBadness({
    jointErrors,
    leftRightSwapped,
    gapCheck,
    measurable: refitNumberResult.measurable,
  });

  return {
    pairId: params.pairId,
    refitNumber: refitNumberResult.alignedShare,
    unalignedRefitNumber: refitNumberResult.unalignedShare,
    bad: badness.bad,
    badReasons: badness.reasons,
    measurable: refitNumberResult.measurable,
    refitNumberResult,
    gapCheck,
    jointErrors,
    leftRightSwapped,
  };
}
