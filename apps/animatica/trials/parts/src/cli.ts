import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildStageBJobs } from "./fixed-set.js";
import {
  copyFirstThreeFinishedPictures,
  DEFAULT_CARD_STOP_PATH,
  DEFAULT_COMFY_URL,
  DEFAULT_EVIDENCE_ROOT,
  DEFAULT_PIECE_MINUTES,
  getDefaultStageAJobs,
  loadAcceptedFinished,
  runComfyJobs,
} from "./runner.js";
import { verifyFrozenCharacters } from "./verify-frozen.js";

const DEFAULT_DESKTOP_OUT_DIR = "C:\\code\\animatica-parts-trial";

async function main(args: string[]): Promise<void> {
  const cmd = args[0];
  const outDir = args[1] ?? DEFAULT_DESKTOP_OUT_DIR;

  if (cmd === "verify-frozen") {
    const res = await verifyFrozenCharacters(args[1]);
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === "copy-first-three") {
    const copied = copyFirstThreeFinishedPictures(
      outDir,
      DEFAULT_EVIDENCE_ROOT,
    );
    console.log(JSON.stringify({ copied }, null, 2));
    return;
  }

  if (cmd === "run-stage-a") {
    const characterId = args[2];
    const retryIndex = args[3] ? Number(args[3]) : 0;
    const retryReason = args.slice(4).join(" ").trim() || undefined;
    copyFirstThreeFinishedPictures(outDir, DEFAULT_EVIDENCE_ROOT);
    const jobs = getDefaultStageAJobs({
      ...(characterId ? { characterId } : {}),
      retryIndex,
      ...(retryReason ? { retryReason } : {}),
    });
    const res = await runComfyJobs(jobs, {
      outputDir: outDir,
      comfyUrl: DEFAULT_COMFY_URL,
      cardStopPath: DEFAULT_CARD_STOP_PATH,
      maxMinutes: DEFAULT_PIECE_MINUTES,
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === "run-stage-b") {
    const accepted = loadAcceptedFinished(outDir);
    const jobs = buildStageBJobs(accepted);
    const res = await runComfyJobs(jobs, {
      outputDir: outDir,
      comfyUrl: DEFAULT_COMFY_URL,
      cardStopPath: DEFAULT_CARD_STOP_PATH,
      maxMinutes: DEFAULT_PIECE_MINUTES,
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  console.error(
    "Usage: node dist/cli.js <verify-frozen|copy-first-three|run-stage-a|run-stage-b> [outputDir] [characterId] [retryIndex]",
  );
  process.exitCode = 1;
}

const isEntry =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isEntry) {
  await main(process.argv.slice(2));
}
