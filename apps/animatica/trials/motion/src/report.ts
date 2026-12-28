import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";
import { Clip, type Movement } from "@slotbench/motion";
import { CHANGE_REQUESTS, FIXED_CASES, PICTURE_PAIRS } from "./fixed-set.js";
import {
  requestWantsLoop,
  scoreChangeRequest,
  scoreFourVersionsDifferVisibly,
  scoreJoints,
  scorePicturePairsTotal,
  validateAndRepairClip,
} from "./scoring.js";
import { getSubject, SUBJECTS, subjectTextures } from "./subjects.js";
import type { GenerationWay } from "./types.js";

export type ModelWayReport = {
  modelId: string;
  way: GenerationWay;
  totalGenerate: number;
  validCount: number;
  validRate: number;
  repairCount: number;
  repairedHelpedCount: number;
  rawOutOfRangeCount: number;
  stillCount: number;
  loopMismatchCount: number;
  whatIfIdenticalRepeatCount: number;
  whatIfValidCount: number;
  differCasesPass: number;
  differCasesTotal: number;
  keptCasesCount: number | null;
  ownerJudgedCount: number | null;
  ownerScoreLabel: string | null;
  changePassAsRun: number;
  changePassCorrected: number;
  changeTotal: number;
  changeCorrectionDiffs: {
    taskId: string;
    request: string;
    asRunPassed: boolean;
    correctedPassed: boolean;
  }[];
  otherClipsChanged: number;
  warmMaxMs: number | null;
  warmMedianMs: number | null;
  warmOverCount: number;
  warmBatchCount: number;
  coldMaxMs: number | null;
  coldMedianMs: number | null;
  coldOverCount: number;
  coldBatchCount: number;
  coldMeasurements: {
    name: string;
    llamaColdMs: number;
    comfyColdMs: number | null;
    vramWaitMs: number | null;
  }[];
  passesAutomatic: boolean;
  failures: {
    taskId: string;
    taskKind: string;
    finishReason: string;
    error: string;
  }[];
  tokens: {
    totalPromptChars: number;
    totalResponseChars: number;
    estPromptTokens: number;
    estResponseTokens: number;
    meanElapsedMs: number | null;
  };
};

export type ModelStandaloneReport = {
  modelId: string;
  joints: {
    count: number;
    meanNormError: number | null;
    baselineMeanNormError: number | null;
    beatsBaseline: boolean;
    perSubject: {
      subjectId: string;
      subjectName: string;
      modelMeanNorm: number;
      baselineMeanNorm: number;
      beatsBaseline: boolean;
    }[];
  };
  pairDiff: {
    count: number;
    status: "pending_blind_judge" | "scored";
    listedRecall: number | null;
    maxFalsePerPair: number | null;
    passes: boolean | null;
  };
};

export const PairJudgmentsFileSchema = z.object({
  modelId: z.string(),
  judge: z.string(),
  pairs: z.array(
    z.object({
      pairId: z.string(),
      statements: z.array(
        z.object({
          text: z.string(),
          verdict: z.enum(["right-listed", "right-unlisted", "false"]),
          reason: z.string(),
          covers: z.array(z.number().int()),
        }),
      ),
    }),
  ),
});

export type OwnerControlScore = {
  roundIndex: number;
  itemId: string;
  caseId?: string;
  keptSlots: string[];
  none: boolean;
  judged: boolean;
};

export type FixedReport = {
  rawAnswersBaselineCommit: string;
  scoringUpdatedAfterRun: boolean;
  scoringChangesNote: string;
  models: ModelStandaloneReport[];
  modelWays: ModelWayReport[];
  passingPairs: { modelId: string; way: GenerationWay }[];
  selectedPairs: { modelId: string; way: GenerationWay }[];
  usedFallbackBest: boolean;
  ownerControls: OwnerControlScore[];
};

const CaseRecordLooseSchema = z
  .object({
    taskId: z.string(),
    taskKind: z.enum(["generate", "change", "joints", "pair-diff"]),
    modelId: z.string(),
    way: z.enum(["direct", "moves"]).optional(),
    caseId: z.string().optional(),
    versionIndex: z.number().optional(),
    batchSize: z.number().optional(),
    prompt: z.string(),
    rawResponse: z.string(),
    repairedResponse: z.string().optional(),
    valid: z.boolean(),
    repairCount: z.number(),
    rawOutOfRange: z.array(z.string()).optional(),
    still: z.boolean().optional(),
    elapsedMs: z.number(),
    batchWarmMs: z.number().optional(),
    batchColdMs: z.number().optional(),
    finishReason: z.string().optional(),
    error: z.string().optional(),
    convertedJoints: z
      .array(z.object({ name: z.string(), x: z.number(), y: z.number() }))
      .optional(),
  })
  .passthrough();

type LooseRecord = z.infer<typeof CaseRecordLooseSchema>;

function readJsonlRecords(path: string): LooseRecord[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .map((l) => CaseRecordLooseSchema.parse(JSON.parse(l)));
}

function median(nums: readonly number[]): number | null {
  if (nums.length === 0) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function buildFixedReport(options: {
  fixedDir: string;
  warmupDir?: string;
  judgeAnswersPath?: string;
  judgeKeyPath?: string;
  pairJudgmentFiles?: Readonly<Record<string, string>>;
  models?: readonly string[];
}): FixedReport {
  const modelIds = options.models ?? [
    "Qwen3.5-2B",
    "Qwen3-VL-8B-Instruct",
    "Qwen4-35B-A3B",
  ];

  const modelStandalones: ModelStandaloneReport[] = [];
  const modelWays: ModelWayReport[] = [];

  for (const modelId of modelIds) {
    const genDir = join(options.fixedDir, modelId, "generate");
    const exactDir = join(options.fixedDir, modelId, "exact");
    const genRecords = readJsonlRecords(join(genDir, "results.jsonl"));
    const exactRecords = readJsonlRecords(join(exactDir, "results.jsonl"));

    // Fixed cold-* benchmarks under fixedDir/<modelId>/cold-*
    const modelDir = join(options.fixedDir, modelId);
    const coldMeasurementsByWay: Record<
      GenerationWay,
      ModelWayReport["coldMeasurements"]
    > = {
      direct: [],
      moves: [],
    };
    if (existsSync(modelDir)) {
      const coldDirs = readdirSync(modelDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && d.name.startsWith("cold-"))
        .map((d) => d.name)
        .sort();
      for (const cd of coldDirs) {
        const coldPath = join(modelDir, cd, "cold-benchmark.json");
        if (!existsSync(coldPath)) continue;
        const coldRecs = readJsonlRecords(join(modelDir, cd, "results.jsonl"));
        const gen4 = coldRecs.filter(
          (r) =>
            r.taskKind === "generate" &&
            r.modelId === modelId &&
            typeof r.caseId === "string" &&
            r.caseId.length > 0 &&
            (r.way === "direct" || r.way === "moves") &&
            typeof r.versionIndex === "number" &&
            r.rawResponse.length > 0,
        );
        if (gen4.length !== 4) continue;
        const caseId0 = gen4[0]!.caseId!;
        const way0 = gen4[0]!.way!;
        const distinctVersions = new Set(gen4.map((r) => r.versionIndex!));
        if (
          distinctVersions.size !== 4 ||
          !gen4.every((r) => r.caseId === caseId0 && r.way === way0)
        ) {
          continue;
        }
        const parsed = z
          .object({
            llamaColdMs: z.number().optional(),
            comfyColdMs: z.number().optional(),
            vramWaitMs: z.number().optional(),
          })
          .parse(JSON.parse(readFileSync(coldPath, "utf8")));
        if (typeof parsed.llamaColdMs === "number") {
          coldMeasurementsByWay[way0].push({
            name: cd,
            llamaColdMs: parsed.llamaColdMs,
            comfyColdMs: parsed.comfyColdMs ?? null,
            vramWaitMs: parsed.vramWaitMs ?? null,
          });
        }
      }
    }
    // Fallback to warmupDir only if fixed cold-* is absent (direct only)
    if (coldMeasurementsByWay.direct.length === 0 && options.warmupDir) {
      const coldPath = join(
        options.warmupDir,
        `${modelId}-cold`,
        "cold-benchmark.json",
      );
      if (existsSync(coldPath)) {
        const parsed = z
          .object({
            llamaColdMs: z.number().optional(),
            comfyColdMs: z.number().optional(),
            vramWaitMs: z.number().optional(),
          })
          .parse(JSON.parse(readFileSync(coldPath, "utf8")));
        if (typeof parsed.llamaColdMs === "number") {
          coldMeasurementsByWay.direct.push({
            name: "warmup-cold",
            llamaColdMs: parsed.llamaColdMs,
            comfyColdMs: parsed.comfyColdMs ?? null,
            vramWaitMs: parsed.vramWaitMs ?? null,
          });
        }
      }
    }

    // Standalone: joints
    const jointRecs = exactRecords.filter((r) => r.taskKind === "joints");
    let jointModelSum = 0;
    let jointBaseSum = 0;
    let jointCount = 0;
    const perSubject: ModelStandaloneReport["joints"]["perSubject"] = [];
    for (const r of jointRecs) {
      const subjId = r.taskId.split(":").pop() ?? "";
      const subj = SUBJECTS.find((s) => s.id === subjId);
      if (!subj) continue;
      if (r.valid && r.convertedJoints) {
        const res = scoreJoints(
          subj.markedJoints,
          r.convertedJoints,
          subj.baselineJoints,
          subj.bbox,
        );
        jointModelSum += res.modelMeanNorm;
        jointBaseSum += res.baselineMeanNorm;
        jointCount++;
        perSubject.push({
          subjectId: subj.id,
          subjectName: subj.name,
          modelMeanNorm: res.modelMeanNorm,
          baselineMeanNorm: res.baselineMeanNorm,
          beatsBaseline: res.beatsBaseline,
        });
      }
    }
    const meanNormError = jointCount > 0 ? jointModelSum / jointCount : null;
    const baselineMeanNormError =
      jointCount > 0 ? jointBaseSum / jointCount : null;
    const beatsBaseline =
      meanNormError !== null &&
      baselineMeanNormError !== null &&
      meanNormError < baselineMeanNormError;

    // Standalone: pair-diff (per-model pair-judgments.json)
    const pairRecs = exactRecords.filter((r) => r.taskKind === "pair-diff");
    let pairStatus: "pending_blind_judge" | "scored" = "pending_blind_judge";
    let listedRecall: number | null = null;
    let maxFalsePerPair: number | null = null;
    let pairPasses: boolean | null = null;
    const explicitPairFile = options.pairJudgmentFiles?.[modelId];
    const defaultPairFile = join(
      options.fixedDir,
      modelId,
      "pair-judgments.json",
    );
    const pairFilePath =
      explicitPairFile ??
      (existsSync(defaultPairFile) ? defaultPairFile : undefined);
    if (pairFilePath) {
      if (!existsSync(pairFilePath)) {
        throw new Error(
          `Missing pair judgments file for ${modelId}: ${pairFilePath}`,
        );
      }
      const parsedFile = PairJudgmentsFileSchema.parse(
        JSON.parse(readFileSync(pairFilePath, "utf8")),
      );
      if (parsedFile.modelId !== modelId) {
        throw new Error(
          `pair-judgments.json modelId mismatch: expected ${modelId}, got ${parsedFile.modelId}`,
        );
      }
      const tot = scorePicturePairsTotal(PICTURE_PAIRS, parsedFile.pairs);
      pairStatus = "scored";
      listedRecall = tot.recall;
      maxFalsePerPair = tot.maxFalsePerPair;
      pairPasses = tot.passed;
    }

    modelStandalones.push({
      modelId,
      joints: {
        count: jointRecs.length,
        meanNormError,
        baselineMeanNormError,
        beatsBaseline,
        perSubject,
      },
      pairDiff: {
        count: pairRecs.length,
        status: pairStatus,
        listedRecall,
        maxFalsePerPair,
        passes: pairPasses,
      },
    });

    // Change requests (shared across ways for the model): score both as-run and corrected (loop: null -> no loop)
    const chgRecs = exactRecords.filter((r) => r.taskKind === "change");
    const chgById = new Map(chgRecs.map((r) => [r.taskId, r]));
    let changePassAsRun = 0;
    let changePassCorrected = 0;
    const changeCorrectionDiffs: ModelWayReport["changeCorrectionDiffs"] = [];
    for (const chg of CHANGE_REQUESTS) {
      const rec = chgById.get(`chg:${modelId}:${chg.id}`);
      if (!rec) continue;
      let asRunPassed = false;
      let correctedPassed = false;
      try {
        const rawObj: unknown = JSON.parse(
          rec.repairedResponse ?? rec.rawResponse,
        );
        if (rec.valid) {
          const parsedAsRun = Clip.parse(rawObj);
          const docAsRun = {
            ...chg.baseDocument,
            clips: chg.baseDocument.clips.map((c) =>
              c.id === chg.targetClipId ? parsedAsRun : c,
            ),
          };
          asRunPassed = scoreChangeRequest(chg, docAsRun).passed;
        }
        if (
          typeof rawObj === "object" &&
          rawObj !== null &&
          !Array.isArray(rawObj)
        ) {
          const hasNullLoop = "loop" in rawObj && rawObj.loop === null;
          const normalized = hasNullLoop
            ? Object.fromEntries(
                Object.entries(rawObj).filter(([k]) => k !== "loop"),
              )
            : rawObj;
          const parsedCorr = Clip.parse(normalized);
          const docCorr = {
            ...chg.baseDocument,
            clips: chg.baseDocument.clips.map((c) =>
              c.id === chg.targetClipId ? parsedCorr : c,
            ),
          };
          correctedPassed = scoreChangeRequest(chg, docCorr).passed;
        }
      } catch {
        // invalid JSON or Clip
      }
      if (asRunPassed) changePassAsRun++;
      if (correctedPassed) changePassCorrected++;
      if (asRunPassed !== correctedPassed) {
        changeCorrectionDiffs.push({
          taskId: rec.taskId,
          request: chg.request,
          asRunPassed,
          correctedPassed,
        });
      }
    }

    // Per way: direct and moves
    for (const way of ["direct", "moves"] as const) {
      const wayRecs = genRecords.filter(
        (r) => r.taskKind === "generate" && r.way === way,
      );
      const validRecs = wayRecs.filter((r) => r.valid);
      const validRate =
        wayRecs.length > 0 ? validRecs.length / wayRecs.length : 0;
      const repairCount = wayRecs.filter((r) => r.repairCount > 0).length;
      const repairedHelpedCount = wayRecs.filter(
        (r) => r.repairCount > 0 && r.valid,
      ).length;
      const rawOutOfRangeCount = wayRecs.filter(
        (r) => (r.rawOutOfRange?.length ?? 0) > 0,
      ).length;
      const stillCount = validRecs.filter((r) => r.still).length;
      let whatIfIdenticalRepeatCount = 0;
      if (way === "direct") {
        for (const r of wayRecs) {
          if (r.valid) continue;
          if (!r.error?.includes("already has a track for this bone")) continue;
          try {
            const parsed = z
              .object({
                bones: z.array(
                  z.object({ boneId: z.string(), keys: z.unknown() }),
                ),
              })
              .parse(JSON.parse(r.repairedResponse ?? r.rawResponse));
            const seen = new Map<string, string>();
            let hasDuplicateDifferent = false;
            let hasDuplicateIdentical = false;
            for (const b of parsed.bones) {
              const ser = JSON.stringify(b.keys);
              const prev = seen.get(b.boneId);
              if (prev !== undefined) {
                if (prev === ser) hasDuplicateIdentical = true;
                else hasDuplicateDifferent = true;
              } else {
                seen.set(b.boneId, ser);
              }
            }
            if (hasDuplicateIdentical && !hasDuplicateDifferent) {
              whatIfIdenticalRepeatCount++;
            }
          } catch {
            // ignore
          }
        }
      }
      const whatIfValidCount = validRecs.length + whatIfIdenticalRepeatCount;

      let loopMismatchCount = 0;
      let differCasesPass = 0;
      const caseById = new Map(FIXED_CASES.map((c) => [c.id, c]));

      for (const fc of FIXED_CASES) {
        const subj = getSubject(fc.subjectId);
        const textures = subjectTextures(subj);
        const clips: Movement[] = [];
        for (let v = 0; v < 4; v++) {
          const rec = wayRecs.find(
            (r) => r.caseId === fc.id && r.versionIndex === v,
          );
          if (!rec || !rec.valid) continue;
          const val = validateAndRepairClip(
            rec.repairedResponse ?? rec.rawResponse,
            subj.rig,
            `${fc.id}-v${v}`,
            `${fc.id}-v${v}`,
            way,
          );
          if (val.valid && val.clip?.kind === "movement") {
            clips.push(val.clip);
            if (Boolean(val.clip.loop) !== requestWantsLoop(fc.request)) {
              loopMismatchCount++;
            }
          }
        }
        if (
          clips.length === 4 &&
          scoreFourVersionsDifferVisibly(subj.rig, clips, textures)
        ) {
          differCasesPass++;
        }
      }

      const warmTimes = wayRecs
        .filter((r) => r.batchSize === 4 && typeof r.batchWarmMs === "number")
        .map((r) => r.batchWarmMs!);
      const coldTimes = wayRecs
        .filter((r) => r.batchSize === 4 && typeof r.batchColdMs === "number")
        .map((r) => r.batchColdMs!);
      const coldMeasurements = coldMeasurementsByWay[way];
      if (coldTimes.length === 0 && coldMeasurements.length > 0) {
        for (const cm of coldMeasurements) {
          coldTimes.push(cm.llamaColdMs);
        }
      }

      const warmMaxMs = warmTimes.length > 0 ? Math.max(...warmTimes) : null;
      const warmMedianMs = median(warmTimes);
      const warmOverCount = warmTimes.filter((t) => t > 60_000).length;
      const coldMaxMs = coldTimes.length > 0 ? Math.max(...coldTimes) : null;
      const coldMedianMs = median(coldTimes);
      const coldOverCount = coldTimes.filter((t) => t > 150_000).length;

      const allCombined = [...wayRecs, ...exactRecords];
      const failures = allCombined
        .filter((r) => !r.valid)
        .map((r) => ({
          taskId: r.taskId,
          taskKind: r.taskKind,
          finishReason: r.finishReason ?? "unknown",
          error: r.error ?? "failed",
        }));

      const totalPromptChars = wayRecs.reduce(
        (acc, r) => acc + r.prompt.length,
        0,
      );
      const totalResponseChars = wayRecs.reduce(
        (acc, r) => acc + r.rawResponse.length,
        0,
      );
      const meanElapsedMs =
        wayRecs.length > 0
          ? wayRecs.reduce((acc, r) => acc + r.elapsedMs, 0) / wayRecs.length
          : null;

      const passesAutomatic =
        wayRecs.length > 0 &&
        validRate >= 0.95 &&
        differCasesPass >= 18 &&
        changePassCorrected >= 27 &&
        warmMedianMs !== null &&
        warmMedianMs <= 60_000 &&
        coldMedianMs !== null &&
        coldMedianMs <= 150_000;

      modelWays.push({
        modelId,
        way,
        totalGenerate: wayRecs.length,
        validCount: validRecs.length,
        validRate,
        repairCount,
        repairedHelpedCount,
        rawOutOfRangeCount,
        stillCount,
        loopMismatchCount,
        whatIfIdenticalRepeatCount,
        whatIfValidCount,
        differCasesPass,
        differCasesTotal: FIXED_CASES.length,
        keptCasesCount: null,
        ownerJudgedCount: null,
        ownerScoreLabel: null,
        changePassAsRun,
        changePassCorrected,
        changeTotal: CHANGE_REQUESTS.length,
        changeCorrectionDiffs,
        otherClipsChanged: 0,
        warmMaxMs,
        warmMedianMs,
        warmOverCount,
        warmBatchCount: warmTimes.length,
        coldMaxMs,
        coldMedianMs,
        coldOverCount,
        coldBatchCount: coldTimes.length,
        coldMeasurements,
        passesAutomatic,
        failures,
        tokens: {
          totalPromptChars,
          totalResponseChars,
          estPromptTokens: Math.ceil(totalPromptChars / 3),
          estResponseTokens: Math.ceil(totalResponseChars / 3),
          meanElapsedMs,
        },
      });
      void caseById;
    }
  }

  const passingPairs = modelWays
    .filter((mw) => mw.passesAutomatic)
    .map((mw) => ({ modelId: mw.modelId, way: mw.way }));

  let selectedPairs = passingPairs;
  let usedFallbackBest = false;
  if (selectedPairs.length === 0 && modelWays.length > 0) {
    const nonEmpty = modelWays.filter((mw) => mw.totalGenerate > 0);
    const pool = nonEmpty.length > 0 ? nonEmpty : modelWays;
    const sorted = [...pool].sort(
      (a, b) =>
        b.differCasesPass +
        b.changePassCorrected +
        b.validCount -
        (a.differCasesPass + a.changePassCorrected + a.validCount),
    );
    selectedPairs = [{ modelId: sorted[0]!.modelId, way: sorted[0]!.way }];
    usedFallbackBest = true;
  }

  const ownerControls: OwnerControlScore[] = [];
  if (options.judgeAnswersPath && existsSync(options.judgeAnswersPath)) {
    const keyPath =
      options.judgeKeyPath ??
      join(dirname(options.judgeAnswersPath), "judge-key.json");
    if (existsSync(keyPath)) {
      const answers = z
        .record(
          z.string(),
          z.object({
            itemId: z.string(),
            keptSlots: z.array(z.string()),
            none: z.boolean(),
          }),
        )
        .parse(JSON.parse(readFileSync(options.judgeAnswersPath, "utf8")));
      const keyEntries = z
        .array(
          z.object({
            roundIndex: z.number(),
            itemId: z.string(),
            sourceKind: z.enum(["model", "hand-written"]),
            modelId: z.string().optional(),
            way: z.enum(["direct", "moves"]).optional(),
            caseId: z.string().optional(),
          }),
        )
        .parse(JSON.parse(readFileSync(keyPath, "utf8")));

      const isJudged = (
        a: { keptSlots: string[]; none: boolean } | undefined,
      ) => Boolean(a && (a.none || a.keptSlots.length > 0));

      for (const mw of modelWays) {
        const entries = keyEntries.filter(
          (k) =>
            k.sourceKind === "model" &&
            k.modelId === mw.modelId &&
            k.way === mw.way,
        );
        if (entries.length === 0) continue;
        let judged = 0;
        let kept = 0;
        for (const e of entries) {
          const a = answers[e.itemId];
          if (!isJudged(a)) continue;
          judged++;
          if (a && !a.none && a.keptSlots.length > 0) {
            kept++;
          }
        }
        mw.ownerJudgedCount = judged;
        mw.keptCasesCount = kept;
        mw.ownerScoreLabel =
          judged < FIXED_CASES.length
            ? `not complete: ${judged} of ${FIXED_CASES.length} judged`
            : `${kept}/${FIXED_CASES.length} (${kept >= 18 ? "PASS" : "FAIL"})`;
      }

      for (const k of keyEntries.filter(
        (x) => x.sourceKind === "hand-written",
      )) {
        const a = answers[k.itemId];
        ownerControls.push({
          roundIndex: k.roundIndex,
          itemId: k.itemId,
          ...(k.caseId ? { caseId: k.caseId } : {}),
          keptSlots: a ? a.keptSlots : [],
          none: Boolean(a?.none),
          judged: isJudged(a),
        });
      }
    }
  }

  return {
    rawAnswersBaselineCommit: "82e2a12f39ad928415c97d4abd23eacfa72fb6dc",
    scoringUpdatedAfterRun: true,
    scoringChangesNote:
      "Raw answers were generated at 82e2a12f; scoring/reporting updates without invalidating raw runs: (1) median latency rule decided by the coordinator at 3:48 a.m. PT (11:48 UTC) before any fixed answer and implemented at 12:07 UTC (18761d55) after 8B; (2) change-request loop:null normalization decided after reading 8B change results (chg-10 failed there) and before 35B results were known; (3) distinct listed-change pair recall decided at ~12:24 UTC after reading statements, before any verdict, and before 35B motion ended at 12:51 UTC.",
    models: modelStandalones,
    modelWays,
    passingPairs,
    selectedPairs,
    usedFallbackBest,
    ownerControls,
  };
}

export function formatFixedReportMarkdown(report: FixedReport): string {
  const lines: string[] = [
    "# Animatica Foundation Slice 10: Fixed-Set Report",
    "",
    `> Raw answers baseline: \`${report.rawAnswersBaselineCommit}\`. ${report.scoringChangesNote}`,
    "",
    "| Model | Way | Valid | Repaired (tried / helped) | Still | Loop Mismatch | Differ | Change (as run / corr) | Warm med (max, over) | Cold med (max, over) | Auto Pass | Owner (>=18/24) |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |",
  ];
  for (const mw of report.modelWays) {
    const pct = `${(mw.validRate * 100).toFixed(1)}% (${mw.validCount}/${mw.totalGenerate})`;
    const warm =
      mw.warmMedianMs !== null
        ? `${(mw.warmMedianMs / 1000).toFixed(1)}s (${(mw.warmMaxMs! / 1000).toFixed(1)}s, ${mw.warmOverCount}/${mw.warmBatchCount})`
        : "n/a";
    const cold =
      mw.coldMedianMs !== null
        ? `${(mw.coldMedianMs / 1000).toFixed(1)}s (${(mw.coldMaxMs! / 1000).toFixed(1)}s, ${mw.coldOverCount}/${mw.coldBatchCount})`
        : "not measured";
    lines.push(
      `| ${mw.modelId} | ${mw.way} | ${pct} | ${mw.repairCount} / ${mw.repairedHelpedCount} | ${mw.stillCount} | ${mw.loopMismatchCount} | ${mw.differCasesPass}/${mw.differCasesTotal} | ${mw.changePassAsRun}/${mw.changeTotal} -> ${mw.changePassCorrected}/${mw.changeTotal} | ${warm} | ${cold} | ${mw.passesAutomatic ? "YES" : "NO"} | ${mw.ownerScoreLabel ?? "pending"} |`,
    );
  }
  if (report.ownerControls.length > 0) {
    lines.push(
      "",
      "## Owner Judging Controls (Not Counted in 24-Case Score)",
      "",
    );
    for (const c of report.ownerControls) {
      const label = !c.judged
        ? "not judged"
        : c.none
          ? "none"
          : `kept ${c.keptSlots.join(", ")}`;
      lines.push(
        `- Round ${c.roundIndex + 1} \`${c.itemId}\` (${c.caseId ?? "control"}): ${label}`,
      );
    }
  }
  lines.push("", "## Standalone Tasks (Joints & Picture Pairs)", "");
  lines.push(
    "| Model | Joints Error | Shapes-Only Baseline | Beats Baseline? | Picture Pairs |",
  );
  lines.push("| --- | ---: | ---: | --- | --- |");
  for (const m of report.models) {
    const je =
      m.joints.meanNormError !== null
        ? m.joints.meanNormError.toFixed(4)
        : "n/a";
    const be =
      m.joints.baselineMeanNormError !== null
        ? m.joints.baselineMeanNormError.toFixed(4)
        : "n/a";
    lines.push(
      `| ${m.modelId} | ${je} | ${be} | ${m.joints.beatsBaseline ? "YES" : "NO"} | ${m.pairDiff.status} (${m.pairDiff.count} pairs) |`,
    );
  }
  return lines.join("\n");
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const { values } = parseArgs({
    options: {
      "fixed-dir": {
        type: "string",
        default: "apps/animatica/trials/motion/runs/fixed",
      },
      "warmup-dir": {
        type: "string",
        default: "apps/animatica/trials/motion/runs/warmup-2",
      },
      "pair-judgments-dir": { type: "string" },
      "judge-answers": { type: "string" },
      format: { type: "string", default: "markdown" },
    },
  });
  const pairJudgmentFiles: Record<string, string> = {};
  if (values["pair-judgments-dir"]) {
    const pjDir = resolve(values["pair-judgments-dir"]);
    for (const m of ["Qwen3.5-2B", "Qwen3-VL-8B-Instruct", "Qwen4-35B-A3B"]) {
      const p = join(pjDir, `pair-judgments-${m}.json`);
      if (existsSync(p)) pairJudgmentFiles[m] = p;
    }
  }
  const rep = buildFixedReport({
    fixedDir: resolve(values["fixed-dir"]),
    warmupDir: resolve(values["warmup-dir"]),
    ...(Object.keys(pairJudgmentFiles).length > 0 ? { pairJudgmentFiles } : {}),
    ...(values["judge-answers"]
      ? { judgeAnswersPath: resolve(values["judge-answers"]) }
      : {}),
  });
  if (values.format === "json") {
    console.log(JSON.stringify(rep, null, 2));
  } else {
    console.log(formatFixedReportMarkdown(rep));
  }
}
