import {
  GenerationEvidenceError,
  GenerationRequestError,
  digestPattern,
  isCount,
  jobIdPattern,
  newGenerationId,
  readGenerationJson,
  readRoundFailureDetail,
  requestGeneration,
  requireGenerationOwner,
  type RoundFailureDetail,
} from "../runs/client";
import {
  baseWager,
  composedEvaluatorVersion,
  maxComposedSteps,
  type WagerMode,
} from "../round-contract/composed";
import type { MaximumReturnPolicy } from "../round-contract/maximum-return";
import type { ExpectedRoundExecution } from "../round-contract/seeded";
import {
  amount,
  array,
  ensure,
  index,
  object,
  version,
} from "../round-contract/wire";
import { readPlayback, type RoundPlayback } from "../round-player/source";
import { sendStudioRequest } from "../auth/service-transport";
import type { AllocationFraction } from "../round-contract/allocation-fraction";

export const maxPlaytestBatch = 25;
export const maxPlaytestSteps = 4096;
export const maxComposedPlaytestSteps = maxComposedSteps;
export const playtestSeedPattern = /^[a-f0-9]{64}$/iu;
export const playtestSeedTagPattern = /^[0-9a-f]{8}$/u;

const maxU32 = 0xffff_ffff;
const maxAmount = (1n << 64n) - 1n;
const weightLimit = 1n << 16_384n;
const exactIntegerPattern = /^(0|[1-9][0-9]*)$/u;

export type JobPlaytestSource = "natural" | "final";
export type PlaytestSource = "natural-draft" | JobPlaytestSource;

export interface PlaytestRules {
  readonly stepLimit: number;
  readonly cap: bigint | null;
}

export interface PlaytestPoolOutcome {
  readonly ordinal: number;
  readonly payout: bigint;
  readonly bucketProbability: AllocationFraction;
}

export interface PlaytestRoundCounterInfo {
  readonly entry: number;
  readonly visible: number;
  readonly exit: number;
  readonly converted: boolean;
  readonly replayed?: boolean;
  readonly stakeMicros?: bigint;
}

export interface PlaytestRound {
  readonly index: number;
  readonly seedTag: string;
  readonly payout: bigint;
  readonly wagerMicros?: bigint;
  readonly wagerMode?: WagerMode;
  readonly featureEntries: number;
  readonly snapshotId: string;
  readonly seed: readonly number[];
  readonly playback: RoundPlayback;
  readonly poolOutcome?: PlaytestPoolOutcome;
  readonly roundCounter?: PlaytestRoundCounterInfo;
  readonly serverBalanceMicros?: bigint;
}

export function roundWagerMicros(round: PlaytestRound): bigint {
  return round.wagerMicros ?? round.playback.wager ?? baseWager;
}

export function roundWagerMode(round: PlaytestRound): WagerMode | undefined {
  return round.wagerMode ?? round.playback.wagerMode;
}

export interface NaturalPlaytestRequest {
  readonly draft: string | Readonly<Record<string, unknown>>;
  readonly mathHash: string;
  readonly sessionSeed: string;
  readonly startIndex: number;
  readonly count: number;
  readonly rules: PlaytestRules;
  readonly policy?: MaximumReturnPolicy;
}

export interface NaturalPlaytestBatch {
  readonly version: 1;
  readonly source: "natural-draft";
  readonly snapshotId: string;
  readonly sessionSeed: string;
  readonly startIndex: number;
  readonly rounds: readonly PlaytestRound[];
}

export interface JobPlaytestRequest {
  readonly jobId: string;
  readonly owner: string;
  readonly inputDigest: string;
  readonly resultDigest: string;
  readonly source: JobPlaytestSource;
  readonly sessionSeed: string;
  readonly startIndex: number;
  readonly count: number;
  readonly expectedExecution?: ExpectedRoundExecution;
  readonly expectedMathHash?: string;
}

export interface JobPlaytestBatch {
  readonly version: 1;
  readonly source: JobPlaytestSource;
  readonly inputDigest: string;
  readonly resultDigest: string;
  readonly sessionSeed: string;
  readonly startIndex: number;
  readonly rounds: readonly PlaytestRound[];
}

export class PlaytestRequestError extends GenerationRequestError {}
export class PlaytestEvidenceError extends GenerationEvidenceError {}

function invalidEvidence(
  message = "Studio received invalid playtest evidence.",
): never {
  throw new PlaytestEvidenceError(message);
}

export function freshPlaytestSeed(): string {
  return newGenerationId() + newGenerationId();
}

export function encodeSessionSeed(seed: string): number[] {
  if (!playtestSeedPattern.test(seed)) {
    throw new PlaytestEvidenceError(
      "Session seed must be a 64-character hex string.",
    );
  }
  return Array.from({ length: 32 }, (_, offset) =>
    Number.parseInt(seed.slice(offset * 2, offset * 2 + 2), 16),
  );
}

export function formatSessionSeed(bytes: readonly number[]): string {
  ensure(
    bytes.length === 32 &&
      bytes.every(
        (byte) => Number.isSafeInteger(byte) && byte >= 0 && byte <= 255,
      ),
    "Invalid 32-byte session seed.",
  );
  return bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function seedPrefixTag(bytes: readonly number[]): string {
  const b0 = bytes[0];
  const b1 = bytes[1];
  const b2 = bytes[2];
  const b3 = bytes[3];
  ensure(
    b0 !== undefined &&
      b1 !== undefined &&
      b2 !== undefined &&
      b3 !== undefined,
    "Invalid round seed.",
  );
  return [b0, b1, b2, b3]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function validateBatchWindow(startIndex: number, count: number): void {
  if (!isCount(count, maxPlaytestBatch) || count < 1) {
    throw new PlaytestEvidenceError(
      `Playtest batch count must be between 1 and ${maxPlaytestBatch}.`,
    );
  }
  if (!isCount(startIndex, maxU32) || startIndex + count - 1 > maxU32) {
    throw new PlaytestEvidenceError(
      "Playtest spin index exceeds 32-bit range.",
    );
  }
}

export function maxPlaytestStepsForDraft(
  draft: Readonly<Record<string, unknown>>,
): number {
  return draft.evaluatorVersion === composedEvaluatorVersion
    ? maxComposedPlaytestSteps
    : maxPlaytestSteps;
}

function validateRules(
  rules: PlaytestRules,
  stepCap = maxPlaytestSteps,
): {
  stepLimit: number;
  cap: string | null;
} {
  if (!isCount(rules.stepLimit, stepCap) || rules.stepLimit < 1) {
    throw new PlaytestEvidenceError(
      `Playtest stepLimit must be between 1 and ${stepCap}.`,
    );
  }
  if (rules.cap !== null && (rules.cap <= 0n || rules.cap > maxAmount)) {
    throw new PlaytestEvidenceError(
      "Playtest cap must be positive and within 64-bit bounds.",
    );
  }
  return {
    stepLimit: rules.stepLimit,
    cap: rules.cap === null ? null : rules.cap.toString(),
  };
}

function parseDraftObject(
  draft: string | Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  let value: unknown;
  if (typeof draft === "string") {
    try {
      value = JSON.parse(draft);
    } catch {
      throw new PlaytestEvidenceError("Playtest draft must be valid JSON.");
    }
  } else {
    value = draft;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new PlaytestEvidenceError("Playtest draft must be a JSON object.");
  }
  return value as Readonly<Record<string, unknown>>;
}

export function serializeNaturalPlaytestRequest(
  request: NaturalPlaytestRequest,
): string {
  if (!digestPattern.test(request.mathHash)) {
    throw new PlaytestEvidenceError(
      "Expected mathHash must be a 64-character lowercase hex digest.",
    );
  }
  validateBatchWindow(request.startIndex, request.count);
  const draft = parseDraftObject(request.draft);
  const rules = validateRules(request.rules, maxPlaytestStepsForDraft(draft));
  const sessionSeed = encodeSessionSeed(request.sessionSeed);
  return JSON.stringify({
    draft,
    sessionSeed,
    startIndex: request.startIndex,
    count: request.count,
    rules,
  });
}

export function serializeJobPlaytestRequest(
  request: JobPlaytestRequest,
): string {
  if (!jobIdPattern.test(request.jobId)) {
    throw new PlaytestEvidenceError("Invalid generation job ID.");
  }
  if (request.owner.trim() === "") {
    throw new PlaytestEvidenceError("Generation job owner is required.");
  }
  if (
    !digestPattern.test(request.inputDigest) ||
    !digestPattern.test(request.resultDigest)
  ) {
    throw new PlaytestEvidenceError("Invalid generation job artifact digest.");
  }
  if (
    request.expectedMathHash !== undefined &&
    !digestPattern.test(request.expectedMathHash)
  ) {
    throw new PlaytestEvidenceError(
      "Expected mathHash must be a 64-character lowercase hex digest.",
    );
  }
  validateBatchWindow(request.startIndex, request.count);
  const sessionSeed = encodeSessionSeed(request.sessionSeed);
  return JSON.stringify({
    owner: request.owner,
    inputDigest: request.inputDigest,
    resultDigest: request.resultDigest,
    source: request.source,
    sessionSeed,
    startIndex: request.startIndex,
    count: request.count,
  });
}

function readU32(value: unknown): number {
  const n = index(value);
  ensure(n <= maxU32, "invalid unsigned 32-bit integer");
  return n;
}

function readSeedBytes(
  value: unknown,
  expected: readonly number[],
): readonly number[] {
  const bytes = array(value, readU32, 32);
  ensure(
    bytes.every((byte, offset) => byte <= 255 && byte === expected[offset]),
    "session seed does not match request",
  );
  return bytes;
}

function readBucketProbability(value: unknown): AllocationFraction {
  const { numerator, denominator } = object(value, "numerator denominator");
  ensure(
    typeof numerator === "string" &&
      numerator.length <= 4933 &&
      exactIntegerPattern.test(numerator) &&
      typeof denominator === "string" &&
      denominator.length <= 4933 &&
      exactIntegerPattern.test(denominator),
    "invalid bucket probability",
  );
  const n = BigInt(numerator);
  const d = BigInt(denominator);
  ensure(
    d > 0n && n > 0n && n <= d && n < weightLimit && d < weightLimit,
    "invalid bucket probability bounds",
  );
  return { numerator: n, denominator: d };
}

function readPoolOutcome(
  value: unknown,
  expectedPayout: bigint,
): PlaytestPoolOutcome {
  const wire = object(value, "ordinal payout bucketProbability");
  const ordinal = readU32(wire.ordinal);
  const payout = amount(wire.payout);
  ensure(
    payout === expectedPayout,
    "pool outcome payout disagrees with round total",
  );
  const bucketProbability = readBucketProbability(wire.bucketProbability);
  return { ordinal, payout, bucketProbability };
}

function decodePlaytestRound(
  input: unknown,
  options: {
    readonly expectedIndex: number;
    readonly source: PlaytestSource;
    readonly expectedMathHash?: string;
    readonly expectedExecution?: ExpectedRoundExecution;
  },
): PlaytestRound {
  const expectsPoolOutcome = options.source === "final";
  const wire = object(
    input,
    expectsPoolOutcome
      ? "index seedTag round featureEntries poolOutcome"
      : "index seedTag round featureEntries",
  );
  const spinIndex = readU32(wire.index);
  ensure(spinIndex === options.expectedIndex, "unexpected playtest spin index");

  const seedTag = wire.seedTag;
  ensure(
    typeof seedTag === "string" && playtestSeedTagPattern.test(seedTag),
    "invalid playtest seed tag",
  );

  const playback = readPlayback({
    kind: expectsPoolOutcome ? "weighted" : "natural",
    protocol: "seeded-v1",
    round: wire.round,
    ...(options.expectedExecution !== undefined
      ? { expectedExecution: options.expectedExecution }
      : {}),
  });

  // `readPlayback` already verified `wire.round` is a valid seeded-v1 object.
  const roundRecord = wire.round as Readonly<Record<string, unknown>>;
  const snapshotId = roundRecord.snapshotId;
  ensure(
    typeof snapshotId === "string" && digestPattern.test(snapshotId),
    "invalid round snapshotId",
  );
  if (
    options.expectedMathHash !== undefined &&
    snapshotId !== options.expectedMathHash
  ) {
    invalidEvidence(
      "Playtest round snapshotId does not match the current math hash.",
    );
  }

  const seed = array(roundRecord.seed, readU32, 32);
  ensure(
    seed.every((byte) => byte <= 255),
    "invalid round seed",
  );
  if (!expectsPoolOutcome) {
    ensure(
      seedTag === seedPrefixTag(seed),
      "natural playtest seedTag disagrees with round seed",
    );
  }

  const roundStepCap =
    roundRecord.evaluatorVersion === composedEvaluatorVersion
      ? maxComposedPlaytestSteps
      : maxPlaytestSteps;
  const featureEntries = wire.featureEntries;
  ensure(isCount(featureEntries, roundStepCap), "invalid feature entry count");
  const observedFeatureEntries = playback.events.filter(
    (event) => event.payload.kind === "feature-entered",
  ).length;
  ensure(
    featureEntries === observedFeatureEntries,
    "featureEntries disagrees with round ledger",
  );

  const lastEvent = playback.events.at(-1);
  ensure(lastEvent !== undefined, "missing round completion event");
  const payout = lastEvent.runningTotal;

  let poolOutcome: PlaytestPoolOutcome | undefined;
  if (expectsPoolOutcome) {
    if (playback.maximumReturn && !playback.maximumReturn.poolEligible) {
      invalidEvidence("Final Pool playtest round is not pool-eligible.");
    }
    poolOutcome = readPoolOutcome(wire.poolOutcome, payout);
  }

  return {
    index: spinIndex,
    seedTag,
    payout,
    wagerMicros: playback.wager,
    ...(playback.wagerMode !== undefined
      ? { wagerMode: playback.wagerMode }
      : {}),
    featureEntries,
    snapshotId,
    seed,
    playback,
    ...(poolOutcome !== undefined ? { poolOutcome } : {}),
  };
}

export function decodeNaturalPlaytestResponse(
  input: unknown,
  expected: {
    readonly mathHash: string;
    readonly sessionSeed: string;
    readonly startIndex: number;
    readonly count: number;
    readonly rules: PlaytestRules;
    readonly policy?: MaximumReturnPolicy;
  },
): NaturalPlaytestBatch {
  try {
    if (!digestPattern.test(expected.mathHash)) {
      invalidEvidence(
        "Expected mathHash must be a 64-character lowercase hex digest.",
      );
    }
    validateBatchWindow(expected.startIndex, expected.count);
    const expectedSeedBytes = encodeSessionSeed(expected.sessionSeed);

    const wire = object(
      input,
      "version source snapshotId sessionSeed startIndex rounds",
    );
    const firstRound = Array.isArray(wire.rounds)
      ? (wire.rounds as unknown[])[0]
      : undefined;
    const firstEvaluator =
      typeof firstRound === "object" &&
      firstRound !== null &&
      "round" in firstRound &&
      typeof firstRound.round === "object" &&
      firstRound.round !== null &&
      "evaluatorVersion" in firstRound.round
        ? firstRound.round.evaluatorVersion
        : undefined;
    validateRules(
      expected.rules,
      firstEvaluator === composedEvaluatorVersion
        ? maxComposedPlaytestSteps
        : maxPlaytestSteps,
    );
    const v = version(wire.version);
    ensure(wire.source === "natural-draft", "unexpected playtest source");
    ensure(
      wire.snapshotId === expected.mathHash,
      "playtest response snapshotId does not match the current math hash",
    );
    const seedBytes = readSeedBytes(wire.sessionSeed, expectedSeedBytes);
    const startIndex = readU32(wire.startIndex);
    ensure(
      startIndex === expected.startIndex,
      "unexpected playtest startIndex",
    );

    const expectedExecution: ExpectedRoundExecution = {
      cap: expected.rules.cap,
      stepLimit: expected.rules.stepLimit,
      policy: expected.policy,
    };
    ensure(
      Array.isArray(wire.rounds) && wire.rounds.length === expected.count,
      "unexpected playtest batch length",
    );
    const rounds = (wire.rounds as unknown[]).map((item, offset) =>
      decodePlaytestRound(item, {
        expectedIndex: startIndex + offset,
        source: "natural-draft",
        expectedMathHash: expected.mathHash,
        expectedExecution,
      }),
    );

    return {
      version: v,
      source: "natural-draft",
      snapshotId: expected.mathHash,
      sessionSeed: formatSessionSeed(seedBytes),
      startIndex,
      rounds,
    };
  } catch (error) {
    if (error instanceof PlaytestEvidenceError) throw error;
    throw new PlaytestEvidenceError(
      error instanceof Error
        ? error.message
        : "Studio received invalid playtest evidence.",
    );
  }
}

export function decodeJobPlaytestResponse(
  input: unknown,
  expected: {
    readonly inputDigest: string;
    readonly resultDigest: string;
    readonly source: JobPlaytestSource;
    readonly sessionSeed: string;
    readonly startIndex: number;
    readonly count: number;
    readonly expectedExecution?: ExpectedRoundExecution;
    readonly expectedMathHash?: string;
  },
): JobPlaytestBatch {
  try {
    if (
      !digestPattern.test(expected.inputDigest) ||
      !digestPattern.test(expected.resultDigest)
    ) {
      invalidEvidence("Invalid expected job artifact digests.");
    }
    if (
      expected.expectedMathHash !== undefined &&
      !digestPattern.test(expected.expectedMathHash)
    ) {
      invalidEvidence("Invalid expected mathHash.");
    }
    validateBatchWindow(expected.startIndex, expected.count);
    const expectedSeedBytes = encodeSessionSeed(expected.sessionSeed);

    const wire = object(
      input,
      "version source inputDigest resultDigest sessionSeed startIndex rounds",
    );
    const v = version(wire.version);
    ensure(wire.source === expected.source, "unexpected job playtest source");
    ensure(
      wire.inputDigest === expected.inputDigest &&
        wire.resultDigest === expected.resultDigest,
      "playtest response digests do not match the selected run",
    );
    const seedBytes = readSeedBytes(wire.sessionSeed, expectedSeedBytes);
    const startIndex = readU32(wire.startIndex);
    ensure(
      startIndex === expected.startIndex,
      "unexpected playtest startIndex",
    );

    ensure(
      Array.isArray(wire.rounds) && wire.rounds.length === expected.count,
      "unexpected playtest batch length",
    );
    const rounds = (wire.rounds as unknown[]).map((item, offset) =>
      decodePlaytestRound(item, {
        expectedIndex: startIndex + offset,
        source: expected.source,
        ...(expected.expectedMathHash !== undefined
          ? { expectedMathHash: expected.expectedMathHash }
          : {}),
        ...(expected.expectedExecution !== undefined
          ? { expectedExecution: expected.expectedExecution }
          : {}),
      }),
    );

    return {
      version: v,
      source: expected.source,
      inputDigest: expected.inputDigest,
      resultDigest: expected.resultDigest,
      sessionSeed: formatSessionSeed(seedBytes),
      startIndex,
      rounds,
    };
  } catch (error) {
    if (error instanceof PlaytestEvidenceError) throw error;
    throw new PlaytestEvidenceError(
      error instanceof Error
        ? error.message
        : "Studio received invalid playtest evidence.",
    );
  }
}

async function readNaturalError(
  response: Response,
): Promise<PlaytestRequestError> {
  let message = "Could not run playtest spin. Try again.";
  let code: string | undefined;
  let path: string | undefined;
  let roundFailure: RoundFailureDetail | undefined;
  const data: unknown = await response.json().catch(() => null);
  if (data && typeof data === "object" && "error" in data) {
    const error = data.error;
    if (
      error &&
      typeof error === "object" &&
      "message" in error &&
      typeof error.message === "string"
    ) {
      message = error.message;
      code =
        "code" in error && typeof error.code === "string"
          ? error.code
          : undefined;
      path =
        "path" in error && typeof error.path === "string"
          ? error.path
          : undefined;
      roundFailure = readRoundFailureDetail(error);
    }
  }
  return new PlaytestRequestError(
    response.status,
    message,
    code,
    path,
    roundFailure,
  );
}

export async function fetchNaturalPlaytest(
  request: NaturalPlaytestRequest,
  signal: AbortSignal,
): Promise<NaturalPlaytestBatch> {
  const body = serializeNaturalPlaytestRequest(request);
  const response = await sendStudioRequest(
    "/api/studio/playtest/natural",
    body,
    signal,
  );
  if (!response.ok) {
    throw await readNaturalError(response);
  }
  let data: unknown;
  try {
    data = await response.json();
  } catch (error) {
    if (error instanceof SyntaxError) invalidEvidence();
    throw error;
  }
  return decodeNaturalPlaytestResponse(data, {
    mathHash: request.mathHash,
    sessionSeed: request.sessionSeed,
    startIndex: request.startIndex,
    count: request.count,
    rules: request.rules,
    ...(request.policy !== undefined ? { policy: request.policy } : {}),
  });
}

export interface RoundCounterPlaytestState {
  readonly revisionKey: string;
  readonly stakeMicros: bigint;
  readonly counter: number;
  readonly threshold: number;
  readonly balanceMicros: bigint;
  readonly debitedRounds: number;
}

export interface RoundCounterSpinResult {
  readonly roundId: string;
  readonly revisionKey: string;
  readonly stakeMicros: bigint;
  readonly replayed: boolean;
  readonly entryCounter: number;
  readonly visibleMarkers: number;
  readonly exitCounter: number;
  readonly converted: boolean;
  readonly wagerMicros: bigint;
  readonly payoutMicros: bigint;
  readonly balanceMicros: bigint;
  readonly debitedRounds: number;
  readonly round: PlaytestRound;
}

export async function fetchRoundCounterState(
  params: {
    readonly revisionKey: string;
    readonly stakeMicros: bigint;
    readonly initialBalanceMicros?: bigint;
  },
  signal: AbortSignal,
): Promise<RoundCounterPlaytestState> {
  const response = await sendStudioRequest(
    "/api/studio/playtest/counter-state",
    JSON.stringify({
      revisionKey: params.revisionKey,
      stakeMicros: params.stakeMicros.toString(),
      ...(params.initialBalanceMicros !== undefined && {
        initialBalanceMicros: Number(params.initialBalanceMicros),
      }),
    }),
    signal,
  );
  if (!response.ok) {
    throw await readNaturalError(response);
  }
  const wire = object(
    await response.json(),
    "revisionKey stakeMicros counter threshold balanceMicros debitedRounds",
  );
  const revisionKey = String(wire.revisionKey);
  const stakeMicros = amount(wire.stakeMicros);
  const counter = index(wire.counter);
  const threshold = index(wire.threshold);
  ensure(
    revisionKey === params.revisionKey &&
      stakeMicros === params.stakeMicros &&
      threshold > 0 &&
      counter < threshold,
    "counter-state response disagrees with requested revision or stake",
  );
  return {
    revisionKey,
    stakeMicros,
    counter,
    threshold,
    balanceMicros: BigInt(String(wire.balanceMicros)),
    debitedRounds: index(wire.debitedRounds),
  };
}

export async function fetchRoundCounterSpin(
  params: {
    readonly roundId: string;
    readonly draft: string | Readonly<Record<string, unknown>>;
    readonly mathHash: string;
    readonly revisionKey: string;
    readonly stakeMicros: bigint;
    readonly expectedEntryCounter: number;
    readonly sessionSeed: string;
    readonly spinIndex: number;
    readonly rules: PlaytestRules;
    readonly policy?: MaximumReturnPolicy | undefined;
    readonly initialBalanceMicros?: bigint;
  },
  signal: AbortSignal,
): Promise<RoundCounterSpinResult> {
  const draftObj =
    typeof params.draft === "string"
      ? (JSON.parse(params.draft) as Readonly<Record<string, unknown>>)
      : params.draft;
  const response = await sendStudioRequest(
    "/api/studio/playtest/counter-spin",
    JSON.stringify({
      roundId: params.roundId,
      draft: draftObj,
      revisionKey: params.revisionKey,
      stakeMicros: params.stakeMicros.toString(),
      expectedEntryCounter: params.expectedEntryCounter,
      sessionSeed: encodeSessionSeed(params.sessionSeed),
      spinIndex: params.spinIndex,
      rules: validateRules(params.rules, maxPlaytestStepsForDraft(draftObj)),
      ...(params.policy !== undefined ? { policy: params.policy } : {}),
      ...(params.initialBalanceMicros !== undefined && {
        initialBalanceMicros: Number(params.initialBalanceMicros),
      }),
    }),
    signal,
  );
  if (!response.ok) {
    throw await readNaturalError(response);
  }
  const wire = object(
    await response.json(),
    "version roundId revisionKey stakeMicros replayed entryCounter visibleMarkers exitCounter converted wagerMicros payoutMicros balanceMicros debitedRounds seedTag round",
  );
  version(wire.version);
  const responseRoundId = String(wire.roundId);
  const responseRevisionKey = String(wire.revisionKey);
  const entryCounter = index(wire.entryCounter);
  const visibleMarkers = index(wire.visibleMarkers);
  const exitCounter = index(wire.exitCounter);
  const converted = Boolean(wire.converted);
  const stakeMicros = amount(wire.stakeMicros);
  const wagerMicrosVal = amount(wire.wagerMicros);
  const payoutMicros = amount(wire.payoutMicros);
  const balanceMicros = BigInt(String(wire.balanceMicros));
  const roundObj = wire.round as Record<string, unknown> | null;
  const hasMaxReturn =
    roundObj !== null &&
    typeof roundObj === "object" &&
    "maximumReturn" in roundObj &&
    roundObj.maximumReturn !== undefined;
  const hasLayout =
    roundObj !== null &&
    typeof roundObj === "object" &&
    "layout" in roundObj &&
    roundObj.layout !== undefined;
  const roundWire = object(
    wire.round,
    `version evaluatorVersion streamVersion snapshotId seed wager total dimensions${hasLayout ? " layout" : ""} rules${hasMaxReturn ? " maximumReturn" : ""} roundCounter events`,
  );
  ensure(
    responseRoundId === params.roundId &&
      responseRevisionKey === params.revisionKey &&
      stakeMicros === params.stakeMicros &&
      wagerMicrosVal === params.stakeMicros &&
      entryCounter === params.expectedEntryCounter,
    "counter-spin response disagrees with requested roundId, revision, stake, or entryCounter",
  );
  ensure(
    roundWire.version === 2 && String(roundWire.snapshotId) === params.mathHash,
    "counter-spin round ledger disagrees with snapshotId or stateful version 2",
  );
  const roundRc = object(
    roundWire.roundCounter,
    "entry visible exit converted",
  );
  ensure(
    index(roundRc.entry) === entryCounter &&
      index(roundRc.visible) === visibleMarkers &&
      index(roundRc.exit) === exitCounter &&
      Boolean(roundRc.converted) === converted,
    "counter-spin response settlement disagrees with roundCounter ledger",
  );
  const rawWager = amount(roundWire.wager);
  const rawTotal = BigInt(String(roundWire.total));
  ensure(
    rawWager > 0n &&
      (rawTotal * stakeMicros) % rawWager === 0n &&
      (rawTotal * stakeMicros) / rawWager === payoutMicros,
    "counter-spin payoutMicros disagrees with scaled round ledger total",
  );
  const playback = readPlayback({
    kind: "natural",
    protocol: "seeded-v1",
    round: wire.round,
    expectedExecution: {
      stepLimit: params.rules.stepLimit,
      cap: params.rules.cap,
      policy: params.policy,
    },
  });
  const seedBytes = array(roundWire.seed, index, 32);
  const playtestRound: PlaytestRound = {
    index: params.spinIndex,
    seedTag: String(wire.seedTag),
    payout: payoutMicros,
    wagerMicros: wagerMicrosVal,
    featureEntries: 0,
    snapshotId: String(roundWire.snapshotId),
    seed: seedBytes,
    playback,
    serverBalanceMicros: balanceMicros,
    roundCounter: {
      entry: entryCounter,
      visible: visibleMarkers,
      exit: exitCounter,
      converted,
      replayed: Boolean(wire.replayed),
      stakeMicros,
    },
  };
  return {
    roundId: responseRoundId,
    revisionKey: responseRevisionKey,
    stakeMicros,
    replayed: Boolean(wire.replayed),
    entryCounter,
    visibleMarkers,
    exitCounter,
    converted,
    wagerMicros: wagerMicrosVal,
    payoutMicros,
    balanceMicros,
    debitedRounds: index(wire.debitedRounds),
    round: playtestRound,
  };
}

export async function fetchJobPlaytest(
  request: JobPlaytestRequest,
  signal: AbortSignal,
): Promise<JobPlaytestBatch> {
  const bodyJson = serializeJobPlaytestRequest(request);
  const payload = JSON.parse(bodyJson) as object;
  const response = await requestGeneration(
    `/api/generation/jobs/${request.jobId}/playtest`,
    signal,
    payload,
  );
  const data = await readGenerationJson(response);
  const batch = decodeJobPlaytestResponse(data, {
    inputDigest: request.inputDigest,
    resultDigest: request.resultDigest,
    source: request.source,
    sessionSeed: request.sessionSeed,
    startIndex: request.startIndex,
    count: request.count,
    ...(request.expectedExecution !== undefined
      ? { expectedExecution: request.expectedExecution }
      : {}),
    ...(request.expectedMathHash !== undefined
      ? { expectedMathHash: request.expectedMathHash }
      : {}),
  });
  await requireGenerationOwner(request.owner, signal);
  return batch;
}
