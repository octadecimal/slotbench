import type { Movement, Pose } from "@slotbench/motion";

export const MOVEMENT_LENGTH_MIN_MS = 300;
export const MOVEMENT_LENGTH_MAX_MS = 4000;
export const MOVEMENT_LENGTH_STEP_MS = 100;

export const MOVEMENT_STRENGTH_MIN = 0.2;
export const MOVEMENT_STRENGTH_MAX = 1.8;
export const MOVEMENT_STRENGTH_STEP = 0.05;

export const MOVEMENT_HOLD_MIN_MS = 0;
export const MOVEMENT_HOLD_MAX_MS = 2000;
export const MOVEMENT_HOLD_STEP_MS = 100;

export const MOVEMENT_LOOP_MIN_GAP_MS = 200;
export const MOVEMENT_LOOP_STEP_MS = 100;

export function roundToMovementStepMs(ms: number): number {
  return Math.round(ms / MOVEMENT_LOOP_STEP_MS) * MOVEMENT_LOOP_STEP_MS;
}

export function movementLengthSliderRange(clip: Movement): {
  readonly min: number;
  readonly max: number;
  readonly step: number;
} {
  return {
    min: Math.min(MOVEMENT_LENGTH_MIN_MS, clip.length),
    max: Math.max(MOVEMENT_LENGTH_MAX_MS, clip.length),
    step: MOVEMENT_LENGTH_STEP_MS,
  };
}

export function movementHoldSliderRange(clip: Movement): {
  readonly min: number;
  readonly max: number;
  readonly step: number;
} {
  return {
    min: Math.min(MOVEMENT_HOLD_MIN_MS, clip.hold),
    max: Math.max(MOVEMENT_HOLD_MAX_MS, clip.hold),
    step: MOVEMENT_HOLD_STEP_MS,
  };
}

/**
 * Matches `@slotbench/motion`'s `keyTime` / `clipEnd`: a stored loop only
 * repeats when its start is strictly before the effective end within `length + hold`.
 */
export function movementLoops(clip: Movement): boolean {
  if (!clip.loop) return false;
  const full = clip.length + clip.hold;
  return clip.loop.start < Math.min(clip.loop.end, full);
}

/**
 * Computes the updated loop when Length or Hold changes, always from `baseline`
 * (the clip as it was when the gesture began) so dragging to an extreme and
 * back in one gesture restores the exact same bytes.
 */
export function fixMovementLoop(
  nextLengthMs: number,
  nextHoldMs: number,
  baseline: Movement,
): Movement["loop"] | undefined {
  if (nextLengthMs === baseline.length && nextHoldMs === baseline.hold) {
    return baseline.loop;
  }
  if (!movementLoops(baseline) || !baseline.loop) {
    return baseline.loop;
  }
  const baseLoop = baseline.loop;
  const baseFull = baseline.length + baseline.hold;
  const nextFull = nextLengthMs + nextHoldMs;
  const endWasAtFull =
    Math.abs(Math.min(baseLoop.end, baseFull) - baseFull) <= 1;
  const nextEnd =
    endWasAtFull || baseLoop.end > nextFull ? nextFull : baseLoop.end;
  const nextStart =
    baseLoop.start > nextEnd - MOVEMENT_LOOP_MIN_GAP_MS
      ? Math.max(0, Math.round(nextEnd - MOVEMENT_LOOP_MIN_GAP_MS))
      : baseLoop.start;
  return { start: nextStart, end: nextEnd };
}

export function defaultMovementLoop(
  clip: Movement,
): Movement["loop"] | undefined {
  const full = clip.length + clip.hold;
  if (full < MOVEMENT_LOOP_MIN_GAP_MS) return undefined;
  return { start: 0, end: full };
}

export function clampMovementLoopStartMs(rawMs: number, endMs: number): number {
  const maxStart = Math.max(0, endMs - MOVEMENT_LOOP_MIN_GAP_MS);
  return Math.max(0, Math.min(maxStart, roundToMovementStepMs(rawMs)));
}

export function clampMovementLoopEndMs(
  rawMs: number,
  startMs: number,
  fullTimeMs: number,
): number {
  const minEnd = Math.min(fullTimeMs, startMs + MOVEMENT_LOOP_MIN_GAP_MS);
  return Math.max(minEnd, Math.min(fullTimeMs, roundToMovementStepMs(rawMs)));
}

function isRestPose(pose: Pose): boolean {
  return (
    pose[0] === 0 &&
    pose[1] === 0 &&
    pose[2] === 0 &&
    pose[3] === 1 &&
    pose[4] === 1
  );
}

export function movementCapabilities(clip: Movement): {
  readonly bends: boolean;
  readonly movesWhole: boolean;
  readonly swapsPictures: boolean;
} {
  const bends = clip.bones.some((b) => b.keys.some((k) => !isRestPose(k.pose)));
  const movesWhole =
    clip.whole !== undefined && clip.whole.some((k) => !isRestPose(k.pose));
  const swapsPictures =
    clip.pictures !== undefined && clip.pictures.some((p) => p.keys.length > 0);
  return { bends, movesWhole, swapsPictures };
}

export function movementKindSentence(clip: Movement): string {
  const { bends, movesWhole, swapsPictures } = movementCapabilities(clip);
  const parts: string[] = [];
  if (movesWhole && bends) {
    parts.push("The picture moves as a whole and bends.");
  } else if (bends) {
    parts.push("The picture bends.");
  } else if (movesWhole) {
    parts.push("The picture moves as a whole.");
  }
  if (swapsPictures) {
    parts.push("The picture changes.");
  }
  if (parts.length === 0) {
    parts.push("The picture moves as a whole.");
  }
  return parts.join(" ");
}
