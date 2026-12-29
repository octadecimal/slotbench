import { describe, expect, it } from "vitest";
import {
  analyzePart1,
  analyzePart2,
  verifyBrowserEnvironment,
} from "./speed-metrics.ts";

function makeFrames(
  startMs: number,
  count: number,
  stepMs = 1000 / 60,
): number[] {
  return Array.from({ length: count }, (_, i) => startMs + i * stepMs);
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
    const draws = makeFrames(0, 120);
    const report = analyzePart1({
      targetFps: 60,
      restDraws: 0,
      hasIdleClip: false,
      startSharpness: 1.5,
      endSharpness: 1.5,
      moments: [
        {
          moment: "big-win",
          draws,
          workMs: draws.map(() => 4),
          startMs: 0,
          endMs: 2000,
        },
      ],
    });
    expect(report.pass).toBe(true);
    expect(report.slowestFps).toBeGreaterThanOrEqual(59);
  });

  it("fails a game that wastes 20 ms on each picture", () => {
    const draws = makeFrames(0, 120);
    const report = analyzePart1({
      targetFps: 60,
      restDraws: 0,
      hasIdleClip: false,
      startSharpness: 1.5,
      endSharpness: 1.5,
      moments: [
        {
          moment: "big-win",
          draws,
          workMs: draws.map(() => 20),
          startMs: 0,
          endMs: 2000,
        },
      ],
    });
    expect(report.pass).toBe(false);
    expect(report.reasons.join(" ")).toMatch(/16\.6 ms/);
  });

  it("fails a game whose stage draws every second picture (30 fps) and names the moment", () => {
    const draws = makeFrames(0, 60, 1000 / 30);
    const report = analyzePart1({
      targetFps: 60,
      restDraws: 0,
      hasIdleClip: false,
      startSharpness: 1.5,
      endSharpness: 1.5,
      moments: [
        {
          moment: "spin",
          draws,
          workMs: draws.map(() => 3),
          startMs: 0,
          endMs: 2000,
        },
      ],
    });
    expect(report.pass).toBe(false);
    expect(report.slowestMoment).toBe("spin");
    expect(report.slowestFps).toBeLessThan(35);
  });

  it("marks external disturbance when a frame stalls >150ms without dropping it", () => {
    const draws = [...makeFrames(0, 60), ...makeFrames(1300, 60)];
    const report = analyzePart1({
      targetFps: 60,
      restDraws: 0,
      hasIdleClip: false,
      startSharpness: 1.5,
      endSharpness: 1.5,
      moments: [
        {
          moment: "big-win",
          draws,
          workMs: draws.map(() => 3),
          startMs: 0,
          endMs: 2300,
        },
      ],
    });
    expect(report.disturbed).toBe(true);
    expect(report.pass).toBe(false);
  });
});

describe("analyzePart2", () => {
  it("fails when rest or peak falls more than 5% below the yardstick", () => {
    const fail = analyzePart2({
      restFps: 18,
      restYardstickFps: 20,
      peakFps: 15,
      peakYardstickFps: 15,
    });
    expect(fail.pass).toBe(false);
    expect(fail.reasons[0]).toMatch(/4-layer yardstick/);

    const pass = analyzePart2({
      restFps: 19.2,
      restYardstickFps: 20,
      peakFps: 14.5,
      peakYardstickFps: 15,
    });
    expect(pass.pass).toBe(true);
  });
});
