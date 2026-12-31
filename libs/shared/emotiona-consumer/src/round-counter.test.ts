import { describe, expect, it } from "vitest";
import {
  PoolSampler,
  ROUND_COUNTER_ARCHIVE_VERSION,
  RoundPlayerController,
  StatefulHostError,
  StatefulPoolSampler,
  StatefulRoundHost,
  USTAR_BLOCK_SIZE,
  WAGER_UNITS,
  computePoolStats,
  computeRoundCounterPackageHash,
  deriveSeedFromString,
  encodeCanonicalJsonLine,
  encodeUtf8,
  makeShare,
  shareEquals,
  sha256Hex,
  verifyArchive,
  type JsonObject,
  type JsonValue,
  type VerifiedRoundCounterArchive,
} from "./index.js";

type MutableJson = Record<string, JsonValue>;

interface TarPart {
  path: string;
  body: Uint8Array;
}

function packTar(parts: readonly TarPart[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  for (const part of parts) {
    const header = new Uint8Array(USTAR_BLOCK_SIZE);
    header.set(encodeUtf8(part.path).subarray(0, 100), 0);
    header.set(encodeUtf8("0000644\0"), 100);
    header.set(encodeUtf8("0000000\0"), 108);
    header.set(encodeUtf8("0000000\0"), 116);
    header.set(
      encodeUtf8(`${part.body.length.toString(8).padStart(11, "0")}\0`),
      124,
    );
    header.set(encodeUtf8("00000000000\0"), 136);
    header[156] = 0x30;
    header.set(encodeUtf8("ustar\0"), 257);
    header.set(encodeUtf8("00"), 263);
    header.fill(0x20, 148, 156);
    let sum = 0;
    for (let i = 0; i < USTAR_BLOCK_SIZE; i += 1) {
      sum += i >= 148 && i < 156 ? 0x20 : header[i]!;
    }
    header.set(encodeUtf8(`${sum.toString(8).padStart(6, "0")}\0 `), 148);
    chunks.push(header, part.body);
    const padLen =
      (USTAR_BLOCK_SIZE - (part.body.length % USTAR_BLOCK_SIZE)) %
      USTAR_BLOCK_SIZE;
    if (padLen > 0) {
      chunks.push(new Uint8Array(padLen));
    }
  }
  chunks.push(new Uint8Array(USTAR_BLOCK_SIZE * 2));
  const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

function makeSeed(tag: number): number[] {
  const bytes = new Array<number>(32).fill(0);
  bytes[0] = (tag >>> 24) & 0xff;
  bytes[1] = (tag >>> 16) & 0xff;
  bytes[2] = (tag >>> 8) & 0xff;
  bytes[3] = tag & 0xff;
  return bytes;
}

function makeV2Round(params: {
  readonly mathHash: string;
  readonly seed: readonly number[];
  readonly entry: number;
  readonly visible: number;
  readonly payout: bigint;
  readonly cap?: bigint;
}): MutableJson {
  const converted = params.entry + params.visible >= 7;
  const exit = converted ? 0 : params.entry + params.visible;
  const grid = [
    ["M", "B", "B"],
    ["M", "B", "B"],
    ["B", "B", "B"],
    ["B", "B", "B"],
    ["B", "B", "B"],
  ];
  const convertedGrid = [
    ["W", "B", "B"],
    ["W", "B", "B"],
    ["B", "B", "B"],
    ["B", "B", "B"],
    ["B", "B", "B"],
  ];
  const events: JsonObject[] = [];
  let seq = 0;
  let running = 0n;
  const push = (delta: bigint, payload: JsonObject) => {
    running += delta;
    events.push({
      delta: delta.toString(),
      modePath: ["base"],
      payload,
      runningTotal: running.toString(),
      sequence: seq,
    });
    seq += 1;
  };
  push(0n, {
    dimensions: { reels: 5, rows: 3 },
    entryCounter: params.entry,
    kind: "round-started",
  });
  push(0n, {
    id: "round-counter",
    kind: "variable-set",
    previous: null,
    scope: "round",
    value: { type: "counter", value: params.entry },
  });
  push(0n, { kind: "spin-started" });
  push(0n, {
    columns: grid,
    heldCells: [],
    kind: "grid-revealed",
    lockedValues: [],
    stops: [0, 0, 0, 0, 0],
  });
  if (converted) {
    push(0n, {
      action: "round-counter-mystery",
      after: convertedGrid,
      before: grid,
      collected: "0",
      drawSequences: [],
      held: [],
      heldCells: [],
      kind: "grid-transformed",
      lockedValues: [],
      operation: "mystery",
      positions: [
        [0, 0],
        [1, 0],
      ],
    });
  }
  push(0n, {
    id: "round-counter",
    kind: "variable-set",
    previous: { type: "counter", value: params.entry },
    scope: "round",
    value: { type: "counter", value: exit },
  });
  if (params.payout > 0n) {
    push(params.payout, {
      id: "crossing-prize-0",
      kind: "award-applied",
      requested: params.payout.toString(),
    });
  }
  push(0n, {
    kind: "round-completed",
    reason: "finished",
  });

  return {
    dimensions: { reels: 5, rows: 3 },
    evaluatorVersion: 8,
    events,
    roundCounter: {
      converted,
      entry: params.entry,
      exit,
      visible: params.visible,
    },
    rules: {
      cap: (params.cap ?? 2_000_000n).toString(),
      stepLimit: 16384,
    },
    seed: [...params.seed],
    snapshotId: params.mathHash,
    streamVersion: 1,
    total: params.payout.toString(),
    version: 2,
    wager: WAGER_UNITS.toString(),
  };
}

/**
 * Build a mathematically valid, self-consistent v10 archive for a periodic
 * 2-markers-per-spin chain: 0 -> 2 -> 4 -> 6 -> 0 (period = 4), where state 6
 * converts and pays 2x (states 0, 2, 4 pay 0x; states 5, 6 convert with 2 markers).
 * Exact stationary weights: pi_0 = pi_2 = pi_4 = pi_6 = 1/4; stationary RTP = 1/2 (50%).
 */
function buildValidV10ArchiveParts(mutate?: {
  readonly stateTable?: (obj: MutableJson) => void;
  readonly poolRows?: (rows: MutableJson[], rounds: MutableJson[]) => void;
  readonly rounds?: (rounds: MutableJson[]) => void;
  readonly manifest?: (manifest: MutableJson) => void;
}): Uint8Array {
  // Canonical v8 composed math JSON line
  const defLine = `${JSON.stringify([
    "emotiona-composed-math",
    8,
    1,
    { reels: 5, rows: 3 },
    null,
    [
      "base",
      ["A", "B", "M", "W"],
      [["B", "M", "B"], ["B", "M", "B"], ["B"], ["B"], ["B"]],
      [["mid", [1, 1, 1, 1, 1]]],
      [["A", 3, "10000000"]],
      {
        between: "sum",
        multipliers: [],
        rules: [
          {
            awards: [],
            direction: "left-to-right",
            exclusive: false,
            id: "lines",
            kind: "line",
            minimum: 3,
            overlap: true,
            priority: 10,
            symbols: [],
            within: "highest-per-path",
          },
          {
            awards: [{ amount: "2000000", count: 1 }],
            direction: "left-to-right",
            exclusive: false,
            id: "crossing-prize",
            kind: "scatter",
            minimum: 1,
            overlap: true,
            priority: 5,
            symbols: ["W"],
            within: "highest",
          },
        ],
        stack: "highest",
        wilds: [{ excludes: ["A", "B", "M"], ownPay: true, symbolId: "W" }],
      },
      {
        actions: [],
        limit: 0,
        repeat: "none",
        roundCounter: {
          markerSymbolId: "M",
          threshold: 7,
          wildSymbolId: "W",
        },
      },
    ],
    [],
    [],
  ])}\n`;
  const defBytes = encodeUtf8(defLine);
  const mathHash = sha256Hex(defBytes.subarray(0, defBytes.length - 1));

  const reachable = [0, 2, 4, 6];
  const minSeeds = 2;
  const states: MutableJson[] = [];
  const poolRows: MutableJson[] = [];
  const rounds: MutableJson[] = [];
  let ordinal = 0;

  // Give each state TWO positive groups (split 1/2 and 1/2: 1 marker vs 2 markers)
  // Wait: let's keep a single exact chain:
  // Every spin shows either 1 marker (count 1 of 2 -> 1/2) or 2 markers (count 1 of 2 -> 1/2),
  // EXCEPT to keep stationary weights super clean by hand:
  // Let's use 2 markers on EVERY stop (totalCombinations = 1), PLUS for testing cross-file
  // mismatch we can have 2 groups at state 5 (e.g., 1 marker -> exit 6 payout 0; 2 markers -> exit 0 payout 2x)
  // Actually let's use exact rational P(2 markers)=1 for states 0,1,2,3,4,6? No, the Markov matrix
  // is determined by visible marker distribution!
  // Simplest 2-group distribution: P(visible=1) = 1/2, P(visible=2) = 1/2? Wait: let's solve
  // P(visible=2) = 1 (totalCombinations=2: 2 identical stops or 1 stop with 2x and 0x):
  // Even better: totalCombinations = 2, BOTH stops show 2 markers, stop 0 pays 2x (only when converting)
  // and stop 1 pays 4x (only when converting)!
  // Let's check:
  // - States 0,1,2,3,4: always +2 (no convert) -> exit = s+2, payout = 0, count = 2, mass = 1/1.
  // - States 5,6: always +2 (convert!) -> exit = 0:
  //     group A: exit=0, payout=2x, count=1, mass=1/2
  //     group B: exit=0, payout=4x, count=1, mass=1/2
  //     meanReturn = 1/2 * 2 + 1/2 * 4 = 3/1, hitRate = 1/1!
  // Stationary weights on 0 -> 2 -> 4 -> 6 -> 0:
  //   pi_0 = pi_2 = pi_4 = pi_6 = 1/4, pi_1 = pi_3 = pi_5 = 0!
  //   stationaryRtp = 1/4 * 3 = 3/4!
  //   stationaryHitRate = 1/4 * 1 = 1/4!
  //   maxCombinedAward = 4x, cap = 4x!
  //   State 5 & 6 each have TWO distinct positive groups ((0, 2x) and (0, 4x)), perfect for cross-file swap testing!
  const cap = 4_000_000n;
  for (let s = 0; s < 7; s += 1) {
    const converts = s + 2 >= 7;
    const exit = converts ? 0 : s + 2;
    const exitProbs = Array.from({ length: 7 }, (_, e) => ({
      denominator: "1",
      numerator: e === exit ? "1" : "0",
    }));
    const pi = reachable.includes(s)
      ? { denominator: "4", numerator: "1" }
      : { denominator: "1", numerator: "0" };

    const groups: MutableJson[] = converts
      ? [
          {
            count: 1,
            exit: 0,
            mass: { denominator: "2", numerator: "1" },
            payout: "2000000",
            retainedSeeds: minSeeds,
          },
          {
            count: 1,
            exit: 0,
            mass: { denominator: "2", numerator: "1" },
            payout: "4000000",
            retainedSeeds: minSeeds,
          },
        ]
      : [
          {
            count: 2,
            exit,
            mass: { denominator: "1", numerator: "1" },
            payout: "0",
            retainedSeeds: minSeeds,
          },
        ];

    states.push({
      entry: s,
      exitProbabilities: exitProbs,
      groups,
      hitRate: converts
        ? { denominator: "1", numerator: "1" }
        : { denominator: "1", numerator: "0" },
      meanReturn: converts
        ? { denominator: "1", numerator: "3" }
        : { denominator: "1", numerator: "0" },
      stationaryWeight: pi,
    });

    for (const g of groups) {
      const payout = BigInt(g["payout"] as string);
      const gMass = g["mass"] as JsonObject;
      const gDen = BigInt(gMass["denominator"] as string);
      const gNum = BigInt(gMass["numerator"] as string);
      const seedWeight = makeShare(gNum, gDen * BigInt(minSeeds));
      for (let k = 0; k < minSeeds; k += 1) {
        const seed = makeSeed((s + 1) * 1000 + ordinal);
        poolRows.push({
          entry: s,
          exit,
          groupMass: {
            denominator: gDen.toString(),
            numerator: gNum.toString(),
          },
          ordinal,
          payout: payout.toString(),
          seed,
          weight: {
            denominator: seedWeight.denominator.toString(),
            numerator: seedWeight.numerator.toString(),
          },
        });
        const round = makeV2Round({
          mathHash,
          seed,
          entry: s,
          visible: 2,
          payout,
          cap,
        });
        rounds.push(round);
        ordinal += 1;
      }
    }
  }

  const stateTableObj: MutableJson = {
    cap: cap.toString(),
    maxCombinedAward: cap.toString(),
    minDistinctSeedsPerGroup: minSeeds,
    period: 4,
    reachableStates: reachable,
    states,
    stationaryHitRate: { denominator: "4", numerator: "1" },
    stationaryRtp: { denominator: "4", numerator: "3" },
    threshold: 7,
    totalCombinations: 2,
  };
  mutate?.stateTable?.(stateTableObj);
  mutate?.poolRows?.(poolRows, rounds);
  mutate?.rounds?.(rounds);

  const stateTableBytes = encodeCanonicalJsonLine(stateTableObj);
  const poolChunks = poolRows.map((row) => encodeCanonicalJsonLine(row));
  const poolBytes = new Uint8Array(
    poolChunks.reduce((acc, c) => acc + c.length, 0),
  );
  let pOff = 0;
  for (const c of poolChunks) {
    poolBytes.set(c, pOff);
    pOff += c.length;
  }

  const eventChunks = rounds.map((r) => encodeCanonicalJsonLine(r));
  const eventsBytes = new Uint8Array(
    eventChunks.reduce((acc, c) => acc + c.length, 0),
  );
  let eOff = 0;
  for (const c of eventChunks) {
    eventsBytes.set(c, eOff);
    eOff += c.length;
  }

  const eventCount = rounds.reduce(
    (acc, r) => acc + (r["events"] as unknown[]).length,
    0,
  );
  const packageHash = computeRoundCounterPackageHash(
    mathHash,
    stateTableBytes,
    poolBytes,
  );

  const manifestObj: MutableJson = {
    files: [
      {
        bytes: defBytes.length.toString(),
        path: "definition.json",
        sha256: sha256Hex(defBytes),
      },
      {
        bytes: stateTableBytes.length.toString(),
        path: "state-table.json",
        sha256: sha256Hex(stateTableBytes),
      },
      {
        bytes: poolBytes.length.toString(),
        path: "pool.ndjson",
        sha256: sha256Hex(poolBytes),
      },
      {
        bytes: eventsBytes.length.toString(),
        path: "events.ndjson",
        sha256: sha256Hex(eventsBytes),
      },
    ],
    kind: "verified",
    mathHash,
    odds: {
      eventCount,
      hitRate: { denominator: "4", numerator: "1" },
      roundCount: poolRows.length,
      rtp: { denominator: "4", numerator: "3" },
      totalMass: { denominator: "1", numerator: "1" },
    },
    origin: {
      inputDigest: "a".repeat(64),
      resultDigest: "b".repeat(64),
      revisionId: "rev-1",
      runId: "rc-run-1",
    },
    packageHash,
    requiredEventCapabilities: [
      "scoped-variables",
      "grid-transformations",
      "round-counter",
    ],
    roundCounter: {
      cap: cap.toString(),
      markerSymbolId: "M",
      maxCombinedAward: cap.toString(),
      minDistinctSeedsPerGroup: minSeeds,
      period: 4,
      reachableStates: reachable,
      threshold: 7,
      totalCombinations: 2,
      wildSymbolId: "W",
    },
    version: ROUND_COUNTER_ARCHIVE_VERSION,
    wager: WAGER_UNITS.toString(),
  };
  mutate?.manifest?.(manifestObj);
  const manifestBytes = encodeCanonicalJsonLine(manifestObj);

  return packTar([
    { path: "manifest.json", body: manifestBytes },
    { path: "definition.json", body: defBytes },
    { path: "state-table.json", body: stateTableBytes },
    { path: "pool.ndjson", body: poolBytes },
    { path: "events.ndjson", body: eventsBytes },
  ]);
}

describe("v10 state-conditioned round-counter packages", () => {
  it("verifies a valid v10 archive and rejects flat PoolSampler/computePoolStats", () => {
    const tar = buildValidV10ArchiveParts();
    const result = verifyArchive(tar);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error(result.error.message);
    }
    expect(result.archive.kind).toBe("round-counter-package");
    expect(result.archive.version).toBe(10);
    const archive = result.archive as VerifiedRoundCounterArchive;
    expect(archive.stateTable.states).toHaveLength(7);
    expect(archive.stateTable.period).toBe(4);
    expect(
      shareEquals(archive.stateTable.stationaryRtp, makeShare(3n, 4n)),
    ).toBe(true);
    expect(
      shareEquals(archive.stateTable.stationaryHitRate, makeShare(1n, 4n)),
    ).toBe(true);
    expect(archive.requiredEventCapabilities).toEqual([
      "scoped-variables",
      "grid-transformations",
      "round-counter",
    ]);

    // Flat PoolSampler and independent-spin computePoolStats must be disabled.
    expect(() => new PoolSampler(archive)).toThrow(/StatefulPoolSampler/);
    expect(() => computePoolStats(archive)).toThrow(/disabled/i);

    // Headless player projects v2 stateful rounds cleanly.
    const ctrl = RoundPlayerController.fromArchive(
      archive,
      archive.pool.length - 1,
    );
    expect(ctrl.getState().totalFrames).toBeGreaterThanOrEqual(6);
    ctrl.dispose();
  });

  it("rejects cross-file pool-vs-events mismatch even when all digests and packageHash pass", () => {
    const tar = buildValidV10ArchiveParts({
      poolRows: (rows, rounds) => {
        // State 6 has two positive groups: (exit=0, payout=2x) and (exit=0, payout=4x).
        const idx2x = rows.findIndex(
          (r) => r["entry"] === 6 && r["payout"] === "2000000",
        );
        const idx4x = rows.findIndex(
          (r) => r["entry"] === 6 && r["payout"] === "4000000",
        );
        expect(idx2x).toBeGreaterThanOrEqual(0);
        expect(idx4x).toBeGreaterThanOrEqual(0);
        // Swap seeds and authentic round ledgers between the two groups!
        const tmpSeed = rows[idx2x]!["seed"]!;
        rows[idx2x]!["seed"] = rows[idx4x]!["seed"]!;
        rows[idx4x]!["seed"] = tmpSeed;
        const tmpRound = rounds[idx2x]!;
        rounds[idx2x] = rounds[idx4x]!;
        rounds[idx4x] = tmpRound;
      },
    });
    const res = verifyArchive(tar);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.stage).toBe("eventLedger");
      expect(res.error.message).toMatch(/disagrees with pool row/i);
    }
  });

  it("rejects duplicate seeds within a positive group even with valid digests and packageHash", () => {
    const tar = buildValidV10ArchiveParts({
      poolRows: (rows, rounds) => {
        rows[1]!["seed"] = rows[0]!["seed"]!;
        rounds[1] = rounds[0]!;
      },
    });
    const res = verifyArchive(tar);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.stage).toBe("distributionMath");
      expect(res.error.message).toMatch(/duplicate seed/i);
    }
  });

  it("rejects altered weight, altered award, missing round, and broken stationary weights", () => {
    // Altered weight
    const badWeight = buildValidV10ArchiveParts({
      poolRows: (rows) => {
        (rows[0]!["weight"] as MutableJson)["numerator"] = "99";
      },
    });
    const rWeight = verifyArchive(badWeight);
    expect(rWeight.ok).toBe(false);
    if (!rWeight.ok) {
      expect(rWeight.error.stage).toBe("distributionMath");
    }

    // Altered award in events.ndjson
    const badAward = buildValidV10ArchiveParts({
      rounds: (rounds) => {
        rounds[0]!["total"] = "999000000";
      },
    });
    const rAward = verifyArchive(badAward);
    expect(rAward.ok).toBe(false);
    if (!rAward.ok) {
      expect(rAward.error.stage).toBe("eventLedger");
    }

    // Missing round in events.ndjson
    const missingRound = buildValidV10ArchiveParts({
      rounds: (rounds) => {
        rounds.pop();
      },
    });
    const rMissing = verifyArchive(missingRound);
    expect(rMissing.ok).toBe(false);
    if (!rMissing.ok) {
      expect(rMissing.error.stage).toBe("eventLedger");
      expect(rMissing.error.message).toMatch(/missing round/i);
    }

    // Broken stationary balance (pi_0 = 1/2, pi_2 = 0)
    const badPi = buildValidV10ArchiveParts({
      stateTable: (st) => {
        const states = st["states"] as MutableJson[];
        states[0]!["stationaryWeight"] = { denominator: "2", numerator: "1" };
        states[2]!["stationaryWeight"] = { denominator: "1", numerator: "0" };
      },
    });
    const rPi = verifyArchive(badPi);
    expect(rPi.ok).toBe(false);
    if (!rPi.ok) {
      expect(rPi.error.stage).toBe("distributionMath");
    }
  });

  it("samples via two-stage unbiased StatefulPoolSampler and enforces host idempotency, retries, stake switching, and rollback", () => {
    const tar = buildValidV10ArchiveParts();
    const res = verifyArchive(tar);
    expect(res.ok).toBe(true);
    if (!res.ok || res.archive.kind !== "round-counter-package") {
      throw new Error("expected verified v10 archive");
    }
    const archive = res.archive;
    const sampler = new StatefulPoolSampler(archive);
    const seed = deriveSeedFromString("stateful-sampler-check");

    // Stage 1 + Stage 2 sampling at state 6 covers both 2x and 4x groups and both distinct seeds.
    const payouts = new Set<bigint>();
    const ordinals = new Set<number>();
    for (let i = 0; i < 40; i += 1) {
      const s = sampler.sampleBySeed(6, seed, i);
      expect(s.entry).toBe(6);
      expect(s.exit).toBe(0);
      expect(s.converted).toBe(true);
      payouts.add(s.payout);
      ordinals.add(s.ordinal);
    }
    expect(payouts.has(2_000_000n)).toBe(true);
    expect(payouts.has(4_000_000n)).toBe(true);
    expect(ordinals.size).toBe(4);

    // Reference host: atomic debit/settlement/counter, retries, stale rejection, stake switching, rollback.
    let balance = 100_000_000n;
    let debitedRounds = 0;
    let failWalletNext = false;
    const host = new StatefulRoundHost(archive, {
      settleAtomic: ({ wagerMicros, payoutMicros }) => {
        if (failWalletNext) {
          throw new Error("simulated wallet outage");
        }
        balance = balance - wagerMicros + payoutMicros;
        debitedRounds += 1;
      },
    });

    const rev = archive.mathHash;
    // Spin 1..4 on 1x stake: 0 -> 2 -> 4 -> 6 -> 0 (converts on spin 4!)
    let expected = 0;
    let lastSettlement;
    for (let step = 0; step < 4; step += 1) {
      const s = host.playRound({
        roundId: `r-${step}`,
        playerId: "p1",
        gameRevision: rev,
        normalizedStakeMicros: 1_000_000n,
        expectedEntryCounter: expected,
        seed32: seed,
        counter: step,
      });
      expect(s.replayed).toBe(false);
      expect(s.entryCounter).toBe(expected);
      expect(s.converted).toBe(step === 3);
      expected = s.exitCounter;
      lastSettlement = s;
    }
    expect(expected).toBe(0);
    expect(debitedRounds).toBe(4);

    // Retry under original roundId r-3: returns identical result with replayed: true, zero extra debit!
    const retry = host.playRound({
      roundId: "r-3",
      playerId: "p1",
      gameRevision: rev,
      normalizedStakeMicros: 1_000_000n,
      expectedEntryCounter: 6,
      seed32: seed,
      counter: 3,
    });
    expect(retry.replayed).toBe(true);
    expect(retry.payoutMicros).toBe(lastSettlement?.payoutMicros);
    expect(debitedRounds).toBe(4);

    // Conflicting parameters on existing roundId -> round_id_conflict
    expect(() =>
      host.playRound({
        roundId: "r-3",
        playerId: "p1",
        gameRevision: rev,
        normalizedStakeMicros: 1_000_000n,
        expectedEntryCounter: 6,
        seed32: seed,
        counter: 99,
      }),
    ).toThrow(StatefulHostError);

    // Advance 1x stake to counter 2, switch to 2x stake (starts at 0 -> 2), return to 1x (still 2!)
    host.playRound({
      roundId: "r-stake1-a",
      playerId: "p1",
      gameRevision: rev,
      normalizedStakeMicros: 1_000_000n,
      expectedEntryCounter: 0,
      seed32: seed,
      counter: 10,
    });
    expect(host.getCounter("p1", rev, 1_000_000n)).toBe(2);
    expect(host.getCounter("p1", rev, 2_000_000n)).toBe(0);

    host.playRound({
      roundId: "r-stake2-a",
      playerId: "p1",
      gameRevision: rev,
      normalizedStakeMicros: 2_000_000n,
      expectedEntryCounter: 0,
      seed32: seed,
      counter: 11,
    });
    expect(host.getCounter("p1", rev, 2_000_000n)).toBe(2);
    expect(host.getCounter("p1", rev, 1_000_000n)).toBe(2);

    // Stale counter rejection leaves counter and balance untouched.
    const balBefore = balance;
    expect(() =>
      host.playRound({
        roundId: "r-stale",
        playerId: "p1",
        gameRevision: rev,
        normalizedStakeMicros: 1_000_000n,
        expectedEntryCounter: 0,
        seed32: seed,
        counter: 12,
      }),
    ).toThrow(/Stale counter/i);
    expect(balance).toBe(balBefore);

    // Wallet failure rolls back counter and settlement completely!
    failWalletNext = true;
    expect(() =>
      host.playRound({
        roundId: "r-interrupted",
        playerId: "p1",
        gameRevision: rev,
        normalizedStakeMicros: 1_000_000n,
        expectedEntryCounter: 2,
        seed32: seed,
        counter: 13,
      }),
    ).toThrow(/wallet outage/i);
    expect(host.getCounter("p1", rev, 1_000_000n)).toBe(2);
    expect(balance).toBe(balBefore);
    expect(debitedRounds).toBe(6);
  });
});
