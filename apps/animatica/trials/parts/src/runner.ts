import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createImageHost,
  ImageHostError,
  type ImageHostOptions,
} from "@slotbench/image-host";
import {
  acquireGpuTurn,
  acquireOutputLock,
  archiveSupersededOutput,
  DEFAULT_CARD_STOP_PATH,
  DEFAULT_GPU_TURN_DIR,
  DEFAULT_PIECE_MINUTES,
  isGpuTurnOwnedBy,
  loadManifest,
  releaseGpuTurn,
  releaseOutputLock,
  sameStringRecord,
  saveManifest,
  saveRecoveredAside,
  sha256Buffer,
  sha256File,
  summarizeManifestDurations,
  writeBytesAtomic,
  type NativeSize,
  type RunnerManifestEntry,
} from "./card-turn.js";
import {
  DEFAULT_COMFY_URL,
  DEFAULT_QUEUE_TIMEOUT_MS,
  getImageDimensions,
  InputChecksumMismatchError,
  isComfyQueueEmpty,
  prepareComfyJob,
  reconcilePendingComfyJob,
  uploadToComfy,
  type PreparedComfyJob,
} from "./comfy-requests.js";
import {
  buildStageAJobs,
  type CardJobSpec,
  type StageAJobSpec,
  type StageBJointsJobSpec,
} from "./fixed-set.js";
import {
  computeLlamaJointsRequestHash,
  DEFAULT_JOINTS_MODEL,
  DEFAULT_LLAMA_URL,
  prepareLlamaJointsRequest,
  type LlamaJointsRequestBody,
} from "./joints.js";
import { getSlice10BonesForKind } from "./kinds.js";
import {
  getPicturePresence,
  HandMarksFileSchema,
  readAndVerifyMarksFile,
  type PicturePresence,
} from "./marks.js";
import {
  loadPendingComfyReply,
  parseAndWriteComfyResult,
  parseLlamaJointsReply,
  removePendingRawArtifact,
  savePendingComfyReply,
  savePendingLlamaReply,
  verifyOutputOnDisk,
} from "./result-io.js";

export {
  AcceptedEntrySchema,
  AcceptedFileSchema,
  acquireGpuTurn,
  copyFirstThreeFinishedPictures,
  DEFAULT_CARD_STOP_PATH,
  DEFAULT_EVIDENCE_ROOT,
  DEFAULT_GPU_TURN_DIR,
  DEFAULT_PIECE_MINUTES,
  isGpuTurnOwnedBy,
  loadManifest,
  releaseGpuTurn,
  resolveAcceptedFinished,
  resolveAcceptedFinishedWithChecksums,
  saveManifest,
  sha256Buffer,
  sha256File,
  stageAAuthorizedTarget,
  summarizeManifestDurations,
  type AcceptedEntry,
  type CopiedPictureRecord,
  type ManifestDurationSummary,
  type NativeSize,
  type RunnerManifest,
  type RunnerManifestEntry,
  type SupersededRecord,
} from "./card-turn.js";
export {
  buildBiRefNetOutlineGraph,
  buildKontextEditGraph,
  buildSamDetectGraph,
  buildStageAComfyGraph,
  DEFAULT_COMFY_URL,
  DEFAULT_QUEUE_TIMEOUT_MS,
  extractForegroundMaskFromOutline,
  InputChecksumMismatchError,
  isComfyQueueEmpty,
} from "./comfy-requests.js";
export type {
  SavedFindPartsFile,
  SavedSlice10JointsFile,
} from "./result-io.js";

export const DEFAULT_LLAMA_TIMEOUT_MS = 120_000;
/** Default backoff delays (3 retries over 30 s) for missed read-only answers (queue, history, status). */
export const DEFAULT_READ_ONLY_RETRY_DELAYS_MS: readonly number[] = [
  5_000, 10_000, 15_000,
];

export type RunnerResult = {
  completed: string[];
  reconciled: string[];
  remade: Array<{ jobId: string; reason: string; archivedPath?: string }>;
  skippedExisting: string[];
  skippedAbsent: string[];
  skippedFailed: string[];
  skippedNotPossible: string[];
  failed: Array<{ jobId: string; reason: string }>;
  notPossible: Array<{ jobId: string; reason: string }>;
  remainingJobIds: string[];
  stoppedByCardStop: boolean;
  stoppedByBusyQueue: boolean;
  stoppedByTimeBudget: boolean;
  stoppedByActiveLock?: { pid: number; lockPath: string } | undefined;
  stoppedByGpuTurnBusy?: { path: string; owner: string } | undefined;
  stoppedByUnclearPending?: string | undefined;
  stoppedByPendingInputChanged?:
    { jobId: string; reason: string; archivedPath?: string } | undefined;
  stoppedByKeptAside?:
    { jobId: string; reason: string; archivedPath?: string } | undefined;
  stoppedByInvalidMarks?:
    { jobId: string; path: string; errors: string[] } | undefined;
  stoppedByChecksumMismatch?:
    | { jobId: string; path: string; expected: string; actual: string | null }
    | undefined;
  stoppedByMissingDependency?:
    | { jobId: string; status: string; missingFiles: readonly string[] }
    | undefined;
  stoppedByConsecutiveFailures: boolean;
  stoppedByHostUnavailable: boolean;
  elapsedSeconds: number;
  knownDurationSeconds: number;
  unknownDurationCount: number;
};

export type RunCardJobsOptions = {
  outputDir: string;
  comfyUrl?: string;
  llamaUrl?: string;
  llamaModel?: string;
  llamaTimeoutMs?: number;
  cardStopPath?: string;
  manifestPath?: string;
  maxMinutes?: number;
  queueTimeoutMs?: number;
  gpuTurnDir?: string;
  resetConsecutiveFailures?: boolean;
  retryFailed?: boolean;
  expectedInputChecksums?: Readonly<Record<string, string>>;
  editOutputSize?: number;
  nowMs?: () => number;
  fetchFn?: typeof fetch;
  hostOptions?: ImageHostOptions;
  /** Optional retry wait schedule for missed read-only ComfyUI answers (default: 3 retries over 30 s). */
  readOnlyRetryDelaysMs?: readonly number[];
  /** Optional sleep function for retry waits (test seam). */
  sleepFn?: (ms: number) => Promise<void>;
  onSignalExit?: (code: number) => void;
  /** Optional test seam to simulate a post-reply write failure for llama outputs. */
  writeLlamaFile?: (destPath: string, content: string) => void;
  /** Optional test seam to simulate a post-reply write failure for ComfyUI outputs. */
  writeComfyResult?: typeof parseAndWriteComfyResult;
};

export type RunJobsOptions = RunCardJobsOptions;

type PreparedLlamaJob = {
  backend: "llama";
  nativeSize: NativeSize;
  inputChecksums: Record<string, string>;
  requestHash: string;
  llamaBody: LlamaJointsRequestBody;
  expectedBoneNames: readonly string[];
  model: string;
};

async function prepareLlamaJob(
  job: StageBJointsJobSpec,
  outputDir: string,
  llamaModel: string,
  expectedInputChecksums?: Readonly<Record<string, string>>,
  pictureHasTail?: boolean,
): Promise<PreparedLlamaJob> {
  const inputBuffers = new Map<string, Buffer>();
  const inputChecksums: Record<string, string> = {};
  for (const rel of [...new Set(job.requiredInputs)].sort()) {
    const buf = readFileSync(join(outputDir, rel));
    const sha = sha256Buffer(buf);
    const expected = expectedInputChecksums?.[rel];
    if (expected && sha !== expected) {
      throw new InputChecksumMismatchError(rel, expected, sha);
    }
    inputBuffers.set(rel, buf);
    inputChecksums[rel] = sha;
  }
  const inputBytes =
    inputBuffers.get(job.inputRelPath) ??
    readFileSync(join(outputDir, job.inputRelPath));
  const nativeSize = await getImageDimensions(inputBytes);
  const bones =
    pictureHasTail !== undefined
      ? getSlice10BonesForKind(job.character.kind, pictureHasTail)
      : job.bones;
  const prepared = await prepareLlamaJointsRequest({
    imageBytes: inputBytes,
    characterName: job.character.name,
    characterKind: job.character.kind,
    bones,
    seed: job.seed,
    model: llamaModel,
  });
  return {
    backend: "llama",
    nativeSize,
    inputChecksums,
    requestHash: computeLlamaJointsRequestHash({
      characterName: job.character.name,
      characterKind: job.character.kind,
      bones,
      seed: job.seed,
      nativeSize,
      model: llamaModel,
    }),
    llamaBody: prepared.body,
    expectedBoneNames: prepared.expectedNames,
    model: llamaModel,
  };
}

function isConnectionRefusedError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const cause = "cause" in err ? err.cause : undefined;
  const code =
    typeof cause === "object" && cause !== null && "code" in cause
      ? String(cause.code)
      : "code" in err
        ? String(err.code)
        : "";
  return (
    code === "ECONNREFUSED" ||
    code === "ENOTFOUND" ||
    code === "EHOSTUNREACH" ||
    err.message.includes("ECONNREFUSED")
  );
}

/**
 * Single entry point for all graphics-card jobs (ComfyUI pictures/outlines/parts and llama-server joints).
 */
export async function runCardJobs(
  jobs: readonly CardJobSpec[],
  options: RunCardJobsOptions,
): Promise<RunnerResult> {
  if (
    options.maxMinutes !== undefined &&
    (!Number.isFinite(options.maxMinutes) || options.maxMinutes <= 0)
  ) {
    throw new RangeError(
      `Invalid maxMinutes (${String(options.maxMinutes)}): expected a finite number > 0`,
    );
  }

  const comfyUrl = options.comfyUrl ?? DEFAULT_COMFY_URL;
  const llamaUrl = options.llamaUrl ?? DEFAULT_LLAMA_URL;
  const llamaModel = options.llamaModel ?? DEFAULT_JOINTS_MODEL;
  const llamaTimeoutMs = options.llamaTimeoutMs ?? DEFAULT_LLAMA_TIMEOUT_MS;
  const cardStopPath = options.cardStopPath ?? DEFAULT_CARD_STOP_PATH;
  const gpuTurnDir = options.gpuTurnDir ?? DEFAULT_GPU_TURN_DIR;
  const manifestPath =
    options.manifestPath ?? join(options.outputDir, "manifest.json");
  const cappedMinutes = Math.min(
    DEFAULT_PIECE_MINUTES,
    options.maxMinutes ?? DEFAULT_PIECE_MINUTES,
  );
  const maxSeconds = cappedMinutes * 60;
  const queueTimeoutMs = options.queueTimeoutMs ?? DEFAULT_QUEUE_TIMEOUT_MS;
  const nowMs = options.nowMs ?? (() => Date.now());
  const fetchFn = options.fetchFn ?? fetch;
  const readRetryDelays =
    options.readOnlyRetryDelaysMs ?? DEFAULT_READ_ONLY_RETRY_DELAYS_MS;
  const sleepFn =
    options.sleepFn ??
    ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const writeLlamaFile = options.writeLlamaFile ?? writeBytesAtomic;
  const writeComfyResult = options.writeComfyResult ?? parseAndWriteComfyResult;
  const host = createImageHost(comfyUrl, options.hostOptions);

  const lock = acquireOutputLock(options.outputDir);
  if (!lock.acquired) {
    return {
      completed: [],
      reconciled: [],
      remade: [],
      skippedExisting: [],
      skippedAbsent: [],
      skippedFailed: [],
      skippedNotPossible: [],
      failed: [],
      notPossible: [],
      remainingJobIds: jobs.map((j) => j.jobId),
      stoppedByCardStop: false,
      stoppedByBusyQueue: false,
      stoppedByTimeBudget: false,
      stoppedByActiveLock: { pid: lock.pid, lockPath: lock.lockPath },
      stoppedByConsecutiveFailures: false,
      stoppedByHostUnavailable: false,
      elapsedSeconds: 0,
      knownDurationSeconds: 0,
      unknownDurationCount: 0,
    };
  }

  let gpuTurnToken: string | undefined;
  let signalReceived = false;
  const signalAbort = new AbortController();

  // Clean up only our own GPU turn folder (verified by ownerToken) and our own output lock on SIGINT/SIGTERM.
  // Note: a hard kill (SIGKILL / TerminateProcess) cannot run signal handlers.
  const cleanupOwnedLocks = () => {
    if (gpuTurnToken) {
      const tok = gpuTurnToken;
      gpuTurnToken = undefined;
      releaseGpuTurn(gpuTurnDir, tok);
    }
    releaseOutputLock(lock.lockPath, lock.ownerToken);
  };
  const onSignalExit =
    options.onSignalExit ??
    ((code: number) => {
      process.exitCode = code;
      process.exit();
    });
  const onSigInt = () => {
    signalReceived = true;
    signalAbort.abort();
    cleanupOwnedLocks();
    onSignalExit(130);
  };
  const onSigTerm = () => {
    signalReceived = true;
    signalAbort.abort();
    cleanupOwnedLocks();
    onSignalExit(143);
  };
  process.on("SIGINT", onSigInt);
  process.on("SIGTERM", onSigTerm);

  try {
    const manifest = loadManifest(manifestPath);
    const completed: string[] = [];
    const reconciled: string[] = [];
    const remade: Array<{
      jobId: string;
      reason: string;
      archivedPath?: string;
    }> = [];
    const skippedExisting: string[] = [];
    const skippedAbsent: string[] = [];
    const skippedFailed: string[] = [];
    const skippedNotPossible: string[] = [];
    const failed: Array<{ jobId: string; reason: string }> = [];
    const notPossible: Array<{ jobId: string; reason: string }> = [];
    const pieceStartMs = nowMs();

    if (options.resetConsecutiveFailures || options.retryFailed) {
      manifest.consecutiveFailures = 0;
      manifest.lastFailureResetAt = new Date(pieceStartMs).toISOString();
      saveManifest(manifestPath, manifest);
    }
    let consecutiveFailures = manifest.consecutiveFailures ?? 0;

    const makeStopResult = (
      idx: number,
      overrides: Partial<RunnerResult>,
    ): RunnerResult => {
      const dur = summarizeManifestDurations(manifest);
      return {
        completed,
        reconciled,
        remade,
        skippedExisting,
        skippedAbsent,
        skippedFailed,
        skippedNotPossible,
        failed,
        notPossible,
        remainingJobIds: jobs.slice(idx).map((j) => j.jobId),
        stoppedByCardStop: false,
        stoppedByBusyQueue: false,
        stoppedByTimeBudget: false,
        stoppedByConsecutiveFailures: false,
        stoppedByHostUnavailable: false,
        elapsedSeconds: (nowMs() - pieceStartMs) / 1000,
        knownDurationSeconds: dur.knownDurationSeconds,
        unknownDurationCount: dur.unknownDurationCount,
        ...overrides,
      };
    };

    const isOverBudget = (expectedSeconds: number): boolean => {
      const elapsed = (nowMs() - pieceStartMs) / 1000;
      return elapsed >= maxSeconds || elapsed + expectedSeconds > maxSeconds;
    };
    const remainingMsForRequest = (): number =>
      Math.max(1, (maxSeconds - (nowMs() - pieceStartMs) / 1000) * 1000);

    /**
     * Retry a read-only ComfyUI question (queue, history, status) up to 3 times over ~30 s,
     * never waiting past the round's own time limit, and re-checking lock & stop file after every wait.
     * Never used for paint (/prompt) requests.
     */
    const askReadOnlyWithRetry = async <T>(params: {
      idx: number;
      expectedSeconds: number;
      checkLock: boolean;
      checkJobBudget: boolean;
      ask: (
        timeoutMs: number,
      ) => Promise<{ ok: true; value: T } | { ok: false; missed: true }>;
    }): Promise<
      | { ok: true; value: T }
      | { ok: false; stop: RunnerResult }
      | { ok: false; exhausted: true }
    > => {
      const maxRetries = readRetryDelays.length;
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        if (signalReceived) {
          return { ok: false, exhausted: true };
        }
        if (attempt > 0) {
          const delayMs = readRetryDelays[attempt - 1] ?? 10_000;
          const remainingMs =
            (maxSeconds - (nowMs() - pieceStartMs) / 1000) * 1000;
          if (
            remainingMs <= 0 ||
            delayMs >= remainingMs ||
            (params.checkJobBudget &&
              (nowMs() - pieceStartMs + delayMs) / 1000 +
                params.expectedSeconds >
                maxSeconds)
          ) {
            return {
              ok: false,
              stop: makeStopResult(params.idx, { stoppedByTimeBudget: true }),
            };
          }
          if (options.sleepFn) {
            await sleepFn(delayMs);
          } else {
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, delayMs);
              const onAbort = () => {
                clearTimeout(timer);
                resolve();
              };
              if (signalAbort.signal.aborted) {
                onAbort();
              } else {
                signalAbort.signal.addEventListener("abort", onAbort, {
                  once: true,
                });
              }
            });
          }
          if (signalReceived) {
            return { ok: false, exhausted: true };
          }
          if (params.checkLock) {
            const turnStop = ensureGpuTurnOwned(params.idx);
            if (turnStop) return { ok: false, stop: turnStop };
          }
          if (existsSync(cardStopPath)) {
            return {
              ok: false,
              stop: makeStopResult(params.idx, { stoppedByCardStop: true }),
            };
          }
          if (
            (nowMs() - pieceStartMs) / 1000 >= maxSeconds ||
            (params.checkJobBudget && isOverBudget(params.expectedSeconds))
          ) {
            return {
              ok: false,
              stop: makeStopResult(params.idx, { stoppedByTimeBudget: true }),
            };
          }
        }
        const remMs = (maxSeconds - (nowMs() - pieceStartMs) / 1000) * 1000;
        if (remMs <= 0) {
          return {
            ok: false,
            stop: makeStopResult(params.idx, { stoppedByTimeBudget: true }),
          };
        }
        try {
          const res = await params.ask(Math.min(queueTimeoutMs, remMs));
          if (res.ok) return res;
        } catch {
          // Transient missed answer -> retry up to maxRetries
        }
      }
      return { ok: false, exhausted: true };
    };

    const ensureGpuTurnOwned = (idx: number): RunnerResult | null => {
      if (!gpuTurnToken) {
        const turn = acquireGpuTurn(
          gpuTurnDir,
          cappedMinutes,
          new Date(nowMs()).toISOString(),
          undefined,
          (tok) => {
            gpuTurnToken = tok;
          },
        );
        if (!turn.acquired) {
          return makeStopResult(idx, {
            stoppedByGpuTurnBusy: { path: gpuTurnDir, owner: turn.owner },
          });
        }
        return null;
      }
      const check = isGpuTurnOwnedBy(gpuTurnDir, gpuTurnToken);
      if (!check.owned) {
        // Someone else owns the lock now — clear our token so cleanup leaves it untouched.
        gpuTurnToken = undefined;
        return makeStopResult(idx, {
          stoppedByGpuTurnBusy: { path: gpuTurnDir, owner: check.actualOwner },
        });
      }
      return null;
    };

    // Three single-purpose record writers for done, failed, and not-possible.
    const recordDone = (params: {
      job: CardJobSpec;
      destPath: string;
      nativeSize: NativeSize;
      inputChecksums: Record<string, string>;
      requestHash: string;
      durationSeconds: number | null;
      mode: "completed" | "reconciled";
      existing?: RunnerManifestEntry;
      pendingPrefix?: string;
      outputFiles?: Record<string, string>;
      retryReason?: string;
      startedAt?: string;
    }) => {
      consecutiveFailures = 0;
      manifest.consecutiveFailures = 0;
      const entry: RunnerManifestEntry = {
        ...(params.existing ?? {}),
        jobId: params.job.jobId,
        kind: params.job.kind,
        backend: params.job.backend,
        status: "completed",
        outputPath: params.job.outputRelPath,
        sha256: sha256File(params.destPath),
        nativeSize: params.nativeSize,
        inputChecksums: params.inputChecksums,
        requestHash: params.requestHash,
        seed: params.job.seed,
        durationSeconds: params.durationSeconds,
        ...(params.pendingPrefix
          ? { pendingPrefix: params.pendingPrefix }
          : {}),
        ...(params.outputFiles ? { outputFiles: params.outputFiles } : {}),
        ...(params.retryReason ? { retryReason: params.retryReason } : {}),
        ...(params.startedAt
          ? { startedAt: params.startedAt }
          : params.existing?.startedAt
            ? { startedAt: params.existing.startedAt }
            : {}),
        completedAt: new Date(nowMs()).toISOString(),
      };
      delete entry.pendingRawPath;
      delete entry.pendingRawSha256;
      delete entry.expectedBoneNames;
      delete entry.llamaModel;
      manifest.entries[params.job.jobId] = entry;
      saveManifest(manifestPath, manifest);
      if (params.mode === "reconciled") reconciled.push(params.job.jobId);
      else completed.push(params.job.jobId);
    };

    const recordKeptAside = (params: {
      job: CardJobSpec;
      previous: RunnerManifestEntry;
      reason: string;
      archivedPath?: string;
      promptId?: string;
      pendingRawSha256?: string;
    }) => {
      const kept: RunnerManifestEntry = {
        ...params.previous,
        status: "kept-aside",
        reason: params.reason,
        ...(params.promptId ? { promptId: params.promptId } : {}),
        ...(params.pendingRawSha256
          ? { pendingRawSha256: params.pendingRawSha256 }
          : {}),
        ...(params.archivedPath ? { archivedPath: params.archivedPath } : {}),
        completedAt: new Date(nowMs()).toISOString(),
      };
      delete kept.pendingRawPath;
      manifest.entries[params.job.jobId] = kept;
      saveManifest(manifestPath, manifest);
    };

    const recordFailed = (
      job: CardJobSpec,
      reason: string,
      durationSeconds: number | null,
      extra?: {
        nativeSize?: NativeSize;
        inputChecksums?: Record<string, string>;
        requestHash?: string;
        retryReason?: string;
        startedAt?: string;
      },
    ): boolean => {
      consecutiveFailures++;
      manifest.consecutiveFailures = consecutiveFailures;
      manifest.entries[job.jobId] = {
        jobId: job.jobId,
        kind: job.kind,
        backend: job.backend,
        status: "failed",
        outputPath: job.outputRelPath,
        seed: job.seed,
        durationSeconds,
        reason,
        ...(extra?.nativeSize ? { nativeSize: extra.nativeSize } : {}),
        ...(extra?.inputChecksums
          ? { inputChecksums: extra.inputChecksums }
          : {}),
        ...(extra?.requestHash ? { requestHash: extra.requestHash } : {}),
        ...(extra?.retryReason ? { retryReason: extra.retryReason } : {}),
        ...(extra?.startedAt ? { startedAt: extra.startedAt } : {}),
        completedAt: new Date(nowMs()).toISOString(),
      };
      saveManifest(manifestPath, manifest);
      failed.push({ jobId: job.jobId, reason });
      return consecutiveFailures >= 3;
    };

    const recordNotPossible = (
      job: CardJobSpec,
      reason: string,
      retryReason?: string,
    ) => {
      manifest.entries[job.jobId] = {
        jobId: job.jobId,
        backend: job.backend,
        status: "not-possible",
        outputPath: job.outputRelPath,
        seed: job.seed,
        durationSeconds: null,
        reason,
        ...(retryReason ? { retryReason } : {}),
        completedAt: new Date(nowMs()).toISOString(),
      };
      saveManifest(manifestPath, manifest);
      notPossible.push({ jobId: job.jobId, reason });
    };

    if (consecutiveFailures >= 3) {
      return makeStopResult(0, { stoppedByConsecutiveFailures: true });
    }

    for (let idx = 0; idx < jobs.length; idx++) {
      await new Promise<void>((r) => setImmediate(r));
      const job = jobs[idx];
      if (!job) continue;

      const destPath = join(options.outputDir, job.outputRelPath);
      const existing = manifest.entries[job.jobId];
      const retryReason = job.stage === "A" ? job.retryReason : undefined;

      // 0. A kept-aside record (recovered result that no longer fit its request/inputs)
      // NEVER runs again automatically or under --retry-failed; only manual deletion frees it.
      if (existing?.status === "kept-aside") {
        return makeStopResult(idx, {
          stoppedByKeptAside: {
            jobId: job.jobId,
            reason: existing.reason ?? "recovered result kept aside",
            ...(existing.archivedPath
              ? { archivedPath: existing.archivedPath }
              : {}),
          },
        });
      }

      // 1. ALWAYS settle pending work FIRST, before looking at inputs, marks, or --retry-failed.
      // A pending job is settled ONLY from a verified saved raw reply (checksum + request id in manifest)
      // or from ComfyUI's history. Anything sitting at destPath proves nothing and is replaced.
      if (existing?.status === "pending") {
        const expectedSize: NativeSize = existing.nativeSize ?? {
          width: 1024,
          height: 1024,
        };
        let recoveryPresence: PicturePresence | undefined;
        if (job.stage === "B" && job.marksRequirement) {
          const mp = join(options.outputDir, job.marksRequirement.marksRelPath);
          if (existsSync(mp)) {
            try {
              const parsedMarks = HandMarksFileSchema.safeParse(
                JSON.parse(readFileSync(mp, "utf8")),
              );
              if (parsedMarks.success) {
                recoveryPresence = getPicturePresence(
                  job.character,
                  parsedMarks.data,
                );
              }
            } catch {
              // Recovery will fail drift check if marks changed
            }
          }
        }
        const missingNow = job.requiredInputs.find(
          (rel) => !existsSync(join(options.outputDir, rel)),
        );
        let preparedNow: PreparedComfyJob | PreparedLlamaJob | undefined;
        let driftReason: string | undefined;
        if (missingNow) {
          driftReason = `input missing during recovery: ${missingNow}`;
        } else {
          try {
            preparedNow =
              job.backend === "comfy"
                ? await prepareComfyJob({
                    job,
                    outputDir: options.outputDir,
                    attemptPrefix: existing.pendingPrefix ?? "recover-",
                    ...(options.editOutputSize !== undefined
                      ? { editOutputSize: options.editOutputSize }
                      : {}),
                    ...(options.expectedInputChecksums
                      ? {
                          expectedInputChecksums:
                            options.expectedInputChecksums,
                        }
                      : {}),
                    ...(recoveryPresence
                      ? { pictureHasTail: recoveryPresence.hasTail }
                      : {}),
                  })
                : await prepareLlamaJob(
                    job,
                    options.outputDir,
                    llamaModel,
                    options.expectedInputChecksums,
                    recoveryPresence?.hasTail,
                  );
            const inputsMatch = sameStringRecord(
              existing.inputChecksums,
              preparedNow.inputChecksums,
            );
            if (!inputsMatch.equal) {
              driftReason = inputsMatch.diffKey
                ? `input checksum changed during recovery: ${inputsMatch.diffKey}`
                : "input checksums changed during recovery";
            } else if (
              existing.requestHash &&
              existing.requestHash !== preparedNow.requestHash
            ) {
              driftReason = "request changed during recovery";
            }
          } catch (err) {
            driftReason = `inputs could not be prepared during recovery: ${err instanceof Error ? err.message : String(err)}`;
          }
        }

        const rawAbsPath = existing.pendingRawPath
          ? join(options.outputDir, existing.pendingRawPath)
          : undefined;

        // 1a. Llama pending recovery from checksum-verified saved raw reply on disk (zero second request)
        if (
          job.backend === "llama" &&
          rawAbsPath &&
          existing.pendingRawSha256 &&
          existsSync(rawAbsPath) &&
          sha256File(rawAbsPath) === existing.pendingRawSha256
        ) {
          const rawText = readFileSync(rawAbsPath, "utf8");
          if (driftReason) {
            const archived = saveRecoveredAside({
              outputDir: options.outputDir,
              destPath,
              previous: existing,
              reason: driftReason,
              archivedAtIso: new Date(nowMs()).toISOString(),
              payloadBytes: rawText,
            });
            manifest.superseded = [...(manifest.superseded ?? []), archived];
            removePendingRawArtifact(rawAbsPath);
            recordKeptAside({
              job,
              previous: existing,
              reason: driftReason,
              pendingRawSha256: existing.pendingRawSha256,
              ...(archived.archivedPath
                ? { archivedPath: archived.archivedPath }
                : {}),
            });
            return makeStopResult(idx, {
              stoppedByPendingInputChanged: {
                jobId: job.jobId,
                reason: driftReason,
                ...(archived.archivedPath
                  ? { archivedPath: archived.archivedPath }
                  : {}),
              },
            });
          }

          let payload: ReturnType<typeof parseLlamaJointsReply>;
          try {
            const expectedNames =
              existing.expectedBoneNames ?? job.bones.map((b) => b.name);
            payload = parseLlamaJointsReply({
              responseBody: JSON.parse(rawText),
              nativeSize: expectedSize,
              expectedNames,
              model: existing.llamaModel ?? llamaModel,
              seed: job.seed,
            });
          } catch (err) {
            removePendingRawArtifact(rawAbsPath);
            const reason = err instanceof Error ? err.message : String(err);
            if (
              recordFailed(job, reason, existing.durationSeconds, {
                nativeSize: expectedSize,
                ...(existing.inputChecksums
                  ? { inputChecksums: existing.inputChecksums }
                  : {}),
                ...(existing.requestHash
                  ? { requestHash: existing.requestHash }
                  : {}),
              })
            ) {
              return makeStopResult(idx + 1, {
                stoppedByConsecutiveFailures: true,
              });
            }
            continue;
          }

          try {
            writeLlamaFile(destPath, JSON.stringify(payload, null, 2));
          } catch {
            // Keep pending + raw reply intact so a later run can settle without re-requesting.
            return makeStopResult(idx, { stoppedByUnclearPending: job.jobId });
          }

          removePendingRawArtifact(rawAbsPath);
          recordDone({
            job,
            destPath,
            nativeSize: expectedSize,
            inputChecksums:
              preparedNow?.inputChecksums ?? existing.inputChecksums ?? {},
            requestHash: preparedNow?.requestHash ?? existing.requestHash ?? "",
            durationSeconds: existing.durationSeconds,
            mode: "reconciled",
            existing,
          });
          continue;
        }

        // 1b. ComfyUI pending recovery from checksum- + promptId-verified saved raw reply on disk
        if (
          job.backend === "comfy" &&
          rawAbsPath &&
          existing.pendingRawSha256 &&
          existing.promptId &&
          existsSync(rawAbsPath)
        ) {
          const loadedRaw = await loadPendingComfyReply(
            rawAbsPath,
            existing.pendingRawSha256,
            existing.promptId,
          );
          if (loadedRaw) {
            if (driftReason) {
              const archived = saveRecoveredAside({
                outputDir: options.outputDir,
                destPath,
                previous: existing,
                reason: driftReason,
                archivedAtIso: new Date(nowMs()).toISOString(),
                ...(loadedRaw.pictures.length === 1 && loadedRaw.pictures[0]
                  ? { payloadBytes: loadedRaw.pictures[0].bytes }
                  : {
                      extraFiles: loadedRaw.pictures.map((p, i) => ({
                        suffix: `pic-${String(i)}.png`,
                        bytes: p.bytes,
                      })),
                    }),
              });
              manifest.superseded = [...(manifest.superseded ?? []), archived];
              removePendingRawArtifact(rawAbsPath);
              recordKeptAside({
                job,
                previous: existing,
                reason: driftReason,
                promptId: loadedRaw.promptId,
                pendingRawSha256: existing.pendingRawSha256,
                ...(archived.archivedPath
                  ? { archivedPath: archived.archivedPath }
                  : {}),
              });
              return makeStopResult(idx, {
                stoppedByPendingInputChanged: {
                  jobId: job.jobId,
                  reason: driftReason,
                  ...(archived.archivedPath
                    ? { archivedPath: archived.archivedPath }
                    : {}),
                },
              });
            }
            try {
              const written = await writeComfyResult({
                job,
                result: loadedRaw,
                outputDir: options.outputDir,
                destPath,
                nativeSize: expectedSize,
                ...(preparedNow?.backend === "comfy" &&
                preparedNow.findPartsInput
                  ? { findPartsInput: preparedNow.findPartsInput }
                  : {}),
              });
              removePendingRawArtifact(rawAbsPath);
              recordDone({
                job,
                destPath,
                nativeSize: expectedSize,
                inputChecksums:
                  preparedNow?.inputChecksums ?? existing.inputChecksums ?? {},
                requestHash:
                  preparedNow?.requestHash ?? existing.requestHash ?? "",
                durationSeconds: existing.durationSeconds,
                mode: "reconciled",
                existing,
                ...(written.outputFiles
                  ? { outputFiles: written.outputFiles }
                  : {}),
                ...(existing.retryReason
                  ? { retryReason: existing.retryReason }
                  : {}),
              });
              continue;
            } catch {
              return makeStopResult(idx, {
                stoppedByUnclearPending: job.jobId,
              });
            }
          }
        }

        // 1c. ComfyUI history recovery (read-only: retries missed answers up to 3 times; never re-submits paint)
        if (job.backend === "comfy") {
          const recAttempt = await askReadOnlyWithRetry({
            idx,
            expectedSeconds: job.expectedSeconds,
            checkLock: Boolean(gpuTurnToken),
            checkJobBudget: false,
            ask: async (timeoutMs) => {
              const r = await reconcilePendingComfyJob({
                job,
                existing,
                expectedSize,
                comfyUrl,
                fetchFn,
                timeoutMs,
                ...(recoveryPresence
                  ? { pictureHasTail: recoveryPresence.hasTail }
                  : {}),
              });
              if (r.status === "missed") return { ok: false, missed: true };
              return { ok: true, value: r };
            },
          });
          if (!recAttempt.ok) {
            if ("stop" in recAttempt) return recAttempt.stop;
            return makeStopResult(idx, { stoppedByUnclearPending: job.jobId });
          }
          const rec = recAttempt.value;
          if (rec.status === "recovered-raw") {
            if (driftReason) {
              const archived = saveRecoveredAside({
                outputDir: options.outputDir,
                destPath,
                previous: existing,
                reason: driftReason,
                archivedAtIso: new Date(nowMs()).toISOString(),
                ...(rec.hostResult.pictures.length === 1 &&
                rec.hostResult.pictures[0]
                  ? { payloadBytes: rec.hostResult.pictures[0].bytes }
                  : {
                      extraFiles: rec.hostResult.pictures.map((p, i) => ({
                        suffix: `pic-${String(i)}.png`,
                        bytes: p.bytes,
                      })),
                    }),
              });
              manifest.superseded = [...(manifest.superseded ?? []), archived];
              if (rawAbsPath) removePendingRawArtifact(rawAbsPath);
              recordKeptAside({
                job,
                previous: existing,
                reason: driftReason,
                promptId: rec.hostResult.promptId,
                ...(archived.previousSha256
                  ? { pendingRawSha256: archived.previousSha256 }
                  : {}),
                ...(archived.archivedPath
                  ? { archivedPath: archived.archivedPath }
                  : {}),
              });
              return makeStopResult(idx, {
                stoppedByPendingInputChanged: {
                  jobId: job.jobId,
                  reason: driftReason,
                  ...(archived.archivedPath
                    ? { archivedPath: archived.archivedPath }
                    : {}),
                },
              });
            }

            // Persist recovered raw reply with its checksum + promptId before writing final output.
            const pendingRawRel =
              existing.pendingRawPath ?? `${job.outputRelPath}.pending-raw`;
            const pendingRawAbs = join(options.outputDir, pendingRawRel);
            const savedRaw = savePendingComfyReply(
              pendingRawAbs,
              rec.hostResult,
            );
            const updatedPending: RunnerManifestEntry = {
              ...existing,
              pendingRawPath: pendingRawRel,
              pendingRawSha256: savedRaw.metaSha256,
              promptId: rec.hostResult.promptId,
              durationSeconds: null,
            };
            manifest.entries[job.jobId] = updatedPending;
            saveManifest(manifestPath, manifest);

            try {
              const written = await writeComfyResult({
                job,
                result: rec.hostResult,
                outputDir: options.outputDir,
                destPath,
                nativeSize: expectedSize,
                ...(preparedNow?.backend === "comfy" &&
                preparedNow.findPartsInput
                  ? { findPartsInput: preparedNow.findPartsInput }
                  : {}),
              });
              removePendingRawArtifact(pendingRawAbs);
              recordDone({
                job,
                destPath,
                nativeSize: expectedSize,
                inputChecksums:
                  preparedNow?.inputChecksums ?? existing.inputChecksums ?? {},
                requestHash:
                  preparedNow?.requestHash ?? existing.requestHash ?? "",
                durationSeconds: null,
                mode: "reconciled",
                existing: updatedPending,
                ...(written.outputFiles
                  ? { outputFiles: written.outputFiles }
                  : {}),
                ...(existing.retryReason
                  ? { retryReason: existing.retryReason }
                  : {}),
              });
              continue;
            } catch {
              return makeStopResult(idx, {
                stoppedByUnclearPending: job.jobId,
              });
            }
          }
          if (rec.status === "failed-host") {
            if (rawAbsPath) removePendingRawArtifact(rawAbsPath);
            if (
              recordFailed(job, rec.reason, null, {
                ...(existing.retryReason
                  ? { retryReason: existing.retryReason }
                  : {}),
              })
            ) {
              return makeStopResult(idx + 1, {
                stoppedByConsecutiveFailures: true,
              });
            }
            continue;
          }
        }

        // Still pending and cannot be settled — leave pending record untouched and stop.
        return makeStopResult(idx, { stoppedByUnclearPending: job.jobId });
      }

      // 2. Skip or remake failed / not-possible jobs (--retry-failed never touches pending).
      let remakeReason: string | undefined;
      if (
        existing?.status === "failed" ||
        existing?.status === "not-possible"
      ) {
        if (!options.retryFailed) {
          if (existing.status === "failed") skippedFailed.push(job.jobId);
          else skippedNotPossible.push(job.jobId);
          continue;
        }
        remakeReason = `retry-failed: previous status "${existing.status}"${existing.reason ? ` (${existing.reason})` : ""}`;
      }

      if (job.stage === "A" && retryReason !== undefined) {
        const firstJobId = `stage-a-${job.character.id}`;
        const firstEntry = manifest.entries[firstJobId];
        const firstPath = join(
          options.outputDir,
          `stage-a/${job.character.id}/finished.png`,
        );
        const firstValid =
          firstEntry?.status === "completed" &&
          Boolean(firstEntry.sha256) &&
          existsSync(firstPath) &&
          sha256File(firstPath) === firstEntry.sha256;
        if (!firstValid) {
          recordNotPossible(
            job,
            `retry requires ${firstJobId} recorded as completed with matching checksum`,
            retryReason,
          );
          continue;
        }
      }

      let picturePresence: PicturePresence | undefined;
      if (job.stage === "B" && job.marksRequirement) {
        const req = job.marksRequirement;
        const poseEntry = req.poseJobId
          ? manifest.entries[req.poseJobId]
          : undefined;
        const marksCheck = await readAndVerifyMarksFile({
          baseDir: options.outputDir,
          marksRelPath: req.marksRelPath,
          expectedCharacterId: req.expectedCharacterId,
          expectedKind: req.expectedKind,
          expectedMode: req.expectedMode,
          expectedImageRelPath: req.expectedImageRelPath,
          requireTail: req.requireTail,
          requireProp: req.requireProp,
          ...(poseEntry?.status === "completed"
            ? { expectedNotBeforeIso: poseEntry.completedAt }
            : {}),
        });
        if (!marksCheck.valid) {
          return makeStopResult(idx, {
            stoppedByInvalidMarks: {
              jobId: job.jobId,
              path: marksCheck.path,
              errors: marksCheck.errors,
            },
          });
        }
        picturePresence = getPicturePresence(job.character, marksCheck.marks);
        if (job.kind === "find-tail" && !picturePresence.hasTail) {
          skippedAbsent.push(job.jobId);
          continue;
        }
      }

      const missingInput = job.requiredInputs.find(
        (rel) => !existsSync(join(options.outputDir, rel)),
      );
      if (missingInput) {
        recordNotPossible(job, `missing required input: ${missingInput}`);
        continue;
      }

      const attemptPrefix = `ap-${randomUUID().replaceAll("-", "").slice(0, 12)}-`;
      let prepared: PreparedComfyJob | PreparedLlamaJob;
      try {
        prepared =
          job.backend === "comfy"
            ? await prepareComfyJob({
                job,
                outputDir: options.outputDir,
                attemptPrefix,
                ...(options.editOutputSize !== undefined
                  ? { editOutputSize: options.editOutputSize }
                  : {}),
                ...(options.expectedInputChecksums
                  ? { expectedInputChecksums: options.expectedInputChecksums }
                  : {}),
                ...(picturePresence
                  ? { pictureHasTail: picturePresence.hasTail }
                  : {}),
              })
            : await prepareLlamaJob(
                job,
                options.outputDir,
                llamaModel,
                options.expectedInputChecksums,
                picturePresence?.hasTail,
              );
      } catch (err) {
        if (err instanceof InputChecksumMismatchError) {
          return makeStopResult(idx, {
            stoppedByChecksumMismatch: {
              jobId: job.jobId,
              path: err.relPath,
              expected: err.expectedSha256,
              actual: err.actualSha256,
            },
          });
        }
        const reason = err instanceof Error ? err.message : String(err);
        if (recordFailed(job, reason, 0)) {
          return makeStopResult(idx + 1, {
            stoppedByConsecutiveFailures: true,
          });
        }
        continue;
      }

      // 3. Resume verification for completed entries
      if (existing?.status === "completed") {
        const expectedSize = existing.nativeSize ?? prepared.nativeSize;
        const expectedBones =
          job.backend === "llama" && picturePresence
            ? getSlice10BonesForKind(
                job.character.kind,
                picturePresence.hasTail,
              )
            : undefined;
        const outputCheck = await verifyOutputOnDisk({
          job,
          outputDir: options.outputDir,
          destPath,
          nativeSize: expectedSize,
          ...(existing.sha256 ? { expectedSha256: existing.sha256 } : {}),
          ...(existing.outputFiles
            ? { expectedOutputFiles: existing.outputFiles }
            : {}),
          ...(expectedBones ? { expectedBones } : {}),
        });
        if (job.stage === "A" && !outputCheck.valid) {
          return makeStopResult(idx, {
            stoppedByChecksumMismatch: {
              jobId: job.jobId,
              path: job.outputRelPath,
              expected: existing.sha256 ?? "",
              actual: outputCheck.actualSha256,
            },
          });
        }
        const inputsMatch = sameStringRecord(
          existing.inputChecksums,
          prepared.inputChecksums,
        );
        const requestMatches =
          !existing.requestHash ||
          existing.requestHash === prepared.requestHash;
        const sizeMatches =
          !existing.nativeSize ||
          (existing.nativeSize.width === prepared.nativeSize.width &&
            existing.nativeSize.height === prepared.nativeSize.height);
        if (
          outputCheck.valid &&
          inputsMatch.equal &&
          requestMatches &&
          sizeMatches
        ) {
          skippedExisting.push(job.jobId);
          continue;
        }
        const reasons: string[] = [];
        if (!inputsMatch.equal) {
          reasons.push(
            inputsMatch.diffKey
              ? `input checksum changed: ${inputsMatch.diffKey}`
              : "input checksums changed",
          );
        }
        if (!requestMatches) reasons.push("request changed");
        if (!sizeMatches) reasons.push("native size changed");
        if (!outputCheck.valid) {
          reasons.push(outputCheck.reason ?? "output file mismatch");
        }
        remakeReason = reasons.join("; ");
      }

      // 4. Shared GPU turn check (acquire or verify ownership token)
      const turnStop = ensureGpuTurnOwned(idx);
      if (turnStop) return turnStop;

      if (existsSync(cardStopPath)) {
        return makeStopResult(idx, { stoppedByCardStop: true });
      }
      if (isOverBudget(job.expectedSeconds)) {
        return makeStopResult(idx, { stoppedByTimeBudget: true });
      }

      if (prepared.backend === "comfy") {
        const depAttempt = await askReadOnlyWithRetry({
          idx,
          expectedSeconds: job.expectedSeconds,
          checkLock: true,
          checkJobBudget: true,
          ask: async (timeoutMs) => {
            const d = await host.checkDependencies(
              prepared.hostJob.requirements,
              AbortSignal.timeout(Math.max(1, timeoutMs)),
            );
            if (d.status === "offline") return { ok: false, missed: true };
            return { ok: true, value: d };
          },
        });
        if (!depAttempt.ok) {
          if ("stop" in depAttempt) return depAttempt.stop;
          return makeStopResult(idx, { stoppedByHostUnavailable: true });
        }
        const dep = depAttempt.value;
        if (dep.status !== "ready") {
          return makeStopResult(idx, {
            stoppedByMissingDependency: {
              jobId: job.jobId,
              status: dep.status,
              missingFiles: dep.missingFiles,
            },
          });
        }

        let uploadFailed = false;
        for (const upload of prepared.uploads) {
          const uploadTurnStop = ensureGpuTurnOwned(idx);
          if (uploadTurnStop) return uploadTurnStop;
          if (existsSync(cardStopPath)) {
            return makeStopResult(idx, { stoppedByCardStop: true });
          }
          if (isOverBudget(job.expectedSeconds)) {
            return makeStopResult(idx, { stoppedByTimeBudget: true });
          }
          try {
            await uploadToComfy({
              comfyUrl,
              upload,
              fetchFn,
              timeoutMs: Math.min(30_000, remainingMsForRequest()),
            });
          } catch (err) {
            if (err instanceof InputChecksumMismatchError) {
              return makeStopResult(idx, {
                stoppedByChecksumMismatch: {
                  jobId: job.jobId,
                  path: err.relPath,
                  expected: err.expectedSha256,
                  actual: err.actualSha256,
                },
              });
            }
            if (isOverBudget(job.expectedSeconds)) {
              return makeStopResult(idx, { stoppedByTimeBudget: true });
            }
            if (err instanceof ImageHostError && err.kind === "failed") {
              if (recordFailed(job, err.message, 0)) {
                return makeStopResult(idx + 1, {
                  stoppedByConsecutiveFailures: true,
                });
              }
              uploadFailed = true;
              break;
            }
            return makeStopResult(idx, { stoppedByHostUnavailable: true });
          }
        }
        if (uploadFailed) continue;
      }

      // Immediately before submission (both ComfyUI and llama-server share one card):
      // recheck GPU turn ownership, stop file, time left, and ComfyUI /queue empty.
      const preQueueTurnStop = ensureGpuTurnOwned(idx);
      if (preQueueTurnStop) return preQueueTurnStop;
      if (existsSync(cardStopPath)) {
        return makeStopResult(idx, { stoppedByCardStop: true });
      }
      if (isOverBudget(job.expectedSeconds)) {
        return makeStopResult(idx, { stoppedByTimeBudget: true });
      }
      const queueAttempt = await askReadOnlyWithRetry({
        idx,
        expectedSeconds: job.expectedSeconds,
        checkLock: true,
        checkJobBudget: true,
        ask: async (timeoutMs) => {
          const empty = await isComfyQueueEmpty(comfyUrl, fetchFn, timeoutMs);
          return { ok: true, value: empty };
        },
      });
      if (!queueAttempt.ok) {
        if ("stop" in queueAttempt) return queueAttempt.stop;
        return makeStopResult(
          idx,
          isOverBudget(job.expectedSeconds)
            ? { stoppedByTimeBudget: true }
            : { stoppedByHostUnavailable: true },
        );
      }
      const queueEmpty = queueAttempt.value;
      const postQueueTurnStop = ensureGpuTurnOwned(idx);
      if (postQueueTurnStop) return postQueueTurnStop;
      if (existsSync(cardStopPath)) {
        return makeStopResult(idx, { stoppedByCardStop: true });
      }
      if (isOverBudget(job.expectedSeconds)) {
        return makeStopResult(idx, { stoppedByTimeBudget: true });
      }
      if (!queueEmpty) {
        return makeStopResult(idx, { stoppedByBusyQueue: true });
      }

      if (remakeReason && existing) {
        const archived = archiveSupersededOutput({
          outputDir: options.outputDir,
          destPath,
          previous: existing,
          reason: remakeReason,
          archivedAtIso: new Date(nowMs()).toISOString(),
        });
        manifest.superseded = [...(manifest.superseded ?? []), archived];
        remade.push({
          jobId: job.jobId,
          reason: remakeReason,
          ...(archived.archivedPath
            ? { archivedPath: archived.archivedPath }
            : {}),
        });
      }

      const plannedPendingRawRel =
        job.backend === "comfy"
          ? `${job.outputRelPath}.pending-raw`
          : `${job.outputRelPath}.pending-reply.json`;
      const jobStartMs = nowMs();
      const jobStartedAtIso = new Date(jobStartMs).toISOString();
      const pendingEntry: RunnerManifestEntry = {
        jobId: job.jobId,
        kind: job.kind,
        backend: job.backend,
        status: "pending",
        outputPath: job.outputRelPath,
        nativeSize: prepared.nativeSize,
        inputChecksums: prepared.inputChecksums,
        requestHash: prepared.requestHash,
        pendingRawPath: plannedPendingRawRel,
        ...(job.backend === "comfy" ? { pendingPrefix: attemptPrefix } : {}),
        ...(prepared.backend === "llama"
          ? {
              expectedBoneNames: [...prepared.expectedBoneNames],
              llamaModel: prepared.model,
            }
          : {}),
        seed: job.seed,
        durationSeconds: null,
        ...(retryReason ? { retryReason } : {}),
        startedAt: jobStartedAtIso,
        completedAt: jobStartedAtIso,
      };
      manifest.entries[job.jobId] = pendingEntry;
      saveManifest(manifestPath, manifest);

      const finalTurnStop = ensureGpuTurnOwned(idx);
      if (
        finalTurnStop ||
        existsSync(cardStopPath) ||
        isOverBudget(job.expectedSeconds)
      ) {
        const byStop = existsSync(cardStopPath);
        delete manifest.entries[job.jobId];
        saveManifest(manifestPath, manifest);
        if (finalTurnStop) return finalTurnStop;
        return makeStopResult(
          idx,
          byStop ? { stoppedByCardStop: true } : { stoppedByTimeBudget: true },
        );
      }

      if (job.backend === "comfy" && prepared.backend === "comfy") {
        let res: Awaited<ReturnType<typeof host.run>>;
        try {
          res = await host.run(prepared.hostJob, new AbortController().signal);
        } catch (err) {
          const durationSeconds = Number(
            ((nowMs() - jobStartMs) / 1000).toFixed(2),
          );
          if (err instanceof ImageHostError) {
            if (err.kind === "unavailable") {
              return makeStopResult(idx, { stoppedByHostUnavailable: true });
            }
            if (err.kind === "interrupted") {
              return makeStopResult(idx, {
                stoppedByUnclearPending: job.jobId,
              });
            }
            if (
              recordFailed(job, err.message, durationSeconds, {
                nativeSize: prepared.nativeSize,
                inputChecksums: prepared.inputChecksums,
                requestHash: prepared.requestHash,
                ...(retryReason ? { retryReason } : {}),
              })
            ) {
              return makeStopResult(idx + 1, {
                stoppedByConsecutiveFailures: true,
              });
            }
            continue;
          }
          throw err;
        }

        // Save raw reply to disk with its checksum + promptId BEFORE parsing/writing final outputs.
        const durationSeconds = Number(
          ((nowMs() - jobStartMs) / 1000).toFixed(2),
        );
        const pendingRawRel = plannedPendingRawRel;
        const pendingRawAbs = join(options.outputDir, pendingRawRel);
        const savedRaw = savePendingComfyReply(pendingRawAbs, res);
        manifest.entries[job.jobId] = {
          ...pendingEntry,
          pendingRawPath: pendingRawRel,
          pendingRawSha256: savedRaw.metaSha256,
          promptId: res.promptId,
          durationSeconds,
        };
        saveManifest(manifestPath, manifest);

        try {
          const written = await writeComfyResult({
            job,
            result: res,
            outputDir: options.outputDir,
            destPath,
            nativeSize: prepared.nativeSize,
            ...(prepared.findPartsInput
              ? { findPartsInput: prepared.findPartsInput }
              : {}),
          });
          removePendingRawArtifact(pendingRawAbs);
          recordDone({
            job,
            destPath,
            nativeSize: prepared.nativeSize,
            inputChecksums: prepared.inputChecksums,
            requestHash: prepared.requestHash,
            durationSeconds,
            mode: "completed",
            pendingPrefix: attemptPrefix,
            startedAt: jobStartedAtIso,
            ...(written.outputFiles
              ? { outputFiles: written.outputFiles }
              : {}),
            ...(retryReason ? { retryReason } : {}),
          });
        } catch (err) {
          if (err instanceof ImageHostError && err.kind === "failed") {
            removePendingRawArtifact(pendingRawAbs);
            if (
              recordFailed(job, err.message, durationSeconds, {
                nativeSize: prepared.nativeSize,
                inputChecksums: prepared.inputChecksums,
                requestHash: prepared.requestHash,
                ...(retryReason ? { retryReason } : {}),
              })
            ) {
              return makeStopResult(idx + 1, {
                stoppedByConsecutiveFailures: true,
              });
            }
            continue;
          }
          // Post-reply write failure: leave pending + raw reply on disk to settle without re-requesting.
          return makeStopResult(idx, { stoppedByUnclearPending: job.jobId });
        }
      } else if (job.backend === "llama" && prepared.backend === "llama") {
        let response: Response;
        try {
          response = await fetchFn(`${llamaUrl}/v1/chat/completions`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: AbortSignal.timeout(
              Math.min(llamaTimeoutMs, remainingMsForRequest()),
            ),
            body: JSON.stringify(prepared.llamaBody),
          });
        } catch (err) {
          if (isConnectionRefusedError(err)) {
            delete manifest.entries[job.jobId];
            saveManifest(manifestPath, manifest);
            return makeStopResult(idx, { stoppedByHostUnavailable: true });
          }
          return makeStopResult(idx, { stoppedByUnclearPending: job.jobId });
        }

        const durationSeconds = Number(
          ((nowMs() - jobStartMs) / 1000).toFixed(2),
        );
        if (!response.ok) {
          const transient =
            response.status === 408 ||
            response.status === 429 ||
            response.status >= 500;
          if (transient) {
            return makeStopResult(idx, { stoppedByUnclearPending: job.jobId });
          }
          const reason = `llama-server HTTP ${String(response.status)} ${response.statusText}`;
          if (
            recordFailed(job, reason, durationSeconds, {
              nativeSize: prepared.nativeSize,
              inputChecksums: prepared.inputChecksums,
              requestHash: prepared.requestHash,
            })
          ) {
            return makeStopResult(idx + 1, {
              stoppedByConsecutiveFailures: true,
            });
          }
          continue;
        }

        // Save raw reply text to disk BEFORE parsing or writing final output (Point 4).
        let rawText: string;
        try {
          rawText = await response.text();
        } catch {
          return makeStopResult(idx, { stoppedByUnclearPending: job.jobId });
        }
        const pendingRawRel = plannedPendingRawRel;
        const pendingRawAbs = join(options.outputDir, pendingRawRel);
        const savedRaw = savePendingLlamaReply(pendingRawAbs, rawText);
        manifest.entries[job.jobId] = {
          ...pendingEntry,
          pendingRawPath: pendingRawRel,
          pendingRawSha256: savedRaw.sha256,
          durationSeconds,
        };
        saveManifest(manifestPath, manifest);

        // Parse & validate model response first (bad model content -> recordFailed).
        let payload: ReturnType<typeof parseLlamaJointsReply>;
        try {
          payload = parseLlamaJointsReply({
            responseBody: JSON.parse(rawText),
            nativeSize: prepared.nativeSize,
            expectedNames: prepared.expectedBoneNames,
            model: prepared.model,
            seed: job.seed,
          });
        } catch (err) {
          removePendingRawArtifact(pendingRawAbs);
          const reason = err instanceof Error ? err.message : String(err);
          if (
            recordFailed(job, reason, durationSeconds, {
              nativeSize: prepared.nativeSize,
              inputChecksums: prepared.inputChecksums,
              requestHash: prepared.requestHash,
            })
          ) {
            return makeStopResult(idx + 1, {
              stoppedByConsecutiveFailures: true,
            });
          }
          continue;
        }

        // Write final file; if writing fails, keep pending + raw reply intact (never re-request!).
        try {
          writeLlamaFile(destPath, JSON.stringify(payload, null, 2));
        } catch {
          return makeStopResult(idx, { stoppedByUnclearPending: job.jobId });
        }

        removePendingRawArtifact(pendingRawAbs);
        recordDone({
          job,
          destPath,
          nativeSize: prepared.nativeSize,
          inputChecksums: prepared.inputChecksums,
          requestHash: prepared.requestHash,
          durationSeconds,
          mode: "completed",
          startedAt: jobStartedAtIso,
        });
      }
    }

    return makeStopResult(jobs.length, {});
  } finally {
    process.off("SIGINT", onSigInt);
    process.off("SIGTERM", onSigTerm);
    cleanupOwnedLocks();
  }
}

export const runComfyJobs = runCardJobs;

export function getDefaultStageAJobs(options?: {
  characterId?: string;
  retryIndex?: number;
  retryReason?: string;
}): StageAJobSpec[] {
  return buildStageAJobs(options);
}
