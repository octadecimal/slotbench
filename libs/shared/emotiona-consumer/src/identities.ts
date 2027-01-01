/**
 * Exact Rust-serialization-order JSON encoders, SHA-256 identity derivation,
 * canonical executable math parsing, archive version binding, and capability rules
 * matching `libs/emotiona/contract` and `libs/emotiona/export`.
 */

import {
  CanonicalJsonError,
  compareUtf8Bytes,
  encodeJsonString,
  parseCompactJsonArrayLine,
  type JsonArray,
  type JsonObject,
  type JsonValue,
} from "./canonical-json.js";
import { hasMarkerAction, parseMarkerGrid } from "./marker-collect.js";
import { parseReelShift } from "./reel-shift.js";
import { parseSymbolConversion } from "./symbol-conversion.js";
import { parseSymbolDrops } from "./symbol-drops.js";
import { isValidResolutionId, parseAmountU64 } from "./parse-helpers.js";
import { MAX_WAGER_COST, WAGER_UNITS, gcd, type Share } from "./rational.js";
import { sha256Hex } from "./sha256.js";
import type {
  Checkpoint,
  DiversityFamily,
  DiversityFit,
  DiversityFits,
  DiversityMinima,
  EventCapability,
  ExactTarget,
  FitPreferences,
  FrozenAllocation,
  FrozenRange,
  GenerationSettings,
  GridDimensions,
  GridLayout,
  MarkerCollect,
  MarkerGrid,
  MaximumReturnPolicy,
  MaximumReturnPolicyKind,
  MaximumReturnStats,
  ParsedMathSummary,
  PatternPins,
  RangeTarget,
  ReelShift,
  SymbolConversion,
  SymbolDrops,
  RetentionPolicy,
  RoundCounterConfig,
  RunSupplements,
  SnapshotIdentity,
  WagerMode,
} from "./types.js";

export const CORE_ARCHIVE_VERSION = 2;
export const SUPPLEMENTED_ARCHIVE_VERSION = 3;
export const MAXIMUM_RETURN_ARCHIVE_VERSION = 4;
export const REFINED_ARCHIVE_VERSION = 5;
export const FITTED_ARCHIVE_VERSION = 6;
export const FEATURE_ARCHIVE_VERSION = 7;
export const PER_BUCKET_ARCHIVE_VERSION = 8;
export const VISUAL_KIT_ARCHIVE_VERSION = 9;
export const ROUND_COUNTER_ARCHIVE_VERSION = 10;

export const MAX_CANONICAL_MATH_BYTES = 256 * 1024;
export const MAX_CANONICAL_MATH_BYTES_V8 = 1024 * 1024;

export const FAMILY_DECLARATION_ORDER: readonly DiversityFamily[] = [
  "symbols",
  "stacks",
  "multiline",
  "losing-grids",
  "features",
  "patterns",
  "experiences",
];

const GENERATION_VERSION = 1;

const PLAN_HASH_DOMAIN = "emotiona-lines-allocation-v1\0";
const RUN_HASH_DOMAIN = "emotiona-lines-generation-v1\0";
const REFINED_DIST_DOMAIN = "emotiona-lines-refined-distribution-v1\0";
const FITTED_DIST_DOMAIN = "emotiona-lines-fitted-distribution-v1\0";
const ROUND_COUNTER_PACKAGE_HASH_DOMAIN = "emotiona-round-counter-package-v1\0";

export function computeRoundCounterPackageHash(
  mathHash: string,
  stateTableBytes: Uint8Array,
  poolBytes: Uint8Array,
): string {
  const prefix = new TextEncoder().encode(
    `${ROUND_COUNTER_PACKAGE_HASH_DOMAIN}${mathHash}\0`,
  );
  const combined = new Uint8Array(
    prefix.length + stateTableBytes.length + 1 + poolBytes.length,
  );
  combined.set(prefix, 0);
  combined.set(stateTableBytes, prefix.length);
  combined[prefix.length + stateTableBytes.length] = 0;
  combined.set(poolBytes, prefix.length + stateTableBytes.length + 1);
  return sha256Hex(combined);
}

export function encodeShareRustOrder(share: Share): string {
  return `{"numerator":${encodeJsonString(share.numerator.toString())},"denominator":${encodeJsonString(share.denominator.toString())}}`;
}

function encodeDiversityMinimaRustOrder(minima: DiversityMinima): string {
  return `{"distinctSeeds":${minima.distinctSeeds},"grids":${minima.grids},"patterns":${minima.patterns},"experiences":${minima.experiences}}`;
}

function encodeSnapshotIdentityRustOrder(identity: SnapshotIdentity): string {
  return `{"mathHash":${encodeJsonString(identity.mathHash)},"roundVersion":${identity.roundVersion},"evaluatorVersion":${identity.evaluatorVersion},"streamVersion":${identity.streamVersion},"cap":${encodeJsonString(identity.cap.toString())}}`;
}

function encodeExactTargetRustOrder(exact: ExactTarget): string {
  return `{"payout":${encodeJsonString(exact.payout.toString())},"probability":${encodeShareRustOrder(exact.probability)},"minima":${encodeDiversityMinimaRustOrder(exact.minima)}}`;
}

function encodeRangeTargetRustOrder(target: RangeTarget): string {
  const mean =
    target.mean === null ? "null" : encodeShareRustOrder(target.mean);
  return `{"lower":${encodeJsonString(target.lower.toString())},"upper":${encodeJsonString(target.upper.toString())},"probability":${encodeShareRustOrder(target.probability)},"mean":${mean},"minima":${encodeDiversityMinimaRustOrder(target.minima)},"rangeMinima":${encodeDiversityMinimaRustOrder(target.rangeMinima)}}`;
}

function encodeFrozenRangeRustOrder(range: FrozenRange): string {
  const keys = range.allocatedKeys
    .map((k) => encodeJsonString(k.toString()))
    .join(",");
  return `{"target":${encodeRangeTargetRustOrder(range.target)},"allocatedKeys":[${keys}]}`;
}

export function encodeFrozenAllocationRustOrder(
  allocation: FrozenAllocation,
): string {
  const exacts = allocation.exacts.map(encodeExactTargetRustOrder).join(",");
  const ranges = allocation.ranges.map(encodeFrozenRangeRustOrder).join(",");
  return `{"version":${allocation.version},"identity":${encodeSnapshotIdentityRustOrder(allocation.identity)},"exacts":[${exacts}],"ranges":[${ranges}],"hitRate":${encodeShareRustOrder(allocation.hitRate)},"rtp":${encodeShareRustOrder(allocation.rtp)}}`;
}

export function encodeSettingsRustOrder(settings: GenerationSettings): string {
  const prefix = settings.seedPrefix.join(",");
  const policyField =
    settings.retentionPolicy === "global-limit"
      ? ""
      : `,"retentionPolicy":${encodeJsonString(settings.retentionPolicy)}`;
  return `{"seedPrefix":[${prefix}],"seedBudget":${settings.seedBudget},"evidenceSeeds":${settings.evidenceSeeds},"enumerationLimit":${settings.enumerationLimit},"maxRetained":${settings.maxRetained}${policyField}}`;
}

export function encodeMaximumReturnPolicyRustOrder(
  policy: MaximumReturnPolicy,
): string {
  return `{"version":${policy.version},"kind":${encodeJsonString(policy.kind)}}`;
}

export function encodeMaximumReturnStatsRustOrder(
  stats: MaximumReturnStats,
): string {
  const rawMax =
    stats.rawMaximum === null
      ? "null"
      : encodeJsonString(stats.rawMaximum.toString());
  const creditedMax =
    stats.creditedMaximum === null
      ? "null"
      : encodeJsonString(stats.creditedMaximum.toString());
  return `{"policy":${encodeMaximumReturnPolicyRustOrder(stats.policy)},"atOrAboveLimit":${stats.atOrAboveLimit},"overLimit":${stats.overLimit},"clipped":${stats.clipped},"excluded":${stats.excluded},"rawMaximum":${rawMax},"creditedMaximum":${creditedMax}}`;
}

export function encodeCheckpointRustOrder(checkpoint: Checkpoint): string {
  const ranges = checkpoint.ranges
    .map((r) => `{"start":${r.start},"end":${r.end}}`)
    .join(",");
  const ordinals = checkpoint.retainedOrdinals.join(",");
  const unclassifiedField =
    checkpoint.unclassifiedAttempts === 0
      ? ""
      : `,"unclassifiedAttempts":${checkpoint.unclassifiedAttempts}`;
  const unscanned = checkpoint.unscannedProbeFailures ?? 0;
  const unscannedField =
    unscanned === 0 ? "" : `,"unscannedProbeFailures":${unscanned}`;
  const maxReturnField =
    checkpoint.maximumReturn === undefined
      ? ""
      : `,"maximumReturn":${encodeMaximumReturnStatsRustOrder(checkpoint.maximumReturn)}`;
  return `{"runHash":${encodeJsonString(checkpoint.runHash)},"ranges":[${ranges}],"retainedOrdinals":[${ordinals}]${unclassifiedField}${unscannedField}${maxReturnField}}`;
}

function compareBigInt(a: bigint, b: bigint): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function encodePatternPinsRustOrder(pins: PatternPins): string {
  const outerKeys = [...pins.keys()].sort(compareBigInt);
  const outerParts: string[] = [];
  for (const amount of outerKeys) {
    const innerMap = pins.get(amount)!;
    const innerKeys = [...innerMap.keys()].sort(compareUtf8Bytes);
    const innerParts: string[] = [];
    for (const fp of innerKeys) {
      innerParts.push(`${encodeJsonString(fp)}:${innerMap.get(fp)!}`);
    }
    outerParts.push(
      `${encodeJsonString(amount.toString())}:{${innerParts.join(",")}}`,
    );
  }
  return `{${outerParts.join(",")}}`;
}

function encodeFitPreferencesRustOrder(prefs: FitPreferences): string {
  const priorityParts: string[] = [];
  for (const family of FAMILY_DECLARATION_ORDER) {
    const val = prefs.priorities.get(family);
    if (val !== undefined) {
      priorityParts.push(`${encodeJsonString(family)}:${val}`);
    }
  }
  const minimaKeys = [...prefs.experienceMinima.keys()].sort(compareUtf8Bytes);
  const minimaParts: string[] = [];
  for (const exp of minimaKeys) {
    minimaParts.push(
      `${encodeJsonString(exp)}:${prefs.experienceMinima.get(exp)!}`,
    );
  }
  return `{"priorities":{${priorityParts.join(",")}},"experienceMinima":{${minimaParts.join(",")}}}`;
}

function encodeDiversityFitRustOrder(fit: DiversityFit): string {
  const unitKeys = [...fit.units.keys()].sort((a, b) => a - b);
  const unitParts: string[] = [];
  for (const ordinal of unitKeys) {
    unitParts.push(
      `${encodeJsonString(String(ordinal))}:${fit.units.get(ordinal)!}`,
    );
  }
  return `{"preferences":${encodeFitPreferencesRustOrder(fit.preferences)},"units":{${unitParts.join(",")}}}`;
}

export function encodeDiversityFitsRustOrder(fits: DiversityFits): string {
  const outerKeys = [...fits.keys()].sort(compareBigInt);
  const parts: string[] = [];
  for (const amount of outerKeys) {
    parts.push(
      `${encodeJsonString(amount.toString())}:${encodeDiversityFitRustOrder(fits.get(amount)!)}`,
    );
  }
  return `{${parts.join(",")}}`;
}

export function computeMathHash(definitionBodyWithoutLF: Uint8Array): string {
  return sha256Hex(definitionBodyWithoutLF);
}

export function computePlanHash(allocation: FrozenAllocation): string {
  return sha256Hex(
    `${PLAN_HASH_DOMAIN}${encodeFrozenAllocationRustOrder(allocation)}`,
  );
}

export function computeRunHash(
  planHash: string,
  settings: GenerationSettings,
): string {
  return sha256Hex(
    `${RUN_HASH_DOMAIN}[${GENERATION_VERSION},${encodeJsonString(planHash)},${encodeSettingsRustOrder(settings)}]`,
  );
}

export function computeDistributionHash(
  runHash: string,
  patternPins: PatternPins,
  diversityFits: DiversityFits,
): string | undefined {
  if (diversityFits.size > 0) {
    return sha256Hex(
      `${FITTED_DIST_DOMAIN}[${encodeJsonString(runHash)},${encodePatternPinsRustOrder(patternPins)},${encodeDiversityFitsRustOrder(diversityFits)}]`,
    );
  }
  if (patternPins.size > 0) {
    return sha256Hex(
      `${REFINED_DIST_DOMAIN}[${encodeJsonString(runHash)},${encodePatternPinsRustOrder(patternPins)}]`,
    );
  }
  return undefined;
}

export function computeCheckpointSha256(checkpoint: Checkpoint): string {
  return sha256Hex(encodeCheckpointRustOrder(checkpoint));
}

export function expectedArchiveVersion(params: {
  readonly supplements: RunSupplements;
  readonly hasPatternPins: boolean;
  readonly hasDiversityFits: boolean;
  readonly hasMaximumReturn: boolean;
  readonly hasRequiredEventCapabilities: boolean;
  readonly retentionPolicy: RetentionPolicy;
}): number {
  if (params.supplements.visualKit) {
    return VISUAL_KIT_ARCHIVE_VERSION;
  }
  if (params.retentionPolicy === "per-bucket") {
    return PER_BUCKET_ARCHIVE_VERSION;
  }
  if (params.hasRequiredEventCapabilities) {
    return FEATURE_ARCHIVE_VERSION;
  }
  if (params.hasDiversityFits) {
    return FITTED_ARCHIVE_VERSION;
  }
  if (params.hasPatternPins) {
    return REFINED_ARCHIVE_VERSION;
  }
  if (params.hasMaximumReturn) {
    return MAXIMUM_RETURN_ARCHIVE_VERSION;
  }
  if (params.supplements.mathReport || params.supplements.replayEvidence) {
    return SUPPLEMENTED_ARCHIVE_VERSION;
  }
  return CORE_ARCHIVE_VERSION;
}

// ---------------------------------------------------------------------------
// v2-v9 Canonical Executable Math Parser (`definition.json`)
// ---------------------------------------------------------------------------

function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJsonArray(value: JsonValue | undefined): value is JsonArray {
  return Array.isArray(value);
}

function expectObject(value: JsonValue | undefined, label: string): JsonObject {
  if (!isJsonObject(value)) {
    throw new CanonicalJsonError(`expected object for ${label}`);
  }
  return value;
}

function expectArray(value: JsonValue | undefined, label: string): JsonArray {
  if (!isJsonArray(value)) {
    throw new CanonicalJsonError(`expected array for ${label}`);
  }
  return value;
}

function expectString(value: JsonValue | undefined, label: string): string {
  if (typeof value !== "string") {
    throw new CanonicalJsonError(`expected string for ${label}`);
  }
  return value;
}

function expectNumber(value: JsonValue | undefined, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new CanonicalJsonError(`expected integer for ${label}`);
  }
  return value;
}

const VALID_POLICY_KINDS = new Set<MaximumReturnPolicyKind>([
  "capped-continuation",
  "natural-limit",
  "pool-exclusion",
]);

export function parseMaximumReturnPolicy(
  raw: JsonValue | undefined,
): MaximumReturnPolicy {
  const obj = expectObject(raw, "maximumReturnPolicy");
  const keys = Object.keys(obj);
  if (
    keys.length !== 2 ||
    !Object.hasOwn(obj, "version") ||
    !Object.hasOwn(obj, "kind")
  ) {
    throw new CanonicalJsonError("invalid maximumReturnPolicy fields");
  }
  const version = expectNumber(obj["version"], "maximumReturnPolicy.version");
  const kind = expectString(obj["kind"], "maximumReturnPolicy.kind");
  if (
    version !== 1 ||
    !VALID_POLICY_KINDS.has(kind as MaximumReturnPolicyKind)
  ) {
    throw new CanonicalJsonError("unsupported maximum return policy");
  }
  return { version: 1, kind: kind as MaximumReturnPolicyKind };
}

function parseGridDimensions(raw: JsonValue | undefined): GridDimensions {
  const obj = expectObject(raw, "dimensions");
  const keys = Object.keys(obj);
  if (
    keys.length !== 2 ||
    !Object.hasOwn(obj, "reels") ||
    !Object.hasOwn(obj, "rows")
  ) {
    throw new CanonicalJsonError("invalid grid dimensions");
  }
  const reels = expectNumber(obj["reels"], "dimensions.reels");
  const rows = expectNumber(obj["rows"], "dimensions.rows");
  if (reels < 1 || reels > 8 || rows < 1 || rows > 8 || reels * rows > 64) {
    throw new CanonicalJsonError("invalid grid dimensions");
  }
  return { reels, rows };
}

function parseLayout(
  raw: JsonValue | undefined,
  dimensions: GridDimensions,
): GridLayout {
  const obj = expectObject(raw, "layout");
  const keys = Object.keys(obj);
  if (
    keys.length !== 2 ||
    !Object.hasOwn(obj, "heights") ||
    !Object.hasOwn(obj, "inactive")
  ) {
    throw new CanonicalJsonError("invalid layout fields");
  }
  const heightsArr = expectArray(obj["heights"], "layout.heights");
  if (heightsArr.length !== dimensions.reels) {
    throw new CanonicalJsonError("layout heights must match grid dimensions");
  }
  const heights: number[] = [];
  for (const h of heightsArr) {
    const n = expectNumber(h, "layout.heights[]");
    if (n < 1 || n > dimensions.rows) {
      throw new CanonicalJsonError("invalid layout height");
    }
    heights.push(n);
  }
  const inactiveArr = expectArray(obj["inactive"], "layout.inactive");
  const inactive: [number, number][] = [];
  for (const cell of inactiveArr) {
    const pair = expectArray(cell, "layout.inactive[]");
    if (pair.length !== 2) {
      throw new CanonicalJsonError("invalid inactive cell");
    }
    const reel = expectNumber(pair[0], "layout.inactive.reel");
    const row = expectNumber(pair[1], "layout.inactive.row");
    if (
      reel < 0 ||
      reel >= dimensions.reels ||
      row < 0 ||
      row >= heights[reel]!
    ) {
      throw new CanonicalJsonError("inactive cell outside layout");
    }
    inactive.push([reel, row]);
  }
  return { heights, inactive };
}

function activeCellCount(
  { reels, rows }: GridDimensions,
  layout: GridLayout | undefined,
): number {
  if (!layout) return reels * rows;
  const cells = layout.heights.reduce((sum, height) => sum + height, 0);
  return cells - layout.inactive.length;
}

function winRulesHasTopology(winRules: JsonObject): boolean {
  const rules = expectArray(winRules["rules"], "winRules.rules");
  for (const item of rules) {
    const rule = expectObject(item, "winRules.rules[]");
    const kind = expectString(rule["kind"], "winRules.rules[].kind");
    if (kind === "ways" || kind === "pattern" || kind === "cluster") {
      return true;
    }
  }
  return false;
}

const MAX_INDEPENDENT_WEIGHT = 60;
const MAX_SYMBOLS = 128;

/** Parse one mode's nonempty, strictly sorted symbol IDs. */
function parseModeSymbols(
  raw: JsonValue | undefined,
  label: string,
): readonly string[] {
  const symbols = expectArray(raw, label).map((s) =>
    expectString(s, `${label}[]`),
  );
  if (symbols.length === 0) {
    throw new CanonicalJsonError("canonical math requires symbols");
  }
  if (symbols.length > MAX_SYMBOLS) {
    throw new CanonicalJsonError("canonical math has too many symbols");
  }
  symbols.forEach((symbol, i) => {
    if (!isValidResolutionId(symbol)) {
      throw new CanonicalJsonError("invalid math ID");
    }
    if (i > 0 && compareUtf8Bytes(symbols[i - 1]!, symbol) >= 0) {
      throw new CanonicalJsonError("unordered or duplicate canonical symbols");
    }
  });
  return symbols;
}

/** Symbols that any mode can draw, including feature-only ones. */
function unionSymbols(modes: readonly (readonly string[])[]): string[] {
  return [...new Set(modes.flat())].sort(compareUtf8Bytes);
}

function parseLinesMathInner(arr: JsonArray): {
  readonly evaluatorVersion: number;
  readonly streamVersion: number;
  readonly modeId: string;
  readonly symbols: readonly string[];
} {
  if (arr.length !== 10) {
    throw new CanonicalJsonError("invalid emotiona-lines-math tuple");
  }
  const tag = expectString(arr[0], "tag");
  const version = expectNumber(arr[1], "version");
  const defVersion = expectNumber(arr[2], "definitionVersion");
  const evaluatorVersion = expectNumber(arr[3], "evaluatorVersion");
  const streamVersion = expectNumber(arr[4], "streamVersion");
  const modeId = expectString(arr[5], "modeId");
  if (
    tag !== "emotiona-lines-math" ||
    version !== 1 ||
    defVersion !== 1 ||
    streamVersion !== 1 ||
    (evaluatorVersion !== 1 && evaluatorVersion !== 3)
  ) {
    throw new CanonicalJsonError("unsupported canonical math version");
  }
  if (!isValidResolutionId(modeId)) {
    throw new CanonicalJsonError("invalid math ID");
  }
  const symbols = parseModeSymbols(arr[6], "symbols");
  const symbolSet = new Set(symbols);

  // arr[7]: cyclic strips (evaluatorVersion === 1) or { independentWeights } (evaluatorVersion === 3)
  const source = arr[7];
  if (isJsonArray(source)) {
    if (evaluatorVersion !== 1) {
      throw new CanonicalJsonError(
        "evaluatorVersion disagrees with cyclic strip source",
      );
    }
    if (source.length !== 5) {
      throw new CanonicalJsonError("invalid cyclic strips count");
    }
    for (let r = 0; r < 5; r += 1) {
      const strip = expectArray(source[r], `strips[${r}]`);
      if (strip.length === 0) {
        throw new CanonicalJsonError("invalid empty strip");
      }
      for (let s = 0; s < strip.length; s += 1) {
        const sym = expectString(strip[s], `strips[${r}][${s}]`);
        if (!symbolSet.has(sym)) {
          throw new CanonicalJsonError("strip references unknown symbol");
        }
      }
    }
  } else if (isJsonObject(source)) {
    if (evaluatorVersion !== 3) {
      throw new CanonicalJsonError(
        "evaluatorVersion disagrees with independentWeights source",
      );
    }
    const sourceKeys = Object.keys(source);
    if (
      sourceKeys.length !== 1 ||
      !Object.hasOwn(source, "independentWeights")
    ) {
      throw new CanonicalJsonError("invalid independent source object");
    }
    const weightsArr = expectArray(
      source["independentWeights"],
      "independentWeights",
    );
    if (weightsArr.length === 0) {
      throw new CanonicalJsonError("invalid empty independentWeights");
    }
    let prevSym: string | undefined;
    let divisor = 0n;
    for (let i = 0; i < weightsArr.length; i += 1) {
      const pair = expectArray(weightsArr[i], `independentWeights[${i}]`);
      if (pair.length !== 2) {
        throw new CanonicalJsonError("invalid independent weight tuple");
      }
      const sym = expectString(pair[0], `independentWeights[${i}][0]`);
      const w = expectNumber(pair[1], `independentWeights[${i}][1]`);
      if (
        !symbolSet.has(sym) ||
        w < 1 ||
        w > MAX_INDEPENDENT_WEIGHT ||
        (prevSym !== undefined && compareUtf8Bytes(prevSym, sym) >= 0)
      ) {
        throw new CanonicalJsonError("invalid independent weights");
      }
      prevSym = sym;
      divisor = gcd(divisor, BigInt(w));
    }
    if (divisor !== 1n) {
      throw new CanonicalJsonError("noncanonical independent weights");
    }
  } else {
    throw new CanonicalJsonError("invalid canonical math source");
  }

  // arr[8]: lines [[lineId, [r0, r1, r2, r3, r4]], ...]
  const linesArr = expectArray(arr[8], "lines");
  const lineGeometries = new Set<string>();
  let prevLineId: string | undefined;
  for (let i = 0; i < linesArr.length; i += 1) {
    const pair = expectArray(linesArr[i], `lines[${i}]`);
    if (pair.length !== 2) {
      throw new CanonicalJsonError("invalid line tuple");
    }
    const lineId = expectString(pair[0], `lines[${i}][0]`);
    if (
      !isValidResolutionId(lineId) ||
      (prevLineId !== undefined && compareUtf8Bytes(prevLineId, lineId) >= 0)
    ) {
      throw new CanonicalJsonError("invalid or unordered line ID");
    }
    prevLineId = lineId;
    const rowsArr = expectArray(pair[1], `lines[${i}][1]`);
    if (rowsArr.length !== 5) {
      throw new CanonicalJsonError("invalid line geometry");
    }
    const rows: number[] = [];
    for (let r = 0; r < 5; r += 1) {
      const row = expectNumber(rowsArr[r], `lines[${i}][1][${r}]`);
      if (row < 0 || row >= 3) {
        throw new CanonicalJsonError("invalid line row index");
      }
      rows.push(row);
    }
    const geomKey = rows.join(",");
    if (lineGeometries.has(geomKey)) {
      throw new CanonicalJsonError("duplicate line geometry");
    }
    lineGeometries.add(geomKey);
  }

  // arr[9]: awards [[symbolId, count, amount], ...]
  const awardsArr = expectArray(arr[9], "awards");
  let prevAwardSym: string | undefined;
  let prevAwardCount: number | undefined;
  for (let i = 0; i < awardsArr.length; i += 1) {
    const tuple = expectArray(awardsArr[i], `awards[${i}]`);
    if (tuple.length !== 3) {
      throw new CanonicalJsonError("invalid award tuple");
    }
    const sym = expectString(tuple[0], `awards[${i}][0]`);
    const count = expectNumber(tuple[1], `awards[${i}][1]`);
    let amount: bigint;
    try {
      amount = parseAmountU64(tuple[2], `awards[${i}][2]`);
    } catch (err) {
      throw new CanonicalJsonError(
        err instanceof Error ? err.message : "invalid award amount",
      );
    }
    if (!symbolSet.has(sym) || count < 1 || count > 5 || amount <= 0n) {
      throw new CanonicalJsonError("invalid award entry");
    }
    if (prevAwardSym !== undefined) {
      const cmp = compareUtf8Bytes(prevAwardSym, sym);
      if (cmp > 0 || (cmp === 0 && count <= prevAwardCount!)) {
        throw new CanonicalJsonError("unordered or duplicate awards");
      }
    }
    prevAwardSym = sym;
    prevAwardCount = count;
  }

  return { evaluatorVersion, streamVersion, modeId, symbols };
}

function parseWinRulesMathInner(arr: JsonArray): {
  readonly evaluatorVersion: number;
  readonly streamVersion: number;
  readonly modeId: string;
  readonly symbols: readonly string[];
  readonly layout: GridLayout | undefined;
} {
  if (arr.length !== 4) {
    throw new CanonicalJsonError("invalid emotiona-win-rules-math tuple");
  }
  const tag = expectString(arr[0], "tag");
  const evaluatorVersion = expectNumber(arr[1], "evaluatorVersion");
  const baseArr = expectArray(arr[2], "win-rules base");
  const winRulesObj = expectObject(arr[3], "winRules");
  if (tag !== "emotiona-win-rules-math") {
    throw new CanonicalJsonError("invalid win-rules math tag");
  }
  const base = parseLinesMathInner(baseArr);
  const layout = Object.hasOwn(winRulesObj, "layout")
    ? parseLayout(winRulesObj["layout"], { reels: 5, rows: 3 })
    : undefined;
  const expectedEval = layout !== undefined ? 6 : 4;
  if (evaluatorVersion !== expectedEval) {
    throw new CanonicalJsonError("unsupported Win Rules math version");
  }
  return {
    evaluatorVersion,
    streamVersion: base.streamVersion,
    modeId: base.modeId,
    symbols: base.symbols,
    layout,
  };
}

export function parseWagerMode(
  raw: JsonValue | undefined,
  label = "wagerMode",
): WagerMode {
  const obj = expectObject(raw, label);
  const kind = expectString(obj["kind"], `${label}.kind`);
  const id = expectString(obj["id"], `${label}.id`);
  if (!isValidResolutionId(id)) {
    throw new CanonicalJsonError("invalid wager mode ID");
  }
  let cost: bigint;
  try {
    cost = parseAmountU64(obj["cost"], `${label}.cost`);
  } catch (err) {
    throw new CanonicalJsonError(
      err instanceof Error ? err.message : "invalid wager mode cost",
    );
  }
  if (cost < WAGER_UNITS || cost > MAX_WAGER_COST) {
    throw new CanonicalJsonError(
      "wager mode cost must be between 1x and 10000x base wager",
    );
  }
  const keys = Object.keys(obj);
  if (kind === "ante-bet") {
    if (
      keys.length !== 3 ||
      !Object.hasOwn(obj, "kind") ||
      !Object.hasOwn(obj, "id") ||
      !Object.hasOwn(obj, "cost")
    ) {
      throw new CanonicalJsonError("invalid ante-bet wagerMode fields");
    }
    return { kind: "ante-bet", id, cost };
  }
  if (kind === "buy-bonus") {
    if (
      keys.length !== 4 ||
      !Object.hasOwn(obj, "kind") ||
      !Object.hasOwn(obj, "id") ||
      !Object.hasOwn(obj, "cost") ||
      !Object.hasOwn(obj, "featureModeId")
    ) {
      throw new CanonicalJsonError("invalid buy-bonus wagerMode fields");
    }
    const featureModeId = expectString(
      obj["featureModeId"],
      `${label}.featureModeId`,
    );
    if (!isValidResolutionId(featureModeId)) {
      throw new CanonicalJsonError("invalid Buy Bonus featureModeId");
    }
    return { kind: "buy-bonus", id, cost, featureModeId };
  }
  throw new CanonicalJsonError(`unsupported wager mode kind: ${kind}`);
}

export function wagerModesEqual(
  a: WagerMode | undefined,
  b: WagerMode | undefined,
): boolean {
  if (a === undefined && b === undefined) {
    return true;
  }
  if (a === undefined || b === undefined) {
    return false;
  }
  if (a.kind !== b.kind || a.id !== b.id || a.cost !== b.cost) {
    return false;
  }
  if (a.kind === "buy-bonus" && b.kind === "buy-bonus") {
    return a.featureModeId === b.featureModeId;
  }
  return true;
}

/** The base mode's optional cascade multipliers: one to nine steps that never decrease. */
function parseCascadeMultipliers(
  raw: JsonValue | undefined,
): readonly number[] | undefined {
  if (!isJsonObject(raw) || !Object.hasOwn(raw, "cascadeMultipliers")) {
    return undefined;
  }
  const list = expectArray(
    raw["cascadeMultipliers"],
    "gridEffects.cascadeMultipliers",
  );
  if (raw["repeat"] !== "cascade" || list.length < 1 || list.length > 9) {
    throw new CanonicalJsonError("invalid cascade multipliers");
  }
  let previous = 1;
  return list.map((item) => {
    const factor = expectNumber(item, "gridEffects.cascadeMultipliers");
    if (!Number.isInteger(factor) || factor < previous || factor > 0xffffffff) {
      throw new CanonicalJsonError("invalid cascade multipliers");
    }
    previous = factor;
    return factor;
  });
}

function gridEffectsHasUntilNoWin(raw: JsonValue | undefined): boolean {
  if (!isJsonObject(raw)) return false;
  return raw["untilNoWin"] === true;
}

function parseRoundCounterConfig(
  raw: JsonValue | undefined,
  baseSymbols: readonly string[],
): RoundCounterConfig {
  const obj = expectObject(raw, "gridEffects.roundCounter");
  const keys = Object.keys(obj);
  if (
    keys.length !== 3 ||
    !Object.hasOwn(obj, "markerSymbolId") ||
    !Object.hasOwn(obj, "wildSymbolId") ||
    !Object.hasOwn(obj, "threshold")
  ) {
    throw new CanonicalJsonError("invalid roundCounter fields");
  }
  const markerSymbolId = expectString(
    obj["markerSymbolId"],
    "roundCounter.markerSymbolId",
  );
  const wildSymbolId = expectString(
    obj["wildSymbolId"],
    "roundCounter.wildSymbolId",
  );
  const threshold = expectNumber(obj["threshold"], "roundCounter.threshold");
  if (
    threshold !== 7 ||
    !isValidResolutionId(markerSymbolId) ||
    !isValidResolutionId(wildSymbolId) ||
    markerSymbolId === wildSymbolId ||
    !baseSymbols.includes(markerSymbolId) ||
    !baseSymbols.includes(wildSymbolId)
  ) {
    throw new CanonicalJsonError("invalid roundCounter configuration");
  }
  return { markerSymbolId, wildSymbolId, threshold };
}

function parseComposedMathInner(arr: JsonArray): {
  readonly evaluatorVersion: 8;
  readonly streamVersion: number;
  readonly dimensions: GridDimensions;
  readonly layout: GridLayout | undefined;
  readonly baseModeId: string;
  readonly modeIds: readonly string[];
  readonly symbols: readonly string[];
  readonly wagerMode: WagerMode | undefined;
  readonly wager: bigint;
  readonly hasUntilNoWin: boolean;
  readonly roundCounter: RoundCounterConfig | undefined;
  readonly cascadeMultipliers: readonly number[] | undefined;
  readonly markerCollects: readonly MarkerCollect[] | undefined;
  readonly markerGrid: MarkerGrid | undefined;
  readonly reelShift: ReelShift | undefined;
  readonly symbolDrops: SymbolDrops | undefined;
  readonly symbolConversion: SymbolConversion | undefined;
  readonly requiredEventCapabilities: readonly EventCapability[];
} {
  if (arr.length !== 8 && arr.length !== 9) {
    throw new CanonicalJsonError("invalid emotiona-composed-math tuple");
  }
  const tag = expectString(arr[0], "tag");
  const evaluatorVersion = expectNumber(arr[1], "evaluatorVersion");
  const streamVersion = expectNumber(arr[2], "streamVersion");
  if (
    tag !== "emotiona-composed-math" ||
    evaluatorVersion !== 8 ||
    streamVersion !== 1
  ) {
    throw new CanonicalJsonError("unsupported composed math version");
  }
  const dimensions = parseGridDimensions(arr[3]);
  const layout = arr[4] === null ? undefined : parseLayout(arr[4], dimensions);
  const baseTuple = expectArray(arr[5], "composed.base");
  if (baseTuple.length !== 7) {
    throw new CanonicalJsonError("invalid composed base tuple");
  }
  const baseModeId = expectString(baseTuple[0], "composed.base.modeId");
  if (!isValidResolutionId(baseModeId)) {
    throw new CanonicalJsonError("invalid composed base modeId");
  }
  const modeSymbols = [parseModeSymbols(baseTuple[1], "composed.base.symbols")];
  const baseWinRules = expectObject(baseTuple[5], "composed.base.winRules");
  const baseGridEffects = baseTuple[6];
  const baseHasTopology = winRulesHasTopology(baseWinRules);
  const baseHasGridEffects =
    baseGridEffects !== null && baseGridEffects !== undefined;
  const baseHasUntilNoWin = gridEffectsHasUntilNoWin(baseGridEffects);
  const cascadeMultipliers = parseCascadeMultipliers(baseGridEffects);
  const baseSymbols = modeSymbols[0]!;
  const reelShift =
    isJsonObject(baseGridEffects) && Object.hasOwn(baseGridEffects, "reelShift")
      ? parseReelShift(
          baseGridEffects,
          baseTuple[2],
          baseSymbols,
          dimensions,
          layout,
        )
      : undefined;
  const symbolDrops =
    isJsonObject(baseGridEffects) &&
    Object.hasOwn(baseGridEffects, "symbolDrops")
      ? parseSymbolDrops(
          {
            symbols: baseSymbols,
            source: baseTuple[2],
            lines: baseTuple[3],
            awards: baseTuple[4],
            winRules: baseWinRules,
            gridEffects: baseGridEffects,
          },
          dimensions,
          layout,
        )
      : undefined;
  const markerGrid = parseMarkerGrid(
    baseGridEffects,
    baseSymbols,
    dimensions,
    layout,
  );
  const markerCollects = markerGrid?.actions.flatMap(
    ({ id, marker, values }) =>
      marker === undefined || values === undefined
        ? []
        : [{ action: id, marker, values }],
  );
  let roundCounter: RoundCounterConfig | undefined;
  if (
    isJsonObject(baseGridEffects) &&
    Object.hasOwn(baseGridEffects, "roundCounter")
  ) {
    const rawRc = baseGridEffects["roundCounter"];
    if (rawRc !== null && rawRc !== undefined) {
      roundCounter = parseRoundCounterConfig(rawRc, baseSymbols);
    }
  }

  const featureOverrides = expectArray(arr[6], "composed.featureOverrides");
  const modeIds: string[] = [baseModeId];
  const featureModeIds: string[] = [];
  let featureHasTopology = false;
  let featureHasGridEffects = false;
  let featureHasUntilNoWin = false;
  const overrideSymbols = new Map<string, readonly string[]>();

  let prevOverrideModeId: string | undefined;
  for (const item of featureOverrides) {
    const pair = expectArray(item, "featureOverride");
    if (pair.length !== 2) {
      throw new CanonicalJsonError("invalid feature override tuple");
    }
    const modeId = expectString(pair[0], "featureOverride.modeId");
    if (!isValidResolutionId(modeId) || modeId === baseModeId) {
      throw new CanonicalJsonError("invalid feature mode ID");
    }
    if (
      prevOverrideModeId !== undefined &&
      compareUtf8Bytes(prevOverrideModeId, modeId) >= 0
    ) {
      throw new CanonicalJsonError("unordered or duplicate feature modes");
    }
    prevOverrideModeId = modeId;
    const sparse = expectObject(pair[1], "featureOverride.sparse");
    modeIds.push(modeId);
    featureModeIds.push(modeId);
    if (Object.hasOwn(sparse, "symbols")) {
      const symbols = parseModeSymbols(
        sparse["symbols"],
        "featureOverride.symbols",
      );
      modeSymbols.push(symbols);
      overrideSymbols.set(modeId, symbols);
    }

    const featWinRulesTopology =
      Object.hasOwn(sparse, "winRules") && sparse["winRules"] !== undefined
        ? winRulesHasTopology(expectObject(sparse["winRules"], "winRules"))
        : baseHasTopology;
    if (featWinRulesTopology) {
      featureHasTopology = true;
    }

    const featHasGridEffects = Object.hasOwn(sparse, "gridEffects")
      ? sparse["gridEffects"] !== null && sparse["gridEffects"] !== undefined
      : baseHasGridEffects;
    if (featHasGridEffects) {
      featureHasGridEffects = true;
    }
    const override = sparse["gridEffects"];
    if (isJsonObject(override) && Object.hasOwn(override, "reelShift")) {
      throw new CanonicalJsonError(
        "reel shift is allowed only in the base mode",
      );
    }
    if (isJsonObject(override) && Object.hasOwn(override, "symbolDrops")) {
      throw new CanonicalJsonError(
        "symbol drops are allowed only in the base mode",
      );
    }
    if (hasMarkerAction(override)) {
      throw new CanonicalJsonError("a marker condition excludes features");
    }
    if (
      isJsonObject(override) &&
      Object.hasOwn(override, "cascadeMultipliers")
    ) {
      throw new CanonicalJsonError(
        "cascade multipliers belong to the base mode only",
      );
    }
    const featHasUntilNoWin = Object.hasOwn(sparse, "gridEffects")
      ? gridEffectsHasUntilNoWin(sparse["gridEffects"])
      : baseHasUntilNoWin;
    if (featHasUntilNoWin) {
      featureHasUntilNoWin = true;
    }
  }

  const features = expectArray(arr[7], "composed.features");
  const hasFeatures = features.length > 0;
  let hasLockedCoins = false;
  let symbolConversion: SymbolConversion | undefined;
  const featureConfigModeIds: string[] = [];
  for (const item of features) {
    const feat = expectObject(item, "feature");
    featureConfigModeIds.push(expectString(feat["modeId"], "feature.modeId"));
    const behavior = expectObject(feat["behavior"], "feature.behavior");
    const kind = expectString(behavior["kind"], "feature.behavior.kind");
    if (kind === "reset") {
      hasLockedCoins = true;
    } else if (kind === "symbol-conversion") {
      if (
        features.length !== 1 ||
        baseHasGridEffects ||
        featureHasGridEffects ||
        arr.length === 9
      ) {
        throw new CanonicalJsonError(
          "symbol conversion excludes other features, wagers and grid effects",
        );
      }
      symbolConversion = parseSymbolConversion(feat, {
        baseModeId,
        baseSymbols,
        featureModeIds,
        modeSymbols: overrideSymbols,
        activeCells: activeCellCount(dimensions, layout),
      });
    } else if (kind !== "additive") {
      throw new CanonicalJsonError("unsupported feature behavior kind");
    }
  }

  const wagerMode =
    arr.length === 9 ? parseWagerMode(arr[8], "composed.wagerMode") : undefined;
  if (wagerMode !== undefined) {
    if (wagerMode.kind === "ante-bet") {
      if (wagerMode.id !== baseModeId) {
        throw new CanonicalJsonError(
          "Ante Bet wagerMode id must match base modeId",
        );
      }
    } else {
      if (
        featureConfigModeIds.length !== 1 ||
        featureConfigModeIds[0] !== wagerMode.featureModeId ||
        featureModeIds.length !== 1 ||
        featureModeIds[0] !== wagerMode.featureModeId
      ) {
        throw new CanonicalJsonError(
          "Buy Bonus requires exactly one feature matching featureModeId",
        );
      }
    }
  }

  if (wagerMode !== undefined && cascadeMultipliers !== undefined) {
    throw new CanonicalJsonError(
      "cascade multipliers cannot be used with an alternate wager",
    );
  }

  if (
    markerCollects !== undefined &&
    (hasFeatures || featureOverrides.length > 0 || wagerMode !== undefined)
  ) {
    throw new CanonicalJsonError(
      "a marker condition excludes features and alternate wagers",
    );
  }
  if (
    reelShift !== undefined &&
    (hasFeatures || featureOverrides.length > 0 || wagerMode !== undefined)
  ) {
    throw new CanonicalJsonError(
      "reel shift excludes features and alternate wagers",
    );
  }

  if (
    symbolDrops !== undefined &&
    (hasFeatures || featureOverrides.length > 0 || wagerMode !== undefined)
  ) {
    throw new CanonicalJsonError(
      "symbol drops exclude features and alternate wagers",
    );
  }

  const isBuyBonus = wagerMode?.kind === "buy-bonus";
  const hasTopology =
    layout !== undefined ||
    (!isBuyBonus && baseHasTopology) ||
    featureHasTopology;
  const hasGridEffects =
    (!isBuyBonus && baseHasGridEffects) || featureHasGridEffects;
  const hasUntilNoWin =
    (!isBuyBonus && baseHasUntilNoWin) || featureHasUntilNoWin;

  const capabilities: EventCapability[] = [];
  if (hasFeatures) {
    capabilities.push("feature-transitions", "scoped-variables");
  } else if (roundCounter !== undefined || cascadeMultipliers !== undefined) {
    capabilities.push("scoped-variables");
  }
  if (hasTopology) {
    capabilities.push("topology-win-rules");
  }
  if (hasGridEffects || symbolConversion !== undefined) {
    capabilities.push("grid-transformations");
  }
  if (hasLockedCoins) {
    capabilities.push("locked-coins");
  }
  if (wagerMode !== undefined) {
    capabilities.push("alternate-wager");
  }
  if (roundCounter !== undefined) {
    capabilities.push("round-counter");
  }
  if (markerCollects !== undefined) {
    capabilities.push("scaled-collect");
  }
  if (reelShift !== undefined) capabilities.push("reel-shift");
  if (symbolDrops !== undefined) capabilities.push("symbol-drops");
  if (symbolConversion !== undefined) capabilities.push("symbol-conversion");

  return {
    evaluatorVersion: 8,
    streamVersion,
    dimensions,
    layout,
    baseModeId,
    modeIds,
    symbols: unionSymbols(modeSymbols),
    wagerMode,
    wager: wagerMode?.cost ?? WAGER_UNITS,
    hasUntilNoWin,
    roundCounter,
    cascadeMultipliers,
    markerCollects,
    markerGrid,
    reelShift,
    symbolDrops,
    symbolConversion,
    requiredEventCapabilities: capabilities,
  };
}

/**
 * Parse and validate `v2`–`v9` `definition.json` bytes (including trailing `\n`),
 * enforcing Evaluator 8 vs non-Evaluator-8 byte caps, computing `mathHash`,
 * and deriving `requiredEventCapabilities` and `maximumReturnPolicy`.
 */
export function parseCanonicalRunMath(bytes: Uint8Array): ParsedMathSummary {
  const { rawBody, value: rootArr } = parseCompactJsonArrayLine(bytes);
  if (rawBody.length > MAX_CANONICAL_MATH_BYTES_V8) {
    throw new CanonicalJsonError("canonical math exceeds byte limit");
  }
  if (rootArr.length < 2) {
    throw new CanonicalJsonError("invalid canonical math array");
  }
  const rootTag = expectString(rootArr[0], "canonical math tag");
  const mathHash = computeMathHash(rawBody);

  let innerArr = rootArr;
  let maximumReturnPolicy: MaximumReturnPolicy | undefined;
  if (rootTag === "emotiona-maximum-return-math") {
    if (rootArr.length !== 3) {
      throw new CanonicalJsonError("invalid maximum-return math wrapper");
    }
    innerArr = expectArray(rootArr[1], "maximum-return base");
    if (innerArr.length > 0 && innerArr[0] === "emotiona-maximum-return-math") {
      throw new CanonicalJsonError("nested maximum return policy");
    }
    maximumReturnPolicy = parseMaximumReturnPolicy(rootArr[2]);
  }

  const innerTag = expectString(innerArr[0], "inner math tag");
  const isComposed = innerTag === "emotiona-composed-math";
  const byteLimit = isComposed
    ? MAX_CANONICAL_MATH_BYTES_V8
    : MAX_CANONICAL_MATH_BYTES;
  if (rawBody.length > byteLimit) {
    throw new CanonicalJsonError("canonical math exceeds byte limit");
  }

  if (innerTag === "emotiona-composed-math") {
    const parsed = parseComposedMathInner(innerArr);
    return {
      tag: rootTag,
      evaluatorVersion: parsed.evaluatorVersion,
      streamVersion: parsed.streamVersion,
      isComposed: true,
      baseModeId: parsed.baseModeId,
      modeIds: parsed.modeIds,
      symbols: parsed.symbols,
      dimensions: parsed.dimensions,
      layout: parsed.layout,
      maximumReturnPolicy,
      wagerMode: parsed.wagerMode,
      wager: parsed.wager,
      hasUntilNoWin: parsed.hasUntilNoWin,
      roundCounter: parsed.roundCounter,
      cascadeMultipliers: parsed.cascadeMultipliers,
      markerCollects: parsed.markerCollects,
      markerGrid: parsed.markerGrid,
      ...(parsed.reelShift && { reelShift: parsed.reelShift }),
      ...(parsed.symbolDrops && { symbolDrops: parsed.symbolDrops }),
      ...(parsed.symbolConversion && {
        symbolConversion: parsed.symbolConversion,
      }),
      requiredEventCapabilities: parsed.requiredEventCapabilities,
      mathHash,
    };
  }

  if (innerTag === "emotiona-grid-effects-math") {
    if (innerArr.length !== 4) {
      throw new CanonicalJsonError("invalid grid-effects math tuple");
    }
    const version = expectNumber(innerArr[1], "grid-effects version");
    if (version !== 7) {
      throw new CanonicalJsonError("unsupported grid effects math version");
    }
    const base = parseWinRulesMathInner(
      expectArray(innerArr[2], "grid-effects base"),
    );
    expectObject(innerArr[3], "grid-effects config");
    return {
      tag: rootTag,
      evaluatorVersion: 7,
      streamVersion: base.streamVersion,
      isComposed: false,
      baseModeId: base.modeId,
      modeIds: [base.modeId],
      symbols: base.symbols,
      dimensions: { reels: 5, rows: 3 },
      layout: base.layout,
      maximumReturnPolicy,
      wagerMode: undefined,
      wager: WAGER_UNITS,
      requiredEventCapabilities: ["topology-win-rules", "grid-transformations"],
      mathHash,
    };
  }

  if (innerTag === "emotiona-free-spins-math") {
    if (innerArr.length !== 5) {
      throw new CanonicalJsonError("invalid free-spins math tuple");
    }
    const version = expectNumber(innerArr[1], "free-spins version");
    if (version !== 5) {
      throw new CanonicalJsonError("unsupported Free Spins math version");
    }
    const base = parseWinRulesMathInner(
      expectArray(innerArr[2], "free-spins base"),
    );
    if (base.evaluatorVersion !== 4) {
      throw new CanonicalJsonError("Free Spins require evaluator 4 Win Rules");
    }
    const feature = parseLinesMathInner(
      expectArray(innerArr[3], "free-spins feature"),
    );
    if (feature.modeId === base.modeId) {
      throw new CanonicalJsonError(
        "Free Spins feature modeId must differ from base modeId",
      );
    }
    expectObject(innerArr[4], "free-spins config");
    return {
      tag: rootTag,
      evaluatorVersion: 5,
      streamVersion: base.streamVersion,
      isComposed: false,
      baseModeId: base.modeId,
      modeIds: [base.modeId, feature.modeId],
      symbols: unionSymbols([base.symbols, feature.symbols]),
      dimensions: { reels: 5, rows: 3 },
      layout: undefined,
      maximumReturnPolicy,
      wagerMode: undefined,
      wager: WAGER_UNITS,
      requiredEventCapabilities: ["feature-transitions", "scoped-variables"],
      mathHash,
    };
  }

  if (innerTag === "emotiona-win-rules-math") {
    const parsed = parseWinRulesMathInner(innerArr);
    return {
      tag: rootTag,
      evaluatorVersion: parsed.evaluatorVersion,
      streamVersion: parsed.streamVersion,
      isComposed: false,
      baseModeId: parsed.modeId,
      modeIds: [parsed.modeId],
      symbols: parsed.symbols,
      dimensions: { reels: 5, rows: 3 },
      layout: parsed.layout,
      maximumReturnPolicy,
      wagerMode: undefined,
      wager: WAGER_UNITS,
      requiredEventCapabilities:
        parsed.evaluatorVersion === 6 ? ["topology-win-rules"] : [],
      mathHash,
    };
  }

  if (innerTag === "emotiona-lines-math") {
    const parsed = parseLinesMathInner(innerArr);
    return {
      tag: rootTag,
      evaluatorVersion: parsed.evaluatorVersion,
      streamVersion: parsed.streamVersion,
      isComposed: false,
      baseModeId: parsed.modeId,
      modeIds: [parsed.modeId],
      symbols: parsed.symbols,
      dimensions: { reels: 5, rows: 3 },
      layout: undefined,
      maximumReturnPolicy,
      wagerMode: undefined,
      wager: WAGER_UNITS,
      requiredEventCapabilities: [],
      mathHash,
    };
  }

  throw new CanonicalJsonError(`unsupported canonical math tag: ${innerTag}`);
}
