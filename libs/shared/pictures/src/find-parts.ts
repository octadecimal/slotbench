import {
  defineImageHostJob,
  ImageHostError,
  type ImageHost,
  type ImageHostGraph,
  type ImageHostGraphNode,
  type ImageHostJob,
  type ImageHostRequirements,
  type ImageHostResult,
  type ImageSize,
  type ReportImageHostProgress,
} from "@slotbench/image-host";
import { z } from "zod";
import {
  assertRgbaPicture,
  assertValidSize,
  DEFAULT_MAX_FILE_BYTES,
  encodeModelPngOnBackdrop,
  ensureHostDependencies,
  type JobMetadata,
  type PixelPicture,
  type Point,
} from "./types.js";

export const FIND_PARTS_JOB: JobMetadata<"find-parts"> = Object.freeze({
  id: "find-parts",
  version: 1,
});

/**
 * Side convention for left/right part names:
 * `"viewer"` means screen-space left (smaller x) and screen-space right (larger x).
 */
export type PartSideConvention = "viewer";
export const PART_SIDE_CONVENTION: PartSideConvention = "viewer";

export const FIND_PARTS_MODEL = "sam3.1_multiplex_fp16.safetensors";

export const findPartsRequirements: ImageHostRequirements = Object.freeze({
  nodes: Object.freeze([
    "LoadImage",
    "CheckpointLoaderSimple",
    "CLIPTextEncode",
    "SAM3_Detect",
    "MaskToImage",
    "ImageBatch",
    "SaveImage",
  ]),
  menuChecks: Object.freeze([
    Object.freeze({
      node: "CheckpointLoaderSimple",
      input: "ckpt_name",
      value: FIND_PARTS_MODEL,
      kind: "file" as const,
    }),
  ]),
  modelFiles: Object.freeze([
    Object.freeze({
      folder: "checkpoints",
      file: FIND_PARTS_MODEL,
      node: "CheckpointLoaderSimple",
    }),
  ]),
});

const PointSchema = z.strictObject({
  x: z.number().finite(),
  y: z.number().finite(),
});

const PartQuerySchema = z.strictObject({
  name: z.string().trim().min(1).max(64),
  prompt: z.string().trim().min(1).max(256).optional(),
  positivePoints: z.array(PointSchema).max(32).optional(),
  negativePoints: z.array(PointSchema).max(32).optional(),
});

const PartsListSchema = z
  .array(PartQuerySchema)
  .min(1)
  .max(24)
  .refine(
    (items) => new Set(items.map((item) => item.name)).size === items.length,
    "Part names must be unique",
  );

export interface PartQuery {
  readonly name: string;
  readonly prompt?: string;
  readonly positivePoints?: readonly Point[];
  readonly negativePoints?: readonly Point[];
}

export interface FindPartsInput {
  readonly picture: PixelPicture;
  readonly parts: readonly PartQuery[];
  readonly sideConvention?: PartSideConvention;
  readonly threshold?: number;
  readonly refineIterations?: number;
  readonly foregroundAlpha?: Uint8Array;
  readonly prefix?: string;
  readonly maxFileBytes?: number;
  readonly timeoutMs?: number;
}

export interface PartMaskReport {
  readonly name: string;
  readonly rawArea: number;
  readonly foregroundArea: number;
  readonly ownedArea: number;
  readonly found: boolean;
  readonly mask: Uint8Array;
}

export interface SameAreaPair {
  readonly parts: readonly [string, string];
  readonly area: number;
  readonly overlapArea: number;
}

export interface PartNotFound {
  readonly name: string;
  readonly rawArea: number;
  readonly foregroundArea: number;
}

export interface FindPartsAssembly {
  readonly sideConvention: PartSideConvention;
  readonly size: ImageSize;
  readonly foregroundArea: number;
  readonly parts: readonly PartMaskReport[];
  readonly notFound: readonly PartNotFound[];
  readonly sameAreaPairs: readonly SameAreaPair[];
  readonly unclaimed: {
    readonly area: number;
    readonly mask: Uint8Array;
  };
  readonly ambiguous: {
    readonly area: number;
    readonly mask: Uint8Array;
  };
}

export interface FindPartsResult extends FindPartsAssembly {
  readonly job: JobMetadata<"find-parts">;
  readonly promptId: string;
  readonly clientId: string;
}

function serializePoints(
  points: readonly Point[] | undefined,
  size: ImageSize,
): string | undefined {
  if (!points || points.length === 0) return undefined;
  return JSON.stringify(
    points.map((point) => ({
      x: Math.max(0, Math.min(size.width - 1, Math.round(point.x))),
      y: Math.max(0, Math.min(size.height - 1, Math.round(point.y))),
    })),
  );
}

export async function buildFindPartsJob(
  input: FindPartsInput,
): Promise<ImageHostJob> {
  assertRgbaPicture(input.picture, "find-parts picture");
  const size = { width: input.picture.width, height: input.picture.height };
  const parsedParts = PartsListSchema.safeParse(input.parts);
  if (!parsedParts.success) {
    throw new ImageHostError("failed", "Invalid part queries for find-parts");
  }
  const threshold = input.threshold ?? 0.5;
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new ImageHostError("failed", "Invalid SAM 3.1 threshold");
  }
  const refineIterations = input.refineIterations ?? 2;
  if (
    !Number.isInteger(refineIterations) ||
    refineIterations < 0 ||
    refineIterations > 5
  ) {
    throw new ImageHostError("failed", "Invalid SAM 3.1 refineIterations");
  }

  const maxFileBytes = input.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const parts = parsedParts.data;
  const png = await encodeModelPngOnBackdrop(input.picture);

  return defineImageHostJob({
    prefix: input.prefix ?? "animatica_parts",
    requirements: findPartsRequirements,
    output: {
      node: "99",
      pictures: parts.length,
      format: "png",
      size,
      maxFileBytes,
      maxTotalBytes: maxFileBytes * parts.length,
    },
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    uploads: [{ bytes: png, format: "png" }],
    graph: (runPrefix: string): ImageHostGraph => {
      const graph: Record<string, ImageHostGraphNode> = {
        "1": {
          class_type: "LoadImage",
          inputs: { image: `${runPrefix}.png` },
        },
        "2": {
          class_type: "CheckpointLoaderSimple",
          inputs: { ckpt_name: FIND_PARTS_MODEL },
        },
      };

      const maskImageNodes: string[] = [];
      parts.forEach((part, index) => {
        const base = (index + 1) * 10;
        const clipId = String(base);
        const detectId = String(base + 1);
        const maskImgId = String(base + 2);

        graph[clipId] = {
          class_type: "CLIPTextEncode",
          inputs: {
            clip: ["2", 1],
            text: part.prompt ?? part.name,
          },
        };

        const positiveCoords = serializePoints(part.positivePoints, size);
        const negativeCoords = serializePoints(part.negativePoints, size);
        graph[detectId] = {
          class_type: "SAM3_Detect",
          inputs: {
            model: ["2", 0],
            image: ["1", 0],
            conditioning: [clipId, 0],
            threshold,
            refine_iterations: refineIterations,
            individual_masks: false,
            ...(positiveCoords !== undefined
              ? { positive_coords: positiveCoords }
              : {}),
            ...(negativeCoords !== undefined
              ? { negative_coords: negativeCoords }
              : {}),
          },
        };

        graph[maskImgId] = {
          class_type: "MaskToImage",
          inputs: { mask: [detectId, 0] },
        };
        maskImageNodes.push(maskImgId);
      });

      let finalImageNode = maskImageNodes[0]!;
      for (let i = 1; i < maskImageNodes.length; i++) {
        const batchId = `b${String(i)}`;
        graph[batchId] = {
          class_type: "ImageBatch",
          inputs: {
            image1: [finalImageNode, 0],
            image2: [maskImageNodes[i]!, 0],
          },
        };
        finalImageNode = batchId;
      }

      graph["99"] = {
        class_type: "SaveImage",
        inputs: {
          images: [finalImageNode, 0],
          filename_prefix: runPrefix,
        },
      };

      return graph;
    },
  });
}

export interface RawPartMask {
  readonly name: string;
  readonly rgba: Uint8Array;
}

/**
 * Assemble raw SAM 3.1 masks without filling in guesses.
 * Pixels claimed by 0 parts stay in `unclaimed`; pixels claimed by 2+ parts
 * stay in `ambiguous`; pairs with equal area are recorded in `sameAreaPairs`.
 */
export function assemblePartMasks(
  rawParts: readonly RawPartMask[],
  size: ImageSize,
  foregroundAlpha?: Uint8Array,
  sideConvention: PartSideConvention = PART_SIDE_CONVENTION,
): FindPartsAssembly {
  assertValidSize(size);
  const pixelCount = size.width * size.height;
  if (foregroundAlpha && foregroundAlpha.byteLength !== pixelCount) {
    throw new ImageHostError(
      "failed",
      "Foreground alpha length does not match picture dimensions",
    );
  }
  for (const part of rawParts) {
    if (part.rgba.byteLength !== pixelCount * 4) {
      throw new ImageHostError(
        "failed",
        `Raw mask buffer size mismatch for part ${part.name}`,
      );
    }
  }

  const foreground = new Uint8Array(pixelCount);
  let foregroundArea = 0;
  for (let i = 0; i < pixelCount; i++) {
    const isFg = foregroundAlpha ? foregroundAlpha[i]! > 15 : true;
    if (isFg) {
      foreground[i] = 1;
      foregroundArea++;
    }
  }

  const rawMasks = rawParts.map((part) => {
    const binary = new Uint8Array(pixelCount);
    let rawArea = 0;
    let fgArea = 0;
    for (let i = 0; i < pixelCount; i++) {
      if (part.rgba[i * 4]! >= 128) {
        binary[i] = 1;
        rawArea++;
        if (foreground[i] === 1) fgArea++;
      }
    }
    return { name: part.name, binary, rawArea, foregroundArea: fgArea };
  });

  const ownedMasks = rawParts.map(() => new Uint8Array(pixelCount));
  const ownedAreas = new Int32Array(rawParts.length);
  const unclaimedMask = new Uint8Array(pixelCount);
  const ambiguousMask = new Uint8Array(pixelCount);
  let unclaimedArea = 0;
  let ambiguousArea = 0;

  for (let i = 0; i < pixelCount; i++) {
    if (foreground[i] !== 1) continue;
    let claims = 0;
    let soleOwner = -1;
    for (let p = 0; p < rawMasks.length; p++) {
      if (rawMasks[p]!.binary[i] === 1) {
        claims++;
        soleOwner = p;
      }
    }
    if (claims === 0) {
      unclaimedMask[i] = 255;
      unclaimedArea++;
    } else if (claims === 1) {
      ownedMasks[soleOwner]![i] = 255;
      ownedAreas[soleOwner]!++;
    } else {
      ambiguousMask[i] = 255;
      ambiguousArea++;
    }
  }

  const sameAreaPairs: SameAreaPair[] = [];
  for (let a = 0; a < rawMasks.length; a++) {
    for (let b = a + 1; b < rawMasks.length; b++) {
      const partA = rawMasks[a]!;
      const partB = rawMasks[b]!;
      if (
        partA.foregroundArea > 0 &&
        partA.foregroundArea === partB.foregroundArea
      ) {
        let overlapArea = 0;
        for (let i = 0; i < pixelCount; i++) {
          if (
            foreground[i] === 1 &&
            partA.binary[i] === 1 &&
            partB.binary[i] === 1
          ) {
            overlapArea++;
          }
        }
        sameAreaPairs.push({
          parts: [partA.name, partB.name],
          area: partA.foregroundArea,
          overlapArea,
        });
      }
    }
  }

  const notFound: PartNotFound[] = [];
  const parts: PartMaskReport[] = rawMasks.map((entry, idx) => {
    const found = entry.foregroundArea > 0;
    if (!found) {
      notFound.push({
        name: entry.name,
        rawArea: entry.rawArea,
        foregroundArea: entry.foregroundArea,
      });
    }
    return {
      name: entry.name,
      rawArea: entry.rawArea,
      foregroundArea: entry.foregroundArea,
      ownedArea: ownedAreas[idx]!,
      found,
      mask: ownedMasks[idx]!,
    };
  });

  return {
    sideConvention,
    size,
    foregroundArea,
    parts,
    notFound,
    sameAreaPairs,
    unclaimed: { area: unclaimedArea, mask: unclaimedMask },
    ambiguous: { area: ambiguousArea, mask: ambiguousMask },
  };
}

export function parseFindPartsResult(
  result: ImageHostResult,
  input: Pick<
    FindPartsInput,
    "parts" | "picture" | "foregroundAlpha" | "sideConvention"
  >,
): FindPartsResult {
  const size = { width: input.picture.width, height: input.picture.height };
  if (result.pictures.length !== input.parts.length) {
    throw new ImageHostError(
      "failed",
      `Expected ${String(input.parts.length)} part masks, received ${String(result.pictures.length)}`,
    );
  }
  const rawParts: RawPartMask[] = input.parts.map((part, index) => {
    const picture = result.pictures[index];
    if (!picture) {
      throw new ImageHostError(
        "failed",
        `Missing mask output for part ${part.name}`,
      );
    }
    return { name: part.name, rgba: picture.rgba };
  });

  const assembly = assemblePartMasks(
    rawParts,
    size,
    input.foregroundAlpha,
    input.sideConvention ?? PART_SIDE_CONVENTION,
  );
  return {
    job: FIND_PARTS_JOB,
    promptId: result.promptId,
    clientId: result.clientId,
    ...assembly,
  };
}

export async function findParts(
  host: ImageHost,
  input: FindPartsInput,
  signal: AbortSignal,
  report?: ReportImageHostProgress,
): Promise<FindPartsResult> {
  signal.throwIfAborted();
  const job = await buildFindPartsJob(input);
  await ensureHostDependencies(host, findPartsRequirements, signal);
  const result = await host.run(job, signal, report);
  return parseFindPartsResult(result, input);
}
