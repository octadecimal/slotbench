export interface MomentSamples {
  readonly moment: string;
  /** Timestamps (ms) of real stage draws during this active moment. */
  readonly draws: readonly number[];
  /** CPU work duration (ms) for each drawn frame. */
  readonly workMs: readonly number[];
  readonly startMs: number;
  readonly endMs: number;
}

export interface Part1Input {
  readonly targetFps: number;
  readonly restDraws: number;
  readonly hasIdleClip: boolean;
  readonly startSharpness: number;
  readonly endSharpness: number;
  readonly moments: readonly MomentSamples[];
}

export interface Part1Report {
  readonly pass: boolean;
  readonly reasons: readonly string[];
  readonly slowestFps: number;
  readonly slowestMoment: string;
  readonly overBudgetRatio: number;
  readonly maxWorkMs: number;
  readonly p99WorkMs: number;
  readonly startSharpness: number;
  readonly endSharpness: number;
  readonly disturbed: boolean;
}

/** Checks that the browser is 60 Hz and (for Part 1) uses a hardware GPU. */
export function verifyBrowserEnvironment({
  rafFps,
  renderer,
  requireGpu,
}: {
  readonly rafFps: number;
  readonly renderer: string;
  readonly requireGpu: boolean;
}): { readonly ok: boolean; readonly reason?: string } {
  if (rafFps < 57 || rafFps > 63) {
    return {
      ok: false,
      reason: `Browser frame rate is ${rafFps.toFixed(1)} Hz, expected ~60 Hz.`,
    };
  }
  if (
    requireGpu &&
    (!renderer || /swiftshader|llvmpipe|software/i.test(renderer))
  ) {
    return {
      ok: false,
      reason: `Part 1 requires a hardware graphics card, got "${renderer || "unknown"}".`,
    };
  }
  return { ok: true };
}

/** Returns the minimum draw count in any 1-second window inside [startMs, endMs]. */
export function slowestOneSecond(
  draws: readonly number[],
  startMs: number,
  endMs: number,
): number {
  if (endMs - startMs < 1000) {
    return Math.round((draws.length * 1000) / Math.max(1, endMs - startMs));
  }
  let min = Number.POSITIVE_INFINITY;
  let j = 0;
  for (let t = startMs; t + 1000 <= endMs; t += 25) {
    while (j < draws.length && draws[j]! < t) j++;
    let k = j;
    while (k < draws.length && draws[k]! < t + 1000) k++;
    const count = k - j;
    if (count < min) min = count;
  }
  return min === Number.POSITIVE_INFINITY ? 0 : min;
}

/** Analyzes Part 1 samples for a single viewport. */
export function analyzePart1({
  targetFps,
  restDraws,
  hasIdleClip,
  startSharpness,
  endSharpness,
  moments,
}: Part1Input): Part1Report {
  const reasons: string[] = [];
  if (!hasIdleClip && restDraws > 0) {
    reasons.push(
      `Drew ${restDraws} pictures while at rest without an idle clip.`,
    );
  }

  let slowestFps = Number.POSITIVE_INFINITY;
  let slowestMoment = "none";
  const allWork: number[] = [];
  let disturbed = false;

  for (const { moment, draws, workMs, startMs, endMs } of moments) {
    const fps = slowestOneSecond(draws, startMs, endMs);
    if (fps < slowestFps) {
      slowestFps = fps;
      slowestMoment = moment;
    }
    for (let i = 1; i < draws.length; i++) {
      if (draws[i]! - draws[i - 1]! > 150) disturbed = true;
    }
    for (const w of workMs) allWork.push(w);
  }

  if (slowestFps === Number.POSITIVE_INFINITY) slowestFps = 0;
  if (slowestFps < targetFps - 1) {
    reasons.push(
      `Slowest second had ${slowestFps} pictures in ${slowestMoment} (required >= ${targetFps - 1}).`,
    );
  }

  const sortedWork = [...allWork].sort((a, b) => a - b);
  const overBudget = sortedWork.filter((w) => w > 16.6).length;
  const overBudgetRatio =
    sortedWork.length > 0 ? overBudget / sortedWork.length : 0;
  const maxWorkMs = sortedWork.at(-1) ?? 0;
  const p99WorkMs =
    sortedWork.length > 0
      ? sortedWork[
          Math.min(sortedWork.length - 1, Math.floor(sortedWork.length * 0.99))
        ]!
      : 0;

  if (overBudgetRatio > 0.01) {
    reasons.push(
      `${(overBudgetRatio * 100).toFixed(1)}% of pictures took over 16.6 ms (max ${maxWorkMs.toFixed(1)} ms).`,
    );
  }

  if (endSharpness < startSharpness - 1e-4) {
    reasons.push(
      `Sharpness dropped from ${startSharpness.toFixed(2)} to ${endSharpness.toFixed(2)}.`,
    );
  }

  return {
    pass: reasons.length === 0,
    reasons,
    slowestFps,
    slowestMoment,
    overBudgetRatio,
    maxWorkMs,
    p99WorkMs,
    startSharpness,
    endSharpness,
    disturbed,
  };
}

export interface Part2Report {
  readonly pass: boolean;
  readonly reasons: readonly string[];
  readonly restRatio: number;
  readonly peakRatio: number;
}

/** Analyzes Part 2 (SwiftShader pixel budget) against the 4-layer and 6-layer yardsticks. */
export function analyzePart2({
  restFps,
  restYardstickFps,
  peakFps,
  peakYardstickFps,
}: {
  readonly restFps: number;
  readonly restYardstickFps: number;
  readonly peakFps: number;
  readonly peakYardstickFps: number;
}): Part2Report {
  const reasons: string[] = [];
  const restRatio = restYardstickFps > 0 ? restFps / restYardstickFps : 0;
  const peakRatio = peakYardstickFps > 0 ? peakFps / peakYardstickFps : 0;
  if (restRatio < 0.95) {
    reasons.push(
      `At rest ${restFps.toFixed(1)} fps is under 95% of 4-layer yardstick (${restYardstickFps.toFixed(1)} fps).`,
    );
  }
  if (peakRatio < 0.95) {
    reasons.push(
      `Peak ${peakFps.toFixed(1)} fps is under 95% of 6-layer yardstick (${peakYardstickFps.toFixed(1)} fps).`,
    );
  }
  return {
    pass: reasons.length === 0,
    reasons,
    restRatio,
    peakRatio,
  };
}
