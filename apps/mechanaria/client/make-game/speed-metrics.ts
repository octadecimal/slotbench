import {
  measureMovement,
  type MeterSnapshot,
  type MovementStretch,
} from "mechanaria-engine-core/systems/clock";

export type CheckStatus = "pass" | "fail" | "no-judgement" | "invalid";

/** Target pictures per second for Part 1: 60 or the game's `maxFrameRate`, whichever is lower. */
export function targetFpsFor(maxFrameRate: number | undefined): number {
  return maxFrameRate !== undefined ? Math.min(60, maxFrameRate) : 60;
}

/** Validates `--part` CLI option, throwing an error naming allowed values on unknown input. */
export function parsePartOption(part: string | undefined): "all" | "1" | "2" {
  if (part === undefined) return "all";
  if (part === "1" || part === "2") return part;
  throw new Error(`Unknown --part value "${part}". Allowed values: 1, 2.`);
}

/** Maps a check outcome to its CLI exit code (exhausted hidden/disturbed retries exit 1). */
export function exitCodeForResult(
  status: CheckStatus,
  exhaustedRetries = false,
): number {
  if (status === "pass") return 0;
  if (status === "no-judgement") return exhaustedRetries ? 1 : 2;
  return 1;
}

export interface MomentStretches {
  readonly moment: string;
  readonly stretches: readonly MovementStretch[];
  /** True if the page was hidden during this moment. */
  readonly hiddenDuring?: boolean;
  /** Number of attempts taken for this moment (1..3 when retried after disturbance/hide). */
  readonly attempts?: number;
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
  readonly passed: boolean;
  readonly disturbed: boolean;
  readonly attempts: number;
}

export interface Part1Input {
  readonly browserFps: number;
  /** Target pictures per second: 60 or the game's `maxFrameRate`, whichever is lower. */
  readonly targetFps: number;
  /** Snapshot recorded during the 5 s rest window. Movement comes from the meter. */
  readonly rest: MeterSnapshot;
  /** Number of attempts taken for the rest window (1..3 when retried after disturbance/hide). */
  readonly restAttempts?: number;
  readonly startSharpness: number;
  readonly endSharpness: number;
  readonly moments: readonly MomentStretches[];
}

export interface Part1Report {
  readonly status: CheckStatus;
  readonly pass: boolean;
  readonly exhaustedRetries: boolean;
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
  rest,
  restAttempts = 1,
  startSharpness,
  endSharpness,
  moments,
}: Part1Input): Part1Report {
  const reasons: string[] = [];
  const momentReports: MomentReport[] = [];
  let slowestFps = Number.POSITIVE_INFINITY;
  let slowestMoment = "none";
  const allWork: number[] = [];
  let disturbedUnresolved = false;
  let exhaustedRetries = false;
  let impossible = false;

  if (rest.restDraws > 0) {
    reasons.push(
      `Drew ${rest.restDraws} pictures while at rest with nothing moving.`,
    );
  }
  let restDisturbed = false;
  if (rest.stretches.length > 0) {
    const restSummary = measureMovement(rest.stretches, {
      windowMs: 1000,
      targetFps,
      dueFps: targetFps,
      browserFps,
      allowedMissed: 1,
    });
    restDisturbed = restSummary.disturbed;
    if (restSummary.impossibleRate) {
      impossible = true;
      reasons.push(
        `Invalid measurement at rest: ${restSummary.worstWindowFps.toFixed(1)} fps exceeds browser rate ${browserFps.toFixed(1)} Hz.`,
      );
    }
    if (!restSummary.passed && !rest.hiddenDuring && !restSummary.disturbed) {
      reasons.push(
        `Idle movement at rest fell to ${restSummary.worstWindowDraws} pictures/s (required >= ${targetFps - 1}).`,
      );
    }
    for (const w of restSummary.workMs) allWork.push(w);
  }
  if (rest.hiddenDuring || restDisturbed) {
    disturbedUnresolved = true;
    const cause = rest.hiddenDuring
      ? "hidden"
      : "disturbed (>150 ms unexplained stall)";
    if (restAttempts >= 3) {
      exhaustedRetries = true;
      reasons.push(
        `Rest window was ${cause} on all 3 attempts (no judgement).`,
      );
    } else {
      reasons.push(`Rest window was ${cause}; run again.`);
    }
  }

  for (const {
    moment,
    stretches,
    hiddenDuring = false,
    attempts = 1,
  } of moments) {
    const summary = measureMovement(stretches, {
      windowMs: 1000,
      targetFps,
      dueFps: targetFps,
      browserFps,
      allowedMissed: 1,
    });
    const momentDisturbed = summary.disturbed || hiddenDuring;
    momentReports.push({
      moment,
      durationMs: summary.durationMs,
      drawnCount: summary.drawnCount,
      expectedCount: summary.expectedCount,
      missedCount: summary.missedCount,
      worstWindowDraws: summary.worstWindowDraws,
      worstWindowFps: summary.worstWindowFps,
      hasFullWindow: summary.hasFullWindow,
      passed: summary.passed && !momentDisturbed,
      disturbed: momentDisturbed,
      attempts,
    });

    if (summary.impossibleRate) {
      impossible = true;
      reasons.push(
        `Invalid measurement in ${moment}: ${summary.worstWindowFps.toFixed(1)} fps exceeds browser rate ${browserFps.toFixed(1)} Hz.`,
      );
    }
    if (momentDisturbed) {
      disturbedUnresolved = true;
      const cause = hiddenDuring
        ? "hidden"
        : "disturbed (>150 ms unexplained stall)";
      if (attempts >= 3) {
        exhaustedRetries = true;
        reasons.push(
          `Moment "${moment}" was ${cause} on all 3 attempts (no judgement).`,
        );
      } else {
        reasons.push(
          `External ${hiddenDuring ? "page hide" : "disturbance (>150 ms unexplained stall)"} detected during ${moment}; run again.`,
        );
      }
    }
    if (summary.durationMs === 0) {
      if (!momentDisturbed) {
        reasons.push(`No movement recorded during ${moment}.`);
      }
    } else if (summary.worstWindowFps < slowestFps) {
      slowestFps = summary.worstWindowFps;
      slowestMoment = moment;
    }

    if (
      summary.durationMs > 0 &&
      !summary.passed &&
      !summary.impossibleRate &&
      !momentDisturbed
    ) {
      reasons.push(
        `Slowest stretch in ${moment} drew ${summary.worstWindowDraws} equivalent pictures/s (required >= ${targetFps - 1}, missed ${summary.missedCount}).`,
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
    : disturbedUnresolved
      ? "no-judgement"
      : reasons.length === 0
        ? "pass"
        : "fail";

  return {
    status,
    pass: status === "pass",
    exhaustedRetries,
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
    disturbed:
      disturbedUnresolved || momentReports.some((report) => report.disturbed),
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
  readonly goodRounds: number;
  readonly discardedRounds: number;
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

/** True when both 4-layer and 6-layer yardsticks stayed within `maxDrift` (5%) for this round. */
export function isRoundWithinDrift(
  round: Part2RoundSample,
  maxDrift = 0.05,
): boolean {
  return (
    driftRatio(round.before4Fps, round.after4Fps) <= maxDrift &&
    driftRatio(round.before6Fps, round.after6Fps) <= maxDrift
  );
}

/**
 * Analyzes Part 2 rounds (`yardstick -> game -> yardstick`).
 * Checks before/after drift (5%) per round for both 4-layer and 6-layer yardsticks,
 * discarding drifted rounds. Three good rounds decide; fewer yields `"no-judgement"`.
 */
export function analyzePart2Rounds(
  rounds: readonly Part2RoundSample[],
): Part2Report {
  const reasons: string[] = [];
  const good = rounds.filter((r) => isRoundWithinDrift(r));
  const discardedRounds = rounds.length - good.length;

  const judged = good.length > 0 ? good.slice(0, 3) : rounds;
  const restGame = summarizeSpread(judged.map((r) => r.restFps));
  const restYardstick = summarizeSpread(
    judged.map((r) => (r.before4Fps + r.after4Fps) / 2),
  );
  const peakGame = summarizeSpread(judged.map((r) => r.peakFps));
  const peakYardstick = summarizeSpread(
    judged.map((r) => (r.before6Fps + r.after6Fps) / 2),
  );

  const restRatio =
    restYardstick.median > 0 ? restGame.median / restYardstick.median : 0;
  const peakRatio =
    peakYardstick.median > 0 ? peakGame.median / peakYardstick.median : 0;

  if (good.length < 3) {
    reasons.push(
      `Only ${good.length} of ${rounds.length} Part 2 rounds stayed within 5% yardstick drift (${discardedRounds} drifted > 5% and discarded); need 3 good rounds for a judgement.`,
    );
    return {
      status: "no-judgement",
      pass: false,
      reasons,
      goodRounds: good.length,
      discardedRounds,
      restGame,
      restYardstick,
      peakGame,
      peakYardstick,
      restRatio,
      peakRatio,
    };
  }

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

  const status: CheckStatus = reasons.length === 0 ? "pass" : "fail";

  return {
    status,
    pass: status === "pass",
    reasons,
    goodRounds: good.length,
    discardedRounds,
    restGame,
    restYardstick,
    peakGame,
    peakYardstick,
    restRatio,
    peakRatio,
  };
}
