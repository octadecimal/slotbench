import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  MAX_ATTEMPTS,
  MAX_INTEGER_BITS,
  ONE_SHARE,
  PoolSampler,
  PoolSamplerError,
  WAGER_UNITS,
  ZERO_SHARE,
  addShare,
  boundedRejectionSample,
  computePoolStats,
  deriveSeedFromString,
  makeShare,
  sha256Bytes,
  shareEquals,
  shareToNumber,
  verifyArchive,
  type JsonObject,
  type Share,
  type VerifiedArchive,
  type VerifiedRunArchive,
} from "./index.js";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const V1_FIXTURE = resolve(
  REPO_ROOT,
  "libs/emotiona/export/examples/fixtures/lines-v1.tar",
);
const RUN_FIXTURES_DIR = resolve(
  REPO_ROOT,
  "libs/emotiona/export/tests/fixtures",
);

function loadVerified(path: string): VerifiedArchive {
  const result = verifyArchive(new Uint8Array(readFileSync(path)));
  if (!result.ok) {
    throw new Error(
      `Fixture ${path} failed verification at ${result.error.stage}: ${result.error.message}`,
    );
  }
  return result.archive;
}

function loadRunFixture(name: string): VerifiedRunArchive {
  const archive = loadVerified(resolve(RUN_FIXTURES_DIR, name));
  if (archive.kind !== "run-package") {
    throw new Error(`Expected run-package for ${name}`);
  }
  return archive;
}

function makeSyntheticRunArchive(
  rows: readonly {
    readonly ordinal: number;
    readonly payout: bigint;
    readonly rawAward?: bigint;
    readonly weight: Share;
    readonly enteredFeature?: boolean;
    readonly hardCap?: boolean;
  }[],
  cap: bigint = 100n * WAGER_UNITS,
): VerifiedRunArchive {
  const base = loadRunFixture("run-v2-core.tar");
  const pool = rows.map((row) => ({
    ordinal: row.ordinal,
    seed: Array.from({ length: 32 }, (_, idx) => (row.ordinal + idx) & 0xff),
    payout: row.payout,
    rawAward: row.rawAward,
    weight: row.weight,
  }));
  const rounds: JsonObject[] = rows.map((row) => {
    const events: JsonObject[] = [
      {
        sequence: 0,
        modePath: ["base"],
        delta: "0",
        runningTotal: "0",
        payload: { kind: "round-started" },
      },
    ];
    let seq = 1;
    if (row.enteredFeature) {
      events.push({
        sequence: seq++,
        modePath: ["base", "bonus"],
        delta: "0",
        runningTotal: "0",
        payload: { kind: "feature-entered" },
      });
      events.push({
        sequence: seq++,
        modePath: ["base", "bonus"],
        delta: "0",
        runningTotal: "0",
        payload: { kind: "feature-exited" },
      });
    }
    if (row.payout > 0n) {
      events.push({
        sequence: seq++,
        modePath: ["base"],
        delta: row.payout.toString(),
        runningTotal: row.payout.toString(),
        payload: {
          kind: "award-applied",
          id: "line-1",
          requested: (row.rawAward ?? row.payout).toString(),
        },
      });
    }
    events.push({
      sequence: seq,
      modePath: ["base"],
      delta: "0",
      runningTotal: row.payout.toString(),
      payload: {
        kind: "round-completed",
        reason: row.hardCap ? "hard-cap" : "finished",
      },
    });
    return {
      version: 1,
      streamVersion: 1,
      evaluatorVersion: 1,
      snapshotId: base.mathHash,
      seed: Array.from({ length: 32 }, () => 0),
      wager: WAGER_UNITS.toString(),
      rules: { stepLimit: 64, cap: cap.toString() },
      total: row.payout.toString(),
      events,
    };
  });

  const payoutWeights = new Map<bigint, Share>();
  let totalEvents = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    const prev = payoutWeights.get(row.payout) ?? ZERO_SHARE;
    payoutWeights.set(row.payout, addShare(prev, row.weight));
    totalEvents += (rounds[i]!["events"] as unknown[]).length;
  }

  return {
    ...base,
    allocation: {
      ...base.allocation,
      identity: {
        ...base.allocation.identity,
        cap,
      },
    },
    odds: {
      ...base.odds,
      roundCount: rows.length,
      eventCount: totalEvents,
    },
    payoutWeights,
    pool,
    rounds,
  };
}

describe("boundedRejectionSample (bit-masked rejection matching sampling.rs)", () => {
  it("handles bound === 1n without consuming RNG bytes", () => {
    let calls = 0;
    const result = boundedRejectionSample(1n, () => {
      calls += 1;
    });
    expect(result).toEqual({ value: 0n, attempts: 1 });
    expect(calls).toBe(0);
  });

  it("masks top bits cleanly and rejects out-of-range tail values instead of modulo folding", () => {
    // bound = 3 -> bits = 2, mask = 0x03.
    // 0xff & 0x03 === 3 (rejected), 0xfe & 0x03 === 2 (accepted on attempt 2).
    const sequence = [0xff, 0xfe];
    let idx = 0;
    const res3 = boundedRejectionSample(3n, (_attempt, bytes) => {
      expect(bytes.length).toBe(1);
      bytes[0] = sequence[idx++]!;
    });
    expect(res3).toEqual({ value: 2n, attempts: 2 });

    // bound = 5 -> bits = 3, mask = 0x07.
    // 0xfd & 0x07 === 5 (rejected), 0xfe & 0x07 === 6 (rejected), 0xfc & 0x07 === 4 (accepted).
    const seq5 = [0xfd, 0xfe, 0xfc];
    let idx5 = 0;
    const res5 = boundedRejectionSample(5n, (_attempt, bytes) => {
      expect(bytes.length).toBe(1);
      bytes[0] = seq5[idx5++]!;
    });
    expect(res5).toEqual({ value: 4n, attempts: 3 });

    // bound = 256 -> bits = 8, mask = 0xff, 1 byte, always accepted in 1 attempt.
    const res256 = boundedRejectionSample(256n, (_attempt, bytes) => {
      expect(bytes.length).toBe(1);
      bytes[0] = 0xff;
    });
    expect(res256).toEqual({ value: 255n, attempts: 1 });

    // bound = 257 -> bits = 9, 2 bytes, top-byte mask = 0x01.
    // [0xff, 0x01] -> masked [0x01, 0x01] = 257 (rejected);
    // [0xff, 0x00] -> masked [0x01, 0x00] = 256 (accepted).
    const seq257: [number, number][] = [
      [0xff, 0x01],
      [0xff, 0x00],
    ];
    let idx257 = 0;
    const res257 = boundedRejectionSample(257n, (_attempt, bytes) => {
      expect(bytes.length).toBe(2);
      const pair = seq257[idx257++]!;
      bytes[0] = pair[0];
      bytes[1] = pair[1];
    });
    expect(res257).toEqual({ value: 256n, attempts: 2 });
  });

  it("exhausts after exactly MAX_ATTEMPTS (64) with an adversarial RNG", () => {
    let calls = 0;
    expect(() =>
      boundedRejectionSample(3n, (_attempt, bytes) => {
        bytes[0] = 3;
        calls += 1;
      }),
    ).toThrow(PoolSamplerError);
    expect(calls).toBe(MAX_ATTEMPTS);
  });

  it("enforces MAX_INTEGER_BITS = 16_384 bound safety cap", () => {
    expect(() => boundedRejectionSample(0n, () => {})).toThrow(
      PoolSamplerError,
    );
    expect(() =>
      boundedRejectionSample(1n << BigInt(MAX_INTEGER_BITS), () => {}),
    ).toThrow(PoolSamplerError);

    // Exact maximum allowed bound (2^16384 - 1, bitLength = 16384) succeeds.
    const maxAllowed = (1n << BigInt(MAX_INTEGER_BITS)) - 1n;
    const result = boundedRejectionSample(maxAllowed, (_attempt, bytes) => {
      expect(bytes.length).toBe(MAX_INTEGER_BITS / 8);
      bytes.fill(0);
      bytes[bytes.length - 1] = 42;
    });
    expect(result).toEqual({ value: 42n, attempts: 1 });
  });
});

describe("PoolSampler", () => {
  it("provides deterministic seeded sampling, validation, and pool lookups across v1 and v2-v8", () => {
    const v1 = loadVerified(V1_FIXTURE);
    const v1Sampler = new PoolSampler(v1);
    expect(v1Sampler.poolSize).toBe(2);
    expect(v1Sampler.totalWeight).toBe(4n);
    expect(v1Sampler.payoutBuckets).toHaveLength(2);

    // Exact sampleAt boundary checks for v1 weights [3, 1] or [1, 3]
    const firstProb = v1Sampler.getEntry(0)!.probability;
    const firstWeight =
      (v1Sampler.totalWeight * firstProb.numerator) / firstProb.denominator;
    expect(v1Sampler.sampleAt(0n).poolIndex).toBe(0);
    expect(v1Sampler.sampleAt(firstWeight - 1n).poolIndex).toBe(0);
    expect(v1Sampler.sampleAt(firstWeight).poolIndex).toBe(1);
    expect(v1Sampler.sampleAt(v1Sampler.totalWeight - 1n).poolIndex).toBe(1);
    expect(() => v1Sampler.sampleAt(-1n)).toThrow(RangeError);
    expect(() => v1Sampler.sampleAt(v1Sampler.totalWeight)).toThrow(RangeError);

    const firstId = v1Sampler.getEntry(0)!.roundId!;
    expect(v1Sampler.getRoundById(firstId)?.poolIndex).toBe(0);
    expect(v1Sampler.getRoundById("nonexistent")).toBeUndefined();
    expect(v1Sampler.getRoundByOrdinal(0)).toBeUndefined();

    // Determinism across repeated runs with same (seed32, counter)
    const seed = deriveSeedFromString("qa-determinism-seed");
    expect(seed).toBeInstanceOf(Uint8Array);
    expect(seed.length).toBe(32);
    expect(deriveSeedFromString("qa-determinism-seed")).toEqual(seed);

    const v8 = loadRunFixture("run-v8-composed-per-bucket.tar");
    const v8Sampler = new PoolSampler(v8);
    expect(v8Sampler.poolSize).toBe(v8.pool.length);

    const a = v8Sampler.sampleBySeed(seed, 17n);
    const b = v8Sampler.sampleBySeed(seed, 17);
    expect(a.poolIndex).toBe(b.poolIndex);
    expect(a.draw).toBe(b.draw);
    expect(a.drawAttempts).toBe(b.drawAttempts);
    expect(a.ordinal).toBe(b.ordinal);
    expect(a.round).toBe(b.round);
    expect(shareEquals(a.probability, b.probability)).toBe(true);
    expect(v8Sampler.getRoundByOrdinal(a.ordinal!)?.poolIndex).toBe(
      a.poolIndex,
    );
    expect(
      v8Sampler
        .roundsByPayout(a.payout)
        .some((entry) => entry.poolIndex === a.poolIndex),
    ).toBe(true);

    // Seed / counter validation
    expect(() => v8Sampler.sampleBySeed(new Uint8Array(31), 0n)).toThrow(
      RangeError,
    );
    expect(() => v8Sampler.sampleBySeed(seed, -1n)).toThrow(RangeError);
    expect(() => v8Sampler.sampleBySeed(seed, 1n << 64n)).toThrow(RangeError);
    expect(() => v8Sampler.sampleBySeed(seed, 1.5)).toThrow(RangeError);

    // sampleRandom with default Web Crypto CSPRNG and custom provider validation
    const randomSpin = v8Sampler.sampleRandom();
    expect(randomSpin.poolIndex).toBeGreaterThanOrEqual(0);
    expect(randomSpin.poolIndex).toBeLessThan(v8Sampler.poolSize);
    expect(randomSpin.drawAttempts).toBeGreaterThanOrEqual(1);
    expect(() => v8Sampler.sampleRandom(() => new Uint8Array(0))).toThrow(
      PoolSamplerError,
    );
  });

  it("rejects empty pools and common denominators exceeding MAX_INTEGER_BITS", () => {
    const base = loadRunFixture("run-v2-core.tar");
    const emptyArchive: VerifiedRunArchive = { ...base, pool: [], rounds: [] };
    expect(() => new PoolSampler(emptyArchive)).toThrow(PoolSamplerError);

    // Mirror Rust sampling.rs::rejects_an_excessive_common_denominator_instead_of_approximating_weights:
    // Five coprime prime powers whose LCM exceeds 16,384 bits, while pairs sum to 1/5 each (total 1/1).
    const rows: { ordinal: number; payout: bigint; weight: Share }[] = [];
    let ordinal = 0;
    for (const [prime, exponent] of [
      [2n, 3500n],
      [3n, 2208n],
      [5n, 1508n],
      [7n, 1247n],
      [11n, 1012n],
    ] as const) {
      const power = prime ** exponent;
      const denom = power * 5n;
      rows.push({
        ordinal: ordinal++,
        payout: 0n,
        weight: makeShare(1n, denom),
      });
      rows.push({
        ordinal: ordinal++,
        payout: WAGER_UNITS,
        weight: makeShare(power - 1n, denom),
      });
    }
    const hugeArchive = makeSyntheticRunArchive(rows);
    expect(() => new PoolSampler(hugeArchive)).toThrow(
      /MAX_INTEGER_BITS|16384/,
    );

    // Single row whose denominator alone exceeds MAX_INTEGER_BITS is rejected before gcd/multiply.
    const hugeDenom = 1n << BigInt(MAX_INTEGER_BITS);
    const singleHugeDenomArchive = makeSyntheticRunArchive([
      { ordinal: 0, payout: 0n, weight: makeShare(1n, hugeDenom) },
      {
        ordinal: 1,
        payout: WAGER_UNITS,
        weight: makeShare(hugeDenom - 1n, hugeDenom),
      },
    ]);
    expect(() => new PoolSampler(singleHugeDenomArchive)).toThrow(
      /MAX_INTEGER_BITS|16384/,
    );
  });

  it("handles a 1-entry pool (totalWeight === 1n) cleanly across all sampling APIs", () => {
    const singleArchive = makeSyntheticRunArchive([
      { ordinal: 0, payout: 2n * WAGER_UNITS, weight: ONE_SHARE },
    ]);
    const sampler = new PoolSampler(singleArchive);
    expect(sampler.poolSize).toBe(1);
    expect(sampler.totalWeight).toBe(1n);
    expect(sampler.payoutBuckets).toHaveLength(1);
    expect(sampler.payoutBuckets[0]!.payout).toBe(2n * WAGER_UNITS);

    const direct = sampler.sampleAt(0n);
    expect(direct.poolIndex).toBe(0);
    expect(direct.draw).toBe(0n);
    expect(direct.payout).toBe(2n * WAGER_UNITS);
    expect(() => sampler.sampleAt(1n)).toThrow(RangeError);

    const seed = deriveSeedFromString("single-entry-pool");
    const seeded = sampler.sampleBySeed(seed, 0n);
    expect(seeded.poolIndex).toBe(0);
    expect(seeded.draw).toBe(0n);
    expect(seeded.drawAttempts).toBe(1);

    let rngCalls = 0;
    const random = sampler.sampleRandom(() => {
      rngCalls += 1;
      return new Uint8Array(1);
    });
    expect(random.poolIndex).toBe(0);
    expect(random.draw).toBe(0n);
    expect(random.drawAttempts).toBe(1);
    expect(rngCalls).toBe(0);
  });

  it("passes chi-square goodness-of-fit on non-power-of-two rational weights (1/3, 1/6, 1/2)", () => {
    const archive = makeSyntheticRunArchive([
      { ordinal: 0, payout: 0n, weight: makeShare(1, 3) },
      { ordinal: 1, payout: WAGER_UNITS, weight: makeShare(1, 6) },
      { ordinal: 2, payout: 3n * WAGER_UNITS, weight: makeShare(1, 2) },
    ]);
    const sampler = new PoolSampler(archive);
    expect(sampler.totalWeight).toBe(6n);

    const trials = 12_000;
    const seed = deriveSeedFromString("chi-square-non-pow2");
    const counts = [0, 0, 0];
    for (let i = 0; i < trials; i += 1) {
      const draw = sampler.sampleBySeed(seed, i);
      counts[draw.poolIndex] = counts[draw.poolIndex]! + 1;
    }

    const expected = [trials / 3, trials / 6, trials / 2];
    let chiSquare = 0;
    for (let i = 0; i < counts.length; i += 1) {
      const diff = counts[i]! - expected[i]!;
      chiSquare += (diff * diff) / expected[i]!;
    }
    // df = 2, critical value at alpha = 0.001 is 13.816
    expect(chiSquare).toBeLessThan(13.816);
  });

  it("passes chi-square goodness-of-fit across real Rust golden fixtures (v1, v2, v6, v8)", () => {
    const fixturePaths = [
      V1_FIXTURE,
      resolve(RUN_FIXTURES_DIR, "run-v2-core.tar"),
      resolve(RUN_FIXTURES_DIR, "run-v6-fitted.tar"),
      resolve(RUN_FIXTURES_DIR, "run-v8-composed-per-bucket.tar"),
    ];

    for (const fixturePath of fixturePaths) {
      const archive = loadVerified(fixturePath);
      const sampler = new PoolSampler(archive);
      const trials = 6_000;
      const seed = deriveSeedFromString(`chi-square:${fixturePath}`);
      const bucketCounts = new Map<bigint, number>();
      for (const bucket of sampler.payoutBuckets) {
        bucketCounts.set(bucket.payout, 0);
      }

      for (let i = 0; i < trials; i += 1) {
        const res = sampler.sampleBySeed(seed, i);
        bucketCounts.set(res.payout, (bucketCounts.get(res.payout) ?? 0) + 1);
      }

      // Compute chi-square over payout buckets with expected count >= 5.
      let chiSquare = 0;
      let degrees = 0;
      for (const bucket of sampler.payoutBuckets) {
        const expected = shareToNumber(bucket.probability) * trials;
        if (expected < 5) {
          continue;
        }
        const observed = bucketCounts.get(bucket.payout) ?? 0;
        const diff = observed - expected;
        chiSquare += (diff * diff) / expected;
        degrees += 1;
      }
      const df = Math.max(1, degrees - 1);
      // Generous p < 0.001 threshold: mean + 4.5 * sqrt(2*df)
      const upperThreshold = df + 4.5 * Math.sqrt(2 * df) + 6;
      expect(chiSquare).toBeLessThan(upperThreshold);
    }
  });
});

describe("computePoolStats", () => {
  it("matches independently hand-derived rational moments, bands, cap rate, and feature entry rate", () => {
    // 3 rounds:
    // - ordinal 0: 0x, weight 1/2
    // - ordinal 1: 2x, weight 1/3, enteredFeature = true
    // - ordinal 2: 5x, weight 1/6, hardCap = true (cap = 5x)
    // Hand-derived:
    //   hitRate = 1/3 + 1/6 = 1/2
    //   E[X] = 0*(1/2) + 2*(1/3) + 5*(1/6) = 3/2 (1.5)
    //   E[X^2] = 0 + 4*(1/3) + 25*(1/6) = 33/6 = 11/2
    //   Var(X) = 11/2 - 9/4 = 13/4 = 3.25
    //   SD = sqrt(3.25), VI = 1.96 * sqrt(3.25), CV = sqrt(3.25) / 1.5
    //   capHitRate = 1/6, featureEntryRate = 1/3
    const synthetic = makeSyntheticRunArchive(
      [
        { ordinal: 0, payout: 0n, weight: makeShare(1, 2) },
        {
          ordinal: 1,
          payout: 2n * WAGER_UNITS,
          weight: makeShare(1, 3),
          enteredFeature: true,
        },
        {
          ordinal: 2,
          payout: 5n * WAGER_UNITS,
          weight: makeShare(1, 6),
          hardCap: true,
        },
      ],
      5n * WAGER_UNITS,
    );

    const stats = computePoolStats(synthetic);
    expect(shareEquals(stats.totalMass, ONE_SHARE)).toBe(true);
    expect(shareEquals(stats.rtp, makeShare(3, 2))).toBe(true);
    expect(stats.rtpNumber).toBeCloseTo(1.5, 12);
    expect(shareEquals(stats.hitRate, makeShare(1, 2))).toBe(true);
    expect(stats.hitRateNumber).toBeCloseTo(0.5, 12);
    expect(stats.roundCount).toBe(3);
    expect(stats.minPayout).toBe(0n);
    expect(stats.maxPayout).toBe(5n * WAGER_UNITS);

    expect(shareEquals(stats.varianceShare, makeShare(13, 4))).toBe(true);
    expect(stats.variance).toBeCloseTo(3.25, 12);
    expect(stats.standardDeviation).toBeCloseTo(Math.sqrt(3.25), 12);
    expect(stats.volatilityIndex).toBeCloseTo(1.96 * Math.sqrt(3.25), 12);
    expect(stats.coefficientOfVariation).toBeCloseTo(Math.sqrt(3.25) / 1.5, 12);

    expect(shareEquals(stats.capHitRate, makeShare(1, 6))).toBe(true);
    expect(shareEquals(stats.featureEntryRate, makeShare(1, 3))).toBe(true);

    expect(stats.payoutTable).toHaveLength(3);
    expect(stats.payoutTable.map((row) => row.payout)).toEqual([
      0n,
      2n * WAGER_UNITS,
      5n * WAGER_UNITS,
    ]);

    const bandById = new Map(stats.payoutBands.map((b) => [b.id, b]));
    expect(
      shareEquals(bandById.get("zero")!.probability, makeShare(1, 2)),
    ).toBe(true);
    expect(shareEquals(bandById.get("sub-1x")!.probability, ZERO_SHARE)).toBe(
      true,
    );
    expect(shareEquals(bandById.get("1x-2x")!.probability, ZERO_SHARE)).toBe(
      true,
    );
    expect(
      shareEquals(bandById.get("2x-5x")!.probability, makeShare(1, 3)),
    ).toBe(true);
    expect(
      shareEquals(bandById.get("5x-20x")!.probability, makeShare(1, 6)),
    ).toBe(true);
    expect(shareEquals(bandById.get("20x-plus")!.probability, ZERO_SHARE)).toBe(
      true,
    );
  });

  it("handles an all-zero payout pool with rtp === 0, coefficientOfVariation === 0, and no NaN", () => {
    const zeroArchive = makeSyntheticRunArchive([
      { ordinal: 0, payout: 0n, weight: makeShare(1, 3) },
      { ordinal: 1, payout: 0n, weight: makeShare(2, 3) },
    ]);
    const stats = computePoolStats(zeroArchive);
    expect(shareEquals(stats.totalMass, ONE_SHARE)).toBe(true);
    expect(shareEquals(stats.rtp, ZERO_SHARE)).toBe(true);
    expect(stats.rtpNumber).toBe(0);
    expect(shareEquals(stats.hitRate, ZERO_SHARE)).toBe(true);
    expect(stats.hitRateNumber).toBe(0);
    expect(shareEquals(stats.varianceShare, ZERO_SHARE)).toBe(true);
    expect(stats.variance).toBe(0);
    expect(stats.standardDeviation).toBe(0);
    expect(stats.volatilityIndex).toBe(0);
    expect(stats.coefficientOfVariation).toBe(0);
    expect(Number.isNaN(stats.rtpNumber)).toBe(false);
    expect(Number.isNaN(stats.variance)).toBe(false);
    expect(Number.isNaN(stats.standardDeviation)).toBe(false);
    expect(Number.isNaN(stats.volatilityIndex)).toBe(false);
    expect(Number.isNaN(stats.coefficientOfVariation)).toBe(false);
    expect(stats.minPayout).toBe(0n);
    expect(stats.maxPayout).toBe(0n);
    expect(stats.payoutTable).toHaveLength(1);
    expect(stats.payoutTable[0]!.roundCount).toBe(2);
  });

  it("agrees identically with declared archive odds across all golden fixtures v1-v8", () => {
    const v1 = loadVerified(V1_FIXTURE);
    if (v1.kind !== "v1-illustrative") throw new Error("expected v1");
    const v1Stats = computePoolStats(v1);
    expect(shareEquals(v1Stats.rtp, v1.rtp)).toBe(true);
    expect(shareEquals(v1Stats.hitRate, v1.hitRate)).toBe(true);
    expect(shareEquals(v1Stats.totalMass, ONE_SHARE)).toBe(true);
    expect(v1Stats.roundCount).toBe(v1.pool.length);
    expect(v1Stats.eventCount).toBe(v1.eventCount);
    expect(shareEquals(v1Stats.capHitRate, ZERO_SHARE)).toBe(true);
    expect(shareEquals(v1Stats.featureEntryRate, ZERO_SHARE)).toBe(true);

    const fixtures = [
      "run-v2-core.tar",
      "run-v3-supplemented.tar",
      "run-v4-max-return.tar",
      "run-v5-pinned.tar",
      "run-v6-fitted.tar",
      "run-v7-free-spins.tar",
      "run-v8-composed-per-bucket.tar",
    ];
    for (const name of fixtures) {
      const archive = loadRunFixture(name);
      const stats = computePoolStats(archive);
      expect(shareEquals(stats.totalMass, ONE_SHARE)).toBe(true);
      expect(shareEquals(stats.rtp, archive.odds.rtp)).toBe(true);
      expect(shareEquals(stats.hitRate, archive.odds.hitRate)).toBe(true);
      expect(stats.roundCount).toBe(archive.odds.roundCount);
      expect(stats.eventCount).toBe(archive.odds.eventCount);
      expect(stats.variance).toBeGreaterThanOrEqual(0);
      expect(stats.standardDeviation).toBeCloseTo(
        Math.sqrt(stats.variance),
        12,
      );
      expect(stats.volatilityIndex).toBeCloseTo(
        1.96 * stats.standardDeviation,
        12,
      );

      let bandMass = ZERO_SHARE;
      let bandRounds = 0;
      for (const band of stats.payoutBands) {
        bandMass = addShare(bandMass, band.probability);
        bandRounds += band.roundCount;
      }
      expect(shareEquals(bandMass, ONE_SHARE)).toBe(true);
      expect(bandRounds).toBe(stats.roundCount);
    }
  });

  it("computes capHitRate for policy-governed v4+ rounds that finish without hard-cap", () => {
    // Verify golden v4 fixture reports positive capHitRate matching its capped rounds.
    const v4 = loadRunFixture("run-v4-max-return.tar");
    const v4Stats = computePoolStats(v4);
    let expectedV4CapRate = ZERO_SHARE;
    for (const row of v4.pool) {
      const raw = row.rawAward ?? row.payout;
      if (raw > row.payout || raw >= v4.allocation.identity.cap) {
        expectedV4CapRate = addShare(expectedV4CapRate, row.weight);
      }
    }
    expect(expectedV4CapRate.numerator).toBeGreaterThan(0n);
    expect(shareEquals(v4Stats.capHitRate, expectedV4CapRate)).toBe(true);

    // Synthetic policy-governed pool where every round ends with reason "finished" (no hard-cap).
    const cap = 5n * WAGER_UNITS;
    const synthetic = makeSyntheticRunArchive(
      [
        { ordinal: 0, payout: 0n, weight: makeShare(1, 4) },
        { ordinal: 1, payout: 2n * WAGER_UNITS, weight: makeShare(1, 4) },
        {
          ordinal: 2,
          payout: cap,
          rawAward: 8n * WAGER_UNITS,
          weight: makeShare(1, 4),
        },
        {
          ordinal: 3,
          payout: cap,
          rawAward: cap,
          weight: makeShare(1, 8),
        },
        { ordinal: 4, payout: cap, weight: makeShare(1, 8) },
      ],
      cap,
    );
    const stats = computePoolStats(synthetic);
    // Ordinals 2 (rawAward > payout), 3 (rawAward === payout === cap), and 4 (fallback payout >= cap)
    // contribute 1/4 + 1/8 + 1/8 = 1/2.
    expect(shareEquals(stats.capHitRate, makeShare(1, 2))).toBe(true);
  });

  it("advances block counter across multi-block (>256-bit) seeded sampling streams", () => {
    // Total weight 2^260 requires 33 bytes (> 1 SHA-256 block of 32 bytes), exercising block = 0 and block = 1.
    // Because totalWeight is a power of 2, rejection sampling accepts on attempt 0 deterministically.
    const totalWeight = 1n << 260n;
    const archive = makeSyntheticRunArchive([
      { ordinal: 0, payout: 0n, weight: makeShare(1n, totalWeight) },
      {
        ordinal: 1,
        payout: 2n * WAGER_UNITS,
        weight: makeShare(totalWeight - 1n, totalWeight),
      },
    ]);
    const sampler = new PoolSampler(archive);
    expect(sampler.totalWeight).toBe(totalWeight);

    const seed = deriveSeedFromString("multi-block-stream-audit");
    const counter = 42n;
    const sampled = sampler.sampleBySeed(seed, counter);
    expect(sampled.drawAttempts).toBe(1);

    // Independently derive the 33-byte stream for attempt 0, block 0 and block 1 using SHA-256.
    const domain = new TextEncoder().encode("emotiona-consumer-pool-v1\0");
    const makeBlock = (blockIndex: number): Uint8Array => {
      const input = new Uint8Array(domain.length + 32 + 8 + 4 + 4);
      input.set(domain, 0);
      input.set(seed, domain.length);
      const view = new DataView(
        input.buffer,
        input.byteOffset + domain.length + 32,
        16,
      );
      view.setBigUint64(0, counter, false);
      view.setUint32(8, 0, false);
      view.setUint32(12, blockIndex, false);
      return sha256Bytes(input);
    };

    const block0 = makeBlock(0);
    const block1 = makeBlock(1);
    expect(block1[0]).not.toBe(block0[0]);

    const expectedBytes = new Uint8Array(33);
    expectedBytes.set(block0, 0);
    expectedBytes[32] = block1[0]!;
    // 260 bits = 32 * 8 + 4 bits -> top byte masked to 0x0f.
    expectedBytes[0] = expectedBytes[0]! & 0x0f;

    let expectedDraw = 0n;
    for (const byte of expectedBytes) {
      expectedDraw = (expectedDraw << 8n) | BigInt(byte);
    }
    expect(sampled.draw).toBe(expectedDraw);
  });
});
