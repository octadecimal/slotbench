/**
 * Full offline verifier for `v2`–`v9` (`verified` | `development`) run packages,
 * matching `libs/emotiona/export/src/{run,run/capabilities,wire}.rs` and
 * `libs/emotiona/contract/src/{feasibility,generation,round}.rs`.
 */

import {
  MAX_RECORD,
  MAX_RECORD_V8,
  encodeCanonicalJsonLine,
  forEachCanonicalNdjsonRecord,
  parseCanonicalJsonObject,
  type JsonArray,
  type JsonObject,
  type JsonValue,
} from "./canonical-json.js";
import {
  CORE_ARCHIVE_VERSION,
  FAMILY_DECLARATION_ORDER,
  FEATURE_ARCHIVE_VERSION,
  PER_BUCKET_ARCHIVE_VERSION,
  VISUAL_KIT_ARCHIVE_VERSION,
  computeCheckpointSha256,
  computeDistributionHash,
  computePlanHash,
  computeRunHash,
  expectedArchiveVersion,
  parseCanonicalRunMath,
  parseMaximumReturnPolicy,
  parseWagerMode,
  wagerModesEqual,
} from "./identities.js";
import {
  asBoolean,
  asJsonArray,
  asJsonObject,
  asString,
  asU16,
  asU32,
  asU8,
  assertExactKeys,
  bytesArraysEqual,
  deriveSeedForOrdinal,
  isValidArchiveId,
  isValidResolutionId,
  isValidSha256Hex,
  parseAmountU64,
  parseRoundAwardU128,
  parseSeed32,
  parseSeedPrefix24,
} from "./parse-helpers.js";
import {
  ONE_SHARE,
  ZERO_SHARE,
  addShare,
  bitLength,
  divShare,
  isZeroShare,
  makeShare,
  mulShare,
  parseShare,
  shareEquals,
  wagerRatio,
  type Share,
} from "./rational.js";
import type {
  ArchiveFileEntry,
  Checkpoint,
  CoverageScope,
  DiversityFamily,
  DiversityFit,
  DiversityFits,
  DiversityMinima,
  EventCapability,
  ExactTarget,
  FrozenAllocation,
  FrozenRange,
  GenerationSettings,
  MarkerCollect,
  MaximumReturnStats,
  ParsedMathSummary,
  PatternPins,
  RangeTarget,
  RetentionPolicy,
  RunOdds,
  RunOrigin,
  RunPackageKind,
  RunPoolRound,
  RunSupplements,
  SeedRange,
  SeedShortfall,
  VerificationChecks,
  VerificationStageName,
  VerificationStageResult,
  VerifiedRunArchive,
} from "./types.js";
import { UstarReader, type UstarEntry } from "./ustar.js";
import { StageFailure } from "./verify-v1.js";
import {
  MAX_ASSET_BYTES,
  MAX_VISUAL_KIT_MANIFEST_BYTES,
} from "./visual-kit-bounds.js";
import {
  checkAssetEvidence,
  verifyVisualKit,
  type VerifiedVisualKit,
} from "./visual-kit.js";

export const RUN_MANIFEST_LIMIT = 256 * 1024;
const DEFINITION_V8_LIMIT = 1024 * 1024 + 1;
const TARGETS_LIMIT = 1024 * 1024;
const POOL_LIMIT = 16 * 1024 * 1024;
const EVENTS_LIMIT = 128 * 1024 * 1024;
const MATH_REPORT_LIMIT = 1024 * 1024;
const REPLAY_EVIDENCE_LIMIT = 1024;

const MAX_SEED_BUDGET = 500_000;
const MAX_RETAINED_SEEDS = 10_000;
const MAX_SEARCH_SEEDS = 10_000;
const FULL_PIN_SHARE = 10_000;
const FIT_UNITS = 1_000_000;
const MAX_EXPERIENCE_MINIMA = 16;

const VALID_CAPABILITIES = new Set<EventCapability>([
  "feature-transitions",
  "scoped-variables",
  "topology-win-rules",
  "grid-transformations",
  "locked-coins",
  "alternate-wager",
  "scaled-collect",
]);

const VALID_FAMILIES = new Set<DiversityFamily>(FAMILY_DECLARATION_ORDER);
const VALID_SCOPES = new Set<CoverageScope>([
  "exact",
  "remainder",
  "whole-range",
]);
const VALID_DISPOSITIONS = new Set<string>([
  "accepted",
  "duplicate",
  "stable-tie",
  "lower-award",
  "exclusive",
  "overlap",
  "other-rule",
]);

function bigintSqrt(n: bigint): bigint {
  if (n < 0n) {
    throw new RangeError("sqrt of negative bigint");
  }
  if (n < 2n) {
    return n;
  }
  let x = 1n << BigInt((bitLength(n) + 1) >> 1);
  for (;;) {
    const next = (x + n / x) >> 1n;
    if (next >= x) {
      return x;
    }
    x = next;
  }
}

function sqrtWeight(probability: Share): bigint {
  const scaled = (probability.numerator << 128n) / probability.denominator;
  const root = bigintSqrt(scaled);
  return root > 1n ? root : 1n;
}

function requiredSeeds(minima: DiversityMinima): number {
  return Math.max(
    minima.distinctSeeds,
    minima.grids,
    minima.patterns,
    minima.experiences,
  );
}

interface SeatPriority {
  readonly weight: bigint;
  divisor: bigint;
  readonly index: number;
}

function seatHigher(a: SeatPriority, b: SeatPriority): boolean {
  const lhs = a.weight * b.divisor;
  const rhs = b.weight * a.divisor;
  if (lhs !== rhs) {
    return lhs > rhs;
  }
  return a.index < b.index;
}

function siftUp(heap: SeatPriority[], index: number): void {
  let idx = index;
  while (idx > 0) {
    const parent = (idx - 1) >> 1;
    if (seatHigher(heap[idx]!, heap[parent]!)) {
      const tmp = heap[idx]!;
      heap[idx] = heap[parent]!;
      heap[parent] = tmp;
      idx = parent;
    } else {
      break;
    }
  }
}

function siftDown(heap: SeatPriority[], index: number): void {
  let idx = index;
  const len = heap.length;
  for (;;) {
    const left = idx * 2 + 1;
    const right = left + 1;
    let best = idx;
    if (left < len && seatHigher(heap[left]!, heap[best]!)) {
      best = left;
    }
    if (right < len && seatHigher(heap[right]!, heap[best]!)) {
      best = right;
    }
    if (best === idx) {
      break;
    }
    const tmp = heap[idx]!;
    heap[idx] = heap[best]!;
    heap[best] = tmp;
    idx = best;
  }
}

function apportionSainteLague(
  weights: readonly bigint[],
  seats: number,
): number[] {
  const allocated = new Array<number>(weights.length).fill(0);
  if (seats === 0 || weights.length === 0) {
    return allocated;
  }
  const heap: SeatPriority[] = [];
  for (let index = 0; index < weights.length; index += 1) {
    const weight = weights[index]!;
    if (weight === 0n) {
      continue;
    }
    heap.push({ weight, divisor: 1n, index });
    siftUp(heap, heap.length - 1);
  }
  for (let s = 0; s < seats; s += 1) {
    const best = heap[0];
    if (best === undefined) {
      break;
    }
    const nextCount = allocated[best.index]! + 1;
    allocated[best.index] = nextCount;
    best.divisor = 2n * BigInt(nextCount) + 1n;
    siftDown(heap, 0);
  }
  return allocated;
}

function topUpFloors(
  floors: number[],
  totalFloors: number,
  maxRetained: number,
  weights: readonly bigint[],
  indices: readonly number[],
  required: number,
): number {
  if (indices.length === 0 || required === 0) {
    return totalFloors;
  }
  let current = 0;
  for (const idx of indices) {
    current += floors[idx]!;
  }
  if (required <= current) {
    return totalFloors;
  }
  const deficit = required - current;
  const nextTotal = totalFloors + deficit;
  if (nextTotal > maxRetained) {
    throw new Error("retention limit exceeded");
  }
  const subsetWeights = indices.map((idx) => weights[idx]!);
  const added = apportionSainteLague(subsetWeights, deficit);
  for (let i = 0; i < indices.length; i += 1) {
    floors[indices[i]!] = floors[indices[i]!]! + added[i]!;
  }
  return nextTotal;
}

export function computePerBucketRetentionCaps(
  allocation: FrozenAllocation,
  maxRetained: number,
): Map<bigint, number> {
  const positive = allocation.exacts.filter(
    (exact) => !isZeroShare(exact.probability),
  );
  if (positive.length === 0 || maxRetained < positive.length) {
    throw new Error("retention limit exceeded");
  }
  const weights = positive.map((exact) => sqrtWeight(exact.probability));
  const rawFloors: number[] = [];
  let totalFloors = 0;
  for (const exact of positive) {
    const floor = Math.max(requiredSeeds(exact.minima), 1);
    totalFloors += floor;
    if (totalFloors > maxRetained) {
      throw new Error("retention limit exceeded");
    }
    rawFloors.push(floor);
  }
  for (const range of allocation.ranges) {
    const allocatedSet = new Set<bigint>(range.allocatedKeys);
    const remIndices: number[] = [];
    const wholeIndices: number[] = [];
    for (let bucketIdx = 0; bucketIdx < positive.length; bucketIdx += 1) {
      const payout = positive[bucketIdx]!.payout;
      if (allocatedSet.has(payout)) {
        remIndices.push(bucketIdx);
      }
      if (range.target.lower <= payout && payout <= range.target.upper) {
        wholeIndices.push(bucketIdx);
      }
    }
    totalFloors = topUpFloors(
      rawFloors,
      totalFloors,
      maxRetained,
      weights,
      remIndices,
      requiredSeeds(range.target.minima),
    );
    totalFloors = topUpFloors(
      rawFloors,
      totalFloors,
      maxRetained,
      weights,
      wholeIndices,
      requiredSeeds(range.target.rangeMinima),
    );
  }
  const caps = rawFloors.slice();
  const remaining = Math.max(0, maxRetained - totalFloors);
  if (remaining > 0) {
    const surplus = apportionSainteLague(weights, remaining);
    for (let i = 0; i < caps.length; i += 1) {
      caps[i] = caps[i]! + surplus[i]!;
    }
  }
  const result = new Map<bigint, number>();
  for (let i = 0; i < positive.length; i += 1) {
    result.set(positive[i]!.payout, caps[i]!);
  }
  return result;
}

interface ListedFile {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
}

/** Files after the four core entries, in their one allowed order. */
interface OptionalFiles {
  readonly mathReport: ListedFile | undefined;
  readonly replayEvidence: ListedFile | undefined;
  readonly visualKit: ListedFile | undefined;
  readonly assets: readonly ListedFile[];
}

interface ParsedRunManifest {
  readonly version: number;
  readonly kind: RunPackageKind;
  readonly origin: RunOrigin;
  readonly mathHash: string;
  readonly planHash: string;
  readonly runHash: string;
  readonly distributionHash: string | undefined;
  readonly files: readonly ListedFile[];
  readonly optionalFiles: OptionalFiles;
  readonly supplements: RunSupplements;
  readonly odds: RunOdds;
  readonly seedShortfalls: readonly SeedShortfall[];
  readonly maximumReturn: MaximumReturnStats | undefined;
  readonly requiredEventCapabilities: readonly EventCapability[] | undefined;
  readonly wager: bigint | undefined;
}

function parseMaximumReturnStats(
  raw: JsonValue | undefined,
  label: string,
): MaximumReturnStats {
  const obj = asJsonObject(raw, label);
  assertExactKeys(
    obj,
    [
      "policy",
      "atOrAboveLimit",
      "overLimit",
      "clipped",
      "excluded",
      "rawMaximum",
      "creditedMaximum",
    ],
    [],
    label,
  );
  const policy = parseMaximumReturnPolicy(obj["policy"]);
  const rawMax =
    obj["rawMaximum"] === null
      ? null
      : parseRoundAwardU128(obj["rawMaximum"], `${label}.rawMaximum`);
  const creditedMax =
    obj["creditedMaximum"] === null
      ? null
      : parseRoundAwardU128(obj["creditedMaximum"], `${label}.creditedMaximum`);
  return {
    policy,
    atOrAboveLimit: asU32(obj["atOrAboveLimit"], `${label}.atOrAboveLimit`),
    overLimit: asU32(obj["overLimit"], `${label}.overLimit`),
    clipped: asU32(obj["clipped"], `${label}.clipped`),
    excluded: asU32(obj["excluded"], `${label}.excluded`),
    rawMaximum: rawMax,
    creditedMaximum: creditedMax,
  };
}

function maximumReturnStatsEqual(
  a: MaximumReturnStats | undefined,
  b: MaximumReturnStats | undefined,
): boolean {
  if (a === undefined && b === undefined) {
    return true;
  }
  if (a === undefined || b === undefined) {
    return false;
  }
  return (
    a.policy.version === b.policy.version &&
    a.policy.kind === b.policy.kind &&
    a.atOrAboveLimit === b.atOrAboveLimit &&
    a.overLimit === b.overLimit &&
    a.clipped === b.clipped &&
    a.excluded === b.excluded &&
    a.rawMaximum === b.rawMaximum &&
    a.creditedMaximum === b.creditedMaximum
  );
}

function parseRunManifest(obj: JsonObject): ParsedRunManifest {
  assertExactKeys(
    obj,
    [
      "version",
      "kind",
      "origin",
      "mathHash",
      "planHash",
      "runHash",
      "files",
      "odds",
      "seedShortfalls",
    ],
    ["distributionHash", "maximumReturn", "requiredEventCapabilities", "wager"],
    "run manifest",
  );

  const version = asU32(obj["version"], "manifest.version");
  if (version < CORE_ARCHIVE_VERSION || version > VISUAL_KIT_ARCHIVE_VERSION) {
    throw new Error("unsupported run archive version");
  }
  const rawKind = asString(obj["kind"], "manifest.kind");
  if (rawKind !== "verified" && rawKind !== "development") {
    throw new Error("invalid run package kind");
  }

  const originObj = asJsonObject(obj["origin"], "manifest.origin");
  assertExactKeys(
    originObj,
    ["runId", "revisionId", "inputDigest", "resultDigest"],
    [],
    "manifest.origin",
  );
  const runId = asString(originObj["runId"], "origin.runId");
  const revisionIdRaw = originObj["revisionId"];
  const revisionId =
    revisionIdRaw === null
      ? null
      : asString(revisionIdRaw, "origin.revisionId");
  const inputDigest = asString(originObj["inputDigest"], "origin.inputDigest");
  const resultDigest = asString(
    originObj["resultDigest"],
    "origin.resultDigest",
  );
  if (
    !isValidArchiveId(runId) ||
    (revisionId !== null && !isValidArchiveId(revisionId)) ||
    !isValidSha256Hex(inputDigest) ||
    !isValidSha256Hex(resultDigest)
  ) {
    throw new Error("invalid run provenance");
  }

  const mathHash = asString(obj["mathHash"], "manifest.mathHash");
  const planHash = asString(obj["planHash"], "manifest.planHash");
  const runHash = asString(obj["runHash"], "manifest.runHash");
  if (
    !isValidSha256Hex(mathHash) ||
    !isValidSha256Hex(planHash) ||
    !isValidSha256Hex(runHash)
  ) {
    throw new Error("invalid manifest identity digest");
  }

  let distributionHash: string | undefined;
  if (Object.hasOwn(obj, "distributionHash")) {
    distributionHash = asString(
      obj["distributionHash"],
      "manifest.distributionHash",
    );
    if (!isValidSha256Hex(distributionHash)) {
      throw new Error("invalid manifest distributionHash");
    }
  }

  const filesArr = asJsonArray(obj["files"], "manifest.files");
  if (filesArr.length < 4) {
    throw new Error("missing core file evidence");
  }
  const files: ListedFile[] = filesArr.map((raw, idx) => {
    const fObj = asJsonObject(raw, `manifest.files[${idx}]`);
    assertExactKeys(
      fObj,
      ["path", "bytes", "sha256"],
      [],
      `manifest.files[${idx}]`,
    );
    const path = asString(fObj["path"], `files[${idx}].path`);
    const bytesBig = parseAmountU64(fObj["bytes"], `files[${idx}].bytes`);
    const sha256 = asString(fObj["sha256"], `files[${idx}].sha256`);
    if (bytesBig <= 0n || !isValidSha256Hex(sha256)) {
      throw new Error("invalid file evidence");
    }
    return { path, bytes: Number(bytesBig), sha256 };
  });

  const expectedCorePaths = [
    "definition.json",
    "targets.json",
    "pool.ndjson",
    "events.ndjson",
  ] as const;
  for (let i = 0; i < 4; i += 1) {
    if (files[i]!.path !== expectedCorePaths[i]) {
      throw new Error("invalid file evidence");
    }
  }
  let cursor = 4;
  const takeListed = (path: string): ListedFile | undefined => {
    const next = files[cursor];
    if (next?.path !== path) {
      return undefined;
    }
    cursor += 1;
    return next;
  };
  const mathReport = takeListed("math-report.json");
  const replayEvidence = takeListed("replay-evidence.json");
  const visualKit = takeListed("visual-kit.json");
  // Only a visual kit may be followed by more files, all of them its assets.
  const assets = files.slice(cursor);
  if (visualKit === undefined && assets.length > 0) {
    throw new Error("invalid optional file evidence");
  }
  if ((visualKit !== undefined) !== (version === VISUAL_KIT_ARCHIVE_VERSION)) {
    throw new Error(
      "archive version disagrees with optional files: a visual kit requires version 9",
    );
  }
  checkAssetEvidence(assets);
  const supplements: RunSupplements = {
    mathReport: mathReport !== undefined,
    replayEvidence: replayEvidence !== undefined,
    visualKit: visualKit !== undefined,
  };

  const oddsObj = asJsonObject(obj["odds"], "manifest.odds");
  assertExactKeys(
    oddsObj,
    ["totalMass", "hitRate", "rtp", "roundCount", "eventCount"],
    [],
    "manifest.odds",
  );
  const odds: RunOdds = {
    totalMass: parseShare(oddsObj["totalMass"]),
    hitRate: parseShare(oddsObj["hitRate"]),
    rtp: parseShare(oddsObj["rtp"]),
    roundCount: asU32(oddsObj["roundCount"], "odds.roundCount"),
    eventCount: asU32(oddsObj["eventCount"], "odds.eventCount"),
  };

  const shortfallsArr = asJsonArray(
    obj["seedShortfalls"],
    "manifest.seedShortfalls",
  );
  const seedShortfalls: SeedShortfall[] = shortfallsArr.map((raw, idx) => {
    const sf = asJsonObject(raw, `seedShortfalls[${idx}]`);
    assertExactKeys(
      sf,
      ["scope", "lower", "upper", "required", "actual"],
      [],
      `seedShortfalls[${idx}]`,
    );
    const scope = asString(sf["scope"], `seedShortfalls[${idx}].scope`);
    if (!VALID_SCOPES.has(scope as CoverageScope)) {
      throw new Error("invalid seedShortfall scope");
    }
    return {
      scope: scope as CoverageScope,
      lower: parseAmountU64(sf["lower"], `seedShortfalls[${idx}].lower`),
      upper: parseAmountU64(sf["upper"], `seedShortfalls[${idx}].upper`),
      required: parseAmountU64(
        sf["required"],
        `seedShortfalls[${idx}].required`,
      ),
      actual: parseAmountU64(sf["actual"], `seedShortfalls[${idx}].actual`),
    };
  });

  let maximumReturn: MaximumReturnStats | undefined;
  if (Object.hasOwn(obj, "maximumReturn")) {
    maximumReturn = parseMaximumReturnStats(
      obj["maximumReturn"],
      "manifest.maximumReturn",
    );
  }

  let requiredEventCapabilities: EventCapability[] | undefined;
  if (Object.hasOwn(obj, "requiredEventCapabilities")) {
    const capArr = asJsonArray(
      obj["requiredEventCapabilities"],
      "manifest.requiredEventCapabilities",
    );
    requiredEventCapabilities = capArr.map((raw, idx) => {
      const cap = asString(raw, `requiredEventCapabilities[${idx}]`);
      if (!VALID_CAPABILITIES.has(cap as EventCapability)) {
        throw new Error(`unknown event capability: ${cap}`);
      }
      return cap as EventCapability;
    });
  }

  let wager: bigint | undefined;
  if (Object.hasOwn(obj, "wager")) {
    wager = parseAmountU64(obj["wager"], "manifest.wager");
  }

  return {
    version,
    kind: rawKind,
    origin: { runId, revisionId, inputDigest, resultDigest },
    mathHash,
    planHash,
    runHash,
    distributionHash,
    files,
    optionalFiles: { mathReport, replayEvidence, visualKit, assets },
    supplements,
    odds,
    seedShortfalls,
    maximumReturn,
    requiredEventCapabilities,
    wager,
  };
}

function parseDiversityMinima(
  raw: JsonValue | undefined,
  label: string,
): DiversityMinima {
  const obj = asJsonObject(raw, label);
  assertExactKeys(
    obj,
    ["distinctSeeds", "grids", "patterns", "experiences"],
    [],
    label,
  );
  return {
    distinctSeeds: asU32(obj["distinctSeeds"], `${label}.distinctSeeds`),
    grids: asU32(obj["grids"], `${label}.grids`),
    patterns: asU32(obj["patterns"], `${label}.patterns`),
    experiences: asU32(obj["experiences"], `${label}.experiences`),
  };
}

function parseFrozenAllocation(raw: JsonValue | undefined): FrozenAllocation {
  const obj = asJsonObject(raw, "targets.allocation");
  assertExactKeys(
    obj,
    ["version", "identity", "exacts", "ranges", "hitRate", "rtp"],
    [],
    "targets.allocation",
  );
  const version = asU32(obj["version"], "allocation.version");
  const idObj = asJsonObject(obj["identity"], "allocation.identity");
  assertExactKeys(
    idObj,
    ["mathHash", "roundVersion", "evaluatorVersion", "streamVersion", "cap"],
    [],
    "allocation.identity",
  );
  const identity = {
    mathHash: asString(idObj["mathHash"], "identity.mathHash"),
    roundVersion: asU32(idObj["roundVersion"], "identity.roundVersion"),
    evaluatorVersion: asU32(
      idObj["evaluatorVersion"],
      "identity.evaluatorVersion",
    ),
    streamVersion: asU32(idObj["streamVersion"], "identity.streamVersion"),
    cap: parseAmountU64(idObj["cap"], "identity.cap"),
  };

  const exactsArr = asJsonArray(obj["exacts"], "allocation.exacts");
  if (exactsArr.length > 1024) {
    throw new Error("invalid allocation bounds");
  }
  const exacts: ExactTarget[] = exactsArr.map((item, idx) => {
    const eObj = asJsonObject(item, `allocation.exacts[${idx}]`);
    assertExactKeys(
      eObj,
      ["payout", "probability", "minima"],
      [],
      `allocation.exacts[${idx}]`,
    );
    return {
      payout: parseAmountU64(eObj["payout"], `exacts[${idx}].payout`),
      probability: parseShare(eObj["probability"]),
      minima: parseDiversityMinima(eObj["minima"], `exacts[${idx}].minima`),
    };
  });
  for (let i = 1; i < exacts.length; i += 1) {
    if (exacts[i - 1]!.payout >= exacts[i]!.payout) {
      throw new Error("invalid allocation bounds");
    }
  }

  const rangesArr = asJsonArray(obj["ranges"], "allocation.ranges");
  if (rangesArr.length > 256) {
    throw new Error("invalid allocation bounds");
  }
  const ranges: FrozenRange[] = rangesArr.map((item, idx) => {
    const rObj = asJsonObject(item, `allocation.ranges[${idx}]`);
    assertExactKeys(
      rObj,
      ["target", "allocatedKeys"],
      [],
      `allocation.ranges[${idx}]`,
    );
    const tObj = asJsonObject(rObj["target"], `ranges[${idx}].target`);
    assertExactKeys(
      tObj,
      ["lower", "upper", "probability", "mean", "minima", "rangeMinima"],
      [],
      `ranges[${idx}].target`,
    );
    const target: RangeTarget = {
      lower: parseAmountU64(tObj["lower"], `ranges[${idx}].lower`),
      upper: parseAmountU64(tObj["upper"], `ranges[${idx}].upper`),
      probability: parseShare(tObj["probability"]),
      mean: tObj["mean"] === null ? null : parseShare(tObj["mean"]),
      minima: parseDiversityMinima(tObj["minima"], `ranges[${idx}].minima`),
      rangeMinima: parseDiversityMinima(
        tObj["rangeMinima"],
        `ranges[${idx}].rangeMinima`,
      ),
    };
    if (target.lower > target.upper) {
      throw new Error("invalid allocation bounds");
    }
    const keysArr = asJsonArray(
      rObj["allocatedKeys"],
      `ranges[${idx}].allocatedKeys`,
    );
    if (keysArr.length > 1024) {
      throw new Error("invalid allocation bounds");
    }
    const allocatedKeys = keysArr.map((k, ki) =>
      parseAmountU64(k, `ranges[${idx}].allocatedKeys[${ki}]`),
    );
    for (let i = 1; i < allocatedKeys.length; i += 1) {
      if (allocatedKeys[i - 1]! >= allocatedKeys[i]!) {
        throw new Error("invalid allocation bounds");
      }
    }
    return { target, allocatedKeys };
  });

  return {
    version,
    identity,
    exacts,
    ranges,
    hitRate: parseShare(obj["hitRate"]),
    rtp: parseShare(obj["rtp"]),
  };
}

function parseGenerationSettings(
  raw: JsonValue | undefined,
): GenerationSettings {
  const obj = asJsonObject(raw, "targets.settings");
  assertExactKeys(
    obj,
    [
      "seedPrefix",
      "seedBudget",
      "evidenceSeeds",
      "enumerationLimit",
      "maxRetained",
    ],
    ["retentionPolicy"],
    "targets.settings",
  );
  const seedPrefix = parseSeedPrefix24(
    obj["seedPrefix"],
    "settings.seedPrefix",
  );
  const seedBudget = asU32(obj["seedBudget"], "settings.seedBudget");
  const evidenceSeeds = asU32(obj["evidenceSeeds"], "settings.evidenceSeeds");
  const enumerationLimit = asU32(
    obj["enumerationLimit"],
    "settings.enumerationLimit",
  );
  const maxRetained = asU32(obj["maxRetained"], "settings.maxRetained");
  let retentionPolicy: RetentionPolicy = "global-limit";
  if (Object.hasOwn(obj, "retentionPolicy")) {
    const rawPolicy = asString(
      obj["retentionPolicy"],
      "settings.retentionPolicy",
    );
    if (rawPolicy !== "per-bucket") {
      // Rust skips serializing retentionPolicy when it is "global-limit".
      throw new Error("noncanonical retentionPolicy in settings");
    }
    retentionPolicy = "per-bucket";
  }
  if (
    seedBudget === 0 ||
    seedBudget > MAX_SEED_BUDGET ||
    evidenceSeeds > seedBudget ||
    evidenceSeeds > MAX_SEARCH_SEEDS ||
    maxRetained > seedBudget ||
    maxRetained > MAX_RETAINED_SEEDS
  ) {
    throw new Error("invalid generation settings bounds");
  }
  return {
    seedPrefix,
    seedBudget,
    evidenceSeeds,
    enumerationLimit,
    maxRetained,
    retentionPolicy,
  };
}

function parseCheckpoint(raw: JsonValue | undefined): Checkpoint {
  const obj = asJsonObject(raw, "targets.checkpoint");
  assertExactKeys(
    obj,
    ["runHash", "ranges", "retainedOrdinals"],
    ["unclassifiedAttempts", "unscannedProbeFailures", "maximumReturn"],
    "targets.checkpoint",
  );
  const runHash = asString(obj["runHash"], "checkpoint.runHash");
  const rangesArr = asJsonArray(obj["ranges"], "checkpoint.ranges");
  const ranges: SeedRange[] = rangesArr.map((item, idx) => {
    const r = asJsonObject(item, `checkpoint.ranges[${idx}]`);
    assertExactKeys(r, ["start", "end"], [], `checkpoint.ranges[${idx}]`);
    const start = asU32(r["start"], `checkpoint.ranges[${idx}].start`);
    const end = asU32(r["end"], `checkpoint.ranges[${idx}].end`);
    if (start >= end) {
      throw new Error("invalid checkpoint range");
    }
    return { start, end };
  });
  for (let i = 1; i < ranges.length; i += 1) {
    if (ranges[i - 1]!.end >= ranges[i]!.start) {
      throw new Error("overlapping or noncanonical checkpoint ranges");
    }
  }
  const retainedArr = asJsonArray(
    obj["retainedOrdinals"],
    "checkpoint.retainedOrdinals",
  );
  const retainedOrdinals = retainedArr.map((o, idx) =>
    asU32(o, `checkpoint.retainedOrdinals[${idx}]`),
  );
  for (let i = 1; i < retainedOrdinals.length; i += 1) {
    if (retainedOrdinals[i - 1]! >= retainedOrdinals[i]!) {
      throw new Error("noncanonical checkpoint retainedOrdinals");
    }
  }
  let unclassifiedAttempts = 0;
  if (Object.hasOwn(obj, "unclassifiedAttempts")) {
    unclassifiedAttempts = asU32(
      obj["unclassifiedAttempts"],
      "checkpoint.unclassifiedAttempts",
    );
    if (unclassifiedAttempts === 0) {
      throw new Error("noncanonical checkpoint unclassifiedAttempts");
    }
  }
  let unscannedProbeFailures = 0;
  if (Object.hasOwn(obj, "unscannedProbeFailures")) {
    unscannedProbeFailures = asU32(
      obj["unscannedProbeFailures"],
      "checkpoint.unscannedProbeFailures",
    );
    if (unscannedProbeFailures === 0) {
      throw new Error("noncanonical checkpoint unscannedProbeFailures");
    }
  }
  let maximumReturn: MaximumReturnStats | undefined;
  if (Object.hasOwn(obj, "maximumReturn")) {
    maximumReturn = parseMaximumReturnStats(
      obj["maximumReturn"],
      "checkpoint.maximumReturn",
    );
  }
  return {
    runHash,
    ranges,
    retainedOrdinals,
    unclassifiedAttempts,
    unscannedProbeFailures,
    maximumReturn,
  };
}

function parsePatternPins(raw: JsonValue | undefined): PatternPins {
  const outerObj = asJsonObject(raw, "targets.patternPins");
  const outerEntries = Object.entries(outerObj);
  if (outerEntries.length === 0) {
    throw new Error("pattern pins must be nonempty");
  }
  const map = new Map<bigint, Map<string, number>>();
  for (const [amountKey, innerVal] of outerEntries) {
    const amount = parseAmountU64(amountKey, "patternPins.amount");
    const innerObj = asJsonObject(innerVal, `patternPins[${amountKey}]`);
    const innerMap = new Map<string, number>();
    for (const [patternKey, ptsVal] of Object.entries(innerObj)) {
      const pts = asU16(ptsVal, `patternPins[${amountKey}][${patternKey}]`);
      if (pts === 0 || pts > FULL_PIN_SHARE) {
        throw new Error("invalid pattern pin share");
      }
      innerMap.set(patternKey, pts);
    }
    if (innerMap.size === 0) {
      throw new Error("pattern pins must be nonempty");
    }
    map.set(amount, innerMap);
  }
  return map;
}

function parseDiversityFits(raw: JsonValue | undefined): DiversityFits {
  const outerObj = asJsonObject(raw, "targets.diversityFits");
  const outerEntries = Object.entries(outerObj);
  if (outerEntries.length === 0) {
    throw new Error("diversity fits must be nonempty");
  }
  const map = new Map<bigint, DiversityFit>();
  for (const [amountKey, fitVal] of outerEntries) {
    const amount = parseAmountU64(amountKey, "diversityFits.amount");
    const fitObj = asJsonObject(fitVal, `diversityFits[${amountKey}]`);
    assertExactKeys(
      fitObj,
      ["preferences", "units"],
      [],
      `diversityFits[${amountKey}]`,
    );
    const prefsObj = asJsonObject(
      fitObj["preferences"],
      `diversityFits[${amountKey}].preferences`,
    );
    assertExactKeys(
      prefsObj,
      ["priorities", "experienceMinima"],
      [],
      `diversityFits[${amountKey}].preferences`,
    );
    const prioObj = asJsonObject(
      prefsObj["priorities"],
      `diversityFits[${amountKey}].priorities`,
    );
    const priorities = new Map<DiversityFamily, number>();
    for (const [famKey, prioVal] of Object.entries(prioObj)) {
      if (!VALID_FAMILIES.has(famKey as DiversityFamily)) {
        throw new Error(`unknown diversity family: ${famKey}`);
      }
      const p = asU8(prioVal, `priorities[${famKey}]`);
      if (p < 1 || p > 5) {
        throw new Error("invalid diversity priority");
      }
      priorities.set(famKey as DiversityFamily, p);
    }
    if (priorities.size === 0) {
      throw new Error("diversity fit priorities must be nonempty");
    }

    const expObj = asJsonObject(
      prefsObj["experienceMinima"],
      `diversityFits[${amountKey}].experienceMinima`,
    );
    const experienceMinima = new Map<string, number>();
    for (const [expId, minVal] of Object.entries(expObj)) {
      const m = asU16(minVal, `experienceMinima[${expId}]`);
      if (m === 0 || m > FULL_PIN_SHARE) {
        throw new Error("invalid experience minimum");
      }
      experienceMinima.set(expId, m);
    }
    if (experienceMinima.size > MAX_EXPERIENCE_MINIMA) {
      throw new Error("too many experience minima");
    }

    const unitsObj = asJsonObject(
      fitObj["units"],
      `diversityFits[${amountKey}].units`,
    );
    const units = new Map<number, number>();
    for (const [ordKey, unitVal] of Object.entries(unitsObj)) {
      if (!/^(?:0|[1-9][0-9]*)$/.test(ordKey)) {
        throw new Error("invalid fit unit ordinal");
      }
      const ordinal = Number(ordKey);
      if (!Number.isInteger(ordinal) || ordinal > 0xffff_ffff) {
        throw new Error("invalid fit unit ordinal");
      }
      const u = asU32(unitVal, `units[${ordKey}]`);
      if (u === 0) {
        throw new Error("every unpinned seed must keep positive mass");
      }
      units.set(ordinal, u);
    }

    map.set(amount, {
      preferences: { priorities, experienceMinima },
      units,
    });
  }
  return map;
}

function shareToCanonicalJson(share: Share): JsonObject {
  return {
    denominator: share.denominator.toString(),
    numerator: share.numerator.toString(),
  };
}

function oddsToCanonicalJson(odds: RunOdds): JsonObject {
  return {
    eventCount: odds.eventCount,
    hitRate: shareToCanonicalJson(odds.hitRate),
    roundCount: odds.roundCount,
    rtp: shareToCanonicalJson(odds.rtp),
    totalMass: shareToCanonicalJson(odds.totalMass),
  };
}

function expectedMathReportBytes(
  odds: RunOdds,
  payoutWeights: ReadonlyMap<bigint, Share>,
): Uint8Array {
  const sortedEntries = [...payoutWeights.entries()].sort((a, b) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
  );
  const payoutWeightsJson: JsonArray = sortedEntries.map(([amount, weight]) => [
    amount.toString(),
    shareToCanonicalJson(weight),
  ]);
  return encodeCanonicalJsonLine({
    odds: oddsToCanonicalJson(odds),
    payoutWeights: payoutWeightsJson,
  });
}

function expectedReplayEvidenceBytes(
  odds: RunOdds,
  checkpointSha256: string,
  eventsSha256: string,
): Uint8Array {
  return encodeCanonicalJsonLine({
    checkpointSha256,
    eventCount: odds.eventCount,
    eventsSha256,
    roundCount: odds.roundCount,
  });
}

function uint8ArraysEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

function checkGridMatrix(
  raw: JsonValue | undefined,
  reels: number,
  rows: number,
  label: string,
): void {
  const cols = asJsonArray(raw, label);
  if (cols.length !== reels) {
    throw new Error(`${label} reel count disagrees with dimensions`);
  }
  for (let r = 0; r < reels; r += 1) {
    const col = asJsonArray(cols[r], `${label}[${r}]`);
    if (col.length !== rows) {
      throw new Error(`${label}[${r}] row count disagrees with dimensions`);
    }
    for (let y = 0; y < rows; y += 1) {
      const cell = col[y];
      if (cell !== null && typeof cell !== "string") {
        throw new Error(`invalid cell in ${label}[${r}][${y}]`);
      }
    }
  }
}

interface TrackedVariable {
  readonly type: "flag" | "counter" | "amount" | "text";
  readonly canonicalValue: string;
}

function validatePosition(
  raw: JsonValue | undefined,
  reels: number,
  rows: number,
  label: string,
): void {
  const pair = asJsonArray(raw, label);
  if (pair.length !== 2) {
    throw new Error(`expected [reel, row] position for ${label}`);
  }
  const reel = asU32(pair[0], `${label}[0]`);
  const row = asU32(pair[1], `${label}[1]`);
  if (reel >= reels || row >= rows) {
    throw new Error(`position out of bounds for ${label}`);
  }
}

/** Recompute a guarded collection from the starting grid and its draws. */
function checkMarkerCollect(
  rule: MarkerCollect,
  payload: JsonObject,
  startingGrid: JsonValue | undefined,
  draws: readonly { readonly bound: number; readonly value: number }[],
  collectedCells: number,
): void {
  const markers = asJsonArray(startingGrid, "starting grid")
    .flatMap((column) => asJsonArray(column, "starting grid column"))
    .filter((symbol) => symbol === rule.marker).length;
  if (
    payload["operation"] !== "collect" ||
    markers === 0 ||
    asU32(payload["markerCount"], "grid-transformed.markerCount") !== markers
  ) {
    throw new Error("marker collect count disagrees with the starting grid");
  }
  // A random selection draws once before the coins.
  const coins = draws.slice(-collectedCells);
  const totalWeight = rule.values.reduce((sum, [, weight]) => sum + weight, 0);
  if (
    collectedCells === 0 ||
    draws.length - collectedCells < 0 ||
    draws.length - collectedCells > 1
  ) {
    throw new Error("marker collect draws disagree with its cells");
  }
  let subtotal = 0n;
  for (const draw of coins) {
    if (draw.bound !== totalWeight) {
      throw new Error("marker collect draw is outside the coin table");
    }
    let ticket = draw.value;
    const coin = rule.values.find(([, weight]) => {
      if (ticket < weight) return true;
      ticket -= weight;
      return false;
    });
    subtotal += coin![0];
  }
  if (
    parseAmountU64(payload["subtotal"], "grid-transformed.subtotal") !==
      subtotal ||
    parseAmountU64(payload["collected"], "grid-transformed.collected") !==
      subtotal * BigInt(markers)
  ) {
    throw new Error("marker collect amount disagrees with its coin draws");
  }
}

function validateHeldCells(
  raw: JsonValue | undefined,
  reels: number,
  rows: number,
  label: string,
): void {
  const arr = asJsonArray(raw, label);
  if (arr.length === 0) {
    throw new Error(`${label} must be nonempty when present`);
  }
  for (let i = 0; i < arr.length; i += 1) {
    const obj = asJsonObject(arr[i], `${label}[${i}]`);
    assertExactKeys(obj, ["position", "scope"], [], `${label}[${i}]`);
    validatePosition(obj["position"], reels, rows, `${label}[${i}].position`);
    const scope = asString(obj["scope"], `${label}[${i}].scope`);
    if (scope !== "spin" && scope !== "feature") {
      throw new Error(`invalid heldCells scope ${scope} in ${label}[${i}]`);
    }
  }
}

function validateLockedValues(
  raw: JsonValue | undefined,
  reels: number,
  rows: number,
  label: string,
): void {
  const arr = asJsonArray(raw, label);
  if (arr.length === 0) {
    throw new Error(`${label} must be nonempty when present`);
  }
  for (let i = 0; i < arr.length; i += 1) {
    const pair = asJsonArray(arr[i], `${label}[${i}]`);
    if (pair.length !== 2) {
      throw new Error(`expected [position, amount] tuple in ${label}[${i}]`);
    }
    validatePosition(pair[0], reels, rows, `${label}[${i}][0]`);
    parseAmountU64(pair[1], `${label}[${i}][1]`);
  }
}

function parseVariable(
  raw: JsonValue | undefined,
  label: string,
): TrackedVariable {
  const obj = asJsonObject(raw, label);
  assertExactKeys(obj, ["type", "value"], [], label);
  const type = asString(obj["type"], `${label}.type`);
  const val = obj["value"];
  switch (type) {
    case "flag": {
      const b = asBoolean(val, `${label}.value`);
      return { type, canonicalValue: b ? "true" : "false" };
    }
    case "counter": {
      const c = asU32(val, `${label}.value`);
      return { type, canonicalValue: String(c) };
    }
    case "amount": {
      const a = parseAmountU64(val, `${label}.value`);
      return { type, canonicalValue: a.toString() };
    }
    case "text": {
      const t = asString(val, `${label}.value`);
      return { type, canonicalValue: t };
    }
    default:
      throw new Error(`unknown variable type ${type}`);
  }
}

function validateRunRound(
  roundObj: JsonObject,
  row: RunPoolRound,
  math: ParsedMathSummary,
  allocation: FrozenAllocation,
  capabilities: ReadonlySet<EventCapability>,
  manifestMaximumReturn: MaximumReturnStats | undefined,
): number {
  const optionalRoundKeys = ["dimensions", "maximumReturn"] as const;
  assertExactKeys(
    roundObj,
    [
      "version",
      "streamVersion",
      "evaluatorVersion",
      "snapshotId",
      "seed",
      "wager",
      "rules",
      "total",
      "events",
    ],
    optionalRoundKeys,
    "run round",
  );

  const version = asU32(roundObj["version"], "round.version");
  const streamVersion = asU32(roundObj["streamVersion"], "round.streamVersion");
  const evaluatorVersion = asU32(
    roundObj["evaluatorVersion"],
    "round.evaluatorVersion",
  );
  const snapshotId = asString(roundObj["snapshotId"], "round.snapshotId");
  const seed = parseSeed32(roundObj["seed"], "round.seed");
  const wager = parseAmountU64(roundObj["wager"], "round.wager");
  const total = parseRoundAwardU128(roundObj["total"], "round.total");

  if (
    version !== 1 ||
    streamVersion !== math.streamVersion ||
    evaluatorVersion !== math.evaluatorVersion ||
    snapshotId !== math.mathHash ||
    !bytesArraysEqual(seed, row.seed) ||
    wager !== math.wager ||
    total !== row.payout
  ) {
    throw new Error("delivered round header disagrees with pool or definition");
  }

  if (math.isComposed) {
    const dimObj = asJsonObject(roundObj["dimensions"], "round.dimensions");
    assertExactKeys(dimObj, ["reels", "rows"], [], "round.dimensions");
    if (
      asU32(dimObj["reels"], "round.dimensions.reels") !==
        math.dimensions.reels ||
      asU32(dimObj["rows"], "round.dimensions.rows") !== math.dimensions.rows
    ) {
      throw new Error("round dimensions disagree with definition");
    }
  } else if (Object.hasOwn(roundObj, "dimensions")) {
    throw new Error("unexpected dimensions on non-composed round");
  }

  const rulesObj = asJsonObject(roundObj["rules"], "round.rules");
  assertExactKeys(rulesObj, ["stepLimit", "cap"], [], "round.rules");
  const stepLimit = asU32(rulesObj["stepLimit"], "round.rules.stepLimit");
  const expectedStepLimit = math.isComposed ? 16_384 : 4_096;
  if (stepLimit !== expectedStepLimit) {
    throw new Error("round stepLimit disagrees with evaluator contract");
  }
  const rulesCap =
    rulesObj["cap"] === null
      ? null
      : parseAmountU64(rulesObj["cap"], "round.rules.cap");
  if (rulesCap !== allocation.identity.cap) {
    throw new Error("round cap disagrees with frozen allocation");
  }

  let roundMaxReturn:
    | {
        policy: { version: 1; kind: string };
        rawAward: bigint;
        creditedAward: bigint;
        poolEligible: boolean;
      }
    | undefined;
  if (manifestMaximumReturn !== undefined) {
    const mrObj = asJsonObject(
      roundObj["maximumReturn"],
      "round.maximumReturn",
    );
    assertExactKeys(
      mrObj,
      ["policy", "rawAward", "creditedAward", "poolEligible"],
      [],
      "round.maximumReturn",
    );
    const policy = parseMaximumReturnPolicy(mrObj["policy"]);
    const rawAward = parseRoundAwardU128(
      mrObj["rawAward"],
      "round.maximumReturn.rawAward",
    );
    const creditedAward = parseRoundAwardU128(
      mrObj["creditedAward"],
      "round.maximumReturn.creditedAward",
    );
    const poolEligible = asBoolean(
      mrObj["poolEligible"],
      "round.maximumReturn.poolEligible",
    );
    if (
      policy.kind !== manifestMaximumReturn.policy.kind ||
      !poolEligible ||
      creditedAward !== total ||
      rawAward !== row.rawAward
    ) {
      throw new Error("round maximumReturn evidence disagrees with pool");
    }
    if (policy.kind === "capped-continuation") {
      const expectedCredited =
        rulesCap !== null && rawAward > rulesCap ? rulesCap : rawAward;
      if (creditedAward !== expectedCredited) {
        throw new Error(
          "capped-continuation creditedAward disagrees with cap settlement",
        );
      }
    } else if (policy.kind === "natural-limit") {
      if (creditedAward !== rawAward) {
        throw new Error("natural-limit creditedAward must equal rawAward");
      }
    } else if (policy.kind === "pool-exclusion") {
      if (
        creditedAward !== rawAward ||
        (rulesCap !== null && rawAward > rulesCap)
      ) {
        throw new Error(
          "pool-exclusion retained round violates cap or creditedAward invariant",
        );
      }
    }
    roundMaxReturn = { policy, rawAward, creditedAward, poolEligible };
  } else if (Object.hasOwn(roundObj, "maximumReturn")) {
    throw new Error("unexpected maximumReturn on round");
  }

  const eventsArr = asJsonArray(roundObj["events"], "round.events");
  if (eventsArr.length < 2) {
    throw new Error("round event ledger is incomplete");
  }

  const validModeIds = new Set(math.modeIds);
  const featureStack: string[] = [];
  const roundVars = new Map<string, TrackedVariable>();
  const featureVarsStack: Map<string, TrackedVariable>[] = [];
  let spinVars: Map<string, TrackedVariable> | undefined;
  const awardIds = new Set<string>();
  const drawnSequences = new Set<number>();
  let runningTotal = 0n;
  let rawAwardTotal = 0n;
  const creditCap =
    manifestMaximumReturn === undefined ||
    manifestMaximumReturn.policy.kind === "capped-continuation"
      ? rulesCap
      : null;
  const stopAtCap = manifestMaximumReturn === undefined;
  let mustCompleteHardCap = false;
  let prevKind: string | undefined;
  // Base cascade multipliers: each winning grid sets its step, then credits
  // every accepted candidate with that factor.
  let winningGrids = 0;
  let pendingStep: number | undefined;
  let pendingCredits: { readonly id: string; readonly requested: bigint }[] =
    [];

  // Marker collect: the starting grid and every draw, to recompute each
  // guarded collection from the frozen marker and coin table.
  let startingGrid: JsonValue | undefined;
  const draws = new Map<number, { bound: number; value: number }>();
  let pendingCollection:
    { readonly id: string; readonly requested: bigint } | undefined;

  for (let seq = 0; seq < eventsArr.length; seq += 1) {
    const evObj = asJsonObject(eventsArr[seq], `events[${seq}]`);
    assertExactKeys(
      evObj,
      ["sequence", "modePath", "delta", "runningTotal", "payload"],
      [],
      `events[${seq}]`,
    );
    const sequence = asU32(evObj["sequence"], `events[${seq}].sequence`);
    if (sequence !== seq) {
      throw new Error("non-monotonic event sequence");
    }
    const modePathArr = asJsonArray(
      evObj["modePath"],
      `events[${seq}].modePath`,
    );
    const modePath = modePathArr.map((m, mi) =>
      asString(m, `events[${seq}].modePath[${mi}]`),
    );
    const delta = parseAmountU64(evObj["delta"], `events[${seq}].delta`);
    const evRunningTotal = parseRoundAwardU128(
      evObj["runningTotal"],
      `events[${seq}].runningTotal`,
    );
    const payload = asJsonObject(evObj["payload"], `events[${seq}].payload`);
    const kind = asString(payload["kind"], `events[${seq}].payload.kind`);

    if (seq === 0 && kind !== "round-started") {
      throw new Error("round ledger must begin with round-started");
    }
    if (seq > 0 && kind === "round-started") {
      throw new Error("duplicate round-started event");
    }
    if (seq === eventsArr.length - 1 && kind !== "round-completed") {
      throw new Error("round ledger must end with round-completed");
    }
    if (seq < eventsArr.length - 1 && kind === "round-completed") {
      throw new Error("premature round-completed event");
    }
    if (mustCompleteHardCap && kind !== "round-completed") {
      throw new Error(
        "round must complete with hard-cap immediately after reaching cap",
      );
    }

    if (
      pendingStep !== undefined &&
      !(
        kind === "variable-set" &&
        payload["scope"] === "spin" &&
        payload["id"] === "cascade-multiplier"
      )
    ) {
      throw new Error("a winning grid is missing its cascade multiplier step");
    }
    if (
      pendingStep === undefined &&
      pendingCredits.length > 0 &&
      kind !== "award-applied" &&
      !(mustCompleteHardCap && kind === "round-completed")
    ) {
      throw new Error("a cascade multiplier credit is missing");
    }
    if (pendingCollection !== undefined && kind !== "award-applied") {
      throw new Error("a marker collect credit is missing");
    }
    if (kind !== "award-applied" && delta !== 0n) {
      throw new Error("nonzero delta on non-award event");
    }
    const prevTotal = runningTotal;
    runningTotal += delta;
    if (evRunningTotal !== runningTotal) {
      throw new Error("event runningTotal disagrees with cumulative delta");
    }

    // Track modePath transitions and enforce declared capabilities
    if (kind === "feature-entered") {
      if (!capabilities.has("feature-transitions")) {
        throw new Error("event requires an undeclared capability");
      }
      assertExactKeys(payload, ["kind"], [], "feature-entered");
      if (modePath.length !== featureStack.length + 2) {
        throw new Error("invalid feature-entered modePath depth");
      }
      const enteredMode = modePath[modePath.length - 1]!;
      if (!isValidResolutionId(enteredMode) || !validModeIds.has(enteredMode)) {
        throw new Error("unknown feature mode in modePath");
      }
      featureStack.push(enteredMode);
      featureVarsStack.push(new Map());
      spinVars = undefined;
    }

    // Check expected modePath matches [baseModeId, ...featureStack]
    if (
      modePath.length !== featureStack.length + 1 ||
      modePath[0] !== math.baseModeId ||
      featureStack.some((m, idx) => modePath[idx + 1] !== m)
    ) {
      throw new Error("invalid event modePath");
    }

    switch (kind) {
      case "round-started": {
        assertExactKeys(
          payload,
          ["kind"],
          ["dimensions", "wagerMode"],
          "round-started",
        );
        if (math.isComposed) {
          const dim = asJsonObject(
            payload["dimensions"],
            "round-started.dimensions",
          );
          assertExactKeys(
            dim,
            ["reels", "rows"],
            [],
            "round-started.dimensions",
          );
          if (
            asU32(dim["reels"], "reels") !== math.dimensions.reels ||
            asU32(dim["rows"], "rows") !== math.dimensions.rows
          ) {
            throw new Error("round-started dimensions mismatch");
          }
        } else if (Object.hasOwn(payload, "dimensions")) {
          throw new Error("unexpected dimensions in round-started");
        }
        if (Object.hasOwn(payload, "wagerMode")) {
          if (!capabilities.has("alternate-wager")) {
            throw new Error("event requires an undeclared capability");
          }
          const roundWagerMode = parseWagerMode(
            payload["wagerMode"],
            "round-started.wagerMode",
          );
          if (!wagerModesEqual(roundWagerMode, math.wagerMode)) {
            throw new Error(
              "round-started wagerMode disagrees with definition",
            );
          }
        } else if (math.wagerMode !== undefined) {
          throw new Error("missing wagerMode in round-started");
        }
        break;
      }
      case "spin-started": {
        assertExactKeys(payload, ["kind"], [], "spin-started");
        spinVars = new Map();
        winningGrids = 0;
        break;
      }
      case "drawn": {
        assertExactKeys(
          payload,
          ["kind", "id", "bound", "value", "rejected"],
          [],
          "drawn",
        );
        const drawId = asString(payload["id"], "drawn.id");
        const bound = asU32(payload["bound"], "drawn.bound");
        const value = asU32(payload["value"], "drawn.value");
        asU32(payload["rejected"], "drawn.rejected");
        if (!isValidResolutionId(drawId) || bound === 0 || value >= bound) {
          throw new Error("invalid drawn event");
        }
        drawnSequences.add(seq);
        draws.set(seq, { bound, value });
        break;
      }
      case "grid-revealed": {
        assertExactKeys(
          payload,
          ["kind", "stops", "columns"],
          ["heldCells", "lockedValues"],
          "grid-revealed",
        );
        const stops = asJsonArray(payload["stops"], "grid-revealed.stops");
        if (stops.length !== math.dimensions.reels) {
          throw new Error(
            "grid-revealed stops count disagrees with dimensions",
          );
        }
        for (let r = 0; r < stops.length; r += 1) {
          asU32(stops[r], `grid-revealed.stops[${r}]`);
        }
        checkGridMatrix(
          payload["columns"],
          math.dimensions.reels,
          math.dimensions.rows,
          "grid-revealed.columns",
        );
        startingGrid ??= payload["columns"];
        if (Object.hasOwn(payload, "heldCells")) {
          validateHeldCells(
            payload["heldCells"],
            math.dimensions.reels,
            math.dimensions.rows,
            "grid-revealed.heldCells",
          );
        }
        if (Object.hasOwn(payload, "lockedValues")) {
          validateLockedValues(
            payload["lockedValues"],
            math.dimensions.reels,
            math.dimensions.rows,
            "grid-revealed.lockedValues",
          );
          if (!capabilities.has("locked-coins")) {
            throw new Error("event requires an undeclared capability");
          }
        }
        break;
      }
      case "cells-revealed": {
        assertExactKeys(
          payload,
          ["kind", "columns"],
          ["heldCells", "lockedValues"],
          "cells-revealed",
        );
        checkGridMatrix(
          payload["columns"],
          math.dimensions.reels,
          math.dimensions.rows,
          "cells-revealed.columns",
        );
        startingGrid ??= payload["columns"];
        if (Object.hasOwn(payload, "heldCells")) {
          validateHeldCells(
            payload["heldCells"],
            math.dimensions.reels,
            math.dimensions.rows,
            "cells-revealed.heldCells",
          );
        }
        if (Object.hasOwn(payload, "lockedValues")) {
          validateLockedValues(
            payload["lockedValues"],
            math.dimensions.reels,
            math.dimensions.rows,
            "cells-revealed.lockedValues",
          );
          if (!capabilities.has("locked-coins")) {
            throw new Error("event requires an undeclared capability");
          }
        }
        break;
      }
      case "grid-transformed": {
        if (!capabilities.has("grid-transformations")) {
          throw new Error("event requires an undeclared capability");
        }
        const markerCollect = math.markerCollects?.find(
          (rule) => rule.action === payload["action"],
        );
        assertExactKeys(
          payload,
          [
            "kind",
            "action",
            "operation",
            "before",
            "after",
            "positions",
            "held",
            "drawSequences",
            "collected",
            ...(markerCollect ? ["subtotal", "markerCount"] : []),
          ],
          ["heldCells", "lockedValues"],
          markerCollect ? "marker collect evidence" : "grid-transformed",
        );
        asString(payload["action"], "grid-transformed.action");
        const operation = asString(
          payload["operation"],
          "grid-transformed.operation",
        );
        checkGridMatrix(
          payload["before"],
          math.dimensions.reels,
          math.dimensions.rows,
          "grid-transformed.before",
        );
        checkGridMatrix(
          payload["after"],
          math.dimensions.reels,
          math.dimensions.rows,
          "grid-transformed.after",
        );
        const positions = asJsonArray(
          payload["positions"],
          "grid-transformed.positions",
        );
        for (let pi = 0; pi < positions.length; pi += 1) {
          validatePosition(
            positions[pi],
            math.dimensions.reels,
            math.dimensions.rows,
            `grid-transformed.positions[${pi}]`,
          );
        }
        const held = asJsonArray(payload["held"], "grid-transformed.held");
        for (let hi = 0; hi < held.length; hi += 1) {
          validatePosition(
            held[hi],
            math.dimensions.reels,
            math.dimensions.rows,
            `grid-transformed.held[${hi}]`,
          );
        }
        const drawSeqs = asJsonArray(
          payload["drawSequences"],
          "grid-transformed.drawSequences",
        );
        for (let di = 0; di < drawSeqs.length; di += 1) {
          const drawSeq = asU32(
            drawSeqs[di],
            `grid-transformed.drawSequences[${di}]`,
          );
          if (drawSeq >= seq || !drawnSequences.has(drawSeq)) {
            throw new Error("invalid draw sequence in grid-transformed");
          }
        }
        const collected = parseAmountU64(
          payload["collected"],
          "grid-transformed.collected",
        );
        if (markerCollect) {
          checkMarkerCollect(
            markerCollect,
            payload,
            startingGrid,
            drawSeqs.map((item) => draws.get(item as number)!),
            positions.length,
          );
          pendingCollection = {
            id: `grid-${seq}.collection`,
            requested: collected,
          };
        }
        if (Object.hasOwn(payload, "heldCells")) {
          validateHeldCells(
            payload["heldCells"],
            math.dimensions.reels,
            math.dimensions.rows,
            "grid-transformed.heldCells",
          );
        }
        const hasLockedValues = Object.hasOwn(payload, "lockedValues");
        if (hasLockedValues) {
          validateLockedValues(
            payload["lockedValues"],
            math.dimensions.reels,
            math.dimensions.rows,
            "grid-transformed.lockedValues",
          );
        }
        if (
          (hasLockedValues ||
            operation === "lock" ||
            operation === "carry-lock") &&
          !capabilities.has("locked-coins")
        ) {
          throw new Error("event requires an undeclared capability");
        }
        break;
      }
      case "win-rules-evaluated": {
        assertExactKeys(
          payload,
          ["kind", "candidates"],
          [],
          "win-rules-evaluated",
        );
        const candidates = asJsonArray(
          payload["candidates"],
          "win-rules-evaluated.candidates",
        );
        for (let ci = 0; ci < candidates.length; ci += 1) {
          const cObj = asJsonObject(candidates[ci], `candidates[${ci}]`);
          assertExactKeys(
            cObj,
            [
              "id",
              "ruleId",
              "lineId",
              "symbolId",
              "positions",
              "base",
              "bonuses",
              "multiplier",
              "amount",
              "disposition",
            ],
            ["ways"],
            `candidates[${ci}]`,
          );
          asString(cObj["id"], `candidates[${ci}].id`);
          asString(cObj["ruleId"], `candidates[${ci}].ruleId`);
          if (cObj["lineId"] !== null) {
            asString(cObj["lineId"], `candidates[${ci}].lineId`);
          }
          asString(cObj["symbolId"], `candidates[${ci}].symbolId`);
          const positions = asJsonArray(
            cObj["positions"],
            `candidates[${ci}].positions`,
          );
          for (let pi = 0; pi < positions.length; pi += 1) {
            validatePosition(
              positions[pi],
              math.dimensions.reels,
              math.dimensions.rows,
              `candidates[${ci}].positions[${pi}]`,
            );
          }
          parseAmountU64(cObj["base"], `candidates[${ci}].base`);
          const bonuses = asJsonArray(
            cObj["bonuses"],
            `candidates[${ci}].bonuses`,
          );
          for (let bi = 0; bi < bonuses.length; bi += 1) {
            const bObj = asJsonObject(
              bonuses[bi],
              `candidates[${ci}].bonuses[${bi}]`,
            );
            assertExactKeys(
              bObj,
              ["position", "factor"],
              [],
              `candidates[${ci}].bonuses[${bi}]`,
            );
            validatePosition(
              bObj["position"],
              math.dimensions.reels,
              math.dimensions.rows,
              `candidates[${ci}].bonuses[${bi}].position`,
            );
            const factor = asU32(
              bObj["factor"],
              `candidates[${ci}].bonuses[${bi}].factor`,
            );
            if (factor === 0) {
              throw new Error(
                `candidates[${ci}].bonuses[${bi}].factor must be positive`,
              );
            }
          }
          parseAmountU64(cObj["multiplier"], `candidates[${ci}].multiplier`);
          parseAmountU64(cObj["amount"], `candidates[${ci}].amount`);
          const disposition = asString(
            cObj["disposition"],
            `candidates[${ci}].disposition`,
          );
          if (!VALID_DISPOSITIONS.has(disposition)) {
            throw new Error(
              `invalid candidate disposition ${disposition} in candidates[${ci}]`,
            );
          }
          if (Object.hasOwn(cObj, "ways")) {
            const ways = asU32(cObj["ways"], `candidates[${ci}].ways`);
            if (ways === 0) {
              throw new Error(`candidates[${ci}].ways must be positive`);
            }
          }
        }
        const steps = math.cascadeMultipliers;
        if (steps !== undefined && featureStack.length === 0) {
          const accepted = candidates
            .map((item, ci) => asJsonObject(item, `candidates[${ci}]`))
            .filter((item) => item["disposition"] === "accepted");
          if (accepted.length > 0) {
            winningGrids += 1;
            const step = steps[Math.min(winningGrids, steps.length) - 1]!;
            pendingStep = step;
            pendingCredits = accepted.map((item) => ({
              id: asString(item["id"], "candidate.id"),
              requested:
                parseAmountU64(item["amount"], "candidate.amount") *
                BigInt(step),
            }));
          }
        }
        break;
      }
      case "variable-set": {
        if (!capabilities.has("scoped-variables")) {
          throw new Error("event requires an undeclared capability");
        }
        assertExactKeys(
          payload,
          ["kind", "scope", "id", "previous", "value"],
          [],
          "variable-set",
        );
        const scope = asString(payload["scope"], "variable-set.scope");
        const varId = asString(payload["id"], "variable-set.id");
        if (!isValidResolutionId(varId)) {
          throw new Error("invalid variable ID");
        }
        let targetScope: Map<string, TrackedVariable> | undefined;
        if (scope === "round") {
          targetScope = roundVars;
        } else if (scope === "feature") {
          targetScope = featureVarsStack[featureVarsStack.length - 1];
        } else if (scope === "spin") {
          targetScope = spinVars;
        } else {
          throw new Error(`unknown variable scope: ${scope}`);
        }
        if (targetScope === undefined) {
          throw new Error("variable-set on inactive scope");
        }
        const nextVar = parseVariable(payload["value"], "variable-set.value");
        const prevRaw = payload["previous"];
        const existing = targetScope.get(varId);
        if (prevRaw === null) {
          if (existing !== undefined) {
            throw new Error("variable-set previous disagrees with scope state");
          }
        } else {
          const prevVar = parseVariable(prevRaw, "variable-set.previous");
          if (
            existing === undefined ||
            existing.type !== prevVar.type ||
            prevVar.type !== nextVar.type
          ) {
            throw new Error("variable-set type mismatch");
          }
          if (existing.canonicalValue !== prevVar.canonicalValue) {
            throw new Error("variable-set previous disagrees with scope state");
          }
        }
        if (varId === "cascade-multiplier") {
          if (
            pendingStep === undefined ||
            scope !== "spin" ||
            nextVar.type !== "counter" ||
            nextVar.canonicalValue !== String(pendingStep)
          ) {
            throw new Error(
              "cascade multiplier step disagrees with the definition",
            );
          }
          pendingStep = undefined;
        }
        targetScope.set(varId, nextVar);
        break;
      }
      case "feature-entered":
        // Already handled above
        break;
      case "feature-exited": {
        if (!capabilities.has("feature-transitions")) {
          throw new Error("event requires an undeclared capability");
        }
        assertExactKeys(payload, ["kind"], [], "feature-exited");
        if (featureStack.length === 0) {
          throw new Error("feature-exited with no active feature");
        }
        featureStack.pop();
        featureVarsStack.pop();
        spinVars = undefined;
        break;
      }
      case "award-applied": {
        assertExactKeys(
          payload,
          ["kind", "id", "requested"],
          [],
          "award-applied",
        );
        const awardId = asString(payload["id"], "award-applied.id");
        const requested = parseAmountU64(
          payload["requested"],
          "award-applied.requested",
        );
        if (
          !isValidResolutionId(awardId) ||
          requested <= 0n ||
          awardIds.has(awardId)
        ) {
          throw new Error("invalid award-applied event");
        }
        const expectedDelta =
          creditCap === null
            ? requested
            : (prevTotal + requested > creditCap
                ? creditCap
                : prevTotal + requested) - prevTotal;
        if (delta !== expectedDelta) {
          throw new Error("award-applied delta disagrees with cap settlement");
        }
        if (
          pendingCollection !== undefined &&
          (pendingCollection.id !== awardId ||
            pendingCollection.requested !== requested)
        ) {
          throw new Error(
            "marker collect credit disagrees with its collection",
          );
        }
        pendingCollection = undefined;
        const credit = pendingCredits.shift();
        if (
          credit !== undefined &&
          (credit.id !== awardId || credit.requested !== requested)
        ) {
          throw new Error(
            "cascade multiplier credit disagrees with the winning candidate",
          );
        }
        awardIds.add(awardId);
        rawAwardTotal += requested;
        if (stopAtCap && creditCap !== null && runningTotal === creditCap) {
          mustCompleteHardCap = true;
        }
        break;
      }
      case "round-completed": {
        assertExactKeys(payload, ["kind", "reason"], [], "round-completed");
        const reason = asString(payload["reason"], "round-completed.reason");
        if (reason !== "finished" && reason !== "hard-cap") {
          throw new Error("invalid round-completed reason");
        }
        if (reason === "finished" && featureStack.length !== 0) {
          throw new Error("round completed with unclosed feature");
        }
        if (manifestMaximumReturn !== undefined) {
          if (reason !== "finished") {
            throw new Error("policy-governed rounds cannot end with hard-cap");
          }
        } else if (reason === "hard-cap") {
          if (
            rulesCap === null ||
            runningTotal !== rulesCap ||
            prevKind !== "award-applied"
          ) {
            throw new Error("invalid hard-cap completion");
          }
        } else if (rulesCap !== null && runningTotal >= rulesCap) {
          throw new Error("capped legacy round must end with hard-cap");
        }
        break;
      }
      default:
        throw new Error(`unknown event payload kind: ${kind}`);
    }
    prevKind = kind;
  }

  if (runningTotal !== total) {
    throw new Error("final runningTotal disagrees with round total");
  }
  if (
    roundMaxReturn !== undefined &&
    rawAwardTotal !== roundMaxReturn.rawAward
  ) {
    throw new Error(
      "sum of requested awards disagrees with maximumReturn.rawAward",
    );
  }

  return eventsArr.length;
}

/** Verify the kit and record its own check beside the `supplements` stage. */
function verifyKit(
  manifest: ArchiveFileEntry,
  assets: readonly ArchiveFileEntry[],
  mathSymbols: readonly string[],
  checks: { "visual-kit"?: VerificationStageResult },
): VerifiedVisualKit {
  try {
    const kit = verifyVisualKit(manifest.rawBytes, assets, mathSymbols);
    checks["visual-kit"] = {
      status: "pass",
      message: `Verified visual-kit.json (${kit.manifest.symbols.length} symbols) and ${kit.assets.size} content-addressed assets`,
    };
    return kit;
  } catch (err) {
    checks["visual-kit"] = {
      status: "fail",
      message:
        err instanceof Error ? err.message : "visual kit verification failed",
    };
    throw err;
  }
}

export function verifyRunArchive(
  reader: UstarReader,
  manifestEntry: UstarEntry,
  manifestObj: JsonObject,
): {
  readonly archive: VerifiedRunArchive;
  readonly checks: VerificationChecks;
} {
  const checks: Record<VerificationStageName, VerificationStageResult> & {
    "visual-kit"?: VerificationStageResult;
  } = {
    container: { status: "skipped", message: "pending" },
    digests: { status: "skipped", message: "pending" },
    canonicalJson: { status: "skipped", message: "pending" },
    identities: { status: "skipped", message: "pending" },
    distributionMath: { status: "skipped", message: "pending" },
    supplements: { status: "skipped", message: "pending" },
    eventLedger: { status: "skipped", message: "pending" },
  };

  let manifest: ParsedRunManifest;
  try {
    manifest = parseRunManifest(manifestObj);
  } catch (err) {
    throw new StageFailure(
      "canonicalJson",
      err instanceof Error ? err.message : "invalid run manifest",
    );
  }

  const files: ArchiveFileEntry[] = [
    {
      path: manifestEntry.path,
      bytes: manifestEntry.size,
      sha256: manifestEntry.sha256,
      rawBytes: manifestEntry.bytes,
    },
  ];

  // Read the core entries (definition.json, targets.json, pool.ndjson,
  // events.ndjson), then the optional files, in strict USTAR order.
  const coreLimits = [
    DEFINITION_V8_LIMIT,
    TARGETS_LIMIT,
    POOL_LIMIT,
    EVENTS_LIMIT,
  ] as const;

  const readListed = (listed: ListedFile, limit: number): ArchiveFileEntry => {
    try {
      const entry = reader.readEntry(listed.path, limit, {
        bytes: listed.bytes,
        sha256: listed.sha256,
      });
      const file: ArchiveFileEntry = {
        path: entry.path,
        bytes: entry.size,
        sha256: entry.sha256,
        rawBytes: entry.bytes,
      };
      files.push(file);
      return file;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "USTAR entry error";
      throw new StageFailure(
        msg.includes("digest mismatch") ? "digests" : "container",
        msg,
      );
    }
  };
  const readOptional = (
    listed: ListedFile | undefined,
    limit: number,
  ): ArchiveFileEntry | undefined =>
    listed === undefined ? undefined : readListed(listed, limit);

  const coreEntries = coreLimits.map((limit, i) =>
    readListed(manifest.files[i]!, limit),
  );
  const { optionalFiles } = manifest;
  const mathReportEntry = readOptional(
    optionalFiles.mathReport,
    MATH_REPORT_LIMIT,
  );
  const replayEvidenceEntry = readOptional(
    optionalFiles.replayEvidence,
    REPLAY_EVIDENCE_LIMIT,
  );
  const visualKitEntry = readOptional(
    optionalFiles.visualKit,
    MAX_VISUAL_KIT_MANIFEST_BYTES,
  );
  const assetEntries = optionalFiles.assets.map((listed) =>
    readListed(listed, MAX_ASSET_BYTES),
  );

  try {
    reader.finish();
  } catch (err) {
    throw new StageFailure(
      "container",
      err instanceof Error ? err.message : "invalid USTAR trailer",
    );
  }
  checks.container = {
    status: "pass",
    message:
      "Valid strict POSIX USTAR framing, bounds, padding, and 1024-byte zero trailer",
  };
  checks.digests = {
    status: "pass",
    message: `All ${manifest.files.length} listed files match declared byte lengths and SHA-256 digests`,
  };

  // Parse canonical definition.json (executable math array) and targets.json
  let math: ParsedMathSummary;
  let allocation: FrozenAllocation;
  let settings: GenerationSettings;
  let checkpoint: Checkpoint;
  let patternPins: PatternPins = new Map();
  let diversityFits: DiversityFits = new Map();
  const pool: RunPoolRound[] = [];
  const rounds: JsonObject[] = [];

  try {
    math = parseCanonicalRunMath(coreEntries[0]!.rawBytes);
    const maxRecord = math.isComposed ? MAX_RECORD_V8 : MAX_RECORD;

    const targetsObj = parseCanonicalJsonObject(coreEntries[1]!.rawBytes);
    assertExactKeys(
      targetsObj,
      ["allocation", "settings", "checkpoint"],
      ["patternPins", "diversityFits"],
      "targets.json",
    );
    allocation = parseFrozenAllocation(targetsObj["allocation"]);
    settings = parseGenerationSettings(targetsObj["settings"]);
    checkpoint = parseCheckpoint(targetsObj["checkpoint"]);
    if (Object.hasOwn(targetsObj, "patternPins")) {
      patternPins = parsePatternPins(targetsObj["patternPins"]);
    }
    if (Object.hasOwn(targetsObj, "diversityFits")) {
      diversityFits = parseDiversityFits(targetsObj["diversityFits"]);
    }

    const hasMaxReturn = manifest.maximumReturn !== undefined;
    forEachCanonicalNdjsonRecord(
      coreEntries[2]!.rawBytes,
      maxRecord,
      (record) => {
        assertExactKeys(
          record,
          ["ordinal", "seed", "payout", "weight"],
          ["rawAward"],
          "pool.ndjson record",
        );
        if (hasMaxReturn && !Object.hasOwn(record, "rawAward")) {
          throw new Error(
            "missing rawAward in pool row under maximumReturn policy",
          );
        }
        if (!hasMaxReturn && Object.hasOwn(record, "rawAward")) {
          throw new Error(
            "unexpected rawAward in pool row without maximumReturn policy",
          );
        }
        pool.push({
          ordinal: asU32(record["ordinal"], "pool.ordinal"),
          seed: parseSeed32(record["seed"], "pool.seed"),
          payout: parseAmountU64(record["payout"], "pool.payout"),
          rawAward: Object.hasOwn(record, "rawAward")
            ? parseRoundAwardU128(record["rawAward"], "pool.rawAward")
            : undefined,
          weight: parseShare(record["weight"]),
        });
      },
    );

    forEachCanonicalNdjsonRecord(
      coreEntries[3]!.rawBytes,
      maxRecord,
      (record) => {
        rounds.push(record);
      },
    );
  } catch (err) {
    throw new StageFailure(
      "canonicalJson",
      err instanceof Error ? err.message : "invalid canonical JSON",
    );
  }
  checks.canonicalJson = {
    status: "pass",
    message: `Valid canonical UTF-8 JSON/NDJSON (${math.isComposed ? "Evaluator 8 composed 2 MiB record cap" : "256 KiB record cap"})`,
  };

  // Cryptographic identities, version binding, and capability verification
  let planHash: string;
  let runHash: string;
  let distributionHash: string | undefined;
  let checkpointSha256: string;
  try {
    if (math.mathHash !== manifest.mathHash) {
      throw new Error("definition identity disagrees");
    }
    if (
      allocation.version !== 1 ||
      allocation.identity.mathHash !== math.mathHash ||
      allocation.identity.roundVersion !== 1 ||
      allocation.identity.evaluatorVersion !== math.evaluatorVersion ||
      allocation.identity.streamVersion !== math.streamVersion ||
      allocation.identity.cap <= 0n
    ) {
      throw new Error("allocation identity disagrees with definition");
    }

    const expectedCaps = math.requiredEventCapabilities;
    if (expectedCaps.length === 0) {
      if (
        manifest.version === FEATURE_ARCHIVE_VERSION ||
        manifest.requiredEventCapabilities !== undefined
      ) {
        throw new Error(
          "archive version or required event capabilities disagree with the definition",
        );
      }
    } else {
      const declared = manifest.requiredEventCapabilities;
      if (
        // Every version from 7 on can carry capabilities.
        manifest.version < FEATURE_ARCHIVE_VERSION ||
        declared === undefined ||
        declared.length !== expectedCaps.length ||
        declared.some((cap, idx) => cap !== expectedCaps[idx])
      ) {
        throw new Error(
          "archive version or required event capabilities disagree with the definition",
        );
      }
    }

    const expectedManifestWager = math.wagerMode?.cost;
    if (manifest.wager !== expectedManifestWager) {
      throw new Error("definition and manifest disagree on wager");
    }

    const defPolicy = math.maximumReturnPolicy;
    const manPolicy = manifest.maximumReturn?.policy;
    const policiesMatch =
      (defPolicy === undefined && manPolicy === undefined) ||
      (defPolicy !== undefined &&
        manPolicy !== undefined &&
        defPolicy.version === manPolicy.version &&
        defPolicy.kind === manPolicy.kind);
    if (!policiesMatch) {
      throw new Error(
        "definition and manifest disagree on maximum return policy",
      );
    }

    const expectedVer = expectedArchiveVersion({
      supplements: manifest.supplements,
      hasPatternPins: patternPins.size > 0,
      hasDiversityFits: diversityFits.size > 0,
      hasMaximumReturn: manifest.maximumReturn !== undefined,
      hasRequiredEventCapabilities: expectedCaps.length > 0,
      retentionPolicy: settings.retentionPolicy,
    });
    if (manifest.version !== expectedVer) {
      throw new Error(
        "archive version disagrees with optional files, conditional weights, maximum return policy or retention policy",
      );
    }

    planHash = computePlanHash(allocation);
    runHash = computeRunHash(planHash, settings);
    if (planHash !== manifest.planHash || runHash !== manifest.runHash) {
      throw new Error("run identity disagrees");
    }
    distributionHash = computeDistributionHash(
      runHash,
      patternPins,
      diversityFits,
    );
    if (distributionHash !== manifest.distributionHash) {
      throw new Error("distribution identity disagrees");
    }

    if (checkpoint.runHash !== runHash) {
      throw new Error("checkpoint runHash disagrees");
    }
    if (
      !maximumReturnStatsEqual(checkpoint.maximumReturn, manifest.maximumReturn)
    ) {
      throw new Error("maximum return statistics disagree with checkpoint");
    }

    const fullBudget =
      checkpoint.ranges.length === 1 &&
      checkpoint.ranges[0]!.start === 0 &&
      checkpoint.ranges[0]!.end === settings.seedBudget;
    const saturatedPrefix =
      (manifest.version === PER_BUCKET_ARCHIVE_VERSION ||
        manifest.version === VISUAL_KIT_ARCHIVE_VERSION) &&
      settings.retentionPolicy === "per-bucket" &&
      checkpoint.ranges.length === 1 &&
      checkpoint.ranges[0]!.start === 0 &&
      checkpoint.ranges[0]!.end > 0 &&
      checkpoint.ranges[0]!.end <= settings.seedBudget;
    if (!fullBudget && !saturatedPrefix) {
      throw new Error("incomplete or noncanonical checkpoint");
    }
    const scannedEnd = checkpoint.ranges[0]!.end;
    if (
      checkpoint.retainedOrdinals.length > settings.maxRetained ||
      checkpoint.retainedOrdinals.some((o) => o >= scannedEnd)
    ) {
      throw new Error("incomplete or noncanonical checkpoint");
    }
    if (
      !fullBudget &&
      checkpoint.retainedOrdinals.length !== settings.maxRetained
    ) {
      throw new Error("incomplete or noncanonical checkpoint");
    }
    checkpointSha256 = computeCheckpointSha256(checkpoint);
  } catch (err) {
    throw new StageFailure(
      "identities",
      err instanceof Error ? err.message : "identity verification failed",
    );
  }
  checks.identities = {
    status: "pass",
    message: `Verified mathHash, planHash, runHash${distributionHash !== undefined ? ", distributionHash" : ""}, checkpointSha256, v${manifest.version} binding, and capabilities`,
  };

  // Exact BigInt rational distribution math, conditional weights, and seedShortfalls
  const payoutWeights = new Map<bigint, Share>();
  let computedHitRate = ZERO_SHARE;
  let computedRtp = ZERO_SHARE;
  try {
    if (
      pool.length !== checkpoint.retainedOrdinals.length ||
      pool.length !== manifest.odds.roundCount
    ) {
      throw new Error("pool row count disagrees with checkpoint or manifest");
    }

    const expectedOrdinals = new Set<number>(checkpoint.retainedOrdinals);
    const seenOrdinals = new Set<number>();
    const rowsByPayout = new Map<bigint, RunPoolRound[]>();
    let prevPayout: bigint | undefined;
    let prevOrdinalInBucket: number | undefined;

    for (const row of pool) {
      if (isZeroShare(row.weight)) {
        throw new Error("pool row weight must be positive");
      }
      if (!expectedOrdinals.has(row.ordinal) || seenOrdinals.has(row.ordinal)) {
        throw new Error("pool row ordinal disagrees with checkpoint");
      }
      seenOrdinals.add(row.ordinal);
      const expectedSeed = deriveSeedForOrdinal(
        settings.seedPrefix,
        row.ordinal,
      );
      if (!bytesArraysEqual(row.seed, expectedSeed)) {
        throw new Error("pool row seed disagrees with seedPrefix and ordinal");
      }
      if (prevPayout !== undefined && row.payout < prevPayout) {
        throw new Error("pool rows are not ordered by payout bucket");
      }
      if (prevPayout === row.payout && prevOrdinalInBucket !== undefined) {
        if (row.ordinal <= prevOrdinalInBucket) {
          throw new Error("pool rows within bucket are not ordered by ordinal");
        }
      }
      prevPayout = row.payout;
      prevOrdinalInBucket = row.ordinal;

      let bucketRows = rowsByPayout.get(row.payout);
      if (bucketRows === undefined) {
        bucketRows = [];
        rowsByPayout.set(row.payout, bucketRows);
      }
      bucketRows.push(row);
    }

    // Compute per-bucket retention caps when retentionPolicy === "per-bucket"
    const retentionCaps =
      settings.retentionPolicy === "per-bucket"
        ? computePerBucketRetentionCaps(allocation, settings.maxRetained)
        : undefined;
    const earlyPerBucketStop =
      settings.retentionPolicy === "per-bucket" &&
      checkpoint.ranges[0]!.end < settings.seedBudget;

    // Verify every positive exact target is covered and conditional weights match
    const positivePayouts = new Set<bigint>();
    for (const exact of allocation.exacts) {
      const bucketRows = rowsByPayout.get(exact.payout) ?? [];
      if (isZeroShare(exact.probability)) {
        if (bucketRows.length > 0) {
          throw new Error("pool contains row for zero-probability payout");
        }
        continue;
      }
      positivePayouts.add(exact.payout);
      if (bucketRows.length === 0) {
        throw new Error("uncovered positive payout");
      }
      if (retentionCaps !== undefined) {
        const cap = retentionCaps.get(exact.payout)!;
        if (bucketRows.length > cap) {
          throw new Error("pool bucket exceeds per-bucket retention cap");
        }
        if (earlyPerBucketStop && bucketRows.length !== cap) {
          throw new Error(
            "incomplete per-bucket checkpoint: positive bucket not saturated",
          );
        }
      }

      let bucketSum = ZERO_SHARE;
      for (const row of bucketRows) {
        bucketSum = addShare(bucketSum, row.weight);
      }
      if (!shareEquals(bucketSum, exact.probability)) {
        throw new Error(
          "pool bucket weight sum disagrees with frozen allocation",
        );
      }
      payoutWeights.set(exact.payout, bucketSum);

      const pins = patternPins.get(exact.payout);
      const fit = diversityFits.get(exact.payout);
      if (pins === undefined && fit === undefined) {
        const expectedRowWeight = divShare(
          exact.probability,
          makeShare(bucketRows.length, 1),
        );
        for (const row of bucketRows) {
          if (!shareEquals(row.weight, expectedRowWeight)) {
            throw new Error("pool row differs from frozen allocation and seed");
          }
        }
      } else if (fit !== undefined) {
        let pinSum = 0;
        if (pins !== undefined) {
          for (const pts of pins.values()) {
            pinSum += pts;
          }
          if (pinSum >= FULL_PIN_SHARE) {
            throw new Error(
              "fitted bucket must leave positive automatic share",
            );
          }
        }
        const remainder = FULL_PIN_SHARE - pinSum;
        let unitsSum = 0;
        for (const u of fit.units.values()) {
          unitsSum += u;
        }
        if (unitsSum !== FIT_UNITS) {
          throw new Error("fit units must sum to 1,000,000");
        }
        const bucketOrdinalSet = new Set(bucketRows.map((r) => r.ordinal));
        for (const ord of fit.units.keys()) {
          if (!bucketOrdinalSet.has(ord)) {
            throw new Error("fit unit references ordinal outside bucket");
          }
        }
        if (pins !== undefined) {
          if (
            pins.size === 0 ||
            pins.size > bucketRows.length - fit.units.size
          ) {
            throw new Error(
              "pinned patterns exceed pinned seeds in fitted bucket",
            );
          }
        } else if (fit.units.size !== bucketRows.length) {
          throw new Error("fit units must cover every unpinned seed");
        }
        let pinnedWeightSum = ZERO_SHARE;
        for (const row of bucketRows) {
          const u = fit.units.get(row.ordinal);
          if (u !== undefined) {
            const cond = makeShare(
              BigInt(remainder) * BigInt(u),
              BigInt(FULL_PIN_SHARE) * BigInt(FIT_UNITS),
            );
            const expectedWeight = mulShare(exact.probability, cond);
            if (!shareEquals(row.weight, expectedWeight)) {
              throw new Error("pool row differs from diversity fit weights");
            }
          } else {
            pinnedWeightSum = addShare(pinnedWeightSum, row.weight);
          }
        }
        const expectedPinnedSum = mulShare(
          exact.probability,
          makeShare(pinSum, FULL_PIN_SHARE),
        );
        if (!shareEquals(pinnedWeightSum, expectedPinnedSum)) {
          throw new Error("pinned row weight sum disagrees with pattern pins");
        }
      } else if (pins !== undefined) {
        if (pins.size > bucketRows.length) {
          throw new Error("pinned patterns exceed retained seeds in bucket");
        }
        let pinSum = 0;
        for (const pts of pins.values()) {
          pinSum += pts;
        }
        if (pinSum > FULL_PIN_SHARE) {
          throw new Error("pinned shares exceed 100%");
        }
        if (pins.size === bucketRows.length && pinSum < FULL_PIN_SHARE) {
          throw new Error(
            "pinned patterns cover all seeds in bucket without 100% share",
          );
        }
      }
    }

    for (const payout of patternPins.keys()) {
      if (!positivePayouts.has(payout)) {
        throw new Error(
          "pattern pins reference unallocated or zero-probability payout",
        );
      }
    }
    for (const payout of diversityFits.keys()) {
      if (!positivePayouts.has(payout)) {
        throw new Error(
          "diversity fits reference unallocated or zero-probability payout",
        );
      }
    }

    for (const payout of rowsByPayout.keys()) {
      if (!positivePayouts.has(payout)) {
        throw new Error("pool contains row for unallocated payout");
      }
    }

    // Validate maximumReturn aggregate policy invariants and observed pool lower bounds
    if (manifest.maximumReturn !== undefined) {
      const mr = manifest.maximumReturn;
      const cap = allocation.identity.cap;
      if (mr.atOrAboveLimit < mr.overLimit) {
        throw new Error(
          "invalid maximumReturn statistics: atOrAboveLimit < overLimit",
        );
      }
      if (mr.policy.kind === "capped-continuation") {
        if (mr.excluded !== 0 || mr.clipped !== mr.overLimit) {
          throw new Error(
            "invalid maximumReturn statistics for capped-continuation",
          );
        }
      } else if (mr.policy.kind === "natural-limit") {
        if (
          mr.clipped !== 0 ||
          mr.excluded !== 0 ||
          mr.rawMaximum !== mr.creditedMaximum
        ) {
          throw new Error("invalid maximumReturn statistics for natural-limit");
        }
      } else if (mr.policy.kind === "pool-exclusion") {
        if (mr.clipped !== 0 || mr.excluded !== mr.overLimit) {
          throw new Error(
            "invalid maximumReturn statistics for pool-exclusion",
          );
        }
      }
      if (
        mr.rawMaximum === null ||
        mr.creditedMaximum === null ||
        mr.rawMaximum < mr.creditedMaximum
      ) {
        throw new Error(
          "invalid maximumReturn statistics: rawMaximum < creditedMaximum",
        );
      }
      if (
        mr.policy.kind === "capped-continuation" &&
        mr.creditedMaximum > cap
      ) {
        throw new Error(
          "invalid maximumReturn statistics: creditedMaximum exceeds cap",
        );
      }
      let observedRawMax = 0n;
      let observedCreditedMax = 0n;
      let observedAtOrAboveLimit = 0;
      let observedOverLimit = 0;
      for (const row of pool) {
        const rawAward = row.rawAward!;
        if (rawAward > observedRawMax) {
          observedRawMax = rawAward;
        }
        if (row.payout > observedCreditedMax) {
          observedCreditedMax = row.payout;
        }
        if (rawAward >= cap) {
          observedAtOrAboveLimit += 1;
        }
        if (rawAward > cap) {
          observedOverLimit += 1;
        }
      }
      if (
        mr.rawMaximum < observedRawMax ||
        mr.creditedMaximum < observedCreditedMax ||
        mr.atOrAboveLimit < observedAtOrAboveLimit ||
        mr.overLimit < observedOverLimit
      ) {
        throw new Error(
          "maximumReturn statistics disagree with observed pool rounds",
        );
      }
    }

    // Check totalMass, hitRate, rtp
    let totalMass = ZERO_SHARE;
    for (const [payout, weight] of payoutWeights.entries()) {
      totalMass = addShare(totalMass, weight);
      if (payout !== 0n) {
        computedHitRate = addShare(computedHitRate, weight);
        computedRtp = addShare(
          computedRtp,
          mulShare(weight, wagerRatio(payout, math.wager)),
        );
      }
    }
    if (
      !shareEquals(totalMass, ONE_SHARE) ||
      !shareEquals(totalMass, manifest.odds.totalMass) ||
      !shareEquals(computedHitRate, manifest.odds.hitRate) ||
      !shareEquals(computedHitRate, allocation.hitRate) ||
      !shareEquals(computedRtp, manifest.odds.rtp) ||
      !shareEquals(computedRtp, allocation.rtp)
    ) {
      throw new Error("delivered odds differ from frozen targets or manifest");
    }

    // Verify seedShortfalls rules
    if (manifest.kind === "verified" && manifest.seedShortfalls.length > 0) {
      throw new Error("verified archive cannot disclose seed shortfalls");
    }
    if (
      manifest.kind === "verified" &&
      math.hasUntilNoWin === true &&
      (checkpoint.unclassifiedAttempts > 0 ||
        (checkpoint.unscannedProbeFailures ?? 0) > 0)
    ) {
      throw new Error(
        "unclassified attempts block verified export for until-no-win cascades",
      );
    }
    const expectedSeedShortfalls: SeedShortfall[] = [];
    for (const exact of allocation.exacts) {
      const actual = BigInt((rowsByPayout.get(exact.payout) ?? []).length);
      const minDiversity = BigInt(
        Math.max(
          exact.minima.grids,
          exact.minima.patterns,
          exact.minima.experiences,
        ),
      );
      if (actual < minDiversity) {
        throw new Error("mandatory outcome diversity shortfall");
      }
      const required = BigInt(exact.minima.distinctSeeds);
      if (actual < required) {
        if (manifest.kind !== "development") {
          throw new Error("mandatory distinct seed shortfall");
        }
        expectedSeedShortfalls.push({
          scope: "exact",
          lower: exact.payout,
          upper: exact.payout,
          required,
          actual,
        });
      }
    }
    for (const range of allocation.ranges) {
      let remActual = 0n;
      for (const k of range.allocatedKeys) {
        remActual += BigInt((rowsByPayout.get(k) ?? []).length);
      }
      const remMinDiversity = BigInt(
        Math.max(
          range.target.minima.grids,
          range.target.minima.patterns,
          range.target.minima.experiences,
        ),
      );
      if (remActual < remMinDiversity) {
        throw new Error("mandatory outcome diversity shortfall");
      }
      const remReq = BigInt(range.target.minima.distinctSeeds);
      if (remActual < remReq) {
        if (manifest.kind !== "development") {
          throw new Error("mandatory distinct seed shortfall");
        }
        expectedSeedShortfalls.push({
          scope: "remainder",
          lower: range.target.lower,
          upper: range.target.upper,
          required: remReq,
          actual: remActual,
        });
      }

      let wholeActual = 0n;
      for (const [payout, rows] of rowsByPayout.entries()) {
        if (payout >= range.target.lower && payout <= range.target.upper) {
          wholeActual += BigInt(rows.length);
        }
      }
      const wholeMinDiversity = BigInt(
        Math.max(
          range.target.rangeMinima.grids,
          range.target.rangeMinima.patterns,
          range.target.rangeMinima.experiences,
        ),
      );
      if (wholeActual < wholeMinDiversity) {
        throw new Error("mandatory outcome diversity shortfall");
      }
      const wholeReq = BigInt(range.target.rangeMinima.distinctSeeds);
      if (wholeActual < wholeReq) {
        if (manifest.kind !== "development") {
          throw new Error("mandatory distinct seed shortfall");
        }
        expectedSeedShortfalls.push({
          scope: "whole-range",
          lower: range.target.lower,
          upper: range.target.upper,
          required: wholeReq,
          actual: wholeActual,
        });
      }
    }
    if (
      expectedSeedShortfalls.length !== manifest.seedShortfalls.length ||
      expectedSeedShortfalls.some((exp, idx) => {
        const act = manifest.seedShortfalls[idx]!;
        return (
          exp.scope !== act.scope ||
          exp.lower !== act.lower ||
          exp.upper !== act.upper ||
          exp.required !== act.required ||
          exp.actual !== act.actual
        );
      })
    ) {
      throw new Error("inaccurate seed shortfall disclosure");
    }
  } catch (err) {
    throw new StageFailure(
      "distributionMath",
      err instanceof Error ? err.message : "distribution math mismatch",
    );
  }
  checks.distributionMath = {
    status: "pass",
    message: `Exact BigInt rational mass=1/1, hitRate, RTP, and ${payoutWeights.size} payout buckets verified`,
  };

  // Byte-exact supplement verification, then the visual kit
  let visualKit: VerifiedVisualKit | undefined;
  try {
    const verifiedSupplements: string[] = [];
    if (mathReportEntry !== undefined) {
      const expected = expectedMathReportBytes(manifest.odds, payoutWeights);
      if (!uint8ArraysEqual(mathReportEntry.rawBytes, expected)) {
        throw new Error(
          "optional file disagrees with verified data (math-report.json)",
        );
      }
      verifiedSupplements.push("math-report.json");
    }
    if (replayEvidenceEntry !== undefined) {
      const expected = expectedReplayEvidenceBytes(
        manifest.odds,
        checkpointSha256,
        coreEntries[3]!.sha256,
      );
      if (!uint8ArraysEqual(replayEvidenceEntry.rawBytes, expected)) {
        throw new Error(
          "optional file disagrees with verified data (replay-evidence.json)",
        );
      }
      verifiedSupplements.push("replay-evidence.json");
    }
    const results =
      verifiedSupplements.length === 0
        ? []
        : [`Byte-exact match verified for ${verifiedSupplements.join(", ")}`];
    if (visualKitEntry !== undefined) {
      visualKit = verifyKit(visualKitEntry, assetEntries, math.symbols, checks);
      results.push("Visual Kit verified");
    }
    checks.supplements =
      results.length === 0
        ? {
            status: "skipped",
            message: "No optional supplement files included in archive",
          }
        : { status: "pass", message: results.join("; ") };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "supplement verification failed";
    checks.supplements = { status: "fail", message };
    throw new StageFailure("supplements", message, { ...checks });
  }

  // Validate complete event ledger for every round
  let totalEventCount = 0;
  try {
    if (rounds.length !== pool.length) {
      throw new Error("events.ndjson round count disagrees with pool.ndjson");
    }
    const capSet = new Set<EventCapability>(math.requiredEventCapabilities);
    for (let i = 0; i < pool.length; i += 1) {
      totalEventCount += validateRunRound(
        rounds[i]!,
        pool[i]!,
        math,
        allocation,
        capSet,
        manifest.maximumReturn,
      );
    }
    if (totalEventCount !== manifest.odds.eventCount) {
      throw new Error("delivered eventCount disagrees with manifest");
    }
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "event ledger verification failed";
    checks.eventLedger = { status: "fail", message };
    throw new StageFailure("eventLedger", message, { ...checks });
  }
  checks.eventLedger = {
    status: "pass",
    message: `All ${rounds.length} rounds (${totalEventCount} events) verified for sequence, modePath, capabilities, awards, and running totals`,
  };

  return {
    archive: {
      kind: "run-package",
      version: manifest.version,
      packageKind: manifest.kind,
      origin: manifest.origin,
      math,
      allocation,
      settings,
      checkpoint,
      checkpointSha256,
      mathHash: manifest.mathHash,
      planHash,
      runHash,
      distributionHash,
      requiredEventCapabilities: math.requiredEventCapabilities,
      patternPins,
      diversityFits,
      seedShortfalls: manifest.seedShortfalls,
      supplements: manifest.supplements,
      maximumReturn: manifest.maximumReturn,
      payoutWeights,
      odds: manifest.odds,
      wager: math.wager,
      wagerMode: math.wagerMode,
      pool,
      rounds,
      files,
      ...(visualKit !== undefined && { visualKit }),
    },
    checks,
  };
}
