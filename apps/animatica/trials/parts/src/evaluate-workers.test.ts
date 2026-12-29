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
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { runCli } from "./cli.js";
import {
  asEvidence,
  clonePrepared12CharFixture,
  findRow,
} from "./evaluate-fixture.js";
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

describe("evaluate Review-6 Point 1: strict worker result validation", () => {
  let fixture: Awaited<ReturnType<typeof clonePrepared12CharFixture>>;
  let backupDir: string;
  let outDir: string;
  let passingEvBak: string;
  let hookUrl: string;
  let foxCorrPath: string;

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

  beforeAll(async () => {
    fixture = await clonePrepared12CharFixture("parts-eval-r6-workers-");
    backupDir = mkdtempSync(join(tmpdir(), "parts-eval-r6-bak-"));
    outDir = fixture.outDir;

    const baseRes = await runBuiltEvaluate(4);
    expect(baseRes.exitCode).toBe(0);
    passingEvBak = join(backupDir, "passing-evidence.json");
    copyFileSync(join(outDir, "evidence.json"), passingEvBak);

    foxCorrPath = join(outDir, "stage-b/01-fox-wizard/cut-1/corrections.json");

    const tamperHookPath = join(backupDir, "tamper-robot.mjs");
    writeFileSync(
      tamperHookPath,
      `if (process.argv.includes("__eval-char") && process.argv.includes("02-brass-robot")) {
  const mode = process.env.TEST_ROBOT_TAMPER;
  const origWrite = process.stdout.write.bind(process.stdout);
  let buf = "";
  process.stdout.write = (chunk, encoding, cb) => {
    buf += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    if (typeof encoding === "function") encoding();
    else if (typeof cb === "function") cb();
    return true;
  };
  process.on("beforeExit", () => {
    if (!buf) return;
    const data = JSON.parse(buf);
    buf = "";
    if (mode === "add-fox-pass") {
      data.rows.push({
        rowId: "01-fox-wizard:cut-1:corrections",
        characterId: "01-fox-wizard",
        characterKind: "upright",
        cuttingWay: "arms-out",
        subject: "01-fox-wizard:cut-1",
        measurement: "corrections",
        value: 0,
        limit: "0",
        status: "pass",
      });
    } else if (mode === "wrong-header") {
      data.characterId = "01-fox-wizard";
    } else if (mode === "duplicate-row") {
      data.rows.push({ ...data.rows[0] });
    } else if (mode === "missing-row") {
      data.rows.pop();
    } else if (mode === "foreign-refit") {
      data.refitPairsWay1.push({
        pairId: "01-fox-wizard:redraw-1",
        refitNumber: 0,
        unalignedRefitNumber: 0,
        bad: false,
        badReasons: [],
        measurable: true,
      });
    }
    origWrite(JSON.stringify(data));
  });
}
`,
    );
    hookUrl = pathToFileURL(tamperHookPath).href;
  }, 60_000);

  afterAll(() => {
    rmSync(backupDir, { recursive: true, force: true });
    fixture.cleanup();
  });

  it("rejects robot worker adding a passing fox row and preserves fox's real failure", async () => {
    writeFileSync(foxCorrPath, JSON.stringify({ correctionCount: 1 }));
    copyFileSync(passingEvBak, join(outDir, "evidence.json"));
    try {
      const res = await runBuiltEvaluate(4, {
        NODE_OPTIONS: `--import=${hookUrl}`,
        TEST_ROBOT_TAMPER: "add-fox-pass",
      });
      expect(res.exitCode).toBe(1);
      const ev = asEvidence(
        JSON.parse(readFileSync(join(outDir, "evidence.json"), "utf8")),
      );
      expect(ev.status).toBe("incomplete");
      expect(ev.allMeasuredPassed).toBe(false);
      expect(findRow(ev, "01-fox-wizard:cut-1:corrections").status).toBe(
        "fail",
      );
      const robotRows = ev.rows.filter(
        (r) => r.characterId === "02-brass-robot",
      );
      expect(robotRows).toHaveLength(34);
      expect(robotRows.every((r) => r.status === "not measured")).toBe(true);
      expect(
        ev.rows
          .filter((r) => r.characterId === "03-pirate-parrot")
          .every((r) => r.status === "pass"),
      ).toBe(true);
      expect(
        ev.rows
          .filter((r) => r.characterId === "cohort")
          .every((r) => r.status === "not measured"),
      ).toBe(true);
    } finally {
      rmSync(foxCorrPath, { force: true });
    }
  }, 60_000);

  for (const mode of [
    "wrong-header",
    "duplicate-row",
    "missing-row",
    "foreign-refit",
  ] as const) {
    it(`rejects robot worker chunk on ${mode} and leaves all 34 robot rows not measured`, async () => {
      copyFileSync(passingEvBak, join(outDir, "evidence.json"));
      const res = await runBuiltEvaluate(4, {
        NODE_OPTIONS: `--import=${hookUrl}`,
        TEST_ROBOT_TAMPER: mode,
      });
      expect(res.exitCode).toBe(1);
      const ev = asEvidence(
        JSON.parse(readFileSync(join(outDir, "evidence.json"), "utf8")),
      );
      expect(ev.status).toBe("incomplete");
      expect(ev.allMeasuredPassed).toBe(false);
      const robotRows = ev.rows.filter(
        (r) => r.characterId === "02-brass-robot",
      );
      expect(robotRows).toHaveLength(34);
      expect(robotRows.every((r) => r.status === "not measured")).toBe(true);
      expect(
        ev.rows
          .filter((r) => r.characterId === "01-fox-wizard")
          .every((r) => r.status === "pass"),
      ).toBe(true);
      expect(
        ev.rows
          .filter((r) => r.characterId === "cohort")
          .every((r) => r.status === "not measured"),
      ).toBe(true);
    }, 60_000);
  }
});
