import {
  measureMovement,
  type MovementStretch,
} from "mechanaria-engine-core/systems/clock";

export type CheckStatus = "pass" | "fail" | "no-judgement" | "invalid";

export interface MomentStretches {
  readonly moment: string;
  readonly stretches: readonly MovementStretch[];
}

export interface MomentReport {
  readonly moment: string;
  readonly durationMs: number;
  readonly drawnCount: number;
  readonly expectedCount: number;
  readonly missedCount: number;
  readonly worstWindowDraws: number;
  readonly worstWindowFps: number;
  readonly hasFullWindow: boolean;
  readonly disturbed: boolean;
}

export interface Part1Input {
  readonly browserFps: number;
  readonly targetFps: number;
  readonly restDraws: number;
  readonly hasIdleClip: boolean;
  readonly startSharpness: number;
  readonly endSharpness: number;
  readonly moments: readonly MomentStretches[];
}

export interface Part1Report {
  readonly status: CheckStatus;
  readonly pass: boolean;
  readonly reasons: readonly string[];
  readonly momentReports: readonly MomentReport[];
  readonly slowestFps: number;
  readonly slowestMoment: string;
  readonly totalSamples: number;
  readonly overBudgetRatio: number;
  readonly maxWorkMs: number;
  readonly p99WorkMs: number;
  readonly startSharpness: number;
  readonly endSharpness: number;
  readonly disturbed: boolean;
}

/** Checks that the browser is ~60 Hz and (for Part 1) uses a hardware GPU. */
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

/** Analyzes Part 1 movement stretches for a single viewport. */
export function analyzePart1({
  browserFps,
  targetFps,
  restDraws,
  hasIdleClip,
  startSharpness,
  endSharpness,
  moments,
}: Part1Input): Part1Report {
  const reasons: string[] = [];
  const momentReports: MomentReport[] = [];
  let slowestFps = Number.POSITIVE_INFINITY;
  let slowestMoment = "none";
  const allWork: number[] = [];
  let disturbed = false;
  let impossible = false;

  if (!hasIdleClip && restDraws > 0) {
    reasons.push(
      `Drew ${restDraws} pictures while at rest without an idle clip.`,
    );
  }

  for (const { moment, stretches } of moments) {
    const summary = measureMovement(stretches, {
      windowMs: 1000,
      targetFps,
      browserFps,
    });
    momentReports.push({
      moment,
      durationMs: summary.durationMs,
      drawnCount: summary.drawnCount,
      expectedCount: summary.expectedCount,
      missedCount: summary.missedCount,
      worstWindowDraws: summary.worstWindowDraws,
      worstWindowFps: summary.worstWindowFps,
      hasFullWindow: summary.hasFullWindow,
      disturbed: summary.disturbed,
    });

    if (summary.impossibleRate) {
      impossible = true;
      reasons.push(
        `Invalid measurement in ${moment}: ${summary.worstWindowFps.toFixed(1)} fps exceeds browser rate ${browserFps.toFixed(1)} Hz.`,
      );
    }
    if (summary.disturbed) {
      disturbed = true;
      reasons.push(
        `External disturbance (>150 ms stall) detected during ${moment}; run again.`,
      );
    }
    if (summary.durationMs === 0) {
      reasons.push(`No movement recorded during ${moment}.`);
    } else if (summary.worstWindowFps < slowestFps) {
      slowestFps = summary.worstWindowFps;
      slowestMoment = moment;
    }

    if (summary.hasFullWindow && summary.worstWindowDraws < targetFps - 1) {
      reasons.push(
        `Slowest second in ${moment} drew ${summary.worstWindowDraws} pictures (required >= ${targetFps - 1}).`,
      );
    } else if (!summary.hasFullWindow && summary.missedCount > 1) {
      reasons.push(
        `Short stretch in ${moment} (${Math.round(summary.durationMs)} ms) missed ${summary.missedCount} pictures (required <= 1).`,
      );
    }

    for (const w of summary.workMs) allWork.push(w);
  }

  if (slowestFps === Number.POSITIVE_INFINITY) slowestFps = 0;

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
      `${(overBudgetRatio * 100).toFixed(1)}% of pictures took over 16.6 ms (p99 ${p99WorkMs.toFixed(1)} ms, max ${maxWorkMs.toFixed(1)} ms, n=${sortedWork.length}).`,
    );
  }

  if (endSharpness < startSharpness - 1e-4) {
    reasons.push(
      `Sharpness dropped from ${startSharpness.toFixed(2)} to ${endSharpness.toFixed(2)}.`,
    );
  }

  const status: CheckStatus = impossible
    ? "invalid"
    : disturbed
      ? "no-judgement"
      : reasons.length === 0
        ? "pass"
        : "fail";

  return {
    status,
    pass: status === "pass",
    reasons,
    momentReports,
    slowestFps,
    slowestMoment,
    totalSamples: sortedWork.length,
    overBudgetRatio,
    maxWorkMs,
    p99WorkMs,
    startSharpness,
    endSharpness,
    disturbed,
  };
}

export interface Part2RoundSample {
  readonly before4Fps: number;
  readonly after4Fps: number;
  readonly restFps: number;
  readonly before6Fps: number;
  readonly after6Fps: number;
  readonly peakFps: number;
}

export interface Spread {
  readonly median: number;
  readonly min: number;
  readonly max: number;
}

export interface Part2Report {
  readonly status: CheckStatus;
  readonly pass: boolean;
  readonly reasons: readonly string[];
  readonly restGame: Spread;
  readonly restYardstick: Spread;
  readonly peakGame: Spread;
  readonly peakYardstick: Spread;
  readonly restRatio: number;
  readonly peakRatio: number;
}

function summarizeSpread(values: readonly number[]): Spread {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return { median: 0, min: 0, max: 0 };
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1
      ? sorted[mid]!
      : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return { median, min: sorted[0]!, max: sorted.at(-1)! };
}

function driftRatio(before: number, after: number): number {
  const hi = Math.max(before, after);
  return hi > 0 ? Math.abs(after - before) / hi : 0;
}

/**
 * Analyzes 3 rounds of Part 2 (`yardstick -> game -> yardstick`).
 * Marks `"no-judgement"` if any round's before/after yardstick drifts by >5%.
 */
export function analyzePart2Rounds(
  rounds: readonly Part2RoundSample[],
): Part2Report {
  const reasons: string[] = [];
  let drifted = false;

  const before4Med = summarizeSpread(rounds.map((r) => r.before4Fps)).median;
  const after4Med = summarizeSpread(rounds.map((r) => r.after4Fps)).median;
  const before6Med = summarizeSpread(rounds.map((r) => r.before6Fps)).median;
  const after6Med = summarizeSpread(rounds.map((r) => r.after6Fps)).median;

  const d4 = driftRatio(before4Med, after4Med);
  const d6 = driftRatio(before6Med, after6Med);
  if (d4 > 0.05) {
    drifted = true;
    reasons.push(
      `4-layer yardstick drifted ${(d4 * 100).toFixed(1)}% (${before4Med.toFixed(1)} -> ${after4Med.toFixed(1)} fps); no judgement.`,
    );
  }
  if (d6 > 0.05) {
    drifted = true;
    reasons.push(
      `6-layer yardstick drifted ${(d6 * 100).toFixed(1)}% (${before6Med.toFixed(1)} -> ${after6Med.toFixed(1)} fps); no judgement.`,
    );
  }

  const restGame = summarizeSpread(rounds.map((r) => r.restFps));
  const restYardstick = summarizeSpread(
    rounds.map((r) => (r.before4Fps + r.after4Fps) / 2),
  );
  const peakGame = summarizeSpread(rounds.map((r) => r.peakFps));
  const peakYardstick = summarizeSpread(
    rounds.map((r) => (r.before6Fps + r.after6Fps) / 2),
  );

  const restRatio =
    restYardstick.median > 0 ? restGame.median / restYardstick.median : 0;
  const peakRatio =
    peakYardstick.median > 0 ? peakGame.median / peakYardstick.median : 0;

  if (restRatio < 0.95) {
    reasons.push(
      `At rest ${restGame.median.toFixed(1)} fps is under 95% of 4-layer yardstick (${restYardstick.median.toFixed(1)} fps).`,
    );
  }
  if (peakRatio < 0.95) {
    reasons.push(
      `Most expensive second ${peakGame.median.toFixed(1)} fps is under 95% of 6-layer yardstick (${peakYardstick.median.toFixed(1)} fps).`,
    );
  }

  const status: CheckStatus = drifted
    ? "no-judgement"
    : reasons.length === 0
      ? "pass"
      : "fail";

  return {
    status,
    pass: status === "pass",
    reasons,
    restGame,
    restYardstick,
    peakGame,
    peakYardstick,
    restRatio,
    peakRatio,
  };
}
