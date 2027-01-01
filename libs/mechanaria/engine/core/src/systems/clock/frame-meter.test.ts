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

  it("A1: does not let a slow short stretch vanish beside a long smooth one", () => {
    const slowShort = makeStretch(0, 400, 60, 2); // 24 due, 12 drawn -> 12 missed
    const smoothLong = makeStretch(1000, 2000, 60, 1); // 120/120 drawn
    const cmd = measureMovement([slowShort, smoothLong], {
      windowMs: 1000,
      targetFps: 60,
      browserFps: 60,
      allowedMissed: 1,
    });
    expect(cmd.passed).toBe(false);
    expect(cmd.worstWindowDraws).toBeLessThanOrEqual(48);

    const phone = measureMovement([slowShort, smoothLong], {
      windowMs: 500,
      targetFps: 60,
      browserFps: 60,
      allowedMissed: 1,
    });
    expect(phone.passed).toBe(false);
    expect(phone.worstWindowDraws).toBeLessThanOrEqual(18);
  });

  it("A6: treats a >150ms gap explained by measured frame work as slow game work, not disturbance", () => {
    // 200 ms of measured CPU work per picture, 5 ms between end and next start
    const frames = Array.from({ length: 10 }, (_, i) => ({
      startMs: i * 205,
      endMs: i * 205 + 200,
      workMs: 200,
      drawn: true,
    }));
    const stretch: MovementStretch = {
      startMs: 0,
      endMs: 2050,
      frames,
    };
    const res = measureMovement([stretch], {
      windowMs: 1000,
      targetFps: 60,
      browserFps: 60,
    });
    expect(res.disturbed).toBe(false);
    expect(res.passed).toBe(false);
    expect(res.worstWindowDraws).toBeLessThan(10);
  });

  it("B1: counts due pictures at the screen rate on 120 Hz while judging pass against 30/0.5s (or lower maxFrameRate)", () => {
    // 120 Hz phone drawing 90 fps (45/0.5s): due pictures follow 120 Hz, passes 30/0.5s bar
    const s120 = makeStretch(0, 1000, 120, 1);
    const res120 = measureMovement([s120], {
      windowMs: 500,
      targetFps: 60,
      dueFps: 120,
      browserFps: 120,
      allowedMissed: 0,
    });
    expect(res120.expectedCount).toBeGreaterThanOrEqual(118);
    expect(res120.passed).toBe(true);

    // Game capped at 40 fps: passes at 40 fps
    const s40 = makeStretch(0, 1000, 40, 1);
    const res40 = measureMovement([s40], {
      windowMs: 500,
      targetFps: 40,
      dueFps: 40,
      browserFps: 120,
      allowedMissed: 0,
    });
    expect(res40.passed).toBe(true);
    expect(res40.worstWindowDraws).toBe(20);
  });
});

describe("createFrameMeter", () => {
  it("separates discrete rest draws from continuous movement stretches when recording", () => {
    const meter = createFrameMeter();
    const stopRecord = meter.record();
    // Discrete draw at rest
    meter.onStageDraw();
    expect(meter.snapshot(200).restDraws).toBe(1);
    expect(meter.snapshot(200).stretches).toHaveLength(0);

    // Continuous movement stretch
    meter.onMovingChange(true, 1000);
    expect(meter.isMoving()).toBe(true);
    meter.onStageDraw();
    meter.onClockFrame({ startMs: 1000, endMs: 1006, moving: true });
    // Second frame with no stage draw
    meter.onClockFrame({ startMs: 1016, endMs: 1018, moving: true });
    meter.onMovingChange(false, 1033);
    expect(meter.isMoving()).toBe(false);

    const snap = meter.snapshot(1050);
    expect(snap.restDraws).toBe(1);
    expect(snap.stretches).toHaveLength(1);
    expect(snap.stretches[0]?.frames.map((f) => f.drawn)).toEqual([
      true,
      false,
    ]);
    expect(snap.stretches[0]?.frames[0]?.workMs).toBe(6);
    stopRecord();
  });

  it("B2: ends stretch on hidden, ignores hidden frames, marks hiddenDuring, and restarts on visible", () => {
    const meter = createFrameMeter();
    const stopRecord = meter.record();
    const movingEvents: boolean[] = [];
    meter.subscribeMoving((m) => movingEvents.push(m));

    meter.onMovingChange(true, 0);
    for (let i = 0; i < 15; i++) {
      meter.onStageDraw();
      meter.onClockFrame({
        startMs: i * 16,
        endMs: i * 16 + 4,
        moving: true,
      });
    }
    // Page goes hidden at 240 ms for 1.5 s
    meter.onHiddenChange(true, 240);
    for (let i = 0; i < 70; i++) {
      // Clock frames arriving while hidden must not count as undrawn due frames
      meter.onClockFrame({
        startMs: 256 + i * 16,
        endMs: 256 + i * 16 + 2,
        moving: true,
      });
    }
    // Page comes back at 1740 ms while still moving
    meter.onHiddenChange(false, 1740);
    for (let i = 0; i < 15; i++) {
      meter.onStageDraw();
      meter.onClockFrame({
        startMs: 1740 + i * 16,
        endMs: 1740 + i * 16 + 4,
        moving: true,
      });
    }
    meter.onMovingChange(false, 1980);

    const snap = meter.snapshot(2000);
    expect(snap.hiddenDuring).toBe(true);
    expect(snap.stretches).toHaveLength(2);
    expect(snap.stretches[0]?.frames.every((f) => f.drawn)).toBe(true);
    expect(snap.stretches[1]?.frames.every((f) => f.drawn)).toBe(true);
    expect(movingEvents).toEqual([true, false, true, false]);
    stopRecord();
  });

  it("D3: does not accumulate frame records unless recording is active", () => {
    const meter = createFrameMeter();
    let seenBySharpness = 0;
    meter.subscribeFrame(() => {
      seenBySharpness++;
    });
    meter.onMovingChange(true, 0);
    for (let i = 0; i < 1000; i++) {
      meter.onStageDraw();
      meter.onClockFrame({
        startMs: i * 16,
        endMs: i * 16 + 3,
        moving: true,
      });
    }
    meter.onMovingChange(false, 16_000);
    expect(seenBySharpness).toBe(1000);
    expect(meter.snapshot(16_100).stretches).toHaveLength(0);
  });
});

describe("movement that rests", () => {
  it("is movement, but keeps nothing busy", () => {
    const meter = createFrameMeter(() => 0);
    const heard: boolean[] = [];
    meter.subscribeBusy((busy) => heard.push(busy));
    meter.onMovingChange(true, 0);
    expect([meter.isMoving(), meter.isBusy()]).toEqual([true, true]);
    meter.onRestOnlyChange(true, 10);
    expect([meter.isMoving(), meter.isBusy()]).toEqual([true, false]);
    meter.onRestOnlyChange(false, 20);
    meter.onMovingChange(false, 30);
    expect(meter.isBusy()).toBe(false);
    expect(heard).toEqual([true, false, true, false]);
  });
});
