import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { runCli } from "./cli.js";
import {
  asEvidence,
  buildPreparedStageBDir,
  createSyntheticStageBServers,
  findRow,
  GEOM_80,
  makeSealedMarksForGeom,
  rectPoly,
} from "./evaluate-fixture.js";
import {
  buildSeparateThingPrompt,
  SEPARATE_THINGS_LIST,
  TWELVE_CHARACTERS,
} from "./fixed-set.js";
import { CHARACTER_KINDS, FOUR_LEGS_CUTTING_HINT } from "./kinds.js";
import { HandMarksFileSchema, sealHandMarks } from "./marks.js";
import { loadManifest, saveManifest, sha256File } from "./runner.js";
import {
  SEPARATE_THINGS_MANIFEST_REL,
  SEPARATE_THINGS_RESULTS_REL,
  SEPARATE_THINGS_REVIEW_HTML_REL,
} from "./separate-things.js";

describe("absent items in marks (Part 1) and separate-things command (Part 3)", () => {
  it("measures a cat with absent tail completely, omits tail from refit with note, handles absent prop without carryingArm, and refuses missing absent or absent+marked", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-absent-cli-"));
    const cat = TWELVE_CHARACTERS.find((c) => c.id === "06-tabby-cat")!;
    const gardener = TWELVE_CHARACTERS.find(
      (c) => c.id === "07-gardener-woman",
    )!;
    const cliOpts = { stepDeg: 140, silent: true };

    try {
      const catCut2MarksRel = "stage-b/06-tabby-cat/cut-2/marks.json";
      const gardenerCut1MarksRel = "stage-b/07-gardener-woman/cut-1/marks.json";
      const meta = await buildPreparedStageBDir({
        outDir,
        geom: GEOM_80,
        characters: [cat, gardener],
        absentByMarksRel: {
          [catCut2MarksRel]: [
            {
              item: "tail",
              why: "Painter stood the cat upright and omitted the tail.",
            },
          ],
          [gardenerCut1MarksRel]: [
            {
              item: "prop",
              why: "Both hands are empty; hanging lantern was omitted.",
            },
          ],
        },
      });

      // 1. Verify find-tail was NOT run for cat cut-2, and Slice 10 joints for cat cut-2 has no Tail bone
      expect(
        existsSync(join(outDir, "stage-b/06-tabby-cat/cut-2/find-tail.png")),
      ).toBe(false);
      expect(
        existsSync(join(outDir, "stage-b/06-tabby-cat/cut-1/find-tail.png")),
      ).toBe(true);
      const cut2Joints = z
        .object({ rawJoints: z.record(z.string(), z.unknown()) })
        .parse(
          JSON.parse(
            readFileSync(
              join(outDir, "stage-b/06-tabby-cat/cut-2/slice10-joints.json"),
              "utf8",
            ),
          ),
        );
      expect("Tail" in cut2Joints.rawJoints).toBe(false);

      // 2. Real evaluate command on cat -> exitCode 0, complete, names 06-tabby-cat:cut-2 in absentSummary,
      //    and cut-1-vs-cut-2 refits omit tail and say so on the row
      const catRes = await runCli(
        ["evaluate", outDir, "--character", "06-tabby-cat"],
        cliOpts,
      );
      expect(catRes.exitCode).toBe(0);
      const catEv = asEvidence(catRes.output);
      expect(catEv.status).toBe("complete");
      expect(catEv.allMeasuredPassed).toBe(true);
      expect(catEv.absentSummary?.tail.absentCount).toBe(1);
      expect(catEv.absentSummary?.tail.expectedCuttingPictures).toBe(2);
      expect(catEv.absentSummary?.tail.pictures).toEqual([
        {
          picture: "06-tabby-cat:cut-2",
          marksPath: catCut2MarksRel,
          why: "Painter stood the cat upright and omitted the tail.",
        },
      ]);
      for (const refitKey of [
        "06-tabby-cat:cut-1-vs-cut-2:refit-outline-rect",
        "06-tabby-cat:cut-1-vs-cut-2:refit-slice10-model",
      ]) {
        const row = findRow(catEv, refitKey);
        expect(row.status).toBe("pass");
        expect(row.reason).toContain("tail absent in cut-2");
        expect(row.details?.["tailOmittedFromRefit"]).toBe(true);
      }

      // 3. Real evaluate command on gardener with absent prop and NO carryingArm -> exitCode 0, complete
      const gardenerCut1Marks = z
        .object({ carryingArm: z.string().optional() })
        .passthrough()
        .parse(
          JSON.parse(readFileSync(join(outDir, gardenerCut1MarksRel), "utf8")),
        );
      expect(gardenerCut1Marks.carryingArm).toBeUndefined();
      const gardenerRes = await runCli(
        ["evaluate", outDir, "--character", "07-gardener-woman"],
        cliOpts,
      );
      expect(gardenerRes.exitCode).toBe(0);
      const gardenerEv = asEvidence(gardenerRes.output);
      expect(gardenerEv.status).toBe("complete");
      expect(gardenerEv.allMeasuredPassed).toBe(true);
      expect(gardenerEv.absentSummary?.prop.absentCount).toBe(1);
      expect(gardenerEv.absentSummary?.prop.pictures[0]?.picture).toBe(
        "07-gardener-woman:cut-1",
      );

      // 4. Same cat cut-2 marks file WITHOUT `absent` is refused by check-marks and evaluate
      const catCut2Abs = join(outDir, catCut2MarksRel);
      const savedCatCut2 = readFileSync(catCut2Abs, "utf8");
      const parsedCatCut2 = HandMarksFileSchema.parse(JSON.parse(savedCatCut2));
      const {
        marksSha256: _oldSha,
        absent: _oldAbsent,
        ...payloadNoAbsent
      } = parsedCatCut2;
      void _oldSha;
      void _oldAbsent;
      writeFileSync(catCut2Abs, JSON.stringify(sealHandMarks(payloadNoAbsent)));
      expect(
        (
          await runCli(
            ["check-marks", outDir, "--character", "06-tabby-cat"],
            cliOpts,
          )
        ).exitCode,
      ).toBe(1);
      expect(
        (
          await runCli(
            ["evaluate", outDir, "--character", "06-tabby-cat"],
            cliOpts,
          )
        ).exitCode,
      ).toBe(1);

      // 5. Absent AND marked tail is refused by check-marks
      const catAbsentAndMarked = makeSealedMarksForGeom({
        geom: GEOM_80,
        outDir,
        ch: cat,
        imageRelPath: "stage-b/06-tabby-cat/cut-2/pose-1.png",
        mode: "full",
        markedAt: meta.markIso,
        orderIndex: meta.markOrderByRel[catCut2MarksRel] ?? 2,
      });
      const { marksSha256: _sha2, ...baseWithTail } = catAbsentAndMarked;
      void _sha2;
      writeFileSync(
        catCut2Abs,
        JSON.stringify(
          sealHandMarks({
            ...baseWithTail,
            absent: [{ item: "tail", why: "Marked absent yet tail included." }],
          }),
        ),
      );
      expect(
        (
          await runCli(
            ["check-marks", outDir, "--character", "06-tabby-cat"],
            cliOpts,
          )
        ).exitCode,
      ).toBe(1);

      // 6. Absent prop WITH marked prop part is refused by check-marks
      const gAbs = join(outDir, gardenerCut1MarksRel);
      const gWithBoth = makeSealedMarksForGeom({
        geom: GEOM_80,
        outDir,
        ch: gardener,
        imageRelPath: "stage-b/07-gardener-woman/cut-1/pose-1.png",
        mode: "full",
        markedAt: meta.markIso,
        orderIndex: meta.markOrderByRel[gardenerCut1MarksRel] ?? 6,
      });
      const { marksSha256: _sha3, ...gBase } = gWithBoth;
      void _sha3;
      writeFileSync(
        gAbs,
        JSON.stringify(
          sealHandMarks({
            ...gBase,
            parts: {
              ...gBase.parts,
              prop: rectPoly(1, 32, 5, 42),
            },
            absent: [{ item: "prop", why: "Marked absent yet prop included." }],
          }),
        ),
      );
      expect(
        (
          await runCli(
            ["check-marks", outDir, "--character", "07-gardener-woman"],
            cliOpts,
          )
        ).exitCode,
      ).toBe(1);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 60_000);

  it("runs separate-things for the 6 missing items with their exact seeds and prompts without touching manifest.json", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-separate-things-"));
    const servers = await createSyntheticStageBServers(GEOM_80);
    const byId = new Map(TWELVE_CHARACTERS.map((c) => [c.id, c]));
    try {
      const charIds = [
        ...new Set(SEPARATE_THINGS_LIST.map((t) => t.characterId)),
      ];
      const manifestPath = join(outDir, "manifest.json");
      const manifest = loadManifest(manifestPath);
      const accepted: Record<string, { try: 1; sha256: string }> = {};
      for (const id of charIds) {
        const ch = byId.get(id)!;
        const rel = `stage-a/${id}/finished.png`;
        const abs = join(outDir, rel);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, servers.pngPose);
        const sha = sha256File(abs);
        manifest.entries[`stage-a-${id}`] = {
          jobId: `stage-a-${id}`,
          backend: "comfy",
          status: "completed",
          outputPath: rel,
          sha256: sha,
          seed: ch.baseSeed,
          durationSeconds: 1,
          completedAt: "2026-12-28T22:00:00Z",
        };
        accepted[id] = { try: 1, sha256: sha };
      }
      saveManifest(manifestPath, manifest);
      writeFileSync(
        join(outDir, "accepted.json"),
        JSON.stringify(accepted, null, 2),
      );
      const mainManifestBefore = sha256File(manifestPath);

      const cliOpts = {
        comfyUrl: servers.comfyUrl,
        llamaUrl: servers.llamaUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
        gpuTurnDir: join(outDir, "gpu-turn"),
        editOutputSize: GEOM_80.size,
        silent: true,
      };

      const res = await runCli(["separate-things", outDir], cliOpts);
      expect(res.exitCode).toBe(0);
      // Main manifest.json is 100% untouched!
      expect(sha256File(manifestPath)).toBe(mainManifestBefore);
      expect(existsSync(join(outDir, SEPARATE_THINGS_MANIFEST_REL))).toBe(true);
      expect(existsSync(join(outDir, SEPARATE_THINGS_RESULTS_REL))).toBe(true);
      expect(existsSync(join(outDir, SEPARATE_THINGS_REVIEW_HTML_REL))).toBe(
        true,
      );

      // Exactly 6 edit jobs (each with its cutting picture's own seed & exact prompt) + 6 outline jobs
      const editSubmissions = servers.submittedPrompts.filter(
        (s) => !s.isBiRefNet,
      );
      const outlineSubmissions = servers.submittedPrompts.filter(
        (s) => s.isBiRefNet,
      );
      expect(editSubmissions).toHaveLength(6);
      expect(outlineSubmissions).toHaveLength(6);

      for (let i = 0; i < SEPARATE_THINGS_LIST.length; i++) {
        const target = SEPARATE_THINGS_LIST[i]!;
        const ch = byId.get(target.characterId)!;
        const expectedSeed = ch.baseSeed + target.cutIdx * 1000;
        const expectedPrompt = buildSeparateThingPrompt(ch, target);
        expect(editSubmissions[i]?.seed).toBe(expectedSeed);
        expect(editSubmissions[i]?.promptText).toBe(expectedPrompt);
      }

      // Re-running skips all 12 existing jobs with zero new prompts (never paint twice)
      const countBefore = servers.submittedPrompts.length;
      const res2 = await runCli(["separate-things", outDir], cliOpts);
      expect(res2.exitCode).toBe(0);
      expect(servers.submittedPrompts.length).toBe(countBefore);

      // HTML review page shows all 6 beside their finished pictures
      const html = readFileSync(
        join(outDir, SEPARATE_THINGS_REVIEW_HTML_REL),
        "utf8",
      );
      for (const target of SEPARATE_THINGS_LIST) {
        expect(html).toContain(`stage-a/${target.characterId}/finished.png`);
        expect(html).toContain(
          `separate-things/${target.characterId}/cut-${String(target.cutIdx)}/thing.png`,
        );
      }

      // Part 4: four-legs hint is stored in the kind table without blocking anything
      expect(CHARACTER_KINDS["four-legs"].cuttingHint).toBe(
        FOUR_LEGS_CUTTING_HINT,
      );
      expect(CHARACTER_KINDS.upright.cuttingHint).toBeUndefined();
      expect(CHARACTER_KINDS.bird.cuttingHint).toBeUndefined();
    } finally {
      servers.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);
});
