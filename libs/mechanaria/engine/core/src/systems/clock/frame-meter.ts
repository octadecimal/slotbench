import type { ClockFrame } from "./index.ts";

export interface FrameSample {
  /** Timestamp (ms) when the clock frame began. */
  readonly startMs: number;
  /** Timestamp (ms) when the clock frame ended (after stage draw). */
  readonly endMs: number;
  /** Whole-frame CPU duration in ms (`endMs - startMs`). */
  readonly workMs: number;
  /** Whether the stage actually rendered (`afterDraw`) during this due frame. */
  readonly drawn: boolean;
}

export interface MovementStretch {
  readonly startMs: number;
  readonly endMs: number;
  readonly frames: readonly FrameSample[];
}

export interface MeterSnapshot {
  readonly stretches: readonly MovementStretch[];
  /** Stage draws that occurred outside any continuous movement stretch. */
  readonly restDraws: number;
  /** Total stage renders recorded since the last reset. */
  readonly totalDraws: number;
}

export interface FrameMeter {
  readonly onMovingChange: (moving: boolean, atMs: number) => void;
  readonly onStageDraw: () => void;
  readonly onClockFrame: (frame: ClockFrame) => void;
  readonly subscribeFrame: (
    listener: (sample: FrameSample) => void,
  ) => () => void;
  readonly subscribeMoving: (
    listener: (moving: boolean, atMs: number) => void,
  ) => () => void;
  readonly snapshot: (nowMs?: number) => MeterSnapshot;
  readonly reset: (nowMs?: number) => void;
}

/**
 * Single shared frame counter for the speed check command, `?fps`, `?check`, and
 * adaptive sharpness. Movement comes from the clock's `eachFrame` listeners; drawn
 * pictures come from the stage's `afterDraw`.
 */
export function createFrameMeter(
  now: () => number = () => Date.now(),
): FrameMeter {
  let moving = false;
  let stretchStartMs = 0;
  let currentFrames: FrameSample[] = [];
  let stretches: MovementStretch[] = [];
  let restDraws = 0;
  let totalDraws = 0;
  let drewThisFrame = false;
  const frameListeners = new Set<(sample: FrameSample) => void>();
  const movingListeners = new Set<(isMoving: boolean, atMs: number) => void>();

  const closeStretch = (atMs: number) => {
    const endMs = Math.max(
      stretchStartMs,
      atMs,
      currentFrames.at(-1)?.endMs ?? stretchStartMs,
    );
    if (currentFrames.length > 0 || endMs > stretchStartMs) {
      stretches.push({
        startMs: stretchStartMs,
        endMs,
        frames: currentFrames,
      });
    }
    currentFrames = [];
  };

  return {
    onMovingChange(next, atMs) {
      if (next === moving) return;
      if (next) {
        moving = true;
        stretchStartMs = atMs;
        currentFrames = [];
        drewThisFrame = false;
      } else {
        closeStretch(atMs);
        moving = false;
        drewThisFrame = false;
      }
      for (const listener of [...movingListeners]) listener(next, atMs);
    },
    onStageDraw() {
      totalDraws++;
      if (moving) {
        drewThisFrame = true;
      } else {
        restDraws++;
      }
    },
    onClockFrame(frame) {
      if (!frame.moving) {
        drewThisFrame = false;
        return;
      }
      if (!moving) {
        moving = true;
        stretchStartMs = frame.startMs;
        currentFrames = [];
      }
      const sample: FrameSample = {
        startMs: frame.startMs,
        endMs: frame.endMs,
        workMs: Math.max(0, frame.endMs - frame.startMs),
        drawn: drewThisFrame,
      };
      drewThisFrame = false;
      currentFrames.push(sample);
      for (const listener of [...frameListeners]) listener(sample);
    },
    subscribeFrame(listener) {
      frameListeners.add(listener);
      return () => void frameListeners.delete(listener);
    },
    subscribeMoving(listener) {
      movingListeners.add(listener);
      return () => void movingListeners.delete(listener);
    },
    snapshot(nowMs = now()) {
      const all = [...stretches];
      if (moving && (currentFrames.length > 0 || nowMs > stretchStartMs)) {
        const endMs = Math.max(
          stretchStartMs,
          nowMs,
          currentFrames.at(-1)?.endMs ?? stretchStartMs,
        );
        all.push({
          startMs: stretchStartMs,
          endMs,
          frames: [...currentFrames],
        });
      }
      return { stretches: all, restDraws, totalDraws };
    },
    reset(nowMs = now()) {
      stretches = [];
      currentFrames = [];
      restDraws = 0;
      totalDraws = 0;
      drewThisFrame = false;
      if (moving) {
        stretchStartMs = nowMs;
      }
    },
  };
}

/**
 * Exact minimum number of timestamps inside any `[t, t + windowMs)` slice contained in
 * `[startMs, endMs]`. Returns `undefined` when `endMs - startMs < windowMs`.
 */
export function slidingMinInWindow(
  timestamps: readonly number[],
  startMs: number,
  endMs: number,
  windowMs: number,
): number | undefined {
  if (endMs - startMs < windowMs) return undefined;
  const maxStart = endMs - windowMs;
  // Minimum of a half-open window [t, t + windowMs) occurs at startMs, maxStart,
  // right after a timestamp leaves the left edge (ts + eps), or right when one is
  // excluded on the right edge (ts - windowMs).
  const eps = 1e-6;
  const candidates: number[] = [startMs, maxStart];
  for (const ts of timestamps) {
    const afterLeft = ts + eps;
    if (afterLeft >= startMs && afterLeft <= maxStart) {
      candidates.push(afterLeft);
    }
    const beforeRight = ts - windowMs;
    if (beforeRight >= startMs && beforeRight <= maxStart) {
      candidates.push(beforeRight);
    }
  }
  candidates.sort((a, b) => a - b);

  let min = Number.POSITIVE_INFINITY;
  let left = 0;
  let right = 0;
  for (const t of candidates) {
    const end = t + windowMs;
    while (left < timestamps.length && timestamps[left]! < t) left++;
    while (right < timestamps.length && timestamps[right]! < end) right++;
    const count = right - left;
    if (count < min) min = count;
  }
  return min === Number.POSITIVE_INFINITY ? 0 : min;
}

export interface MovementSummary {
  readonly durationMs: number;
  readonly drawnCount: number;
  readonly expectedCount: number;
  readonly missedCount: number;
  /** Minimum drawn pictures in any `windowMs` movement window (never scaled up). */
  readonly worstWindowDraws: number;
  /** Equivalent pictures per second (`worstWindowDraws * 1000 / windowMs`). */
  readonly worstWindowFps: number;
  readonly hasFullWindow: boolean;
  readonly workMs: readonly number[];
  readonly disturbed: boolean;
  readonly impossibleRate: boolean;
}

/**
 * Evaluates recorded movement stretches under the unified missed-picture definition.
 * Never scales short stretches up to a full window; judges them by missed pictures
 * against `targetFps` and refuses any rate exceeding `browserFps`.
 */
export function measureMovement(
  stretches: readonly MovementStretch[],
  {
    windowMs,
    targetFps,
    browserFps,
    disturbGapMs = 150,
  }: {
    readonly windowMs: number;
    readonly targetFps: number;
    readonly browserFps: number;
    readonly disturbGapMs?: number;
  },
): MovementSummary {
  let durationMs = 0;
  let drawnCount = 0;
  let expectedCount = 0;
  let missedCount = 0;
  let hasFullWindow = false;
  let worstWindowDraws = Number.POSITIVE_INFINITY;
  let maxShortMissed = 0;
  const workMs: number[] = [];
  let disturbed = false;

  const fullWindowTarget = Math.round((windowMs * targetFps) / 1000);

  for (const stretch of stretches) {
    const stretchDuration = Math.max(0, stretch.endMs - stretch.startMs);
    if (stretchDuration <= 0 && stretch.frames.length === 0) continue;
    durationMs += stretchDuration;

    const drawnTimes: number[] = [];
    for (const f of stretch.frames) {
      workMs.push(f.workMs);
      if (f.drawn) drawnTimes.push(f.startMs);
    }

    const stretchDrawn = drawnTimes.length;
    const stretchExpected = Math.floor((stretchDuration * targetFps) / 1000);
    const undrawnDueFrames = stretch.frames.length - stretchDrawn;
    const stretchMissed = Math.max(
      undrawnDueFrames,
      Math.max(0, stretchExpected - stretchDrawn),
    );
    drawnCount += stretchDrawn;
    expectedCount += stretchExpected;
    missedCount += stretchMissed;

    // Check internal frame gaps for external stalls / freezes.
    if (drawnTimes.length > 0) {
      if (drawnTimes[0]! - stretch.startMs > disturbGapMs) disturbed = true;
      for (let i = 1; i < drawnTimes.length; i++) {
        if (drawnTimes[i]! - drawnTimes[i - 1]! > disturbGapMs) {
          disturbed = true;
        }
      }
      if (stretch.endMs - drawnTimes.at(-1)! > disturbGapMs) disturbed = true;
    } else if (stretchDuration > disturbGapMs) {
      disturbed = true;
    }

    const minWin = slidingMinInWindow(
      drawnTimes,
      stretch.startMs,
      stretch.endMs,
      windowMs,
    );
    if (minWin !== undefined) {
      hasFullWindow = true;
      if (minWin < worstWindowDraws) worstWindowDraws = minWin;
    } else if (stretchMissed > maxShortMissed) {
      maxShortMissed = stretchMissed;
    }
  }

  if (!hasFullWindow) {
    worstWindowDraws =
      durationMs === 0 ? 0 : Math.max(0, fullWindowTarget - maxShortMissed);
  }
  if (worstWindowDraws === Number.POSITIVE_INFINITY) worstWindowDraws = 0;

  const worstWindowFps = (worstWindowDraws * 1000) / windowMs;
  const impossibleRate = worstWindowFps > browserFps + 1;

  return {
    durationMs,
    drawnCount,
    expectedCount,
    missedCount,
    worstWindowDraws,
    worstWindowFps,
    hasFullWindow,
    workMs,
    disturbed,
    impossibleRate,
  };
}
