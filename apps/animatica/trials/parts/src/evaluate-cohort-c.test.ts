import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { runCli } from "./cli.js";
import {
  asEvidence,
  clonePrepared12CharFixture,
  findRow,
  GEOM_64,
  makeSealedMarksForGeom,
  rectPoly,
} from "./evaluate-fixture.js";
import { TWELVE_CHARACTERS } from "./fixed-set.js";
import { loadManifest, saveManifest, sha256File } from "./runner.js";

describe("evaluate full-cohort faults C: can't-be-measured kind sums", () => {
  it("publishes kind sums counting a can't-be-measured picture as not passed and naming it", async () => {
    const fixture = await clonePrepared12CharFixture("parts-eval-cohort-c-");
    const { outDir, meta } = fixture;
    const manifestPath = join(outDir, "manifest.json");
    const cliOpts = { stepDeg: 140, silent: true };

    try {
      // Fault 8 (Point 8 + Review-4 point 7): narrow marked arm inside 12 px seam band on non-prop character
      const ch1 = TWELVE_CHARACTERS[1]!;
      const rel = "stage-b/02-brass-robot/cut-1/marks.json";
      const p = join(outDir, rel);
      const [x0, y0, x1, y1] = GEOM_64.narrowLeftArm;
      writeFileSync(
        p,
        JSON.stringify(
          makeSealedMarksForGeom({
            geom: GEOM_64,
            outDir,
            ch: ch1,
            imageRelPath: "stage-b/02-brass-robot/cut-1/pose-1.png",
            mode: "full",
            markedAt: meta.markIso,
            orderIndex: meta.markOrderByRel[rel] ?? 6,
            leftArmOverride: rectPoly(x0, y0, x1, y1),
          }),
        ),
      );
      const newSha = sha256File(p);
      const m = loadManifest(manifestPath);
      for (const entry of Object.values(m.entries)) {
        if (entry.inputChecksums && rel in entry.inputChecksums) {
          entry.inputChecksums[rel] = newSha;
        }
      }
      saveManifest(manifestPath, m);

      const res = await runCli(["evaluate", outDir], cliOpts);
      expect(res.exitCode).toBe(0);
      const ev = asEvidence(res.output);
      expect(ev.status).toBe("complete");
      expect(ev.allMeasuredPassed).toBe(false);
      expect(ev.summary.cantBeMeasuredRows).toBeGreaterThanOrEqual(1);
      expect(findRow(ev, "02-brass-robot:cut-1:wrong-part-share").status).toBe(
        "can't be measured",
      );
      expect(findRow(ev, "02-brass-robot:cut-1:parts-look").status).toBe(
        "not needed",
      );
      const uprightDec = findRow(ev, "cohort:kind-decision:upright");
      expect(uprightDec.status).toBe("pass");
      expect(uprightDec.value).toBe(15);
      expect(
        z
          .object({ cantBeMeasuredPictures: z.array(z.string()) })
          .parse(uprightDec.details).cantBeMeasuredPictures,
      ).toContain("02-brass-robot:cut-1");
      expect(findRow(ev, "cohort:better-way:upright").status).toBe("pass");
    } finally {
      fixture.cleanup();
    }
  }, 60_000);
});
