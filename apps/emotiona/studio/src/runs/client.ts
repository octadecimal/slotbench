import { fetchAccount, reportUnauthenticated } from "../auth/client";
import { blockerText } from "./feasibility-client";
import type { Pins } from "./weights";
import type { FitPreferences } from "./diversity";
import type { TrackRun } from "./draft-runs";

const jobs = "/api/generation/jobs";
export const legacyMaxSeedBudget = 4096;
export const maxSeedBudget = 500_000;
export const maxRetainedSeeds = 10_000;
export const maxOrdinal = maxSeedBudget - 1;
export const maxArtifactBytes = 64 * 1024 * 1024;
export const jobIdPattern = /^[a-f0-9]{32}$/u;
export const digestPattern = /^[a-f0-9]{64}$/u;
export const generationStates = [
  "queued",
  "running",
  "paused",
  "succeeded",
  "failed",
  "cancelled",
] as const;

export interface RoundFailureDetail {
  readonly reason: string;
  readonly mathHash: string;
  readonly seedRef?: string;
  readonly sessionRef?: string;
  readonly spinIndex?: number;
}

export function readRoundFailureDetail(
  error: unknown,
): RoundFailureDetail | undefined {
  if (!error || typeof error !== "object") return undefined;
  const record = error as Record<string, unknown>;
  if (
    typeof record.reason !== "string" ||
    typeof record.mathHash !== "string" ||
    !digestPattern.test(record.mathHash)
  ) {
    return undefined;
  }
  const seedRef =
    typeof record.seedRef === "string" && record.seedRef.length > 0
      ? record.seedRef
      : undefined;
  const sessionRef =
    typeof record.sessionRef === "string" && record.sessionRef.length > 0
      ? record.sessionRef
      : undefined;
  const spinIndex =
    typeof record.spinIndex === "number" &&
    Number.isSafeInteger(record.spinIndex) &&
    record.spinIndex >= 0
      ? record.spinIndex
      : undefined;
  return {
    reason: record.reason,
    mathHash: record.mathHash,
    ...(seedRef !== undefined ? { seedRef } : {}),
    ...(sessionRef !== undefined ? { sessionRef } : {}),
    ...(spinIndex !== undefined ? { spinIndex } : {}),
  };
}

export function formatRoundFailureMessage(
  message: string,
  detail: RoundFailureDetail | undefined,
): string {
  if (!detail) return message;
  const parts = [
    `reason: ${detail.reason}`,
    `math: ${detail.mathHash.slice(0, 12)}`,
  ];
  if (detail.spinIndex !== undefined) {
    parts.push(`spin #${detail.spinIndex + 1}`);
  }
  if (detail.sessionRef !== undefined) {
    parts.push(`session: ${detail.sessionRef.slice(0, 8)}`);
  }
  if (detail.seedRef !== undefined) {
    parts.push(`seed: ${detail.seedRef.slice(0, 8)}`);
  }
  return `${message} (${parts.join(" · ")})`;
}

export class GenerationRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
    readonly resource?: string,
    readonly roundFailure?: RoundFailureDetail,
  ) {
    super(message);
  }
}

export class GenerationEvidenceError extends Error {}

export class GenerationOwnerError extends Error {
  constructor(owner: string) {
    super(`Sign back in as ${owner} to reconnect.`);
  }
}

export function invalidGeneration(): never {
  throw new GenerationEvidenceError(
    "Studio received invalid generation evidence.",
  );
}

export async function requireGenerationOwner(
  owner: string,
  signal: AbortSignal,
) {
  const account = await fetchAccount(signal);
  if (account?.username !== owner) throw new GenerationOwnerError(owner);
}

export async function readGenerationJson(response: Response): Promise<unknown> {
  try {
    const body: unknown = await response.json();
    return body;
  } catch (error) {
    if (error instanceof SyntaxError) invalidGeneration();
    throw error;
  }
}

export function generationRecord(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    invalidGeneration();
  return input as Record<string, unknown>;
}

export function isCount(
  input: unknown,
  limit = Number.MAX_SAFE_INTEGER,
): input is number {
  return (
    typeof input === "number" &&
    Number.isSafeInteger(input) &&
    input >= 0 &&
    input <= limit
  );
}

export function newGenerationId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function path(id: string) {
  if (!jobIdPattern.test(id)) invalidGeneration();
  return `${jobs}/${id}`;
}

export async function requestGeneration(
  url: string,
  signal: AbortSignal,
  body?: object,
) {
  const response = await fetch(
    url,
    body === undefined
      ? { signal, cache: "no-store" }
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal,
        },
  );
  if (response.ok) return response;
  if (response.status === 401 && !signal.aborted) reportUnauthenticated();
  let message = "Could not reach generation. Try again.";
  let code: string | undefined;
  let resource: string | undefined;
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
      resource =
        "path" in error && typeof error.path === "string"
          ? error.path
          : undefined;
      roundFailure = readRoundFailureDetail(error);
      if (
        "code" in error &&
        error.code === "infeasible_generation" &&
        "blockers" in data &&
        Array.isArray(data.blockers)
      ) {
        const blockers: unknown[] = data.blockers;
        message = [message, ...blockers.slice(0, 8).map(blockerText)].join(" ");
      }
    }
  }
  throw new GenerationRequestError(
    response.status,
    message,
    code,
    resource,
    roundFailure,
  );
}

export async function readGenerationSample(
  id: string,
  input: object,
  signal: AbortSignal,
) {
  return readGenerationJson(
    await requestGeneration(`${path(id)}/sample`, signal, input),
  );
}

async function jobRequest(
  url: string,
  expectedId: string,
  signal: AbortSignal,
  body?: object,
) {
  const response = await requestGeneration(url, signal, body);
  const {
    id,
    state,
    cursor,
    seedCount,
    inputDigest,
    snapshotHash,
    expiresAt,
    failure,
    roundsPerSecond,
  } = generationRecord(await readGenerationJson(response));
  const phase = generationStates.find((value) => value === state);
  if (
    id !== expectedId ||
    !phase ||
    !isCount(seedCount, maxSeedBudget) ||
    seedCount === 0 ||
    !isCount(cursor, seedCount) ||
    typeof inputDigest !== "string" ||
    !digestPattern.test(inputDigest) ||
    typeof snapshotHash !== "string" ||
    !digestPattern.test(snapshotHash) ||
    (expiresAt !== null && !isCount(expiresAt)) ||
    (failure !== null && typeof failure !== "string") ||
    (roundsPerSecond !== undefined && !isCount(roundsPerSecond))
  )
    invalidGeneration();
  return {
    id,
    state: phase,
    cursor,
    seedCount,
    inputDigest,
    snapshotHash,
    expiresAt,
    failure,
    ...(roundsPerSecond !== undefined ? { roundsPerSecond } : {}),
  };
}

export type GenerationJob = Awaited<ReturnType<typeof jobRequest>>;

export function readGenerationJob(id: string, signal: AbortSignal) {
  return jobRequest(path(id), id, signal);
}

export type RetentionPolicy = "per-bucket" | "global-limit";

export type GenerationSettings = {
  seedPrefix: number[];
  seedBudget: number;
  maxRetained: number;
  evidenceSeeds: number;
  enumerationLimit: number;
  retentionPolicy?: RetentionPolicy;
};

export const sweepParameterKinds = [
  "paytable-award",
  "win-rule-award",
  "cell-weight",
  "reel-stop-count",
  "free-spins",
  "hold-spin",
  "grid-effects",
] as const;

export type SweepParameterKind = (typeof sweepParameterKinds)[number];

export type SweepProvenance = {
  studyId: string;
  sourceMathHash: string;
  parameterKind: SweepParameterKind;
  parameterKey: string;
  parameterLabel: string;
  modeId: string;
  point: number;
  pointCount: number;
  centerPoint: number;
  valueLabel: string;
  payoutOnly?: boolean;
};

export function submitGeneration(
  input: {
    owner: string;
    id: string;
    draft: unknown;
    plan: object;
    settings: GenerationSettings;
    sweep?: SweepProvenance;
    gameId?: string;
    ephemeral?: boolean;
  },
  signal: AbortSignal,
) {
  const { ephemeral, gameId, ...rest } = input;
  return jobRequest(jobs, input.id, signal, {
    version: 1,
    driver: "lines-generation-v1",
    ...rest,
    ...(gameId !== undefined ? { gameId } : {}),
    ...(ephemeral === true ? { ephemeral: true } : {}),
  });
}

export function changeGenerationJob(
  id: string,
  action: "pause" | "resume" | "cancel",
  owner: string,
  signal: AbortSignal,
) {
  return jobRequest(`${path(id)}/${action}`, id, signal, { owner });
}

export function extendGenerationJob(
  source: string,
  input: { owner: string; id: string; seedBudget: number; maxRetained: number },
  signal: AbortSignal,
) {
  return jobRequest(`${path(source)}/extend`, input.id, signal, input);
}

export function reclassifyGenerationJob(
  source: string,
  input: { owner: string; id: string; mathHash: string; plan: object },
  signal: AbortSignal,
) {
  return jobRequest(`${path(source)}/reclassify`, input.id, signal, input);
}

export async function refineGenerationWeights(
  source: string,
  input: RefinementSource & { pins: Pins },
  signal: AbortSignal,
  track: TrackRun,
) {
  const { owner, inputDigest, resultDigest, payout, pins } = input;
  // The same edit can be retried after the inspector closes or the response is lost.
  const id = await refinementId([
    "emotiona-refinement-v1",
    owner,
    source,
    inputDigest,
    resultDigest,
    payout,
    Object.keys(pins)
      .sort()
      .map((pattern) => [pattern, pins[pattern]]),
  ]);
  signal.throwIfAborted();
  return track(
    id,
    () =>
      jobRequest(`${path(source)}/refine-weights`, id, signal, {
        ...input,
        id,
      }),
    source,
  );
}

export type RefinementSource = {
  owner: string;
  inputDigest: string;
  resultDigest: string;
  payout: string;
};

async function refinementId(operation: readonly unknown[]) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(operation)),
  );
  return Array.from(new Uint8Array(digest, 0, 16), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export async function compareGenerationDiversity(
  source: string,
  input: RefinementSource,
  signal: AbortSignal,
  preferences?: FitPreferences,
) {
  return readGenerationJson(
    await requestGeneration(`${path(source)}/diversity`, signal, {
      ...input,
      preferences,
    }),
  );
}

export async function saveGenerationDiversity(
  source: string,
  input: RefinementSource,
  preferences: FitPreferences | null,
  signal: AbortSignal,
  track: TrackRun,
) {
  const id = await refinementId([
    "emotiona-diversity-fit-v1",
    source,
    input.owner,
    input.inputDigest,
    input.resultDigest,
    input.payout,
    preferences &&
      Object.entries(preferences.priorities)
        .filter(([, priority]) => priority !== 0)
        .sort(),
    preferences && Object.entries(preferences.experienceMinima).sort(),
  ]);
  signal.throwIfAborted();
  return track(
    id,
    () =>
      jobRequest(`${path(source)}/diversity`, id, signal, {
        ...input,
        id,
        ...(preferences ? { preferences } : { reset: true }),
      }),
    source,
  );
}

async function readArtifact(
  id: string,
  kind: "input" | "result" | "progress" | "kept-seeds",
  signal: AbortSignal,
  verifyBytes = false,
) {
  const response = await requestGeneration(`${path(id)}/${kind}`, signal);
  const digest = /^"([a-f0-9]{64})"$/u.exec(
    response.headers.get("ETag") ?? "",
  )?.[1];
  if (!digest || !digestPattern.test(digest)) invalidGeneration();
  if (verifyBytes) {
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength > maxArtifactBytes) invalidGeneration();
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    const actual = Array.from(new Uint8Array(hash), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    if (actual !== digest) invalidGeneration();
    const data = await readGenerationJson(new Response(bytes));
    return { data, digest };
  }
  const data = await readGenerationJson(response);
  return { data, digest };
}

export function readGenerationInput(
  id: string,
  signal: AbortSignal,
  verifyBytes = false,
) {
  return readArtifact(id, "input", signal, verifyBytes);
}

export function readGenerationResult(
  id: string,
  signal: AbortSignal,
  verifyBytes = false,
) {
  return readArtifact(id, "result", signal, verifyBytes);
}

export function readGenerationProgress(id: string, signal: AbortSignal) {
  return readArtifact(id, "progress", signal);
}

/** The award splits of a finished run's latest kept seeds. */
export function readGenerationKeptSeeds(id: string, signal: AbortSignal) {
  return readArtifact(id, "kept-seeds", signal);
}

export function missingGeneration(error: unknown) {
  return error instanceof GenerationRequestError && error.status === 404;
}

export function generationMessage(error: unknown) {
  return error instanceof Error && !(error instanceof TypeError)
    ? error.message
    : "Could not reach generation. Try again.";
}
