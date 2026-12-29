import type { MovementStretch } from "mechanaria-engine-core/systems/clock";
import { describe, expect, it } from "vitest";
import {
  analyzePart1,
  analyzePart2Rounds,
  exitCodeForResult,
  parsePartOption,
  targetFpsFor,
  verifyBrowserEnvironment,
} from "./speed-metrics.ts";

function makeStretch(
  startMs: number,
  durationMs: number,
  fps = 60,
  workMs = 4,
  drawEvery = 1,
): MovementStretch {
  const step = 1000 / fps;
  const count = Math.floor(durationMs / step);
  const frames = Array.from({ length: count }, (_, i) => {
    const t = startMs + i * step;
    return {
      startMs: t,
      endMs: t + workMs,
      workMs,
      drawn: i % drawEvery === 0,
    };
  });
  return { startMs, endMs: startMs + durationMs, frames };
}

describe("verifyBrowserEnvironment", () => {
  it("refuses a software renderer for Part 1", () => {
    const res = verifyBrowserEnvironment({
      rafFps: 60,
      renderer: "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device))",
      requireGpu: true,
    });
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/hardware graphics card/i);
  });

  it("refuses a browser not running at ~60 Hz", () => {
    const res = verifyBrowserEnvironment({
      rafFps: 240,
      renderer: "ANGLE (Intel, Intel(R) Graphics)",
      requireGpu: true,
    });
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/60 Hz/);
  });

  it("accepts 60 Hz with a hardware GPU", () => {
    expect(
      verifyBrowserEnvironment({
        rafFps: 60.2,
        renderer: "ANGLE (Intel, Intel(R) Graphics Direct3D11)",
        requireGpu: true,
      }).ok,
    ).toBe(true);
  });
});

const cleanRest = {
  stretches: [],
  restDraws: 0,
  totalDraws: 0,
  hiddenDuring: false,
} as const;

describe("analyzePart1", () => {
  it("passes when 60 fps, <=1% over 16.6ms, 0 rest draws, and sharpness held", () => {
    const report = analyzePart1({
      browserFps: 60,
      targetFps: 60,
      rest: cleanRest,
      startSharpness: 1.5,
      endSharpness: 1.5,
      moments: [
        { moment: "big-win", stretches: [makeStretch(0, 3000, 60, 4)] },
      ],
    });
    expect(report.status).toBe("pass");
    expect(report.pass).toBe(true);
    expect(report.slowestFps).toBeGreaterThanOrEqual(59);
    expect(report.slowestFps).toBeLessThanOrEqual(60);
  });

  it("refuses its own result if reported fps exceeds browser rate", () => {
    const report = analyzePart1({
      browserFps: 60,
      targetFps: 60,
      rest: cleanRest,
      startSharpness: 1.5,
      endSharpness: 1.5,
      moments: [{ moment: "spin", stretches: [makeStretch(0, 2000, 120, 2)] }],
    });
    expect(report.status).toBe("invalid");
    expect(report.pass).toBe(false);
    expect(report.reasons.join(" ")).toMatch(/exceeds browser rate/);
  });

  it("fails a game that wastes 20 ms on each picture", () => {
    const report = analyzePart1({
      browserFps: 60,
      targetFps: 60,
      rest: cleanRest,
      startSharpness: 1.5,
      endSharpness: 1.5,
      moments: [
        { moment: "big-win", stretches: [makeStretch(0, 3000, 60, 20)] },
      ],
    });
    expect(report.status).toBe("fail");
    expect(report.reasons.join(" ")).toMatch(/16\.6 ms/);
  });

  it("fails a game whose stage draws every second picture while page runs freely", () => {
    const report = analyzePart1({
      browserFps: 60,
      targetFps: 60,
      rest: cleanRest,
      startSharpness: 1.5,
      endSharpness: 1.5,
      moments: [
        { moment: "spin", stretches: [makeStretch(0, 2000, 60, 3, 2)] },
      ],
    });
    expect(report.status).toBe("fail");
    expect(report.slowestMoment).toBe("spin");
    expect(report.slowestFps).toBeLessThanOrEqual(30);
  });

  it("returns no-judgement when an external >150ms stall occurs", () => {
    const s1 = makeStretch(0, 1000, 60);
    const s2 = makeStretch(1300, 1000, 60);
    const report = analyzePart1({
      browserFps: 60,
      targetFps: 60,
      rest: cleanRest,
      startSharpness: 1.5,
      endSharpness: 1.5,
      moments: [
        {
          moment: "big-win",
          stretches: [
            { startMs: 0, endMs: 2300, frames: [...s1.frames, ...s2.frames] },
          ],
        },
      ],
    });
    expect(report.status).toBe("no-judgement");
    expect(report.disturbed).toBe(true);
    expect(report.pass).toBe(false);
  });
  it("A1: fails when a slow short stretch appears alongside a smooth long stretch", () => {
    const report = analyzePart1({
      browserFps: 60,
      targetFps: 60,
      rest: { stretches: [], restDraws: 0, totalDraws: 0, hiddenDuring: false },
      startSharpness: 1.5,
      endSharpness: 1.5,
      moments: [
        {
          moment: "big-win",
          stretches: [
            makeStretch(0, 400, 60, 4, 2), // 12 missed in 400 ms
            makeStretch(1000, 2000, 60, 4, 1), // smooth 2 s
          ],
        },
      ],
    });
    expect(report.status).toBe("fail");
    expect(report.slowestFps).toBeLessThanOrEqual(48);
  });

  it("A6: fails (not no-judgement) when 200 ms work per picture causes >150 ms frame spacing", () => {
    const frames = Array.from({ length: 10 }, (_, i) => ({
      startMs: i * 205,
      endMs: i * 205 + 200,
      workMs: 200,
      drawn: true,
    }));
    const report = analyzePart1({
      browserFps: 60,
      targetFps: 60,
      rest: { stretches: [], restDraws: 0, totalDraws: 0, hiddenDuring: false },
      startSharpness: 1.5,
      endSharpness: 1.5,
      moments: [
        {
          moment: "big-win",
          stretches: [{ startMs: 0, endMs: 2050, frames }],
        },
      ],
    });
    expect(report.status).toBe("fail");
    expect(report.disturbed).toBe(false);
  });

  it("A6 + Fault 3: hidden or disturbed in all 3 attempts is no-judgement with exit code 1, and hidden rest is caught", () => {
    const s1 = makeStretch(0, 1000, 60);
    const s2 = makeStretch(1300, 1000, 60);
    const disturbed3 = analyzePart1({
      browserFps: 60,
      targetFps: 60,
      rest: { stretches: [], restDraws: 0, totalDraws: 0, hiddenDuring: false },
      startSharpness: 1.5,
      endSharpness: 1.5,
      moments: [
        {
          moment: "big-win",
          attempts: 3,
          stretches: [
            { startMs: 0, endMs: 2300, frames: [...s1.frames, ...s2.frames] },
          ],
        },
      ],
    });
    expect(disturbed3.status).toBe("no-judgement");
    expect(disturbed3.exhaustedRetries).toBe(true);
    expect(
      exitCodeForResult(disturbed3.status, disturbed3.exhaustedRetries),
    ).toBe(1);
    expect(disturbed3.reasons.join(" ")).toMatch(/all 3 attempts/i);

    const disturbed1 = analyzePart1({
      browserFps: 60,
      targetFps: 60,
      rest: { stretches: [], restDraws: 0, totalDraws: 0, hiddenDuring: false },
      startSharpness: 1.5,
      endSharpness: 1.5,
      moments: [
        {
          moment: "big-win",
          attempts: 1,
          stretches: [
            { startMs: 0, endMs: 2300, frames: [...s1.frames, ...s2.frames] },
          ],
        },
      ],
    });
    expect(disturbed1.status).toBe("no-judgement");
    expect(disturbed1.exhaustedRetries).toBe(false);
    expect(
      exitCodeForResult(disturbed1.status, disturbed1.exhaustedRetries),
    ).toBe(2);

    const hidden3 = analyzePart1({
      browserFps: 60,
      targetFps: 60,
      rest: { stretches: [], restDraws: 0, totalDraws: 0, hiddenDuring: false },
      startSharpness: 1.5,
      endSharpness: 1.5,
      moments: [
        {
          moment: "big-win",
          hiddenDuring: true,
          attempts: 3,
          stretches: [makeStretch(0, 2000, 60, 4)],
        },
      ],
    });
    expect(hidden3.status).toBe("no-judgement");
    expect(hidden3.exhaustedRetries).toBe(true);
    expect(exitCodeForResult(hidden3.status, hidden3.exhaustedRetries)).toBe(1);
    expect(hidden3.reasons.join(" ")).toMatch(/hidden.*all 3 attempts/i);

    const hiddenRest = analyzePart1({
      browserFps: 60,
      targetFps: 60,
      rest: { stretches: [], restDraws: 0, totalDraws: 0, hiddenDuring: true },
      restAttempts: 3,
      startSharpness: 1.5,
      endSharpness: 1.5,
      moments: [{ moment: "spin", stretches: [makeStretch(0, 2000, 60, 4)] }],
    });
    expect(hiddenRest.status).toBe("no-judgement");
    expect(hiddenRest.exhaustedRetries).toBe(true);
    expect(
      exitCodeForResult(hiddenRest.status, hiddenRest.exhaustedRetries),
    ).toBe(1);
    expect(hiddenRest.pass).toBe(false);
    expect(hiddenRest.reasons.join(" ")).toMatch(/rest.*hidden/i);
  });

  it("Fault 7: fails when idle movement at rest is slow, and respects maxFrameRate < 60", () => {
    const slowRest = analyzePart1({
      browserFps: 60,
      targetFps: 60,
      rest: {
        stretches: [makeStretch(0, 3000, 60, 4, 2)], // 30 fps at rest while moving!
        restDraws: 0,
        totalDraws: 90,
        hiddenDuring: false,
      },
      startSharpness: 1.5,
      endSharpness: 1.5,
      moments: [{ moment: "spin", stretches: [makeStretch(0, 2000, 60, 4)] }],
    });
    expect(slowRest.status).toBe("fail");
    expect(slowRest.reasons.join(" ")).toMatch(/Idle movement at rest fell/i);

    // Target respects maxFrameRate < 60 (never fixed at 60)
    expect(targetFpsFor(45)).toBe(45);
    expect(targetFpsFor(120)).toBe(60);
    expect(targetFpsFor(undefined)).toBe(60);

    const capped45 = analyzePart1({
      browserFps: 60,
      targetFps: targetFpsFor(45),
      rest: cleanRest,
      startSharpness: 1.5,
      endSharpness: 1.5,
      moments: [{ moment: "spin", stretches: [makeStretch(0, 2000, 45, 4)] }],
    });
    expect(capped45.status).toBe("pass");
  });

  it("Fault 8: parsePartOption rejects unknown --part values naming allowed options", () => {
    expect(parsePartOption(undefined)).toBe("all");
    expect(parsePartOption("1")).toBe("1");
    expect(parsePartOption("2")).toBe("2");
    expect(() => parsePartOption("3")).toThrow(/Allowed values: 1, 2/);
    expect(() => parsePartOption("bogus")).toThrow(/Allowed values: 1, 2/);
  });

  it("B1 + F6: fails on rest draws with nothing moving, allows smooth idle movement at rest, fails on sharpness drop", () => {
    const restFail = analyzePart1({
      browserFps: 60,
      targetFps: 60,
      rest: { stretches: [], restDraws: 2, totalDraws: 2, hiddenDuring: false },
      startSharpness: 1.5,
      endSharpness: 1.5,
      moments: [{ moment: "spin", stretches: [makeStretch(0, 2000, 60, 4)] }],
    });
    expect(restFail.status).toBe("fail");
    expect(restFail.reasons.join(" ")).toMatch(/at rest/i);

    const idleOk = analyzePart1({
      browserFps: 60,
      targetFps: 60,
      rest: {
        stretches: [makeStretch(0, 5000, 60, 4)],
        restDraws: 0,
        totalDraws: 300,
        hiddenDuring: false,
      },
      startSharpness: 1.5,
      endSharpness: 1.5,
      moments: [{ moment: "spin", stretches: [makeStretch(0, 2000, 60, 4)] }],
    });
    expect(idleOk.status).toBe("pass");

    const sharpFail = analyzePart1({
      browserFps: 60,
      targetFps: 60,
      rest: { stretches: [], restDraws: 0, totalDraws: 0, hiddenDuring: false },
      startSharpness: 1.5,
      endSharpness: 1.2,
      moments: [{ moment: "spin", stretches: [makeStretch(0, 2000, 60, 4)] }],
    });
    expect(sharpFail.status).toBe("fail");
    expect(sharpFail.reasons.join(" ")).toMatch(/Sharpness dropped/);
  });

  it("A7 + F6: checks drift per round (not medians), rejects 6-layer drift and 6-layer budget misses", () => {
    // 20->10, 20->30, 20->20 has median 20->20, but rounds 1 and 2 drifted > 5%!
    const oppositeDrift = analyzePart2Rounds([
      {
        before4Fps: 20,
        after4Fps: 10,
        restFps: 20,
        before6Fps: 15,
        after6Fps: 15,
        peakFps: 15,
      },
      {
        before4Fps: 20,
        after4Fps: 30,
        restFps: 20,
        before6Fps: 15,
        after6Fps: 15,
        peakFps: 15,
      },
      {
        before4Fps: 20,
        after4Fps: 20,
        restFps: 20,
        before6Fps: 15,
        after6Fps: 15,
        peakFps: 15,
      },
    ]);
    expect(oppositeDrift.status).toBe("no-judgement");

    // 6-layer drift alone (> 5%) discards the round -> fewer than 3 good rounds -> no-judgement
    const sixDrift = analyzePart2Rounds([
      {
        before4Fps: 40,
        after4Fps: 40,
        restFps: 40,
        before6Fps: 30,
        after6Fps: 24,
        peakFps: 30,
      },
      {
        before4Fps: 40,
        after4Fps: 40,
        restFps: 40,
        before6Fps: 30,
        after6Fps: 30,
        peakFps: 30,
      },
      {
        before4Fps: 40,
        after4Fps: 40,
        restFps: 40,
        before6Fps: 30,
        after6Fps: 30,
        peakFps: 30,
      },
    ]);
    expect(sixDrift.status).toBe("no-judgement");

    // 3 good rounds + 1 drifted round: discards drifted round and decides on the 3 good ones
    const recovered = analyzePart2Rounds([
      {
        before4Fps: 20,
        after4Fps: 10,
        restFps: 15,
        before6Fps: 15,
        after6Fps: 15,
        peakFps: 10,
      },
      {
        before4Fps: 40,
        after4Fps: 40,
        restFps: 39,
        before6Fps: 30,
        after6Fps: 30,
        peakFps: 29,
      },
      {
        before4Fps: 40,
        after4Fps: 41,
        restFps: 39,
        before6Fps: 30,
        after6Fps: 30,
        peakFps: 29,
      },
      {
        before4Fps: 40,
        after4Fps: 39,
        restFps: 39,
        before6Fps: 30,
        after6Fps: 30,
        peakFps: 29,
      },
    ]);
    expect(recovered.status).toBe("pass");

    // 6-layer budget failure when 4-layer passes
    const sixBudgetFail = analyzePart2Rounds([
      {
        before4Fps: 40,
        after4Fps: 40,
        restFps: 40,
        before6Fps: 30,
        after6Fps: 30,
        peakFps: 26,
      },
      {
        before4Fps: 40,
        after4Fps: 40,
        restFps: 40,
        before6Fps: 30,
        after6Fps: 30,
        peakFps: 26,
      },
      {
        before4Fps: 40,
        after4Fps: 40,
        restFps: 40,
        before6Fps: 30,
        after6Fps: 30,
        peakFps: 26,
      },
    ]);
    expect(sixBudgetFail.status).toBe("fail");
    expect(sixBudgetFail.reasons.join(" ")).toMatch(/6-layer yardstick/);
  });
});

describe("analyzePart2Rounds", () => {
  it("fails when median rest or peak is >5% below yardstick", () => {
    const fail = analyzePart2Rounds([
      {
        before4Fps: 40,
        after4Fps: 40,
        restFps: 35,
        before6Fps: 30,
        after6Fps: 30,
        peakFps: 30,
      },
      {
        before4Fps: 41,
        after4Fps: 40,
        restFps: 36,
        before6Fps: 31,
        after6Fps: 30,
        peakFps: 30,
      },
      {
        before4Fps: 39,
        after4Fps: 40,
        restFps: 35,
        before6Fps: 29,
        after6Fps: 30,
        peakFps: 30,
      },
    ]);
    expect(fail.status).toBe("fail");
    expect(fail.reasons[0]).toMatch(/4-layer yardstick/);

    const pass = analyzePart2Rounds([
      {
        before4Fps: 40,
        after4Fps: 40,
        restFps: 39,
        before6Fps: 30,
        after6Fps: 30,
        peakFps: 29,
      },
      {
        before4Fps: 41,
        after4Fps: 40,
        restFps: 40,
        before6Fps: 31,
        after6Fps: 30,
        peakFps: 30,
      },
      {
        before4Fps: 39,
        after4Fps: 40,
        restFps: 38.5,
        before6Fps: 29,
        after6Fps: 30,
        peakFps: 29,
      },
    ]);
    expect(pass.status).toBe("pass");
  });

  it("returns no-judgement when before/after yardstick drifts by more than 5%", () => {
    const res = analyzePart2Rounds([
      {
        before4Fps: 40,
        after4Fps: 36,
        restFps: 39,
        before6Fps: 30,
        after6Fps: 30,
        peakFps: 29,
      },
      {
        before4Fps: 40,
        after4Fps: 36,
        restFps: 39,
        before6Fps: 30,
        after6Fps: 30,
        peakFps: 29,
      },
      {
        before4Fps: 40,
        after4Fps: 36,
        restFps: 39,
        before6Fps: 30,
        after6Fps: 30,
        peakFps: 29,
      },
    ]);
    expect(res.status).toBe("no-judgement");
    expect(res.reasons[0]).toMatch(/drifted/);
  });
});
