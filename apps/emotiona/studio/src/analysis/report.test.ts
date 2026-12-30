import { describe, expect, it, vi } from "vitest";
import * as fractions from "../round-contract/allocation-fraction";
import { fraction } from "../round-contract/allocation-fraction";
import { summarize, type ScientificNumber } from "./report";

const row = (payout: bigint, numerator: bigint, denominator: bigint) => ({
  payout,
  probability: fraction(numerator, denominator),
});
const numeric = (value: ScientificNumber | null) =>
  value === null ? null : value.coefficient * 10 ** value.exponent;

describe("weighted complete rounds", () => {
  it("keeps large uneven weights exact with a bounded number of fraction reductions", () => {
    const denominator = (1n << 16_000n) - 1n;
    const rows = Array.from({ length: 127 }, (_, index) => ({
      payout: BigInt(index) * 1_000_000n,
      probability: {
        numerator: (denominator >> 8n) + BigInt(7 * index),
        denominator,
      },
    }));
    const lastWeight =
      denominator -
      rows.reduce((total, row) => total + row.probability.numerator, 0n);
    rows.push({
      payout: 127_000_000n,
      probability: { numerator: lastWeight, denominator },
    });
    const meanNumerator = rows.reduce(
      (total, row) =>
        total + row.probability.numerator * (row.payout / 1_000_000n),
      0n,
    );
    const weightedSquaredResiduals = rows.map(
      (row) =>
        row.probability.numerator *
        ((row.payout / 1_000_000n) * denominator - meanNumerator) ** 2n,
    );
    const varianceNumerator = weightedSquaredResiduals.reduce(
      (total, squared) => total + squared,
      0n,
    );
    const calls = vi.spyOn(fractions, "fraction");
    try {
      const summary = summarize(rows, 127_000_000n);
      expect(summary.coverage).toEqual({ numerator: 1n, denominator: 1n });
      const mean = summary.mean!;
      const variance = summary.variance!;
      expect(mean.numerator * denominator).toBe(
        meanNumerator * mean.denominator,
      );
      expect(variance.numerator * denominator ** 3n).toBe(
        varianceNumerator * variance.denominator,
      );
      const last = summary.ranges.at(-1)?.returns.at(-1)?.varianceShare;
      expect(last && last.numerator * varianceNumerator).toBe(
        (weightedSquaredResiduals.at(-1) ?? 0n) * (last?.denominator ?? 0n),
      );
      expect(
        calls.mock.calls.filter(
          ([, divisor]) => divisor && divisor >= denominator,
        ).length,
      ).toBeLessThan(48);
    } finally {
      calls.mockRestore();
    }
  }, 60_000);
  it("matches a two-point oracle and ignores the number of seeds", () => {
    // Y is 4× with probability 1/4, yielding E[Y]=1 and E[Y²]=4.
    const summary = summarize(
      [row(0n, 3n, 4n), row(4_000_000n, 1n, 4n)],
      4_000_000n,
    );
    expect(summary.mean).toEqual(fraction(1n));
    expect(summary.variance).toEqual(fraction(3n));
    expect(numeric(summary.standardDeviation)).toBeCloseTo(Math.sqrt(3));
    expect(numeric(summary.coefficientOfVariation)).toBeCloseTo(Math.sqrt(3));
    expect(numeric(summary.skew)).toBeCloseTo(2 / Math.sqrt(3));
    expect(summary.hit).toEqual(fraction(1n, 4n));
    expect(summary.profit).toEqual(fraction(1n, 4n));
    expect(summary.breakEven).toEqual(fraction(0n));
    expect(summary.partialReturn).toEqual(fraction(0n));
    expect(summary.quantiles).toEqual([0n, 4_000_000n, 4_000_000n]);
    expect(summary.capFrequency).toEqual(fraction(1n, 4n));
  });

  it("keeps zero variance and undefined ratios distinct", () => {
    const summary = summarize([row(0n, 1n, 1n)], 5_000_000n);
    expect(summary.mean).toEqual(fraction(0n));
    expect(summary.variance).toEqual(fraction(0n));
    expect(numeric(summary.standardDeviation)).toBe(0);
    expect(summary.skew).toBeNull();
    expect(summary.coefficientOfVariation).toBeNull();
    expect(summary.maximum).toBe(0n);
    expect(summary.ranges[0]?.varianceShare).toBeNull();
    expect(summary.ranges[1]?.mean).toBeNull();
  });

  it("reconciles the independent 96% design study", () => {
    const summary = summarize(
      [
        row(0n, 6500n, 10000n),
        row(400_000n, 1500n, 10000n),
        row(2_000_000n, 1700n, 10000n),
        row(10_000_000n, 250n, 10000n),
        row(40_000_000n, 45n, 10000n),
        row(260_000_000n, 5n, 10000n),
      ],
      260_000_000n,
    );
    expect(summary.mean).toEqual(fraction(24n, 25n));
    expect(summary.hit).toEqual(fraction(7n, 20n));
    expect(summary.profit).toEqual(fraction(1n, 5n));
    expect(summary.partialReturn).toEqual(fraction(3n, 20n));
    expect(summary.variance).toEqual(fraction(270515n, 6250n));
    expect(summary.quantiles).toEqual([0n, 2_000_000n, 10_000_000n]);
    expect(summary.ranges.map(({ rtp }) => rtp)).toEqual([
      fraction(0n),
      fraction(6n, 100n),
      fraction(34n, 100n),
      fraction(25n, 100n),
      fraction(18n, 100n),
      fraction(13n, 100n),
    ]);
  });

  it("shows represented contributions without renormalizing missing mass", () => {
    const summary = summarize([row(1_000_000n, 1n, 4n)], 5_000_000n);
    expect(summary.coverage).toEqual(fraction(1n, 4n));
    expect(summary.rtp).toEqual(fraction(1n, 4n));
    expect(summary.breakEven).toEqual(fraction(1n, 4n));
    expect(summary.mean).toBeNull();
    expect(summary.variance).toBeNull();
    expect(summary.standardDeviation).toBeNull();
    expect(summary.quantiles).toBeNull();
    expect(summary.ranges[2]?.mean).toEqual(fraction(1n));
  });

  it("normalizes RTP, variance, profit/break-even/partial rates, and ranges for a 100× Buy Bonus", () => {
    const buyWager = 100_000_000n;
    // 25% at 0×, 25% at 40× (partial), 25% at 100× (break-even), 25% at 244× (profit)
    // E[payout] = (0 + 40 + 100 + 244) / 4 = 96× base => exact 96% RTP!
    const summary = summarize(
      [
        row(0n, 1n, 4n),
        row(40_000_000n, 1n, 4n),
        row(100_000_000n, 1n, 4n),
        row(244_000_000n, 1n, 4n),
      ],
      5_000_000_000n,
      4n,
      buyWager,
    );
    expect(summary.wager).toBe(buyWager);
    expect(summary.rtp).toEqual(fraction(24n, 25n)); // 96% RTP
    expect(summary.mean).toEqual(fraction(24n, 25n));
    expect(summary.hit).toEqual(fraction(3n, 4n));
    expect(summary.partialReturn).toEqual(fraction(1n, 4n));
    expect(summary.breakEven).toEqual(fraction(1n, 4n));
    expect(summary.profit).toEqual(fraction(1n, 4n));
    // Return-on-cost values: 0, 0.4, 1.0, 2.44 -> E[R^2] = (0 + 0.16 + 1 + 5.9536)/4 = 1.7784
    // Var(R) = 1.7784 - 0.9216 = 0.8568 = 1071/1250
    expect(summary.variance).toEqual(fraction(1071n, 1250n));
    expect(summary.ranges[0]?.probability).toEqual(fraction(1n, 4n)); // 0×
    expect(summary.ranges[1]?.probability).toEqual(fraction(1n, 4n)); // <1× cost (40×)
    expect(summary.ranges[2]?.probability).toEqual(fraction(1n, 2n)); // 1–5× cost (100×, 244×)
  });

  it("counts payouts at or above the threshold in capFrequency", () => {
    const summary = summarize(
      [row(0n, 9n, 10n), row(150_000_000n, 1n, 10n)],
      100_000_000n,
      10n,
      1_000_000n,
    );
    expect(summary.capFrequency).toEqual(fraction(1n, 10n));
  });
});
