import {
  IMAGE_HOST_LIMITS,
  ImageHostError,
  type ImageHost,
  type ImageHostRequirements,
  type ImageSize,
  type ReportImageHostProgress,
} from "@slotbench/image-host";

export const DEFAULT_MAX_FILE_BYTES = 8 * 1024 * 1024;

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
