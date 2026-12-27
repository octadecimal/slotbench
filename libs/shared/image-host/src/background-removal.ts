import sharp from "sharp";
import {
  IMAGE_HOST_LIMITS,
  ImageHostError,
  type ImageHost,
  type ImageHostGraph,
  type ImageHostGraphNode,
  type ImageHostJob,
  type ImageHostModelFile,
  type ImageHostRequirements,
  type ImageSize,
  type ReportImageHostProgress,
} from "./types.js";
import { defineImageHostJob } from "./validation.js";

export const BACKGROUND_REMOVAL_MODEL = "BiRefNet-general";

export const BACKGROUND_REMOVAL_FILES: readonly ImageHostModelFile[] =
  Object.freeze(
    [
      `${BACKGROUND_REMOVAL_MODEL}.safetensors`,
      "birefnet.py",
      "BiRefNet_config.py",
      "config.json",
    ].map((name) =>
      Object.freeze({
        folder: "rmbg",
        file: `BiRefNet/${name}`,
        node: "BiRefNetRMBG",
      }),
    ),
  );

export function backgroundRemovalNode(imageNodeId: string): ImageHostGraphNode {
  return {
    class_type: "BiRefNetRMBG",
    inputs: {
      image: [imageNodeId, 0],
      model: BACKGROUND_REMOVAL_MODEL,
      mask_blur: 0,
      mask_offset: 0,
      invert_output: false,
      refine_foreground: false,
      background: "Alpha",
    },
  };
}

export const backgroundRemovalSegmentRequirements: ImageHostRequirements =
  Object.freeze({
    nodes: Object.freeze(["BiRefNetRMBG"]),
    menuChecks: Object.freeze([
      Object.freeze({
        node: "BiRefNetRMBG",
        input: "model",
        value: BACKGROUND_REMOVAL_MODEL,
        kind: "option" as const,
      }),
    ]),
    modelFiles: BACKGROUND_REMOVAL_FILES,
  });

export const backgroundRemovalRequirements: ImageHostRequirements =
  Object.freeze({
    nodes: Object.freeze([
      "LoadImage",
      "BiRefNetRMBG",
      "MaskToImage",
      "SaveImage",
    ]),
    menuChecks: backgroundRemovalSegmentRequirements.menuChecks ?? [],
    modelFiles: BACKGROUND_REMOVAL_FILES,
  });

export function buildBackgroundRemovalGraph(runPrefix: string): ImageHostGraph {
  return {
    "1": {
      class_type: "LoadImage",
      inputs: { image: `${runPrefix}.png` },
    },
    "2": backgroundRemovalNode("1"),
    "7": {
      class_type: "MaskToImage",
      inputs: { mask: ["2", 1] },
    },
    "8": {
      class_type: "SaveImage",
      inputs: { images: ["7", 0], filename_prefix: runPrefix },
    },
  };
}

export interface BackgroundRemovalJobInput {
  readonly png: Uint8Array;
  readonly size: ImageSize;
  readonly prefix: string;
  readonly maxFileBytes?: number;
  readonly timeoutMs?: number;
}

export function defineBackgroundRemovalJob(
  input: BackgroundRemovalJobInput,
): ImageHostJob {
  return defineImageHostJob({
    prefix: input.prefix,
    requirements: backgroundRemovalRequirements,
    output: {
      node: "8",
      pictures: 1,
      format: "png",
      size: input.size,
      maxFileBytes: input.maxFileBytes ?? 8 * 1024 * 1024,
    },
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    uploads: [{ bytes: input.png, format: "png" }],
    graph: buildBackgroundRemovalGraph,
  });
}

export interface RemoveBackgroundInput {
  readonly rgba: Uint8Array;
  readonly size: ImageSize;
  readonly prefix: string;
  readonly maxFileBytes?: number;
  readonly timeoutMs?: number;
}

export interface BackgroundRemovalResult {
  readonly rgba: Uint8Array;
  readonly alpha: Uint8Array;
  readonly maskPng: Uint8Array;
  readonly size: ImageSize;
}

export async function removeBackground(
  host: ImageHost,
  input: RemoveBackgroundInput,
  signal: AbortSignal,
  report?: ReportImageHostProgress,
): Promise<BackgroundRemovalResult> {
  signal.throwIfAborted();
  const { width, height } = input.size;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > IMAGE_HOST_LIMITS.maxDimension ||
    height > IMAGE_HOST_LIMITS.maxDimension ||
    width * height > IMAGE_HOST_LIMITS.maxPixelsPerPicture ||
    input.rgba.byteLength !== width * height * 4
  ) {
    throw new ImageHostError("failed", "Invalid background removal input");
  }
  // A menu option alone can trigger an unwanted model download on the host.
  const deps = await host.checkDependencies(
    backgroundRemovalRequirements,
    signal,
  );
  if (deps.status === "missing_dependency") {
    throw new ImageHostError(
      "missing_dependency",
      deps.missingFiles.length > 0
        ? `Missing model files: ${deps.missingFiles.join(", ")}`
        : "Background removal dependencies unavailable",
    );
  }
  if (deps.status !== "ready") {
    throw new ImageHostError("unavailable", "Image host unavailable");
  }
  const png = await sharp(input.rgba, {
    raw: { width, height, channels: 4 },
  })
    .png()
    .toBuffer();
  const job = defineBackgroundRemovalJob({
    png,
    size: input.size,
    prefix: input.prefix,
    ...(input.maxFileBytes !== undefined
      ? { maxFileBytes: input.maxFileBytes }
      : {}),
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
  });
  const result = await host.run(job, signal, report);
  const picture = result.pictures[0]!;
  const pixelCount = width * height;
  const alpha = new Uint8Array(pixelCount);
  const rgba = new Uint8Array(input.rgba);
  for (let i = 0; i < pixelCount; i++) {
    const coverage = picture.rgba[i * 4]!;
    alpha[i] = coverage;
    rgba[i * 4 + 3] = coverage;
  }
  return {
    rgba,
    alpha,
    maskPng: picture.bytes,
    size: input.size,
  };
}
