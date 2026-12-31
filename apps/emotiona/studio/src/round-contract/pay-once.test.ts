import { describe, expect, it, vi } from "vitest";
import { sweepParameters } from "../analysis/sweep";
import {
  decodeLinesDraft,
  linesAuthoringJson,
  resizeDraftDimensions,
} from "../model/lines-draft";
import { orchardLines } from "../model/lines-starter";
import {
  fetchJobPlaytest,
  fetchNaturalPlaytest,
  PlaytestRequestError,
} from "../playtest/client";
import { composedEvaluatorVersion } from "../round-contract/composed";
import { resolveLines, resolveLinesMath } from "../round-contract/resolution";
import { projectFrame } from "../round-player/frame";
import { readPlayback } from "../round-player/source";
import {
  GenerationRequestError,
  formatRoundFailureMessage,
} from "../runs/client";
import * as transport from "../auth/service-transport";

function makePayOnceBaseDraft(options?: {
  readonly masked?: boolean;
  readonly untilNoWin?: boolean;
}) {
  const masked = options?.masked === true;
  const untilNoWin = options?.untilNoWin === true;
  return decodeLinesDraft({
    ...orchardLines,
    source: "independent",
    cellWeights: orchardLines.symbols.map((s) => [s.id, 1]),
    winRules: {
      between: "sum",
      stack: "highest",
      wilds: [],
      multipliers: [],
      rules: [
        {
          id: "pay-cherry",
          kind: "ways",
          direction: "left-to-right",
          minimum: 3,
          priority: 10,
          exclusive: false,
          overlap: true,
          within: "sum",
          symbols: ["cherry"],
          awards: [
            { count: 3, amount: "7000000" },
            { count: 4, amount: "5000000" },
            { count: 5, amount: "4000000" },
          ],
          payOnce: true,
        },
        {
          id: "pay-lemon",
          kind: "ways",
          direction: "left-to-right",
          minimum: 3,
          priority: 5,
          exclusive: false,
          overlap: true,
          within: "sum",
          symbols: ["lemon"],
          awards: [
            { count: 3, amount: "3000000" },
            { count: 4, amount: "11000000" },
            { count: 5, amount: "20000000" },
          ],
          payOnce: true,
        },
      ],
      ...(masked && {
        layout: { heights: [3, 3, 3, 3, 3], inactive: [[4, 2]] },
      }),
    },
    ...(untilNoWin && {
      gridEffects: {
        repeat: "cascade",
        limit: 32,
        untilNoWin: true,
        refill: orchardLines.symbols.map((s) => [s.id, 1]),
        actions: [],
      },
    }),
  });
}

describe("Slice 11 Studio payOnce and untilNoWin integration", () => {
  it("routes even masked 5x3 payOnce drafts through Evaluator 8", async () => {
    const maskedDraft = makePayOnceBaseDraft({ masked: true });
    const json = linesAuthoringJson(maskedDraft);
    const parsed = JSON.parse(json) as Record<string, unknown>;
    expect(parsed.evaluatorVersion).toBe(composedEvaluatorVersion);
    expect(parsed.layout).toEqual({
      heights: [3, 3, 3, 3, 3],
      inactive: [[4, 2]],
    });
    const resolved = await resolveLines(json);
    expect(resolved.mathHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(
      resolveLinesMath(json).composed?.base.winRules.rules[0]?.payOnce,
    ).toBe(true);
  });

  it("rejects reel resizes that invalidate a payOnce award table while allowing row-only resizes", () => {
    const draft = makePayOnceBaseDraft({ untilNoWin: true });

    // Row-only resize preserves reel count 5 and exact spans 3..5 + untilNoWin.
    const taller = resizeDraftDimensions(draft, { reels: 5, rows: 4 });
    expect(taller.dimensions).toEqual({ reels: 5, rows: 4 });
    expect(taller.gridEffects?.untilNoWin).toBe(true);
    expect(taller.gridEffects?.limit).toBe(32);

    // Reel changes invalidate the exact span table and report the mode clearly.
    expect(() => resizeDraftDimensions(draft, { reels: 4, rows: 3 })).toThrow(
      /\[base · winRules\].*invalidates/i,
    );
    expect(() => resizeDraftDimensions(draft, { reels: 6, rows: 3 })).toThrow(
      /\[base · winRules\].*invalidates/i,
    );
    expect(() => resizeDraftDimensions(draft, { reels: 2, rows: 3 })).toThrow(
      /\[base · winRules\].*at least 3 reels/i,
    );
  });

  it("explains untilNoWin conflicts by mode during draft decoding", () => {
    // Base mode conflict: untilNoWin with ordinary line win rules.
    expect(() =>
      decodeLinesDraft({
        ...orchardLines,
        winRules: {
          between: "sum",
          stack: "highest",
          wilds: [],
          multipliers: [],
          rules: [
            {
              id: "lines",
              kind: "line",
              direction: "left-to-right",
              minimum: 3,
              priority: 0,
              exclusive: false,
              overlap: true,
              within: "highest-per-path",
              symbols: [],
              awards: [],
            },
          ],
        },
        gridEffects: {
          repeat: "cascade",
          limit: 32,
          untilNoWin: true,
          refill: [["cherry", 1]],
          actions: [],
        },
      }),
    ).toThrow(/untilNoWin|Until no win/i);

    // Child mode conflict: Free Spins inherits untilNoWin from base but overrides Win Rules to classic lines.
    const baseDraft = makePayOnceBaseDraft({ untilNoWin: true });
    expect(() =>
      decodeLinesDraft({
        ...baseDraft,
        freeSpins: {
          modeId: "free-spins",
          symbolId: "star",
          entryThreshold: 3,
          retriggerThreshold: 3,
          initialSpins: 5,
          retriggerSpins: 2,
          initialMultiplier: 1,
          multiplierIncrement: 0,
        },
        modeOverrides: {
          "free-spins": {
            winRules: {
              between: "sum",
              stack: "highest",
              wilds: [],
              multipliers: [],
              rules: [
                {
                  id: "lines",
                  kind: "line",
                  direction: "left-to-right",
                  minimum: 3,
                  priority: 0,
                  exclusive: false,
                  overlap: true,
                  within: "highest-per-path",
                  symbols: [],
                  awards: [],
                },
              ],
            },
          },
        },
      }),
    ).toThrow(/\[free-spins · gridEffects\]/);
  });

  it("names the mode and section of every base conflict", async () => {
    const base = makePayOnceBaseDraft({ untilNoWin: true });
    const winRules = base.winRules!;
    const gridEffects = base.gridEffects!;
    const conflicts = [
      {
        draft: {
          ...base,
          winRules: {
            ...winRules,
            wilds: [{ symbolId: "star", excludes: [], ownPay: false }],
          },
        },
        message:
          /^\[base · winRules\] Pay once per symbol does not allow wild symbols/u,
      },
      {
        draft: {
          ...base,
          winRules: {
            ...winRules,
            rules: winRules.rules.map((rule) => ({ ...rule, payOnce: false })),
          },
        },
        message: /^\[base · gridEffects\] Until no win cascades require/u,
      },
      {
        draft: {
          ...base,
          gridEffects: {
            ...gridEffects,
            actions: [
              {
                id: "held",
                kind: "hold" as const,
                select: { kind: "symbol" as const, id: "cherry" },
              },
            ],
          },
        },
        message: /^\[base · gridEffects\] Until no win excludes/u,
      },
    ];
    for (const { draft, message } of conflicts) {
      expect(() => decodeLinesDraft(draft)).toThrow(message);
      await expect(
        (async () => resolveLines(linesAuthoringJson(draft)))(),
      ).rejects.toThrow(message);
    }
  });

  it("disables repeat-limit sweeps when untilNoWin is enabled while keeping refill weight sweeps", () => {
    const untilDraft = makePayOnceBaseDraft({ untilNoWin: true });
    const params = sweepParameters(untilDraft, "base");
    expect(params.some((p) => p.key === "grid-effects:limit")).toBe(false);
    expect(
      params.some(
        (p) => p.kind === "grid-effects" && p.target.kind === "refill",
      ),
    ).toBe(true);
  });

  it("preserves cascadeRemoved from preceding accepted win positions even on identical refills", () => {
    const grid = [
      ["cherry", "cherry", "lemon"],
      ["cherry", "lemon", "star"],
      ["cherry", "cherry", "lemon"],
      ["lemon", "star", "star"],
      ["cherry", "star", "star"],
    ];
    const playback = readPlayback({
      kind: "natural",
      protocol: "seeded-v1",
      round: {
        version: 1,
        streamVersion: 1,
        evaluatorVersion: 8,
        dimensions: { reels: 5, rows: 3 },
        snapshotId: "a".repeat(64),
        seed: Array.from({ length: 32 }, () => 0),
        wager: "1000000",
        rules: { stepLimit: 16_384, cap: "50000000" },
        total: "18000000",
        events: [
          {
            sequence: 0,
            modePath: ["base"],
            delta: "0",
            runningTotal: "0",
            payload: {
              kind: "round-started",
              dimensions: { reels: 5, rows: 3 },
            },
          },
          {
            sequence: 1,
            modePath: ["base"],
            delta: "0",
            runningTotal: "0",
            payload: { kind: "spin-started" },
          },
          {
            sequence: 2,
            modePath: ["base"],
            delta: "0",
            runningTotal: "0",
            payload: {
              kind: "grid-revealed",
              stops: [0, 0, 0, 0, 0],
              columns: grid,
            },
          },
          {
            sequence: 3,
            modePath: ["base"],
            delta: "0",
            runningTotal: "0",
            payload: {
              kind: "win-rules-evaluated",
              candidates: [
                {
                  id: "grid-3.win-0",
                  ruleId: "pay-lemon",
                  lineId: null,
                  symbolId: "lemon",
                  positions: [
                    [0, 2],
                    [1, 1],
                    [2, 2],
                    [3, 0],
                  ],
                  base: "11000000",
                  bonuses: [],
                  multiplier: "1",
                  amount: "11000000",
                  disposition: "accepted",
                },
                {
                  id: "grid-3.win-1",
                  ruleId: "pay-cherry",
                  lineId: null,
                  symbolId: "cherry",
                  positions: [
                    [0, 0],
                    [0, 1],
                    [1, 0],
                    [2, 0],
                    [2, 1],
                  ],
                  base: "7000000",
                  bonuses: [],
                  multiplier: "1",
                  amount: "7000000",
                  disposition: "accepted",
                },
              ],
            },
          },
          {
            sequence: 4,
            modePath: ["base"],
            delta: "11000000",
            runningTotal: "11000000",
            payload: {
              kind: "award-applied",
              id: "grid-3.win-0",
              requested: "11000000",
            },
          },
          {
            sequence: 5,
            modePath: ["base"],
            delta: "7000000",
            runningTotal: "18000000",
            payload: {
              kind: "award-applied",
              id: "grid-3.win-1",
              requested: "7000000",
            },
          },
          {
            sequence: 6,
            modePath: ["base"],
            delta: "0",
            runningTotal: "18000000",
            payload: {
              kind: "grid-transformed",
              action: "cascade",
              operation: "cascade",
              before: grid,
              after: grid,
              positions: [],
              held: [],
              drawSequences: [],
              collected: "0",
            },
          },
          {
            sequence: 7,
            modePath: ["base"],
            delta: "0",
            runningTotal: "18000000",
            payload: { kind: "round-completed", reason: "finished" },
          },
        ],
      },
    });
    const cascadeEvent = playback.events.find(
      (event) =>
        event.payload.kind === "grid-transformed" &&
        event.payload.operation === "cascade",
    );
    expect(cascadeEvent).toBeDefined();
    const frame = projectFrame(playback, cascadeEvent!);
    expect(frame.removed.size).toBe(9);
    expect(frame.removed.has("4,0")).toBe(false);
    expect(frame.removed.has("0,0")).toBe(true);
    expect(frame.removed.has("3,0")).toBe(true);
  });

  it("decodes structured roundFailure details in both natural playtest and generation job playtest clients", async () => {
    const mathHash = "a".repeat(64);
    const sessionRef = "b".repeat(64);
    const seedRef = "c".repeat(64);

    vi.spyOn(transport, "sendStudioRequest").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: "grid_repeat_limit",
            message: "The cascade still has winning cells at its repeat limit.",
            path: "round",
            reason: "grid_repeat_limit",
            mathHash,
            sessionRef,
            seedRef,
            spinIndex: 1,
          },
        }),
        { status: 422, headers: { "Content-Type": "application/json" } },
      ),
    );

    let caughtNatural: unknown;
    try {
      await fetchNaturalPlaytest(
        {
          draft: "{}",
          mathHash,
          sessionSeed: sessionRef,
          startIndex: 0,
          count: 3,
          rules: { stepLimit: 4096, cap: 5_000_000n },
        },
        new AbortController().signal,
      );
    } catch (error) {
      caughtNatural = error;
    }
    expect(caughtNatural).toBeInstanceOf(PlaytestRequestError);
    const natErr = caughtNatural as PlaytestRequestError;
    expect(natErr.code).toBe("grid_repeat_limit");
    expect(natErr.roundFailure).toEqual({
      reason: "grid_repeat_limit",
      mathHash,
      sessionRef,
      seedRef,
      spinIndex: 1,
    });
    expect(
      formatRoundFailureMessage(natErr.message, natErr.roundFailure),
    ).toContain("spin #2");

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: "sample_unavailable",
            message:
              "A playtest cascade still has winning cells at its repeat limit.",
            path: "round",
            reason: "grid_repeat_limit",
            mathHash,
            sessionRef,
            seedRef,
            spinIndex: 2,
          },
        }),
        { status: 422, headers: { "Content-Type": "application/json" } },
      ),
    );

    let caughtJob: unknown;
    try {
      await fetchJobPlaytest(
        {
          jobId: "0".repeat(32),
          owner: "tester",
          inputDigest: "1".repeat(64),
          resultDigest: "2".repeat(64),
          source: "natural",
          sessionSeed: sessionRef,
          startIndex: 0,
          count: 3,
        },
        new AbortController().signal,
      );
    } catch (error) {
      caughtJob = error;
    }
    expect(caughtJob).toBeInstanceOf(GenerationRequestError);
    const jobErr = caughtJob as GenerationRequestError;
    expect(jobErr.code).toBe("sample_unavailable");
    expect(jobErr.roundFailure).toEqual({
      reason: "grid_repeat_limit",
      mathHash,
      sessionRef,
      seedRef,
      spinIndex: 2,
    });
  });
});
