import { describe, expect, it } from "vitest";
import { readBreakdown } from "./breakdown";
import type { Analysis } from "./evidence";
import type { SampleSelection } from "./sampling";

const digest = "c".repeat(64);
const fingerprint = "d".repeat(64);

function makeContext(): { selection: SampleSelection; analysis: Analysis } {
  const selection = {
    owner: "tester",
    run: {
      id: "0123456789abcdef0123456789abcdef",
      inputDigest: digest,
      resultDigest: digest,
    },
  } as unknown as SampleSelection;
  const analysis = {
    mathHash: digest,
    final: {
      coverage: { numerator: 1n, denominator: 1n },
      rtp: { numerator: 12n, denominator: 1n },
      ranges: [],
    },
    planned: {
      ranges: [],
    },
    outcomesByOrdinal: new Map([
      [
        0,
        {
          ordinal: 0,
          payout: 12_000_000n,
          probability: { numerator: 1n, denominator: 1n },
          traceHash: digest,
        },
      ],
    ]),
  } as unknown as Analysis;
  return { selection, analysis };
}

describe("analysis breakdown for Evaluator 8", () => {
  it("accepts v8 event sequences up to 16,385 and attributes fullGridBonus and deferred lock coins without counting Hold & Spin resets", () => {
    const { selection, analysis } = makeContext();
    const payload = {
      version: 1,
      inputDigest: digest,
      resultDigest: digest,
      payout: null,
      breakdown: {
        coverage: { numerator: "1", denominator: "1" },
        missing: { numerator: "0", denominator: "1" },
        unexamined: { numerator: "0", denominator: "1" },
        creditedRtp: { numerator: "12", denominator: "1" },
        unexaminedRtp: { numerator: "0", denominator: "1" },
        seeds: 1,
        grids: 1,
        patterns: 1,
        experiences: [
          {
            fingerprint,
            chance: { numerator: "1", denominator: "1" },
            events: [{ ordinal: 0, sequence: 16_385 }],
          },
        ],
        awards: [
          [
            {
              mode: ["base", "hold-spin"],
              rule: "full-grid-bonus",
              line: null,
              symbol: null,
            },
            {
              rtp: { numerator: "10", denominator: "1" },
              events: [{ ordinal: 0, sequence: 12_000 }],
            },
          ],
          [
            {
              mode: ["base", "hold-spin"],
              rule: "lock-coins",
              line: null,
              symbol: "COIN",
            },
            {
              rtp: { numerator: "2", denominator: "1" },
              events: [{ ordinal: 0, sequence: 16_384 }],
            },
          ],
        ],
        tags: [
          "First line pay",
          "Longer-run difference",
          "Symbol collection",
          "Opening board",
          "Later boards",
        ].map((label) => [
          label,
          { rtp: { numerator: "1", denominator: "1" }, events: [] },
        ]),
        features: [
          [
            ["base", "hold-spin"],
            {
              entryProbability: { numerator: "1", denominator: "1" },
              visitsPerRound: { numerator: "1", denominator: "1" },
              retriggersPerRound: { numerator: "0", denominator: "1" },
              resetsPerRound: { numerator: "2", denominator: "1" },
              rtp: { numerator: "12", denominator: "1" },
              entries: [{ ordinal: 0, sequence: 5000 }],
              retriggers: [],
              resets: [{ ordinal: 0, sequence: 8500 }],
            },
          ],
        ],
      },
    };

    const decoded = readBreakdown(payload, selection, analysis, "");
    expect(decoded.awards).toHaveLength(2);
    expect(decoded.features[0]?.retriggersPerRound).toEqual({
      numerator: 0n,
      denominator: 1n,
    });
    expect(decoded.features[0]?.resetsPerRound).toEqual({
      numerator: 2n,
      denominator: 1n,
    });
    expect(decoded.features[0]?.resets).toEqual([
      { ordinal: 0, sequence: 8500 },
    ]);
    expect(decoded.experiences[0]?.events[0]?.sequence).toBe(16_385);

    // Sequence beyond maxComposedSteps + 1 is rejected
    const oversized = structuredClone(payload);
    oversized.breakdown.experiences[0]!.events[0]!.sequence = 16_386;
    expect(() => readBreakdown(oversized, selection, analysis, "")).toThrow();
  });
});
