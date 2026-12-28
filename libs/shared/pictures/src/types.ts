import {
  IMAGE_HOST_LIMITS,
  ImageHostError,
  type ImageHost,
  type ImageHostRequirements,
  type ImageSize,
  type ReportImageHostProgress,
} from "@slotbench/image-host";
import sharp from "sharp";

export const DEFAULT_MAX_FILE_BYTES = 8 * 1024 * 1024;

/**
 * Opaque neutral backdrop from C:/code/animatica-trial/evidence/redraw/fox-original.png
 * (top-left corner pixel rgb(155, 158, 162)), used when LoadImage drops alpha.
 */
export const TRIAL_BACKDROP_RGB = Object.freeze({ r: 155, g: 158, b: 162 });

export interface JobMetadata<Id extends string = string> {
  readonly id: Id;
  readonly version: number;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Region {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PixelPicture {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

export interface MaskPicture {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

export interface Effects<T> {
  readonly shadow: T;
  readonly glow: T;
}

export function assertValidSize(size: ImageSize): void {
  if (
    !Number.isInteger(size.width) ||
    !Number.isInteger(size.height) ||
    size.width < 1 ||
    size.height < 1 ||
    size.width > IMAGE_HOST_LIMITS.maxDimension ||
    size.height > IMAGE_HOST_LIMITS.maxDimension ||
    size.width * size.height > IMAGE_HOST_LIMITS.maxPixelsPerPicture
  ) {
    throw new ImageHostError("failed", "Invalid picture dimensions");
  }
}

export function assertGeneratedSize(size: ImageSize): void {
  assertValidSize(size);
  if (
    size.width < 16 ||
    size.height < 16 ||
    size.width % 16 !== 0 ||
    size.height % 16 !== 0
  ) {
    throw new ImageHostError(
      "failed",
      "Generated picture dimensions must be multiples of 16 and at least 16",
    );
  }
}

export function assertValidSeed(seed: number, label = "seed"): void {
  if (
    !Number.isSafeInteger(seed) ||
    seed < 0 ||
    seed > Number.MAX_SAFE_INTEGER
  ) {
    throw new ImageHostError("failed", `Invalid ${label}`);
  }
}

export function assertPrefixWithSuffixes(
  prefix: string,
  suffixes: readonly string[],
): void {
  if (prefix.length > IMAGE_HOST_LIMITS.maxPrefixLength) {
    throw new ImageHostError("failed", "Prefix exceeds 32 characters");
  }
  for (const suffix of suffixes) {
    if (prefix.length + suffix.length > IMAGE_HOST_LIMITS.maxPrefixLength) {
      throw new ImageHostError(
        "failed",
        `Prefix with suffix ${suffix} exceeds 32 characters`,
      );
    }
  }
}

export function assertSheetFitsLimits(width: number, height: number): void {
  assertValidSize({ width, height });
}

export function assertRgbaPicture(
  picture: PixelPicture,
  label = "picture",
): void {
  assertValidSize({ width: picture.width, height: picture.height });
  if (
    !(picture.data instanceof Uint8Array) ||
    picture.data.byteLength !== picture.width * picture.height * 4
  ) {
    throw new ImageHostError("failed", `Invalid RGBA buffer for ${label}`);
  }
}

export function assertMaskPicture(mask: MaskPicture, label = "mask"): void {
  assertValidSize({ width: mask.width, height: mask.height });
  if (
    !(mask.data instanceof Uint8Array) ||
    mask.data.byteLength !== mask.width * mask.height
  ) {
    throw new ImageHostError("failed", `Invalid 1-channel buffer for ${label}`);
  }
}

/**
 * Lay a possibly-transparent RGBA picture onto an opaque backdrop and encode PNG
 * so ComfyUI's LoadImage (which drops alpha) never exposes hidden transparent colors.
 */
export async function encodeModelPngOnBackdrop(
  picture: PixelPicture,
  backdrop: {
    readonly r: number;
    readonly g: number;
    readonly b: number;
  } = TRIAL_BACKDROP_RGB,
): Promise<Uint8Array> {
  assertRgbaPicture(picture, "model upload");
  const { width, height, data } = picture;
  const pixelCount = width * height;
  const opaque = new Uint8Array(pixelCount * 4);
  for (let i = 0; i < pixelCount; i++) {
    const off = i * 4;
    const a = data[off + 3]! / 255;
    const inv = 1 - a;
    opaque[off] = Math.round(data[off]! * a + backdrop.r * inv);
    opaque[off + 1] = Math.round(data[off + 1]! * a + backdrop.g * inv);
    opaque[off + 2] = Math.round(data[off + 2]! * a + backdrop.b * inv);
    opaque[off + 3] = 255;
  }
  const png = await sharp(opaque, {
    raw: { width, height, channels: 4 },
  })
    .png()
    .toBuffer();
  return new Uint8Array(png);
}

export async function encodeMaskPng(mask: MaskPicture): Promise<Uint8Array> {
  assertMaskPicture(mask, "mask upload");
  const png = await sharp(mask.data, {
    raw: { width: mask.width, height: mask.height, channels: 1 },
  })
    .png()
    .toBuffer();
  return new Uint8Array(png);
}

export async function ensureHostDependencies(
  host: ImageHost,
  requirements: ImageHostRequirements,
  signal: AbortSignal,
): Promise<void> {
  const deps = await host.checkDependencies(requirements, signal);
  if (deps.status === "missing_dependency") {
    throw new ImageHostError(
      "missing_dependency",
      deps.missingFiles.length > 0
        ? `Missing model files: ${deps.missingFiles.join(", ")}`
        : "Required host nodes or options are unavailable",
    );
  }
  if (deps.status !== "ready") {
    throw new ImageHostError("unavailable", "Image host unavailable");
  }
}

export type ProgressReporter = ReportImageHostProgress;
