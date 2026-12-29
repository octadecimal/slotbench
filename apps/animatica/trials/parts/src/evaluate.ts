import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Rig } from "@slotbench/motion";
import { buildRig } from "@slotbench/motion/build";
import type { VariantRef } from "@slotbench/scene";
import sharp from "sharp";
import { z } from "zod";
import {
  computeInputChecksums,
  loadManifest,
  resolveAcceptedFinished,
  sameStringRecord,
  sha256File,
  stageAAuthorizedTarget,
  writeBytesAtomic,
  type NativeSize,
  type RunnerManifest,
  type RunnerManifestEntry,
} from "./card-turn.js";
import { prepareComfyJob } from "./comfy-requests.js";
import {
  buildStageBJobs,
  DEFAULT_CUTTING_WAY,
  TWELVE_CHARACTERS,
  type CharacterDef,
  type CuttingWay,
  type StageBJobSpec,
} from "./fixed-set.js";
import { checkSoftJointGaps, type RgbaPicture } from "./gaps.js";
import { computeLlamaJointsRequestHash } from "./joints.js";
import {
  CHARACTER_KINDS,
  isDecisionJoint,
  normalizeJointMap,
  normalizePartId,
  type CharacterKind,
  type Point2D,
} from "./kinds.js";
import {
  readAndVerifyMarksFile,
  validateMarksOrderBatch,
  type HandMarksFile,
  type VerifiedMarksReadResult,
} from "./marks.js";
import {
  compositePartsOver,
  evaluateWholePicture,
  measureBodyStumps,
  measureJointErrors,
  measureLeftRightSwapped,
  measurePartsMissed,
  measureRestDifference,
  measureUnclaimedShare,
  measureWrongPartShare,
  mergePropIntoCarryingArm,
  rasterizePolygon,
  REFIT_JOINT_LIMIT,
  SEAM_BAND_PX,
  VisualLookVerdictSchema,
  type VisualLookVerdict,
} from "./measurements.js";
import {
  deriveRefitLimit,
  evaluateRefitPair,
  EXPECTED_REFIT_PAIR_IDS,
  extractVisibleMaskAndRect,
  moveJointsByOutlineRect,
  type OutlineSource,
  type RefitPairEvaluation,
} from "./refit.js";
import {
  FindPartsSavedSchema,
  Slice10JointsSavedSchema,
  verifyDecodedPngSize,
  verifyOutputOnDisk,
  type SavedFindPartsFile,
  type SavedSlice10JointsFile,
} from "./result-io.js";
import { FIXED_RIGBUILD_OPTIONS, tryBuildRigFromDir } from "./rigbuild.js";

export type EvidenceRowStatus =
  "pass" | "fail" | "can't be measured" | "not measured";

export type EvidenceRow = {
  rowId: string;
  characterId: string;
  characterKind?: CharacterKind;
  cuttingWay?: CuttingWay;
  subject: string;
  measurement: string;
  value: number | string | boolean | null;
  limit: string;
  status: EvidenceRowStatus;
  reason?: string;
  details?: Record<string, unknown>;
};

export type KindDecisionResult = {
  kind: CharacterKind;
  passedCount: number;
  totalCount: number;
  autoCutApproved: boolean | null;
  rule: string | null;
  status: "pass" | "fail";
  limit: string;
};

export type MethodKindSummary = {
  passingPictures: number;
  totalPictures: number;
  totalCorrections: number;
};

export type BetterWayChoice = {
  kind: CharacterKind;
  winner: "trial" | "slice9-names" | "slice9-points";
  reason: string;
  trial: MethodKindSummary;
  slice9Names: MethodKindSummary;
  slice9Points: MethodKindSummary;
};

export type TrialEvidence = {
  outputDir: string;
  generatedAt: string;
  cuttingWay: CuttingWay;
  status: "complete" | "incomplete";
  allMeasuredPassed: boolean;
  summary: {
    totalRows: number;
    measuredRows: number;
    passedRows: number;
    failedRows: number;
    cantBeMeasuredRows: number;
    notMeasuredRows: number;
  };
  rows: EvidenceRow[];
};

export type EvaluateOptions = {
  characterId?: string;
  stepDeg?: number;
  seamBandPx?: number;
  nowMs?: number;
};

const CorrectionsSchema = z
  .object({
    correctionCount: z.number().int().nonnegative(),
  })
  .strict();

export const UPRIGHT_AUTO_CUT_MIN_PASS = 12;

/**
 * Pure per-kind decision rule (Point 6):
 * - `upright`: automatic cutting passes when at least 12 of 16 pictures pass.
 * - `bird` and `four-legs`: recorded counts only, no pass/fail rule.
 */
export function evaluateKindDecisions(
  countsByKind: Readonly<
    Record<CharacterKind, { passedCount: number; totalCount: number }>
  >,
): Record<CharacterKind, KindDecisionResult> {
  const upright = countsByKind.upright;
  const uprightApproved = upright.passedCount >= UPRIGHT_AUTO_CUT_MIN_PASS;
  const bird = countsByKind.bird;
  const fourLegs = countsByKind["four-legs"];

  return {
    upright: {
      kind: "upright",
      passedCount: upright.passedCount,
      totalCount: upright.totalCount,
      autoCutApproved: uprightApproved,
      rule: `>= ${String(UPRIGHT_AUTO_CUT_MIN_PASS)} of ${String(upright.totalCount)}`,
      status: uprightApproved ? "pass" : "fail",
      limit: `>= ${String(UPRIGHT_AUTO_CUT_MIN_PASS)} of ${String(upright.totalCount)}`,
    },
    bird: {
      kind: "bird",
      passedCount: bird.passedCount,
      totalCount: bird.totalCount,
      autoCutApproved: null,
      rule: null,
      status: "pass",
      limit: "count only (no rule)",
    },
    "four-legs": {
      kind: "four-legs",
      passedCount: fourLegs.passedCount,
      totalCount: fourLegs.totalCount,
      autoCutApproved: null,
      rule: null,
      status: "pass",
      limit: "count only (no rule)",
    },
  };
}

/**
 * Pure per-kind winner between the trial's method and Slice 9 (Point 7):
 * 1. More passing pictures wins.
 * 2. Equal passing pictures -> fewer total corrections wins.
 * 3. Still equal -> the trial's method (`"trial"`) wins.
 */
export function chooseBetterMethodForKind(params: {
  kind: CharacterKind;
  trial: MethodKindSummary;
  slice9Names: MethodKindSummary;
  slice9Points: MethodKindSummary;
}): BetterWayChoice {
  const candidates: Array<{
    name: "trial" | "slice9-names" | "slice9-points";
    summary: MethodKindSummary;
    tieRank: number;
  }> = [
    { name: "trial", summary: params.trial, tieRank: 0 },
    { name: "slice9-points", summary: params.slice9Points, tieRank: 1 },
    { name: "slice9-names", summary: params.slice9Names, tieRank: 2 },
  ];

  candidates.sort((a, b) => {
    if (b.summary.passingPictures !== a.summary.passingPictures) {
      return b.summary.passingPictures - a.summary.passingPictures;
    }
    if (a.summary.totalCorrections !== b.summary.totalCorrections) {
      return a.summary.totalCorrections - b.summary.totalCorrections;
    }
    return a.tieRank - b.tieRank;
  });

  const best = candidates[0]!;
  const second = candidates[1]!;
  let reason: string;
  if (best.summary.passingPictures !== second.summary.passingPictures) {
    reason = `more passing pictures (${String(best.summary.passingPictures)} vs ${String(second.summary.passingPictures)})`;
  } else if (
    best.summary.totalCorrections !== second.summary.totalCorrections
  ) {
    reason = `tied on passing pictures (${String(best.summary.passingPictures)}), fewer corrections (${String(best.summary.totalCorrections)} vs ${String(second.summary.totalCorrections)})`;
  } else {
    reason = `tied on passing pictures (${String(best.summary.passingPictures)}) and corrections (${String(best.summary.totalCorrections)}); trial method wins ties`;
  }

  return {
    kind: params.kind,
    winner: best.name,
    reason,
    trial: params.trial,
    slice9Names: params.slice9Names,
    slice9Points: params.slice9Points,
  };
}

type VerifiedArtifact =
  | {
      ok: true;
      absPath: string;
      relPath: string;
      entry: RunnerManifestEntry;
      nativeSize: NativeSize;
      sha256: string;
    }
  | { ok: false; reason: string };

/**
 * Single door for all files opened by the evaluator (Point 5).
 * Nothing outside `EvidenceDoor` reads from disk:
 * - Requires a valid `manifest.json` and `accepted.json`.
 * - Verifies every job artifact by manifest record, input checksums, recomputed requestHash,
 *   output SHA-256, decoded native dimensions, and (for find-parts) every mask file on disk.
 */
class EvidenceDoor {
  private readonly jobById: Map<string, StageBJobSpec>;
  private readonly artifactCache = new Map<string, VerifiedArtifact>();

  constructor(
    readonly outputDir: string,
    readonly manifest: RunnerManifest,
    readonly accepted: Readonly<Record<string, string>>,
    private readonly nowMs: number,
    characterId?: string,
  ) {
    const stageBJobs = buildStageBJobs(accepted, characterId);
    this.jobById = new Map(stageBJobs.map((j) => [j.jobId, j]));
  }

  static open(
    outputDir: string,
    options: { characterId?: string; nowMs?: number } = {},
  ): { ok: true; door: EvidenceDoor } | { ok: false; reason: string } {
    if (!existsSync(outputDir)) {
      return {
        ok: false,
        reason: `output directory does not exist: ${outputDir}`,
      };
    }
    const manifestPath = join(outputDir, "manifest.json");
    if (!existsSync(manifestPath)) {
      return {
        ok: false,
        reason: `missing required manifest.json at ${manifestPath}`,
      };
    }
    let manifest: RunnerManifest;
    try {
      manifest = loadManifest(manifestPath);
    } catch (err) {
      return {
        ok: false,
        reason: `invalid manifest.json: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    let accepted: Record<string, string>;
    try {
      accepted = resolveAcceptedFinished(
        outputDir,
        options.characterId ? [options.characterId] : undefined,
      );
    } catch (err) {
      return {
        ok: false,
        reason: `invalid accepted.json: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    return {
      ok: true,
      door: new EvidenceDoor(
        outputDir,
        manifest,
        accepted,
        options.nowMs ?? Date.now(),
        options.characterId,
      ),
    };
  }

  async getAcceptedFinished(ch: CharacterDef): Promise<VerifiedArtifact> {
    const relPath = this.accepted[ch.id];
    if (!relPath) {
      return { ok: false, reason: `no accepted finished picture for ${ch.id}` };
    }
    const attempt: 1 | 2 = relPath.endsWith("finished-retry-1.png") ? 2 : 1;
    const { jobId } = stageAAuthorizedTarget(ch, attempt);
    const entry = this.manifest.entries[jobId];
    if (entry?.status !== "completed" || !entry.sha256) {
      return {
        ok: false,
        reason: `accepted finished job ${jobId} is not completed in manifest.json`,
      };
    }
    const absPath = join(this.outputDir, relPath);
    if (!existsSync(absPath)) {
      return { ok: false, reason: `missing accepted finished file ${relPath}` };
    }
    const actualSha = sha256File(absPath);
    if (actualSha !== entry.sha256) {
      return {
        ok: false,
        reason: `checksum mismatch for ${relPath}: disk=${actualSha}, manifest=${entry.sha256}`,
      };
    }
    try {
      const meta = await sharp(absPath).metadata();
      if (!meta.width || !meta.height) {
        return { ok: false, reason: `unreadable dimensions for ${relPath}` };
      }
      const nativeSize = entry.nativeSize ?? {
        width: meta.width,
        height: meta.height,
      };
      if (
        !(await verifyDecodedPngSize(
          absPath,
          nativeSize.width,
          nativeSize.height,
        ))
      ) {
        return {
          ok: false,
          reason: `decoded size mismatch for ${relPath} (expected ${String(nativeSize.width)}x${String(nativeSize.height)})`,
        };
      }
      return {
        ok: true,
        absPath,
        relPath,
        entry,
        nativeSize,
        sha256: actualSha,
      };
    } catch (err) {
      return {
        ok: false,
        reason: `unreadable ${relPath}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  async getJobArtifact(
    jobId: string,
    expectedNativeSize?: NativeSize,
  ): Promise<VerifiedArtifact> {
    const cacheKey = expectedNativeSize
      ? `${jobId}@${String(expectedNativeSize.width)}x${String(expectedNativeSize.height)}`
      : jobId;
    const cached = this.artifactCache.get(cacheKey);
    if (cached) return cached;

    const result = await this.verifyJobArtifact(jobId, expectedNativeSize);
    this.artifactCache.set(cacheKey, result);
    return result;
  }

  private async verifyJobArtifact(
    jobId: string,
    expectedNativeSize?: NativeSize,
  ): Promise<VerifiedArtifact> {
    const job = this.jobById.get(jobId);
    if (!job) {
      return { ok: false, reason: `unknown jobId ${jobId}` };
    }
    const entry = this.manifest.entries[jobId];
    if (entry?.status !== "completed") {
      return {
        ok: false,
        reason: `job ${jobId} is not completed in manifest.json (status: ${entry?.status ?? "missing"})`,
      };
    }
    if (entry.outputPath !== job.outputRelPath) {
      return {
        ok: false,
        reason: `manifest outputPath mismatch for ${jobId}: got "${entry.outputPath}", expected "${job.outputRelPath}"`,
      };
    }
    if (!entry.sha256) {
      return { ok: false, reason: `manifest entry ${jobId} missing sha256` };
    }
    if (!entry.nativeSize) {
      return {
        ok: false,
        reason: `manifest entry ${jobId} missing nativeSize`,
      };
    }
    if (
      expectedNativeSize &&
      (entry.nativeSize.width !== expectedNativeSize.width ||
        entry.nativeSize.height !== expectedNativeSize.height)
    ) {
      return {
        ok: false,
        reason: `native size mismatch for ${jobId}: manifest=${String(entry.nativeSize.width)}x${String(entry.nativeSize.height)}, expected=${String(expectedNativeSize.width)}x${String(expectedNativeSize.height)}`,
      };
    }

    const missingInput = job.requiredInputs.find(
      (rel) => !existsSync(join(this.outputDir, rel)),
    );
    if (missingInput) {
      return {
        ok: false,
        reason: `required input missing for ${jobId}: ${missingInput}`,
      };
    }

    const currentInputChecksums = computeInputChecksums(
      this.outputDir,
      job.requiredInputs,
    );
    if (!entry.inputChecksums) {
      return {
        ok: false,
        reason: `manifest entry ${jobId} missing inputChecksums`,
      };
    }
    const inputCheck = sameStringRecord(
      entry.inputChecksums,
      currentInputChecksums,
    );
    if (!inputCheck.equal) {
      return {
        ok: false,
        reason: `input checksum changed for ${jobId}: ${inputCheck.diffKey ?? "mismatch"}`,
      };
    }

    if (!entry.requestHash) {
      return {
        ok: false,
        reason: `manifest entry ${jobId} missing requestHash`,
      };
    }
    try {
      let expectedRequestHash: string;
      if (job.backend === "comfy") {
        const prepared = await prepareComfyJob({
          job,
          outputDir: this.outputDir,
          attemptPrefix: entry.pendingPrefix ?? "verify-",
          editOutputSize: entry.nativeSize.width,
        });
        if (
          prepared.nativeSize.width !== entry.nativeSize.width ||
          prepared.nativeSize.height !== entry.nativeSize.height
        ) {
          return {
            ok: false,
            reason: `prepared native size mismatch for ${jobId}: expected ${String(prepared.nativeSize.width)}x${String(prepared.nativeSize.height)}, manifest=${String(entry.nativeSize.width)}x${String(entry.nativeSize.height)}`,
          };
        }
        expectedRequestHash = prepared.requestHash;
      } else {
        const inputMeta = await sharp(
          join(this.outputDir, job.inputRelPath),
        ).metadata();
        if (
          inputMeta.width !== entry.nativeSize.width ||
          inputMeta.height !== entry.nativeSize.height
        ) {
          return {
            ok: false,
            reason: `input image size mismatch for ${jobId}`,
          };
        }
        const savedModel = this.readJsonRaw(
          join(this.outputDir, job.outputRelPath),
        );
        const parsedModel = Slice10JointsSavedSchema.safeParse(savedModel);
        const model = parsedModel.success ? parsedModel.data.model : undefined;
        expectedRequestHash = computeLlamaJointsRequestHash({
          characterName: job.character.name,
          characterKind: job.character.kind,
          bones: job.bones,
          seed: job.seed,
          nativeSize: entry.nativeSize,
          ...(model ? { model } : {}),
        });
      }
      if (expectedRequestHash !== entry.requestHash) {
        return {
          ok: false,
          reason: `requestHash mismatch for ${jobId} (manifest does not match current inputs/prompt/seed)`,
        };
      }
    } catch (err) {
      return {
        ok: false,
        reason: `could not verify request for ${jobId}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    const absPath = join(this.outputDir, job.outputRelPath);
    const diskCheck = await verifyOutputOnDisk({
      job,
      outputDir: this.outputDir,
      destPath: absPath,
      nativeSize: entry.nativeSize,
      expectedSha256: entry.sha256,
      ...(entry.outputFiles ? { expectedOutputFiles: entry.outputFiles } : {}),
    });
    if (!diskCheck.valid) {
      return {
        ok: false,
        reason: diskCheck.reason ?? `output verification failed for ${jobId}`,
      };
    }

    return {
      ok: true,
      absPath,
      relPath: job.outputRelPath,
      entry,
      nativeSize: entry.nativeSize,
      sha256: entry.sha256,
    };
  }

  getEarliestCompletedIso(jobIds: readonly string[]): string | undefined {
    let earliestMs = Number.POSITIVE_INFINITY;
    let earliestIso: string | undefined;
    for (const id of jobIds) {
      const entry = this.manifest.entries[id];
      if (entry?.status !== "completed") continue;
      const ms = Date.parse(entry.completedAt);
      if (!Number.isNaN(ms) && ms < earliestMs) {
        earliestMs = ms;
        earliestIso = entry.completedAt;
      }
    }
    return earliestIso;
  }

  async readMarks(params: {
    marksRelPath: string;
    expectedCharacterId: string;
    expectedKind: CharacterKind;
    expectedMode: "full" | "joints-only";
    expectedImageRelPath: string;
    requireTail: boolean;
    requireProp: boolean;
    poseCompletedAt?: string;
    earliestMethodCompletedAt?: string;
  }): Promise<VerifiedMarksReadResult> {
    return readAndVerifyMarksFile({
      baseDir: this.outputDir,
      marksRelPath: params.marksRelPath,
      expectedCharacterId: params.expectedCharacterId,
      expectedKind: params.expectedKind,
      expectedMode: params.expectedMode,
      expectedImageRelPath: params.expectedImageRelPath,
      requireTail: params.requireTail,
      requireProp: params.requireProp,
      ...(params.poseCompletedAt
        ? { expectedNotBeforeIso: params.poseCompletedAt }
        : {}),
      ...(params.earliestMethodCompletedAt
        ? { expectedNotAfterIso: params.earliestMethodCompletedAt }
        : {}),
      nowMs: this.nowMs,
    });
  }

  readLookVerdict(
    cutRel: string,
    expectedPoseSha256: string,
  ): { ok: true; verdict: VisualLookVerdict } | { ok: false; reason: string } {
    const verdictPath = join(this.outputDir, cutRel, "look-verdict.json");
    if (!existsSync(verdictPath)) {
      return {
        ok: false,
        reason: "not looked at yet (missing look-verdict.json)",
      };
    }
    try {
      const raw: unknown = JSON.parse(readFileSync(verdictPath, "utf8"));
      const parsed = VisualLookVerdictSchema.safeParse(raw);
      if (!parsed.success) {
        return {
          ok: false,
          reason: `invalid look-verdict.json: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
        };
      }
      if (parsed.data.imageSha256 !== expectedPoseSha256) {
        return {
          ok: false,
          reason: `look-verdict.json imageSha256 mismatch (got ${parsed.data.imageSha256}, expected ${expectedPoseSha256})`,
        };
      }
      return { ok: true, verdict: parsed.data };
    } catch (err) {
      return {
        ok: false,
        reason: `unreadable look-verdict.json: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  readCorrections(
    cutRel: string,
    fileName = "corrections.json",
  ): { ok: true; correctionCount: number } | { ok: false; reason: string } {
    const corrPath = join(this.outputDir, cutRel, fileName);
    if (!existsSync(corrPath)) return { ok: true, correctionCount: 0 };
    try {
      const parsed = CorrectionsSchema.parse(
        JSON.parse(readFileSync(corrPath, "utf8")),
      );
      return { ok: true, correctionCount: parsed.correctionCount };
    } catch (err) {
      return {
        ok: false,
        reason: `invalid ${cutRel}/${fileName}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  readJsonRaw(absPath: string): unknown {
    return JSON.parse(readFileSync(absPath, "utf8"));
  }

  readVerifiedSlice10Joints(
    artifact: Extract<VerifiedArtifact, { ok: true }>,
  ): SavedSlice10JointsFile {
    return Slice10JointsSavedSchema.parse(this.readJsonRaw(artifact.absPath));
  }

  readVerifiedFindParts(
    artifact: Extract<VerifiedArtifact, { ok: true }>,
  ): SavedFindPartsFile {
    return FindPartsSavedSchema.parse(this.readJsonRaw(artifact.absPath));
  }

  async loadRgbaPicture(absPath: string): Promise<RgbaPicture> {
    const { data, info } = await sharp(absPath)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return {
      width: info.width,
      height: info.height,
      data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    };
  }

  async loadOutlineSource(absPath: string): Promise<OutlineSource> {
    const pic = await this.loadRgbaPicture(absPath);
    let hasAlpha = false;
    for (let i = 3; i < pic.data.length; i += 4) {
      if ((pic.data[i] ?? 255) < 255) {
        hasAlpha = true;
        break;
      }
    }
    return {
      width: pic.width,
      height: pic.height,
      data: pic.data,
      format: hasAlpha ? "rgba" : "grayscale",
    };
  }

  async loadMaskedPartRgba(
    maskRelPath: string,
    cutout: RgbaPicture,
  ): Promise<Uint8Array> {
    const maskPic = await this.loadRgbaPicture(
      join(this.outputDir, maskRelPath),
    );
    const out = new Uint8Array(cutout.width * cutout.height * 4);
    for (let i = 0; i < cutout.width * cutout.height; i++) {
      const mVal = maskPic.data[i * 4] ?? 0;
      const ca = cutout.data[i * 4 + 3] ?? 0;
      if (mVal > 24 && ca > 24) {
        out[i * 4] = cutout.data[i * 4] ?? 0;
        out[i * 4 + 1] = cutout.data[i * 4 + 1] ?? 0;
        out[i * 4 + 2] = cutout.data[i * 4 + 2] ?? 0;
        out[i * 4 + 3] = ca;
      }
    }
    return out;
  }

  writeEvidence(evidence: TrialEvidence): void {
    writeBytesAtomic(
      join(this.outputDir, "evidence.json"),
      JSON.stringify(evidence, null, 2),
    );
  }
}

function makeVariant(id: string, width: number, height: number): VariantRef {
  const safeId = id
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^[^a-zA-Z0-9]+/, "v");
  return {
    id: safeId,
    assetId: `${safeId}-asset`,
    sourceId: `${safeId}-src`,
    crop: {
      source: { width, height },
      region: { x: 0, y: 0, width, height },
      output: { width, height },
    },
    pivot: { x: Math.round(width / 2), y: Math.round(height / 2) },
  };
}

function buildCutoutRgba(
  picture: RgbaPicture,
  outline: OutlineSource,
): RgbaPicture {
  const { mask } = extractVisibleMaskAndRect(outline);
  const data = new Uint8Array(picture.data);
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) data[i * 4 + 3] = 0;
  }
  return { width: picture.width, height: picture.height, data };
}

function buildBonesFromJoints(params: {
  character: CharacterDef;
  width: number;
  height: number;
  rect: { x: number; y: number; width: number; height: number };
  joints: Readonly<Record<string, Point2D>>;
  includeTail: boolean;
}) {
  const { character, width, height, rect } = params;
  const norm = normalizeJointMap(params.joints);
  const [leftId, rightId] = CHARACTER_KINDS[character.kind].limbPair;

  const feet: Point2D = norm["feet"] ?? [
    Math.round(rect.x + rect.width / 2),
    Math.max(0, Math.min(height - 1, rect.y + rect.height - 2)),
  ];
  const neck: Point2D = norm["neck"] ?? [
    feet[0],
    Math.round(rect.y + rect.height * 0.25),
  ];
  const leftSh: Point2D = norm["left-shoulder"] ?? [
    Math.round(rect.x + rect.width * 0.3),
    Math.round(rect.y + rect.height * 0.4),
  ];
  const rightSh: Point2D = norm["right-shoulder"] ?? [
    Math.round(rect.x + rect.width * 0.7),
    Math.round(rect.y + rect.height * 0.4),
  ];

  const allJoints: Record<string, Point2D> = {
    feet,
    neck,
    "left-shoulder": leftSh,
    "right-shoulder": rightSh,
  };
  const clampX = (x: number) => Math.max(0, Math.min(width - 1, Math.round(x)));
  const clampY = (y: number) =>
    Math.max(0, Math.min(height - 1, Math.round(y)));

  const bones: Array<{
    id: string;
    name: string;
    joint: { x: number; y: number };
    tip: { x: number; y: number };
    parentId?: string;
  }> = [
    {
      id: "body",
      name: "Body",
      joint: { x: feet[0], y: feet[1] },
      tip: { x: neck[0], y: neck[1] },
    },
    {
      id: "head",
      name: "Head",
      joint: { x: neck[0], y: neck[1] },
      tip: { x: neck[0], y: clampY(rect.y + 2) },
      parentId: "body",
    },
    {
      id: leftId,
      name:
        CHARACTER_KINDS[character.kind].bones.find((b) => b.id === leftId)
          ?.promptName ?? leftId,
      joint: { x: leftSh[0], y: leftSh[1] },
      tip: { x: clampX(rect.x + 2), y: leftSh[1] },
      parentId: "body",
    },
    {
      id: rightId,
      name:
        CHARACTER_KINDS[character.kind].bones.find((b) => b.id === rightId)
          ?.promptName ?? rightId,
      joint: { x: rightSh[0], y: rightSh[1] },
      tip: { x: clampX(rect.x + rect.width - 2), y: rightSh[1] },
      parentId: "body",
    },
  ];

  if (params.includeTail && character.hasTail && norm["tail-root"]) {
    const tr = norm["tail-root"];
    allJoints["tail-root"] = tr;
    bones.push({
      id: "tail",
      name: "Tail",
      joint: { x: tr[0], y: tr[1] },
      tip: {
        x: clampX(tr[0] + rect.width * 0.2),
        y: clampY(tr[1] + rect.height * 0.1),
      },
      parentId: "body",
    });
  }

  return { bones, allJoints };
}

function buildSingleBodyRigFromMarks(params: {
  character: CharacterDef;
  picture: RgbaPicture;
  outline: OutlineSource;
  marks: HandMarksFile;
}): { rig: Rig; allJoints: Record<string, Point2D> } {
  const { rect } = extractVisibleMaskAndRect(params.outline);
  const { bones, allJoints } = buildBonesFromJoints({
    character: params.character,
    width: params.picture.width,
    height: params.picture.height,
    rect,
    joints: params.marks.joints,
    includeTail: true,
  });
  const cutout = buildCutoutRgba(params.picture, params.outline);
  const built = buildRig({
    target: { kind: "element", id: params.character.id },
    variant: makeVariant(
      `${params.character.id}-base`,
      params.picture.width,
      params.picture.height,
    ),
    picture: cutout,
    bones,
  });
  return { rig: built.rig, allJoints };
}

function createInitialRows(
  characters: readonly CharacterDef[],
  includeCohort: boolean,
): EvidenceRow[] {
  const rows: EvidenceRow[] = [];
  const add = (
    characterId: string,
    characterKind: CharacterKind | undefined,
    subject: string,
    measurement: string,
    limit: string,
    cuttingWay?: CuttingWay,
  ) => {
    rows.push({
      rowId: `${characterId}:${subject}:${measurement}`,
      characterId,
      ...(characterKind ? { characterKind } : {}),
      ...(cuttingWay ? { cuttingWay } : {}),
      subject,
      measurement,
      value: null,
      limit,
      status: "not measured",
      reason: "not yet evaluated",
    });
  };

  for (const ch of characters) {
    for (const cutIdx of [1, 2] as const) {
      const sub = `cut-${String(cutIdx)}`;
      add(ch.id, ch.kind, sub, "rest-difference", "< 2%", DEFAULT_CUTTING_WAY);
      add(ch.id, ch.kind, sub, "unclaimed-pixels", "< 2%", DEFAULT_CUTTING_WAY);
      add(ch.id, ch.kind, sub, "parts-missed", "0", DEFAULT_CUTTING_WAY);
      add(
        ch.id,
        ch.kind,
        sub,
        "left-right-swapped",
        "false",
        DEFAULT_CUTTING_WAY,
      );
      add(
        ch.id,
        ch.kind,
        sub,
        "wrong-part-share",
        "inspect > 3%",
        DEFAULT_CUTTING_WAY,
      );
      add(
        ch.id,
        ch.kind,
        sub,
        "body-stump",
        "< 50 solid px",
        DEFAULT_CUTTING_WAY,
      );
      add(
        ch.id,
        ch.kind,
        sub,
        "parts-look",
        "visual pass",
        DEFAULT_CUTTING_WAY,
      );
      add(ch.id, ch.kind, sub, "gaps", "<= 4 px", DEFAULT_CUTTING_WAY);
      add(ch.id, ch.kind, sub, "in-place", "< 5.0", DEFAULT_CUTTING_WAY);
      add(
        ch.id,
        ch.kind,
        sub,
        "joint-errors-shapes",
        "recorded",
        DEFAULT_CUTTING_WAY,
      );
      add(
        ch.id,
        ch.kind,
        sub,
        "joint-errors-slice10",
        "recorded",
        DEFAULT_CUTTING_WAY,
      );
      add(ch.id, ch.kind, sub, "corrections", "0", DEFAULT_CUTTING_WAY);
      add(
        ch.id,
        ch.kind,
        sub,
        "slice9-find-parts-names",
        "full mask + turn check",
        DEFAULT_CUTTING_WAY,
      );
      add(
        ch.id,
        ch.kind,
        sub,
        "slice9-find-parts-points",
        "full mask + turn check",
        DEFAULT_CUTTING_WAY,
      );
    }
    for (const pairSub of ["cut-1-vs-cut-2", "redraw-1", "redraw-2"] as const) {
      add(ch.id, ch.kind, pairSub, "refit-outline-rect", "refit check");
      add(ch.id, ch.kind, pairSub, "refit-slice10-model", "refit check");
    }
  }

  if (includeCohort) {
    add(
      "cohort",
      undefined,
      "all-36-pairs",
      "refit-limit-outline-rect",
      "36 unique measurable pairs",
    );
    add(
      "cohort",
      undefined,
      "all-36-pairs",
      "refit-limit-slice10-model",
      "36 unique measurable pairs",
    );
    add(
      "cohort",
      "upright",
      "kind-decision",
      "upright",
      `>= ${String(UPRIGHT_AUTO_CUT_MIN_PASS)} of 16`,
      DEFAULT_CUTTING_WAY,
    );
    add(
      "cohort",
      "bird",
      "kind-decision",
      "bird",
      "count only (no rule)",
      DEFAULT_CUTTING_WAY,
    );
    add(
      "cohort",
      "four-legs",
      "kind-decision",
      "four-legs",
      "count only (no rule)",
      DEFAULT_CUTTING_WAY,
    );
    add(
      "cohort",
      "upright",
      "better-way",
      "upright",
      "more passing, fewer corrections, else trial",
      DEFAULT_CUTTING_WAY,
    );
    add(
      "cohort",
      "bird",
      "better-way",
      "bird",
      "more passing, fewer corrections, else trial",
      DEFAULT_CUTTING_WAY,
    );
    add(
      "cohort",
      "four-legs",
      "better-way",
      "four-legs",
      "more passing, fewer corrections, else trial",
      DEFAULT_CUTTING_WAY,
    );
  }
  return rows;
}

/**
 * Evaluate a Stage B output folder honestly through the single `EvidenceDoor`:
 * - Every expected row starts as `"not measured"` and changes only when verified evidence is measured.
 * - `"can't be measured"` (no eligible pixel to judge) is tracked separately; the picture fails while the run may still be complete.
 * - Limits, per-kind decisions, and per-kind better-way choices are published ONLY when all base rows are measured, with full unrounded precision.
 * - `"complete"` is derived solely from `notMeasuredRows === 0`; exit code is `0` iff complete.
 */
export async function evaluateTrialDirectory(
  outputDir: string,
  options: EvaluateOptions = {},
): Promise<{ evidence: TrialEvidence; exitCode: number }> {
  const includeCohort = !options.characterId;
  const characters = options.characterId
    ? TWELVE_CHARACTERS.filter((c) => c.id === options.characterId)
    : TWELVE_CHARACTERS;
  const rows = createInitialRows(characters, includeCohort);
  const rowById = new Map<string, EvidenceRow>(rows.map((r) => [r.rowId, r]));

  const updateRow = (
    rowId: string,
    patch: Partial<
      Pick<EvidenceRow, "value" | "status" | "reason" | "details">
    >,
  ) => {
    const row = rowById.get(rowId);
    if (!row) return;
    if (patch.value !== undefined) row.value = patch.value;
    if (patch.status !== undefined) row.status = patch.status;
    if (patch.reason !== undefined) row.reason = patch.reason;
    else if (patch.status === "pass") delete row.reason;
    if (patch.details !== undefined) row.details = patch.details;
  };

  const finalize = (
    door: EvidenceDoor | null,
  ): { evidence: TrialEvidence; exitCode: number } => {
    const totalRows = rows.length;
    const notMeasuredRows = rows.filter(
      (r) => r.status === "not measured",
    ).length;
    const cantBeMeasuredRows = rows.filter(
      (r) => r.status === "can't be measured",
    ).length;
    const passedRows = rows.filter((r) => r.status === "pass").length;
    const failedRows = rows.filter((r) => r.status === "fail").length;
    const measuredRows = totalRows - notMeasuredRows;
    const status: "complete" | "incomplete" =
      totalRows > 0 && notMeasuredRows === 0 ? "complete" : "incomplete";
    const allMeasuredPassed =
      status === "complete" && failedRows === 0 && cantBeMeasuredRows === 0;
    const evidence: TrialEvidence = {
      outputDir,
      generatedAt: new Date(options.nowMs ?? Date.now()).toISOString(),
      cuttingWay: DEFAULT_CUTTING_WAY,
      status,
      allMeasuredPassed,
      summary: {
        totalRows,
        measuredRows,
        passedRows,
        failedRows,
        cantBeMeasuredRows,
        notMeasuredRows,
      },
      rows,
    };
    if (door) {
      door.writeEvidence(evidence);
    }
    return { evidence, exitCode: status === "complete" ? 0 : 1 };
  };

  const opened = EvidenceDoor.open(outputDir, {
    ...(options.characterId ? { characterId: options.characterId } : {}),
    ...(options.nowMs !== undefined ? { nowMs: options.nowMs } : {}),
  });
  if (!opened.ok) {
    for (const r of rows) {
      r.status = "not measured";
      r.reason = opened.reason;
    }
    return finalize(null);
  }
  const door = opened.door;

  const stepDeg = options.stepDeg ?? 5;
  const seamBandPx = options.seamBandPx ?? SEAM_BAND_PX;

  // Pre-verify ALL marks files across the selected characters so we can enforce
  // unique orderIndex and blind timestamp windows in one place (Point 9).
  const marksMap = new Map<string, VerifiedMarksReadResult>();
  const verifiedOrderEntries: Array<{ path: string; orderIndex: number }> = [];

  for (const ch of characters) {
    const finRel = door.accepted[ch.id] ?? `stage-a/${ch.id}/finished.png`;
    const finAttempt: 1 | 2 = finRel.endsWith("finished-retry-1.png") ? 2 : 1;
    const { jobId: finJobId } = stageAAuthorizedTarget(ch, finAttempt);
    const finCompletedAt = door.getEarliestCompletedIso([finJobId]);
    const finMarksPath = `stage-a/${ch.id}/marks.json`;
    const finMarks = await door.readMarks({
      marksRelPath: finMarksPath,
      expectedCharacterId: ch.id,
      expectedKind: ch.kind,
      expectedMode: "joints-only",
      expectedImageRelPath: finRel,
      requireTail: ch.hasTail,
      requireProp: false,
      ...(finCompletedAt ? { poseCompletedAt: finCompletedAt } : {}),
    });
    marksMap.set(finMarksPath, finMarks);
    if (finMarks.valid) {
      verifiedOrderEntries.push({
        path: finMarks.path,
        orderIndex: finMarks.marks.orderIndex,
      });
    }

    for (const cutIdx of [1, 2] as const) {
      const sub = `cut-${String(cutIdx)}`;
      const cutRel = `stage-b/${ch.id}/${sub}`;
      const marksPath = `${cutRel}/marks.json`;
      const poseCompletedAt = door.getEarliestCompletedIso([
        `stage-b-${ch.id}-${sub}-pose`,
      ]);
      const earliestMethod = door.getEarliestCompletedIso([
        `stage-b-${ch.id}-${sub}-find-head`,
        `stage-b-${ch.id}-${sub}-nohead`,
        `stage-b-${ch.id}-${sub}-nohead-outline`,
        `stage-b-${ch.id}-${sub}-headonly`,
        ...(ch.hasTail ? [`stage-b-${ch.id}-${sub}-find-tail`] : []),
        `stage-b-${ch.id}-${sub}-find-parts-names`,
        `stage-b-${ch.id}-${sub}-find-parts-points`,
        `stage-b-${ch.id}-${sub}-joints`,
      ]);
      const res = await door.readMarks({
        marksRelPath: marksPath,
        expectedCharacterId: ch.id,
        expectedKind: ch.kind,
        expectedMode: "full",
        expectedImageRelPath: `${cutRel}/pose-1.png`,
        requireTail: ch.hasTail,
        requireProp: ch.hasProp,
        ...(poseCompletedAt ? { poseCompletedAt } : {}),
        ...(earliestMethod
          ? { earliestMethodCompletedAt: earliestMethod }
          : {}),
      });
      marksMap.set(marksPath, res);
      if (res.valid) {
        verifiedOrderEntries.push({
          path: res.path,
          orderIndex: res.marks.orderIndex,
        });
      }
    }

    for (const redrawIdx of [1, 2] as const) {
      const sub = `redraw-${String(redrawIdx)}`;
      const redrawRel = `stage-b/${ch.id}/${sub}`;
      const marksPath = `${redrawRel}/marks.json`;
      const poseCompletedAt = door.getEarliestCompletedIso([
        `stage-b-${ch.id}-${sub}`,
      ]);
      const earliestMethod = door.getEarliestCompletedIso([
        `stage-b-${ch.id}-${sub}-joints`,
      ]);
      const res = await door.readMarks({
        marksRelPath: marksPath,
        expectedCharacterId: ch.id,
        expectedKind: ch.kind,
        expectedMode: "joints-only",
        expectedImageRelPath: `${redrawRel}/changed.png`,
        requireTail: ch.hasTail,
        requireProp: false,
        ...(poseCompletedAt ? { poseCompletedAt } : {}),
        ...(earliestMethod
          ? { earliestMethodCompletedAt: earliestMethod }
          : {}),
      });
      marksMap.set(marksPath, res);
      if (res.valid) {
        verifiedOrderEntries.push({
          path: res.path,
          orderIndex: res.marks.orderIndex,
        });
      }
    }
  }

  const orderErrorsByPath = validateMarksOrderBatch(
    verifiedOrderEntries,
    TWELVE_CHARACTERS.length * 5,
  );
  for (const [path, errs] of orderErrorsByPath.entries()) {
    marksMap.set(path, { valid: false, path, errors: errs });
  }

  const refitPairsWay1: RefitPairEvaluation[] = [];
  const refitPairsWay2: RefitPairEvaluation[] = [];

  const trialStatsByKind: Record<CharacterKind, MethodKindSummary> = {
    upright: { passingPictures: 0, totalPictures: 0, totalCorrections: 0 },
    bird: { passingPictures: 0, totalPictures: 0, totalCorrections: 0 },
    "four-legs": { passingPictures: 0, totalPictures: 0, totalCorrections: 0 },
  };
  const slice9NamesStatsByKind: Record<CharacterKind, MethodKindSummary> = {
    upright: { passingPictures: 0, totalPictures: 0, totalCorrections: 0 },
    bird: { passingPictures: 0, totalPictures: 0, totalCorrections: 0 },
    "four-legs": { passingPictures: 0, totalPictures: 0, totalCorrections: 0 },
  };
  const slice9PointsStatsByKind: Record<CharacterKind, MethodKindSummary> = {
    upright: { passingPictures: 0, totalPictures: 0, totalCorrections: 0 },
    bird: { passingPictures: 0, totalPictures: 0, totalCorrections: 0 },
    "four-legs": { passingPictures: 0, totalPictures: 0, totalCorrections: 0 },
  };

  for (const ch of characters) {
    const cutContext: Record<
      1 | 2,
      {
        posePic?: RgbaPicture;
        outline?: OutlineSource;
        marks?: HandMarksFile;
        rig?: Rig;
        allJoints?: Record<string, Point2D>;
        poseSize?: NativeSize;
      }
    > = { 1: {}, 2: {} };

    // 1. Evaluate both cutting poses
    for (const cutIdx of [1, 2] as const) {
      const sub = `cut-${String(cutIdx)}`;
      const cutRel = `stage-b/${ch.id}/${sub}`;
      const cutAbs = join(outputDir, cutRel);
      const marksRel = `${cutRel}/marks.json`;

      const cutMeasurements = [
        "rest-difference",
        "unclaimed-pixels",
        "parts-missed",
        "left-right-swapped",
        "wrong-part-share",
        "body-stump",
        "parts-look",
        "gaps",
        "in-place",
        "joint-errors-shapes",
        "joint-errors-slice10",
        "corrections",
        "slice9-find-parts-names",
        "slice9-find-parts-points",
      ] as const;

      const poseArt = await door.getJobArtifact(`stage-b-${ch.id}-${sub}-pose`);
      if (!poseArt.ok) {
        for (const m of cutMeasurements) {
          updateRow(`${ch.id}:${sub}:${m}`, {
            status: "not measured",
            reason: poseArt.reason,
          });
        }
        continue;
      }
      const poseSize = poseArt.nativeSize;
      cutContext[cutIdx].poseSize = poseSize;

      const marksRes = marksMap.get(marksRel);
      if (!marksRes?.valid) {
        const reason = `invalid marks (${marksRel}): ${(marksRes?.errors ?? ["missing"]).join("; ")}`;
        for (const m of cutMeasurements) {
          updateRow(`${ch.id}:${sub}:${m}`, { status: "not measured", reason });
        }
        continue;
      }

      const marks = marksRes.marks;
      const size = poseSize.width;
      const posePic = await door.loadRgbaPicture(poseArt.absPath);
      cutContext[cutIdx].posePic = posePic;
      cutContext[cutIdx].marks = marks;

      const outlineArt = await door.getJobArtifact(
        `stage-b-${ch.id}-${sub}-outline`,
        poseSize,
      );
      const outlineSrc = outlineArt.ok
        ? await door.loadOutlineSource(outlineArt.absPath)
        : undefined;
      if (outlineSrc) cutContext[cutIdx].outline = outlineSrc;

      const markedMasks: Record<string, Uint8Array> = {};
      for (const [pId, pts] of Object.entries(marks.parts ?? {})) {
        markedMasks[normalizePartId(pId, ch.kind)] = rasterizePolygon(
          pts,
          size,
        );
      }

      // Point 11: carryingArm comes STRICTLY from marks.json (never guessed from centroid).
      const carryingArm = marks.carryingArm;

      // Verify ALL scheduled cutting artifacts through the single door (Point 5):
      // pose, outline, find-head, nohead, nohead-outline, headonly, and (if hasTail) find-tail.
      const scheduledRigJobIds = [
        `stage-b-${ch.id}-${sub}-outline`,
        `stage-b-${ch.id}-${sub}-find-head`,
        `stage-b-${ch.id}-${sub}-nohead`,
        `stage-b-${ch.id}-${sub}-nohead-outline`,
        `stage-b-${ch.id}-${sub}-headonly`,
        ...(ch.hasTail ? [`stage-b-${ch.id}-${sub}-find-tail`] : []),
      ];
      let rigArtifactErr: string | undefined;
      for (const jId of scheduledRigJobIds) {
        const a = await door.getJobArtifact(jId, poseSize);
        if (!a.ok) {
          rigArtifactErr = a.reason;
          break;
        }
      }

      let characterHeight = Math.max(1, size);
      let shapesJointsForSlice9: Record<string, Point2D> | undefined;
      let trialCutPassed = false;
      let trialCutCorrections = 0;

      if (rigArtifactErr) {
        for (const m of [
          "rest-difference",
          "unclaimed-pixels",
          "parts-missed",
          "left-right-swapped",
          "wrong-part-share",
          "body-stump",
          "parts-look",
          "gaps",
          "in-place",
          "joint-errors-shapes",
          "corrections",
        ]) {
          updateRow(`${ch.id}:${sub}:${m}`, {
            status: "not measured",
            reason: rigArtifactErr,
          });
        }
      } else {
        const corrRes = door.readCorrections(cutRel);
        const correctionCount = corrRes.ok ? corrRes.correctionCount : 0;
        trialCutCorrections = correctionCount;

        try {
          const rigBuild = await tryBuildRigFromDir(cutAbs, {
            ...FIXED_RIGBUILD_OPTIONS,
            size,
          });
          const top = rigBuild.ok ? rigBuild.outputs.stats.top : rigBuild.top;
          const bottom = rigBuild.ok
            ? rigBuild.outputs.stats.bottom
            : rigBuild.bottom;
          characterHeight = Math.max(1, bottom - top + 1);

          const shapesJoints: Record<string, Point2D> = {};
          if (rigBuild.ok) {
            for (const b of rigBuild.outputs.rig.bones) {
              shapesJoints[normalizePartId(b.id, ch.kind)] = b.joint;
            }
          } else {
            shapesJoints["feet"] = rigBuild.feet;
            if (rigBuild.reason !== "empty-head") {
              shapesJoints["neck"] = rigBuild.neck;
            }
            for (const l of rigBuild.limbs ?? []) {
              shapesJoints[l.id] = l.joint;
            }
          }
          shapesJointsForSlice9 = normalizeJointMap(shapesJoints);

          let gapInput:
            Parameters<typeof evaluateWholePicture>[0]["gapInput"] | undefined;
          if (rigBuild.ok) {
            const { outputs } = rigBuild;
            const restPic: RgbaPicture = {
              width: size,
              height: size,
              data: new Uint8Array(outputs.original),
            };
            const partPictures: Record<string, RgbaPicture> = {};
            for (const p of outputs.rig.parts) {
              const buf = outputs.retainedParts[p.id];
              if (buf) {
                partPictures[p.id] = {
                  width: size,
                  height: size,
                  data: new Uint8Array(buf),
                };
              }
            }
            const builtMotion = buildRig({
              target: { kind: "element", id: ch.id },
              variant: makeVariant(`${ch.id}-${sub}`, size, size),
              picture: restPic,
              bones: outputs.rig.bones.map((b) => ({
                id: b.id,
                name: b.name,
                joint: { x: b.joint[0], y: b.joint[1] },
                tip: { x: b.tip[0], y: b.tip[1] },
                ...(b.parentId ? { parentId: b.parentId } : {}),
              })),
              cuts: {
                pictureId: `${ch.id}-${sub}-packed`,
                parts: outputs.rig.parts.map((p) => ({
                  id: p.id,
                  region: { x: 0, y: 0, width: size, height: size },
                  picture: partPictures[p.id]!,
                  boneIds: p.bones,
                })),
              },
            });
            gapInput = {
              rig: builtMotion.rig,
              partPictures,
              restPicture: restPic,
              size,
              kind: ch.kind,
              stepDeg,
              bandScale: size / 1024,
              requireAllMovableBones: true,
            };
            cutContext[cutIdx].rig = builtMotion.rig;
            cutContext[cutIdx].allJoints = shapesJointsForSlice9;
          }

          const lookRes = door.readLookVerdict(cutRel, poseArt.sha256);

          const evalRes = evaluateWholePicture({
            rigBuild,
            kind: ch.kind,
            ...(carryingArm ? { carryingArm } : {}),
            markedMasks,
            markedJoints: marks.joints,
            actualJoints: shapesJoints,
            correctionCount,
            size,
            imageSha256: poseArt.sha256,
            ...(lookRes.ok ? { visualVerdict: lookRes.verdict } : {}),
            ...(gapInput ? { gapInput } : {}),
            seamBandPx,
          });

          const rowMap = new Map(evalRes.rows.map((r) => [r.id, r]));
          const setFromRow = (
            rowId: string,
            key: Parameters<typeof rowMap.get>[0],
          ) => {
            const r = rowMap.get(key);
            if (!r) return;
            const safeVal =
              typeof r.value === "number" && !Number.isFinite(r.value)
                ? null
                : r.value;
            updateRow(rowId, {
              value: safeVal,
              status: r.cantBeMeasured
                ? "can't be measured"
                : r.passed
                  ? "pass"
                  : "fail",
              ...(r.reason ? { reason: r.reason } : {}),
            });
          };

          setFromRow(`${ch.id}:${sub}:rest-difference`, "rest-difference");
          setFromRow(`${ch.id}:${sub}:unclaimed-pixels`, "unclaimed-pixels");
          setFromRow(`${ch.id}:${sub}:parts-missed`, "parts-missed");
          setFromRow(
            `${ch.id}:${sub}:left-right-swapped`,
            "left-right-swapped",
          );
          setFromRow(`${ch.id}:${sub}:wrong-part-share`, "wrong-part-share");
          updateRow(`${ch.id}:${sub}:body-stump`, {
            value: evalRes.bodyStump.area,
            status: evalRes.bodyStump.passed ? "pass" : "fail",
            ...(evalRes.bodyStump.reason
              ? { reason: evalRes.bodyStump.reason }
              : {}),
            details: {
              worstLimbId: evalRes.bodyStump.worstLimbId,
              area: evalRes.bodyStump.area,
              maxReachPx: evalRes.bodyStump.maxReachPx,
              place: evalRes.bodyStump.place,
              perLimb: evalRes.bodyStump.perLimb,
            },
          });
          setFromRow(`${ch.id}:${sub}:in-place`, "in-place");
          setFromRow(`${ch.id}:${sub}:joint-errors-shapes`, "joint-errors");

          if (!corrRes.ok) {
            updateRow(`${ch.id}:${sub}:corrections`, {
              status: "not measured",
              reason: corrRes.reason,
            });
          } else {
            setFromRow(`${ch.id}:${sub}:corrections`, "corrections");
          }

          if (!lookRes.ok) {
            updateRow(`${ch.id}:${sub}:parts-look`, {
              value: "not looked at yet",
              status: "not measured",
              reason: lookRes.reason,
            });
          } else {
            setFromRow(`${ch.id}:${sub}:parts-look`, "parts-look");
          }

          if (!rigBuild.ok) {
            updateRow(`${ch.id}:${sub}:gaps`, {
              value: null,
              status: "fail",
              reason: `rig build failed: ${rigBuild.reason}`,
            });
          } else {
            setFromRow(`${ch.id}:${sub}:gaps`, "gaps");
          }

          trialCutPassed =
            corrRes.ok &&
            lookRes.ok &&
            rigBuild.ok &&
            evalRes.overallPassed &&
            !evalRes.rows.some((r) => r.cantBeMeasured);
        } catch (err) {
          const reason = `rig evaluation error: ${err instanceof Error ? err.message : String(err)}`;
          for (const m of [
            "rest-difference",
            "unclaimed-pixels",
            "parts-missed",
            "left-right-swapped",
            "wrong-part-share",
            "body-stump",
            "parts-look",
            "gaps",
            "in-place",
            "joint-errors-shapes",
            "corrections",
          ]) {
            updateRow(`${ch.id}:${sub}:${m}`, {
              status: "not measured",
              reason,
            });
          }
        }
      }

      trialStatsByKind[ch.kind].totalPictures++;
      if (trialCutPassed) trialStatsByKind[ch.kind].passingPictures++;
      trialStatsByKind[ch.kind].totalCorrections += trialCutCorrections;

      // Slice 10 joints evaluation on cutting pose (ONLY via EvidenceDoor)
      const s10Art = await door.getJobArtifact(
        `stage-b-${ch.id}-${sub}-joints`,
        poseSize,
      );
      let slice10JointsForCut: Record<string, Point2D> | undefined;
      if (!s10Art.ok) {
        updateRow(`${ch.id}:${sub}:joint-errors-slice10`, {
          status: "not measured",
          reason: s10Art.reason,
        });
      } else {
        const saved = door.readVerifiedSlice10Joints(s10Art);
        slice10JointsForCut = normalizeJointMap(saved.joints);
        const errs = measureJointErrors(
          marks.joints,
          saved.joints,
          characterHeight,
          REFIT_JOINT_LIMIT,
        );
        const decisionErrs = errs.filter((e) =>
          isDecisionJoint(e.jointId, ch.kind),
        );
        const allPresent =
          decisionErrs.length > 0 && decisionErrs.every((e) => !e.missing);
        const maxErr = decisionErrs.reduce(
          (m, e) =>
            Number.isFinite(e.errorShare)
              ? Math.max(m, e.errorShare)
              : Infinity,
          0,
        );
        updateRow(`${ch.id}:${sub}:joint-errors-slice10`, {
          value: Number.isFinite(maxErr) ? maxErr : null,
          status: allPresent ? "pass" : "fail",
          ...(!allPresent
            ? {
                reason: decisionErrs
                  .filter((e) => e.missing)
                  .map((e) => e.reason ?? e.jointId)
                  .join("; "),
              }
            : {}),
          details: { jointErrors: errs },
        });
      }

      // Slice 9 full evaluation from verified masks (Point 7):
      // Recomputes rest-difference, unclaimed, missed (unclear === missed), swapped,
      // wrong-part-share, and soft-joint turned gaps directly from verified masks.
      const mergedMarkedForSlice9 = mergePropIntoCarryingArm(
        markedMasks,
        carryingArm,
        ch.kind,
      );
      const requiredMarkedForSlice9: Record<string, Uint8Array> = {};
      for (const reqId of CHARACTER_KINDS[ch.kind].requiredParts) {
        if (mergedMarkedForSlice9[reqId]) {
          requiredMarkedForSlice9[reqId] = mergedMarkedForSlice9[reqId]!;
        }
      }

      for (const fpSpec of [
        {
          jobId: `stage-b-${ch.id}-${sub}-find-parts-names`,
          rowKey: "slice9-find-parts-names",
          correctionsFile: "corrections-slice9-names.json",
          statsMap: slice9NamesStatsByKind,
        },
        {
          jobId: `stage-b-${ch.id}-${sub}-find-parts-points`,
          rowKey: "slice9-find-parts-points",
          correctionsFile: "corrections-slice9-points.json",
          statsMap: slice9PointsStatsByKind,
        },
      ] as const) {
        fpSpec.statsMap[ch.kind].totalPictures++;
        const s9Corr = door.readCorrections(cutRel, fpSpec.correctionsFile);
        fpSpec.statsMap[ch.kind].totalCorrections += s9Corr.ok
          ? s9Corr.correctionCount
          : 0;

        const fpArt = await door.getJobArtifact(fpSpec.jobId, poseSize);
        if (!fpArt.ok || !outlineSrc) {
          updateRow(`${ch.id}:${sub}:${fpSpec.rowKey}`, {
            status: "not measured",
            reason: !fpArt.ok
              ? fpArt.reason
              : `missing verified outline for ${cutRel}`,
          });
          continue;
        }

        const saved = door.readVerifiedFindParts(fpArt);
        const cutout = buildCutoutRgba(posePic, outlineSrc);
        const { rect: outlineRect } = extractVisibleMaskAndRect(outlineSrc);

        // Point 7: A required part called "unclear" (or "missing") is a missed part — do not emit a mask for it.
        const reqParts = CHARACTER_KINDS[ch.kind].requiredParts;
        const reqPartSet = new Set<string>(reqParts);
        const producedParts: Record<string, Uint8Array> = {};
        const unclearParts: string[] = [];
        for (const p of saved.parts) {
          const canon = normalizePartId(p.name, ch.kind);
          if (p.state !== "found") {
            if (reqPartSet.has(canon)) {
              unclearParts.push(`${canon} (${p.state})`);
            }
            continue;
          }
          producedParts[canon] = await door.loadMaskedPartRgba(
            p.claimedMaskRelPath,
            cutout,
          );
        }

        const [lName, rName] = CHARACTER_KINDS[ch.kind].limbPair;
        const drawOrder = ["body", lName, rName, "head", "tail"];
        const orderedBufs: Uint8Array[] = [];
        for (const id of drawOrder) {
          const buf = producedParts[id];
          if (buf) orderedBufs.push(buf);
        }
        const composited = compositePartsOver(orderedBufs, size * size);
        const restDiff = measureRestDifference(cutout.data, composited);
        const unclaimed = measureUnclaimedShare(cutout.data, producedParts);
        const missed = measurePartsMissed(reqParts, producedParts);
        const mL = requiredMarkedForSlice9[lName];
        const mR = requiredMarkedForSlice9[rName];
        const swapped =
          mL && mR
            ? measureLeftRightSwapped(
                mL,
                mR,
                producedParts[lName],
                producedParts[rName],
              )
            : false;

        const wrongPartShares = measureWrongPartShare(
          requiredMarkedForSlice9,
          producedParts,
          size,
          seamBandPx,
          0.03,
          undefined,
          ch.kind,
        );
        const wpSeamErrs = wrongPartShares.filter(
          (w) => w.seamOverlapDepthPx > seamBandPx,
        );
        const wpNoEligible = wrongPartShares.filter((w) => w.noEligiblePixels);
        const wpMaxShare = wrongPartShares.reduce(
          (m, w) => Math.max(m, w.share),
          0,
        );
        const s9BodyStump = measureBodyStumps({
          bodyRgba: producedParts["body"],
          markedBodyMask: requiredMarkedForSlice9["body"],
          markedLimbMasks: {
            [lName]: requiredMarkedForSlice9[lName],
            [rName]: requiredMarkedForSlice9[rName],
          },
          size,
          kind: ch.kind,
          bandPx: seamBandPx,
        });

        // Build cut-parts rig from verified Slice 9 masks and run soft-joint turned gap check
        const rigJoints =
          slice10JointsForCut ?? shapesJointsForSlice9 ?? marks.joints;
        const { bones } = buildBonesFromJoints({
          character: ch,
          width: size,
          height: size,
          rect: outlineRect,
          joints: rigJoints,
          includeTail: false,
        });
        let s9GapsPassed = false;
        let s9MaxGapPixels: number | null = null;
        let s9GapReason: string | undefined;
        if (missed.length === 0) {
          const partPics: Record<string, RgbaPicture> = {};
          const cutPartsSpec: Array<{
            id: string;
            region: { x: number; y: number; width: number; height: number };
            picture: RgbaPicture;
            boneIds: string[];
          }> = [];
          for (const b of bones) {
            const buf = producedParts[b.id];
            if (!buf) continue;
            const pPic: RgbaPicture = { width: size, height: size, data: buf };
            partPics[b.id] = pPic;
            cutPartsSpec.push({
              id: b.id,
              region: { x: 0, y: 0, width: size, height: size },
              picture: pPic,
              boneIds: [b.id],
            });
          }
          const s9Rig = buildRig({
            target: { kind: "element", id: `${ch.id}-${sub}-${fpSpec.rowKey}` },
            variant: makeVariant(
              `${ch.id}-${sub}-${fpSpec.rowKey}`,
              size,
              size,
            ),
            picture: cutout,
            bones,
            cuts: {
              pictureId: `${ch.id}-${sub}-${fpSpec.rowKey}-packed`,
              parts: cutPartsSpec,
            },
          });
          const g = checkSoftJointGaps({
            rig: s9Rig.rig,
            partPictures: partPics,
            restPicture: cutout,
            size,
            kind: ch.kind,
            stepDeg,
            bandScale: size / 1024,
            requireAllMovableBones: true,
          });
          s9GapsPassed = g.passed;
          s9MaxGapPixels = g.maxNewGapPixels;
          if (!g.passed) {
            s9GapReason =
              g.reason ?? `turned gap ${String(g.maxNewGapPixels)} px > 4 px`;
          }
        } else {
          s9GapReason = `missing parts: ${missed.join(", ")}`;
        }

        const wpCantBeMeasured =
          wpSeamErrs.length === 0 && wpNoEligible.length > 0;
        const reasons: string[] = [];
        if (!restDiff.passed) {
          reasons.push(
            `rest-difference ${(restDiff.share * 100).toFixed(2)}% >= 2%`,
          );
        }
        if (!unclaimed.passed) {
          reasons.push(
            `unclaimed ${(unclaimed.share * 100).toFixed(2)}% >= 2%`,
          );
        }
        if (missed.length > 0) {
          reasons.push(`missed: ${missed.join(", ")}`);
        }
        if (unclearParts.length > 0) {
          reasons.push(`unclear treated as missed: ${unclearParts.join(", ")}`);
        }
        if (swapped) reasons.push("left-right swapped");
        if (wpSeamErrs.length > 0) {
          reasons.push(`marked seam overlap > ${String(seamBandPx)} px`);
        }
        if (wpCantBeMeasured) {
          reasons.push(
            `can't be measured: ${wpNoEligible.map((w) => w.partId).join(", ")}`,
          );
        }
        if (!s9GapsPassed && s9GapReason) {
          reasons.push(`gaps: ${s9GapReason}`);
        }
        if (!s9BodyStump.passed && s9BodyStump.reason) {
          reasons.push(`body-stump: ${s9BodyStump.reason}`);
        }

        const rowStatus: EvidenceRowStatus =
          wpCantBeMeasured &&
          restDiff.passed &&
          unclaimed.passed &&
          missed.length === 0 &&
          !swapped &&
          s9GapsPassed &&
          s9BodyStump.passed
            ? "can't be measured"
            : reasons.length === 0
              ? "pass"
              : "fail";

        if (rowStatus === "pass") {
          fpSpec.statsMap[ch.kind].passingPictures++;
        }

        updateRow(`${ch.id}:${sub}:${fpSpec.rowKey}`, {
          value: rowStatus === "can't be measured" ? null : unclaimed.share,
          status: rowStatus,
          ...(reasons.length > 0 ? { reason: reasons.join("; ") } : {}),
          details: {
            restDifferenceShare: restDiff.share,
            unclaimedShare: unclaimed.share,
            missed,
            unclearParts,
            swapped,
            wrongPartMaxShare: wpMaxShare,
            bodyStump: {
              passed: s9BodyStump.passed,
              area: s9BodyStump.area,
              maxReachPx: s9BodyStump.maxReachPx,
              place: s9BodyStump.place,
              perLimb: s9BodyStump.perLimb,
            },
            maxNewGapPixels: s9MaxGapPixels,
            gapsPassed: s9GapsPassed,
          },
        });
      }
    }

    // 2. Cutting-pose refit pair: cut-1 -> cut-2
    {
      const pairId = `${ch.id}:cut-1-vs-cut-2`;
      const row1 = `${ch.id}:cut-1-vs-cut-2:refit-outline-rect`;
      const row2 = `${ch.id}:cut-1-vs-cut-2:refit-slice10-model`;
      const c1 = cutContext[1];
      const c2 = cutContext[2];

      if (
        !c1.posePic ||
        !c1.outline ||
        !c1.marks ||
        !c2.posePic ||
        !c2.outline ||
        !c2.marks ||
        !c2.poseSize
      ) {
        const reason = `missing verified cut-1 or cut-2 pose, outline, or valid marks for ${pairId}`;
        updateRow(row1, { status: "not measured", reason });
        updateRow(row2, { status: "not measured", reason });
      } else {
        const base =
          c1.rig && c1.allJoints
            ? { rig: c1.rig, allJoints: c1.allJoints }
            : buildSingleBodyRigFromMarks({
                character: ch,
                picture: c1.posePic,
                outline: c1.outline,
                marks: c1.marks,
              });
        const oldRect = extractVisibleMaskAndRect(c1.outline).rect;
        const newRect = extractVisibleMaskAndRect(c2.outline).rect;
        const cutout2 = buildCutoutRgba(c2.posePic, c2.outline);
        const changedHeight = Math.max(1, newRect.height);

        // Way 1: outline-rect moved joints
        if (
          oldRect.width <= 0 ||
          oldRect.height <= 0 ||
          newRect.width <= 0 ||
          newRect.height <= 0
        ) {
          updateRow(row1, {
            status: "not measured",
            reason: `empty outline for ${pairId}`,
          });
        } else {
          const moved = moveJointsByOutlineRect(
            base.allJoints,
            oldRect,
            newRect,
          );
          const eval1 = evaluateRefitPair({
            pairId,
            kind: ch.kind,
            previousRig: base.rig,
            oldOutline: c1.outline,
            newOutline: c2.outline,
            newPicture: cutout2,
            newVariant: makeVariant(
              `${pairId}-w1`,
              cutout2.width,
              cutout2.height,
            ),
            placedJoints: moved,
            markedChangedJoints: c2.marks.joints,
            changedCharacterHeight: changedHeight,
            bandScale: cutout2.width / 1024,
            stepDeg,
          });
          refitPairsWay1.push(eval1);
          updateRow(row1, {
            value: Number.isFinite(eval1.refitNumber)
              ? eval1.refitNumber
              : null,
            status: !eval1.measurable
              ? "not measured"
              : eval1.bad
                ? "fail"
                : "pass",
            ...(eval1.badReasons.length > 0
              ? { reason: eval1.badReasons.join("; ") }
              : {}),
            details: {
              unalignedRefitNumber: eval1.unalignedRefitNumber,
              leftRightSwapped: eval1.leftRightSwapped,
              maxNewGapPixels: eval1.gapCheck.maxNewGapPixels,
              maxNewGapPlace: eval1.gapComparison.maxPlacedGapPlace,
              markedMaxNewGapPixels: eval1.markedGapCheck.maxNewGapPixels,
              markedMaxNewGapPlace: eval1.gapComparison.maxMarkedGapPlace,
              gapByJoint: eval1.gapComparison.perJoint,
            },
          });
        }

        // Way 2: Slice 10 model joints on cut-2 (ONLY via EvidenceDoor)
        const s10Cut2Art = await door.getJobArtifact(
          `stage-b-${ch.id}-cut-2-joints`,
          c2.poseSize,
        );
        if (!s10Cut2Art.ok) {
          updateRow(row2, {
            status: "not measured",
            reason: s10Cut2Art.reason,
          });
        } else {
          const saved = door.readVerifiedSlice10Joints(s10Cut2Art);
          const eval2 = evaluateRefitPair({
            pairId,
            kind: ch.kind,
            previousRig: base.rig,
            oldOutline: c1.outline,
            newOutline: c2.outline,
            newPicture: cutout2,
            newVariant: makeVariant(
              `${pairId}-w2`,
              cutout2.width,
              cutout2.height,
            ),
            placedJoints: saved.joints,
            ...(saved.tips ? { placedTips: saved.tips } : {}),
            markedChangedJoints: c2.marks.joints,
            changedCharacterHeight: changedHeight,
            bandScale: cutout2.width / 1024,
            stepDeg,
          });
          refitPairsWay2.push(eval2);
          updateRow(row2, {
            value: Number.isFinite(eval2.refitNumber)
              ? eval2.refitNumber
              : null,
            status: !eval2.measurable
              ? "not measured"
              : eval2.bad
                ? "fail"
                : "pass",
            ...(eval2.badReasons.length > 0
              ? { reason: eval2.badReasons.join("; ") }
              : {}),
            details: {
              unalignedRefitNumber: eval2.unalignedRefitNumber,
              leftRightSwapped: eval2.leftRightSwapped,
              maxNewGapPixels: eval2.gapCheck.maxNewGapPixels,
              maxNewGapPlace: eval2.gapComparison.maxPlacedGapPlace,
              markedMaxNewGapPixels: eval2.markedGapCheck.maxNewGapPixels,
              markedMaxNewGapPlace: eval2.gapComparison.maxMarkedGapPlace,
              gapByJoint: eval2.gapComparison.perJoint,
            },
          });
        }
      }
    }

    // 3. Changed-artwork refit pairs: finished -> redraw-1 and finished -> redraw-2
    const finArt = await door.getAcceptedFinished(ch);
    const finOutlineArt = finArt.ok
      ? await door.getJobArtifact(
          `stage-b-${ch.id}-finished-outline`,
          finArt.nativeSize,
        )
      : { ok: false as const, reason: finArt.reason };
    const finMarksRes = marksMap.get(`stage-a/${ch.id}/marks.json`);

    let finishedBase:
      | {
          outline: OutlineSource;
          oldRect: ReturnType<typeof extractVisibleMaskAndRect>["rect"];
          rig: Rig;
          allJoints: Record<string, Point2D>;
        }
      | undefined;
    let finishedErr: string | undefined;

    if (!finArt.ok) {
      finishedErr = finArt.reason;
    } else if (!finOutlineArt.ok) {
      finishedErr = finOutlineArt.reason;
    } else if (!finMarksRes?.valid) {
      finishedErr = `invalid finished marks (stage-a/${ch.id}/marks.json): ${(finMarksRes?.errors ?? ["missing"]).join("; ")}`;
    } else {
      const finPic = await door.loadRgbaPicture(finArt.absPath);
      const finOutline = await door.loadOutlineSource(finOutlineArt.absPath);
      const oldRect = extractVisibleMaskAndRect(finOutline).rect;
      if (oldRect.width <= 0 || oldRect.height <= 0) {
        finishedErr = `finished outline has no visible pixels: stage-a/${ch.id}/outline.png`;
      } else {
        const built = buildSingleBodyRigFromMarks({
          character: ch,
          picture: finPic,
          outline: finOutline,
          marks: finMarksRes.marks,
        });
        finishedBase = {
          outline: finOutline,
          oldRect,
          rig: built.rig,
          allJoints: built.allJoints,
        };
      }
    }

    for (const redrawIdx of [1, 2] as const) {
      const sub = `redraw-${String(redrawIdx)}`;
      const pairId = `${ch.id}:${sub}`;
      const row1 = `${ch.id}:${sub}:refit-outline-rect`;
      const row2 = `${ch.id}:${sub}:refit-slice10-model`;

      if (!finishedBase) {
        const reason = finishedErr ?? "missing verified finished reference";
        updateRow(row1, { status: "not measured", reason });
        updateRow(row2, { status: "not measured", reason });
        continue;
      }

      const changedArt = await door.getJobArtifact(`stage-b-${ch.id}-${sub}`);
      if (!changedArt.ok) {
        updateRow(row1, { status: "not measured", reason: changedArt.reason });
        updateRow(row2, { status: "not measured", reason: changedArt.reason });
        continue;
      }
      const changedOutlineArt = await door.getJobArtifact(
        `stage-b-${ch.id}-${sub}-outline`,
        changedArt.nativeSize,
      );
      if (!changedOutlineArt.ok) {
        updateRow(row1, {
          status: "not measured",
          reason: changedOutlineArt.reason,
        });
        updateRow(row2, {
          status: "not measured",
          reason: changedOutlineArt.reason,
        });
        continue;
      }
      const changedMarksRes = marksMap.get(
        `stage-b/${ch.id}/${sub}/marks.json`,
      );
      if (!changedMarksRes?.valid) {
        const reason = `invalid changed marks (stage-b/${ch.id}/${sub}/marks.json): ${(changedMarksRes?.errors ?? ["missing"]).join("; ")}`;
        updateRow(row1, { status: "not measured", reason });
        updateRow(row2, { status: "not measured", reason });
        continue;
      }

      const changedPic = await door.loadRgbaPicture(changedArt.absPath);
      const changedOutline = await door.loadOutlineSource(
        changedOutlineArt.absPath,
      );
      const newRect = extractVisibleMaskAndRect(changedOutline).rect;
      if (newRect.width <= 0 || newRect.height <= 0) {
        const reason = `changed outline has no visible pixels: stage-b/${ch.id}/${sub}/outline.png`;
        updateRow(row1, { status: "not measured", reason });
        updateRow(row2, { status: "not measured", reason });
        continue;
      }

      const cutout = buildCutoutRgba(changedPic, changedOutline);
      const changedHeight = Math.max(1, newRect.height);

      // Way 1: outline-rect moved joints
      const moved = moveJointsByOutlineRect(
        finishedBase.allJoints,
        finishedBase.oldRect,
        newRect,
      );
      const eval1 = evaluateRefitPair({
        pairId,
        kind: ch.kind,
        previousRig: finishedBase.rig,
        oldOutline: finishedBase.outline,
        newOutline: changedOutline,
        newPicture: cutout,
        newVariant: makeVariant(`${pairId}-w1`, cutout.width, cutout.height),
        placedJoints: moved,
        markedChangedJoints: changedMarksRes.marks.joints,
        changedCharacterHeight: changedHeight,
        bandScale: cutout.width / 1024,
        stepDeg,
      });
      refitPairsWay1.push(eval1);
      updateRow(row1, {
        value: Number.isFinite(eval1.refitNumber) ? eval1.refitNumber : null,
        status: !eval1.measurable
          ? "not measured"
          : eval1.bad
            ? "fail"
            : "pass",
        ...(eval1.badReasons.length > 0
          ? { reason: eval1.badReasons.join("; ") }
          : {}),
        details: {
          unalignedRefitNumber: eval1.unalignedRefitNumber,
          leftRightSwapped: eval1.leftRightSwapped,
          maxNewGapPixels: eval1.gapCheck.maxNewGapPixels,
          maxNewGapPlace: eval1.gapComparison.maxPlacedGapPlace,
          markedMaxNewGapPixels: eval1.markedGapCheck.maxNewGapPixels,
          markedMaxNewGapPlace: eval1.gapComparison.maxMarkedGapPlace,
          gapByJoint: eval1.gapComparison.perJoint,
        },
      });

      // Way 2: Slice 10 model joints (ONLY via EvidenceDoor)
      const s10RedrawArt = await door.getJobArtifact(
        `stage-b-${ch.id}-${sub}-joints`,
        changedArt.nativeSize,
      );
      if (!s10RedrawArt.ok) {
        updateRow(row2, {
          status: "not measured",
          reason: s10RedrawArt.reason,
        });
      } else {
        const saved = door.readVerifiedSlice10Joints(s10RedrawArt);
        const eval2 = evaluateRefitPair({
          pairId,
          kind: ch.kind,
          previousRig: finishedBase.rig,
          oldOutline: finishedBase.outline,
          newOutline: changedOutline,
          newPicture: cutout,
          newVariant: makeVariant(`${pairId}-w2`, cutout.width, cutout.height),
          placedJoints: saved.joints,
          ...(saved.tips ? { placedTips: saved.tips } : {}),
          markedChangedJoints: changedMarksRes.marks.joints,
          changedCharacterHeight: changedHeight,
          bandScale: cutout.width / 1024,
          stepDeg,
        });
        refitPairsWay2.push(eval2);
        updateRow(row2, {
          value: Number.isFinite(eval2.refitNumber) ? eval2.refitNumber : null,
          status: !eval2.measurable
            ? "not measured"
            : eval2.bad
              ? "fail"
              : "pass",
          ...(eval2.badReasons.length > 0
            ? { reason: eval2.badReasons.join("; ") }
            : {}),
          details: {
            unalignedRefitNumber: eval2.unalignedRefitNumber,
            leftRightSwapped: eval2.leftRightSwapped,
            maxNewGapPixels: eval2.gapCheck.maxNewGapPixels,
            maxNewGapPlace: eval2.gapComparison.maxPlacedGapPlace,
            markedMaxNewGapPixels: eval2.markedGapCheck.maxNewGapPixels,
            markedMaxNewGapPlace: eval2.gapComparison.maxMarkedGapPlace,
            gapByJoint: eval2.gapComparison.perJoint,
          },
        });
      }
    }
  }

  // 4. Cohort limits, per-kind decisions, and per-kind better-way choices (Points 6 & 7).
  // Published ONLY when EVERY non-cohort row is measured (no unmeasured rows anywhere).
  if (includeCohort) {
    const unmeasuredBase = rows.filter(
      (r) => r.characterId !== "cohort" && r.status === "not measured",
    );
    if (unmeasuredBase.length > 0) {
      const withholdReason = `withheld: run is incomplete (${String(unmeasuredBase.length)} unmeasured base rows, e.g. ${unmeasuredBase
        .slice(0, 3)
        .map((r) => r.rowId)
        .join(", ")})`;
      for (const r of rows) {
        if (r.characterId === "cohort") {
          updateRow(r.rowId, {
            value: null,
            status: "not measured",
            reason: withholdReason,
          });
        }
      }
    } else {
      for (const cohort of [
        {
          rowId: "cohort:all-36-pairs:refit-limit-outline-rect",
          pairs: refitPairsWay1,
        },
        {
          rowId: "cohort:all-36-pairs:refit-limit-slice10-model",
          pairs: refitPairsWay2,
        },
      ] as const) {
        const derived = deriveRefitLimit(cohort.pairs, {
          expectedPairIds: EXPECTED_REFIT_PAIR_IDS,
        });
        if (derived.status === "incomplete-cohort") {
          const missingAll = [
            ...derived.missingPairIds,
            ...derived.unmeasurablePairIds,
          ];
          updateRow(cohort.rowId, {
            value: null,
            status: "not measured",
            reason: `incomplete cohort (${String(derived.presentCount)}/${String(derived.expectedCount)} measurable): missing/unmeasurable ${missingAll.join(", ")}`,
            details: {
              missingPairIds: derived.missingPairIds,
              unmeasurablePairIds: derived.unmeasurablePairIds,
              duplicatePairIds: derived.duplicatePairIds,
            },
          });
        } else if (derived.status === "no-good-refit-left") {
          updateRow(cohort.rowId, {
            value: null,
            status: "fail",
            reason: `no good refit left below lowest bad refit (${String(derived.lowestBadRefit)})`,
            details: { lowestBadRefit: derived.lowestBadRefit },
          });
        } else if (derived.status === "all-good") {
          updateRow(cohort.rowId, {
            value: derived.limit,
            status: "pass",
            reason: derived.note,
            details: { highestGoodObserved: derived.highestGoodObserved },
          });
        } else {
          updateRow(cohort.rowId, {
            value: derived.limit,
            status: "pass",
            details: {
              highestGoodBelowLimit: derived.highestGoodBelowLimit,
              lowestBadRefit: derived.lowestBadRefit,
              goodBelowCount: derived.goodBelowLimit.length,
              badCount: derived.badCases.length,
            },
          });
        }
      }

      const kindDecisions = evaluateKindDecisions({
        upright: {
          passedCount: trialStatsByKind.upright.passingPictures,
          totalCount: trialStatsByKind.upright.totalPictures,
        },
        bird: {
          passedCount: trialStatsByKind.bird.passingPictures,
          totalCount: trialStatsByKind.bird.totalPictures,
        },
        "four-legs": {
          passedCount: trialStatsByKind["four-legs"].passingPictures,
          totalCount: trialStatsByKind["four-legs"].totalPictures,
        },
      });
      for (const kind of ["upright", "bird", "four-legs"] as const) {
        const d = kindDecisions[kind];
        updateRow(`cohort:kind-decision:${kind}`, {
          value: d.passedCount,
          status: d.status,
          ...(d.status === "fail"
            ? {
                reason: `${String(d.passedCount)} of ${String(d.totalCount)} passed (< ${String(UPRIGHT_AUTO_CUT_MIN_PASS)})`,
              }
            : {}),
          details: {
            passedCount: d.passedCount,
            totalCount: d.totalCount,
            autoCutApproved: d.autoCutApproved,
            rule: d.rule,
          },
        });

        const choice = chooseBetterMethodForKind({
          kind,
          trial: trialStatsByKind[kind],
          slice9Names: slice9NamesStatsByKind[kind],
          slice9Points: slice9PointsStatsByKind[kind],
        });
        updateRow(`cohort:better-way:${kind}`, {
          value: choice.winner,
          status: "pass",
          details: {
            winner: choice.winner,
            reason: choice.reason,
            trial: choice.trial,
            slice9Names: choice.slice9Names,
            slice9Points: choice.slice9Points,
          },
        });
      }
    }
  }

  return finalize(door);
}
