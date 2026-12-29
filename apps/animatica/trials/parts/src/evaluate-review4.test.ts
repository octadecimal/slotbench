import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { runCli } from "./cli.js";
import {
  asEvidence,
  findRow,
  GEOM_128,
  makeSealedMarksForGeom,
  seedPreparedStageBDirFast,
} from "./evaluate-fixture.js";
import { TWELVE_CHARACTERS } from "./fixed-set.js";
import { loadManifest, saveManifest, sha256File } from "./runner.js";

describe("evaluate Review-4 re-check cases at 128x128 (exact 99-px height)", () => {
  it("catches all Review-4 re-check cases through the real evaluate command (Points 1-5, 7-9)", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-review4-cases-"));
    const backupDir = mkdtempSync(join(tmpdir(), "parts-review4-bak-"));
    const chars = [TWELVE_CHARACTERS[0]!, TWELVE_CHARACTERS[1]!];
    const cliOpts = { stepDeg: 140, silent: true };

    try {
      const meta = await seedPreparedStageBDirFast({
        outDir,
        geom: GEOM_128,
        characters: chars,
      });
      const manifestPath = join(outDir, "manifest.json");

      for (const ch of chars) {
        const baseCheck = await runCli(
          ["evaluate", outDir, "--character", ch.id],
          cliOpts,
        );
        expect(baseCheck.exitCode).toBe(0);
        expect(asEvidence(baseCheck.output).allMeasuredPassed).toBe(true);
      }

      const withBackup = async (
        relPaths: readonly string[],
        fn: () => Promise<void>,
      ) => {
        const saved: Array<{ abs: string; bak: string; existed: boolean }> = [];
        const all = [...new Set([...relPaths, "manifest.json"])];
        for (const rel of all) {
          const abs = join(outDir, rel);
          const bak = join(backupDir, rel.replaceAll("/", "__"));
          const existed = existsSync(abs);
          if (existed) copyFileSync(abs, bak);
          saved.push({ abs, bak, existed });
        }
        try {
          await fn();
        } finally {
          for (const s of saved) {
            if (s.existed) copyFileSync(s.bak, s.abs);
            else if (existsSync(s.abs)) unlinkSync(s.abs);
          }
        }
      };

      // Point 1: Swapping Slice 9 head and body masks (with updated checksums & manifest) MUST NOT pass!
      await withBackup(
        [
          "stage-b/02-brass-robot/cut-1/find-parts-names.json",
          "stage-b/02-brass-robot/cut-1/find-parts-names-masks/head-claimed.png",
          "stage-b/02-brass-robot/cut-1/find-parts-names-masks/body-claimed.png",
          "stage-b/02-brass-robot/cut-1/find-parts-names-masks/head-exclusive.png",
          "stage-b/02-brass-robot/cut-1/find-parts-names-masks/body-exclusive.png",
        ],
        async () => {
          const fpPath = join(
            outDir,
            "stage-b/02-brass-robot/cut-1/find-parts-names.json",
          );
          const fp = z
            .object({
              parts: z.array(
                z
                  .object({
                    name: z.string(),
                    claimedMaskRelPath: z.string(),
                    claimedMaskSha256: z.string(),
                    exclusiveMaskRelPath: z.string(),
                    exclusiveMaskSha256: z.string(),
                  })
                  .passthrough(),
              ),
            })
            .passthrough()
            .parse(JSON.parse(readFileSync(fpPath, "utf8")));
          const headP = fp.parts.find((p) => p.name === "head")!;
          const bodyP = fp.parts.find((p) => p.name === "body")!;
          const hcPath = join(outDir, headP.claimedMaskRelPath);
          const bcPath = join(outDir, bodyP.claimedMaskRelPath);
          const hePath = join(outDir, headP.exclusiveMaskRelPath);
          const bePath = join(outDir, bodyP.exclusiveMaskRelPath);
          const hcBytes = readFileSync(hcPath);
          const bcBytes = readFileSync(bcPath);
          const heBytes = readFileSync(hePath);
          const beBytes = readFileSync(bePath);
          writeFileSync(hcPath, bcBytes);
          writeFileSync(bcPath, hcBytes);
          writeFileSync(hePath, beBytes);
          writeFileSync(bePath, heBytes);
          headP.claimedMaskSha256 = sha256File(hcPath);
          bodyP.claimedMaskSha256 = sha256File(bcPath);
          headP.exclusiveMaskSha256 = sha256File(hePath);
          bodyP.exclusiveMaskSha256 = sha256File(bePath);
          writeFileSync(fpPath, JSON.stringify(fp, null, 2));
          const m = loadManifest(manifestPath);
          const ent =
            m.entries["stage-b-02-brass-robot-cut-1-find-parts-names"]!;
          ent.sha256 = sha256File(fpPath);
          if (ent.outputFiles) {
            ent.outputFiles[headP.claimedMaskRelPath] = headP.claimedMaskSha256;
            ent.outputFiles[bodyP.claimedMaskRelPath] = bodyP.claimedMaskSha256;
            ent.outputFiles[headP.exclusiveMaskRelPath] =
              headP.exclusiveMaskSha256;
            ent.outputFiles[bodyP.exclusiveMaskRelPath] =
              bodyP.exclusiveMaskSha256;
          }
          saveManifest(manifestPath, m);

          const res = await runCli(
            ["evaluate", outDir, "--character", "02-brass-robot"],
            cliOpts,
          );
          expect(res.exitCode).toBe(1);
          const ev = asEvidence(res.output);
          const s9Row = findRow(
            ev,
            "02-brass-robot:cut-1:slice9-find-parts-names",
          );
          expect(s9Row.status).toBe("not measured");
          expect(s9Row.reason).toContain("imageSha256 mismatch");
        },
      );

      // Point 2: Malformed Slice 9 corrections -> not measured (exit 1); 1 correction -> fail;
      // trial 1 correction -> fail AND parts-look becomes "not needed" even when look-verdict.json is deleted
      await withBackup(
        [
          "stage-b/02-brass-robot/cut-1/corrections.json",
          "stage-b/02-brass-robot/cut-1/look-verdict.json",
          "stage-b/02-brass-robot/cut-1/corrections-slice9-names.json",
          "stage-b/02-brass-robot/cut-1/corrections-slice9-points.json",
        ],
        async () => {
          writeFileSync(
            join(outDir, "stage-b/02-brass-robot/cut-1/corrections.json"),
            JSON.stringify({ correctionCount: 1 }),
          );
          unlinkSync(
            join(outDir, "stage-b/02-brass-robot/cut-1/look-verdict.json"),
          );
          writeFileSync(
            join(
              outDir,
              "stage-b/02-brass-robot/cut-1/corrections-slice9-names.json",
            ),
            "{broken",
          );
          writeFileSync(
            join(
              outDir,
              "stage-b/02-brass-robot/cut-1/corrections-slice9-points.json",
            ),
            JSON.stringify({ correctionCount: 1 }),
          );
          const res = await runCli(
            ["evaluate", outDir, "--character", "02-brass-robot"],
            cliOpts,
          );
          expect(res.exitCode).toBe(1);
          const ev = asEvidence(res.output);
          expect(findRow(ev, "02-brass-robot:cut-1:corrections").status).toBe(
            "fail",
          );
          expect(findRow(ev, "02-brass-robot:cut-1:parts-look").status).toBe(
            "not needed",
          );
          expect(
            findRow(ev, "02-brass-robot:cut-1:slice9-find-parts-names").status,
          ).toBe("not measured");
          expect(
            findRow(ev, "02-brass-robot:cut-1:slice9-find-parts-points").status,
          ).toBe("fail");
        },
      );

      // Point 3: 99-px character with 10-px joint error stays 10/99 when headonly is removed, and is withheld when outline is removed
      await withBackup(
        [
          "stage-b/01-fox-wizard/cut-1/slice10-joints.json",
          "stage-b/01-fox-wizard/cut-1/headonly-1.png",
          "stage-b/01-fox-wizard/cut-1/outline.png",
        ],
        async () => {
          const jPath = join(
            outDir,
            "stage-b/01-fox-wizard/cut-1/slice10-joints.json",
          );
          const jObj = z
            .object({
              joints: z.record(z.string(), z.tuple([z.number(), z.number()])),
            })
            .passthrough()
            .parse(JSON.parse(readFileSync(jPath, "utf8")));
          jObj.joints["neck"] = [64, 54]; // marked neck is [64, 44] => 10 px error
          writeFileSync(jPath, JSON.stringify(jObj, null, 2));
          const m = loadManifest(manifestPath);
          m.entries["stage-b-01-fox-wizard-cut-1-joints"]!.sha256 =
            sha256File(jPath);
          saveManifest(manifestPath, m);

          unlinkSync(
            join(outDir, "stage-b/01-fox-wizard/cut-1/headonly-1.png"),
          );
          const resNoHeadOnly = await runCli(
            ["evaluate", outDir, "--character", "01-fox-wizard"],
            cliOpts,
          );
          const evNoHeadOnly = asEvidence(resNoHeadOnly.output);
          const jRow = findRow(
            evNoHeadOnly,
            "01-fox-wizard:cut-1:joint-errors-slice10",
          );
          expect(jRow.status).toBe("pass");
          expect(Number(jRow.value)).toBeCloseTo(10 / 99, 5);

          // Point 4a: removing headonly-1.png MUST also make cut-1-vs-cut-2 refits "not measured"
          expect(
            findRow(
              evNoHeadOnly,
              "01-fox-wizard:cut-1-vs-cut-2:refit-outline-rect",
            ).status,
          ).toBe("not measured");
          expect(
            findRow(
              evNoHeadOnly,
              "01-fox-wizard:cut-1-vs-cut-2:refit-slice10-model",
            ).status,
          ).toBe("not measured");

          // Remove outline.png: joint-errors-slice10 MUST be "not measured" (never fall back to 128 px canvas)
          unlinkSync(join(outDir, "stage-b/01-fox-wizard/cut-1/outline.png"));
          const resNoOutline = await runCli(
            ["evaluate", outDir, "--character", "01-fox-wizard"],
            cliOpts,
          );
          expect(
            findRow(
              asEvidence(resNoOutline.output),
              "01-fox-wizard:cut-1:joint-errors-slice10",
            ).status,
          ).toBe("not measured");
        },
      );

      // Point 4b: removing cut-1/find-tail.png -> cut-1-vs-cut-2 refits not measured;
      // removing cut-1/slice10-joints.json -> BOTH Slice 9 rows not measured;
      // adding unscheduled find-tail.png to tailless char (02-brass-robot) -> error naming find-tail.png
      await withBackup(
        [
          "stage-b/01-fox-wizard/cut-1/find-tail.png",
          "stage-b/01-fox-wizard/cut-1/slice10-joints.json",
          "stage-b/02-brass-robot/cut-1/find-tail.png",
        ],
        async () => {
          unlinkSync(join(outDir, "stage-b/01-fox-wizard/cut-1/find-tail.png"));
          const evNoTail = asEvidence(
            (
              await runCli(
                ["evaluate", outDir, "--character", "01-fox-wizard"],
                cliOpts,
              )
            ).output,
          );
          expect(
            findRow(evNoTail, "01-fox-wizard:cut-1-vs-cut-2:refit-outline-rect")
              .status,
          ).toBe("not measured");

          unlinkSync(
            join(outDir, "stage-b/01-fox-wizard/cut-1/slice10-joints.json"),
          );
          const evNoJoints = asEvidence(
            (
              await runCli(
                ["evaluate", outDir, "--character", "01-fox-wizard"],
                cliOpts,
              )
            ).output,
          );
          expect(
            findRow(evNoJoints, "01-fox-wizard:cut-1:slice9-find-parts-names")
              .status,
          ).toBe("not measured");
          expect(
            findRow(evNoJoints, "01-fox-wizard:cut-1:slice9-find-parts-points")
              .status,
          ).toBe("not measured");

          copyFileSync(
            join(outDir, "stage-b/02-brass-robot/cut-1/pose-1.png"),
            join(outDir, "stage-b/02-brass-robot/cut-1/find-tail.png"),
          );
          const resExtraTail = await runCli(
            ["evaluate", outDir, "--character", "02-brass-robot"],
            cliOpts,
          );
          expect(resExtraTail.exitCode).toBe(1);
          const evExtraTail = asEvidence(resExtraTail.output);
          const rExtra = findRow(
            evExtraTail,
            "02-brass-robot:cut-1:rest-difference",
          );
          expect(rExtra.status).toBe("not measured");
          expect(rExtra.reason).toContain("find-tail.png");
        },
      );

      // Point 5: breaking manifest.json AFTER a good run MUST overwrite evidence.json on disk with incomplete
      await withBackup(["manifest.json"], async () => {
        writeFileSync(
          join(outDir, "evidence.json"),
          JSON.stringify({ status: "complete", stale: true }),
        );
        writeFileSync(manifestPath, "{broken manifest");
        const res = await runCli(
          ["evaluate", outDir, "--character", "02-brass-robot"],
          cliOpts,
        );
        expect(res.exitCode).toBe(1);
        const onDisk = asEvidence(
          JSON.parse(readFileSync(join(outDir, "evidence.json"), "utf8")),
        );
        expect(onDisk.status).toBe("incomplete");
        expect(onDisk.summary.notMeasuredRows).toBe(onDisk.summary.totalRows);
      });

      // Point 7: head mask covering the entire figure -> in-place has status "can't be measured" & parts-look is "not needed"
      await withBackup(
        [
          "stage-b/02-brass-robot/cut-1/find-head.png",
          "stage-b/02-brass-robot/cut-1/look-verdict.json",
        ],
        async () => {
          const fhPath = join(
            outDir,
            "stage-b/02-brass-robot/cut-1/find-head.png",
          );
          copyFileSync(
            join(outDir, "stage-b/02-brass-robot/cut-1/outline.png"),
            fhPath,
          );
          const m = loadManifest(manifestPath);
          m.entries["stage-b-02-brass-robot-cut-1-find-head"]!.sha256 =
            sha256File(fhPath);
          saveManifest(manifestPath, m);
          unlinkSync(
            join(outDir, "stage-b/02-brass-robot/cut-1/look-verdict.json"),
          );

          const res = await runCli(
            ["evaluate", outDir, "--character", "02-brass-robot"],
            cliOpts,
          );
          const ev = asEvidence(res.output);
          expect(findRow(ev, "02-brass-robot:cut-1:in-place").status).toBe(
            "can't be measured",
          );
          expect(findRow(ev, "02-brass-robot:cut-1:parts-look").status).toBe(
            "not needed",
          );
        },
      );

      // Point 8: changed jobId/seed in manifest AND copied cut-1 joints to cut-2 with updated sha256 MUST fail verification
      await withBackup(
        ["stage-b/02-brass-robot/cut-2/slice10-joints.json"],
        async () => {
          const m1 = loadManifest(manifestPath);
          const e1 = m1.entries["stage-b-02-brass-robot-cut-1-joints"]!;
          e1.jobId = "stage-b-02-brass-robot-cut-2-joints";
          e1.seed = m1.entries["stage-b-02-brass-robot-cut-2-joints"]!.seed;
          saveManifest(manifestPath, m1);
          const ev8a = asEvidence(
            (
              await runCli(
                ["evaluate", outDir, "--character", "02-brass-robot"],
                cliOpts,
              )
            ).output,
          );
          expect(
            findRow(ev8a, "02-brass-robot:cut-1:joint-errors-slice10").status,
          ).toBe("not measured");
        },
      );
      await withBackup(
        ["stage-b/02-brass-robot/cut-2/slice10-joints.json"],
        async () => {
          const c2Path = join(
            outDir,
            "stage-b/02-brass-robot/cut-2/slice10-joints.json",
          );
          copyFileSync(
            join(outDir, "stage-b/02-brass-robot/cut-1/slice10-joints.json"),
            c2Path,
          );
          const m2 = loadManifest(manifestPath);
          m2.entries["stage-b-02-brass-robot-cut-2-joints"]!.sha256 =
            sha256File(c2Path);
          saveManifest(manifestPath, m2);
          const ev8b = asEvidence(
            (
              await runCli(
                ["evaluate", outDir, "--character", "02-brass-robot"],
                cliOpts,
              )
            ).output,
          );
          expect(
            findRow(ev8b, "02-brass-robot:cut-2:joint-errors-slice10").status,
          ).toBe("not measured");
          expect(
            findRow(ev8b, "02-brass-robot:cut-1-vs-cut-2:refit-slice10-model")
              .status,
          ).toBe("not measured");
        },
      );

      // Point 9: marks dated 5 ms before a 10 ms method job's end (5 ms AFTER start) MUST be rejected
      await withBackup(
        ["stage-b/02-brass-robot/cut-1/marks.json"],
        async () => {
          const m = loadManifest(manifestPath);
          const jEnt = m.entries["stage-b-02-brass-robot-cut-1-joints"]!;
          const endMs = Date.parse(jEnt.completedAt);
          const startMs = endMs - 10;
          jEnt.startedAt = new Date(startMs).toISOString();
          jEnt.durationSeconds = 0.01;
          saveManifest(manifestPath, m);

          const midIso = new Date(endMs - 5).toISOString();
          const mRel = "stage-b/02-brass-robot/cut-1/marks.json";
          const mAbs = join(outDir, mRel);
          writeFileSync(
            mAbs,
            JSON.stringify(
              makeSealedMarksForGeom({
                geom: GEOM_128,
                outDir,
                ch: TWELVE_CHARACTERS[1]!,
                imageRelPath: "stage-b/02-brass-robot/cut-1/pose-1.png",
                mode: "full",
                markedAt: midIso,
                orderIndex: meta.markOrderByRel[mRel] ?? 6,
              }),
            ),
          );
          const newSha = sha256File(mAbs);
          const m2 = loadManifest(manifestPath);
          for (const ent of Object.values(m2.entries)) {
            if (ent.inputChecksums && mRel in ent.inputChecksums) {
              ent.inputChecksums[mRel] = newSha;
            }
          }
          saveManifest(manifestPath, m2);

          const res9 = await runCli(
            ["evaluate", outDir, "--character", "02-brass-robot"],
            cliOpts,
          );
          expect(res9.exitCode).toBe(1);
          expect(
            findRow(
              asEvidence(res9.output),
              "02-brass-robot:cut-1:rest-difference",
            ).status,
          ).toBe("not measured");
        },
      );
    } finally {
      rmSync(outDir, { recursive: true, force: true });
      rmSync(backupDir, { recursive: true, force: true });
    }
  }, 60_000);
});
