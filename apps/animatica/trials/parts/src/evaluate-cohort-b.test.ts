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
import { loadManifest, saveManifest, sha256File } from "./runner.js";

describe("evaluate full-cohort faults B: missing look verdict and empty redraw outline", () => {
  it("withholds all 8 cohort rows on a missing look verdict and withholds refit limits on an empty redraw outline", async () => {
    const fixture = await clonePrepared12CharFixture("parts-eval-cohort-b-");
    const backupDir = mkdtempSync(join(tmpdir(), "parts-eval-cohort-b-bak-"));
    const { outDir, pngEmpty } = fixture;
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

      // Fault 4a (Point 6): missing look-verdict.json on full run withholds ALL 8 cohort rows
      await withFault(
        "stage-b/01-fox-wizard/cut-1/look-verdict.json",
        (p) => unlinkSync(p),
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(ev.status).toBe("incomplete");
          expect(findRow(ev, "01-fox-wizard:cut-1:parts-look").status).toBe(
            "not measured",
          );
          for (const cohortId of [
            "cohort:all-36-pairs:refit-limit-outline-rect",
            "cohort:all-36-pairs:refit-limit-slice10-model",
            "cohort:kind-decision:upright",
            "cohort:kind-decision:bird",
            "cohort:kind-decision:four-legs",
            "cohort:better-way:upright",
            "cohort:better-way:bird",
            "cohort:better-way:four-legs",
          ]) {
            expect(findRow(ev, cohortId).status).toBe("not measured");
            expect(findRow(ev, cohortId).value).toBeNull();
          }
        },
      );

      // Fault 10 (Finding 16): empty redraw-2 outline -> unmeasurable pair -> exit 1, cohort limit withheld
      await withFault(
        "stage-b/08-mouse-waistcoat/redraw-2/outline.png",
        (p) => {
          writeFileSync(p, pngEmpty);
          const m = loadManifest(manifestPath);
          m.entries["stage-b-08-mouse-waistcoat-redraw-2-outline"]!.sha256 =
            sha256File(p);
          saveManifest(manifestPath, m);
        },
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(ev.status).toBe("incomplete");
          expect(
            findRow(ev, "08-mouse-waistcoat:redraw-2:refit-outline-rect")
              .status,
          ).toBe("not measured");
          const cohortRow = findRow(
            ev,
            "cohort:all-36-pairs:refit-limit-outline-rect",
          );
          expect(cohortRow.status).toBe("not measured");
          expect(cohortRow.value).toBeNull();
        },
      );
    } finally {
      fixture.cleanup();
      rmSync(backupDir, { recursive: true, force: true });
    }
  }, 90_000);
});
