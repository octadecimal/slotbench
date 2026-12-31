import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { problems, readMotion } from "@slotbench/motion";
import { CHANGE_REQUESTS, FIXED_CASES, PICTURE_PAIRS } from "./fixed-set.js";
import {
  convertTrialRigClip,
  mapTrialBoneId,
  startJudgeServer,
} from "./judge-server.js";
import {
  buildDirectGenerationPrompt,
  extractRequestFromPrompt,
} from "./prompts.js";
import { buildFixedReport, formatFixedReportMarkdown } from "./report.js";
import { runColdBenchmark, runHandoverBenchmark } from "./runner.js";
import { scorePicturePairsTotal } from "./scoring.js";
import { getSubject } from "./subjects.js";

vi.mock(import("node:child_process"), async (importOriginal) => ({
  ...(await importOriginal()),
  execSync: vi.fn(() => {
    throw new Error("Supply a stand-in for the GPU memory query.");
  }),
}));

afterEach(() => {
  expect(execSync).not.toHaveBeenCalled();
});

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
      // Must never leak model, way, sourceKind, hw, hand, seed, or taskId
      expect(casesText).not.toContain("Qwen3-VL-8B-Instruct");
      expect(casesText).not.toContain("hand-written");
      expect(casesText).not.toContain("warmup:Qwen3");
      expect(casesText).not.toMatch(/\bhw-/i);
      expect(casesText).not.toContain("taskId");
      expect(casesText).not.toContain("seed");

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
              items: z.array(
                z.object({
                  itemId: z.string(),
                  versions: z.array(
                    z.object({
                      slotId: z.string(),
                      clip: z.record(z.string(), z.unknown()).nullable(),
                    }),
                  ),
                }),
              ),
            }),
          ),
        })
        .parse(JSON.parse(casesText));

      // Verify every clip has the same core field order and opaque id/name
      for (const r of parsed.rounds) {
        for (const it of r.items) {
          for (const v of it.versions) {
            if (!v.clip) continue;
            expect(String(v.clip.id)).toMatch(/^c-[0-9a-f]+$/);
            expect(v.clip.name).toBe(v.clip.id);
          }
        }
      }

      const firstId = parsed.rounds[0]!.items[0]!.itemId;

      const saveRes = await fetch(`${url}/api/judge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          itemId: firstId,
          keptSlots: ["B"],
          none: false,
          expectedRevision: 0,
        }),
      });
      expect(saveRes.ok).toBe(true);
      const saved1 = z
        .object({ revision: z.number(), keptSlots: z.array(z.string()) })
        .parse(await saveRes.json());
      expect(saved1.revision).toBe(1);

      // Stale revision must be refused with 409
      const staleRes = await fetch(`${url}/api/judge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          itemId: firstId,
          keptSlots: ["A"],
          none: false,
          expectedRevision: 0,
        }),
      });
      expect(staleRes.status).toBe(409);

      // Clearing last choice succeeds with revision 2 and creates .bak
      const clearRes = await fetch(`${url}/api/judge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          itemId: firstId,
          keptSlots: [],
          none: false,
          expectedRevision: 1,
        }),
      });
      expect(clearRes.ok).toBe(true);
      expect(
        readFileSync(join(stateDir, "judge-answers.json.bak"), "utf8"),
      ).toContain('"B"');

      // Invalid payloads rejected
      const badSlotRes = await fetch(`${url}/api/judge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          itemId: firstId,
          keptSlots: ["Z"],
          none: false,
          expectedRevision: 2,
        }),
      });
      expect(badSlotRes.status).toBe(400);

      const unknownItemRes = await fetch(`${url}/api/judge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          itemId: "no-such-item",
          keptSlots: ["A"],
          none: false,
          expectedRevision: 0,
        }),
      });
      expect(unknownItemRes.status).toBe(404);

      const reloadRes = z
        .object({
          answers: z.record(
            z.string(),
            z.object({
              keptSlots: z.array(z.string()),
              none: z.boolean(),
              revision: z.number(),
            }),
          ),
        })
        .parse(await (await fetch(`${url}/api/cases`)).json());
      expect(reloadRes.answers[firstId]?.keptSlots).toEqual([]);
      expect(reloadRes.answers[firstId]?.revision).toBe(2);

      // Tab 2 validation & 405 checks
      const badJointRes = await fetch(`${url}/api/tab2/joints`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subjectId: "gen-scarab",
          markedJoints: [{ id: "root", name: "root", x: 9999, y: 100 }],
        }),
      });
      expect(badJointRes.status).toBe(400);

      const unknownSubjRes = await fetch(`${url}/api/tab2/joints`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subjectId: "no-such-subject",
          markedJoints: [{ id: "root", name: "root", x: 100, y: 100 }],
        }),
      });
      expect(unknownSubjRes.status).toBe(404);

      const delJudgeRes = await fetch(`${url}/api/judge`, { method: "DELETE" });
      expect(delJudgeRes.status).toBe(405);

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

  it("converts trial-rigs controls to our clip format within 0.5 px, 0.5 deg, and 0.005 scale at 20 moments", () => {
    const trialRigsDir = join(
      dirname(fileURLToPath(import.meta.url)),
      "..",
      "..",
      "..",
      "..",
      "..",
      "docs",
      "plans",
      "evidence",
      "animatica-foundation",
      "motion-trial",
      "trial-rigs",
    );
    const smoothstep = (t: number) => t * t * (3 - 2 * t);
    const cases: [string, string, string][] = [
      ["gen-scarab", "gen-scarab.json", "win"],
      ["gen-scarab", "gen-scarab.json", "land"],
      ["gen-scarab", "gen-scarab.json", "idle"],
      ["gen-palm", "gen-palm.json", "idle"],
      ["gen-palm", "gen-palm.json", "win"],
    ];

    for (const [subjId, file, clipName] of cases) {
      const subj = getSubject(subjId);
      const raw = z
        .object({
          clips: z.record(
            z.string(),
            z.object({
              duration: z.number(),
              frames: z.array(
                z.object({
                  at: z.number(),
                  root: z.tuple([
                    z.number(),
                    z.number(),
                    z.number(),
                    z.number(),
                    z.number(),
                  ]),
                  angles: z.record(z.string(), z.number()),
                }),
              ),
            }),
          ),
        })
        .parse(JSON.parse(readFileSync(join(trialRigsDir, file), "utf8")));
      const src = raw.clips[clipName]!;
      const converted = convertTrialRigClip({
        sourceClip: src,
        target: subj.rig.target,
        id: `test-${subjId}-${clipName}`,
      });
      const doc = readMotion({
        schemaVersion: 1,
        rigs: [subj.rig],
        clips: [converted],
      });
      expect(problems(doc)).toEqual([]);

      const animatedBones = new Set<string>();
      for (const f of src.frames) {
        for (const b of Object.keys(f.angles)) animatedBones.add(b);
      }

      const evalTrack = (
        keys: readonly {
          at: number;
          pose: readonly [number, number, number, number, number];
        }[],
        at: number,
      ): [number, number, number, number, number] => {
        let idx = keys.findIndex((k) => k.at >= at);
        if (idx <= 0) idx = 1;
        const k0 = keys[idx - 1]!;
        const k1 = keys[idx]!;
        const span = k1.at - k0.at;
        const u = span > 0 ? smoothstep((at - k0.at) / span) : 0;
        const lerp = (a: number, b: number) => a + (b - a) * u;
        return [
          lerp(k0.pose[0], k1.pose[0]),
          lerp(k0.pose[1], k1.pose[1]),
          lerp(k0.pose[2], k1.pose[2]),
          lerp(k0.pose[3], k1.pose[3]),
          lerp(k0.pose[4], k1.pose[4]),
        ];
      };

      for (let m = 0; m < 20; m++) {
        const at = m / 19;
        const gotWhole = evalTrack(converted.whole ?? [], at);

        let idx = src.frames.findIndex((f) => f.at >= at);
        if (idx <= 0) idx = 1;
        const f0 = src.frames[idx - 1]!;
        const f1 = src.frames[idx]!;
        const span = f1.at - f0.at;
        const u = span > 0 ? smoothstep((at - f0.at) / span) : 0;
        const lerp = (a: number, b: number) => a + (b - a) * u;

        const expDx = lerp(f0.root[0], f1.root[0]);
        const expDy = lerp(f0.root[1], f1.root[1]);
        const expRootDeg = lerp(f0.root[2], f1.root[2]);
        const expSx = lerp(f0.root[3], f1.root[3]);
        const expSy = lerp(f0.root[4], f1.root[4]);

        expect(Math.abs(gotWhole[0] - expDx)).toBeLessThan(0.5);
        expect(Math.abs(gotWhole[1] - expDy)).toBeLessThan(0.5);
        expect(
          Math.abs((gotWhole[2] * 180) / Math.PI - expRootDeg),
        ).toBeLessThan(0.5);
        expect(Math.abs(gotWhole[3] - expSx)).toBeLessThan(0.005);
        expect(Math.abs(gotWhole[4] - expSy)).toBeLessThan(0.005);

        for (const srcBone of animatedBones) {
          const mapped = mapTrialBoneId(srcBone);
          const expDeg = lerp(f0.angles[srcBone] ?? 0, f1.angles[srcBone] ?? 0);
          const boneTrack = converted.bones.find((b) => b.boneId === mapped);
          expect(boneTrack).toBeDefined();
          const gotPose = evalTrack(boneTrack!.keys, at);
          expect(Math.abs((gotPose[2] * 180) / Math.PI - expDeg)).toBeLessThan(
            0.5,
          );
        }
      }
    }
  });

  it("scores owner answers out of 24 real cases, lists controls apart, and marks incomplete sets", () => {
    const dir = mkdtempSync(join(tmpdir(), "motion-owner-score-"));
    try {
      const fixedDir = join(dir, "fixed");
      const genDir = join(fixedDir, "Qwen4-35B-A3B", "generate");
      const exactDir = join(fixedDir, "Qwen4-35B-A3B", "exact");
      mkdirSync(genDir, { recursive: true });
      mkdirSync(exactDir, { recursive: true });
      writeFileSync(join(genDir, "results.jsonl"), "");
      writeFileSync(join(exactDir, "results.jsonl"), "");

      const keyEntries = [
        ...FIXED_CASES.map((fc, i) => ({
          roundIndex: 0,
          itemId: `r1-item-${i + 1}`,
          sourceKind: "model" as const,
          modelId: "Qwen4-35B-A3B",
          way: "moves" as const,
          caseId: fc.id,
        })),
        {
          roundIndex: 0,
          itemId: "r1-item-ctrl-1",
          sourceKind: "hand-written" as const,
          caseId: "case-02",
        },
      ];
      const keyPath = join(dir, "judge-key.json");
      const answersPath = join(dir, "judge-answers.json");
      writeFileSync(keyPath, JSON.stringify(keyEntries));

      const partialAnswers: Record<string, unknown> = {};
      for (let i = 0; i < 10; i++) {
        partialAnswers[`r1-item-${i + 1}`] = {
          itemId: `r1-item-${i + 1}`,
          keptSlots: ["A"],
          none: false,
        };
      }
      partialAnswers["r1-item-ctrl-1"] = {
        itemId: "r1-item-ctrl-1",
        keptSlots: ["B"],
        none: false,
      };
      writeFileSync(answersPath, JSON.stringify(partialAnswers));

      const repPartial = buildFixedReport({
        fixedDir,
        models: ["Qwen4-35B-A3B"],
        judgeAnswersPath: answersPath,
        judgeKeyPath: keyPath,
      });
      const mwPartial = repPartial.modelWays.find(
        (m) => m.modelId === "Qwen4-35B-A3B" && m.way === "moves",
      )!;
      expect(mwPartial.ownerJudgedCount).toBe(10);
      expect(mwPartial.keptCasesCount).toBe(10);
      expect(mwPartial.ownerScoreLabel).toBe("not complete: 10 of 24 judged");
      expect(repPartial.ownerControls).toHaveLength(1);
      expect(repPartial.ownerControls[0]?.keptSlots).toEqual(["B"]);
    } finally {
      rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      });
    }
  });

  it("rehearses cold moves benchmark with 1s VRAM log and ComfyUI handover (a, b) with cleanup", async () => {
    const dir = mkdtempSync(join(tmpdir(), "motion-section-c-"));
    const modelFile = join(dir, "fake-35b.gguf");
    writeFileSync(modelFile, "fake-35b-weights");
    const sha = createHash("sha256")
      .update(readFileSync(modelFile))
      .digest("hex");
    const hashCachePath = join(dir, "hashes.json");
    writeFileSync(
      hashCachePath,
      JSON.stringify({
        [modelFile.replace(/\\/g, "/").toLowerCase()]: {
          path: modelFile,
          sha256: sha,
          size: 16,
          mtimeMs: 0,
        },
      }),
    );

    let queueBusyChecks = 0;
    let llamaLoaded = false;
    let freedCount = 0;
    let promptCount = 0;
    const comfyServer = createServer((req, res) => {
      const u = req.url ?? "/";
      if (u === "/queue") {
        const busy = queueBusyChecks > 0;
        if (queueBusyChecks > 0) queueBusyChecks--;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            queue_running: busy ? [["p-1"]] : [],
            queue_pending: [],
          }),
        );
        return;
      }
      if (u === "/prompt" && req.method === "POST") {
        promptCount++;
        if (promptCount === 4) {
          queueBusyChecks = 1;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ prompt_id: `p-${promptCount}` }));
        return;
      }
      if (u.startsWith("/history/")) {
        const pid = u.slice("/history/".length);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            [pid]: { status: { completed: true, status_str: "success" } },
          }),
        );
        return;
      }
      if (u === "/free" && req.method === "POST") {
        freedCount++;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("{}");
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const llamaServer = createServer((req, res) => {
      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: JSON.stringify({
                    move: "idle_sway",
                    boneIds: ["root", "shell", "crest"],
                    lengthMs: 1200,
                    holdMs: 0,
                    strength: 0.9,
                    easing: "soft",
                    loop: true,
                  }),
                },
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
    });

    await new Promise<void>((r) => comfyServer.listen(0, "127.0.0.1", r));
    await new Promise<void>((r) => llamaServer.listen(0, "127.0.0.1", r));
    const comfyAddr = comfyServer.address();
    const llamaAddr = llamaServer.address();
    if (
      !comfyAddr ||
      typeof comfyAddr === "string" ||
      !llamaAddr ||
      typeof llamaAddr === "string"
    ) {
      throw new Error("Expected TCP addresses");
    }
    const comfyUrl = `http://127.0.0.1:${comfyAddr.port}`;
    const llamaUrl = `http://127.0.0.1:${llamaAddr.port}`;

    try {
      const coldDir = join(dir, "cold-moves-1");
      const coldRes = await runColdBenchmark({
        comfyUrl,
        llamaBaseUrl: llamaUrl,
        modelId: "Qwen4-35B-A3B",
        modelPath: modelFile,
        hashCachePath,
        requireCachedHash: false,
        way: "moves",
        modelSettings: {
          temperature: 0.7,
          maxTokens: 3072,
          ctxSize: 8192,
          thinking: false,
          gpuLayers: "all",
          parallel: 1,
          imageMinTokens: 1024,
          nCpuMoe: 24,
        },
        stateDir: coldDir,
        startLlamaServer: () => {
          llamaLoaded = true;
          return Promise.resolve();
        },
        stopLlamaServer: () => {
          llamaLoaded = false;
          return Promise.resolve();
        },
        queryGpuMemoryUsedMb: () => Promise.resolve(llamaLoaded ? 10653 : 1200),
      });
      expect(coldRes.batchRecords).toHaveLength(4);
      expect(coldRes.batchRecords.every((r) => r.way === "moves")).toBe(true);
      const coldMeta = z
        .object({ way: z.string() })
        .parse(
          JSON.parse(
            readFileSync(join(coldDir, "cold-benchmark.json"), "utf8"),
          ),
        );
      expect(coldMeta.way).toBe("moves");
      const vramLines = readFileSync(
        join(coldDir, "nvidia-smi-vram.jsonl"),
        "utf8",
      )
        .trim()
        .split("\n");
      expect(vramLines.length).toBeGreaterThanOrEqual(1);

      // Re-running cold benchmark into the same folder must be refused
      await expect(
        runColdBenchmark({
          comfyUrl,
          llamaBaseUrl: llamaUrl,
          modelId: "Qwen4-35B-A3B",
          modelPath: modelFile,
          hashCachePath,
          requireCachedHash: false,
          way: "moves",
          modelSettings: {
            temperature: 0.7,
            maxTokens: 3072,
            ctxSize: 8192,
            thinking: false,
            gpuLayers: "all",
            parallel: 1,
            imageMinTokens: 1024,
            nCpuMoe: 24,
          },
          stateDir: coldDir,
          startLlamaServer: () => Promise.resolve(),
          stopLlamaServer: () => Promise.resolve(),
          queryGpuMemoryUsedMb: () => Promise.resolve(null),
        }),
      ).rejects.toThrow(/already has answers/);

      const handoverDir = join(dir, "handover");
      const hoRes = await runHandoverBenchmark({
        comfyUrl,
        stateDir: handoverDir,
        startLlamaServer: () => {
          llamaLoaded = true;
          return Promise.resolve();
        },
        stopLlamaServer: () => {
          llamaLoaded = false;
          return Promise.resolve();
        },
        queryGpuMemoryUsedMb: () => Promise.resolve(llamaLoaded ? 10653 : 1200),
      });
      expect(hoRes.caseBPassed).toBe(true);
      expect(hoRes.caseBIdleLlamaVramMb).toBe(10653);
      expect(llamaLoaded).toBe(false);
      expect(freedCount).toBeGreaterThanOrEqual(3);
      expect(
        readFileSync(join(handoverDir, "handover-benchmark.json"), "utf8"),
      ).toContain("baselineJobMs");

      // Point 1: stop file created during /queue check stops before submitting /prompt
      const stopFile = join(dir, "card-stop.txt");
      let promptsBeforeStop = promptCount;
      const stopQueueServer = createServer((req, res) => {
        if (req.url === "/queue") {
          writeFileSync(stopFile, "stop");
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ queue_running: [], queue_pending: [] }));
          return;
        }
        if (req.url === "/prompt") promptsBeforeStop++;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("{}");
      });
      await new Promise<void>((r) => stopQueueServer.listen(0, "127.0.0.1", r));
      const sqAddr = stopQueueServer.address();
      if (!sqAddr || typeof sqAddr === "string") throw new Error("addr");
      try {
        await expect(
          runColdBenchmark({
            comfyUrl: `http://127.0.0.1:${sqAddr.port}`,
            llamaBaseUrl: llamaUrl,
            modelId: "Qwen4-35B-A3B",
            modelPath: modelFile,
            hashCachePath,
            requireCachedHash: false,
            way: "moves",
            stopFile,
            modelSettings: {
              temperature: 0.7,
              maxTokens: 3072,
              ctxSize: 8192,
              thinking: false,
              gpuLayers: "all",
              parallel: 1,
              imageMinTokens: 1024,
            },
            stateDir: join(dir, "cold-stop-check"),
            startLlamaServer: () => Promise.resolve(),
            stopLlamaServer: () => Promise.resolve(),
            queryGpuMemoryUsedMb: () => Promise.resolve(null),
          }),
        ).rejects.toThrow(/stopped: the card is asked for/);
        expect(promptsBeforeStop).toBe(promptCount);
      } finally {
        stopQueueServer.close();
      }

      // Point 2: failed first job + failed /free reports BOTH errors
      const failBothServer = createServer((req, res) => {
        if (req.url === "/queue") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ queue_running: [], queue_pending: [] }));
          return;
        }
        if (req.url === "/prompt") {
          res.writeHead(500);
          res.end("prompt exploded");
          return;
        }
        if (req.url === "/free") {
          res.writeHead(500);
          res.end("free exploded");
          return;
        }
        res.writeHead(404);
        res.end();
      });
      await new Promise<void>((r) => failBothServer.listen(0, "127.0.0.1", r));
      const fbAddr = failBothServer.address();
      if (!fbAddr || typeof fbAddr === "string") throw new Error("addr");
      try {
        await expect(
          runColdBenchmark({
            comfyUrl: `http://127.0.0.1:${fbAddr.port}`,
            llamaBaseUrl: llamaUrl,
            modelId: "Qwen4-35B-A3B",
            modelPath: modelFile,
            hashCachePath,
            requireCachedHash: false,
            way: "moves",
            modelSettings: {
              temperature: 0.7,
              maxTokens: 3072,
              ctxSize: 8192,
              thinking: false,
              gpuLayers: "all",
              parallel: 1,
              imageMinTokens: 1024,
            },
            stateDir: join(dir, "cold-fail-both"),
            startLlamaServer: () => Promise.resolve(),
            stopLlamaServer: () => Promise.resolve(),
            queryGpuMemoryUsedMb: () => Promise.resolve(null),
          }),
        ).rejects.toThrow(/cleanup also failed/);
      } finally {
        failBothServer.close();
      }

      // Point 3: report rejects 4 duplicate versions or empty responses, and takes way from record
      const repDir = join(dir, "cold-report-check");
      const dupDir = join(repDir, "Qwen4-35B-A3B", "cold-moves-dup");
      const emptyDir = join(repDir, "Qwen4-35B-A3B", "cold-moves-empty");
      const validDir = join(repDir, "Qwen4-35B-A3B", "cold-named-other");
      mkdirSync(join(repDir, "Qwen4-35B-A3B", "generate"), { recursive: true });
      mkdirSync(join(repDir, "Qwen4-35B-A3B", "exact"), { recursive: true });
      writeFileSync(
        join(repDir, "Qwen4-35B-A3B", "generate", "results.jsonl"),
        "",
      );
      writeFileSync(
        join(repDir, "Qwen4-35B-A3B", "exact", "results.jsonl"),
        "",
      );
      for (const d of [dupDir, emptyDir, validDir]) {
        mkdirSync(d, { recursive: true });
        writeFileSync(
          join(d, "cold-benchmark.json"),
          JSON.stringify({ llamaColdMs: 50000 }),
        );
      }
      const mkRec = (v: number, raw: string) =>
        JSON.stringify({
          taskId: `gen:Qwen4-35B-A3B:moves:case-01:v${v}`,
          taskKind: "generate",
          modelId: "Qwen4-35B-A3B",
          way: "moves",
          caseId: "case-01",
          versionIndex: v,
          prompt: "p",
          rawResponse: raw,
          valid: raw.length > 2,
          repairCount: 0,
          elapsedMs: 100,
        });
      writeFileSync(
        join(dupDir, "results.jsonl"),
        [0, 0, 0, 0].map((v) => mkRec(v, "{}")).join("\n") + "\n",
      );
      writeFileSync(
        join(emptyDir, "results.jsonl"),
        [0, 1, 2, 3].map((v) => mkRec(v, "")).join("\n") + "\n",
      );
      writeFileSync(
        join(validDir, "results.jsonl"),
        [0, 1, 2, 3].map((v) => mkRec(v, v === 3 ? "bad" : "{}")).join("\n") +
          "\n",
      );
      const repCheck = buildFixedReport({
        fixedDir: repDir,
        models: ["Qwen4-35B-A3B"],
      });
      const mwMoves = repCheck.modelWays.find(
        (m) => m.modelId === "Qwen4-35B-A3B" && m.way === "moves",
      )!;
      expect(mwMoves.coldBatchCount).toBe(1);
      expect(mwMoves.coldMeasurements[0]?.name).toBe("cold-named-other");

      // f10-review-7 Point 3: warm-up cold benchmark with time and no answers is refused
      const wuFallbackDir = join(dir, "wu-fallback");
      mkdirSync(join(wuFallbackDir, "Qwen4-35B-A3B-cold"), { recursive: true });
      writeFileSync(
        join(wuFallbackDir, "Qwen4-35B-A3B-cold", "cold-benchmark.json"),
        JSON.stringify({ llamaColdMs: 42000 }),
      );
      const repWuCheck = buildFixedReport({
        fixedDir: repDir,
        warmupDir: wuFallbackDir,
        models: ["Qwen4-35B-A3B"],
      });
      const mwDirectWu = repWuCheck.modelWays.find(
        (m) => m.modelId === "Qwen4-35B-A3B" && m.way === "direct",
      )!;
      expect(mwDirectWu.coldBatchCount).toBe(0);

      // f10-review-7 Point 4: last job + cleanup both failing reports both
      let promptCalls = 0;
      let freeCalls = 0;
      const failLastServer = createServer((req, res) => {
        if (req.url === "/queue") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ queue_running: [], queue_pending: [] }));
          return;
        }
        if (req.url === "/prompt") {
          promptCalls++;
          if (promptCalls === 1) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ prompt_id: "p-ok" }));
          } else {
            res.writeHead(500);
            res.end("last prompt failed");
          }
          return;
        }
        if (req.url?.startsWith("/history/")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              "p-ok": { status: { completed: true, status_str: "success" } },
            }),
          );
          return;
        }
        if (req.url === "/free") {
          freeCalls++;
          if (freeCalls === 1) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end("{}");
          } else {
            res.writeHead(500);
            res.end("last free failed");
          }
          return;
        }
        res.writeHead(404);
        res.end();
      });
      await new Promise<void>((r) => failLastServer.listen(0, "127.0.0.1", r));
      const flAddr = failLastServer.address();
      if (!flAddr || typeof flAddr === "string") throw new Error("addr");
      try {
        await expect(
          runColdBenchmark({
            comfyUrl: `http://127.0.0.1:${flAddr.port}`,
            llamaBaseUrl: llamaUrl,
            modelId: "Qwen4-35B-A3B",
            modelPath: modelFile,
            hashCachePath,
            requireCachedHash: false,
            way: "moves",
            modelSettings: {
              temperature: 0.7,
              maxTokens: 3072,
              ctxSize: 8192,
              thinking: false,
              gpuLayers: "all",
              parallel: 1,
              imageMinTokens: 1024,
            },
            stateDir: join(dir, "cold-fail-last"),
            startLlamaServer: () => {
              llamaLoaded = true;
              return Promise.resolve();
            },
            stopLlamaServer: () => {
              llamaLoaded = false;
              return Promise.resolve();
            },
            queryGpuMemoryUsedMb: () =>
              Promise.resolve(llamaLoaded ? 10653 : 1200),
          }),
        ).rejects.toThrow(/cleanup also failed/);
      } finally {
        failLastServer.close();
      }
    } finally {
      comfyServer.close();
      llamaServer.close();
      rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      });
    }
  });

  it("ignores cold batches whose caseId is not in the fixed set", () => {
    const dir = mkdtempSync(join(tmpdir(), "f10-cold-nonfixed-"));
    try {
      const fixedDir = join(dir, "fixed");
      const modelId = "Qwen4-35B-A3B";
      const coldNonFixedDir = join(fixedDir, modelId, "cold-nonfixed");
      mkdirSync(coldNonFixedDir, { recursive: true });
      writeFileSync(
        join(coldNonFixedDir, "cold-benchmark.json"),
        JSON.stringify({ llamaColdMs: 50000, comfyColdMs: 8000 }),
        "utf8",
      );
      const recs = [0, 1, 2, 3].map((v) => ({
        taskId: `generate-${modelId}-nonfixed-moves-v${v}`,
        taskKind: "generate",
        modelId,
        caseId: "warmup-mascot-nonfixed",
        way: "moves",
        versionIndex: v,
        rawResponse: '{"moves":[]}',
        prompt: "p",
        valid: true,
        repairCount: 0,
        elapsedMs: 1000,
        timestamp: new Date().toISOString(),
        freezeHash: "h",
        modelSettings: {},
      }));
      writeFileSync(
        join(coldNonFixedDir, "results.jsonl"),
        recs.map((r) => JSON.stringify(r)).join("\n") + "\n",
        "utf8",
      );
      const report = buildFixedReport({ fixedDir });
      const row = report.modelWays.find(
        (m) => m.modelId === modelId && m.way === "moves",
      );
      expect(row).toBeDefined();
      expect(row!.coldMeasurements).toEqual([]);
      expect(row!.coldBatchCount).toBe(0);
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
