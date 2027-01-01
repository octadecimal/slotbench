import type { JsonObject } from "./canonical-json.js";
import type { Share } from "./rational.js";
import type { VerifiedVisualKit } from "./visual-kit.js";

export type ArchiveKind =
  "v1-illustrative" | "run-package" | "round-counter-package";
export type RunPackageKind = "verified" | "development";

export type EventCapability =
  | "feature-transitions"
  | "scoped-variables"
  | "topology-win-rules"
  | "grid-transformations"
  | "locked-coins"
  | "alternate-wager"
  | "round-counter"
  | "scaled-collect"
  | "reel-shift"
  | "symbol-drops"
  | "symbol-conversion";

export interface RoundCounterConfig {
  readonly markerSymbolId: string;
  readonly wildSymbolId: string;
  readonly threshold: number;
}

export type WagerMode =
  | {
      readonly kind: "ante-bet";
      readonly id: string;
      readonly cost: bigint;
    }
  | {
      readonly kind: "buy-bonus";
      readonly id: string;
      readonly cost: bigint;
      readonly featureModeId: string;
    };

export type RetentionPolicy = "global-limit" | "per-bucket";
export type CoverageScope = "exact" | "remainder" | "whole-range";
export type MaximumReturnPolicyKind =
  "capped-continuation" | "natural-limit" | "pool-exclusion";

export type DiversityFamily =
  | "symbols"
  | "stacks"
  | "multiline"
  | "losing-grids"
  | "features"
  | "patterns"
  | "experiences";

export interface GridDimensions {
  readonly reels: number;
  readonly rows: number;
}

export interface GridLayout {
  readonly heights: readonly number[];
  readonly inactive: readonly (readonly [number, number])[];
}

export type ReelMove = readonly [
  reel: number,
  originalStop: number,
  finalStop: number,
];

export interface ReelShift {
  readonly marker: string;
  readonly reels: readonly number[];
  readonly strips: readonly (readonly string[])[];
}

/** Free Spins that unlock symbol types as markers are collected. */
export interface SymbolConversion {
  readonly marker: string;
  readonly sources: readonly string[];
  readonly destination: string;
}

/** The symbol drop option with the frozen strips, paylines and line awards. */
export interface SymbolDrops {
  readonly collector: string;
  readonly values: readonly (readonly [symbol: string, amount: bigint])[];
  readonly onlyWhenCollected: boolean;
  readonly strips: readonly (readonly string[])[];
  readonly lines: readonly { readonly id: string; readonly row: number }[];
  /** Line awards by symbol and then by run length. */
  readonly awards: ReadonlyMap<string, ReadonlyMap<number, bigint>>;
}

export interface MaximumReturnPolicy {
  readonly version: 1;
  readonly kind: MaximumReturnPolicyKind;
}

export interface MaximumReturnStats {
  readonly policy: MaximumReturnPolicy;
  readonly atOrAboveLimit: number;
  readonly overLimit: number;
  readonly clipped: number;
  readonly excluded: number;
  readonly rawMaximum: bigint | null;
  readonly creditedMaximum: bigint | null;
}

export interface RoundMaximumReturn {
  readonly policy: MaximumReturnPolicy;
  readonly rawAward: bigint;
  readonly creditedAward: bigint;
  readonly poolEligible: boolean;
}

export interface DiversityMinima {
  readonly distinctSeeds: number;
  readonly grids: number;
  readonly patterns: number;
  readonly experiences: number;
}

export interface SnapshotIdentity {
  readonly mathHash: string;
  readonly roundVersion: number;
  readonly evaluatorVersion: number;
  readonly streamVersion: number;
  readonly cap: bigint;
}

export interface ExactTarget {
  readonly payout: bigint;
  readonly probability: Share;
  readonly minima: DiversityMinima;
}

export interface RangeTarget {
  readonly lower: bigint;
  readonly upper: bigint;
  readonly probability: Share;
  readonly mean: Share | null;
  readonly minima: DiversityMinima;
  readonly rangeMinima: DiversityMinima;
}

export interface FrozenRange {
  readonly target: RangeTarget;
  readonly allocatedKeys: readonly bigint[];
}

export interface FrozenAllocation {
  readonly version: number;
  readonly identity: SnapshotIdentity;
  readonly exacts: readonly ExactTarget[];
  readonly ranges: readonly FrozenRange[];
  readonly hitRate: Share;
  readonly rtp: Share;
}

export interface GenerationSettings {
  readonly seedPrefix: readonly number[];
  readonly seedBudget: number;
  readonly evidenceSeeds: number;
  readonly enumerationLimit: number;
  readonly maxRetained: number;
  readonly retentionPolicy: RetentionPolicy;
}

export interface SeedRange {
  readonly start: number;
  readonly end: number;
}

export interface Checkpoint {
  readonly runHash: string;
  readonly ranges: readonly SeedRange[];
  readonly retainedOrdinals: readonly number[];
  readonly unclassifiedAttempts: number;
  /** Failed feasibility probes that the scan did not reach. */
  readonly unscannedProbeFailures?: number;
  readonly maximumReturn: MaximumReturnStats | undefined;
}

export interface FitPreferences {
  readonly priorities: ReadonlyMap<DiversityFamily, number>;
  readonly experienceMinima: ReadonlyMap<string, number>;
}

export interface DiversityFit {
  readonly preferences: FitPreferences;
  readonly units: ReadonlyMap<number, number>;
}

export type PatternPins = ReadonlyMap<bigint, ReadonlyMap<string, number>>;
export type DiversityFits = ReadonlyMap<bigint, DiversityFit>;

export interface SeedShortfall {
  readonly scope: CoverageScope;
  readonly lower: bigint;
  readonly upper: bigint;
  readonly required: bigint;
  readonly actual: bigint;
}

export interface RunOrigin {
  readonly runId: string;
  readonly revisionId: string | null;
  readonly inputDigest: string;
  readonly resultDigest: string;
}

export interface RunOdds {
  readonly totalMass: Share;
  readonly hitRate: Share;
  readonly rtp: Share;
  readonly roundCount: number;
  readonly eventCount: number;
}

export interface RunSupplements {
  readonly mathReport: boolean;
  readonly replayEvidence: boolean;
  readonly visualKit: boolean;
}

export interface RunPoolRound {
  readonly ordinal: number;
  readonly seed: readonly number[];
  readonly payout: bigint;
  readonly rawAward: bigint | undefined;
  readonly weight: Share;
}

export interface ArchiveFileEntry {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly rawBytes: Uint8Array;
}

export interface ParsedMathSummary {
  readonly tag: string;
  readonly evaluatorVersion: number;
  readonly streamVersion: number;
  readonly isComposed: boolean;
  readonly baseModeId: string;
  readonly modeIds: readonly string[];
  /** Union of the symbols in every mode, sorted by UTF-8 bytes. */
  readonly symbols: readonly string[];
  readonly dimensions: GridDimensions;
  readonly layout: GridLayout | undefined;
  readonly maximumReturnPolicy: MaximumReturnPolicy | undefined;
  readonly wagerMode: WagerMode | undefined;
  readonly wager: bigint;
  readonly hasUntilNoWin?: boolean;
  readonly roundCounter?: RoundCounterConfig | undefined;
  /** Base-spin factor for each winning grid in turn; the last one holds. */
  readonly cascadeMultipliers?: readonly number[] | undefined;
  readonly markerCollects?: readonly MarkerCollect[] | undefined;
  /** Every base grid action, kept only when one of them has a marker. */
  readonly markerGrid?: MarkerGrid | undefined;
  readonly reelShift?: ReelShift | undefined;
  readonly symbolDrops?: SymbolDrops | undefined;
  readonly symbolConversion?: SymbolConversion | undefined;
  readonly requiredEventCapabilities: readonly EventCapability[];
  readonly mathHash: string;
}

export type WeightedCoin = readonly [amount: bigint, weight: number];

export type MarkerGridSelection =
  | { readonly kind: "all" | "random" }
  | { readonly kind: "symbol"; readonly id: string }
  | {
      readonly kind: "position";
      readonly column: number;
      readonly row: number;
    };

export interface MarkerGridAction {
  readonly id: string;
  readonly kind:
    "mystery" | "expand" | "hold" | "collect" | "remove" | "refill";
  readonly select: MarkerGridSelection;
  readonly values: readonly WeightedCoin[] | undefined;
  readonly marker: string | undefined;
}

/** The frozen actions and refill weights of a marker game's one paid grid. */
export interface MarkerGrid {
  readonly actions: readonly MarkerGridAction[];
  readonly refill: readonly (readonly [symbol: string, weight: number])[];
}

/**
 * A Collect action that runs only with its marker on the starting grid and
 * multiplies its coin sum by the visible marker count.
 */
export interface MarkerCollect {
  readonly action: string;
  readonly marker: string;
  /** Normalized coin values and weights in the definition's order. */
  readonly values: readonly WeightedCoin[];
}

export interface V1Provenance {
  readonly runId: string;
  readonly revisionId: string;
  readonly definitionId: string;
  readonly snapshotId: string;
  readonly definitionVersion: number;
  readonly snapshotVersion: number;
  readonly evaluatorVersion: number;
  readonly streamId: string;
  readonly streamVersion: number;
  readonly roundVersion: number;
}

export interface V1PoolRound {
  readonly roundId: string;
  readonly seed: bigint;
  readonly weight: bigint;
  readonly grossReturn: bigint;
}

export interface V1DefinitionLine {
  readonly id: string;
  readonly rows: readonly [number, number, number, number, number];
}

export interface V1DefinitionAward {
  readonly symbolId: string;
  readonly count: number;
  readonly amount: bigint;
}

export interface V1Snapshot {
  readonly version: number;
  readonly id: string;
  readonly evaluatorVersion: number;
  readonly definition: {
    readonly version: number;
    readonly id: string;
    readonly modeId: string;
    readonly symbols: readonly string[];
    readonly strips: readonly (readonly string[])[];
    readonly lines: readonly V1DefinitionLine[];
    readonly awards: readonly V1DefinitionAward[];
  };
}

export interface VerifiedV1Archive {
  readonly kind: "v1-illustrative";
  readonly version: 1;
  readonly provenance: V1Provenance;
  readonly snapshot: V1Snapshot;
  readonly pool: readonly V1PoolRound[];
  readonly rounds: readonly JsonObject[];
  readonly payoutWeights: ReadonlyMap<bigint, bigint>;
  readonly totalWeight: bigint;
  readonly hitWeight: bigint;
  readonly weightedReturn: bigint;
  readonly hitRate: Share;
  readonly rtp: Share;
  readonly eventCount: number;
  readonly files: readonly ArchiveFileEntry[];
}

export interface VerifiedRunArchive {
  readonly kind: "run-package";
  readonly version: number;
  readonly packageKind: RunPackageKind;
  readonly origin: RunOrigin;
  readonly math: ParsedMathSummary;
  readonly allocation: FrozenAllocation;
  readonly settings: GenerationSettings;
  readonly checkpoint: Checkpoint;
  readonly checkpointSha256: string;
  readonly mathHash: string;
  readonly planHash: string;
  readonly runHash: string;
  readonly distributionHash: string | undefined;
  readonly requiredEventCapabilities: readonly EventCapability[];
  readonly patternPins: PatternPins;
  readonly diversityFits: DiversityFits;
  readonly seedShortfalls: readonly SeedShortfall[];
  readonly supplements: RunSupplements;
  readonly maximumReturn: MaximumReturnStats | undefined;
  readonly payoutWeights: ReadonlyMap<bigint, Share>;
  readonly odds: RunOdds;
  readonly wager: bigint;
  readonly wagerMode: WagerMode | undefined;
  readonly pool: readonly RunPoolRound[];
  readonly rounds: readonly JsonObject[];
  readonly files: readonly ArchiveFileEntry[];
  /** Verified theme, symbol presentation, and artwork. Present only in `v9`. */
  readonly visualKit?: VerifiedVisualKit;
}

export interface RoundCounterGroupSpec {
  readonly exit: number;
  readonly payout: bigint;
  readonly count: bigint;
  readonly mass: Share;
  readonly retainedSeeds: number;
}

export interface RoundCounterStateSpec {
  readonly entry: number;
  readonly stationaryWeight: Share;
  readonly meanReturn: Share;
  readonly hitRate: Share;
  readonly exitProbabilities: readonly Share[];
  readonly groups: readonly RoundCounterGroupSpec[];
}

export interface RoundCounterStateTable {
  readonly threshold: number;
  readonly totalCombinations: bigint;
  readonly maxCombinedAward: bigint;
  readonly cap: bigint;
  readonly period: number;
  readonly reachableStates: readonly number[];
  readonly minDistinctSeedsPerGroup: number;
  readonly stationaryRtp: Share;
  readonly stationaryHitRate: Share;
  readonly states: readonly RoundCounterStateSpec[];
}

export interface RoundCounterManifestMeta {
  readonly markerSymbolId: string;
  readonly wildSymbolId: string;
  readonly threshold: number;
  readonly totalCombinations: bigint;
  readonly maxCombinedAward: bigint;
  readonly cap: bigint;
  readonly period: number;
  readonly reachableStates: readonly number[];
  readonly minDistinctSeedsPerGroup: number;
}

export interface RoundCounterPoolRound {
  readonly entry: number;
  readonly exit: number;
  readonly ordinal: number;
  readonly seed: readonly number[];
  readonly payout: bigint;
  readonly groupMass: Share;
  readonly weight: Share;
}

export interface VerifiedRoundCounterArchive {
  readonly kind: "round-counter-package";
  readonly version: 10;
  readonly packageKind: RunPackageKind;
  readonly origin: RunOrigin;
  readonly math: ParsedMathSummary;
  readonly mathHash: string;
  readonly packageHash: string;
  readonly requiredEventCapabilities: readonly EventCapability[];
  readonly odds: RunOdds;
  readonly wager: bigint;
  readonly roundCounter: RoundCounterManifestMeta;
  readonly stateTable: RoundCounterStateTable;
  readonly pool: readonly RoundCounterPoolRound[];
  readonly rounds: readonly JsonObject[];
  readonly files: readonly ArchiveFileEntry[];
}

export type VerifiedArchive =
  VerifiedV1Archive | VerifiedRunArchive | VerifiedRoundCounterArchive;

export type VerificationStageName =
  | "container"
  | "digests"
  | "canonicalJson"
  | "identities"
  | "distributionMath"
  | "supplements"
  | "eventLedger";

export type CheckStatus = "pass" | "fail" | "skipped";

export interface VerificationStageResult {
  readonly status: CheckStatus;
  readonly message: string;
}

export interface VerificationChecks {
  readonly container: VerificationStageResult;
  readonly digests: VerificationStageResult;
  readonly canonicalJson: VerificationStageResult;
  readonly identities: VerificationStageResult;
  readonly distributionMath: VerificationStageResult;
  readonly supplements: VerificationStageResult;
  readonly eventLedger: VerificationStageResult;
  /**
   * Visual Kit result, present only when verification reached the kit of a `v9`
   * archive. The kit is part of the `supplements` stage, so a kit failure also
   * fails `supplements` and reports that stage in `VerificationError`.
   */
  readonly "visual-kit"?: VerificationStageResult;
}

export interface OfflineVerificationBoundary {
  readonly verifiedOffline: readonly string[];
  readonly rustReleaseGateOnly: string;
}

export interface VerificationReport {
  readonly ok: boolean;
  readonly archiveKind: ArchiveKind | undefined;
  readonly archiveVersion: number | undefined;
  readonly checks: VerificationChecks;
  readonly offlineBoundary: OfflineVerificationBoundary;
}

export interface VerificationError {
  readonly stage: VerificationStageName;
  readonly message: string;
}

export type VerificationResult =
  | {
      readonly ok: true;
      readonly archive: VerifiedArchive;
      readonly report: VerificationReport;
    }
  | {
      readonly ok: false;
      readonly error: VerificationError;
      readonly report: VerificationReport;
    };

export const OFFLINE_BOUNDARY: OfflineVerificationBoundary = Object.freeze({
  verifiedOffline: Object.freeze([
    "Strict POSIX USTAR framing, per-file byte limits, zero padding, and 1024-byte zero trailer",
    "SHA-256 digests and exact byte lengths for every archive entry",
    "Canonical UTF-8 JSON/NDJSON syntax, sorted keys, u32 numeric tokens, and evaluator-keyed record caps",
    "All cryptographic SHA-256 identities (mathHash, planHash, runHash, distributionHash) and checkpointSha256",
    "Exact BigInt rational distribution sums (totalMass = 1/1), hit rate, RTP, conditional weights, and seed shortfall rules",
    "Byte-exact math-report.json and replay-evidence.json supplement verification",
    "Visual Kit manifest, symbol and asset references, content-addressed digests, and PNG, WebP, and canonical SVG artwork",
    "Complete round event ledger invariants, running totals, capability bindings, and settlement consistency",
  ]),
  rustReleaseGateOnly:
    "Deterministic producer RNG seed-to-event re-execution against the Rust evaluators is verified by the Rust release gate (crates/emotiona-export::read_run_package).",
});
