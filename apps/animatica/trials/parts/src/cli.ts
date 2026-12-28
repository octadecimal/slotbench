import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildAllMarksTargets,
  buildChangedPicturesJobs,
  buildCuttingPicturesJobs,
  buildJointsJobs,
  buildPartsExtractionJobs,
} from "./fixed-set.js";
import { DEFAULT_LLAMA_URL } from "./joints.js";
import { readAndVerifyMarksFile } from "./marks.js";
import {
  copyFirstThreeFinishedPictures,
  DEFAULT_CARD_STOP_PATH,
  DEFAULT_COMFY_URL,
  DEFAULT_EVIDENCE_ROOT,
  DEFAULT_GPU_TURN_DIR,
  DEFAULT_PIECE_MINUTES,
  getDefaultStageAJobs,
  loadAcceptedFinished,
  loadManifest,
  runCardJobs,
  type RunCardJobsOptions,
  type RunnerResult,
} from "./runner.js";
import { verifyFrozenCharacters } from "./verify-frozen.js";

const DEFAULT_DESKTOP_OUT_DIR = "C:\\code\\animatica-parts-trial";

export type CliOverrides = {
  comfyUrl?: string;
  llamaUrl?: string;
  cardStopPath?: string;
  gpuTurnDir?: string | undefined;
  maxMinutes?: number;
  editOutputSize?: number;
  nowMs?: () => number;
  fetchFn?: typeof fetch;
  evidenceRoot?: string;
  silent?: boolean;
};

export type CliRunOutcome = {
  exitCode: number;
  output: unknown;
};

function parseCliFlags(args: readonly string[]): {
  positional: string[];
  resetConsecutiveFailures: boolean;
  comfyUrl?: string;
  llamaUrl?: string;
  cardStopPath?: string;
  gpuTurnDir?: string;
  noGpuTurn: boolean;
  maxMinutes?: number;
  characterId?: string;
  marksScope?: "all" | "cutting" | "changed" | "finished";
} {
  const positional: string[] = [];
  let resetConsecutiveFailures = false;
  let comfyUrl: string | undefined;
  let llamaUrl: string | undefined;
  let cardStopPath: string | undefined;
  let gpuTurnDir: string | undefined;
  let noGpuTurn = false;
  let maxMinutes: number | undefined;
  let characterId: string | undefined;
  let marksScope: "all" | "cutting" | "changed" | "finished" | undefined;

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--reset-failures") {
      resetConsecutiveFailures = true;
    } else if (a === "--no-gpu-turn") {
      noGpuTurn = true;
    } else if (a === "--comfy-url" && args[i + 1]) {
      comfyUrl = args[++i];
    } else if (a === "--llama-url" && args[i + 1]) {
      llamaUrl = args[++i];
    } else if (a === "--card-stop" && args[i + 1]) {
      cardStopPath = args[++i];
    } else if (a === "--gpu-turn-dir" && args[i + 1]) {
      gpuTurnDir = args[++i];
    } else if (a === "--max-minutes" && args[i + 1]) {
      maxMinutes = Number(args[++i]);
    } else if (a === "--character" && args[i + 1]) {
      characterId = args[++i];
    } else if (a === "--scope" && args[i + 1]) {
      const s = args[++i];
      if (
        s === "all" ||
        s === "cutting" ||
        s === "changed" ||
        s === "finished"
      ) {
        marksScope = s;
      }
    } else {
      positional.push(a);
    }
  }

  return {
    positional,
    resetConsecutiveFailures,
    ...(comfyUrl ? { comfyUrl } : {}),
    ...(llamaUrl ? { llamaUrl } : {}),
    ...(cardStopPath ? { cardStopPath } : {}),
    ...(gpuTurnDir ? { gpuTurnDir } : {}),
    noGpuTurn,
    ...(maxMinutes !== undefined ? { maxMinutes } : {}),
    ...(characterId ? { characterId } : {}),
    ...(marksScope ? { marksScope } : {}),
  };
}

function runnerResultExitCode(res: RunnerResult): number {
  if (
    res.stoppedByInvalidMarks ||
    res.stoppedByMissingDependency ||
    res.stoppedByChecksumMismatch ||
    res.stoppedByUnclearPending ||
    res.stoppedByConsecutiveFailures ||
    res.stoppedByHostUnavailable ||
    res.stoppedByActiveLock ||
    res.stoppedByGpuTurnBusy
  ) {
    return 1;
  }
  return 0;
}

export async function runCli(
  args: readonly string[],
  overrides: CliOverrides = {},
): Promise<CliRunOutcome> {
  const parsed = parseCliFlags(args);
  const cmd = parsed.positional[0];
  const outDir = parsed.positional[1] ?? DEFAULT_DESKTOP_OUT_DIR;

  const log = (value: unknown) => {
    if (!overrides.silent) {
      console.log(JSON.stringify(value, null, 2));
    }
  };

  const makeCardOptions = (): RunCardJobsOptions => {
    const resolvedGpuTurn = parsed.noGpuTurn
      ? undefined
      : "gpuTurnDir" in overrides
        ? overrides.gpuTurnDir
        : (parsed.gpuTurnDir ?? DEFAULT_GPU_TURN_DIR);
    return {
      outputDir: outDir,
      comfyUrl: overrides.comfyUrl ?? parsed.comfyUrl ?? DEFAULT_COMFY_URL,
      llamaUrl: overrides.llamaUrl ?? parsed.llamaUrl ?? DEFAULT_LLAMA_URL,
      cardStopPath:
        overrides.cardStopPath ?? parsed.cardStopPath ?? DEFAULT_CARD_STOP_PATH,
      ...(resolvedGpuTurn ? { gpuTurnDir: resolvedGpuTurn } : {}),
      maxMinutes:
        overrides.maxMinutes ?? parsed.maxMinutes ?? DEFAULT_PIECE_MINUTES,
      resetConsecutiveFailures: parsed.resetConsecutiveFailures,
      ...(overrides.editOutputSize !== undefined
        ? { editOutputSize: overrides.editOutputSize }
        : {}),
      ...(overrides.nowMs ? { nowMs: overrides.nowMs } : {}),
      ...(overrides.fetchFn ? { fetchFn: overrides.fetchFn } : {}),
    };
  };

  if (cmd === "verify-frozen") {
    const res = await verifyFrozenCharacters(parsed.positional[1]);
    log(res);
    return { exitCode: 0, output: res };
  }

  if (cmd === "copy-first-three") {
    const copied = copyFirstThreeFinishedPictures(
      outDir,
      overrides.evidenceRoot ?? DEFAULT_EVIDENCE_ROOT,
    );
    const out = { copied };
    log(out);
    return { exitCode: 0, output: out };
  }

  if (cmd === "run-stage-a") {
    const characterId = parsed.characterId ?? parsed.positional[2];
    const retryIndex = parsed.positional[3] ? Number(parsed.positional[3]) : 0;
    const retryReason =
      parsed.positional.slice(4).join(" ").trim() || undefined;
    copyFirstThreeFinishedPictures(
      outDir,
      overrides.evidenceRoot ?? DEFAULT_EVIDENCE_ROOT,
    );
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
    const accepted = loadAcceptedFinished(outDir);
    const allJobs = buildCuttingPicturesJobs(accepted);
    const jobs = parsed.characterId
      ? allJobs.filter((j) => j.character.id === parsed.characterId)
      : allJobs;
    const res = await runCardJobs(jobs, makeCardOptions());
    log(res);
    return { exitCode: runnerResultExitCode(res), output: res };
  }

  if (cmd === "changed-pictures") {
    const accepted = loadAcceptedFinished(outDir);
    const allJobs = buildChangedPicturesJobs(accepted);
    const jobs = parsed.characterId
      ? allJobs.filter((j) => j.character.id === parsed.characterId)
      : allJobs;
    const res = await runCardJobs(jobs, makeCardOptions());
    log(res);
    return { exitCode: runnerResultExitCode(res), output: res };
  }

  if (cmd === "check-marks") {
    const accepted = loadAcceptedFinished(outDir);
    const manifest = loadManifest(join(outDir, "manifest.json"));
    const scope = parsed.marksScope ?? "all";
    const allTargets = buildAllMarksTargets(accepted, scope);
    const targets = parsed.characterId
      ? allTargets.filter((t) => t.expectedCharacterId === parsed.characterId)
      : allTargets;

    const report: Array<{
      path: string;
      characterId: string;
      mode: "full" | "joints-only";
      valid: boolean;
      errors: string[];
    }> = [];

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
      });
      report.push({
        path: res.path,
        characterId: target.expectedCharacterId,
        mode: target.expectedMode,
        valid: res.valid,
        errors: [...res.errors],
      });
    }

    log(report);
    const exitCode = report.some((r) => !r.valid) ? 1 : 0;
    return { exitCode, output: report };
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

  if (cmd === "evaluate") {
    const out = {
      status: "incomplete" as const,
      outputDir: outDir,
      directoryExists: existsSync(outDir),
      reason:
        "evaluate measurement pipeline is scheduled for Delivery B; refusing to report ready without measuring.",
    };
    log(out);
    return { exitCode: 1, output: out };
  }

  if (!overrides.silent) {
    console.error(
      "Usage: node dist/cli.js <verify-frozen|copy-first-three|run-stage-a|cutting-pictures|changed-pictures|check-marks|joints|parts|evaluate> [outputDir] [--reset-failures] [--character <id>] [--scope all|cutting|changed|finished]",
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
