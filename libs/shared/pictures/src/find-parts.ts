import {
  backgroundRemovalRequirements,
  defineImageHostJob,
  ImageHostError,
  removeBackground,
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
  assertMaskPicture,
  assertPrefixWithSuffixes,
  assertRgbaPicture,
  assertValidSize,
  DEFAULT_MAX_FILE_BYTES,
  encodeModelPngOnBackdrop,
  ensureHostDependencies,
  type JobMetadata,
  type MaskPicture,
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
  readonly foregroundMask?: MaskPicture;
  readonly prefix?: string;
  readonly maxFileBytes?: number;
  readonly timeoutMs?: number;
}

export type PartState = "found" | "unclear" | "missing";

export interface PartMaskReport {
  readonly name: string;
  readonly state: PartState;
  readonly rawArea: number;
  readonly claimedArea: number;
  readonly exclusiveArea: number;
  readonly claimedMask: Uint8Array;
  readonly exclusiveMask: Uint8Array;
}

export interface PartOverlap {
  readonly parts: readonly [string, string];
  readonly sharedArea: number;
  readonly unionArea: number;
  readonly ratio: number;
  readonly duplicate: boolean;
}

export interface FindPartsAssembly {
  readonly sideConvention: PartSideConvention;
  readonly size: ImageSize;
  readonly foregroundArea: number;
  readonly parts: readonly PartMaskReport[];
  readonly overlaps: readonly PartOverlap[];
  readonly duplicatePairs: readonly PartOverlap[];
  readonly unclaimed: {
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
  if (input.foregroundMask) {
    assertMaskPicture(input.foregroundMask, "find-parts foregroundMask");
    if (
      input.foregroundMask.width !== input.picture.width ||
      input.foregroundMask.height !== input.picture.height
    ) {
      throw new ImageHostError(
        "failed",
        `Foreground mask dimensions (${String(input.foregroundMask.width)}x${String(input.foregroundMask.height)}) do not match picture dimensions (${String(input.picture.width)}x${String(input.picture.height)})`,
      );
    }
  }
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
  const prefix = input.prefix ?? "animatica_parts";
  if (!input.foregroundMask && !hasAnyTransparency(input.picture)) {
    assertPrefixWithSuffixes(prefix, ["_fg"]);
  }
  const png = await encodeModelPngOnBackdrop(input.picture);

  return defineImageHostJob({
    prefix,
    requirements: findPartsRequirements,
    output: {
      node: "99",
      pictures: parts.length,
      format: "png",
      size,
      maxFileBytes,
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
 * Assemble raw SAM 3.1 masks keeping every claim without guessing.
 * A pair is a duplicate when `sharedArea / unionArea >= 0.9`.
 * A part is `"unclear"` when it is in a duplicate pair or when its exclusive area is less than half of its claimed area.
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

  const claimedMasks = rawParts.map(() => new Uint8Array(pixelCount));
  const exclusiveMasks = rawParts.map(() => new Uint8Array(pixelCount));
  const rawAreas = new Int32Array(rawParts.length);
  const claimedAreas = new Int32Array(rawParts.length);
  const exclusiveAreas = new Int32Array(rawParts.length);

  for (let p = 0; p < rawParts.length; p++) {
    const rgba = rawParts[p]!.rgba;
    const claimed = claimedMasks[p]!;
    let rawArea = 0;
    let claimedArea = 0;
    for (let i = 0; i < pixelCount; i++) {
      if (rgba[i * 4]! >= 128) {
        rawArea++;
        if (foreground[i] === 1) {
          claimed[i] = 255;
          claimedArea++;
        }
      }
    }
    rawAreas[p] = rawArea;
    claimedAreas[p] = claimedArea;
  }

  const unclaimedMask = new Uint8Array(pixelCount);
  let unclaimedArea = 0;

  for (let i = 0; i < pixelCount; i++) {
    if (foreground[i] !== 1) continue;
    let claims = 0;
    let soleOwner = -1;
    for (let p = 0; p < rawParts.length; p++) {
      if (claimedMasks[p]![i] === 255) {
        claims++;
        soleOwner = p;
      }
    }
    if (claims === 0) {
      unclaimedMask[i] = 255;
      unclaimedArea++;
    } else if (claims === 1) {
      exclusiveMasks[soleOwner]![i] = 255;
      exclusiveAreas[soleOwner]!++;
    }
  }

  const overlaps: PartOverlap[] = [];
  const duplicatePairs: PartOverlap[] = [];
  const inDuplicate = new Set<number>();

  for (let a = 0; a < rawParts.length; a++) {
    for (let b = a + 1; b < rawParts.length; b++) {
      const maskA = claimedMasks[a]!;
      const maskB = claimedMasks[b]!;
      let sharedArea = 0;
      for (let i = 0; i < pixelCount; i++) {
        if (maskA[i] === 255 && maskB[i] === 255) {
          sharedArea++;
        }
      }
      if (sharedArea === 0) continue;
      const unionArea = claimedAreas[a]! + claimedAreas[b]! - sharedArea;
      const ratio = unionArea > 0 ? sharedArea / unionArea : 0;
      const duplicate = ratio >= 0.9;
      const overlap: PartOverlap = {
        parts: [rawParts[a]!.name, rawParts[b]!.name],
        sharedArea,
        unionArea,
        ratio,
        duplicate,
      };
      overlaps.push(overlap);
      if (duplicate) {
        duplicatePairs.push(overlap);
        inDuplicate.add(a);
        inDuplicate.add(b);
      }
    }
  }

  const parts: PartMaskReport[] = rawParts.map((part, idx) => {
    const claimedArea = claimedAreas[idx]!;
    const exclusiveArea = exclusiveAreas[idx]!;
    let state: PartState;
    if (claimedArea === 0) {
      state = "missing";
    } else if (inDuplicate.has(idx) || exclusiveArea * 2 < claimedArea) {
      state = "unclear";
    } else {
      state = "found";
    }
    return {
      name: part.name,
      state,
      rawArea: rawAreas[idx]!,
      claimedArea,
      exclusiveArea,
      claimedMask: claimedMasks[idx]!,
      exclusiveMask: exclusiveMasks[idx]!,
    };
  });

  return {
    sideConvention,
    size,
    foregroundArea,
    parts,
    overlaps,
    duplicatePairs,
    unclaimed: { area: unclaimedArea, mask: unclaimedMask },
  };
}

export function parseFindPartsResult(
  result: ImageHostResult,
  input: Pick<
    FindPartsInput,
    "parts" | "picture" | "foregroundMask" | "sideConvention"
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

  let foregroundAlpha: Uint8Array;
  if (input.foregroundMask) {
    assertMaskPicture(input.foregroundMask, "find-parts foregroundMask");
    if (
      input.foregroundMask.width !== size.width ||
      input.foregroundMask.height !== size.height
    ) {
      throw new ImageHostError(
        "failed",
        "Foreground mask dimensions do not match picture dimensions",
      );
    }
    foregroundAlpha = input.foregroundMask.data;
  } else if (hasAnyTransparency(input.picture)) {
    foregroundAlpha = new Uint8Array(size.width * size.height);
    for (let i = 0; i < foregroundAlpha.length; i++) {
      foregroundAlpha[i] = input.picture.data[i * 4 + 3]!;
    }
  } else {
    throw new ImageHostError(
      "failed",
      "Opaque picture requires a foregroundMask",
    );
  }

  const assembly = assemblePartMasks(
    rawParts,
    size,
    foregroundAlpha,
    input.sideConvention ?? PART_SIDE_CONVENTION,
  );
  return {
    job: FIND_PARTS_JOB,
    promptId: result.promptId,
    clientId: result.clientId,
    ...assembly,
  };
}

function hasAnyTransparency(picture: PixelPicture): boolean {
  for (let i = 3; i < picture.data.byteLength; i += 4) {
    if (picture.data[i]! < 255) return true;
  }
  return false;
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

  let foregroundMask = input.foregroundMask;
  if (!foregroundMask) {
    const { width, height, data } = input.picture;
    if (hasAnyTransparency(input.picture)) {
      const alpha = new Uint8Array(width * height);
      for (let i = 0; i < alpha.length; i++) {
        alpha[i] = data[i * 4 + 3]!;
      }
      foregroundMask = { width, height, data: alpha };
    } else {
      await ensureHostDependencies(host, backgroundRemovalRequirements, signal);
      const cutout = await removeBackground(
        host,
        {
          rgba: data,
          size: { width, height },
          prefix: `${input.prefix ?? "animatica_parts"}_fg`,
          ...(input.maxFileBytes !== undefined
            ? { maxFileBytes: input.maxFileBytes }
            : {}),
          ...(input.timeoutMs !== undefined
            ? { timeoutMs: input.timeoutMs }
            : {}),
        },
        signal,
        report,
      );
      foregroundMask = { width, height, data: cutout.alpha };
    }
  }

  const result = await host.run(job, signal, report);
  return parseFindPartsResult(result, {
    ...input,
    foregroundMask,
  });
}
