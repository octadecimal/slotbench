import { writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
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

  it("counts unbuildable refits as bad at outline number and settled cut failures as failed without withholding cohort", async () => {
    const fixture = await clonePrepared12CharFixture("parts-eval-coord-rules-");
    const { outDir } = fixture;
    const manifestPath = join(outDir, "manifest.json");
    const cliOpts = { stepDeg: 140, silent: true };

    try {
      // 1. Trigger rigbuild missing-arms on 06-tabby-cat:cut-1 by having find-head cover head + both arms
      // while keeping cut-1 & cut-2 outlines valid and torso pixels uncovered for in-place
      const findHeadPath = join(
        outDir,
        "stage-b/06-tabby-cat/cut-1/find-head.png",
      );
      const maskBuf = new Uint8Array(GEOM_64.size * GEOM_64.size * 4);
      for (let y = 0; y < GEOM_64.size; y++) {
        for (let x = 0; x < GEOM_64.size; x++) {
          const i = (y * GEOM_64.size + x) * 4;
          const v = y <= GEOM_64.armY1 + 1 ? 255 : 0;
          maskBuf[i] = v;
          maskBuf[i + 1] = v;
          maskBuf[i + 2] = v;
          maskBuf[i + 3] = 255;
        }
      }
      await sharp(Buffer.from(maskBuf), {
        raw: { width: GEOM_64.size, height: GEOM_64.size, channels: 4 },
      })
        .png()
        .toFile(findHeadPath);
      const m = loadManifest(manifestPath);
      m.entries["stage-b-06-tabby-cat-cut-1-find-head"]!.sha256 =
        sha256File(findHeadPath);

      // 2. Mark a Slice 9 cutting job as settled `failed` on current verified inputs
      const fpEntry =
        m.entries["stage-b-01-fox-wizard-cut-1-find-parts-points"]!;
      fpEntry.status = "failed";
      fpEntry.reason = "model could not segment any part";
      saveManifest(manifestPath, m);

      const res = await runCli(["evaluate", outDir], cliOpts);
      expect(res.exitCode).toBe(0);
      const ev = asEvidence(res.output);
      expect(ev.status).toBe("complete");
      expect(ev.summary.notMeasuredRows).toBe(0);
      expect(findRow(ev, "06-tabby-cat:cut-1:parts-missed").status).toBe(
        "fail",
      );
      expect(findRow(ev, "06-tabby-cat:cut-1:parts-missed").reason).toContain(
        "missing-arms",
      );

      // Rule 1: 06-tabby-cat:cut-1-vs-cut-2 is a bad refit at its outline number (0 on identical fixture outlines)
      for (const rowId of [
        "06-tabby-cat:cut-1-vs-cut-2:refit-outline-rect",
        "06-tabby-cat:cut-1-vs-cut-2:refit-slice10-model",
      ]) {
        const row = findRow(ev, rowId);
        expect(row.status).toBe("fail");
        expect(row.value).toBe(0);
        expect(row.reason).toContain(
          "decided by the coordinator after the first full run",
        );
      }
      // Refit limits are NOT withheld; the bad refit at 0 lowers the limit until no good refit remains below it
      expect(
        findRow(ev, "cohort:all-36-pairs:refit-limit-outline-rect").status,
      ).toBe("fail");
      expect(
        findRow(ev, "cohort:all-36-pairs:refit-limit-slice10-model").status,
      ).toBe("fail");

      // Rule 2: settled cut failure counts as fail and withholds nothing
      const fpRow = findRow(ev, "01-fox-wizard:cut-1:slice9-find-parts-points");
      expect(fpRow.status).toBe("fail");
      expect(fpRow.reason).toContain(
        "decided by the coordinator after the first full run",
      );
      expect(findRow(ev, "cohort:kind-decision:upright").value).toBe(16);
      expect(findRow(ev, "cohort:kind-decision:four-legs").value).toBe(3);
      expect(findRow(ev, "cohort:better-way:upright").status).toBe("pass");

      // Contrast: `not-possible` (e.g. missing input when job ran) STILL stays "not measured" and exits 1
      fpEntry.status = "not-possible";
      fpEntry.reason = "missing required input: slice10-joints.json";
      saveManifest(manifestPath, m);
      const resNotPoss = await runCli(["evaluate", outDir], cliOpts);
      expect(resNotPoss.exitCode).toBe(1);
      const evNotPoss = asEvidence(resNotPoss.output);
      expect(evNotPoss.status).toBe("incomplete");
      expect(
        findRow(evNotPoss, "01-fox-wizard:cut-1:slice9-find-parts-points")
          .status,
      ).toBe("not measured");
    } finally {
      fixture.cleanup();
    }
  }, 60_000);
});
