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

  it("D4: always allows at least 1 point per page pixel even when limits ask for less", () => {
    // 3840 x 2160 at density 1 exceeds 5M points (~8.29M), yet floor keeps density 1
    expect(
      computeResolution({
        width: 3840,
        height: 2160,
        dpr: 1,
        fitScale: 2.4,
        coarsePointer: false,
      }),
    ).toBe(1);

    // maxSharpness 1 on desktop when fitScale > 1 would compute < 1, yet floor keeps density 1
    expect(
      computeResolution({
        width: 1920,
        height: 1080,
        dpr: 1,
        fitScale: 1.5,
        coarsePointer: false,
        maxSharpness: { desktop: 1 },
      }),
    ).toBe(1);
  });

  it("F6: enforces both default first limits (1.5 phone, 2.5 desktop) so raising either fails", () => {
    // Small viewport where point limit does not bind: phone first limit (1.5) binds
    const phone = computeResolution({
      width: 390,
      height: 844,
      dpr: 3.5,
      fitScale: 1,
      coarsePointer: true,
    });
    expect(phone).toBeCloseTo(1.5, 4);

    // Small desktop viewport where 5M point limit does not bind: desktop first limit (2.5) binds
    const desktop = computeResolution({
      width: 800,
      height: 600,
      dpr: 3.5,
      fitScale: 1,
      coarsePointer: false,
    });
    expect(desktop).toBeCloseTo(2.5, 4);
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

  it("D1: keeps the step when dropping sharpness lifts 30, 40, 50, 52, or 53 fps up to 60 fps", () => {
    for (const slowFps of [30, 40, 50, 52, 53]) {
      const ctrl = createSharpnessController();
      ctrl.reset(0);
      // Warmup (0..500) + slow period (500..1700) triggers step 1
      expect(drive(ctrl, 500, 1200, slowFps), `step down from ${slowFps}`).toBe(
        true,
      );
      expect(ctrl.step(), `step after ${slowFps}`).toBe(1);

      // After stepping, warmup (500 ms) + smooth 60 fps recovery -> step MUST stay at 1!
      expect(
        drive(ctrl, 1700, 1500, 60),
        `no revert after recovery from ${slowFps}`,
      ).toBe(false);
      expect(ctrl.step(), `kept step from ${slowFps}`).toBe(1);
    }
  });

  it("F6: steps down at most three times and reverts only when a step brought nothing", () => {
    const driveUntilChange = (
      ctrl: ReturnType<typeof createSharpnessController>,
      startMs: number,
      maxMs: number,
      fps: number,
    ) => {
      const dt = 1000 / fps;
      for (let t = startMs; t <= startMs + maxMs; t += dt) {
        if (
          ctrl.onMoveFrame(
            { startMs: t, endMs: t + 4, workMs: 4, drawn: true },
            2,
            1,
          )
        ) {
          return { changed: true, atMs: t };
        }
      }
      return { changed: false, atMs: startMs + maxMs };
    };

    const ctrl = createSharpnessController();
    ctrl.reset(0);
    // Step 1: 25 fps -> steps to 1
    const s1 = driveUntilChange(ctrl, 500, 2000, 25);
    expect(s1.changed).toBe(true);
    expect(ctrl.step()).toBe(1);
    // Immediately after step 1, faster 30 fps (+20% -> stays at 1, then steps to 2)
    const s2 = driveUntilChange(ctrl, s1.atMs + 1000 / 30, 3000, 30);
    expect(s2.changed).toBe(true);
    expect(ctrl.step()).toBe(2);
    // Immediately after step 2, faster 36 fps (+20% -> stays at 2, then steps to 3)
    const s3 = driveUntilChange(ctrl, s2.atMs + 1000 / 36, 3000, 36);
    expect(s3.changed).toBe(true);
    expect(ctrl.step()).toBe(3);
    // Immediately after step 3, faster 44 fps (+22% -> stays at 3, NEVER steps to 4!)
    const s4 = driveUntilChange(ctrl, s3.atMs + 1000 / 44, 3000, 44);
    expect(s4.changed).toBe(false);
    expect(ctrl.step()).toBe(3);

    // Separate run: tiny +5% gain (40 -> 42, still < 54 and < 12%) reverts to 0 and settles
    const unhelpful = createSharpnessController();
    unhelpful.reset(0);
    const u1 = driveUntilChange(unhelpful, 500, 2000, 40);
    expect(u1.changed).toBe(true);
    expect(unhelpful.step()).toBe(1);
    const u2 = driveUntilChange(unhelpful, u1.atMs + 1000 / 42, 2000, 42);
    expect(u2.changed).toBe(true);
    expect(unhelpful.step()).toBe(0);
  });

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
