import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PoolSampler,
  USTAR_BLOCK_SIZE,
  WAGER_UNITS,
  computePoolStats,
  encodeCanonicalJsonLine,
  encodeUtf8,
  parseCanonicalRunMath,
  projectRoundTimeline,
  sha256Hex,
  verifyArchive,
  type EventCapability,
  type JsonArray,
  type JsonObject,
  type VerificationStageName,
} from "./index.js";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const FIXTURES_DIR = resolve(REPO_ROOT, "libs/emotiona/export/tests/fixtures");
const PARITY_MANIFEST_PATH = resolve(FIXTURES_DIR, "parity-manifest.json");

interface ParityShare {
  readonly numerator: string;
  readonly denominator: string;
}

interface ParityFixtureEntry {
  readonly id: string;
  readonly path: string;
  readonly version: number;
  readonly kind: string;
  readonly mathHash: string | null;
  readonly planHash: string | null;
  readonly runHash: string | null;
  readonly distributionHash: string | null;
  readonly checkpointSha256: string | null;
  readonly wager: string;
  readonly hitRate: ParityShare;
  readonly rtp: ParityShare;
  readonly roundCount: number;
  readonly eventCount: number;
  readonly requiredEventCapabilities: readonly EventCapability[];
}

interface ParityManifest {
  readonly fixtures: readonly ParityFixtureEntry[];
}

interface TarPart {
  path: string;
  body: Uint8Array;
}

const utf8Decoder = new TextDecoder("utf-8");

function loadBytes(absPath: string): Uint8Array {
  return new Uint8Array(readFileSync(absPath));
}

function loadRunFixture(filename: string): Uint8Array {
  return loadBytes(resolve(FIXTURES_DIR, filename));
}

function unpackTar(archive: Uint8Array): TarPart[] {
  const parts: TarPart[] = [];
  let offset = 0;
  while (offset + USTAR_BLOCK_SIZE <= archive.length) {
    const header = archive.subarray(offset, offset + USTAR_BLOCK_SIZE);
    if (header.every((b) => b === 0)) {
      break;
    }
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

function packTar(
  parts: readonly TarPart[],
  mutateHeader?: (index: number, header: Uint8Array) => void,
): Uint8Array {
  const chunks: Uint8Array[] = [];
  for (let idx = 0; idx < parts.length; idx += 1) {
    const part = parts[idx]!;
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
    mutateHeader?.(idx, header);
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
  chunks.push(new Uint8Array(2 * USTAR_BLOCK_SIZE));
  const total = chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function repackWithRecomputedDigests(
  archive: Uint8Array,
  mutate: (manifest: Record<string, unknown>, parts: TarPart[]) => void,
): Uint8Array {
  const parts = unpackTar(archive);
  const manifest = JSON.parse(utf8Decoder.decode(parts[0]!.body)) as Record<
    string,
    unknown
  >;
  mutate(manifest, parts);
  const files = manifest["files"] as Array<Record<string, unknown>>;
  for (let i = 1; i < parts.length; i += 1) {
    const fileEntry = files[i - 1];
    if (fileEntry !== undefined) {
      fileEntry["bytes"] = String(parts[i]!.body.length);
      fileEntry["sha256"] = sha256Hex(parts[i]!.body);
    }
  }
  parts[0]!.body = encodeCanonicalJsonLine(manifest as JsonObject);
  return packTar(parts);
}

function parseNdjson(bytes: Uint8Array): Record<string, unknown>[] {
  const text = utf8Decoder.decode(bytes);
  return text
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function encodeNdjson(records: readonly Record<string, unknown>[]): Uint8Array {
  const lines = records.map((r) => encodeCanonicalJsonLine(r as JsonObject));
  const total = lines.reduce((acc, l) => acc + l.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const line of lines) {
    out.set(line, offset);
    offset += line.length;
  }
  return out;
}

const parityManifest = JSON.parse(
  readFileSync(PARITY_MANIFEST_PATH, "utf8"),
) as ParityManifest;

describe("Rust <-> TypeScript golden fixture parity manifest", () => {
  it("covers the canonical v1 through v9 archive fixtures", () => {
    expect(parityManifest.fixtures.map((f) => f.id)).toEqual([
      "lines-v1",
      "run-v2-core",
      "run-v3-supplemented",
      "run-v4-max-return",
      "run-v5-pinned",
      "run-v6-fitted",
      "run-v7-free-spins",
      "run-v7-topology",
      "run-v7-grid-effects",
      "run-v8-composed-per-bucket",
      "run-v8-alternate-wager",
      "run-v8-pay-once-until-no-win",
      "run-v8-cascade-multipliers",
      "run-v8-cascade-multipliers-hard-cap",
      "run-v8-marker-collect",
      "run-v8-marker-collect-hard-cap",
      "run-v8-marker-collect-mixed",
      "run-v8-reel-shift",
      "run-v8-symbol-drops",
      "run-v8-symbol-drops-collected",
      "run-v8-symbol-conversion",
      "run-v8-symbol-conversion-feature-cells",
      "run-v8-symbol-conversion-base-cells",
      "run-v9-visual-kit",
    ]);
  });

  for (const entry of parityManifest.fixtures) {
    it(`matches Rust read_package/read_run_package 100% field-for-field on ${entry.id} (v${entry.version})`, () => {
      const bytes = loadBytes(resolve(REPO_ROOT, entry.path));
      expect(bytes.length).toBeLessThan(32 * 1024);

      const result = verifyArchive(bytes);
      expect(
        result.ok,
        result.ok ? "" : `${result.error.stage}: ${result.error.message}`,
      ).toBe(true);
      if (!result.ok) {
        throw new Error(result.error.message);
      }

      const archive = result.archive;
      expect(archive.version).toBe(entry.version);

      if (archive.kind === "v1-illustrative") {
        expect(entry.kind).toBe("v1-illustrative");
        expect(entry.mathHash).toBeNull();
        expect(entry.planHash).toBeNull();
        expect(entry.runHash).toBeNull();
        expect(entry.distributionHash).toBeNull();
        expect(entry.checkpointSha256).toBeNull();
        expect(WAGER_UNITS.toString()).toBe(entry.wager);
        expect(archive.hitRate.numerator.toString()).toBe(
          entry.hitRate.numerator,
        );
        expect(archive.hitRate.denominator.toString()).toBe(
          entry.hitRate.denominator,
        );
        expect(archive.rtp.numerator.toString()).toBe(entry.rtp.numerator);
        expect(archive.rtp.denominator.toString()).toBe(entry.rtp.denominator);
        expect(archive.pool.length).toBe(entry.roundCount);
        expect(archive.eventCount).toBe(entry.eventCount);
        expect(entry.requiredEventCapabilities).toEqual([]);
      } else if (archive.kind === "run-package") {
        expect(archive.packageKind).toBe(entry.kind);
        expect(archive.mathHash).toBe(entry.mathHash);
        expect(archive.planHash).toBe(entry.planHash);
        expect(archive.runHash).toBe(entry.runHash);
        expect(archive.distributionHash ?? null).toBe(entry.distributionHash);
        expect(
          archive.supplements.replayEvidence ? archive.checkpointSha256 : null,
        ).toBe(entry.checkpointSha256);
        expect(archive.wager.toString()).toBe(entry.wager);
        expect(archive.odds.hitRate.numerator.toString()).toBe(
          entry.hitRate.numerator,
        );
        expect(archive.odds.hitRate.denominator.toString()).toBe(
          entry.hitRate.denominator,
        );
        expect(archive.odds.rtp.numerator.toString()).toBe(entry.rtp.numerator);
        expect(archive.odds.rtp.denominator.toString()).toBe(
          entry.rtp.denominator,
        );
        expect(archive.odds.roundCount).toBe(entry.roundCount);
        expect(archive.pool.length).toBe(entry.roundCount);
        expect(archive.odds.eventCount).toBe(entry.eventCount);
        expect(archive.requiredEventCapabilities).toEqual(
          entry.requiredEventCapabilities,
        );
      }

      // PoolStats, PoolSampler, and RoundPlayer projection all agree on exact rational math.
      const stats = computePoolStats(archive);
      expect(stats.wager.toString()).toBe(entry.wager);
      expect(stats.hitRate.numerator.toString()).toBe(entry.hitRate.numerator);
      expect(stats.hitRate.denominator.toString()).toBe(
        entry.hitRate.denominator,
      );
      expect(stats.rtp.numerator.toString()).toBe(entry.rtp.numerator);
      expect(stats.rtp.denominator.toString()).toBe(entry.rtp.denominator);
      expect(stats.roundCount).toBe(entry.roundCount);
      expect(stats.eventCount).toBe(entry.eventCount);

      const sampler = new PoolSampler(archive);
      expect(sampler.poolSize).toBe(entry.roundCount);
      const sampled = sampler.sampleAt(0n);
      const timeline = projectRoundTimeline(archive, sampled.poolIndex);
      expect(timeline.length).toBeGreaterThanOrEqual(2);
    });
  }

  it("aligns AlternateWager varianceShare, cost-suffixed payoutBands, and base-wager vs return multiples with Rust par_sheet/stats.rs", () => {
    const altResult = verifyArchive(
      loadRunFixture("run-v8-alternate-wager.tar"),
    );
    expect(altResult.ok).toBe(true);
    if (!altResult.ok) throw new Error(altResult.error.message);

    const wager = 1_250_000n;
    const stats = computePoolStats(altResult.archive);
    expect(stats.wager).toBe(wager);
    expect(stats.varianceShare).toEqual({
      numerator: 227n,
      denominator: 400n,
    });

    expect(
      stats.payoutBands.map((band) => ({
        id: band.id,
        label: band.label,
        minPayout: band.minPayout,
        maxPayoutExclusive: band.maxPayoutExclusive,
        roundCount: band.roundCount,
      })),
    ).toEqual([
      {
        id: "zero",
        label: "0x",
        minPayout: 0n,
        maxPayoutExclusive: 1n,
        roundCount: 1,
      },
      {
        id: "sub-1x",
        label: "< 1x cost",
        minPayout: 1n,
        maxPayoutExclusive: wager,
        roundCount: 1,
      },
      {
        id: "1x-2x",
        label: "1x–<2x cost",
        minPayout: wager,
        maxPayoutExclusive: 2n * wager,
        roundCount: 1,
      },
      {
        id: "2x-5x",
        label: "2x–<5x cost",
        minPayout: 2n * wager,
        maxPayoutExclusive: 5n * wager,
        roundCount: 1,
      },
      {
        id: "5x-20x",
        label: "5x–<20x cost",
        minPayout: 5n * wager,
        maxPayoutExclusive: 20n * wager,
        roundCount: 0,
      },
      {
        id: "20x-plus",
        label: "20x+ cost",
        minPayout: 20n * wager,
        maxPayoutExclusive: null,
        roundCount: 0,
      },
    ]);

    expect(
      stats.payoutTable.map((row) => ({
        payout: row.payout,
        multiplier: row.multiplier,
        returnMultiple: row.returnMultiple,
      })),
    ).toEqual([
      { payout: 0n, multiplier: 0, returnMultiple: 0 },
      { payout: 500_000n, multiplier: 0.5, returnMultiple: 0.4 },
      { payout: 1_250_000n, multiplier: 1.25, returnMultiple: 1 },
      { payout: 2_500_000n, multiplier: 2.5, returnMultiple: 2 },
    ]);

    // Standard 1x wager archive keeps unsuffixed labels and identical multiplier/returnMultiple.
    const coreResult = verifyArchive(loadRunFixture("run-v2-core.tar"));
    expect(coreResult.ok).toBe(true);
    if (!coreResult.ok) throw new Error(coreResult.error.message);
    const coreStats = computePoolStats(coreResult.archive);
    expect(coreStats.payoutBands.map((band) => band.label)).toEqual([
      "0x",
      "< 1x",
      "1x–<2x",
      "2x–<5x",
      "5x–<20x",
      "20x+",
    ]);
    for (const row of coreStats.payoutTable) {
      expect(row.multiplier).toBe(row.returnMultiple);
    }
  });

  it("parses BuyBonus composed math suppressing base-mode topology/gridEffects while preserving feature inheritance", () => {
    const buildBuyBonusMath = (featureSparse: JsonObject): Uint8Array => {
      const tuple: JsonArray = [
        "emotiona-composed-math",
        8,
        1,
        { reels: 5, rows: 3 },
        null,
        [
          "base",
          ["A"],
          [["A"], ["A"], ["A"], ["A"], ["A"]],
          [["mid", [1, 1, 1, 1, 1]]],
          [["A", 1, "1000000"]],
          {
            rules: [{ id: "ways-base", kind: "ways" }],
          },
          { cascades: true },
        ],
        [["bonus", featureSparse]],
        [
          {
            behavior: { kind: "additive" },
            modeId: "bonus",
          },
        ],
        {
          cost: "50000000",
          featureModeId: "bonus",
          id: "buy-bonus",
          kind: "buy-bonus",
        },
      ];
      return encodeCanonicalJsonLine(tuple);
    };

    // Feature override explicitly clears topology and gridEffects -> base capabilities suppressed.
    const suppressed = parseCanonicalRunMath(
      buildBuyBonusMath({
        gridEffects: null,
        winRules: { rules: [{ id: "line-bonus", kind: "line" }] },
      }),
    );
    expect(suppressed.wager).toBe(50_000_000n);
    expect(suppressed.wagerMode).toEqual({
      kind: "buy-bonus",
      id: "buy-bonus",
      cost: 50_000_000n,
      featureModeId: "bonus",
    });
    expect(suppressed.requiredEventCapabilities).toEqual([
      "feature-transitions",
      "scoped-variables",
      "alternate-wager",
    ]);

    // Feature override omits winRules and gridEffects -> inherits both from base.
    const inherited = parseCanonicalRunMath(buildBuyBonusMath({}));
    expect(inherited.wager).toBe(50_000_000n);
    expect(inherited.wagerMode).toEqual({
      kind: "buy-bonus",
      id: "buy-bonus",
      cost: 50_000_000n,
      featureModeId: "bonus",
    });
    expect(inherited.requiredEventCapabilities).toEqual([
      "feature-transitions",
      "scoped-variables",
      "topology-win-rules",
      "grid-transformations",
      "alternate-wager",
    ]);
  });
});

describe("Rust <-> TypeScript 21-vector adversarial mutation matrix", () => {
  const v2 = loadRunFixture("run-v2-core.tar");
  const v3 = loadRunFixture("run-v3-supplemented.tar");
  const v6 = loadRunFixture("run-v6-fitted.tar");
  const v8 = loadRunFixture("run-v8-composed-per-bucket.tar");
  const v8Alt = loadRunFixture("run-v8-alternate-wager.tar");

  // 1. Bad TAR checksum
  const badCksum = new Uint8Array(v2);
  badCksum[148] = badCksum[148] === 0x30 ? 0x31 : 0x30;

  // 2. Non-zero TAR block padding
  const nonzeroPadding = new Uint8Array(v2);
  const manifestSize = unpackTar(v2)[0]!.body.length;
  expect(manifestSize % USTAR_BLOCK_SIZE).not.toBe(0);
  nonzeroPadding[USTAR_BLOCK_SIZE + manifestSize] = 0x01;

  // 3. Trailing archive bytes after EOF trailer
  const trailingBytes = new Uint8Array(v2.length + 1);
  trailingBytes.set(v2);
  trailingBytes[v2.length] = 0x00;

  // 4. Path traversal (../definition.json)
  const pathTraversal = packTar(unpackTar(v2), (idx, header) => {
    if (idx === 1) {
      header.fill(0, 0, 100);
      header.set(encodeUtf8("../definition.json"), 0);
    }
  });

  // 5. PAX extended header (typeflag = 'x')
  const paxHeader = packTar(unpackTar(v2), (idx, header) => {
    if (idx === 0) {
      header[156] = 0x78; // 'x'
    }
  });

  // 6. Manifest SHA-256 mismatch
  const manifestShaMismatch = (() => {
    const parts = unpackTar(v2);
    const body = new Uint8Array(parts[1]!.body);
    body[0] = body[0]! ^ 0x01;
    parts[1]!.body = body;
    return packTar(parts);
  })();

  // 7. Unsorted JSON keys
  const unsortedKeys = (() => {
    const parts = unpackTar(v2);
    const text = utf8Decoder.decode(parts[0]!.body);
    expect(text.startsWith('{"files":')).toBe(true);
    const unsorted = `{"version":2,${text.slice(1).replace(',"version":2', "")}`;
    parts[0]!.body = encodeUtf8(unsorted);
    return packTar(parts);
  })();

  // 8. Duplicate Unicode-escaped JSON key (vers\u0069on)
  const duplicateEscapedKey = (() => {
    const parts = unpackTar(v2);
    const text = utf8Decoder.decode(parts[0]!.body);
    expect(text).toContain('"version":2');
    parts[0]!.body = encodeUtf8(
      text.replace('"version":2', '"vers\\u0069on":2,"version":2'),
    );
    return packTar(parts);
  })();

  // 9. Float bare number token (1.0)
  const floatToken = repackWithRecomputedDigests(v2, (_m, parts) => {
    const text = utf8Decoder.decode(parts[2]!.body);
    expect(text).toContain('"roundVersion":1');
    parts[2]!.body = encodeUtf8(
      text.replace('"roundVersion":1', '"roundVersion":1.0'),
    );
  });

  // 10. Evaluator 8 vs non-Evaluator-8 cap violation (>256 KiB NDJSON record on non-Eval-8)
  const nonEval8CapViolation = repackWithRecomputedDigests(v2, (_m, parts) => {
    parts[4]!.body = encodeUtf8(`{"padding":"${"a".repeat(260 * 1024)}"}\n`);
  });

  // 11. Tampered planHash
  const badPlanHash = repackWithRecomputedDigests(v2, (m) => {
    m["planHash"] = "0".repeat(64);
  });

  // 12. Tampered runHash
  const badRunHash = repackWithRecomputedDigests(v2, (m) => {
    m["runHash"] = "0".repeat(64);
  });

  // 13. Tampered distributionHash
  const badDistributionHash = repackWithRecomputedDigests(v6, (m) => {
    m["distributionHash"] = "0".repeat(64);
  });

  // 14. Tampered checkpointSha256 in replay-evidence.json
  const badCheckpointSha = repackWithRecomputedDigests(v3, (_m, parts) => {
    const replay = parts.find((p) => p.path === "replay-evidence.json")!;
    const obj = JSON.parse(utf8Decoder.decode(replay.body)) as Record<
      string,
      unknown
    >;
    obj["checkpointSha256"] = "0".repeat(64);
    replay.body = encodeCanonicalJsonLine(obj as JsonObject);
  });

  // 15. Wrong archiveVersion
  const wrongVersion = repackWithRecomputedDigests(v2, (m) => {
    m["version"] = 3;
  });

  // 16. Undeclared EventCapability
  const undeclaredCapability = repackWithRecomputedDigests(v8, (m) => {
    m["requiredEventCapabilities"] = [
      "feature-transitions",
      "scoped-variables",
      "grid-transformations",
    ];
  });

  // 17. Altered pool weight breaking totalMass = 1/1
  const badPoolWeight = repackWithRecomputedDigests(v2, (_m, parts) => {
    const rows = parseNdjson(parts[3]!.body);
    rows[0]!["weight"] = { denominator: "999", numerator: "1" };
    parts[3]!.body = encodeNdjson(rows);
  });

  // 18. Altered math-report.json
  const badMathReport = repackWithRecomputedDigests(v3, (_m, parts) => {
    const report = parts.find((p) => p.path === "math-report.json")!;
    const obj = JSON.parse(utf8Decoder.decode(report.body)) as {
      odds: Record<string, unknown>;
    };
    obj.odds["roundCount"] = 999;
    report.body = encodeCanonicalJsonLine(obj as unknown as JsonObject);
  });

  // 19. Altered replay-evidence.json
  const badReplayEvidence = repackWithRecomputedDigests(v3, (_m, parts) => {
    const replay = parts.find((p) => p.path === "replay-evidence.json")!;
    const obj = JSON.parse(utf8Decoder.decode(replay.body)) as Record<
      string,
      unknown
    >;
    obj["eventCount"] = 999;
    replay.body = encodeCanonicalJsonLine(obj as JsonObject);
  });

  // 20. Event ledger running-total / payout mismatch
  const badEventLedger = repackWithRecomputedDigests(v2, (_m, parts) => {
    const rounds = parseNdjson(parts[4]!.body);
    const events = rounds[0]!["events"] as Array<Record<string, unknown>>;
    events[0]!["runningTotal"] = "1";
    parts[4]!.body = encodeNdjson(rounds);
  });

  // 21. Mismatched manifest.wager on AlternateWager archive
  const badManifestWager = repackWithRecomputedDigests(v8Alt, (m) => {
    m["wager"] = "2000000";
  });

  const cases: readonly (readonly [
    string,
    Uint8Array,
    VerificationStageName,
  ])[] = [
    ["01-bad-tar-checksum", badCksum, "container"],
    ["02-nonzero-tar-padding", nonzeroPadding, "container"],
    ["03-trailing-archive-bytes", trailingBytes, "container"],
    ["04-path-traversal", pathTraversal, "container"],
    ["05-pax-extended-header", paxHeader, "container"],
    ["06-manifest-sha256-mismatch", manifestShaMismatch, "digests"],
    ["07-unsorted-json-keys", unsortedKeys, "canonicalJson"],
    ["08-duplicate-unicode-escaped-key", duplicateEscapedKey, "canonicalJson"],
    ["09-float-bare-number-token", floatToken, "canonicalJson"],
    ["10-non-eval8-cap-violation", nonEval8CapViolation, "canonicalJson"],
    ["11-tampered-plan-hash", badPlanHash, "identities"],
    ["12-tampered-run-hash", badRunHash, "identities"],
    ["13-tampered-distribution-hash", badDistributionHash, "identities"],
    ["14-tampered-checkpoint-sha256", badCheckpointSha, "supplements"],
    ["15-wrong-archive-version", wrongVersion, "identities"],
    ["16-undeclared-event-capability", undeclaredCapability, "identities"],
    ["17-altered-pool-weight-mass", badPoolWeight, "distributionMath"],
    ["18-altered-math-report", badMathReport, "supplements"],
    ["19-altered-replay-evidence", badReplayEvidence, "supplements"],
    ["20-event-ledger-running-total", badEventLedger, "eventLedger"],
    ["21-mismatched-manifest-wager", badManifestWager, "identities"],
  ];

  it("includes all 21 adversarial mutation vectors", () => {
    expect(cases).toHaveLength(21);
  });

  for (const [name, bytes, expectedStage] of cases) {
    it(`rejects adversarial vector ${name} at stage ${expectedStage}`, () => {
      const result = verifyArchive(bytes);
      expect(result.ok, `verifyArchive unexpectedly accepted ${name}`).toBe(
        false,
      );
      if (!result.ok) {
        expect(result.error.stage).toBe(expectedStage);
      }
    });
  }

  it("rejects omitted manifest.wager and missing/mismatched RoundStarted.wagerMode on AlternateWager archives", () => {
    const missingManifestWager = repackWithRecomputedDigests(v8Alt, (m) => {
      delete m["wager"];
    });
    const res1 = verifyArchive(missingManifestWager);
    expect(res1.ok).toBe(false);
    if (!res1.ok) expect(res1.error.stage).toBe("identities");

    const strippedRoundWagerMode = repackWithRecomputedDigests(
      v8Alt,
      (_m, parts) => {
        const rounds = parseNdjson(parts[4]!.body);
        const events = rounds[0]!["events"] as Array<{
          payload: Record<string, unknown>;
        }>;
        delete events[0]!.payload["wagerMode"];
        parts[4]!.body = encodeNdjson(rounds);
        const replay = parts.find((p) => p.path === "replay-evidence.json")!;
        const replayObj = JSON.parse(utf8Decoder.decode(replay.body)) as Record<
          string,
          unknown
        >;
        replayObj["eventsSha256"] = sha256Hex(parts[4]!.body);
        replay.body = encodeCanonicalJsonLine(replayObj as JsonObject);
      },
    );
    const res2 = verifyArchive(strippedRoundWagerMode);
    expect(res2.ok).toBe(false);
    if (!res2.ok) expect(res2.error.stage).toBe("eventLedger");

    const mismatchedRoundWagerMode = repackWithRecomputedDigests(
      v8Alt,
      (_m, parts) => {
        const rounds = parseNdjson(parts[4]!.body);
        const events = rounds[0]!["events"] as Array<{
          payload: Record<string, unknown>;
        }>;
        const wagerMode = events[0]!.payload["wagerMode"] as Record<
          string,
          unknown
        >;
        wagerMode["cost"] = "1500000";
        parts[4]!.body = encodeNdjson(rounds);
        const replay = parts.find((p) => p.path === "replay-evidence.json")!;
        const replayObj = JSON.parse(utf8Decoder.decode(replay.body)) as Record<
          string,
          unknown
        >;
        replayObj["eventsSha256"] = sha256Hex(parts[4]!.body);
        replay.body = encodeCanonicalJsonLine(replayObj as JsonObject);
      },
    );
    const res2b = verifyArchive(mismatchedRoundWagerMode);
    expect(res2b.ok).toBe(false);
    if (!res2b.ok) expect(res2b.error.stage).toBe("eventLedger");

    // Non-Evaluator-8 definition.json > 256 KiB cap (still < Evaluator 8's 1 MiB cap)
    const oversizedNonEval8Def = repackWithRecomputedDigests(v2, (m, parts) => {
      const strip = `["A"${',"A"'.repeat(70_000)}]`;
      const defText = `["emotiona-lines-math",1,1,1,1,"base",["A"],[${strip},["A"],["A"],["A"],["A"]],[],[]]\n`;
      const defBytes = encodeUtf8(defText);
      expect(defBytes.length).toBeGreaterThan(256 * 1024 + 1);
      expect(defBytes.length).toBeLessThan(1024 * 1024);
      m["mathHash"] = sha256Hex(defBytes.subarray(0, defBytes.length - 1));
      parts[1]!.body = defBytes;
    });
    const res3 = verifyArchive(oversizedNonEval8Def);
    expect(res3.ok).toBe(false);
    if (!res3.ok) expect(res3.error.stage).toBe("canonicalJson");
  });
});
