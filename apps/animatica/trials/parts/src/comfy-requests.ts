import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  backgroundRemovalSegmentRequirements,
  defineImageHostJob,
  ImageHostError,
  type ImageHostGraph,
  type ImageHostJob,
  type ImageHostPicture,
  type ImageHostResult,
} from "@slotbench/image-host";
import {
  buildFindPartsJob,
  type FindPartsInput,
  type MaskPicture,
} from "@slotbench/pictures";
import sharp from "sharp";
import { z } from "zod";
import {
  computeInputChecksums,
  sha256Buffer,
  type NativeSize,
  type RunnerManifestEntry,
} from "./card-turn.js";
import type { StageAJobSpec, StageBComfyJobSpec } from "./fixed-set.js";
import { buildFindPartsQueriesForKind, type Point2D } from "./kinds.js";
import { parseAndWriteComfyResult } from "./result-io.js";

export const DEFAULT_COMFY_URL = "http://127.0.0.1:8188";
export const DEFAULT_QUEUE_TIMEOUT_MS = 5000;

export type PreparedUpload = {
  filename: string;
  bytes: Uint8Array;
  format: "png" | "webp";
};

export type PreparedComfyJob = {
  backend: "comfy";
  nativeSize: NativeSize;
  inputChecksums: Record<string, string>;
  requestHash: string;
  uploads: PreparedUpload[];
  hostJob: ImageHostJob;
  findPartsInput?: FindPartsInput;
};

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
  const q = z
    .object({
      queue_running: z.array(z.unknown()),
      queue_pending: z.array(z.unknown()),
    })
    .parse(await res.json());
  return q.queue_running.length === 0 && q.queue_pending.length === 0;
}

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
      inputs: { filename_prefix: runPrefix, images: ["7", 0] },
    },
  };
}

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
      inputs: { images: ["7", 0], filename_prefix: params.runPrefix },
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
      inputs: { images: ["5", 0], filename_prefix: params.runPrefix },
    },
  };
}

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
      inputs: { images: ["7", 0], filename_prefix: params.runPrefix },
    },
  };
}

export async function getImageDimensions(bytes: Buffer): Promise<NativeSize> {
  const meta = await sharp(bytes).metadata();
  if (!meta.width || !meta.height) {
    throw new ImageHostError("failed", "Input picture has invalid dimensions");
  }
  return { width: meta.width, height: meta.height };
}

export async function extractForegroundMaskFromOutline(
  outlineBytes: Buffer,
): Promise<MaskPicture> {
  const { data, info } = await sharp(outlineBytes)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const n = info.width * info.height;
  let hasTransparency = false;
  for (let i = 0; i < n; i++) {
    if ((data[i * 4 + 3] ?? 255) < 255) {
      hasTransparency = true;
      break;
    }
  }
  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    mask[i] = hasTransparency ? (data[i * 4 + 3] ?? 0) : (data[i * 4] ?? 0);
  }
  return { width: info.width, height: info.height, data: mask };
}

const JointsInputFileSchema = z.object({
  joints: z.record(z.string(), z.tuple([z.number(), z.number()])),
});

export async function prepareComfyJob(params: {
  job: StageAJobSpec | StageBComfyJobSpec;
  outputDir: string;
  attemptPrefix: string;
  editOutputSize?: number;
}): Promise<PreparedComfyJob> {
  const { job, outputDir, attemptPrefix } = params;
  const maxFileBytes = 16 * 1024 * 1024;
  const inputChecksums = computeInputChecksums(outputDir, job.requiredInputs);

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
    return {
      backend: "comfy",
      nativeSize,
      inputChecksums,
      requestHash: sha256Buffer(
        JSON.stringify({
          backend: "comfy",
          stage: "A",
          kind: job.kind,
          prompt: job.prompt,
          seed: job.seed,
          nativeSize,
        }),
      ),
      uploads: [],
      hostJob,
    };
  }

  const inputBytes = readFileSync(join(outputDir, job.inputRelPath));
  const inputDims = await getImageDimensions(inputBytes);
  const uploadedInputFilename = `${attemptPrefix}-in.png`;
  const singleUpload: PreparedUpload[] = [
    {
      filename: uploadedInputFilename,
      bytes: new Uint8Array(inputBytes),
      format: "png",
    },
  ];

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
        size: inputDims,
        maxFileBytes,
      },
      graph: (runPrefix) =>
        buildBiRefNetOutlineGraph({
          runPrefix,
          inputFilename: uploadedInputFilename,
        }),
    });
    return {
      backend: "comfy",
      nativeSize: inputDims,
      inputChecksums,
      requestHash: sha256Buffer(
        JSON.stringify({
          backend: "comfy",
          kind: job.kind,
          nativeSize: inputDims,
        }),
      ),
      uploads: singleUpload,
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
          { folder: "checkpoints", file: "sam3.1_multiplex_fp16.safetensors" },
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
    return {
      backend: "comfy",
      nativeSize: inputDims,
      inputChecksums,
      requestHash: sha256Buffer(
        JSON.stringify({
          backend: "comfy",
          kind: job.kind,
          prompt: job.prompt,
          nativeSize: inputDims,
        }),
      ),
      uploads: singleUpload,
      hostJob,
    };
  }

  if (job.kind === "find-parts-names" || job.kind === "find-parts-points") {
    let jointsMap: Record<string, Point2D> | undefined;
    if (job.kind === "find-parts-points") {
      if (!job.jointsRelPath) {
        throw new Error(`Job ${job.jobId} missing jointsRelPath`);
      }
      jointsMap = JointsInputFileSchema.parse(
        JSON.parse(readFileSync(join(outputDir, job.jointsRelPath), "utf8")),
      ).joints;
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
    const foregroundMask = await extractForegroundMaskFromOutline(
      readFileSync(join(outputDir, job.outlineRelPath)),
    );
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
        return loadNode?.class_type === "LoadImage"
          ? {
              ...g,
              "1": {
                class_type: "LoadImage",
                inputs: { ...loadNode.inputs, image: findPartsFilename },
              },
            }
          : g;
      },
    });
    return {
      backend: "comfy",
      nativeSize: inputDims,
      inputChecksums,
      requestHash: sha256Buffer(
        JSON.stringify({
          backend: "comfy",
          kind: job.kind,
          queries,
          nativeSize: inputDims,
        }),
      ),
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
  return {
    backend: "comfy",
    nativeSize,
    inputChecksums,
    requestHash: sha256Buffer(
      JSON.stringify({
        backend: "comfy",
        kind: job.kind,
        prompt: job.prompt,
        seed: job.seed,
        nativeSize,
      }),
    ),
    uploads: singleUpload,
    hostJob,
  };
}

export async function uploadToComfy(params: {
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
  z.object({
    name: z.literal(params.upload.filename),
    subfolder: z.literal(""),
    type: z.literal("input"),
  }).parse(await res.json());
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
  status: z.object({ completed: z.boolean(), status_str: z.string() }),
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

export async function reconcilePendingComfyJob(params: {
  job: StageAJobSpec | StageBComfyJobSpec;
  existing: RunnerManifestEntry;
  prepared: PreparedComfyJob;
  outputDir: string;
  destPath: string;
  comfyUrl: string;
  fetchFn: typeof fetch;
  timeoutMs: number;
}): Promise<
  | { status: "recovered-host"; outputFiles?: Record<string, string> }
  | { status: "failed-host"; reason: string }
  | { status: "unclear" }
> {
  if (!params.existing.pendingPrefix) return { status: "unclear" };
  const expectedSize = params.existing.nativeSize ?? params.prepared.nativeSize;
  try {
    const res = await params.fetchFn(`${params.comfyUrl}/history`, {
      signal: AbortSignal.timeout(Math.max(1, params.timeoutMs)),
    });
    if (!res.ok) return { status: "unclear" };
    const historyMap = z
      .record(z.string(), HistoryEntrySchema)
      .safeParse(await res.json());
    if (!historyMap.success) return { status: "unclear" };

    for (const [promptId, entry] of Object.entries(historyMap.data)) {
      const matchedSaveNodeId = Object.entries(entry.prompt[2]).find(
        ([, node]) =>
          node.class_type === "SaveImage" &&
          typeof node.inputs["filename_prefix"] === "string" &&
          node.inputs["filename_prefix"].startsWith(
            params.existing.pendingPrefix!,
          ),
      )?.[0];
      if (!matchedSaveNodeId) continue;

      if (entry.status.status_str === "error") {
        return {
          status: "failed-host",
          reason: "Reconciled failed job from ComfyUI history",
        };
      }
      if (!entry.status.completed || entry.status.status_str !== "success") {
        return { status: "unclear" };
      }
      const images = entry.outputs[matchedSaveNodeId]?.images;
      const { minPictures, maxPictures } = params.prepared.hostJob.output;
      if (!images || images.length === 0) return { status: "unclear" };
      if (images.length < minPictures || images.length > maxPictures) {
        return {
          status: "failed-host",
          reason: `Reconciled picture count ${String(images.length)} outside expected ${String(minPictures)}..${String(maxPictures)}`,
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
            reason: `Reconciled dimensions ${String(decoded.info.width)}x${String(decoded.info.height)} != ${String(expectedSize.width)}x${String(expectedSize.height)}`,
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
  } catch {
    return { status: "unclear" };
  }
}
