import type { Rig } from "@slotbench/motion";
import {
  refitRig,
  type RigBuild,
  type RigPictureInput,
} from "@slotbench/motion/build";
import type { GapCheckResult } from "./gaps.js";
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
};

export type RefitPairEvaluation = {
  pairId: string;
  refitNumber: number;
  unalignedRefitNumber: number;
  bad: boolean;
  badReasons: string[];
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
      limit: null;
      goodCases: RefitPairEvaluation[];
      badCases: [];
    };

export const REFIT_JOINT_BAD_THRESHOLD = 0.05;

/**
 * Extract visible mask (`alpha > 24`) and tight bounding rectangle from an RGBA buffer.
 */
export function extractVisibleMaskAndRect(
  rgba: Uint8Array,
  width: number,
  height: number,
): { mask: Uint8Array; rect: OutlineRect; visibleCount: number } {
  const mask = new Uint8Array(width * height);
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let visibleCount = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if ((rgba[i * 4 + 3] ?? 0) > VISIBLE_ALPHA_THRESHOLD) {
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
 * Plan's refit number:
 * "of the pixels visible in the old or the new picture, the share that is visible in only one".
 * Computes both the outline-rectangle-aligned number (used for the refit limit)
 * and the unaligned number beside it.
 */
export function computeRefitNumber(
  oldRgba: Uint8Array,
  newRgba: Uint8Array,
  width: number,
  height: number,
): RefitNumberResult {
  const oldVis = extractVisibleMaskAndRect(oldRgba, width, height);
  const newVis = extractVisibleMaskAndRect(newRgba, width, height);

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

  let unionUnaligned = 0;
  let onlyOneUnaligned = 0;
  for (let i = 0; i < oldVis.mask.length; i++) {
    const a = oldVis.mask[i] ?? 0;
    const b = newVis.mask[i] ?? 0;
    if (a || b) {
      unionUnaligned++;
      if (a !== b) onlyOneUnaligned++;
    }
  }

  // Align newMask into oldRect's bounding box by nearest-neighbor scaling
  const alignedNewMask = new Uint8Array(width * height);
  const ow = oldVis.rect.width;
  const oh = oldVis.rect.height;
  const nw = newVis.rect.width;
  const nh = newVis.rect.height;

  for (let dy = 0; dy < oh; dy++) {
    const ny = Math.min(
      height - 1,
      newVis.rect.y + Math.floor(((dy + 0.5) / oh) * nh),
    );
    const oy = oldVis.rect.y + dy;
    if (oy < 0 || oy >= height) continue;
    for (let dx = 0; dx < ow; dx++) {
      const nx = Math.min(
        width - 1,
        newVis.rect.x + Math.floor(((dx + 0.5) / ow) * nw),
      );
      const ox = oldVis.rect.x + dx;
      if (ox < 0 || ox >= width) continue;
      alignedNewMask[oy * width + ox] = newVis.mask[ny * width + nx] ?? 0;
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
 * - any joint further than 5% of character height from its mark (exact 5% is NOT bad)
 * - left and right swapped
 * - a gap/hole > 4 px in the soft-joint turn test
 */
export function evaluateRefitBadness(input: RefitBadnessInput): {
  bad: boolean;
  reasons: string[];
} {
  const reasons: string[] = [];
  for (const je of input.jointErrors) {
    if (je.missing) {
      reasons.push(`missing joint ${je.jointId}`);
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
        `new enclosed hole ${input.gapCheck.maxNewHolePixels} px > 4 px`,
    );
  }
  return { bad: reasons.length > 0, reasons };
}

/**
 * Derive the refit limit from all evaluated pairs (e.g. 36 pairs):
 * the limit sits strictly below the lowest refit number of any bad refit.
 * If no good refit lies below the lowest bad refit, returns `"no-good-refit-left"`.
 */
export function deriveRefitLimit(
  pairs: readonly RefitPairEvaluation[],
): DerivedRefitLimit {
  const badCases = pairs.filter((p) => p.bad);
  const goodCases = pairs.filter((p) => !p.bad);

  if (badCases.length === 0) {
    return {
      status: "all-good",
      limit: null,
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
  const goodAboveLimit = goodCases.filter(
    (p) => p.refitNumber >= lowestBadRefit,
  );

  return {
    status: "limit-found",
    limit: highestGoodBelowLimit,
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
