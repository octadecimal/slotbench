import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "./cli.js";
import {
  asEvidence,
  clonePrepared12CharFixture,
  findRow,
} from "./evaluate-fixture.js";

describe("Finding 20 & evaluate: full 12-character evaluation", () => {
  it("evaluates all 12 characters cleanly (exit 0, 416 rows) and rejects missing dir or broken manifest", async () => {
    const fixture = await clonePrepared12CharFixture("parts-eval-main-");
    const backupDir = mkdtempSync(join(tmpdir(), "parts-eval-main-bak-"));
    const { outDir } = fixture;
    const manifestPath = join(outDir, "manifest.json");
    const cliOpts = {
      stepDeg: 140,
      silent: true,
    };

    try {
      // 1. Full evaluate on clean 12-character output -> exitCode 0, complete, all 416 rows passing
      const fullRes = await runCli(["evaluate", outDir], cliOpts);
      expect(fullRes.exitCode).toBe(0);
      const fullEv = asEvidence(fullRes.output);
      expect(fullEv.status).toBe("complete");
      expect(fullEv.rows.filter((r) => r.status !== "pass")).toEqual([]);
      expect(fullEv.allMeasuredPassed).toBe(true);
      expect(fullEv.summary.totalRows).toBe(416);
      expect(fullEv.summary.notMeasuredRows).toBe(0);
      expect(fullEv.summary.cantBeMeasuredRows).toBe(0);
      expect(fullEv.summary.failedRows).toBe(0);
      expect(existsSync(join(outDir, "evidence.json"))).toBe(true);

      // 1b. Parallel --workers 2 produces byte-identical evidence (excluding generatedAt)
      const parallelRes = await runCli(
        ["evaluate", outDir, "--workers", "2"],
        cliOpts,
      );
      expect(parallelRes.exitCode).toBe(0);
      const parallelEv = asEvidence(parallelRes.output);
      expect({ ...parallelEv, generatedAt: "" }).toEqual({
        ...fullEv,
        generatedAt: "",
      });

      // 1c. Invalid --workers value exits 1 before starting
      const badWorkers = await runCli(
        ["evaluate", outDir, "--workers", "5"],
        cliOpts,
      );
      expect(badWorkers.exitCode).toBe(1);

      // Verify hand-checkable numbers across upright, bird (wings), and four-legs (front legs)
      for (const id of ["01-fox-wizard", "03-pirate-parrot", "06-tabby-cat"]) {
        expect(findRow(fullEv, `${id}:cut-1:rest-difference`).value).toBe(0);
        expect(findRow(fullEv, `${id}:cut-1:unclaimed-pixels`).value).toBe(0);
        expect(findRow(fullEv, `${id}:cut-1:in-place`).value).toBe(0);
        expect(findRow(fullEv, `${id}:cut-1:body-stump`).status).toBe("pass");
        expect(findRow(fullEv, `${id}:cut-1:gaps`).status).toBe("pass");
        expect(
          findRow(fullEv, `${id}:cut-1:slice9-find-parts-names`).status,
        ).toBe("pass");
        expect(
          findRow(fullEv, `${id}:cut-1:slice9-find-parts-points`).status,
        ).toBe("pass");
        const refitRow = findRow(
          fullEv,
          `${id}:cut-1-vs-cut-2:refit-outline-rect`,
        );
        expect(refitRow.value).toBe(0);
        expect(refitRow.details).toHaveProperty("maxNewGapPlace");
        expect(refitRow.details).toHaveProperty("markedMaxNewGapPlace");
        expect(
          findRow(fullEv, `${id}:redraw-1:refit-slice10-model`).value,
        ).toBe(0);
      }
      expect(
        findRow(fullEv, "cohort:all-36-pairs:refit-limit-outline-rect").status,
      ).toBe("pass");
      expect(
        findRow(fullEv, "cohort:all-36-pairs:refit-limit-slice10-model").status,
      ).toBe("pass");
      expect(findRow(fullEv, "cohort:kind-decision:upright").value).toBe(16);
      expect(findRow(fullEv, "cohort:kind-decision:upright").status).toBe(
        "pass",
      );
      expect(findRow(fullEv, "cohort:kind-decision:bird").value).toBe(4);
      expect(findRow(fullEv, "cohort:kind-decision:four-legs").value).toBe(4);
      expect(findRow(fullEv, "cohort:better-way:upright").value).toBe("trial");
      expect(findRow(fullEv, "cohort:better-way:bird").value).toBe("trial");
      expect(findRow(fullEv, "cohort:better-way:four-legs").value).toBe(
        "trial",
      );

      // Fault 1: nonexistent directory -> exit 1, incomplete, all 416 rows not measured
      const missingRes = await runCli(
        ["evaluate", join(outDir, "nonexistent-dir")],
        cliOpts,
      );
      expect(missingRes.exitCode).toBe(1);
      const missingEv = asEvidence(missingRes.output);
      expect(missingEv.status).toBe("incomplete");
      expect(missingEv.summary.notMeasuredRows).toBe(416);

      // Fault 5a (Point 5): broken manifest.json -> exit 1, 0 measured rows
      const manBak = join(backupDir, "manifest.json.bak");
      copyFileSync(manifestPath, manBak);
      try {
        writeFileSync(manifestPath, "{not valid manifest");
        const brokenRes = await runCli(["evaluate", outDir], cliOpts);
        expect(brokenRes.exitCode).toBe(1);
        const brokenEv = asEvidence(brokenRes.output);
        expect(brokenEv.status).toBe("incomplete");
        expect(brokenEv.summary.measuredRows).toBe(0);
        expect(brokenEv.summary.notMeasuredRows).toBe(416);
      } finally {
        copyFileSync(manBak, manifestPath);
      }
    } finally {
      fixture.cleanup();
      rmSync(backupDir, { recursive: true, force: true });
    }
  }, 60_000);
});
