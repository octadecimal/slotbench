import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildAllMarksTargets,
  buildChangedPicturesJobs,
  buildCuttingPicturesJobs,
  buildJointsJobs,
  buildPartsExtractionJobs,
  buildSeparateThingsJobs,
  SEPARATE_THINGS_LIST,
  TWELVE_CHARACTERS,
} from "./fixed-set.js";
import { DEFAULT_LLAMA_URL } from "./joints.js";
import {
  applyAbsentToMarksDir,
  readAndVerifyMarksFile,
  validateMarksOrderBatch,
} from "./marks.js";
import {
  SEPARATE_THINGS_MANIFEST_REL,
  writeSeparateThingsReview,
} from "./separate-things.js";
import {
  copyFirstThreeFinishedPictures,
  DEFAULT_CARD_STOP_PATH,
  DEFAULT_COMFY_URL,
  DEFAULT_EVIDENCE_ROOT,
  DEFAULT_GPU_TURN_DIR,
  DEFAULT_PIECE_MINUTES,
  getDefaultStageAJobs,
  loadManifest,
  resolveAcceptedFinished,
  resolveAcceptedFinishedWithChecksums,
  runCardJobs,
  type RunCardJobsOptions,
  type RunnerResult,
} from "./runner.js";
import { verifyFrozenCharacters } from "./verify-frozen.js";

const DEFAULT_DESKTOP_OUT_DIR = "C:\\code\\animatica-parts-trial";
const VALID_SCOPES = new Set(["all", "cutting", "changed", "finished"]);
const KNOWN_CHARACTER_IDS = new Set(TWELVE_CHARACTERS.map((c) => c.id));

export type CliOverrides = {
  comfyUrl?: string;
  llamaUrl?: string;
  cardStopPath?: string;
  gpuTurnDir?: string;
  maxMinutes?: number;
  editOutputSize?: number;
  stepDeg?: number;
  seamBandPx?: number;
  nowMs?: () => number;
  fetchFn?: typeof fetch;
  evidenceRoot?: string;
  silent?: boolean;
};

export type CliRunOutcome = {
  exitCode: number;
  output: unknown;
};

type ParsedCli = {
  positional: string[];
  resetConsecutiveFailures: boolean;
  retryFailed: boolean;
  comfyUrl?: string;
  llamaUrl?: string;
  cardStopPath?: string;
  maxMinutes?: number;
  workers?: number;
  characterId?: string;
  marksScope?: "all" | "cutting" | "changed" | "finished";
};

function parseCliFlags(
  args: readonly string[],
): { ok: true; value: ParsedCli } | { ok: false; error: string } {
  const positional: string[] = [];
  let resetConsecutiveFailures = false;
  let retryFailed = false;
  let comfyUrl: string | undefined;
  let llamaUrl: string | undefined;
  let cardStopPath: string | undefined;
  let maxMinutes: number | undefined;
  let workers: number | undefined;
  let characterId: string | undefined;
  let marksScope: "all" | "cutting" | "changed" | "finished" | undefined;

  const takeValue = (nextIdx: number): string | null => {
    const v = args[nextIdx];
    if (v === undefined || v.startsWith("--")) return null;
    return v;
  };

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--reset-failures") {
      resetConsecutiveFailures = true;
    } else if (a === "--retry-failed") {
      retryFailed = true;
    } else if (a === "--comfy-url") {
      const v = takeValue(i + 1);
      if (v === null) {
        return { ok: false, error: `Option ${a} requires a value` };
      }
      comfyUrl = v;
      i++;
    } else if (a === "--llama-url") {
      const v = takeValue(i + 1);
      if (v === null) {
        return { ok: false, error: `Option ${a} requires a value` };
      }
      llamaUrl = v;
      i++;
    } else if (a === "--card-stop") {
      const v = takeValue(i + 1);
      if (v === null) {
        return { ok: false, error: `Option ${a} requires a value` };
      }
      cardStopPath = v;
      i++;
    } else if (a === "--max-minutes") {
      const v = takeValue(i + 1);
      if (v === null) {
        return { ok: false, error: `Option ${a} requires a value` };
      }
      const num = Number(v);
      if (!Number.isFinite(num) || num <= 0) {
        return {
          ok: false,
          error: `Invalid --max-minutes "${v}": expected a finite number > 0`,
        };
      }
      maxMinutes = num;
      i++;
    } else if (a === "--workers") {
      const v = takeValue(i + 1);
      if (v === null) {
        return { ok: false, error: `Option ${a} requires a value` };
      }
      const num = Number(v);
      if (!Number.isInteger(num) || num < 1 || num > 4) {
        return {
          ok: false,
          error: `Invalid --workers "${v}": expected an integer from 1 to 4`,
        };
      }
      workers = num;
      i++;
    } else if (a === "--character") {
      const v = takeValue(i + 1);
      if (v === null) {
        return { ok: false, error: `Option ${a} requires a value` };
      }
      if (!KNOWN_CHARACTER_IDS.has(v)) {
        return { ok: false, error: `Unknown --character "${v}"` };
      }
      characterId = v;
      i++;
    } else if (a === "--scope") {
      const v = takeValue(i + 1);
      if (v === null) {
        return { ok: false, error: `Option ${a} requires a value` };
      }
      if (!VALID_SCOPES.has(v)) {
        return {
          ok: false,
          error: `Invalid --scope "${v}": expected one of all, cutting, changed, finished`,
        };
      }
      if (
        v === "all" ||
        v === "cutting" ||
        v === "changed" ||
        v === "finished"
      ) {
        marksScope = v;
      }
      i++;
    } else if (a.startsWith("-")) {
      return { ok: false, error: `Unknown option "${a}"` };
    } else {
      positional.push(a);
    }
  }

  return {
    ok: true,
    value: {
      positional,
      resetConsecutiveFailures,
      retryFailed,
      ...(comfyUrl ? { comfyUrl } : {}),
      ...(llamaUrl ? { llamaUrl } : {}),
      ...(cardStopPath ? { cardStopPath } : {}),
      ...(maxMinutes !== undefined ? { maxMinutes } : {}),
      ...(workers !== undefined ? { workers } : {}),
      ...(characterId ? { characterId } : {}),
      ...(marksScope ? { marksScope } : {}),
    },
  };
}

/**
 * Card command exit codes:
 * - 0: every requested job is done (no remaining, no failed, no not-possible, no skipped-failed/not-possible)
 * - 2: stopped ONLY at the time limit with jobs still left (and no failures/not-possible/other stops)
 * - 1: everything else (failed, not-possible, skipped-failed, skipped-not-possible, stop file, busy queue, locks, invalid marks, etc.)
 */
export function runnerResultExitCode(res: RunnerResult): number {
  const hasHardProblem =
    Boolean(res.stoppedByInvalidMarks) ||
    Boolean(res.stoppedByMissingDependency) ||
    Boolean(res.stoppedByChecksumMismatch) ||
    Boolean(res.stoppedByUnclearPending) ||
    Boolean(res.stoppedByPendingInputChanged) ||
    Boolean(res.stoppedByKeptAside) ||
    res.stoppedByConsecutiveFailures ||
    res.stoppedByHostUnavailable ||
    Boolean(res.stoppedByActiveLock) ||
    Boolean(res.stoppedByGpuTurnBusy) ||
    res.stoppedByCardStop ||
    res.stoppedByBusyQueue ||
    res.failed.length > 0 ||
    res.notPossible.length > 0 ||
    res.skippedFailed.length > 0 ||
    res.skippedNotPossible.length > 0;

  if (hasHardProblem) return 1;
  if (res.stoppedByTimeBudget && res.remainingJobIds.length > 0) return 2;
  if (res.remainingJobIds.length > 0) return 1;
  return 0;
}

export async function runCli(
  args: readonly string[],
  overrides: CliOverrides = {},
): Promise<CliRunOutcome> {
  const log = (value: unknown) => {
    if (!overrides.silent) {
      console.log(JSON.stringify(value, null, 2));
    }
  };
  const failEarly = (error: string): CliRunOutcome => {
    if (!overrides.silent) console.error(error);
    return { exitCode: 1, output: { error } };
  };

  const flagRes = parseCliFlags(args);
  if (!flagRes.ok) {
    return failEarly(flagRes.error);
  }
  const parsed = flagRes.value;
  const cmd = parsed.positional[0];
  const outDir = parsed.positional[1] ?? DEFAULT_DESKTOP_OUT_DIR;

  const resolvedMaxMinutes =
    overrides.maxMinutes ?? parsed.maxMinutes ?? DEFAULT_PIECE_MINUTES;
  if (!Number.isFinite(resolvedMaxMinutes) || resolvedMaxMinutes <= 0) {
    return failEarly(
      `Invalid maxMinutes (${String(resolvedMaxMinutes)}): expected a finite number > 0`,
    );
  }

  const makeCardOptions = (
    expectedInputChecksums?: Readonly<Record<string, string>>,
  ): RunCardJobsOptions => ({
    outputDir: outDir,
    comfyUrl: overrides.comfyUrl ?? parsed.comfyUrl ?? DEFAULT_COMFY_URL,
    llamaUrl: overrides.llamaUrl ?? parsed.llamaUrl ?? DEFAULT_LLAMA_URL,
    cardStopPath:
      overrides.cardStopPath ?? parsed.cardStopPath ?? DEFAULT_CARD_STOP_PATH,
    gpuTurnDir: overrides.gpuTurnDir ?? DEFAULT_GPU_TURN_DIR,
    maxMinutes: resolvedMaxMinutes,
    resetConsecutiveFailures: parsed.resetConsecutiveFailures,
    retryFailed: parsed.retryFailed,
    ...(expectedInputChecksums ? { expectedInputChecksums } : {}),
    ...(overrides.editOutputSize !== undefined
      ? { editOutputSize: overrides.editOutputSize }
      : {}),
    ...(overrides.nowMs ? { nowMs: overrides.nowMs } : {}),
    ...(overrides.fetchFn ? { fetchFn: overrides.fetchFn } : {}),
  });

  if (cmd === "verify-frozen") {
    const res = await verifyFrozenCharacters(parsed.positional[1]);
    log(res);
    return { exitCode: 0, output: res };
  }

  if (cmd === "copy-first-three") {
    try {
      const copied = copyFirstThreeFinishedPictures(
        outDir,
        overrides.evidenceRoot ?? DEFAULT_EVIDENCE_ROOT,
      );
      const out = { copied };
      log(out);
      return { exitCode: 0, output: out };
    } catch (err) {
      return failEarly(err instanceof Error ? err.message : String(err));
    }
  }

  if (cmd === "run-stage-a") {
    const characterId = parsed.characterId ?? parsed.positional[2];
    if (characterId && !KNOWN_CHARACTER_IDS.has(characterId)) {
      return failEarly(`Unknown characterId "${characterId}"`);
    }
    let retryIndex = 0;
    if (parsed.positional[3] !== undefined) {
      retryIndex = Number(parsed.positional[3]);
      if (!Number.isInteger(retryIndex) || retryIndex < 0 || retryIndex > 1) {
        return failEarly(
          `Invalid retryIndex "${parsed.positional[3]}": expected 0 or 1`,
        );
      }
    }
    const retryReason =
      parsed.positional.slice(4).join(" ").trim() || undefined;
    try {
      copyFirstThreeFinishedPictures(
        outDir,
        overrides.evidenceRoot ?? DEFAULT_EVIDENCE_ROOT,
      );
    } catch (err) {
      return failEarly(err instanceof Error ? err.message : String(err));
    }
    const jobs = getDefaultStageAJobs({
      ...(characterId ? { characterId } : {}),
      retryIndex,
      ...(retryReason ? { retryReason } : {}),
    });
    const res = await runCardJobs(jobs, makeCardOptions());
    log(res);
    return { exitCode: runnerResultExitCode(res), output: res };
  }

  if (cmd === "cutting-pictures") {
    let accepted: ReturnType<typeof resolveAcceptedFinishedWithChecksums>;
    try {
      accepted = resolveAcceptedFinishedWithChecksums(
        outDir,
        parsed.characterId ? [parsed.characterId] : undefined,
      );
    } catch (err) {
      return failEarly(err instanceof Error ? err.message : String(err));
    }
    const jobs = buildCuttingPicturesJobs(accepted.paths, parsed.characterId);
    const res = await runCardJobs(
      jobs,
      makeCardOptions(accepted.checksumsByPath),
    );
    log(res);
    return { exitCode: runnerResultExitCode(res), output: res };
  }

  if (cmd === "changed-pictures") {
    let accepted: ReturnType<typeof resolveAcceptedFinishedWithChecksums>;
    try {
      accepted = resolveAcceptedFinishedWithChecksums(
        outDir,
        parsed.characterId ? [parsed.characterId] : undefined,
      );
    } catch (err) {
      return failEarly(err instanceof Error ? err.message : String(err));
    }
    const jobs = buildChangedPicturesJobs(accepted.paths, parsed.characterId);
    const res = await runCardJobs(
      jobs,
      makeCardOptions(accepted.checksumsByPath),
    );
    log(res);
    return { exitCode: runnerResultExitCode(res), output: res };
  }

  if (cmd === "apply-absent") {
    const absentJsonPath = parsed.positional[2];
    if (!absentJsonPath) {
      return failEarly("Usage: apply-absent <outputDir> <absentJsonPath>");
    }
    try {
      const res = applyAbsentToMarksDir(outDir, absentJsonPath);
      log(res);
      return { exitCode: 0, output: res };
    } catch (err) {
      return failEarly(err instanceof Error ? err.message : String(err));
    }
  }

  if (cmd === "check-marks") {
    const scope = parsed.marksScope ?? "all";
    let accepted: Record<string, string> = {};
    if (scope === "all" || scope === "finished") {
      try {
        accepted = resolveAcceptedFinished(
          outDir,
          parsed.characterId ? [parsed.characterId] : undefined,
        );
      } catch (err) {
        return failEarly(err instanceof Error ? err.message : String(err));
      }
    }
    const manifest = loadManifest(join(outDir, "manifest.json"));
    const targets = buildAllMarksTargets(accepted, scope, parsed.characterId);

    const report: Array<{
      path: string;
      characterId: string;
      mode: "full" | "joints-only";
      valid: boolean;
      errors: string[];
    }> = [];

    const verifiedOrders: Array<{ path: string; orderIndex: number }> = [];
    for (const target of targets) {
      const poseEntry = target.poseJobId
        ? manifest.entries[target.poseJobId]
        : undefined;
      const res = await readAndVerifyMarksFile({
        baseDir: outDir,
        marksRelPath: target.marksRelPath,
        expectedCharacterId: target.expectedCharacterId,
        expectedKind: target.expectedKind,
        expectedMode: target.expectedMode,
        expectedImageRelPath: target.expectedImageRelPath,
        requireTail: target.requireTail,
        requireProp: target.requireProp,
        ...(poseEntry?.status === "completed"
          ? { expectedNotBeforeIso: poseEntry.completedAt }
          : {}),
        ...(overrides.nowMs ? { nowMs: overrides.nowMs() } : {}),
      });
      if (res.valid) {
        verifiedOrders.push({
          path: res.path,
          orderIndex: res.marks.orderIndex,
        });
      }
      report.push({
        path: res.path,
        characterId: target.expectedCharacterId,
        mode: target.expectedMode,
        valid: res.valid,
        errors: [...res.errors],
      });
    }

    const orderErrors = validateMarksOrderBatch(
      verifiedOrders,
      !parsed.characterId && scope === "all" ? targets.length : undefined,
    );
    for (const item of report) {
      const extra = orderErrors.get(item.path);
      if (extra && extra.length > 0) {
        item.valid = false;
        item.errors.push(...extra);
      }
    }

    log(report);
    return { exitCode: report.some((r) => !r.valid) ? 1 : 0, output: report };
  }

  if (cmd === "joints") {
    const allJobs = buildJointsJobs();
    const jobs = parsed.characterId
      ? allJobs.filter((j) => j.character.id === parsed.characterId)
      : allJobs;
    const res = await runCardJobs(jobs, makeCardOptions());
    log(res);
    return { exitCode: runnerResultExitCode(res), output: res };
  }

  if (cmd === "parts") {
    const allJobs = buildPartsExtractionJobs();
    const jobs = parsed.characterId
      ? allJobs.filter((j) => j.character.id === parsed.characterId)
      : allJobs;
    const res = await runCardJobs(jobs, makeCardOptions());
    log(res);
    return { exitCode: runnerResultExitCode(res), output: res };
  }

  if (cmd === "separate-things") {
    const targetCharIds = parsed.characterId
      ? [parsed.characterId]
      : [...new Set(SEPARATE_THINGS_LIST.map((t) => t.characterId))];
    let accepted: ReturnType<typeof resolveAcceptedFinishedWithChecksums>;
    try {
      accepted = resolveAcceptedFinishedWithChecksums(outDir, targetCharIds);
    } catch (err) {
      return failEarly(err instanceof Error ? err.message : String(err));
    }
    const jobs = buildSeparateThingsJobs(accepted.paths, parsed.characterId);
    const res = await runCardJobs(jobs, {
      ...makeCardOptions(accepted.checksumsByPath),
      manifestPath: join(outDir, SEPARATE_THINGS_MANIFEST_REL),
    });
    const report = writeSeparateThingsReview(outDir, {
      acceptedFinished: accepted.paths,
      ...(overrides.nowMs ? { nowMs: overrides.nowMs() } : {}),
    });
    const out = { ...res, separateThings: report };
    log(out);
    return { exitCode: runnerResultExitCode(res), output: out };
  }

  if (cmd === "__eval-char") {
    const characterId = parsed.positional[2];
    const stepDeg = Number(parsed.positional[3] ?? 5);
    const seamBandPx = Number(parsed.positional[4] ?? 12);
    const nowMs = Number(parsed.positional[5] ?? Date.now());
    const extraErrsRaw = parsed.positional[6] ?? "{}";
    if (!characterId || !KNOWN_CHARACTER_IDS.has(characterId)) {
      return failEarly(`Unknown characterId "${characterId ?? ""}"`);
    }
    const parsedErrs: unknown = JSON.parse(extraErrsRaw);
    const extraMarksErrors: Record<string, string[]> = {};
    if (parsedErrs && typeof parsedErrs === "object") {
      for (const [k, v] of Object.entries(parsedErrs)) {
        if (Array.isArray(v)) {
          extraMarksErrors[k] = v.map((x) => String(x));
        }
      }
    }
    const { evaluateCharacterChunk } = await import("./evaluate.js");
    const chunk = await evaluateCharacterChunk(outDir, characterId, {
      stepDeg,
      seamBandPx,
      nowMs,
      extraMarksErrors,
    });
    if (!overrides.silent) {
      process.stdout.write(JSON.stringify(chunk));
    }
    return { exitCode: 0, output: chunk };
  }

  if (cmd === "evaluate") {
    const { evaluateTrialDirectory } = await import("./evaluate.js");
    const res = await evaluateTrialDirectory(outDir, {
      ...(parsed.characterId ? { characterId: parsed.characterId } : {}),
      ...(parsed.workers !== undefined ? { workers: parsed.workers } : {}),
      ...(overrides.stepDeg !== undefined
        ? { stepDeg: overrides.stepDeg }
        : {}),
      ...(overrides.seamBandPx !== undefined
        ? { seamBandPx: overrides.seamBandPx }
        : {}),
    });
    log(res.evidence);
    return { exitCode: res.exitCode, output: res.evidence };
  }

  if (!overrides.silent) {
    console.error(
      "Usage: node dist/cli.js <verify-frozen|copy-first-three|run-stage-a|cutting-pictures|changed-pictures|apply-absent|check-marks|joints|parts|separate-things|evaluate> [outputDir] [--reset-failures] [--retry-failed] [--character <id>] [--scope all|cutting|changed|finished] [--max-minutes <n>]",
    );
  }
  return { exitCode: 1, output: { error: "unknown command", command: cmd } };
}

const isEntry =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isEntry) {
  const outcome = await runCli(process.argv.slice(2));
  process.exitCode = outcome.exitCode;
}
