import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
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
  type ParsedEvidence,
} from "./evaluate-fixture.js";
import { TWELVE_CHARACTERS } from "./fixed-set.js";
import { loadManifest, saveManifest, sha256File } from "./runner.js";

describe("evaluate single-character fault matrix", () => {
  it("catches every missing, broken, swapped, or tampered single-character input", async () => {
    const fixture = await clonePrepared12CharFixture("parts-eval-faults-");
    const backupDir = mkdtempSync(join(tmpdir(), "parts-eval-faults-bak-"));
    const { outDir, meta, pngEmpty } = fixture;
    const manifestPath = join(outDir, "manifest.json");
    const cliOpts = { stepDeg: 140, silent: true };

    try {
      const withFault = async (
        relPath: string,
        mutate: (absPath: string) => void,
        check: (res: { exitCode: number; ev: ParsedEvidence }) => void,
        characterFilter: string,
      ) => {
        const abs = join(outDir, relPath);
        const bak = join(backupDir, relPath.replaceAll("/", "__"));
        const manBak = join(backupDir, "manifest.json.bak");
        copyFileSync(abs, bak);
        copyFileSync(manifestPath, manBak);
        try {
          mutate(abs);
          const res = await runCli(
            ["evaluate", outDir, "--character", characterFilter],
            cliOpts,
          );
          check({ exitCode: res.exitCode, ev: asEvidence(res.output) });
        } finally {
          copyFileSync(bak, abs);
          copyFileSync(manBak, manifestPath);
        }
      };

      // Fault 5b (Point 5): replaced outline.png (checksum mismatch against manifest) -> not measured
      await withFault(
        "stage-b/01-fox-wizard/cut-1/outline.png",
        (p) => writeFileSync(p, pngEmpty),
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(
            findRow(ev, "01-fox-wizard:cut-1:rest-difference").status,
          ).toBe("not measured");
        },
        "01-fox-wizard",
      );

      // Fault 5c (Point 5): wrong-size 32x32 outline substituted -> not measured
      const smallPng = await sharp({
        create: {
          width: 32,
          height: 32,
          channels: 4,
          background: { r: 255, g: 255, b: 255, alpha: 255 },
        },
      })
        .png()
        .toBuffer();
      await withFault(
        "stage-b/01-fox-wizard/cut-1/outline.png",
        (p) => writeFileSync(p, smallPng),
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(
            findRow(ev, "01-fox-wizard:cut-1:rest-difference").status,
          ).toBe("not measured");
        },
        "01-fox-wizard",
      );

      // Fault 5d (Point 5): cut-1/slice10-joints.json copied over cut-2/slice10-joints.json -> not measured
      await withFault(
        "stage-b/01-fox-wizard/cut-2/slice10-joints.json",
        (p) =>
          copyFileSync(
            join(outDir, "stage-b/01-fox-wizard/cut-1/slice10-joints.json"),
            p,
          ),
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(
            findRow(ev, "01-fox-wizard:cut-2:joint-errors-slice10").status,
          ).toBe("not measured");
        },
        "01-fox-wizard",
      );

      // Fault 5e (Point 5): missing scheduled headonly-1.png -> not measured
      await withFault(
        "stage-b/01-fox-wizard/cut-1/headonly-1.png",
        (p) => unlinkSync(p),
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(
            findRow(ev, "01-fox-wizard:cut-1:rest-difference").status,
          ).toBe("not measured");
        },
        "01-fox-wizard",
      );

      // Fault 5f (Point 5): missing scheduled find-tail.png on tailed character -> not measured
      await withFault(
        "stage-b/01-fox-wizard/cut-1/find-tail.png",
        (p) => unlinkSync(p),
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(
            findRow(ev, "01-fox-wizard:cut-1:rest-difference").status,
          ).toBe("not measured");
        },
        "01-fox-wizard",
      );

      // Fault 4b: incomplete look-verdict.json ({ passed: true }) -> exit 1, parts-look not measured
      await withFault(
        "stage-b/01-fox-wizard/cut-1/look-verdict.json",
        (p) => writeFileSync(p, JSON.stringify({ passed: true })),
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(ev.status).toBe("incomplete");
          expect(findRow(ev, "01-fox-wizard:cut-1:parts-look").status).toBe(
            "not measured",
          );
        },
        "01-fox-wizard",
      );

      // Fault 5: legitimately empty/transparent head mask -> exit 0, complete, allMeasuredPassed = false, parts-missed & gaps FAIL
      await withFault(
        "stage-b/06-tabby-cat/cut-1/find-head.png",
        (p) => {
          writeFileSync(p, pngEmpty);
          const m = loadManifest(manifestPath);
          m.entries["stage-b-06-tabby-cat-cut-1-find-head"]!.sha256 =
            sha256File(p);
          saveManifest(manifestPath, m);
        },
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(0);
          expect(ev.status).toBe("complete");
          expect(ev.allMeasuredPassed).toBe(false);
          expect(ev.summary.notMeasuredRows).toBe(0);
          const missed = findRow(ev, "06-tabby-cat:cut-1:parts-missed");
          expect(missed.status).toBe("fail");
          expect(missed.reason).toContain("empty-head");
          expect(findRow(ev, "06-tabby-cat:cut-1:gaps").status).toBe("fail");
          expect(
            findRow(ev, "06-tabby-cat:cut-1:rest-difference").status,
          ).not.toBe("not measured");
          expect(findRow(ev, "06-tabby-cat:cut-1:in-place").status).not.toBe(
            "not measured",
          );
        },
        "06-tabby-cat",
      );

      // Fault 6 (Finding 8): missing optional tail in verified Slice 10 joints still passes decision,
      // while EvidenceDoor rejects downstream find-parts-points whose input checksum changed.
      await withFault(
        "stage-b/01-fox-wizard/cut-1/slice10-joints.json",
        (p) => {
          const obj = z
            .object({
              joints: z.record(z.string(), z.tuple([z.number(), z.number()])),
            })
            .passthrough()
            .parse(JSON.parse(readFileSync(p, "utf8")));
          delete obj.joints["tail-root"];
          writeFileSync(p, JSON.stringify(obj, null, 2));
          const m = loadManifest(manifestPath);
          m.entries["stage-b-01-fox-wizard-cut-1-joints"]!.sha256 =
            sha256File(p);
          saveManifest(manifestPath, m);
        },
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(
            findRow(ev, "01-fox-wizard:cut-1:joint-errors-slice10").status,
          ).toBe("pass");
          expect(
            findRow(ev, "01-fox-wizard:cut-1:slice9-find-parts-points").status,
          ).toBe("not measured");
        },
        "01-fox-wizard",
      );

      // Fault 7 (Point 7): Slice 9 parts all marked "unclear" MUST FAIL (never pass!)
      await withFault(
        "stage-b/01-fox-wizard/cut-1/find-parts-names.json",
        (p) => {
          const obj = z
            .object({
              parts: z.array(z.object({ state: z.string() }).passthrough()),
            })
            .passthrough()
            .parse(JSON.parse(readFileSync(p, "utf8")));
          for (const part of obj.parts) part.state = "unclear";
          writeFileSync(p, JSON.stringify(obj, null, 2));
          const m = loadManifest(manifestPath);
          m.entries["stage-b-01-fox-wizard-cut-1-find-parts-names"]!.sha256 =
            sha256File(p);
          saveManifest(manifestPath, m);
        },
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(0);
          expect(ev.status).toBe("complete");
          expect(ev.allMeasuredPassed).toBe(false);
          const s9 = findRow(ev, "01-fox-wizard:cut-1:slice9-find-parts-names");
          expect(s9.status).toBe("fail");
          expect(s9.reason).toContain("unclear");
        },
        "01-fox-wizard",
      );

      // Fault 9a (Point 9): resealed marks dated 2035 -> exit 1, not measured
      await withFault(
        "stage-b/01-fox-wizard/cut-1/marks.json",
        (p) => {
          const ch0 = TWELVE_CHARACTERS[0]!;
          const rel = "stage-b/01-fox-wizard/cut-1/marks.json";
          writeFileSync(
            p,
            JSON.stringify(
              makeSealedMarksForGeom({
                geom: GEOM_64,
                outDir,
                ch: ch0,
                imageRelPath: "stage-b/01-fox-wizard/cut-1/pose-1.png",
                mode: "full",
                markedAt: "2035-01-01T00:00:00Z",
                orderIndex: meta.markOrderByRel[rel] ?? 1,
              }),
            ),
          );
        },
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(
            findRow(ev, "01-fox-wizard:cut-1:rest-difference").status,
          ).toBe("not measured");
        },
        "01-fox-wizard",
      );

      // Fault 9b (Point 9): resealed marks with out-of-range orderIndex 999 -> exit 1, not measured
      await withFault(
        "stage-b/01-fox-wizard/cut-1/marks.json",
        (p) => {
          const ch0 = TWELVE_CHARACTERS[0]!;
          writeFileSync(
            p,
            JSON.stringify(
              makeSealedMarksForGeom({
                geom: GEOM_64,
                outDir,
                ch: ch0,
                imageRelPath: "stage-b/01-fox-wizard/cut-1/pose-1.png",
                mode: "full",
                markedAt: meta.markIso,
                orderIndex: 999,
              }),
            ),
          );
        },
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(
            findRow(ev, "01-fox-wizard:cut-1:rest-difference").status,
          ).toBe("not measured");
        },
        "01-fox-wizard",
      );

      // Fault 11: broken slice10-joints.json on redraw-1 -> exit 1, incomplete, refit-slice10-model not measured
      await withFault(
        "stage-b/02-brass-robot/redraw-1/slice10-joints.json",
        (p) => writeFileSync(p, "{broken"),
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(ev.status).toBe("incomplete");
          expect(
            findRow(ev, "02-brass-robot:redraw-1:refit-slice10-model").status,
          ).toBe("not measured");
        },
        "02-brass-robot",
      );
    } finally {
      fixture.cleanup();
      rmSync(backupDir, { recursive: true, force: true });
    }
  }, 60_000);
});
