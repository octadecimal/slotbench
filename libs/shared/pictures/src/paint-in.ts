import {
  defineImageHostJob,
  ImageHostError,
  type ImageHost,
  type ImageHostGraph,
  type ImageHostJob,
  type ImageHostRequirements,
  type ImageHostResult,
  type ImageSize,
  type ReportImageHostProgress,
} from "@slotbench/image-host";
import {
  assertGeneratedSize,
  assertMaskPicture,
  assertPrefixWithSuffixes,
  assertRgbaPicture,
  assertValidSeed,
  assertValidSize,
  DEFAULT_MAX_FILE_BYTES,
  encodeMaskPng,
  encodeModelPngOnBackdrop,
  ensureHostDependencies,
  type JobMetadata,
  type MaskPicture,
  type PixelPicture,
} from "./types.js";

export const PAINT_IN_JOB: JobMetadata<"paint-in"> = Object.freeze({
  id: "paint-in",
  version: 1,
});

export const PAINT_IN_MODEL = "flux1-dev-fp8.safetensors";

export const paintInRequirements: ImageHostRequirements = Object.freeze({
  nodes: Object.freeze([
    "LoadImage",
    "CheckpointLoaderSimple",
    "CLIPTextEncode",
    "FluxGuidance",
    "VAEEncode",
    "ImageToMask",
    "SetLatentNoiseMask",
    "KSampler",
    "VAEDecode",
    "SaveImage",
  ]),
  menuChecks: Object.freeze([
    Object.freeze({
      node: "CheckpointLoaderSimple",
      input: "ckpt_name",
      value: PAINT_IN_MODEL,
      kind: "file" as const,
    }),
  ]),
  modelFiles: Object.freeze([
    Object.freeze({
      folder: "checkpoints",
      file: PAINT_IN_MODEL,
      node: "CheckpointLoaderSimple",
    }),
  ]),
});

export interface PaintInInput {
  readonly picture: PixelPicture;
  readonly mask: MaskPicture;
  readonly prompt: string;
  readonly seed?: number;
  readonly denoise?: number;
  readonly guidance?: number;
  readonly prefix?: string;
  readonly maxFileBytes?: number;
  readonly timeoutMs?: number;
}

export interface PaintInResult {
  readonly job: JobMetadata<"paint-in">;
  readonly promptId: string;
  readonly clientId: string;
  readonly rgba: Uint8Array;
  readonly size: ImageSize;
  readonly maskedPixels: number;
}

/**
 * Compose the model's painted output onto `sourceRgba` using `mask`.
 * Every byte outside `mask[i] === 0` is strictly identical to `sourceRgba`,
 * including under soft alpha edges and in fully transparent pixels.
 */
export function composePaintIn(
  sourceRgba: Uint8Array,
  mask: Uint8Array,
  modelOutputRgba: Uint8Array,
  size: ImageSize,
): { readonly rgba: Uint8Array; readonly maskedPixels: number } {
  assertValidSize(size);
  const pixelCount = size.width * size.height;
  if (
    sourceRgba.byteLength !== pixelCount * 4 ||
    modelOutputRgba.byteLength !== pixelCount * 4 ||
    mask.byteLength !== pixelCount
  ) {
    throw new ImageHostError(
      "failed",
      "Paint-in composition buffers do not match picture dimensions",
    );
  }

  const out = new Uint8Array(pixelCount * 4);
  let maskedPixels = 0;

  for (let i = 0; i < pixelCount; i++) {
    const offset = i * 4;
    const m = mask[i]!;
    if (m === 0) {
      out[offset] = sourceRgba[offset]!;
      out[offset + 1] = sourceRgba[offset + 1]!;
      out[offset + 2] = sourceRgba[offset + 2]!;
      out[offset + 3] = sourceRgba[offset + 3]!;
      continue;
    }

    maskedPixels++;
    const srcAlpha = sourceRgba[offset + 3]!;
    const mNorm = m / 255;
    const invM = 1 - mNorm;
    const outAlpha = srcAlpha * invM + 255 * mNorm;
    if (outAlpha <= 0) {
      out[offset] = 0;
      out[offset + 1] = 0;
      out[offset + 2] = 0;
      out[offset + 3] = 0;
    } else {
      const srcWeight = srcAlpha * invM;
      const dstWeight = 255 * mNorm;
      out[offset] = Math.round(
        (sourceRgba[offset]! * srcWeight +
          modelOutputRgba[offset]! * dstWeight) /
          outAlpha,
      );
      out[offset + 1] = Math.round(
        (sourceRgba[offset + 1]! * srcWeight +
          modelOutputRgba[offset + 1]! * dstWeight) /
          outAlpha,
      );
      out[offset + 2] = Math.round(
        (sourceRgba[offset + 2]! * srcWeight +
          modelOutputRgba[offset + 2]! * dstWeight) /
          outAlpha,
      );
      out[offset + 3] = Math.round(outAlpha);
    }
  }

  return { rgba: out, maskedPixels };
}

export async function buildPaintInJob(
  input: PaintInInput,
): Promise<ImageHostJob> {
  assertRgbaPicture(input.picture, "paint-in picture");
  assertMaskPicture(input.mask, "paint-in mask");
  if (
    input.mask.width !== input.picture.width ||
    input.mask.height !== input.picture.height
  ) {
    throw new ImageHostError(
      "failed",
      `Mask dimensions (${String(input.mask.width)}x${String(input.mask.height)}) do not match picture dimensions (${String(input.picture.width)}x${String(input.picture.height)})`,
    );
  }
  const size = { width: input.picture.width, height: input.picture.height };
  assertGeneratedSize(size);
  if (!input.mask.data.some((value) => value > 0)) {
    throw new ImageHostError("failed", "Paint-in mask must not be empty");
  }
  const prompt = input.prompt.trim();
  if (!prompt) {
    throw new ImageHostError("failed", "Paint-in requires a non-empty prompt");
  }
  const seed = input.seed ?? 441301;
  assertValidSeed(seed, "paint-in seed");
  const prefix = input.prefix ?? "animatica_paint";
  assertPrefixWithSuffixes(prefix, ["_mask"]);
  const denoise = input.denoise ?? 0.55;
  if (!Number.isFinite(denoise) || denoise <= 0 || denoise > 1) {
    throw new ImageHostError("failed", "Invalid paint-in denoise");
  }
  const guidance = input.guidance ?? 3.5;
  if (!Number.isFinite(guidance) || guidance <= 0 || guidance > 100) {
    throw new ImageHostError(
      "failed",
      "Paint-in guidance must be greater than 0 and at most 100",
    );
  }
  const maxFileBytes = input.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const [sourcePng, maskPng] = await Promise.all([
    encodeModelPngOnBackdrop(input.picture),
    encodeMaskPng(input.mask),
  ]);

  return defineImageHostJob({
    prefix,
    requirements: paintInRequirements,
    output: {
      node: "8",
      pictures: 1,
      format: "png",
      size,
      maxFileBytes,
    },
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    samplerNode: "6",
    uploads: [
      { bytes: sourcePng, format: "png" },
      { suffix: "_mask", bytes: maskPng, format: "png" },
    ],
    graph: (runPrefix: string): ImageHostGraph => ({
      "1": {
        class_type: "CheckpointLoaderSimple",
        inputs: { ckpt_name: PAINT_IN_MODEL },
      },
      "2": {
        class_type: "CLIPTextEncode",
        inputs: { clip: ["1", 1], text: prompt },
      },
      "3": {
        class_type: "FluxGuidance",
        inputs: { conditioning: ["2", 0], guidance },
      },
      "4": {
        class_type: "CLIPTextEncode",
        inputs: { clip: ["1", 1], text: "" },
      },
      "5": {
        class_type: "VAEEncode",
        inputs: { pixels: ["9", 0], vae: ["1", 2] },
      },
      "6": {
        class_type: "KSampler",
        inputs: {
          model: ["1", 0],
          positive: ["3", 0],
          negative: ["4", 0],
          latent_image: ["12", 0],
          seed,
          steps: 20,
          cfg: 1,
          sampler_name: "euler",
          scheduler: "simple",
          denoise,
        },
      },
      "7": {
        class_type: "VAEDecode",
        inputs: { samples: ["6", 0], vae: ["1", 2] },
      },
      "8": {
        class_type: "SaveImage",
        inputs: { images: ["7", 0], filename_prefix: runPrefix },
      },
      "9": {
        class_type: "LoadImage",
        inputs: { image: `${runPrefix}.png` },
      },
      "10": {
        class_type: "LoadImage",
        inputs: { image: `${runPrefix}_mask.png` },
      },
      "11": {
        class_type: "ImageToMask",
        inputs: { image: ["10", 0], channel: "red" },
      },
      "12": {
        class_type: "SetLatentNoiseMask",
        inputs: { samples: ["5", 0], mask: ["11", 0] },
      },
    }),
  });
}

export function parsePaintInResult(
  result: ImageHostResult,
  input: Pick<PaintInInput, "picture" | "mask">,
): PaintInResult {
  const size = { width: input.picture.width, height: input.picture.height };
  const picture = result.pictures[0];
  if (result.pictures.length !== 1 || !picture) {
    throw new ImageHostError(
      "failed",
      `Expected 1 paint-in picture, received ${String(result.pictures.length)}`,
    );
  }
  const composed = composePaintIn(
    input.picture.data,
    input.mask.data,
    picture.rgba,
    size,
  );
  return {
    job: PAINT_IN_JOB,
    promptId: result.promptId,
    clientId: result.clientId,
    rgba: composed.rgba,
    size,
    maskedPixels: composed.maskedPixels,
  };
}

export async function paintIn(
  host: ImageHost,
  input: PaintInInput,
  signal: AbortSignal,
  report?: ReportImageHostProgress,
): Promise<PaintInResult> {
  signal.throwIfAborted();
  const job = await buildPaintInJob(input);
  await ensureHostDependencies(host, paintInRequirements, signal);
  const result = await host.run(job, signal, report);
  return parsePaintInResult(result, input);
}
