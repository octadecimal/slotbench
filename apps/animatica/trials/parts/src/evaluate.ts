import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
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
import { computeComfyJobRequestIdentity } from "./comfy-requests.js";
import {
  buildStageBJobs,
  DEFAULT_CUTTING_WAY,
  TWELVE_CHARACTERS,
  type CharacterDef,
  type CuttingWay,
  type StageBJobSpec,
} from "./fixed-set.js";
import type { RgbaPicture } from "./gaps.js";
import { computeLlamaJointsRequestHash } from "./joints.js";
import {
  CHARACTER_KINDS,
  getSlice10BonesForKind,
  isDecisionJoint,
  mapPartsByKind,
  normalizeJointId,
  normalizeJointMap,
  normalizePartId,
  type CharacterKind,
  type Point2D,
  type Slice10BoneSpec,
} from "./kinds.js";
import {
  getPicturePresence,
  readAndVerifyMarksFile,
  validateMarksOrderBatch,
  type AbsentItem,
  type HandMarksFile,
  type PicturePresence,
  type VerifiedMarksReadResult,
} from "./marks.js";
import {
  computePartsLookChecksum,
  judgeCutPicture,
  measureJointErrors,
  rasterizePolygon,
  REFIT_JOINT_LIMIT,
  SEAM_BAND_PX,
  VisualLookVerdictSchema,
  type CutRowStatus,
  type VisualLookVerdict,
  type WholePictureEvaluation,
} from "./measurements.js";
import {
  computeRefitNumber,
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
import {
  FIXED_RIGBUILD_OPTIONS,
  tryBuildRigFromDir,
  type RigBuildResult,
} from "./rigbuild.js";
import {
  SEPARATE_THINGS_MANIFEST_REL,
  writeSeparateThingsReview,
  type SeparateThingsReport,
} from "./separate-things.js";

export { computePartsLookChecksum } from "./measurements.js";

export type EvidenceRowStatus = CutRowStatus;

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
  cantBeMeasuredPictures: string[];
};

export type MethodKindSummary = {
  passingPictures: number;
  totalPictures: number;
  totalCorrections: number;
  cantBeMeasuredPictures?: string[];
};

export type BetterWayChoice = {
  kind: CharacterKind;
  winner: "trial" | "slice9-names" | "slice9-points";
  reason: string;
  trial: MethodKindSummary;
  slice9Names: MethodKindSummary;
  slice9Points: MethodKindSummary;
};

export type AbsentItemSummary = {
  item: AbsentItem;
  absentCount: number;
  expectedCuttingPictures: number;
  expectedAllPictures: number;
  pictures: Array<{
    picture: string;
    marksPath: string;
    why: string;
  }>;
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
    notNeededRows: number;
    notMeasuredRows: number;
  };
  absentSummary: {
    tail: AbsentItemSummary;
    prop: AbsentItemSummary;
  };
  separateThings?: SeparateThingsReport;
  rows: EvidenceRow[];
};

export type EvaluateOptions = {
  characterId?: string;
  stepDeg?: number;
  seamBandPx?: number;
  nowMs?: number;
  /** Number of child processes (1..4) when evaluating all 12 characters. Default 1. */
  workers?: number;
  /** Internal: skip writing evidence.json (used by parallel character worker). */
  skipWriteEvidence?: boolean;
  /** Internal: cross-character marks order errors forwarded from parent batch check. */
  extraMarksErrors?: Readonly<Record<string, string[]>>;
};

export type CharacterEvalChunk = {
  characterId: string;
  rows: EvidenceRow[];
  refitPairsWay1: RefitPairEvaluation[];
  refitPairsWay2: RefitPairEvaluation[];
  anyRefitPairUnmeasurable: boolean;
  trialStats: {
    passingPictures: number;
    totalPictures: number;
    totalCorrections: number;
    cantBeMeasuredPictures: string[];
  };
  slice9NamesStats: {
    passingPictures: number;
    totalPictures: number;
    totalCorrections: number;
    cantBeMeasuredPictures: string[];
  };
  slice9PointsStats: {
    passingPictures: number;
    totalPictures: number;
    totalCorrections: number;
    cantBeMeasuredPictures: string[];
  };
};

const execFileAsync = promisify(execFile);

const CharacterEvalChunkSchema = z.object({
  characterId: z.string(),
  rows: z.array(
    z.object({
      rowId: z.string(),
      characterId: z.string(),
      characterKind: z.enum(["upright", "bird", "four-legs"]).optional(),
      cuttingWay: z.literal("arms-out").optional(),
      subject: z.string(),
      measurement: z.string(),
      value: z.union([z.number(), z.string(), z.boolean(), z.null()]),
      limit: z.string(),
      status: z.enum([
        "pass",
        "fail",
        "can't be measured",
        "not needed",
        "not measured",
      ]),
      reason: z.string().optional(),
      details: z.record(z.string(), z.unknown()).optional(),
    }),
  ),
  refitPairsWay1: z.array(
    z.object({
      pairId: z.string(),
      refitNumber: z.number(),
      unalignedRefitNumber: z.number(),
      bad: z.boolean(),
      badReasons: z.array(z.string()),
      measurable: z.boolean(),
    }),
  ),
  refitPairsWay2: z.array(
    z.object({
      pairId: z.string(),
      refitNumber: z.number(),
      unalignedRefitNumber: z.number(),
      bad: z.boolean(),
      badReasons: z.array(z.string()),
      measurable: z.boolean(),
    }),
  ),
  anyRefitPairUnmeasurable: z.boolean(),
  trialStats: z.object({
    passingPictures: z.number(),
    totalPictures: z.number(),
    totalCorrections: z.number(),
    cantBeMeasuredPictures: z.array(z.string()),
  }),
  slice9NamesStats: z.object({
    passingPictures: z.number(),
    totalPictures: z.number(),
    totalCorrections: z.number(),
    cantBeMeasuredPictures: z.array(z.string()),
  }),
  slice9PointsStats: z.object({
    passingPictures: z.number(),
    totalPictures: z.number(),
    totalCorrections: z.number(),
    cantBeMeasuredPictures: z.array(z.string()),
  }),
});

const CorrectionsSchema = z
  .object({
    correctionCount: z.number().int().nonnegative(),
  })
  .strict();

export const UPRIGHT_AUTO_CUT_MIN_PASS = 12;

/**
 * Single table declaring what verified inputs every evaluation group requires.
 * `EvidenceDoor` enforces every entry before handing inputs out; no silent fallbacks exist.
 */
export const ROW_REQUIREMENTS = Object.freeze({
  trialCut: [
    "pose",
    "outline",
    "marks",
    "find-head",
    "nohead",
    "nohead-outline",
    "headonly",
    "find-tail-if-scheduled-and-absent-otherwise",
    "corrections.json",
    "look-verdict.json (tied to trial parts checksum, when numbers pass)",
  ],
  slice10JointsOnCut: ["pose", "outline", "marks", "slice10-joints"],
  slice9Names: [
    "pose",
    "outline",
    "marks",
    "slice10-joints",
    "find-parts-names",
    "corrections-slice9-names.json",
    "look-verdict-slice9-names.json (tied to names parts checksum, when numbers pass)",
  ],
  slice9Points: [
    "pose",
    "outline",
    "marks",
    "slice10-joints",
    "find-parts-points",
    "corrections-slice9-points.json",
    "look-verdict-slice9-points.json (tied to points parts checksum, when numbers pass)",
  ],
  refitCutPairWay1: [
    "cut-1 verified trial rig",
    "cut-1 outline",
    "cut-2 pose",
    "cut-2 outline",
    "cut-2 marks",
  ],
  refitCutPairWay2: [
    "cut-1 verified trial rig",
    "cut-1 outline",
    "cut-2 pose",
    "cut-2 outline",
    "cut-2 marks",
    "cut-2 slice10-joints",
  ],
  refitRedrawWay1: [
    "finished",
    "finished-outline",
    "finished-marks",
    "changed",
    "changed-outline",
    "changed-marks",
  ],
  refitRedrawWay2: [
    "finished",
    "finished-outline",
    "finished-marks",
    "changed",
    "changed-outline",
    "changed-marks",
    "changed slice10-joints",
  ],
});

/**
 * Pure per-kind decision rule:
 * - `upright`: automatic cutting passes when at least 12 of 16 pictures pass.
 * - `bird` and `four-legs`: recorded counts only, no pass/fail rule.
 * - Pictures with `"can't be measured"` count as not passed and are named in `cantBeMeasuredPictures`.
 */
export function evaluateKindDecisions(
  countsByKind: Readonly<
    Record<
      CharacterKind,
      {
        passedCount: number;
        totalCount: number;
        cantBeMeasuredPictures?: readonly string[];
      }
    >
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
      cantBeMeasuredPictures: [...(upright.cantBeMeasuredPictures ?? [])],
    },
    bird: {
      kind: "bird",
      passedCount: bird.passedCount,
      totalCount: bird.totalCount,
      autoCutApproved: null,
      rule: null,
      status: "pass",
      limit: "count only (no rule)",
      cantBeMeasuredPictures: [...(bird.cantBeMeasuredPictures ?? [])],
    },
    "four-legs": {
      kind: "four-legs",
      passedCount: fourLegs.passedCount,
      totalCount: fourLegs.totalCount,
      autoCutApproved: null,
      rule: null,
      status: "pass",
      limit: "count only (no rule)",
      cantBeMeasuredPictures: [...(fourLegs.cantBeMeasuredPictures ?? [])],
    },
  };
}

/**
 * Pure per-kind winner between the trial's method and Slice 9:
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

type VerifiedArtifactOk = {
  ok: true;
  absPath: string;
  relPath: string;
  entry: RunnerManifestEntry;
  nativeSize: NativeSize;
  sha256: string;
};

type VerifiedArtifact = VerifiedArtifactOk | { ok: false; reason: string };

type VerifiedSilhouette =
  | {
      ok: true;
      outline: OutlineSource;
      rect: { x: number; y: number; width: number; height: number };
      height: number;
    }
  | { ok: false; reason: string };

/**
 * Single door for all files opened by the evaluator.
 * Every job artifact is verified by manifest identity (`jobId`, `kind`, `backend`, `seed`),
 * input checksums, recomputed `requestHash`, output SHA-256, decoded size, and embedded result metadata.
 */
class EvidenceDoor {
  private readonly jobById: Map<string, StageBJobSpec>;
  private readonly artifactCache = new Map<string, VerifiedArtifact>();
  private marksMap = new Map<string, VerifiedMarksReadResult>();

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

  setVerifiedMarks(marksMap: Map<string, VerifiedMarksReadResult>): void {
    this.marksMap = marksMap;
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
    if (entry.jobId !== jobId) {
      return {
        ok: false,
        reason: `manifest jobId mismatch for ${jobId}: got "${entry.jobId}"`,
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

  private async verifyJobIdentity(
    job: StageBJobSpec,
    entry: RunnerManifestEntry,
    expectedNativeSize?: NativeSize,
    requireKind = false,
  ): Promise<
    | {
        ok: true;
        nativeSize: NativeSize;
        expectedLlamaBones?: readonly Slice10BoneSpec[];
      }
    | { ok: false; reason: string }
  > {
    const { jobId } = job;
    // Verify complete job identity (jobId, backend, kind, seed, outputPath, nativeSize, inputs, requestHash)
    if (entry.jobId !== job.jobId) {
      return {
        ok: false,
        reason: `manifest jobId mismatch for ${jobId}: got "${entry.jobId}", expected "${job.jobId}"`,
      };
    }
    if (entry.backend !== job.backend) {
      return {
        ok: false,
        reason: `manifest backend mismatch for ${jobId}: got "${entry.backend ?? "missing"}", expected "${job.backend}"`,
      };
    }
    if (requireKind) {
      if (entry.kind !== job.kind) {
        return {
          ok: false,
          reason: `manifest kind mismatch for ${jobId}: got "${entry.kind ?? "missing"}", expected "${job.kind}"`,
        };
      }
    } else if (entry.kind !== undefined && entry.kind !== job.kind) {
      return {
        ok: false,
        reason: `manifest kind mismatch for ${jobId}: got "${entry.kind}", expected "${job.kind}"`,
      };
    }
    if (entry.seed !== job.seed) {
      return {
        ok: false,
        reason: `manifest seed mismatch for ${jobId}: got ${String(entry.seed)}, expected ${String(job.seed)}`,
      };
    }
    if (entry.outputPath !== job.outputRelPath) {
      return {
        ok: false,
        reason: `manifest outputPath mismatch for ${jobId}: got "${entry.outputPath}", expected "${job.outputRelPath}"`,
      };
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
    if (!entry.inputChecksums) {
      return {
        ok: false,
        reason: `manifest entry ${jobId} missing inputChecksums`,
      };
    }
    const inputCheck = sameStringRecord(
      entry.inputChecksums,
      computeInputChecksums(this.outputDir, job.requiredInputs),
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

    let picturePresence: PicturePresence | undefined;
    if (job.stage === "B" && job.marksRequirement) {
      const m = this.marksMap.get(job.marksRequirement.marksRelPath);
      if (m?.valid) {
        picturePresence = getPicturePresence(job.character, m.marks);
      }
    }
    const expectedLlamaBones =
      job.backend === "llama" && picturePresence
        ? getSlice10BonesForKind(job.character.kind, picturePresence.hasTail)
        : undefined;

    try {
      let expectedRequestHash: string;
      if (job.backend === "comfy") {
        const prepared = await computeComfyJobRequestIdentity({
          job,
          outputDir: this.outputDir,
          editOutputSize: entry.nativeSize.width,
          ...(picturePresence
            ? { pictureHasTail: picturePresence.hasTail }
            : {}),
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
          bones: expectedLlamaBones ?? job.bones,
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

    return {
      ok: true,
      nativeSize: entry.nativeSize,
      ...(expectedLlamaBones ? { expectedLlamaBones } : {}),
    };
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
    if (!entry.sha256) {
      return { ok: false, reason: `manifest entry ${jobId} missing sha256` };
    }

    const idCheck = await this.verifyJobIdentity(
      job,
      entry,
      expectedNativeSize,
      false,
    );
    if (!idCheck.ok) {
      return idCheck;
    }

    const absPath = join(this.outputDir, job.outputRelPath);
    const diskCheck = await verifyOutputOnDisk({
      job,
      outputDir: this.outputDir,
      destPath: absPath,
      nativeSize: idCheck.nativeSize,
      expectedSha256: entry.sha256,
      ...(entry.outputFiles ? { expectedOutputFiles: entry.outputFiles } : {}),
      ...(idCheck.expectedLlamaBones
        ? { expectedBones: idCheck.expectedLlamaBones }
        : {}),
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
      nativeSize: idCheck.nativeSize,
      sha256: entry.sha256,
    };
  }

  /**
   * Rule decided by the coordinator after the first full run:
   * if a cutting job genuinely ran on the current verified inputs and settled as
   * `status: "failed"`, the picture counts as failed for that way (with its reason)
   * and withholds nothing. Uses the same full identity checks (jobId, backend, kind,
   * seed, outputPath, nativeSize, inputChecksums, requestHash) as completed jobs.
   */
  async checkSettledCutFailure(
    jobId: string,
    expectedNativeSize?: NativeSize,
  ): Promise<
    | { failedOnCurrentInputs: true; reason: string }
    | { failedOnCurrentInputs: false }
  > {
    const job = this.jobById.get(jobId);
    const entry = this.manifest.entries[jobId];
    if (!job || entry?.status !== "failed") {
      return { failedOnCurrentInputs: false };
    }
    const idCheck = await this.verifyJobIdentity(
      job,
      entry,
      expectedNativeSize,
      true,
    );
    if (!idCheck.ok) {
      return { failedOnCurrentInputs: false };
    }
    return {
      failedOnCurrentInputs: true,
      reason: `cut failed (${jobId}): ${entry.reason ?? "job failed"} (decided by the coordinator after the first full run: a picture that a way can't cut at all has not passed that way)`,
    };
  }

  async requireJobs(
    jobIds: readonly string[],
    expectedNativeSize?: NativeSize,
  ): Promise<
    | { ok: true; artifacts: Record<string, VerifiedArtifactOk> }
    | { ok: false; reason: string }
  > {
    const artifacts: Record<string, VerifiedArtifactOk> = {};
    for (const id of jobIds) {
      const art = await this.getJobArtifact(id, expectedNativeSize);
      if (!art.ok) return art;
      artifacts[id] = art;
    }
    return { ok: true, artifacts };
  }

  /**
   * Review-4 point 4: an unscheduled `find-tail.png` on a picture that shows no tail
   * (either character has no tail or `marks.json` lists `"tail"` as absent) is an error naming the file.
   */
  checkNoUnscheduledTail(
    ch: CharacterDef,
    cutRel: string,
    presence: PicturePresence,
  ): { ok: true } | { ok: false; reason: string } {
    if (presence.hasTail) return { ok: true };
    const tailRel = `${cutRel}/find-tail.png`;
    if (existsSync(join(this.outputDir, tailRel))) {
      return {
        ok: false,
        reason: `unexpected unscheduled input: ${tailRel} (${presence.absentTail ? "tail is marked absent in marks.json" : `character ${ch.id} has no tail`})`,
      };
    }
    return { ok: true };
  }

  /**
   * Review-4 point 9: earliest start time across the given method jobs.
   * Prefers `entry.startedAt`; for older b196ddf9 manifests without `startedAt`,
   * falls back to `completedAt - durationSeconds * 1000` (or `completedAt`).
   */
  getEarliestMethodStartIso(jobIds: readonly string[]): string | undefined {
    let earliestMs = Number.POSITIVE_INFINITY;
    for (const id of jobIds) {
      const entry = this.manifest.entries[id];
      if (!entry) continue;
      if (entry.status === "not-possible") continue;
      let startMs = Number.NaN;
      if (entry.startedAt) {
        startMs = Date.parse(entry.startedAt);
      }
      if (Number.isNaN(startMs)) {
        const compMs = Date.parse(entry.completedAt);
        if (!Number.isNaN(compMs)) {
          startMs =
            typeof entry.durationSeconds === "number" &&
            Number.isFinite(entry.durationSeconds) &&
            entry.durationSeconds >= 0
              ? compMs - Math.round(entry.durationSeconds * 1000)
              : compMs;
        }
      }
      if (!Number.isNaN(startMs) && startMs < earliestMs) {
        earliestMs = startMs;
      }
    }
    return Number.isFinite(earliestMs)
      ? new Date(earliestMs).toISOString()
      : undefined;
  }

  getPoseCompletedIso(jobId: string): string | undefined {
    const entry = this.manifest.entries[jobId];
    return entry?.status === "completed" ? entry.completedAt : undefined;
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
    earliestMethodStartAt?: string;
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
      ...(params.earliestMethodStartAt
        ? { expectedNotAfterIso: params.earliestMethodStartAt }
        : {}),
      nowMs: this.nowMs,
    });
  }

  readLookVerdict(
    cutRel: string,
    fileName: string,
    expectedPartsSha256: string,
  ): { ok: true; verdict: VisualLookVerdict } | { ok: false; reason: string } {
    const rel = `${cutRel}/${fileName}`;
    const verdictPath = join(this.outputDir, rel);
    if (!existsSync(verdictPath)) {
      return {
        ok: false,
        reason: `not looked at yet (missing ${rel}; expected parts picture checksum ${expectedPartsSha256})`,
      };
    }
    try {
      const raw: unknown = JSON.parse(readFileSync(verdictPath, "utf8"));
      const parsed = VisualLookVerdictSchema.safeParse(raw);
      if (!parsed.success) {
        return {
          ok: false,
          reason: `invalid ${rel}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
        };
      }
      if (parsed.data.imageSha256 !== expectedPartsSha256) {
        return {
          ok: false,
          reason: `${rel} imageSha256 mismatch (got ${parsed.data.imageSha256}, expected parts picture checksum ${expectedPartsSha256})`,
        };
      }
      return { ok: true, verdict: parsed.data };
    } catch (err) {
      return {
        ok: false,
        reason: `unreadable ${rel}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  readCorrections(
    cutRel: string,
    fileName = "corrections.json",
  ): { ok: true; count: number } | { ok: false; reason: string } {
    const rel = `${cutRel}/${fileName}`;
    const corrPath = join(this.outputDir, rel);
    if (!existsSync(corrPath)) return { ok: true, count: 0 };
    try {
      const parsed = CorrectionsSchema.parse(
        JSON.parse(readFileSync(corrPath, "utf8")),
      );
      return { ok: true, count: parsed.correctionCount };
    } catch (err) {
      return {
        ok: false,
        reason: `invalid ${rel}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  readJsonRaw(absPath: string): unknown {
    return JSON.parse(readFileSync(absPath, "utf8"));
  }

  readVerifiedSlice10Joints(
    artifact: VerifiedArtifactOk,
  ): SavedSlice10JointsFile {
    return Slice10JointsSavedSchema.parse(this.readJsonRaw(artifact.absPath));
  }

  readVerifiedFindParts(artifact: VerifiedArtifactOk): SavedFindPartsFile {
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

  async loadVerifiedSilhouette(
    outlineArt: VerifiedArtifact,
  ): Promise<VerifiedSilhouette> {
    if (!outlineArt.ok) return outlineArt;
    const pic = await this.loadRgbaPicture(outlineArt.absPath);
    let hasAlpha = false;
    for (let i = 3; i < pic.data.length; i += 4) {
      if ((pic.data[i] ?? 255) < 255) {
        hasAlpha = true;
        break;
      }
    }
    const outline: OutlineSource = {
      width: pic.width,
      height: pic.height,
      data: pic.data,
      format: hasAlpha ? "rgba" : "grayscale",
    };
    const { rect } = extractVisibleMaskAndRect(outline);
    if (rect.width <= 0 || rect.height <= 0) {
      return {
        ok: false,
        reason: `verified outline has no visible silhouette pixels: ${outlineArt.relPath}`,
      };
    }
    return { ok: true, outline, rect, height: rect.height };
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
  const clampX = (x: number) => Math.max(0, Math.min(width - 1, Math.round(x)));
  const clampY = (y: number) =>
    Math.max(0, Math.min(height - 1, Math.round(y)));

  const feet: Point2D = norm["feet"] ?? [
    Math.round(rect.x + rect.width / 2),
    clampY(rect.y + rect.height - 2),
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
  const boneName = (id: string) =>
    CHARACTER_KINDS[character.kind].bones.find((b) => b.id === id)
      ?.promptName ?? id;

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
      name: boneName(leftId),
      joint: { x: leftSh[0], y: leftSh[1] },
      tip: { x: clampX(rect.x + 2), y: leftSh[1] },
      parentId: "body",
    },
    {
      id: rightId,
      name: boneName(rightId),
      joint: { x: rightSh[0], y: rightSh[1] },
      tip: { x: clampX(rect.x + rect.width - 2), y: rightSh[1] },
      parentId: "body",
    },
  ];

  if (params.includeTail && norm["tail-root"]) {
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

function buildSingleBodyRigForFinished(params: {
  character: CharacterDef;
  picture: RgbaPicture;
  outline: OutlineSource;
  rect: { x: number; y: number; width: number; height: number };
  marks: HandMarksFile;
  presence: PicturePresence;
}): { rig: Rig; allJoints: Record<string, Point2D> } {
  const { bones, allJoints } = buildBonesFromJoints({
    character: params.character,
    width: params.picture.width,
    height: params.picture.height,
    rect: params.rect,
    joints: params.marks.joints,
    includeTail: params.presence.hasTail,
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

function buildRigFromTrialBuild(
  ch: CharacterDef,
  sub: string,
  rigBuild: Extract<RigBuildResult, { ok: true }>,
  size: number,
): {
  rig: Rig;
  partPictures: Record<string, RgbaPicture>;
  restPic: RgbaPicture;
  allJoints: Record<string, Point2D>;
} {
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
  const built = buildRig({
    target: { kind: "element", id: `${ch.id}-${sub}` },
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
  const allJoints: Record<string, Point2D> = {};
  for (const b of outputs.rig.bones) {
    if (b.id === "body") allJoints["feet"] = b.joint;
    else if (b.id === "head") allJoints["neck"] = b.joint;
    else if (b.id === "left-arm") allJoints["left-shoulder"] = b.joint;
    else if (b.id === "right-arm") allJoints["right-shoulder"] = b.joint;
    else if (b.id === "tail") allJoints["tail-root"] = b.joint;
  }
  return { rig: built.rig, partPictures, restPic, allJoints };
}

const CUT_ROW_SPECS: ReadonlyArray<readonly [string, string]> = [
  ["rest-difference", "< 2%"],
  ["unclaimed-pixels", "< 2%"],
  ["parts-missed", "0"],
  ["left-right-swapped", "false"],
  ["wrong-part-share", "inspect > 3%"],
  ["body-stump", "< 50 solid px"],
  ["parts-look", "visual pass"],
  ["gaps", "<= 4 px"],
  ["in-place", "< 5.0"],
  ["joint-errors-shapes", "recorded"],
  ["joint-errors-slice10", "recorded"],
  ["corrections", "0"],
  ["slice9-find-parts-names", "full mask + turn check"],
  ["slice9-find-parts-points", "full mask + turn check"],
];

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
      for (const [m, limit] of CUT_ROW_SPECS) {
        add(ch.id, ch.kind, sub, m, limit, DEFAULT_CUTTING_WAY);
      }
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
    for (const kind of ["upright", "bird", "four-legs"] as const) {
      const limit =
        kind === "upright"
          ? `>= ${String(UPRIGHT_AUTO_CUT_MIN_PASS)} of 16`
          : "count only (no rule)";
      add("cohort", kind, "kind-decision", kind, limit, DEFAULT_CUTTING_WAY);
      add(
        "cohort",
        kind,
        "better-way",
        kind,
        "more passing, fewer corrections, else trial",
        DEFAULT_CUTTING_WAY,
      );
    }
  }
  return rows;
}

function stripTailFromRig(rig: Rig): Rig {
  return {
    ...rig,
    bones: rig.bones.filter((b) => normalizeJointId(b.id) !== "tail-root"),
  };
}

function stripTailFromJointMap(
  map: Readonly<Record<string, Point2D>>,
): Record<string, Point2D> {
  const out: Record<string, Point2D> = {};
  for (const [k, v] of Object.entries(map)) {
    if (normalizeJointId(k) === "tail-root") continue;
    out[k] = v;
  }
  return out;
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function validateCharacterEvalChunk(
  ch: CharacterDef,
  expectedRowIds: ReadonlySet<string>,
  chunk: z.infer<typeof CharacterEvalChunkSchema>,
): { ok: true } | { ok: false; reason: string } {
  if (chunk.characterId !== ch.id) {
    return {
      ok: false,
      reason: `character worker header mismatch for ${ch.id}: got characterId "${chunk.characterId}"`,
    };
  }

  const seenRowIds = new Set<string>();
  for (const r of chunk.rows) {
    if (r.characterId !== ch.id) {
      return {
        ok: false,
        reason: `character worker for ${ch.id} returned foreign row characterId "${r.characterId}" (rowId "${r.rowId}")`,
      };
    }
    if (r.characterKind !== undefined && r.characterKind !== ch.kind) {
      return {
        ok: false,
        reason: `character worker for ${ch.id} returned wrong characterKind "${r.characterKind}" (expected "${ch.kind}") on row "${r.rowId}"`,
      };
    }
    if (!expectedRowIds.has(r.rowId)) {
      return {
        ok: false,
        reason: `character worker for ${ch.id} returned unexpected rowId "${r.rowId}"`,
      };
    }
    if (seenRowIds.has(r.rowId)) {
      return {
        ok: false,
        reason: `character worker for ${ch.id} returned duplicate rowId "${r.rowId}"`,
      };
    }
    seenRowIds.add(r.rowId);
  }
  if (seenRowIds.size !== expectedRowIds.size) {
    const missing = [...expectedRowIds].filter((id) => !seenRowIds.has(id));
    return {
      ok: false,
      reason: `character worker for ${ch.id} omitted ${String(missing.length)} expected row(s): ${missing.slice(0, 3).join(", ")}`,
    };
  }

  const allowedPairIds = new Set<string>([
    `${ch.id}:cut-1-vs-cut-2`,
    `${ch.id}:redraw-1`,
    `${ch.id}:redraw-2`,
  ]);
  for (const [label, list] of [
    ["refitPairsWay1", chunk.refitPairsWay1],
    ["refitPairsWay2", chunk.refitPairsWay2],
  ] as const) {
    const seenPairs = new Set<string>();
    for (const p of list) {
      if (!allowedPairIds.has(p.pairId)) {
        return {
          ok: false,
          reason: `character worker for ${ch.id} returned foreign ${label} pairId "${p.pairId}"`,
        };
      }
      if (seenPairs.has(p.pairId)) {
        return {
          ok: false,
          reason: `character worker for ${ch.id} returned duplicate ${label} pairId "${p.pairId}"`,
        };
      }
      seenPairs.add(p.pairId);
    }
  }

  const allowedCutPics = new Set<string>([`${ch.id}:cut-1`, `${ch.id}:cut-2`]);
  for (const [label, st] of [
    ["trialStats", chunk.trialStats],
    ["slice9NamesStats", chunk.slice9NamesStats],
    ["slice9PointsStats", chunk.slice9PointsStats],
  ] as const) {
    if (
      st.totalPictures !== 2 ||
      !Number.isInteger(st.passingPictures) ||
      st.passingPictures < 0 ||
      st.passingPictures > st.totalPictures ||
      !Number.isInteger(st.totalCorrections) ||
      st.totalCorrections < 0
    ) {
      return {
        ok: false,
        reason: `character worker for ${ch.id} returned out-of-range ${label} counts`,
      };
    }
    const seenPics = new Set<string>();
    for (const pic of st.cantBeMeasuredPictures) {
      if (!allowedCutPics.has(pic)) {
        return {
          ok: false,
          reason: `character worker for ${ch.id} returned foreign ${label}.cantBeMeasuredPictures entry "${pic}"`,
        };
      }
      if (seenPics.has(pic)) {
        return {
          ok: false,
          reason: `character worker for ${ch.id} returned duplicate ${label}.cantBeMeasuredPictures entry "${pic}"`,
        };
      }
      seenPics.add(pic);
    }
  }

  return { ok: true };
}

function summarizeCutVerdictReasons(verdict: WholePictureEvaluation): string[] {
  return verdict.rows
    .filter(
      (r) =>
        r.status === "not measured" ||
        r.status === "fail" ||
        r.status === "can't be measured",
    )
    .map((r) => `${r.id}: ${r.reason ?? r.status}`);
}

/**
 * Evaluate a Stage B output folder through the single `EvidenceDoor` and unified `judgeCutPicture`:
 * - Every expected row starts as `"not measured"` and updates only when ALL its required inputs pass verification.
 * - Trial, Slice 9 names, and Slice 9 points are judged by the exact same `judgeCutPicture` function.
 * - `evidence.json` is ALWAYS overwritten when `outputDir` exists, including incomplete runs.
 * - Rules decided by the coordinator after the first full run (both stricter, never kinder):
 *   1. A refit that can't be built is a bad refit at the number of its two outlines (which needs no rig);
 *      it can only lower the limit and never withholds the refit limit.
 *   2. A picture that a way can't cut at all has not passed that way; it counts as failed, with its reason,
 *      and withholds nothing.
 */
export async function evaluateTrialDirectory(
  outputDir: string,
  options: EvaluateOptions = {},
): Promise<{ evidence: TrialEvidence; exitCode: number }> {
  const res = await evaluateTrialDirectoryInternal(outputDir, options);
  return { evidence: res.evidence, exitCode: res.exitCode };
}

export async function evaluateCharacterChunk(
  outputDir: string,
  characterId: string,
  options: Omit<EvaluateOptions, "characterId" | "workers"> = {},
): Promise<CharacterEvalChunk> {
  const ch = TWELVE_CHARACTERS.find((c) => c.id === characterId);
  if (!ch) throw new Error(`Unknown characterId: ${characterId}`);
  const res = await evaluateTrialDirectoryInternal(outputDir, {
    ...options,
    characterId,
    workers: 1,
    skipWriteEvidence: true,
  });
  return {
    characterId,
    rows: res.evidence.rows,
    refitPairsWay1: res.refitPairsWay1,
    refitPairsWay2: res.refitPairsWay2,
    anyRefitPairUnmeasurable: res.anyRefitPairUnmeasurable,
    trialStats: res.trialStatsByKind[ch.kind],
    slice9NamesStats: res.slice9NamesStatsByKind[ch.kind],
    slice9PointsStats: res.slice9PointsStatsByKind[ch.kind],
  };
}

async function evaluateTrialDirectoryInternal(
  outputDir: string,
  options: EvaluateOptions = {},
): Promise<{
  evidence: TrialEvidence;
  exitCode: number;
  refitPairsWay1: RefitPairEvaluation[];
  refitPairsWay2: RefitPairEvaluation[];
  anyRefitPairUnmeasurable: boolean;
  trialStatsByKind: Record<
    CharacterKind,
    {
      passingPictures: number;
      totalPictures: number;
      totalCorrections: number;
      cantBeMeasuredPictures: string[];
    }
  >;
  slice9NamesStatsByKind: Record<
    CharacterKind,
    {
      passingPictures: number;
      totalPictures: number;
      totalCorrections: number;
      cantBeMeasuredPictures: string[];
    }
  >;
  slice9PointsStatsByKind: Record<
    CharacterKind,
    {
      passingPictures: number;
      totalPictures: number;
      totalCorrections: number;
      cantBeMeasuredPictures: string[];
    }
  >;
}> {
  sharp.cache(false);
  const includeCohort = !options.characterId;
  const requestedWorkers = Math.max(
    1,
    Math.min(4, Math.floor(options.workers ?? 1)),
  );
  const characters = options.characterId
    ? TWELVE_CHARACTERS.filter((c) => c.id === options.characterId)
    : TWELVE_CHARACTERS;
  const rows = createInitialRows(characters, includeCohort);
  const rowById = new Map<string, EvidenceRow>(rows.map((r) => [r.rowId, r]));
  const refitPairsWay1: RefitPairEvaluation[] = [];
  const refitPairsWay2: RefitPairEvaluation[] = [];
  let anyRefitPairUnmeasurable = false;

  const makeStats = (): Record<
    CharacterKind,
    {
      passingPictures: number;
      totalPictures: number;
      totalCorrections: number;
      cantBeMeasuredPictures: string[];
    }
  > => ({
    upright: {
      passingPictures: 0,
      totalPictures: 0,
      totalCorrections: 0,
      cantBeMeasuredPictures: [],
    },
    bird: {
      passingPictures: 0,
      totalPictures: 0,
      totalCorrections: 0,
      cantBeMeasuredPictures: [],
    },
    "four-legs": {
      passingPictures: 0,
      totalPictures: 0,
      totalCorrections: 0,
      cantBeMeasuredPictures: [],
    },
  });

  const trialStatsByKind = makeStats();
  const slice9NamesStatsByKind = makeStats();
  const slice9PointsStatsByKind = makeStats();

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

  const applyRefitRow = (
    rowId: string,
    ev: ReturnType<typeof evaluateRefitPair>,
    list: RefitPairEvaluation[],
    tailOmittedReason?: string,
  ) => {
    list.push({
      pairId: ev.pairId,
      refitNumber: ev.refitNumber,
      unalignedRefitNumber: ev.unalignedRefitNumber,
      bad: ev.bad,
      badReasons: ev.badReasons,
      measurable: ev.measurable,
    });
    const allReasons = [
      ...ev.badReasons,
      ...(tailOmittedReason ? [tailOmittedReason] : []),
    ];
    updateRow(rowId, {
      value: Number.isFinite(ev.refitNumber) ? ev.refitNumber : null,
      status: !ev.measurable ? "can't be measured" : ev.bad ? "fail" : "pass",
      ...(allReasons.length > 0 ? { reason: allReasons.join("; ") } : {}),
      details: {
        unalignedRefitNumber: ev.unalignedRefitNumber,
        leftRightSwapped: ev.leftRightSwapped,
        maxNewGapPixels: ev.gapCheck.maxNewGapPixels,
        maxNewGapPlace: ev.gapComparison.maxPlacedGapPlace,
        markedMaxNewGapPixels: ev.markedGapCheck.maxNewGapPixels,
        markedMaxNewGapPlace: ev.gapComparison.maxMarkedGapPlace,
        gapByJoint: ev.gapComparison.perJoint,
        ...(tailOmittedReason
          ? {
              tailOmittedFromRefit: true,
              tailOmittedReason,
            }
          : {}),
      },
    });
  };

  const absentTailPictures: AbsentItemSummary["pictures"] = [];
  const absentPropPictures: AbsentItemSummary["pictures"] = [];
  let tailExpectedCutting = 0;
  let tailExpectedAll = 0;
  let propExpectedCutting = 0;
  let propExpectedAll = 0;
  for (const ch of characters) {
    if (ch.hasTail) {
      tailExpectedCutting += 2;
      tailExpectedAll += 5;
    }
    if (ch.hasProp) {
      propExpectedCutting += 2;
      propExpectedAll += 2;
    }
  }

  const finalize = () => {
    const totalRows = rows.length;
    const notMeasuredRows = rows.filter(
      (r) => r.status === "not measured",
    ).length;
    const cantBeMeasuredRows = rows.filter(
      (r) => r.status === "can't be measured",
    ).length;
    const notNeededRows = rows.filter((r) => r.status === "not needed").length;
    const passedRows = rows.filter((r) => r.status === "pass").length;
    const failedRows = rows.filter((r) => r.status === "fail").length;
    const measuredRows = totalRows - notMeasuredRows;
    const status: "complete" | "incomplete" =
      totalRows > 0 && notMeasuredRows === 0 ? "complete" : "incomplete";
    const allMeasuredPassed =
      status === "complete" && failedRows === 0 && cantBeMeasuredRows === 0;
    const separateThingsManifestPath = join(
      outputDir,
      SEPARATE_THINGS_MANIFEST_REL,
    );
    const separateThings =
      !options.skipWriteEvidence && existsSync(separateThingsManifestPath)
        ? writeSeparateThingsReview(outputDir, {
            ...(options.nowMs !== undefined ? { nowMs: options.nowMs } : {}),
          })
        : undefined;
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
        notNeededRows,
        notMeasuredRows,
      },
      absentSummary: {
        tail: {
          item: "tail",
          absentCount: absentTailPictures.length,
          expectedCuttingPictures: tailExpectedCutting,
          expectedAllPictures: tailExpectedAll,
          pictures: absentTailPictures,
        },
        prop: {
          item: "prop",
          absentCount: absentPropPictures.length,
          expectedCuttingPictures: propExpectedCutting,
          expectedAllPictures: propExpectedAll,
          pictures: absentPropPictures,
        },
      },
      ...(separateThings ? { separateThings } : {}),
      rows,
    };
    // Review-4 point 5: ALWAYS replace evidence.json when outputDir exists, even on incomplete runs.
    if (!options.skipWriteEvidence && existsSync(outputDir)) {
      writeBytesAtomic(
        join(outputDir, "evidence.json"),
        JSON.stringify(evidence, null, 2),
      );
    }
    return {
      evidence,
      exitCode: status === "complete" ? 0 : 1,
      refitPairsWay1,
      refitPairsWay2,
      anyRefitPairUnmeasurable,
      trialStatsByKind,
      slice9NamesStatsByKind,
      slice9PointsStatsByKind,
    };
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
    return finalize();
  }
  const door = opened.door;

  const stepDeg = options.stepDeg ?? 5;
  const seamBandPx = options.seamBandPx ?? SEAM_BAND_PX;

  // Pre-verify ALL marks files with unique orderIndex and blind marking window
  // ending strictly before the earliest method job START on that character (Review-4 point 9).
  const marksMap = new Map<string, VerifiedMarksReadResult>();
  const verifiedOrderEntries: Array<{ path: string; orderIndex: number }> = [];

  for (const ch of characters) {
    const characterMethodJobIds = [
      ...[1, 2].flatMap((cutIdx) => [
        `stage-b-${ch.id}-cut-${String(cutIdx)}-find-head`,
        `stage-b-${ch.id}-cut-${String(cutIdx)}-nohead`,
        `stage-b-${ch.id}-cut-${String(cutIdx)}-nohead-outline`,
        `stage-b-${ch.id}-cut-${String(cutIdx)}-headonly`,
        ...(ch.hasTail
          ? [`stage-b-${ch.id}-cut-${String(cutIdx)}-find-tail`]
          : []),
        `stage-b-${ch.id}-cut-${String(cutIdx)}-find-parts-names`,
        `stage-b-${ch.id}-cut-${String(cutIdx)}-find-parts-points`,
        `stage-b-${ch.id}-cut-${String(cutIdx)}-joints`,
      ]),
      ...[1, 2].map(
        (redrawIdx) => `stage-b-${ch.id}-redraw-${String(redrawIdx)}-joints`,
      ),
    ];
    const earliestMethodStart = door.getEarliestMethodStartIso(
      characterMethodJobIds,
    );

    const finRel = door.accepted[ch.id] ?? `stage-a/${ch.id}/finished.png`;
    const finAttempt: 1 | 2 = finRel.endsWith("finished-retry-1.png") ? 2 : 1;
    const { jobId: finJobId } = stageAAuthorizedTarget(ch, finAttempt);
    const finCompletedAt = door.getPoseCompletedIso(finJobId);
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
      const poseCompletedAt = door.getPoseCompletedIso(
        `stage-b-${ch.id}-${sub}-pose`,
      );
      const res = await door.readMarks({
        marksRelPath: marksPath,
        expectedCharacterId: ch.id,
        expectedKind: ch.kind,
        expectedMode: "full",
        expectedImageRelPath: `${cutRel}/pose-1.png`,
        requireTail: ch.hasTail,
        requireProp: ch.hasProp,
        ...(poseCompletedAt ? { poseCompletedAt } : {}),
        ...(earliestMethodStart
          ? { earliestMethodStartAt: earliestMethodStart }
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
      const poseCompletedAt = door.getPoseCompletedIso(
        `stage-b-${ch.id}-${sub}`,
      );
      const res = await door.readMarks({
        marksRelPath: marksPath,
        expectedCharacterId: ch.id,
        expectedKind: ch.kind,
        expectedMode: "joints-only",
        expectedImageRelPath: `${redrawRel}/changed.png`,
        requireTail: ch.hasTail,
        requireProp: false,
        ...(poseCompletedAt ? { poseCompletedAt } : {}),
        ...(earliestMethodStart
          ? { earliestMethodStartAt: earliestMethodStart }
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
  if (options.extraMarksErrors) {
    for (const [path, errs] of Object.entries(options.extraMarksErrors)) {
      marksMap.set(path, { valid: false, path, errors: errs });
    }
  }
  door.setVerifiedMarks(marksMap);

  const recordAbsentFromMarks = (
    ch: CharacterDef,
    pictureLabel: string,
    marksPath: string,
  ) => {
    const res = marksMap.get(marksPath);
    if (!res?.valid) return;
    const presence = getPicturePresence(ch, res.marks);
    if (presence.absentTail) {
      absentTailPictures.push({
        picture: pictureLabel,
        marksPath: res.path,
        why: presence.absentTail.why,
      });
    }
    if (presence.absentProp) {
      absentPropPictures.push({
        picture: pictureLabel,
        marksPath: res.path,
        why: presence.absentProp.why,
      });
    }
  };
  for (const ch of characters) {
    recordAbsentFromMarks(
      ch,
      `${ch.id}:finished`,
      `stage-a/${ch.id}/marks.json`,
    );
    for (const cutIdx of [1, 2] as const) {
      recordAbsentFromMarks(
        ch,
        `${ch.id}:cut-${String(cutIdx)}`,
        `stage-b/${ch.id}/cut-${String(cutIdx)}/marks.json`,
      );
    }
    for (const redrawIdx of [1, 2] as const) {
      recordAbsentFromMarks(
        ch,
        `${ch.id}:redraw-${String(redrawIdx)}`,
        `stage-b/${ch.id}/redraw-${String(redrawIdx)}/marks.json`,
      );
    }
  }

  const trialMeasurements = [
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
  ] as const;

  const allCutMeasurements = [
    ...trialMeasurements,
    "joint-errors-slice10",
    "slice9-find-parts-names",
    "slice9-find-parts-points",
  ] as const;

  const cliEntryPath = join(dirname(fileURLToPath(import.meta.url)), "cli.js");
  const useParallelWorkers =
    includeCohort && requestedWorkers > 1 && characters.length > 1;

  if (useParallelWorkers) {
    if (!existsSync(cliEntryPath)) {
      const reason = `parallel workers requested (--workers ${String(requestedWorkers)}) but built CLI entry was not found at ${cliEntryPath}`;
      for (const r of rows) {
        updateRow(r.rowId, { status: "not measured", reason });
      }
      return finalize();
    }
    const orderErrObj: Record<string, string[]> = {};
    for (const [p, errs] of orderErrorsByPath.entries()) {
      orderErrObj[p] = errs;
    }
    const nowFixed = options.nowMs ?? Date.now();
    const resultsByIndex: Array<
      z.infer<typeof CharacterEvalChunkSchema> | undefined
    > = Array.from({
      length: characters.length,
    });
    const workerErrorsByIndex: Array<string | undefined> = Array.from({
      length: characters.length,
    });
    let nextIdx = 0;
    const runNext = async (): Promise<void> => {
      while (nextIdx < characters.length) {
        const myIdx = nextIdx++;
        const ch = characters[myIdx]!;
        const charErrs: Record<string, string[]> = {};
        for (const [p, errs] of Object.entries(orderErrObj)) {
          if (p.includes(`/${ch.id}/`)) charErrs[p] = errs;
        }
        try {
          const { stdout } = await execFileAsync(
            process.execPath,
            [
              cliEntryPath,
              "__eval-char",
              outputDir,
              ch.id,
              String(stepDeg),
              String(seamBandPx),
              String(nowFixed),
              JSON.stringify(charErrs),
            ],
            { maxBuffer: 32 * 1024 * 1024 },
          );
          const parsedJson: unknown = JSON.parse(stdout);
          resultsByIndex[myIdx] = CharacterEvalChunkSchema.parse(parsedJson);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          workerErrorsByIndex[myIdx] =
            `character worker failed for ${ch.id}: ${msg}`;
        }
      }
    };
    await Promise.all(
      Array.from(
        { length: Math.min(requestedWorkers, characters.length) },
        () => runNext(),
      ),
    );
    for (let i = 0; i < characters.length; i++) {
      const ch = characters[i]!;
      const chunk = resultsByIndex[i];
      const expectedRowIds = new Set(
        rows.filter((r) => r.characterId === ch.id).map((r) => r.rowId),
      );
      if (!chunk) {
        const reason =
          workerErrorsByIndex[i] ??
          `character worker produced no result for ${ch.id}`;
        for (const r of rows) {
          if (r.characterId === ch.id) {
            updateRow(r.rowId, { status: "not measured", reason });
          }
        }
        continue;
      }
      const chunkCheck = validateCharacterEvalChunk(ch, expectedRowIds, chunk);
      if (!chunkCheck.ok) {
        for (const r of rows) {
          if (r.characterId === ch.id) {
            updateRow(r.rowId, {
              status: "not measured",
              reason: chunkCheck.reason,
            });
          }
        }
        continue;
      }
      for (const r of chunk.rows) {
        updateRow(r.rowId, {
          value: r.value,
          status: r.status,
          ...(r.reason !== undefined ? { reason: r.reason } : {}),
          ...(r.details !== undefined ? { details: r.details } : {}),
        });
      }
      refitPairsWay1.push(...chunk.refitPairsWay1);
      refitPairsWay2.push(...chunk.refitPairsWay2);
      if (chunk.anyRefitPairUnmeasurable) anyRefitPairUnmeasurable = true;
      const mergeStat = (
        dst: {
          passingPictures: number;
          totalPictures: number;
          totalCorrections: number;
          cantBeMeasuredPictures: string[];
        },
        src: {
          passingPictures: number;
          totalPictures: number;
          totalCorrections: number;
          cantBeMeasuredPictures: string[];
        },
      ) => {
        dst.passingPictures += src.passingPictures;
        dst.totalPictures += src.totalPictures;
        dst.totalCorrections += src.totalCorrections;
        dst.cantBeMeasuredPictures.push(...src.cantBeMeasuredPictures);
      };
      mergeStat(trialStatsByKind[ch.kind], chunk.trialStats);
      mergeStat(slice9NamesStatsByKind[ch.kind], chunk.slice9NamesStats);
      mergeStat(slice9PointsStatsByKind[ch.kind], chunk.slice9PointsStats);
    }
  } else
    for (const ch of characters) {
      const cutContext: Record<
        1 | 2,
        {
          posePic?: RgbaPicture;
          silhouette?: Extract<VerifiedSilhouette, { ok: true }>;
          marks?: HandMarksFile;
          presence?: PicturePresence;
          rig?: Rig;
          allJoints?: Record<string, Point2D>;
          rigErr?: string;
          rigBuildFailedReason?: string;
          poseSize?: NativeSize;
        }
      > = { 1: {}, 2: {} };

      // 1. Evaluate both cutting poses
      for (const cutIdx of [1, 2] as const) {
        await yieldToEventLoop();
        const sub = `cut-${String(cutIdx)}`;
        const picLabel = `${ch.id}:${sub}`;
        const cutRel = `stage-b/${ch.id}/${sub}`;
        const cutAbs = join(outputDir, cutRel);
        const marksRel = `${cutRel}/marks.json`;

        trialStatsByKind[ch.kind].totalPictures++;
        slice9NamesStatsByKind[ch.kind].totalPictures++;
        slice9PointsStatsByKind[ch.kind].totalPictures++;

        const poseArt = await door.getJobArtifact(
          `stage-b-${ch.id}-${sub}-pose`,
        );
        if (!poseArt.ok) {
          cutContext[cutIdx].rigErr = poseArt.reason;
          for (const m of allCutMeasurements) {
            updateRow(`${picLabel}:${m}`, {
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
          cutContext[cutIdx].rigErr = reason;
          for (const m of allCutMeasurements) {
            updateRow(`${picLabel}:${m}`, { status: "not measured", reason });
          }
          continue;
        }

        const marks = marksRes.marks;
        const presence = getPicturePresence(ch, marks);
        const size = poseSize.width;
        const posePic = await door.loadRgbaPicture(poseArt.absPath);
        cutContext[cutIdx].posePic = posePic;
        cutContext[cutIdx].marks = marks;
        cutContext[cutIdx].presence = presence;

        // Verified silhouette (Review-4 point 3: height comes ONLY from this verified outline!)
        const outlineArt = await door.getJobArtifact(
          `stage-b-${ch.id}-${sub}-outline`,
          poseSize,
        );
        const silhouette = await door.loadVerifiedSilhouette(outlineArt);
        if (silhouette.ok) cutContext[cutIdx].silhouette = silhouette;

        const markedMasks: Record<string, Uint8Array> = {};
        for (const [pId, pts] of Object.entries(marks.parts ?? {})) {
          markedMasks[normalizePartId(pId, ch.kind)] = rasterizePolygon(
            pts,
            size,
          );
        }
        const carryingArm = presence.hasProp ? marks.carryingArm : undefined;

        // 1A. Trial cut rows (prescribed inputs from ROW_REQUIREMENTS.trialCut)
        const tailGuard = door.checkNoUnscheduledTail(ch, cutRel, presence);
        const findHeadId = `stage-b-${ch.id}-${sub}-find-head`;
        const noheadId = `stage-b-${ch.id}-${sub}-nohead`;
        const noheadOutlineId = `stage-b-${ch.id}-${sub}-nohead-outline`;
        const headonlyId = `stage-b-${ch.id}-${sub}-headonly`;
        const findTailId = `stage-b-${ch.id}-${sub}-find-tail`;
        const reqRigJobIds = [
          findHeadId,
          noheadId,
          noheadOutlineId,
          headonlyId,
          ...(presence.hasTail ? [findTailId] : []),
        ];
        const rigArts = await door.requireJobs(reqRigJobIds, poseSize);

        const trialInputErr = !silhouette.ok
          ? silhouette.reason
          : !tailGuard.ok
            ? tailGuard.reason
            : !rigArts.ok
              ? rigArts.reason
              : undefined;

        if (trialInputErr) {
          cutContext[cutIdx].rigErr = trialInputErr;
          for (const m of trialMeasurements) {
            updateRow(`${picLabel}:${m}`, {
              status: "not measured",
              reason: trialInputErr,
            });
          }
        } else if (outlineArt.ok && silhouette.ok && rigArts.ok) {
          const corrRes = door.readCorrections(cutRel, "corrections.json");
          try {
            const rigBuild = await tryBuildRigFromDir(cutAbs, {
              ...FIXED_RIGBUILD_OPTIONS,
              size,
              verifiedInputs: {
                posePath: poseArt.absPath,
                outlinePath: outlineArt.absPath,
                findHeadPath: rigArts.artifacts[findHeadId]!.absPath,
                noheadPath: rigArts.artifacts[noheadId]!.absPath,
                noheadOutlinePath: rigArts.artifacts[noheadOutlineId]!.absPath,
                headonlyPath: rigArts.artifacts[headonlyId]!.absPath,
                findTailPath: presence.hasTail
                  ? rigArts.artifacts[findTailId]!.absPath
                  : null,
              },
            });

            const shapesJoints: Record<string, Point2D> = {};
            let gapInput: Parameters<typeof judgeCutPicture>[0]["gapInput"];

            if (rigBuild.ok) {
              const built = buildRigFromTrialBuild(ch, sub, rigBuild, size);
              cutContext[cutIdx].rig = built.rig;
              cutContext[cutIdx].allJoints = built.allJoints;
              for (const b of rigBuild.outputs.rig.bones) {
                shapesJoints[normalizePartId(b.id, ch.kind)] = b.joint;
              }
              const notchRadii: Record<string, number> = {};
              for (const limb of rigBuild.outputs.stats.limbs) {
                notchRadii[limb.id] = limb.cap;
                notchRadii[normalizePartId(limb.id, ch.kind)] = limb.cap;
              }
              gapInput = {
                rig: built.rig,
                partPictures: built.partPictures,
                restPicture: built.restPic,
                size,
                kind: ch.kind,
                stepDeg,
                bandScale: size / 1024,
                requireAllMovableBones: true,
                notchRadii,
                keepWorstRendered: false,
              };
            } else {
              cutContext[cutIdx].rigBuildFailedReason =
                `${sub} rig build failed: ${rigBuild.reason}`;
              shapesJoints["neck"] = rigBuild.neck;
              for (const l of rigBuild.limbs ?? []) {
                shapesJoints[normalizePartId(l.id, ch.kind)] = l.joint;
              }
            }

            const rawTrialParts: Record<string, Uint8Array> = rigBuild.ok
              ? rigBuild.outputs.retainedParts
              : rigBuild.parts;
            const mappedTrialParts = mapPartsByKind(rawTrialParts, ch.kind);
            const trialPartsSha = computePartsLookChecksum(
              mappedTrialParts,
              size,
            );
            const trialLookRes = door.readLookVerdict(
              cutRel,
              "look-verdict.json",
              trialPartsSha,
            );

            const orderedTrialLayers: Uint8Array[] = rigBuild.ok
              ? rigBuild.outputs.rig.parts
                  .map((p) => rigBuild.outputs.retainedParts[p.id])
                  .filter((b): b is Buffer => b !== undefined)
              : Object.values(rawTrialParts);

            const origRgba = rigBuild.ok
              ? rigBuild.outputs.original
              : rigBuild.original;
            const frontBody = rigBuild.ok
              ? rigBuild.outputs.parts["body"]
              : rigBuild.parts["body"];
            const intOverlap = rigBuild.ok
              ? rigBuild.outputs.intentionalOverlap
              : rigBuild.intentionalOverlap;
            const verdict = judgeCutPicture({
              size,
              kind: ch.kind,
              ...(carryingArm ? { carryingArm } : {}),
              ...(origRgba ? { originalRgba: origRgba } : {}),
              producedParts: rawTrialParts,
              ...(frontBody ? { frontBodyRgba: frontBody } : {}),
              orderedLayers: orderedTrialLayers,
              ...(!rigBuild.ok ? { cutFailureReason: rigBuild.reason } : {}),
              markedMasks,
              markedJoints: marks.joints,
              actualJoints: shapesJoints,
              characterHeight: silhouette.height,
              corrections: corrRes,
              visualLook: trialLookRes,
              expectedLookSha256: trialPartsSha,
              ...(gapInput ? { gapInput } : {}),
              inPlaceInput: {
                shiftError: rigBuild.ok
                  ? rigBuild.outputs.stats.shift.e
                  : rigBuild.inPlaceShift.e,
                sampledCorePixels: rigBuild.ok
                  ? rigBuild.outputs.stats.shift.sampledPixels
                  : rigBuild.inPlaceShift.sampledPixels,
              },
              ...(intOverlap ? { intentionalOverlap: intOverlap } : {}),
              seamBandPx,
            });

            const rowMap = new Map(verdict.rows.map((r) => [r.id, r]));
            const writeTrialRow = (
              targetKey: string,
              sourceId: (typeof verdict.rows)[number]["id"],
              extraDetails?: Record<string, unknown>,
            ) => {
              const r = rowMap.get(sourceId);
              if (!r) return;
              const safeVal =
                typeof r.value === "number" && !Number.isFinite(r.value)
                  ? null
                  : r.value;
              updateRow(`${picLabel}:${targetKey}`, {
                value: safeVal,
                status: r.status,
                ...(r.reason ? { reason: r.reason } : {}),
                ...(extraDetails ? { details: extraDetails } : {}),
              });
            };

            writeTrialRow("rest-difference", "rest-difference");
            writeTrialRow("unclaimed-pixels", "unclaimed-pixels");
            writeTrialRow("parts-missed", "parts-missed");
            writeTrialRow("left-right-swapped", "left-right-swapped");
            writeTrialRow("wrong-part-share", "wrong-part-share");
            writeTrialRow("body-stump", "body-stump", {
              worstLimbId: verdict.bodyStump.worstLimbId,
              area: verdict.bodyStump.area,
              maxReachPx: verdict.bodyStump.maxReachPx,
              place: verdict.bodyStump.place,
              perLimb: verdict.bodyStump.perLimb,
            });
            writeTrialRow("parts-look", "parts-look", {
              expectedPartsSha256: verdict.expectedPartsSha256,
            });
            writeTrialRow("gaps", "gaps");
            writeTrialRow("in-place", "in-place");
            writeTrialRow("joint-errors-shapes", "joint-errors");
            writeTrialRow("corrections", "corrections");

            if (verdict.status === "pass") {
              trialStatsByKind[ch.kind].passingPictures++;
            } else if (
              verdict.rows.some((r) => r.status === "can't be measured")
            ) {
              trialStatsByKind[ch.kind].cantBeMeasuredPictures.push(picLabel);
            }
            if (verdict.correctionCount !== null) {
              trialStatsByKind[ch.kind].totalCorrections +=
                verdict.correctionCount;
            }
          } catch (err) {
            // Only an explicit rig-builder refusal (`rigBuild.ok === false`) counts as a failed cut.
            // Any thrown error (e.g. a file disappearing after verification or an I/O/decode error)
            // leaves the picture `"not measured"`, withholds cohort summaries, and exits 1.
            const reason = `unexpected error measuring ${picLabel}: ${err instanceof Error ? err.message : String(err)}`;
            cutContext[cutIdx].rigErr = reason;
            for (const m of trialMeasurements) {
              updateRow(`${picLabel}:${m}`, { status: "not measured", reason });
            }
          }
        }

        // 1B. Slice 10 joints evaluation on cutting pose (Review-4 point 3: requires verified silhouette!)
        const s10Art = await door.getJobArtifact(
          `stage-b-${ch.id}-${sub}-joints`,
          poseSize,
        );
        let slice10JointsForCut: Record<string, Point2D> | undefined;
        if (!silhouette.ok) {
          updateRow(`${picLabel}:joint-errors-slice10`, {
            status: "not measured",
            reason: silhouette.reason,
          });
        } else if (!s10Art.ok) {
          updateRow(`${picLabel}:joint-errors-slice10`, {
            status: "not measured",
            reason: s10Art.reason,
          });
        } else {
          const saved = door.readVerifiedSlice10Joints(s10Art);
          slice10JointsForCut = normalizeJointMap(saved.joints);
          const errs = measureJointErrors(
            marks.joints,
            saved.joints,
            silhouette.height,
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
          updateRow(`${picLabel}:joint-errors-slice10`, {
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
            details: {
              characterHeight: silhouette.height,
              jointErrors: errs,
            },
          });
        }

        // 1C. Slice 9 (names & points) evaluated by the EXACT SAME `judgeCutPicture` function!
        for (const fpSpec of [
          {
            jobId: `stage-b-${ch.id}-${sub}-find-parts-names`,
            rowKey: "slice9-find-parts-names",
            correctionsFile: "corrections-slice9-names.json",
            lookFile: "look-verdict-slice9-names.json",
            statsMap: slice9NamesStatsByKind,
          },
          {
            jobId: `stage-b-${ch.id}-${sub}-find-parts-points`,
            rowKey: "slice9-find-parts-points",
            correctionsFile: "corrections-slice9-points.json",
            lookFile: "look-verdict-slice9-points.json",
            statsMap: slice9PointsStatsByKind,
          },
        ] as const) {
          await yieldToEventLoop();
          const fpArt = await door.getJobArtifact(fpSpec.jobId, poseSize);
          // Prescribed inputs from ROW_REQUIREMENTS: outline, slice10-joints (NO silent fallback!), find-parts output
          const fpMissing = !silhouette.ok
            ? silhouette.reason
            : !s10Art.ok || !slice10JointsForCut
              ? s10Art.ok
                ? "missing verified slice10 joints"
                : s10Art.reason
              : !fpArt.ok
                ? fpArt.reason
                : undefined;

          if (
            fpMissing ||
            !silhouette.ok ||
            !fpArt.ok ||
            !slice10JointsForCut
          ) {
            // Rule decided by the coordinator after the first full run:
            // when all required inputs are verified and the cutting job itself settled as `failed`
            // on those exact inputs, count the picture as failed for this way (never withhold cohort).
            if (
              silhouette.ok &&
              s10Art.ok &&
              slice10JointsForCut &&
              !fpArt.ok
            ) {
              const settledFail = await door.checkSettledCutFailure(
                fpSpec.jobId,
                poseSize,
              );
              if (settledFail.failedOnCurrentInputs) {
                updateRow(`${picLabel}:${fpSpec.rowKey}`, {
                  value: null,
                  status: "fail",
                  reason: settledFail.reason,
                  details: {
                    cutFailed: true,
                    coordinatorRule:
                      "decided by the coordinator after the first full run: a picture that a way can't cut at all has not passed that way",
                  },
                });
                continue;
              }
            }
            updateRow(`${picLabel}:${fpSpec.rowKey}`, {
              status: "not measured",
              reason: fpMissing ?? "missing verified Slice 9 inputs",
            });
            continue;
          }

          const saved = door.readVerifiedFindParts(fpArt);
          const cutout = buildCutoutRgba(posePic, silhouette.outline);
          const reqPartSet = new Set<string>(
            CHARACTER_KINDS[ch.kind].requiredParts,
          );
          const producedParts: Record<string, Uint8Array> = {};
          const unclearRequiredParts: string[] = [];

          for (const p of saved.parts) {
            const canon = normalizePartId(p.name, ch.kind);
            if (p.state !== "found") {
              if (reqPartSet.has(canon)) {
                unclearRequiredParts.push(`${canon} (${p.state})`);
              }
              continue;
            }
            producedParts[canon] = await door.loadMaskedPartRgba(
              p.claimedMaskRelPath,
              cutout,
            );
          }

          const { bones } = buildBonesFromJoints({
            character: ch,
            width: size,
            height: size,
            rect: silhouette.rect,
            joints: slice10JointsForCut,
            includeTail: false,
          });

          let gapInput: Parameters<typeof judgeCutPicture>[0]["gapInput"];
          const allReqPresent = CHARACTER_KINDS[ch.kind].requiredParts.every(
            (req) => producedParts[req] !== undefined,
          );
          if (allReqPresent && unclearRequiredParts.length === 0) {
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
              const pPic: RgbaPicture = {
                width: size,
                height: size,
                data: buf,
              };
              partPics[b.id] = pPic;
              cutPartsSpec.push({
                id: b.id,
                region: { x: 0, y: 0, width: size, height: size },
                picture: pPic,
                boneIds: [b.id],
              });
            }
            const s9Rig = buildRig({
              target: {
                kind: "element",
                id: `${ch.id}-${sub}-${fpSpec.rowKey}`,
              },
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
            gapInput = {
              rig: s9Rig.rig,
              partPictures: partPics,
              restPicture: cutout,
              size,
              kind: ch.kind,
              stepDeg,
              bandScale: size / 1024,
              requireAllMovableBones: true,
              keepWorstRendered: false,
            };
          }

          const partsSha = computePartsLookChecksum(producedParts, size);
          const corrRes = door.readCorrections(cutRel, fpSpec.correctionsFile);
          const lookRes = door.readLookVerdict(
            cutRel,
            fpSpec.lookFile,
            partsSha,
          );

          const verdict = judgeCutPicture({
            size,
            kind: ch.kind,
            ...(carryingArm ? { carryingArm } : {}),
            originalRgba: cutout.data,
            producedParts,
            unclearRequiredParts,
            markedMasks,
            corrections: corrRes,
            visualLook: lookRes,
            expectedLookSha256: partsSha,
            ...(gapInput ? { gapInput } : {}),
            seamBandPx,
          });

          const reasons = summarizeCutVerdictReasons(verdict);
          if (verdict.status === "pass") {
            fpSpec.statsMap[ch.kind].passingPictures++;
          } else if (
            verdict.rows.some((r) => r.status === "can't be measured")
          ) {
            fpSpec.statsMap[ch.kind].cantBeMeasuredPictures.push(picLabel);
          }
          if (verdict.correctionCount !== null) {
            fpSpec.statsMap[ch.kind].totalCorrections +=
              verdict.correctionCount;
          }

          updateRow(`${picLabel}:${fpSpec.rowKey}`, {
            value:
              verdict.status === "not measured" ||
              verdict.status === "can't be measured"
                ? null
                : verdict.unclaimed.share,
            status: verdict.status,
            ...(reasons.length > 0 ? { reason: reasons.join("; ") } : {}),
            details: {
              expectedPartsSha256: verdict.expectedPartsSha256,
              restDifferenceShare: verdict.restDifference.share,
              unclaimedShare: verdict.unclaimed.share,
              missed: verdict.partsMissed,
              unclearParts: unclearRequiredParts,
              swapped: verdict.leftRightSwapped,
              wrongPartMaxShare: verdict.wrongPartShares.reduce(
                (m, w) => Math.max(m, w.share),
                0,
              ),
              bodyStump: {
                passed: verdict.bodyStump.passed,
                area: verdict.bodyStump.area,
                maxReachPx: verdict.bodyStump.maxReachPx,
                place: verdict.bodyStump.place,
                perLimb: verdict.bodyStump.perLimb,
              },
              maxNewGapPixels: verdict.gaps?.maxNewGapPixels ?? null,
              gapsPassed: verdict.gaps?.passed ?? false,
              correctionCount: verdict.correctionCount,
              rows: verdict.rows,
            },
          });
        }
      }

      const evalBothRefitWays = async (p: {
        pairId: string;
        previousRig: Rig;
        oldSil: Extract<VerifiedSilhouette, { ok: true }>;
        oldJoints: Record<string, Point2D>;
        oldHasTail: boolean;
        oldLabel: string;
        newPic: RgbaPicture;
        newSil: Extract<VerifiedSilhouette, { ok: true }>;
        newMarks: HandMarksFile;
        newHasTail: boolean;
        newLabel: string;
        jointsJobId: string;
        newSize: NativeSize;
      }) => {
        await yieldToEventLoop();
        const tailOnlyOnOneSide = p.oldHasTail !== p.newHasTail;
        const omitTail = !p.oldHasTail || !p.newHasTail;
        const tailOmittedReason = tailOnlyOnOneSide
          ? `tail absent in ${!p.oldHasTail ? p.oldLabel : p.newLabel}; tail takes no part in this refit`
          : undefined;
        const effectivePrevRig = omitTail
          ? stripTailFromRig(p.previousRig)
          : p.previousRig;
        const effectiveOldJoints = omitTail
          ? stripTailFromJointMap(p.oldJoints)
          : p.oldJoints;
        const effectiveMarkedJoints = omitTail
          ? stripTailFromJointMap(p.newMarks.joints)
          : p.newMarks.joints;

        const cutout = buildCutoutRgba(p.newPic, p.newSil.outline);
        const moved = moveJointsByOutlineRect(
          effectiveOldJoints,
          p.oldSil.rect,
          p.newSil.rect,
        );
        const eval1 = evaluateRefitPair({
          pairId: p.pairId,
          kind: ch.kind,
          previousRig: effectivePrevRig,
          oldOutline: p.oldSil.outline,
          newOutline: p.newSil.outline,
          newPicture: cutout,
          newVariant: makeVariant(
            `${p.pairId}-w1`,
            cutout.width,
            cutout.height,
          ),
          placedJoints: moved,
          markedChangedJoints: effectiveMarkedJoints,
          changedCharacterHeight: p.newSil.height,
          bandScale: cutout.width / 1024,
          stepDeg,
        });
        if (!eval1.measurable) anyRefitPairUnmeasurable = true;
        applyRefitRow(
          `${p.pairId}:refit-outline-rect`,
          eval1,
          refitPairsWay1,
          tailOmittedReason,
        );

        const s10Art = await door.getJobArtifact(p.jointsJobId, p.newSize);
        if (!s10Art.ok) {
          updateRow(`${p.pairId}:refit-slice10-model`, {
            status: "not measured",
            reason: s10Art.reason,
          });
        } else {
          const saved = door.readVerifiedSlice10Joints(s10Art);
          const effectiveModelJoints = omitTail
            ? stripTailFromJointMap(saved.joints)
            : saved.joints;
          const effectiveModelTips = saved.tips
            ? omitTail
              ? stripTailFromJointMap(saved.tips)
              : saved.tips
            : undefined;
          const eval2 = evaluateRefitPair({
            pairId: p.pairId,
            kind: ch.kind,
            previousRig: effectivePrevRig,
            oldOutline: p.oldSil.outline,
            newOutline: p.newSil.outline,
            newPicture: cutout,
            newVariant: makeVariant(
              `${p.pairId}-w2`,
              cutout.width,
              cutout.height,
            ),
            placedJoints: effectiveModelJoints,
            ...(effectiveModelTips ? { placedTips: effectiveModelTips } : {}),
            markedChangedJoints: effectiveMarkedJoints,
            changedCharacterHeight: p.newSil.height,
            bandScale: cutout.width / 1024,
            stepDeg,
          });
          if (!eval2.measurable) anyRefitPairUnmeasurable = true;
          applyRefitRow(
            `${p.pairId}:refit-slice10-model`,
            eval2,
            refitPairsWay2,
            tailOmittedReason,
          );
        }
      };

      // 2. Cutting-pose refit pair: cut-1 -> cut-2
      // Review-4 point 4: REQUIRES verified cut-1 trial rig (NO fallback to single-body rig from marks!)
      {
        const pairId = `${ch.id}:cut-1-vs-cut-2`;
        const row1 = `${pairId}:refit-outline-rect`;
        const row2 = `${pairId}:refit-slice10-model`;
        const c1 = cutContext[1];
        const c2 = cutContext[2];

        const pairMissing =
          !c1.rig && !c1.rigBuildFailedReason
            ? (c1.rigErr ?? `missing verified cut-1 rig for ${pairId}`)
            : !c1.silhouette
              ? `missing verified cut-1 outline for ${pairId}`
              : !c2.posePic || !c2.poseSize
                ? `missing verified cut-2 pose for ${pairId}`
                : !c2.silhouette
                  ? `missing verified cut-2 outline for ${pairId}`
                  : !c2.marks
                    ? `missing valid cut-2 marks for ${pairId}`
                    : undefined;

        if (pairMissing) {
          updateRow(row1, { status: "not measured", reason: pairMissing });
          updateRow(row2, { status: "not measured", reason: pairMissing });
        } else if (c1.rigBuildFailedReason || !c1.rig || !c1.allJoints) {
          // Rule decided by the coordinator after the first full run:
          // a refit that can't be built is a bad refit at the number of its two outlines (which needs no rig);
          // it can only lower the limit and never withholds the refit limit.
          const reason =
            c1.rigBuildFailedReason ?? `cut-1 rig build failed for ${pairId}`;
          const outlineNum =
            c1.silhouette && c2.silhouette
              ? computeRefitNumber(c1.silhouette.outline, c2.silhouette.outline)
              : null;
          if (outlineNum?.measurable) {
            const badReason = `${reason}; counted as bad refit at outline number (decided by the coordinator after the first full run)`;
            const badEval: RefitPairEvaluation = {
              pairId,
              refitNumber: outlineNum.alignedShare,
              unalignedRefitNumber: outlineNum.unalignedShare,
              bad: true,
              badReasons: [badReason],
              measurable: true,
            };
            refitPairsWay1.push(badEval);
            refitPairsWay2.push({
              ...badEval,
              badReasons: [...badEval.badReasons],
            });
            const badDetails = {
              unalignedRefitNumber: outlineNum.unalignedShare,
              rigBuildFailed: true,
              coordinatorRule:
                "decided by the coordinator after the first full run: a refit that can't be built is a bad refit at the number of its two outlines",
            };
            updateRow(row1, {
              value: outlineNum.alignedShare,
              status: "fail",
              reason: badReason,
              details: badDetails,
            });
            updateRow(row2, {
              value: outlineNum.alignedShare,
              status: "fail",
              reason: badReason,
              details: badDetails,
            });
          } else {
            anyRefitPairUnmeasurable = true;
            updateRow(row1, {
              value: null,
              status: "can't be measured",
              reason,
            });
            updateRow(row2, {
              value: null,
              status: "can't be measured",
              reason,
            });
          }
        } else if (
          c1.silhouette &&
          c1.presence &&
          c2.posePic &&
          c2.silhouette &&
          c2.marks &&
          c2.presence &&
          c2.poseSize
        ) {
          await evalBothRefitWays({
            pairId,
            previousRig: c1.rig,
            oldSil: c1.silhouette,
            oldJoints: c1.allJoints,
            oldHasTail: c1.presence.hasTail,
            oldLabel: "cut-1",
            newPic: c2.posePic,
            newSil: c2.silhouette,
            newMarks: c2.marks,
            newHasTail: c2.presence.hasTail,
            newLabel: "cut-2",
            jointsJobId: `stage-b-${ch.id}-cut-2-joints`,
            newSize: c2.poseSize,
          });
        }
      }

      // 3. Changed-artwork refit pairs: finished -> redraw-1 and finished -> redraw-2
      const finArt = await door.getAcceptedFinished(ch);
      const finOutlineArt = finArt.ok
        ? await door.getJobArtifact(
            `stage-b-${ch.id}-finished-outline`,
            finArt.nativeSize,
          )
        : finArt;
      const finSil = await door.loadVerifiedSilhouette(finOutlineArt);
      const finMarksRes = marksMap.get(`stage-a/${ch.id}/marks.json`);

      let finishedBase:
        | {
            silhouette: Extract<VerifiedSilhouette, { ok: true }>;
            rig: Rig;
            allJoints: Record<string, Point2D>;
            presence: PicturePresence;
          }
        | undefined;
      const finishedErr = !finArt.ok
        ? finArt.reason
        : !finSil.ok
          ? finSil.reason
          : !finMarksRes?.valid
            ? `invalid finished marks (stage-a/${ch.id}/marks.json): ${(finMarksRes?.errors ?? ["missing"]).join("; ")}`
            : undefined;

      if (!finishedErr && finArt.ok && finSil.ok && finMarksRes?.valid) {
        const finPic = await door.loadRgbaPicture(finArt.absPath);
        const finPresence = getPicturePresence(ch, finMarksRes.marks);
        const built = buildSingleBodyRigForFinished({
          character: ch,
          picture: finPic,
          outline: finSil.outline,
          rect: finSil.rect,
          marks: finMarksRes.marks,
          presence: finPresence,
        });
        finishedBase = {
          silhouette: finSil,
          rig: built.rig,
          allJoints: built.allJoints,
          presence: finPresence,
        };
      }

      for (const redrawIdx of [1, 2] as const) {
        const sub = `redraw-${String(redrawIdx)}`;
        const pairId = `${ch.id}:${sub}`;
        const row1 = `${pairId}:refit-outline-rect`;
        const row2 = `${pairId}:refit-slice10-model`;

        if (!finishedBase) {
          const reason = finishedErr ?? "missing verified finished reference";
          updateRow(row1, { status: "not measured", reason });
          updateRow(row2, { status: "not measured", reason });
          continue;
        }

        const changedArt = await door.getJobArtifact(`stage-b-${ch.id}-${sub}`);
        const changedOutlineArt = changedArt.ok
          ? await door.getJobArtifact(
              `stage-b-${ch.id}-${sub}-outline`,
              changedArt.nativeSize,
            )
          : changedArt;
        const changedSil = await door.loadVerifiedSilhouette(changedOutlineArt);
        const changedMarksRes = marksMap.get(
          `stage-b/${ch.id}/${sub}/marks.json`,
        );

        const redrawErr = !changedArt.ok
          ? changedArt.reason
          : !changedSil.ok
            ? changedSil.reason
            : !changedMarksRes?.valid
              ? `invalid changed marks (stage-b/${ch.id}/${sub}/marks.json): ${(changedMarksRes?.errors ?? ["missing"]).join("; ")}`
              : undefined;

        if (
          redrawErr ||
          !changedArt.ok ||
          !changedSil.ok ||
          !changedMarksRes?.valid
        ) {
          const reason = redrawErr ?? `missing verified inputs for ${pairId}`;
          updateRow(row1, { status: "not measured", reason });
          updateRow(row2, { status: "not measured", reason });
          continue;
        }

        const changedPic = await door.loadRgbaPicture(changedArt.absPath);
        const changedPresence = getPicturePresence(ch, changedMarksRes.marks);
        await evalBothRefitWays({
          pairId,
          previousRig: finishedBase.rig,
          oldSil: finishedBase.silhouette,
          oldJoints: finishedBase.allJoints,
          oldHasTail: finishedBase.presence.hasTail,
          oldLabel: "finished",
          newPic: changedPic,
          newSil: changedSil,
          newMarks: changedMarksRes.marks,
          newHasTail: changedPresence.hasTail,
          newLabel: sub,
          jointsJobId: `stage-b-${ch.id}-${sub}-joints`,
          newSize: changedArt.nativeSize,
        });
      }
    }

  // 4. Cohort limits, per-kind decisions, and per-kind better-way choices.
  // - Any `"not measured"` base row withholds ALL 8 cohort rows.
  // - Review-4 point 7: `"can't be measured"` does NOT withhold kind sums or better-way
  //   (the picture counts as not passed and is named), while an unmeasurable refit pair
  //   withholds BOTH refit limits because they require all 36 pairs.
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
        if (anyRefitPairUnmeasurable) {
          const badIds = cohort.pairs
            .filter((p) => !p.measurable)
            .map((p) => p.pairId);
          updateRow(cohort.rowId, {
            value: null,
            status: "not measured",
            reason: `withheld: refit limit requires all 36 measurable pairs (can't be measured: ${badIds.join(", ") || "pair"})`,
          });
          continue;
        }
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
          cantBeMeasuredPictures:
            trialStatsByKind.upright.cantBeMeasuredPictures,
        },
        bird: {
          passedCount: trialStatsByKind.bird.passingPictures,
          totalCount: trialStatsByKind.bird.totalPictures,
          cantBeMeasuredPictures: trialStatsByKind.bird.cantBeMeasuredPictures,
        },
        "four-legs": {
          passedCount: trialStatsByKind["four-legs"].passingPictures,
          totalCount: trialStatsByKind["four-legs"].totalPictures,
          cantBeMeasuredPictures:
            trialStatsByKind["four-legs"].cantBeMeasuredPictures,
        },
      });
      for (const kind of ["upright", "bird", "four-legs"] as const) {
        const d = kindDecisions[kind];
        const cantNote =
          d.cantBeMeasuredPictures.length > 0
            ? `can't be measured (counted as not passed): ${d.cantBeMeasuredPictures.join(", ")}`
            : undefined;
        const failReason =
          d.status === "fail"
            ? `${String(d.passedCount)} of ${String(d.totalCount)} passed (< ${String(UPRIGHT_AUTO_CUT_MIN_PASS)})${cantNote ? `; ${cantNote}` : ""}`
            : cantNote;
        const cuttingHint = CHARACTER_KINDS[kind].cuttingHint;
        updateRow(`cohort:kind-decision:${kind}`, {
          value: d.passedCount,
          status: d.status,
          ...(failReason ? { reason: failReason } : {}),
          details: {
            passedCount: d.passedCount,
            totalCount: d.totalCount,
            autoCutApproved: d.autoCutApproved,
            rule: d.rule,
            cantBeMeasuredPictures: d.cantBeMeasuredPictures,
            ...(cuttingHint ? { cuttingHint } : {}),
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

  return finalize();
}
