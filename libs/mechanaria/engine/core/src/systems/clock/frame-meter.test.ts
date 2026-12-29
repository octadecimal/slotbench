import { describe, expect, it } from "vitest";
import {
  createFrameMeter,
  measureMovement,
  slidingMinInWindow,
  type MovementStretch,
} from "./frame-meter.ts";

function makeStretch(
  startMs: number,
  durationMs: number,
  fps: number,
  drawEvery = 1,
  workMs = 4,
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

describe("slidingMinInWindow", () => {
  it("finds the exact minimum wherever a 500 ms window begins", () => {
    // 30 frames in [0, 500), then a 250ms gap, then 30 frames in [750, 1250)
    const step = 500 / 30;
    const times = [
      ...Array.from({ length: 30 }, (_, i) => i * step),
      ...Array.from({ length: 30 }, (_, i) => 750 + i * step),
    ];
    // The last frame of the first burst is at 483.33 ms and the next burst starts at 750 ms
    // (a 266.67 ms = 16-frame gap), so the tightest 500 ms window holds only 14 frames.
    const min = slidingMinInWindow(times, 0, 1250, 500);
    expect(min).toBe(14);
  });

  it("returns undefined when stretch is shorter than window", () => {
    expect(slidingMinInWindow([100, 113], 100, 113, 1000)).toBeUndefined();
  });
});

describe("measureMovement", () => {
  it("never scales a short stretch up above the browser rate (A1)", () => {
    const stretch: MovementStretch = {
      startMs: 100,
      endMs: 113,
      frames: [
        { startMs: 100, endMs: 102, workMs: 2, drawn: true },
        { startMs: 113, endMs: 115, workMs: 2, drawn: true },
      ],
    };
    const res = measureMovement([stretch], {
      windowMs: 1000,
      targetFps: 60,
      browserFps: 60,
    });
    expect(res.worstWindowFps).toBeLessThanOrEqual(60);
    expect(res.impossibleRate).toBe(false);
  });

  it("flags impossibleRate if a stretch somehow claims more frames than browserFps", () => {
    const stretch = makeStretch(0, 1500, 120);
    const res = measureMovement([stretch], {
      windowMs: 1000,
      targetFps: 60,
      browserFps: 60,
    });
    expect(res.impossibleRate).toBe(true);
  });

  it("counts undrawn due frames as missed when stage draws every second picture", () => {
    const stretch = makeStretch(0, 2000, 60, 2);
    const res = measureMovement([stretch], {
      windowMs: 1000,
      targetFps: 60,
      browserFps: 60,
    });
    expect(res.drawnCount).toBe(60);
    expect(res.missedCount).toBe(60);
    expect(res.worstWindowDraws).toBeLessThanOrEqual(30);
  });

  it("ignores static holds between movement stretches", () => {
    const s1 = makeStretch(0, 1500, 60);
    // 2500ms static hold between 1500 and 4000 (no movement stretch)
    const s2 = makeStretch(4000, 1500, 60);
    const res = measureMovement([s1, s2], {
      windowMs: 1000,
      targetFps: 60,
      browserFps: 60,
    });
    expect(res.worstWindowDraws).toBeGreaterThanOrEqual(59);
    expect(res.disturbed).toBe(false);
  });

  it("flags a >150ms gap inside a movement stretch as disturbed", () => {
    const s1 = makeStretch(0, 1000, 60);
    const s2 = makeStretch(1300, 1000, 60);
    const combined: MovementStretch = {
      startMs: 0,
      endMs: 2300,
      frames: [...s1.frames, ...s2.frames],
    };
    const res = measureMovement([combined], {
      windowMs: 1000,
      targetFps: 60,
      browserFps: 60,
    });
    expect(res.disturbed).toBe(true);
  });
});

describe("createFrameMeter", () => {
  it("separates discrete rest draws from continuous movement stretches", () => {
    const meter = createFrameMeter();
    // Discrete draw at rest
    meter.onStageDraw();
    expect(meter.snapshot(200).restDraws).toBe(1);
    expect(meter.snapshot(200).stretches).toHaveLength(0);

    // Continuous movement stretch
    meter.onMovingChange(true, 1000);
    meter.onStageDraw();
    meter.onClockFrame({ startMs: 1000, endMs: 1006, moving: true });
    // Second frame with no stage draw
    meter.onClockFrame({ startMs: 1016, endMs: 1018, moving: true });
    meter.onMovingChange(false, 1033);

    const snap = meter.snapshot(1050);
    expect(snap.restDraws).toBe(1);
    expect(snap.stretches).toHaveLength(1);
    expect(snap.stretches[0]?.frames.map((f) => f.drawn)).toEqual([
      true,
      false,
    ]);
    expect(snap.stretches[0]?.frames[0]?.workMs).toBe(6);
  });
});
