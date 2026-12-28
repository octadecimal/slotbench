import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildStageBJobs } from "./fixed-set.js";
import {
  copyFirstThreeFinishedPictures,
  DEFAULT_CARD_STOP_PATH,
  DEFAULT_COMFY_URL,
  DEFAULT_EVIDENCE_ROOT,
  getDefaultStageAJobs,
  runComfyJobs,
} from "./runner.js";

const DEFAULT_DESKTOP_OUT_DIR = "C:\\code\\animatica-parts-trial";

async function main(args: string[]): Promise<void> {
  const cmd = args[0];
  const outDir = args[1] ?? DEFAULT_DESKTOP_OUT_DIR;

  if (cmd === "copy-first-three") {
    const copied = copyFirstThreeFinishedPictures(
      outDir,
      DEFAULT_EVIDENCE_ROOT,
    );
    console.log(JSON.stringify({ copied }, null, 2));
    return;
  }

  if (cmd === "run-stage-a") {
    const retryIndex = Number(args[2] ?? "0");
    copyFirstThreeFinishedPictures(outDir, DEFAULT_EVIDENCE_ROOT);
    const jobs = getDefaultStageAJobs(retryIndex);
    const res = await runComfyJobs(jobs, {
      outputDir: outDir,
      comfyUrl: DEFAULT_COMFY_URL,
      cardStopPath: DEFAULT_CARD_STOP_PATH,
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === "run-stage-b") {
    const jobs = buildStageBJobs();
    const res = await runComfyJobs(jobs, {
      outputDir: outDir,
      comfyUrl: DEFAULT_COMFY_URL,
      cardStopPath: DEFAULT_CARD_STOP_PATH,
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  console.error(
    "Usage: node dist/cli.js <copy-first-three|run-stage-a|run-stage-b> [outputDir] [retryIndex]",
  );
  process.exitCode = 1;
}

const isEntry =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isEntry) {
  await main(process.argv.slice(2));
}
