import type { FrameSample } from "mechanaria-engine-core/systems/clock";

export interface MaxSharpness {
  readonly phone?: number | undefined;
  readonly desktop?: number | undefined;
}

export interface ResolutionInput {
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
  readonly fitScale: number;
  readonly coarsePointer: boolean;
  readonly maxSharpness?: MaxSharpness | undefined;
  readonly step?: number;
}

const DEFAULT_PHONE_SHARPNESS = 1.5;
const DEFAULT_PHONE_POINTS = 1_750_000;
const DEFAULT_DESKTOP_SHARPNESS = 2.5;
const DEFAULT_DESKTOP_POINTS = 5_000_000;
const STEP_FACTOR = Math.sqrt(2 / 3);
const MAX_STEPS = 3;

/** Computes the target renderer resolution for the current viewport, scene fit, and step. */
export function computeResolution({
  width,
  height,
  dpr,
  fitScale,
  coarsePointer,
  maxSharpness,
  step = 0,
}: ResolutionInput): number {
  if (width <= 0 || height <= 0 || fitScale <= 0) return Math.max(1, dpr);
  const sharpnessLimit = coarsePointer
    ? (maxSharpness?.phone ?? DEFAULT_PHONE_SHARPNESS)
    : (maxSharpness?.desktop ?? DEFAULT_DESKTOP_SHARPNESS);
  const pointLimit = coarsePointer
    ? DEFAULT_PHONE_POINTS
    : DEFAULT_DESKTOP_POINTS;
  const minResolution = Math.min(1, dpr);
  const bySharpness = sharpnessLimit / fitScale;
  const byPoints = Math.sqrt(pointLimit / (width * height));
  const base = Math.max(minResolution, Math.min(dpr, bySharpness, byPoints));
  const clampedStep = Math.max(0, Math.min(MAX_STEPS, step));
  return Math.max(minResolution, base * STEP_FACTOR ** clampedStep);
}

export interface SharpnessController {
  readonly step: () => number;
  readonly reset: (now: number) => void;
  readonly onMoveEnd: () => void;
  readonly onMoveFrame: (
    sample: FrameSample,
    currentResolution: number,
    minResolution: number,
  ) => boolean;
}

/**
 * Tracks active movement frame rate (using the unified `FrameSample` stream from the clock)
 * and steps sharpness down (or back) when drawn movement frames stay too slow.
 * Discrete updates and static holds outside movement never call `onMoveFrame` and never
 * lower sharpness.
 */
export function createSharpnessController(options?: {
  readonly maxFrameRate?: number | undefined;
}): SharpnessController {
  const thresholdFps =
    options?.maxFrameRate !== undefined && options.maxFrameRate < 60
      ? options.maxFrameRate * 0.9
      : 54;

  let step = 0;
  let settled = false;
  let beforeStep: { readonly fps: number; readonly step: number } | null = null;
  let warmupUntil = 0;
  let windowStart = 0;
  let drawnFrames = 0;
  let lowMs = 0;

  const resetWindow = () => {
    windowStart = 0;
    drawnFrames = 0;
    lowMs = 0;
  };

  const reset = (now: number) => {
    step = 0;
    settled = false;
    beforeStep = null;
    warmupUntil = now + 500;
    resetWindow();
  };

  const onMoveFrame = (
    sample: FrameSample,
    currentResolution: number,
    minResolution: number,
  ): boolean => {
    if (settled || (step >= MAX_STEPS && !beforeStep)) return false;
    const now = sample.startMs;
    if (now < warmupUntil) return false;
    if (windowStart === 0) {
      windowStart = now;
      drawnFrames = 0;
      return false;
    }
    if (sample.drawn) drawnFrames++;
    const elapsed = now - windowStart;
    if (elapsed < 500) return false;

    const fps = (drawnFrames * 1000) / elapsed;
    windowStart = now;
    drawnFrames = 0;

    if (beforeStep) {
      // The step helped if it reached healthy speed (>= thresholdFps) OR raised fps by >= 12%.
      const helped = fps >= thresholdFps || fps >= beforeStep.fps * 1.12;
      if (!helped) {
        step = beforeStep.step;
        settled = true;
        beforeStep = null;
        resetWindow();
        return true;
      }
      beforeStep = null;
    }

    if (
      fps < thresholdFps &&
      step < MAX_STEPS &&
      currentResolution > minResolution + 1e-4
    ) {
      lowMs += elapsed;
      if (lowMs >= 1000) {
        beforeStep = { fps, step };
        step++;
        warmupUntil = now + 500;
        // Start a brand-new window after warmup so the warmup pause is not counted in `elapsed`.
        resetWindow();
        return true;
      }
    } else {
      lowMs = 0;
    }
    return false;
  };

  return {
    step: () => step,
    reset,
    onMoveEnd: resetWindow,
    onMoveFrame,
  };
}
