import { reportUnauthenticated } from "../auth/client";
import {
  digestPattern,
  jobIdPattern,
  requireGenerationOwner,
} from "../runs/client";
import type { SavedGenerationRun } from "../runs/selection";
import { readWagerMode, type WagerMode } from "../round-contract/composed";
import type { SymbolDropsConfig } from "../round-contract/symbol-drops";
import { linesAuthoringJson } from "../model/lines-draft";
import type { LinesDraft, LinesSymbol } from "../model/lines-draft";
import type { VisualThemeKit } from "../model/theme-kit";
import { resolveActiveTargets } from "../model/active-targets";
import { readParSheetVisuals } from "./par-sheet-visuals";
import type { ParSheetVisuals } from "./par-sheet-visuals";

export type ParSheetScope = "draft-spec" | "verified-run" | "development-run";
export type ParSheetFormat = "json" | "markdown" | "csv" | "html";
export type ParSheetDisposition = "attachment" | "inline";

export interface ParSheetOptions {
  readonly includeReelStrips: boolean;
  readonly includePayoutLedger: boolean;
  readonly includeVisualKit: boolean;
}

export const defaultParSheetOptions: ParSheetOptions = {
  includeReelStrips: false,
  includePayoutLedger: false,
  includeVisualKit: false,
};

export interface ParSheetShare {
  readonly numerator: string;
  readonly denominator: string;
}

export interface ParSheetProvenance {
  readonly runId?: string;
  readonly revisionId?: string;
  readonly inputDigest?: string;
  readonly resultDigest?: string;
}

export type ParSheetEventCapability =
  | "feature-transitions"
  | "scoped-variables"
  | "topology-win-rules"
  | "grid-transformations"
  | "locked-coins"
  | "alternate-wager"
  | "reel-shift"
  | "symbol-drops"
  | "symbol-conversion"
  | "scaled-collect";

export type ParSheetPolicyKind =
  "capped-continuation" | "natural-limit" | "pool-exclusion";

export interface ParSheetMaximumReturnPolicy {
  readonly version: 1;
  readonly kind: ParSheetPolicyKind;
}

export interface ParSheetLayoutSpec {
  readonly heights: readonly number[];
  readonly inactive: readonly (readonly [number, number])[];
  readonly activeCells: number;
  readonly totalCells: number;
}

export interface ParSheetMetadata {
  readonly title: string;
  readonly definitionId: string;
  readonly baseModeId: string;
  readonly provenance?: ParSheetProvenance;
  readonly mathHash: string;
  readonly planHash?: string;
  readonly runHash?: string;
  readonly distributionHash?: string;
  readonly targetHash?: string;
  readonly evaluatorVersion: number;
  readonly streamVersion: number;
  readonly requiredEventCapabilities: readonly ParSheetEventCapability[];
  readonly dimensions: { readonly reels: number; readonly rows: number };
  readonly layout?: ParSheetLayoutSpec;
  readonly maximumReturnPolicy?: ParSheetMaximumReturnPolicy;
  readonly cap?: string;
  readonly capMultiple?: string;
  readonly wager?: string;
  readonly wagerMultiple?: string;
  readonly wagerMode?: WagerMode;
}

export type ParSheetSectionInheritance =
  "base" | "inherited" | "overridden" | "disabled";

export interface ParSheetModeInheritance {
  readonly symbols: ParSheetSectionInheritance;
  readonly source: ParSheetSectionInheritance;
  readonly lines: ParSheetSectionInheritance;
  readonly awards: ParSheetSectionInheritance;
  readonly winRules: ParSheetSectionInheritance;
  readonly gridEffects?: ParSheetSectionInheritance;
}

export type ParSheetSymbolRole = "wild" | "multiplier" | "trigger";

export interface ParSheetPaytableAmount {
  readonly amount: string;
  readonly multiple: string;
}

export interface ParSheetPaytableRow {
  readonly symbolId: string;
  readonly roles: readonly ParSheetSymbolRole[];
  readonly payouts: Readonly<Record<string, ParSheetPaytableAmount>>;
}

export interface ParSheetSymbolStopRow {
  readonly symbolId: string;
  readonly counts: readonly number[];
  readonly probabilities: readonly ParSheetShare[];
  readonly totalStops: number;
}

export interface ParSheetReelStripMatrix {
  readonly kind: "cyclic";
  readonly stripLengths: readonly number[];
  readonly totalCycle: string;
  readonly symbolMatrix: readonly ParSheetSymbolStopRow[];
  readonly orderedStrips?: readonly (readonly string[])[];
}

export interface ParSheetIndependentWeightEntry {
  readonly symbolId: string;
  readonly weight: number;
  readonly probability: ParSheetShare;
  readonly oneIn: ParSheetShare;
}

export interface ParSheetIndependentWeightsSpec {
  readonly kind: "independent";
  readonly totalWeight: number;
  readonly weights: readonly ParSheetIndependentWeightEntry[];
}

export type ParSheetSourceSpec =
  ParSheetReelStripMatrix | ParSheetIndependentWeightsSpec;

export interface ParSheetPaylineSpec {
  readonly id: string;
  readonly rows: readonly number[];
}

export type ParSheetBetween = "sum" | "highest" | "priority";
export type ParSheetStack = "highest" | "additive-bonus" | "product";
export type ParSheetMultScope = "match" | "substitution" | "grid";
export type ParSheetRuleKind =
  "line" | "scatter" | "count" | "ways" | "pattern" | "cluster";
export type ParSheetDirection = "left-to-right" | "right-to-left" | "both";
export type ParSheetWithin = "highest-per-path" | "highest" | "sum";
export type ParSheetAdjacency = "orthogonal" | "diagonal";

export interface ParSheetWildSpec {
  readonly symbolId: string;
  readonly excludes: readonly string[];
  readonly ownPay: boolean;
}

export interface ParSheetMultiplierSpec {
  readonly symbolId: string;
  readonly factor: number;
  readonly scope: ParSheetMultScope;
}

export interface ParSheetRuleAwardSpec {
  readonly count: number;
  readonly amount: string;
  readonly multiple: string;
}

export interface ParSheetRuleSpec {
  readonly id: string;
  readonly kind: ParSheetRuleKind;
  readonly direction: ParSheetDirection;
  readonly minimum: number;
  readonly priority: number;
  readonly exclusive: boolean;
  readonly overlap: boolean;
  readonly within: ParSheetWithin;
  readonly symbols: readonly string[];
  readonly awards: readonly ParSheetRuleAwardSpec[];
  readonly adjacency?: ParSheetAdjacency;
  readonly patterns?: readonly (readonly (readonly [number, number])[])[];
  readonly payOnce?: boolean;
}

export interface ParSheetWinRulesSpec {
  readonly between: ParSheetBetween;
  readonly stack: ParSheetStack;
  readonly wilds: readonly ParSheetWildSpec[];
  readonly multipliers: readonly ParSheetMultiplierSpec[];
  readonly rules: readonly ParSheetRuleSpec[];
}

export type ParSheetRepeat = "none" | "cascade" | "respin";
export type ParSheetActionKind =
  "mystery" | "expand" | "hold" | "collect" | "lock" | "remove" | "refill";
export type ParSheetHoldScope = "spin" | "feature";

export type ParSheetGridSelection =
  | { readonly kind: "all" }
  | { readonly kind: "symbol"; readonly id: string }
  | { readonly kind: "position"; readonly column: number; readonly row: number }
  | { readonly kind: "random" };

export interface ParSheetCoinValueEntry {
  readonly amount: string;
  readonly multiple: string;
  readonly weight: number;
  readonly probability: ParSheetShare;
}

export interface ParSheetCoinValueTable {
  readonly totalWeight: number;
  readonly expectedValue: ParSheetShare;
  readonly entries: readonly ParSheetCoinValueEntry[];
}

export interface ParSheetGridActionSpec {
  readonly id: string;
  readonly kind: ParSheetActionKind;
  readonly select: ParSheetGridSelection;
  readonly scope?: ParSheetHoldScope;
  readonly coinValues?: ParSheetCoinValueTable;
  readonly marker?: string;
}

export interface ParSheetRefillWeightEntry {
  readonly symbolId: string;
  readonly weight: number;
  readonly probability: ParSheetShare;
}

export interface ParSheetGridEffectsSpec {
  readonly repeat: ParSheetRepeat;
  readonly limit: number;
  readonly untilNoWin?: boolean;
  readonly cascadeMultipliers?: readonly number[];
  readonly reelShift?: {
    readonly marker: string;
    readonly reels: readonly number[];
  };
  readonly symbolDrops?: SymbolDropsConfig;
  readonly refillTotalWeight: number;
  readonly refill: readonly ParSheetRefillWeightEntry[];
  readonly actions: readonly ParSheetGridActionSpec[];
}

export type ParSheetTriggerTiming = "initial" | "settled" | "accumulated";
export type ParSheetStepOn = "spin" | "cascade";

export interface ParSheetMultiplierConfig {
  readonly initial: number;
  readonly increment: number;
  readonly stepOn: ParSheetStepOn;
  readonly resetPerSpin: boolean;
  readonly multiplyCoins: boolean;
}

export interface ParSheetFeatureTrigger {
  readonly symbolId: string;
  readonly from: readonly string[];
  readonly entryThreshold: number;
  readonly timing: ParSheetTriggerTiming;
}

export type ParSheetFeatureBehaviorSpec =
  | {
      readonly kind: "additive";
      readonly initialSpins: number;
      readonly retriggerThreshold: number;
      readonly retriggerSpins: number;
      readonly multiplier: ParSheetMultiplierConfig;
    }
  | {
      readonly kind: "reset";
      readonly initialSpins: number;
      readonly carryTriggerHolds: boolean;
      readonly fullGridBonus?: string;
      readonly fullGridBonusMultiple?: string;
      readonly multiplier: ParSheetMultiplierConfig;
    }
  | {
      readonly kind: "symbol-conversion";
      readonly initialSpins: number;
      readonly stageMarkers: number;
      readonly stageSpins: number;
      readonly sources: readonly string[];
      readonly destination: string;
    };

export interface ParSheetFeatureSpec {
  readonly modeId: string;
  readonly priority: number;
  readonly trigger: ParSheetFeatureTrigger;
  readonly behavior: ParSheetFeatureBehaviorSpec;
}

export interface ParSheetModeSpec {
  readonly modeId: string;
  readonly isBase: boolean;
  readonly inheritance: ParSheetModeInheritance;
  readonly symbols: readonly string[];
  readonly source: ParSheetSourceSpec;
  readonly paytable: readonly ParSheetPaytableRow[];
  readonly lines: readonly ParSheetPaylineSpec[];
  readonly winRules?: ParSheetWinRulesSpec;
  readonly gridEffects?: ParSheetGridEffectsSpec;
}

export interface ParSheetQuantiles {
  readonly p50: string;
  readonly p95: string;
  readonly p99: string;
}

export interface ParSheetTailOdd {
  readonly label: string;
  readonly threshold: string;
  readonly inclusive: boolean;
  readonly probability: ParSheetShare;
  readonly oneIn?: ParSheetShare;
}

export interface ParSheetPayoutBand {
  readonly label: string;
  readonly lower: string;
  readonly upperExclusive?: string;
  readonly outcomeCount: number;
  readonly probability: ParSheetShare;
  readonly rtp: ParSheetShare;
  readonly mean?: ParSheetShare;
  readonly varianceShare?: ParSheetShare;
}

export interface ParSheetPayoutLedgerEntry {
  readonly payout: string;
  readonly multiple: string;
  readonly probability: ParSheetShare;
  readonly oneIn: ParSheetShare;
  readonly rtp: ParSheetShare;
  readonly varianceShare?: ParSheetShare;
}

export interface ParSheetDistributionSummary {
  readonly coverage: ParSheetShare;
  readonly missing: ParSheetShare;
  readonly rtp: ParSheetShare;
  readonly mean?: ParSheetShare;
  readonly hitRate: ParSheetShare;
  readonly profitRate: ParSheetShare;
  readonly breakEvenRate: ParSheetShare;
  readonly partialReturnRate: ParSheetShare;
  readonly zeroWinRate: ParSheetShare;
  readonly variance?: ParSheetShare;
  readonly standardDeviation?: number;
  readonly volatilityIndex?: number;
  readonly coefficientOfVariation?: number;
  readonly skewness?: number;
  readonly quantiles?: ParSheetQuantiles;
  readonly maxObservedPayout?: string;
  readonly maxObservedMultiple?: string;
  readonly capFrequency?: ParSheetShare;
  readonly tailOdds: readonly ParSheetTailOdd[];
  readonly payoutBands: readonly ParSheetPayoutBand[];
  readonly payoutLedger?: readonly ParSheetPayoutLedgerEntry[];
}

export type ParSheetNaturalDistribution =
  | {
      readonly status: "enumerated";
      readonly combinations: string;
      readonly clippedAtCap: boolean;
      readonly uncappedMaximum?: string;
      readonly summary: ParSheetDistributionSummary;
    }
  | { readonly status: "multi-spin"; readonly evaluatorVersion: number }
  | {
      readonly status: "combination-limit-exceeded";
      readonly combinations: string;
      readonly limit: number;
    }
  | {
      readonly status: "unsupported-evaluator";
      readonly evaluatorVersion: number;
    };

export interface ParSheetModeRtpEntry {
  readonly modePath: readonly string[];
  readonly rtp: ParSheetShare;
  readonly shareOfRtp?: ParSheetShare;
}

export interface ParSheetFeaturePerformance {
  readonly modePath: readonly string[];
  readonly entryProbability: ParSheetShare;
  readonly oneIn?: ParSheetShare;
  readonly visitsPerRound: ParSheetShare;
  readonly retriggersPerRound: ParSheetShare;
  readonly resetsPerRound: ParSheetShare;
  readonly rtp: ParSheetShare;
  readonly avgWinPerEntry?: ParSheetShare;
  readonly conversion?: {
    /** Chance a round reaches each stage, first stage first. */
    readonly stageProbability: readonly ParSheetShare[];
    readonly spinsGrantedPerRound: ParSheetShare;
  };
}

export interface ParSheetSymbolRtpEntry {
  readonly symbolId: string;
  readonly rtp: ParSheetShare;
  readonly shareOfRtp?: ParSheetShare;
}

export interface ParSheetRuleRtpEntry {
  readonly modePath: readonly string[];
  readonly ruleId?: string;
  readonly rtp: ParSheetShare;
  readonly shareOfRtp?: ParSheetShare;
}

export interface ParSheetAwardAttribution {
  readonly modePath: readonly string[];
  readonly ruleId?: string;
  readonly lineId?: string;
  readonly symbolId?: string;
  readonly rtp: ParSheetShare;
  readonly shareOfRtp?: ParSheetShare;
}

export interface ParSheetTagContribution {
  readonly tag: string;
  readonly rtp: ParSheetShare;
  readonly shareOfRtp?: ParSheetShare;
}

export interface ParSheetBreakdownSummary {
  readonly coverage: ParSheetShare;
  readonly missing: ParSheetShare;
  readonly creditedRtp: ParSheetShare;
  readonly seeds: number;
  readonly grids: number;
  readonly patterns: number;
  readonly experiences: number;
  readonly unexaminedBudget: {
    readonly probability: ParSheetShare;
    readonly rtp: ParSheetShare;
    readonly isComplete: boolean;
  };
  readonly modeRtp: readonly ParSheetModeRtpEntry[];
  readonly featurePerformance: readonly ParSheetFeaturePerformance[];
  readonly symbolRtp: readonly ParSheetSymbolRtpEntry[];
  readonly ruleRtp: readonly ParSheetRuleRtpEntry[];
  readonly awards: readonly ParSheetAwardAttribution[];
  readonly tags: readonly ParSheetTagContribution[];
}

export type ParSheetVerificationEligibility =
  "verified" | "development" | "blocked";
export type ParSheetRetentionPolicy = "global-limit" | "per-bucket";
export type ParSheetCoverageScope = "exact" | "remainder" | "whole-range";
export type ParSheetPayoutStatus =
  "reachable" | "impossible" | "unsearched" | "exhausted";

export interface ParSheetDiversityMinima {
  readonly distinctSeeds: number;
  readonly grids: number;
  readonly patterns: number;
  readonly experiences: number;
}

export interface ParSheetDiversityShortfall {
  readonly scope: ParSheetCoverageScope;
  readonly lower: string;
  readonly upper: string;
  readonly required: ParSheetDiversityMinima;
  readonly actual: ParSheetDiversityMinima;
}

export interface ParSheetSeedShortfall {
  readonly scope: ParSheetCoverageScope;
  readonly lower: string;
  readonly upper: string;
  readonly required: string;
  readonly actual: string;
}

export interface ParSheetMaximumReturnStats {
  readonly policy: ParSheetMaximumReturnPolicy;
  readonly atOrAboveLimit: number;
  readonly overLimit: number;
  readonly clipped: number;
  readonly excluded: number;
  readonly rawMaximum?: string;
  readonly creditedMaximum?: string;
}

export interface ParSheetBucketCoverage {
  readonly payout: string;
  readonly multiple: string;
  readonly probability: ParSheetShare;
  readonly retainedSeeds: number;
  readonly diversity: ParSheetDiversityMinima;
  readonly missingStatus?: ParSheetPayoutStatus;
  readonly retentionCap?: number;
  readonly saturated: boolean;
}

export interface ParSheetVerificationSummary {
  readonly eligibility: ParSheetVerificationEligibility;
  readonly searchedSeeds: number;
  readonly seedBudget: number;
  readonly retainedSeeds: number;
  readonly unclassifiedAttempts: number;
  readonly retentionPolicy: ParSheetRetentionPolicy;
  readonly saturated: boolean;
  readonly missingProbability: ParSheetShare;
  readonly coveredBuckets: number;
  readonly totalBuckets: number;
  readonly shortfalls: readonly ParSheetDiversityShortfall[];
  readonly seedShortfalls: readonly ParSheetSeedShortfall[];
  readonly blockingReasons: readonly string[];
  readonly maximumReturn?: ParSheetMaximumReturnStats;
  readonly hasPatternPins: boolean;
  readonly hasDiversityFits: boolean;
  readonly buckets: readonly ParSheetBucketCoverage[];
}

export interface ParSheet {
  readonly schemaVersion: 1;
  readonly scope: ParSheetScope;
  readonly options: ParSheetOptions;
  readonly metadata: ParSheetMetadata;
  readonly modes: readonly ParSheetModeSpec[];
  readonly features: readonly ParSheetFeatureSpec[];
  readonly natural: ParSheetNaturalDistribution;
  readonly planned?: ParSheetDistributionSummary;
  readonly finalPool?: ParSheetDistributionSummary;
  readonly breakdown?: ParSheetBreakdownSummary;
  readonly verification?: ParSheetVerificationSummary;
  readonly visuals?: ParSheetVisuals;
}

/** The unsaved presentation of a draft, in the saved editor shape. */
export interface ParSheetVisualDraft {
  readonly themeKit?: VisualThemeKit;
  readonly symbols: readonly Pick<
    LinesSymbol,
    "id" | "name" | "color" | "icon" | "artwork"
  >[];
}

export type ParSheetTarget =
  | {
      readonly kind: "draft";
      readonly draft: unknown;
      readonly title?: string;
      readonly cap?: string;
      readonly enumerationLimit?: number;
      /** The open saved game, which owns any uploaded artwork. */
      readonly gameId?: string;
      readonly visualDraft?: ParSheetVisualDraft;
    }
  | {
      readonly kind: "run";
      readonly run: SavedGenerationRun;
      readonly owner: string;
      readonly title?: string;
    };

export class ParSheetRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
    readonly resource?: string,
  ) {
    super(message);
    this.name = "ParSheetRequestError";
  }
}

export class ParSheetIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ParSheetIntegrityError";
  }
}

export class ParSheetValidationError extends Error {
  constructor(message = "Studio received an invalid PAR sheet payload.") {
    super(message);
    this.name = "ParSheetValidationError";
  }
}

const maxParSheetBytes = 8 * 1024 * 1024;
const maxTitleChars = 160;
const maxU64 = (1n << 64n) - 1n;
const etagPattern = /^"([a-f0-9]{64})"$/u;
const filenamePattern = /filename="([a-z0-9][a-z0-9.-]{0,127})"/u;
const decimalPattern = /^(?:0|[1-9]\d*)$/u;
const positiveDecimalPattern = /^[1-9]\d*$/u;

const scopeValues = ["draft-spec", "verified-run", "development-run"] as const;
const eventCapabilityValues = [
  "feature-transitions",
  "scoped-variables",
  "topology-win-rules",
  "grid-transformations",
  "locked-coins",
  "alternate-wager",
  "scaled-collect",
  "reel-shift",
  "symbol-drops",
  "symbol-conversion",
] as const;
const policyKindValues = [
  "capped-continuation",
  "natural-limit",
  "pool-exclusion",
] as const;
const inheritanceValues = [
  "base",
  "inherited",
  "overridden",
  "disabled",
] as const;
const symbolRoleValues = ["wild", "multiplier", "trigger"] as const;
const betweenValues = ["sum", "highest", "priority"] as const;
const stackValues = ["highest", "additive-bonus", "product"] as const;
const multScopeValues = ["match", "substitution", "grid"] as const;
const ruleKindValues = [
  "line",
  "scatter",
  "count",
  "ways",
  "pattern",
  "cluster",
] as const;
const directionValues = ["left-to-right", "right-to-left", "both"] as const;
const withinValues = ["highest-per-path", "highest", "sum"] as const;
const adjacencyValues = ["orthogonal", "diagonal"] as const;
const repeatValues = ["none", "cascade", "respin"] as const;
const actionKindValues = [
  "mystery",
  "expand",
  "hold",
  "collect",
  "lock",
  "remove",
  "refill",
] as const;
const holdScopeValues = ["spin", "feature"] as const;
const triggerTimingValues = ["initial", "settled", "accumulated"] as const;
const stepOnValues = ["spin", "cascade"] as const;
const eligibilityValues = ["verified", "development", "blocked"] as const;
const retentionPolicyValues = ["global-limit", "per-bucket"] as const;
const coverageScopeValues = ["exact", "remainder", "whole-range"] as const;
const payoutStatusValues = [
  "reachable",
  "impossible",
  "unsearched",
  "exhausted",
] as const;

function fail(detail: string): never {
  throw new ParSheetValidationError(
    `Studio received an invalid PAR sheet payload (${detail}).`,
  );
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(`${label} must be an object`);
  }
  return Object.fromEntries(Object.entries(value));
}

function asArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) fail(`${label} must be an array`);
  return value;
}

function asString(value: unknown, label: string): string {
  if (typeof value !== "string") fail(`${label} must be a string`);
  return value;
}

function asOptionalString(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  return asString(value, label);
}

function asBoolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") fail(`${label} must be a boolean`);
  return value;
}

function asCount(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    fail(`${label} must be a non-negative integer`);
  }
  return value;
}

function asOptionalCount(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  return asCount(value, label);
}

function asOptionalFiniteNumber(
  value: unknown,
  label: string,
): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    fail(`${label} must be a finite number`);
  }
  return value;
}

function asDecimalString(value: unknown, label: string, maxLen = 4096): string {
  const text = asString(value, label);
  if (text.length > maxLen || !decimalPattern.test(text)) {
    fail(`${label} must be an unsigned decimal string`);
  }
  return text;
}

function asOptionalDecimalString(
  value: unknown,
  label: string,
  maxLen = 4096,
): string | undefined {
  if (value === undefined || value === null) return undefined;
  return asDecimalString(value, label, maxLen);
}

function asEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  label: string,
): T {
  const text = asString(value, label);
  const found = allowed.find((item) => item === text);
  if (found === undefined) fail(`${label} has unknown value`);
  return found;
}

function asOptionalEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  label: string,
): T | undefined {
  if (value === undefined || value === null) return undefined;
  return asEnum(value, allowed, label);
}

function asShare(value: unknown, label: string): ParSheetShare {
  const rec = asRecord(value, label);
  const numerator = asString(rec.numerator, `${label}.numerator`);
  const denominator = asString(rec.denominator, `${label}.denominator`);
  if (
    numerator.length > 301_031 ||
    denominator.length > 301_031 ||
    !decimalPattern.test(numerator) ||
    !positiveDecimalPattern.test(denominator)
  ) {
    fail(`${label} must be a valid rational share`);
  }
  return { numerator, denominator };
}

function asOptionalShare(
  value: unknown,
  label: string,
): ParSheetShare | undefined {
  if (value === undefined || value === null) return undefined;
  return asShare(value, label);
}

function asPair(value: unknown, label: string): readonly [number, number] {
  const arr = asArray(value, label);
  if (arr.length !== 2) fail(`${label} must be a coordinate pair`);
  return [asCount(arr[0], `${label}[0]`), asCount(arr[1], `${label}[1]`)];
}

function asStringArray(value: unknown, label: string): readonly string[] {
  return asArray(value, label).map((item, idx) =>
    asString(item, `${label}[${idx}]`),
  );
}

function asCountArray(value: unknown, label: string): readonly number[] {
  return asArray(value, label).map((item, idx) =>
    asCount(item, `${label}[${idx}]`),
  );
}

function readMaximumReturnPolicy(
  value: unknown,
  label: string,
): ParSheetMaximumReturnPolicy {
  const rec = asRecord(value, label);
  const version = asCount(rec.version, `${label}.version`);
  if (version !== 1) fail(`${label}.version must be 1`);
  return {
    version: 1,
    kind: asEnum(rec.kind, policyKindValues, `${label}.kind`),
  };
}

function readProvenance(value: unknown): ParSheetProvenance {
  const rec = asRecord(value, "metadata.provenance");
  const runId = asOptionalString(rec.runId, "metadata.provenance.runId");
  const revisionId = asOptionalString(
    rec.revisionId,
    "metadata.provenance.revisionId",
  );
  const inputDigest = asOptionalString(
    rec.inputDigest,
    "metadata.provenance.inputDigest",
  );
  const resultDigest = asOptionalString(
    rec.resultDigest,
    "metadata.provenance.resultDigest",
  );
  return {
    ...(runId !== undefined ? { runId } : {}),
    ...(revisionId !== undefined ? { revisionId } : {}),
    ...(inputDigest !== undefined ? { inputDigest } : {}),
    ...(resultDigest !== undefined ? { resultDigest } : {}),
  };
}

function readLayout(value: unknown): ParSheetLayoutSpec {
  const rec = asRecord(value, "metadata.layout");
  return {
    heights: asCountArray(rec.heights, "metadata.layout.heights"),
    inactive: asArray(rec.inactive, "metadata.layout.inactive").map(
      (pair, idx) => asPair(pair, `metadata.layout.inactive[${idx}]`),
    ),
    activeCells: asCount(rec.activeCells, "metadata.layout.activeCells"),
    totalCells: asCount(rec.totalCells, "metadata.layout.totalCells"),
  };
}

function readMetadata(value: unknown): ParSheetMetadata {
  const rec = asRecord(value, "metadata");
  const dims = asRecord(rec.dimensions, "metadata.dimensions");
  const provenance =
    rec.provenance === undefined || rec.provenance === null
      ? undefined
      : readProvenance(rec.provenance);
  const planHash = asOptionalString(rec.planHash, "metadata.planHash");
  const runHash = asOptionalString(rec.runHash, "metadata.runHash");
  const distributionHash = asOptionalString(
    rec.distributionHash,
    "metadata.distributionHash",
  );
  const targetHash = asOptionalString(rec.targetHash, "metadata.targetHash");
  const layout =
    rec.layout === undefined || rec.layout === null
      ? undefined
      : readLayout(rec.layout);
  const maximumReturnPolicy =
    rec.maximumReturnPolicy === undefined || rec.maximumReturnPolicy === null
      ? undefined
      : readMaximumReturnPolicy(
          rec.maximumReturnPolicy,
          "metadata.maximumReturnPolicy",
        );
  const cap = asOptionalDecimalString(rec.cap, "metadata.cap", 20);
  const capMultiple = asOptionalString(rec.capMultiple, "metadata.capMultiple");
  const wager = asOptionalDecimalString(rec.wager, "metadata.wager", 20);
  const wagerMultiple = asOptionalString(
    rec.wagerMultiple,
    "metadata.wagerMultiple",
  );
  let wagerMode: WagerMode | undefined;
  if (rec.wagerMode !== undefined && rec.wagerMode !== null) {
    try {
      wagerMode = readWagerMode(rec.wagerMode);
    } catch {
      fail("metadata.wagerMode must be a valid wager mode");
    }
  }

  return {
    title: asString(rec.title, "metadata.title"),
    definitionId: asString(rec.definitionId, "metadata.definitionId"),
    baseModeId: asString(rec.baseModeId, "metadata.baseModeId"),
    ...(provenance !== undefined ? { provenance } : {}),
    mathHash: asString(rec.mathHash, "metadata.mathHash"),
    ...(planHash !== undefined ? { planHash } : {}),
    ...(runHash !== undefined ? { runHash } : {}),
    ...(distributionHash !== undefined ? { distributionHash } : {}),
    ...(targetHash !== undefined ? { targetHash } : {}),
    evaluatorVersion: asCount(
      rec.evaluatorVersion,
      "metadata.evaluatorVersion",
    ),
    streamVersion: asCount(rec.streamVersion, "metadata.streamVersion"),
    requiredEventCapabilities: asArray(
      rec.requiredEventCapabilities,
      "metadata.requiredEventCapabilities",
    ).map((item, idx) =>
      asEnum(
        item,
        eventCapabilityValues,
        `metadata.requiredEventCapabilities[${idx}]`,
      ),
    ),
    dimensions: {
      reels: asCount(dims.reels, "metadata.dimensions.reels"),
      rows: asCount(dims.rows, "metadata.dimensions.rows"),
    },
    ...(layout !== undefined ? { layout } : {}),
    ...(maximumReturnPolicy !== undefined ? { maximumReturnPolicy } : {}),
    ...(cap !== undefined ? { cap } : {}),
    ...(capMultiple !== undefined ? { capMultiple } : {}),
    ...(wager !== undefined ? { wager } : {}),
    ...(wagerMultiple !== undefined ? { wagerMultiple } : {}),
    ...(wagerMode !== undefined ? { wagerMode } : {}),
  };
}

function readSource(value: unknown, label: string): ParSheetSourceSpec {
  const rec = asRecord(value, label);
  const kind = asString(rec.kind, `${label}.kind`);
  if (kind === "cyclic") {
    const orderedStrips =
      rec.orderedStrips === undefined || rec.orderedStrips === null
        ? undefined
        : asArray(rec.orderedStrips, `${label}.orderedStrips`).map(
            (strip, idx) =>
              asStringArray(strip, `${label}.orderedStrips[${idx}]`),
          );
    return {
      kind: "cyclic",
      stripLengths: asCountArray(rec.stripLengths, `${label}.stripLengths`),
      totalCycle: asDecimalString(rec.totalCycle, `${label}.totalCycle`),
      symbolMatrix: asArray(rec.symbolMatrix, `${label}.symbolMatrix`).map(
        (row, idx) => {
          const item = asRecord(row, `${label}.symbolMatrix[${idx}]`);
          return {
            symbolId: asString(
              item.symbolId,
              `${label}.symbolMatrix[${idx}].symbolId`,
            ),
            counts: asCountArray(
              item.counts,
              `${label}.symbolMatrix[${idx}].counts`,
            ),
            probabilities: asArray(
              item.probabilities,
              `${label}.symbolMatrix[${idx}].probabilities`,
            ).map((prob, pIdx) =>
              asShare(
                prob,
                `${label}.symbolMatrix[${idx}].probabilities[${pIdx}]`,
              ),
            ),
            totalStops: asCount(
              item.totalStops,
              `${label}.symbolMatrix[${idx}].totalStops`,
            ),
          };
        },
      ),
      ...(orderedStrips !== undefined ? { orderedStrips } : {}),
    };
  }
  if (kind === "independent") {
    return {
      kind: "independent",
      totalWeight: asCount(rec.totalWeight, `${label}.totalWeight`),
      weights: asArray(rec.weights, `${label}.weights`).map((entry, idx) => {
        const item = asRecord(entry, `${label}.weights[${idx}]`);
        return {
          symbolId: asString(
            item.symbolId,
            `${label}.weights[${idx}].symbolId`,
          ),
          weight: asCount(item.weight, `${label}.weights[${idx}].weight`),
          probability: asShare(
            item.probability,
            `${label}.weights[${idx}].probability`,
          ),
          oneIn: asShare(item.oneIn, `${label}.weights[${idx}].oneIn`),
        };
      }),
    };
  }
  fail(`${label}.kind must be cyclic or independent`);
}

function readPaytable(
  value: unknown,
  label: string,
): readonly ParSheetPaytableRow[] {
  return asArray(value, label).map((row, idx) => {
    const rec = asRecord(row, `${label}[${idx}]`);
    const payoutsRaw = asRecord(rec.payouts, `${label}[${idx}].payouts`);
    const payouts: Record<string, ParSheetPaytableAmount> = {};
    for (const [countKey, amountValue] of Object.entries(payoutsRaw)) {
      if (!decimalPattern.test(countKey)) {
        fail(`${label}[${idx}].payouts key must be numeric`);
      }
      const amt = asRecord(
        amountValue,
        `${label}[${idx}].payouts[${countKey}]`,
      );
      payouts[countKey] = {
        amount: asDecimalString(
          amt.amount,
          `${label}[${idx}].payouts[${countKey}].amount`,
          20,
        ),
        multiple: asString(
          amt.multiple,
          `${label}[${idx}].payouts[${countKey}].multiple`,
        ),
      };
    }
    return {
      symbolId: asString(rec.symbolId, `${label}[${idx}].symbolId`),
      roles: asArray(rec.roles, `${label}[${idx}].roles`).map((role, rIdx) =>
        asEnum(role, symbolRoleValues, `${label}[${idx}].roles[${rIdx}]`),
      ),
      payouts,
    };
  });
}

function readWinRules(value: unknown, label: string): ParSheetWinRulesSpec {
  const rec = asRecord(value, label);
  return {
    between: asEnum(rec.between, betweenValues, `${label}.between`),
    stack: asEnum(rec.stack, stackValues, `${label}.stack`),
    wilds: asArray(rec.wilds, `${label}.wilds`).map((item, idx) => {
      const w = asRecord(item, `${label}.wilds[${idx}]`);
      return {
        symbolId: asString(w.symbolId, `${label}.wilds[${idx}].symbolId`),
        excludes: asStringArray(w.excludes, `${label}.wilds[${idx}].excludes`),
        ownPay: asBoolean(w.ownPay, `${label}.wilds[${idx}].ownPay`),
      };
    }),
    multipliers: asArray(rec.multipliers, `${label}.multipliers`).map(
      (item, idx) => {
        const m = asRecord(item, `${label}.multipliers[${idx}]`);
        return {
          symbolId: asString(
            m.symbolId,
            `${label}.multipliers[${idx}].symbolId`,
          ),
          factor: asCount(m.factor, `${label}.multipliers[${idx}].factor`),
          scope: asEnum(
            m.scope,
            multScopeValues,
            `${label}.multipliers[${idx}].scope`,
          ),
        };
      },
    ),
    rules: asArray(rec.rules, `${label}.rules`).map((item, idx) => {
      const r = asRecord(item, `${label}.rules[${idx}]`);
      const adjacency = asOptionalEnum(
        r.adjacency,
        adjacencyValues,
        `${label}.rules[${idx}].adjacency`,
      );
      const patterns =
        r.patterns === undefined || r.patterns === null
          ? undefined
          : asArray(r.patterns, `${label}.rules[${idx}].patterns`).map(
              (pattern, pIdx) =>
                asArray(
                  pattern,
                  `${label}.rules[${idx}].patterns[${pIdx}]`,
                ).map((coord, cIdx) =>
                  asPair(
                    coord,
                    `${label}.rules[${idx}].patterns[${pIdx}][${cIdx}]`,
                  ),
                ),
            );
      return {
        id: asString(r.id, `${label}.rules[${idx}].id`),
        kind: asEnum(r.kind, ruleKindValues, `${label}.rules[${idx}].kind`),
        direction: asEnum(
          r.direction,
          directionValues,
          `${label}.rules[${idx}].direction`,
        ),
        minimum: asCount(r.minimum, `${label}.rules[${idx}].minimum`),
        priority: asCount(r.priority, `${label}.rules[${idx}].priority`),
        exclusive: asBoolean(r.exclusive, `${label}.rules[${idx}].exclusive`),
        overlap: asBoolean(r.overlap, `${label}.rules[${idx}].overlap`),
        within: asEnum(r.within, withinValues, `${label}.rules[${idx}].within`),
        symbols: asStringArray(r.symbols, `${label}.rules[${idx}].symbols`),
        awards: asArray(r.awards, `${label}.rules[${idx}].awards`).map(
          (award, aIdx) => {
            const a = asRecord(award, `${label}.rules[${idx}].awards[${aIdx}]`);
            return {
              count: asCount(
                a.count,
                `${label}.rules[${idx}].awards[${aIdx}].count`,
              ),
              amount: asDecimalString(
                a.amount,
                `${label}.rules[${idx}].awards[${aIdx}].amount`,
                20,
              ),
              multiple: asString(
                a.multiple,
                `${label}.rules[${idx}].awards[${aIdx}].multiple`,
              ),
            };
          },
        ),
        ...(adjacency !== undefined ? { adjacency } : {}),
        ...(patterns !== undefined ? { patterns } : {}),
        ...(r.payOnce === true ? { payOnce: true } : {}),
      };
    }),
  };
}

function readGridSelection(
  value: unknown,
  label: string,
): ParSheetGridSelection {
  const rec = asRecord(value, label);
  const kind = asString(rec.kind, `${label}.kind`);
  if (kind === "all") return { kind: "all" };
  if (kind === "random") return { kind: "random" };
  if (kind === "symbol") {
    return { kind: "symbol", id: asString(rec.id, `${label}.id`) };
  }
  if (kind === "position") {
    return {
      kind: "position",
      column: asCount(rec.column, `${label}.column`),
      row: asCount(rec.row, `${label}.row`),
    };
  }
  fail(`${label}.kind has unknown selection`);
}

function readSymbolDrops(value: unknown, label: string): SymbolDropsConfig {
  const rec = asRecord(value, label);
  return {
    collector: asString(rec.collector, `${label}.collector`),
    values: asArray(rec.values, `${label}.values`).map((item, index) => {
      const [symbol, amount] = asArray(item, `${label}.values[${index}]`);
      const units = asString(amount, `${label}.values[${index}].amount`);
      if (!/^\d{1,13}$/u.test(units)) fail(`${label} has an invalid value`);
      return [asString(symbol, `${label}.values[${index}].symbol`), units];
    }),
    ...(rec.leave === undefined
      ? {}
      : { leave: asEnum(rec.leave, ["collected"], `${label}.leave`) }),
  };
}

function readGridEffects(
  value: unknown,
  label: string,
): ParSheetGridEffectsSpec {
  const rec = asRecord(value, label);
  const shift =
    rec.reelShift === undefined
      ? undefined
      : asRecord(rec.reelShift, `${label}.reelShift`);
  const drops =
    rec.symbolDrops === undefined
      ? undefined
      : readSymbolDrops(rec.symbolDrops, `${label}.symbolDrops`);
  return {
    repeat: asEnum(rec.repeat, repeatValues, `${label}.repeat`),
    limit: asCount(rec.limit, `${label}.limit`),
    ...(rec.untilNoWin === true ? { untilNoWin: true } : {}),
    ...(shift && {
      reelShift: {
        marker: asString(shift.marker, `${label}.reelShift.marker`),
        reels: asArray(shift.reels, `${label}.reelShift.reels`).map((reel) =>
          asCount(reel, `${label}.reelShift.reel`),
        ),
      },
    }),
    ...(drops && { symbolDrops: drops }),
    ...(rec.cascadeMultipliers !== undefined
      ? {
          cascadeMultipliers: asArray(
            rec.cascadeMultipliers,
            `${label}.cascadeMultipliers`,
          ).map((item, idx) =>
            asCount(item, `${label}.cascadeMultipliers[${idx}]`),
          ),
        }
      : {}),
    refillTotalWeight: asCount(
      rec.refillTotalWeight,
      `${label}.refillTotalWeight`,
    ),
    refill: asArray(rec.refill, `${label}.refill`).map((item, idx) => {
      const r = asRecord(item, `${label}.refill[${idx}]`);
      return {
        symbolId: asString(r.symbolId, `${label}.refill[${idx}].symbolId`),
        weight: asCount(r.weight, `${label}.refill[${idx}].weight`),
        probability: asShare(
          r.probability,
          `${label}.refill[${idx}].probability`,
        ),
      };
    }),
    actions: asArray(rec.actions, `${label}.actions`).map((item, idx) => {
      const a = asRecord(item, `${label}.actions[${idx}]`);
      const scope = asOptionalEnum(
        a.scope,
        holdScopeValues,
        `${label}.actions[${idx}].scope`,
      );
      let coinValues: ParSheetCoinValueTable | undefined;
      if (a.coinValues !== undefined && a.coinValues !== null) {
        const cv = asRecord(
          a.coinValues,
          `${label}.actions[${idx}].coinValues`,
        );
        coinValues = {
          totalWeight: asCount(
            cv.totalWeight,
            `${label}.actions[${idx}].coinValues.totalWeight`,
          ),
          expectedValue: asShare(
            cv.expectedValue,
            `${label}.actions[${idx}].coinValues.expectedValue`,
          ),
          entries: asArray(
            cv.entries,
            `${label}.actions[${idx}].coinValues.entries`,
          ).map((entry, eIdx) => {
            const e = asRecord(
              entry,
              `${label}.actions[${idx}].coinValues.entries[${eIdx}]`,
            );
            return {
              amount: asDecimalString(
                e.amount,
                `${label}.actions[${idx}].coinValues.entries[${eIdx}].amount`,
                20,
              ),
              multiple: asString(
                e.multiple,
                `${label}.actions[${idx}].coinValues.entries[${eIdx}].multiple`,
              ),
              weight: asCount(
                e.weight,
                `${label}.actions[${idx}].coinValues.entries[${eIdx}].weight`,
              ),
              probability: asShare(
                e.probability,
                `${label}.actions[${idx}].coinValues.entries[${eIdx}].probability`,
              ),
            };
          }),
        };
      }
      return {
        id: asString(a.id, `${label}.actions[${idx}].id`),
        kind: asEnum(a.kind, actionKindValues, `${label}.actions[${idx}].kind`),
        select: readGridSelection(a.select, `${label}.actions[${idx}].select`),
        ...(scope !== undefined ? { scope } : {}),
        ...(coinValues !== undefined ? { coinValues } : {}),
        ...(a.marker !== undefined
          ? { marker: asString(a.marker, `${label}.actions[${idx}].marker`) }
          : {}),
      };
    }),
  };
}

function readMode(value: unknown, idx: number): ParSheetModeSpec {
  const label = `modes[${idx}]`;
  const rec = asRecord(value, label);
  const inh = asRecord(rec.inheritance, `${label}.inheritance`);
  const gridEffectsInheritance = asOptionalEnum(
    inh.gridEffects,
    inheritanceValues,
    `${label}.inheritance.gridEffects`,
  );
  const winRules =
    rec.winRules === undefined || rec.winRules === null
      ? undefined
      : readWinRules(rec.winRules, `${label}.winRules`);
  const gridEffects =
    rec.gridEffects === undefined || rec.gridEffects === null
      ? undefined
      : readGridEffects(rec.gridEffects, `${label}.gridEffects`);
  return {
    modeId: asString(rec.modeId, `${label}.modeId`),
    isBase: asBoolean(rec.isBase, `${label}.isBase`),
    inheritance: {
      symbols: asEnum(
        inh.symbols,
        inheritanceValues,
        `${label}.inheritance.symbols`,
      ),
      source: asEnum(
        inh.source,
        inheritanceValues,
        `${label}.inheritance.source`,
      ),
      lines: asEnum(inh.lines, inheritanceValues, `${label}.inheritance.lines`),
      awards: asEnum(
        inh.awards,
        inheritanceValues,
        `${label}.inheritance.awards`,
      ),
      winRules: asEnum(
        inh.winRules,
        inheritanceValues,
        `${label}.inheritance.winRules`,
      ),
      ...(gridEffectsInheritance !== undefined
        ? { gridEffects: gridEffectsInheritance }
        : {}),
    },
    symbols: asStringArray(rec.symbols, `${label}.symbols`),
    source: readSource(rec.source, `${label}.source`),
    paytable: readPaytable(rec.paytable, `${label}.paytable`),
    lines: asArray(rec.lines, `${label}.lines`).map((line, lIdx) => {
      const l = asRecord(line, `${label}.lines[${lIdx}]`);
      return {
        id: asString(l.id, `${label}.lines[${lIdx}].id`),
        rows: asCountArray(l.rows, `${label}.lines[${lIdx}].rows`),
      };
    }),
    ...(winRules !== undefined ? { winRules } : {}),
    ...(gridEffects !== undefined ? { gridEffects } : {}),
  };
}

function readMultiplierConfig(
  value: unknown,
  label: string,
): ParSheetMultiplierConfig {
  const rec = asRecord(value, label);
  return {
    initial: asCount(rec.initial, `${label}.initial`),
    increment: asCount(rec.increment, `${label}.increment`),
    stepOn: asEnum(rec.stepOn, stepOnValues, `${label}.stepOn`),
    resetPerSpin: asBoolean(rec.resetPerSpin, `${label}.resetPerSpin`),
    multiplyCoins: asBoolean(rec.multiplyCoins, `${label}.multiplyCoins`),
  };
}

function readConversionPerformance(value: unknown, label: string) {
  const rec = asRecord(value, label);
  return {
    stageProbability: asArray(
      rec.stageProbability,
      `${label}.stageProbability`,
    ).map((item, idx) => asShare(item, `${label}.stageProbability[${idx}]`)),
    spinsGrantedPerRound: asShare(
      rec.spinsGrantedPerRound,
      `${label}.spinsGrantedPerRound`,
    ),
  };
}

function readFeature(value: unknown, idx: number): ParSheetFeatureSpec {
  const label = `features[${idx}]`;
  const rec = asRecord(value, label);
  const trigger = asRecord(rec.trigger, `${label}.trigger`);
  const behaviorRec = asRecord(rec.behavior, `${label}.behavior`);
  const behaviorKind = asString(behaviorRec.kind, `${label}.behavior.kind`);
  let behavior: ParSheetFeatureBehaviorSpec;
  if (behaviorKind === "additive") {
    behavior = {
      kind: "additive",
      initialSpins: asCount(
        behaviorRec.initialSpins,
        `${label}.behavior.initialSpins`,
      ),
      retriggerThreshold: asCount(
        behaviorRec.retriggerThreshold,
        `${label}.behavior.retriggerThreshold`,
      ),
      retriggerSpins: asCount(
        behaviorRec.retriggerSpins,
        `${label}.behavior.retriggerSpins`,
      ),
      multiplier: readMultiplierConfig(
        behaviorRec.multiplier,
        `${label}.behavior.multiplier`,
      ),
    };
  } else if (behaviorKind === "reset") {
    const fullGridBonus = asOptionalDecimalString(
      behaviorRec.fullGridBonus,
      `${label}.behavior.fullGridBonus`,
      20,
    );
    const fullGridBonusMultiple = asOptionalString(
      behaviorRec.fullGridBonusMultiple,
      `${label}.behavior.fullGridBonusMultiple`,
    );
    behavior = {
      kind: "reset",
      initialSpins: asCount(
        behaviorRec.initialSpins,
        `${label}.behavior.initialSpins`,
      ),
      carryTriggerHolds: asBoolean(
        behaviorRec.carryTriggerHolds,
        `${label}.behavior.carryTriggerHolds`,
      ),
      ...(fullGridBonus !== undefined ? { fullGridBonus } : {}),
      ...(fullGridBonusMultiple !== undefined ? { fullGridBonusMultiple } : {}),
      multiplier: readMultiplierConfig(
        behaviorRec.multiplier,
        `${label}.behavior.multiplier`,
      ),
    };
  } else if (behaviorKind === "symbol-conversion") {
    behavior = {
      kind: "symbol-conversion",
      initialSpins: asCount(
        behaviorRec.initialSpins,
        `${label}.behavior.initialSpins`,
      ),
      stageMarkers: asCount(
        behaviorRec.stageMarkers,
        `${label}.behavior.stageMarkers`,
      ),
      stageSpins: asCount(
        behaviorRec.stageSpins,
        `${label}.behavior.stageSpins`,
      ),
      sources: asStringArray(behaviorRec.sources, `${label}.behavior.sources`),
      destination: asString(
        behaviorRec.destination,
        `${label}.behavior.destination`,
      ),
    };
  } else {
    fail(`${label}.behavior.kind is not a known feature behavior`);
  }
  return {
    modeId: asString(rec.modeId, `${label}.modeId`),
    priority: asCount(rec.priority, `${label}.priority`),
    trigger: {
      symbolId: asString(trigger.symbolId, `${label}.trigger.symbolId`),
      from: asStringArray(trigger.from, `${label}.trigger.from`),
      entryThreshold: asCount(
        trigger.entryThreshold,
        `${label}.trigger.entryThreshold`,
      ),
      timing: asEnum(
        trigger.timing,
        triggerTimingValues,
        `${label}.trigger.timing`,
      ),
    },
    behavior,
  };
}

function readDistributionSummary(
  value: unknown,
  label: string,
): ParSheetDistributionSummary {
  const rec = asRecord(value, label);
  const mean = asOptionalShare(rec.mean, `${label}.mean`);
  const variance = asOptionalShare(rec.variance, `${label}.variance`);
  const standardDeviation = asOptionalFiniteNumber(
    rec.standardDeviation,
    `${label}.standardDeviation`,
  );
  const volatilityIndex = asOptionalFiniteNumber(
    rec.volatilityIndex,
    `${label}.volatilityIndex`,
  );
  const coefficientOfVariation = asOptionalFiniteNumber(
    rec.coefficientOfVariation,
    `${label}.coefficientOfVariation`,
  );
  const skewness = asOptionalFiniteNumber(rec.skewness, `${label}.skewness`);
  let quantiles: ParSheetQuantiles | undefined;
  if (rec.quantiles !== undefined && rec.quantiles !== null) {
    const q = asRecord(rec.quantiles, `${label}.quantiles`);
    quantiles = {
      p50: asDecimalString(q.p50, `${label}.quantiles.p50`, 39),
      p95: asDecimalString(q.p95, `${label}.quantiles.p95`, 39),
      p99: asDecimalString(q.p99, `${label}.quantiles.p99`, 39),
    };
  }
  const maxObservedPayout = asOptionalDecimalString(
    rec.maxObservedPayout,
    `${label}.maxObservedPayout`,
    39,
  );
  const maxObservedMultiple = asOptionalString(
    rec.maxObservedMultiple,
    `${label}.maxObservedMultiple`,
  );
  const capFrequency = asOptionalShare(
    rec.capFrequency,
    `${label}.capFrequency`,
  );
  const tailOdds = asArray(rec.tailOdds, `${label}.tailOdds`).map(
    (item, idx) => {
      const t = asRecord(item, `${label}.tailOdds[${idx}]`);
      const oneIn = asOptionalShare(t.oneIn, `${label}.tailOdds[${idx}].oneIn`);
      return {
        label: asString(t.label, `${label}.tailOdds[${idx}].label`),
        threshold: asDecimalString(
          t.threshold,
          `${label}.tailOdds[${idx}].threshold`,
          39,
        ),
        inclusive: asBoolean(
          t.inclusive,
          `${label}.tailOdds[${idx}].inclusive`,
        ),
        probability: asShare(
          t.probability,
          `${label}.tailOdds[${idx}].probability`,
        ),
        ...(oneIn !== undefined ? { oneIn } : {}),
      };
    },
  );
  const payoutBands = asArray(rec.payoutBands, `${label}.payoutBands`).map(
    (item, idx) => {
      const b = asRecord(item, `${label}.payoutBands[${idx}]`);
      const upperExclusive = asOptionalDecimalString(
        b.upperExclusive,
        `${label}.payoutBands[${idx}].upperExclusive`,
        39,
      );
      const bandMean = asOptionalShare(
        b.mean,
        `${label}.payoutBands[${idx}].mean`,
      );
      const varianceShare = asOptionalShare(
        b.varianceShare,
        `${label}.payoutBands[${idx}].varianceShare`,
      );
      return {
        label: asString(b.label, `${label}.payoutBands[${idx}].label`),
        lower: asDecimalString(
          b.lower,
          `${label}.payoutBands[${idx}].lower`,
          39,
        ),
        ...(upperExclusive !== undefined ? { upperExclusive } : {}),
        outcomeCount: asCount(
          b.outcomeCount,
          `${label}.payoutBands[${idx}].outcomeCount`,
        ),
        probability: asShare(
          b.probability,
          `${label}.payoutBands[${idx}].probability`,
        ),
        rtp: asShare(b.rtp, `${label}.payoutBands[${idx}].rtp`),
        ...(bandMean !== undefined ? { mean: bandMean } : {}),
        ...(varianceShare !== undefined ? { varianceShare } : {}),
      };
    },
  );
  const payoutLedger =
    rec.payoutLedger === undefined || rec.payoutLedger === null
      ? undefined
      : asArray(rec.payoutLedger, `${label}.payoutLedger`).map((item, idx) => {
          const e = asRecord(item, `${label}.payoutLedger[${idx}]`);
          const varianceShare = asOptionalShare(
            e.varianceShare,
            `${label}.payoutLedger[${idx}].varianceShare`,
          );
          return {
            payout: asDecimalString(
              e.payout,
              `${label}.payoutLedger[${idx}].payout`,
              39,
            ),
            multiple: asString(
              e.multiple,
              `${label}.payoutLedger[${idx}].multiple`,
            ),
            probability: asShare(
              e.probability,
              `${label}.payoutLedger[${idx}].probability`,
            ),
            oneIn: asShare(e.oneIn, `${label}.payoutLedger[${idx}].oneIn`),
            rtp: asShare(e.rtp, `${label}.payoutLedger[${idx}].rtp`),
            ...(varianceShare !== undefined ? { varianceShare } : {}),
          };
        });

  return {
    coverage: asShare(rec.coverage, `${label}.coverage`),
    missing: asShare(rec.missing, `${label}.missing`),
    rtp: asShare(rec.rtp, `${label}.rtp`),
    ...(mean !== undefined ? { mean } : {}),
    hitRate: asShare(rec.hitRate, `${label}.hitRate`),
    profitRate: asShare(rec.profitRate, `${label}.profitRate`),
    breakEvenRate: asShare(rec.breakEvenRate, `${label}.breakEvenRate`),
    partialReturnRate: asShare(
      rec.partialReturnRate,
      `${label}.partialReturnRate`,
    ),
    zeroWinRate: asShare(rec.zeroWinRate, `${label}.zeroWinRate`),
    ...(variance !== undefined ? { variance } : {}),
    ...(standardDeviation !== undefined ? { standardDeviation } : {}),
    ...(volatilityIndex !== undefined ? { volatilityIndex } : {}),
    ...(coefficientOfVariation !== undefined ? { coefficientOfVariation } : {}),
    ...(skewness !== undefined ? { skewness } : {}),
    ...(quantiles !== undefined ? { quantiles } : {}),
    ...(maxObservedPayout !== undefined ? { maxObservedPayout } : {}),
    ...(maxObservedMultiple !== undefined ? { maxObservedMultiple } : {}),
    ...(capFrequency !== undefined ? { capFrequency } : {}),
    tailOdds,
    payoutBands,
    ...(payoutLedger !== undefined ? { payoutLedger } : {}),
  };
}

function readNatural(value: unknown): ParSheetNaturalDistribution {
  const rec = asRecord(value, "natural");
  const status = asString(rec.status, "natural.status");
  if (status === "enumerated") {
    const uncappedMaximum = asOptionalDecimalString(
      rec.uncappedMaximum,
      "natural.uncappedMaximum",
      39,
    );
    return {
      status: "enumerated",
      combinations: asDecimalString(rec.combinations, "natural.combinations"),
      clippedAtCap: asBoolean(rec.clippedAtCap, "natural.clippedAtCap"),
      ...(uncappedMaximum !== undefined ? { uncappedMaximum } : {}),
      summary: readDistributionSummary(rec.summary, "natural.summary"),
    };
  }
  if (status === "multi-spin") {
    return {
      status: "multi-spin",
      evaluatorVersion: asCount(
        rec.evaluatorVersion,
        "natural.evaluatorVersion",
      ),
    };
  }
  if (status === "combination-limit-exceeded") {
    return {
      status: "combination-limit-exceeded",
      combinations: asDecimalString(rec.combinations, "natural.combinations"),
      limit: asCount(rec.limit, "natural.limit"),
    };
  }
  if (status === "unsupported-evaluator") {
    return {
      status: "unsupported-evaluator",
      evaluatorVersion: asCount(
        rec.evaluatorVersion,
        "natural.evaluatorVersion",
      ),
    };
  }
  fail("natural.status is unknown");
}

function readBreakdown(value: unknown): ParSheetBreakdownSummary {
  const rec = asRecord(value, "breakdown");
  const unexamined = asRecord(
    rec.unexaminedBudget,
    "breakdown.unexaminedBudget",
  );
  return {
    coverage: asShare(rec.coverage, "breakdown.coverage"),
    missing: asShare(rec.missing, "breakdown.missing"),
    creditedRtp: asShare(rec.creditedRtp, "breakdown.creditedRtp"),
    seeds: asCount(rec.seeds, "breakdown.seeds"),
    grids: asCount(rec.grids, "breakdown.grids"),
    patterns: asCount(rec.patterns, "breakdown.patterns"),
    experiences: asCount(rec.experiences, "breakdown.experiences"),
    unexaminedBudget: {
      probability: asShare(
        unexamined.probability,
        "breakdown.unexaminedBudget.probability",
      ),
      rtp: asShare(unexamined.rtp, "breakdown.unexaminedBudget.rtp"),
      isComplete: asBoolean(
        unexamined.isComplete,
        "breakdown.unexaminedBudget.isComplete",
      ),
    },
    modeRtp: asArray(rec.modeRtp, "breakdown.modeRtp").map((item, idx) => {
      const m = asRecord(item, `breakdown.modeRtp[${idx}]`);
      const shareOfRtp = asOptionalShare(
        m.shareOfRtp,
        `breakdown.modeRtp[${idx}].shareOfRtp`,
      );
      return {
        modePath: asStringArray(
          m.modePath,
          `breakdown.modeRtp[${idx}].modePath`,
        ),
        rtp: asShare(m.rtp, `breakdown.modeRtp[${idx}].rtp`),
        ...(shareOfRtp !== undefined ? { shareOfRtp } : {}),
      };
    }),
    featurePerformance: asArray(
      rec.featurePerformance,
      "breakdown.featurePerformance",
    ).map((item, idx) => {
      const f = asRecord(item, `breakdown.featurePerformance[${idx}]`);
      const oneIn = asOptionalShare(
        f.oneIn,
        `breakdown.featurePerformance[${idx}].oneIn`,
      );
      const avgWinPerEntry = asOptionalShare(
        f.avgWinPerEntry,
        `breakdown.featurePerformance[${idx}].avgWinPerEntry`,
      );
      return {
        modePath: asStringArray(
          f.modePath,
          `breakdown.featurePerformance[${idx}].modePath`,
        ),
        entryProbability: asShare(
          f.entryProbability,
          `breakdown.featurePerformance[${idx}].entryProbability`,
        ),
        ...(oneIn !== undefined ? { oneIn } : {}),
        visitsPerRound: asShare(
          f.visitsPerRound,
          `breakdown.featurePerformance[${idx}].visitsPerRound`,
        ),
        retriggersPerRound: asShare(
          f.retriggersPerRound,
          `breakdown.featurePerformance[${idx}].retriggersPerRound`,
        ),
        resetsPerRound: asShare(
          f.resetsPerRound,
          `breakdown.featurePerformance[${idx}].resetsPerRound`,
        ),
        rtp: asShare(f.rtp, `breakdown.featurePerformance[${idx}].rtp`),
        ...(avgWinPerEntry !== undefined ? { avgWinPerEntry } : {}),
        ...(f.conversion !== undefined && f.conversion !== null
          ? {
              conversion: readConversionPerformance(
                f.conversion,
                `breakdown.featurePerformance[${idx}].conversion`,
              ),
            }
          : {}),
      };
    }),
    symbolRtp: asArray(rec.symbolRtp, "breakdown.symbolRtp").map(
      (item, idx) => {
        const s = asRecord(item, `breakdown.symbolRtp[${idx}]`);
        const shareOfRtp = asOptionalShare(
          s.shareOfRtp,
          `breakdown.symbolRtp[${idx}].shareOfRtp`,
        );
        return {
          symbolId: asString(
            s.symbolId,
            `breakdown.symbolRtp[${idx}].symbolId`,
          ),
          rtp: asShare(s.rtp, `breakdown.symbolRtp[${idx}].rtp`),
          ...(shareOfRtp !== undefined ? { shareOfRtp } : {}),
        };
      },
    ),
    ruleRtp: asArray(rec.ruleRtp, "breakdown.ruleRtp").map((item, idx) => {
      const r = asRecord(item, `breakdown.ruleRtp[${idx}]`);
      const ruleId = asOptionalString(
        r.ruleId,
        `breakdown.ruleRtp[${idx}].ruleId`,
      );
      const shareOfRtp = asOptionalShare(
        r.shareOfRtp,
        `breakdown.ruleRtp[${idx}].shareOfRtp`,
      );
      return {
        modePath: asStringArray(
          r.modePath,
          `breakdown.ruleRtp[${idx}].modePath`,
        ),
        ...(ruleId !== undefined ? { ruleId } : {}),
        rtp: asShare(r.rtp, `breakdown.ruleRtp[${idx}].rtp`),
        ...(shareOfRtp !== undefined ? { shareOfRtp } : {}),
      };
    }),
    awards: asArray(rec.awards, "breakdown.awards").map((item, idx) => {
      const a = asRecord(item, `breakdown.awards[${idx}]`);
      const ruleId = asOptionalString(
        a.ruleId,
        `breakdown.awards[${idx}].ruleId`,
      );
      const lineId = asOptionalString(
        a.lineId,
        `breakdown.awards[${idx}].lineId`,
      );
      const symbolId = asOptionalString(
        a.symbolId,
        `breakdown.awards[${idx}].symbolId`,
      );
      const shareOfRtp = asOptionalShare(
        a.shareOfRtp,
        `breakdown.awards[${idx}].shareOfRtp`,
      );
      return {
        modePath: asStringArray(
          a.modePath,
          `breakdown.awards[${idx}].modePath`,
        ),
        ...(ruleId !== undefined ? { ruleId } : {}),
        ...(lineId !== undefined ? { lineId } : {}),
        ...(symbolId !== undefined ? { symbolId } : {}),
        rtp: asShare(a.rtp, `breakdown.awards[${idx}].rtp`),
        ...(shareOfRtp !== undefined ? { shareOfRtp } : {}),
      };
    }),
    tags: asArray(rec.tags, "breakdown.tags").map((item, idx) => {
      const t = asRecord(item, `breakdown.tags[${idx}]`);
      const shareOfRtp = asOptionalShare(
        t.shareOfRtp,
        `breakdown.tags[${idx}].shareOfRtp`,
      );
      return {
        tag: asString(t.tag, `breakdown.tags[${idx}].tag`),
        rtp: asShare(t.rtp, `breakdown.tags[${idx}].rtp`),
        ...(shareOfRtp !== undefined ? { shareOfRtp } : {}),
      };
    }),
  };
}

function readDiversityMinima(
  value: unknown,
  label: string,
): ParSheetDiversityMinima {
  const rec = asRecord(value, label);
  return {
    distinctSeeds: asCount(rec.distinctSeeds, `${label}.distinctSeeds`),
    grids: asCount(rec.grids, `${label}.grids`),
    patterns: asCount(rec.patterns, `${label}.patterns`),
    experiences: asCount(rec.experiences, `${label}.experiences`),
  };
}

function readVerification(value: unknown): ParSheetVerificationSummary {
  const rec = asRecord(value, "verification");
  let maximumReturn: ParSheetMaximumReturnStats | undefined;
  if (rec.maximumReturn !== undefined && rec.maximumReturn !== null) {
    const mr = asRecord(rec.maximumReturn, "verification.maximumReturn");
    const rawMaximum = asOptionalDecimalString(
      mr.rawMaximum,
      "verification.maximumReturn.rawMaximum",
      39,
    );
    const creditedMaximum = asOptionalDecimalString(
      mr.creditedMaximum,
      "verification.maximumReturn.creditedMaximum",
      39,
    );
    maximumReturn = {
      policy: readMaximumReturnPolicy(
        mr.policy,
        "verification.maximumReturn.policy",
      ),
      atOrAboveLimit: asCount(
        mr.atOrAboveLimit,
        "verification.maximumReturn.atOrAboveLimit",
      ),
      overLimit: asCount(mr.overLimit, "verification.maximumReturn.overLimit"),
      clipped: asCount(mr.clipped, "verification.maximumReturn.clipped"),
      excluded: asCount(mr.excluded, "verification.maximumReturn.excluded"),
      ...(rawMaximum !== undefined ? { rawMaximum } : {}),
      ...(creditedMaximum !== undefined ? { creditedMaximum } : {}),
    };
  }
  return {
    eligibility: asEnum(
      rec.eligibility,
      eligibilityValues,
      "verification.eligibility",
    ),
    searchedSeeds: asCount(rec.searchedSeeds, "verification.searchedSeeds"),
    seedBudget: asCount(rec.seedBudget, "verification.seedBudget"),
    retainedSeeds: asCount(rec.retainedSeeds, "verification.retainedSeeds"),
    unclassifiedAttempts: asCount(
      rec.unclassifiedAttempts,
      "verification.unclassifiedAttempts",
    ),
    retentionPolicy: asEnum(
      rec.retentionPolicy,
      retentionPolicyValues,
      "verification.retentionPolicy",
    ),
    saturated: asBoolean(rec.saturated, "verification.saturated"),
    missingProbability: asShare(
      rec.missingProbability,
      "verification.missingProbability",
    ),
    coveredBuckets: asCount(rec.coveredBuckets, "verification.coveredBuckets"),
    totalBuckets: asCount(rec.totalBuckets, "verification.totalBuckets"),
    shortfalls: asArray(rec.shortfalls, "verification.shortfalls").map(
      (item, idx) => {
        const s = asRecord(item, `verification.shortfalls[${idx}]`);
        return {
          scope: asEnum(
            s.scope,
            coverageScopeValues,
            `verification.shortfalls[${idx}].scope`,
          ),
          lower: asDecimalString(
            s.lower,
            `verification.shortfalls[${idx}].lower`,
            20,
          ),
          upper: asDecimalString(
            s.upper,
            `verification.shortfalls[${idx}].upper`,
            20,
          ),
          required: readDiversityMinima(
            s.required,
            `verification.shortfalls[${idx}].required`,
          ),
          actual: readDiversityMinima(
            s.actual,
            `verification.shortfalls[${idx}].actual`,
          ),
        };
      },
    ),
    seedShortfalls: asArray(
      rec.seedShortfalls,
      "verification.seedShortfalls",
    ).map((item, idx) => {
      const s = asRecord(item, `verification.seedShortfalls[${idx}]`);
      return {
        scope: asEnum(
          s.scope,
          coverageScopeValues,
          `verification.seedShortfalls[${idx}].scope`,
        ),
        lower: asDecimalString(
          s.lower,
          `verification.seedShortfalls[${idx}].lower`,
          20,
        ),
        upper: asDecimalString(
          s.upper,
          `verification.seedShortfalls[${idx}].upper`,
          20,
        ),
        required: asDecimalString(
          s.required,
          `verification.seedShortfalls[${idx}].required`,
          20,
        ),
        actual: asDecimalString(
          s.actual,
          `verification.seedShortfalls[${idx}].actual`,
          20,
        ),
      };
    }),
    blockingReasons: asStringArray(
      rec.blockingReasons,
      "verification.blockingReasons",
    ),
    ...(maximumReturn !== undefined ? { maximumReturn } : {}),
    hasPatternPins: asBoolean(
      rec.hasPatternPins,
      "verification.hasPatternPins",
    ),
    hasDiversityFits: asBoolean(
      rec.hasDiversityFits,
      "verification.hasDiversityFits",
    ),
    buckets: asArray(rec.buckets, "verification.buckets").map((item, idx) => {
      const b = asRecord(item, `verification.buckets[${idx}]`);
      const missingStatus = asOptionalEnum(
        b.missingStatus,
        payoutStatusValues,
        `verification.buckets[${idx}].missingStatus`,
      );
      const retentionCap = asOptionalCount(
        b.retentionCap,
        `verification.buckets[${idx}].retentionCap`,
      );
      return {
        payout: asDecimalString(
          b.payout,
          `verification.buckets[${idx}].payout`,
          20,
        ),
        multiple: asString(b.multiple, `verification.buckets[${idx}].multiple`),
        probability: asShare(
          b.probability,
          `verification.buckets[${idx}].probability`,
        ),
        retainedSeeds: asCount(
          b.retainedSeeds,
          `verification.buckets[${idx}].retainedSeeds`,
        ),
        diversity: readDiversityMinima(
          b.diversity,
          `verification.buckets[${idx}].diversity`,
        ),
        ...(missingStatus !== undefined ? { missingStatus } : {}),
        ...(retentionCap !== undefined ? { retentionCap } : {}),
        saturated: asBoolean(
          b.saturated,
          `verification.buckets[${idx}].saturated`,
        ),
      };
    }),
  };
}

function readVisuals(value: unknown): ParSheetVisuals {
  try {
    return readParSheetVisuals(value);
  } catch (error) {
    fail(`visuals: ${error instanceof Error ? error.message : "invalid"}`);
  }
}

/**
 * Strictly validates an untrusted JSON payload against the Rust `ParSheet` schema v1.
 */
export function readParSheet(value: unknown): ParSheet {
  const rec = asRecord(value, "parSheet");
  const schemaVersion = asCount(rec.schemaVersion, "schemaVersion");
  if (schemaVersion !== 1) {
    fail("unsupported schemaVersion");
  }
  const optionsRec = asRecord(rec.options, "options");
  const planned =
    rec.planned === undefined || rec.planned === null
      ? undefined
      : readDistributionSummary(rec.planned, "planned");
  const finalPool =
    rec.finalPool === undefined || rec.finalPool === null
      ? undefined
      : readDistributionSummary(rec.finalPool, "finalPool");
  const breakdown =
    rec.breakdown === undefined || rec.breakdown === null
      ? undefined
      : readBreakdown(rec.breakdown);
  const verification =
    rec.verification === undefined || rec.verification === null
      ? undefined
      : readVerification(rec.verification);
  const visuals =
    rec.visuals === undefined ? undefined : readVisuals(rec.visuals);

  return {
    schemaVersion: 1,
    scope: asEnum(rec.scope, scopeValues, "scope"),
    options: {
      includeReelStrips: asBoolean(
        optionsRec.includeReelStrips,
        "options.includeReelStrips",
      ),
      includePayoutLedger: asBoolean(
        optionsRec.includePayoutLedger,
        "options.includePayoutLedger",
      ),
      // The server omits this option when it is off.
      includeVisualKit:
        optionsRec.includeVisualKit !== undefined &&
        asBoolean(optionsRec.includeVisualKit, "options.includeVisualKit"),
    },
    metadata: readMetadata(rec.metadata),
    modes: asArray(rec.modes, "modes").map((mode, idx) => readMode(mode, idx)),
    features: asArray(rec.features, "features").map((feature, idx) =>
      readFeature(feature, idx),
    ),
    natural: readNatural(rec.natural),
    ...(planned !== undefined ? { planned } : {}),
    ...(finalPool !== undefined ? { finalPool } : {}),
    ...(breakdown !== undefined ? { breakdown } : {}),
    ...(verification !== undefined ? { verification } : {}),
    ...(visuals !== undefined ? { visuals } : {}),
  };
}

export type SerializedDraftParSheet =
  | { readonly ok: true; readonly draft: unknown; readonly cap?: string }
  | { readonly ok: false; readonly message: string };

export function serializeDraftForParSheet(
  draft: LinesDraft,
): SerializedDraftParSheet {
  try {
    const parsed: unknown = JSON.parse(linesAuthoringJson(draft));
    const capValue = resolveActiveTargets(draft).mix.cap;
    const cap =
      capValue > 0n && capValue <= maxU64 ? capValue.toString() : undefined;
    return {
      ok: true,
      draft: parsed,
      ...(cap !== undefined ? { cap } : {}),
    };
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof Error && error.message.trim().length > 0
          ? error.message
          : "Current draft cannot be serialized for PAR sheet preview.",
    };
  }
}

/** Only presentation fields: the math goes through `serializeDraftForParSheet`. */
export function visualDraftForParSheet({
  themeKit,
  symbols,
}: LinesDraft): ParSheetVisualDraft {
  return {
    ...(themeKit && { themeKit }),
    symbols: symbols.map(({ id, name, color, icon, artwork }) => ({
      id,
      name,
      color,
      icon,
      ...(artwork && { artwork }),
    })),
  };
}

function sanitizeClientTitle(title: string | undefined): string | undefined {
  if (title === undefined) return undefined;
  const trimmed = title.trim();
  if (trimmed.length === 0) return undefined;
  return (
    Array.from(trimmed).slice(0, maxTitleChars).join("").trim() || undefined
  );
}

function buildRequest(
  target: ParSheetTarget,
  format: ParSheetFormat,
  options: ParSheetOptions,
  disposition?: ParSheetDisposition,
): { readonly url: string; readonly body: Record<string, unknown> } {
  const title = sanitizeClientTitle(target.title);
  if (target.kind === "run") {
    const { run, owner } = target;
    if (
      !jobIdPattern.test(run.id) ||
      !digestPattern.test(run.inputDigest) ||
      !digestPattern.test(run.resultDigest)
    ) {
      throw new ParSheetValidationError("Invalid generation run reference.");
    }
    return {
      url: `/api/generation/jobs/${run.id}/par-sheet`,
      body: {
        owner,
        inputDigest: run.inputDigest,
        resultDigest: run.resultDigest,
        format,
        ...(title !== undefined ? { title } : {}),
        includeReelStrips: options.includeReelStrips,
        includePayoutLedger: options.includePayoutLedger,
        includeVisualKit: options.includeVisualKit,
        ...(disposition !== undefined ? { disposition } : {}),
      },
    };
  }
  return {
    url: "/api/studio/par-sheet",
    body: {
      draft: target.draft,
      format,
      ...(title !== undefined ? { title } : {}),
      ...(target.cap !== undefined ? { cap: target.cap } : {}),
      ...(target.enumerationLimit !== undefined
        ? { enumerationLimit: target.enumerationLimit }
        : {}),
      includeReelStrips: options.includeReelStrips,
      includePayoutLedger: options.includePayoutLedger,
      includeVisualKit: options.includeVisualKit,
      ...(options.includeVisualKit && {
        gameId: target.gameId,
        visualDraft: target.visualDraft,
      }),
      ...(disposition !== undefined ? { disposition } : {}),
    },
  };
}

async function parseErrorResponse(
  response: Response,
): Promise<ParSheetRequestError> {
  let message = "Could not generate PAR sheet. Try again.";
  let code: string | undefined;
  let resource: string | undefined;
  const data: unknown = await response.json().catch(() => null);
  if (data && typeof data === "object" && "error" in data) {
    const err = data.error;
    if (err && typeof err === "object") {
      if ("message" in err && typeof err.message === "string") {
        message = err.message;
      }
      if ("code" in err && typeof err.code === "string") {
        code = err.code;
      }
      if ("path" in err && typeof err.path === "string") {
        resource = err.path;
      }
    }
  }
  return new ParSheetRequestError(response.status, message, code, resource);
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

function parseFilename(
  header: string | null,
  format: Exclude<ParSheetFormat, "json">,
): string {
  const match = header ? filenamePattern.exec(header) : null;
  if (match?.[1]) return match[1];
  const ext = format === "markdown" ? "md" : format;
  return `game-par-sheet.${ext}`;
}

async function fetchVerifiedBytes(
  target: ParSheetTarget,
  format: ParSheetFormat,
  options: ParSheetOptions,
  signal: AbortSignal,
  disposition?: ParSheetDisposition,
): Promise<{
  readonly bytes: ArrayBuffer;
  readonly etag: string;
  readonly contentDisposition: string | null;
}> {
  if (target.kind === "run") {
    await requireGenerationOwner(target.owner, signal);
  }
  const { url, body } = buildRequest(target, format, options, disposition);
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
    signal,
  });
  if (!response.ok) {
    if (response.status === 401 && !signal.aborted) reportUnauthenticated();
    throw await parseErrorResponse(response);
  }
  const etagHeader = response.headers.get("ETag") ?? "";
  const etagMatch = etagPattern.exec(etagHeader);
  const expectedDigest = etagMatch?.[1];
  if (!expectedDigest) {
    throw new ParSheetIntegrityError(
      "PAR sheet response is missing a valid SHA-256 ETag.",
    );
  }
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength === 0 || bytes.byteLength > maxParSheetBytes) {
    throw new ParSheetIntegrityError(
      "PAR sheet response size is outside the allowed bounds.",
    );
  }
  const actualDigest = await sha256Hex(bytes);
  if (actualDigest !== expectedDigest) {
    throw new ParSheetIntegrityError(
      "PAR sheet SHA-256 checksum did not match its ETag.",
    );
  }
  if (target.kind === "run") {
    await requireGenerationOwner(target.owner, signal);
  }
  signal.throwIfAborted();
  return {
    bytes,
    etag: expectedDigest,
    contentDisposition: response.headers.get("Content-Disposition"),
  };
}

export async function fetchParSheet(
  target: ParSheetTarget,
  options: ParSheetOptions,
  signal: AbortSignal,
): Promise<{ readonly sheet: ParSheet; readonly etag: string }> {
  const { bytes, etag } = await fetchVerifiedBytes(
    target,
    "json",
    options,
    signal,
    "inline",
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new ParSheetValidationError(
      "Studio received malformed JSON for the PAR sheet.",
    );
  }
  return { sheet: readParSheet(parsed), etag };
}

const formatMimeTypes: Readonly<
  Record<Exclude<ParSheetFormat, "json">, string>
> = {
  markdown: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  html: "text/html; charset=utf-8",
};

export async function downloadParSheetFile(
  target: ParSheetTarget,
  format: Exclude<ParSheetFormat, "json">,
  options: ParSheetOptions,
  signal: AbortSignal,
): Promise<{ readonly filename: string; readonly etag: string }> {
  const { bytes, etag, contentDisposition } = await fetchVerifiedBytes(
    target,
    format,
    options,
    signal,
    "attachment",
  );
  const filename = parseFilename(contentDisposition, format);
  const url = URL.createObjectURL(
    new Blob([bytes], { type: formatMimeTypes[format] }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return { filename, etag };
}

export async function copyParSheetMarkdown(
  target: ParSheetTarget,
  options: ParSheetOptions,
  signal: AbortSignal,
): Promise<{ readonly etag: string }> {
  const { bytes, etag } = await fetchVerifiedBytes(
    target,
    "markdown",
    options,
    signal,
    "inline",
  );
  const markdown = new TextDecoder().decode(bytes);
  if (
    !navigator.clipboard ||
    typeof navigator.clipboard.writeText !== "function"
  ) {
    throw new Error("Clipboard copy is not available in this browser.");
  }
  await navigator.clipboard.writeText(markdown);
  return { etag };
}

export interface PrintParSheetOptions {
  readonly cleanupDelayMs?: number;
  readonly loadTimeoutMs?: number;
}

/**
 * Fetches verified zero-script print-ready HTML and prints via a temporary
 * off-screen `blob:` `<iframe>` (no popups, no `dangerouslySetInnerHTML`, CSP-safe).
 */
export async function printParSheetPdf(
  target: ParSheetTarget,
  options: ParSheetOptions,
  signal: AbortSignal,
  printOptions: PrintParSheetOptions = {},
): Promise<{ readonly etag: string }> {
  const { bytes, etag } = await fetchVerifiedBytes(
    target,
    "html",
    options,
    signal,
    "inline",
  );
  const blobUrl = URL.createObjectURL(
    new Blob([bytes], { type: formatMimeTypes.html }),
  );
  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  iframe.style.opacity = "0";
  iframe.style.pointerEvents = "none";
  iframe.setAttribute("aria-hidden", "true");
  iframe.setAttribute("data-par-sheet-print-frame", "true");
  iframe.title = "PAR sheet print frame";

  const cleanupDelayMs = printOptions.cleanupDelayMs ?? 60_000;
  const loadTimeoutMs = printOptions.loadTimeoutMs ?? 15_000;

  return new Promise<{ readonly etag: string }>((resolve, reject) => {
    let settled = false;
    let cleaned = false;
    let frameWindow: Window | null = null;
    let loadTimer: ReturnType<typeof setTimeout> | undefined;
    let fallbackTimer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      if (loadTimer !== undefined) {
        clearTimeout(loadTimer);
        loadTimer = undefined;
      }
      if (fallbackTimer !== undefined) {
        clearTimeout(fallbackTimer);
        fallbackTimer = undefined;
      }
      signal.removeEventListener("abort", onAbort);
      try {
        frameWindow?.removeEventListener("afterprint", cleanup);
      } catch {
        // Ignore cross-lifecycle listener cleanup errors.
      }
      iframe.onload = null;
      iframe.onerror = null;
      iframe.remove();
      URL.revokeObjectURL(blobUrl);
    };

    const onAbort = () => {
      cleanup();
      if (!settled) {
        settled = true;
        reject(new DOMException("PAR sheet print aborted.", "AbortError"));
      }
    };

    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });

    iframe.onload = () => {
      if (settled || cleaned) return;
      iframe.onload = null;
      iframe.onerror = null;
      if (loadTimer !== undefined) {
        clearTimeout(loadTimer);
        loadTimer = undefined;
      }
      if (signal.aborted) {
        onAbort();
        return;
      }
      frameWindow = iframe.contentWindow;
      if (!frameWindow || typeof frameWindow.print !== "function") {
        cleanup();
        settled = true;
        reject(new Error("Browser print frame could not be initialized."));
        return;
      }
      frameWindow.addEventListener("afterprint", cleanup, { once: true });
      fallbackTimer = setTimeout(cleanup, cleanupDelayMs);
      try {
        frameWindow.focus();
        frameWindow.print();
        settled = true;
        resolve({ etag });
      } catch (error) {
        cleanup();
        settled = true;
        reject(
          error instanceof Error
            ? error
            : new Error("Browser print dialog could not be opened."),
        );
      }
    };

    iframe.onerror = () => {
      if (settled || cleaned) return;
      cleanup();
      settled = true;
      reject(new Error("Could not load PAR sheet document for printing."));
    };

    loadTimer = setTimeout(() => {
      if (settled || cleaned) return;
      cleanup();
      settled = true;
      reject(new Error("Timed out loading PAR sheet document for printing."));
    }, loadTimeoutMs);

    iframe.src = blobUrl;
    document.body.appendChild(iframe);
  });
}

export function parSheetMessage(error: unknown): string {
  if (error instanceof ParSheetRequestError) {
    if (error.code === "par_sheet_too_large") {
      return "PAR sheet exceeds the 8 MiB response cap. Turn off Full reel strips, Exact payout ledger or the visual theme & artwork and try again.";
    }
    return error.message;
  }
  if (
    error instanceof ParSheetIntegrityError ||
    error instanceof ParSheetValidationError
  ) {
    return error.message;
  }
  return error instanceof Error && !(error instanceof TypeError)
    ? error.message
    : "Could not load PAR sheet. Try again.";
}

/* Presentation-only formatters for Rust-authoritative ParSheet values */

export const PAR_SHEET_ABSENT = "—";

function shareToNumber(share: ParSheetShare): number {
  const n = BigInt(share.numerator);
  const d = BigInt(share.denominator);
  if (n === 0n) return 0;
  // Leading-53-bit scaling avoids BigInt-to-Number overflow on large denominators.
  const nBits = n.toString(2).length;
  const dBits = d.toString(2).length;
  const nShift = Math.max(0, nBits - 53);
  const dShift = Math.max(0, dBits - 53);
  const nTop = Number(n >> BigInt(nShift));
  const dTop = Number(d >> BigInt(dShift));
  return (nTop / dTop) * 2 ** (nShift - dShift);
}

export function formatParPercent(
  share: ParSheetShare | undefined,
  decimals = 2,
): string {
  if (!share) return PAR_SHEET_ABSENT;
  const value = shareToNumber(share) * 100;
  if (!Number.isFinite(value)) return PAR_SHEET_ABSENT;
  const clean = value === 0 ? 0 : value;
  return `${clean.toFixed(decimals)}%`;
}

export function formatParDecimal(
  value: number | undefined,
  decimals = 4,
): string {
  if (value === undefined || !Number.isFinite(value)) return PAR_SHEET_ABSENT;
  const clean = value === 0 ? 0 : value;
  return clean.toFixed(decimals);
}

export function formatParShareDecimal(
  share: ParSheetShare | undefined,
  decimals = 4,
): string {
  if (!share) return PAR_SHEET_ABSENT;
  return formatParDecimal(shareToNumber(share), decimals);
}

export function formatParShareMultiple(
  share: ParSheetShare | undefined,
  decimals = 4,
): string {
  if (!share) return PAR_SHEET_ABSENT;
  const value = shareToNumber(share);
  if (!Number.isFinite(value)) return PAR_SHEET_ABSENT;
  const clean = value === 0 ? 0 : value;
  return `${clean.toFixed(decimals)}×`;
}

export function formatParOneIn(share: ParSheetShare | undefined): string {
  if (!share) return PAR_SHEET_ABSENT;
  const value = shareToNumber(share);
  if (!Number.isFinite(value)) return PAR_SHEET_ABSENT;
  const clean = value === 0 ? 0 : value;
  return `1 in ${clean.toFixed(2)}`;
}

export function formatParWagerMultiple(millionths: string | undefined): string {
  if (millionths === undefined) return PAR_SHEET_ABSENT;
  const raw = BigInt(millionths);
  const whole = raw / 1_000_000n;
  const frac = raw % 1_000_000n;
  if (frac === 0n) return `${whole}×`;
  const trimmed = frac.toString().padStart(6, "0").replace(/0+$/u, "");
  return `${whole}.${trimmed}×`;
}

export function formatParRatio(share: ParSheetShare | undefined): string {
  if (!share) return PAR_SHEET_ABSENT;
  return `${share.numerator}/${share.denominator}`;
}
