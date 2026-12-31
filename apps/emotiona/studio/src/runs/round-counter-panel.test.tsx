import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as transport from "../auth/service-transport";
import { enableRoundCounter } from "../editor/grid-effects-editor";
import { fitHit, fitRtp } from "../fit/fit-ranking";
import { decodeGeneticProgress, decodeGeneticReport } from "../fit/fit-service";
import type { GeneticFitSettings } from "../fit/fit-settings";
import { decodeLinesDraft, type LinesDraft } from "../model/lines-draft";
import { orchardLines } from "../model/lines-starter";
import { RoundCounterAnalysisPanel } from "./round-counter-panel";

afterEach(() => {
  vi.restoreAllMocks();
});

function makeCompatible12xDraft(capMicros: bigint): LinesDraft {
  const base = decodeLinesDraft(orchardLines);
  const compatible: LinesDraft = {
    ...base,
    strips: [
      ["cherry", "lemon", "bell", "star"],
      ["cherry", "lemon", "bell", "star"],
      ["cherry", "lemon", "bell"],
      ["lemon", "bell"],
      ["lemon", "bell"],
    ],
    awards: base.awards.filter((a) => a.symbolId !== "seven"),
    targets: {
      cap: capMicros,
      zero: {
        share: { kind: "locked", value: { numerator: 3n, denominator: 4n } },
      },
      ranges: [
        {
          lower: 1n,
          upper: capMicros,
          share: { kind: "locked", value: { numerator: 1n, denominator: 4n } },
          exacts: [],
          remainder: {
            share: {
              kind: "flexible",
              value: { numerator: 1n, denominator: 1n },
            },
            mean: { numerator: 2n, denominator: 1n },
          },
        },
      ],
    },
  };
  return enableRoundCounter(compatible);
}

describe("RoundCounterAnalysisPanel export cap gate", () => {
  it("blocks download instead of silently raising cap when 2x cap is below 12x maxCombinedAward", async () => {
    const mockAnalysis = {
      markerSymbolId: "cherry",
      wildSymbolId: "seven",
      threshold: 7,
      totalCombinations: 32,
      maxCombinedAward: "12000000",
      period: 1,
      reachableStates: [0, 1, 2, 3, 4, 5, 6],
      stationaryWeights: Array.from({ length: 7 }, () => ({
        numerator: "1",
        denominator: "7",
      })),
      transitions: Array.from({ length: 7 }, () =>
        Array.from({ length: 7 }, () => ({
          numerator: "1",
          denominator: "7",
        })),
      ),
      stateMeanReturns: Array.from({ length: 7 }, () => ({
        numerator: "1",
        denominator: "2",
      })),
      stateHitRates: Array.from({ length: 7 }, () => ({
        numerator: "1",
        denominator: "4",
      })),
      stateConversionRates: Array.from({ length: 7 }, () => ({
        numerator: "1",
        denominator: "4",
      })),
      stationaryRtp: { numerator: "1", denominator: "2" },
      stationaryHitRate: { numerator: "1", denominator: "4" },
      stationaryConversionRate: { numerator: "1", denominator: "4" },
    };

    const reqSpy = vi
      .spyOn(transport, "sendStudioRequest")
      .mockImplementation((url) => {
        if (url === "/api/studio/round-counter/analysis") {
          return Promise.resolve(
            new Response(JSON.stringify(mockAnalysis), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({ assessment: { blockers: [] } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      });

    // Configure 2x cap on a 12x maxCombinedAward fixture -> MUST block!
    const draft2x = makeCompatible12xDraft(2_000_000n);
    render(<RoundCounterAnalysisPanel draft={draft2x} showPackageDownload />);

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        /Export blocked.*2×.*below.*12\.00×/i,
      ),
    );
    const btn = screen.getByRole("button", {
      name: /Download v10 state-conditioned package/i,
    });
    expect(btn).toBeDisabled();
    // No package download request was sent with a silently raised cap!
    expect(
      reqSpy.mock.calls.some(
        ([url]) => url === "/api/studio/round-counter/package",
      ),
    ).toBe(false);
  });

  it("blocks download when Targets feasibility has unresolved blockers (e.g. reweighting-disabled)", async () => {
    const mockAnalysis = {
      markerSymbolId: "cherry",
      wildSymbolId: "seven",
      threshold: 7,
      totalCombinations: 32,
      maxCombinedAward: "12000000",
      period: 1,
      reachableStates: [0, 1, 2, 3, 4, 5, 6],
      stationaryWeights: Array.from({ length: 7 }, () => ({
        numerator: "1",
        denominator: "7",
      })),
      transitions: Array.from({ length: 7 }, () =>
        Array.from({ length: 7 }, () => ({
          numerator: "1",
          denominator: "7",
        })),
      ),
      stateMeanReturns: Array.from({ length: 7 }, () => ({
        numerator: "1",
        denominator: "2",
      })),
      stateHitRates: Array.from({ length: 7 }, () => ({
        numerator: "1",
        denominator: "4",
      })),
      stateConversionRates: Array.from({ length: 7 }, () => ({
        numerator: "1",
        denominator: "4",
      })),
      stationaryRtp: { numerator: "1", denominator: "2" },
      stationaryHitRate: { numerator: "1", denominator: "4" },
      stationaryConversionRate: { numerator: "1", denominator: "4" },
    };

    vi.spyOn(transport, "sendStudioRequest").mockImplementation((url) => {
      if (url === "/api/studio/round-counter/analysis") {
        return Promise.resolve(
          new Response(JSON.stringify(mockAnalysis), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            assessment: { blockers: [{ code: "reweighting-disabled" }] },
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        ),
      );
    });

    const draft12x = makeCompatible12xDraft(12_000_000n);
    render(<RoundCounterAnalysisPanel draft={draft12x} showPackageDownload />);

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        /Export blocked by Targets.*reweighting is disabled/i,
      ),
    );
    expect(
      screen.getByRole("button", {
        name: /Download v10 state-conditioned package/i,
      }),
    ).toBeDisabled();
  });
});

describe("Exact stationary optimizer progress & report decoding (27 and >4096 stops)", () => {
  const mathHash = "a".repeat(64);
  const targetHash = "b".repeat(64);
  const settings: GeneticFitSettings = {
    config: {
      preset: "quick",
      generations: 2,
      populationSize: 4,
      trainingRounds: 32,
      holdoutRounds: 256,
      holdoutTopK: 4,
    },
    maxSeconds: 30,
    sampleSeed: new Array<number>(32).fill(1),
    cap: "20000000",
    targetRtp: "960000",
    targetHitPpm: 250_000,
    priority: { rtp: 100, hit: 0, edits: 0, diversity: 0 },
    awards: [],
    counts: [],
    ties: [],
    awardOrder: [],
    stopLocks: [],
    countLocks: [],
    stripArrangements: [],
    constraints: {
      requiredPayouts: [],
    },
  };

  for (const stopCount of [27, 6_561]) {
    it(`decodes exact stationary metrics cleanly for ${stopCount} stops`, () => {
      const exactMetrics = {
        rounds: stopCount,
        eligibleRounds: stopCount,
        hits: Math.floor(stopCount / 4),
        totalUnits: String(BigInt(stopCount) * 500_000n),
        distinctPayouts: 3,
        maxPayout: "12000000",
        exactRtp: { numerator: "234375", denominator: "576992" },
        exactHitRate: { numerator: "234375", denominator: "1153984" },
      };

      const progress = decodeGeneticProgress(
        {
          version: 2,
          driver: "lines-optimizer-v2",
          id: "job-1",
          snapshotHash: mathHash,
          state: "running",
          failure: null,
          phase: "evolving",
          cursor: 1,
          seedCount: 2,
          since: 0,
          method: "exact",
          trainingRounds: stopCount,
          holdoutRounds: 0,
          totalGenerations: 2,
          generationsCompleted: 1,
          holdoutSteps: 0,
          populationSize: 4,
          totalEvaluated: 4,
          uniqueEvaluated: 4,
          baselineTrainingMetrics: exactMetrics,
          rejections: {},
          generations: [],
        },
        { id: "job-1", mathHash, cap: 20_000_000n },
      );
      expect(progress.method).toBe("exact");
      expect(progress.trainingRounds).toBe(stopCount);
      expect(progress.baselineTrainingMetrics?.rounds).toBe(stopCount);
      expect(progress.baselineTrainingMetrics?.exactRtp).toEqual({
        numerator: "234375",
        denominator: "576992",
      });

      const report = decodeGeneticReport(
        {
          version: 2,
          driver: "lines-optimizer-v2",
          snapshotHash: mathHash,
          targetHash,
          method: "exact",
          support: {
            awards: [],
            counts: [],
            stripArrangements: [],
            ruleAwards: [],
            gridCollect: [],
            baseWeights: null,
            featureWeights: null,
            gridRefill: null,
            freeSpinsRules: null,
            modeGenes: {},
            blocks: [],
          },
          trainingRounds: stopCount,
          holdoutRounds: 0,
          totalGenerations: 2,
          generationsCompleted: 2,
          populationSize: 4,
          eligibleEdits: 1,
          priority: { rtp: 100, hit: 0, edits: 0, diversity: 0 },
          totalEvaluated: 8,
          uniqueEvaluated: 8,
          holdoutVerified: false,
          stopReason: "iteration-limit",
          baselineMetrics: exactMetrics,
          baselineTrainingMetrics: exactMetrics,
          ranked: [],
          rejections: {},
          generations: [],
        },
        { mathHash, targetHash, settings },
        { cursor: 2, seedCount: 2, failure: null },
      );
      expect(report.trainingRounds).toBe(stopCount);
      expect(report.baseline?.rounds).toBe(stopCount);
      expect(fitRtp(report.baseline!)).toEqual({
        numerator: 234375n,
        denominator: 576992n,
      });
      expect(fitHit(report.baseline!)).toEqual({
        numerator: 234375n,
        denominator: 1153984n,
      });
    });
  }

  it("continues to reject sampled trainingRounds > 4096", () => {
    expect(() =>
      decodeGeneticProgress(
        {
          version: 2,
          driver: "lines-optimizer-v2",
          id: "job-sampled",
          snapshotHash: mathHash,
          state: "running",
          failure: null,
          phase: "evolving",
          cursor: 1,
          seedCount: 2,
          since: 0,
          method: "sampled",
          trainingRounds: 6_561,
          holdoutRounds: 256,
          totalGenerations: 2,
          generationsCompleted: 1,
          holdoutSteps: 0,
          populationSize: 4,
          totalEvaluated: 4,
          uniqueEvaluated: 4,
          baselineTrainingMetrics: null,
          rejections: {},
          generations: [],
        },
        { id: "job-sampled", mathHash, cap: 20_000_000n },
      ),
    ).toThrow();
  });
});
