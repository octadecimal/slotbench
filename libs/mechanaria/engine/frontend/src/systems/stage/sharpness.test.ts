import { describe, expect, it } from "vitest";
import { computeResolution, createSharpnessController } from "./sharpness.ts";

describe("computeResolution", () => {
  it("caps phone sharpness at 1.5 and total points at 1.75M by default", () => {
    const r = computeResolution({
      width: 412,
      height: 892,
      dpr: 3.5,
      fitScale: 412 / 1600,
      coarsePointer: true,
    });
    expect(412 * 892 * r * r).toBeLessThanOrEqual(1_750_005);
    expect(r * (412 / 1600)).toBeLessThanOrEqual(1.5001);
  });

  it("caps desktop sharpness at 2.5 and total points at 5M by default", () => {
    expect(
      computeResolution({
        width: 1920,
        height: 1080,
        dpr: 1,
        fitScale: 1.2,
        coarsePointer: false,
      }),
    ).toBe(1);

    const r = computeResolution({
      width: 1280,
      height: 720,
      dpr: 3.5,
      fitScale: 0.8,
      coarsePointer: false,
    });
    expect(1280 * 720 * r * r).toBeLessThanOrEqual(5_000_005);
    expect(r * 0.8).toBeLessThanOrEqual(2.5001);
  });

  it("respects per-device maxSharpness independently", () => {
    const phone = computeResolution({
      width: 390,
      height: 844,
      dpr: 3.5,
      fitScale: 1,
      coarsePointer: true,
      maxSharpness: { phone: 1.2, desktop: 2.8 },
    });
    expect(phone).toBeCloseTo(1.2, 4);

    const desktop = computeResolution({
      width: 800,
      height: 600,
      dpr: 3.5,
      fitScale: 1,
      coarsePointer: false,
      maxSharpness: { phone: 1.2, desktop: 2.8 },
    });
    expect(desktop).toBeCloseTo(2.8, 4);
  });

  it("reduces points by one third per step and never goes below 1", () => {
    const r0 = computeResolution({
      width: 400,
      height: 400,
      dpr: 3,
      fitScale: 1,
      coarsePointer: false,
      step: 0,
    });
    const r1 = computeResolution({
      width: 400,
      height: 400,
      dpr: 3,
      fitScale: 1,
      coarsePointer: false,
      step: 1,
    });
    expect((r1 * r1) / (r0 * r0)).toBeCloseTo(2 / 3, 4);

    const rMin = computeResolution({
      width: 400,
      height: 400,
      dpr: 1.1,
      fitScale: 1,
      coarsePointer: false,
      step: 3,
    });
    expect(rMin).toBe(1);
  });
});

describe("createSharpnessController", () => {
  const drive = (
    ctrl: ReturnType<typeof createSharpnessController>,
    startMs: number,
    durationMs: number,
    fps: number,
    drawEvery = 1,
    res = 2,
  ) => {
    let changed = false;
    const dt = 1000 / fps;
    let index = 0;
    for (let t = startMs; t <= startMs + durationMs; t += dt) {
      const drawn = index % drawEvery === 0;
      index++;
      if (
        ctrl.onMoveFrame({ startMs: t, endMs: t + 4, workMs: 4, drawn }, res, 1)
      ) {
        changed = true;
      }
    }
    return changed;
  };

  it("steps down after 1s below 54 fps, steps back if unhelpful, and resets on resize", () => {
    const ctrl = createSharpnessController();
    ctrl.reset(0);
    expect(drive(ctrl, 0, 490, 40)).toBe(false);
    expect(drive(ctrl, 500, 1200, 40)).toBe(true);
    expect(ctrl.step()).toBe(1);

    // No improvement (< 40 * 1.12) -> steps back to 0 and settles
    expect(drive(ctrl, 1700, 1200, 40)).toBe(true);
    expect(ctrl.step()).toBe(0);

    // Stays at 0 even if still slow
    expect(drive(ctrl, 2900, 2000, 40)).toBe(false);
    expect(ctrl.step()).toBe(0);

    // Reset (e.g. turn or resize) starts again
    ctrl.reset(5000);
    expect(drive(ctrl, 5500, 1200, 40)).toBe(true);
    expect(ctrl.step()).toBe(1);
  });

  it("steps down when stage draws every second picture during 60 Hz movement", () => {
    const ctrl = createSharpnessController();
    ctrl.reset(0);
    expect(drive(ctrl, 500, 1500, 60, 2)).toBe(true);
    expect(ctrl.step()).toBe(1);
  });

  it("never lowers sharpness during a 3-second stretch with no continuous movement (sparse updates)", () => {
    const ctrl = createSharpnessController();
    ctrl.reset(0);
    // Simulate sparse discrete updates (10/s for 3s): each ends immediately (no movement)
    for (let t = 500; t <= 3500; t += 100) {
      ctrl.onMoveEnd();
    }
    expect(ctrl.step()).toBe(0);
  });

  it("uses 0.9 * maxFrameRate when maxFrameRate is under 60", () => {
    const ctrl = createSharpnessController({ maxFrameRate: 30 });
    ctrl.reset(0);
    expect(drive(ctrl, 500, 2000, 28)).toBe(false);
    expect(ctrl.step()).toBe(0);

    expect(drive(ctrl, 2500, 1500, 24)).toBe(true);
    expect(ctrl.step()).toBe(1);
  });
});
