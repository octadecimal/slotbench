/**
 * Offline verifier for `v10` state-conditioned round-counter packages,
 * matching `libs/emotiona/export/src/round_counter.rs`.
 */

import {
  MAX_RECORD_V8,
  forEachCanonicalNdjsonRecord,
  parseCanonicalJsonObject,
  type JsonObject,
} from "./canonical-json.js";
import {
  ROUND_COUNTER_ARCHIVE_VERSION,
  computeRoundCounterPackageHash,
  parseCanonicalRunMath,
} from "./identities.js";
import {
  asBoolean,
  asJsonArray,
  asJsonObject,
  asString,
  asU32,
  assertExactKeys,
  bytesArraysEqual,
  isValidArchiveId,
  isValidSha256Hex,
  parseAmountU64,
  parseRoundAwardU128,
  parseSeed32,
} from "./parse-helpers.js";
import {
  ONE_SHARE,
  ZERO_SHARE,
  addShare,
  divShare,
  isZeroShare,
  makeShare,
  mulShare,
  parseShare,
  shareEquals,
  wagerRatio,
  type Share,
} from "./rational.js";
import { sha256Hex } from "./sha256.js";
import type {
  ArchiveFileEntry,
  EventCapability,
  RoundCounterGroupSpec,
  RoundCounterManifestMeta,
  RoundCounterPoolRound,
  RoundCounterStateSpec,
  RoundCounterStateTable,
  RunOdds,
  RunOrigin,
  RunPackageKind,
  VerificationChecks,
  VerificationStageName,
  VerificationStageResult,
  VerifiedRoundCounterArchive,
} from "./types.js";
import { UstarReader, type UstarEntry } from "./ustar.js";
import { StageFailure } from "./verify-v1.js";

const DEFINITION_V8_LIMIT = 1024 * 1024 + 1;
const STATE_TABLE_LIMIT = 1024 * 1024;
const POOL_LIMIT = 16 * 1024 * 1024;
const EVENTS_LIMIT = 128 * 1024 * 1024;

const VALID_CAPABILITIES = new Set<EventCapability>([
  "feature-transitions",
  "scoped-variables",
  "topology-win-rules",
  "grid-transformations",
  "locked-coins",
  "alternate-wager",
  "round-counter",
]);

function fail(stage: VerificationStageName, message: string): never {
  throw new StageFailure(stage, message);
}

function parseU64Field(raw: unknown, label: string): bigint {
  if (typeof raw === "number") {
    if (!Number.isSafeInteger(raw) || raw < 0) {
      throw new Error(`expected nonnegative integer for ${label}`);
    }
    return BigInt(raw);
  }
  return parseAmountU64(raw as never, label);
}

function parseArchiveShare(raw: unknown, label: string): Share {
  const obj = asJsonObject(raw as never, label);
  assertExactKeys(obj, ["denominator", "numerator"], [], label);
  return parseShare(obj);
}

function parseOrigin(raw: unknown): RunOrigin {
  const obj = asJsonObject(raw as never, "manifest.origin");
  assertExactKeys(
    obj,
    ["inputDigest", "resultDigest", "revisionId", "runId"],
    [],
    "manifest.origin",
  );
  const runId = asString(obj["runId"], "manifest.origin.runId");
  const revisionRaw = obj["revisionId"];
  const revisionId =
    revisionRaw === null
      ? null
      : asString(revisionRaw, "manifest.origin.revisionId");
  const inputDigest = asString(
    obj["inputDigest"],
    "manifest.origin.inputDigest",
  );
  const resultDigest = asString(
    obj["resultDigest"],
    "manifest.origin.resultDigest",
  );
  if (
    !isValidArchiveId(runId) ||
    (revisionId !== null && !isValidArchiveId(revisionId)) ||
    !isValidSha256Hex(inputDigest) ||
    !isValidSha256Hex(resultDigest)
  ) {
    throw new Error("invalid manifest origin");
  }
  return { runId, revisionId, inputDigest, resultDigest };
}

function parseFileEvidence(raw: unknown): readonly {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
}[] {
  const arr = asJsonArray(raw as never, "manifest.files");
  if (arr.length !== 4) {
    throw new Error("v10 manifest must list exactly 4 body files");
  }
  return arr.map((item, idx) => {
    const obj = asJsonObject(item, `manifest.files[${idx}]`);
    assertExactKeys(
      obj,
      ["bytes", "path", "sha256"],
      [],
      `manifest.files[${idx}]`,
    );
    const path = asString(obj["path"], `manifest.files[${idx}].path`);
    const bytesBig = parseAmountU64(
      obj["bytes"],
      `manifest.files[${idx}].bytes`,
    );
    if (bytesBig > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error(`file size overflow for ${path}`);
    }
    const sha256 = asString(obj["sha256"], `manifest.files[${idx}].sha256`);
    if (!isValidSha256Hex(sha256)) {
      throw new Error(`invalid sha256 for ${path}`);
    }
    return { path, bytes: Number(bytesBig), sha256 };
  });
}

function parseOdds(raw: unknown): RunOdds {
  const obj = asJsonObject(raw as never, "manifest.odds");
  assertExactKeys(
    obj,
    ["eventCount", "hitRate", "roundCount", "rtp", "totalMass"],
    [],
    "manifest.odds",
  );
  return {
    totalMass: parseArchiveShare(obj["totalMass"], "manifest.odds.totalMass"),
    hitRate: parseArchiveShare(obj["hitRate"], "manifest.odds.hitRate"),
    rtp: parseArchiveShare(obj["rtp"], "manifest.odds.rtp"),
    roundCount: asU32(obj["roundCount"], "manifest.odds.roundCount"),
    eventCount: asU32(obj["eventCount"], "manifest.odds.eventCount"),
  };
}

function parseManifestRoundCounter(raw: unknown): RoundCounterManifestMeta {
  const obj = asJsonObject(raw as never, "manifest.roundCounter");
  assertExactKeys(
    obj,
    [
      "cap",
      "markerSymbolId",
      "maxCombinedAward",
      "minDistinctSeedsPerGroup",
      "period",
      "reachableStates",
      "threshold",
      "totalCombinations",
      "wildSymbolId",
    ],
    [],
    "manifest.roundCounter",
  );
  const markerSymbolId = asString(
    obj["markerSymbolId"],
    "manifest.roundCounter.markerSymbolId",
  );
  const wildSymbolId = asString(
    obj["wildSymbolId"],
    "manifest.roundCounter.wildSymbolId",
  );
  const threshold = asU32(obj["threshold"], "manifest.roundCounter.threshold");
  const totalCombinations = parseU64Field(
    obj["totalCombinations"],
    "manifest.roundCounter.totalCombinations",
  );
  const maxCombinedAward = parseAmountU64(
    obj["maxCombinedAward"],
    "manifest.roundCounter.maxCombinedAward",
  );
  const cap = parseAmountU64(obj["cap"], "manifest.roundCounter.cap");
  const period = asU32(obj["period"], "manifest.roundCounter.period");
  const minDistinctSeedsPerGroup = asU32(
    obj["minDistinctSeedsPerGroup"],
    "manifest.roundCounter.minDistinctSeedsPerGroup",
  );
  const reachableRaw = asJsonArray(
    obj["reachableStates"],
    "manifest.roundCounter.reachableStates",
  );
  const reachableStates = reachableRaw.map((v, i) =>
    asU32(v, `manifest.roundCounter.reachableStates[${i}]`),
  );
  return {
    markerSymbolId,
    wildSymbolId,
    threshold,
    totalCombinations,
    maxCombinedAward,
    cap,
    period,
    reachableStates,
    minDistinctSeedsPerGroup,
  };
}

function parseStateTable(obj: JsonObject): RoundCounterStateTable {
  assertExactKeys(
    obj,
    [
      "cap",
      "maxCombinedAward",
      "minDistinctSeedsPerGroup",
      "period",
      "reachableStates",
      "states",
      "stationaryHitRate",
      "stationaryRtp",
      "threshold",
      "totalCombinations",
    ],
    [],
    "state-table.json",
  );
  const threshold = asU32(obj["threshold"], "stateTable.threshold");
  const totalCombinations = parseU64Field(
    obj["totalCombinations"],
    "stateTable.totalCombinations",
  );
  const maxCombinedAward = parseAmountU64(
    obj["maxCombinedAward"],
    "stateTable.maxCombinedAward",
  );
  const cap = parseAmountU64(obj["cap"], "stateTable.cap");
  const period = asU32(obj["period"], "stateTable.period");
  const minDistinctSeedsPerGroup = asU32(
    obj["minDistinctSeedsPerGroup"],
    "stateTable.minDistinctSeedsPerGroup",
  );
  const reachableStates = asJsonArray(
    obj["reachableStates"],
    "stateTable.reachableStates",
  ).map((v, i) => asU32(v, `stateTable.reachableStates[${i}]`));
  const stationaryRtp = parseArchiveShare(
    obj["stationaryRtp"],
    "stateTable.stationaryRtp",
  );
  const stationaryHitRate = parseArchiveShare(
    obj["stationaryHitRate"],
    "stateTable.stationaryHitRate",
  );
  const statesArr = asJsonArray(obj["states"], "stateTable.states");
  const states: RoundCounterStateSpec[] = statesArr.map((item, sIdx) => {
    const sObj = asJsonObject(item, `stateTable.states[${sIdx}]`);
    assertExactKeys(
      sObj,
      [
        "entry",
        "exitProbabilities",
        "groups",
        "hitRate",
        "meanReturn",
        "stationaryWeight",
      ],
      [],
      `stateTable.states[${sIdx}]`,
    );
    const entry = asU32(sObj["entry"], `stateTable.states[${sIdx}].entry`);
    const stationaryWeight = parseArchiveShare(
      sObj["stationaryWeight"],
      `stateTable.states[${sIdx}].stationaryWeight`,
    );
    const meanReturn = parseArchiveShare(
      sObj["meanReturn"],
      `stateTable.states[${sIdx}].meanReturn`,
    );
    const hitRate = parseArchiveShare(
      sObj["hitRate"],
      `stateTable.states[${sIdx}].hitRate`,
    );
    const exitProbabilities = asJsonArray(
      sObj["exitProbabilities"],
      `stateTable.states[${sIdx}].exitProbabilities`,
    ).map((p, eIdx) =>
      parseArchiveShare(
        p,
        `stateTable.states[${sIdx}].exitProbabilities[${eIdx}]`,
      ),
    );
    const groupsArr = asJsonArray(
      sObj["groups"],
      `stateTable.states[${sIdx}].groups`,
    );
    const groups: RoundCounterGroupSpec[] = groupsArr.map((gItem, gIdx) => {
      const gObj = asJsonObject(
        gItem,
        `stateTable.states[${sIdx}].groups[${gIdx}]`,
      );
      assertExactKeys(
        gObj,
        ["count", "exit", "mass", "payout", "retainedSeeds"],
        [],
        `stateTable.states[${sIdx}].groups[${gIdx}]`,
      );
      return {
        exit: asU32(
          gObj["exit"],
          `stateTable.states[${sIdx}].groups[${gIdx}].exit`,
        ),
        payout: parseAmountU64(
          gObj["payout"],
          `stateTable.states[${sIdx}].groups[${gIdx}].payout`,
        ),
        count: parseU64Field(
          gObj["count"],
          `stateTable.states[${sIdx}].groups[${gIdx}].count`,
        ),
        mass: parseArchiveShare(
          gObj["mass"],
          `stateTable.states[${sIdx}].groups[${gIdx}].mass`,
        ),
        retainedSeeds: asU32(
          gObj["retainedSeeds"],
          `stateTable.states[${sIdx}].groups[${gIdx}].retainedSeeds`,
        ),
      };
    });
    return {
      entry,
      stationaryWeight,
      meanReturn,
      hitRate,
      exitProbabilities,
      groups,
    };
  });

  return {
    threshold,
    totalCombinations,
    maxCombinedAward,
    cap,
    period,
    reachableStates,
    minDistinctSeedsPerGroup,
    stationaryRtp,
    stationaryHitRate,
    states,
  };
}

function parsePoolRow(obj: JsonObject, index: number): RoundCounterPoolRound {
  const label = `pool[${index}]`;
  assertExactKeys(
    obj,
    ["entry", "exit", "groupMass", "ordinal", "payout", "seed", "weight"],
    [],
    label,
  );
  return {
    entry: asU32(obj["entry"], `${label}.entry`),
    exit: asU32(obj["exit"], `${label}.exit`),
    ordinal: asU32(obj["ordinal"], `${label}.ordinal`),
    seed: parseSeed32(obj["seed"], `${label}.seed`),
    payout: parseAmountU64(obj["payout"], `${label}.payout`),
    groupMass: parseArchiveShare(obj["groupMass"], `${label}.groupMass`),
    weight: parseArchiveShare(obj["weight"], `${label}.weight`),
  };
}

function seedHex(seed: readonly number[]): string {
  return seed.map((b) => b.toString(16).padStart(2, "0")).join("");
}

function verifyRoundEventLedger(
  roundObj: JsonObject,
  row: RoundCounterPoolRound,
  mathHash: string,
  wager: bigint,
  cap: bigint,
  threshold: number,
  index: number,
): number {
  const label = `events[${index}]`;
  const version = asU32(roundObj["version"], `${label}.version`);
  if (version !== 2) {
    fail(
      "eventLedger",
      `${label} must be version 2 stateful round (got ${version})`,
    );
  }
  const snapshotId = asString(roundObj["snapshotId"], `${label}.snapshotId`);
  if (snapshotId !== mathHash) {
    fail("eventLedger", `${label}.snapshotId disagrees with manifest mathHash`);
  }
  const roundWager = parseAmountU64(roundObj["wager"], `${label}.wager`);
  if (roundWager !== wager) {
    fail("eventLedger", `${label}.wager disagrees with manifest wager`);
  }
  const roundSeed = parseSeed32(roundObj["seed"], `${label}.seed`);
  if (!bytesArraysEqual(roundSeed, row.seed)) {
    fail("eventLedger", `${label}.seed disagrees with pool row seed`);
  }
  const roundTotal = parseRoundAwardU128(roundObj["total"], `${label}.total`);
  if (roundTotal !== row.payout || roundTotal > cap) {
    fail(
      "eventLedger",
      `replayed round disagrees with pool row payout at ${label}`,
    );
  }

  const rcObj = asJsonObject(roundObj["roundCounter"], `${label}.roundCounter`);
  assertExactKeys(
    rcObj,
    ["converted", "entry", "exit", "visible"],
    [],
    `${label}.roundCounter`,
  );
  const rcEntry = asU32(rcObj["entry"], `${label}.roundCounter.entry`);
  const rcVisible = asU32(rcObj["visible"], `${label}.roundCounter.visible`);
  const rcExit = asU32(rcObj["exit"], `${label}.roundCounter.exit`);
  const rcConverted = asBoolean(
    rcObj["converted"],
    `${label}.roundCounter.converted`,
  );
  const expectedConverted = rcEntry + rcVisible >= threshold;
  const expectedExit = expectedConverted ? 0 : rcEntry + rcVisible;
  if (
    rcEntry !== row.entry ||
    rcExit !== row.exit ||
    rcConverted !== expectedConverted ||
    rcExit !== expectedExit
  ) {
    fail(
      "eventLedger",
      `replayed round disagrees with pool row counter state at ${label}`,
    );
  }

  const events = asJsonArray(roundObj["events"], `${label}.events`);
  if (events.length < 2) {
    fail("eventLedger", `${label}.events is incomplete`);
  }
  let running = 0n;
  let sawStart = false;
  let sawComplete = false;
  let sawMystery = false;
  let lastCounterVar: number | undefined;

  for (let i = 0; i < events.length; i += 1) {
    const ev = asJsonObject(events[i], `${label}.events[${i}]`);
    const seq = asU32(ev["sequence"], `${label}.events[${i}].sequence`);
    if (seq !== i) {
      fail(
        "eventLedger",
        `non-sequential event index at ${label}.events[${i}]`,
      );
    }
    const delta = parseAmountU64(ev["delta"], `${label}.events[${i}].delta`);
    const runningTotal = parseRoundAwardU128(
      ev["runningTotal"],
      `${label}.events[${i}].runningTotal`,
    );
    running += delta;
    if (running !== runningTotal) {
      fail("eventLedger", `runningTotal mismatch at ${label}.events[${i}]`);
    }
    const payload = asJsonObject(
      ev["payload"],
      `${label}.events[${i}].payload`,
    );
    const kind = asString(
      payload["kind"],
      `${label}.events[${i}].payload.kind`,
    );
    if (i === 0) {
      if (kind !== "round-started") {
        fail("eventLedger", `${label} must start with round-started`);
      }
      const startEntry = asU32(
        payload["entryCounter"],
        `${label}.events[0].payload.entryCounter`,
      );
      if (startEntry !== row.entry) {
        fail(
          "eventLedger",
          `replayed round disagrees with pool row entryCounter at ${label}`,
        );
      }
      sawStart = true;
    }
    if (kind === "variable-set") {
      if (payload["scope"] === "round" && payload["id"] === "round-counter") {
        const valObj = asJsonObject(
          payload["value"],
          `${label}.events[${i}].payload.value`,
        );
        if (valObj["type"] !== "counter") {
          fail("eventLedger", `round-counter variable must be counter type`);
        }
        lastCounterVar = asU32(
          valObj["value"],
          `${label}.events[${i}].payload.value.value`,
        );
      }
    } else if (kind === "grid-transformed") {
      const action = asString(
        payload["action"],
        `${label}.events[${i}].payload.action`,
      );
      const operation = asString(
        payload["operation"],
        `${label}.events[${i}].payload.operation`,
      );
      if (action === "round-counter-mystery" && operation === "mystery") {
        const draws = asJsonArray(
          payload["drawSequences"],
          `${label}.events[${i}].payload.drawSequences`,
        );
        if (draws.length !== 0) {
          fail("eventLedger", `round-counter-mystery must consume zero draws`);
        }
        sawMystery = true;
      }
    } else if (kind === "round-completed") {
      if (i !== events.length - 1) {
        fail(
          "eventLedger",
          `round-completed must be the final event at ${label}`,
        );
      }
      sawComplete = true;
    }
  }

  if (!sawStart || !sawComplete) {
    fail("eventLedger", `${label} missing round-started or round-completed`);
  }
  if (running !== roundTotal) {
    fail(
      "eventLedger",
      `${label} final running total disagrees with round.total`,
    );
  }
  if (lastCounterVar !== row.exit) {
    fail(
      "eventLedger",
      `${label} final round-counter variable (${String(lastCounterVar)}) disagrees with exit (${row.exit})`,
    );
  }
  if (sawMystery !== rcConverted) {
    fail(
      "eventLedger",
      `${label} Mystery transformation presence disagrees with conversion state`,
    );
  }

  return events.length;
}

export function verifyRoundCounterArchive(
  reader: UstarReader,
  manifestEntry: UstarEntry,
  manifestObj: JsonObject,
): {
  readonly archive: VerifiedRoundCounterArchive;
  readonly checks: VerificationChecks;
} {
  // 1) Parse manifest fields.
  let kind: RunPackageKind;
  let origin: RunOrigin;
  let mathHash: string;
  let packageHash: string;
  let listedFiles: readonly {
    readonly path: string;
    readonly bytes: number;
    readonly sha256: string;
  }[];
  let odds: RunOdds;
  let requiredCaps: EventCapability[];
  let wager: bigint;
  let rcMeta: RoundCounterManifestMeta;

  try {
    assertExactKeys(
      manifestObj,
      [
        "files",
        "kind",
        "mathHash",
        "odds",
        "origin",
        "packageHash",
        "requiredEventCapabilities",
        "roundCounter",
        "version",
        "wager",
      ],
      [],
      "manifest.json",
    );
    const version = asU32(manifestObj["version"], "manifest.version");
    if (version !== ROUND_COUNTER_ARCHIVE_VERSION) {
      throw new Error("expected v10 round-counter archive");
    }
    const rawKind = asString(manifestObj["kind"], "manifest.kind");
    if (rawKind !== "verified" && rawKind !== "development") {
      throw new Error("invalid manifest kind");
    }
    kind = rawKind;
    origin = parseOrigin(manifestObj["origin"]);
    mathHash = asString(manifestObj["mathHash"], "manifest.mathHash");
    packageHash = asString(manifestObj["packageHash"], "manifest.packageHash");
    if (!isValidSha256Hex(mathHash) || !isValidSha256Hex(packageHash)) {
      throw new Error("invalid manifest hash digest");
    }
    listedFiles = parseFileEvidence(manifestObj["files"]);
    odds = parseOdds(manifestObj["odds"]);
    const capsArr = asJsonArray(
      manifestObj["requiredEventCapabilities"],
      "manifest.requiredEventCapabilities",
    );
    requiredCaps = capsArr.map((item, idx) => {
      const cap = asString(item, `manifest.requiredEventCapabilities[${idx}]`);
      if (!VALID_CAPABILITIES.has(cap as EventCapability)) {
        throw new Error(`unknown event capability: ${cap}`);
      }
      return cap as EventCapability;
    });
    wager = parseAmountU64(manifestObj["wager"], "manifest.wager");
    rcMeta = parseManifestRoundCounter(manifestObj["roundCounter"]);
  } catch (err) {
    fail(
      "canonicalJson",
      err instanceof Error ? err.message : "invalid v10 manifest",
    );
  }

  // 2) Read archive entries in strict order and verify byte lengths & SHA-256 digests.
  const expectedEntries: readonly [string, number][] = [
    ["definition.json", DEFINITION_V8_LIMIT],
    ["state-table.json", STATE_TABLE_LIMIT],
    ["pool.ndjson", POOL_LIMIT],
    ["events.ndjson", EVENTS_LIMIT],
  ];
  const entries: UstarEntry[] = [];
  const files: ArchiveFileEntry[] = [
    {
      path: manifestEntry.path,
      bytes: manifestEntry.bytes.length,
      sha256: sha256Hex(manifestEntry.bytes),
      rawBytes: manifestEntry.bytes,
    },
  ];
  for (let i = 0; i < expectedEntries.length; i += 1) {
    const [expectedPath, limit] = expectedEntries[i]!;
    const evidence = listedFiles[i]!;
    if (evidence.path !== expectedPath) {
      fail(
        "container",
        `unexpected file entry at index ${i}: ${evidence.path}`,
      );
    }
    let entry: UstarEntry;
    try {
      entry = reader.readEntry(expectedPath, limit);
    } catch (err) {
      fail(
        "container",
        err instanceof Error ? err.message : `failed reading ${expectedPath}`,
      );
    }
    if (entry.bytes.length !== evidence.bytes) {
      fail("digests", `${expectedPath} byte length disagrees with manifest`);
    }
    const actualSha = sha256Hex(entry.bytes);
    if (actualSha !== evidence.sha256) {
      fail("digests", `${expectedPath} sha256 disagrees with manifest`);
    }
    entries.push(entry);
    files.push({
      path: expectedPath,
      bytes: entry.bytes.length,
      sha256: actualSha,
      rawBytes: entry.bytes,
    });
  }
  try {
    reader.finish();
  } catch (err) {
    fail(
      "container",
      err instanceof Error ? err.message : "unexpected trailing archive data",
    );
  }

  const defBytes = entries[0]!.bytes;
  const stateTableBytes = entries[1]!.bytes;
  const poolBytes = entries[2]!.bytes;
  const eventsBytes = entries[3]!.bytes;

  // 3) Parse canonical definition, state-table, pool, and verify cryptographic identities.
  let math;
  let stateTable: RoundCounterStateTable;
  try {
    math = parseCanonicalRunMath(defBytes);
    stateTable = parseStateTable(parseCanonicalJsonObject(stateTableBytes));
  } catch (err) {
    fail(
      "canonicalJson",
      err instanceof Error ? err.message : "invalid canonical JSON",
    );
  }

  if (math.roundCounter === undefined) {
    fail("identities", "v10 definition.json does not configure roundCounter");
  }
  if (math.mathHash !== mathHash) {
    fail("identities", "definition.json mathHash disagrees with manifest");
  }
  const actualPackageHash = computeRoundCounterPackageHash(
    mathHash,
    stateTableBytes,
    poolBytes,
  );
  if (actualPackageHash !== packageHash) {
    fail(
      "identities",
      "packageHash disagrees with definition/state-table/pool",
    );
  }
  if (
    requiredCaps.length !== math.requiredEventCapabilities.length ||
    requiredCaps.some((cap, i) => cap !== math.requiredEventCapabilities[i]) ||
    !requiredCaps.includes("round-counter") ||
    !requiredCaps.includes("scoped-variables")
  ) {
    fail(
      "identities",
      "requiredEventCapabilities disagrees with canonical definition",
    );
  }
  if (wager !== math.wager || wager === 0n) {
    fail("identities", "manifest wager disagrees with canonical definition");
  }
  if (
    rcMeta.markerSymbolId !== math.roundCounter.markerSymbolId ||
    rcMeta.wildSymbolId !== math.roundCounter.wildSymbolId ||
    rcMeta.threshold !== math.roundCounter.threshold ||
    stateTable.threshold !== math.roundCounter.threshold ||
    stateTable.threshold !== 7 ||
    rcMeta.totalCombinations !== stateTable.totalCombinations ||
    rcMeta.maxCombinedAward !== stateTable.maxCombinedAward ||
    rcMeta.cap !== stateTable.cap ||
    rcMeta.period !== stateTable.period ||
    rcMeta.minDistinctSeedsPerGroup !== stateTable.minDistinctSeedsPerGroup ||
    rcMeta.reachableStates.length !== stateTable.reachableStates.length ||
    rcMeta.reachableStates.some((s, i) => s !== stateTable.reachableStates[i])
  ) {
    fail(
      "identities",
      "manifest roundCounter metadata disagrees with state-table",
    );
  }

  // 4) Exact state-table distribution & Markov stationary math verification.
  if (
    stateTable.totalCombinations <= 0n ||
    stateTable.cap === 0n ||
    stateTable.cap % wager !== 0n ||
    stateTable.cap < stateTable.maxCombinedAward ||
    stateTable.minDistinctSeedsPerGroup < 1 ||
    stateTable.states.length !== stateTable.threshold ||
    stateTable.period < 1 ||
    !stateTable.reachableStates.includes(0)
  ) {
    fail("distributionMath", "invalid round-counter state-table bounds or cap");
  }

  const reachableSet = new Set<number>(stateTable.reachableStates);
  if (reachableSet.size !== stateTable.reachableStates.length) {
    fail("distributionMath", "duplicate entries in reachableStates");
  }

  let piSum = ZERO_SHARE;
  let computedRtp = ZERO_SHARE;
  let computedHitRate = ZERO_SHARE;
  const groupLookup = new Map<string, RoundCounterGroupSpec>();

  for (let s = 0; s < stateTable.threshold; s += 1) {
    const st = stateTable.states[s]!;
    if (st.entry !== s) {
      fail("distributionMath", `state-table entry ${s} out of order`);
    }
    if (reachableSet.has(s)) {
      if (isZeroShare(st.stationaryWeight)) {
        fail(
          "distributionMath",
          `reachable state ${s} has zero stationary weight`,
        );
      }
    } else if (!isZeroShare(st.stationaryWeight)) {
      fail(
        "distributionMath",
        `unreachable state ${s} has nonzero stationary weight`,
      );
    }
    piSum = addShare(piSum, st.stationaryWeight);

    if (st.exitProbabilities.length !== stateTable.threshold) {
      fail("distributionMath", `state ${s} exitProbabilities length mismatch`);
    }
    let exitSum = ZERO_SHARE;
    for (const p of st.exitProbabilities) {
      exitSum = addShare(exitSum, p);
    }
    if (!shareEquals(exitSum, ONE_SHARE)) {
      fail(
        "distributionMath",
        `state ${s} exitProbabilities do not sum to 1/1`,
      );
    }

    const exitMassSums: Share[] = Array.from(
      { length: stateTable.threshold },
      () => ZERO_SHARE,
    );
    let groupMassTotal = ZERO_SHARE;
    let stateMean = ZERO_SHARE;
    let stateHit = ZERO_SHARE;
    let prevExit = -1;
    let prevPayout = -1n;

    for (const group of st.groups) {
      if (group.exit >= stateTable.threshold || group.count <= 0n) {
        fail("distributionMath", `invalid group in state ${s}`);
      }
      if (
        group.exit < prevExit ||
        (group.exit === prevExit && group.payout <= prevPayout)
      ) {
        fail(
          "distributionMath",
          `groups in state ${s} are unordered or duplicated`,
        );
      }
      prevExit = group.exit;
      prevPayout = group.payout;

      if (group.payout > stateTable.cap) {
        fail("distributionMath", `group payout exceeds cap in state ${s}`);
      }
      const expectedMass = makeShare(group.count, stateTable.totalCombinations);
      if (!shareEquals(group.mass, expectedMass)) {
        fail(
          "distributionMath",
          `group mass disagrees with count/totalCombinations`,
        );
      }
      if (group.retainedSeeds < stateTable.minDistinctSeedsPerGroup) {
        fail(
          "distributionMath",
          `incomplete distinct-seed coverage in state ${s} group (${group.exit}, ${group.payout})`,
        );
      }
      exitMassSums[group.exit] = addShare(
        exitMassSums[group.exit]!,
        group.mass,
      );
      groupMassTotal = addShare(groupMassTotal, group.mass);
      if (group.payout > 0n) {
        stateHit = addShare(stateHit, group.mass);
        stateMean = addShare(
          stateMean,
          mulShare(group.mass, wagerRatio(group.payout, wager)),
        );
      }
      groupLookup.set(`${s}:${group.exit}:${group.payout.toString()}`, group);
    }

    if (!shareEquals(groupMassTotal, ONE_SHARE)) {
      fail("distributionMath", `state ${s} group masses do not sum to 1/1`);
    }
    for (let e = 0; e < stateTable.threshold; e += 1) {
      if (!shareEquals(exitMassSums[e]!, st.exitProbabilities[e]!)) {
        fail(
          "distributionMath",
          `state ${s} exitProbability[${e}] disagrees with group mass sum`,
        );
      }
    }
    if (!shareEquals(stateMean, st.meanReturn)) {
      fail(
        "distributionMath",
        `state ${s} meanReturn disagrees with group masses`,
      );
    }
    if (!shareEquals(stateHit, st.hitRate)) {
      fail(
        "distributionMath",
        `state ${s} hitRate disagrees with group masses`,
      );
    }

    computedRtp = addShare(
      computedRtp,
      mulShare(st.stationaryWeight, st.meanReturn),
    );
    computedHitRate = addShare(
      computedHitRate,
      mulShare(st.stationaryWeight, st.hitRate),
    );
  }

  if (!shareEquals(piSum, ONE_SHARE)) {
    fail("distributionMath", "stationary weights do not sum to 1/1");
  }
  // Verify exact Markov balance pi^T * P = pi^T.
  for (let e = 0; e < stateTable.threshold; e += 1) {
    let incoming = ZERO_SHARE;
    for (let s = 0; s < stateTable.threshold; s += 1) {
      const st = stateTable.states[s]!;
      incoming = addShare(
        incoming,
        mulShare(st.stationaryWeight, st.exitProbabilities[e]!),
      );
    }
    if (!shareEquals(incoming, stateTable.states[e]!.stationaryWeight)) {
      fail(
        "distributionMath",
        `stationary balance pi^T * P = pi^T failed at state ${e}`,
      );
    }
  }
  if (
    !shareEquals(computedRtp, stateTable.stationaryRtp) ||
    !shareEquals(computedHitRate, stateTable.stationaryHitRate)
  ) {
    fail(
      "distributionMath",
      "state-table stationaryRtp or stationaryHitRate disagrees with state weights",
    );
  }

  // 5) Parse and verify pool.ndjson rows, distinct seeds per group, and exact weights.
  const pool: RoundCounterPoolRound[] = [];
  const seenOrdinals = new Set<number>();
  const seedsByGroup = new Map<string, Set<string>>();
  const weightByGroup = new Map<string, Share>();

  try {
    let idx = 0;
    forEachCanonicalNdjsonRecord(poolBytes, MAX_RECORD_V8, (obj) => {
      const row = parsePoolRow(obj, idx);
      idx += 1;
      if (seenOrdinals.has(row.ordinal)) {
        fail(
          "distributionMath",
          `duplicate ordinal ${row.ordinal} in pool.ndjson`,
        );
      }
      seenOrdinals.add(row.ordinal);
      const key = `${row.entry}:${row.exit}:${row.payout.toString()}`;
      const group = groupLookup.get(key);
      if (group === undefined) {
        fail(
          "distributionMath",
          `pool row references non-existent positive group ${key}`,
        );
      }
      const expectedWeight = divShare(
        group.mass,
        makeShare(BigInt(group.retainedSeeds), 1n),
      );
      if (
        !shareEquals(row.groupMass, group.mass) ||
        !shareEquals(row.weight, expectedWeight)
      ) {
        fail(
          "distributionMath",
          `pool row weight or groupMass disagrees with state-table`,
        );
      }
      let seedSet = seedsByGroup.get(key);
      if (seedSet === undefined) {
        seedSet = new Set<string>();
        seedsByGroup.set(key, seedSet);
      }
      const hex = seedHex(row.seed);
      if (seedSet.has(hex)) {
        fail("distributionMath", "duplicate seed within round-counter group");
      }
      seedSet.add(hex);
      const prevW = weightByGroup.get(key) ?? ZERO_SHARE;
      weightByGroup.set(key, addShare(prevW, row.weight));
      pool.push(row);
    });
  } catch (err) {
    if (err instanceof StageFailure) {
      throw err;
    }
    fail(
      "canonicalJson",
      err instanceof Error ? err.message : "invalid pool.ndjson",
    );
  }

  for (const [key, group] of groupLookup.entries()) {
    const actualSeeds = seedsByGroup.get(key)?.size ?? 0;
    if (
      actualSeeds !== group.retainedSeeds ||
      actualSeeds < stateTable.minDistinctSeedsPerGroup
    ) {
      fail(
        "distributionMath",
        `incomplete distinct-seed coverage for group ${key}`,
      );
    }
    const actualMass = weightByGroup.get(key);
    if (actualMass === undefined || !shareEquals(actualMass, group.mass)) {
      fail("distributionMath", `group seed weights do not sum to group mass`);
    }
  }

  // 6) Parse and verify events.ndjson against pool rows and v2 stateful ledger invariants.
  const rounds: JsonObject[] = [];
  let eventCount = 0;
  try {
    let idx = 0;
    forEachCanonicalNdjsonRecord(eventsBytes, MAX_RECORD_V8, (roundObj) => {
      if (idx >= pool.length) {
        fail("eventLedger", "events.ndjson has more records than pool.ndjson");
      }
      const row = pool[idx]!;
      eventCount += verifyRoundEventLedger(
        roundObj,
        row,
        mathHash,
        wager,
        stateTable.cap,
        stateTable.threshold,
        idx,
      );
      rounds.push(roundObj);
      idx += 1;
    });
  } catch (err) {
    if (err instanceof StageFailure) {
      throw err;
    }
    fail(
      "eventLedger",
      err instanceof Error ? err.message : "invalid events.ndjson",
    );
  }

  if (rounds.length !== pool.length) {
    fail("eventLedger", "missing round record in events.ndjson");
  }

  if (
    !shareEquals(odds.totalMass, ONE_SHARE) ||
    !shareEquals(odds.rtp, stateTable.stationaryRtp) ||
    !shareEquals(odds.hitRate, stateTable.stationaryHitRate) ||
    odds.roundCount !== pool.length ||
    odds.eventCount !== eventCount
  ) {
    fail(
      "distributionMath",
      "manifest odds disagree with verified state-conditioned pool",
    );
  }

  const pass = (message: string): VerificationStageResult => ({
    status: "pass",
    message,
  });
  const checks: VerificationChecks = {
    container: pass("USTAR framing and v10 entry order verified"),
    digests: pass("SHA-256 digests and byte lengths verified"),
    canonicalJson: pass("Canonical JSON and v8 record bounds verified"),
    identities: pass("mathHash, packageHash, and capability bindings verified"),
    distributionMath: pass(
      "Exact stationary distribution, unit row sums, and group coverage verified",
    ),
    supplements: pass("No optional supplements in v10 archive"),
    eventLedger: pass(
      `Verified ${rounds.length} stateful v2 rounds (${eventCount} events) against pool rows`,
    ),
  };

  return {
    archive: {
      kind: "round-counter-package",
      version: ROUND_COUNTER_ARCHIVE_VERSION,
      packageKind: kind,
      origin,
      math,
      mathHash,
      packageHash,
      requiredEventCapabilities: requiredCaps,
      odds,
      wager,
      roundCounter: rcMeta,
      stateTable,
      pool,
      rounds,
      files,
    },
    checks,
  };
}
