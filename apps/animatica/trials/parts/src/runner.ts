import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  backgroundRemovalSegmentRequirements,
  createImageHost,
  defineImageHostJob,
  ImageHostError,
  type ImageHostGraph,
  type ImageHostJob,
  type ImageHostOptions,
} from "@slotbench/image-host";
import { buildFindPartsJob } from "@slotbench/pictures";
import sharp from "sharp";
import { z } from "zod";
import {
  buildStageAJobs,
  TWELVE_CHARACTERS,
  type StageAJobSpec,
  type StageBJobSpec,
} from "./fixed-set.js";

export const DEFAULT_CARD_STOP_PATH =
  "C:\\code\\animatica-briefs\\card-stop.txt";
export const DEFAULT_EVIDENCE_ROOT = "C:\\code\\animatica-trial\\evidence";
export const DEFAULT_COMFY_URL = "http://127.0.0.1:8188";
export const DEFAULT_PIECE_MINUTES = 15;
export const DEFAULT_QUEUE_TIMEOUT_MS = 5000;

export type CopiedPictureRecord = {
  characterId: string;
  sourcePath: string;
  destPath: string;
  sha256: string;
};

export type RunnerManifestEntry = {
  jobId: string;
  status: "pending" | "completed" | "failed" | "not-possible";
  outputPath: string;
  sha256?: string | undefined;
  pendingPrefix?: string | undefined;
  seed: number;
  durationSeconds: number;
  reason?: string | undefined;
  retryReason?: string | undefined;
  completedAt: string;
};

export type RunnerManifest = {
  entries: Record<string, RunnerManifestEntry>;
};

export type RunnerResult = {
  completed: string[];
  reconciled: string[];
  skippedExisting: string[];
  skippedFailed: string[];
  failed: Array<{ jobId: string; reason: string }>;
  notPossible: Array<{ jobId: string; reason: string }>;
  remainingJobIds: string[];
  stoppedByCardStop: boolean;
  stoppedByBusyQueue: boolean;
  stoppedByTimeBudget: boolean;
  stoppedByUnclearPending?: string | undefined;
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

export function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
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

const ManifestSchema = z.object({
  entries: z.record(
    z.string(),
    z.object({
      jobId: z.string(),
      status: z
        .enum(["pending", "completed", "failed", "not-possible"])
        .default("completed"),
      outputPath: z.string(),
      sha256: z.string().optional(),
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
  if (!existsSync(manifestPath)) return { entries: {} };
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
  mkdirSync(dirname(manifestPath), { recursive: true });
  const tmpPath = `${manifestPath}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(manifest, null, 2));
  renameSync(tmpPath, manifestPath);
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

async function defineHostJobForSpec(
  job: StageAJobSpec | StageBJobSpec,
  outputDir: string,
  jobPrefix: string,
): Promise<ImageHostJob> {
  const maxFileBytes = 16 * 1024 * 1024;
  if (job.stage === "A") {
    return defineImageHostJob({
      prefix: jobPrefix,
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
        size: { width: job.width, height: job.height },
        maxFileBytes,
      },
      graph: (runPrefix) => buildStageAComfyGraph(job, runPrefix),
    });
  }

  const inputBytes = readFileSync(join(outputDir, job.inputRelPath));

  if (job.kind === "outline" || job.kind === "nohead-outline") {
    return defineImageHostJob({
      prefix: jobPrefix,
      requirements: {
        nodes: [
          "LoadImage",
          ...backgroundRemovalSegmentRequirements.nodes,
          "MaskToImage",
          "SaveImage",
        ],
        ...(backgroundRemovalSegmentRequirements.menuChecks
          ? { menuChecks: [...backgroundRemovalSegmentRequirements.menuChecks] }
          : {}),
        ...(backgroundRemovalSegmentRequirements.modelFiles
          ? { modelFiles: [...backgroundRemovalSegmentRequirements.modelFiles] }
          : {}),
      },
      output: {
        node: "8",
        pictures: 1,
        format: "png",
        size: { width: 1024, height: 1024 },
        maxFileBytes,
      },
      uploads: [{ suffix: "-in", bytes: inputBytes, format: "png" }],
      graph: (runPrefix) =>
        buildBiRefNetOutlineGraph({
          runPrefix,
          inputFilename: `${runPrefix}-in.png`,
        }),
    });
  }

  if (job.kind === "find-head" || job.kind === "find-tail") {
    return defineImageHostJob({
      prefix: jobPrefix,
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
        size: { width: 1024, height: 1024 },
        maxFileBytes,
      },
      uploads: [{ suffix: "-in", bytes: inputBytes, format: "png" }],
      graph: (runPrefix) =>
        buildSamDetectGraph({
          prompt: job.prompt,
          runPrefix,
          inputFilename: `${runPrefix}-in.png`,
        }),
    });
  }

  if (job.kind === "find-parts") {
    const jointsPath = join(
      outputDir,
      job.requiredInputs[1] ?? job.inputRelPath,
    );
    const jointsRaw: unknown = JSON.parse(readFileSync(jointsPath, "utf8"));
    const jointsParsed = z
      .object({
        joints: z.record(z.string(), z.tuple([z.number(), z.number()])),
      })
      .parse(jointsRaw);
    const partNames = ["head", "body", "left-arm", "right-arm"];
    if (job.character.hasTail) partNames.push("tail");
    const points = Object.values(jointsParsed.joints).map(([x, y]) => ({
      x,
      y,
    }));
    const rawBuf = await sharp(inputBytes).ensureAlpha().raw().toBuffer();
    const meta = await sharp(inputBytes).metadata();
    return buildFindPartsJob({
      picture: {
        width: meta.width ?? 1024,
        height: meta.height ?? 1024,
        data: new Uint8Array(
          rawBuf.buffer,
          rawBuf.byteOffset,
          rawBuf.byteLength,
        ),
      },
      parts: partNames.map((name) => ({ name, points })),
    });
  }

  return defineImageHostJob({
    prefix: jobPrefix,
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
      size: { width: 1024, height: 1024 },
      maxFileBytes,
    },
    uploads: [{ suffix: "-in", bytes: inputBytes, format: "png" }],
    graph: (runPrefix) =>
      buildKontextEditGraph({
        prompt: job.prompt,
        seed: job.seed,
        width: 1024,
        height: 1024,
        runPrefix,
        inputFilename: `${runPrefix}-in.png`,
      }),
  });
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
    z.unknown(),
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

async function reconcilePendingJob(params: {
  job: StageAJobSpec | StageBJobSpec;
  pendingPrefix: string;
  destPath: string;
  comfyUrl: string;
  fetchFn: typeof fetch;
  timeoutMs: number;
}): Promise<
  | { status: "recovered-disk" }
  | { status: "recovered-host"; bytes: Buffer }
  | { status: "failed-host"; reason: string }
  | { status: "unclear" }
> {
  if (existsSync(params.destPath)) {
    try {
      const meta = await sharp(params.destPath).metadata();
      if (meta.width && meta.height) {
        return { status: "recovered-disk" };
      }
    } catch {
      // Partial or unreadable file on disk; fall through to /history check
    }
  }

  try {
    const res = await params.fetchFn(`${params.comfyUrl}/history`, {
      signal: AbortSignal.timeout(params.timeoutMs),
    });
    if (!res.ok) return { status: "unclear" };
    const raw: unknown = await res.json();
    const historyMap = z.record(z.string(), HistoryEntrySchema).safeParse(raw);
    if (!historyMap.success) return { status: "unclear" };

    for (const entry of Object.values(historyMap.data)) {
      const graph = entry.prompt[2];
      const hasPrefix = Object.values(graph).some(
        (node) =>
          node.class_type === "SaveImage" &&
          typeof node.inputs["filename_prefix"] === "string" &&
          node.inputs["filename_prefix"].startsWith(params.pendingPrefix),
      );
      if (!hasPrefix) continue;

      if (entry.status.status_str === "error") {
        return {
          status: "failed-host",
          reason: "Reconciled failed job from ComfyUI history",
        };
      }
      if (entry.status.completed && entry.status.status_str === "success") {
        for (const out of Object.values(entry.outputs)) {
          const img = out.images?.[0];
          if (!img) continue;
          const qs = new URLSearchParams({
            type: img.type ?? "output",
            subfolder: img.subfolder ?? "",
            filename: img.filename,
          });
          const viewRes = await params.fetchFn(
            `${params.comfyUrl}/view?${qs.toString()}`,
            { signal: AbortSignal.timeout(params.timeoutMs) },
          );
          if (!viewRes.ok) return { status: "unclear" };
          return {
            status: "recovered-host",
            bytes: Buffer.from(await viewRes.arrayBuffer()),
          };
        }
      }
      return { status: "unclear" };
    }
    return { status: "unclear" };
  } catch {
    return { status: "unclear" };
  }
}

export type RunJobsOptions = {
  outputDir: string;
  comfyUrl?: string;
  cardStopPath?: string;
  manifestPath?: string;
  maxMinutes?: number;
  queueTimeoutMs?: number;
  nowMs?: () => number;
  fetchFn?: typeof fetch;
  hostOptions?: ImageHostOptions;
};

/**
 * Run Stage A or Stage B jobs sequentially using `@slotbench/image-host`.
 * - Persists atomic `pending` before submission and reconciles unclear stops without re-submitting.
 * - Never regenerates a `completed` picture whose checksum differs.
 * - Calls `host.checkDependencies` before submission and stops on missing dependencies.
 * - Bounds `/queue` and rechecks `card-stop.txt` and remaining time immediately before dispatch.
 * - Records failed jobs with their reason and continues; stops after 3 consecutive failures or host unavailability.
 */
export async function runComfyJobs(
  jobs: readonly (StageAJobSpec | StageBJobSpec)[],
  options: RunJobsOptions,
): Promise<RunnerResult> {
  const comfyUrl = options.comfyUrl ?? DEFAULT_COMFY_URL;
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

  const manifest = loadManifest(manifestPath);
  const completed: string[] = [];
  const reconciled: string[] = [];
  const skippedExisting: string[] = [];
  const skippedFailed: string[] = [];
  const failed: Array<{ jobId: string; reason: string }> = [];
  const notPossible: Array<{ jobId: string; reason: string }> = [];
  const pieceStartMs = nowMs();
  let consecutiveFailures = 0;

  const makeStopResult = (
    idx: number,
    overrides: Partial<RunnerResult>,
  ): RunnerResult => ({
    completed,
    reconciled,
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

  for (let idx = 0; idx < jobs.length; idx++) {
    const job = jobs[idx];
    if (!job) continue;

    const destPath = join(options.outputDir, job.outputRelPath);
    const existing = manifest.entries[job.jobId];

    if (existing?.status === "completed") {
      if (!existsSync(destPath)) {
        return makeStopResult(idx, {
          stoppedByChecksumMismatch: {
            jobId: job.jobId,
            path: job.outputRelPath,
            expected: existing.sha256 ?? "",
            actual: null,
          },
        });
      }
      const actualHash = sha256File(destPath);
      if (existing.sha256 && actualHash !== existing.sha256) {
        return makeStopResult(idx, {
          stoppedByChecksumMismatch: {
            jobId: job.jobId,
            path: job.outputRelPath,
            expected: existing.sha256,
            actual: actualHash,
          },
        });
      }
      skippedExisting.push(job.jobId);
      continue;
    }

    if (existing?.status === "failed") {
      skippedFailed.push(job.jobId);
      continue;
    }

    if (existing?.status === "pending" && existing.pendingPrefix) {
      const rec = await reconcilePendingJob({
        job,
        pendingPrefix: existing.pendingPrefix,
        destPath,
        comfyUrl,
        fetchFn,
        timeoutMs: queueTimeoutMs,
      });
      if (rec.status === "recovered-disk") {
        manifest.entries[job.jobId] = {
          ...existing,
          status: "completed",
          sha256: sha256File(destPath),
          completedAt: new Date(nowMs()).toISOString(),
        };
        saveManifest(manifestPath, manifest);
        reconciled.push(job.jobId);
        consecutiveFailures = 0;
        continue;
      }
      if (rec.status === "recovered-host") {
        mkdirSync(dirname(destPath), { recursive: true });
        writeFileSync(destPath, rec.bytes);
        manifest.entries[job.jobId] = {
          ...existing,
          status: "completed",
          sha256: sha256File(destPath),
          completedAt: new Date(nowMs()).toISOString(),
        };
        saveManifest(manifestPath, manifest);
        reconciled.push(job.jobId);
        consecutiveFailures = 0;
        continue;
      }
      if (rec.status === "failed-host") {
        manifest.entries[job.jobId] = {
          ...existing,
          status: "failed",
          reason: rec.reason,
          completedAt: new Date(nowMs()).toISOString(),
        };
        saveManifest(manifestPath, manifest);
        failed.push({ jobId: job.jobId, reason: rec.reason });
        consecutiveFailures++;
        if (consecutiveFailures >= 3) {
          return makeStopResult(idx + 1, {
            stoppedByConsecutiveFailures: true,
          });
        }
        continue;
      }
      return makeStopResult(idx, { stoppedByUnclearPending: job.jobId });
    }

    const missingInput = job.requiredInputs.find(
      (rel) => !existsSync(join(options.outputDir, rel)),
    );
    if (missingInput) {
      const reason = `missing required input: ${missingInput}`;
      manifest.entries[job.jobId] = {
        jobId: job.jobId,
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
    const hostJob = await defineHostJobForSpec(
      job,
      options.outputDir,
      attemptPrefix,
    );

    const dep = await host.checkDependencies(
      hostJob.requirements,
      AbortSignal.timeout(queueTimeoutMs),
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

    if (existsSync(cardStopPath)) {
      return makeStopResult(idx, { stoppedByCardStop: true });
    }

    const preQueueElapsed = (nowMs() - pieceStartMs) / 1000;
    if (preQueueElapsed + job.expectedSeconds > maxSeconds) {
      return makeStopResult(idx, { stoppedByTimeBudget: true });
    }

    const remainingMs = Math.max(1, (maxSeconds - preQueueElapsed) * 1000);
    let queueEmpty: boolean;
    try {
      queueEmpty = await isComfyQueueEmpty(
        comfyUrl,
        fetchFn,
        Math.min(queueTimeoutMs, remainingMs),
      );
    } catch {
      const postErrElapsed = (nowMs() - pieceStartMs) / 1000;
      if (postErrElapsed + job.expectedSeconds > maxSeconds) {
        return makeStopResult(idx, { stoppedByTimeBudget: true });
      }
      return makeStopResult(idx, { stoppedByHostUnavailable: true });
    }

    // Recheck stop file and remaining budget immediately after /queue returns
    if (existsSync(cardStopPath)) {
      return makeStopResult(idx, { stoppedByCardStop: true });
    }
    const postQueueElapsed = (nowMs() - pieceStartMs) / 1000;
    if (postQueueElapsed + job.expectedSeconds > maxSeconds) {
      return makeStopResult(idx, { stoppedByTimeBudget: true });
    }
    if (!queueEmpty) {
      return makeStopResult(idx, { stoppedByBusyQueue: true });
    }

    const retryReason = job.stage === "A" ? job.retryReason : undefined;
    manifest.entries[job.jobId] = {
      jobId: job.jobId,
      status: "pending",
      outputPath: job.outputRelPath,
      pendingPrefix: attemptPrefix,
      seed: job.seed,
      durationSeconds: 0,
      ...(retryReason ? { retryReason } : {}),
      completedAt: new Date(nowMs()).toISOString(),
    };
    saveManifest(manifestPath, manifest);

    const jobStartMs = nowMs();
    try {
      const res = await host.run(hostJob, new AbortController().signal);
      const durationSeconds = Number(
        ((nowMs() - jobStartMs) / 1000).toFixed(2),
      );
      const pic = res.pictures[0];
      if (!pic) {
        throw new ImageHostError(
          "failed",
          `Job ${job.jobId} returned no pictures`,
        );
      }

      mkdirSync(dirname(destPath), { recursive: true });
      writeFileSync(destPath, pic.bytes);

      manifest.entries[job.jobId] = {
        jobId: job.jobId,
        status: "completed",
        outputPath: job.outputRelPath,
        sha256: sha256File(destPath),
        pendingPrefix: attemptPrefix,
        seed: job.seed,
        durationSeconds,
        ...(retryReason ? { retryReason } : {}),
        completedAt: new Date(nowMs()).toISOString(),
      };
      saveManifest(manifestPath, manifest);
      completed.push(job.jobId);
      consecutiveFailures = 0;
    } catch (err) {
      const durationSeconds = Number(
        ((nowMs() - jobStartMs) / 1000).toFixed(2),
      );
      if (err instanceof ImageHostError) {
        if (err.kind === "unavailable") {
          return makeStopResult(idx, { stoppedByHostUnavailable: true });
        }
        if (err.kind === "interrupted") {
          return makeStopResult(idx, { stoppedByUnclearPending: job.jobId });
        }
        const reason = err.message;
        manifest.entries[job.jobId] = {
          jobId: job.jobId,
          status: "failed",
          outputPath: job.outputRelPath,
          seed: job.seed,
          durationSeconds,
          reason,
          completedAt: new Date(nowMs()).toISOString(),
        };
        saveManifest(manifestPath, manifest);
        failed.push({ jobId: job.jobId, reason });
        consecutiveFailures++;
        if (consecutiveFailures >= 3) {
          return makeStopResult(idx + 1, {
            stoppedByConsecutiveFailures: true,
          });
        }
        continue;
      }
      throw err;
    }
  }

  return makeStopResult(jobs.length, {});
}

export function getDefaultStageAJobs(options?: {
  characterId?: string;
  retryIndex?: number;
  retryReason?: string;
}): StageAJobSpec[] {
  return buildStageAJobs(options);
}
