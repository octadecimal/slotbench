import {
  refitRig,
  type RigBuild,
  type RigPictureInput,
} from "@slotbench/motion/build";
import type { Rig } from "@slotbench/motion";
import type { JointMap, Point2D } from "./measurements.js";

export type CharacterBounds = {
  cx: number;
  top: number;
  height: number;
};

export type JointDrift = {
  jointId: string;
  drift: number;
};

export type RefitMeasurement = {
  refitNumber: number;
  meanDrift: number;
  drifts: JointDrift[];
  autoRefit: boolean;
  limit: number;
};

export const DEFAULT_REFIT_LIMIT = 0.05;

function normalizeJoint(point: Point2D, bounds: CharacterBounds): Point2D {
  if (bounds.height <= 0) {
    throw new RangeError("Character height must be positive");
  }
  return [
    (point[0] - bounds.cx) / bounds.height,
    (point[1] - bounds.top) / bounds.height,
  ];
}

/**
 * Compute the refit number between two versions of one character:
 * the maximum normalized joint drift (as a share of character height) across
 * all shared named joints. If `refitNumber <= limit`, the artwork refits automatically;
 * otherwise it needs a human look.
 */
export function computeRefitNumber(
  oldJoints: JointMap,
  oldBounds: CharacterBounds,
  newJoints: JointMap,
  newBounds: CharacterBounds,
  limit = DEFAULT_REFIT_LIMIT,
): RefitMeasurement {
  const drifts: JointDrift[] = [];
  for (const [jointId, oldPt] of Object.entries(oldJoints)) {
    const newPt = newJoints[jointId];
    if (!newPt) continue;
    const [ox, oy] = normalizeJoint(oldPt, oldBounds);
    const [nx, ny] = normalizeJoint(newPt, newBounds);
    drifts.push({
      jointId,
      drift: Math.hypot(nx - ox, ny - oy),
    });
  }
  const refitNumber = drifts.reduce((m, d) => Math.max(m, d.drift), 0);
  const meanDrift =
    drifts.length === 0
      ? 0
      : drifts.reduce((s, d) => s + d.drift, 0) / drifts.length;

  return {
    refitNumber,
    meanDrift,
    drifts,
    autoRefit: refitNumber <= limit,
    limit,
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
