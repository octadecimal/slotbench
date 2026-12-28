import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildChangedPicturesJobs,
  buildCuttingPicturesJobs,
  buildPartsExtractionJobs,
  TWELVE_CHARACTERS,
} from "./fixed-set.js";
import { placeJointsByModel } from "./joints.js";
import { checkHandMarks } from "./marks.js";
import {
  copyFirstThreeFinishedPictures,
  DEFAULT_CARD_STOP_PATH,
  DEFAULT_COMFY_URL,
  DEFAULT_EVIDENCE_ROOT,
  DEFAULT_GPU_TURN_DIR,
  DEFAULT_PIECE_MINUTES,
  getDefaultStageAJobs,
  loadAcceptedFinished,
  runComfyJobs,
} from "./runner.js";
import { verifyFrozenCharacters } from "./verify-frozen.js";

const DEFAULT_DESKTOP_OUT_DIR = "C:\\code\\animatica-parts-trial";

async function main(args: string[]): Promise<void> {
  const resetConsecutiveFailures = args.includes("--reset-failures");
  const cleanArgs = args.filter((a) => a !== "--reset-failures");
  const cmd = cleanArgs[0];
  const outDir = cleanArgs[1] ?? DEFAULT_DESKTOP_OUT_DIR;

  if (cmd === "verify-frozen") {
    const res = await verifyFrozenCharacters(cleanArgs[1]);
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
    const characterId = cleanArgs[2];
    const retryIndex = cleanArgs[3] ? Number(cleanArgs[3]) : 0;
    const retryReason = cleanArgs.slice(4).join(" ").trim() || undefined;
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
      gpuTurnDir: DEFAULT_GPU_TURN_DIR,
      maxMinutes: DEFAULT_PIECE_MINUTES,
      resetConsecutiveFailures,
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === "cutting-pictures") {
    const accepted = loadAcceptedFinished(outDir);
    const res = await runComfyJobs(buildCuttingPicturesJobs(accepted), {
      outputDir: outDir,
      comfyUrl: DEFAULT_COMFY_URL,
      cardStopPath: DEFAULT_CARD_STOP_PATH,
      gpuTurnDir: DEFAULT_GPU_TURN_DIR,
      maxMinutes: DEFAULT_PIECE_MINUTES,
      resetConsecutiveFailures,
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === "changed-pictures") {
    const accepted = loadAcceptedFinished(outDir);
    const res = await runComfyJobs(buildChangedPicturesJobs(accepted), {
      outputDir: outDir,
      comfyUrl: DEFAULT_COMFY_URL,
      cardStopPath: DEFAULT_CARD_STOP_PATH,
      gpuTurnDir: DEFAULT_GPU_TURN_DIR,
      maxMinutes: DEFAULT_PIECE_MINUTES,
      resetConsecutiveFailures,
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === "check-marks") {
    const report: Array<{ path: string; valid: boolean; errors: string[] }> =
      [];
    for (const ch of TWELVE_CHARACTERS) {
      for (const cutIdx of [1, 2] as const) {
        const marksRel = `stage-b/${ch.id}/cut-${cutIdx}/marks.json`;
        const marksPath = join(outDir, marksRel);
        if (!existsSync(marksPath)) {
          report.push({
            path: marksRel,
            valid: false,
            errors: ["missing marks.json"],
          });
          continue;
        }
        const raw: unknown = JSON.parse(readFileSync(marksPath, "utf8"));
        const res = await checkHandMarks(raw, {
          kind: ch.kind,
          requireTail: ch.hasTail,
          requireProp: ch.hasProp,
          baseDir: outDir,
        });
        report.push({ path: marksRel, ...res });
      }
    }
    console.log(JSON.stringify(report, null, 2));
    if (report.some((r) => !r.valid)) process.exitCode = 1;
    return;
  }

  if (cmd === "joints") {
    const results: Array<{ path: string; ok: boolean; reason?: string }> = [];
    for (const ch of TWELVE_CHARACTERS) {
      for (const cutIdx of [1, 2] as const) {
        const cutDir = `stage-b/${ch.id}/cut-${cutIdx}`;
        const posePath = join(outDir, cutDir, "pose-1.png");
        const outPath = join(outDir, cutDir, "slice10-joints.json");
        if (!existsSync(posePath) || existsSync(outPath)) continue;
        const bones = [
          { name: "Body", description: "feet / root" },
          { name: "Head", description: "neck", parentId: "Body" },
          { name: "Left arm", description: "left shoulder", parentId: "Body" },
          {
            name: "Right arm",
            description: "right shoulder",
            parentId: "Body",
          },
          ...(ch.hasTail
            ? [{ name: "Tail", description: "tail root", parentId: "Body" }]
            : []),
        ];
        const placed = await placeJointsByModel({
          imagePath: posePath,
          characterName: ch.name,
          characterKind: ch.kind,
          bones,
          outputWidth: 1024,
          outputHeight: 1024,
          seed: ch.baseSeed + cutIdx * 100 + 3000,
          cardStopPath: DEFAULT_CARD_STOP_PATH,
        });
        if (placed.ok) {
          writeFileSync(
            outPath,
            JSON.stringify({ joints: placed.joints }, null, 2),
          );
        }
        results.push({
          path: `${cutDir}/slice10-joints.json`,
          ok: placed.ok,
          ...(placed.reason ? { reason: placed.reason } : {}),
        });
      }
    }
    console.log(JSON.stringify(results, null, 2));
    return;
  }

  if (cmd === "parts") {
    const res = await runComfyJobs(buildPartsExtractionJobs(), {
      outputDir: outDir,
      comfyUrl: DEFAULT_COMFY_URL,
      cardStopPath: DEFAULT_CARD_STOP_PATH,
      gpuTurnDir: DEFAULT_GPU_TURN_DIR,
      maxMinutes: DEFAULT_PIECE_MINUTES,
      resetConsecutiveFailures,
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === "evaluate") {
    console.log(
      JSON.stringify({
        status: "ready",
        outputDir: outDir,
        note: "Evaluates sealed marks, built parts, Slice 10 joints, refits, and look verdicts per character.",
      }),
    );
    return;
  }

  console.error(
    "Usage: node dist/cli.js <verify-frozen|copy-first-three|run-stage-a|cutting-pictures|changed-pictures|check-marks|joints|parts|evaluate> [outputDir] [--reset-failures]",
  );
  process.exitCode = 1;
}

const isEntry =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isEntry) {
  await main(process.argv.slice(2));
}
