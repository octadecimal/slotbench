import {
  defineImageHostJob,
  ImageHostError,
  type ImageHost,
  type ImageHostGraph,
  type ImageHostJob,
  type ImageHostPicture,
  type ImageHostRequirements,
  type ImageHostResult,
  type ReportImageHostProgress,
} from "@slotbench/image-host";
import { z } from "zod";
import {
  assertGeneratedSize,
  assertRgbaPicture,
  assertValidSeed,
  DEFAULT_MAX_FILE_BYTES,
  encodeModelPngOnBackdrop,
  ensureHostDependencies,
  type JobMetadata,
  type PixelPicture,
} from "./types.js";

export const REDRAW_NEUTRAL_JOB: JobMetadata<"redraw-neutral"> = Object.freeze({
  id: "redraw-neutral",
  version: 1,
});

export const REDRAW_NEUTRAL_DEFAULT_SEEDS: readonly [number, number] =
  Object.freeze([441101, 441102]);

export const REDRAW_NEUTRAL_MODELS = Object.freeze({
  checkpoint: "flux1-dev-fp8.safetensors",
  unet: "flux1-dev-kontext_fp8_scaled.safetensors",
});

export const redrawNeutralRequirements: ImageHostRequirements = Object.freeze({
  nodes: Object.freeze([
    "LoadImage",
    "CheckpointLoaderSimple",
    "UNETLoader",
    "CLIPTextEncode",
    "FluxGuidance",
    "VAEEncode",
    "ReferenceLatent",
    "EmptySD3LatentImage",
    "KSampler",
    "VAEDecode",
    "ImageBatch",
    "SaveImage",
  ]),
  menuChecks: Object.freeze([
    Object.freeze({
      node: "CheckpointLoaderSimple",
      input: "ckpt_name",
      value: REDRAW_NEUTRAL_MODELS.checkpoint,
      kind: "file" as const,
    }),
    Object.freeze({
      node: "UNETLoader",
      input: "unet_name",
      value: REDRAW_NEUTRAL_MODELS.unet,
      kind: "file" as const,
    }),
  ]),
  modelFiles: Object.freeze([
    Object.freeze({
      folder: "checkpoints",
      file: REDRAW_NEUTRAL_MODELS.checkpoint,
      node: "CheckpointLoaderSimple",
    }),
    Object.freeze({
      folder: "diffusion_models",
      file: REDRAW_NEUTRAL_MODELS.unet,
      node: "UNETLoader",
    }),
  ]),
});

const MovePartsSchema = z
  .array(z.string().trim().min(1).max(64))
  .min(1)
  .max(16);

export interface RedrawNeutralInput {
  readonly picture: PixelPicture;
  readonly moveParts: readonly string[];
  readonly seeds?: readonly [number, number];
  readonly promptSuffix?: string;
  readonly prefix?: string;
  readonly maxFileBytes?: number;
  readonly timeoutMs?: number;
}

export interface RedrawNeutralCandidate {
  readonly seed: number;
  readonly picture: ImageHostPicture;
}

export interface RedrawNeutralResult {
  readonly job: JobMetadata<"redraw-neutral">;
  readonly promptId: string;
  readonly clientId: string;
  readonly candidates: readonly [
    RedrawNeutralCandidate,
    RedrawNeutralCandidate,
  ];
}

const ARM_POSE_WORDS = new Set([
  "arm",
  "arms",
  "wing",
  "wings",
  "hand",
  "hands",
  "paw",
  "paws",
]);

const LEG_POSE_WORDS = new Set([
  "leg",
  "legs",
  "foot",
  "feet",
  "boot",
  "boots",
]);

const TAIL_POSE_WORDS = new Set(["tail", "tails"]);

function extractLowerWords(parts: readonly string[]): Set<string> {
  const words = new Set<string>();
  for (const part of parts) {
    for (const token of part.toLowerCase().split(/[^a-z0-9]+/)) {
      if (token.length > 0) words.add(token);
    }
  }
  return words;
}

function hasAnyWord(
  words: ReadonlySet<string>,
  targets: ReadonlySet<string>,
): boolean {
  for (const target of targets) {
    if (words.has(target)) return true;
  }
  return false;
}

export function buildRedrawNeutralPrompt(
  moveParts: readonly string[],
  promptSuffix?: string,
): string {
  const parts = MovePartsSchema.parse(moveParts);
  const words = extractLowerWords(parts);
  const sentences: string[] = [
    "Redraw this very same character in a full-body straight front view suitable as a rig reference.",
  ];
  if (hasAnyWord(words, ARM_POSE_WORDS)) {
    sentences.push(
      "Both arms are in a relaxed A pose, angled down and out from the shoulders with open space between each elbow and the torso, hands empty and fully visible.",
    );
  }
  if (hasAnyWord(words, LEG_POSE_WORDS)) {
    sentences.push("Both legs are separated with space between their feet.");
  }
  if (hasAnyWord(words, TAIL_POSE_WORDS)) {
    sentences.push("Place any tail out to one side clear of clothing.");
  }
  sentences.push(
    `Keep these moving parts clearly separated with open space between them and the torso: ${parts.join(", ")}.`,
    "Preserve the original expression, face markings, headwear, body proportions, clothing colors, belt, fabric trim, boots, and painterly lighting.",
    "Same character scale with a full silhouette and margins, uniform neutral gray backdrop.",
  );
  if (promptSuffix !== undefined && promptSuffix.trim() !== "") {
    sentences.push(promptSuffix.trim());
  }
  return sentences.join(" ");
}

export async function buildRedrawNeutralJob(
  input: RedrawNeutralInput,
): Promise<ImageHostJob> {
  assertRgbaPicture(input.picture, "redraw-neutral picture");
  const size = { width: input.picture.width, height: input.picture.height };
  assertGeneratedSize(size);
  const moveParts = MovePartsSchema.safeParse(input.moveParts);
  if (!moveParts.success) {
    throw new ImageHostError(
      "failed",
      "Redraw neutral requires at least one moving part name",
    );
  }
  const seeds = input.seeds ?? REDRAW_NEUTRAL_DEFAULT_SEEDS;
  assertValidSeed(seeds[0], "redraw seed 0");
  assertValidSeed(seeds[1], "redraw seed 1");
  if (seeds[0] === seeds[1]) {
    throw new ImageHostError("failed", "Redraw seeds must be distinct");
  }
  const prompt = buildRedrawNeutralPrompt(moveParts.data, input.promptSuffix);
  const maxFileBytes = input.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const [seedA, seedB] = seeds;
  const png = await encodeModelPngOnBackdrop(input.picture);

  return defineImageHostJob({
    prefix: input.prefix ?? "animatica_redraw",
    requirements: redrawNeutralRequirements,
    output: {
      node: "18",
      pictures: 2,
      format: "png",
      size,
      maxFileBytes,
    },
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    samplerNode: "6",
    uploads: [{ bytes: png, format: "png" }],
    graph: (runPrefix: string): ImageHostGraph => ({
      "1": {
        class_type: "CheckpointLoaderSimple",
        inputs: { ckpt_name: REDRAW_NEUTRAL_MODELS.checkpoint },
      },
      "2": {
        class_type: "CLIPTextEncode",
        inputs: { clip: ["1", 1], text: prompt },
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
        inputs: {
          width: size.width,
          height: size.height,
          batch_size: 1,
        },
      },
      "6": {
        class_type: "KSampler",
        inputs: {
          model: ["13", 0],
          positive: ["15", 0],
          negative: ["4", 0],
          latent_image: ["5", 0],
          seed: seedA,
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
      "9": {
        class_type: "LoadImage",
        inputs: { image: `${runPrefix}.png` },
      },
      "13": {
        class_type: "UNETLoader",
        inputs: {
          unet_name: REDRAW_NEUTRAL_MODELS.unet,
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
      "16": {
        class_type: "KSampler",
        inputs: {
          model: ["13", 0],
          positive: ["15", 0],
          negative: ["4", 0],
          latent_image: ["5", 0],
          seed: seedB,
          steps: 20,
          cfg: 1,
          sampler_name: "euler",
          scheduler: "simple",
          denoise: 1,
        },
      },
      "17": {
        class_type: "VAEDecode",
        inputs: { samples: ["16", 0], vae: ["1", 2] },
      },
      "19": {
        class_type: "ImageBatch",
        inputs: { image1: ["7", 0], image2: ["17", 0] },
      },
      "18": {
        class_type: "SaveImage",
        inputs: { images: ["19", 0], filename_prefix: runPrefix },
      },
    }),
  });
}

export function parseRedrawNeutralResult(
  result: ImageHostResult,
  input: Pick<RedrawNeutralInput, "seeds">,
): RedrawNeutralResult {
  const [seedA, seedB] = input.seeds ?? REDRAW_NEUTRAL_DEFAULT_SEEDS;
  if (result.pictures.length !== 2) {
    throw new ImageHostError(
      "failed",
      `Expected 2 redraw pictures, received ${String(result.pictures.length)}`,
    );
  }
  const first = result.pictures[0];
  const second = result.pictures[1];
  if (!first || !second) {
    throw new ImageHostError("failed", "Missing redraw picture output");
  }
  return {
    job: REDRAW_NEUTRAL_JOB,
    promptId: result.promptId,
    clientId: result.clientId,
    candidates: [
      { seed: seedA, picture: first },
      { seed: seedB, picture: second },
    ],
  };
}

export async function redrawNeutral(
  host: ImageHost,
  input: RedrawNeutralInput,
  signal: AbortSignal,
  report?: ReportImageHostProgress,
): Promise<RedrawNeutralResult> {
  signal.throwIfAborted();
  const job = await buildRedrawNeutralJob(input);
  await ensureHostDependencies(host, redrawNeutralRequirements, signal);
  const result = await host.run(job, signal, report);
  return parseRedrawNeutralResult(result, input);
}
