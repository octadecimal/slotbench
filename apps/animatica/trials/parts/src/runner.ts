import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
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

export type CopiedPictureRecord = {
  characterId: string;
  sourcePath: string;
  destPath: string;
  sha256: string;
};

export type RunnerManifestEntry = {
  jobId: string;
  outputPath: string;
  sha256: string;
  seed: number;
  completedAt: string;
};

export type RunnerManifest = {
  entries: Record<string, RunnerManifestEntry>;
};

export type RunnerResult = {
  completed: string[];
  skippedExisting: string[];
  stoppedByCardStop: boolean;
  stoppedByBusyQueue: boolean;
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
      outputPath: z.string(),
      sha256: z.string(),
      seed: z.number(),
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
 * Build a ComfyUI prompt graph for a Stage A text-to-image job (`flux1-dev-fp8.safetensors`).
 */
export function buildStageAComfyGraph(
  job: StageAJobSpec,
): Record<string, unknown> {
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
      class_type: "CLIPTextEncode",
      inputs: { text: "", clip: ["1", 1] },
    },
    "4": {
      class_type: "EmptySD3LatentImage",
      inputs: { width: job.width, height: job.height, batch_size: 1 },
    },
    "5": {
      class_type: "KSampler",
      inputs: {
        seed: job.seed,
        steps: 24,
        cfg: 1.0,
        sampler_name: "euler",
        scheduler: "simple",
        denoise: 1.0,
        model: ["1", 0],
        positive: ["2", 0],
        negative: ["3", 0],
        latent_image: ["4", 0],
      },
    },
    "6": {
      class_type: "VAEDecode",
      inputs: { samples: ["5", 0], vae: ["1", 2] },
    },
    "7": {
      class_type: "SaveImage",
      inputs: {
        filename_prefix: `animatica-parts-${job.character.id}`,
        images: ["6", 0],
      },
    },
  };
}

/**
 * Build a ComfyUI prompt graph for a Stage B Kontext edit job (`flux1-dev-kontext_fp8_scaled.safetensors`).
 */
export function buildStageBComfyGraph(
  job: StageBJobSpec,
  uploadedInputName: string,
): Record<string, unknown> {
  return {
    "1": {
      class_type: "CheckpointLoaderSimple",
      inputs: { ckpt_name: "flux1-dev-fp8.safetensors" },
    },
    "2": {
      class_type: "UNETLoader",
      inputs: {
        unet_name: "flux1-dev-kontext_fp8_scaled.safetensors",
        weight_dtype: "fp8_e4m3fn",
      },
    },
    "3": {
      class_type: "LoadImage",
      inputs: { image: uploadedInputName },
    },
    "4": {
      class_type: "CLIPTextEncode",
      inputs: { text: job.prompt, clip: ["1", 1] },
    },
    "5": {
      class_type: "KSampler",
      inputs: {
        seed: job.seed,
        steps: 24,
        cfg: 1.0,
        sampler_name: "euler",
        scheduler: "simple",
        denoise: 1.0,
        model: ["2", 0],
        positive: ["4", 0],
        negative: ["4", 0],
        latent_image: ["3", 0],
      },
    },
    "6": {
      class_type: "VAEDecode",
      inputs: { samples: ["5", 0], vae: ["1", 2] },
    },
    "7": {
      class_type: "SaveImage",
      inputs: {
        filename_prefix: `animatica-parts-${job.jobId}`,
        images: ["6", 0],
      },
    },
  };
}

const PromptSubmitSchema = z.object({ prompt_id: z.string() });
const UploadResponseSchema = z.object({ name: z.string() });
const HistoryImageSchema = z.object({
  filename: z.string(),
  subfolder: z.string().optional(),
  type: z.string().optional(),
});

const HistoryRecordSchema = z.object({
  outputs: z
    .record(
      z.string(),
      z.object({
        images: z.array(HistoryImageSchema).optional(),
      }),
    )
    .optional(),
});

const HistoryResponseSchema = z.record(z.string(), HistoryRecordSchema);

async function submitAndDownloadComfyJob(params: {
  comfyUrl: string;
  graph: Record<string, unknown>;
  destPath: string;
  fetchFn: typeof fetch;
  pollIntervalMs: number;
}): Promise<void> {
  const submitRes = await params.fetchFn(`${params.comfyUrl}/prompt`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: params.graph }),
  });
  if (!submitRes.ok) {
    throw new Error(
      `ComfyUI /prompt failed: ${submitRes.status} ${submitRes.statusText}`,
    );
  }
  const { prompt_id: promptId } = PromptSubmitSchema.parse(
    await submitRes.json(),
  );

  for (;;) {
    const histRes = await params.fetchFn(
      `${params.comfyUrl}/history/${encodeURIComponent(promptId)}`,
    );
    if (!histRes.ok) {
      throw new Error(`ComfyUI /history failed: ${histRes.status}`);
    }
    const histJson: unknown = await histRes.json();
    const histParsed = HistoryResponseSchema.safeParse(histJson);
    const record = histParsed.success ? histParsed.data[promptId] : undefined;
    if (record?.outputs) {
      for (const nodeOut of Object.values(record.outputs)) {
        const first = nodeOut.images?.[0];
        if (first) {
          const qs = new URLSearchParams({
            filename: first.filename,
            subfolder: first.subfolder ?? "",
            type: first.type ?? "output",
          });
          const viewRes = await params.fetchFn(
            `${params.comfyUrl}/view?${qs.toString()}`,
          );
          if (!viewRes.ok) {
            throw new Error(`ComfyUI /view failed: ${viewRes.status}`);
          }
          const buf = Buffer.from(await viewRes.arrayBuffer());
          mkdirSync(dirname(params.destPath), { recursive: true });
          writeFileSync(params.destPath, buf);
          return;
        }
      }
    }
    await new Promise((r) => setTimeout(r, params.pollIntervalMs));
  }
}

async function uploadImageToComfy(
  comfyUrl: string,
  imagePath: string,
  fetchFn: typeof fetch,
): Promise<string> {
  const form = new FormData();
  const blob = new Blob([readFileSync(imagePath)], { type: "image/png" });
  form.append("image", blob, "input.png");
  const res = await fetchFn(`${comfyUrl}/upload/image`, {
    method: "POST",
    body: form,
  });
  if (!res.ok) {
    throw new Error(`ComfyUI /upload/image failed: ${res.status}`);
  }
  const parsed = UploadResponseSchema.parse(await res.json());
  return parsed.name;
}

export type RunJobsOptions = {
  outputDir: string;
  comfyUrl?: string;
  cardStopPath?: string;
  manifestPath?: string;
  fetchFn?: typeof fetch;
  pollIntervalMs?: number;
};

/**
 * Run Stage A or Stage B jobs sequentially against ComfyUI, checking `card-stop.txt`
 * and `/queue` emptiness before each job, and skipping jobs already recorded with a
 * matching file and SHA-256 in `manifest.json`.
 */
export async function runComfyJobs(
  jobs: readonly (StageAJobSpec | StageBJobSpec)[],
  options: RunJobsOptions,
): Promise<RunnerResult> {
  const comfyUrl = options.comfyUrl ?? DEFAULT_COMFY_URL;
  const cardStopPath = options.cardStopPath ?? DEFAULT_CARD_STOP_PATH;
  const manifestPath =
    options.manifestPath ?? join(options.outputDir, "manifest.json");
  const fetchFn = options.fetchFn ?? fetch;
  const pollIntervalMs = options.pollIntervalMs ?? 500;

  const manifest = loadManifest(manifestPath);
  const completed: string[] = [];
  const skippedExisting: string[] = [];

  for (const job of jobs) {
    const destPath = join(options.outputDir, job.outputRelPath);
    const existing = manifest.entries[job.jobId];
    if (
      existing &&
      existsSync(destPath) &&
      sha256File(destPath) === existing.sha256
    ) {
      skippedExisting.push(job.jobId);
      continue;
    }

    if (existsSync(cardStopPath)) {
      return {
        completed,
        skippedExisting,
        stoppedByCardStop: true,
        stoppedByBusyQueue: false,
      };
    }

    const empty = await isComfyQueueEmpty(comfyUrl, fetchFn);
    if (!empty) {
      return {
        completed,
        skippedExisting,
        stoppedByCardStop: false,
        stoppedByBusyQueue: true,
      };
    }

    let graph: Record<string, unknown>;
    if (job.stage === "A") {
      graph = buildStageAComfyGraph(job);
    } else {
      const inputPath = join(options.outputDir, job.inputRelPath);
      const uploadedName = await uploadImageToComfy(
        comfyUrl,
        inputPath,
        fetchFn,
      );
      graph = buildStageBComfyGraph(job, uploadedName);
    }

    await submitAndDownloadComfyJob({
      comfyUrl,
      graph,
      destPath,
      fetchFn,
      pollIntervalMs,
    });

    manifest.entries[job.jobId] = {
      jobId: job.jobId,
      outputPath: job.outputRelPath,
      sha256: sha256File(destPath),
      seed: job.seed,
      completedAt: new Date().toISOString(),
    };
    saveManifest(manifestPath, manifest);
    completed.push(job.jobId);
  }

  return {
    completed,
    skippedExisting,
    stoppedByCardStop: false,
    stoppedByBusyQueue: false,
  };
}

export function getDefaultStageAJobs(retryIndex = 0): StageAJobSpec[] {
  return buildStageAJobs(retryIndex);
}
