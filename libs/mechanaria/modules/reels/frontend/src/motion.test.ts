import { describe, expect, it } from "vitest";
import {
  landingAt,
  spinDistance,
  spinning,
  spinVelocity,
  stopping,
} from "./motion.ts";

describe("motion", () => {
  it("matches main's exact spinning and stopping numbers when new settings are 0", () => {
    const strip = { length: 3, speed: 0.028 };
    const zeroMotion = { pullDistance: 0, pullMs: 0, startStagger: 0 };

    // Taken from main before Slice 8 changes.
    const mainSpinning: readonly (readonly [number, number])[] = [
      [0, 0],
      [50, 0.14],
      [125, 0.875],
      [250, 0.5],
      [500, 1.5],
    ];
    for (const [ms, expected] of mainSpinning) {
      expect(spinning(strip, ms, zeroMotion, 0)).toBeCloseTo(expected, 10);
      expect(spinning(strip, ms, zeroMotion, 2)).toBeCloseTo(expected, 10);
    }

    const landsIn = 3 / 0.028 + 120;
    const stopParams = { from: 1.5, landsIn, bounce: 0.12, bounceMs: 180 };
    const mainStopping: readonly (readonly [number, number | undefined])[] = [
      [0, 1.5],
      [100, (1.5 + (7.5 * 100) / landsIn) % 3],
      [landsIn, 0],
      [landsIn + 90, 0.12],
      [landsIn + 181, undefined],
    ];
    for (const [ms, expected] of mainStopping) {
      const actual = stopping(strip, stopParams, ms);
      if (expected === undefined) expect(actual).toBeUndefined();
      else expect(actual).toBeCloseTo(expected, 10);
    }
  });

  it("pulls back smoothly, starts reels one after another, and has no step in place or speed", () => {
    const speed = 0.028;
    const motion = { pullDistance: 0.14, pullMs: 150, startStagger: 80 };

    // Reel 1 stays at 0 until 80 ms.
    expect(spinDistance(speed, 0, motion, 1)).toBe(0);
    expect(spinDistance(speed, 80, motion, 1)).toBe(0);

    // Reel 0 pulls back to -0.14 at 150 ms, with < 1 cell moved at 120 ms.
    expect(Math.abs(spinDistance(speed, 120, motion, 0))).toBeLessThan(1);
    expect(spinDistance(speed, 75, motion, 0)).toBeCloseTo(-0.07, 10);
    expect(spinDistance(speed, 150, motion, 0)).toBeCloseTo(-0.14, 10);
    expect(spinVelocity(speed, 150, motion, 0)).toBeCloseTo(0, 10);

    // Continuous position and velocity across pull -> speedUp -> full speed.
    for (let ms = 1; ms <= 600; ms += 1) {
      const prevD = spinDistance(speed, ms - 1, motion, 0);
      const currD = spinDistance(speed, ms, motion, 0);
      const currV = spinVelocity(speed, ms, motion, 0);
      expect(Math.abs(currD - prevD)).toBeLessThanOrEqual(speed + 1e-6);
      const prevV = spinVelocity(speed, ms - 1, motion, 0);
      expect(Math.abs(currV - prevV)).toBeLessThan(0.003);
    }
  });

  it("lands at landsAt and springs past and back over 320 ms without reversing", () => {
    const startVelocity = 0.028;
    const fromDistance = 20;
    const landsIn = 1200;
    const landsAt = Math.round(
      fromDistance + 0.5 * (startVelocity + 0.008) * landsIn,
    );
    const params = {
      fromDistance,
      landsAt,
      landsIn,
      startVelocity,
      bounce: 0.12,
      bounceMs: 320,
    };

    // Decelerates monotonically to landsAt without reversing.
    let prev = fromDistance;
    for (let ms = 1; ms < landsIn; ms += 10) {
      const { distance, velocity } = landingAt(params, ms);
      expect(distance).toBeGreaterThan(prev);
      expect(velocity).toBeGreaterThan(0);
      prev = distance!;
    }
    expect(landingAt(params, landsIn).distance).toBeCloseTo(landsAt, 10);
    expect(landingAt(params, landsIn + 160).distance).toBeCloseTo(
      landsAt + 0.12,
      10,
    );
    expect(landingAt(params, landsIn + 320).distance).toBeUndefined();
  });

  it("treats pullMs 0 with a non-zero pullDistance as no pull (never jumps negatively)", () => {
    const speed = 0.028;
    const motion = { pullDistance: 0.14, pullMs: 0, startStagger: 0 };
    expect(spinDistance(speed, 0, motion, 0)).toBe(0);
    expect(spinDistance(speed, 1, motion, 0)).toBeGreaterThanOrEqual(0);
    expect(spinDistance(speed, 100, motion, 0)).toBeCloseTo(
      spinDistance(speed, 100, { pullDistance: 0, pullMs: 0 }, 0),
      10,
    );
  });
});
