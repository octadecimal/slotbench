export const IMAGE_HOST_LIMITS = Object.freeze({
  /** Maximum number of pictures a single job may expect. */
  maxPictures: 64,
  /** Maximum compressed byte size of any single output picture file (32 MiB). */
  maxFileBytes: 32 * 1024 * 1024,
  /** Maximum cumulative compressed bytes downloaded across all pictures in one job (128 MiB). */
  maxTotalFileBytes: 128 * 1024 * 1024,
  /** Maximum width or height of any output picture in pixels. */
  maxDimension: 4096,
  /** Maximum pixels in one output picture (16,777,216 px = 64 MiB RGBA). */
  maxPixelsPerPicture: 4096 * 4096,
  /** Maximum total decoded pixels across all output pictures in one job (33,554,432 px = 128 MiB RGBA). */
  maxTotalPixels: 33_554_432,
  /** Maximum number of input uploads per job. */
  maxUploads: 8,
  /** Maximum byte size of a single uploaded image (32 MiB). */
  maxUploadBytes: 32 * 1024 * 1024,
  /** Maximum cumulative byte size of all uploads in one job (64 MiB). */
  maxTotalUploadBytes: 64 * 1024 * 1024,
  /** Maximum JSON reply size for control, history, and standard node info calls (512 KiB). */
  maxJsonBytes: 512 * 1024,
  /** Maximum ASCII-escaped JSON byte size (\uXXXX per non-ASCII UTF-16 unit) of one submitted graph (448 KiB), leaving 64 KiB for the history envelope. */
  maxGraphJsonBytes: 448 * 1024,
  /** Maximum JSON reply size for LoadImage discovery, which enumerates input files (16 MiB). */
  loadImageInfoBytes: 16 * 1024 * 1024,
  /** Maximum job timeout ceiling (15 minutes). */
  maxTimeoutMs: 900_000,
  /** Default job timeout (5 minutes). */
  defaultTimeoutMs: 300_000,
  /** Probe timeout ceiling (5 seconds). */
  probeTimeoutMs: 5_000,
  /** Maximum number of nodes in one submitted graph. */
  maxGraphNodes: 128,
  /** Maximum length of a static job file prefix. */
  maxPrefixLength: 32,
});

export type ImageHostErrorKind =
  "unavailable" | "missing_dependency" | "failed" | "interrupted";

export class ImageHostError extends Error {
  readonly kind: ImageHostErrorKind;

  constructor(kind: ImageHostErrorKind, message: string) {
    super(message);
    this.name = "ImageHostError";
    this.kind = kind;
  }
}

export type ImageHostStatus = "ready" | "offline" | "missing_dependency";

export interface ImageHostDependencies {
  readonly status: ImageHostStatus;
  readonly missingFiles: readonly string[];
}

export interface ImageHostProgress {
  readonly step: number;
  readonly total: number;
}

export type ReportImageHostProgress = (
  progress: ImageHostProgress | null,
) => void;

export type ImageFormat = "png" | "webp";

export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

export interface ImageHostGraphNode {
  readonly class_type: string;
  readonly inputs: Readonly<Record<string, unknown>>;
}

export type ImageHostGraph = Readonly<Record<string, ImageHostGraphNode>>;

export interface ImageHostMenuCheck {
  readonly node: string;
  readonly input: string;
  readonly value: string;
  readonly kind?: "file" | "option";
}

export interface ImageHostModelFile {
  readonly folder: string;
  readonly file: string;
  /** When set, the folder is queried only if this node class exists on the host. */
  readonly node?: string;
}

export interface ImageHostRequirements {
  readonly nodes: readonly string[];
  readonly menuChecks?: readonly ImageHostMenuCheck[];
  readonly modelFiles?: readonly ImageHostModelFile[];
}

export interface ImageHostUpload {
  readonly suffix?: string;
  readonly bytes: Uint8Array;
  readonly format?: ImageFormat;
}

export type ImageHostPictureCount =
  number | { readonly min: number; readonly max: number };

export interface ImageHostOutputSpec {
  readonly node: string;
  readonly pictures: ImageHostPictureCount;
  readonly format: ImageFormat;
  readonly size: ImageSize;
  readonly maxFileBytes: number;
  readonly maxTotalBytes?: number;
  readonly dataNode?: string;
}

export interface ImageHostJobInput {
  readonly prefix: string;
  readonly requirements: ImageHostRequirements;
  readonly output: ImageHostOutputSpec;
  readonly timeoutMs?: number;
  readonly samplerNode?: string;
  readonly uploads?: readonly ImageHostUpload[];
  readonly graph: (runPrefix: string) => ImageHostGraph;
}

export interface ValidatedOutputSpec {
  readonly node: string;
  readonly minPictures: number;
  readonly maxPictures: number;
  readonly format: ImageFormat;
  readonly size: ImageSize;
  readonly maxFileBytes: number;
  readonly maxTotalBytes: number;
  readonly dataNode?: string;
}

export interface ValidatedUpload {
  readonly suffix: string;
  readonly bytes: Uint8Array;
  readonly format: ImageFormat;
}

export interface ValidatedRequirements {
  readonly nodes: readonly string[];
  readonly menuChecks: readonly (Required<Pick<ImageHostMenuCheck, "kind">> &
    ImageHostMenuCheck)[];
  readonly modelFiles: readonly ImageHostModelFile[];
}

export interface ImageHostJob {
  readonly prefix: string;
  readonly requirements: ValidatedRequirements;
  readonly output: ValidatedOutputSpec;
  readonly timeoutMs?: number;
  readonly samplerNode?: string;
  readonly uploads: readonly ValidatedUpload[];
  buildGraph(runPrefix: string): ImageHostGraph;
}

export interface ImageHostPicture {
  readonly bytes: Uint8Array;
  readonly rgba: Uint8Array;
  readonly format: ImageFormat;
  readonly size: ImageSize;
  readonly filename: string;
}

export interface ImageHostResult {
  readonly promptId: string;
  readonly clientId: string;
  readonly pictures: readonly ImageHostPicture[];
  readonly data?: Readonly<Record<string, unknown>>;
}

export interface ImageHostOptions {
  readonly timeoutMs?: number;
}

export interface ImageHost {
  checkDependencies(
    requirements: ImageHostRequirements,
    signal?: AbortSignal,
  ): Promise<ImageHostDependencies>;
  probe(
    requirements: ImageHostRequirements,
    signal?: AbortSignal,
  ): Promise<ImageHostStatus>;
  /**
   * Submit a validated job once and return its verified output pictures.
   * Does not query `job.requirements`; call `checkDependencies` or `probe` first when preflight is needed.
   */
  run(
    job: ImageHostJob,
    signal: AbortSignal,
    report?: ReportImageHostProgress,
  ): Promise<ImageHostResult>;
}
