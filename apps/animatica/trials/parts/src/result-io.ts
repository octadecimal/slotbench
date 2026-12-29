import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import {
  ImageHostError,
  type ImageHostPicture,
  type ImageHostResult,
} from "@slotbench/image-host";
import {
  parseFindPartsResult,
  type FindPartsInput,
  type FindPartsResult,
} from "@slotbench/pictures";
import sharp from "sharp";
import { z } from "zod";
import {
  NativeSizeSchema,
  sha256File,
  toPosixRel,
  writeBytesAtomic,
  type NativeSize,
} from "./card-turn.js";
import type {
  CardJobSpec,
  StageAJobSpec,
  StageBComfyJobSpec,
} from "./fixed-set.js";
import { parseLlamaChatCompletionJoints } from "./joints.js";
import type { Point2D, Slice10BoneSpec } from "./kinds.js";

export const FindPartsSavedSchema = z.object({
  sideConvention: z.string(),
  size: NativeSizeSchema,
  foregroundArea: z.number().int().nonnegative(),
  parts: z.array(
    z.object({
      name: z.string(),
      state: z.enum(["found", "unclear", "missing"]),
      reasons: z.array(z.string()),
      rawArea: z.number().int().nonnegative(),
      claimedArea: z.number().int().nonnegative(),
      exclusiveArea: z.number().int().nonnegative(),
      claimedMaskRelPath: z.string(),
      claimedMaskSha256: z.string().regex(/^[0-9a-f]{64}$/),
      exclusiveMaskRelPath: z.string(),
      exclusiveMaskSha256: z.string().regex(/^[0-9a-f]{64}$/),
    }),
  ),
  overlaps: z.array(z.unknown()),
  duplicatePairs: z.array(z.unknown()),
  unclaimed: z.object({
    area: z.number().int().nonnegative(),
    maskRelPath: z.string(),
    maskSha256: z.string().regex(/^[0-9a-f]{64}$/),
  }),
});

export type SavedFindPartsFile = z.infer<typeof FindPartsSavedSchema>;

export const Slice10JointsSavedSchema = z.object({
  model: z.string(),
  seed: z.number().int(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  joints: z.record(z.string(), z.tuple([z.number(), z.number()])),
  rawJoints: z.record(z.string(), z.tuple([z.number(), z.number()])),
  tips: z.record(z.string(), z.tuple([z.number(), z.number()])).optional(),
});

export type SavedSlice10JointsFile = z.infer<typeof Slice10JointsSavedSchema>;

export async function verifyDecodedPngSize(
  input: string | Uint8Array,
  expectedWidth: number,
  expectedHeight: number,
): Promise<boolean> {
  try {
    const { info } = await sharp(input)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return (
      info.width === expectedWidth &&
      info.height === expectedHeight &&
      info.channels === 4
    );
  } catch {
    return false;
  }
}

export async function writeVerifiedPngAtomic(
  destPath: string,
  bytes: Uint8Array,
  expectedWidth: number,
  expectedHeight: number,
): Promise<void> {
  if (!(await verifyDecodedPngSize(bytes, expectedWidth, expectedHeight))) {
    throw new ImageHostError(
      "failed",
      `Decoded picture does not match expected ${String(expectedWidth)}x${String(expectedHeight)}`,
    );
  }
  mkdirSync(dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmpPath, bytes);
  if (!(await verifyDecodedPngSize(tmpPath, expectedWidth, expectedHeight))) {
    if (existsSync(tmpPath)) unlinkSync(tmpPath);
    throw new ImageHostError("failed", "Written temp picture failed decode");
  }
  renameSync(tmpPath, destPath);
}

async function encodeGrayscaleMaskPng(
  mask: Uint8Array,
  width: number,
  height: number,
): Promise<Buffer> {
  return sharp(mask, { raw: { width, height, channels: 1 } })
    .png()
    .toBuffer();
}

async function writeFindPartsResultAtomic(
  outputDir: string,
  destPath: string,
  parsed: FindPartsResult,
): Promise<{ outputFiles: Record<string, string> }> {
  const { width, height } = parsed.size;
  const stem = basename(destPath, extname(destPath));
  const masksDir = join(dirname(destPath), `${stem}-masks`);
  mkdirSync(masksDir, { recursive: true });

  const outputFiles: Record<string, string> = {};
  const savedParts: SavedFindPartsFile["parts"] = [];

  for (const part of parsed.parts) {
    const safeName = part.name.replace(/[^a-zA-Z0-9_-]/g, "_");
    const claimedPath = join(masksDir, `${safeName}-claimed.png`);
    const exclusivePath = join(masksDir, `${safeName}-exclusive.png`);

    await writeVerifiedPngAtomic(
      claimedPath,
      await encodeGrayscaleMaskPng(part.claimedMask, width, height),
      width,
      height,
    );
    const claimedRel = toPosixRel(outputDir, claimedPath);
    const claimedSha = sha256File(claimedPath);
    outputFiles[claimedRel] = claimedSha;

    await writeVerifiedPngAtomic(
      exclusivePath,
      await encodeGrayscaleMaskPng(part.exclusiveMask, width, height),
      width,
      height,
    );
    const exclusiveRel = toPosixRel(outputDir, exclusivePath);
    const exclusiveSha = sha256File(exclusivePath);
    outputFiles[exclusiveRel] = exclusiveSha;

    savedParts.push({
      name: part.name,
      state: part.state,
      reasons: [...part.reasons],
      rawArea: part.rawArea,
      claimedArea: part.claimedArea,
      exclusiveArea: part.exclusiveArea,
      claimedMaskRelPath: claimedRel,
      claimedMaskSha256: claimedSha,
      exclusiveMaskRelPath: exclusiveRel,
      exclusiveMaskSha256: exclusiveSha,
    });
  }

  const unclaimedPath = join(masksDir, "unclaimed.png");
  await writeVerifiedPngAtomic(
    unclaimedPath,
    await encodeGrayscaleMaskPng(parsed.unclaimed.mask, width, height),
    width,
    height,
  );
  const unclaimedRel = toPosixRel(outputDir, unclaimedPath);
  const unclaimedSha = sha256File(unclaimedPath);
  outputFiles[unclaimedRel] = unclaimedSha;

  writeBytesAtomic(
    destPath,
    JSON.stringify(
      {
        job: parsed.job,
        promptId: parsed.promptId,
        clientId: parsed.clientId,
        sideConvention: parsed.sideConvention,
        size: parsed.size,
        foregroundArea: parsed.foregroundArea,
        parts: savedParts,
        overlaps: parsed.overlaps,
        duplicatePairs: parsed.duplicatePairs,
        unclaimed: {
          area: parsed.unclaimed.area,
          maskRelPath: unclaimedRel,
          maskSha256: unclaimedSha,
        },
      },
      null,
      2,
    ),
  );
  return { outputFiles };
}

/**
 * Single parser + atomic writer for ComfyUI replies (normal runs AND recovery).
 */
export async function parseAndWriteComfyResult(params: {
  job: StageAJobSpec | StageBComfyJobSpec;
  result: ImageHostResult;
  outputDir: string;
  destPath: string;
  nativeSize: NativeSize;
  findPartsInput?: FindPartsInput;
}): Promise<{ outputFiles?: Record<string, string> }> {
  if (params.findPartsInput) {
    const parsedParts = parseFindPartsResult(
      params.result,
      params.findPartsInput,
    );
    return writeFindPartsResultAtomic(
      params.outputDir,
      params.destPath,
      parsedParts,
    );
  }
  const pic = params.result.pictures[0];
  if (!pic) {
    throw new ImageHostError(
      "failed",
      `Job ${params.job.jobId} returned no pictures`,
    );
  }
  await writeVerifiedPngAtomic(
    params.destPath,
    pic.bytes,
    params.nativeSize.width,
    params.nativeSize.height,
  );
  return {};
}

function toMutablePoints(
  rec: Readonly<Record<string, Point2D>>,
): Record<string, [number, number]> {
  const out: Record<string, [number, number]> = {};
  for (const [k, [x, y]] of Object.entries(rec)) out[k] = [x, y];
  return out;
}

/**
 * Save a raw ComfyUI reply (prompt metadata + per-file SHA-256 + PNG buffers) to disk
 * BEFORE parsing/writing final outputs, returning the SHA-256 of `meta.json` for verification.
 */
export function savePendingComfyReply(
  rawDirAbs: string,
  result: ImageHostResult,
): { metaSha256: string } {
  mkdirSync(rawDirAbs, { recursive: true });
  const files: Array<{
    filename: string;
    format: "png";
    file: string;
    sha256: string;
    width: number;
    height: number;
  }> = [];
  for (let i = 0; i < result.pictures.length; i++) {
    const pic = result.pictures[i]!;
    const file = `pic-${String(i)}.png`;
    const filePath = join(rawDirAbs, file);
    writeBytesAtomic(filePath, pic.bytes);
    files.push({
      filename: pic.filename,
      format: "png",
      file,
      sha256: sha256File(filePath),
      width: pic.size.width,
      height: pic.size.height,
    });
  }
  const metaPath = join(rawDirAbs, "meta.json");
  writeBytesAtomic(
    metaPath,
    JSON.stringify(
      {
        promptId: result.promptId,
        clientId: result.clientId,
        files,
      },
      null,
      2,
    ),
  );
  return { metaSha256: sha256File(metaPath) };
}

const PendingComfyMetaSchema = z.object({
  promptId: z.string(),
  clientId: z.string(),
  files: z.array(
    z.object({
      filename: z.string(),
      format: z.literal("png"),
      file: z.string(),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
      width: z.number().int().positive(),
      height: z.number().int().positive(),
    }),
  ),
});

export async function loadPendingComfyReply(
  rawDirAbs: string,
  expectedMetaSha256: string,
  expectedPromptId?: string,
): Promise<ImageHostResult | null> {
  const metaPath = join(rawDirAbs, "meta.json");
  if (!existsSync(metaPath)) return null;
  if (sha256File(metaPath) !== expectedMetaSha256) return null;
  try {
    const meta = PendingComfyMetaSchema.parse(
      JSON.parse(readFileSync(metaPath, "utf8")),
    );
    if (expectedPromptId && meta.promptId !== expectedPromptId) return null;
    const pictures: ImageHostPicture[] = [];
    for (const f of meta.files) {
      const p = join(rawDirAbs, f.file);
      if (!existsSync(p)) return null;
      if (sha256File(p) !== f.sha256) return null;
      const bytes = readFileSync(p);
      const decoded = await sharp(bytes)
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      pictures.push({
        filename: f.filename,
        format: "png",
        bytes,
        rgba: new Uint8Array(
          decoded.data.buffer,
          decoded.data.byteOffset,
          decoded.data.byteLength,
        ),
        size: { width: decoded.info.width, height: decoded.info.height },
      });
    }
    return {
      promptId: meta.promptId,
      clientId: meta.clientId,
      pictures,
    };
  } catch {
    return null;
  }
}

export function savePendingLlamaReply(
  rawAbsPath: string,
  rawText: string,
): { sha256: string } {
  writeBytesAtomic(rawAbsPath, rawText);
  return { sha256: sha256File(rawAbsPath) };
}

export function removePendingRawArtifact(absPath: string): void {
  if (existsSync(absPath)) {
    rmSync(absPath, { recursive: true, force: true });
  }
}

/**
 * Pure parse + validation for a llama-server joint reply (separated from disk write
 * so write errors never discard a valid saved reply).
 */
export function parseLlamaJointsReply(params: {
  responseBody: unknown;
  nativeSize: NativeSize;
  expectedNames: readonly string[];
  model: string;
  seed: number;
}): SavedSlice10JointsFile {
  const { parsed } = parseLlamaChatCompletionJoints({
    responseBody: params.responseBody,
    outputWidth: params.nativeSize.width,
    outputHeight: params.nativeSize.height,
    expectedNames: params.expectedNames,
  });
  return {
    model: params.model,
    seed: params.seed,
    width: params.nativeSize.width,
    height: params.nativeSize.height,
    joints: toMutablePoints(parsed.canonicalJoints),
    rawJoints: toMutablePoints(parsed.rawJoints),
    ...(Object.keys(parsed.tips).length > 0
      ? { tips: toMutablePoints(parsed.tips) }
      : {}),
  };
}

/**
 * Single parser + atomic writer for llama-server joint replies.
 */
export function parseAndWriteLlamaJointsResult(params: {
  responseBody: unknown;
  destPath: string;
  nativeSize: NativeSize;
  expectedNames: readonly string[];
  model: string;
  seed: number;
  writeFile?: (destPath: string, content: string) => void;
}): SavedSlice10JointsFile {
  const payload = parseLlamaJointsReply(params);
  const writer = params.writeFile ?? writeBytesAtomic;
  writer(params.destPath, JSON.stringify(payload, null, 2));
  return payload;
}

export async function verifyFindPartsOnDisk(
  outputDir: string,
  destPath: string,
  expectedSize?: NativeSize,
): Promise<
  | {
      valid: true;
      saved: SavedFindPartsFile;
      outputFiles: Record<string, string>;
    }
  | { valid: false; reason: string }
> {
  if (!existsSync(destPath)) {
    return { valid: false, reason: `missing find-parts file: ${destPath}` };
  }
  let saved: SavedFindPartsFile;
  try {
    saved = FindPartsSavedSchema.parse(
      JSON.parse(readFileSync(destPath, "utf8")),
    );
  } catch (err) {
    return {
      valid: false,
      reason: `invalid find-parts JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  const size = expectedSize ?? saved.size;
  if (saved.size.width !== size.width || saved.size.height !== size.height) {
    return { valid: false, reason: "find-parts output dimensions mismatch" };
  }
  const outputFiles: Record<string, string> = {};
  const maskChecks: Array<{ rel: string; sha: string }> = [
    { rel: saved.unclaimed.maskRelPath, sha: saved.unclaimed.maskSha256 },
    ...saved.parts.flatMap((p) => [
      { rel: p.claimedMaskRelPath, sha: p.claimedMaskSha256 },
      { rel: p.exclusiveMaskRelPath, sha: p.exclusiveMaskSha256 },
    ]),
  ];
  for (const m of maskChecks) {
    const abs = join(outputDir, m.rel);
    if (!existsSync(abs) || sha256File(abs) !== m.sha) {
      return {
        valid: false,
        reason: `find-parts mask missing or checksum mismatch: ${m.rel}`,
      };
    }
    if (!(await verifyDecodedPngSize(abs, size.width, size.height))) {
      return {
        valid: false,
        reason: `find-parts mask decode/size mismatch: ${m.rel}`,
      };
    }
    outputFiles[m.rel] = m.sha;
  }
  return { valid: true, saved, outputFiles };
}

export async function verifyOutputOnDisk(params: {
  job: CardJobSpec;
  outputDir: string;
  destPath: string;
  nativeSize: NativeSize;
  expectedSha256?: string;
  expectedOutputFiles?: Record<string, string>;
  expectedBones?: readonly Slice10BoneSpec[];
}): Promise<{
  valid: boolean;
  reason?: string;
  actualSha256: string | null;
  outputFiles?: Record<string, string>;
}> {
  if (!existsSync(params.destPath)) {
    return {
      valid: false,
      reason: `output file missing: ${params.job.outputRelPath}`,
      actualSha256: null,
    };
  }
  const actualSha = sha256File(params.destPath);
  if (params.expectedSha256 && actualSha !== params.expectedSha256) {
    return {
      valid: false,
      reason: `output checksum mismatch for ${params.job.outputRelPath}`,
      actualSha256: actualSha,
    };
  }
  if (params.job.outputRelPath.endsWith(".png")) {
    const ok = await verifyDecodedPngSize(
      params.destPath,
      params.nativeSize.width,
      params.nativeSize.height,
    );
    return ok
      ? { valid: true, actualSha256: actualSha }
      : {
          valid: false,
          reason: `output PNG failed decode or size mismatch (expected ${String(params.nativeSize.width)}x${String(params.nativeSize.height)})`,
          actualSha256: actualSha,
        };
  }
  if (params.job.backend === "llama") {
    try {
      const parsed = Slice10JointsSavedSchema.parse(
        JSON.parse(readFileSync(params.destPath, "utf8")),
      );
      if (
        parsed.width !== params.nativeSize.width ||
        parsed.height !== params.nativeSize.height
      ) {
        return {
          valid: false,
          reason: "joints output dimensions mismatch",
          actualSha256: actualSha,
        };
      }
      if (parsed.seed !== params.job.seed) {
        return {
          valid: false,
          reason: `joints output seed mismatch: file=${String(parsed.seed)}, expected=${String(params.job.seed)}`,
          actualSha256: actualSha,
        };
      }
      const expected = new Set(
        (params.expectedBones ?? params.job.bones).map((b) => b.name),
      );
      const actual = Object.keys(parsed.rawJoints);
      if (
        actual.length !== expected.size ||
        actual.some((n) => !expected.has(n))
      ) {
        return {
          valid: false,
          reason: "joints output bone set mismatch",
          actualSha256: actualSha,
        };
      }
      return { valid: true, actualSha256: actualSha };
    } catch {
      return {
        valid: false,
        reason: "joints output JSON invalid",
        actualSha256: actualSha,
      };
    }
  }
  if (
    params.job.kind === "find-parts-names" ||
    params.job.kind === "find-parts-points"
  ) {
    const chk = await verifyFindPartsOnDisk(
      params.outputDir,
      params.destPath,
      params.nativeSize,
    );
    if (!chk.valid) {
      return { valid: false, reason: chk.reason, actualSha256: actualSha };
    }
    if (params.expectedOutputFiles) {
      for (const [rel, sha] of Object.entries(params.expectedOutputFiles)) {
        const abs = join(params.outputDir, rel);
        if (!existsSync(abs) || sha256File(abs) !== sha) {
          return {
            valid: false,
            reason: `recorded output file missing or changed: ${rel}`,
            actualSha256: actualSha,
          };
        }
      }
    }
    return {
      valid: true,
      actualSha256: actualSha,
      outputFiles: chk.outputFiles,
    };
  }
  return { valid: true, actualSha256: actualSha };
}
