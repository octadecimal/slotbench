import { describe, expect, it } from "vitest";
import {
  arrivesAfter,
  knockAt,
  materialKnock,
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

  it.each([
    [13, 120],
    [17, 120],
    [29, 120],
    [18, 500],
    [32, 1000],
    [1, 1000],
  ])(
    "is %i cells on when it arrives there, with %i ms to speed up",
    (cells, speedUpMs) => {
      const slow = { ...motion, speedUpMs };
      const when = arrivesAfter(slow, cells);
      expect(wayAt(slow, when)).toBeCloseTo(cells, 8);
      // Not there before, or the reel would stand still until it knocks.
      expect(wayAt(slow, when - 1)).toBeLessThan(cells);
    },
  );

  it("is there at once when it has no way to go, and on time without a ramp", () => {
    expect(arrivesAfter(motion, 0)).toBeCloseTo(0, 3);
    expect(arrivesAfter({ ...motion, speedUpMs: 0 }, 14)).toBe(1000);
  });
});

describe("the knock", () => {
  const knock = (shape: KnockShape, size: number, restMs = 170): Knock => ({
    shape,
    size,
    restMs,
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
    ["spring", 0.12, 85],
  ] as const)("%s goes %f cells down after %f ms", (shape, size, when) => {
    const highest = samples(knock(shape, size)).reduce((a, b) =>
      b.at > a.at ? b : a,
    );
    expect(highest.at).toBeCloseTo(size, 5);
    expect(highest.ms).toBeCloseTo(when, 0);
  });

  it("rings a little above its place after that", () => {
    // A longer knock than the default one, which is at rest before the ring is back up.
    const lowest = samples(knock("ringing", 0.032, 320)).reduce((a, b) =>
      b.at < a.at ? b : a,
    );
    expect(lowest.at).toBeCloseTo(-0.0139, 3);
    expect(lowest.ms).toBeGreaterThan(160);
    expect(lowest.ms).toBeLessThan(185);
  });

  it.each(
    (["light", "hanging", "heavy", "ringing"] as const).flatMap((shape) =>
      (
        [
          [170, 100],
          [320, 250],
          [100, 50],
        ] as const
      ).map(([restMs, from]) => [shape, restMs, from] as const),
    ),
  )(
    "%s at rest after %i ms is its curve until %i ms and eases from there, without a jump or a kink",
    (shape, restMs, from) => {
      const size = 0.08;
      const whole = knock(shape, size, 100_000);
      const eased = knock(shape, size, restMs);
      expect(knockAt(eased, from)).toBe(knockAt(whole, from));
      expect(knockAt(eased, from + 10)).not.toBe(knockAt(whole, from + 10));
      const slope = (ms: number) =>
        (knockAt(eased, ms + 0.001) - knockAt(eased, ms - 0.001)) / 0.002;
      expect(slope(from - 0.01)).toBeCloseTo(slope(from + 0.01), 5);
      // Rest is reached with no speed left.
      expect(slope(restMs - 0.01)).toBeCloseTo(0, 5);
      expect(knockAt(eased, restMs)).toBe(0);
    },
  );

  it("is nothing without a size or a time", () => {
    expect(knockAt({ shape: "light", size: 0, restMs: 320 }, 42)).toBe(0);
    expect(knockAt({ shape: "light", size: 0.05, restMs: 0 }, 42)).toBe(0);
  });
});

describe("the knock of a material", () => {
  const hump = (ms: number, peak: number, at: number) =>
    peak * (ms / at) * Math.exp(1 - ms / at);
  const written = {
    light: (ms: number) => hump(ms, 0.051, 42),
    hanging: (ms: number) => hump(ms, 0.058, 55),
    heavy: (ms: number) => hump(ms, 0.084, 62),
    ringing: (ms: number) => 0.047 * Math.exp(-ms / 150) * Math.sin(ms / 40),
  };

  it.each(["light", "hanging", "heavy", "ringing"] as const)(
    "is the written curve until it is eased, with no jump to rest: %s",
    (material) => {
      const restMs = 170;
      const knock = materialKnock(material, restMs);
      let last = 0;
      for (let ms = 1; ms <= restMs; ms += 1) {
        const down = knockAt(knock, ms);
        // Below two times the easing, a knock is eased through its second half.
        if (ms <= restMs - 70) {
          expect(down).toBeCloseTo(written[material](ms), 10);
        }
        expect(Math.abs(down - last)).toBeLessThan(0.006);
        last = down;
      }
      expect(knockAt(knock, restMs)).toBe(0);
    },
  );

  it("is nothing without a time until rest, and smaller by a share", () => {
    expect(materialKnock("heavy", 0).size).toBe(0);
    expect(materialKnock("heavy", 170, 0.3).size).toBeCloseTo(0.084 * 0.3);
  });
});
