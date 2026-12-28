import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, relative } from "node:path";
import {
  backgroundRemovalSegmentRequirements,
  createImageHost,
  defineImageHostJob,
  ImageHostError,
  type ImageHostGraph,
  type ImageHostJob,
  type ImageHostOptions,
  type ImageHostPicture,
  type ImageHostResult,
} from "@slotbench/image-host";
import {
  buildFindPartsJob,
  parseFindPartsResult,
  type FindPartsInput,
  type FindPartsResult,
  type MaskPicture,
} from "@slotbench/pictures";
import sharp from "sharp";
import { z } from "zod";
import {
  buildStageAJobs,
  TWELVE_CHARACTERS,
  type CardJobSpec,
  type StageAJobSpec,
  type StageBComfyJobSpec,
} from "./fixed-set.js";
import {
  DEFAULT_JOINTS_MODEL,
  DEFAULT_LLAMA_URL,
  parseLlamaChatCompletionJoints,
  prepareLlamaJointsRequest,
  SLICE10_JOINTS_SETTINGS,
  type LlamaJointsRequestBody,
} from "./joints.js";
import { buildFindPartsQueriesForKind, type Point2D } from "./kinds.js";
import { readAndVerifyMarksFile } from "./marks.js";

export const DEFAULT_CARD_STOP_PATH =
  "C:\\code\\animatica-briefs\\card-stop.txt";
export const DEFAULT_EVIDENCE_ROOT = "C:\\code\\animatica-trial\\evidence";
export const DEFAULT_COMFY_URL = "http://127.0.0.1:8188";
export const DEFAULT_PIECE_MINUTES = 15;
export const DEFAULT_QUEUE_TIMEOUT_MS = 5000;
export const DEFAULT_LLAMA_TIMEOUT_MS = 120_000;
export const DEFAULT_GPU_TURN_DIR =
  "C:\\Users\\dheye\\scenaria-evidence\\workspace-22\\gpu-turn";

export type CopiedPictureRecord = {
  characterId: string;
  sourcePath: string;
  destPath: string;
  sha256: string;
};

export type NativeSize = {
  width: number;
  height: number;
};

export type SupersededRecord = {
  jobId: string;
  archivedAt: string;
  reason: string;
  archivedPath?: string | undefined;
  reasonFilePath?: string | undefined;
  previousSha256?: string | undefined;
};

export type RunnerManifestEntry = {
  jobId: string;
  backend?: "comfy" | "llama" | undefined;
  status: "pending" | "completed" | "failed" | "not-possible";
  outputPath: string;
  outputFiles?: Record<string, string> | undefined;
  sha256?: string | undefined;
  nativeSize?: NativeSize | undefined;
  inputChecksums?: Record<string, string> | undefined;
  requestHash?: string | undefined;
  pendingPrefix?: string | undefined;
  seed: number;
  durationSeconds: number;
  reason?: string | undefined;
  retryReason?: string | undefined;
  completedAt: string;
};

export type RunnerManifest = {
  consecutiveFailures?: number | undefined;
  lastFailureResetAt?: string | undefined;
  superseded?: SupersededRecord[] | undefined;
  entries: Record<string, RunnerManifestEntry>;
};

export type RunnerResult = {
  completed: string[];
  reconciled: string[];
  remade: Array<{ jobId: string; reason: string; archivedPath?: string }>;
  skippedExisting: string[];
  skippedFailed: string[];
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
    | {
        jobId: string;
        path: string;
        errors: string[];
      }
    | undefined;
  stoppedByChecksumMismatch?:
    | {
        jobId: string;
        path: string;
        expected: string;
        actual: string | null;
      }
    | undefined;
  stoppedByMissingDependency?:
    | {
        jobId: string;
        status: string;
        missingFiles: readonly string[];
      }
    | undefined;
  stoppedByConsecutiveFailures: boolean;
  stoppedByHostUnavailable: boolean;
  elapsedSeconds: number;
};

export function sha256Buffer(buf: Uint8Array | string): string {
  return createHash("sha256").update(buf).digest("hex");
}

export function sha256File(path: string): string {
  return sha256Buffer(readFileSync(path));
}

function writeBytesAtomic(destPath: string, bytes: Uint8Array | string): void {
  mkdirSync(dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmpPath, bytes);
  renameSync(tmpPath, destPath);
}

/**
 * Copy the first three finished pictures of the fixed set from `evidenceRoot`
 * into `outputDir/stage-a/<id>/finished.png` and verify each SHA-256 checksum.
 */
export function copyFirstThreeFinishedPictures(
  outputDir: string,
  evidenceRoot = DEFAULT_EVIDENCE_ROOT,
): CopiedPictureRecord[] {
  const records: CopiedPictureRecord[] = [];
  for (const ch of TWELVE_CHARACTERS) {
    if (!ch.existingFinished) continue;
    const sourcePath = join(evidenceRoot, ch.existingFinished.evidenceRelPath);
    if (!existsSync(sourcePath)) {
      throw new Error(`Missing source picture: ${sourcePath}`);
    }
    const sourceHash = sha256File(sourcePath);
    if (sourceHash !== ch.existingFinished.sha256) {
      throw new Error(
        `Checksum mismatch for ${sourcePath}: got ${sourceHash}, expected ${ch.existingFinished.sha256}`,
      );
    }
    const destPath = join(outputDir, "stage-a", ch.id, "finished.png");
    mkdirSync(dirname(destPath), { recursive: true });
    copyFileSync(sourcePath, destPath);
    const destHash = sha256File(destPath);
    if (destHash !== ch.existingFinished.sha256) {
      throw new Error(
        `Copied checksum mismatch for ${destPath}: got ${destHash}, expected ${ch.existingFinished.sha256}`,
      );
    }
    records.push({
      characterId: ch.id,
      sourcePath,
      destPath,
      sha256: destHash,
    });
  }
  return records;
}

const NativeSizeSchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});

const SupersededSchema = z.object({
  jobId: z.string(),
  archivedAt: z.string(),
  reason: z.string(),
  archivedPath: z.string().optional(),
  reasonFilePath: z.string().optional(),
  previousSha256: z.string().optional(),
});

const ManifestSchema = z.object({
  consecutiveFailures: z.number().int().nonnegative().default(0),
  lastFailureResetAt: z.string().optional(),
  superseded: z.array(SupersededSchema).optional(),
  entries: z.record(
    z.string(),
    z.object({
      jobId: z.string(),
      backend: z.enum(["comfy", "llama"]).optional(),
      status: z
        .enum(["pending", "completed", "failed", "not-possible"])
        .default("completed"),
      outputPath: z.string(),
      outputFiles: z.record(z.string(), z.string()).optional(),
      sha256: z.string().optional(),
      nativeSize: NativeSizeSchema.optional(),
      inputChecksums: z.record(z.string(), z.string()).optional(),
      requestHash: z.string().optional(),
      pendingPrefix: z.string().optional(),
      seed: z.number(),
      durationSeconds: z.number().default(0),
      reason: z.string().optional(),
      retryReason: z.string().optional(),
      completedAt: z.string(),
    }),
  ),
});

export function loadManifest(manifestPath: string): RunnerManifest {
  if (!existsSync(manifestPath)) return { consecutiveFailures: 0, entries: {} };
  const parsed: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
  return ManifestSchema.parse(parsed);
}

/**
 * Persist manifest atomically via temp file + rename.
 */
export function saveManifest(
  manifestPath: string,
  manifest: RunnerManifest,
): void {
  writeBytesAtomic(manifestPath, JSON.stringify(manifest, null, 2));
}

async function verifyDecodedPngSize(
  input: string | Uint8Array,
  expectedWidth: number,
  expectedHeight: number,
): Promise<boolean> {
  try {
    const { info } = await sharp(input)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return (
      info.width === expectedWidth &&
      info.height === expectedHeight &&
      info.channels === 4
    );
  } catch {
    return false;
  }
}

async function writeVerifiedPngAtomic(
  destPath: string,
  bytes: Uint8Array,
  expectedWidth: number,
  expectedHeight: number,
): Promise<void> {
  const valid = await verifyDecodedPngSize(
    bytes,
    expectedWidth,
    expectedHeight,
  );
  if (!valid) {
    throw new ImageHostError(
      "failed",
      `Decoded picture does not match expected ${String(expectedWidth)}x${String(expectedHeight)}`,
    );
  }
  mkdirSync(dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmpPath, bytes);
  const diskValid = await verifyDecodedPngSize(
    tmpPath,
    expectedWidth,
    expectedHeight,
  );
  if (!diskValid) {
    if (existsSync(tmpPath)) unlinkSync(tmpPath);
    throw new ImageHostError("failed", "Written temp picture failed decode");
  }
  renameSync(tmpPath, destPath);
}

const FindPartsSavedSchema = z.object({
  sideConvention: z.string(),
  size: NativeSizeSchema,
  foregroundArea: z.number().int().nonnegative(),
  parts: z.array(
    z.object({
      name: z.string(),
      state: z.enum(["found", "unclear", "missing"]),
      reasons: z.array(z.string()),
      rawArea: z.number().int().nonnegative(),
      claimedArea: z.number().int().nonnegative(),
      exclusiveArea: z.number().int().nonnegative(),
      claimedMaskRelPath: z.string(),
      claimedMaskSha256: z.string().regex(/^[0-9a-f]{64}$/),
      exclusiveMaskRelPath: z.string(),
      exclusiveMaskSha256: z.string().regex(/^[0-9a-f]{64}$/),
    }),
  ),
  overlaps: z.array(z.unknown()),
  duplicatePairs: z.array(z.unknown()),
  unclaimed: z.object({
    area: z.number().int().nonnegative(),
    maskRelPath: z.string(),
    maskSha256: z.string().regex(/^[0-9a-f]{64}$/),
  }),
});

export type SavedFindPartsFile = z.infer<typeof FindPartsSavedSchema>;

const Slice10JointsSavedSchema = z.object({
  model: z.string(),
  seed: z.number().int(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  joints: z.record(z.string(), z.tuple([z.number(), z.number()])),
  rawJoints: z.record(z.string(), z.tuple([z.number(), z.number()])),
  tips: z.record(z.string(), z.tuple([z.number(), z.number()])).optional(),
});

export type SavedSlice10JointsFile = z.infer<typeof Slice10JointsSavedSchema>;

function toPosixRel(baseDir: string, fullPath: string): string {
  return relative(baseDir, fullPath).replaceAll("\\", "/");
}

function sanitizeFilenameSegment(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, "_");
}

async function encodeGrayscaleMaskPng(
  mask: Uint8Array,
  width: number,
  height: number,
): Promise<Buffer> {
  return sharp(mask, { raw: { width, height, channels: 1 } })
    .png()
    .toBuffer();
}

/**
 * Unified atomic writer for Slice 9 `find-parts` results (normal run and recovery alike).
 * Persists every part's `claimedMask` and `exclusiveMask`, plus `unclaimed.mask`, as
 * verified grayscale PNGs beside the JSON file, then writes the JSON file atomically.
 */
async function writeFindPartsResultAtomic(
  outputDir: string,
  destPath: string,
  parsed: FindPartsResult,
): Promise<{ outputFiles: Record<string, string> }> {
  const { width, height } = parsed.size;
  const stem = basename(destPath, extname(destPath));
  const masksDir = join(dirname(destPath), `${stem}-masks`);
  mkdirSync(masksDir, { recursive: true });

  const outputFiles: Record<string, string> = {};
  const savedParts: SavedFindPartsFile["parts"] = [];

  for (const part of parsed.parts) {
    const safeName = sanitizeFilenameSegment(part.name);
    const claimedPath = join(masksDir, `${safeName}-claimed.png`);
    const exclusivePath = join(masksDir, `${safeName}-exclusive.png`);

    const claimedPng = await encodeGrayscaleMaskPng(
      part.claimedMask,
      width,
      height,
    );
    await writeVerifiedPngAtomic(claimedPath, claimedPng, width, height);
    const claimedRel = toPosixRel(outputDir, claimedPath);
    const claimedSha = sha256File(claimedPath);
    outputFiles[claimedRel] = claimedSha;

    const exclusivePng = await encodeGrayscaleMaskPng(
      part.exclusiveMask,
      width,
      height,
    );
    await writeVerifiedPngAtomic(exclusivePath, exclusivePng, width, height);
    const exclusiveRel = toPosixRel(outputDir, exclusivePath);
    const exclusiveSha = sha256File(exclusivePath);
    outputFiles[exclusiveRel] = exclusiveSha;

    savedParts.push({
      name: part.name,
      state: part.state,
      reasons: [...part.reasons],
      rawArea: part.rawArea,
      claimedArea: part.claimedArea,
      exclusiveArea: part.exclusiveArea,
      claimedMaskRelPath: claimedRel,
      claimedMaskSha256: claimedSha,
      exclusiveMaskRelPath: exclusiveRel,
      exclusiveMaskSha256: exclusiveSha,
    });
  }

  const unclaimedPath = join(masksDir, "unclaimed.png");
  const unclaimedPng = await encodeGrayscaleMaskPng(
    parsed.unclaimed.mask,
    width,
    height,
  );
  await writeVerifiedPngAtomic(unclaimedPath, unclaimedPng, width, height);
  const unclaimedRel = toPosixRel(outputDir, unclaimedPath);
  const unclaimedSha = sha256File(unclaimedPath);
  outputFiles[unclaimedRel] = unclaimedSha;

  const jsonPayload = {
    job: parsed.job,
    promptId: parsed.promptId,
    clientId: parsed.clientId,
    sideConvention: parsed.sideConvention,
    size: parsed.size,
    foregroundArea: parsed.foregroundArea,
    parts: savedParts,
    overlaps: parsed.overlaps,
    duplicatePairs: parsed.duplicatePairs,
    unclaimed: {
      area: parsed.unclaimed.area,
      maskRelPath: unclaimedRel,
      maskSha256: unclaimedSha,
    },
  };
  writeBytesAtomic(destPath, JSON.stringify(jsonPayload, null, 2));
  return { outputFiles };
}

/**
 * Unified parser + atomic writer for ComfyUI job replies (normal run AND recovery).
 */
async function parseAndWriteComfyResult(params: {
  job: StageAJobSpec | StageBComfyJobSpec;
  result: ImageHostResult;
  outputDir: string;
  destPath: string;
  nativeSize: NativeSize;
  findPartsInput?: FindPartsInput;
}): Promise<{ outputFiles?: Record<string, string> }> {
  if (params.findPartsInput) {
    const parsedParts = parseFindPartsResult(
      params.result,
      params.findPartsInput,
    );
    return writeFindPartsResultAtomic(
      params.outputDir,
      params.destPath,
      parsedParts,
    );
  }

  const pic = params.result.pictures[0];
  if (!pic) {
    throw new ImageHostError(
      "failed",
      `Job ${params.job.jobId} returned no pictures`,
    );
  }
  await writeVerifiedPngAtomic(
    params.destPath,
    pic.bytes,
    params.nativeSize.width,
    params.nativeSize.height,
  );
  return {};
}

function toMutablePointRecord(
  rec: Readonly<Record<string, Point2D>>,
): Record<string, [number, number]> {
  const out: Record<string, [number, number]> = {};
  for (const [k, [x, y]] of Object.entries(rec)) {
    out[k] = [x, y];
  }
  return out;
}

/**
 * Unified parser + atomic writer for llama-server joint replies.
 */
function parseAndWriteLlamaJointsResult(params: {
  responseBody: unknown;
  destPath: string;
  nativeSize: NativeSize;
  expectedNames: readonly string[];
  model: string;
  seed: number;
}): SavedSlice10JointsFile {
  const { parsed } = parseLlamaChatCompletionJoints({
    responseBody: params.responseBody,
    outputWidth: params.nativeSize.width,
    outputHeight: params.nativeSize.height,
    expectedNames: params.expectedNames,
  });
  const payload: SavedSlice10JointsFile = {
    model: params.model,
    seed: params.seed,
    width: params.nativeSize.width,
    height: params.nativeSize.height,
    joints: toMutablePointRecord(parsed.canonicalJoints),
    rawJoints: toMutablePointRecord(parsed.rawJoints),
    ...(Object.keys(parsed.tips).length > 0
      ? { tips: toMutablePointRecord(parsed.tips) }
      : {}),
  };
  writeBytesAtomic(params.destPath, JSON.stringify(payload, null, 2));
  return payload;
}

const LockSchema = z.object({
  pid: z.number().int().positive(),
  startedAt: z.string(),
});

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (
      typeof err === "object" &&
      err !== null &&
      "code" in err &&
      err.code === "ESRCH"
    ) {
      return false;
    }
    return true;
  }
}

function acquireOutputLock(
  outputDir: string,
):
  | { acquired: true; lockPath: string }
  | { acquired: false; pid: number; lockPath: string } {
  mkdirSync(outputDir, { recursive: true });
  const lockPath = join(outputDir, "runner.lock");
  const payload = JSON.stringify({
    pid: process.pid,
    startedAt: new Date().toISOString(),
  });

  try {
    writeFileSync(lockPath, payload, { flag: "wx" });
    return { acquired: true, lockPath };
  } catch (err) {
    if (
      typeof err !== "object" ||
      err === null ||
      !("code" in err) ||
      err.code !== "EEXIST"
    ) {
      throw err;
    }
  }

  let existingPid: number | null = null;
  try {
    const parsed = LockSchema.safeParse(
      JSON.parse(readFileSync(lockPath, "utf8")),
    );
    if (parsed.success) existingPid = parsed.data.pid;
  } catch {
    existingPid = null;
  }

  if (
    existingPid !== null &&
    existingPid !== process.pid &&
    isProcessAlive(existingPid)
  ) {
    return { acquired: false, pid: existingPid, lockPath };
  }

  writeBytesAtomic(lockPath, payload);
  return { acquired: true, lockPath };
}

function releaseOutputLock(lockPath: string): void {
  if (!existsSync(lockPath)) return;
  try {
    const parsed = LockSchema.safeParse(
      JSON.parse(readFileSync(lockPath, "utf8")),
    );
    if (parsed.success && parsed.data.pid === process.pid) {
      unlinkSync(lockPath);
    }
  } catch {
    // Ignore unreadable lock on cleanup
  }
}

const AcceptedSchema = z.record(z.string(), z.string());

/**
 * Load `accepted.json` from `outputDir` if present (maps characterId -> relative image path).
 */
export function loadAcceptedFinished(
  outputDir: string,
): Record<string, string> {
  const acceptedPath = join(outputDir, "accepted.json");
  if (!existsSync(acceptedPath)) return {};
  const parsed: unknown = JSON.parse(readFileSync(acceptedPath, "utf8"));
  return AcceptedSchema.parse(parsed);
}

const QueueSchema = z.object({
  queue_running: z.array(z.unknown()),
  queue_pending: z.array(z.unknown()),
});

export async function isComfyQueueEmpty(
  comfyUrl = DEFAULT_COMFY_URL,
  fetchFn: typeof fetch = fetch,
  timeoutMs = DEFAULT_QUEUE_TIMEOUT_MS,
): Promise<boolean> {
  const res = await fetchFn(`${comfyUrl}/queue`, {
    signal: AbortSignal.timeout(Math.max(1, timeoutMs)),
  });
  if (!res.ok) {
    throw new Error(`ComfyUI /queue failed: ${res.status} ${res.statusText}`);
  }
  const body: unknown = await res.json();
  const q = QueueSchema.parse(body);
  return q.queue_running.length === 0 && q.queue_pending.length === 0;
}

/**
 * Stage A finished picture graph: exact match to `flux()` in
 * `C:\code\animatica-trial\parts-art-graphs.mjs` (guidance 3.5, 20 steps, 1024x1024).
 */
export function buildStageAComfyGraph(
  job: Pick<StageAJobSpec, "prompt" | "seed" | "width" | "height">,
  runPrefix: string,
): ImageHostGraph {
  return {
    "1": {
      class_type: "CheckpointLoaderSimple",
      inputs: { ckpt_name: "flux1-dev-fp8.safetensors" },
    },
    "2": {
      class_type: "CLIPTextEncode",
      inputs: { text: job.prompt, clip: ["1", 1] },
    },
    "3": {
      class_type: "FluxGuidance",
      inputs: { conditioning: ["2", 0], guidance: 3.5 },
    },
    "4": {
      class_type: "CLIPTextEncode",
      inputs: { text: "", clip: ["1", 1] },
    },
    "5": {
      class_type: "EmptySD3LatentImage",
      inputs: { width: job.width, height: job.height, batch_size: 1 },
    },
    "6": {
      class_type: "KSampler",
      inputs: {
        seed: job.seed,
        steps: 20,
        cfg: 1,
        sampler_name: "euler",
        scheduler: "simple",
        denoise: 1,
        model: ["1", 0],
        positive: ["3", 0],
        negative: ["4", 0],
        latent_image: ["5", 0],
      },
    },
    "7": {
      class_type: "VAEDecode",
      inputs: { samples: ["6", 0], vae: ["1", 2] },
    },
    "8": {
      class_type: "SaveImage",
      inputs: {
        filename_prefix: runPrefix,
        images: ["7", 0],
      },
    },
  };
}

/**
 * Kontext edit graph: exact match node-for-node to
 * `C:\code\animatica-character-parts\rig\frog\{pose-1,nohead-1,headonly-1}.json`.
 */
export function buildKontextEditGraph(params: {
  prompt: string;
  seed: number;
  width?: number;
  height?: number;
  runPrefix: string;
  inputFilename: string;
}): ImageHostGraph {
  const width = params.width ?? 1024;
  const height = params.height ?? 1024;
  return {
    "1": {
      class_type: "CheckpointLoaderSimple",
      inputs: { ckpt_name: "flux1-dev-fp8.safetensors" },
    },
    "2": {
      class_type: "CLIPTextEncode",
      inputs: { clip: ["1", 1], text: params.prompt },
    },
    "3": {
      class_type: "FluxGuidance",
      inputs: { conditioning: ["2", 0], guidance: 2.5 },
    },
    "4": {
      class_type: "CLIPTextEncode",
      inputs: { clip: ["1", 1], text: "" },
    },
    "5": {
      class_type: "EmptySD3LatentImage",
      inputs: { width, height, batch_size: 1 },
    },
    "6": {
      class_type: "KSampler",
      inputs: {
        model: ["13", 0],
        positive: ["15", 0],
        negative: ["4", 0],
        latent_image: ["5", 0],
        seed: params.seed,
        steps: 20,
        cfg: 1,
        sampler_name: "euler",
        scheduler: "simple",
        denoise: 1,
      },
    },
    "7": {
      class_type: "VAEDecode",
      inputs: { samples: ["6", 0], vae: ["1", 2] },
    },
    "8": {
      class_type: "SaveImage",
      inputs: {
        images: ["7", 0],
        filename_prefix: params.runPrefix,
      },
    },
    "9": {
      class_type: "LoadImage",
      inputs: { image: params.inputFilename },
    },
    "13": {
      class_type: "UNETLoader",
      inputs: {
        unet_name: "flux1-dev-kontext_fp8_scaled.safetensors",
        weight_dtype: "default",
      },
    },
    "14": {
      class_type: "VAEEncode",
      inputs: { pixels: ["9", 0], vae: ["1", 2] },
    },
    "15": {
      class_type: "ReferenceLatent",
      inputs: { conditioning: ["3", 0], latent: ["14", 0] },
    },
  };
}

/**
 * SAM 3.1 detect graph: exact match node-for-node to
 * `C:\code\animatica-character-parts\rig\frog\find-head.json`.
 */
export function buildSamDetectGraph(params: {
  prompt: string;
  runPrefix: string;
  inputFilename: string;
}): ImageHostGraph {
  return {
    "1": {
      class_type: "CheckpointLoaderSimple",
      inputs: { ckpt_name: "sam3.1_multiplex_fp16.safetensors" },
    },
    "2": {
      class_type: "LoadImage",
      inputs: { image: params.inputFilename },
    },
    "3": {
      class_type: "CLIPTextEncode",
      inputs: { text: params.prompt, clip: ["1", 1] },
    },
    "4": {
      class_type: "SAM3_Detect",
      inputs: {
        model: ["1", 0],
        image: ["2", 0],
        threshold: 0.5,
        refine_iterations: 2,
        individual_masks: false,
        conditioning: ["3", 0],
      },
    },
    "5": {
      class_type: "MaskToImage",
      inputs: { mask: ["4", 0] },
    },
    "8": {
      class_type: "SaveImage",
      inputs: {
        images: ["5", 0],
        filename_prefix: params.runPrefix,
      },
    },
  };
}

/**
 * BiRefNet outline graph: exact match node-for-node to
 * `C:\code\animatica-character-parts\rig\frog\outline.json`.
 */
export function buildBiRefNetOutlineGraph(params: {
  runPrefix: string;
  inputFilename: string;
}): ImageHostGraph {
  return {
    "1": {
      class_type: "LoadImage",
      inputs: { image: params.inputFilename },
    },
    "2": {
      class_type: "BiRefNetRMBG",
      inputs: {
        image: ["1", 0],
        model: "BiRefNet-general",
        mask_blur: 0,
        mask_offset: 0,
        invert_output: false,
        refine_foreground: false,
        background: "Alpha",
      },
    },
    "7": {
      class_type: "MaskToImage",
      inputs: { mask: ["2", 1] },
    },
    "8": {
      class_type: "SaveImage",
      inputs: {
        images: ["7", 0],
        filename_prefix: params.runPrefix,
      },
    },
  };
}

async function getImageDimensions(bytes: Buffer): Promise<NativeSize> {
  const meta = await sharp(bytes).metadata();
  if (!meta.width || !meta.height) {
    throw new ImageHostError("failed", "Input picture has invalid dimensions");
  }
  return { width: meta.width, height: meta.height };
}

/**
 * Extract a 1-channel foreground alpha/coverage mask from an outline PNG
 * (supports both opaque BiRefNet grayscale masks via R channel and RGBA cutouts via alpha).
 */
export async function extractForegroundMaskFromOutline(
  outlineBytes: Buffer,
): Promise<MaskPicture> {
  const { data, info } = await sharp(outlineBytes)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const pixelCount = info.width * info.height;
  let hasTransparency = false;
  for (let i = 0; i < pixelCount; i++) {
    if ((data[i * 4 + 3] ?? 255) < 255) {
      hasTransparency = true;
      break;
    }
  }
  const mask = new Uint8Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    mask[i] = hasTransparency ? (data[i * 4 + 3] ?? 0) : (data[i * 4] ?? 0);
  }
  return { width: info.width, height: info.height, data: mask };
}

type PreparedUpload = {
  filename: string;
  bytes: Uint8Array;
  format: "png" | "webp";
};

type PreparedCardJob =
  | {
      backend: "comfy";
      nativeSize: NativeSize;
      inputChecksums: Record<string, string>;
      requestHash: string;
      uploads: PreparedUpload[];
      hostJob: ImageHostJob;
      findPartsInput?: FindPartsInput;
    }
  | {
      backend: "llama";
      nativeSize: NativeSize;
      inputChecksums: Record<string, string>;
      requestHash: string;
      llamaBody: LlamaJointsRequestBody;
      expectedBoneNames: readonly string[];
      model: string;
    };

function computeInputChecksums(
  outputDir: string,
  relPaths: readonly string[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rel of [...new Set(relPaths)].sort()) {
    out[rel] = sha256File(join(outputDir, rel));
  }
  return out;
}

const JointsInputFileSchema = z.object({
  joints: z.record(z.string(), z.tuple([z.number(), z.number()])),
});

async function prepareCardJob(params: {
  job: CardJobSpec;
  outputDir: string;
  attemptPrefix: string;
  llamaModel: string;
  editOutputSize?: number;
}): Promise<PreparedCardJob> {
  const { job, outputDir, attemptPrefix } = params;
  const maxFileBytes = 16 * 1024 * 1024;
  const inputChecksums = computeInputChecksums(outputDir, job.requiredInputs);

  if (job.backend === "llama") {
    const inputBytes = readFileSync(join(outputDir, job.inputRelPath));
    const nativeSize = await getImageDimensions(inputBytes);
    const prepared = await prepareLlamaJointsRequest({
      imageBytes: inputBytes,
      characterName: job.character.name,
      characterKind: job.character.kind,
      bones: job.bones,
      seed: job.seed,
      model: params.llamaModel,
    });
    const requestHash = sha256Buffer(
      JSON.stringify({
        backend: "llama",
        kind: job.kind,
        model: params.llamaModel,
        seed: job.seed,
        nativeSize,
        settings: SLICE10_JOINTS_SETTINGS,
        prompt: prepared.prompt,
        schema: prepared.schema,
      }),
    );
    return {
      backend: "llama",
      nativeSize,
      inputChecksums,
      requestHash,
      llamaBody: prepared.body,
      expectedBoneNames: prepared.expectedNames,
      model: params.llamaModel,
    };
  }

  if (job.stage === "A") {
    const nativeSize: NativeSize = { width: job.width, height: job.height };
    const hostJob = defineImageHostJob({
      prefix: attemptPrefix,
      requirements: {
        nodes: [
          "CheckpointLoaderSimple",
          "CLIPTextEncode",
          "FluxGuidance",
          "EmptySD3LatentImage",
          "KSampler",
          "VAEDecode",
          "SaveImage",
        ],
        modelFiles: [
          { folder: "checkpoints", file: "flux1-dev-fp8.safetensors" },
        ],
      },
      output: {
        node: "8",
        pictures: 1,
        format: "png",
        size: nativeSize,
        maxFileBytes,
      },
      graph: (runPrefix) => buildStageAComfyGraph(job, runPrefix),
    });
    const requestHash = sha256Buffer(
      JSON.stringify({
        backend: "comfy",
        stage: "A",
        kind: job.kind,
        prompt: job.prompt,
        seed: job.seed,
        nativeSize,
      }),
    );
    return {
      backend: "comfy",
      nativeSize,
      inputChecksums,
      requestHash,
      uploads: [],
      hostJob,
    };
  }

  const inputBytes = readFileSync(join(outputDir, job.inputRelPath));
  const inputDims = await getImageDimensions(inputBytes);
  const uploadedInputFilename = `${attemptPrefix}-in.png`;

  if (job.kind === "outline" || job.kind === "nohead-outline") {
    const hostJob = defineImageHostJob({
      prefix: attemptPrefix,
      requirements: {
        nodes: [
          "LoadImage",
          ...backgroundRemovalSegmentRequirements.nodes,
          "MaskToImage",
          "SaveImage",
        ],
        ...(backgroundRemovalSegmentRequirements.menuChecks
          ? {
              menuChecks: [...backgroundRemovalSegmentRequirements.menuChecks],
            }
          : {}),
        ...(backgroundRemovalSegmentRequirements.modelFiles
          ? {
              modelFiles: [...backgroundRemovalSegmentRequirements.modelFiles],
            }
          : {}),
      },
      output: {
        node: "8",
        pictures: 1,
        format: "png",
        size: inputDims,
        maxFileBytes,
      },
      graph: (runPrefix) =>
        buildBiRefNetOutlineGraph({
          runPrefix,
          inputFilename: uploadedInputFilename,
        }),
    });
    const requestHash = sha256Buffer(
      JSON.stringify({
        backend: "comfy",
        kind: job.kind,
        nativeSize: inputDims,
      }),
    );
    return {
      backend: "comfy",
      nativeSize: inputDims,
      inputChecksums,
      requestHash,
      uploads: [
        {
          filename: uploadedInputFilename,
          bytes: new Uint8Array(inputBytes),
          format: "png",
        },
      ],
      hostJob,
    };
  }

  if (job.kind === "find-head" || job.kind === "find-tail") {
    const hostJob = defineImageHostJob({
      prefix: attemptPrefix,
      requirements: {
        nodes: [
          "CheckpointLoaderSimple",
          "LoadImage",
          "CLIPTextEncode",
          "SAM3_Detect",
          "MaskToImage",
          "SaveImage",
        ],
        modelFiles: [
          {
            folder: "checkpoints",
            file: "sam3.1_multiplex_fp16.safetensors",
          },
        ],
      },
      output: {
        node: "8",
        pictures: 1,
        format: "png",
        size: inputDims,
        maxFileBytes,
      },
      graph: (runPrefix) =>
        buildSamDetectGraph({
          prompt: job.prompt,
          runPrefix,
          inputFilename: uploadedInputFilename,
        }),
    });
    const requestHash = sha256Buffer(
      JSON.stringify({
        backend: "comfy",
        kind: job.kind,
        prompt: job.prompt,
        nativeSize: inputDims,
      }),
    );
    return {
      backend: "comfy",
      nativeSize: inputDims,
      inputChecksums,
      requestHash,
      uploads: [
        {
          filename: uploadedInputFilename,
          bytes: new Uint8Array(inputBytes),
          format: "png",
        },
      ],
      hostJob,
    };
  }

  if (job.kind === "find-parts-names" || job.kind === "find-parts-points") {
    let jointsMap: Record<string, Point2D> | undefined;
    if (job.kind === "find-parts-points") {
      if (!job.jointsRelPath) {
        throw new Error(`Job ${job.jobId} missing jointsRelPath`);
      }
      const jointsRaw: unknown = JSON.parse(
        readFileSync(join(outputDir, job.jointsRelPath), "utf8"),
      );
      jointsMap = JointsInputFileSchema.parse(jointsRaw).joints;
    }

    const queries = buildFindPartsQueriesForKind({
      kind: job.character.kind,
      hasTail: job.character.hasTail,
      mode: job.kind === "find-parts-points" ? "points" : "names",
      ...(jointsMap ? { joints: jointsMap } : {}),
    });

    if (!job.outlineRelPath) {
      throw new Error(`Job ${job.jobId} missing outlineRelPath`);
    }
    const outlineBytes = readFileSync(join(outputDir, job.outlineRelPath));
    const foregroundMask = await extractForegroundMaskFromOutline(outlineBytes);
    if (
      foregroundMask.width !== inputDims.width ||
      foregroundMask.height !== inputDims.height
    ) {
      throw new ImageHostError(
        "failed",
        `Outline dimensions (${String(foregroundMask.width)}x${String(foregroundMask.height)}) do not match picture dimensions (${String(inputDims.width)}x${String(inputDims.height)})`,
      );
    }

    const rawBuf = await sharp(inputBytes).ensureAlpha().raw().toBuffer();
    const findPartsInput: FindPartsInput = {
      picture: {
        width: inputDims.width,
        height: inputDims.height,
        data: new Uint8Array(
          rawBuf.buffer,
          rawBuf.byteOffset,
          rawBuf.byteLength,
        ),
      },
      parts: queries,
      foregroundMask,
    };
    const rawHostJob = await buildFindPartsJob({
      ...findPartsInput,
      prefix: attemptPrefix,
    });
    const uploadedBytes =
      rawHostJob.uploads[0]?.bytes ?? new Uint8Array(inputBytes);
    const uploadFormat = rawHostJob.uploads[0]?.format ?? "png";
    const findPartsFilename = `${attemptPrefix}-in.${uploadFormat}`;

    // Wrap without internal uploads so uploads happen strictly BEFORE our stop/deadline gate.
    const hostJob = defineImageHostJob({
      prefix: rawHostJob.prefix,
      requirements: rawHostJob.requirements,
      output: {
        node: rawHostJob.output.node,
        pictures: {
          min: rawHostJob.output.minPictures,
          max: rawHostJob.output.maxPictures,
        },
        format: rawHostJob.output.format,
        size: rawHostJob.output.size,
        maxFileBytes: rawHostJob.output.maxFileBytes,
        maxTotalBytes: rawHostJob.output.maxTotalBytes,
      },
      graph: (runPrefix) => {
        const g = rawHostJob.buildGraph(runPrefix);
        const loadNode = g["1"];
        if (loadNode && loadNode.class_type === "LoadImage") {
          return {
            ...g,
            "1": {
              class_type: "LoadImage",
              inputs: { ...loadNode.inputs, image: findPartsFilename },
            },
          };
        }
        return g;
      },
    });

    const requestHash = sha256Buffer(
      JSON.stringify({
        backend: "comfy",
        kind: job.kind,
        queries,
        nativeSize: inputDims,
      }),
    );
    return {
      backend: "comfy",
      nativeSize: inputDims,
      inputChecksums,
      requestHash,
      uploads: [
        {
          filename: findPartsFilename,
          bytes: uploadedBytes,
          format: uploadFormat,
        },
      ],
      hostJob,
      findPartsInput,
    };
  }

  // Kontext edit (cutting-pose, nohead, headonly, changed-color, changed-pose)
  const editDim = params.editOutputSize ?? 1024;
  const nativeSize: NativeSize = { width: editDim, height: editDim };
  const hostJob = defineImageHostJob({
    prefix: attemptPrefix,
    requirements: {
      nodes: [
        "CheckpointLoaderSimple",
        "CLIPTextEncode",
        "FluxGuidance",
        "EmptySD3LatentImage",
        "KSampler",
        "VAEDecode",
        "SaveImage",
        "LoadImage",
        "UNETLoader",
        "VAEEncode",
        "ReferenceLatent",
      ],
      modelFiles: [
        { folder: "checkpoints", file: "flux1-dev-fp8.safetensors" },
        {
          folder: "diffusion_models",
          file: "flux1-dev-kontext_fp8_scaled.safetensors",
        },
      ],
    },
    output: {
      node: "8",
      pictures: 1,
      format: "png",
      size: nativeSize,
      maxFileBytes,
    },
    graph: (runPrefix) =>
      buildKontextEditGraph({
        prompt: job.prompt,
        seed: job.seed,
        width: nativeSize.width,
        height: nativeSize.height,
        runPrefix,
        inputFilename: uploadedInputFilename,
      }),
  });
  const requestHash = sha256Buffer(
    JSON.stringify({
      backend: "comfy",
      kind: job.kind,
      prompt: job.prompt,
      seed: job.seed,
      nativeSize,
    }),
  );
  return {
    backend: "comfy",
    nativeSize,
    inputChecksums,
    requestHash,
    uploads: [
      {
        filename: uploadedInputFilename,
        bytes: new Uint8Array(inputBytes),
        format: "png",
      },
    ],
    hostJob,
  };
}

async function uploadToComfy(params: {
  comfyUrl: string;
  upload: PreparedUpload;
  fetchFn: typeof fetch;
  timeoutMs: number;
}): Promise<void> {
  const mime = params.upload.format === "webp" ? "image/webp" : "image/png";
  const body = new FormData();
  body.set(
    "image",
    new Blob([new Uint8Array(params.upload.bytes)], { type: mime }),
    params.upload.filename,
  );
  const res = await params.fetchFn(`${params.comfyUrl}/upload/image`, {
    method: "POST",
    body,
    signal: AbortSignal.timeout(Math.max(1, params.timeoutMs)),
    redirect: "error",
  });
  if (!res.ok) {
    await res.body?.cancel();
    const transient =
      res.status >= 500 || res.status === 408 || res.status === 429;
    throw new ImageHostError(
      transient ? "unavailable" : "failed",
      `Upload rejected before submission: HTTP ${String(res.status)}`,
    );
  }
  const reply: unknown = await res.json();
  z.object({
    name: z.literal(params.upload.filename),
    subfolder: z.literal(""),
    type: z.literal("input"),
  }).parse(reply);
}

const HistoryEntrySchema = z.object({
  prompt: z.tuple([
    z.number(),
    z.string(),
    z.record(
      z.string(),
      z.object({
        class_type: z.string(),
        inputs: z.record(z.string(), z.unknown()),
      }),
    ),
    z.object({ client_id: z.string().optional() }).passthrough(),
    z.array(z.string()),
  ]),
  status: z.object({
    completed: z.boolean(),
    status_str: z.string(),
  }),
  outputs: z.record(
    z.string(),
    z.object({
      images: z
        .array(
          z.object({
            filename: z.string(),
            subfolder: z.string().optional(),
            type: z.string().optional(),
          }),
        )
        .optional(),
    }),
  ),
});

async function verifyOutputOnDisk(params: {
  job: CardJobSpec;
  outputDir: string;
  destPath: string;
  nativeSize: NativeSize;
  expectedSha256?: string;
  expectedOutputFiles?: Record<string, string>;
}): Promise<{ valid: boolean; reason?: string; actualSha256: string | null }> {
  if (!existsSync(params.destPath)) {
    return {
      valid: false,
      reason: `output file missing: ${params.job.outputRelPath}`,
      actualSha256: null,
    };
  }

  const actualSha = sha256File(params.destPath);
  if (params.expectedSha256 && actualSha !== params.expectedSha256) {
    return {
      valid: false,
      reason: `output checksum mismatch for ${params.job.outputRelPath}`,
      actualSha256: actualSha,
    };
  }

  if (params.job.outputRelPath.endsWith(".png")) {
    const ok = await verifyDecodedPngSize(
      params.destPath,
      params.nativeSize.width,
      params.nativeSize.height,
    );
    if (!ok) {
      return {
        valid: false,
        reason: `output PNG failed decode or size mismatch (expected ${String(params.nativeSize.width)}x${String(params.nativeSize.height)})`,
        actualSha256: actualSha,
      };
    }
    return { valid: true, actualSha256: actualSha };
  }

  if (params.job.backend === "llama") {
    try {
      const parsed = Slice10JointsSavedSchema.parse(
        JSON.parse(readFileSync(params.destPath, "utf8")),
      );
      if (
        parsed.width !== params.nativeSize.width ||
        parsed.height !== params.nativeSize.height
      ) {
        return {
          valid: false,
          reason: `joints output dimensions mismatch (expected ${String(params.nativeSize.width)}x${String(params.nativeSize.height)})`,
          actualSha256: actualSha,
        };
      }
      const expectedNames = new Set(params.job.bones.map((b) => b.name));
      const actualNames = Object.keys(parsed.rawJoints);
      if (
        actualNames.length !== expectedNames.size ||
        actualNames.some((n) => !expectedNames.has(n))
      ) {
        return {
          valid: false,
          reason: `joints output bone set mismatch`,
          actualSha256: actualSha,
        };
      }
      return { valid: true, actualSha256: actualSha };
    } catch {
      return {
        valid: false,
        reason: `joints output JSON invalid`,
        actualSha256: actualSha,
      };
    }
  }

  if (
    params.job.kind === "find-parts-names" ||
    params.job.kind === "find-parts-points"
  ) {
    try {
      const parsed = FindPartsSavedSchema.parse(
        JSON.parse(readFileSync(params.destPath, "utf8")),
      );
      if (
        parsed.size.width !== params.nativeSize.width ||
        parsed.size.height !== params.nativeSize.height
      ) {
        return {
          valid: false,
          reason: `find-parts output dimensions mismatch`,
          actualSha256: actualSha,
        };
      }
      const maskChecks: Array<{ rel: string; sha: string }> = [
        {
          rel: parsed.unclaimed.maskRelPath,
          sha: parsed.unclaimed.maskSha256,
        },
        ...parsed.parts.flatMap((p) => [
          { rel: p.claimedMaskRelPath, sha: p.claimedMaskSha256 },
          { rel: p.exclusiveMaskRelPath, sha: p.exclusiveMaskSha256 },
        ]),
      ];
      for (const m of maskChecks) {
        const abs = join(params.outputDir, m.rel);
        if (!existsSync(abs) || sha256File(abs) !== m.sha) {
          return {
            valid: false,
            reason: `find-parts mask missing or checksum mismatch: ${m.rel}`,
            actualSha256: actualSha,
          };
        }
        const ok = await verifyDecodedPngSize(
          abs,
          params.nativeSize.width,
          params.nativeSize.height,
        );
        if (!ok) {
          return {
            valid: false,
            reason: `find-parts mask decode/size mismatch: ${m.rel}`,
            actualSha256: actualSha,
          };
        }
      }
      if (params.expectedOutputFiles) {
        for (const [rel, sha] of Object.entries(params.expectedOutputFiles)) {
          const abs = join(params.outputDir, rel);
          if (!existsSync(abs) || sha256File(abs) !== sha) {
            return {
              valid: false,
              reason: `recorded output file missing or changed: ${rel}`,
              actualSha256: actualSha,
            };
          }
        }
      }
      return { valid: true, actualSha256: actualSha };
    } catch {
      return {
        valid: false,
        reason: `find-parts output JSON invalid`,
        actualSha256: actualSha,
      };
    }
  }

  return { valid: true, actualSha256: actualSha };
}

function sameStringRecord(
  a: Record<string, string> | undefined,
  b: Record<string, string>,
): { equal: boolean; diffKey?: string } {
  if (!a) return { equal: true };
  const keysA = Object.keys(a).sort();
  const keysB = Object.keys(b).sort();
  if (keysA.length !== keysB.length) {
    const missing =
      keysB.find((k) => !Object.hasOwn(a, k)) ??
      keysA.find((k) => !Object.hasOwn(b, k));
    return { equal: false, ...(missing ? { diffKey: missing } : {}) };
  }
  for (const k of keysB) {
    if (a[k] !== b[k]) return { equal: false, diffKey: k };
  }
  return { equal: true };
}

function archiveSupersededOutput(params: {
  outputDir: string;
  destPath: string;
  previous: RunnerManifestEntry;
  reason: string;
  archivedAtIso: string;
}): SupersededRecord {
  const ext = extname(params.destPath);
  const dir = dirname(params.destPath);
  const stem = basename(params.destPath, ext);

  let idx = 1;
  while (existsSync(join(dir, `${stem}.prev-${String(idx)}${ext}`))) {
    idx++;
  }
  const tag = `prev-${String(idx)}`;
  let archivedRelPath: string | undefined;

  if (existsSync(params.destPath)) {
    const archivedAbs = join(dir, `${stem}.${tag}${ext}`);
    renameSync(params.destPath, archivedAbs);
    archivedRelPath = toPosixRel(params.outputDir, archivedAbs);
  }

  // If find-parts masks folder exists, move it beside the archived JSON too.
  const masksDir = join(dir, `${stem}-masks`);
  let archivedMasksDirRel: string | undefined;
  if (existsSync(masksDir)) {
    const archivedMasksAbs = join(dir, `${stem}.${tag}-masks`);
    renameSync(masksDir, archivedMasksAbs);
    archivedMasksDirRel = toPosixRel(params.outputDir, archivedMasksAbs);
  }

  const reasonAbs = join(dir, `${stem}.${tag}.reason.json`);
  writeBytesAtomic(
    reasonAbs,
    JSON.stringify(
      {
        jobId: params.previous.jobId,
        archivedAt: params.archivedAtIso,
        reason: params.reason,
        archivedPath: archivedRelPath,
        ...(archivedMasksDirRel
          ? { archivedMasksDir: archivedMasksDirRel }
          : {}),
        previousEntry: params.previous,
      },
      null,
      2,
    ),
  );
  const reasonRelPath = toPosixRel(params.outputDir, reasonAbs);

  return {
    jobId: params.previous.jobId,
    archivedAt: params.archivedAtIso,
    reason: params.reason,
    ...(archivedRelPath ? { archivedPath: archivedRelPath } : {}),
    reasonFilePath: reasonRelPath,
    ...(params.previous.sha256
      ? { previousSha256: params.previous.sha256 }
      : {}),
  };
}

async function reconcilePendingJob(params: {
  job: CardJobSpec;
  existing: RunnerManifestEntry;
  prepared: PreparedCardJob;
  outputDir: string;
  destPath: string;
  comfyUrl: string;
  fetchFn: typeof fetch;
  timeoutMs: number;
}): Promise<
  | { status: "recovered-disk"; outputFiles?: Record<string, string> }
  | { status: "recovered-host"; outputFiles?: Record<string, string> }
  | { status: "failed-host"; reason: string }
  | { status: "unclear" }
> {
  const expectedSize = params.existing.nativeSize ?? params.prepared.nativeSize;

  if (existsSync(params.destPath)) {
    const diskCheck = await verifyOutputOnDisk({
      job: params.job,
      outputDir: params.outputDir,
      destPath: params.destPath,
      nativeSize: expectedSize,
    });
    if (diskCheck.valid) {
      let outputFiles: Record<string, string> | undefined;
      if (
        params.job.kind === "find-parts-names" ||
        params.job.kind === "find-parts-points"
      ) {
        const parsed = FindPartsSavedSchema.parse(
          JSON.parse(readFileSync(params.destPath, "utf8")),
        );
        outputFiles = {
          [parsed.unclaimed.maskRelPath]: parsed.unclaimed.maskSha256,
        };
        for (const p of parsed.parts) {
          outputFiles[p.claimedMaskRelPath] = p.claimedMaskSha256;
          outputFiles[p.exclusiveMaskRelPath] = p.exclusiveMaskSha256;
        }
      }
      return {
        status: "recovered-disk",
        ...(outputFiles ? { outputFiles } : {}),
      };
    }
    // Half or invalid file on disk: remove it before asking host
    unlinkSync(params.destPath);
  }

  // llama-server has no history endpoint; if not validly written on disk, stop for operator inspection
  if (
    params.job.backend === "llama" ||
    params.prepared.backend === "llama" ||
    !params.existing.pendingPrefix
  ) {
    return { status: "unclear" };
  }

  try {
    const res = await params.fetchFn(`${params.comfyUrl}/history`, {
      signal: AbortSignal.timeout(Math.max(1, params.timeoutMs)),
    });
    if (!res.ok) return { status: "unclear" };
    const raw: unknown = await res.json();
    const historyMap = z.record(z.string(), HistoryEntrySchema).safeParse(raw);
    if (!historyMap.success) return { status: "unclear" };

    for (const [promptId, entry] of Object.entries(historyMap.data)) {
      const graph = entry.prompt[2];
      let matchedSaveNodeId: string | undefined;
      for (const [nodeId, node] of Object.entries(graph)) {
        if (
          node.class_type === "SaveImage" &&
          typeof node.inputs["filename_prefix"] === "string" &&
          node.inputs["filename_prefix"].startsWith(
            params.existing.pendingPrefix,
          )
        ) {
          matchedSaveNodeId = nodeId;
          break;
        }
      }
      if (!matchedSaveNodeId) continue;

      if (entry.status.status_str === "error") {
        return {
          status: "failed-host",
          reason: "Reconciled failed job from ComfyUI history",
        };
      }

      if (entry.status.completed && entry.status.status_str === "success") {
        const images = entry.outputs[matchedSaveNodeId]?.images;
        if (!images || images.length === 0) return { status: "unclear" };

        const expectedMin = params.prepared.hostJob.output.minPictures;
        const expectedMax = params.prepared.hostJob.output.maxPictures;
        if (images.length < expectedMin || images.length > expectedMax) {
          return {
            status: "failed-host",
            reason: `Reconciled output picture count ${String(images.length)} outside expected ${String(expectedMin)}..${String(expectedMax)}`,
          };
        }

        const pictures: ImageHostPicture[] = [];
        for (const img of images) {
          const qs = new URLSearchParams({
            type: img.type ?? "output",
            subfolder: img.subfolder ?? "",
            filename: img.filename,
          });
          const viewRes = await params.fetchFn(
            `${params.comfyUrl}/view?${qs.toString()}`,
            { signal: AbortSignal.timeout(Math.max(1, params.timeoutMs)) },
          );
          if (!viewRes.ok) return { status: "unclear" };
          const bytes = Buffer.from(await viewRes.arrayBuffer());
          const decoded = await sharp(bytes)
            .ensureAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true });
          if (
            decoded.info.width !== expectedSize.width ||
            decoded.info.height !== expectedSize.height ||
            decoded.info.channels !== 4
          ) {
            return {
              status: "failed-host",
              reason: `Reconciled image dimensions ${String(decoded.info.width)}x${String(decoded.info.height)} do not match expected ${String(expectedSize.width)}x${String(expectedSize.height)}`,
            };
          }
          pictures.push({
            filename: img.filename,
            format: "png",
            bytes,
            rgba: new Uint8Array(
              decoded.data.buffer,
              decoded.data.byteOffset,
              decoded.data.byteLength,
            ),
            size: expectedSize,
          });
        }

        const hostResult: ImageHostResult = {
          promptId,
          clientId: entry.prompt[3].client_id ?? "recovered",
          pictures,
        };
        const written = await parseAndWriteComfyResult({
          job: params.job,
          result: hostResult,
          outputDir: params.outputDir,
          destPath: params.destPath,
          nativeSize: expectedSize,
          ...(params.prepared.findPartsInput
            ? { findPartsInput: params.prepared.findPartsInput }
            : {}),
        });
        return {
          status: "recovered-host",
          ...(written.outputFiles ? { outputFiles: written.outputFiles } : {}),
        };
      }
      return { status: "unclear" };
    }
    return { status: "unclear" };
  } catch {
    return { status: "unclear" };
  }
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
  editOutputSize?: number;
  nowMs?: () => number;
  fetchFn?: typeof fetch;
  hostOptions?: ImageHostOptions;
};

export type RunJobsOptions = RunCardJobsOptions;

/**
 * The single function for asking the graphics card for anything (ComfyUI pictures,
 * outlines, parts, AND llama-server joints).
 * - Holds the shared output lock, shared GPU turn directory, 15-minute piece allowance,
 *   stop file, consecutive-failure counter, marks gate, and atomic pending record.
 * - Rechecks the stop file and remaining time directly before submission, AFTER uploads.
 * - Records input checksums, request hash, and native output dimensions with each job.
 * - Uses one parser and one atomic writer in both normal runs and pending recovery.
 * - Resumes a completed job only if inputs, request, and output files all match;
 *   otherwise keeps the old file beside it with a reason and makes it again
 *   (Stage A finished pictures with tampered outputs still halt without regenerating).
 */
export async function runCardJobs(
  jobs: readonly CardJobSpec[],
  options: RunCardJobsOptions,
): Promise<RunnerResult> {
  const comfyUrl = options.comfyUrl ?? DEFAULT_COMFY_URL;
  const llamaUrl = options.llamaUrl ?? DEFAULT_LLAMA_URL;
  const llamaModel = options.llamaModel ?? DEFAULT_JOINTS_MODEL;
  const llamaTimeoutMs = options.llamaTimeoutMs ?? DEFAULT_LLAMA_TIMEOUT_MS;
  const cardStopPath = options.cardStopPath ?? DEFAULT_CARD_STOP_PATH;
  const manifestPath =
    options.manifestPath ?? join(options.outputDir, "manifest.json");
  const maxSeconds =
    Math.min(
      DEFAULT_PIECE_MINUTES,
      options.maxMinutes ?? DEFAULT_PIECE_MINUTES,
    ) * 60;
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
    const failed: Array<{ jobId: string; reason: string }> = [];
    const notPossible: Array<{ jobId: string; reason: string }> = [];
    const pieceStartMs = nowMs();

    if (options.resetConsecutiveFailures) {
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

    if (consecutiveFailures >= 3) {
      return makeStopResult(0, { stoppedByConsecutiveFailures: true });
    }

    for (let idx = 0; idx < jobs.length; idx++) {
      const job = jobs[idx];
      if (!job) continue;

      const destPath = join(options.outputDir, job.outputRelPath);
      const existing = manifest.entries[job.jobId];

      if (existing?.status === "failed") {
        skippedFailed.push(job.jobId);
        continue;
      }

      // Stage A retry guard
      if (job.stage === "A" && job.retryReason !== undefined) {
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
          const reason = `retry requires ${firstJobId} recorded as completed with matching checksum`;
          manifest.entries[job.jobId] = {
            jobId: job.jobId,
            backend: job.backend,
            status: "not-possible",
            outputPath: job.outputRelPath,
            seed: job.seed,
            durationSeconds: 0,
            reason,
            retryReason: job.retryReason,
            completedAt: new Date(nowMs()).toISOString(),
          };
          saveManifest(manifestPath, manifest);
          notPossible.push({ jobId: job.jobId, reason });
          continue;
        }
      }

      // Marks gate (Pillar 2): verified through the single marks reader BEFORE anything is submitted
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

      // Non-marks required inputs
      const missingInput = job.requiredInputs.find(
        (rel) => !existsSync(join(options.outputDir, rel)),
      );
      if (missingInput) {
        const reason = `missing required input: ${missingInput}`;
        manifest.entries[job.jobId] = {
          jobId: job.jobId,
          backend: job.backend,
          status: "not-possible",
          outputPath: job.outputRelPath,
          seed: job.seed,
          durationSeconds: 0,
          reason,
          completedAt: new Date(nowMs()).toISOString(),
        };
        saveManifest(manifestPath, manifest);
        notPossible.push({ jobId: job.jobId, reason });
        continue;
      }

      const attemptPrefix = `ap-${randomUUID().replaceAll("-", "").slice(0, 12)}-`;
      let prepared: PreparedCardJob;
      try {
        prepared = await prepareCardJob({
          job,
          outputDir: options.outputDir,
          attemptPrefix,
          llamaModel,
          ...(options.editOutputSize !== undefined
            ? { editOutputSize: options.editOutputSize }
            : {}),
        });
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        consecutiveFailures++;
        manifest.consecutiveFailures = consecutiveFailures;
        manifest.entries[job.jobId] = {
          jobId: job.jobId,
          backend: job.backend,
          status: "failed",
          outputPath: job.outputRelPath,
          seed: job.seed,
          durationSeconds: 0,
          reason,
          completedAt: new Date(nowMs()).toISOString(),
        };
        saveManifest(manifestPath, manifest);
        failed.push({ jobId: job.jobId, reason });
        if (consecutiveFailures >= 3) {
          return makeStopResult(idx + 1, {
            stoppedByConsecutiveFailures: true,
          });
        }
        continue;
      }

      // Pending reconciliation (never re-submits on unclear outcome)
      if (existing?.status === "pending") {
        const rec = await reconcilePendingJob({
          job,
          existing,
          prepared,
          outputDir: options.outputDir,
          destPath,
          comfyUrl,
          fetchFn,
          timeoutMs: queueTimeoutMs,
        });
        if (
          rec.status === "recovered-disk" ||
          rec.status === "recovered-host"
        ) {
          const resolvedSize = existing.nativeSize ?? prepared.nativeSize;
          consecutiveFailures = 0;
          manifest.consecutiveFailures = 0;
          manifest.entries[job.jobId] = {
            ...existing,
            backend: job.backend,
            status: "completed",
            sha256: sha256File(destPath),
            nativeSize: resolvedSize,
            inputChecksums: existing.inputChecksums ?? prepared.inputChecksums,
            requestHash: existing.requestHash ?? prepared.requestHash,
            ...(rec.outputFiles ? { outputFiles: rec.outputFiles } : {}),
            completedAt: new Date(nowMs()).toISOString(),
          };
          saveManifest(manifestPath, manifest);
          reconciled.push(job.jobId);
          continue;
        }
        if (rec.status === "failed-host") {
          consecutiveFailures++;
          manifest.consecutiveFailures = consecutiveFailures;
          manifest.entries[job.jobId] = {
            ...existing,
            backend: job.backend,
            status: "failed",
            reason: rec.reason,
            ...(existing.retryReason
              ? { retryReason: existing.retryReason }
              : {}),
            completedAt: new Date(nowMs()).toISOString(),
          };
          saveManifest(manifestPath, manifest);
          failed.push({ jobId: job.jobId, reason: rec.reason });
          if (consecutiveFailures >= 3) {
            return makeStopResult(idx + 1, {
              stoppedByConsecutiveFailures: true,
            });
          }
          continue;
        }
        return makeStopResult(idx, { stoppedByUnclearPending: job.jobId });
      }

      // Resume check for completed entries: inputs, request, native size, and output file(s) must all match
      let remakeReason: string | undefined;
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

        // Stage A finished pictures with missing/tampered output never regenerate automatically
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

      // Acquire shared GPU turn lock before touching either host
      if (gpuTurnDir && !gpuTurnAcquired) {
        try {
          mkdirSync(gpuTurnDir, { recursive: false });
          writeFileSync(
            join(gpuTurnDir, "owner.txt"),
            `animatica-foundation-11 pid=${String(process.pid)} maxMinutes=${String(Math.min(DEFAULT_PIECE_MINUTES, options.maxMinutes ?? DEFAULT_PIECE_MINUTES))} startedAt=${new Date(nowMs()).toISOString()}\n`,
          );
          gpuTurnAcquired = true;
        } catch (err) {
          if (
            typeof err === "object" &&
            err !== null &&
            "code" in err &&
            err.code === "EEXIST"
          ) {
            const ownerFile = join(gpuTurnDir, "owner.txt");
            const owner = existsSync(ownerFile)
              ? readFileSync(ownerFile, "utf8").trim()
              : "unknown owner";
            return makeStopResult(idx, {
              stoppedByGpuTurnBusy: { path: gpuTurnDir, owner },
            });
          }
          throw err;
        }
      }

      // Pre-flight stop & time check
      if (existsSync(cardStopPath)) {
        return makeStopResult(idx, { stoppedByCardStop: true });
      }
      if (isOverBudget(job.expectedSeconds)) {
        return makeStopResult(idx, { stoppedByTimeBudget: true });
      }

      if (prepared.backend === "comfy") {
        // 1. Check host dependencies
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

        // 2. Perform all uploads BEFORE the final stop/deadline/queue gate (Finding 2)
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
              consecutiveFailures++;
              manifest.consecutiveFailures = consecutiveFailures;
              manifest.entries[job.jobId] = {
                jobId: job.jobId,
                backend: "comfy",
                status: "failed",
                outputPath: job.outputRelPath,
                seed: job.seed,
                durationSeconds: 0,
                reason: err.message,
                completedAt: new Date(nowMs()).toISOString(),
              };
              saveManifest(manifestPath, manifest);
              failed.push({ jobId: job.jobId, reason: err.message });
              if (consecutiveFailures >= 3) {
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

        // 3. Immediately AFTER uploads: recheck stop file, time left, and empty /queue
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
          if (isOverBudget(job.expectedSeconds)) {
            return makeStopResult(idx, { stoppedByTimeBudget: true });
          }
          return makeStopResult(idx, { stoppedByHostUnavailable: true });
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
      }

      // Archive superseded previous output beside destPath with reason right before pending write
      let archivedForRemake: SupersededRecord | undefined;
      if (remakeReason && existing) {
        archivedForRemake = archiveSupersededOutput({
          outputDir: options.outputDir,
          destPath,
          previous: existing,
          reason: remakeReason,
          archivedAtIso: new Date(nowMs()).toISOString(),
        });
        manifest.superseded = [
          ...(manifest.superseded ?? []),
          archivedForRemake,
        ];
        remade.push({
          jobId: job.jobId,
          reason: remakeReason,
          ...(archivedForRemake.archivedPath
            ? { archivedPath: archivedForRemake.archivedPath }
            : {}),
        });
      }

      // Persist atomic pending record before dispatch
      const retryReason = job.stage === "A" ? job.retryReason : undefined;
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

      // Final stop & budget check immediately before submission
      if (existsSync(cardStopPath)) {
        delete manifest.entries[job.jobId];
        saveManifest(manifestPath, manifest);
        return makeStopResult(idx, { stoppedByCardStop: true });
      }
      if (isOverBudget(job.expectedSeconds)) {
        delete manifest.entries[job.jobId];
        saveManifest(manifestPath, manifest);
        return makeStopResult(idx, { stoppedByTimeBudget: true });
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

          consecutiveFailures = 0;
          manifest.consecutiveFailures = 0;
          manifest.entries[job.jobId] = {
            jobId: job.jobId,
            backend: "comfy",
            status: "completed",
            outputPath: job.outputRelPath,
            ...(written.outputFiles
              ? { outputFiles: written.outputFiles }
              : {}),
            sha256: sha256File(destPath),
            nativeSize: prepared.nativeSize,
            inputChecksums: prepared.inputChecksums,
            requestHash: prepared.requestHash,
            pendingPrefix: attemptPrefix,
            seed: job.seed,
            durationSeconds,
            ...(retryReason ? { retryReason } : {}),
            completedAt: new Date(nowMs()).toISOString(),
          };
          saveManifest(manifestPath, manifest);
          completed.push(job.jobId);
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
            const reason = err.message;
            consecutiveFailures++;
            manifest.consecutiveFailures = consecutiveFailures;
            manifest.entries[job.jobId] = {
              jobId: job.jobId,
              backend: "comfy",
              status: "failed",
              outputPath: job.outputRelPath,
              nativeSize: prepared.nativeSize,
              inputChecksums: prepared.inputChecksums,
              requestHash: prepared.requestHash,
              seed: job.seed,
              durationSeconds,
              reason,
              ...(retryReason ? { retryReason } : {}),
              completedAt: new Date(nowMs()).toISOString(),
            };
            saveManifest(manifestPath, manifest);
            failed.push({ jobId: job.jobId, reason });
            if (consecutiveFailures >= 3) {
              return makeStopResult(idx + 1, {
                stoppedByConsecutiveFailures: true,
              });
            }
            continue;
          }
          throw err;
        }
      } else if (job.backend === "llama" && prepared.backend === "llama") {
        // llama-server submission through the same card runner
        const llamaJob = job;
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
            delete manifest.entries[llamaJob.jobId];
            saveManifest(manifestPath, manifest);
            return makeStopResult(idx, { stoppedByHostUnavailable: true });
          }
          // Timeout or dropped connection after dispatch: leave pending so it is never re-submitted
          return makeStopResult(idx, {
            stoppedByUnclearPending: llamaJob.jobId,
          });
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
            return makeStopResult(idx, {
              stoppedByUnclearPending: llamaJob.jobId,
            });
          }
          const reason = `llama-server HTTP ${String(response.status)} ${response.statusText}`;
          consecutiveFailures++;
          manifest.consecutiveFailures = consecutiveFailures;
          manifest.entries[llamaJob.jobId] = {
            jobId: llamaJob.jobId,
            backend: "llama",
            status: "failed",
            outputPath: llamaJob.outputRelPath,
            nativeSize: prepared.nativeSize,
            inputChecksums: prepared.inputChecksums,
            requestHash: prepared.requestHash,
            seed: llamaJob.seed,
            durationSeconds,
            reason,
            completedAt: new Date(nowMs()).toISOString(),
          };
          saveManifest(manifestPath, manifest);
          failed.push({ jobId: llamaJob.jobId, reason });
          if (consecutiveFailures >= 3) {
            return makeStopResult(idx + 1, {
              stoppedByConsecutiveFailures: true,
            });
          }
          continue;
        }

        try {
          const body: unknown = await response.json();
          parseAndWriteLlamaJointsResult({
            responseBody: body,
            destPath,
            nativeSize: prepared.nativeSize,
            expectedNames: prepared.expectedBoneNames,
            model: prepared.model,
            seed: llamaJob.seed,
          });
          consecutiveFailures = 0;
          manifest.consecutiveFailures = 0;
          manifest.entries[llamaJob.jobId] = {
            jobId: llamaJob.jobId,
            backend: "llama",
            status: "completed",
            outputPath: llamaJob.outputRelPath,
            sha256: sha256File(destPath),
            nativeSize: prepared.nativeSize,
            inputChecksums: prepared.inputChecksums,
            requestHash: prepared.requestHash,
            seed: llamaJob.seed,
            durationSeconds,
            completedAt: new Date(nowMs()).toISOString(),
          };
          saveManifest(manifestPath, manifest);
          completed.push(llamaJob.jobId);
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          consecutiveFailures++;
          manifest.consecutiveFailures = consecutiveFailures;
          manifest.entries[llamaJob.jobId] = {
            jobId: llamaJob.jobId,
            backend: "llama",
            status: "failed",
            outputPath: llamaJob.outputRelPath,
            nativeSize: prepared.nativeSize,
            inputChecksums: prepared.inputChecksums,
            requestHash: prepared.requestHash,
            seed: llamaJob.seed,
            durationSeconds,
            reason,
            completedAt: new Date(nowMs()).toISOString(),
          };
          saveManifest(manifestPath, manifest);
          failed.push({ jobId: llamaJob.jobId, reason });
          if (consecutiveFailures >= 3) {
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
    if (gpuTurnAcquired && gpuTurnDir) {
      const ownerFile = join(gpuTurnDir, "owner.txt");
      if (existsSync(ownerFile)) unlinkSync(ownerFile);
      if (existsSync(gpuTurnDir)) rmdirSync(gpuTurnDir);
    }
    releaseOutputLock(lock.lockPath);
  }
}

/** Alias kept for existing callers; delegates to the single `runCardJobs` function. */
export const runComfyJobs = runCardJobs;

export function getDefaultStageAJobs(options?: {
  characterId?: string;
  retryIndex?: number;
  retryReason?: string;
}): StageAJobSpec[] {
  return buildStageAJobs(options);
}
