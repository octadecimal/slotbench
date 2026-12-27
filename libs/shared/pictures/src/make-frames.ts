import {
  defineImageHostJob,
  ImageHostError,
  removeBackground,
  type ImageHost,
  type ImageHostGraph,
  type ImageHostJob,
  type ImageHostRequirements,
  type ImageHostResult,
  type ImageSize,
  type ReportImageHostProgress,
} from "@slotbench/image-host";
import {
  assertRgbaPicture,
  assertValidSize,
  DEFAULT_MAX_FILE_BYTES,
  ensureHostDependencies,
  type JobMetadata,
  type PixelPicture,
  type Region,
} from "./types.js";

export const MAKE_FRAMES_JOB: JobMetadata<"make-frames"> = Object.freeze({
  id: "make-frames",
  version: 1,
});

export const MAX_SHEET_FRAMES = 1_024;
export const MAX_FPS = 120;
export const SHEET_EDGE_PADDING = 2;

export const MAKE_FRAMES_BURST_MODELS = Object.freeze({
  unet: "wan2.1_t2v_1.3B_fp16.safetensors",
  clip: "umt5_xxl_fp8_e4m3fn_scaled.safetensors",
  vae: "wan_2.1_vae.safetensors",
});

export const MAKE_FRAMES_TURN_MODEL = "flux1-dev-fp8.safetensors";

export const makeFramesBurstRequirements: ImageHostRequirements = Object.freeze(
  {
    nodes: Object.freeze([
      "UNETLoader",
      "CLIPLoader",
      "VAELoader",
      "CLIPTextEncode",
      "EmptyHunyuanLatentVideo",
      "ModelSamplingSD3",
      "KSampler",
      "VAEDecode",
      "SaveImage",
    ]),
    menuChecks: Object.freeze([
      Object.freeze({
        node: "UNETLoader",
        input: "unet_name",
        value: MAKE_FRAMES_BURST_MODELS.unet,
        kind: "file" as const,
      }),
      Object.freeze({
        node: "CLIPLoader",
        input: "clip_name",
        value: MAKE_FRAMES_BURST_MODELS.clip,
        kind: "file" as const,
      }),
      Object.freeze({
        node: "VAELoader",
        input: "vae_name",
        value: MAKE_FRAMES_BURST_MODELS.vae,
        kind: "file" as const,
      }),
    ]),
    modelFiles: Object.freeze([
      Object.freeze({
        folder: "diffusion_models",
        file: MAKE_FRAMES_BURST_MODELS.unet,
        node: "UNETLoader",
      }),
      Object.freeze({
        folder: "text_encoders",
        file: MAKE_FRAMES_BURST_MODELS.clip,
        node: "CLIPLoader",
      }),
      Object.freeze({
        folder: "vae",
        file: MAKE_FRAMES_BURST_MODELS.vae,
        node: "VAELoader",
      }),
    ]),
  },
);

export const makeFramesTurnRequirements: ImageHostRequirements = Object.freeze({
  nodes: Object.freeze([
    "CheckpointLoaderSimple",
    "CLIPTextEncode",
    "FluxGuidance",
    "EmptySD3LatentImage",
    "KSampler",
    "VAEDecode",
    "SaveImage",
  ]),
  menuChecks: Object.freeze([
    Object.freeze({
      node: "CheckpointLoaderSimple",
      input: "ckpt_name",
      value: MAKE_FRAMES_TURN_MODEL,
      kind: "file" as const,
    }),
  ]),
  modelFiles: Object.freeze([
    Object.freeze({
      folder: "checkpoints",
      file: MAKE_FRAMES_TURN_MODEL,
      node: "CheckpointLoaderSimple",
    }),
  ]),
});

export type FrameTransparencyKind = "brightness" | "birefnet";

export interface MakeFramesBurstInput {
  readonly prompt: string;
  readonly negativePrompt?: string;
  readonly size: ImageSize;
  readonly count: number;
  readonly columns?: number;
  readonly fps: number;
  readonly repeat?: boolean;
  readonly seed?: number;
  readonly brightnessFloor?: number;
  readonly prefix?: string;
  readonly maxFileBytes?: number;
  readonly timeoutMs?: number;
}

export interface MakeFramesTurnInput {
  readonly prompt: string;
  readonly size: ImageSize;
  readonly count: number;
  readonly columns?: number;
  readonly fps: number;
  readonly repeat?: boolean;
  readonly seed?: number;
  readonly prefix?: string;
  readonly maxFileBytes?: number;
  readonly timeoutMs?: number;
}

export interface PackedFrameSheet {
  readonly rgba: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly count: number;
  readonly columns: number;
  readonly rows: number;
  readonly cellSize: ImageSize;
  readonly trimBounds: Region;
  readonly fps: number;
  readonly repeat: boolean;
}

export interface MakeFramesResult extends PackedFrameSheet {
  readonly job: JobMetadata<"make-frames">;
  readonly mode: "burst" | "turn";
  readonly transparency: FrameTransparencyKind;
  readonly promptId: string;
  readonly clientId: string;
}

/**
 * Extract transparency from a black-backdrop burst frame using pixel brightness.
 * Chosen for bursts because it preserves thin glowing sparks without BiRefNet softening.
 */
export function extractBrightnessAlpha(
  rgba: Uint8Array,
  size: ImageSize,
  floor = 12,
): Uint8Array {
  assertRgbaPicture({ width: size.width, height: size.height, data: rgba });
  const out = new Uint8Array(rgba.byteLength);
  const scale = 255 / Math.max(1, 255 - floor);
  for (let i = 0; i < rgba.byteLength; i += 4) {
    const r = rgba[i]!;
    const g = rgba[i + 1]!;
    const b = rgba[i + 2]!;
    const maxChannel = Math.max(r, g, b);
    const alpha =
      maxChannel <= floor
        ? 0
        : Math.min(255, Math.round((maxChannel - floor) * scale));
    out[i] = alpha === 0 ? 0 : r;
    out[i + 1] = alpha === 0 ? 0 : g;
    out[i + 2] = alpha === 0 ? 0 : b;
    out[i + 3] = alpha;
  }
  return out;
}

/**
 * Render `count` turning frames from one transparent picture by horizontal foreshortening.
 */
export function renderTurningFrames(
  picture: PixelPicture,
  count: number,
): readonly PixelPicture[] {
  assertRgbaPicture(picture, "turn source");
  if (!Number.isInteger(count) || count < 1 || count > MAX_SHEET_FRAMES) {
    throw new ImageHostError("failed", "Invalid turning frame count");
  }
  const { width, height, data } = picture;
  const centerX = (width - 1) / 2;
  const frames: PixelPicture[] = [];

  for (let f = 0; f < count; f++) {
    const angle = (f / count) * Math.PI * 2;
    const scaleX = Math.max(0.08, Math.abs(Math.cos(angle)));
    const shade = 0.72 + 0.28 * scaleX;
    const frameData = new Uint8Array(width * height * 4);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const srcX = Math.round(centerX + (x - centerX) / scaleX);
        if (srcX < 0 || srcX >= width) continue;
        const srcIdx = (y * width + srcX) * 4;
        const alpha = data[srcIdx + 3]!;
        if (alpha === 0) continue;
        const dstIdx = (y * width + x) * 4;
        frameData[dstIdx] = Math.round(data[srcIdx]! * shade);
        frameData[dstIdx + 1] = Math.round(data[srcIdx + 1]! * shade);
        frameData[dstIdx + 2] = Math.round(data[srcIdx + 2]! * shade);
        frameData[dstIdx + 3] = alpha;
      }
    }
    frames.push({ width, height, data: frameData });
  }
  return frames;
}

function evenAtLeast(value: number): number {
  return value % 2 === 0 ? value : value + 1;
}

/**
 * Trim all frames to one shared union bounding box so nothing jumps,
 * pad every edge by at least 2 transparent pixels at full size,
 * and make full and half sizes both divide into whole cells.
 */
export function packFrameSheet(
  frames: readonly PixelPicture[],
  options: {
    readonly columns?: number;
    readonly fps: number;
    readonly repeat: boolean;
  },
): PackedFrameSheet {
  const count = frames.length;
  if (count < 1 || count > MAX_SHEET_FRAMES) {
    throw new ImageHostError(
      "failed",
      "Frame count must be between 1 and 1024",
    );
  }
  if (
    !Number.isFinite(options.fps) ||
    options.fps <= 0 ||
    options.fps > MAX_FPS
  ) {
    throw new ImageHostError("failed", "Invalid frame rate");
  }
  const columns = options.columns ?? Math.ceil(Math.sqrt(count));
  if (!Number.isInteger(columns) || columns < 1 || columns > count) {
    throw new ImageHostError(
      "failed",
      "Columns must be an integer between 1 and frame count",
    );
  }
  const rows = Math.ceil(count / columns);

  const first = frames[0]!;
  assertRgbaPicture(first, "frame 0");
  const frameWidth = first.width;
  const frameHeight = first.height;

  let minX = frameWidth;
  let minY = frameHeight;
  let maxX = -1;
  let maxY = -1;

  for (let idx = 0; idx < count; idx++) {
    const frame = frames[idx]!;
    assertRgbaPicture(frame, `frame ${String(idx)}`);
    if (frame.width !== frameWidth || frame.height !== frameHeight) {
      throw new ImageHostError("failed", "All frames must share one size");
    }
    for (let y = 0; y < frameHeight; y++) {
      for (let x = 0; x < frameWidth; x++) {
        if (frame.data[(y * frameWidth + x) * 4 + 3]! > 0) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    throw new ImageHostError("failed", "Frames contain no visible pixels");
  }

  const trimBounds: Region = {
    x: minX,
    y: minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
  };

  // Even cell size guarantees halfWidth and halfHeight divide evenly by columns and rows.
  const cellWidth = evenAtLeast(trimBounds.width + SHEET_EDGE_PADDING * 2);
  const cellHeight = evenAtLeast(trimBounds.height + SHEET_EDGE_PADDING * 2);
  const sheetWidth = columns * cellWidth;
  const sheetHeight = rows * cellHeight;
  const sheetRgba = new Uint8Array(sheetWidth * sheetHeight * 4);

  const padLeft = Math.floor((cellWidth - trimBounds.width) / 2);
  const padTop = Math.floor((cellHeight - trimBounds.height) / 2);

  for (let idx = 0; idx < count; idx++) {
    const frame = frames[idx]!;
    const col = idx % columns;
    const row = Math.floor(idx / columns);
    const dstOriginX = col * cellWidth + padLeft;
    const dstOriginY = row * cellHeight + padTop;

    for (let ty = 0; ty < trimBounds.height; ty++) {
      const srcOffset = ((trimBounds.y + ty) * frameWidth + trimBounds.x) * 4;
      const dstOffset = ((dstOriginY + ty) * sheetWidth + dstOriginX) * 4;
      sheetRgba.set(
        frame.data.subarray(srcOffset, srcOffset + trimBounds.width * 4),
        dstOffset,
      );
    }
  }

  return {
    rgba: sheetRgba,
    width: sheetWidth,
    height: sheetHeight,
    count,
    columns,
    rows,
    cellSize: { width: cellWidth, height: cellHeight },
    trimBounds,
    fps: options.fps,
    repeat: options.repeat,
  };
}

export function buildMakeFramesBurstJob(
  input: MakeFramesBurstInput,
): ImageHostJob {
  assertValidSize(input.size);
  if (!Number.isInteger(input.count) || input.count < 1 || input.count > 64) {
    throw new ImageHostError(
      "failed",
      "Burst frame count must be between 1 and 64",
    );
  }
  const prompt = input.prompt.trim();
  if (!prompt) {
    throw new ImageHostError("failed", "Burst job requires a non-empty prompt");
  }
  const negativePrompt =
    input.negativePrompt?.trim() ||
    "camera motion, scenery, horizon, floor, daylight, text, border, watermark, gray backdrop";
  const seed = input.seed ?? 452102;
  const maxFileBytes = input.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;

  return defineImageHostJob({
    prefix: input.prefix ?? "animatica_burst",
    requirements: makeFramesBurstRequirements,
    output: {
      node: "10",
      pictures: input.count,
      format: "png",
      size: input.size,
      maxFileBytes,
      maxTotalBytes: maxFileBytes * input.count,
    },
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    samplerNode: "8",
    graph: (runPrefix: string): ImageHostGraph => ({
      "1": {
        class_type: "UNETLoader",
        inputs: {
          unet_name: MAKE_FRAMES_BURST_MODELS.unet,
          weight_dtype: "default",
        },
      },
      "2": {
        class_type: "CLIPLoader",
        inputs: {
          clip_name: MAKE_FRAMES_BURST_MODELS.clip,
          type: "wan",
          device: "default",
        },
      },
      "3": {
        class_type: "VAELoader",
        inputs: { vae_name: MAKE_FRAMES_BURST_MODELS.vae },
      },
      "4": {
        class_type: "CLIPTextEncode",
        inputs: { clip: ["2", 0], text: prompt },
      },
      "5": {
        class_type: "CLIPTextEncode",
        inputs: { clip: ["2", 0], text: negativePrompt },
      },
      "6": {
        class_type: "EmptyHunyuanLatentVideo",
        inputs: {
          width: input.size.width,
          height: input.size.height,
          length: input.count,
          batch_size: 1,
        },
      },
      "7": {
        class_type: "ModelSamplingSD3",
        inputs: { model: ["1", 0], shift: 8 },
      },
      "8": {
        class_type: "KSampler",
        inputs: {
          model: ["7", 0],
          positive: ["4", 0],
          negative: ["5", 0],
          latent_image: ["6", 0],
          seed,
          steps: 24,
          cfg: 6,
          sampler_name: "uni_pc",
          scheduler: "simple",
          denoise: 1,
        },
      },
      "9": {
        class_type: "VAEDecode",
        inputs: { samples: ["8", 0], vae: ["3", 0] },
      },
      "10": {
        class_type: "SaveImage",
        inputs: { images: ["9", 0], filename_prefix: runPrefix },
      },
    }),
  });
}

export function buildMakeFramesTurnJob(
  input: MakeFramesTurnInput,
): ImageHostJob {
  assertValidSize(input.size);
  const prompt = input.prompt.trim();
  if (!prompt) {
    throw new ImageHostError("failed", "Turn job requires a non-empty prompt");
  }
  const seed = input.seed ?? 452101;
  const maxFileBytes = input.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;

  return defineImageHostJob({
    prefix: input.prefix ?? "animatica_turn",
    requirements: makeFramesTurnRequirements,
    output: {
      node: "8",
      pictures: 1,
      format: "png",
      size: input.size,
      maxFileBytes,
    },
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    samplerNode: "6",
    graph: (runPrefix: string): ImageHostGraph => ({
      "1": {
        class_type: "CheckpointLoaderSimple",
        inputs: { ckpt_name: MAKE_FRAMES_TURN_MODEL },
      },
      "2": {
        class_type: "CLIPTextEncode",
        inputs: { clip: ["1", 1], text: prompt },
      },
      "3": {
        class_type: "FluxGuidance",
        inputs: { conditioning: ["2", 0], guidance: 3.5 },
      },
      "4": {
        class_type: "CLIPTextEncode",
        inputs: { clip: ["1", 1], text: "" },
      },
      "5": {
        class_type: "EmptySD3LatentImage",
        inputs: {
          width: input.size.width,
          height: input.size.height,
          batch_size: 1,
        },
      },
      "6": {
        class_type: "KSampler",
        inputs: {
          model: ["1", 0],
          positive: ["3", 0],
          negative: ["4", 0],
          latent_image: ["5", 0],
          seed,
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
        inputs: { images: ["7", 0], filename_prefix: runPrefix },
      },
    }),
  });
}

export function parseMakeFramesBurstResult(
  result: ImageHostResult,
  input: Pick<
    MakeFramesBurstInput,
    "count" | "columns" | "fps" | "repeat" | "brightnessFloor"
  >,
): MakeFramesResult {
  if (result.pictures.length !== input.count) {
    throw new ImageHostError(
      "failed",
      `Expected ${String(input.count)} burst frames, received ${String(result.pictures.length)}`,
    );
  }
  const frames: PixelPicture[] = result.pictures.map((pic) => ({
    width: pic.size.width,
    height: pic.size.height,
    data: extractBrightnessAlpha(
      pic.rgba,
      pic.size,
      input.brightnessFloor ?? 12,
    ),
  }));
  const sheet = packFrameSheet(frames, {
    ...(input.columns !== undefined ? { columns: input.columns } : {}),
    fps: input.fps,
    repeat: input.repeat ?? false,
  });
  return {
    job: MAKE_FRAMES_JOB,
    mode: "burst",
    transparency: "brightness",
    promptId: result.promptId,
    clientId: result.clientId,
    ...sheet,
  };
}

export function parseMakeFramesTurnResult(
  transparentSource: PixelPicture,
  promptId: string,
  clientId: string,
  input: Pick<MakeFramesTurnInput, "count" | "columns" | "fps" | "repeat">,
): MakeFramesResult {
  const frames = renderTurningFrames(transparentSource, input.count);
  const sheet = packFrameSheet(frames, {
    ...(input.columns !== undefined ? { columns: input.columns } : {}),
    fps: input.fps,
    repeat: input.repeat ?? true,
  });
  return {
    job: MAKE_FRAMES_JOB,
    mode: "turn",
    transparency: "birefnet",
    promptId,
    clientId,
    ...sheet,
  };
}

export async function makeFramesBurst(
  host: ImageHost,
  input: MakeFramesBurstInput,
  signal: AbortSignal,
  report?: ReportImageHostProgress,
): Promise<MakeFramesResult> {
  signal.throwIfAborted();
  const job = buildMakeFramesBurstJob(input);
  await ensureHostDependencies(host, makeFramesBurstRequirements, signal);
  const result = await host.run(job, signal, report);
  return parseMakeFramesBurstResult(result, input);
}

export async function makeFramesTurn(
  host: ImageHost,
  input: MakeFramesTurnInput,
  signal: AbortSignal,
  report?: ReportImageHostProgress,
): Promise<MakeFramesResult> {
  signal.throwIfAborted();
  const job = buildMakeFramesTurnJob(input);
  await ensureHostDependencies(host, makeFramesTurnRequirements, signal);
  const result = await host.run(job, signal, report);
  const picture = result.pictures[0];
  if (result.pictures.length !== 1 || !picture) {
    throw new ImageHostError("failed", "Expected 1 generated turn picture");
  }
  const cutout = await removeBackground(
    host,
    {
      rgba: picture.rgba,
      size: picture.size,
      prefix: `${input.prefix ?? "animatica_turn"}_bg`,
      ...(input.maxFileBytes !== undefined
        ? { maxFileBytes: input.maxFileBytes }
        : {}),
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    },
    signal,
    report,
  );
  return parseMakeFramesTurnResult(
    { width: cutout.size.width, height: cutout.size.height, data: cutout.rgba },
    result.promptId,
    result.clientId,
    input,
  );
}
