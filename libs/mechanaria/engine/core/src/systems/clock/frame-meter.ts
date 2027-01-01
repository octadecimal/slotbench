import type { ClockFrame } from "./index.ts";

export interface YardstickResult {
  readonly frames: number;
  readonly elapsedMs: number;
  readonly fps: number;
  readonly width: number;
  readonly height: number;
  readonly renderer: string;
}

export interface FrameSample {
  /** Timestamp (ms) when the clock frame began. */
  readonly startMs: number;
  /** Timestamp (ms) when the clock frame ended (after stage draw and post-draw microtasks). */
  readonly endMs: number;
  /** Whole-frame CPU duration in ms (`endMs - startMs`). */
  readonly workMs: number;
  /** Whether the stage actually rendered (`afterDraw`) during this due frame. */
  readonly drawn: boolean;
  /** Browser `requestAnimationFrame` timestamp for this frame, when available. */
  readonly rafTime?: number;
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
  /** True if the page became hidden at any point since the last reset. */
  readonly hiddenDuring: boolean;
}

export interface FrameMeter {
  readonly isMoving: () => boolean;
  /** Enables stretch/frame recording until the returned function is called. */
  readonly record: () => () => void;
  readonly onMovingChange: (moving: boolean, atMs: number) => void;
  readonly onHiddenChange: (hidden: boolean, atMs: number) => void;
  readonly onStageDraw: () => void;
  readonly onClockFrame: (frame: ClockFrame) => void;
  readonly subscribeFrame: (
    listener: (sample: FrameSample) => void,
  ) => () => void;
  /** Whether something moves that does not rest. */
  readonly isBusy: () => boolean;
  readonly onRestOnlyChange: (restOnly: boolean, atMs: number) => void;
  readonly subscribeBusy: (listener: (busy: boolean) => void) => () => void;
  readonly subscribeMoving: (
    listener: (moving: boolean, atMs: number) => void,
  ) => () => void;
  readonly snapshot: (nowMs?: number) => MeterSnapshot;
  /** Atomically returns the current snapshot and resets for the next moment without losing frames. */
  readonly take: (nowMs?: number) => MeterSnapshot;
  readonly reset: (nowMs?: number) => void;
}

/**
 * Single shared frame counter for the speed check command, `?fps`, `?check`, and
 * adaptive sharpness. Movement comes from the clock's `eachFrame` listeners; drawn
 * pictures come from the stage's `afterDraw`.
 *
 * Frame histories are recorded only while at least one caller holds an active `record()`
 * handle, keeping normal play at fixed O(1) memory for sharpness tracking.
 */
export function createFrameMeter(
  now: () => number = () => Date.now(),
): FrameMeter {
  let clockMoving = false;
  let hidden = false;
  let hadHidden = false;
  let recording = 0;
  let stretchStartMs = 0;
  let currentFrames: FrameSample[] = [];
  let stretches: MovementStretch[] = [];
  let restDraws = 0;
  let totalDraws = 0;
  let drewThisFrame = false;
  const frameListeners = new Set<(sample: FrameSample) => void>();
  const movingListeners = new Set<(isMoving: boolean, atMs: number) => void>();

  const isVisibleMoving = () => clockMoving && !hidden;
  let restOnly = false;
  let busy = false;
  const busyListeners = new Set<(busy: boolean) => void>();
  const isBusy = () => isVisibleMoving() && !restOnly;
  const checkBusy = () => {
    if (isBusy() === busy) return;
    busy = !busy;
    for (const listener of [...busyListeners]) listener(busy);
  };

  const closeStretch = (atMs: number) => {
    if (recording === 0) {
      currentFrames = [];
      return;
    }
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

  const notifyMoving = (next: boolean, atMs: number) => {
    checkBusy();
    for (const listener of [...movingListeners]) listener(next, atMs);
  };

  const readSnapshot = (nowMs: number): MeterSnapshot => {
    const all = [...stretches];
    if (
      recording > 0 &&
      isVisibleMoving() &&
      (currentFrames.length > 0 || nowMs > stretchStartMs)
    ) {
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
    return {
      stretches: all,
      restDraws,
      totalDraws,
      hiddenDuring: hadHidden,
    };
  };

  const clearRecorded = (nowMs: number) => {
    stretches = [];
    currentFrames = [];
    restDraws = 0;
    totalDraws = 0;
    hadHidden = hidden;
    drewThisFrame = false;
    if (isVisibleMoving()) {
      stretchStartMs = nowMs;
    }
  };

  return {
    isMoving: isVisibleMoving,
    isBusy,
    onRestOnlyChange(next) {
      restOnly = next;
      checkBusy();
    },
    subscribeBusy(listener) {
      busyListeners.add(listener);
      return () => void busyListeners.delete(listener);
    },
    record() {
      let active = true;
      recording++;
      if (recording === 1 && isVisibleMoving()) {
        stretchStartMs = now();
        currentFrames = [];
      }
      return () => {
        if (!active) return;
        active = false;
        recording = Math.max(0, recording - 1);
        if (recording === 0) {
          stretches = [];
          currentFrames = [];
        }
      };
    },
    onMovingChange(next, atMs) {
      if (next === clockMoving) return;
      const wasVisibleMoving = isVisibleMoving();
      clockMoving = next;
      const nowVisibleMoving = isVisibleMoving();
      if (nowVisibleMoving === wasVisibleMoving) {
        drewThisFrame = false;
        return;
      }
      if (nowVisibleMoving) {
        stretchStartMs = atMs;
        currentFrames = [];
        drewThisFrame = false;
      } else {
        closeStretch(atMs);
        drewThisFrame = false;
      }
      notifyMoving(nowVisibleMoving, atMs);
    },
    onHiddenChange(nextHidden, atMs) {
      if (nextHidden === hidden) return;
      const wasVisibleMoving = isVisibleMoving();
      hidden = nextHidden;
      if (nextHidden) hadHidden = true;
      const nowVisibleMoving = isVisibleMoving();
      if (wasVisibleMoving && !nowVisibleMoving) {
        closeStretch(atMs);
        drewThisFrame = false;
        notifyMoving(false, atMs);
      } else if (!wasVisibleMoving && nowVisibleMoving) {
        stretchStartMs = atMs;
        currentFrames = [];
        drewThisFrame = false;
        notifyMoving(true, atMs);
      }
    },
    onStageDraw() {
      if (hidden) return;
      totalDraws++;
      if (isVisibleMoving()) {
        drewThisFrame = true;
      } else {
        restDraws++;
      }
    },
    onClockFrame(frame) {
      if (hidden || !frame.moving) {
        drewThisFrame = false;
        return;
      }
      if (!clockMoving) {
        clockMoving = true;
        stretchStartMs = frame.startMs;
        currentFrames = [];
        notifyMoving(true, frame.startMs);
      }
      const sample: FrameSample = {
        startMs: frame.startMs,
        endMs: frame.endMs,
        workMs: Math.max(0, frame.endMs - frame.startMs),
        drawn: drewThisFrame,
        ...(frame.rafTime !== undefined && { rafTime: frame.rafTime }),
      };
      drewThisFrame = false;
      if (recording > 0) {
        currentFrames.push(sample);
      }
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
      return readSnapshot(nowMs);
    },
    take(nowMs = now()) {
      const snap = readSnapshot(nowMs);
      clearRecorded(nowMs);
      return snap;
    },
    reset(nowMs = now()) {
      clearRecorded(nowMs);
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
  /** Minimum drawn pictures in the worst stretch (equivalent window draws for short stretches). */
  readonly worstWindowDraws: number;
  /** Equivalent pictures per second (`worstWindowDraws * 1000 / windowMs`). */
  readonly worstWindowFps: number;
  readonly hasFullWindow: boolean;
  /** True only when every individual stretch meets its pass bar (and movement occurred). */
  readonly passed: boolean;
  readonly workMs: readonly number[];
  readonly disturbed: boolean;
  readonly impossibleRate: boolean;
}

/**
 * Evaluates each movement stretch individually under the unified missed-picture
 * definition. Short stretches are judged by themselves (never hidden behind a smooth
 * longer stretch), unexplained gaps (> `disturbGapMs` beyond measured work) mark a
 * disturbance, and any rate exceeding `browserFps` is refused.
 */
export function measureMovement(
  stretches: readonly MovementStretch[],
  {
    windowMs,
    targetFps,
    dueFps = targetFps,
    browserFps,
    allowedMissed = 1,
    disturbGapMs = 150,
  }: {
    readonly windowMs: number;
    readonly targetFps: number;
    readonly dueFps?: number;
    readonly browserFps: number;
    readonly allowedMissed?: number;
    readonly disturbGapMs?: number;
  },
): MovementSummary {
  let durationMs = 0;
  let drawnCount = 0;
  let expectedCount = 0;
  let missedCount = 0;
  let hasFullWindow = false;
  let worstWindowDraws = Number.POSITIVE_INFINITY;
  let allStretchesPassed = true;
  const workMs: number[] = [];
  let disturbed = false;
  let impossibleRate = false;

  const fullWindowTarget = Math.floor((windowMs * targetFps) / 1000);
  const fullWindowMin = Math.max(0, fullWindowTarget - allowedMissed);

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
    const dueExpected = Math.floor((stretchDuration * dueFps) / 1000);
    const targetExpected = Math.floor((stretchDuration * targetFps) / 1000);
    const undrawnDueFrames = stretch.frames.length - stretchDrawn;
    const stretchExpected = Math.max(stretch.frames.length, dueExpected);
    const stretchDueMissed = Math.max(
      undrawnDueFrames,
      Math.max(0, dueExpected - stretchDrawn),
    );
    drawnCount += stretchDrawn;
    expectedCount += stretchExpected;
    missedCount += stretchDueMissed;

    // External disturbance: only gaps NOT explained by measured frame work (`endMs` to next `startMs`).
    if (stretch.frames.length > 0) {
      if (stretch.frames[0]!.startMs - stretch.startMs > disturbGapMs) {
        disturbed = true;
      }
      for (let i = 1; i < stretch.frames.length; i++) {
        const prev = stretch.frames[i - 1]!;
        const cur = stretch.frames[i]!;
        const unexplainedGap = cur.startMs - prev.endMs;
        if (unexplainedGap > disturbGapMs) {
          disturbed = true;
        }
      }
      if (stretch.endMs - stretch.frames.at(-1)!.endMs > disturbGapMs) {
        disturbed = true;
      }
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
      if (minWin < fullWindowMin) allStretchesPassed = false;
      if ((minWin * 1000) / windowMs > browserFps + 1) {
        impossibleRate = true;
      }
    } else {
      const targetMissed = Math.max(0, targetExpected - stretchDrawn);
      const shortMissed =
        dueFps <= targetFps + 3
          ? Math.max(undrawnDueFrames, targetMissed)
          : targetMissed;
      const equivDraws = Math.max(0, fullWindowTarget - shortMissed);
      if (equivDraws < worstWindowDraws) worstWindowDraws = equivDraws;
      if (shortMissed > allowedMissed) allStretchesPassed = false;
    }
  }

  if (worstWindowDraws === Number.POSITIVE_INFINITY) worstWindowDraws = 0;

  const worstWindowFps = (worstWindowDraws * 1000) / windowMs;
  if (worstWindowFps > browserFps + 1) impossibleRate = true;

  return {
    durationMs,
    drawnCount,
    expectedCount,
    missedCount,
    worstWindowDraws,
    worstWindowFps,
    hasFullWindow,
    passed: durationMs > 0 && allStretchesPassed && !impossibleRate,
    workMs,
    disturbed,
    impossibleRate,
  };
}
