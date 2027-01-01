import { describe, expect, it } from "vitest";
import {
  arrivesAfter,
  knockAt,
  speedAt,
  wayAt,
  type Knock,
  type KnockShape,
} from "./motion.ts";

const motion = { speed: 0.014, speedUpMs: 120, liftCells: 0.065, liftMs: 160 };

describe("the way of a reel", () => {
  it("lifts, drops into its speed and never changes it again", () => {
    expect(wayAt(motion, 0)).toBe(0);
    expect(wayAt(motion, 20)).toBeLessThan(0);
    expect(wayAt(motion, 360)).toBeCloseTo(
      0.014 * (360 - 120 * (1 - Math.exp(-3))),
      10,
    );
    expect(speedAt(motion, 360)).toBeGreaterThan(0.014 * 0.95);
    for (let ms = 1; ms <= 3000; ms += 1) {
      expect(Math.abs(wayAt(motion, ms) - wayAt(motion, ms - 1))).toBeLessThan(
        0.0142,
      );
    }
    expect(wayAt(motion, 2000) - wayAt(motion, 1000)).toBeCloseTo(14, 2);
  });

  it.each([13, 17, 29])("is %i cells on when it arrives there", (cells) => {
    expect(wayAt(motion, arrivesAfter(motion, cells))).toBeCloseTo(cells, 2);
  });
});

describe("the knock", () => {
  const knock = (shape: KnockShape, size: number): Knock => ({
    shape,
    size,
    restMs: 320,
  });
  const samples = (one: Knock) =>
    Array.from({ length: 3201 }, (_, i) => ({
      ms: i / 10,
      at: knockAt(one, i / 10),
    }));

  it.each([
    ["light", 0.051, 42],
    ["hanging", 0.058, 55],
    ["heavy", 0.084, 62],
    ["ringing", 0.032, 52.4],
    ["spring", 0.12, 160],
  ] as const)("%s goes %f cells down after %f ms", (shape, size, when) => {
    const highest = samples(knock(shape, size)).reduce((a, b) =>
      b.at > a.at ? b : a,
    );
    expect(highest.at).toBeCloseTo(size, 5);
    expect(highest.ms).toBeCloseTo(when, 0);
  });

  it("rings a little above its place after that", () => {
    const lowest = samples(knock("ringing", 0.032)).reduce((a, b) =>
      b.at < a.at ? b : a,
    );
    expect(lowest.at).toBeCloseTo(-0.0139, 3);
    expect(lowest.ms).toBeGreaterThan(160);
    expect(lowest.ms).toBeLessThan(185);
  });

  it.each(["light", "hanging", "heavy", "ringing"] as const)(
    "%s is its curve until 170 ms and eases from there to rest, without a jump or a kink",
    (shape) => {
      const size = 0.08;
      const whole = { shape, size, restMs: 100_000 };
      const eased = knock(shape, size);
      expect(knockAt(eased, 170)).toBe(knockAt({ ...whole }, 170));
      const slope = (ms: number) =>
        (knockAt(eased, ms + 0.001) - knockAt(eased, ms - 0.001)) / 0.002;
      expect(slope(169.99)).toBeCloseTo(slope(170.01), 5);
      // Rest is reached with no speed left.
      expect(slope(319.99)).toBeCloseTo(0, 5);
      expect(knockAt(eased, 320)).toBe(0);
    },
  );

  it("is nothing without a size or a time", () => {
    expect(knockAt({ shape: "light", size: 0, restMs: 320 }, 42)).toBe(0);
    expect(knockAt({ shape: "light", size: 0.05, restMs: 0 }, 42)).toBe(0);
  });
});
