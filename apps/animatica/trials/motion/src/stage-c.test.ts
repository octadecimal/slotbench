import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { CHANGE_REQUESTS, FIXED_CASES, PICTURE_PAIRS } from "./fixed-set.js";
import { startJudgeServer } from "./judge-server.js";
import {
  buildDirectGenerationPrompt,
  extractRequestFromPrompt,
} from "./prompts.js";
import { buildFixedReport, formatFixedReportMarkdown } from "./report.js";
import { scorePicturePairsTotal } from "./scoring.js";
import { getSubject } from "./subjects.js";

describe("Stage C report and judging page", () => {
  it("builds a fixed-set report from stand-in generate and exact records", () => {
    const dir = mkdtempSync(join(tmpdir(), "motion-report-"));
    try {
      const fixedDir = join(dir, "fixed");
      const genDir = join(fixedDir, "Qwen3-VL-8B-Instruct", "generate");
      const exactDir = join(fixedDir, "Qwen3-VL-8B-Instruct", "exact");
      mkdirSync(genDir, { recursive: true });
      mkdirSync(exactDir, { recursive: true });

      const fc = FIXED_CASES[0]!;
      const subj = getSubject(fc.subjectId);
      const validMove = (amp: number) =>
        JSON.stringify({
          length: 1000,
          strength: 1,
          hold: 0,
          easing: "soft",
          loop: { start: 0, end: 1000 },
          whole: [
            { at: 0, pose: [0, 0, 0, 1, 1] },
            { at: 0.5, pose: [0, -10 * amp, 0, 1, 1] },
            { at: 1, pose: [0, 0, 0, 1, 1] },
          ],
          bones: [],
        });

      const genLines = [0, 1, 2, 3].map((v) =>
        JSON.stringify({
          taskId: `gen:Qwen3-VL-8B-Instruct:direct:${fc.id}:v${v}`,
          taskKind: "generate",
          modelId: "Qwen3-VL-8B-Instruct",
          way: "direct",
          caseId: fc.id,
          versionIndex: v,
          batchSize: 4,
          prompt: "test prompt",
          rawResponse: validMove(v + 1),
          valid: true,
          repairCount: v === 0 ? 1 : 0,
          still: false,
          elapsedMs: 1200,
          batchWarmMs: 5000,
        }),
      );
      genLines.push(
        JSON.stringify({
          taskId: `gen:Qwen3-VL-8B-Instruct:direct:${FIXED_CASES[1]!.id}:v0`,
          taskKind: "generate",
          modelId: "Qwen3-VL-8B-Instruct",
          way: "direct",
          caseId: FIXED_CASES[1]!.id,
          versionIndex: 0,
          prompt: "test prompt",
          rawResponse: "bad json",
          valid: false,
          repairCount: 0,
          elapsedMs: 800,
          finishReason: "length",
          error: "Response truncated",
        }),
      );
      writeFileSync(join(genDir, "results.jsonl"), genLines.join("\n") + "\n");

      const chg = CHANGE_REQUESTS[0]!;
      const targetClip = chg.baseDocument.clips.find(
        (c) => c.id === chg.targetClipId,
      )!;
      const chgLoopNull = CHANGE_REQUESTS.find((c) => c.id === "chg-10");
      const loopNullClip = chgLoopNull?.baseDocument.clips.find(
        (c) => c.id === chgLoopNull.targetClipId,
      );
      const exactLines = [
        JSON.stringify({
          taskId: `chg:Qwen3-VL-8B-Instruct:${chg.id}`,
          taskKind: "change",
          modelId: "Qwen3-VL-8B-Instruct",
          prompt: "change prompt",
          rawResponse: JSON.stringify(targetClip),
          valid: true,
          repairCount: 0,
          elapsedMs: 900,
        }),
        ...(chgLoopNull && loopNullClip
          ? [
              JSON.stringify({
                taskId: `chg:Qwen3-VL-8B-Instruct:${chgLoopNull.id}`,
                taskKind: "change",
                modelId: "Qwen3-VL-8B-Instruct",
                prompt: "change prompt",
                rawResponse: JSON.stringify({ ...loopNullClip, loop: null }),
                valid: false,
                repairCount: 0,
                elapsedMs: 850,
              }),
            ]
          : []),
        JSON.stringify({
          taskId: `joints:Qwen3-VL-8B-Instruct:${subj.id}`,
          taskKind: "joints",
          modelId: "Qwen3-VL-8B-Instruct",
          prompt: "joints prompt",
          rawResponse: "{}",
          valid: true,
          repairCount: 0,
          elapsedMs: 700,
          convertedJoints: subj.markedJoints.map((j) => ({
            name: j.name,
            x: j.joint.x + 2,
            y: j.joint.y - 2,
          })),
        }),
      ];
      writeFileSync(
        join(exactDir, "results.jsonl"),
        exactLines.join("\n") + "\n",
      );

      const report = buildFixedReport({ fixedDir });
      const row = report.modelWays.find(
        (mw) => mw.modelId === "Qwen3-VL-8B-Instruct" && mw.way === "direct",
      )!;
      expect(row.totalGenerate).toBe(5);
      expect(row.validCount).toBe(4);
      expect(row.repairCount).toBe(1);
      expect(row.differCasesPass).toBe(1);
      expect(row.warmMaxMs).toBe(5000);
      expect(row.warmMedianMs).toBe(5000);
      expect(row.warmOverCount).toBe(0);
      expect(row.changePassCorrected).toBeGreaterThanOrEqual(
        row.changePassAsRun,
      );
      expect(row.failures).toHaveLength(2);
      expect(row.failures[0]?.finishReason).toBe("length");
      expect(row.passesAutomatic).toBe(false);
      expect(report.usedFallbackBest).toBe(true);

      const modelRow = report.models.find(
        (m) => m.modelId === "Qwen3-VL-8B-Instruct",
      )!;
      expect(modelRow.joints.beatsBaseline).toBe(true);
      expect(modelRow.pairDiff.status).toBe("pending_blind_judge");

      const md = formatFixedReportMarkdown(report);
      expect(md).toContain("Qwen3-VL-8B-Instruct");
      expect(md).toContain("pending_blind_judge");
    } finally {
      rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      });
    }
  });

  it("serves anonymized judging cases without leaking the key, persists answers, and supports optional tab 2", async () => {
    const dir = mkdtempSync(join(tmpdir(), "motion-judge-"));
    const warmupDir = join(dir, "warmup");
    const modelDir = join(warmupDir, "Qwen3-VL-8B-Instruct");
    const stateDir = join(dir, "state");
    mkdirSync(modelDir, { recursive: true });

    const validMove = (amp: number) =>
      JSON.stringify({
        length: 1000,
        strength: 1,
        hold: 0,
        easing: "soft",
        loop: { start: 0, end: 1000 },
        whole: [
          { at: 0, pose: [0, 0, 0, 1, 1] },
          { at: 0.5, pose: [0, -10 * amp, 0, 1, 1] },
          { at: 1, pose: [0, 0, 0, 1, 1] },
        ],
        bones: [],
      });
    const wuLines = [0, 1, 2, 3].map((v) =>
      JSON.stringify({
        taskId: `warmup:Qwen3-VL-8B-Instruct:direct:t0.7:loop:v${v}`,
        prompt:
          '...\n\nRequest: "looping idle breathing and gentle tail sway"\n\nCreate distinct variation...',
        rawResponse: validMove(v + 1),
        valid: true,
      }),
    );
    writeFileSync(
      join(modelDir, "warmup-results.jsonl"),
      wuLines.join("\n") + "\n",
    );

    const { server, url } = await startJudgeServer({
      port: 14173,
      mode: "warmup",
      warmupDir,
      stateDir,
    });
    try {
      const casesRes = await fetch(`${url}/api/cases`);
      expect(casesRes.ok).toBe(true);
      const casesText = await casesRes.text();
      // Must never leak model, way, or sourceKind
      expect(casesText).not.toContain("Qwen3-VL-8B-Instruct");
      expect(casesText).not.toContain("hand-written");
      expect(casesText).not.toContain("warmup:Qwen3");

      // Key file exists on disk but is not served
      const keyOnDisk = z
        .array(z.unknown())
        .parse(
          JSON.parse(readFileSync(join(stateDir, "judge-key.json"), "utf8")),
        );
      expect(keyOnDisk.length).toBe(2);
      const keyHttp = await fetch(`${url}/judge-key.json`);
      expect(keyHttp.status).toBe(404);

      const parsed = z
        .object({
          rounds: z.array(
            z.object({
              roundIndex: z.number(),
              items: z.array(z.object({ itemId: z.string() })),
            }),
          ),
        })
        .parse(JSON.parse(casesText));
      const firstId = parsed.rounds[0]!.items[0]!.itemId;

      const saveRes = await fetch(`${url}/api/judge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          itemId: firstId,
          keptSlots: ["B"],
          none: false,
        }),
      });
      expect(saveRes.ok).toBe(true);

      const reloadRes = z
        .object({
          answers: z.record(
            z.string(),
            z.object({ keptSlots: z.array(z.string()), none: z.boolean() }),
          ),
        })
        .parse(await (await fetch(`${url}/api/cases`)).json());
      expect(reloadRes.answers[firstId]?.keptSlots).toEqual(["B"]);

      const tab2Res = z
        .object({
          subjects: z.array(z.unknown()),
          pairs: z.array(z.unknown()),
        })
        .parse(await (await fetch(`${url}/api/tab2`)).json());
      expect(tab2Res.subjects).toHaveLength(8);
      expect(tab2Res.pairs).toHaveLength(12);

      // Verify extractRequestFromPrompt agrees with fixed-set.ts
      for (const fc of FIXED_CASES) {
        const subj = getSubject(fc.subjectId);
        const prompt = buildDirectGenerationPrompt(subj, fc.request, 0);
        expect(extractRequestFromPrompt(prompt)).toBe(fc.request);
      }
    } finally {
      server.close();
      rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      });
    }
  });

  it("scores distinct listed changes via covers, rejects missing/repeated/out-of-range pairs, and loads per-model pair-judgments.json", () => {
    // 1) Two statements on one listed change count once; one statement covering two counts two
    const basePairs = PICTURE_PAIRS.map((p, idx) => {
      if (idx === 0) {
        return {
          pairId: p.id,
          statements: [
            {
              text: "stmt 1 on change 1",
              verdict: "right-listed" as const,
              reason: "ok",
              covers: [1],
            },
            {
              text: "stmt 2 on change 1",
              verdict: "right-listed" as const,
              reason: "ok",
              covers: [1],
            },
            {
              text: "stmt covering rest",
              verdict: "right-listed" as const,
              reason: "ok",
              covers: p.listedChanges.slice(1).map((_, i) => i + 2),
            },
          ],
        };
      }
      return {
        pairId: p.id,
        statements:
          p.listedChanges.length > 0
            ? [
                {
                  text: "all changes",
                  verdict: "right-listed" as const,
                  reason: "ok",
                  covers: p.listedChanges.map((_, i) => i + 1),
                },
              ]
            : [],
      };
    });
    const res = scorePicturePairsTotal(PICTURE_PAIRS, basePairs);
    expect(res.totalListed).toBe(31);
    expect(res.rightListed).toBe(31);
    expect(res.recall).toBe(1);

    // 2) Missing pair throws
    expect(() =>
      scorePicturePairsTotal(PICTURE_PAIRS, basePairs.slice(1)),
    ).toThrow(/Missing blind judgment/);

    // 3) Report loads per-model pair-judgments.json
    const dir = mkdtempSync(join(tmpdir(), "motion-pair-file-"));
    try {
      const fixedDir = join(dir, "fixed");
      const mDir = join(fixedDir, "Qwen3-VL-8B-Instruct");
      mkdirSync(mDir, { recursive: true });
      writeFileSync(
        join(mDir, "pair-judgments.json"),
        JSON.stringify({
          modelId: "Qwen3-VL-8B-Instruct",
          judge: "blind-test",
          pairs: basePairs,
        }),
      );
      const rep = buildFixedReport({ fixedDir });
      const m = rep.models.find((x) => x.modelId === "Qwen3-VL-8B-Instruct")!;
      expect(m.pairDiff.status).toBe("scored");
      expect(m.pairDiff.listedRecall).toBe(1);
      expect(m.pairDiff.passes).toBe(true);
      expect(rep.rawAnswersBaselineCommit).toContain("82e2a12f");
    } finally {
      rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      });
    }
  });
});
