import type { MovementStretch } from "mechanaria-engine-core/systems/clock";
import { describe, expect, it } from "vitest";
import {
  analyzePart1,
  analyzePart2Rounds,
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

describe("analyzePart1", () => {
  it("passes when 60 fps, <=1% over 16.6ms, 0 rest draws, and sharpness held", () => {
    const report = analyzePart1({
      browserFps: 60,
      targetFps: 60,
      restDraws: 0,
      hasIdleClip: false,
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
      restDraws: 0,
      hasIdleClip: false,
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
      restDraws: 0,
      hasIdleClip: false,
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
      restDraws: 0,
      hasIdleClip: false,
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
      restDraws: 0,
      hasIdleClip: false,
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
