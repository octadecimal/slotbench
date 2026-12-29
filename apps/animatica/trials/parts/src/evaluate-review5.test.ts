import { copyFileSync, unlinkSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runCli } from "./cli.js";
import {
  asEvidence,
  clonePrepared12CharFixture,
  findRow,
} from "./evaluate-fixture.js";
import type * as RigbuildModule from "./rigbuild.js";
import { loadManifest, saveManifest } from "./runner.js";

let unlinkFindHeadForCut: string | null = null;

vi.mock("./rigbuild.js", async (importOriginal) => {
  const actual = await importOriginal<typeof RigbuildModule>();
  return {
    ...actual,
    tryBuildRigFromDir: async (
      ...args: Parameters<typeof actual.tryBuildRigFromDir>
    ) => {
      const [cutDir, opts] = args;
      if (
        unlinkFindHeadForCut !== null &&
        cutDir.replaceAll("\\", "/").endsWith(unlinkFindHeadForCut) &&
        opts?.verifiedInputs?.findHeadPath
      ) {
        unlinkSync(opts.verifiedInputs.findHeadPath);
        unlinkFindHeadForCut = null;
      }
      return actual.tryBuildRigFromDir(...args);
    },
  };
});

describe("evaluate Review-5 faults: thrown errors and failed-job identity", () => {
  it("leaves a cut picture not measured (never failed) when find-head.png disappears after verification (Point 2)", async () => {
    const fixture = await clonePrepared12CharFixture("parts-eval-r5-p2-");
    const { outDir } = fixture;
    const cliOpts = { stepDeg: 140, silent: true };

    try {
      unlinkFindHeadForCut = "stage-b/01-fox-wizard/cut-1";
      const res = await runCli(["evaluate", outDir], cliOpts);
      expect(res.exitCode).toBe(1);
      const ev = asEvidence(res.output);
      expect(ev.status).toBe("incomplete");
      expect(ev.allMeasuredPassed).toBe(false);

      for (const m of [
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
      ]) {
        const row = findRow(ev, `01-fox-wizard:cut-1:${m}`);
        expect(row.status).toBe("not measured");
        expect(row.reason ?? "").toMatch(/missing|ENOENT|unexpected/i);
      }

      // Refits involving the unmeasured cut and all cohort rows must also be withheld
      expect(
        findRow(ev, "01-fox-wizard:cut-1-vs-cut-2:refit-outline-rect").status,
      ).toBe("not measured");
      expect(findRow(ev, "cohort:kind-decision:upright").status).toBe(
        "not measured",
      );
      expect(
        findRow(ev, "cohort:all-36-pairs:refit-limit-outline-rect").status,
      ).toBe("not measured");
    } finally {
      unlinkFindHeadForCut = null;
      fixture.cleanup();
    }
  }, 60_000);

  it("checks full job identity (requestHash, outputPath, kind, nativeSize) before accepting a failed cutting job (Point 3)", async () => {
    const fixture = await clonePrepared12CharFixture("parts-eval-r5-p3-");
    const { outDir } = fixture;
    const manifestPath = join(outDir, "manifest.json");
    const backupDir = mkdtempSync(join(tmpdir(), "parts-eval-r5-p3-bak-"));
    const manBak = join(backupDir, "manifest.json.bak");
    const cliOpts = { stepDeg: 140, silent: true };

    try {
      const targetJobId = "stage-b-01-fox-wizard-cut-1-find-parts-points";
      const targetRowId = "01-fox-wizard:cut-1:slice9-find-parts-points";

      // Baseline: a genuinely matching failed cutting job counts as failed and completes cleanly
      const baseManifest = loadManifest(manifestPath);
      const baseEntry = baseManifest.entries[targetJobId]!;
      baseEntry.status = "failed";
      baseEntry.reason = "model returned no masks";
      saveManifest(manifestPath, baseManifest);
      copyFileSync(manifestPath, manBak);

      const okFailRes = await runCli(
        ["evaluate", outDir, "--character", "01-fox-wizard"],
        cliOpts,
      );
      expect(okFailRes.exitCode).toBe(0);
      expect(findRow(asEvidence(okFailRes.output), targetRowId).status).toBe(
        "fail",
      );

      // Each identity tamper must reject the failed entry and leave the row "not measured"
      const tampers: Array<{
        label: string;
        mutate: (
          entry: NonNullable<
            ReturnType<typeof loadManifest>["entries"][string]
          >,
        ) => void;
      }> = [
        {
          label: "requestHash",
          mutate: (e) => {
            e.requestHash = "0".repeat(64);
          },
        },
        {
          label: "outputPath",
          mutate: (e) => {
            e.outputPath = "stage-b/01-fox-wizard/cut-2/find-parts-points.json";
          },
        },
        {
          label: "kind",
          mutate: (e) => {
            e.kind = "find-parts-names";
          },
        },
        {
          label: "nativeSize",
          mutate: (e) => {
            e.nativeSize = { width: 128, height: 128 };
          },
        },
      ];

      for (const t of tampers) {
        copyFileSync(manBak, manifestPath);
        const m = loadManifest(manifestPath);
        t.mutate(m.entries[targetJobId]!);
        saveManifest(manifestPath, m);

        const res = await runCli(
          ["evaluate", outDir, "--character", "01-fox-wizard"],
          cliOpts,
        );
        expect(res.exitCode, `tampered ${t.label} must exit 1`).toBe(1);
        const ev = asEvidence(res.output);
        expect(ev.status, `tampered ${t.label} must be incomplete`).toBe(
          "incomplete",
        );
        expect(
          findRow(ev, targetRowId).status,
          `tampered ${t.label} must stay not measured`,
        ).toBe("not measured");
      }
    } finally {
      rmSync(backupDir, { recursive: true, force: true });
      fixture.cleanup();
    }
  }, 60_000);
});
