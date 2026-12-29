import {
  copyFileSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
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
  type ParsedEvidence,
} from "./evaluate-fixture.js";

describe("evaluate full-cohort faults A: broken marks and missing changed picture", () => {
  it("withholds cohort rows when marks are broken or a changed picture is missing", async () => {
    const fixture = await clonePrepared12CharFixture("parts-eval-cohort-a-");
    const backupDir = mkdtempSync(join(tmpdir(), "parts-eval-cohort-a-bak-"));
    const { outDir } = fixture;
    const manifestPath = join(outDir, "manifest.json");
    const cliOpts = { stepDeg: 140, silent: true };

    try {
      const withFault = async (
        relPath: string,
        mutate: (absPath: string) => void,
        check: (res: { exitCode: number; ev: ParsedEvidence }) => void,
      ) => {
        const abs = join(outDir, relPath);
        const bak = join(backupDir, relPath.replaceAll("/", "__"));
        const manBak = join(backupDir, "manifest.json.bak");
        copyFileSync(abs, bak);
        copyFileSync(manifestPath, manBak);
        try {
          mutate(abs);
          const res = await runCli(["evaluate", outDir], cliOpts);
          check({ exitCode: res.exitCode, ev: asEvidence(res.output) });
        } finally {
          copyFileSync(bak, abs);
          copyFileSync(manBak, manifestPath);
        }
      };

      // Fault 2: broken marks.json ("not json") -> exit 1, incomplete, cut-1 + pair + cohort not measured
      await withFault(
        "stage-b/01-fox-wizard/cut-1/marks.json",
        (p) => writeFileSync(p, "not json"),
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(ev.status).toBe("incomplete");
          expect(
            findRow(ev, "01-fox-wizard:cut-1:rest-difference").status,
          ).toBe("not measured");
          expect(
            findRow(ev, "cohort:all-36-pairs:refit-limit-outline-rect").status,
          ).toBe("not measured");
        },
      );

      // Fault 3: missing changed picture -> exit 1, incomplete, redraw-1 + cohort not measured
      await withFault(
        "stage-b/03-pirate-parrot/redraw-1/changed.png",
        (p) => unlinkSync(p),
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(ev.status).toBe("incomplete");
          expect(
            findRow(ev, "03-pirate-parrot:redraw-1:refit-outline-rect").status,
          ).toBe("not measured");
          expect(
            findRow(ev, "cohort:all-36-pairs:refit-limit-outline-rect").status,
          ).toBe("not measured");
        },
      );
    } finally {
      fixture.cleanup();
      rmSync(backupDir, { recursive: true, force: true });
    }
  }, 90_000);
});
