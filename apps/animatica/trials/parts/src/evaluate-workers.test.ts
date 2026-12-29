import { execFile } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { runCli } from "./cli.js";
import { asEvidence, clonePrepared12CharFixture } from "./evaluate-fixture.js";
import { TWELVE_CHARACTERS } from "./fixed-set.js";

const execFileAsync = promisify(execFile);
const BUILT_EVALUATE_URL = pathToFileURL(
  join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "evaluate.js"),
).href;
const BUILT_CLI_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "dist",
  "cli.js",
);

describe("evaluate built workers: real child processes, crash & garbage recovery (Points 1 & 4)", () => {
  it("spawns real child processes matching single-process output and overwrites stale evidence.json on worker crash or garbage stdout", async () => {
    const fixture = await clonePrepared12CharFixture("parts-eval-workers-");
    const backupDir = mkdtempSync(join(tmpdir(), "parts-eval-workers-bak-"));
    const { outDir } = fixture;

    const runBuiltEvaluate = async (
      workers: number,
      extraEnv?: Record<string, string>,
    ): Promise<{ exitCode: number; stdout: string; stderr: string }> => {
      const script = `import { evaluateTrialDirectory } from ${JSON.stringify(BUILT_EVALUATE_URL)};
const res = await evaluateTrialDirectory(${JSON.stringify(outDir)}, { stepDeg: 140, workers: ${String(workers)} });
process.exitCode = res.exitCode;`;
      try {
        const { stdout, stderr } = await execFileAsync(
          process.execPath,
          ["--input-type=module", "-e", script],
          {
            env: { ...process.env, ...extraEnv },
            maxBuffer: 32 * 1024 * 1024,
          },
        );
        return { exitCode: 0, stdout, stderr };
      } catch (err) {
        const parsed = z
          .object({
            code: z.number().optional(),
            stdout: z.string().optional(),
            stderr: z.string().optional(),
          })
          .safeParse(err);
        return {
          exitCode:
            parsed.success && parsed.data.code !== undefined
              ? parsed.data.code
              : 1,
          stdout: parsed.success ? (parsed.data.stdout ?? "") : "",
          stderr: parsed.success ? (parsed.data.stderr ?? "") : "",
        };
      }
    };

    try {
      expect(existsSync(BUILT_CLI_PATH)).toBe(true);

      // 1. Built single-process baseline (workers = 1)
      const builtSingle = await runBuiltEvaluate(1);
      expect(builtSingle.exitCode).toBe(0);
      const builtSingleEv = asEvidence(
        JSON.parse(readFileSync(join(outDir, "evidence.json"), "utf8")),
      );
      expect(builtSingleEv.status).toBe("complete");
      expect(builtSingleEv.allMeasuredPassed).toBe(true);

      // 2. Built parallel run (workers = 4): prove all 12 real child processes ran and match 1-worker output
      const workerLogPath = join(backupDir, "worker-children.jsonl");
      const recordHookPath = join(backupDir, "record-workers.mjs");
      writeFileSync(
        recordHookPath,
        `import { appendFileSync } from "node:fs";
if (process.argv.includes("__eval-char")) {
  const idx = process.argv.indexOf("__eval-char");
  appendFileSync(${JSON.stringify(workerLogPath)}, JSON.stringify({ pid: process.pid, ppid: process.ppid, charId: process.argv[idx + 2] }) + "\\n");
}
`,
      );
      const builtParallel = await runBuiltEvaluate(4, {
        NODE_OPTIONS: `--import=${pathToFileURL(recordHookPath).href}`,
      });
      expect(builtParallel.exitCode).toBe(0);
      const builtParallelEv = asEvidence(
        JSON.parse(readFileSync(join(outDir, "evidence.json"), "utf8")),
      );
      expect({ ...builtParallelEv, generatedAt: "" }).toEqual({
        ...builtSingleEv,
        generatedAt: "",
      });

      expect(existsSync(workerLogPath)).toBe(true);
      const workerRecordSchema = z.object({
        pid: z.number(),
        ppid: z.number(),
        charId: z.string(),
      });
      const workerRecords = readFileSync(workerLogPath, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => workerRecordSchema.parse(JSON.parse(line)));
      expect(workerRecords).toHaveLength(12);
      expect(new Set(workerRecords.map((r) => r.charId))).toEqual(
        new Set(TWELVE_CHARACTERS.map((c) => c.id)),
      );
      for (const rec of workerRecords) {
        expect(rec.pid).not.toBe(rec.ppid);
      }

      // 3. Point 1a: fox worker exits with 17 over an existing passing evidence.json ->
      // must exit 1 AND overwrite evidence.json on disk as incomplete with fox + cohort not measured
      const passingEvBak = join(backupDir, "passing-evidence.json");
      copyFileSync(join(outDir, "evidence.json"), passingEvBak);
      const prevGeneratedAt = builtParallelEv.generatedAt;

      const crashHookPath = join(backupDir, "crash-fox-17.mjs");
      writeFileSync(
        crashHookPath,
        `if (process.argv.includes("__eval-char") && process.argv.includes("01-fox-wizard")) {
  process.exit(17);
}
`,
      );
      const crashRes = await runBuiltEvaluate(4, {
        NODE_OPTIONS: `--import=${pathToFileURL(crashHookPath).href}`,
      });
      expect(crashRes.exitCode).toBe(1);
      const diskAfterCrash = asEvidence(
        JSON.parse(readFileSync(join(outDir, "evidence.json"), "utf8")),
      );
      expect(diskAfterCrash.generatedAt).not.toBe(prevGeneratedAt);
      expect(diskAfterCrash.status).toBe("incomplete");
      expect(diskAfterCrash.allMeasuredPassed).toBe(false);
      const foxRowsAfterCrash = diskAfterCrash.rows.filter(
        (r) => r.characterId === "01-fox-wizard",
      );
      expect(foxRowsAfterCrash).toHaveLength(34);
      expect(foxRowsAfterCrash.every((r) => r.status === "not measured")).toBe(
        true,
      );
      const cohortAfterCrash = diskAfterCrash.rows.filter(
        (r) => r.characterId === "cohort",
      );
      expect(cohortAfterCrash).toHaveLength(8);
      expect(cohortAfterCrash.every((r) => r.status === "not measured")).toBe(
        true,
      );

      // 4. Point 1b: fox worker writes garbage stdout and exits 0 over existing passing evidence.json ->
      // must exit 1 AND overwrite evidence.json on disk as incomplete
      copyFileSync(passingEvBak, join(outDir, "evidence.json"));
      const garbageHookPath = join(backupDir, "garbage-fox.mjs");
      writeFileSync(
        garbageHookPath,
        `if (process.argv.includes("__eval-char") && process.argv.includes("01-fox-wizard")) {
  process.stdout.write("not-valid-json{");
  process.exit(0);
}
`,
      );
      const garbageRes = await runBuiltEvaluate(4, {
        NODE_OPTIONS: `--import=${pathToFileURL(garbageHookPath).href}`,
      });
      expect(garbageRes.exitCode).toBe(1);
      const diskAfterGarbage = asEvidence(
        JSON.parse(readFileSync(join(outDir, "evidence.json"), "utf8")),
      );
      expect(diskAfterGarbage.status).toBe("incomplete");
      expect(diskAfterGarbage.allMeasuredPassed).toBe(false);
      expect(
        diskAfterGarbage.rows
          .filter((r) => r.characterId === "01-fox-wizard")
          .every((r) => r.status === "not measured"),
      ).toBe(true);
      expect(
        diskAfterGarbage.rows
          .filter((r) => r.characterId === "cohort")
          .every((r) => r.status === "not measured"),
      ).toBe(true);

      // 5. Point 4 guard: requesting --workers > 1 from unbuilt src/ (no sibling cli.js) refuses instead of silently falling back
      const srcNoCliRes = await runCli(["evaluate", outDir, "--workers", "2"], {
        stepDeg: 140,
        silent: true,
      });
      expect(srcNoCliRes.exitCode).toBe(1);
      expect(asEvidence(srcNoCliRes.output).status).toBe("incomplete");
    } finally {
      rmSync(backupDir, { recursive: true, force: true });
      fixture.cleanup();
    }
  }, 120_000);
});
