import { randomInt, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  FRAMES_DEFAULTS,
  freeFramesClipId,
  freeFramesClipName,
  framesLengthMs,
  makePictureId,
  type AddPicturesResult,
  type FramesKind,
  type FramesSourceMeta,
  type SceneStore,
} from "@slotbench/animatica-document";
import {
  backgroundRemovalRequirements,
  createImageHost,
  IMAGE_HOST_LIMITS,
  ImageHostError,
  removeBackground,
  type ImageHost,
  type ImageHostPicture,
  type ImageSize,
} from "@slotbench/image-host";
import type { Frames, LiveEffect, MotionDocument } from "@slotbench/motion";
import {
  buildMakeFramesBurstJob,
  buildMakeFramesTurnJob,
  makeFramesBurstRequirements,
  makeFramesTurnRequirements,
  type PixelPicture,
} from "@slotbench/pictures";
import { z } from "zod";
import {
  buildSheetFromSource,
  checkBurstSourceQuality,
  checkTurnSourceQuality,
  packBurstSource,
  packTurnSource,
} from "./frames-sheet.ts";
import { sha256Buffer } from "./json-file.ts";
import { buildFramesPrompt } from "./picture-maker-prompt.ts";

export const PICTURE_MAKER_VERSION_COUNT = 4;
export const MAX_CANDIDATE_MEMORY_BYTES = 32 * 1024 * 1024;
export const DEFAULT_TURN_GEN_SIZE: ImageSize = Object.freeze({
  width: 768,
  height: 768,
});
export const DEFAULT_BURST_GEN_SIZE: ImageSize = Object.freeze({
  width: 320,
  height: 320,
});

export type HostAvailability = "ready" | "away" | "busy";
export type RunStatus = "waiting-queue" | "running" | "ready" | "stopped";
export type StopReason = "user" | "connection-lost" | "restart" | "deadline";
export type VersionStatus = "pending" | "working" | "ready" | "failed";

export interface PictureMakerVersionSummary {
  readonly index: number;
  readonly seed: number;
  readonly status: VersionStatus;
  readonly error?: string;
  readonly bytes?: number;
  readonly count?: number;
  readonly columns?: number;
  readonly fps?: number;
  readonly size?: number;
  readonly width?: number;
  readonly height?: number;
  readonly previewUrl?: string;
}

export interface PictureMakerRunSummary {
  readonly runId: string;
  readonly kind: FramesKind;
  readonly clipName: string;
  readonly subject: string;
  readonly style: string;
  readonly forEffectId?: string;
  readonly status: RunStatus;
  readonly stopReason?: StopReason;
  readonly submittedToHost?: boolean;
  readonly versions: readonly PictureMakerVersionSummary[];
}

export interface PictureMakerStateResponse {
  readonly configured: boolean;
  readonly hostState: HostAvailability;
  readonly run: PictureMakerRunSummary | null;
  readonly restarted?: boolean;
}

export interface StartPictureMakerRequest {
  readonly kind: FramesKind;
  readonly clipName: string;
  readonly subject: string;
  readonly style: string;
  readonly forEffectId?: string;
  /** Automatic callers replace only the run they observed, or require no run. */
  readonly expectedRunId?: string | null;
  /** Number of versions to generate (defaults to PICTURE_MAKER_VERSION_COUNT = 4). */
  readonly versionCount?: number;
  /** Optional absolute epoch-ms deadline enforced across queue checks, model checks, submissions, and waits. */
  readonly deadlineMs?: number;
}

export type StartPictureMakerResult =
  | { readonly ok: true; readonly run: PictureMakerRunSummary }
  | {
      readonly ok: false;
      readonly why: "invalid" | "away" | "busy";
      readonly message: string;
      readonly deadlineExceeded?: boolean;
      readonly run?: PictureMakerRunSummary | null;
    };

export type ActionPictureMakerResult =
  | { readonly ok: true; readonly run: PictureMakerRunSummary }
  | {
      readonly ok: false;
      readonly why: "invalid" | "not-found" | "away" | "busy";
      readonly message: string;
    };

export interface KeepPictureMakerRequest {
  readonly runId: string;
  readonly index: number;
  readonly revision: string;
  readonly clipName?: string;
  readonly keepPictures?: readonly string[];
  readonly pageId?: string;
}

export type KeepPictureMakerResult =
  | (Extract<AddPicturesResult, { readonly ok: true }> & {
      readonly clipId: string;
      readonly sheetId: string;
    })
  | {
      readonly ok: false;
      readonly why:
        "changed-on-disk" | "picture-changed" | "refused" | "not-found";
      readonly message: string;
    };

interface ReadyCandidateData {
  readonly storedPng: Buffer;
  readonly deliveryWebp: Buffer;
  readonly sourcePng: Buffer;
  readonly sourceMeta: Omit<FramesSourceMeta, "file">;
  readonly count: number;
  readonly columns: number;
  readonly fps: number;
  readonly size: number;
  readonly width: number;
  readonly height: number;
}

interface InternalVersionSlot {
  readonly index: number;
  seed: number;
  status: VersionStatus;
  error?: string | undefined;
  candidate?: ReadyCandidateData | undefined;
}

interface InternalRun {
  readonly runId: string;
  readonly kind: FramesKind;
  readonly clipName: string;
  readonly subject: string;
  readonly style: string;
  readonly prompt: string;
  readonly negativePrompt?: string | undefined;
  readonly forEffectId?: string | undefined;
  status: RunStatus;
  stopReason?: StopReason | undefined;
  readonly deadlineMs?: number | undefined;
  hostJobMayBeOpen: boolean;
  readonly slots: readonly InternalVersionSlot[];
  abortController: AbortController | null;
  activePromise: Promise<void> | null;
}

export interface PictureMakerServiceOptions {
  readonly store: SceneStore;
  readonly origin: string | undefined;
  readonly pollQueueMs?: number;
  readonly queueCheckTimeoutMs?: number;
  readonly jobTimeoutMs?: number;
  readonly turnGenSize?: ImageSize;
  readonly burstGenSize?: ImageSize;
  readonly maxCandidateBytes?: number;
  readonly minBurstHeadroomMs?: number;
  /** Optional raw output capture for the card run script, before quality checks. */
  readonly captureRawPicture?: (
    kind: "turn" | "turn-mask" | "burst",
    version: number,
    frame: number,
    picture: Pick<ImageHostPicture, "bytes" | "format">,
  ) => Promise<void>;
}

export interface PictureMakerService {
  getState(knownRunId?: string): Promise<PictureMakerStateResponse>;
  start(request: StartPictureMakerRequest): Promise<StartPictureMakerResult>;
  stop(runId: string): ActionPictureMakerResult;
  resume(runId: string): Promise<ActionPictureMakerResult>;
  retry(runId: string, index: number): Promise<ActionPictureMakerResult>;
  discard(runId?: string): { readonly ok: true };
  keep(request: KeepPictureMakerRequest): Promise<KeepPictureMakerResult>;
  readCandidatePreview(runId: string, index: number): Buffer | undefined;
  dispose(): void;
}

const queueItemSchema = z
  .tuple([z.number(), z.string().min(1)])
  .rest(z.unknown());

const queueResponseSchema = z.object({
  queue_running: z.array(queueItemSchema),
  queue_pending: z.array(queueItemSchema),
});

/**
 * Reads a JSON HTTP response while enforcing `maxBytes` during streaming (never buffering
 * an unbounded reply before checking size). Uses `IMAGE_HOST_LIMITS.maxJsonBytes`.
 * (`libs/shared/image-host/src/client.ts`'s internal `readJson`/`bounded` is not exported.)
 */
async function readBoundedJson(
  response: Response,
  maxBytes: number,
): Promise<
  { readonly ok: true; readonly value: unknown } | { readonly ok: false }
> {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    return { ok: false };
  }
  const cl = response.headers.get("content-length");
  if (cl !== null && Number(cl) > maxBytes) {
    await response.body.cancel();
    return { ok: false };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      const chunk: unknown = next.value;
      if (!(chunk instanceof Uint8Array)) {
        await reader.cancel();
        return { ok: false };
      }
      total += chunk.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { ok: false };
      }
      chunks.push(chunk);
    }
  } catch {
    return { ok: false };
  } finally {
    reader.releaseLock();
  }
  try {
    const text = Buffer.concat(chunks, total).toString("utf8");
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

function pickDistinctSeeds(
  count: number,
  avoid: ReadonlySet<number> = new Set(),
): readonly number[] {
  const seeds: number[] = [];
  const used = new Set<number>(avoid);
  while (seeds.length < count) {
    const candidate = randomInt(100_000, 0x7fffffff);
    if (!used.has(candidate)) {
      used.add(candidate);
      seeds.push(candidate);
    }
  }
  return seeds;
}

function summarizeRun(run: InternalRun): PictureMakerRunSummary {
  return {
    runId: run.runId,
    kind: run.kind,
    clipName: run.clipName,
    subject: run.subject,
    style: run.style,
    ...(run.forEffectId !== undefined ? { forEffectId: run.forEffectId } : {}),
    status: run.status,
    ...(run.stopReason !== undefined ? { stopReason: run.stopReason } : {}),
    submittedToHost: run.hostJobMayBeOpen,
    versions: run.slots.map((slot): PictureMakerVersionSummary => {
      if (slot.status === "ready" && slot.candidate) {
        return {
          index: slot.index,
          seed: slot.seed,
          status: "ready",
          bytes: slot.candidate.deliveryWebp.byteLength,
          count: slot.candidate.count,
          columns: slot.candidate.columns,
          fps: slot.candidate.fps,
          size: slot.candidate.size,
          width: slot.candidate.width,
          height: slot.candidate.height,
          previewUrl: `/picture-maker/runs/${run.runId}/versions/${slot.index.toString()}.webp`,
        };
      }
      return {
        index: slot.index,
        seed: slot.seed,
        status: slot.status,
        ...(slot.error !== undefined ? { error: slot.error } : {}),
      };
    }),
  };
}

function friendlyFailureMessage(error: unknown): {
  readonly connectionLost: boolean;
  readonly message: string;
} {
  if (error instanceof ImageHostError) {
    if (
      error.kind === "interrupted" ||
      error.kind === "unavailable" ||
      error.kind === "missing_dependency"
    ) {
      return {
        connectionLost: true,
        message: "The connection to the picture maker broke off.",
      };
    }
    const lower = error.message.toLowerCase();
    if (lower.includes("too large")) {
      return { connectionLost: false, message: "The answer was too large." };
    }
    if (lower.includes("dimension") || lower.includes("size")) {
      return {
        connectionLost: false,
        message: "The picture was the wrong size.",
      };
    }
    return {
      connectionLost: false,
      message: "This version did not come out right.",
    };
  }
  return {
    connectionLost: true,
    message: "The connection to the picture maker broke off.",
  };
}

function totalCandidateMemoryBytes(run: InternalRun): number {
  let total = 0;
  for (const slot of run.slots) {
    if (slot.candidate) {
      total +=
        slot.candidate.storedPng.byteLength +
        slot.candidate.deliveryWebp.byteLength +
        slot.candidate.sourcePng.byteLength;
    }
  }
  return total;
}

/**
 * Manages the studio server's single set of generated frames versions:
 * - One active set at a time per server
 * - Read-only GET /queue check before starting (never interrupts or touches other jobs)
 * - At most one submission per version per click; never auto-retries on lost connection
 * - Holds candidates strictly in bounded server memory until kept
 */
export function createPictureMakerService(
  options: PictureMakerServiceOptions,
): PictureMakerService {
  const {
    store,
    origin,
    pollQueueMs = 250,
    queueCheckTimeoutMs = 3_000,
    jobTimeoutMs = 120_000,
    turnGenSize = DEFAULT_TURN_GEN_SIZE,
    burstGenSize = DEFAULT_BURST_GEN_SIZE,
    maxCandidateBytes = MAX_CANDIDATE_MEMORY_BYTES,
    minBurstHeadroomMs = 0,
    captureRawPicture,
  } = options;

  const host: ImageHost | undefined = origin
    ? createImageHost(origin, { timeoutMs: jobTimeoutMs })
    : undefined;

  let currentRun: InternalRun | null = null;
  let disposed = false;

  function isCancelled(signal: AbortSignal): boolean {
    return signal.aborted || disposed;
  }

  function remainingDeadlineMs(
    deadlineMs: number | undefined,
  ): number | undefined {
    if (deadlineMs === undefined) return undefined;
    return Math.max(0, deadlineMs - Date.now());
  }

  function isDeadlineExpired(deadlineMs: number | undefined): boolean {
    return deadlineMs !== undefined && Date.now() >= deadlineMs;
  }

  function signalWithDeadline(
    signal: AbortSignal | undefined,
    deadlineMs: number | undefined,
    capMs?: number,
  ): AbortSignal | undefined {
    const rem = remainingDeadlineMs(deadlineMs);
    const effectiveMs =
      rem !== undefined && capMs !== undefined
        ? Math.min(rem, capMs)
        : (rem ?? capMs);
    const parts: AbortSignal[] = [];
    if (signal) parts.push(signal);
    if (effectiveMs !== undefined) {
      parts.push(
        effectiveMs <= 0
          ? AbortSignal.abort(new Error("Deadline exceeded."))
          : AbortSignal.timeout(effectiveMs),
      );
    }
    if (parts.length === 0) return undefined;
    return parts.length === 1 ? parts[0] : AbortSignal.any(parts);
  }

  async function probeQueue(
    signal?: AbortSignal,
    deadlineMs?: number,
  ): Promise<"free" | "busy" | "away"> {
    if (!origin) return "away";
    if (isDeadlineExpired(deadlineMs)) return "away";
    const combined = signalWithDeadline(
      signal,
      deadlineMs,
      queueCheckTimeoutMs,
    );
    const url = new URL("/queue", origin);

    // GET /queue is read-only: retry once on a transient socket error (e.g. closed keep-alive),
    // never on caller abort, timeout, deadline, HTTP error, oversized reply, or invalid JSON.
    const isAborted = (): boolean =>
      combined?.aborted === true || isDeadlineExpired(deadlineMs);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (isAborted()) return "away";
      let response: Response;
      try {
        response = await fetch(url, {
          method: "GET",
          ...(combined !== undefined ? { signal: combined } : {}),
          redirect: "error",
        });
      } catch {
        if (attempt === 0 && !isAborted()) {
          continue;
        }
        return "away";
      }
      try {
        const read = await readBoundedJson(
          response,
          IMAGE_HOST_LIMITS.maxJsonBytes,
        );
        if (!read.ok) return "away";
        const parsed = queueResponseSchema.safeParse(read.value);
        if (!parsed.success) return "away";
        const busy =
          parsed.data.queue_running.length > 0 ||
          parsed.data.queue_pending.length > 0;
        return busy ? "busy" : "free";
      } catch {
        return "away";
      }
    }
    return "away";
  }

  function isRunActive(run: InternalRun | null): boolean {
    return (
      run !== null &&
      (run.status === "waiting-queue" || run.status === "running")
    );
  }

  async function generateOneSlot(
    run: InternalRun,
    slot: InternalVersionSlot,
    controller: AbortController,
  ): Promise<"done" | "connection-lost" | "aborted" | "deadline"> {
    const { signal } = controller;
    const isStillMine = (): boolean =>
      !isCancelled(signal) &&
      currentRun === run &&
      run.abortController === controller;
    const stepSignal = (): AbortSignal =>
      signalWithDeadline(signal, run.deadlineMs) ?? signal;
    const stepTimeoutMs = (): number => {
      const rem = remainingDeadlineMs(run.deadlineMs);
      return rem !== undefined
        ? Math.max(1, Math.min(jobTimeoutMs, rem))
        : jobTimeoutMs;
    };

    if (!host) return "connection-lost";
    if (!isStillMine()) return "aborted";
    if (isDeadlineExpired(run.deadlineMs)) return "deadline";

    slot.status = "working";
    slot.error = undefined;
    slot.candidate = undefined;

    try {
      if (run.kind === "turn") {
        if (isDeadlineExpired(run.deadlineMs)) return "deadline";
        const depsTurn = await host.checkDependencies(
          makeFramesTurnRequirements,
          stepSignal(),
        );
        if (!isStillMine()) return "aborted";
        if (isDeadlineExpired(run.deadlineMs)) return "deadline";
        if (depsTurn.status !== "ready") {
          slot.status = "pending";
          return "connection-lost";
        }
        if (isDeadlineExpired(run.deadlineMs)) return "deadline";
        const depsBg = await host.checkDependencies(
          backgroundRemovalRequirements,
          stepSignal(),
        );
        if (!isStillMine()) return "aborted";
        if (isDeadlineExpired(run.deadlineMs)) return "deadline";
        if (depsBg.status !== "ready") {
          slot.status = "pending";
          return "connection-lost";
        }

        // Check remaining deadline immediately before submitting to host.
        if (isDeadlineExpired(run.deadlineMs)) return "deadline";
        const defaults = FRAMES_DEFAULTS.turn;
        const job = buildMakeFramesTurnJob({
          prompt: run.prompt,
          size: turnGenSize,
          side: defaults.size,
          count: defaults.count,
          fps: defaults.fps,
          repeat: defaults.repeat,
          seed: slot.seed,
          timeoutMs: stepTimeoutMs(),
        });
        // A deadline during output download can still leave this mark set.
        run.hostJobMayBeOpen = true;
        const generated = await host.run(job, stepSignal());
        if (!isStillMine()) return "aborted";
        run.hostJobMayBeOpen = false;
        if (captureRawPicture) {
          await Promise.all(
            generated.pictures.map((picture, i) =>
              captureRawPicture("turn", slot.index, i, picture),
            ),
          );
          if (!isStillMine()) return "aborted";
        }
        if (isDeadlineExpired(run.deadlineMs)) return "deadline";
        const pic = generated.pictures[0];
        if (!pic || generated.pictures.length !== 1) {
          slot.status = "failed";
          slot.error = "This version did not come out right.";
          return "done";
        }
        if (isDeadlineExpired(run.deadlineMs)) return "deadline";
        run.hostJobMayBeOpen = true;
        const cutout = await removeBackground(
          host,
          {
            rgba: pic.rgba,
            size: pic.size,
            prefix: "animatica_turn_bg",
            timeoutMs: stepTimeoutMs(),
          },
          stepSignal(),
        );
        if (!isStillMine()) return "aborted";
        run.hostJobMayBeOpen = false;
        if (captureRawPicture) {
          await captureRawPicture("turn-mask", slot.index, 0, {
            bytes: cutout.maskPng,
            format: "png",
          });
          if (!isStillMine()) return "aborted";
        }
        if (isDeadlineExpired(run.deadlineMs)) return "deadline";
        const cutoutPic: PixelPicture = {
          width: cutout.size.width,
          height: cutout.size.height,
          data: cutout.rgba,
        };
        const quality = checkTurnSourceQuality(cutoutPic);
        if (!quality.ok) {
          slot.status = "failed";
          slot.error = quality.reason ?? "This version did not come out right.";
          return "done";
        }
        const { sourcePng, sourceMeta } = await packTurnSource(cutoutPic);
        const built = await buildSheetFromSource({
          kind: "turn",
          sourcePng,
          sourceMeta,
          count: defaults.count,
          size: defaults.size,
          fps: defaults.fps,
          signal: stepSignal(),
        });
        if (!isStillMine()) return "aborted";
        if (isDeadlineExpired(run.deadlineMs)) return "deadline";
        const candidate: ReadyCandidateData = {
          storedPng: built.storedPng,
          deliveryWebp: built.deliveryWebp,
          sourcePng,
          sourceMeta,
          count: built.count,
          columns: built.columns,
          fps: built.fps,
          size: built.effectiveSize,
          width: built.width,
          height: built.height,
        };
        const nextTotal =
          totalCandidateMemoryBytes(run) +
          candidate.storedPng.byteLength +
          candidate.deliveryWebp.byteLength +
          candidate.sourcePng.byteLength;
        if (nextTotal > maxCandidateBytes) {
          slot.status = "failed";
          slot.error = "The answer was too large.";
          return "done";
        }
        slot.candidate = candidate;
        slot.status = "ready";
        return "done";
      }

      // Burst
      if (isDeadlineExpired(run.deadlineMs)) return "deadline";
      const depsBurst = await host.checkDependencies(
        makeFramesBurstRequirements,
        stepSignal(),
      );
      if (!isStillMine()) return "aborted";
      if (isDeadlineExpired(run.deadlineMs)) return "deadline";
      if (depsBurst.status !== "ready") {
        slot.status = "pending";
        return "connection-lost";
      }
      if (isDeadlineExpired(run.deadlineMs)) return "deadline";
      const defaults = FRAMES_DEFAULTS.burst;
      const job = buildMakeFramesBurstJob({
        prompt: run.prompt,
        ...(run.negativePrompt !== undefined
          ? { negativePrompt: run.negativePrompt }
          : {}),
        size: burstGenSize,
        count: 12,
        fps: defaults.fps,
        repeat: defaults.repeat,
        seed: slot.seed,
        timeoutMs: stepTimeoutMs(),
      });
      if (
        (remainingDeadlineMs(run.deadlineMs) ?? Infinity) < minBurstHeadroomMs
      ) {
        return "deadline";
      }
      run.hostJobMayBeOpen = true;
      const generated = await host.run(job, stepSignal());
      if (!isStillMine()) return "aborted";
      run.hostJobMayBeOpen = false;
      if (captureRawPicture) {
        await Promise.all(
          generated.pictures.map((picture, i) =>
            captureRawPicture("burst", slot.index, i, picture),
          ),
        );
        if (!isStillMine()) return "aborted";
      }
      if (isDeadlineExpired(run.deadlineMs)) return "deadline";
      // Drop the first 3 white-flash Wan 2.1 frames and keep all remaining full-size frames.
      const keptRaw: PixelPicture[] = generated.pictures.slice(3).map((p) => ({
        width: p.size.width,
        height: p.size.height,
        data: p.rgba,
      }));
      const quality = checkBurstSourceQuality(keptRaw);
      if (!quality.ok) {
        slot.status = "failed";
        slot.error = quality.reason ?? "This version did not come out right.";
        return "done";
      }
      const { sourcePng, sourceMeta } = await packBurstSource(keptRaw);
      const built = await buildSheetFromSource({
        kind: "burst",
        sourcePng,
        sourceMeta,
        count: defaults.count,
        size: defaults.size,
        fps: defaults.fps,
        signal: stepSignal(),
      });
      if (!isStillMine()) return "aborted";
      if (isDeadlineExpired(run.deadlineMs)) return "deadline";
      const candidate: ReadyCandidateData = {
        storedPng: built.storedPng,
        deliveryWebp: built.deliveryWebp,
        sourcePng,
        sourceMeta,
        count: built.count,
        columns: built.columns,
        fps: built.fps,
        size: built.effectiveSize,
        width: built.width,
        height: built.height,
      };
      const nextTotal =
        totalCandidateMemoryBytes(run) +
        candidate.storedPng.byteLength +
        candidate.deliveryWebp.byteLength +
        candidate.sourcePng.byteLength;
      if (nextTotal > maxCandidateBytes) {
        slot.status = "failed";
        slot.error = "The answer was too large.";
        return "done";
      }
      slot.candidate = candidate;
      slot.status = "ready";
      return "done";
    } catch (error) {
      if (!isStillMine()) return "aborted";
      if (isDeadlineExpired(run.deadlineMs)) {
        slot.status = "pending";
        slot.error = undefined;
        return "deadline";
      }
      const classified = friendlyFailureMessage(error);
      if (classified.connectionLost) {
        slot.status = "pending";
        slot.error = undefined;
        return "connection-lost";
      }
      slot.status = "failed";
      slot.error = classified.message;
      return "done";
    }
  }

  function launchWorkLoop(
    run: InternalRun,
    slotIndices: readonly number[],
    controller: AbortController,
  ): void {
    run.abortController = controller;
    run.stopReason = undefined;

    let work: Promise<void> | null = null;
    work = (async () => {
      const { signal } = controller;
      const isStillMine = (): boolean =>
        !isCancelled(signal) &&
        currentRun === run &&
        run.abortController === controller;
      try {
        for (const idx of slotIndices) {
          if (!isStillMine()) return;
          if (isDeadlineExpired(run.deadlineMs)) {
            run.status = "stopped";
            run.stopReason = "deadline";
            return;
          }
          const slot = run.slots[idx];
          if (!slot) continue;

          // Check host queue read-only before EACH version (Finding 8).
          for (;;) {
            if (!isStillMine()) return;
            if (isDeadlineExpired(run.deadlineMs)) {
              run.status = "stopped";
              run.stopReason = "deadline";
              return;
            }
            const qState = await probeQueue(signal, run.deadlineMs);
            if (!isStillMine()) return;
            if (isDeadlineExpired(run.deadlineMs)) {
              run.status = "stopped";
              run.stopReason = "deadline";
              return;
            }
            if (qState === "away") {
              run.status = "stopped";
              run.stopReason = "connection-lost";
              return;
            }
            if (qState === "free") break;
            run.status = "waiting-queue";
            const rem = remainingDeadlineMs(run.deadlineMs);
            if (rem !== undefined && rem <= 0) {
              run.status = "stopped";
              run.stopReason = "deadline";
              return;
            }
            const waitMs =
              rem !== undefined ? Math.min(pollQueueMs, rem) : pollQueueMs;
            try {
              await delay(waitMs, undefined, { signal });
            } catch {
              return;
            }
          }

          if (!isStillMine()) return;
          if (isDeadlineExpired(run.deadlineMs)) {
            run.status = "stopped";
            run.stopReason = "deadline";
            return;
          }
          run.status = "running";
          const outcome = await generateOneSlot(run, slot, controller);
          if (!isStillMine()) return;
          if (outcome === "aborted") {
            if (slot.status === "working") {
              slot.status = "pending";
              slot.error = undefined;
            }
            return;
          }
          if (outcome === "deadline") {
            if (slot.status === "working") {
              slot.status = "pending";
              slot.error = undefined;
            }
            run.status = "stopped";
            run.stopReason = "deadline";
            return;
          }
          if (outcome === "connection-lost") {
            if (slot.status === "working") {
              slot.status = "pending";
              slot.error = undefined;
            }
            run.status = "stopped";
            run.stopReason = "connection-lost";
            return;
          }
          run.hostJobMayBeOpen = false;
        }
        if (isStillMine()) {
          // A set is NEVER marked ready while any version is neither ready nor failed.
          const allSettled = run.slots.every(
            (s) => s.status === "ready" || s.status === "failed",
          );
          if (allSettled) {
            run.status = "ready";
            run.stopReason = undefined;
          } else {
            run.status = "stopped";
          }
        }
      } finally {
        // Only clear working slots and abortController if this loop is still the active one;
        // an unwinding loop stopped earlier must never wipe a newer resume/retry reservation.
        if (run.abortController === controller) {
          for (const s of run.slots) {
            if (s.status === "working") {
              s.status = "pending";
              s.error = undefined;
            }
          }
          run.abortController = null;
        }
        if (run.activePromise === work) {
          run.activePromise = null;
        }
      }
    })();

    run.activePromise = work;
  }

  return {
    async getState(knownRunId?: string): Promise<PictureMakerStateResponse> {
      const configured = origin !== undefined;
      if (!configured) {
        return {
          configured: false,
          hostState: "away",
          run: null,
        };
      }
      if (currentRun !== null) {
        const hostState: HostAvailability =
          currentRun.status === "waiting-queue" ||
          currentRun.status === "running"
            ? "busy"
            : (await probeQueue(undefined, currentRun.deadlineMs)) === "away"
              ? "away"
              : "ready";
        return {
          configured: true,
          hostState,
          run: summarizeRun(currentRun),
        };
      }
      const q = await probeQueue();
      const restarted =
        knownRunId !== undefined && knownRunId.length > 0 ? true : undefined;
      return {
        configured: true,
        hostState: q === "free" ? "ready" : q,
        run: null,
        ...(restarted !== undefined ? { restarted } : {}),
      };
    },

    async start(
      request: StartPictureMakerRequest,
    ): Promise<StartPictureMakerResult> {
      // Always validate text before touching the host (empty style sends 0 requests).
      const builtPrompt = buildFramesPrompt({
        kind: request.kind,
        subject: request.subject,
        style: request.style,
      });
      if (!builtPrompt.ok) {
        return { ok: false, why: "invalid", message: builtPrompt.message };
      }

      if (
        request.expectedRunId !== undefined &&
        request.expectedRunId !== (currentRun?.runId ?? null)
      ) {
        return {
          ok: false,
          why: "busy",
          message: "The set of versions has changed.",
          run: currentRun ? summarizeRun(currentRun) : null,
        };
      }

      if (isRunActive(currentRun)) {
        return {
          ok: false,
          why: "busy",
          message: "Another set of versions is already being made.",
          run: currentRun ? summarizeRun(currentRun) : null,
        };
      }

      if (!origin || !host) {
        return {
          ok: false,
          why: "away",
          message: "The picture maker doesn't answer.",
        };
      }
      if (isDeadlineExpired(request.deadlineMs)) {
        return {
          ok: false,
          why: "away",
          deadlineExceeded: true,
          message:
            "Exceeded the card budget before checking the picture maker.",
        };
      }

      // Reserve the run synchronously BEFORE awaiting /queue so concurrent calls see busy
      // and Stop/discard/dispose work from the very first moment (Finding 2).
      const versionCount = Math.max(
        1,
        Math.min(
          PICTURE_MAKER_VERSION_COUNT,
          Math.round(request.versionCount ?? PICTURE_MAKER_VERSION_COUNT),
        ),
      );
      const seeds = pickDistinctSeeds(versionCount);
      const clipName =
        request.clipName.trim() || FRAMES_DEFAULTS[request.kind].defaultName;
      const controller = new AbortController();
      const run: InternalRun = {
        runId: randomUUID(),
        kind: request.kind,
        clipName,
        subject: builtPrompt.subject,
        style: builtPrompt.style,
        prompt: builtPrompt.prompt,
        negativePrompt: builtPrompt.negativePrompt,
        forEffectId: request.forEffectId,
        status: "running",
        deadlineMs: request.deadlineMs,
        hostJobMayBeOpen: false,
        slots: seeds.map((seed, index) => ({
          index,
          seed,
          status: "pending",
        })),
        abortController: controller,
        activePromise: null,
      };
      currentRun = run;

      let q: "free" | "busy" | "away";
      try {
        q = await probeQueue(controller.signal, run.deadlineMs);
      } catch {
        q = "away";
      }

      // Re-check run identity and cancellation after awaiting the queue probe.
      if (
        disposed ||
        currentRun !== run ||
        run.abortController !== controller ||
        controller.signal.aborted
      ) {
        if (run.abortController === controller) {
          run.abortController = null;
        }
        return { ok: true, run: summarizeRun(run) };
      }

      if (isDeadlineExpired(run.deadlineMs)) {
        if (currentRun === run) {
          currentRun = null;
        }
        run.abortController = null;
        return {
          ok: false,
          why: "away",
          deadlineExceeded: true,
          message: "Exceeded the card budget while checking the picture maker.",
        };
      }

      if (q === "away") {
        if (currentRun === run) {
          currentRun = null;
        }
        run.abortController = null;
        return {
          ok: false,
          why: "away",
          message: "The picture maker doesn't answer.",
        };
      }

      run.status = q === "busy" ? "waiting-queue" : "running";
      const indices = Array.from({ length: versionCount }, (_, i) => i);
      launchWorkLoop(run, indices, controller);
      return { ok: true, run: summarizeRun(run) };
    },

    stop(runId: string): ActionPictureMakerResult {
      if (!currentRun || currentRun.runId !== runId) {
        return {
          ok: false,
          why: "not-found",
          message: "That set was not found.",
        };
      }
      const run = currentRun;
      if (run.abortController) {
        run.abortController.abort();
        run.abortController = null;
      }
      for (const slot of run.slots) {
        if (slot.status === "working") {
          slot.status = "pending";
          slot.error = undefined;
        }
      }
      run.status = "stopped";
      run.stopReason = "user";
      return { ok: true, run: summarizeRun(run) };
    },

    async resume(runId: string): Promise<ActionPictureMakerResult> {
      if (!currentRun || currentRun.runId !== runId) {
        return {
          ok: false,
          why: "not-found",
          message: "That set was not found.",
        };
      }
      if (isRunActive(currentRun)) {
        return {
          ok: false,
          why: "busy",
          message: "Already making these versions.",
        };
      }
      if (!origin || !host) {
        return {
          ok: false,
          why: "away",
          message: "The picture maker doesn't answer.",
        };
      }
      const run = currentRun;
      const pendingIndices = run.slots
        .filter((s) => s.status === "pending" || s.status === "working")
        .map((s) => s.index);
      if (pendingIndices.length === 0) {
        const allSettled = run.slots.every(
          (s) => s.status === "ready" || s.status === "failed",
        );
        if (allSettled) {
          run.status = "ready";
          run.stopReason = undefined;
        }
        return { ok: true, run: summarizeRun(run) };
      }

      // Reserve synchronously before awaiting /queue (Finding 2).
      const prevStatus = run.status;
      const prevStopReason = run.stopReason;
      const controller = new AbortController();
      run.status = "running";
      run.stopReason = undefined;
      run.abortController = controller;

      let q: "free" | "busy" | "away";
      try {
        q = await probeQueue(controller.signal);
      } catch {
        q = "away";
      }

      if (
        disposed ||
        currentRun !== run ||
        run.abortController !== controller ||
        controller.signal.aborted
      ) {
        if (run.abortController === controller) {
          run.abortController = null;
        }
        return { ok: true, run: summarizeRun(run) };
      }

      if (q === "away") {
        run.status = prevStatus;
        run.stopReason = prevStopReason;
        run.abortController = null;
        return {
          ok: false,
          why: "away",
          message: "The picture maker doesn't answer.",
        };
      }

      run.status = q === "busy" ? "waiting-queue" : "running";
      run.stopReason = undefined;
      launchWorkLoop(run, pendingIndices, controller);
      return { ok: true, run: summarizeRun(run) };
    },

    async retry(
      runId: string,
      index: number,
    ): Promise<ActionPictureMakerResult> {
      if (!currentRun || currentRun.runId !== runId) {
        return {
          ok: false,
          why: "not-found",
          message: "That set was not found.",
        };
      }
      const run = currentRun;
      const slot = run.slots[index];
      if (!slot) {
        return { ok: false, why: "invalid", message: "Invalid version index." };
      }
      if (isRunActive(run)) {
        return {
          ok: false,
          why: "busy",
          message: "Wait until the current version finishes.",
        };
      }
      if (!origin || !host) {
        return {
          ok: false,
          why: "away",
          message: "The picture maker doesn't answer.",
        };
      }

      // Reserve synchronously before awaiting /queue (Finding 2).
      const prevStatus = run.status;
      const prevStopReason = run.stopReason;
      const controller = new AbortController();
      run.status = "running";
      run.stopReason = undefined;
      run.abortController = controller;

      let q: "free" | "busy" | "away";
      try {
        q = await probeQueue(controller.signal);
      } catch {
        q = "away";
      }

      if (
        disposed ||
        currentRun !== run ||
        run.abortController !== controller ||
        controller.signal.aborted
      ) {
        if (run.abortController === controller) {
          run.abortController = null;
        }
        return { ok: true, run: summarizeRun(run) };
      }

      if (q === "away") {
        run.status = prevStatus;
        run.stopReason = prevStopReason;
        run.abortController = null;
        return {
          ok: false,
          why: "away",
          message: "The picture maker doesn't answer.",
        };
      }

      const usedSeeds = new Set(run.slots.map((s) => s.seed));
      const [nextSeed] = pickDistinctSeeds(1, usedSeeds);
      if (nextSeed !== undefined) slot.seed = nextSeed;
      slot.status = "pending";
      slot.error = undefined;
      slot.candidate = undefined;
      run.status = q === "busy" ? "waiting-queue" : "running";
      run.stopReason = undefined;
      launchWorkLoop(run, [index], controller);
      return { ok: true, run: summarizeRun(run) };
    },

    discard(runId?: string): { readonly ok: true } {
      if (currentRun && (runId === undefined || currentRun.runId === runId)) {
        currentRun.abortController?.abort();
        currentRun.abortController = null;
        currentRun = null;
      }
      return { ok: true };
    },

    async keep(
      request: KeepPictureMakerRequest,
    ): Promise<KeepPictureMakerResult> {
      if (!currentRun || currentRun.runId !== request.runId) {
        return {
          ok: false,
          why: "not-found",
          message: "That set of versions is no longer available.",
        };
      }
      const slot = currentRun.slots[request.index];
      if (!slot || slot.status !== "ready" || !slot.candidate) {
        return {
          ok: false,
          why: "refused",
          message: "That version is not ready to use.",
        };
      }
      const run = currentRun;
      const cand = slot.candidate;

      const opened = await store.open();
      if (opened.revision !== request.revision) {
        return {
          ok: false,
          why: "changed-on-disk",
          message:
            "The scene changed on disk while Animatica was open. Reload to see it.",
        };
      }

      const sheetId = makePictureId(
        { kind: "scene" },
        sha256Buffer(cand.storedPng),
      );
      const desiredName =
        (request.clipName ?? run.clipName).trim() ||
        FRAMES_DEFAULTS[run.kind].defaultName;
      const clipName = freeFramesClipName(opened.motion, desiredName);
      const clipId = freeFramesClipId(opened.motion, clipName);

      const centerCol = Math.floor(opened.scene.grid.columns / 2);
      const centerRow = Math.floor(opened.scene.grid.rows / 2);
      const newFramesClip: Frames = {
        kind: "frames",
        id: clipId,
        name: clipName,
        place: { kind: "reel", column: centerCol, row: centerRow },
        length: framesLengthMs(cand.count, cand.fps),
        sheet: sheetId,
        count: cand.count,
        columns: cand.columns,
        fps: cand.fps,
        repeat: run.kind === "turn",
      };

      const baseClips = opened.motion?.clips ?? [];
      let nextClips = [...baseClips, newFramesClip];

      // When started from an effect ("+ New picture"), put the new turning sheet straight into that effect in the same step!
      if (run.forEffectId !== undefined && run.kind === "turn") {
        nextClips = nextClips.map((c) => {
          if (
            c.id === run.forEffectId &&
            c.kind === "effect" &&
            c.recipe.kind === "particles"
          ) {
            const updated: LiveEffect = {
              ...c,
              recipe: {
                ...c.recipe,
                sprite: {
                  kind: "frames",
                  sheet: sheetId,
                  count: cand.count,
                  columns: cand.columns,
                  fps: cand.fps,
                },
              },
            };
            return updated;
          }
          return c;
        });
      }

      const nextMotion: MotionDocument = {
        schemaVersion: 1,
        rigs: opened.motion?.rigs ?? [],
        clips: nextClips,
      };

      const added = await store.addPictures({
        revision: request.revision,
        pictures: [
          {
            subject: { kind: "scene" },
            png: cand.storedPng,
            deliveryFormat: "webp",
            framesRecord: {
              kind: run.kind,
              subject: run.subject,
              art: { style: run.style },
              seed: slot.seed,
              count: cand.count,
              size: cand.size,
              sourcePng: cand.sourcePng,
              source: cand.sourceMeta,
            },
          },
        ],
        motion: nextMotion,
        fitted: opened.scene.animation?.fitted ?? [],
        ...(request.keepPictures !== undefined
          ? { keepPictures: request.keepPictures }
          : {}),
        ...(request.pageId !== undefined ? { pageId: request.pageId } : {}),
      });
      if (!added.ok) return added;

      // Stop any remaining background versions and clear candidate memory after keeping.
      run.abortController?.abort();
      run.abortController = null;
      if (currentRun === run) currentRun = null;

      return {
        ...added,
        clipId,
        sheetId: added.added[0]?.id ?? sheetId,
      };
    },

    readCandidatePreview(runId: string, index: number): Buffer | undefined {
      if (!currentRun || currentRun.runId !== runId) return undefined;
      const slot = currentRun.slots[index];
      if (!slot || slot.status !== "ready" || !slot.candidate) return undefined;
      return slot.candidate.deliveryWebp;
    },

    dispose() {
      disposed = true;
      if (currentRun) {
        currentRun.abortController?.abort();
        currentRun.abortController = null;
        currentRun = null;
      }
    },
  };
}
