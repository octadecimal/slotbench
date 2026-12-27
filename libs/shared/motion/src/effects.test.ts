import { gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import {
  momentAt,
  problems,
  readMotion,
  type LiveEffect,
  type Frames,
} from "./index.js";

const place = { kind: "screen" } as const;
const frames: Frames = {
  kind: "frames",
  id: "coin-spin",
  name: "Coin spin",
  place,
  length: 1000,
  sheet: "coin-sheet",
  count: 8,
  fps: 16,
  repeat: true,
};
const coins: LiveEffect = {
  kind: "effect",
  id: "coins",
  name: "Coin shower",
  place,
  length: 4000,
  recipe: {
    kind: "particles",
    emission: { kind: "stream", rate: 60, duration: 2300 },
    life: [800, 1600],
    speed: [160, 330],
    angle: [-2, -1],
    drag: 0.25,
    gravity: 560,
    spin: [-2, 2],
    spread: [150, 20],
    size: [
      [0, 10],
      [0.2, 24],
      [1, 20],
    ],
    opacity: [
      [0, 1],
      [1, 0],
    ],
    color: [
      [0, 0xfff6d8],
      [1, 0xffb52e],
    ],
    sprite: { kind: "frames", clipId: "coin-spin", speed: 1 },
  },
};
const motion = { schemaVersion: 1 as const, rigs: [], clips: [coins, frames] };
const recipe = {
  kind: "particles" as const,
  emission: { kind: "stream" as const, rate: 200 },
  life: [2000, 2000] as [number, number],
  speed: [10, 10] as [number, number],
  angle: [0, 0] as [number, number],
  spin: [0, 0] as [number, number],
  drag: 0,
  gravity: 0,
  size: [
    [0, 2],
    [1, 6],
  ] as [number, number][],
  opacity: [
    [0, 1],
    [1, 0],
  ] as [number, number][],
  color: [
    [0, 0x000000],
    [1, 0xffffff],
  ] as [number, number][],
  sprite: { kind: "shape" as const, shape: "star" as const },
};
const embers: LiveEffect = { ...coins, length: null, recipe };

describe("live effects", () => {
  it("round-trips one compact coin recipe and seeks with an explicit seed", () => {
    const parsed = readMotion(JSON.stringify(motion));
    expect(parsed).toEqual(motion);
    expect(problems(parsed)).toEqual([]);
    expect(gzipSync(JSON.stringify(coins.recipe)).byteLength).toBeLessThan(400);
    const times = [0, 400, 800, 2400, 4100];
    const at = (time: number, seed = 123) =>
      momentAt(parsed, coins, time, { seed });
    const expected = times.map((time) => at(time));
    expect(expected[2]?.recipe.kind).toBe("particles");
    expect([2400, 400, 4100, 0, 800].map((time) => at(time))).toEqual([
      expected[3],
      expected[1],
      undefined,
      expected[0],
      expected[2],
    ]);
    expect(at(800, 456)).not.toEqual(expected[2]);
  });

  it("samples only living births, with the same work after a day", () => {
    const sin = vi.spyOn(Math, "sin");
    try {
      for (const time of [60_000, 86_400_000]) {
        sin.mockClear();
        const result = momentAt(motion, embers, time)?.recipe;
        expect(result?.kind).toBe("particles");
        if (result?.kind !== "particles") return;
        expect(result.particles).toHaveLength(400);
        expect(sin).toHaveBeenCalledTimes(400);
        const last = result.particles.at(-1);
        expect(last).toMatchObject({ id: time / 5, x: 0, y: 0 });
        expect(result.particles[199]).toMatchObject({
          x: 10,
          size: 4,
          opacity: 0.5,
          color: 0x808080,
        });
      }
    } finally {
      sin.mockRestore();
    }
  });

  it("rejects recipes exceeding the live cap and invalid ranges or ramps", () => {
    for (const invalid of [
      { emission: { kind: "burst", count: 401 } },
      { emission: { kind: "stream", rate: 200.01 } },
      { life: [20, 10] },
      {
        opacity: [
          [0, 1],
          [0, 0],
        ],
      },
    ]) {
      expect(() =>
        readMotion({
          ...motion,
          clips: [{ ...embers, recipe: { ...recipe, ...invalid } }],
        }),
      ).toThrow();
    }
    expect(readMotion({ ...motion, clips: [embers] }).clips).toHaveLength(1);
  });

  it("reports ambiguous or missing frame sources and skips drawing them", () => {
    for (const clips of [[coins], [coins, frames, frames]]) {
      const input = { ...motion, clips };
      expect(problems(input).map((issue) => issue.code)).toContain(
        "invalid-particle-frames",
      );
      expect(momentAt(input, coins, 500)).toBeUndefined();
    }
  });

  it("plays a burst from birth and returns shader numbers without pictures", () => {
    const sparkle: LiveEffect = {
      ...coins,
      length: 500,
      recipe: {
        ...recipe,
        emission: { kind: "burst", count: 22 },
        life: [500, 500],
        gravity: 4,
        drag: 2,
      },
    };
    const result = momentAt(motion, sparkle, 250)?.recipe;
    if (result?.kind !== "particles") throw new Error("Expected particles");
    expect(result.sprite).toEqual({ kind: "shape", shape: "star" });
    expect(result.particles).toHaveLength(22);
    expect(result.particles[0]?.x).toBeCloseTo(1.9673467);
    expect(result.particles[0]?.y).toBeCloseTo(0.1065307);
    const sheen: LiveEffect = {
      ...coins,
      recipe: {
        kind: "sheen",
        angle: 1,
        width: 0.2,
        color: 0xffffff,
        opacity: 0.5,
        period: 1000,
      },
    };
    expect(momentAt(motion, sheen, 1500)?.recipe).toEqual({
      kind: "sheen",
      angle: 1,
      width: 0.2,
      color: 0xffffff,
      opacity: 0.5,
      progress: 0.5,
    });
    const glow: LiveEffect = {
      ...coins,
      recipe: { kind: "glow", color: 0xff0000, opacity: 0.7, radius: 20 },
    };
    expect(momentAt(motion, glow, 500)?.recipe).toEqual(glow.recipe);
  });
});

describe("frames", () => {
  it("selects frames at exact boundaries and wraps only when requested", () => {
    const at = (time: number, repeat: boolean) =>
      momentAt(motion, { ...frames, repeat }, time)?.frame;
    expect(
      [-1, 0, 62.499, 62.5, 499.999, 500, 562.5].map((time) => at(time, true)),
    ).toEqual([undefined, 0, 0, 1, 7, 0, 1]);
    expect(at(500, false)).toBeUndefined();
    expect(at(499.999, false)).toBe(7);
  });
});
