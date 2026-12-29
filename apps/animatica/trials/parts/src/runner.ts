import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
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
  computeInputChecksums,
  DEFAULT_CARD_STOP_PATH,
  DEFAULT_PIECE_MINUTES,
  loadManifest,
  releaseGpuTurn,
  releaseOutputLock,
  sameStringRecord,
  saveManifest,
  sha256Buffer,
  sha256File,
  type NativeSize,
  type RunnerManifestEntry,
} from "./card-turn.js";
import {
  DEFAULT_COMFY_URL,
  DEFAULT_QUEUE_TIMEOUT_MS,
  getImageDimensions,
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
  DEFAULT_JOINTS_MODEL,
  DEFAULT_LLAMA_URL,
  prepareLlamaJointsRequest,
  SLICE10_JOINTS_SETTINGS,
  type LlamaJointsRequestBody,
} from "./joints.js";
import { readAndVerifyMarksFile } from "./marks.js";
import {
  parseAndWriteComfyResult,
  parseAndWriteLlamaJointsResult,
  verifyOutputOnDisk,
} from "./result-io.js";

export {
  acquireGpuTurn,
  copyFirstThreeFinishedPictures,
  DEFAULT_CARD_STOP_PATH,
  DEFAULT_EVIDENCE_ROOT,
  DEFAULT_GPU_TURN_DIR,
  DEFAULT_PIECE_MINUTES,
  loadAcceptedFinished,
  loadManifest,
  saveManifest,
  sha256Buffer,
  sha256File,
  type CopiedPictureRecord,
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
  isComfyQueueEmpty,
} from "./comfy-requests.js";
export type {
  SavedFindPartsFile,
  SavedSlice10JointsFile,
} from "./result-io.js";

export const DEFAULT_LLAMA_TIMEOUT_MS = 120_000;

export type RunnerResult = {
  completed: string[];
  reconciled: string[];
  remade: Array<{ jobId: string; reason: string; archivedPath?: string }>;
  skippedExisting: string[];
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
  editOutputSize?: number;
  nowMs?: () => number;
  fetchFn?: typeof fetch;
  hostOptions?: ImageHostOptions;
  onSignalExit?: (code: number) => void;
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
): Promise<PreparedLlamaJob> {
  const inputChecksums = computeInputChecksums(outputDir, job.requiredInputs);
  const inputBytes = readFileSync(join(outputDir, job.inputRelPath));
  const nativeSize = await getImageDimensions(inputBytes);
  const prepared = await prepareLlamaJointsRequest({
    imageBytes: inputBytes,
    characterName: job.character.name,
    characterKind: job.character.kind,
    bones: job.bones,
    seed: job.seed,
    model: llamaModel,
  });
  return {
    backend: "llama",
    nativeSize,
    inputChecksums,
    requestHash: sha256Buffer(
      JSON.stringify({
        backend: "llama",
        kind: job.kind,
        model: llamaModel,
        seed: job.seed,
        nativeSize,
        settings: SLICE10_JOINTS_SETTINGS,
        prompt: prepared.prompt,
        schema: prepared.schema,
      }),
    ),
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
  const host = createImageHost(comfyUrl, options.hostOptions);

  const lock = acquireOutputLock(options.outputDir);
  if (!lock.acquired) {
    return {
      completed: [],
      reconciled: [],
      remade: [],
      skippedExisting: [],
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
    };
  }

  let gpuTurnAcquired = false;
  const gpuTurnDir = options.gpuTurnDir;

  // Clean up only our own GPU turn folder and output lock on SIGINT/SIGTERM.
  // Note: a hard kill (SIGKILL / TerminateProcess) cannot run signal handlers.
  const cleanupOwnedLocks = () => {
    if (gpuTurnAcquired && gpuTurnDir) {
      gpuTurnAcquired = false;
      releaseGpuTurn(gpuTurnDir);
    }
    releaseOutputLock(lock.lockPath);
  };
  const onSignalExit =
    options.onSignalExit ??
    ((code: number) => {
      process.exitCode = code;
      process.exit();
    });
  const onSigInt = () => {
    cleanupOwnedLocks();
    onSignalExit(130);
  };
  const onSigTerm = () => {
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
    ): RunnerResult => ({
      completed,
      reconciled,
      remade,
      skippedExisting,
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
      ...overrides,
    });

    const isOverBudget = (expectedSeconds: number): boolean => {
      const elapsed = (nowMs() - pieceStartMs) / 1000;
      return elapsed >= maxSeconds || elapsed + expectedSeconds > maxSeconds;
    };
    const remainingMsForRequest = (): number =>
      Math.max(1, (maxSeconds - (nowMs() - pieceStartMs) / 1000) * 1000);

    // Three single-purpose record writers for done, failed, and not-possible.
    const recordDone = (params: {
      job: CardJobSpec;
      destPath: string;
      nativeSize: NativeSize;
      inputChecksums: Record<string, string>;
      requestHash: string;
      durationSeconds: number;
      mode: "completed" | "reconciled";
      existing?: RunnerManifestEntry;
      pendingPrefix?: string;
      outputFiles?: Record<string, string>;
      retryReason?: string;
    }) => {
      consecutiveFailures = 0;
      manifest.consecutiveFailures = 0;
      manifest.entries[params.job.jobId] = {
        ...(params.existing ?? {}),
        jobId: params.job.jobId,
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
        completedAt: new Date(nowMs()).toISOString(),
      };
      saveManifest(manifestPath, manifest);
      if (params.mode === "reconciled") reconciled.push(params.job.jobId);
      else completed.push(params.job.jobId);
    };

    const recordFailed = (
      job: CardJobSpec,
      reason: string,
      durationSeconds: number,
      extra?: {
        nativeSize?: NativeSize;
        inputChecksums?: Record<string, string>;
        requestHash?: string;
        retryReason?: string;
      },
    ): boolean => {
      consecutiveFailures++;
      manifest.consecutiveFailures = consecutiveFailures;
      manifest.entries[job.jobId] = {
        jobId: job.jobId,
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
        durationSeconds: 0,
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
      const job = jobs[idx];
      if (!job) continue;

      const destPath = join(options.outputDir, job.outputRelPath);
      const existing = manifest.entries[job.jobId];
      const retryReason = job.stage === "A" ? job.retryReason : undefined;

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
              })
            : await prepareLlamaJob(job, options.outputDir, llamaModel);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        if (recordFailed(job, reason, 0)) {
          return makeStopResult(idx + 1, {
            stoppedByConsecutiveFailures: true,
          });
        }
        continue;
      }

      // Pending reconciliation (never re-submits on unclear outcome)
      if (existing?.status === "pending") {
        const expectedSize = existing.nativeSize ?? prepared.nativeSize;
        if (existsSync(destPath)) {
          const diskCheck = await verifyOutputOnDisk({
            job,
            outputDir: options.outputDir,
            destPath,
            nativeSize: expectedSize,
          });
          if (diskCheck.valid) {
            recordDone({
              job,
              destPath,
              nativeSize: expectedSize,
              inputChecksums:
                existing.inputChecksums ?? prepared.inputChecksums,
              requestHash: existing.requestHash ?? prepared.requestHash,
              durationSeconds: existing.durationSeconds,
              mode: "reconciled",
              existing,
              ...(diskCheck.outputFiles
                ? { outputFiles: diskCheck.outputFiles }
                : {}),
              ...(existing.retryReason
                ? { retryReason: existing.retryReason }
                : {}),
            });
            continue;
          }
          unlinkSync(destPath);
        }

        if (job.backend === "comfy" && prepared.backend === "comfy") {
          const rec = await reconcilePendingComfyJob({
            job,
            existing,
            prepared,
            outputDir: options.outputDir,
            destPath,
            comfyUrl,
            fetchFn,
            timeoutMs: queueTimeoutMs,
          });
          if (rec.status === "recovered-host") {
            recordDone({
              job,
              destPath,
              nativeSize: expectedSize,
              inputChecksums:
                existing.inputChecksums ?? prepared.inputChecksums,
              requestHash: existing.requestHash ?? prepared.requestHash,
              durationSeconds: existing.durationSeconds,
              mode: "reconciled",
              existing,
              ...(rec.outputFiles ? { outputFiles: rec.outputFiles } : {}),
              ...(existing.retryReason
                ? { retryReason: existing.retryReason }
                : {}),
            });
            continue;
          }
          if (rec.status === "failed-host") {
            if (
              recordFailed(job, rec.reason, 0, {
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
        return makeStopResult(idx, { stoppedByUnclearPending: job.jobId });
      }

      // Resume verification: inputs, request, native size, and output file(s) must all match
      if (existing?.status === "completed") {
        const expectedSize = existing.nativeSize ?? prepared.nativeSize;
        const outputCheck = await verifyOutputOnDisk({
          job,
          outputDir: options.outputDir,
          destPath,
          nativeSize: expectedSize,
          ...(existing.sha256 ? { expectedSha256: existing.sha256 } : {}),
          ...(existing.outputFiles
            ? { expectedOutputFiles: existing.outputFiles }
            : {}),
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

      if (gpuTurnDir && !gpuTurnAcquired) {
        const turn = acquireGpuTurn(
          gpuTurnDir,
          cappedMinutes,
          new Date(nowMs()).toISOString(),
          undefined,
          () => {
            gpuTurnAcquired = true;
          },
        );
        if (!turn.acquired) {
          return makeStopResult(idx, {
            stoppedByGpuTurnBusy: { path: gpuTurnDir, owner: turn.owner },
          });
        }
      }

      if (existsSync(cardStopPath)) {
        return makeStopResult(idx, { stoppedByCardStop: true });
      }
      if (isOverBudget(job.expectedSeconds)) {
        return makeStopResult(idx, { stoppedByTimeBudget: true });
      }

      if (prepared.backend === "comfy") {
        const dep = await host.checkDependencies(
          prepared.hostJob.requirements,
          AbortSignal.timeout(
            Math.min(queueTimeoutMs, remainingMsForRequest()),
          ),
        );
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
      // recheck stop file, time left, and ComfyUI /queue empty.
      if (existsSync(cardStopPath)) {
        return makeStopResult(idx, { stoppedByCardStop: true });
      }
      if (isOverBudget(job.expectedSeconds)) {
        return makeStopResult(idx, { stoppedByTimeBudget: true });
      }
      let queueEmpty: boolean;
      try {
        queueEmpty = await isComfyQueueEmpty(
          comfyUrl,
          fetchFn,
          Math.min(queueTimeoutMs, remainingMsForRequest()),
        );
      } catch {
        return makeStopResult(
          idx,
          isOverBudget(job.expectedSeconds)
            ? { stoppedByTimeBudget: true }
            : { stoppedByHostUnavailable: true },
        );
      }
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

      manifest.entries[job.jobId] = {
        jobId: job.jobId,
        backend: job.backend,
        status: "pending",
        outputPath: job.outputRelPath,
        nativeSize: prepared.nativeSize,
        inputChecksums: prepared.inputChecksums,
        requestHash: prepared.requestHash,
        ...(job.backend === "comfy" ? { pendingPrefix: attemptPrefix } : {}),
        seed: job.seed,
        durationSeconds: 0,
        ...(retryReason ? { retryReason } : {}),
        completedAt: new Date(nowMs()).toISOString(),
      };
      saveManifest(manifestPath, manifest);

      if (existsSync(cardStopPath) || isOverBudget(job.expectedSeconds)) {
        const byStop = existsSync(cardStopPath);
        delete manifest.entries[job.jobId];
        saveManifest(manifestPath, manifest);
        return makeStopResult(
          idx,
          byStop ? { stoppedByCardStop: true } : { stoppedByTimeBudget: true },
        );
      }

      const jobStartMs = nowMs();

      if (job.backend === "comfy" && prepared.backend === "comfy") {
        try {
          const res = await host.run(
            prepared.hostJob,
            new AbortController().signal,
          );
          const durationSeconds = Number(
            ((nowMs() - jobStartMs) / 1000).toFixed(2),
          );
          const written = await parseAndWriteComfyResult({
            job,
            result: res,
            outputDir: options.outputDir,
            destPath,
            nativeSize: prepared.nativeSize,
            ...(prepared.findPartsInput
              ? { findPartsInput: prepared.findPartsInput }
              : {}),
          });
          recordDone({
            job,
            destPath,
            nativeSize: prepared.nativeSize,
            inputChecksums: prepared.inputChecksums,
            requestHash: prepared.requestHash,
            durationSeconds,
            mode: "completed",
            pendingPrefix: attemptPrefix,
            ...(written.outputFiles
              ? { outputFiles: written.outputFiles }
              : {}),
            ...(retryReason ? { retryReason } : {}),
          });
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

        try {
          parseAndWriteLlamaJointsResult({
            responseBody: await response.json(),
            destPath,
            nativeSize: prepared.nativeSize,
            expectedNames: prepared.expectedBoneNames,
            model: prepared.model,
            seed: job.seed,
          });
          recordDone({
            job,
            destPath,
            nativeSize: prepared.nativeSize,
            inputChecksums: prepared.inputChecksums,
            requestHash: prepared.requestHash,
            durationSeconds,
            mode: "completed",
          });
        } catch (err) {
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
