import {
  backgroundRemovalRequirements,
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
import sharp from "sharp";
import {
  assertGeneratedSize,
  assertPrefixWithSuffixes,
  assertRgbaPicture,
  assertSheetFitsLimits,
  assertValidSeed,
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

export const MAX_BURST_FRAMES = 58;
export const MAX_SHEET_FRAMES = 1_024;
export const MAX_FPS = 120;
export const SHEET_EDGE_PADDING = 2;

export const DEFAULT_COIN_EDGE_COLOR = Object.freeze({
  r: 176,
  g: 98,
  b: 27,
});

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
export type FrameBlendMode = "add" | "normal";

export function blendModeForTransparency(
  transparency: FrameTransparencyKind,
): FrameBlendMode {
  return transparency === "brightness" ? "add" : "normal";
}

export interface MakeFramesBurstInput {
  readonly prompt: string;
  readonly negativePrompt?: string;
  readonly size: ImageSize;
  readonly frameSize?: ImageSize;
  readonly count: number;
  readonly columns?: number;
  readonly fps?: number;
  readonly repeat?: boolean;
  readonly seed?: number;
  readonly brightnessFloor?: number;
  readonly prefix?: string;
  readonly maxFileBytes?: number;
  readonly timeoutMs?: number;
}

export interface CoinEdgeColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface MakeFramesTurnInput {
  readonly prompt: string;
  readonly size: ImageSize;
  readonly frameSize?: ImageSize;
  readonly count: number;
  readonly columns?: number;
  readonly fps?: number;
  readonly repeat?: boolean;
  readonly seed?: number;
  readonly edgeColor?: CoinEdgeColor;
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
  readonly blend: FrameBlendMode;
  readonly promptId: string;
  readonly clientId: string;
}

/**
 * Wan 2.1 produces `4n + 1` frames. Request the smallest `4n + 1` that is at least `25`
 * and at least `count + 3` so the first 3 white-flash frames can be dropped.
 */
export function burstRequestedFrameCount(count: number): number {
  if (!Number.isInteger(count) || count < 1 || count > MAX_BURST_FRAMES) {
    throw new ImageHostError(
      "failed",
      `Burst frame count must be an integer between 1 and ${String(MAX_BURST_FRAMES)}`,
    );
  }
  const minTotal = Math.max(25, count + 3);
  const n = Math.ceil((minTotal - 1) / 4);
  return 4 * n + 1;
}

export function pickBurstFrameIndices(
  requestedCount: number,
  count: number,
): readonly number[] {
  const begin = 3;
  const end = requestedCount - 1;
  if (count === 1) return [begin];
  return Array.from(
    { length: count },
    (_, i) => begin + Math.round((i * (end - begin)) / (count - 1)),
  );
}

export function defaultBurstFps(count: number, kept: number): number {
  return count / (kept / 16);
}

function evenAtLeast(value: number): number {
  return value % 2 === 0 ? value : value + 1;
}

function validateSheetParams(
  count: number,
  maxCount: number,
  frameSize: ImageSize,
  columnsInput: number | undefined,
  fps: number,
): { columns: number; rows: number; cellWidth: number; cellHeight: number } {
  if (!Number.isInteger(count) || count < 1 || count > maxCount) {
    throw new ImageHostError(
      "failed",
      `Frame count must be between 1 and ${String(maxCount)}`,
    );
  }
  assertValidSize(frameSize);
  if (!Number.isFinite(fps) || fps <= 0 || fps > MAX_FPS) {
    throw new ImageHostError("failed", "Invalid frame rate");
  }
  const columns = columnsInput ?? Math.ceil(Math.sqrt(count));
  if (!Number.isInteger(columns) || columns < 1 || columns > count) {
    throw new ImageHostError(
      "failed",
      "Columns must be an integer between 1 and frame count",
    );
  }
  const rows = Math.ceil(count / columns);
  const cellWidth = evenAtLeast(frameSize.width + SHEET_EDGE_PADDING * 2);
  const cellHeight = evenAtLeast(frameSize.height + SHEET_EDGE_PADDING * 2);
  assertSheetFitsLimits(columns * cellWidth, rows * cellHeight);
  return { columns, rows, cellWidth, cellHeight };
}

/**
 * Extract transparency from a black-backdrop burst frame using `effects-art.mjs` brightness math:
 * `peak = max(R, G, B)`, `alpha = max(0, peak - floor)`, `color = round(color * 255 / peak)`.
 */
export function extractBrightnessAlpha(
  rgba: Uint8Array,
  size: ImageSize,
  floor = 12,
): Uint8Array {
  assertRgbaPicture({ width: size.width, height: size.height, data: rgba });
  const out = new Uint8Array(rgba.byteLength);
  for (let i = 0; i < rgba.byteLength; i += 4) {
    const r = rgba[i]!;
    const g = rgba[i + 1]!;
    const b = rgba[i + 2]!;
    const peak = Math.max(r, g, b);
    const alpha = Math.max(0, peak - floor);
    if (peak === 0) {
      out[i] = 0;
      out[i + 1] = 0;
      out[i + 2] = 0;
      out[i + 3] = 0;
    } else {
      out[i] = Math.round((r * 255) / peak);
      out[i + 1] = Math.round((g * 255) / peak);
      out[i + 2] = Math.round((b * 255) / peak);
      out[i + 3] = alpha;
    }
  }
  return out;
}

function sampleBilinear(
  src: PixelPicture,
  u: number,
  v: number,
): readonly [number, number, number, number] {
  const fx = Math.max(0, Math.min(1, u)) * (src.width - 1);
  const fy = Math.max(0, Math.min(1, v)) * (src.height - 1);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(src.width - 1, x0 + 1);
  const y1 = Math.min(src.height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;

  const idx00 = (y0 * src.width + x0) * 4;
  const idx10 = (y0 * src.width + x1) * 4;
  const idx01 = (y1 * src.width + x0) * 4;
  const idx11 = (y1 * src.width + x1) * 4;

  const bilerp = (offset: number): number => {
    const top =
      src.data[idx00 + offset]! * (1 - tx) + src.data[idx10 + offset]! * tx;
    const bot =
      src.data[idx01 + offset]! * (1 - tx) + src.data[idx11 + offset]! * tx;
    return top * (1 - ty) + bot * ty;
  };

  return [bilerp(0), bilerp(1), bilerp(2), bilerp(3)];
}

/**
 * Render one coin turning frame at phase `t` in `[0, 1)` following `effects-art.mjs` `coinFrame`:
 * mirrored back face, ridged thickness edge, moving glare, and bilinear sampling.
 */
export function renderCoinFrame(
  src: PixelPicture,
  side: number,
  t: number,
  edgeColor: CoinEdgeColor = DEFAULT_COIN_EDGE_COLOR,
): PixelPicture {
  const raw = new Uint8Array(side * side * 4);
  const c = Math.cos(t * 2 * Math.PI);
  const s = Math.sin(t * 2 * Math.PI);
  const forward = c >= 0 ? 1 : -1;
  const center = side / 2;
  const radius = side * 0.439;
  const width = Math.max(Math.abs(c), 0.025);
  const thickness = Math.abs(s) * side * 0.06;

  for (let y = 0; y < side; y++) {
    const qy = (y + 0.5 - center) / radius;
    if (Math.abs(qy) >= 1) continue;
    const edge = Math.sqrt(1 - qy * qy) * radius * width;
    const shift = Math.sign(s) * forward * (thickness / 2);

    for (let x = 0; x < side; x++) {
      const qx = x + 0.5 - center;
      const fx = (qx - shift) / (radius * width);
      const i = 4 * (y * side + x);
      if (Math.abs(qx - shift) < edge) {
        const u = ((fx * c) / Math.max(Math.abs(c), 0.001) + 1) * 0.5;
        const v = (qy + 1) * 0.5;
        const [sr, sg, sb, sa] = sampleBilinear(src, u, v);
        const glare =
          Math.exp(
            -((fx - 0.85 * Math.sin(t * 2 * Math.PI + 0.7) + qy * 0.42) ** 2) /
              0.045,
          ) * 0.28;
        const shade = 0.63 + 0.37 * width;
        raw[i] = Math.round(Math.min(255, sr * shade + 255 * glare));
        raw[i + 1] = Math.round(Math.min(255, sg * shade + 198 * glare));
        raw[i + 2] = Math.round(Math.min(255, sb * shade + 100 * glare));
        raw[i + 3] = Math.round(sa);
      } else if (Math.abs(qx) < edge + thickness * 0.5) {
        const ridge = Math.floor((qy + 1) * side * 0.67) % 3 === 0 ? 0.7 : 1;
        raw[i] = Math.round(Math.min(255, (edgeColor.r + 45 * width) * ridge));
        raw[i + 1] = Math.round(
          Math.min(255, (edgeColor.g + 32 * width) * ridge),
        );
        raw[i + 2] = Math.round(Math.min(255, edgeColor.b * ridge));
        raw[i + 3] = 255;
      }
    }
  }
  return { width: side, height: side, data: raw };
}

/**
 * Render `count` turning frames from one transparent picture.
 */
export function renderTurningFrames(
  picture: PixelPicture,
  count: number,
  options?: { readonly side?: number; readonly edgeColor?: CoinEdgeColor },
): readonly PixelPicture[] {
  assertRgbaPicture(picture, "turn source");
  if (!Number.isInteger(count) || count < 1 || count > MAX_SHEET_FRAMES) {
    throw new ImageHostError("failed", "Invalid turning frame count");
  }
  const side = options?.side ?? Math.max(picture.width, picture.height);
  const edgeColor = options?.edgeColor ?? DEFAULT_COIN_EDGE_COLOR;
  return Array.from({ length: count }, (_, i) =>
    renderCoinFrame(picture, side, i / count, edgeColor),
  );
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

  const cellWidth = evenAtLeast(trimBounds.width + SHEET_EDGE_PADDING * 2);
  const cellHeight = evenAtLeast(trimBounds.height + SHEET_EDGE_PADDING * 2);
  const sheetWidth = columns * cellWidth;
  const sheetHeight = rows * cellHeight;
  assertSheetFitsLimits(sheetWidth, sheetHeight);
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
  assertGeneratedSize(input.size);
  const requested = burstRequestedFrameCount(input.count);
  const kept = requested - 3;
  const fps = input.fps ?? defaultBurstFps(input.count, kept);
  const frameSize = input.frameSize ?? input.size;
  validateSheetParams(
    input.count,
    MAX_BURST_FRAMES,
    frameSize,
    input.columns,
    fps,
  );

  const prompt = input.prompt.trim();
  if (!prompt) {
    throw new ImageHostError("failed", "Burst job requires a non-empty prompt");
  }
  const negativePrompt =
    input.negativePrompt?.trim() ||
    "camera motion, scenery, horizon, floor, daylight, text, border, watermark, gray backdrop";
  const seed = input.seed ?? 452102;
  assertValidSeed(seed, "burst seed");
  const prefix = input.prefix ?? "animatica_burst";
  assertPrefixWithSuffixes(prefix, []);
  const maxFileBytes = input.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;

  return defineImageHostJob({
    prefix,
    requirements: makeFramesBurstRequirements,
    output: {
      node: "10",
      pictures: requested,
      format: "png",
      size: input.size,
      maxFileBytes,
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
          length: requested,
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
  assertGeneratedSize(input.size);
  const fps = input.fps ?? input.count * 2;
  const frameSize = input.frameSize ?? { width: 64, height: 64 };
  validateSheetParams(
    input.count,
    MAX_SHEET_FRAMES,
    frameSize,
    input.columns,
    fps,
  );

  const prompt = input.prompt.trim();
  if (!prompt) {
    throw new ImageHostError("failed", "Turn job requires a non-empty prompt");
  }
  const seed = input.seed ?? 452101;
  assertValidSeed(seed, "turn seed");
  const prefix = input.prefix ?? "animatica_turn";
  assertPrefixWithSuffixes(prefix, ["_bg"]);
  const maxFileBytes = input.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;

  return defineImageHostJob({
    prefix,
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

export async function parseMakeFramesBurstResult(
  result: ImageHostResult,
  input: Pick<
    MakeFramesBurstInput,
    "count" | "columns" | "fps" | "repeat" | "brightnessFloor" | "frameSize"
  >,
): Promise<MakeFramesResult> {
  const requested = burstRequestedFrameCount(input.count);
  if (result.pictures.length !== requested) {
    throw new ImageHostError(
      "failed",
      `Expected ${String(requested)} burst frames, received ${String(result.pictures.length)}`,
    );
  }
  const indices = pickBurstFrameIndices(requested, input.count);
  const kept = requested - 3;
  const fps = input.fps ?? defaultBurstFps(input.count, kept);
  const floor = input.brightnessFloor ?? 12;

  const pickedFrames: PixelPicture[] = [];
  for (const idx of indices) {
    const pic = result.pictures[idx];
    if (!pic) {
      throw new ImageHostError("failed", `Missing burst frame ${String(idx)}`);
    }
    let rgba = pic.rgba;
    let size = pic.size;
    if (
      input.frameSize &&
      (input.frameSize.width !== size.width ||
        input.frameSize.height !== size.height)
    ) {
      const resized = await sharp(rgba, {
        raw: { width: size.width, height: size.height, channels: 4 },
      })
        .resize(input.frameSize.width, input.frameSize.height)
        .raw()
        .toBuffer();
      rgba = new Uint8Array(resized);
      size = input.frameSize;
    }
    pickedFrames.push({
      width: size.width,
      height: size.height,
      data: extractBrightnessAlpha(rgba, size, floor),
    });
  }

  const sheet = packFrameSheet(pickedFrames, {
    ...(input.columns !== undefined ? { columns: input.columns } : {}),
    fps,
    repeat: input.repeat ?? false,
  });
  return {
    job: MAKE_FRAMES_JOB,
    mode: "burst",
    transparency: "brightness",
    blend: blendModeForTransparency("brightness"),
    promptId: result.promptId,
    clientId: result.clientId,
    ...sheet,
  };
}

/**
 * Render each coin frame directly into the preallocated sheet without holding all frames in memory.
 */
export function packCoinFramesIntoSheet(
  transparentSource: PixelPicture,
  promptId: string,
  clientId: string,
  input: Pick<
    MakeFramesTurnInput,
    "count" | "columns" | "fps" | "repeat" | "frameSize" | "edgeColor"
  >,
): MakeFramesResult {
  assertRgbaPicture(transparentSource, "turn source");
  const side = input.frameSize
    ? Math.max(input.frameSize.width, input.frameSize.height)
    : 64;
  const fps = input.fps ?? input.count * 2;
  const { columns, rows, cellWidth, cellHeight } = validateSheetParams(
    input.count,
    MAX_SHEET_FRAMES,
    { width: side, height: side },
    input.columns,
    fps,
  );
  const sheetWidth = columns * cellWidth;
  const sheetHeight = rows * cellHeight;
  const sheetRgba = new Uint8Array(sheetWidth * sheetHeight * 4);
  const padLeft = Math.floor((cellWidth - side) / 2);
  const padTop = Math.floor((cellHeight - side) / 2);
  const edgeColor = input.edgeColor ?? DEFAULT_COIN_EDGE_COLOR;

  for (let idx = 0; idx < input.count; idx++) {
    const frame = renderCoinFrame(
      transparentSource,
      side,
      idx / input.count,
      edgeColor,
    );
    const col = idx % columns;
    const row = Math.floor(idx / columns);
    const dstOriginX = col * cellWidth + padLeft;
    const dstOriginY = row * cellHeight + padTop;
    for (let ty = 0; ty < side; ty++) {
      const srcOffset = ty * side * 4;
      const dstOffset = ((dstOriginY + ty) * sheetWidth + dstOriginX) * 4;
      sheetRgba.set(
        frame.data.subarray(srcOffset, srcOffset + side * 4),
        dstOffset,
      );
    }
  }

  return {
    job: MAKE_FRAMES_JOB,
    mode: "turn",
    transparency: "birefnet",
    blend: blendModeForTransparency("birefnet"),
    promptId,
    clientId,
    rgba: sheetRgba,
    width: sheetWidth,
    height: sheetHeight,
    count: input.count,
    columns,
    rows,
    cellSize: { width: cellWidth, height: cellHeight },
    trimBounds: { x: 0, y: 0, width: side, height: side },
    fps,
    repeat: input.repeat ?? true,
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
  await ensureHostDependencies(host, backgroundRemovalRequirements, signal);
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
  return packCoinFramesIntoSheet(
    { width: cutout.size.width, height: cutout.size.height, data: cutout.rgba },
    result.promptId,
    result.clientId,
    input,
  );
}
