import { describe, expect, it } from "vitest";
import { createWeightedSampler, drawUnbiasedIndex } from "./weighted-draw.ts";

describe("weighted-draw", () => {
  it("uses exact bit-masked rejection sampling without modulo bias", () => {
    // Bound 5 needs 3 bits (mask 0x07). Feed 7 (rejected), 5 (rejected), 3 (accepted).
    const sequence = [7, 5, 3];
    let calls = 0;
    const picked = drawUnbiasedIndex(5n, (length) => {
      expect(length).toBe(1);
      const value = sequence[calls++]!;
      return new Uint8Array([value | 0xf8]);
    });
    expect(picked).toBe(3n);
    expect(calls).toBe(3);
  });

  it("maps draws cleanly over cumulative BigInt weights", () => {
    const sampler = createWeightedSampler(["1", "3", "6"]);
    expect(sampler.totalWeight).toBe(10n);
    expect(sampler.indexAt(0n)).toBe(0);
    expect(sampler.indexAt(1n)).toBe(1);
    expect(sampler.indexAt(3n)).toBe(1);
    expect(sampler.indexAt(4n)).toBe(2);
    expect(sampler.indexAt(9n)).toBe(2);
  });

  it("refuses empty, zero, negative, or non-integer weights", () => {
    expect(() => createWeightedSampler([])).toThrow();
    expect(() => createWeightedSampler([0n])).toThrow();
    expect(() => createWeightedSampler(["0"])).toThrow();
    expect(() => createWeightedSampler(["-5"])).toThrow();
    expect(() => createWeightedSampler(["1.5"])).toThrow();
  });

  it("uses crypto.getRandomValues when no byte provider is passed", () => {
    const sampler = createWeightedSampler([10n, 20n, 30n]);
    for (let i = 0; i < 20; i += 1) {
      const idx = sampler.pickIndex();
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(idx).toBeLessThan(3);
    }
  });
});
