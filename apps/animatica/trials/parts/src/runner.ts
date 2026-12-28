import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  createImageHost,
  defineImageHostJob,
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

export type CopiedPictureRecord = {
  characterId: string;
  sourcePath: string;
  destPath: string;
  sha256: string;
};

export type RunnerManifestEntry = {
  jobId: string;
  status: "completed" | "not-possible";
  outputPath: string;
  sha256?: string | undefined;
  seed: number;
  durationSeconds: number;
  reason?: string | undefined;
  completedAt: string;
};

export type RunnerManifest = {
  entries: Record<string, RunnerManifestEntry>;
};

export type RunnerResult = {
  completed: string[];
  skippedExisting: string[];
  notPossible: Array<{ jobId: string; reason: string }>;
  remainingJobIds: string[];
  stoppedByCardStop: boolean;
  stoppedByBusyQueue: boolean;
  stoppedByTimeBudget: boolean;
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
      status: z.enum(["completed", "not-possible"]).default("completed"),
      outputPath: z.string(),
      sha256: z.string().optional(),
      seed: z.number(),
      durationSeconds: z.number().default(0),
      reason: z.string().optional(),
      completedAt: z.string(),
    }),
  ),
});

export function loadManifest(manifestPath: string): RunnerManifest {
  if (!existsSync(manifestPath)) return { entries: {} };
  const parsed: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
  return ManifestSchema.parse(parsed);
}

export function saveManifest(
  manifestPath: string,
  manifest: RunnerManifest,
): void {
  mkdirSync(dirname(manifestPath), { recursive: true });
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
}

const QueueSchema = z.object({
  queue_running: z.array(z.unknown()),
  queue_pending: z.array(z.unknown()),
});

export async function isComfyQueueEmpty(
  comfyUrl = DEFAULT_COMFY_URL,
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  const res = await fetchFn(`${comfyUrl}/queue`);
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

const SAFE_JOB_PREFIX = "animatica-parts";

async function defineHostJobForSpec(
  job: StageAJobSpec | StageBJobSpec,
  outputDir: string,
): Promise<ImageHostJob> {
  const maxFileBytes = 16 * 1024 * 1024;
  if (job.stage === "A") {
    return defineImageHostJob({
      prefix: SAFE_JOB_PREFIX,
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
      prefix: SAFE_JOB_PREFIX,
      requirements: {
        nodes: ["LoadImage", "BiRefNetRMBG", "MaskToImage", "SaveImage"],
        modelFiles: [
          {
            folder: "RMBG",
            file: "BiRefNet/BiRefNet-general.safetensors",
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
        buildBiRefNetOutlineGraph({
          runPrefix,
          inputFilename: `${runPrefix}-in.png`,
        }),
    });
  }

  if (job.kind === "find-head" || job.kind === "find-tail") {
    return defineImageHostJob({
      prefix: SAFE_JOB_PREFIX,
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

  // Kontext edit jobs: cutting-pose, nohead, headonly, changed-color, changed-pose
  return defineImageHostJob({
    prefix: SAFE_JOB_PREFIX,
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

export type RunJobsOptions = {
  outputDir: string;
  comfyUrl?: string;
  cardStopPath?: string;
  manifestPath?: string;
  maxMinutes?: number;
  nowMs?: () => number;
  hostOptions?: ImageHostOptions;
};

/**
 * Run Stage A or Stage B jobs sequentially using `@slotbench/image-host`.
 * Checks `card-stop.txt`, empty ComfyUI `/queue`, 15-minute piece budget, and
 * required inputs before each job. Records card duration in `manifest.json`.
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
  const nowMs = options.nowMs ?? (() => Date.now());
  const fetchFn = fetch;

  const host = createImageHost(comfyUrl, options.hostOptions);

  const manifest = loadManifest(manifestPath);
  const completed: string[] = [];
  const skippedExisting: string[] = [];
  const notPossible: Array<{ jobId: string; reason: string }> = [];
  const pieceStartMs = nowMs();

  for (let idx = 0; idx < jobs.length; idx++) {
    const job = jobs[idx];
    if (!job) continue;

    const destPath = join(options.outputDir, job.outputRelPath);
    const existing = manifest.entries[job.jobId];
    if (
      existing?.status === "completed" &&
      existing.sha256 &&
      existsSync(destPath) &&
      sha256File(destPath) === existing.sha256
    ) {
      skippedExisting.push(job.jobId);
      continue;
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

    if (existsSync(cardStopPath)) {
      return {
        completed,
        skippedExisting,
        notPossible,
        remainingJobIds: jobs.slice(idx).map((j) => j.jobId),
        stoppedByCardStop: true,
        stoppedByBusyQueue: false,
        stoppedByTimeBudget: false,
        elapsedSeconds: (nowMs() - pieceStartMs) / 1000,
      };
    }

    const elapsedSeconds = (nowMs() - pieceStartMs) / 1000;
    if (elapsedSeconds + job.expectedSeconds > maxSeconds) {
      return {
        completed,
        skippedExisting,
        notPossible,
        remainingJobIds: jobs.slice(idx).map((j) => j.jobId),
        stoppedByCardStop: false,
        stoppedByBusyQueue: false,
        stoppedByTimeBudget: true,
        elapsedSeconds,
      };
    }

    const empty = await isComfyQueueEmpty(comfyUrl, fetchFn);
    if (!empty) {
      return {
        completed,
        skippedExisting,
        notPossible,
        remainingJobIds: jobs.slice(idx).map((j) => j.jobId),
        stoppedByCardStop: false,
        stoppedByBusyQueue: true,
        stoppedByTimeBudget: false,
        elapsedSeconds: (nowMs() - pieceStartMs) / 1000,
      };
    }

    const hostJob = await defineHostJobForSpec(job, options.outputDir);
    const jobStartMs = nowMs();
    const res = await host.run(hostJob, new AbortController().signal);
    const durationSeconds = Number(((nowMs() - jobStartMs) / 1000).toFixed(2));

    const pic = res.pictures[0];
    if (!pic) {
      throw new Error(`Job ${job.jobId} returned no pictures`);
    }

    mkdirSync(dirname(destPath), { recursive: true });
    writeFileSync(destPath, pic.bytes);

    manifest.entries[job.jobId] = {
      jobId: job.jobId,
      status: "completed",
      outputPath: job.outputRelPath,
      sha256: sha256File(destPath),
      seed: job.seed,
      durationSeconds,
      completedAt: new Date(nowMs()).toISOString(),
    };
    saveManifest(manifestPath, manifest);
    completed.push(job.jobId);
  }

  return {
    completed,
    skippedExisting,
    notPossible,
    remainingJobIds: [],
    stoppedByCardStop: false,
    stoppedByBusyQueue: false,
    stoppedByTimeBudget: false,
    elapsedSeconds: (nowMs() - pieceStartMs) / 1000,
  };
}

export function getDefaultStageAJobs(options?: {
  characterId?: string;
  retryIndex?: number;
}): StageAJobSpec[] {
  return buildStageAJobs(options);
}
