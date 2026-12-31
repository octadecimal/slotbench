import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  InMemoryTransactionalRoundStore,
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
  sha256Hex,
  verifyArchive,
  type JsonObject,
  type JsonValue,
  type VerifiedRoundCounterArchive,
} from "./index.js";
import {
  analyzeRoundCounterDefinition,
  parseRoundCounterDefinition,
} from "./round-counter-eval.js";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const REAL_V10_FIXTURE_PATH = resolve(
  REPO_ROOT,
  "libs/emotiona/export/tests/fixtures/round-counter-v10.tar",
);

function loadRealRustV10Fixture(): Uint8Array {
  return new Uint8Array(readFileSync(REAL_V10_FIXTURE_PATH));
}

const utf8Decoder = new TextDecoder("utf-8");

function unpackTar(archive: Uint8Array): TarPart[] {
  const parts: TarPart[] = [];
  let offset = 0;
  while (offset + USTAR_BLOCK_SIZE <= archive.length) {
    const header = archive.subarray(offset, offset + USTAR_BLOCK_SIZE);
    if (header.every((b) => b === 0)) break;
    const nulIdx = header.indexOf(0);
    const path = utf8Decoder.decode(
      header.subarray(0, nulIdx === -1 ? 100 : nulIdx),
    );
    const sizeText = utf8Decoder.decode(header.subarray(124, 135));
    const size = Number.parseInt(sizeText, 8);
    const bodyStart = offset + USTAR_BLOCK_SIZE;
    const body = new Uint8Array(archive.subarray(bodyStart, bodyStart + size));
    parts.push({ path, body });
    const padded = Math.ceil(size / USTAR_BLOCK_SIZE) * USTAR_BLOCK_SIZE;
    offset = bodyStart + padded;
  }
  return parts;
}

function repackV10WithRefreshedDigests(
  archive: Uint8Array,
  mutate: (ctx: {
    readonly manifest: MutableJson;
    readonly stateTable: MutableJson;
    readonly poolRows: MutableJson[];
    readonly rounds: MutableJson[];
  }) => void,
): Uint8Array {
  const parts = unpackTar(archive);
  const manifest = JSON.parse(
    utf8Decoder.decode(parts[0]!.body),
  ) as MutableJson;
  const defBytes = parts[1]!.body;
  const stateTable = JSON.parse(
    utf8Decoder.decode(parts[2]!.body),
  ) as MutableJson;
  const poolRows = utf8Decoder
    .decode(parts[3]!.body)
    .trimEnd()
    .split("\n")
    .filter((l) => l.length > 0)
    .map((l) => JSON.parse(l) as MutableJson);
  const rounds = utf8Decoder
    .decode(parts[4]!.body)
    .trimEnd()
    .split("\n")
    .filter((l) => l.length > 0)
    .map((l) => JSON.parse(l) as MutableJson);

  mutate({ manifest, stateTable, poolRows, rounds });

  const stateTableBytes = encodeCanonicalJsonLine(stateTable);
  const poolChunks = poolRows.map((r) => encodeCanonicalJsonLine(r));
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

  const mathHash = manifest["mathHash"] as string;
  manifest["packageHash"] = computeRoundCounterPackageHash(
    mathHash,
    stateTableBytes,
    poolBytes,
  );
  manifest["files"] = [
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
  ];
  const manifestBytes = encodeCanonicalJsonLine(manifest);
  return packTar([
    { path: "manifest.json", body: manifestBytes },
    { path: "definition.json", body: defBytes },
    { path: "state-table.json", body: stateTableBytes },
    { path: "pool.ndjson", body: poolBytes },
    { path: "events.ndjson", body: eventsBytes },
  ]);
}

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
  it("rejects self-consistent 75% / 2-stop / 4x state table when definition strips yield 9 stops and 50% RTP", () => {
    // Definition strips [["B","M","B"],["B","M","B"],["B"],["B"],["B"]] yield 9 stops,
    // 2 visible markers per stop, 2x crossing prize only -> 50% stationary RTP.
    // Fabricated state-table claims 2 stops, 4x award, and 75% RTP with valid digests/packageHash.
    const fabricated = buildValidV10ArchiveParts();
    const res = verifyArchive(fabricated);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.stage).toBe("distributionMath");
      expect(res.error.message).toMatch(/disagrees with definition\.json/i);
    }
  });

  it("verifies a real Rust-emitted v10 archive and rejects flat PoolSampler/computePoolStats", () => {
    const tar = loadRealRustV10Fixture();
    const result = verifyArchive(tar);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error(result.error.message);
    }
    expect(result.archive.kind).toBe("round-counter-package");
    expect(result.archive.version).toBe(10);
    const archive = result.archive as VerifiedRoundCounterArchive;
    expect(archive.stateTable.states).toHaveLength(7);
    expect(archive.stateTable.totalCombinations).toBe(32n);
    expect(archive.stateTable.maxCombinedAward).toBe(12_000_000n);
    expect(archive.stateTable.reachableStates).toEqual([0, 1, 2, 3, 4, 5, 6]);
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
    expect(ctrl.getState().totalFrames).toBeGreaterThanOrEqual(4);
    ctrl.dispose();
  });

  it("rejects cross-file pool-vs-events mismatch on real Rust fixture even when all digests and packageHash pass", () => {
    const tar = repackV10WithRefreshedDigests(
      loadRealRustV10Fixture(),
      ({ poolRows, rounds }) => {
        // State 6 has both 2x and 12x positive groups.
        const idx2x = poolRows.findIndex(
          (r) => r["entry"] === 6 && r["payout"] === "2000000",
        );
        const idx12x = poolRows.findIndex(
          (r) => r["entry"] === 6 && r["payout"] === "12000000",
        );
        expect(idx2x).toBeGreaterThanOrEqual(0);
        expect(idx12x).toBeGreaterThanOrEqual(0);
        // Swap seeds and authentic round ledgers between the two groups!
        const tmpSeed = poolRows[idx2x]!["seed"]!;
        poolRows[idx2x]!["seed"] = poolRows[idx12x]!["seed"]!;
        poolRows[idx12x]!["seed"] = tmpSeed;
        const tmpRound = rounds[idx2x]!;
        rounds[idx2x] = rounds[idx12x]!;
        rounds[idx12x] = tmpRound;
      },
    );
    const res = verifyArchive(tar);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.stage).toBe("eventLedger");
      expect(res.error.message).toMatch(/disagrees with pool row/i);
    }
  });

  it("rejects duplicate seeds within a positive group on real Rust fixture even with valid digests and packageHash", () => {
    const tar = repackV10WithRefreshedDigests(
      loadRealRustV10Fixture(),
      ({ poolRows, rounds }) => {
        const firstIdx = 0;
        const first = poolRows[firstIdx]!;
        const secondIdx = poolRows.findIndex(
          (r, i) =>
            i !== firstIdx &&
            r["entry"] === first["entry"] &&
            r["exit"] === first["exit"] &&
            r["payout"] === first["payout"],
        );
        expect(secondIdx).toBeGreaterThan(0);
        poolRows[secondIdx]!["seed"] = first["seed"]!;
        rounds[secondIdx] = rounds[firstIdx]!;
      },
    );
    const res = verifyArchive(tar);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.stage).toBe("distributionMath");
      expect(res.error.message).toMatch(/duplicate seed/i);
    }
  });

  it("rejects altered stops, Mystery transform, win credits, weights, awards, missing rounds, and stationary weights with refreshed digests", () => {
    const base = loadRealRustV10Fixture();

    // 1. Altered revealed stops in events.ndjson (even with refreshed digests/packageHash)
    const badStops = repackV10WithRefreshedDigests(base, ({ rounds }) => {
      const events = rounds[0]!["events"] as MutableJson[];
      const reveal = events.find(
        (e) => (e["payload"] as MutableJson)["kind"] === "grid-revealed",
      );
      expect(reveal).toBeDefined();
      const stops = (reveal!["payload"] as MutableJson)["stops"] as number[];
      stops[0] = (stops[0]! + 1) % 4;
    });
    const rStops = verifyArchive(badStops);
    expect(rStops.ok).toBe(false);
    if (!rStops.ok) {
      expect(rStops.error.stage).toBe("eventLedger");
      expect(rStops.error.message).toMatch(/DrawStream replay/i);
    }

    // 2. Altered Mystery transform in a converting round
    const badTransform = repackV10WithRefreshedDigests(base, ({ rounds }) => {
      const convRound = rounds.find(
        (r) => (r["roundCounter"] as MutableJson)["converted"] === true,
      );
      expect(convRound).toBeDefined();
      const events = convRound!["events"] as MutableJson[];
      const tx = events.find(
        (e) => (e["payload"] as MutableJson)["kind"] === "grid-transformed",
      );
      expect(tx).toBeDefined();
      ((tx!["payload"] as MutableJson)["positions"] as unknown[]).pop();
    });
    const rTransform = verifyArchive(badTransform);
    expect(rTransform.ok).toBe(false);
    if (!rTransform.ok) {
      expect(rTransform.error.stage).toBe("eventLedger");
      expect(rTransform.error.message).toMatch(/Mystery transformation/i);
    }

    // 3. Altered award-applied credit id
    const badCredit = repackV10WithRefreshedDigests(base, ({ rounds }) => {
      const winRound = rounds.find((r) => r["total"] !== "0");
      expect(winRound).toBeDefined();
      const events = winRound!["events"] as MutableJson[];
      const awardEv = events.find(
        (e) => (e["payload"] as MutableJson)["kind"] === "award-applied",
      );
      expect(awardEv).toBeDefined();
      (awardEv!["payload"] as MutableJson)["id"] = "win-999";
    });
    const rCredit = verifyArchive(badCredit);
    expect(rCredit.ok).toBe(false);
    if (!rCredit.ok) {
      expect(rCredit.error.stage).toBe("eventLedger");
      expect(rCredit.error.message).toMatch(/award-applied credits/i);
    }

    // 4. Altered weight
    const badWeight = repackV10WithRefreshedDigests(base, ({ poolRows }) => {
      (poolRows[0]!["weight"] as MutableJson)["numerator"] = "99";
    });
    const rWeight = verifyArchive(badWeight);
    expect(rWeight.ok).toBe(false);
    if (!rWeight.ok) {
      expect(rWeight.error.stage).toBe("distributionMath");
    }

    // 5. Altered award in events.ndjson
    const badAward = repackV10WithRefreshedDigests(base, ({ rounds }) => {
      rounds[0]!["total"] = "999000000";
    });
    const rAward = verifyArchive(badAward);
    expect(rAward.ok).toBe(false);
    if (!rAward.ok) {
      expect(rAward.error.stage).toBe("eventLedger");
    }

    // 6. Missing round in events.ndjson
    const missingRound = repackV10WithRefreshedDigests(base, ({ rounds }) => {
      rounds.pop();
    });
    const rMissing = verifyArchive(missingRound);
    expect(rMissing.ok).toBe(false);
    if (!rMissing.ok) {
      expect(rMissing.error.stage).toBe("eventLedger");
      expect(rMissing.error.message).toMatch(/missing round/i);
    }

    // 7. Broken stationary balance
    const badPi = repackV10WithRefreshedDigests(base, ({ stateTable }) => {
      const states = stateTable["states"] as MutableJson[];
      states[0]!["stationaryWeight"] = { denominator: "2", numerator: "1" };
      states[1]!["stationaryWeight"] = { denominator: "1", numerator: "0" };
    });
    const rPi = verifyArchive(badPi);
    expect(rPi.ok).toBe(false);

    // 8. Falsified drawn value (999) with refreshed digests + packageHash -> MUST reject!
    const badDrawn = repackV10WithRefreshedDigests(base, ({ rounds }) => {
      const evs = rounds[0]!["events"] as MutableJson[];
      const drawn = evs.find(
        (e) => (e["payload"] as MutableJson)["kind"] === "drawn",
      );
      expect(drawn).toBeDefined();
      (drawn!["payload"] as MutableJson)["value"] = 999;
    });
    expect(verifyArchive(badDrawn).ok).toBe(false);

    // 9. Falsified rules.stepLimit = 0 -> MUST reject!
    const badStepLimit = repackV10WithRefreshedDigests(base, ({ rounds }) => {
      (rounds[0]!["rules"] as MutableJson)["stepLimit"] = 0;
    });
    expect(verifyArchive(badStepLimit).ok).toBe(false);

    // 10. Falsified initial variable-set counter value -> MUST reject!
    const badInitVar = repackV10WithRefreshedDigests(base, ({ rounds }) => {
      const evs = rounds[0]!["events"] as MutableJson[];
      const initVar = evs.find(
        (e) => (e["payload"] as MutableJson)["kind"] === "variable-set",
      );
      expect(initVar).toBeDefined();
      ((initVar!["payload"] as MutableJson)["value"] as MutableJson)["value"] =
        6;
    });
    expect(verifyArchive(badInitVar).ok).toBe(false);

    // 11. Falsified winning position in win-rules-evaluated candidate -> MUST reject!
    const badPos = repackV10WithRefreshedDigests(base, ({ rounds }) => {
      const winRound = rounds.find((r) =>
        (r["events"] as MutableJson[]).some(
          (e) =>
            (e["payload"] as MutableJson)["kind"] === "win-rules-evaluated" &&
            ((e["payload"] as MutableJson)["candidates"] as MutableJson[])
              .length > 0,
        ),
      );
      expect(winRound).toBeDefined();
      const winEv = (winRound!["events"] as MutableJson[]).find(
        (e) => (e["payload"] as MutableJson)["kind"] === "win-rules-evaluated",
      );
      const firstCand = (
        (winEv!["payload"] as MutableJson)["candidates"] as MutableJson[]
      )[0]!;
      firstCand["positions"] = [[4, 2]];
    });
    expect(verifyArchive(badPos).ok).toBe(false);

    // 12. Unknown event kind injected into events -> MUST reject!
    const unknownEv = repackV10WithRefreshedDigests(base, ({ rounds }) => {
      const evs = rounds[0]!["events"] as MutableJson[];
      const complete = evs.pop()!;
      const seq = evs.length;
      evs.push({
        delta: "0",
        modePath: ["base"],
        payload: { kind: "bogus-event" },
        runningTotal: "0",
        sequence: seq,
      });
      complete["sequence"] = seq + 1;
      evs.push(complete);
    });
    expect(verifyArchive(unknownEv).ok).toBe(false);

    // 13. Invalid completion reason -> MUST reject!
    const badReason = repackV10WithRefreshedDigests(base, ({ rounds }) => {
      const evs = rounds[0]!["events"] as MutableJson[];
      const complete = evs[evs.length - 1]!;
      (complete["payload"] as MutableJson)["reason"] = "aborted";
    });
    expect(verifyArchive(badReason).ok).toBe(false);

    // 13b. Altered rules.stepLimit (1 instead of Evaluator 8 default 16384) -> MUST reject!
    const badStepLimitOne = repackV10WithRefreshedDigests(
      base,
      ({ rounds }) => {
        (rounds[0]!["rules"] as MutableJson)["stepLimit"] = 1;
      },
    );
    expect(verifyArchive(badStepLimitOne).ok).toBe(false);

    // 13c. Changing 12x hard-cap completion to "finished" while injecting fabricated
    // maximumReturn.policy.kind = "capped-continuation" not in definition.json -> MUST reject!
    const badMaxReturnInject = repackV10WithRefreshedDigests(
      base,
      ({ rounds }) => {
        const capRound = rounds.find((r) => r["total"] === "12000000");
        expect(capRound).toBeDefined();
        capRound!["maximumReturn"] = {
          creditedAward: "12000000",
          policy: { kind: "capped-continuation", version: 1 },
          poolEligible: true,
          rawAward: "12000000",
        };
        const evs = capRound!["events"] as MutableJson[];
        const complete = evs[evs.length - 1]!;
        (complete["payload"] as MutableJson)["reason"] = "finished";
      },
    );
    expect(verifyArchive(badMaxReturnInject).ok).toBe(false);

    // 14. Valid Rust "count" rule kind in definition.json is accepted!
    const parsedGoldenDef = JSON.parse(
      utf8Decoder.decode(unpackTar(base)[1]!.body),
    ) as unknown[];
    const baseModeTuple = parsedGoldenDef[5] as unknown[];
    const winRulesObj = baseModeTuple[5] as MutableJson;
    winRulesObj["rules"] = [
      {
        awards: [{ amount: "5000000", count: 1 }],
        direction: "left-to-right",
        exclusive: false,
        id: "exact-a-count",
        kind: "count",
        minimum: 1,
        overlap: true,
        priority: 10,
        symbols: ["A"],
        within: "highest",
      },
    ];
    const countDefLine = encodeCanonicalJsonLine(parsedGoldenDef as JsonValue);
    const parsedCountDef = parseRoundCounterDefinition(countDefLine);
    expect(parsedCountDef.winRules.rules[0]!.kind).toBe("count");
    const countAnalysis = analyzeRoundCounterDefinition(parsedCountDef);
    expect(countAnalysis.totalCombinations).toBe(32n);
    if (!rPi.ok) {
      expect(rPi.error.stage).toBe("distributionMath");
    }
  });

  it("samples via two-stage unbiased StatefulPoolSampler on real Rust fixture and enforces single-transaction host idempotency, concurrency, rollback, crash & restart", async () => {
    const tar = loadRealRustV10Fixture();
    const res = verifyArchive(tar);
    expect(res.ok).toBe(true);
    if (!res.ok || res.archive.kind !== "round-counter-package") {
      throw new Error("expected verified v10 archive");
    }
    const archive = res.archive;
    const sampler = new StatefulPoolSampler(archive);
    const seed = deriveSeedFromString("stateful-sampler-check");

    // Stage 1 + Stage 2 sampling at state 6 covers 0x (0 markers), 2x (converting), and 12x (converting + AAA line).
    const payouts = new Set<bigint>();
    const ordinals = new Set<number>();
    for (let i = 0; i < 80; i += 1) {
      const s = sampler.sampleBySeed(6, seed, i);
      expect(s.entry).toBe(6);
      payouts.add(s.payout);
      ordinals.add(s.ordinal);
    }
    expect(payouts.has(0n)).toBe(true);
    expect(payouts.has(2_000_000n)).toBe(true);
    expect(payouts.has(12_000_000n)).toBe(true);
    expect(ordinals.size).toBeGreaterThanOrEqual(4);

    // Transactional persistent host: single-tx debit/payout/counter/idempotency, concurrency, rollback, crash & restart.
    let failCommitNext = false;
    const store = new InMemoryTransactionalRoundStore({
      defaultBalanceMicros: 100_000_000n,
      beforeCommit: async () => {
        // Yield once to exercise real async serialization across concurrent requests.
        await Promise.resolve();
        if (failCommitNext) {
          throw new Error("simulated transactional outage");
        }
      },
    });
    const host = new StatefulRoundHost(archive, store);

    const rev = archive.mathHash;
    let expected = 0;
    let lastSettlement;
    for (let step = 0; step < 4; step += 1) {
      const s = await host.playRound({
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
      expected = s.exitCounter;
      lastSettlement = s;
    }
    expect(store.getDebitedRounds("p1")).toBe(4);

    // Concurrent duplicate requests under same roundId: serialized atomically -> single debit!
    const [c1, c2] = await Promise.all([
      host.playRound({
        roundId: "r-concurrent",
        playerId: "p1",
        gameRevision: rev,
        normalizedStakeMicros: 1_000_000n,
        expectedEntryCounter: expected,
        seed32: seed,
        counter: 50,
      }),
      host.playRound({
        roundId: "r-concurrent",
        playerId: "p1",
        gameRevision: rev,
        normalizedStakeMicros: 1_000_000n,
        expectedEntryCounter: expected,
        seed32: seed,
        counter: 50,
      }),
    ]);
    expect(c1.replayed).toBe(false);
    expect(c2.replayed).toBe(true);
    expect(c2.exitCounter).toBe(c1.exitCounter);
    expect(c2.payoutMicros).toBe(c1.payoutMicros);
    expect(store.getDebitedRounds("p1")).toBe(5);
    expect(c1.exitCounter).toBe(await host.getCounter("p1", rev, 1_000_000n));

    // Conflicting parameters on existing roundId -> round_id_conflict
    if (!lastSettlement) {
      throw new Error("expected lastSettlement");
    }
    await expect(
      host.playRound({
        roundId: "r-3",
        playerId: "p1",
        gameRevision: rev,
        normalizedStakeMicros: 1_000_000n,
        expectedEntryCounter: lastSettlement.entryCounter,
        seed32: seed,
        counter: 99,
      }),
    ).rejects.toThrow(StatefulHostError);

    // Stake switching: isolate 1x and 2x stakes cleanly.
    const stake1Before = await host.getCounter("p1", rev, 1_000_000n);
    expect(await host.getCounter("p1", rev, 2_000_000n)).toBe(0);

    const s2 = await host.playRound({
      roundId: "r-stake2-a",
      playerId: "p1",
      gameRevision: rev,
      normalizedStakeMicros: 2_000_000n,
      expectedEntryCounter: 0,
      seed32: seed,
      counter: 11,
    });
    expect(await host.getCounter("p1", rev, 2_000_000n)).toBe(s2.exitCounter);
    expect(await host.getCounter("p1", rev, 1_000_000n)).toBe(stake1Before);

    // Stale counter rejection leaves counter and balance untouched.
    const wrongExpected = (stake1Before + 1) % 7;
    const balBefore = store.getBalance("p1");
    await expect(
      host.playRound({
        roundId: "r-stale",
        playerId: "p1",
        gameRevision: rev,
        normalizedStakeMicros: 1_000_000n,
        expectedEntryCounter: wrongExpected,
        seed32: seed,
        counter: 12,
      }),
    ).rejects.toThrow(/Stale counter/i);
    expect(store.getBalance("p1")).toBe(balBefore);

    // Commit failure rolls back debit, payout, counter, AND settlement completely!
    failCommitNext = true;
    await expect(
      host.playRound({
        roundId: "r-interrupted",
        playerId: "p1",
        gameRevision: rev,
        normalizedStakeMicros: 1_000_000n,
        expectedEntryCounter: stake1Before,
        seed32: seed,
        counter: 13,
      }),
    ).rejects.toThrow(/transactional outage/i);
    expect(await host.getCounter("p1", rev, 1_000_000n)).toBe(stake1Before);
    expect(store.getBalance("p1")).toBe(balBefore);
    expect(store.getDebitedRounds("p1")).toBe(6);

    // Crash & restart recovery: reconstruct store + host purely from durable snapshot!
    failCommitNext = false;
    const persistedJson = JSON.stringify(store.exportSnapshot());
    const restartedStore = new InMemoryTransactionalRoundStore({
      snapshot: JSON.parse(persistedJson) as ReturnType<
        InMemoryTransactionalRoundStore["exportSnapshot"]
      >,
    });
    const restartedHost = new StatefulRoundHost(archive, restartedStore);
    expect(await restartedHost.getCounter("p1", rev, 1_000_000n)).toBe(
      stake1Before,
    );
    expect(await restartedHost.getCounter("p1", rev, 2_000_000n)).toBe(
      s2.exitCounter,
    );
    // Retrying committed round r-concurrent after restart returns replayed: true with zero extra debit!
    const afterRestartRetry = await restartedHost.playRound({
      roundId: "r-concurrent",
      playerId: "p1",
      gameRevision: rev,
      normalizedStakeMicros: 1_000_000n,
      expectedEntryCounter: c1.entryCounter,
      seed32: seed,
      counter: 50,
    });
    expect(afterRestartRetry.replayed).toBe(true);
    expect(afterRestartRetry.exitCounter).toBe(c1.exitCounter);
    expect(restartedStore.getDebitedRounds("p1")).toBe(6);
    expect(restartedStore.getBalance("p1")).toBe(balBefore);
  });
});
