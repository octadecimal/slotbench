import { createHash, webcrypto } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GenerationEvidenceError, GenerationOwnerError } from "../runs/client";
import type { SavedGenerationRun } from "../runs/selection";
import {
  downloadPackage,
  readReadiness,
  readReplay,
  requiredEventCapabilitiesForDefinition,
} from "./client";

const digest = "a".repeat(64);
const zero = { numerator: "0", denominator: "1" };
const readiness = {
  verifiedBlock: null,
  developmentBlock: null,
  revision: null,
  evaluatorVersion: 5,
  streamVersion: 1,
  mathHash: digest,
  planHash: digest,
  runHash: digest,
  checkpointSha256: digest,
  cap: "8000000",
  maximum: "5000000",
  coverageComplete: true,
  missingProbability: zero,
  missingPayouts: [],
  assignedRtp: zero,
  assignedHitRate: zero,
  plannedRtp: zero,
  plannedHitRate: zero,
  shortfalls: [],
  rounds: [[0, "5000000"]],
  roundCount: 1,
  definition: [],
  targets: {},
  samplePool: [],
  payoutWeights: [],
  developmentGaps: [],
  visualKitAvailable: false,
  visualKitAssetCount: 0,
};

describe("export readiness visual kit", () => {
  const ready = {
    ...readiness,
    requiredEventCapabilities: ["feature-transitions", "scoped-variables"],
  };

  it("decodes availability and the asset count", () => {
    expect(readReadiness(ready)).toMatchObject({
      visualKitAvailable: false,
      visualKitAssetCount: 0,
    });
    expect(
      readReadiness({
        ...ready,
        visualKitAvailable: true,
        visualKitAssetCount: 4,
      }),
    ).toMatchObject({ visualKitAvailable: true, visualKitAssetCount: 4 });
  });

  it.each([
    { visualKitAvailable: undefined },
    { visualKitAvailable: "true" },
    { visualKitAvailable: true, visualKitAssetCount: undefined },
    { visualKitAvailable: true, visualKitAssetCount: -1 },
    { visualKitAvailable: true, visualKitAssetCount: 1.5 },
    { visualKitAvailable: true, visualKitAssetCount: 33 },
    { visualKitAvailable: false, visualKitAssetCount: 1 },
  ])("rejects %o", (fields) => {
    expect(() => readReadiness({ ...ready, ...fields })).toThrow();
  });
});

describe("export readiness event capabilities", () => {
  it.each([
    { evaluator: 1, capabilities: [] },
    { evaluator: 5, capabilities: ["feature-transitions", "scoped-variables"] },
    { evaluator: 6, capabilities: ["topology-win-rules"] },
    {
      evaluator: 7,
      capabilities: ["topology-win-rules", "grid-transformations"],
    },
  ])(
    "accepts the exact contract for evaluator $evaluator",
    ({ evaluator, capabilities }) => {
      expect(
        readReadiness({
          ...readiness,
          evaluatorVersion: evaluator,
          requiredEventCapabilities: capabilities,
        }).requiredEventCapabilities,
      ).toEqual(capabilities);
    },
  );

  it.each([
    { evaluator: 1, capabilities: ["scoped-variables"] },
    { evaluator: 5, capabilities: null },
    { evaluator: 5, capabilities: undefined },
    { evaluator: 5, capabilities: {} },
    { evaluator: 5, capabilities: ["feature-transitions", 1] },
    { evaluator: 5, capabilities: ["feature-transitions", "unknown"] },
    { evaluator: 5, capabilities: ["scoped-variables", "feature-transitions"] },
    { evaluator: 5, capabilities: ["feature-transitions"] },
    { evaluator: 7, capabilities: ["grid-transformations"] },
    { evaluator: 9, capabilities: [] },
    { evaluator: 9, capabilities: null },
  ])(
    "rejects mismatched capabilities for evaluator $evaluator",
    ({ evaluator, capabilities }) => {
      expect(() =>
        readReadiness({
          ...readiness,
          evaluatorVersion: evaluator,
          requiredEventCapabilities: capabilities,
        }),
      ).toThrow("invalid generation evidence");
    },
  );

  it("derives v8 capabilities from the canonical composed definition", () => {
    const lineRule = {
      between: "sum",
      stack: "highest",
      wilds: [],
      multipliers: [],
      rules: [{ id: "paylines", kind: "line" }],
    };
    const waysRule = {
      between: "sum",
      stack: "highest",
      wilds: [],
      multipliers: [],
      rules: [{ id: "ways", kind: "ways" }],
    };
    const gridEffects = {
      repeat: "cascade",
      limit: 2,
      refill: [],
      actions: [],
    };
    const makeComposed = (
      layout: unknown,
      baseWinRules: unknown,
      baseGrid: unknown,
      overrides: unknown[],
      features: unknown[],
    ) => [
      "emotiona-composed-math",
      8,
      1,
      { reels: 5, rows: 3 },
      layout,
      ["base", ["A"], [["A"]], [], [], baseWinRules, baseGrid],
      overrides,
      features,
    ];
    const fsFeature = { modeId: "free-spins", behavior: { kind: "additive" } };
    const hsFeature = { modeId: "hold-spin", behavior: { kind: "reset" } };

    // Base-only v8 (line rules, no features, no grid effects) -> []
    expect(
      readReadiness({
        ...readiness,
        evaluatorVersion: 8,
        definition: makeComposed(null, lineRule, null, [], []),
        requiredEventCapabilities: [],
      }).requiredEventCapabilities,
    ).toEqual([]);

    // Cascading Free Spins v8 -> feature-transitions, scoped-variables, grid-transformations
    expect(
      readReadiness({
        ...readiness,
        evaluatorVersion: 8,
        definition: makeComposed(null, lineRule, gridEffects, [], [fsFeature]),
        requiredEventCapabilities: [
          "feature-transitions",
          "scoped-variables",
          "grid-transformations",
        ],
      }).requiredEventCapabilities,
    ).toEqual([
      "feature-transitions",
      "scoped-variables",
      "grid-transformations",
    ]);

    // Hold & Spin + Topology wrapped in maximum-return-math -> all 5 capabilities
    const wrappedHs = [
      "emotiona-maximum-return-math",
      makeComposed(
        { heights: [3, 3, 3, 3, 3], inactive: [[0, 0]] },
        waysRule,
        null,
        [["hold-spin", { gridEffects }]],
        [hsFeature],
      ),
      { version: 1, kind: "capped-continuation" },
    ];
    expect(
      readReadiness({
        ...readiness,
        evaluatorVersion: 8,
        definition: wrappedHs,
        requiredEventCapabilities: [
          "feature-transitions",
          "scoped-variables",
          "topology-win-rules",
          "grid-transformations",
          "locked-coins",
        ],
      }).requiredEventCapabilities,
    ).toEqual([
      "feature-transitions",
      "scoped-variables",
      "topology-win-rules",
      "grid-transformations",
      "locked-coins",
    ]);

    // Missing locked-coins on Hold & Spin must be rejected
    expect(() =>
      readReadiness({
        ...readiness,
        evaluatorVersion: 8,
        definition: wrappedHs,
        requiredEventCapabilities: [
          "feature-transitions",
          "scoped-variables",
          "topology-win-rules",
          "grid-transformations",
        ],
      }),
    ).toThrow("invalid generation evidence");
  });

  it("preserves an unsupported evaluator only when both package types are blocked", () => {
    const reason = "unsupported evaluator";
    expect(
      readReadiness({
        ...readiness,
        evaluatorVersion: 9,
        requiredEventCapabilities: null,
        verifiedBlock: reason,
        developmentBlock: reason,
      }),
    ).toMatchObject({
      requiredEventCapabilities: null,
      blocked: { verified: reason, development: reason },
    });
  });

  it("accepts 10,000 retained rounds with ordinals up to 499,999 and per-bucket policy", () => {
    const rounds = Array.from({ length: 10_000 }, (_, index) => [
      index === 9999 ? 499_999 : index,
      "5000000",
    ]);
    expect(
      readReadiness({
        ...readiness,
        evaluatorVersion: 1,
        requiredEventCapabilities: [],
        rounds,
        roundCount: 10_000,
        targets: { settings: { retentionPolicy: "per-bucket" } },
      }),
    ).toMatchObject({
      retentionPolicy: "per-bucket",
    });
  });

  it("validates retentionPolicy strictly at the readiness trust boundary", () => {
    expect(
      readReadiness({
        ...readiness,
        evaluatorVersion: 1,
        requiredEventCapabilities: [],
        targets: {},
      }).retentionPolicy,
    ).toBe("global-limit");
    expect(
      readReadiness({
        ...readiness,
        evaluatorVersion: 1,
        requiredEventCapabilities: [],
        targets: { settings: {} },
      }).retentionPolicy,
    ).toBe("global-limit");
    for (const invalidTarget of [
      { settings: { retentionPolicy: "perBucket" } },
      { settings: { retentionPolicy: 7 } },
      { settings: "not-an-object" },
    ]) {
      expect(() =>
        readReadiness({
          ...readiness,
          evaluatorVersion: 1,
          requiredEventCapabilities: [],
          targets: invalidTarget,
        }),
      ).toThrow("invalid generation evidence");
    }
  });

  it("derives alternate-wager and resolves Buy Bonus sparse feature inheritance against base identically to Rust", () => {
    const waysWinRules = {
      between: "sum",
      stack: "highest",
      wilds: [],
      multipliers: [],
      rules: [{ id: "ways", kind: "ways", awards: [] }],
    };
    const classicWinRules = {
      between: "sum",
      stack: "highest",
      wilds: [],
      multipliers: [],
      rules: [{ id: "lines", kind: "line", awards: [] }],
    };
    const cascadeGridEffects = {
      repeat: "cascade",
      limit: 5,
      refill: [["A", 1]],
      actions: [],
    };
    const baseTuple = [
      "base",
      ["A"],
      [["A"]],
      [],
      [],
      waysWinRules,
      cascadeGridEffects,
    ];
    const featureConfig = [
      {
        modeId: "free-spins",
        priority: 1,
        trigger: {
          symbolId: "A",
          from: ["base"],
          entryThreshold: 3,
          timing: "initial",
        },
        behavior: { kind: "additive", initialSpins: 8 },
      },
    ];
    const buyBonusWager = {
      kind: "buy-bonus",
      id: "buy-free-spins",
      cost: "100000000",
      featureModeId: "free-spins",
    };

    // 1. Buy Bonus where feature mode omits winRules and gridEffects (inherits both from base!)
    const inheritingBuyTuple = [
      "emotiona-composed-math",
      8,
      1,
      { reels: 5, rows: 3 },
      null,
      baseTuple,
      [["free-spins", {}]],
      featureConfig,
      buyBonusWager,
    ];
    expect(
      requiredEventCapabilitiesForDefinition(8, inheritingBuyTuple),
    ).toEqual([
      "feature-transitions",
      "scoped-variables",
      "topology-win-rules",
      "grid-transformations",
      "alternate-wager",
    ]);

    // 2. Buy Bonus where feature mode overrides winRules to classic line-only and explicitly disables gridEffects (null)
    const disabledBuyTuple = [
      "emotiona-composed-math",
      8,
      1,
      { reels: 5, rows: 3 },
      null,
      baseTuple,
      [["free-spins", { winRules: classicWinRules, gridEffects: null }]],
      featureConfig,
      buyBonusWager,
    ];
    expect(requiredEventCapabilitiesForDefinition(8, disabledBuyTuple)).toEqual(
      ["feature-transitions", "scoped-variables", "alternate-wager"],
    );

    // 3. Reject null 9th tuple element strictly
    const nullWagerTuple = [
      "emotiona-composed-math",
      8,
      1,
      { reels: 5, rows: 3 },
      null,
      baseTuple,
      [],
      featureConfig,
      null,
    ];
    expect(
      requiredEventCapabilitiesForDefinition(8, nullWagerTuple),
    ).toBeUndefined();

    // 4. Readiness extracts wager & wagerMode and validates alternate-wager capability
    const buyReadiness = readReadiness({
      ...readiness,
      evaluatorVersion: 8,
      definition: inheritingBuyTuple,
      requiredEventCapabilities: [
        "feature-transitions",
        "scoped-variables",
        "topology-win-rules",
        "grid-transformations",
        "alternate-wager",
      ],
    });
    expect(buyReadiness.wager).toBe(100_000_000n);
    expect(buyReadiness.wagerMode).toEqual(buyBonusWager);
  });
});

describe("readReplay and downloadPackage verification", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const savedRun: SavedGenerationRun = {
    id: "1".repeat(32),
    inputDigest: "b".repeat(64),
    resultDigest: "c".repeat(64),
  };

  function makeReplayRound(overrides: Record<string, unknown> = {}) {
    const payout = "5000000";
    return {
      version: 1,
      streamVersion: 1,
      evaluatorVersion: 1,
      snapshotId: digest,
      seed: Array<number>(32).fill(0),
      wager: "1000000",
      rules: { stepLimit: 64, cap: "8000000" },
      total: payout,
      events: [
        {
          sequence: 0,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "round-started" },
        },
        {
          sequence: 1,
          modePath: ["base"],
          delta: payout,
          runningTotal: payout,
          payload: { kind: "award-applied", id: "line-1", requested: payout },
        },
        {
          sequence: 2,
          modePath: ["base"],
          delta: "0",
          runningTotal: payout,
          payload: { kind: "round-completed", reason: "finished" },
        },
      ],
      ...overrides,
    };
  }

  it("verifies replayed trace identity, payout, cap, policy eligibility, and owner before/after fetch", async () => {
    const review = readReadiness({
      ...readiness,
      evaluatorVersion: 1,
      requiredEventCapabilities: [],
      rounds: [[0, "5000000"]],
      roundCount: 1,
    });
    const round = review.rounds[0]!;
    const { signal } = new AbortController();

    const stubReplayFetch = (
      traceBody: Record<string, unknown>,
      meBefore: Response = Response.json({ username: "alice", role: "member" }),
      meAfter: Response = Response.json({ username: "alice", role: "member" }),
    ) => {
      vi.stubGlobal(
        "fetch",
        vi
          .fn<typeof fetch>()
          .mockResolvedValueOnce(meBefore)
          .mockResolvedValueOnce(Response.json(traceBody))
          .mockResolvedValueOnce(meAfter),
      );
    };

    // Control: matching trace passes.
    stubReplayFetch(makeReplayRound());
    const ok = await readReplay(savedRun, "alice", review, round, signal);
    expect(ok.events.at(-1)?.runningTotal).toBe(5_000_000n);

    // Owner mismatch before or after fetch throws GenerationOwnerError.
    stubReplayFetch(
      makeReplayRound(),
      Response.json({ username: "bob", role: "member" }),
    );
    await expect(
      readReplay(savedRun, "alice", review, round, signal),
    ).rejects.toBeInstanceOf(GenerationOwnerError);

    stubReplayFetch(
      makeReplayRound(),
      Response.json({ username: "alice", role: "member" }),
      Response.json({ username: "bob", role: "member" }),
    );
    await expect(
      readReplay(savedRun, "alice", review, round, signal),
    ).rejects.toBeInstanceOf(GenerationOwnerError);

    // Mismatched snapshotId, cap, or final runningTotal vs round.payout throws GenerationEvidenceError.
    for (const mutated of [
      makeReplayRound({ snapshotId: "d".repeat(64) }),
      makeReplayRound({ rules: { stepLimit: 64, cap: "9000000" } }),
      makeReplayRound({
        total: "4000000",
        events: [
          {
            sequence: 0,
            modePath: ["base"],
            delta: "0",
            runningTotal: "0",
            payload: { kind: "round-started" },
          },
          {
            sequence: 1,
            modePath: ["base"],
            delta: "4000000",
            runningTotal: "4000000",
            payload: {
              kind: "award-applied",
              id: "line-1",
              requested: "4000000",
            },
          },
          {
            sequence: 2,
            modePath: ["base"],
            delta: "0",
            runningTotal: "4000000",
            payload: { kind: "round-completed", reason: "finished" },
          },
        ],
      }),
    ]) {
      stubReplayFetch(mutated);
      await expect(
        readReplay(savedRun, "alice", review, round, signal),
      ).rejects.toBeInstanceOf(GenerationEvidenceError);
    }

    // Pool-excluded round (poolEligible === false) must be rejected even if payout matches.
    const poolExclReview = readReadiness({
      ...readiness,
      evaluatorVersion: 1,
      requiredEventCapabilities: [],
      definition: [
        "emotiona-maximum-return-math",
        ["emotiona-lines-math", 1],
        { version: 1, kind: "pool-exclusion" },
      ],
      rounds: [[0, "9000000"]],
      roundCount: 1,
    });
    stubReplayFetch(
      makeReplayRound({
        total: "9000000",
        maximumReturn: {
          policy: { version: 1, kind: "pool-exclusion" },
          rawAward: "9000000",
          creditedAward: "9000000",
          poolEligible: false,
        },
        events: [
          {
            sequence: 0,
            modePath: ["base"],
            delta: "0",
            runningTotal: "0",
            payload: { kind: "round-started" },
          },
          {
            sequence: 1,
            modePath: ["base"],
            delta: "9000000",
            runningTotal: "9000000",
            payload: {
              kind: "award-applied",
              id: "line-1",
              requested: "9000000",
            },
          },
          {
            sequence: 2,
            modePath: ["base"],
            delta: "0",
            runningTotal: "9000000",
            payload: { kind: "round-completed", reason: "finished" },
          },
        ],
      }),
    );
    await expect(
      readReplay(
        savedRun,
        "alice",
        poolExclReview,
        poolExclReview.rounds[0]!,
        signal,
      ),
    ).rejects.toBeInstanceOf(GenerationEvidenceError);
  });

  it("verifies release metadata, ETag, byte length, SHA-256 hash, and owner before downloading", async () => {
    const tarBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const tarSha = createHash("sha256").update(tarBytes).digest("hex");
    const supplements = {
      mathReport: true,
      replayEvidence: true,
      visualKit: false,
    };

    const click = vi.fn();
    const anchor = { href: "", download: "", click };
    vi.stubGlobal("crypto", webcrypto);
    vi.stubGlobal("document", { createElement: vi.fn(() => anchor) });
    vi.stubGlobal("window", { setTimeout: vi.fn(() => 1) });
    const createObjectURL = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:verified");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    const runDownload = async (
      opts: {
        meBefore?: Response;
        meAfter?: Response;
        mutateRelease?: (body: Record<string, unknown>) => void;
        etag?: string | null;
        payload?: Uint8Array<ArrayBuffer>;
      } = {},
    ) => {
      let sentId = "";
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockImplementationOnce(() =>
          Promise.resolve(
            opts.meBefore ??
              Response.json({ username: "alice", role: "member" }),
          ),
        )
        .mockImplementationOnce((_url, init) => {
          if (typeof init?.body !== "string") {
            throw new Error("Expected JSON string request body");
          }
          const req = JSON.parse(init.body) as { id: string };
          sentId = req.id;
          const releaseBody: Record<string, unknown> = {
            id: sentId,
            kind: "verified",
            bytes: tarBytes.byteLength,
            sha256: tarSha,
          };
          opts.mutateRelease?.(releaseBody);
          return Promise.resolve(Response.json(releaseBody, { status: 201 }));
        })
        .mockImplementationOnce(() => {
          const bytes = opts.payload ?? tarBytes;
          const etagHeader =
            opts.etag === undefined ? `"${tarSha}"` : opts.etag;
          const headers = etagHeader === null ? {} : { ETag: etagHeader };
          return Promise.resolve(new Response(bytes, { headers }));
        })
        .mockImplementationOnce(() =>
          Promise.resolve(
            opts.meAfter ??
              Response.json({ username: "alice", role: "member" }),
          ),
        );
      vi.stubGlobal("fetch", fetchMock);
      try {
        await downloadPackage(
          savedRun,
          "alice",
          "verified",
          supplements,
          new AbortController().signal,
        );
      } finally {
        lastFetchCalls = fetchMock.mock.calls.length;
      }
    };
    let lastFetchCalls = 0;

    // Control: matching metadata, ETag, byte length, SHA-256, and owner downloads cleanly.
    await runDownload();
    expect(lastFetchCalls).toBe(4);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    expect(anchor.download).toBe("emotiona-rounds.tar");

    // Wrong kind returned by server (development instead of verified).
    await expect(
      runDownload({
        mutateRelease: (b) => {
          b.kind = "development";
        },
      }),
    ).rejects.toBeInstanceOf(GenerationEvidenceError);
    expect(lastFetchCalls).toBe(2);

    // Zero byte count must reject before requesting the archive download.
    await expect(
      runDownload({
        mutateRelease: (b) => {
          b.bytes = 0;
        },
      }),
    ).rejects.toBeInstanceOf(GenerationEvidenceError);
    expect(lastFetchCalls).toBe(2);

    // Wrong package id must reject before requesting the archive download.
    await expect(
      runDownload({
        mutateRelease: (b) => {
          b.id = "0".repeat(32);
        },
      }),
    ).rejects.toBeInstanceOf(GenerationEvidenceError);
    expect(lastFetchCalls).toBe(2);

    // ETag disagrees with declared sha256.
    await expect(
      runDownload({ etag: `"${"e".repeat(64)}"` }),
    ).rejects.toBeInstanceOf(GenerationEvidenceError);

    // Downloaded bytes have same length but tampered content (SHA-256 mismatch).
    await expect(
      runDownload({ payload: new Uint8Array([9, 2, 3, 4, 5, 6, 7, 8]) }),
    ).rejects.toBeInstanceOf(GenerationEvidenceError);

    // Declared byte count disagrees with downloaded length even when ETag and SHA-256 match.
    await expect(
      runDownload({
        mutateRelease: (b) => {
          b.bytes = tarBytes.byteLength - 1;
        },
      }),
    ).rejects.toBeInstanceOf(GenerationEvidenceError);
    expect(lastFetchCalls).toBe(3);

    // Account changed before finalizing download throws GenerationOwnerError and does not download.
    click.mockClear();
    await expect(
      runDownload({
        meAfter: Response.json({ username: "bob", role: "member" }),
      }),
    ).rejects.toBeInstanceOf(GenerationOwnerError);
    expect(click).not.toHaveBeenCalled();
  });
});
